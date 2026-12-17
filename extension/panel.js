const $ = (id) => document.getElementById(id);
// el('button', { textContent: 'Hi', 'aria-label': 'Say hi' }, ...children). Dashed keys become attributes.
function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) k.includes('-') ? e.setAttribute(k, v) : (e[k] = v);
  e.append(...kids);
  return e;
}
const local = chrome.storage.local, session = chrome.storage.session;

// Icon from the sprite in panel.html.
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

// ---- status, activity log ----
// Friendly names for MCP clientInfo.name values; anything else is shown as sent.
const CLIENTS = { 'claude-code': 'Claude Code', 'codex-mcp-client': 'Codex', codex: 'Codex' };
let profileName = '';
let status = {};
function renderStatus(on = status.on, client = status.client) {
  status = { on, client };
  $('status').className = `status status--${on ? 'ok' : 'err'}`;
  $('status-icon').setAttribute('href', on ? '#i-ok' : '#i-err');
  $('status-text').replaceChildren(...(!on
    ? [el('span', { className: 'status-key', textContent: 'Not connected.' }), ' Start a new Claude Code or Codex session (sessions opened before setup do not load the bridge).']
    : [el('span', { className: 'status-key', textContent: 'Connected' }), client ? ` to ${CLIENTS[client] || client}` : ' to local MCP server',
      ...(profileName ? [' as profile ', el('span', { className: 'status-id', textContent: `"${profileName}"` })] : [])]));
}

function renderLog(log = []) {
  $('log').replaceChildren(...(log.length ? log.slice(0, 10).map((e) => el('li', { className: e.ok ? 'log' : 'log log--fail' },
    el('div', { className: 'log-head' },
      el('span', { className: 'log-cmd' }, ...(e.ok ? [] : [el('span', { className: 'log-x', 'aria-label': 'Failed', textContent: '✗' }), ' ']), e.cmd),
      el('span', { className: 'log-meta', textContent: `${e.ms} ms · ${new Date(e.at).toLocaleTimeString()}` })),
    el('pre', { className: 'log-io' }, `${e.args}\n`, el('span', { className: 'log-res', textContent: `→ ${e.out}` }))))
    : [el('li', { className: 'empty', textContent: 'None yet.' })]));
  $('clear').disabled = !log.length;
}

// ---- per-session usage (recorded by the service worker) ----
// Sessions recorded before this feature, or with a field missing, show "—" for it.
const num = (n) => Number.isFinite(n);
const fmtTime = (ms) => {
  if (!num(ms)) return '—';
  const s = Math.round(ms / 1000), m = Math.round(s / 60);
  return s < 60 ? `${s} s` : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};
const fmtTokens = (n) => (!num(n) ? '—' : n < 1000 ? String(n) : `${(n / 1000).toFixed(1)}k`);
const ago = (t) => {
  if (!num(t)) return '';
  const m = Math.round((Date.now() - t) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : m < 2880 ? 'Yesterday' : new Date(t).toLocaleDateString();
};
const ACTIVE_MS = 5 * 60000; // a session that acted this recently is marked Active
let shownSessions = [];
function renderSessions(list = shownSessions) {
  shownSessions = list || [];
  const rows = [...shownSessions].sort((a, b) => (b.last || 0) - (a.last || 0)).slice(0, 10).map((s) => {
    const active = num(s.last) && Date.now() - s.last < ACTIVE_MS;
    return el('li', { className: active ? 'session session--active' : 'session' },
      el('div', { className: 'session-top' },
        el('span', { className: 'session-name', textContent: CLIENTS[s.client] || s.client || 'Agent' }),
        el('span', { className: 'session-id', textContent: String(s.id).slice(0, 4) }),
        ...(active ? [el('span', { className: 'session-now', textContent: 'Active' })] : []),
        el('span', { className: 'session-when', textContent: ago(s.last) })),
      el('div', { className: 'session-stats' },
        el('span', { title: 'First to last action', textContent: fmtTime(s.last - s.first) }),
        el('span', { textContent: `${fmtTime(s.ms)} in browser` }),
        el('span', { textContent: `${num(s.calls) ? s.calls : '—'} calls` }),
        el('span', { textContent: `≈ ${fmtTokens(s.tokens)} tokens` })));
  });
  $('sessions').replaceChildren(...(rows.length ? rows : [el('li', { className: 'empty', textContent: 'None yet. A session appears here when an agent uses the browser.' })]));
}
setInterval(() => renderSessions(), 30000); // keeps "2 min ago" and Active current

// ---- prompts from the agent (ask_human, confirmations) ----
function renderAsk(ask) {
  $('ask').hidden = !ask;
  if (!ask) return;
  $('ask-title').textContent = ask.title || 'Your agent needs help';
  $('ask-msg').textContent = ask.message;
  $('ask-text').value = '';
  const buttons = ask.buttons || [['done', 'Done'], ['declined', "I won't do this"]];
  $('ask-buttons').className = buttons.length > 2 ? 'ask-actions ask-actions--stack' : 'ask-actions';
  $('ask-buttons').replaceChildren(...buttons.map(([status, label], i) =>
    el('button', { type: 'button', className: i ? (status === 'deny' ? 'btn btn--danger' : 'btn') : 'btn btn--primary', textContent: label, onclick: () => session.set({ askReply: { id: ask.id, status, text: $('ask-text').value.trim() } }) })));
  $('ask-buttons').firstChild?.focus();
}

// ---- site rules ----
function hostFrom(input) {
  const s = input.trim().toLowerCase();
  try { return new URL(s.includes('://') ? s : `https://${s}`).hostname; } catch { return null; }
}

function renderRules(rules = {}) {
  $('default-rule').value = rules['*'] || 'allow';
  const hosts = Object.keys(rules).filter((h) => h !== '*').sort();
  $('rules-count').textContent = hosts.length || '';
  $('rules').replaceChildren(...hosts.map((h) => {
    const sel = el('select', { 'aria-label': `Rule for ${h}` },
      ...['allow', 'ask', 'block'].map((v) => el('option', { value: v, textContent: v[0].toUpperCase() + v.slice(1) })));
    sel.value = rules[h];
    sel.onchange = () => setRule(h, sel.value);
    return el('li', { className: 'rule' }, el('span', { className: 'rule-host', textContent: h }), el('span', { className: 'select' }, sel),
      el('button', { type: 'button', className: 'icon-btn', 'aria-label': `Remove rule for ${h}`, onclick: () => setRule(h, null) }, icon('x')));
  }));
  if (!hosts.length) $('rules').append(el('li', { className: 'help', textContent: 'No site rules yet.' }));
}

async function setRule(host, value) {
  const { rules = {} } = await local.get('rules');
  if (value) rules[host] = value; else delete rules[host];
  await local.set({ rules });
}

$('add-rule').onsubmit = (e) => {
  e.preventDefault();
  const host = hostFrom($('rule-host').value);
  if (!host) { $('rule-host').setCustomValidity('Enter a site like example.com'); $('rule-host').reportValidity(); return; }
  $('rule-host').setCustomValidity('');
  setRule(host, $('rule-value').value);
  $('rule-host').value = '';
};
$('default-rule').onchange = (e) => setRule('*', e.target.value === 'allow' ? null : e.target.value);

// ---- saved helpers, grouped by site ----
function renderHelpers(helpers = {}) {
  const groups = Object.entries(helpers).filter(([, hs]) => Object.keys(hs).length).map(([host, hs]) => el('div', { className: 'hgroup' },
    el('h3', { className: 'hsite', textContent: host }),
    el('ul', {}, ...Object.entries(hs).map(([name, h]) => el('li', { className: 'helper' },
      el('div', {},
        el('span', { className: 'helper-name', textContent: name }),
        el('span', { className: 'helper-steps', textContent: `${h.steps.length} steps` }),
        ...(h.description ? [el('p', { className: 'helper-desc', textContent: h.description })] : [])),
      el('button', {
        type: 'button', className: 'icon-btn', 'aria-label': `Delete helper ${name} for ${host}`,
        onclick: async () => {
          const { helpers: all = {} } = await local.get('helpers');
          delete all[host]?.[name];
          if (all[host] && !Object.keys(all[host]).length) delete all[host];
          await local.set({ helpers: all });
        },
      }, icon('trash')))))));
  $('helpers-count').textContent = Object.values(helpers).reduce((n, hs) => n + Object.keys(hs).length, 0) || '';
  $('helpers').replaceChildren(...(groups.length ? groups : [el('p', { className: 'help', textContent: 'None yet.' })]));
}

// ---- wiring ----
local.get(['token', 'trusted', 'rules', 'helpers', 'profileName', 'sessions']).then(({ token, trusted, rules, helpers, profileName: name, sessions }) => {
  renderSessions(sessions);
  $('token').value = token || '';
  $('profile-name').value = name || '';
  $('setup').open = !token;
  $('trusted').checked = trusted === true;
  renderRules(rules);
  renderHelpers(helpers);
});
// The name in use (typed, or the signed-in account) comes from the service worker.
const showProfile = (name = '') => { profileName = name; $('profile-name').placeholder = name; renderStatus(); };
session.get(['connected', 'client', 'log', 'ask', 'profile']).then(({ connected, client, log, ask, profile }) => { renderStatus(connected, client); showProfile(profile); renderLog(log); renderAsk(ask); });

session.onChanged.addListener((c) => {
  if (c.connected || c.client) session.get(['connected', 'client']).then(({ connected, client }) => renderStatus(connected, client));
  if (c.profile) showProfile(c.profile.newValue);
  if (c.log) renderLog(c.log.newValue);
  if (c.ask) renderAsk(c.ask.newValue);
});
local.onChanged.addListener((c) => {
  if (c.sessions) renderSessions(c.sessions.newValue);
  if (c.rules) renderRules(c.rules.newValue);
  if (c.helpers) renderHelpers(c.helpers.newValue);
});

$('trusted').onchange = (e) => local.set({ trusted: e.target.checked });
// Saving reconnects with the new name. Empty goes back to the signed-in account's name.
$('profile-name').onchange = (e) => { const v = e.target.value.trim(); v ? local.set({ profileName: v }) : local.remove('profileName'); };
$('save').onclick = () => local.set({ token: $('token').value.trim() });
$('clear').onclick = () => session.set({ log: [] });
