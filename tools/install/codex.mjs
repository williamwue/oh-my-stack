// Codex: the marketplace plugin in one CODEX_HOME, and trust for its hook.
// Codex runs a plugin hook only once `hooks.state."<key>".trusted_hash` in
// config.toml matches the hook's entry. Its TUI asks for that trust, but
// `codex app-server`, which T3 runs, never does. So the installer trusts the
// hook the way the TUI does, through the app-server, with the hash Codex
// reports. The cache must match the release, the hook file must match its
// pin, and both hook entries must come from that version of the cache.
//
// Codex 0.164 and later also tie that trust to every file in the plugin, so a
// release that Codex's own marketplace auto-upgrade installs turns the hook
// off. So the installer pins a Git marketplace to this release's tag, and only
// the installer, which trusts the hook again, moves it.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, constants, cpSync, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { hookDigest } from "../plugin.mjs";
import {
  check,
  codexSource,
  installHint,
  launch,
  MARKETPLACE,
  marketplaceCheck,
  neutralCwd,
  PLUGIN_ID,
  copyRelease,
  managedCopy,
  preserveExtras,
  replaceTree,
  redactUrls,
  runCli,
  sameNameCheck,
  sameNameSkill,
  trustedOnly,
  updated,
} from "./common.mjs";

const REQUEST_TIMEOUT = 60_000;

// A JSON-RPC client over `codex app-server` stdio.
export class AppServer {
  static async start(home) {
    const server = new AppServer(home);
    await server.request("initialize", { clientInfo: { name: "t3-pstack-installer", version: "1" } });
    server.proc.stdin.write(JSON.stringify({ method: "initialized" }) + "\n");
    return server;
  }

  constructor(home) {
    const run = launch(home.bin, ["app-server"]);
    this.proc = spawn(run.file, run.args, {
      ...run.options,
      cwd: neutralCwd(),
      env: { ...process.env, CODEX_HOME: home.dir },
      stdio: ["pipe", "pipe", "ignore"],
    });
    this.nextId = 0;
    this.pending = new Map();
    this.notifications = [];
    const failAll = (err) => {
      for (const { reject, timer } of this.pending.values()) {
        clearTimeout(timer);
        reject(err);
      }
      this.pending.clear();
    };
    this.proc.on("error", failAll);
    this.proc.stdin.on("error", failAll);
    this.proc.on("exit", (code) => failAll(new Error(`codex app-server exited with ${code}`)));
    const parts = [];
    this.proc.stdout.on("data", (chunk) => {
      let start = 0;
      let newline;
      while ((newline = chunk.indexOf(10, start)) >= 0) {
        parts.push(chunk.subarray(start, newline));
        const line = Buffer.concat(parts).toString("utf8").trim();
        parts.length = 0;
        start = newline + 1;
        let message;
        try {
          message = line ? JSON.parse(line) : {};
        } catch {
          // Not quoted: the line could hold anything the server printed.
          failAll(new Error("codex app-server printed a line that is not JSON-RPC"));
          this.close();
          return;
        }
        if (message.method) this.notifications.push(message);
        const waiter = this.pending.get(message.id);
        if (!waiter || message.method) continue;
        this.pending.delete(message.id);
        clearTimeout(waiter.timer);
        if (message.error) waiter.reject(new Error(`${waiter.method}: ${redactUrls(JSON.stringify(message.error))}`));
        else waiter.resolve(message.result);
      }
      if (start < chunk.length) parts.push(chunk.subarray(start));
    });
  }

  request(method, params) {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method}: no reply from codex app-server in ${REQUEST_TIMEOUT / 1000}s`));
      }, REQUEST_TIMEOUT);
      this.pending.set(id, { resolve, reject, method, timer });
      this.proc.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    });
  }

  // On Windows the process may be cmd.exe running npm's shim, and killing it
  // leaves the server it started; closing stdin ends that server too.
  close() {
    this.proc.stdin.end();
    this.proc.kill();
  }
}

async function withServer(home, use) {
  const server = await AppServer.start(home);
  try {
    return await use(server);
  } finally {
    server.close();
  }
}

// Codex keeps one cache directory per installed version and removes the old
// one when it installs another.
const cacheDir = (dir) => join(dir, "plugins/cache", MARKETPLACE, PLUGIN_ID.split("@")[0]);
function installedVersions(dir) {
  const cache = cacheDir(dir);
  return existsSync(cache) ? readdirSync(cache).filter((name) => !name.startsWith(".")) : [];
}

const marketplaceSources = (config) => (config.marketplaces?.[MARKETPLACE] ? [codexSource(config.marketplaces[MARKETPLACE])] : []);

function expectedMarketplace(config, { trusted, version }) {
  const market = config.marketplaces?.[MARKETPLACE];
  return trustedOnly(marketplaceSources(config), trusted) &&
    (market.source_type === "local" || market.ref === `v${version}`);
}

async function pluginState(server, dir, context) {
  const { config } = await server.request("config/read", {});
  const { marketplaces = [] } = await server.request("plugin/list", { marketplaceKinds: ["local"] });
  const plugin = marketplaces.flatMap((m) => m.plugins ?? []).find((p) => p.id === PLUGIN_ID);
  const versions = installedVersions(dir);
  return {
    marketplace: config.marketplaces?.[MARKETPLACE],
    sources: marketplaceSources(config),
    installed: plugin?.installed === true,
    enabled: plugin?.enabled === true,
    versions,
    intact: versions.length === 1 && versions[0] === context.version && verified(join(cacheDir(dir), context.version), context),
  };
}

async function pluginHooks(server) {
  const { data } = await server.request("hooks/list", {});
  return data.flatMap((entry) => entry.hooks).filter((hook) => hook.pluginId === PLUGIN_ID);
}

// Codex trusts a plugin hook with a hash of every file in the plugin. When it
// cannot hash them, as with a symlink in the plugin, it lists no hook and
// says why in a warning that names the plugin's real path.
async function pluginHookWarnings(server, dir) {
  if (!existsSync(cacheDir(dir))) return [];
  const cache = realpathSync(cacheDir(dir));
  const { data } = await server.request("hooks/list", {});
  return data.flatMap((entry) => entry.warnings ?? []).filter((warning) => warning.includes(cache));
}

// A file's text, read once without following a symlink, or null when it is a
// symlink or not a regular file.
function readRegularFile(path) {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) return null;
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    return fstatSync(fd).isFile() ? readFileSync(fd, "utf8") : null;
  } finally {
    closeSync(fd);
  }
}

// The listed hook is an entry of the hooks file the Codex manifest names, read
// at the pinned digest. Codex hashes the file when it lists it, so the listed
// event, matcher, and command must be an entry of that text, with the plugin
// root for ${CLAUDE_PLUGIN_ROOT}, or the hash Codex reports is of other text.
function isPinned(hook, pin, active) {
  if (!existsSync(hook.sourcePath) || realpathSync(hook.sourcePath) !== join(realpathSync(active), pin.path)) return false;
  const unix = (path) => path.replaceAll("\\", "/");
  if (!unix(hook.sourcePath).endsWith(`/${pin.path}`)) return false;
  const text = readRegularFile(hook.sourcePath);
  if (text === null || hookDigest(text) !== pin.sha256) return false;
  const root = hook.sourcePath.slice(0, -pin.path.length - 1);
  const entries = Object.entries(JSON.parse(text).hooks).flatMap(([event, groups]) =>
    groups.flatMap((group) => group.hooks.map((entry) => ({ event, matcher: group.matcher ?? null, entry }))),
  );
  const expand = (line) => unix(line.replaceAll("${CLAUDE_PLUGIN_ROOT}", root));
  return entries.some(
    ({ event, matcher, entry }) =>
      event[0].toLowerCase() + event.slice(1) === hook.eventName &&
      matcher === hook.matcher &&
      [entry.command, entry.commandWindows].some((line) => line !== undefined && expand(line) === unix(hook.command)),
  );
}

// Compare paths and bytes, including hidden files. Only a development checkout
// can contain dependencies omitted by the npm staging script.
export function releaseDigest(root, checkout = false) {
  const hash = createHash("sha256");
  function visit(path, relative) {
    const stat = lstatSync(path);
    if (stat.isDirectory()) {
      for (const name of readdirSync(path).sort()) {
        if (checkout && name === "node_modules") continue;
        visit(join(path, name), relative + "/" + name);
      }
    } else if (stat.isFile()) {
      hash.update(relative + "\0" + stat.size + "\0").update(readFileSync(path));
    } else {
      throw new Error(`unverified link or special file at ${path}. Review and move it aside before updating`);
    }
  }
  visit(root, "");
  return hash.digest("hex");
}

function verified(root, { digest, codexHook }) {
  if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory() || releaseDigest(root) !== digest) return false;
  const hooks = readRegularFile(join(root, codexHook.path));
  return hooks !== null && hookDigest(hooks) === codexHook.sha256;
}

function checkCache(dir, pluginRoot) {
  const target = cacheDir(dir);
  for (const path of [join(dir, "plugins"), join(dir, "plugins/cache"), dirname(target), target]) {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw new Error(`unrecognized cache path at ${path}`);
  }
  for (const version of installedVersions(dir)) managedCopy(join(target, version), pluginRoot);
}

// The active home gets only the verified version. Never run plugin add there:
// it would enable the plugin and replace the existing cache before verification.
async function stage(home, marketplace, context, steps, repin) {
  const { version, pluginRoot } = context;
  const plugins = join(home.dir, "plugins");
  mkdirSync(plugins, { recursive: true });
  const scratch = mkdtempSync(join(plugins, ".oms-stage-"));
  const target = cacheDir(home.dir);
  try {
    const root = join(cacheDir(scratch), version);
    if (marketplace.source_type === "local") {
      const local = join(marketplace.source, "plugins/pstack");
      if (realpathSync(local) !== realpathSync(pluginRoot)) throw new Error("local marketplace differs from --source");
      copyRelease(local, root);
    } else {
      const plugin = (...args) => runCli(home.bin, ["plugin", ...args], { CODEX_HOME: scratch });
      try {
        plugin("marketplace", "add", codexSource(marketplace).label, "--ref", "v" + version);
      } catch (error) {
        if (!repin) throw error;
        steps.push(fetchFailed("v" + version, marketplace.ref, error));
        return false;
      }
      plugin("add", PLUGIN_ID);
    }
    const verifyStage = () => {
      const staged = installedVersions(scratch);
      if (staged.length !== 1 || staged[0] !== version || !verified(root, context)) {
        throw new Error(`staged Codex plugin differs from release ${version} or its pinned hooks`);
      }
    };
    verifyStage();
    checkCache(home.dir, pluginRoot);
    const preserve = (old) => {
      for (const name of readdirSync(old)) {
        const copy = join(old, name);
        if (name.startsWith(".")) {
          cpSync(copy, join(cacheDir(scratch), name), { recursive: true, verbatimSymlinks: true, force: false, errorOnExist: true });
          continue;
        }
        managedCopy(copy, pluginRoot);
        preserveExtras(copy, pluginRoot, plugins, steps, name === version);
      }
    };
    // Codex can replace an installed plugin as soon as the ref changes.
    // Validate the tag and save extra files before exposing it to that home.
    if (repin) {
      if (existsSync(target)) preserve(target);
      if (!(await repin())) return false;
      verifyStage();
      checkCache(home.dir, pluginRoot);
    }
    mkdirSync(dirname(target), { recursive: true });
    replaceTree(cacheDir(scratch), target, repin ? undefined : preserve);
    return true;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

async function enablePlugin(server, context, root) {
  const { config, layers } = await server.request("config/read", { includeLayers: true });
  if (!expectedMarketplace(config, context) || !verified(root, context)) {
    throw new Error("Codex marketplace or cache changed before activation");
  }
  if (config.plugins?.[PLUGIN_ID]?.enabled === true) return;
  const user = layers.find((layer) => layer.name.type === "user");
  await server.request("config/value/write", {
    keyPath: "plugins", mergeStrategy: "upsert", expectedVersion: user.version,
    value: { [PLUGIN_ID]: { enabled: true } },
  });
}

export async function installCodex(home, context) {
  const { source, trusted, version, pluginRoot } = context;
  const steps = [];
  const plugin = (...args) => runCli(home.bin, ["plugin", ...args], { CODEX_HOME: home.dir });
  const state = () => withServer(home, (server) => pluginState(server, home.dir, context));
  mkdirSync(home.dir, { recursive: true });
  checkCache(home.dir, pluginRoot);
  let before = await state();
  if (!before.sources.length) {
    if (before.versions.length) throw new Error(`missing marketplace source for ${cacheDir(home.dir)}. Review the cache before updating`);
    plugin("marketplace", "add", source.arg);
    steps.push(`added the ${MARKETPLACE} marketplace from ${source.arg}`);
    before = await state();
  }
  if (!trustedOnly(before.sources, trusted)) return steps;
  const tag = `v${version}`;
  const needsPin = before.marketplace.source_type === "git" && before.marketplace.ref !== tag;
  const repin = async () => {
    steps.push(...(await pinMarketplace(home, trusted, tag, () => plugin("marketplace", "upgrade", MARKETPLACE))));
    const current = await state();
    return trustedOnly(current.sources, trusted) && current.marketplace?.ref === tag;
  };
  const root = join(cacheDir(home.dir), version);
  if (needsPin || !before.intact) {
    if (!(await stage(home, before.marketplace, context, steps, needsPin ? repin : null))) return steps;
  }
  if (!before.intact) {
    const was = before.versions.join(", ");
    steps.push(!was ? `installed ${version}` : was === version
      ? `reinstalled ${version}, whose files were missing or changed` : updated(was, version, version));
  }
  if (!before.enabled || !before.installed) {
    await withServer(home, (server) => enablePlugin(server, context, root));
    if (before.intact) steps.push("enabled it");
  }
  steps.push(...await withServer(home, (server) => trustHooks(server, context, root)));
  return steps;
}

function fetchFailed(tag, ref, err) {
  const stays = ref ? `on ${ref}` : "unpinned";
  return `Codex could not fetch ${tag}, so the marketplace stays ${stays} (${err.message.split("\n")[0]})`;
}

// Codex's auto-upgrade moves a Git marketplace only when the hash `git
// ls-remote` reports for its ref differs from the commit it installed, so a
// lightweight tag, as each release's is, holds it. The ref is written before
// `upgrade` makes Codex fetch it, so an app-server that starts in between,
// such as the installer's own, fetches the tag too. Restore the old ref if
// the active home fails to fetch the tag that staging verified.
async function pinMarketplace(home, trusted, tag, upgrade) {
  const keyPath = `marketplaces.${MARKETPLACE}.ref`;
  const pinned = await withServer(home, async (server) => {
    const { config, layers } = await server.request("config/read", { includeLayers: true });
    if (!trustedOnly(marketplaceSources(config), trusted)) return null;
    const user = layers.find((layer) => layer.name.type === "user");
    const written = await server.request("config/value/write", { keyPath, value: tag, mergeStrategy: "replace", expectedVersion: user.version });
    return { was: config.marketplaces[MARKETPLACE].ref ?? null, version: written.version };
  });
  if (!pinned) return [];
  try {
    upgrade();
  } catch (err) {
    await withServer(home, (server) =>
      server.request("config/value/write", { keyPath, value: pinned.was, mergeStrategy: "replace", expectedVersion: pinned.version }),
    );
    return [fetchFailed(tag, pinned.was, err)];
  }
  return [`pinned the marketplace to ${tag} (was ${pinned.was ?? "unpinned"})`];
}

// A local directory is read in place and has no tag to pin.
export function pinCheck(marketplace, tag, hint) {
  if (marketplace?.source_type === "local") return check("marketplace pin", true, "none, since a local directory has no tag");
  const ref = marketplace?.ref;
  return check("marketplace pin", ref === tag, !marketplace ? "no marketplace" : ref === tag ? tag : `${ref ?? "none"}, expected ${tag}`, hint);
}

function completeHooks(hooks, pin, root) {
  return hooks.length === 2 && ["sessionStart", "preToolUse"].every((event) =>
    hooks.some((h) => h.eventName === event && isPinned(h, pin, root)));
}

// One app-server session checks the marketplace source, lists the hooks, and
// writes the trust. The write names the config version the source check read,
// so Codex refuses it when config.toml changed in between. A config write
// also makes Codex read the hooks files again, so the listing after it shows
// a hooks file that changed since the check, and then the trust is taken
// back. `upsert`: `replace` would drop the user's other trusted hooks. An
// entry from any other hooks file stays untrusted, and doctor names it.
async function trustHooks(server, context, root) {
  const { codexHook: pin } = context;
  const { config, layers } = await server.request("config/read", { includeLayers: true });
  if (!expectedMarketplace(config, context)) return [];
  const user = layers.find((layer) => layer.name.type === "user");
  const hooks = await pluginHooks(server);
  if (!verified(root, context) || !completeHooks(hooks, pin, root)) return [];
  const pending = hooks.filter((h) => h.trustStatus === "untrusted" || h.trustStatus === "modified");
  if (!pending.length) return [];
  const written = await server.request("config/value/write", {
    keyPath: "hooks.state",
    mergeStrategy: "upsert",
    value: Object.fromEntries(pending.map((h) => [h.key, { trusted_hash: h.currentHash }])),
    expectedVersion: user.version,
  });
  const listed = new Map();
  const now = (h) => listed.get(h.key) ?? {};
  const same = (h) => now(h).command === h.command && now(h).currentHash === h.currentHash;
  let failed;
  try {
    for (const hook of await pluginHooks(server)) listed.set(hook.key, hook);
    failed = verified(root, context) && completeHooks([...listed.values()], pin, root)
      ? hooks.filter((h) => now(h).trustStatus !== "trusted" || !same(h)) : hooks;
  } catch {
    failed = hooks;
  }
  if (failed.length) {
    await server.request("config/value/write", { keyPath: "hooks.state", mergeStrategy: "replace", value: user.config.hooks?.state ?? null, expectedVersion: written.version });
    const status = (h) => `${h.key} ${now(h).trustStatus ?? "unlisted"}${same(h) ? "" : " with another entry"}`;
    throw new Error(`Codex lists ${failed.map(status).join(", ")} after the trust write, so the installer took that trust back`);
  }
  return pending.map((h) => `trusted hook ${h.key} (was ${h.trustStatus})`);
}

export async function doctorCodex(home, context) {
  const { source, trusted, version, skills, codexHook } = context;
  const root = join(cacheDir(home.dir), version);
  checkCache(home.dir, context.pluginRoot);
  const hint = installHint(source);
  return withServer(home, async (server) => {
    const state = await pluginState(server, home.dir, context);
    const hooks = await pluginHooks(server);
    const warnings = hooks.length ? [] : await pluginHookWarnings(server, home.dir);
    const listed = (await server.request("skills/list", { cwds: [neutralCwd()] })).data.flatMap((entry) => entry.skills);
    const named = listed.map((skill) => ({ path: skill.path, kind: sameNameSkill(skill.name, skill.path, skills) }));
    const plain = named.filter((s) => s.kind === "copy").map((s) => s.path);
    const others = named.filter((s) => s.kind === "other").map((s) => s.path);
    const few = (paths) => paths.slice(0, 5).join(", ") + (paths.length > 5 ? ` and ${paths.length - 5} more` : "");
    const installed = state.versions.join(", ");
    const good = state.intact && completeHooks(hooks, codexHook, root) && hooks.every((h) => h.trustStatus === "trusted");
    return [
      marketplaceCheck(state.sources, { source, trusted }, `remove it with \`CODEX_HOME=${home.dir} codex plugin marketplace remove ${MARKETPLACE}\``),
      pinCheck(state.marketplace, `v${version}`, hint),
      check(
        "installed",
        state.installed && installed === version && state.intact,
        !state.installed
          ? "not installed"
          : state.versions.length && installed !== version
            ? `${installed}, expected ${version}`
            : state.intact
              ? installed
              : `its files in ${join(cacheDir(home.dir), installed)} are missing or changed`,
        hint,
      ),
      check("enabled", state.enabled, state.enabled ? "yes" : "no", hint),
      check(
        "plugin hooks trusted",
        good,
        hooks.length
          ? hooks.map((h) => `${h.key} ${h.trustStatus}${state.intact && isPinned(h, codexHook, root) ? "" : `, not from the ${codexHook.path} this release pins`}`).join("; ")
          : ["no pstack@oms hooks listed", ...warnings.map((warning) => `Codex: ${warning}`)].join("; "),
        hooks.some((h) => h.trustStatus === "modified")
          ? `${hint}; Codex 0.164 and later turn the hook off whenever the plugin's files change, as each update does`
          : hint,
      ),
      check(
        "no plain copies of plugin skills",
        plain.length === 0,
        plain.length ? few(plain) : "none",
        "delete these copies, for example from ~/.agents/skills; the plugin ships the same skills",
      ),
      ...(others.length ? [sameNameCheck(few(others), "Codex")] : []),
    ];
  });
}
