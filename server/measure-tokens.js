// Measures how big read_page output is on real sites (the text the agent has to read).
// Injects extension/page.js straight into pages, so it needs no bridge and no port.
// Usage: node measure-tokens.js [url ...]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';

const here = path.dirname(fileURLToPath(import.meta.url));
const lib = fs.readFileSync(path.resolve(here, '../extension/page.js'), 'utf8');
const urls = process.argv.slice(2).length ? process.argv.slice(2) : [
  'https://en.wikipedia.org/wiki/Web_browser',
  'https://news.ycombinator.com/',
  'https://github.com/trending',
  'https://www.bbc.com/news',
  'https://www.amazon.com/s?k=laptop',
];
const browser = await puppeteer.launch({ headless: true });
let total = 0;
try {
  for (const url of urls) {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800 });
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await new Promise((r) => setTimeout(r, 1500));
      await page.evaluate(lib);
      const t0 = Date.now();
      const out = await page.evaluate(() => window.__mcp.observe('read'));
      const ms = Date.now() - t0;
      const els = (out.match(/^\[\d+\]/gm) || []).length;
      console.log(`${String(Math.round(out.length / 4)).padStart(6)} tokens  ${String(els).padStart(3)} elements  ${String(ms).padStart(5)} ms  ${url}`);
      total += out.length / 4;
      if (process.env.DUMP) fs.writeFileSync(path.join(here, `dump-${new URL(url).hostname}.txt`), out);
    } catch (e) { console.log(`  failed  ${url}: ${e.message}`); }
    await page.close();
  }
  console.log(`${String(Math.round(total)).padStart(6)} tokens total (chars / 4)`);
} finally { await browser.close(); }
