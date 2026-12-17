// One-time setup: registers this bridge as an MCP server with the local Claude Code and/or Codex CLI
// (default homes plus every Orca agent profile), then prints the token to paste into the extension's side panel.
// Usage: npm run setup            (register with every CLI found)
//        npm run setup -- --dry-run   (only print what it would run)
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const NAME = 'chrome-bridge';
const dry = process.argv.includes('--dry-run');
const index = path.join(path.dirname(fileURLToPath(import.meta.url)), 'index.js');
// shell: the CLIs are .cmd shims on Windows. The path is quoted for spaces.
// env: a null value removes that variable for the child.
const sh = (cmd, env = {}) => {
  const e = { ...process.env, ...env };
  for (const k in env) if (env[k] == null) delete e[k];
  return spawnSync(cmd, { shell: true, stdio: 'pipe', encoding: 'utf8', env: e });
};

const claude = { bin: 'claude', add: `claude mcp add --scope user ${NAME} -- node "${index}"`, remove: `claude mcp remove --scope user ${NAME}` };
const codex = { bin: 'codex', add: `codex mcp add ${NAME} -- node "${index}"`, remove: `codex mcp remove ${NAME}` };
// Default homes. The home variables are cleared so running this inside an Orca session still hits the default home.
const clis = [
  { ...claude, name: 'Claude Code', env: { CLAUDE_CONFIG_DIR: null } },
  { ...codex, name: 'Codex', env: { CODEX_HOME: null } },
];
// Orca runs its agents with their own config homes, so sessions started from Orca need their own registration.
const orca = process.env.APPDATA ? path.join(process.env.APPDATA, 'orca') : path.join(os.homedir(), '.config', 'orca');
const dirs = (p) => { try { return fs.readdirSync(p, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return []; } };
for (const id of dirs(path.join(orca, 'claude-profiles'))) {
  const home = path.join(orca, 'claude-profiles', id, 'home');
  if (fs.existsSync(home)) clis.push({ ...claude, name: `Orca Claude profile ${id.slice(0, 8)}`, env: { CLAUDE_CONFIG_DIR: home } });
}
const orcaCodex = path.join(orca, 'codex-runtime-home', 'home');
if (fs.existsSync(path.join(orcaCodex, 'config.toml'))) clis.push({ ...codex, name: 'Orca Codex', env: { CODEX_HOME: orcaCodex } });

for (const c of clis) {
  if (dry) {
    const envText = Object.entries(c.env).map(([k, v]) => `${k}=${v ?? '(unset)'} `).join('');
    console.log(`[dry run] ${c.name}: ${envText}${c.add}`);
    continue;
  }
  if (sh(`${c.bin} --version`, c.env).status !== 0) { console.log(`- ${c.name}: not installed, skipped`); continue; }
  const r = sh(c.add, c.env);
  if (r.status === 0) { console.log(`✓ ${c.name}: registered as "${NAME}"`); continue; }
  const msg = `${r.stdout}${r.stderr}`.trim();
  if (/already exists/i.test(msg)) { console.log(`✓ ${c.name}: already registered (to re-register: ${c.remove})`); }
  else console.log(`✗ ${c.name}: ${msg || `exit ${r.status}`}`);
}

const token = sh(`node "${index}" --token`).stdout.trim();
console.log(`
Next:
1. chrome://extensions -> Developer mode -> Load unpacked -> ${path.resolve(path.dirname(index), '../extension')}
2. Click the extension icon -> Connection -> paste this token -> Save and connect:
   ${token}
3. Start a new Claude Code or Codex session (terminal or Orca). The side panel shows "Connected to Claude Code" (or Codex).`);
