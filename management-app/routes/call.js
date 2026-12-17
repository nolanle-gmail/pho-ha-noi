// In-app calling (voice / video) via LiveKit. The server only mints short-lived room
// tokens and relays ring/decline/end signals over the existing live stream + push;
// the media itself flows browser ↔ LiveKit Cloud, never through this app.
//
// Rooms are deterministic so both sides derive the same one:
//   1:1 DM call → dm-<minId>-<maxId>      group huddle → grp-<groupId>
// A caller can only mint a token for a room that includes THEM (dm) or a group they
// belong to, so no one can join a conversation they're not part of.
const express = require('express');
const db = require('../db/database');
const { verifyToken } = require('../lib/auth');
const livekit = require('../lib/livekit');
const { emitCall } = require('../lib/events');
const { pushToUsers } = require('../lib/push');
const nativepush = require('../lib/nativepush');

const router = express.Router();
const SERVICE_KEY = process.env.FLOORPLAN_SERVICE_KEY || 'dev-floorplan-key';

// Auth: a Management JWT, OR the Staff-app service key with ?as=<email> (same as chat).
router.use((req, res, next) => {
  const key = req.headers['x-service-key'] || req.query.key;
  if (key && key === SERVICE_KEY) {
    const email = String(req.query.as || req.headers['x-as-user'] || '').toLowerCase().trim();
    const u = email && db.prepare(`SELECT id, name, role, location_id FROM users WHERE lower(email)=? AND is_active=1`).get(email);
    if (!u) return res.status(401).json({ error: 'Unknown user.' });
    req.user = { id: u.id, name: u.name, role: u.role, location_id: u.location_id };
    return next();
  }
  return verifyToken(req, res, next);
});

const dmRoom = (a, b) => `dm-${Math.min(a, b)}-${Math.max(a, b)}`;
const grpRoom = (g) => `grp-${g}`;
const isGroupMember = (gid, uid) => !!db.prepare(`SELECT 1 FROM chat_group_members WHERE group_id=? AND user_id=?`).get(gid, uid);

// Is calling available in this deployment? (secrets present.)
router.get('/config', (req, res) => res.json({ enabled: livekit.enabled(), url: livekit.enabled() ? livekit.url() : null }));

// Mint a join token for a DM call or a group huddle, and (if ring) notify the others.
router.post('/token', async (req, res) => {
  if (!livekit.enabled()) return res.status(501).json({ error: 'In-app calling isn’t set up yet.' });
  const me = req.user;
  const kind = req.body && req.body.kind;
  const video = !!(req.body && req.body.video);
  const ring = !!(req.body && req.body.ring);
  let room, audience = [], label = '', group = null;
  if (kind === 'dm') {
    const to = parseInt(req.body.to, 10);
    const other = to && db.prepare(`SELECT id, name FROM users WHERE id=? AND is_active=1`).get(to);
    if (!other) return res.status(404).json({ error: 'That person is unavailable.' });
    if (other.id === me.id) return res.status(400).json({ error: 'You can’t call yourself.' });
    room = dmRoom(me.id, other.id); audience = [other.id]; label = me.name;
  } else if (kind === 'group') {
    group = parseInt(req.body.group, 10);
    const g = group && db.prepare(`SELECT id, name, is_active FROM chat_groups WHERE id=?`).get(group);
    if (!g || !g.is_active) return res.status(404).json({ error: 'Group not found.' });
    if (!isGroupMember(group, me.id)) return res.status(403).json({ error: 'Only members can huddle here.' });
    room = grpRoom(group); label = g.name;
    audience = db.prepare(`SELECT user_id FROM chat_group_members WHERE group_id=? AND user_id<>?`).all(group, me.id).map(r => Number(r.user_id));
  } else {
    return res.status(400).json({ error: 'Unknown call type.' });
  }
  let token;
  try { token = await livekit.mintToken({ identity: `u${me.id}`, name: me.name, room }); }
  catch { return res.status(500).json({ error: 'Could not start the call.' }); }
  // Call log (history + missed-call badges). ring=true starts a log; ring=false is the
  // callee answering, which marks the latest ringing log for this room answered.
  try {
    if (kind === 'dm') {
      if (ring) db.prepare(`INSERT INTO call_logs (room, kind, from_id, to_id, video, status) VALUES (?, 'dm', ?, ?, ?, 'ringing')`).run(room, me.id, audience[0], video ? 1 : 0);
      else db.prepare(`UPDATE call_logs SET status='answered', answered_at=datetime('now') WHERE id=(SELECT id FROM call_logs WHERE room=? AND status='ringing' ORDER BY id DESC LIMIT 1)`).run(room);
    } else if (kind === 'group' && ring) {
      db.prepare(`INSERT INTO call_logs (room, kind, from_id, group_id, video, status, answered_at) VALUES (?, 'group', ?, ?, ?, 'answered', datetime('now'))`).run(room, me.id, group, video ? 1 : 0);
    }
  } catch { /* logging is best-effort */ }
  if (ring && audience.length) {
    const payload = { type: 'call_ring', room, kind, from_id: me.id, from_name: me.name, video, label, group };
    try { emitCall({ user_ids: audience, payload }); } catch { /* live ring best-effort */ }
    const ringPayload = {
      title: `📞 ${me.name} is calling`,
      body: kind === 'group' ? `Huddle in ${label}` : (video ? 'Video call — tap to answer' : 'Tap to answer'),
      tag: 'call-' + room, url: '/?call=' + encodeURIComponent(room),
      type: 'call_ring', room, kind, from_id: me.id, from_name: me.name, video: video ? 1 : 0,
      label, group,
    };
    try { pushToUsers(audience, ringPayload); } catch { /* Web Push best-effort */ }
    // Native app (FCM) — reaches the Capacitor app's devices, which Web Push can't.
    // async + fire-and-forget: swallow any rejection so a ring never fails the request.
    try { Promise.resolve(nativepush.pushToUsers(audience, ringPayload)).catch(() => {}); } catch { /* native push best-effort */ }
  }
  res.json({ url: livekit.url(), token, room, identity: `u${me.id}`, name: me.name, video });
});

// Relay a call signal (decline / cancel / end) to the other party/members, so their
// ringing banner clears or they learn the caller hung up.
router.post('/signal', (req, res) => {
  const me = req.user;
  const room = String(req.body && req.body.room || '');
  const type = ['decline', 'cancel', 'end'].includes(req.body && req.body.type) ? req.body.type : null;
  if (!room || !type) return res.status(400).json({ error: 'Bad signal.' });
  let audience = [];
  const dm = room.match(/^dm-(\d+)-(\d+)$/);
  const grp = room.match(/^grp-(\d+)$/);
  if (dm) audience = [Number(dm[1]), Number(dm[2])].filter(id => id !== Number(me.id));
  else if (grp) audience = db.prepare(`SELECT user_id FROM chat_group_members WHERE group_id=? AND user_id<>?`).all(Number(grp[1]), me.id).map(r => Number(r.user_id));
  if (audience.length) { try { emitCall({ user_ids: audience, payload: { type: 'call_' + type, room, from_id: me.id, from_name: me.name } }); } catch { /* best-effort */ } }
  // Resolve the call log for history/missed: decline → declined, cancel (caller gave up
  // before anyone answered) → missed, end → ended.
  try {
    if (type === 'decline') db.prepare(`UPDATE call_logs SET status='declined' WHERE id=(SELECT id FROM call_logs WHERE room=? AND status='ringing' ORDER BY id DESC LIMIT 1)`).run(room);
    else if (type === 'cancel') db.prepare(`UPDATE call_logs SET status='missed' WHERE id=(SELECT id FROM call_logs WHERE room=? AND status='ringing' ORDER BY id DESC LIMIT 1)`).run(room);
    else if (type === 'end') db.prepare(`UPDATE call_logs SET status='ended', ended_at=datetime('now') WHERE id=(SELECT id FROM call_logs WHERE room=? AND status='answered' ORDER BY id DESC LIMIT 1)`).run(room);
  } catch { /* best-effort */ }
  res.json({ success: true });
});

// My recent calls — as caller, DM callee, or a member of a huddle's channel.
router.get('/history', (req, res) => {
  const me = req.user.id;
  const calls = db.prepare(`
    SELECT c.id, c.room, c.kind, c.from_id, c.to_id, c.group_id, c.video, c.status, c.started_at, c.answered_at, c.ended_at,
           f.name AS from_name, t.name AS to_name, g.name AS group_name
    FROM call_logs c
    LEFT JOIN users f ON f.id=c.from_id
    LEFT JOIN users t ON t.id=c.to_id
    LEFT JOIN chat_groups g ON g.id=c.group_id
    WHERE c.from_id=? OR c.to_id=? OR (c.kind='group' AND c.group_id IN (SELECT group_id FROM chat_group_members WHERE user_id=?))
    ORDER BY c.id DESC LIMIT 60`).all(me, me, me);
  res.json({ me, calls });
});
// Count of my unseen missed calls (drives the Calls badge).
router.get('/missed-count', (req, res) => {
  const c = db.prepare(`SELECT COUNT(*) c FROM call_logs WHERE to_id=? AND status='missed' AND seen=0`).get(req.user.id).c;
  res.json({ count: c });
});
// Clear my missed-call badge (called when I open the Calls view).
router.post('/seen', (req, res) => {
  db.prepare(`UPDATE call_logs SET seen=1 WHERE to_id=? AND status='missed' AND seen=0`).run(req.user.id);
  res.json({ success: true });
});

module.exports = router;
