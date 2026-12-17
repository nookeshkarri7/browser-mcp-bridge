// Service worker: holds a WebSocket to the local MCP server, runs its commands, returns results.
const URL_BASE = 'ws://127.0.0.1:17890/';
let ws = null, retries = 0, connecting = false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Each Chrome profile keeps its own random id, so several profiles can stay connected at once;
// the server tells them apart by it. The name is what the user tells the agent ("use work").
async function profile() {
  let { profileId, profileName } = await chrome.storage.local.get(['profileId', 'profileName']);
  if (!profileId) {
    profileId = crypto.randomUUID();
    profileName ||= `profile-${profileId.slice(0, 4)}`;
    await chrome.storage.local.set({ profileId, profileName });
  }
  return { profileId, profileName };
}

async function connect() {
  if (connecting || (ws && ws.readyState <= WebSocket.OPEN)) return;
  connecting = true;
  try {
    const { token } = await chrome.storage.local.get('token');
    if (!token) return;
    const { profileId, profileName } = await profile();
    const sock = new WebSocket(`${URL_BASE}?token=${encodeURIComponent(token)}&profile=${encodeURIComponent(profileId)}&name=${encodeURIComponent(profileName)}`);
    ws = sock;
    sock.onopen = () => { retries = 0; setConnected(true); };
    // Retry soon (the owning session may have just handed over to another), then leave it to the alarm.
    sock.onclose = () => {
      if (ws !== sock) return; // an older socket closing after a newer one replaced it
      ws = null; setConnected(false); chrome.storage.session.remove('client');
      if (retries++ < 3) setTimeout(connect, 1000 * retries);
    };
    sock.onmessage = async (e) => {
      const { id, cmd, args, hello, session } = JSON.parse(e.data);
      if (hello) return chrome.storage.session.set({ client: hello.client });
      // The socket can close while a command runs (session ended, Chrome restarted); drop the reply then.
      const reply = (msg) => sock.readyState === WebSocket.OPEN && sock.send(JSON.stringify(msg));
      try {
        reply({ id, result: await run(cmd, args || {}, session) });
      } catch (err) {
        reply({ id, error: String(err?.message || err) });
      }
    };
  } finally {
    connecting = false;
  }
}

function setConnected(on) {
  chrome.action.setBadgeText({ text: on ? 'ON' : '' });
  chrome.action.setBadgeBackgroundColor({ color: '#1a7f37' });
  chrome.storage.session.set({ connected: on });
}

// MV3 kills idle workers after ~30s. WebSocket traffic keeps it alive (Chrome 116+), so ping every 20s;
// the alarm wakes a killed worker and reconnects (server not running yet, Chrome restarted, etc.).
setInterval(() => ws?.readyState === WebSocket.OPEN && ws.send('{"ping":1}'), 20000);
chrome.alarms.create('reconnect', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(connect);
chrome.runtime.onStartup.addListener(connect);
chrome.storage.onChanged.addListener((c, area) => { if (area === 'local' && (c.token || c.profileName) && !connecting) { ws?.close(); ws = null; connect(); } });
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
// Removes screenshots and the setting left by the replay feature of v0.5 (removed in v0.6).
chrome.runtime.onInstalled.addListener(() => { indexedDB.deleteDatabase('bridge'); chrome.storage.local.remove('record'); });
connect();

// Every command goes through here: site rules, the command, and the audit log in the side panel.
// session: id of the agent session that sent the command (several can share the browser).
async function run(cmd, args, session) {
  if (!handlers[cmd]) throw new Error(`Unknown command: ${cmd}`);
  const t0 = performance.now();
  let ok = true, out;
  try {
    await rulesReady;
    await enforcePolicy(cmd, args);
    // A selector may name something an earlier step is still bringing up (a menu, a dialog), so wait up
    // to 3s for it. Nothing has been done to the page when the element is not found, so retrying is safe.
    for (const end = Date.now() + 3000; ; await sleep(200)) {
      try { return (out = await handlers[cmd](args, session)); }
      catch (e) { if (args.ref != null || !args.selector || !/^Element not found/.test(e.message) || Date.now() > end) throw e; }
    }
  }
  catch (e) { ok = false; out = e.message; throw e; }
  finally {
    const entry = {
      at: Date.now(), cmd, ok, ms: Math.round(performance.now() - t0),
      args: JSON.stringify(args).slice(0, 200),
      out: cmd === 'screenshot' && ok ? '[image]' : String(typeof out === 'string' ? out : JSON.stringify(out)).slice(0, 300),
    };
    const { log = [] } = await chrome.storage.session.get('log');
    chrome.storage.session.set({ log: [entry, ...log].slice(0, 200) });
  }
}

// ---- helpers ----
async function tabOf(tabId) {
  if (tabId != null) return tabId;
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab) throw new Error('No active tab');
  return tab.id;
}

// Call BEFORE triggering a load; returns loaded(tabId), which resolves once that tab has gone
// loading -> complete (or after ms). Listening first is the only race-free way: chrome.tabs.get can
// still report "loading" after the complete event has already fired.
function watchLoad(ms = 15000) {
  const since = Date.now();
  const seen = new Map(); // tabId -> 'loading' | 'complete'
  const waiters = new Map();
  const l = (id, info) => {
    if (info.status === 'loading') seen.set(id, 'loading');
    if (info.status === 'complete' && seen.get(id) === 'loading') { seen.set(id, 'complete'); waiters.get(id)?.(); }
  };
  chrome.tabs.onUpdated.addListener(l);
  const stop = () => chrome.tabs.onUpdated.removeListener(l);
  const loaded = (tabId) => new Promise((resolve) => {
    let over = false;
    const done = () => { over = true; stop(); clearTimeout(t); resolve(); };
    const t = setTimeout(done, ms);
    if (seen.get(tabId) === 'complete') return done();
    waiters.set(tabId, done);
    // "complete" waits for every image and ad, and on some sites never comes. The new document being
    // parsed and quiet for 500ms (3s cap) is enough to read and act on, so whichever comes first wins.
    (async () => {
      for (let fresh = 0; !over; await sleep(150)) {
        const r = await inFrame(tabId, 0, 'ready', since).catch(() => null);
        if (!r) continue; // still the old document, or not scriptable yet
        fresh ||= Date.now();
        if (!r.empty && (r.quiet >= 500 || Date.now() - fresh > 3000)) return done();
      }
    })();
  });
  return Object.assign(loaded, { stop, navigated: (tabId) => seen.has(tabId) });
}

// ---- page library (page.js) calls ----
// Calls window.__mcp[name](...args) in the given frames (default: all), injecting page.js where missing.
async function lib(tabId, frameIds, name, ...args) {
  const call = (target) => chrome.scripting.executeScript({
    target, args: [name, args],
    func: async (n, a) => {
      if (!window.__mcp) return '__missing__';
      try { return await window.__mcp[n](...a); } catch (e) { return { error: e.message }; }
    },
  });
  let res = await call(frameIds ? { tabId, frameIds } : { tabId, allFrames: true });
  const missing = res.filter((r) => r.result === '__missing__').map((r) => r.frameId);
  if (missing.length) {
    await chrome.scripting.executeScript({ target: { tabId, frameIds: missing }, files: ['page.js'] });
    res = res.filter((r) => r.result !== '__missing__').concat(await call({ tabId, frameIds: missing }));
  }
  return res;
}

async function inFrame(tabId, frameId, name, ...args) {
  const [r] = await lib(tabId, [frameId], name, ...args);
  if (r?.result?.error) throw new Error(r.result.error);
  return r?.result;
}

// Refs: 12 = main frame, "f5:12" = element 12 inside frame 5.
function parseRef(ref) {
  const m = /^f(\d+):(\d+)$/.exec(String(ref ?? ''));
  return m ? { frameId: Number(m[1]), ref: m[2] } : { frameId: 0, ref: ref == null ? null : String(ref) };
}

// Waits here, not in the page, until every frame has settled (see pulse in page.js). 2s cap for
// pages that never go quiet.
async function settleTab(tabId, diff) {
  for (const start = Date.now(); Date.now() - start < 2000; await sleep(25)) {
    const res = await lib(tabId, null, 'pulse', diff, Date.now() - start);
    if (res.every((r) => r.result !== false)) return;
  }
}

// Reads every frame and merges them, prefixing subframe refs.
async function observe(tabId, mode, opts = {}) {
  await settleTab(tabId, mode === 'diff');
  const [tab, res] = await Promise.all([chrome.tabs.get(tabId), lib(tabId, null, 'observe', mode, opts)]);
  const parts = [];
  for (const r of res.sort((a, b) => a.frameId - b.frameId)) {
    if (!r.result || r.result.error) continue;
    if (r.frameId === 0) { parts.unshift(r.result); continue; }
    parts.push(`=== Frame f${r.frameId} (refs below are f${r.frameId}:N) ===\n` +
      r.result.replace(/^([+-] )?\[(\d+)\]/gm, (_, sign = '', n) => `${sign}[f${r.frameId}:${n}]`));
  }
  const body = parts.join('\n\n') || (mode === 'diff' ? 'No visible change.' : '(empty page)');
  let helperLine = '';
  if (mode === 'read') {
    const mine = (await chrome.storage.local.get('helpers')).helpers?.[hostOf(tab.url)];
    if (mine && Object.keys(mine).length) {
      helperLine = `Saved helpers for this site (run with helpers action=run): ${Object.entries(mine).map(([n, h]) => `${n}${h.description ? ` (${h.description})` : ''}`).join('; ')}\n`;
    }
  }
  return `Title: ${tab.title}\nURL: ${tab.url}\n${helperLine}${body}`;
}

// ---- trusted input (chrome.debugger / CDP) ----
// Real mouse and keyboard events (isTrusted: true). Opt-in from the side panel because Chrome shows a
// "started debugging this browser" bar while attached.
const attached = new Set();
chrome.debugger.onDetach.addListener(({ tabId }) => attached.delete(tabId));

async function trustedOn() {
  return (await chrome.storage.local.get('trusted')).trusted === true;
}

async function cdp(tabId, method, params) {
  if (!attached.has(tabId)) {
    try { await chrome.debugger.attach({ tabId }, '1.3'); }
    catch (e) { if (!/already attached/i.test(e.message)) throw e; } // ours, from before a worker restart
    attached.add(tabId);
  }
  return chrome.debugger.sendCommand({ tabId }, method, params);
}

async function detachAll() {
  for (const t of await chrome.debugger.getTargets()) {
    if (t.attached && t.tabId != null) await chrome.debugger.detach({ tabId: t.tabId }).catch(() => {});
  }
  attached.clear();
}
chrome.storage.onChanged.addListener((c, area) => { if (area === 'local' && c.trusted && !c.trusted.newValue) detachAll(); });

const KEYS = {
  Enter: [13, '\r'], Tab: [9], Escape: [27], Backspace: [8], Delete: [46], ' ': [32, ' '], Space: [32, ' '],
  ArrowUp: [38], ArrowDown: [40], ArrowLeft: [37], ArrowRight: [39], Home: [36], End: [35], PageUp: [33], PageDown: [34],
};
const MOD_BITS = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };

// "Control+a" -> { key: 'a', ctrl: true, ... }
function parseKey(combo) {
  const parts = combo.split('+');
  const key = parts.pop() || '+';
  const mods = parts.map((p) => ({ Ctrl: 'Control', Cmd: 'Meta', Option: 'Alt' })[p] || p);
  for (const m of mods) if (!(m in MOD_BITS)) throw new Error(`Unknown modifier "${m}" in "${combo}"`);
  return { key, mods, ctrl: mods.includes('Control'), shift: mods.includes('Shift'), alt: mods.includes('Alt'), meta: mods.includes('Meta') };
}

async function cdpKey(tabId, combo) {
  const { key, mods } = parseKey(combo);
  const modifiers = mods.reduce((m, k) => m | MOD_BITS[k], 0);
  let [vk, text] = KEYS[key] ?? (key.length === 1 ? [key.toUpperCase().charCodeAt(0), key] : []);
  if (vk == null) throw new Error(`Unknown key "${key}". Use a single character or one of: ${Object.keys(KEYS).join(', ')}`);
  if (modifiers & ~MOD_BITS.Shift) text = undefined; // Ctrl/Alt/Meta combos are shortcuts, not text
  const code = key.length === 1 ? (/\d/.test(key) ? `Digit${key}` : `Key${key.toUpperCase()}`) : key;
  await cdp(tabId, 'Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, text, modifiers });
  await cdp(tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers });
}

async function cdpPointer(tabId, frameId, ref, selector, click) {
  const p = await inFrame(tabId, frameId, 'point', ref, selector);
  if (p.crossOrigin) return null; // caller falls back to synthetic events
  await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
  if (click) {
    await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
    await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 });
  }
  return `${click ? 'Clicked' : 'Hovered'} ${p.desc} (trusted)` +
    (p.covered ? `\nWarning: that point is covered by ${p.covered}, which received the ${click ? 'click' : 'hover'}. Close the overlay first.` : '');
}

// ---- actions: run, then report what changed so the agent needs no extra read_page ----
async function act(tabId, perform) {
  const id = await tabOf(tabId);
  const loaded = watchLoad();
  const downloads = [];
  const onDl = (d) => downloads.push(d.id);
  chrome.downloads.onCreated.addListener(onDl);
  try {
    const msg = await perform(id, await trustedOn());
    const blockedHost = async () => { const h = hostOf((await chrome.tabs.get(id)).url); return ruleFor(h) === 'block' ? h : null; };
    let change = (await blockedHost()) ? null : await observe(id, 'diff').catch(() => null);
    if (loaded.navigated(id)) {
      await loaded(id);
      const blocked = await blockedHost();
      change = blocked ? `Navigated to ${blocked}, which the user has blocked for agents. Page content hidden.`
        : await observe(id, 'diff').catch((e) => `(cannot read new page: ${e.message})`);
    }
    const dl = await Promise.all(downloads.map((d) => waitDownload(d, 30000).then(describeDownload)));
    return [msg, change ?? '', ...dl].join('\n');
  } finally {
    loaded.stop();
    chrome.downloads.onCreated.removeListener(onDl);
  }
}

const pointer = (click) => ({ ref: r, selector = null, tabId }) => act(tabId, async (id, trusted) => {
  const { frameId, ref } = parseRef(r);
  const viaCdp = trusted && await cdpPointer(id, frameId, ref, selector, click);
  return viaCdp || inFrame(id, frameId, click ? 'click' : 'hover', ref, selector);
});

// Agent-opened tabs live in an "Agent" tab group (one per window) so they stay apart from the user's tabs.
// Found by title, so it survives worker restarts. shortcut: a user group titled "Agent" counts as the agent's.
const AGENT_GROUP = 'Agent';
const agentGroupIds = async () => new Set((await chrome.tabGroups.query({ title: AGENT_GROUP })).map((g) => g.id));

async function addToAgentGroup(tabId) {
  const { windowId } = await chrome.tabs.get(tabId);
  const [g] = await chrome.tabGroups.query({ title: AGENT_GROUP, windowId });
  const gid = await chrome.tabs.group({ tabIds: [tabId], ...(g && { groupId: g.id }) });
  if (!g) await chrome.tabGroups.update(gid, { title: AGENT_GROUP, color: 'purple' });
}

// What navigate and tab_open return: the tab plus its page, so the agent needs no read_page after.
async function tabWithPage(id, session) {
  const tab = await chrome.tabs.get(id);
  const info = await tabInfo(tab, undefined, session);
  if (ruleFor(hostOf(tab.url)) === 'block') return info;
  const page = await observe(id, 'read').catch((e) => `Title: ${tab.title}\nURL: ${tab.url}\n(cannot read this page: ${e.message})`);
  return `Tab ${info.id} (${info.owner === 'you' ? 'your' : info.owner} tab, window ${info.windowId})\n${page}`;
}

// Which agent session opened which tab, so sessions sharing the browser can tell their tabs apart.
// Kept in storage.session too, because the worker restarts.
const owners = new Map();
const ownersReady = chrome.storage.session.get('owners').then(({ owners: o = {} }) => { for (const [k, v] of Object.entries(o)) owners.set(Number(k), v); });
async function claim(tabId, session) {
  if (!session) return;
  await ownersReady;
  owners.set(tabId, session);
  chrome.storage.session.set({ owners: Object.fromEntries(owners) });
}
chrome.tabs.onRemoved.addListener((id) => owners.delete(id));

// owner: "you" (this session opened it), "other agent" (another session did), "agent" (an earlier
// session's tab in the Agent group) or "user".
async function tabInfo(t, groups, session) {
  groups ??= await agentGroupIds();
  await ownersReady;
  const by = owners.get(t.id);
  const host = hostOf(t.url);
  const blocked = ruleFor(host) === 'block';
  return {
    id: t.id, windowId: t.windowId, active: t.active, owner: !groups.has(t.groupId) ? 'user' : by && by === session ? 'you' : by ? 'other agent' : 'agent',
    title: blocked ? '(blocked site)' : t.title, url: blocked ? `https://${host}/ (blocked by the user)` : t.url,
  };
}

// ---- downloads ----
// Resolves with the DownloadItem once it is no longer in progress, or as-is after ms.
function waitDownload(id, ms) {
  return new Promise((resolve) => {
    const finish = async () => {
      chrome.downloads.onChanged.removeListener(l); clearTimeout(t);
      resolve((await chrome.downloads.search({ id }))[0]);
    };
    const l = (d) => { if (d.id === id && d.state && d.state.current !== 'in_progress') finish(); };
    const t = setTimeout(finish, ms);
    chrome.downloads.onChanged.addListener(l);
    chrome.downloads.search({ id }).then(([d]) => d && d.state !== 'in_progress' && finish());
  });
}

const describeDownload = (d) => !d ? 'download not found'
  : d.state === 'complete' ? `Saved ${d.filename} (${d.fileSize} bytes, ${d.mime || 'unknown type'})`
  : d.state === 'interrupted' ? `Download failed: ${d.error} (${d.url})`
  : `Still downloading (id ${d.id}, ${d.bytesReceived}/${d.totalBytes || '?'} bytes) to ${d.filename || '…'}`;

// ---- debugger-only features (upload, PDF) ----
// Attaches for the call and detaches after, unless trusted input mode keeps it attached anyway.
async function withDebugger(tabId, fn) {
  const was = attached.has(tabId);
  try { return await fn(); }
  finally {
    if (!was && !(await trustedOn())) {
      await chrome.debugger.detach({ tabId }).catch(() => {});
      attached.delete(tabId); // onDetach does not fire for our own detach
    }
  }
}

// Finds the node carrying data-mcp-upload=token anywhere in the tab: frames, shadow roots.
function findMarked(node, token) {
  const a = node.attributes;
  if (a) for (let i = 0; i < a.length; i += 2) if (a[i] === 'data-mcp-upload' && a[i + 1] === token) return node;
  for (const k of [...(node.children || []), ...(node.shadowRoots || []), node.contentDocument].filter(Boolean)) {
    const hit = findMarked(k, token);
    if (hit) return hit;
  }
  return null;
}

// ---- prompts to the user (ask_human, action confirmations) ----
// One at a time: each waits its turn in the side panel. Reply: { status, text }.
let askSeq = 0, promptChain = Promise.resolve();
chrome.notifications.onClicked.addListener(async (id) => {
  if (!id.startsWith('ask-')) return;
  const win = await chrome.windows.getLastFocused();
  chrome.sidePanel.open({ windowId: win.id }).catch(() => {}); // needs a user gesture; a notification click is one
  chrome.notifications.clear(id);
});

function prompt(opts) {
  const p = promptChain.then(() => showPrompt(opts));
  promptChain = p.catch(() => {});
  return p;
}

async function showPrompt({ title, message, buttons, timeoutSec }) {
  const id = `ask-${Date.now()}-${++askSeq}`;
  await chrome.storage.session.set({ ask: { id, title, message, buttons, at: Date.now() } });
  chrome.action.setBadgeText({ text: '?' });
  chrome.action.setBadgeBackgroundColor({ color: '#bf8700' });
  chrome.notifications.create(id, {
    type: 'basic', iconUrl: 'icon128.png', requireInteraction: true,
    title, message: `${message}\nClick to open the side panel.`,
  });
  const reply = await new Promise((resolve) => {
    const done = (v) => { chrome.storage.onChanged.removeListener(l); clearTimeout(t); resolve(v); };
    const l = (c, area) => { if (area === 'session' && c.askReply?.newValue?.id === id) done(c.askReply.newValue); };
    const t = setTimeout(() => done({ status: 'timeout' }), timeoutSec * 1000);
    chrome.storage.onChanged.addListener(l);
  });
  chrome.notifications.clear(id);
  await chrome.storage.session.remove(['ask', 'askReply']);
  setConnected(ws?.readyState === WebSocket.OPEN);
  return reply;
}

// ---- site rules ----
// Set in the side panel per host (a rule for "bank.com" covers its subdomains; "*" = every other site):
// allow | ask (the user confirms each action) | block (the agent can't see or touch the site).
let rules = {};
const rulesReady = chrome.storage.local.get('rules').then((r) => { rules = r.rules || {}; });
chrome.storage.onChanged.addListener((c, area) => { if (area === 'local' && c.rules) rules = c.rules.newValue || {}; });
const grants = new Map(); // host -> time until which "ask" is waived. In memory on purpose: a worker restart revokes it.

const hostOf = (url) => { try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? u.hostname : null; } catch { return null; } };

function ruleFor(host) {
  if (!host) return 'allow';
  const parts = host.split('.');
  for (let i = 0; i < parts.length; i++) { const r = rules[parts.slice(i).join('.')]; if (r) return r; }
  return rules['*'] || 'allow';
}

// 'read' commands are refused on blocked sites; 'act' commands also need confirmation on ask sites.
const POLICY = {
  read_page: 'read', screenshot: 'read', pdf: 'read', scroll: 'read', hover: 'read', helpers: 'read',
  click: 'act', type: 'act', press: 'act', upload: 'act', navigate: 'act', tab_open: 'act', tab_switch: 'act',
  tab_close: 'act', downloads: 'act', windows: 'act',
};

async function targetHost(cmd, args) {
  if (args.url && ['navigate', 'tab_open', 'downloads', 'windows'].includes(cmd)) return hostOf(args.url);
  if (cmd === 'tab_open' || cmd === 'windows' || (cmd === 'downloads' && args.action === 'list')) return null;
  const tab = await chrome.tabs.get(await tabOf(args.tabId)).catch(() => null);
  return tab && hostOf(tab.url);
}

async function describeAction(cmd, args, host) {
  let target = '';
  if (args.ref != null || args.selector) {
    const { frameId, ref } = parseRef(args.ref);
    target = await inFrame(await tabOf(args.tabId), frameId, 'label', ref, args.selector ?? null).catch(() => `element ${args.ref ?? args.selector}`);
  }
  const text = /input\[password\]/.test(target) ? '••••' : String(args.text ?? '').slice(0, 80);
  const extra = cmd === 'type' ? ` with "${text}"` : cmd === 'press' ? ` ${args.key}` : cmd === 'upload' ? ` ${args.paths.join(', ')}`
    : args.url ? ` ${args.url}` : cmd === 'navigate' ? ` ${args.action}` : '';
  return `${cmd} ${target}${extra} on ${host}`.replace(/\s+/g, ' ');
}

async function enforcePolicy(cmd, args) {
  const kind = POLICY[cmd];
  if (!kind) return;
  const host = await targetHost(cmd, args);
  const rule = ruleFor(host);
  if (rule === 'block') throw new Error(`The user has blocked agents on ${host}. Do not work around this; ask the user if the task needs that site.`);
  if (rule !== 'ask' || kind !== 'act' || grants.get(host) > Date.now()) return;
  const what = await describeAction(cmd, args, host);
  const reply = await prompt({
    title: 'Allow this agent action?', message: what, timeoutSec: 120,
    buttons: [['allow', 'Allow'], ['allow15', 'Allow on this site for 15 min'], ['deny', 'Deny']],
  });
  if (reply.status === 'allow15') grants.set(host, Date.now() + 15 * 60000);
  else if (reply.status !== 'allow') {
    throw new Error(reply.status === 'timeout' ? `No confirmation from the user within 2 minutes for: ${what}`
      : `The user denied: ${what}.${reply.text ? ` Their note: ${reply.text}` : ''} Do not retry it without asking.`);
  }
}

// ---- saved helpers: named step lists per site, reused across sessions ----
const varsOf = (steps) => [...new Set((JSON.stringify(steps).match(/\{\{(\w+)\}\}/g) || []).map((m) => m.slice(2, -2)))];
const NOT_IN_HELPERS = new Set(['helpers', 'batch', 'screenshot', 'ask_human']);

let shots = Promise.resolve();

// ---- command handlers: one per MCP tool ----
const handlers = {
  async tabs_list(_, session) {
    const groups = await agentGroupIds();
    return Promise.all((await chrome.tabs.query({})).map((t) => tabInfo(t, groups, session)));
  },
  async tab_open({ url }, session) {
    const loaded = watchLoad();
    const tab = await chrome.tabs.create({ url: url || 'about:blank', active: true });
    await Promise.all([addToAgentGroup(tab.id), claim(tab.id, session)]);
    if (!url) { loaded.stop(); return tabInfo(await chrome.tabs.get(tab.id), undefined, session); }
    await loaded(tab.id);
    return tabWithPage(tab.id, session);
  },
  async tab_switch({ tabId }, session) {
    const tab = await chrome.tabs.update(tabId, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
    return tabInfo(tab, undefined, session);
  },
  async tab_close({ tabId }) {
    await chrome.tabs.remove(tabId);
    return `Closed tab ${tabId}`;
  },
  async navigate({ url, action = 'goto', tabId }, session) {
    const id = await tabOf(tabId);
    if (action === 'goto' && !url) throw new Error('url is required for goto');
    const loaded = watchLoad();
    if (action === 'goto') await chrome.tabs.update(id, { url });
    else if (action === 'back') await chrome.tabs.goBack(id);
    else if (action === 'forward') await chrome.tabs.goForward(id);
    else await chrome.tabs.reload(id);
    await loaded(id);
    return tabWithPage(id, session);
  },
  read_page: async ({ tabId, filter, text }) => observe(await tabOf(tabId), 'read', { filter, text }),
  click: pointer(true),
  hover: pointer(false),
  type: ({ ref: r, selector = null, text, clear = true, submit = false, tabId }) => act(tabId, async (id, trusted) => {
    const { frameId, ref } = parseRef(r);
    if (trusted) {
      const f = await inFrame(id, frameId, 'focus', ref, selector, clear);
      if (!f.select) {
        if (text) await cdp(id, 'Input.insertText', { text });
        else if (clear) await cdpKey(id, 'Backspace');
        if (submit) await cdpKey(id, 'Enter');
        return `Typed into ${f.desc} (trusted)${submit ? ' and pressed Enter' : ''}`;
      }
    }
    return inFrame(id, frameId, 'type', ref, selector, text, clear, submit);
  }),
  press: ({ key, tabId }) => act(tabId, async (id, trusted) => {
    if (trusted) { await lib(id, null, 'mark'); await cdpKey(id, key); return `Pressed ${key} (trusted)`; }
    // shortcut: synthetic keys can't move focus with Tab or trigger browser shortcuts; turn on trusted input for that.
    const k = parseKey(key);
    const hit = (await lib(id, null, 'press', k, false)).find((f) => typeof f.result === 'string');
    return hit ? hit.result : inFrame(id, 0, 'press', k, true); // window not focused: use the main frame
  }),
  scroll: async ({ ref: r, selector = null, dy = 600, tabId }) => {
    const { frameId, ref } = parseRef(r);
    return inFrame(await tabOf(tabId), frameId, 'scroll', ref, selector, dy);
  },
  // Chrome can only capture the active tab of a window that is not minimised. So a minimised window is
  // restored without focus and a background tab is shown for the moment of the capture, then both are
  // put back. One at a time, because sessions share the window.
  screenshot({ tabId }) {
    const job = shots.catch(() => {}).then(async () => {
      const tab = await chrome.tabs.get(await tabOf(tabId));
      const win = await chrome.windows.get(tab.windowId);
      const [front] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
      const minimised = win.state === 'minimized';
      try {
        if (minimised) await chrome.windows.update(win.id, { state: 'normal', focused: false });
        if (!tab.active) await chrome.tabs.update(tab.id, { active: true });
        if (minimised || !tab.active) await sleep(250); // let it paint
        const dataUrl = await Promise.race([
          chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 70 }),
          sleep(8000).then(() => { throw new Error('Screenshot timed out: Chrome did not draw the tab (is the screen locked or the window hidden?). read_page still works.'); }),
        ]);
        return dataUrl.split(',')[1];
      } finally {
        if (!tab.active && front && front.id !== tab.id) await chrome.tabs.update(front.id, { active: true }).catch(() => {});
        if (minimised) await chrome.windows.update(win.id, { state: 'minimized' }).catch(() => {});
      }
    });
    shots = job;
    return job;
  },
  async downloads({ action = 'start', url, ref: r, selector = null, filename, limit = 10, tabId }) {
    if (action === 'list') {
      return (await chrome.downloads.search({ orderBy: ['-startTime'], limit })).map((d) =>
        ({ id: d.id, file: d.filename, url: d.finalUrl || d.url, state: d.state, bytes: d.fileSize, error: d.error, started: d.startTime }));
    }
    if (!url) {
      if (r == null && !selector) throw new Error('Give url, or ref/selector of a link');
      const { frameId, ref } = parseRef(r);
      url = await inFrame(await tabOf(tabId), frameId, 'href', ref, selector);
    }
    // Uses the browser's cookies, so logged-in downloads work.
    const id = await chrome.downloads.download({ url, conflictAction: 'uniquify', ...(filename && { filename }) });
    return describeDownload(await waitDownload(id, 120000));
  },

  // Sets files on a file input (works for hidden inputs behind custom "Upload" buttons).
  upload: ({ ref: r, selector = null, paths, tabId }) => act(tabId, async (id) => {
    const { frameId, ref } = parseRef(r);
    const token = String(Date.now());
    const info = await inFrame(id, frameId, 'markUpload', ref, selector, token);
    if (paths.length > 1 && !info.multiple) throw new Error(`${info.desc} accepts one file only`);
    await withDebugger(id, async () => {
      const { root } = await cdp(id, 'DOM.getDocument', { depth: -1, pierce: true });
      const node = findMarked(root, token);
      if (!node) throw new Error('File input not reachable (it may be inside a cross-origin frame)');
      await cdp(id, 'DOM.setFileInputFiles', { files: paths, backendNodeId: node.backendNodeId });
    });
    return `Uploaded ${paths.length} file(s) to ${info.desc}${info.accept ? ` (accepts ${info.accept})` : ''}`;
  }),

  async pdf({ filename, landscape = false, tabId }) {
    const id = await tabOf(tabId);
    const tab = await chrome.tabs.get(id);
    const { data } = await withDebugger(id, () => cdp(id, 'Page.printToPDF', { landscape, printBackground: true }));
    const name = filename || `${(tab.title || 'page').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80) || 'page'}.pdf`;
    const dl = await chrome.downloads.download({ url: `data:application/pdf;base64,${data}`, filename: name, conflictAction: 'uniquify' });
    return describeDownload(await waitDownload(dl, 30000));
  },

  async history({ query = '', days = 7, limit = 20 }) {
    const items = await chrome.history.search({ text: query, startTime: Date.now() - days * 864e5, maxResults: limit });
    return items.filter((h) => ruleFor(hostOf(h.url)) !== 'block').map((h) => ({ title: h.title, url: h.url, lastVisit: new Date(h.lastVisitTime).toISOString(), visits: h.visitCount }));
  },

  async windows({ action = 'list', windowId, url }, session) {
    if (action === 'new') {
      const w = await chrome.windows.create({ url: url || 'about:blank', focused: true });
      await Promise.all([addToAgentGroup(w.tabs[0].id), claim(w.tabs[0].id, session)]);
      return { windowId: w.id, tabId: w.tabs[0].id };
    }
    if (action !== 'list' && windowId == null) throw new Error(`windowId is required for ${action}`);
    if (action === 'close') { await chrome.windows.remove(windowId); return `Closed window ${windowId}`; }
    if (action === 'focus') { await chrome.windows.update(windowId, { focused: true }); return `Focused window ${windowId}`; }
    const groups = await agentGroupIds();
    return (await chrome.windows.getAll({ populate: true })).map((w) => ({
      id: w.id, focused: w.focused, state: w.state, incognito: w.incognito,
      tabs: w.tabs.length, agentTabs: w.tabs.filter((t) => groups.has(t.groupId)).length,
      activeTab: w.tabs.find((t) => t.active)?.title,
    }));
  },

  // Pauses the agent until the user acts (CAPTCHA, 2FA, a decision) in the side panel.
  async ask_human({ message, timeoutSec = 300 }) {
    const reply = await prompt({
      title: 'Your agent needs help', message, timeoutSec,
      buttons: [['done', 'Done'], ['declined', "I won't do this"]],
    });
    if (reply.status === 'done') return `The user says it is done.${reply.text ? ` Their note: ${reply.text}` : ''}`;
    if (reply.status === 'declined') return `The user declined.${reply.text ? ` Their note: ${reply.text}` : ''} Do not retry this step without asking.`;
    return `No answer from the user within ${timeoutSec}s.`;
  },

  async helpers({ action = 'list', name, description = '', steps, vars = {}, each, tabId }, session) {
    const tab = await tabOf(tabId);
    const host = hostOf((await chrome.tabs.get(tab)).url);
    if (!host) throw new Error('Helpers belong to a website, and the current tab is not on one');
    const { helpers = {} } = await chrome.storage.local.get('helpers');
    const mine = (helpers[host] ??= {});
    if (action === 'list') {
      return Object.entries(mine).map(([n, h]) => ({ name: n, description: h.description, vars: varsOf(h.steps), steps: h.steps.length }));
    }
    if (!name) throw new Error('name is required');
    if (action === 'delete') {
      delete mine[name];
      await chrome.storage.local.set({ helpers });
      return `Deleted helper "${name}" for ${host}`;
    }
    if (action === 'save') {
      if (!steps?.length) throw new Error('steps are required');
      steps = await Promise.all(steps.map(async ({ tool, args = {} }, i) => {
        if (!handlers[tool] || NOT_IN_HELPERS.has(tool)) throw new Error(`step ${i + 1}: ${tool} can't be used in a helper`);
        const { tabId: _, ref, ...rest } = args; // the tab is chosen when the helper runs
        if (ref == null) return { tool, args: rest };
        // Refs change on every page load, so a step given by ref is saved by the element's name or id.
        const at = parseRef(ref);
        if (at.frameId) throw new Error(`step ${i + 1}: elements inside frames can't be saved in helpers`);
        const selector = await inFrame(tab, 0, 'selectorFor', at.ref).catch((e) => { throw new Error(`step ${i + 1}: ${e.message}`); });
        return { tool, args: { ...rest, selector } };
      }));
      mine[name] = { description, steps, saved: Date.now() };
      await chrome.storage.local.set({ helpers });
      return `Saved helper "${name}" for ${host} (vars: ${varsOf(steps).join(', ') || 'none'})`;
    }
    const h = mine[name];
    if (!h) throw new Error(`No helper "${name}" for ${host}. Saved: ${Object.keys(mine).join(', ') || 'none'}`);
    // each: run once per set of vars, in one call. Only the last step's result is returned (plus any
    // failure), since the caller knows what the steps do.
    const runs = each?.length ? each : [vars];
    const out = [];
    for (const [n, v] of runs.entries()) {
      const missing = varsOf(h.steps).filter((k) => !(k in v));
      if (missing.length) throw new Error(`Missing vars: ${missing.join(', ')}${each ? ` (run ${n + 1})` : ''}`);
      const fill = (x) => typeof x === 'string' ? x.replace(/\{\{(\w+)\}\}/g, (_, k) => String(v[k]))
        : Array.isArray(x) ? x.map(fill) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, val]) => [k, fill(val)])) : x;
      const r = await runSteps(fill(h.steps), tab, true, session);
      if (!each) return r.text;
      out.push(`== run ${n + 1}/${runs.length} ${JSON.stringify(v)}: ${r.failed ? r.text : `ok. ${r.text.slice(0, 300)}`}`);
      if (r.failed) { out.push('Stopped; later runs not done.'); break; }
    }
    return out.join('\n');
  },

  // Several steps in one agent round trip. Stops at the first failure.
  batch: async ({ steps, tabId }, session) => (await runSteps(steps, tabId, false, session)).text,
};

// Several steps in one agent round trip. Stops at the first failure.
// tabId: the tab for steps that name none. A tab_open or navigate step moves it to that step's tab.
// lastOnly: report just the final step (helpers), not every step's changes.
async function runSteps(steps, tabId, lastOnly, session) {
  let out = [], failed = false;
  for (const [i, s] of steps.entries()) {
    if (s.tool === 'batch' || s.tool === 'screenshot') throw new Error(`step ${i + 1}: ${s.tool} is not allowed in batch`);
    try {
      const args = { ...s.args };
      if (args.tabId == null && tabId != null && s.tool !== 'tab_open') args.tabId = tabId;
      const r = await run(s.tool, args, session);
      tabId = Number(/^Tab (\d+)/.exec(typeof r === 'string' ? r : '')?.[1]) || args.tabId || tabId;
      const line = `#${i + 1} ${s.tool}: ${typeof r === 'string' ? r : JSON.stringify(r)}`;
      out = lastOnly ? [line] : [...out, line];
    } catch (e) {
      out.push(`#${i + 1} ${s.tool} FAILED: ${e.message}. Stopped; later steps not run.`);
      failed = true;
      break;
    }
  }
  return { text: out.join('\n\n'), failed };
}
