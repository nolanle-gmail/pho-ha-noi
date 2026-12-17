// Team messaging — direct messages, custom groups, and broadcasts (all / a
// location). Everyone can send to specific people; only owner/admin/manager can
// broadcast. The Staff app reaches this over the service key, acting on behalf
// of a staff member resolved by email (?as=), so both apps share one inbox.
const express = require('express');
const jwt = require('jsonwebtoken');
const db = require('../db/database');
const { verifyToken, SECRET, seesAllLocations, userSeesAll, accessibleLocationIds, roleHasCap } = require('../lib/auth');
const { emitMessages, onMessages, onAlert, onAlertAck, onChat, onTaskComment, emitReaction, onReaction, onPresence, onCall } = require('../lib/events');
const presence = require('../lib/presence');
const { pushToUsers } = require('../lib/push');
const { attachReactions, toggleReaction, markReactionUnseen, clearReactionUnseen, unseenReactionCount } = require('../lib/reactions');

const router = express.Router();
const SERVICE_KEY = process.env.FLOORPLAN_SERVICE_KEY || 'dev-floorplan-key';

// Message attachments — images, videos, and general files (docs/PDF/etc.) — stored as bytes.
const { MAX_ATTACH, MAX_ANY, classify, REJECT_MSG, serveBytes, signMediaTicket, verifyMediaTicket } = require('../lib/attachments');

// Resolve the acting user from a service key (+ ?as=email) or a query JWT.
// EventSource can't send headers, so the live stream authenticates this way.
function streamUser(req) {
  const key = req.headers['x-service-key'] || req.query.key;
  if (key && key === SERVICE_KEY) {
    const email = String(req.query.as || '').toLowerCase().trim();
    const u = email && db.prepare(`SELECT id, role, location_id FROM users WHERE lower(email)=? AND is_active=1`).get(email);
    return u ? { id: u.id, role: u.role, location_id: u.location_id } : null;
  }
  try { return jwt.verify(req.query.token || '', SECRET); } catch { return null; }
}
// Does a floor alert target this connected user? (them specifically, their role
// at their store, or everyone at their store.)
function alertHitsUser(a, user) {
  if (a.target_type === 'user') return Number(a.target_user_id) === Number(user.id);
  const sameLoc = user.location_id != null && String(a.location_id) === String(user.location_id);
  if (a.target_type === 'role') return sameLoc && a.target_role === user.role;
  return sameLoc; // 'all'
}

// Live push: fires whenever a message is delivered to me (badge + inbox refresh).
// Defined before the auth middleware since it authenticates via query/service key.
router.get('/stream', (req, res) => {
  const user = streamUser(req);
  if (!user) return res.status(401).end();
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  if (res.flushHeaders) res.flushHeaders();
  res.write(': connected\n\n');
  // Mark this user online for as long as the stream is open (both apps land here).
  presence.connect(user.id);
  // Presence flips are broadcast to every open stream; the client filters to the
  // names it's showing and repaints their online dot.
  const unsubPres = onPresence((changes) => {
    try { res.write(`data: ${JSON.stringify({ type: 'presence', changes })}\n\n`); } catch { /* closed */ }
  });
  // In-app call signals (ring / decline / end) addressed to me.
  const unsubCall = onCall((c) => {
    if ((c.user_ids || []).map(Number).includes(Number(user.id))) { try { res.write(`data: ${JSON.stringify(c.payload)}\n\n`); } catch { /* closed */ } }
  });
  const unsub = onMessages((p) => {
    if (p.user_ids.includes(Number(user.id))) { try { res.write('data: {"type":"message"}\n\n'); } catch { /* closed */ } }
  });
  // Floor alerts targeting me pop up live; acks flow back to me when I'm the sender.
  const unsubAlert = onAlert((a) => {
    if (alertHitsUser(a, user)) { try { res.write(`data: ${JSON.stringify({ type: 'alert', alert: a })}\n\n`); } catch { /* closed */ } }
  });
  const unsubAck = onAlertAck((k) => {
    if (Number(k.sender_id) === Number(user.id)) { try { res.write(`data: ${JSON.stringify({ type: 'alert_ack', alert_id: k.alert_id, user_id: k.user_id, user_name: k.user_name, completed: !!k.completed })}\n\n`); } catch { /* closed */ } }
  });
  // A new chat-group message reaches the group's members (live list/thread refresh).
  const unsubChat = onChat((c) => {
    if ((c.member_ids || []).map(Number).includes(Number(user.id))) {
      try { res.write(`data: ${JSON.stringify({ type: 'chat', group_id: c.group_id })}\n\n`); } catch { /* closed */ }
    }
  });
  // A manager's comment/feedback on one of my day tasks → live "Comments & feedback".
  const unsubTaskComment = onTaskComment((t) => {
    if (Number(t.assignee_id) === Number(user.id)) {
      try { res.write(`data: ${JSON.stringify({ type: 'task_comment', task_id: t.task_id })}\n\n`); } catch { /* closed */ }
    }
  });
  // Someone reacted to a message/chat I'm part of → live toast + the bubble updates.
  const unsubRxn = onReaction((p) => {
    if ((p.user_ids || []).map(Number).includes(Number(user.id))) {
      try { res.write(`data: ${JSON.stringify({ type: 'reaction', kind: p.kind, target_id: p.target_id, thread_id: p.thread_id, group_id: p.group_id, emoji: p.emoji, by_name: p.by_name })}\n\n`); } catch { /* closed */ }
    }
  });
  const hb = setInterval(() => { try { res.write(': hb\n\n'); } catch { /* closed */ } }, 25000);
  req.on('close', () => { clearInterval(hb); presence.disconnect(user.id); unsubPres(); unsubCall(); unsub(); unsubAlert(); unsubAck(); unsubChat(); unsubTaskComment(); unsubRxn(); });
});

// Inline-media streaming via a short-lived ticket (so an <img>/<video> src works
// without an Authorization header, and the browser can range-stream the file).
// Registered BEFORE the auth middleware — the ticket itself authorizes exactly
// one attachment. No ticket → fall through to the normal authenticated path.
router.get('/:id/attachment/:aid', (req, res, next) => {
  if (!req.query.tk) return next();
  if (!verifyMediaTicket(req.query.tk, 'msg', req.params.aid)) return res.status(403).json({ error: 'Invalid or expired media link.' });
  const a = db.prepare(`SELECT id, kind, mime, bytes, filename FROM message_attachments WHERE id=? AND message_id=?`).get(req.params.aid, req.params.id);
  if (!a) return res.status(404).json({ error: 'No such attachment.' });
  return serveBytes(req, res, a);
});

// Auth: a normal Management JWT, OR the Staff-app service key with ?as=<email>
// (or X-As-User) naming the acting staff member from the shared directory.
router.use((req, res, next) => {
  const key = req.headers['x-service-key'] || req.query.key;
  if (key && key === SERVICE_KEY) {
    const email = String(req.query.as || req.headers['x-as-user'] || '').toLowerCase().trim();
    const u = email && db.prepare(`SELECT id, name, role, location_id FROM users WHERE lower(email)=? AND is_active=1`).get(email);
    if (!u) return res.status(401).json({ error: 'Unknown messaging user.' });
    req.user = { id: u.id, name: u.name, role: u.role, location_id: u.location_id };
    return next();
  }
  return verifyToken(req, res, next);
});

const canBroadcast = (role) => ['owner', 'advanced_admin', 'ceo', 'president', 'admin', 'hr', 'manager'].includes(role);

// ── Presence ──────────────────────────────────────────────────────────────────
// Who is online right now (ids only — the client maps them to the names it already
// shows and paints a dot). Any signed-in app user; "online" = a live app stream.
router.get('/presence', (req, res) => {
  res.json({ online: presence.onlineIds() });
});

// Manager "Who's on now" roster — this person's staff with online status, grouped
// by location. Managers/leads see the stores they can access; all-location
// leadership sees everyone. Authorized (manage cap) only.
router.get('/presence/roster', (req, res) => {
  if (!roleHasCap(req.user.role, 'manage')) return res.status(403).json({ error: 'Not authorized to view the presence roster.' });
  const all = userSeesAll(req);
  let rows;
  if (all) {
    rows = db.prepare(`SELECT u.id, u.name, u.role, u.location_id, l.name AS location
      FROM users u LEFT JOIN locations l ON l.id=u.location_id
      WHERE u.is_active=1 ORDER BY l.name, u.name`).all();
  } else {
    const locs = accessibleLocationIds(req) || [];
    if (!locs.length) return res.json({ online_count: 0, total: 0, staff: [] });
    const ph = locs.map(() => '?').join(',');
    // Staff whose HOME is one of my stores, or who ALSO work at one of them.
    rows = db.prepare(`SELECT u.id, u.name, u.role, u.location_id, l.name AS location
      FROM users u LEFT JOIN locations l ON l.id=u.location_id
      WHERE u.is_active=1 AND u.id<>? AND (
        u.location_id IN (${ph})
        OR EXISTS (SELECT 1 FROM staff_locations sl WHERE sl.user_id=u.id AND sl.location_id IN (${ph}))
      ) ORDER BY l.name, u.name`).all(req.user.id, ...locs, ...locs);
  }
  const staff = rows.map(r => ({ ...r, online: presence.isOnline(r.id) }));
  res.json({ online_count: staff.filter(s => s.online).length, total: staff.length, staff });
});

// Who's physically ON SHIFT right now — staff with an open time entry (clocked in, not
// yet clocked out). This is the reliable "working" signal (clock-in), distinct from the
// online dot above (app open, which a locked phone drops in seconds). Scoped to the
// stores the manager can see and grouped by the store they're clocked in AT. Each row
// carries clock_in (ISO, for an elapsed label), whether they're currently on break, and
// their live online flag; the client adds call buttons.
router.get('/presence/on-shift', (req, res) => {
  if (!roleHasCap(req.user.role, 'manage')) return res.status(403).json({ error: 'Not authorized to view the on-shift roster.' });
  const sel = `SELECT te.user_id AS id, u.name, u.role, te.location_id, l.name AS location, te.clock_in,
      EXISTS (SELECT 1 FROM time_entry_breaks b WHERE b.time_entry_id=te.id AND b.break_in_at IS NULL) AS on_break
    FROM time_entries te
    JOIN users u ON u.id=te.user_id
    LEFT JOIN locations l ON l.id=te.location_id
    WHERE te.clock_out IS NULL AND u.is_active=1`;
  let rows;
  if (userSeesAll(req)) {
    rows = db.prepare(`${sel} ORDER BY l.name, u.name`).all();
  } else {
    const locs = accessibleLocationIds(req) || [];
    if (!locs.length) return res.json({ on_shift_count: 0, on_break_count: 0, staff: [] });
    const ph = locs.map(() => '?').join(',');
    rows = db.prepare(`${sel} AND te.location_id IN (${ph}) ORDER BY l.name, u.name`).all(...locs);
  }
  const staff = rows.map(r => ({
    id: r.id, name: r.name, role: r.role, location: r.location,
    clock_in: r.clock_in, on_break: !!r.on_break, online: presence.isOnline(r.id),
  }));
  res.json({ on_shift_count: staff.length, on_break_count: staff.filter(s => s.on_break).length, staff });
});

// People I can message (everyone active except me), with location for grouping.
router.get('/recipients', (req, res) => {
  res.json(db.prepare(`
    SELECT u.id, u.name, u.role, u.location_id, l.name AS location
    FROM users u LEFT JOIN locations l ON u.location_id=l.id
    WHERE u.is_active=1 AND u.id<>? ORDER BY u.name
  `).all(req.user.id));
});

// Unread count (drives the badge) — archived conversations don't count.
router.get('/unread-count', (req, res) => {
  const msgs = db.prepare(`SELECT COUNT(*) c FROM message_recipients WHERE user_id=? AND is_read=0 AND archived=0`).get(req.user.id).c;
  res.json({ count: msgs + unseenReactionCount('message', req.user.id) });   // + conversations with an unseen reaction
});

// Inbox — one row per conversation (collapsed), showing the latest message I
// received in it. Active by default; ?archived=1 lists conversations I've filed
// away (all my copies archived). A thread's unread count + total size ride along.
router.get('/inbox', (req, res) => {
  const arch = req.query.archived === '1' ? 1 : 0;
  res.json(db.prepare(`
    WITH mine AS (
      SELECT m.id AS msg_id, COALESCE(m.thread_id, m.id) AS tid, mr.is_read, mr.archived
      FROM message_recipients mr JOIN messages m ON mr.message_id=m.id
      WHERE mr.user_id=?
    ),
    agg AS (
      SELECT tid,
             SUM(CASE WHEN is_read=0 AND archived=0 THEN 1 ELSE 0 END) AS unread,
             SUM(CASE WHEN archived=0 THEN 1 ELSE 0 END) AS active_rows,
             MAX(msg_id) AS last_recv_id
      FROM mine GROUP BY tid
    )
    SELECT a.tid AS thread_id, a.unread,
           CASE WHEN a.unread > 0 THEN 0 ELSE 1 END AS is_read,
           CASE WHEN a.active_rows = 0 THEN 1 ELSE 0 END AS archived,
           m.subject, m.body, m.audience, m.created_at,
           (SELECT COUNT(*) FROM messages t WHERE COALESCE(t.thread_id, t.id)=a.tid) AS thread_count,
           u.name AS sender_name, u.role AS sender_role
    FROM agg a
    JOIN messages m ON m.id=a.last_recv_id
    JOIN users u ON m.sender_id=u.id
    WHERE CASE WHEN ?=1 THEN a.active_rows=0 ELSE a.active_rows>0 END
    ORDER BY m.created_at DESC LIMIT 200
  `).all(req.user.id, arch));
});

// A full conversation thread I'm part of (messages I sent or received), oldest
// first. Opening it marks my unread messages in the thread as read.
router.get('/thread/:id', (req, res) => {
  const tid = parseInt(req.params.id, 10);
  if (!tid) return res.status(400).json({ error: 'Bad thread id.' });
  const msgs = db.prepare(`
    SELECT m.id, m.subject, m.body, m.audience, m.created_at, m.sender_id, m.reply_to,
           u.name AS sender_name, u.role AS sender_role,
           (SELECT u2.name FROM messages pm JOIN users u2 ON u2.id=pm.sender_id WHERE pm.id=m.reply_to) AS reply_sender,
           (SELECT substr(pm.body,1,140) FROM messages pm WHERE pm.id=m.reply_to) AS reply_body,
           (SELECT COUNT(*) FROM message_attachments pa WHERE pa.message_id=m.reply_to) AS reply_att,
           (SELECT COUNT(*) FROM message_attachments a WHERE a.message_id=m.id) AS attachment_count,
           (SELECT COUNT(*) FROM message_recipients r WHERE r.message_id=m.id) AS recipient_count,
           (SELECT COUNT(*) FROM message_recipients r WHERE r.message_id=m.id AND r.is_read=1) AS read_count
    FROM messages m JOIN users u ON m.sender_id=u.id
    WHERE COALESCE(m.thread_id, m.id)=?
      AND (m.sender_id=? OR m.id IN (SELECT message_id FROM message_recipients WHERE user_id=?))
    ORDER BY m.id ASC
  `).all(tid, req.user.id, req.user.id);
  if (!msgs.length) return res.status(404).json({ error: 'No such conversation.' });
  db.prepare(`UPDATE message_recipients SET is_read=1, read_at=datetime('now')
              WHERE user_id=? AND is_read=0 AND message_id IN (SELECT id FROM messages WHERE COALESCE(thread_id, id)=?)`)
    .run(req.user.id, tid);
  clearReactionUnseen('message', tid, req.user.id);   // opening the thread clears its reaction badge
  attachReactions('message', msgs, req.user.id);
  // If this conversation is strictly 1:1 (just me + one other person), surface that
  // person so the client can offer a 📞 call from the thread header.
  let dm_with = null;
  const parts = db.prepare(`SELECT DISTINCT uid FROM (
      SELECT sender_id AS uid FROM messages WHERE COALESCE(thread_id, id)=?
      UNION SELECT user_id AS uid FROM message_recipients WHERE message_id IN (SELECT id FROM messages WHERE COALESCE(thread_id, id)=?)
    ) WHERE uid IS NOT NULL`).all(tid, tid).map(r => Number(r.uid));
  if (parts.length === 2 && parts.includes(Number(req.user.id))) {
    const otherId = parts.find(id => id !== Number(req.user.id));
    const o = otherId && db.prepare(`SELECT id, name, is_active FROM users WHERE id=?`).get(otherId);
    if (o && o.is_active) dm_with = { id: o.id, name: o.name };
  }
  res.json({ thread_id: tid, subject: msgs[0].subject, messages: msgs, me: req.user.id, dm_with });
});

// Toggle an emoji reaction on a direct message (tapback). Only a participant (the
// sender or a recipient) may react. Returns the message's updated reaction summary.
router.post('/:id/react', (req, res) => {
  const id = parseInt(req.params.id, 10);
  const emoji = String(req.body.emoji || '');
  const m = id && db.prepare(`SELECT id, sender_id FROM messages WHERE id=?`).get(id);
  if (!m) return res.status(404).json({ error: 'Message not found.' });
  const part = Number(m.sender_id) === Number(req.user.id) ||
    db.prepare(`SELECT 1 FROM message_recipients WHERE message_id=? AND user_id=?`).get(id, req.user.id);
  if (!part) return res.status(403).json({ error: 'Not your conversation.' });
  let reacted; try { reacted = toggleReaction('message', id, req.user.id, emoji); } catch (e) { return res.status(400).json({ error: e.message }); }
  if (reacted) {   // notify the conversation (sender + everyone in it), not the reactor
    const recips = db.prepare(`SELECT user_id FROM message_recipients WHERE message_id=?`).all(id).map(r => Number(r.user_id));
    const audience = [...new Set([Number(m.sender_id), ...recips])].filter(uid => uid !== Number(req.user.id));
    const meta = db.prepare(`SELECT COALESCE(thread_id,id) AS tid FROM messages WHERE id=?`).get(id);
    markReactionUnseen('message', meta.tid, audience);   // bump each person's Messages badge
    try { emitReaction({ user_ids: audience, kind: 'message', target_id: id, thread_id: meta.tid, emoji, by_name: req.user.name }); } catch { /* best-effort */ }
    // OS push to EVERYONE in the conversation, formatted like a message, deep-linking to it.
    try { pushToUsers(audience, { title: `${emoji} ${req.user.name} reacted`, body: 'reacted to a message — tap to open', tag: 'rxn-message-' + meta.tid, url: '/?n=msg&t=' + meta.tid }); } catch { /* best-effort */ }
  }
  const rows = [{ id }]; attachReactions('message', rows, req.user.id);
  res.json({ success: true, reacted, reactions: rows[0].reactions });
});

// Mark a conversation unread again (its latest message I received).
router.post('/thread/:id/unread', (req, res) => {
  const tid = parseInt(req.params.id, 10);
  const row = db.prepare(`SELECT mr.id FROM message_recipients mr JOIN messages m ON mr.message_id=m.id
    WHERE mr.user_id=? AND COALESCE(m.thread_id, m.id)=? ORDER BY m.id DESC LIMIT 1`).get(req.user.id, tid);
  if (!row) return res.status(404).json({ error: 'Not your conversation.' });
  db.prepare(`UPDATE message_recipients SET is_read=0, read_at=NULL WHERE id=?`).run(row.id);
  res.json({ success: true });
});

// Archive / unarchive a whole conversation for me (a new reply un-buries it).
function setArchived(req, res, val) {
  const tid = parseInt(req.params.id, 10);
  const r = db.prepare(`UPDATE message_recipients SET archived=?
    WHERE user_id=? AND message_id IN (SELECT id FROM messages WHERE COALESCE(thread_id, id)=?)`).run(val, req.user.id, tid);
  if (!r.changes) return res.status(404).json({ error: 'Not your conversation.' });
  res.json({ success: true });
}
router.post('/thread/:id/archive', (req, res) => setArchived(req, res, 1));
router.post('/thread/:id/unarchive', (req, res) => setArchived(req, res, 0));

// Sent — messages I sent, with read progress.
router.get('/sent', (req, res) => {
  res.json(db.prepare(`
    SELECT m.id, m.subject, m.body, m.audience, m.location_id, m.created_at,
           (SELECT COUNT(*) FROM message_recipients r WHERE r.message_id=m.id) AS recipients,
           (SELECT COUNT(*) FROM message_recipients r WHERE r.message_id=m.id AND r.is_read=1) AS read_count,
           l.name AS location_name
    FROM messages m LEFT JOIN locations l ON m.location_id=l.id
    WHERE m.sender_id=? ORDER BY m.created_at DESC LIMIT 200
  `).all(req.user.id));
});

// Mark a message read for me.
router.post('/:id/read', (req, res) => {
  db.prepare(`UPDATE message_recipients SET is_read=1, read_at=datetime('now') WHERE message_id=? AND user_id=? AND is_read=0`).run(req.params.id, req.user.id);
  res.json({ success: true });
});

// Read receipts for a message I sent — who has read it and when (sender only).
router.get('/:id/receipts', (req, res) => {
  const m = db.prepare(`SELECT sender_id FROM messages WHERE id=?`).get(req.params.id);
  if (!m) return res.status(404).json({ error: 'No such message.' });
  if (m.sender_id !== req.user.id) return res.status(403).json({ error: 'Only the sender can see read receipts.' });
  const receipts = db.prepare(`SELECT u.name, u.role, mr.is_read, mr.read_at
    FROM message_recipients mr JOIN users u ON u.id=mr.user_id WHERE mr.message_id=?
    ORDER BY mr.is_read DESC, mr.read_at, u.name`).all(req.params.id);
  res.json({ receipts, read_count: receipts.filter(r => r.is_read).length, total: receipts.length });
});

// Deliver a message to a set of recipients. Returns the message id.
// `audience` is what's stored for display ('direct' covers person + group).
// threadId/parentId link replies; a root message threads to its own id.
function deliver(senderId, audience, locId, subject, body, recipientIds, threadId = null, parentId = null, replyTo = null) {
  const recips = [...new Set(recipientIds)].filter(Boolean);
  if (!recips.length) return null;
  const mid = db.prepare(`INSERT INTO messages (sender_id, audience, location_id, subject, body, thread_id, parent_id, reply_to) VALUES (?,?,?,?,?,?,?,?)`)
    .run(senderId, audience, locId, (subject || '').toString().slice(0, 140) || null, String(body).slice(0, 4000), threadId, parentId, replyTo || null).lastInsertRowid;
  if (!threadId) db.prepare(`UPDATE messages SET thread_id=? WHERE id=?`).run(mid, mid);
  const ins = db.prepare(`INSERT INTO message_recipients (message_id, user_id) VALUES (?,?)`);
  recips.forEach(uid => ins.run(mid, uid));
  try { emitMessages(recips); } catch { /* live push is best-effort */ }
  try {
    const from = db.prepare(`SELECT name FROM users WHERE id=?`).get(senderId);
    const senderName = (from && from.name) || 'Someone';
    const preview = String(body).replace(/\s+/g, ' ').trim().slice(0, 140);
    pushToUsers(recips, {
      title: `New message from ${senderName}`,
      body: preview || 'Tap to read.',
      tag: 'msg-' + mid,
      url: '/?n=messages',
    });
  } catch { /* OS push is best-effort */ }
  return mid;
}

// Fire a system notification to one user (e.g. a task assignment). Best-effort.
function notify(senderId, userId, subject, body) {
  try {
    if (!userId || !senderId || String(userId) === String(senderId)) return;
    if (!db.prepare(`SELECT 1 FROM users WHERE id=? AND is_active=1`).get(userId)) return;
    deliver(senderId, 'direct', null, subject, body, [userId]);
  } catch (e) { console.error('notify failed:', e.message); }
}

// Send a message.
router.post('/', (req, res) => {
  const { audience, recipient_id, recipient_ids, location_id, subject, body } = req.body || {};
  if (!body || !String(body).trim()) return res.status(400).json({ error: 'Message body is required.' });

  // An explicit id list is a custom group send (stored as 'direct').
  const ids = Array.isArray(recipient_ids) ? recipient_ids.map(n => parseInt(n, 10)).filter(Boolean) : [];
  let aud = ids.length ? 'group' : (['direct', 'all', 'location'].includes(audience) ? audience : 'direct');
  if ((aud === 'all' || aud === 'location') && !canBroadcast(req.user.role)) {
    return res.status(403).json({ error: 'Only managers and above can broadcast messages.' });
  }

  let recipients = [], locId = null;
  if (aud === 'group') {
    recipients = db.prepare(`SELECT id FROM users WHERE is_active=1 AND id<>? AND id IN (${ids.map(() => '?').join(',')})`)
      .all(req.user.id, ...ids).map(r => r.id);
    if (!recipients.length) return res.status(400).json({ error: 'Pick at least one valid recipient.' });
  } else if (aud === 'direct') {
    const u = db.prepare(`SELECT id FROM users WHERE id=? AND is_active=1`).get(parseInt(recipient_id));
    if (!u) return res.status(400).json({ error: 'Pick a valid recipient.' });
    recipients = [u.id];
  } else if (aud === 'all') {
    recipients = db.prepare(`SELECT id FROM users WHERE is_active=1 AND id<>?`).all(req.user.id).map(r => r.id);
  } else {
    locId = parseInt(location_id);
    if (!locId) return res.status(400).json({ error: 'Pick a location.' });
    recipients = db.prepare(`SELECT id FROM users WHERE is_active=1 AND location_id=? AND id<>?`).all(locId, req.user.id).map(r => r.id);
  }
  if (!recipients.length) return res.status(400).json({ error: 'No recipients for this message.' });

  // 'group' is a display alias for a multi-person direct message.
  const mid = deliver(req.user.id, aud === 'group' ? 'direct' : aud, locId,
    subject, body, recipients);
  res.json({ success: true, id: mid, recipients: recipients.length });
});

// Reply within a thread. Goes to the parent's participants (for a broadcast,
// just its sender — you answer the announcer, not the whole company).
router.post('/:id/reply', (req, res) => {
  const body = req.body && req.body.body;
  if (!body || !String(body).trim()) return res.status(400).json({ error: 'Write a reply first.' });
  const parent = db.prepare(`SELECT id, sender_id, audience, subject, thread_id FROM messages WHERE id=?`).get(parseInt(req.params.id, 10));
  if (!parent) return res.status(404).json({ error: 'Message not found.' });
  const amIn = parent.sender_id === req.user.id
    || db.prepare(`SELECT 1 FROM message_recipients WHERE message_id=? AND user_id=?`).get(parent.id, req.user.id);
  if (!amIn) return res.status(403).json({ error: 'Not part of this conversation.' });

  let recipients;
  if (parent.audience === 'all' || parent.audience === 'location') {
    recipients = [parent.sender_id];
  } else {
    recipients = db.prepare(`SELECT user_id FROM message_recipients WHERE message_id=?`).all(parent.id).map(r => r.user_id);
    recipients.push(parent.sender_id);
  }
  recipients = db.prepare(`SELECT id FROM users WHERE is_active=1 AND id<>? AND id IN (${recipients.map(() => '?').join(',') || 'NULL'})`)
    .all(req.user.id, ...recipients).map(r => r.id);
  if (!recipients.length) return res.status(400).json({ error: 'No one to reply to.' });

  const subject = parent.subject ? (/^re:/i.test(parent.subject) ? parent.subject : `Re: ${parent.subject}`) : null;
  // Optional quote-reply: the body may name a specific message in this thread to quote, so the
  // recipients see exactly which message is being answered (no scrolling back).
  const tid = parent.thread_id || parent.id;
  let replyTo = parseInt(req.body && req.body.reply_to, 10) || null;
  if (replyTo && !db.prepare(`SELECT 1 FROM messages WHERE id=? AND COALESCE(thread_id,id)=?`).get(replyTo, tid)) replyTo = null;
  const mid = deliver(req.user.id, 'direct', null, subject, body, recipients, tid, parent.id, replyTo);
  res.json({ success: true, id: mid, recipients: recipients.length });
});

// ── Message attachments (pictures & videos) ──────────────────────────────────
// May this user see this message (its sender or a recipient)? Returns the message
// row, false if not a participant, or null if it doesn't exist.
function canSeeMessage(userId, msgId) {
  const m = db.prepare(`SELECT id, sender_id FROM messages WHERE id=?`).get(msgId);
  if (!m) return null;
  if (String(m.sender_id) === String(userId)) return m;
  return db.prepare(`SELECT 1 FROM message_recipients WHERE message_id=? AND user_id=?`).get(msgId, userId) ? m : false;
}

// Attach an image, video or file to a message you sent (raw bytes; Content-Type = the
// file's type, ?filename=…). Up to MAX_ATTACH per message; each kind has its own size cap.
router.post('/:id/attachment', express.raw({ type: () => true, limit: MAX_ANY }), (req, res) => {
  const m = db.prepare(`SELECT id, sender_id FROM messages WHERE id=?`).get(req.params.id);
  if (!m) return res.status(404).json({ error: 'Message not found.' });
  if (String(m.sender_id) !== String(req.user.id)) return res.status(403).json({ error: 'You can only attach to your own message.' });
  const mime = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const filename = String(req.query.filename || '').slice(0, 200) || null;
  const cls = classify(mime, filename);
  if (!cls) return res.status(415).json({ error: REJECT_MSG });
  const bytes = req.body;
  if (!Buffer.isBuffer(bytes) || !bytes.length) return res.status(400).json({ error: 'No file received.' });
  if (bytes.length > cls.cap) return res.status(413).json({ error: `That ${cls.kind} is too large (max ${Math.round(cls.cap / 1048576)} MB).` });
  const count = db.prepare(`SELECT COUNT(*) n FROM message_attachments WHERE message_id=?`).get(m.id).n;
  if (count >= MAX_ATTACH) return res.status(409).json({ error: `Up to ${MAX_ATTACH} attachments per message.` });
  const info = db.prepare(`INSERT INTO message_attachments (message_id, kind, mime, bytes, byte_size, filename) VALUES (?,?,?,?,?,?)`)
    .run(m.id, cls.kind, mime, bytes, bytes.length, filename);
  res.json({ success: true, id: Number(info.lastInsertRowid), kind: cls.kind, count: count + 1, byte_size: bytes.length });
});

// List a message's attachments (metadata only). Any participant.
router.get('/:id/attachments', (req, res) => {
  const m = canSeeMessage(req.user.id, req.params.id);
  if (m === null) return res.status(404).json({ error: 'Message not found.' });
  if (!m) return res.status(403).json({ error: 'Not part of this conversation.' });
  const attachments = db.prepare(`SELECT id, kind, mime, byte_size, filename FROM message_attachments WHERE message_id=? ORDER BY id`).all(m.id);
  res.json({ id: m.id, count: attachments.length, attachments });
});

// Stream one attachment's bytes. Any participant. (Immutable cache + ETag/304 +
// range support live in serveBytes.)
router.get('/:id/attachment/:aid', (req, res) => {
  const m = canSeeMessage(req.user.id, req.params.id);
  if (m === null) return res.status(404).json({ error: 'Message not found.' });
  if (!m) return res.status(403).json({ error: 'Not part of this conversation.' });
  const a = db.prepare(`SELECT id, kind, mime, bytes, filename FROM message_attachments WHERE id=? AND message_id=?`).get(req.params.aid, m.id);
  if (!a) return res.status(404).json({ error: 'No such attachment.' });
  return serveBytes(req, res, a);
});

// Mint a short-lived streaming ticket for one attachment (participant only), so
// the client can point a <video>/<img> src straight at it and let the browser
// range-stream instead of downloading the whole blob first.
router.get('/:id/attachment/:aid/ticket', (req, res) => {
  const m = canSeeMessage(req.user.id, req.params.id);
  if (m === null) return res.status(404).json({ error: 'Message not found.' });
  if (!m) return res.status(403).json({ error: 'Not part of this conversation.' });
  const a = db.prepare(`SELECT id FROM message_attachments WHERE id=? AND message_id=?`).get(req.params.aid, m.id);
  if (!a) return res.status(404).json({ error: 'No such attachment.' });
  res.json({ ticket: signMediaTicket('msg', a.id), ttl: 900 });
});

// Who may delete a message or its attachments: its sender, or a manager (moderation).
const MODERATOR = ['owner', 'advanced_admin', 'ceo', 'president', 'admin', 'hr', 'general_manager', 'manager']; // delete — 'hr' shares this today (future: owner/admin-only)
const canDeleteMessage = (user, msg) => String(msg.sender_id) === String(user.id) || MODERATOR.includes(user.role);

// Delete a whole message (removes its recipients + attachments too). One message,
// not the thread — replies stay. Sender or a manager.
router.delete('/:id', (req, res) => {
  const m = db.prepare(`SELECT id, sender_id FROM messages WHERE id=?`).get(req.params.id);
  if (!m) return res.status(404).json({ error: 'Message not found.' });
  if (!canDeleteMessage(req.user, m)) return res.status(403).json({ error: 'You can only delete your own message.' });
  db.exec('BEGIN');
  try {
    db.prepare(`DELETE FROM message_attachments WHERE message_id=?`).run(m.id);
    db.prepare(`DELETE FROM message_recipients WHERE message_id=?`).run(m.id);
    db.prepare(`DELETE FROM messages WHERE id=?`).run(m.id);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  res.json({ success: true, id: Number(m.id) });
});

// Delete one attachment from a message. Sender of the message or a manager.
router.delete('/:id/attachment/:aid', (req, res) => {
  const m = db.prepare(`SELECT id, sender_id FROM messages WHERE id=?`).get(req.params.id);
  if (!m) return res.status(404).json({ error: 'Message not found.' });
  if (!canDeleteMessage(req.user, m)) return res.status(403).json({ error: 'You can only remove attachments from your own message.' });
  const info = db.prepare(`DELETE FROM message_attachments WHERE id=? AND message_id=?`).run(req.params.aid, m.id);
  if (!info.changes) return res.status(404).json({ error: 'No such attachment.' });
  const count = db.prepare(`SELECT COUNT(*) n FROM message_attachments WHERE message_id=?`).get(m.id).n;
  res.json({ success: true, id: Number(m.id), count });
});

module.exports = router;
module.exports.notify = notify;
