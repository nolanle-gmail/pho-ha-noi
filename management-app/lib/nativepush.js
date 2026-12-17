// Native push (Firebase Cloud Messaging) — the companion to lib/push.js (Web Push).
// The Capacitor native app can't receive Web Push inside its WebView, so it registers
// an FCM token instead. FCM delivers to BOTH platforms: Android directly, and iOS via
// the APNs key uploaded into the Firebase project — so this one sender reaches every
// native device. The media/signalling is unchanged; this only wakes the phone and
// rings it when the app is backgrounded or the screen is locked.
//
// No firebase-admin dependency — we sign the service-account JWT with jsonwebtoken and
// call the FCM HTTP v1 REST API with Node's built-in fetch (same approach as gsheets.js).
//
// Configure with the Firebase service-account JSON key (from the phn-staff project →
// Project settings → Service accounts → Generate new private key), preferably base64
// to avoid private-key newline issues in a Fly secret:
//   FCM_SERVICE_ACCOUNT_B64 = base64 of the whole service-account JSON   (preferred)
//   FCM_SERVICE_ACCOUNT     = the raw service-account JSON               (alternative)
// Everything here is best-effort: missing config, a bad key, or a dead token never
// breaks the request (a call ring, a message) that triggered the push.
const db = require('../db/database');
const jwt = require('jsonwebtoken');

const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

function saConfig() {
  let raw = process.env.FCM_SERVICE_ACCOUNT || '';
  if (!raw && process.env.FCM_SERVICE_ACCOUNT_B64) {
    try { raw = Buffer.from(process.env.FCM_SERVICE_ACCOUNT_B64, 'base64').toString('utf8'); } catch { /* bad base64 */ }
  }
  if (!raw) return null;
  let j; try { j = JSON.parse(raw); } catch { return null; }
  if (!j.client_email || !j.private_key || !j.project_id) return null;
  return { client_email: j.client_email, private_key: j.private_key, project_id: j.project_id };
}

const enabled = () => !!saConfig();

let _tok = null; // { token, exp(ms) }
async function getAccessToken(sa) {
  if (_tok && _tok.exp > Date.now() + 60000) return _tok.token;
  const assertion = jwt.sign({ scope: SCOPE }, sa.private_key,
    { algorithm: 'RS256', issuer: sa.client_email, audience: TOKEN_URL, expiresIn: 3600 });
  const r = await fetch(TOKEN_URL, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.access_token) throw new Error('FCM sign-in failed: ' + (d.error_description || d.error || ('HTTP ' + r.status)));
  _tok = { token: d.access_token, exp: Date.now() + (d.expires_in || 3600) * 1000 };
  return _tok.token;
}

// Upsert a device's FCM token for a user, keyed by the (unique) token. The same token
// re-registering under another user (shared device) moves it to the current user.
function saveToken(userId, token, platform, ua) {
  if (!userId || !token) return false;
  db.prepare(`
    INSERT INTO native_push_tokens (user_id, token, platform, ua)
    VALUES (?,?,?,?)
    ON CONFLICT(token) DO UPDATE SET
      user_id=excluded.user_id, platform=excluded.platform, ua=excluded.ua, updated_at=datetime('now')
  `).run(Number(userId), String(token), (platform || '').slice(0, 20), (ua || '').slice(0, 200));
  return true;
}

function removeToken(token) {
  if (token) db.prepare(`DELETE FROM native_push_tokens WHERE token=?`).run(String(token));
}

// FCM data values must all be strings. `payload` is the same small object Web Push uses:
// { title, body, tag, url, ...extra }. We put the human text under `notification` (so the
// OS shows it when the app is backgrounded) AND copy everything into `data` (so the app,
// if foregrounded, can act on it — e.g. jump straight into the call room).
function buildMessage(token, payload) {
  const p = payload || {};
  const data = {};
  Object.keys(p).forEach((k) => { if (p[k] != null) data[k] = String(p[k]); });
  const msg = {
    token,
    data,
    android: { priority: 'high', notification: { channelId: 'calls', sound: 'default' } },
    apns: { headers: { 'apns-priority': '10' }, payload: { aps: { sound: 'default' } } },
  };
  if (p.title || p.body) {
    msg.notification = { title: p.title || 'Phở Hà Nội', body: p.body || '' };
    if (p.tag) msg.android.collapseKey = String(p.tag);
  }
  return msg;
}

// Send to every native device of the given users. Fire-and-forget; prunes tokens FCM
// reports as permanently gone (UNREGISTERED / NOT_FOUND).
async function pushToUsers(userIds, payload) {
  const sa = saConfig();
  if (!sa) return;
  const ids = [...new Set((userIds || []).map(Number).filter(Boolean))];
  if (!ids.length) return;
  const rows = db.prepare(
    `SELECT id, token FROM native_push_tokens WHERE user_id IN (${ids.map(() => '?').join(',')})`
  ).all(...ids);
  if (!rows.length) return;
  let token;
  try { token = await getAccessToken(sa); } catch (e) { console.error('nativepush:', e.message); return; }
  const url = `https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`;
  await Promise.all(rows.map(async (row) => {
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: buildMessage(row.token, payload) }),
      });
      if (r.status === 404 || r.status === 410) { try { db.prepare(`DELETE FROM native_push_tokens WHERE id=?`).run(row.id); } catch { /* ignore */ } return; }
      if (!r.ok) {
        const d = await r.json().catch(() => ({}));
        const status = d && d.error && (d.error.status || '');
        if (status === 'UNREGISTERED' || status === 'NOT_FOUND' || status === 'INVALID_ARGUMENT') {
          try { db.prepare(`DELETE FROM native_push_tokens WHERE id=?`).run(row.id); } catch { /* ignore */ }
        } // other errors (quota, transient) — leave the token
      }
    } catch { /* network blip — leave the token for next time */ }
  }));
}

module.exports = { enabled, saveToken, removeToken, pushToUsers };
