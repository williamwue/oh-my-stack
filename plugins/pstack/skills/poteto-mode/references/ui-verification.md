# Verify a web or Electron interaction

Use the project's verification skill and test runner first. For a one-off check, reuse its browser or Electron setup. Use the examples below only when the project lacks a check for the behavior and the host permits local automation. Keep dependencies unchanged.

For requested browser work, follow the active host rules, the user's choice of browser and the project's instructions. A missing tab alone does not authorize a switch to another driver. Keep project tests separate from the user's browser session.

## Check one state change

1. Name the starting state, the user's action and the visible result. Use disposable test data.
2. Identify the target by a unique app marker. Stop if several windows match or none does.
3. Inspect the current screen or accessibility tree. Prefer roles and labels. If you need coordinates, take a fresh screenshot first.
4. Perform one action. After navigation or a layout change, inspect the new state and resolve the next target again.
5. Check the visible result. Report what changed and what you could not verify. A successful click alone proves only that the input was sent.

Use a clean fixture for screenshots. Get explicit permission before saving sensitive screenshots, traces or heap snapshots. Keep private URLs, headers and tokens out of reports.

## Web example

Use a project with Playwright already available. Start the local test app with its documented command. Adapt the accessible names to the real page. This example expects a collapsed Filters button and a filter group that appears when the button expands.

Run `node filters.mjs <local-url>` from the project's test environment. The script saves both states in a fresh temporary directory.

```javascript
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";

const url = new URL(process.argv[2]);
if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) throw new Error("Expected a local test app");
const browser = await chromium.launch();
try {
	const page = await browser.newPage();
	await page.goto(url.href);
	const button = (expanded) => page.getByRole("button", { name: "Filters", exact: true, expanded });
	const filters = page.getByRole("group", { name: "Filters", exact: true });
	await button(false).waitFor();
	await filters.waitFor({ state: "hidden" });
	const dir = await mkdtemp(join(tmpdir(), "filters-"));
	console.log(dir);
	await page.screenshot({ path: join(dir, "before.png") });
	await button(false).click();
	await button(true).waitFor();
	await filters.waitFor();
	await page.screenshot({ path: join(dir, "after.png") });
} finally {
	await browser.close();
}
```

## Electron example

Launch a disposable instance with the project's test launcher and a fresh user data directory. Enable the Chromium DevTools Protocol (CDP) on loopback only. Use the port reported by that instance. Never attach to a personal profile.

Wait for the app to finish loading. Replace the test ID and accessible names with markers from the app. Run `node settings.mjs <port>` to check that the editor opens its Settings dialog.

```javascript
import { chromium } from "playwright";

const port = Number(process.argv[2]);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Expected a local debug port");
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
try {
	const editors = [];
	for (const page of browser.contexts().flatMap((context) => context.pages())) {
		if (await page.getByTestId("editor-root").isVisible()) editors.push(page);
	}
	if (editors.length !== 1) throw new Error(`Expected one editor, found ${editors.length}`);
	const [editor] = editors;
	const dialog = editor.getByRole("dialog", { name: "Settings", exact: true });
	await dialog.waitFor({ state: "hidden" });
	await editor.getByRole("button", { name: "Settings", exact: true }).click();
	await dialog.waitFor();
	console.log("Settings dialog opened in the editor");
} finally {
	await browser.close();
}
```

## Diagnose a failure and clean up

- For a slow action, trace just that interaction. Compare the same input, viewport and data. Use a CPU profile to locate long tasks.
- For a missing response, inspect request timing and status. For a rendering issue, compare the same view before and after the action.
- For suspected memory growth, repeat the same open and close sequence. Check retained objects after returning to the initial state.

Stop recordings even on failure. Close only the tabs, test processes and debug sessions you created. Remove disposable profiles and unneeded captures. Share only the evidence needed to reproduce the result.

Adapted from [Cursor Team Kit](https://github.com/cursor/plugins/tree/e46364b8be46000b7df0f260550cd712afbb8d36/cursor-team-kit/skills) under the [Cursor MIT license](licenses/LICENSE-cursor-team-kit) and [t3-pstack v3.1.2](https://github.com/chhoumann/t3-pstack/tree/98fe7ae48ddfa2885a1768e100a3beceb15f6fe2/plugins/pstack/skills) under the [t3-pstack MIT license](licenses/LICENSE-t3-pstack).
