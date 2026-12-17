const $ = (id) => document.getElementById(id);
// el('button', { textContent: 'Hi', 'aria-label': 'Say hi' }, ...children). Dashed keys become attributes.
function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) k.includes('-') ? e.setAttribute(k, v) : (e[k] = v);
  e.append(...kids);
  return e;
}
const local = chrome.storage.local, session = chrome.storage.session;

// ---- status, activity log ----
// Friendly names for MCP clientInfo.name values; anything else is shown as sent.
const CLIENTS = { 'claude-code': 'Claude Code', 'codex-mcp-client': 'Codex', codex: 'Codex' };
let profileName = '';
let status = {};
function renderStatus(on = status.on, client = status.client) {
  status = { on, client };
  $('status').textContent = !on ? 'Not connected. Start a new Claude Code or Codex session (sessions opened before setup do not load the bridge).'
    : `Connected${client ? ` to ${CLIENTS[client] || client}` : ' to local MCP server'}${profileName ? ` as profile "${profileName}"` : ''}`;
  $('status').className = on ? 'on' : 'off';
}

function renderLog(log = []) {
  $('log').replaceChildren(...log.map((e) => el('li', {},
    el('span', { className: 'meta', textContent: `${e.ms} ms · ${new Date(e.at).toLocaleTimeString()}` }),
    el('span', { className: e.ok ? 'cmd' : 'cmd fail', textContent: `${e.ok ? '' : '✗ '}${e.cmd}` }),
    el('pre', { textContent: `${e.args}\n→ ${e.out}` }))));
}

// ---- prompts from the agent (ask_human, confirmations) ----
function renderAsk(ask) {
  $('ask').hidden = !ask;
  if (!ask) return;
  $('ask-title').textContent = ask.title || 'Your agent needs help';
  $('ask-msg').textContent = ask.message;
  $('ask-text').value = '';
  $('ask-buttons').replaceChildren(...(ask.buttons || [['done', 'Done'], ['declined', "I won't do this"]]).map(([status, label]) =>
    el('button', { textContent: label, onclick: () => session.set({ askReply: { id: ask.id, status, text: $('ask-text').value.trim() } }) })));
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
  $('rules').replaceChildren(...hosts.map((h) => {
    const sel = el('select', { 'aria-label': `Rule for ${h}` },
      ...['allow', 'ask', 'block'].map((v) => el('option', { value: v, textContent: v[0].toUpperCase() + v.slice(1) })));
    sel.value = rules[h];
    sel.onchange = () => setRule(h, sel.value);
    return el('li', { className: 'row' }, el('span', { textContent: h }), sel,
      el('button', { textContent: 'Remove', 'aria-label': `Remove rule for ${h}`, onclick: () => setRule(h, null) }));
  }));
  if (!hosts.length) $('rules').append(el('li', { className: 'muted', textContent: 'No site rules yet.' }));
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

// ---- saved helpers ----
function renderHelpers(helpers = {}) {
  const rows = Object.entries(helpers).flatMap(([host, hs]) => Object.entries(hs).map(([name, h]) =>
    el('li', { className: 'row' },
      el('span', { textContent: `${host} · ${name}${h.description ? ` — ${h.description}` : ''} (${h.steps.length} steps)` }),
      el('button', {
        textContent: 'Delete', 'aria-label': `Delete helper ${name} for ${host}`,
        onclick: async () => {
          const { helpers: all = {} } = await local.get('helpers');
          delete all[host]?.[name];
          if (all[host] && !Object.keys(all[host]).length) delete all[host];
          await local.set({ helpers: all });
        },
      }))));
  $('helpers').replaceChildren(...(rows.length ? rows : [el('li', { className: 'muted', textContent: 'None yet.' })]));
}

// ---- wiring ----
local.get(['token', 'trusted', 'rules', 'helpers', 'profileName']).then(({ token, trusted, rules, helpers, profileName: name }) => {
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
  if (c.rules) renderRules(c.rules.newValue);
  if (c.helpers) renderHelpers(c.helpers.newValue);
});

$('trusted').onchange = (e) => local.set({ trusted: e.target.checked });
// Saving reconnects with the new name. Empty goes back to the signed-in account's name.
$('profile-name').onchange = (e) => { const v = e.target.value.trim(); v ? local.set({ profileName: v }) : local.remove('profileName'); };
$('save').onclick = () => local.set({ token: $('token').value.trim() });
$('clear').onclick = () => session.set({ log: [] });
