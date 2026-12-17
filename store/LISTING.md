# Chrome Web Store listing: Browser MCP Bridge 0.6.0

Upload: `dist/browser-mcp-bridge-0.6.0.zip` (manifest.json at the root, runtime files only).

## Store listing tab

- **Name** (from manifest): Browser MCP Bridge
- **Summary** (manifest description, 132 chars max): Lets local AI agents (Claude Code, Codex) drive this browser over MCP. Connects only to 127.0.0.1.
- **Category:** Developer Tools
- **Language:** English
- **Icon:** icon128.png (in the ZIP)
- **Screenshot** (1280x800, at least 1): `store/screenshot-1.png`
- **Small promo tile** (440x280, required): `store/promo-small.png`
- **Marquee** (1400x560, optional): skip
- **Homepage / support URL:** the public page or repo that hosts the companion server (see "Before you submit")

### Description

```
Browser MCP Bridge lets the AI coding agents on your own computer, such as Claude Code and Codex, use your real Chrome: open tabs, read pages, click, type, upload and download files, and take screenshots, in the browser where you are already signed in.

How it works
- A small companion server (Node.js, free, open source) runs on your computer as an MCP server for your agent.
- The extension connects to that server at 127.0.0.1 only, using a private token you paste once. Nothing connects over the internet.
- Your agent then calls browser tools: tabs, navigate, read_page, click, type, press, scroll, screenshot, upload, downloads, pdf, history, windows and ask_human.

You stay in control
- Site rules: set any site to Allow, Ask or Block. Blocked sites can't be read or touched. Ask sites wait for your Allow or Deny in the side panel before every action.
- The side panel shows which agent is connected and an activity log of every command.
- Agent tabs are kept in their own "Agent" tab group.
- Trusted input (real mouse and keyboard events through Chrome's debugger) is off until you turn it on.

Privacy
The extension has no account, no analytics and no servers of its own. It sends page content only to the agent on your computer that you connected. That agent may pass it to its AI provider under that provider's terms.

Requires the companion server: see the support link for the one-command setup.
```

## Privacy practices tab

**Single purpose:**
Lets an AI agent running on the user's own computer operate the user's browser (read pages and act on them) through a local MCP connection.

**Permission justifications:**

| Permission | Justification |
|---|---|
| tabs | Lists, opens, switches and closes tabs when the agent asks, and reports each tab's title and URL to it. |
| tabGroups | Keeps the tabs the agent opens in a separate "Agent" tab group so the user can tell them apart from their own. |
| scripting | Injects the extension's own bundled page script to read the page's interactive elements and perform clicks, typing and scrolling the agent requests. |
| storage | Saves the user's connection token, site rules, saved step lists and the session activity log on the device. |
| alarms | Re-checks the local connection every 30 seconds so the extension reconnects when the user starts an agent session. |
| sidePanel | Shows the connection status, site-rule controls, Allow/Deny prompts and the activity log. |
| debugger | Used for actions the page can't fake: real (trusted) mouse and keyboard input when the user enables it, attaching files to upload inputs, and saving a page as PDF. Attached only for the action, then detached. |
| downloads | Lets the agent start a download and wait for it to finish, and lists recent downloads it asks about. |
| history | Lets the agent search the user's browsing history when asked (for example "the page I opened yesterday"). Pages on blocked sites are left out. |
| notifications | Alerts the user when an action on an "Ask" site is waiting for their approval. |
| identity, identity.email | Reads the email of the Google account this Chrome profile is signed in to, and uses it as the profile's name so the user can tell their local agent which profile to work in. It is sent only to the companion server on 127.0.0.1. |
| Host permission `<all_urls>` | The agent can be asked to work on any site the user chooses, so the page script must run on any page. The user limits this with Block and Ask site rules. |

**Remote code:** No. All code is in the package. The extension runs no code received from the server: it receives tool commands (for example "click element 12") and runs its own bundled handlers.

**Data usage** (tick these): Web history, User activity, Website content. Also Personally identifiable information and Authentication information, because page content the agent reads can include them.
Then certify all three:
- Not sold to third parties
- Not used or transferred for purposes unrelated to the single purpose
- Not used to determine creditworthiness or for lending

**Privacy policy URL:** publish `store/privacy-policy.md` (for example on the support site) and paste its URL.

## Reviewer notes (Distribution > Test instructions)

```
This extension needs a companion MCP server running on the same computer.
1. Install Node.js 18+. Get the server from <support URL>, then run: cd server && npm install && npm run setup
2. Load the extension, open its side panel, paste the token printed by setup, press Save and connect.
3. Start Claude Code or Codex in a terminal. The side panel shows "Connected to Claude Code".
4. Ask the agent: "open example.com and read the page". The tab opens in the "Agent" group and the action appears in the Activity log.
Without the server, the panel shows "Not connected" and the extension does nothing.
```
