// A saved sheet records `# defaults: <n>`, and setup treats a role line that
// equals a preset of that version as never chosen, so it follows a later
// default. A default changed without a new version compares old sheets with
// the wrong presets and pins every untouched role to its old value.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { candidateSheet, parseSheet, RELEASED_DEFAULTS, SHEET_DEFAULTS } from "../plugins/pstack/skills/setup-pstack/scripts/t3-sheet.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const models = JSON.parse(readFileSync(join(root, "plugins/pstack/models.t3.json"), "utf8"));
const catalog = JSON.parse(readFileSync(join(root, "tests/fixtures/t3-catalog.json"), "utf8"));
const current = { defaultBudget: models.defaultBudget, roles: Object.fromEntries(models.roles.map(({ role, tier }) => [role, models.tiers[tier]])) };

// The sheet a release with this default set wrote, as candidateSheet still writes it.
const sheetFrom = (set, version, budget) => candidateSheet(
  { roles: Object.keys(set.roles).map((role) => ({ role, tier: role })), tiers: set.roles, defaultBudget: set.defaultBudget, sessionHook: "on" },
  { budget, catalog },
).replace(/^# defaults: \d+$/m, `# defaults: ${version}`);
const lines = (sheet) => Object.fromEntries(parseSheet(sheet).map(({ key, value }) => [key, value]));

test("the current sheet version records exactly the built-in T3 defaults", () => {
  const fix =
    `plugins/pstack/models.t3.json differs from the defaults sheet version ${SHEET_DEFAULTS} released. ` +
    `Raise SHEET_DEFAULTS in plugins/pstack/skills/setup-pstack/scripts/t3-sheet.mjs and add the new set as ` +
    `RELEASED_DEFAULTS[${SHEET_DEFAULTS + 1}], so saved sheets that kept the old defaults move to the new ones.`;
  expect(RELEASED_DEFAULTS[SHEET_DEFAULTS], fix).toEqual([current]);
  for (const [version, sets] of Object.entries(RELEASED_DEFAULTS)) {
    if (Number(version) > 4) expect(sets, `RELEASED_DEFAULTS[${version}] holds one set`).toHaveLength(1);
  }
});

describe("an untouched sheet from an earlier default set moves to the current defaults", () => {
  const cases = Object.entries(RELEASED_DEFAULTS)
    .filter(([version]) => Number(version) < SHEET_DEFAULTS)
    .flatMap(([version, sets]) => sets.flatMap((set, i) => ["small", "medium", "large"].map((budget) => [version, i, budget, set])));
  test.each(cases)("defaults %s set %i at %s budget", (version, _, budget, set) => {
    const fresh = candidateSheet(models, { budget, catalog });
    expect(candidateSheet(models, { budget, current: sheetFrom(set, version, budget), catalog })).toBe(fresh);
  });
});

test("an explicit choice that equals an earlier default survives the move", () => {
  const [released] = RELEASED_DEFAULTS[4].slice(-2);
  const saved = sheetFrom(released, 4, "medium").replace("# budget: medium (high)\n", "# budget: medium (high)\n# override: swarm workers\n");
  const next = lines(candidateSheet(models, { budget: "medium", current: saved, catalog }));
  expect(next["swarm workers"]).toBe(released.roles["swarm workers"]);
  expect(next["swarm workers"]).not.toBe(current.roles["swarm workers"]);
  expect(next["judgment and prose"]).toBe(lines(candidateSheet(models, { budget: "medium", catalog }))["judgment and prose"]);
});

test("a handwritten value that no release shipped stays", () => {
  const saved = sheetFrom(RELEASED_DEFAULTS[4].at(-2), 4, "medium").replace(/^bug-fix: .+$/m, "bug-fix: codex/gpt-6.2-astra reasoningEffort=xhigh");
  expect(lines(candidateSheet(models, { budget: "medium", current: saved, catalog }))["bug-fix"]).toBe("codex/gpt-6.2-astra reasoningEffort=xhigh");
});
