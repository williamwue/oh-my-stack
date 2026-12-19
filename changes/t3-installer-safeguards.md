Adapt installer fixes from [t3-pstack v3.1.2](https://github.com/chhoumann/t3-pstack/compare/v2.11.1...v3.1.2) while keeping OMS available in standalone hosts and T3.

- Codex lists local marketplaces and decodes complete JSON-RPC lines. The installer checks staged files against the release and saves extra files before changing the marketplace tag. It verifies both OMS hooks before granting trust.
- The installer skips sensitive home paths and reports partially shared Codex homes. It rejects credentials in source URLs and removes them from marketplace diagnostics.
- OpenCode and Antigravity preserve extra files outside plugin discovery and refuse to replace unrecognized copies. Failed directory swaps restore the previous copy.
- Doctor and setup-pstack read PowerShell UTF-16LE model sheets without changing their encoding.
