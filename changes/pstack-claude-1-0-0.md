Merge [pstack-claude v1.0.0](https://github.com/michael-denyer/pstack-claude/compare/v0.9.185...v1.0.0), which carries 0.9.186–0.9.188 and a 1.0.0 version bump with no behavior change.

- Claude Code: an `orca seats:` line in the model sheet adds panel members from other harnesses when the session runs in Orca. The SessionStart hook prints the Orca notice before OMS's T3 model table.
- OMP: a `poteto-agent` call without a model is refused when the sheet saves concrete role selectors.
- Pi: Rex and Orca tabs wait for Pi to finish the agent run before closing.
- OpenCode: routing survives a denied or replaced pstack skill. OMS keeps its T3 model injection after the router check.
- `statechart`: the Lean extractor kills its process group on abort, and case tags or toolchains named after `Object.prototype` members pass through correctly.
- Restore the upstream Claude Code display name `pstack (Claude Code port)`. The plugin ID remains `pstack`.
