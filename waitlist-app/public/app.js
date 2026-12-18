// Pho Ha Noi — Host Check-in / Waitlist
const S = { token: null, user: null, locations: [], loc: null, view: 'board', unread: 0, msgThread: null, msgArchived: false, hoursKind: 'biweekly', hoursAnchor: null, schedKind: 'weekly', schedAnchor: null, schedScope: 'mine' };
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// Stored timestamps are UTC (SQLite datetime('now')); show them in the viewer's local time.
function fmtLocalTs(ts) {
  if (!ts) return '';
  let s = String(ts).includes('T') ? String(ts) : String(ts).replace(' ', 'T');
  if (!/[Z+]/.test(s.slice(10))) s += 'Z';
  const d = new Date(s);
  if (isNaN(d)) return ts;
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
const fmtLocalHm = (ts) => { const f = fmtLocalTs(ts); return f ? f.slice(11, 16) : ''; };

async function api(path, opts = {}) {
  const headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
  if (S.token) headers.Authorization = 'Bearer ' + S.token;
  const res = await fetch('/api' + path, Object.assign({}, opts, { headers }));
  if (res.status === 401 && S.token) { forceRelogin(); throw new Error('Session expired'); }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

// A 401 while we hold a token means the JWT expired or was revoked. Tear the
// session down cleanly — a reload kills every timer and the SSE stream — and
// return to the login screen with a note, rather than showing stale data and
// silently retrying a dead token.
function forceRelogin() {
  if (S._expiring) return;   // one 401 wins even if several fire at once
  S._expiring = true;
  try { sessionStorage.setItem('phnw_expired', '1'); } catch { /* private mode */ }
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
const q = (p) => `${p}${p.includes('?') ? '&' : '?'}${S.loc ? 'location_id=' + S.loc : ''}`;
// Everyone gets My Tasks; roles then add their own tools. Servers/bussers land on
// My Tables, front-desk roles on the Front Desk, everyone else on My Tasks.
const SERVER_ROLES = ['server', 'busser'];
const FD_ROLES = ['owner', 'manager', 'assistant_manager', 'general_manager', 'regional_manager', 'frontdesk', 'host', 'server', 'cashier'];
// Self-service / position roles (front & back of house). Every one of these gets
// their own tables view + the live floor; managers/owner keep the Front Desk board.
const SELF_SERVICE_ROLES = ['server', 'busser', 'host', 'frontdesk', 'cashier', 'bartender', 'barista', 'chef', 'line_cook', 'prep_cook', 'dishwasher', 'employee'];
const isServerRole = (r) => SERVER_ROLES.includes(r);
const isFrontDeskRole = (r) => FD_ROLES.includes(r);
const isSelfServiceRole = (r) => SELF_SERVICE_ROLES.includes(r);
// All-location leadership roles (scope = all). These aren't shift-scheduled, so
// they don't get a "My Schedule" — store managers and floor staff do.
const ALL_LOCATION_ROLES = ['owner', 'ceo', 'president', 'admin', 'hr', 'general_manager', 'regional_manager'];
const isAllLocationRole = (r) => ALL_LOCATION_ROLES.includes(r);
// Who can send floor alerts (mirrors the Management alerts route CAN_SEND).
const ALERT_SENDERS = ['owner', 'ceo', 'president', 'admin', 'hr', 'general_manager', 'regional_manager', 'manager', 'assistant_manager', 'kitchen_manager'];
// Back-of-house kitchen roles can see the floor but not seat / change tables.
const KITCHEN_ROLES = ['chef', 'line_cook', 'prep_cook', 'dishwasher'];
const canEditFloor = (r) => !KITCHEN_ROLES.includes(r);
const landingView = (r) => isServerRole(r) ? 'server' : (isFrontDeskRole(r) ? 'board' : 'mytasks');

let toastTimer;
function toast(msg, bad) {
  clearTimeout(toastTimer);
  let t = $('toast'); if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
  t.className = 'toast' + (bad ? ' bad' : ''); t.textContent = msg;
  toastTimer = setTimeout(() => t.remove(), 3200);
}
function waited(createdAt) {
  const ms = Date.now() - new Date((createdAt || '').replace(' ', 'T') + 'Z').getTime();
  return Math.max(0, Math.round(ms / 60000));
}

$('loginForm').onsubmit = async (e) => {
  e.preventDefault(); $('loginErr').textContent = '';
  try {
    const phone = ($('phone').value || '').replace(/\D+/g, '');
    const d = await api('/auth/login', { method: 'POST', body: JSON.stringify({ phone, password: $('password').value }) });
    S.token = d.token; S.user = d.user;
    localStorage.setItem('phnw_token', d.token); localStorage.setItem('phnw_user', JSON.stringify(d.user));
    await boot();
  } catch (err) { $('loginErr').textContent = err.message; }
};
$('logout').onclick = () => { localStorage.clear(); location.reload(); };

// ── Install banner: prompt staff to add the app to their home screen ───────────
let _deferredInstall = null;
// Chrome/Android/desktop fire this — capture it so our own button can trigger install.
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); _deferredInstall = e; if (S.user) showInstallBanner(); });
window.addEventListener('appinstalled', () => { try { localStorage.setItem('phnw_installed', '1'); } catch { /* private mode */ } hideInstallBanner(); });

const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
const isIosDevice = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
function installSnoozed() {
  const t = Number(localStorage.getItem('phnw_install_dismissed') || 0);
  return t && (Date.now() - t) < 14 * 864e5;   // hidden for 14 days after a dismiss
}
function hideInstallBanner() { const b = $('installBanner'); if (b) b.remove(); }
function showInstallBanner() {
  if (isStandalone() || localStorage.getItem('phnw_installed') === '1' || installSnoozed()) return;
  const ios = !_deferredInstall && isIosDevice();   // iOS can't use the prompt API — show Share instructions
  if (!_deferredInstall && !ios) return;            // nothing installable to offer on this browser
  if ($('installBanner')) return;
  const b = document.createElement('div'); b.id = 'installBanner'; b.className = 'install-banner';
  b.innerHTML = `<span class="ib-icon">📲</span>
    <span class="ib-text">${ios
      ? 'Install <b>PHN&nbsp;Staff</b>: tap <b>Share</b> then <b>Add to Home Screen</b>.'
      : 'Install <b>PHN&nbsp;Staff</b> for quick access on your phone.'}</span>
    ${ios ? '' : '<button class="btn ib-go" id="ibInstall">Install</button>'}
    <button class="ib-x" id="ibClose" aria-label="Dismiss">✕</button>`;
  document.body.appendChild(b);
  $('ibClose').onclick = () => { try { localStorage.setItem('phnw_install_dismissed', String(Date.now())); } catch { /* private mode */ } hideInstallBanner(); };
  const go = $('ibInstall');
  if (go) go.onclick = async () => {
    if (!_deferredInstall) return;
    _deferredInstall.prompt();
    try { const r = await _deferredInstall.userChoice; if (r && r.outcome === 'dismissed') localStorage.setItem('phnw_install_dismissed', String(Date.now())); } catch { /* dialog closed */ }
    _deferredInstall = null; hideInstallBanner();
  };
}

function tick() { $('clock').textContent = new Date().toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' }); }

async function boot() {
  const sb = $('sessionBanner'); if (sb) sb.hidden = true;   // clear the expiry notice once signed in
  $('login').classList.add('hidden'); $('app').classList.remove('hidden');
  tick(); setInterval(tick, 20000);
  S.view = landingView(S.user.role);   // role-appropriate landing screen
  // The Staff Clock kiosk shortcut is for host / front-desk staff, plus owner + manager.
  $('staffClock').classList.toggle('hidden', !['host', 'frontdesk', 'owner', 'manager'].includes(S.user.role));
  S.locations = await api('/waitlist/locations').catch(() => []);   // non-HOST staff can't list; non-fatal
  const picker = $('locPicker');
  const short = (id) => ((S.locations.find(l => String(l.id) === String(id)) || {}).name || '').replace('Pho Ha Noi — ', '');
  if (S.user.role === 'owner') {
    // Owner can view any store; remember the last one they were looking at.
    picker.classList.remove('hidden');
    picker.innerHTML = S.locations.map(l => `<option value="${l.id}">${esc(l.name)}</option>`).join('');
    const saved = localStorage.getItem('phnw_fd_loc');
    S.loc = (saved && S.locations.some(l => String(l.id) === saved)) ? saved : String(S.locations[0].id);
    picker.value = S.loc;
    picker.onchange = () => { S.loc = picker.value; try { localStorage.setItem('phnw_fd_loc', S.loc); } catch { /* private mode */ } render(); setupStaffStream(); };
  } else {
    // Host / front-desk staff are pinned to their own store's waitlist.
    S.loc = String(S.user.location_id);
    picker.classList.add('hidden');
    const badge = $('locName');
    badge.textContent = '📍 ' + short(S.loc);
    badge.classList.remove('hidden');
  }
  // Service Flow: surfaced for floor staff at any store where the board is turned ON (whether
  // alerts are live or dry-run), so they can work the board — mark tables Served / Bussed.
  // Stores with Service Flow off get no tab, so it stays out of the way fleet-wide.
  S.sfOn = false;
  try { const b = await api('/serviceflow/board'); S.sfOn = !!b.enabled; } catch { /* optional */ }
  // A tapped push notification deep-links here — set the target view BEFORE the first
  // render so nothing competes (?n=msg&t=<thread> / ?n=chat&g=<group>).
  try {
    const q = new URLSearchParams(location.search);
    const dl = q.get('n');
    if (dl === 'messages' || dl === 'msg') { S.view = 'messages'; S.msgView = 'inbox'; S.chatGroup = null; const t = q.get('t'); S.msgThread = t ? String(t) : null; }
    else if (dl === 'chat') { S.view = 'messages'; S.msgView = 'chat'; S.msgThread = null; const g = q.get('g'); S.chatGroup = g ? String(g) : null; }
    if (dl) history.replaceState(null, '', location.pathname);
  } catch { /* no-op */ }
  renderNav();
  render();
  refreshMyDocs();      // seed the My Documents badge
  checkDocGate();       // surface any must-sign-first documents before the staffer can continue
  setupStaffStream();   // sub-second push (SSE) for live views
  refreshMsgUnread(); setInterval(refreshMsgUnread, 30000);   // messages badge
  refreshChatUnread(); setInterval(refreshChatUnread, 30000); // chat badge (+ pop-up comparisons)
  refreshReqPending(); setInterval(refreshReqPending, 60000); // time-off requests badge (leads only)
  refreshMissedCalls(); setInterval(refreshMissedCalls, 60000); // missed-call badge
  refreshAlertCount(); setInterval(refreshAlertCount, 30000); // received-alerts badge
  startRenag();          // 10-min re-nag for anything left unreviewed
  // Floor alerts: managers get a Send button; everyone gets any pending alert on load.
  const ab = $('alertBtn');
  ab.classList.toggle('hidden', !ALERT_SENDERS.includes(S.user.role));
  ab.onclick = openAlertComposer;
  checkPendingAlerts();
  showInstallBanner();   // offer "add to home screen" once signed in (if not already installed)
  renderClockBanner();   // today's own clock status banner above the content
  if (!window._clockBannerT) window._clockBannerT = setInterval(renderClockBanner, 60000);
  // Keep this device's push subscription fresh when notifications are already on.
  if (pushSupported() && Notification.permission === 'granted') subscribePush().catch(() => { /* offline */ });
  // Backstop refresh for the live boards. The SSE stream (setupStaffStream) already pushes a
  // guest join / seat within ~150ms; this guarantees the waitlist still refreshes every few
  // seconds even if that connection drops, so staff always see new guests fast (seconds, not
  // minutes). Skipped while a modal is open so it never interrupts an action.
  setInterval(() => {
    if (!LIVE_VIEWS.includes(S.view) || $('modalHost').innerHTML) return;
    const y = window.scrollY; Promise.resolve(render()).then(() => window.scrollTo(0, y));
  }, 5000);
}

// Live views that refresh on push. Board (Front Desk), Server view, Table Map.
const LIVE_VIEWS = ['board', 'server', 'tables'];
let STAFF_ES = null, STAFF_ES_LOC = null, STAFF_PUSH_T = null, STAFF_LIVE = '';

// Live-push status pill shown on the board so staff can trust it's real-time.
const LIVE_LABEL = { live: '● Live', connecting: '● Connecting…', off: '● Reconnecting…' };
function setStaffLive(state) {
  STAFF_LIVE = state;
  const el = $('staffLive');
  if (!el) return;
  el.dataset.state = state;
  el.textContent = LIVE_LABEL[state] || '';
  // Only surface it on the live boards; other views (tasks, activity) don't push.
  el.classList.toggle('hidden', !state || !LIVE_VIEWS.includes(S.view));
}

// ── Presence (who's online) ───────────────────────────────────────────────
// Mirrors the console: a live set of online user ids, seeded from /presence and
// kept current by 'presence' events on the shared stream, painting a dot next to
// a person wherever they appear. "Online" = the app is actively connected.
const PRESENCE = new Set();
async function seedPresence() {
  try { const r = await api('/messages/presence'); PRESENCE.clear(); (r.online || []).forEach(id => PRESENCE.add(Number(id))); repaintPresence(); } catch { /* best-effort */ }
}
function applyPresenceChanges(changes) {
  (changes || []).forEach(c => { if (c.online) PRESENCE.add(Number(c.user_id)); else PRESENCE.delete(Number(c.user_id)); });
  repaintPresence();
}
const isUserOnline = (id) => PRESENCE.has(Number(id));
const presenceDot = (id) => `<span class="pres-dot ${isUserOnline(id) ? 'on' : 'off'}" data-presence="${id}" title="${isUserOnline(id) ? 'Online' : 'Offline'}"></span>`;
function repaintPresence() {
  document.querySelectorAll('[data-presence]').forEach(el => {
    const on = isUserOnline(el.dataset.presence);
    el.classList.toggle('on', on); el.classList.toggle('off', !on);
    el.title = on ? 'Online' : 'Offline';
  });
}

// ── In-app calling (voice / video) via LiveKit ──────────────────────────────
// Same engine as the console: server mints a room token, media flows browser ↔
// LiveKit Cloud; the SDK is lazy-loaded (vendored) on first use.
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
  else { el.style.display = 'none'; tile.appendChild(el); }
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
function showIncomingCall(ring) {
  if (CALL.active) { try { api('/call/signal', { method: 'POST', body: JSON.stringify({ room: ring.room, type: 'decline' }) }); } catch { /* */ } return; }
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
    if (/^dm-/.test(d.room)) endCall(false);
  }
  refreshMissedCalls();
}
// ── Call tones (ringtone for the receiver, ringback for the caller) ──────────
// Browsers block audio not started by a user gesture, so keep ONE shared AudioContext
// unlocked on the first tap/keypress; then an incoming ring (a stream event, not a
// click) can play. (iOS silent switch still mutes WebAudio — OS push covers that.)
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
function startRing(mode) {
  if (_ringMode === mode) return;
  stopRing(); _ringMode = mode;
  const tone = (freq, at, dur) => { const c = getAC(); if (!c) return; try { const o = c.createOscillator(), g = c.createGain(); o.type = 'sine'; o.frequency.value = freq; g.gain.value = 0.0001; o.connect(g); g.connect(c.destination); const s = c.currentTime + at; g.gain.exponentialRampToValueAtTime(0.22, s + 0.04); g.gain.exponentialRampToValueAtTime(0.0001, s + dur); o.start(s); o.stop(s + dur + 0.03); } catch { /* */ } };
  const cycle = () => { if (mode === 'in') { tone(660, 0, 0.4); tone(660, 0.55, 0.4); } else { tone(440, 0, 1.0); } };
  getAC(); cycle();
  _ringTimer = setInterval(cycle, mode === 'in' ? 2000 : 3200);
}
function stopRing() { if (_ringTimer) { clearInterval(_ringTimer); _ringTimer = null; } _ringMode = null; }
function startRingtone() { startRing('in'); }
function stopRingtone() { stopRing(); }
async function refreshMissedCalls() {
  try { S.missedCalls = (await api('/call/missed-count')).count || 0; } catch { S.missedCalls = 0; }
  if (S.view === 'messages') renderNav();
}
function callDur(a, b) {
  try { const s = Math.max(0, Math.round((new Date(b.replace(' ', 'T') + 'Z') - new Date(a.replace(' ', 'T') + 'Z')) / 1000)); const m = Math.floor(s / 60); return m ? `${m}m ${s % 60}s` : `${s}s`; } catch { return ''; }
}
async function renderStaffCalls() {
  const v = $('view');
  v.innerHTML = msgSegment('calls') + '<div class="empty">Loading…</div>';
  try { await api('/call/seen', { method: 'POST', body: '{}' }); } catch { /* */ }
  S.missedCalls = 0; renderNav();
  let d; try { d = await api('/call/history'); } catch (e) { v.innerHTML = msgSegment('calls') + `<div class="empty">${esc(e.message)}</div>`; wireMsgSegment(v); return; }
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
        <span class="call-who"><strong>${who}</strong><span class="call-sub">${c.video ? '📹 ' : ''}${st}${dur} · ${msgAgo(c.started_at)}</span></span>
        ${c.kind === 'dm' ? `<button class="call-ring-btn" data-cb="${otherId}" data-name="${who}" title="Call back">📞</button>` : ''}
      </div>`;
  };
  v.innerHTML = msgSegment('calls') + (calls.length ? calls.map(row).join('') : '<div class="empty">No calls yet.</div>');
  wireMsgSegment(v);
  v.querySelectorAll('[data-cb]').forEach(b => b.onclick = () => startCall({ kind: 'dm', to: +b.dataset.cb, label: b.dataset.name }, false));
}

// One SSE connection carries both this app's waitlist events and the Management
// app's visit events (forwarded server-side), so any change lands sub-second.
function setupStaffStream() {
  const loc = S.loc || '';
  if (STAFF_ES && STAFF_ES_LOC === loc) return;   // already streaming this scope
  if (STAFF_ES) { STAFF_ES.close(); STAFF_ES = null; }
  const token = localStorage.getItem('phnw_token');
  if (!token || typeof EventSource === 'undefined') return;
  STAFF_ES_LOC = loc;
  const es = new EventSource(`/api/stream?token=${encodeURIComponent(token)}${loc ? `&location_id=${encodeURIComponent(loc)}` : ''}`);
  STAFF_ES = es;
  setStaffLive('connecting');
  es.onopen = () => { setStaffLive('live'); seedPresence(); refreshMissedCalls(); };   // (re)seed presence + missed badge on connect
  es.onmessage = (e) => {
    setStaffLive('live');   // any event means the pipe is healthy
    let d = null; try { d = JSON.parse(e.data); } catch { /* comment/heartbeat */ }
    const type = d && d.type;
    if (type === 'presence') { applyPresenceChanges(d.changes); return; }   // online/offline flip → repaint dots
    if (type === 'call_ring') { showIncomingCall(d); return; }              // someone is calling me
    if (type === 'call_decline' || type === 'call_cancel' || type === 'call_end') { onCallSignal(d); return; }
    if (type === 'alert') { NAG.alert = Date.now(); showAlertPopup(d.alert); refreshAlertCount(); if (S.view === 'alerts') renderAlerts(); return; }   // urgent floor ping → pop up + badge/list
    if (type === 'alert_ack') { toast(`✓ ${d.user_name || 'Someone'} ${d.completed ? 'marked it done' : 'is on it'}`); return; }  // recipient acked/completed (I'm the sender)
    if (type === 'message') {   // a message arrived for me → badge + pop-up notification
      const prev = S.unread || 0;
      const viewingInbox = S.view === 'messages' && (S.msgView || 'inbox') !== 'chat' && !S.msgThread;
      refreshMsgUnread().then(() => {
        if (msgNotifyOn() && (S.unread || 0) > prev && !viewingInbox) {
          NAG.msg = Date.now();
          showNotifyToast({ icon: '✉️', title: 'New message', body: `You have ${S.unread} unread message${S.unread === 1 ? '' : 's'}.`, onClick: () => goMessages('inbox') });
        }
      });
      if (S.view === 'messages' && !S.msgThread && !$('modalHost').innerHTML) renderMessages();
      return;
    }
    if (type === 'chat') {   // a chat-group message → badge + pop-up notification
      const prev = S.chatUnread || 0;
      const inGroup = S.view === 'messages' && S.chatGroup && String(S.chatGroup) === String(d.group_id);
      const viewingChat = S.view === 'messages' && S.msgView === 'chat';
      refreshChatUnread().then(() => {
        if (msgNotifyOn() && (S.chatUnread || 0) > prev && !inGroup && !viewingChat) {
          NAG.chat = Date.now();
          showNotifyToast({ icon: '💬', title: 'New team chat', body: `You have ${S.chatUnread} unread chat message${S.chatUnread === 1 ? '' : 's'}.`, onClick: () => goMessages('chat') });
        }
      });
      if (S.view === 'messages') {
        if (inGroup) renderChatGroupView(true);
        else if (viewingChat && !S.chatGroup) renderChatListView();
      }
      return;
    }
    if (type === 'reaction') {   // someone reacted to my message/chat → badge + live update or a toast
      const inGroup = d.kind === 'chat' && S.view === 'messages' && S.chatGroup && String(S.chatGroup) === String(d.group_id);
      const inThread = d.kind !== 'chat' && S.view === 'messages' && S.msgThread && String(S.msgThread) === String(d.thread_id);
      if (d.kind === 'chat') refreshChatUnread(); else refreshMsgUnread();   // bump the Messages/Chat badge
      if (inGroup) renderChatGroupView(true);
      else if (inThread) renderThreadView();
      else if (msgNotifyOn()) toast(`${d.emoji} ${d.by_name || 'Someone'} reacted to a ${d.kind === 'chat' ? 'chat message' : 'message'}`);
      return;
    }
    if (type === 'task_comment') {   // a manager left feedback on my task → live update
      if (S.view === 'mytasks' && !$('modalHost').innerHTML) {
        const shown = refreshTaskComments(d.task_id);
        if (shown && msgNotifyOn()) toast('💬 New feedback from management');
      }
      return;
    }
    clearTimeout(STAFF_PUSH_T);
    STAFF_PUSH_T = setTimeout(() => {
      if (!LIVE_VIEWS.includes(S.view) || $('modalHost').innerHTML) return;
      const y = window.scrollY; Promise.resolve(render()).then(() => window.scrollTo(0, y));
    }, 150);   // coalesce bursts of events into one render
  };
  es.onerror = () => setStaffLive('off');   // EventSource auto-reconnects; poll is the backstop
}

// Sub-navigation: owner sees everything; managers get the Front Desk + Floor Plan.
function renderNav() {
  const nav = $('subnav');
  const role = S.user.role;
  // Shift-scheduled staff get "My Schedule" on top; all-location leadership doesn't.
  const items = isAllLocationRole(role) ? [['mytasks', '📋 My Tasks']] : [['myschedule', '📅 My Schedule'], ['mytasks', '📋 My Tasks']];
  if (isSelfServiceRole(role)) items.push(['server', '🛎️ My Tables']);
  if (isFrontDeskRole(role)) items.push(['board', '🍜 Front Desk']);
  if (isSelfServiceRole(role) || isFrontDeskRole(role)) items.push(['tables', '🍽️ Floor']);
  if (!isAllLocationRole(role)) items.push(['scan', '📠 Scan']);   // store-scoped inventory scanning
  if (!isAllLocationRole(role)) items.push(['storage', '📍 Storage']);   // shelves / sections at my store
  if (S.sfOn) items.push(['serviceflow', '⏱️ Service Flow']);   // only where the trial is live
  items.push(['alerts', '🔔 Alerts']);       // received floor / system alerts (everyone)
  items.push(['messages', '✉️ Messages']);   // team messaging for everyone, next to Floor
  items.push(['myhours', '⏱ My Hours']);   // each staff member's own timesheet
  items.push(['mydocs', '📄 My Documents']);   // manager-authored documents to review & e-sign
  if (role === 'owner') items.push(['history', '📜 Guest History'], ['report', '📊 Daily Report'], ['activity', '🧾 Activity Log']);
  items.push(['settings', '⚙️ Settings']);   // per-device preferences (alert sound / vibration)
  nav.classList.remove('hidden');
  const cur = items.find(([k]) => k === S.view) || items[0];
  const open = nav.classList.contains('open');
  const itemBadge = (k) => (k === 'messages' && navUnread()) ? navUnread() : (k === 'alerts' && S.alertCount ? S.alertCount : (k === 'mydocs' && S.myDocPending ? S.myDocPending : 0));
  const btns = items.map(([k, l]) => `<button class="navbtn ${S.view === k ? 'active' : ''}" data-view="${k}">${l}${itemBadge(k) ? ` <span class="nav-badge">${itemBadge(k)}</span>` : ''}</button>`).join('');
  // Desktop/tablet keep the horizontal strip; mobile (CSS ≤560px) collapses these into a
  // hamburger that drops the same items down as a left-anchored menu.
  const toggleBadge = (navUnread() && S.view !== 'messages' ? navUnread() : 0) + (S.alertCount && S.view !== 'alerts' ? S.alertCount : 0);
  nav.innerHTML = `<button class="nav-toggle" id="navToggle" aria-label="Menu" aria-expanded="${open}"><span class="nav-burger">${open ? '✕' : '☰'}</span><span class="nav-cur">${cur[1]}</span>${toggleBadge ? ` <span class="nav-badge">${toggleBadge}</span>` : ''}</button><div class="nav-items" id="navItems">${btns}</div>`;
  const toggle = $('navToggle'), burger = nav.querySelector('.nav-burger');
  toggle.onclick = (e) => { e.stopPropagation(); const o = nav.classList.toggle('open'); toggle.setAttribute('aria-expanded', o); burger.textContent = o ? '✕' : '☰'; };
  nav.querySelectorAll('.navbtn').forEach(b => b.onclick = () => { S.view = b.dataset.view; S.msgThread = null; S.msgArchived = false; nav.classList.remove('open'); renderNav(); render(); });
  if (!window._navOutsideBound) {   // tap anywhere outside closes the mobile dropdown
    window._navOutsideBound = true;
    document.addEventListener('click', (e) => {
      if (nav.classList.contains('open') && !nav.contains(e.target)) {
        nav.classList.remove('open');
        const t = $('navToggle'); if (t) { t.setAttribute('aria-expanded', 'false'); const bb = nav.querySelector('.nav-burger'); if (bb) bb.textContent = '☰'; }
      }
    });
  }
}

// Dispatch to the active view.
function render() {
  setStaffLive(STAFF_LIVE);   // keep the live pill in sync with the current view
  if (S.view === 'messages') return renderMessages();
  if (S.view === 'myschedule') return renderMySchedule();
  if (S.view === 'myhours') return renderMyHours();
  if (S.view === 'mydocs') return renderMyDocs();
  if (S.view === 'mytasks') return renderMyTasks();
  if (S.view === 'server') return renderServer();
  if (S.view === 'history') return renderHistory();
  if (S.view === 'report') return renderReport();
  if (S.view === 'activity') return renderActivity();
  if (S.view === 'tables') return renderTables();
  if (S.view === 'serviceflow') return renderStaffServiceFlow();
  if (S.view === 'scan') return renderScan();
  if (S.view === 'storage') return renderStorage();
  if (S.view === 'alerts') return renderAlerts();
  if (S.view === 'settings') return renderSettings();
  return renderBoard();
}

// Today's own clock status, shown as a persistent banner above the content (it's a sibling of
// #view, so it survives view switches) so staff remember whether they've clocked in / out, are
// on a break, or have no shift today. Proxied to Management's /timeclock/my-today.
async function renderClockBanner() {
  const el = $('clockBanner'); if (!el) return;
  const wrap = $('clockBannerWrap');
  const hide = () => { el.innerHTML = ''; el.className = 'clock-banner'; if (wrap) wrap.style.display = 'none'; };
  let d; try { d = await api('/timeclock/my-today'); } catch { hide(); return; }
  const shortName = (n) => String(n || '').replace(/^Ph[oở]\s*H[aà]\s*N[oộ]i\s*[—–-]\s*/i, '').trim() || n;
  const t12 = (hhmm) => { if (!hhmm) return ''; const [H, M] = String(hhmm).split(':').map(Number); if (isNaN(H)) return hhmm; const ap = H < 12 ? 'am' : 'pm'; const h = (H % 12) || 12; return M ? `${h}:${String(M).padStart(2, '0')}${ap}` : `${h}${ap}`; };
  const loc = d.location ? ` at ${esc(shortName(d.location))}` : '';
  let cls = 'info', msg = '';
  if (d.state === 'in') {
    cls = 'ok';
    msg = `🟢 <strong>You’re clocked in</strong>${loc} since <strong>${esc(d.clock_in)}</strong> — ${fmtHrs(d.worked_minutes)} so far. Remember to clock out at the kiosk when you leave.`;
  } else if (d.state === 'on_break') {
    cls = 'warn';
    msg = `☕ <strong>You’re on a break</strong>${d.break_since ? ` since <strong>${esc(d.break_since)}</strong>` : ''} — clock back in at the kiosk when you return.`;
  } else if (d.state === 'out') {
    cls = 'done';
    msg = `✅ <strong>You clocked out</strong>${loc} at <strong>${esc(d.clock_out)}</strong> — ${fmtHrs(d.worked_minutes)} worked today.`;
  } else if (d.state === 'not_in') {
    const sh = (d.shifts || [])[0];
    cls = 'warn';
    msg = `🗓️ <strong>You haven’t clocked in yet today.</strong>${sh ? ` Today’s shift: <strong>${esc(t12(sh.start))}–${esc(t12(sh.end))}</strong>${d.shifts.length > 1 ? ` (+${d.shifts.length - 1} more)` : ''}. Clock in at the kiosk.` : ''}`;
  } else {
    cls = 'muted';
    msg = `🌙 <strong>No shift scheduled for you today.</strong>`;
  }
  el.className = 'clock-banner ' + cls;
  el.innerHTML = msg;
  if (wrap) wrap.style.display = '';
}

// ── Messages: team inbox + compose, proxied to the shared Management directory ─
const MSG_LEADERSHIP = ['owner', 'ceo', 'president', 'admin', 'hr', 'general_manager'];
const MSG_MANAGERS = ['manager', 'assistant_manager', 'kitchen_manager', 'regional_manager', 'general_manager'];
// Who may delete any message / attachment (matches the server's MODERATOR set).
const MSG_MODERATOR = ['owner', 'ceo', 'president', 'admin', 'hr', 'general_manager', 'manager'];
const canDeleteMsg = (senderId, me) => String(senderId) === String(me) || MSG_MODERATOR.includes(S.user.role);
const roleWord = (r) => ({ owner: 'Owner', admin: 'Admin', general_manager: 'General Manager', regional_manager: 'Regional Manager', manager: 'Manager', assistant_manager: 'Assistant Manager', kitchen_manager: 'Kitchen Manager', frontdesk: 'Front Desk', host: 'Host', server: 'Server', busser: 'Busser', chef: 'Chef', line_cook: 'Line Cook', employee: 'Staff' }[r] || r);
const msgAgo = (iso) => { const d = new Date((iso || '').replace(' ', 'T') + 'Z'); const m = Math.floor((Date.now() - d.getTime()) / 60000); return m < 60 ? Math.max(0, m) + 'm ago' : m < 1440 ? Math.floor(m / 60) + 'h ago' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }); };

// Total unread across direct messages + team chat — the Messages nav badge shows both.
const navUnread = () => (S.unread || 0) + (S.chatUnread || 0) + (S.reqPending || 0);
// Poll the unread counts and refresh the nav badge (no full re-render).
async function refreshMsgUnread() {
  try { S.unread = (await api('/messages/unread-count')).count || 0; } catch { /* offline */ return; }
  if (S.user) renderNav();
}
async function refreshChatUnread() {
  try { S.chatUnread = (await api('/chat/unread-count')).count || 0; } catch { S.chatUnread = 0; }
  if (S.user) renderNav();
}
// Inbox / Chat switch shown at the top of the Messages view.
function msgSegment(active) {
  const reqTab = (canViewTeam() || S.canReviewLeave) ? `<button class="seg-btn ${active === 'requests' ? 'active' : ''}" data-mv="requests">📋 Requests${S.reqPending ? ` (${S.reqPending})` : ''}</button>` : '';
  return `<div class="seg" style="margin-bottom:.7rem">
    <button class="seg-btn ${active === 'inbox' ? 'active' : ''}" data-mv="inbox">Inbox${S.unread ? ` (${S.unread})` : ''}</button>
    <button class="seg-btn ${active === 'chat' ? 'active' : ''}" data-mv="chat">💬 Chat${S.chatUnread ? ` (${S.chatUnread})` : ''}</button>
    <button class="seg-btn ${active === 'calls' ? 'active' : ''}" data-mv="calls">📞 Calls${S.missedCalls ? ` (${S.missedCalls})` : ''}</button>
    ${reqTab}
  </div>`;
}
function wireMsgSegment(v) {
  v.querySelectorAll('[data-mv]').forEach(b => b.onclick = () => { S.msgView = b.dataset.mv; S.msgThread = null; S.chatGroup = null; S.msgArchived = false; renderMessages(); });
}

// ── Message / chat translator (English / Spanish / Vietnamese) ─────────────────
const TR_LANGS = { en: 'English', es: 'Spanish', vi: 'Vietnamese' };
const TR_CYCLE = ['en', 'es', 'vi'];   // EN → ES → VI → EN — sets the two-button order
// The two languages offered for a source: the next two in the cycle.
// en → [Spanish, Vietnamese] · es → [Vietnamese, English] · vi → [English, Spanish]
function trTargets(src) { const i = Math.max(0, TR_CYCLE.indexOf(src)); return [TR_CYCLE[(i + 1) % 3], TR_CYCLE[(i + 2) % 3]]; }
// Heuristic guess of a message's language — just enough to label the two buttons.
function detectLang(text) {
  const t = String(text || '');
  // Vietnamese-exclusive letters/tone marks only (plain à á è é ì í ò ó ù ú are
  // shared with Spanish, so they're deliberately NOT in this set).
  if (/[ăâđêôơưảãạằắẳẵặầấẩẫậẻẽẹềếểễệỉĩịỏõọồốổỗộờớởỡợủũụừứửữựỳýỷỹỵ]/i.test(t)) return 'vi';
  if (/[ñ¿¡]/i.test(t)) return 'es';
  const low = ' ' + t.toLowerCase() + ' ';
  const esWords = (low.match(/ (el|la|los|las|un|una|unos|unas|que|de|del|por|para|con|sin|está|estoy|estamos|gracias|hola|adiós|mañana|señor|señora|trabajo|cocina|mesa|favor|buenos|días|noches|tarde|ahora|hoy|jefe|comida|limpiar|necesito|puedo|ayuda|listo) /g) || []).length;
  if (/[áéíóúü]/i.test(t) || esWords >= 2) return 'es';
  return 'en';
}
function b64EncodeUnicode(s) { try { return btoa(unescape(encodeURIComponent(s))); } catch { return ''; } }
function b64DecodeUnicode(s) { try { return decodeURIComponent(escape(atob(s))); } catch { return ''; } }
// The two translate buttons shown under a message bubble (only when it has text).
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
// One delegated handler drives every translate button on the page.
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

async function renderMessages() {
  if (S.msgThread) return renderThreadView();
  if (S.chatGroup) return renderChatGroupView();
  if (S.msgView === 'chat') return renderChatListView();
  if (S.msgView === 'calls') return renderStaffCalls();
  if (S.msgView === 'requests') return renderStaffRequests();
  const v = $('view');
  v.innerHTML = '<div class="empty">Loading…</div>';
  const arch = S.msgArchived;
  let msgs;
  try { msgs = await api('/messages/inbox' + (arch ? '?archived=1' : '')); } catch (e) { v.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  const unread = msgs.reduce((s, m) => s + (m.unread || 0), 0);
  v.innerHTML = `
    ${arch ? '' : msgSegment('inbox')}
    <div class="section-head"><h2>${arch ? 'Archived' : 'Messages'} ${!arch && unread ? `<span class="muted" style="font-weight:400;font-size:.9rem">· ${unread} unread</span>` : ''}</h2>
      <div style="display:flex;gap:.5rem">
        <button class="btn ghost" id="msgToggle">${arch ? '← Inbox' : '🗄️ Archived'}</button>
        ${arch ? '' : '<button class="btn big" id="msgNew">✉️ New</button>'}
      </div></div>
    <div class="msg-list">${msgs.length ? msgs.map(m => `
      <div class="msg-card ${m.is_read ? '' : 'unread'}" data-tid="${m.thread_id}" data-unread="${m.unread || 0}">
        <div class="msg-top"><span class="msg-from">${m.is_read ? '' : '<span class="msg-dot"></span>'}${esc(m.sender_name)} <span class="msg-role">${esc(roleWord(m.sender_role))}</span>${m.audience === 'all' ? ' <span class="msg-role bc">broadcast</span>' : ''}${m.thread_count > 1 ? ` <span class="msg-role">💬 ${m.thread_count}</span>` : ''}</span><span class="msg-when">${msgAgo(m.created_at)}</span></div>
        <div class="msg-subj">${esc(m.subject || '(no subject)')}</div>
        <div class="msg-text">${esc(m.body)}</div>
      </div>`).join('') : `<div class="empty">${arch ? 'No archived conversations.' : 'No messages yet.'}</div>`}</div>`;
  wireMsgSegment(v);
  $('msgToggle').onclick = () => { S.msgArchived = !S.msgArchived; renderMessages(); };
  if ($('msgNew')) $('msgNew').onclick = composeModal;
  v.querySelectorAll('.msg-card').forEach(card => card.onclick = () => {
    const u = parseInt(card.dataset.unread || '0', 10);   // opening reads the whole thread — reflect it at once
    if (u > 0) { S.unread = Math.max(0, S.unread - u); card.classList.remove('unread'); card.querySelector('.msg-dot')?.remove(); renderNav(); }
    S.msgThread = card.dataset.tid; renderThreadView();
  });
}

// ── Staff chat groups (Messages → Chat) ─────────────────────────────────────
async function renderChatListView() {
  refreshChatUnread();
  const isLead = MSG_LEADERSHIP.includes(S.user.role);
  const scopeAll = isLead && S.chatScope === 'all';
  const v = $('view');
  v.innerHTML = '<div class="empty">Loading…</div>';
  let groups;
  try { groups = await api('/chat/groups' + (scopeAll ? '?scope=all' : '')); } catch (e) { v.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  v.innerHTML = `
    ${msgSegment('chat')}
    <div class="section-head"><h2>Chat ${scopeAll ? '<span class="msg-role">all · audit</span>' : ''}</h2>
      <div style="display:flex;gap:.5rem">
        ${isLead ? `<button class="btn ghost" id="chatScope">${scopeAll ? '← Mine' : 'All (audit)'}</button>` : ''}
        <button class="btn big" id="chatNew">＋ New group</button>
      </div></div>
    <div class="msg-list">${groups.length ? groups.map(g => `
      <div class="msg-card ${g.unread ? 'unread' : ''}" data-cg="${g.id}">
        <div class="msg-top"><span class="msg-from">${g.unread ? '<span class="msg-dot"></span>' : ''}💬 ${esc(g.name)} <span class="msg-role">${g.member_count} member${g.member_count > 1 ? 's' : ''}</span>${scopeAll && !g.is_member ? ' <span class="msg-role">not a member</span>' : ''}</span><span class="msg-when">${g.last_at ? msgAgo(g.last_at) : ''}</span></div>
        <div class="msg-text">${g.last_body ? esc(g.last_body) : 'No messages yet.'}${g.unread ? ` · ${g.unread} new` : ''}</div>
      </div>`).join('') : '<div class="empty">No chat groups yet. Tap ＋ New group to start one.</div>'}</div>`;
  wireMsgSegment(v);
  if ($('chatScope')) $('chatScope').onclick = () => { S.chatScope = scopeAll ? 'mine' : 'all'; renderChatListView(); };
  $('chatNew').onclick = openNewChatGroupStaff;
  v.querySelectorAll('[data-cg]').forEach(c => c.onclick = () => { S.chatGroup = c.dataset.cg; renderMessages(); });
}

// Highlight @Name mentions in an already-HTML-escaped chat body. `rows` = d.reads ({user_id,name});
// a mention of the current user gets the stronger ".me" style.
function mentionHtml(escBody, rows, meId) {
  if (!escBody || !rows || !rows.length) return escBody || '';
  const names = rows.map(r => ({ n: esc(String(r.name || '')), me: String(r.user_id) === String(meId) }))
    .filter(x => x.n).sort((a, b) => b.n.length - a.n.length);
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
async function renderChatGroupView(silent) {
  const gid = S.chatGroup;
  const draft = silent && $('cgBody') ? $('cgBody').value : '';
  const v = $('view');
  if (!silent) v.innerHTML = '<div class="empty">Loading…</div>';
  let d;
  try { d = await api(`/chat/groups/${gid}/messages`); } catch (e) { v.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  refreshChatUnread();
  const me = d.me;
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
      <div class="thread-meta">${esc(m.sender_name)} <span class="msg-role">${esc(roleWord(m.sender_role))}</span> · ${msgAgo(m.created_at)}</div>
      ${m.body ? `<div class="thread-body">${mentionHtml(esc(m.body), d.reads, me)}</div>${transRow(m.body)}` : ''}
      ${m.attachment_count ? `<div class="msg-atts" data-catts="${m.id}"></div>` : ''}
      ${m.sender_id === me ? seenReceipt(m.id) : ''}
      ${rxnBar('chat', m)}
    </div>`).join('') || '<div class="empty">No messages yet — say hello.</div>';
  v.innerHTML = `
    <div class="section-head"><h2>💬 ${esc(d.name)}${d.is_audit ? ' <span class="msg-role">audit</span>' : ''}${!d.is_active ? ' <span class="msg-role bc">deleted</span>' : ''}</h2>
      <div style="display:flex;gap:.4rem;flex-wrap:wrap">
        ${d.member && d.is_active ? '<button class="btn ghost" id="cgHuddle" title="Start a huddle">🎧</button>' : ''}
        <button class="btn ghost" id="cgMembers">👥</button>
        ${d.can_delete && d.is_active ? '<button class="btn ghost" id="cgDelete">🗑</button>' : ''}
        <button class="btn ghost" id="cgBack">← Back</button>
      </div></div>
    <div id="cgMemberList" class="hidden"></div>
    ${d.member && d.is_active
      ? `<div id="replyPreview" class="reply-preview hidden"></div>
         <div class="reply-box"><textarea id="cgBody" rows="2" placeholder="Message…"></textarea>
          <label class="msg-attach-btn" title="Attach photos, videos or files">📎<input type="file" accept="image/*,video/*,.pdf,.doc,.docx,.xls,.xlsx,.xlsm,.csv,.tsv,.ppt,.pptx,.txt,.rtf,.md,.zip,.7z,.rar,.gz,.json,.xml,.odt,.ods,.odp,.pages,.numbers,.key,.ics,.log" multiple hidden id="cgFiles"></label>
          <button class="btn" id="cgSend">Send</button></div>
         <div id="cgFileNames" class="msg-attach-names"></div>`
      : `<div class="empty">${d.is_audit ? 'Read-only audit view — you are not a member.' : 'This group is no longer active.'}</div>`}
    <div class="thread" id="cgStream">${stream}</div>`;
  v.querySelectorAll('[data-catts]').forEach(el => loadMsgAttachments(`/chat/groups/${gid}/messages/${el.dataset.catts}`, el, { canDelete: false }));
  v.querySelectorAll('.msg-receipt[data-cmid]').forEach(el => el.onclick = () => showChatSeen(+el.dataset.cmid));
  wireReactions(v, Object.fromEntries(d.messages.map(x => [x.id, x])));
  renderReplyPreview('chat:' + gid);
  const st = $('cgStream'); if (st) st.scrollTop = 0;   // newest is at the top
  $('cgBack').onclick = () => { S.replyTo = null; S.chatGroup = null; renderMessages(); };
  if ($('cgHuddle')) $('cgHuddle').onclick = () => startCall({ kind: 'group', group: +gid, label: d.name }, false);
  $('cgMembers').onclick = async () => {
    const el = $('cgMemberList');
    if (!el.classList.contains('hidden')) { el.classList.add('hidden'); return; }
    try {
      const g = await api(`/chat/groups/${gid}`);
      const mng = g.can_manage && g.is_active;
      el.innerHTML = `<div style="padding:.4rem 0">
        <div class="section-head" style="margin:0 0 .3rem"><strong>${g.members.length} member${g.members.length > 1 ? 's' : ''}</strong>${mng ? '<button class="btn ghost" id="cgAddMem">＋ Add</button>' : ''}</div>
        <div class="cg-chips">${g.members.map(u => `<span class="cg-chip">${presenceDot(u.id)}${esc(u.name)}${u.id !== (S.user && S.user.id) ? ` <button class="call-ring-btn" data-callmem="${u.id}" data-name="${esc(u.name)}" title="Call ${esc(u.name)}">📞</button>` : ''}${mng ? ` <button class="cg-chip-x" data-rmmem="${u.id}" title="Remove">✕</button>` : ''}</span>`).join('')}</div>
      </div>`;
      el.classList.remove('hidden');
      el.querySelectorAll('[data-rmmem]').forEach(b => b.onclick = () => removeChatMember(gid, b.dataset.rmmem));
      el.querySelectorAll('[data-callmem]').forEach(b => b.onclick = () => startCall({ kind: 'dm', to: +b.dataset.callmem, label: b.dataset.name }, false));
      if ($('cgAddMem')) $('cgAddMem').onclick = () => openAddChatMembersStaff(gid, g.members.map(m => m.id));
    } catch (e) { toast(e.message, true); }
  };
  if ($('cgDelete')) $('cgDelete').onclick = async () => {
    if (!confirm('Delete this chat group? Members lose access; messages are kept for audit.')) return;
    try { await api(`/chat/groups/${gid}`, { method: 'DELETE' }); toast('Group deleted'); S.chatGroup = null; renderMessages(); }
    catch (e) { toast(e.message, true); }
  };
  if ($('cgSend')) {
    if (draft) $('cgBody').value = draft;
    mountEmoji('cgBody');
    attachMentionPicker($('cgBody'), (d.reads || []).map(r => ({ id: r.user_id, name: r.name })).filter(u => String(u.id) !== String(me)));
    const cgFiles = $('cgFiles');
    if (cgFiles) cgFiles.onchange = () => { $('cgFileNames').textContent = cgFiles.files.length ? `📎 ${cgFiles.files.length} file${cgFiles.files.length > 1 ? 's' : ''} attached` : ''; };
    const send = async () => {
      const files = cgFiles ? cgFiles.files : null;
      const typed = $('cgBody').value.trim();
      if (!typed && !(files && files.length)) return;
      const body = typed || msgFilesCaption(files);
      $('cgSend').disabled = true;
      try {
        const replyTo = (S.replyTo && S.replyTo.kind === 'chat') ? S.replyTo.id : undefined;
        const r = await api(`/chat/groups/${gid}/messages`, { method: 'POST', body: JSON.stringify({ body, reply_to: replyTo }) });
        if (files && files.length) { const u = await uploadMsgAttachments(`/chat/groups/${gid}/messages/${r.id}`, files); if (u.err) toast(u.err, true); }
        S.replyTo = null; $('cgBody').value = ''; renderChatGroupView();
      } catch (e) { toast(e.message, true); $('cgSend').disabled = false; }
    };
    $('cgSend').onclick = send;
    // Enter does NOT send — it adds a newline. Chat sends only on the Send button (owner request).
  }
  pollReceipts();
}

async function openNewChatGroupStaff() {
  let recips; try { recips = await api('/messages/recipients'); } catch (e) { toast(e.message, true); return; }
  const bulk = MSG_LEADERSHIP.includes(S.user.role) || MSG_MANAGERS.includes(S.user.role);
  const locs = [...new Map(recips.filter(u => u.location).map(u => [String(u.location_id), u.location])).entries()];
  const roles = [...new Set(recips.map(u => u.role))];
  const row = (u) => `<label class="chk cg-row"><input type="checkbox" class="cg-mem" value="${u.id}"> <span>${esc(u.name)} <span class="msg-role">${esc(roleWord(u.role))}</span>${u.location ? ` <span class="muted" style="font-size:.72rem">${esc(u.location.replace('Pho Ha Noi — ', ''))}</span>` : ''}</span></label>`;
  modal('New chat group', `
    <label>Group name</label><input id="cgName" placeholder="e.g. San Jose Servers" />
    ${bulk ? `<div class="cg-bulk"><select id="cgLoc"><option value="">— by location —</option>${locs.map(([id, n]) => `<option value="${id}">${esc(n.replace('Pho Ha Noi — ', ''))}</option>`).join('')}</select><select id="cgRole"><option value="">— by role —</option>${roles.map(r => `<option value="${r}">${esc(roleWord(r))}</option>`).join('')}</select><button type="button" class="btn ghost" id="cgClear">Clear</button></div>` : ''}
    <div class="cg-count" id="cgCount">0 selected</div>
    <div class="cg-members">${recips.map(row).join('')}</div>
  `, async () => {
    const name = $('cgName').value.trim();
    const member_ids = [...document.querySelectorAll('.cg-mem')].filter(b => b.checked).map(b => parseInt(b.value, 10));
    if (!name) throw new Error('Enter a group name.');
    if (!member_ids.length) throw new Error('Pick at least one member.');
    const r = await api('/chat/groups', { method: 'POST', body: JSON.stringify({ name, member_ids }) });
    toast('Group created'); S.msgView = 'chat'; S.chatGroup = r.id; renderMessages();
  }, 'Create');
  const boxes = () => [...document.querySelectorAll('.cg-mem')];
  const upd = () => { const el = $('cgCount'); if (el) el.textContent = `${boxes().filter(b => b.checked).length} selected`; };
  boxes().forEach(b => b.onchange = upd);
  const pick = (pred) => { recips.forEach(u => { if (pred(u)) { const b = document.querySelector(`.cg-mem[value="${u.id}"]`); if (b) b.checked = true; } }); upd(); };
  if (bulk) {
    $('cgLoc').onchange = () => { const val = $('cgLoc').value; if (val) pick(u => String(u.location_id) === val); $('cgLoc').value = ''; };
    $('cgRole').onchange = () => { const val = $('cgRole').value; if (val) pick(u => u.role === val); $('cgRole').value = ''; };
    $('cgClear').onclick = () => { boxes().forEach(b => b.checked = false); upd(); };
  }
}

async function removeChatMember(gid, uid) {
  if (!confirm('Remove this member from the group?')) return;
  try { await api(`/chat/groups/${gid}/members/${uid}`, { method: 'DELETE' }); toast('Member removed'); renderChatGroupView(); }
  catch (e) { toast(e.message, true); }
}
async function openAddChatMembersStaff(gid, existingIds) {
  let recips; try { recips = await api('/messages/recipients'); } catch (e) { toast(e.message, true); return; }
  const ex = new Set((existingIds || []).map(String));
  const candidates = recips.filter(u => !ex.has(String(u.id)));
  if (!candidates.length) { toast('Everyone is already in this group.'); return; }
  const bulk = MSG_LEADERSHIP.includes(S.user.role) || MSG_MANAGERS.includes(S.user.role);
  const locs = [...new Map(candidates.filter(u => u.location).map(u => [String(u.location_id), u.location])).entries()];
  const roles = [...new Set(candidates.map(u => u.role))];
  const row = (u) => `<label class="chk cg-row"><input type="checkbox" class="cg-mem" value="${u.id}"> <span>${esc(u.name)} <span class="msg-role">${esc(roleWord(u.role))}</span>${u.location ? ` <span class="muted" style="font-size:.72rem">${esc(u.location.replace('Pho Ha Noi — ', ''))}</span>` : ''}</span></label>`;
  modal('Add members', `
    ${bulk ? `<div class="cg-bulk"><select id="amLoc"><option value="">— by location —</option>${locs.map(([id, n]) => `<option value="${id}">${esc(n.replace('Pho Ha Noi — ', ''))}</option>`).join('')}</select><select id="amRole"><option value="">— by role —</option>${roles.map(r => `<option value="${r}">${esc(roleWord(r))}</option>`).join('')}</select><button type="button" class="btn ghost" id="amClear">Clear</button></div>` : ''}
    <div class="cg-count" id="amCount">0 selected</div>
    <div class="cg-members">${candidates.map(row).join('')}</div>
  `, async () => {
    const member_ids = [...document.querySelectorAll('.cg-mem')].filter(b => b.checked).map(b => parseInt(b.value, 10));
    if (!member_ids.length) throw new Error('Pick at least one person.');
    const r = await api(`/chat/groups/${gid}/members`, { method: 'POST', body: JSON.stringify({ member_ids }) });
    toast(`Added ${r.added} member${r.added === 1 ? '' : 's'}`); renderChatGroupView();
  }, 'Add');
  const boxes = () => [...document.querySelectorAll('.cg-mem')];
  const upd = () => { const el = $('amCount'); if (el) el.textContent = `${boxes().filter(b => b.checked).length} selected`; };
  boxes().forEach(b => b.onchange = upd);
  const pick = (pred) => { candidates.forEach(u => { if (pred(u)) { const b = document.querySelector(`.cg-mem[value="${u.id}"]`); if (b) b.checked = true; } }); upd(); };
  if (bulk) {
    $('amLoc').onchange = () => { const v = $('amLoc').value; if (v) pick(u => String(u.location_id) === v); $('amLoc').value = ''; };
    $('amRole').onchange = () => { const v = $('amRole').value; if (v) pick(u => u.role === v); $('amRole').value = ''; };
    $('amClear').onclick = () => { boxes().forEach(b => b.checked = false); upd(); };
  }
}

// ── Message attachments (pictures & videos) ──────────────────────────────────
const _msgAttUrls = [];
function revokeMsgAtts() { while (_msgAttUrls.length) URL.revokeObjectURL(_msgAttUrls.pop()); }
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
function fmtBytes(n) { n = Number(n) || 0; if (n < 1024) return n + ' B'; if (n < 1048576) return Math.round(n / 1024) + ' KB'; return (n / 1048576).toFixed(1) + ' MB'; }
async function downloadAttachment(base, a) {
  try {
    const res = await fetch(`/api${base}/attachment/${a.id}`, { headers: { Authorization: 'Bearer ' + S.token } });
    if (!res.ok) throw new Error('Download failed');
    const url = URL.createObjectURL(await res.blob());
    const el = document.createElement('a'); el.href = url; el.download = a.filename || 'file'; document.body.appendChild(el); el.click(); el.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  } catch (e) { toast(e.message, true); }
}
// `base` is the api path of the message or chat-message, e.g. "/messages/42" or
// "/chat/groups/3/messages/9".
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
        xhr.onload = () => { if (xhr.status >= 200 && xhr.status < 300) { ok++; resolve(); } else { let d = {}; try { d = JSON.parse(xhr.responseText); } catch { /* non-JSON */ } reject(new Error(d.error || (xhr.status === 413 ? 'File too large.' : `Upload failed (${xhr.status}).`))); } };
        xhr.onerror = () => reject(new Error('Network error during upload.'));
        xhr.send(f);
      });
    } catch (e) { err = e.message; break; }
  }
  prog.done(err ? null : ok, list.length);
  return { ok, err };
}
async function loadMsgAttachments(base, el, opts) {
  opts = opts || {};
  let d;
  try { d = await api(`${base}/attachments`); } catch { return; }
  if (!d.attachments.length) { el.remove(); return; }
  el.innerHTML = '';
  // Build each slot in order first, then fill them in parallel so a message with
  // several photos no longer downloads one-at-a-time.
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
    // the thread is instant) and show inline; tap to zoom.
    try {
      const res = await fetch(`/api${base}/attachment/${a.id}`, { headers: { Authorization: 'Bearer ' + S.token } });
      if (!res.ok) return;
      const url = URL.createObjectURL(await res.blob()); _msgAttUrls.push(url);
      const img = document.createElement('img'); img.src = url; img.className = 'msg-att-img'; img.alt = a.filename || 'Attachment'; img.onclick = () => mtLightbox(url);
      wrap.appendChild(img);
    } catch { /* one attachment failing shouldn't break the rest */ }
  }));
}
async function deleteMessage(messageId, threadCount) {
  if (!confirm('Delete this message for everyone? This cannot be undone.')) return;
  try {
    await api(`/messages/${messageId}`, { method: 'DELETE' });
    toast('Message deleted');
    if (threadCount <= 1) { S.msgThread = null; renderMessages(); }
    else renderThreadView();
  } catch (e) { toast(e.message, true); }
}

// Update a "Read by / Seen by" chip in place (no re-render, so drafts/scroll stay).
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
// While the sender stays on a thread / chat, poll every ~10s and refresh the read/seen
// chips in place — status flips from unread→read without leaving and coming back.
function pollReceipts() {
  clearTimeout(S._rcptTimer);
  const run = async () => {
    if (S.view !== 'messages') return;
    if ($('modalHost') && $('modalHost').innerHTML) { S._rcptTimer = setTimeout(run, 10000); return; }
    try {
      if (S.msgThread) {
        const t = await api('/messages/thread/' + S.msgThread);
        for (const m of t.messages) setMsgReceipt($('view').querySelector(`.msg-receipt[data-receipts="${m.id}"]`), m.read_count, m.recipient_count);
      } else if (S.chatGroup) {
        const d = await api('/chat/groups/' + S.chatGroup + '/messages');
        const others = (d.reads || []).filter(r => String(r.user_id) !== String(d.me));
        S._chatReads = others;                    // keep the click-through popup current
        $('view').querySelectorAll('.msg-receipt[data-cmid]').forEach(el => { const mid = +el.dataset.cmid; setChatSeen(el, others.filter(r => r.last_read_id >= mid), others); });
      } else return;
    } catch { /* transient — keep polling */ }
    S._rcptTimer = setTimeout(run, 10000);
  };
  S._rcptTimer = setTimeout(run, 10000);
}
// Who has read a message I sent, and when — read-receipt detail popup.
async function showReceipts(msgId) {
  const host = $('modalHost');
  host.innerHTML = `<div class="modal-bg"><div class="modal"><h3>Read receipts</h3><div id="rcpBody" class="empty">Loading…</div><div class="actions"><button class="btn ghost" id="rcpClose">Close</button></div></div></div>`;
  const close = () => host.innerHTML = '';
  $('rcpClose').onclick = close;
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
  try {
    const d = await api('/messages/' + msgId + '/receipts');
    const readList = d.receipts.filter(r => r.is_read), pending = d.receipts.filter(r => !r.is_read);
    const row = (r, t) => `<div class="rcp-row"><span>${esc(r.name)} <span class="msg-role">${esc(roleWord(r.role))}</span></span>${t && r.read_at ? `<span class="muted">${msgAgo(r.read_at)}</span>` : ''}</div>`;
    $('rcpBody').innerHTML = `<p class="muted" style="margin:.1rem 0 .6rem">Read by <strong>${d.read_count}</strong> of ${d.total}.</p>
      ${readList.length ? `<div class="rcp-sec"><div class="rcp-h">✓✓ Read</div>${readList.map(r => row(r, true)).join('')}</div>` : ''}
      ${pending.length ? `<div class="rcp-sec"><div class="rcp-h">◍ Not read yet</div>${pending.map(r => row(r, false)).join('')}</div>` : ''}`;
  } catch (e) { $('rcpBody').innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}
// Who in the group has read a chat message I posted, and who hasn't yet (members'
// read cursors in S._chatReads, kept current by the render + the 10s poll).
function showChatSeen(mid) {
  const others = S._chatReads || [];
  const host = $('modalHost');
  host.innerHTML = `<div class="modal-bg"><div class="modal"><h3>Read receipts</h3><div id="rcpBody"></div><div class="actions"><button class="btn ghost" id="rcpClose">Close</button></div></div></div>`;
  const close = () => host.innerHTML = ''; $('rcpClose').onclick = close;
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
  const readList = others.filter(r => r.last_read_id >= mid), pending = others.filter(r => r.last_read_id < mid);
  const row = (r) => `<div class="rcp-row"><span>${esc(r.name)} <span class="msg-role">${esc(roleWord(r.role))}</span></span></div>`;
  $('rcpBody').innerHTML = `<p class="muted" style="margin:.1rem 0 .6rem">Read by <strong>${readList.length}</strong> of ${others.length}.</p>
    ${readList.length ? `<div class="rcp-sec"><div class="rcp-h">✓✓ Read</div>${readList.map(row).join('')}</div>` : ''}
    ${pending.length ? `<div class="rcp-sec"><div class="rcp-h">◍ Not read yet</div>${pending.map(row).join('')}</div>` : ''}
    ${!others.length ? '<div class="empty">No other members.</div>' : ''}`;
}

async function renderThreadView() {
  revokeMsgAtts();
  const v = $('view');
  v.innerHTML = '<div class="empty">Loading…</div>';
  let t;
  try { t = await api(`/messages/thread/${S.msgThread}`); } catch (e) { v.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  refreshMsgUnread();
  const me = t.me;
  const tid = S.msgThread;
  v.innerHTML = `
    <div class="section-head"><h2>${esc(t.subject || 'Conversation')}</h2>
      <div style="display:flex;gap:.4rem;flex-wrap:wrap">
        ${t.dm_with ? `<button class="btn ghost" id="thCall" title="Call ${esc(t.dm_with.name)}">📞</button><button class="btn ghost" id="thVCall" title="Video call ${esc(t.dm_with.name)}">📹</button>` : ''}
        ${S.msgArchived
          ? '<button class="btn ghost" id="msgUnarch">📥 Unarchive</button>'
          : '<button class="btn ghost" id="msgUnread">◍ Mark unread</button><button class="btn ghost" id="msgArch">🗄️ Archive</button>'}
        <button class="btn ghost" id="msgBack">← Back</button>
      </div></div>
    <div id="replyPreview" class="reply-preview hidden"></div>
    <div class="reply-box"><textarea id="rBody" rows="2" placeholder="Write a reply…"></textarea>
      <label class="msg-attach-btn" title="Attach photos, videos or files">📎<input type="file" accept="image/*,video/*,.pdf,.doc,.docx,.xls,.xlsx,.xlsm,.csv,.tsv,.ppt,.pptx,.txt,.rtf,.md,.zip,.7z,.rar,.gz,.json,.xml,.odt,.ods,.odp,.pages,.numbers,.key,.ics,.log" multiple hidden id="rFiles"></label>
      <button class="btn" id="rSend">Reply</button></div>
    <div id="rFileNames" class="msg-attach-names"></div>
    <div class="thread">${t.messages.slice().reverse().map(m => `
      <div class="thread-msg ${m.sender_id === me ? 'mine' : ''}" id="msg-${m.id}">
        ${m.reply_to ? replyQuote(m) : ''}
        <div class="thread-meta">${esc(m.sender_name)} <span class="msg-role">${esc(roleWord(m.sender_role))}</span> · ${msgAgo(m.created_at)}${canDeleteMsg(m.sender_id, me) ? ` <button type="button" class="msg-del" data-delmsg="${m.id}" title="Delete message">🗑</button>` : ''}</div>
        <div class="thread-body">${esc(m.body)}</div>${transRow(m.body)}
        ${m.attachment_count ? `<div class="msg-atts" data-atts="${m.id}" data-candel="${canDeleteMsg(m.sender_id, me) ? 1 : 0}"></div>` : ''}
        ${m.sender_id === me && m.recipient_count ? `<div class="msg-receipt${m.read_count >= m.recipient_count ? ' all' : ''}" data-receipts="${m.id}" title="See who's read it">${m.read_count >= m.recipient_count ? '✓✓' : '✓'} Read by ${m.read_count} of ${m.recipient_count}</div>` : ''}
        ${rxnBar('message', m)}
      </div>`).join('')}</div>`;
  v.querySelectorAll('[data-atts]').forEach(el => loadMsgAttachments('/messages/' + el.dataset.atts, el, { canDelete: el.dataset.candel === '1', reload: renderThreadView }));
  v.querySelectorAll('[data-delmsg]').forEach(b => b.onclick = () => deleteMessage(b.dataset.delmsg, t.messages.length));
  v.querySelectorAll('[data-receipts]').forEach(el => el.onclick = () => showReceipts(el.dataset.receipts));
  wireReactions(v, Object.fromEntries(t.messages.map(x => [x.id, x])));
  renderReplyPreview('msg:' + tid);
  const rFiles = $('rFiles'); if (rFiles) rFiles.onchange = () => { $('rFileNames').textContent = rFiles.files.length ? `📎 ${rFiles.files.length} file${rFiles.files.length > 1 ? 's' : ''} attached` : ''; };
  mountEmoji('rBody');
  const backToList = () => { S.replyTo = null; S.msgThread = null; renderMessages(); };
  $('msgBack').onclick = backToList;
  if ($('thCall')) $('thCall').onclick = () => startCall({ kind: 'dm', to: t.dm_with.id, label: t.dm_with.name }, false);
  if ($('thVCall')) $('thVCall').onclick = () => startCall({ kind: 'dm', to: t.dm_with.id, label: t.dm_with.name }, true);
  const threadAction = async (path, msg) => { try { await api(`/messages/thread/${tid}/${path}`, { method: 'POST' }); toast(msg); refreshMsgUnread(); backToList(); } catch (e) { toast(e.message, true); } };
  if ($('msgUnread')) $('msgUnread').onclick = () => threadAction('unread', 'Marked unread');
  if ($('msgArch')) $('msgArch').onclick = () => threadAction('archive', 'Archived');
  if ($('msgUnarch')) $('msgUnarch').onclick = () => threadAction('unarchive', 'Moved to inbox');
  const last = t.messages[t.messages.length - 1];
  $('rSend').onclick = async () => {
    const files = $('rFiles').files;
    const body = $('rBody').value.trim() || msgFilesCaption(files);
    if (!body) return;
    $('rSend').disabled = true;
    try {
      const replyTo = (S.replyTo && S.replyTo.kind === 'message') ? S.replyTo.id : undefined;
      const r = await api(`/messages/${last.id}/reply`, { method: 'POST', body: JSON.stringify({ body, reply_to: replyTo }) });
      if (files && files.length) { const u = await uploadMsgAttachments('/messages/' + r.id, files); if (u.err) toast(u.err, true); }
      S.replyTo = null;
      renderThreadView();
    } catch (e) { toast(e.message, true); $('rSend').disabled = false; }
  };
  pollReceipts();
}

async function composeModal() {
  let recips;
  try { recips = await api('/messages/recipients'); } catch (e) { toast(e.message, true); return; }
  const role = S.user.role;
  const myLoc = String(S.loc || S.user.location_id || '');
  const inLoc = (u) => String(u.location_id || '') === myLoc;
  const isMgr = MSG_MANAGERS.includes(role);
  const isLead = MSG_LEADERSHIP.includes(role);
  // Role-appropriate quick groups (each: [label, [ids]]).
  const groups = [];
  if (isLead) groups.push(['Everyone', recips.map(u => u.id)]);
  if (isMgr || isLead) groups.push(['My staff (this location)', recips.filter(u => inLoc(u) && !MSG_MANAGERS.includes(u.role) && !MSG_LEADERSHIP.includes(u.role)).map(u => u.id)]);
  groups.push(['Owner / Admin', recips.filter(u => u.role === 'owner' || u.role === 'admin').map(u => u.id)]);
  if (!isLead) groups.push(['My manager', recips.filter(u => MSG_MANAGERS.includes(u.role) && inLoc(u)).map(u => u.id)]);
  groups.push(['My peers (same role)', recips.filter(u => u.role === role && u.id !== S.user.id).map(u => u.id)]);
  const shown = groups.filter(g => g[1].length);
  const groupOpts = shown.map((g, i) => `<option value="g:${i}">${esc(g[0])} (${g[1].length})</option>`).join('');
  const picked = new Map();   // multi-recipient selection
  const wPrefix = (name, q) => { name = (name || '').toLowerCase(); return name.startsWith(q) || name.split(/\s+/).some(w => w.startsWith(q)); };
  modal('New message', `
    <label>Send to</label>
    <select id="mTo">${groupOpts}<option value="person">A specific person…</option></select>
    <div id="mPersonWrap" class="hidden"><label>Recipients</label>
      <div id="mRecipChips" class="recip-chips"></div>
      <input id="mPersonSearch" placeholder="🔍 Type a name to add…" autocomplete="off" />
      <div id="mRecipList" class="recip-list hidden"></div></div>
    <label>Subject</label><input id="mSubj" placeholder="Subject (optional)" />
    <label>Message</label><textarea id="mBody" rows="4" placeholder="Write your message…"></textarea>
    <div class="msg-compose-attach"><label class="msg-attach-btn">📎 Add photos / video / file<input type="file" accept="image/*,video/*,.pdf,.doc,.docx,.xls,.xlsx,.xlsm,.csv,.tsv,.ppt,.pptx,.txt,.rtf,.md,.zip,.7z,.rar,.gz,.json,.xml,.odt,.ods,.odp,.pages,.numbers,.key,.ics,.log" multiple hidden id="mFiles"></label><span id="mFileNames" class="msg-attach-names"></span></div>
  `, async () => {
    const to = $('mTo').value, subject = $('mSubj').value;
    const files = $('mFiles').files;
    const bodyTxt = $('mBody').value.trim() || msgFilesCaption(files);
    if (!bodyTxt) throw new Error('Write a message or attach a photo/video.');
    let ids;
    if (to === 'person') { ids = [...picked.keys()]; if (!ids.length) throw new Error('Pick at least one recipient.'); }
    else ids = shown[parseInt(to.split(':')[1], 10)][1];
    if (!ids.length) throw new Error('No recipients in that group.');
    const r = await api('/messages', { method: 'POST', body: JSON.stringify({ recipient_ids: ids, subject, body: bodyTxt }) });
    if (files && files.length) { const u = await uploadMsgAttachments('/messages/' + r.id, files); if (u.err) toast(u.err, true); }
    toast(`Sent to ${r.recipients} ${r.recipients === 1 ? 'person' : 'people'}`);
  }, 'Send');
  $('mTo').onchange = () => { const person = $('mTo').value === 'person'; $('mPersonWrap').classList.toggle('hidden', !person); if (person) $('mPersonSearch').focus(); };
  const drawChips = () => {
    $('mRecipChips').innerHTML = picked.size ? [...picked.values()].map(u => `<span class="recip-chip">${esc(u.name)}<button type="button" data-rm="${u.id}" aria-label="Remove">✕</button></span>`).join('') : '<span class="recip-empty">No one selected yet — type a name below.</span>';
    $('mRecipChips').querySelectorAll('[data-rm]').forEach(b => b.onclick = () => { picked.delete(parseInt(b.dataset.rm, 10)); drawChips(); });
  };
  const drawList = (q) => {
    const list = $('mRecipList');
    if (!q) { list.classList.add('hidden'); list.innerHTML = ''; return; }
    const m = recips.filter(u => !picked.has(u.id) && wPrefix(u.name, q)).slice(0, 40);
    list.innerHTML = m.length ? m.map(u => `<button type="button" class="recip-item" data-add="${u.id}">${presenceDot(u.id)}${esc(u.name)} <span class="recip-role">${esc(roleWord(u.role))}${u.location ? ' · ' + esc(u.location.replace('Pho Ha Noi — ', '')) : ''}</span></button>`).join('') : '<div class="recip-none">No one matches that name.</div>';
    list.classList.remove('hidden');
    list.querySelectorAll('[data-add]').forEach(b => b.onclick = () => { const u = recips.find(x => x.id == b.dataset.add); if (u) picked.set(u.id, u); drawChips(); $('mPersonSearch').value = ''; drawList(''); $('mPersonSearch').focus(); });
  };
  $('mPersonSearch').oninput = () => drawList($('mPersonSearch').value.trim().toLowerCase());
  drawChips();
  $('mFiles').onchange = () => { $('mFileNames').textContent = $('mFiles').files.length ? `📎 ${$('mFiles').files.length} file${$('mFiles').files.length > 1 ? 's' : ''} attached` : ''; };
  mountEmoji('mBody');
}

// ── My Hours: the staff member's own timesheet (proxied to Management) ─────────
const fmtHrs = (min) => { min = Math.max(0, Math.round(min)); const hh = Math.floor(min / 60), mm = min % 60; return mm ? `${hh}h ${mm}m` : `${hh}h`; };
// Label the period from the start/end the server actually used, so it always
// matches the data (the work week runs Saturday → Friday; bi-weekly = 14 days).
function hoursRangeLabel(resp) {
  const s = new Date(resp.start + 'T00:00:00'), e = new Date(resp.end + 'T00:00:00');
  if (resp.kind === 'daily') return s.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  if (resp.kind === 'monthly') return s.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const f = (x) => x.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return `${f(s)} – ${f(e)}`;
}
function hoursNav(dir) {
  const d = new Date(S.hoursAnchor + 'T00:00:00');
  if (S.hoursKind === 'daily') d.setDate(d.getDate() + dir);
  else if (S.hoursKind === 'monthly') d.setMonth(d.getMonth() + dir);
  else d.setDate(d.getDate() + dir * (S.hoursKind === 'biweekly' ? 14 : 7));
  S.hoursAnchor = d.toISOString().slice(0, 10); renderMyHours();
}
async function renderMyHours() {
  if (!S.hoursAnchor) S.hoursAnchor = new Date().toISOString().slice(0, 10);
  const v = $('view'); v.innerHTML = '<div class="empty">Loading…</div>';
  let d;
  try { d = await api(`/timeclock/my-hours?kind=${S.hoursKind}&anchor=${S.hoursAnchor}`); } catch (e) { v.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  // One-time worked-hours acknowledgment status (gates the daily Confirm below).
  try { S._hoursAck = await api('/timeclock/my-hours/ack'); } catch { S._hoursAck = null; }
  const ack = S._hoursAck, needsAck = !!(ack && !ack.signed);
  const t = d.totals;
  const pill = (k, l) => `<button class="navbtn ${S.hoursKind === k ? 'active' : ''}" data-hk="${k}">${l}</button>`;
  // End-of-day sign-off per completed day: status + Confirm / Report-issue controls.
  const reviewCell = (x) => {
    const confirmBtn = `<button class="btn" data-confirm-day="${x.date}">✓ Confirm</button>`;
    const reportBtn = `<button class="btn ghost" data-dispute-day="${x.date}">Report issue</button>`;
    if (x.review_status === 'confirmed') return `<span class="badge seated">✓ Confirmed</span> <button class="btn ghost" data-dispute-day="${x.date}">Report</button>`;
    if (x.review_status === 'disputed') return `<span class="badge waiting">⚠ Reported</span> ${confirmBtn}`;
    return `${confirmBtn} ${reportBtn}`;
  };
  const dayRows = (d.days || []).map(x => {
    const flags = [
      x.late_min > 0 ? `<span class="badge" style="background:var(--warn-bg);color:#92400e">⏰ ${fmtHrs(x.late_min)} late</span>` : '',
      x.ot_min > 0 ? `<span class="badge" style="background:#dbeafe;color:#1d4ed8">＋${fmtHrs(x.ot_min)} OT${x.ot_status === 'approved' ? ' ✓' : x.ot_status === 'pending' ? ' ⏳' : x.ot_status === 'escalated' ? ' ⏳' : ''}</span>` : '',
      x.short_min > 0 ? `<span class="badge left">${fmtHrs(x.short_min)} short</span>` : '',
    ].filter(Boolean).join(' ');
    return `<tr><td>${new Date(x.date + 'T00:00:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}</td><td>${x.scheduled_min ? fmtHrs(x.scheduled_min) : '—'}</td><td><strong>${fmtHrs(x.effective_min)}</strong>${x.adjusted ? ' <span class="muted" style="font-size:.8rem" title="rounded by manager">(adj)</span>' : ''}</td><td>${flags || '—'}</td><td>${reviewCell(x)}</td></tr>`;
  }).join('');
  const pending = d.signoff && d.signoff.pending || 0;
  v.innerHTML = `
    <div class="section-head"><h2>My Hours</h2>
      <div style="display:flex;gap:.3rem;align-items:center"><button class="btn ghost" data-hnav="-1">‹</button><span style="font-weight:700">${esc(hoursRangeLabel(d))}</span><button class="btn ghost" data-hnav="1">›</button></div></div>
    <div class="subnav" style="margin:0 0 1rem;position:static">${pill('daily', 'Day')}${pill('weekly', 'Week')}${pill('biweekly', 'Bi-weekly')}${pill('monthly', 'Month')}</div>
    <div class="stats">
      <div class="stat"><div class="label">Scheduled</div><div class="value">${t.scheduled_hours}h</div></div>
      <div class="stat"><div class="label">Worked</div><div class="value">${t.total_hours}h</div></div>
      <div class="stat"><div class="label">Overtime</div><div class="value">${t.ot_hours}h${t.ot_pending_hours ? ` <span class="muted" style="font-size:.8rem">+${t.ot_pending_hours}?</span>` : ''}</div></div>
      <div class="stat"><div class="label">Late days</div><div class="value ${t.late_days ? 'warn' : ''}">${t.late_days}</div></div>
      ${t.sick_hours ? `<div class="stat"><div class="label">Paid Sick Leave</div><div class="value">${t.sick_hours}h</div></div>` : ''}
      ${t.vacation_hours ? `<div class="stat"><div class="label">PTO</div><div class="value">${t.vacation_hours}h</div></div>` : ''}
      ${t.leave_hours ? `<div class="stat"><div class="label">Unpaid Time Off</div><div class="value">${t.leave_hours}h <span class="muted" style="font-size:.7rem">unpaid</span></div></div>` : ''}
    </div>
    ${needsAck ? `<div style="margin:.2rem 0 .8rem;padding:.7rem .9rem;border-radius:10px;background:var(--gold-soft);color:#92400e;display:flex;gap:.6rem;align-items:center;justify-content:space-between;flex-wrap:wrap"><span style="font-weight:700">✍️ One-time step: read &amp; sign the <b>Worked-Hours Acknowledgment</b> before you can confirm your hours.</span><button class="btn" data-ack-open>Read &amp; sign</button></div>`
      : (ack ? `<p class="sub" style="color:var(--ok);margin:.1rem 0 .6rem">✓ You signed the Worked-Hours Acknowledgment${ack.signed_at ? ` on ${esc(new Date(ack.signed_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }))}` : ''}. <a href="#" data-ack-view>View your signed form</a></p>` : '')}
    ${pending ? `<div style="margin:.2rem 0 .8rem;padding:.6rem .8rem;border-radius:10px;background:var(--gold-soft);color:#92400e;font-weight:700">⏱️ Please review &amp; confirm your worked hours — ${pending} day${pending === 1 ? '' : 's'} need${pending === 1 ? 's' : ''} your sign-off. Tap <b>Confirm</b> on each day, or <b>Report issue</b> if anything’s wrong.</div>` : ''}
    ${d.approved ? `<p class="sub" style="color:var(--ok)">✓ Total approved${d.approved_by ? ` by ${esc(d.approved_by)}` : ''}</p>` : ''}
    <div class="hist"><table><thead><tr><th>Day</th><th>Scheduled</th><th>Worked</th><th>Notes</th><th>Review</th></tr></thead><tbody>${dayRows || '<tr><td colspan="5" style="text-align:center;color:var(--muted);padding:1.5rem">No clocked hours this period.</td></tr>'}</tbody></table></div>`;
  v.querySelectorAll('[data-hk]').forEach(b => b.onclick = () => { S.hoursKind = b.dataset.hk; renderMyHours(); });
  v.querySelectorAll('[data-hnav]').forEach(b => b.onclick = () => hoursNav(+b.dataset.hnav));
  const ackOpenBtn = v.querySelector('[data-ack-open]');
  if (ackOpenBtn) ackOpenBtn.onclick = () => openHoursAckModal(S._hoursAck, renderMyHours);
  const ackViewLink = v.querySelector('[data-ack-view]');
  if (ackViewLink) ackViewLink.onclick = (e) => { e.preventDefault(); viewMySignedAck(); };
  v.querySelectorAll('[data-confirm-day]').forEach(b => b.onclick = async () => {
    // Must sign the one-time acknowledgment before the first confirm.
    if (S._hoursAck && !S._hoursAck.signed) { openHoursAckModal(S._hoursAck, renderMyHours); return; }
    try { await api('/timeclock/my-hours/confirm', { method: 'POST', body: JSON.stringify({ date: b.dataset.confirmDay }) }); toast('Hours confirmed ✓'); renderMyHours(); }
    catch (e) { if (/acknowledg/i.test(e.message)) openHoursAckModal(S._hoursAck, renderMyHours); else toast(e.message, true); }
  });
  v.querySelectorAll('[data-dispute-day]').forEach(b => b.onclick = async () => {
    const note = prompt(`What looks wrong with your hours for ${b.dataset.disputeDay}? (optional)\nYour manager / shift lead will review and correct it.`);
    if (note === null) return;
    try { await api('/timeclock/my-hours/dispute', { method: 'POST', body: JSON.stringify({ date: b.dataset.disputeDay, note }) }); toast('Sent to your manager to review'); renderMyHours(); }
    catch (e) { toast(e.message, true); }
  });
}

// One-time Worked-Hours Acknowledgment: pick a language, read, type name, tick box,
// sign. The signed PDF (in that language) is filed in the staffer's documents and
// the daily Confirm unlocks.
function openHoursAckModal(ack, onSigned) {
  const C = ack && ack.content;
  if (!C || !C.text) { toast('The acknowledgment is unavailable right now — please try again.', true); return; }
  const host = $('modalHost');
  const nav = (navigator.language || '').slice(0, 2).toLowerCase();
  let lang = (C.languages || []).some(l => l.code === nav) ? nav : (C.default || 'en');
  const langBtns = (C.languages || []).map(l => `<button type="button" class="btn ghost" data-lang="${l.code}" style="padding:.25rem .5rem;font-size:.85rem">${esc(l.label)}</button>`).join('');
  host.innerHTML = `<div class="modal-bg"><div class="modal">
      <div style="display:flex;justify-content:space-between;gap:.5rem;align-items:center;flex-wrap:wrap"><h3 id="ackTitle" style="margin:0"></h3><div style="display:flex;gap:.3rem">${langBtns}</div></div>
      <div class="err" id="mErr"></div>
      <div id="ackBody" style="max-height:44vh;overflow:auto;border:1px solid var(--line,#e5e7eb);border-radius:10px;padding:.75rem .9rem;margin:.4rem 0 .7rem"></div>
      <label id="ackNameLabel" style="display:block;font-weight:700;margin:.1rem 0 .25rem"></label>
      <input id="ackName" type="text" autocomplete="name" value="${esc((S.user && S.user.name) || '')}" style="width:100%" />
      <label style="display:flex;gap:.55rem;align-items:flex-start;margin:.7rem 0 .2rem"><input type="checkbox" id="ackAgree" style="margin-top:.25rem;width:1.1rem;height:1.1rem" /><span id="ackCheckLabel"></span></label>
      <div class="actions"><button class="btn ghost" id="ackCancel"></button><button class="btn" id="ackSign" disabled></button></div>
    </div></div>`;
  const close = () => host.innerHTML = '';
  const name = $('ackName'), chk = $('ackAgree'), btn = $('ackSign');
  const sync = () => { btn.disabled = !(chk.checked && name.value.trim().length >= 2); };
  const applyLang = (l) => {
    const t = C.text[l]; if (!t) return; lang = l;
    $('ackTitle').textContent = t.title;
    $('ackBody').innerHTML = `<p style="margin:.1rem 0 .6rem">${esc(t.intro)}</p>`
      + `<ol style="margin:.1rem 0 .6rem;padding-left:1.2rem;display:flex;flex-direction:column;gap:.45rem">${(t.points || []).map(p => `<li>${esc(p)}</li>`).join('')}</ol>`
      + `<p style="margin:.4rem 0 .15rem;font-weight:700">${esc(t.agreementHeading)}</p><p style="margin:0">${esc(t.agreement)}</p>`;
    $('ackNameLabel').textContent = t.ui.nameLabel;
    name.placeholder = t.ui.namePlaceholder;
    $('ackCheckLabel').textContent = t.checkbox;
    $('ackCancel').textContent = t.ui.notNow;
    $('ackSign').textContent = t.ui.sign;
    host.querySelectorAll('[data-lang]').forEach(b => b.classList.toggle('active', b.dataset.lang === l));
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

// Open the staffer's own signed acknowledgment PDF (auth-fetch → blob).
async function viewMySignedAck() {
  try {
    const res = await fetch('/api/timeclock/my-hours/ack/document', { headers: { Authorization: 'Bearer ' + S.token } });
    if (!res.ok) throw new Error('Could not open your signed form.');
    const url = URL.createObjectURL(await res.blob());
    window.open(url, '_blank');
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (e) { toast(e.message, true); }
}

// ══════════════════════ My Documents (review / e-sign) ════════════════════════
const DOC_CAT_LABEL = { disciplinary: 'Disciplinary', policy: 'Policy', onboarding: 'Onboarding', performance: 'Performance', general: 'Notice' };
const DOC_STATUS_BADGE = { pending: '<span class="badge">Not started</span>', viewed: '<span class="badge waiting">👀 Viewed</span>', signed: '<span class="badge seated">✓ Signed</span>', declined: '<span class="badge left">Declined</span>' };
const docDate = (s) => !s ? '' : new Date(s.length <= 10 ? s + 'T00:00:00' : s).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

async function refreshMyDocs() {
  try { const md = await api('/hrdocs/mine'); S.myDocCount = (md.documents || []).length; S.myDocPending = md.pending || 0; renderNav(); } catch { /* keep */ }
}

// Must-sign-first gate: surface any blocking document before the staffer continues.
async function checkDocGate() {
  let p; try { p = await api('/hrdocs/mine/pending'); } catch { return; }
  S.myDocPending = p.count || 0; renderNav();
  if (p.blocking && p.blocking.length) { openDocSignModal(p.blocking[0].assignment_id, { blocking: true, onDone: checkDocGate }); return; }
  if (p.clockin && p.clockin.length && !S._docClockinShown) { S._docClockinShown = true; openDocSignModal(p.clockin[0].assignment_id, { onDone: refreshMyDocs }); }
}

async function renderMyDocs() {
  const v = $('view'); v.innerHTML = '<div class="empty">Loading…</div>';
  let d; try { d = await api('/hrdocs/mine'); } catch (e) { v.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  S.myDocCount = (d.documents || []).length; S.myDocPending = d.pending || 0; renderNav();
  const card = (x) => {
    const act = x.status === 'signed' ? `<button class="btn ghost" data-doc-pdf="${x.assignment_id}">View signed copy</button>`
      : x.status === 'declined' ? `<button class="btn ghost" data-doc-open="${x.assignment_id}">Review again</button>`
        : `<button class="btn" data-doc-open="${x.assignment_id}">Open &amp; review</button>`;
    const due = x.due_date ? `<span class="badge ${x.status === 'signed' || x.status === 'declined' ? '' : 'waiting'}">Due ${docDate(x.due_date)}</span>` : '';
    return `<div class="card" style="padding:.8rem .9rem;margin-bottom:.5rem;border:1px solid var(--line,#eee);border-radius:12px">
      <div style="display:flex;justify-content:space-between;gap:.6rem;flex-wrap:wrap;align-items:flex-start">
        <div style="min-width:0"><div style="font-weight:800">${esc(x.title || '(Untitled)')}</div>
          <div class="muted" style="font-size:.8rem;margin-top:.15rem">${DOC_CAT_LABEL[x.category] || 'Document'} · assigned ${docDate(x.assigned_at)}${x.signed_at ? ` · signed ${docDate(x.signed_at)}` : ''}</div></div>
        <div style="display:flex;gap:.4rem;align-items:center;flex-wrap:wrap">${DOC_STATUS_BADGE[x.status] || ''}${due}</div></div>
      <div style="margin-top:.5rem;display:flex;gap:.4rem;flex-wrap:wrap">${act}</div></div>`;
  };
  const pending = (d.documents || []).filter(x => x.status === 'pending' || x.status === 'viewed');
  const done = (d.documents || []).filter(x => x.status === 'signed' || x.status === 'declined');
  v.innerHTML = `
    <div class="section-head"><h2>My Documents</h2></div>
    <p class="sub muted" style="margin:0 0 .6rem">Documents from management to review and sign. Your signed copies are kept on file.</p>
    ${pending.length ? `<div style="margin:.2rem 0 .6rem;padding:.6rem .8rem;border-radius:10px;background:var(--gold-soft);color:#92400e;font-weight:700">✍️ You have ${pending.length} document${pending.length === 1 ? '' : 's'} to review and sign.</div>` : ''}
    ${pending.map(card).join('') || '<p class="muted">Nothing to sign right now. 🎉</p>'}
    ${done.length ? `<h3 style="margin:1rem 0 .4rem">Signed &amp; past</h3>${done.map(card).join('')}` : ''}`;
  v.querySelectorAll('[data-doc-open]').forEach(b => b.onclick = () => openDocSignModal(+b.dataset.docOpen, { onDone: renderMyDocs }));
  v.querySelectorAll('[data-doc-pdf]').forEach(b => b.onclick = () => viewMyDocPdf(+b.dataset.docPdf));
}

async function viewMyDocPdf(aid) {
  try {
    const res = await fetch(`/api/hrdocs/mine/${aid}/pdf`, { headers: { Authorization: 'Bearer ' + S.token } });
    if (!res.ok) throw new Error('Could not open your signed copy.');
    const url = URL.createObjectURL(await res.blob()); window.open(url, '_blank'); setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (e) { toast(e.message, true); }
}

// The signing screen (read → type name → tick box → sign); optional written response
// and a decline option. `blocking` hides the "Later" escape for required-first docs.
async function openDocSignModal(aid, opts = {}) {
  let vd; try { vd = await api(`/hrdocs/mine/${aid}`); } catch (e) { toast(e.message, true); return; }
  if (vd.status === 'signed') { viewMyDocPdf(aid); return; }
  const host = $('modalHost');
  const filled = (vd.filled_langs && vd.filled_langs.length) ? vd.filled_langs : [vd.lang];
  const nav = (navigator.language || '').slice(0, 2).toLowerCase();
  let lang = filled.includes(vd.lang) ? vd.lang : (filled.includes(nav) ? nav : filled[0]);
  const LANGLBL = { en: 'English', es: 'Español', vi: 'Tiếng Việt' };
  const langBtns = filled.length > 1 ? filled.map(l => `<button type="button" class="btn ghost" data-dl="${l}" style="padding:.25rem .5rem;font-size:.85rem">${esc(LANGLBL[l] || l)}</button>`).join('') : '';
  host.innerHTML = `<div class="modal-bg"><div class="modal">
      <div style="display:flex;justify-content:space-between;gap:.5rem;align-items:center;flex-wrap:wrap"><h3 id="dsTitle" style="margin:0"></h3><div style="display:flex;gap:.3rem">${langBtns}</div></div>
      <div class="muted" id="dsMeta" style="font-size:.8rem;margin:.1rem 0 .3rem"></div>
      <div class="err" id="dsErr"></div>
      <div id="dsBody" style="max-height:42vh;overflow:auto;border:1px solid var(--line,#e5e7eb);border-radius:10px;padding:.75rem .9rem;margin:.4rem 0 .6rem;white-space:pre-wrap"></div>
      <div id="dsAttest" style="font-weight:700;margin:.3rem 0"></div>
      <div id="dsRespWrap" style="margin:.3rem 0;display:none"><label id="dsRespLabel" style="display:block;font-weight:700;margin:.1rem 0 .25rem"></label><textarea id="dsResp" rows="3" style="width:100%"></textarea></div>
      <label id="dsNameLabel" style="display:block;font-weight:700;margin:.4rem 0 .25rem"></label>
      <input id="dsName" type="text" autocomplete="name" value="${esc((S.user && S.user.name) || '')}" style="width:100%" />
      <label style="display:flex;gap:.55rem;align-items:flex-start;margin:.7rem 0 .2rem"><input type="checkbox" id="dsAgree" style="margin-top:.25rem;width:1.1rem;height:1.1rem" /><span id="dsCheck"></span></label>
      <div class="actions" style="justify-content:space-between;flex-wrap:wrap;gap:.4rem">
        <button class="btn ghost" id="dsDecline" style="color:#b91c1c"></button>
        <div style="display:flex;gap:.4rem">${opts.blocking ? '' : '<button class="btn ghost" id="dsLater"></button>'}<button class="btn" id="dsSign" disabled></button></div></div>
    </div></div>`;
  const close = () => host.innerHTML = '';
  const name = $('dsName'), chk = $('dsAgree'), btn = $('dsSign');
  const sync = () => { btn.disabled = !(chk.checked && name.value.trim().length >= 2); };
  const ui = () => (vd.ui && vd.ui[lang]) || (vd.ui && vd.ui.en) || {};
  const applyLang = (l) => {
    lang = l; const u = ui();
    $('dsTitle').textContent = (vd.bodies[l] && vd.bodies[l].title) || vd.title || '(Untitled)';
    $('dsMeta').textContent = `${DOC_CAT_LABEL[vd.category] || 'Document'}${vd.from ? ` · ${u.fromLabel || 'From'} ${vd.from}` : ''}${vd.due_date ? ` · ${u.dueLabel || 'Due'} ${docDate(vd.due_date)}` : ''}`;
    $('dsBody').textContent = (vd.bodies[l] && vd.bodies[l].body) || vd.body || '';
    $('dsAttest').textContent = (vd.attest && vd.attest[l]) || (vd.attest && vd.attest.en) || '';
    $('dsCheck').textContent = (vd.attest && vd.attest[l]) || (vd.attest && vd.attest.en) || '';
    $('dsNameLabel').textContent = u.nameLabel || 'Type your full name to sign';
    name.placeholder = u.namePlaceholder || '';
    $('dsSign').textContent = (vd.action_label && vd.action_label[l]) || (vd.action_label && vd.action_label.en) || 'Sign';
    $('dsDecline').textContent = u.decline || 'I decline to sign';
    if ($('dsLater')) $('dsLater').textContent = u.later || 'Later';
    $('dsRespLabel').textContent = u.responseLabel || '';
    $('dsResp').placeholder = u.responsePlaceholder || '';
    $('dsRespWrap').style.display = vd.allow_response ? '' : 'none';
    host.querySelectorAll('[data-dl]').forEach(b => b.classList.toggle('active', b.dataset.dl === l));
  };
  host.querySelectorAll('[data-dl]').forEach(b => b.onclick = () => applyLang(b.dataset.dl));
  name.oninput = sync; chk.onchange = sync;
  if ($('dsLater')) $('dsLater').onclick = close;
  host.querySelector('.modal-bg').onclick = (e) => { if (!opts.blocking && e.target.classList.contains('modal-bg')) close(); };
  btn.onclick = async () => {
    btn.disabled = true;
    try { await api(`/hrdocs/mine/${aid}/sign`, { method: 'POST', body: JSON.stringify({ full_name: name.value.trim(), agree: chk.checked, lang, response_text: $('dsResp') ? $('dsResp').value : '' }) }); close(); toast('Signed ✓ — thank you'); refreshMyDocs(); if (opts.onDone) opts.onDone(); }
    catch (e) { $('dsErr').textContent = e.message; sync(); }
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

// ── My Schedule: the staff member's own shifts (set by managers), by period ───
const schedTo12h = (t) => { if (!t || !/^\d{2}:\d{2}$/.test(t)) return ''; let [h, m] = t.split(':').map(Number); const ap = h < 12 ? 'AM' : 'PM'; h = h % 12 || 12; return `${h}:${String(m).padStart(2, '0')} ${ap}`; };
function schedSpanH(a, b) { if (!a || !b) return 0; const toM = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; }; let s = toM(a), e = toM(b); if (e <= s) e += 1440; return (e - s) / 60; }
function schedRangeLabel(resp) {
  const s = new Date(resp.start + 'T00:00:00'), e = new Date(resp.end + 'T00:00:00');
  if (resp.kind === 'daily') return s.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
  if (resp.kind === 'monthly') return s.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const f = (x) => x.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return `${f(s)} – ${f(e)}`;
}
function schedNav(dir) {
  const d = new Date(S.schedAnchor + 'T00:00:00');
  if (S.schedKind === 'daily') d.setDate(d.getDate() + dir);
  else if (S.schedKind === 'monthly') d.setMonth(d.getMonth() + dir);
  else d.setDate(d.getDate() + dir * (S.schedKind === 'biweekly' ? 14 : 7));
  S.schedAnchor = d.toISOString().slice(0, 10); renderMySchedule();
}
// Leads/managers (roles with the 'manage' cap) can switch to the whole location.
const canViewTeam = () => !!(S.user && Array.isArray(S.user.caps) && S.user.caps.includes('manage'));
// Per-job colour — same hash as the Management schedule so a given job reads the same
// colour in both apps. Hash → hue; the whole shift block takes this colour (white text).
function jobHue(name) { let h = 0; const s = String(name || ''); for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h % 360; }
function jobColor(name) { const h = jobHue(name); return { bg: `hsl(${h} 55% 40%)`, bd: `hsl(${h} 55% 30%)` }; }
// A manager can override a shift's colour (shifts.color); keys mirror the console's SCHED_COLORS.
const SCHED_COLORS = { purple: 275, blue: 215, teal: 185, green: 140, olive: 80, amber: 42, orange: 25, red: 5, pink: 330, gray: null };
function schedColorByKey(k) {
  if (!(k in SCHED_COLORS)) return null;
  const h = SCHED_COLORS[k];
  return h == null ? { bg: 'hsl(0 0% 45%)', bd: 'hsl(0 0% 35%)' } : { bg: `hsl(${h} 55% 40%)`, bd: `hsl(${h} 55% 30%)` };
}
// The colour to paint a scheduled shift: the manager's per-shift override if set, else the job colour.
function shiftColor(s) { return (s && s.color && schedColorByKey(s.color)) || (s && s.jobs && s.jobs.length ? jobColor(s.jobs[0].name) : null); }

// Read/unread eye for the Team schedule — has this person opened their own schedule
// since it last changed? (schedule_seen comes from the Management team endpoint.)
function schedSeenEye(s) {
  if (typeof s.schedule_seen === 'undefined') return '';
  const day = s.seen_at ? String(s.seen_at).slice(0, 10) : '';
  const title = s.schedule_seen ? ('Opened their schedule' + (day ? ' on ' + day : '')) : (day ? 'Hasn’t opened the latest schedule (last viewed ' + day + ')' : 'Hasn’t opened their schedule yet');
  return `<span class="sched-seen ${s.schedule_seen ? 'read' : 'unread'}" title="${esc(title)}" aria-label="${s.schedule_seen ? 'viewed' : 'not viewed'}">👁️</span>`;
}

async function renderMySchedule() {
  if (!S.schedAnchor) S.schedAnchor = new Date().toISOString().slice(0, 10);
  if (!canViewTeam()) S.schedScope = 'mine';
  const team = S.schedScope === 'team';
  const v = $('view'); v.innerHTML = '<div class="empty">Loading…</div>';
  let d;
  try { d = await api(`/myschedule${team ? '/team' : ''}?kind=${S.schedKind}&anchor=${S.schedAnchor}`); } catch (e) { v.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  const pill = (k, l) => `<button class="navbtn ${S.schedKind === k ? 'active' : ''}" data-sk="${k}">${l}</button>`;
  const byDay = {}; (d.shifts || []).forEach(s => { (byDay[s.shift_date] = byDay[s.shift_date] || []).push(s); });
  const work = (d.shifts || []).filter(s => s.kind === 'work');
  const totalMin = Math.round(work.reduce((n, s) => n + schedSpanH(s.start_time, s.end_time), 0) * 60);
  const kindLabel = (k) => ({ sick: '🤒 Sick Leave', vacation: '🏖 PTO', leave: '🚫 Unpaid Time Off' }[k] || k);
  const shiftLine = (s) => {
    const who = team ? `<span class="sched-who">${esc(s.user_name)}</span>${schedSeenEye(s)} ` : '';
    if (s.kind !== 'work') { const hrs = s.all_day ? 'all day' : (s.leave_hours ? `${s.leave_hours}h` : ''); return `<div class="sched-shift">${who}<span class="sched-leave">${kindLabel(s.kind)}${hrs ? ` · ${hrs}` : ''}</span></div>`; }
    const jobs = (s.jobs || []).map(j => esc(j.name)).join(', ');
    const brk = (s.breaks || []).length ? ` · <span class="sched-brk">${s.breaks.length} break${s.breaks.length > 1 ? 's' : ''}</span>` : '';
    const loc = (!team && s.location_name) ? ` <span class="sched-loc">${esc(s.location_name.replace('Pho Ha Noi — ', ''))}</span>` : '';
    // Colour the whole shift block: the manager's per-shift override if set, else by job.
    const c = shiftColor(s);
    const st = c ? ` style="background:${c.bg};border-color:${c.bd}"` : '';
    return `<div class="sched-shift work${c ? ' has-job' : ''}"${st}>${who}<span class="sched-time">${schedTo12h(s.start_time)} – ${schedTo12h(s.end_time)}</span>${jobs ? ` <span class="sched-jobs">${jobs}</span>` : ''}${brk}${loc}</div>`;
  };
  const dayCard = (iso) => {
    const dd = new Date(iso + 'T00:00:00');
    const label = dd.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
    const list = byDay[iso] || [];
    const body = list.length ? list.map(shiftLine).join('') : `<span class="sched-off">${team ? 'No one scheduled' : 'Off'}</span>`;
    return `<div class="sched-day${iso === d.today ? ' today' : ''}${list.length ? '' : ' isoff'}"><div class="sched-date">${label}${iso === d.today ? ' <span class="sched-todaytag">Today</span>' : ''}</div><div class="sched-body">${body}</div></div>`;
  };
  const locName = d.location ? esc((d.location.name || '').replace('Pho Ha Noi — ', '')) : '';
  const scopeToggle = canViewTeam() ? `<div class="seg" style="margin:0 0 .8rem;display:inline-flex">
      <button class="seg-btn ${!team ? 'active' : ''}" data-scope="mine">Mine</button>
      <button class="seg-btn ${team ? 'active' : ''}" data-scope="team">Team${team && locName ? ' · ' + locName : ''}</button>
    </div>` : '';
  v.innerHTML = `
    <div class="section-head"><h2>${team ? 'Team Schedule' : 'My Schedule'}</h2>
      <div style="display:flex;gap:.3rem;align-items:center"><button class="btn ghost" data-snav="-1">‹</button><span style="font-weight:700">${esc(schedRangeLabel(d))}</span><button class="btn ghost" data-snav="1">›</button></div></div>
    ${scopeToggle}
    ${team ? '' : '<div style="display:flex;gap:.5rem;flex-wrap:wrap;margin:0 0 .8rem"><button class="btn ghost" id="subAvail">📅 Submit availability</button><button class="btn" id="reqTimeOff">🏖 Request time off</button></div>'}
    <div class="subnav" style="margin:0 0 1rem;position:static">${pill('daily', 'Day')}${pill('weekly', 'Week')}${pill('biweekly', 'Bi-weekly')}${pill('monthly', 'Month')}</div>
    <div class="stats"><div class="stat"><div class="label">${team ? 'Shifts (team)' : 'Shifts'}</div><div class="value">${work.length}</div></div><div class="stat"><div class="label">${team ? 'Hours (team)' : 'Scheduled'}</div><div class="value">${fmtHrs(totalMin)}</div></div></div>
    <div class="sched-list">${(d.days || []).map(dayCard).join('') || '<div class="empty">No schedule for this period.</div>'}</div>
    ${team ? '' : '<div id="myAvailList"></div><div id="myReqList"></div>'}`;
  v.querySelectorAll('[data-sk]').forEach(b => b.onclick = () => { S.schedKind = b.dataset.sk; renderMySchedule(); });
  v.querySelectorAll('[data-snav]').forEach(b => b.onclick = () => schedNav(+b.dataset.snav));
  v.querySelectorAll('[data-scope]').forEach(b => b.onclick = () => { S.schedScope = b.dataset.scope; renderMySchedule(); });
  if ($('reqTimeOff')) $('reqTimeOff').onclick = () => staffLeaveModal();
  if ($('subAvail')) $('subAvail').onclick = () => staffAvailModal();
  if (!team) { renderMyAvail(); renderMyLeaveReqs(); }
}

// The staff member's own upcoming availability offers, listed under My Schedule.
async function renderMyAvail() {
  const host = $('myAvailList'); if (!host) return;
  let d; try { d = await api('/myschedule/availability/mine'); } catch { return; }
  const rows = d.availability || [];
  if (!rows.length) { host.innerHTML = ''; return; }
  const dd = (iso) => new Date(iso + 'T00:00:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  host.innerHTML = `<h3 style="margin:1.4rem 0 .5rem">📅 My availability</h3>
    ${rows.map(r => `<div class="req-row"><div><strong>${dd(r.avail_date)}</strong> · <span class="sched-avail">🟢 ${schedTo12h(r.start_time)} – ${schedTo12h(r.end_time)}</span>${r.note ? `<div class="muted" style="font-size:.8rem">${esc(r.note)}</div>` : ''}</div><button class="btn ghost sm" data-avwd="${r.id}">Withdraw</button></div>`).join('')}`;
  host.querySelectorAll('[data-avwd]').forEach(b => b.onclick = async () => {
    b.disabled = true;
    try { await api('/myschedule/availability/' + b.dataset.avwd + '/withdraw', { method: 'POST' }); toast('Availability withdrawn'); renderMyAvail(); }
    catch (e) { b.disabled = false; toast(e.message); }
  });
}

// Staff modal to submit one or more availability blocks (date + from–to).
function staffAvailModal() {
  const host = $('modalHost');
  const today = new Date().toISOString().slice(0, 10);
  const rowHtml = () => `<div class="av-row" data-arow="1" style="border:1px solid var(--line,#ddd);border-radius:10px;padding:.6rem;margin-bottom:.6rem">
      <label class="fld">Date<input class="av-date" type="date" value="${today}" min="${today}" /></label>
      <div style="display:flex;gap:.5rem">
        <label class="fld" style="flex:1">From<input class="av-start" type="time" value="09:00" /></label>
        <label class="fld" style="flex:1">To<input class="av-end" type="time" value="15:00" /></label>
      </div>
      <label class="fld">Note (optional)<input class="av-note" maxlength="300" placeholder="e.g. can open" /></label>
      <button type="button" class="btn ghost sm av-del">Remove</button>
    </div>`;
  host.innerHTML = `<div class="modal-bg"><div class="modal"><h3>Submit availability</h3>
    <p class="muted" style="font-size:.85rem;margin:.1rem 0 .7rem">Let your managers know when you're free to work extra on a day you're not scheduled.</p>
    <div class="err" id="mErr" style="display:none"></div>
    <div id="avRows">${rowHtml()}</div>
    <button type="button" class="btn ghost sm" id="avAdd" style="margin-bottom:.4rem">+ Add another day</button>
    <div class="actions"><button class="btn ghost" id="mCancel">Cancel</button><button class="btn" id="mOk">Submit</button></div>
  </div></div>`;
  const close = () => host.innerHTML = '';
  const wireRow = (row) => { row.querySelector('.av-del').onclick = () => { if (host.querySelectorAll('[data-arow]').length > 1) row.remove(); }; };
  host.querySelectorAll('[data-arow]').forEach(wireRow);
  $('avAdd').onclick = () => { const w = document.createElement('div'); w.innerHTML = rowHtml(); const row = w.firstElementChild; $('avRows').appendChild(row); wireRow(row); };
  $('mCancel').onclick = close;
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
  $('mOk').onclick = async () => {
    const err = $('mErr');
    const blocks = [...host.querySelectorAll('[data-arow]')].map(r => ({
      date: r.querySelector('.av-date').value,
      start_time: r.querySelector('.av-start').value,
      end_time: r.querySelector('.av-end').value,
      note: r.querySelector('.av-note').value.trim(),
    }));
    if (blocks.some(b => !b.date || !b.start_time || !b.end_time)) { err.style.display = ''; err.textContent = 'Each block needs a date, a start and an end time.'; return; }
    if (blocks.some(b => b.end_time <= b.start_time)) { err.style.display = ''; err.textContent = 'Each block’s end time must be after its start time.'; return; }
    $('mOk').disabled = true;
    try { const r = await api('/myschedule/availability', { method: 'POST', body: JSON.stringify({ blocks }) }); close(); toast(`Availability submitted — ${r.count} ${r.count === 1 ? 'day' : 'days'}`); renderMyAvail(); }
    catch (e) { err.style.display = ''; err.textContent = e.message; $('mOk').disabled = false; }
  };
}

// The staff member's own time-off requests, listed under My Schedule.
async function renderMyLeaveReqs() {
  const host = $('myReqList'); if (!host) return;
  let d; try { d = await api('/myschedule/leave-requests/mine'); } catch { return; }
  const reqs = d.requests || [];
  if (!reqs.length) { host.innerHTML = ''; return; }
  const kindLabel = (k) => k === 'leave' ? '🚫 Unpaid Time Off' : k === 'vacation' ? '🏖 PTO' : '🤒 Sick Leave';
  const stChip = (s) => `<span class="sched-status ${s}">${s}</span>`;
  const dd = (iso) => new Date(iso + 'T00:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const span = (r) => r.all_day ? (r.start_date === r.end_date ? dd(r.start_date) : `${dd(r.start_date)} – ${dd(r.end_date)}`) : `${dd(r.start_date)} · ${r.hours}h`;
  host.innerHTML = `<h3 style="margin:1.4rem 0 .5rem">My time-off requests</h3>
    ${reqs.map(r => `<div class="req-row"><div><strong>${kindLabel(r.kind)}</strong> · ${span(r)}${r.decision_note ? `<div class="muted" style="font-size:.8rem">“${esc(r.decision_note)}”</div>` : (r.reason ? `<div class="muted" style="font-size:.8rem">${esc(r.reason)}</div>` : '')}</div>${stChip(r.status)}</div>`).join('')}`;
}

// Staff modal to request vacation / sick leave.
function staffLeaveModal() {
  const host = $('modalHost');
  const today = new Date().toISOString().slice(0, 10);
  host.innerHTML = `<div class="modal-bg"><div class="modal"><h3>Request time off</h3>
    <div class="err" id="mErr" style="display:none"></div>
    <label class="fld">Type<select id="lrKind"><option value="leave">🚫 Unpaid Time Off</option><option value="sick">🤒 Sick Leave</option></select></label>
    <label class="fld">From<input id="lrStart" type="date" value="${today}" min="${today}" /></label>
    <label class="fld" id="lrEndWrap">To<input id="lrEnd" type="date" value="${today}" min="${today}" /></label>
    <label class="chk" style="display:flex;gap:.5rem;align-items:center;margin:.3rem 0"><input type="checkbox" id="lrAllDay" checked /> Full day(s)</label>
    <label class="fld" id="lrHoursWrap" hidden>Hours (single day)<input id="lrHours" type="number" min="0.5" step="0.5" value="4" /></label>
    <label class="fld">Reason (optional)<input id="lrReason" placeholder="e.g. family trip" /></label>
    <div class="actions"><button class="btn ghost" id="mCancel">Cancel</button><button class="btn" id="mOk">Submit</button></div>
  </div></div>`;
  const close = () => host.innerHTML = '';
  const allDay = $('lrAllDay');
  const sync = () => { $('lrHoursWrap').style.display = allDay.checked ? 'none' : ''; $('lrEndWrap').style.display = allDay.checked ? '' : 'none'; };
  allDay.onchange = sync; sync();
  $('lrStart').onchange = () => { if ($('lrEnd').value < $('lrStart').value) $('lrEnd').value = $('lrStart').value; };
  $('mCancel').onclick = close;
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
  $('mOk').onclick = async () => {
    const err = $('mErr');
    const body = { kind: $('lrKind').value, start_date: $('lrStart').value, end_date: allDay.checked ? $('lrEnd').value : $('lrStart').value, all_day: allDay.checked, hours: allDay.checked ? undefined : parseFloat($('lrHours').value), reason: $('lrReason').value.trim() };
    $('mOk').disabled = true;
    try { await api('/myschedule/leave-requests', { method: 'POST', body: JSON.stringify(body) }); close(); toast('Request submitted'); renderMyLeaveReqs(); }
    catch (e) { err.style.display = ''; err.textContent = e.message; $('mOk').disabled = false; }
  };
}

// Leads/managers (manage cap): review time-off requests in the Staff app.
let _staffReqStatus = 'pending';
async function refreshReqPending() {
  // Always ask — the endpoint reports can_review, so shift leads (whose role may lack
  // the manage cap) also get the Requests tab + badge in the Staff app.
  try { const d = await api('/myschedule/leave-requests/pending-count'); S.reqPending = d.count || 0; S.canReviewLeave = !!d.can_review; }
  catch { S.reqPending = 0; }
  if (S.user) renderNav();
}
async function renderStaffRequests() {
  const v = $('view');
  v.innerHTML = msgSegment('requests') + '<div class="empty">Loading…</div>';
  let d; try { d = await api('/myschedule/leave-requests?status=' + _staffReqStatus); } catch (e) { v.innerHTML = msgSegment('requests') + `<div class="empty">${esc(e.message)}</div>`; return; }
  S.reqPending = d.pending_count || 0; renderNav();
  const reqs = d.requests || [];
  const kindLabel = (k) => k === 'leave' ? '🚫 Unpaid Time Off' : k === 'vacation' ? '🏖 PTO' : '🤒 Sick Leave';
  const dd = (iso) => new Date(iso + 'T00:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const span = (r) => r.all_day ? (r.start_date === r.end_date ? dd(r.start_date) : `${dd(r.start_date)} – ${dd(r.end_date)}`) : `${dd(r.start_date)} · ${r.hours}h`;
  const seg = (k, l) => `<button class="navbtn ${_staffReqStatus === k ? 'active' : ''}" data-rs="${k}">${l}</button>`;
  const card = (r) => `<div class="req-row" style="flex-direction:column;align-items:stretch;gap:.5rem">
      <div><strong>${esc(r.user_name)}</strong> <span class="muted">${esc(r.user_role)}</span>${d.scope === 'all' && r.location_name ? ` · <span class="muted">${esc(r.location_name.replace('Pho Ha Noi — ', ''))}</span>` : ''}</div>
      <div>${kindLabel(r.kind)} · <strong>${span(r)}</strong></div>
      ${r.reason ? `<div class="muted" style="font-size:.85rem">📝 ${esc(r.reason)}</div>` : ''}
      ${r.status === 'pending'
        ? `<div style="display:flex;gap:.4rem"><button class="btn" data-ap="${r.id}">Approve</button><button class="btn ghost" data-rj="${r.id}">Reject</button></div>`
        : `<div><span class="sched-status ${r.status}">${r.status}</span>${r.decided_by_name ? ` <span class="muted">by ${esc(r.decided_by_name)}</span>` : ''}${r.decision_note ? ` <span class="muted">— ${esc(r.decision_note)}</span>` : ''}</div>`}
    </div>`;
  v.innerHTML = msgSegment('requests') + `
    <div class="section-head"><h2>Time-off Requests</h2></div>
    <div class="subnav" style="margin:0 0 1rem;position:static">${seg('pending', 'Pending')}${seg('approved', 'Approved')}${seg('rejected', 'Rejected')}${seg('all', 'All')}</div>
    ${reqs.length ? reqs.map(card).join('') : `<div class="empty">No ${_staffReqStatus === 'all' ? '' : _staffReqStatus + ' '}requests.</div>`}`;
  wireMsgSegment(v);
  v.querySelectorAll('[data-rs]').forEach(b => b.onclick = () => { _staffReqStatus = b.dataset.rs; renderStaffRequests(); });
  v.querySelectorAll('[data-ap]').forEach(b => b.onclick = () => decideStaffRequest(b.dataset.ap, 'approve'));
  v.querySelectorAll('[data-rj]').forEach(b => b.onclick = () => decideStaffRequest(b.dataset.rj, 'reject'));
}
function decideStaffRequest(id, decision) {
  const host = $('modalHost');
  const approve = decision === 'approve';
  host.innerHTML = `<div class="modal-bg"><div class="modal"><h3>${approve ? 'Approve' : 'Reject'} request</h3>
    <p class="sub" style="margin:.1rem 0 .6rem">${approve ? 'Their schedule will show these leave hours, and they’ll be notified.' : 'Nothing changes on the schedule. They’ll be notified.'}</p>
    <div class="err" id="mErr" style="display:none"></div>
    <label class="fld">Note (optional)<input id="drNote" placeholder="${approve ? 'e.g. enjoy!' : 'e.g. need coverage'}" /></label>
    <div class="actions"><button class="btn ghost" id="mCancel">Cancel</button><button class="btn" id="mOk">${approve ? 'Approve' : 'Reject'}</button></div>
  </div></div>`;
  const close = () => host.innerHTML = '';
  $('mCancel').onclick = close;
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
  $('mOk').onclick = async () => {
    $('mOk').disabled = true;
    try {
      await api(`/myschedule/leave-requests/${id}/decide`, { method: 'POST', body: JSON.stringify({ decision, note: $('drNote').value.trim() }) });
      close(); toast(approve ? 'Approved — staff notified' : 'Rejected — staff notified');
      await refreshReqPending(); renderStaffRequests();
    } catch (e) { const err = $('mErr'); err.style.display = ''; err.textContent = e.message; $('mOk').disabled = false; }
  };
}

// ── My Tasks: the staff member's day-task assignments (any role) ──────────────
async function renderMyTasks() {
  const v = $('view');
  let d;
  try { d = await api('/mytasks'); } catch (e) { v.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  if (d.tasks && d.tasks[0] && d.tasks[0].location_name) { const b = $('locName'); b.textContent = '📍 ' + d.tasks[0].location_name.replace('Pho Ha Noi — ', ''); b.classList.remove('hidden'); }
  const { done, total } = d.summary;
  const pct = total ? Math.round(done / total * 100) : 0;
  const day = (() => { const dt = new Date(d.date + 'T00:00:00'); return isNaN(dt) ? d.date : dt.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' }); })();
  while (_mtPhotoUrls.length) URL.revokeObjectURL(_mtPhotoUrls.pop());   // free the last render's blob URLs
  const cards = d.tasks.length ? d.tasks.map(mtCard).join('') : '<div class="sv-empty">No tasks assigned for today — enjoy your shift.</div>';
  v.innerHTML = `
    <div class="sv-head">
      <div><div class="sv-hi">My Tasks</div><div class="muted">${esc(day)} · ${done}/${total} done</div></div>
      ${total ? `<div class="mt-ring${done === total ? ' full' : ''}">${pct}%</div>` : ''}
    </div>
    ${cards}`;
  v.querySelectorAll('[data-start]').forEach(b => b.onclick = () => mtStart(b.dataset.start));
  v.querySelectorAll('[data-done]').forEach(b => b.onclick = () => mtDone(b.dataset.done, true));
  v.querySelectorAll('[data-undo]').forEach(b => b.onclick = () => mtDone(b.dataset.undo, false));
  v.querySelectorAll('[data-check]').forEach(b => b.onclick = () => mtDone(b.dataset.check, b.getAttribute('aria-checked') !== 'true'));
  v.querySelectorAll('[data-up]').forEach(i => i.onchange = () => { if (i.files && i.files.length) mtUpload(i.dataset.up, i.files); });
  v.querySelectorAll('[data-photos]').forEach(el => loadTaskPhotos(el.dataset.photos, el, el.dataset.editable === '1'));
  v.querySelectorAll('[data-comments]').forEach(el => loadTaskComments(el.dataset.comments, el, el.dataset.editable === '1'));
}

// A day task moves to-do → (Start) in progress → (Done) done. A proof photo can be
// attached any time before Done and is shown as a thumbnail once stored.
function mtCard(t) {
  const time = t.task_time ? `<span class="mt-time">${esc(t.task_time)}</span>` : '';
  const meta = [t.department, t.est_minutes ? `~${t.est_minutes}m` : '', t.complexity].filter(Boolean).join(' · ');
  const inProgress = !t.done && t.started_at;
  const nphotos = t.photo_count || 0;
  const ncomments = t.comment_count || 0;
  // A strip of proof-photo thumbnails, filled lazily once the card is on screen.
  const photos = nphotos ? `<div class="mt-photos" data-photos="${t.id}" data-editable="${!t.done && inProgress ? 1 : 0}"></div>` : '';
  // Comments / feedback: existing notes + (while the task isn't done) a composer.
  const comments = (ncomments || !t.done) ? `<div class="mt-comments" data-comments="${t.id}" data-editable="${!t.done ? 1 : 0}"></div>` : '';
  let status = '';
  if (t.done && t.verified) status = `<span class="mt-stamp ok">✓ Verified${t.verified_by_name ? ' by ' + esc(t.verified_by_name) : ''}</span>`;
  else if (t.done) status = `<span class="mt-stamp ok">✓ Done ${esc(fmtT(t.done_at))}</span> <span class="mt-stamp" style="opacity:.75">· awaiting manager review</span>`;
  else if (inProgress) status = `<span class="mt-stamp">▶ Started ${esc(fmtT(t.started_at))}</span>`;
  let actions;
  if (t.done) {
    actions = `<button class="mt-btn ghost" data-undo="${t.id}">Undo</button>`;
  } else if (inProgress) {
    actions = `<label class="mt-btn photo">${nphotos ? '📷 Add more' : '📷 Add proof photos'}<input type="file" accept="image/*" capture="environment" multiple data-up="${t.id}" hidden></label>
      <button class="mt-btn done" data-done="${t.id}">✓ Done</button>`;
  } else {
    actions = `<button class="mt-btn start" data-start="${t.id}">▶ Start</button>`;
  }
  return `<div class="mt-card${t.done ? ' done' : inProgress ? ' active' : ''}" data-id="${t.id}">
    <div class="mt-body">
      <div class="mt-name">${time}${esc(t.name)}</div>
      ${meta ? `<div class="muted mt-meta">${esc(meta)}</div>` : ''}
      ${t.description ? `<div class="mt-desc">${esc(t.description)}</div>` : ''}
      ${status ? `<div class="mt-status">${status}</div>` : ''}
      ${photos}
      ${comments}
      <div class="mt-actions">${actions}</div>
    </div>
    <button type="button" class="mt-check${t.done ? ' on' : ''}" data-check="${t.id}" role="checkbox" aria-checked="${t.done ? 'true' : 'false'}" title="${t.done ? 'Done — tap to undo' : 'Mark done'}">
      <span class="mt-box">${t.done ? '✓' : ''}</span>
      <span class="mt-check-lbl">Done</span>
    </button>
  </div>`;
}
function fmtT(iso) { if (!iso) return ''; const d = new Date(iso.replace(' ', 'T') + 'Z'); return isNaN(d) ? '' : d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }
async function mtStart(id) { try { await api(`/mytasks/${id}/start`, { method: 'PUT', body: '{}' }); renderMyTasks(); } catch (e) { toast(e.message, true); } }
async function mtDone(id, done) {
  mtMarkDone(id, done);   // tick the Done-status checkbox right away — don't wait for the round-trip
  try { await api(`/mytasks/${id}/done`, { method: 'PUT', body: JSON.stringify({ done }) }); renderMyTasks(); }
  catch (e) { toast(e.message, true); renderMyTasks(); }   // re-sync from server if the save failed
}
// Optimistic UI: flip the card's done state (checkbox + strike-through + header count)
// in place so the check lands the instant staff taps Done, ahead of the server reply.
function mtMarkDone(id, done) {
  const card = document.querySelector(`.mt-card[data-id="${id}"]`);
  if (!card) return;
  const wasDone = card.classList.contains('done');
  if (wasDone === done) return;
  card.classList.toggle('done', done);
  card.classList.remove('active');
  const box = card.querySelector('.mt-check');
  if (box) {
    box.classList.toggle('on', done);
    box.setAttribute('aria-checked', done ? 'true' : 'false');
    box.title = done ? 'Done — tap to undo' : 'Mark done';
    const mark = box.querySelector('.mt-box'); if (mark) mark.textContent = done ? '✓' : '';
  }
  const sub = document.querySelector('.sv-head .muted');   // "… · 3/5 done"
  if (sub) {
    const m = sub.textContent.match(/(\d+)\/(\d+) done/);
    if (m) { const n = Math.max(0, Math.min(+m[2], +m[1] + (done ? 1 : -1))); sub.textContent = sub.textContent.replace(/\d+\/\d+ done/, `${n}/${m[2]} done`); }
  }
}

// Upload one or more proof photos: POST each file's raw bytes in turn (the server
// appends them, up to its per-task cap). Not through api() because that forces JSON.
async function mtUpload(id, files) {
  const list = [...files].filter(f => /^image\//.test(f.type));
  if (!list.length) { toast('Please choose image files.', true); return; }
  toast(list.length > 1 ? `Uploading ${list.length} photos…` : 'Uploading photo…');
  let ok = 0, err = '';
  for (const file of list) {
    try {
      const res = await fetch(`/api/mytasks/${id}/photo`, {
        method: 'POST',
        headers: { 'Content-Type': file.type, Authorization: 'Bearer ' + S.token },
        body: file,
      });
      if (res.status === 401 && S.token) { forceRelogin(); return; }
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { err = d.error || 'Upload failed'; break; }
      ok++;
    } catch (e) { err = e.message; break; }
  }
  if (err) toast(err, true); else toast(ok > 1 ? `${ok} photos added` : 'Proof photo added');
  renderMyTasks();
}
const _mtPhotoUrls = [];
// Load a task's proof-photo thumbnails into its strip; each opens full-size on tap,
// and (while the task is in progress) can be removed with its ✕ button.
async function loadTaskPhotos(id, el, editable) {
  let d;
  try { d = await api(`/mytasks/${id}/photos`); } catch { return; }
  if (!d.photos || !d.photos.length) { el.remove(); return; }
  el.innerHTML = '';
  for (const p of d.photos) {
    const fig = document.createElement('div'); fig.className = 'mt-thumb';
    const img = document.createElement('img'); img.className = 'mt-photo'; img.alt = 'Proof photo';
    fig.appendChild(img);
    if (editable) {
      const x = document.createElement('button');
      x.type = 'button'; x.className = 'mt-thumb-rm'; x.textContent = '✕'; x.title = 'Remove photo';
      x.onclick = (e) => { e.stopPropagation(); mtRemovePhoto(id, p.id); };
      fig.appendChild(x);
    }
    el.appendChild(fig);
    try {
      const res = await fetch(`/api/mytasks/${id}/photo/${p.id}`, { headers: { Authorization: 'Bearer ' + S.token } });
      if (!res.ok) continue;
      const url = URL.createObjectURL(await res.blob()); _mtPhotoUrls.push(url);
      img.src = url; img.onclick = () => mtLightbox(url);
    } catch { /* one thumbnail failing is fine */ }
  }
}
async function mtRemovePhoto(id, pid) {
  try { await api(`/mytasks/${id}/photo/${pid}`, { method: 'DELETE' }); toast('Photo removed'); renderMyTasks(); }
  catch (e) { toast(e.message, true); }
}

// Load a task's comments/feedback into its block: each shows author · time · body
// (own comments get a ✕ while the task isn't done), and — when editable — a composer.
async function loadTaskComments(id, el, editable) {
  let d;
  try { d = await api(`/mytasks/${id}/comments`); } catch { return; }
  const list = (d.comments || []).map(c => {
    const mine = String(c.author_id) === String(S.user.id);
    const rm = (editable && mine) ? `<button type="button" class="mt-cm-rm" title="Remove" data-rmc="${c.id}">✕</button>` : '';
    return `<div class="mt-cm"><div class="mt-cm-head"><strong>${esc(c.author_name || 'Staff')}</strong><span>${esc(mtCommentTime(c.created_at))}</span>${rm}</div><div class="mt-cm-body">${esc(c.body)}</div></div>`;
  }).join('');
  const composer = editable
    ? `<div class="mt-cm-add"><input type="text" class="mt-cm-input" maxlength="1000" placeholder="Add a comment or feedback…" data-cin="${id}"><button type="button" class="mt-btn ghost mt-cm-send" data-caddid="${id}">Comment</button></div>`
    : '';
  if (!list && !composer) { el.remove(); return; }
  el.innerHTML = `<div class="mt-cm-label">💬 Comments &amp; feedback</div>${list}${composer}`;
  el.querySelectorAll('[data-rmc]').forEach(b => b.onclick = () => mtRemoveComment(id, b.dataset.rmc));
  const input = el.querySelector('[data-cin]');
  const send = el.querySelector('[data-caddid]');
  if (send && input) {
    send.onclick = () => mtAddComment(id, input);
    input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); mtAddComment(id, input); } };
  }
}
// A manager's feedback arrived on this task — refresh just its Comments & feedback
// block in place, keeping any reply the staff member is mid-typing. If the block
// isn't on screen yet (e.g. a finished task that had no comments), re-render the
// list so it appears. Returns true when something was shown.
function refreshTaskComments(taskId) {
  const el = document.querySelector(`[data-comments="${taskId}"]`);
  if (!el) { if (S.view === 'mytasks') renderMyTasks(); return true; }
  const draft = el.querySelector('[data-cin]');
  const keep = draft ? draft.value : '';
  const wasFocused = draft && document.activeElement === draft;
  Promise.resolve(loadTaskComments(taskId, el, el.dataset.editable === '1')).then(() => {
    const ni = document.querySelector(`[data-comments="${taskId}"] [data-cin]`);
    if (ni && keep) { ni.value = keep; if (wasFocused) { ni.focus(); try { ni.setSelectionRange(keep.length, keep.length); } catch { /* not text-selectable */ } } }
  });
  return true;
}
function mtCommentTime(iso) { if (!iso) return ''; const d = new Date(iso.replace(' ', 'T') + 'Z'); return isNaN(d) ? '' : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); }
async function mtAddComment(id, input) {
  const body = (input.value || '').trim();
  if (!body) { toast('Write a comment first.', true); return; }
  try { await api(`/mytasks/${id}/comment`, { method: 'POST', body: JSON.stringify({ body }) }); input.value = ''; toast('Comment added'); renderMyTasks(); }
  catch (e) { toast(e.message, true); }
}
async function mtRemoveComment(id, cid) {
  try { await api(`/mytasks/${id}/comment/${cid}`, { method: 'DELETE' }); toast('Comment removed'); renderMyTasks(); }
  catch (e) { toast(e.message, true); }
}

function mtLightbox(src) {
  if (!src) return;
  const o = document.createElement('div'); o.className = 'mt-lightbox';
  const img = document.createElement('img'); img.src = src; img.alt = 'Proof photo';
  o.appendChild(img); o.onclick = () => o.remove(); document.body.appendChild(o);
}

// ── Server view: my tables, checks, claim queue, covers + tips ────────────────
async function renderServer() {
  const v = $('view');
  let data, tally;
  try { [data, tally] = await Promise.all([api('/service'), api('/service/me/tally')]); }
  catch (e) { v.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  if (data.location) { const b = $('locName'); b.textContent = '📍 ' + data.location.name.replace('Pho Ha Noi — ', ''); b.classList.remove('hidden'); }
  const me = String(S.user.id);
  const mine = [...(data.lists.in_service || []), ...(data.lists.paying || [])].filter(t => String(t.server_id) === me);
  const rank = (t) => t.stage === 'paying' ? 1e9 : (t.minutes_to_check == null ? 1e8 : t.minutes_to_check);
  mine.sort((a, b) => rank(a) - rank(b));
  const dueMine = mine.filter(t => t.stage === 'in_service' && t.check_due);
  const claim = data.lists.seated || [];
  const toBus = data.to_bus || [];
  S.svById = {}; [...mine, ...claim, ...toBus].forEach(t => S.svById[t.id] = t);

  const hero = dueMine.length ? `<div class="sv-hero"><div class="sv-hero-h">⏰ Needs a check now</div>${dueMine.map(t => `
    <div class="sv-hero-row"><span class="sv-tnum">T${esc(t.table_label || '?')}</span>
      <span class="sv-hero-info">${esc(t.guest_name || 'Guest')} · ${t.party_size}👤 · <b>overdue ${Math.abs(t.minutes_to_check)}m</b></span>
      <button class="sv-btn go" data-act="check" data-vid="${t.id}">✓ Checked</button></div>`).join('')}</div>` : '';

  const myCards = mine.length ? mine.map(svServerCard).join('') : '<div class="sv-empty">No tables yet — claim one below.</div>';
  const claimCards = claim.length ? claim.map((t, i) => `<div class="sv-row${i === 0 ? ' first' : ''}">
      <span class="sv-tnum sm">T${esc(t.table_label || '?')}</span>
      <span class="sv-row-info">${esc(t.guest_name || 'Guest')} · ${t.party_size}👤<br><span class="muted">seated ${t.seated_min_ago ?? 0}m ago</span></span>
      <button class="sv-btn claim" data-act="claim" data-vid="${t.id}">Claim</button></div>`).join('') : '<div class="sv-empty">No open tables to claim.</div>';
  const busSection = toBus.length ? `<div class="sv-sec-h">To bus <span class="sv-n">${toBus.length}</span></div>${toBus.map(t => `<div class="sv-row">
      <span class="sv-tnum sm">T${esc(t.table_label || '?')}</span>
      <span class="sv-row-info">${esc(t.guest_name || '')} <span class="muted">· ready to clear</span></span>
      <button class="sv-btn" data-act="bussed" data-vid="${t.id}">✓ Bussed</button></div>`).join('')}` : '';

  v.innerHTML = `
    <div class="sv-head">
      <div><div class="sv-hi">Hi, ${esc((S.user.name || '').split(' ')[0])}</div><div class="muted">${mine.length} table${mine.length !== 1 ? 's' : ''} · ${tally.open_tables} open</div></div>
      <div class="sv-stats"><div><b>${tally.covers}</b><span>covers</span></div><div><b>$${(tally.tips || 0).toFixed(2)}</b><span>tips</span></div><div><b>🚶 ${(data.summary && data.summary.walkins_today) || 0}</b><span>walk-ins</span></div></div>
    </div>
    ${hero}
    <div class="sv-sec-h">My tables</div>${myCards}
    <div class="sv-sec-h">Open to claim <span class="muted" style="font-weight:400">· whole floor, oldest first</span></div>${claimCards}
    ${busSection}`;
  v.querySelectorAll('[data-act]').forEach(b => b.onclick = () => svAction(b.dataset.act, +b.dataset.vid));
}

function svServerCard(t) {
  const paying = t.stage === 'paying';
  const chk = paying ? '<span class="sv-pay">paying</span>'
    : (t.minutes_to_check == null ? '' : (t.check_due ? `<b class="sv-due">check overdue ${Math.abs(t.minutes_to_check)}m</b>` : `check in ${t.minutes_to_check}m`));
  const actions = paying
    ? `<button class="sv-btn go wide" data-act="done" data-vid="${t.id}">✓ Done</button>`
    : `<button class="sv-btn go" data-act="check" data-vid="${t.id}">✓ Check</button><button class="sv-btn" data-act="pay" data-vid="${t.id}">To pay</button><button class="sv-btn" data-act="done" data-vid="${t.id}">Done</button>`;
  return `<div class="sv-card${t.check_due ? ' due' : ''}">
    <div class="sv-card-top"><span class="sv-tnum">T${esc(t.table_label || '?')}</span>
      <div class="sv-card-info"><div class="sv-g">${esc(t.guest_name || 'Guest')} · ${t.party_size}👤</div><div class="muted">${chk}</div></div></div>
    <div class="sv-actions">${actions}</div>
    <div class="sv-flags">
      <button class="sv-flag${t.help_flag ? ' on' : ''}" data-act="help" data-vid="${t.id}">${t.help_flag ? '✋ Help raised' : '✋ Call for help'}</button>
      <button class="sv-flag${t.bus_flag ? ' on' : ''}" data-act="bus" data-vid="${t.id}">${t.bus_flag ? '🧹 Bus pinged' : '🧹 Ready to bus'}</button>
    </div></div>`;
}

async function svAction(act, vid) {
  const t = (S.svById || {})[vid] || {};
  const put = (path, body) => api(`/service/${vid}/${path}`, { method: 'PUT', body: JSON.stringify(body || {}) });
  try {
    if (act === 'done') return svDoneModal(vid);
    if (act === 'check') { await put('check'); toast('Checked'); }
    else if (act === 'pay') { await put('pay'); toast('Moved to paying'); }
    else if (act === 'claim') { await put('claim'); toast('Table claimed'); }
    else if (act === 'help') { await put('help', { on: !t.help_flag }); toast(t.help_flag ? 'Help cleared' : 'Manager notified'); }
    else if (act === 'bus') { await put('bus', { on: !t.bus_flag }); toast(t.bus_flag ? 'Bus canceled' : 'Busser pinged'); }
    else if (act === 'bussed') { await put('bus', { on: false }); toast('Table cleared'); }
    renderServer();
  } catch (e) { toast(e.message, true); }
}

function svDoneModal(vid) {
  modal('Close table', `<label>Tip (optional)</label><input id="svTip" type="number" min="0" step="0.01" inputmode="decimal" placeholder="0.00" style="width:100%" />`,
    async () => { const tip = ($('svTip').value || '').trim(); await api(`/service/${vid}/done`, { method: 'PUT', body: JSON.stringify(tip ? { tip_amount: tip } : {}) }); toast('Table done'); renderServer(); }, 'Done');
}

// ── Live table map (status is the source of truth in the Management app) ──────
const TABLE_STATUS = {
  available: ['Available', '#16a34a', '#dcfce7'],
  waiting_to_order: ['Waiting to order', '#2b5bd7', '#e7eefc'],
  served: ['Served', '#0e7490', '#e0f2fe'],
  waiting_to_pay: ['Waiting to pay', '#b4630b', '#fdecd8'],
  cleaning: ['Cleaning up', '#6b7280', '#ededed'],
};
// Live service-flow buckets the Table Map paints by — synced to the Management
// Floor Plan: Available · Seated · Awaiting food · Ready to pay (+ Cleaning).
const DISPLAY_STATUS = {
  available: ['Available', '#16a34a', '#dcfce7'],
  seated: ['Seated', '#2b5bd7', '#e7eefc'],
  awaiting_food: ['Awaiting food', '#c2410c', '#ffedd5'],
  ready_to_pay: ['Paid', '#6d28d9', '#ede9fe'],
  cleaning: ['Cleaning up', '#6b7280', '#ededed'],
};
const LEGACY_DISPLAY = { available: 'available', waiting_to_order: 'seated', served: 'ready_to_pay', waiting_to_pay: 'ready_to_pay', cleaning: 'cleaning' };
const dispKey = (t) => t.display || LEGACY_DISPLAY[t.status] || 'available';
const dispOf = (t) => DISPLAY_STATUS[dispKey(t)] || DISPLAY_STATUS.available;
// A table's caption span, shrunk to fit inside the circle for a long label (matches the Floor Board).
function ftLabel(label) {
  const s = String(label == null ? '' : label);
  const fs = s.length > 3 ? ` style="font-size:${Math.max(0.34, 2.4 / s.length).toFixed(2)}rem"` : '';
  return `<span class="ftable-l"${fs}>${esc(s)}</span>`;
}
// Guest count is optional to display — governs the party-size chip on the Table
// Map. Stored per-device; tooltips always keep the detail on hover.
function showGuests() { return localStorage.getItem('phn_show_guests') !== '0'; }
function toggleGuests() { localStorage.setItem('phn_show_guests', showGuests() ? '0' : '1'); }
function statusTableEl(t) {
  const [lbl, c, bg] = dispOf(t);
  const occ = dispKey(t) !== 'available';
  const sub = occ ? `${showGuests() && t.party_size ? t.party_size + '\u{1F464}' : ''}${t.minutes_to_free != null ? ' ~' + t.minutes_to_free + 'm' : ''}`.trim() : `${t.seats}p`;
  const chk = t.stage === 'in_service' && t.minutes_to_check != null ? (t.check_due ? ' \u00b7 check overdue ' + Math.abs(t.minutes_to_check) + 'm' : ' \u00b7 check in ' + t.minutes_to_check + 'm') : '';
  const tip = occ ? lbl + (t.guest_name ? ' \u00b7 ' + esc(t.guest_name) : '') + (t.party_size ? ' \u00b7 ' + t.party_size + ' guests' : '') + (t.server_name ? ' \u00b7 ' + esc(t.server_name) : '') + chk : 'available, ' + t.seats + ' seats';
  const srv = t.server_name ? `<span class="ftable-srv">${esc(t.server_name.split(' ')[0])}</span>` : '';
  const badge = t.check_due ? '<span class="ftable-due">\u23f0</span>' : '';
  return `<div class="ftable ${t.shape === 'square' ? 'sq' : ''}${t.check_due ? ' due' : ''}" data-tbl="${t.id}" style="left:${t.pos_x}%;top:${t.pos_y}%;--ac:${c};--abg:${bg}" title="${esc(t.label)} \u00b7 ${tip}">${ftLabel(t.label)}<span class="ftable-s">${esc(sub)}</span>${badge}${srv}</div>`;
}
function fpBoardHtml(fp) {
  const all = fp.areas.flatMap(a => a.tables);
  return `${roomSvg(fp.room_outline)}${areaBands(fp)}${all.map(statusTableEl).join('') || '<div class="fp-empty">No tables set up \u2014 add them in the Management app.</div>'}`;
}
function statusLegend(fp) {
  const all = fp.areas.flatMap(a => a.tables);
  return `<div class="fp-legend">${Object.entries(DISPLAY_STATUS).map(([k, [l, c]]) => `<span class="fp-leg"><span class="fp-dot" style="background:${c}"></span>${l} <span class="fp-leg-n">${all.filter(t => dispKey(t) === k).length}</span></span>`).join('')}</div>`;
}

// The Table Map view (Front Desk): live status, tap to seat / change status.
async function renderTables() {
  let fp;
  try { fp = await api(q('/floormap')); } catch (e) { $('view').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  const sm = fp.summary || { available: 0, occupied: 0, tables: 0 };
  const canEdit = canEditFloor(S.user.role);   // kitchen roles get a read-only floor
  $('view').innerHTML = `
    <div class="section-head"><h2>Table Map</h2>
      <div style="display:flex;gap:.4rem;align-items:center"><span class="badge seated">${sm.available} available</span> <span class="badge ${sm.occupied ? 'waiting' : 'left'}">${sm.occupied} occupied</span><button class="btn sm ghost" id="tmGuests">${showGuests() ? '👤 Guests shown' : '👤 Guests hidden'}</button></div></div>
    ${statusLegend(fp)}
    <p class="sub" style="margin:.1rem 0 .6rem">${canEdit ? 'Tap an available table to seat a guest; tap an occupied table to change its status.' : 'Live table status — view only.'}</p>
    <div class="floor-board${canEdit ? '' : ' readonly'}" id="fpBoard"${fbStyle(fp)}>${fpBoardHtml(fp)}</div>`;
  $('tmGuests').onclick = () => { toggleGuests(); renderTables(); };
  if (canEdit) $('view').querySelectorAll('[data-tbl]').forEach(el => el.onclick = () => {
    const t = fp.areas.flatMap(a => a.tables).find(x => String(x.id) === String(el.dataset.tbl));
    if (dispKey(t) === 'available') seatAtTable(t.id, t.label, t.seats, () => renderTables());
    else tableStatusModal(t, () => renderTables());
  });
}
// Seat directly at a chosen table (no waiting-list party).
function seatAtTable(tid, label, seats, after) {
  modal(`Seat at table ${label}`, `<label>Guest name (optional)</label><input id="fGuest" placeholder="Name" /><label>Party size</label><input id="fSize" type="number" min="1" max="${seats}" value="${Math.min(seats, 2)}" />`,
    async () => { await api(`/floormap/tables/${tid}/seat`, { method: 'PUT', body: JSON.stringify({ guest_name: $('fGuest').value.trim(), party_size: $('fSize').value }) }); toast(`Seated at ${label}`); after(); }, 'Seat');
}
function tableStatusModal(t, after) {
  const host = $('modalHost');
  const [lbl] = dispOf(t);
  const btns = [['waiting_to_order', 'Waiting to order'], ['served', 'Served'], ['waiting_to_pay', 'Waiting to pay'], ['cleaning', 'Cleaning up']]
    .map(([k, l]) => `<button class="btn ${t.status === k ? '' : 'ghost'}" data-st="${k}" style="justify-content:flex-start">${t.status === k ? '\u25cf ' : ''}${l}</button>`).join('');
  host.innerHTML = `<div class="modal-bg"><div class="modal"><h3>Table ${esc(t.label)} \u2014 ${lbl}</h3>
    <p class="sub" style="margin:.1rem 0 .6rem">${t.guest_name ? esc(t.guest_name) + ' \u00b7 ' : ''}${t.party_size ? t.party_size + ' guests \u00b7 ' : ''}${t.minutes_to_free != null ? 'free in ~' + t.minutes_to_free + ' min' : ''}</p>
    <div style="display:grid;gap:.4rem">${btns}</div>
    <div class="actions"><button class="btn ghost" id="mCancel">Close</button><button class="btn green" id="fpFree">\u2713 Free the table</button></div></div></div>`;
  const close = () => host.innerHTML = '';
  $('mCancel').onclick = close;
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
  const set = async (s) => { try { await api(`/floormap/tables/${t.id}/status`, { method: 'PUT', body: JSON.stringify({ status: s }) }); toast('Updated'); close(); after(); } catch (e) { toast(e.message, true); } };
  host.querySelectorAll('[data-st]').forEach(b => b.onclick = () => set(b.dataset.st));
  $('fpFree').onclick = () => set('available');
}

let activityFilter = 'all';
async function renderActivity() {
  let all;
  try { all = await api(q('/activity-feed?range=day')); }   // today only; q() adds location_id
  catch (e) { $('view').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  const match = (r) => activityFilter === 'all' ? true
    : activityFilter === 'logins' ? r.path === '/api/auth/login'
      : activityFilter === 'checkins' ? r.path === '/api/public/checkin'
        : (r.status === 401 || r.status === 403);
  const rows = all.filter(match);
  const sBadge = (s) => s >= 500 ? 'left' : s >= 400 ? 'waiting' : 'seated';
  const label = (r) => {
    if (r.path === '/api/auth/login') return r.status === 200 ? 'signed in' : 'sign-in failed';
    if (r.path === '/api/public/checkin') return 'customer self check-in';
    return `${r.method} ${r.path.replace('/api/waitlist', '').replace('/api', '')}`;
  };
  const tab = (k, l) => `<button class="navbtn ${activityFilter === k ? 'active' : ''}" data-af="${k}">${l}</button>`;
  $('view').innerHTML = `
    <div class="section-head"><h2>Activity Log <span style="font-weight:400;color:var(--muted);font-size:.9rem">— today · ${rows.length}</span></h2>
      <div style="display:flex;gap:.25rem;align-items:center">${tab('all', 'All')}${tab('logins', 'Logins')}${tab('checkins', 'Check-ins')}${tab('denied', 'Denied')}<button class="btn" id="expCsv" style="padding:.4rem .7rem;margin-left:.4rem">⬇ Export CSV</button></div></div>
    <p style="color:var(--muted);font-size:.85rem;margin:0 0 1rem">Every sign-in, change, and blocked attempt — who, what, status and IP. Read-only page views aren't logged.</p>
    <div class="hist"><table><thead><tr><th>When (local)</th><th>Who</th><th>Action</th><th>Status</th><th>IP</th></tr></thead><tbody>
      ${rows.length ? rows.map(r => `<tr>
        <td style="white-space:nowrap">${esc(fmtLocalTs(r.created_at))}</td>
        <td>${r.user_name ? esc(r.user_name) : '<span style="color:var(--muted)">customer / anon</span>'}${r.user_role ? ` · <span style="color:var(--muted)">${esc(r.user_role)}</span>` : ''}${r.detail && r.detail.email && !r.user_role ? ` <span style="color:var(--muted)">${esc(r.detail.email)}</span>` : ''}</td>
        <td>${esc(label(r))}</td>
        <td><span class="badge ${sBadge(r.status)}">${r.status}</span></td>
        <td style="color:var(--muted)">${esc(r.ip || '—')}</td>
      </tr>`).join('') : '<tr><td colspan="5" style="text-align:center;color:var(--muted);padding:1.5rem">No activity recorded yet.</td></tr>'}
    </tbody></table></div>`;
  $('view').querySelectorAll('[data-af]').forEach(b => b.onclick = () => { activityFilter = b.dataset.af; render(); });
  $('expCsv').onclick = exportActivityCSV;
}

async function exportActivityCSV() {
  const btn = $('expCsv'); const orig = btn.textContent; btn.textContent = 'Preparing…'; btn.disabled = true;
  try {
    const all = await api(q('/activity-feed?range=day&limit=1000'));
    const match = (r) => activityFilter === 'all' ? true : activityFilter === 'logins' ? r.path === '/api/auth/login' : activityFilter === 'checkins' ? r.path === '/api/public/checkin' : (r.status === 401 || r.status === 403);
    const rows = all.filter(match);
    const act = (r) => r.path === '/api/auth/login' ? (r.status === 200 ? 'signed in' : 'sign-in failed')
      : r.path === '/api/public/checkin' ? 'customer self check-in'
        : `${r.method} ${r.path.replace('/api/waitlist', '').replace('/api', '')}`;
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

function modal(title, bodyHtml, onOk, okLabel = 'Add party') {
  const host = $('modalHost');
  host.innerHTML = `<div class="modal-bg"><div class="modal"><h3>${esc(title)}</h3><div class="err" id="mErr"></div>${bodyHtml}<div class="actions"><button class="btn ghost" id="mCancel">Cancel</button><button class="btn" id="mOk">${esc(okLabel)}</button></div></div></div>`;
  const close = () => host.innerHTML = '';
  $('mCancel').onclick = close;
  host.querySelector('.modal-bg').onclick = (e) => { if (e.target.classList.contains('modal-bg')) close(); };
  $('mOk').onclick = async () => { try { await onOk(); close(); } catch (e) { $('mErr').textContent = e.message; } };
}

// ── Floor alerts — urgent on-screen pings between managers and working staff ───
// Quick templates; "{n}" is filled from the table-number box in the composer.
const ALERT_PRESETS = [
  'Help table {n} right away',
  'Bring food from the kitchen to table {n}',
  'Clear & clean table {n}',
  'Table {n} needs a refill / bus',
  'Come to the front desk',
  'Check on your section',
];
const ALERT_ROLE_LABEL = { server: 'Servers', host: 'Hosts', busser: 'Bussers', support: 'Support', employee: 'Staff', chef: 'Kitchen', driver: 'Drivers' };

// Per-device cue preferences (Settings). Default on; stored locally so each
// person's phone can be silent/loud independently. Floor alerts and message /
// chat notifications each have their own sound + vibration switches.
const alertSoundOn = () => localStorage.getItem('phnw_alert_sound') !== '0';
const alertVibrateOn = () => localStorage.getItem('phnw_alert_vibrate') !== '0';
const msgSoundOn = () => localStorage.getItem('phnw_msg_sound') !== '0';
const msgVibrateOn = () => localStorage.getItem('phnw_msg_vibrate') !== '0';

// One shared AudioContext, kept alive for the session. A context created inside
// an SSE callback (not a user gesture) starts *suspended* and stays silent, so we
// create it lazily and resume it on every user gesture — once the person has
// signed in / tapped anything, later notification chimes can actually sound.
let _audioCtx = null;
function getAudioCtx() {
  if (!_audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext; if (!Ctx) return null;
    try { _audioCtx = new Ctx(); } catch { return null; }
  }
  if (_audioCtx.state === 'suspended') { try { _audioCtx.resume(); } catch { /* will retry on next gesture */ } }
  return _audioCtx;
}
// Prime/unlock audio on any interaction (and when the tab returns to the front,
// since a backgrounded context can be suspended by the browser). iOS is strict:
// resuming isn't enough — it fully unlocks only when an actual sound is played
// inside a real touch, so on the first gesture we also play a 1-sample silent
// buffer. (Nothing overrides the iPhone silent/ring switch — that mutes web audio
// regardless.)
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

// A short attention cue: a soft beep (if allowed) and a device vibration, each
// gated by the caller's Settings toggles. `freq` distinguishes the tone —
// alerts ring higher/urgent, message notifications a touch softer.
function playCue(sound, vibrate, freq) {
  if (vibrate) { try { if (navigator.vibrate) navigator.vibrate([120, 60, 120]); } catch { /* unsupported */ } }
  if (!sound) return;
  try {
    const ac = getAudioCtx(); if (!ac) return;
    const beep = () => {
      try {
        const o = ac.createOscillator(); const g = ac.createGain();
        o.type = 'sine'; o.frequency.value = freq || 880; o.connect(g); g.connect(ac.destination);
        const t = ac.currentTime;
        g.gain.setValueAtTime(0.001, t); g.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
        g.gain.exponentialRampToValueAtTime(0.001, t + 0.5);
        o.start(t); o.stop(t + 0.5);
      } catch { /* context died — ignore */ }
    };
    // Resume first if the context is suspended, then play once it's running.
    if (ac.state === 'suspended') { ac.resume().then(beep).catch(() => {}); } else { beep(); }
  } catch { /* audio blocked until a user gesture — the visual pop-up still shows */ }
}
const alertCue = () => playCue(alertSoundOn(), alertVibrateOn(), 880);   // urgent alert ring
const msgCue = () => playCue(msgSoundOn(), msgVibrateOn(), 620);         // softer message chime

const _shownAlerts = new Set();   // don't double-pop the same alert (SSE + active-poll)
// ── Emoji picker: a 😊 button by every message / chat composer, so staff can drop
// common emoji in before sending. Reusable: call mountEmoji(textareaId) after render.
const EMOJI = {
  'Smileys': ['😀','😃','😄','😁','😆','😅','😂','🤣','🥲','☺️','😊','🙂','🙃','😉','😌','😍','🥰','😘','😗','😙','😚','😋','😛','😝','😜','🤪','🤨','🧐','🤓','😎','🥳','🤩','😏','😒','😞','😔','😟','😕','🙁','☹️','😣','😖','😫','😩','🥺','😢','😭','😤','😠','😡','🤬','🤯','😳','🥵','🥶','😱','😨','😰','😥','😓','🤗','🤔','🤭','🤫','🤥','😶','😐','😑','😬','🙄','😯','😦','😧','😮','😲','🥱','😴','🤤','😪','😵','🤐','🥴','🤢','🤮','🤧','😷','🤒','🤕','🤑','🤠','😇','🥸','🤡','🤖','👻','💀','☠️','👽','💩'],
  'Gestures': ['👍','👎','👌','🤌','🤏','✌️','🤞','🫰','🤟','🤘','🤙','👈','👉','👆','👇','☝️','✋','🤚','🖐️','🖖','👋','🤝','🙏','🫶','👏','🙌','👐','🤲','💪','🦾','✊','👊','🤛','🤜','🤳','💅','🖕'],
  'Hearts': ['❤️','🧡','💛','💚','💙','💜','🖤','🤍','🤎','💔','❣️','💕','💞','💓','💗','💖','💘','💝','💟','♥️','💯','💢','💥','💫','💦','💨','🔥','✨','⭐','🌟'],
  'People': ['👶','🧒','👦','👧','🧑','👨','👩','🧔','🧓','👴','👵','🙋','🙅','🙆','🤦','🤷','💁','🙇','🤦‍♀️','🤷‍♂️','👮','👷','💂','🕵️','🧑‍🍳','👨‍🍳','👩‍🍳','🧑‍💼','👨‍💼','👩‍💼','🦸','🧑‍🌾','🎅','🤶','👼'],
  'Food': ['🍜','🍲','🍚','🍛','🍣','🍤','🍱','🥟','🥢','🍢','🍡','🍥','🍙','🍘','🥡','🍳','🥗','🥘','🍝','🍕','🍔','🌭','🥪','🌮','🌯','🥙','🧆','🍟','🍗','🍖','🥩','🥓','🧅','🧄','🥕','🌶️','🥬','🥦','🍅','🍄','🍞','🥖','🧀','🥚','🍰','🧁','🍦','🍨','🍧','🍩','🍪','🎂','🍫','🍬','🍭','☕','🍵','🧋','🥤','🧃','🍺','🍻','🥂','🍷','🍶','🥃','🍹','🧊'],
  'Symbols': ['🎉','🎊','🎈','🎁','🏆','🥇','🥈','🥉','🎯','✅','☑️','✔️','❌','⭕','❗','❓','⚠️','🚫','💬','💭','🗨️','🔔','🔕','📣','📢','📌','📍','⏰','⏱️','⌛','📅','🗓️','💰','💵','💳','🧾','📈','📉','📊','🔑','🔒','🔓','♻️','🆗','🆕','💡','⚡','🌈','☀️','⛅','☁️','🌧️','❄️','🌸','🌼','🌺','🌻','🌹','💐','🐶','🐱','🐭','🐰','🦊','🐻','🐼'],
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
// ── Quote-reply (reply to a specific message, iMessage/WhatsApp style) ──
// A quoted preview of the message being replied to, shown inside the reply bubble so the receiver
// sees exactly which message (and whose) is being answered — tap it to jump to the original.
function replyQuote(m) {
  const gone = !m.reply_sender && !m.reply_body;
  let snip = (m.reply_body || '').replace(/\s+/g, ' ').trim();
  if (!snip && m.reply_att) snip = '📎 attachment';
  const inner = gone ? '<em>message removed</em>' : `<strong>↩ ${esc(m.reply_sender || 'someone')}</strong> <span class="reply-quote-snip">${esc(snip.slice(0, 110))}</span>`;
  return `<button type="button" class="reply-quote" data-goto="${m.reply_to}" title="Go to the message this replies to">${inner}</button>`;
}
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
  const box = kind === 'chat' ? $('cgBody') : $('rBody');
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
    if (kind === 'chat') renderChatGroupView(true); else renderThreadView();
  } catch (e) { toast(e.message, true); }
}
function wireReactions(root, byId) {
  root.querySelectorAll('[data-rxnadd]').forEach(b => b.onclick = () => openRxnMenu(b, b.dataset.k, byId[b.dataset.rxnadd] || { id: b.dataset.rxnadd, reactions: [] }));
  root.querySelectorAll('[data-rxn]').forEach(b => b.onclick = () => doReact(b.dataset.k, b.dataset.rxn, b.dataset.e));
  root.querySelectorAll('[data-reply]').forEach(b => b.onclick = () => startReply(b.dataset.k, byId[b.dataset.reply] || { id: b.dataset.reply }));
  root.querySelectorAll('[data-goto]').forEach(b => b.onclick = () => gotoMsg(b.dataset.goto));
}

function showAlertPopup(a) {
  if (!a || _shownAlerts.has(a.id)) return;
  _shownAlerts.add(a.id);
  alertCue();
  const host = document.createElement('div');
  host.className = 'alert-pop';
  host.innerHTML = `<div class="alert-pop-card ${a.priority === 'urgent' ? 'urgent' : ''}">
    <div class="alert-pop-top">🔔 ${a.priority === 'urgent' ? 'URGENT ALERT' : 'Alert'}</div>
    <div class="alert-pop-body">${esc(a.body)}</div>
    <div class="alert-pop-from">from ${esc(a.sender_name || 'Management')}</div>
    <div class="alert-pop-note" data-note></div>
    <div class="alert-pop-actions" data-actions></div>
  </div>`;
  document.body.appendChild(host);
  const close = () => host.remove();
  const note = host.querySelector('[data-note]');
  const actions = host.querySelector('[data-actions]');

  // Reflect a Service Flow change immediately wherever the staffer is looking — the
  // board flips to Served/cleared at once, not on the next 30-s poll.
  const refreshFlow = () => { refreshAlertCount(); if (S.view === 'serviceflow') renderStaffServiceFlow(); if (S.view === 'alerts') renderAlerts(); };

  // ── Service Flow alerts use the claim-and-track lifecycle here too (NOT On-it/Done),
  // so acting from the pop-up writes the board just like the Alerts inbox does. ──
  if (a.flow_kind) {
    const acts = (a.actions && a.actions.length) ? a.actions
      : (a.flow_kind === 'food_late' ? ['served', 'waiting'] : a.flow_kind === 'lingering' ? ['paid', 'notyet'] : ['bussed']);
    const doFlow = async (act) => {
      try {
        await api(`/alerts/${a.id}/flow`, { method: 'POST', body: JSON.stringify({ action: act }) });
        toast(flowActToast(act));
        if (!FLOW_WAIT_ACTS.includes(act)) { try { _shownAlerts.delete(a.id); } catch { /* ignore */ } }
        refreshFlow();
      } catch (e) { toast(e.message, true); }
      close();
    };
    const renderFlowActions = () => {
      note.textContent = 'You’ve got it — check the table, then update:';
      actions.innerHTML = acts.map(act => `<button class="btn ${act === 'waiting' ? 'ghost' : ''}" data-act="${act}">${FLOW_ACT_LABEL[act] || act}</button>`).join('');
      acts.forEach(act => { const el = actions.querySelector(`[data-act="${act}"]`); if (el) el.onclick = () => doFlow(act); });
    };
    const renderClaim = () => {
      note.textContent = '';
      actions.innerHTML = `<button class="btn ghost" data-dismiss>Dismiss</button><button class="btn" data-claim>🙋 On It</button>`;
      actions.querySelector('[data-dismiss]').onclick = close;
      actions.querySelector('[data-claim]').onclick = async () => {
        try { await api(`/alerts/${a.id}/claim`, { method: 'POST', body: '{}' }); a.mine_claim = true; renderFlowActions(); }
        catch (e) { toast(e.message, true); refreshAlertCount(); close(); }   // already taken → drop it for me
      };
    };
    if (a.mine_claim) renderFlowActions(); else renderClaim();
    return;
  }

  // Stage 2 — "On it" recorded; now the staff member must confirm the task is
  // finished by tapping Done (which closes it for the sender).
  const renderDone = () => {
    note.textContent = 'You’re on it — tap Done when the task is finished.';
    actions.innerHTML = `<button class="btn ghost" data-later>Later</button><button class="btn" data-done>✓ Mark done</button>`;
    actions.querySelector('[data-later]').onclick = close;   // stays open until done; re-surfaces on the 10-min re-nag
    actions.querySelector('[data-done]').onclick = async () => {
      try { await api(`/alerts/${a.id}/complete`, { method: 'POST', body: '{}' }); toast('Marked done — thanks!'); _shownAlerts.delete(a.id); refreshAlertCount(); if (S.view === 'alerts') renderAlerts(); }
      catch (e) { toast(e.message, true); }
      close();
    };
  };
  // Stage 1 — acknowledge ("On it").
  const renderAck = () => {
    note.textContent = '';
    actions.innerHTML = `<button class="btn ghost" data-dismiss>Dismiss</button><button class="btn" data-ack>✓ On it</button>`;
    actions.querySelector('[data-dismiss]').onclick = close;
    actions.querySelector('[data-ack]').onclick = async () => {
      if (a.preview) { close(); return; }   // Settings preview — nothing to acknowledge
      try { await api(`/alerts/${a.id}/ack`, { method: 'POST', body: '{}' }); toast('Acknowledged — tap Done when finished.'); a.mine_ack = true; renderDone(); }
      catch (e) { toast(e.message, true); close(); }
    };
  };

  if (a.mine_ack && !a.preview) renderDone(); else renderAck();
}

// On load / reconnect, surface anything still pending for me.
async function checkPendingAlerts() {
  try { const d = await api('/alerts/active'); (d.alerts || []).forEach(showAlertPopup); }
  catch { /* alerts optional — never block the app */ }
}

// ── New message / chat pop-up notifications + a 10-minute re-nag ───────────────
// On by default; each is a per-device Settings toggle (like the alert cue).
const msgNotifyOn = () => localStorage.getItem('phnw_msg_notify') !== '0';   // pop up on new message/chat
const renagOn = () => localStorage.getItem('phnw_renag') !== '0';            // remind again after 10 min
const NAG = { msg: 0, chat: 0, alert: 0 };   // when each category last notified (0 = nothing pending)
const RENAG_MS = 10 * 60 * 1000;
let RENAG_T = null;

// Jump to the Messages view (inbox or chat) — used by a notification's tap.
function goMessages(sub) {
  S.view = 'messages'; S.msgThread = null; S.msgArchived = false; S.chatGroup = null; S.msgView = sub || 'inbox';
  const nav = $('subnav'); if (nav) nav.classList.remove('open');
  renderNav(); render();
}

// A small top-of-screen pop-up (non-blocking). Plays the alert cue (sound /
// vibration, gated by Settings), auto-closes after 5s, or on tap / ✕.
function showNotifyToast({ icon, title, body, onClick }) {
  msgCue();
  let wrap = document.getElementById('notifyWrap');
  if (!wrap) { wrap = document.createElement('div'); wrap.id = 'notifyWrap'; wrap.className = 'notify-wrap'; document.body.appendChild(wrap); }
  const el = document.createElement('div');
  el.className = 'notify-toast';
  el.innerHTML = `<div class="nt-icon">${icon || '🔔'}</div><div class="nt-text"><div class="nt-title">${esc(title || '')}</div><div class="nt-body">${esc(body || '')}</div></div><button class="nt-close" aria-label="Close">✕</button>`;
  wrap.appendChild(el);
  const remove = () => { clearTimeout(t); el.classList.add('leaving'); setTimeout(() => el.remove(), 200); };
  const t = setTimeout(remove, 5000);
  el.querySelector('.nt-close').onclick = (e) => { e.stopPropagation(); remove(); };
  el.onclick = () => { remove(); if (onClick) { try { onClick(); } catch { /* */ } } };
}

// ── Web Push: real OS notifications (work when the app is closed / phone silent) ──
const pushSupported = () => ('serviceWorker' in navigator) && ('PushManager' in window) && ('Notification' in window);
const pushPermission = () => (('Notification' in window) ? Notification.permission : 'unsupported');
function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
// Ensure this device has a live push subscription registered with the server.
// Called silently on boot when permission is already granted, and by enablePush().
async function subscribePush() {
  if (!pushSupported() || Notification.permission !== 'granted') return false;
  let cfg; try { cfg = await api('/push/key'); } catch { return false; }
  if (!cfg || !cfg.enabled || !cfg.key) return false;
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(cfg.key) });
  try { await api('/push/subscribe', { method: 'POST', body: JSON.stringify({ subscription: sub.toJSON() }) }); }
  catch { return false; }
  try { localStorage.setItem('phnw_push_on', '1'); } catch { /* private mode */ }
  return true;
}
// Turn on push — must run from a user tap so iOS lets us request permission.
async function enablePush() {
  if (!pushSupported()) { toast('This device doesn’t support push. On iPhone, add the app to your Home Screen first, then try again.', true); return; }
  let perm = Notification.permission;
  if (perm === 'default') { try { perm = await Notification.requestPermission(); } catch { perm = 'denied'; } }
  if (perm !== 'granted') { toast('Notifications are blocked — turn them on for this app in your device settings.', true); if (S.view === 'settings') renderSettings(); return; }
  const ok = await subscribePush();
  toast(ok ? '🔔 Notifications enabled on this device' : 'Couldn’t enable push right now.', !ok);
  if (S.view === 'settings') renderSettings();
}
async function disablePush() {
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) { try { await api('/push/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint: sub.endpoint }) }); } catch { /* offline */ } await sub.unsubscribe(); }
  } catch { /* nothing to remove */ }
  try { localStorage.setItem('phnw_push_on', '0'); } catch { /* private mode */ }
  toast('Notifications turned off on this device');
  if (S.view === 'settings') renderSettings();
}

// Every minute (and on returning to the app), re-surface anything left unreviewed
// for 10+ minutes: unread messages, unread chat, or an unacknowledged alert.
async function renagSweep() {
  if (!S.user || !renagOn()) return;
  const now = Date.now();
  try { await refreshMsgUnread(); } catch { /* offline */ }
  if ((S.unread || 0) > 0) {
    if (!NAG.msg) NAG.msg = now;
    else if (now - NAG.msg >= RENAG_MS && msgNotifyOn()) { NAG.msg = now; showNotifyToast({ icon: '✉️', title: 'Unread messages', body: `You still have ${S.unread} unread message${S.unread === 1 ? '' : 's'}.`, onClick: () => goMessages('inbox') }); }
  } else NAG.msg = 0;
  try { await refreshChatUnread(); } catch { /* offline */ }
  if ((S.chatUnread || 0) > 0) {
    if (!NAG.chat) NAG.chat = now;
    else if (now - NAG.chat >= RENAG_MS && msgNotifyOn()) { NAG.chat = now; showNotifyToast({ icon: '💬', title: 'Unread team chat', body: `You still have ${S.chatUnread} unread chat message${S.chatUnread === 1 ? '' : 's'}.`, onClick: () => goMessages('chat') }); }
  } else NAG.chat = 0;
  try {
    const active = (await api('/alerts/active')).alerts || [];
    if (active.length) {
      if (!NAG.alert) NAG.alert = now;
      else if (now - NAG.alert >= RENAG_MS) { NAG.alert = now; active.forEach(a => { _shownAlerts.delete(a.id); showAlertPopup(a); }); }
    } else NAG.alert = 0;
  } catch { /* alerts optional */ }
}
function startRenag() { clearInterval(RENAG_T); RENAG_T = setInterval(renagSweep, 60000); }
// Coming back to the app (unlock / tab focus) re-checks pending items right away.
document.addEventListener('visibilitychange', () => { if (!document.hidden && S.user) renagSweep(); });

// ── Alerts inbox: every floor / system alert sent to me, Active vs History ────────────
async function refreshAlertCount() {
  try { const d = await api('/alerts/inbox'); S.alertCount = d.active_count || 0; renderNav(); } catch { /* keep last count */ }
}
// ── Barcode scanning (store inventory) ───────────────────────────────────────
// Scan a retail UPC / EAN with the phone camera → receive / count it into this
// staffer's own store inventory, or create / link a new item. All requests go to
// the /invscan proxy, which forwards to Management scoped to the staffer's store.
const nf = (n) => { const x = Number(n); return Number.isInteger(x) ? String(x) : (Math.round(x * 100) / 100).toString(); };
const UOM_OPTIONS = ['lb', 'lbs', 'case', 'each', 'bottle', 'box', 'bag', 'can', 'jar', 'gallon', 'oz', 'kg', 'pack', 'dozen', 'bunch', 'carton', 'quart', 'pint', 'jug', 'container', 'tub', 'tube', 'g', 'liter', 'ml', 'fl oz', 'piece', 'head', 'crate', 'flat', 'tray', 'sleeve', 'roll', 'sheet', 'keg', 'cup', 'count', 'unit', 'pair', 'order', 'serving', 'portion', 'plate', 'half gallon', 'cl', 'tbsp', 'tsp', 'lug', 'bushel', 'peck', 'gross', 'pallet', 'sack', 'pouch', 'packet', 'sachet', 'canister', 'tin', 'drum', 'pail', 'bucket', 'barrel', 'stalk', 'bulb', 'clove', 'ear', 'sprig', 'leaf', 'root', 'loaf', 'stick', 'slice', 'fillet', 'rack', 'side', 'slab', 'block', 'wedge', 'wheel', 'round', 'scoop', 'ladle', 'dash', 'pinch', 'ream', 'bar', 'mg', 'ton'];
const CATEGORY_OPTIONS = ['Produce', 'Herbs & Aromatics', 'Meat', 'Poultry', 'Seafood', 'Noodles', 'Broth & Soup Base', 'Rice & Grains', 'Sauces & Condiments', 'Spices & Seasonings', 'Oils & Vinegars', 'Dry Goods', 'Canned & Jarred', 'Dairy', 'Eggs', 'Frozen', 'Deli', 'Bakery & Bread', 'Flour & Baking', 'Sweeteners', 'Nuts & Seeds', 'Snacks', 'Beverages', 'Juice & Soda', 'Coffee & Tea', 'Beer', 'Wine', 'Liquor', 'Bar Supplies', 'Paper Goods', 'Disposables & To-Go', 'Packaging', 'Cleaning Supplies', 'Smallwares', 'Equipment', 'Office Supplies', 'Uniforms & Apparel', 'Other'];
const comboHTML = (key, options, value, label) => { const cur = value == null ? '' : String(value); const inList = options.includes(cur); return `<div class="scan-combo"><label class="scan-lbl">${esc(label)}</label><select data-combo="${key}" id="cb_${key}">${options.map(o => `<option value="${esc(o)}" ${o === cur ? 'selected' : ''}>${esc(o)}</option>`).join('')}<option value="__other__" ${(!inList && cur) ? 'selected' : ''}>✏️ Other…</option></select><input id="cbo_${key}" placeholder="Type a ${esc((label || '').toLowerCase())}" value="${esc(!inList ? cur : '')}" ${(!inList && cur) ? '' : 'hidden'}></div>`; };
function comboWire(root) { (root || document).querySelectorAll('[data-combo]').forEach(sel => { sel.onchange = () => { const o = document.getElementById('cbo_' + sel.dataset.combo); if (o) { const show = sel.value === '__other__'; o.hidden = !show; if (show) o.focus(); } }; }); }
const comboVal = (key) => { const sel = document.getElementById('cb_' + key); if (!sel) return ''; return sel.value === '__other__' ? (((document.getElementById('cbo_' + key) || {}).value) || '').trim() : sel.value; };
// ── Storage — shelves / sections at my store ───────────────────────────────
async function renderStorage() {
  const v = $('view');
  v.innerHTML = '<div class="empty">Loading…</div>';
  let data; try { data = await api('/invscan/sections/map'); } catch (e) { v.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  const sections = data.sections || [];
  const moveSelect = (itemId, curSid) => `<select class="shelf-move" data-move="${itemId}" title="Move to a shelf"><option value="">— Unassigned —</option>${sections.map(s => `<option value="${s.id}" ${String(curSid) === String(s.id) ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>`;
  const itemsHtml = (items, curSid) => items.length
    ? `<div class="shelf-items">${items.map(i => `<div class="shelf-item"><span class="shelf-item-name">${esc(i.item_name)}</span><span class="muted mono">${nf(i.quantity)} ${esc(i.unit || '')}</span>${moveSelect(i.id, curSid)}</div>`).join('')}</div>`
    : '<div class="muted" style="padding:.4rem .2rem">No items here yet.</div>';
  const card = (title, note, count, items, sid) => `
    <div class="shelf-card">
      <div class="shelf-card-head">
        <div><strong>${esc(title)}</strong>${note ? ` <span class="muted">· ${esc(note)}</span>` : ''} <span class="shelf-count">${count}</span></div>
        ${sid ? `<div class="shelf-card-actions"><button class="btn sm ghost" data-sec-rename="${sid}" data-name="${esc(title)}" data-note="${esc(note || '')}">Rename</button><button class="btn sm ghost" data-sec-del="${sid}" data-name="${esc(title)}" data-count="${count}">Delete</button></div>` : ''}
      </div>
      ${itemsHtml(items, sid || '')}
    </div>`;
  v.innerHTML = `
    <div class="section-head"><h2>📍 Storage — shelves &amp; sections</h2><button class="btn" id="secAdd">＋ Add shelf</button></div>
    <p class="empty" style="text-align:left;margin:.2rem 0 .6rem">Organize where food is stored at your store so you can put it away and grab it fast — the shelf shows up whenever you scan an item.</p>
    <div class="shelf-grid">
      ${sections.map(s => card(s.name, s.note, (s.items || []).length, s.items, s.id)).join('')}
      ${card('Unassigned', 'not placed on a shelf yet', (data.unassigned || []).length, data.unassigned || [], null)}
    </div>`;
  $('secAdd').onclick = () => modal('Add shelf / section', `<input id="secName" placeholder="e.g. Shelf A — meat, Section 5 — chicken"><input id="secNote" placeholder="Note (optional)" style="margin-top:.4rem">`, async () => {
    const name = ($('secName').value || '').trim(); if (!name) throw new Error('Enter a name');
    await api('/invscan/sections', { method: 'POST', body: JSON.stringify({ name, note: ($('secNote').value || '').trim() }) });
    toast('Shelf added'); renderStorage();
  }, 'Add');
  v.querySelectorAll('[data-sec-rename]').forEach(b => b.onclick = () => modal('Rename shelf / section', `<input id="secName" value="${esc(b.dataset.name)}"><input id="secNote" value="${esc(b.dataset.note)}" placeholder="Note (optional)" style="margin-top:.4rem">`, async () => {
    await api('/invscan/sections/' + b.dataset.secRename, { method: 'PUT', body: JSON.stringify({ name: ($('secName').value || '').trim(), note: ($('secNote').value || '').trim() }) });
    toast('Updated'); renderStorage();
  }, 'Save'));
  v.querySelectorAll('[data-sec-del]').forEach(b => b.onclick = () => modal(`Delete “${b.dataset.name}”?`, `<p>${b.dataset.count} item(s) will move to Unassigned — stock is not touched.</p>`, async () => {
    await api('/invscan/sections/' + b.dataset.secDel, { method: 'DELETE' }); toast('Deleted'); renderStorage();
  }, 'Delete'));
  v.querySelectorAll('[data-move]').forEach(sel => sel.onchange = async () => {
    try { await api('/invscan/sections/assign', { method: 'POST', body: JSON.stringify({ item_id: sel.dataset.move, section_id: sel.value || '' }) }); toast('Moved'); renderStorage(); }
    catch (e) { toast(e.message, true); renderStorage(); }
  });
}

function renderScan() {
  $('view').innerHTML = `<div class="section-head"><h2>📠 Scan Inventory</h2></div>
    <div class="empty" style="text-align:left;line-height:1.6">
      <p>Scan a product barcode with your scanner to <strong>receive</strong> stock, <strong>transfer</strong> it to another location, <strong>check</strong> stock across every location, or mark stock <strong>used</strong> in the kitchen. Actions apply to <strong>your store</strong>.</p>
      <button class="btn primary" id="scanStart" style="margin-top:.6rem">📠 Open scanner</button>
    </div>`;
  $('scanStart').onclick = openScanner;
}

async function openScanner() {
  // Central Kitchen / Warehouse staff additionally get a Shipping (load) mode to fulfil store orders.
  const hub = await api('/invscan/hub').catch(() => ({ is_hub: false }));
  const isHub = !!(hub && hub.is_hub);
  const hubName = ((hub && hub.hub && hub.hub.name) || '').replace('Pho Ha Noi — ', '');
  const host = document.createElement('div'); host.className = 'scan-overlay';
  host.innerHTML = `<div class="scan-card">
    <div class="scan-head"><strong>📠 Scan</strong><button class="btn sm ghost" data-x>✕ Close</button></div>
    <div class="scan-modes"><button class="btn sm" data-mode="receive">📥 Receiving</button>${isHub ? '<button class="btn sm ghost" data-mode="ship">📤 Shipping</button>' : ''}<button class="btn sm ghost" data-mode="transfer">🔁 Transferring</button><button class="btn sm ghost" data-mode="check">📋 Checking Inventory</button><button class="btn sm ghost" data-mode="use">🍳 Use</button></div>
    <div id="shipBar" class="ship-bar" hidden></div>
    <div id="scanReader" class="scan-reader" hidden><div class="scan-win" aria-hidden="true"></div></div>
    <div id="scanMsg" class="scan-msg">📠 Ready — scan a barcode with your scanner.</div>
    <div id="scanPanel"></div>
    <div class="scan-manual"><input id="scanManual" placeholder="📠 Scan with your scanner — or type a code" inputmode="numeric" autocomplete="off"><button class="btn sm" id="scanManualGo">Go</button></div>
    <button class="btn sm ghost scan-cam-btn" data-camtoggle>📷 Turn on Phone Scanner</button>
  </div>`;
  document.body.appendChild(host);
  // A USB/Bluetooth barcode scanner is a keyboard-wedge: it types the code + Enter. Keep this field
  // focused so scans land here hands-free (phone, tablet or PC). The 📷 button is the camera fallback.
  const focusManual = () => { const m = $('scanManual'); if (m) { try { m.focus(); } catch { /* ignore */ } } };
  setTimeout(focusManual, 60);
  let busy = false, mode = 'receive', shipStore = null, cam = null;
  const close = () => { if (cam) cam.stop(); host.remove(); };
  host.querySelector('[data-x]').onclick = close;
  const shipTo = () => { const s = $('shipTo'); return s ? s.value : ''; };
  const shipToName = () => { const s = $('shipTo'); return s && s.selectedOptions[0] ? s.selectedOptions[0].textContent : ''; };
  async function loadShipOrders() {
    const to = shipTo(); const box = $('shipOrders'); if (!box) return;
    if (!to) { box.innerHTML = ''; return; }
    let ords = []; try { ords = await api('/invscan/ship/orders?to_location_id=' + to); } catch { /* ignore */ }
    box.innerHTML = ords.length ? `<div class="ship-ord-h">Open order to fill:</div>` + ords.map(o => `<div class="ship-ord${o.remaining <= 0 ? ' done' : ''}"><span>${esc(o.item_name)}</span><span class="mono">${nf(o.ck_qty)}/${nf(o.requested_qty)} ${esc(o.unit || '')}</span></div>`).join('') : '<div class="muted" style="font-size:.82rem">No open orders for this location — scanning ships ad-hoc.</div>';
  }
  // ── Load mode (hub): the queue of stores with approved orders → tap a store → scan items ──
  async function renderShipQueue() {
    const box = $('shipBar'); if (!box || mode !== 'ship') return;
    if (shipStore) return renderShipStore();
    box.innerHTML = '<div class="muted" style="font-size:.82rem">Loading orders…</div>';
    let d; try { d = await api('/invscan/ship-queue'); } catch (e) { box.innerHTML = `<div class="muted" style="font-size:.82rem">${esc(e.message)}</div>`; return; }
    if (mode !== 'ship') return;
    const ords = d.orders || [];
    box.innerHTML = `<div class="ship-ord-h">📦 Approved orders to load from <strong>${esc(hubName)}</strong></div>`
      + (ords.length ? `<div class="ship-queue">${ords.map(o => `<button class="ship-ord pick" data-store="${o.store_id}" data-name="${esc(o.store_name)}"><span>${esc((o.store_name || '').replace('Pho Ha Noi — ', ''))}</span><span class="mono">${o.lines} item${o.lines === 1 ? '' : 's'}${o.started ? ' · started' : ''} ›</span></button>`).join('')}</div>`
        : '<div class="muted" style="font-size:.82rem">No approved orders to load. ✅</div>');
    box.querySelectorAll('[data-store]').forEach(b => b.onclick = () => { shipStore = { id: b.dataset.store, name: b.dataset.name }; renderShipStore(); });
  }
  async function renderShipStore() {
    const box = $('shipBar'); if (!box || !shipStore) return;
    box.innerHTML = '<div class="muted" style="font-size:.82rem">Loading order…</div>';
    let d; try { d = await api('/invscan/ship-queue/' + shipStore.id); } catch (e) { box.innerHTML = `<div class="muted" style="font-size:.82rem">${esc(e.message)}</div>`; return; }
    const lines = d.lines || [], sn = (shipStore.name || '').replace('Pho Ha Noi — ', '');
    box.innerHTML = `<div class="ship-ord-h"><button class="btn sm ghost" id="shipBack">← Orders</button> &nbsp;📤 <strong>${esc(sn)}</strong> — scan items to load</div>`
      + (lines.length ? `<div class="ship-queue">${lines.map(o => `<div class="ship-ord${o.remaining <= 0.0005 ? ' done' : ''}"><span>${esc(o.item_name)}</span><span class="mono">${nf(o.shipped_qty)} loaded / ${nf(o.requested_qty)} ordered ${esc(o.unit || '')}${o.on_hand <= 0.0005 ? ' · ⚠ none here' : ''}</span></div>`).join('')}</div>`
        : '<div class="muted" style="font-size:.82rem">This order is fully loaded. ✅</div>');
    const bk = $('shipBack'); if (bk) bk.onclick = () => { shipStore = null; renderShipQueue(); };
  }
  const refreshShip = () => { if (mode === 'ship') { shipStore ? renderShipStore() : renderShipQueue(); } };
  async function setMode(m) {
    mode = m;
    host.querySelectorAll('[data-mode]').forEach(b => b.className = 'btn sm' + (b.dataset.mode === m ? '' : ' ghost'));
    const wantsBar = (m === 'transfer' || m === 'ship');
    $('shipBar').hidden = !wantsBar;
    $('scanMsg').textContent = m === 'ship' ? 'Pick an order below, then scan the items to load.' : m === 'transfer' ? 'Choose a destination, then scan to transfer stock there.' : (m === 'check' ? 'Scan an item to see stock across all locations.' : (m === 'use' ? 'Scan an item to record kitchen use.' : '📠 Ready — scan a barcode with your scanner.'));
    if (m === 'ship') { $('shipBar').dataset.loaded = ''; await renderShipQueue(); }
    else if (m === 'transfer' && !$('shipBar').dataset.loaded) {
      $('shipBar').dataset.loaded = '1';
      let tgts = []; try { tgts = await api('/invscan/ship/targets'); } catch { /* ignore */ }
      // Ad-hoc transfer: destination only, no open-order fill list (store staff don't fulfil orders).
      $('shipBar').innerHTML = `<label class="ship-lbl">Transfer to</label>
        <select id="shipTo"><option value="">— choose destination —</option>${tgts.map(t => `<option value="${t.id}">${esc(t.name)}${t.type === 'central_kitchen' ? ' (CK)' : t.type === 'warehouse' ? ' (WH)' : ''}</option>`).join('')}</select>
        <div id="shipOrders"></div>`;
    }
  }
  host.querySelectorAll('[data-mode]').forEach(b => b.onclick = () => setMode(b.dataset.mode));
  const onCode = async (code) => {
    if (busy) return; busy = true;
    if (cam) await cam.pause();
    try { navigator.vibrate && navigator.vibrate(50); } catch { /* ignore */ }
    $('scanMsg').textContent = 'Scanned: ' + code;
    const done = () => { busy = false; $('scanPanel').innerHTML = ''; $('scanMsg').textContent = mode === 'ship' ? (shipStore ? 'Scan the next item to load.' : 'Pick an order below, then scan its items.') : mode === 'transfer' ? 'Scan the next item to transfer.' : (mode === 'check' ? 'Scan another to check.' : (mode === 'use' ? 'Scan another to record use.' : '📠 Ready — scan the next barcode.')); if (cam) cam.resume(); focusManual(); };
    if (mode === 'ship') await handleShipOrder(code, $('scanPanel'), done, shipStore, refreshShip);
    else if (mode === 'transfer') await handleShip(code, $('scanPanel'), done, shipTo(), shipToName(), () => {}, 'Transfer');
    else if (mode === 'check') await handleCheck(code, $('scanPanel'), done);
    else if (mode === 'use') await handleUse(code, $('scanPanel'), done);
    else await handleScan(code, $('scanPanel'), done);
  };
  $('scanManualGo').onclick = () => { const el = $('scanManual'); const c = (el.value || '').trim(); el.value = ''; if (c) onCode(c); focusManual(); };
  $('scanManual').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('scanManualGo').click(); } };
  cam = attachPhoneScan(host, onCode, $('scanMsg'));   // emergency phone-camera fallback (opt-in button)
}

// ── Emergency phone-camera scanner (opt-in) — mirrors the Management app helper ─────────────────
// Default input is the Inateck hardware scanner (keyboard-wedge into #scanManual); if it's not handy,
// "Turn on Phone Scanner" opens the camera. html5-qrcode is LAZY-LOADED only when the camera is used.
let _scanLibP = null;
function loadScanLib() {
  if (window.Html5Qrcode) return Promise.resolve();
  if (!_scanLibP) _scanLibP = new Promise((res, rej) => { const s = document.createElement('script'); s.src = '/html5-qrcode.min.js'; s.onload = res; s.onerror = () => { _scanLibP = null; rej(new Error('Scanner library failed to load — check your connection.')); }; document.head.appendChild(s); });
  return _scanLibP;
}
const scanFormats = () => (window.Html5QrcodeSupportedFormats ? [Html5QrcodeSupportedFormats.UPC_A, Html5QrcodeSupportedFormats.UPC_E, Html5QrcodeSupportedFormats.EAN_13, Html5QrcodeSupportedFormats.EAN_8, Html5QrcodeSupportedFormats.CODE_128, Html5QrcodeSupportedFormats.CODE_39, Html5QrcodeSupportedFormats.QR_CODE] : undefined);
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
// Scan an item to LOAD a line of the picked store's approved order (hub staff). Decrements the hub;
// the order advances to 'loaded' once every approved item is scanned on.
async function handleShipOrder(code, panel, next, shipStore, refreshShip) {
  if (!shipStore) { panel.innerHTML = `<div class="scan-err">Pick an order above first, then scan its items.</div>`; setTimeout(() => next && next(), 1400); return; }
  panel.innerHTML = '<div class="scan-msg">Looking up…</div>';
  let d; try { d = await api('/invscan/resolve/' + encodeURIComponent(code)); } catch (e) { panel.innerHTML = `<div class="scan-err">${esc(e.message)}</div><button class="btn sm ghost" id="shAgain">OK</button>`; $('shAgain').onclick = next; return; }
  const key = d.code || code;
  if (!d.item) { panel.innerHTML = `<div class="scan-found">🚫 <strong>Not stocked here</strong> <span class="mono">${esc(key)}</span><div class="sub">Nothing to load.</div></div><button class="btn sm ghost" id="shAgain">Scan another</button>`; $('shAgain').onclick = next; return; }
  const it = d.item, sn = (shipStore.name || '').replace('Pho Ha Noi — ', '');
  let line = null;
  try { const q = await api('/invscan/ship-queue/' + shipStore.id); line = ((q && q.lines) || []).find(l => l.item_name === it.item_name && l.remaining > 0.0005); } catch { /* ignore */ }
  if (!line) { panel.innerHTML = `<div class="scan-found">⚠ <strong>${esc(it.item_name)}</strong><div class="sub">isn't on ${esc(sn)}'s approved order (or already fully loaded).</div></div><button class="btn sm ghost" id="shAgain">Scan another</button>`; $('shAgain').onclick = next; return; }
  const dflt = (d.parsed && d.parsed.weightLb) || line.remaining || 1;
  panel.innerHTML = `<div class="scan-found">📤 <strong>${esc(it.item_name)}</strong><div class="sub">${nf(it.quantity)} ${esc(it.unit)} on hand · order needs ${nf(line.remaining)} ${esc(line.unit || it.unit)} → <strong>${esc(sn)}</strong></div>${scanLangs(d.glossary)}${scanSection(it)}
    <div class="scan-act"><input id="shq" type="number" value="${dflt}" min="0" step="any"></div>
    <div class="scan-act"><button class="btn" id="shGo">📤 Load</button><button class="btn ghost" id="shAgain">Cancel</button></div></div>`;
  $('shAgain').onclick = next;
  $('shGo').onclick = async () => {
    $('shGo').disabled = true;
    const body = { to_location_id: shipStore.id, code: key, quantity: $('shq').value };
    let r; try { r = await api('/invscan/ship-scan', { method: 'POST', body: JSON.stringify(body) }); } catch (e) { $('shGo').disabled = false; toast(e.message); return; }
    if (r && r.over) { if (!window.confirm(r.message)) { $('shGo').disabled = false; return; } try { r = await api('/invscan/ship-scan', { method: 'POST', body: JSON.stringify(Object.assign({}, body, { confirm: true })) }); } catch (e) { $('shGo').disabled = false; toast(e.message); return; } }
    if (r && r.not_on_order) { $('shGo').disabled = false; toast(r.error || 'That item is not on this order.'); return; }
    if (!r || !r.ok) { $('shGo').disabled = false; toast((r && r.error) || 'Could not load that item.'); return; }
    const o = r.order;
    panel.innerHTML = `<div class="scan-found">✓ Loaded ${nf(r.shipped)} ${esc(r.unit || it.unit)} → ${esc(sn)}${o ? (o.done ? ' · line complete ✅' : ` · ${nf(o.shipped_qty)}/${nf(o.requested_qty)}`) : ''}${o && o.raised ? ' · over, original kept' : ''}</div><button class="btn sm" id="shAgain">Scan another</button>`;
    $('shAgain').onclick = next;
    refreshShip && refreshShip();
  };
}

// Smart receive — glossary-aware. Known item adds count (or WEIGHT for catch-weight, with a
// serial-duplicate guard); a new barcode pre-fills from the Glossary/label and writes back.
// The item's Vietnamese + Spanish names from the Glossary, shown under the English name so
// Vietnamese- and Spanish-speaking kitchen/warehouse staff recognize what they're handling.
// English stays the canonical name; this renders nothing when no translation is set.
function scanLangs(g) {
  if (!g) return '';
  const vi = (g.name_vi || '').trim(), es = (g.name_es || '').trim();
  const parts = [];
  if (vi) parts.push(`<span class="lang-tag">VI</span> ${esc(vi)}`);
  if (es) parts.push(`<span class="lang-tag">ES</span> ${esc(es)}`);
  return parts.length ? `<div class="scan-langs">${parts.join('<span class="lang-sep">·</span>')}</div>` : '';
}
// Where the item is stored (its shelf/section) — so staff know where to put it away or grab it.
function scanSection(it) { return it && it.section_name ? `<div class="scan-section">📍 Stored on <strong>${esc(it.section_name)}</strong></div>` : ''; }
// When a re-scanned item carries different box data (weight / dates / lot) than the last box on
// hand, show the difference so staff review it before adding to the total.
function boxDiffNote(r) {
  const p = r.parsed || {}, lb = r.last_box; if (!lb) return '';
  const diffs = [];
  if (p.weightLb != null && p.weightLb !== '' && lb.net_weight_lb != null && +p.weightLb !== +lb.net_weight_lb) diffs.push(`weight ${nf(lb.net_weight_lb)} → <strong>${nf(p.weightLb)}</strong> lb`);
  if (p.packDate && lb.pack_date && p.packDate !== lb.pack_date) diffs.push(`packed ${esc(lb.pack_date)} → <strong>${esc(p.packDate)}</strong>`);
  if (p.expiry && lb.expiry_date && p.expiry !== lb.expiry_date) diffs.push(`exp ${esc(lb.expiry_date)} → <strong>${esc(p.expiry)}</strong>`);
  if (p.lot && lb.lot_code && p.lot !== lb.lot_code) diffs.push(`lot ${esc(lb.lot_code)} → <strong>${esc(p.lot)}</strong>`);
  if (!diffs.length) return '';
  return `<div class="scan-diff">↔ Different from the last box — ${diffs.join(' · ')}. Review, then Add to the total.</div>`;
}

async function handleScan(code, panel, next, skipInbound) {
  panel.innerHTML = '<div class="scan-msg">Looking up…</div>';
  let r; try { r = await api('/invscan/resolve/' + encodeURIComponent(code)); } catch (e) { panel.innerHTML = `<div class="scan-err">${esc(e.message)}</div>`; return; }
  const p = r.parsed || {};
  const key = r.code || code;
  const packed = p.packDate || p.prodDate || '';
  const labelExpiry = p.expiry || packed || '';
  const labelLot = p.lot || '';
  const wt = p.weightLb || '';
  const gs1 = (p.isGs1 || wt || labelExpiry || labelLot || p.serial) ? `<div class="scan-gs1">🏷️ Label${wt ? ` · <strong>${nf(wt)} lb</strong>` : ''}${packed ? ` · packed ${esc(packed)}` : ''}${p.expiry ? ` · exp ${esc(p.expiry)}` : ''}${labelLot ? ` · lot ${esc(labelLot)}` : ''}${p.serial ? ` · #${esc(p.serial)}` : ''}</div>` : '';
  // Order/transfer-aware receiving: receive against an open shipped order / in-transit transfer first.
  const inboundLines = (r.inbound ? [...(r.inbound.orders || []), ...(r.inbound.transfers || [])] : []);
  if (!skipInbound && inboundLines.length) {
    const name = (r.item && r.item.item_name) || (r.glossary && r.glossary.name) || key;
    const unit = (r.item && r.item.unit) || (inboundLines[0] && inboundLines[0].unit) || '';
    const cw = !!(r.item && r.item.is_catch_weight);
    const sl = (s) => (s || '').replace('Pho Ha Noi — ', '');
    const showOne = (L) => {
      const shipped = L.kind === 'order' ? L.shipped_qty : L.quantity;
      const dflt = wt || L.remaining;
      panel.innerHTML = `<div class="scan-found">📦 <strong>${esc(name)}</strong> — incoming ${L.kind === 'order' ? 'order' : 'transfer'} from <strong>${esc(sl(L.source_name || ''))}</strong>${gs1}
        <div class="muted" style="font-size:.85rem;margin:.3rem 0">${L.kind === 'order' ? `Ordered ${nf(L.requested_qty)} ${esc(unit)} · ` : ''}Shipped <strong>${nf(shipped)} ${esc(unit)}</strong> · received ${nf(L.received_qty)} · <strong>remaining ${nf(L.remaining)}</strong> — closes on an exact match</div>
        <div class="scan-act"><input id="riQty" type="number" value="${dflt}" min="0" step="any" placeholder="${cw ? 'weight received' : 'qty received'}"><button class="btn" id="riGo">📦 Receive</button></div>
        <div class="scan-act">${inboundLines.length > 1 ? '<button class="btn ghost" id="riBack">← Other lines</button>' : ''}<button class="btn ghost" id="riNew">Not on an order — add as new</button></div></div>`;
      $('riGo').onclick = async () => {
        const btn = $('riGo'); btn.disabled = true;
        const body = { code };
        body[L.kind === 'order' ? 'order_id' : 'transfer_id'] = L.id;
        if (cw) body.weight = $('riQty').value; else body.quantity = $('riQty').value;
        try {
          const rr = await api('/invscan/receive-inbound', { method: 'POST', body: JSON.stringify(body) });
          const o = rr.order || rr.transfer;
          toast(o.closed ? `✅ ${L.kind === 'order' ? 'Order' : 'Transfer'} received & closed` : (o.over ? `Received ${nf(rr.received)} — over; left open` : `Received ${nf(rr.received)} — ${nf(o.remaining)} still due`));
          next();
        } catch (e) { toast(e.message, true); btn.disabled = false; }
      };
      if ($('riBack')) $('riBack').onclick = showChooser;
      $('riNew').onclick = () => handleScan(code, panel, next, true);
    };
    const showChooser = () => {
      panel.innerHTML = `<div class="scan-found">📦 <strong>${esc(name)}</strong> — ${inboundLines.length} incoming lines:
        <div class="ship-orders" style="margin:.5rem 0">${inboundLines.map((L, i) => `<button class="ship-ord" data-ri="${i}" style="width:100%;text-align:left;cursor:pointer"><span>${L.kind === 'order' ? '📦 Order' : '🔁 Transfer'} from ${esc(sl(L.source_name || ''))}</span><span class="mono">${nf(L.remaining)} ${esc(unit)} left</span></button>`).join('')}</div>
        <button class="btn ghost" id="riNew">Not on these — add as new</button></div>`;
      panel.querySelectorAll('[data-ri]').forEach(b => b.onclick = () => showOne(inboundLines[+b.dataset.ri]));
      $('riNew').onclick = () => handleScan(code, panel, next, true);
    };
    return inboundLines.length === 1 ? showOne(inboundLines[0]) : showChooser();
  }
  if (r.in_stock) {
    const it = r.item;
    const cw = !!it.is_catch_weight;
    panel.innerHTML = `<div class="scan-found">✅ <strong>${esc(it.item_name)}</strong> <span class="muted">· on hand ${nf(it.quantity)} ${esc(it.unit)}${cw ? ' ⚖' : ''}${it.vendor_name ? ' · ' + esc(it.vendor_name) : ''}</span>${scanLangs(r.glossary)}${scanSection(it)}${gs1}${boxDiffNote(r)}
      <div class="scan-act"><input id="scQty" type="number" value="${cw ? (wt || '') : (wt || 1)}" min="0" step="any" placeholder="${cw ? 'net weight' : 'qty'}"><select id="scMode"><option value="in">${cw ? '➕ Add weight' : '➕ Add stock'}</option><option value="count">🔢 Set count</option></select><span class="scan-total" id="scTotal"></span></div>
      <div class="scan-act"><input id="scExp" type="date" title="Expiry / use-by (optional)" value="${esc(labelExpiry)}"><input id="scLot" placeholder="Lot / batch (optional)" value="${esc(labelLot)}"></div>
      <div class="scan-act"><button class="btn" id="scGo">Apply</button><button class="btn ghost" id="scNext">Skip</button></div></div>`;
    const updTotal = () => { const q = parseFloat($('scQty').value) || 0; const mode = $('scMode').value; $('scTotal').textContent = mode === 'count' ? `= ${nf(q)} ${it.unit}` : `→ ${nf((+it.quantity || 0) + q)} ${it.unit}`; };
    $('scQty').oninput = updTotal; $('scMode').onchange = updTotal; updTotal();
    $('scGo').onclick = async () => {
      const btn = $('scGo'); if (btn.disabled) return; btn.disabled = true;
      const qv = $('scQty').value, m = $('scMode').value;
      try {
        if (m === 'count') {
          const rr = await api('/invscan/scan', { method: 'POST', body: JSON.stringify({ code: key, quantity: qv, mode: 'count', expiry_date: $('scExp').value || undefined, lot_code: $('scLot').value.trim() || undefined }) });
          toast(`${it.item_name} count → ${nf(rr.item.quantity)} ${it.unit}`);
        } else {
          // Raw code so the server captures the full label (serial, pack/prod dates, weight).
          const body = { code: code, expiry_date: $('scExp').value || undefined, lot_code: $('scLot').value.trim() || undefined };
          if (cw) body.weight = qv; else body.quantity = qv;
          let rr = await api('/invscan/receive', { method: 'POST', body: JSON.stringify(body) });
          if (rr.duplicate) { if (!confirm(rr.message)) { btn.disabled = false; return; } rr = await api('/invscan/receive', { method: 'POST', body: JSON.stringify(Object.assign({}, body, { confirm: true })) }); }
          toast(`${it.item_name} → ${nf(rr.item.quantity)} ${it.unit}`);
        }
        next();
      } catch (e) { toast(e.message, true); btn.disabled = false; }
    };
    $('scNext').onclick = next;
  } else {
    // Show the add panel immediately; look the name up online in the BACKGROUND (non-blocking).
    // Nothing is written to the Glossary until the item is confirmed and added to stock.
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
      const cwDefault = g && g.is_catch_weight ? '1' : '0';
      $('scSub').innerHTML = `<div class="scan-form">
        <input id="niName" placeholder="Item name / description" value="${esc(g && g.name ? g.name : '')}">
        ${comboHTML('niCat', CATEGORY_OPTIONS, (g && g.category) || 'Produce', 'Category')}
        ${comboHTML('niUnit', UOM_OPTIONS, (g && g.unit) || (wt ? 'lb' : 'each'), 'Unit of measure')}
        <input id="niDesc" placeholder="Description (optional)" value="${esc(g && g.description ? g.description : '')}">
        <div class="scan-row"><label class="scan-lbl" style="flex:1">Catch-weight? <select id="niCW"><option value="0" ${cwDefault === '0' ? 'selected' : ''}>No — count</option><option value="1" ${cwDefault === '1' ? 'selected' : ''}>Yes — by weight</option></select></label></div>
        <div class="scan-row"><input id="niSku" placeholder="SKU (optional)"><input id="niCost" type="number" placeholder="Unit cost $" step="0.01" value="${g && g.default_unit_cost ? g.default_unit_cost : ''}"></div>
        <div class="scan-row"><input id="niQty" type="number" placeholder="Opening qty / weight" value="${wt || 0}" step="any"><input id="niMin" type="number" placeholder="Reorder at" step="any"><input id="niPar" type="number" placeholder="Par" step="any"></div>
        <div class="scan-row"><input id="niExp" type="date" title="Expiry" value="${esc(labelExpiry)}"><input id="niLot" placeholder="Lot / batch" value="${esc(labelLot)}"></div>
        <div class="scan-row"><input id="niShelf" list="niShelfList" placeholder="Shelf / Section (optional)"></div><datalist id="niShelfList"></datalist>
        <div class="scan-row"><input id="niVendor" list="niVendorList" placeholder="Supplier / vendor"><input id="niVCode" placeholder="Supplier item code"></div><datalist id="niVendorList"></datalist>
        <label class="scan-lbl" style="display:flex;align-items:center;gap:.4rem;margin:.3rem 0"><input type="checkbox" id="niGloss" checked> Also save to the Glossary (all locations)</label>
        <button class="btn" id="niSave">✓ Confirm &amp; add to stock</button></div>`;
      comboWire($('scSub'));
      api('/invscan/vendors/list').then(vs => { const dl = $('niVendorList'); if (dl) dl.innerHTML = (vs || []).map(v => `<option value="${esc(v.name)}">`).join(''); }).catch(() => {});
      api('/invscan/sections').then(ss => { const dl = $('niShelfList'); if (dl) dl.innerHTML = (ss || []).map(s => `<option value="${esc(s.name)}">`).join(''); }).catch(() => {});
      $('niSave').onclick = async () => {
        const name = ($('niName').value || '').trim(); if (!name) return toast('Enter an item name', true);
        const cw = $('niCW').value === '1';
        const body = { barcode: code, item_name: name, category: comboVal('niCat') || 'Other', unit: comboVal('niUnit') || (cw ? 'lb' : 'each'),
          description: $('niDesc').value.trim() || undefined, is_catch_weight: cw ? 1 : 0, sku: $('niSku').value.trim() || undefined,
          unit_cost: $('niCost').value || 0, min_quantity: $('niMin').value || 0, par_level: $('niPar').value || undefined,
          expiry_date: $('niExp').value || undefined, lot_code: $('niLot').value.trim() || undefined,
          section_name: $('niShelf').value.trim() || undefined,
          vendor_name: $('niVendor').value.trim() || undefined, vendor_code: $('niVCode').value.trim() || undefined,
          scale_code: r.scale_code || undefined, save_to_glossary: $('niGloss').checked };
        if (cw) body.weight = $('niQty').value; else body.quantity = $('niQty').value;
        try { await api('/invscan/receive-create', { method: 'POST', body: JSON.stringify(body) }); toast(`Added ${name}${$('niGloss').checked ? ' · glossary updated' : ''}`); next(); } catch (e) { toast(e.message, true); }
      };
    };
    if (lookupPending) {
      api('/invscan/lookup/' + encodeURIComponent(code)).then(look => {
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
      $('scSub').innerHTML = '<div class="scan-msg">Loading items…</div>';
      let items = []; try { items = await api('/invscan/items/list'); } catch { /* ignore */ }
      $('scSub').innerHTML = `<div class="scan-form"><select id="niItem">${items.map(i => `<option value="${i.id}">${esc(i.item_name)}</option>`).join('')}</select><button class="btn" id="niLink">Link barcode</button></div>`;
      $('niLink').onclick = async () => { try { await api('/invscan/link', { method: 'POST', body: JSON.stringify({ code: key, item_id: $('niItem').value }) }); toast('Barcode linked'); next(); } catch (e) { toast(e.message, true); } };
    };
  }
}

// Scan-to-check: how much of the scanned product each location holds (read-only, all sites).
async function handleCheck(code, panel, next) {
  panel.innerHTML = '<div class="scan-msg">Looking up…</div>';
  let r; try { r = await api('/invscan/check/' + encodeURIComponent(code)); } catch (e) { panel.innerHTML = `<div class="scan-err">${esc(e.message)}</div>`; return; }
  if (!r.found) { panel.innerHTML = `<div class="scan-unknown">🔍 <span class="mono">${esc(r.code)}</span> — not stocked anywhere yet. <button class="btn sm ghost" id="ckNext">OK</button></div>`; $('ckNext').onclick = next; return; }
  panel.innerHTML = `<div class="scan-found">📋 <strong>${esc(r.item_name)}</strong> <span class="muted">· ${nf(r.total)} ${esc(r.unit)} across all locations</span>
    <div class="scan-stock">${r.by_location.map(l => `<div class="scan-stock-row${l.location_id === r.mine ? ' mine' : ''}"><span>${esc(l.location)}${l.type === 'central_kitchen' ? ' (CK)' : ''}${l.location_id === r.mine ? ' · you' : ''}${l.section ? ` <span class="stock-shelf">📍 ${esc(l.section)}</span>` : ''}</span><span class="mono${l.quantity < l.min_quantity ? ' low' : ''}">${nf(l.quantity)} ${esc(l.unit)}</span></div>`).join('')}</div>
    <button class="btn ghost" id="ckNext">Scan another</button></div>`;
  $('ckNext').onclick = next;
}

// Scan-to-transfer: move from THIS store to a chosen destination (the server still fills an open
// order at the destination if one matches). `verb` labels the action ('Transfer', or 'Ship').
async function handleShip(code, panel, next, to, toName, refreshOrders, verb) {
  verb = verb || 'Transfer';
  const vIcon = verb === 'Ship' ? '📤' : '🔁';
  const vPast = verb === 'Ship' ? 'Shipped' : 'Transferred';
  if (!to) { panel.innerHTML = `<div class="scan-unknown">Pick a destination above, then scan an item to ${verb.toLowerCase()}.</div>`; setTimeout(next, 1400); return; }
  panel.innerHTML = '<div class="scan-msg">Looking up…</div>';
  let r; try { r = await api('/invscan/resolve/' + encodeURIComponent(code)); } catch (e) { panel.innerHTML = `<div class="scan-err">${esc(e.message)}</div>`; return; }
  const key = r.code || code;
  if (!r.in_stock) { panel.innerHTML = `<div class="scan-unknown">🚫 <span class="mono">${esc(key)}</span> isn't stocked at your store, so there's nothing to ${verb.toLowerCase()}. <button class="btn sm ghost" id="shSkip">Skip</button></div>`; $('shSkip').onclick = next; return; }
  const it = r.item; const cw = !!it.is_catch_weight;
  const dest = (toName || '').replace(/\s*\((CK|WH)\)\s*$/, '').trim();
  let dflt = (r.parsed && r.parsed.weightLb) || 1;
  if (verb === 'Ship') { try { const ords = await api('/invscan/ship/orders?to_location_id=' + to); const m = ords.find(o => o.item_name === it.item_name && o.remaining > 0); if (m) dflt = m.remaining; } catch { /* ignore */ } }
  panel.innerHTML = `<div class="scan-found">${vIcon} <strong>${esc(it.item_name)}</strong> <span class="muted">· ${nf(it.quantity)} ${esc(it.unit)} on hand${cw ? ' ⚖' : ''}</span>${scanLangs(r.glossary)}${scanSection(it)}
    <div class="scan-act"><input id="shQty" type="number" value="${dflt}" min="0" step="any"><span class="muted">→ ${esc(dest)}</span></div>
    <div class="scan-act"><button class="btn" id="shGo">${vIcon} ${verb}</button><button class="btn ghost" id="shNext">Skip</button></div></div>`;
  $('shNext').onclick = next;
  $('shGo').onclick = async () => {
    const btn = $('shGo'); if (btn.disabled) return; btn.disabled = true;
    const qv = $('shQty').value;
    const body = { to_location_id: to, code: key, quantity: qv };
    try {
      let rr = await api('/invscan/ship', { method: 'POST', body: JSON.stringify(body) });
      if (rr.duplicate) { if (!confirm(rr.message)) { btn.disabled = false; return; } rr = await api('/invscan/ship', { method: 'POST', body: JSON.stringify(Object.assign({}, body, { confirm: true })) }); }
      toast(`${vPast} ${nf(qv)} ${it.unit} → ${dest}${rr.order ? (rr.order.shipped ? ' · order complete ✅' : ` · order ${nf(rr.order.ck_qty)}/${nf(rr.order.requested_qty)}`) : ''}`);
      if (refreshOrders) refreshOrders(); next();
    } catch (e) { toast(e.message, true); btn.disabled = false; }
  };
}

// Scan-to-use: consume stock at THIS store (kitchen prep / to serve).
async function handleUse(code, panel, next) {
  panel.innerHTML = '<div class="scan-msg">Looking up…</div>';
  let r; try { r = await api('/invscan/resolve/' + encodeURIComponent(code)); } catch (e) { panel.innerHTML = `<div class="scan-err">${esc(e.message)}</div>`; return; }
  const key = r.code || code;
  if (!r.in_stock) { panel.innerHTML = `<div class="scan-unknown">🚫 <span class="mono">${esc(key)}</span> isn't stocked at your store. <button class="btn sm ghost" id="uSkip">Skip</button></div>`; $('uSkip').onclick = next; return; }
  const it = r.item; const cw = !!it.is_catch_weight;
  const wt = (r.parsed && r.parsed.weightLb) || '';
  panel.innerHTML = `<div class="scan-found">🍳 <strong>${esc(it.item_name)}</strong> <span class="muted">· ${nf(it.quantity)} ${esc(it.unit)} on hand${cw ? ' ⚖' : ''}</span>${scanLangs(r.glossary)}${scanSection(it)}
    <div class="scan-act"><input id="uQty" type="number" value="${cw ? (wt || '') : (wt || 1)}" min="0" step="any" placeholder="${cw ? 'weight used' : 'qty used'}"><input id="uReason" placeholder="Reason (e.g. prep, serve)"></div>
    <div class="scan-act"><button class="btn" id="uGo">🍳 Record use</button><button class="btn ghost" id="uNext">Skip</button></div></div>`;
  $('uNext').onclick = next;
  $('uGo').onclick = async () => {
    const btn = $('uGo'); if (btn.disabled) return; btn.disabled = true;
    const qv = $('uQty').value;
    const body = { code: key, reason: $('uReason').value.trim() || undefined };
    if (cw) body.weight = qv; else body.quantity = qv;
    try { const rr = await api('/invscan/use', { method: 'POST', body: JSON.stringify(body) }); toast(`Used ${nf(qv)} ${it.unit} · ${it.item_name} → ${nf(rr.item.quantity)} left`); next(); } catch (e) { toast(e.message, true); btn.disabled = false; }
  };
}

async function renderAlerts() {
  const v = $('view');
  if (!S.alertTab) S.alertTab = 'active';
  v.innerHTML = `<div class="section-head"><h2>🔔 Alerts</h2></div>
    <div class="seg" style="margin-bottom:.7rem"><button class="seg-btn ${S.alertTab === 'active' ? 'active' : ''}" data-at="active">Active${S.alertCount ? ` (${S.alertCount})` : ''}</button><button class="seg-btn ${S.alertTab === 'history' ? 'active' : ''}" data-at="history">History</button></div>
    <div id="alBody"><div class="empty">Loading…</div></div>`;
  v.querySelectorAll('[data-at]').forEach(b => b.onclick = () => { S.alertTab = b.dataset.at; renderAlerts(); });
  let d; try { d = await api('/alerts/inbox'); } catch (e) { const el = $('alBody'); if (el) el.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  if (S.view !== 'alerts') return;
  S.alertCount = d.active_count || 0; renderNav();
  const at = $('view').querySelector('[data-at="active"]'); if (at) at.textContent = 'Active' + (S.alertCount ? ` (${S.alertCount})` : '');
  const list = S.alertTab === 'active' ? d.active : d.history;
  if (!list.length) { $('alBody').innerHTML = `<div class="empty">${S.alertTab === 'active' ? 'No active alerts — you’re all caught up. 🎉' : 'No past alerts yet.'}</div>`; return; }
  const srcOf = (a) => /^(🍽|🧾|🧽|⏱)/.test(a.body || '') ? 'Service Flow' : a.sender_name;
  $('alBody').innerHTML = list.map(a => `<div class="al-card${a.priority === 'urgent' ? ' al-urgent' : ''}${a.status === 'waiting' ? ' al-waiting' : ''}">
    <div class="al-body">${a.priority === 'urgent' ? '🔴 ' : ''}${esc(a.body)}</div>
    <div class="al-meta">from ${esc(srcOf(a))} · ${msgAgo(a.created_at)}${a.mine_done_at ? ` · ✅ done ${msgAgo(a.mine_done_at)}` : ''}</div>
    ${alertActions(a)}
  </div>`).join('');
  const body = $('alBody');
  body.querySelectorAll('[data-ack]').forEach(b => b.onclick = () => { b.disabled = true; api(`/alerts/${b.dataset.ack}/ack`, { method: 'POST', body: '{}' }).then(() => { toast('Acknowledged — tap Done when finished'); renderAlerts(); }).catch(e => { toast(e.message, true); b.disabled = false; }); });
  body.querySelectorAll('[data-done]').forEach(b => b.onclick = () => { b.disabled = true; api(`/alerts/${b.dataset.done}/complete`, { method: 'POST', body: '{}' }).then(() => { toast('Marked done — moved to History'); try { _shownAlerts.delete(+b.dataset.done); } catch { /* ignore */ } refreshAlertCount(); renderAlerts(); }).catch(e => { toast(e.message, true); b.disabled = false; }); });
  // Service Flow: claim ("On It") reveals the status actions; the exclusion query then
  // drops this alert off any other targeted staffer's list.
  body.querySelectorAll('[data-claim]').forEach(b => b.onclick = () => { b.disabled = true; api(`/alerts/${b.dataset.claim}/claim`, { method: 'POST', body: '{}' }).then(() => { toast('You’ve got it — check the table & kitchen'); renderAlerts(); }).catch(e => { toast(e.message, true); refreshAlertCount(); renderAlerts(); }); });
  // Status action: Mark Served / Mark Bussed / Checked resolve it (and move the board);
  // Waiting parks it for a ~5-min re-nudge until the food is out.
  body.querySelectorAll('[data-flow]').forEach(b => b.onclick = () => {
    b.disabled = true;
    const act = b.dataset.act;
    api(`/alerts/${b.dataset.flow}/flow`, { method: 'POST', body: JSON.stringify({ action: act }) })
      .then(() => {
        toast(flowActToast(act));
        if (!FLOW_WAIT_ACTS.includes(act)) { try { _shownAlerts.delete(+b.dataset.flow); } catch { /* ignore */ } }
        refreshAlertCount(); if (S.view === 'serviceflow') renderStaffServiceFlow(); renderAlerts();
      })
      .catch(e => { toast(e.message, true); b.disabled = false; });
  });
}
// Action row for one alert card. Manual alerts keep On-it / Done; Service Flow alerts
// use the claim-and-track lifecycle (On It → Mark Served / Waiting, etc.).
const FLOW_ACT_LABEL = { served: '✅ Mark Served', paid: '💳 Paid', bussed: '🧽 Mark Bussed', waiting: '⏳ Waiting', notyet: '⏳ Not yet' };
const FLOW_WAIT_ACTS = ['waiting', 'notyet'];   // snooze/re-nudge actions (not a resolve)
const flowActToast = (act) => ({
  served: 'Marked served — updated on the board', paid: 'Marked paid — busser alerted',
  bussed: 'Bussed — table cleared', waiting: 'Waiting — the floor will be re-alerted soon.',
  notyet: 'Not yet — we’ll re-check the table shortly.',
}[act] || 'Updated');
function alertActions(a) {
  if (S.alertTab !== 'active') return '';
  if (a.flow_kind && a.actions) {
    if (!a.mine_claim) return `<div class="al-act"><button class="btn" data-claim="${a.id}">🙋 On It</button></div>`;
    const waiting = a.status === 'waiting';
    const btns = a.actions.map(act => `<button class="btn ${act === 'waiting' ? 'ghost' : ''}" data-flow="${a.id}" data-act="${act}">${FLOW_ACT_LABEL[act] || act}</button>`).join('');
    return `${waiting ? '<div class="al-wait">⏳ Waiting — the floor is re-alerted every ~5 min until it’s served.</div>' : ''}<div class="al-act">${btns}</div>`;
  }
  return `<div class="al-act">${a.mine_ack ? '<span class="muted">✓ On it</span>' : `<button class="btn ghost" data-ack="${a.id}">✓ On it</button>`}<button class="btn" data-done="${a.id}">✓ Done</button></div>`;
}

// ── Service Flow board (floor staff tap Served / Done; alerts arrive as floor pings) ──
const SF2_STATE = {
  seated: ['🪑 Seated', 'sf2-seated'],
  awaiting_food: ['⏳ Awaiting food', 'sf2-await'],
  in_service: ['🍜 In service', 'sf2-serv'],
  ready_to_bus: ['💳 Paid', 'sf2-bus'],
};
async function renderStaffServiceFlow() {
  const v = $('view');
  v.innerHTML = '<div class="empty">Loading…</div>';
  const q = S.sfLocSel ? '?location_id=' + encodeURIComponent(S.sfLocSel) : '';
  let d; try { d = await api('/serviceflow/board' + q); } catch (e) { v.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  if (S.view !== 'serviceflow') return;
  const stores = d.stores || [];
  // If this staffer covers several ON stores, offer a picker; keep the selection valid.
  if (S.sfLocSel && stores.length && !stores.some(s => String(s.id) === String(S.sfLocSel))) { S.sfLocSel = null; }
  if (!S.sfLocSel && d.location_id) S.sfLocSel = String(d.location_id);
  const picker = stores.length > 1
    ? `<label class="sf2-picker">Store <select id="sfLocSel">${stores.map(s => `<option value="${s.id}" ${String(S.sfLocSel) === String(s.id) ? 'selected' : ''}>${esc(short(s.name))}</option>`).join('')}</select></label>`
    : '';
  if (!d.enabled) {
    v.innerHTML = `${picker ? `<div class="section-head"><h2>⏱️ Service Flow</h2>${picker}</div>` : ''}<div class="empty">Service Flow isn’t on for ${stores.length ? 'this store' : 'your store'} right now.</div>`;
    const sel = $('sfLocSel'); if (sel) sel.onchange = (e) => { S.sfLocSel = e.target.value; renderStaffServiceFlow(); };
    return;
  }
  const card = (t) => {
    const [lbl, cls] = SF2_STATE[t.state] || ['', ''];
    // Seated = host sat the party; no Toast order yet, so no Serve/Bus actions. It clears
    // itself once the guest opens an order in Toast, then reappears as Awaiting food.
    if (t.is_seated) {
      return `<div class="sf2-card sf2-seated sf2-seatcard" title="Seated — waiting for the guest to order">
        <div class="sf2-top"><b>Table ${esc(t.table_name || '—')}</b><span>${t.minutes_open != null ? t.minutes_open + 'm' : ''}</span></div>
        <div class="sf2-sub">${lbl}${t.server_name ? ' · ' + esc(t.server_name) : ''}${t.guests ? ' · ' + t.guests + '👤' : ''}</div>
        <div class="sf2-act"><button class="btn ghost" data-left="${t.visit_id}">🚪 Left</button></div>
      </div>`;
    }
    return `<div class="sf2-card ${cls}${t.alert ? ' sf2-alert' : ''}">
      <div class="sf2-top"><b>Table ${esc(t.table_name || '—')}</b><span>${t.minutes_open != null ? t.minutes_open + 'm' : ''}</span></div>
      <div class="sf2-sub">${lbl}${t.server_name ? ' · ' + esc(t.server_name) : ''}</div>
      <div class="sf2-act">
        ${!t.served && !t.paid ? `<button class="btn" data-served="${t.order_guid}">✅ Served</button>` : (t.served && !t.paid ? '<span class="muted">✅ Served</span>' : '')}
      </div>
    </div>`;
  };
  const sfSeated = d.seated || [];
  v.innerHTML = `<div class="section-head"><h2>⏱️ Service Flow</h2>${picker}<span class="muted">${sfSeated.length ? sfSeated.length + ' seated · ' : ''}${d.counts.total} open · food ${d.served_min}m · pay ${d.pay_min}m after served</span></div>
    ${(sfSeated.length || d.tables.length)
      ? `${sfSeated.length ? `<div class="sf2-grid sf2-seatgrid">${sfSeated.map(card).join('')}</div>` : ''}${d.tables.length ? `<div class="sf2-grid">${d.tables.map(card).join('')}</div>` : ''}`
      : '<div class="empty">No open dine-in tables right now.</div>'}`;
  { const sel = $('sfLocSel'); if (sel) sel.onchange = (e) => { S.sfLocSel = e.target.value; renderStaffServiceFlow(); }; }
  v.querySelectorAll('[data-served]').forEach(b => b.onclick = () => { b.disabled = true; api('/serviceflow/' + b.dataset.served + '/served', { method: 'POST' }).then(() => { toast('Marked served'); renderStaffServiceFlow(); }).catch(e => { toast(e.message, true); b.disabled = false; }); });
  v.querySelectorAll('[data-done]').forEach(b => b.onclick = () => { b.disabled = true; api('/serviceflow/' + b.dataset.done + '/done', { method: 'POST' }).then(() => { toast('Table cleared'); renderStaffServiceFlow(); }).catch(e => { toast(e.message, true); b.disabled = false; }); });
  v.querySelectorAll('[data-left]').forEach(b => b.onclick = () => { if (!confirm('Free this table? The seated guest will be removed.')) return; b.disabled = true; api('/serviceflow/seated-left/' + b.dataset.left, { method: 'POST' }).then(() => { toast('Table freed'); renderStaffServiceFlow(); }).catch(e => { toast(e.message, true); b.disabled = false; }); });
  clearTimeout(S._sf2Timer);
  S._sf2Timer = setTimeout(() => { if (S.view === 'serviceflow' && !$('modalHost').innerHTML) renderStaffServiceFlow(); }, 30000);
}

// ── Settings: per-device preferences (currently the alert sound / vibration) ───
function renderSettings() {
  const v = $('view');
  const row = (key, label, desc, on) => `<div class="set-row">
    <div class="set-text"><div class="set-label">${label}</div><div class="set-desc">${esc(desc)}</div></div>
    <button class="tgl ${on ? 'on' : ''}" data-tgl="${key}" role="switch" aria-checked="${on}" title="Toggle"><span class="tgl-dot"></span></button>
  </div>`;
  v.innerHTML = `
    <div class="section-head"><h2>⚙️ Settings</h2></div>
    <p class="sub" style="margin-top:-.6rem;color:var(--muted)">Saved on <strong>this device</strong> only — set your phone loud on the floor, silent at the pass.</p>
    <div class="set-card">
      <h3 style="margin:.1rem 0 .2rem;font-size:1.05rem">Floor alerts</h3>
      ${row('phnw_alert_sound', 'Alert sound', 'Play a chime when an urgent alert pops up.', alertSoundOn())}
      ${row('phnw_alert_vibrate', 'Alert vibration', 'Vibrate the device (phones & tablets) on an alert.', alertVibrateOn())}
      <button class="btn ghost" id="setTest" style="margin-top:.9rem">🔔 Preview alert</button>
    </div>
    <div class="set-card">
      <h3 style="margin:.1rem 0 .2rem;font-size:1.05rem">Messages &amp; chat</h3>
      ${row('phnw_msg_notify', 'New message pop-ups', 'Show a pop-up when a new message or team chat arrives.', msgNotifyOn())}
      ${row('phnw_msg_sound', 'Message sound', 'Play a chime for a new message or chat.', msgSoundOn())}
      ${row('phnw_msg_vibrate', 'Message vibration', 'Vibrate the device for a new message or chat.', msgVibrateOn())}
      ${row('phnw_renag', 'Repeat reminder', 'If a message, chat, or alert is still unread after 10 minutes, remind me again.', renagOn())}
      <button class="btn ghost" id="setTestMsg" style="margin-top:.9rem">✉️ Preview notification</button>
    </div>
    ${pushCardHtml()}`;
  v.querySelectorAll('[data-tgl]').forEach(b => b.onclick = () => {
    const k = b.dataset.tgl, on = localStorage.getItem(k) !== '0';
    try { localStorage.setItem(k, on ? '0' : '1'); } catch { /* private mode */ }
    b.classList.toggle('on', !on); b.setAttribute('aria-checked', String(!on));
    toast(!on ? 'On' : 'Off');
  });
  $('setTest').onclick = () => showAlertPopup({ id: 'preview-' + Date.now(), preview: true, body: 'This is a preview alert', sender_name: 'You', priority: 'urgent' });
  $('setTestMsg').onclick = () => showNotifyToast({ icon: '✉️', title: 'New message', body: 'This is a preview notification.' });
  if ($('pushEnable')) $('pushEnable').onclick = enablePush;
  if ($('pushDisable')) $('pushDisable').onclick = disablePush;
}

// Shareable step-by-step setup guide (iPhone & Android, EN/ES/VI).
const SETUP_GUIDE_URL = '/setup';

// The "Device notifications" settings card — its content depends on whether this
// browser supports push and the current permission state.
function pushCardHtml() {
  const supported = pushSupported();
  const perm = pushPermission();
  const pOn = (() => { try { return localStorage.getItem('phnw_push_on') !== '0'; } catch { return true; } })();
  let inner;
  if (!supported) {
    inner = `<p class="set-desc">Not available in this browser. On <b>iPhone/iPad</b>, tap <b>Share → Add to Home Screen</b>, open the app from your Home Screen, then turn this on.</p>`;
  } else if (perm === 'denied') {
    inner = `<p class="set-desc">Notifications are <b>blocked</b> for this app. Turn them on in your device or browser settings, then reopen the app.</p>`;
  } else if (perm === 'granted' && pOn) {
    inner = `<div class="set-desc" style="color:var(--ok);font-weight:600">🔔 On for this device.</div>
      <button class="btn ghost" id="pushDisable" style="margin-top:.6rem">Turn off</button>`;
  } else {
    inner = `<button class="btn" id="pushEnable">🔔 Enable notifications</button>`;
  }
  return `<div class="set-card">
      <h3 style="margin:.1rem 0 .2rem;font-size:1.05rem">📲 Device notifications</h3>
      <p class="set-desc" style="margin:.1rem 0 .6rem">Get a real notification — with sound &amp; vibration — for new messages, chats and alerts, <b>even when the app is closed or your phone is on silent</b>. Set this up once on each device.</p>
      ${inner}
      <div style="margin-top:.9rem"><a href="${SETUP_GUIDE_URL}" target="_blank" rel="noopener" class="setup-link">📖 How to set this up (iPhone &amp; Android)</a></div>
    </div>`;
}

// Manager composer: pick who, pick a preset or type a message, choose priority, send.
async function openAlertComposer() {
  let staff = [], roles = [];
  try { const d = await api('/alerts/staff?location_id=' + encodeURIComponent(S.loc || '')); staff = d.staff || []; roles = d.roles || []; }
  catch (e) { return toast(e.message, true); }
  const roleOpts = roles.map(r => `<option value="${r}">${esc(ALERT_ROLE_LABEL[r] || roleWord(r))}</option>`).join('');
  const staffOpts = staff.map(s => `<option value="${s.id}">${esc(s.name)} · ${esc(roleWord(s.role))}</option>`).join('');
  const chips = ALERT_PRESETS.map(p => `<button type="button" class="al-chip" data-preset="${esc(p)}">${esc(p.replace('{n}', '#'))}</button>`).join('');
  const body = `
    <div class="al-field"><label>Who</label>
      <div class="seg" id="alTarget">
        <button type="button" class="seg-btn active" data-t="all">Everyone on floor</button>
        <button type="button" class="seg-btn" data-t="role" ${roles.length ? '' : 'disabled'}>A role</button>
        <button type="button" class="seg-btn" data-t="user" ${staff.length ? '' : 'disabled'}>A person</button>
      </div>
      <select id="alRole" class="hidden" style="margin-top:.4rem">${roleOpts || '<option>—</option>'}</select>
      <select id="alUser" class="hidden" style="margin-top:.4rem">${staffOpts || '<option>—</option>'}</select>
    </div>
    <div class="al-field"><label>Quick messages</label><div class="al-chips">${chips}</div>
      <div style="display:flex;gap:.5rem;align-items:center;margin-top:.4rem"><span style="font-size:.85rem;color:var(--muted)">Table #</span><input id="alTable" inputmode="numeric" style="width:70px" placeholder="e.g. 5"></div>
    </div>
    <div class="al-field"><label>Message</label><textarea id="alBody" rows="2" placeholder="Type or pick a quick message above"></textarea></div>
    <div class="al-field"><label>Priority</label>
      <div class="seg" id="alPrio"><button type="button" class="seg-btn active" data-p="urgent">🔴 Urgent</button><button type="button" class="seg-btn" data-p="normal">Normal</button></div>
    </div>`;
  modal('🔔 Send floor alert', body, async () => {
    const target = document.querySelector('#alTarget .seg-btn.active').dataset.t;
    const priority = document.querySelector('#alPrio .seg-btn.active').dataset.p;
    const text = $('alBody').value.trim();
    if (!text) throw new Error('Type or pick a message.');
    const payload = { target_type: target, body: text, priority, location_id: S.loc };
    if (target === 'role') payload.target_role = $('alRole').value;
    if (target === 'user') payload.target_user_id = $('alUser').value;
    await api('/alerts', { method: 'POST', body: JSON.stringify(payload) });
    toast('Alert sent 🔔');
  }, 'Send alert');
  // Wire the composer's inner controls.
  const setTable = () => { const n = ($('alTable').value || '').trim(); document.querySelectorAll('.al-chip').forEach(c => c.textContent = c.dataset.preset.replace('{n}', n || '#')); };
  $('alTable').oninput = setTable;
  document.querySelectorAll('#alTarget .seg-btn').forEach(b => b.onclick = () => {
    if (b.disabled) return;
    document.querySelectorAll('#alTarget .seg-btn').forEach(x => x.classList.toggle('active', x === b));
    $('alRole').classList.toggle('hidden', b.dataset.t !== 'role');
    $('alUser').classList.toggle('hidden', b.dataset.t !== 'user');
  });
  document.querySelectorAll('#alPrio .seg-btn').forEach(b => b.onclick = () => document.querySelectorAll('#alPrio .seg-btn').forEach(x => x.classList.toggle('active', x === b)));
  document.querySelectorAll('.al-chip').forEach(c => c.onclick = () => { const n = ($('alTable').value || '').trim(); $('alBody').value = c.dataset.preset.replace('{n}', n || ''); });
}

// ── Visual floor map (shared by the seat picker and the Floor Plan editor) ────
const AREA_COLORS = ['#2b5bd7', '#b4630b', '#1e7e34', '#7a1420', '#6d28d9', '#0e7490', '#be185d'];
const areaColorHex = (i) => AREA_COLORS[i % AREA_COLORS.length];
function fpLegend(areas, editable) {
  const tag = editable ? 'button' : 'span';
  return areas.map((a, i) => `<${tag} class="fp-leg${editable ? ' ed' : ''}"${editable ? ` data-area="${a.id}"` : ''}><span class="fp-dot" style="background:${areaColorHex(i)}"></span>${esc(a.name)}${a.tables ? ` <span class="fp-leg-n">${a.tables.length}</span>` : ''}</${tag}>`).join('');
}
function roomSvg(outline) {
  if (!Array.isArray(outline) || outline.length < 3) return '';
  return `<svg class="room-svg" viewBox="0 0 100 100" preserveAspectRatio="none"><polygon points="${outline.map(p => `${p.x},${p.y}`).join(' ')}"/></svg>`;
}
// Area name labels floated above each area's first row (groups the floor map by area).
function areaBands(fp) {
  return (fp.areas || []).map(a => {
    const ts = (a.tables || []).filter(t => t.pos_y != null);
    if (!ts.length || !a.name) return '';
    const minY = Math.min(...ts.map(t => t.pos_y));
    return `<div class="fp-band" style="top:${minY}%">${esc(a.name)}</div>`;
  }).join('');
}
// Board height (padding-bottom %) so tables never overlap; from the saved floor layout.
function fbStyle(fp) { return fp && fp.aspect ? ` style="--fb-aspect:${fp.aspect}%"` : ''; }
function ftableEl(t, ci, mode) {
  const cls = ['ftable', t.shape === 'square' ? 'sq' : '', t.occupied ? 'occ' : '', t.is_active === 0 ? 'off' : ''].filter(Boolean).join(' ');
  const attr = mode === 'pick' ? (t.occupied ? '' : ` data-pick="${esc(t.label)}"`) : (mode === 'edit' ? ` data-tid="${t.id}"` : '');
  const title = t.occupied ? 'Occupied · ' + esc(t.guest || '') : `${esc(t.label)} · ${t.seats} seats`;
  return `<div class="${cls}"${attr} style="left:${t.pos_x}%;top:${t.pos_y}%;--ac:${areaColorHex(ci)}" title="${title}">${ftLabel(t.label)}<span class="ftable-s">${t.seats}p</span></div>`;
}

// Seat a party by tapping a table on the floor map (occupied tables are greyed).
// Seat a waiting party: pick a free table on the live map → mark it occupied
// (in the Management floor plan) and mark the party seated at that table.
async function seatModal(id, name, party) {
  const size = Math.max(1, parseInt(party, 10) || 2);   // seat the party at its real size, not a fixed 2
  let fp;
  try { fp = await api(q('/floormap')); } catch { fp = { areas: [] }; }
  const tablesHtml = fp.areas.flatMap(a => a.tables).map(t => {
    if (t.status !== 'available') return statusTableEl(t); // occupied → shown greyed, not pickable
    return `<div class="ftable ${t.shape === 'square' ? 'sq' : ''}" data-pick="${t.id}" data-label="${esc(t.label)}" style="left:${t.pos_x}%;top:${t.pos_y}%;--ac:#16a34a;--abg:#dcfce7" title="${esc(t.label)} · ${t.seats} seats">${ftLabel(t.label)}<span class="ftable-s">${t.seats}p</span></div>`;
  }).join('');
  const body = `<p class="sub" style="margin:.1rem 0 .5rem">Tap a free (green) table for <strong>${esc(name)}</strong>.</p>
    ${statusLegend(fp)}
    <div class="floor-board picker" id="floorBoard"${fbStyle(fp)}>${roomSvg(fp.room_outline)}${areaBands(fp)}${tablesHtml || '<div class="fp-empty">No tables — set them up in the Management app.</div>'}</div>
    <label style="margin-top:.5rem;display:block;font-size:.83rem;color:var(--muted)">Selected: <strong id="selName">none</strong></label>
    <input type="hidden" id="fSel" /><input type="hidden" id="fSelLabel" />`;
  modal(`Seat ${name}`, body, async () => {
    const tid = $('fSel').value, label = $('fSelLabel').value;
    // Mark the floor table occupied (carries location_id — required for owner/all-location users — and
    // the waitlist_ref so Management back-syncs). If this fails (e.g. the table was just taken), we must
    // STILL take the guest off the waitlist below — the host asked to seat them, so they can't linger.
    let floorErr = null;
    if (tid) {
      try { await api(`/floormap/tables/${tid}/seat`, { method: 'PUT', body: JSON.stringify({ guest_name: name, party_size: size, source: 'waitlist', waitlist_ref: String(id), location_id: S.loc || undefined }) }); }
      catch (e) { floorErr = e; }
    }
    // Always clear the board. A successful floor seat already back-synced this row to 'seated', so this
    // can return 409 ("no longer waiting") — that's success (the guest is already off), not an error.
    try { await api(`/waitlist/${id}/seat`, { method: 'PUT', body: JSON.stringify({ table_number: label || null }) }); }
    catch (e) { if (!/no longer waiting/i.test(e.message || '')) throw e; }
    toast(floorErr ? `${name} taken off the waitlist — but ${label || 'the table'} wasn't marked on the floor (${floorErr.message})` : `${name} seated${label ? ' at ' + label : ''}`, !!floorErr);
    render();
  }, 'Seat party');
  const host = $('modalHost');
  host.querySelectorAll('[data-pick]').forEach(el => el.onclick = () => {
    host.querySelectorAll('.ftable').forEach(x => x.classList.remove('sel'));
    el.classList.add('sel'); $('fSel').value = el.dataset.pick; $('fSelLabel').value = el.dataset.label; $('selName').textContent = el.dataset.label;
  });
}

const ACTION_LABEL = {
  party_added: ['Added', 'gold'], party_notified: ['Notified', 'gold'],
  party_seated: ['Seated', 'seated'], party_left: ['Removed', 'left'],
  area_add: ['Area added', 'gold'], area_remove: ['Area removed', 'left'],
  table_add: ['Table added', 'gold'], table_remove: ['Table removed', 'left'],
};
function auditSummary(a) {
  const d = a.detail || {};
  const bits = [];
  if (d.guest) bits.push(esc(d.guest));
  if (d.party_size != null) bits.push('party of ' + d.party_size);
  if (d.table_number) bits.push('table ' + esc(d.table_number));
  if (d.channel === 'sms') bits.push('by SMS');
  return bits.join(' · ');
}

async function renderBoard() {
  const [queue, stats, history, audit, svc] = await Promise.all([api(q('/waitlist/')), api(q('/waitlist/stats')), api(q('/waitlist/history')), api(q('/waitlist/audit')), api(q('/service')).catch(() => ({ summary: {} }))]);
  // Walk-ins today = staff-registered walk-ins only (Front Desk / Table Map);
  // the kiosk offers no walk-in option.
  const walkins = (svc.summary && svc.summary.walkins_today) || 0;
  $('view').innerHTML = `
    <div class="stats">
      <div class="stat"><div class="label">Waiting now</div><div class="value">${stats.waiting}</div></div>
      <div class="stat"><div class="label">Longest wait</div><div class="value ${stats.longest_wait_min >= 30 ? 'warn' : ''}">${stats.longest_wait_min}m</div></div>
      <div class="stat"><div class="label">Quote next party</div><div class="value">${stats.next_quote_min}m</div></div>
      <div class="stat"><div class="label">Seated today</div><div class="value">${stats.seated_today}</div></div>
      <div class="stat"><div class="label">Staff walk-ins today</div><div class="value">🚶 ${walkins}</div></div>
    </div>
    <div class="section-head"><h2>Waiting (${queue.length})</h2><div style="display:flex;gap:.5rem"><button class="btn ghost big" id="walkinBtn">🚶 Walk-in</button><button class="btn big" id="addBtn">+ Add party</button></div></div>
    <div id="queue">
      ${queue.length ? queue.map((p, i) => partyCard(p, i)).join('') : '<div class="empty">No one waiting. Tap “Add party” to check in a walk-in.</div>'}
    </div>
    <div class="section-head" style="margin-top:2rem"><h2>Handled today</h2></div>
    <div class="hist"><table><thead><tr><th>Guest</th><th>Party</th><th>Status</th><th>Table</th><th>Time</th></tr></thead><tbody>
      ${history.length ? history.map(h => `<tr><td>${esc(h.guest_name)}</td><td>${h.party_size}</td><td><span class="badge ${h.status}">${h.status}</span></td><td>${esc(h.table_number || '—')}</td><td>${esc((h.seated_at || h.created_at || '').slice(11, 16))}</td></tr>`).join('') : '<tr><td colspan="5" style="text-align:center;color:var(--muted);padding:1.5rem">No parties handled yet today.</td></tr>'}
    </tbody></table></div>

    <div class="section-head" style="margin-top:2rem"><h2>Activity log <span style="font-weight:400;color:var(--muted);font-size:.9rem">— who did what</span></h2></div>
    <div class="hist"><table><thead><tr><th>When</th><th>Action</th><th>Details</th><th>Who</th></tr></thead><tbody>
      ${audit.length ? audit.map(a => { const [lbl, tone] = ACTION_LABEL[a.action] || [a.action, 'left']; return `<tr><td>${esc(fmtLocalHm(a.created_at))}</td><td><span class="badge ${tone === 'gold' ? 'seated' : tone}" style="${tone === 'gold' ? 'background:var(--gold-soft);color:#92400e' : ''}">${lbl}</span></td><td>${auditSummary(a)}</td><td><strong>${esc(a.user_name || '—')}</strong>${a.user_role ? ` <span style="color:var(--muted)">· ${esc(a.user_role)}</span>` : ''}</td></tr>`; }).join('') : '<tr><td colspan="4" style="text-align:center;color:var(--muted);padding:1.5rem">No activity logged yet today.</td></tr>'}
    </tbody></table></div>`;

  $('addBtn').onclick = openAdd;
  $('walkinBtn').onclick = walkInModal;
  $('view').querySelectorAll('[data-act]').forEach(b => b.onclick = () => act(b.dataset.act, b.dataset.id, b.dataset.name, b.dataset.party));
}

// Walk-in: a guest the host walks in and seats right away (no waiting list) —
// pick a free table and go. Seats directly onto the visit lifecycle, so it
// flows into the Service lists for a server.
async function walkInModal() {
  let fp;
  try { fp = await api(q('/floormap')); } catch { fp = { areas: [] }; }
  const tablesHtml = fp.areas.flatMap(a => a.tables).map(t => {
    if (t.status !== 'available') return statusTableEl(t); // occupied → greyed, not pickable
    return `<div class="ftable ${t.shape === 'square' ? 'sq' : ''}" data-pick="${t.id}" data-label="${esc(t.label)}" style="left:${t.pos_x}%;top:${t.pos_y}%;--ac:#16a34a;--abg:#dcfce7" title="${esc(t.label)} · ${t.seats} seats">${ftLabel(t.label)}<span class="ftable-s">${t.seats}p</span></div>`;
  }).join('');
  const body = `
    <label>Guest name (optional)</label><input id="wName" placeholder="e.g. Walk-in" />
    <label>Party size</label>
    <div class="stepper"><button type="button" id="wMinus">−</button><span class="n" id="wSizeN">2</span><button type="button" id="wPlus">+</button></div>
    <p class="sub" style="margin:.6rem 0 .3rem">Tap a free (green) table to seat now.</p>
    ${statusLegend(fp)}
    <div class="floor-board picker" id="floorBoard"${fbStyle(fp)}>${roomSvg(fp.room_outline)}${areaBands(fp)}${tablesHtml || '<div class="fp-empty">No tables — set them up in the Management app.</div>'}</div>
    <label style="margin-top:.5rem;display:block;font-size:.83rem;color:var(--muted)">Selected: <strong id="wSelName">none</strong></label>
    <input type="hidden" id="wSel" />`;
  let size = 2;
  modal('Seat a walk-in', body, async () => {
    const tid = $('wSel').value;
    if (!tid) throw new Error('Tap a free table first.');
    const name = $('wName').value.trim() || 'Walk-in';
    await api('/service', { method: 'POST', body: JSON.stringify({ guest_name: name, party_size: size, table_id: tid, source: 'walkin' }) });
    toast(`${name} seated`); render();
  }, 'Seat walk-in');
  const host = $('modalHost');
  const setSize = (n) => { size = Math.max(1, n); $('wSizeN').textContent = size; };
  $('wMinus').onclick = () => setSize(size - 1);
  $('wPlus').onclick = () => setSize(size + 1);
  host.querySelectorAll('[data-pick]').forEach(el => el.onclick = () => {
    host.querySelectorAll('.ftable').forEach(x => x.classList.remove('sel'));
    el.classList.add('sel'); $('wSel').value = el.dataset.pick; $('wSelName').textContent = el.dataset.label;
  });
}

function partyCard(p, i) {
  const notified = !!p.notified_at;
  return `<div class="party ${notified ? 'notified' : ''}">
    <div class="pos">${i + 1}</div>
    <div class="info">
      <div class="name">${esc(p.guest_name)}${p.source === 'self' ? '<span class="tag self">SELF CHECK-IN</span>' : ''}${notified ? '<span class="tag">NOTIFIED</span>' : ''}</div>
      <div class="meta">👥 ${p.party_size}${p.phone ? ' · 📱 ' + esc(p.phone) : ''}</div>
    </div>
    <div class="waited"><b>${waited(p.created_at)}m</b>waited${p.quoted_minutes != null ? ` · quoted ${p.quoted_minutes}m` : ''}</div>
    <div class="acts">
      ${notified ? '' : `<button class="btn ghost" data-act="notify" data-id="${p.id}" data-name="${esc(p.guest_name)}">🔔 Notify</button>`}
      <button class="btn green" data-act="seat" data-id="${p.id}" data-name="${esc(p.guest_name)}" data-party="${p.party_size}">Seat</button>
      <button class="btn ghost" data-act="leave" data-id="${p.id}">Left</button>
    </div>
  </div>`;
}

async function openAdd() {
  let size = 2;
  modal('Add party', `
    <label>Guest name</label><input id="fName" placeholder="e.g. Nguyen, Kim" />
    <label>Phone (for SMS page)</label><input id="fPhone" inputmode="tel" placeholder="+1 408 555 0100" />
    <label style="display:flex;gap:.5rem;align-items:flex-start;font-weight:400;font-size:.85rem;line-height:1.4;margin:.2rem 0 .4rem;cursor:pointer">
      <input type="checkbox" id="fConsent" style="margin-top:.15rem;flex:0 0 auto" />
      <span>Guest agreed to receive text updates at this number (message &amp; data rates may apply; reply STOP to opt out). Only text guests who said yes.</span>
    </label>
    <label>Party size</label>
    <div class="stepper"><button type="button" id="minus">−</button><span class="n" id="sizeN">2</span><button type="button" id="plus">+</button></div>
  `, async () => {
    const name = $('fName').value.trim();
    if (!name) throw new Error('Guest name is required.');
    await api('/waitlist/', { method: 'POST', body: JSON.stringify({
      location_id: S.loc, guest_name: name, party_size: size, phone: $('fPhone').value.trim() || null,
      sms_consent: !!($('fConsent') && $('fConsent').checked), notes: null }) });
    toast('Party added to waitlist'); render();
  });
  const setN = () => $('sizeN').textContent = size;
  $('plus').onclick = () => { size = Math.min(50, size + 1); setN(); };
  $('minus').onclick = () => { size = Math.max(1, size - 1); setN(); };
}

async function act(action, id, name, party) {
  try {
    if (action === 'notify') {
      const r = await api(`/waitlist/${id}/notify`, { method: 'POST' });
      toast(r.sent ? `Paged ${name} by SMS 🔔`
        : (r.has_phone && !r.sms_consent) ? `Marked ready — ${name} didn't opt in to texts, please call them`
          : `Marked notified (no phone on file)`);
    } else if (action === 'seat') {
      return seatModal(id, name, party);
    } else if (action === 'leave') {
      await api(`/waitlist/${id}/leave`, { method: 'PUT' }); toast(`${name || 'Party'} removed`);
    }
    render();
  } catch (e) { toast(e.message, true); }
}

// ── Owner: Guest History (all time, any location) ──────────────────────────
const histFilter = { loc: '', start: '', end: '', status: '' };
function daysAgoISO(n) { return new Date(Date.now() - n * 86400000).toISOString().slice(0, 10); }
if (!histFilter.start) { histFilter.start = daysAgoISO(21); histFilter.end = daysAgoISO(0); }

function locOptions(selected) {
  return `<option value="">All 10 locations</option>` +
    S.locations.map(l => `<option value="${l.id}" ${String(selected) === String(l.id) ? 'selected' : ''}>${esc(l.name)}</option>`).join('');
}

async function renderHistory() {
  $('view').innerHTML = `
    <div class="section-head"><h2>Guest History <span style="font-weight:400;color:var(--muted);font-size:.9rem">— all guests, any point in time</span></h2>
      <button class="btn" id="exportCsv">⬇ Export CSV</button></div>
    <div class="filters">
      <div class="field"><label>Location</label><select id="hLoc">${locOptions(histFilter.loc)}</select></div>
      <div class="field"><label>From</label><input id="hStart" type="date" value="${histFilter.start}"></div>
      <div class="field"><label>To</label><input id="hEnd" type="date" value="${histFilter.end}"></div>
      <div class="field"><label>Status</label><select id="hStatus">
        <option value="">All</option><option value="seated">Seated</option><option value="left">Left</option><option value="waiting">Waiting</option>
      </select></div>
    </div>
    <div id="histResults"><p style="color:var(--muted)">Loading…</p></div>`;
  const bind = () => {
    histFilter.loc = $('hLoc').value; histFilter.start = $('hStart').value; histFilter.end = $('hEnd').value; histFilter.status = $('hStatus').value;
    loadHistory();
  };
  ['hLoc', 'hStart', 'hEnd', 'hStatus'].forEach(id => $(id).onchange = bind);
  $('hStatus').value = histFilter.status;
  $('exportCsv').onclick = exportHistoryCSV;
  loadHistory();
}

// Build a CSV cell: quote when it contains a comma, quote or newline.
function csvCell(v) {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

async function exportHistoryCSV() {
  const btn = $('exportCsv');
  const orig = btn.textContent;
  btn.textContent = 'Preparing…'; btn.disabled = true;
  try {
    const p = new URLSearchParams();
    if (histFilter.loc) p.set('location_id', histFilter.loc);
    if (histFilter.start) p.set('start', histFilter.start);
    if (histFilter.end) p.set('end', histFilter.end);
    if (histFilter.status) p.set('status', histFilter.status);
    p.set('limit', '50000'); // full export, not the display cap
    const rows = await api('/waitlist/history/all?' + p.toString());

    const headers = ['Date', 'Guest', 'Party Size', 'Location', 'Status', 'Phone',
      'Quoted (min)', 'Added At', 'Notified At', 'Seated At', 'Table'];
    const lines = [headers.join(',')];
    for (const r of rows) {
      lines.push([
        (r.created_at || '').slice(0, 10), r.guest_name, r.party_size, r.location_name,
        r.status, r.phone || '', r.quoted_minutes == null ? '' : r.quoted_minutes,
        r.created_at || '', r.notified_at || '', r.seated_at || '', r.table_number || '',
      ].map(csvCell).join(','));
    }
    const csv = '﻿' + lines.join('\r\n'); // BOM so Excel reads UTF-8

    const locPart = histFilter.loc
      ? (S.locations.find(l => String(l.id) === String(histFilter.loc)) || {}).name?.replace('Pho Ha Noi — ', '').replace(/\s+/g, '-')
      : 'all-locations';
    const fname = `pho-ha-noi_guest-history_${locPart}_${histFilter.start || 'start'}_to_${histFilter.end || 'end'}.csv`;

    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url; a.download = fname; document.body.appendChild(a); a.click();
    a.remove(); URL.revokeObjectURL(url);
    toast(`Exported ${rows.length} guests to CSV`);
  } catch (e) {
    toast(e.message, true);
  } finally {
    btn.textContent = orig; btn.disabled = false;
  }
}

async function loadHistory() {
  const p = new URLSearchParams();
  if (histFilter.loc) p.set('location_id', histFilter.loc);
  if (histFilter.start) p.set('start', histFilter.start);
  if (histFilter.end) p.set('end', histFilter.end);
  if (histFilter.status) p.set('status', histFilter.status);
  let rows;
  try { rows = await api('/waitlist/history/all?' + p.toString()); }
  catch (e) { $('histResults').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  const guests = rows.reduce((s, r) => s + (r.party_size || 0), 0);
  $('histResults').innerHTML = `
    <p style="color:var(--muted);margin:.2rem 0 1rem">${rows.length} parties · ${guests} guests in range</p>
    <div class="hist"><table><thead><tr><th>Date</th><th>Guest</th><th>Party</th><th>Location</th><th>Status</th><th>Phone</th><th>Seated</th></tr></thead><tbody>
      ${rows.length ? rows.map(r => `<tr>
        <td>${esc((r.created_at || '').slice(0, 10))}</td>
        <td>${esc(r.guest_name)}</td>
        <td>${r.party_size}</td>
        <td>${esc((r.location_name || '').replace('Pho Ha Noi — ', ''))}</td>
        <td><span class="badge ${r.status}">${r.status}</span></td>
        <td>${esc(r.phone || '—')}</td>
        <td>${esc((r.seated_at || '').slice(0, 16).replace('T', ' '))}</td>
      </tr>`).join('') : '<tr><td colspan="7" style="text-align:center;color:var(--muted);padding:1.5rem">No guests match these filters.</td></tr>'}
    </tbody></table></div>`;
}

// ── Owner: Daily Report ────────────────────────────────────────────────────
const repFilter = { loc: '', start: daysAgoISO(21), end: daysAgoISO(0) };

async function renderReport() {
  $('view').innerHTML = `
    <div class="section-head"><h2>Daily Report <span style="font-weight:400;color:var(--muted);font-size:.9rem">— guests on the waitlist per day</span></h2></div>
    <div class="filters">
      <div class="field"><label>Location</label><select id="rLoc">${locOptions(repFilter.loc)}</select></div>
      <div class="field"><label>From</label><input id="rStart" type="date" value="${repFilter.start}"></div>
      <div class="field"><label>To</label><input id="rEnd" type="date" value="${repFilter.end}"></div>
    </div>
    <div id="repResults"><p style="color:var(--muted)">Loading…</p></div>`;
  const bind = () => { repFilter.loc = $('rLoc').value; repFilter.start = $('rStart').value; repFilter.end = $('rEnd').value; loadReport(); };
  ['rLoc', 'rStart', 'rEnd'].forEach(id => $(id).onchange = bind);
  loadReport();
}

async function loadReport() {
  const p = new URLSearchParams();
  if (repFilter.loc) p.set('location_id', repFilter.loc);
  if (repFilter.start) p.set('start', repFilter.start);
  if (repFilter.end) p.set('end', repFilter.end);
  let data;
  try { data = await api('/waitlist/report/daily?' + p.toString()); }
  catch (e) { $('repResults').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  const t = data.totals, maxG = Math.max(1, ...data.rows.map(r => r.guests));
  const avg = data.days ? Math.round(t.guests / data.days) : 0;
  $('repResults').innerHTML = `
    <div class="stats">
      <div class="stat"><div class="label">Total guests</div><div class="value">${t.guests}</div></div>
      <div class="stat"><div class="label">Total parties</div><div class="value">${t.parties}</div></div>
      <div class="stat"><div class="label">Avg guests / day</div><div class="value">${avg}</div></div>
      <div class="stat"><div class="label">Seated / Left</div><div class="value" style="font-size:1.4rem">${t.seated} / ${t.left}</div></div>
    </div>
    <div class="hist"><table><thead><tr><th>Day</th><th>Guests</th><th>Parties</th><th>Seated</th><th>Left</th><th style="width:38%">Guests</th></tr></thead><tbody>
      ${data.rows.length ? data.rows.map(r => `<tr>
        <td>${esc(r.day)}</td>
        <td><strong>${r.guests}</strong></td>
        <td>${r.parties}</td>
        <td>${r.seated}</td>
        <td>${r.left_count}</td>
        <td><div style="background:var(--gold-soft);border-radius:6px;height:14px"><div style="background:var(--gold);height:14px;border-radius:6px;width:${(r.guests / maxG * 100).toFixed(0)}%"></div></div></td>
      </tr>`).join('') : '<tr><td colspan="6" style="text-align:center;color:var(--muted);padding:1.5rem">No data in range.</td></tr>'}
    </tbody></table></div>`;
}

(function init() {
  try { if (sessionStorage.getItem('phnw_expired')) { sessionStorage.removeItem('phnw_expired'); showSessionBanner(); } } catch { /* private mode */ }
  const t = localStorage.getItem('phnw_token'), u = localStorage.getItem('phnw_user');
  if (t && u) { S.token = t; S.user = JSON.parse(u); boot().catch(() => { localStorage.clear(); location.reload(); }); }
})();
