# Security policy

This extension lets a local AI agent act as you in your logged-in browser, so security reports matter a lot here.

## Supported versions

Only the latest release gets fixes.

## Reporting a vulnerability

Please **do not open a public issue**. Report privately through [GitHub security advisories](https://github.com/nookeshkarri7/browser-mcp-bridge/security/advisories/new) or by email to **nookesh@qranalytica.com**.

Include what an attacker can do, the steps to reproduce, and the versions you tested. Expect a first reply within 7 days.

## In scope

- Anything other than the extension connecting to the server, or anything without the token driving the browser (web pages, other local programs, other origins)
- Bypassing site rules (Block / Ask) through any tool, `batch` or `helpers`
- The token leaking (logs, page content, tool output)
- The server listening on anything other than 127.0.0.1

## Out of scope

- What an agent you connected does with the access you gave it. Use site rules to limit it.
- Chrome's own limits (for example the "being debugged" bar shown with trusted input)

## How the bridge is protected

See [Security](README.md#security) in the README: the server binds 127.0.0.1 only, accepts only `chrome-extension://` origins carrying the token from `~/.browser-mcp-bridge-token`, and site rules are enforced inside the extension for every command.
