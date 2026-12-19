// OpenCode: T3 starts each opencode instance as `opencode serve`, and OpenCode
// loads every file in its config's plugins folder, <config>/plugins, where
// <config> is $XDG_CONFIG_HOME/opencode, else ~/.config/opencode. The
// installer keeps a copy of the plugin at <config>/pstack and writes
// <config>/plugins/pstack.js, which re-exports the copy's opencode/index.js.
// That module adds the skills and routing text for standalone OpenCode and
// injects OMS's T3 model context when T3's orchestration heading is present.
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import { check, managedCopy, preserveExtras, pluginIntact, readJson, swapInCopy } from "./common.mjs";

const MANIFEST = ".claude-plugin/plugin.json";
const PLUGIN_FILES = [
  "opencode/index.js",
  "lib/model-sheet.mjs",
  "hooks/session-start-opencode.md",
  "hooks/session-start-t3-models.md",
];

const copyPath = (home) => join(home.dir, "pstack");
const entryPath = (home) => join(home.dir, "plugins", "pstack.js");
const legacyCopyPath = (home) => join(home.dir, "t3-pstack");
const legacyEntryPath = (home) => join(home.dir, "plugins", "t3-pstack.js");
export const entryFile = (copy) => `export { default } from ${JSON.stringify(pathToFileURL(join(copy, "opencode", "index.js")).href)};\n`;

const manifestOf = (path) => (existsSync(join(path, MANIFEST)) ? readJson(join(path, MANIFEST)) : undefined);
const ours = (path) => !existsSync(path) || manifestOf(path)?.name === "pstack";
const intact = (path, { pluginRoot, skills }) =>
  pluginIntact(path, MANIFEST, skills) &&
  PLUGIN_FILES.every((file) => existsSync(join(path, file)) && readFileSync(join(path, file)).equals(readFileSync(join(pluginRoot, file))));
const entryLoads = (home) => existsSync(entryPath(home)) && readFileSync(entryPath(home), "utf8") === entryFile(copyPath(home));

export function installOpenCode(home, { pluginRoot, version, skills }) {
  const path = copyPath(home);
  managedCopy(path, pluginRoot);
  const legacy = legacyCopyPath(home);
  const hasLegacy = managedCopy(legacy, pluginRoot, true);
  const oldEntry = legacyEntryPath(home);
  const former = `export { default } from ${JSON.stringify(pathToFileURL(join(legacy, "hooks/opencode.mjs")).href)};\n`;
  for (const [entry, allowed] of [[entryPath(home), [entryFile(path)]], [oldEntry, [entryFile(legacy), former]]]) {
    const stat = lstatSync(entry, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || !allowed.includes(readFileSync(entry, "utf8")))) {
      throw new Error(`unrecognized OpenCode loader at ${entry}. Review and move it aside before updating`);
    }
  }
  const before = manifestOf(path)?.version;
  const steps = [];
  if (before !== version || !intact(path, { pluginRoot, skills })) {
    swapInCopy(pluginRoot, path, undefined, (old) => {
      managedCopy(old, pluginRoot);
      preserveExtras(old, pluginRoot, dirname(home.dir), steps);
    });
    steps.push(before === undefined ? `installed ${version}` : before === version ? `reinstalled ${version}, whose files were missing or changed` : `updated ${before} to ${version}`);
  }
  if (!entryLoads(home)) {
    mkdirSync(dirname(entryPath(home)), { recursive: true });
    writeFileSync(entryPath(home), entryFile(path), { flag: "wx" });
    steps.push(`wrote ${entryPath(home)}`);
  }
  if (existsSync(legacyEntryPath(home))) {
    rmSync(legacyEntryPath(home), { force: true });
    steps.push(`removed legacy ${legacyEntryPath(home)}`);
  }
  if (hasLegacy) {
    preserveExtras(legacy, pluginRoot, dirname(home.dir), steps);
    rmSync(legacyCopyPath(home), { recursive: true, force: true });
    steps.push(`removed legacy ${legacyCopyPath(home)}`);
  }
  return steps;
}

export function doctorOpenCode(home, { pluginRoot, version, skills, hint }) {
  const path = copyPath(home);
  if (!ours(path)) return [check("installed", false, `${path} is not a pstack copy`, `move it, then ${hint}`)];
  const installed = manifestOf(path)?.version;
  const whole = intact(path, { pluginRoot, skills });
  const entry = entryPath(home);
  const loads = entryLoads(home);
  const checks = [
    check(
      "installed",
      installed === version && whole,
      !installed ? "not installed" : installed !== version ? `${installed}, expected ${version}` : whole ? installed : `${installed}, but its files at ${path} are missing or changed`,
      hint,
    ),
    check("plugin entry", loads, loads ? entry : existsSync(entry) ? `${entry} does not load ${path}` : `${entry} is missing`, hint),
  ];
  if (existsSync(legacyEntryPath(home)) || existsSync(legacyCopyPath(home))) {
    checks.push(check("legacy", false, "legacy t3-pstack OpenCode files still exist", hint));
  }
  return checks;
}
