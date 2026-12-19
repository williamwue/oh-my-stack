import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isSessionHookOff, readSheetText, splitSheetLines } from "../lib/model-sheet.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const skillsDir = join(root, "skills");
const agentsDir = join(root, "agents");

// The heading of T3 Code's orchestration instructions (provider-core's
// orchestrationInstructions.ts).
export const T3_HEADING = "## T3 Code orchestration";

const inOrca = (env) => Boolean(env.ORCA_AGENT_SESSION_ID || env.ORCA_PANE_KEY);

function readFrontmatter(path) {
  const text = readFileSync(path, "utf8");
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) throw new Error(`Missing frontmatter: ${path}`);
  return { metadata: Bun.YAML.parse(match[1]), body: text.slice(match[0].length) };
}

function readSkills() {
  return readdirSync(skillsDir, { withFileTypes: true })
    .filter(
      (entry) =>
        (entry.isDirectory() || (entry.isSymbolicLink() && statSync(join(skillsDir, entry.name), { throwIfNoEntry: false })?.isDirectory())) &&
        existsSync(join(skillsDir, entry.name, "SKILL.md")),
    )
    .map((entry) => {
      const path = join(skillsDir, entry.name, "SKILL.md");
      const { metadata, body } = readFrontmatter(path);
      return { id: `pstack-${entry.name}`, name: metadata.name, description: metadata.description, path, content: body };
    });
}

// Each bundled agent keeps its Claude Code name, such as pstack:poteto-agent,
// so a skill's subagent_type names an OpenCode agent as written.
function readAgents() {
  return readdirSync(agentsDir).filter((name) => name.endsWith(".md")).map((name) => {
    const { metadata, body } = readFrontmatter(join(agentsDir, name));
    return { id: `pstack:${metadata.name}`, description: metadata.description, system: body };
  });
}

function configRoot() {
  return process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
}

function hookEnabled() {
  return !isSessionHookOff(readSheetText(join(configRoot(), "opencode", "pstack-models.md")));
}

function routingContext(mandate, systemText) {
  if (!systemText.includes(T3_HEADING)) return mandate;
  const sheetPath = join(configRoot(), "t3-pstack", "models.md");
  const text = readSheetText(sheetPath);
  if (!text) return mandate;
  const lines = splitSheetLines(text);
  if (isSessionHookOff(lines)) return "";
  const roles = lines.filter((line) => /^[a-z][a-z ,-]*: /.test(line) && !line.startsWith("session hook: "));
  if (!roles.length) return mandate;
  const meta = lines.filter((line) => /^# (defaults|budget):/.test(line));
  const intro = readFileSync(join(root, "hooks", "session-start-t3-models.md"), "utf8").trimEnd();
  return `${mandate}\n<T3_PSTACK_MODELS path="${sheetPath}">\n${intro}\n${[...meta, ...roles].join("\n")}\n</T3_PSTACK_MODELS>\n`;
}

export default {
  id: "pstack",
  async server() {
    if (inOrca(process.env)) return {};
    const mandate = readFileSync(join(root, "hooks", "session-start-opencode.md"), "utf8");
    return {
      config: async (config) => {
        config.skills ??= {};
        config.skills.paths = [...(config.skills.paths ?? []), skillsDir];
      },
      "experimental.chat.system.transform": async (_input, output) => {
        if (!hookEnabled()) return;
        const systemText = (output.system ?? []).join("\n");
        const context = routingContext(mandate, systemText);
        if (context) output.system.push(context);
      },
    };
  },
  async setup(ctx) {
    if (!ctx.session || inOrca(process.env)) return;
    const skills = readSkills();
    const routerPath = join(skillsDir, "poteto-mode", "SKILL.md");
    const mandate = readFileSync(join(root, "hooks", "session-start-opencode.md"), "utf8");
    await ctx.skill.transform((editor) => {
      for (const skill of skills) {
        if (editor.get(skill.id)) continue;
        editor.add(skill);
      }
    });
    await ctx.session.hook("context", async (event) => {
      const session = await ctx.session.get({ sessionID: event.sessionID });
      if (session.parentID || !hookEnabled()) return;
      const installedRouter = (await ctx.skill.list()).data.find((skill) => skill.id === "pstack-poteto-mode");
      if (installedRouter?.path !== routerPath) return;
      const systemText = (event.system ?? []).map((part) => part.text ?? "").join("\n");
      const context = routingContext(mandate, systemText);
      if (context) event.system.push({ type: "text", text: context });
    });
    // Last, so a failure here cannot cost the routing hook. The agent editor has
    // no add: update creates an agent it does not have yet, as a primary agent
    // with allow-all permissions. OpenCode applies opencode.json after plugins,
    // so a user's fields for the same ID override these. An agent another plugin
    // registered first stays as it is. question is denied, as for OpenCode's own
    // general subagent: a Claude Code subagent cannot ask the user either.
    const agents = readAgents();
    await ctx.agent?.transform((editor) => {
      for (const agent of agents) {
        if (editor.get(agent.id)) continue;
        editor.update(agent.id, (entry) => {
          entry.mode = "subagent";
          entry.description = agent.description;
          entry.system = agent.system;
          entry.permissions.push({ action: "question", resource: "*", effect: "deny" });
        });
      }
    });
  },
};
