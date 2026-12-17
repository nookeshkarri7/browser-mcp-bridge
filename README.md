# Browser MCP Bridge

**Let Claude Code, Codex or any MCP client use your real, logged-in Chrome.**

[![CI](https://github.com/nookeshkarri7/browser-mcp-bridge/actions/workflows/ci.yml/badge.svg)](https://github.com/nookeshkarri7/browser-mcp-bridge/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
![Version](https://img.shields.io/badge/version-0.6.0-blue)
![Node](https://img.shields.io/badge/node-%3E%3D20-brightgreen)
![Chrome](https://img.shields.io/badge/Chrome-123%2B-4285F4)
[![MCP](https://img.shields.io/badge/MCP-server-8A2BE2)](https://modelcontextprotocol.io)

A Chrome extension plus a small local MCP server. Your agent keeps running in its own app; the extension is its hands in your browser, where you are already signed in.

No API keys, no cloud, no chat window. Everything stays on `127.0.0.1`.

<!-- TODO screenshot / demo: add a GIF of an agent working in Chrome with the side panel open.
     `cd server && node store-assets.js` (port 17890 free) renders store/screenshot-1.png, which works as a start:
![Side panel showing a connected agent and its activity log](store/screenshot-1.png) -->

```
Claude Code / Codex ──stdio (MCP)──► server/index.js ──WebSocket 127.0.0.1:17890 + token──► extension service worker ──► chrome.tabs / scripting / tabGroups
                                                                                                    └──► side panel: status + live activity log
```

## Features

- **20 browser tools** for agents: tabs, navigate, read the page, click, type, hover, press keys, scroll, screenshot, upload, download, PDF, history, windows, reusable helpers, `batch`, and `ask_human` for CAPTCHAs and 2FA.
- **Fast by design**: actions return only what changed, so the agent rarely needs to re-read the page.
- **Your real session**: works on sites you are logged in to, in iframes and open shadow DOM.
- **You stay in control**: per-site rules (allow / ask / block), agent tabs in their own tab group, and a side panel showing every action live, plus each of the last 10 sessions' estimated tokens and time.
- **Trusted input** (opt-in) for sites that ignore scripted clicks.
- **Several agents at once**: Claude Code and Codex sessions can share one browser.
- **Several Chrome profiles at once**: each is named after its signed-in Google account (or a name you type), and you tell the agent which one to use.
- **Local only**: the server listens on 127.0.0.1 and accepts only the extension with your private token.

## Requirements

- [Node.js](https://nodejs.org) 20 or newer
- Chrome (or another Chromium browser that loads unpacked extensions) 123 or newer
- An MCP client: [Claude Code](https://claude.com/claude-code), Codex CLI, or any other

## Setup

```bash
git clone https://github.com/nookeshkarri7/browser-mcp-bridge.git
cd browser-mcp-bridge/server
npm install
npm run setup
```

1. `npm run setup` registers the bridge as the MCP server `chrome-bridge` with every CLI it finds (Claude Code for all your projects, and Codex), then prints the next steps and your token. `npm run setup -- --dry-run` shows the commands without running them.
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and pick the `extension/` folder. (After updating, press the reload icon on the card.)
3. Click the extension icon to open the side panel, go to **Connection**, paste the token and press **Save and connect**.
4. Start a **new** Claude Code or Codex session. The side panel says **Connected to Claude Code** (or Codex) and shows every action with its timing.

Manual registration, if you prefer: `claude mcp add --scope user chrome-bridge -- node <path>/server/index.js`, or `codex mcp add chrome-bridge -- node <path>/server/index.js`. For other MCP clients, add a stdio server that runs `node <path>/server/index.js`.

Print your token again any time with `node server/index.js --token`. It is stored in `~/.browser-mcp-bridge-token`.

## Usage

Once connected, just ask your agent in plain language:

```text
> Open my GitHub notifications and summarise what needs a reply.
> Fill in the contact form on example.com with my details and stop before submitting.
> Download the latest invoice PDF from the billing page.
```

The agent calls the tools itself. A typical exchange looks like this:

```text
tab_open  { "url": "https://github.com/notifications" }     → the page: title, text, elements as [ref]
click     { "ref": 12 }                                       → only what changed
batch     { "steps": [
            { "tool": "type",  "args": { "selector": "label=Email", "text": "me@example.com" } },
            { "tool": "click", "args": { "selector": "label=Send" } } ] }   → a whole form in one round trip
```

Set private sites (banking, email) to **Block** in the side panel before you start. See [Security](#security).

### Several Chrome profiles

Install the extension in each Chrome profile, paste the same token in each, Each profile is named after the Google account it is signed in to (for example `you@work.com`); to use a shorter name, type one under **Settings → Profile name** (for example `work`). All of them stay connected at the same time. Then tell your agent which one to use:

```text
> Use the work profile and check my Jira board.
```

The agent calls `profiles` with `use: "work"`, and from then on that session works in the `work` profile. Without a pick it uses the profile that connected first. Different sessions can work in different profiles at once.

## Configuration

| Setting | Where | Default | What it does |
|---|---|---|---|
| Token | `~/.browser-mcp-bridge-token` | created on first run | Shared secret the extension must send. Delete the file to make a new one, then paste the new token in the side panel |
| Site rules | Side panel | every site allowed | Allow / Ask / Block per site, plus a rule for "every other site" |
| Profile name | Side panel → Settings | the profile's signed-in Google account email, else `profile-` + 4 characters | The name you give the agent to pick this Chrome profile |
| Trusted input | Side panel checkbox | off | Real input events through `chrome.debugger` |
| `BRIDGE_PORT` | environment variable | `17890` | Server port. The extension always dials 17890, so change this only for tests (`BRIDGE_PORT=17891 node e2e.js` copies the extension with that port) |
| `BRIDGE_WAIT_MS` | environment variable | `35000` | How long a tool call waits for the extension to answer |

There is no `.env` file: the server is started by your agent, and the token lives in your home folder, not in the repo.

### Why a local bridge, not native messaging

Claude Code and Codex start MCP servers themselves, over stdio. Chrome native messaging also wants to start its host process itself, so the two can't share one process, and every native host also needs registry entries. Instead, the server your agent starts listens on `127.0.0.1` only, and the extension connects to it. The server accepts only `chrome-extension://` origins carrying the token from `~/.browser-mcp-bridge-token`, so web pages and other local programs without the token can't drive your browser.

Tests (from `server/`): `npm test` runs `selftest.js` (no Chrome) and `e2e.js`, which launches Chrome for Testing with the extension and drives it through the MCP server. The test page covers an iframe, shadow DOM, a `<label>`, and a button that rejects scripted clicks. `TIMING=1 node e2e.js` prints how long each tool takes. Port 17890 must be free (no agent session running).

**Trusted input** (side panel checkbox): clicks, hovers, typing and keys go through `chrome.debugger` as real input events (`isTrusted: true`). Use it when a site ignores the agent's clicks, or when Tab or shortcuts are needed. Chrome shows a "started debugging this browser" bar while it is on. Untick it to detach.

## Tools

| Tool | What it does |
|---|---|
| `profiles` | List the connected Chrome profiles, or pick the one this session works in (`use`) |
| `tabs_list` | All tabs, each marked `owner: agent` or `user` |
| `tab_open` / `tab_switch` / `tab_close` | Agent tabs go into a purple **Agent** tab group, apart from yours. `tab_open` with a URL returns the page, like `read_page` |
| `navigate` | goto / back / forward / reload. Returns the page, like `read_page`, as soon as it is parsed and quiet (it does not wait for every ad and image) |
| `read_page` | Title, URL, interactive elements as `[ref]` (with labels, values, checked/disabled/expanded), page text. `filter` returns only matching lines and `text: false` only the elements, to save tokens on big pages. Includes open shadow DOM and iframes (refs like `f5:12`) |
| `click` / `type` / `hover` / `press` | Act, then return **only what changed** (new/removed elements, new text, new URL). `type` also picks `<select>` options by value or text. `press` takes combos like `Control+a`, `Shift+Tab` |
| `scroll` | By pixels or to an element |
| `screenshot` | JPEG of the visible part of the tab. Works on background tabs and minimised windows (shown for a moment, then put back) |
| `downloads` | Download a URL or link with your cookies and return the saved path, or list recent downloads. Downloads started by a `click` are reported in its result |
| `upload` | Put local files into a file input, including hidden inputs behind custom "Upload" buttons. Paths are checked on disk by the server first |
| `pdf` | Save the page as PDF into Downloads |
| `history` | Search browsing history |
| `windows` | List, open (new window gets its own Agent group), focus, close |
| `helpers` | Save a step list for the current site (`{{var}}` placeholders) and rerun it later with values, or once per item with `each` in a single call. The agent is told to create and reuse these on its own, and to list the ones it made. Steps given by ref are stored by the element's name (`label=Archive`), which also works as a selector in any tool and waits up to 3 s for the element. `read_page` names a site's helpers, so the agent finds them without asking |
| `ask_human` | Pause for something only you can do (CAPTCHA, 2FA, a decision): notification + prompt in the side panel with Done / "I won't do this" and an optional note |
| `batch` | Many steps in one call (fill a form + submit), stops at first failure |

Add a tool: one row in `tools` (`server/index.js`) + one function in `handlers` (`extension/background.js`).

## Why it is fast

The slow part of browser automation is not Chrome. It is the model round trips, each of which costs seconds. So:

1. **Actions return a diff.** A click answers "what changed", so the agent does not need a `read_page` after it. That saves one model round trip per action.
2. **`batch`.** A 6-field form plus submit is one round trip, not seven.
3. **Settle, don't sleep.** A mutation clock runs in each page all the time, so the extension knows at once whether an action changed the DOM. If it did, the action returns after 150 ms of quiet. If not, it allows 600 ms for an async reaction. The cap is 2 s, and inline-style animation churn is ignored. Other iframes are read without waiting. Measured in the e2e test: `read_page` about 90 ms, `click` about 160 ms, `type`/`press` about 620 ms (they don't mutate the DOM, so they get the 600 ms grace), `tab_open` 70–190 ms.
4. **Library injected once per document.** `page.js` is injected into each frame the first time it's needed. After that, each call is one small `executeScript`.
5. **Stable refs.** An element keeps its `[ref]` until navigation, so refs from an earlier read still work, without a re-read.
6. **Compact output.** Elements are listed as one line each (max 400), text is capped at 20k characters, link URLs are shortened (no origin for same-site links, long tracking queries become `?…`), duplicate entries are listed once, and screenshots are sent only when asked for. Less text in means faster model replies.
7. **One script call per step.** There are no persistent content scripts on every page. Code is injected only when the agent acts, so your normal browsing pays nothing.
8. **The service worker does no background work** beyond a 20 s keepalive ping.

## Feature status

What works today, what is partial, and what a Chrome extension cannot do:

| Feature | Status | Notes / workaround |
|---|---|---|
| Agents drive your logged-in browser over MCP | ✅ | Local stdio MCP server + WebSocket |
| One-click connect to Claude Code, Codex | ✅ (one command) | `npm run setup` registers with both; the side panel names the connected tool |
| Agent tabs kept apart from yours | ✅ | Tab group + `owner` field |
| Live dashboard of what the agent is doing | ✅ | Side panel activity log with timings |
| Snapshot → act → diff loop | ✅ | DOM-based, with accessible names (aria-label, aria-labelledby, `<label>`) |
| Real (trusted) mouse/keyboard input | ✅ (opt-in) | `chrome.debugger` + CDP `Input.*`. Warns when an overlay covers the target. Chrome shows a "being debugged" bar, which can't be hidden from an extension |
| Iframes, shadow DOM | ✅ | All frames read (tiny ad/tracker frames skipped). Open shadow roots pierced. Closed shadow roots can't be reached by any extension |
| Trusted clicks inside **cross-origin** iframes | ◐ | Falls back to scripted clicks, because a cross-origin frame can't see its own position. Fix later: CDP `DOM.getContentQuads` |
| Downloads, uploads, PDF save | ✅ | `chrome.downloads`. Uploads use CDP `DOM.setFileInputFiles` and PDF uses `Page.printToPDF`: both attach the debugger only for that call, so the debugging bar flashes briefly |
| History, windows, tab groups | ✅ | `chrome.history`, `chrome.windows`, one Agent group per window |
| Run a script of many steps in one call (`run`) | ◐ | `batch` covers sequences. Arbitrary JS needs an offscreen sandbox page, because MV3 forbids `eval` in the worker |
| Ask the human for help (CAPTCHA, 2FA) | ✅ | `ask_human`. Clicking the notification opens the side panel |
| Saved credentials / payment cards | ⏳ Phase 5 | Chrome's password manager has no extension API. You'd need your own encrypted vault in `chrome.storage` |
| Reusable per-site helpers / skills | ✅ | `helpers` tool + list in the side panel |
| Per-site control | ✅ | Site rules: allow / ask (confirm each action) / block (agent can't see or touch it) |
| Built-in AI chat in the side panel | ✖ not wanted | Your agent runs in Claude Code or Codex. The extension makes no AI API calls |
| Scripting `chrome://` pages and the Web Store | ❌ | Extensions can't script `chrome://` pages or the Web Store. That's a Chrome rule |

## Plan

1. ✅ **Core loop:** connect, tabs, navigate, read, click/type/hover/press with diffs, batch, agent tab group, activity panel.
2. ✅ **Fidelity:** trusted input mode, iframes, shadow DOM, better element names and values, key combos, select options, faster settle.
3. ✅ **Browser surface:** downloads, uploads, PDF, history, windows, `ask_human`.
4. ✅ **Trust:** site rules (allow / ask / block), confirmations, saved helpers.
5. **Vault:** passwords and cards stored encrypted in the extension, filled by the agent without it ever seeing them.

## Security

- Server binds 127.0.0.1 only and accepts only `chrome-extension://` origins with the token in `~/.browser-mcp-bridge-token`. Nothing leaves your machine.
- The agent acts as you, on every logged-in site. Use **Site rules** in the side panel:
  - **Block** (banking, email, anything private): the agent can't read, screenshot, navigate to, or act on it. Its tabs show as "(blocked site)" in `tabs_list`, its pages are left out of `history`, and if a click lands on it, the page content is hidden.
  - **Ask**: reading is free, but every click, type, key press, upload, download or navigation waits for you to press Allow / Allow on this site for 15 min / Deny in the side panel (plus a notification). Unanswered after 2 minutes counts as Deny.
  - "Every other site" can be set to Ask, so only sites you've allowed are free.
- Rules are checked in the extension for every command, including each step of `batch` and `helpers`, so the agent can't skip them. The 15-minute grants live in memory only, so they end when the extension's worker restarts.

## Limits

- Without trusted input, clicks and keys are synthetic (`isTrusted: false`), and Tab can't move focus. Turn on trusted input for sites that check.
- Diffs catch changes that start within 600 ms of the action. A slower network response will be missed, so call `read_page` again.
- While no agent session is running, `chrome://extensions` lists "WebSocket connection ... ERR_CONNECTION_REFUSED" errors. They're the extension's 30-second reconnect attempts and are harmless; press **Clear all**. Chrome logs failed WebSocket connections itself, so the extension can't silence them.
- MCP servers load when a session starts, so a session that was already open during setup never connects. Start a new one.
- Several agent sessions (Claude Code, Codex, or both) can use the browser at once. The first one owns port 17890 and the others relay through it; when it ends, another takes over within a few seconds. Each session keeps working in the tab it last opened or named, and a session's first `navigate` opens a tab of its own instead of taking over the one in front. `tabs_list` marks each tab's owner as `you`, `other agent`, `agent` (an earlier session's) or `user`, and sessions are told to leave other agents' tabs alone. They share one browser, so two sessions told to work in the same tab will still get in each other's way.
- The bridge works while Chrome is minimised or you are on another tab. Chrome slows hidden pages down (their timers run once a second), so actions there take about a second longer. `screenshot` has to show the tab for a moment: it restores a minimised window without focusing it, captures, and puts everything back.
- `navigate` back/forward is checked against the current site, not the destination. If it lands on a blocked site, the content is still hidden.
- `upload` can send any local file the agent names to any site. That's the same reach the agent already has on your disk. Set sensitive sites to **Ask** so you confirm each upload.
- Uploads into cross-origin iframes aren't supported yet (the file input isn't reachable from the top page's DOM tree).
- Script tools fail on `chrome://`, the Chrome Web Store and other extensions' pages. Tabs, navigation and screenshots still work there.

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) for setup, tests and how to add a tool, and follow the [Code of Conduct](CODE_OF_CONDUCT.md). Found a bug or have an idea? [Open an issue](https://github.com/nookeshkarri7/browser-mcp-bridge/issues). Security problems go through [SECURITY.md](SECURITY.md), not public issues.

## License

[MIT](LICENSE) © 2026 Nookesh Karri
