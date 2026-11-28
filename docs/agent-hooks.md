# Agent hooks (Antigravity)

`.agents/hooks.json` registers one hook group, `lint-on-edit`:

| Event | Command | Effect |
|---|---|---|
| `PostToolUse` on `write_to_file`, `replace_file_content`, `multi_replace_file_content` | `scripts/hooks/agent_lint.py record` | Remembers the edited file in `.git/agent-hooks/edited` |
| `Stop` | `scripts/hooks/agent_lint.py stop` | Lints the remembered files; on findings it returns `{"decision":"continue"}` with them, so the agent fixes them before finishing |

Antigravity's `PostToolUse` has no way to send output back to the agent, so
linting runs at `Stop`. The same findings are reported only once; a second
stop with no change ends normally (loop guard).

The linter is Biome or ESLint from `node_modules/.bin`; without either it runs
a pinned Biome through `npx` (first run downloads it). Disable it with
`"enabled": false` in the group, or from **… > Customizations > Hooks**.

Feature-level gates are framework lifecycle hooks (`hooks/`, `./check.sh`).
