#!/usr/bin/env node
// MCP server (stdio, launched by Claude Code / Codex) + WebSocket bridge (127.0.0.1) to the Chrome extension.
// stdout is the MCP channel: log only to stderr.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import WebSocket, { WebSocketServer } from 'ws';
import { z } from 'zod';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = Number(process.env.BRIDGE_PORT || 17890);
const WAIT_MS = Number(process.env.BRIDGE_WAIT_MS || 35000);
const TOKEN_FILE = path.join(os.homedir(), '.browser-mcp-bridge-token');

if (!fs.existsSync(TOKEN_FILE)) fs.writeFileSync(TOKEN_FILE, randomBytes(24).toString('hex'), { mode: 0o600 });
const TOKEN = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
if (process.argv.includes('--token')) { console.log(TOKEN); process.exit(0); }

// ---- bridge to the extension ----
let ext = null;
let seq = 0;
const pending = new Map();

// Tells the extension which local tool (Claude Code, Codex, ...) started this server, for the side panel.
const sendHello = () => {
  const c = server.server.getClientVersion();
  if (c && ext?.readyState === 1) ext.send(JSON.stringify({ hello: { client: c.name, version: c.version } }));
};

// Sessions share the bridge. The first one owns the port and the extension's connection; later ones
// join it as peers on /peer and their calls are relayed. When the owner exits, a peer takes the port
// and the extension reconnects to it. `ext` is whoever answers this session's calls: the extension
// (owner) or the owner (peer); both speak {id, cmd, args} -> {id, result | error}.
let staleOwner = false;
const SESSION = randomBytes(4).toString('hex'); // tells the extension whose tabs are whose
function start() {
  const wss = new WebSocketServer({
    host: '127.0.0.1',
    port: PORT,
    // The extension: a chrome-extension origin. A peer: no Origin header at all, which a web page cannot do.
    verifyClient: ({ origin, req }) => {
      const u = new URL(req.url, 'http://x');
      return u.searchParams.get('token') === TOKEN && (u.pathname === '/peer' ? !origin : !!origin?.startsWith('chrome-extension://'));
    },
  });
  wss.on('listening', () => { staleOwner = false; });
  wss.on('connection', (ws, req) => {
    if (!req.url.startsWith('/peer')) { ext?.close(); console.error('[bridge] extension connected'); return answersFrom(ws); }
    ws.on('message', async (raw) => {
      let m;
      try { m = JSON.parse(raw); } catch { return; }
      if (m.id == null) return;
      const reply = await call(m.cmd, m.args, m.session).then((result) => ({ id: m.id, result }), (e) => ({ id: m.id, error: e.message }));
      if (ws.readyState === 1) ws.send(JSON.stringify(reply));
    });
  });
  wss.on('error', (e) => {
    if (e.code !== 'EADDRINUSE') return console.error(`[bridge] ${e.message}`);
    const owner = new WebSocket(`ws://127.0.0.1:${PORT}/peer?token=${TOKEN}`);
    owner.on('open', () => { staleOwner = false; console.error('[bridge] sharing the bridge of another session'); answersFrom(owner); });
    // The port's owner answered but refused us: it runs the server from before sessions could share.
    owner.on('unexpected-response', () => { staleOwner = true; owner.terminate(); });
    owner.on('error', () => {}); // 'close' follows
    owner.on('close', () => setTimeout(start, 200 + Math.random() * 300)); // owner gone: try to take the port
  });
}

function answersFrom(ws) {
  ext = ws;
  sendHello();
  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    const p = pending.get(msg.id);
    if (!p) return; // keepalive pings have no id
    pending.delete(msg.id);
    clearTimeout(p.timer);
    msg.error ? p.reject(new Error(msg.error)) : p.resolve(msg.result);
  });
  ws.on('close', () => {
    if (ext !== ws) return;
    ext = null;
    // fail in-flight calls now instead of when their timers run out
    for (const [id, p] of pending) { clearTimeout(p.timer); p.reject(new Error('Chrome extension disconnected')); pending.delete(id); }
  });
}

// Generous, because on "ask" sites an action waits up to 2 min for the user's confirmation.
// A dead extension is caught by the socket closing, not by these.
const timeoutMs = (cmd, args) => ({
  ask_human: ((args.timeoutSec ?? 300) + 10) * 1000,
  downloads: 260000, batch: 900000, helpers: 900000,
})[cmd] ?? 150000;

async function call(cmd, args, session = SESSION) {
  // The extension retries its connection every 30s, so a call made just after the session starts
  // waits for it instead of failing.
  for (const end = Date.now() + WAIT_MS; ext?.readyState !== 1 && !staleOwner && Date.now() < end;) await new Promise((r) => setTimeout(r, 200));
  if (staleOwner) {
    throw new Error(`An agent session that was started before the bridge was updated owns the browser connection (port ${PORT}) and cannot share it. Close or restart that session. This one then connects by itself within a few seconds; no need to restart it.`);
  }
  if (ext?.readyState !== 1) {
    return Promise.reject(new Error('Chrome extension is not connected. Is Chrome open, and is the token from `node index.js --token` saved in the extension side panel?'));
  }
  const id = ++seq;
  const ms = timeoutMs(cmd, args);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${cmd} timed out after ${ms / 1000}s`)); }, ms);
    pending.set(id, { resolve, reject, timer });
    ext.send(JSON.stringify({ id, cmd, args, session }));
  });
}

// ---- tools: add a row here + a handler in extension/background.js ----
const tabId = z.number().int().optional().describe('Tab id from tabs_list; defaults to the tab this session last opened or used, else the active tab');
const target = {
  ref: z.union([z.number().int(), z.string()]).optional().describe('Element ref from read_page: 12, or "f5:12" for an element inside a frame'),
  selector: z.string().optional().describe('If no ref: a CSS selector, or "label=Visible name" (the quoted name read_page shows). Waits up to 3s for the element, so it can name something an earlier step opens'),
  tabId,
};
const tools = {
  tabs_list: ['List all open tabs with id, title, url, which is active, and owner: "you" (this session opened it), "other agent" (another session; leave it alone), "agent" or "user".', {}],
  tab_open: ['Open a new tab (optionally at a URL) and make it active. Returns the tab id and the page, same as read_page, so no read_page is needed after.', { url: z.string().optional() }],
  tab_switch: ['Make a tab active and focus its window.', { tabId: z.number().int() }],
  tab_close: ['Close a tab.', { tabId: z.number().int() }],
  navigate: ['Go to a URL, or go back/forward/reload, in a tab (your first navigate opens a tab of your own). Waits for load and returns the page, same as read_page, so no read_page is needed after.', {
    url: z.string().optional(),
    action: z.enum(['goto', 'back', 'forward', 'reload']).default('goto'),
    tabId,
  }],
  read_page: ['Read the page: title, url, visible text, and interactive elements [ref] to use with click/type/hover. Refs stay valid until the page navigates. On big pages, save tokens with filter (only matching lines) or text:false (elements only).', {
    filter: z.string().optional().describe('Only return elements and text lines containing this text (case-insensitive)'),
    text: z.boolean().default(true).describe('false = interactive elements only, no page text'),
    tabId,
  }],
  click: ['Click an element (by ref from read_page, or CSS selector). Returns what changed on the page, so no read_page is needed after.', target],
  hover: ['Hover over an element (menus, tooltips). Returns what changed.', target],
  type: ['Type text into an input, textarea, select or contenteditable. Optionally clear first and submit (Enter / form submit). Returns what changed.', {
    ...target,
    text: z.string(),
    clear: z.boolean().default(true),
    submit: z.boolean().default(false),
  }],
  press: ['Press a key or combo on the focused element: Enter, Escape, Tab, ArrowDown, a, Control+a, Shift+Tab. Returns what changed.', {
    key: z.string(),
    tabId,
  }],
  batch: ['Run several steps in one call to save round trips, e.g. fill a whole form and submit. Stops at the first failure. Each step is {tool, args} using any tool except screenshot and batch.', {
    steps: z.array(z.object({ tool: z.string(), args: z.record(z.string(), z.any()).optional() })).min(1),
    tabId,
  }],
  scroll: ['Scroll the page by pixels, or scroll an element into view.', {
    ...target,
    dy: z.number().default(600).describe('Pixels down (negative = up), used when no ref/selector'),
  }],
  screenshot: ['Screenshot the visible part of a tab (activates the tab first).', { tabId }],
  downloads: ['Download a file with the browser\'s cookies (action "start": give url, or ref/selector of a link; waits up to 2 min and returns the saved path), or list recent downloads (action "list"). Downloads started by click are reported in the click result.', {
    action: z.enum(['start', 'list']).default('start'),
    url: z.string().optional(),
    ...target,
    filename: z.string().optional().describe('Path relative to the Downloads folder, e.g. "invoices/jan.pdf"'),
    limit: z.number().int().default(10),
  }],
  upload: ['Upload local files into a file input. ref/selector can be the input, or the visible "Upload" button/area next to a hidden input; omit both to use the page\'s first file input. Returns what changed.', {
    ...target,
    paths: z.array(z.string()).min(1).describe('Absolute paths of local files'),
  }],
  pdf: ['Save the page as a PDF in the Downloads folder and return its path.', {
    filename: z.string().optional(),
    landscape: z.boolean().default(false),
    tabId,
  }],
  history: ['Search browsing history by text in title or URL.', {
    query: z.string().default(''),
    days: z.number().default(7),
    limit: z.number().int().default(20),
  }],
  windows: ['List windows, open a new one (agent tab group), focus or close one.', {
    action: z.enum(['list', 'new', 'focus', 'close']).default('list'),
    windowId: z.number().int().optional(),
    url: z.string().optional(),
  }],
  helpers: ['Saved step lists for the current site, reusable across sessions. Save one, without asking, as soon as you see you will repeat a routine on a site; run existing ones instead of redoing the steps. "list" them (read_page also names them), "save" one (steps like batch; steps given by ref are stored by the element\'s name; put {{name}} placeholders in any text or selector), "run" one with vars, or with each = a list of vars to repeat it many times in one call (returns only the last step\'s result per run), or "delete".', {
    action: z.enum(['list', 'save', 'run', 'delete']).default('list'),
    name: z.string().optional(),
    description: z.string().optional(),
    steps: z.array(z.object({ tool: z.string(), args: z.record(z.string(), z.any()).optional() })).optional(),
    vars: z.record(z.string(), z.any()).optional(),
    each: z.array(z.record(z.string(), z.any())).optional().describe('Run once per item, each item being the vars for that run'),
    tabId,
  }],
  ask_human: ['Pause and ask the user to do something only a human can (CAPTCHA, 2FA code, login, a judgment call). Shows a notification and a prompt in the side panel, then waits for Done or Declined, with an optional note.', {
    message: z.string().describe('What the user should do, in one or two sentences'),
    timeoutSec: z.number().int().min(10).max(3600).default(300),
  }],
};

// Checked here, where the files are, before anything reaches the browser.
function checkUploadPaths(paths) {
  return paths.map((p) => {
    const abs = path.resolve(p);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new Error(`Not a file: ${abs}`);
    return abs;
  });
}

// This session's tab: the last one it opened or named. Calls without a tabId go there, not to whatever
// tab is active, so the user switching tabs (or another session) does not redirect this agent.
let myTab = null;
async function callInMyTab(name, args, takesTab) {
  // A session with no tab of its own yet gets a new one, instead of navigating whatever tab is in
  // front: that is the user's page, or another session's.
  if (name === 'navigate' && args.tabId == null && myTab == null && args.url && (args.action ?? 'goto') === 'goto') {
    name = 'tab_open';
    args = { url: args.url };
  }
  const filled = takesTab && args.tabId == null && myTab != null;
  let result;
  try { result = await call(name, filled ? { ...args, tabId: myTab } : args); }
  catch (e) {
    if (!filled || !/No tab with id/i.test(e.message)) throw e;
    myTab = null; // it was closed: fall back to the active tab
    result = await call(name, args);
  }
  const opened = typeof result === 'string' && (
    name === 'tab_open' || name === 'navigate' ? /^Tab (\d+) \(/.exec(result)
      : name === 'batch' || name === 'helpers' ? [...result.matchAll(/^#\d+ (?:tab_open|navigate): Tab (\d+) \(/gm)].pop() : null);
  if (name === 'tab_close') { if (args.tabId === myTab) myTab = null; }
  else if (opened) myTab = Number(opened[1]);
  else if (takesTab && args.tabId != null) myTab = args.tabId;
  return result;
}

// Sent to the agent when the session starts.
const instructions = `Drives the user's real Chrome. To be fast and use few tokens:
- navigate, tab_open and every action already return the page or what changed. Do not call read_page after them.
- Put steps you can foresee into one batch call. Name elements that are not on the page yet with selector "label=Visible name".
- On big pages use read_page with filter, or text:false.
- Helpers: when you do the same routine on a site a second time, or expect to repeat it, save it with helpers action=save right away, without asking the user. Before working on a site, check the "Saved helpers" line in the page output and run a fitting helper instead of redoing its steps. To repeat a routine for many items, run the helper once with each=[...]. Keep helpers small, give each a clear name and description, do not save duplicates, and tell the user which helpers you created at the end of the task.
- Other agent sessions may be using the same browser at the same time. Work only in tabs you opened (tabs_list marks them owner "you"); never act in, navigate or close a tab marked "other agent", and leave "user" tabs alone unless the user asks.`;

const server = new McpServer({ name: 'browser-mcp-bridge', version: '0.6.0' }, { instructions });
for (const [name, [description, inputSchema]] of Object.entries(tools)) {
  server.registerTool(name, { description, inputSchema }, async (args) => {
    try {
      if (name === 'upload') args = { ...args, paths: checkUploadPaths(args.paths) };
      const result = await callInMyTab(name, args, 'tabId' in inputSchema);
      if (name === 'screenshot') return { content: [{ type: 'image', data: result, mimeType: 'image/jpeg' }] };
      return { content: [{ type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result, null, 2) }] };
    } catch (e) {
      return { isError: true, content: [{ type: 'text', text: e.message }] };
    }
  });
}

start();
server.server.oninitialized = sendHello;
// The agent session ended (stdin closed): exit so the port is free for the next session.
// The WebSocket listener would otherwise keep this process, and port 17890, alive as an orphan.
process.stdin.on('close', () => process.exit(0));
await server.connect(new StdioServerTransport());
console.error(`[bridge] MCP server ready, waiting for extension on ws://127.0.0.1:${PORT}`);
