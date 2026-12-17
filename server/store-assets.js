// Renders the Chrome Web Store images into ../store: screenshot-1.png (1280x800) and promo-small.png (440x280).
// The screenshot shows the real side panel, connected, after a few real tool calls.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';

// The extension always dials 17890, so a running agent session would be hijacked by the test browser.
const busy = await new Promise((r) => { const c = net.connect(17890, '127.0.0.1', () => { c.destroy(); r(true); }).on('error', () => r(false)); });
if (busy) { console.error('Port 17890 is in use by an agent session. Close Claude Code/Codex sessions, then run again.'); process.exit(1); }

const here = path.dirname(fileURLToPath(import.meta.url));
const EXT = path.resolve(here, '../extension');
const OUT = path.resolve(here, '../store');
const icon = fs.readFileSync(path.join(EXT, 'icon128.png')).toString('base64');

const web = http.createServer((q, s) => { s.setHeader('content-type', 'text/html'); s.end('<title>Order form</title><h1>Order form</h1><label>Email <input id=e></label><button>Place order</button>'); });
await new Promise((r) => web.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${web.address().port}/`;

const token = execFileSync('node', [path.join(here, 'index.js'), '--token']).toString().trim();
const client = new Client({ name: 'claude-code', version: '1' });
await client.connect(new StdioClientTransport({ command: 'node', args: [path.join(here, 'index.js')], stderr: 'ignore' }));
const browser = await puppeteer.launch({ headless: true, enableExtensions: [EXT], args: [`--disable-extensions-except=${EXT}`] });
try {
  const sw = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().endsWith('background.js'));
  const panel = await browser.newPage();
  await panel.setViewport({ width: 380, height: 760, deviceScaleFactor: 2 });
  await panel.goto(sw.url().replace('background.js', 'panel.html'));
  await panel.evaluate((token) => chrome.storage.local.set({ token, rules: { 'mybank.com': 'block', 'mail.google.com': 'ask', '*': 'allow' } }), token);
  await panel.waitForFunction(() => /Connected to/.test(document.querySelector('#status')?.textContent), { timeout: 60000 });
  const tool = (name, args = {}) => client.callTool({ name, arguments: args });
  const { content } = await tool('tab_open', { url });
  const tabId = Number(/^Tab (\d+)/.exec(content[0].text)[1]);
  await tool('read_page', { tabId });
  await tool('type', { tabId, ref: 1, text: 'me@example.org' });
  await tool('click', { tabId, ref: 2 }).catch(() => {});
  await panel.bringToFront();
  await panel.reload();
  await panel.waitForFunction(() => /Connected to/.test(document.querySelector('#status')?.textContent));
  await new Promise((r) => setTimeout(r, 500));
  const shot = (await panel.screenshot({ encoding: 'base64' }));

  const page = await browser.newPage();
  const render = async (w, h, html, file) => {
    await page.setViewport({ width: w, height: h });
    await page.setContent(`<style>*{margin:0;box-sizing:border-box}body{width:${w}px;height:${h}px;font-family:Segoe UI,system-ui,sans-serif;overflow:hidden}</style>${html}`);
    await page.screenshot({ path: path.join(OUT, file) });
  };
  await render(1280, 800, `
    <div style="display:flex;height:100%;background:linear-gradient(135deg,#f5f3ff,#ede9fe);align-items:center;gap:64px;padding:0 80px">
      <div style="flex:1">
        <img src="data:image/png;base64,${icon}" width=72>
        <h1 style="font-size:46px;color:#1e1b4b;margin:24px 0 16px;line-height:1.15">Your local AI agent,<br>in your real Chrome</h1>
        <p style="font-size:21px;color:#4c1d95;line-height:1.55">Claude Code or Codex reads pages, clicks, types and downloads in the browser you're signed in to.</p>
        <p style="font-size:21px;color:#4c1d95;line-height:1.55;margin-top:18px">Connects only to 127.0.0.1. Block or approve any site.</p>
      </div>
      <img src="data:image/png;base64,${shot}" style="width:380px;height:760px;border-radius:14px;box-shadow:0 20px 50px #4c1d9540">
    </div>`, 'screenshot-1.png');
  await render(440, 280, `
    <div style="height:100%;background:linear-gradient(135deg,#6d28d9,#4c1d95);color:#fff;padding:36px;display:flex;flex-direction:column;justify-content:center">
      <img src="data:image/png;base64,${icon}" width=64>
      <h1 style="font-size:30px;margin:18px 0 8px">Browser MCP Bridge</h1>
      <p style="font-size:17px;opacity:.9">Let Claude Code and Codex drive your Chrome. Local only.</p>
    </div>`, 'promo-small.png');
  console.log('wrote store/screenshot-1.png and store/promo-small.png');
} finally {
  await Promise.race([Promise.all([browser.close(), client.close()]), new Promise((r) => setTimeout(r, 5000))]);
  web.close();
  process.exit();
}
