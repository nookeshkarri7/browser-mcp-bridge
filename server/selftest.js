// Self-check: MCP client -> server -> fake extension. Run: node selftest.js
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import WebSocket, { WebSocketServer } from 'ws';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';

const PORT = '17999';
const token = execFileSync('node', ['index.js', '--token']).toString().trim();
const client = new Client({ name: 'selftest', version: '0' });
await client.connect(new StdioClientTransport({ command: 'node', args: ['index.js'], env: { ...process.env, BRIDGE_PORT: PORT, BRIDGE_WAIT_MS: '300' } }));

const tools = (await client.listTools()).tools.map((t) => t.name);
assert.deepEqual(tools.sort(), ['ask_human', 'batch', 'click', 'downloads', 'helpers', 'history', 'hover', 'navigate', 'pdf', 'press', 'profiles', 'read_page', 'screenshot', 'scroll', 'tab_close', 'tab_open', 'tab_switch', 'tabs_list', 'type', 'upload', 'windows']);
// the agent is told, at session start, to create and reuse helpers on its own
assert.match(client.getInstructions(), /save it with helpers action=save right away, without asking/);

const notConnected = await client.callTool({ name: 'tabs_list', arguments: {} });
assert(notConnected.isError);

const open = (t, origin) => new Promise((res) => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/?token=${t}`, { origin });
  ws.on('open', () => res(ws)); ws.on('error', () => res(null));
});
assert.equal(await open('wrong', 'chrome-extension://abc'), null, 'bad token must be rejected');
assert.equal(await open(token, 'https://evil.example'), null, 'web origin must be rejected');
const ext = await open(token, 'chrome-extension://abc');
assert(ext);
const echo = (ws) => ws.on('message', (m) => { const { id, cmd, args } = JSON.parse(m); ws.send(JSON.stringify({ id, result: [{ id: 1, cmd, args }] })); });
echo(ext);

const r = await client.callTool({ name: 'navigate', arguments: { url: 'https://example.com' } });
assert.match(r.content[0].text, /"cmd": "tab_open"/, 'a session with no tab of its own opens one instead of navigating the active tab');
// a session keeps using the tab it last named, whatever tab is active in the browser
await client.callTool({ name: 'read_page', arguments: { tabId: 7 } });
assert.match((await client.callTool({ name: 'click', arguments: { ref: 1 } })).content[0].text, /"tabId": 7/);
assert.match((await client.callTool({ name: 'navigate', arguments: { url: 'https://example.com' } })).content[0].text, /"cmd": "navigate"[^]*"tabId": 7/);

// several Chrome profiles stay connected at once, and a session picks one by name
const text = (r) => r.content[0].text;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tagged = (ws, tag) => ws.on('message', (m) => { const { id } = JSON.parse(m); if (id != null) ws.send(JSON.stringify({ id, result: tag })); });
const work = await open(`${token}&profile=w1&name=work`, 'chrome-extension://abc');
tagged(work, 'from work');
await sleep(100);
assert.equal(ext.readyState, WebSocket.OPEN, 'another profile connecting must not drop the first');
assert.equal(text(await client.callTool({ name: 'profiles', arguments: {} })), 'default (this session works here)\nwork');
await client.callTool({ name: 'profiles', arguments: { use: 'work' } });
assert.equal(text(await client.callTool({ name: 'tabs_list', arguments: {} })), 'from work');
assert((await client.callTool({ name: 'profiles', arguments: { use: 'nope' } })).isError, 'unknown profile name');
// the same profile reconnecting (worker restart) replaces its own old socket only
const work2 = await open(`${token}&profile=w1&name=work`, 'chrome-extension://abc');
tagged(work2, 'from work2');
await sleep(100);
assert.notEqual(work.readyState, WebSocket.OPEN);
assert.equal(ext.readyState, WebSocket.OPEN);
assert.equal(text(await client.callTool({ name: 'tabs_list', arguments: {} })), 'from work2');
await client.callTool({ name: 'profiles', arguments: { use: 'default' } });

// a second session shares the bridge through the first...
const peer = (origin) => new Promise((res) => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/peer?token=${token}`, origin ? { origin } : {});
  ws.on('open', () => res(ws)); ws.on('error', () => res(null));
});
assert.equal(await peer('https://evil.example'), null, 'a web page must not be able to join as a session');
// a session that leaves gets its prompts in the side panel dropped (they could hold up other sessions')
const cancels = new Promise((r) => ext.on('message', (m) => { const { cancel } = JSON.parse(m); if (cancel) r(cancel); }));
const leaving = await peer();
leaving.send(JSON.stringify({ id: 1, cmd: 'tabs_list', args: {}, session: 'leaving' }));
await new Promise((r) => leaving.on('message', r));
leaving.close();
assert.deepEqual(await cancels, ['leaving']);
const second = new Client({ name: 'second', version: '0' });
await second.connect(new StdioClientTransport({ command: 'node', args: ['index.js'], env: { ...process.env, BRIDGE_PORT: PORT }, stderr: 'ignore' }));
const both = await Promise.all([client, second].map((c) => c.callTool({ name: 'tabs_list', arguments: {} })));
for (const r of both) assert.match(r.content[0].text, /"cmd": "tabs_list"/);
// ...has its own default tab...
assert.doesNotMatch((await second.callTool({ name: 'click', arguments: { ref: 1 } })).content[0].text, /"tabId"/);
// ...and takes over the port when the first session ends; the extension reconnects to it
await client.close();
let ext2 = null;
for (let i = 0; i < 50 && !ext2; i++) { await new Promise((r) => setTimeout(r, 200)); ext2 = await open(token, 'chrome-extension://abc'); }
assert(ext2, 'second session should take over the port');
echo(ext2);
assert.match((await second.callTool({ name: 'tabs_list', arguments: {} })).content[0].text, /"cmd": "tabs_list"/);
// an owner from before sessions could share refuses peers: say so at once, then connect once it is gone
const OLD_PORT = String(Number(PORT) + 1);
const old = new WebSocketServer({ host: '127.0.0.1', port: OLD_PORT, verifyClient: () => false });
await new Promise((r) => old.on('listening', r));
const late = new Client({ name: 'late', version: '0' });
await late.connect(new StdioClientTransport({ command: 'node', args: ['index.js'], env: { ...process.env, BRIDGE_PORT: OLD_PORT }, stderr: 'ignore' }));
const t0 = Date.now();
assert.match((await late.callTool({ name: 'tabs_list', arguments: {} })).content[0].text, /cannot share it/);
assert(Date.now() - t0 < 5000, 'should not wait out the connection timeout');
await new Promise((r) => old.close(r));
let ext3 = null;
for (let i = 0; i < 50 && !ext3; i++) { await new Promise((r) => setTimeout(r, 200)); ext3 = await new Promise((res) => { const ws = new WebSocket(`ws://127.0.0.1:${OLD_PORT}/?token=${token}`, { origin: 'chrome-extension://abc' }); ws.on('open', () => res(ws)); ws.on('error', () => res(null)); }); }
assert(ext3, 'the waiting session should take the port once the old owner is gone');
ext3.close(); await late.close();
console.log('selftest OK');
ext2.close(); await second.close();
