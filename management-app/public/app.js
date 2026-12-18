// Pho Ha Noi Management System — SPA
const S = { token: null, user: null, locations: [], loc: null, section: 'overview', tab: 'dashboard', menuTab: 'menu', staffTab: 'directory', reportTab: 'inventory', msgTab: 'inbox', unread: 0, msgThread: null, msgArchived: false, hoursKind: 'daily', hoursAnchor: null, perfDays: 90, locView: 'list', locDetailId: null, locTab: 'details', ckTab: 'overview', schedWeek: null, mySchedWeek: null, dayTaskDate: null };
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// Display a stored 10-digit login phone as (xxx) xxx-xxxx; pass anything else through.
const fmtPhone = (v) => { const d = String(v == null ? '' : v).replace(/\D+/g, ''); return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : (v || '—'); };
// Stored timestamps are UTC ('YYYY-MM-DD HH:MM:SS', via SQLite datetime('now')).
// Show them in the viewer's local time instead of raw UTC.
function fmtLocalTs(ts) {
  if (!ts) return '';
  let s = String(ts).includes('T') ? String(ts) : String(ts).replace(' ', 'T');
  if (!/[Z+]/.test(s.slice(10))) s += 'Z'; // mark as UTC if no zone
  const d = new Date(s);
  if (isNaN(d)) return ts;
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
const money = (n) => '$' + (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const numf = (n) => (Number(n) || 0).toLocaleString('en-US', { maximumFractionDigits: 3 });

// ── API ────────────────────────────────────────────────────────────────────
async function api(pathOrPath, opts = {}) {
  const headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
  if (S.token) headers.Authorization = 'Bearer ' + S.token;
  const res = await fetch('/api' + pathOrPath, Object.assign({}, opts, { headers }));
  if (res.status === 401 && S.token) { forceRelogin(); throw new Error('Session expired'); }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

// A 401 while we hold a token means the JWT expired or was revoked. Tear the
// session down cleanly — a reload kills every timer and the Service SSE stream —
// and return to the login screen with a note, rather than showing stale data
// and silently retrying a dead token.
function forceRelogin() {
  if (S._expiring) return;   // one 401 wins even if several fire at once
  S._expiring = true;
  try { sessionStorage.setItem('phn_expired', '1'); } catch { /* private mode */ }
  localStorage.clear();
  location.reload();
}

// The "session expired" notice, shown as a dismissible top banner on the login
// screen after a forced re-login (the inline .err stays for wrong-password).
function showSessionBanner() {
  const b = $('sessionBanner'); if (!b) return;
  b.hidden = false;
  const hide = () => { b.hidden = true; clearTimeout(t); };
  const x = $('sessionBannerX'); if (x) x.onclick = hide;
  const t = setTimeout(hide, 6000);   // auto-dismiss after a few seconds
}
// The location the inventory tools act on: the Central Kitchen when we're inside the
// Central Kitchen section, otherwise the picked Inventory location. This lets the CK
// section reuse the Inventory views (Glossary/Stock/Orders/Lots/Vendors/Reports),
// scoped to the CK, while the Inventory section stays scoped to S.loc.
const invLoc = () => (S.section === 'distribution' && S.distHubId ? S.distHubId : (S.section === 'warehouse' && S.whLocId ? S.whLocId : (S.section === 'central' && S.ckLocId ? S.ckLocId : S.loc)));
// The active inventory-family tab regardless of section (stores use S.tab, CK S.ckTab, WH S.whTab).
const invTab = () => (S.section === 'central' ? S.ckTab : S.section === 'warehouse' ? S.whTab : S.tab);
const invQ = (p) => `/inventory${p}${p.includes('?') ? '&' : '?'}${invLoc() ? 'location_id=' + invLoc() : ''}`;
const invName = () => { const id = invLoc(); const l = [...(S.locations || []), ...(S.warehouses || [])].find(x => String(x.id) === String(id)); return l ? (l.name || '').replace('Pho Ha Noi — ', '') : (S.section === 'central' ? 'Central Kitchen' : (S.section === 'warehouse' ? 'Warehouse' : 'this location')); };

// ── Toast ────────────────────────────────────────────────────────────────
let toastTimer;
function toast(msg, bad) {
  clearTimeout(toastTimer);
  let t = $('toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
  t.className = 'toast' + (bad ? ' bad' : ''); t.textContent = msg;
  toastTimer = setTimeout(() => t.remove(), 3200);
}

// ── Modal ────────────────────────────────────────────────────────────────
function modal(title, fields, onSubmit, submitLabel = 'Save') {
  const host = $('modalHost');
  const inputs = fields.map(f => {
    if (f.type === 'note') return `<p class="modal-note">${esc(f.label)}</p>`;   // read-only explanation, no input
    if (f.type === 'select') {
      return `<label>${esc(f.label)}</label><select data-k="${f.key}">${f.options.map(o => `<option value="${esc(o.value)}" ${o.value == f.value ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`;
    }
    if (f.type === 'combo') {   // a visible dropdown of options + an "Other…" custom entry
      const cur = f.value == null ? '' : String(f.value);
      const inList = (f.options || []).some(o => o === cur);
      const opts = (f.options || []).map(o => `<option value="${esc(o)}" ${o === cur ? 'selected' : ''}>${esc(o)}</option>`).join('');
      return `<label>${esc(f.label)}</label><select data-combo="${f.key}">${opts}<option value="__other__" ${(!inList && cur) ? 'selected' : ''}>✏️ Other…</option></select>`
        + `<input data-comboother="${f.key}" placeholder="Type a ${esc((f.label || '').toLowerCase())}" value="${esc(!inList ? cur : '')}" style="${(!inList && cur) ? '' : 'display:none'};margin-top:.35rem" />`;
    }
    if (f.type === 'datalist') {   // pick from a list OR type your own
      const dl = 'dl_' + f.key;
      return `<label>${esc(f.label)}</label><input data-k="${f.key}" list="${dl}" value="${esc(f.value == null ? '' : f.value)}" placeholder="${esc(f.placeholder || 'Type or pick…')}" autocomplete="off" /><datalist id="${dl}">${(f.options || []).map(o => `<option value="${esc(o)}"></option>`).join('')}</datalist>`;
    }
    return `<label>${esc(f.label)}</label><input data-k="${f.key}" type="${f.type || 'text'}" value="${esc(f.value == null ? '' : f.value)}" placeholder="${esc(f.placeholder || '')}" ${f.step ? `step="${f.step}"` : ''} />`;
  }).join('');
  host.innerHTML = `<div class="modal-bg"><div class="modal"><h3>${esc(title)}</h3><div class="err" id="mErr"></div>${inputs}<div class="actions"><button class="btn ghost" id="mCancel">Cancel</button><button class="btn" id="mOk">${esc(submitLabel)}</button></div></div></div>`;
  const close = () => host.innerHTML = '';
  $('mCancel').onclick = close;
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
  // Combo: reveal the "Other" text box only when Other is chosen.
  host.querySelectorAll('[data-combo]').forEach(sel => { sel.onchange = () => { const o = host.querySelector(`[data-comboother="${sel.dataset.combo}"]`); if (o) { const show = sel.value === '__other__'; o.style.display = show ? '' : 'none'; if (show) o.focus(); } }; });
  $('mOk').onclick = async () => {
    const vals = {};
    host.querySelectorAll('[data-k]').forEach(el => vals[el.dataset.k] = el.value);
    host.querySelectorAll('[data-combo]').forEach(sel => { const k = sel.dataset.combo; if (sel.value === '__other__') { const o = host.querySelector(`[data-comboother="${k}"]`); vals[k] = (o ? o.value : '').trim(); } else vals[k] = sel.value; });
    try { await onSubmit(vals); close(); } catch (e) { $('mErr').textContent = e.message; }
  };
}

// Short description shown as a hover popup on a job/task chip.
function chipTip(o, extra) {
  const lines = [o.code ? `${o.code} · ${o.name}` : o.name];
  if (extra) lines.push(extra);
  if (o.description) lines.push(o.description);
  const meta = [];
  if (o.complexity) meta.push(o.complexity);
  if (o.est_minutes) meta.push('~' + o.est_minutes + ' min');
  if (meta.length) lines.push(meta.join(' · '));
  return lines.join('\n');
}
// A single floating popup driven by [data-tip]. Positioned in JS so it never clips
// inside scrolling/overflow containers the way a pure-CSS tooltip would.
let _tipEl = null;
document.addEventListener('mouseover', (e) => {
  const t = e.target.closest ? e.target.closest('[data-tip]') : null;
  if (!t) return;
  if (!_tipEl) { _tipEl = document.createElement('div'); _tipEl.className = 'tip-pop'; document.body.appendChild(_tipEl); }
  _tipEl.textContent = t.getAttribute('data-tip') || '';
  _tipEl.style.display = 'block';
  const r = t.getBoundingClientRect();
  let left = r.left;
  if (left + _tipEl.offsetWidth > window.innerWidth - 8) left = window.innerWidth - _tipEl.offsetWidth - 8;
  let top = r.bottom + 6;
  if (top + _tipEl.offsetHeight > window.innerHeight - 8) top = r.top - _tipEl.offsetHeight - 6;
  _tipEl.style.left = Math.max(8, left) + 'px';
  _tipEl.style.top = Math.max(8, top) + 'px';
});
document.addEventListener('mouseout', (e) => {
  const t = e.target.closest ? e.target.closest('[data-tip]') : null;
  if (t && _tipEl) _tipEl.style.display = 'none';
});
document.addEventListener('scroll', () => { if (_tipEl) _tipEl.style.display = 'none'; }, true);

// ── Auth ────────────────────────────────────────────────────────────────
$('loginForm').onsubmit = async (e) => {
  e.preventDefault();
  $('loginErr').textContent = '';
  try {
    const phone = ($('phone').value || '').replace(/\D+/g, '');
    const d = await api('/auth/login', { method: 'POST', body: JSON.stringify({ phone, password: $('password').value }) });
    S.token = d.token; S.user = d.user;
    localStorage.setItem('phn_token', d.token);
    localStorage.setItem('phn_user', JSON.stringify(d.user));
    await boot();
  } catch (err) { $('loginErr').textContent = err.message; }
};
$('logout').onclick = () => { localStorage.clear(); location.reload(); };

async function boot() {
  const sb = $('sessionBanner'); if (sb) sb.hidden = true;   // clear the expiry notice once signed in
  $('login').classList.add('hidden');
  $('app').classList.remove('hidden');
  // Load the access-level registry so labels, nav and scope are role-aware.
  try { (await api('/auth/roles')).forEach(r => { ROLE_DEFS[r.key] = r; ROLE_CHIP[r.key] = roleChip(r.key); }); } catch { /* fall back to raw keys */ }
  // Refresh the live per-user access grants (resolved server-side) so an admin's change
  // to read-only / sees-all / extra-locations applies on the next page load — no need
  // to re-login. Role stays token-bound (a role change still needs a fresh sign-in).
  try { const me = await api('/auth/me'); if (me && me.id) { ['read_only', 'view_all_locations', 'extra_location_ids'].forEach(k => { if (k in me) S.user[k] = me[k]; }); localStorage.setItem('phn_user', JSON.stringify(S.user)); } } catch { /* keep cached grants */ }
  $('who').textContent = `${S.user.name} · ${roleLabel(S.user.role)}`;
  $('sbUser').innerHTML = `<div class="user-name">${esc(S.user.name)}</div><div class="user-role">${esc(roleLabel(S.user.role))}${S.user.read_only ? ' · <span class="badge gray" title="You can view everything your access allows, but not make changes">👁️ View-only</span>' : ''}${S.user.view_all_locations && roleScopeOf(S.user.role) !== 'all' ? ' · <span class="badge blue" title="You can see every location">🌐 All locations</span>' : ''}</div>`;
  S.locations = await api('/inventory/locations').catch(() => []);
  S.warehouses = await api('/inventory/locations?type=warehouse').catch(() => []);   // storage hubs → the 🏬 Warehouse section
  // The signed-in user's own location type — lets a hub-based manager (located at the Central
  // Kitchen) get the 🏭 Central Kitchen section even without the org-wide 'central' capability,
  // so they can review orders and run scans for every store.
  const staffable = await api('/inventory/locations?type=staffable').catch(() => []);
  S.ckLocId = (staffable.find(l => l.type === 'central_kitchen') || {}).id || S.ckLocId || null;
  S.myLocType = S.user.location_id ? ((staffable.find(l => String(l.id) === String(S.user.location_id)) || {}).type || null) : null;
  // HR documents assigned to me (drives the 📄 My Documents section + its pending badge).
  // Non-blocking: don't hold up first paint for this — refresh the sidebar when it lands.
  S.myDocCount = 0; S.myDocPending = 0;
  api('/hrdocs/mine').then((md) => { S.myDocCount = (md.documents || []).length; S.myDocPending = md.pending || 0; renderSidebar(); }).catch(() => {});
  const picker = $('locPicker');
  const seesAll = roleScopeOf(S.user.role) === 'all';
  if (seesAll && S.locations.length) {
    picker.innerHTML = S.locations.map(l => `<option value="${l.id}">${esc(l.name)}</option>`).join('');
    S.loc = String(S.locations[0].id);
    picker.value = S.loc;
    picker.onchange = () => { S.loc = picker.value; render(); };
  } else {
    S.loc = String(S.user.location_id);
  }
  renderSidebar();
  $('hamburger').onclick = () => $('app').classList.toggle('sidebar-open');
  $('sidebarOverlay').onclick = () => $('app').classList.remove('sidebar-open');
  $('logout').onclick = () => { localStorage.clear(); location.reload(); };
  $('navAccount').onclick = () => { setActiveNav(null); $('app').classList.remove('sidebar-open'); openAccount(); };

  // A tapped push notification deep-links here (?n=msg&t=<thread> / ?n=chat&g=<group>).
  // When present, start ON Messages so no other section's async render competes.
  const q = new URLSearchParams(location.search);
  const dl = q.get('n');
  const allowed = allowedSections();
  let start = allowed.some(s => s[0] === S.section) ? S.section : allowed[0][0];
  if (dl && allowed.some(s => s[0] === 'messages')) start = 'messages';
  if (dl && start === 'messages') {   // preset the target so showSection's render lands on it
    const t = q.get('t'), g = q.get('g');
    if (g) { S.msgTab = 'chat'; S.chatGroup = String(g); }
    else if (t) { S.msgTab = 'inbox'; S.msgThread = String(t); }
  }
  showSection(start);
  // showSection clears S.msgThread; re-apply and open the exact conversation.
  if (dl && start === 'messages') {
    const t = q.get('t'), g = q.get('g');
    if (g) { S.msgTab = 'chat'; S.chatGroup = String(g); renderMsgTabs(); renderMessages(); }
    else if (t) { S.msgTab = 'inbox'; S.msgThread = String(t); renderMsgTabs(); renderMessages(); }
  }
  if (dl) { try { history.replaceState(null, '', location.pathname); } catch { /* no-op */ } }
  refreshUnread();
  refreshChatUnread();    // seed the chat badge so the sidebar count includes chat from load
  setupMessageStream();   // live badge/inbox the moment a message arrives
  checkDocGate();         // surface any must-sign-first HR documents before the staffer can continue
  // Keep this device's push subscription fresh when notifications are already on.
  if (pushSupported() && Notification.permission === 'granted') subscribePush().catch(() => { /* offline */ });
}

// ── Access-level registry (loaded from the API at boot; mirrors lib/auth.js) ──
let ROLE_DEFS = {};
// Org administrators — the top-tier access levels with the 'org' capability.
// HR mirrors Owner/Admin today. (When archive/delete/activity-log/audit become
// Owner/Admin-only, drop 'hr' from that specific check, not from here.)
// Org-level administrators (all-location executives with the 'org' capability) — they see the
// org-admin UI incl. the Locations Edit / Hide / Add controls. Mirrors the backend's ROLES.ADMIN
// (roles with the 'org' cap): Owner, CEO, President, Admin, HR.
const ORG_ADMIN = ['owner', 'advanced_admin', 'ceo', 'president', 'admin', 'hr'];
const roleDef = (r) => ROLE_DEFS[r] || { label: r, scope: 'self', caps: [] };
const roleLabel = (r) => roleDef(r).label;
const roleScopeOf = (r) => roleDef(r).scope;
// Does role `r` have capability `cap`? 'any' = everyone; 'scheduled' = gets a shift roster
// (any non-all-location role); 'floor' = scheduled AND not management (no 'manage' cap) — the
// actual floor-service staff who wait tables & answer table alerts, so My Tables / Alerts are
// hidden from managers and leadership.
const roleHasCap = (r, cap) => cap === 'any' ? true
  : cap === 'scheduled' ? roleScopeOf(r) !== 'all'
  : cap === 'floor' ? (roleScopeOf(r) !== 'all' && !roleDef(r).caps.includes('manage'))
  : roleDef(r).caps.includes(cap);
const myCap = (cap) => roleHasCap(S.user.role, cap);
// Can the signed-in user manage (view + schedule) a given location? Needs the manage
// capability AND access to that location — every store (all-scope or the see-all
// grant), their home store, or a specific extra store an admin granted them
// (S.user.extra_location_ids, from login / auth-me).
const canManageLocation = (locId) => myCap('manage') && (
  roleScopeOf(S.user.role) === 'all' || !!S.user.view_all_locations
  || String(S.user.location_id) === String(locId)
  || ((S.user.extra_location_ids || []).map(String).includes(String(locId)))
);
const SCOPE_LABEL = { all: 'All locations', location: 'Their location', self: 'Self only' };
const CAP_LABEL = {
  org: 'Account & access-level admin', manage: 'Staff, schedules, menu & locations',
  ops: 'Inventory operations', reports: 'Reports & analytics',
  central: 'Central Kitchen hub', delivery: 'Delivery manifests / fulfillment',
  exec: '🔒 Advanced (financials, integrations & secret pages)',
  salesview: '💹 Sales Analytics (group revenue dashboards)',
};
const roleChip = (r) => { const c = roleDef(r).caps; return c.includes('org') ? 'gold' : c.includes('manage') ? 'blue' : c.includes('reports') ? 'low' : (c.includes('ops') || c.includes('central') || c.includes('delivery')) ? 'ok' : 'gray'; };

// ── Left-menu sections (gated by capability, not a fixed role list) ──────────
const SECTIONS = [
  ['overview', '📊', 'Overview', 'any'],
  ['service', '🛎️', 'Service', 'manage'],
  ['locations', '📍', 'Locations', 'manage'],
  ['staff', '👥', 'Staff', 'manage'],
  ['myschedule', '🗓️', 'My Schedule', 'scheduled'],
  ['mytasks', '✅', 'My Tasks', 'scheduled'],
  ['mytables', '🍽️', 'My Tables', 'floor'],
  ['alerts', '🔔', 'Alerts', 'floor'],
  ['myhours', '⏱️', 'My Hours', 'scheduled'],
  ['mydocs', '📄', 'My Documents', 'scheduled'],
  ['scan', '📠', 'Scan', 'scheduled'],
  ['inventory', '📦', 'Inventory', 'ops'],
  ['central', '🏭', 'Central Kitchen', 'central'],
  ['warehouse', '🏬', 'Warehouse', 'ops'],
  ['distribution', '🚛', 'Distribution', 'central'],
  ['deliveries', '🚚', 'Deliveries', 'delivery'],
  ['reports', '📈', 'Reports', 'reports'],
  ['salesanalytics', '💹', 'Sales Analytics', 'salesview'],
  ['toastorders', '🧾', 'Orders', 'manage'],
  ['serviceflow', '⏱️', 'Service Flow', 'manage'],
  ['documents', '📝', 'Documents', 'manage'],
  ['applicants', '🗂️', 'Applicants', 'manage'],
  ['careers', '📣', 'Careers', 'manage'],
  // 🔒 Advanced-Admin-only ("secret") sections — gated by the exec cap, so only the
  // Owner and Advanced Admins see them. Integrations moved here from 'org' (2026-11-24).
  ['financials', '💰', 'Financials', 'exec'],
  ['integrations', '🔌', 'Integrations', 'exec'],
  ['messages', '💬', 'Messages', 'any'],
];
// The hub sections (🏭 Central Kitchen, 🏬 Warehouse) show for hub leadership — anyone with the
// org-wide 'central' (hub-oversight) cap, e.g. Owner / Admin / HR / CEO / President / GM — OR a
// manager/ops user based AT that hub, so each hub's own manager can review & fulfil orders and run
// scans for every store while a store manager (not hub-based) sees neither. Warehouse additionally
// needs at least one storage warehouse to exist (loaded at boot).
const canSeeSection = (key, cap) => key === 'central'
  ? (myCap('central') || (S.myLocType === 'central_kitchen' && myCap('ops')))
  : key === 'warehouse'
    ? (myCap('central') || (S.myLocType === 'warehouse' && myCap('ops')))
    // Distribution (ship store orders) is for EVERY hub-based staffer — not just ops/managers — so a
    // Central Kitchen or Warehouse worker sees it after login and can pick an order to ship. Plus hub leadership.
    : key === 'distribution'
      ? (myCap('central') || S.myLocType === 'central_kitchen' || S.myLocType === 'warehouse')
      // My Documents shows for any scheduled staffer, and for anyone (incl. all-location
      // leaders) who actually has a document assigned to them to review/sign.
      : key === 'mydocs'
        ? (myCap('scheduled') || S.myDocCount > 0)
        : myCap(cap);
const allowedSections = () => SECTIONS.filter(s => canSeeSection(s[0], s[3]) && (s[0] !== 'warehouse' || (S.warehouses && S.warehouses.length)));

function renderSidebar() {
  $('sidebarNav').innerHTML = allowedSections().map(([k, icon, label]) =>
    `<button class="nav-item ${S.section === k ? 'active' : ''}" data-section="${k}"><span class="nav-icon">${icon}</span>${esc(label)}${k === 'messages' && navUnread() ? `<span class="nav-badge">${navUnread()}</span>` : ''}${k === 'alerts' && S.alertCount ? `<span class="nav-badge">${S.alertCount}</span>` : ''}${k === 'mydocs' && S.myDocPending ? `<span class="nav-badge">${S.myDocPending}</span>` : ''}</button>`
  ).join('');
  $('sidebarNav').querySelectorAll('button').forEach(b => b.onclick = () => showSection(b.dataset.section));
}
// Total unread across direct messages + team chat — the Messages sidebar badge shows both.
const navUnread = () => (S.unread || 0) + (S.chatUnread || 0);
async function refreshUnread() {
  try { S.unread = (await api('/messages/unread-count')).count; } catch { S.unread = 0; }
  renderSidebar();
}
// Chat unread drives the 💬 Chat tab badge and folds into the Messages sidebar badge.
async function refreshChatUnread() {
  try { S.chatUnread = (await api('/chat/unread-count')).count || 0; } catch { S.chatUnread = 0; }
  renderSidebar();
  if (S.section === 'messages') renderMsgTabs();
}

// ── Web Push: real OS notifications (work when the console is closed / on silent) ──
const pushSupported = () => ('serviceWorker' in navigator) && ('PushManager' in window) && ('Notification' in window);
const pushPermission = () => (('Notification' in window) ? Notification.permission : 'unsupported');
function urlB64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
async function subscribePush() {
  if (!pushSupported() || Notification.permission !== 'granted') return false;
  let cfg; try { cfg = await api('/push/key'); } catch { return false; }
  if (!cfg || !cfg.enabled || !cfg.key) return false;
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8Array(cfg.key) });
  try { await api('/push/subscribe', { method: 'POST', body: JSON.stringify({ subscription: sub.toJSON() }) }); }
  catch { return false; }
  try { localStorage.setItem('phn_push_on', '1'); } catch { /* private mode */ }
  return true;
}
async function enablePush() {
  if (!pushSupported()) { toast('This device doesn’t support push. On iPhone, add the app to your Home Screen first, then try again.', true); return; }
  let perm = Notification.permission;
  if (perm === 'default') { try { perm = await Notification.requestPermission(); } catch { perm = 'denied'; } }
  if (perm !== 'granted') { toast('Notifications are blocked — turn them on for this app in your device settings.', true); if (S.section === 'account') openAccount(); return; }
  const ok = await subscribePush();
  toast(ok ? '🔔 Notifications enabled on this device' : 'Couldn’t enable push right now.', !ok);
  if (S.section === 'account') openAccount();
}
async function disablePush() {
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) { try { await api('/push/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint: sub.endpoint }) }); } catch { /* offline */ } await sub.unsubscribe(); }
  } catch { /* nothing to remove */ }
  try { localStorage.setItem('phn_push_on', '0'); } catch { /* private mode */ }
  toast('Notifications turned off on this device');
  if (S.section === 'account') openAccount();
}
// Shareable step-by-step setup guide (iPhone & Android, EN/ES/VI).
const SETUP_GUIDE_URL = '/setup';
// The enable/disable control shown in Account Settings, per this device's state.
function pushSettingsHtml() {
  const link = `<div style="margin-top:.9rem"><a href="${SETUP_GUIDE_URL}" target="_blank" rel="noopener" class="setup-link">📖 How to set this up (iPhone &amp; Android)</a></div>`;
  let body;
  if (!pushSupported()) {
    body = `<p class="muted" style="font-size:.9rem">Not available in this browser. On <b>iPhone/iPad</b>, tap <b>Share → Add to Home Screen</b>, open the app from your Home Screen, then turn this on.</p>`;
  } else {
    const perm = pushPermission();
    const on = (() => { try { return localStorage.getItem('phn_push_on') !== '0'; } catch { return true; } })();
    if (perm === 'denied') body = `<p class="muted" style="font-size:.9rem">Notifications are <b>blocked</b> for this app. Turn them on in your device or browser settings, then reopen the app.</p>`;
    else if (perm === 'granted' && on) body = `<div style="color:var(--ok,#15803d);font-weight:600;margin-bottom:.5rem">🔔 On for this device.</div><button class="btn ghost" id="pushDisable">Turn off</button>`;
    else body = `<button class="btn" id="pushEnable">🔔 Enable notifications</button>`;
  }
  return body + link;
}

// App-wide live push for messages: the badge (and an open inbox) update the
// moment someone sends to me, instead of waiting for the next poll.
// ── Presence (who's online) ───────────────────────────────────────────────
// A live set of user ids with an open app connection. Seeded from /presence and
// kept current by 'presence' events on the message stream. "Online" = the person
// has the app open (an active stream) — not location or activity tracking.
const PRESENCE = new Set();
async function seedPresence() {
  try { const r = await api('/messages/presence'); PRESENCE.clear(); (r.online || []).forEach(id => PRESENCE.add(Number(id))); repaintPresence(); } catch { /* best-effort */ }
}
function applyPresenceChanges(changes) {
  (changes || []).forEach(c => { if (c.online) PRESENCE.add(Number(c.user_id)); else PRESENCE.delete(Number(c.user_id)); });
  repaintPresence();
}
const isUserOnline = (id) => PRESENCE.has(Number(id));
// A small dot to drop next to a person's name. data-presence lets live flips repaint
// it in place without re-rendering the whole list.
const presenceDot = (id) => `<span class="pres-dot ${isUserOnline(id) ? 'on' : 'off'}" data-presence="${id}" title="${isUserOnline(id) ? 'Online' : 'Offline'}"></span>`;
function repaintPresence() {
  document.querySelectorAll('[data-presence]').forEach(el => {
    const on = isUserOnline(el.dataset.presence);
    el.classList.toggle('on', on); el.classList.toggle('off', !on);
    el.title = on ? 'Online' : 'Offline';
  });
  if (typeof refreshPresenceRoster === 'function') refreshPresenceRoster();
}

// ── In-app calling (voice / video) via LiveKit ──────────────────────────────
// A 1:1 DM call or a group huddle. The server mints a short-lived room token; media
// flows browser ↔ LiveKit Cloud. The SDK is lazy-loaded (vendored) on first use.
const CALL = { cfg: null, room: null, active: false, connected: false, incoming: null, micOn: true, camOn: false, roomName: null, label: '' };
async function callEnabled() {
  if (!CALL.cfg) { try { CALL.cfg = await api('/call/config'); } catch { CALL.cfg = { enabled: false }; } }
  return !!CALL.cfg.enabled;
}
let _lkLoad = null;
function loadLivekit() {
  if (window.LivekitClient) return Promise.resolve(window.LivekitClient);
  if (_lkLoad) return _lkLoad;
  _lkLoad = new Promise((resolve, reject) => {
    const s = document.createElement('script'); s.src = '/vendor/livekit-client.umd.min.js';
    s.onload = () => window.LivekitClient ? resolve(window.LivekitClient) : reject(new Error('load'));
    s.onerror = () => reject(new Error('load'));
    document.head.appendChild(s);
  });
  return _lkLoad;
}
// Start a call. opts = {kind:'dm', to, label} | {kind:'group', group, label}; video bool.
async function startCall(opts, video) {
  if (!(await callEnabled())) { toast('In-app calling isn’t set up yet.', true); return; }
  if (CALL.active) { toast('You’re already in a call.'); return; }
  unlockAudio();   // this click lets the ringback (and later audio) play
  let r; try { r = await api('/call/token', { method: 'POST', body: JSON.stringify({ kind: opts.kind, to: opts.to, group: opts.group, ring: true, video: !!video }) }); }
  catch (e) { toast(e.message, true); return; }
  await joinRoom({ url: r.url, token: r.token, room: r.room, video: !!video, label: opts.label || r.name, outgoing: true });
}
async function answerCall(ring) {
  stopRingtone();
  const body = { kind: ring.kind, ring: false, video: !!ring.video };
  if (ring.kind === 'dm') body.to = ring.from_id; else body.group = ring.group;
  let r; try { r = await api('/call/token', { method: 'POST', body: JSON.stringify(body) }); }
  catch (e) { toast(e.message, true); clearIncoming(); return; }
  clearIncoming();
  await joinRoom({ url: r.url, token: r.token, room: r.room, video: !!ring.video, label: ring.label || ring.from_name });
}
async function joinRoom({ url, token, room, video, label, outgoing }) {
  let LK; try { LK = await loadLivekit(); } catch { toast('Could not load the call engine.', true); return; }
  const rm = new LK.Room({ adaptiveStream: true, dynacast: true });
  CALL.room = rm; CALL.active = true; CALL.connected = false; CALL.hadPeer = false; CALL.roomName = room; CALL.label = label || 'Call'; CALL.micOn = true; CALL.camOn = !!video;
  renderCallUI();
  if (outgoing) startRing('back');   // ringback while we wait for them to answer
  rm.on(LK.RoomEvent.TrackSubscribed, (track, pub, p) => { CALL.hadPeer = true; stopRing(); attachRemote(track, p); });
  rm.on(LK.RoomEvent.TrackUnsubscribed, (track) => track.detach().forEach(el => el.remove()));
  rm.on(LK.RoomEvent.LocalTrackPublished, (pub) => { if (pub.kind === 'video' && pub.track) attachLocalVideo(pub.track); });
  rm.on(LK.RoomEvent.ParticipantConnected, () => { CALL.hadPeer = true; stopRing(); updateCallStatus(); });
  rm.on(LK.RoomEvent.ParticipantDisconnected, (p) => { removeTile('p_' + p.identity); updateCallStatus(); });
  rm.on(LK.RoomEvent.Disconnected, () => endCall(false));
  try {
    await rm.connect(url, token);
    CALL.connected = true;
    ensureTile('local', 'You');
    await rm.localParticipant.setMicrophoneEnabled(true);
    if (video) await rm.localParticipant.setCameraEnabled(true);
    updateCallStatus();
  } catch { toast('Could not connect the call.', true); endCall(true); }
}
function attachRemote(track, p) {
  const tile = ensureTile('p_' + p.identity, p.name || 'Caller');
  const el = track.attach();
  if (track.kind === 'video') { el.classList.add('call-video'); const m = tile.querySelector('.call-media'); m.innerHTML = ''; m.appendChild(el); tile.classList.add('has-video'); }
  else { el.style.display = 'none'; tile.appendChild(el); }   // audio autoplays
  updateCallStatus();
}
function attachLocalVideo(track) {
  const tile = ensureTile('local', 'You'); const el = track.attach(); el.muted = true; el.classList.add('call-video');
  const m = tile.querySelector('.call-media'); m.innerHTML = ''; m.appendChild(el); tile.classList.add('has-video');
}
function ensureTile(id, name) {
  let t = document.getElementById('tile_' + id);
  if (!t) {
    t = document.createElement('div'); t.className = 'call-tile'; t.id = 'tile_' + id;
    t.innerHTML = `<div class="call-media"><div class="call-avatar">${esc((name || '?').slice(0, 1).toUpperCase())}</div></div><div class="call-name">${esc(name || '')}</div>`;
    const tiles = document.getElementById('callTiles'); if (tiles) tiles.appendChild(t);
  }
  return t;
}
function removeTile(id) { const t = document.getElementById('tile_' + id); if (t) t.remove(); }
function updateCallStatus() {
  const s = document.getElementById('callStatus'); if (!s) return;
  const others = document.querySelectorAll('#callTiles .call-tile').length - 1;
  s.textContent = !CALL.connected ? 'Connecting…' : (others < 1 ? 'Ringing…' : (others === 1 ? 'Connected' : `${others} on the call`));
}
function renderCallUI() {
  let o = document.getElementById('callOverlay');
  if (!o) { o = document.createElement('div'); o.id = 'callOverlay'; document.body.appendChild(o); }
  o.className = 'call-overlay';
  o.innerHTML = `
    <div class="call-box">
      <div class="call-head"><span class="call-title">📞 ${esc(CALL.label)}</span><span class="call-status" id="callStatus">Connecting…</span></div>
      <div class="call-tiles" id="callTiles"></div>
      <div class="call-controls">
        <button class="call-btn" id="callMute">🎙️ Mute</button>
        <button class="call-btn" id="callCam">${CALL.camOn ? '📹 Camera off' : '📹 Camera on'}</button>
        <button class="call-btn danger" id="callLeave">📞 Leave</button>
      </div>
    </div>`;
  document.getElementById('callMute').onclick = toggleMic;
  document.getElementById('callCam').onclick = toggleCam;
  document.getElementById('callLeave').onclick = () => endCall(true);
}
async function toggleMic() {
  if (!CALL.room) return; CALL.micOn = !CALL.micOn;
  try { await CALL.room.localParticipant.setMicrophoneEnabled(CALL.micOn); } catch { /* */ }
  const b = document.getElementById('callMute'); if (b) { b.textContent = CALL.micOn ? '🎙️ Mute' : '🔇 Unmute'; b.classList.toggle('on', !CALL.micOn); }
}
async function toggleCam() {
  if (!CALL.room) return; CALL.camOn = !CALL.camOn;
  try { await CALL.room.localParticipant.setCameraEnabled(CALL.camOn); } catch { /* */ }
  const b = document.getElementById('callCam'); if (b) b.textContent = CALL.camOn ? '📹 Camera off' : '📹 Camera on';
  if (!CALL.camOn) { const t = document.getElementById('tile_local'); if (t) { t.classList.remove('has-video'); t.querySelector('.call-media').innerHTML = `<div class="call-avatar">You</div>`; } }
}
function endCall(signal) {
  const room = CALL.roomName, hadPeer = CALL.hadPeer;
  stopRing();
  try { if (CALL.room) CALL.room.disconnect(); } catch { /* */ }
  if (signal && room) { try { api('/call/signal', { method: 'POST', body: JSON.stringify({ room, type: hadPeer ? 'end' : 'cancel' }) }); } catch { /* */ } }
  const o = document.getElementById('callOverlay'); if (o) o.remove();
  CALL.room = null; CALL.active = false; CALL.connected = false; CALL.hadPeer = false; CALL.roomName = null;
  if (typeof refreshMissedCalls === 'function') refreshMissedCalls();
}
// Incoming call banner (+ ringtone).
function showIncomingCall(ring) {
  if (CALL.active) { try { api('/call/signal', { method: 'POST', body: JSON.stringify({ room: ring.room, type: 'decline' }) }); } catch { /* */ } return; }  // busy
  CALL.incoming = ring;
  let b = document.getElementById('callIncoming');
  if (!b) { b = document.createElement('div'); b.id = 'callIncoming'; document.body.appendChild(b); }
  b.className = 'call-incoming';
  b.innerHTML = `<div class="ci-box">
      <div class="ci-who">📞 <strong>${esc(ring.from_name)}</strong><div class="ci-sub">${ring.kind === 'group' ? 'Huddle · ' + esc(ring.label || '') : (ring.video ? 'Video call' : 'Voice call')}</div></div>
      <div class="ci-actions"><button class="call-btn danger" id="ciDecline">Decline</button><button class="call-btn ok" id="ciAnswer">Answer</button></div>
    </div>`;
  document.getElementById('ciAnswer').onclick = () => answerCall(ring);
  document.getElementById('ciDecline').onclick = () => { try { api('/call/signal', { method: 'POST', body: JSON.stringify({ room: ring.room, type: 'decline' }) }); } catch { /* */ } clearIncoming(); };
  startRingtone();
}
function clearIncoming() { stopRingtone(); CALL.incoming = null; const b = document.getElementById('callIncoming'); if (b) b.remove(); }
function onCallSignal(d) {
  if (CALL.incoming && CALL.incoming.room === d.room) { clearIncoming(); toast(`Missed call from ${d.from_name || 'a teammate'}`); refreshMissedCalls(); return; }
  if (CALL.active && CALL.roomName === d.room) {
    if (d.type === 'call_decline') toast(`${d.from_name || 'They'} declined`);
    if (/^dm-/.test(d.room)) endCall(false);   // DM: the other side left → call over
  }
  refreshMissedCalls();
}
// ── Native app bridge (Capacitor shell) ─────────────────────────────────────
// The native shell wraps this app in a WebView that can't receive Web Push, so it
// registers an FCM token and relays it here with the logged-in session, plus forwards
// notification taps so a backgrounded call can be answered. We check the message shape
// AND that it came from the native WebView's own origin. Harmless in a normal browser:
// nothing posts these there.
const NATIVE_ORIGINS = ['https://localhost', 'capacitor://localhost', 'ionic://localhost'];
window.addEventListener('message', (e) => {
  const d = e && e.data;
  if (!d || d.source !== 'phn-native' || NATIVE_ORIGINS.indexOf(e.origin) === -1) return;
  if (d.kind === 'push-token' && d.token) {
    api('/push/native/register', { method: 'POST', body: JSON.stringify({ token: d.token, platform: d.platform || '' }) }).catch(() => {});
  } else if (d.kind === 'incoming-call' && d.ring && d.ring.room) {
    try { showIncomingCall(d.ring); } catch { /* ignore */ }
  }
});
// ── Call tones (ringtone for the receiver, ringback for the caller) ──────────
// Browsers block audio that isn't started by a user gesture, so we keep ONE shared
// AudioContext and unlock it on the first tap/keypress. Then an incoming ring — which
// fires from a stream event, not a click — can actually play. (On iOS the hardware
// silent switch still mutes WebAudio; the OS push notification covers that case.)
let _ac = null;
function getAC() {
  try { if (!_ac) _ac = new (window.AudioContext || window.webkitAudioContext)(); } catch { return null; }
  if (_ac && _ac.state === 'suspended') _ac.resume().catch(() => {});
  return _ac;
}
function unlockAudio() {
  const c = getAC(); if (!c) return;
  c.resume().catch(() => {});
  try { const o = c.createOscillator(), g = c.createGain(); g.gain.value = 0.00001; o.connect(g); g.connect(c.destination); o.start(); o.stop(c.currentTime + 0.02); } catch { /* */ }
}
document.addEventListener('pointerdown', unlockAudio, { passive: true });
document.addEventListener('keydown', unlockAudio);
let _ringTimer = null, _ringMode = null;
// mode 'in' = incoming ring-ring (receiver); 'back' = outgoing ringback (caller).
function startRing(mode) {
  if (_ringMode === mode) return;
  stopRing(); _ringMode = mode;
  const tone = (freq, at, dur) => { const c = getAC(); if (!c) return; try { const o = c.createOscillator(), g = c.createGain(); o.type = 'sine'; o.frequency.value = freq; g.gain.value = 0.0001; o.connect(g); g.connect(c.destination); const s = c.currentTime + at; g.gain.exponentialRampToValueAtTime(0.22, s + 0.04); g.gain.exponentialRampToValueAtTime(0.0001, s + dur); o.start(s); o.stop(s + dur + 0.03); } catch { /* */ } };
  const cycle = () => { if (mode === 'in') { tone(660, 0, 0.4); tone(660, 0.55, 0.4); } else { tone(440, 0, 1.0); } };
  getAC(); cycle();
  _ringTimer = setInterval(cycle, mode === 'in' ? 2000 : 3200);
}
function stopRing() { if (_ringTimer) { clearInterval(_ringTimer); _ringTimer = null; } _ringMode = null; }
function startRingtone() { startRing('in'); }   // used by the incoming-call banner
function stopRingtone() { stopRing(); }
// Unseen missed-call count → the 📞 Calls tab badge.
async function refreshMissedCalls() {
  try { S.missedCalls = (await api('/call/missed-count')).count || 0; } catch { S.missedCalls = 0; }
  if (S.section === 'messages') renderMsgTabs();
}
function callDur(a, b) {
  try { const s = Math.max(0, Math.round((new Date(b.replace(' ', 'T') + 'Z') - new Date(a.replace(' ', 'T') + 'Z')) / 1000)); const m = Math.floor(s / 60); return m ? `${m}m ${s % 60}s` : `${s}s`; } catch { return ''; }
}
// Call history (📞 Calls tab) — missed calls highlighted; 📞 to call back a DM.
async function renderCalls() {
  const v = $('view');
  v.innerHTML = '<div class="empty">Loading…</div>';
  try { await api('/call/seen', { method: 'POST', body: '{}' }); } catch { /* */ }
  S.missedCalls = 0; renderMsgTabs();
  let d; try { d = await api('/call/history'); } catch (e) { v.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  const me = d.me, calls = d.calls || [];
  const row = (c) => {
    const incoming = c.to_id === me || (c.kind === 'group' && c.from_id !== me);
    const missed = c.status === 'missed' && c.to_id === me;
    const icon = c.kind === 'group' ? '🎧' : missed ? '⤬' : incoming ? '↙' : '↗';
    const who = c.kind === 'group' ? esc(c.group_name || 'Huddle') : esc(incoming ? c.from_name : c.to_name);
    const st = c.status === 'missed' ? (missed ? 'Missed' : 'No answer') : c.status === 'declined' ? 'Declined' : c.status === 'answered' ? 'Answered' : c.status === 'ended' ? 'Ended' : 'Ringing';
    const dur = (c.answered_at && c.ended_at) ? ' · ' + callDur(c.answered_at, c.ended_at) : '';
    const otherId = incoming ? c.from_id : c.to_id;
    return `<div class="call-row ${missed ? 'missed' : ''}">
        <span class="call-dir">${icon}</span>
        <span class="call-who"><strong>${who}</strong><span class="call-sub">${c.video ? '📹 ' : ''}${st}${dur} · ${msgTime(c.started_at)}</span></span>
        ${c.kind === 'dm' ? `<button class="call-ring-btn" data-cb="${otherId}" data-name="${who}" title="Call back">📞</button>` : ''}
      </div>`;
  };
  v.innerHTML = `<h2 class="page">📞 Calls <span style="font-weight:400;color:var(--muted);font-size:.9rem">— recent & missed</span></h2>${calls.length ? calls.map(row).join('') : '<div class="empty">No calls yet. Start one from a teammate’s 📞.</div>'}`;
  v.querySelectorAll('[data-cb]').forEach(b => b.onclick = () => startCall({ kind: 'dm', to: +b.dataset.cb, label: b.dataset.name }, false));
}

let MSG_ES = null;
function setupMessageStream() {
  if (MSG_ES || typeof EventSource === 'undefined') return;
  const token = localStorage.getItem('phn_token');
  if (!token) return;
  MSG_ES = new EventSource(`/api/messages/stream?token=${encodeURIComponent(token)}`);
  MSG_ES.onopen = () => { seedPresence(); refreshMissedCalls(); };   // (re)seed on connect + reconnect
  MSG_ES.onmessage = (e) => {
    let d = null; try { d = JSON.parse(e.data); } catch { /* heartbeat */ }
    if (d && d.type === 'presence') { applyPresenceChanges(d.changes); return; }
    if (d && d.type === 'call_ring') { showIncomingCall(d); return; }                // someone is calling me
    if (d && (d.type === 'call_decline' || d.type === 'call_cancel' || d.type === 'call_end')) { onCallSignal(d); return; }
    if (d && d.type === 'alert') { showAlertPopup(d.alert); return; }               // urgent floor ping → pop up
    if (d && d.type === 'alert_ack') { toast(`✓ ${d.user_name || 'Someone'} ${d.completed ? 'marked it done' : 'is on it'}`); if (S.section === 'messages' && S.msgTab === 'alerts') renderMessages(); return; }
    if (d && d.type === 'chat') {                                                    // new chat-group message
      if (S.section === 'messages' && S.msgTab === 'chat' && S.chatGroup && String(S.chatGroup) === String(d.group_id)) renderChatGroup(true);
      else if (S.section === 'messages' && S.msgTab === 'chat' && !S.chatGroup) renderChatList();
      else refreshChatUnread();   // any other view: keep the sidebar badge live
      return;
    }
    if (d && d.type === 'reaction') {                                                // someone reacted to my message/chat
      toast(`${d.emoji} ${d.by_name || 'Someone'} reacted to a ${d.kind === 'chat' ? 'chat message' : 'message'}`);
      const open = d.kind === 'chat'
        ? (S.section === 'messages' && S.msgTab === 'chat' && S.chatGroup && String(S.chatGroup) === String(d.group_id))
        : (S.section === 'messages' && S.msgThread && String(S.msgThread) === String(d.thread_id));
      if (open) { if (d.kind === 'chat') renderChatGroup(true); else renderThread(); }
      if (d.kind === 'chat') refreshChatUnread(); else refreshUnread();   // bump the Messages/Chat badge
      return;
    }
    refreshUnread();
    if (S.section === 'messages' && !S.msgThread && S.msgTab === 'inbox') renderMessages();
  };
  MSG_ES.onerror = () => { /* EventSource auto-reconnects */ };
}
function setActiveNav(section) {
  $('sidebarNav').querySelectorAll('button').forEach(b => b.classList.toggle('active', b.dataset.section === section));
}

function showSection(section) {
  S.section = section;
  S.msgThread = null; S.msgArchived = false;   // leave any open conversation when switching sections
  S.hubOrderNo = null;                          // leave any open hub-order detail
  setActiveNav(section);
  $('app').classList.remove('sidebar-open');
  const meta = SECTIONS.find(s => s[0] === section);
  $('pageTitle').textContent = meta ? meta[2] : 'Account Settings';
  const isInv = section === 'inventory';
  const isStaff = section === 'staff';
  const isReports = section === 'reports';
  const isMessages = section === 'messages';
  const isCentral = section === 'central';
  const isWarehouse = section === 'warehouse';
  $('tabs').classList.toggle('hidden', !(isInv || isStaff || isReports || isMessages || isCentral || isWarehouse));
  $('locPicker').classList.toggle('hidden', !(isInv && roleScopeOf(S.user.role) === 'all'));
  syncTopbarHeight();   // keep the sticky tab bar aligned under the topbar
  $('view').innerHTML = '<div class="empty">Loading…</div>';
  if (SVC.timer && section !== 'service') { clearInterval(SVC.timer); SVC.timer = null; }
  if (SVC.es && section !== 'service') { SVC.es.close(); SVC.es = null; SVC.esLoc = undefined; SVC.live = ''; }
  if (section === 'service') { renderService(); return; }
  if (isInv) { renderTabs(); render(); return; }
  if (isStaff) { renderStaffTabs(); renderStaffModule(); return; }
  if (isReports) { renderReportTabs(); renderReportModule(); return; }
  if (isMessages) { renderMsgTabs(); renderMessages(); refreshReqPending().then(renderMsgTabs); refreshMissedCalls(); return; }
  if (isCentral) { renderCkTabs(); renderCentral(); return; }
  if (isWarehouse) { renderWhTabs(); renderWarehouse(); return; }
  if (section === 'locations') { S.locView = 'list'; S.locDetailId = null; renderLocationsSection(); return; }
  // My Hours opens fresh each visit: start at today and let the view auto-pick (Daily, widening
  // to Weekly / Bi-weekly only if older days still need the staffer's sign-off).
  if (section === 'myhours') { S._hoursAuto = true; S.hoursAnchor = null; S.hoursKind = 'daily'; renderMyHoursMgmt(); return; }
  if (section === 'documents') { S.docView = 'list'; S.docDetailId = null; invalidateDocCache(); renderDocsAuthor(); return; }
  if (section === 'applicants') { S.appView = 'list'; S.appDetailId = null; invalidateAppCache(); renderApplicants(); return; }
  if (section === 'careers') { renderCareers(); return; }
  if (section === 'mydocs') { renderMyDocs(); return; }
  const fn = { overview: renderOverview, myschedule: renderMySchedule, mytasks: renderMyTasks, mytables: renderMyTables, alerts: renderMyAlerts, myhours: renderMyHoursMgmt, scan: renderStaffScan, deliveries: renderDeliveries, distribution: renderDistribution, integrations: renderIntegrations, financials: renderFinancials, salesanalytics: renderToastAnalytics, toastorders: renderToastOrders, serviceflow: renderServiceFlow }[section];
  (fn || (() => renderPlaceholder(meta ? meta[2] : 'Section', '📄', '')))();
}

// ── Sales Analytics (reads the local Toast mirror; owner/admin/manager) ───────
function pacificTodayIso() { return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); }
function defaultAnFilters() {
  const to = pacificTodayIso(); const def = { from: addDaysIso(to, -90), to, gran: 'week', loc: '' };
  try { return Object.assign(def, JSON.parse(localStorage.getItem('phn_an_filters') || '{}')); } catch { return def; }
}
const moneyK = (n) => { n = Number(n) || 0; return n >= 1000 ? '$' + (n / 1000).toFixed(n >= 10000 ? 0 : 1) + 'k' : '$' + Math.round(n); };
const WD_SUN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// CSV export: build a matrix (array of rows) → download as a .csv (opens in Excel).
function toCsv(matrix) {
  const esc = (v) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  return '﻿' + matrix.map(r => r.map(esc).join(',')).join('\r\n');   // BOM so Excel reads UTF-8
}
function downloadCsv(filename, matrix) {
  const blob = new Blob([toCsv(matrix)], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = filename; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 0);
}
function exportAnalytics(which) {
  const d = S.anData || {};
  const F = S.anFilters, tag = `${F.from}_${F.to}${F.loc ? '_loc' + F.loc : ''}`;
  if (which === 'trend') {
    if (!d.trend) return toast('Run the Sales trend report first.', true);
    const m = [['Period start', 'Net sales', 'Total', 'Tips', 'Orders', 'Guests']];
    for (const r of d.trend.series) m.push([r.start, r.net, r.total, r.tips, r.orders, r.guests]);
    downloadCsv(`phn-sales-trend-${d.trend.granularity}-${tag}.csv`, m);
  } else if (which === 'locations') {
    if (!d.locations) return toast('Run the By location report first.', true);
    const m = [['Location', 'Net sales', 'Total', 'Tips', 'Orders', 'Avg check', 'Guests', 'Avg time to pay (min)']];
    for (const l of (d.locations || [])) m.push([shortLoc(l.name), l.net, l.total, l.tips, l.orders, l.avg_check, l.guests, l.avg_pay_min || 0]);
    downloadCsv(`phn-sales-by-location-${tag}.csv`, m);
  } else if (which === 'items') {
    if (!d.items) return toast('Run the Top items report first.', true);
    const m = [['Item', 'Quantity', 'Revenue', 'Checks']];
    for (const i of d.items.items) m.push([i.item_name, i.qty, i.revenue, i.checks]);
    downloadCsv(`phn-top-items-${tag}.csv`, m);
  } else if (which === 'patterns') {
    if (!d.patterns) return toast('Run the Day & time patterns report first.', true);
    const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const m = [['Day of week', 'Net sales', 'Days', 'Orders', 'Avg per day']];
    for (const r of d.patterns.dow) m.push([wd[r.dow], r.net, r.days, r.orders, r.avg]);
    m.push([], ['Hour (approx. PT)', 'Orders']);
    for (const h of d.patterns.hours) m.push([h.hour, h.orders]);
    downloadCsv(`phn-day-time-patterns-${tag}.csv`, m);
  }
}

// Reports run manually — nothing is pulled on open. Each report has its own Run
// button; changing a filter marks the loaded reports stale (does NOT auto-refetch).
const AN_IDLE = '<div class="empty">Click <strong>▶ Run</strong> to load this report.</div>';
const AN_STALE = '<div class="empty">Filters changed — click <strong>▶ Run</strong> to refresh.</div>';
function anVbars(rows, val, label, fmt) {
  const max = Math.max(1, ...rows.map(val));
  return `<div class="vbars">${rows.map(r => `<div class="vbar" title="${esc(label(r))}: ${fmt(val(r))}"><div class="vbar-fill" style="height:${Math.round(val(r) / max * 100)}%"></div><span class="vbar-lbl">${esc(label(r))}</span></div>`).join('')}</div>`;
}
function anQs() { const F = S.anFilters; return `from=${F.from}&to=${F.to}${F.loc ? '&location_id=' + F.loc : ''}`; }

async function renderToastAnalytics() {
  const F = S.anFilters || (S.anFilters = defaultAnFilters());
  const isAdmin = roleScopeOf(S.user.role) === 'all';
  const locOpts = isAdmin ? `<label class="sched-filter-role">Location <select id="anLoc"><option value="">All locations</option>${(S.locations || []).map(l => `<option value="${l.id}" ${String(F.loc) === String(l.id) ? 'selected' : ''}>${esc(shortLoc(l.name))}</option>`).join('')}</select></label>` : '';
  const runBtn = (r) => `<button class="btn sm" data-anrun="${r}">▶ Run</button>`;
  const csvBtn = (r) => `<button class="btn sm ghost" data-anexport="${r}" title="Download as CSV (opens in Excel)">⬇ CSV</button>`;
  $('view').innerHTML = `
    <h2 class="page">💹 Sales Analytics <span style="font-weight:400;color:var(--muted);font-size:.9rem">— from your stored Toast history (no live pull)</span></h2>
    <div class="sched-filters">
      <label class="sched-filter-role">From <input type="date" id="anFrom" value="${F.from}" max="${pacificTodayIso()}"></label>
      <label class="sched-filter-role">To <input type="date" id="anTo" value="${F.to}" max="${pacificTodayIso()}"></label>
      <label class="sched-filter-role">By <select id="anGran"><option value="day" ${F.gran === 'day' ? 'selected' : ''}>Day</option><option value="week" ${F.gran === 'week' ? 'selected' : ''}>Week</option><option value="month" ${F.gran === 'month' ? 'selected' : ''}>Month</option></select></label>
      ${locOpts}
      <button class="btn sm" id="anRunAll" title="Run every report below">▶ Run all reports</button>
      <span class="sched-filter-total" id="anRangeInfo"></span>
    </div>
    <div class="section"><div class="row-between"><h3>Summary</h3>${runBtn('summary')}</div><div id="anKpis" class="kpis">${AN_IDLE}</div><div id="anDining"></div></div>
    <div class="section"><div class="row-between"><h3>Sales trend</h3><div style="display:flex;gap:.4rem">${runBtn('trend')}${csvBtn('trend')}</div></div><div id="anTrend">${AN_IDLE}</div></div>
    ${isAdmin ? `<div class="section"><div class="row-between"><h3>By location</h3><div style="display:flex;gap:.4rem">${runBtn('locations')}${csvBtn('locations')}</div></div><div id="anLocs">${AN_IDLE}</div></div>` : ''}
    <div class="grid two" style="align-items:start">
      <div class="section"><div class="row-between"><h3>Top items</h3><div style="display:flex;gap:.4rem">${runBtn('items')}${csvBtn('items')}</div></div><div id="anItems">${AN_IDLE}</div></div>
      <div class="section"><div class="row-between"><h3>Day &amp; time patterns</h3><div style="display:flex;gap:.4rem">${runBtn('patterns')}${csvBtn('patterns')}</div></div><div id="anPatterns">${AN_IDLE}</div></div>
    </div>`;
  // Filter change: persist + reset any already-loaded report to a "stale" prompt.
  // We do NOT refetch automatically — the user runs each report when ready.
  const onFilter = () => {
    try { localStorage.setItem('phn_an_filters', JSON.stringify(F)); } catch { /* ignore */ }
    S.anData = {};
    ['anKpis', 'anTrend', 'anLocs', 'anItems', 'anPatterns'].forEach(id => { if ($(id)) $(id).innerHTML = AN_STALE; });
    if ($('anDining')) $('anDining').innerHTML = '';
    if ($('anRangeInfo')) $('anRangeInfo').innerHTML = '';
  };
  $('anFrom').onchange = (e) => { F.from = e.target.value; onFilter(); };
  $('anTo').onchange = (e) => { F.to = e.target.value; onFilter(); };
  $('anGran').onchange = (e) => { F.gran = e.target.value; onFilter(); };
  if ($('anLoc')) $('anLoc').onchange = (e) => { F.loc = e.target.value; onFilter(); };
  $('view').querySelectorAll('[data-anrun]').forEach(b => b.onclick = () => runAnReport(b.dataset.anrun));
  $('view').querySelectorAll('[data-anexport]').forEach(b => b.onclick = () => exportAnalytics(b.dataset.anexport));
  $('anRunAll').onclick = () => { const rs = ['summary', 'trend', 'items', 'patterns']; if ($('anLocs')) rs.push('locations'); rs.forEach(runAnReport); };
  S.anData = S.anData || {};
}

// Run one report on demand and render it into its own panel.
async function runAnReport(which) {
  if (!S.anData) S.anData = {};
  const F = S.anFilters, qs = anQs();
  const el = { summary: 'anKpis', trend: 'anTrend', locations: 'anLocs', items: 'anItems', patterns: 'anPatterns' }[which];
  if (!el || !$(el)) return;
  $(el).innerHTML = '<div class="empty">Loading…</div>';
  try {
    if (which === 'summary') {
      const sum = await api('/toast/analytics/summary?' + qs);
      if (S.section !== 'salesanalytics') return;
      S.anData.summary = sum;
      if ($('anRangeInfo')) $('anRangeInfo').innerHTML = `${sum.days} day${sum.days === 1 ? '' : 's'} with sales · avg <strong>${money(sum.avg_per_day)}</strong>/day`;
      const payMin = sum.avg_pay_min ? `${sum.avg_pay_min.toFixed(1)}<span style="font-size:.7em;font-weight:600"> min</span>` : '—';
      $('anKpis').innerHTML = [
        ['Net sales', money(sum.net)], ['Orders', (sum.orders || 0).toLocaleString()], ['Guests', (sum.guests || 0).toLocaleString()],
        ['Avg check', money(sum.avg_check)], ['Items sold', (sum.items || 0).toLocaleString()], ['Tips', money(sum.tips)],
        ['Avg time to pay', payMin, 'open → paid'],
      ].map(([k, v, sub]) => `<div class="card"><div class="label">${k}</div><div class="value">${v}</div>${sub ? `<div class="sub" style="color:var(--muted);font-size:.72rem">${sub}</div>` : ''}</div>`).join('');
      if ($('anDining')) {
        const dn = sum.dining || [];
        const dt = dn.reduce((a, o) => ({ orders: a.orders + o.orders, guests: a.guests + o.guests, net: a.net + o.net_sales, tax: a.tax + o.tax, tips: a.tips + o.tips }), { orders: 0, guests: 0, net: 0, tax: 0, tips: 0 });
        $('anDining').innerHTML = dn.length ? `<h4 style="margin:1rem 0 .3rem">By dining type <span style="font-weight:400;color:var(--muted);font-size:.78rem">— pre-tax, with tax, and tips per type over this range</span></h4>
          <div class="table-wrap"><table><thead><tr><th>Dining option</th><th class="num">Orders</th><th class="num">Guests</th><th class="num">Pre-tax</th><th class="num">With tax</th><th class="num">Tips</th></tr></thead>
          <tbody>${dn.map(o => `<tr><td><strong>${esc(o.name)}</strong></td><td class="num">${o.orders.toLocaleString()}</td><td class="num">${o.guests.toLocaleString()}</td><td class="num">${money(o.net_sales)}</td><td class="num">${money(o.net_sales + o.tax)}</td><td class="num">${money(o.tips)}</td></tr>`).join('')}</tbody>
          <tfoot><tr><td><strong>Total</strong></td><td class="num"><strong>${dt.orders.toLocaleString()}</strong></td><td class="num"><strong>${dt.guests.toLocaleString()}</strong></td><td class="num"><strong>${money(dt.net)}</strong></td><td class="num"><strong>${money(dt.net + dt.tax)}</strong></td><td class="num"><strong>${money(dt.tips)}</strong></td></tr></tfoot></table></div>` : '';
        $('anDining').innerHTML += paymentTableHtml(sum.payments) + payByDiningTableHtml(sum.payment_by_dining);
      }
    } else if (which === 'trend') {
      const trend = await api('/toast/analytics/trends?' + qs + '&granularity=' + F.gran);
      if (S.section !== 'salesanalytics') return;
      S.anData.trend = trend;
      const per = (r) => F.gran === 'month' ? r.start.slice(0, 7) : fmtDay(r.start);
      $('anTrend').innerHTML = trend.series.length
        ? anVbars(trend.series, r => r.net, per, moneyK) + `<p class="sub" style="color:var(--muted);font-size:.78rem;margin:.4rem 0 0">Net sales per ${trend.granularity}. Hover a bar for the exact figure.</p>`
        : '<div class="empty">No sales in this range.</div>';
    } else if (which === 'locations') {
      const d = await api('/toast/analytics/locations?' + qs);
      if (S.section !== 'salesanalytics') return;
      S.anData.locations = d.locations;
      const max = Math.max(1, ...d.locations.map(l => l.net));
      $('anLocs').innerHTML = d.locations.length ? `<div class="table-wrap"><table><thead><tr><th>Location</th><th>Net sales</th><th class="num">Orders</th><th class="num">Avg check</th><th class="num">Guests</th><th class="num">Avg pay</th></tr></thead>
        <tbody>${d.locations.map(l => `<tr><td><strong>${esc(shortLoc(l.name))}</strong></td>
          <td><div class="hbar"><div class="hbar-fill" style="width:${Math.round(l.net / max * 100)}%"></div><span>${money(l.net)}</span></div></td>
          <td class="num">${l.orders.toLocaleString()}</td><td class="num">${money(l.avg_check)}</td><td class="num">${l.guests.toLocaleString()}</td><td class="num">${l.avg_pay_min ? l.avg_pay_min.toFixed(1) + ' min' : '—'}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">No data.</div>';
    } else if (which === 'items') {
      const items = await api('/toast/analytics/items?' + qs + '&limit=100');
      if (S.section !== 'salesanalytics') return;
      S.anData.items = items;
      const maxRev = Math.max(1, ...items.items.map(i => i.revenue));
      $('anItems').innerHTML = items.items.length ? `<div class="table-wrap" style="max-height:420px;overflow:auto"><table><thead><tr><th>Item</th><th class="num">Qty</th><th>Revenue</th></tr></thead>
        <tbody>${items.items.map(i => `<tr><td>${esc(i.item_name)}</td><td class="num">${(i.qty || 0).toLocaleString()}</td>
          <td><div class="hbar"><div class="hbar-fill" style="width:${Math.round(i.revenue / maxRev * 100)}%"></div><span>${money(i.revenue)}</span></div></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">No items in this range.</div>';
    } else if (which === 'patterns') {
      const pat = await api('/toast/analytics/patterns?' + qs);
      if (S.section !== 'salesanalytics') return;
      S.anData.patterns = pat;
      const dowRows = pat.dow.map(d => ({ ...d, label: WD_SUN[d.dow] }));
      $('anPatterns').innerHTML = `<h4 style="margin:.2rem 0 .3rem">Average sales by day of week</h4>${anVbars(dowRows, r => r.avg, r => r.label, money)}
        <h4 style="margin:1rem 0 .3rem">Orders by hour <span style="font-weight:400;color:var(--muted);font-size:.78rem">(approx. Pacific)</span></h4>${anVbars(pat.hours.filter(h => h.orders > 0), r => r.orders, r => (r.hour % 12 || 12) + (r.hour < 12 ? 'a' : 'p'), (v) => v.toLocaleString())}`;
    }
  } catch (e) {
    if (S.section === 'salesanalytics' && $(el)) $(el).innerHTML = `<div class="empty">${esc(e.message)}</div>`;
  }
}

// ── Service Flow board (live table state from Toast; dry-run alerts) ──────────
async function renderServiceFlow() {
  const isAdmin = roleScopeOf(S.user.role) === 'all';
  if (!S.sfLoc) S.sfLoc = isAdmin ? String((S.locations[0] || {}).id || '') : String(S.user.location_id);
  const locOpts = isAdmin ? `<label class="sched-filter-role">Location <select id="sfLoc">${(S.locations || []).map(l => `<option value="${l.id}" ${String(S.sfLoc) === String(l.id) ? 'selected' : ''}>${esc(shortLoc(l.name))}</option>`).join('')}</select></label>` : '';
  $('view').innerHTML = `
    <h2 class="page">⏱️ Service Flow <span style="font-weight:400;color:var(--muted);font-size:.9rem">— live table state from Toast orders</span></h2>
    <div class="sf-wrap" id="sfWrap">
      <div class="sched-filters">${locOpts}<span class="sched-filter-total" id="sfMeta"></span></div>
      <div id="sfBanner"></div>
      <div id="sfTiming"></div>
      <div id="sfKpis"></div>
      <div id="sfBody" class="sf-tables"><div class="empty">Loading…</div></div>
      <details id="sfLog" style="margin-top:1.3rem">
        <summary style="cursor:pointer;font-weight:600">📋 Alert activity <span style="font-weight:400;color:var(--muted)">— who handled each alert, when &amp; what they did</span></summary>
        <div id="sfLogBody" class="empty" style="margin-top:.6rem">Expand to load…</div>
      </details>
    </div>`;
  if ($('sfLoc')) $('sfLoc').onchange = (e) => { S.sfLoc = e.target.value; loadServiceFlow(); if ($('sfLog') && $('sfLog').open) loadSfLog(); };
  if ($('sfLog')) $('sfLog').ontoggle = (e) => { if (e.target.open) loadSfLog(); };
  loadServiceFlow();
}
// The board renders both as its own section AND inside a location's Service Flow tab.
const sfActive = () => S.section === 'serviceflow' || (S.section === 'locations' && S.locView === 'detail' && S.locTab === 'serviceflow');
async function loadServiceFlow() {
  clearTimeout(S._sfTimer);
  if (!sfActive() || !S.sfLoc) return;
  let d; try { d = await api('/toast/service-flow?location_id=' + S.sfLoc); }
  catch (e) { if ($('sfBody')) $('sfBody').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  if (!sfActive()) return;
  const st = d.settings;
  // Any manage-cap role (owner/admin/GM/manager/…) can toggle its own store; the /toggle endpoint enforces it.
  const toggleBtn = st.can_toggle ? `<button class="btn sm" id="sfToggle">${st.flow_on ? '⏸ Turn OFF' : '▶ Turn ON'}</button>` : '';
  const wireToggle = () => { const b = $('sfToggle'); if (!b) return; b.onclick = () => { b.disabled = true; api('/toast/service-flow/toggle', { method: 'POST', body: JSON.stringify({ location_id: S.sfLoc, flow_on: !st.flow_on }) }).then(() => { toast(st.flow_on ? 'Service Flow turned off' : 'Service Flow turned on'); loadServiceFlow(); }).catch(e => { toast(e.message, true); b.disabled = false; }); }; };
  // Turned off for this location → show an OFF state, no live board, no self-refresh.
  if (!st.flow_on) {
    if ($('sfWrap')) $('sfWrap').classList.remove('sf-top');   // no table → keep normal order
    if ($('sfMeta')) $('sfMeta').innerHTML = '';
    if ($('sfTiming')) $('sfTiming').innerHTML = '';
    if ($('sfKpis')) $('sfKpis').innerHTML = '';
    if ($('sfBanner')) $('sfBanner').innerHTML = `<div class="callout" style="margin:.2rem 0 1rem;display:flex;gap:.6rem;justify-content:space-between;align-items:center;flex-wrap:wrap"><span>⏸️ <b>Service Flow is OFF</b> for this location — no table monitoring and no alerts. Turn it on when the restaurant is ready.</span>${toggleBtn}</div>`;
    if ($('sfBody')) $('sfBody').innerHTML = '<div class="empty">Service Flow is turned off for this location.</div>';
    wireToggle();
    return;
  }
  if ($('sfMeta')) $('sfMeta').innerHTML = `updated ${new Date(d.updated_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} · food alert ${d.served_min}m · pay alert ${d.pay_min}m`;
  if ($('sfBanner')) $('sfBanner').innerHTML = st.alerts_live
    ? `<div class="callout brand" style="margin:.2rem 0 1rem;display:flex;gap:.6rem;justify-content:space-between;align-items:center;flex-wrap:wrap"><span>🔔 <b>Alerts LIVE</b> — escalations go to <b>${esc(st.alert_user || '—')}</b> as in-app floor alerts (no SMS).</span>${toggleBtn}</div>`
    : `<div class="callout" style="margin:.2rem 0 1rem;display:flex;gap:.6rem;justify-content:space-between;align-items:center;flex-wrap:wrap"><span>🧪 <b>Dry-run</b> — escalations are <b>logged only</b>; no one is pinged. Mark tables Served / Done below to drive the board.</span>${toggleBtn}</div>`;
  wireToggle();
  renderSfTiming(d);
  // Card board — same layout, states and actions as the /sflow page.
  const SFK_CARD = { seated: ['🪑 Seated', 'seated'], awaiting_food: ['⏳ Awaiting food', 'await'], in_service: ['🍜 In service', 'serv'], ready_to_bus: ['💳 Paid', 'bus'] };
  // Seated parties (host-seated, no Toast order yet) lead the board — nothing to serve; they clear
  // themselves once the guest opens an order in Toast.
  const seatedCards = (d.seated || []).map(t => `<div class="sfk seated sfk-seatcard" title="Seated — waiting for the guest to order">
      <div class="sfk-t"><b>Table ${esc(t.table_name || '—')}</b><span>${t.minutes_open != null ? t.minutes_open + 'm' : ''}</span></div>
      <div class="sfk-s">${SFK_CARD.seated[0]}${t.server_name ? ' · ' + esc(t.server_name) : ''}${t.guests ? ' · ' + t.guests + '👤' : ''}</div>
      <div class="sfk-a"><button class="btn sm ghost" data-left="${t.visit_id}">🚪 Left</button></div>
    </div>`).join('');
  const tableCards = d.tables.map(t => {
    const [lbl, cls] = SFK_CARD[t.state] || ['', ''];
    // Paid tables just show the Paid status (bussing is on the Cleanup board) — no action.
    let act = '';
    if (!t.served && !t.paid) act = `<button class="btn sfk-served" data-served="${t.order_guid}">✅ Served</button>`;
    else if (t.served && !t.paid) act = `<div class="sfk-done">✅ Served · waiting on payment</div>`;
    return `<div class="sfk ${cls}${t.alert ? ' alert' : ''}">
      <div class="sfk-t"><b>Table ${esc(t.table_name || '—')}</b><span>${t.minutes_open != null ? t.minutes_open + 'm' : ''}</span></div>
      <div class="sfk-s">${lbl}${t.server_name ? ' · ' + esc(t.server_name) : ''}${t.alert ? ' · ⚠️' : ''}</div>
      <div class="sfk-a">${act}</div>
    </div>`;
  }).join('');
  if ($('sfWrap')) $('sfWrap').classList.remove('sf-top');   // cards flow normally: KPIs then board
  if ($('sfKpis')) $('sfKpis').innerHTML = `
    <div class="kpis" style="margin-bottom:1rem">
      <div class="card"><div class="label">Seated</div><div class="value">${d.counts.seated || 0}</div></div>
      <div class="card"><div class="label">Awaiting food</div><div class="value ${d.counts.awaiting_food ? 'warn' : ''}">${d.counts.awaiting_food}</div></div>
      <div class="card"><div class="label">In service</div><div class="value ok">${d.counts.in_service}</div></div>
      <div class="card"><div class="label">Paid</div><div class="value">${d.counts.ready_to_bus}</div></div>
    </div>`;
  $('sfBody').innerHTML = (seatedCards || tableCards)
    ? `${seatedCards ? `<div class="sfk-grid sfk-seatgrid">${seatedCards}</div>` : ''}${tableCards ? `<div class="sfk-grid">${tableCards}</div>` : ''}`
    : '<div class="empty">No open dine-in tables right now (store closed, or all tables paid &amp; bussed).</div>';
  $('sfBody').querySelectorAll('[data-served]').forEach(b => b.onclick = () => { b.disabled = true; api('/toast/service-flow/' + b.dataset.served + '/served', { method: 'POST' }).then(() => { toast('Marked served'); loadServiceFlow(); }).catch(e => { toast(e.message, true); b.disabled = false; }); });
  $('sfBody').querySelectorAll('[data-done]').forEach(b => b.onclick = () => { b.disabled = true; api('/toast/service-flow/' + b.dataset.done + '/done', { method: 'POST' }).then(() => { toast('Table cleared'); loadServiceFlow(); }).catch(e => { toast(e.message, true); b.disabled = false; }); });
  $('sfBody').querySelectorAll('[data-left]').forEach(b => b.onclick = () => { if (!confirm('Free this table? The seated guest will be removed from Service Flow.')) return; b.disabled = true; api('/toast/service-flow/seated-left/' + b.dataset.left, { method: 'POST' }).then(() => { toast('Table freed'); loadServiceFlow(); }).catch(e => { toast(e.message, true); b.disabled = false; }); });
  S._sfTimer = setTimeout(loadServiceFlow, 30000);   // self-refresh
}
// The per-store alert-timing panel: food & pay thresholds + their re-alert cadences.
// Managers (manage cap, own store) get editable inputs + Save; others see it read-only.
function renderSfTiming(d) {
  const el = $('sfTiming'); if (!el) return;
  const st = d.settings, edit = !!st.can_edit_timing;
  const num = (id, v, min, max) => edit
    ? `<input id="${id}" type="number" min="${min}" max="${max}" value="${v}" style="width:3.6em;padding:.15rem .3rem;border:1px solid var(--line);border-radius:6px;font:inherit;text-align:center">`
    : `<b>${v}</b>`;
  el.innerHTML = `<div class="callout" style="margin:.2rem 0 1rem;background:var(--surface)">
    <div style="font-weight:600;margin-bottom:.4rem">⏱️ Alert timing <span style="font-weight:400;color:var(--muted)">— when each escalation fires for this store</span></div>
    <div style="display:flex;flex-wrap:wrap;gap:.5rem 1.6rem;align-items:center;font-size:.9rem">
      <span>🍽 <b>Food:</b> alert after ${num('sfServedMin', st.served_min, 1, 120)} min, then every ${num('sfFoodRe', st.food_renudge_min, 2, 60)} min</span>
      <span>🧾 <b>Ready to pay:</b> alert ${num('sfPayMin', st.pay_min, 1, 180)} min after served, then every ${num('sfPayRe', st.pay_renudge_min, 2, 60)} min</span>
      <span style="color:var(--muted)">🙋 Unclaimed alerts re-pop every ${d.unclaimed_min || 3} min</span>
      ${edit ? `<button class="btn sm" id="sfTimingSave">Save timing</button>` : ''}
    </div>
  </div>`;
  if (edit && $('sfTimingSave')) $('sfTimingSave').onclick = () => {
    const body = { location_id: S.sfLoc, served_min: +$('sfServedMin').value, food_renudge_min: +$('sfFoodRe').value, pay_min: +$('sfPayMin').value, pay_renudge_min: +$('sfPayRe').value };
    $('sfTimingSave').disabled = true;
    api('/toast/service-flow/timing', { method: 'POST', body: JSON.stringify(body) })
      .then(() => { toast('Alert timing saved'); loadServiceFlow(); })
      .catch(e => { toast(e.message, true); $('sfTimingSave').disabled = false; });
  };
}
// The audit trail of staff actions on Service Flow alerts (who / when / what), so a
// manager can review how each table was handled and coach for better service.
const SF_ACT = { on_it: '🙋 On it', served: '✅ Served', paid: '💳 Paid', notyet: '⏳ Not yet', waiting: '⏳ Waiting', bussed: '🧽 Bussed', done: '✓ Done' };
const SF_KIND = { food_late: 'Food', lingering: 'Ready to pay', ready_to_bus: 'Ready to bus' };
async function loadSfLog() {
  const el = $('sfLogBody'); if (!el || !S.sfLoc) return;
  el.innerHTML = '<div class="empty">Loading…</div>';
  let d; try { d = await api('/toast/service-flow/log?location_id=' + S.sfLoc); }
  catch (e) { el.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  if (!d.events.length) { el.innerHTML = '<div class="empty">No alert actions logged yet.</div>'; return; }
  const when = (s) => new Date(String(s).replace(' ', 'T') + 'Z').toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  el.innerHTML = `<div class="table-wrap"><table><thead><tr><th>When</th><th>Staff</th><th>Action</th><th>Table</th><th>Alert</th></tr></thead>
    <tbody>${d.events.map(e => `<tr><td style="white-space:nowrap">${when(e.created_at)}</td><td>${esc(e.user_name || '—')}</td><td>${SF_ACT[e.action] || esc(e.action)}</td><td>${esc(e.table_name || '—')}</td><td style="color:var(--muted)">${SF_KIND[e.flow_kind] || esc(e.flow_kind || '')}</td></tr>`).join('')}</tbody></table></div>`;
}

// ── Orders browser (Toast order detail; owner/admin/manager) ──────────────────
const ORD_STATUS = { open: ['🟢 Open', 'ok'], paid: ['✅ Paid', 'blue'], voided: ['⛔ Voided', 'out'] };
function ordTime(iso) { if (!iso) return '—'; const d = new Date(String(iso).slice(0, 19) + 'Z'); return new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' }).format(d); }
async function renderToastOrders() {
  const isAdmin = roleScopeOf(S.user.role) === 'all';
  const F = S.ordFilters || (S.ordFilters = { date: pacificTodayIso(), loc: isAdmin ? String((S.locations[0] || {}).id || '') : String(S.user.location_id), status: '' });
  if (!F.loc && isAdmin) F.loc = String((S.locations[0] || {}).id || '');
  const locOpts = isAdmin ? `<label class="sched-filter-role">Location <select id="ordLoc">${(S.locations || []).map(l => `<option value="${l.id}" ${String(F.loc) === String(l.id) ? 'selected' : ''}>${esc(shortLoc(l.name))}</option>`).join('')}</select></label>` : '';
  $('view').innerHTML = `
    <h2 class="page">🧾 Orders <span style="font-weight:400;color:var(--muted);font-size:.9rem">— order detail from your stored Toast history</span></h2>
    <div class="sched-filters">
      ${locOpts}
      <label class="sched-filter-role">Date <input type="date" id="ordDate" value="${F.date}" max="${pacificTodayIso()}"></label>
      <label class="sched-filter-role">Status <select id="ordStatus"><option value="">All</option><option value="open" ${F.status === 'open' ? 'selected' : ''}>Open</option><option value="paid" ${F.status === 'paid' ? 'selected' : ''}>Paid</option><option value="voided" ${F.status === 'voided' ? 'selected' : ''}>Voided</option></select></label>
      <span class="sched-filter-total" id="ordCount"></span>
    </div>
    <div id="ordList"><div class="empty">Loading…</div></div>`;
  const reload = () => { try { localStorage.setItem('phn_ord_filters', JSON.stringify(F)); } catch { /* ignore */ } loadToastOrders(); };
  if ($('ordLoc')) $('ordLoc').onchange = (e) => { F.loc = e.target.value; reload(); };
  $('ordDate').onchange = (e) => { F.date = e.target.value; reload(); };
  $('ordStatus').onchange = (e) => { F.status = e.target.value; reload(); };
  loadToastOrders();
}
async function loadToastOrders() {
  const F = S.ordFilters; if (!F.loc) { $('ordList').innerHTML = '<div class="empty">Pick a location.</div>'; return; }
  let d; try { d = await api(`/toast/orders?location_id=${F.loc}&date=${F.date}${F.status ? '&status=' + F.status : ''}`); }
  catch (e) { $('ordList').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  if (S.section !== 'toastorders') return;
  const o = d.orders;
  if ($('ordCount')) $('ordCount').innerHTML = `<strong>${o.length}</strong> order${o.length === 1 ? '' : 's'} on ${fmtDay(F.date)}`;
  $('ordList').innerHTML = o.length ? `<div class="table-wrap"><table class="sched-table"><thead><tr>
      <th>Time</th><th>Table</th><th>Server</th><th class="num">Guests</th><th class="num">Items</th><th class="num">Net</th><th class="num">Tips</th><th>Status</th></tr></thead>
    <tbody>${o.map(r => { const [lbl, chip] = ORD_STATUS[r.status] || ['—', 'gray']; return `<tr class="ord-row" data-ord="${esc(r.guid)}" style="cursor:pointer">
      <td>${ordTime(r.opened_at)}</td><td>${r.table_name ? esc(r.table_name) : '—'}</td><td>${r.server_name ? esc(r.server_name) : '<span style="color:var(--muted)">—</span>'}</td>
      <td class="num">${r.num_guests ?? '—'}</td><td class="num">${r.items}</td><td class="num">${money(r.net)}</td><td class="num">${r.tips ? money(r.tips) : '—'}</td>
      <td><span class="badge ${chip}">${lbl}</span></td></tr>`; }).join('')}</tbody></table></div>`
    : '<div class="empty">No orders for this day.</div>';
  $('ordList').querySelectorAll('[data-ord]').forEach(row => row.onclick = () => showOrderDetail(row.dataset.ord));
}
async function showOrderDetail(guid) {
  const host = $('modalHost');
  host.innerHTML = `<div class="modal-bg"><div class="modal"><div id="ordDetail" class="empty">Loading…</div><div class="actions"><button class="btn ghost" id="odClose">Close</button></div></div></div>`;
  const close = () => host.innerHTML = ''; $('odClose').onclick = close;
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
  try {
    const d = await api('/toast/orders/' + guid); const o = d.order;
    const [lbl, chip] = ORD_STATUS[o.status] || ['—', 'gray'];
    const money2 = (n) => n == null ? '—' : money(n);
    $('ordDetail').innerHTML = `
      <h3 style="margin:0 0 .2rem">Order · ${o.table_name ? 'Table ' + esc(o.table_name) : 'No table'} <span class="badge ${chip}" style="font-size:.7rem;vertical-align:middle">${lbl}</span></h3>
      <div class="rcp-row"><span>Server</span><strong>${o.server_name ? esc(o.server_name) + (o.server_user_id ? '' : ' <span class="badge gray">Toast only</span>') : '—'}</strong></div>
      <div class="rcp-row"><span>Dining option</span><strong>${esc(o.dining_option_name || '—')}</strong></div>
      <div class="rcp-row"><span>Guests</span><strong>${o.num_guests ?? '—'}</strong></div>
      <div class="rcp-row"><span>Opened</span><strong>${ordTime(o.opened_at)}</strong></div>
      <div class="rcp-row"><span>Paid</span><strong>${o.paid_at ? ordTime(o.paid_at) : 'not paid'}</strong></div>
      <div class="rcp-row"><span>Tips</span><strong>${money2(d.checks.reduce((t, c) => t + (c.tip_amount || 0), 0))}</strong></div>
      <div class="rcp-h" style="margin-top:.7rem">Items</div>
      <div class="table-wrap"><table><tbody>${d.items.length ? d.items.map(i => `<tr${i.voided ? ' style="opacity:.5;text-decoration:line-through"' : ''}><td>${i.quantity > 1 ? i.quantity + '× ' : ''}${esc(i.item_name || '—')}</td><td class="num">${money2(i.price)}</td></tr>`).join('') : '<tr><td class="empty">No items.</td></tr>'}</tbody></table></div>
      <div class="rcp-h" style="margin-top:.7rem">Checks</div>
      ${d.checks.map(c => `<div class="rcp-row"><span>Subtotal ${money2(c.amount)} + tax ${money2(c.tax_amount)}${c.tip_amount ? ' + tip ' + money2(c.tip_amount) : ''} <span class="badge ${c.payment_status === 'OPEN' ? 'gold' : 'ok'}" style="font-size:.66rem">${esc(c.payment_status || '')}</span></span><strong>${money2(c.total_amount + (c.tip_amount || 0))}</strong></div>`).join('')}
      ${d.payments.length ? `<div class="rcp-h" style="margin-top:.7rem">Payments</div>${d.payments.map(p => `<div class="rcp-row"><span>${esc(p.type || 'Payment')}${p.card_type ? ' · ' + esc(p.card_type) : ''}</span><strong>${money2(p.amount)}${p.tip_amount ? ' + ' + money2(p.tip_amount) + ' tip' : ''}</strong></div>`).join('')}` : ''}`;
  } catch (e) { $('ordDetail').innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}

// ── Financials (Advanced-Admin only) ─────────────────────────────────────────
// A "secret" executive section gated by the exec cap (Owner / Advanced Admin only).
// Placeholder for now — the specific financial views (P&L, labor-cost %, payroll)
// will be defined and built out later. Guarded both here and by the exec-gated nav.
async function renderFinancials() {
  const el = $('view');
  if (!myCap('exec')) { el.innerHTML = '<div class="section"><div class="empty">🔒 This section is for Advanced Admins only.</div></div>'; return; }
  el.innerHTML = `
    <div class="row-between"><h2 class="page">💰 Financials <span class="badge gold">🔒 Advanced Admin</span></h2></div>
    <p class="sub" style="color:var(--muted);margin-top:-.4rem">A private executive area — visible only to the Owner and Advanced Admins. The detailed views below are coming soon; tell me which you want first.</p>
    <div class="grid three" style="margin-top:1rem">
      <div class="card"><span class="tag">Planned</span><h4>P&amp;L by location</h4><p>Sales vs. cost of goods, labor and overhead per store and group-wide.</p></div>
      <div class="card"><span class="tag">Planned</span><h4>Labor cost %</h4><p>Payroll hours × rate against net sales, by day/week, flagged over target.</p></div>
      <div class="card"><span class="tag">Planned</span><h4>Payroll export</h4><p>Period pay runs straight from the timesheet, ready for the payroll provider.</p></div>
      <div class="card"><span class="tag">Planned</span><h4>Sales vs. target</h4><p>Daily/period revenue against goals, with trend and variance.</p></div>
      <div class="card"><span class="tag">Planned</span><h4>Vendor spend</h4><p>Purchase-order and receiving spend by vendor and category.</p></div>
      <div class="card"><span class="tag">Available now</span><h4>Timesheet &amp; pay</h4><p>Payroll hours and gross pay already live under <strong>Reports → Timesheet</strong>.</p></div>
    </div>`;
}

// ── Integrations: Toast POS (Advanced Admin only) ────────────────────────────
// Map each location to its Toast restaurant GUID, verify the connection, and pull
// sales. All Toast access is read-only; credentials live in Fly secrets.
async function renderIntegrations() {
  let status, locs;
  try { [status, locs] = await Promise.all([api('/toast/status'), api('/locations')]); }
  catch (e) { $('view').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  const maps = status.mappings || [];
  const mapped = new Set(maps.map(m => String(m.location_id)));
  const unmapped = (locs || []).filter(l => !mapped.has(String(l.id)));
  // All restaurants run on Pacific Time, so Toast business dates are Pacific — default
  // the pickers to Pacific "today"/"yesterday" no matter the viewer's own timezone.
  const pToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const yday = addDaysIso(pToday, -1);
  const syncRow = (s) => `<tr><td>${esc(s.domain)}</td><td>${esc((maps.find(m => m.location_id === s.location_id) || {}).location_name || s.location_id || '—')}</td>
    <td><span class="badge ${s.status === 'ok' ? 'ok' : s.status === 'error' ? 'out' : 'gray'}">${esc(s.status)}</span></td>
    <td class="num">${s.record_count || 0}</td><td>${esc(s.detail || '')}</td><td class="sub" style="color:var(--muted)">${esc((s.finished_at || s.started_at || '').replace('T', ' ').slice(0, 16))}</td></tr>`;
  $('view').innerHTML = `
    <h2 class="page">🔌 Toast POS <span style="font-weight:400;color:var(--muted);font-size:.9rem">— sync sales & operations from Toast (read-only)</span></h2>
    <div class="section" style="margin-bottom:1rem">
      <div class="row-between"><h3>Connection</h3>
        <span class="badge ${status.configured ? 'ok' : 'out'}">${status.configured ? 'Connected' : 'Not configured'}</span></div>
      <div class="profile-row"><span>API host</span><strong>${esc(status.host)}</strong></div>
      ${status.configured ? '' : `<p class="sub" style="color:var(--muted)">Set your Toast API keys as Fly secrets to connect:<br><code>flyctl secrets set TOAST_CLIENT_ID=… TOAST_CLIENT_SECRET=… -a pho-ha-noi-management</code></p>`}
    </div>

    <div class="section" style="margin-bottom:1rem">
      <h3>Locations ↔ Toast restaurants</h3>
      <div class="table-wrap"><table>
        <thead><tr><th>Location</th><th>Toast restaurant</th><th>GUID</th><th>Last synced</th><th title="Automatically pull sales during this store's operating hours">Auto</th><th></th></tr></thead>
        <tbody>${maps.length ? maps.map(m => `<tr>
          <td><strong>${esc(m.location_name)}</strong></td>
          <td>${esc(m.toast_name || '—')}</td>
          <td class="mono" style="font-size:.75rem">${esc(m.toast_guid)}</td>
          <td class="sub" style="color:var(--muted)">${m.last_synced_at ? esc(m.last_synced_at.replace('T', ' ').slice(0, 16)) : 'never'}</td>
          <td><label class="chk" title="Auto-sync during operating hours"><input type="checkbox" data-autosync="${m.id}" ${m.auto_sync ? 'checked' : ''}/></label></td>
          <td style="white-space:nowrap">
            <button class="btn sm ghost" data-ping="${esc(m.toast_guid)}" title="Test the connection">Ping</button>
            <button class="btn sm" data-sync="${m.location_id}" title="Pull yesterday's sales">Sync ${fmtDay(yday)}</button>
            <button class="btn sm ghost danger" data-unmap="${m.id}" title="Remove mapping">✕</button>
          </td></tr>`).join('') : '<tr><td colspan="6" class="empty">No locations mapped yet. Add one below.</td></tr>'}
        </tbody></table></div>
      <p class="sub" style="color:var(--muted);font-size:.78rem;margin:.4rem 0 0">“Auto” pulls each store's sales automatically during its operating hours (plus a short grace after close). Turn it off to sync only on demand.</p>
      <div style="margin-top:.6rem"><button class="btn sm ghost" id="tiDiscover" title="List every restaurant your Toast API client can access and map the unmapped ones">🔍 Discover from Toast</button></div>
      <div id="tiDiscoverResult"></div>
      ${unmapped.length ? `<div class="row" style="display:flex;gap:.5rem;align-items:flex-end;flex-wrap:wrap;margin-top:.6rem">
        <label style="margin:0">Location<select id="tiLoc">${unmapped.map(l => `<option value="${l.id}">${esc(l.name)}</option>`).join('')}</select></label>
        <label style="margin:0;flex:1;min-width:260px">Toast restaurant GUID<input id="tiGuid" placeholder="e.g. 4721e7a9-b4ae-4fef-9230-b3dae186e0a4" /></label>
        <button class="btn" id="tiAdd">Add mapping</button>
      </div>` : ''}
    </div>

    ${maps.length ? `<div class="section" style="margin-bottom:1rem">
      <h3>Pull sales</h3>
      <div class="row" style="display:flex;gap:.5rem;align-items:flex-end;flex-wrap:wrap">
        <label style="margin:0">Location<select id="tsLoc">${maps.map(m => `<option value="${m.location_id}">${esc(m.location_name)}</option>`).join('')}</select></label>
        <label style="margin:0">From<input id="tsFrom" type="date" value="${yday}" max="${pToday}" /></label>
        <label style="margin:0">To<input id="tsTo" type="date" value="${yday}" max="${pToday}" /></label>
        <button class="btn" id="tsRun">Pull sales</button>
      </div>
      <div id="tsResult" style="margin-top:.7rem"></div>
    </div>` : ''}

    ${maps.length ? `<div class="section" style="margin-bottom:1rem">
      <h3>Historical data (backfill)</h3>
      <p class="sub" style="color:var(--muted);font-size:.82rem;margin:.1rem 0 .5rem">Store months of past sales &amp; order detail locally, so you can review and analyze without pulling from Toast each time. Runs in the background across all mapped locations.</p>
      <div class="profile-row" style="font-size:.82rem"><span>History stored</span><strong>${(() => { const b = maps.map(m => m.backfilled_from).filter(Boolean).sort(); return b.length ? 'back to ' + fmtDay(b[0]) : 'recent days only'; })()}</strong></div>
      <div class="row" style="display:flex;gap:.5rem;align-items:flex-end;flex-wrap:wrap;margin-top:.4rem">
        <label style="margin:0">Days back<input id="tbDays" type="number" min="7" max="800" value="190" style="width:90px"/></label>
        <button class="btn" id="tbStart">Backfill history</button>
      </div>
      <div id="tbStatus" style="margin-top:.6rem"></div>
    </div>` : ''}

    ${maps.length ? `<div class="section" style="margin-bottom:1rem">
      <h3>Toast staff & jobs</h3>
      <p class="sub" style="color:var(--muted);font-size:.82rem;margin:.1rem 0 .5rem">Pull the Toast roster and match each Toast employee to a person in this app (by email, phone, then name). Clock-in/out is tracked in this app, not Toast.</p>
      <div class="row" style="display:flex;gap:.5rem;align-items:flex-end;flex-wrap:wrap">
        <label style="margin:0">Location<select id="tlLoc">${maps.map(m => `<option value="${m.location_id}">${esc(m.location_name)}</option>`).join('')}</select></label>
        <button class="btn" id="tlRun">Sync roster</button>
      </div>
      <div id="tlResult" style="margin-top:.7rem"></div>
    </div>` : ''}

    ${maps.length ? `<div class="section" style="margin-bottom:1rem">
      <h3>Toast menu &amp; pricing</h3>
      <p class="sub" style="color:var(--muted);font-size:.82rem;margin:.1rem 0 .5rem">Pull each location's published Toast menu (prices)${maps.length > 1 ? ', then compare pricing across stores to spot inconsistencies' : ''}.</p>
      <div class="row" style="display:flex;gap:.5rem;align-items:flex-end;flex-wrap:wrap">
        <label style="margin:0">Location<select id="tmLoc">${maps.map(m => `<option value="${m.location_id}">${esc(m.location_name)}</option>`).join('')}</select></label>
        <button class="btn" id="tmRun">Sync menu</button>
        ${maps.length > 1 ? '<button class="btn ghost" id="tmCompare">Compare prices across locations</button>' : ''}
      </div>
      <div id="tmResult" style="margin-top:.7rem"></div>
    </div>` : ''}

    <div class="section">
      <h3>Recent syncs</h3>
      <div class="table-wrap"><table>
        <thead><tr><th>Domain</th><th>Location</th><th>Status</th><th class="num">Records</th><th>Detail</th><th>When</th></tr></thead>
        <tbody>${(status.recent_syncs || []).length ? status.recent_syncs.map(syncRow).join('') : '<tr><td colspan="6" class="empty">No syncs yet.</td></tr>'}</tbody>
      </table></div>
    </div>`;

  if ($('tiDiscover')) $('tiDiscover').onclick = () => runToastDiscover($('tiDiscover'));
  if ($('tiAdd')) $('tiAdd').onclick = async () => {
    const location_id = +$('tiLoc').value, toast_guid = $('tiGuid').value.trim();
    if (!toast_guid) return toast('Enter the Toast restaurant GUID.', true);
    $('tiAdd').disabled = true;
    try { const r = await api('/toast/map', { method: 'POST', body: JSON.stringify({ location_id, toast_guid }) }); toast(`Mapped${r.toast_name ? ' to ' + r.toast_name : ''}.`); renderIntegrations(); }
    catch (e) { toast(e.message, true); $('tiAdd').disabled = false; }
  };
  $('view').querySelectorAll('[data-unmap]').forEach(b => b.onclick = async () => {
    if (!confirm('Remove this Toast mapping?')) return;
    try { await api('/toast/map/' + b.dataset.unmap, { method: 'DELETE' }); toast('Mapping removed.'); renderIntegrations(); }
    catch (e) { toast(e.message, true); }
  });
  $('view').querySelectorAll('[data-ping]').forEach(b => b.onclick = async () => {
    b.disabled = true; const old = b.textContent; b.textContent = 'Pinging…';
    try { const r = await api('/toast/ping', { method: 'POST', body: JSON.stringify({ guid: b.dataset.ping }) }); toast(`✓ ${r.name || 'Connected'} (${r.timeZone || 'ok'})`); }
    catch (e) { toast(e.message, true); } finally { b.disabled = false; b.textContent = old; }
  });
  $('view').querySelectorAll('[data-sync]').forEach(b => b.onclick = () => runToastSync(+b.dataset.sync, yday, yday, b));
  $('view').querySelectorAll('[data-autosync]').forEach(c => c.onchange = async () => {
    try { await api('/toast/map/' + c.dataset.autosync + '/autosync', { method: 'POST', body: JSON.stringify({ auto_sync: c.checked }) }); toast(c.checked ? 'Auto-sync on.' : 'Auto-sync off.'); }
    catch (e) { c.checked = !c.checked; toast(e.message, true); }
  });
  if ($('tsRun')) $('tsRun').onclick = () => runToastSync(+$('tsLoc').value, $('tsFrom').value, $('tsTo').value, $('tsRun'));
  if ($('tlRun')) $('tlRun').onclick = () => runToastLabor(+$('tlLoc').value, $('tlRun'));
  if ($('tmRun')) $('tmRun').onclick = () => runToastMenu(+$('tmLoc').value, $('tmRun'));
  if ($('tmCompare')) $('tmCompare').onclick = () => runToastMenuCompare(maps, $('tmCompare'));
  if ($('tbStart')) $('tbStart').onclick = async () => {
    const days = +$('tbDays').value || 190;
    if (!confirm(`Backfill ${days} days of sales history for all mapped locations? This runs in the background and may take a while.`)) return;
    $('tbStart').disabled = true;
    try { await api('/toast/backfill', { method: 'POST', body: JSON.stringify({ days }) }); toast('Backfill started — running in the background.'); pollBackfill(); }
    catch (e) { toast(e.message, true); $('tbStart').disabled = false; }
  };
  pollBackfill();   // show progress if a backfill is already running
}
// Poll the backfill progress and render it; keeps polling while it runs.
async function pollBackfill() {
  const box = $('tbStatus'); if (!box || S.section !== 'integrations') return;
  let d; try { d = await api('/toast/backfill'); } catch { return; }
  if (!d.startedAt) { box.innerHTML = ''; if ($('tbStart')) $('tbStart').disabled = false; return; }
  const pct = d.total ? Math.round(d.done / d.total * 100) : 0;
  if (d.running) {
    box.innerHTML = `<div class="bf-bar"><div class="bf-fill" style="width:${pct}%"></div></div>
      <div class="sub" style="color:var(--muted);font-size:.8rem;margin-top:.3rem">Backfilling… <strong>${d.done}</strong> / ${d.total} days (${pct}%)${d.currentName ? ` · ${esc(shortLoc(d.currentName))} ${d.currentDate ? fmtDay(d.currentDate) : ''}` : ''}${d.errors ? ` · ${d.errors} errors` : ''}
      <button class="btn sm ghost danger" id="tbCancel" style="margin-left:.5rem">Cancel</button></div>`;
    if ($('tbStart')) $('tbStart').disabled = true;
    if ($('tbCancel')) $('tbCancel').onclick = async () => { try { await api('/toast/backfill/cancel', { method: 'POST', body: '{}' }); toast('Stopping…'); } catch (e) { toast(e.message, true); } };
    clearTimeout(S._bfTimer); S._bfTimer = setTimeout(pollBackfill, 3000);
  } else {
    box.innerHTML = `<p class="sub" style="color:var(--ok);margin:.2rem 0">✓ Backfill complete — <strong>${d.done}</strong> days pulled${d.errors ? ` (${d.errors} errors)` : ''}. <button class="btn sm ghost" onclick="renderIntegrations()">Refresh</button></p>`;
    if ($('tbStart')) $('tbStart').disabled = false;
  }
}
// Pull a location's Toast menu and show a compact price book.
async function runToastMenu(location_id, btn) {
  if (btn) { btn.disabled = true; var old = btn.textContent; btn.textContent = 'Syncing…'; }
  const box = $('tmResult');
  try {
    const r = await api('/toast/sync/menus', { method: 'POST', body: JSON.stringify({ location_id }) });
    const d = await api('/toast/menu?location_id=' + location_id);
    toast('✓ Menu synced from Toast.');
    const items = (d.items || []).filter(i => i.visible);
    if (box) box.innerHTML = `<p class="sub" style="color:var(--muted);margin:.1rem 0 .5rem"><strong>${r.items}</strong> items · ${r.groups} groups · ${r.menus} menus</p>
      <div class="table-wrap" style="max-height:340px;overflow:auto"><table><thead><tr><th>Group</th><th>Item</th><th class="num">Price</th></tr></thead>
        <tbody>${items.map(i => `<tr><td class="sub" style="color:var(--muted)">${esc(i.group_name || '—')}</td><td>${esc(i.name)}</td><td class="num">${i.price != null ? money(i.price) : '—'}</td></tr>`).join('')}</tbody></table></div>`;
  } catch (e) { toast(e.message, true); if (box) box.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
  finally { if (btn) { btn.disabled = false; btn.textContent = old; } }
}
// Compare item prices across all mapped locations; show items priced differently.
async function runToastMenuCompare(maps, btn) {
  if (btn) { btn.disabled = true; var old = btn.textContent; btn.textContent = 'Comparing…'; }
  const box = $('tmResult');
  try {
    const d = await api('/toast/menu/compare');
    const cols = maps.slice();  // location columns
    if (!d.items.length) { if (box) box.innerHTML = '<p class="sub" style="color:var(--ok)">No price differences across locations — every shared item is priced the same. ✓</p>'; return; }
    const cell = (it, locId) => { const p = it.prices[locId]; if (p == null) return '<td class="num sub" style="color:var(--muted)">—</td>'; const cls = p === it.min_price ? 'ok' : p === it.max_price ? 'warn' : ''; return `<td class="num ${cls}">${money(p)}</td>`; };
    if (box) box.innerHTML = `<p class="sub" style="color:var(--muted);margin:.1rem 0 .5rem"><strong>${d.differing}</strong> shared items are priced differently across locations (green = lowest, amber = highest).</p>
      <div class="table-wrap" style="max-height:420px;overflow:auto"><table><thead><tr><th>Item</th>${cols.map(c => `<th class="num">${esc(shortLoc(c.location_name))}</th>`).join('')}<th class="num">Spread</th></tr></thead>
        <tbody>${d.items.map(it => `<tr><td>${esc(it.name)}</td>${cols.map(c => cell(it, c.location_id)).join('')}<td class="num"><strong>${money(it.spread)}</strong></td></tr>`).join('')}</tbody></table></div>`;
  } catch (e) { toast(e.message, true); if (box) box.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
  finally { if (btn) { btn.disabled = false; btn.textContent = old; } }
}
// List every restaurant the Toast client can access, with map status + suggestions.
async function runToastDiscover(btn) {
  if (btn) { btn.disabled = true; var old = btn.textContent; btn.textContent = 'Discovering…'; }
  const box = $('tiDiscoverResult');
  try {
    const d = await api('/toast/discover');
    const row = (r) => `<tr>
      <td><strong>${esc(r.name)}</strong>${r.address ? `<div class="sub" style="color:var(--muted);font-size:.76rem">${esc(r.address)}</div>` : ''}</td>
      <td class="mono" style="font-size:.72rem">${esc(r.guid)}</td>
      <td>${r.mapped ? `<span class="badge ok">Mapped → ${esc(shortLoc(r.location_name))}</span>`
        : r.suggested ? `<button class="btn sm" data-mapguid="${esc(r.guid)}" data-maploc="${r.suggested.location_id}">Map → ${esc(shortLoc(r.suggested.location_name))}</button>`
        : '<span class="badge gray">No app location match</span>'}</td></tr>`;
    box.innerHTML = `<div style="margin:.6rem 0 .3rem"><strong>${d.total}</strong> restaurant${d.total === 1 ? '' : 's'} your Toast client can access · ${d.mapped} mapped${d.suggestable ? ` · ${d.suggestable} ready to map` : ''}
      ${d.suggestable ? `<button class="btn sm" id="tiMapAll" style="margin-left:.5rem">Map all ${d.suggestable} matched</button>` : ''}</div>
      <div class="table-wrap"><table><thead><tr><th>Toast restaurant</th><th>GUID</th><th>Status</th></tr></thead><tbody>${d.restaurants.map(row).join('')}</tbody></table></div>
      ${d.total && !d.suggestable && d.mapped === d.total ? '<p class="sub" style="color:var(--ok);margin:.3rem 0 0">Every restaurant your client can access is mapped. To add more stores, grant this API client access to them in Toast Web, then Discover again.</p>' : ''}`;
    if ($('tiMapAll')) $('tiMapAll').onclick = async () => {
      $('tiMapAll').disabled = true;
      try { const r = await api('/toast/discover/map', { method: 'POST', body: JSON.stringify({}) }); toast(`✓ Mapped ${r.count} location${r.count === 1 ? '' : 's'}.`); renderIntegrations(); }
      catch (e) { toast(e.message, true); $('tiMapAll').disabled = false; }
    };
    box.querySelectorAll('[data-mapguid]').forEach(b => b.onclick = async () => {
      b.disabled = true;
      try { await api('/toast/map', { method: 'POST', body: JSON.stringify({ location_id: +b.dataset.maploc, toast_guid: b.dataset.mapguid }) }); toast('✓ Mapped.'); renderIntegrations(); }
      catch (e) { toast(e.message, true); b.disabled = false; }
    });
  } catch (e) { toast(e.message, true); if (box) box.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
  finally { if (btn) { btn.disabled = false; btn.textContent = old; } }
}
// Pull the Toast roster and show the match summary + any unmatched employees.
async function runToastLabor(location_id, btn) {
  if (btn) { btn.disabled = true; var old = btn.textContent; btn.textContent = 'Syncing…'; }
  const box = $('tlResult');
  try {
    await api('/toast/sync/labor', { method: 'POST', body: JSON.stringify({ location_id }) });
    const d = await api('/toast/labor?location_id=' + location_id);
    toast('✓ Roster synced from Toast.');
    const active = (d.employees || []).filter(e => !e.deleted);
    const unmatched = active.filter(e => !e.user_id);
    const nameOf = (e) => esc([e.chosen_name || e.first_name, e.last_name].filter(Boolean).join(' '));
    if (box) box.innerHTML = `<div class="kpis" style="margin:.2rem 0 .6rem">
        <div class="card"><div class="label">Toast employees</div><div class="value">${active.length}</div></div>
        <div class="card"><div class="label">Matched to app</div><div class="value ok">${d.matched}</div></div>
        <div class="card"><div class="label">Unmatched</div><div class="value ${unmatched.length ? 'warn' : ''}">${unmatched.length}</div></div>
        <div class="card"><div class="label">Toast jobs</div><div class="value">${(d.jobs || []).filter(j => !j.deleted).length}</div></div>
      </div>
      ${unmatched.length ? `<div class="table-wrap"><table><thead><tr><th>Unmatched Toast employee</th><th>Email</th><th>Phone</th></tr></thead>
        <tbody>${unmatched.map(e => `<tr><td>${nameOf(e)}</td><td class="sub" style="color:var(--muted)">${esc(e.email || '—')}</td><td class="sub" style="color:var(--muted)">${esc(e.phone || '—')}</td></tr>`).join('')}</tbody></table></div>
        <p class="sub" style="color:var(--muted);font-size:.78rem;margin:.3rem 0 0">Unmatched people exist in Toast but not in this app (or their email/phone/name differ). Add or align them in Staff to link them.</p>`
        : '<p class="sub" style="color:var(--ok)">Every active Toast employee is matched to a person in this app. ✓</p>'}`;
  } catch (e) { toast(e.message, true); if (box) box.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
  finally { if (btn) { btn.disabled = false; btn.textContent = old; } }
}
// Trigger an orders pull and show the resulting daily sales summary.
async function runToastSync(location_id, from, to, btn) {
  if (btn) { btn.disabled = true; var old = btn.textContent; btn.textContent = 'Pulling…'; }
  const box = $('tsResult');
  try {
    const r = await api('/toast/sync/orders', { method: 'POST', body: JSON.stringify({ location_id, date_from: from, date_to: to }) });
    toast('✓ Sales pulled from Toast.');
    if (box) box.innerHTML = `<div class="table-wrap"><table><thead><tr><th>Business date</th><th class="num">Orders</th><th class="num">Guests</th><th class="num">Net sales</th><th class="num">Tax</th><th class="num">Tips</th><th class="num">Total</th></tr></thead>
      <tbody>${r.days.map(d => { const s = d.summary || {}; return `<tr><td>${esc(fmtDay(d.business_date))}</td><td class="num">${s.orders || 0}</td><td class="num">${s.guests || 0}</td><td class="num">${money(s.net_sales || 0)}</td><td class="num">${money(s.tax || 0)}</td><td class="num">${money(s.tips || 0)}</td><td class="num"><strong>${money(s.total || 0)}</strong></td></tr>`; }).join('')}</tbody></table></div>`;
    // Refresh the mappings' "last synced" without wiping the result box.
    try { const st = await api('/toast/status'); const m = (st.mappings || []).find(x => x.location_id === location_id); if (m && m.last_synced_at) { /* left as-is; full refresh on next open */ } } catch { /* ignore */ }
  } catch (e) { toast(e.message, true); if (box) box.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
  finally { if (btn) { btn.disabled = false; btn.textContent = old; } }
}

// ── Service: the live guest-visit board (six lists) ──────────────────────────
// Owner/GM see every location (with an "All locations" option); a manager is
// pinned to their own store. Auto-refreshes so the floor stays current.
const SVC = { loc: null, view: 'board', timer: null, byId: {}, scroll: 0, es: null, esLoc: undefined, pushT: null, live: '' };

// Live-push status pill shown on the board. Reflects the EventSource state so
// the floor staff can trust that seatings/claims are arriving in real time.
const LIVE_LABEL = { live: '● Live', connecting: '● Connecting…', off: '● Reconnecting…' };
function setSvcLive(state) {
  SVC.live = state;
  const el = $('svcLive');
  if (el) { el.dataset.state = state; el.textContent = LIVE_LABEL[state] || ''; }
}

// Sub-second push: subscribe to the visit stream (SSE) for the current scope.
// Any seating/claim/advance in Management OR a walk-in from the Staff app lands
// here within a moment. The interval poll below stays only as a slow backstop.
function setupServiceStream() {
  const loc = (SVC.loc && SVC.loc !== 'all') ? SVC.loc : '';
  if (SVC.es && SVC.esLoc === loc) return;   // already streaming this scope
  if (SVC.es) { SVC.es.close(); SVC.es = null; }
  const token = localStorage.getItem('phn_token');
  if (!token || typeof EventSource === 'undefined') return;
  SVC.esLoc = loc;
  const es = new EventSource(`/api/visits/stream?token=${encodeURIComponent(token)}${loc ? `&location_id=${encodeURIComponent(loc)}` : ''}`);
  SVC.es = es;
  setSvcLive('connecting');
  es.onopen = () => setSvcLive('live');
  es.onmessage = () => {
    setSvcLive('live');   // a message means the pipe is healthy
    clearTimeout(SVC.pushT);
    SVC.pushT = setTimeout(async () => {
      if (S.section !== 'service') return;
      if ($('modalHost').innerHTML) return;   // don't refresh out from under an open modal
      const y = window.scrollY; await renderService(); window.scrollTo(0, y);
    }, 150);   // coalesce bursts of events into one render
  };
  es.onerror = () => setSvcLive('off');   // EventSource auto-reconnects; poll is the backstop
}
const SVC_STAGES = [
  ['waiting', 'Waitlist', '#6d28d9'],
  ['seated', 'Seated', '#2b5bd7'],
  ['in_service', 'In service', '#0e7490'],
  ['paying', 'Paying', '#b4630b'],
  ['done', 'Done', '#6b7280'],
];
const svcLocName = (id) => { const l = (S.locations || []).find(x => String(x.id) === String(id)); return l ? l.name.replace(/^Pho Ha Noi\s*[—-]\s*/, '') : ''; };

async function renderService() {
  const seesAll = roleScopeOf(S.user.role) === 'all';
  if (!seesAll) SVC.loc = String(S.user.location_id);
  else if (SVC.loc === null) SVC.loc = 'all';
  const board = $('svcBoard'); if (board) SVC.scroll = board.scrollLeft;   // keep scroll across refresh

  const single = SVC.loc && SVC.loc !== 'all';
  const q = '/visits?' + (single ? `location_id=${SVC.loc}&` : '') + 'include=done';
  let data, report, wlActive;
  try {
    [data, report, wlActive] = await Promise.all([
      api(q), api('/visits/reports/servers' + (single ? `?location_id=${SVC.loc}` : '')),
      api('/waitlistfeed/active' + (single ? `?location_id=${SVC.loc}` : '')).catch(() => ({ parties: [], _err: true })),
    ]);
  } catch (e) { $('view').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  SVC.byId = {}; SVC_STAGES.forEach(([k]) => (data.lists[k] || []).forEach(v => SVC.byId[v.id] = v));

  const sm = data.summary;
  const due = (data.lists.in_service || []).filter(v => v.check_due);
  const locSelect = seesAll
    ? `<select id="svcLocSel">${['all', ...(S.locations || []).map(l => String(l.id))].map(v => `<option value="${v}" ${v === SVC.loc ? 'selected' : ''}>${v === 'all' ? 'All locations' : esc(svcLocName(v))}</option>`).join('')}</select>`
    : `<span class="badge blue">${esc(svcLocName(SVC.loc))}</span>`;

  const cols = SVC_STAGES.map(([k, label, color]) => {
    const items = data.lists[k] || [];
    return `<div class="svc-col" style="--sc:${color}">
      <div class="svc-col-head"><span class="svc-dot" style="background:${color}"></span>${label}<span class="svc-n">${items.length}</span></div>
      <div class="svc-col-body">${items.map(v => svcCard(v, k)).join('') || '<div class="svc-empty">—</div>'}</div>
    </div>`;
  }).join('');

  // Active-waitlist view: the Front Desk queue (from the Waitlist app), longest wait
  // first. waited = minutes since the party joined.
  const nowMs = Date.now();
  const waitMins = (iso) => { const t = Date.parse(String(iso).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(iso || '') ? '' : 'Z')); return Number.isFinite(t) ? Math.max(0, Math.round((nowMs - t) / 60000)) : 0; };
  const waiting = (wlActive.parties || []).map(p => ({ ...p, waited_min: waitMins(p.created_at) })).sort((a, b) => b.waited_min - a.waited_min);
  const srcLabel = (v) => v.source === 'kiosk' || v.source === 'self' ? '📱 Self check-in' : v.source === 'walkin' ? '🚶 Walk-in' : '🧑‍💼 Staff-added';
  const tabs = `<div class="svc-tabs">
      <button class="svc-tab ${SVC.view === 'waitlist' ? '' : 'active'}" data-svcview="board">🛎️ Live board</button>
      <button class="svc-tab ${SVC.view === 'waitlist' ? 'active' : ''}" data-svcview="waitlist">⏳ Active waitlist${waiting.length ? ` <span class="svc-tab-n">${waiting.length}</span>` : ''}</button>
    </div>`;
  const boardMid = `
    <div class="svc-kpis">
      <div class="card"><div class="label">Waiting</div><div class="value">${sm.waiting}</div></div>
      <div class="card"><div class="label">Seated</div><div class="value">${sm.seated}</div></div>
      <div class="card"><div class="label">In service</div><div class="value">${sm.in_service}</div></div>
      <div class="card"><div class="label">Paying</div><div class="value">${sm.paying}</div></div>
      <div class="card"><div class="label">Checks due</div><div class="value${sm.checks_due ? ' bad' : ''}">${sm.checks_due || 0}</div></div>
      ${sm.help ? `<div class="card"><div class="label">Needs help</div><div class="value bad">🚩 ${sm.help}</div></div>` : ''}
      ${sm.to_bus ? `<div class="card"><div class="label">To bus</div><div class="value warn">🧹 ${sm.to_bus}</div></div>` : ''}
      <div class="card"><div class="label">Staff walk-ins today</div><div class="value">🚶 ${sm.walkins_today || 0}</div></div>
    </div>
    ${due.length ? `<div class="svc-due"><strong>⏰ Check now:</strong> ${due.map(v => `<button class="chip-due" data-act="check" data-vid="${v.id}" title="Log a check">${esc(v.table_label || '?')}${v.server_name ? ' · ' + esc(v.server_name) : ''} <span class="chip-due-x">✓</span></button>`).join('')}</div>` : ''}
    ${(data.needs_help || []).length ? `<div class="svc-due help"><strong>🚩 Needs help:</strong> ${data.needs_help.map(v => `<button class="chip-due" data-act="unhelp" data-vid="${v.id}" title="Resolve">${esc(v.table_label ? 'T' + v.table_label : v.guest_name || '?')}${v.server_name ? ' · ' + esc(v.server_name) : ''} <span class="chip-due-x">✓</span></button>`).join('')}</div>` : ''}
    ${(data.to_bus || []).length ? `<div class="svc-due bus"><strong>🧹 To bus:</strong> ${data.to_bus.map(v => `<button class="chip-due" data-act="unbus" data-vid="${v.id}" title="Mark bussed">T${esc(v.table_label || '?')} <span class="chip-due-x">✓</span></button>`).join('')}</div>` : ''}
    <div class="svc-board" id="svcBoard">${cols}</div>
    <div class="svc-report">
      <h3>Servers today${single ? '' : ' — all locations'}</h3>
      ${report.servers.length ? `<div class="table-wrap"><table><thead><tr><th>Server</th><th class="num">Tables</th><th class="num">Guests</th><th class="num">Checks</th><th class="num">Avg service</th><th class="num">Tips</th></tr></thead><tbody>
        ${report.servers.map(s => `<tr><td><strong>${esc(s.server_name || '—')}</strong></td><td class="num">${s.tables_served}</td><td class="num">${s.guests_served || 0}</td><td class="num">${s.checks_done || 0}</td><td class="num">${s.avg_service_min != null ? s.avg_service_min + 'm' : '—'}</td><td class="num">$${(s.tips_total || 0).toFixed(2)}</td></tr>`).join('')}
      </tbody></table></div>` : '<div class="empty">No servers have picked up tables yet.</div>'}
    </div>`;
  const waitMid = `
    <div class="svc-kpis">
      <div class="card"><div class="label">Parties waiting</div><div class="value">${waiting.length}</div></div>
      <div class="card"><div class="label">Guests waiting</div><div class="value">${waiting.reduce((t, v) => t + (v.party_size || 0), 0)}</div></div>
      ${waiting.length ? `<div class="card"><div class="label">Longest wait</div><div class="value${(waiting[0].waited_min || 0) >= 20 ? ' warn' : ''}">${waiting[0].waited_min || 0}m</div></div>` : ''}
    </div>
    <div class="section"><h3>Active waitlist${single ? '' : ' — all locations'} <span style="font-weight:400;color:var(--muted);font-size:.82rem">— Front Desk queue</span></h3>
      ${wlActive._err ? '<div class="empty">Could not reach the Waitlist app right now.</div>' : waiting.length ? `<div class="table-wrap"><table class="wl-table"><thead><tr><th>#</th><th>Guest</th><th class="num">Party</th><th class="num">Waited</th><th class="num">Quoted</th><th>Phone</th><th>Source</th><th>Notified</th>${single ? '' : '<th>Location</th>'}</tr></thead>
        <tbody>${waiting.map((v, i) => `<tr class="${v.quoted_minutes && (v.waited_min || 0) >= v.quoted_minutes ? 'wl-over' : ''}">
          <td class="num">${i + 1}</td>
          <td><strong>${esc(v.guest_name || 'Guest')}</strong>${v.notes ? `<div class="svc-note">${esc(v.notes)}</div>` : ''}</td>
          <td class="num">${v.party_size}👤</td>
          <td class="num"><strong>${v.waited_min ?? 0}m</strong></td>
          <td class="num">${v.quoted_minutes ? v.quoted_minutes + 'm' : '—'}</td>
          <td>${v.phone ? esc(fmtPhone(v.phone)) : '<span style="color:var(--muted)">—</span>'}${v.phone && !v.sms_consent ? ' <span class="badge gray" title="No SMS consent">no SMS</span>' : ''}</td>
          <td>${srcLabel(v)}</td>
          <td>${v.notified_at ? '✅ ' + (v.notify_count || 1) : (v.notify_count ? '✉️ ' + v.notify_count : '<span style="color:var(--muted)">—</span>')}</td>
          ${single ? '' : `<td>${esc(svcLocName(v.location_id))}</td>`}
        </tr>`).join('')}</tbody></table></div>` : '<div class="empty">No one is waiting right now. 🎉</div>'}
    </div>`;
  $('view').innerHTML = `
    <div class="svc-top">
      <div class="svc-loc">${locSelect}</div>
      ${tabs}
      <span id="svcLive" class="live-badge" data-state="${SVC.live}" title="Real-time push connection">${LIVE_LABEL[SVC.live] || ''}</span>
      <button class="btn sm ghost" id="svcRefresh">↻ Refresh</button>
    </div>
    ${SVC.view === 'waitlist' ? waitMid : boardMid}`;

  const bd = $('svcBoard'); if (bd) bd.scrollLeft = SVC.scroll;
  if (seesAll) $('svcLocSel').onchange = (e) => { SVC.loc = e.target.value; SVC.scroll = 0; renderService(); };
  $('view').querySelectorAll('[data-svcview]').forEach(b => b.onclick = () => { SVC.view = b.dataset.svcview; SVC.scroll = 0; renderService(); });
  $('svcRefresh').onclick = () => renderService();
  $('view').querySelectorAll('[data-act]').forEach(b => b.onclick = () => svcAction(b.dataset.act, parseInt(b.dataset.vid, 10)));

  setupServiceStream();   // sub-second push for this scope

  if (SVC.timer) clearInterval(SVC.timer);
  SVC.timer = setInterval(async () => {
    if (S.section !== 'service') { clearInterval(SVC.timer); SVC.timer = null; return; }
    if ($('modalHost').innerHTML) return;   // don't refresh out from under an open modal
    const y = window.scrollY; await renderService(); window.scrollTo(0, y);   // keep the view steady
  }, 5000);   // fast refresh: a new waitlist guest (joined in the Front Desk app) isn't pushed to this
             // app's visit stream, so this poll is what surfaces them here — keep it to a few seconds
}

function svcCard(v, stage) {
  const loc = SVC.loc === 'all' ? `<span class="svc-loc-tag">${esc(svcLocName(v.location_id))}</span>` : '';
  const flags = `${v.help_flag ? '<span class="svc-cflag" title="Called for help">🚩</span>' : ''}${v.bus_flag ? '<span class="svc-cflag" title="Ready to bus">🧹</span>' : ''}`;
  // Flag walk-ins on every stage (a Front-Desk walk-in is seated straight away,
  // so it would otherwise be indistinguishable from a seated waitlist guest).
  const walkTag = v.source === 'walkin' ? '<span class="svc-src walk">🚶 walk-in</span>' : '';
  const who = `<div class="svc-guest">${esc(v.guest_name || 'Guest')} <span class="svc-party">·&nbsp;${v.party_size}👤</span>${walkTag}${flags}${loc}</div>`;
  const note = v.notes ? `<div class="svc-note">${esc(v.notes)}</div>` : '';
  const tbl = v.table_label ? `<span class="svc-tbl">T${esc(v.table_label)}</span>` : '';
  const A = (act, label, cls) => `<button class="btn xs ${cls || 'ghost'}" data-act="${act}" data-vid="${v.id}">${label}</button>`;
  let meta = '', actions = '';
  if (stage === 'waiting') {
    meta = `<div class="svc-meta">waited ${v.waited_min ?? 0}m${v.quoted_minutes ? ` · quoted ${v.quoted_minutes}m` : ''}</div>`;
    actions = A('seat', 'Seat', '') + A('cancel', 'Left');
  } else if (stage === 'seated') {
    meta = `<div class="svc-meta">${tbl} · seated ${v.seated_min_ago ?? 0}m ago${v.server_name ? ' · ' + esc(v.server_name) : ' · <em>no server</em>'}</div>`;
    actions = A('assign', v.server_name ? 'Reassign' : 'Assign server', '') + A('transfer', 'Move') + A('cancel', 'Left');
  } else if (stage === 'in_service') {
    const dueCls = v.check_due ? ' due' : '';
    const chk = v.minutes_to_check != null ? (v.check_due ? `check overdue ${Math.abs(v.minutes_to_check)}m` : `check in ${v.minutes_to_check}m`) : '';
    meta = `<div class="svc-meta${dueCls}">${tbl} · ${esc(v.server_name || '—')} · ${chk} <span class="svc-int">(${v.check_interval_min || 10}m)</span></div>`;
    actions = A('check', '✓ Check', v.check_due ? 'warn' : '') + A('pay', 'To pay') + A('interval', '⏱') + A('transfer', 'Move');
  } else if (stage === 'paying') {
    meta = `<div class="svc-meta">${tbl} · ${esc(v.server_name || '—')}</div>`;
    actions = A('done', '✓ Done', 'ok') + A('assign', 'Server');
  } else {
    meta = `<div class="svc-meta">${tbl || ''} ${v.server_name ? '· ' + esc(v.server_name) : ''} · done</div>`;
  }
  return `<div class="svc-card${stage === 'in_service' && v.check_due ? ' card-due' : ''}">${who}${meta}${note}${actions ? `<div class="svc-actions">${actions}</div>` : ''}</div>`;
}

async function svcAction(act, vid) {
  const v = SVC.byId[vid]; if (!v && !['check', 'unhelp', 'unbus'].includes(act)) return;
  const put = async (path, body) => { await api(`/visits/${vid}/${path}`, { method: 'PUT', body: JSON.stringify(body || {}) }); renderService(); };
  if (act === 'unhelp') { await api(`/visits/${vid}/help`, { method: 'PUT', body: JSON.stringify({ on: false }) }); toast('Help resolved'); return renderService(); }
  if (act === 'unbus') { await api(`/visits/${vid}/bus`, { method: 'PUT', body: JSON.stringify({ on: false }) }); toast('Marked bussed'); return renderService(); }
  if (act === 'check') { await api(`/visits/${vid}/check`, { method: 'PUT', body: '{}' }); toast('Checked'); return renderService(); }
  if (act === 'pay') return put('pay');
  if (act === 'done') { await api(`/visits/${vid}/done`, { method: 'PUT', body: '{}' }); toast('Table freed'); return renderService(); }
  if (act === 'cancel') return modal(`Remove ${v.guest_name || 'this party'}?`, [], async () => { await put('cancel', { reason: 'left' }); }, 'Remove');
  if (act === 'seat') return svcSeatModal(v);
  if (act === 'assign') return svcAssignModal(v);
  if (act === 'transfer') return svcTransferModal(v);
  if (act === 'interval') return svcIntervalModal(v);
}

// Available tables at a location (from the floor plan).
async function svcFreeTables(locId) {
  const fp = await api('/floorplan?location_id=' + locId);
  return fp.areas.flatMap(a => a.tables).filter(t => t.status === 'available').map(t => ({ value: t.id, label: `T${t.label} (${t.seats} seats)` }));
}
const INTERVAL_OPTS = [{ value: 5, label: 'Check every 5 min' }, { value: 10, label: 'Check every 10 min' }, { value: 20, label: 'Check every 20 min' }];

async function svcSeatModal(v) {
  let tables; try { tables = await svcFreeTables(v.location_id); } catch (e) { return toast(e.message, true); }
  if (!tables.length) return toast('No open tables right now.', true);
  modal(`Seat ${v.guest_name || 'guest'} (${v.party_size})`, [
    { key: 'table_id', label: 'Table', type: 'select', options: tables, value: tables[0].value },
    { key: 'check_interval_min', label: 'Check window', type: 'select', options: INTERVAL_OPTS, value: 10 },
  ], async (vals) => { await api(`/visits/${v.id}/seat`, { method: 'PUT', body: JSON.stringify(vals) }); toast('Seated'); renderService(); }, 'Seat');
}
async function svcAssignModal(v) {
  let d; try { d = await api('/visits?location_id=' + v.location_id); } catch (e) { return toast(e.message, true); }
  if (!d.servers.length) return toast('No servers on staff at this location.', true);
  modal(`Assign server — ${v.guest_name || 'table ' + (v.table_label || '')}`, [
    { key: 'server_id', label: 'Server', type: 'select', options: d.servers.map(s => ({ value: s.id, label: s.name })), value: v.server_id || d.servers[0].id },
  ], async (vals) => {
    const s = d.servers.find(x => String(x.id) === String(vals.server_id));
    await api(`/visits/${v.id}/assign`, { method: 'PUT', body: JSON.stringify({ server_id: s.id, server_name: s.name }) });
    toast('Server assigned'); renderService();
  }, 'Assign');
}
async function svcTransferModal(v) {
  let tables; try { tables = await svcFreeTables(v.location_id); } catch (e) { return toast(e.message, true); }
  if (!tables.length) return toast('No open tables to move to.', true);
  modal(`Move ${v.guest_name || 'party'} to another table`, [
    { key: 'table_id', label: 'New table', type: 'select', options: tables, value: tables[0].value },
  ], async (vals) => { await api(`/visits/${v.id}/transfer`, { method: 'PUT', body: JSON.stringify(vals) }); toast('Moved'); renderService(); }, 'Move');
}
async function svcIntervalModal(v) {
  modal(`Check window — table ${v.table_label || ''}`, [
    { key: 'check_interval_min', label: 'How often to check', type: 'select', options: INTERVAL_OPTS, value: v.check_interval_min || 10 },
  ], async (vals) => { await api(`/visits/${v.id}/interval`, { method: 'PUT', body: JSON.stringify(vals) }); toast('Check window updated'); renderService(); }, 'Save');
}

const TABS = [
  ['dashboard', 'Dashboard'], ['stock', 'Stock'], ['storage', 'Storage'], ['orders', 'Orders & Reorder'],
  ['transfers', 'Transfers'], ['lots', 'Lots & Expiry'], ['vendors', 'Vendors'],
  ['reports', 'Reports'], ['activity', 'Activity'], ['catalog', 'Glossary'], ['labelmaker', '🏷️ Label Maker'],
];
function renderTabs() {
  $('tabs').innerHTML = TABS.map(([k, l]) => `<button data-tab="${k}" class="${S.tab === k ? 'active' : ''}">${l}</button>`).join('');
  $('tabs').querySelectorAll('button').forEach(b => b.onclick = () => { S.tab = b.dataset.tab; renderTabs(); render(); });
}

// ── Render dispatch ────────────────────────────────────────────────────────
function render() {
  const v = $('view');
  v.innerHTML = '<div class="empty">Loading…</div>';
  ({ dashboard: renderDashboard, stock: renderStock, storage: renderStorage, glossary: renderGlossary, catalog: renderCatalog, labelmaker: renderLabelMaker, orders: renderOrders, transfers: renderTransfers,
     lots: renderLots, vendors: renderVendors, reports: renderReports, activity: renderActivity }[S.tab])();
}

function statusBadge(qty, min) {
  if (qty <= 0) return '<span class="badge out">OUT</span>';
  if (min && qty <= min) return '<span class="badge low">LOW</span>';
  return '<span class="badge ok">OK</span>';
}

// ── Barcode scanner (hardware scanner → resolve / receive / link / create) ──────
// Reuses retail UPC/EAN barcodes: scan a product, and it resolves to the item at the
// active location (or the Central Kitchen). Unknown codes → look up a name (Open Food
// Facts) and create or link. The default input is a USB/Bluetooth barcode scanner
// (keyboard-wedge) typing into the auto-focused field. If the Inateck scanner isn't handy,
// a "Turn on Phone Scanner" button opens the camera as an emergency fallback (below).
function invRefresh() { if (S.section === 'central') renderCentral(); else if (S.section === 'warehouse') renderWarehouse(); else if (S.section === 'distribution') renderDistribution(); else if (S.section === 'inventory') render(); }

// ── Emergency phone-camera scanner (opt-in) ─────────────────────────────────────
// The team scans with the Inateck hardware scanner; but if it's not handy, a staffer taps
// "Turn on Phone Scanner" to decode with the device camera. The html5-qrcode library is
// LAZY-LOADED here (only when the camera is actually turned on) so the hardware path never
// pays its ~375 KB cost and the service-worker install stays light.
let _barcodeLibP = null;
// Lazy-load the (vendored, offline-safe) barcode GENERATOR used by the Label Maker.
function loadBarcodeLib() {
  if (window.JsBarcode) return Promise.resolve();
  if (!_barcodeLibP) _barcodeLibP = new Promise((res, rej) => { const s = document.createElement('script'); s.src = '/JsBarcode.all.min.js'; s.onload = res; s.onerror = () => { _barcodeLibP = null; rej(new Error('Barcode library failed to load — check your connection.')); }; document.head.appendChild(s); });
  return _barcodeLibP;
}
let _scanLibP = null;
function loadScanLib() {
  if (window.Html5Qrcode) return Promise.resolve();
  if (!_scanLibP) _scanLibP = new Promise((res, rej) => { const s = document.createElement('script'); s.src = '/html5-qrcode.min.js'; s.onload = res; s.onerror = () => { _scanLibP = null; rej(new Error('Scanner library failed to load — check your connection.')); }; document.head.appendChild(s); });
  return _scanLibP;
}
const scanFormats = () => (window.Html5QrcodeSupportedFormats ? [Html5QrcodeSupportedFormats.UPC_A, Html5QrcodeSupportedFormats.UPC_E, Html5QrcodeSupportedFormats.EAN_13, Html5QrcodeSupportedFormats.EAN_8, Html5QrcodeSupportedFormats.CODE_128, Html5QrcodeSupportedFormats.CODE_39, Html5QrcodeSupportedFormats.QR_CODE] : undefined);
// The markup a scan-card needs for the camera fallback: a hidden viewfinder + a toggle button.
// Dropped into the card so every scan surface (console, staff app) shares one implementation.
const PHONE_SCAN_HTML = `<div id="scanReader" class="scan-reader" hidden><div class="scan-win" aria-hidden="true"></div></div>
  <button class="btn sm ghost scan-cam-btn" data-camtoggle>📷 Turn on Phone Scanner</button>`;
// Wire the camera fallback into an open scan overlay. `onCode` is the surface's existing code handler;
// `msg` is the #scanMsg element. Returns { stop, pause, resume, isOn } — the surface pauses the camera
// while a scan is processed (so it doesn't re-fire) and stops it on close.
function attachPhoneScan(host, onCode, msg) {
  const card = host.querySelector('.scan-card');
  const btn = host.querySelector('[data-camtoggle]');
  const reader = host.querySelector('#scanReader');
  if (!btn || !reader) return { stop() {}, pause() {}, resume() {}, isOn: () => false };
  let qr = null, on = false, starting = false;
  const setLabel = (t) => { btn.textContent = t; };
  async function start() {
    if (on || starting) return;
    starting = true; setLabel('📷 Starting camera…');
    try {
      await loadScanLib();
      reader.hidden = false; card.classList.add('cam-on');
      qr = new Html5Qrcode('scanReader', { formatsToSupport: scanFormats(), verbose: false });
      // Full-frame decode (no qrbox) so long linear GS1-128 case labels fit; plain environment
      // camera with NO width/height ideal constraints (those broke camera-open on iOS).
      await qr.start({ facingMode: 'environment' }, { fps: 10 }, (code) => onCode(code), () => { /* per-frame no-op */ });
      on = true; starting = false; setLabel('📷 Turn off Phone Scanner');
      if (msg) msg.textContent = 'Point the scan window at a barcode.';
    } catch (e) {
      starting = false; reader.hidden = true; card.classList.remove('cam-on');
      try { if (qr) qr.clear(); } catch { /* ignore */ } qr = null;
      setLabel('📷 Turn on Phone Scanner');
      if (msg) msg.innerHTML = `📷 Camera unavailable (${esc((e && e.message) || 'no access')}). Use your scanner or type a code below.`;
    }
  }
  async function stop() {
    on = false;
    if (!qr) { reader.hidden = true; card.classList.remove('cam-on'); setLabel('📷 Turn on Phone Scanner'); return; }
    try { if (qr.getState && qr.getState() === 2) await qr.stop(); } catch { /* not scanning */ }
    try { qr.clear(); } catch { /* ignore */ }
    qr = null; reader.hidden = true; card.classList.remove('cam-on'); setLabel('📷 Turn on Phone Scanner');
  }
  btn.onclick = () => (on ? stop() : start());
  return { stop, pause: async () => { try { if (qr && on) await qr.pause(true); } catch { /* ignore */ } }, resume: () => { try { if (qr && on) qr.resume(); } catch { /* ignore */ } }, isOn: () => on };
}

async function openScanner(opts) {
  // Every location can Receive, Transfer, Check Inventory and Use (consume) stock. The Warehouse &
  // Central Kitchen (distribution hubs) additionally get Shipping (fulfill store orders) — they're
  // the only ones with orders to fulfil.
  const isDist = (S.section === 'central' || S.section === 'warehouse' || S.section === 'distribution');
  const MODES = isDist
    ? [['receive', '📥 Receiving'], ['ship', '📤 Shipping'], ['pickup', '🛍️ Picking up'], ['transfer', '🔁 Transferring'], ['check', '📋 Checking Inventory'], ['use', '🍳 Use']]
    : [['receive', '📥 Receiving'], ['transfer', '🔁 Transferring'], ['check', '📋 Checking Inventory'], ['use', '🍳 Use']];
  const modesHtml = MODES.map((m, i) => `<button class="btn sm${i ? ' ghost' : ''}" data-mode="${m[0]}">${m[1]}</button>`).join('');
  const host = document.createElement('div'); host.className = 'scan-overlay';
  host.innerHTML = `<div class="scan-card">
    <div class="scan-head"><strong>📠 Scan</strong><button class="btn sm ghost" data-x>✕ Close</button></div>
    <div class="scan-modes">${modesHtml}</div>
    <div id="shipBar" class="ship-bar" hidden></div>
    <div id="scanReader" class="scan-reader" hidden><div class="scan-win" aria-hidden="true"></div></div>
    <div id="scanMsg" class="scan-msg">📠 Ready — scan a barcode with your scanner.</div>
    <div id="scanPanel"></div>
    <div class="scan-manual"><input id="scanManual" placeholder="📠 Scan with your scanner — or type a code" inputmode="numeric" autocomplete="off"><button class="btn sm" id="scanManualGo">Go</button></div>
    <button class="btn sm ghost scan-cam-btn" data-camtoggle>📷 Turn on Phone Scanner</button>
  </div>`;
  document.body.appendChild(host);
  // A USB/Bluetooth barcode scanner is a keyboard-wedge: it types the code + Enter. Keep this field
  // focused so scans land here hands-free (laptop, phone or tablet). The 📷 button is the camera fallback.
  const focusManual = () => { const m = $('scanManual'); if (m) { try { m.focus(); } catch { /* ignore */ } } };
  setTimeout(focusManual, 60);
  let busy = false, mode = 'receive', shipStore = null, cam = null;   // shipStore = the order (store) being filled; cam = phone-scanner controller
  const close = () => { if (cam) cam.stop(); host.remove(); if (opts && opts.onClose) { try { opts.onClose(); } catch { /* ignore */ } } };
  host.querySelector('[data-x]').onclick = close;
  const shipTo = () => { const s = $('shipTo'); return s ? s.value : ''; };
  const shipToName = () => { const s = $('shipTo'); return s && s.selectedOptions[0] ? s.selectedOptions[0].textContent : ''; };
  // ── Shipping = fulfil store orders from this hub: show the order queue, tap a store, then scan ──
  const isPickup = () => mode === 'pickup';
  async function renderShipQueue() {
    const box = $('shipBar'); if (!box || (mode !== 'ship' && mode !== 'pickup')) return;
    if (shipStore) return renderShipStore();
    box.innerHTML = '<div class="muted" style="font-size:.85rem">Loading orders…</div>';
    let d; try { d = await api('/distribution/ship-queue?source_location_id=' + invLoc()); }
    catch (e) { box.innerHTML = `<div class="scan-err">${esc(e.message)}</div>`; return; }
    const ords = d.orders || [];
    box.innerHTML = `<div class="ship-ord-h">📦 Orders ${isPickup() ? 'to pick up at' : 'waiting to ship from'} <strong>${esc(invName())}</strong></div>`
      + (ords.length ? `<div class="ship-queue">${ords.map(o => `<button class="ship-ord pick" data-store="${o.store_id}" data-name="${esc(o.store_name)}"><span>${esc(shortLoc(o.store_name))}</span><span class="mono">${o.lines} item${o.lines === 1 ? '' : 's'}${o.started ? ' · started' : ''} ›</span></button>`).join('')}</div>`
        : '<div class="muted" style="font-size:.85rem">No orders waiting to ship right now. ✅</div>');
    box.querySelectorAll('[data-store]').forEach(b => b.onclick = () => { shipStore = { id: b.dataset.store, name: b.dataset.name }; renderShipStore(); });
  }
  async function renderShipStore() {
    const box = $('shipBar'); if (!box || !shipStore) return;
    box.innerHTML = '<div class="muted" style="font-size:.85rem">Loading order…</div>';
    let d; try { d = await api(`/distribution/ship-queue/${shipStore.id}?source_location_id=${invLoc()}`); }
    catch (e) { box.innerHTML = `<div class="scan-err">${esc(e.message)}</div>`; return; }
    const lines = d.lines || [];
    box.innerHTML = `<div class="ship-ord-h"><button class="btn sm ghost" id="shipBack">← Orders</button> &nbsp;${isPickup() ? '🛍️' : '📤'} <strong>${esc(shortLoc(shipStore.name))}</strong> — scan items to ${isPickup() ? 'pick up' : 'ship'}</div>`
      + (lines.length ? `<div class="ship-queue">${lines.map(o => `<div class="ship-ord${o.remaining <= 0.0005 ? ' done' : ''}"><span>${esc(o.item_name)}</span><span class="mono">${numf(o.shipped_qty)} shipped / ${numf(o.requested_qty)} ordered ${esc(o.unit || '')}${o.shipped_qty > o.requested_qty + 0.0005 ? ' · over' : ''}${o.on_hand <= 0.0005 ? ' · ⚠ none here' : ''}</span></div>`).join('')}</div>`
        : '<div class="muted" style="font-size:.85rem">This order is fully shipped. ✅ <span>Pick another order above.</span></div>');
    const bk = $('shipBack'); if (bk) bk.onclick = () => { shipStore = null; renderShipQueue(); };
  }
  const refreshShip = () => { if (mode === 'ship' || mode === 'pickup') { if (shipStore) renderShipStore(); else renderShipQueue(); } };
  async function setMode(m) {
    mode = m;
    host.querySelectorAll('[data-mode]').forEach(b => b.className = 'btn sm' + (b.dataset.mode === m ? '' : ' ghost'));
    const wantsBar = (m === 'ship' || m === 'pickup' || m === 'transfer');
    $('shipBar').hidden = !wantsBar;
    $('shipBar').dataset.loaded = '';   // the bar's contents differ per mode, so rebuild on each switch
    $('scanMsg').textContent = m === 'ship' ? 'Pick an order below, then scan the items to ship.'
      : m === 'pickup' ? 'Pick an order below, then scan the items the store is picking up.'
      : m === 'transfer' ? 'Choose a destination, then scan to transfer stock there.'
      : m === 'check' ? 'Scan an item to see stock across all locations.'
      : m === 'use' ? 'Scan an item to record stock used here.'
      : '📠 Ready — scan a barcode with your scanner.';
    if (m === 'ship' || m === 'pickup') {
      await renderShipQueue();   // the order queue; tap a store to start scanning its items
    } else if (m === 'transfer') {
      let tgts = []; try { tgts = await api('/inventory/ship/targets?from_location_id=' + invLoc()); } catch { /* ignore */ }
      $('shipBar').innerHTML = `<label class="ship-lbl" id="shipLbl">Transfer from <strong>${esc(invName())}</strong> to</label>
        <select id="shipTo"><option value="">— choose destination —</option>${tgts.map(t => `<option value="${t.id}">${esc(shortLoc(t.name))}${t.type === 'central_kitchen' ? ' (CK)' : t.type === 'warehouse' ? ' (WH)' : ''}</option>`).join('')}</select>`;
    }
  }
  host.querySelectorAll('[data-mode]').forEach(b => b.onclick = () => setMode(b.dataset.mode));
  const onCode = async (code) => {
    if (busy) return; busy = true;
    if (cam) await cam.pause();   // freeze the camera (if on) while we process this scan
    try { navigator.vibrate && navigator.vibrate(50); } catch { /* ignore */ }
    $('scanMsg').textContent = 'Scanned: ' + code;
    const done = () => { busy = false; $('scanPanel').innerHTML = ''; $('scanMsg').textContent = (mode === 'ship' || mode === 'pickup') ? (shipStore ? `Scan the next item to ${mode === 'pickup' ? 'pick up' : 'ship'}.` : 'Pick an order below, then scan its items.') : mode === 'transfer' ? 'Scan the next item to transfer.' : (mode === 'check' ? 'Scan another item to check.' : mode === 'use' ? 'Scan another item to record use.' : '📠 Ready — scan the next barcode.'); if (cam) cam.resume(); focusManual(); };
    if (mode === 'ship' || mode === 'pickup') await handleShipOrder(code, $('scanPanel'), done, shipStore, invLoc(), refreshShip, mode === 'pickup');
    else if (mode === 'transfer') await handleShip(code, $('scanPanel'), done, shipTo(), shipToName(), null, 'Transfer');
    else if (mode === 'check') await handleCheck(code, $('scanPanel'), done);
    else if (mode === 'use') await handleUse(code, $('scanPanel'), done);
    else await handleScan(code, $('scanPanel'), done);
  };
  $('scanManualGo').onclick = () => { const el = $('scanManual'); const c = (el.value || '').trim(); el.value = ''; if (c) onCode(c); focusManual(); };
  $('scanManual').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('scanManualGo').click(); } };
  cam = attachPhoneScan(host, onCode, $('scanMsg'));   // emergency phone-camera fallback (opt-in button)
  // Pre-open in a specific mode — e.g. "📠 Scan to load" from a hub order detail opens Shipping with
  // the order's store already picked, so the operator can start scanning items onto the truck.
  if (opts && opts.mode) {
    if ((opts.mode === 'ship' || opts.mode === 'pickup') && opts.shipStore) shipStore = { id: String(opts.shipStore.id), name: opts.shipStore.name };
    await setMode(opts.mode);
    focusManual();
  }
}

// Resolve a scanned code → show the right action. Glossary-aware: a known item just adds
// (count, or WEIGHT for catch-weight items, with a serial-duplicate guard); a new barcode
// pre-fills a form from the Glossary/label and, on save, writes the item into the Glossary too.
// The item's Vietnamese + Spanish names from the Glossary, shown under the English name so
// Vietnamese- and Spanish-speaking staff recognize it on a scan. Renders nothing when unset.
function scanLangs(g) {
  if (!g) return '';
  const vi = (g.name_vi || '').trim(), es = (g.name_es || '').trim();
  const parts = [];
  if (vi) parts.push(`<span class="lang-tag">VI</span> ${esc(vi)}`);
  if (es) parts.push(`<span class="lang-tag">ES</span> ${esc(es)}`);
  return parts.length ? `<div class="scan-langs">${parts.join('<span class="lang-sep">·</span>')}</div>` : '';
}
// Where the item is stored (its shelf/section) — so staff know where to put it away or pick it.
function scanSection(it) { return it && it.section_name ? `<div class="scan-section">📍 Stored on <strong>${esc(it.section_name)}</strong></div>` : ''; }
// When a re-scanned item carries different box data (weight / dates / lot) than the last box on
// hand, show the difference so the operator reviews it before adding to the total (Req 3).
function boxDiffNote(r) {
  const p = r.parsed || {}, lb = r.last_box; if (!lb) return '';
  const diffs = [];
  if (p.weightLb != null && p.weightLb !== '' && lb.net_weight_lb != null && +p.weightLb !== +lb.net_weight_lb) diffs.push(`weight ${numf(lb.net_weight_lb)} → <strong>${numf(p.weightLb)}</strong> lb`);
  if (p.packDate && lb.pack_date && p.packDate !== lb.pack_date) diffs.push(`packed ${esc(lb.pack_date)} → <strong>${esc(p.packDate)}</strong>`);
  if (p.expiry && lb.expiry_date && p.expiry !== lb.expiry_date) diffs.push(`exp ${esc(lb.expiry_date)} → <strong>${esc(p.expiry)}</strong>`);
  if (p.lot && lb.lot_code && p.lot !== lb.lot_code) diffs.push(`lot ${esc(lb.lot_code)} → <strong>${esc(p.lot)}</strong>`);
  if (!diffs.length) return '';
  return `<div class="scan-diff">↔ Different from the last box — ${diffs.join(' · ')}. Review, then Add to the total.</div>`;
}

async function handleScan(code, panel, next, skipInbound) {
  panel.innerHTML = '<div class="muted">Looking up…</div>';
  let r; try { r = await api(invQ('/barcode/resolve/' + encodeURIComponent(code))); } catch (e) { panel.innerHTML = `<div class="scan-err">${esc(e.message)}</div>`; return; }
  const p = r.parsed || {};
  const key = r.code || code;                 // canonical GTIN the server resolved
  const packed = p.packDate || p.prodDate || '';
  const labelExpiry = p.expiry || packed || '';
  const labelLot = p.lot || '';
  const wt = p.weightLb || '';
  const qh = (p.qty != null && p.qty !== '') ? p.qty : '';   // count read off a PHN label (Q tag)
  // A GS1 case/meat label — or our own PHN label — carries real data; show what we read off it.
  const gs1 = (p.isGs1 || wt || qh !== '' || labelExpiry || labelLot || p.serial) ? `<div class="scan-gs1">🏷️ Label${qh !== '' ? ` · <strong>${numf(qh)} ct</strong>` : ''}${wt ? ` · <strong>${numf(wt)} lb</strong>` : ''}${packed ? ` · packed ${esc(packed)}` : ''}${p.expiry ? ` · exp ${esc(p.expiry)}` : ''}${labelLot ? ` · lot ${esc(labelLot)}` : ''}${p.serial ? ` · #${esc(p.serial)}` : ''}</div>` : '';
  // Order/transfer-aware receiving: if this item is on an open shipped order or in-transit transfer
  // to this location, receive it against that line (match qty → close) before any plain add.
  const inboundLines = (r.inbound ? [...(r.inbound.orders || []), ...(r.inbound.transfers || [])] : []);
  if (!skipInbound && inboundLines.length) {
    const name = (r.item && r.item.item_name) || (r.glossary && r.glossary.name) || key;
    const unit = (r.item && r.item.unit) || (inboundLines[0] && inboundLines[0].unit) || '';
    const cw = !!(r.item && r.item.is_catch_weight);
    const addNew = `<button class="btn ghost" id="riNew">Not on an order — add as new stock</button>`;
    const showOne = (L) => {
      const shipped = L.kind === 'order' ? L.shipped_qty : L.quantity;
      const dflt = (qh !== '' ? qh : (wt || L.remaining));
      panel.innerHTML = `<div class="scan-found">📦 <strong>${esc(name)}</strong> — incoming ${L.kind === 'order' ? 'order' : 'transfer'} from <strong>${esc(shortLoc(L.source_name || ''))}</strong>${gs1}
        <div class="muted" style="font-size:.85rem;margin:.3rem 0">${L.kind === 'order' ? `Ordered ${numf(L.requested_qty)} ${esc(unit)} · ` : ''}Shipped <strong>${numf(shipped)} ${esc(unit)}</strong> · received ${numf(L.received_qty)} · <strong>remaining ${numf(L.remaining)}</strong> — closes on an exact match</div>
        <div class="scan-act"><input id="riQty" type="number" value="${dflt}" min="0" step="any" placeholder="${cw ? 'weight received' : 'qty received'}"><button class="btn" id="riGo">📦 Receive</button></div>
        <div class="scan-act">${inboundLines.length > 1 ? '<button class="btn ghost" id="riBack">← Other lines</button>' : ''}${addNew}</div></div>`;
      $('riGo').onclick = async () => {
        const btn = $('riGo'); btn.disabled = true;
        const body = { location_id: invLoc(), code };
        body[L.kind === 'order' ? 'order_id' : 'transfer_id'] = L.id;
        if (cw) body.weight = $('riQty').value; else body.quantity = $('riQty').value;
        try {
          const rr = await api('/inventory/barcode/receive-inbound', { method: 'POST', body: JSON.stringify(body) });
          const o = rr.order || rr.transfer;
          toast(o.closed ? `✅ ${L.kind === 'order' ? 'Order' : 'Transfer'} received & closed` : (o.over ? `Received ${numf(rr.received)} — OVER what shipped; left open for review` : `Received ${numf(rr.received)} — ${numf(o.remaining)} still due (open)`));
          invRefresh(); next();
        } catch (e) { toast(e.message, true); btn.disabled = false; }
      };
      if ($('riBack')) $('riBack').onclick = showChooser;
      $('riNew').onclick = () => handleScan(code, panel, next, true);
    };
    const showChooser = () => {
      panel.innerHTML = `<div class="scan-found">📦 <strong>${esc(name)}</strong> — ${inboundLines.length} incoming lines for this location:
        <div class="ship-queue" style="margin:.5rem 0">${inboundLines.map((L, i) => `<button class="ship-ord pick" data-ri="${i}"><span>${L.kind === 'order' ? '📦 Order' : '🔁 Transfer'} from ${esc(shortLoc(L.source_name || ''))}</span><span class="mono">${numf(L.remaining)} ${esc(unit)} left</span></button>`).join('')}</div>${addNew}</div>`;
      panel.querySelectorAll('[data-ri]').forEach(b => b.onclick = () => showOne(inboundLines[+b.dataset.ri]));
      $('riNew').onclick = () => handleScan(code, panel, next, true);
    };
    return inboundLines.length === 1 ? showOne(inboundLines[0]) : showChooser();
  }
  if (r.in_stock) {
    const it = r.item;
    const cw = !!it.is_catch_weight;
    const qDflt = cw ? (wt || '') : (qh !== '' ? qh : (wt || 1));
    panel.innerHTML = `<div class="scan-found">✅ <strong>${esc(it.item_name)}</strong> <span class="muted">· on hand ${numf(it.quantity)} ${esc(it.unit)}${cw ? ' ⚖' : ''}${it.vendor_name ? ' · ' + esc(it.vendor_name) : ''}</span>${scanLangs(r.glossary)}${scanSection(it)}${gs1}${boxDiffNote(r)}
      <div class="scan-act"><input id="scQty" type="number" value="${qDflt}" min="0" step="any" placeholder="${cw ? 'net weight' : 'qty'}" title="${cw ? 'Net weight to add (' + esc(it.unit) + ')' : 'Quantity (' + esc(it.unit) + ')'}"><select id="scMode"><option value="in">${cw ? '➕ Add weight' : '➕ Add stock'}</option><option value="count">🔢 Set count</option></select><span class="scan-total" id="scTotal"></span></div>
      <div class="scan-act"><input id="scExp" type="date" title="Expiry / use-by (optional)" value="${esc(labelExpiry)}"><input id="scLot" placeholder="Lot / batch (optional)" value="${esc(labelLot)}"></div>
      <div class="scan-act"><input id="scCost" type="number" step="0.01" min="0" value="${it.unit_cost != null ? it.unit_cost : ''}" placeholder="unit cost" title="Unit cost — the price per ${esc(it.unit)} you paid THIS time. Kept as this purchase's cost layer; blank keeps the last price."><span class="muted" style="font-size:.82rem">$ / ${esc(it.unit)} this purchase</span></div>
      <div class="scan-act"><button class="btn" id="scGo">Apply</button><button class="btn ghost" id="scNext">Skip</button></div></div>`;
    const updTotal = () => { const q = parseFloat($('scQty').value) || 0; const mode = $('scMode').value; $('scTotal').textContent = mode === 'count' ? `= ${numf(q)} ${it.unit}` : `→ ${numf((+it.quantity || 0) + q)} ${it.unit}`; };
    $('scQty').oninput = updTotal; $('scMode').onchange = updTotal; updTotal();
    $('scGo').onclick = async () => {
      const btn = $('scGo'); if (btn.disabled) return; btn.disabled = true;
      const qv = $('scQty').value, m = $('scMode').value;
      try {
        if (m === 'count') {
          const body = { location_id: invLoc(), code: key, quantity: qv, mode: 'count', expiry_date: $('scExp').value || undefined, lot_code: $('scLot').value.trim() || undefined };
          const rr = await api('/inventory/barcode/scan', { method: 'POST', body: JSON.stringify(body) });
          toast(`${it.item_name} count → ${numf(rr.item.quantity)} ${esc(it.unit)}`);
        } else {
          // Send the RAW scanned code so the server recovers the full label (serial, pack/prod
          // dates, weight) for capture + the serial-duplicate guard; the fields below override it.
          const body = { location_id: invLoc(), code: code, expiry_date: $('scExp').value || undefined, lot_code: $('scLot').value.trim() || undefined, unit_cost: ($('scCost') && $('scCost').value !== '') ? $('scCost').value : undefined };
          if (cw) body.weight = qv; else body.quantity = qv;
          let rr = await api('/inventory/barcode/receive', { method: 'POST', body: JSON.stringify(body) });
          if (rr.duplicate) { if (!confirm(rr.message)) { btn.disabled = false; return; } rr = await api('/inventory/barcode/receive', { method: 'POST', body: JSON.stringify(Object.assign({}, body, { confirm: true })) }); }
          toast(`${it.item_name} → ${numf(rr.item.quantity)} ${esc(it.unit)}`);
        }
        invRefresh(); next();
      } catch (e) { toast(e.message, true); btn.disabled = false; }
    };
    $('scNext').onclick = next;
  } else {
    // New to stock. Show the add panel IMMEDIATELY; look the name up online in the BACKGROUND so
    // the form isn't blocked waiting on it. Nothing is written to the Glossary until you confirm
    // and add the item (so an unconfirmed scan never pollutes the Glossary).
    let g = r.glossary || null;
    let lookupPending = !g && !!code && !(p.isGs1 && p.weightLb) && !r.scale_code;
    const renderNote = () => {
      const el = $('niNote'); if (!el) return;
      el.innerHTML = (g && g.name) ? ` — in Glossary as <strong>${esc(g.name)}</strong>${g.size ? ` · <span class="muted">${esc(g.size)}</span>` : ''}`
        : (g && g._weighed) ? ` — <strong>weighed in-store item</strong>; name it below`
        : lookupPending ? ` <span class="muted">· 🔎 looking up name…</span>` : '';
    };
    panel.innerHTML = `<div class="scan-unknown">🆕 New to stock <span class="muted mono">${esc(key)}</span><span id="niNote"></span>${gs1}
      <div class="scan-tabs"><button class="btn sm" data-new>Add to stock + glossary</button><button class="btn sm ghost" data-link>Link to existing</button><button class="btn sm ghost" data-skip>Skip</button></div>
      <div id="scSub"></div></div>`;
    renderNote();
    panel.querySelector('[data-skip]').onclick = next;
    panel.querySelector('[data-new]').onclick = () => {
      const cwDefault = (g && g.is_catch_weight) ? '1' : ((wt && qh === '') ? '1' : '0');
      const unitDefault = (g && g.unit) || (wt && qh === '' ? 'lb' : 'each');
      const catDefault = (g && g.category) || 'Produce';
      $('scSub').innerHTML = `<div class="scan-form">
        <input id="niName" placeholder="Item name / description" value="${esc(g && g.name ? g.name : '')}">
        ${comboHTML('niCat', CATEGORY_OPTIONS, catDefault, 'Category')}
        ${comboHTML('niUnit', UOM_OPTIONS, unitDefault, 'Unit of measure')}
        <input id="niDesc" placeholder="Description (optional)" value="${esc(g && g.description ? g.description : '')}">
        <div class="scan-row"><label class="scan-lbl" style="flex:1">Catch-weight? <select id="niCW"><option value="0" ${cwDefault === '0' ? 'selected' : ''}>No — count</option><option value="1" ${cwDefault === '1' ? 'selected' : ''}>Yes — by weight</option></select></label></div>
        <div class="scan-row"><input id="niSku" placeholder="SKU (optional)"><input id="niCost" type="number" placeholder="Unit cost $" step="0.01" value="${g && g.default_unit_cost ? g.default_unit_cost : ''}"></div>
        <div class="scan-row"><input id="niQty" type="number" placeholder="Opening qty / weight" value="${qh !== '' ? qh : (wt || 0)}" step="any"><input id="niMin" type="number" placeholder="Reorder at (min)" step="any"><input id="niPar" type="number" placeholder="Par level" step="any"></div>
        <div class="scan-row"><input id="niExp" type="date" title="Expiry / use-by" value="${esc(labelExpiry)}"><input id="niLot" placeholder="Lot / batch" value="${esc(labelLot)}"></div>
        <div class="scan-row"><input id="niShelf" list="niShelfList" placeholder="Shelf / Section (optional)"></div><datalist id="niShelfList"></datalist>
        <div class="scan-row"><input id="niVendor" list="niVendorList" placeholder="Supplier / vendor"><input id="niVCode" placeholder="Supplier item code"></div><datalist id="niVendorList"></datalist>
        <label class="scan-lbl" style="display:flex;align-items:center;gap:.4rem;margin:.3rem 0"><input type="checkbox" id="niGloss" checked> Also save to the Glossary (all locations)</label>
        <button class="btn" id="niSave">✓ Confirm &amp; add to stock</button></div>`;
      comboWire($('scSub'));
      api(invQ('/vendors')).then(vs => { const dl = $('niVendorList'); if (dl) dl.innerHTML = (vs || []).map(v => `<option value="${esc(v.name)}">`).join(''); }).catch(() => {});
      api(invQ('/sections')).then(ss => { const dl = $('niShelfList'); if (dl) dl.innerHTML = (ss || []).map(s => `<option value="${esc(s.name)}">`).join(''); }).catch(() => {});
      $('niSave').onclick = async () => {
        const name = ($('niName').value || '').trim(); if (!name) return toast('Enter an item name', true);
        const cw = $('niCW').value === '1';
        const amt = $('niQty').value;
        const body = { location_id: invLoc(), barcode: code, item_name: name, category: comboVal('niCat') || 'Other', unit: comboVal('niUnit') || (cw ? 'lb' : 'each'),
          description: $('niDesc').value.trim() || undefined, is_catch_weight: cw ? 1 : 0, sku: $('niSku').value.trim() || undefined,
          unit_cost: $('niCost').value || 0, min_quantity: $('niMin').value || 0, par_level: $('niPar').value || undefined,
          expiry_date: $('niExp').value || undefined, lot_code: $('niLot').value.trim() || undefined,
          section_name: $('niShelf').value.trim() || undefined,
          vendor_name: $('niVendor').value.trim() || undefined, vendor_code: $('niVCode').value.trim() || undefined,
          scale_code: r.scale_code || undefined, save_to_glossary: $('niGloss').checked };
        if (cw) body.weight = amt; else body.quantity = amt;
        try { const rr = await api('/inventory/barcode/create', { method: 'POST', body: JSON.stringify(body) }); toast(`Added ${name}${$('niGloss').checked ? ' · glossary updated' : ''}`); invRefresh(); next(); } catch (e) { toast(e.message, true); }
      };
    };
    if (lookupPending) {
      api('/inventory/lookup/' + encodeURIComponent(code)).then(look => {
        if (look && look.found) {
          g = { name: look.name, category: look.category, unit: look.unit, description: look.description, default_unit_cost: look.default_unit_cost || look.price, is_catch_weight: look.is_catch_weight, size: look.size };
          const nn = $('niName'); if (nn && !nn.value.trim()) nn.value = look.name;
          const nd = $('niDesc'); if (nd && !nd.value.trim() && look.description) nd.value = look.description;
          const nc = $('niCost'); if (nc && !nc.value && (look.default_unit_cost || look.price)) nc.value = look.default_unit_cost || look.price;
        } else if (look && look.weighed) { g = { _weighed: true, default_unit_cost: look.price }; }
        lookupPending = false; renderNote();
      }).catch(() => { lookupPending = false; renderNote(); });
    }
    panel.querySelector('[data-link]').onclick = async () => {
      $('scSub').innerHTML = '<div class="muted">Loading items…</div>';
      let items = []; try { items = await api(invQ('/')); } catch { /* ignore */ }
      $('scSub').innerHTML = `<div class="scan-form"><select id="niItem">${items.map(i => `<option value="${i.id}">${esc(i.item_name)}</option>`).join('')}</select><button class="btn" id="niLink">Link barcode</button></div>`;
      $('niLink').onclick = async () => { try { await api('/inventory/barcode/link', { method: 'POST', body: JSON.stringify({ code: key, item_id: $('niItem').value }) }); toast('Barcode linked'); invRefresh(); next(); } catch (e) { toast(e.message, true); } };
    };
  }
}

// Scan-to-ship: move the scanned item from the current location to a chosen destination,
// filling a matching open order line when the destination has one.
async function handleShip(code, panel, next, to, toName, refreshOrders, verb) {
  verb = verb || 'Ship';                                   // 'Ship' (fulfill orders) or 'Transfer' (ad-hoc)
  const vIcon = verb === 'Transfer' ? '🔁' : '📤';
  const vPast = verb === 'Transfer' ? 'Transferred' : 'Shipped';
  if (!to) { panel.innerHTML = `<div class="scan-unknown">Pick a destination above, then scan an item to ${verb.toLowerCase()}.</div>`; setTimeout(next, 1400); return; }
  panel.innerHTML = '<div class="muted">Looking up…</div>';
  let r; try { r = await api(invQ('/barcode/resolve/' + encodeURIComponent(code))); } catch (e) { panel.innerHTML = `<div class="scan-err">${esc(e.message)}</div>`; return; }
  const key = r.code || code;
  if (!r.in_stock) { panel.innerHTML = `<div class="scan-unknown">🚫 <span class="mono">${esc(key)}</span> isn't stocked at ${esc(invName())}, so there's nothing to ${verb.toLowerCase()} from here. <button class="btn sm ghost" id="shSkip">Skip</button></div>`; $('shSkip').onclick = next; return; }
  const it = r.item; const cw = !!it.is_catch_weight;
  const dest = (toName || '').replace(/\s*\((CK|WH)\)\s*$/, '').trim();
  let dflt = (r.parsed && (cw ? r.parsed.weightLb : (r.parsed.qty || r.parsed.weightLb))) || 1;
  // Shipping defaults the qty to an open order's remaining; a plain transfer doesn't look at orders.
  if (verb === 'Ship') { try { const ords = await api('/inventory/ship/orders?to_location_id=' + to); const m = ords.find(o => o.item_name === it.item_name && o.remaining > 0); if (m) dflt = m.remaining; } catch { /* ignore */ } }
  panel.innerHTML = `<div class="scan-found">${vIcon} <strong>${esc(it.item_name)}</strong> <span class="muted">· ${numf(it.quantity)} ${esc(it.unit)}${cw ? ' ⚖' : ''} on hand here</span>${scanLangs(r.glossary)}${scanSection(it)}
    <div class="scan-act"><input id="shQty" type="number" value="${dflt}" min="0" step="any" title="Qty to ${verb.toLowerCase()} (${esc(it.unit)})"><span class="muted">→ ${esc(dest)}</span></div>
    <div class="scan-act"><button class="btn" id="shGo">${vIcon} ${verb}</button><button class="btn ghost" id="shNext">Skip</button></div></div>`;
  $('shNext').onclick = next;
  $('shGo').onclick = async () => {
    const btn = $('shGo'); if (btn.disabled) return; btn.disabled = true;
    const qv = $('shQty').value;
    const body = { from_location_id: invLoc(), to_location_id: to, code: key, quantity: qv };
    try {
      let rr = await api('/inventory/barcode/transfer', { method: 'POST', body: JSON.stringify(body) });
      if (rr.duplicate) { if (!confirm(rr.message)) { btn.disabled = false; return; } rr = await api('/inventory/barcode/transfer', { method: 'POST', body: JSON.stringify(Object.assign({}, body, { confirm: true })) }); }
      toast(`${vPast} ${numf(qv)} ${esc(it.unit)} → ${esc(dest)}${rr.order ? (rr.order.shipped ? ' · order line complete ✅' : ` · order ${numf(rr.order.ck_qty)}/${numf(rr.order.requested_qty)}`) : ''}`);
      invRefresh(); if (refreshOrders) refreshOrders(); next();
    } catch (e) { toast(e.message, true); btn.disabled = false; }
  };
}

// Scan-to-ship an order: the hub scans an item that's on the chosen store's order, confirms the
// count, and ships it (decrement hub → in transit). Under-ships leave the line open; over-ships
// ask to confirm and then raise the order's count.
async function handleShipOrder(code, panel, next, store, hubLoc, refreshShip, pickup) {
  const verb = pickup ? 'pick up' : 'ship';
  const icon = pickup ? '🛍️' : '📤';
  if (!store) { panel.innerHTML = `<div class="scan-unknown">Pick an order above first, then scan its items to ${verb}. <button class="btn sm ghost" id="shPick">OK</button></div>`; $('shPick').onclick = next; return; }
  panel.innerHTML = '<div class="muted">Looking up…</div>';
  // Resolve the item at the hub + find its matching open line on this store's order.
  let r, lines;
  try {
    r = await api(invQ('/barcode/resolve/' + encodeURIComponent(code)));
    lines = (await api(`/distribution/ship-queue/${store.id}?source_location_id=${hubLoc}`)).lines || [];
  } catch (e) { panel.innerHTML = `<div class="scan-err">${esc(e.message)}</div>`; return; }
  const key = r.code || code;
  if (!r.in_stock) { panel.innerHTML = `<div class="scan-unknown">🚫 <span class="mono">${esc(key)}</span> isn't stocked at ${esc(invName())}, so there's nothing to ${verb}. <button class="btn sm ghost" id="shSkip">Skip</button></div>`; $('shSkip').onclick = next; return; }
  const it = r.item; const cw = !!it.is_catch_weight;
  const line = lines.find(l => l.item_name === it.item_name && l.remaining > 0.0005);
  if (!line) { panel.innerHTML = `<div class="scan-unknown">⚠ <strong>${esc(it.item_name)}</strong> isn't on ${esc(shortLoc(store.name))}'s order${lines.some(l => l.item_name === it.item_name) ? ' (already fully ' + (pickup ? 'picked up' : 'shipped') + ')' : ''}. <button class="btn sm ghost" id="shSkip">Skip</button></div>`; $('shSkip').onclick = next; return; }
  const dflt = (r.parsed && r.parsed.weightLb) || line.remaining || 1;
  panel.innerHTML = `<div class="scan-found">${icon} <strong>${esc(it.item_name)}</strong> <span class="muted">· ${numf(it.quantity)} ${esc(it.unit)}${cw ? ' ⚖' : ''} on hand · order needs ${numf(line.remaining)} ${esc(line.unit || it.unit)}</span>
    <div class="scan-act"><input id="shQty" type="number" value="${numf(dflt)}" min="0" step="any" title="Qty to ${verb} (${esc(it.unit)})"><span class="muted">→ ${esc(shortLoc(store.name))}</span></div>
    <div class="scan-act"><button class="btn" id="shGo">${icon} ${pickup ? 'Pick up' : 'Ship'}</button><button class="btn ghost" id="shAdjust" title="Record this amount and set the order to it (fewer or more than ordered); the requester is notified">✎ Adjust &amp; close</button><button class="btn ghost" id="shNext">Skip</button></div>
    <div class="muted" style="font-size:.78rem;margin-top:.2rem">Have a different count than ordered? Enter it and tap <strong>Adjust &amp; close</strong> — the order updates to what you ${verb} and the store is notified.${pickup ? ' Then tap <strong>Mark Received</strong> on the order to hand it over.' : ''}</div></div>`;
  $('shNext').onclick = next;
  const doShip = async (adjust, btn) => {
    if (btn.disabled) return; btn.disabled = true;
    const qv = $('shQty').value;
    const body = { source_location_id: hubLoc, to_location_id: store.id, code: key, quantity: qv };
    if (adjust) body.adjust = true;
    if (pickup) body.pickup = true;
    try {
      let rr = await api('/distribution/ship-scan', { method: 'POST', body: JSON.stringify(body) });
      if (rr && rr.over && !adjust) { if (!confirm(rr.message)) { btn.disabled = false; return; } rr = await api('/distribution/ship-scan', { method: 'POST', body: JSON.stringify(Object.assign({}, body, { confirm: true })) }); }
      if (rr && rr.not_on_order) { toast(rr.error || 'Not on this order', true); btn.disabled = false; return; }
      if (!rr || !rr.ok) { toast((rr && rr.error) || `Could not ${verb}.`, true); btn.disabled = false; return; }
      const o = rr.order;
      const base = pickup ? `🛍️ ${numf(rr.shipped)} ${esc(rr.unit || it.unit)} ready to pick up` : `📤 Shipped ${numf(rr.shipped)} ${esc(rr.unit || it.unit)}`;
      toast(`${base} → ${esc(shortLoc(store.name))}${rr.adjusted ? ` · order set to ${numf(o.ck_qty)} ✎ (store notified)` : o ? (o.done ? (pickup ? ' · ready ✅' : ' · item loaded ✅') : ` · ${numf(o.shipped_qty)} of ${numf(o.requested_qty)} ordered`) : ''}${o && o.raised ? ' · over (original kept)' : ''}`);
      invRefresh(); if (refreshShip) refreshShip(); next();
    } catch (e) { toast(e.message, true); btn.disabled = false; }
  };
  $('shGo').onclick = () => doShip(false, $('shGo'));
  $('shAdjust').onclick = () => doShip(true, $('shAdjust'));
}

// Scan-to-check: show how much of the scanned product each location holds (read-only).
async function handleCheck(code, panel, next) {
  panel.innerHTML = '<div class="muted">Looking up…</div>';
  let r; try { r = await api('/inventory/barcode/stock/' + encodeURIComponent(code)); } catch (e) { panel.innerHTML = `<div class="scan-err">${esc(e.message)}</div>`; return; }
  if (!r.found) { panel.innerHTML = `<div class="scan-unknown">🔍 <span class="mono">${esc(r.code)}</span> — not stocked anywhere yet. <button class="btn sm ghost" id="ckNext">OK</button></div>`; $('ckNext').onclick = next; return; }
  const ls = r.last_scan; const lastLine = ls ? [ls.weight_lb ? `${numf(ls.weight_lb)} lb` : '', ls.lot ? `lot ${esc(ls.lot)}` : '', (ls.pack_date || ls.prod_date) ? `packed ${esc(ls.pack_date || ls.prod_date)}` : '', ls.expiry ? `exp ${esc(ls.expiry)}` : ''].filter(Boolean).join(' · ') : '';
  panel.innerHTML = `<div class="scan-found">📋 <strong>${esc(r.item_name)}</strong> <span class="muted">· ${numf(r.total)} ${esc(r.unit)} across all locations</span>
    <div class="scan-stock">${r.by_location.map(l => `<div class="scan-stock-row"><span>${esc(shortLoc(l.location))}${l.type === 'central_kitchen' ? ' (CK)' : l.type === 'warehouse' ? ' (WH)' : ''}</span><span class="mono${l.quantity < l.min_quantity ? ' low' : ''}">${numf(l.quantity)} ${esc(l.unit)}</span></div>`).join('')}</div>
    ${lastLine ? `<div class="scan-gs1" style="margin-top:.5rem">🏷️ Last scan · ${lastLine}</div>` : ''}
    <button class="btn ghost" id="ckNext">Scan another</button></div>`;
  $('ckNext').onclick = next;
}

// Scan-to-use: consume stock at the scanned location (kitchen prep / production / to serve).
async function handleUse(code, panel, next) {
  panel.innerHTML = '<div class="muted">Looking up…</div>';
  let r; try { r = await api(invQ('/barcode/resolve/' + encodeURIComponent(code))); } catch (e) { panel.innerHTML = `<div class="scan-err">${esc(e.message)}</div>`; return; }
  const key = r.code || code;
  if (!r.in_stock) { panel.innerHTML = `<div class="scan-unknown">🚫 <span class="mono">${esc(key)}</span> isn't stocked at ${esc(invName())}, so there's nothing to use. <button class="btn sm ghost" id="uSkip">Skip</button></div>`; $('uSkip').onclick = next; return; }
  const it = r.item; const cw = !!it.is_catch_weight;
  const wt = (r.parsed && r.parsed.weightLb) || '';
  const qh = (r.parsed && r.parsed.qty != null && r.parsed.qty !== '') ? r.parsed.qty : '';
  panel.innerHTML = `<div class="scan-found">🍳 <strong>${esc(it.item_name)}</strong> <span class="muted">· ${numf(it.quantity)} ${esc(it.unit)} on hand${cw ? ' ⚖' : ''}</span>${scanLangs(r.glossary)}${scanSection(it)}
    <div class="scan-act"><input id="uQty" type="number" value="${cw ? (wt || '') : (qh !== '' ? qh : (wt || 1))}" min="0" step="any" placeholder="${cw ? 'weight used' : 'qty used'}"><input id="uReason" placeholder="Reason (e.g. prep, production, serve)"></div>
    <div class="scan-act"><button class="btn" id="uGo">🍳 Record use</button><button class="btn ghost" id="uNext">Skip</button></div></div>`;
  $('uNext').onclick = next;
  $('uGo').onclick = async () => {
    const btn = $('uGo'); if (btn.disabled) return; btn.disabled = true;
    const qv = $('uQty').value;
    const body = { location_id: invLoc(), code: key, reason: $('uReason').value.trim() || undefined };
    if (cw) body.weight = qv; else body.quantity = qv;
    try { const rr = await api('/inventory/barcode/use', { method: 'POST', body: JSON.stringify(body) }); toast(`Used ${numf(qv)} ${esc(it.unit)} · ${it.item_name} → ${numf(rr.item.quantity)} left`); invRefresh(); next(); }
    catch (e) { toast(e.message, true); btn.disabled = false; }
  };
}

// ── 🏷️ Label Maker ─────────────────────────────────────────────────────────────
// Make a scannable Code 128 label for a house-made / repacked box and print it on a label
// printer right when the box is made. The barcode encodes a stable item key (PHN-…) plus this
// box's count and/or weight (+ optional lot & pack date) — so scanning it later to store /
// use / ship fills the amount in automatically. Cost is never encoded. Reusable across boxes
// and locations: the key is the same everywhere; only the per-box count/weight change.
const LM = { lw: 2.25, lh: 1.25, bh: 48, onePer: true };   // label W/H (in), barcode height (px), one-per-page
function lmSkuFromName(name) {
  let s = (name || '').toUpperCase();
  try { s = s.normalize('NFD').replace(/[̀-ͯ]/g, ''); } catch (e) { /* older browser */ }
  s = s.replace(/Đ/g, 'D').replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (s.length > 18) s = s.slice(0, 18).replace(/-+$/, '');
  return s ? 'PHN-' + s : '';
}
const lmCleanKey = (v) => (v || '').toUpperCase().replace(/[^A-Z0-9\-]/g, '');
const lmCleanLot = (v) => (v || '').toUpperCase().replace(/[^A-Z0-9\-]/g, '');
const lmNum = (v) => { const n = parseFloat(v); return Number.isFinite(n) && n >= 0 ? n : null; };
function lmPayload(lb) {
  let p = lb.key;
  if (lb.count != null) p += '|Q' + lb.count;
  if (lb.weight != null) p += '|W' + lb.weight;
  if (lb.lot) p += '|L' + lb.lot;
  if (lb.date) p += '|D' + lb.date.replace(/-/g, '').slice(2);   // YYYY-MM-DD → YYMMDD
  return p;
}
// A single Code 128 barcode as an SVG, sized to fit the label width, black on white.
function lmBarcodeSvg(value) {
  const maxPx = Math.max(120, (LM.lw - 0.22) * 96);              // printable width (CSS px, 96/in)
  const modules = value.length * 11 + 35;                        // Code 128-B upper bound
  let bw = maxPx / (modules + 22);
  bw = Math.max(0.8, Math.min(2.4, bw));
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  JsBarcode(svg, value, { format: 'CODE128', displayValue: false, height: LM.bh, width: bw, margin: Math.ceil(bw * 10), lineColor: '#000', background: '#ffffff' });
  return svg;
}
function lmLabelHTML(lb) {
  const svgStr = new XMLSerializer().serializeToString(lmBarcodeSvg(lb.payload));
  const bits = [];
  if (lb.count != null) bits.push(numf(lb.count) + ' ct');
  if (lb.weight != null) bits.push(numf(lb.weight) + ' lb');
  const qty = bits.join('  ·  ');
  const meta = [lb.lot ? 'Lot ' + lb.lot : '', lb.date || ''].filter(Boolean).join('  ·  ');
  return `<div class="lm-label" style="width:${LM.lw}in;height:${LM.lh}in">
    ${lb.loc ? `<span class="lm-tag">${esc(lb.loc)}</span>` : ''}
    <div class="lm-nm">${esc(lb.name)}</div>
    <div class="lm-bc">${svgStr}</div>
    <div class="lm-code">${esc(lb.key)}</div>
    ${qty ? `<div class="lm-qty">${esc(qty)}</div>` : ''}
    ${meta ? `<div class="lm-meta">${esc(meta)}</div>` : ''}
  </div>`;
}
function lmRenderSheet() {
  const host = $('lmSheet'); if (!host) return;
  const n = S.lmLabels.reduce((a, l) => a + l.copies, 0);
  $('lmTotal').textContent = n;
  if (!S.lmLabels.length) { host.innerHTML = '<div class="empty">No labels yet — fill in a box above and press <b>Add to sheet</b>.</div>'; return; }
  host.innerHTML = S.lmLabels.map((lb, i) =>
    `<div class="lm-item">${lmLabelHTML(lb)}<div class="lm-item-meta">× ${lb.copies} <button class="btn sm ghost" data-lmdel="${i}">✕ remove</button></div></div>`).join('');
  host.querySelectorAll('[data-lmdel]').forEach(b => b.onclick = () => { S.lmLabels.splice(+b.dataset.lmdel, 1); lmRenderSheet(); });
}
function lmPrint() {
  if (!S.lmLabels.length) return toast('Add at least one label first.', true);
  const labels = [];
  S.lmLabels.forEach(lb => { for (let i = 0; i < lb.copies; i++) labels.push(lmLabelHTML(lb)); });
  const css = `*{box-sizing:border-box;margin:0;padding:0}
    @page{ size:${LM.lw}in ${LM.lh}in; margin:0 }
    body{font-family:Arial,Helvetica,sans-serif;background:#fff;color:#000}
    .lm-label{background:#fff;color:#000;display:flex;flex-direction:column;align-items:center;justify-content:center;
      text-align:center;overflow:hidden;padding:0.04in 0.06in;position:relative;${LM.onePer ? 'page-break-after:always;' : 'display:inline-flex;border:1px dotted #bbb;vertical-align:top;'}}
    .lm-tag{position:absolute;top:2px;right:3px;font:700 8px Arial;color:#fff;background:#000;padding:1px 4px;border-radius:3px;letter-spacing:.03em}
    .lm-nm{font:700 11px/1.1 Arial;max-width:100%;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
    .lm-bc{margin:1px 0}
    .lm-bc svg{display:block;max-width:100%;height:auto}
    .lm-code{font:700 9px Arial;letter-spacing:.02em}
    .lm-qty{font:700 11px Arial;margin-top:1px}
    .lm-meta{font:600 8px Arial;color:#222}`;
  const w = window.open('', '_blank', 'width=520,height=640');
  if (!w) return toast('Allow pop-ups to print labels.', true);
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>PHN labels</title><style>${css}</style></head><body>${labels.join('')}</body></html>`);
  w.document.close();
  w.focus();
  setTimeout(() => { try { w.print(); } catch (e) { /* user can print manually */ } }, 250);
}

// ── Native ZPL for Zebra direct-thermal printers (e.g. ZD411d) ───────────────────
// The printer draws the Code 128 itself (sharpest, exact size, no browser scaling).
// Zebra resident fonts don't carry Vietnamese glyphs, so the printed NAME is ASCII-folded
// (the on-screen label and the Glossary keep the real accented name).
const LM_DPI = 203;                                   // ZD411d standard resolution (8 dots/mm)
const lmInDots = (inch) => Math.round(inch * LM_DPI);
function lmAscii(s) {
  let t = String(s == null ? '' : s);
  try { t = t.normalize('NFD').replace(/[̀-ͯ]/g, ''); } catch (e) { /* older browser */ }
  return t.replace(/Đ/g, 'D').replace(/đ/g, 'd');
}
const lmZplEsc = (s) => lmAscii(s).replace(/[\^~\\]/g, ' ');   // strip ZPL control chars
// Exact Code 128 module count for a value (so the ZPL bar width always fits, never clips).
function lmModules(value) {
  try {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    JsBarcode(svg, value, { format: 'CODE128', displayValue: false, width: 1, margin: 0, height: 10 });
    const w = parseInt(svg.getAttribute('width'), 10);
    if (Number.isFinite(w) && w > 0) return w;
  } catch (e) { /* fall through */ }
  return value.length * 11 + 35;                       // subset-B upper bound
}
function lmZpl(lb) {
  const pw = lmInDots(LM.lw), ll = lmInDots(LM.lh);
  const modules = lmModules(lb.payload);
  let bw = Math.floor((pw - 44) / modules);            // widest module that fits (quiet zones incl.)
  bw = Math.max(1, Math.min(3, bw));
  const bcH = Math.max(40, Math.round(ll * 0.30));
  const hasTag = !!lb.loc;
  const bits = [];
  if (lb.count != null) bits.push(lb.count + ' ct');
  if (lb.weight != null) bits.push(lb.weight + ' lb');
  const qty = bits.join('   ');
  const nameW = hasTag ? pw - 94 : pw - 12;
  let z = '^XA^CI28' + `^PW${pw}^LL${ll}^LH0,0`;
  if (hasTag) z += `^FO${pw - 86},12^FB76,1,0,R^A0N,22,22^FD${lmZplEsc(lb.loc)}^FS`;
  z += `^FO8,12^FB${nameW},2,2,L^A0N,26,26^FD${lmZplEsc(lb.name)}^FS`;
  z += `^BY${bw},2,${bcH}^FO24,${Math.round(ll * 0.34)}^BCN,${bcH},N,N,N^FD${lb.payload}^FS`;
  z += `^FO6,${ll - 54}^FB${pw - 12},1,0,C^A0N,22,22^FD${lmZplEsc(lb.key)}^FS`;
  if (qty) z += `^FO6,${ll - 30}^FB${pw - 12},1,0,C^A0N,28,28^FD${lmZplEsc(qty)}^FS`;
  return z + '^XZ';
}
function lmZplBatch() {
  const out = [];
  S.lmLabels.forEach(lb => { for (let i = 0; i < lb.copies; i++) out.push(lmZpl(lb)); });
  return out.join('\n');
}
function lmDownloadZpl(zpl) {
  const blob = new Blob([zpl], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = `phn-labels-${new Date().toISOString().slice(0, 10)}.zpl`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
// Best-effort send through the Zebra Browser Print local service (if installed). Returns true on success.
async function lmBrowserPrintSend(zpl) {
  const bases = location.protocol === 'https:'
    ? ['https://localhost:9101', 'https://127.0.0.1:9101']
    : ['http://localhost:9100', 'http://127.0.0.1:9100', 'https://localhost:9101'];
  for (const base of bases) {
    try {
      const resp = await fetch(base + '/default?type=printer', { method: 'GET' });
      if (!resp.ok) continue;
      const d = await resp.json().catch(() => null);
      const device = d && (d.printer || d.default || d);
      if (!device || (typeof device === 'object' && !device.uid && !device.name)) continue;
      const w = await fetch(base + '/write', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device, data: zpl }) });
      if (w.ok) return true;
    } catch (e) { /* try next base */ }
  }
  return false;
}
async function lmPrintZebra() {
  if (!S.lmLabels.length) return toast('Add at least one label first.', true);
  const zpl = lmZplBatch();
  const btn = $('lmZebra'); if (btn) { btn.disabled = true; btn.textContent = '🦓 Sending…'; }
  let ok = false;
  try { ok = await lmBrowserPrintSend(zpl); } catch (e) { ok = false; }
  if (btn) { btn.disabled = false; btn.textContent = '🦓 Print to Zebra'; }
  if (ok) { toast('Sent to the Zebra printer ✓'); return; }
  lmDownloadZpl(zpl);
  toast('Zebra Browser Print not detected — saved the labels as a .zpl instead (see Printer setup).', true);
}
async function lmAdd() {
  const name = ($('lmName').value || '').trim();
  let key = lmCleanKey($('lmCode').value.trim());
  if (!key && name) { key = lmSkuFromName(name); }
  if (!key) return toast('Enter an item name (or a barcode value).', true);
  const count = lmNum($('lmCount').value);
  const weight = lmNum($('lmWeight').value);
  const lot = lmCleanLot($('lmLot').value.trim());
  const date = $('lmDate').value || '';
  const loc = ($('lmLoc').value || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  const copies = Math.max(1, Math.min(200, parseInt($('lmCopies').value, 10) || 1));
  const lb = { key, name: name || key, loc, count, weight, lot, date, copies };
  lb.payload = lmPayload(lb);
  S.lmLabels.push(lb);
  // Optionally pre-register in the group Glossary so the first scan needs zero typing.
  if ($('lmGloss') && $('lmGloss').checked) {
    const cw = (weight != null && count == null) ? 1 : 0;
    try {
      await api('/glossary', { method: 'POST', body: JSON.stringify({ barcode: key, name: lb.name, unit: cw ? 'lb' : 'each', is_catch_weight: cw, category: 'House-made' }) });
      toast(`${lb.name} saved to Glossary`);
    } catch (e) { toast('Glossary: ' + e.message, true); }
  }
  lmRenderSheet();
  // reset per-box fields; keep key/name/loc/size so the next box of the same item is quick
  $('lmCount').value = ''; $('lmWeight').value = ''; $('lmLot').value = ''; $('lmCopies').value = 1;
  $('lmName').focus();
}
async function renderLabelMaker() {
  S.lmLabels = S.lmLabels || [];
  $('view').innerHTML = `<div class="section"><div class="muted">Loading barcode engine…</div></div>`;
  try { await loadBarcodeLib(); } catch (e) { $('view').innerHTML = `<div class="section"><div class="empty">🏷️ ${esc(e.message)}</div></div>`; return; }
  const canGloss = myCap('ops');
  $('view').innerHTML = `<style>
    .lm-wrap{display:flex;flex-direction:column;gap:1rem}
    .lm-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:.6rem .8rem}
    .lm-grid label{display:block;font-size:.7rem;font-weight:600;color:var(--muted);text-transform:uppercase;letter-spacing:.03em;margin:0 0 .25rem}
    .lm-grid input{width:100%}
    .lm-hint{font-size:.72rem;color:var(--muted);margin-top:.2rem}
    .lm-actions{display:flex;gap:.6rem;flex-wrap:wrap;align-items:center;margin-top:.3rem}
    .lm-sheet{display:flex;flex-wrap:wrap;gap:.8rem;margin-top:.4rem}
    .lm-item{display:flex;flex-direction:column;gap:.3rem;align-items:center}
    .lm-item-meta{font-size:.78rem;color:var(--muted);display:flex;align-items:center;gap:.5rem}
    .lm-label{background:#fff;color:#000;border:1px solid #cbd5cf;border-radius:4px;display:flex;flex-direction:column;
      align-items:center;justify-content:center;text-align:center;overflow:hidden;padding:4px 6px;position:relative}
    .lm-tag{position:absolute;top:3px;right:4px;font:700 8px Arial;color:#fff;background:#000;padding:1px 4px;border-radius:3px}
    .lm-nm{font:700 11px/1.1 Arial;color:#000;max-width:100%;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
    .lm-bc{margin:1px 0}.lm-bc svg{display:block;max-width:100%;height:auto}
    .lm-code{font:700 9px Arial;color:#000;letter-spacing:.02em}.lm-qty{font:700 11px Arial;color:#000;margin-top:1px}.lm-meta{font:600 8px Arial;color:#222}
  </style>
  <div class="lm-wrap">
    <div class="overview-hero"><h2>🏷️ Label Maker</h2><p>Make a scannable barcode for a box of a house-made or repacked item and print it on your label printer. Each label carries this box's <strong>count</strong> and/or <strong>weight</strong>, so scanning it later to store, use, or ship fills in the amount automatically. The same item key works at every location.</p></div>

    <div class="section">
      <div class="lm-grid">
        <div style="grid-column:1/-1"><label>Item name</label><input id="lmName" placeholder="e.g. Eggrolls (frozen, raw)" autocomplete="off"></div>
        <div><label>Barcode value</label><input id="lmCode" placeholder="PHN-EGGROLLS" autocomplete="off" spellcheck="false"><div class="lm-hint">Auto from the name — the stable item key (letters, numbers, dashes).</div></div>
        <div><label>Count (this box)</label><input id="lmCount" type="number" min="0" step="any" placeholder="e.g. 12"><div class="lm-hint">Pieces in this box. Leave blank if tracked by weight.</div></div>
        <div><label>Weight lb (this box)</label><input id="lmWeight" type="number" min="0" step="any" placeholder="e.g. 10"><div class="lm-hint">Net weight of this box. Leave blank if tracked by count.</div></div>
        <div><label>Lot / batch <span style="text-transform:none;font-weight:400">(optional)</span></label><input id="lmLot" placeholder="e.g. A12" autocomplete="off"></div>
        <div><label>Pack date <span style="text-transform:none;font-weight:400">(optional)</span></label><input id="lmDate" type="date"></div>
        <div><label>Location tag <span style="text-transform:none;font-weight:400">(optional)</span></label><input id="lmLoc" placeholder="CK / WH / FRE" maxlength="6" autocomplete="off"><div class="lm-hint">Printed badge only — the barcode is the same everywhere.</div></div>
        <div><label>Copies (boxes)</label><input id="lmCopies" type="number" min="1" max="200" value="1"></div>
      </div>
      ${canGloss ? `<label style="display:flex;align-items:center;gap:.4rem;margin:.7rem 0 0;font-size:.85rem"><input type="checkbox" id="lmGloss"> Also add this item to the Glossary now <span class="muted">(so the first scan needs no typing)</span></label>` : ''}
      <div class="lm-actions"><button class="btn" id="lmAdd">＋ Add to sheet</button><span class="muted" id="lmLive" style="font-size:.82rem"></span></div>
      <details style="margin-top:.6rem"><summary style="cursor:pointer;color:var(--accent,#2e7d57);font-weight:600;font-size:.85rem">Label size &amp; printing</summary>
        <div class="lm-grid" style="margin-top:.6rem">
          <div><label>Label width (in)</label><input id="lmLW" type="number" min="1" max="8" step="0.05" value="${LM.lw}"></div>
          <div><label>Label height (in)</label><input id="lmLH" type="number" min="0.6" max="6" step="0.05" value="${LM.lh}"></div>
          <div><label>Barcode height (px)</label><input id="lmBH" type="number" min="24" max="140" step="2" value="${LM.bh}"></div>
          <div><label>Layout</label><select id="lmOne"><option value="1" selected>One label per page (label printer)</option><option value="0">Pack onto a sheet (Avery)</option></select></div>
        </div>
        <div class="lm-hint" style="margin-top:.4rem">Default is a 2.25 × 1.25 in thermal label, one per page. Change the size to match your roll, then Print.</div>
      </details>
    </div>

    <div class="section">
      <div class="row-between" style="margin-bottom:.6rem"><h3 style="margin:0">Print sheet · <span id="lmTotal">0</span> label(s)</h3>
        <div class="lm-actions" style="margin:0"><button class="btn" id="lmZebra" title="Send native ZPL to a Zebra printer (ZD411d) via Zebra Browser Print — sharpest, exact size">🦓 Print to Zebra</button><button class="btn ghost" id="lmPrint" title="Print through your browser + any printer driver (incl. the Zebra Windows driver)">🖨 Print (any printer)</button><button class="btn ghost" id="lmClear">Clear all</button></div></div>
      <div class="lm-sheet" id="lmSheet"></div>
      <details style="margin-top:.8rem"><summary style="cursor:pointer;color:var(--accent,#2e7d57);font-weight:600;font-size:.85rem">🖨️ Zebra ZD411d setup</summary>
        <div style="font-size:.85rem;color:var(--muted);line-height:1.55;margin-top:.5rem">
          The ZD411d is a <b>direct-thermal</b> printer (no ink) that speaks <b>ZPL</b> — load direct-thermal labels and run the printer's auto-calibration once.
          <div style="margin-top:.5rem"><b>🦓 Print to Zebra (best — sharpest barcode):</b> install the free <b>Zebra Browser Print</b> app on the PC (from zebra.com), connect the ZD411d by USB, then click <b>Print to Zebra</b> — the printer draws the barcode itself at the exact size. If Browser Print isn't found, a <code>.zpl</code> file downloads instead (send it with Zebra Setup Utilities).</div>
          <div style="margin-top:.5rem"><b>🖨 Print (any printer):</b> install the Zebra Windows driver, then use this button and in the print dialog pick the Zebra, set <b>Paper = your label size</b>, <b>Margins = None</b>, <b>Scale = 100%</b>. Works with no extra app.</div>
          <div style="margin-top:.5rem">Keep <b>Label width ≤ 2.2 in</b> (the ZD411d's max print width). Short item keys scan best — long codes make thinner bars.</div>
        </div></details>
    </div>

    <div class="section">
      <h3 style="margin:0 0 .3rem">How it flows into inventory</h3>
      <ol class="muted" style="font-size:.85rem;line-height:1.5;margin:.2rem 0 0;padding-left:1.1rem">
        <li><b>Make the box, stick the label</b> — enter this box's count or weight, print, done.</li>
        <li>At the <b>Central Kitchen / Warehouse</b> open <b>📠 Scan</b> → scan the box. The count/weight is read off the label and pre-filled — just confirm to store it.</li>
        <li>First time a new item is scanned, name it once${canGloss ? ' (or tick “add to Glossary” here to skip even that)' : ''}; after that every scan knows it.</li>
        <li><b>Use</b> or <b>ship</b> later by scanning the same label — the amount pre-fills from the barcode.</li>
      </ol>
    </div>
  </div>`;

  const syncLive = () => { const k = lmCleanKey($('lmCode').value.trim()) || lmSkuFromName($('lmName').value); const n = Math.max(1, parseInt($('lmCopies').value, 10) || 1); $('lmLive').textContent = k ? `→ ${n} × ${k}` : ''; };
  let codeEdited = false;
  $('lmName').oninput = () => { if (!codeEdited) $('lmCode').value = lmSkuFromName($('lmName').value); syncLive(); };
  $('lmCode').oninput = () => { codeEdited = true; const v = lmCleanKey($('lmCode').value); if (v !== $('lmCode').value) $('lmCode').value = v; syncLive(); };
  $('lmCopies').oninput = syncLive;
  $('lmLW').onchange = () => { LM.lw = Math.max(1, Math.min(8, parseFloat($('lmLW').value) || 2.25)); lmRenderSheet(); };
  $('lmLH').onchange = () => { LM.lh = Math.max(0.6, Math.min(6, parseFloat($('lmLH').value) || 1.25)); lmRenderSheet(); };
  $('lmBH').onchange = () => { LM.bh = Math.max(24, Math.min(140, parseInt($('lmBH').value, 10) || 48)); lmRenderSheet(); };
  $('lmOne').onchange = () => { LM.onePer = $('lmOne').value === '1'; };
  $('lmAdd').onclick = lmAdd;
  $('lmPrint').onclick = lmPrint;
  $('lmZebra').onclick = lmPrintZebra;
  $('lmClear').onclick = () => { if (S.lmLabels.length && confirm('Clear all labels from the sheet?')) { S.lmLabels = []; lmRenderSheet(); } };
  lmRenderSheet();
}

// Full scan history for an item — every box's weight, dates, lot, serial + all barcode data.
async function openScanHistory(id, name) {
  const host = $('modalHost');
  const close = () => { host.innerHTML = ''; };
  const ts = (s) => { try { return new Date(String(s).replace(' ', 'T') + 'Z').toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); } catch { return s || '—'; } };
  const ACT = { receive: '📥 Receive', count: '🔢 Count', ship: '📤 Ship', create: '🆕 Create', link: '🔗 Link' };
  host.innerHTML = `<div class="modal-bg"><div class="modal" style="max-width:720px"><div class="row-between"><h3 style="margin:0">📜 Scan history — ${esc(name)}</h3><button class="btn sm ghost" id="shX">✕</button></div><div id="shBody"><div class="empty">Loading…</div></div></div></div>`;
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
  $('shX').onclick = close;
  let rows; try { rows = await api('/inventory/' + id + '/scan-history'); } catch (e) { $('shBody').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  if (!rows.length) { $('shBody').innerHTML = '<div class="empty">No scans recorded for this item yet. Scan it (receive / ship) and the details will appear here.</div>'; return; }
  $('shBody').innerHTML = `<div class="table-wrap"><table><thead><tr><th>When</th><th>Action</th><th class="num">Qty</th><th class="num">Weight</th><th>Packed</th><th>Expiry</th><th>Lot</th><th>Serial</th><th>Who</th></tr></thead><tbody>
    ${rows.map(r => `<tr><td>${esc(ts(r.created_at))}</td><td>${ACT[r.action] || esc(r.action || '—')}</td><td class="num">${r.quantity == null ? '—' : numf(r.quantity)}</td><td class="num">${r.weight_lb ? numf(r.weight_lb) + ' lb' : '—'}</td><td>${esc(r.pack_date || r.prod_date || '—')}</td><td>${esc(r.expiry || '—')}</td><td class="mono">${esc(r.lot || '—')}</td><td class="mono">${esc(r.serial || '—')}</td><td>${esc(r.user_name || '—')}</td></tr>${r.ais ? `<tr class="sh-ais"><td colspan="9"><span style="color:var(--muted)">All barcode data:</span> ${Object.entries(r.ais).map(([k, v]) => `<code>(${esc(k)}) ${esc(v)}</code>`).join(' ')}</td></tr>` : ''}`).join('')}
  </tbody></table></div>`;
}

// Cost / purchase history — every purchase (lot) is its own cost layer with the price paid that
// time. Unit cost is editable inline (fix a typo or add the real invoice price after scanning);
// FIFO use draws the oldest layer first. Shows on-hand value, total purchased, and avg cost.
async function openCostHistory(id, name) {
  const host = $('modalHost');
  const close = () => { host.innerHTML = ''; };
  const ts = (s) => { try { return new Date(String(s).replace(' ', 'T') + 'Z').toLocaleString([], { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }); } catch { return s || '—'; } };
  host.innerHTML = `<div class="modal-bg"><div class="modal" style="max-width:820px"><div class="row-between"><h3 style="margin:0">💲 Cost history — ${esc(name)}</h3><button class="btn sm ghost" id="chX">✕</button></div><div id="chBody"><div class="empty">Loading…</div></div></div></div>`;
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
  $('chX').onclick = close;
  async function load() {
    let d; try { d = await api('/inventory/' + id + '/cost-history'); } catch (e) { $('chBody').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    const unit = d.item.unit || '';
    if (!d.lots.length) { $('chBody').innerHTML = '<div class="empty">No purchases recorded yet. Scan this item in (receive) and each purchase — with the price paid — appears here.</div>'; return; }
    $('chBody').innerHTML = `
      <div class="kpis" style="margin:.4rem 0 .8rem">
        <div class="card"><div class="label">On-hand value</div><div class="value">${money(d.totals.on_hand_value)}</div></div>
        <div class="card"><div class="label">On hand</div><div class="value">${numf(d.totals.on_hand_qty)} ${esc(unit)}</div></div>
        <div class="card"><div class="label">Avg cost / ${esc(unit || 'unit')}</div><div class="value">${money(d.totals.avg_cost)}</div></div>
        <div class="card"><div class="label">Total purchased</div><div class="value">${money(d.totals.purchased_value)}</div></div>
      </div>
      <p class="muted" style="margin:.2rem 0 .6rem;font-size:.85rem">Each row is one purchase (a FIFO cost layer). Edit the unit cost to record the true price paid — the newest purchase also updates the item's current price.</p>
      <div class="table-wrap"><table><thead><tr><th>Purchased</th><th>Who</th><th class="num">Qty bought</th><th class="num">Remaining</th><th class="num">Weight</th><th class="num">Unit cost</th><th class="num">On-hand value</th><th></th></tr></thead><tbody>
        ${d.lots.map(l => `<tr data-lot="${l.id}" ${l.remaining <= 0.0005 ? 'style="opacity:.55"' : ''}>
          <td>${esc(ts(l.received_at))}${l.lot_code ? ` <span class="mono" style="color:var(--muted)">lot ${esc(l.lot_code)}</span>` : ''}${l.remaining <= 0.0005 ? ' <span class="badge gray">used up</span>' : ''}</td>
          <td>${esc(l.received_by || '—')}</td>
          <td class="num">${numf(l.received_qty)} ${esc(unit)}</td>
          <td class="num">${numf(l.remaining)} ${esc(unit)}</td>
          <td class="num">${l.net_weight_lb ? numf(l.net_weight_lb) + ' lb' : '—'}</td>
          <td class="num"><input class="ch-cost" data-lot="${l.id}" type="number" step="0.01" min="0" value="${l.unit_cost}" style="width:6.5rem;text-align:right"></td>
          <td class="num">${money(l.extended_remaining)}</td>
          <td><button class="btn sm" data-save="${l.id}" disabled>Save</button></td>
        </tr>`).join('')}
      </tbody></table></div>`;
    $('chBody').querySelectorAll('.ch-cost').forEach(inp => {
      const lotId = inp.dataset.lot, orig = inp.value;
      const btn = $('chBody').querySelector(`[data-save="${lotId}"]`);
      inp.oninput = () => { btn.disabled = (inp.value === orig || inp.value === '' || !(parseFloat(inp.value) >= 0)); };
      btn.onclick = async () => {
        btn.disabled = true;
        try { await api('/inventory/lots/' + lotId + '/cost', { method: 'PATCH', body: JSON.stringify({ unit_cost: inp.value }) }); toast('Cost updated'); await load(); invRefresh(); }
        catch (e) { alert(e.message || 'Could not update cost.'); btn.disabled = false; }
      };
    });
  }
  await load();
}

// ── Dashboard ────────────────────────────────────────────────────────────
async function renderDashboard() {
  const [d, low, exp] = await Promise.all([
    api(invQ('/dashboard')), api(invQ('/') ), api(invQ('/expiring?days=7')),
  ]);
  const lowItems = low.filter(i => i.quantity < i.min_quantity).slice(0, 12);
  $('view').innerHTML = `
    <h2 class="page">Dashboard</h2>
    <div class="kpis">
      <div class="card"><div class="label">Inventory value</div><div class="value">${money(d.total_value)}</div></div>
      <div class="card"><div class="label">Items tracked</div><div class="value">${d.item_count}</div></div>
      <div class="card"><div class="label">Below minimum</div><div class="value ${d.low_stock ? 'warn' : ''}">${d.low_stock}</div></div>
      <div class="card"><div class="label">Expiring ≤ 7 days</div><div class="value ${d.expiring_7d ? 'bad' : ''}">${d.expiring_7d}</div></div>
      <div class="card"><div class="label">Open orders</div><div class="value">${d.open_orders}</div></div>
    </div>
    <div class="section">
      <h3>Low stock — needs reorder</h3>
      ${lowItems.length ? `<div class="table-wrap"><table><thead><tr><th>Item</th><th>Category</th><th class="num">On hand</th><th class="num">Min</th><th class="num">Par</th><th>Status</th></tr></thead><tbody>
        ${lowItems.map(i => `<tr><td>${esc(i.item_name)}</td><td>${esc(i.category)}</td><td class="num">${numf(i.quantity)} ${esc(i.unit)}</td><td class="num">${numf(i.min_quantity)}</td><td class="num">${i.par_level == null ? '—' : numf(i.par_level)}</td><td>${statusBadge(i.quantity, i.min_quantity)}</td></tr>`).join('')}
      </tbody></table></div>` : '<div class="empty">Everything is above minimum. 🎉</div>'}
    </div>
    <div class="section">
      <h3>Expiring soon (${exp.expired} expired · ${exp.soon} within 7 days)</h3>
      ${exp.lots.length ? `<div class="table-wrap"><table><thead><tr><th>Item</th><th>Lot</th><th class="num">Qty</th><th>Expiry</th><th>Days left</th></tr></thead><tbody>
        ${exp.lots.slice(0, 12).map(l => `<tr><td>${esc(l.item_name)}</td><td class="mono">${esc(l.lot_code || '—')}</td><td class="num">${numf(l.quantity)} ${esc(l.unit)}</td><td>${esc(l.expiry_date)}</td><td>${l.days_left < 0 ? `<span class="badge out">${l.days_left}d</span>` : `<span class="badge low">${l.days_left}d</span>`}</td></tr>`).join('')}
      </tbody></table></div>` : '<div class="empty">Nothing expiring in the next 7 days.</div>'}
    </div>`;
}

// ── Inventory list filter / search (client-side; shared by Stock & Glossary) ──
// A small toolbar above the item table: a search box (name / SKU / description / notes /
// supplier) plus a Category dropdown, and — on Stock — a Status filter (In stock / Low / Out).
// Filtering is done on the already-loaded items in place: it re-renders just the <tbody> and a
// live "N of M" count, with no refetch. `rowsHtml(list)` builds the rows, `afterRender()` re-wires
// per-row buttons after each pass. Returns { bar, wire() } — drop `bar` into the markup, call wire().
function invListFilter(items, { withStatus, tbodyId, countId, rowsHtml, colspan, afterRender }) {
  const cats = Array.from(new Set(items.map(i => i.category).filter(Boolean))).sort((a, b) => String(a).localeCompare(String(b)));
  const statOf = (i) => (Number(i.quantity) <= 0 ? 'out' : (i.min_quantity && Number(i.quantity) <= Number(i.min_quantity) ? 'low' : 'ok'));
  const bar = `<div class="inv-filters">
      <input type="search" id="invSearch" class="inv-search" placeholder="🔎 Search name, SKU, description…" autocomplete="off" autocapitalize="off" spellcheck="false">
      <select id="invCat" class="inv-filt" title="Filter by category"><option value="">All categories</option>${cats.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}</select>
      ${withStatus ? `<select id="invStat" class="inv-filt" title="Filter by stock status"><option value="">All status</option><option value="ok">🟢 In stock</option><option value="low">🟡 Low</option><option value="out">🔴 Out</option></select>` : ''}
      <button class="btn sm ghost" id="invClear" title="Clear filters" hidden>✕ Clear</button>
      <span class="inv-count" id="${countId}"></span>
    </div>`;
  const apply = () => {
    const q = ($('invSearch').value || '').trim().toLowerCase();
    const cat = $('invCat').value;
    const st = withStatus ? ($('invStat') || {}).value || '' : '';
    const filtered = items.filter(i => {
      if (cat && i.category !== cat) return false;
      if (st && statOf(i) !== st) return false;
      if (q) {
        const hay = [i.item_name, i.sku, i.description, i.notes, i.vendor_name, i.vendor_code, i.category, i.section_name].filter(Boolean).join(' \u0001 ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    $(tbodyId).innerHTML = filtered.length ? rowsHtml(filtered)
      : `<tr><td colspan="${colspan || 12}" class="muted" style="text-align:center;padding:1.3rem">No items match these filters.</td></tr>`;
    const active = !!(q || cat || st);
    $('invClear').hidden = !active;
    const c = $(countId); if (c) c.textContent = active ? `${filtered.length} of ${items.length}` : `${items.length} item${items.length === 1 ? '' : 's'}`;
    if (afterRender) afterRender();
  };
  return { bar, apply, wire() {
    $('invSearch').oninput = apply;
    $('invCat').onchange = apply;
    if (withStatus && $('invStat')) $('invStat').onchange = apply;
    $('invClear').onclick = () => { $('invSearch').value = ''; $('invCat').value = ''; if (withStatus && $('invStat')) $('invStat').value = ''; apply(); $('invSearch').focus(); };
    apply();
  } };
}

// ── Stock ────────────────────────────────────────────────────────────────
async function renderStock() {
  const items = await api(invQ('/'));
  const rowsHtml = (list) => list.map(i => { const sub = [i.description, i.notes].filter(Boolean).join(' · '); return `<tr>
        <td style="max-width:280px"><strong>${esc(i.item_name)}</strong>${sub ? `<div class="item-sub" title="${esc(sub)}">${esc(sub)}</div>` : ''}</td>
        <td class="mono">${esc(i.sku || '—')}</td>
        <td>${esc(i.category)}</td>
        <td>${i.section_name ? `<span class="shelf-chip">📍 ${esc(i.section_name)}</span>` : '<span style="color:var(--muted)">—</span>'}</td>
        <td>${i.vendor_name ? esc(i.vendor_name) + (i.vendor_code ? ` <span class="mono" style="color:var(--muted)">#${esc(i.vendor_code)}</span>` : '') : '<span style="color:var(--muted)">—</span>'}</td>
        <td>${esc(i.unit || '—')}</td>
        <td class="num">${numf(i.quantity)}</td>
        <td class="num">${numf(i.min_quantity)} / ${i.par_level == null ? '—' : numf(i.par_level)}</td>
        <td class="num">${money(i.lots_value)}</td>
        <td>${statusBadge(i.quantity, i.min_quantity)}</td>
        <td class="acts"><div class="actions-cell" style="flex-wrap:nowrap">
          <button class="btn sm" data-act="receive" data-id="${i.id}" data-name="${esc(i.item_name)}" title="Receive stock">📥</button>
          <button class="btn sm order-hover" data-act="order" data-id="${i.id}" data-name="${esc(i.item_name)}" title="Create a purchase order">🛒</button>
          <button class="btn sm ghost" data-act="count" data-id="${i.id}" data-name="${esc(i.item_name)}" title="Cycle count">🔢</button>
          <button class="btn sm ghost" data-act="waste" data-id="${i.id}" data-name="${esc(i.item_name)}" title="Log waste">♻️</button>
          <button class="btn sm ghost" data-act="costs" data-id="${i.id}" data-name="${esc(i.item_name)}" title="Cost history — the price paid at each purchase">💲</button>
          <button class="btn sm ghost" data-act="log" data-id="${i.id}" data-name="${esc(i.item_name)}" title="Scan history — weight, dates, lot, serial">📜</button>
          <button class="btn sm ghost" data-act="edit" data-id="${i.id}" data-name="${esc(i.item_name)}" title="Edit item">✏️</button>
          <button class="btn sm ghost danger" data-act="delete" data-id="${i.id}" data-name="${esc(i.item_name)}" title="Remove from stock (history is kept)">🗑</button>
        </div></td>
      </tr>`; }).join('');
  const wireActs = () => $('stockBody').querySelectorAll('[data-act]').forEach(b => b.onclick = () => itemAction(b.dataset.act, b.dataset.id, b.dataset.name, items));
  const filt = invListFilter(items, { withStatus: true, tbodyId: 'stockBody', countId: 'stockCount', colspan: 11, rowsHtml, afterRender: wireActs });
  $('view').innerHTML = `
    <div class="row-between"><h2 class="page">Stock</h2>
      <div style="display:flex;gap:.5rem">
        <button class="btn" id="addItem">+ Add item</button>
        <button class="btn ghost" id="scanBtn">📠 Scan</button>
        <button class="btn ghost" id="receiveSku">Receive by SKU</button>
      </div></div>
    <p class="sub" style="margin:-.5rem 0 1rem;color:var(--muted)">Levels, cost, and each item's description &amp; notes in one place. The shared product dictionary is on the <strong>Glossary</strong> tab. <span class="muted" style="font-size:.82rem">Hover an action icon for what it does.</span>${S.section === 'central' ? ' <strong>Central Kitchen master</strong> — new or edited items copy to every location.' : ''}</p>
    ${filt.bar}
    <div class="table-wrap"><table class="stock-tbl"><thead><tr>
      <th>Item</th><th>SKU</th><th>Category</th><th>Shelf / Section</th><th>Supplier</th><th>Unit</th><th class="num">On hand</th><th class="num">Min / Par</th><th class="num" title="Total cost of the on-hand lots, from the price paid at each purchase. Shows $0.00 until every lot has a price (see 💲 Cost history).">Unit cost</th><th>Status</th><th class="acts">Actions</th>
    </tr></thead><tbody id="stockBody"></tbody></table></div>`;
  filt.wire();

  $('addItem').onclick = () => openAddItemModal(items);
  $('scanBtn').onclick = openScanner;

  $('receiveSku').onclick = () => modal('Receive by SKU', [
    { key: 'sku', label: 'SKU' }, { key: 'quantity', label: 'Quantity', type: 'number' },
    { key: 'expiry_date', label: 'Expiry (YYYY-MM-DD, optional)' }, { key: 'lot_code', label: 'Lot code (optional)' },
  ], async (v) => { const r = await api('/inventory/receive', { method: 'POST', body: JSON.stringify(Object.assign({ location_id: invLoc() }, v)) }); toast(`Received into ${r.item_name}`); invRefresh(); });
}

// ── Storage — shelves / sections (per location) ────────────────────────────
// Manage the named shelves/sections, browse what's on each, and move items between them.
async function renderStorage() {
  const loc = invLoc();
  if (!loc) { $('view').innerHTML = `<div class="section-head"><h2>📍 Storage — shelves &amp; sections</h2></div><div class="empty">Pick a single location above to organize its storage.</div>`; return; }
  $('view').innerHTML = '<div class="empty">Loading…</div>';
  let data; try { data = await api('/inventory/sections/map?location_id=' + loc); } catch (e) { $('view').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  const sections = data.sections || [];
  const moveSelect = (itemId, curSid) => `<select class="shelf-move" data-move="${itemId}" title="Move to a shelf / section"><option value="">— Unassigned —</option>${sections.map(s => `<option value="${s.id}" ${String(curSid) === String(s.id) ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>`;
  const itemsHtml = (items, curSid) => items.length
    ? `<div class="shelf-items">${items.map(i => `<div class="shelf-item"><span class="shelf-item-name">${esc(i.item_name)}${i.min_quantity && i.quantity <= i.min_quantity ? ' <span class="badge low">LOW</span>' : ''}</span><span class="muted mono">${numf(i.quantity)} ${esc(i.unit || '')}</span>${moveSelect(i.id, curSid)}</div>`).join('')}</div>`
    : '<div class="muted" style="padding:.4rem .2rem">No items here yet.</div>';
  const card = (title, note, count, items, sid) => `
    <div class="shelf-card">
      <div class="shelf-card-head">
        <div><strong>${esc(title)}</strong>${note ? ` <span class="muted">· ${esc(note)}</span>` : ''} <span class="shelf-count">${count}</span></div>
        ${sid ? `<div class="shelf-card-actions"><button class="btn xs ghost" data-sec-rename="${sid}" data-name="${esc(title)}" data-note="${esc(note || '')}">Rename</button><button class="btn xs ghost" data-sec-del="${sid}" data-name="${esc(title)}" data-count="${count}">Delete</button></div>` : ''}
      </div>
      ${itemsHtml(items, sid || '')}
    </div>`;
  $('view').innerHTML = `
    <div class="section-head"><h2>📍 Storage — shelves &amp; sections <span class="muted">· ${esc(invName())}</span></h2>
      <button class="btn" id="secAdd">＋ Add shelf / section</button></div>
    <p class="sub" style="color:var(--muted)">Organize where food is stored so staff can put it away and pick it quickly — the shelf shows up whenever staff scan an item. Changes apply to <strong>${esc(invName())}</strong> only.</p>
    <div class="shelf-grid">
      ${sections.map(s => card(s.name, s.note, (s.items || []).length, s.items, s.id)).join('')}
      ${card('Unassigned', 'items not yet placed on a shelf', (data.unassigned || []).length, data.unassigned || [], null)}
    </div>`;
  $('secAdd').onclick = () => modal('Add shelf / section', [
    { key: 'name', label: 'Name (e.g. “Shelf A — meat”, “Section 5 — chicken”)' },
    { key: 'note', label: 'Note (optional)' },
  ], async (v) => { if (!(v.name || '').trim()) throw new Error('A name is required.'); await api('/inventory/sections', { method: 'POST', body: JSON.stringify(Object.assign({ location_id: loc }, v)) }); toast('Shelf / section added'); renderStorage(); }, 'Add');
  $('view').querySelectorAll('[data-sec-rename]').forEach(b => b.onclick = () => modal('Rename shelf / section', [
    { key: 'name', label: 'Name', value: b.dataset.name }, { key: 'note', label: 'Note', value: b.dataset.note },
  ], async (v) => { await api('/inventory/sections/' + b.dataset.secRename, { method: 'PUT', body: JSON.stringify(v) }); toast('Updated'); renderStorage(); }, 'Save'));
  $('view').querySelectorAll('[data-sec-del]').forEach(b => b.onclick = () => modal(`Delete “${b.dataset.name}”?`, [
    { key: '_', label: `${b.dataset.count} item(s) will move to Unassigned (stock is untouched). Type DELETE to confirm.`, placeholder: 'DELETE' },
  ], async (v) => { if ((v._ || '').trim().toUpperCase() !== 'DELETE') throw new Error('Type DELETE to confirm.'); await api('/inventory/sections/' + b.dataset.secDel, { method: 'DELETE' }); toast('Deleted'); renderStorage(); }, 'Delete'));
  $('view').querySelectorAll('[data-move]').forEach(sel => sel.onchange = async () => {
    try { await api('/inventory/' + sel.dataset.move, { method: 'PUT', body: JSON.stringify({ section_id: sel.value || '' }) }); toast('Moved'); renderStorage(); }
    catch (e) { toast(e.message, true); renderStorage(); }
  });
}

function itemAction(act, id, name, items) {
  if (act === 'order') { const it = items.find(x => x.id == id); return openOrderModal({ item_id: it.id, suggested_qty: suggestQty(it) }); }
  if (act === 'receive') return modal(`Receive — ${name}`, [
    { key: 'quantity', label: 'Quantity', type: 'number' },
    { key: 'expiry_date', label: 'Expiry (YYYY-MM-DD, optional)' }, { key: 'lot_code', label: 'Lot code (optional)' },
  ], async (v) => { await api('/inventory/receive', { method: 'POST', body: JSON.stringify(Object.assign({ item_id: id }, v)) }); toast('Stock received'); invRefresh(); });
  if (act === 'waste') return modal(`Log waste — ${name}`, [
    { key: 'quantity', label: 'Quantity', type: 'number' }, { key: 'reason', label: 'Reason' },
  ], async (v) => { await api('/inventory/waste', { method: 'POST', body: JSON.stringify(Object.assign({ item_id: id }, v)) }); toast('Waste logged'); invRefresh(); });
  if (act === 'count') return modal(`Cycle count — ${name}`, [
    { key: 'counted_quantity', label: 'Counted quantity', type: 'number' },
  ], async (v) => { const r = await api('/inventory/count', { method: 'POST', body: JSON.stringify(Object.assign({ item_id: id }, v)) }); toast(`Variance ${r.variance > 0 ? '+' : ''}${r.variance}`); invRefresh(); });
  if (act === 'log') return openScanHistory(id, name);
  if (act === 'costs') return openCostHistory(id, name);
  if (act === 'edit') {
    const it = items.find(x => x.id == id);
    return glossaryEdit(it);   // one full editor for both Stock and Glossary (all fields, UOM + Supplier pickers)
  }
  if (act === 'delete') {
    const it = items.find(x => x.id == id);
    if (it) return confirmDelete(it);   // same flow as the Items tab's Remove (type REMOVE + reason; history kept)
  }
}

// Add a stock item by picking from the Glossary catalog (the master item list),
// so item names stay consistent. New names are created on the Glossary tab.
async function openAddItemModal(existing) {
  const have = new Set((existing || []).map(i => i.item_name));
  let gloss;
  try { gloss = await api('/inventory/warehouse'); } catch (e) { return toast(e.message, true); }
  const catalog = (gloss.items || []).filter(g => !have.has(g.item_name));
  const host = $('modalHost');
  const close = () => host.innerHTML = '';
  if (!catalog.length) {
    host.innerHTML = `<div class="modal-bg"><div class="modal"><h3>Add item to stock</h3>
      <p>Every item in the Glossary is already stocked at this location. To add a brand-new item name, use the <strong>Glossary</strong> tab.</p>
      <div class="actions"><button class="btn" id="mCancel">Close</button></div></div></div>`;
    $('mCancel').onclick = close;
    host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
    return;
  }
  const opts = catalog.map(g => `<option value="${esc(g.item_name)}" data-cat="${esc(g.category || '')}" data-unit="${esc(g.unit || '')}">${esc(g.item_name)} — ${esc(g.category || 'Other')}</option>`).join('');
  host.innerHTML = `<div class="modal-bg"><div class="modal">
    <h3>Add item to stock</h3><div class="err" id="mErr"></div>
    <label>Item (from Glossary)</label><select id="aiItem">${opts}</select>
    <div style="display:flex;gap:.6rem"><div style="flex:1"><label>Category</label><input id="aiCat" /></div><div style="flex:1"><label>Unit</label><input id="aiUnit" /></div></div>
    <label>Opening qty</label><input id="aiQty" type="number" value="0" />
    <div style="display:flex;gap:.6rem"><div style="flex:1"><label>Min (reorder trigger)</label><input id="aiMin" type="number" value="0" /></div><div style="flex:1"><label>Par (target level)</label><input id="aiPar" type="number" /></div></div>
    <label>Unit cost ($)</label><input id="aiCost" type="number" step="0.01" value="0" />
    <label>SKU (optional)</label><input id="aiSku" />
    <label>Reason / note (for audit)</label><input id="aiReason" placeholder="why this item is being added" />
    <p class="sub" style="color:var(--muted);margin:.5rem 0 0">To add a brand-new item name, use the <strong>Glossary</strong> tab.</p>
    <div class="actions"><button class="btn ghost" id="mCancel">Cancel</button><button class="btn" id="mOk">Add item</button></div>
  </div></div>`;
  $('mCancel').onclick = close;
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
  const fill = () => { const o = $('aiItem').selectedOptions[0]; if (o) { $('aiCat').value = o.dataset.cat || ''; $('aiUnit').value = o.dataset.unit || ''; } };
  fill(); $('aiItem').onchange = fill;
  $('mOk').onclick = async () => {
    try {
      await api('/inventory/', { method: 'POST', body: JSON.stringify({
        location_id: invLoc(), item_name: $('aiItem').value,
        category: $('aiCat').value.trim() || 'Other', unit: $('aiUnit').value.trim() || 'units',
        quantity: $('aiQty').value, min_quantity: $('aiMin').value, par_level: $('aiPar').value,
        unit_cost: $('aiCost').value, sku: $('aiSku').value.trim() || null, reason: $('aiReason').value.trim(),
      }) });
      toast('Item added'); close(); invRefresh();
    } catch (e) { $('mErr').textContent = e.message; }
  };
}

// ── Glossary (item catalog) ─────────────────────────────────────────────
function suggestQty(it) {
  const buildTo = (it.par_level && it.par_level > it.min_quantity) ? it.par_level : (it.min_quantity || 0);
  const s = Math.max(0, Math.ceil(buildTo - it.quantity));
  return s > 0 ? s : Math.max(1, Math.ceil(it.min_quantity || 1));
}

async function renderGlossary() {
  const items = await api(invQ('/'));
  $('view').innerHTML = `
    <div class="row-between"><h2 class="page">Items — location catalog</h2>
      <div style="display:flex;gap:.5rem"><button class="btn ghost" id="gScan">📠 Scan</button><button class="btn" id="gAdd">+ Add item</button></div></div>
    <p class="sub" style="margin:-.5rem 0 1rem;color:var(--muted)">${items.length} stocked items here · descriptions, SKU, category & notes. Order directly from any row. The shared product dictionary is on the <strong>Glossary</strong> tab.${S.section === 'central' ? ' <strong>Central Kitchen master</strong> — new or edited items copy to every location.' : ''}</p>
    <div class="table-wrap"><table><thead><tr>
      <th>Item</th><th>SKU</th><th>Category</th><th>Unit</th><th>Supplier</th><th>Description</th><th>Notes</th><th class="num">On hand</th><th class="num">Cost</th><th>Actions</th>
    </tr></thead><tbody>
      ${items.map(i => `<tr>
        <td><strong>${esc(i.item_name)}</strong></td>
        <td class="mono">${esc(i.sku || '—')}</td>
        <td>${esc(i.category)}</td>
        <td>${esc(i.unit)}</td>
        <td>${i.vendor_name ? esc(i.vendor_name) + (i.vendor_code ? ` <span class="mono" style="color:var(--muted)">#${esc(i.vendor_code)}</span>` : '') : '<span style="color:var(--muted)">—</span>'}</td>
        <td style="max-width:280px;color:#374151">${i.description ? esc(i.description) : '<span style="color:var(--muted)">—</span>'}</td>
        <td style="max-width:180px;color:#374151">${i.notes ? esc(i.notes) : '<span style="color:var(--muted)">—</span>'}</td>
        <td class="num">${numf(i.quantity)}</td>
        <td class="num">${money(i.unit_cost)}</td>
        <td><div class="actions-cell">
          <button class="btn sm" data-g="order" data-id="${i.id}">Order</button>
          <button class="btn sm ghost" data-g="costs" data-id="${i.id}" title="Cost history — the price paid at each purchase">💲</button>
          <button class="btn sm ghost" data-g="log" data-id="${i.id}" title="Scan history">📜</button>
          <button class="btn sm ghost" data-g="edit" data-id="${i.id}">Edit</button>
          <button class="btn sm ghost" data-g="del" data-id="${i.id}">Remove</button>
        </div></td>
      </tr>`).join('')}
    </tbody></table></div>`;
  $('gAdd').onclick = () => glossaryEdit(null);
  $('gScan').onclick = openScanner;
  $('view').querySelectorAll('[data-g]').forEach(b => b.onclick = () => {
    const it = items.find(x => x.id == b.dataset.id);
    if (b.dataset.g === 'order') return openOrderModal({ item_id: it.id, suggested_qty: suggestQty(it) });
    if (b.dataset.g === 'log') return openScanHistory(it.id, it.item_name);
    if (b.dataset.g === 'costs') return openCostHistory(it.id, it.item_name);
    if (b.dataset.g === 'edit') return glossaryEdit(it);
    if (b.dataset.g === 'del') return confirmDelete(it);
  });
}

// Units of measure — ordered by how often a restaurant uses them (most common first).
// Staff can still pick "Other…" and type anything not listed.
const UOM_OPTIONS = [
  // everyday restaurant receiving / counting
  'lb', 'lbs', 'case', 'each', 'bottle', 'box', 'bag', 'can', 'jar', 'gallon', 'oz', 'kg',
  'pack', 'dozen', 'bunch', 'carton', 'quart', 'pint', 'jug', 'container', 'tub', 'tube', 'g',
  'liter', 'ml', 'fl oz', 'piece', 'head', 'crate', 'flat', 'tray', 'sleeve', 'roll',
  'sheet', 'keg', 'cup', 'count', 'unit', 'pair', 'order', 'serving', 'portion', 'plate',
  // rest — bulk, packaging, produce, prepped, misc
  'half gallon', 'cl', 'tbsp', 'tsp', 'lug', 'bushel', 'peck', 'gross', 'pallet', 'sack',
  'pouch', 'packet', 'sachet', 'canister', 'tin', 'drum', 'pail', 'bucket', 'barrel',
  'stalk', 'bulb', 'clove', 'ear', 'sprig', 'leaf', 'root', 'loaf', 'stick', 'slice',
  'fillet', 'rack', 'side', 'slab', 'block', 'wedge', 'wheel', 'round', 'scoop', 'ladle',
  'dash', 'pinch', 'ream', 'bar', 'mg', 'ton',
];
// Inventory categories — ordered by how often a (pho / Asian) restaurant uses them.
const CATEGORY_OPTIONS = [
  'Produce', 'Herbs & Aromatics', 'Meat', 'Poultry', 'Seafood', 'Noodles', 'Broth & Soup Base',
  'Rice & Grains', 'Sauces & Condiments', 'Spices & Seasonings', 'Oils & Vinegars', 'Dry Goods',
  'Canned & Jarred', 'Dairy', 'Eggs', 'Frozen', 'Deli', 'Bakery & Bread', 'Flour & Baking',
  'Sweeteners', 'Nuts & Seeds', 'Snacks', 'Beverages', 'Juice & Soda', 'Coffee & Tea', 'Beer',
  'Wine', 'Liquor', 'Bar Supplies', 'Paper Goods', 'Disposables & To-Go', 'Packaging',
  'Cleaning Supplies', 'Smallwares', 'Equipment', 'Office Supplies', 'Uniforms & Apparel', 'Other',
];
// Combo (visible dropdown + "Other…" custom entry) for non-modal forms like the scanner.
const comboHTML = (key, options, value, label) => {
  const cur = value == null ? '' : String(value);
  const inList = options.includes(cur);
  return `<div class="scan-combo"><label class="scan-lbl">${esc(label)}</label><select data-combo="${key}" id="cb_${key}">${options.map(o => `<option value="${esc(o)}" ${o === cur ? 'selected' : ''}>${esc(o)}</option>`).join('')}<option value="__other__" ${(!inList && cur) ? 'selected' : ''}>✏️ Other…</option></select><input id="cbo_${key}" placeholder="Type a ${esc((label || '').toLowerCase())}" value="${esc(!inList ? cur : '')}" ${(!inList && cur) ? '' : 'hidden'}></div>`;
};
function comboWire(root) { (root || document).querySelectorAll('[data-combo]').forEach(sel => { sel.onchange = () => { const o = document.getElementById('cbo_' + sel.dataset.combo); if (o) { const show = sel.value === '__other__'; o.hidden = !show; if (show) o.focus(); } }; }); }
const comboVal = (key) => { const sel = document.getElementById('cb_' + key); if (!sel) return ''; return sel.value === '__other__' ? (((document.getElementById('cbo_' + key) || {}).value) || '').trim() : sel.value; };

async function glossaryEdit(it) {
  const isNew = !it;
  let vendorNames = [];
  try { vendorNames = (await api(invQ('/vendors'))).map(v => v.name); } catch { /* offline — free text still works */ }
  const secLoc = it ? it.location_id : invLoc();
  let sectionNames = [];
  if (secLoc) { try { sectionNames = (await api('/inventory/sections?location_id=' + secLoc)).map(s => s.name); } catch { /* offline */ } }
  const fields = [
    { key: 'item_name', label: 'Item name', value: it ? it.item_name : '' },
    { key: 'category', label: 'Category', type: 'combo', options: CATEGORY_OPTIONS, value: it ? it.category : 'Produce' },
    { key: 'unit', label: 'Unit of measure', type: 'combo', options: UOM_OPTIONS, value: it ? it.unit : 'each' },
    { key: 'section_name', label: 'Shelf / Section (where it’s stored — pick or type a new one)', type: 'datalist', options: sectionNames, value: it ? (it.section_name || '') : '' },
    { key: 'sku', label: 'SKU', value: it ? it.sku : '' },
    { key: 'barcode', label: 'Barcode (UPC / EAN / GTIN)', value: it ? (it.barcode || '') : '' },
    { key: 'description', label: 'Description', value: it ? it.description : '' },
    { key: 'notes', label: 'Notes', value: it ? it.notes : '' },
    { key: 'min_quantity', label: 'Min (reorder trigger)', type: 'number', value: it ? it.min_quantity : 0 },
    { key: 'par_level', label: 'Par (target level)', type: 'number', value: it ? it.par_level : '' },
    { key: 'unit_cost', label: 'Unit cost ($)', type: 'number', step: '0.01', value: it ? it.unit_cost : 0 },
    { key: 'vendor_name', label: 'Supplier / vendor', type: 'datalist', options: vendorNames, value: it ? (it.vendor_name || '') : '' },
    { key: 'vendor_code', label: 'Supplier’s item code', value: it ? (it.vendor_code || '') : '' },
  ];
  if (isNew) fields.push({ key: 'quantity', label: 'Opening qty', type: 'number', value: 0 });
  fields.push({ key: 'reason', label: 'Reason / note (for audit)' });
  modal(isNew ? 'Add item' : `Edit — ${it.item_name}`, fields, async (v) => {
    if (isNew) { const r = await api('/inventory/', { method: 'POST', body: JSON.stringify(Object.assign({ location_id: invLoc() }, v)) }); toast(r.replicated ? `Item added — copied to ${r.replicated} location${r.replicated === 1 ? '' : 's'}` : 'Item added'); }
    else { await api('/inventory/' + it.id, { method: 'PUT', body: JSON.stringify(v) }); toast('Item updated'); }
    invRefresh();
  }, isNew ? 'Add item' : 'Save');
}

function confirmDelete(it) {
  modal(`Remove “${it.item_name}”?`, [
    { key: '_', label: 'This hides the item from stock & glossary. History is preserved. Type REMOVE to confirm.', placeholder: 'REMOVE' },
    { key: 'reason', label: 'Reason / note (for audit)' },
  ], async (v) => {
    if ((v._ || '').trim().toUpperCase() !== 'REMOVE') throw new Error('Type REMOVE to confirm.');
    await api('/inventory/' + it.id, { method: 'DELETE', body: JSON.stringify({ reason: v.reason || '' }) }); toast('Item removed'); invRefresh();
  }, 'Remove');
}

// ── Glossary — shared product dictionary (product_catalog, keyed by GTIN) ────
// Global across the Central Kitchen and every location; pre-fills the scan-to-receive form.
async function renderCatalog() {
  const q = (S.catalogQ || '');
  const rows = await api('/glossary' + (q ? '?q=' + encodeURIComponent(q) : ''));
  $('view').innerHTML = `
    <div class="row-between"><h2 class="page">Glossary — product dictionary</h2>
      <div style="display:flex;gap:.5rem"><button class="btn ghost" id="cScan">📠 Scan</button><button class="btn" id="cAdd">+ Add product</button></div></div>
    <p class="sub" style="margin:-.5rem 0 .75rem;color:var(--muted)">Shared across the Central Kitchen and every location. One row per GTIN — name, description, unit, category, notes. Used to pre-fill the scan-to-receive form.</p>
    <div style="margin-bottom:.75rem"><input id="cSearch" placeholder="Search GTIN, scale #, name, brand or category…" value="${esc(q)}" style="max-width:360px" /></div>
    <div class="table-wrap"><table><thead><tr>
      <th>GTIN</th><th>Scale #</th><th>Name</th><th>Category</th><th>Unit</th><th>Description</th><th>Flags</th><th>Notes</th><th>Source</th><th>Actions</th>
    </tr></thead><tbody>
      ${rows.length ? rows.map(r => `<tr>
        <td class="mono">${esc(r.barcode)}</td>
        <td class="mono">${r.scale_code ? esc(r.scale_code) : '<span style="color:var(--muted)">—</span>'}</td>
        <td><strong>${esc(r.name || '—')}</strong>${r.brand ? `<div class="sub" style="color:var(--muted)">${esc(r.brand)}</div>` : ''}</td>
        <td>${esc(r.category || '—')}</td>
        <td>${esc(r.unit || '—')}</td>
        <td style="max-width:260px;color:#374151">${r.description ? esc(r.description) : '<span style="color:var(--muted)">—</span>'}</td>
        <td>${r.is_catch_weight ? '<span class="badge">⚖ catch-wt</span> ' : ''}${r.stackable ? '<span class="badge low">＋count</span>' : '<span class="badge out">unique</span>'}${(r.active == null || r.active) ? '' : ' <span class="badge out">inactive</span>'}</td>
        <td style="max-width:160px;color:#374151">${r.notes ? esc(r.notes) : '<span style="color:var(--muted)">—</span>'}</td>
        <td>${r.source === 'staff' ? '👤 staff' : '🌐 auto'}</td>
        <td><div class="actions-cell">
          <button class="btn sm ghost" data-c="edit" data-code="${esc(r.barcode)}">Edit</button>
          <button class="btn sm ghost" data-c="del" data-code="${esc(r.barcode)}">Delete</button>
        </div></td>
      </tr>`).join('') : `<tr><td colspan="10" style="text-align:center;color:var(--muted);padding:1.5rem">${q ? 'No products match.' : 'No products yet — add one or scan an item to start building the glossary.'}</td></tr>`}
    </tbody></table></div>`;
  $('cAdd').onclick = () => catalogEdit(null);
  $('cScan').onclick = openScanner;
  const s = $('cSearch'); let t;
  s.oninput = () => { clearTimeout(t); t = setTimeout(() => { S.catalogQ = s.value.trim(); renderCatalog(); }, 300); };
  s.onkeydown = (e) => { if (e.key === 'Enter') { clearTimeout(t); S.catalogQ = s.value.trim(); renderCatalog(); } };
  $('view').querySelectorAll('[data-c]').forEach(b => b.onclick = () => {
    const r = rows.find(x => x.barcode == b.dataset.code);
    if (b.dataset.c === 'edit') return catalogEdit(r);
    if (b.dataset.c === 'del') return catalogDelete(r);
  });
}

async function catalogEdit(it) {
  const isNew = !it;
  const YN = [{ value: '1', label: 'Yes' }, { value: '0', label: 'No' }];
  const fields = [
    { key: 'barcode', label: 'GTIN / barcode', value: it ? it.barcode : '' },
    { key: 'name', label: 'Name (English)', value: it ? it.name : '' },
    { key: 'name_vi', label: 'Name (Vietnamese) — shown to staff on scan', value: it ? (it.name_vi || '') : '' },
    { key: 'name_es', label: 'Name (Spanish) — shown to staff on scan', value: it ? (it.name_es || '') : '' },
    { key: 'brand', label: 'Brand', value: it ? (it.brand || '') : '' },
    { key: 'category', label: 'Category', type: 'combo', options: CATEGORY_OPTIONS, value: it ? it.category : 'Produce' },
    { key: 'unit', label: 'Unit of measure', type: 'combo', options: UOM_OPTIONS, value: it ? it.unit : 'each' },
    { key: 'description', label: 'Description', value: it ? (it.description || '') : '' },
    { key: 'notes', label: 'Notes', value: it ? (it.notes || '') : '' },
    { key: 'size', label: 'Pack size (e.g. 5 L, 24 ct)', value: it ? (it.size || '') : '' },
    { key: 'default_unit_cost', label: 'Default unit cost ($)', type: 'number', step: '0.01', value: it ? (it.default_unit_cost || 0) : 0 },
    { key: 'is_catch_weight', label: 'Catch-weight? (variable weight — track by lb)', type: 'select', options: YN, value: it ? String(it.is_catch_weight ? 1 : 0) : '0' },
    { key: 'stackable', label: 'Stackable? (repeat scans just add to count)', type: 'select', options: YN, value: it ? String(it.stackable ? 1 : 0) : '1' },
    { key: 'barcode_type', label: 'Barcode type', type: 'combo', options: ['UPC', 'EAN', 'GS1', 'PLU', 'Other'], value: it ? (it.barcode_type || '') : '' },
    { key: 'scale_code', label: 'Deli scale code (PLU / LF code set on the AvaWeigh scale)', value: it ? (it.scale_code || '') : '' },
    { key: 'default_vendor_code', label: 'Supplier’s item code', value: it ? (it.default_vendor_code || '') : '' },
  ];
  if (!isNew) fields.push({ key: 'active', label: 'Active?', type: 'select', options: YN, value: String(it.active ? 1 : 0) });
  modal(isNew ? 'Add product to glossary' : `Edit — ${it.name}`, fields, async (v) => {
    if (!(v.barcode || '').trim()) throw new Error('A GTIN / barcode is required.');
    if (!(v.name || '').trim()) throw new Error('A name is required.');
    await api('/glossary', { method: 'POST', body: JSON.stringify(v) });
    toast(isNew ? 'Added to glossary' : 'Glossary updated'); renderCatalog();
  }, isNew ? 'Add' : 'Save');
}

async function catalogDelete(it) {
  modal(`Delete “${it.name}” from the glossary?`, [
    { key: '_', label: 'Removes the dictionary entry only (no stock is touched). Type DELETE to confirm.', placeholder: 'DELETE' },
  ], async (v) => {
    if ((v._ || '').trim().toUpperCase() !== 'DELETE') throw new Error('Type DELETE to confirm.');
    await api('/glossary/' + encodeURIComponent(it.barcode), { method: 'DELETE' });
    toast('Deleted from glossary'); renderCatalog();
  }, 'Delete');
}

// ── Create order (PO) — pick existing item or add a new one ────────────────
async function openOrderModal(prefill) {
  prefill = prefill || {};
  const host = $('modalHost');
  const close = () => host.innerHTML = '';
  const atHub = S.section === 'central' || S.section === 'warehouse';
  const [items, vendors, hubsRes] = await Promise.all([
    api(invQ('/')), api('/inventory/vendors'),
    atHub ? Promise.resolve({ hubs: [] }) : api('/distribution/hubs').catch(() => ({ hubs: [] })),
  ]);

  // A hub (Central Kitchen / Warehouse) restocks itself from vendors — a simple vendor order.
  if (atHub) {
    const vtail = '<option value="">— pick a vendor —</option>' + vendors.map(v => `<option value="${v.id}">${esc(v.name)}</option>`).join('');
    host.innerHTML = `<div class="modal-bg"><div class="modal"><h3>Vendor order</h3><div class="err" id="mErr"></div>
      <label>Item</label><select id="oItem">${items.map(i => `<option value="${i.id}" ${prefill.item_id == i.id ? 'selected' : ''}>${esc(i.item_name)} — ${numf(i.quantity)} ${esc(i.unit)} on hand</option>`).join('')}</select>
      <label>Quantity</label><input id="oQty" type="number" value="${prefill.suggested_qty || ''}">
      <label>Vendor</label><select id="oVendor">${vtail}</select>
      <label>Expected date (optional)</label><input id="oDate" type="date">
      <label>Reason / note</label><input id="oNotes" placeholder="why you're ordering">
      <div class="actions"><button class="btn ghost" id="mCancel">Cancel</button><button class="btn" id="mOk">Create order</button></div></div></div>`;
    $('mCancel').onclick = close; host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
    $('mOk').onclick = async () => {
      try {
        const qty = parseFloat($('oQty').value); if (!(qty > 0)) throw new Error('Enter a quantity greater than 0.');
        await api('/inventory/order', { method: 'POST', body: JSON.stringify({ location_id: invLoc(), item_id: $('oItem').value, quantity: qty, vendor_id: $('oVendor').value || null, expected_date: $('oDate').value || null, notes: $('oNotes').value.trim() || null, reason: $('oNotes').value.trim() || '' }) });
        toast('Vendor order created'); close(); invRefresh();
      } catch (e) { $('mErr').textContent = e.message; }
    };
    return;
  }

  // A STORE places one multi-item order to ONE hub (Central Kitchen OR a Warehouse — they ship from
  // different places, so an order can't mix hubs). Only items that hub stocks can be added.
  const hubList = (hubsRes.hubs || []).filter(h => String(h.id) !== String(invLoc()));
  if (!hubList.length) {
    host.innerHTML = `<div class="modal-bg"><div class="modal"><h3>Create order</h3><p class="sub" style="color:var(--muted)">No Central Kitchen or Warehouse is set up to order from.</p><div class="actions"><button class="btn" id="mCancel">OK</button></div></div></div>`;
    $('mCancel').onclick = close; return;
  }
  const hubCats = {};
  await Promise.all(hubList.map(async h => { try { hubCats[h.id] = (await api('/distribution/ck-catalog?source_location_id=' + h.id)).items || {}; } catch { hubCats[h.id] = {}; } }));
  let hubId = hubList[0].id, pri = 'standard', notes = '';
  let rows = [{ item_id: prefill.item_id || '', qty: prefill.suggested_qty || '' }];
  if (prefill.item_id) { const nm = (items.find(i => String(i.id) === String(prefill.item_id)) || {}).item_name; const h = hubList.find(h => (hubCats[h.id] || {})[nm] > 0); if (h) hubId = h.id; }

  const hubItems = () => items.filter(i => ((hubCats[hubId] || {})[i.item_name]) > 0);
  const nameOf = (id) => (items.find(i => String(i.id) === String(id)) || {}).item_name || '';
  const hubAvail = (name) => (hubCats[hubId] || {})[name] || 0;   // what the chosen hub has on hand now
  const itemOpts = (sel) => `<option value="">— pick an item —</option>` + hubItems().map(i => `<option value="${i.id}" ${String(sel) === String(i.id) ? 'selected' : ''}>${esc(i.item_name)} — ${numf((hubCats[hubId] || {})[i.item_name])} at hub</option>`).join('');
  const prOpt = (v, l) => `<option value="${v}" ${pri === v ? 'selected' : ''}>${l}</option>`;
  const readState = () => {
    rows = [...host.querySelectorAll('.ord-row')].map(el => ({ item_id: el.querySelector('.ord-item').value, qty: el.querySelector('.ord-qty').value }));
    if ($('oPri')) pri = $('oPri').value; if ($('oNotes')) notes = $('oNotes').value;
  };
  const render = () => {
    host.innerHTML = `<div class="modal-bg"><div class="modal" style="max-width:560px"><h3>New order to a hub</h3><div class="err" id="mErr"></div>
      <div style="display:flex;gap:.6rem">
        <div style="flex:1"><label>Order from</label><select id="oHub">${hubList.map(h => `<option value="${h.id}" ${String(h.id) === String(hubId) ? 'selected' : ''}>${esc(shortLoc(h.name))}${h.type === 'warehouse' ? ' (Warehouse)' : ''}</option>`).join('')}</select></div>
        <div style="flex:1"><label>Priority</label><select id="oPri">${prOpt('urgent', 'Urgent')}${prOpt('high', 'High')}${prOpt('standard', 'Standard')}${prOpt('low', 'Low')}</select></div>
      </div>
      <label style="margin-top:.6rem">Items <span style="font-weight:400;color:var(--muted);font-size:.85rem">only what this hub stocks</span></label>
      <div id="ordRows">${rows.map(r => `<div class="ord-row" style="display:flex;gap:.5rem;align-items:center;margin:.3rem 0"><select class="ord-item" style="flex:1">${itemOpts(r.item_id)}</select><input class="ord-qty" type="number" min="0" step="any" value="${r.qty}" placeholder="qty" style="width:5.5rem"><button type="button" class="btn sm ghost danger ord-del" ${rows.length > 1 ? '' : 'disabled'}>✕</button></div>`).join('')}</div>
      <button type="button" class="btn ghost sm" id="addRow" style="margin-top:.2rem">+ Add item</button>
      <label style="margin-top:.6rem">Reason / note (optional)</label><input id="oNotes" value="${esc(notes)}" placeholder="why you're ordering">
      <div class="actions"><button class="btn ghost" id="mCancel">Cancel</button><button class="btn" id="mOk">Submit order</button></div></div></div>`;
    $('mCancel').onclick = close; host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
    $('oHub').onchange = () => { readState(); hubId = $('oHub').value; rows.forEach(r => { if (!hubItems().some(i => String(i.id) === String(r.item_id))) r.item_id = ''; }); render(); };
    $('addRow').onclick = () => { readState(); rows.push({ item_id: '', qty: '' }); render(); };
    host.querySelectorAll('.ord-del').forEach((b, idx) => b.onclick = () => { readState(); rows.splice(idx, 1); render(); });
    const submitOrder = async () => {
      try {
        const lines = rows.filter(r => r.item_id && parseFloat(r.qty) > 0).map(r => ({ item_id: r.item_id, item_name: nameOf(r.item_id), quantity: parseFloat(r.qty) }));
        if (!lines.length) throw new Error('Add at least one item with a quantity.');
        const r = await api('/distribution/order', { method: 'POST', body: JSON.stringify({ location_id: invLoc(), source_location_id: hubId, priority: pri, reason: notes.trim() || '', items: lines }) });
        toast(`Order ${r.order_no} placed — ${r.created} item${r.created === 1 ? '' : 's'}`); close(); invRefresh();
      } catch (e) { const el = $('mErr'); if (el) el.textContent = e.message; else toast(e.message, true); }
    };
    // Confirm screen when one or more lines ask for more than the hub has on hand. The requester
    // decides whether to still add them (the hub ships what it has; the shortfall becomes a vendor PO).
    const confirmOver = (over, hubName) => {
      const one = over.length === 1;
      host.innerHTML = `<div class="modal-bg"><div class="modal" style="max-width:520px"><h3>⚠ More than ${esc(hubName)} has on hand</h3>
        <p class="sub" style="color:var(--muted);margin-top:0">${esc(hubName)} can't fully cover ${one ? 'this item' : 'these items'} right now. If you add ${one ? 'it' : 'them'}, the hub ships what it has and the shortfall is auto-ordered from a vendor. Still add ${one ? 'it' : 'them'} to the order?</p>
        <div class="table-wrap"><table><thead><tr><th>Item</th><th class="num">Ordered</th><th class="num">At hub</th><th class="num">Short</th></tr></thead><tbody>
          ${over.map(o => `<tr><td>${esc(o.name)}</td><td class="num">${numf(o.qty)}</td><td class="num">${numf(o.avail)}</td><td class="num"><strong>${numf(Math.round((o.qty - o.avail) * 1000) / 1000)}</strong></td></tr>`).join('')}
        </tbody></table></div>
        <div class="actions"><button class="btn ghost" id="mBack">← Back to edit</button><button class="btn" id="mConfirmOver">Add anyway &amp; submit</button></div></div></div>`;
      $('mBack').onclick = () => render();
      host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
      $('mConfirmOver').onclick = submitOrder;
    };
    $('mOk').onclick = () => {
      readState();
      const lines = rows.filter(r => r.item_id && parseFloat(r.qty) > 0);
      if (!lines.length) { $('mErr').textContent = 'Add at least one item with a quantity.'; return; }
      const hubName = shortLoc((hubList.find(h => String(h.id) === String(hubId)) || {}).name || 'the hub');
      const over = lines.map(r => { const nm = nameOf(r.item_id); return { name: nm, qty: parseFloat(r.qty), avail: hubAvail(nm) }; }).filter(x => x.qty > x.avail);
      if (over.length) { confirmOver(over, hubName); return; }
      submitOrder();
    };
  };
  render();
}

// ── Orders & Reorder ─────────────────────────────────────────────────────
const priorityBadge = (p) => { const m = { urgent: ['out', 'Urgent'], high: ['gold', 'High'], standard: ['gray', 'Standard'], low: ['gray', 'Low'] }; const [c, l] = m[p] || m.standard; return `<span class="badge ${c}">${l}</span>`; };
// A yes/no confirmation (clearer than modal() when the action itself is a "cancel", so the
// dismiss button doesn't also read "Cancel"). noteHtml is trusted markup built by the caller.
function confirmModal(title, noteHtml, yesLabel, onYes) {
  const host = $('modalHost');
  host.innerHTML = `<div class="modal-bg"><div class="modal"><h3>${esc(title)}</h3><div class="err" id="cmErr"></div><p class="modal-note">${noteHtml}</p><div class="actions"><button class="btn ghost" id="cmNo">Keep it</button><button class="btn ghost danger" id="cmYes">${esc(yesLabel)}</button></div></div></div>`;
  const close = () => host.innerHTML = '';
  $('cmNo').onclick = close;
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
  $('cmYes').onclick = async () => { try { await onYes(); close(); } catch (e) { const el = $('cmErr'); if (el) el.textContent = e.message; else toast(e.message, true); } };
}
// A hub-orders block (Central Kitchen or a Warehouse), grouped by order number so a multi-item
// order shows as one tracked order with its lines beneath it.
function hubOrdersBlock(title, list) {
  if (!list || !list.length) return `<div class="section"><h3>${esc(title)}</h3><div class="empty">No orders yet.</div></div>`;
  const groups = {};
  list.forEach(o => { const k = o.order_no || ('#' + o.id); (groups[k] = groups[k] || []).push(o); });
  // A line can be cancelled outright by the requester until it ships; once shipped (stock in
  // transit) they can only REQUEST the hub cancel it.
  const canCancelLine = (o) => (o.status === 'requested' || o.status === 'approved') && !(o.shipped_qty > 0.0005);
  const canReqCancel = (o) => o.status === 'shipped' && !o.cancel_requested;
  const rows = Object.values(groups).map(items => {
    const h = items[0];
    const anyCancelable = h.order_no && items.some(canCancelLine);
    const anyReqCancel = h.order_no && items.some(canReqCancel);
    const hdrBtns = `${anyCancelable ? `<button class="btn sm ghost danger" data-ocancel="${esc(h.order_no)}">Cancel order</button>` : ''}${anyReqCancel ? `<button class="btn sm ghost danger" data-oreqcancel="${esc(h.order_no)}">Request cancellation</button>` : ''}`;
    const hdr = `<tr class="grp"><td colspan="6"><div class="row-between" style="align-items:center;gap:.6rem"><div><strong>${esc(h.order_no || '(no order #)')}</strong> &nbsp; ${priorityBadge(h.priority)}${h.order_status ? ' &nbsp; ' + orderStatusChip(h.order_status) : ''} &nbsp; <span style="font-weight:400">${esc((h.created_at || '').slice(0, 10))}${h.requested_by_name ? ' · by ' + esc(h.requested_by_name) : ''}${h.order_reviewed_by_name ? ' · reviewed by ' + esc(h.order_reviewed_by_name) : ''}</span></div>${hdrBtns ? `<div style="display:flex;gap:.4rem">${hdrBtns}</div>` : ''}</div></td></tr>`;
    const body = items.map(o => `<tr><td>${esc(o.item_name)}${(o.approval === 'rejected' || o.approval === 'held') && o.approval_note ? `<div class="muted" style="font-size:.8rem;margin-top:.15rem">${o.approval === 'rejected' ? '✗ Rejected' : '⏸ Held'}: ${esc(o.approval_note)}</div>` : ''}</td><td class="num">${numf(o.requested_qty)} ${esc(o.unit)}</td><td class="num">${o.shipped_qty > 0 ? `${numf(o.shipped_qty)}${o.shipped_qty > o.requested_qty + 0.0005 ? ' <span class="badge gold">over</span>' : ''}` : '<span style="color:var(--muted)">—</span>'}</td><td class="num">${o.received_qty > 0 ? numf(o.received_qty) : '<span style="color:var(--muted)">—</span>'}</td><td>${o.approval === 'rejected' ? `<span class="badge out" title="${esc(o.approval_note || 'Rejected by the hub')}">rejected</span>` : o.approval === 'held' ? `<span class="badge gold" title="${esc(o.approval_note || 'On hold at the hub')}">held</span>` : lineStageChip(o.stage_label || 'Ready to ship')}${o.cancel_requested ? ` <span class="badge gold" title="${esc(o.cancel_reason || 'Cancellation requested')}">⏳ cancel requested</span>` : ''}</td><td><div class="actions-cell">${o.status === 'shipped' ? `<button class="btn sm" data-drecv="${o.id}">Mark received</button> <button class="btn sm ghost" data-dprecv="${o.id}" data-item="${esc(o.item_name)}" data-ship="${o.shipped_qty}" data-unit="${esc(o.unit)}">Partial</button>` : ''}${canCancelLine(o) ? `<button class="btn sm ghost danger" data-dcancel="${o.id}" data-item="${esc(o.item_name)}" data-ono="${esc(o.order_no || '')}">Cancel</button>` : ''}${canReqCancel(o) ? `<button class="btn sm ghost danger" data-reqcancel="${o.id}" data-item="${esc(o.item_name)}" data-ono="${esc(o.order_no || '')}">Request cancellation</button>` : ''}${o.cancel_requested ? `<button class="btn sm ghost" data-wdcancel="${o.id}" data-item="${esc(o.item_name)}">Withdraw request</button>` : ''}</div></td></tr>`).join('');
    return hdr + body;
  }).join('');
  return `<div class="section"><h3>${esc(title)}</h3><div class="table-wrap"><table><thead><tr><th>Item</th><th class="num">Ordered</th><th class="num">Shipped</th><th class="num">Received</th><th>Status</th><th>Actions</th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
}
async function renderOrders() {
  // The Central Kitchen restocks from vendors (never itself); every store orders CK-first.
  const atCK = S.section === 'central';
  const distQ = (p) => `/distribution${p}${p.includes('?') ? '&' : '?'}${invLoc() ? 'location_id=' + invLoc() : ''}`;
  const [avail, ckSugg, orders, vendors, ckOrders, hubsRes] = await Promise.all([
    atCK ? Promise.resolve({ items: [] }) : api(distQ('/availability')),
    atCK ? api('/inventory/reorder-suggestions?location_id=' + invLoc()) : Promise.resolve([]),
    api(invQ('/supply-orders')), api('/inventory/vendors'),
    atCK ? Promise.resolve({ orders: [] }) : api(distQ('/orders?scope=store')),
    atCK ? Promise.resolve({ hubs: [] }) : api('/distribution/hubs').catch(() => ({ hubs: [] })),
  ]);
  const sugg = atCK ? ckSugg : avail.items;
  // Split a store's hub orders into separate blocks by source — Central Kitchen vs each Warehouse
  // (they ship from different locations, so they're tracked separately).
  const hubs = hubsRes.hubs || [];
  const bySource = {}; (ckOrders.orders || []).forEach(o => { (bySource[o.source_location_id] = bySource[o.source_location_id] || []).push(o); });
  const ckHub = hubs.find(h => h.type === 'central_kitchen');
  const whHubs = hubs.filter(h => h.type === 'warehouse');
  const ckBlock = atCK ? '' : hubOrdersBlock('Central Kitchen orders', (ckHub && bySource[ckHub.id]) || []);
  const whBlocks = atCK ? '' : whHubs.map(w => hubOrdersBlock(shortLoc(w.name) + ' orders', bySource[w.id] || [])).join('');
  const needOf = (s) => (atCK ? s.suggested_qty : s.need);
  const ckTotal = atCK ? 0 : sugg.reduce((a, s) => a + s.from_ck, 0);
  $('view').innerHTML = `
    <div class="row-between"><h2 class="page">Orders & Reorder</h2>
      <button class="btn" id="newOrder">+ New order</button></div>
    <div class="section">
      <div class="row-between"><h3>Low stock — reorder <span style="font-weight:400;color:var(--muted);font-size:.85rem">${atCK ? 'the Central Kitchen restocks from vendors' : 'Central Kitchen first, vendors for the shortfall'}</span></h3>
        ${sugg.length ? (atCK
          ? `<button class="btn" id="createPO">Create vendor PO (${sugg.length})</button>`
          : `<div style="display:flex;gap:.5rem"><button class="btn" id="orderCK">Order all — CK first (${sugg.length})</button><button class="btn ghost" id="createPO">Vendor PO instead</button></div>`) : ''}</div>
      ${sugg.length ? `<div class="table-wrap"><table><thead><tr><th>Item</th><th class="num">On hand</th><th class="num">Need</th>${atCK ? '' : '<th class="num">🏭 From CK</th><th class="num">🚚 From vendor</th>'}<th class="num">Est. cost</th></tr></thead><tbody>
        ${sugg.map(s => `<tr><td>${esc(s.item_name)}</td><td class="num">${numf(s.quantity)}</td><td class="num"><strong>${numf(needOf(s))} ${esc(s.unit)}</strong></td>${atCK ? '' : `<td class="num">${s.from_ck > 0 ? `<span class="badge ok">${numf(s.from_ck)}</span>` : '<span style="color:var(--muted)">0</span>'}</td><td class="num">${s.from_vendor > 0 ? `<span class="badge gold">${numf(s.from_vendor)}</span>` : '<span style="color:var(--muted)">0</span>'}</td>`}<td class="num">${money(Math.round(needOf(s) * (s.unit_cost || 0) * 100) / 100)}</td></tr>`).join('')}
      </tbody></table></div>
      ${atCK ? '' : `<p class="sub" style="color:var(--muted);margin:.4rem 0 0">The Central Kitchen can cover <strong>${numf(ckTotal)}</strong> unit${ckTotal === 1 ? '' : 's'} right now; the rest is auto-drafted as vendor POs.</p>`}` : '<div class="empty">No items below par. Nothing to reorder.</div>'}
    </div>
    ${ckBlock}${whBlocks}
    <div class="section">
      <h3>Purchase / supply orders${atCK ? ' <span style="font-weight:400;color:var(--muted);font-size:.85rem">Central Kitchen → vendors</span>' : ''}</h3>
      ${orders.length ? `<div class="table-wrap"><table><thead><tr><th>Item</th><th class="num">Qty</th><th>Vendor</th><th>Status</th><th>Ordered by</th><th>Actions</th></tr></thead><tbody>
        ${orders.map(o => `<tr><td>${esc(o.item_name)}</td><td class="num">${numf(o.quantity)} ${esc(o.unit)}</td><td>${esc(o.vendor_name || '—')}</td><td>${orderBadge(o.status)}</td><td>${esc(o.ordered_by_name)}</td>
          <td><div class="actions-cell">${nextOrderActions(o)}</div></td></tr>`).join('')}
      </tbody></table></div>` : '<div class="empty">No orders yet.</div>'}
    </div>`;

  $('newOrder').onclick = () => openOrderModal();
  const orderCK = $('orderCK');
  if (orderCK) orderCK.onclick = () => modal('Order all — Central Kitchen first', [
    { key: 'reason', label: 'Reason / note (for audit)' },
  ], async (v) => { const r = await api('/distribution/order', { method: 'POST', body: JSON.stringify({ location_id: invLoc(), reason: v.reason || '', items: sugg.map(s => ({ item_id: s.id, item_name: s.item_name, quantity: s.need })) }) }); toast(`Placed ${r.created} order${r.created === 1 ? '' : 's'} — Central Kitchen first`); invRefresh(); }, 'Place order');
  const createPO = $('createPO');
  if (createPO) createPO.onclick = () => {
    const vOpts = [{ value: '', label: '— No vendor —' }].concat(vendors.map(v => ({ value: v.id, label: v.name })));
    modal(atCK ? 'Central Kitchen — vendor purchase order' : 'Vendor purchase order (skip Central Kitchen)', [
      { key: 'vendor_id', label: 'Vendor', type: 'select', options: vOpts, value: '' },
      { key: 'reason', label: 'Reason / note (for audit)' },
    ], async (v) => { const r = await api('/inventory/reorder/create', { method: 'POST', body: JSON.stringify({ location_id: invLoc(), vendor_id: v.vendor_id || null, reason: v.reason || '', items: sugg.map(s => ({ item_id: s.id, quantity: needOf(s) })) }) }); toast(`Created ${r.created} vendor order lines`); invRefresh(); }, 'Create PO');
  };
  $('view').querySelectorAll('[data-drecv]').forEach(b => b.onclick = async () => {
    try { await api('/distribution/orders/' + b.dataset.drecv, { method: 'PUT', body: JSON.stringify({ status: 'received' }) }); toast('Received into inventory'); invRefresh(); }
    catch (e) { toast(e.message, true); }
  });
  // Partially received — the store got fewer than were shipped. Record the actual amount; the shortfall
  // is dropped and the order is flagged Partially Received.
  $('view').querySelectorAll('[data-dprecv]').forEach(b => b.onclick = () => {
    const ship = parseFloat(b.dataset.ship) || 0;
    modal(`Partially received — ${b.dataset.item}`, [
      { type: 'note', label: `How much did you actually receive? Shipped: ${numf(ship)} ${b.dataset.unit}. The rest is logged short (not re-sent).` },
      { key: 'qty', label: `Amount received (${b.dataset.unit})`, type: 'number', step: 'any', value: ship },
    ], async (v) => {
      const qty = Math.max(0, parseFloat(v.qty) || 0);
      if (qty > ship + 0.0005) throw new Error(`Can't receive more than the ${numf(ship)} ${b.dataset.unit} shipped — use Mark received.`);
      const r = await api('/distribution/orders/' + b.dataset.dprecv, { method: 'PUT', body: JSON.stringify({ status: 'received', received_qty: qty }) });
      toast(r.short ? `Received ${numf(qty)} ${b.dataset.unit} — logged short` : 'Received into inventory'); invRefresh();
    }, 'Confirm received');
  });
  // Requester cancels a single item from an order (before it ships).
  $('view').querySelectorAll('[data-dcancel]').forEach(b => b.onclick = () => {
    confirmModal(`Cancel ${b.dataset.item || 'this item'}?`,
      `This removes <strong>${esc(b.dataset.item || 'the item')}</strong>${b.dataset.ono ? ` from order <strong>${esc(b.dataset.ono)}</strong>` : ''} and cancels any vendor order drafted for its shortfall. You can re-order it anytime.`,
      'Cancel item',
      async () => { await api('/distribution/orders/' + b.dataset.dcancel, { method: 'PUT', body: JSON.stringify({ status: 'cancelled' }) }); toast('Item cancelled'); invRefresh(); });
  });
  // Requester cancels a whole (multi-item) order by its order number (lines not yet shipped).
  $('view').querySelectorAll('[data-ocancel]').forEach(b => b.onclick = () => {
    confirmModal(`Cancel order ${b.dataset.ocancel}?`,
      `This cancels every item on order <strong>${esc(b.dataset.ocancel)}</strong> that hasn't shipped yet, plus any vendor orders drafted for the shortfall. Anything already shipped or received is kept.`,
      'Cancel order',
      async () => { const r = await api('/distribution/cancel-order', { method: 'POST', body: JSON.stringify({ order_no: b.dataset.ocancel }) }); toast(`Order cancelled — ${r.cancelled} item${r.cancelled === 1 ? '' : 's'}${r.blocked ? ` (${r.blocked} kept — already shipped)` : ''}`); invRefresh(); });
  });
  // Already shipped — the requester asks the hub to cancel (recall). Per item…
  $('view').querySelectorAll('[data-reqcancel]').forEach(b => b.onclick = () => {
    modal(`Request cancellation of ${b.dataset.item || 'this item'}?`, [
      { type: 'note', label: `This item has already shipped${b.dataset.ono ? ` on order ${b.dataset.ono}` : ''}, so the stock is on its way. The hub will be asked to recall it — don't receive it until they respond.` },
      { key: 'reason', label: 'Reason (optional)' },
    ], async (v) => { await api('/distribution/orders/' + b.dataset.reqcancel + '/request-cancel', { method: 'POST', body: JSON.stringify({ reason: v.reason || '' }) }); toast('Cancellation requested — the hub was notified'); invRefresh(); }, 'Send request');
  });
  // …or for every shipped item on the order.
  $('view').querySelectorAll('[data-oreqcancel]').forEach(b => b.onclick = () => {
    modal(`Request cancellation of order ${b.dataset.oreqcancel}?`, [
      { type: 'note', label: `The shipped items on this order will be flagged for the hub to recall — don't receive them until the hub responds.` },
      { key: 'reason', label: 'Reason (optional)' },
    ], async (v) => { const r = await api('/distribution/request-cancel-order', { method: 'POST', body: JSON.stringify({ order_no: b.dataset.oreqcancel, reason: v.reason || '' }) }); toast(`Cancellation requested for ${r.requested} item${r.requested === 1 ? '' : 's'} — the hub was notified`); invRefresh(); }, 'Send request');
  });
  // Requester withdraws a pending cancellation request.
  $('view').querySelectorAll('[data-wdcancel]').forEach(b => b.onclick = () => {
    confirmModal('Withdraw cancellation request?',
      `This withdraws your request to cancel <strong>${esc(b.dataset.item || 'this item')}</strong>. The hub will deliver it as normal.`,
      'Withdraw request',
      async () => { await api('/distribution/orders/' + b.dataset.wdcancel + '/withdraw-cancel', { method: 'POST', body: '{}' }); toast('Request withdrawn'); invRefresh(); });
  });
  $('view').querySelectorAll('[data-order]').forEach(b => b.onclick = async () => {
    try { await api('/inventory/order/' + b.dataset.order, { method: 'PUT', body: JSON.stringify({ status: b.dataset.status }) }); toast('Order ' + b.dataset.status); invRefresh(); }
    catch (e) { toast(e.message, true); }
  });
}
function distBadge(s) { const m = { requested: 'gold', approved: 'gold', shipped: 'blue', received: 'ok', cancelled: 'out' }; return `<span class="badge ${m[s] || 'gray'}">${s}</span>`; }
function orderBadge(s) { const m = { pending: 'gray', approved: 'gold', shipped: 'gold', received: 'ok', cancelled: 'out' }; return `<span class="badge ${m[s] || 'gray'}">${s}</span>`; }
function nextOrderActions(o) {
  const steps = { pending: 'approved', approved: 'shipped', shipped: 'received' };
  let html = '';
  if (steps[o.status]) html += `<button class="btn sm" data-order="${o.id}" data-status="${steps[o.status]}">Mark ${steps[o.status]}</button>`;
  if (o.status !== 'received' && o.status !== 'cancelled') html += `<button class="btn sm ghost" data-order="${o.id}" data-status="cancelled">Cancel</button>`;
  return html || '—';
}

// ── Transfers ──────────────────────────────────────────────────────────────
// Render a stored UTC timestamp ("YYYY-MM-DD HH:MM:SS") as a compact local date + time for audit.
function dtLocal(s) {
  if (!s) return '—';
  const d = new Date(String(s).replace(' ', 'T') + (String(s).endsWith('Z') ? '' : 'Z'));
  return isNaN(d) ? esc(String(s).slice(0, 16)) : esc(d.toLocaleString([], { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }));
}
async function renderTransfers() {
  const [items, reqs] = await Promise.all([api(invQ('/')), api(invQ('/transfer-requests'))]);
  const others = S.locations.filter(l => String(l.id) !== String(invLoc()));
  const by = (name) => `<div class="muted" style="font-size:.78rem">by ${esc(name || '—')}</div>`;
  $('view').innerHTML = `
    <div class="row-between"><h2 class="page">Transfers</h2>
      <button class="btn" id="newTransfer" ${others.length ? '' : 'disabled'}>+ Direct transfer</button></div>
    <p class="sub" style="margin:-.5rem 0 1rem;color:var(--muted)">Transfers are two-step: the stock leaves the source right away and sits <strong>in transit</strong> until the destination <strong>receives</strong> it (by scanning, or Mark received here). Each transfer records <strong>when</strong> it was created and received, and <strong>by whom</strong>, for audit.</p>
    <div class="table-wrap"><table><thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Recv'd</th><th>From → To</th><th>Status</th><th>Created</th><th>Received</th><th>Actions</th></tr></thead><tbody>
      ${reqs.length ? reqs.map(r => { const toMe = String(r.to_location_id) === String(invLoc()), fromMe = String(r.from_location_id) === String(invLoc());
        return `<tr><td>${esc(r.item_name)}</td><td class="num">${numf(r.quantity)} ${esc(r.unit || '')}</td><td class="num">${r.received_qty > 0 ? `${numf(r.received_qty)}/${numf(r.quantity)}` : '<span style="color:var(--muted)">—</span>'}</td><td>${esc(r.from_location_name)} → ${esc(r.to_location_name)}</td><td>${orderBadge(r.status)}</td>
          <td style="white-space:nowrap">${dtLocal(r.created_at)}${by(r.requested_by_name)}</td>
          <td style="white-space:nowrap">${r.received_at ? dtLocal(r.received_at) + by(r.received_by_name) : '<span style="color:var(--muted)">—</span>'}</td>
          <td><div class="actions-cell">${r.status === 'in_transit' && toMe ? `<button class="btn sm" data-trecv="${r.id}">Mark received</button>` : ''}${r.status === 'in_transit' && fromMe ? `<button class="btn sm ghost danger" data-tcancel="${r.id}">Cancel</button>` : ''}</div></td></tr>`; }).join('') : '<tr><td colspan="8" class="empty">No transfers.</td></tr>'}
    </tbody></table></div>`;
  $('view').querySelectorAll('[data-trecv]').forEach(b => b.onclick = async () => {
    try { const r = await api('/inventory/transfer-request/' + b.dataset.trecv, { method: 'PUT', body: JSON.stringify({ status: 'received' }) }); toast(r.transfer && r.transfer.closed ? 'Transfer received & closed' : 'Received (still open)'); invRefresh(); }
    catch (e) { toast(e.message, true); }
  });
  $('view').querySelectorAll('[data-tcancel]').forEach(b => b.onclick = () => modal('Cancel this transfer?', [{ key: 'ok', label: 'The undelivered amount is returned to the source. Type CANCEL to confirm.', placeholder: 'CANCEL' }],
    async (v) => { if ((v.ok || '').trim().toUpperCase() !== 'CANCEL') throw new Error('Type CANCEL to confirm.'); await api('/inventory/transfer-request/' + b.dataset.tcancel, { method: 'PUT', body: JSON.stringify({ status: 'cancelled' }) }); toast('Transfer cancelled — stock returned'); invRefresh(); }, 'Cancel transfer'));
  const nt = $('newTransfer');
  if (nt && others.length) nt.onclick = () => modal('Direct transfer', [
    { key: 'item_id', label: 'Item', type: 'select', options: items.map(i => ({ value: i.id, label: `${i.item_name} (${numf(i.quantity)} ${i.unit})` })) },
    { key: 'to_location_id', label: 'To location', type: 'select', options: others.map(l => ({ value: l.id, label: l.name })) },
    { key: 'quantity', label: 'Quantity', type: 'number' },
  ], async (v) => { await api('/inventory/transfer', { method: 'POST', body: JSON.stringify({ item_id: v.item_id, from_location_id: invLoc(), to_location_id: v.to_location_id, quantity: v.quantity }) }); toast('Sent — now in transit, awaiting receipt'); invRefresh(); });
}

// ── Lots & Expiry ──────────────────────────────────────────────────────────
async function renderLots() {
  const [lots, exp] = await Promise.all([api(invQ('/lots')), api(invQ('/expiring?days=14'))]);
  $('view').innerHTML = `
    <h2 class="page">Lots & Expiry</h2>
    <div class="kpis">
      <div class="card"><div class="label">Active lots</div><div class="value">${lots.length}</div></div>
      <div class="card"><div class="label">Expired</div><div class="value ${exp.expired ? 'bad' : ''}">${exp.expired}</div></div>
      <div class="card"><div class="label">Expiring ≤ 14 days</div><div class="value ${exp.soon ? 'warn' : ''}">${exp.soon}</div></div>
    </div>
    <div class="table-wrap"><table><thead><tr><th>Item</th><th>Lot</th><th class="num">Remaining</th><th class="num">Unit cost</th><th>Expiry</th><th>Received</th><th>Actions</th></tr></thead><tbody>
      ${lots.length ? lots.map(l => `<tr><td>${esc(l.item_name)}</td><td class="mono">${esc(l.lot_code || '—')}</td><td class="num">${numf(l.quantity)} ${esc(l.unit)}</td><td class="num">${money(l.unit_cost)}</td><td>${l.expiry_date ? esc(l.expiry_date) : '<span class="badge gray">none</span>'}</td><td class="mono">${esc((l.received_at || '').slice(0, 10))}</td><td><button class="btn sm ghost" data-discard="${l.id}">Discard</button></td></tr>`).join('') : '<tr><td colspan="7" class="empty">No active lots.</td></tr>'}
    </tbody></table></div>`;
  $('view').querySelectorAll('[data-discard]').forEach(b => b.onclick = () => modal('Discard lot', [{ key: 'reason', label: 'Reason', value: 'Expired' }],
    async (v) => { await api('/inventory/lots/' + b.dataset.discard + '/discard', { method: 'POST', body: JSON.stringify(v) }); toast('Lot discarded'); invRefresh(); }, 'Discard'));
}

// ── Vendors ────────────────────────────────────────────────────────────────
async function renderVendors() {
  const vendors = await api(invQ('/vendors'));   // per-location list (CK shows its master list)
  const canManage = myCap('manage');
  const inCk = S.section === 'central';
  $('view').innerHTML = `
    <div class="row-between"><h2 class="page">Vendors</h2>${canManage ? '<button class="btn" id="addVendor">+ Add vendor</button>' : ''}</div>
    ${inCk ? '<p class="sub" style="margin:-.5rem 0 1rem;color:var(--muted)">Central Kitchen master list — adding or editing a vendor here copies it to <strong>every location</strong>. Stores can still add their own local vendors (those stay put).</p>' : ''}
    <div class="table-wrap"><table><thead><tr><th>Name</th><th>Contact</th><th>Phone</th><th>Email</th><th class="num">Lead time</th><th>Notes</th>${canManage ? '<th>Actions</th>' : ''}</tr></thead><tbody>
      ${vendors.length ? vendors.map(v => `<tr><td><strong>${esc(v.name)}</strong></td><td>${esc(v.contact_name || '—')}</td><td>${esc(v.phone || '—')}</td><td>${esc(v.email || '—')}</td><td class="num">${v.lead_time_days}d</td><td>${esc(v.notes || '')}</td>${canManage ? `<td><button class="btn sm ghost" data-ved="${v.id}">Edit</button></td>` : ''}</tr>`).join('') : `<tr><td colspan="${canManage ? 7 : 6}" class="empty">No vendors.</td></tr>`}
    </tbody></table></div>`;
  const vfields = (v) => [
    { key: 'name', label: 'Name', value: v ? v.name : '' }, { key: 'contact_name', label: 'Contact name', value: v ? (v.contact_name || '') : '' },
    { key: 'phone', label: 'Phone', value: v ? (v.phone || '') : '' }, { key: 'email', label: 'Email', value: v ? (v.email || '') : '' },
    { key: 'lead_time_days', label: 'Lead time (days)', type: 'number', value: v ? v.lead_time_days : 1 }, { key: 'notes', label: 'Notes', value: v ? (v.notes || '') : '' },
  ];
  const av = $('addVendor');
  if (av) av.onclick = () => modal('Add vendor', vfields(null), async (val) => {
    const r = await api('/inventory/vendors', { method: 'POST', body: JSON.stringify(Object.assign({ location_id: invLoc() }, val)) });
    toast(r.replicated ? `Vendor added — copied to ${r.replicated} location${r.replicated === 1 ? '' : 's'}` : 'Vendor added'); invRefresh();
  });
  $('view').querySelectorAll('[data-ved]').forEach(b => b.onclick = () => {
    const v = vendors.find(x => x.id == b.dataset.ved);
    modal(`Edit — ${v.name}`, vfields(v), async (val) => { await api('/inventory/vendors/' + v.id, { method: 'PUT', body: JSON.stringify(val) }); toast(inCk ? 'Vendor updated — synced to all locations' : 'Vendor updated'); invRefresh(); }, 'Save');
  });
}

// ── Reports (valuation & COGS) ──────────────────────────────────────────────
async function renderReports() {
  const val = await api(invQ('/valuation'));
  const max = Math.max(1, ...val.by_category.map(c => c.value || 0));
  $('view').innerHTML = `
    <h2 class="page">Reports</h2>
    <div class="kpis">
      <div class="card"><div class="label">Inventory value (on hand)</div><div class="value">${money(val.total_value)}</div></div>
      <div class="card"><div class="label">Consumed cost (30d COGS)</div><div class="value">${money(val.consumed_cost)}</div></div>
    </div>
    <div class="section"><h3>Value by category</h3>
      <div class="table-wrap"><table><thead><tr><th>Category</th><th class="num">Value</th><th style="width:40%">Share</th></tr></thead><tbody>
        ${val.by_category.map(c => `<tr><td>${esc(c.category)}</td><td class="num">${money(c.value)}</td><td><div style="background:var(--gold-soft);border-radius:6px;height:14px"><div style="background:var(--gold);height:14px;border-radius:6px;width:${((c.value || 0) / max * 100).toFixed(0)}%"></div></div></td></tr>`).join('')}
      </tbody></table></div>
      <p class="sub" style="margin-top:.8rem">COGS window: ${val.start} → ${val.end}</p>
    </div>`;
}

// ── Activity (transactions, waste, counts) ──────────────────────────────────
const ACTION_LABEL = {
  // Inventory
  order_create: ['Order created', 'gold'], order_status: ['Order updated', 'gold'], order_received: ['Order received', 'ok'],
  reorder_create: ['Reorder → PO', 'gold'], transfer: ['Transfer', 'gold'], transfer_status: ['Transfer updated', 'gold'],
  transfer_received: ['Transfer received', 'ok'], transfer_request_create: ['Transfer requested', 'gold'],
  stock_received: ['Stock received', 'ok'], item_create: ['Item added', 'gray'],
  item_update: ['Item edited', 'gray'], item_delete: ['Item removed', 'out'], waste_logged: ['Waste', 'out'],
  cycle_count: ['Cycle count', 'gray'], lot_discarded: ['Lot discarded', 'out'],
  vendor_create: ['Vendor added', 'gray'], vendor_update: ['Vendor edited', 'gray'], vendor_delete: ['Vendor removed', 'out'],
  // Central Kitchen distribution
  distribution_order: ['CK order placed', 'blue'], distribution_ship: ['CK shipped', 'blue'],
  distribution_receive: ['CK received', 'ok'], distribution_cancel: ['CK order cancelled', 'out'],
  ck_stock_update: ['CK stock curated', 'gray'],
  // Central Kitchen production & HR
  ck_generate_requests: ['CK demand generated', 'gray'], ck_product_create: ['CK product added', 'gray'],
  ck_product_update: ['CK product edited', 'gray'], ck_recipe_set: ['CK recipe set', 'gray'],
  ck_production: ['CK production run', 'blue'], ck_fulfill: ['CK fulfilled store', 'ok'],
  ck_task_create: ['CK task added', 'gray'], ck_task_complete: ['CK task done', 'ok'],
  ck_shift_create: ['CK shift added', 'gray'], ck_clock_in: ['CK clock-in', 'gray'], ck_clock_out: ['CK clock-out', 'gray'],
};
function auditSummary(a) {
  const d = a.detail || {};
  const bits = [];
  const label = d.item || d.name || d.title || d.product;
  if (label) bits.push(esc(label));
  if (d.quantity != null) bits.push('qty ' + numf(d.quantity));
  else if (d.qty != null) bits.push('qty ' + numf(d.qty));
  if (d.source) bits.push(esc(d.source));
  if (d.status) bits.push('→ ' + esc(d.status));
  if (d.count != null) bits.push(d.count + (d.count === 1 ? ' line' : ' lines'));
  if (d.lines != null) bits.push(d.lines + (d.lines === 1 ? ' line' : ' lines'));
  if (d.ingredients != null) bits.push(d.ingredients + ' ingredients');
  if (d.hours != null) bits.push(numf(d.hours) + 'h');
  if (d.reason) bits.push(esc(d.reason));
  return bits.join(' · ');
}

async function renderActivity() {
  const [txns, waste, counts, audit] = await Promise.all([api(invQ('/transactions')), api(invQ('/waste')), api(invQ('/counts')), api('/inventory/audit')]);
  const typeBadge = (t) => ({ in: '<span class="badge ok">IN</span>', out: '<span class="badge out">OUT</span>', transfer_sent: '<span class="badge gold">TRANSFER</span>' }[t] || t);
  // Every inventory, central-kitchen and distribution action we have a label for —
  // the full audit trail for those modules (see ACTION_LABEL).
  const logged = audit.filter(a => ACTION_LABEL[a.action]);
  $('view').innerHTML = `
    <h2 class="page">Activity</h2>
    <div class="section"><h3>Activity log — who did what <span style="font-weight:400;color:var(--muted);font-size:.85rem">(inventory · central kitchen · distribution — every logged action)</span></h3>
      <div class="table-wrap"><table><thead><tr><th>When</th><th>Action</th><th>Details</th><th>Who</th></tr></thead><tbody>
        ${logged.length ? logged.map(a => { const [lbl, tone] = ACTION_LABEL[a.action] || [a.action, 'gray']; return `<tr><td class="mono">${esc((a.created_at || '').slice(0, 16))}</td><td><span class="badge ${tone}">${lbl}</span></td><td>${auditSummary(a)}</td><td><strong>${esc(a.user_name || '—')}</strong>${a.user_role ? ` <span style="color:var(--muted)">· ${esc(a.user_role)}</span>` : ''}</td></tr>`; }).join('') : '<tr><td colspan="4" class="empty">No activity logged yet.</td></tr>'}
      </tbody></table></div>
    </div>
    <div class="section"><h3>Movement ledger</h3>
      <div class="table-wrap"><table><thead><tr><th>When</th><th>Item</th><th>Type</th><th class="num">Qty</th><th>By</th><th>Notes</th></tr></thead><tbody>
        ${txns.length ? txns.map(t => `<tr><td class="mono">${esc((t.created_at || '').slice(0, 16))}</td><td>${esc(t.item_name)}</td><td>${typeBadge(t.type)}</td><td class="num">${numf(t.quantity)} ${esc(t.unit)}</td><td>${esc(t.user_name || '—')}</td><td>${esc(t.notes || '')}</td></tr>`).join('') : '<tr><td colspan="6" class="empty">No transactions.</td></tr>'}
      </tbody></table></div>
    </div>
    <div class="section"><h3>Waste log</h3>
      <div class="table-wrap"><table><thead><tr><th>When</th><th>Item</th><th class="num">Qty</th><th>Reason</th><th>By</th></tr></thead><tbody>
        ${waste.length ? waste.map(w => `<tr><td class="mono">${esc((w.created_at || '').slice(0, 16))}</td><td>${esc(w.item_name)}</td><td class="num">${numf(w.quantity)} ${esc(w.unit)}</td><td>${esc(w.reason || '—')}</td><td>${esc(w.user_name || '—')}</td></tr>`).join('') : '<tr><td colspan="5" class="empty">No waste logged.</td></tr>'}
      </tbody></table></div>
    </div>
    <div class="section"><h3>Cycle counts</h3>
      <div class="table-wrap"><table><thead><tr><th>When</th><th>Item</th><th class="num">System</th><th class="num">Counted</th><th class="num">Variance</th><th>By</th></tr></thead><tbody>
        ${counts.length ? counts.map(c => `<tr><td class="mono">${esc((c.created_at || '').slice(0, 16))}</td><td>${esc(c.item_name)}</td><td class="num">${numf(c.system_qty)}</td><td class="num">${numf(c.counted_qty)}</td><td class="num">${c.variance > 0 ? '+' : ''}${numf(c.variance)}</td><td>${esc(c.user_name || '—')}</td></tr>`).join('') : '<tr><td colspan="6" class="empty">No counts yet.</td></tr>'}
      </tbody></table></div>
    </div>`;
}

// ── Section: Overview ──────────────────────────────────────────────────────
// Jump straight into a location's detail tab (used by the manager dashboard).
function openLocationDetail(locId, tab) {
  S.section = 'locations'; setActiveNav('locations');
  const meta = SECTIONS.find(s => s[0] === 'locations');
  $('pageTitle').textContent = meta ? meta[2] : 'Locations';
  $('locPicker').classList.add('hidden');
  S.locView = 'detail'; S.locDetailId = locId; S.locTab = tab || 'details';
  renderLocationsSection();
}

// A Messages link + unread badge for the Overview hero (every role lands here).
function msgHeroLink() {
  return `<button class="msg-hero-link" data-goto="messages">✉️ Messages${S.unread ? ` <span class="nav-badge">${S.unread}</span>` : ''}</button>`;
}

async function renderOverview() {
  // Auto-refresh the dashboard every 2 minutes so KPIs and the Toast "last pulled"
  // figure stay current without a manual reload. Pauses while a modal is open.
  clearTimeout(S._ovTimer);
  S._ovTimer = setTimeout(function tick() {
    if (S.section !== 'overview') return;
    if ($('modalHost') && $('modalHost').innerHTML) { S._ovTimer = setTimeout(tick, 120000); return; }
    renderOverview();
  }, 120000);
  const scope = roleScopeOf(S.user.role);
  if (scope === 'self') return renderSelfOverview();
  if (myCap('manage') && scope === 'location' && S.user.location_id) return renderManagerDashboard();
  let dash = null;
  if (myCap('ops')) { try { dash = await api(invQ('/dashboard')); } catch { /* no access */ } }
  let staffCount = null;
  if (myCap('manage')) {
    try { staffCount = (await api('/staff')).length; } catch { staffCount = null; }
  }
  const locName = (S.locations.find(l => String(l.id) === String(S.loc)) || {}).name || '';
  const quick = allowedSections().filter(s => s[0] !== 'overview');
  $('view').innerHTML = `
    <div class="overview-hero">
      <h2>Welcome, ${esc(S.user.name.split(' ')[0])}</h2>
      <p>Enterprise Restaurant Management System · <span class="role-chip">${esc(roleLabel(S.user.role))}</span></p>
      ${msgHeroLink()}
    </div>
    ${myCap('scheduled') ? '<div id="clockBanner" class="clock-banner"></div>' : ''}
    <div class="kpis">
      <div class="card"><div class="label">Locations</div><div class="value">${S.locations.length}</div></div>
      ${staffCount != null ? `<div class="card"><div class="label">Staff</div><div class="value">${staffCount}</div></div>` : ''}
      ${dash ? `<div class="card"><div class="label">Inventory value${locName ? ' · ' + esc(locName.replace('Pho Ha Noi — ', '')) : ''}</div><div class="value">${money(dash.total_value)}</div></div>
      <div class="card"><div class="label">Below minimum</div><div class="value ${dash.low_stock ? 'warn' : ''}">${dash.low_stock}</div></div>
      <div class="card"><div class="label">Expiring ≤ 7 days</div><div class="value ${dash.expiring_7d ? 'bad' : ''}">${dash.expiring_7d}</div></div>` : ''}
    </div>
    <div id="toastSalesPanel"></div>
    <div class="section"><h3>Jump to a section</h3>
      <div class="quick-grid">
        ${quick.map(([k, icon, label]) => `<button class="quick-card" data-goto="${k}"><span class="q-icon">${icon}</span><span>${esc(label)}</span></button>`).join('')}
      </div>
    </div>`;
  $('view').querySelectorAll('[data-goto]').forEach(b => b.onclick = () => showSection(b.dataset.goto));
  if (myCap('scheduled')) renderClockBanner();
  fillToastSales('toastSalesPanel');
}

// Toast sales panel for a dashboard: each mapped location's latest synced day.
// Silently renders nothing if Toast isn't set up / no location is mapped.
async function fillToastSales(elId) {
  const el = $(elId); if (!el) return;
  let d; try { d = await api('/toast/sales/overview'); } catch { return; }
  const rows = (d.locations || []).filter(r => r.summary);
  if (!rows.length) return;
  const card = (r) => { const s = r.summary; return `<div class="card tsale-card tsale-click" role="button" tabindex="0"
      data-loc="${r.location_id}" data-date="${esc(r.business_date)}" data-name="${esc(shortLoc(r.location_name))}"
      title="Click for a breakdown by dining option (Dine In, Take Out, delivery…)">
    <div class="tsale-head"><span class="tsale-loc">${esc(shortLoc(r.location_name))}</span><span class="tsale-date">${esc(fmtDay(r.business_date))}</span></div>
    <div class="tsale-net" title="Net sales (pre-tax)">${money(s.net_sales)}</div>
    <div class="tsale-sub">${(s.orders || 0).toLocaleString()} orders · ${(s.guests || 0).toLocaleString()} guests</div>
    <div class="tsale-total">${money(s.total)} <span>with tax &amp; tips</span></div>
    <div class="tsale-more">🍽️ By dining option ›</div>
  </div>`; };
  el.innerHTML = `<div class="section"><div class="row-between"><h3>🔌 Toast sales <span style="font-weight:400;color:var(--muted);font-size:.82rem">— latest synced day per location</span></h3>
      ${myCap('exec') ? '<button class="btn sm ghost" data-goto="integrations">Manage →</button>' : ''}</div>
    <div class="tsale-pulled">${d.last_pulled_at ? `⏱ Last pulled from Toast: <strong>${esc(fmtPulled(d.last_pulled_at))}</strong>` : 'Not pulled yet'}</div>
    <div class="kpis tsale-grid">${rows.map(card).join('')}</div></div>`;
  el.querySelectorAll('[data-goto]').forEach(b => b.onclick = () => showSection(b.dataset.goto));
  el.querySelectorAll('.tsale-click').forEach(c => {
    const open = () => showDiningBreakdown(c.dataset.loc, c.dataset.date, c.dataset.name);
    c.onclick = open;
    c.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } };
  });
}

// Shared "By payment type" table (Cash / Credit card / Gift card / Other) — used by the
// dashboard popup and the Sales Analytics Summary report.
function paymentTableHtml(pays) {
  if (!pays || !pays.length) return '';
  const t = pays.reduce((a, p) => ({ payments: a.payments + p.payments, amount: a.amount + p.amount, tips: a.tips + p.tips }), { payments: 0, amount: 0, tips: 0 });
  return `<h4 style="margin:1rem 0 .3rem">By payment type <span style="font-weight:400;color:var(--muted);font-size:.78rem">— amount collected &amp; tips per tender (credit split by card brand)</span></h4>
    <div class="table-wrap"><table><thead><tr><th>Payment type</th><th class="num">Payments</th><th class="num">Amount</th><th class="num">Tips</th></tr></thead>
    <tbody>${pays.map(p => `<tr><td><strong>${esc(p.name)}</strong></td><td class="num">${p.payments.toLocaleString()}</td><td class="num">${money(p.amount)}</td><td class="num">${money(p.tips)}</td></tr>`).join('')}</tbody>
    <tfoot><tr><td><strong>Total</strong></td><td class="num"><strong>${t.payments.toLocaleString()}</strong></td><td class="num"><strong>${money(t.amount)}</strong></td><td class="num"><strong>${money(t.tips)}</strong></td></tr></tfoot></table></div>`;
}

// Cross-tab: amount collected per payment tender for each dining option.
function payByDiningTableHtml(pbd) {
  if (!pbd || !pbd.rows || !pbd.rows.length) return '';
  const cols = pbd.columns || [];
  const head = `<tr><th>Dining option</th>${cols.map(c => `<th class="num">${esc(c.name)}</th>`).join('')}<th class="num">Total</th></tr>`;
  const body = pbd.rows.map(r => `<tr><td><strong>${esc(r.name)}</strong></td>${cols.map(c => `<td class="num">${money(r[c.key] || 0)}</td>`).join('')}<td class="num"><strong>${money(r.total || 0)}</strong></td></tr>`).join('');
  const foot = `<tr><td><strong>Total</strong></td>${cols.map(c => `<td class="num"><strong>${money(pbd.totals[c.key] || 0)}</strong></td>`).join('')}<td class="num"><strong>${money(pbd.totals.total || 0)}</strong></td></tr>`;
  return `<h4 style="margin:1rem 0 .3rem">Payment type by dining option <span style="font-weight:400;color:var(--muted);font-size:.78rem">— amount collected per tender for each dining type</span></h4>
    <div class="table-wrap"><table><thead>${head}</thead><tbody>${body}</tbody><tfoot>${foot}</tfoot></table></div>`;
}

// Popup: one day's sales for a location split by dining option (Dine In / Take Out /
// DoorDash …) and by payment type, opened from the dashboard Toast-sales card. Read-only.
async function showDiningBreakdown(locId, date, name) {
  const host = $('modalHost');
  host.innerHTML = `<div class="modal-bg"><div class="modal modal-wide"><div id="dinDetail" class="empty">Loading…</div><div class="actions"><button class="btn ghost" id="dinClose">Close</button></div></div></div>`;
  const close = () => host.innerHTML = ''; $('dinClose').onclick = close;
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
  try {
    const d = await api(`/toast/sales/dining?location_id=${encodeURIComponent(locId)}&business_date=${encodeURIComponent(date)}`);
    const opts = d.options || [];
    const t = opts.reduce((a, o) => ({ orders: a.orders + o.orders, guests: a.guests + o.guests, net: a.net + o.net_sales, tax: a.tax + o.tax, tips: a.tips + o.tips }), { orders: 0, guests: 0, net: 0, tax: 0, tips: 0 });
    $('dinDetail').innerHTML = `
      <h3 style="margin:0 0 .1rem">${esc(name)} — by dining option</h3>
      <div style="color:var(--muted);font-size:.82rem;margin-bottom:.6rem">${esc(fmtDay(date))} · pre-tax sales, sales with tax, and tips per dining type</div>
      ${opts.length ? `<div class="table-wrap"><table><thead><tr><th>Dining option</th><th class="num">Orders</th><th class="num">Guests</th><th class="num">Pre-tax</th><th class="num">With tax</th><th class="num">Tips</th></tr></thead>
        <tbody>${opts.map(o => `<tr><td><strong>${esc(o.name)}</strong></td><td class="num">${o.orders.toLocaleString()}</td><td class="num">${o.guests.toLocaleString()}</td><td class="num">${money(o.net_sales)}</td><td class="num">${money(o.net_sales + o.tax)}</td><td class="num">${money(o.tips)}</td></tr>`).join('')}</tbody>
        <tfoot><tr><td><strong>Total</strong></td><td class="num"><strong>${t.orders.toLocaleString()}</strong></td><td class="num"><strong>${t.guests.toLocaleString()}</strong></td><td class="num"><strong>${money(t.net)}</strong></td><td class="num"><strong>${money(t.net + t.tax)}</strong></td><td class="num"><strong>${money(t.tips)}</strong></td></tr></tfoot></table></div>` : '<div class="empty">No dining data for this day.</div>'}
      ${paymentTableHtml(d.payments)}
      ${payByDiningTableHtml(d.payment_by_dining)}`;
  } catch (e) { $('dinDetail').innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}
// Format a stored UTC 'YYYY-MM-DD HH:MM:SS' timestamp as friendly Pacific local time.
function fmtPulled(s) {
  const t = Date.parse(String(s).replace(' ', 'T') + 'Z'); if (!Number.isFinite(t)) return s;
  const d = new Date(t), now = Date.now(); const mins = Math.round((now - t) / 60000);
  const clock = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' }).format(d);
  const day = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric' }).format(d);
  const ago = mins < 1 ? 'just now' : mins < 60 ? `${mins} min ago` : mins < 1440 ? `${Math.round(mins / 60)} h ago` : `${Math.round(mins / 1440)} d ago`;
  return `${day}, ${clock} PT (${ago})`;
}

// ── Manager dashboard (the Overview a manager lands on) ──────────────────────
async function renderManagerDashboard() {
  const loc = S.user.location_id;
  const safe = (p, fb) => p.then(x => x).catch(() => fb);
  const [week, overview, reorder, equip, dash, locDetail, dayTasks, clock, payroll] = await Promise.all([
    safe(api(`/schedule/week?location_id=${loc}`), { staff: [], days: [], location: {} }),
    safe(api('/staff/overview'), []),
    safe(api(`/inventory/reorder-suggestions?location_id=${loc}`), []),
    safe(api(`/locations/${loc}/equipment`), []),
    safe(api(`/inventory/dashboard?location_id=${loc}`), null),
    safe(api(`/locations/${loc}`), { hours: [] }),
    safe(api(`/schedule/day-tasks?location_id=${loc}`), { tasks: [], summary: { total: 0, assigned: 0, unassigned: 0 } }),
    safe(api(`/timeclock/board?location_id=${loc}`), { entries: [], not_in: [], summary: {} }),
    safe(api(`/timeclock/payroll?location_id=${loc}`), { ot_days: [], totals: {} }),
  ]);
  const locName = shortLoc(week.location && week.location.name) || 'your location';
  const rs = overview[0] || { total: week.staff.length, active: 0, vacation: 0, sick: 0, inactive: 0, manager: null };
  const today = week.today || todayIso(); // location-local today

  // Who's on today (at this location; note anyone away).
  const onToday = week.staff.map(st => {
    const todays = st.shifts.filter(s => s.shift_date === today);
    if (!todays.length) return null;
    const dayH = sumHours(todays), weekH = sumHours(st.shifts);
    const away = todays.filter(s => String(s.location_id) !== String(loc));
    return { name: st.name, role: st.role, todays, dayH, weekH, away, ot: dayH > DAILY_MAX || weekH > WEEKLY_MAX };
  }).filter(Boolean).sort((a, b) => (a.todays[0].start_time || '').localeCompare(b.todays[0].start_time || ''));

  // Schedule health for the week.
  const overWeek = week.staff.filter(st => sumHours(st.shifts) > WEEKLY_MAX);
  let overDay = 0;
  week.staff.forEach(st => {
    const byDay = {};
    st.shifts.forEach(s => { byDay[s.shift_date] = (byDay[s.shift_date] || 0) + shiftWorkedHours(s); });
    Object.values(byDay).forEach(h => { if (h > DAILY_MAX) overDay++; });
  });
  const noJobs = week.staff.reduce((n, st) => n + st.shifts.filter(s => String(s.location_id) === String(loc) && s.jobs.length === 0).length, 0);
  const unscheduled = week.staff.filter(st => st.shifts.length === 0).length;

  // Unfilled days: the store is open (per operating hours) but nobody is scheduled
  // at this location that day. Hours use day_of_week 0=Mon … 6=Sun, matching week.days.
  const openMap = {}; (locDetail.hours || []).forEach(h => { openMap[h.day_of_week] = h; });
  const unfilledDays = week.days.filter((iso, i) => {
    const h = openMap[i];
    const open = h ? !h.is_closed : true; // assume open if hours are unknown
    if (!open) return false;
    return !week.staff.some(st => st.shifts.some(s => s.shift_date === iso && String(s.location_id) === String(loc)));
  }).map((iso) => WD[(new Date(iso + 'T00:00:00').getDay() + 6) % 7]);

  const equipIssues = equip.filter(e => e.status && e.status !== 'operational');
  const serviceDue = equip.filter(e => e.next_service && e.status === 'operational' && new Date(e.next_service) < new Date());
  const hr = new Date().getHours();
  const greet = hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening';
  const stat = (label, value, cls, goto) => `<button class="card stat-btn" ${goto ? `data-goto="${goto}"` : ''}><div class="label">${label}</div><div class="value ${cls || ''}">${value}</div></button>`;
  // Overtime awaiting approval this week (won't be paid until approved).
  const otPending = (payroll.ot_days || []).filter(d => !d.approved);
  const otPendStaff = new Set(otPending.map(d => d.user_id)).size;
  const otPendHours = Math.round((((payroll.totals || {}).ot_pending_hours || 0) + ((payroll.totals || {}).dt_pending_hours || 0)) * 10) / 10;

  $('view').innerHTML = `
    <div class="overview-hero">
      <h2>${greet}, ${esc(S.user.name.split(' ')[0])}</h2>
      <p>${esc(locName)} · <span class="role-chip">${esc(roleLabel(S.user.role))}</span> · ${WD[(new Date(today + 'T00:00:00').getDay() + 6) % 7]} ${fmtDay(today)}</p>
      ${msgHeroLink()}
    </div>
    ${myCap('scheduled') ? '<div id="clockBanner" class="clock-banner"></div>' : ''}
    <div class="kpis">
      ${stat('Staff', rs.total, '', 'staff')}
      ${stat('On today', onToday.length, onToday.length ? 'ok' : '')}
      ${stat('On the clock', clock.summary.on_clock || 0, (clock.summary.on_clock || 0) ? 'ok' : '')}
      ${stat('Tasks to assign', dayTasks.summary.unassigned, dayTasks.summary.unassigned ? 'bad' : '')}
      ${stat('OT to approve', otPending.length, otPending.length ? 'bad' : '')}
      ${stat('Over 40h this week', overWeek.length, overWeek.length ? 'bad' : '')}
      ${stat('Low stock', reorder.length, reorder.length ? 'warn' : '', 'inventory')}
      ${stat('Equipment issues', equipIssues.length + serviceDue.length, (equipIssues.length + serviceDue.length) ? 'warn' : '')}
    </div>
    <div id="toastSalesPanel"></div>

    ${otPending.length ? `<div class="section" style="border-left:4px solid var(--red)">
      <div class="row-between"><h3 style="margin:0;color:var(--red)">⏱ Overtime needs approval</h3>
        <button class="btn sm" data-timeclock="1">Review & approve →</button></div>
      <p class="sub" style="margin:.35rem 0 0;font-size:.85rem"><strong>${otPending.length}</strong> overtime day${otPending.length === 1 ? '' : 's'} across <strong>${otPendStaff}</strong> staff (${otPendHours}h) this week won't be paid until approved with a note. Approve on the Time Clock tab before the pay run.</p>
    </div>` : ''}

    ${dayTasks.summary.total ? `<div class="section">
      <div class="row-between"><h3 style="margin:0">Today's tasks <span style="font-weight:400;color:var(--muted);font-size:.85rem">— ${dayTasks.summary.assigned}/${dayTasks.summary.total} assigned</span></h3>
        <button class="btn sm" data-daytasks="1">Assign tasks →</button></div>
      ${dayTasks.summary.unassigned
    ? `<p class="sub" style="margin:.4rem 0 0;color:var(--red);font-size:.85rem">⚠ ${dayTasks.summary.unassigned} still unassigned: ${dayTasks.tasks.filter(t => !t.user_id).slice(0, 6).map(t => esc(t.name)).join(', ')}${dayTasks.summary.unassigned > 6 ? '…' : ''} — assign so nothing's left behind.</p>`
    : `<p class="sub" style="margin:.4rem 0 0;color:#1e7e34;font-size:.85rem">✓ Every task today is assigned.</p>`}
    </div>` : ''}

    <div class="section">
      <div class="row-between"><h3 style="margin:0">Clock In / Clock Out <span style="font-weight:400;color:var(--muted);font-size:.85rem">— ${clock.summary.on_clock || 0} on the clock · ${clock.summary.done || 0} clocked out${clock.summary.not_in ? ` · ${clock.summary.not_in} not in` : ''}</span></h3>
        <button class="btn sm" data-timeclock="1">Open time clock →</button></div>
      ${clock.summary.short ? `<p class="sub" style="margin:.4rem 0 .2rem;color:var(--red);font-size:.85rem">⚠ ${clock.summary.short} clocked out early today — review on the Time Clock tab.</p>` : ''}
      <div class="table-wrap"><table><thead><tr><th>Staff</th><th>Clocked in</th><th>Clocked out</th><th>Worked</th><th>Status</th></tr></thead><tbody>
        ${clock.entries.length ? clock.entries.map(e => `<tr>
          <td><strong>${esc(e.name)}</strong> <span class="mono" style="color:var(--muted);font-size:.75rem">${esc(e.employee_code || '')}</span></td>
          <td class="mono">${e.clock_in || '—'}</td>
          <td class="mono">${e.clock_out || '—'}</td>
          <td>${fmtDur(e.worked_minutes)}${e.status === 'in' ? ' <span style="color:var(--muted)">so far</span>' : ''}</td>
          <td>${e.status === 'in' ? (e.on_break ? '<span class="badge low">☕ On break</span>' : '<span class="badge ok">🟢 On clock</span>') : `<span class="badge gray">Clocked out</span>${e.short ? ' <span class="badge out">⚠ short</span>' : ''}${e.overtime_minutes > 0 ? ` <span class="badge blue">+${fmtDur(e.overtime_minutes)} OT</span>` : ''}`}</td>
        </tr>`).join('') : '<tr><td colspan="5" class="empty">No clock-ins yet today.</td></tr>'}
        ${clock.not_in && clock.not_in.length ? `<tr><td colspan="5" style="color:var(--muted);font-size:.83rem;background:#fafafa">Scheduled, not clocked in: ${clock.not_in.slice(0, 8).map(n => esc(n.name)).join(', ')}${clock.not_in.length > 8 ? ` +${clock.not_in.length - 8} more` : ''}</td></tr>` : ''}
      </tbody></table></div>
    </div>

    <div class="dash-cols">
      <div class="section">
        <div class="row-between"><h3 style="margin:0">On today — ${WD[(new Date(today + 'T00:00:00').getDay() + 6) % 7]} ${fmtDay(today)}</h3>
          <button class="btn sm ghost" data-sched="1">Open schedule →</button></div>
        <div class="table-wrap"><table><thead><tr><th>Staff</th><th>Shift</th><th class="num">Hrs</th><th>Jobs</th></tr></thead><tbody>
          ${onToday.length ? onToday.map(p => `<tr>
            <td><strong>${esc(p.name)}</strong> <span class="badge ${ROLE_CHIP[p.role] || 'gray'}">${esc(roleLabel(p.role))}</span>${p.ot ? ' <span class="badge out" title="Over daily/weekly limit">OT ⚠</span>' : ''}${p.away.length ? ' <span class="badge blue">away</span>' : ''}</td>
            <td>${p.todays.map(s => `${s.start_time || '—'}–${s.end_time || '—'}`).join(', ')}</td>
            <td class="num">${fmtH(p.dayH)}h</td>
            <td>${p.todays.reduce((n, s) => n + s.jobs.length, 0)} assigned</td>
          </tr>`).join('') : '<tr><td colspan="4" class="empty">Nobody scheduled today.</td></tr>'}
        </tbody></table></div>
      </div>

      <div class="section">
        <h3 style="margin-top:0">This week's schedule health</h3>
        <div class="health-grid">
          <div class="health ${unfilledDays.length ? 'bad' : 'ok'}"><div class="h-num">${unfilledDays.length}</div><div>unfilled open days</div></div>
          <div class="health ${overDay ? 'warn' : 'ok'}"><div class="h-num">${overDay}</div><div>staff-days over 8h</div></div>
          <div class="health ${overWeek.length ? 'bad' : 'ok'}"><div class="h-num">${overWeek.length}</div><div>over 40h this week</div></div>
          <div class="health ${noJobs ? 'warn' : 'ok'}"><div class="h-num">${noJobs}</div><div>shifts with no jobs</div></div>
          <div class="health ${unscheduled ? 'warn' : 'ok'}"><div class="h-num">${unscheduled}</div><div>unscheduled staff</div></div>
        </div>
        ${unfilledDays.length ? `<p class="sub" style="margin:.6rem 0 0;color:var(--red);font-size:.82rem">Open but nobody scheduled: ${unfilledDays.join(', ')} — assign coverage.</p>` : ''}
        ${overWeek.length ? `<p class="sub" style="margin:.4rem 0 0;color:var(--red);font-size:.82rem">Over full-time: ${overWeek.map(s => esc(s.name)).join(', ')} — review or approve.</p>` : ''}
      </div>
    </div>

    <div class="dash-cols">
      <div class="section">
        <h3 style="margin-top:0">Roster status</h3>
        <div class="kpis" style="margin:0">
          <div class="card"><div class="label">Active</div><div class="value ok">${rs.active}</div></div>
          <div class="card"><div class="label">Vacation</div><div class="value">${rs.vacation}</div></div>
          <div class="card"><div class="label">Sick</div><div class="value">${rs.sick}</div></div>
          <div class="card"><div class="label">Inactive</div><div class="value bad">${rs.inactive}</div></div>
        </div>
        <button class="btn sm ghost" data-goto="staff" style="margin-top:.7rem">View staff directory →</button>
      </div>

      <div class="section">
        <h3 style="margin-top:0">Needs attention</h3>
        <div class="attn-block"><strong>${reorder.length}</strong> item${reorder.length === 1 ? '' : 's'} below par
          ${reorder.length ? `<ul class="attn-list">${reorder.slice(0, 4).map(i => `<li>${esc(i.item_name || i.name)} <span class="muted">${i.quantity != null ? i.quantity : ''}${i.par_level != null ? ' / ' + i.par_level : ''}</span></li>`).join('')}${reorder.length > 4 ? `<li class="muted">+${reorder.length - 4} more…</li>` : ''}</ul>` : ''}
          <button class="btn sm ghost" data-goto="inventory">Open inventory →</button></div>
        <div class="attn-block"><strong>${equipIssues.length + serviceDue.length}</strong> equipment item${(equipIssues.length + serviceDue.length) === 1 ? '' : 's'} to check
          ${(equipIssues.length + serviceDue.length) ? `<ul class="attn-list">${equipIssues.slice(0, 3).map(e => `<li>${esc(e.name)} <span class="badge low">${esc((e.status || '').replace('_', ' '))}</span></li>`).join('')}${serviceDue.slice(0, 3 - Math.min(3, equipIssues.length)).map(e => `<li>${esc(e.name)} <span class="badge out">service overdue</span></li>`).join('')}</ul>` : ''}
          <button class="btn sm ghost" data-equip="1">Open equipment →</button></div>
      </div>
    </div>`;

  $('view').querySelectorAll('[data-goto]').forEach(b => b.onclick = () => showSection(b.dataset.goto));
  $('view').querySelectorAll('[data-sched]').forEach(b => b.onclick = () => openLocationDetail(loc, 'schedule'));
  $('view').querySelectorAll('[data-equip]').forEach(b => b.onclick = () => openLocationDetail(loc, 'equipment'));
  $('view').querySelectorAll('[data-daytasks]').forEach(b => b.onclick = () => openLocationDetail(loc, 'daytasks'));
  $('view').querySelectorAll('[data-timeclock]').forEach(b => b.onclick = () => openLocationDetail(loc, 'timeclock'));
  if (myCap('scheduled')) renderClockBanner();
  fillToastSales('toastSalesPanel');
}

// ── My Schedule (a staff member's own week, read-only, with OT warnings) ─────
async function renderMySchedule() {
  let data;
  try { data = await api('/schedule/my-week' + (S.mySchedWeek ? '?week=' + S.mySchedWeek : '')); }
  catch (e) { return renderPlaceholder('My Schedule', '🗓️', e.message); }
  S.mySchedWeek = data.week_start;
  const days = data.days;
  const weekH = sumHours(data.shifts);
  const overWeek = weekH > WEEKLY_MAX;
  const byDay = {}; data.shifts.forEach(s => { (byDay[s.shift_date] = byDay[s.shift_date] || []).push(s); });
  const overDays = days.filter(iso => sumHours(byDay[iso] || []) > DAILY_MAX).map(iso => WD[(new Date(iso + 'T00:00:00').getDay() + 6) % 7]);

  const dayCard = (iso, i) => {
    const ss = (byDay[iso] || []).slice().sort((a, b) => (a.start_time || '').localeCompare(b.start_time || ''));
    const leaves = ss.filter(isLeaveShift);
    const work = ss.filter(s => !isLeaveShift(s));
    const dayH = sumHours(work);
    const dayBreak = sumBreakMinutes(work);
    const load = taskLoad(work);
    const over = dayH > DAILY_MAX;
    const leaveCard = (s) => {
      const m = LEAVE_META[s.kind] || { label: s.kind, icon: '', chip: 'gray' };
      const dur = s.all_day ? 'all day' : `${fmtH(leaveHoursOf(s))}h${s.start_time ? ` · ${to12h(s.start_time)}–${to12h(s.end_time)}` : ''}`;
      return `<div class="leave-card ${m.chip}" title="${esc(m.label)} — ${dur}">${m.icon} <b>${esc(m.label)}</b> <span class="leave-dur">${dur}</span></div>`;
    };
    return `<div class="myday${iso === todayIso() ? ' today' : ''}">
      <div class="myday-head"><span>${WD[(new Date(iso + 'T00:00:00').getDay() + 6) % 7]} <span class="myday-date">${fmtDay(iso)}</span></span>${work.length ? `<span class="myday-h${over ? ' over' : ''}">${over ? '⚠ ' : ''}${fmtH(dayH)}h</span>` : ''}</div>
      ${dayBreak ? `<div class="myday-break">☕ ${dayBreak} min break${dayBreak > 10 ? 's' : ''}</div>` : ''}
      ${load.min ? `<div class="myday-tasks${load.heavy ? ' heavy' : ''}" title="${fmtDur(load.min)} of tasks on a ${fmtH(dayH)}h shift (${load.pct}%)">${load.heavy ? '⚠ ' : '📋 '}${fmtDur(load.min)} of tasks${load.heavy ? ' — heavy load' : ''}</div>` : ''}
      ${leaves.map(leaveCard).join('')}
      ${work.length ? work.map(s => `<div class="myshift">
        <div class="myshift-top"><strong>${to12h(s.start_time)}–${to12h(s.end_time)}</strong> <span class="myshift-loc">${esc(shortLoc(s.location_name))}</span></div>
        <div class="shift-jobs">${s.jobs.length ? s.jobs.map(j => esc(j.name)).join(', ') : 'no jobs'}</div>
        ${(s.tasks && s.tasks.length) ? `<div class="shift-tasks">${s.tasks.map(t => `<span class="task-chip${t.done ? ' done' : ''}" data-tip="${esc(chipTip(t, t.task_time ? 'at ' + t.task_time : ''))}">📋 ${t.task_time ? `<strong>${esc(to12h(t.task_time))}</strong> ` : ''}${esc(t.name)}${t.done ? ' ✓' : ''}</span>`).join('')}</div>` : ''}
        ${(s.breaks && s.breaks.length) ? `<div class="myshift-breaks">${s.breaks.map(b => `<span class="brk-chip">☕ ${esc(fmtBreak(b))}</span>`).join('')}</div>` : ''}
        ${s.notes ? `<div class="myshift-note">📝 ${esc(s.notes)}</div>` : ''}
      </div>`).join('') : (leaves.length ? '' : '<div class="myday-off">Day off</div>')}
    </div>`;
  };

  const warn = (overWeek || overDays.length)
    ? `<div class="ot-banner">⚠ ${[
        overWeek ? `You're scheduled <strong>${fmtH(weekH)}h</strong> this week — over the ${WEEKLY_MAX}h full-time limit.` : '',
        overDays.length ? `Over ${DAILY_MAX}h on: <strong>${overDays.join(', ')}</strong>.` : '',
      ].filter(Boolean).join('<br>')}<br>Check with your manager if this looks wrong.</div>`
    : '';

  $('view').innerHTML = `
    <div class="row-between sched-head">
      <div class="week-nav">
        <button class="btn sm ghost" id="wkPrev">‹ Prev</button>
        <button class="btn sm ghost" id="wkToday">This week</button>
        <button class="btn sm ghost" id="wkNext">Next ›</button>
      </div>
      <div class="week-label">Week of <strong>${fmtDay(days[0])}</strong> – <strong>${fmtDay(days[6])}</strong>, ${days[6].slice(0, 4)}</div>
      <span class="badge ${overWeek ? 'out' : (weekH ? 'ok' : 'gray')}" title="Hours scheduled this week">${fmtH(weekH)}h / ${WEEKLY_MAX}h</span>
      <button class="btn sm ghost" id="subAvail" title="Tell your managers you're free to work on a day you're not normally scheduled">📅 Submit availability</button>
      <button class="btn sm" id="reqTimeOff">🏖 Request time off</button>
    </div>
    ${warn}
    <div class="myweek">${days.map((d, i) => dayCard(d, i)).join('')}</div>
    <div id="myAvailList"></div>
    <div id="myReqList"></div>
    <p class="sub" style="color:var(--muted);margin-top:.6rem;font-size:.8rem">Limits: <strong>${DAILY_MAX}h/day</strong>, <strong>${WEEKLY_MAX}h/week</strong>. Days over the limit are flagged ⚠. Only a manager can change a shift.</p>`;

  $('wkPrev').onclick = () => { S.mySchedWeek = addDaysIso(data.week_start, -7); renderMySchedule(); };
  $('wkNext').onclick = () => { S.mySchedWeek = addDaysIso(data.week_start, 7); renderMySchedule(); };
  $('wkToday').onclick = () => { S.mySchedWeek = null; renderMySchedule(); };
  $('reqTimeOff').onclick = () => leaveRequestModal();
  $('subAvail').onclick = () => availabilityModal();
  renderMyAvailability();
  renderMyLeaveRequests();
}

// The staff member's own upcoming availability offers, shown under My Schedule with a
// Withdraw action. Informational — managers decide whether to schedule from it.
async function renderMyAvailability() {
  const host = $('myAvailList'); if (!host) return;
  let d; try { d = await api('/schedule/availability/mine'); } catch { return; }
  const rows = d.availability || [];
  if (!rows.length) { host.innerHTML = ''; return; }
  host.innerHTML = `<h3 style="margin:1.4rem 0 .5rem">📅 My availability <span class="sub" style="color:var(--muted);font-weight:400;font-size:.85rem">— days you told managers you can work extra</span></h3>
    <div class="twrap"><table><thead><tr><th>Day</th><th>Available</th><th>Note</th><th></th></tr></thead><tbody>
    ${rows.map(r => `<tr>
      <td>${fmtDay(r.avail_date)}</td>
      <td><span class="badge ok">🟢 ${esc(to12h(r.start_time))}–${esc(to12h(r.end_time))}</span></td>
      <td class="sub" style="color:var(--muted)">${esc(r.note || '')}</td>
      <td style="text-align:right"><button class="btn sm ghost danger" data-avwithdraw="${r.id}">Withdraw</button></td>
    </tr>`).join('')}
    </tbody></table></div>`;
  host.querySelectorAll('[data-avwithdraw]').forEach(b => b.onclick = async () => {
    if (!confirm('Withdraw this availability? Managers will no longer see it.')) return;
    b.disabled = true;
    try { await api('/schedule/availability/' + b.dataset.avwithdraw + '/withdraw', { method: 'POST' }); toast('Availability withdrawn.'); renderMyAvailability(); }
    catch (e) { b.disabled = false; toast(e.message, true); }
  });
}

// Modal to submit one or more availability blocks (date + from–to). Staff can add
// several rows at once (e.g. "Sat 9–3" and "Sun 5–9") and submit them together.
function availabilityModal() {
  const host = $('modalHost');
  const today = todayIso();
  const rowHtml = () => `<div class="avail-row" data-arow="1">
      <label>Date<input class="av-date" type="date" value="${today}" min="${today}" /></label>
      <label>From<input class="av-start" type="time" value="09:00" /></label>
      <label>To<input class="av-end" type="time" value="15:00" /></label>
      <label class="av-note-wrap">Note <span style="color:var(--muted);font-weight:400">(optional)</span><input class="av-note" maxlength="300" placeholder="e.g. can open" /></label>
      <button type="button" class="av-del btn sm ghost" title="Remove this block">✕</button>
    </div>`;
  host.innerHTML = `<div class="modal-bg"><div class="modal modal-wide"><h3>Submit availability</h3>
    <p class="sub" style="color:var(--muted);margin:.1rem 0 .7rem">Let your managers and leads know when you're free to pick up extra hours on days you're not scheduled. Pick a date and the time block you're available.</p>
    <div class="err" id="mErr"></div>
    <div id="avRows">${rowHtml()}</div>
    <button type="button" class="btn sm ghost" id="avAdd" style="margin:.3rem 0 .2rem">+ Add another day</button>
    <div class="actions"><button class="btn ghost" id="mCancel">Cancel</button><button class="btn" id="mOk">Submit availability</button></div>
  </div></div>`;
  const close = () => host.innerHTML = '';
  const wireRow = (row) => { row.querySelector('.av-del').onclick = () => { if (host.querySelectorAll('[data-arow]').length > 1) row.remove(); }; };
  host.querySelectorAll('[data-arow]').forEach(wireRow);
  $('avAdd').onclick = () => { const w = document.createElement('div'); w.innerHTML = rowHtml(); const row = w.firstElementChild; $('avRows').appendChild(row); wireRow(row); };
  $('mCancel').onclick = close;
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
  $('mOk').onclick = async () => {
    const blocks = [...host.querySelectorAll('[data-arow]')].map(r => ({
      date: r.querySelector('.av-date').value,
      start_time: r.querySelector('.av-start').value,
      end_time: r.querySelector('.av-end').value,
      note: r.querySelector('.av-note').value.trim(),
    }));
    if (blocks.some(b => !b.date || !b.start_time || !b.end_time)) { $('mErr').textContent = 'Each block needs a date, a start and an end time.'; return; }
    if (blocks.some(b => b.end_time <= b.start_time)) { $('mErr').textContent = 'Each block’s end time must be after its start time.'; return; }
    $('mOk').disabled = true;
    try {
      const r = await api('/schedule/availability', { method: 'POST', body: JSON.stringify({ blocks }) });
      close(); toast(`Availability submitted — ${r.count} ${r.count === 1 ? 'day' : 'days'}. Your managers have been notified.`); renderMyAvailability();
    } catch (e) { $('mErr').textContent = e.message; $('mOk').disabled = false; }
  };
}

// The staff member's own recent time-off requests, shown under My Schedule.
async function renderMyLeaveRequests() {
  const host = $('myReqList'); if (!host) return;
  let d; try { d = await api('/schedule/leave-requests/mine'); } catch { return; }
  const reqs = d.requests || [];
  if (!reqs.length) { host.innerHTML = ''; return; }
  const chip = (s) => `<span class="badge ${s === 'approved' ? 'ok' : s === 'rejected' ? 'out' : 'gray'}">${s}</span>`;
  const kindLabel = (k) => k === 'leave' ? '🚫 Unpaid Time Off' : k === 'vacation' ? '🏖 PTO' : '🤒 Sick Leave';
  const span = (r) => r.all_day ? (r.start_date === r.end_date ? fmtDay(r.start_date) : `${fmtDay(r.start_date)} – ${fmtDay(r.end_date)}`) : `${fmtDay(r.start_date)} · ${r.hours}h`;
  host.innerHTML = `<h3 style="margin:1.4rem 0 .5rem">My time-off requests</h3>
    <div class="twrap"><table><thead><tr><th>Type</th><th>Dates</th><th>Status</th><th>Note</th></tr></thead><tbody>
    ${reqs.map(r => `<tr><td>${kindLabel(r.kind)}</td><td>${span(r)}</td><td>${chip(r.status)}${r.decided_by_name ? ` <span class="sub" style="color:var(--muted)">by ${esc(r.decided_by_name)}</span>` : ''}</td><td class="sub" style="color:var(--muted)">${esc(r.decision_note || r.reason || '')}</td></tr>`).join('')}
    </tbody></table></div>`;
}

// Modal for a staff member to request vacation / sick leave.
function leaveRequestModal() {
  const host = $('modalHost');
  const today = todayIso();
  host.innerHTML = `<div class="modal-bg"><div class="modal"><h3>Request time off</h3>
    <div class="err" id="mErr"></div>
    <div class="form-grid">
      <label style="grid-column:1/-1">Type<select id="lrKind">
        <option value="leave">🚫 Unpaid Time Off</option>
        <option value="sick">🤒 Sick Leave</option>
      </select></label>
      <label>From<input id="lrStart" type="date" value="${today}" min="${today}" /></label>
      <label>To<input id="lrEnd" type="date" value="${today}" min="${today}" /></label>
    </div>
    <label class="chk" style="margin:.2rem 0"><input type="checkbox" id="lrAllDay" checked /> Full day(s)</label>
    <div class="form-grid" id="lrHoursRow" hidden><label>Hours (single day)<input id="lrHours" type="number" min="0.5" step="0.5" value="4" /></label></div>
    <div class="form-grid"><label style="grid-column:1/-1">Reason <span style="color:var(--muted);font-weight:400">(optional)</span><input id="lrReason" placeholder="e.g. family trip" /></label></div>
    <div class="actions"><button class="btn ghost" id="mCancel">Cancel</button><button class="btn" id="mOk">Submit request</button></div>
  </div></div>`;
  const close = () => host.innerHTML = '';
  const allDay = $('lrAllDay'), hoursRow = $('lrHoursRow');
  const sync = () => { hoursRow.style.display = allDay.checked ? 'none' : ''; if (!allDay.checked) { $('lrEnd').value = $('lrStart').value; } };
  allDay.onchange = sync; sync();
  $('lrStart').onchange = () => { if ($('lrEnd').value < $('lrStart').value || !allDay.checked) $('lrEnd').value = $('lrStart').value; };
  $('mCancel').onclick = close;
  $('mOk').onclick = async () => {
    const body = {
      kind: $('lrKind').value,
      start_date: $('lrStart').value,
      end_date: allDay.checked ? $('lrEnd').value : $('lrStart').value,
      all_day: allDay.checked,
      hours: allDay.checked ? undefined : parseFloat($('lrHours').value),
      reason: $('lrReason').value.trim(),
    };
    $('mOk').disabled = true;
    try {
      await api('/schedule/leave-requests', { method: 'POST', body: JSON.stringify(body) });
      close(); toast('Time-off request submitted.'); renderMyLeaveRequests();
    } catch (e) { $('mErr').textContent = e.message; $('mOk').disabled = false; }
  };
}

// ── Self-service landing (Server, Busser, Chef, Front Desk, …) ───────────────
// Today's own clock status, shown at the top of a staffer's overview so they remember whether
// they've already clocked in / out, are on a break, or have no shift today. Fills #clockBanner.
async function renderClockBanner() {
  const el = $('clockBanner'); if (!el) return;
  let d; try { d = await api('/timeclock/my-today'); } catch { el.innerHTML = ''; el.className = 'clock-banner'; return; }
  const loc = d.location ? ` at ${esc(shortLoc(d.location))}` : '';
  let cls = 'info', msg = '';
  if (d.state === 'in') {
    cls = 'ok';
    msg = `🟢 <strong>You’re clocked in</strong>${loc} since <strong>${esc(d.clock_in)}</strong> — ${fmtDur(d.worked_minutes)} so far. Remember to clock out at the kiosk when you leave.`;
  } else if (d.state === 'on_break') {
    cls = 'warn';
    msg = `☕ <strong>You’re on a break</strong>${d.break_since ? ` since <strong>${esc(d.break_since)}</strong>` : ''} — clock back in at the kiosk when you return.`;
  } else if (d.state === 'out') {
    cls = 'done';
    msg = `✅ <strong>You clocked out</strong>${loc} at <strong>${esc(d.clock_out)}</strong> — ${fmtDur(d.worked_minutes)} worked today.`;
  } else if (d.state === 'not_in') {
    const sh = d.shifts[0];
    cls = 'warn';
    msg = `🗓️ <strong>You haven’t clocked in yet today.</strong>${sh ? ` Today’s shift: <strong>${esc(to12h(sh.start))}–${esc(to12h(sh.end))}</strong>${d.shifts.length > 1 ? ` (+${d.shifts.length - 1} more)` : ''}. Clock in at the kiosk.` : ''}`;
  } else {
    cls = 'muted';
    msg = `🌙 <strong>No shift scheduled for you today.</strong>`;
  }
  el.className = 'clock-banner ' + cls;
  el.innerHTML = msg;
}

function renderSelfOverview() {
  const hr = new Date().getHours();
  const greet = hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening';
  const cards = [
    ['myschedule', '🗓️', 'My Schedule', 'See your shifts and assigned tasks for the week.'],
    ['myhours', '⏱️', 'My Hours', 'Your clocked hours, overtime and any late starts.'],
    ['messages', '💬', `Messages${S.unread ? ` (${S.unread})` : ''}`, 'Read announcements and message your team.'],
  ];
  $('view').innerHTML = `
    <div class="overview-hero">
      <h2>${greet}, ${esc(S.user.name.split(' ')[0])}</h2>
      <p>${esc(roleLabel(S.user.role))}${S.user.location_id ? ' · ' + esc(shortLoc((S.locations.find(l => String(l.id) === String(S.user.location_id)) || {}).name || '')) : ''}</p>
    </div>
    <div id="clockBanner" class="clock-banner"></div>
    <div class="quick-grid">
      ${cards.map(([k, icon, label, desc]) => `<button class="quick-card lg" data-goto="${k}"><span class="q-icon">${icon}</span><span class="q-label">${label}</span><span class="q-desc">${esc(desc)}</span></button>`).join('')}
    </div>`;
  $('view').querySelectorAll('[data-goto]').forEach(b => b.onclick = () => showSection(b.dataset.goto));
  renderClockBanner();
}

// ── Deliveries (Driver) — read-only Central-Kitchen fulfillment / manifests ──
async function renderDeliveries() {
  let f;
  try { f = await api('/central/fulfillment'); }
  catch (e) { return renderPlaceholder('Deliveries', '🚚', e.message); }
  const shortName = (s) => (s || '').replace('Pho Ha Noi — ', '');
  $('view').innerHTML = `
    <h2 class="page">Deliveries <span style="font-weight:400;color:var(--muted);font-size:.9rem">— ${esc(f.date || '')}</span></h2>
    <p class="sub" style="color:var(--muted);margin-top:0">Today's delivery routes and per-store packing slips from the Central Kitchen.</p>
    <div class="section"><h3 style="margin-top:0">Delivery routes</h3>
      ${(f.manifests || []).length ? (f.manifests).map(m => `<div class="attn-block"><strong>${esc(m.route)}</strong> <span class="muted">— ${(m.stores || []).map(s => esc(shortName(s))).join(', ') || 'no stores today'}</span></div>`).join('') : '<div class="empty">No routes scheduled.</div>'}
    </div>
    <div class="section"><h3 style="margin-top:0">Per-store packing slips</h3>
      <div class="table-wrap"><table><thead><tr><th>Store</th><th>Items</th><th>Status</th></tr></thead><tbody>
        ${(f.stores || []).length ? f.stores.map(s => `<tr>
          <td><strong>${esc(shortName(s.location))}</strong></td>
          <td>${(s.lines || []).map(l => `${esc(l.product)} <span class="muted">×${l.quantity} ${esc(l.unit || '')}</span>`).join('<br>') || '<span class="muted">—</span>'}</td>
          <td><span class="badge ${s.status === 'fulfilled' ? 'ok' : 'low'}">${esc(s.status || 'pending')}</span></td>
        </tr>`).join('') : '<tr><td colspan="3" class="empty">Nothing to deliver right now.</td></tr>'}
      </tbody></table></div>
    </div>`;
}

// ── Section: Locations (master-detail module) ──────────────────────────────
const statusBadgeLoc = (s) => `<span class="badge ${s === 'active' ? 'ok' : (s === 'draft' ? 'gray' : 'out')}">${esc(s)}</span>`;
function renderLocationsSection() {
  if (S.locView === 'detail' && S.locDetailId) { $('tabs').classList.remove('hidden'); renderLocDetailTabs(); renderLocDetail(); }
  else { $('tabs').classList.add('hidden'); renderLocList(); }
}

async function renderLocList() {
  const locs = await api('/locations');
  const canAdd = ORG_ADMIN.includes(S.user.role);
  // True org headcount (deduplicated) for all-location roles — the per-store Staff counts below
  // sum higher because people who cover several stores are counted at each one.
  let head = null;
  if (roleScopeOf(S.user.role) === 'all') { try { head = await api('/locations/headcount'); } catch { head = null; } }
  const unassigned = (head && head.unassigned) || [];
  $('view').innerHTML = `
    <div class="row-between"><h2 class="page">Locations <span style="font-weight:400;color:var(--muted);font-size:.9rem">— ${locs.length}${head ? ` · <span title="Distinct active people across all stores — each person counted once, even if they cover several locations">${head.active} staff</span>` : ''}</span></h2>
      ${canAdd ? '<button class="btn" id="addLoc">+ Add location</button>' : ''}</div>
    ${unassigned.length ? `<details class="callout" style="margin:.2rem 0 1.1rem;background:var(--surface)">
      <summary style="cursor:pointer;font-weight:600">⚠️ ${unassigned.length} active ${unassigned.length === 1 ? 'person has' : 'people have'} no store assigned <span style="font-weight:400;color:var(--muted)">— they appear on no location roster</span></summary>
      <div class="table-wrap" style="margin-top:.6rem"><table><thead><tr><th>Name</th><th>Code</th><th>Email</th><th>Role</th></tr></thead><tbody>
        ${unassigned.map(u => `<tr><td><strong>${esc(u.name)}</strong></td><td class="mono">${esc(u.employee_code || '—')}</td><td class="mono">${esc(u.email || '—')}</td><td><span class="badge ${ROLE_CHIP[u.role] || 'gray'}">${esc(roleLabel(u.role))}</span></td></tr>`).join('')}
      </tbody></table></div>
      <p class="sub" style="color:var(--muted);margin:.5rem 0 0">Give each a home store (and any additional stores) in the <b>Staff</b> section.</p>
    </details>` : ''}
    <div class="loc-grid">
      ${locs.map(l => `<div class="loc-card${l.is_active ? '' : ' loc-hidden'}">
        <div class="loc-card-head"><span class="loc-name">${esc(shortLoc(l.name))}</span>${l.type === 'warehouse' ? '<span class="badge gray" title="Storage & distribution hub — hidden from Service / Floor / check-in">🏬 Warehouse</span>' : l.type === 'central_kitchen' ? '<span class="badge gray">🏭 Central Kitchen</span>' : ''}${statusBadgeLoc(l.status)}</div>
        <div class="loc-meta">📍 ${esc([l.city, l.state].filter(Boolean).join(', ') || '—')}</div>
        <div class="loc-meta">📞 ${esc(l.phone || '—')}</div>
        <div class="loc-stats">
          <div><span>Manager</span><strong>${esc(l.manager_name || '—')}</strong></div>
          <div><span>Staff</span><strong>${l.staff_count}</strong></div>
          <div><span>Seats</span><strong>${l.seats || '—'}</strong></div>
          <div><span>Equipment</span><strong>${l.equipment_count}${l.equipment_issues ? ` <span class="badge low">${l.equipment_issues}⚠</span>` : ''}</strong></div>
        </div>
        <div class="loc-card-actions">
          <button class="btn ghost sm" data-manage="${l.id}" data-type="${esc(l.type || 'restaurant')}">Manage →</button>
          <a class="btn ghost sm" href="${shiftBoardUrl(l.name)}" target="_blank" rel="noopener" title="Full-screen TV board of today's staff + clock/break status — open on a break-room screen">📺 Shift Board</a>
          ${canAdd ? `<button class="btn ghost sm" data-editloc="${l.id}">✎ Edit</button>${l.is_active
            ? `<button class="btn ghost sm" data-hideloc="${l.id}" data-name="${esc(shortLoc(l.name))}">🙈 Hide</button>`
            : `<button class="btn sm" data-showloc="${l.id}" data-name="${esc(shortLoc(l.name))}">↩ Unhide</button>`}` : ''}
        </div>
      </div>`).join('')}
    </div>`;
  if (canAdd) $('addLoc').onclick = () => locationModal(null);
  $('view').querySelectorAll('[data-manage]').forEach(b => b.onclick = () => { S.locDetailId = b.dataset.manage; S.locDetailType = b.dataset.type; S.locView = 'detail'; S.locTab = 'details'; renderLocationsSection(); });
  const setLocStatus = async (id, status, msg) => { await api('/locations/' + id, { method: 'PUT', body: JSON.stringify({ status }) }); S.locations = await api('/inventory/locations').catch(() => S.locations); toast(msg); renderLocList(); };
  $('view').querySelectorAll('[data-editloc]').forEach(b => b.onclick = () => { const l = locs.find(x => String(x.id) === b.dataset.editloc); if (l) locationModal(l); });
  $('view').querySelectorAll('[data-hideloc]').forEach(b => b.onclick = () => modal(`Hide “${b.dataset.name}”?`, [
    { key: '_', type: 'note', label: 'It’s hidden from location pickers and day-to-day use (and stops accepting check-ins), but all stock, staff and history are kept. You can Unhide it anytime.' },
  ], async () => setLocStatus(b.dataset.hideloc, 'closed', 'Location hidden'), 'Hide'));
  $('view').querySelectorAll('[data-showloc]').forEach(b => b.onclick = () => setLocStatus(b.dataset.showloc, 'active', 'Location shown again'));
}

function locationModal(loc) {
  const isNew = !loc;
  const fields = [
    { key: 'name', label: 'Location name', value: loc ? loc.name : 'Pho Ha Noi — ' },
    { key: 'address', label: 'Street address', value: loc ? loc.address : '' },
    { key: 'city', label: 'City', value: loc ? loc.city : '' },
    { key: 'state', label: 'State', value: loc ? loc.state : 'CA' },
    { key: 'zip', label: 'ZIP', value: loc ? loc.zip : '' },
    { key: 'phone', label: 'Phone', value: loc ? loc.phone : '' },
    { key: 'email', label: 'Email', value: loc ? loc.email : '' },
    { key: 'seats', label: 'Seats', type: 'number', value: loc ? loc.seats : 0 },
    { key: 'opening_date', label: 'Opening date (YYYY-MM-DD)', value: loc ? loc.opening_date : '' },
    { key: 'break_reminder_lead_min', label: 'Break reminder lead (minutes before break)', type: 'number', step: '1', placeholder: '10', value: loc && loc.break_reminder_lead_min != null ? loc.break_reminder_lead_min : 10 },
    { key: 'status', label: 'Status', type: 'select', options: [{ value: 'active', label: 'Active' }, { value: 'draft', label: 'Draft' }, { value: 'closed', label: 'Closed (hidden)' }], value: loc ? loc.status : 'active' },
  ];
  // Restaurant vs Warehouse. The Central Kitchen is a fixed, separate type — not editable here.
  if (!loc || loc.type !== 'central_kitchen') {
    fields.push({ key: 'type', label: 'Type', type: 'select', options: [
      { value: 'restaurant', label: 'Restaurant (dining location)' },
      { value: 'warehouse', label: 'Warehouse (storage & distribution — hidden from Service / Floor / check-in)' },
    ], value: loc && loc.type ? loc.type : 'restaurant' });
  }
  // Editing only: let an admin change the public URL slug (check-in / kiosk links) — e.g. after a
  // rename. Changing it updates /checkin/<slug>, /clock/<slug>, /scanner/<slug>; old QR codes break.
  if (loc) fields.push({ key: 'slug', label: 'Kiosk URL slug (staff clock & scanner links, e.g. /clock/<slug>). Update it after a rename to retire the old link. (Guest check-in URLs follow the name automatically.)', value: loc.slug || '' });
  modal(isNew ? 'Add location' : `Edit — ${shortLoc(loc.name)}`, fields, async (v) => {
    if (isNew) { await api('/locations', { method: 'POST', body: JSON.stringify(v) }); toast('Location added'); }
    else { await api('/locations/' + loc.id, { method: 'PUT', body: JSON.stringify(v) }); toast('Location updated'); }
    S.locations = await api('/inventory/locations').catch(() => S.locations);
    if (isNew) { S.locView = 'list'; renderLocationsSection(); }
    else if (S.locView === 'detail' && S.locDetailId) renderLocDetail();
    else renderLocList();
  }, isNew ? 'Add location' : 'Save');
}

// Store-manager control to set just their own location's break-reminder lead.
function breakLeadModal(loc) {
  const cur = loc.break_reminder_lead_min != null ? loc.break_reminder_lead_min : 10;
  modal(`Break reminder lead — ${shortLoc(loc.name)}`, [
    { key: 'break_reminder_lead_min', label: 'Minutes before break (1–60)', type: 'number', step: '1', placeholder: '10', value: cur },
  ], async (v) => {
    await api('/locations/' + loc.id + '/break-lead', { method: 'PUT', body: JSON.stringify(v) });
    toast('Break reminder lead updated');
    renderLocDetail();
  }, 'Save');
}

const LOC_DETAIL_TABS = [['details', 'Details'], ['serviceflow', '⏱️ Service Flow'], ['menu', '🍽️ Menu/Recipes'], ['staff', 'Staff'], ['schedule', 'Schedule'], ['daytasks', 'Day Tasks'], ['timeclock', 'Time Clock'], ['performance', 'Performance'], ['floorplan', 'Floor Plan'], ['equipment', 'Equipment'], ['activity', 'Activity']];
// The Activity trail is limited to Owner / Admin / General Manager / Manager.
const LOC_ACTIVITY_ROLES = ['owner', 'advanced_admin', 'ceo', 'president', 'admin', 'hr', 'general_manager', 'manager'];
// Service Flow tab: any manage-capability role (they can toggle & run the board for their store).
const SF_TAB_ROLES = ['owner', 'advanced_admin', 'ceo', 'president', 'admin', 'hr', 'general_manager', 'regional_manager', 'manager', 'assistant_manager', 'kitchen_manager'];
// Dining-only tabs — hidden for a hub location (Central Kitchen / Warehouse), which has no
// guests, menu or floor. Hubs keep Details, Staff, Schedule, Day Tasks, Time Clock, Equipment, Activity.
const HUB_HIDDEN_TABS = ['serviceflow', 'menu', 'floorplan', 'performance'];
const isHubLoc = () => S.locDetailType === 'central_kitchen' || S.locDetailType === 'warehouse';
const locTabsForMe = () => LOC_DETAIL_TABS.filter(([k]) =>
  (k !== 'activity' || LOC_ACTIVITY_ROLES.includes(S.user.role)) &&
  (k !== 'serviceflow' || SF_TAB_ROLES.includes(S.user.role)) &&
  (k !== 'menu' || myCap('manage')) &&   // Menu/Recipes = manage-capability roles only
  !(isHubLoc() && HUB_HIDDEN_TABS.includes(k)));
function renderLocDetailTabs() {
  $('tabs').innerHTML = locTabsForMe().map(([k, l]) => `<button data-ltab="${k}" class="${S.locTab === k ? 'active' : ''}">${l}</button>`).join('');
  $('tabs').querySelectorAll('button').forEach(b => b.onclick = () => { S.locTab = b.dataset.ltab; renderLocDetailTabs(); renderLocDetail(); });
}
async function renderLocDetail() {
  const loc = await api('/locations/' + S.locDetailId);
  // Keep the tab list correct for the location's type (hub vs dining); if the active tab isn't
  // offered for this location, fall back to Details and re-render the tab bar.
  if (loc.type !== S.locDetailType) { S.locDetailType = loc.type; renderLocDetailTabs(); }
  if (!locTabsForMe().some(([k]) => k === S.locTab)) { S.locTab = 'details'; renderLocDetailTabs(); }
  $('view').innerHTML = `
    <div class="loc-detail-head">
      <button class="btn ghost sm" id="locBack">← Locations</button>
      <h2 class="page" style="margin:0">${esc(shortLoc(loc.name))} ${statusBadgeLoc(loc.status)}</h2>
    </div>
    <div id="locBody"><div class="empty">Loading…</div></div>`;
  $('locBack').onclick = () => { S.locView = 'list'; S.locDetailId = null; renderLocationsSection(); };
  if (S.locTab === 'activity' && !LOC_ACTIVITY_ROLES.includes(S.user.role)) S.locTab = 'details';
  if (S.locTab === 'serviceflow' && !SF_TAB_ROLES.includes(S.user.role)) S.locTab = 'details';
  if (S.locTab === 'menu' && !myCap('manage')) S.locTab = 'details';
  ({ details: () => renderLocInfo(loc), serviceflow: () => renderLocSfTab(loc), menu: () => renderLocMenu(loc), staff: renderLocStaff, schedule: renderLocSchedule, daytasks: renderLocDayTasks, timeclock: renderLocTimeClock, performance: () => renderLocPerformance(loc), floorplan: renderLocFloorPlan, equipment: renderLocEquipment, activity: renderLocActivity }[S.locTab])();
}

// ── Location activity trail (Owner/Admin/GM/Manager; manager = own location) ──
const actTime = (ts) => { if (!ts) return ''; const d = new Date(String(ts).replace(' ', 'T') + (/[Z+]/.test(String(ts).slice(10)) ? '' : 'Z')); return isNaN(d) ? ts : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); };
function actLabel(r) {
  if (r.detail && r.detail.event === 'login') return 'Signed in';
  if (r.detail && r.detail.event === 'login_failed') return 'Failed sign-in' + (r.detail.email ? ` (${r.detail.email})` : '');
  const p = r.path || '';
  if (p.includes('/public/checkin')) return 'Customer self check-in';
  const verb = { POST: 'Created', PUT: 'Updated', PATCH: 'Updated', DELETE: 'Deleted', GET: 'Viewed' }[r.method] || r.method || '';
  return `${verb} ${p.replace(/^\/api\//, '')}`.trim();
}
function actStatusBadge(s) { if (!s) return ''; const cls = s >= 200 && s < 300 ? 'ok' : (s === 401 || s === 403 ? 'out' : 'low'); return `<span class="badge ${cls}">${s}</span>`; }
const ACT_RANGES = [['day', 'Day'], ['week', 'Week'], ['month', 'Month'], ['all', 'All']];
async function renderLocActivity() {
  const range = S.locActRange || (S.locActRange = 'day');
  let rows;
  try { rows = await api(`/locations/${S.locDetailId}/activity?range=${range}&limit=500`); }
  catch (e) { $('locBody').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  const rangeBtns = ACT_RANGES.map(([k, l]) => `<button class="btn sm ${range === k ? '' : 'ghost'}" data-arange="${k}">${l}</button>`).join('');
  $('locBody').innerHTML = `
    <div class="row-between" style="margin:0 0 .7rem;gap:1rem;flex-wrap:wrap">
      <p class="sub" style="color:var(--muted);margin:0">Access trail for this location — Staff app and Management: sign-ins, changes, and denied attempts.</p>
      <div style="display:flex;gap:.35rem">${rangeBtns}</div>
    </div>
    ${rows.length ? `<div class="table-wrap"><table><thead><tr><th>When</th><th>Where</th><th>Who</th><th>Action</th><th class="num">Status</th><th>IP</th></tr></thead><tbody>
      ${rows.map(r => `<tr>
        <td class="mono">${esc(actTime(r.created_at))}</td>
        <td><span class="badge ${r.source === 'frontdesk' ? 'blue' : 'gray'}">${r.source === 'frontdesk' ? 'Front Desk' : 'Mgmt'}</span></td>
        <td>${r.user_name ? `<strong>${esc(r.user_name)}</strong>${r.user_role ? ` <span class="badge ${ROLE_CHIP[r.user_role] || 'gray'}">${esc(roleLabel(r.user_role))}</span>` : ''}` : '<span class="badge gray">system</span>'}</td>
        <td class="mono">${esc(actLabel(r))}</td>
        <td class="num">${actStatusBadge(r.status)}</td>
        <td class="mono" style="color:var(--muted)">${esc(r.ip || '—')}</td>
      </tr>`).join('')}
    </tbody></table></div>` : '<div class="empty">No activity in this range.</div>'}`;
  $('locBody').querySelectorAll('[data-arange]').forEach(b => b.onclick = () => { S.locActRange = b.dataset.arange; renderLocActivity(); });
}

async function renderLocInfo(loc) {
  const canEdit = ORG_ADMIN.includes(S.user.role);
  const canEditHours = ['owner', 'advanced_admin', 'ceo', 'president', 'admin', 'hr', 'manager'].includes(S.user.role);
  // A store manager can set their own location's break-reminder lead time even
  // though they don't get the full (owner/admin) location edit modal.
  const canEditLead = ['owner', 'advanced_admin', 'ceo', 'president', 'admin', 'hr', 'general_manager', 'regional_manager', 'manager', 'assistant_manager', 'kitchen_manager'].includes(S.user.role);
  const canViewFloor = ['owner', 'advanced_admin', 'ceo', 'president', 'admin', 'hr', 'manager', 'assistant_manager', 'kitchen_manager', 'general_manager', 'regional_manager'].includes(S.user.role);
  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const hoursMap = {}; loc.hours.forEach(h => hoursMap[h.day_of_week] = h);
  $('locBody').innerHTML = `
    <div class="acct-grid">
      <div class="section"><div class="row-between"><h3>Location details</h3>${canEdit ? '<button class="btn sm ghost" id="editLoc">Edit</button>' : ''}</div>
        <div class="profile-row"><span>Address</span><strong>${esc([loc.address, loc.city, loc.state, loc.zip].filter(Boolean).join(', ') || '—')}</strong></div>
        <div class="profile-row"><span>Phone</span><strong>${esc(loc.phone || '—')}</strong></div>
        <div class="profile-row"><span>Email</span><strong>${esc(loc.email || '—')}</strong></div>
        <div class="profile-row"><span>Manager</span><strong>${esc(loc.manager ? loc.manager.name : '—')}</strong></div>
        <div class="profile-row"><span>Seats</span><strong>${loc.seats || '—'}</strong></div>
        <div class="profile-row"><span>Opened</span><strong>${esc(loc.opening_date || '—')}</strong></div>
        <div class="profile-row"><span>Timezone</span><strong>${esc(loc.timezone || '—')}</strong></div>
        <div class="profile-row"><span>Break reminder lead</span><strong>${loc.break_reminder_lead_min != null ? loc.break_reminder_lead_min : 10} min before break${(canEditLead && !canEdit) ? ' <button class="btn sm ghost" id="editLead" style="margin-left:.5rem">Edit</button>' : ''}</strong></div>
      </div>
      <div class="section"><div class="row-between"><h3>Operating hours</h3>${canEditHours ? '<button class="btn sm ghost" id="editHours">Edit</button>' : ''}</div>
        ${days.map((d, i) => `<div class="profile-row"><span>${d}</span><strong>${fmtLocHours(hoursMap[i])}</strong></div>`).join('')}
      </div>
    </div>
    ${canViewFloor ? `<div class="section" id="locFloorSnap" style="margin-top:1rem"><div class="row-between"><h3>Floor status <span style="font-weight:400;color:var(--muted);font-size:.82rem">— live, right now</span></h3><div style="display:flex;gap:.4rem;align-items:center">${guestsToggleBtn('locFloorGuests')}<button class="btn sm ghost" id="locFloorOpen">Open Floor Plan →</button></div></div>
      <div id="locFloorSnapBody"><div class="empty">Loading floor status…</div></div></div>` : ''}`;
  if (canEdit) $('editLoc').onclick = () => locationModal(loc);
  if (canEditLead && !canEdit) $('editLead').onclick = () => breakLeadModal(loc);
  if (canEditHours) $('editHours').onclick = () => editHoursModal(loc);
  if (canViewFloor) {
    $('locFloorGuests').onclick = () => { toggleGuests(); renderLocDetail(); };
    $('locFloorOpen').onclick = () => { S.locTab = 'floorplan'; renderLocDetailTabs(); renderLocDetail(); };
    try {
      const fp = await api('/floorplan?location_id=' + loc.id);
      // Guard against the user having navigated away while the fetch was in flight.
      if (S.locTab !== 'details' || String(S.locDetailId) !== String(loc.id)) return;
      const body = $('locFloorSnapBody'); if (body) body.innerHTML = fpSnapshotHtml(fp);
    } catch (e) { const body = $('locFloorSnapBody'); if (body) body.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
  }
}
// Service Flow tab inside a location's manage view — the same live board as the standalone
// section, scoped to this store, right next to Details. Any manage-cap role can run it and (via
// the board's toggle) turn their own store's monitoring on/off. Reuses loadServiceFlow, which
// keeps refreshing only while this tab is active (see sfActive).
async function renderLocSfTab(loc) {
  S.sfLoc = String(loc.id);
  $('locBody').innerHTML = '<div class="empty">Loading…</div>';
  // A location must be connected to Toast to run Service Flow — show a clear state if it isn't.
  let s; try { s = await api('/toast/service-flow/status?location_id=' + loc.id); }
  catch (e) { if ($('locBody')) $('locBody').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  if (S.locTab !== 'serviceflow' || String(S.locDetailId) !== String(loc.id) || !$('locBody')) return;
  if (!s.mapped) {
    $('locBody').innerHTML = `<div class="section"><div class="empty">⏱️ <b>Service Flow</b> needs a Toast connection. <b>${esc(shortLoc(loc.name))}</b> isn’t connected to Toast yet — connect it under <b>Integrations → Toast</b>, then Service Flow can run here.</div></div>`;
    return;
  }
  $('locBody').innerHTML = `
    <div class="sf-wrap" id="sfWrap">
      <div class="sched-filters"><span class="sched-filter-total" id="sfMeta"></span></div>
      <div id="sfBanner"></div>
      <div id="sfTiming"></div>
      <div id="sfKpis"></div>
      <div id="sfBody" class="sf-tables"><div class="empty">Loading…</div></div>
      <details id="sfLog" style="margin-top:1.3rem">
        <summary style="cursor:pointer;font-weight:600">📋 Alert activity <span style="font-weight:400;color:var(--muted)">— who handled each alert, when &amp; what they did</span></summary>
        <div id="sfLogBody" class="empty" style="margin-top:.6rem">Expand to load…</div>
      </details>
    </div>`;
  if ($('sfLog')) $('sfLog').ontoggle = (e) => { if (e.target.open) loadSfLog(); };
  loadServiceFlow();
}

// Read-only floor snapshot for the Location Details tab — a point-in-time picture
// of who's seated. Reuses the Floor Plan status colors; no interaction.
function fpMiniTable(t) {
  const [lbl, c, bg] = dispOf(t);
  const occ = dispKey(t) !== 'available';
  const tip = occ ? `${lbl}${t.guest_name ? ' · ' + esc(t.guest_name) : ''}${t.party_size ? ' · ' + t.party_size + ' guests' : ''}${t.server_name ? ' · ' + esc(t.server_name) : ''}${t.check_due ? ' · check overdue' : ''}` : `Available · ${t.seats} seats`;
  const sub = occ && t.party_size && showGuests() ? `<span class="ftable-s">${t.party_size}👤</span>` : '';
  const badge = t.check_due ? '<span class="ftable-due">⏰</span>' : '';
  return `<div class="ftable ${t.shape === 'square' ? 'sq' : ''}${t.check_due ? ' due' : ''}" style="left:${t.pos_x}%;top:${t.pos_y}%;--ac:${c};--abg:${bg}" title="${esc(t.label)} · ${tip}">${ftLabel(t.label)}${sub}${badge}</div>`;
}
function fpSnapshotHtml(fp) {
  const all = fp.areas.flatMap(a => a.tables);
  if (!all.length) return '<div class="empty">No floor plan for this location yet. Open the Floor Plan tab to set one up.</div>';
  const sm = fp.summary;
  const legend = `<div class="fp-legend">${Object.entries(DISPLAY_STATUS).map(([k, [l, c]]) => `<span class="fp-leg"><span class="fp-dot" style="background:${c}"></span>${l} <span class="fp-leg-n">${all.filter(t => dispKey(t) === k).length}</span></span>`).join('')}</div>`;
  const bands = fp.areas.map(a => {
    const ts = (a.tables || []).filter(t => t.pos_y != null);
    if (!ts.length || !a.name) return '';
    return `<div class="fp-band" style="top:${Math.min(...ts.map(t => t.pos_y))}%">${esc(a.name)}</div>`;
  }).join('');
  const fbAspect = fp.aspect ? ` style="--fb-aspect:${fp.aspect}%"` : '';
  const board = `<div class="floor-board snapshot"${fbAspect}>${roomSvgM(fp.room_outline || []) + bands + all.map(fpMiniTable).join('')}</div>`;
  return `<div class="row-between" style="margin-bottom:.2rem"><div><span class="badge ok">${sm.available} available</span> <span class="badge ${sm.occupied ? 'blue' : 'gray'}">${sm.occupied} occupied</span> <span class="badge gray">${sm.tables} tables</span></div></div>${legend}${board}`;
}

// A day's operating hours as text — one or two service periods, or "Closed".
function fmtLocHours(h) {
  if (!h || h.is_closed) return 'Closed';
  const p1 = h.open_time && h.close_time ? `${h.open_time}–${h.close_time}` : '';
  const p2 = h.open_time2 && h.close_time2 ? `${h.open_time2}–${h.close_time2}` : '';
  return [p1, p2].filter(Boolean).join(', ') || 'Closed';
}
function editHoursModal(loc) {
  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const hoursMap = {}; loc.hours.forEach(h => hoursMap[h.day_of_week] = h);
  const host = $('modalHost');
  // Each day has two service periods; leave the second one blank for a single period.
  const dft = { open_time: '11:00', close_time: '15:00', open_time2: '17:00', close_time2: '21:00', is_closed: 0 };
  host.innerHTML = `<div class="modal-bg"><div class="modal"><h3>Operating hours</h3><div class="err" id="mErr"></div>
    <p class="sub" style="margin:.1rem 0 .7rem;color:var(--muted)">Two service periods per day (e.g. lunch then dinner). Leave the second period blank for a single period.</p>
    ${days.map((d, i) => { const h = hoursMap[i] || dft; return `<div class="hours-row"><span>${d}</span>
      <div class="hours-periods">
        <div class="hours-pair"><span class="hours-pn">1</span>${timeField('open-' + i, h.open_time || '')} – ${timeField('close-' + i, h.close_time || '')}</div>
        <div class="hours-pair"><span class="hours-pn">2</span>${timeField('open2-' + i, h.open_time2 || '')} – ${timeField('close2-' + i, h.close_time2 || '')}</div>
      </div>
      <label class="hours-cl"><input type="checkbox" data-closed="${i}" ${h.is_closed ? 'checked' : ''}> <span>Closed</span></label></div>`; }).join('')}
    <div class="actions"><button class="btn ghost" id="mCancel">Cancel</button><button class="btn" id="mOk">Save hours</button></div></div></div>`;
  const close = () => host.innerHTML = '';
  $('mCancel').onclick = close;
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
  wireTimeFields(host);
  $('mOk').onclick = async () => {
    const hours = days.map((d, i) => ({
      day_of_week: i,
      open_time: readTimeField('open-' + i) || null, close_time: readTimeField('close-' + i) || null,
      open_time2: readTimeField('open2-' + i) || null, close_time2: readTimeField('close2-' + i) || null,
      is_closed: host.querySelector(`[data-closed="${i}"]`).checked ? 1 : 0,
    }));
    try { await api('/locations/' + loc.id + '/hours', { method: 'PUT', body: JSON.stringify({ hours }) }); toast('Hours updated'); close(); renderLocDetail(); }
    catch (e) { $('mErr').textContent = e.message; }
  };
}

async function renderLocStaff() {
  const staff = await api('/locations/' + S.locDetailId + '/staff');
  const visiting = staff.filter(u => !u.is_home).length;
  $('locBody').innerHTML = `
    <p class="sub" style="color:var(--muted);margin-top:0">Roster for this location — staff based here plus anyone who also works here${visiting ? ` (<strong>${visiting}</strong> also cover another store)` : ''}. Set a person's stores in the Staff section.</p>
    <div class="table-wrap"><table><thead><tr><th>Name</th><th>Code</th><th>Email</th><th>Role</th><th>Status</th></tr></thead><tbody>
      ${staff.length ? staff.map(u => `<tr><td>${presenceDot(u.id)}<strong>${esc(u.name)}</strong>${u.is_home ? '' : ` <span class="badge blue" title="Home store: ${esc(u.home_location || '—')}">also works here</span>`}</td><td class="mono">${esc(u.employee_code || '—')}</td><td class="mono">${esc(u.email)}</td><td><span class="badge ${ROLE_CHIP[u.role] || 'gray'}">${esc(roleLabel(u.role))}</span></td><td>${u.is_active ? '<span class="badge ok">Active</span>' : '<span class="badge out">Inactive</span>'}</td></tr>`).join('') : '<tr><td colspan="5" class="empty">No staff assigned to this location yet.</td></tr>'}
    </tbody></table></div>`;
}

// ── Weekly schedule (per location) ───────────────────────────────────────────
// Local-date ISO — toISOString() would shift the date west of UTC (e.g. Pacific).
function fmtLocalIso(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
// Start of the pay/work week (Saturday) containing `dateStr` (default today). Work week: Saturday → Friday.
function weekStartOf(dateStr) { const d = dateStr ? new Date(dateStr + 'T00:00:00') : new Date(); const day = (d.getDay() + 1) % 7; d.setDate(d.getDate() - day); return fmtLocalIso(d); }
function addDaysIso(iso, n) { const d = new Date(iso + 'T00:00:00'); d.setDate(d.getDate() + n); return fmtLocalIso(d); }
const WD = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtDay = (iso) => { const d = new Date(iso + 'T00:00:00'); return `${MON[d.getMonth()]} ${d.getDate()}`; };
const todayIso = () => fmtLocalIso(new Date());
// Overtime caps: max 8h/day, 40h/week (full-time). Over-cap shifts are flagged,
// not blocked — the scheduler approves an exception to keep them.
const DAILY_MAX = 8, WEEKLY_MAX = 40;
// Flag a heavy task load when assigned day-task minutes exceed this share of the
// person's worked time that day (they still have their main role to do).
const TASK_LOAD_RATIO = 0.5;
// { min, work, pct, heavy } for a day's assigned task load vs worked minutes.
const taskLoad = (shifts) => {
  const min = sumTaskMinutes(shifts);
  const work = Math.round(sumHours(shifts) * 60);
  const pct = work > 0 ? Math.round((min / work) * 100) : 0;
  return { min, work, pct, heavy: min > 0 && work > 0 && min > work * TASK_LOAD_RATIO };
};
function minutesBetween(start, end) {
  if (!start || !end) return 0;
  const [h1, m1] = start.split(':').map(Number), [h2, m2] = end.split(':').map(Number);
  let mins = (h2 * 60 + m2) - (h1 * 60 + m1);
  if (mins < 0) mins += 1440; // crosses midnight
  return mins;
}
const shiftHours = (start, end) => minutesBetween(start, end) / 60;
// Breaks are paid (10 min each) and do NOT reduce worked hours.
// A schedule entry is a work shift, or a leave entry (sick / vacation / on-leave).
const isLeaveShift = (s) => !!(s && s.kind && s.kind !== 'work');
const leaveHoursOf = (s) => s.leave_hours != null ? s.leave_hours : (s.all_day ? 8 : shiftHours(s.start_time, s.end_time));
// Leave kinds. Paid = counted toward pay (sick, vacation); unpaid = shown on the
// schedule but NOT paid (leave). Labels are the staff-facing names.
const LEAVE_META = { sick: { label: 'Paid Sick Leave', icon: '🤒', chip: 'low', paid: true }, vacation: { label: 'PTO', icon: '🏖️', chip: 'blue', paid: true }, leave: { label: 'Unpaid Time Off', icon: '🚫', chip: 'gold', paid: false } };
const PAID_LEAVE_KINDS = ['sick', 'vacation'];   // vacation = PTO, sick = paid sick leave
// A stable, distinct colour per job name so the same role reads the same colour across
// the schedule — makes it easy to spot who's doing what at a glance. Hash → hue; fixed
// saturation/lightness keeps white chip text legible for every hue.
function jobHue(name) { let h = 0; const s = String(name || ''); for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h % 360; }
function jobColor(name) { const h = jobHue(name); return { bg: `hsl(${h} 55% 40%)`, bd: `hsl(${h} 55% 30%)` }; }
// Optional per-shift colour override — a fixed named palette a manager can pick in the
// shift editor (keys mirror the backend's SHIFT_COLORS). null/empty = colour by job.
const SCHED_COLORS = [
  { key: 'purple', label: 'Purple', h: 275 }, { key: 'blue', label: 'Blue', h: 215 },
  { key: 'teal', label: 'Teal', h: 185 }, { key: 'green', label: 'Green', h: 140 },
  { key: 'olive', label: 'Olive', h: 80 }, { key: 'amber', label: 'Amber', h: 42 },
  { key: 'orange', label: 'Orange', h: 25 }, { key: 'red', label: 'Red', h: 5 },
  { key: 'pink', label: 'Pink', h: 330 }, { key: 'gray', label: 'Gray', h: null },
];
function schedColorByKey(k) {
  const c = SCHED_COLORS.find(x => x.key === k); if (!c) return null;
  if (c.h == null) return { bg: 'hsl(0 0% 45%)', bd: 'hsl(0 0% 35%)' };
  return { bg: `hsl(${c.h} 55% 40%)`, bd: `hsl(${c.h} 55% 30%)` };
}
// The colour to paint a scheduled shift: an explicit per-shift override if set, else the
// first assigned job's stable colour (the long-standing default).
function shiftColor(s) { return (s && s.color && schedColorByKey(s.color)) || (s && s.jobs && s.jobs.length ? jobColor(s.jobs[0].name) : null); }
// Schedule row grouping. Staff are grouped for roster-building in the house's own order:
// management pinned on top, then Lead → Host → Service → Bar → Bus → Line Cook →
// Food Runner → Dishwasher → Central Kitchen → Driver → Helper Handy Man, with anything
// unrecognised in an "Other" group last. Each group's keywords are matched (case-insensitive
// substring) against a staffer's job title (or account role when no title is set); the FIRST
// group that matches wins, so keep the order and keep the keywords specific. All cook titles
// (Grill / Prep / Broth / Line / Pho Cook) fold into Line Cook; Kitchen Assistant is its own
// group; Cashier sits under Service. HR is migrating staff onto these titles — empty groups hide.
const SCHED_GROUPS = [
  { name: 'Management',       keys: ['manager', 'general manager', 'assistant manager', 'owner'] },
  { name: 'Lead',             keys: ['shift lead', 'lead', 'leader'] },
  { name: 'Host',             keys: ['host', 'front desk', 'frontdesk'] },
  { name: 'Service',          keys: ['server', 'service', 'waiter', 'waitstaff', 'serve', 'cashier', 'register'] },
  { name: 'Bar',              keys: ['barista', 'bartender', 'backbar', 'bar'] },
  { name: 'Bus',              keys: ['busser', 'bus'] },
  { name: 'Line Cook',        keys: ['line cook', 'pho cook', 'grill cook', 'prep cook', 'broth cook', 'cook', 'nuong', 'cuon', 'expo', 'pastry'] },
  { name: 'Kitchen Assistant', keys: ['kitchen assistant', 'kitchen asst', 'kitchen aide', 'kitchen helper'] },
  { name: 'Food Runner',      keys: ['food runner', 'runner'] },
  { name: 'Dishwasher',       keys: ['dishwasher', 'dish'] },
  { name: 'Central Kitchen',  keys: ['central kitchen', 'central', 'commissary'] },
  { name: 'Driver',           keys: ['driver', 'delivery'] },
  { name: 'Helper Handy Man', keys: ['helper', 'handyman', 'handy man', 'handy', 'maintenance'] },
];
const SCHED_OTHER = { name: 'Other', rank: 99 };
// Resolve a job title / role label to its roster group ({ name, rank }). First match wins.
function schedGroup(label) {
  const n = String(label || '').toLowerCase().trim();
  if (n) for (let i = 0; i < SCHED_GROUPS.length; i++) {
    if (SCHED_GROUPS[i].keys.some(k => n.includes(k))) return { name: SCHED_GROUPS[i].name, rank: i };
  }
  return SCHED_OTHER;
}
// "View by role" grid: the fixed order the role rows appear in (owner's order, 2026-12-04).
// A role here is the shift's assigned job-label (what shows under the time on a shift card) —
// e.g. a shift tagged both Host and Leader groups under "Host, Leader". Labels not listed
// here sort to the end (alphabetically). Matched case-insensitively against the shift label.
const SCHED_ROLE_ORDER = [
  'Assistant Manager', 'Leader', 'Host', 'Host, Leader', 'Cook', 'Line Cook', 'Cook Pho',
  'Central Kitchen', 'Kitchen', 'Supply Delivery', 'Back Service', 'Food Runner', 'Server',
  'Dish', 'Busser',
];
const roleOrderIndex = (label) => {
  const n = String(label || '').toLowerCase().trim();
  const i = SCHED_ROLE_ORDER.findIndex(r => r.toLowerCase() === n);
  return i === -1 ? 999 : i;
};
const shiftWorkedHours = (s) => isLeaveShift(s) ? 0 : shiftHours(s.start_time, s.end_time);
// Break rules: 10 min each. A break is allowed when the SHIFT is at least 3.5h, OR the
// person's whole-day worked total is 6h+ (so split shifts whose pieces are each under 3.5h
// — e.g. 3h morning + 3h afternoon = 6h — still earn breaks). Then as many as the manager
// needs within the shift, capped per day (DAY_BREAK_CAP) unless the day tops 10h.
const BREAK_MIN = 10;
const MIN_BREAK_HOURS = 3.5;
const DAY_BREAK_HOURS = 6;    // …or the whole day totals at least this many worked hours
const DAY_BREAK_CAP = 2;      // max breaks per day…
const LONG_DAY_HOURS = 10;    // …unless the day totals more than this many worked hours
const breaksAllowed = (shiftH, dayH = 0) => shiftH >= MIN_BREAK_HOURS || dayH >= DAY_BREAK_HOURS;
const addMinutes = (t, m) => { if (!t) return ''; const [h, mm] = t.split(':').map(Number); let x = (h * 60 + mm + m) % 1440; if (x < 0) x += 1440; return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`; };
const sumHours = (shifts) => shifts.reduce((t, s) => t + shiftWorkedHours(s), 0);
// Paid leave (sick / vacation / on-leave) hours — counted toward pay, not worked hours.
const sumLeaveHours = (shifts) => shifts.reduce((t, s) => t + (isLeaveShift(s) ? (Number(leaveHoursOf(s)) || 0) : 0), 0);
// PAID leave only (Paid Sick Leave + PTO). Unpaid Time Off is excluded from pay.
const isPaidLeave = (s) => PAID_LEAVE_KINDS.includes(s && s.kind);
const sumPaidLeaveHours = (shifts) => shifts.reduce((t, s) => t + (isPaidLeave(s) ? (Number(leaveHoursOf(s)) || 0) : 0), 0);
const breakMinutes = (s) => (s.breaks || []).reduce((t, b) => t + minutesBetween(b.start_time, b.end_time), 0);
const sumBreakMinutes = (shifts) => shifts.reduce((t, s) => t + breakMinutes(s), 0);
// Total estimated minutes of the day tasks assigned to a person that day (deduped —
// the same task can appear on more than one of the day's shifts).
const sumTaskMinutes = (shifts) => {
  const seen = new Set(); let m = 0;
  shifts.forEach(s => (s.tasks || []).forEach(t => { if (!seen.has(t.id)) { seen.add(t.id); m += (t.est_minutes || 0); } }));
  return m;
};
const fmtDur = (m) => m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? ' ' + (m % 60) + 'm' : ''}` : `${m}m`;
const fmtH = (h) => (Math.round(h * 10) / 10).toString().replace(/\.0$/, '');
// "17:30" -> "5:30pm", "23:00" -> "11pm" — the shift-card time format.
const to12h = (hhmm) => { if (!hhmm) return '—'; const [H, M] = String(hhmm).split(':').map(Number); if (isNaN(H)) return hhmm; const ap = H < 12 ? 'am' : 'pm'; const h = (H % 12) || 12; return M ? `${h}:${String(M).padStart(2, '0')}${ap}` : `${h}${ap}`; };
const fmtBreak = (b) => `${b.start_time || '—'}–${b.end_time || '—'}${b.label ? ' ' + b.label : ''}`;

// Schedule view filters, remembered per viewer in this browser. showPay defaults on.
function loadSchedFilters() {
  const def = { scheduledOnly: false, thisLocOnly: false, role: '', showPay: true, timeOff: false, name: '', by: 'staff' };
  try { return Object.assign(def, JSON.parse(localStorage.getItem('phn_sched_filters') || '{}')); }
  catch { return def; }
}
// Which period the schedule shows: 'week' (default), 'month' or 'day'. Per viewer.
function loadSchedPeriod() {
  let p; try { p = localStorage.getItem('phn_sched_period'); } catch { p = null; }
  return (p === 'month' || p === 'day') ? p : 'week';
}
function setSchedPeriod(p) { S.schedPeriod = p; try { localStorage.setItem('phn_sched_period', p); } catch { /* ignore */ } }
// Shift a 'YYYY-MM' month string by n months.
function addMonthIso(ym, n) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
// The Week / Month / Day picker shared by every schedule view.
function schedPeriodSelect(period) {
  return `<select id="schPeriod" class="sched-period" title="View by week, month or day" aria-label="Period">
    <option value="week" ${period === 'week' ? 'selected' : ''}>Week</option>
    <option value="month" ${period === 'month' ? 'selected' : ''}>Month</option>
    <option value="day" ${period === 'day' ? 'selected' : ''}>Day</option>
  </select>`;
}
function wireSchedPeriodSelect() {
  const el = $('schPeriod'); if (!el) return;
  el.onchange = (e) => { setSchedPeriod(e.target.value); renderLocSchedule(); };
}

async function renderLocSchedule() {
  const period = S.schedPeriod || (S.schedPeriod = loadSchedPeriod());
  if (period === 'month') return renderLocScheduleMonth();
  const dayMode = period === 'day';
  const canEdit = canManageLocation(S.locDetailId);
  const weekParam = dayMode ? (S.schedDay || '') : (S.schedWeek || '');
  // Read filters up front so we can also pull pending time-off requests when the
  // "Time off & requests" filter is on (managers/owner/HR only).
  const F = S.schedFilters || (S.schedFilters = loadSchedFilters());
  const wantReqs = F.timeOff && myCap('manage');
  let data, jobs, reqData;
  try {
    [data, jobs, reqData] = await Promise.all([
      api('/schedule/week?location_id=' + S.locDetailId + (weekParam ? '&week=' + weekParam : '')),
      api('/schedule/jobs?active=1'),
      wantReqs ? api('/schedule/leave-requests?status=pending&works_at=1&location_id=' + S.locDetailId).catch(() => ({ requests: [] })) : Promise.resolve(null),
    ]);
  } catch (e) { $('locBody').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  S.schedWeek = data.week_start;
  const days = data.days;
  if (dayMode && (!S.schedDay || !days.includes(S.schedDay))) {
    S.schedDay = (data.today && days.includes(data.today)) ? data.today : days[0];
  }
  const viewDays = dayMode ? [S.schedDay] : days;
  // View filters were loaded above. scopeDay narrows to the selected day in Day view.
  const inThisLoc = (s) => String(s.location_id) === String(data.location.id);
  const scopeDay = (arr) => dayMode ? arr.filter(s => s.shift_date === S.schedDay) : arr;
  // The name total is THIS location's hours/pay; the all-locations total is a
  // separate line shown when the person is also scheduled elsewhere.
  const hereShifts = (st) => scopeDay(st.shifts.filter(inThisLoc));
  const allShifts = (st) => scopeDay(st.shifts);
  const workedHere = (st) => sumHours(hereShifts(st));                 // worked hours here (OT basis)
  const leaveHere = (st) => sumPaidLeaveHours(hereShifts(st));         // PAID leave here (sick + PTO); Unpaid Time Off excluded
  const paidHere = (st) => workedHere(st) + leaveHere(st);            // total PAID hours here (worked + paid leave)
  const workedAll = (st) => sumHours(allShifts(st));                   // worked hours across all locations
  const paidAll = (st) => workedAll(st) + sumPaidLeaveHours(allShifts(st));
  const otherLocCount = (st) => new Set(allShifts(st).filter(s => !inThisLoc(s)).map(s => s.location_id)).size;
  const cell = (st, day) => {
    const dayShifts = st.shifts.filter(s => s.shift_date === day);
    const here = dayShifts.filter(s => String(s.location_id) === String(data.location.id));
    const away = dayShifts.filter(s => String(s.location_id) !== String(data.location.id));
    const awayWork = away.filter(s => !isLeaveShift(s));     // scheduled at another store
    const awayLeave = away.filter(isLeaveShift);             // approved time off booked at their home store
    const dayTotal = sumHours(dayShifts);
    const brkLine = (s) => (s.breaks && s.breaks.length)
      ? `<div class="shift-breaks">${s.breaks.map(b => `<span class="brk-chip" title="Break">☕ ${esc(fmtBreak(b))}</span>`).join('')}</div>` : '';
    const taskLine = (s) => (s.tasks && s.tasks.length)
      ? `<div class="shift-tasks">${s.tasks.map(t => `<span class="task-chip${t.done ? ' done' : ''}" data-tip="${esc(chipTip(t, t.task_time ? 'at ' + t.task_time : ''))}">📋 ${t.task_time ? esc(to12h(t.task_time)) + ' ' : ''}${esc(t.name)}</span>`).join('')}</div>` : '';
    const hereCards = here.filter(s => !isLeaveShift(s)).map(s => {
      // Colour the whole block: the per-shift override if the manager picked one, else the job colour.
      const c = shiftColor(s);
      const st = c ? ` style="background:${c.bg};border-color:${c.bd}"` : '';
      const draft = s.published === 0;
      return `<div class="shift-card${canEdit ? ' editable' : ''}${c ? ' has-job' : ''}${draft ? ' draft' : ''}"${st} data-shift="${s.id}">
        <div class="shift-time">${to12h(s.start_time)}–${to12h(s.end_time)}${draft ? ' <span class="draft-tag" title="Not published — staff can’t see this yet">Draft</span>' : ''}</div>
        <div class="shift-jobs">${s.jobs.length ? s.jobs.map(j => esc(j.name)).join(', ') : 'no jobs'}</div>
        ${taskLine(s)}${brkLine(s)}
      </div>`;
    }).join('');
    const leaveCards = here.filter(isLeaveShift).map(s => {
      const m = LEAVE_META[s.kind] || { label: s.kind, icon: '', chip: 'gray' };
      const dur = s.all_day ? 'all day' : `${fmtH(leaveHoursOf(s))}h${s.start_time ? ` · ${s.start_time}–${s.end_time}` : ''}`;
      return `<div class="leave-card ${m.chip}${canEdit ? ' editable' : ''}" data-shift="${s.id}" title="${esc(m.label)} — ${dur}">${m.icon} <b>${esc(m.label)}</b> <span class="leave-dur">${dur}</span></div>`;
    }).join('');
    const awayCards = F.thisLocOnly ? '' : awayWork.map(s => `<div class="shift-card away" title="Scheduled at ${esc(shortLoc(s.location_name))}">
        <div class="shift-time">${to12h(s.start_time)}–${to12h(s.end_time)}</div>
        <div class="shift-away-loc">@ ${esc(shortLoc(s.location_name))}</div>
      </div>`).join('');
    // Approved time off is booked at the person's HOME store, but it means they're off
    // everywhere — so show it on EVERY store they work at (always, even under "this location
    // only"). Read-only here: it's edited from the home store's grid, so no data-shift.
    const awayLeaveCards = awayLeave.map(s => {
      const m = LEAVE_META[s.kind] || { label: s.kind, icon: '', chip: 'gray' };
      const dur = s.all_day ? 'all day' : `${fmtH(leaveHoursOf(s))}h${s.start_time ? ` · ${s.start_time}–${s.end_time}` : ''}`;
      return `<div class="leave-card ${m.chip} away-leave" title="${esc(m.label)} — ${dur} · time off (home: ${esc(shortLoc(s.location_name))})">${m.icon} <b>${esc(m.label)}</b> <span class="leave-dur">${dur}</span><span class="leave-awayloc">home: ${esc(shortLoc(s.location_name))}</span></div>`;
    }).join('');
    // Availability offers for this person on this day — a green band showing they told
    // managers they're free to work. Informational; editors can click to open the shift
    // modal prefilled with that date + time (one-click convert the offer into a shift).
    const availCards = (st.availability || []).filter(a => a.avail_date === day).map(a =>
      `<div class="avail-card${canEdit ? ' editable' : ''}" data-avail="${a.id}" data-availstaff="${st.id}" data-availday="${day}" data-availstart="${esc(a.start_time)}" data-availend="${esc(a.end_time)}" title="${esc(st.name)} is available ${esc(to12h(a.start_time))}–${esc(to12h(a.end_time))}${a.note ? ' · ' + esc(a.note) : ''}${canEdit ? ' — click to schedule' : ''}">🟢 <b>Available</b> <span class="avail-dur">${esc(to12h(a.start_time))}–${esc(to12h(a.end_time))}</span></div>`).join('');
    const add = canEdit ? `<button class="shift-add" data-add="${st.id}" data-day="${day}" title="Add shift">+</button>` : '';
    return `<td class="sched-cell${dayTotal > DAILY_MAX ? ' cell-over' : ''}">${hereCards}${leaveCards}${awayLeaveCards}${awayCards}${availCards}${add}</td>`;
  };
  // Under each staff name: total scheduled hours (the week, or the day in Day view)
  // and the resulting pay (hours × their pay rate).
  const max = dayMode ? DAILY_MAX : WEEKLY_MAX;
  const nameTotal = (st) => {
    if (!F.showPay) return '';
    const worked = workedHere(st), leave = leaveHere(st), paid = worked + leave;
    const rate = Number(st.hourly_rate) || 0;
    const pay = paid * rate;                 // pay covers worked + paid leave hours at THIS location
    const over = worked > max;               // overtime is about worked hours only
    const title = `${leave > 0 ? `${worked.toFixed(2)} worked + ${leave.toFixed(2)} leave = ${paid.toFixed(2)} h` : `${paid.toFixed(2)} h`} × $${rate.toFixed(2)}/h${over ? ` — worked over the ${max}h limit` : ''}${dayMode ? ' — this day' : ''}`;
    // When the person is also scheduled at other stores, show their grand total across
    // all locations (turns red past the limit — useful for spotting cross-store overtime).
    let allLine = '';
    if (!F.thisLocOnly && otherLocCount(st) > 0) {
      const allPaid = paidAll(st), allOver = workedAll(st) > max;
      allLine = `<div class="sched-alllocs${allOver ? ' over' : ''}" title="Total across every location this ${dayMode ? 'day' : 'week'}${allOver ? ` — over the ${max}h limit combined` : ''}">(${allPaid.toFixed(2)} hrs, all locations)</div>`;
    }
    return `<div class="sched-name-total${over ? ' over' : ''}" title="${title}">${paid.toFixed(2)} hrs / $${pay.toFixed(2)}${over ? ' ⚠' : ''}${leave > 0 ? `<span class="sched-leave-inc">incl. ${leave.toFixed(2)}h paid leave</span>` : ''}</div>${allLine}`;
  };
  // Read/unread eye: has the staffer opened their own schedule for this week since it
  // last changed? Shown only when they actually have shifts to review.
  const seenEye = (st) => {
    if (!st.has_schedule) return '';
    const when = st.seen_at ? ` on ${fmtDay(String(st.seen_at).slice(0, 10))}` : '';
    const title = st.schedule_seen ? `Opened their schedule${when}` : (st.seen_at ? `Hasn't opened the latest schedule (last viewed${when})` : 'Hasn’t opened their schedule yet');
    return `<span class="sched-seen ${st.schedule_seen ? 'read' : 'unread'}" title="${esc(title)}" aria-label="${st.schedule_seen ? 'Schedule viewed' : 'Schedule not viewed'}">👁️</span>`;
  };

  // The roster GROUP each staffer falls in (Lead, Host, Service, Line Cook …), from their
  // job title — or account role when no title is set. Drives the group headers, the row
  // order and the Position filter; management is pinned on top, unknown titles → "Other".
  const staffGroup = (st) => schedGroup((st.job_title && String(st.job_title).trim()) || roleLabel(st.role));
  const groupLabel = (st) => staffGroup(st).name;
  const grpRank = (st) => staffGroup(st).rank;
  // Groups present here, in roster order, for the Position filter dropdown.
  const seenG = new Map();
  for (const s of data.staff) { const g = staffGroup(s); if (!seenG.has(g.name)) seenG.set(g.name, g.rank); }
  const positionsPresent = [...seenG.entries()].sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0])).map(e => e[0]);
  if (F.role && !positionsPresent.includes(F.role)) F.role = '';   // that group is no longer here
  // Any leave (PTO / sick / unpaid) in view — counting time off booked at ANY store the
  // person works at, not just this one, so the Time-off filter surfaces them on every
  // store's grid (their leave may be booked at their home store).
  const hasLeaveInView = (st) => allShifts(st).some(isLeaveShift);
  let shownStaff = data.staff;
  if (F.role) shownStaff = shownStaff.filter(s => groupLabel(s) === F.role);     // filter by group
  if (F.timeOff) shownStaff = shownStaff.filter(hasLeaveInView);                // only staff on leave this view
  else if (F.scheduledOnly) shownStaff = shownStaff.filter(s => paidHere(s) > 0); // scheduled at this location
  // Order the shown staff by position group, then alphabetically by name (group
  // headers are inserted below).
  shownStaff = shownStaff.slice().sort((a, b) =>
    grpRank(a) - grpRank(b)
    || groupLabel(a).localeCompare(groupLabel(b))
    || (a.name || '').localeCompare(b.name || ''));
  const totH = shownStaff.reduce((t, s) => t + paidHere(s), 0);
  const totLeave = shownStaff.reduce((t, s) => t + leaveHere(s), 0);
  const totPay = shownStaff.reduce((t, s) => t + paidHere(s) * (Number(s.hourly_rate) || 0), 0);
  const anyFilter = F.scheduledOnly || F.thisLocOnly || !!F.role || F.timeOff || !!(F.name && F.name.trim());
  const colspan = viewDays.length + 1;
  // Time-off & requests panel: when the filter is on, show pending time-off requests
  // for this location that leaders can approve/reject inline (staff rows are already
  // narrowed to those scheduled as leave above).
  let timeOffPanel = '';
  if (F.timeOff) {
    if (!myCap('manage')) {
      timeOffPanel = `<div class="sched-timeoff"><div class="sto-h">🏖 Time off</div>
        <p class="sub" style="color:var(--muted);margin:.2rem 0 0">Showing staff scheduled as time off. Pending requests are reviewed by managers, owners and HR.</p></div>`;
    } else {
      const reqs = (reqData && reqData.requests) || [];
      const kindL = (k) => k === 'leave' ? '🚫 Unpaid Time Off' : k === 'vacation' ? '🏖 PTO' : '🤒 Sick Leave';
      const spanL = (r) => r.all_day ? (r.start_date === r.end_date ? fmtDay(r.start_date) : `${fmtDay(r.start_date)} – ${fmtDay(r.end_date)}`) : `${fmtDay(r.start_date)} · ${r.hours}h`;
      // A request is reviewed at the requester's HOME store. When this grid is for another
      // store the person also works at, the request still shows (so the manager knows they're
      // asking off) but is read-only — approval authority mirrors the backend /decide rule:
      // all-location leadership, or a manager of the request's home store.
      const canActReq = (r) => roleScopeOf(S.user.role) === 'all' || String(S.user.location_id) === String(r.location_id);
      const cards = reqs.map(r => {
        const elsewhere = String(r.location_id) !== String(data.location.id);
        const act = canActReq(r)
          ? `<button class="btn sm" data-approve="${r.id}">Approve</button><button class="btn sm ghost danger" data-reject="${r.id}">Reject</button>`
          : `<span class="sto-review-at" title="Reviewed by a manager of their home store">Reviewed at ${esc(shortLoc(r.location_name))}</span>`;
        return `<div class="sto-req">
        <div class="sto-req-main"><strong>${esc(r.user_name)}</strong> <span class="badge ${ROLE_CHIP[r.user_role] || 'gray'}">${esc(r.user_role)}</span>${elsewhere ? ` <span class="badge blue" title="Home store — where this request is reviewed">${esc(shortLoc(r.location_name))}</span>` : ''}
          <span class="sto-what">${kindL(r.kind)} · <strong>${spanL(r)}</strong></span>${r.reason ? ` <span class="sto-reason">📝 ${esc(r.reason)}</span>` : ''}</div>
        <div class="sto-req-act">${act}</div>
      </div>`;
      }).join('');
      timeOffPanel = `<div class="sched-timeoff"><div class="sto-h">⏳ Pending time-off requests <span class="badge ${reqs.length ? 'gold' : 'gray'}">${reqs.length}</span></div>
        ${reqs.length ? cards : '<p class="sub" style="color:var(--muted);margin:.2rem 0 0">No pending requests for this location.</p>'}</div>`;
    }
  }

  const dayLabel = () => { const d = S.schedDay, wd = WD[(new Date(d + 'T00:00:00').getDay() + 6) % 7]; return `${wd}, <strong>${fmtDay(d)}</strong>, ${d.slice(0, 4)}${d === data.today ? ' · <span class="badge blue">Today</span>' : ''}`; };
  const weekLabel = `Week of <strong>${fmtDay(days[0])}</strong> – <strong>${fmtDay(days[6])}</strong>, ${days[6].slice(0, 4)}`;

  // Staff rows, grouped by position: a divider header precedes each new job-title group
  // so a manager building a fresh week reads the roster position-by-position (leads →
  // servers → cooks → …). Headers are skipped when only one group is in view.
  const multiGroup = new Set(shownStaff.map(groupLabel)).size > 1;
  let _grp = null;
  const staffRows = shownStaff.map(st => {
    const gl = groupLabel(st);
    let header = '';
    if (multiGroup && gl !== _grp) {
      _grp = gl;
      const n = shownStaff.filter(s => groupLabel(s) === gl).length;
      header = `<tr class="sched-role-group"><td colspan="${colspan}"><span class="srg-title">${esc(gl)}</span><span class="srg-count">${n} ${n === 1 ? 'person' : 'people'}</span></td></tr>`;
    }
    const copyDayBtn = canEdit ? ` <button class="sched-copyday" data-copyday="${st.id}" title="Copy one day's shifts to other days of the week">⧉</button>` : '';
    return header + `<tr data-srow="1" data-sname="${esc((st.name || '').toLowerCase())}">
        <td class="sched-name"><div class="sched-name-row"><strong>${esc(st.name)}</strong> <span class="badge ${ROLE_CHIP[st.role] || 'gray'}">${esc(st.role)}</span>
          ${String(st.home_location_id) === String(data.location.id) ? '' : '<span class="badge blue" title="Home location is elsewhere">visiting</span>'}${seenEye(st)}${copyDayBtn}</div>${nameTotal(st)}</td>
        ${viewDays.map(d => cell(st, d)).join('')}
      </tr>`;
  }).join('');

  // ── View by role ─────────────────────────────────────────────────────────
  // A transpose of the grid: rows are ROLES (the shift's job-label), not staff.
  // Every work shift at this location is bucketed by its job-label; each day cell
  // lists that role's shifts for the day as time · staff name · break, and the first
  // column shows the role with its total scheduled hours for the week (or day).
  const byRole = F.by === 'role';
  const roleKeyOf = (s) => (s.jobs && s.jobs.length) ? s.jobs.map(j => j.name).join(', ').trim() : 'No role set';
  const roleMap = new Map();   // label → [{ s, name, rate }]
  for (const st of data.staff) {
    for (const s of st.shifts) {
      if (!inThisLoc(s) || isLeaveShift(s)) continue;
      if (dayMode && s.shift_date !== S.schedDay) continue;
      const key = roleKeyOf(s);
      if (!roleMap.has(key)) roleMap.set(key, []);
      roleMap.get(key).push({ s, name: st.name, rate: Number(st.hourly_rate) || 0 });
    }
  }
  // Always show the full standard role list (owner's order) as rows — even a role with
  // zero shifts this week appears as an empty row, so an unstaffed role is obvious at a
  // glance. Any shift whose label isn't on the standard list is appended after, alpha.
  const presentByLc = new Map();   // lowercased label → { label, items }
  for (const [label, items] of roleMap) presentByLc.set(label.toLowerCase().trim(), { label, items });
  const orderedRoles = [];
  const usedLc = new Set();
  for (const r of SCHED_ROLE_ORDER) {
    const lc = r.toLowerCase();
    const hit = presentByLc.get(lc);
    orderedRoles.push({ label: hit ? hit.label : r, items: hit ? hit.items : [] });
    usedLc.add(lc);
  }
  [...presentByLc.entries()].filter(([lc]) => !usedLc.has(lc))
    .sort((a, b) => a[1].label.localeCompare(b[1].label))
    .forEach(([, v]) => orderedRoles.push({ label: v.label, items: v.items }));
  const roleTotH = [...roleMap.values()].reduce((t, items) => t + items.reduce((a, it) => a + shiftWorkedHours(it.s), 0), 0);
  const rolesStaffed = orderedRoles.filter(r => r.items.length).length;
  const roleCard = (item) => {
    const s = item.s;
    const c = shiftColor(s);
    const style = c ? ` style="background:${c.bg};border-color:${c.bd}"` : '';
    const draft = s.published === 0;
    const brk = (s.breaks && s.breaks.length)
      ? `<div class="shift-breaks">${s.breaks.map(b => `<span class="brk-chip" title="Break">☕ ${esc(fmtBreak(b))}</span>`).join('')}</div>` : '';
    return `<div class="shift-card role-card${canEdit ? ' editable' : ''}${c ? ' has-job' : ''}${draft ? ' draft' : ''}"${style} data-shift="${s.id}" data-sname="${esc((item.name || '').toLowerCase())}" data-h="${shiftWorkedHours(s).toFixed(4)}" data-pay="${(shiftWorkedHours(s) * (item.rate || 0)).toFixed(4)}">
        <div class="shift-time">${to12h(s.start_time)}–${to12h(s.end_time)}${draft ? ' <span class="draft-tag" title="Not published — staff can’t see this yet">Draft</span>' : ''}</div>
        <div class="shift-jobs shift-staffname">${esc(item.name)}</div>
        ${brk}
      </div>`;
  };
  const roleRows = orderedRoles.map(({ label, items }) => {
    const weekH = items.reduce((t, it) => t + shiftWorkedHours(it.s), 0);
    const pay = items.reduce((t, it) => t + shiftWorkedHours(it.s) * it.rate, 0);
    const n = items.length;
    const unlisted = roleOrderIndex(label) === 999;
    const empty = n === 0;
    const totLine = `<div class="sched-name-total${empty ? ' role-empty' : ''}" title="Total scheduled hours for ${esc(label)} this ${dayMode ? 'day' : 'week'}">${empty ? 'nobody scheduled' : `${weekH.toFixed(2)} hrs${F.showPay ? ` / $${pay.toFixed(2)}` : ''}`}</div>`;
    const dayCell = (d) => {
      const ds = items.filter(it => it.s.shift_date === d).sort((a, b) => (a.s.start_time || '').localeCompare(b.s.start_time || ''));
      const dayH = ds.reduce((t, it) => t + shiftWorkedHours(it.s), 0);
      const head = ds.length ? `<div class="role-cell-count" title="${ds.length} on shift · ${fmtH(dayH)}h">${ds.length} · ${fmtH(dayH)}h</div>` : '';
      const add = canEdit ? `<button class="shift-add" data-roleadd="${esc(label)}" data-day="${d}" title="Schedule someone as ${esc(label)}">+</button>` : '';
      return `<td class="sched-cell role-day-cell">${head}${ds.map(roleCard).join('')}${add}</td>`;
    };
    return `<tr data-rrow="1" class="${empty ? 'role-row-empty' : ''}">
        <td class="sched-name sched-role-name"><div class="sched-name-row"><strong>${esc(label)}</strong>${unlisted ? ' <span class="badge gray" title="Not in the standard role list">other</span>' : ''} <span class="badge role-shift-count ${empty ? 'gray' : 'blue'}">${n} ${n === 1 ? 'shift' : 'shifts'}</span></div>${totLine}</td>
        ${viewDays.map(dayCell).join('')}
      </tr>`;
  }).join('');

  // Time off belongs to no job-role, so the By-role transpose above (work shifts only) would
  // hide it. Collect every leave entry — PTO / Paid Sick Leave / Unpaid Time Off, whether booked
  // here or at the person's home store — into one "🏖 Time Off" row so a manager building the
  // week by role still sees who's unavailable each day.
  const leaveRoleCard = (item) => {
    const s = item.s;
    const m = LEAVE_META[s.kind] || { label: s.kind, icon: '', chip: 'gray' };
    const away = String(s.location_id) !== String(data.location.id);
    const dur = s.all_day ? 'all day' : `${fmtH(leaveHoursOf(s))}h${s.start_time ? ` · ${s.start_time}–${s.end_time}` : ''}`;
    const editable = canEdit && !away;   // away leave is edited from the home store, not here
    return `<div class="leave-card role-card ${m.chip}${away ? ' away-leave' : ''}${editable ? ' editable' : ''}"${editable ? ` data-shift="${s.id}"` : ''} data-sname="${esc((item.name || '').toLowerCase())}" data-h="0" data-pay="0" title="${esc(item.name)} — ${esc(m.label)} · ${dur}${away ? ` (home: ${esc(shortLoc(s.location_name))})` : ''}">
        <div class="shift-jobs shift-staffname">${esc(item.name)}</div>
        <div class="leave-dur">${m.icon} ${esc(m.label)} · ${dur}</div>${away ? `<span class="leave-awayloc">home: ${esc(shortLoc(s.location_name))}</span>` : ''}
      </div>`;
  };
  const leaveItems = [];
  for (const st of data.staff) {
    for (const s of st.shifts) {
      if (!isLeaveShift(s)) continue;
      if (dayMode && s.shift_date !== S.schedDay) continue;
      leaveItems.push({ s, name: st.name });
    }
  }
  const leaveRow = leaveItems.length ? (() => {
    const n = leaveItems.length;
    const dayCell = (d) => {
      const ds = leaveItems.filter(it => it.s.shift_date === d).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
      const head = ds.length ? `<div class="role-cell-count" title="${ds.length} off this day">${ds.length} off</div>` : '';
      return `<td class="sched-cell role-day-cell">${head}${ds.map(leaveRoleCard).join('')}</td>`;
    };
    return `<tr data-rrow="1" class="role-row-timeoff">
        <td class="sched-name sched-role-name"><div class="sched-name-row"><strong>🏖 Time Off</strong> <span class="badge gold timeoff-count">${n} off</span></div><div class="sched-role-sub">PTO · Sick · Unpaid</div></td>
        ${viewDays.map(dayCell).join('')}
      </tr>`;
  })() : '';

  $('locBody').innerHTML = `
    <div class="sched-sticky-top">
    <div class="row-between sched-head">
      <div class="week-nav">
        ${schedPeriodSelect(period)}
        <button class="btn sm ghost" id="wkPrev">‹ ${dayMode ? 'Prev day' : 'Prev'}</button>
        <button class="btn sm ghost" id="wkToday">${dayMode ? 'Today' : 'This week'}</button>
        <button class="btn sm ghost" id="wkNext">${dayMode ? 'Next day' : 'Next'} ›</button>
        ${(!dayMode && canEdit) ? '<button class="btn sm ghost" id="wkCopy" title="Fill this week from an earlier week">⧉ Copy a week</button>' : ''}
      </div>
      <div class="week-label">${dayMode ? dayLabel() : weekLabel}</div>
      ${canEdit ? '' : '<span class="badge gray">View only</span>'}
    </div>
    ${(!dayMode && canEdit) ? `<label class="chk sched-autoroll" title="Each week, automatically copy this location's current week into the next week if it's still empty. Never overwrites shifts you've already set; leave is not carried over.">
      <input type="checkbox" id="schAutoRoll" ${data.location.auto_roll_schedule ? 'checked' : ''}/>
      ⟳ Auto-copy this schedule to next week, every week
    </label>` : ''}
    <div class="sched-filters">
      <label class="sched-filter-role" title="Group the grid by staff member (one row per person) or by role (one row per role, listing who covers it each day)">View <select id="fBy"><option value="staff" ${!byRole ? 'selected' : ''}>By staff</option><option value="role" ${byRole ? 'selected' : ''}>By role</option></select></label>
      ${!byRole ? `<label class="chk" title="Hide staff with no scheduled hours in this view."><input type="checkbox" id="fScheduled" ${F.scheduledOnly ? 'checked' : ''}/> Scheduled only</label>
      <label class="chk" title="Show only shifts at this location; hide shifts staff work at other locations."><input type="checkbox" id="fThisLoc" ${F.thisLocOnly ? 'checked' : ''}/> This location only</label>` : ''}
      <label class="chk" title="Show total hours and pay under each ${byRole ? 'role' : 'name'}."><input type="checkbox" id="fShowPay" ${F.showPay ? 'checked' : ''}/> Show hours &amp; pay</label>
      ${!byRole ? `<label class="chk" title="Show only staff scheduled as time off (PTO, Paid Sick Leave or Unpaid Time Off), and list pending time-off requests awaiting approval."><input type="checkbox" id="fTimeOff" ${F.timeOff ? 'checked' : ''}/> Time off &amp; requests</label>
      <label class="sched-filter-role">Position <select id="fRole"><option value="">All positions</option>${positionsPresent.map(r => `<option value="${esc(r)}" ${F.role === r ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select></label>` : ''}
      <label class="sched-filter-role" title="${byRole ? 'Show only the shifts worked by one staff member, across every role' : 'Jump to a staff member by name'}">🔎 <input type="search" id="fName" placeholder="Search name…" value="${esc(F.name || '')}" autocomplete="off" style="width:9.5rem" /></label>
      ${((!byRole && anyFilter) || (byRole && F.name)) ? `<button class="btn sm ghost" id="fClear" title="Clear ${byRole ? 'the name search' : 'all filters'}">Clear</button>` : ''}
      ${byRole
        ? `<span class="sched-filter-total" title="Roles with at least one shift this ${dayMode ? 'day' : 'week'}, out of all role rows shown, and their combined scheduled hours">Showing <strong id="schRolesShown">${rolesStaffed}</strong> of ${orderedRoles.length} roles staffed · <strong id="schRoleHrs">${roleTotH.toFixed(2)} hrs</strong></span>`
        : `<span class="sched-filter-total" title="Totals for the staff shown — hours and pay include paid leave (Paid Sick Leave + PTO); Unpaid Time Off is not counted">Showing <strong id="schShownCount">${shownStaff.length}</strong> of ${data.staff.length} · <strong>${totH.toFixed(2)} hrs</strong>${totLeave > 0 ? ` <span class="sched-leave-inc">(${totLeave.toFixed(2)} paid leave)</span>` : ''} · <strong>$${totPay.toFixed(2)}</strong></span>`}
    </div>
    ${canEdit ? (data.unpublished_count > 0 ? `<div class="sched-publish-bar">
      <span>📝 <strong>${data.unpublished_count}</strong> unpublished ${data.unpublished_count === 1 ? 'shift' : 'shifts'} this week — staff can't see ${data.unpublished_count === 1 ? 'it' : 'them'} until you publish.</span>
      <button class="btn sm" id="wkPublish">📣 Publish schedule</button>
    </div>` : (data.published_count > 0 ? `<div class="sched-publish-bar published">
      <span>✅ Published — staff can see this week's schedule.</span>
      <button class="btn sm ghost" id="wkUnpublish" title="Pull this week back to drafts so staff stop seeing it">Unpublish</button>
    </div>` : '')) : ''}
    </div>
    ${timeOffPanel}
    <div class="table-wrap sched-wrap"><table class="sched-table${byRole ? ' by-role' : ''}"><thead><tr>
      <th class="sched-name">${byRole ? 'Roles' : 'Staff'}</th>
      ${viewDays.map((d) => `<th class="${d === (data.today || todayIso()) ? 'is-today' : ''}">${WD[(new Date(d + 'T00:00:00').getDay() + 6) % 7]}<div class="sched-date">${fmtDay(d)}</div></th>`).join('')}
    </tr></thead><tbody>
      ${byRole
        ? (leaveRow + roleRows)
        : (shownStaff.length ? staffRows : `<tr><td colspan="${colspan}" class="empty">${data.staff.length ? 'No staff match the current filters. <button class="btn sm ghost" id="fClear2">Clear filters</button>' : 'No staff assigned to this location. Add or assign staff in the Staff section first.'}</td></tr>`)}
    </tbody></table></div>
    <p class="sub" style="color:var(--muted);margin-top:.6rem;font-size:.8rem">Complexity: <span class="badge ok">low</span> <span class="badge blue">medium</span> <span class="badge low">high</span>. Limits: <strong>${DAILY_MAX}h/day</strong>, <strong>${WEEKLY_MAX}h/week</strong> — over-limit shifts are flagged ⚠ (approve an exception when editing). Click a shift to edit; use + to add.</p>`;

  wireSchedPeriodSelect();
  if (dayMode) {
    $('wkPrev').onclick = () => { S.schedDay = addDaysIso(S.schedDay, -1); renderLocSchedule(); };
    $('wkNext').onclick = () => { S.schedDay = addDaysIso(S.schedDay, 1); renderLocSchedule(); };
    $('wkToday').onclick = () => { S.schedDay = null; renderLocSchedule(); };
  } else {
    $('wkPrev').onclick = () => { S.schedWeek = addDaysIso(data.week_start, -7); renderLocSchedule(); };
    $('wkNext').onclick = () => { S.schedWeek = addDaysIso(data.week_start, 7); renderLocSchedule(); };
    $('wkToday').onclick = () => { S.schedWeek = null; renderLocSchedule(); };
  }
  const saveF = () => { try { localStorage.setItem('phn_sched_filters', JSON.stringify(F)); } catch { /* ignore */ } renderLocSchedule(); };
  if ($('fBy')) $('fBy').onchange = (e) => { F.by = e.target.value; saveF(); };
  if ($('fScheduled')) $('fScheduled').onchange = (e) => { F.scheduledOnly = e.target.checked; saveF(); };
  if ($('fThisLoc')) $('fThisLoc').onchange = (e) => { F.thisLocOnly = e.target.checked; saveF(); };
  $('fShowPay').onchange = (e) => { F.showPay = e.target.checked; saveF(); };
  if ($('fTimeOff')) $('fTimeOff').onchange = (e) => { F.timeOff = e.target.checked; saveF(); };
  if ($('fRole')) $('fRole').onchange = (e) => { F.role = e.target.value; saveF(); };
  const clearF = () => { F.scheduledOnly = false; F.thisLocOnly = false; F.role = ''; F.timeOff = false; F.name = ''; saveF(); };
  if ($('fClear')) $('fClear').onclick = clearF;
  if ($('fClear2')) $('fClear2').onclick = clearF;
  // Name search: a live locator that hides non-matching staff rows (and now-empty
  // group headers) without a re-fetch, so the manager can type and jump straight to
  // a person. Persisted in the filters, but applied in the DOM to keep focus & speed.
  const saveName = () => { try { localStorage.setItem('phn_sched_filters', JSON.stringify(F)); } catch { /* ignore */ } };
  const applyNameFilter = () => {
    const q = (($('fName') && $('fName').value) || '').trim().toLowerCase();
    F.name = q; saveName();
    const body = $('locBody'); if (!body) return;
    let shown = 0, curHeader = null, curHeaderShown = 0;
    const flushHeader = () => { if (curHeader) { curHeader.style.display = curHeaderShown ? '' : 'none'; const c = curHeader.querySelector('.srg-count'); if (c) c.textContent = `${curHeaderShown} ${curHeaderShown === 1 ? 'person' : 'people'}`; } };
    body.querySelectorAll('.sched-table tbody tr').forEach(tr => {
      if (tr.classList.contains('sched-role-group')) { flushHeader(); curHeader = tr; curHeaderShown = 0; return; }
      if (!tr.hasAttribute('data-srow')) return;   // the empty-state row, etc.
      const match = !q || (tr.getAttribute('data-sname') || '').includes(q);
      tr.style.display = match ? '' : 'none';
      if (match) { shown++; curHeaderShown++; }
    });
    flushHeader();
    const cnt = $('schShownCount'); if (cnt) cnt.textContent = shown;
    let note = $('schNameEmpty');
    if (q && shown === 0) {
      if (!note) {
        const tb = body.querySelector('.sched-table tbody');
        if (tb) { const tr = document.createElement('tr'); tr.id = 'schNameEmpty'; tr.innerHTML = `<td colspan="${colspan}" class="empty">No staff match “${esc(q)}”.</td>`; tb.appendChild(tr); }
      } else note.querySelector('td').innerHTML = `No staff match “${esc(q)}”.`;
    } else if (note) note.remove();
  };
  // Name search in the By-role view: the same live locator, but here it filters the
  // individual shift CARDS by who works them (each card carries data-sname/-h/-pay).
  // Non-matching cards hide; a role row with no match hides entirely; per-cell counts,
  // the role's shift badge + weekly-hours line and the "roles staffed" total all
  // recompute live from the visible cards, so the numbers stay honest while filtering.
  const applyRoleNameFilter = () => {
    const q = (($('fName') && $('fName').value) || '').trim().toLowerCase();
    F.name = q; saveName();
    const body = $('locBody'); if (!body) return;
    let rolesShown = 0, totalH = 0, timeoffShown = 0;
    body.querySelectorAll('.sched-table tbody tr[data-rrow]').forEach(tr => {
      const isTimeoff = tr.classList.contains('role-row-timeoff');
      let rowVisible = 0, rowH = 0, rowPay = 0;
      tr.querySelectorAll('.role-day-cell').forEach(cell => {
        let cellVisible = 0, cellH = 0;
        cell.querySelectorAll('.role-card').forEach(card => {
          const match = !q || (card.getAttribute('data-sname') || '').includes(q);
          card.style.display = match ? '' : 'none';
          if (match) { cellVisible++; cellH += Number(card.getAttribute('data-h')) || 0; rowPay += Number(card.getAttribute('data-pay')) || 0; }
        });
        rowVisible += cellVisible; rowH += cellH;
        const head = cell.querySelector('.role-cell-count');
        if (head) { head.style.display = cellVisible ? '' : 'none'; if (cellVisible) head.textContent = isTimeoff ? `${cellVisible} off` : `${cellVisible} · ${fmtH(cellH)}h`; }
      });
      const hideRow = !!q && rowVisible === 0;
      tr.style.display = hideRow ? 'none' : '';
      // The Time Off row isn't a job-role: it never counts toward "roles staffed" or the hour
      // total, and keeps its own "N off" badge instead of the "N shifts / hrs" rewrite.
      if (isTimeoff) {
        timeoffShown = rowVisible;
        tr.classList.toggle('role-row-empty', rowVisible === 0);
        const tb = tr.querySelector('.timeoff-count');
        if (tb) tb.textContent = `${rowVisible} off`;
        return;
      }
      if (!hideRow) { if (rowVisible) { rolesShown++; totalH += rowH; } }
      tr.classList.toggle('role-row-empty', rowVisible === 0);
      const badge = tr.querySelector('.role-shift-count');
      if (badge) { badge.textContent = `${rowVisible} ${rowVisible === 1 ? 'shift' : 'shifts'}`; badge.classList.toggle('gray', rowVisible === 0); badge.classList.toggle('blue', rowVisible > 0); }
      const tot = tr.querySelector('.sched-name-total');
      if (tot) { tot.classList.toggle('role-empty', rowVisible === 0); tot.innerHTML = rowVisible ? `${rowH.toFixed(2)} hrs${F.showPay ? ` / $${rowPay.toFixed(2)}` : ''}` : 'nobody scheduled'; }
    });
    const rs = $('schRolesShown'); if (rs) rs.textContent = rolesShown;
    const rh = $('schRoleHrs'); if (rh) rh.textContent = `${totalH.toFixed(2)} hrs`;
    let note = $('schNameEmpty');
    if (q && rolesShown === 0 && timeoffShown === 0) {
      if (!note) { const tb = body.querySelector('.sched-table tbody'); if (tb) { const trn = document.createElement('tr'); trn.id = 'schNameEmpty'; trn.innerHTML = `<td colspan="${colspan}" class="empty">No one named “${esc(q)}” is scheduled this ${dayMode ? 'day' : 'week'}.</td>`; tb.appendChild(trn); } }
      else note.querySelector('td').innerHTML = `No one named “${esc(q)}” is scheduled this ${dayMode ? 'day' : 'week'}.`;
    } else if (note) note.remove();
  };
  if ($('fName')) { const nameFn = byRole ? applyRoleNameFilter : applyNameFilter; $('fName').oninput = nameFn; nameFn(); }
  // Inline approve/reject on the Time-off panel; re-render the schedule afterwards so
  // the request list and the newly written leave shifts both refresh.
  $('locBody').querySelectorAll('[data-approve]').forEach(b => b.onclick = () => decideRequest(b.dataset.approve, 'approve', renderLocSchedule));
  $('locBody').querySelectorAll('[data-reject]').forEach(b => b.onclick = () => decideRequest(b.dataset.reject, 'reject', renderLocSchedule));
  if (!dayMode && canEdit && $('wkCopy')) $('wkCopy').onclick = () => copyWeekModal(data.week_start, data.location);
  // Publish this week — flip every draft shift to live so staff finally see it. Confirms first,
  // then re-renders (the drafts lose their dashed styling and the banner clears).
  if (canEdit && $('wkPublish')) $('wkPublish').onclick = async () => {
    const n = data.unpublished_count || 0;
    if (!confirm(`Publish this week's schedule?\n\n${n} unpublished shift${n === 1 ? '' : 's'} will become visible in staff's My Schedule, and each affected staffer gets an in-app notice.`)) return;
    try {
      const r = await api('/schedule/publish', { method: 'POST', body: JSON.stringify({ location_id: data.location.id, week: data.week_start }) });
      toast(r.published ? `Published — ${r.published} shift${r.published === 1 ? '' : 's'} posted to ${r.staff} staff member${r.staff === 1 ? '' : 's'}.` : 'Nothing to publish — already up to date.');
      renderLocSchedule();
    } catch (e) { toast(e.message, true); }
  };
  // Unpublish — pull this week back to drafts so staff stop seeing it (to rework a posted week).
  if (canEdit && $('wkUnpublish')) $('wkUnpublish').onclick = async () => {
    if (!confirm(`Unpublish this week's schedule?\n\nIts shifts become drafts again and disappear from staff's My Schedule until you publish again. Staff aren't notified.`)) return;
    try {
      const r = await api('/schedule/unpublish', { method: 'POST', body: JSON.stringify({ location_id: data.location.id, week: data.week_start }) });
      toast(`Pulled back — ${r.unpublished} shift${r.unpublished === 1 ? '' : 's'} returned to draft.`);
      renderLocSchedule();
    } catch (e) { toast(e.message, true); }
  };
  if (!dayMode && canEdit && $('schAutoRoll')) $('schAutoRoll').onchange = async (e) => {
    const enabled = e.target.checked;
    try {
      await api('/schedule/auto-roll', { method: 'PUT', body: JSON.stringify({ location_id: data.location.id, enabled }) });
      data.location.auto_roll_schedule = enabled;
      toast(enabled ? 'Weekly auto-copy on — next week fills from this one automatically.' : 'Weekly auto-copy off.');
    } catch (err) { e.target.checked = !enabled; toast(err.message, true); }
  };
  if (canEdit) {
    $('locBody').querySelectorAll('[data-add]').forEach(b => b.onclick = () => {
      const st = data.staff.find(x => x.id == b.dataset.add);
      shiftModal(st, b.dataset.day, null, jobs, data.location);
    });
    // By-role view: the + in a role cell schedules someone FOR that role — the modal picks
    // the staff member from a dropdown and pre-checks the role's job(s) (still editable).
    $('locBody').querySelectorAll('[data-roleadd]').forEach(b => b.onclick = () => {
      const label = b.dataset.roleadd;
      shiftModal(null, b.dataset.day, null, jobs, data.location, {
        roleMode: true, roleLabel: label, staffList: data.staff,
        preselectJobNames: String(label).split(',').map(s => s.trim()).filter(Boolean),
      });
    });
    $('locBody').querySelectorAll('[data-shift]').forEach(c => c.onclick = () => {
      let shift, st;
      for (const s of data.staff) { const f = s.shifts.find(x => x.id == c.dataset.shift); if (f) { shift = f; st = s; break; } }
      // Editing an existing shift: allow reassigning it to a different staffer (staff dropdown),
      // but only for a WORK shift (leave belongs to a specific person).
      if (shift) shiftModal(st, shift.shift_date, shift, jobs, data.location, (shift.kind || 'work') === 'work' ? { reassign: true, staffList: data.staff } : {});
    });
    $('locBody').querySelectorAll('[data-copyday]').forEach(b => b.onclick = (e) => {
      e.stopPropagation();
      const st = data.staff.find(x => x.id == b.dataset.copyday);
      if (st) copyDayModal(st, data.location, days, dayMode ? S.schedDay : null);
    });
    // Click an availability band → open the shift modal for that person/day, prefilled with
    // the offered window, so the manager can schedule the extra hours in one step.
    $('locBody').querySelectorAll('[data-avail]').forEach(c => c.onclick = () => {
      const st = data.staff.find(x => x.id == c.dataset.availstaff);
      if (st) shiftModal(st, c.dataset.availday, null, jobs, data.location, { defaultStart: c.dataset.availstart, defaultEnd: c.dataset.availend });
    });
  }
  // Freeze the schedule controls (week nav + filters) and the day-header row so the manager
  // can scroll the staff list and still see the week, the filters, and which column is which
  // day. The app's own .topbar stays pinned at the very top, so these stick just beneath it;
  // offsets are measured because the filter bar wraps at narrow widths (and on resize).
  fitSchedSticky();
}

// Pin the schedule's controls + day-header row while the staff list scrolls (see
// renderLocSchedule). Measures the app topbar + the sticky controls so the sticky offsets
// land exactly beneath them; set as CSS vars the stylesheet consumes.
// The tab bar is sticky right under the topbar, so expose the topbar height as a CSS
// var for `.tabs { top: var(--topbar-h) }`.
function syncTopbarHeight() {
  const bar = document.querySelector('.topbar');
  if (bar && bar.offsetHeight) document.documentElement.style.setProperty('--topbar-h', Math.round(bar.getBoundingClientRect().height) + 'px');
}
function fitSchedSticky() {
  const host = document.getElementById('locBody'); if (!host) return;
  const top = host.querySelector('.sched-sticky-top'); if (!top) return;
  const bar = document.querySelector('.topbar');
  const tbH = bar ? Math.round(bar.getBoundingClientRect().height) : 0;
  // The tab bar is now sticky too, so the schedule's own sticky rows sit below BOTH.
  const tabsEl = document.querySelector('.tabs:not(.hidden)');
  const tabsH = tabsEl ? Math.round(tabsEl.getBoundingClientRect().height) : 0;
  const stH = Math.round(top.getBoundingClientRect().height);
  const root = document.documentElement;
  root.style.setProperty('--sched-chrome-top', (tbH + tabsH) + 'px');
  root.style.setProperty('--sched-head-top', (tbH + tabsH + stH) + 'px');
}
window.addEventListener('resize', () => { try { syncTopbarHeight(); } catch { /* */ } try { fitSchedSticky(); } catch { /* not on schedule */ } });

// Month view — a calendar of the location's schedule: each day shows how many staff
// are scheduled and the total hours (a light per-day roll-up from /schedule/month).
// Click a day to open it in Day view. Weeks run Saturday → Friday to match the grid.
async function renderLocScheduleMonth() {
  let data;
  try { data = await api('/schedule/month?location_id=' + S.locDetailId + (S.schedMonth ? '&month=' + S.schedMonth : '')); }
  catch (e) { $('locBody').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  S.schedMonth = data.month;
  const dates = [];
  for (let d = data.grid_start; d <= data.grid_end && dates.length < 42; d = addDaysIso(d, 1)) dates.push(d);
  const inMonth = (d) => d.slice(0, 7) === data.month;
  const WKD = ['Sat', 'Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
  const monthLabel = new Date(data.month + '-01T00:00:00').toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  let monthHours = 0, monthLeave = 0;
  for (const d of dates) { if (!inMonth(d)) continue; const r = data.days[d]; if (r) { monthHours += r.hours + r.leave_hours; monthLeave += r.leave_hours; } }
  const cellHtml = (d) => {
    const r = data.days[d];
    const cls = `mcal-cell${inMonth(d) ? '' : ' out'}${d === data.today ? ' is-today' : ''}`;
    const paid = r ? r.hours + r.leave_hours : 0;                 // worked + paid leave
    const people = r ? (r.scheduled != null ? r.scheduled : r.staff) : 0;
    const body = (r && (people || paid))
      ? `<div class="mcal-body"><span class="mcal-staff">${people} staff</span><span class="mcal-hrs">${paid.toFixed(1)}h</span>${r.leave ? `<span class="mcal-leave">${r.leave} leave</span>` : ''}</div>`
      : '';
    const tip = r ? `${fmtDay(d)} · ${r.hours.toFixed(1)}h worked${r.leave_hours ? ` + ${r.leave_hours.toFixed(1)}h leave` : ''}` : `Open ${fmtDay(d)}`;
    return `<div class="${cls}" data-mday="${d}" role="button" tabindex="0" title="${esc(tip)}"><span class="mcal-date">${Number(d.slice(8, 10))}</span>${body}</div>`;
  };
  $('locBody').innerHTML = `
    <div class="row-between sched-head">
      <div class="week-nav">
        ${schedPeriodSelect('month')}
        <button class="btn sm ghost" id="wkPrev">‹ Prev</button>
        <button class="btn sm ghost" id="wkToday">This month</button>
        <button class="btn sm ghost" id="wkNext">Next ›</button>
      </div>
      <div class="week-label"><strong>${esc(monthLabel)}</strong></div>
    </div>
    <div class="sched-filters">
      <span class="sched-filter-total"><strong>${esc(shortLoc(data.location.name))}</strong> · <strong>${monthHours.toFixed(1)} hrs</strong> scheduled${monthLeave ? ` <span class="sched-leave-inc">(incl. ${monthLeave.toFixed(1)}h leave)</span>` : ''}</span>
    </div>
    <div class="mcal">
      <div class="mcal-head">${WKD.map(w => `<div>${w}</div>`).join('')}</div>
      <div class="mcal-grid">${dates.map(cellHtml).join('')}</div>
    </div>
    <p class="sub" style="color:var(--muted);margin-top:.6rem;font-size:.8rem">Each day shows how many staff are scheduled and the total hours. Click a day to open it in Day view.</p>`;

  wireSchedPeriodSelect();
  $('wkPrev').onclick = () => { S.schedMonth = addMonthIso(data.month, -1); renderLocSchedule(); };
  $('wkNext').onclick = () => { S.schedMonth = addMonthIso(data.month, 1); renderLocSchedule(); };
  $('wkToday').onclick = () => { S.schedMonth = null; renderLocSchedule(); };
  $('locBody').querySelectorAll('[data-mday]').forEach(c => {
    const go = () => { setSchedPeriod('day'); S.schedDay = c.dataset.mday; renderLocSchedule(); };
    c.onclick = go;
    c.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } };
  });
}

// Copy an earlier week's work shifts (jobs + breaks) into the week on screen, in
// one confirm — so a steady weekly roster doesn't have to be re-entered by hand.
function copyWeekModal(toWeek, location) {
  const host = $('modalHost');
  const opts = Array.from({ length: 8 }, (_, i) => {
    const fw = addDaysIso(toWeek, -7 * (i + 1));
    return `<option value="${fw}">Week of ${esc(fmtDay(fw))} – ${esc(fmtDay(addDaysIso(fw, 6)))}</option>`;
  }).join('');
  const toLabel = `${fmtDay(toWeek)} – ${fmtDay(addDaysIso(toWeek, 6))}`;
  host.innerHTML = `<div class="modal-bg"><div class="modal"><h3>Copy a week's schedule</h3>
    <div class="err" id="mErr"></div>
    <p class="sub" style="color:var(--muted);margin:.1rem 0 .7rem">Fill <strong>${esc(shortLoc(location.name))}</strong>'s week of
      <strong>${esc(toLabel)}</strong> from an earlier week. Copies <strong>work shifts</strong> with their jobs and breaks;
      leave (sick / vacation) is not carried over. You can edit any shift afterward.</p>
    <label>Copy from<select id="cwFrom">${opts}</select></label>
    <p class="sub" style="color:var(--muted);margin:.7rem 0 0;font-size:.85rem">Only <strong>empty</strong> days are filled — anyone already scheduled this week (draft or published) is left exactly as is, so this can never wipe shifts you've already set up.</p>
    <div class="actions"><button class="btn ghost" id="mCancel">Cancel</button><button class="btn" id="mOk">Copy week</button></div>
  </div></div>`;
  const close = () => host.innerHTML = '';
  $('mCancel').onclick = close;
  $('mOk').onclick = async () => {
    const fromWeek = $('cwFrom').value;
    $('mOk').disabled = true;
    try {
      const res = await fetch('/api/schedule/week/copy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + S.token },
        body: JSON.stringify({ location_id: location.id, to_week: toWeek, from_week: fromWeek }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || res.statusText);
      close();
      const bits = [];
      if (data.skipped_existing) bits.push(`left ${data.skipped_existing} already-scheduled`);
      if (data.skipped_conflict) bits.push(`skipped ${data.skipped_conflict} double-booked elsewhere`);
      toast(`Added ${data.copied} shift${data.copied === 1 ? '' : 's'}${bits.length ? ` · ${bits.join(' · ')}` : ''}.`);
      renderLocSchedule();
    } catch (e) { $('mErr').textContent = e.message; $('mOk').disabled = false; }
  };
}

// Copy ONE staffer's day to other days of the same week — for someone who works
// the same hours several days a week, set up one day and copy it to the rest.
// Copies work shifts (with jobs + breaks); leave is not carried over.
function copyDayModal(staff, location, days, preferDay) {
  const host = $('modalHost');
  const wdOf = (d) => WD[(new Date(d + 'T00:00:00').getDay() + 6) % 7];
  // This staffer's WORK shifts at THIS location, by day of the week in view.
  const workByDay = {};
  for (const s of (staff.shifts || [])) {
    if (String(s.location_id) !== String(location.id) || isLeaveShift(s)) continue;
    (workByDay[s.shift_date] = workByDay[s.shift_date] || []).push(s);
  }
  const sourceDays = days.filter(d => workByDay[d] && workByDay[d].length);
  const summary = (d) => (workByDay[d] || []).map(s => `${to12h(s.start_time)}–${to12h(s.end_time)}`).join(', ');

  if (!sourceDays.length) {
    host.innerHTML = `<div class="modal-bg"><div class="modal"><h3>Copy a day — ${esc(staff.name)}</h3>
      <p class="sub" style="color:var(--muted);margin:.3rem 0 .9rem">Set up one day's shift for <strong>${esc(staff.name)}</strong> first (use the <strong>+</strong> on a day), then reopen this to copy it to the other days they work.</p>
      <div class="actions"><button class="btn" id="mCancel">OK</button></div></div></div>`;
    $('mCancel').onclick = () => host.innerHTML = '';
    host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) host.innerHTML = ''; };
    return;
  }
  const defSource = (preferDay && workByDay[preferDay]) ? preferDay : sourceDays[0];
  const srcOpts = sourceDays.map(d => `<option value="${d}" ${d === defSource ? 'selected' : ''}>${wdOf(d)} ${esc(fmtDay(d))} · ${esc(summary(d))}</option>`).join('');

  host.innerHTML = `<div class="modal-bg"><div class="modal"><h3>Copy a day — ${esc(staff.name)}</h3>
    <div class="err" id="mErr"></div>
    <p class="sub" style="color:var(--muted);margin:.1rem 0 .7rem">Copies <strong>${esc(shortLoc(location.name))}</strong> work shifts (with their jobs and breaks) from one day to the days you tick. Leave (sick / vacation) is not copied. You can edit any day afterward.</p>
    <label>Copy from<select id="cdFrom">${srcOpts}</select></label>
    <div class="job-pick-label" style="margin-top:.8rem">Copy to <span style="color:var(--muted);font-weight:400">(<a href="#" id="cdAll">all empty days</a> · <a href="#" id="cdNone">none</a>)</span></div>
    <div id="cdTargets" class="brk-list"></div>
    <p class="sub" style="color:var(--muted);margin:.7rem 0 0;font-size:.85rem">Only <strong>empty</strong> days are filled — any day already set up (draft or published) is left untouched, so this can't overwrite shifts you've built.</p>
    <div class="actions"><button class="btn ghost" id="mCancel">Cancel</button><button class="btn" id="mOk">Copy day</button></div>
  </div></div>`;
  const close = () => host.innerHTML = '';
  $('mCancel').onclick = close;
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };

  const renderTargets = () => {
    const src = $('cdFrom').value;
    const picked = new Set([...$('cdTargets').querySelectorAll('input:checked')].map(i => i.value));
    $('cdTargets').innerHTML = days.filter(d => d !== src).map(d => {
      const n = (workByDay[d] || []).length;
      const note = n ? `<span style="color:var(--warn)">${n} shift${n === 1 ? '' : 's'} already</span>` : `<span style="color:var(--muted)">empty</span>`;
      return `<label class="chk" style="display:flex;gap:.5rem;align-items:center;padding:.2rem 0"><input type="checkbox" value="${d}" ${picked.has(d) ? 'checked' : ''}/> <strong>${wdOf(d)}</strong> ${esc(fmtDay(d))} — ${note}</label>`;
    }).join('');
  };
  renderTargets();
  $('cdFrom').onchange = renderTargets;
  $('cdAll').onclick = (e) => { e.preventDefault(); const src = $('cdFrom').value; $('cdTargets').querySelectorAll('input').forEach(i => { i.checked = !(workByDay[i.value] && workByDay[i.value].length) && i.value !== src; }); };
  $('cdNone').onclick = (e) => { e.preventDefault(); $('cdTargets').querySelectorAll('input').forEach(i => i.checked = false); };

  $('mOk').onclick = async () => {
    const from_date = $('cdFrom').value;
    const to_dates = [...$('cdTargets').querySelectorAll('input:checked')].map(i => i.value);
    if (!to_dates.length) { $('mErr').textContent = 'Tick at least one day to copy to.'; return; }
    $('mOk').disabled = true;
    try {
      const res = await fetch('/api/schedule/day/copy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + S.token },
        body: JSON.stringify({ location_id: location.id, user_id: staff.id, from_date, to_dates }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || res.statusText);
      close();
      const bits = [];
      if (data.skipped_existing) bits.push(`left ${data.skipped_existing} already-scheduled`);
      if (data.skipped_conflict) bits.push(`skipped ${data.skipped_conflict} double-booked elsewhere`);
      toast(`Added shifts to ${data.copied} day${data.copied === 1 ? '' : 's'}${bits.length ? ` · ${bits.join(' · ')}` : ''}.`);
      renderLocSchedule();
    } catch (e) { $('mErr').textContent = e.message; $('mOk').disabled = false; }
  };
}

function shiftModal(staff, dayIso, shift, jobs, location, opts = {}) {
  const isNew = !shift;
  // Role mode (By-role view "+"): no staff chosen yet — the modal shows a staff dropdown
  // and the title is the ROLE, not a name. The role's job(s) are pre-checked.
  const roleMode = !!opts.roleMode;
  // Reassign mode: editing an existing shift whose assigned staffer became unavailable —
  // show a staff dropdown (pre-selected to the current person) to pick a replacement.
  const reassign = !!opts.reassign && !roleMode;
  const showStaffPicker = roleMode || reassign;
  const staffList = (opts.staffList || []).slice().sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  // Approved time off (Paid Sick Leave / PTO / Unpaid Time Off) on THIS day makes a person
  // unavailable — counting leave booked at any store they work at. The dropdown still lists
  // everyone (the manager decides), but unavailable people are marked, and picking one shows
  // a warning. Returns "🤒 Paid Sick Leave" etc. for the day, or '' when they're free.
  const leaveNoteFor = (s) => {
    const lv = ((s && s.shifts) || []).find(x => x.shift_date === dayIso && isLeaveShift(x));
    if (!lv) return '';
    const m = LEAVE_META[lv.kind] || { label: lv.kind, icon: '⚠' };
    return `${m.icon} ${m.label}`;
  };
  // Availability the person OFFERED for this day (they told managers they can work extra).
  // Returns a "9:00a–3:00p" style window list, or '' when they offered nothing this day.
  const availWindowsFor = (s) => ((s && s.availability) || []).filter(a => a.avail_date === dayIso)
    .map(a => `${to12h(a.start_time)}–${to12h(a.end_time)}`);
  const setStaffWarn = () => {
    const el = $('s_staff_warn'); if (!el) return;
    const note = (cur && cur.id) ? leaveNoteFor(cur) : '';
    const avail = (cur && cur.id) ? availWindowsFor(cur) : [];
    if (note) { el.className = 'sched-unavail-warn'; el.innerHTML = `⚠ <b>${esc(cur.name)}</b> is on <b>${esc(note)}</b> this day — they're not available. Scheduling anyway overlaps their approved time off.`; el.hidden = false; }
    else if (avail.length) { el.className = 'sched-avail-note'; el.innerHTML = `🟢 <b>${esc(cur.name)}</b> submitted availability this day: <b>${esc(avail.join(', '))}</b>. Set the shift within that window.`; el.hidden = false; }
    else { el.hidden = true; el.innerHTML = ''; }
  };
  let cur = staff || { id: null, name: '', shifts: [], hourly_rate: 0 };
  const chosen = new Set((shift && shift.jobs ? shift.jobs : []).map(j => String(j.id)));
  if (roleMode && opts.preselectJobNames && opts.preselectJobNames.length) {
    const want = new Set(opts.preselectJobNames.map(n => String(n).toLowerCase().trim()));
    (jobs || []).forEach(j => { if (want.has(String(j.name).toLowerCase().trim())) chosen.add(String(j.id)); });
  }
  // Only role duties (standard) are assignable to a shift here — day-tasks (specific)
  // are assigned on the Day Tasks board, not when building the schedule. Any day-task
  // already on this shift stays listed so it can still be unchecked.
  const pickJobs = (jobs || []).filter(j => (j.kind || 'standard') === 'standard' || chosen.has(String(j.id)));
  const byDept = {}; pickJobs.forEach(j => { const d = j.department || NO_DEPT; (byDept[d] = byDept[d] || []).push(j); });
  const depts = Object.keys(byDept).sort((a, b) => (JOB_DEPTS.indexOf(a) === -1 ? 99 : JOB_DEPTS.indexOf(a)) - (JOB_DEPTS.indexOf(b) === -1 ? 99 : JOB_DEPTS.indexOf(b)) || a.localeCompare(b));
  const wd = WD[(new Date(dayIso + 'T00:00:00').getDay() + 6) % 7];
  const host = $('modalHost');
  host.innerHTML = `<div class="modal-bg"><div class="modal modal-wide"><h3>Schedule — ${roleMode ? esc(opts.roleLabel) : esc(cur.name)}</h3>
    <p class="sub" style="color:var(--muted);margin:.1rem 0 .6rem">${wd} ${fmtDay(dayIso)} · ${esc(shortLoc(location.name))}</p>
    <div class="err" id="mErr"></div>
    ${showStaffPicker ? `<div class="form-grid"><label style="grid-column:1/-1">Staff <span style="color:var(--muted);font-weight:400">(${roleMode ? 'pick who works this role' : 'reassign to a different person'})</span><select id="s_staff">
        ${roleMode ? '<option value="">— Pick a staff member —</option>' : ''}
        ${staffList.map(s => { const lv = leaveNoteFor(s); const av = lv ? [] : availWindowsFor(s); return `<option value="${s.id}"${reassign && String(s.id) === String(cur.id) ? ' selected' : ''}>${esc(s.name)}${s.job_title ? ` · ${esc(s.job_title)}` : (s.role ? ` · ${esc(roleLabel(s.role))}` : '')}${lv ? ` — ⚠ ${esc(lv)} · not available` : (av.length ? ` — 🟢 available ${esc(av.join(', '))}` : '')}</option>`; }).join('')}
      </select><div id="s_staff_warn" class="sched-unavail-warn" hidden></div></label></div>` : ''}
    <div class="form-grid"><label style="grid-column:1/-1">Type<select id="s_kind">
        <option value="work">Work Shift</option>
        <option value="sick">🤒 Paid Sick Leave</option>
        <option value="vacation">🏖️ PTO</option>
        <option value="leave">🚫 Unpaid Time Off</option>
      </select></label></div>
    <div class="form-grid" id="leaveDur" hidden>
      <label>Duration<select id="s_leave_mode">
        <option value="all_day">All day (8h)</option>
        <option value="hours">Number of hours</option>
        <option value="range">From – to</option>
      </select></label>
      <label id="leaveHoursWrap" hidden>Hours<input id="s_leave_hours" type="number" min="0.5" step="0.5" value="${esc(shift && shift.leave_hours != null ? shift.leave_hours : 8)}" /></label>
    </div>
    <div class="form-grid" id="timeRow">
      <label>Start${timeField('s_start', (shift && shift.start_time) || opts.defaultStart || '10:00')}</label>
      <label>End${timeField('s_end', (shift && shift.end_time) || opts.defaultEnd || '18:00')}</label>
    </div>
    <div class="form-grid"><label style="grid-column:1/-1">Notes<input id="s_notes" value="${esc(shift && shift.notes || '')}" placeholder="Optional" /></label></div>
    <div id="workOnly">
    <div class="brk-head"><span class="job-pick-label" style="margin:0">Breaks <span style="color:var(--muted);font-weight:400">(10 min each, paid)</span></span>
      <button type="button" class="btn sm ghost" id="addBrk">+ Add break</button></div>
    <div id="brkHint" class="brk-hint"></div>
    <div id="brkList" class="brk-list"></div>
    <div class="job-pick-label" style="display:flex;align-items:center;justify-content:space-between;gap:.6rem;flex-wrap:wrap">
      <span>Assign jobs <span style="color:var(--muted);font-weight:400">(pick one or more)</span></span>
      <span style="display:flex;align-items:center;gap:.4rem;font-weight:400;font-size:.85rem" title="Pick a colour for this shift on the schedule — overrides the automatic job colour">
        <span id="s_colorSwatch" style="width:15px;height:15px;border-radius:3px;display:inline-block;border:1px solid rgba(0,0,0,.25)"></span>
        <label style="margin:0;font-weight:600">Color</label>
        <select id="s_color">
          <option value="">Default (by job)</option>
          ${SCHED_COLORS.map(c => `<option value="${c.key}"${shift && shift.color === c.key ? ' selected' : ''}>${c.label}</option>`).join('')}
        </select>
      </span>
    </div>
    <div class="job-pick">
      ${depts.map(d => `<div class="job-pick-dept"><div class="jpd-head">${esc(d)}</div>
        ${byDept[d].map(j => `<label class="chk jpick"><input type="checkbox" data-job="${j.id}" ${chosen.has(String(j.id)) ? 'checked' : ''}/> ${esc(j.name)}</label>`).join('')}
      </div>`).join('')}
    </div>
    <div id="otWarn"></div>
    </div>
    <div class="actions">
      ${isNew ? '' : '<button class="btn ghost danger" id="mDelete" style="margin-right:auto">Delete shift</button>'}
      <button class="btn ghost" id="mCancel">Cancel</button><button class="btn" id="mOk">${isNew ? 'Add shift' : 'Save'}</button>
    </div>
  </div></div>`;
  const close = () => host.innerHTML = '';
  $('mCancel').onclick = close;
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
  if (!isNew) $('mDelete').onclick = () => {
    modal('Delete this entry?', [], async () => { await api('/schedule/shifts/' + shift.id, { method: 'DELETE' }); toast('Removed'); renderLocSchedule(); }, 'Delete');
  };

  // Toggle work-shift vs leave (sick / vacation / on-leave) and its duration mode.
  // Use style.display (not the hidden attribute) — .form-grid's display:grid would
  // otherwise override [hidden].
  const showEl = (id, on) => { const e = $(id); if (e) e.style.display = on ? '' : 'none'; };
  const applyType = () => {
    const leave = $('s_kind').value !== 'work';
    const mode = $('s_leave_mode').value;
    showEl('leaveDur', leave);
    showEl('workOnly', !leave);
    showEl('timeRow', !leave || mode === 'range');   // shown for work, or from–to leave
    showEl('leaveHoursWrap', leave && mode === 'hours');
    $('mOk').textContent = isNew ? (leave ? 'Add' : 'Add shift') : 'Save';
  };
  $('s_kind').value = (shift && shift.kind) || 'work';
  $('s_leave_mode').value = shift && isLeaveShift(shift) ? (shift.all_day ? 'all_day' : (shift.start_time ? 'range' : 'hours')) : 'all_day';
  $('s_kind').onchange = applyType; $('s_leave_mode').onchange = applyType;
  applyType();

  // Live colour swatch next to the Color dropdown: the chosen override, or — on Default —
  // the first assigned job's automatic colour (so the swatch always previews the real colour).
  const updateColorSwatch = () => {
    const sel = $('s_color'); if (!sel) return;
    let c = sel.value ? schedColorByKey(sel.value) : null;
    if (!c) { const jb = host.querySelector('[data-job]:checked'); const nm = jb ? jb.parentElement.textContent.trim() : ''; c = nm ? jobColor(nm) : { bg: 'hsl(0 0% 72%)', bd: 'hsl(0 0% 60%)' }; }
    const sw = $('s_colorSwatch'); if (sw) { sw.style.background = c.bg; sw.style.borderColor = c.bd; }
  };
  if ($('s_color')) $('s_color').onchange = updateColorSwatch;
  host.querySelectorAll('[data-job]').forEach(c => c.addEventListener('change', updateColorSwatch));
  updateColorSwatch();
  wireTimeFields(host);   // typeable Start/End time fields

  // Live overtime check — 8h/day and 40h/week, across every location the person works.
  // In role mode the staff member changes via the dropdown, so recompute per selection.
  const curId = shift ? shift.id : null;
  let otherDay = [], otherWeek = [];
  const refreshOthers = () => {
    otherDay = (cur.shifts || []).filter(s => s.shift_date === dayIso && s.id !== curId);
    otherWeek = (cur.shifts || []).filter(s => s.id !== curId);
  };
  refreshOthers();
  // Breaks: manager sets only the start; each break is a fixed 10 minutes.
  const collectBreaks = () => [...host.querySelectorAll('[data-brk]')]
    .map(r => ({ start_time: readTimeEntryEl(r.querySelector('.brk-start')), label: r.querySelector('.brk-label').value.trim() }))
    .filter(b => b.start_time);
  let over = false;
  const recompute = () => {
    const proposed = shiftHours(readTimeField('s_start') || '', readTimeField('s_end') || ''); // breaks don't reduce hours
    const day = sumHours(otherDay) + proposed, week = sumHours(otherWeek) + proposed;
    const msgs = [];
    if (day > DAILY_MAX) msgs.push(`This day totals <strong>${fmtH(day)}h</strong> — over the ${DAILY_MAX}h daily limit.`);
    if (week > WEEKLY_MAX) msgs.push(`This week totals <strong>${fmtH(week)}h</strong> — over the ${WEEKLY_MAX}h full-time limit.`);
    over = msgs.length > 0;
    $('otWarn').innerHTML = over
      ? `<div class="ot-banner">⚠ ${msgs.join('<br>')}<label class="chk ot-ack"><input type="checkbox" id="s_ot"> Approve overtime exception</label></div>`
      : '';
    // Breaks unlock at 3.5h; then max 2 per DAY (across the person's shifts that
    // day) unless the day totals more than 10h worked.
    const hrs = proposed;
    const otherDayBreaks = otherDay.reduce((n, s) => n + (s.breaks ? s.breaks.length : 0), 0);
    const dayHours = sumHours(otherDay) + hrs;
    const dayCap = dayHours > LONG_DAY_HOURS ? Infinity : DAY_BREAK_CAP;
    const count = host.querySelectorAll('[data-brk]').length;
    const totalDay = otherDayBreaks + count;
    const gateOk = hrs >= MIN_BREAK_HOURS || dayHours >= DAY_BREAK_HOURS;
    $('addBrk').disabled = !gateOk || totalDay >= dayCap;
    $('brkHint').textContent = !gateOk
      ? `A break unlocks once the shift is at least ${MIN_BREAK_HOURS}h — or the day totals ${DAY_BREAK_HOURS}h+ across shifts (e.g. two short shifts).`
      : dayCap === Infinity
        ? `${totalDay} break${totalDay === 1 ? '' : 's'} today (10 min each) — over 10h/day, no limit.`
        : `${totalDay}/${DAY_BREAK_CAP} breaks today${otherDayBreaks ? ` (${otherDayBreaks} on another shift)` : ''} — max ${DAY_BREAK_CAP}/day unless over 10h.`;
    // The 10-min break end shown next to each break start (validated at save).
    host.querySelectorAll('.brk-end-label').forEach(sp => { const st = readTimeEntryEl(sp.closest('[data-brk]').querySelector('.brk-start')); sp.textContent = st ? addMinutes(st, BREAK_MIN) : '—'; });
  };
  // Break rows — start time + optional label; end is start + 10 min (shown, not set).
  const addBreakRow = (b = {}) => {
    const row = document.createElement('div');
    row.className = 'brk-row'; row.dataset.brk = '1';
    row.innerHTML = `${timeField(null, b.start_time || '', 'brk-start')}<span class="brk-auto">→ <span class="brk-end-label">—</span> · 10 min</span><input class="brk-label" placeholder="Label (optional)" value="${esc(b.label || '')}"/><button type="button" class="brk-del" title="Remove break">✕</button>`;
    row.querySelector('.brk-del').onclick = () => { row.remove(); recompute(); };
    wireTimeFields(row);
    onTimeFieldChange(row.querySelector('.brk-start'), recompute);
    row.querySelectorAll('.brk-label').forEach(i => i.oninput = recompute);
    $('brkList').appendChild(row);
    recompute();
  };
  (shift && shift.breaks || []).forEach(addBreakRow);
  $('addBrk').onclick = () => addBreakRow();
  onTimeFieldChange('s_start', recompute); onTimeFieldChange('s_end', recompute);
  recompute();
  setStaffWarn();   // reassign mode may open pre-selected to someone already on leave that day

  // Role mode: picking a staff member rebinds the overtime check to that person's shifts.
  if (showStaffPicker && $('s_staff')) $('s_staff').onchange = (e) => {
    cur = staffList.find(s => String(s.id) === String(e.target.value)) || { id: null, name: '', shifts: [], hourly_rate: 0 };
    refreshOthers(); recompute(); setStaffWarn();
  };

  $('mOk').onclick = async () => {
    if (roleMode && !cur.id) { $('mErr').textContent = 'Pick a staff member to schedule for this role.'; return; }
    // Leave entry (sick / vacation / on-leave): all day, N hours, or a from–to span.
    const kind = $('s_kind').value;
    if (kind !== 'work') {
      const mode = $('s_leave_mode').value;
      const body = { user_id: cur.id, location_id: location.id, shift_date: dayIso, kind, notes: $('s_notes').value };
      if (mode === 'all_day') body.all_day = 1;
      else if (mode === 'hours') { const n = parseFloat($('s_leave_hours').value); if (!(n > 0)) { $('mErr').textContent = 'Enter the number of leave hours.'; return; } body.leave_hours = n; }
      else { body.start_time = readTimeField('s_start'); body.end_time = readTimeField('s_end'); if (body.start_time === null || body.end_time === null || !body.start_time || !body.end_time) { $('mErr').textContent = 'Enter a valid from and to time.'; return; } }
      try {
        if (isNew) await api('/schedule/shifts', { method: 'POST', body: JSON.stringify(body) });
        else await api('/schedule/shifts/' + shift.id, { method: 'PUT', body: JSON.stringify(body) });
        toast(isNew ? 'Leave added' : 'Leave saved'); close(); renderLocSchedule();
      } catch (e) { $('mErr').textContent = e.message; }
      return;
    }
    if (over && !($('s_ot') && $('s_ot').checked)) { $('mErr').textContent = 'Over the hour limit — tick “Approve overtime exception” to schedule anyway.'; return; }
    const job_ids = [...host.querySelectorAll('[data-job]:checked')].map(c => parseInt(c.dataset.job, 10));
    const s0 = readTimeField('s_start'), s1 = readTimeField('s_end');
    if (s0 === null || s1 === null) { $('mErr').textContent = 'Enter a valid start and end time.'; return; }
    const hrsSave = shiftHours(s0, s1);
    const otherDayBreaksSave = otherDay.reduce((n, s) => n + (s.breaks ? s.breaks.length : 0), 0);
    const dayCapSave = (sumHours(otherDay) + hrsSave) > LONG_DAY_HOURS ? Infinity : Math.max(0, DAY_BREAK_CAP - otherDayBreaksSave);
    let breaks = breaksAllowed(hrsSave, sumHours(otherDay) + hrsSave) ? collectBreaks().slice(0, dayCapSave) : [];
    // Each 10-min break must fit inside the shift.
    const toMin = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
    if (s0 && s1) {
      const st = toMin(s0), en = toMin(s1), crosses = en <= st;
      for (const b of breaks) {
        const bs = toMin(b.start_time);
        if (!crosses && (bs < st || bs + BREAK_MIN > en)) { $('mErr').textContent = `A break at ${b.start_time} must fit inside the shift (${s0}–${s1}).`; return; }
      }
    }
    const body = { user_id: cur.id, location_id: location.id, shift_date: dayIso, start_time: s0, end_time: s1, notes: $('s_notes').value, job_ids, breaks, color: $('s_color') ? $('s_color').value : '' };
    try {
      if (isNew) await api('/schedule/shifts', { method: 'POST', body: JSON.stringify(body) });
      else await api('/schedule/shifts/' + shift.id, { method: 'PUT', body: JSON.stringify(body) });
      toast(isNew ? 'Shift added' : 'Shift saved'); close(); renderLocSchedule();
    } catch (e) { $('mErr').textContent = e.message; }
  };
}

// ── Day Tasks — assign specific tasks to the day's working staff ─────────────
async function renderLocDayTasks() {
  const canEdit = canManageLocation(S.locDetailId);
  let data;
  // No stored date → let the server default to the location's local "today".
  try { data = await api('/schedule/day-tasks?location_id=' + S.locDetailId + (S.dayTaskDate ? '&date=' + S.dayTaskDate : '')); }
  catch (e) { $('locBody').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  S.dayTaskDate = data.date;
  const wd = WD[(new Date(data.date + 'T00:00:00').getDay() + 6) % 7];
  const cx = (c) => `<span class="badge ${COMPLEXITY_CHIP[c] || 'gray'}">${esc(c || '')}</span>`;
  const hoursById = {}; data.working.forEach(w => { hoursById[w.id] = w; });
  // Assignee candidates: the staff scheduled that day (all location staff when all_staff_mode is on).
  const assignList = data.assignees || data.working.map(w => ({ ...w, scheduled: true }));
  const opts = (t) => {
    const sel = t.user_id;
    // Keep a current assignee who isn't scheduled today (e.g. their shift was later removed) visible so
    // the assignment isn't silently hidden — the manager sees "not scheduled" and can reassign.
    let list = assignList;
    if (sel && !assignList.some(w => String(w.id) === String(sel))) {
      list = assignList.concat([{ id: sel, name: t.assignee_name || 'Assigned', scheduled: false }]);
    }
    return `<option value="">— unassigned —</option>` + list.map(w => `<option value="${w.id}" ${String(w.id) === String(sel) ? 'selected' : ''}>${esc(w.name)}${w.scheduled ? ` · ${esc(w.start_time)}–${esc(w.end_time)}` : ' · not scheduled'}</option>`).join('');
  };
  // Slot picker: 15-min starts within the assignee's hours, minus breaks and other tasks they already have.
  const SLOT = 15;
  const tm = (s) => (+s.slice(0, 2)) * 60 + (+s.slice(3, 5));
  const mf = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const f12 = (m) => { const h = Math.floor(m / 60), mm = m % 60, ap = h < 12 ? 'AM' : 'PM'; const hh = (h % 12) || 12; return `${hh}:${String(mm).padStart(2, '0')} ${ap}`; };
  const effDur = (est) => Math.max(SLOT, Math.ceil((Number(est) || 0) / SLOT) * SLOT);
  const clash = (a, b, c, d) => a < d && c < b;
  const slotOptions = (t, w) => {
    const dur = effDur(t.est_minutes);
    const breaks = (w.breaks || []).map(b => [tm(b.start_time), tm(b.end_time)]);
    const others = data.tasks.filter(x => x.user_id === t.user_id && x.job_id !== t.job_id && x.task_time)
      .map(x => [tm(x.task_time), tm(x.task_time) + effDur(x.est_minutes)]);
    const out = [];
    (w.hours && w.hours.length ? w.hours : [{ start_time: w.start_time, end_time: w.end_time }]).forEach(span => {
      const sEnd = tm(span.end_time);
      for (let s = tm(span.start_time); s + dur <= sEnd; s += SLOT) {
        const e = s + dur;
        if (breaks.some(([bs, be]) => clash(s, e, bs, be))) continue;
        if (others.some(([os, oe]) => clash(s, e, os, oe))) continue;
        out.push(mf(s));
      }
    });
    return out;
  };
  // A date picker lets a manager schedule the task for a future day (plan the week ahead). Changing it
  // moves the task onto that day's list (it leaves this day); the time picker below applies to this day.
  const dateField = (t) => `<input type="date" data-movedate="${t.job_id}" value="${data.date}" min="${data.today || data.date}" title="Day this task is scheduled for" style="margin:0 0 .3rem;padding:.35rem .4rem;max-width:150px;display:block">`;
  const whenCell = (t) => {
    if (!canEdit) return t.task_time ? `<strong>${esc(t.task_time)}</strong>` : '<span style="color:var(--muted)">—</span>';
    if (!t.user_id) return '<span style="color:var(--muted)" title="Assign someone first">—</span>';
    const w = hoursById[t.user_id];
    // Unscheduled assignee (no shift today) → a free time picker so the manager can still set a start time.
    if (!w) {
      const cur = t.task_time || '';
      return `${dateField(t)}<input type="time" data-time="${t.job_id}" value="${esc(cur)}" step="900" style="margin:0;padding:.35rem .4rem;max-width:130px"><div class="job-note">not scheduled that day — pick any start time</div>`;
    }
    const slots = w ? slotOptions(t, w) : [];
    const cur = t.task_time || '';
    const options = `<option value="">— time —</option>`
      + slots.map(s => `<option value="${s}" ${s === cur ? 'selected' : ''}>${f12(tm(s))}</option>`).join('')
      + (cur && !slots.includes(cur) ? `<option value="${cur}" selected>${f12(tm(cur))} ⚠</option>` : '');
    const brk = w && w.breaks && w.breaks.length ? ` · excl. break ${w.breaks.map(b => `${esc(b.start_time)}–${esc(b.end_time)}`).join(', ')}` : '';
    const note = slots.length ? `within ${esc(w.start_time)}–${esc(w.end_time)}${brk}` : 'no free slots — all taken';
    return `${dateField(t)}<select data-time="${t.job_id}" style="margin:0;padding:.4rem .5rem;max-width:160px">${options}</select><div class="job-note">${note}</div>`;
  };
  // Manager/shift-lead verification: a done task shows a ✓ Verify button; once verified it shows who
  // confirmed it. Staff can't verify — they see "awaiting review" until a manager confirms.
  const verifyCell = (t) => {
    if (!t.user_id) return '<span style="color:var(--muted)">—</span>';
    if (t.verified) {
      const who = t.verified_by_name ? ` · ${esc(t.verified_by_name)}` : '';
      return `<span class="badge ok" title="Verified${who}">✓ Verified${who}</span>${canEdit ? ` <button type="button" class="btn sm ghost" data-unverify="${t.job_id}" title="Undo verification">↩</button>` : ''}`;
    }
    if (!t.done) return '<span style="color:var(--muted)" title="Staff must mark it done first">—</span>';
    return canEdit ? `<button type="button" class="btn sm" data-verify="${t.job_id}">✓ Verify</button>` : '<span class="badge gold">awaiting review</span>';
  };
  const rows = data.tasks.map(t => `<tr class="${t.user_id ? '' : 'task-unassigned'}" data-dtrow="1" data-aname="${esc((t.assignee_name || '').toLowerCase())}" data-assigned="${t.user_id ? '1' : '0'}">
    <td class="mono" style="white-space:nowrap;color:var(--muted);font-size:.85rem">${t.code ? esc(t.code) : '—'}</td>
    <td><strong>${esc(t.name)}</strong>${t.description ? `<div class="job-note">${esc(t.description)}</div>` : ''}</td>
    <td>${esc(t.department || '')} ${cx(t.complexity)}</td>
    <td style="white-space:nowrap;color:var(--muted)">${t.est_minutes ? `~${t.est_minutes} min` : '—'}</td>
    <td>${canEdit && assignList.length ? `<select data-assign="${t.job_id}" style="margin:0;padding:.4rem .5rem;max-width:220px">${opts(t)}</select>` : (t.assignee_name ? `<strong>${esc(t.assignee_name)}</strong>` : '<span class="badge low">unassigned</span>')}</td>
    <td>${whenCell(t)}</td>
    <td>${canEdit ? `<label class="chk"><input type="checkbox" data-done="${t.job_id}" ${t.done ? 'checked' : ''}/> done</label>` : (t.done ? '<span class="badge ok">done</span>' : '—')}</td>
    <td>${verifyCell(t)}</td>
    <td>${t.assignment_id && (t.photo_count || t.comment_count) ? `<button type="button" class="btn sm ghost dt-photos" data-photos="${t.assignment_id}" data-taskname="${esc(t.name)}" title="View proof photos & comments">${t.photo_count ? `📷 ${t.photo_count}` : ''}${t.photo_count && t.comment_count ? ' · ' : ''}${t.comment_count ? `💬 ${t.comment_count}` : ''}</button>` : (t.assignment_id ? '<button type="button" class="btn sm ghost dt-photos" data-photos="' + t.assignment_id + '" data-taskname="' + esc(t.name) + '" title="Add a comment">💬 +</button>' : '<span style="color:var(--muted)">—</span>')}</td>
  </tr>`).join('');
  $('locBody').innerHTML = `
    <div class="row-between sched-head">
      <div class="week-nav"><button class="btn sm ghost" id="dtPrev">‹ Prev</button><button class="btn sm ghost" id="dtToday">Today</button><button class="btn sm ghost" id="dtNext">Next ›</button></div>
      <div class="week-label">${wd} <strong>${fmtDay(data.date)}</strong>, ${data.date.slice(0, 4)}</div>
      <div style="display:flex;gap:.5rem;align-items:center">
        <span class="badge ${data.summary.unassigned ? 'out' : 'ok'}">${data.summary.assigned}/${data.summary.total} assigned</span>
        <span class="badge ${data.summary.total && data.summary.verified === data.summary.total ? 'ok' : 'gray'}" title="Tasks a manager has verified">${data.summary.verified || 0}/${data.summary.total} verified</span>
        ${canEdit ? `<button class="btn sm ghost" id="dtManage">⚙ Manage list</button>` : ''}
      </div>
    </div>
    <p class="sub" style="color:var(--muted);margin:0 0 .6rem">Assign each specific task to a staff member so nothing's left behind. ${data.all_staff_mode ? `<strong>${assignList.length}</strong> staff selectable · <strong>${data.working.length}</strong> scheduled today (set a time only for scheduled staff).` : (data.working.length ? `<strong>${data.working.length}</strong> scheduled today.` : '<strong style="color:var(--red)">Nobody is scheduled today — add shifts on the Schedule tab first.</strong>')}</p>
    <div class="dt-filters" style="margin:0 0 .8rem;display:flex;gap:.6rem;align-items:center;flex-wrap:wrap">
      <label class="sched-filter-role" title="Show only the tasks assigned to a staff member — type their name">🔎 <input type="search" id="dtName" placeholder="Search name…" value="${esc(S.dtNameQuery || '')}" autocomplete="off" style="width:10rem"></label>
      <span class="sub" id="dtShownCount" style="color:var(--muted);font-size:.85rem"></span>
      <button class="btn sm ghost" id="dtClearName" style="${S.dtNameQuery ? '' : 'display:none'}" title="Clear the name search">Clear</button>
    </div>
    <div class="table-wrap"><table><thead><tr><th>Code</th><th>Task</th><th>Dept</th><th>Est.</th><th>Assigned to</th><th>When</th><th>Status</th><th>Verify</th><th>Proof</th></tr></thead><tbody>
      ${data.tasks.length ? rows : `<tr><td colspan="9" class="empty">No tasks on this location's list yet.${canEdit ? ' Click <strong>⚙ Manage list</strong> to add some.' : ''}</td></tr>`}
    </tbody></table></div>`;
  const go = (iso) => { S.dayTaskDate = iso; renderLocDayTasks(); };
  $('dtPrev').onclick = () => go(addDaysIso(data.date, -1));
  $('dtNext').onclick = () => go(addDaysIso(data.date, 1));
  $('dtToday').onclick = () => go(data.today || fmtLocalIso(new Date()));
  $('locBody').querySelectorAll('.dt-photos').forEach(b => b.onclick = () => openTaskPhotoGallery(b.dataset.photos, b.dataset.taskname));
  // Search by name: a live DOM filter (like the Schedule tab) that shows only the tasks assigned to a
  // staff member whose name matches. Unassigned tasks drop out while searching. Query lives in S.dtNameQuery
  // so it survives the 10 s auto-refresh re-render (the input is rebuilt with this value and re-filtered).
  const applyDtNameFilter = () => {
    const q = ((S.dtNameQuery || '')).trim().toLowerCase();
    const body = $('locBody'); if (!body) return;
    let shown = 0;
    body.querySelectorAll('tr[data-dtrow]').forEach(tr => {
      const match = !q || (tr.getAttribute('data-aname') || '').includes(q);
      tr.style.display = match ? '' : 'none';
      if (match) shown++;
    });
    const cnt = $('dtShownCount');
    if (cnt) cnt.textContent = q ? `${shown} of ${data.tasks.length} ${data.tasks.length === 1 ? 'task' : 'tasks'}` : '';
    const clr = $('dtClearName'); if (clr) clr.style.display = q ? '' : 'none';
    let note = $('dtNameEmpty');
    if (q && shown === 0 && data.tasks.length) {
      if (!note) { const tb = body.querySelector('table tbody'); if (tb) { const trn = document.createElement('tr'); trn.id = 'dtNameEmpty'; trn.innerHTML = `<td colspan="9" class="empty">No tasks are assigned to anyone named “${esc(q)}” ${data.summary.unassigned ? '(try assigning one, or clear the search)' : ''}.</td>`; tb.appendChild(trn); } }
      else note.querySelector('td').innerHTML = `No tasks are assigned to anyone named “${esc(q)}”.`;
    } else if (note) note.remove();
  };
  if ($('dtName')) {
    $('dtName').oninput = (e) => { S.dtNameQuery = e.target.value; applyDtNameFilter(); };
    applyDtNameFilter();
  }
  if ($('dtClearName')) $('dtClearName').onclick = () => { S.dtNameQuery = ''; if ($('dtName')) $('dtName').value = ''; applyDtNameFilter(); };
  if (canEdit) {
    if ($('dtManage')) $('dtManage').onclick = () => openLocTaskListModal(S.locDetailId, data.location.name);
    $('locBody').querySelectorAll('[data-assign]').forEach(sel => sel.onchange = async () => {
      try { await api('/schedule/day-tasks', { method: 'PUT', body: JSON.stringify({ location_id: S.locDetailId, date: data.date, job_id: sel.dataset.assign, user_id: sel.value || null }) }); toast('Task assigned'); renderLocDayTasks(); }
      catch (e) { toast(e.message, true); renderLocDayTasks(); }
    });
    $('locBody').querySelectorAll('[data-time]').forEach(inp => inp.onchange = async () => {
      try { await api('/schedule/day-tasks', { method: 'PUT', body: JSON.stringify({ location_id: S.locDetailId, date: data.date, job_id: inp.dataset.time, time: inp.value || null }) }); toast(inp.value ? 'Time set' : 'Time cleared'); renderLocDayTasks(); }
      catch (e) { toast(e.message, true); renderLocDayTasks(); }
    });
    // Date picker → schedule this task for another day (it moves off this day's list onto that day's).
    $('locBody').querySelectorAll('[data-movedate]').forEach(inp => inp.onchange = async () => {
      const to = inp.value;
      if (!to || to === data.date) return;
      try {
        const r = await api('/schedule/day-tasks/reschedule', { method: 'PUT', body: JSON.stringify({ location_id: S.locDetailId, job_id: inp.dataset.movedate, from_date: data.date, to_date: to }) });
        toast(`Scheduled for ${fmtDay(to)}${r.time ? ' at ' + r.time : ''}${r.time_cleared ? ' — set a time on that day' : ''}`);
        renderLocDayTasks();
      } catch (e) { toast(e.message, true); renderLocDayTasks(); }
    });
    $('locBody').querySelectorAll('[data-done]').forEach(cb => cb.onchange = async () => {
      try { await api('/schedule/day-tasks', { method: 'PUT', body: JSON.stringify({ location_id: S.locDetailId, date: data.date, job_id: cb.dataset.done, done: cb.checked }) }); renderLocDayTasks(); }
      catch (e) { toast(e.message, true); renderLocDayTasks(); }
    });
    $('locBody').querySelectorAll('[data-verify]').forEach(b => b.onclick = async () => {
      try { await api('/schedule/day-tasks/verify', { method: 'POST', body: JSON.stringify({ location_id: S.locDetailId, date: data.date, job_id: b.dataset.verify, verified: true }) }); toast('Task verified ✓'); renderLocDayTasks(); }
      catch (e) { toast(e.message, true); renderLocDayTasks(); }
    });
    $('locBody').querySelectorAll('[data-unverify]').forEach(b => b.onclick = async () => {
      try { await api('/schedule/day-tasks/verify', { method: 'POST', body: JSON.stringify({ location_id: S.locDetailId, date: data.date, job_id: b.dataset.unverify, verified: false }) }); toast('Verification removed'); renderLocDayTasks(); }
      catch (e) { toast(e.message, true); renderLocDayTasks(); }
    });
  }
  // Auto-refresh every 10s so staff Done / other managers' verifications appear without leaving the tab.
  if (S.dtTimer) clearInterval(S.dtTimer);
  S.dtTimer = setInterval(() => {
    // Stop once we've navigated off the Day Tasks tab (another tab/section reuses #locBody).
    if (S.locTab !== 'daytasks' || !S.locDetailId || !$('locBody')) { clearInterval(S.dtTimer); S.dtTimer = null; return; }
    if ($('modalHost').innerHTML) return;                       // not while a modal (photo gallery) is open
    const ae = document.activeElement;                          // not while a manager is using a dropdown/field
    if (ae && $('locBody').contains(ae) && /^(SELECT|INPUT|TEXTAREA)$/.test(ae.tagName)) return;
    const y = window.scrollY; renderLocDayTasks().then(() => window.scrollTo(0, y)).catch(() => {});
  }, 10000);
}

// Manager view of a day task: its proof photos (loaded with the session token, as
// they're private) plus the comment/feedback thread, where a manager can reply.
async function openTaskPhotoGallery(assignmentId, taskName) {
  const host = $('modalHost');
  const urls = [];
  const cleanup = () => { while (urls.length) URL.revokeObjectURL(urls.pop()); };
  const close = () => { cleanup(); host.innerHTML = ''; };
  const fmt = (iso) => { if (!iso) return ''; const d = new Date(iso.replace(' ', 'T') + 'Z'); return isNaN(d) ? '' : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); };
  host.innerHTML = `<div class="modal-bg"><div class="modal photo-gallery">
    <div class="row-between"><h3 style="margin:0">Proof &amp; comments <span style="font-weight:400;color:var(--muted);font-size:.9rem">— ${esc(taskName || 'task')}</span></h3>
      <button class="btn sm ghost" id="pgClose">Close</button></div>
    <h4 class="pg-sec">📷 Proof photos</h4>
    <div class="pg-grid" id="pgGrid"><div class="empty">Loading…</div></div>
    <h4 class="pg-sec">💬 Comments &amp; feedback</h4>
    <div id="pgComments"><div class="empty">Loading…</div></div>
    <div class="pg-cadd"><input type="text" id="pgCin" maxlength="1000" placeholder="Add feedback for the staff member…"><button class="btn sm" id="pgCadd">Comment</button></div>
  </div></div>`;
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
  $('pgClose').onclick = close;

  // Photos
  try {
    const data = await api(`/stafftasks/${assignmentId}/photos`);
    if (!data.photos.length) { $('pgGrid').innerHTML = '<div class="empty">No photos.</div>'; }
    else {
      $('pgGrid').innerHTML = data.photos.map(p => `<figure class="pg-item">
        <div class="pg-img-wrap"><img alt="Proof photo" data-load="${p.id}"></div>
        <figcaption>${esc(p.uploaded_by_name || 'Staff')}<span>${esc(fmt(p.uploaded_at))}</span></figcaption>
      </figure>`).join('');
      for (const p of data.photos) {
        try {
          const res = await fetch(`/api/stafftasks/${assignmentId}/photo/${p.id}`, { headers: S.token ? { Authorization: 'Bearer ' + S.token } : {} });
          if (!res.ok) continue;
          const url = URL.createObjectURL(await res.blob()); urls.push(url);
          const img = $('pgGrid').querySelector(`img[data-load="${p.id}"]`);
          if (img) { img.src = url; img.onclick = () => pgLightbox(url); }
        } catch { /* one thumbnail failing shouldn't break the grid */ }
      }
    }
  } catch (e) { $('pgGrid').innerHTML = `<div class="empty">${esc(e.message)}</div>`; }

  // Comments
  const loadComments = async () => {
    let d;
    try { d = await api(`/stafftasks/${assignmentId}/comments`); }
    catch (e) { $('pgComments').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    $('pgComments').innerHTML = d.comments.length ? d.comments.map(c => `<div class="pg-cm">
      <div class="pg-cm-head"><strong>${esc(c.author_name || 'Staff')}</strong>${c.author_role ? ` <span class="badge ${ROLE_CHIP[c.author_role] || 'gray'}">${esc(roleLabel(c.author_role))}</span>` : ''}<span class="pg-cm-time">${esc(fmt(c.created_at))}</span><button class="pg-cm-rm" data-rmc="${c.id}" title="Remove">✕</button></div>
      <div class="pg-cm-body">${esc(c.body)}</div></div>`).join('') : '<div class="empty">No comments yet.</div>';
    $('pgComments').querySelectorAll('[data-rmc]').forEach(b => b.onclick = async () => {
      try { await api(`/stafftasks/${assignmentId}/comment/${b.dataset.rmc}`, { method: 'DELETE' }); loadComments(); }
      catch (e) { toast(e.message, true); }
    });
  };
  await loadComments();
  const addComment = async () => {
    const body = ($('pgCin').value || '').trim();
    if (!body) { toast('Write a comment first.', true); return; }
    try { await api(`/stafftasks/${assignmentId}/comment`, { method: 'POST', body: JSON.stringify({ body }) }); $('pgCin').value = ''; toast('Comment added'); loadComments(); }
    catch (e) { toast(e.message, true); }
  };
  $('pgCadd').onclick = addComment;
  $('pgCin').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); addComment(); } };
}
// Full-screen view of a single proof photo (tap anywhere to dismiss).
function pgLightbox(src) {
  const o = document.createElement('div'); o.className = 'pg-lightbox';
  const img = document.createElement('img'); img.src = src; img.alt = 'Proof photo';
  o.appendChild(img); o.onclick = () => o.remove(); document.body.appendChild(o);
}
// Load a punch photo (JWT-protected) and show it full-screen.
async function openPunchPhoto(photoId) {
  try {
    const res = await fetch('/api/timeclock/photo/' + photoId, { headers: S.token ? { Authorization: 'Bearer ' + S.token } : {} });
    if (!res.ok) throw new Error('unavailable');
    pgLightbox(URL.createObjectURL(await res.blob()));
  } catch { toast('Could not load the photo.', true); }
}

// Manage which specific tasks apply at this location (per-location task list).
async function openLocTaskListModal(locId, locName) {
  const host = $('modalHost');
  const close = () => { host.innerHTML = ''; renderLocDayTasks(); };
  const draw = async () => {
    const data = await api('/schedule/location-tasks?location_id=' + locId);
    const cx = (c) => `<span class="badge ${COMPLEXITY_CHIP[c] || 'gray'}">${esc(c || '')}</span>`;
    const DEPT_OPTS = ['Front House', 'Kitchen', 'Bar', 'Management'];
    const deptSel = (cur) => `<option value="">—</option>` + (cur && !DEPT_OPTS.includes(cur) ? `<option selected>${esc(cur)}</option>` : '') + DEPT_OPTS.map(d => `<option ${d === cur ? 'selected' : ''}>${esc(d)}</option>`).join('');
    const cxSel = (cur) => ['low', 'medium', 'high'].map(c => `<option value="${c}" ${c === cur ? 'selected' : ''}>${c}</option>`).join('');
    const rows = data.catalog.map(t => `<tr data-row="${t.job_id}">
      <td><label class="chk" style="align-items:flex-start"><input type="checkbox" data-lt="${t.job_id}" ${t.enabled ? 'checked' : ''}/>
        <span><strong>${esc(t.name)}</strong>${t.code ? ` <span class="mono" style="color:var(--muted);font-size:.75rem">${esc(t.code)}</span>` : ''}${t.description ? `<div class="job-note">${esc(t.description)}</div>` : ''}</span></label></td>
      <td style="white-space:nowrap">${esc(t.department || '')} ${cx(t.complexity)}</td>
      <td style="white-space:nowrap;color:var(--muted)">${t.est_minutes ? `~${t.est_minutes} min` : ''}</td>
      <td style="text-align:right;white-space:nowrap"><button type="button" class="btn sm ghost" data-edit="${t.job_id}" title="Edit this task's name, estimate, complexity or department">✎ Edit</button></td>
    </tr>
    <tr class="lt-edit" data-editrow="${t.job_id}" hidden><td colspan="4" style="background:rgba(0,0,0,.03)">
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:.5rem;padding:.5rem .2rem">
        <label style="grid-column:1/3">Name<input class="le-name" value="${esc(t.name)}"/></label>
        <label>Department<select class="le-dept">${deptSel(t.department)}</select></label>
        <label>Complexity<select class="le-cx">${cxSel(t.complexity)}</select></label>
        <label>Est. minutes *<input class="le-est" type="number" min="1" step="5" value="${t.est_minutes || ''}"/></label>
        <label>Code<input class="le-code" value="${esc(t.code || '')}" placeholder="blank = keep current"/></label>
      </div>
      <div class="err le-err" style="margin:.1rem .2rem"></div>
      <div style="display:flex;gap:.5rem;padding:0 .2rem .4rem"><button type="button" class="btn sm" data-save="${t.job_id}">Save changes</button><button type="button" class="btn sm ghost" data-cancel="${t.job_id}">Cancel</button></div>
    </td></tr>`).join('');
    host.innerHTML = `<div class="modal-bg"><div class="modal" style="max-width:680px">
      <h3>Task list — ${esc(locName || data.location.name)}</h3>
      <p class="sub" style="color:var(--muted);margin:.2rem 0 .8rem">Check the tasks that apply here, or <strong>✎ Edit</strong> one to change its name, estimate, complexity or department. <strong id="ltCount">${data.enabled}</strong> on this location's list. <span style="color:var(--red)">Edits apply everywhere this task is used.</span></p>
      <div class="table-wrap" style="max-height:46vh;overflow:auto"><table><thead><tr><th>Task</th><th>Dept</th><th>Est.</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
      <details style="margin-top:.8rem"><summary style="cursor:pointer;font-weight:600">+ Add a new task to the catalog</summary>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:.5rem;margin-top:.6rem">
          <label style="grid-column:1/3">Name<input id="ntName" placeholder="e.g. Water the patio plants"/></label>
          <label>Department<select id="ntDept"><option>Front House</option><option>Kitchen</option><option>Bar</option><option>Management</option></select></label>
          <label>Complexity<select id="ntCx"><option value="low">low</option><option value="medium">medium</option><option value="high">high</option></select></label>
          <label>Est. minutes *<input id="ntEst" type="number" min="1" step="5" placeholder="required"/></label>
          <label>Code (optional)<input id="ntCode" placeholder="auto if blank"/></label>
        </div>
        <div class="err" id="ntErr"></div>
        <button class="btn sm" id="ntAdd" style="margin-top:.5rem">Add & enable here</button>
      </details>
      <div class="actions"><button class="btn" id="ltDone">Done</button></div>
    </div></div>`;
    $('ltDone').onclick = close;
    host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
    host.querySelectorAll('[data-lt]').forEach(cb => cb.onchange = async () => {
      try {
        await api('/schedule/location-tasks', { method: 'PUT', body: JSON.stringify({ location_id: locId, job_id: cb.dataset.lt, enabled: cb.checked }) });
        const n = host.querySelectorAll('[data-lt]:checked').length; $('ltCount').textContent = n;
      } catch (e) { toast(e.message, true); cb.checked = !cb.checked; }
    });
    // ✎ Edit a task definition (name / department / complexity / estimate / code) — updates the shared catalog.
    host.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => {
      const row = host.querySelector(`[data-editrow="${b.dataset.edit}"]`);
      if (!row) return;
      row.hidden = !row.hidden;
      if (!row.hidden) { const n = row.querySelector('.le-name'); if (n) n.focus(); }
    });
    host.querySelectorAll('[data-cancel]').forEach(b => b.onclick = () => {
      const row = host.querySelector(`[data-editrow="${b.dataset.cancel}"]`); if (row) row.hidden = true;
    });
    host.querySelectorAll('[data-save]').forEach(b => b.onclick = async () => {
      const row = host.querySelector(`[data-editrow="${b.dataset.save}"]`);
      const err = row.querySelector('.le-err'); err.textContent = '';
      const name = row.querySelector('.le-name').value.trim();
      if (!name) { err.textContent = 'Name is required.'; return; }
      const est = parseInt(row.querySelector('.le-est').value, 10);
      if (!Number.isFinite(est) || est <= 0) { err.textContent = 'Estimated minutes is required (a positive number).'; return; }
      const body = { name, department: row.querySelector('.le-dept').value || null, complexity: row.querySelector('.le-cx').value, est_minutes: est };
      const code = row.querySelector('.le-code').value.trim();
      if (code) body.code = code;            // blank leaves the existing code unchanged (won't wipe a DT-## code)
      b.disabled = true;
      try { await api('/schedule/jobs/' + b.dataset.save, { method: 'PUT', body: JSON.stringify(body) }); toast('Task updated'); await draw(); }
      catch (e) { err.textContent = e.message; b.disabled = false; }
    });
    $('ntAdd').onclick = async () => {
      $('ntErr').textContent = '';
      const name = $('ntName').value.trim();
      if (!name) { $('ntErr').textContent = 'Name is required.'; return; }
      const est = parseInt($('ntEst').value, 10);
      if (!Number.isFinite(est) || est <= 0) { $('ntErr').textContent = 'Estimated minutes is required (a positive number).'; return; }
      const code = $('ntCode').value.trim() || ('TSK-' + Math.random().toString(36).slice(2, 6).toUpperCase());
      try {
        const job = await api('/schedule/jobs', { method: 'POST', body: JSON.stringify({ code, name, department: $('ntDept').value, complexity: $('ntCx').value, est_minutes: est, kind: 'specific' }) });
        await api('/schedule/location-tasks', { method: 'PUT', body: JSON.stringify({ location_id: locId, job_id: job.id, enabled: true }) });
        toast('Task added'); await draw();
      } catch (e) { $('ntErr').textContent = e.message; }
    };
  };
  await draw();
}

// ── Time Clock — check-in/out status for the location (manager/GM/owner) ──────
// Clock a staffer out (manager / shift-lead / owner / HR) when they forgot to.
// Sets the clock-out time on their open entry (defaults to now for today) — the
// entry-edit endpoint recomputes worked hours and notifies the staffer.
function tcClockOutModal(r, isToday) {
  const host = $('modalHost');
  const nowHHMM = new Date().toTimeString().slice(0, 5);
  const def = isToday ? nowHHMM : '';
  host.innerHTML = `<div class="modal-bg"><div class="modal"><h3>Clock out — ${esc(r.name)}</h3>
    <p class="sub" style="color:var(--muted);margin:.1rem 0 .6rem">${esc(r.name)} is still on the clock (in since ${esc(r.clock_in || '—')}). Set the time they finished${isToday ? ' (defaults to now)' : ' on this day'}.</p>
    <div class="err" id="mErr"></div>
    <label>Clock-out time${timeField('tcoTime', def)}</label>
    <div class="actions"><button class="btn ghost" id="mCancel">Cancel</button><button class="btn" id="mOk">Clock out</button></div>
  </div></div>`;
  wireTimeFields(host);
  const close = () => host.innerHTML = '';
  $('mCancel').onclick = close;
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
  $('mOk').onclick = async () => {
    const t = readTimeField('tcoTime');
    if (t === null) { $('mErr').textContent = 'Enter a valid time.'; return; }
    if (!t) { $('mErr').textContent = 'Pick the clock-out time.'; return; }
    $('mOk').disabled = true;
    try {
      await api('/timeclock/entry/' + r.id, { method: 'PUT', body: JSON.stringify({ clock_out: t }) });
      close(); toast(`${r.name} clocked out — staff notified.`); renderLocTimeClock();
    } catch (e) { $('mErr').textContent = e.message; $('mOk').disabled = false; }
  };
}

// Assign hours to / adjust one time-clock entry (manager or shift-lead). For a
// substitute who clocked in unscheduled, set their scheduled start/end (which
// drives the auto clock-out and their timesheet); any punch time can be corrected.
function tcEntryModal(r) {
  const host = $('modalHost');
  const unsched = !!r.unscheduled;
  host.innerHTML = `<div class="modal-bg"><div class="modal"><h3>${unsched ? 'Assign hours' : 'Adjust entry'} — ${esc(r.name)}</h3>
    <p class="sub" style="color:var(--muted);margin:.1rem 0 .6rem">${unsched
      ? 'This person clocked in without a schedule today. Set the hours they were meant to work — this schedules them (so the auto clock-out applies) and feeds their timesheet.'
      : 'Correct the scheduled hours or the clock-in / clock-out times for this entry.'}</p>
    <div class="err" id="mErr"></div>
    <div class="form-grid">
      <label>Scheduled start${timeField('tcStart', r.shift_start || '')}</label>
      <label>Scheduled end${timeField('tcEnd', r.shift_end || '')}</label>
      <label>Clock-in${timeField('tcIn', r.clock_in_hhmm || '')}</label>
      <label>Clock-out <span style="color:var(--muted);font-weight:400">${r.status === 'in' ? '(still on the clock)' : ''}</span>${timeField('tcOut', r.clock_out_hhmm || '')}</label>
    </div>
    ${!unsched ? `<div style="margin:.6rem 0 .25rem"><strong>Scheduled breaks</strong> <span style="color:var(--muted);font-weight:400;font-size:.85rem">— planned 10-min breaks; staff get a reminder when it's time</span></div>
    <div id="tcBreaks" style="display:flex;flex-wrap:wrap;gap:.35rem;margin-bottom:.4rem"></div>
    <div style="display:flex;gap:.4rem;align-items:flex-end;flex-wrap:wrap">
      <label style="flex:0 0 auto;margin:0">Add a break at${timeField('tcBrkTime', '')}</label>
      <button class="btn sm" id="tcBrkAdd" type="button">➕ Add break</button>
    </div>` : ''}
    <div style="margin:.8rem 0 .25rem"><strong>Breaks taken</strong> <span style="color:var(--muted);font-weight:400;font-size:.85rem">— record or correct an actual break they took but forgot to punch (doesn't change worked hours)</span></div>
    <div id="tcTaken" style="margin-bottom:.35rem"></div>
    <div style="display:flex;gap:.4rem;align-items:flex-end;flex-wrap:wrap">
      <label style="margin:0">Break start${timeField('tkStart', '')}</label>
      <label style="margin:0">Break end${timeField('tkEnd', '')}</label>
      <button class="btn sm" id="tkAdd" type="button">➕ Add break taken</button>
    </div>
    <div class="actions" style="margin-top:.8rem"><button class="btn ghost" id="mCancel">Cancel</button><button class="btn" id="mOk">Save</button></div>
  </div></div>`;
  wireTimeFields(host);
  let breaksDirty = false;
  const close = () => host.innerHTML = '';
  const dismiss = () => { close(); if (breaksDirty) renderLocTimeClock(); };
  $('mCancel').onclick = dismiss;
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) dismiss(); };
  // Scheduled-break management (add a forgotten break mid-shift / remove a mistaken one).
  if (!unsched) {
    const breaksList = (r.sched_breaks || []).slice();
    const renderBreaks = () => {
      const bx = $('tcBreaks');
      bx.innerHTML = breaksList.length
        ? breaksList.map(b => `<span class="badge gray" style="display:inline-flex;align-items:center;gap:.3rem;font-size:.82rem">☕ ${esc(to12h(b.start))}<button data-brkdel="${b.id}" title="Remove this break" style="border:none;background:none;cursor:pointer;color:var(--out);font-weight:700;padding:0 .15rem;line-height:1">×</button></span>`).join('')
        : '<span style="color:var(--muted);font-size:.85rem">No breaks scheduled yet.</span>';
      bx.querySelectorAll('[data-brkdel]').forEach(x => x.onclick = async () => {
        try { await api('/timeclock/break/' + x.dataset.brkdel, { method: 'DELETE' }); const i = breaksList.findIndex(b => String(b.id) === String(x.dataset.brkdel)); if (i >= 0) breaksList.splice(i, 1); breaksDirty = true; renderBreaks(); toast('Break removed.'); }
        catch (e) { $('mErr').textContent = e.message; }
      });
    };
    renderBreaks();
    $('tcBrkAdd').onclick = async () => {
      const t = readTimeField('tcBrkTime'); $('mErr').textContent = '';
      if (t === null) { $('mErr').textContent = 'Enter a valid break time.'; return; }
      if (!t) { $('mErr').textContent = 'Pick a time for the break.'; return; }
      try {
        const res = await api('/timeclock/break', { method: 'POST', body: JSON.stringify({ location_id: S.locDetailId, user_id: r.user_id, work_date: r.work_date || S.tcDate, start_time: t }) });
        breaksList.push({ id: res.id, start: res.start_time, end: res.end_time });
        breaksList.sort((a, b) => a.start.localeCompare(b.start));
        clearTimeField('tcBrkTime'); breaksDirty = true; renderBreaks(); toast('Break added — staff notified.');
      } catch (e) { $('mErr').textContent = e.message; }
    };
  }
  // Actual-break management (record / correct / remove a break the staffer took but forgot to punch).
  {
    const takenList = (r.taken_breaks || []).slice();
    const renderTaken = () => {
      const tx = $('tcTaken'); if (!tx) return;
      tx.innerHTML = takenList.length
        ? takenList.map(b => `<div class="tk-row" style="display:flex;gap:.3rem;align-items:center;flex-wrap:wrap;margin:.2rem 0">
            ${timeField(null, b.start, 'tk-s')}<span style="color:var(--muted)">–</span>${timeField(null, b.end, 'tk-e')}
            <span style="color:var(--muted);font-size:.82rem">${b.minutes}m${b.over_min > 0 ? ` <span style="color:var(--out)">(${b.over_min} over)</span>` : ''}</span>
            <button class="btn sm ghost" data-tksave="${b.id}" type="button">Save</button><button data-tkdel="${b.id}" title="Remove this break" style="border:none;background:none;cursor:pointer;color:var(--out);font-weight:700;padding:0 .2rem;line-height:1">×</button></div>`).join('')
        : '<span style="color:var(--muted);font-size:.85rem">No breaks recorded.</span>';
      wireTimeFields(tx);
      tx.querySelectorAll('[data-tksave]').forEach(btn => btn.onclick = async () => {
        const row = btn.closest('.tk-row'); const s = readTimeEntryEl(row.querySelector('.tk-s')), en = readTimeEntryEl(row.querySelector('.tk-e')); $('mErr').textContent = '';
        if (s === null || en === null || !s || !en) { $('mErr').textContent = 'Set both the break start and end (valid times).'; return; }
        try {
          const res = await api(`/timeclock/entry/${r.id}/break/${btn.dataset.tksave}`, { method: 'PUT', body: JSON.stringify({ start: s, end: en }) });
          const it = takenList.find(b => String(b.id) === String(btn.dataset.tksave)); if (it) { it.start = res.start; it.end = res.end; it.minutes = res.minutes; it.over_min = res.over_min; }
          breaksDirty = true; renderTaken(); toast('Break updated.');
        } catch (er) { $('mErr').textContent = er.message; }
      });
      tx.querySelectorAll('[data-tkdel]').forEach(x => x.onclick = async () => {
        try { await api(`/timeclock/entry/${r.id}/break/${x.dataset.tkdel}`, { method: 'DELETE' }); const i = takenList.findIndex(b => String(b.id) === String(x.dataset.tkdel)); if (i >= 0) takenList.splice(i, 1); breaksDirty = true; renderTaken(); toast('Break removed.'); }
        catch (er) { $('mErr').textContent = er.message; }
      });
    };
    renderTaken();
    $('tkAdd').onclick = async () => {
      const s = readTimeField('tkStart'), en = readTimeField('tkEnd'); $('mErr').textContent = '';
      if (s === null || en === null || !s || !en) { $('mErr').textContent = 'Set both the break start and end (valid times).'; return; }
      try {
        const res = await api(`/timeclock/entry/${r.id}/break`, { method: 'POST', body: JSON.stringify({ start: s, end: en }) });
        takenList.push({ id: res.id, start: res.start, end: res.end, minutes: res.minutes, over_min: res.over_min });
        takenList.sort((a, b) => a.start.localeCompare(b.start));
        clearTimeField('tkStart'); clearTimeField('tkEnd'); breaksDirty = true; renderTaken(); toast('Break recorded — staff notified.');
      } catch (er) { $('mErr').textContent = er.message; }
    };
  }
  // Prefilled originals — only send a field when the manager actually CHANGED it, so a routine Save
  // (fixing a clock time, or after adding a break) never rewrites the day's schedule.
  const origStart = r.shift_start || '', origEnd = r.shift_end || '', origIn = r.clock_in_hhmm || '', origOut = r.clock_out_hhmm || '';
  $('mOk').onclick = async () => {
    const st = readTimeField('tcStart'), en = readTimeField('tcEnd'), ci = readTimeField('tcIn'), co = readTimeField('tcOut');
    if ([st, en, ci, co].includes(null)) { $('mErr').textContent = 'Enter a valid time — hour 1–12, minutes 00–59.'; return; }
    const payload = {};
    if ((st !== origStart || en !== origEnd) && (st || en)) { payload.start_time = st; payload.end_time = en; }
    if (ci && ci !== origIn) payload.clock_in = ci;
    if (co !== origOut) payload.clock_out = co;   // allow clearing an open-ended out, and changing it
    if (!Object.keys(payload).length) { close(); if (breaksDirty) renderLocTimeClock(); return; }   // nothing changed → just close (breaks saved separately)
    $('mOk').disabled = true;
    try {
      await api('/timeclock/entry/' + r.id, { method: 'PUT', body: JSON.stringify(payload) });
      close(); toast('Entry updated — staff notified.'); renderLocTimeClock();
    } catch (e) { $('mErr').textContent = e.message; $('mOk').disabled = false; }
  };
}

// ── Typeable time field ─────────────────────────────────────────────────────
// Mobile's native <input type="time"> is a wheel you can't type into, so managers
// on a phone couldn't key in hours. This is plain numeric hour/minute fields + an
// AM/PM toggle — typeable everywhere. Value in/out is 24h "HH:MM".
function timeFieldParts(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm || '');
  if (!m) return { h: '', mm: '', ap: 'AM' };
  let h = parseInt(m[1], 10); const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12; if (h === 0) h = 12;
  return { h: String(h), mm: m[2], ap };
}
// Render a field. `id` gives it id="te-<id>" (read by readTimeField(id)); pass extra
// `cls`/`attrs` for fields inside repeating rows (read by readTimeEntryEl on the row's
// .time-entry element). step kept at parity with the old inputs via 5-min typing.
function timeField(id, hhmm, cls, attrs) {
  const p = timeFieldParts(hhmm);
  return `<span class="time-entry${cls ? ' ' + cls : ''}"${id ? ` id="te-${id}"` : ''}${attrs ? ' ' + attrs : ''}>
    <input class="te-h" inputmode="numeric" maxlength="2" placeholder="--" value="${esc(p.h)}" aria-label="Hour">
    <span class="te-colon">:</span>
    <input class="te-m" inputmode="numeric" maxlength="2" placeholder="--" value="${esc(p.mm)}" aria-label="Minute">
    <button type="button" class="te-ap" data-ap>${p.ap}</button>
  </span>`;
}
function wireTimeFields(scope) {
  const root = scope || document;
  root.querySelectorAll('.time-entry [data-ap]').forEach(b => { if (!b._tew) { b._tew = 1; b.onclick = () => { b.textContent = b.textContent === 'AM' ? 'PM' : 'AM'; }; } });
  root.querySelectorAll('.time-entry .te-h, .time-entry .te-m').forEach(inp => {
    if (inp._tew) return; inp._tew = 1;
    inp.oninput = () => {
      inp.value = inp.value.replace(/[^0-9]/g, '').slice(0, 2);
      // Typing 2 digits into the hour jumps to minutes, like a real time field.
      if (inp.classList.contains('te-h') && inp.value.length === 2) { const mm = inp.parentNode.querySelector('.te-m'); if (mm) mm.focus(); }
    };
  });
}
// Read one .time-entry element → '' (empty), null (invalid), or 24h 'HH:MM'.
function readTimeEntryEl(el) {
  if (!el) return '';
  const h = el.querySelector('.te-h').value.trim(), mm = el.querySelector('.te-m').value.trim();
  if (!h && !mm) return '';
  let hn = parseInt(h, 10); const mn = parseInt(mm || '0', 10);
  const ap = el.querySelector('[data-ap]').textContent;
  if (!(hn >= 1 && hn <= 12) || !(mn >= 0 && mn <= 59)) return null;
  if (ap === 'PM' && hn !== 12) hn += 12;
  if (ap === 'AM' && hn === 12) hn = 0;
  return `${String(hn).padStart(2, '0')}:${String(mn).padStart(2, '0')}`;
}
const readTimeField = (id) => readTimeEntryEl(document.getElementById('te-' + id));
function clearTimeField(id) { const el = document.getElementById('te-' + id); if (!el) return; el.querySelector('.te-h').value = ''; el.querySelector('.te-m').value = ''; el.querySelector('[data-ap]').textContent = 'AM'; }
// Fire `fn` whenever a time field changes (for live recompute). Works on an id or an element.
function onTimeFieldChange(idOrEl, fn) {
  const el = typeof idOrEl === 'string' ? document.getElementById('te-' + idOrEl) : idOrEl;
  if (!el) return;
  el.querySelectorAll('.te-h, .te-m').forEach(i => i.addEventListener('input', fn));
  const ap = el.querySelector('[data-ap]'); if (ap) ap.addEventListener('click', fn);
}
function setTimeField(id, hhmm) { const el = document.getElementById('te-' + id); if (!el) return; const p = timeFieldParts(hhmm); el.querySelector('.te-h').value = p.h; el.querySelector('.te-m').value = p.mm; el.querySelector('[data-ap]').textContent = p.ap; }

// Manually enter hours for a scheduled staffer who never clocked in (forgot / didn't know how).
// Creates a brand-new time entry for the board's date — prefilled with their scheduled shift so a
// "worked exactly as scheduled" case is one tap. rec = { user_id, name, start, end } (24h HH:MM).
function tcNewEntryModal(rec) {
  const host = $('modalHost');
  host.innerHTML = `<div class="modal-bg"><div class="modal"><h3>Enter hours — ${esc(rec.name)}</h3>
    <p class="sub" style="color:var(--muted);margin:.1rem 0 .6rem">They were scheduled${rec.start ? ` <strong>${esc(to12h(rec.start))}–${esc(to12h(rec.end || rec.start))}</strong>` : ''} but never clocked in. Enter the clock-in / clock-out they actually worked — this records their hours for ${esc(fmtDay(S.tcDate))}.</p>
    <div class="err" id="mErr"></div>
    <div class="form-grid">
      <label>Clock-in${timeField('ncIn', rec.start || '')}</label>
      <label>Clock-out <span style="color:var(--muted);font-weight:400">(leave blank if still working)</span>${timeField('ncOut', rec.end || '')}</label>
    </div>
    <div class="actions"><button class="btn ghost" id="mCancel">Cancel</button><button class="btn" id="mOk">Save hours</button></div>
  </div></div>`;
  wireTimeFields(host);
  const close = () => host.innerHTML = '';
  $('mCancel').onclick = close;
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
  $('mOk').onclick = async () => {
    const ci = readTimeField('ncIn'), co = readTimeField('ncOut');
    if (ci === null || co === null) { $('mErr').textContent = 'Enter a valid time — hour 1–12, minutes 00–59.'; return; }
    if (!ci) { $('mErr').textContent = 'Enter at least a clock-in time.'; return; }
    $('mOk').disabled = true;
    try {
      await api('/timeclock/entry', { method: 'POST', body: JSON.stringify({ location_id: S.locDetailId, user_id: rec.user_id, work_date: S.tcDate, clock_in: ci, clock_out: co || null }) });
      close(); toast('Hours entered — staff notified.'); renderLocTimeClock();
    } catch (e) { $('mErr').textContent = e.message; $('mOk').disabled = false; }
  };
}

async function renderLocTimeClock() {
  clearTimeout(S._tcTimer);   // reset the auto-refresh timer on every (re)render
  const canManage = ORG_ADMIN.includes(S.user.role) || (['manager', 'assistant_manager', 'kitchen_manager', 'general_manager', 'regional_manager'].includes(S.user.role));
  let data, alerts = { alerts: [] }, payroll = null;
  try {
    // No stored date → server defaults to the location's local "today".
    data = await api('/timeclock/board?location_id=' + S.locDetailId + (S.tcDate ? '&date=' + S.tcDate : ''));
    S.tcDate = data.date;
    if (data.date === data.today) alerts = await api('/timeclock/alerts?location_id=' + S.locDetailId).catch(() => ({ alerts: [] }));
    if (data.date === data.today) S.tcOverruns = (await api('/timeclock/overruns?location_id=' + S.locDetailId).catch(() => ({ overruns: [] }))).overruns; else S.tcOverruns = [];
    S.tcBreaks = (await api('/timeclock/break-reminders?location_id=' + S.locDetailId + '&date=' + data.date).catch(() => ({ reminders: [] }))).reminders;
    S.tcTrash = (await api(`/timeclock/trash?location_id=${S.locDetailId}&date=${data.date}`).catch(() => ({ trash: [] }))).trash;
    if (!S.payPeriod) S.payPeriod = 'biweekly';
    if (!S.payAnchor) S.payAnchor = data.today;
    const pRange = payRange(S.payPeriod, S.payAnchor);
    payroll = await api(`/timeclock/payroll?location_id=${S.locDetailId}&start=${pRange.start}&end=${pRange.end}&kind=${S.payPeriod}`).catch(() => null);
  } catch (e) { $('locBody').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  const wd = WD[(new Date(data.date + 'T00:00:00').getDay() + 6) % 7];
  const sm = data.summary;
  // A forgotten clock-out: auto-closed at the scheduled end, or closed by a manager.
  const missedOutBadge = (r) => r.auto_closed
    ? ` <span class="badge low" title="Forgot to clock out — the system auto-closed this at the scheduled end (${esc(r.clock_out || '')}). Adjust their hours if they actually worked later.">⏱ auto clock-out</span>`
    : r.forced_out ? ` <span class="badge low" title="Forgot to clock out — a manager closed this shift. Adjust their hours if they actually worked later.">⏱ closed by manager</span>` : '';
  const statusChip = (r) => r.status === 'in'
    ? (r.on_break
        ? `<span class="badge low" title="On a break${r.break_since ? ` since ${esc(r.break_since)}` : ''} — not yet clocked back in">☕ On break${r.break_since ? ` since ${esc(r.break_since)}` : ''}</span>`
        : '<span class="badge ok">🟢 On clock</span>')
    : `<span class="badge gray">Clocked out</span>${missedOutBadge(r)}${r.short ? ' <span class="badge out">⚠ short</span>' : ''}${r.overtime_minutes > 0 ? ` <span class="badge blue">+${fmtDur(r.overtime_minutes)} OT</span>` : ''}`;
  const canEditTc = myCap('manage');
  const editBtn = (r) => canEditTc ? ` <button class="btn sm ghost" data-tcedit="${r.id}">${r.unscheduled ? '➕ Assign hours' : 'Adjust'}</button>` : '';
  // A duplicate/overlapping entry (two punches for one shift). Prevention should stop these forming,
  // but any already in the data get a badge + a Delete so a Manager/Admin can remove the redundant one.
  const dupBadge = (r) => r.duplicate ? ' <span class="badge out" title="Two time entries for the same shift — delete the redundant one.">⚠ duplicate</span>' : '';
  // Delete a time-clock entry (any shift) — for when a manager needs to remove a
  // mistaken punch. Manager/Admin only; always confirmed with a warning (can't be undone).
  const delBtn = (r) => canEditTc ? ` <button class="btn sm ghost" style="color:var(--out)" data-tcdel="${r.id}" data-name="${esc(r.name)}" data-in="${esc(r.clock_in || '')}" data-out="${esc(r.clock_out || '')}" data-open="${r.status === 'in' ? '1' : ''}" data-dup="${r.duplicate ? '1' : ''}" title="Delete this time entry (manager correction — cannot be undone)">🗑 Delete</button>` : '';
  // Colour chip for the role a person is scheduled as — same colours as the schedule.
  const tcJob = (job) => job ? ` <span class="tc-job" style="background:${jobColor(job).bg};border-color:${jobColor(job).bd}" title="${esc(job)}">${esc(job)}</span>` : '';
  // The scheduled shift block this punch belongs to (so each line says which shift it is).
  const shiftCell = (r) => r.block_start
    ? `<span class="mono" style="font-size:.85rem">${esc(to12h(r.block_start))}–${esc(to12h(r.block_end || r.block_start))}</span>`
    : (r.unscheduled ? '<span class="badge low" title="Clocked in without a scheduled shift">⚠ unscheduled</span>' : '<span style="color:var(--muted)">—</span>');
  // A punch time with its kind tag: (i) clock-in, (o) clock-out, (b) break start.
  const tcTag = (t, k) => `${esc(t)}<span style="color:var(--muted);font-size:.82em">(${k})</span>`;
  // Break column: each break's start time with (b) + "+N over", plus the live timer while on break now.
  const breakCell = (r) => {
    const parts = (r.break_times || []).map(b => `${tcTag(b.time, 'b')}${b.over > 0 ? ` <span style="color:var(--out);font-weight:600">+${b.over} over</span>` : ''}`);
    if (r.on_break) parts.push(`<span class="badge low" title="On a break now">☕ on break ${r.on_break_min || 0}m</span>`);
    return parts.length ? parts.join(' · ') : '<span style="color:var(--muted)">—</span>';
  };
  const photoIn = (r) => r.photo_in ? ` <button class="btn sm ghost tc-photo" data-punchphoto="${r.photo_in}" title="View clock-in photo">📷</button>` : '';
  const photoOut = (r) => r.photo_out ? ` <button class="btn sm ghost tc-photo" data-punchphoto="${r.photo_out}" title="View clock-out photo">📷</button>` : '';
  const autoFlag = (r) => (r.auto_closed || r.forced_out) ? ` <span class="tc-autoout" title="${r.auto_closed ? 'Auto clock-out — the staffer didn’t punch out, so the system closed it at their scheduled end' : 'Closed by a manager — the staffer didn’t punch out'}">⏱</span>` : '';
  const nameCell = (name, code, job, n, span) => `<td rowspan="${span}" class="tc-name"><strong>${esc(name)}</strong> <span class="mono" style="color:var(--muted);font-size:.75rem">${esc(code || '')}</span>${tcJob(job)}${n > 1 ? ` <span class="badge gray" title="${n} shifts today">${n} shifts</span>` : ''}</td>`;
  // One group per staffer, holding ALL their shift lines for the day together: a line for each punched
  // entry, PLUS a line for each scheduled block they haven't punched. So a split shift always shows both
  // shifts — even once they've clocked into one of them (the other stays visible as "Not clocked in").
  const _people = new Map();
  const ensurePerson = (uid, name, code, job) => {
    if (!_people.has(uid)) _people.set(uid, { user_id: uid, name, code, job, lines: [] });
    const g = _people.get(uid); if (job && !g.job) g.job = job; return g;
  };
  for (const r of data.entries) ensurePerson(r.user_id, r.name, r.employee_code, r.job).lines.push({ kind: 'entry', r, sort: r.block_start || r.clock_in_hhmm || '99:99' });
  for (const r of data.not_in) {
    const blocks = (r.blocks && r.blocks.length) ? r.blocks : [{ start: r.start_time, end: r.end_time }];
    const g = ensurePerson(r.user_id, r.name, r.employee_code, r.job);
    for (const b of blocks) g.lines.push({ kind: 'notin', person: r, block: b, sort: b.start || '99:99' });
  }
  const people = [..._people.values()];
  for (const g of people) g.lines.sort((a, b) => a.sort.localeCompare(b.sort));
  people.sort((a, b) => ((a.lines[0] && a.lines[0].sort) || '').localeCompare((b.lines[0] && b.lines[0].sort) || ''));
  // "Enter hours" per unpunched block — a manager records the staffer's actual clock in/out for THAT shift.
  const enterBtnFor = (person, b) => canEditTc ? ` <button class="btn sm" data-tcnew="${person.user_id}" data-name="${esc(person.name)}" data-start="${esc(b.start || '')}" data-end="${esc(b.end || '')}" title="Scheduled but not clocked in — enter their actual hours for this shift">➕ Enter hours</button>` : '';
  // "Recently deleted" — soft-deleted entries for this day, restorable for 30 days.
  const trashSection = (list) => (canEditTc && list && list.length) ? `
    <details class="tc-trash" style="margin:.7rem 0 .2rem"${S._tcTrashOpen ? ' open' : ''}>
      <summary style="cursor:pointer;color:var(--muted);font-weight:600">🗑 Recently deleted (${list.length}) <span style="font-weight:400">— restore within 30 days</span></summary>
      <div class="section" style="margin-top:.4rem"><div class="table-wrap"><table><thead><tr><th>Staff</th><th>Shift</th><th>Deleted</th><th></th></tr></thead><tbody>
        ${list.map(t => `<tr><td><strong>${esc(t.name)}</strong> <span class="mono" style="color:var(--muted);font-size:.72rem">${esc(t.code || '')}</span></td>
          <td class="mono" style="font-size:.85rem">${t.in ? esc(to12h(t.in)) : '—'}${t.out ? '–' + esc(to12h(t.out)) : ''}</td>
          <td class="sub" style="color:var(--muted);font-size:.78rem">${esc(t.when || '')}${t.deleted_by ? ` · by ${esc(t.deleted_by)}` : ''}</td>
          <td style="white-space:nowrap"><button class="btn sm" data-tcrestore="${t.id}">↺ Restore</button></td></tr>`).join('')}
      </tbody></table></div></div>
    </details>` : '';
  const bodyRows = people.map(g => {
    const n = g.lines.length;
    // Searchable key for the live name filter — every row of a person carries their
    // name + employee code (lowercased) and user id, so the filter shows/hides a whole
    // person together (name cell spans all their rows).
    const psearch = esc(((g.name || '') + ' ' + (g.code || '')).toLowerCase());
    const puid = g.user_id;
    return g.lines.map((ln, i) => {
      const nameTd = i === 0 ? nameCell(g.name, g.code, g.job, n, n) : '';
      if (ln.kind === 'entry') {
        const r = ln.r;
        return `<tr class="tc-row${i === 0 ? ' tc-grp' : ''}${r.unscheduled || r.carryover ? ' tc-unscheduled' : ''}" data-tcsearch="${psearch}" data-tcuid="${puid}">
    ${nameTd}
    <td>${shiftCell(r)}${r.carryover ? ` <span class="badge out" title="Still on the clock since a previous day — clock them out">⏱ ${fmtDay(r.work_date)}</span>` : ''}</td>
    <td>${r.clock_in ? tcTag(r.clock_in, 'i') : '—'}${photoIn(r)}</td>
    <td>${r.clock_out ? tcTag(r.clock_out, 'o') : '—'}${autoFlag(r)}${photoOut(r)}</td>
    <td>${fmtDur(r.worked_minutes)}${r.status === 'in' ? ' <span style="color:var(--muted)">so far</span>' : ''}</td>
    <td>${breakCell(r)}</td>
    <td>${statusChip(r)}${dupBadge(r)}${r.status === 'in' && canEditTc ? ` <button class="btn sm" data-tcout="${r.id}" title="Clock this person out — for when they forgot">Clock out</button>` : ''}${editBtn(r)}${delBtn(r)}</td></tr>`;
      }
      const b = ln.block;
      return `<tr class="task-unassigned tc-row${i === 0 ? ' tc-grp' : ''}" data-tcsearch="${psearch}" data-tcuid="${puid}">
    ${nameTd}
    <td><span class="mono" style="font-size:.85rem">${b.start ? esc(to12h(b.start)) + '–' + esc(to12h(b.end)) : '—'}</span></td>
    <td>—</td><td>—</td><td>—</td><td>—</td>
    <td><span class="badge low">Not clocked in</span>${enterBtnFor(ln.person, b)}</td></tr>`;
    }).join('');
  }).join('');
  const alertCards = alerts.alerts.length ? `<div class="tc-alerts">${alerts.alerts.map(a => `
    <div class="tc-alert"><span>⚠ ${esc(a.message)}</span><button class="btn sm ghost" data-resolve="${a.id}">Resolve</button></div>`).join('')}</div>` : '';
  const overruns = S.tcOverruns || [];
  const overrunCards = overruns.length ? `<div class="tc-overruns"><div class="tc-overruns-h">⏰ Still clocked in past their scheduled end</div>${overruns.map(o => `
    <div class="tc-overrun"><span class="tc-overrun-info"><strong>${esc(o.name)}</strong> — in since ${esc(o.clock_in)}, scheduled to ${esc(o.scheduled_end)}${o.extra_min ? ` <span class="badge blue">+${fmtDur(o.extra_min)} added</span>` : ''} · <strong>${fmtDur(o.over_minutes)}</strong> over · worked ${fmtDur(o.worked_minutes)}${o.decision !== 'approved' && o.auto_out_in != null ? ` · <span class="tc-autoout">⏲ auto clock-out in ${fmtDur(o.auto_out_in)}</span>` : ''}</span>
      ${o.decision === 'approved'
        ? '<span class="badge ok">Extra hours approved</span>'
        : `<span class="tc-overrun-acts"><button class="btn sm ok" data-ovapprove="${o.id}">Approve (keep working)</button><button class="btn sm ghost" data-ovextend="${o.id}" data-name="${esc(o.name)}">Add hours</button><button class="btn sm ghost" data-ovforce="${o.id}" data-name="${esc(o.name)}">Clock out now</button></span>`}
    </div>`).join('')}</div>` : '';
  const loc = data.location || {};
  const policyBar = myCap('manage') ? `<div class="tc-policy">
      <span class="tc-policy-h">⏲ Auto clock-out</span>
      <label class="tc-policy-tog"><input type="checkbox" id="cpAuto" ${loc.auto_clock_out ? 'checked' : ''}> Automatically clock out</label>
      <span class="tc-policy-grace">grace <input type="number" id="cpGrace" min="0" max="240" step="5" value="${loc.clock_out_grace_min != null ? loc.clock_out_grace_min : 30}"> min past the scheduled end</span>
      <button class="btn sm" id="cpSave">Save</button>
      <span class="tc-policy-note">Staff who don't clock out are auto-clocked-out at their scheduled end after this window, unless a manager/lead approves or adds hours.</span>
    </div>` : '';
  // Live name search — a locator for long rosters, so a manager can type a name and see
  // just that person instead of scanning the whole list. Shown when there's anyone to search.
  const tcSearchBar = people.length ? `<div class="sched-filters tc-search" style="margin:.1rem 0 .5rem">
      <label class="sched-filter-role" title="Jump to a staff member by name">🔎 <input type="search" id="tcNameSearch" placeholder="Search name…" value="${esc(S.tcSearch || '')}" autocomplete="off" style="width:11rem"></label>
      ${S.tcSearch ? '<button class="btn sm ghost" id="tcSearchClear" title="Clear name search">Clear</button>' : ''}
      <span class="sched-filter-total">Showing <strong id="tcShownCount">${people.length}</strong> of ${people.length} staff</span>
    </div>` : '';
  $('locBody').innerHTML = `
    <div class="row-between sched-head">
      <div class="week-nav"><button class="btn sm ghost" id="tcPrev">‹ Prev</button><button class="btn sm ghost" id="tcToday">Today</button><button class="btn sm ghost" id="tcNext">Next ›</button><input type="date" id="tcDatePick" class="wk-datepick" value="${data.date}" title="Jump to a date"></div>
      <div class="week-label">${wd} <strong>${fmtDay(data.date)}</strong>, ${data.date.slice(0, 4)}</div>
      <div style="display:flex;gap:.4rem">
        <button class="btn sm ghost" id="tcHistoryToggle" title="See who adjusted the time clock on this day">🕑 ${S.tcHistoryOpen ? 'Hide history' : 'Adjustment history'}</button>
        <a class="btn sm ghost" href="${shiftBoardUrl(loc.name)}" target="_blank" rel="noopener" title="Full-screen TV board of today's scheduled staff + clock/break status">📺 Shift Board (TV)</a>
        <a class="btn sm" href="/clock" target="_blank" rel="noopener">⏱ Open clock kiosk</a>
      </div>
    </div>
    ${S.tcHistoryOpen ? `<div class="section" style="margin:.2rem 0 .7rem;border:1px solid var(--line);border-radius:12px;padding:.7rem .9rem;background:var(--surface,#fff)">
      <h3 style="margin:0 0 .5rem;font-size:1rem">🕑 Adjustment history — ${wd} ${fmtDay(data.date)}</h3>
      <div id="tcHistoryBody"><p class="sub" style="color:var(--muted);margin:0">Loading…</p></div>
    </div>` : ''}
    <div class="tc-summary">
      <span class="badge ok">${sm.on_clock} on the clock</span>
      ${sm.on_break ? `<span class="badge low">☕ ${sm.on_break} on break</span>` : ''}
      <span class="badge gray">${sm.done} clocked out</span>
      <span class="badge ${sm.not_in ? 'low' : 'gray'}">${sm.not_in} not in</span>
      ${sm.short ? `<span class="badge out">${sm.short} left early</span>` : ''}
      ${sm.overtime ? `<span class="badge blue">${sm.overtime} in overtime</span>` : ''}
      ${sm.missed_out ? `<span class="badge low" title="Forgot to clock out — auto-closed at the scheduled end or closed by a manager. Review their hours.">⏱ ${sm.missed_out} forgot to clock out</span>` : ''}
    </div>
    ${policyBar}
    ${overrunCards}
    ${alertCards}
    ${tcSearchBar}
    <div class="table-wrap"><table class="tc-table"><thead><tr><th>Staff</th><th>Shift</th><th>Clocked in</th><th>Clocked out</th><th>Worked</th><th>Break</th><th>Status</th></tr></thead><tbody>
      ${bodyRows || '<tr><td colspan="7" class="empty">No one scheduled or clocked in for this day.</td></tr>'}
    </tbody></table></div>
    <p class="sub" style="color:var(--muted);margin-top:.7rem;font-size:.8rem">Staff clock in/out on the tablet kiosk (⏱). A short clock-out raises an alert here for follow-up.</p>
    ${trashSection(S.tcTrash)}
    ${breakSection(S.tcBreaks)}
    ${payrollSection(payroll)}`;
  const go = (iso) => { S.tcDate = iso; renderLocTimeClock(); };
  $('tcPrev').onclick = () => go(addDaysIso(data.date, -1));
  $('tcNext').onclick = () => go(addDaysIso(data.date, 1));
  $('tcToday').onclick = () => go(data.today || fmtLocalIso(new Date()));
  if ($('tcDatePick')) $('tcDatePick').onchange = (e) => { const v = e.target.value; if (/^\d{4}-\d{2}-\d{2}$/.test(v)) go(v); };
  if ($('tcHistoryToggle')) $('tcHistoryToggle').onclick = () => { S.tcHistoryOpen = !S.tcHistoryOpen; renderLocTimeClock(); };
  if (S.tcHistoryOpen) loadTcHistory(loc.id, data.date);
  // Live name search: hide staff whose name/code doesn't match, in the DOM (no re-fetch),
  // so focus and speed are kept. The query lives in S.tcSearch so it survives the board's
  // 20s auto-refresh re-render (which re-applies it below).
  const applyTcNameFilter = () => {
    const inp = $('tcNameSearch');
    const q = ((inp && inp.value) || '').trim().toLowerCase();
    S.tcSearch = q;
    const body = $('locBody'); if (!body) return;
    const shownIds = new Set();
    body.querySelectorAll('.tc-table tbody tr[data-tcsearch]').forEach(tr => {
      const match = !q || (tr.getAttribute('data-tcsearch') || '').includes(q);
      tr.style.display = match ? '' : 'none';
      if (match) shownIds.add(tr.getAttribute('data-tcuid'));
    });
    const cnt = $('tcShownCount'); if (cnt) cnt.textContent = shownIds.size;
    let note = $('tcNameEmpty');
    if (q && shownIds.size === 0) {
      if (!note) { const tb = body.querySelector('.tc-table tbody'); if (tb) { const tr = document.createElement('tr'); tr.id = 'tcNameEmpty'; tr.innerHTML = `<td colspan="7" class="empty">No staff match “${esc(q)}”.</td>`; tb.appendChild(tr); } }
      else note.querySelector('td').innerHTML = `No staff match “${esc(q)}”.`;
    } else if (note) note.remove();
  };
  if ($('tcNameSearch')) { $('tcNameSearch').oninput = applyTcNameFilter; applyTcNameFilter(); }
  if ($('tcSearchClear')) $('tcSearchClear').onclick = () => { const i = $('tcNameSearch'); if (i) i.value = ''; applyTcNameFilter(); if (i) i.focus(); };
  $('locBody').querySelectorAll('[data-punchphoto]').forEach(b => b.onclick = () => openPunchPhoto(b.dataset.punchphoto));
  $('locBody').querySelectorAll('[data-resolve]').forEach(b => b.onclick = async () => {
    try { await api('/timeclock/alerts/' + b.dataset.resolve + '/resolve', { method: 'POST' }); toast('Alert resolved'); renderLocTimeClock(); }
    catch (e) { toast(e.message, true); }
  });
  $('locBody').querySelectorAll('[data-tcedit]').forEach(b => b.onclick = () => {
    const r = data.entries.find(x => String(x.id) === String(b.dataset.tcedit));
    if (r) tcEntryModal(r);
  });
  $('locBody').querySelectorAll('[data-tcnew]').forEach(b => b.onclick = () => {
    tcNewEntryModal({ user_id: parseInt(b.dataset.tcnew, 10), name: b.dataset.name, start: b.dataset.start || '', end: b.dataset.end || '' });
  });
  $('locBody').querySelectorAll('[data-tcout]').forEach(b => b.onclick = () => {
    const r = data.entries.find(x => String(x.id) === String(b.dataset.tcout));
    if (r) tcClockOutModal(r, data.date === data.today);
  });
  $('locBody').querySelectorAll('[data-tcdel]').forEach(b => b.onclick = async () => {
    const span = b.dataset.in ? `${b.dataset.in}${b.dataset.out ? '–' + b.dataset.out : ''}` : '';
    const msg = `⚠ Delete this time entry${b.dataset.name ? ` for ${b.dataset.name}` : ''}${span ? ` (${span})` : ''}?\n\n`
      + `This removes the clocked shift and its breaks from the Time Clock and drops them from the day's hours. You can restore it for 30 days from “🗑 Recently deleted” below.`
      + (b.dataset.open === '1' ? `\n\n⚠ This person is still CLOCKED IN — deleting removes their in-progress shift.` : '')
      + (b.dataset.dup === '1' ? `\n\nThe other (kept) entry for this shift stays.` : '');
    if (!confirm(msg)) return;
    try { await api('/timeclock/entry/' + b.dataset.tcdel, { method: 'DELETE' }); S._tcTrashOpen = true; toast('Moved to Trash — restorable for 30 days'); renderLocTimeClock(); }
    catch (e) { toast(e.message, true); }
  });
  $('locBody').querySelectorAll('[data-tcrestore]').forEach(b => b.onclick = async () => {
    try { await api('/timeclock/trash/' + b.dataset.tcrestore + '/restore', { method: 'POST' }); toast('Entry restored ✓'); renderLocTimeClock(); }
    catch (e) { toast(e.message, true); }
  });
  $('locBody').querySelectorAll('[data-ovapprove]').forEach(b => b.onclick = async () => {
    try { await api('/timeclock/overrun/' + b.dataset.ovapprove + '/approve', { method: 'POST' }); toast('Extra hours approved'); renderLocTimeClock(); }
    catch (e) { toast(e.message, true); }
  });
  $('locBody').querySelectorAll('[data-ovforce]').forEach(b => b.onclick = async () => {
    if (!confirm(`Clock out ${b.dataset.name} now? They didn’t clock out — this ends their shift and is logged for timesheet review.`)) return;
    try { await api('/timeclock/overrun/' + b.dataset.ovforce + '/force-out', { method: 'POST' }); toast('Clocked out'); renderLocTimeClock(); }
    catch (e) { toast(e.message, true); }
  });
  $('locBody').querySelectorAll('[data-ovextend]').forEach(b => b.onclick = async () => {
    const h = prompt(`Add how many more hours for ${b.dataset.name}? (e.g. 1 or 0.5)`);
    if (h == null) return;
    const hours = parseFloat(h);
    if (!(hours > 0) || hours > 12) { toast('Enter a positive number of hours (up to 12).', true); return; }
    try { await api('/timeclock/overrun/' + b.dataset.ovextend + '/extend', { method: 'POST', body: JSON.stringify({ hours }) }); toast(`Added ${hours}h — they can keep working until then`); renderLocTimeClock(); }
    catch (e) { toast(e.message, true); }
  });
  if ($('cpSave')) $('cpSave').onclick = async () => {
    const grace = parseInt($('cpGrace').value, 10);
    if (!Number.isFinite(grace)) { toast('Enter a grace time in minutes.', true); return; }
    try { await api('/locations/' + S.locDetailId + '/clock-out', { method: 'PUT', body: JSON.stringify({ clock_out_grace_min: grace, auto_clock_out: $('cpAuto').checked }) }); toast('Auto clock-out settings saved'); renderLocTimeClock(); }
    catch (e) { toast(e.message, true); }
  };
  if (payroll) {
    if ($('prCsv')) $('prCsv').onclick = () => exportPayrollCSV(payroll);
    $('locBody').querySelectorAll('[data-payperiod]').forEach(b => b.onclick = () => { S.payPeriod = b.dataset.payperiod; renderLocTimeClock(); });
    $('locBody').querySelectorAll('[data-paynav]').forEach(b => b.onclick = () => payNav(parseInt(b.dataset.paynav, 10)));
    const otDay = (i) => payroll.ot_days[i];
    const loc = S.locDetailId, per = payRange(S.payPeriod, S.payAnchor);
    const q = (sel, fn) => $('locBody').querySelectorAll(sel).forEach(fn);
    q('[data-otappr]', b => b.onclick = () => openOtApproveModal(otDay(+b.dataset.otappr), payroll.can_edit_ot, loc, payroll.rules));
    q('[data-otrevoke]', b => b.onclick = async () => {
      const d = otDay(+b.dataset.otrevoke);
      try { await api('/timeclock/ot-approval', { method: 'PUT', body: JSON.stringify({ location_id: loc, user_id: d.user_id, work_date: d.work_date, approved: false }) }); toast('Overtime approval revoked'); renderLocTimeClock(); }
      catch (e) { toast(e.message, true); }
    });
    q('[data-otreject]', b => b.onclick = () => otRejectModal(otDay(+b.dataset.otreject), loc));
    q('[data-otesc]', b => b.onclick = () => otEscalateModal(otDay(+b.dataset.otesc), loc));
    q('[data-adjust]', b => b.onclick = () => { const [uid, date, mins] = b.dataset.adjust.split('|'); adjustModal(+uid, date, +mins, loc); });
    q('[data-apprtotal]', b => b.onclick = async () => {
      try { await api('/timeclock/approve-total', { method: 'POST', body: JSON.stringify({ location_id: loc, user_id: +b.dataset.apprtotal, period_kind: S.payPeriod, period_start: per.start, period_end: per.end }) }); toast('Total hours approved'); renderLocTimeClock(); }
      catch (e) { toast(e.message, true); }
    });
    q('[data-undototal]', b => b.onclick = async () => {
      try { await api('/timeclock/approve-total/undo', { method: 'POST', body: JSON.stringify({ location_id: loc, user_id: +b.dataset.undototal, period_kind: S.payPeriod, period_start: per.start }) }); toast('Approval undone'); renderLocTimeClock(); }
      catch (e) { toast(e.message, true); }
    });
    q('[data-msg]', b => b.onclick = () => quickMessageModal(+b.dataset.msg, b.dataset.msgname));
  }
  // Live-refresh the board so new clock-ins/outs appear without a manual reload.
  S._tcTimer = setTimeout(function tcTick() {
    if (!(S.section === 'locations' && S.locTab === 'timeclock' && S.locDetailId)) return; // left the board → stop
    if ($('modalHost') && $('modalHost').innerHTML) { S._tcTimer = setTimeout(tcTick, 20000); return; } // a dialog is open → wait
    if (document.activeElement && ['tcNameSearch', 'tcDatePick'].includes(document.activeElement.id)) { S._tcTimer = setTimeout(tcTick, 20000); return; } // mid-search / picking a date → don't steal focus
    renderLocTimeClock();   // re-render (and reschedule its own timer)
  }, 20000);
}

// Turn one audit-trail row into a plain-language description of the change made.
function tcHistoryPhrase(e) {
  const who = e.staff_name ? `<strong>${esc(e.staff_name)}</strong>` : 'a staffer';
  const d = e.detail || {};
  const hrs = (m) => { m = Math.max(0, Math.round(m || 0)); return m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? ' ' + (m % 60) + 'm' : ''}` : `${m}m`; };
  const span = (a, b) => `${esc(a)}${b ? '–' + esc(b) : ''}`;
  let txt;
  switch (e.action) {
    case 'time_adjust': txt = `set ${who}'s hours to <strong>${hrs(d.adjusted_minutes)}</strong>`; break;
    case 'time_adjust_clear': txt = `cleared the hours adjustment on ${who} (back to clocked)`; break;
    case 'time_entry_edit': {
      const p = [];
      if (d.assigned_hours) p.push(`scheduled ${esc(String(d.assigned_hours).replace('-', '–'))}`);
      if (d.clock_in != null) p.push(`clock-in ${esc(d.clock_in)}`);
      if (d.clock_out !== undefined) p.push(`clock-out ${d.clock_out ? esc(d.clock_out) : '—'}`);
      txt = `edited ${who}'s entry${p.length ? ` (${p.join(', ')})` : ''}`; break;
    }
    case 'time_entry_create': txt = `added a time entry for ${who}${d.clock_in ? ` (${span(d.clock_in, d.clock_out)})` : ''}`; break;
    case 'time_entry_delete': txt = `deleted ${who}'s time entry`; break;
    case 'time_entry_restore': txt = `restored ${who}'s deleted time entry`; break;
    case 'break_record_add': txt = `recorded a ${d.minutes || 0}-min break for ${who}${d.start ? ` (${span(d.start, d.end)})` : ''}`; break;
    case 'break_record_edit': txt = `edited a break on ${who} (${d.minutes || 0} min)`; break;
    case 'break_record_remove': txt = `removed a break on ${who}`; break;
    case 'shift_break_add': txt = `added a scheduled break for ${who}${d.start_time ? ` at ${esc(d.start_time)}` : ''}`; break;
    case 'shift_break_remove': txt = `removed a scheduled break for ${who}${d.start_time ? ` at ${esc(d.start_time)}` : ''}`; break;
    case 'ot_approve': txt = `approved overtime for ${who}`; break;
    case 'ot_reject': txt = `rejected overtime for ${who}`; break;
    case 'ot_revoke': txt = `revoked an overtime approval for ${who}`; break;
    case 'overrun_approved': txt = `approved extra hours for ${who} (kept working past shift end)`; break;
    case 'overrun_forced_out': txt = `clocked ${who} out (declined extra hours)`; break;
    case 'overrun_extended': txt = `added ${hrs(d.added_minutes)} to ${who}'s shift`; break;
    default: txt = `changed ${who}'s time entry`;
  }
  if (d && d.note) txt += ` — <em style="color:var(--muted)">“${esc(d.note)}”</em>`;
  else if (d && d.reason) txt += ` — <em style="color:var(--muted)">“${esc(d.reason)}”</em>`;
  return txt;
}

// Load + render the day's Time Clock change history (who adjusted what) into the board panel.
async function loadTcHistory(locId, date) {
  const host = $('tcHistoryBody'); if (!host) return;
  try {
    const d = await api(`/timeclock/audit?location_id=${locId}&date=${encodeURIComponent(date)}`);
    const items = d.entries || [];
    if (!items.length) { host.innerHTML = '<p class="sub" style="color:var(--muted);margin:0">No time-clock changes recorded for this day.</p>'; return; }
    host.innerHTML = `<ul style="list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:.35rem">
      ${items.map(e => `<li style="font-size:.86rem;line-height:1.35">
        <span style="color:var(--muted);white-space:nowrap">${esc(e.when)}</span> · <strong>${esc(e.actor_name)}</strong>${e.actor_role ? ` <span class="badge gray" style="font-size:.66rem">${esc(roleLabel(e.actor_role))}</span>` : ''} ${tcHistoryPhrase(e)}
      </li>`).join('')}
    </ul>
    <p class="sub" style="color:var(--muted);margin:.5rem 0 0;font-size:.74rem">${items.length} change${items.length === 1 ? '' : 's'} on this day · who made each edit, from the audit trail.</p>`;
  } catch (err) {
    host.innerHTML = `<p class="sub" style="color:var(--out);margin:0">Couldn’t load the history: ${esc(err.message || 'error')}</p>`;
  }
}

// Bi-weekly pay periods are two Sat–Fri weeks, anchored to a fixed Saturday
// epoch so the same 14-day cycle always groups together (doesn't drift with the
// viewing date). Must match the backend (periodRange in routes/timeclock.js).
const BIWEEKLY_EPOCH = '2024-01-06'; // a Saturday
function biweeklyRange(anchor) {
  const ws = weekStartOf(anchor);
  const weeks = Math.round((new Date(ws + 'T00:00:00') - new Date(BIWEEKLY_EPOCH + 'T00:00:00')) / (7 * 86400000));
  const start = (weeks % 2 === 0) ? ws : addDaysIso(ws, -7);
  return { start, end: addDaysIso(start, 13) };
}
// Daily / weekly / bi-weekly / monthly period → { start, end, label }.
function payRange(period, anchor) {
  const p2 = (n) => String(n).padStart(2, '0');
  if (period === 'daily') {
    return { start: anchor, end: anchor, label: `${WD[(new Date(anchor + 'T00:00:00').getDay() + 6) % 7]} ${fmtDay(anchor)}, ${anchor.slice(0, 4)}` };
  }
  if (period === 'monthly') {
    const d = new Date(anchor + 'T00:00:00');
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0);
    return { start: `${d.getFullYear()}-${p2(d.getMonth() + 1)}-01`, end: `${last.getFullYear()}-${p2(last.getMonth() + 1)}-${p2(last.getDate())}`, label: `${MON[d.getMonth()]} ${d.getFullYear()}` };
  }
  if (period === 'biweekly') {
    const { start, end } = biweeklyRange(anchor);
    return { start, end, label: `${fmtDay(start)} – ${fmtDay(end)}, ${end.slice(0, 4)}` };
  }
  const start = weekStartOf(anchor), end = addDaysIso(start, 6);
  return { start, end, label: `${fmtDay(start)} – ${fmtDay(end)}, ${end.slice(0, 4)}` };
}
function payNav(dir) {
  if (S.payPeriod === 'daily') S.payAnchor = addDaysIso(S.payAnchor, dir);
  else if (S.payPeriod === 'monthly') { const d = new Date(S.payAnchor + 'T00:00:00'); d.setMonth(d.getMonth() + dir); S.payAnchor = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`; }
  else S.payAnchor = addDaysIso(S.payAnchor, dir * (S.payPeriod === 'biweekly' ? 14 : 7));
  renderLocTimeClock();
}
function openOtApproveModal(d, canEdit, locId, rules) {
  if (!d) return;
  const fields = [{ key: 'note', label: `Approval note — ${d.name}, ${fmtDay(d.work_date)} (worked ${fmtDur(d.worked_minutes)})`, value: d.note || '', placeholder: 'e.g. Covered a late call-out — approved' }];
  if (canEdit) {
    fields.push({ key: 'ot_minutes', label: `Overtime minutes (${rules.ot_mult}× · worked ${d.computed_ot_minutes})`, type: 'number', value: d.ot_minutes });
    if (d.computed_dt_minutes > 0) fields.push({ key: 'dt_minutes', label: `Double-time minutes (${rules.dt_mult}× · worked ${d.computed_dt_minutes})`, type: 'number', value: d.dt_minutes });
  }
  modal(`Approve overtime`, fields, async (vals) => {
    const body = { location_id: locId, user_id: d.user_id, work_date: d.work_date, approved: true, note: vals.note };
    if (canEdit) { body.ot_minutes = vals.ot_minutes; if (vals.dt_minutes !== undefined) body.dt_minutes = vals.dt_minutes; }
    await api('/timeclock/ot-approval', { method: 'PUT', body: JSON.stringify(body) });
    toast('Overtime approved'); renderLocTimeClock();
  }, d.approved ? 'Save' : 'Approve');
}

// Break-reminder audit archive for the day — proof staff were alerted to breaks.
function breakSection(reminders) {
  const list = reminders || [];
  if (!list.length) return '';
  return `<div class="section" style="margin-top:1rem">
    <h3 style="margin:0 0 .2rem">☕ Break reminders <span style="font-weight:400;color:var(--muted);font-size:.85rem">— alerts sent to staff 10 min before their break</span></h3>
    <p class="sub" style="color:var(--muted);margin:0 0 .5rem;font-size:.8rem">Kept for audit — each row is an alert the staff member received; "Acknowledged" means they tapped ✓ On it.</p>
    <div class="table-wrap"><table><thead><tr><th>Staff</th><th>Break at</th><th>Reminder sent</th><th>Acknowledged</th></tr></thead><tbody>
      ${list.map(r => `<tr>
        <td><strong>${esc(r.name)}</strong> <span class="mono" style="color:var(--muted);font-size:.75rem">${esc(r.employee_code || '')}</span></td>
        <td>${esc(r.break_time)}</td>
        <td>${esc(r.sent_at || '—')}</td>
        <td>${r.acknowledged_at ? `<span class="badge ok">✓ ${esc(r.acknowledged_at)}</span>` : '<span class="badge gray">not yet</span>'}</td>
      </tr>`).join('')}
    </tbody></table></div>
  </div>`;
}

function payrollSection(pr) {
  if (!pr) return '';
  const R = pr.rules, t = pr.totals;
  const period = S.payPeriod || 'biweekly';
  const pill = (k, l) => `<button class="btn sm ${period === k ? '' : 'ghost'}" data-payperiod="${k}">${l}</button>`;
  const otc = (h, pend) => `${h ? `<strong style="color:#b4630b">${h}</strong>` : '0'}${pend ? ` <span class="badge out" title="pending approval">+${pend}?</span>` : ''}`;
  const lateCell = (s) => s.late_days ? `<span class="badge low" title="${fmtDur(s.late_minutes)} late total">${s.late_days}d</span>` : '—';
  const shortCell = (s) => s.short_days ? `<span class="badge out">${s.short_days}d</span>` : '—';
  const leaveCell = (s) => { const paid = Math.round(((s.sick_hours || 0) + (s.vacation_hours || 0)) * 10) / 10; const unpaid = Math.round((s.leave_hours || 0) * 10) / 10; if (!paid && !unpaid) return '—'; return `<span class="badge blue" title="Paid Sick Leave ${s.sick_hours || 0}h · PTO ${s.vacation_hours || 0}h · Unpaid Time Off ${s.leave_hours || 0}h (not paid)">${paid}h${unpaid ? ` <span style="color:var(--muted)">+${unpaid}h unpaid</span>` : ''}</span>`; };
  const leaveTotal = Math.round((((t.sick_hours || 0) + (t.vacation_hours || 0) + (t.leave_hours || 0))) * 10) / 10;
  const rows = pr.staff.map(s => `<tr>
    <td><strong>${esc(s.name)}</strong> <span class="mono" style="color:var(--muted);font-size:.72rem">${esc(s.employee_code || '')}</span></td>
    <td class="num">${s.scheduled_hours}</td><td class="num">${s.total_hours}</td>
    <td>${lateCell(s)}</td><td>${shortCell(s)}</td>
    <td class="num">${otc(s.ot_hours, s.ot_pending_hours)}</td>
    <td class="num">${leaveCell(s)}</td>
    <td class="num">${s.gross_pay != null ? money(s.gross_pay) : '—'}</td>
    <td style="white-space:nowrap">${s.approved
      ? `<span class="badge ok" title="approved by ${esc(s.approved_by || '')}">✓</span> <button class="btn sm ghost" data-undototal="${s.user_id}">Undo</button>`
      : `<button class="btn sm" data-apprtotal="${s.user_id}">✓ Approve</button>`}
      <button class="btn sm ghost" data-msg="${s.user_id}" data-msgname="${esc(s.name)}" title="Message ${esc(s.name)}">✉</button></td>
  </tr>`).join('');
  // Flagged days to review (late / short / overtime).
  const flagged = [];
  pr.staff.forEach(s => (s.days || []).forEach(d => { if (d.late_min > 0 || d.short_min > 0 || d.ot_min > 0) flagged.push(Object.assign({ user_id: s.user_id, name: s.name }, d)); }));
  flagged.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
  const otMap = {}; pr.ot_days.forEach((o, i) => otMap[o.user_id + '|' + o.work_date] = i);
  const flagRows = flagged.map(d => {
    const flags = [
      d.late_min > 0 ? `<span class="badge low">${fmtDur(d.late_min)} late</span>` : '',
      d.short_min > 0 ? `<span class="badge out">${fmtDur(d.short_min)} short</span>` : '',
      d.ot_min > 0 ? `<span class="badge blue">${fmtDur(d.ot_min)} OT</span>` : '',
    ].filter(Boolean).join(' ');
    const i = otMap[d.user_id + '|' + d.date];
    let otAction = '';
    if (d.ot_min > 0) {
      if (d.ot_status === 'approved') otAction = `<span class="badge ok">✓ OT</span> <button class="btn sm ghost" data-otrevoke="${i}">Revoke</button>`;
      else if (d.ot_status === 'rejected') otAction = `<span class="badge gray">OT declined</span> <button class="btn sm" data-otappr="${i}">Approve</button>`;
      else if (d.ot_status === 'escalated') otAction = pr.is_leadership
        ? `<span class="badge low">escalated</span> <button class="btn sm" data-otappr="${i}">Approve</button> <button class="btn sm ghost" data-otreject="${i}">Reject</button>`
        : `<span class="badge low">escalated ⏳</span>`;
      else otAction = `<button class="btn sm" data-otappr="${i}">Approve</button> <button class="btn sm ghost" data-otreject="${i}">Reject</button>${pr.is_leadership ? '' : ` <button class="btn sm ghost" data-otesc="${i}">Escalate</button>`}`;
    }
    return `<tr>
      <td><strong>${esc(d.name)}</strong></td><td>${fmtDay(d.date)}</td>
      <td class="num">${d.scheduled_min ? fmtDur(d.scheduled_min) : '—'}</td>
      <td class="num">${fmtDur(d.effective_min)}${d.adjusted ? ' <span class="badge gray" title="manager rounded">adj</span>' : ''}</td>
      <td>${flags || '—'}</td>
      <td style="white-space:nowrap">${otAction}<button class="btn sm ghost" data-adjust="${d.user_id}|${d.date}|${d.effective_min}" title="Round the day's hours">Round</button></td>
    </tr>`;
  }).join('');
  return `<div class="section" style="margin-top:1.5rem">
    <div class="row-between"><h3 style="margin:0">Timesheet</h3>${pr.staff.length ? '<button class="btn sm" id="prCsv">⬇ CSV</button>' : ''}</div>
    <div class="row-between" style="margin:.5rem 0 .3rem;flex-wrap:wrap;gap:.5rem">
      <div style="display:flex;gap:.35rem">${pill('daily', 'Daily')}${pill('weekly', 'Weekly')}${pill('biweekly', 'Bi-weekly')}${pill('monthly', 'Monthly')}</div>
      <div class="week-nav"><button class="btn sm ghost" data-paynav="-1">‹ Prev</button><span class="week-label" style="margin:0 .4rem">${payRange(period, S.payAnchor).label}</span><button class="btn sm ghost" data-paynav="1">Next ›</button></div>
    </div>
    <p class="sub" style="color:var(--muted);margin:.1rem 0 .7rem;font-size:.8rem">Scheduled vs clocked. <span class="badge low">late</span> &gt;${R.late_grace_min}m past start · <span class="badge out">short</span> under scheduled · <span class="badge blue">OT</span> ${R.ot_mult}× after ${R.ot_after_h}h/day (counts on pay once approved). “Round” a day up; “✓ Approve” signs off the ${period} total.</p>
    <div class="table-wrap"><table><thead><tr><th>Staff</th><th class="num">Sched</th><th class="num">Worked</th><th>Late</th><th>Short</th><th class="num">OT</th><th class="num" title="Paid leave (Paid Sick Leave + PTO) shown; Unpaid Time Off listed separately and not paid">Leave</th><th class="num">Gross</th><th>Approve total</th></tr></thead><tbody>
      ${rows || '<tr><td colspan="9" class="empty">No completed shifts clocked in this period.</td></tr>'}
      ${pr.staff.length ? `<tr style="font-weight:700;background:#fafafa"><td>Total · ${t.staff} staff</td><td class="num">${t.scheduled_hours}</td><td class="num">${t.total_hours}</td><td colspan="2">${t.late_minutes ? fmtDur(t.late_minutes) + ' late' : ''}</td><td class="num">${t.ot_hours}${t.ot_pending_hours ? ` <span class="badge out">+${t.ot_pending_hours}?</span>` : ''}</td><td class="num">${leaveTotal ? leaveTotal + 'h' : '—'}</td><td class="num">${t.gross_pay != null ? money(t.gross_pay) : '—'}</td><td></td></tr>` : ''}
    </tbody></table></div>
    ${flagged.length ? `<div style="margin-top:1.1rem">
      <h4 style="margin:0 0 .4rem">Days to review <span class="badge out">${flagged.length}</span></h4>
      <div class="table-wrap"><table><thead><tr><th>Staff</th><th>Day</th><th class="num">Sched</th><th class="num">Worked</th><th>Flags</th><th>Overtime · round</th></tr></thead><tbody>${flagRows}</tbody></table></div>
    </div>` : ''}
  </div>`;
}

// Round a day's worked hours up (or down) — feeds the approved total + OT.
function adjustModal(userId, date, curMin, locId) {
  modal(`Round hours — ${fmtDay(date)}`, [
    { key: 'hours', label: `Approved hours (worked ${fmtDur(curMin)})`, type: 'number', value: round2(curMin / 60), step: '0.25' },
    { key: 'note', label: 'Note (optional)', value: '' },
  ], async (vals) => {
    const mins = Math.round(parseFloat(vals.hours || 0) * 60);
    await api('/timeclock/adjust', { method: 'PUT', body: JSON.stringify({ location_id: locId, user_id: userId, work_date: date, adjusted_minutes: mins, note: vals.note }) });
    toast('Hours rounded'); renderLocTimeClock();
  }, 'Save');
}
function otRejectModal(d, locId) {
  modal('Decline overtime', [{ key: 'note', label: `Reason — ${d.name}, ${fmtDay(d.work_date)} (OT ${fmtDur(d.ot_minutes)})`, value: '' }], async (vals) => {
    await api('/timeclock/ot-approval', { method: 'PUT', body: JSON.stringify({ location_id: locId, user_id: d.user_id, work_date: d.work_date, reject: true, note: vals.note }) });
    toast('Overtime declined'); renderLocTimeClock();
  }, 'Decline');
}
function otEscalateModal(d, locId) {
  modal('Request approval from leadership', [{ key: 'note', label: `Note — ${d.name}, ${fmtDay(d.work_date)} (OT ${fmtDur(d.ot_minutes)})`, value: '', placeholder: 'Why this overtime should be approved' }], async (vals) => {
    await api('/timeclock/ot-escalate', { method: 'POST', body: JSON.stringify({ location_id: locId, user_id: d.user_id, work_date: d.work_date, note: vals.note }) });
    toast('Sent to Owner / GM / Admin'); renderLocTimeClock();
  }, 'Send request');
}
function quickMessageModal(userId, name) {
  modal(`Message ${name}`, [
    { key: 'subject', label: 'Subject', value: '', placeholder: 'e.g. About your hours' },
    { key: 'body', label: 'Message', value: '', placeholder: 'Ask about a late start or overtime…' },
  ], async (vals) => {
    if (!vals.body.trim()) throw new Error('Write a message first.');
    const r = await api('/messages', { method: 'POST', body: JSON.stringify({ recipient_ids: [userId], subject: vals.subject, body: vals.body }) });
    toast(`Message sent to ${r.recipients} recipient`);
  }, 'Send');
}

// ── My Hours (self-view): the signed-in person's own timesheet ────────────────
function hoursNavMgmt(dir) {
  const d = new Date(S.hoursAnchor + 'T00:00:00');
  if (S.hoursKind === 'daily') d.setDate(d.getDate() + dir);
  else if (S.hoursKind === 'monthly') d.setMonth(d.getMonth() + dir);
  else d.setDate(d.getDate() + dir * (S.hoursKind === 'biweekly' ? 14 : 7));
  S.hoursAnchor = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  renderMyHoursMgmt();
}
async function renderMyHoursMgmt() {
  if (!S.hoursAnchor) S.hoursAnchor = fmtLocalIso(new Date());
  let d;
  try { d = await api(`/timeclock/my-hours?kind=${S.hoursKind}&anchor=${S.hoursAnchor}`); } catch (e) { $('view').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  // Smart default on first open: start Daily, but widen to Weekly / Bi-weekly when older days still
  // need sign-off, so nothing outstanding stays hidden. Periods are calendar-aligned, so when we
  // widen we also anchor to the oldest unconfirmed day — that guarantees the backlog is in view
  // (today is one "Next ›" away). Once the staffer picks a view, we respect it.
  if (S._hoursAuto) {
    const w = d.signoff_window || { pending: 0, span_days: 0, oldest: null };
    const want = w.pending <= 1 ? 'daily' : (w.span_days <= 7 ? 'weekly' : 'biweekly');
    S._hoursAuto = false;
    if (want !== S.hoursKind || (want !== 'daily' && w.oldest && w.oldest !== S.hoursAnchor)) {
      S.hoursKind = want;
      if (want !== 'daily' && w.oldest) S.hoursAnchor = w.oldest;
      return renderMyHoursMgmt();
    }
  }
  // One-time worked-hours acknowledgment status (gates the daily Confirm below).
  try { S._hoursAck = await api('/timeclock/my-hours/ack'); } catch { S._hoursAck = null; }
  const ack = S._hoursAck, needsAck = !!(ack && !ack.signed);
  const t = d.totals;
  const pill = (k, l) => `<button class="btn sm ${S.hoursKind === k ? '' : 'ghost'}" data-hk="${k}">${l}</button>`;
  // End-of-day sign-off: each completed day shows its review state + Confirm / Report-issue controls.
  const reviewCell = (x) => {
    const confirmBtn = `<button class="btn sm" data-confirm-day="${x.date}">✓ Confirm</button>`;
    const reportBtn = `<button class="btn sm ghost" data-dispute-day="${x.date}">Report issue</button>`;
    if (x.review_status === 'confirmed') return `<span class="badge ok">✓ Confirmed</span> <button class="btn sm ghost" data-dispute-day="${x.date}" title="Report a problem after all">Report</button>`;
    if (x.review_status === 'disputed') return `<span class="badge out">⚠ Reported to manager</span> ${confirmBtn}`;
    return `${confirmBtn} ${reportBtn}`;
  };
  // Each day lists its individual shift(s) — clock in → clock out, location, worked, any late — so a
  // split shift or a second job that day shows as separate lines under the date.
  const shiftLines = (x) => {
    const es = x.entries || [];
    if (!es.length) return '';
    return `<div style="margin-top:.25rem;display:flex;flex-direction:column;gap:.15rem">${es.map(e => `<div class="mono" style="font-size:.72rem;color:var(--muted)">${esc(e.clock_in || '?')}–${esc(e.clock_out || '?')}${e.location ? ` · ${esc(shortLoc(e.location))}` : ''}${e.worked_min ? ` <span style="opacity:.85">(${fmtDur(e.worked_min)})</span>` : ''}${e.late_min > 0 ? ` <span style="color:var(--warn,#b45309)">⏰${fmtDur(e.late_min)}</span>` : ''}${e.disputed ? ' <span style="color:var(--danger,#dc2626)">⚠</span>' : (e.confirmed ? ' <span style="color:var(--ok,#16a34a)">✓</span>' : '')}</div>`).join('')}</div>`;
  };
  const rows = (d.days || []).map(x => {
    const flags = [
      x.late_min > 0 ? `<span class="badge low">⏰ ${fmtDur(x.late_min)} late</span>` : '',
      x.ot_min > 0 ? `<span class="badge blue">+${fmtDur(x.ot_min)} OT${x.ot_status === 'approved' ? ' ✓' : (x.ot_status === 'pending' || x.ot_status === 'escalated') ? ' ⏳' : ''}</span>` : '',
      x.dt_min > 0 ? `<span class="badge out" title="Double-time — hours past 12 that day, paid 2×">+${fmtDur(x.dt_min)} DT</span>` : '',
      x.short_min > 0 ? `<span class="badge out">${fmtDur(x.short_min)} short</span>` : '',
    ].filter(Boolean).join(' ');
    const nShifts = (x.entries || []).length;
    const detailLink = nShifts ? `<div style="margin-top:.2rem"><a href="#" data-daydetail="${x.date}" style="font-size:.72rem">🔍 View shift &amp; break details</a></div>` : '';
    return `<tr><td><div>${WD[(new Date(x.date + 'T00:00:00').getDay() + 6) % 7]} ${fmtDay(x.date)}${nShifts > 1 ? ` <span class="badge" style="font-size:.6rem">${nShifts} shifts</span>` : ''}</div>${shiftLines(x)}${detailLink}</td><td class="num">${x.scheduled_min ? fmtDur(x.scheduled_min) : '—'}</td><td class="num"><strong>${fmtDur(x.effective_min)}</strong>${x.adjusted ? ' <span class="mono" style="color:var(--muted)">adj</span>' : ''}</td><td>${flags || '—'}</td><td>${reviewCell(x)}</td></tr>`;
  }).join('');
  const pending = d.signoff && d.signoff.pending || 0;
  const backlog = (d.signoff_window && d.signoff_window.pending) || 0;   // across the last ~30 days
  const moreOutside = Math.max(0, backlog - pending);                     // pending days not in this period
  $('view').innerHTML = `
    <div class="overview-hero"><h2>My Hours</h2><p>Your clocked hours, overtime and any late starts.</p></div>
    <div class="row-between" style="margin:.2rem 0 .6rem;flex-wrap:wrap;gap:.5rem">
      <div style="display:flex;gap:.35rem">${pill('daily', 'Daily')}${pill('weekly', 'Weekly')}${pill('biweekly', 'Bi-weekly')}${pill('monthly', 'Monthly')}</div>
      <div class="week-nav"><button class="btn sm ghost" data-hnav="-1">‹ Prev</button><span class="week-label" style="margin:0 .4rem">${esc(payRange(S.hoursKind, S.hoursAnchor).label)}</span><button class="btn sm ghost" data-hnav="1">Next ›</button></div>
    </div>
    <div class="kpis">
      <div class="card"><div class="label">Scheduled</div><div class="value">${t.scheduled_hours}h</div></div>
      <div class="card"><div class="label">Worked</div><div class="value">${t.total_hours}h</div></div>
      <div class="card"><div class="label" title="Hours in the 8–12h/day band, paid 1.5×">Overtime</div><div class="value">${t.ot_hours}h${t.ot_pending_hours ? ` <span class="mono" style="color:var(--muted);font-size:.7rem">+${t.ot_pending_hours}?</span>` : ''}</div></div>
      <div class="card"><div class="label" title="Hours past 12/day, paid 2×">Double-time</div><div class="value">${t.dt_hours || 0}h${t.dt_pending_hours ? ` <span class="mono" style="color:var(--muted);font-size:.7rem">+${t.dt_pending_hours}?</span>` : ''}</div></div>
      <div class="card"><div class="label">Late days</div><div class="value ${t.late_days ? 'warn' : ''}">${t.late_days}</div></div>
    </div>
    ${needsAck ? `<div style="margin:.2rem 0 .6rem;padding:.7rem .9rem;border-radius:10px;background:var(--gold-soft,#fef3c7);color:var(--gold-strong,#92400e);display:flex;gap:.6rem;align-items:center;justify-content:space-between;flex-wrap:wrap"><span style="font-weight:600">✍️ One-time step: please read &amp; sign the <b>Worked-Hours Acknowledgment</b> before you can confirm your hours.</span><button class="btn sm" data-ack-open>Read &amp; sign</button></div>`
      : (ack ? `<p class="sub" style="margin:.1rem 0 .5rem;color:var(--ok,#16a34a)">✓ You signed the Worked-Hours Acknowledgment${ack.signed_at ? ` on ${esc(new Date(ack.signed_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }))}` : ''}. <a href="#" data-ack-view>View your signed form</a></p>` : '')}
    ${pending ? `<div style="margin:.2rem 0 .6rem;padding:.6rem .8rem;border-radius:10px;background:var(--gold-soft,#fef3c7);color:var(--gold-strong,#92400e);font-weight:600">⏱️ Please review &amp; confirm your worked hours — ${pending} day${pending === 1 ? '' : 's'} still need${pending === 1 ? 's' : ''} your sign-off. Check each day and tap <b>Confirm</b>, or <b>Report issue</b> if anything’s wrong.${moreOutside ? ` <span style="font-weight:500">(${moreOutside} more outside this period — use <b>‹ Prev</b> / <b>Next ›</b> to review them.)</span>` : ''}</div>`
      : (moreOutside ? `<div style="margin:.2rem 0 .6rem;padding:.6rem .8rem;border-radius:10px;background:var(--gold-soft,#fef3c7);color:var(--gold-strong,#92400e);font-weight:600">⏱️ You have ${moreOutside} day${moreOutside === 1 ? '' : 's'} in other periods still needing sign-off — use <b>‹ Prev</b> / <b>Next ›</b> to find and confirm them.</div>` : '')}
    ${d.approved ? `<p class="sub" style="color:var(--ok,#16a34a);font-weight:600">✓ Total approved${d.approved_by ? ` by ${esc(d.approved_by)}` : ''}</p>` : ''}
    <div class="section" style="margin-top:.8rem"><div class="table-wrap"><table><thead><tr><th>Day</th><th class="num">Scheduled</th><th class="num">Worked</th><th>Notes</th><th>Review</th></tr></thead><tbody>${rows || '<tr><td colspan="5" class="empty">No clocked hours this period.</td></tr>'}</tbody></table></div></div>`;
  $('view').querySelectorAll('[data-hk]').forEach(b => b.onclick = () => { S.hoursKind = b.dataset.hk; renderMyHoursMgmt(); });
  $('view').querySelectorAll('[data-hnav]').forEach(b => b.onclick = () => hoursNavMgmt(+b.dataset.hnav));
  $('view').querySelectorAll('[data-daydetail]').forEach(a => a.onclick = (e) => { e.preventDefault(); const day = (d.days || []).find(x => x.date === a.dataset.daydetail); if (day) myHoursDayDetail(day); });
  const ackOpenBtn = $('view').querySelector('[data-ack-open]');
  if (ackOpenBtn) ackOpenBtn.onclick = () => openHoursAckModal(S._hoursAck, renderMyHoursMgmt);
  const ackViewLink = $('view').querySelector('[data-ack-view]');
  if (ackViewLink) ackViewLink.onclick = (e) => { e.preventDefault(); viewMySignedAck(); };
  $('view').querySelectorAll('[data-confirm-day]').forEach(b => b.onclick = async () => {
    // Must sign the one-time acknowledgment before the first confirm.
    if (S._hoursAck && !S._hoursAck.signed) { openHoursAckModal(S._hoursAck, renderMyHoursMgmt); return; }
    try { await api('/timeclock/my-hours/confirm', { method: 'POST', body: JSON.stringify({ date: b.dataset.confirmDay }) }); toast('Hours confirmed ✓'); renderMyHoursMgmt(); }
    catch (e) { if (/acknowledg/i.test(e.message)) openHoursAckModal(S._hoursAck, renderMyHoursMgmt); else toast(e.message, true); }
  });
  $('view').querySelectorAll('[data-dispute-day]').forEach(b => b.onclick = async () => {
    const note = prompt(`What looks wrong with your hours for ${b.dataset.disputeDay}? (optional)\nYour manager / shift lead will review and correct it.`);
    if (note === null) return;   // cancelled
    try { await api('/timeclock/my-hours/dispute', { method: 'POST', body: JSON.stringify({ date: b.dataset.disputeDay, note }) }); toast('Sent to your manager to review'); renderMyHoursMgmt(); }
    catch (e) { toast(e.message, true); }
  });
}

// My Hours — per-day shift detail popup: each shift's clock-in / clock-out and the breaks taken,
// so a staffer can review the full picture before confirming the day's worked hours.
function myHoursDayDetail(x) {
  const host = $('modalHost');
  const wd = WD[(new Date(x.date + 'T00:00:00').getDay() + 6) % 7];
  const es = x.entries || [];
  const blocks = es.length ? es.map((e, i) => {
    const breaks = (e.breaks || []).length
      ? `<div style="margin-top:.4rem;display:flex;flex-wrap:wrap;gap:.3rem;align-items:center"><span class="sub" style="color:var(--muted);font-size:.8rem">Breaks:</span>${e.breaks.map(b => `<span class="badge gray" style="font-size:.8rem">☕ ${esc(b.out)}–${esc(b.in)} <span style="opacity:.8">(${fmtDur(b.minutes)}${b.over > 0 ? `, ${b.over}m over` : ''})</span></span>`).join('')}</div>`
      : `<div style="margin-top:.4rem" class="sub"><span style="color:var(--muted);font-size:.8rem">No breaks recorded.</span></div>`;
    return `<div style="border:1px solid var(--line,#e5e5e5);border-radius:10px;padding:.65rem .85rem;margin-bottom:.5rem">
      <div style="font-weight:600">Shift ${i + 1}${es.length > 1 ? ` of ${es.length}` : ''}${e.location ? ` · ${esc(shortLoc(e.location))}` : ''}${e.disputed ? ' <span class="badge out" style="font-size:.6rem">reported</span>' : (e.confirmed ? ' <span class="badge ok" style="font-size:.6rem">confirmed</span>' : '')}</div>
      <div class="mono" style="margin-top:.25rem;font-size:.85rem">⏱ Clock in <strong>${esc(e.clock_in || '—')}</strong> &nbsp;→&nbsp; Clock out <strong>${esc(e.clock_out || '—')}</strong>${e.worked_min ? ` &nbsp;·&nbsp; worked ${fmtDur(e.worked_min)}` : ''}${e.late_min > 0 ? ` &nbsp;·&nbsp; <span style="color:var(--warn,#b45309)">⏰ ${fmtDur(e.late_min)} late</span>` : ''}</div>
      ${breaks}
    </div>`;
  }).join('') : '<p class="sub" style="color:var(--muted)">No shifts recorded this day.</p>';
  host.innerHTML = `<div class="modal-bg"><div class="modal" style="max-width:520px"><h3 style="margin:0 0 .2rem">${wd} ${esc(fmtDay(x.date))} — shift details</h3>
    <p class="sub" style="color:var(--muted);margin:.1rem 0 .7rem;font-size:.85rem">Your clock-in / clock-out and breaks for each shift that day. Worked <strong>${fmtDur(x.effective_min)}</strong>${x.scheduled_min ? ` of ${fmtDur(x.scheduled_min)} scheduled` : ''}${x.ot_min > 0 ? ` · ${fmtDur(x.ot_min)} OT` : ''}${x.dt_min > 0 ? ` · ${fmtDur(x.dt_min)} DT` : ''}. Breaks are paid and don't reduce your hours.</p>
    ${blocks}
    <div class="actions" style="margin-top:.6rem"><button class="btn" id="mddClose">Close</button></div>
  </div></div>`;
  const close = () => host.innerHTML = '';
  $('mddClose').onclick = close;
  host.querySelector('.modal-bg').onclick = (ev) => { if (ev.target.classList.contains('modal-bg')) close(); };
}

// The one-time Worked-Hours Acknowledgment: pick a language, read the policy, type
// your name, tick the box, sign. The signed PDF (in that language) is filed in the
// staffer's documents.
function openHoursAckModal(ack, onSigned) {
  const C = ack && ack.content;
  if (!C || !C.text) { toast('The acknowledgment is unavailable right now — please try again.', true); return; }
  const host = $('modalHost');
  const nav = (navigator.language || '').slice(0, 2).toLowerCase();
  let lang = (C.languages || []).some(l => l.code === nav) ? nav : (C.default || 'en');
  const langBtns = (C.languages || []).map(l => `<button type="button" class="btn sm ghost" data-lang="${l.code}">${esc(l.label)}</button>`).join('');
  host.innerHTML = `<div class="modal-bg"><div class="modal" style="max-width:580px">
      <div class="row-between" style="gap:.6rem;align-items:center;flex-wrap:wrap"><h3 id="ackTitle" style="margin:0"></h3><div style="display:flex;gap:.3rem">${langBtns}</div></div>
      <div class="err" id="mErr"></div>
      <div id="ackBody" style="max-height:min(44vh,360px);overflow:auto;border:1px solid var(--line,#e5e7eb);border-radius:10px;padding:.75rem .9rem;margin:.4rem 0 .7rem;background:var(--card,#fff)"></div>
      <label id="ackNameLabel" style="display:block;font-weight:600;margin:.1rem 0 .25rem"></label>
      <input id="ackName" type="text" autocomplete="name" value="${esc((S.user && S.user.name) || '')}" style="width:100%" />
      <label style="display:flex;gap:.5rem;align-items:flex-start;margin:.7rem 0 .2rem;cursor:pointer"><input type="checkbox" id="ackAgree" style="margin-top:.2rem" /><span id="ackCheckLabel"></span></label>
      <div class="actions"><button class="btn ghost" id="ackCancel"></button><button class="btn" id="ackSign" disabled></button></div>
    </div></div>`;
  const close = () => host.innerHTML = '';
  const name = $('ackName'), chk = $('ackAgree'), btn = $('ackSign');
  const sync = () => { btn.disabled = !(chk.checked && name.value.trim().length >= 2); };
  const applyLang = (l) => {
    const t = C.text[l]; if (!t) return; lang = l;
    $('ackTitle').textContent = t.title;
    $('ackBody').innerHTML = `<p style="margin:.1rem 0 .6rem">${esc(t.intro)}</p>`
      + `<ol style="margin:.1rem 0 .6rem;padding-left:1.2rem;display:flex;flex-direction:column;gap:.4rem">${(t.points || []).map(p => `<li>${esc(p)}</li>`).join('')}</ol>`
      + `<p style="margin:.4rem 0 .15rem;font-weight:700">${esc(t.agreementHeading)}</p><p style="margin:0">${esc(t.agreement)}</p>`;
    $('ackNameLabel').textContent = t.ui.nameLabel;
    name.placeholder = t.ui.namePlaceholder;
    $('ackCheckLabel').textContent = t.checkbox;
    $('ackCancel').textContent = t.ui.notNow;
    $('ackSign').textContent = t.ui.sign;
    host.querySelectorAll('[data-lang]').forEach(b => b.classList.toggle('ghost', b.dataset.lang !== l));
  };
  host.querySelectorAll('[data-lang]').forEach(b => b.onclick = () => applyLang(b.dataset.lang));
  name.oninput = sync; chk.onchange = sync;
  $('ackCancel').onclick = close;
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
  btn.onclick = async () => {
    btn.disabled = true;
    try {
      await api('/timeclock/my-hours/ack', { method: 'POST', body: JSON.stringify({ full_name: name.value.trim(), agree: chk.checked, lang }) });
      close(); toast('Signed ✓ — thank you'); if (onSigned) onSigned();
    } catch (e) { $('mErr').textContent = e.message; sync(); }
  };
  applyLang(lang); sync();
}

// Open the signed-in user's own signed acknowledgment PDF (auth-fetch → blob).
async function viewMySignedAck() {
  try {
    const res = await fetch('/api/timeclock/my-hours/ack/document', { headers: { Authorization: 'Bearer ' + S.token } });
    if (!res.ok) throw new Error('Could not open your signed form.');
    const url = URL.createObjectURL(await res.blob());
    window.open(url, '_blank');
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (e) { toast(e.message, true); }
}

// ══════════════════════ Staff HR documents (review / e-sign) ══════════════════
const DOC_CAT_LABEL = { disciplinary: 'Disciplinary', policy: 'Policy', onboarding: 'Onboarding', performance: 'Performance', general: 'Notice' };
const DOC_STATUS_BADGE = {
  pending: '<span class="badge gray">Not started</span>', viewed: '<span class="badge low">👀 Viewed</span>',
  signed: '<span class="badge ok">✓ Signed</span>', declined: '<span class="badge out">Declined</span>',
};
const docDate = (s) => !s ? '' : new Date(s.length <= 10 ? s + 'T00:00:00' : s).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

// Refresh my-document counts (sidebar badge + the My Documents section gating).
async function refreshMyDocs() {
  try { const md = await api('/hrdocs/mine'); S.myDocCount = (md.documents || []).length; S.myDocPending = md.pending || 0; renderSidebar(); } catch { /* keep */ }
}

// Must-sign-first gate: on load, surface any blocking HR document the staffer has to
// complete before using the rest of the app. Clock-in-tier docs get a one-time nudge.
async function checkDocGate() {
  let p; try { p = await api('/hrdocs/mine/pending'); } catch { return; }
  S.myDocPending = p.count || 0; renderSidebar();
  if (p.blocking && p.blocking.length) { openDocSignModal(p.blocking[0].assignment_id, { blocking: true, onDone: checkDocGate }); return; }
  if (p.clockin && p.clockin.length && !S._docClockinShown) {
    S._docClockinShown = true;
    openDocSignModal(p.clockin[0].assignment_id, { onDone: () => { refreshMyDocs(); } });
  }
}

// My Documents — the staffer's list of documents to review / sign, and signed history.
async function renderMyDocs() {
  let d; try { d = await api('/hrdocs/mine'); } catch (e) { $('view').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  S.myDocCount = (d.documents || []).length; S.myDocPending = d.pending || 0; renderSidebar();
  const card = (x) => {
    const act = x.status === 'signed'
      ? `<button class="btn sm ghost" data-doc-pdf="${x.assignment_id}">View signed copy</button>`
      : x.status === 'declined'
        ? `<button class="btn sm ghost" data-doc-open="${x.assignment_id}">Review again</button>`
        : `<button class="btn sm" data-doc-open="${x.assignment_id}">Open &amp; review</button>`;
    const due = x.due_date ? `<span class="badge ${x.status === 'signed' || x.status === 'declined' ? 'gray' : 'low'}">Due ${docDate(x.due_date)}</span>` : '';
    return `<div class="card" style="padding:.8rem .9rem;margin-bottom:.5rem">
      <div class="row-between" style="gap:.6rem;flex-wrap:wrap;align-items:flex-start">
        <div style="min-width:0"><div style="font-weight:700">${esc(x.title || '(Untitled)')}</div>
          <div class="sub" style="color:var(--muted);font-size:.8rem;margin-top:.15rem">${DOC_CAT_LABEL[x.category] || 'Document'} · assigned ${docDate(x.assigned_at)}${x.signed_at ? ` · signed ${docDate(x.signed_at)}` : ''}</div></div>
        <div style="display:flex;gap:.4rem;align-items:center;flex-wrap:wrap">${DOC_STATUS_BADGE[x.status] || ''}${due}</div>
      </div>
      <div style="margin-top:.5rem;display:flex;gap:.4rem;flex-wrap:wrap">${act}</div>
    </div>`;
  };
  const pending = (d.documents || []).filter(x => x.status === 'pending' || x.status === 'viewed');
  const done = (d.documents || []).filter(x => x.status === 'signed' || x.status === 'declined');
  $('view').innerHTML = `
    <div class="overview-hero"><h2>My Documents</h2><p>Documents from management to review and sign. Your signed copies are kept on file.</p></div>
    ${pending.length ? `<div style="margin:.2rem 0 .5rem;padding:.6rem .8rem;border-radius:10px;background:var(--gold-soft,#fef3c7);color:var(--gold-strong,#92400e);font-weight:600">✍️ You have ${pending.length} document${pending.length === 1 ? '' : 's'} to review and sign.</div>` : ''}
    <div class="section">${pending.map(card).join('') || '<p class="sub" style="color:var(--muted)">Nothing to sign right now. 🎉</p>'}</div>
    ${done.length ? `<h3 style="margin:1rem 0 .4rem;font-size:1rem">Signed &amp; past documents</h3><div class="section">${done.map(card).join('')}</div>` : ''}`;
  $('view').querySelectorAll('[data-doc-open]').forEach(b => b.onclick = () => openDocSignModal(+b.dataset.docOpen, { onDone: renderMyDocs }));
  $('view').querySelectorAll('[data-doc-pdf]').forEach(b => b.onclick = () => viewMyDocPdf(+b.dataset.docPdf));
}

async function viewMyDocPdf(aid) {
  try {
    const res = await fetch(`/api/hrdocs/mine/${aid}/pdf`, { headers: { Authorization: 'Bearer ' + S.token } });
    if (!res.ok) throw new Error('Could not open your signed copy.');
    const url = URL.createObjectURL(await res.blob());
    window.open(url, '_blank'); setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (e) { toast(e.message, true); }
}

// The signing screen: read the document (in your language), type your name, tick the
// box, sign. Optional written response, and a decline option. `blocking` hides the
// "Later" escape so a required-first document must be completed.
async function openDocSignModal(aid, opts = {}) {
  let v; try { v = await api(`/hrdocs/mine/${aid}`); } catch (e) { toast(e.message, true); return; }
  if (v.status === 'signed') { viewMyDocPdf(aid); return; }
  const host = $('modalHost');
  const filled = (v.filled_langs && v.filled_langs.length) ? v.filled_langs : [v.lang];
  const nav = (navigator.language || '').slice(0, 2).toLowerCase();
  let lang = filled.includes(v.lang) ? v.lang : (filled.includes(nav) ? nav : filled[0]);
  const LANGLBL = { en: 'English', es: 'Español', vi: 'Tiếng Việt' };
  const langBtns = filled.length > 1 ? filled.map(l => `<button type="button" class="btn sm ghost" data-dl="${l}">${esc(LANGLBL[l] || l)}</button>`).join('') : '';
  host.innerHTML = `<div class="modal-bg"><div class="modal" style="max-width:620px">
      <div class="row-between" style="gap:.6rem;align-items:center;flex-wrap:wrap"><h3 id="dsTitle" style="margin:0"></h3><div style="display:flex;gap:.3rem">${langBtns}</div></div>
      <div class="sub" id="dsMeta" style="color:var(--muted);font-size:.8rem;margin:.1rem 0 .3rem"></div>
      <div class="err" id="dsErr"></div>
      <div id="dsBody" style="max-height:min(42vh,340px);overflow:auto;border:1px solid var(--line,#e5e7eb);border-radius:10px;padding:.75rem .9rem;margin:.4rem 0 .6rem;background:var(--card,#fff);white-space:pre-wrap"></div>
      <div id="dsAttest" style="font-weight:600;margin:.3rem 0"></div>
      <div id="dsRespWrap" style="margin:.3rem 0;display:none"><label id="dsRespLabel" style="display:block;font-weight:600;margin:.1rem 0 .25rem"></label><textarea id="dsResp" rows="3" style="width:100%"></textarea></div>
      <label id="dsNameLabel" style="display:block;font-weight:600;margin:.4rem 0 .25rem"></label>
      <input id="dsName" type="text" autocomplete="name" value="${esc((S.user && S.user.name) || '')}" style="width:100%" />
      <label style="display:flex;gap:.5rem;align-items:flex-start;margin:.7rem 0 .2rem;cursor:pointer"><input type="checkbox" id="dsAgree" style="margin-top:.2rem" /><span id="dsCheck"></span></label>
      <div class="actions" style="justify-content:space-between;flex-wrap:wrap;gap:.4rem">
        <button class="btn ghost sm" id="dsDecline" style="color:var(--danger,#b91c1c)"></button>
        <div style="display:flex;gap:.4rem">${opts.blocking ? '' : '<button class="btn ghost" id="dsLater"></button>'}<button class="btn" id="dsSign" disabled></button></div>
      </div>
    </div></div>`;
  const close = () => host.innerHTML = '';
  const name = $('dsName'), chk = $('dsAgree'), btn = $('dsSign');
  const sync = () => { btn.disabled = !(chk.checked && name.value.trim().length >= 2); };
  const ui = () => (v.ui && v.ui[lang]) || (v.ui && v.ui.en) || {};
  const applyLang = (l) => {
    lang = l; const u = ui();
    const title = (v.bodies[l] && v.bodies[l].title) || v.title;
    const body = (v.bodies[l] && v.bodies[l].body) || v.body;
    $('dsTitle').textContent = title || '(Untitled)';
    $('dsMeta').textContent = `${DOC_CAT_LABEL[v.category] || 'Document'}${v.from ? ` · ${u.fromLabel || 'From'} ${v.from}` : ''}${v.due_date ? ` · ${u.dueLabel || 'Due'} ${docDate(v.due_date)}` : ''}`;
    $('dsBody').textContent = body || '';
    $('dsAttest').textContent = (v.attest && v.attest[l]) || (v.attest && v.attest.en) || '';
    $('dsCheck').textContent = (v.attest && v.attest[l]) || (v.attest && v.attest.en) || '';
    $('dsNameLabel').textContent = u.nameLabel || 'Type your full name to sign';
    name.placeholder = u.namePlaceholder || '';
    $('dsSign').textContent = (v.action_label && v.action_label[l]) || (v.action_label && v.action_label.en) || 'Sign';
    $('dsDecline').textContent = u.decline || 'I decline to sign';
    if ($('dsLater')) $('dsLater').textContent = u.later || 'Later';
    $('dsRespLabel').textContent = u.responseLabel || '';
    $('dsResp').placeholder = u.responsePlaceholder || '';
    $('dsRespWrap').style.display = v.allow_response ? '' : 'none';
    host.querySelectorAll('[data-dl]').forEach(b => b.classList.toggle('ghost', b.dataset.dl !== l));
  };
  host.querySelectorAll('[data-dl]').forEach(b => b.onclick = () => applyLang(b.dataset.dl));
  name.oninput = sync; chk.onchange = sync;
  if ($('dsLater')) $('dsLater').onclick = close;
  host.querySelector('.modal-bg').onclick = (e) => { if (!opts.blocking && e.target.classList.contains('modal-bg')) close(); };
  btn.onclick = async () => {
    btn.disabled = true;
    try {
      await api(`/hrdocs/mine/${aid}/sign`, { method: 'POST', body: JSON.stringify({ full_name: name.value.trim(), agree: chk.checked, lang, response_text: $('dsResp') ? $('dsResp').value : '' }) });
      close(); toast('Signed ✓ — thank you'); refreshMyDocs(); if (opts.onDone) opts.onDone();
    } catch (e) { $('dsErr').textContent = e.message; sync(); }
  };
  $('dsDecline').onclick = async () => {
    const u = ui();
    if (!confirm(u.declineConfirm || 'Record that you declined to sign? Your manager will be notified.')) return;
    const reason = prompt((u.declineReasonLabel || 'Reason (optional)') + ':') || '';
    try { await api(`/hrdocs/mine/${aid}/decline`, { method: 'POST', body: JSON.stringify({ reason, lang }) }); close(); toast('Recorded — your manager has been notified.'); refreshMyDocs(); if (opts.onDone) opts.onDone(); }
    catch (e) { $('dsErr').textContent = e.message; }
  };
  applyLang(lang); sync();
}

// ══════════════════════ Documents (author / manager side) ═════════════════════
async function loadDocMeta() { if (!S._docMeta) S._docMeta = await api('/hrdocs/meta'); return S._docMeta; }

async function renderDocsAuthor() {
  if (S.docView === 'edit') return renderDocEditor();
  if (S.docView === 'detail' && S.docDetailId) return renderDocDetail(S.docDetailId);
  return renderDocList();
}

function invalidateDocCache() { S._docCache = null; }
async function renderDocList() {
  // Fetch the full list ONCE and cache it; the Draft/Sent/Archived pills filter
  // client-side so toggling them is instant (no per-click round-trip/freeze).
  if (!Array.isArray(S._docCache)) {
    try { const d = await api('/hrdocs/documents'); S._docCache = d.documents || []; }
    catch (e) { $('view').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  }
  const filt = S.docFilter || '';
  const docs = filt ? S._docCache.filter(x => x.status === filt) : S._docCache;
  const pill = (k, l) => `<button class="btn sm ${filt === k ? '' : 'ghost'}" data-df="${k}">${l}</button>`;
  const canTmpl = ORG_ADMIN.includes(S.user.role);
  const rows = docs.map(x => {
    const c = x.counts || {};
    const prog = x.status === 'draft' ? '<span class="badge gray">Draft</span>' : x.status === 'archived' ? '<span class="badge gray">Archived</span>'
      : `${c.signed || 0}/${c.assigned || 0} signed${c.declined ? ` · <span style="color:var(--danger,#b91c1c)">${c.declined} declined</span>` : ''}`;
    return `<tr data-open="${x.id}" style="cursor:pointer">
      <td><strong>${esc(x.title)}</strong>${x.overdue ? ' <span class="badge out">overdue</span>' : ''}<div class="sub" style="color:var(--muted);font-size:.75rem">${DOC_CAT_LABEL[x.category] || ''}${x.location ? ` · ${esc(x.location)}` : ''}${x.author ? ` · by ${esc(x.author)}` : ''}</div></td>
      <td>${prog}</td>
      <td class="num">${x.due_date ? docDate(x.due_date) : '—'}</td></tr>`;
  }).join('');
  $('view').innerHTML = `
    <div class="overview-hero"><h2>Documents</h2><p>Author warnings, policy acknowledgments, notices and reviews — then assign them to staff to read &amp; sign. Signed copies are filed in each staffer's folder.</p></div>
    <div class="row-between" style="margin:.2rem 0 .7rem;flex-wrap:wrap;gap:.5rem">
      <div style="display:flex;gap:.35rem;flex-wrap:wrap">${pill('', 'All')}${pill('draft', 'Drafts')}${pill('sent', 'Sent')}${pill('archived', 'Archived')}</div>
      <div style="display:flex;gap:.4rem">${canTmpl ? '<button class="btn sm ghost" id="docTmplMgr">📚 Templates</button>' : ''}<button class="btn" id="docNew">+ New document</button></div>
    </div>
    <div class="section"><div class="table-wrap"><table><thead><tr><th>Document</th><th>Status</th><th class="num">Due</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="3" class="empty">No documents yet. Tap “New document” to create one.</td></tr>'}</tbody></table></div></div>`;
  $('view').querySelectorAll('[data-df]').forEach(b => b.onclick = () => { S.docFilter = b.dataset.df; renderDocList(); });
  $('view').querySelectorAll('[data-open]').forEach(r => r.onclick = () => { S.docView = 'detail'; S.docDetailId = +r.dataset.open; renderDocsAuthor(); });
  $('docNew').onclick = openTemplateChooser;
  if ($('docTmplMgr')) $('docTmplMgr').onclick = renderTemplatesManager;
}

// New document: pick a template (grouped by category) or start blank.
async function openTemplateChooser() {
  let meta; try { meta = await loadDocMeta(); } catch (e) { toast(e.message, true); return; }
  const host = $('modalHost');
  const byCat = {};
  (meta.templates || []).forEach(t => { (byCat[t.category] = byCat[t.category] || []).push(t); });
  const cats = (meta.categories || []).map(c => c.key).filter(k => byCat[k]);
  const list = cats.map(k => `<div style="margin:.4rem 0 .2rem;font-weight:700;color:var(--muted);font-size:.8rem;text-transform:uppercase;letter-spacing:.03em">${esc((meta.categoryLabels && meta.categoryLabels.en[k]) || k)}</div>`
    + byCat[k].map(t => `<button class="btn ghost" data-tmpl="${t.id}" style="display:block;width:100%;text-align:left;margin:.15rem 0">${esc(t.title)}</button>`).join('')).join('');
  host.innerHTML = `<div class="modal-bg"><div class="modal" style="max-width:560px">
    <h3 style="margin:0 0 .3rem">New document</h3>
    <p class="sub" style="color:var(--muted);margin:0 0 .5rem">Start from a template, or a blank document. You can edit everything before sending.</p>
    <button class="btn" data-tmpl="0" style="width:100%;margin:.1rem 0 .5rem">✏️ Blank document</button>
    <div style="max-height:50vh;overflow:auto">${list}</div>
    <div class="actions"><button class="btn ghost" id="tcCancel">Cancel</button></div></div>`;
  const close = () => host.innerHTML = '';
  $('tcCancel').onclick = close;
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
  host.querySelectorAll('[data-tmpl]').forEach(b => b.onclick = () => { close(); startNewDoc(+b.dataset.tmpl || null); });
}

// Create a draft (optionally from a template) then open the editor.
async function startNewDoc(templateId) {
  try {
    const r = await api('/hrdocs/documents', { method: 'POST', body: JSON.stringify({ template_id: templateId, title: templateId ? undefined : 'Untitled document' }) });
    invalidateDocCache(); S.docView = 'edit'; S.docEditId = r.id; S.docEditKind = 'document'; renderDocsAuthor();
  } catch (e) { toast(e.message, true); }
}

// Full-page editor for a document (and, in template mode, a template).
async function renderDocEditor() {
  const isTemplate = S.docEditKind === 'template';
  let d, meta;
  try { [meta, d] = await Promise.all([loadDocMeta(), api(`/hrdocs/${isTemplate ? 'templates' : 'documents'}/${S.docEditId}`)]); }
  catch (e) { $('view').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  const doc = isTemplate ? (d.templates ? d.templates.find(t => t.id === S.docEditId) : d) : d.document;
  if (!doc) { $('view').innerHTML = '<div class="empty">Not found.</div>'; return; }
  const sent = !isTemplate && doc.status === 'sent';
  const body = doc.body || { en: { title: '', body: '' }, es: { title: '', body: '' }, vi: { title: '', body: '' } };
  S._docDraft = { title: doc.title || '', category: doc.category, sign_mode: doc.sign_mode, enforcement: doc.enforcement || 'clockin', allow_response: !!doc.allow_response, due_date: doc.due_date || '', location_id: doc.location_id || '', primary_lang: doc.primary_lang || 'en', body: JSON.parse(JSON.stringify(body)) };
  if (!S.docEditLang) S.docEditLang = S._docDraft.primary_lang;
  const LANGLBL = { en: 'English', es: 'Español', vi: 'Tiếng Việt' };
  const opt = (arr, cur, keyf, labf) => arr.map(o => `<option value="${keyf(o)}" ${String(keyf(o)) === String(cur) ? 'selected' : ''}>${esc(labf(o))}</option>`).join('');
  const locOpts = `<option value="">— No specific location —</option>` + (S.locations || []).map(l => `<option value="${l.id}" ${String(l.id) === String(S._docDraft.location_id) ? 'selected' : ''}>${esc(l.name)}</option>`).join('');
  $('view').innerHTML = `
    <div class="row-between" style="align-items:center;margin-bottom:.5rem"><h2 style="margin:0">${isTemplate ? 'Edit template' : (sent ? 'Document' : 'Edit document')}</h2><button class="btn ghost sm" id="deBack">‹ Back</button></div>
    ${sent ? '<div style="margin:.2rem 0 .6rem;padding:.5rem .7rem;border-radius:8px;background:var(--gold-soft,#fef3c7);color:var(--gold-strong,#92400e)">This document has been sent and is locked. Open it from the list to track signatures.</div>' : ''}
    <div class="section" style="display:flex;flex-direction:column;gap:.6rem">
      <div><label class="fl">Title</label><input id="deTitle" style="width:100%" value="${esc(S._docDraft.title)}" ${sent ? 'disabled' : ''} /></div>
      <div style="display:flex;gap:.6rem;flex-wrap:wrap">
        <div style="flex:1;min-width:160px"><label class="fl">Category</label><select id="deCat" ${sent ? 'disabled' : ''}>${opt(meta.categories, S._docDraft.category, o => o.key, o => o.label)}</select></div>
        <div style="flex:1;min-width:160px"><label class="fl">Signing mode</label><select id="deMode" ${sent ? 'disabled' : ''}>${opt(meta.signModes, S._docDraft.sign_mode, o => o.key, o => o.label)}</select></div>
      </div>
      ${isTemplate ? '' : `<div style="display:flex;gap:.6rem;flex-wrap:wrap">
        <div style="flex:1;min-width:160px"><label class="fl">Enforcement</label><select id="deEnf" ${sent ? 'disabled' : ''}>${opt(meta.enforcements, S._docDraft.enforcement, o => o.key, o => o.label)}</select></div>
        <div style="flex:1;min-width:120px"><label class="fl">Due date (optional)</label><input id="deDue" type="date" value="${esc(S._docDraft.due_date)}" ${sent ? 'disabled' : ''} /></div>
        <div style="flex:1;min-width:160px"><label class="fl">Location (optional)</label><select id="deLoc" ${sent ? 'disabled' : ''}>${locOpts}</select></div>
      </div>`}
      <label style="display:flex;gap:.5rem;align-items:center;cursor:pointer"><input type="checkbox" id="deResp" ${S._docDraft.allow_response ? 'checked' : ''} ${sent ? 'disabled' : ''} /> Allow the employee to add a written response</label>
      <div>
        <div class="row-between" style="align-items:center;flex-wrap:wrap;gap:.4rem">
          <div class="seg">${['en', 'es', 'vi'].map(l => `<button class="seg-btn ${S.docEditLang === l ? 'active' : ''}" data-dlang="${l}">${LANGLBL[l]}${(body[l] && body[l].body && body[l].body.trim()) ? ' ✓' : ''}</button>`).join('')}</div>
          ${sent ? '' : `<button class="btn sm ghost" id="deTranslate" title="Machine-draft the other languages from the primary — review before sending">🌐 Auto-translate from ${LANGLBL[S._docDraft.primary_lang]}</button>`}
        </div>
        <label class="fl" style="margin-top:.4rem">Heading (this language)</label><input id="deLTitle" style="width:100%" ${sent ? 'disabled' : ''} />
        <label class="fl" style="margin-top:.4rem">Body (this language)</label><textarea id="deLBody" rows="12" style="width:100%;white-space:pre-wrap" ${sent ? 'disabled' : ''}></textarea>
        <p class="sub" style="color:var(--muted);font-size:.78rem;margin:.3rem 0 0">Replace any [bracketed] hints with real details. Blank lines become paragraph breaks in the signed PDF.</p>
      </div>
      ${sent ? '' : `<div class="actions" style="justify-content:space-between;flex-wrap:wrap;gap:.4rem">
        <div>${isTemplate ? '' : '<button class="btn ghost" id="deSaveDraft">Save draft</button>'}</div>
        <div style="display:flex;gap:.4rem">${isTemplate ? '<button class="btn" id="deSaveTmpl">Save template</button>' : '<button class="btn" id="deAssign">Save &amp; assign →</button>'}</div>
      </div>`}
    </div>`;
  const grab = () => {
    S._docDraft.title = $('deTitle').value.trim();
    S._docDraft.category = $('deCat').value; S._docDraft.sign_mode = $('deMode').value;
    S._docDraft.allow_response = $('deResp').checked;
    if ($('deEnf')) S._docDraft.enforcement = $('deEnf').value;
    if ($('deDue')) S._docDraft.due_date = $('deDue').value;
    if ($('deLoc')) S._docDraft.location_id = $('deLoc').value;
  };
  const loadLangFields = () => { const b = S._docDraft.body[S.docEditLang] || { title: '', body: '' }; $('deLTitle').value = b.title || ''; $('deLBody').value = b.body || ''; };
  const stashLang = () => { S._docDraft.body[S.docEditLang] = { title: $('deLTitle').value, body: $('deLBody').value }; };
  $('deBack').onclick = () => { S.docView = isTemplate ? 'tmpl' : 'list'; S.docEditLang = null; if (isTemplate) renderTemplatesManager(); else renderDocsAuthor(); };
  if (!sent) {
    $('view').querySelectorAll('[data-dlang]').forEach(b => b.onclick = () => { stashLang(); S.docEditLang = b.dataset.dlang; renderDocEditorLangTabs(); loadLangFields(); });
    const saveBody = async (then) => { grab(); stashLang(); try { await api(`/hrdocs/${isTemplate ? 'templates' : 'documents'}/${S.docEditId}`, { method: 'PUT', body: JSON.stringify(S._docDraft) }); invalidateDocCache(); if (then) then(); } catch (e) { toast(e.message, true); } };
    if ($('deSaveDraft')) $('deSaveDraft').onclick = () => saveBody(() => { toast('Draft saved'); S.docView = 'list'; renderDocsAuthor(); });
    if ($('deSaveTmpl')) $('deSaveTmpl').onclick = () => saveBody(() => { toast('Template saved'); S.docView = 'tmpl'; renderTemplatesManager(); });
    if ($('deAssign')) $('deAssign').onclick = () => saveBody(() => { S.docView = 'detail'; S.docDetailId = S.docEditId; openAssignPicker(S.docEditId, true); });
    if ($('deTranslate')) $('deTranslate').onclick = async () => {
      grab(); stashLang();
      $('deTranslate').disabled = true; $('deTranslate').textContent = 'Translating…';
      try {
        await api(`/hrdocs/${isTemplate ? 'templates' : 'documents'}/${S.docEditId}`, { method: 'PUT', body: JSON.stringify(S._docDraft) });
        const r = await api(`/hrdocs/documents/${S.docEditId}/translate`, { method: 'POST', body: JSON.stringify({ from: S._docDraft.primary_lang }) });
        S._docDraft.body = r.body; loadLangFields(); renderDocEditorLangTabs();
        toast(r.partial ? 'Drafted — some parts need review' : 'Translated — please review before sending');
      } catch (e) { toast(e.message, true); }
      finally { $('deTranslate').disabled = false; $('deTranslate').textContent = `🌐 Auto-translate from ${LANGLBL[S._docDraft.primary_lang]}`; }
    };
  }
  loadLangFields();
}
// Re-render just the language-tab ✓ markers after edits/translation.
function renderDocEditorLangTabs() {
  const LANGLBL = { en: 'English', es: 'Español', vi: 'Tiếng Việt' };
  const seg = $('view') && $('view').querySelector('.seg'); if (!seg) return;
  seg.innerHTML = ['en', 'es', 'vi'].map(l => { const b = S._docDraft.body[l]; return `<button class="seg-btn ${S.docEditLang === l ? 'active' : ''}" data-dlang="${l}">${LANGLBL[l]}${(b && b.body && b.body.trim()) ? ' ✓' : ''}</button>`; }).join('');
  seg.querySelectorAll('[data-dlang]').forEach(b => b.onclick = () => { S._docDraft.body[S.docEditLang] = { title: $('deLTitle').value, body: $('deLBody').value }; S.docEditLang = b.dataset.dlang; renderDocEditorLangTabs(); const bb = S._docDraft.body[S.docEditLang] || { title: '', body: '' }; $('deLTitle').value = bb.title || ''; $('deLBody').value = bb.body || ''; });
}

// Document detail — settings, per-staff signing status, and actions.
async function renderDocDetail(id) {
  let d; try { d = await api(`/hrdocs/documents/${id}`); } catch (e) { $('view').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  const doc = d.document, c = doc.counts || {};
  const chosen = (doc.body[doc.primary_lang] && doc.body[doc.primary_lang].body) || '';
  const SIGN_LBL = { view: 'View only', receipt: 'Acknowledge receipt', agree: 'Agree to terms' };
  const ENF_LBL = { block: 'Required first (hard gate)', clockin: 'Prompt at clock-in', reminder: 'Reminder only' };
  const arows = (d.assignments || []).map(a => `<tr>
      <td><strong>${esc(a.name)}</strong> <span class="mono" style="color:var(--muted);font-size:.72rem">${esc(a.employee_code || '')}</span>${a.location ? `<div class="sub" style="color:var(--muted);font-size:.72rem">${esc(a.location)}</div>` : ''}</td>
      <td>${DOC_STATUS_BADGE[a.status] || esc(a.status)}${a.signed_at ? `<div class="sub" style="color:var(--muted);font-size:.72rem">${docDate(a.signed_at)}</div>` : ''}</td>
      <td>${a.response_text ? `💬 ${esc(a.response_text)}` : (a.decline_reason ? `<span style="color:var(--danger,#b91c1c)">✖ ${esc(a.decline_reason)}</span>` : (a.witness_note ? `📝 ${esc(a.witness_note)}` : '—'))}</td>
      <td style="white-space:nowrap">${a.document_pdf_id ? `<button class="btn sm ghost" data-apdf="${a.id}">PDF</button>` : ''}${a.status !== 'signed' ? `<button class="btn sm ghost" data-witness="${a.id}" title="Record an in-person note (e.g. presented, refused to sign)">📝</button>` : ''}</td></tr>`).join('');
  $('view').innerHTML = `
    <div class="row-between" style="align-items:center;margin-bottom:.4rem"><h2 style="margin:0">${esc(doc.title)}</h2><button class="btn ghost sm" id="ddBack">‹ Back</button></div>
    <div class="sub" style="color:var(--muted);margin:0 0 .6rem">${DOC_CAT_LABEL[doc.category] || ''} · ${SIGN_LBL[doc.sign_mode] || doc.sign_mode} · ${ENF_LBL[doc.enforcement] || doc.enforcement}${doc.allow_response ? ' · response allowed' : ''}${doc.due_date ? ` · due ${docDate(doc.due_date)}` : ''} · <span class="badge ${doc.status === 'sent' ? 'ok' : 'gray'}">${doc.status}</span></div>
    <div class="section" style="margin-bottom:.7rem"><div style="white-space:pre-wrap;max-height:230px;overflow:auto;border:1px solid var(--line,#e5e7eb);border-radius:10px;padding:.7rem .9rem;background:var(--card,#fff)">${esc(chosen)}</div>
      <div class="sub" style="color:var(--muted);font-size:.78rem;margin-top:.3rem">Languages on file: ${(doc.filled_langs || []).map(l => ({ en: 'English', es: 'Spanish', vi: 'Vietnamese' }[l] || l)).join(', ') || '—'}</div></div>
    <div class="row-between" style="flex-wrap:wrap;gap:.4rem;margin-bottom:.5rem">
      <div class="sub">${c.signed || 0} signed · ${c.pending + c.viewed || 0} pending${c.declined ? ` · ${c.declined} declined` : ''} of ${c.assigned || 0}</div>
      <div style="display:flex;gap:.4rem;flex-wrap:wrap">
        ${doc.status === 'draft' ? `<button class="btn ghost sm" id="ddEdit">Edit</button>` : ''}
        <button class="btn sm" id="ddAssign">+ Assign staff</button>
        ${(c.pending + c.viewed) > 0 ? `<button class="btn ghost sm" id="ddRemind">🔔 Remind pending</button>` : ''}
        ${doc.status !== 'archived' ? `<button class="btn ghost sm" id="ddArchive">Archive</button>` : ''}
        <button class="btn ghost sm" id="ddDelete" style="color:var(--danger,#b91c1c)">Delete</button>
      </div></div>
    <div class="section"><div class="table-wrap"><table><thead><tr><th>Staff</th><th>Status</th><th>Response / note</th><th></th></tr></thead>
      <tbody>${arows || '<tr><td colspan="4" class="empty">Not assigned to anyone yet.</td></tr>'}</tbody></table></div></div>`;
  $('ddBack').onclick = () => { S.docView = 'list'; S.docDetailId = null; renderDocsAuthor(); };
  if ($('ddEdit')) $('ddEdit').onclick = () => { S.docView = 'edit'; S.docEditId = id; S.docEditKind = 'document'; S.docEditLang = null; renderDocsAuthor(); };
  $('ddAssign').onclick = () => openAssignPicker(id, false);
  if ($('ddRemind')) $('ddRemind').onclick = async () => { try { const r = await api(`/hrdocs/documents/${id}/remind`, { method: 'POST' }); toast(`Reminded ${r.reminded}`); } catch (e) { toast(e.message, true); } };
  if ($('ddArchive')) $('ddArchive').onclick = async () => { if (!confirm('Archive this document? Staff will no longer see it.')) return; try { await api(`/hrdocs/documents/${id}/archive`, { method: 'POST' }); toast('Archived'); invalidateDocCache(); S.docView = 'list'; renderDocsAuthor(); } catch (e) { toast(e.message, true); } };
  if ($('ddDelete')) $('ddDelete').onclick = async () => {
    const signed = c.signed || 0;
    const msg = signed > 0
      ? `Delete “${doc.title}” permanently?\n\n${signed} staff member(s) already signed it. This removes the document and its tracking here — but the signed copies already filed in each staffer's document folder are kept. This cannot be undone.\n\nTip: use Archive instead to hide it while keeping the tracking.`
      : (doc.status === 'draft'
        ? `Delete this draft permanently? This cannot be undone.`
        : `Delete “${doc.title}” permanently? This removes the document and its assignment tracking. This cannot be undone.`);
    if (!confirm(msg)) return;
    try { await api(`/hrdocs/documents/${id}`, { method: 'DELETE' }); toast('Deleted'); invalidateDocCache(); S.docView = 'list'; S.docDetailId = null; renderDocsAuthor(); } catch (e) { toast(e.message, true); }
  };
  $('view').querySelectorAll('[data-apdf]').forEach(b => b.onclick = async () => {
    try { const res = await fetch(`/api/hrdocs/documents/${id}/assignment/${b.dataset.apdf}/pdf`, { headers: { Authorization: 'Bearer ' + S.token } }); if (!res.ok) throw new Error('No signed copy.'); const url = URL.createObjectURL(await res.blob()); window.open(url, '_blank'); setTimeout(() => URL.revokeObjectURL(url), 60000); } catch (e) { toast(e.message, true); }
  });
  $('view').querySelectorAll('[data-witness]').forEach(b => b.onclick = async () => {
    const note = prompt('Record a note for this staffer (e.g. "Presented in person on 12/4; employee declined to sign").'); if (note === null) return;
    const mark = confirm('Also mark this as declined/refused?');
    try { await api(`/hrdocs/documents/${id}/assignment/${b.dataset.witness}/witness`, { method: 'POST', body: JSON.stringify({ note, mark_declined: mark }) }); toast('Noted'); invalidateDocCache(); renderDocDetail(id); } catch (e) { toast(e.message, true); }
  });
}

// ── Applicants (public job applications) ─────────────────────────────────────────
const APP_STATUS_LBL = { new: 'New', reviewing: 'Reviewing', interview: 'Interview', offer: 'Offer', hired: 'Hired', rejected: 'Rejected', archived: 'Archived' };
const APP_STATUS_ORDER = ['new', 'reviewing', 'interview', 'offer', 'hired', 'rejected', 'archived'];
const APP_STATUS_BADGE = {
  new: '<span class="badge ok">New</span>',
  reviewing: '<span class="badge" style="background:#e0e7ff;color:#3730a3">Reviewing</span>',
  interview: '<span class="badge" style="background:#dbeafe;color:#1e40af">Interview</span>',
  offer: '<span class="badge" style="background:#fef3c7;color:#92400e">Offer</span>',
  hired: '<span class="badge" style="background:#dcfce7;color:#14532d">Hired</span>',
  rejected: '<span class="badge gray">Rejected</span>',
  archived: '<span class="badge gray">Archived</span>',
};
const BG_STATUS_LBL = { not_started: 'Not started', requested: 'Requested', in_progress: 'In progress', clear: 'Clear', flagged: 'Flagged' };
function invalidateAppCache() { S._appCache = null; }

// Narrow the visible applicant rows by the search box without a full re-render
// (keeps the input focused while typing). Status pills still re-render.
function applyAppSearch() {
  const q = (S.appSearch || '').trim().toLowerCase();
  $('view').querySelectorAll('tbody tr[data-search]').forEach(tr => {
    tr.style.display = (!q || tr.dataset.search.includes(q)) ? '' : 'none';
  });
}

async function renderApplicants() {
  if (S.appView === 'detail' && S.appDetailId) return renderAppDetail(S.appDetailId);
  // Fetch the in-scope list ONCE, cache it, and filter the status pills + search
  // client-side so toggling is instant (same approach as Documents).
  if (!Array.isArray(S._appCache)) {
    try { const d = await api('/apply/applications'); S._appCache = d.applications || []; }
    catch (e) { $('view').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  }
  const all = S._appCache;
  const filt = S.appFilter || '';
  const list = filt ? all.filter(a => a.status === filt) : all;
  const counts = {}; for (const a of all) counts[a.status] = (counts[a.status] || 0) + 1;
  const pill = (k, l) => `<button class="btn sm ${filt === k ? '' : 'ghost'}" data-af="${k}">${l}${k ? (counts[k] ? ` (${counts[k]})` : '') : ` (${all.length})`}</button>`;
  const rows = list.map(a => {
    const search = `${(a.full_name || '')} ${(a.email || '')} ${(a.phone || '')}`.toLowerCase();
    return `<tr data-open="${a.id}" data-search="${esc(search)}" style="cursor:pointer">
      <td><strong>${esc(a.full_name || '—')}</strong>${a.rating ? ` <span title="rating ${a.rating}/5" style="color:#cfa941">${'★'.repeat(a.rating)}</span>` : ''}${a.has_resume ? ' <span title="résumé attached" style="color:var(--muted)">📎</span>' : ''}<div class="sub" style="color:var(--muted);font-size:.72rem">${esc((a.positions || []).join(', ') || '—')}${a.location ? ` · ${esc(a.location)}` : ''}</div></td>
      <td>${APP_STATUS_BADGE[a.status] || esc(a.status)}</td>
      <td class="num" style="white-space:nowrap">${docDate(a.created_at)}</td></tr>`;
  }).join('');
  $('view').innerHTML = `
    <div class="overview-hero"><h2>Applicants</h2><p>Job applications submitted through your public <strong>/apply</strong> page. Review candidates, track their status, and prepare for interviews &amp; background checks.</p></div>
    <div class="row-between" style="margin:.2rem 0 .7rem;flex-wrap:wrap;gap:.5rem">
      <div style="display:flex;gap:.35rem;flex-wrap:wrap">${pill('', 'All')}${APP_STATUS_ORDER.map(k => pill(k, APP_STATUS_LBL[k])).join('')}</div>
      <input id="appSearch" placeholder="🔎 Search name / email / phone" value="${esc(S.appSearch || '')}" style="padding:.45rem .7rem;border:1px solid var(--line,#e5e7eb);border-radius:9px;min-width:210px;font-family:inherit">
    </div>
    <div class="section"><div class="table-wrap"><table><thead><tr><th>Applicant</th><th>Status</th><th class="num">Applied</th></tr></thead>
      <tbody>${rows || `<tr><td colspan="3" class="empty">No applications${filt ? ' with this status' : ' yet'}. Share your <strong>/apply</strong> link (post it at each store or on job boards) to start collecting them.</td></tr>`}</tbody></table></div></div>`;
  $('view').querySelectorAll('[data-af]').forEach(b => b.onclick = () => { S.appFilter = b.dataset.af; renderApplicants(); });
  $('view').querySelectorAll('[data-open]').forEach(r => r.onclick = () => { S.appView = 'detail'; S.appDetailId = +r.dataset.open; renderApplicants(); });
  const srch = $('appSearch'); if (srch) srch.oninput = () => { S.appSearch = srch.value; applyAppSearch(); };
  applyAppSearch();
}

async function renderAppDetail(id) {
  let d; try { d = await api(`/apply/applications/${id}`); } catch (e) { $('view').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  const a = d.application;
  const canDelete = ORG_ADMIN.includes(S.user.role);
  const yn = (v) => v === 1 ? 'Yes' : v === 0 ? 'No' : '—';
  const fld = (label, val) => `<div style="margin:.15rem 0"><span style="color:var(--muted);font-size:.74rem">${label}</span><div>${val || '—'}</div></div>`;
  const av = a.availability || {};
  const histRows = (a.work_history || []).map(w => `<tr><td><strong>${esc(w.employer)}</strong>${w.title ? `<div class="sub" style="color:var(--muted);font-size:.72rem">${esc(w.title)}</div>` : ''}</td><td>${esc([w.from, w.to].filter(Boolean).join(' – ')) || '—'}</td><td>${esc(w.phone) || '—'}</td><td>${esc(w.reason) || '—'}</td></tr>`).join('');
  const refRows = (a.refs || []).map(r => `<tr><td><strong>${esc(r.name)}</strong></td><td>${esc(r.relationship) || '—'}</td><td>${esc(r.phone) || '—'}</td></tr>`).join('');
  const notesHtml = (d.notes || []).map(n => `<div style="border-left:3px solid var(--line,#e5e7eb);padding:.2rem 0 .2rem .6rem;margin:.4rem 0"><div style="white-space:pre-wrap">${esc(n.note)}</div><div class="sub" style="color:var(--muted);font-size:.7rem">${esc(n.author || 'Someone')} · ${docDate(n.created_at)}</div></div>`).join('') || '<div class="sub" style="color:var(--muted)">No notes yet.</div>';
  const opt = (map, cur) => Object.entries(map).map(([k, l]) => `<option value="${k}"${k === cur ? ' selected' : ''}>${l}</option>`).join('');

  $('view').innerHTML = `
    <div class="row-between" style="align-items:center;margin-bottom:.3rem"><h2 style="margin:0">${esc(a.full_name || '—')}</h2><button class="btn ghost sm" id="apBack">‹ Back</button></div>
    <div class="sub" style="color:var(--muted);margin:0 0 .7rem">${APP_STATUS_BADGE[a.status] || a.status} · Applied ${docDate(a.created_at)}${a.location ? ` · ${esc(a.location)}` : ''}${a.rating ? ` · <span style="color:#cfa941">${'★'.repeat(a.rating)}</span>` : ''}</div>

    <div class="section" style="margin-bottom:.7rem">
      <div class="grid2" style="display:grid;grid-template-columns:1fr 1fr;gap:.2rem .9rem">
        ${fld('Email', a.email ? `<a href="mailto:${esc(a.email)}">${esc(a.email)}</a>` : '')}
        ${fld('Phone', a.phone ? `<a href="tel:${esc(a.phone)}">${esc(a.phone)}</a>` : '')}
        ${fld('Address', [a.address, a.city, a.state, a.zip].filter(Boolean).map(esc).join(', '))}
        ${fld('Positions applied', esc((a.positions || []).join(', ')))}
        ${fld('Employment type', esc({ full_time: 'Full-time', part_time: 'Part-time', either: 'Either', seasonal: 'Seasonal / Temporary' }[a.employment_type] || ''))}
        ${fld('Desired pay', esc(a.desired_pay))}
        ${fld('Earliest start', a.available_start ? docDate(a.available_start) : '')}
        ${fld('Hours/week wanted', esc(av.hours_per_week))}
        ${fld('Days available', esc((av.days || []).join(', ')))}
        ${fld('Shifts', esc((av.shifts || []).join(', ')))}
      </div>
      ${av.note ? `<div style="margin-top:.4rem">${fld('Availability notes', esc(av.note))}</div>` : ''}
    </div>

    <div class="section" style="margin-bottom:.7rem">
      <div class="grid2" style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:.2rem .9rem">
        ${fld('Authorized to work in US', yn(a.work_authorized))}
        ${fld('18 or older', yn(a.over_18))}
        ${fld('Reliable transport', yn(a.has_transport))}
        ${fld('Years experience', esc(a.years_experience))}
        ${fld('Education', esc(a.education))}
        ${fld('Certifications', esc(a.certifications))}
        ${fld('Languages', esc(a.languages))}
        ${fld('Skills', esc(a.skills))}
        ${fld('How they heard', esc([a.referral_source, a.referred_by].filter(Boolean).join(' · ')))}
      </div>
      ${a.cover_note ? `<div style="margin-top:.5rem">${fld('Why they want to work here', `<div style="white-space:pre-wrap">${esc(a.cover_note)}</div>`)}</div>` : ''}
    </div>

    ${histRows ? `<h3 style="margin:.6rem 0 .2rem;font-size:.95rem">Work history</h3><div class="section" style="margin-bottom:.7rem"><div class="table-wrap"><table><thead><tr><th>Employer</th><th>Dates</th><th>Phone</th><th>Reason for leaving</th></tr></thead><tbody>${histRows}</tbody></table></div></div>` : ''}
    ${refRows ? `<h3 style="margin:.6rem 0 .2rem;font-size:.95rem">References</h3><div class="section" style="margin-bottom:.7rem"><div class="table-wrap"><table><thead><tr><th>Name</th><th>Relationship</th><th>Phone</th></tr></thead><tbody>${refRows}</tbody></table></div></div>` : ''}

    <div class="section" style="margin-bottom:.7rem">
      <div class="row-between" style="align-items:center"><strong>Résumé</strong>${a.has_resume ? `<button class="btn sm ghost" id="apResume">⬇ Download${a.resume_size ? ` (${Math.round(a.resume_size / 1024)} KB)` : ''}</button>` : '<span class="sub" style="color:var(--muted)">None attached</span>'}</div>
      <div class="sub" style="color:var(--muted);font-size:.74rem;margin-top:.3rem">Background-check consent: <strong>${a.bg_check_consent ? 'Given' : 'Not given'}</strong> · Signed: ${esc(a.signature_name || '—')}${a.signed_at ? ` (${docDate(a.signed_at)})` : ''}</div>
    </div>

    <h3 style="margin:.6rem 0 .2rem;font-size:.95rem">Review</h3>
    <div class="section" style="margin-bottom:.7rem">
      <div class="grid2" style="display:grid;grid-template-columns:1fr 1fr;gap:.5rem .9rem">
        <div><label class="fl">Status</label><select id="apStatus">${opt(APP_STATUS_LBL, a.status)}</select></div>
        <div><label class="fl">Rating</label><select id="apRating"><option value="">—</option>${[1, 2, 3, 4, 5].map(n => `<option value="${n}"${a.rating === n ? ' selected' : ''}>${'★'.repeat(n)} (${n})</option>`).join('')}</select></div>
        <div><label class="fl">Interview date/time</label><input type="text" id="apIntAt" value="${esc(a.interview_at || '')}" placeholder="e.g. Dec 15, 2:00 PM"></div>
        <div><label class="fl">Interview location</label><input type="text" id="apIntLoc" value="${esc(a.interview_location || '')}" placeholder="e.g. Cupertino store"></div>
      </div>
      <label class="fl">Interview notes / prep</label><textarea id="apIntNote" rows="2" style="width:100%">${esc(a.interview_note || '')}</textarea>
      <div class="grid2" style="display:grid;grid-template-columns:1fr 2fr;gap:.5rem .9rem;margin-top:.4rem">
        <div><label class="fl">Background check</label><select id="apBg">${opt(BG_STATUS_LBL, a.bg_check_status)}</select></div>
        <div><label class="fl">Background-check note</label><input type="text" id="apBgNote" value="${esc(a.bg_check_note || '')}" placeholder="who ran it / result reference"></div>
      </div>
      <div class="row-between" style="margin-top:.7rem">
        <div>${canDelete ? '<button class="btn ghost sm" id="apDelete" style="color:var(--danger,#b91c1c)">Delete application</button>' : ''}</div>
        <button class="btn sm" id="apSave">Save review</button>
      </div>
    </div>

    <h3 style="margin:.6rem 0 .2rem;font-size:.95rem">Notes</h3>
    <div class="section">
      <div id="apNotes">${notesHtml}</div>
      <textarea id="apNoteText" rows="2" placeholder="Add a note (interview prep, screening, decision reasoning)…" style="width:100%;margin-top:.5rem"></textarea>
      <div style="text-align:right;margin-top:.3rem"><button class="btn sm ghost" id="apAddNote">+ Add note</button></div>
    </div>`;

  $('apBack').onclick = () => { S.appView = 'list'; S.appDetailId = null; renderApplicants(); };
  if ($('apResume')) $('apResume').onclick = async () => {
    try {
      const res = await fetch(`/api/apply/applications/${id}/resume`, { headers: { Authorization: 'Bearer ' + S.token } });
      if (!res.ok) throw new Error('No résumé on file.');
      const url = URL.createObjectURL(await res.blob()); window.open(url, '_blank'); setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) { toast(e.message, true); }
  };
  $('apSave').onclick = async () => {
    const body = {
      status: $('apStatus').value,
      rating: $('apRating').value || null,
      interview_at: $('apIntAt').value, interview_location: $('apIntLoc').value, interview_note: $('apIntNote').value,
      bg_check_status: $('apBg').value, bg_check_note: $('apBgNote').value,
    };
    try { await api(`/apply/applications/${id}`, { method: 'PATCH', body: JSON.stringify(body) }); toast('Saved'); invalidateAppCache(); renderAppDetail(id); } catch (e) { toast(e.message, true); }
  };
  if ($('apDelete')) $('apDelete').onclick = async () => {
    if (!confirm(`Delete ${a.full_name || 'this application'} permanently? This removes the application, its notes and résumé. This cannot be undone.`)) return;
    try { await api(`/apply/applications/${id}`, { method: 'DELETE' }); toast('Deleted'); invalidateAppCache(); S.appView = 'list'; S.appDetailId = null; renderApplicants(); } catch (e) { toast(e.message, true); }
  };
  $('apAddNote').onclick = async () => {
    const note = $('apNoteText').value.trim(); if (!note) return;
    try { await api(`/apply/applications/${id}/notes`, { method: 'POST', body: JSON.stringify({ note }) }); $('apNoteText').value = ''; renderAppDetail(id); } catch (e) { toast(e.message, true); }
  };
}

// ── Careers (public /careers page: openings + "why work here" benefits) ───────────
const CAREERS_EMP_LBL = { full_time: 'Full-time', part_time: 'Part-time', either: 'Either', seasonal: 'Seasonal / Temporary' };

async function renderCareers() {
  let d; try { d = await api('/careers/postings'); } catch (e) { $('view').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  const postings = d.postings || [];
  const content = d.content || {};
  const canContent = !!d.can_edit_content;
  const careersUrl = location.origin + '/careers';
  const rows = postings.map(p => `<tr>
    <td><strong>${esc(p.title)}</strong>${p.description ? `<div class="sub" style="color:var(--muted);font-size:.72rem;max-width:42ch;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(p.description)}</div>` : ''}</td>
    <td>${esc(p.location || 'All locations')}</td>
    <td>${CAREERS_EMP_LBL[p.employment_type] || '—'}${p.pay_range ? `<div class="sub" style="color:var(--muted);font-size:.72rem">${esc(p.pay_range)}</div>` : ''}</td>
    <td>${p.is_published ? '<span class="badge ok">Published</span>' : '<span class="badge gray">Hidden</span>'}</td>
    <td style="white-space:nowrap">${p.can_edit ? `<button class="btn sm ghost" data-pedit="${p.id}">Edit</button> <button class="btn sm ghost" data-pdel="${p.id}" style="color:var(--danger,#b91c1c)">Delete</button>` : '<span class="sub" style="color:var(--muted);font-size:.72rem">read-only</span>'}</td></tr>`).join('');
  $('view').innerHTML = `
    <div class="overview-hero"><h2>Careers</h2><p>Post open positions and the perks of working at Phở Hà Nội. Everything here appears on your public <strong>/careers</strong> page, and each opening links to the application form.</p></div>
    <div class="row-between" style="margin:.2rem 0 .7rem;flex-wrap:wrap;gap:.5rem;align-items:center">
      <a href="${careersUrl}" target="_blank" rel="noopener" class="btn sm ghost">↗ View public page</a>
      <div style="display:flex;gap:.4rem;flex-wrap:wrap">${canContent ? '<button class="btn sm ghost" id="carContent">✎ Edit intro &amp; benefits</button>' : ''}<button class="btn" id="carNew">+ New posting</button></div>
    </div>
    <div class="section"><div class="table-wrap"><table><thead><tr><th>Position</th><th>Location</th><th>Type / pay</th><th>Status</th><th></th></tr></thead>
      <tbody>${rows || '<tr><td colspan="5" class="empty">No job openings yet. Tap “New posting” to create one — it’ll appear on your public /careers page.</td></tr>'}</tbody></table></div></div>`;
  $('carNew').onclick = () => openPostingEditor(null);
  if ($('carContent')) $('carContent').onclick = () => openContentEditor(content);
  $('view').querySelectorAll('[data-pedit]').forEach(b => b.onclick = () => openPostingEditor(postings.find(p => p.id === +b.dataset.pedit)));
  $('view').querySelectorAll('[data-pdel]').forEach(b => b.onclick = async () => {
    const p = postings.find(x => x.id === +b.dataset.pdel); if (!p) return;
    if (!confirm(`Delete the “${p.title}” posting? This removes it from your careers page.`)) return;
    try { await api(`/careers/postings/${p.id}`, { method: 'DELETE' }); toast('Deleted'); renderCareers(); } catch (e) { toast(e.message, true); }
  });
}

async function careersMeta() { if (!S._careersMeta) S._careersMeta = await api('/careers/meta'); return S._careersMeta; }

async function openPostingEditor(posting) {
  let meta; try { meta = await careersMeta(); } catch (e) { toast(e.message, true); return; }
  const host = $('modalHost'); const edit = !!posting; const p = posting || {};
  const locField = meta.sees_all
    ? `<label class="fl">Location</label><select id="poLoc"><option value="">All locations (company-wide)</option>${meta.locations.map(l => `<option value="${l.id}" ${p.location_id === l.id ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select>`
    : `<label class="fl">Location</label><input type="text" value="${esc((meta.locations[0] && meta.locations[0].name) || 'Your store')}" disabled>`;
  host.innerHTML = `<div class="modal-bg"><div class="modal" style="max-width:520px">
    <h3 style="margin:0 0 .6rem">${edit ? 'Edit posting' : 'New posting'}</h3>
    <div class="err" id="poErr"></div>
    <label class="fl">Position / title</label><input type="text" id="poTitle" list="poPositions" value="${esc(p.title || '')}" placeholder="e.g. Line Cook">
    <datalist id="poPositions">${meta.positions.map(x => `<option value="${esc(x)}">`).join('')}</datalist>
    ${locField}
    <label class="fl">Employment type</label><select id="poType"><option value="">— Select —</option>${meta.employment_types.map(e => `<option value="${e.key}" ${p.employment_type === e.key ? 'selected' : ''}>${e.label}</option>`).join('')}</select>
    <label class="fl">Pay range (optional)</label><input type="text" id="poPay" value="${esc(p.pay_range || '')}" placeholder="e.g. $18–22/hr + tips">
    <label class="fl">Description</label><textarea id="poDesc" rows="4" placeholder="What the role involves, shift times, what you’re looking for…">${esc(p.description || '')}</textarea>
    <label class="chk" style="display:flex;align-items:center;gap:.5rem;margin-top:.6rem;font-weight:400;color:var(--ink)"><input type="checkbox" id="poPub" ${p.is_published === 0 ? '' : 'checked'}> <span>Published (visible on the careers page)</span></label>
    <div class="actions" style="justify-content:flex-end;margin-top:.9rem"><button class="btn ghost" id="poCancel">Cancel</button><button class="btn" id="poSave">${edit ? 'Save' : 'Create'}</button></div>
  </div></div>`;
  const close = () => { host.innerHTML = ''; };
  $('poCancel').onclick = close;
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
  $('poSave').onclick = async () => {
    const body = { title: $('poTitle').value, employment_type: $('poType').value, pay_range: $('poPay').value, description: $('poDesc').value, is_published: $('poPub').checked };
    if (meta.sees_all && $('poLoc')) body.location_id = $('poLoc').value || null;
    if (!body.title.trim()) { $('poErr').textContent = 'A job title is required.'; return; }
    try { await api(edit ? `/careers/postings/${p.id}` : '/careers/postings', { method: edit ? 'PUT' : 'POST', body: JSON.stringify(body) }); close(); toast(edit ? 'Saved' : 'Posted'); renderCareers(); } catch (e) { $('poErr').textContent = e.message; }
  };
}

async function openContentEditor(content) {
  const host = $('modalHost');
  const benefits = (Array.isArray(content.benefits) && content.benefits.length) ? content.benefits : [{ title: '', text: '' }];
  const benRow = (b) => `<div class="ben-row" style="border:1px solid var(--line,#e5e7eb);border-radius:10px;padding:.5rem .6rem;margin:.4rem 0">
    <input type="text" class="ben-title" value="${esc(b.title || '')}" placeholder="Benefit title (e.g. Free meals)" style="margin-bottom:.3rem">
    <textarea class="ben-text" rows="2" placeholder="Short description (optional)">${esc(b.text || '')}</textarea>
    <div style="text-align:right"><button type="button" class="btn sm ghost ben-del" style="color:var(--danger,#b91c1c)">Remove</button></div></div>`;
  host.innerHTML = `<div class="modal-bg"><div class="modal modal-wide" style="max-width:640px;max-height:88vh;overflow:auto">
    <h3 style="margin:0 0 .6rem">Careers page — intro &amp; benefits</h3>
    <div class="err" id="ccErr"></div>
    <label class="fl">Headline</label><input type="text" id="ccHead" value="${esc(content.headline || '')}" placeholder="Build your career with Phở Hà Nội">
    <label class="fl">Intro paragraph</label><textarea id="ccIntro" rows="3" placeholder="A welcoming sentence or two about working here.">${esc(content.intro || '')}</textarea>
    <label class="fl" style="margin-top:.6rem">Benefits / perks</label>
    <div id="ccBenefits">${benefits.map(benRow).join('')}</div>
    <button type="button" class="btn sm ghost" id="ccAdd">+ Add benefit</button>
    <div class="actions" style="justify-content:flex-end;margin-top:.9rem"><button class="btn ghost" id="ccCancel">Cancel</button><button class="btn" id="ccSave">Save</button></div>
  </div></div>`;
  const close = () => { host.innerHTML = ''; };
  const wireDel = () => host.querySelectorAll('.ben-del').forEach(b => b.onclick = () => { if (host.querySelectorAll('.ben-row').length > 1) b.closest('.ben-row').remove(); });
  wireDel();
  $('ccAdd').onclick = () => { const div = document.createElement('div'); div.innerHTML = benRow({}); $('ccBenefits').appendChild(div.firstElementChild); wireDel(); };
  $('ccCancel').onclick = close;
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
  $('ccSave').onclick = async () => {
    const list = [...host.querySelectorAll('.ben-row')].map(r => ({ title: r.querySelector('.ben-title').value.trim(), text: r.querySelector('.ben-text').value.trim() })).filter(b => b.title || b.text);
    try { await api('/careers/content', { method: 'PUT', body: JSON.stringify({ headline: $('ccHead').value, intro: $('ccIntro').value, benefits: list }) }); close(); toast('Saved'); renderCareers(); } catch (e) { $('ccErr').textContent = e.message; }
  };
}

// Pick staff to assign a document to (grouped by location), then send.
async function openAssignPicker(docId, afterCreate) {
  let staff; try { staff = await api('/staff'); } catch (e) { toast(e.message, true); return; }
  staff = (staff || []).filter(s => s.is_active).sort((a, b) => (a.location_name || '').localeCompare(b.location_name || '') || (a.name || '').localeCompare(b.name || ''));
  const host = $('modalHost');
  const byLoc = {}; staff.forEach(s => { (byLoc[s.location_name || 'Unassigned'] = byLoc[s.location_name || 'Unassigned'] || []).push(s); });
  const groups = Object.keys(byLoc).sort().map(loc => `<div class="asg-loc"><span>${esc(loc)}</span><a href="#" data-locall="${esc(loc)}">select all</a></div>`
    + byLoc[loc].map(s => `<label class="asg-row"><input type="checkbox" class="asgChk" value="${s.id}" data-loc="${esc(loc)}" /><span class="asg-name">${esc(s.name)}</span><span class="asg-role">${esc(s.job_title || roleLabel(s.role))}</span></label>`).join('')).join('');
  host.innerHTML = `<div class="modal-bg"><div class="modal" style="max-width:560px">
    <h3 style="margin:0 0 .3rem">Assign &amp; send</h3>
    <p class="sub" style="color:var(--muted);margin:0 0 .4rem">Choose who must review and sign this document. They'll be notified${afterCreate ? ', and the document will be locked from further edits' : ''}.</p>
    <input id="asgSearch" placeholder="Search name…" style="width:100%;margin-bottom:.4rem" />
    <div class="err" id="asgErr"></div>
    <div id="asgList" style="max-height:46vh;overflow:auto">${groups || '<p class="empty">No staff available.</p>'}</div>
    <div class="actions" style="justify-content:space-between"><span class="sub" id="asgCount">0 selected</span><div style="display:flex;gap:.4rem"><button class="btn ghost" id="asgCancel">Cancel</button><button class="btn" id="asgSend" disabled>Send</button></div></div>
  </div></div>`;
  const close = () => { host.innerHTML = ''; };
  const chks = () => [...host.querySelectorAll('.asgChk')];
  const sel = () => chks().filter(c => c.checked).map(c => +c.value);
  const sync = () => { const n = sel().length; $('asgCount').textContent = `${n} selected`; $('asgSend').disabled = !n; };
  host.querySelectorAll('.asgChk').forEach(c => c.onchange = sync);
  host.querySelectorAll('[data-locall]').forEach(a => a.onclick = (e) => { e.preventDefault(); const loc = a.dataset.locall; chks().filter(c => c.dataset.loc === loc).forEach(c => c.checked = true); sync(); });
  $('asgSearch').oninput = () => { const q = $('asgSearch').value.toLowerCase(); host.querySelectorAll('#asgList label').forEach(l => { l.style.display = l.textContent.toLowerCase().includes(q) ? '' : 'none'; }); };
  $('asgCancel').onclick = () => { close(); if (afterCreate) { S.docView = 'detail'; S.docDetailId = docId; renderDocsAuthor(); } };
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) $('asgCancel').onclick(); };
  $('asgSend').onclick = async () => {
    $('asgSend').disabled = true;
    try { const r = await api(`/hrdocs/documents/${docId}/assign`, { method: 'POST', body: JSON.stringify({ user_ids: sel() }) }); close(); toast(`Sent to ${r.added} staff ✓`); invalidateDocCache(); S.docView = 'detail'; S.docDetailId = docId; renderDocsAuthor(); }
    catch (e) { $('asgErr').textContent = e.message; $('asgSend').disabled = false; }
  };
}

// Template library manager (org-admins): add / edit / remove templates.
async function renderTemplatesManager() {
  S.docView = 'tmpl';
  let d; try { d = await api('/hrdocs/templates'); } catch (e) { $('view').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  const byCat = {}; (d.templates || []).forEach(t => { (byCat[t.category] = byCat[t.category] || []).push(t); });
  const sections = Object.keys(byCat).sort().map(cat => `<h3 style="margin:.8rem 0 .3rem;font-size:1rem">${DOC_CAT_LABEL[cat] || cat}</h3>`
    + `<div class="section">${byCat[cat].map(t => `<div class="row-between" style="padding:.4rem .2rem;border-bottom:1px solid var(--line,#eee)"><div><strong>${esc(t.title)}</strong> ${t.builtin ? '<span class="badge gray" style="font-size:.6rem">built-in</span>' : '<span class="badge blue" style="font-size:.6rem">custom</span>'}</div><div style="display:flex;gap:.3rem"><button class="btn sm ghost" data-tedit="${t.id}">Edit</button><button class="btn sm ghost" data-tdel="${t.id}" style="color:var(--danger,#b91c1c)">${t.builtin ? 'Hide' : 'Delete'}</button></div></div>`).join('')}</div>`).join('');
  $('view').innerHTML = `
    <div class="row-between" style="align-items:center;margin-bottom:.4rem"><h2 style="margin:0">Document templates</h2><div style="display:flex;gap:.4rem"><button class="btn sm" id="tmNew">+ New template</button><button class="btn ghost sm" id="tmBack">‹ Back</button></div></div>
    <p class="sub" style="color:var(--muted);margin:0 0 .4rem">Reusable starting points authors can pick when creating a document. Editing a template doesn't change documents already sent.</p>
    ${sections || '<p class="empty">No templates.</p>'}`;
  $('tmBack').onclick = () => { S.docView = 'list'; renderDocsAuthor(); };
  $('tmNew').onclick = async () => { try { const r = await api('/hrdocs/templates', { method: 'POST', body: JSON.stringify({ title: 'New template', category: 'general', sign_mode: 'receipt', body: { en: { title: 'New template', body: '' }, es: { title: '', body: '' }, vi: { title: '', body: '' } } }) }); S.docView = 'edit'; S.docEditId = r.id; S.docEditKind = 'template'; S.docEditLang = 'en'; renderDocsAuthor(); } catch (e) { toast(e.message, true); } };
  $('view').querySelectorAll('[data-tedit]').forEach(b => b.onclick = () => { S.docView = 'edit'; S.docEditId = +b.dataset.tedit; S.docEditKind = 'template'; S.docEditLang = null; renderDocsAuthor(); });
  $('view').querySelectorAll('[data-tdel]').forEach(b => b.onclick = async () => { if (!confirm('Remove this template?')) return; try { await api(`/hrdocs/templates/${b.dataset.tdel}`, { method: 'DELETE' }); toast('Removed'); renderTemplatesManager(); } catch (e) { toast(e.message, true); } });
}

// ── Performance / attendance history for a location (manager review) ──────────
async function renderLocPerformance(loc) {
  const days = S.perfDays || 90;
  const end = fmtLocalIso(new Date());
  const start = (() => { const d = new Date(); d.setDate(d.getDate() - (days - 1)); return fmtLocalIso(d); })();
  let data;
  try { data = await api(`/timeclock/performance?location_id=${S.locDetailId}&start=${start}&end=${end}`); } catch (e) { $('locBody').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  const pill = (n, l) => `<button class="btn sm ${days === n ? '' : 'ghost'}" data-perf="${n}">${l}</button>`;
  const rows = data.staff.map(s => `<tr>
    <td><strong>${esc(s.name)}</strong> <span class="mono" style="color:var(--muted);font-size:.72rem">${esc(s.employee_code || '')}</span></td>
    <td class="num">${s.days}</td><td class="num">${s.total_hours}</td>
    <td class="num">${s.late_days ? `<span class="badge low">${s.late_days}</span> <span class="mono" style="color:var(--muted);font-size:.72rem">${fmtDur(s.late_minutes)}</span>` : '0'}</td>
    <td class="num">${s.short_days ? `<span class="badge out">${s.short_days}</span>` : '0'}</td>
    <td class="num">${s.ot_hours || 0}${s.ot_approved_hours ? ` <span class="mono" style="color:var(--muted);font-size:.72rem">(${s.ot_approved_hours} appr)</span>` : ''}</td>
    <td class="num">${s.on_time_rate != null ? `<strong style="color:${s.on_time_rate >= 95 ? 'var(--ok,#16a34a)' : s.on_time_rate >= 80 ? '#b4630b' : 'var(--red)'}">${s.on_time_rate}%</strong>` : '—'}</td>
    <td><button class="btn sm ghost" data-msg="${s.user_id}" data-msgname="${esc(s.name)}">✉</button></td>
  </tr>`).join('');
  $('locBody').innerHTML = `
    <div class="row-between"><h3 style="margin:0">Attendance & performance</h3>
      <div style="display:flex;gap:.35rem">${pill(30, '30 days')}${pill(90, '90 days')}${pill(365, '1 year')}</div></div>
    <p class="sub" style="color:var(--muted);margin:.3rem 0 .7rem;font-size:.8rem">${fmtDay(data.start)} – ${fmtDay(data.end)}. Late/short/overtime tallies from the time clock — saved for reviews. Message a staff member with ✉.</p>
    <div class="table-wrap"><table><thead><tr><th>Staff</th><th class="num">Days</th><th class="num">Hours</th><th class="num">Late</th><th class="num">Short</th><th class="num">OT hrs</th><th class="num">On-time</th><th></th></tr></thead><tbody>
      ${rows || '<tr><td colspan="8" class="empty">No clocked history in this range.</td></tr>'}
    </tbody></table></div>`;
  $('locBody').querySelectorAll('[data-perf]').forEach(b => b.onclick = () => { S.perfDays = +b.dataset.perf; renderLocPerformance(loc); });
  $('locBody').querySelectorAll('[data-msg]').forEach(b => b.onclick = () => quickMessageModal(+b.dataset.msg, b.dataset.msgname));
}

function exportPayrollCSV(pr) {
  const R = pr.rules;
  const headers = ['Employee', 'Code', 'Role', 'Days', 'Scheduled hours', 'Clocked hours', 'Regular hours',
    `Approved OT hours (${R.ot_mult}x)`, `Approved double-time hours (${R.dt_mult}x)`, 'Pending OT hours (unapproved, not paid)',
    'Paid Sick Leave hours', 'PTO hours', 'Unpaid Time Off hours', 'Hourly rate', 'Gross pay'];
  const lines = [
    [`Payroll ${pr.start} to ${pr.end}`, pr.location.name || ''].map(csvCell).join(','),
    headers.join(','),
  ];
  for (const s of pr.staff) lines.push([
    s.name, s.employee_code || '', roleLabel(s.role), s.days_count, s.scheduled_hours, s.total_hours, s.regular_hours,
    s.ot_hours, s.dt_hours, (s.ot_pending_hours || 0) + (s.dt_pending_hours || 0),
    s.sick_hours || 0, s.vacation_hours || 0, s.leave_hours || 0, s.rate != null ? s.rate : '', s.gross_pay != null ? s.gross_pay : '',
  ].map(csvCell).join(','));
  const t = pr.totals;
  lines.push(['TOTAL', '', '', '', t.scheduled_hours, t.total_hours, t.regular_hours, t.ot_hours, t.dt_hours, round2((t.ot_pending_hours || 0) + (t.dt_pending_hours || 0)), t.sick_hours || 0, t.vacation_hours || 0, t.leave_hours || 0, '', t.gross_pay != null ? t.gross_pay : ''].map(csvCell).join(','));
  const csv = '﻿' + lines.join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url; a.download = `payroll_${(pr.location.name || 'location').replace(/[^a-z0-9]+/gi, '-')}_${pr.start}_${pr.end}.csv`;
  document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
  toast(`Exported ${pr.staff.length} staff to CSV`);
}
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

// ── Floor Plan — live table status + layout editor (owner/admin/GM/manager) ──
const TABLE_STATUS = {
  available: ['Available', '#1e7e34', '#e6f4ea'],
  waiting_to_order: ['Waiting to order', '#2b5bd7', '#e7eefc'],
  served: ['Served', '#0e7490', '#e0f2fe'],
  waiting_to_pay: ['Waiting to pay', '#b4630b', '#fdecd8'],
  cleaning: ['Cleaning up', '#6b7280', '#ededed'],
};
// Live service-flow buckets the Floor Plan paints by (synced to Toast / the seated lists).
// Four distinct colours the user asked for — Available · Seated · Awaiting food · Ready to pay —
// plus Cleaning for a table being bussed.
const DISPLAY_STATUS = {
  available: ['Available', '#1e7e34', '#e6f4ea'],
  seated: ['Seated', '#2b5bd7', '#e7eefc'],
  awaiting_food: ['Awaiting food', '#c2410c', '#ffedd5'],
  ready_to_pay: ['Paid', '#6d28d9', '#ede9fe'],
  cleaning: ['Cleaning up', '#6b7280', '#ededed'],
};
// Fallback for an older response (or cache) without the server's `display` bucket.
const LEGACY_DISPLAY = { available: 'available', waiting_to_order: 'seated', served: 'ready_to_pay', waiting_to_pay: 'ready_to_pay', cleaning: 'cleaning' };
const dispKey = (t) => t.display || LEGACY_DISPLAY[t.status] || 'available';
const dispOf = (t) => DISPLAY_STATUS[dispKey(t)] || DISPLAY_STATUS.available;
// A table's caption span, shrunk to fit inside the circle for a long label (e.g. "BAR 10A",
// "Outdoor") — same idea as the TV Floor Board, so the two surfaces look alike.
function ftLabel(label) {
  const s = String(label == null ? '' : label);
  const fs = s.length > 3 ? ` style="font-size:${Math.max(0.34, 2.4 / s.length).toFixed(2)}rem"` : '';
  return `<span class="ftable-l"${fs}>${esc(s)}</span>`;
}
const FP_AREA_COLORS = ['#2b5bd7', '#b4630b', '#1e7e34', '#7a1420', '#6d28d9', '#0e7490', '#be185d'];
// Guest count is optional — some managers prefer a cleaner board. The choice is a
// per-user preference (stored locally) and governs the party-size chip on every
// floor view (Details snapshot + Floor Plan status). Tooltips always keep detail.
function showGuests() { return localStorage.getItem('phn_show_guests') !== '0'; }
function toggleGuests() { localStorage.setItem('phn_show_guests', showGuests() ? '0' : '1'); }
const guestsToggleBtn = (id) => `<button class="btn sm ghost" id="${id}">${showGuests() ? '👤 Guests shown' : '👤 Guests hidden'}</button>`;
async function renderLocFloorPlan() {
  let fp;
  try { fp = await api('/floorplan?location_id=' + S.locDetailId); }
  catch (e) { $('locBody').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  const canEdit = fp.can_edit;
  const edit = canEdit && S.fpEdit;
  const outline = fp.room_outline || [];
  const all = fp.areas.flatMap((a, ai) => a.tables.map(t => ({ ...t, _ci: ai })));
  const areaOptions = (sel) => fp.areas.map(a => `<option value="${a.id}" ${String(a.id) === String(sel) ? 'selected' : ''}>${esc(a.name)}</option>`).join('');
  const tEl = (t) => {
    if (edit) return `<div class="ftable ${t.shape === 'square' ? 'sq' : ''}${t.is_active ? '' : ' off'}" data-tid="${t.id}" style="left:${t.pos_x}%;top:${t.pos_y}%;--ac:${FP_AREA_COLORS[t._ci % FP_AREA_COLORS.length]}" title="${esc(t.label)} · ${t.seats} seats">${ftLabel(t.label)}<span class="ftable-s">${t.seats}p</span></div>`;
    const [lbl, c, bg] = dispOf(t);
    const occ = dispKey(t) !== 'available';
    const sub = occ ? `${showGuests() && t.party_size ? t.party_size + '👤' : ''}${t.minutes_to_free != null ? ' ~' + t.minutes_to_free + 'm' : ''}`.trim() : `${t.seats}p`;
    const chk = t.stage === 'in_service' && t.minutes_to_check != null ? (t.check_due ? ` · check overdue ${Math.abs(t.minutes_to_check)}m` : ` · check in ${t.minutes_to_check}m`) : '';
    const tip = occ ? lbl + (t.guest_name ? ' · ' + esc(t.guest_name) : '') + (t.server_name ? ' · ' + esc(t.server_name) : '') + chk : 'available, ' + t.seats + ' seats';
    const srv = t.server_name ? `<span class="ftable-srv">${esc(t.server_name.split(' ')[0])}</span>` : '';
    const badge = t.check_due ? '<span class="ftable-due">⏰</span>' : '';
    return `<div class="ftable ${t.shape === 'square' ? 'sq' : ''}${t.check_due ? ' due' : ''}" data-tbl="${t.id}" style="left:${t.pos_x}%;top:${t.pos_y}%;--ac:${c};--abg:${bg}" title="${esc(t.label)} · ${tip}">${ftLabel(t.label)}<span class="ftable-s">${esc(sub)}</span>${badge}${srv}</div>`;
  };
  // Area name labels above each area's first row (view mode only — hidden while dragging).
  const bands = edit ? '' : fp.areas.map(a => {
    const ts = (a.tables || []).filter(t => t.pos_y != null);
    if (!ts.length || !a.name) return '';
    return `<div class="fp-band" style="top:${Math.min(...ts.map(t => t.pos_y))}%">${esc(a.name)}</div>`;
  }).join('');
  const fbAspect = fp.aspect ? ` style="--fb-aspect:${fp.aspect}%"` : '';
  const boardInner = roomSvgM(outline) + bands + (edit ? outline.map((p, i) => `<div class="room-vtx" data-vi="${i}" style="left:${p.x}%;top:${p.y}%"></div>`).join('') : '') + all.map(tEl).join('');
  const legend = edit
    ? `<div class="fp-legend">${fp.areas.map((a, i) => `<button class="fp-leg ed" data-area="${a.id}"><span class="fp-dot" style="background:${FP_AREA_COLORS[i % FP_AREA_COLORS.length]}"></span>${esc(a.name)} <span class="fp-leg-n">${a.tables.length}</span></button>`).join('')}</div>`
    : `<div class="fp-legend">${Object.entries(DISPLAY_STATUS).map(([k, [l, c]]) => `<span class="fp-leg"><span class="fp-dot" style="background:${c}"></span>${l} <span class="fp-leg-n">${all.filter(t => dispKey(t) === k).length}</span></span>`).join('')}</div>`;
  const sm = fp.summary;
  // Full-screen TV board for this location: /Floorplan/<slug> (public, read-only). The server
  // resolves the slug case/hyphen-insensitively, so the short location name works fine.
  const tvSlug = String((fp.location && fp.location.name) || '').replace(/^Ph[oở]\s*H[aà]\s*N[oộ]i\s*[—–-]\s*/i, '').trim().replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '');
  const tvUrl = '/Floorplan/' + encodeURIComponent(tvSlug || (fp.location && fp.location.name) || '');
  $('locBody').innerHTML = `
    <div class="row-between sched-head">
      <div><span class="badge ok">${sm.available} available</span> <span class="badge ${sm.occupied ? 'blue' : 'gray'}">${sm.occupied} occupied</span> <span class="badge gray">${sm.tables} tables</span></div>
      <div style="display:flex;gap:.4rem;align-items:center">${!edit ? `<a class="btn sm ghost" href="${tvUrl}" target="_blank" rel="noopener" title="Open the full-screen floor board for a TV in the dining room (no login, read-only)">📺 TV board</a>` : ''}${!edit ? guestsToggleBtn('fpGuests') : ''}${canEdit ? `${edit ? `<button class="btn sm" id="fpEditRoom">${S.fpEditRoom ? '✓ Done room' : '▢ Edit room'}</button><button class="btn sm ghost" id="fpAddArea">+ Area</button><button class="btn sm ghost" id="fpAddTable">+ Table</button>` : ''}<button class="btn sm ${edit ? '' : 'ghost'}" id="fpToggle">${edit ? '✓ Done editing' : '✎ Edit layout'}</button>` : (edit ? '' : '<span class="badge gray">View only</span>')}</div>
    </div>
    ${legend}
    <p class="sub" style="color:var(--muted);margin:.1rem 0 .6rem;font-size:.8rem">${edit ? 'Drag tables to arrange the room; tap a table to edit; “Edit room” reshapes the walls.' : 'Tap an available table to seat a guest; tap an occupied table to change its status. Shared live with the Front Desk.'}</p>
    <div class="floor-board${edit ? ' editable' : ''}${S.fpEditRoom && edit ? ' roomedit' : ''}" id="fpBoard"${fbAspect}>${boardInner}</div>`;

  if (edit) {
    $('fpToggle').onclick = () => { S.fpEdit = false; S.fpEditRoom = false; renderLocFloorPlan(); };
    $('fpEditRoom').onclick = () => { S.fpEditRoom = !S.fpEditRoom; renderLocFloorPlan(); };
    $('fpAddArea').onclick = () => modal('Add area', [{ key: 'name', label: 'Area name', placeholder: 'e.g. Patio' }], async (v) => { await api('/floorplan/areas', { method: 'POST', body: JSON.stringify({ location_id: S.locDetailId, name: v.name }) }); toast('Area added'); renderLocFloorPlan(); }, 'Add');
    $('fpAddTable').onclick = () => { if (!fp.areas.length) return toast('Add an area first.', true); openFpTableModal(null, areaOptions); };
    $('locBody').querySelectorAll('[data-area]').forEach(b => b.onclick = () => openFpAreaModal(fp.areas.find(a => String(a.id) === String(b.dataset.area))));
    if (S.fpEditRoom) wireFpRoom(outline); else wireFpDrag();
  } else if (canEdit || true) {
    $('fpGuests') && ($('fpGuests').onclick = () => { toggleGuests(); renderLocFloorPlan(); });
    $('fpToggle') && ($('fpToggle').onclick = () => { S.fpEdit = true; renderLocFloorPlan(); });
    $('locBody').querySelectorAll('[data-tbl]').forEach(el => el.onclick = () => {
      const t = all.find(x => String(x.id) === String(el.dataset.tbl));
      if (dispKey(t) === 'available') openSeatModal(t); else openTableStatusModal(t);
    });
  }
}
function roomSvgM(outline) {
  if (!Array.isArray(outline) || outline.length < 3) return '';
  return `<svg class="room-svg" viewBox="0 0 100 100" preserveAspectRatio="none"><polygon points="${outline.map(p => `${p.x},${p.y}`).join(' ')}"/></svg>`;
}
function openSeatModal(t) {
  modal(`Seat at table ${t.label}`, [{ key: 'guest_name', label: 'Guest name (optional)', value: '' }, { key: 'party_size', label: `Party size (table seats ${t.seats})`, type: 'number', value: Math.min(t.seats, 2) }],
    async (v) => { await api(`/floorplan/tables/${t.id}/seat`, { method: 'PUT', body: JSON.stringify({ guest_name: v.guest_name, party_size: v.party_size }) }); toast(`Seated at ${t.label}`); renderLocFloorPlan(); }, 'Seat');
}
function openTableStatusModal(t) {
  const host = $('modalHost');
  const [lbl] = dispOf(t);
  const btns = [['waiting_to_order', 'Waiting to order'], ['served', 'Served'], ['waiting_to_pay', 'Waiting to pay'], ['cleaning', 'Cleaning up']]
    .map(([k, l]) => `<button class="btn sm ${t.status === k ? '' : 'ghost'}" data-st="${k}" style="justify-content:flex-start">${t.status === k ? '● ' : ''}${l}</button>`).join('');
  host.innerHTML = `<div class="modal-bg"><div class="modal"><h3>Table ${esc(t.label)} — ${lbl}</h3>
    <p class="sub" style="margin:.1rem 0 .6rem">${t.guest_name ? esc(t.guest_name) + ' · ' : ''}${t.party_size ? t.party_size + ' guests · ' : ''}${t.minutes_to_free != null ? 'free in ~' + t.minutes_to_free + ' min' : ''}</p>
    <div style="display:grid;gap:.4rem">${btns}</div>
    <div class="actions"><button class="btn ghost" id="mCancel">Close</button><button class="btn" id="fpFree">✓ Free the table</button></div></div></div>`;
  const close = () => host.innerHTML = '';
  $('mCancel').onclick = close;
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
  const setStatus = async (s) => { try { await api(`/floorplan/tables/${t.id}/status`, { method: 'PUT', body: JSON.stringify({ status: s }) }); toast('Status updated'); close(); renderLocFloorPlan(); } catch (e) { toast(e.message, true); } };
  host.querySelectorAll('[data-st]').forEach(b => b.onclick = () => setStatus(b.dataset.st));
  $('fpFree').onclick = () => setStatus('available');
}
function openFpAreaModal(a) {
  const host = $('modalHost');
  modal(`Area — ${a.name}`, [{ key: 'name', label: 'Area name', value: a.name }], async (v) => { await api('/floorplan/areas/' + a.id, { method: 'PUT', body: JSON.stringify({ name: v.name }) }); toast('Area updated'); renderLocFloorPlan(); }, 'Save');
  const btn = document.createElement('button'); btn.className = 'btn ghost'; btn.style.cssText = 'margin-top:.5rem;color:var(--red)'; btn.textContent = `Remove area & its ${a.tables.length} tables`;
  host.querySelector('.modal .actions').before(btn);
  btn.onclick = async () => { try { await api('/floorplan/areas/' + a.id, { method: 'DELETE' }); toast('Area removed'); renderLocFloorPlan(); } catch (e) { toast(e.message, true); } };
}
function openFpTableModal(t, areaOptions) {
  const fields = [
    { key: 'label', label: 'Table label', value: t ? t.label : '', placeholder: 'e.g. 13' },
    { key: 'seats', label: 'Seats', type: 'number', value: t ? t.seats : 4 },
    { key: 'shape', label: 'Shape', type: 'select', value: t ? t.shape : 'round', options: [{ value: 'round', label: 'Round' }, { value: 'square', label: 'Square' }] },
    { key: 'area_id', label: 'Area', type: 'select', value: t ? t.area_id : '', options: [] },
  ];
  const host = $('modalHost');
  modal(t ? `Table ${t.label}` : 'Add table', fields, async (v) => {
    if (t) await api('/floorplan/tables/' + t.id, { method: 'PUT', body: JSON.stringify(v) });
    else await api('/floorplan/tables', { method: 'POST', body: JSON.stringify({ ...v, location_id: S.locDetailId }) });
    toast(t ? 'Table updated' : 'Table added'); renderLocFloorPlan();
  }, t ? 'Save' : 'Add');
  // fill the area select options (modal helper doesn't build them from html string)
  const areaSel = host.querySelector('[data-k="area_id"]'); if (areaSel) areaSel.innerHTML = areaOptions(t ? t.area_id : '');
  if (t) { const rm = document.createElement('button'); rm.className = 'btn ghost'; rm.style.cssText = 'margin-top:.5rem;color:var(--red)'; rm.textContent = 'Remove table'; host.querySelector('.modal .actions').before(rm); rm.onclick = async () => { try { await api('/floorplan/tables/' + t.id, { method: 'DELETE' }); toast('Table removed'); renderLocFloorPlan(); } catch (e) { toast(e.message, true); } }; }
}
function wireFpDrag() {
  const board = $('fpBoard');
  board.querySelectorAll('.ftable').forEach(el => el.onpointerdown = (e) => {
    e.preventDefault(); const rect = board.getBoundingClientRect(); const sx = e.clientX, sy = e.clientY; let moved = false, px, py;
    el.setPointerCapture(e.pointerId); el.classList.add('drag');
    const onMove = (ev) => { if (Math.abs(ev.clientX - sx) > 3 || Math.abs(ev.clientY - sy) > 3) moved = true; px = Math.max(2, Math.min(98, Math.round((ev.clientX - rect.left) / rect.width * 100))); py = Math.max(2, Math.min(98, Math.round((ev.clientY - rect.top) / rect.height * 100))); el.style.left = px + '%'; el.style.top = py + '%'; };
    const onUp = async () => { el.classList.remove('drag'); el.removeEventListener('pointermove', onMove); el.removeEventListener('pointerup', onUp);
      if (moved && px != null) { try { await api('/floorplan/tables/' + el.dataset.tid, { method: 'PUT', body: JSON.stringify({ pos_x: px, pos_y: py }) }); } catch (err) { toast(err.message, true); } }
      else { const a = []; renderFpTableEdit(el.dataset.tid); } };
    el.addEventListener('pointermove', onMove); el.addEventListener('pointerup', onUp);
  });
}
async function renderFpTableEdit(tid) {
  const fp = await api('/floorplan?location_id=' + S.locDetailId);
  const t = fp.areas.flatMap(a => a.tables).find(x => String(x.id) === String(tid));
  if (t) openFpTableModal(t, (sel) => fp.areas.map(a => `<option value="${a.id}" ${String(a.id) === String(sel) ? 'selected' : ''}>${esc(a.name)}</option>`).join(''));
}
function wireFpRoom(outline) {
  const board = $('fpBoard'); const poly = board.querySelector('.room-svg polygon');
  const setPoly = () => poly && poly.setAttribute('points', outline.map(p => `${p.x},${p.y}`).join(' '));
  const save = async () => { try { await api('/floorplan/room', { method: 'PUT', body: JSON.stringify({ location_id: S.locDetailId, outline }) }); } catch (e) { toast(e.message, true); } };
  board.querySelectorAll('.room-vtx').forEach(el => el.onpointerdown = (e) => {
    e.preventDefault(); const rect = board.getBoundingClientRect(); const i = +el.dataset.vi; const sx = e.clientX, sy = e.clientY; let moved = false, px, py;
    el.setPointerCapture(e.pointerId); el.classList.add('drag');
    const onMove = (ev) => { if (Math.abs(ev.clientX - sx) > 3 || Math.abs(ev.clientY - sy) > 3) moved = true; px = Math.max(0, Math.min(100, Math.round((ev.clientX - rect.left) / rect.width * 100))); py = Math.max(0, Math.min(100, Math.round((ev.clientY - rect.top) / rect.height * 100))); el.style.left = px + '%'; el.style.top = py + '%'; outline[i] = { x: px, y: py }; setPoly(); };
    const onUp = async () => { el.classList.remove('drag'); el.removeEventListener('pointermove', onMove); el.removeEventListener('pointerup', onUp);
      if (moved) await save(); else if (outline.length > 3) { outline.splice(i, 1); await save(); renderLocFloorPlan(); } else toast('A room needs 3+ corners.', true); };
    el.addEventListener('pointermove', onMove); el.addEventListener('pointerup', onUp);
  });
}

const equipStatusBadge = (s) => { const m = { operational: ['ok', 'operational'], needs_service: ['low', 'needs service'], out_of_order: ['out', 'out of order'] }[s] || ['gray', s]; return `<span class="badge ${m[0]}">${m[1]}</span>`; };
function nextServiceCell(d) { if (!d) return '<span style="color:var(--muted)">—</span>'; const overdue = new Date(d) < new Date(); return overdue ? `<span class="badge out">${esc(d)} ⚠</span>` : esc(d); }
async function renderLocEquipment() {
  const eq = await api('/locations/' + S.locDetailId + '/equipment');
  const canManage = ['owner', 'advanced_admin', 'ceo', 'president', 'admin', 'hr', 'manager'].includes(S.user.role);
  $('locBody').innerHTML = `
    <div class="row-between"><h3 style="margin:0">Equipment & assets <span style="font-weight:400;color:var(--muted);font-size:.85rem">— ${eq.length}</span></h3>${canManage ? '<button class="btn" id="addEq">+ Add equipment</button>' : ''}</div>
    <div class="table-wrap" style="margin-top:1rem"><table><thead><tr>
      <th>Equipment</th><th>Category</th><th>Vendor</th><th>Maintenance</th><th>Next service</th><th>Warranty</th><th>Status</th>${canManage ? '<th></th>' : ''}
    </tr></thead><tbody>
      ${eq.length ? eq.map(e => `<tr>
        <td><strong>${esc(e.name)}</strong><div class="mono" style="font-size:.72rem;color:var(--muted)">${esc(e.model || '')}${e.serial ? ' · ' + esc(e.serial) : ''}</div></td>
        <td>${esc(e.category || '—')}</td>
        <td>${esc(e.vendor || '—')}${e.vendor_phone ? `<div class="mono" style="font-size:.72rem;color:var(--muted)">${esc(e.vendor_phone)}</div>` : ''}</td>
        <td>${esc(e.maintenance_freq || '—')}</td>
        <td>${nextServiceCell(e.next_service)}</td>
        <td>${esc(e.warranty_expiry || '—')}</td>
        <td>${equipStatusBadge(e.status)}</td>
        ${canManage ? `<td><div class="actions-cell"><button class="btn sm ghost" data-eqedit="${e.id}">Edit</button><button class="btn sm ghost" data-eqdel="${e.id}">Delete</button></div></td>` : ''}
      </tr>`).join('') : `<tr><td colspan="${canManage ? 8 : 7}" class="empty">No equipment recorded.</td></tr>`}
    </tbody></table></div>`;
  if (canManage) {
    $('addEq').onclick = () => equipmentModal(null);
    $('locBody').querySelectorAll('[data-eqedit]').forEach(b => b.onclick = () => equipmentModal(eq.find(x => x.id == b.dataset.eqedit)));
    $('locBody').querySelectorAll('[data-eqdel]').forEach(b => b.onclick = () => { const e = eq.find(x => x.id == b.dataset.eqdel); modal(`Delete “${e.name}”?`, [], async () => { await api('/locations/equipment/' + e.id, { method: 'DELETE' }); toast('Equipment removed'); renderLocDetail(); }, 'Delete'); });
  }
}
function equipmentModal(e) {
  const isNew = !e;
  modal(isNew ? 'Add equipment' : `Edit — ${e.name}`, [
    { key: 'name', label: 'Equipment name', value: e ? e.name : '' },
    { key: 'category', label: 'Category', value: e ? e.category : 'Cooking' },
    { key: 'model', label: 'Model', value: e ? e.model : '' },
    { key: 'serial', label: 'Serial #', value: e ? e.serial : '' },
    { key: 'vendor', label: 'Vendor', value: e ? e.vendor : '' },
    { key: 'vendor_phone', label: 'Vendor phone', value: e ? e.vendor_phone : '' },
    { key: 'purchase_date', label: 'Purchase date (YYYY-MM-DD)', value: e ? e.purchase_date : '' },
    { key: 'warranty_expiry', label: 'Warranty expiry', value: e ? e.warranty_expiry : '' },
    { key: 'maintenance_freq', label: 'Maintenance', type: 'select', options: ['monthly', 'quarterly', 'biannual', 'annual', 'as_needed'].map(x => ({ value: x, label: x })), value: e ? e.maintenance_freq : 'quarterly' },
    { key: 'last_service', label: 'Last service (YYYY-MM-DD)', value: e ? e.last_service : '' },
    { key: 'next_service', label: 'Next service (YYYY-MM-DD)', value: e ? e.next_service : '' },
    { key: 'status', label: 'Status', type: 'select', options: [{ value: 'operational', label: 'Operational' }, { value: 'needs_service', label: 'Needs service' }, { value: 'out_of_order', label: 'Out of order' }], value: e ? e.status : 'operational' },
    { key: 'notes', label: 'Notes', value: e ? e.notes : '' },
  ], async (v) => {
    if (isNew) { await api('/locations/' + S.locDetailId + '/equipment', { method: 'POST', body: JSON.stringify(v) }); toast('Equipment added'); }
    else { await api('/locations/equipment/' + e.id, { method: 'PUT', body: JSON.stringify(v) }); toast('Equipment updated'); }
    renderLocDetail();
  }, isNew ? 'Add equipment' : 'Save');
}

// ── Section: Staff (module with tabs) ──────────────────────────────────────
// Chip colour per role — populated from the registry at boot (roleChip()).
const ROLE_CHIP = {};
// Assignable access levels, highest rank first (from the registry).
const accessLevels = () => Object.keys(ROLE_DEFS).sort((a, b) => (roleDef(b).rank || 0) - (roleDef(a).rank || 0));

// Common restaurant job titles — suggestions for the profile field (free-text still allowed).
const JOB_TITLES = [
  'Server', 'Host / Front Desk', 'Busser', 'Food Runner', 'Cashier', 'Bartender', 'Barista',
  'Line Cook', 'Prep Cook', 'Wok Cook', 'Grill Cook', 'Broth Cook', 'Chef', 'Sous Chef', 'Head Chef',
  'Kitchen Assistant', 'Dishwasher', 'Shift Lead', 'Assistant Manager', 'Kitchen Manager',
  'General Manager', 'Manager', 'Inventory Support', 'Receiving Clerk', 'Delivery Driver', 'Catering Lead',
];
// A text input backed by a <datalist> — type freely or pick a suggestion.
const dlInput = (k, label, val, opts) => `<label class="pfl">${label}<input id="pf_${k}" list="dl_${k}" value="${esc(val == null ? '' : val)}" autocomplete="off" placeholder="Type or pick…" /><datalist id="dl_${k}">${opts.map(o => `<option value="${esc(o)}"></option>`).join('')}</datalist></label>`;
const STAFF_TABS = [['overview', 'Overview'], ['directory', 'Directory'], ['jobs', 'Jobs'], ['access', 'Access Levels'], ['activity', 'Activity Log']];
// The Activity Log (access trail) is owner/admin only.
const staffTabsFor = () => STAFF_TABS.filter(([k]) => k !== 'activity' || ORG_ADMIN.includes(S.user.role));
function renderStaffTabs() {
  const tabs = staffTabsFor();
  if (!S.staffTab || !tabs.some(([k]) => k === S.staffTab)) S.staffTab = 'overview';
  $('tabs').innerHTML = tabs.map(([k, l]) => `<button data-stab="${k}" class="${S.staffTab === k ? 'active' : ''}">${l}</button>`).join('');
  $('tabs').querySelectorAll('button').forEach(b => b.onclick = () => {
    if (b.dataset.stab === 'directory') { staffLetter = 'A'; staffSearch = ''; } // default to letter A
    S.staffTab = b.dataset.stab; renderStaffTabs(); renderStaffModule();
  });
}
function renderStaffModule() {
  $('view').innerHTML = '<div class="empty">Loading…</div>';
  ({ overview: renderStaffOverview, directory: renderStaffDirectory, jobs: renderJobsCatalog, access: renderAccessLevels, activity: renderActivityLog }[S.staffTab] || renderStaffOverview)();
}

let activityFilter = 'all';
async function renderActivityLog() {
  let rows;
  try { rows = await api('/activity' + (activityFilter === 'all' ? '' : '?event=' + activityFilter)); }
  catch (e) { return renderPlaceholder('Activity Log', '🧾', e.message); }
  const sBadge = (s) => s >= 500 ? 'out' : s >= 400 ? 'low' : 'ok';
  const label = (r) => {
    if (r.path === '/api/auth/login') return r.status === 200 ? 'signed in' : 'sign-in failed';
    return `${r.method} ${r.path.replace('/api', '')}`;
  };
  const tab = (k, l) => `<button class="btn sm ${activityFilter === k ? '' : 'ghost'}" data-af="${k}">${l}</button>`;
  $('view').innerHTML = `
    <div class="row-between"><h2 class="page">Activity Log <span style="font-weight:400;color:var(--muted);font-size:.9rem">— ${rows.length}</span></h2>
      <div class="actions-cell">${tab('all', 'All')}${tab('logins', 'Logins')}${tab('denied', 'Denied')}<button class="btn sm" id="expCsv">⬇ Export CSV</button></div></div>
    <p class="sub" style="color:var(--muted);margin-top:0">Every sign-in, change, and blocked attempt — who, what, status and IP. (Read-only page views aren't logged.)</p>
    <div class="table-wrap"><table><thead><tr><th>When (local)</th><th>Who</th><th>Action</th><th>Status</th><th>IP</th></tr></thead><tbody>
      ${rows.length ? rows.map(r => `<tr>
        <td class="mono" style="white-space:nowrap">${esc(fmtLocalTs(r.created_at))}</td>
        <td>${r.user_name ? `<strong>${esc(r.user_name)}</strong>${r.user_role ? ` <span class="badge ${ROLE_CHIP[r.user_role] || 'gray'}">${esc(roleLabel(r.user_role))}</span>` : ''}` : '<span style="color:var(--muted)">anonymous</span>'}${r.detail && r.detail.email && !r.user_role ? ` <span class="mono" style="color:var(--muted);font-size:.8rem">${esc(r.detail.email)}</span>` : ''}</td>
        <td>${esc(label(r))}</td>
        <td><span class="badge ${sBadge(r.status)}">${r.status}</span></td>
        <td class="mono" style="color:var(--muted)">${esc(r.ip || '—')}</td>
      </tr>`).join('') : '<tr><td colspan="5" class="empty">No activity recorded yet.</td></tr>'}
    </tbody></table></div>`;
  $('view').querySelectorAll('[data-af]').forEach(b => b.onclick = () => { activityFilter = b.dataset.af; renderActivityLog(); });
  $('expCsv').onclick = exportActivityCSV;
}

function csvCell(v) { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
async function exportActivityCSV() {
  const btn = $('expCsv'); const orig = btn.textContent; btn.textContent = 'Preparing…'; btn.disabled = true;
  try {
    const q = '/activity?' + (activityFilter === 'all' ? '' : 'event=' + activityFilter + '&') + 'limit=1000';
    const rows = await api(q);
    const act = (r) => r.path === '/api/auth/login' ? (r.status === 200 ? 'signed in' : 'sign-in failed') : `${r.method} ${r.path.replace('/api', '')}`;
    const headers = ['When (local)', 'Who', 'Role', 'Email', 'Action', 'Status', 'IP'];
    const lines = [headers.join(',')];
    for (const r of rows) lines.push([
      fmtLocalTs(r.created_at), r.user_name || '', r.user_role || '',
      (r.detail && r.detail.email) || '', act(r), r.status, r.ip || '',
    ].map(csvCell).join(','));
    const csv = '﻿' + lines.join('\r\n'); // BOM so Excel reads UTF-8
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url; a.download = `pho-ha-noi_activity-log_${activityFilter}_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
    toast(`Exported ${rows.length} rows to CSV`);
  } catch (e) { toast(e.message, true); }
  finally { btn.textContent = orig; btn.disabled = false; }
}

const STATUS_CHIP = { active: 'ok', inactive: 'out', vacation: 'blue', sick: 'low', on_leave: 'gold' };
const staffStatus = (u) => (!u.is_active ? 'inactive' : (u.work_status || 'active'));

async function renderStaffOverview() {
  let overview;
  try { overview = await api('/staff/overview'); }
  catch (e) { return renderPlaceholder('Staff', '👥', e.message); }
  const sum = (k) => overview.reduce((s, l) => s + (l[k] || 0), 0);
  $('view').innerHTML = `
    <h2 class="page">Staff Overview <span style="font-weight:400;color:var(--muted);font-size:.9rem">— ${sum('total')} across ${overview.length} locations</span></h2>
    <div class="kpis" style="margin-bottom:1rem">
      <div class="card"><div class="label">Active</div><div class="value ok">${sum('active')}</div></div>
      <div class="card"><div class="label">On vacation</div><div class="value">${sum('vacation')}</div></div>
      <div class="card"><div class="label">Sick</div><div class="value">${sum('sick')}</div></div>
      <div class="card"><div class="label">Inactive</div><div class="value bad">${sum('inactive')}</div></div>
    </div>
    <div class="table-wrap"><table><thead><tr>
      <th>Location</th><th>Manager</th><th class="num">Staff</th><th class="num">Active</th><th class="num">Vacation</th><th class="num">Sick</th><th class="num">Inactive</th>
    </tr></thead><tbody>
      ${overview.map(l => `<tr>
        <td><strong>${esc((l.location_name || '').replace('Pho Ha Noi — ', ''))}</strong></td>
        <td>${l.manager ? esc(l.manager) : '<span style="color:var(--muted)">— no manager —</span>'}</td>
        <td class="num"><strong>${l.total}</strong></td>
        <td class="num"><span class="badge ok">${l.active}</span></td>
        <td class="num">${l.vacation ? `<span class="badge blue">${l.vacation}</span>` : '0'}</td>
        <td class="num">${l.sick ? `<span class="badge low">${l.sick}</span>` : '0'}</td>
        <td class="num">${l.inactive ? `<span class="badge out">${l.inactive}</span>` : '0'}</td>
      </tr>`).join('')}
    </tbody></table></div>`;
}

// ── Job / task catalog ───────────────────────────────────────────────────────
const COMPLEXITY_CHIP = { low: 'ok', medium: 'blue', high: 'low' };
const JOB_DEPTS = ['Front House', 'Kitchen', 'Bar', 'Management'];
const NO_DEPT = 'Department Not Set';
async function renderJobsCatalog() {
  let jobs;
  try { jobs = await api('/schedule/jobs'); }
  catch (e) { return renderPlaceholder('Jobs', '🧾', e.message); }
  const canManage = ['owner', 'advanced_admin', 'ceo', 'president', 'admin', 'hr', 'manager'].includes(S.user.role);
  const active = jobs.filter(j => j.is_active);
  const byDept = {};
  active.forEach(j => { const d = j.department || NO_DEPT; (byDept[d] = byDept[d] || []).push(j); });
  const deptRank = (d) => { const i = JOB_DEPTS.indexOf(d); return i === -1 ? 99 : i; };   // unset sorts last
  const depts = Object.keys(byDept).sort((a, b) => deptRank(a) - deptRank(b) || a.localeCompare(b));
  const cx = (c) => `<span class="badge ${COMPLEXITY_CHIP[c] || 'gray'}">${esc(c || '—')}</span>`;
  const kindBadge = (k) => `<span class="badge ${k === 'specific' ? 'blue' : 'gray'}">${k === 'specific' ? 'specific' : 'standard'}</span>`;
  const section = (d) => `
    <h3 class="dept-head">${esc(d)} <span style="font-weight:400;color:var(--muted);font-size:.8rem">— ${byDept[d].length}</span></h3>
    <div class="table-wrap"><table><thead><tr>
      <th>Job ID</th><th>Job / task</th><th>Kind</th><th>Complexity</th><th class="num">Est.</th><th>Description &amp; instructions</th>${canManage ? '<th>Actions</th>' : ''}
    </tr></thead><tbody>
      ${byDept[d].map(j => `<tr>
        <td class="mono"><strong>${esc(j.code || '—')}</strong></td>
        <td><strong>${esc(j.name)}</strong>${j.notes ? `<div class="job-note">📌 ${esc(j.notes)}</div>` : ''}</td>
        <td>${kindBadge(j.kind)}</td>
        <td>${cx(j.complexity)}</td>
        <td class="num">${j.est_minutes != null ? j.est_minutes + 'm' : '—'}</td>
        <td class="job-desc">${esc(j.description || '—')}</td>
        ${canManage ? `<td><div class="actions-cell">
          <button class="btn sm ghost" data-jedit="${j.id}">Edit</button>
          <button class="btn sm ghost" data-jretire="${j.id}">Retire</button></div></td>` : ''}
      </tr>`).join('')}
    </tbody></table></div>`;
  const specificCount = active.filter(j => j.kind === 'specific').length;
  $('view').innerHTML = `
    <div class="row-between"><h2 class="page">Jobs <span style="font-weight:400;color:var(--muted);font-size:.9rem">— ${active.length} active</span></h2>
      ${canManage ? '<button class="btn" id="addJob">+ Add job</button>' : '<span class="badge gray">View only</span>'}</div>
    <p class="sub" style="color:var(--muted);margin-top:0"><span class="badge gray">standard</span> role duties assigned when building the weekly schedule; <span class="badge blue">specific</span> (${specificCount}) day-of tasks the manager assigns to working staff on the <strong>Day Tasks</strong> tab.</p>
    ${depts.length ? depts.map(section).join('') : '<div class="empty">No jobs in the catalog yet.</div>'}`;
  if (canManage) {
    $('addJob').onclick = () => jobModal(null);
    $('view').querySelectorAll('[data-jedit]').forEach(b => b.onclick = () => jobModal(jobs.find(j => j.id == b.dataset.jedit)));
    $('view').querySelectorAll('[data-jretire]').forEach(b => b.onclick = () => {
      const j = jobs.find(x => x.id == b.dataset.jretire);
      modal(`Retire “${j.name}”?`, [], async () => { await api('/schedule/jobs/' + j.id, { method: 'DELETE' }); toast('Job retired'); renderJobsCatalog(); }, 'Retire');
    });
  }
}

function jobModal(job) {
  const isNew = !job;
  const j = job || {};
  const host = $('modalHost');
  const opt = (v, sel) => `<option value="${esc(v)}" ${v === sel ? 'selected' : ''}>${esc(v || '—')}</option>`;
  host.innerHTML = `<div class="modal-bg"><div class="modal modal-wide"><h3>${isNew ? 'Add job / task' : 'Edit — ' + esc(j.name)}</h3>
    <div class="err" id="mErr"></div>
    <div class="form-grid">
      <label>Job ID<input id="j_code" value="${esc(j.code || '')}" placeholder="e.g. FOH-08" /></label>
      <label>Job / task name<input id="j_name" value="${esc(j.name || '')}" /></label>
      <label>Department<select id="j_department"><option value="" ${!(j.department || '') ? 'selected' : ''}>${esc(NO_DEPT)}</option>${JOB_DEPTS.map(d => opt(d, j.department || '')).join('')}</select></label>
      <label>Kind<select id="j_kind"><option value="standard" ${(j.kind || 'standard') === 'standard' ? 'selected' : ''}>Standard (schedule duty)</option><option value="specific" ${j.kind === 'specific' ? 'selected' : ''}>Specific (day task)</option></select></label>
      <label>Complexity<select id="j_complexity">${['low', 'medium', 'high'].map(c => opt(c, j.complexity || 'medium')).join('')}</select></label>
      <label>Est. minutes <span style="color:var(--muted);font-weight:400">(required for day tasks)</span><input id="j_est_minutes" type="number" min="0" value="${j.est_minutes != null ? j.est_minutes : ''}" /></label>
    </div>
    <label class="pfl">Description / instructions<textarea id="j_description" rows="3">${esc(j.description || '')}</textarea></label>
    <label class="pfl">Notes<textarea id="j_notes" rows="2">${esc(j.notes || '')}</textarea></label>
    <div class="actions"><button class="btn ghost" id="mCancel">Cancel</button><button class="btn" id="mOk">${isNew ? 'Create job' : 'Save'}</button></div>
  </div></div>`;
  const close = () => host.innerHTML = '';
  $('mCancel').onclick = close;
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
  $('mOk').onclick = async () => {
    const body = {};
    ['code', 'name', 'department', 'kind', 'complexity', 'est_minutes', 'description', 'notes'].forEach(k => { body[k] = $('j_' + k).value; });
    if (body.kind === 'specific') {
      const est = parseInt(body.est_minutes, 10);
      if (!Number.isFinite(est) || est <= 0) { $('mErr').textContent = 'Estimated minutes is required for a day task (a positive number).'; return; }
    }
    try {
      if (isNew) await api('/schedule/jobs', { method: 'POST', body: JSON.stringify(body) });
      else await api('/schedule/jobs/' + j.id, { method: 'PUT', body: JSON.stringify(body) });
      toast(isNew ? 'Job added' : 'Job updated'); close(); renderJobsCatalog();
    } catch (e) { $('mErr').textContent = e.message; }
  };
}

let staffSearch = '';
let staffLetter = 'A';
const letterOf = (u) => { const L = (u.name.trim()[0] || '#').toUpperCase(); return /[A-Z]/.test(L) ? L : '#'; };
// Editing rights in the Staff directory. Owner/admin edit anyone; managers edit
// their own store's staff (all-location managers: any store) but never an
// owner/admin account. Only owner/admin can Add staff or change access level /
// home location.
const MGR_EDIT_ROLES = ['owner', 'advanced_admin', 'admin', 'general_manager', 'regional_manager', 'manager', 'assistant_manager', 'kitchen_manager'];
const ALL_SCOPE_ROLES = ['owner', 'advanced_admin', 'ceo', 'president', 'admin', 'hr', 'general_manager', 'regional_manager'];
function canEditStaffRow(u) {
  const r = S.user.role;
  if (ORG_ADMIN.includes(r)) return true;
  if (!MGR_EDIT_ROLES.includes(r)) return false;
  if (ORG_ADMIN.includes(u.role)) return false;
  if (ALL_SCOPE_ROLES.includes(r)) return true;
  return String(u.location_id) === String(S.user.location_id);
}
const canEditAccountFields = () => ORG_ADMIN.includes(S.user.role);
// Load a person's full record, then open the combined edit form.
async function openStaffEdit(id) {
  try {
    const [d, locations, staff] = await Promise.all([
      api('/staff/' + id + '/profile'),
      api('/inventory/locations?type=staffable').catch(() => S.locations || []),
      api('/staff').catch(() => []),
    ]);
    staffProfileEdit(d, locations, staff);
  } catch (e) { toast(e.message, true); }
}

async function renderStaffDirectory() {
  let rows, locations;
  try { [rows, locations] = await Promise.all([api('/staff'), api('/inventory/locations?type=staffable').catch(() => S.locations)]); }
  catch (e) { return renderPlaceholder('Staff', '👥', e.message); }
  const canAdd = ORG_ADMIN.includes(S.user.role);
  const isManagerish = MGR_EDIT_ROLES.includes(S.user.role);
  const q = staffSearch.trim().toLowerCase();
  const qDigits = q.replace(/\D+/g, '');
  const searching = q.length > 0;
  // Match name/email/role/code, the current phone, and any PREVIOUS login numbers
  // (prev_phones). A digit query also matches phone digits so a formatted number works.
  const matches = (u) => {
    const hay = (u.name + ' ' + u.email + ' ' + (u.phone || '') + ' ' + u.role + ' ' + (u.employee_code || '') + ' ' + (u.prev_phones || '')).toLowerCase();
    if (hay.includes(q)) return true;
    if (qDigits.length >= 3) return ((u.phone || '') + ' ' + (u.prev_phones || '')).replace(/\D+/g, '').includes(qDigits);
    return false;
  };
  // Which first-letters actually have people (for the A–Z bar).
  const present = new Set(rows.map(letterOf));
  const shown = (searching ? rows.filter(matches) : rows.filter(u => letterOf(u) === staffLetter))
    .slice().sort((a, b) => a.name.localeCompare(b.name));

  // A–Z bar (plus '#' only if some name is non-alphabetic).
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').concat(present.has('#') ? ['#'] : []);
  const bar = letters.map(L => {
    const has = present.has(L);
    const active = !searching && L === staffLetter;
    return `<button type="button" class="ltr${active ? ' active' : ''}" data-ltr="${L}"${has ? '' : ' disabled'}>${L}</button>`;
  }).join('');

  let body = '';
  if (!shown.length) body = `<tr><td colspan="7" class="empty">${searching ? 'No staff match your search.' : 'No staff with names starting “' + staffLetter + '”.'}</td></tr>`;
  else {
    for (const u of shown) {
      const st = staffStatus(u);
      body += `<tr>
        <td><a href="#" class="staff-link" data-prof="${u.id}"><strong>${esc(u.name)}</strong></a>${u.job_title ? `<div class="job-title-sub">${esc(u.job_title)}</div>` : ''}</td>
        <td class="mono">${esc(u.employee_code || '—')}</td>
        <td class="mono">${esc(fmtPhone(u.phone))}</td>
        <td><span class="badge ${ROLE_CHIP[u.role] || 'gray'}">${esc(roleLabel(u.role))}</span></td>
        <td>${esc((u.location_name || 'All locations').replace('Pho Ha Noi — ', ''))}</td>
        <td><span class="badge ${STATUS_CHIP[st] || 'gray'}">${st}</span></td>
        <td><div class="actions-cell">
          <button class="btn sm" data-sact="view" data-id="${u.id}">View</button>
          ${canEditStaffRow(u) ? `<button class="btn sm ghost" data-sact="edit" data-id="${u.id}">Edit</button>
          <button class="btn sm ghost" data-sact="pw" data-id="${u.id}">Reset password</button>
          <button class="btn sm ghost" data-sact="toggle" data-id="${u.id}">${u.is_active ? 'Deactivate' : 'Activate'}</button>` : ''}
        </div></td>
      </tr>`;
    }
  }
  $('view').innerHTML = `
    <div class="row-between"><h2 class="page">Staff Directory <span style="font-weight:400;color:var(--muted);font-size:.9rem">— ${rows.length} accounts</span></h2>
      ${canAdd ? '<div style="display:flex;gap:.5rem;flex-wrap:wrap"><button class="btn ghost" id="sendLogin">📱 Send Login Info to new Staff</button><button class="btn" id="addStaff">+ Add staff</button></div>' : (isManagerish ? '' : '<span class="badge gray">View only</span>')}</div>
    <div class="letter-bar">${bar}</div>
    <div style="margin:.7rem 0 1rem"><input id="staffSearch" placeholder="Search by name, phone (incl. previous), code, email or role…" value="${esc(staffSearch)}" style="max-width:360px" />
      ${searching ? `<span style="color:var(--muted);font-size:.85rem;margin-left:.5rem">${shown.length} match${shown.length === 1 ? '' : 'es'}</span>` : ''}</div>
    <div class="table-wrap"><table><thead><tr>
      <th>Name</th><th>Code</th><th>Phone (login)</th><th>Role</th><th>Location</th><th>Status</th><th>Actions</th>
    </tr></thead><tbody>${body}</tbody></table></div>`;

  // A–Z letter bar — clicking a letter filters to it and clears any search.
  $('view').querySelectorAll('[data-ltr]').forEach(b => b.onclick = () => {
    staffLetter = b.dataset.ltr; staffSearch = ''; renderStaffDirectory();
  });
  const search = $('staffSearch');
  search.oninput = () => { staffSearch = search.value; const pos = search.selectionStart; renderStaffDirectory().then(() => { const s = $('staffSearch'); if (s) { s.focus(); s.setSelectionRange(pos, pos); } }); };
  // Profile link + View button — available to anyone who can see the directory.
  $('view').querySelectorAll('[data-prof]').forEach(a => a.onclick = (e) => { e.preventDefault(); renderStaffProfile(a.dataset.prof); });
  $('view').querySelectorAll('[data-sact]').forEach(b => b.onclick = () => {
    const u = rows.find(x => x.id == b.dataset.id);
    const act = b.dataset.sact;
    if (act === 'view') renderStaffProfile(u.id);
    else if (act === 'edit') openStaffEdit(u.id);
    else if (act === 'pw') resetStaffPassword(u);
    else if (act === 'toggle') toggleStaff(u);
  });
  if (canAdd) { $('addStaff').onclick = () => renderStaffAdd(locations); $('sendLogin').onclick = () => openSendLogin(rows); }
}

// Pick a staff member (searchable list) and TEXT them their portal login. Resets their password
// to the default; the preview shows the exact message. Backend: POST /staff/:id/send-login.
const SL_LANGS = [['en', 'English'], ['vi', 'Tiếng Việt'], ['es', 'Español']];
function openSendLogin(rows) {
  const host = $('modalHost');
  const DEFAULT_PW = '12345678';
  const active = (rows || []).filter(u => u.is_active !== 0 && u.phone);
  let selId = null, q = '', lang = 'en', preview = '';
  // Fetch the preview for the selected staff + language; update the <pre> in place.
  const loadPreview = async () => {
    const forId = selId, forLang = lang;
    preview = ''; const m = $('slMsg'); if (m) m.textContent = 'Loading preview…';
    try { const d = await api('/staff/' + forId + '/login-message?lang=' + forLang); if (selId === forId && lang === forLang) { preview = d.message; const m2 = $('slMsg'); if (m2) m2.textContent = preview; } }
    catch { if (selId === forId && lang === forLang) { const m2 = $('slMsg'); if (m2) m2.textContent = '(could not load preview)'; } }
  };
  const render = () => {
    const ql = q.trim().toLowerCase(), qd = ql.replace(/\D+/g, '');
    const list = active.filter(u => !ql
      || (u.name + ' ' + (u.phone || '') + ' ' + roleLabel(u.role)).toLowerCase().includes(ql)
      || (qd.length >= 3 && (u.phone || '').replace(/\D+/g, '').includes(qd)))
      .sort((a, b) => a.name.localeCompare(b.name)).slice(0, 60);
    const sel = active.find(u => u.id == selId);
    host.innerHTML = `<div class="modal-bg"><div class="modal" style="max-width:540px">
      <div class="row-between"><h3 style="margin:0">📱 Send login info by text</h3><button class="btn sm ghost" id="slX">✕</button></div>
      <p class="modal-note" style="margin:.4rem 0 .6rem">Texts the staff member their portal login. This <strong>resets their password to the default (${DEFAULT_PW})</strong> so it works right away; they change it after first login.</p>
      <div class="seg" style="margin-bottom:.6rem">${SL_LANGS.map(([k, l]) => `<button type="button" class="seg-btn${lang === k ? ' active' : ''}" data-lang="${k}">${esc(l)}</button>`).join('')}</div>
      <input id="slSearch" placeholder="Search staff by name or phone…" value="${esc(q)}" style="width:100%">
      <div class="sl-list">${list.length ? list.map(u => `<button type="button" class="sl-item${u.id == selId ? ' sel' : ''}" data-pick="${u.id}"><strong>${esc(u.name)}</strong> <span class="muted">${esc(fmtPhone(u.phone))} · ${esc(roleLabel(u.role))}${u.location_name ? ' · ' + esc(shortLoc(u.location_name)) : ''}</span></button>`).join('') : '<div class="empty" style="padding:.8rem">No active staff with a phone number match.</div>'}</div>
      ${sel ? `<div class="muted" style="font-size:.8rem;margin:.5rem 0 .3rem">Message to <strong>${esc(fmtPhone(sel.phone))}</strong>:</div><pre class="sl-msg" id="slMsg">${esc(preview || 'Loading preview…')}</pre>` : '<div class="muted" style="margin:.6rem 0">Pick a staff member to text their login.</div>'}
      <div class="actions"><button class="btn ghost" id="slCancel">Cancel</button><button class="btn" id="slSend"${sel ? '' : ' disabled'}>📱 Send text${sel ? ' to ' + esc(fmtPhone(sel.phone)) : ''}</button></div>
    </div></div>`;
    const close = () => { host.innerHTML = ''; };
    $('slX').onclick = close; $('slCancel').onclick = close;
    host.querySelectorAll('[data-lang]').forEach(b => b.onclick = () => { lang = b.dataset.lang; render(); if (selId) loadPreview(); });
    const search = $('slSearch');
    search.oninput = () => { q = search.value; const pos = search.selectionStart; render(); const s = $('slSearch'); if (s) { s.focus(); s.setSelectionRange(pos, pos); } };
    host.querySelectorAll('[data-pick]').forEach(b => b.onclick = () => { selId = b.dataset.pick; preview = ''; render(); loadPreview(); });
    const sendBtn = $('slSend');
    if (sendBtn && sel) sendBtn.onclick = async () => {
      sendBtn.disabled = true; sendBtn.textContent = 'Sending…';
      try {
        const r = await api('/staff/' + sel.id + '/send-login', { method: 'POST', body: JSON.stringify({ lang }) });
        if (r.sent) toast(`✅ Login info texted to ${sel.name} (${r.to})`);
        else toast(`Password reset for ${sel.name}, but SMS isn't configured — nothing was sent.`, true);
        close();
      } catch (e) { toast(e.message, true); sendBtn.disabled = false; sendBtn.textContent = '📱 Send text to ' + fmtPhone(sel.phone); }
    };
  };
  render();
}

// ── Staff profile (full HR record) ───────────────────────────────────────────
async function renderStaffProfile(id) {
  let d, locations, staff;
  try { [d, locations, staff] = await Promise.all([api('/staff/' + id + '/profile'), api('/inventory/locations').catch(() => S.locations || []), api('/staff').catch(() => [])]); }
  catch (e) { return renderPlaceholder('Staff', '👥', e.message); }
  const canEdit = canEditStaffRow(d);
  const p = d.profile || {};
  const shortLoc = (n) => (n || '').replace('Pho Ha Noi — ', '');
  const locName = (lid) => { const l = (locations || []).find(x => x.id == lid); return l ? shortLoc(l.name) : ''; };
  const assigned = (d.assigned_location_ids || []).map(locName).filter(Boolean).join(', ');
  const F = (l, v) => `<div class="pf"><span class="pl">${l}</span><span class="pv">${v ? esc(v) : '—'}</span></div>`;
  $('view').innerHTML = `
    <div class="row-between">
      <button class="btn sm ghost" id="backDir">← Directory</button>
      ${canEdit ? `<div class="actions-cell">
        <button class="btn sm ghost" id="profPw">Reset password</button>
        <button class="btn sm ghost" id="profToggle">${d.is_active ? 'Deactivate' : 'Activate'}</button>
        <button class="btn" id="editProf">Edit profile</button>
      </div>` : '<span class="badge gray">View only</span>'}
    </div>
    <h2 class="page" style="margin-top:.6rem">${esc(d.name)} <span class="badge ${ROLE_CHIP[d.role] || 'gray'}">${esc(roleLabel(d.role))}</span> ${d.is_active ? '<span class="badge ok">Active</span>' : '<span class="badge out">Inactive</span>'}</h2>
    <p class="sub" style="color:var(--muted);margin-top:0">${p.job_title ? '<strong>' + esc(p.job_title) + '</strong> · ' : ''}${esc(shortLoc(d.location_name) || 'All locations')} · joined ${esc((d.created_at || '').slice(0, 10))}</p>
    <div class="prof-cols">
      <div class="section"><h3>Personal</h3>${F('Preferred name', p.preferred_name)}${F('Legal name', [p.legal_first_name, p.legal_last_name].filter(Boolean).join(' '))}${F('Date of birth', p.dob)}${F('Gender', p.gender)}${F('Personal ID', p.personal_id)}${F('Employee code', p.employee_code)}</div>
      <div class="section"><h3>Contact</h3>${F('Work email', /@staff\.phohanoi\.local$/.test(d.email || '') ? '' : d.email)}${F('Personal email', p.personal_email)}${F('Mobile', p.phone)}${F('Alt phone', p.alt_phone)}${F('Preferred contact', p.preferred_contact)}${(d.phone_history && d.phone_history.length) ? F('Previous login numbers', d.phone_history.map(h => fmtPhone(h.old_phone)).filter(Boolean).join(', ')) : ''}</div>
      <div class="section"><h3>Mailing address</h3>${F('Address', [p.address_line1, p.address_line2].filter(Boolean).join(', '))}${F('City', p.city)}${F('State', p.state)}${F('Postal code', p.postal_code)}${F('Country', p.country)}</div>
      <div class="section"><h3>Emergency contact</h3>${F('Name', p.emergency_name)}${F('Relationship', p.emergency_relation)}${F('Phone', p.emergency_phone)}</div>
      <div class="section"><h3>Employment</h3>${F('Job title', p.job_title)}${F('Department', p.department)}${F('Type', p.employment_type)}${F('Hire date', p.hire_date)}${F('Termination date', p.termination_date)}${F('Supervisor', d.supervisor ? d.supervisor.name : '')}${F('Home location', shortLoc(d.location_name) || 'All locations')}${F('Also works at', assigned)}</div>
      <div class="section"><h3>Payroll</h3>${F('Pay type', p.pay_type)}${F('Pay rate', d.hourly_rate ? ('$' + d.hourly_rate + '/hr') : '')}${F('Payroll ref', p.payroll_ref)}<p class="sub" style="color:var(--muted);font-size:.76rem;margin:.5rem 0 0">SSN &amp; bank details are intentionally not stored here — keep those in your payroll provider.</p></div>
      <div class="section" style="grid-column:1/-1"><h3>Skills &amp; notes</h3>${F('Skills / roles', p.skills)}${F('Notes', p.notes)}</div>
      ${canEdit ? `<div class="section" style="grid-column:1/-1"><h3>Documents</h3>
        <p class="sub" style="color:var(--muted);font-size:.78rem;margin:0 0 .5rem">Signed contracts, certificates, licenses, scans — images, PDF, Word/Excel or text (max 25&nbsp;MB each).</p>
        <div class="doc-upload">
          <label class="msg-attach-btn" title="Choose a file">📎 <span id="docFileName">Choose file…</span><input type="file" id="docFile" accept="image/*,application/pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv" hidden></label>
          <input id="docNote" class="fld" placeholder="Note (e.g. Signed contract 2026)" style="flex:1;min-width:160px" />
          <button class="btn sm" id="docUpload">Upload</button>
        </div>
        <div class="doc-err err" id="docErr"></div>
        <div id="docList" class="doc-list"><div class="sub" style="color:var(--muted)">Loading…</div></div>
      </div>` : ''}
    </div>`;
  $('backDir').onclick = () => renderStaffModule();
  if (canEdit) wireStaffDocs(d.id);
  if (canEdit) {
    $('editProf').onclick = () => staffProfileEdit(d, locations, staff);
    $('profPw').onclick = () => resetStaffPassword({ id: d.id, name: d.name });
    $('profToggle').onclick = () => {
      modal(`${d.is_active ? 'Deactivate' : 'Activate'} ${d.name}?`, [], async () => {
        await api('/staff/' + d.id, { method: 'PUT', body: JSON.stringify({ is_active: !d.is_active }) });
        toast(d.is_active ? 'Account deactivated' : 'Account activated'); renderStaffProfile(d.id);
      }, d.is_active ? 'Deactivate' : 'Activate');
    };
  }
}

// ── Staff document holder ────────────────────────────────────────────────────
const fmtBytes = (n) => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n >= 1024 ? Math.round(n / 1024) + ' KB' : (n || 0) + ' B';
const docIcon = (m) => /^image\//.test(m || '') ? '🖼️' : /pdf/.test(m) ? '📕' : /word|wordprocessing|msword/.test(m) ? '📘' : /sheet|excel/.test(m) ? '📗' : /presentation|powerpoint/.test(m) ? '📙' : '📄';

async function wireStaffDocs(userId) {
  const fileInp = $('docFile'), nameSpan = $('docFileName');
  if (fileInp) fileInp.onchange = () => { nameSpan.textContent = fileInp.files[0] ? fileInp.files[0].name : 'Choose file…'; };
  if ($('docUpload')) $('docUpload').onclick = () => uploadStaffDoc(userId);
  await loadStaffDocs(userId);
}

async function loadStaffDocs(userId) {
  const el = $('docList'); if (!el) return;
  let d;
  try { d = await api(`/staff/${userId}/documents`); }
  catch (e) { el.innerHTML = `<div class="sub" style="color:var(--muted)">${esc(e.message)}</div>`; return; }
  if (!d.documents.length) { el.innerHTML = '<div class="sub" style="color:var(--muted)">No documents yet.</div>'; return; }
  el.innerHTML = d.documents.map(x => `<div class="doc-item">
    <button class="doc-open" data-open="${x.id}" title="View / download">${docIcon(x.mime)} ${esc(x.filename || 'document')}</button>
    <div class="doc-info">${x.note ? `<span class="doc-note">${esc(x.note)}</span>` : '<span class="doc-note" style="color:var(--muted)">— no note —</span>'}
      <span class="doc-sub">${fmtBytes(x.byte_size)}${x.uploaded_by_name ? ' · ' + esc(x.uploaded_by_name) : ''} · ${esc((x.created_at || '').slice(0, 10))}</span></div>
    <div class="doc-actions"><button class="btn sm ghost" data-editnote="${x.id}" data-note="${esc(x.note || '')}">Note</button><button class="btn sm ghost" data-deldoc="${x.id}" title="Remove">✕</button></div>
  </div>`).join('');
  el.querySelectorAll('[data-open]').forEach(b => b.onclick = () => openStaffDoc(userId, b.dataset.open));
  el.querySelectorAll('[data-deldoc]').forEach(b => b.onclick = () => deleteStaffDoc(userId, b.dataset.deldoc));
  el.querySelectorAll('[data-editnote]').forEach(b => b.onclick = () => editDocNote(userId, b.dataset.editnote, b.dataset.note));
}

async function uploadStaffDoc(userId) {
  const f = $('docFile').files[0], note = $('docNote').value.trim();
  const err = $('docErr'); err.textContent = '';
  if (!f) { err.textContent = 'Choose a file to upload.'; return; }
  $('docUpload').disabled = true;
  try {
    const qs = `?filename=${encodeURIComponent(f.name || '')}${note ? '&note=' + encodeURIComponent(note) : ''}`;
    const res = await fetch(`/api/staff/${userId}/documents${qs}`, {
      method: 'POST', headers: { 'Content-Type': f.type || 'application/octet-stream', Authorization: 'Bearer ' + S.token }, body: f });
    if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(d.error || 'Upload failed'); }
    $('docFile').value = ''; $('docFileName').textContent = 'Choose file…'; $('docNote').value = '';
    toast('Document uploaded'); loadStaffDocs(userId);
  } catch (e) { err.textContent = e.message; }
  finally { $('docUpload').disabled = false; }
}

async function openStaffDoc(userId, docId) {
  try {
    const res = await fetch(`/api/staff/${userId}/documents/${docId}`, { headers: { Authorization: 'Bearer ' + S.token } });
    if (!res.ok) { toast('Could not open document', true); return; }
    const url = URL.createObjectURL(await res.blob());
    window.open(url, '_blank');
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch { toast('Could not open document', true); }
}

async function deleteStaffDoc(userId, docId) {
  if (!confirm('Remove this document? This cannot be undone.')) return;
  try { await api(`/staff/${userId}/documents/${docId}`, { method: 'DELETE' }); toast('Document removed'); loadStaffDocs(userId); }
  catch (e) { toast(e.message, true); }
}

function editDocNote(userId, docId, current) {
  modal('Document note', [{ key: 'note', label: 'Note', value: current, placeholder: 'e.g. Signed contract 2026' }], async (v) => {
    await api(`/staff/${userId}/documents/${docId}`, { method: 'PUT', body: JSON.stringify({ note: v.note }) });
    toast('Note updated'); loadStaffDocs(userId);
  }, 'Save');
}

function staffProfileEdit(d, locations, staff) {
  const p = d.profile || {};
  const assigned = new Set((d.assigned_location_ids || []).map(String));
  const inp = (k, label, val, type = 'text') => `<label class="pfl">${label}<input id="pf_${k}" type="${type}" value="${esc(val == null ? '' : val)}" /></label>`;
  const selRaw = (k, label, val, opts) => `<label class="pfl">${label}<select id="pf_${k}">${opts.map(o => `<option value="${esc(o.v)}" ${String(o.v) === String(val || '') ? 'selected' : ''}>${esc(o.n)}</option>`).join('')}</select></label>`;
  const selS = (k, label, val, arr) => selRaw(k, label, val, arr.map(x => ({ v: x, n: x || '—' })));
  const supOpts = [{ v: '', n: '—' }].concat((staff || []).filter(s => s.id != d.id).map(s => ({ v: s.id, n: s.name })));
  $('view').innerHTML = `
    <div class="row-between"><h2 class="page">Edit — ${esc(d.name)}</h2>
      <div><button class="btn ghost" id="cancelProf">Cancel</button> <button class="btn" id="saveProf">Save</button></div></div>
    <div class="prof-cols">
      <div class="section"><h3>Account</h3>${inp('name', 'Full name', d.name)}
        ${inp('acct_phone', 'Login phone — 10 digits', d.phone || '', 'tel')}
        ${inp('acct_email', 'Work email (optional)', /@staff\.phohanoi\.local$/.test(d.email || '') ? '' : (d.email || ''), 'email')}
        ${canEditAccountFields()
          ? selRaw('role', 'Role', d.role, accessLevels().filter(r => r !== 'owner' || S.user.role === 'owner').map(r => ({ v: r, n: roleLabel(r) })).sort((a, b) => a.n.localeCompare(b.n)))
            + selRaw('location_id', 'Home location', d.location_id || '', [{ v: '', n: 'All locations (owner/admin)' }].concat((locations || []).map(l => ({ v: l.id, n: (l.name || '').replace('Pho Ha Noi — ', '') }))))
          : `<label class="pfl">Role<input type="text" value="${esc(roleLabel(d.role))}" disabled /></label><label class="pfl">Home location<input type="text" value="${esc((d.location_name || 'All locations').replace('Pho Ha Noi — ', ''))}" disabled /></label>`}
        ${canEditAccountFields() ? `<div class="access-overrides" style="margin-top:.5rem;border-top:1px solid var(--line);padding-top:.5rem">
          <div style="font-size:.82rem;color:var(--muted);font-weight:600;margin-bottom:.3rem">Access overrides</div>
          <label class="chk"><input type="checkbox" id="pf_view_all_locations" ${d.view_all_locations ? 'checked' : ''}/> 🌐 Sees all locations <span style="color:var(--muted)">— view &amp; work across every store, not just their home location</span></label>
          <label class="chk"><input type="checkbox" id="pf_read_only" ${d.read_only ? 'checked' : ''}/> 👁️ Read-only <span style="color:var(--muted)">— can look but not change anything</span></label>
          ${(roleScopeOf(d.role) === 'location' && roleHasCap(d.role, 'manage')) ? (() => {
            const extra = new Set((d.extra_location_ids || []).map(String));
            const opts = (locations || []).filter(l => (l.type || 'restaurant') === 'restaurant' && String(l.id) !== String(d.location_id));
            return `<div id="pf_extra_locs" style="margin-top:.45rem">
              <div style="font-size:.82rem;color:var(--muted);margin-bottom:.2rem">🏪 Can also manage these locations <span>— this manager can view and schedule staff at each store you tick, on top of their home location</span></div>
              <div class="loc-checks">${opts.map(l => `<label class="chk"><input type="checkbox" data-extraloc="${l.id}" ${extra.has(String(l.id)) ? 'checked' : ''}/> <span>${esc((l.name || '').replace('Pho Ha Noi — ', ''))}</span></label>`).join('')}</div>
            </div>`;
          })() : ''}
        </div>` : ''}</div>
      <div class="section"><h3>Personal</h3>${inp('preferred_name', 'Preferred name', p.preferred_name)}${inp('legal_first_name', 'Legal first name', p.legal_first_name)}${inp('legal_last_name', 'Legal last name', p.legal_last_name)}${inp('dob', 'Date of birth', p.dob, 'date')}${inp('gender', 'Gender', p.gender)}${inp('personal_id', 'Personal ID (enter 9 digits to change)', p.personal_id)}${inp('employee_code', 'Employee code (6 digits)', p.employee_code)}</div>
      <div class="section"><h3>Contact</h3>${inp('personal_email', 'Personal email', p.personal_email, 'email')}${inp('phone', 'Mobile', p.phone)}${inp('alt_phone', 'Alt phone', p.alt_phone)}${selS('preferred_contact', 'Preferred contact', p.preferred_contact, ['', 'email', 'phone', 'text'])}</div>
      <div class="section"><h3>Mailing address</h3>${inp('address_line1', 'Address line 1', p.address_line1)}${inp('address_line2', 'Address line 2', p.address_line2)}${inp('city', 'City', p.city)}${inp('state', 'State', p.state)}${inp('postal_code', 'Postal code', p.postal_code)}${inp('country', 'Country', p.country || 'USA')}</div>
      <div class="section"><h3>Emergency contact</h3>${inp('emergency_name', 'Name', p.emergency_name)}${inp('emergency_relation', 'Relationship', p.emergency_relation)}${inp('emergency_phone', 'Phone', p.emergency_phone)}</div>
      <div class="section"><h3>Employment</h3>${dlInput('job_title', 'Job title', p.job_title, JOB_TITLES)}${inp('department', 'Department', p.department)}${selS('employment_type', 'Type', p.employment_type, ['', 'full_time', 'part_time', 'seasonal', 'contract'])}${selS('status', 'Status', p.status || 'active', ['active', 'vacation', 'sick', 'on_leave', 'inactive'])}${inp('hire_date', 'Hire date', p.hire_date, 'date')}${inp('termination_date', 'Termination date', p.termination_date, 'date')}${selRaw('supervisor_id', 'Supervisor', p.supervisor_id, supOpts)}</div>
      <div class="section"><h3>Payroll</h3>${selS('pay_type', 'Pay type', p.pay_type, ['', 'hourly', 'salary'])}${inp('hourly_rate', 'Pay rate ($/hr)', d.hourly_rate, 'number')}${inp('payroll_ref', 'Payroll reference', p.payroll_ref)}</div>
      <div class="section"><h3>Also works at (transfers)</h3><div class="loc-checks">${(locations || []).map(l => `<label class="chk"><input type="checkbox" data-loc="${l.id}" ${assigned.has(String(l.id)) ? 'checked' : ''} /> <span>${esc((l.name || '').replace('Pho Ha Noi — ', ''))}</span></label>`).join('')}</div></div>
      <div class="section" style="grid-column:1/-1"><h3>Skills &amp; notes</h3>${inp('skills', 'Skills / roles (comma-separated)', p.skills)}<label class="pfl">Notes<textarea id="pf_notes" rows="3">${esc(p.notes || '')}</textarea></label></div>
    </div>`;
  $('cancelProf').onclick = () => renderStaffProfile(d.id);
  $('saveProf').onclick = async () => {
    const body = {};
    $('view').querySelectorAll('[id^="pf_"]').forEach(el => { body[el.id.slice(3)] = el.value; });
    body.assigned_location_ids = [...$('view').querySelectorAll('[data-loc]:checked')].map(c => c.dataset.loc);
    // Split account fields (users table) from HR profile fields. Access level and
    // home location only travel when the editor is owner/admin.
    const account = {};
    if (body.name !== undefined) { account.name = body.name; delete body.name; }
    // Login phone lives on the account (users table), not the HR profile.
    if (body.acct_phone !== undefined) {
      const digits = (body.acct_phone || '').replace(/\D+/g, '');
      delete body.acct_phone;
      if (digits) { if (digits.length !== 10) { toast('Login phone must be 10 digits.', true); return; } account.phone = digits; }
    }
    // Work email is an account field too (optional; blank falls back to a placeholder).
    if (body.acct_email !== undefined) { account.email = (body.acct_email || '').trim(); delete body.acct_email; }
    if (canEditAccountFields()) {
      if (body.role !== undefined) { account.role = body.role; delete body.role; }
      if (body.location_id !== undefined) { account.location_id = body.location_id; delete body.location_id; }
      // Access overrides are account fields and read from the checkboxes directly
      // (the pf_ value loop captured a string, not the checked state).
      account.view_all_locations = $('pf_view_all_locations') ? $('pf_view_all_locations').checked : false;
      account.read_only = $('pf_read_only') ? $('pf_read_only').checked : false;
      if ($('pf_extra_locs')) account.extra_location_ids = [...$('pf_extra_locs').querySelectorAll('[data-extraloc]:checked')].map(c => parseInt(c.dataset.extraloc, 10));
    } else { delete body.role; delete body.location_id; }
    delete body.view_all_locations; delete body.read_only; delete body.extra_location_ids;
    try {
      if (Object.keys(account).length) await api('/staff/' + d.id, { method: 'PUT', body: JSON.stringify(account) });
      await api('/staff/' + d.id + '/profile', { method: 'PUT', body: JSON.stringify(body) });
      toast('Staff saved'); renderStaffProfile(d.id);
    } catch (e) { toast(e.message, true); }
  };
}

function locFieldOptions(locations, selected, includeAll) {
  const opts = includeAll ? [{ value: '', label: 'All locations (owner/admin)' }] : [];
  return opts.concat(locations.map(l => ({ value: l.id, label: l.name.replace('Pho Ha Noi — ', '') })));
}
function resetStaffPassword(u) {
  modal(`Reset password — ${u.name}`, [{ key: 'new_password', label: 'New password (min 8 chars)', type: 'password' }],
    async (v) => { await api(`/staff/${u.id}/reset-password`, { method: 'POST', body: JSON.stringify(v) }); toast('Password reset'); }, 'Reset password');
}
function toggleStaff(u) {
  modal(`${u.is_active ? 'Deactivate' : 'Activate'} ${u.name}?`, [], async () => {
    await api('/staff/' + u.id, { method: 'PUT', body: JSON.stringify({ is_active: !u.is_active }) });
    toast(u.is_active ? 'Account deactivated' : 'Account activated'); renderStaffModule();
  }, u.is_active ? 'Deactivate' : 'Activate');
}

// Employee code derived from a date of birth (YYYY-MM-DD) as MMDDYY.
const mmddyyFromDob = (dob) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dob || ''); return m ? m[2] + m[3] + m[1].slice(2) : ''; };

// Full add-staff form (account + complete profile in one go).
function renderStaffAdd(locations) {
  const inp = (k, label, val, type = 'text', attrs = '') => `<label class="pfl">${label}<input id="pf_${k}" type="${type}" value="${esc(val == null ? '' : val)}" ${attrs} /></label>`;
  const selRaw = (k, label, val, opts) => `<label class="pfl">${label}<select id="pf_${k}">${opts.map(o => `<option value="${esc(o.v)}" ${String(o.v) === String(val || '') ? 'selected' : ''}>${esc(o.n)}</option>`).join('')}</select></label>`;
  const selS = (k, label, val, arr) => selRaw(k, label, val, arr.map(x => ({ v: x, n: x || '—' })));
  const roleOpts = accessLevels().filter(r => r !== 'owner' || S.user.role === 'owner').map(r => ({ v: r, n: roleLabel(r) })).sort((a, b) => a.n.localeCompare(b.n));
  const locOpts = [{ v: '', n: 'All locations (owner/admin)' }].concat((locations || []).map(l => ({ v: l.id, n: (l.name || '').replace('Pho Ha Noi — ', '') })));
  $('view').innerHTML = `
    <div class="row-between"><h2 class="page">Add staff</h2>
      <div><button class="btn ghost" id="cancelAdd">Cancel</button> <button class="btn" id="saveAdd">Create account</button></div></div>
    <div class="err" id="addErr"></div>
    <div class="prof-cols">
      <div class="section"><h3>Account</h3>${inp('name', 'Full name', '', 'text', 'autocomplete="off"')}${inp('acct_phone', 'Phone (login) — 10 digits', '', 'tel', 'autocomplete="off"')}${inp('email', 'Email (optional)', '', 'email', 'autocomplete="off"')}${inp('password', 'Temporary password (min 8)', '', 'password', 'autocomplete="new-password"')}${selRaw('role', 'Role', 'employee', roleOpts)}${selRaw('location_id', 'Home location', '', locOpts)}</div>
      <div class="section"><h3>Personal</h3>${inp('preferred_name', 'Preferred name', '')}${inp('legal_first_name', 'Legal first name', '')}${inp('legal_last_name', 'Legal last name', '')}${inp('dob', 'Date of birth (required)', '', 'date')}${inp('gender', 'Gender', '')}${inp('personal_id', 'Personal ID (9 digits)', '')}${inp('employee_code', 'Employee code (6 digits — leave blank to use date of birth)', '')}</div>
      <div class="section"><h3>Contact</h3>${inp('personal_email', 'Personal email', '', 'email')}${inp('phone', 'Mobile', '')}${inp('alt_phone', 'Alt phone', '')}${selS('preferred_contact', 'Preferred contact', '', ['', 'email', 'phone', 'text'])}</div>
      <div class="section"><h3>Mailing address</h3>${inp('address_line1', 'Address line 1', '')}${inp('address_line2', 'Address line 2', '')}${inp('city', 'City', '')}${inp('state', 'State', '')}${inp('postal_code', 'Postal code', '')}${inp('country', 'Country', 'USA')}</div>
      <div class="section"><h3>Emergency contact</h3>${inp('emergency_name', 'Name', '')}${inp('emergency_relation', 'Relationship', '')}${inp('emergency_phone', 'Phone', '')}</div>
      <div class="section"><h3>Employment</h3>${dlInput('job_title', 'Job title', '', JOB_TITLES)}${inp('department', 'Department', '')}${selS('employment_type', 'Type', '', ['', 'full_time', 'part_time', 'seasonal', 'contract'])}${selS('status', 'Status', 'active', ['active', 'vacation', 'sick', 'on_leave', 'inactive'])}${inp('hire_date', 'Hire date', '', 'date')}${inp('termination_date', 'Terminated date', '', 'date')}</div>
      <div class="section"><h3>Payroll</h3>${selS('pay_type', 'Pay type', '', ['', 'hourly', 'salary'])}${inp('hourly_rate', 'Pay rate ($/hr)', '', 'number')}${inp('payroll_ref', 'Payroll reference', '')}</div>
      <div class="section"><h3>Also works at (transfers)</h3><div class="loc-checks">${(locations || []).map(l => `<label class="chk"><input type="checkbox" data-loc="${l.id}" /> <span>${esc((l.name || '').replace('Pho Ha Noi — ', ''))}</span></label>`).join('')}</div></div>
      <div class="section" style="grid-column:1/-1"><h3>Skills &amp; notes</h3>${inp('skills', 'Skills / roles (comma-separated)', '')}<label class="pfl">Notes<textarea id="pf_notes" rows="3"></textarea></label></div>
    </div>`;
  // Guard the email/password fields against browser autofill (Chrome ignores
  // autocomplete="off" for saved logins). Start them empty + readonly so nothing is
  // pre-filled, and drop readonly the moment the user focuses to type.
  ['pf_email', 'pf_password'].forEach(id => {
    const el = $(id); if (!el) return;
    el.value = ''; el.setAttribute('readonly', 'readonly');
    const unlock = () => el.removeAttribute('readonly');
    el.addEventListener('focus', unlock, { once: true });
    el.addEventListener('pointerdown', unlock, { once: true });
  });
  // Clear once more after the paint, catching any late autofill.
  setTimeout(() => { const e = $('pf_email'), p = $('pf_password'); if (e && document.activeElement !== e) e.value = ''; if (p && document.activeElement !== p) p.value = ''; }, 250);
  $('cancelAdd').onclick = () => { S.staffTab = 'directory'; renderStaffTabs(); renderStaffModule(); };
  $('saveAdd').onclick = async () => {
    $('addErr').textContent = '';
    const get = (k) => { const el = $('pf_' + k); return el ? el.value : ''; };
    const name = get('name'), email = get('email'), password = get('password'), role = get('role'), location_id = get('location_id');
    const phone = get('acct_phone'), phoneDigits = phone.replace(/\D+/g, '');
    if (!name || !phone || !password) { $('addErr').textContent = 'Name, phone number and temporary password are required.'; return; }
    if (phoneDigits.length !== 10) { $('addErr').textContent = 'Phone number must be exactly 10 digits.'; return; }
    if (password.length < 8) { $('addErr').textContent = 'Password must be at least 8 characters.'; return; }
    // Date of birth is required; the employee code is either a manually entered
    // 6-digit number or derived from the date of birth as MMDDYY.
    const dob = get('dob');
    if (!dob) { $('addErr').textContent = 'Date of birth is required.'; return; }
    let empCode = get('employee_code').trim();
    if (empCode) {
      if (!/^\d{6}$/.test(empCode)) { $('addErr').textContent = 'Employee code must be exactly 6 digits.'; return; }
    } else {
      empCode = mmddyyFromDob(dob);
      if (!empCode) { $('addErr').textContent = 'Enter a valid date of birth to generate the employee code.'; return; }
      $('pf_employee_code').value = empCode; // flows into the profile body below
    }
    const personalId = get('personal_id').trim();
    if (personalId && !/^\d{9}$/.test(personalId)) { $('addErr').textContent = 'Personal ID must be exactly 9 digits.'; return; }
    try {
      const created = await api('/staff', { method: 'POST', body: JSON.stringify({ name, phone: phoneDigits, email: email || undefined, password, role, location_id: location_id || undefined }) });
      const accountKeys = new Set(['name', 'acct_phone', 'email', 'password', 'role', 'location_id']);
      const body = {};
      $('view').querySelectorAll('[id^="pf_"]').forEach(el => { const k = el.id.slice(3); if (!accountKeys.has(k)) body[k] = el.value; });
      body.assigned_location_ids = [...$('view').querySelectorAll('[data-loc]:checked')].map(c => c.dataset.loc);
      await api('/staff/' + created.id + '/profile', { method: 'PUT', body: JSON.stringify(body) });
      toast('Staff account created');
      renderStaffAddDone({ id: created.id, name }, locations);
    } catch (e) { $('addErr').textContent = e.message; }
  };
}

// After creating a staff member — confirm, and offer to add another without
// having to leave and re-open Add staff.
function renderStaffAddDone(created, locations) {
  $('view').innerHTML = `
    <div class="row-between"><h2 class="page">Staff added</h2>
      <div><button class="btn ghost" id="doneToDir">Back to staff</button></div></div>
    <div class="add-done">
      <p class="add-done-msg">✓ <strong>${esc(created.name)}</strong>'s account was created.</p>
      <div class="add-done-actions">
        <button class="btn" id="addAnother">＋ Add another staff</button>
        <button class="btn ghost" id="viewNew">View ${esc(created.name)}'s profile</button>
      </div>
    </div>`;
  $('addAnother').onclick = () => renderStaffAdd(locations);
  $('viewNew').onclick = () => renderStaffProfile(created.id);
  $('doneToDir').onclick = () => { S.staffTab = 'directory'; renderStaffTabs(); renderStaffModule(); };
}

const CAP_ORDER = ['org', 'manage', 'ops', 'reports', 'central', 'delivery', 'salesview', 'exec'];
// A role carrying the exec cap is the Advanced-Admin tier (Owner / Advanced Admin);
// only an exec holder may edit or remove it, or grant the exec cap.
const isExecRoleF = (r) => (roleDef(r).caps || []).includes('exec');

// Refresh the client-side role registry after a change on the Access Levels page.
async function reloadRoleDefs() {
  try {
    const roles = await api('/auth/roles');
    Object.keys(ROLE_DEFS).forEach(k => delete ROLE_DEFS[k]);
    roles.forEach(r => { ROLE_DEFS[r.key] = r; ROLE_CHIP[r.key] = roleChip(r.key); });
  } catch { /* keep the roles we already have */ }
}

function renderAccessLevels() {
  const canManageRoles = ORG_ADMIN.includes(S.user.role); // Owner / Admin (org cap)
  const canExec = myCap('exec');                           // Owner / Advanced Admin
  const rows = accessLevels().map(r => {
    const d = roleDef(r);
    const caps = CAP_ORDER.filter(c => d.caps.includes(c)).map(c => CAP_LABEL[c]);
    const summary = caps.length ? caps.join(' · ') : 'Own schedule, tasks & messages only';
    return { r, d, summary };
  });
  $('view').innerHTML = `
    <div class="row-between"><h2 class="page">Access Levels <span style="font-weight:400;color:var(--muted);font-size:.9rem">— ${rows.length}</span></h2>
      ${canManageRoles ? '<button class="btn" id="roleAdd">＋ Add role</button>' : ''}</div>
    <p class="sub" style="color:var(--muted);margin-top:-.4rem">Every <strong>role</strong> and what it can do. <strong>Access level</strong> = how much it can see: all locations, its own location, or just the person's own schedule. Job titles (Server, Chef, Front Desk, …) are self-service roles — same access, different position.</p>
    <div class="table-wrap"><table><thead><tr><th>Roles</th><th>Access Level</th><th>Can do</th>${canManageRoles ? '<th></th>' : ''}</tr></thead><tbody>
      ${rows.map(({ r, d, summary }) => `<tr>
        <td><span class="badge ${roleChip(r)}">${esc(d.label)}</span></td>
        <td><strong>${esc(SCOPE_LABEL[d.scope] || d.scope)}</strong></td>
        <td style="color:#374151">${esc(summary)}</td>
        ${canManageRoles ? `<td><div class="actions-cell">
          ${(isExecRoleF(r) && !canExec) ? '<span class="badge gray" title="Only an Advanced Admin or the Owner can change this level">🔒 Advanced</span>'
            : `<button class="btn sm ghost" data-roleedit="${esc(r)}">Edit</button>
          ${(r === 'owner' || r === 'admin' || r === 'advanced_admin') ? '' : `<button class="btn sm ghost" data-roledel="${esc(r)}">Remove</button>`}`}
        </div></td>` : ''}
      </tr>`).join('')}
    </tbody></table></div>`;
  if (canManageRoles) {
    $('roleAdd').onclick = () => openRoleEditor(null);
    $('view').querySelectorAll('[data-roleedit]').forEach(b => b.onclick = () => openRoleEditor(b.dataset.roleedit));
    $('view').querySelectorAll('[data-roledel]').forEach(b => b.onclick = () => removeRole(b.dataset.roledel));
  }
}

// Add / edit a role (Owner/Admin). Custom modal — needs capability checkboxes.
function openRoleEditor(key) {
  const editing = !!key;
  const d = editing ? roleDef(key) : { label: '', scope: 'self', caps: [], rank: 10 };
  const scopeOpts = Object.entries(SCOPE_LABEL).map(([v, n]) => `<option value="${v}" ${v === d.scope ? 'selected' : ''}>${esc(n)}</option>`).join('');
  // The exec cap is only offerable to an exec holder (Owner / Advanced Admin); hide it
  // from a regular Admin so they can't grant the Advanced-Admin tier to themselves.
  const capsOfferable = CAP_ORDER.filter(c => c !== 'exec' || myCap('exec'));
  const capBoxes = capsOfferable.map(c => `<label class="chk"><input type="checkbox" class="role-cap" value="${c}" ${d.caps.includes(c) ? 'checked' : ''}> ${esc(CAP_LABEL[c])}</label>`).join('');
  const host = $('modalHost');
  host.innerHTML = `<div class="modal-bg"><div class="modal">
    <h3>${editing ? 'Edit role' : 'Add role'}</h3>
    <div class="err" id="roleErr"></div>
    ${editing ? '' : `<label>Key (identifier, e.g. <code>shift_lead</code>)</label><input id="roleKey" placeholder="lowercase, letters/digits/_" />`}
    <label>Display name</label><input id="roleLabel" value="${esc(d.label)}" placeholder="e.g. Shift Lead" />
    <label>Access level</label><select id="roleScope">${scopeOpts}</select>
    <label>Can do</label>
    <div style="display:flex;flex-direction:column;gap:.3rem;margin:.2rem 0 .5rem">${capBoxes}</div>
    ${(editing && isExecRoleF(key)) ? '' : `<label class="chk" style="margin:.1rem 0 .5rem"><input type="checkbox" id="roleViewOnly" ${d.view_only ? 'checked' : ''}/> 👁️ View only <span style="color:var(--muted)">— this whole group can look but not change anything</span></label>`}
    <label>Order (higher shows first)</label><input id="roleRank" type="number" value="${d.rank != null ? d.rank : 10}" />
    <div class="actions"><button class="btn ghost" id="roleCancel">Cancel</button><button class="btn" id="roleSave">${editing ? 'Save' : 'Add role'}</button></div>
  </div></div>`;
  const close = () => host.innerHTML = '';
  $('roleCancel').onclick = close;
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
  $('roleSave').onclick = async () => {
    const body = {
      label: $('roleLabel').value.trim(),
      scope: $('roleScope').value,
      caps: [...host.querySelectorAll('.role-cap:checked')].map(c => c.value),
      rank: parseInt($('roleRank').value, 10),
      view_only: $('roleViewOnly') ? $('roleViewOnly').checked : false,
    };
    if (!editing) body.key = $('roleKey').value.trim().toLowerCase();
    try {
      if (editing) await api('/roles/' + encodeURIComponent(key), { method: 'PUT', body: JSON.stringify(body) });
      else await api('/roles', { method: 'POST', body: JSON.stringify(body) });
      await reloadRoleDefs();
      close(); toast(editing ? 'Role updated' : 'Role added'); renderAccessLevels();
    } catch (e) { $('roleErr').textContent = e.message; }
  };
}

async function removeRole(key) {
  if (!confirm(`Remove the “${roleLabel(key)}” role? This can't be undone.`)) return;
  try { await api('/roles/' + encodeURIComponent(key), { method: 'DELETE' }); await reloadRoleDefs(); toast('Role removed'); renderAccessLevels(); }
  catch (e) { toast(e.message, true); }
}

// ── Placeholder section (modules land here later) ──────────────────────────
function renderPlaceholder(title, icon, subtitle) {
  $('pageTitle').textContent = title;
  $('view').innerHTML = `
    <div class="placeholder">
      <div class="ph-icon">${icon}</div>
      <h2>${esc(title)}</h2>
      <p>${esc(subtitle || '')}</p>
      <p class="ph-note">This section is ready for its modules — horizontal tabs will go here, just like Inventory.</p>
    </div>`;
}

// ── Menu / Recipes module — PER LOCATION (lives in the location detail page) ───
// Each location owns its own menu, recipes and costing. The views below render into
// #menuView inside the location detail body, scoped to S.menuLoc (= the location id).
const MENU_TABS = [['menu', 'Menu'], ['recipes', 'Recipes'], ['costing', 'Costing']];
const menuQ = (p) => p + (p.includes('?') ? '&' : '?') + 'location_id=' + (S.menuLoc || '');
function renderLocMenu(loc) {
  S.menuLoc = loc.id;
  if (!MENU_TABS.some(t => t[0] === S.menuTab)) S.menuTab = 'menu';
  $('locBody').innerHTML = `<div class="seg" style="margin:.2rem 0 .9rem">${MENU_TABS.map(([k, l]) => `<button class="seg-btn ${S.menuTab === k ? 'active' : ''}" data-mtab="${k}">${esc(l)}</button>`).join('')}</div>
    <div id="menuView"><div class="empty">Loading…</div></div>`;
  $('locBody').querySelectorAll('[data-mtab]').forEach(b => b.onclick = () => { S.menuTab = b.dataset.mtab; renderLocMenu(loc); });
  ({ menu: renderMenuList, recipes: renderRecipes, costing: renderCosting }[S.menuTab] || renderMenuList)();
}
function foodPctBadge(pct) {
  if (pct == null) return '<span class="badge gray">—</span>';
  const tone = pct <= 30 ? 'ok' : (pct <= 40 ? 'low' : 'out');
  return `<span class="badge ${tone}">${pct}%</span>`;
}
const foodClass = (pct) => pct == null ? '' : (pct <= 30 ? '' : (pct <= 40 ? 'warn' : 'bad'));

async function renderMenuList() {
  // Fetch everything (?all=1) so we can count archived, then show only active unless
  // the "Show archived" toggle is on. Archiving hides an item without deleting it.
  const [allItems, allCats] = await Promise.all([api(menuQ('/menu/items?all=1')), api(menuQ('/menu/categories?all=1'))]);
  const showArch = !!S.menuShowArchived;
  const activeCats = allCats.filter(c => c.is_active);
  const archivedCount = allItems.filter(m => !m.is_active).length;
  const activeCount = allItems.length - archivedCount;
  const items = showArch ? allItems : allItems.filter(m => m.is_active);
  $('menuView').innerHTML = `
    <div class="row-between"><h2 class="page">Menu <span style="font-weight:400;color:var(--muted);font-size:.9rem">— ${activeCount} active${archivedCount ? ` · ${archivedCount} archived` : ''}</span></h2>
      <div style="display:flex;gap:.5rem">
        ${archivedCount ? `<button class="btn sm ghost" id="toggleArch">${showArch ? 'Hide archived' : `Show archived (${archivedCount})`}</button>` : ''}
        <button class="btn ghost" id="addCat">+ Category</button><button class="btn" id="addMenuItem">+ Menu item</button></div></div>
    <div class="table-wrap"><table><thead><tr>
      <th>Item</th><th>Category</th><th class="num">Price</th><th class="num">Recipe cost</th><th>Food %</th><th>Description</th><th>Actions</th>
    </tr></thead><tbody>
      ${items.length ? items.map(m => `<tr${m.is_active ? '' : ' style="opacity:.6"'}>
        <td><strong>${esc(m.name)}</strong>${m.is_active ? '' : ' <span class="badge gray">archived</span>'}</td>
        <td>${esc(m.category_name || '—')}</td>
        <td class="num">${money(m.price)}</td>
        <td class="num">${m.ingredient_count ? money(m.recipe_cost) : '<span style="color:var(--muted)">no recipe</span>'}</td>
        <td>${m.ingredient_count ? foodPctBadge(m.food_cost_pct) : '—'}</td>
        <td style="max-width:240px;color:#374151">${esc(m.description || '')}</td>
        <td><div class="actions-cell">
          <button class="btn sm" data-mact="recipe" data-id="${m.id}">Recipe (${m.ingredient_count})</button>
          <button class="btn sm ghost" data-mact="edit" data-id="${m.id}">Edit</button>
          ${m.is_active
            ? `<button class="btn sm ghost" data-mact="archive" data-id="${m.id}">Archive</button>`
            : `<button class="btn sm ghost" data-mact="restore" data-id="${m.id}">Restore</button><button class="btn sm ghost" data-mact="del" data-id="${m.id}">Delete</button>`}
        </div></td>
      </tr>`).join('') : `<tr><td colspan="7" class="empty">${archivedCount && !showArch ? 'No active menu items — click “Show archived” to see archived ones.' : 'No menu items yet.'}</td></tr>`}
    </tbody></table></div>`;
  const tg = $('toggleArch'); if (tg) tg.onclick = () => { S.menuShowArchived = !S.menuShowArchived; renderMenuList(); };
  $('addCat').onclick = () => modal('Add category', [
    { key: 'name', label: 'Category name' }, { key: 'sort_order', label: 'Sort order', type: 'number', value: activeCats.length },
  ], async (v) => { await api('/menu/categories', { method: 'POST', body: JSON.stringify({ ...v, location_id: S.menuLoc }) }); toast('Category added'); renderMenuList(); });
  $('addMenuItem').onclick = () => menuItemModal(null, activeCats);
  $('menuView').querySelectorAll('[data-mact]').forEach(b => b.onclick = () => {
    const m = items.find(x => x.id == b.dataset.id);
    if (b.dataset.mact === 'recipe') { recipeEdit.itemId = m.id; S.menuTab = 'recipes'; renderLocMenu({ id: S.menuLoc }); }
    else if (b.dataset.mact === 'edit') menuItemModal(m, activeCats);
    else if (b.dataset.mact === 'archive') { api('/menu/items/' + m.id, { method: 'PUT', body: JSON.stringify({ is_active: 0 }) }).then(() => { toast(`“${m.name}” archived`); renderMenuList(); }); }
    else if (b.dataset.mact === 'restore') { api('/menu/items/' + m.id, { method: 'PUT', body: JSON.stringify({ is_active: 1 }) }).then(() => { toast(`“${m.name}” restored`); renderMenuList(); }); }
    else if (b.dataset.mact === 'del') modal(`Permanently delete “${m.name}”? This cannot be undone.`, [], async () => { await api('/menu/items/' + m.id, { method: 'DELETE' }); toast('Menu item deleted'); renderMenuList(); }, 'Delete');
  });
}

function menuItemModal(m, cats) {
  const isNew = !m;
  modal(isNew ? 'Add menu item' : `Edit — ${m.name}`, [
    { key: 'name', label: 'Item name', value: m ? m.name : '' },
    { key: 'category_id', label: 'Category', type: 'select', options: cats.map(c => ({ value: c.id, label: c.name })), value: m ? m.category_id : (cats[0] && cats[0].id) },
    { key: 'price', label: 'Price ($)', type: 'number', step: '0.01', value: m ? m.price : 0 },
    { key: 'description', label: 'Description', value: m ? m.description : '' },
  ], async (v) => {
    if (isNew) { await api('/menu/items', { method: 'POST', body: JSON.stringify({ ...v, location_id: S.menuLoc }) }); toast('Menu item added'); }
    else { await api('/menu/items/' + m.id, { method: 'PUT', body: JSON.stringify(v) }); toast('Menu item updated'); }
    renderMenuList();
  }, isNew ? 'Add item' : 'Save');
}

// Recipes editor
let recipeEdit = { itemId: null, list: [] };
let ingCostMap = {};
async function renderRecipes() {
  const [items, ingredients] = await Promise.all([api(menuQ('/menu/items')), api(menuQ('/menu/ingredients'))]);
  ingCostMap = {}; ingredients.forEach(i => { ingCostMap[i.item_name] = { unit: i.unit, avg_cost: i.avg_cost }; });
  if (!items.length) { $('menuView').innerHTML = '<div class="empty">Add a menu item first.</div>'; return; }
  const selId = items.some(m => m.id == recipeEdit.itemId) ? recipeEdit.itemId : items[0].id;
  recipeEdit.itemId = selId;
  $('menuView').innerHTML = `
    <div class="row-between"><h2 class="page">Recipes</h2>
      <select id="recItem">${items.map(m => `<option value="${m.id}" ${m.id == selId ? 'selected' : ''}>${esc(m.name)} — ${money(m.price)}</option>`).join('')}</select></div>
    <div id="recipeEditor"><div class="empty">Loading…</div></div>`;
  $('recItem').onchange = () => { recipeEdit.itemId = $('recItem').value; loadRecipe(ingredients); };
  loadRecipe(ingredients);
}
async function loadRecipe(ingredients) {
  const data = await api(`/menu/items/${recipeEdit.itemId}/recipe`);
  recipeEdit.list = data.ingredients.map(i => ({ item_name: i.item_name, quantity: i.quantity }));
  renderRecipeEditor(ingredients, data.item);
}
const recipeCost = () => recipeEdit.list.reduce((s, i) => s + i.quantity * ((ingCostMap[i.item_name] || {}).avg_cost || 0), 0);
function renderRecipeEditor(ingredients, item) {
  const cost = recipeCost(), price = item.price;
  const foodPct = price > 0 ? Math.round(cost / price * 1000) / 10 : null;
  $('recipeEditor').innerHTML = `
    <div class="kpis">
      <div class="card"><div class="label">Menu price</div><div class="value">${money(price)}</div></div>
      <div class="card"><div class="label">Recipe cost</div><div class="value">${money(cost)}</div></div>
      <div class="card"><div class="label">Food cost %</div><div class="value ${foodClass(foodPct)}">${foodPct == null ? '—' : foodPct + '%'}</div></div>
      <div class="card"><div class="label">Margin</div><div class="value">${money(price - cost)}</div></div>
    </div>
    <div class="section">
      <div class="table-wrap"><table><thead><tr><th>Ingredient</th><th class="num">Qty</th><th>Unit</th><th class="num">Unit cost</th><th class="num">Line cost</th><th></th></tr></thead><tbody>
        ${recipeEdit.list.length ? recipeEdit.list.map((i, idx) => { const c = ingCostMap[i.item_name] || { unit: '', avg_cost: 0 }; return `<tr>
          <td>${esc(i.item_name)}</td><td class="num">${numf(i.quantity)}</td><td>${esc(c.unit)}</td><td class="num">${money(c.avg_cost)}</td><td class="num">${money(i.quantity * c.avg_cost)}</td>
          <td><button class="btn sm ghost" data-rmrec="${idx}">Remove</button></td></tr>`; }).join('') : '<tr><td colspan="6" class="empty">No ingredients yet — add some below.</td></tr>'}
      </tbody></table></div>
      <div class="rec-add">
        <select id="recIng">${ingredients.map(i => `<option value="${esc(i.item_name)}">${esc(i.item_name)} (${esc(i.unit)}, ${money(i.avg_cost)})</option>`).join('')}</select>
        <input id="recQty" type="number" step="0.01" placeholder="Qty per serving" />
        <button class="btn ghost" id="recAdd">+ Add ingredient</button>
        <button class="btn" id="recSave" style="margin-left:auto">Save recipe</button>
      </div>
    </div>`;
  $('recipeEditor').querySelectorAll('[data-rmrec]').forEach(b => b.onclick = () => { recipeEdit.list.splice(+b.dataset.rmrec, 1); renderRecipeEditor(ingredients, item); });
  $('recAdd').onclick = () => {
    const name = $('recIng').value, q = parseFloat($('recQty').value);
    if (!name || !(q > 0)) { toast('Pick an ingredient and a quantity', true); return; }
    const ex = recipeEdit.list.find(x => x.item_name === name);
    if (ex) ex.quantity = Math.round((ex.quantity + q) * 1000) / 1000; else recipeEdit.list.push({ item_name: name, quantity: q });
    renderRecipeEditor(ingredients, item);
  };
  $('recSave').onclick = async () => {
    try { await api(`/menu/items/${recipeEdit.itemId}/recipe`, { method: 'PUT', body: JSON.stringify({ ingredients: recipeEdit.list }) }); toast('Recipe saved'); }
    catch (e) { toast(e.message, true); }
  };
}

async function renderCosting() {
  const data = await api(menuQ('/menu/costing'));
  $('menuView').innerHTML = `
    <h2 class="page">Costing <span style="font-weight:400;color:var(--muted);font-size:.9rem">— recipe cost & food-cost %</span></h2>
    <div class="kpis">
      <div class="card"><div class="label">Priced items</div><div class="value">${data.priced_count}</div></div>
      <div class="card"><div class="label">Avg food cost %</div><div class="value ${foodClass(data.avg_food_cost_pct)}">${data.avg_food_cost_pct == null ? '—' : data.avg_food_cost_pct + '%'}</div></div>
    </div>
    <div class="table-wrap"><table><thead><tr><th>Item</th><th>Category</th><th class="num">Price</th><th class="num">Recipe cost</th><th class="num">Margin</th><th>Food cost %</th></tr></thead><tbody>
      ${data.items.map(m => `<tr>
        <td><strong>${esc(m.name)}</strong></td>
        <td>${esc(m.category_name || '—')}</td>
        <td class="num">${money(m.price)}</td>
        <td class="num">${m.ingredient_count ? money(m.recipe_cost) : '—'}</td>
        <td class="num">${m.ingredient_count ? money(m.margin) : '—'}</td>
        <td>${m.ingredient_count ? foodPctBadge(m.food_cost_pct) : '<span class="badge gray">no recipe</span>'}</td>
      </tr>`).join('')}
    </tbody></table></div>
    <p class="sub" style="margin-top:.8rem;color:var(--muted)">Food cost % uses each ingredient's unit cost from <strong>this location's</strong> inventory. Target: ≤ 30% (green), 30–40% (amber), &gt; 40% (red).</p>`;
}

// ── Reports module (horizontal tabs) ───────────────────────────────────────
const REPORT_TABS = [['inventory', 'Items'], ['sales', 'Sales'], ['analytics', 'Analytics'], ['timesheets', 'Timesheets'], ['shiftdetail', 'Shift Detail'], ['payments', 'Payments'], ['attendance', 'Attendance'], ['noshows', 'No-shows'], ['alerts', 'Alerts Log'], ['breaks', 'Breaks'], ['conflicts', 'Conflicts'], ['hoursack', 'Acknowledgments'], ['documents', 'Documents'], ['waitlist', 'Waitlist']];
const reportFilter = { loc: '', start: daysAgoISO(29), end: daysAgoISO(0), staff: '' };
function daysAgoISO(n) { return new Date(Date.now() - n * 86400000).toISOString().slice(0, 10); }

function renderReportTabs() {
  const tabs = REPORT_TABS.filter(([k]) => k !== 'waitlist' || myCap('manage'));   // waitlist history needs manage cap
  if (!tabs.some(([k]) => k === S.reportTab)) S.reportTab = tabs[0][0];
  $('tabs').innerHTML = tabs.map(([k, l]) => `<button data-rtab="${k}" class="${S.reportTab === k ? 'active' : ''}">${l}</button>`).join('');
  $('tabs').querySelectorAll('button').forEach(b => b.onclick = () => { S.reportTab = b.dataset.rtab; renderReportTabs(); renderReportModule(); });
}
function renderReportModule() {
  $('view').innerHTML = '<div class="empty">Loading…</div>';
  ({ inventory: renderRepItems, sales: renderRepSales, analytics: renderRepAnalytics, timesheets: renderRepTimesheets, shiftdetail: renderRepShiftDetail, payments: renderRepPayments, attendance: renderRepAttendance, noshows: renderRepNoShows, alerts: renderRepAlerts, breaks: renderRepBreaks, conflicts: renderRepConflicts, hoursack: renderRepAck, documents: renderRepDocuments, waitlist: renderRepWaitlist }[S.reportTab])();
}
const shortLoc = (s) => (s || '').replace('Pho Ha Noi — ', '');
// Public full-screen Shift Board TV URL for a location (slug derived from its name,
// matched case/hyphen-insensitively by the server, like the Floor Board link).
const shiftBoardUrl = (name) => '/shiftboard/' + encodeURIComponent(String(name || '')
  .replace(/^Ph[oở]\s*H[aà]\s*N[oộ]i\s*[—–-]\s*/i, '').trim()
  .replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '') || (name || ''));
// The locations the signed-in user may report on: every store for a see-all viewer
// (role scope 'all', the all-locations grant, or an org-admin), else their home store
// plus any extra stores an admin granted them (extra_location_ids).
function myReportLocations() {
  const seesAll = roleScopeOf(S.user.role) === 'all' || !!S.user.view_all_locations || ORG_ADMIN.includes(S.user.role);
  if (seesAll) return { all: true, locs: S.locations || [] };
  const ids = new Set([String(S.user.location_id), ...((S.user.extra_location_ids || []).map(String))]);
  return { all: false, locs: (S.locations || []).filter(l => ids.has(String(l.id))) };
}
function reportFilters(withDates, extra) {
  const my = myReportLocations();
  // Show the location picker to a see-all viewer (every store) OR to a manager who works at
  // more than one store (home + extras) so they can view all their stores together or pick
  // one. A single-store manager needs no picker. Blank option = all the stores in scope.
  const showLoc = my.all || my.locs.length > 1;
  const allLabel = my.all ? `All ${(S.locations || []).length} locations` : 'All my locations';
  const loc = showLoc ? `<div class="field"><label>Location</label><select id="rfLoc"><option value="">${allLabel}</option>${my.locs.map(l => `<option value="${l.id}" ${String(reportFilter.loc) === String(l.id) ? 'selected' : ''}>${esc(shortLoc(l.name))}</option>`).join('')}</select></div>` : '';
  const dates = withDates ? `<div class="field"><label>From</label><input id="rfStart" type="date" value="${reportFilter.start}"></div><div class="field"><label>To</label><input id="rfEnd" type="date" value="${reportFilter.end}"></div>` : '';
  // `extra` lets a specific report append its own fields (e.g. the Timesheet staff picker) after To,
  // inside the same filter row, without putting them on every report tab.
  const ex = extra || '';
  return (loc || dates || ex) ? `<div class="filters">${loc}${dates}${ex}</div>` : '';
}
function wireReportFilters(withDates) {
  const bind = () => { const l = $('rfLoc'); if (l) reportFilter.loc = l.value; if (withDates) { reportFilter.start = $('rfStart').value; reportFilter.end = $('rfEnd').value; } renderReportModule(); };
  ['rfLoc', 'rfStart', 'rfEnd'].forEach(id => { const el = $(id); if (el) el.onchange = bind; });
}
function reportQuery(withDates, withStaff) {
  const p = new URLSearchParams();
  if (reportFilter.loc) p.set('location_id', reportFilter.loc);
  if (withDates) { if (reportFilter.start) p.set('start', reportFilter.start); if (reportFilter.end) p.set('end', reportFilter.end); }
  if (withStaff && reportFilter.staff) p.set('user_id', reportFilter.staff);
  const s = p.toString(); return s ? '?' + s : '';
}
// The "Staff" picker for the time-clock reports (Timesheets / Attendance / Shift Detail): appended
// after To via reportFilters(withDates, staffFilterField(d.staff_options)) to review one individual.
// Options come from the report so they track the location scope; the saved pick is cleared if it's no
// longer offered (e.g. the location changed). "All staff" is the default.
function staffFilterField(opts) {
  opts = opts || [];
  if (reportFilter.staff && !opts.some(o => String(o.id) === String(reportFilter.staff))) reportFilter.staff = '';
  return `<div class="field"><label>Staff</label><select id="rfStaff" title="Review one staff member's records, or all staff"><option value="">All staff</option>${opts.map(o => `<option value="${o.id}" ${String(reportFilter.staff) === String(o.id) ? 'selected' : ''}>${esc(o.name)}</option>`).join('')}</select></div>`;
}
// Wire the Staff picker, and clear it when the Location changes so we never query a staffer who isn't
// in the newly chosen store. `rerender` re-runs the specific report. Call after wireReportFilters(true).
function wireStaffFilter(rerender) {
  if ($('rfLoc')) $('rfLoc').onchange = () => { reportFilter.loc = $('rfLoc').value; reportFilter.staff = ''; rerender(); };
  if ($('rfStaff')) $('rfStaff').onchange = () => { reportFilter.staff = $('rfStaff').value; rerender(); };
}
function barTable(rows) {
  return `<div class="table-wrap"><table><tbody>${rows.map(([label, val, pct]) => `<tr>
    <td style="width:32%">${esc(label)}</td><td class="num" style="width:20%">${val}</td>
    <td><div style="background:var(--gold-soft);border-radius:6px;height:14px"><div style="background:var(--gold);height:14px;border-radius:6px;width:${Math.max(1, pct).toFixed(0)}%"></div></div></td></tr>`).join('')}</tbody></table></div>`;
}

async function renderRepItems() {
  const d = await api('/reports/inventory' + reportQuery(false));
  const maxCat = Math.max(1, ...d.by_category.map(c => c.value)), maxLoc = Math.max(1, ...d.by_location.map(l => l.value));
  $('view').innerHTML = `${reportFilters(false)}
    <div class="kpis">
      <div class="card"><div class="label">Inventory value</div><div class="value">${money(d.total_value)}</div></div>
      <div class="card"><div class="label">Items tracked</div><div class="value">${d.item_count}</div></div>
      <div class="card"><div class="label">Below minimum</div><div class="value ${d.low_stock ? 'warn' : ''}">${d.low_stock}</div></div>
      <div class="card"><div class="label">Consumed (30d COGS)</div><div class="value">${money(d.consumed_cost_30d)}</div></div>
    </div>
    <div class="section"><h3>Value by category</h3>${barTable(d.by_category.map(c => [c.category, money(c.value), c.value / maxCat * 100]))}</div>
    ${d.by_location.length > 1 ? `<div class="section"><h3>Value by location</h3>${barTable(d.by_location.map(l => [shortLoc(l.location), money(l.value), l.value / maxLoc * 100]))}</div>` : ''}
    <div class="section"><h3>Top items by value</h3>
      <div class="table-wrap"><table><thead><tr><th>Item</th><th>Location</th><th class="num">Qty</th><th class="num">Value</th></tr></thead><tbody>
        ${d.top_items.map(t => `<tr><td>${esc(t.item_name)}</td><td>${esc(shortLoc(t.location))}</td><td class="num">${numf(t.quantity)} ${esc(t.unit)}</td><td class="num">${money(t.value)}</td></tr>`).join('')}
      </tbody></table></div></div>`;
  wireReportFilters(false);
}

async function renderRepSales() {
  const d = await api('/reports/sales' + reportQuery(true));
  const maxDay = Math.max(1, ...d.by_day.map(x => x.revenue)), maxLoc = Math.max(1, ...d.by_location.map(x => x.revenue));
  $('view').innerHTML = `${reportFilters(true)}
    <div class="kpis">
      <div class="card"><div class="label">Total revenue</div><div class="value">${money(d.total_revenue)}</div></div>
      <div class="card"><div class="label">Covers</div><div class="value">${numf(d.total_covers)}</div></div>
      <div class="card"><div class="label">Avg check</div><div class="value">${money(d.avg_check)}</div></div>
      <div class="card"><div class="label">Avg daily</div><div class="value">${money(d.avg_daily)}</div></div>
    </div>
    ${d.by_location.length > 1 ? `<div class="section"><h3>Revenue by location</h3>${barTable(d.by_location.map(l => [shortLoc(l.location), money(l.revenue), l.revenue / maxLoc * 100]))}</div>` : ''}
    <div class="section"><h3>Daily revenue</h3>
      <div class="table-wrap"><table><thead><tr><th>Date</th><th class="num">Revenue</th><th class="num">Covers</th><th class="num">Food</th><th class="num">Bev</th><th style="width:28%">Trend</th></tr></thead><tbody>
        ${d.by_day.map(x => `<tr><td>${esc(x.day)}</td><td class="num">${money(x.revenue)}</td><td class="num">${numf(x.covers)}</td><td class="num">${money(x.food)}</td><td class="num">${money(x.beverage)}</td><td><div style="background:var(--gold-soft);border-radius:6px;height:12px"><div style="background:var(--gold);height:12px;border-radius:6px;width:${(x.revenue / maxDay * 100).toFixed(0)}%"></div></div></td></tr>`).join('')}
      </tbody></table></div></div>`;
  wireReportFilters(true);
}

async function renderRepAnalytics() {
  const d = await api('/reports/analytics' + reportQuery(true));
  const maxT = Math.max(1, ...d.revenue_trend.map(x => x.revenue)), maxL = Math.max(1, ...d.by_location.map(x => x.revenue));
  $('view').innerHTML = `${reportFilters(true)}
    <div class="kpis">
      <div class="card"><div class="label">Revenue</div><div class="value">${money(d.revenue)}</div></div>
      <div class="card"><div class="label">Avg daily</div><div class="value">${money(d.avg_daily)}</div></div>
      <div class="card"><div class="label">Food cost %</div><div class="value ${foodClass(d.food_cost_pct)}">${d.food_cost_pct == null ? '—' : d.food_cost_pct + '%'}</div></div>
      <div class="card"><div class="label">Labor cost %</div><div class="value ${d.labor_cost_pct > 30 ? 'warn' : ''}">${d.labor_cost_pct == null ? '—' : d.labor_cost_pct + '%'}</div></div>
      <div class="card"><div class="label">Inventory value</div><div class="value">${money(d.inventory_value)}</div></div>
    </div>
    <div class="section"><h3>Highlights</h3>
      <p style="margin:0">Best location: <strong>${esc(shortLoc(d.best_location) || '—')}</strong> · Lowest: <strong>${esc(shortLoc(d.lowest_location) || '—')}</strong> · Avg check: <strong>${money(d.avg_check)}</strong> · Labor cost: <strong>${money(d.labor_cost)}</strong></p></div>
    <div class="section"><h3>Revenue trend</h3>${barTable(d.revenue_trend.map(x => [x.day, money(x.revenue), x.revenue / maxT * 100]))}</div>
    ${d.by_location.length > 1 ? `<div class="section"><h3>Revenue by location</h3>${barTable(d.by_location.map(l => [shortLoc(l.location), money(l.revenue), l.revenue / maxL * 100]))}</div>` : ''}`;
  wireReportFilters(true);
}

async function renderRepTimesheets() {
  const d = await api('/reports/timesheets' + reportQuery(true, true));
  const locName = reportFilter.loc ? (shortLoc((S.locations.find(l => String(l.id) === String(reportFilter.loc)) || {}).name) || 'Selected location') : (myReportLocations().all ? 'All locations' : 'All my locations');
  const showByLoc = (d.by_location || []).length > 1;
  // Staff picker (after To): review one individual's timesheet.
  $('view').innerHTML = `${reportFilters(true, staffFilterField(d.staff_options))}
    <div class="filters" style="align-items:flex-end">
      <button class="btn" id="tsRun">▶ Run report</button>
      <button class="btn ghost" id="tsCsv" ${d.by_staff.length ? '' : 'disabled'}>⬇ CSV</button>
      <button class="btn ghost" id="tsXls" ${d.by_staff.length ? '' : 'disabled'}>⬇ Excel</button>
      <button class="btn ghost" id="tsGsheet" ${d.by_staff.length ? '' : 'disabled'} title="Download a CSV that imports cleanly into Google Sheets — in Sheets: File → Import → Upload">⬇ Google Sheets</button>
      ${d.gsheet ? `<button class="btn" id="tsGlive" ${d.by_staff.length ? '' : 'disabled'} title="Create a live Google Sheet and open its shareable link">🔗 Create Sheet</button>` : ''}
      <button class="btn" id="tsPrint" ${d.by_staff.length ? '' : 'disabled'} title="One printable timesheet per staff member — day-by-day hours across every location, with a signature line to review. Opens a print-ready page.">🖨 Individual printouts</button>
      <span class="sub" style="color:var(--muted);align-self:center">${esc(locName)} · ${esc(d.start)} → ${esc(d.end)}</span>
    </div>
    ${d.snapped ? `<p class="sub" style="margin:.1rem 0 .5rem;color:var(--muted);font-size:.78rem">📅 Range expanded from <strong>${esc(d.requested_start)} → ${esc(d.requested_end)}</strong> to whole <strong>Sat–Fri workweeks</strong> (${esc(d.start)} → ${esc(d.end)}) so weekly overtime is computed on complete weeks.</p>` : ''}
    ${d.by_staff.length ? (d.gsheet
      ? '<p class="sub" style="color:var(--muted);margin:.1rem 0 .4rem;font-size:.78rem">📊 <strong>Google Sheets:</strong> click <strong>🔗 Create Sheet</strong> for a live Google Sheet with a shareable link (opens in a new tab). Or <strong>⬇ Google Sheets</strong> to download a CSV to import (File → Import → Upload).</p>'
      : '<p class="sub" style="color:var(--muted);margin:.1rem 0 .4rem;font-size:.78rem">📊 <strong>Google Sheets:</strong> click <strong>⬇ Google Sheets</strong>, then in Google Sheets open <strong>File → Import → Upload</strong> and drop the downloaded file (choose “Replace spreadsheet” or “Insert new sheet”).</p>') : ''}
    <div class="kpis">
      <div class="card"><div class="label">Total hours</div><div class="value">${numf(d.total_hours)}</div></div>
      <div class="card"><div class="label" title="Hours in the 8–12h/day band, paid 1.5×">Overtime hrs</div><div class="value ${d.total_ot_hours ? 'warn' : ''}">${numf(d.total_ot_hours)}</div></div>
      <div class="card"><div class="label" title="Hours past 12/day, paid 2×">Double-time hrs</div><div class="value ${d.total_dt_hours ? 'warn' : ''}">${numf(d.total_dt_hours || 0)}</div></div>
      <div class="card"><div class="label">Gross pay</div><div class="value">${money(d.total_labor_cost)}</div></div>
      <div class="card"><div class="label">Staff</div><div class="value">${d.headcount}</div></div>
      <div class="card"><div class="label" title="Scheduled breaks not taken + breaks over 10 min">Break issues</div><div class="value ${(d.total_missed_breaks || d.total_long_breaks) ? 'warn' : ''}">${(d.total_missed_breaks || 0)} missed · ${(d.total_long_breaks || 0)} long</div></div>
    </div>
    <div class="table-wrap"><table><thead><tr><th>Staff</th><th>Emp code</th><th>Role</th><th>Location</th><th class="num">Days</th><th class="num">Hours</th><th class="num" title="8–12h/day band, 1.5×">OT hrs</th><th class="num" title="Past 12h/day, 2×">DT hrs</th><th class="num" title="Total break minutes (not deducted from hours)">Break min</th><th class="num" title="Scheduled breaks the staffer never took">Missed</th><th class="num">Rate</th><th class="num">Gross pay</th></tr></thead><tbody>
      ${d.by_staff.length ? d.by_staff.map(s => `<tr><td><strong>${esc(s.name)}</strong> <button class="btn sm ghost" data-tsphoto="${s.user_id}" data-name="${esc(s.name)}" title="Punch photos">📷</button></td><td class="mono">${esc(s.employee_code || '—')}</td><td><span class="badge ${ROLE_CHIP[s.role] || 'gray'}">${esc(roleLabel(s.role))}</span></td><td>${esc(shortLoc(s.location) || '—')}</td><td class="num">${s.shifts}</td><td class="num">${numf(s.hours)}</td><td class="num ${s.ot_hours ? 'warn' : ''}">${s.ot_hours ? numf(s.ot_hours) : '—'}</td><td class="num ${s.dt_hours ? 'warn' : ''}">${s.dt_hours ? numf(s.dt_hours) : '—'}</td><td class="num ${s.break_over_minutes ? 'warn' : ''}">${s.break_minutes ? s.break_minutes + (s.break_over_minutes ? ` (${s.break_over_minutes} over)` : '') : '—'}</td><td class="num ${s.missed_breaks ? 'warn' : ''}">${s.missed_breaks || '—'}</td><td class="num">${money(s.hourly_rate)}/hr</td><td class="num">${money(s.labor_cost)}</td></tr>`).join('') : '<tr><td colspan="12" class="empty">No clocked hours in this range. Pick a location and dates, then Run report.</td></tr>'}
    </tbody></table></div>
    ${showByLoc ? `<div class="section"><h3>Gross pay by location</h3>
      <div class="table-wrap"><table><thead><tr><th>Location</th><th class="num">Staff</th><th class="num">Hours</th><th class="num">OT hrs</th><th class="num">DT hrs</th><th class="num">Gross pay</th></tr></thead><tbody>
        ${d.by_location.map(l => `<tr><td>${esc(shortLoc(l.location) || '—')}</td><td class="num">${l.headcount}</td><td class="num">${numf(l.hours)}</td><td class="num ${l.ot_hours ? 'warn' : ''}">${l.ot_hours ? numf(l.ot_hours) : '—'}</td><td class="num ${l.dt_hours ? 'warn' : ''}">${l.dt_hours ? numf(l.dt_hours) : '—'}</td><td class="num"><strong>${money(l.labor_cost)}</strong></td></tr>`).join('')}
        <tr style="border-top:2px solid var(--line)"><td><strong>All locations</strong></td><td class="num"><strong>${d.headcount}</strong></td><td class="num"><strong>${numf(d.total_hours)}</strong></td><td class="num"><strong>${numf(d.total_ot_hours)}</strong></td><td class="num"><strong>${numf(d.total_dt_hours || 0)}</strong></td><td class="num"><strong>${money(d.total_labor_cost)}</strong></td></tr>
      </tbody></table></div></div>` : ''}
    <p class="sub" style="margin-top:.8rem;color:var(--muted)">California overtime on the <strong>Saturday–Friday workweek</strong> (also satisfies federal): <strong>Daily</strong> — first 8h/day = regular, the 8–12h band = <strong>OT</strong> 1.5×, past 12h = <strong>DT</strong> 2×. <strong>Weekly</strong> — straight-time hours over 40 in the week = <strong>OT</strong> 1.5×. <strong>7th consecutive day</strong> — if all 7 days of the week are worked, that day is 1.5× for the first 8h and 2× beyond (no double-counting). OT and DT are shown separately; gross applies each multiplier. Gross is 0 where a staffer’s hourly rate isn’t set. Completed shifts only.</p>`;
  wireReportFilters(true);
  wireStaffFilter(renderRepTimesheets);
  $('tsRun').onclick = renderRepTimesheets;
  $('tsCsv').onclick = () => exportTimesheets(d, locName, 'csv');
  $('tsXls').onclick = () => exportTimesheets(d, locName, 'xls');
  if ($('tsGsheet')) $('tsGsheet').onclick = () => exportTimesheets(d, locName, 'gsheet');
  if ($('tsGlive')) $('tsGlive').onclick = async () => {
    const b = $('tsGlive'); if (b.disabled) return; const old = b.textContent; b.disabled = true; b.textContent = '⏳ Creating…';
    try {
      const r = await api('/reports/timesheets/gsheet' + reportQuery(true, true), { method: 'POST', body: '{}' });
      if (r && r.url) { try { window.open(r.url, '_blank', 'noopener'); } catch { /* popup blocked */ } toast(`Google Sheet created (${r.staff} staff) — opened in a new tab.`); }
      else toast('Sheet created but no link was returned.', true);
    } catch (e) { toast(e.message || 'Could not create the Google Sheet.', true); }
    b.disabled = false; b.textContent = old;
  };
  $('view').querySelectorAll('[data-tsphoto]').forEach(b => b.onclick = () => openStaffPunchPhotos(b.dataset.tsphoto, b.dataset.name, d.start, d.end));
  if ($('tsPrint')) $('tsPrint').onclick = () => printIndividualTimesheets(locName);
}

// Open a print-ready page with ONE timesheet per staff member (page-break between people), for a
// manager to print and hand each staffer to review & sign. Day-by-day clock in/out + hours with the
// California reg/OT/DT split and gross, covering EVERY location the person worked. Pulls per-day
// detail from the server (the main report only has per-staff totals).
async function printIndividualTimesheets(locName) {
  const btn = $('tsPrint'); const old = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Building…'; }
  let d;
  try { d = await api('/reports/timesheets/detail' + reportQuery(true, true)); }
  catch (e) { toast(e.message || 'Could not build the printouts.', true); if (btn) { btn.disabled = false; btn.textContent = old; } return; }
  if (btn) { btn.disabled = false; btn.textContent = old; }
  if (!d.staff || !d.staff.length) { toast('No clocked hours in this range to print.', true); return; }

  const nf = (n) => (Math.round((n || 0) * 100) / 100).toFixed(2);
  const money = (n) => '$' + (Math.round((n || 0) * 100) / 100).toFixed(2);
  const esc2 = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const genAt = new Date(d.generated_at || Date.now()).toLocaleString();
  const r = d.ot_rule || { ot_after_h: 8, dt_after_h: 12, ot_mult: 1.5, dt_mult: 2 };

  const page = (s) => {
    const t = s.totals;
    const multiLoc = (s.locations || []).length > 1;
    // One tbody per Sat–Fri workweek: day rows (Hours only) + a week subtotal carrying the week's
    // Reg/OT/DT/Gross, because overtime is a per-week figure (daily + weekly-40 + 7th-day).
    const weekBlocks = (s.weeks || []).map(w => {
      const wt = w.totals;
      const rows = w.days.map(day => day.entries.map((e, i) => {
        const first = i === 0, rs = day.entries.length;
        return `<tr>
          ${first ? `<td rowspan="${rs}" class="dt">${esc2(day.date)}</td><td rowspan="${rs}" class="dw">${esc2(day.dow)}</td>` : ''}
          <td class="loc">${esc2(e.location)}</td>
          <td class="n">${esc2(e.in)}</td><td class="n">${esc2(e.out)}</td>
          <td class="n">${e.break_min ? e.break_min + (e.break_over ? ` <span class="over">(+${e.break_over})</span>` : '') : '—'}</td>
          ${first ? `<td rowspan="${rs}" class="n b">${nf(day.hours)}</td>` : ''}
        </tr>`;
      }).join('')).join('');
      const split = `Reg <b>${nf(wt.reg_hours)}</b> · <span class="${wt.ot_hours ? 'warn' : ''}">OT <b>${nf(wt.ot_hours)}</b></span> · <span class="${wt.dt_hours ? 'warn' : ''}">DT <b>${nf(wt.dt_hours)}</b></span>${s.hourly_rate ? ` · Gross <b>${money(wt.gross)}</b>` : ''}`;
      return `<tbody class="wk">
        <tr class="wkhead"><td colspan="7">Workweek ${esc2(w.week_start)} → ${esc2(w.week_end)}</td></tr>
        ${rows}
        <tr class="wksub"><td colspan="6" class="tot">Week subtotal · ${wt.days} day${wt.days === 1 ? '' : 's'}${wt.break_min ? ` · ${wt.break_min} break min${wt.break_over ? ` (${wt.break_over} over)` : ''}` : ''} — ${split}</td><td class="n b">${nf(wt.hours)}</td></tr>
      </tbody>`;
    }).join('');
    return `<section class="sheet">
      <header>
        <div class="co"><div class="brand">Phở Hà Nội</div><div class="doc">Individual Timesheet</div></div>
        <div class="period"><div>Pay period (Sat–Fri)</div><strong>${esc2(d.start)} → ${esc2(d.end)}</strong></div>
      </header>
      <div class="who">
        <div><span class="k">Staff</span><span class="v">${esc2(s.name)}</span></div>
        <div><span class="k">Employee code</span><span class="v">${esc2(s.employee_code || '—')}</span></div>
        <div><span class="k">Role</span><span class="v">${esc2(s.role_label || '—')}</span></div>
        <div><span class="k">Location${multiLoc ? 's' : ''}</span><span class="v">${esc2((s.locations || []).join(', ') || '—')}</span></div>
        <div><span class="k">Hourly rate</span><span class="v">${s.hourly_rate ? money(s.hourly_rate) + '/hr' : 'not set'}</span></div>
      </div>
      <table class="days">
        <thead><tr>
          <th>Date</th><th>Day</th><th>Location</th><th class="n">In</th><th class="n">Out</th>
          <th class="n">Break min</th><th class="n">Hours</th>
        </tr></thead>
        ${weekBlocks}
        <tfoot><tr>
          <td colspan="6" class="tot">TOTAL · ${t.days} day${t.days === 1 ? '' : 's'} — Reg <b>${nf(t.reg_hours)}</b> · <span class="${t.ot_hours ? 'warn' : ''}">OT <b>${nf(t.ot_hours)}</b></span> · <span class="${t.dt_hours ? 'warn' : ''}">DT <b>${nf(t.dt_hours)}</b></span>${s.hourly_rate ? ` · Gross <b>${money(t.gross)}</b>` : ''}</td>
          <td class="n b">${nf(t.hours)}</td>
        </tr></tfoot>
      </table>
      <div class="summary">
        <div class="box"><div class="bl">Total hours</div><div class="bv">${nf(t.hours)}</div></div>
        <div class="box"><div class="bl">Regular</div><div class="bv">${nf(t.reg_hours)}</div></div>
        <div class="box"><div class="bl">Overtime (1.5×)</div><div class="bv ${t.ot_hours ? 'warn' : ''}">${nf(t.ot_hours)}</div></div>
        <div class="box"><div class="bl">Double-time (2×)</div><div class="bv ${t.dt_hours ? 'warn' : ''}">${nf(t.dt_hours)}</div></div>
        <div class="box grand"><div class="bl">Gross pay</div><div class="bv">${s.hourly_rate ? money(t.gross) : '—'}</div></div>
      </div>
      <div class="sign">
        <div class="line"><span></span><label>Employee signature</label></div>
        <div class="line date"><span></span><label>Date</label></div>
        <div class="line"><span></span><label>Manager signature</label></div>
        <div class="line date"><span></span><label>Date</label></div>
      </div>
      <p class="rev">I have reviewed the hours above and confirm they are accurate${s.hourly_rate ? '' : ' (hourly rate not on file — gross pay to be calculated by payroll)'}.</p>
      <footer>California overtime, Sat–Fri workweek: daily first ${r.ot_after_h}h regular, ${r.ot_after_h}–${r.dt_after_h}h at ${r.ot_mult}× (OT), past ${r.dt_after_h}h at ${r.dt_mult}× (DT); weekly over ${r.weekly_ot_after_h || 40}h at ${r.ot_mult}× (OT); 7th consecutive day worked at ${r.ot_mult}× (first 8h) / ${r.dt_mult}× (beyond). OT/DT are per workweek. Completed shifts only. Generated ${esc2(genAt)}.</footer>
    </section>`;
  };

  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Individual timesheets · ${esc2(d.start)} to ${esc2(d.end)}</title>
    <style>
      *{box-sizing:border-box} html,body{margin:0}
      body{font:13px/1.45 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#111;background:#f3f4f6;padding:16px}
      .bar{max-width:760px;margin:0 auto 14px;display:flex;gap:10px;align-items:center;justify-content:space-between}
      .bar h1{font-size:15px;margin:0;font-weight:600}
      .bar .n{color:#555;font-size:12px}
      .bar button{font:inherit;font-weight:600;padding:8px 16px;border:0;border-radius:8px;background:#b91c1c;color:#fff;cursor:pointer}
      .sheet{max-width:760px;margin:0 auto 16px;background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:26px 30px;box-shadow:0 1px 3px rgba(0,0,0,.08)}
      header{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #b91c1c;padding-bottom:10px;margin-bottom:12px}
      .brand{font-size:19px;font-weight:700;color:#b91c1c} .doc{font-size:12px;color:#666;letter-spacing:.04em;text-transform:uppercase}
      .period{text-align:right;font-size:12px;color:#666} .period strong{display:block;color:#111;font-size:13px}
      .who{display:flex;flex-wrap:wrap;gap:6px 26px;margin-bottom:14px}
      .who .k{display:block;font-size:10px;text-transform:uppercase;letter-spacing:.04em;color:#888} .who .v{font-weight:600}
      table.days{width:100%;border-collapse:collapse;font-size:12px}
      table.days th{text-align:left;background:#f9fafb;border-bottom:1.5px solid #d1d5db;padding:6px 7px;font-size:10.5px;text-transform:uppercase;letter-spacing:.03em;color:#555}
      table.days td{padding:5px 7px;border-bottom:1px solid #eee;vertical-align:top}
      table.days .n{text-align:right;white-space:nowrap} table.days th.n{text-align:right}
      table.days .dt{font-weight:600;white-space:nowrap} table.days .dw{color:#888} table.days .loc{color:#444}
      table.days .b{font-weight:700} .warn{color:#b45309} .over{color:#b45309;font-size:11px}
      table.days tfoot td{border-top:2px solid #d1d5db;border-bottom:0;padding-top:7px;font-weight:600}
      table.days tfoot .tot{color:#555}
      table.days tbody.wk tr.wkhead td{background:#faf5ef;font-weight:700;color:#7c2d12;border-bottom:1px solid #e5e7eb;padding:6px 7px;font-size:11px}
      table.days tr.wksub td{border-top:1px solid #d1d5db;font-weight:600;color:#444;background:#fcfcfc}
      table.days tr.wksub .tot{color:#555}
      .summary{display:flex;gap:8px;margin:16px 0 4px;flex-wrap:wrap}
      .summary .box{flex:1;min-width:92px;border:1px solid #e5e7eb;border-radius:8px;padding:8px 10px}
      .summary .bl{font-size:10px;text-transform:uppercase;letter-spacing:.03em;color:#888} .summary .bv{font-size:17px;font-weight:700}
      .summary .grand{background:#fef2f2;border-color:#fca5a5} .summary .grand .bv{color:#b91c1c}
      .sign{display:flex;gap:26px;margin-top:26px}
      .sign .line{flex:1} .sign .line.date{flex:0 0 150px} .sign .line span{display:block;border-bottom:1px solid #333;height:34px}
      .sign .line label{display:block;font-size:10.5px;color:#666;margin-top:4px}
      .rev{font-size:11px;color:#555;margin:14px 0 0}
      footer{margin-top:14px;padding-top:9px;border-top:1px solid #eee;font-size:10px;color:#999}
      @media print{
        body{background:#fff;padding:0} .bar{display:none}
        .sheet{max-width:none;margin:0;border:0;border-radius:0;box-shadow:none;padding:14mm 14mm 10mm;page-break-after:always}
        .sheet:last-child{page-break-after:auto}
        .warn{color:#b45309 !important;-webkit-print-color-adjust:exact;print-color-adjust:exact}
        .summary .grand{-webkit-print-color-adjust:exact;print-color-adjust:exact}
      }
      @page{size:letter;margin:0}
    </style></head>
    <body>
      <div class="bar"><h1>Individual timesheets — ${esc2(locName)}</h1><span class="n">${d.staff.length} staff · ${esc2(d.start)} → ${esc2(d.end)}</span><button onclick="window.print()">🖨 Print / Save as PDF</button></div>
      ${d.staff.map(page).join('')}
    </body></html>`;

  const w = window.open('', '_blank');
  if (!w) { toast('Pop-up blocked — allow pop-ups for this site to open the printouts.', true); return; }
  w.document.open(); w.document.write(html); w.document.close();
  try { w.focus(); } catch { /* noop */ }
  // Give the new document a moment to lay out before invoking the print dialog.
  setTimeout(() => { try { w.print(); } catch { /* user can use the Print button */ } }, 450);
}

// Modal: a staff member's clock-in/out photos over the report's date range.
async function openStaffPunchPhotos(userId, name, start, end) {
  const host = $('modalHost');
  const close = () => { host.innerHTML = ''; };
  host.innerHTML = `<div class="modal-bg"><div class="modal photo-gallery"><div class="row-between"><h4 style="margin:0">📷 ${esc(name)} · punch photos</h4><button class="btn sm ghost" id="ppX">✕</button></div>
    <p class="sub" style="color:var(--muted);margin:.2rem 0 .6rem">${esc(start)} → ${esc(end)}</p>
    <div id="ppGrid"><div class="empty">Loading…</div></div></div></div>`;
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
  $('ppX').onclick = close;
  const q = new URLSearchParams({ user_id: userId, start, end });
  if (reportFilter.loc) q.set('location_id', reportFilter.loc);
  let data; try { data = await api('/timeclock/punch-photos?' + q.toString()); } catch (e) { $('ppGrid').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  if (!data.photos.length) { $('ppGrid').innerHTML = '<div class="empty">No punch photos for this staffer in range.</div>'; return; }
  $('ppGrid').innerHTML = data.photos.map(p => `<figure class="pg-item"><div class="pg-img-wrap"><img alt="Punch photo" data-load="${p.photo_id}"></div>
    <figcaption>${p.kind === 'out' ? '🔴 Out' : '🟢 In'} · ${esc(p.work_date)} ${esc(p.at)}${p.location ? ' · ' + esc(shortLoc(p.location)) : ''}</figcaption></figure>`).join('');
  for (const p of data.photos) {
    try {
      const res = await fetch('/api/timeclock/photo/' + p.photo_id, { headers: S.token ? { Authorization: 'Bearer ' + S.token } : {} });
      if (!res.ok) continue;
      const url = URL.createObjectURL(await res.blob());
      const img = $('ppGrid').querySelector(`[data-load="${p.photo_id}"]`);
      if (img) { img.src = url; img.onclick = () => pgLightbox(url); }
    } catch { /* skip a failed thumbnail */ }
  }
}

// Build a payroll export (CSV or Excel-openable .xls) from the loaded timesheet data.
// Includes the per-staff breakdown (regular / OT / DT hours + gross) and a per-location
// gross-pay summary with a grand total, so finance can reconcile pay end to end.
function exportTimesheets(d, locName, kind) {
  const cols = ['Staff', 'Employee code', 'Role', 'Location', 'Days', 'Total hours', 'Regular hrs', 'OT hrs', 'Double-time hrs', 'Break min', 'Break over-limit min', 'Long breaks', 'Missed breaks', 'Hourly rate', 'Gross pay'];
  const staffRows = d.by_staff.map(s => [s.name, s.employee_code || '', roleLabel(s.role), shortLoc(s.location) || '', s.shifts, s.hours, s.reg_hours, s.ot_hours, s.dt_hours, s.break_minutes || 0, s.break_over_minutes || 0, s.long_breaks || 0, s.missed_breaks || 0, s.hourly_rate, s.labor_cost]);
  const staffTotal = ['TOTAL', '', '', '', '', d.total_hours, '', d.total_ot_hours, d.total_dt_hours || 0, d.total_break_minutes || 0, d.total_break_over_minutes || 0, d.total_long_breaks || 0, d.total_missed_breaks || 0, '', d.total_labor_cost];
  const locCols = ['Location', 'Staff', 'Hours', 'OT hrs', 'DT hrs', 'Gross pay'];
  const locRows = (d.by_location || []).map(l => [shortLoc(l.location) || '—', l.headcount, l.hours, l.ot_hours, l.dt_hours || 0, l.labor_cost]);
  const locTotal = ['All locations', d.headcount, d.total_hours, d.total_ot_hours, d.total_dt_hours || 0, d.total_labor_cost];
  const base = `timesheet_${(locName || 'all').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}_${d.start}_to_${d.end}`;
  const fname = kind === 'xls' ? `${base}.xls` : kind === 'gsheet' ? `${base}_google-sheets.csv` : `${base}.csv`;
  const title = `Phở Hà Nội — Timesheet · ${locName} · ${d.start} to ${d.end}`;
  const note = 'California daily rule per day: first 8h regular, 8–12h = OT at 1.5×, past 12h = double-time at 2×. OT hrs and Double-time hrs are separate; gross applies each multiplier.';
  // CSV and Google Sheets share the same clean, UTF-8, no-BOM CSV — a BOM can leave a stray
  // character in the first cell on Google Sheets import, so we deliberately omit it.
  if (kind === 'csv' || kind === 'gsheet') {
    const q = (v) => { const s = String(v == null ? '' : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const block = [[title], [note], [], cols, ...staffRows, [], staffTotal, [], ['Gross pay by location'], locCols, ...locRows, locTotal];
    downloadBlob(block.map(r => r.map(q).join(',')).join('\r\n'), fname, 'text/csv;charset=utf-8');
  } else {
    // HTML-table workbook — Excel opens it natively, keeping columns and number formats.
    const headRow = (arr) => '<tr>' + arr.map(c => `<th style="background:#930B19;color:#fff;text-align:left">${escHtml(c)}</th>`).join('') + '</tr>';
    const bodyRow = (arr, bold) => '<tr>' + arr.map(c => `<td${bold ? ' style="font-weight:bold"' : ''}>${escHtml(c)}</td>`).join('') + '</tr>';
    const staffTbl = `<table border="1"><thead>${headRow(cols)}</thead><tbody>${staffRows.map(r => bodyRow(r)).join('')}${bodyRow(staffTotal, true)}</tbody></table>`;
    const locTbl = `<table border="1"><thead>${headRow(locCols)}</thead><tbody>${locRows.map(r => bodyRow(r)).join('')}${bodyRow(locTotal, true)}</tbody></table>`;
    const html = `<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="utf-8"></head><body>
      <h3>${escHtml(title)}</h3><p>${escHtml(note)}</p>${staffTbl}<h4>Gross pay by location</h4>${locTbl}</body></html>`;
    downloadBlob(html, fname, 'application/vnd.ms-excel');
  }
  if (kind === 'gsheet') toast(`Google Sheets CSV downloaded (${d.by_staff.length} staff) — in Google Sheets: File → Import → Upload it.`);
  else toast(`Exported ${d.by_staff.length} staff · ${kind.toUpperCase()}`);
}
function escHtml(s) { return String(s == null ? '' : s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])); }
function downloadBlob(content, filename, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

async function renderRepPayments() {
  const d = await api('/reports/payments' + reportQuery(true));
  const t = d.totals, total = t.total || 0, pct = (v) => total ? (v / total * 100).toFixed(1) + '%' : '—';
  $('view').innerHTML = `${reportFilters(true)}
    <div class="kpis">
      <div class="card"><div class="label">Total collected</div><div class="value">${money(total)}</div></div>
      <div class="card"><div class="label">Cash · ${pct(t.cash)}</div><div class="value">${money(t.cash)}</div></div>
      <div class="card"><div class="label">Card · ${pct(t.card)}</div><div class="value">${money(t.card)}</div></div>
      <div class="card"><div class="label">Online · ${pct(t.online)}</div><div class="value">${money(t.online)}</div></div>
    </div>
    ${d.by_location.length > 1 ? `<div class="section"><h3>By location</h3>
      <div class="table-wrap"><table><thead><tr><th>Location</th><th class="num">Cash</th><th class="num">Card</th><th class="num">Online</th><th class="num">Total</th></tr></thead><tbody>
        ${d.by_location.map(l => `<tr><td>${esc(shortLoc(l.location))}</td><td class="num">${money(l.cash)}</td><td class="num">${money(l.card)}</td><td class="num">${money(l.online)}</td><td class="num"><strong>${money(l.total)}</strong></td></tr>`).join('')}
      </tbody></table></div></div>` : ''}`;
  wireReportFilters(true);
}

// ── Break compliance (missed + over-limit breaks, for performance review) ────
// Primary: every scheduled break a staffer never took + every break over the 10-min
// limit, per-staff counts and a dated per-incident list. The break-reminder audit
// trail (proof staff were reminded) is kept below as a collapsible section.
async function renderRepBreaks() {
  const [d, rem] = await Promise.all([
    api('/reports/break-compliance' + reportQuery(true)),
    api('/reports/break-reminders' + reportQuery(true)).catch(() => null),
  ]);
  const locName = reportFilter.loc ? (shortLoc((S.locations.find(l => String(l.id) === String(reportFilter.loc)) || {}).name) || 'Selected location') : (myReportLocations().all ? 'All locations' : 'All my locations');
  const typeChip = (t) => t === 'missed' ? '<span class="badge red">Missed break</span>' : '<span class="badge gold">Long break</span>';
  $('view').innerHTML = `${reportFilters(true)}
    <div class="filters" style="align-items:flex-end">
      <button class="btn" id="bcRun">▶ Run report</button>
      <button class="btn ghost" id="bcCsv" ${d.incidents.length ? '' : 'disabled'}>⬇ CSV</button>
      <button class="btn ghost" id="bcXls" ${d.incidents.length ? '' : 'disabled'}>⬇ Excel</button>
      <span class="sub" style="color:var(--muted);align-self:center">${esc(locName)} · ${esc(d.start)} → ${esc(d.end)}</span>
    </div>
    <p class="sub" style="margin:.1rem 0 .7rem;color:var(--muted)">Break compliance for performance review: every <strong>scheduled break a staff member never took</strong> and every <strong>break over the 10-minute limit</strong>. A missed break is recorded once that staffer's work day is over.</p>
    <div class="kpis">
      <div class="card"><div class="label">Missed breaks</div><div class="value ${d.total_missed ? 'warn' : ''}">${d.total_missed}</div></div>
      <div class="card"><div class="label">Long breaks · &gt;10 min</div><div class="value ${d.total_long ? 'warn' : ''}">${d.total_long}</div></div>
      <div class="card"><div class="label">Staff affected</div><div class="value">${d.staff_affected}</div></div>
    </div>
    <div class="section"><h3>By staff</h3>
      <div class="table-wrap"><table><thead><tr><th>Staff</th><th>Code</th><th>Role</th><th>Location</th><th class="num">Missed</th><th class="num">Long</th></tr></thead><tbody>
        ${d.by_staff.length ? d.by_staff.map(s => `<tr><td><strong>${esc(s.name)}</strong></td><td class="mono">${esc(s.employee_code || '—')}</td><td><span class="badge ${ROLE_CHIP[s.role] || 'gray'}">${esc(roleLabel(s.role))}</span></td><td>${esc(shortLoc(s.location) || '—')}</td><td class="num ${s.missed ? 'warn' : ''}">${s.missed || '—'}</td><td class="num ${s.long ? 'warn' : ''}">${s.long || '—'}</td></tr>`).join('') : '<tr><td colspan="6" class="empty">No missed or long breaks in this range. 🎉</td></tr>'}
      </tbody></table></div></div>
    <div class="section"><h3>Every incident</h3>
      <div class="table-wrap"><table><thead><tr><th>Date</th><th>Staff</th><th>Location</th><th>Type</th><th class="num">Time</th><th>Detail</th></tr></thead><tbody>
        ${d.incidents.length ? d.incidents.map(i => `<tr><td>${esc(i.work_date)}</td><td><strong>${esc(i.name)}</strong></td><td>${esc(shortLoc(i.location) || '—')}</td><td>${typeChip(i.type)}</td><td class="num">${esc(i.time || '—')}</td><td>${esc(i.detail)}</td></tr>`).join('') : '<tr><td colspan="6" class="empty">No incidents in range.</td></tr>'}
      </tbody></table></div></div>
    ${rem ? `<details class="section" style="margin-top:1rem"><summary style="cursor:pointer;font-weight:600">Break-reminder audit trail · ${rem.total} sent, ${rem.acknowledged} acknowledged</summary>
      <p class="sub" style="margin:.4rem 0;color:var(--muted)">Proof each staff member was reminded ~10&nbsp;min before a scheduled break.</p>
      <div class="table-wrap"><table><thead><tr><th>Date</th><th>Location</th><th>Staff</th><th class="num">Break</th><th class="num">Reminded</th><th class="num">Acknowledged</th></tr></thead><tbody>
        ${rem.reminders.length ? rem.reminders.map(r => `<tr><td>${esc(r.work_date)}</td><td>${esc(shortLoc(r.location))}</td><td>${esc(r.name)}</td><td class="num">${esc(r.break_time)}</td><td class="num">${esc(r.sent_at || '—')}</td><td class="num">${r.acknowledged_at ? `<span class="badge green">${esc(r.acknowledged_at)}</span>` : '<span class="badge gray">—</span>'}</td></tr>`).join('') : '<tr><td colspan="6" class="empty">No break reminders in range.</td></tr>'}
      </tbody></table></div></details>` : ''}`;
  wireReportFilters(true);
  $('bcRun').onclick = renderRepBreaks;
  $('bcCsv').onclick = () => exportBreakCompliance(d, locName, 'csv');
  $('bcXls').onclick = () => exportBreakCompliance(d, locName, 'xls');
}

// CSV / Excel export of the break-compliance incident list (for a performance-review file).
function exportBreakCompliance(d, locName, kind) {
  const cols = ['Date', 'Staff', 'Employee code', 'Location', 'Type', 'Time', 'Detail'];
  const rows = d.incidents.map(i => [i.work_date, i.name, i.employee_code || '', shortLoc(i.location) || '', i.type === 'missed' ? 'Missed break' : 'Long break', i.time || '', i.detail]);
  const base = `break-compliance_${(locName || 'all').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}_${d.start}_to_${d.end}`;
  const fname = kind === 'xls' ? `${base}.xls` : `${base}.csv`;
  const title = `Phở Hà Nội — Break compliance · ${locName} · ${d.start} to ${d.end}`;
  const summary = `${d.total_missed} missed break(s), ${d.total_long} over-limit break(s), ${d.staff_affected} staff affected.`;
  if (kind === 'csv') {
    const q = (v) => { const s = String(v == null ? '' : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const block = [[title], [summary], [], cols, ...rows];
    downloadBlob(block.map(r => r.map(q).join(',')).join('\r\n'), fname, 'text/csv;charset=utf-8');
  } else {
    const headRow = (arr) => '<tr>' + arr.map(c => `<th style="background:#930B19;color:#fff;text-align:left">${escHtml(c)}</th>`).join('') + '</tr>';
    const bodyRow = (arr) => '<tr>' + arr.map(c => `<td>${escHtml(c)}</td>`).join('') + '</tr>';
    const tbl = `<table border="1"><thead>${headRow(cols)}</thead><tbody>${rows.map(bodyRow).join('')}</tbody></table>`;
    const html = `<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="utf-8"></head><body><h3>${escHtml(title)}</h3><p>${escHtml(summary)}</p>${tbl}</body></html>`;
    downloadBlob(html, fname, 'application/vnd.ms-excel');
  }
  toast(`Exported ${d.incidents.length} incident(s) · ${kind.toUpperCase()}`);
}

// ── Worked-Hours Acknowledgment: who has / hasn't e-signed the one-time form ──
const ACK_LANG_LABEL = { en: 'English', es: 'Español', vi: 'Tiếng Việt' };
async function renderRepAck() {
  const d = await api('/reports/hours-ack' + reportQuery(false));
  const locName = reportFilter.loc ? (shortLoc((S.locations.find(l => String(l.id) === String(reportFilter.loc)) || {}).name) || 'Selected location') : (myReportLocations().all ? 'All locations' : 'All my locations');
  if (!S.ackFilter) S.ackFilter = d.unsigned + d.outdated ? 'pending' : 'all';
  const pct = d.total ? Math.round(d.signed / d.total * 100) : 0;
  const statusChip = (s) => s === 'signed' ? '<span class="badge green">✓ Signed</span>' : s === 'outdated' ? '<span class="badge gold">Old version</span>' : '<span class="badge red">Not signed</span>';
  const pending = d.unsigned + d.outdated;
  const filt = (arr) => S.ackFilter === 'all' ? arr : S.ackFilter === 'signed' ? arr.filter(x => x.status === 'signed') : arr.filter(x => x.status !== 'signed');
  const shown = filt(d.staff);
  $('view').innerHTML = `${reportFilters(false)}
    <div class="filters" style="align-items:flex-end">
      <button class="btn" id="akRun">▶ Run report</button>
      <button class="btn ghost" id="akCsv" ${d.total ? '' : 'disabled'}>⬇ CSV</button>
      <button class="btn ghost" id="akXls" ${d.total ? '' : 'disabled'}>⬇ Excel</button>
      <span class="sub" style="color:var(--muted);align-self:center">${esc(locName)} · policy v${esc(d.version)}</span>
    </div>
    <p class="sub" style="margin:.1rem 0 .7rem;color:var(--muted)">Who has e-signed the one-time <strong>Worked-Hours Acknowledgment</strong>. Staff who haven't signed are blocked from confirming their hours until they do. “Old version” means they signed an earlier policy and should re-sign.</p>
    <div class="kpis">
      <div class="card"><div class="label">Signed</div><div class="value" style="color:var(--ok,#16a34a)">${d.signed}</div></div>
      <div class="card"><div class="label">Not signed</div><div class="value ${d.unsigned ? 'warn' : ''}">${d.unsigned}</div></div>
      ${d.outdated ? `<div class="card"><div class="label">Old version</div><div class="value warn">${d.outdated}</div></div>` : ''}
      <div class="card"><div class="label">Coverage</div><div class="value">${pct}%</div></div>
    </div>
    <div style="display:flex;gap:.35rem;margin:.2rem 0 .6rem;flex-wrap:wrap">
      ${[['pending', `Still to sign (${pending})`], ['signed', `Signed (${d.signed})`], ['all', `All staff (${d.total})`]].map(([f, l]) => `<button class="btn sm ${S.ackFilter === f ? '' : 'ghost'}" data-akf="${f}">${esc(l)}</button>`).join('')}
    </div>
    <div class="section"><div class="table-wrap"><table><thead><tr><th>Staff</th><th>Code</th><th>Role</th><th>Location</th><th>Status</th><th>Signed on</th><th>Language</th></tr></thead><tbody>
      ${shown.length ? shown.map(s => `<tr><td><strong>${esc(s.name)}</strong></td><td class="mono">${esc(s.employee_code || '—')}</td><td><span class="badge ${ROLE_CHIP[s.role] || 'gray'}">${esc(roleLabel(s.role))}</span></td><td>${esc(shortLoc(s.location) || '—')}</td><td>${statusChip(s.status)}</td><td>${s.signed_at ? esc(new Date(s.signed_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })) : '—'}</td><td>${s.lang ? esc(ACK_LANG_LABEL[s.lang] || s.lang) : '—'}</td></tr>`).join('') : `<tr><td colspan="7" class="empty">${S.ackFilter === 'pending' ? 'Everyone has signed the current version. 🎉' : 'No staff match this filter.'}</td></tr>`}
    </tbody></table></div></div>`;
  wireReportFilters(false);
  $('akRun').onclick = renderRepAck;
  $('akCsv').onclick = () => exportHoursAck(d, locName, 'csv');
  $('akXls').onclick = () => exportHoursAck(d, locName, 'xls');
  $('view').querySelectorAll('[data-akf]').forEach(b => b.onclick = () => { S.ackFilter = b.dataset.akf; renderRepAck(); });
}

// ── Reports → Documents: signing status across authored HR documents ──────────
async function renderRepDocuments() {
  let d; try { d = await api('/hrdocs/report'); } catch (e) { $('view').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  const docs = d.documents || [];
  const tot = docs.reduce((a, x) => { const c = x.counts || {}; a.assigned += c.assigned || 0; a.signed += c.signed || 0; a.pending += (c.pending || 0) + (c.viewed || 0); a.declined += c.declined || 0; return a; }, { assigned: 0, signed: 0, pending: 0, declined: 0 });
  const overdue = docs.filter(x => x.overdue).length;
  const rows = docs.map(x => { const c = x.counts || {};
    return `<tr data-rdoc="${x.id}" style="cursor:pointer"><td><strong>${esc(x.title)}</strong>${x.overdue ? ' <span class="badge out">overdue</span>' : ''}<div class="sub" style="color:var(--muted);font-size:.72rem">${x.location ? esc(x.location) + ' · ' : ''}${x.author ? 'by ' + esc(x.author) : ''}</div></td>
      <td>${DOC_CAT_LABEL[x.category] || ''}</td><td class="num">${c.signed || 0}/${c.assigned || 0}</td><td class="num">${(c.pending || 0) + (c.viewed || 0) || '—'}</td><td class="num">${c.declined || '—'}</td><td class="num">${x.due_date ? docDate(x.due_date) : '—'}</td></tr>`;
  }).join('');
  $('view').innerHTML = `
    <p class="sub" style="margin:.1rem 0 .7rem;color:var(--muted)">Signing status of documents you've sent (warnings, policy acknowledgments, notices, reviews). Tap a row to open it and see per-staff detail or retrieve a signed copy.</p>
    <div class="kpis">
      <div class="card"><div class="label">Assigned</div><div class="value">${tot.assigned}</div></div>
      <div class="card"><div class="label">Signed</div><div class="value" style="color:var(--ok,#16a34a)">${tot.signed}</div></div>
      <div class="card"><div class="label">Pending</div><div class="value ${tot.pending ? 'warn' : ''}">${tot.pending}</div></div>
      <div class="card"><div class="label">Declined</div><div class="value ${tot.declined ? 'warn' : ''}">${tot.declined}</div></div>
      ${overdue ? `<div class="card"><div class="label">Overdue</div><div class="value warn">${overdue}</div></div>` : ''}
    </div>
    <div class="section"><div class="table-wrap"><table><thead><tr><th>Document</th><th>Category</th><th class="num">Signed</th><th class="num">Pending</th><th class="num">Declined</th><th class="num">Due</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="6" class="empty">No documents sent yet. Create one in the 📝 Documents section.</td></tr>'}</tbody></table></div></div>`;
  $('view').querySelectorAll('[data-rdoc]').forEach(r => r.onclick = () => { S.section = 'documents'; S.docView = 'detail'; S.docDetailId = +r.dataset.rdoc; setActiveNav('documents'); $('pageTitle').textContent = 'Documents'; $('tabs').classList.add('hidden'); renderDocsAuthor(); });
}

// ── Schedule conflicts: staff double-booked across locations (today forward) ──
async function renderRepConflicts() {
  const d = await api('/reports/schedule-conflicts' + reportQuery(false));
  const locName = reportFilter.loc ? (shortLoc((S.locations.find(l => String(l.id) === String(reportFilter.loc)) || {}).name) || 'Selected location') : (myReportLocations().all ? 'All locations' : 'All my locations');
  const fmtD = (iso) => { const dt = new Date(iso + 'T00:00:00'); return isNaN(dt) ? iso : dt.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }); };
  $('view').innerHTML = `${reportFilters(false)}
    <div class="filters" style="align-items:flex-end">
      <button class="btn" id="cfRun">▶ Run report</button>
      <button class="btn ghost" id="cfCsv" ${d.total ? '' : 'disabled'}>⬇ CSV</button>
      <button class="btn ghost" id="cfXls" ${d.total ? '' : 'disabled'}>⬇ Excel</button>
      <span class="sub" style="color:var(--muted);align-self:center">${esc(locName)} · from ${esc(d.as_of)}</span>
    </div>
    <p class="sub" style="margin:.1rem 0 .7rem;color:var(--muted)">Staff scheduled at <strong>two locations at the same time</strong> (overlapping work shifts at different stores), today onward. New scheduling is already blocked from creating these — this lists any that were set before that control so you can fix them.</p>
    <div class="kpis">
      <div class="card"><div class="label">Conflicts</div><div class="value ${d.total ? 'warn' : ''}">${d.total}</div></div>
      <div class="card"><div class="label">Staff affected</div><div class="value ${d.staff_count ? 'warn' : ''}">${d.staff_count}</div></div>
    </div>
    <div class="section"><div class="table-wrap"><table><thead><tr><th>Staff</th><th>Code</th><th>Role</th><th>Day</th><th>Location A</th><th>Location B</th></tr></thead><tbody>
      ${d.conflicts.length ? d.conflicts.map(c => `<tr>
        <td><strong>${esc(c.name)}</strong></td>
        <td class="mono">${esc(c.employee_code || '—')}</td>
        <td><span class="badge ${ROLE_CHIP[c.role] || 'gray'}">${esc(roleLabel(c.role))}</span></td>
        <td>${esc(fmtD(c.date))}</td>
        <td><strong>${esc(shortLoc(c.a.location))}</strong> <span class="mono">${esc(c.a.start)}–${esc(c.a.end)}</span></td>
        <td><strong>${esc(shortLoc(c.b.location))}</strong> <span class="mono">${esc(c.b.start)}–${esc(c.b.end)}</span></td>
      </tr>`).join('') : '<tr><td colspan="6" class="empty">No cross-location double-bookings. 🎉</td></tr>'}
    </tbody></table></div></div>`;
  wireReportFilters(false);
  $('cfRun').onclick = renderRepConflicts;
  $('cfCsv').onclick = () => exportConflicts(d, locName, 'csv');
  $('cfXls').onclick = () => exportConflicts(d, locName, 'xls');
}

function exportConflicts(d, locName, kind) {
  const cols = ['Staff', 'Employee code', 'Role', 'Date', 'Location A', 'A start', 'A end', 'Location B', 'B start', 'B end'];
  const rows = d.conflicts.map(c => [c.name, c.employee_code || '', roleLabel(c.role), c.date, shortLoc(c.a.location), c.a.start, c.a.end, shortLoc(c.b.location), c.b.start, c.b.end]);
  const base = `schedule-conflicts_${(locName || 'all').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}_from_${d.as_of}`;
  const fname = kind === 'xls' ? `${base}.xls` : `${base}.csv`;
  const title = `Phở Hà Nội — Cross-location schedule conflicts · ${locName} · from ${d.as_of}`;
  const summary = `${d.total} conflict${d.total === 1 ? '' : 's'} across ${d.staff_count} staff.`;
  if (kind === 'csv') {
    const q = (v) => { const s = String(v == null ? '' : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const block = [[title], [summary], [], cols, ...rows];
    downloadBlob('﻿' + block.map(r => r.map(q).join(',')).join('\r\n'), fname, 'text/csv;charset=utf-8');
  } else {
    const headRow = (arr) => '<tr>' + arr.map(c => `<th style="background:#930B19;color:#fff;text-align:left">${escHtml(c)}</th>`).join('') + '</tr>';
    const bodyRow = (arr) => '<tr>' + arr.map(c => `<td>${escHtml(c)}</td>`).join('') + '</tr>';
    const tbl = `<table border="1"><thead>${headRow(cols)}</thead><tbody>${rows.map(bodyRow).join('')}</tbody></table>`;
    const html = `<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="utf-8"></head><body><h3>${escHtml(title)}</h3><p>${escHtml(summary)}</p>${tbl}</body></html>`;
    downloadBlob(html, fname, 'application/vnd.ms-excel');
  }
  toast(`Exported ${d.conflicts.length} conflict(s) · ${kind.toUpperCase()}`);
}

// ── Attendance exceptions: forgotten clock-outs/ins, lates, missed & long breaks ──
const ATT_TYPES = [['no_show', 'No-show', 'red'], ['forgot_out', 'Forgot clock-out', 'gold'], ['forgot_in', 'Forgot clock-in', 'gold'], ['late', 'Late', 'blue'], ['missed_break', 'Missed break', 'red'], ['long_break', 'Long break', 'gold']];
const ATT_LABEL = Object.fromEntries(ATT_TYPES.map(([k, l]) => [k, l]));
const ATT_CHIPCLASS = Object.fromEntries(ATT_TYPES.map(([k, , c]) => [k, c]));
async function renderRepAttendance() {
  const d = await api('/reports/attendance-exceptions' + reportQuery(true, true));
  const locName = reportFilter.loc ? (shortLoc((S.locations.find(l => String(l.id) === String(reportFilter.loc)) || {}).name) || 'Selected location') : (myReportLocations().all ? 'All locations' : 'All my locations');
  if (!S.attType) S.attType = 'all';
  const typeChip = (t) => `<span class="badge ${ATT_CHIPCLASS[t] || 'gray'}">${esc(ATT_LABEL[t] || t)}</span>`;
  const shown = S.attType === 'all' ? d.incidents : d.incidents.filter(i => i.type === S.attType);
  const T = d.totals;
  $('view').innerHTML = `${reportFilters(true, staffFilterField(d.staff_options))}
    <div class="filters" style="align-items:flex-end">
      <button class="btn" id="atRun">▶ Run report</button>
      <button class="btn ghost" id="atCsv" ${d.incidents.length ? '' : 'disabled'}>⬇ CSV</button>
      <button class="btn ghost" id="atXls" ${d.incidents.length ? '' : 'disabled'}>⬇ Excel</button>
      <span class="sub" style="color:var(--muted);align-self:center">${esc(locName)} · ${esc(d.start)} → ${esc(d.end)}</span>
    </div>
    <p class="sub" style="margin:.1rem 0 .7rem;color:var(--muted)">Attendance exceptions for review across all locations: <strong>no-shows</strong> (scheduled but never clocked in — no hours counted), <strong>forgotten clock-outs</strong> (auto-closed at the scheduled end, or closed by a manager), <strong>forgotten clock-ins</strong> (a manager had to punch them in), <strong>late</strong> clock-ins, <strong>missed breaks</strong>, and <strong>long</strong> (over-the-limit) breaks.</p>
    <div class="kpis">
      <div class="card"><div class="label">No-show</div><div class="value ${T.no_show ? 'warn' : ''}">${T.no_show}</div></div>
      <div class="card"><div class="label">Forgot clock-out</div><div class="value ${T.forgot_out ? 'warn' : ''}">${T.forgot_out}</div></div>
      <div class="card"><div class="label">Forgot clock-in</div><div class="value ${T.forgot_in ? 'warn' : ''}">${T.forgot_in}</div></div>
      <div class="card"><div class="label">Late</div><div class="value ${T.late ? 'warn' : ''}">${T.late}</div></div>
      <div class="card"><div class="label">Missed break</div><div class="value ${T.missed_break ? 'warn' : ''}">${T.missed_break}</div></div>
      <div class="card"><div class="label">Long break</div><div class="value ${T.long_break ? 'warn' : ''}">${T.long_break}</div></div>
      <div class="card"><div class="label">Staff affected</div><div class="value">${d.staff_affected}</div></div>
    </div>
    <div class="section"><h3>By staff</h3>
      <div class="table-wrap"><table><thead><tr><th>Staff</th><th>Code</th><th>Role</th><th>Location</th><th class="num">No-show</th><th class="num">Forgot out</th><th class="num">Forgot in</th><th class="num">Late</th><th class="num">Missed brk</th><th class="num">Long brk</th><th class="num">Total</th></tr></thead><tbody>
        ${d.by_staff.length ? d.by_staff.map(s => `<tr><td><strong>${esc(s.name)}</strong></td><td class="mono">${esc(s.employee_code || '—')}</td><td><span class="badge ${ROLE_CHIP[s.role] || 'gray'}">${esc(roleLabel(s.role))}</span></td><td>${esc(shortLoc(s.location) || '—')}</td><td class="num ${s.no_show ? 'warn' : ''}">${s.no_show || '—'}</td><td class="num ${s.forgot_out ? 'warn' : ''}">${s.forgot_out || '—'}</td><td class="num ${s.forgot_in ? 'warn' : ''}">${s.forgot_in || '—'}</td><td class="num ${s.late ? 'warn' : ''}">${s.late || '—'}</td><td class="num ${s.missed_break ? 'warn' : ''}">${s.missed_break || '—'}</td><td class="num ${s.long_break ? 'warn' : ''}">${s.long_break || '—'}</td><td class="num"><strong>${s.total}</strong></td></tr>`).join('') : '<tr><td colspan="11" class="empty">No attendance exceptions in this range. 🎉</td></tr>'}
      </tbody></table></div></div>
    <div class="section"><h3>Every incident</h3>
      <div style="display:flex;gap:.35rem;margin:.2rem 0 .6rem;flex-wrap:wrap">
        ${[['all', `All (${T.all})`], ...ATT_TYPES.map(([k, l]) => [k, `${l} (${T[k]})`])].map(([f, l]) => `<button class="btn sm ${S.attType === f ? '' : 'ghost'}" data-atf="${f}">${esc(l)}</button>`).join('')}
      </div>
      <div class="table-wrap"><table><thead><tr><th>Date</th><th>Staff</th><th>Location</th><th>Type</th><th class="num">Time</th><th>Detail</th></tr></thead><tbody>
        ${shown.length ? shown.map(i => `<tr><td>${esc(i.work_date)}</td><td><strong>${esc(i.name)}</strong> <span class="mono" style="color:var(--muted);font-size:.75rem">${esc(i.employee_code || '')}</span></td><td>${esc(shortLoc(i.location) || '—')}</td><td>${typeChip(i.type)}</td><td class="num">${esc(i.time || '—')}</td><td>${esc(i.detail)}</td></tr>`).join('') : '<tr><td colspan="6" class="empty">No incidents match this filter.</td></tr>'}
      </tbody></table></div></div>`;
  wireReportFilters(true);
  wireStaffFilter(renderRepAttendance);
  $('atRun').onclick = renderRepAttendance;
  $('atCsv').onclick = () => exportAttendance(d, locName, 'csv');
  $('atXls').onclick = () => exportAttendance(d, locName, 'xls');
  $('view').querySelectorAll('[data-atf]').forEach(b => b.onclick = () => { S.attType = b.dataset.atf; renderRepAttendance(); });
}

// CSV / Excel export of every attendance incident in range (all types).
function exportAttendance(d, locName, kind) {
  const cols = ['Date', 'Staff', 'Employee code', 'Role', 'Location', 'Type', 'Time', 'Detail'];
  const rows = d.incidents.map(i => [i.work_date, i.name, i.employee_code || '', roleLabel(i.role), shortLoc(i.location) || '', ATT_LABEL[i.type] || i.type, i.time || '', i.detail]);
  const base = `attendance-exceptions_${(locName || 'all').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}_${d.start}_to_${d.end}`;
  const fname = kind === 'xls' ? `${base}.xls` : `${base}.csv`;
  const title = `Phở Hà Nội — Attendance exceptions · ${locName} · ${d.start} to ${d.end}`;
  const T = d.totals;
  const summary = `${T.all} incident(s): ${T.no_show} no-show, ${T.forgot_out} forgot clock-out, ${T.forgot_in} forgot clock-in, ${T.late} late, ${T.missed_break} missed break, ${T.long_break} long break; ${d.staff_affected} staff affected.`;
  if (kind === 'csv') {
    const q = (v) => { const s = String(v == null ? '' : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const block = [[title], [summary], [], cols, ...rows];
    downloadBlob('﻿' + block.map(r => r.map(q).join(',')).join('\r\n'), fname, 'text/csv;charset=utf-8');
  } else {
    const headRow = (arr) => '<tr>' + arr.map(c => `<th style="background:#930B19;color:#fff;text-align:left">${escHtml(c)}</th>`).join('') + '</tr>';
    const bodyRow = (arr) => '<tr>' + arr.map(c => `<td>${escHtml(c)}</td>`).join('') + '</tr>';
    const tbl = `<table border="1"><thead>${headRow(cols)}</thead><tbody>${rows.map(bodyRow).join('')}</tbody></table>`;
    const html = `<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="utf-8"></head><body><h3>${escHtml(title)}</h3><p>${escHtml(summary)}</p>${tbl}</body></html>`;
    downloadBlob(html, fname, 'application/vnd.ms-excel');
  }
  toast(`Exported ${d.incidents.length} incident(s) · ${kind.toUpperCase()}`);
}

// ── No-shows report: scheduled but never came to work, shown WITH the actual shift they
// were scheduled for (date, scheduled start–end, scheduled hours, position). No hours counted.
async function renderRepNoShows() {
  let d; try { d = await api('/reports/no-shows' + reportQuery(true)); }
  catch (e) { $('view').innerHTML = `${reportFilters(true)}<div class="empty">${esc(e.message)}</div>`; wireReportFilters(true); return; }
  const locName = reportFilter.loc ? (shortLoc((S.locations.find(l => String(l.id) === String(reportFilter.loc)) || {}).name) || 'Selected location') : (myReportLocations().all ? 'All locations' : 'All my locations');
  const T = d.totals;
  const sched = (i) => i.start_time ? `<span class="mono" style="font-size:.85rem">${esc(to12h(i.start_time))}–${esc(to12h(i.end_time || i.start_time))}</span>` : '<span style="color:var(--muted)">—</span>';
  const pos = (i) => (i.positions && i.positions.length) ? esc(i.positions.join(', ')) : '<span style="color:var(--muted)">—</span>';
  $('view').innerHTML = `${reportFilters(true)}
    <div class="filters" style="align-items:flex-end">
      <button class="btn" id="nsRun">▶ Run report</button>
      <button class="btn ghost" id="nsCsv" ${d.incidents.length ? '' : 'disabled'}>⬇ CSV</button>
      <button class="btn ghost" id="nsXls" ${d.incidents.length ? '' : 'disabled'}>⬇ Excel</button>
      <span class="sub" style="color:var(--muted);align-self:center">${esc(locName)} · ${esc(d.start)} → ${esc(d.end)}</span>
    </div>
    <p class="sub" style="margin:.1rem 0 .7rem;color:var(--muted)">Staff who were <strong>scheduled but never clocked in</strong> — shown with the shift they were scheduled for (date, hours and position). <strong>No hours are counted</strong> for a no-show; this is the accountability record. Recorded automatically once a scheduled shift's window fully passes with no clock-in.</p>
    <div class="kpis">
      <div class="card"><div class="label">No-shows</div><div class="value ${T.no_shows ? 'bad' : ''}">${T.no_shows}</div></div>
      <div class="card"><div class="label">Staff affected</div><div class="value">${T.staff_affected}</div></div>
      <div class="card"><div class="label">Scheduled hours missed</div><div class="value">${fmtDur(T.scheduled_minutes)}</div></div>
    </div>
    <div class="section"><h3>By staff</h3>
      <div class="table-wrap"><table><thead><tr><th>Staff</th><th>Code</th><th>Role</th><th>Location</th><th class="num">No-shows</th><th class="num">Scheduled hrs missed</th></tr></thead><tbody>
        ${d.by_staff.length ? d.by_staff.map(s => `<tr><td><strong>${esc(s.name)}</strong></td><td class="mono">${esc(s.employee_code || '—')}</td><td><span class="badge ${ROLE_CHIP[s.role] || 'gray'}">${esc(roleLabel(s.role))}</span></td><td>${esc(shortLoc(s.location) || '—')}</td><td class="num ${s.no_shows ? 'warn' : ''}"><strong>${s.no_shows}</strong></td><td class="num">${fmtDur(s.scheduled_minutes)}</td></tr>`).join('') : '<tr><td colspan="6" class="empty">No no-shows in this range. 🎉</td></tr>'}
      </tbody></table></div></div>
    <div class="section"><h3>Every no-show</h3>
      <div class="table-wrap"><table><thead><tr><th>Date</th><th>Staff</th><th>Location</th><th>Scheduled shift</th><th class="num">Scheduled hrs</th><th>Position</th></tr></thead><tbody>
        ${d.incidents.length ? d.incidents.map(i => `<tr class="tc-unscheduled"><td>${esc(fmtDay(i.work_date))}</td><td><strong>${esc(i.name)}</strong> <span class="mono" style="color:var(--muted);font-size:.75rem">${esc(i.employee_code || '')}</span></td><td>${esc(shortLoc(i.location) || '—')}</td><td>${sched(i)}</td><td class="num">${i.scheduled_minutes ? fmtDur(i.scheduled_minutes) : '—'}</td><td>${pos(i)}</td></tr>`).join('') : '<tr><td colspan="6" class="empty">No no-shows in this range. 🎉</td></tr>'}
      </tbody></table></div></div>`;
  wireReportFilters(true);
  $('nsRun').onclick = renderRepNoShows;
  $('nsCsv').onclick = () => exportNoShows(d, locName, 'csv');
  $('nsXls').onclick = () => exportNoShows(d, locName, 'xls');
}

// CSV / Excel export of the no-shows report (one row per missed shift, with its schedule).
function exportNoShows(d, locName, kind) {
  const cols = ['Date', 'Staff', 'Employee code', 'Role', 'Location', 'Scheduled start', 'Scheduled end', 'Scheduled hrs', 'Position', 'Clocked in'];
  const h = (m) => m ? Math.round(m / 60 * 100) / 100 : 0;
  const rows = d.incidents.map(i => [i.work_date, i.name, i.employee_code || '', roleLabel(i.role), shortLoc(i.location) || '', i.start_time || '', i.end_time || '', h(i.scheduled_minutes), (i.positions || []).join('; '), 'No']);
  const base = `no-shows_${(locName || 'all').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}_${d.start}_to_${d.end}`;
  const fname = kind === 'xls' ? `${base}.xls` : `${base}.csv`;
  const title = `Phở Hà Nội — No-shows · ${locName} · ${d.start} to ${d.end}`;
  const T = d.totals;
  const summary = `${T.no_shows} no-show(s) · ${T.staff_affected} staff affected · ${h(T.scheduled_minutes)}h scheduled but not worked. No hours counted.`;
  if (kind === 'csv') {
    const q = (v) => { const s = String(v == null ? '' : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const block = [[title], [summary], [], cols, ...rows];
    downloadBlob('﻿' + block.map(r => r.map(q).join(',')).join('\r\n'), fname, 'text/csv;charset=utf-8');
  } else {
    const headRow = (arr) => '<tr>' + arr.map(c => `<th style="background:#930B19;color:#fff;text-align:left">${escHtml(c)}</th>`).join('') + '</tr>';
    const bodyRow = (arr) => '<tr>' + arr.map(c => `<td>${escHtml(c)}</td>`).join('') + '</tr>';
    const tbl = `<table border="1"><thead>${headRow(cols)}</thead><tbody>${rows.map(bodyRow).join('')}</tbody></table>`;
    const html = `<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="utf-8"></head><body><h3>${escHtml(title)}</h3><p>${escHtml(summary)}</p>${tbl}</body></html>`;
    downloadBlob(html, fname, 'application/vnd.ms-excel');
  }
  toast(`Exported ${rows.length} no-show(s) · ${kind.toUpperCase()}`);
}

// ── Alerts Log: the searchable archive of operational alerts (timeclock exceptions, waitlist
// auto-clears, distribution notices) that used to flood Nha Le's inbox. Filter by date, staff
// name, category and type. Access: anyone with the Reports cap; managers see only their location.
const alertFilter = { staff: '', category: '', type: '' };
async function renderRepAlerts() {
  const extra = new URLSearchParams();
  if (alertFilter.staff) extra.set('staff', alertFilter.staff);
  if (alertFilter.category) extra.set('category', alertFilter.category);
  if (alertFilter.type) extra.set('type', alertFilter.type);
  const q = reportQuery(true) + (extra.toString() ? (reportQuery(true) ? '&' : '?') + extra.toString() : '');
  let d; try { d = await api('/reports/ops-alerts' + q); }
  catch (e) { $('view').innerHTML = `${reportFilters(true)}<div class="empty">${esc(e.message)}</div>`; wireReportFilters(true); return; }
  const locName = reportFilter.loc ? (shortLoc((S.locations.find(l => String(l.id) === String(reportFilter.loc)) || {}).name) || 'Selected location') : (myReportLocations().all ? 'All locations' : 'All my locations');
  const catLabel = { timeclock: 'Time clock', waitlist: 'Waitlist', distribution: 'Distribution' };
  const catOpts = ['<option value="">All types</option>'].concat((d.categories || []).map(c => `<option value="${esc(c)}" ${alertFilter.category === c ? 'selected' : ''}>${esc(catLabel[c] || c)}</option>`)).join('');
  const typeOpts = ['<option value="">All alerts</option>'].concat((d.types || []).map(t => `<option value="${esc(t)}" ${alertFilter.type === t ? 'selected' : ''}>${esc(t)}</option>`)).join('');
  const when = (r) => { let t = ''; try { t = new Date(r.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); } catch { t = ''; } return `${esc(fmtDay(r.alert_date))} <span class="mono" style="color:var(--muted);font-size:.78rem">${esc(t)}</span>`; };
  const catChip = (c) => `<span class="badge ${c === 'timeclock' ? 'gold' : c === 'waitlist' ? 'blue' : 'gray'}">${esc(catLabel[c] || c || '—')}</span>`;
  $('view').innerHTML = `${reportFilters(true)}
    <div class="filters" style="align-items:flex-end;flex-wrap:wrap">
      <div class="field"><label>Staff / guest name</label><input id="alStaff" type="text" placeholder="e.g. Efren" value="${esc(alertFilter.staff)}"></div>
      <div class="field"><label>Category</label><select id="alCat">${catOpts}</select></div>
      <div class="field"><label>Alert type</label><select id="alType">${typeOpts}</select></div>
      <button class="btn" id="alRun">▶ Run</button>
      <button class="btn ghost" id="alCsv" ${d.rows.length ? '' : 'disabled'}>⬇ CSV</button>
      <button class="btn ghost" id="alXls" ${d.rows.length ? '' : 'disabled'}>⬇ Excel</button>
      <span class="sub" style="color:var(--muted);align-self:center">${esc(locName)} · ${esc(d.start)} → ${esc(d.end)}</span>
    </div>
    <p class="sub" style="margin:.1rem 0 .7rem;color:var(--muted)">A searchable archive of operational alerts — <strong>time-clock</strong> exceptions (missed / early / auto clock-out, no-show, late, break), <strong>waitlist</strong> auto-clears, and <strong>distribution</strong> order / cancellation notices. These used to be sent to Nha Le's inbox daily; now they're recorded here. Search by <strong>date</strong>, <strong>staff name</strong>, category or type.</p>
    <div class="kpis">
      <div class="card"><div class="label">Alerts in range</div><div class="value">${d.total}</div></div>
      ${(d.by_category || []).slice(0, 3).map(c => `<div class="card"><div class="label">${esc(catLabel[c.category] || c.category)}</div><div class="value">${c.c}</div></div>`).join('')}
    </div>
    ${d.truncated ? `<p class="sub" style="color:var(--warn);margin:.1rem 0 .5rem">Showing the most recent ${d.returned} of ${d.total} — narrow the date range or filters to see the rest.</p>` : ''}
    <div class="section"><h3>By alert type</h3>
      <div class="table-wrap"><table><thead><tr><th>Alert type</th><th class="num">Count</th></tr></thead><tbody>
        ${(d.by_type || []).length ? d.by_type.map(t => `<tr><td>${esc(t.type)}</td><td class="num">${t.c}</td></tr>`).join('') : '<tr><td colspan="2" class="empty">No alerts in this range. 🎉</td></tr>'}
      </tbody></table></div></div>
    <div class="section"><h3>Every alert</h3>
      <div class="table-wrap"><table><thead><tr><th style="white-space:nowrap">When</th><th>Category</th><th>Alert</th><th>Staff / guest</th><th>Location</th><th>Detail</th></tr></thead><tbody>
        ${d.rows.length ? d.rows.map(r => `<tr>
          <td style="white-space:nowrap">${when(r)}</td>
          <td>${catChip(r.category)}</td>
          <td>${esc(r.type || r.subject || '—')}</td>
          <td>${r.staff_name ? `<strong>${esc(r.staff_name)}</strong>` : '<span style="color:var(--muted)">—</span>'}</td>
          <td>${esc(shortLoc(r.location) || '—')}</td>
          <td style="max-width:420px"><span style="white-space:pre-wrap">${esc(r.body || r.subject || '')}</span></td>
        </tr>`).join('') : '<tr><td colspan="6" class="empty">No alerts match these filters.</td></tr>'}
      </tbody></table></div></div>`;
  wireReportFilters(true);
  const rerun = () => { alertFilter.staff = ($('alStaff').value || '').trim(); alertFilter.category = $('alCat').value; alertFilter.type = $('alType').value; renderRepAlerts(); };
  $('alRun').onclick = rerun;
  $('alCat').onchange = rerun;
  $('alType').onchange = rerun;
  $('alStaff').onkeydown = (e) => { if (e.key === 'Enter') rerun(); };
  $('alCsv').onclick = () => exportAlerts(d, locName, 'csv');
  $('alXls').onclick = () => exportAlerts(d, locName, 'xls');
}

// CSV / Excel export of the Alerts Log (one row per alert).
function exportAlerts(d, locName, kind) {
  const catLabel = { timeclock: 'Time clock', waitlist: 'Waitlist', distribution: 'Distribution' };
  const cols = ['Date', 'Time', 'Category', 'Alert type', 'Staff / guest', 'Location', 'Detail'];
  const rows = d.rows.map(r => {
    let t = ''; try { t = new Date(r.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); } catch { t = ''; }
    return [r.alert_date, t, catLabel[r.category] || r.category || '', r.type || r.subject || '', r.staff_name || '', shortLoc(r.location) || '', (r.body || r.subject || '').replace(/\s+/g, ' ').trim()];
  });
  const base = `alerts-log_${(locName || 'all').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}_${d.start}_to_${d.end}`;
  const fname = kind === 'xls' ? `${base}.xls` : `${base}.csv`;
  const title = `Phở Hà Nội — Alerts Log · ${locName} · ${d.start} to ${d.end}`;
  const summary = `${d.total} alert(s)${d.truncated ? ` (exporting the most recent ${d.returned})` : ''}.`;
  if (kind === 'csv') {
    const qf = (v) => { const s = String(v == null ? '' : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const block = [[title], [summary], [], cols, ...rows];
    downloadBlob('﻿' + block.map(r => r.map(qf).join(',')).join('\r\n'), fname, 'text/csv;charset=utf-8');
  } else {
    const headRow = (arr) => '<tr>' + arr.map(c => `<th style="background:#930B19;color:#fff;text-align:left">${escHtml(c)}</th>`).join('') + '</tr>';
    const bodyRow = (arr) => '<tr>' + arr.map(c => `<td>${escHtml(c)}</td>`).join('') + '</tr>';
    const tbl = `<table border="1"><thead>${headRow(cols)}</thead><tbody>${rows.map(bodyRow).join('')}</tbody></table>`;
    const html = `<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="utf-8"></head><body><h3>${escHtml(title)}</h3><p>${escHtml(summary)}</p>${tbl}</body></html>`;
    downloadBlob(html, fname, 'application/vnd.ms-excel');
  }
  toast(`Exported ${rows.length} alert(s) · ${kind.toUpperCase()}`);
}

// ── Shift Detail report: per-shift attendance grouped by staff (like the Time Clock board,
// across a date range) — scheduled vs worked hours, late, long break, forgot in/out, no-show.
async function renderRepShiftDetail() {
  let d; try { d = await api('/reports/shift-detail' + reportQuery(true, true)); }
  catch (e) { $('view').innerHTML = `${reportFilters(true)}<div class="empty">${esc(e.message)}</div>`; wireReportFilters(true); return; }
  const locName = reportFilter.loc ? (shortLoc((S.locations.find(l => String(l.id) === String(reportFilter.loc)) || {}).name) || 'Selected location') : (myReportLocations().all ? 'All locations' : 'All my locations');
  const T = d.totals;
  const dash = '<span style="color:var(--muted)">—</span>';
  // A punch time with its kind tag: (i) clock-in, (o) clock-out, (b) break.
  const tTag = (t, k) => `${esc(t)}<span style="color:var(--muted);font-size:.82em">(${k})</span>`;
  const shiftLbl = (r) => r.block_start ? `<span class="mono" style="font-size:.85rem">${esc(to12h(r.block_start))}–${esc(to12h(r.block_end))}</span>` : '<span class="badge gray">unscheduled</span>';
  const lateCell = (r) => r.late_min > 0 ? `<span style="color:var(--out);font-weight:600">${r.late_min}m late</span>` : dash;
  const inCell = (r) => r.clock_in ? tTag(r.clock_in, 'i') : dash;
  const outCell = (r) => r.clock_out ? tTag(r.clock_out, 'o') : (r.no_show ? '' : dash);
  // Break column: each break's start time with (b) + "+N over", plus a chip for any missed break.
  const breakCell = (r) => {
    const parts = (r.break_times || []).map(b => `${tTag(b.time, 'b')}${b.over > 0 ? ` <span style="color:var(--out);font-weight:600">+${b.over} over</span>` : ''}`);
    if (r.missed_break > 0) parts.push(`<span class="badge gold" title="Scheduled break(s) not taken">⚠ ${r.missed_break} missed</span>`);
    return parts.length ? parts.join(' · ') : dash;
  };
  const flagBadges = (r) => [
    r.no_show ? '<span class="badge red">No-show</span>' : '',
    r.forgot_out ? '<span class="badge gold">Forgot clock-out</span>' : '',
    r.forgot_in ? '<span class="badge gold">Forgot clock-in</span>' : '',
    r.unscheduled ? '<span class="badge gray">Unscheduled</span>' : '',
    r.open ? '<span class="badge ok">🟢 On clock</span>' : '',
    r.status === 'scheduled' ? '<span class="badge gray">Upcoming</span>' : '',
    r.late_min > 0 ? '<span class="badge blue">⏰ Late</span>' : '',
  ].filter(Boolean).join(' ') || '<span class="badge green">✓ OK</span>';
  const staffCard = (u) => `<div class="section">
    <div class="row-between" style="flex-wrap:wrap;gap:.4rem">
      <h3 style="margin:0">${esc(u.name)} <span class="mono" style="color:var(--muted);font-size:.78rem">${esc(u.employee_code || '')}</span> <span class="badge ${ROLE_CHIP[u.role] || 'gray'}">${esc(roleLabel(u.role))}</span></h3>
      <span class="sub" style="color:var(--muted);align-self:center">Scheduled <strong>${fmtDur(u.totals.scheduled_min)}</strong> · Worked <strong>${fmtDur(u.totals.worked_min)}</strong>${u.totals.no_show ? ` · <span class="badge red">${u.totals.no_show} no-show</span>` : ''}${u.totals.late ? ` · <span class="badge blue">${u.totals.late} late</span>` : ''}${u.totals.long_break ? ` · <span class="badge gold">${u.totals.long_break} long break</span>` : ''}${u.totals.missed_break ? ` · <span class="badge gold">${u.totals.missed_break} missed break</span>` : ''}${u.totals.forgot_out ? ` · <span class="badge gold">${u.totals.forgot_out} forgot out</span>` : ''}${u.totals.forgot_in ? ` · <span class="badge gold">${u.totals.forgot_in} forgot in</span>` : ''}</span>
    </div>
    <div class="table-wrap"><table><thead><tr><th>Date</th><th>Shift</th><th class="num">Scheduled</th><th>Clock in</th><th>Clock out</th><th class="num">Worked</th><th>Late</th><th>Break</th><th>Status</th></tr></thead><tbody>
      ${u.rows.map(r => `<tr class="${r.no_show ? 'tc-unscheduled' : ''}">
        <td>${esc(fmtDay(r.date))}</td>
        <td>${shiftLbl(r)}</td>
        <td class="num">${r.scheduled_min ? fmtDur(r.scheduled_min) : '—'}</td>
        <td>${inCell(r)}</td>
        <td>${outCell(r)}</td>
        <td class="num">${r.worked_min ? fmtDur(r.worked_min) : (r.no_show ? '<strong>0</strong>' : '—')}</td>
        <td>${lateCell(r)}</td>
        <td>${breakCell(r)}</td>
        <td>${flagBadges(r)}</td></tr>`).join('')}
    </tbody></table></div></div>`;
  $('view').innerHTML = `${reportFilters(true, staffFilterField(d.staff_options))}
    <div class="filters" style="align-items:flex-end">
      <button class="btn" id="sdRun">▶ Run report</button>
      <button class="btn ghost" id="sdCsv" ${d.staff.length ? '' : 'disabled'}>⬇ CSV</button>
      <button class="btn ghost" id="sdXls" ${d.staff.length ? '' : 'disabled'}>⬇ Excel</button>
      <span class="sub" style="color:var(--muted);align-self:center">${esc(locName)} · ${esc(d.start)} → ${esc(d.end)}</span>
    </div>
    <p class="sub" style="margin:.1rem 0 .7rem;color:var(--muted)">Per-shift detail grouped by staff — scheduled vs worked hours, <strong>late</strong>, <strong>long break</strong>, forgot clock-in / clock-out, and <strong>no-shows</strong> (scheduled but never clocked in). Unscheduled punches show too.</p>
    <div class="kpis">
      <div class="card"><div class="label">Scheduled hours</div><div class="value">${fmtDur(T.scheduled_min)}</div></div>
      <div class="card"><div class="label">Worked hours</div><div class="value">${fmtDur(T.worked_min)}</div></div>
      <div class="card"><div class="label">No-show</div><div class="value ${T.no_show ? 'bad' : ''}">${T.no_show}</div></div>
      <div class="card"><div class="label">Late</div><div class="value ${T.late ? 'warn' : ''}">${T.late}</div></div>
      <div class="card"><div class="label">Long break</div><div class="value ${T.long_break ? 'warn' : ''}">${T.long_break}</div></div>
      <div class="card"><div class="label">Missed break</div><div class="value ${T.missed_break ? 'warn' : ''}">${T.missed_break}</div></div>
      <div class="card"><div class="label">Forgot clock-out</div><div class="value ${T.forgot_out ? 'warn' : ''}">${T.forgot_out}</div></div>
      <div class="card"><div class="label">Forgot clock-in</div><div class="value ${T.forgot_in ? 'warn' : ''}">${T.forgot_in}</div></div>
      <div class="card"><div class="label">Staff</div><div class="value">${T.staff}</div></div>
    </div>
    ${d.staff.length ? d.staff.map(staffCard).join('') : '<div class="empty">No scheduled shifts or punches in this range.</div>'}`;
  wireReportFilters(true);
  wireStaffFilter(renderRepShiftDetail);
  $('sdRun').onclick = renderRepShiftDetail;
  $('sdCsv').onclick = () => exportShiftDetail(d, locName, 'csv');
  $('sdXls').onclick = () => exportShiftDetail(d, locName, 'xls');
}

// CSV / Excel export of the shift-detail report (one row per shift).
function exportShiftDetail(d, locName, kind) {
  const cols = ['Staff', 'Employee code', 'Role', 'Location', 'Date', 'Shift start', 'Shift end', 'Scheduled hrs', 'Clock in', 'Clock out', 'Worked hrs', 'Late min', 'Break times', 'Break min', 'Long-break min', 'Missed breaks', 'Forgot in', 'Forgot out', 'No-show', 'Unscheduled', 'Status'];
  const h = (m) => m ? Math.round(m / 60 * 100) / 100 : 0;
  const rows = [];
  for (const u of d.staff) for (const r of u.rows) rows.push([u.name, u.employee_code || '', roleLabel(u.role), shortLoc(r.loc) || '', r.date, r.block_start || '', r.block_end || '', h(r.scheduled_min), r.clock_in || '', r.clock_out || '', h(r.worked_min), r.late_min || 0, (r.break_times || []).map(b => b.time).join('; '), r.break_min || 0, r.long_break_min || 0, r.missed_break || 0, r.forgot_in ? 'Y' : '', r.forgot_out ? 'Y' : '', r.no_show ? 'Y' : '', r.unscheduled ? 'Y' : '', r.status]);
  const base = `shift-detail_${(locName || 'all').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}_${d.start}_to_${d.end}`;
  const fname = kind === 'xls' ? `${base}.xls` : `${base}.csv`;
  const title = `Phở Hà Nội — Shift detail · ${locName} · ${d.start} to ${d.end}`;
  const T = d.totals;
  const summary = `Scheduled ${h(T.scheduled_min)}h, Worked ${h(T.worked_min)}h · ${T.no_show} no-show, ${T.late} late, ${T.long_break} long break, ${T.missed_break} missed break, ${T.forgot_out} forgot clock-out, ${T.forgot_in} forgot clock-in · ${T.staff} staff.`;
  if (kind === 'csv') {
    const q = (v) => { const s = String(v == null ? '' : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const block = [[title], [summary], [], cols, ...rows];
    downloadBlob('﻿' + block.map(r => r.map(q).join(',')).join('\r\n'), fname, 'text/csv;charset=utf-8');
  } else {
    const headRow = (arr) => '<tr>' + arr.map(c => `<th style="background:#930B19;color:#fff;text-align:left">${escHtml(c)}</th>`).join('') + '</tr>';
    const bodyRow = (arr) => '<tr>' + arr.map(c => `<td>${escHtml(c)}</td>`).join('') + '</tr>';
    const tbl = `<table border="1"><thead>${headRow(cols)}</thead><tbody>${rows.map(bodyRow).join('')}</tbody></table>`;
    const html = `<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="utf-8"></head><body><h3>${escHtml(title)}</h3><p>${escHtml(summary)}</p>${tbl}</body></html>`;
    downloadBlob(html, fname, 'application/vnd.ms-excel');
  }
  toast(`Exported ${rows.length} shift row(s) · ${kind.toUpperCase()}`);
}

// CSV / Excel export of the full acknowledgment roster (all staff, every status).
function exportHoursAck(d, locName, kind) {
  const cols = ['Staff', 'Employee code', 'Role', 'Location', 'Status', 'Signed on', 'Language', 'Signed version'];
  const statusText = { signed: 'Signed', outdated: 'Old version', unsigned: 'Not signed' };
  const rows = d.staff.map(s => [s.name, s.employee_code || '', roleLabel(s.role), shortLoc(s.location) || '', statusText[s.status] || s.status,
    s.signed_at ? new Date(s.signed_at).toLocaleString() : '', s.lang ? (ACK_LANG_LABEL[s.lang] || s.lang) : '', s.signed_version || '']);
  const base = `worked-hours-acknowledgment_${(locName || 'all').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}_v${d.version}`;
  const fname = kind === 'xls' ? `${base}.xls` : `${base}.csv`;
  const title = `Phở Hà Nội — Worked-Hours Acknowledgment · ${locName} · policy v${d.version}`;
  const summary = `${d.signed} of ${d.total} signed (${d.total ? Math.round(d.signed / d.total * 100) : 0}%); ${d.unsigned} not signed${d.outdated ? `, ${d.outdated} on an old version` : ''}.`;
  if (kind === 'csv') {
    const q = (v) => { const s = String(v == null ? '' : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const block = [[title], [summary], [], cols, ...rows];
    downloadBlob('﻿' + block.map(r => r.map(q).join(',')).join('\r\n'), fname, 'text/csv;charset=utf-8');
  } else {
    const headRow = (arr) => '<tr>' + arr.map(c => `<th style="background:#930B19;color:#fff;text-align:left">${escHtml(c)}</th>`).join('') + '</tr>';
    const bodyRow = (arr) => '<tr>' + arr.map(c => `<td>${escHtml(c)}</td>`).join('') + '</tr>';
    const tbl = `<table border="1"><thead>${headRow(cols)}</thead><tbody>${rows.map(bodyRow).join('')}</tbody></table>`;
    const html = `<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="utf-8"></head><body><h3>${escHtml(title)}</h3><p>${escHtml(summary)}</p>${tbl}</body></html>`;
    downloadBlob(html, fname, 'application/vnd.ms-excel');
  }
  toast(`Exported ${d.staff.length} staff · ${kind.toUpperCase()}`);
}

// Waitlist history — every guest who was ever on the Front Desk waitlist, with phone
// (for later promotions) and how many notifications they were sent. Reads the Waitlist
// app via the management proxy; scoped per role.
const WL_STATUS = { waiting: ['Waiting', 'gold'], seated: ['Seated', 'ok'], left: ['Left / no-show', 'gray'] };
async function renderRepWaitlist() {
  const qs = new URLSearchParams();
  if (reportFilter.loc) qs.set('location_id', reportFilter.loc);
  if (reportFilter.start) qs.set('from', reportFilter.start);
  if (reportFilter.end) qs.set('to', reportFilter.end);
  let d; try { d = await api('/waitlistfeed/history' + (qs.toString() ? '?' + qs.toString() : '')); }
  catch (e) { $('view').innerHTML = `${reportFilters(true)}<div class="empty">${esc(e.message)}</div>`; wireReportFilters(true); return; }
  const g = d.guests || [];
  const seated = g.filter(x => x.status === 'seated').length, left = g.filter(x => x.status === 'left').length;
  const joined = (iso) => { if (!iso) return '—'; const t = Date.parse(String(iso).replace(' ', 'T') + 'Z'); return Number.isFinite(t) ? new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(t)) : iso; };
  S._wlHistory = g;   // for CSV export
  $('view').innerHTML = `${reportFilters(true)}
    <p class="sub" style="margin:0 0 .8rem;color:var(--muted)">Every party that was ever on the Front Desk waitlist, with their phone number and how many texts they were sent (join confirmation + “table ready”). Contactable guests (phone + SMS opt-in) can be used for promotions later.</p>
    <div class="kpis">
      <div class="card"><div class="label">Guests</div><div class="value">${d.total}</div></div>
      <div class="card"><div class="label">Contactable (opted-in)</div><div class="value ok">${d.contactable}</div></div>
      <div class="card"><div class="label">Seated</div><div class="value">${seated}</div></div>
      <div class="card"><div class="label">Left / no-show</div><div class="value">${left}</div></div>
    </div>
    <div class="row-between" style="margin-bottom:.5rem"><h3 style="margin:0">Waitlist history</h3><button class="btn sm ghost" id="wlExport" title="Download as CSV (opens in Excel)">⬇ Export CSV</button></div>
    <div class="table-wrap" style="max-height:520px;overflow:auto"><table><thead><tr><th>Guest</th><th>Phone</th><th class="num">Party</th><th>Status</th><th>Joined</th><th>Location</th><th class="num">Texts</th></tr></thead><tbody>
      ${g.length ? g.map(x => { const [lbl, chip] = WL_STATUS[x.status] || [x.status, 'gray']; return `<tr>
        <td><strong>${esc(x.guest_name || 'Guest')}</strong></td>
        <td>${x.phone ? esc(fmtPhone(x.phone)) : '<span style="color:var(--muted)">—</span>'}${x.phone ? (x.sms_consent ? ' <span class="badge green" title="Opted in to SMS">✓</span>' : ' <span class="badge gray" title="No SMS consent">no SMS</span>') : ''}</td>
        <td class="num">${x.party_size}</td>
        <td><span class="badge ${chip}">${lbl}</span></td>
        <td>${joined(x.created_at)}</td>
        <td>${esc(shortLoc(x.location_name || ''))}</td>
        <td class="num">${x.notify_count || 0}</td>
      </tr>`; }).join('') : '<tr><td colspan="7" class="empty">No waitlist guests in range.</td></tr>'}
    </tbody></table></div>`;
  wireReportFilters(true);
  if ($('wlExport')) $('wlExport').onclick = () => {
    const rows = [['Guest', 'Phone', 'SMS opt-in', 'Party', 'Status', 'Joined', 'Location', 'Texts sent']];
    for (const x of (S._wlHistory || [])) rows.push([x.guest_name || '', x.phone || '', x.sms_consent ? 'yes' : 'no', x.party_size, (WL_STATUS[x.status] || [x.status])[0], (x.created_at || '').replace('T', ' ').slice(0, 16), shortLoc(x.location_name || ''), x.notify_count || 0]);
    downloadCsv(`phn-waitlist-history-${reportFilter.start || 'all'}_${reportFilter.end || 'all'}.csv`, rows);
  };
}

// ── Emoji picker: a 😊 button by every message / chat composer, so staff can drop
// common emoji in before sending. Categories cover what people actually use, plus
// restaurant-relevant food. Reusable: call mountEmoji(textareaId) after a compose renders.
const EMOJI = {
  'Smileys': ['😀','😃','😄','😁','😆','😅','😂','🤣','🥲','☺️','😊','🙂','🙃','😉','😌','😍','🥰','😘','😗','😙','😚','😋','😛','😝','😜','🤪','🤨','🧐','🤓','😎','🥳','🤩','😏','😒','😞','😔','😟','😕','🙁','☹️','😣','😖','😫','😩','🥺','😢','😭','😤','😠','😡','🤬','🤯','😳','🥵','🥶','😱','😨','😰','😥','😓','🤗','🤔','🤭','🤫','🤥','😶','😐','😑','😬','🙄','😯','😦','😧','😮','😲','🥱','😴','🤤','😪','😵','🤐','🥴','🤢','🤮','🤧','😷','🤒','🤕','🤑','🤠','😇','🥸','🤡','🤖','👻','💀','☠️','👽','💩'],
  'Gestures': ['👍','👎','👌','🤌','🤏','✌️','🤞','🫰','🤟','🤘','🤙','👈','👉','👆','👇','☝️','✋','🤚','🖐️','🖖','👋','🤝','🙏','🫶','👏','🙌','👐','🤲','💪','🦾','✊','👊','🤛','🤜','🤳','💅','🖕'],
  'Hearts': ['❤️','🧡','💛','💚','💙','💜','🖤','🤍','🤎','💔','❣️','💕','💞','💓','💗','💖','💘','💝','💟','♥️','💯','💢','💥','💫','💦','💨','🔥','✨','⭐','🌟'],
  'People': ['👶','🧒','👦','👧','🧑','👨','👩','🧔','🧓','👴','👵','🙋','🙅','🙆','🤦','🤷','💁','🙇','🤦‍♀️','🤷‍♂️','👮','👷','💂','🕵️','🧑‍🍳','👨‍🍳','👩‍🍳','🧑‍💼','👨‍💼','👩‍💼','🦸','🧑‍🌾','🎅','🤶','👼'],
  'Food': ['🍜','🍲','🍚','🍛','🍣','🍤','🍱','🥟','🥢','🍢','🍡','🍥','🍙','🍘','🥡','🍳','🥗','🥘','🍝','🍕','🍔','🌭','🥪','🌮','🌯','🥙','🧆','🍟','🍗','🍖','🥩','🥓','🧅','🧄','🥕','🌶️','🥬','🥦','🍅','🍄','🍚','🍞','🥖','🧀','🥚','🍰','🧁','🍦','🍨','🍧','🍩','🍪','🎂','🍫','🍬','🍭','☕','🍵','🧋','🥤','🧃','🍺','🍻','🥂','🍷','🍶','🥃','🍹','🧊'],
  'Symbols': ['🎉','🎊','🎈','🎁','🏆','🥇','🥈','🥉','🎯','✅','☑️','✔️','❌','⭕','❗','❓','⚠️','🚫','💬','💭','🗨️','🔔','🔕','📣','📢','📌','📍','⏰','⏱️','⌛','📅','🗓️','💰','💵','💴','💶','💷','💳','🧾','📈','📉','📊','🔑','🔒','🔓','♻️','🆗','🆕','🔥','💡','⚡','🌈','☀️','⛅','☁️','🌧️','❄️','🌸','🌼','🌺','🌻','🌹','💐','🐶','🐱','🐭','🐰','🦊','🐻','🐼'],
};
let _emojiPanel = null;
function closeEmoji() { if (_emojiPanel) { _emojiPanel.remove(); _emojiPanel = null; document.removeEventListener('mousedown', _emojiOutside, true); } }
function _emojiOutside(e) { if (_emojiPanel && !_emojiPanel.contains(e.target) && !(e.target.classList && e.target.classList.contains('emoji-btn'))) closeEmoji(); }
function insertAtCursor(ta, text) {
  const s = ta.selectionStart != null ? ta.selectionStart : ta.value.length;
  const e = ta.selectionEnd != null ? ta.selectionEnd : ta.value.length;
  ta.value = ta.value.slice(0, s) + text + ta.value.slice(e);
  const pos = s + text.length; ta.selectionStart = ta.selectionEnd = pos; ta.focus();
  try { ta.dispatchEvent(new Event('input', { bubbles: true })); } catch { /* counters etc. */ }
}
function openEmojiPanel(btn, ta) {
  closeEmoji();
  const p = document.createElement('div'); p.className = 'emoji-panel';
  p.innerHTML = Object.keys(EMOJI).map(grp => `<div class="emoji-grp">${grp}</div><div class="emoji-row">${EMOJI[grp].map(e => `<button type="button" class="emoji-item" data-e="${e}">${e}</button>`).join('')}</div>`).join('');
  document.body.appendChild(p);
  const r = btn.getBoundingClientRect();
  p.style.left = Math.max(8, Math.min(r.left, window.innerWidth - p.offsetWidth - 8)) + 'px';
  const above = r.top - p.offsetHeight - 6;
  p.style.top = (above > 8 ? above : Math.min(r.bottom + 6, window.innerHeight - p.offsetHeight - 8)) + 'px';
  p.querySelectorAll('.emoji-item').forEach(b => b.onmousedown = (ev) => { ev.preventDefault(); insertAtCursor(ta, b.dataset.e); });
  _emojiPanel = p;
  setTimeout(() => document.addEventListener('mousedown', _emojiOutside, true), 0);
}
function mountEmoji(taId) {
  const ta = document.getElementById(taId); if (!ta || ta._emoji) return; ta._emoji = true;
  const btn = document.createElement('button');
  btn.type = 'button'; btn.className = 'emoji-btn'; btn.title = 'Add emoji'; btn.setAttribute('aria-label', 'Add emoji'); btn.textContent = '😊';
  btn.onmousedown = (e) => { e.preventDefault(); e.stopPropagation(); if (_emojiPanel) closeEmoji(); else openEmojiPanel(btn, ta); };
  ta.insertAdjacentElement('afterend', btn);
}

// ── Message / chat reactions (iMessage-style tapbacks) ──────────────────────
// Each bubble shows its reaction badges (emoji + count; hover shows who) and a 🙂
// button that opens a small menu to add/remove a reaction and see who reacted.
const RXN_SET = ['❤️', 'Haha', '👍', '🙏', '😮', '😢', '👎'];   // 'Haha' renders as the HAHA bubble graphic
const rxnIsText = (e) => /[A-Za-z]/.test(e);
// The "Haha" reaction is drawn as a little blue thought-bubble (iMessage-style tapback),
// re-created as a crisp inline SVG. The stored token stays "Haha".
const HAHA_SVG = '<svg class="rxn-svg" viewBox="0 0 40 38" xmlns="http://www.w3.org/2000/svg" aria-label="Haha"><rect x="1.5" y="1" width="37" height="26" rx="8" fill="#c6e8ff" stroke="#fff" stroke-width="2"/><circle cx="8" cy="30" r="3.2" fill="#c6e8ff" stroke="#fff" stroke-width="1.6"/><circle cx="3" cy="35" r="2" fill="#c6e8ff" stroke="#fff" stroke-width="1.2"/><text x="20" y="13.2" text-anchor="middle" font-family="Arial Black,Arial,sans-serif" font-weight="900" font-size="13" fill="#2f86d6">HA</text><text x="20" y="24.8" text-anchor="middle" font-family="Arial Black,Arial,sans-serif" font-weight="900" font-size="13" fill="#2f86d6">HA</text></svg>';
const rxnGlyph = (e) => e === 'Haha' ? HAHA_SVG : e;
let _rxnMenu = null;
function closeRxnMenu() { if (_rxnMenu) { _rxnMenu.remove(); _rxnMenu = null; document.removeEventListener('mousedown', _rxnOutside, true); } }
function _rxnOutside(e) { if (_rxnMenu && !_rxnMenu.contains(e.target) && !(e.target.dataset && (e.target.dataset.rxnadd || e.target.dataset.rxn))) closeRxnMenu(); }
function rxnBar(kind, m) {
  const badges = (m.reactions || []).map(r => `<button type="button" class="rxn${r.mine ? ' mine' : ''}${rxnIsText(r.emoji) ? ' rxn-text' : ''}" data-rxn="${m.id}" data-k="${kind}" data-e="${r.emoji}" title="${esc(r.users.join(', '))}">${rxnGlyph(r.emoji)} ${r.count}</button>`).join('');
  // Reactions float at the top-left corner of the bubble (iMessage tapback style); the
  // ↩ Reply and 🙂 add buttons stay inline below.
  return `${badges ? `<div class="rxn-badges">${badges}</div>` : ''}<div class="rxn-bar"><button type="button" class="rxn-reply" data-reply="${m.id}" data-k="${kind}" title="Reply to this message">↩ Reply</button><button type="button" class="rxn-add" data-rxnadd="${m.id}" data-k="${kind}" title="Add reaction">🙂﹢</button></div>`;
}
// A quoted preview of the message this one is replying to, shown inside the reply bubble so the
// receiver sees exactly which message (and whose) is being answered — tap it to jump to the original.
function replyQuote(m) {
  const gone = !m.reply_sender && !m.reply_body;
  let snip = (m.reply_body || '').replace(/\s+/g, ' ').trim();
  if (!snip && m.reply_att) snip = '📎 attachment';
  const inner = gone ? '<em>message removed</em>' : `<strong>↩ ${esc(m.reply_sender || 'someone')}</strong> <span class="reply-quote-snip">${esc(snip.slice(0, 110))}</span>`;
  return `<button type="button" class="reply-quote" data-goto="${m.reply_to}" title="Go to the message this replies to">${inner}</button>`;
}
// Jump to and briefly highlight a message in the open conversation (from a quote tap).
function gotoMsg(id) {
  const el = document.getElementById('msg-' + id);
  if (!el) { toast('That message isn’t in view.'); return; }
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.classList.add('msg-flash'); setTimeout(() => el.classList.remove('msg-flash'), 1600);
}
// Start a quote-reply to a specific message: remember it + show the preview bar above the composer.
function startReply(kind, m) {
  if (!m) return;
  let snip = (m.body || '').replace(/\s+/g, ' ').trim().slice(0, 100);
  if (!snip && m.attachment_count) snip = '📎 attachment';
  const conv = kind === 'chat' ? 'chat:' + S.chatGroup : 'msg:' + S.msgThread;
  S.replyTo = { kind, id: m.id, name: m.sender_name || 'message', snippet: snip, conv };
  renderReplyPreview(conv);
  const box = kind === 'chat' ? $('chatBody') : $('thBody');
  if (box) { try { box.focus(); } catch { /* ignore */ } }
}
function cancelReply() { S.replyTo = null; renderReplyPreview(); }
// Render (or clear) the "Replying to X" bar above the composer. Clears a reply started in a
// different conversation so it never leaks between threads/groups.
function renderReplyPreview(curConv) {
  const host = $('replyPreview'); if (!host) return;
  if (S.replyTo && curConv && S.replyTo.conv !== curConv) S.replyTo = null;
  const r = S.replyTo;
  if (!r) { host.innerHTML = ''; host.classList.add('hidden'); return; }
  host.classList.remove('hidden');
  host.innerHTML = `<span class="reply-quote-bar"></span><div class="reply-pv-txt"><strong>↩ Replying to ${esc(r.name)}</strong><span class="reply-pv-snip">${esc(r.snippet)}</span></div><button type="button" class="reply-pv-x" id="replyCancel" title="Cancel reply">✕</button>`;
  $('replyCancel').onclick = cancelReply;
}
function openRxnMenu(anchor, kind, m) {
  closeRxnMenu();
  const p = document.createElement('div'); p.className = 'rxn-menu';
  const pick = RXN_SET.map(e => { const mine = (m.reactions || []).some(r => r.emoji === e && r.mine); return `<button type="button" class="rxn-pick${rxnIsText(e) ? ' rxn-pick-text' : ''}${mine ? ' mine' : ''}" data-pe="${e}">${rxnGlyph(e)}</button>`; }).join('');
  const who = (m.reactions || []).length ? `<div class="rxn-who">${m.reactions.map(r => `<div><span class="rxn-who-e">${rxnGlyph(r.emoji)}</span> ${esc(r.users.join(', '))}</div>`).join('')}</div>` : '';
  p.innerHTML = `<div class="rxn-pickrow">${pick}</div>${who}`;
  document.body.appendChild(p);
  const rect = anchor.getBoundingClientRect();
  p.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - p.offsetWidth - 8)) + 'px';
  const top = rect.top - p.offsetHeight - 6; p.style.top = (top > 8 ? top : rect.bottom + 6) + 'px';
  p.querySelectorAll('[data-pe]').forEach(b => b.onmousedown = (ev) => { ev.preventDefault(); doReact(kind, m.id, b.dataset.pe); });
  _rxnMenu = p; setTimeout(() => document.addEventListener('mousedown', _rxnOutside, true), 0);
}
async function doReact(kind, id, emoji) {
  closeRxnMenu();
  try {
    await api((kind === 'chat' ? '/chat/messages/' : '/messages/') + id + '/react', { method: 'POST', body: JSON.stringify({ emoji }) });
    if (kind === 'chat') renderChatGroup(true); else renderThread();
  } catch (e) { toast(e.message, true); }
}
// Wire a container's reaction badges (toggle) and add-buttons (menu). `byId` maps id → message.
function wireReactions(root, byId) {
  root.querySelectorAll('[data-rxnadd]').forEach(b => b.onclick = () => openRxnMenu(b, b.dataset.k, byId[b.dataset.rxnadd] || { id: b.dataset.rxnadd, reactions: [] }));
  root.querySelectorAll('[data-rxn]').forEach(b => b.onclick = () => doReact(b.dataset.k, b.dataset.rxn, b.dataset.e));
  root.querySelectorAll('[data-reply]').forEach(b => b.onclick = () => startReply(b.dataset.k, byId[b.dataset.reply] || { id: b.dataset.reply }));
  root.querySelectorAll('[data-goto]').forEach(b => b.onclick = () => gotoMsg(b.dataset.goto));
}

// ── Messages module (horizontal tabs) ──────────────────────────────────────
// ── Floor alerts (Management side): compose + track acknowledgements ──────────
const ALERT_PRESETS = [
  'Help table {n} right away', 'Bring food from the kitchen to table {n}', 'Clear & clean table {n}',
  'Table {n} needs a refill / bus', 'Come to the front desk', 'Check on your section',
];
const ALERT_ROLE_LABEL = { server: 'Servers', host: 'Hosts', busser: 'Bussers', support: 'Support', employee: 'Staff', chef: 'Kitchen', driver: 'Drivers' };
const ALERT_SEES_ALL = ['owner', 'advanced_admin', 'ceo', 'president', 'admin', 'hr', 'general_manager', 'regional_manager'];

// One shared AudioContext, unlocked on any user gesture. A context created inside
// an SSE callback (not a gesture) starts *suspended* and stays silent, so we reuse
// one and resume it on every interaction / when the tab returns to the front.
let _audioCtx = null;
function getAudioCtx() {
  if (!_audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext; if (!Ctx) return null;
    try { _audioCtx = new Ctx(); } catch { return null; }
  }
  if (_audioCtx.state === 'suspended') { try { _audioCtx.resume(); } catch { /* retry next gesture */ } }
  return _audioCtx;
}
// iOS fully unlocks web audio only when a sound plays inside a real touch, so on
// the first gesture we also play a 1-sample silent buffer. (The iPhone silent/ring
// switch still mutes web audio — no web app can override it.)
let _audioUnlocked = false;
function unlockAudio() {
  const ac = getAudioCtx(); if (!ac) return;
  if (ac.state === 'suspended') { try { ac.resume(); } catch { /* retry next gesture */ } }
  if (_audioUnlocked) return;
  try {
    const b = ac.createBuffer(1, 1, 22050);
    const s = ac.createBufferSource(); s.buffer = b; s.connect(ac.destination); s.start(0);
    _audioUnlocked = true;
  } catch { /* retry on the next gesture */ }
}
['pointerdown', 'touchend', 'keydown'].forEach(ev => window.addEventListener(ev, unlockAudio, { passive: true }));
document.addEventListener('visibilitychange', () => { if (!document.hidden) getAudioCtx(); });

function alertCue() {
  try { if (navigator.vibrate) navigator.vibrate([120, 60, 120]); } catch { /* unsupported */ }
  try {
    const ac = getAudioCtx(); if (!ac) return;
    const beep = () => {
      try {
        const o = ac.createOscillator(); const g = ac.createGain();
        o.type = 'sine'; o.frequency.value = 880; o.connect(g); g.connect(ac.destination);
        const t = ac.currentTime;
        g.gain.setValueAtTime(0.001, t); g.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
        g.gain.exponentialRampToValueAtTime(0.001, t + 0.5);
        o.start(t); o.stop(t + 0.5);
      } catch { /* context died — ignore */ }
    };
    if (ac.state === 'suspended') { ac.resume().then(beep).catch(() => {}); } else { beep(); }
  } catch { /* audio blocked until a gesture — the visual pop-up still shows */ }
}
const _shownAlerts = new Set();
function showAlertPopup(a) {
  if (!a || _shownAlerts.has(a.id)) return;
  _shownAlerts.add(a.id); alertCue();
  const host = document.createElement('div'); host.className = 'alert-pop';
  host.innerHTML = `<div class="alert-pop-card ${a.priority === 'urgent' ? 'urgent' : ''}">
    <div class="alert-pop-top">🔔 ${a.priority === 'urgent' ? 'URGENT ALERT' : 'Alert'}</div>
    <div class="alert-pop-body">${esc(a.body)}</div>
    <div class="alert-pop-from">from ${esc(a.sender_name || 'Management')}</div>
    <div class="alert-pop-note" data-note></div>
    <div class="alert-pop-actions" data-actions></div>
  </div>`;
  document.body.appendChild(host);
  const close = () => host.remove();
  const note = host.querySelector('[data-note]'), actions = host.querySelector('[data-actions]');
  const renderDone = () => {
    note.textContent = 'You’re on it — tap Done when the task is finished.';
    actions.innerHTML = `<button class="btn ghost" data-later>Later</button><button class="btn" data-done>✓ Mark done</button>`;
    actions.querySelector('[data-later]').onclick = close;
    actions.querySelector('[data-done]').onclick = async () => {
      try { await api(`/alerts/${a.id}/complete`, { method: 'POST', body: '{}' }); toast('Marked done'); _shownAlerts.delete(a.id); } catch (e) { toast(e.message, true); }
      close();
    };
  };
  const renderAck = () => {
    note.textContent = '';
    actions.innerHTML = `<button class="btn ghost" data-dismiss>Dismiss</button><button class="btn" data-ack>✓ On it</button>`;
    actions.querySelector('[data-dismiss]').onclick = close;
    actions.querySelector('[data-ack]').onclick = async () => {
      try { await api(`/alerts/${a.id}/ack`, { method: 'POST', body: '{}' }); toast('Acknowledged — tap Done when finished.'); a.mine_ack = true; renderDone(); } catch (e) { toast(e.message, true); close(); }
    };
  };
  if (a.mine_ack) renderDone(); else renderAck();
}

async function renderFloorAlerts() {
  const v = $('view');
  if (!myCap('manage')) { v.innerHTML = '<div class="empty">Floor alerts are sent by managers and owners. Any alert sent to you will pop up on screen.</div>'; return; }
  const seesAll = ALERT_SEES_ALL.includes(S.user.role);
  const stores = (S.locations || []).filter(l => l.type !== 'central_kitchen');
  let locId = seesAll ? (S.loc || (stores[0] && stores[0].id)) : S.user.location_id;
  let data = { staff: [], roles: [] }, sent = { alerts: [] };
  try { [data, sent] = await Promise.all([api('/alerts/staff?location_id=' + encodeURIComponent(locId || '')), api('/alerts/sent')]); }
  catch (e) { /* staff may fail if no location yet */ }
  const alertRoleName = (r) => ALERT_ROLE_LABEL[r] || roleLabel(r);
  const roleOpts = (data.roles || []).slice().sort((a, b) => alertRoleName(a).localeCompare(alertRoleName(b))).map(r => `<option value="${r}">${esc(alertRoleName(r))}</option>`).join('');
  const staffOpts = (data.staff || []).map(s => `<option value="${s.id}">${esc(s.name)} · ${esc(roleLabel(s.role))}</option>`).join('');
  const chips = ALERT_PRESETS.map(p => `<button type="button" class="al-chip" data-preset="${esc(p)}">${esc(p.replace('{n}', '#'))}</button>`).join('');
  const targetDesc = (a) => a.target_type === 'user' ? esc(a.target_user_name || 'a person') : a.target_type === 'role' ? (ALERT_ROLE_LABEL[a.target_role] || a.target_role) : 'Everyone on floor';
  v.innerHTML = `
    <h2 class="page">🔔 Floor alerts <span style="font-weight:400;color:var(--muted);font-size:.9rem">— urgent on-screen pings to working staff</span></h2>
    <div class="section" style="max-width:640px">
      <div class="err" id="alErr"></div>
      ${seesAll ? `<div class="al-field"><label>Store</label><select id="alLoc">${stores.map(l => `<option value="${l.id}" ${String(l.id) === String(locId) ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></div>` : ''}
      <div class="al-field"><label>Who</label>
        <div class="seg" id="alTarget">
          <button type="button" class="seg-btn active" data-t="all">Everyone on floor</button>
          <button type="button" class="seg-btn" data-t="role" ${data.roles && data.roles.length ? '' : 'disabled'}>A role</button>
          <button type="button" class="seg-btn" data-t="user" ${data.staff && data.staff.length ? '' : 'disabled'}>A person</button>
        </div>
        <select id="alRole" class="hidden" style="margin-top:.4rem">${roleOpts || '<option>—</option>'}</select>
        <select id="alUser" class="hidden" style="margin-top:.4rem">${staffOpts || '<option>—</option>'}</select>
      </div>
      <div class="al-field"><label>Quick messages</label><div class="al-chips">${chips}</div>
        <div style="display:flex;gap:.5rem;align-items:center;margin-top:.4rem"><span style="font-size:.85rem;color:var(--muted)">Table #</span><input id="alTable" inputmode="numeric" style="width:80px" placeholder="e.g. 5"></div>
      </div>
      <div class="al-field"><label>Message</label><textarea id="alBody" rows="2" placeholder="Type or pick a quick message above"></textarea></div>
      <div class="al-field"><label>Priority</label>
        <div class="seg" id="alPrio"><button type="button" class="seg-btn active" data-p="urgent">🔴 Urgent</button><button type="button" class="seg-btn" data-p="normal">Normal</button></div>
      </div>
      <button class="btn" id="alSend">🔔 Send alert</button>
    </div>
    <div class="section">
      <h3>Recent sent alerts <span style="font-weight:400;color:var(--muted);font-size:.85rem">last 24h · live acknowledgements</span></h3>
      ${sent.alerts.length ? `<div class="table-wrap"><table><thead><tr><th>When</th><th>To</th><th>Message</th><th class="num">Acked</th><th class="num">Done</th><th></th></tr></thead><tbody>
        ${sent.alerts.map(a => `<tr><td class="mono">${esc((a.created_at || '').slice(0, 16).replace('T', ' '))}</td><td>${targetDesc(a)}</td><td>${esc(a.body)} ${a.priority === 'urgent' ? '<span class="badge out">urgent</span>' : ''}</td><td class="num"><strong>${a.ack_count}</strong></td><td class="num"><strong>${a.done_count || 0}</strong></td>
          <td><div class="actions-cell"><button class="btn sm ghost" data-acks="${a.id}">Who</button>${a.active ? `<button class="btn sm ghost" data-close="${a.id}">Close</button>` : '<span class="badge gray">closed</span>'}</div></td></tr>`).join('')}
      </tbody></table></div>` : '<div class="empty">No alerts sent recently.</div>'}
    </div>`;

  const setTable = () => { const n = ($('alTable').value || '').trim(); v.querySelectorAll('.al-chip').forEach(c => c.textContent = c.dataset.preset.replace('{n}', n || '#')); };
  $('alTable').oninput = setTable;
  v.querySelectorAll('#alTarget .seg-btn').forEach(b => b.onclick = () => { if (b.disabled) return; v.querySelectorAll('#alTarget .seg-btn').forEach(x => x.classList.toggle('active', x === b)); $('alRole').classList.toggle('hidden', b.dataset.t !== 'role'); $('alUser').classList.toggle('hidden', b.dataset.t !== 'user'); });
  v.querySelectorAll('#alPrio .seg-btn').forEach(b => b.onclick = () => v.querySelectorAll('#alPrio .seg-btn').forEach(x => x.classList.toggle('active', x === b)));
  v.querySelectorAll('.al-chip').forEach(c => c.onclick = () => { const n = ($('alTable').value || '').trim(); $('alBody').value = c.dataset.preset.replace('{n}', n || ''); });
  const alLoc = $('alLoc'); if (alLoc) alLoc.onchange = () => { S.loc = alLoc.value; renderMessages(); };
  $('alSend').onclick = async () => {
    $('alErr').textContent = '';
    try {
      const target = v.querySelector('#alTarget .seg-btn.active').dataset.t;
      const priority = v.querySelector('#alPrio .seg-btn.active').dataset.p;
      const text = $('alBody').value.trim();
      if (!text) throw new Error('Type or pick a message.');
      const payload = { target_type: target, body: text, priority, location_id: locId };
      if (target === 'role') payload.target_role = $('alRole').value;
      if (target === 'user') payload.target_user_id = $('alUser').value;
      await api('/alerts', { method: 'POST', body: JSON.stringify(payload) });
      toast('Alert sent 🔔'); renderMessages();
    } catch (e) { $('alErr').textContent = e.message; }
  };
  v.querySelectorAll('[data-close]').forEach(b => b.onclick = async () => { try { await api(`/alerts/${b.dataset.close}/close`, { method: 'POST', body: '{}' }); toast('Alert closed'); renderMessages(); } catch (e) { toast(e.message, true); } });
  v.querySelectorAll('[data-acks]').forEach(b => b.onclick = async () => {
    try { const d = await api(`/alerts/${b.dataset.acks}/acks`); toast(d.acks.length ? d.acks.map(a => a.completed_at ? `✓✓ ${a.name} (done)` : `✓ ${a.name} (on it)`).join(', ') : 'No one has acknowledged yet'); }
    catch (e) { toast(e.message, true); }
  });
}

// ── SMS blast (Management side): text a person, a role, or everyone ──────────
const SMS_PRESETS = [
  'Reminder: please clock in for your shift.', 'Team meeting today before service — please arrive 15 min early.',
  'Covering needed tonight — reply if you can pick up a shift.', 'Please complete your assigned tasks before end of shift.',
  'Great work today, team — thank you!',
];
// Client mirror of the server's gsm7() + SMS segment math, so the compose box can show the real
// cost. Texts are sent as GSM-7 (160 chars/segment, concatenated at 153); special characters are
// simplified server-side, so we estimate on the transliterated text.
function smsGsm7(s) {
  return String(s == null ? '' : s)
    .replace(/\s*[—–]\s*/g, ' ')
    .replace(/[‘’‚‛]/g, "'").replace(/[“”„]/g, '"')
    .replace(/…/g, '...').replace(/[•·]/g, '-')
    .replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^\x20-\x7e\r\n]/g, '').replace(/ {2,}/g, ' ');
}
function smsSegInfo(typed) {
  let g = smsGsm7(typed);
  if (g && !/reply stop/i.test(g)) g += ' Reply STOP to opt out.'; // server auto-appends the opt-out
  const len = g.length;
  const seg = len === 0 ? 0 : len <= 160 ? 1 : Math.ceil(len / 153);
  const simplified = [...String(typed == null ? '' : typed)].some(c => c.charCodeAt(0) > 127); // any non-ASCII → converted
  return { len, seg, simplified };
}
async function renderSmsBlast() {
  const v = $('view');
  if (!myCap('manage')) { v.innerHTML = '<div class="empty">Text messages are sent by managers and owners.</div>'; return; }
  const seesAll = ALERT_SEES_ALL.includes(S.user.role);
  let status = { enabled: false, provider: 'none' }, pool = { staff: [], locations: [] }, recent = { messages: [] };
  // One cross-location pool (owner/HR/admin/GM get everyone; a store manager gets
  // their own store — the /sms/staff endpoint scopes by the caller's role).
  try { [status, pool, recent] = await Promise.all([api('/sms/status'), api('/sms/staff?location_id='), api('/sms/recent')]); }
  catch (e) { /* staff may fail if no location yet */ }
  const recips = pool.staff || [];
  const textable = recips.filter(s => s.has_phone);
  const textableIds = new Set(textable.map(s => s.id));
  const poolLocs = pool.locations || [];

  // "To" quick groups, mirroring the message composer. Each is [label, [ids]].
  const groups = [];
  groups.push([seesAll ? 'Everyone' : 'Everyone at my store', recips.map(u => u.id)]);
  const leaders = recips.filter(u => MSG_LEADERSHIP.includes(u.role) || MSG_MANAGERS.includes(u.role));
  groups.push(['Owner / Admin / Managers', leaders.map(u => u.id)]);
  // Only keep groups that actually contain someone textable.
  const shownGroups = groups.map(g => [g[0], g[1], g[1].filter(id => textableIds.has(id)).length]).filter(g => g[2] > 0);
  // Roles present among textable staff (for the "A role…" filter).
  const roleCounts = {}; textable.forEach(s => { roleCounts[s.role] = (roleCounts[s.role] || 0) + 1; });
  const roleRows = Object.keys(roleCounts).sort((a, b) => roleLabel(a).localeCompare(roleLabel(b)));

  const chips = SMS_PRESETS.map(p => `<button type="button" class="al-chip" data-preset="${esc(p)}">${esc(p)}</button>`).join('');
  v.innerHTML = `
    <h2 class="page">📱 Text message <span style="font-weight:400;color:var(--muted);font-size:.9rem">— SMS to staff phones</span></h2>
    ${status.enabled
      ? `<div class="callout" style="background:var(--ok-soft,#def0e2);border-left:3px solid var(--ok,#15803d)">Live SMS is on via <b>${esc(status.provider)}</b>. Texts go to real phones.</div>`
      : `<div class="callout" style="background:var(--gold-soft,#fbe9c7);border-left:3px solid var(--gold-strong,#b45309)"><b>Log-only mode.</b> No SMS provider is configured yet, so messages are recorded for audit but <b>not actually sent</b>. Set an SMS provider to go live.</div>`}
    <div class="section" style="max-width:640px">
      <div class="err" id="smErr"></div>
      <div class="al-field"><label>To <span style="font-weight:400;color:var(--muted)">· ${textable.length} of ${recips.length} have a phone</span></label>
        <select id="smAud" class="fld">
          ${shownGroups.map((g, i) => `<option value="g:${i}">${esc(g[0])} (${g[2]})</option>`).join('')}
          ${roleRows.length ? '<option value="role">A role…</option>' : ''}
          <option value="direct">A specific person…</option>
          <option value="all">All staff${seesAll ? '' : ' (my store)'}</option>
          ${seesAll && poolLocs.length ? '<option value="location">A whole location…</option>' : ''}
        </select>
        <div id="smRolePick" class="hidden" style="margin-top:.5rem"><select id="smRoleSel" class="fld">${roleRows.map(r => `<option value="${esc(r)}">${esc(roleLabel(r))} (${roleCounts[r]})</option>`).join('')}</select></div>
        <div id="smDirect" class="hidden" style="margin-top:.5rem">
          <div id="smRecipChips" class="recip-chips"></div>
          <input id="smRecipSearch" class="fld" placeholder="🔍 Type a name to add…" autocomplete="off" />
          <div id="smRecipList" class="recip-list hidden"></div>
        </div>
        <div id="smLocPick" class="hidden" style="margin-top:.5rem"><select id="smLocSel" class="fld">${poolLocs.map(l => `<option value="${l.id}">${esc(shortLoc(l.name))}</option>`).join('')}</select></div>
      </div>
      <div class="al-field"><label>Quick messages</label><div class="al-chips">${chips}</div></div>
      <div class="al-field"><label>Message</label><textarea id="smBody" rows="3" maxlength="600" placeholder="Type your text message"></textarea>
        <div id="smMeta" style="font-size:.8rem;color:var(--muted);margin-top:.2rem">0/600 characters</div></div>
      <button class="btn" id="smSend">📱 Send text</button>
    </div>
    <div class="section">
      <h3>Recent texts <span style="font-weight:400;color:var(--muted);font-size:.85rem">for audit</span></h3>
      ${recent.messages.length ? `<div class="table-wrap"><table><thead><tr><th>When</th><th>By</th><th>To</th><th>Message</th><th class="num">Recipients</th><th class="num">Sent</th></tr></thead><tbody>
        ${recent.messages.map(m => `<tr><td class="mono">${esc((m.created_at || '').slice(0, 16).replace('T', ' '))}</td><td>${esc(m.sender_name || '—')}</td>
          <td>${m.target_type === 'user' ? 'A person' : m.target_type === 'people' ? `${m.recipient_count} people` : m.target_type === 'role' ? esc(roleLabel(m.target_role)) : 'Everyone'}</td>
          <td>${esc(m.body)}</td><td class="num">${m.recipient_count}</td><td class="num">${m.sent_count}${m.provider === 'none' ? ' <span class="badge gray">log</span>' : ''}</td></tr>`).join('')}
      </tbody></table></div>` : '<div class="empty">No texts sent yet.</div>'}
    </div>`;
  const cnt = () => {
    const typed = $('smBody').value || '';
    const info = smsSegInfo(typed);
    const segTxt = info.seg === 0 ? '' : ` · ~${info.seg} SMS segment${info.seg === 1 ? '' : 's'} <span style="color:var(--muted);font-size:.72rem">(incl. opt-out)</span>`;
    const note = info.simplified ? ' · <span style="color:var(--gold-strong,#b45309)">emoji/accents will be simplified to save cost</span>' : '';
    $('smMeta').innerHTML = `${typed.length}/600 characters${segTxt}${note}`;
  };
  $('smBody').oninput = cnt;
  v.querySelectorAll('.al-chip').forEach(c => c.onclick = () => { $('smBody').value = c.dataset.preset; cnt(); });

  const smAud = $('smAud');
  smAud.onchange = () => { const val = smAud.value; $('smDirect').classList.toggle('hidden', val !== 'direct'); $('smLocPick').classList.toggle('hidden', val !== 'location'); $('smRolePick').classList.toggle('hidden', val !== 'role'); if (val === 'direct') $('smRecipSearch').focus(); };

  // "A specific person…" — the same type-ahead recipient search + chips as the
  // message composer; add one or many. Only staff with a phone are searchable.
  const picked = new Map();
  const wPrefix = (name, q) => { name = (name || '').toLowerCase(); return name.startsWith(q) || name.split(/\s+/).some(w => w.startsWith(q)); };
  const drawChips = () => {
    $('smRecipChips').innerHTML = picked.size
      ? `${[...picked.values()].map(u => `<span class="recip-chip">${esc(u.name)}<button type="button" data-rm="${u.id}" aria-label="Remove">✕</button></span>`).join('')} <button type="button" class="recip-clear" data-clearall>Clear all (${picked.size})</button>`
      : `<span class="recip-empty">No one selected yet — type a name to add. ${textable.length} of ${recips.length} staff have a phone.</span>`;
    $('smRecipChips').querySelectorAll('[data-rm]').forEach(b => b.onclick = () => { picked.delete(parseInt(b.dataset.rm, 10)); drawChips(); });
    const clr = $('smRecipChips').querySelector('[data-clearall]'); if (clr) clr.onclick = () => { picked.clear(); drawChips(); };
  };
  const drawList = (q) => {
    const list = $('smRecipList');
    if (!q) { list.classList.add('hidden'); list.innerHTML = ''; return; }
    const m = textable.filter(u => !picked.has(u.id) && wPrefix(u.name, q)).slice(0, 40);
    list.innerHTML = m.length ? m.map(u => `<button type="button" class="recip-item" data-add="${u.id}">${presenceDot(u.id)}${esc(u.name)} <span class="recip-role">${esc(roleLabel(u.role))}${u.location_name ? ' · ' + esc(shortLoc(u.location_name)) : ''}</span></button>`).join('') : '<div class="recip-none">No one with a phone matches that name.</div>';
    list.classList.remove('hidden');
    list.querySelectorAll('[data-add]').forEach(b => b.onclick = () => { const u = textable.find(x => x.id == b.dataset.add); if (u) picked.set(u.id, u); drawChips(); $('smRecipSearch').value = ''; drawList(''); $('smRecipSearch').focus(); });
  };
  $('smRecipSearch').oninput = () => drawList($('smRecipSearch').value.trim().toLowerCase());
  drawChips();

  $('smSend').onclick = async () => {
    $('smErr').textContent = '';
    try {
      const text = $('smBody').value.trim();
      if (!text) throw new Error('Type a message.');
      const val = smAud.value;
      const payload = { body: text };
      if (val.startsWith('g:')) {
        const ids = shownGroups[parseInt(val.slice(2), 10)][1].filter(id => textableIds.has(id));
        if (!ids.length) throw new Error('No one in that group has a phone.');
        payload.target_type = 'people'; payload.target_user_ids = ids;
      } else if (val === 'direct') {
        payload.target_type = 'people'; payload.target_user_ids = [...picked.keys()];
        if (!payload.target_user_ids.length) throw new Error('Add at least one recipient.');
      } else if (val === 'role') {
        payload.target_type = 'role'; payload.target_role = $('smRoleSel').value;
        payload.location_id = seesAll ? '' : (S.user.location_id || '');
      } else if (val === 'location') {
        payload.target_type = 'all'; payload.location_id = $('smLocSel').value;
      } else { // all
        payload.target_type = 'all'; payload.location_id = seesAll ? '' : (S.user.location_id || '');
      }
      const r = await api('/sms/send', { method: 'POST', body: JSON.stringify(payload) });
      const noPhone = r.no_phone ? `, ${r.no_phone} had no phone` : '';
      toast(r.logged_only ? `Logged ${r.recipients} (log-only — not sent)${noPhone}` : `Texted ${r.sent}/${r.recipients}${noPhone} 📱`);
      renderMessages();
    } catch (e) { $('smErr').textContent = e.message; }
  };
}

const MSG_TABS = [['inbox', 'Inbox'], ['sent', 'Sent'], ['compose', 'Compose'], ['chat', '💬 Chat'], ['calls', '📞 Calls'], ['alerts', '🔔 Floor alerts'], ['sms', '📱 Text']];
function msgTabsFor() {
  // Managers / owner / HR (manage cap) AND shift leads (server-confirmed via
  // S.canReviewLeave) get a Requests tab for time-off approvals.
  return (myCap('manage') || S.canReviewLeave) ? [...MSG_TABS, ['requests', '📋 Requests']] : MSG_TABS;
}
function renderMsgTabs() {
  $('tabs').innerHTML = msgTabsFor().map(([k, l]) => `<button data-gtab="${k}" class="${S.msgTab === k ? 'active' : ''}">${l}${k === 'inbox' && S.unread ? ` <span class="tab-badge">${S.unread}</span>` : ''}${k === 'chat' && S.chatUnread ? ` <span class="tab-badge">${S.chatUnread}</span>` : ''}${k === 'requests' && S.reqPending ? ` <span class="tab-badge">${S.reqPending}</span>` : ''}${k === 'calls' && S.missedCalls ? ` <span class="tab-badge">${S.missedCalls}</span>` : ''}</button>`).join('');
  $('tabs').querySelectorAll('button').forEach(b => b.onclick = () => { S.msgTab = b.dataset.gtab; S.msgThread = null; S.msgArchived = false; S.chatGroup = null; renderMsgTabs(); renderMessages(); });
}
function renderMessages() {
  if (S.msgTab === 'chat') { if (S.chatGroup) return renderChatGroup(); $('view').innerHTML = '<div class="empty">Loading…</div>'; return renderChatList(); }
  if (S.msgThread) return renderThread();
  $('view').innerHTML = '<div class="empty">Loading…</div>';
  ({ inbox: renderInbox, sent: renderSent, compose: renderCompose, alerts: renderFloorAlerts, sms: renderSmsBlast, requests: renderRequests, calls: renderCalls }[S.msgTab] || renderInbox)();
}

// Refresh the pending time-off count that drives the Requests tab badge.
async function refreshReqPending() {
  // Called for everyone — the endpoint reports can_review so shift leads (whose role
  // may lack the manage cap) also get the Requests tab + badge.
  try { const d = await api('/schedule/leave-requests/pending-count'); S.reqPending = d.count || 0; S.canReviewLeave = !!d.can_review; }
  catch { S.reqPending = 0; }
}

// ── Requests: managers / owner / HR approve or reject time-off requests ───────
let _reqStatus = 'pending';
async function renderRequests() {
  const v = $('view');
  if (!myCap('manage') && !S.canReviewLeave) { v.innerHTML = '<div class="empty">Time-off requests are reviewed by managers, shift leads, owners and HR.</div>'; return; }
  let d;
  try { d = await api('/schedule/leave-requests?status=' + _reqStatus); } catch (e) { v.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  S.reqPending = d.pending_count || 0; renderMsgTabs();
  const reqs = d.requests || [];
  const kindLabel = (k) => k === 'leave' ? '🚫 Unpaid Time Off' : k === 'vacation' ? '🏖 PTO' : '🤒 Sick Leave';
  const span = (r) => r.all_day ? (r.start_date === r.end_date ? fmtDay(r.start_date) : `${fmtDay(r.start_date)} – ${fmtDay(r.end_date)}`) : `${fmtDay(r.start_date)} · ${r.hours}h`;
  const chip = (s) => `<span class="badge ${s === 'approved' ? 'ok' : s === 'rejected' ? 'out' : 'gray'}">${s}</span>`;
  const seg = (k, l) => `<button class="btn sm ${_reqStatus === k ? '' : 'ghost'}" data-rs="${k}">${l}</button>`;
  const card = (r) => `<div class="req-card">
      <div class="req-main">
        <div class="req-who"><strong>${esc(r.user_name)}</strong> <span class="badge ${ROLE_CHIP[r.user_role] || 'gray'}">${esc(r.user_role)}</span> ${d.scope === 'all' && r.location_name ? `<span class="badge blue">${esc(shortLoc(r.location_name))}</span>` : ''}</div>
        <div class="req-what">${kindLabel(r.kind)} · <strong>${span(r)}</strong></div>
        ${r.reason ? `<div class="req-reason">📝 ${esc(r.reason)}</div>` : ''}
        ${r.status !== 'pending' ? `<div class="sub" style="color:var(--muted)">${chip(r.status)}${r.decided_by_name ? ` by ${esc(r.decided_by_name)}` : ''}${r.decision_note ? ` — ${esc(r.decision_note)}` : ''}</div>` : ''}
      </div>
      ${r.status === 'pending' ? `<div class="req-actions"><button class="btn sm" data-approve="${r.id}">Approve</button><button class="btn sm ghost danger" data-reject="${r.id}">Reject</button></div>` : ''}
    </div>`;
  v.innerHTML = `
    <h2 class="page">📋 Time-off requests <span style="font-weight:400;color:var(--muted);font-size:.9rem">— approve or reject vacation & sick leave</span></h2>
    <div style="display:flex;gap:.35rem;margin:.2rem 0 1rem">${seg('pending', 'Pending')}${seg('approved', 'Approved')}${seg('rejected', 'Rejected')}${seg('all', 'All')}</div>
    ${reqs.length ? reqs.map(card).join('') : '<div class="empty">No ' + (_reqStatus === 'all' ? '' : _reqStatus + ' ') + 'requests.</div>'}`;
  v.querySelectorAll('[data-rs]').forEach(b => b.onclick = () => { _reqStatus = b.dataset.rs; renderRequests(); });
  v.querySelectorAll('[data-approve]').forEach(b => b.onclick = () => decideRequest(b.dataset.approve, 'approve'));
  v.querySelectorAll('[data-reject]').forEach(b => b.onclick = () => decideRequest(b.dataset.reject, 'reject'));
}
function decideRequest(id, decision, after) {
  const host = $('modalHost');
  const approve = decision === 'approve';
  host.innerHTML = `<div class="modal-bg"><div class="modal"><h3>${approve ? 'Approve' : 'Reject'} time-off request</h3>
    <p class="sub" style="color:var(--muted);margin:.1rem 0 .6rem">${approve ? 'The staff member’s schedule will show these leave hours, and they’ll be notified.' : 'Nothing on the schedule changes. The staff member will be notified.'}</p>
    <div class="err" id="mErr"></div>
    <label>Note to the staff member <span style="color:var(--muted);font-weight:400">(optional)</span><input id="drNote" placeholder="${approve ? 'e.g. enjoy!' : 'e.g. need coverage that week'}" /></label>
    <div class="actions"><button class="btn ghost" id="mCancel">Cancel</button><button class="btn${approve ? '' : ' danger'}" id="mOk">${approve ? 'Approve' : 'Reject'}</button></div>
  </div></div>`;
  const close = () => host.innerHTML = '';
  $('mCancel').onclick = close;
  $('mOk').onclick = async () => {
    $('mOk').disabled = true;
    try {
      await api(`/schedule/leave-requests/${id}/decide`, { method: 'POST', body: JSON.stringify({ decision, note: $('drNote').value.trim() }) });
      close(); toast(approve ? 'Approved — schedule updated, staff notified.' : 'Rejected — staff notified.');
      await refreshReqPending(); (after || renderRequests)();
    } catch (e) { $('mErr').textContent = e.message; $('mOk').disabled = false; }
  };
}

// ── Message attachments (pictures & videos) ──────────────────────────────────
const _msgAttUrls = [];
function revokeMsgAtts() { while (_msgAttUrls.length) URL.revokeObjectURL(_msgAttUrls.pop()); }
// A short caption when the sender attaches media but types no text.
function msgFilesCaption(files) {
  const a = [...files]; if (!a.length) return '';
  const isVid = f => /^video\//.test(f.type), isImg = f => /^image\//.test(f.type);
  if (a.length === 1) return isVid(a[0]) ? '🎥 Video' : isImg(a[0]) ? '📷 Photo' : `📎 ${a[0].name || 'File'}`;
  const v = a.filter(isVid).length, i = a.filter(isImg).length, d = a.length - v - i;
  const parts = [];
  if (i) parts.push(`${i} photo${i > 1 ? 's' : ''}`);
  if (v) parts.push(`${v} video${v > 1 ? 's' : ''}`);
  if (d) parts.push(`${d} file${d > 1 ? 's' : ''}`);
  return '📎 ' + parts.join(' + ');
}
// POST each selected file's bytes. `base` is the api path of the message or
// chat-message (e.g. "/messages/42" or "/chat/groups/3/messages/9"). Returns {ok, err}.
// A type icon + human size for a file attachment, and an auth'd download.
function fileIcon(mime, name) {
  const s = ((mime || '') + ' ' + (name || '')).toLowerCase();
  if (/pdf/.test(s)) return '📕';
  if (/(sheet|excel|csv|tsv|\.xls|\.numbers|\.ods)/.test(s)) return '📊';
  if (/(word|wordprocessing|\.doc|\.pages|\.odt|rtf)/.test(s)) return '📝';
  if (/(presentation|powerpoint|\.ppt|\.key|\.odp)/.test(s)) return '📈';
  if (/(zip|rar|7z|gzip|x-tar|\.tar|\.gz)/.test(s)) return '🗜️';
  if (/(text|\.txt|\.md|\.log|json|xml|calendar|\.ics)/.test(s)) return '📃';
  return '📎';
}
async function downloadAttachment(base, a) {
  try {
    const res = await fetch(`/api${base}/attachment/${a.id}`, { headers: S.token ? { Authorization: 'Bearer ' + S.token } : {} });
    if (!res.ok) throw new Error('Download failed');
    const url = URL.createObjectURL(await res.blob());
    const el = document.createElement('a'); el.href = url; el.download = a.filename || 'file'; document.body.appendChild(el); el.click(); el.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  } catch (e) { toast(e.message, true); }
}
// A small fixed progress banner shown while attachments upload, ending in "✓ Attached".
function attachProgressStart() {
  let el = $('attProg');
  if (!el) { el = document.createElement('div'); el.id = 'attProg'; el.className = 'att-prog'; document.body.appendChild(el); }
  el.style.display = 'block';
  return {
    set(total, idx, pct, name) { el.innerHTML = `📎 Uploading ${total > 1 ? `(${idx + 1}/${total}) ` : ''}${esc(name || 'file')} — ${pct}%<div class="att-prog-bar"><i style="width:${pct}%"></i></div>`; },
    done(okCount, total) {
      if (okCount) { el.innerHTML = `✓ ${okCount === total ? 'Attached' : okCount + ' of ' + total + ' attached'}`; setTimeout(() => { if ($('attProg')) $('attProg').style.display = 'none'; }, 1800); }
      else if ($('attProg')) $('attProg').style.display = 'none';
    },
  };
}
// Upload each file with progress (XHR so we can show % for large files up to the cap).
async function uploadMsgAttachments(base, files) {
  const list = [...files].filter(f => f && f.size > 0);   // images, videos or documents — server validates the type
  if (!list.length) return { ok: 0, err: '' };
  let ok = 0, err = '';
  const prog = attachProgressStart();
  for (let idx = 0; idx < list.length; idx++) {
    const f = list[idx];
    try {
      await new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', `/api${base}/attachment?filename=${encodeURIComponent(f.name || '')}`);
        xhr.setRequestHeader('Content-Type', f.type || 'application/octet-stream');
        if (S.token) xhr.setRequestHeader('Authorization', 'Bearer ' + S.token);
        xhr.upload.onprogress = (e) => { if (e.lengthComputable) prog.set(list.length, idx, Math.round(e.loaded / e.total * 100), f.name); };
        xhr.onload = () => { if (xhr.status >= 200 && xhr.status < 300) { ok++; resolve(); } else { let d = {}; try { d = JSON.parse(xhr.responseText); } catch { /* non-JSON error */ } reject(new Error(d.error || (xhr.status === 413 ? 'File too large.' : `Upload failed (${xhr.status}).`))); } };
        xhr.onerror = () => reject(new Error('Network error during upload.'));
        xhr.send(f);
      });
    } catch (e) { err = e.message; break; }
  }
  prog.done(err ? null : ok, list.length);
  return { ok, err };
}
// Render a message's/chat-message's attachments into a container: images (click to
// zoom) + video players. opts.canDelete adds a ✕ (calls opts.reload after removing).
async function loadMsgAttachments(base, el, opts) {
  opts = opts || {};
  let d;
  try { d = await api(`${base}/attachments`); } catch { return; }
  if (!d.attachments.length) { el.remove(); return; }
  el.innerHTML = '';
  // Build each attachment's slot in order first (synchronously), then fill them
  // in parallel — a message with several photos no longer downloads one-at-a-time.
  await Promise.all(d.attachments.map(async (a) => {
    const wrap = document.createElement('div'); wrap.className = 'msg-att';
    el.appendChild(wrap);
    if (opts.canDelete) {
      const x = document.createElement('button'); x.type = 'button'; x.className = 'msg-att-rm'; x.textContent = '✕'; x.title = 'Remove attachment';
      x.onclick = async () => { if (!confirm('Remove this attachment?')) return; try { await api(`${base}/attachment/${a.id}`, { method: 'DELETE' }); toast('Attachment removed'); (opts.reload || (() => {}))(); } catch (e) { toast(e.message, true); } };
      wrap.appendChild(x);
    }
    if (a.kind === 'file') {   // a document — show a download card, don't fetch the bytes to render
      const card = document.createElement('a'); card.className = 'msg-att-file'; card.href = '#';
      card.innerHTML = `<span class="af-ic">${fileIcon(a.mime, a.filename)}</span><span class="af-meta"><span class="af-name">${esc(a.filename || 'File')}</span><span class="af-size">${fmtBytes(a.byte_size)}</span></span><span class="af-dl">⬇</span>`;
      card.onclick = (e) => { e.preventDefault(); downloadAttachment(base, a); };
      wrap.appendChild(card);
      return;
    }
    if (a.kind === 'video') {
      // Stream via a short-lived ticket so the browser range-fetches the video
      // instead of downloading the whole file before it can start playing.
      try {
        const { ticket } = await api(`${base}/attachment/${a.id}/ticket`);
        const vid = document.createElement('video');
        vid.src = `/api${base}/attachment/${a.id}?tk=${encodeURIComponent(ticket)}`;
        vid.controls = true; vid.preload = 'metadata'; vid.playsInline = true; vid.className = 'msg-att-video';
        wrap.appendChild(vid);
      } catch { /* leave the slot empty if the ticket can't be minted */ }
      return;
    }
    // image — fetch once (now served with a 1-year immutable cache, so reopening
    // the thread is instant) and show inline; click to zoom.
    try {
      const res = await fetch(`/api${base}/attachment/${a.id}`, { headers: S.token ? { Authorization: 'Bearer ' + S.token } : {} });
      if (!res.ok) return;
      const url = URL.createObjectURL(await res.blob()); _msgAttUrls.push(url);
      const img = document.createElement('img'); img.src = url; img.className = 'msg-att-img'; img.alt = a.filename || 'Attachment'; img.onclick = () => pgLightbox(url);
      wrap.appendChild(img);
    } catch { /* one attachment failing shouldn't break the rest */ }
  }));
}
// Delete a whole message from the thread (sender or a manager).
async function deleteMessage(messageId, threadCount) {
  if (!confirm('Delete this message for everyone? This cannot be undone.')) return;
  try {
    await api(`/messages/${messageId}`, { method: 'DELETE' });
    toast('Message deleted');
    if (threadCount <= 1) { S.msgThread = null; renderMsgTabs(); renderMessages(); }
    else renderThread();
  } catch (e) { toast(e.message, true); }
}
// Wire a hidden file input + its label to show the chosen file count.
function wireAttachInput(inputId, labelId) {
  const inp = $(inputId), lbl = labelId && $(labelId);
  if (inp && lbl) inp.onchange = () => { lbl.textContent = inp.files && inp.files.length ? `📎 ${inp.files.length} file${inp.files.length > 1 ? 's' : ''} attached` : ''; };
}

// ── Message / chat translator (English / Spanish / Vietnamese) ─────────────────
const TR_LANGS = { en: 'English', es: 'Spanish', vi: 'Vietnamese' };
const TR_CYCLE = ['en', 'es', 'vi'];   // EN → ES → VI → EN — sets the two-button order
function trTargets(src) { const i = Math.max(0, TR_CYCLE.indexOf(src)); return [TR_CYCLE[(i + 1) % 3], TR_CYCLE[(i + 2) % 3]]; }
// Heuristic guess of a message's language — just enough to label the two buttons.
function detectLang(text) {
  const t = String(text || '');
  // Vietnamese-exclusive letters/tone marks (plain à á è é ì í ò ó ù ú are shared with Spanish).
  if (/[ăâđêôơưảãạằắẳẵặầấẩẫậẻẽẹềếểễệỉĩịỏõọồốổỗộờớởỡợủũụừứửữựỳýỷỹỵ]/i.test(t)) return 'vi';
  if (/[ñ¿¡]/i.test(t)) return 'es';
  const low = ' ' + t.toLowerCase() + ' ';
  const esWords = (low.match(/ (el|la|los|las|un|una|unos|unas|que|de|del|por|para|con|sin|está|estoy|estamos|gracias|hola|adiós|mañana|señor|señora|trabajo|cocina|mesa|favor|buenos|días|noches|tarde|ahora|hoy|jefe|comida|limpiar|necesito|puedo|ayuda|listo) /g) || []).length;
  if (/[áéíóúü]/i.test(t) || esWords >= 2) return 'es';
  return 'en';
}
function b64EncodeUnicode(s) { try { return btoa(unescape(encodeURIComponent(s))); } catch { return ''; } }
function b64DecodeUnicode(s) { try { return decodeURIComponent(escape(atob(s))); } catch { return ''; } }
function transRow(text) {
  const s = String(text || '').trim();
  if (s.length < 2) return '';
  const src = detectLang(s);
  const [a, b] = trTargets(src);
  return `<div class="tr-row" data-src="${src}" data-txt="${b64EncodeUnicode(s)}">
    <button type="button" class="tr-btn" data-to="${a}">🌐 To ${TR_LANGS[a]}</button>
    <button type="button" class="tr-btn" data-to="${b}">🌐 To ${TR_LANGS[b]}</button>
    <span class="tr-out" hidden></span>
  </div>`;
}
document.addEventListener('click', async (e) => {
  const hide = e.target.closest && e.target.closest('.tr-hide');
  if (hide) { const o = hide.closest('.tr-out'); if (o) { o.hidden = true; o.innerHTML = ''; } return; }
  const btn = e.target.closest && e.target.closest('.tr-btn');
  if (!btn) return;
  const row = btn.closest('.tr-row'); if (!row) return;
  const src = row.dataset.src || 'en';
  const to = btn.dataset.to;
  const text = b64DecodeUnicode(row.dataset.txt || '');
  const out = row.querySelector('.tr-out');
  out.hidden = false; out.textContent = 'Translating…';
  try {
    const d = await api(`/translate?q=${encodeURIComponent(text)}&from=${src}&to=${to}`);
    out.innerHTML = `<span class="tr-lang">${TR_LANGS[to]}</span> ${esc(d.text)} <button type="button" class="tr-hide" title="Hide">✕</button>`;
  } catch (err) { out.textContent = (err && err.message) || 'Translation unavailable.'; }
});

async function renderThread() {
  revokeMsgAtts();
  $('view').innerHTML = '<div class="empty">Loading…</div>';
  let t;
  try { t = await api(`/messages/thread/${S.msgThread}`); } catch (e) { $('view').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  refreshUnread(); renderMsgTabs();
  const me = t.me;
  const tid = S.msgThread;
  $('view').innerHTML = `
    <div class="row-between"><h2 class="page">${esc(t.subject || 'Conversation')}</h2>
      <div style="display:flex;gap:.4rem;flex-wrap:wrap">
        ${t.dm_with ? `<button class="btn sm ghost" id="thCall" title="Voice call ${esc(t.dm_with.name)}">📞 Call</button><button class="btn sm ghost" id="thVCall" title="Video call ${esc(t.dm_with.name)}">📹</button>` : ''}
        ${S.msgArchived
          ? '<button class="btn sm ghost" id="thUnarch">📥 Unarchive</button>'
          : '<button class="btn sm ghost" id="thUnread">◍ Mark unread</button><button class="btn sm ghost" id="thArch">🗄️ Archive</button>'}
        <button class="btn sm ghost" id="thBack">← Back to inbox</button>
      </div></div>
    <div id="replyPreview" class="reply-preview hidden"></div>
    <div class="reply-box"><textarea id="thBody" rows="2" placeholder="Write a reply…"></textarea>
      <label class="msg-attach-btn" title="Attach photos, videos or files">📎<input type="file" accept="image/*,video/*,.pdf,.doc,.docx,.xls,.xlsx,.xlsm,.csv,.tsv,.ppt,.pptx,.txt,.rtf,.md,.zip,.7z,.rar,.gz,.json,.xml,.odt,.ods,.odp,.pages,.numbers,.key,.ics,.log" multiple hidden id="thFiles"></label>
      <button class="btn" id="thSend">Reply</button></div>
    <div id="thFileNames" class="msg-attach-names"></div>
    <div class="thread">${t.messages.slice().reverse().map(m => `
      <div class="thread-msg ${m.sender_id === me ? 'mine' : ''}" id="msg-${m.id}">
        ${m.reply_to ? replyQuote(m) : ''}
        <div class="thread-meta">${esc(m.sender_name)} <span class="badge ${ROLE_CHIP[m.sender_role] || 'gray'}">${esc(roleLabel(m.sender_role))}</span> · ${msgTime(m.created_at)}${canDeleteMsg(m.sender_id, me) ? ` <button type="button" class="msg-del" data-delmsg="${m.id}" title="Delete message">🗑</button>` : ''}</div>
        <div class="thread-body">${esc(m.body)}</div>${transRow(m.body)}
        ${m.attachment_count ? `<div class="msg-atts" data-atts="${m.id}" data-candel="${canDeleteMsg(m.sender_id, me) ? 1 : 0}"></div>` : ''}
        ${m.sender_id === me && m.recipient_count ? `<div class="msg-receipt${m.read_count >= m.recipient_count ? ' all' : ''}" data-receipts="${m.id}" title="See who's read it">${m.read_count >= m.recipient_count ? '✓✓' : '✓'} Read by ${m.read_count} of ${m.recipient_count}</div>` : ''}
        ${rxnBar('message', m)}
      </div>`).join('')}</div>`;
  $('view').querySelectorAll('[data-atts]').forEach(el => loadMsgAttachments('/messages/' + el.dataset.atts, el, { canDelete: el.dataset.candel === '1', reload: renderThread }));
  $('view').querySelectorAll('[data-delmsg]').forEach(b => b.onclick = () => deleteMessage(b.dataset.delmsg, t.messages.length));
  $('view').querySelectorAll('[data-receipts]').forEach(el => el.onclick = () => showReceipts(el.dataset.receipts));
  wireReactions($('view'), Object.fromEntries(t.messages.map(x => [x.id, x])));
  wireAttachInput('thFiles', 'thFileNames');
  renderReplyPreview('msg:' + tid);
  const backToList = () => { S.replyTo = null; S.msgThread = null; renderMsgTabs(); renderMessages(); };
  $('thBack').onclick = backToList;
  if ($('thCall')) $('thCall').onclick = () => startCall({ kind: 'dm', to: t.dm_with.id, label: t.dm_with.name }, false);
  if ($('thVCall')) $('thVCall').onclick = () => startCall({ kind: 'dm', to: t.dm_with.id, label: t.dm_with.name }, true);
  const threadAction = async (path, msg) => { try { await api(`/messages/thread/${tid}/${path}`, { method: 'POST' }); toast(msg); refreshUnread(); backToList(); } catch (e) { toast(e.message, true); } };
  if ($('thUnread')) $('thUnread').onclick = () => threadAction('unread', 'Marked unread');
  if ($('thArch')) $('thArch').onclick = () => threadAction('archive', 'Archived');
  if ($('thUnarch')) $('thUnarch').onclick = () => threadAction('unarchive', 'Moved to inbox');
  mountEmoji('thBody');
  const last = t.messages[t.messages.length - 1];
  $('thSend').onclick = async () => {
    const files = $('thFiles').files;
    const body = $('thBody').value.trim() || msgFilesCaption(files);
    if (!body) return;
    $('thSend').disabled = true;
    try {
      const replyTo = (S.replyTo && S.replyTo.kind === 'message') ? S.replyTo.id : undefined;
      const r = await api(`/messages/${last.id}/reply`, { method: 'POST', body: JSON.stringify({ body, reply_to: replyTo }) });
      if (files && files.length) { const u = await uploadMsgAttachments('/messages/' + r.id, files); if (u.err) toast(u.err, true); }
      S.replyTo = null;
      renderThread();
    } catch (e) { toast(e.message, true); $('thSend').disabled = false; }
  };
  pollReceipts();
}
// Who has read a message I sent, and when — the read-receipt detail popup.
async function showReceipts(msgId) {
  const host = $('modalHost');
  host.innerHTML = `<div class="modal-bg"><div class="modal"><h3>Read receipts</h3><div id="rcpBody" class="empty">Loading…</div><div class="actions"><button class="btn ghost" id="rcpClose">Close</button></div></div></div>`;
  const close = () => host.innerHTML = '';
  $('rcpClose').onclick = close;
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
  try {
    const d = await api('/messages/' + msgId + '/receipts');
    const readList = d.receipts.filter(r => r.is_read), pending = d.receipts.filter(r => !r.is_read);
    const row = (r, showTime) => `<div class="rcp-row"><span>${esc(r.name)} <span class="badge ${ROLE_CHIP[r.role] || 'gray'}">${esc(roleLabel(r.role))}</span></span>${showTime && r.read_at ? `<span class="sub" style="color:var(--muted)">${msgTime(r.read_at)}</span>` : ''}</div>`;
    $('rcpBody').innerHTML = `
      <p class="sub" style="margin:.1rem 0 .6rem;color:var(--muted)">Read by <strong>${d.read_count}</strong> of ${d.total}.</p>
      ${readList.length ? `<div class="rcp-sec"><div class="rcp-h">✓✓ Read</div>${readList.map(r => row(r, true)).join('')}</div>` : ''}
      ${pending.length ? `<div class="rcp-sec"><div class="rcp-h">◍ Not read yet</div>${pending.map(r => row(r, false)).join('')}</div>` : ''}`;
  } catch (e) { $('rcpBody').innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}
// Who in the group has read a chat message I posted, and who hasn't yet. Uses the
// members' read cursors (S._chatReads), kept current by the render + the 10s poll.
function showChatSeen(mid) {
  const others = S._chatReads || [];
  const host = $('modalHost');
  host.innerHTML = `<div class="modal-bg"><div class="modal"><h3>Read receipts</h3><div id="rcpBody"></div><div class="actions"><button class="btn ghost" id="rcpClose">Close</button></div></div></div>`;
  const close = () => host.innerHTML = ''; $('rcpClose').onclick = close;
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
  const readList = others.filter(r => r.last_read_id >= mid), pending = others.filter(r => r.last_read_id < mid);
  const row = (r) => `<div class="rcp-row"><span>${esc(r.name)} <span class="badge ${ROLE_CHIP[r.role] || 'gray'}">${esc(roleLabel(r.role))}</span></span></div>`;
  $('rcpBody').innerHTML = `
    <p class="sub" style="margin:.1rem 0 .6rem;color:var(--muted)">Read by <strong>${readList.length}</strong> of ${others.length}.</p>
    ${readList.length ? `<div class="rcp-sec"><div class="rcp-h">✓✓ Read</div>${readList.map(row).join('')}</div>` : ''}
    ${pending.length ? `<div class="rcp-sec"><div class="rcp-h">◍ Not read yet</div>${pending.map(row).join('')}</div>` : ''}
    ${!others.length ? '<div class="empty">No other members.</div>' : ''}`;
}
// Update a "Read by / Seen by" chip in place (no full re-render, so drafts/scroll stay).
function setMsgReceipt(el, read, total) {
  if (!el) return;
  el.classList.toggle('all', read >= total);
  el.textContent = `${read >= total ? '✓✓' : '✓'} Read by ${read} of ${total}`;
}
function setChatSeen(el, seen, others) {
  if (!el) return;
  const all = seen.length >= others.length;
  el.classList.toggle('all', all);
  el.title = "See who's read it";
  el.textContent = all ? '✓✓ Read by everyone' : (seen.length ? `✓ Read by ${seen.length} of ${others.length}` : '◍ Delivered · not read yet');
}
// While the sender stays on a thread / Sent / chat view, poll every ~10s and refresh
// the read/seen chips in place — so status flips from unread→read without re-entering.
function pollReceipts() {
  clearTimeout(S._rcptTimer);
  const run = async () => {
    if (S.section !== 'messages') return;                                   // left the module → stop
    if ($('modalHost') && $('modalHost').innerHTML) { S._rcptTimer = setTimeout(run, 10000); return; }
    try {
      if (S.msgThread) {
        const t = await api('/messages/thread/' + S.msgThread);
        for (const m of t.messages) setMsgReceipt($('view').querySelector(`.msg-receipt[data-receipts="${m.id}"]`), m.read_count, m.recipient_count);
      } else if (S.msgTab === 'chat' && S.chatGroup) {
        const d = await api('/chat/groups/' + S.chatGroup + '/messages');
        const others = (d.reads || []).filter(r => String(r.user_id) !== String(d.me));
        S._chatReads = others;                    // keep the click-through popup current
        $('view').querySelectorAll('.msg-receipt[data-cmid]').forEach(el => { const mid = +el.dataset.cmid; setChatSeen(el, others.filter(r => r.last_read_id >= mid), others); });
      } else if (S.msgTab === 'sent' && !S.msgThread) {
        const msgs = await api('/messages/sent');
        for (const m of msgs) setMsgReceipt($('view').querySelector(`.msg-receipt[data-receipts="${m.id}"]`), m.read_count, m.recipients);
      } else return;                                                        // some other messages view → stop
    } catch { /* transient — keep polling */ }
    S._rcptTimer = setTimeout(run, 10000);
  };
  S._rcptTimer = setTimeout(run, 10000);
}
function msgTime(iso) {
  const d = new Date((iso || '').replace(' ', 'T') + 'Z');
  const m = Math.floor((Date.now() - d.getTime()) / 60000);
  if (m < 60) return m + 'm ago';
  if (m < 1440) return Math.floor(m / 60) + 'h ago';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}
const audBadge = (a) => a === 'all' ? '<span class="badge gray">broadcast</span>' : (a === 'location' ? '<span class="badge gray">location</span>' : '');

async function renderInbox() {
  const arch = S.msgArchived;
  const msgs = await api('/messages/inbox' + (arch ? '?archived=1' : ''));
  if (S.section !== 'messages' || S.msgThread) return;   // a deep-link opened a thread meanwhile — don't clobber
  $('view').innerHTML = `
    <div class="row-between"><h2 class="page">${arch ? 'Archived' : 'Inbox'} ${!arch ? `<span style="font-weight:400;color:var(--muted);font-size:.9rem">— ${msgs.reduce((s, m) => s + (m.unread || 0), 0)} unread</span>` : ''}</h2>
      <button class="btn sm ghost" id="inbToggle">${arch ? '← Back to inbox' : '🗄️ Archived'}</button></div>
    ${msgs.length ? `<div class="msg-list">${msgs.map(m => `
      <div class="msg-card ${m.is_read ? '' : 'unread'}" data-tid="${m.thread_id}" data-unread="${m.unread || 0}">
        <div class="msg-head">
          <span class="msg-from">${m.is_read ? '' : '<span class="dot"></span>'}${esc(m.sender_name)} <span class="badge ${ROLE_CHIP[m.sender_role] || 'gray'}">${esc(roleLabel(m.sender_role))}</span> ${audBadge(m.audience)}${m.thread_count > 1 ? ` <span class="badge gray">💬 ${m.thread_count}</span>` : ''}</span>
          <span class="msg-time">${msgTime(m.created_at)}</span>
        </div>
        <div class="msg-subj">${esc(m.subject || '(no subject)')}</div>
        <div class="msg-body">${esc(m.body)}</div>
      </div>`).join('')}</div>` : `<div class="empty">${arch ? 'No archived conversations.' : 'No messages yet.'}</div>`}`;
  $('inbToggle').onclick = () => { S.msgArchived = !S.msgArchived; renderMessages(); };
  $('view').querySelectorAll('.msg-card').forEach(card => card.onclick = () => {
    const u = parseInt(card.dataset.unread || '0', 10);   // opening reads the whole thread — reflect it at once
    if (u > 0) { S.unread = Math.max(0, S.unread - u); card.classList.remove('unread'); card.querySelector('.dot')?.remove(); renderSidebar(); }
    S.msgThread = card.dataset.tid; renderMessages();
  });
}

async function renderSent() {
  const msgs = await api('/messages/sent');
  $('view').innerHTML = `
    <h2 class="page">Sent</h2>
    ${msgs.length ? `<div class="msg-list">${msgs.map(m => `
      <div class="msg-card">
        <div class="msg-head">
          <span class="msg-from">To ${m.audience === 'all' ? 'all staff' : m.audience === 'location' ? esc(shortLoc(m.location_name) || 'a location') : `${m.recipients} recipient`} ${audBadge(m.audience)}</span>
          <span class="msg-time">${msgTime(m.created_at)}</span>
        </div>
        <div class="msg-subj">${esc(m.subject || '(no subject)')}</div>
        <div class="msg-body">${esc(m.body)}</div>
        <div class="msg-meta msg-receipt${m.read_count >= m.recipients ? ' all' : ''}" data-receipts="${m.id}" title="See who's read it">${m.read_count >= m.recipients ? '✓✓' : '✓'} Read by ${m.read_count} of ${m.recipients}</div>
      </div>`).join('')}</div>` : '<div class="empty">You haven’t sent any messages.</div>'}`;
  $('view').querySelectorAll('[data-receipts]').forEach(el => el.onclick = () => showReceipts(el.dataset.receipts));
  pollReceipts();
}

const MSG_LEADERSHIP = ['owner', 'advanced_admin', 'ceo', 'president', 'admin', 'hr', 'general_manager'];
const MSG_MANAGERS = ['manager', 'assistant_manager', 'kitchen_manager', 'regional_manager', 'general_manager'];
// Who may delete any message / attachment (matches the server's MODERATOR set).
const MSG_MODERATOR = ['owner', 'advanced_admin', 'ceo', 'president', 'admin', 'hr', 'general_manager', 'manager'];
const canDeleteMsg = (senderId, me) => String(senderId) === String(me) || MSG_MODERATOR.includes(S.user.role);

async function renderCompose() {
  const role = S.user.role;
  const canBroadcast = ['owner', 'advanced_admin', 'ceo', 'president', 'admin', 'hr', 'manager'].includes(role);
  const recips = await api('/messages/recipients');
  const myLoc = String(S.user.location_id || '');
  const inLoc = (u) => String(u.location_id || '') === myLoc;
  const isLead = MSG_LEADERSHIP.includes(role), isMgr = MSG_MANAGERS.includes(role);
  // Role-appropriate quick groups: each [label, [ids]].
  const groups = [];
  if (isLead) groups.push(['Everyone', recips.map(u => u.id)]);
  if (isMgr && !isLead) groups.push(['My staff (my location)', recips.filter(u => inLoc(u) && !MSG_MANAGERS.includes(u.role) && !MSG_LEADERSHIP.includes(u.role)).map(u => u.id)]);
  groups.push(['Owner / Admin', recips.filter(u => u.role === 'owner' || u.role === 'admin').map(u => u.id)]);
  if (!isLead) groups.push(['My manager', recips.filter(u => MSG_MANAGERS.includes(u.role) && (inLoc(u) || u.role === 'general_manager')).map(u => u.id)]);
  groups.push(['My peers (same role)', recips.filter(u => u.role === role && u.id !== S.user.id).map(u => u.id)]);
  const shown = groups.filter(g => g[1].length);
  $('view').innerHTML = `
    <h2 class="page">New message</h2>
    <div class="section" style="max-width:640px">
      <div class="err" id="cErr"></div>
      <label class="fld-label">To</label>
      <select id="cAud" class="fld">
        ${shown.map((g, i) => `<option value="g:${i}">${esc(g[0])} (${g[1].length})</option>`).join('')}
        <option value="direct">A specific person…</option>
        ${canBroadcast ? '<option value="all">📣 All staff (broadcast)</option><option value="location">A whole location…</option>' : ''}
      </select>
      <div id="cDirect" class="hidden"><label class="fld-label">Recipients</label>
        <div id="cRecipChips" class="recip-chips"></div>
        <input id="cRecipSearch" class="fld" placeholder="🔍 Type a name to add…" autocomplete="off" />
        <div id="cRecipList" class="recip-list hidden"></div></div>
      <div id="cLoc" class="hidden"><label class="fld-label">Location</label><select id="cLocSel" class="fld">${S.locations.map(l => `<option value="${l.id}">${esc(shortLoc(l.name))}</option>`).join('')}</select></div>
      <label class="fld-label">Subject</label><input id="cSubj" class="fld" placeholder="Subject (optional)" />
      <label class="fld-label">Message</label><textarea id="cBody" class="fld" rows="5" placeholder="Write your message…"></textarea>
      <div class="msg-compose-attach">
        <label class="msg-attach-btn" title="Attach photos, videos or files">📎 Add photos / video / file<input type="file" accept="image/*,video/*,.pdf,.doc,.docx,.xls,.xlsx,.xlsm,.csv,.tsv,.ppt,.pptx,.txt,.rtf,.md,.zip,.7z,.rar,.gz,.json,.xml,.odt,.ods,.odp,.pages,.numbers,.key,.ics,.log" multiple hidden id="cFiles"></label>
        <span id="cFileNames" class="msg-attach-names"></span>
      </div>
      <button class="btn" id="cSend">Send message</button>
    </div>`;
  const aud = $('cAud');
  aud.onchange = () => { const direct = aud.value === 'direct'; $('cDirect').classList.toggle('hidden', !direct); $('cLoc').classList.toggle('hidden', aud.value !== 'location'); if (direct) $('cRecipSearch').focus(); };
  // Multi-recipient picker with type-ahead (prefix) search — matches a name that
  // starts with what's typed, or whose first/last word starts with it.
  const picked = new Map();
  const wPrefix = (name, q) => { name = (name || '').toLowerCase(); return name.startsWith(q) || name.split(/\s+/).some(w => w.startsWith(q)); };
  const drawChips = () => {
    $('cRecipChips').innerHTML = picked.size ? [...picked.values()].map(u => `<span class="recip-chip">${esc(u.name)}<button type="button" data-rm="${u.id}" aria-label="Remove">✕</button></span>`).join('') : '<span class="recip-empty">No one selected yet — type a name below.</span>';
    $('cRecipChips').querySelectorAll('[data-rm]').forEach(b => b.onclick = () => { picked.delete(parseInt(b.dataset.rm, 10)); drawChips(); });
  };
  const drawList = (q) => {
    const list = $('cRecipList');
    if (!q) { list.classList.add('hidden'); list.innerHTML = ''; return; }
    const m = recips.filter(u => !picked.has(u.id) && wPrefix(u.name, q)).slice(0, 40);
    list.innerHTML = m.length ? m.map(u => `<button type="button" class="recip-item" data-add="${u.id}">${presenceDot(u.id)}${esc(u.name)} <span class="recip-role">${esc(roleLabel(u.role))}${u.location ? ' · ' + esc(shortLoc(u.location)) : ''}</span></button>`).join('') : '<div class="recip-none">No one matches that name.</div>';
    list.classList.remove('hidden');
    list.querySelectorAll('[data-add]').forEach(b => b.onclick = () => { const u = recips.find(x => x.id == b.dataset.add); if (u) picked.set(u.id, u); drawChips(); $('cRecipSearch').value = ''; drawList(''); $('cRecipSearch').focus(); });
  };
  $('cRecipSearch').oninput = () => drawList($('cRecipSearch').value.trim().toLowerCase());
  drawChips();
  wireAttachInput('cFiles', 'cFileNames');
  mountEmoji('cBody');
  $('cSend').onclick = async () => {
    $('cErr').textContent = '';
    const val = aud.value;
    const files = $('cFiles').files;
    const payload = { subject: $('cSubj').value, body: $('cBody').value.trim() || msgFilesCaption(files) };
    if (!payload.body) { $('cErr').textContent = 'Write a message or attach a photo/video.'; return; }
    if (val.startsWith('g:')) payload.recipient_ids = shown[parseInt(val.slice(2), 10)][1];
    else if (val === 'direct') { payload.recipient_ids = [...picked.keys()]; if (!payload.recipient_ids.length) { $('cErr').textContent = 'Pick at least one recipient.'; return; } }
    else if (val === 'location') { payload.audience = 'location'; payload.location_id = $('cLocSel').value; }
    else payload.audience = 'all';
    $('cSend').disabled = true;
    try {
      const r = await api('/messages', { method: 'POST', body: JSON.stringify(payload) });
      if (files && files.length) { const u = await uploadMsgAttachments('/messages/' + r.id, files); if (u.err) toast(u.err, true); }
      toast(`Message sent to ${r.recipients} recipient${r.recipients > 1 ? 's' : ''}`);
      S.msgTab = 'sent'; renderMsgTabs(); renderMessages();
    } catch (e) { $('cErr').textContent = e.message; $('cSend').disabled = false; }
  };
}

// ── Staff chat groups (Messages → 💬 Chat) ──────────────────────────────────
async function renderChatList() {
  refreshChatUnread();
  const isLead = MSG_LEADERSHIP.includes(S.user.role);
  const scopeAll = isLead && S.chatScope === 'all';
  let groups;
  try { groups = await api('/chat/groups' + (scopeAll ? '?scope=all' : '')); }
  catch (e) { $('view').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  if (S.section !== 'messages' || S.chatGroup) return;   // a deep-link opened a group meanwhile — don't clobber
  $('view').innerHTML = `
      <div style="display:flex;gap:.4rem">
        ${(MSG_LEADERSHIP.includes(S.user.role) || MSG_MANAGERS.includes(S.user.role)) ? '<button class="btn sm ghost" id="whosOn">🟢 On shift now</button>' : ''}
        ${isLead ? `<button class="btn sm ghost" id="chatScopeToggle">${scopeAll ? '← My groups' : 'All groups (audit)'}</button>` : ''}
        <button class="btn" id="chatNew">＋ New group</button>
      </div></div>
    ${groups.length ? `<div class="msg-list">${groups.map(g => `
      <div class="msg-card ${g.unread ? 'unread' : ''}" data-cg="${g.id}">
        <div class="msg-head">
          <span class="msg-from">${g.unread ? '<span class="dot"></span>' : ''}💬 ${esc(g.name)} <span class="badge gray">${g.member_count} member${g.member_count > 1 ? 's' : ''}</span>${scopeAll && !g.is_member ? ' <span class="badge gray">not a member</span>' : ''}</span>
          <span class="msg-time">${g.last_at ? msgTime(g.last_at) : ''}</span>
        </div>
        <div class="msg-body">${g.last_body ? esc(g.last_body) : '<span style="color:var(--muted)">No messages yet.</span>'}${g.unread ? ` <span class="tab-badge">${g.unread} new</span>` : ''}</div>
      </div>`).join('')}</div>` : '<div class="empty">No chat groups yet. Click <strong>＋ New group</strong> to start one.</div>'}`;
  if ($('chatScopeToggle')) $('chatScopeToggle').onclick = () => { S.chatScope = scopeAll ? 'mine' : 'all'; renderChatList(); };
  if ($('whosOn')) $('whosOn').onclick = () => openPresenceRoster();
  $('chatNew').onclick = () => openNewChatGroup();
  $('view').querySelectorAll('[data-cg]').forEach(c => c.onclick = () => { S.chatGroup = c.dataset.cg; renderMessages(); });
}

// ── "On shift now" roster (managers) — the owner's "who can I call right now" view ──
// Leads with who is CLOCKED IN (the reliable working signal), grouped by the store
// they're on shift at, each with an elapsed-time label, an on-break chip, a live online
// dot, and call buttons. A second group lists anyone online (app open) but NOT clocked
// in, so off-shift leads stay reachable. Clock-in/out isn't a presence event, so we
// re-poll on a timer while the modal is open; online dots repaint live from presence.
let _shiftData = null;     // { onShift:[], online:[] } while the modal is open
let _shiftTimer = null;
async function openPresenceRoster() {
  const host = $('modalHost');
  host.innerHTML = `<div class="modal-bg"><div class="modal">
    <div class="row-between"><h3 style="margin:0">🟢 On shift now</h3><button class="btn sm ghost" id="roClose">Close</button></div>
    <div class="pres-count-pill" id="roCount" style="margin:.3rem 0 .2rem">Loading…</div>
    <div class="pres-roster" id="roBody"></div>
  </div></div>`;
  const close = () => { if (_shiftTimer) clearInterval(_shiftTimer); _shiftTimer = null; host.innerHTML = ''; _shiftData = null; };
  $('roClose').onclick = close;
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target === host.querySelector('.modal-bg')) close(); };
  await loadShiftRoster();
  // Re-poll while open so clock-in/out (not a presence event) stays current; stop if closed.
  _shiftTimer = setInterval(() => { if ($('roBody')) loadShiftRoster(); else { clearInterval(_shiftTimer); _shiftTimer = null; } }, 20000);
}
async function loadShiftRoster() {
  let shift, roster;
  try {
    [shift, roster] = await Promise.all([
      api('/messages/presence/on-shift'),
      api('/messages/presence/roster').catch(() => ({ staff: [] })),   // for the "online, off shift" extras
    ]);
  } catch (e) { if ($('roBody')) $('roBody').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  const onShift = shift.staff || [];
  const onShiftIds = new Set(onShift.map(s => s.id));
  const online = (roster.staff || []).filter(s => isUserOnline(s.id) && !onShiftIds.has(s.id));
  _shiftData = { onShift, online };
  drawShiftRoster();
}
// Human elapsed time since an ISO clock-in — tz-independent ("2h 15m", "40m").
function shiftElapsed(iso) {
  const ms = Date.now() - new Date(iso).getTime();
  if (!(ms >= 0)) return '';
  const m = Math.floor(ms / 60000), h = Math.floor(m / 60);
  return h ? `${h}h ${m % 60}m` : `${m}m`;
}
function drawShiftRoster() {
  const body = $('roBody'); if (!body || !_shiftData) return;
  const { onShift, online } = _shiftData;
  const onBreak = onShift.filter(s => s.on_break).length;
  if ($('roCount')) $('roCount').innerHTML = `<b>${onShift.length}</b> on shift${onBreak ? ` · ${onBreak} on break` : ''}${online.length ? ` · ${online.length} online (off shift)` : ''}`;
  const callBtns = (s) => `<button class="call-ring-btn" data-call="${s.id}" data-name="${esc(s.name)}" title="Voice call ${esc(s.name)}">📞</button><button class="call-ring-btn" data-vcall="${s.id}" data-name="${esc(s.name)}" title="Video call ${esc(s.name)}">📹</button>`;
  const shiftRow = (s) => {
    const el = shiftElapsed(s.clock_in), on = isUserOnline(s.id);
    return `<div class="pr-row ${on ? 'on' : 'off'}">
      <span class="pres-dot ${on ? 'on' : 'off'}" data-presence="${s.id}" title="${on ? 'App open' : 'App not open'}"></span>
      <span class="pr-name">${esc(s.name)}${s.on_break ? ' <span class="shift-chip brk">on break</span>' : ''}</span>
      <span class="pr-role">${esc(roleLabel(s.role))}${s.location ? ' · ' + esc(shortLoc(s.location)) : ''}${el ? ' · ⏱ ' + el : ''}</span>
      ${callBtns(s)}</div>`;
  };
  const onlineRow = (s) => `<div class="pr-row on">
      <span class="pres-dot on" data-presence="${s.id}"></span>
      <span class="pr-name">${esc(s.name)}</span>
      <span class="pr-role">${esc(roleLabel(s.role))}${s.location ? ' · ' + esc(shortLoc(s.location)) : ''}</span>
      ${callBtns(s)}</div>`;
  let shiftHtml;
  if (!onShift.length) {
    shiftHtml = '<div class="empty" style="padding:.5rem">No one is clocked in right now.</div>';
  } else {
    const byLoc = {};
    onShift.forEach(s => { const k = s.location || 'Unassigned'; (byLoc[k] = byLoc[k] || []).push(s); });
    shiftHtml = Object.keys(byLoc).sort().map(loc =>
      `<div class="pr-group">${esc(loc)} — ${byLoc[loc].length}</div>${byLoc[loc].map(shiftRow).join('')}`).join('');
  }
  body.innerHTML = shiftHtml + (online.length ? `<div class="pr-group">📱 Online · off shift — ${online.length}</div>${online.map(onlineRow).join('')}` : '');
  body.querySelectorAll('[data-call]').forEach(b => b.onclick = () => startCall({ kind: 'dm', to: +b.dataset.call, label: b.dataset.name }, false));
  body.querySelectorAll('[data-vcall]').forEach(b => b.onclick = () => startCall({ kind: 'dm', to: +b.dataset.vcall, label: b.dataset.name }, true));
}
// Called by repaintPresence when a presence event arrives — repaint dots/rows if open.
function refreshPresenceRoster() { if (_shiftData && $('roBody')) drawShiftRoster(); }

// Highlight @Name mentions in an already-HTML-escaped chat body. `rows` is the member list
// (d.reads: {user_id,name}); a mention of the current user gets the stronger ".me" style.
function mentionHtml(escBody, rows, meId) {
  if (!escBody || !rows || !rows.length) return escBody || '';
  const names = rows.map(r => ({ n: esc(String(r.name || '')), me: String(r.user_id) === String(meId) }))
    .filter(x => x.n).sort((a, b) => b.n.length - a.n.length);        // longest first so "@A B" beats "@A"
  if (!names.length) return escBody;
  const meSet = new Set(names.filter(x => x.me).map(x => x.n));
  const alt = names.map(x => x.n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  return escBody.replace(new RegExp('@(' + alt + ')(?![\\w])', 'g'),
    (_, n) => `<span class="mention${meSet.has(n) ? ' me' : ''}">@${n}</span>`);
}
// Type-ahead @mention picker on a chat textarea. `members` = [{id,name}] (exclude self).
function attachMentionPicker(ta, members) {
  if (!ta || !members || !members.length) return;
  let box = null, items = [], sel = 0, tokenStart = -1;
  const close = () => { if (box) { box.remove(); box = null; } items = []; tokenStart = -1; };
  const curToken = () => { const pos = ta.selectionStart; const m = ta.value.slice(0, pos).match(/(?:^|\s)@([^\s@]{0,30})$/); return m ? { start: pos - m[1].length - 1, frag: m[1], pos } : null; };
  const draw = () => { box.innerHTML = items.map((u, i) => `<div class="mention-opt${i === sel ? ' on' : ''}" data-i="${i}">${esc(u.name)}</div>`).join(''); box.querySelectorAll('.mention-opt').forEach(el => { el.onmousedown = (e) => { e.preventDefault(); pick(+el.dataset.i); }; }); };
  const open = (tok) => { const f = tok.frag.toLowerCase(); items = members.filter(u => String(u.name).toLowerCase().includes(f)).slice(0, 8); if (!items.length) return close(); tokenStart = tok.start; sel = 0; if (!box) { box = document.createElement('div'); box.className = 'mention-pop'; (ta.parentNode || document.body).appendChild(box); } draw(); };
  const pick = (i) => { const u = items[i]; if (!u) return; const pos = ta.selectionStart; const ins = '@' + u.name + ' '; const before = ta.value.slice(0, tokenStart); ta.value = before + ins + ta.value.slice(pos); const np = (before + ins).length; close(); ta.focus(); ta.setSelectionRange(np, np); };
  ta.addEventListener('input', () => { const t = curToken(); if (t) open(t); else close(); });
  ta.addEventListener('keydown', (e) => { if (!box) return; if (e.key === 'ArrowDown') { e.preventDefault(); sel = (sel + 1) % items.length; draw(); } else if (e.key === 'ArrowUp') { e.preventDefault(); sel = (sel - 1 + items.length) % items.length; draw(); } else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pick(sel); } else if (e.key === 'Escape') { e.preventDefault(); close(); } });
  ta.addEventListener('blur', () => setTimeout(close, 150));
}
async function renderChatGroup(silent) {
  const gid = S.chatGroup;
  const draft = silent && $('chatBody') ? $('chatBody').value : '';
  let d;
  try { d = await api(`/chat/groups/${gid}/messages`); }
  catch (e) { $('view').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  refreshChatUnread();
  const me = d.me;
  // "Seen by" receipts: other members whose read cursor has reached a given message.
  const others = (d.reads || []).filter(r => String(r.user_id) !== String(me));
  S._chatReads = others;                        // for the "Read by" click-through popup
  const seenReceipt = (mid) => {
    if (!others.length) return '';
    const seen = others.filter(r => r.last_read_id >= mid);
    const label = seen.length >= others.length ? '✓✓ Read by everyone' : (seen.length ? `✓ Read by ${seen.length} of ${others.length}` : '◍ Delivered · not read yet');
    return `<div class="msg-receipt${seen.length >= others.length ? ' all' : ''}" data-cmid="${mid}" title="See who's read it">${label}</div>`;
  };
  const stream = d.messages.slice().reverse().map(m => `
    <div class="thread-msg ${m.sender_id === me ? 'mine' : ''}" id="msg-${m.id}">
      ${m.reply_to ? replyQuote(m) : ''}
      <div class="thread-meta">${esc(m.sender_name)} <span class="badge ${ROLE_CHIP[m.sender_role] || 'gray'}">${esc(roleLabel(m.sender_role))}</span> · ${msgTime(m.created_at)}</div>
      ${m.body ? `<div class="thread-body">${mentionHtml(esc(m.body), d.reads, me)}</div>${transRow(m.body)}` : ''}
      ${m.attachment_count ? `<div class="msg-atts" data-catts="${m.id}"></div>` : ''}
      ${m.sender_id === me ? seenReceipt(m.id) : ''}
      ${rxnBar('chat', m)}
    </div>`).join('') || '<div class="empty">No messages yet — say hello.</div>';
  $('view').innerHTML = `
    <div class="row-between"><h2 class="page">💬 ${esc(d.name)}${d.is_audit ? ' <span class="badge gray">audit view</span>' : ''}${!d.is_active ? ' <span class="badge out">deleted</span>' : ''}</h2>
      <div style="display:flex;gap:.4rem;flex-wrap:wrap">
        ${d.member && d.is_active ? '<button class="btn sm ghost" id="chatHuddle">🎧 Huddle</button>' : ''}
        <button class="btn sm ghost" id="chatMembers">👥 Members</button>
        ${d.can_delete && d.is_active ? '<button class="btn sm ghost" id="chatDelete">🗑 Delete group</button>' : ''}
        <button class="btn sm ghost" id="chatBack">← Back to chats</button>
      </div></div>
    <div id="chatMemberList" class="hidden"></div>
    ${d.member && d.is_active
      ? `<div id="replyPreview" class="reply-preview hidden"></div>
         <div class="reply-box"><textarea id="chatBody" rows="2" placeholder="Message ${esc(d.name)}…"></textarea>
          <label class="msg-attach-btn" title="Attach photos, videos or files">📎<input type="file" accept="image/*,video/*,.pdf,.doc,.docx,.xls,.xlsx,.xlsm,.csv,.tsv,.ppt,.pptx,.txt,.rtf,.md,.zip,.7z,.rar,.gz,.json,.xml,.odt,.ods,.odp,.pages,.numbers,.key,.ics,.log" multiple hidden id="chatFiles"></label>
          <button class="btn" id="chatSend">Send</button></div>
         <div id="chatFileNames" class="msg-attach-names"></div>`
      : `<div class="empty">${d.is_audit ? 'Read-only audit view — you are not a member of this group.' : 'This group is no longer active.'}</div>`}
    <div class="thread" id="chatStream">${stream}</div>`;
  $('view').querySelectorAll('[data-catts]').forEach(el => loadMsgAttachments(`/chat/groups/${gid}/messages/${el.dataset.catts}`, el, { canDelete: false }));
  $('view').querySelectorAll('.msg-receipt[data-cmid]').forEach(el => el.onclick = () => showChatSeen(+el.dataset.cmid));
  wireReactions($('view'), Object.fromEntries(d.messages.map(x => [x.id, x])));
  renderReplyPreview('chat:' + gid);
  const stEl = $('chatStream'); if (stEl) stEl.scrollTop = 0;   // newest is at the top
  $('chatBack').onclick = () => { S.replyTo = null; S.chatGroup = null; renderMessages(); };
  if ($('chatHuddle')) $('chatHuddle').onclick = () => startCall({ kind: 'group', group: +gid, label: d.name }, false);
  $('chatMembers').onclick = async () => {
    const el = $('chatMemberList');
    if (!el.classList.contains('hidden')) { el.classList.add('hidden'); return; }
    try {
      const g = await api(`/chat/groups/${gid}`);
      const mng = g.can_manage && g.is_active;
      // Leadership can tie this group to a location — a store's time-off requests then
      // also post here. One group per location.
      const locPicker = g.can_bind_location ? `<div class="section" style="margin:.4rem 0">
        <label class="fld-label" style="margin:0">📍 Location channel</label>
        <select id="cgLocBind" class="fld" style="margin:.25rem 0 .15rem">
          <option value="">— not a location channel —</option>
          ${(g.locations || []).map(l => `<option value="${l.id}"${String(l.id) === String(g.location_id) ? ' selected' : ''}>${esc(shortLoc(l.name))}</option>`).join('')}
        </select>
        <div class="muted" style="font-size:.75rem">Time-off requests for the chosen location are also posted in this group.</div>
      </div>` : '';
      el.innerHTML = `<div class="section" style="margin:.4rem 0">
        <div class="row-between"><strong>${g.members.length} member${g.members.length > 1 ? 's' : ''}</strong>${mng ? '<button class="btn sm ghost" id="cgAddMem">＋ Add members</button>' : ''}</div>
        <div class="cg-chips">${g.members.map(u => `<span class="cg-chip">${presenceDot(u.id)}${esc(u.name)} <span class="muted" style="font-size:.75rem">${esc(roleLabel(u.role))}</span>${mng ? ` <button class="cg-chip-x" data-rmmem="${u.id}" title="Remove ${esc(u.name)}">✕</button>` : ''}</span>`).join('')}</div>
      </div>${locPicker}`;
      el.classList.remove('hidden');
      el.querySelectorAll('[data-rmmem]').forEach(b => b.onclick = () => removeChatMember(gid, b.dataset.rmmem));
      if ($('cgAddMem')) $('cgAddMem').onclick = () => openAddChatMembers(gid, g.members.map(m => m.id));
      if ($('cgLocBind')) $('cgLocBind').onchange = async (e) => {
        try { await api(`/chat/groups/${gid}/location`, { method: 'PUT', body: JSON.stringify({ location_id: e.target.value || null }) }); toast(e.target.value ? 'Location channel set' : 'Location channel cleared'); }
        catch (err) { toast(err.message, true); }
      };
    } catch (e) { toast(e.message, true); }
  };
  if ($('chatDelete')) $('chatDelete').onclick = async () => {
    if (!confirm('Delete this chat group? Members lose access; messages are kept for audit.')) return;
    try { await api(`/chat/groups/${gid}`, { method: 'DELETE' }); toast('Group deleted'); S.chatGroup = null; renderMessages(); }
    catch (e) { toast(e.message, true); }
  };
  if ($('chatSend')) {
    if (draft) $('chatBody').value = draft;
    wireAttachInput('chatFiles', 'chatFileNames');
    const send = async () => {
      const files = $('chatFiles') ? $('chatFiles').files : null;
      const typed = $('chatBody').value.trim();
      if (!typed && !(files && files.length)) return;
      const body = typed || msgFilesCaption(files);
      $('chatSend').disabled = true;
      try {
        const replyTo = (S.replyTo && S.replyTo.kind === 'chat') ? S.replyTo.id : undefined;
        const r = await api(`/chat/groups/${gid}/messages`, { method: 'POST', body: JSON.stringify({ body, reply_to: replyTo }) });
        if (files && files.length) { const u = await uploadMsgAttachments(`/chat/groups/${gid}/messages/${r.id}`, files); if (u.err) toast(u.err, true); }
        S.replyTo = null; $('chatBody').value = ''; renderChatGroup();
      } catch (e) { toast(e.message, true); $('chatSend').disabled = false; }
    };
    $('chatSend').onclick = send;
    // Enter does NOT send — it adds a newline. Messages send only on the Send button (owner request).
    mountEmoji('chatBody');
    attachMentionPicker($('chatBody'), (d.reads || []).map(r => ({ id: r.user_id, name: r.name })).filter(u => String(u.id) !== String(me)));
  }
  pollReceipts();
}

// New-group modal: name + member picker. Managers and above also get quick
// "add by location / by role" builders.
async function openNewChatGroup() {
  let recips;
  try { recips = await api('/messages/recipients'); } catch (e) { toast(e.message, true); return; }
  const bulk = MSG_LEADERSHIP.includes(S.user.role) || MSG_MANAGERS.includes(S.user.role);
  const host = $('modalHost');
  const locs = [...new Map(recips.filter(u => u.location).map(u => [String(u.location_id), u.location])).entries()];
  const roles = [...new Set(recips.map(u => u.role))];
  // Same type-ahead recipient picker + chips as the message composer.
  const picked = new Map();
  const byId = new Map(recips.map(u => [u.id, u]));
  const wPrefix = (name, q) => { name = (name || '').toLowerCase(); return name.startsWith(q) || name.split(/\s+/).some(w => w.startsWith(q)); };
  host.innerHTML = `<div class="modal-bg"><div class="modal modal-wide">
    <div class="row-between"><h3 style="margin:0">New chat group</h3><button class="btn sm ghost" id="cgCancel">Cancel</button></div>
    <div class="err" id="cgErr"></div>
    <label class="fld-label">Group name</label><input id="cgName" class="fld" placeholder="e.g. San Jose Servers" />
    ${bulk ? `<div class="cg-bulk"><span class="fld-label" style="margin:0">Quick add:</span>
      <select id="cgLoc"><option value="">— by location —</option>${locs.map(([id, name]) => `<option value="${id}">${esc(shortLoc(name))}</option>`).join('')}</select>
      <select id="cgRole"><option value="">— by role —</option>${roles.slice().sort((a, b) => roleLabel(a).localeCompare(roleLabel(b))).map(r => `<option value="${r}">${esc(roleLabel(r))}</option>`).join('')}</select></div>` : ''}
    <label class="fld-label">Members</label>
    <div id="cgChips" class="recip-chips"></div>
    <input id="cgSearch" class="fld" placeholder="🔍 Type a name to add… (e.g. “Na” → Nam, Nalan)" autocomplete="off" />
    <div id="cgList" class="recip-list hidden"></div>
    <div class="actions" style="margin-top:1rem"><span id="cgCount" style="margin-right:auto;color:var(--muted);font-size:.85rem">0 selected</span><button class="btn" id="cgCreate">Create group</button></div>
  </div></div>`;
  const close = () => host.innerHTML = '';
  const updateCount = () => $('cgCount').textContent = `${picked.size} selected`;
  const drawChips = () => {
    $('cgChips').innerHTML = picked.size
      ? `${[...picked.values()].map(u => `<span class="recip-chip">${esc(u.name)}<button type="button" data-rm="${u.id}" aria-label="Remove">✕</button></span>`).join('')} <button type="button" class="recip-clear" data-clearall>Clear all (${picked.size})</button>`
      : '<span class="recip-empty">No one selected yet — type a name to add.</span>';
    $('cgChips').querySelectorAll('[data-rm]').forEach(b => b.onclick = () => { picked.delete(parseInt(b.dataset.rm, 10)); drawChips(); });
    const clr = $('cgChips').querySelector('[data-clearall]'); if (clr) clr.onclick = () => { picked.clear(); drawChips(); };
    updateCount();
  };
  const drawList = (q) => {
    const list = $('cgList');
    if (!q) { list.classList.add('hidden'); list.innerHTML = ''; return; }
    const m = recips.filter(u => !picked.has(u.id) && wPrefix(u.name, q)).slice(0, 40);
    list.innerHTML = m.length ? m.map(u => `<button type="button" class="recip-item" data-add="${u.id}">${presenceDot(u.id)}${esc(u.name)} <span class="recip-role">${esc(roleLabel(u.role))}${u.location ? ' · ' + esc(shortLoc(u.location)) : ''}</span></button>`).join('') : '<div class="recip-none">No one matches that name.</div>';
    list.classList.remove('hidden');
    list.querySelectorAll('[data-add]').forEach(b => b.onclick = () => { const u = byId.get(parseInt(b.dataset.add, 10)); if (u) picked.set(u.id, u); drawChips(); $('cgSearch').value = ''; drawList(''); $('cgSearch').focus(); });
  };
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
  $('cgCancel').onclick = close;
  $('cgSearch').oninput = () => drawList($('cgSearch').value.trim().toLowerCase());
  drawChips();
  if (bulk) {
    const bulkAdd = (pred) => { recips.forEach(u => { if (pred(u)) picked.set(u.id, u); }); drawChips(); };
    $('cgLoc').onchange = () => { const v = $('cgLoc').value; if (v) bulkAdd(u => String(u.location_id) === v); $('cgLoc').value = ''; };
    $('cgRole').onchange = () => { const v = $('cgRole').value; if (v) bulkAdd(u => u.role === v); $('cgRole').value = ''; };
  }
  $('cgCreate').onclick = async () => {
    const name = $('cgName').value.trim();
    const member_ids = [...picked.keys()];
    if (!name) { $('cgErr').textContent = 'Enter a group name.'; return; }
    if (!member_ids.length) { $('cgErr').textContent = 'Pick at least one member.'; return; }
    try { const r = await api('/chat/groups', { method: 'POST', body: JSON.stringify({ name, member_ids }) }); toast('Group created'); close(); S.chatGroup = r.id; renderMessages(); }
    catch (e) { $('cgErr').textContent = e.message; }
  };
}

async function removeChatMember(gid, uid) {
  if (!confirm('Remove this member from the group?')) return;
  try { await api(`/chat/groups/${gid}/members/${uid}`, { method: 'DELETE' }); toast('Member removed'); renderChatGroup(); }
  catch (e) { toast(e.message, true); }
}

// Add staff to an existing group (creator or leadership). Shows only non-members.
async function openAddChatMembers(gid, existingIds) {
  let recips;
  try { recips = await api('/messages/recipients'); } catch (e) { toast(e.message, true); return; }
  const ex = new Set((existingIds || []).map(String));
  const candidates = recips.filter(u => !ex.has(String(u.id)));
  if (!candidates.length) { toast('Everyone is already in this group.'); return; }
  const bulk = MSG_LEADERSHIP.includes(S.user.role) || MSG_MANAGERS.includes(S.user.role);
  const host = $('modalHost');
  const locs = [...new Map(candidates.filter(u => u.location).map(u => [String(u.location_id), u.location])).entries()];
  const roles = [...new Set(candidates.map(u => u.role))];
  // Type-ahead recipient picker + chips — identical UX to the message composer's
  // "A specific person…": type a letter and a dropdown of matching names appears;
  // click to add one or many as removable chips.
  const picked = new Map();
  const byId = new Map(candidates.map(u => [u.id, u]));
  const wPrefix = (name, q) => { name = (name || '').toLowerCase(); return name.startsWith(q) || name.split(/\s+/).some(w => w.startsWith(q)); };
  host.innerHTML = `<div class="modal-bg"><div class="modal modal-wide">
    <div class="row-between"><h3 style="margin:0">Add members</h3><button class="btn sm ghost" id="amCancel">Cancel</button></div>
    <div class="err" id="amErr"></div>
    ${bulk ? `<div class="cg-bulk"><span class="fld-label" style="margin:0">Quick add:</span>
      <select id="amLoc"><option value="">— by location —</option>${locs.map(([id, name]) => `<option value="${id}">${esc(shortLoc(name))}</option>`).join('')}</select>
      <select id="amRole"><option value="">— by role —</option>${roles.slice().sort((a, b) => roleLabel(a).localeCompare(roleLabel(b))).map(r => `<option value="${r}">${esc(roleLabel(r))}</option>`).join('')}</select></div>` : ''}
    <div id="amChips" class="recip-chips"></div>
    <input id="amSearch" class="fld" placeholder="🔍 Type a name to add… (e.g. “Na” → Nam, Nalan)" autocomplete="off" />
    <div id="amList" class="recip-list hidden"></div>
    <div class="actions" style="margin-top:1rem"><span id="amCount" style="margin-right:auto;color:var(--muted);font-size:.85rem">0 selected</span><button class="btn" id="amAdd">Add to group</button></div>
  </div></div>`;
  const close = () => host.innerHTML = '';
  const updateCount = () => $('amCount').textContent = `${picked.size} selected`;
  const drawChips = () => {
    $('amChips').innerHTML = picked.size
      ? `${[...picked.values()].map(u => `<span class="recip-chip">${esc(u.name)}<button type="button" data-rm="${u.id}" aria-label="Remove">✕</button></span>`).join('')} <button type="button" class="recip-clear" data-clearall>Clear all (${picked.size})</button>`
      : '<span class="recip-empty">No one selected yet — type a name to add.</span>';
    $('amChips').querySelectorAll('[data-rm]').forEach(b => b.onclick = () => { picked.delete(parseInt(b.dataset.rm, 10)); drawChips(); });
    const clr = $('amChips').querySelector('[data-clearall]'); if (clr) clr.onclick = () => { picked.clear(); drawChips(); };
    updateCount();
  };
  const drawList = (q) => {
    const list = $('amList');
    if (!q) { list.classList.add('hidden'); list.innerHTML = ''; return; }
    const m = candidates.filter(u => !picked.has(u.id) && wPrefix(u.name, q)).slice(0, 40);
    list.innerHTML = m.length ? m.map(u => `<button type="button" class="recip-item" data-add="${u.id}">${presenceDot(u.id)}${esc(u.name)} <span class="recip-role">${esc(roleLabel(u.role))}${u.location ? ' · ' + esc(shortLoc(u.location)) : ''}</span></button>`).join('') : '<div class="recip-none">No one matches that name.</div>';
    list.classList.remove('hidden');
    list.querySelectorAll('[data-add]').forEach(b => b.onclick = () => { const u = byId.get(parseInt(b.dataset.add, 10)); if (u) picked.set(u.id, u); drawChips(); $('amSearch').value = ''; drawList(''); $('amSearch').focus(); });
  };
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
  $('amCancel').onclick = close;
  $('amSearch').oninput = () => drawList($('amSearch').value.trim().toLowerCase());
  drawChips();
  if (bulk) {
    const bulkAdd = (pred) => { candidates.forEach(u => { if (pred(u)) picked.set(u.id, u); }); drawChips(); };
    $('amLoc').onchange = () => { const v = $('amLoc').value; if (v) bulkAdd(u => String(u.location_id) === v); $('amLoc').value = ''; };
    $('amRole').onchange = () => { const v = $('amRole').value; if (v) bulkAdd(u => u.role === v); $('amRole').value = ''; };
  }
  $('amAdd').onclick = async () => {
    const member_ids = [...picked.keys()];
    if (!member_ids.length) { $('amErr').textContent = 'Pick at least one person.'; return; }
    try { const r = await api(`/chat/groups/${gid}/members`, { method: 'POST', body: JSON.stringify({ member_ids }) }); toast(`Added ${r.added} member${r.added === 1 ? '' : 's'}`); close(); renderChatGroup(); }
    catch (e) { $('amErr').textContent = e.message; }
  };
}

// ── Central Kitchen module (inventory + distribution hub) ───────────────────
// The CK reuses the Inventory views (Glossary/Stock/Orders/Lots/Vendors/Reports),
// scoped to the Central Kitchen location via invLoc(). Items & vendors added on the
// CK's Glossary/Vendors tabs fan out one-way to every restaurant (handled server-side).
// 'Items' (per-location catalog) was merged into 'Stock' — one tab now shows levels + the catalog
// fields (description/notes). 'Glossary' (the group-wide product dictionary) stays separate.
// Staff / scheduling / tasks / clock for the Central Kitchen live in the unified systems —
// the main Staff Directory and the location's own Staff · Schedule · Day Tasks · Time Clock tabs
// under Locations (the CK is a normal location there), so there's no CK-only staff tab.
const CK_TABS = [['overview', 'Overview'], ['stock', 'Stock'], ['catalog', 'Glossary'], ['labelmaker', '🏷️ Label Maker'], ['storage', 'Storage'],
  ['orders', 'Orders & Reorder'], ['transfers', 'Transfers'], ['lots', 'Lots & Expiry'], ['vendors', 'Vendors'],
  ['reports', 'Reports'], ['distribution', 'Distribution'], ['fulfillment', 'Fulfillment']];
const CK_RENDER = { overview: renderDashboard, glossary: renderGlossary, catalog: renderCatalog, labelmaker: renderLabelMaker, stock: renderStock, storage: renderStorage,
  orders: renderOrders, transfers: renderTransfers, lots: renderLots, vendors: renderVendors, reports: renderReports,
  distribution: renderHubDistribution, fulfillment: renderCkFulfillment };
function renderCkTabs() {
  $('tabs').innerHTML = CK_TABS.map(([k, l]) => `<button data-ck="${k}" class="${S.ckTab === k ? 'active' : ''}">${l}</button>`).join('');
  $('tabs').querySelectorAll('button').forEach(b => b.onclick = () => { S.ckTab = b.dataset.ck; S.hubOrderNo = null; renderCkTabs(); renderCentral(); });
}
async function renderCentral() {
  $('view').innerHTML = '<div class="empty">Loading…</div>';
  // The inventory views need the CK location id (invLoc() falls back to a store without it).
  if (!S.ckLocId) { try { const s = await api('/central/summary'); S.ckLocId = s.location && s.location.id; } catch { /* keep trying */ } }
  if (!CK_TABS.some(t => t[0] === S.ckTab)) { S.ckTab = 'overview'; renderCkTabs(); }   // stale/removed tab → reset
  (CK_RENDER[S.ckTab] || renderDashboard)();
}

// ── Warehouse module (storage & distribution hub) ───────────────────────────
// Mirrors the Central Kitchen's dedicated-section pattern: reuses the Inventory
// views scoped to the warehouse location via invLoc() (which returns S.whLocId
// while S.section==='warehouse'). Unlike the CK there is NO one-way catalog
// fan-out and no production/fulfillment — a warehouse just receives, stores and
// ships/transfers items to any location (manual ship via the scanner/Transfers).
// Warehouse staff/scheduling/tasks/clock live in the unified systems too (see the CK note above) —
// manage them under Locations → this warehouse → Staff · Schedule · Day Tasks · Time Clock.
const WH_TABS = [['overview', 'Overview'], ['stock', 'Stock'], ['catalog', 'Glossary'], ['labelmaker', '🏷️ Label Maker'],
  ['storage', 'Storage'], ['orders', 'Orders & Reorder'], ['transfers', 'Transfers'],
  ['lots', 'Lots & Expiry'], ['vendors', 'Vendors'], ['reports', 'Reports'],
  ['distribution', 'Distribution']];
const WH_RENDER = { overview: renderWhOverview, glossary: renderGlossary, catalog: renderCatalog, labelmaker: renderLabelMaker, stock: renderStock,
  storage: renderStorage, orders: renderOrders, transfers: renderTransfers, lots: renderLots, vendors: renderVendors,
  reports: renderReports, distribution: renderHubDistribution };
function renderWhTabs() {
  const pick = (S.warehouses && S.warehouses.length > 1)
    ? `<select id="whPick" class="wh-pick">${S.warehouses.map(w => `<option value="${w.id}" ${String(w.id) === String(S.whLocId) ? 'selected' : ''}>${esc((w.name || '').replace('Pho Ha Noi — ', ''))}</option>`).join('')}</select>`
    : '';
  $('tabs').innerHTML = pick + WH_TABS.map(([k, l]) => `<button data-wh="${k}" class="${(S.whTab || 'stock') === k ? 'active' : ''}">${l}</button>`).join('');
  if ($('whPick')) $('whPick').onchange = () => { S.whLocId = $('whPick').value; renderWhTabs(); renderWarehouse(); };
  $('tabs').querySelectorAll('button').forEach(b => b.onclick = () => { S.whTab = b.dataset.wh; S.hubOrderNo = null; renderWhTabs(); renderWarehouse(); });
}
async function renderWarehouse() {
  $('view').innerHTML = '<div class="empty">Loading…</div>';
  if (!S.warehouses || !S.warehouses.length) { try { S.warehouses = await api('/inventory/locations?type=warehouse'); } catch { S.warehouses = []; } }
  if (!S.warehouses.length) {
    $('tabs').innerHTML = '';
    $('view').innerHTML = `<div class="overview-hero"><h2>🏬 Warehouse</h2></div><div class="empty">No warehouse set up yet. Open <strong>Locations</strong>, edit a location and set <strong>Type = Warehouse</strong>.</div>`;
    return;
  }
  // Pin the inventory views to the selected warehouse (invLoc() reads S.whLocId).
  if (!S.whLocId || !S.warehouses.some(w => String(w.id) === String(S.whLocId))) S.whLocId = S.warehouses[0].id;
  if (!WH_TABS.some(t => t[0] === S.whTab)) S.whTab = 'stock';
  (WH_RENDER[S.whTab] || renderStock)();
}
async function renderWhOverview() {
  const wh = (S.warehouses || []).find(w => String(w.id) === String(S.whLocId)) || {};
  let items = [];
  try { items = await api(invQ('/')); } catch { /* ignore */ }
  const low = items.filter(i => i.min_quantity && i.quantity <= i.min_quantity).length;
  const value = items.reduce((a, i) => a + (Number(i.quantity) || 0) * (Number(i.unit_cost) || 0), 0);
  const loc = [wh.city, wh.state].filter(Boolean).join(', ');
  $('view').innerHTML = `
    <div class="overview-hero"><h2>🏬 ${esc((wh.name || 'Warehouse').replace('Pho Ha Noi — ', ''))}</h2>
      <p>${esc(loc)}${loc ? ' · ' : ''}storage & distribution hub — receive, store and ship/transfer to any location</p></div>
    <div class="kpis">
      <div class="card"><div class="label">Items stored</div><div class="value">${items.length}</div></div>
      <div class="card"><div class="label">Low stock</div><div class="value ${low ? 'bad' : ''}">${low}</div></div>
      <div class="card"><div class="label">Inventory value</div><div class="value">${money(value)}</div></div>
    </div>
    <div class="section"><h3>Quick actions</h3><div class="quick-grid">
      <button class="quick-card" data-whgo="stock"><span class="q-icon">📦</span><span>Stock & receive</span></button>
      <button class="quick-card" id="whScanBtn"><span class="q-icon">📠</span><span>Scan to receive / ship</span></button>
      <button class="quick-card" data-whgo="transfers"><span class="q-icon">🔁</span><span>Transfers</span></button>
      <button class="quick-card" data-whgo="orders"><span class="q-icon">🛒</span><span>Orders & Reorder</span></button>
    </div></div>`;
  $('view').querySelectorAll('[data-whgo]').forEach(b => b.onclick = () => { S.whTab = b.dataset.whgo; renderWhTabs(); renderWarehouse(); });
  if ($('whScanBtn') && typeof openScanner === 'function') $('whScanBtn').onclick = () => openScanner();
}

async function renderCkOverview() {
  const d = await api('/central/summary');
  $('view').innerHTML = `
    <div class="overview-hero"><h2>🏭 Central Kitchen</h2><p>${esc(d.location ? d.location.city + ', ' + d.location.state : '')} · production & supply hub for all locations</p></div>
    <div class="kpis">
      <div class="card"><div class="label">Products</div><div class="value">${d.products}</div></div>
      <div class="card"><div class="label">Low stock</div><div class="value ${d.low_stock ? 'bad' : ''}">${d.low_stock}</div></div>
      <div class="card"><div class="label">Stores requesting today</div><div class="value">${d.pending_stores}</div></div>
      <div class="card"><div class="label">Batches produced today</div><div class="value">${d.produced_today}</div></div>
      <div class="card"><div class="label">CK staff</div><div class="value">${d.staff}</div></div>
      <div class="card"><div class="label">Open tasks</div><div class="value ${d.open_tasks ? 'warn' : ''}">${d.open_tasks}</div></div>
    </div>
    <div class="section"><h3>What the Central Kitchen does</h3>
      <div class="quick-grid">
        <button class="quick-card" data-ckgo="demand"><span class="q-icon">📥</span><span>Demand aggregation</span></button>
        <button class="quick-card" data-ckgo="production"><span class="q-icon">🍲</span><span>Batch production</span></button>
        <button class="quick-card" data-ckgo="recipes"><span class="q-icon">📖</span><span>Master recipes</span></button>
        <button class="quick-card" data-ckgo="fulfillment"><span class="q-icon">🚚</span><span>Fulfillment</span></button>
        <button class="quick-card" data-ckgo="staff"><span class="q-icon">👥</span><span>CK staff & clock</span></button>
      </div></div>`;
  $('view').querySelectorAll('[data-ckgo]').forEach(b => b.onclick = () => { S.ckTab = b.dataset.ckgo; renderCkTabs(); renderCentral(); });
}

async function renderCkDemand() {
  const d = await api('/central/demand');
  const max = Math.max(1, ...d.products.map(p => p.total_requested));
  $('view').innerHTML = `
    <div class="row-between"><h2 class="page">Demand Aggregation <span style="font-weight:400;color:var(--muted);font-size:.9rem">— ${d.date}, all stores</span></h2>
      <button class="btn sm" id="ckGenReq" title="Rebuild today's requests from each store's recent sales">⚡ Generate from sales</button></div>
    <div class="table-wrap"><table><thead><tr><th>Product</th><th class="num">Requested</th><th class="num">Stores</th><th class="num">On hand</th><th class="num">Safety</th><th style="width:26%">Demand</th></tr></thead><tbody>
      ${d.products.map(p => `<tr class="ck-demand-row" data-pid="${p.id}">
        <td><strong>${esc(p.name)}</strong></td>
        <td class="num"><strong>${numf(p.total_requested)}</strong> ${esc(p.unit)}</td>
        <td class="num">${p.store_count}</td>
        <td class="num ${p.on_hand < p.safety_stock ? 'ck-low' : ''}">${numf(p.on_hand)}</td>
        <td class="num">${numf(p.safety_stock)}</td>
        <td><div style="background:var(--gold-soft);border-radius:6px;height:14px"><div style="background:var(--gold);height:14px;border-radius:6px;width:${(p.total_requested / max * 100).toFixed(0)}%"></div></div></td>
      </tr>
      <tr class="ck-stores hidden" data-for="${p.id}"><td colspan="6" style="background:var(--bg)"><div class="ck-store-chips">${p.by_store.length ? p.by_store.map(s => `<span class="chip">${esc(shortLoc(s.location))}: <strong>${numf(s.quantity)}</strong></span>`).join('') : '<span style="color:var(--muted)">No store requests</span>'}</div></td></tr>`).join('')}
    </tbody></table></div>
    <p class="sub" style="color:var(--muted);margin-top:.6rem">Click a product to see the per-store breakdown. <strong>Generate from sales</strong> rebuilds today's requests from each store's 7-day average covers.</p>`;
  $('view').querySelectorAll('.ck-demand-row').forEach(r => r.onclick = () => { const t = $('view').querySelector(`.ck-stores[data-for="${r.dataset.pid}"]`); t.classList.toggle('hidden'); });
  $('ckGenReq').onclick = async () => {
    try { const r = await api('/central/generate-requests', { method: 'POST', body: '{}' }); toast(`Generated ${r.generated} requests across ${r.stores} stores`); renderCentral(); }
    catch (e) { toast(e.message, true); }
  };
}

async function renderCkProduction() {
  const [plan, runs] = await Promise.all([api('/central/batch-plan'), api('/central/production')]);
  const toProduce = plan.sheets.filter(s => s.batches > 0);
  $('view').innerHTML = `
    <h2 class="page">Production <span style="font-weight:400;color:var(--muted);font-size:.9rem">— batch planning, scaling & yield</span></h2>
    ${plan.alerts.length ? `<div class="ck-alert"><strong>⚠ ${plan.alerts.length} safety-stock alert${plan.alerts.length > 1 ? 's' : ''}:</strong> ${plan.alerts.map(a => `${esc(a.name)} (${numf(a.on_hand)}/${numf(a.safety_stock)} ${esc(a.unit)})`).join(' · ')}</div>` : ''}
    <div class="section"><h3>Production batch sheets</h3>
      ${toProduce.length ? toProduce.map(s => `
        <div class="ck-sheet">
          <div class="ck-sheet-head">
            <div><strong>${esc(s.name)}</strong> ${s.low_stock ? '<span class="badge low">low</span>' : ''}
              <div class="sub" style="color:var(--muted)">Demand ${numf(s.demand)} · on hand ${numf(s.on_hand)} · safety ${numf(s.safety_stock)} ${esc(s.unit)}</div></div>
            <button class="btn sm" data-produce="${s.product_id}" data-batches="${s.batches}" data-name="${esc(s.name)}">Record production</button>
          </div>
          <div class="ck-sheet-stats">
            <div><span>Batches</span><strong>${s.batches}</strong></div>
            <div><span>Gross output</span><strong>${numf(s.gross_output)} ${esc(s.unit)}</strong></div>
            <div><span>Usable (after ${(s.shrinkage_pct * 100).toFixed(0)}% shrink)</span><strong>${numf(s.usable_output)} ${esc(s.unit)}</strong></div>
            <div><span>Yield loss</span><strong>${numf(s.shrinkage_loss)} ${esc(s.unit)}</strong></div>
            <div><span>Est. cost</span><strong>${money(s.est_cost)}</strong></div>
          </div>
          <div class="table-wrap" style="margin-top:.6rem"><table><thead><tr><th>Ingredient (scaled ×${s.batches})</th><th class="num">Per batch</th><th class="num">Total</th><th class="num">Cost</th></tr></thead><tbody>
            ${s.ingredients.map(i => `<tr><td>${esc(i.item_name)}</td><td class="num">${numf(i.per_batch)}</td><td class="num"><strong>${numf(i.total)}</strong></td><td class="num">${money(i.cost)}</td></tr>`).join('')}
          </tbody></table></div>
        </div>`).join('') : '<div class="empty">Nothing to produce — all products meet demand and safety stock.</div>'}
    </div>
    <div class="section"><h3>Recent production runs</h3>
      <div class="table-wrap"><table><thead><tr><th>When</th><th>Product</th><th class="num">Batches</th><th class="num">Output</th><th class="num">Yield loss</th><th>By</th></tr></thead><tbody>
        ${runs.length ? runs.map(r => `<tr><td class="mono">${esc((r.produced_at || '').slice(0, 16))}</td><td>${esc(r.product_name)}</td><td class="num">${numf(r.batches)}</td><td class="num">${numf(r.actual_output)} ${esc(r.unit)}</td><td class="num">${numf(r.shrinkage_loss)}</td><td>${esc(r.produced_by_name || '—')}</td></tr>`).join('') : '<tr><td colspan="6" class="empty">No production runs yet.</td></tr>'}
      </tbody></table></div></div>`;
  $('view').querySelectorAll('[data-produce]').forEach(b => b.onclick = () => modal(`Record production — ${b.dataset.name}`, [
    { key: 'batches', label: 'Batches produced', type: 'number', value: b.dataset.batches },
    { key: 'actual_output', label: 'Actual usable output (blank = expected)', type: 'number' },
    { key: 'reason', label: 'Reason / note (for audit)' },
  ], async (v) => { const r = await api('/central/production', { method: 'POST', body: JSON.stringify({ product_id: b.dataset.produce, ...v }) }); toast(`Produced ${numf(r.produced)} units`); renderCentral(); }, 'Record'));
}

// Shared by the Central Kitchen AND every Warehouse (both are fulfilment hubs). Reads the current
// hub from invLoc()/invName() and scopes the order queue + stock to it via source_location_id.
// Badge for an order's overall status label, and for a line's approval decision.
function orderStatusChip(label) {
  const m = { 'New Order': 'gold', 'Approved': 'ok', 'Partially Approved': 'gold', 'Holding': 'gray', 'Rejected': 'out', 'Ready to ship': 'gold', 'Loaded': 'blue', 'Partially Loaded': 'gold', 'Ready to pick up': 'blue', 'Shipped': 'blue', 'Partially Shipped': 'gold', 'In Transit': 'blue', 'Received': 'ok', 'Partially Received': 'gold', 'Cancelled': 'out' };
  return `<span class="badge ${m[label] || 'gray'}">${esc(label)}</span>`;
}
// An item's own true-status chip: Ready to ship → Loaded/Ready to pick up → Shipped → Received (server-computed stage_label).
function lineStageChip(label) {
  const m = { 'Ready to ship': 'gold', 'Loaded': 'blue', 'Ready to pick up': 'blue', 'Shipped': 'blue', 'Received': 'ok', 'Cancelled': 'out', 'Rejected': 'out' };
  return `<span class="badge ${m[label] || 'gray'}">${esc(label || '')}</span>`;
}
// The next-step action label for an order at a given stage (board hint + detail button).
function hubNextAction(stage) {
  return { new: 'Ship', approved: 'Ship', loaded: 'Ready to deliver', in_transit: 'Delivering' }[stage] || 'View';
}

async function renderHubDistribution() {
  if (S.hubOrderNo) return renderHubOrderDetail(S.hubOrderNo);
  const hubId = invLoc();
  const hubName = invName();
  const q = 'source_location_id=' + hubId;
  const [board, stock] = await Promise.all([api('/distribution/hub-orders?' + q), api('/distribution/ck-stock?' + q)]);
  const orders = board.orders || [];
  // An order stays active while it has unresolved held items, even after its approved part delivered.
  const done = (o) => ['delivered', 'cancelled', 'rejected'].includes(o.stage) && !o.held;
  const active = orders.filter(o => !done(o));
  const recent = orders.filter(o => done(o)).slice(0, 12);
  const lowCount = stock.items.filter(i => i.low).length;
  const rowAction = (o) => hubNextAction(o.stage);
  const orderRow = (o, isActive) => `<tr class="hub-ord" data-open="${esc(o.order_no)}" style="cursor:pointer">
    <td class="mono">${esc(o.order_no)}</td><td><strong>${esc(shortLoc(o.store_name))}</strong></td><td>${priorityBadge(o.priority)}</td>
    <td class="mono">${esc((o.created_at || '').slice(0, 10))}</td>
    <td class="num">${o.items}${o.rejected ? ` <span class="muted" title="${o.rejected} rejected">✗${o.rejected}</span>` : ''}${o.held ? ` <span class="muted" title="${o.held} held">⏸${o.held}</span>` : ''}</td>
    <td>${orderStatusChip(o.status_label)}${o.held ? ` <span class="badge gold" title="${o.held} item(s) on hold — resolve them">⏸${o.held} held</span>` : ''}${o.cancel_requested ? ' <span class="badge gold">⏳ cancel req</span>' : ''}</td>
    <td><div class="actions-cell">${isActive ? `<button class="btn sm${o.stage === 'new' || o.held ? '' : ' ghost'}" data-open="${esc(o.order_no)}">${rowAction(o)} →</button>` : `<button class="btn sm ghost" data-open="${esc(o.order_no)}">View</button>`}</div></td></tr>`;
  $('view').innerHTML = `
    <h2 class="page">Distribution <span style="font-weight:400;color:var(--muted);font-size:.9rem">— ${esc(hubName)} → the stores</span></h2>
    <p class="sub" style="color:var(--muted);margin-top:-.3rem">One row per order, ranked by priority then oldest. Every order is <strong>ready to ship</strong> — click one to ship it (scan items onto the truck), then dispatch and deliver.</p>
    <div class="section"><h3>Incoming store orders ${active.length ? `<span class="badge gold">${active.length} open</span>` : ''}</h3>
      ${active.length ? `<div class="table-wrap"><table><thead><tr><th>Order #</th><th>Store</th><th>Priority</th><th>Date</th><th class="num">Items</th><th>Status</th><th>Action</th></tr></thead><tbody>
        ${active.map(o => orderRow(o, true)).join('')}
      </tbody></table></div>` : '<div class="empty">No open store orders.</div>'}
    </div>
    <div class="section"><div class="row-between"><h3>On-hand stock ${lowCount ? `<span class="badge low">${lowCount} low</span>` : ''}</h3></div>
      <div class="table-wrap"><table><thead><tr><th>Item</th><th class="num">On hand</th><th class="num">Reserved</th><th class="num">Free</th><th class="num">Min</th><th>Offered to stores</th></tr></thead><tbody>
        ${stock.items.map(i => `<tr><td>${esc(i.item_name)}${i.low ? ' <span class="badge low">low</span>' : ''}</td><td class="num">${numf(i.quantity)} ${esc(i.unit)}</td><td class="num">${i.reserved > 0 ? numf(i.reserved) : '—'}</td><td class="num"><strong>${numf(i.free)}</strong></td><td class="num">${numf(i.min_quantity)}</td>
          <td><button class="btn sm ${i.distributable ? '' : 'ghost'}" data-dist-toggle="${i.id}" data-on="${i.distributable}">${i.distributable ? '✓ Offered' : 'Withheld'}</button></td></tr>`).join('')}
      </tbody></table></div>
      <p class="sub" style="color:var(--muted);margin:.4rem 0 0">This hub restocks itself from vendors on its own <strong>Orders & Reorder</strong> tab. <strong>Reserved</strong> = already promised to open store orders; <strong>Free</strong> = free to promise.</p>
    </div>
    ${recent.length ? `<div class="section"><h3>Recently settled</h3><div class="table-wrap"><table><thead><tr><th>Order #</th><th>Store</th><th>Priority</th><th>Date</th><th class="num">Items</th><th>Status</th><th></th></tr></thead><tbody>
      ${recent.map(o => orderRow(o, false)).join('')}
    </tbody></table></div></div>` : ''}`;
  $('view').querySelectorAll('[data-open]').forEach(b => b.onclick = (e) => { e.stopPropagation(); S.hubOrderNo = b.dataset.open; renderHubDistribution(); });
  $('view').querySelectorAll('[data-dist-toggle]').forEach(b => b.onclick = async (e) => {
    e.stopPropagation();
    try { await api('/distribution/ck-stock/' + b.dataset.distToggle, { method: 'PUT', body: JSON.stringify({ distributable: b.dataset.on === '1' ? 0 : 1 }) }); invRefresh(); }
    catch (err) { toast(err.message, true); }
  });
}

// One order's detail page — its items + the order's next stage action (Scan to load / Load → Mark in
// transit → Mark delivered). Orders are Ready to ship, so there's no review/approve step here.
async function renderHubOrderDetail(orderNo) {
  let d;
  try { d = await api('/distribution/hub-orders/' + encodeURIComponent(orderNo)); }
  catch (e) { toast(e.message, true); S.hubOrderNo = null; return renderHubDistribution(); }
  const h = d.header, lines = d.lines;
  const storeName = d.store ? shortLoc(d.store.name) : '';
  const back = () => { S.hubOrderNo = null; renderHubDistribution(); };
  const statusRow = (l) => {
    const vendorOnly = !(l.ck_qty > 0.0005);
    const lineStat = vendorOnly ? '<span class="badge gray">vendor only</span>'
      : l.approval === 'rejected' ? '<span class="badge out">rejected</span>'
      : l.approval === 'held' ? '<span class="badge gold">held</span>'
      : lineStageChip(l.stage_label || 'Ready to ship');
    const shippedCol = l.shipped_qty > 0.0005 ? numf(l.shipped_qty) : '—';
    // The store can still request cancellation of a shipped line; the hub recalls or declines.
    const acts = (l.status === 'shipped' && l.cancel_requested)
      ? `<button class="btn sm ghost danger" data-drecall="${l.id}" data-item="${esc(l.item_name)}">Recall</button><button class="btn sm ghost" data-ddecline="${l.id}" data-item="${esc(l.item_name)}">Decline</button>` : '';
    return `<tr><td>${esc(l.item_name)}</td><td class="num">${numf(l.requested_qty)} ${esc(l.unit)}</td><td class="num">${l.ck_qty > 0 ? numf(l.ck_qty) : '—'}</td><td class="num">${shippedCol}</td><td>${lineStat}${l.cancel_requested ? ' <span class="badge gold">⏳ cancel req</span>' : ''}</td><td><div class="actions-cell">${acts}</div></td></tr>`;
  };
  // Per-item states drive which actions are offered — an order can ship in several trips, so loading,
  // dispatching and delivering can all be relevant at once.
  const hubLn = lines.filter(l => l.ck_qty > 0.0005 && l.approval === 'approved' && l.status !== 'cancelled');
  const anyReady = hubLn.some(l => l.status === 'requested' || l.status === 'approved');
  const anyLoaded = hubLn.some(l => l.status === 'shipped' && !l.dispatched);
  const anyInTransit = hubLn.some(l => l.status === 'shipped' && l.dispatched);
  const pickup = !!h.pickup;                                  // whole-order pickup (collected at the CK)
  const anyReadyPickup = pickup && hubLn.some(l => l.status === 'shipped');   // scanned, awaiting Mark Received
  // Pickup orders use the pickup actions (scan → Mark Received); a fresh order can start EITHER a load
  // (delivery) or a pickup. Once it's a pickup there's no dispatch/deliver.
  const actions = pickup
    ? `${anyReady ? `<button class="btn ghost" id="odPickScan">🛍️ Scan to pick up</button>` : ''}${anyReadyPickup ? `<button class="btn" id="odPickRecv">✅ Mark Received</button>` : ''}`
    : `${anyReady ? `<button class="btn ghost" id="odScanLoad">📠 Scan to load</button><button class="btn ghost" id="odLoad">Load on-hand</button><button class="btn ghost" id="odPickScan">🛍️ Scan to pick up</button>` : ''}${anyLoaded ? `<button class="btn" id="odDispatch">🚚 Start delivery</button>` : ''}${anyInTransit ? `<button class="btn" id="odDeliver">Mark delivered</button>` : ''}`;
  $('view').innerHTML = `
    <div class="row-between"><div><button class="btn ghost sm" id="odBack">← All orders</button>
      <h2 class="page" style="display:inline-block;margin:0 0 0 .5rem">Order ${esc(h.order_no)}${pickup ? ' <span class="badge blue">🛍️ Pickup</span>' : ''}</h2></div>
      <div style="display:flex;gap:.4rem;flex-wrap:wrap;justify-content:flex-end">${actions}</div></div>
    <p class="sub" style="color:var(--muted)">${esc(storeName)} &nbsp;·&nbsp; ${priorityBadge(h.priority)} &nbsp;·&nbsp; ${orderStatusChip(d.status_label)} &nbsp;·&nbsp; ${esc((h.created_at || '').slice(0, 16))}${h.requested_by_name ? ' · by ' + esc(h.requested_by_name) : ''}${d.driver ? ' · driver ' + esc(d.driver) : ''}</p>
    <p class="sub" style="color:var(--muted);margin-top:-.3rem;font-size:.82rem">${pickup
      ? 'Pickup order — scan the items the store is collecting, then tap <strong>Mark Received</strong> to hand them over (lands in the store’s inventory, no second scan there). Un-picked items roll over at the 9 PM close.'
      : 'Items ship in any number of trips — scan what’s on hand onto the truck, start delivery, and the leftovers stay <strong>Ready to ship</strong> for the next trip. Or use <strong>🛍️ Scan to pick up</strong> if the store is collecting at the CK. Un-shipped items roll over at the 9 PM close.'}</p>
    <div class="table-wrap"><table><thead><tr><th>Item</th><th class="num">Ordered</th><th class="num">From hub</th><th class="num">${pickup ? 'Picked' : 'Shipped'}</th><th>Item status</th><th>Actions</th></tr></thead><tbody>
      ${lines.map(statusRow).join('')}
    </tbody></table></div>`;
  $('odBack').onclick = back;
  const stageAct = (path, title, note, yes, okMsg) => confirmModal(title, note, yes, async () => { const r = await api('/distribution/hub-orders/' + encodeURIComponent(orderNo) + '/' + path, { method: 'POST', body: '{}' }); toast(okMsg(r)); renderHubOrderDetail(orderNo); });
  if ($('odScanLoad')) $('odScanLoad').onclick = () => openScanner({ mode: 'ship', shipStore: { id: d.store.id, name: d.store.name }, onClose: () => renderHubOrderDetail(orderNo) });
  if ($('odPickScan')) $('odPickScan').onclick = () => openScanner({ mode: 'pickup', shipStore: { id: d.store.id, name: d.store.name }, onClose: () => renderHubOrderDetail(orderNo) });
  if ($('odPickRecv')) $('odPickRecv').onclick = () => stageAct('pickup-receive', 'Mark received (picked up)?', `This hands the scanned items to <strong>${esc(storeName)}</strong> — they land in the store's inventory and are marked <strong>Received</strong> right now, no second scan there. Items not yet scanned stay open.`, 'Mark Received', (r) => `Picked up — ${r.received} item${r.received === 1 ? '' : 's'} received`);
  if ($('odLoad')) $('odLoad').onclick = () => stageAct('load', 'Load on-hand items onto the truck?', `This loads every item <strong>${esc(invName())}</strong> has enough of right now and deducts it from on-hand. Items it's short on stay <strong>Ready to ship</strong> for a later trip — or use <strong>📠 Scan to load</strong> to scan and adjust quantities.`, 'Load on-hand', (r) => `Loaded ${r.loaded} item${r.loaded === 1 ? '' : 's'}${r.short ? ` · ${r.short} left (short on stock)` : ''}`);
  if ($('odDispatch')) $('odDispatch').onclick = () => stageAct('dispatch', 'Start delivery?', `A driver takes the <strong>loaded</strong> items out now (status → <strong>In transit</strong>). Items not yet loaded stay for the next trip. The store is notified.`, 'Start delivery', (r) => `In transit — ${r.dispatched} item${r.dispatched === 1 ? '' : 's'} delivering`);
  if ($('odDeliver')) $('odDeliver').onclick = () => stageAct('deliver', 'Mark delivered?', `This lands the in-transit items into <strong>${esc(storeName)}</strong>'s inventory and marks them received.`, 'Mark delivered', (r) => `Delivered — ${r.received} item${r.received === 1 ? '' : 's'} received`);
  $('view').querySelectorAll('[data-drecall]').forEach(b => b.onclick = () => confirmModal(`Recall ${b.dataset.item || 'this item'}?`,
    `This recalls the in-transit stock back to this hub and <strong>cancels</strong> the line (plus any linked vendor order). The stock returns to your on-hand.`, 'Recall & cancel',
    async () => { const r = await api('/distribution/orders/' + b.dataset.drecall + '/resolve-cancel', { method: 'POST', body: JSON.stringify({ action: 'recall' }) }); toast(`Recalled — ${numf(r.returned)} back in stock`); renderHubOrderDetail(orderNo); }));
  $('view').querySelectorAll('[data-ddecline]').forEach(b => b.onclick = () => confirmModal(`Decline cancellation of ${b.dataset.item || 'this item'}?`,
    `The shipment stands — the store will be told to receive it as normal.`, 'Decline request',
    async () => { await api('/distribution/orders/' + b.dataset.ddecline + '/resolve-cancel', { method: 'POST', body: JSON.stringify({ action: 'decline' }) }); toast('Request declined'); renderHubOrderDetail(orderNo); }));
}

// 🚛 Distribution (left-menu section) — for Central Kitchen / Warehouse staff. Lists the orders this
// hub needs to ship (all "ready to ship" — no review step), priority-first. Tap an order (or its
// 📤 Ship button) to open the scanner in Shipping mode with that store already picked, OR open the
// scanner and use its own 📤 Shipping button to pick an order. Two ways in, same scan-to-ship flow.
async function renderDistribution() {
  const hubBased = S.myLocType === 'central_kitchen' || S.myLocType === 'warehouse';
  let hubList = [];
  try { hubList = (await api('/distribution/hubs')).hubs || []; } catch { hubList = []; }
  // A hub-based staffer ships from their OWN hub; leadership defaults to the CK and can switch hubs.
  if (hubBased && !myCap('central')) S.distHubId = S.user.location_id;
  if (!S.distHubId) S.distHubId = hubBased ? S.user.location_id : (S.ckLocId || (hubList[0] && hubList[0].id) || null);
  if (!S.distHubId) { $('view').innerHTML = '<div class="empty">No Central Kitchen or Warehouse is set up to ship from.</div>'; return; }
  const hub = hubList.find(h => String(h.id) === String(S.distHubId)) || { id: S.distHubId, name: invName() };

  let orders = [];
  try { orders = (await api('/distribution/hub-orders?source_location_id=' + S.distHubId)).orders || []; }
  catch (e) { $('view').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  const open = orders.filter(o => !['delivered', 'cancelled', 'rejected'].includes(o.stage));

  const hubPicker = (myCap('central') && hubList.length > 1)
    ? `<select id="distHub" class="loc-select">${hubList.map(h => `<option value="${h.id}"${String(h.id) === String(S.distHubId) ? ' selected' : ''}>${esc(shortLoc(h.name))}</option>`).join('')}</select>` : '';
  const row = (o) => `<tr class="hub-ord" data-ship="${o.store_id}" data-store="${esc(o.store_name)}" style="cursor:pointer">
    <td class="mono">${esc(o.order_no)}</td><td><strong>${esc(shortLoc(o.store_name))}</strong></td>
    <td>${priorityBadge(o.priority)}</td><td class="num">${o.items}</td><td>${orderStatusChip(o.status_label)}</td>
    <td><div class="actions-cell"><button class="btn sm" data-ship="${o.store_id}" data-store="${esc(o.store_name)}">📤 Ship →</button></div></td></tr>`;

  $('view').innerHTML = `
    <div class="row-between"><h2 class="page">🚛 Distribution <span style="font-weight:400;color:var(--muted);font-size:.9rem">— ship store orders from ${esc(shortLoc(hub.name))}</span></h2>
      <div style="display:flex;gap:.5rem;align-items:center">${hubPicker}<button class="btn" id="distScan">📠 Open scanner</button></div></div>
    <p class="sub" style="color:var(--muted);margin-top:-.3rem">Every order here is <strong>ready to ship</strong>. Tap an order to open the scanner and scan items onto the truck — or open the scanner and use its <strong>📤 Shipping</strong> button.</p>
    <div class="section"><h3>Orders to ship ${open.length ? `<span class="badge gold">${open.length}</span>` : ''}</h3>
      ${open.length
        ? `<div class="table-wrap"><table><thead><tr><th>Order #</th><th>Store</th><th>Priority</th><th class="num">Items</th><th>Status</th><th>Action</th></tr></thead><tbody>${open.map(row).join('')}</tbody></table></div>`
        : '<div class="empty">No orders waiting to ship. 🎉</div>'}
    </div>`;

  const openShip = (storeId, storeName) => openScanner({ mode: 'ship', shipStore: { id: storeId, name: storeName }, onClose: renderDistribution });
  $('view').querySelectorAll('[data-ship]').forEach(b => b.onclick = (e) => { e.stopPropagation(); openShip(b.dataset.ship, b.dataset.store); });
  if ($('distScan')) $('distScan').onclick = () => openScanner({ onClose: renderDistribution });
  if ($('distHub')) $('distHub').onchange = (e) => { S.distHubId = e.target.value; renderDistribution(); };
}

async function renderCkRecipes() {
  const products = await api('/central/products');
  $('view').innerHTML = `
    <div class="row-between"><h2 class="page">Master Recipes <span style="font-weight:400;color:var(--muted);font-size:.9rem">— batch yield, shrinkage & ingredients</span></h2>
      <button class="btn sm" id="ckAddProd">+ Add product</button></div>
    <p class="sub" style="color:var(--muted);margin-top:-.3rem">Edit each product's batch yield, shrinkage and safety stock, and the ingredients consumed per batch. These drive batch scaling, yield/loss and cost across the module.</p>
    <div class="table-wrap"><table><thead><tr>
      <th>Product</th><th class="num">Batch yield</th><th class="num">Shrink</th><th class="num">Usable / batch</th>
      <th class="num">Safety</th><th class="num">On hand</th><th class="num">Batch cost</th><th class="num">Ingredients</th><th></th>
    </tr></thead><tbody>
      ${products.map(p => `<tr>
        <td><strong>${esc(p.name)}</strong> <span style="color:var(--muted)">${esc(p.unit)}</span></td>
        <td class="num">${numf(p.batch_yield)}</td>
        <td class="num">${(p.shrinkage_pct * 100).toFixed(0)}%</td>
        <td class="num">${numf(p.usable_per_batch)}</td>
        <td class="num">${numf(p.safety_stock)}</td>
        <td class="num ${p.on_hand < p.safety_stock ? 'ck-low' : ''}">${numf(p.on_hand)}</td>
        <td class="num">${money(p.batch_cost)}</td>
        <td class="num">${p.ingredients.length}</td>
        <td><div class="row-actions"><button class="btn sm ghost" data-editprod="${p.id}">Edit</button><button class="btn sm" data-editrec="${p.id}">Recipe</button></div></td>
      </tr>`).join('')}
    </tbody></table></div>`;
  const byId = (id) => products.find(p => p.id == id);
  $('ckAddProd').onclick = () => ckProductModal(null);
  $('view').querySelectorAll('[data-editprod]').forEach(b => b.onclick = () => ckProductModal(byId(b.dataset.editprod)));
  $('view').querySelectorAll('[data-editrec]').forEach(b => b.onclick = () => ckRecipeModal(byId(b.dataset.editrec)));
}

function ckProductModal(p) {
  const isNew = !p;
  modal(isNew ? 'Add CK product' : `Edit — ${p.name}`, [
    { key: 'name', label: 'Product name', value: p ? p.name : '' },
    { key: 'unit', label: 'Unit (gal, lb, each, bottle…)', value: p ? p.unit : 'each' },
    { key: 'batch_yield', label: 'Batch yield (gross output per batch)', type: 'number', step: '0.1', value: p ? p.batch_yield : 0 },
    { key: 'shrinkage_pct', label: 'Shrinkage (0–0.9, e.g. 0.06 = 6%)', type: 'number', step: '0.01', value: p ? p.shrinkage_pct : 0 },
    { key: 'safety_stock', label: 'Safety stock', type: 'number', value: p ? p.safety_stock : 0 },
    { key: 'on_hand', label: 'On hand', type: 'number', value: p ? p.on_hand : 0 },
    { key: 'reason', label: 'Reason / note (for audit)' },
  ], async (v) => {
    if (isNew) { await api('/central/products', { method: 'POST', body: JSON.stringify(v) }); toast('Product added — add its recipe next'); }
    else { await api('/central/products/' + p.id, { method: 'PUT', body: JSON.stringify(v) }); toast('Product updated'); }
    renderCentral();
  }, isNew ? 'Add' : 'Save');
}

async function ckRecipeModal(p) {
  const ingredients = await api('/central/ingredients');
  let list = p.ingredients.map(i => ({ item_name: i.item_name, quantity: i.quantity }));
  let reasonVal = '';   // preserved across the modal's re-renders when ingredients change
  const host = $('modalHost');
  const render = () => {
    host.innerHTML = `<div class="modal-bg"><div class="modal" style="max-width:560px"><h3>Recipe — ${esc(p.name)}</h3><div class="err" id="mErr"></div>
      <p class="sub" style="color:var(--muted);margin-top:0">Ingredients consumed <strong>per batch</strong> (one batch yields ${numf(p.batch_yield)} ${esc(p.unit)}).</p>
      <div class="table-wrap"><table><tbody>
        ${list.length ? list.map((i, idx) => `<tr><td>${esc(i.item_name)}</td><td class="num">${numf(i.quantity)}</td><td style="width:1%"><button class="btn sm ghost" data-rm="${idx}">✕</button></td></tr>`).join('') : '<tr><td colspan="3" class="empty">No ingredients yet.</td></tr>'}
      </tbody></table></div>
      <div class="ck-rec-add"><select id="ckIng">${ingredients.map(i => `<option value="${esc(i.item_name)}">${esc(i.item_name)} · ${money(i.avg_cost)}</option>`).join('')}</select>
        <input id="ckQty" type="number" step="0.01" min="0" placeholder="Qty / batch"><button class="btn ghost" id="ckAddIng">+ Add</button></div>
      <label>Reason / note (for audit)</label><input id="ckReason" placeholder="why the recipe changed" value="${esc(reasonVal)}" />
      <div class="actions"><button class="btn ghost" id="mCancel">Cancel</button><button class="btn" id="mOk">Save recipe</button></div>
    </div></div>`;
    const close = () => host.innerHTML = '';
    $('mCancel').onclick = close;
    host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
    $('ckReason').oninput = (e) => { reasonVal = e.target.value; };
    host.querySelectorAll('[data-rm]').forEach(b => b.onclick = () => { list.splice(+b.dataset.rm, 1); render(); });
    $('ckAddIng').onclick = () => {
      const name = $('ckIng').value, q = parseFloat($('ckQty').value);
      if (!name || !(q > 0)) { toast('Pick an ingredient and a quantity', true); return; }
      const ex = list.find(x => x.item_name === name);
      if (ex) ex.quantity += q; else list.push({ item_name: name, quantity: q });
      render();
    };
    $('mOk').onclick = async () => {
      try { await api('/central/products/' + p.id + '/recipe', { method: 'PUT', body: JSON.stringify({ ingredients: list, reason: reasonVal.trim() }) }); toast('Recipe saved'); close(); renderCentral(); }
      catch (e) { $('mErr').textContent = e.message; }
    };
  };
  render();
}

async function renderCkFulfillment() {
  const d = await api('/central/fulfillment');
  $('view').innerHTML = `
    <h2 class="page">Fulfillment & Logistics <span style="font-weight:400;color:var(--muted);font-size:.9rem">— ${d.date}</span></h2>
    <p class="sub" style="color:var(--muted);margin-top:-.3rem">Fulfilling a store deducts Central Kitchen on-hand and delivers the stock into that store's own inventory (a logged <em>in</em> transfer).</p>
    <div class="section"><h3>Consolidated pick list</h3>
      <div class="table-wrap"><table><thead><tr><th>Product</th><th class="num">Total to pick</th></tr></thead><tbody>
        ${d.pick_list.map(p => `<tr><td><strong>${esc(p.product)}</strong></td><td class="num">${numf(p.quantity)} ${esc(p.unit)}</td></tr>`).join('')}
      </tbody></table></div></div>
    <div class="section"><h3>Delivery manifests</h3>
      ${d.manifests.map(m => `<div class="ck-manifest"><div class="ck-manifest-head">🚚 ${esc(m.route)} route <span class="badge gray">${m.stops.length} stop${m.stops.length > 1 ? 's' : ''}</span></div>
        <div class="ck-manifest-stops">${m.stops.map(s => `${esc(s.short)} (${s.lines.length} items)`).join(' → ')}</div></div>`).join('')}
    </div>
    <div class="section"><h3>Packing slips by store</h3>
      <div class="ck-slips">${d.stores.map(s => `<div class="ck-slip">
        <div class="ck-slip-head"><strong>${esc(s.short)}</strong> ${s.status === 'fulfilled' ? '<span class="badge ok">fulfilled</span>' : `<button class="btn sm" data-fulfill="${s.location_id || ''}" data-name="${esc(s.short)}">Fulfill</button>`}</div>
        ${s.lines.map(l => `<div class="ck-slip-line"><span>${esc(l.product)}</span><strong>${numf(l.quantity)} ${esc(l.unit)}</strong></div>`).join('')}
      </div>`).join('')}</div>
    </div>`;
  // attach location ids (stores carry location_id via by_store? fetch fresh with ids)
  $('view').querySelectorAll('[data-fulfill]').forEach(b => b.onclick = async () => {
    try { const r = await api('/central/fulfill/' + b.dataset.fulfill, { method: 'POST', body: '{}' }); toast(`Fulfilled ${r.fulfilled} lines for ${b.dataset.name}`); renderCentral(); }
    catch (e) { toast(e.message, true); }
  });
}

// ── Account Settings ───────────────────────────────────────────────────────
async function openAccount() {
  $('tabs').classList.add('hidden');
  $('locPicker').classList.add('hidden');
  $('pageTitle').textContent = 'Account Settings';
  S.section = 'account';
  let me = S.user;
  try { me = await api('/auth/me'); } catch { /* use cached */ }
  $('view').innerHTML = `
    <h2 class="page">Account Settings</h2>
    <div class="acct-grid">
      <div class="section"><h3>My profile</h3>
        <div class="profile-row"><span>Name</span><strong>${esc(me.name || S.user.name)}</strong></div>
        <div class="profile-row"><span>Phone (sign-in)</span><strong>${esc(fmtPhone(me.phone))}</strong></div>
        <div class="profile-row"><span>Email</span><strong>${esc(me.email || '—')}</strong></div>
        <div class="profile-row"><span>Role</span><span class="badge ${ROLE_CHIP[me.role] || 'gray'}">${esc(roleLabel(me.role || S.user.role))}</span></div>
        <div class="profile-row"><span>Location</span><strong>${esc((me.location_name || 'All locations').replace('Pho Ha Noi — ', ''))}</strong></div>
      </div>
      <div class="section"><h3>Change password</h3>
        <div class="err" id="pwErr"></div>
        <label class="fld-label">Current password</label><input id="pwCur" type="password" class="fld" />
        <label class="fld-label">New password (min 8 chars)</label><input id="pwNew" type="password" class="fld" />
        <label class="fld-label">Confirm new password</label><input id="pwCon" type="password" class="fld" />
        <button class="btn" id="pwSave" style="margin-top:.5rem">Update password</button>
      </div>
      <div class="section"><h3>📲 Device notifications</h3>
        <p class="muted" style="margin:.1rem 0 .7rem;font-size:.9rem">Get a real notification — with sound &amp; vibration — for new messages, chats and floor alerts, <b>even when the console is closed or your phone is on silent</b>. Set this up once on each device.</p>
        ${pushSettingsHtml()}
      </div>
    </div>`;
  if ($('pushEnable')) $('pushEnable').onclick = enablePush;
  if ($('pushDisable')) $('pushDisable').onclick = disablePush;
  $('pwSave').onclick = async () => {
    $('pwErr').textContent = '';
    const cur = $('pwCur').value, nw = $('pwNew').value, con = $('pwCon').value;
    if (nw !== con) { $('pwErr').textContent = 'New passwords do not match.'; return; }
    try {
      await api('/auth/change-password', { method: 'POST', body: JSON.stringify({ current_password: cur, new_password: nw }) });
      toast('Password updated');
      $('pwCur').value = $('pwNew').value = $('pwCon').value = '';
    } catch (e) { $('pwErr').textContent = e.message; }
  };
}

// ── Restore session ────────────────────────────────────────────────────────
(function init() {
  try { if (sessionStorage.getItem('phn_expired')) { sessionStorage.removeItem('phn_expired'); showSessionBanner(); } } catch { /* private mode */ }
  const t = localStorage.getItem('phn_token'), u = localStorage.getItem('phn_user');
  if (t && u) { S.token = t; S.user = JSON.parse(u); boot().catch(() => { localStorage.clear(); location.reload(); }); }
})();
