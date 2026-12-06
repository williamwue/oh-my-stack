# OMS

OMS ships one plugin, `pstack@oms`: michael-denyer/pstack-claude with a thin T3 Code adapter aligned with T3's native orchestration rules. Keep pstack-claude as close to upstream as possible and add only the joins.

Edit `plugins/pstack/models.t3.json` for OMS T3 defaults, then run `bun tools/generate.mjs`. A file OMS changes from pstack-claude's upstream gets an entry in `tools/forks.json`.

Run `bun tools/generate.mjs --check` and `bun test tests/`, plus `bun run typecheck`, `bun test watch-pr`, and `bunx prettier@3.6.2 --check .` in `plugins/pstack/skills/poteto-mode/scripts` when watch-pr changes. Many tests fail on native Windows for environment reasons (symlinks, file modes, CRLF, shell fakes); compare against an untouched checkout of the same upstream before calling a failure new. Report fixture, native-host, and live-session evidence separately. Never use a model call or an external write merely to run a fixture test. Do not spawn agents unless the task explicitly requests them.

Preserve personal model sheets, AGENTS.md settings, native logins, books, author attribution, and authorization records. `docs/oms-history/` is archival; preserve its facts and bytes. Source changes do not authorize installing, updating, or removing plugins in the user's host configuration.
