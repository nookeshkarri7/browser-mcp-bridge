# Contributing

Thanks for helping. Bug reports, fixes, new tools and docs are all welcome.

## Set up

You need Node.js 20+ and Chrome 123+.

```bash
git clone https://github.com/nookeshkarri7/browser-mcp-bridge.git
cd browser-mcp-bridge/server
npm install          # also downloads Chrome for Testing for the e2e test
npm run lint
npm test             # selftest.js (no browser) + e2e.js (headless Chrome + the extension)
```

`e2e.js` needs port 17890 free. If an agent session is using the bridge, run it beside the session on another port:

```bash
BRIDGE_PORT=17891 node e2e.js
```

To try your changes by hand, load `extension/` unpacked in `chrome://extensions`, press its reload icon after each change, and start a new agent session so it starts your `server/index.js`.

## Layout

| Path | What it is |
|---|---|
| `server/index.js` | MCP server (stdio) and the WebSocket bridge on 127.0.0.1. Tool definitions live in `tools` |
| `server/setup.js` | Registers the server with Claude Code / Codex and prints the token |
| `server/selftest.js`, `server/e2e.js` | Tests |
| `extension/background.js` | Service worker: runs each command (`handlers`), site rules, tab groups |
| `extension/page.js` | Injected into pages: element refs, reading, diffs |
| `extension/panel.*` | Side panel: connection, site rules, activity log, `ask_human` prompts |
| `store/` | Chrome Web Store listing text and privacy policy |

## Adding a tool

1. Add a row to `tools` in `server/index.js`.
2. Add a function with the same name to `handlers` in `extension/background.js`.
3. Make sure site rules apply if it reads or acts on a page.
4. Add the name to the tool list in `server/selftest.js`, cover it in `server/e2e.js`, and add a row to the README's tool table.

## Pull requests

- Keep each PR to one change, and explain the why in the description.
- `npm run lint` and `npm test` must pass. CI runs both on Node 20 and 22.
- Keep tool output compact. Every extra line is text the agent has to read.
- Add a line to `CHANGELOG.md` under **Unreleased**.

By contributing you agree that your work is released under the [MIT License](LICENSE) and that you follow the [Code of Conduct](CODE_OF_CONDUCT.md).
