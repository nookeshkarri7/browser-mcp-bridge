// End-to-end: real Chrome (for Testing) + the unpacked extension + this MCP server + an MCP client.
// Run: node e2e.js   (needs port 17890 free, i.e. no agent session using the bridge)
//      BRIDGE_PORT=17891 node e2e.js   (beside a live session: a temp copy of the extension dials that port)
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import puppeteer from 'puppeteer';
import WebSocket from 'ws';
import assert from 'node:assert';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
let EXT = path.resolve(here, '../extension');
const PORT = process.env.BRIDGE_PORT;
if (PORT) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-ext-'));
  fs.cpSync(EXT, tmp, { recursive: true });
  fs.writeFileSync(path.join(tmp, 'background.js'), fs.readFileSync(path.join(EXT, 'background.js'), 'utf8').replace('17890', PORT));
  EXT = tmp;
  process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
}

const PAGE = `<!doctype html><title>Test page</title>
<label for="email">Email address</label><input id="email">
<button onclick="setTimeout(() => { const b = document.createElement('button'); b.textContent = 'Late button'; b.onclick = () => { late.textContent = 'late ok'; }; document.body.append(b); }, 1200)">Make late</button><p id="late"></p>
<button id="trusted-only">Trusted only</button><p id="out"></p>
<div id="host"></div>
<iframe src="/frame" style="width:400px;height:200px"></iframe>
<form><input type="file" id="file" multiple hidden><button type="button" onclick="file.click()">Upload a file</button></form>
<a href="/report.txt" download>Get report</a>
<p id="files"></p>
<script>
  document.getElementById('trusted-only').addEventListener('click', (e) => {
    document.getElementById('out').textContent = e.isTrusted ? 'TRUSTED CLICK' : 'SCRIPTED CLICK REJECTED';
  });
  const root = document.getElementById('host').attachShadow({ mode: 'open' });
  root.innerHTML = '<button>Shadow button</button>';
  root.querySelector('button').onclick = () => { document.getElementById('out').textContent = 'SHADOW CLICKED'; };
  document.getElementById('file').addEventListener('change', (e) => {
    document.getElementById('files').textContent = 'FILES: ' + [...e.target.files].map((f) => f.name + ':' + f.size).join(',');
  });
  document.getElementById('email').addEventListener('keydown', (e) => { if (e.key === 'Tab') document.getElementById('out').textContent = 'TAB ' + e.isTrusted; });
</script>`;
const FRAME = `<!doctype html><button onclick="document.body.append('FRAME CLICKED')">Frame button</button>`;

const web = http.createServer((req, res) => {
  if (req.url === '/report.txt') { res.setHeader('content-type', 'text/plain'); return res.end('REPORT-CONTENT'); }
  res.setHeader('content-type', 'text/html');
  res.end(req.url === '/frame' ? FRAME : PAGE);
}).listen(0, '127.0.0.1');
await new Promise((r) => web.once('listening', r));
const url = `http://127.0.0.1:${web.address().port}/`;

const token = execFileSync('node', [path.join(here, 'index.js'), '--token']).toString().trim();
const client = new Client({ name: 'e2e', version: '0' });
await client.connect(new StdioClientTransport({ command: 'node', args: [path.join(here, 'index.js')], stderr: 'ignore', env: { ...process.env } }));

const browser = await puppeteer.launch({
  headless: true,
  enableExtensions: [EXT],
  args: [`--disable-extensions-except=${EXT}`],
});
const sw = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().endsWith('background.js'));
// Set options through the extension's own panel page (a service worker handle goes stale when MV3 restarts it).
const panel = await browser.newPage();
await panel.goto(sw.url().replace('background.js', 'panel.html'));
const setTrusted = (on) => panel.evaluate((on) => chrome.storage.local.set({ trusted: on }), on);
await panel.evaluate((token) => chrome.storage.local.set({ token }), token);

const call = async (name, args = {}) => {
  const t0 = Date.now();
  const r = await client.callTool({ name, arguments: args });
  if (process.env.TIMING) console.log(`${name} ${Date.now() - t0}ms`);
  const text = r.content.map((c) => c.text ?? `[${c.type}]`).join('\n');
  if (r.isError) throw new Error(`${name}: ${text}`);
  return text;
};
const refOf = (text, label) => {
  const m = text.match(new RegExp(`\\[((?:f\\d+:)?\\d+)\\][^\\n]*"${label}"`));
  assert(m, `no ref for "${label}" in:\n${text}`);
  return /^\d+$/.test(m[1]) ? Number(m[1]) : m[1];
};

const savedFiles = [];
// remove test downloads even if the run crashes (exit handlers must be synchronous)
process.on('exit', () => { for (const f of savedFiles) fs.rmSync(f, { force: true }); });
// Answers the prompt shown in the side panel by clicking the button with this label; returns its message.
const answerPrompt = async (label, note = '') => {
  await panel.bringToFront(); // background tabs don't render, so the UI can't be clicked there
  await panel.waitForSelector('#ask:not([hidden])');
  const msg = await panel.$eval('#ask-msg', (e) => e.textContent);
  if (note) await panel.type('#ask-text', note);
  const [btn] = await panel.$$(`xpath/.//section[@id="ask"]//button[normalize-space()="${label}"]`);
  await btn.click();
  await panel.waitForSelector('#ask[hidden]');
  return msg;
};
try {
  // wait for the extension to connect (it retries on open + every 30s alarm)
  for (let i = 0; ; i++) {
    try { await call('tabs_list'); break; } catch (e) { if (i > 40) throw e; await new Promise((r) => setTimeout(r, 250)); }
  }

  // the side panel names the MCP client that started the server (here this test, "e2e") and this profile's default name
  await panel.waitForFunction(() => /^Connected to e2e as profile "profile-[0-9a-f]{4}"$/.test(document.getElementById('status-text').textContent));

  // tab_open returns the tab and its page in one round trip
  const openedText = await call('tab_open', { url });
  const opened = { id: Number(/^Tab (\d+) \(your tab/.exec(openedText)?.[1]) };
  assert(opened.id, `agent tab should be in the Agent group: ${openedText.slice(0, 80)}`);
  assert.match(openedText, /"Email address"/);

  // navigate returns the page too, and same-page links are listed without the origin
  const nav = await call('navigate', { url });
  assert.match(nav, /^Tab \d+ .*\n[^]*"Email address"/);
  assert.match(nav, /"Get report" -> \/report\.txt/);

  // two sessions share the bridge at the same time, each in its own tab
  const second = new Client({ name: 'e2e-2', version: '0' });
  await second.connect(new StdioClientTransport({ command: 'node', args: [path.join(here, 'index.js')], stderr: 'ignore', env: { ...process.env } }));
  const theirs = (await second.callTool({ name: 'tab_open', arguments: { url: `${url}frame` } })).content[0].text;
  assert.match(theirs, /Frame button/);
  const [mine, other] = await Promise.all([call('read_page'), second.callTool({ name: 'read_page', arguments: {} })]);
  assert.match(mine, /Email address/, 'first session stays on its own tab though the second one opened a tab');
  assert.doesNotMatch(other.content[0].text, /Email address/);
  // each session sees which tabs are its own
  const theirId = Number(/^Tab (\d+)/.exec(theirs)[1]);
  const seenByFirst = JSON.parse(await call('tabs_list')), seenBySecond = JSON.parse((await second.callTool({ name: 'tabs_list', arguments: {} })).content[0].text);
  assert.equal(seenByFirst.find((t) => t.id === opened.id).owner, 'you');
  assert.equal(seenByFirst.find((t) => t.id === theirId).owner, 'other agent');
  assert.equal(seenBySecond.find((t) => t.id === theirId).owner, 'you');
  assert.equal(seenBySecond.find((t) => t.id === opened.id).owner, 'other agent');
  // a third session's first navigate opens its own tab rather than taking over the one in front
  const third = new Client({ name: 'e2e-3', version: '0' });
  await third.connect(new StdioClientTransport({ command: 'node', args: [path.join(here, 'index.js')], stderr: 'ignore', env: { ...process.env } }));
  const thirdTab = Number(/^Tab (\d+) \(your tab/.exec((await third.callTool({ name: 'navigate', arguments: { url: `${url}frame` } })).content[0].text)[1]);
  assert(thirdTab !== opened.id && thirdTab !== theirId);
  // all three act at the same moment, each in its own page
  const typed = await Promise.all([
    call('type', { selector: '#email', text: 'first@x.io' }),
    second.callTool({ name: 'click', arguments: { selector: 'label=Frame button' } }),
    third.callTool({ name: 'click', arguments: { selector: 'label=Frame button' } }),
  ]);
  assert.match(typed[0], /first@x\.io/);
  for (const r of typed.slice(1)) assert(!r.isError, r.content[0].text);
  await third.callTool({ name: 'tab_close', arguments: { tabId: thirdTab } });
  await third.close();
  await second.callTool({ name: 'tab_close', arguments: { tabId: Number(/^Tab (\d+)/.exec(theirs)[1]) } });
  await second.close();
  await call('tab_switch', { tabId: opened.id });

  const page = await call('read_page');
  // token savers: filter keeps matching lines only, text:false drops the text section
  const filtered = await call('read_page', { filter: 'email' });
  assert.match(filtered, /matching "email" \(1 of \d+\)/);
  assert.doesNotMatch(filtered, /button "Trusted only"/);
  assert.doesNotMatch(await call('read_page', { text: false }), /--- Text/);
  const email = refOf(page, 'Email address'); // name from <label for>
  const shadow = refOf(page, 'Shadow button'); // inside a shadow root
  const frameBtn = refOf(page, 'Frame button'); // inside an iframe -> "fN:M"
  const trustedBtn = refOf(page, 'Trusted only');
  assert.match(String(frameBtn), /^f\d+:\d+$/);

  assert.match(await call('click', { ref: shadow }), /SHADOW CLICKED/);
  assert.match(await call('click', { ref: frameBtn }), /FRAME CLICKED/);
  assert.match(await call('type', { ref: email, text: 'a@b.co' }), /= "a@b\.co"/);
  assert.match(await call('click', { ref: trustedBtn }), /SCRIPTED CLICK REJECTED/);

  await setTrusted(true);
  assert.match(await call('click', { ref: trustedBtn }), /TRUSTED CLICK/);
  assert.match(await call('type', { ref: email, text: 'trusted@x.io' }), /= "trusted@x\.io"/);
  assert.match(await call('press', { key: 'Tab' }), /TAB true/);
  assert.match(await call('click', { ref: frameBtn }), /FRAME CLICKED/); // same-origin frame, trusted coordinates
  await setTrusted(false);

  const b = await call('batch', { steps: [{ tool: 'type', args: { ref: email, text: 'batch@x.io' } }, { tool: 'click', args: { ref: shadow } }] });
  assert.match(b, /#1 type:[\s\S]*#2 click:/);
  assert.match(await call('screenshot'), /\[image\]/);

  // ---- phase 3 ----
  const saved = (text) => {
    const m = text.match(/Saved (.+?) \(\d+ bytes/);
    assert(m, `no saved file in:\n${text}`);
    savedFiles.push(m[1]);
    return m[1];
  };
  // download by URL, with a subfolder name
  const f1 = saved(await call('downloads', { url: `${url}report.txt`, filename: 'bridge-e2e/report.txt' }));
  assert.equal(fs.readFileSync(f1, 'utf8'), 'REPORT-CONTENT');
  // download started by clicking a link is reported in the click result
  const f2 = saved(await call('click', { ref: refOf(await call('read_page'), 'Get report') }));
  assert.equal(fs.readFileSync(f2, 'utf8'), 'REPORT-CONTENT');
  assert.match(JSON.stringify(JSON.parse(await call('downloads', { action: 'list', limit: 5 }))), /report/);

  // upload through the visible button next to a hidden multi-file input
  const tmp = path.join(os.tmpdir(), 'bridge-e2e-upload.txt');
  fs.writeFileSync(tmp, 'hello');
  const up = await call('upload', { ref: refOf(await call('read_page'), 'Upload a file'), paths: [tmp, tmp] });
  assert.match(up, /FILES: bridge-e2e-upload\.txt:5,bridge-e2e-upload\.txt:5/);
  await assert.rejects(call('upload', { paths: [path.join(os.tmpdir(), 'no-such-file.txt')] }), /Not a file/);
  fs.unlinkSync(tmp);

  const pdfFile = saved(await call('pdf', { filename: 'bridge-e2e/page.pdf' }));
  assert.equal(fs.readFileSync(pdfFile).subarray(0, 4).toString(), '%PDF');

  assert.match(await call('history', { query: '127.0.0.1' }), /127\.0\.0\.1/);

  const w = JSON.parse(await call('windows', { action: 'new', url }));
  assert.equal(JSON.parse(await call('windows')).length, 2);
  assert.match(await call('tabs_list'), new RegExp(`"id": ${w.tabId},[\\s\\S]*?"owner": "you"`));
  await call('windows', { action: 'close', windowId: w.windowId });

  // ask_human: answer through the real side panel UI
  const asked = call('ask_human', { message: 'Please solve the CAPTCHA', timeoutSec: 30 });
  assert.match(await answerPrompt('Done', 'solved it'), /CAPTCHA/);
  assert.match(await asked, /done\. Their note: solved it/);

  // a prompt from a session that leaves is dropped at once, so it can't hold up other sessions' prompts
  const gone = new WebSocket(`ws://127.0.0.1:${PORT || 17890}/peer?token=${token}`);
  await new Promise((r) => gone.on('open', r));
  gone.send(JSON.stringify({ id: 1, cmd: 'ask_human', args: { message: 'From a session that leaves', timeoutSec: 600 }, session: 'gone' }));
  await panel.waitForFunction(() => document.getElementById('ask-msg').textContent === 'From a session that leaves');
  const queued = call('ask_human', { message: 'Queued behind it', timeoutSec: 30 });
  gone.close();
  await panel.waitForFunction(() => document.getElementById('ask-msg').textContent === 'Queued behind it', { timeout: 5000 });
  assert.match(await answerPrompt('Done'), /Queued behind it/);
  assert.match(await queued, /done/);

  // the panel lists each session's tokens and time, newest first, at most 10; missing fields show "—"
  await panel.waitForFunction(() => /^e2e[0-9a-f]{4}/.test(document.querySelector('#sessions .session')?.textContent));
  assert.match(await panel.$eval('#sessions .session', (e) => e.textContent), /^e2e[0-9a-f]{4}Active(just now|\d+ min ago)\d+ (s|min)\d+ (s|min) in browser\d+ calls≈ [\d.]+k? tokens$/);
  const savedSessions = await panel.evaluate(async () => (await chrome.storage.local.get("sessions")).sessions);
  await panel.evaluate((list) => chrome.storage.local.set({ sessions: list }), [
    ...Array.from({ length: 11 }, (_, i) => ({ id: `fake${i}`, client: 'codex', first: i, last: 1000 + i, calls: 1, ms: 5, tokens: 10 })),
    { id: 'old0', last: 2000 }, // recorded without usage fields
  ]);
  await panel.waitForFunction(() => document.querySelectorAll('#sessions .session').length === 10 && /old0/.test(document.getElementById('sessions').textContent));
  assert.match(await panel.$eval('#sessions .session', (e) => e.textContent), /^Agentold0.*—— in browser— calls≈ — tokens$/);
  assert.equal(await panel.$$eval('#log .log', (l) => l.length <= 10), true);
  await panel.evaluate((list) => chrome.storage.local.set({ sessions: list }), savedSessions);

  // ---- phase 4 ----
  const tab = { tabId: opened.id }; // explicit: the panel tab becomes active when we answer prompts
  const setRules = (rules) => panel.evaluate((rules) => chrome.storage.local.set({ rules }), rules);

  // saved helpers
  // label= selectors find elements by name, and wait for ones an earlier step is still creating
  assert.match(await call('batch', { ...tab, steps: [{ tool: 'click', args: { selector: 'label=Make late' } }, { tool: 'click', args: { selector: 'label=Late button' } }] }), /late ok/);
  await assert.rejects(call('click', { ...tab, ref: 99999 }), /Element not found/);
  // a helper saved from refs is stored by element name, and each runs it once per item in one call
  const emailRef = refOf(await call('read_page', tab), 'Email address');
  assert.match(await call('helpers', { ...tab, action: 'save', name: 'by-ref', steps: [{ tool: 'type', args: { ref: emailRef, text: '{{email}}' } }] }), /vars: email/);
  const many = await call('helpers', { ...tab, action: 'run', name: 'by-ref', each: [{ email: 'a@x.io' }, { email: 'b@x.io' }] });
  assert.match(many, /run 1\/2[^\n]*ok[^]*run 2\/2[^\n]*ok[^]*b@x\.io/);
  await call('helpers', { ...tab, action: 'delete', name: 'by-ref' });
  assert.match(await call('helpers', { ...tab, action: 'save', name: 'fill-email', description: 'Fill the email box',
    steps: [{ tool: 'type', args: { selector: '#email', text: '{{email}}' } }] }), /vars: email/);
  assert.match(await call('read_page', tab), /Saved helpers for this site[^\n]*fill-email \(Fill the email box\)/);
  await assert.rejects(call('helpers', { ...tab, action: 'run', name: 'fill-email' }), /Missing vars: email/);
  assert.match(await call('helpers', { ...tab, action: 'run', name: 'fill-email', vars: { email: 'helper@x.io' } }), /= "helper@x\.io"/);

  // block: refused, hidden in tabs_list, and refused for reading
  const lh = { id: Number(/^Tab (\d+)/.exec(await call('tab_open', { url: url.replace('127.0.0.1', 'localhost') }))[1]) };
  await setRules({ localhost: 'block' });
  await assert.rejects(call('navigate', { ...tab, url: url.replace('127.0.0.1', 'localhost') }), /blocked agents on localhost/);
  await assert.rejects(call('read_page', { tabId: lh.id }), /blocked agents on localhost/);
  const listed = JSON.parse(await call('tabs_list')).find((t) => t.id === lh.id);
  assert.equal(listed.title, '(blocked site)');
  await call('tab_close', { tabId: lh.id }).catch(() => {}); // closing is an action on a blocked site: refused, fine
  await setRules({});

  // ask: deny once, then allow for 15 minutes
  await setRules({ '127.0.0.1': 'ask' });
  const denied = assert.rejects(call('click', { ...tab, ref: shadow }), /The user denied/); // expectation attached before it settles
  assert.match(await answerPrompt('Deny'), /click \[\d+\] button "Shadow button" on 127\.0\.0\.1/);
  await denied;
  const allowed = call('type', { ...tab, ref: email, text: 'ok@x.io' });
  await answerPrompt('Allow on this site for 15 min');
  assert.match(await allowed, /= "ok@x\.io"/);
  assert.match(await call('click', { ...tab, ref: shadow }), /Clicked button "Shadow button"/); // granted: no prompt
  assert(await panel.$eval('#ask', (e) => e.hidden));
  assert.match(await call('read_page', tab), /Email address/); // reading never asks
  await setRules({});

  console.log('e2e OK');
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  for (const f of savedFiles) fs.rmSync(f, { force: true });
  if (savedFiles[0]) fs.rmSync(path.dirname(savedFiles[0]), { recursive: true, force: true });
  // a failed run can leave Chrome busy; don't let cleanup hang the test
  await Promise.race([Promise.all([browser.close(), client.close()]), new Promise((r) => setTimeout(r, 5000))]);
  web.close();
  process.exit();
}
