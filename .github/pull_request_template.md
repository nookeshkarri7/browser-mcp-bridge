## What and why

<!-- What does this change, and what problem does it solve? Link the issue: Fixes #123 -->

## How I tested it

- [ ] `npm run lint` (in `server/`)
- [ ] `npm test` (in `server/`; needs port 17890 free, or use `BRIDGE_PORT=17891 node e2e.js`)
- [ ] Tried it with a real agent session (say which: Claude Code, Codex, ...)

## Checklist

- [ ] New tool: row in `tools` (`server/index.js`) + handler in `extension/background.js` + README table + `selftest.js` tool list
- [ ] Site rules (allow / ask / block) still apply to anything new that reads or acts on a page
- [ ] `CHANGELOG.md` updated under **Unreleased**
