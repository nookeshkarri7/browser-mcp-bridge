# Changelog

All notable changes to this project are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Fixed
- The extension no longer flickers between connected and not connected when it runs in several Chrome profiles at once. The server used to keep a single extension connection and drop the previous one whenever another profile connected.
- "WebSocket is already in CLOSING or CLOSED state" error when the connection closed while a command was running.
- Several sessions working in the same Chrome profile no longer stall each other: a prompt (`ask_human` or an Ask-site confirmation) from a session that has ended is dropped at once, instead of holding up every prompt queued behind it until it timed out.

### Added
- Sessions list in the side panel: the last 10 agent sessions, newest first, each with an estimate of its browser tool tokens, how long it ran, its time in the browser and its number of calls. The Agent activity log now shows the last 10 actions.
- Several Chrome profiles connected at the same time. Each profile is named after the Google account it is signed in to (or a name typed in Settings → Profile name; this needs the new `identity` and `identity.email` permissions), and the new `profiles` tool lists them or picks the one a session works in.
- MIT license, contributing guide, code of conduct, security policy, issue and PR templates, CI and Dependabot.
- npm package metadata and a `browser-mcp-bridge` bin entry for the server.

### Changed
- Side panel redesigned (designed by Claude on claude.ai): one flat light/dark theme following the system setting, a status bar with an icon, a raised card for prompts, compact rule and helper rows, and the new Sessions list. Needs Chrome 123 or newer (was 116) for the theme's `light-dark()` colours.
- Server package version aligned with the extension (0.6.0).

## [0.6.0]

First public release.

### Added
- MCP server (stdio) with a token-protected WebSocket bridge on 127.0.0.1:17890, and `npm run setup` to register it with Claude Code and Codex.
- Tools: `tabs_list`, `tab_open`, `tab_switch`, `tab_close`, `navigate`, `read_page`, `click`, `type`, `hover`, `press`, `scroll`, `screenshot`, `downloads`, `upload`, `pdf`, `history`, `windows`, `helpers`, `ask_human`, `batch`.
- Actions return a diff of what changed; iframes and open shadow DOM are read.
- Opt-in trusted input through `chrome.debugger`.
- Site rules (allow / ask / block), agent tab group, side panel with connection status and activity log.
- Several agent sessions can share one browser.

[Unreleased]: https://github.com/nookeshkarri7/browser-mcp-bridge/compare/v0.6.0...HEAD
[0.6.0]: https://github.com/nookeshkarri7/browser-mcp-bridge/releases/tag/v0.6.0
