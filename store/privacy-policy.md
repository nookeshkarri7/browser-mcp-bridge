# Browser MCP Bridge privacy policy

Last updated: 16 December 2026

Browser MCP Bridge is a Chrome extension that lets an AI agent running on your own computer (such as Claude Code or Codex) operate your browser.

## What the extension accesses

When your connected agent asks for it, the extension reads the content, title and URL of web pages, your tab list, your browsing history and your download list, and performs actions such as clicks, typing, uploads and downloads.

To name each Chrome profile, the extension reads the email of the Google account the profile is signed in to, unless you type a name yourself. It sends that name only to the companion server on your computer.

## Where data goes

- The extension sends this data only to the companion server on your own computer, over a local connection to 127.0.0.1 protected by a token you set. It has no servers of its own, no accounts, no analytics and no advertising.
- The companion server passes the data to the AI agent you started. That agent may send it to its AI provider (for example Anthropic or OpenAI) under the agent's own privacy terms. You choose which agent to connect.
- We do not collect, sell or share any of your data.

## What is stored

The extension stores the following on your device only, in Chrome's extension storage: your connection token, your site rules, the step lists you save, and an activity log of recent commands. The activity log is cleared when the browser closes. Uninstalling the extension removes all of it.

## Your controls

Site rules let you block any site, or require your approval before every action on it. You can disconnect at any time by closing the agent session or removing the extension.

## Contact

Questions: <your support email>
