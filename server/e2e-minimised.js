// Checks the bridge with the browser window minimised and with the user on another tab. Opens a real
// Chrome window with background throttling left on, so it is not part of npm test. Run: node e2e-minimised.js
// Fails (exit 1) if any call hangs or a click's change is not reported on the click.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import puppeteer from 'puppeteer';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http';
import { execFileSync } from 'node:child_process';
const PORT = '17891';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-ext-'));
fs.cpSync('../extension', tmp, { recursive: true });
fs.writeFileSync(path.join(tmp, 'background.js'), fs.readFileSync('../extension/background.js', 'utf8').replace('17890', PORT));
const web = http.createServer((q, s) => { s.setHeader('content-type', 'text/html'); s.end('<title>T</title><input id=i placeholder=Name><button onclick="setTimeout(()=>out.textContent=\'clicked \'+Date.now(),50)">Go</button><p id=out></p>' + '<p>filler text for the page so it is not empty. '.repeat(5)); });
await new Promise((r) => web.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${web.address().port}/`;
const token = execFileSync('node', ['index.js', '--token']).toString().trim();
const client = new Client({ name: 'repro', version: '0' });
await client.connect(new StdioClientTransport({ command: 'node', args: ['index.js'], stderr: 'ignore', env: { ...process.env, BRIDGE_PORT: PORT } }));
const browser = await puppeteer.launch({ headless: false, enableExtensions: [tmp],
  ignoreDefaultArgs: ['--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'],
  args: [`--disable-extensions-except=${tmp}`, '--window-size=1000,700'] });
const call = async (name, args = {}, limit = 20000) => {
  const t0 = Date.now();
  const r = await Promise.race([client.callTool({ name, arguments: args }), new Promise((r) => setTimeout(() => r({ hang: true }), limit))]);
  const text = r.hang ? `HANG >${limit / 1000}s` : r.content.map((c) => c.text ?? `[${c.type} ${Math.round(c.data.length / 1024)}KB]`).join(' ').replace(/\s+/g, ' ').slice(0, 90);
  console.log(`${String(Date.now() - t0).padStart(6)} ms  ${name.padEnd(11)} ${r.isError ? 'ERROR ' : ''}${text}`);
  if (r.hang || r.isError || (name === 'click' && !/clicked \d+/.test(text))) process.exitCode = 1;
  return r;
};
try {
  const sw = await browser.waitForTarget((t) => t.type() === 'service_worker');
  const panel = await browser.newPage();
  await panel.goto(sw.url().replace('background.js', 'panel.html'));
  await panel.evaluate((token, trusted) => chrome.storage.local.set({ token, trusted }), token, process.env.TRUSTED === '1');
  const cdp = await browser.target().createCDPSession();
  const { windowId } = await cdp.send('Browser.getWindowForTarget', { targetId: panel.target()._targetId });
  let tabId;
  const state = async () => {
    const { bounds } = await cdp.send('Browser.getWindowBounds', { windowId });
    const pg = (await browser.pages()).find((p) => p.url() === url);
    const vis = await Promise.race([pg.evaluate(() => document.visibilityState + (document.wasDiscarded ? ' discarded' : '')), new Promise((r) => setTimeout(() => r('NO ANSWER in 3s'), 3000))]);
    const t0 = Date.now(); const lag = await Promise.race([pg.evaluate(() => new Promise((r) => setTimeout(r, 30))).then(() => Date.now() - t0), new Promise((r) => setTimeout(() => r('>5000'), 5000))]);
    console.log(`    window=${bounds.windowState} page=${vis} 30ms-timer-took=${lag}ms`);
  };
  const run = async (label) => {
    console.log(`--- ${label}`); await state();
    if (process.env.DIAG) { await call('tabs_list', {}, 5000); await call('scroll', { tabId, dy: 10 }, 5000); await call('read_page', { tabId }, 5000); await call('history', {}, 5000); return; }
    if (process.env.DIAG2 && label.includes('minim')) { await call('tabs_list', {}, 5000); await call('history', {}, 5000); await call('scroll', { tabId, dy: 10 }, 5000); await call('read_page', { tabId }, 5000); }
    await call('read_page'); await call('click', { selector: 'button' }); await call('type', { selector: '#i', text: 'abc' });
    await call('press', { key: 'Enter' }); await call('screenshot');
  };
  tabId = Number(/^Tab (\d+)/.exec((await call('tab_open', { url })).content[0].text)[1]);
  await run('window visible');
  await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } });
  await new Promise((r) => setTimeout(r, Number(process.env.HIDDEN_MS || 12000)));
  await run('window minimised');
  {
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
    await panel.bringToFront(); await new Promise((r) => setTimeout(r, 3000));
    await run('user switched to another tab');
  }
} finally { await Promise.race([Promise.all([browser.close(), client.close()]), new Promise((r) => setTimeout(r, 5000))]); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(process.exitCode); }
