// Staff chat groups — persistent, membership-scoped group conversations (like
// channels), shown on the Messages page. Everyone can create a group from the
// staff list; only members see and post; leadership (owner/admin/general_manager)
// can audit any group; owner/admin can deactivate one (messages are retained for
// audit). Reached by the Staff app over the service key + ?as=<email>, like messages.
const express = require('express');
const jwt = require('jsonwebtoken');
const db = require('../db/database');
const { verifyToken, SECRET } = require('../lib/auth');
const { emitChat, emitReaction } = require('../lib/events');
const { pushToUsers } = require('../lib/push');
const { attachReactions, toggleReaction, markReactionUnseen, clearReactionUnseen, unseenReactionCount } = require('../lib/reactions');

const router = express.Router();
const SERVICE_KEY = process.env.FLOORPLAN_SERVICE_KEY || 'dev-floorplan-key';
const MAX_BODY = 4000;
// Attachments — images, videos and files (docs/PDF/etc.) — same rules as message attachments.
const { MAX_ATTACH, MAX_ANY, classify, REJECT_MSG, serveBytes, signMediaTicket, verifyMediaTicket } = require('../lib/attachments');
const AUDIT = ['owner', 'advanced_admin', 'ceo', 'president', 'admin', 'hr', 'general_manager']; // may read/list any group — ORG_ADMIN_ONLY (future: drop 'hr')
const CAN_DELETE = ['owner', 'advanced_admin', 'ceo', 'president', 'admin', 'hr'];              // may deactivate a group — ORG_ADMIN_ONLY (future: drop 'hr')

// Inline-media streaming via a short-lived ticket (so an <img>/<video> src works
// without an Authorization header, and the browser can range-stream). Registered
// BEFORE the auth middleware — the ticket authorizes exactly one attachment. No
// ticket → fall through to the normal membership-checked path.
router.get('/groups/:id/messages/:mid/attachment/:aid', (req, res, next) => {
  if (!req.query.tk) return next();
  if (!verifyMediaTicket(req.query.tk, 'chat', req.params.aid)) return res.status(403).json({ error: 'Invalid or expired media link.' });
  const att = db.prepare(`
    SELECT a.id, a.kind, a.mime, a.bytes, a.filename
    FROM chat_message_attachments a JOIN chat_messages cm ON cm.id=a.chat_message_id
    WHERE a.id=? AND a.chat_message_id=? AND cm.group_id=?`).get(req.params.aid, req.params.mid, req.params.id);
  if (!att) return res.status(404).json({ error: 'No such attachment.' });
  return serveBytes(req, res, att);
});

// Auth: a Management JWT, OR the Staff-app service key with ?as=<email>.
router.use((req, res, next) => {
  const key = req.headers['x-service-key'] || req.query.key;
  if (key && key === SERVICE_KEY) {
    const email = String(req.query.as || req.headers['x-as-user'] || '').toLowerCase().trim();
    const u = email && db.prepare(`SELECT id, name, role, location_id FROM users WHERE lower(email)=? AND is_active=1`).get(email);
    if (!u) return res.status(401).json({ error: 'Unknown chat user.' });
    req.user = { id: u.id, name: u.name, role: u.role, location_id: u.location_id };
    return next();
  }
  return verifyToken(req, res, next);
});

const isMember = (groupId, userId) => !!db.prepare(`SELECT 1 FROM chat_group_members WHERE group_id=? AND user_id=?`).get(groupId, userId);
const isAudit = (role) => AUDIT.includes(role);
// Who may change a group's membership: its creator, or leadership.
const canManageGroup = (user, g) => String(g.created_by) === String(user.id) || AUDIT.includes(user.role);
const markRead = (groupId, userId, lastId) => db.prepare(
  `INSERT INTO chat_reads (group_id, user_id, last_read_id) VALUES (?,?,?)
   ON CONFLICT(group_id, user_id) DO UPDATE SET last_read_id=MAX(last_read_id, excluded.last_read_id)`
).run(groupId, userId, lastId);

// My chat groups (member of), newest-activity first, with unread counts.
// Leadership may pass ?scope=all to list every active group for audit.
router.get('/groups', (req, res) => {
  const uid = req.user.id;
  const all = req.query.scope === 'all' && isAudit(req.user.role);
  const params = [uid]; // the unread subquery
  let where = 'g.is_active=1';
  if (!all) { where += ' AND g.id IN (SELECT group_id FROM chat_group_members WHERE user_id=?)'; params.push(uid); }
  const rows = db.prepare(`
    SELECT g.id, g.name, g.created_at, g.created_by,
      (SELECT COUNT(*) FROM chat_group_members m WHERE m.group_id=g.id) AS member_count,
      (SELECT body FROM chat_messages cm WHERE cm.group_id=g.id ORDER BY cm.id DESC LIMIT 1) AS last_body,
      (SELECT created_at FROM chat_messages cm WHERE cm.group_id=g.id ORDER BY cm.id DESC LIMIT 1) AS last_at,
      (SELECT MAX(cm.id) FROM chat_messages cm WHERE cm.group_id=g.id) AS last_id,
      (SELECT COUNT(*) FROM chat_messages cm WHERE cm.group_id=g.id
         AND cm.id > COALESCE((SELECT last_read_id FROM chat_reads r WHERE r.group_id=g.id AND r.user_id=?),0)) AS unread
    FROM chat_groups g
    WHERE ${where}
    ORDER BY last_id DESC, g.id DESC
  `).all(...params);
  res.json(rows.map(r => ({ ...r, is_member: all ? isMember(r.id, uid) : true, audit: all })));
});

// Total unread chat messages across my groups (for a nav badge).
router.get('/unread-count', (req, res) => {
  const n = db.prepare(`
    SELECT COALESCE(SUM(u),0) AS c FROM (
      SELECT (SELECT COUNT(*) FROM chat_messages cm WHERE cm.group_id=g.id
                AND cm.id > COALESCE((SELECT last_read_id FROM chat_reads r WHERE r.group_id=g.id AND r.user_id=?),0)) AS u
      FROM chat_groups g
      WHERE g.is_active=1 AND g.id IN (SELECT group_id FROM chat_group_members WHERE user_id=?)
    )`).get(req.user.id, req.user.id).c;
  res.json({ count: n + unseenReactionCount('chat', req.user.id) });   // + groups with an unseen reaction
});

// Create a group from a set of staff. The creator is always a member.
router.post('/groups', (req, res) => {
  const name = String(req.body && req.body.name || '').trim().slice(0, 120);
  if (!name) return res.status(400).json({ error: 'Group name is required.' });
  const ids = Array.isArray(req.body.member_ids) ? req.body.member_ids.map(n => parseInt(n, 10)).filter(Boolean) : [];
  const valid = ids.length
    ? db.prepare(`SELECT id FROM users WHERE is_active=1 AND id IN (${ids.map(() => '?').join(',')})`).all(...ids).map(r => r.id)
    : [];
  const members = [...new Set([req.user.id, ...valid])]; // creator joins automatically
  if (members.length < 2) return res.status(400).json({ error: 'Pick at least one other member.' });
  db.exec('BEGIN');
  try {
    const gid = Number(db.prepare(`INSERT INTO chat_groups (name, created_by) VALUES (?,?)`).run(name, req.user.id).lastInsertRowid);
    const ins = db.prepare(`INSERT OR IGNORE INTO chat_group_members (group_id, user_id) VALUES (?,?)`);
    members.forEach(m => ins.run(gid, m));
    db.exec('COMMIT');
    res.json({ success: true, id: gid, name, member_count: members.length });
  } catch (e) { db.exec('ROLLBACK'); throw e; }
});

// Group detail (name + members). Members, or leadership for audit.
router.get('/groups/:id', (req, res) => {
  const g = db.prepare(`SELECT * FROM chat_groups WHERE id=?`).get(req.params.id);
  if (!g) return res.status(404).json({ error: 'Group not found.' });
  const member = isMember(g.id, req.user.id);
  if (!member && !isAudit(req.user.role)) return res.status(403).json({ error: 'Not a member of this group.' });
  const members = db.prepare(`SELECT u.id, u.name, u.role FROM chat_group_members m JOIN users u ON u.id=m.user_id WHERE m.group_id=? ORDER BY u.name`).all(g.id);
  // A group can be a location's staff channel (time-off requests post there). Only
  // leadership may change the binding, so only they get the location list to pick from.
  const canBindLocation = isAudit(req.user.role);
  const locName = g.location_id ? (db.prepare(`SELECT name FROM locations WHERE id=?`).get(g.location_id) || {}).name : null;
  const locations = canBindLocation ? db.prepare(`SELECT id, name FROM locations WHERE COALESCE(status,'active')<>'archived' ORDER BY name`).all() : undefined;
  res.json({ id: g.id, name: g.name, is_active: !!g.is_active, created_by: g.created_by, member, is_audit: !member && isAudit(req.user.role), can_delete: CAN_DELETE.includes(req.user.role), can_manage: canManageGroup(req.user, g), members, location_id: g.location_id || null, location_name: locName, can_bind_location: canBindLocation, locations });
});

// A group's messages (oldest first). Members, or leadership for audit. Opening as a
// member marks the group read.
router.get('/groups/:id/messages', (req, res) => {
  const g = db.prepare(`SELECT * FROM chat_groups WHERE id=?`).get(req.params.id);
  if (!g) return res.status(404).json({ error: 'Group not found.' });
  const member = isMember(g.id, req.user.id);
  if (!member && !isAudit(req.user.role)) return res.status(403).json({ error: 'Not a member of this group.' });
  const messages = db.prepare(`
    SELECT c.id, c.body, c.created_at, c.sender_id, c.reply_to, u.name AS sender_name, u.role AS sender_role,
           (SELECT u2.name FROM chat_messages pc JOIN users u2 ON u2.id=pc.sender_id WHERE pc.id=c.reply_to) AS reply_sender,
           (SELECT substr(pc.body,1,140) FROM chat_messages pc WHERE pc.id=c.reply_to) AS reply_body,
           (SELECT COUNT(*) FROM chat_message_attachments pa WHERE pa.chat_message_id=c.reply_to) AS reply_att,
           (SELECT COUNT(*) FROM chat_message_attachments a WHERE a.chat_message_id=c.id) AS attachment_count
    FROM chat_messages c JOIN users u ON u.id=c.sender_id
    WHERE c.group_id=? ORDER BY c.id ASC LIMIT 500`).all(g.id);
  if (member && messages.length) markRead(g.id, req.user.id, messages[messages.length - 1].id);
  if (member) clearReactionUnseen('chat', g.id, req.user.id);   // opening the group clears its reaction badge
  // Per-member read cursor (last_read_id) so the client can show "seen by" on each
  // message the sender posted. Computed BEFORE this open bumps my own cursor above,
  // but that only affects my row, which the client excludes for its own messages.
  const reads = db.prepare(`SELECT m.user_id, u.name, u.role, COALESCE(r.last_read_id,0) AS last_read_id
    FROM chat_group_members m JOIN users u ON u.id=m.user_id
    LEFT JOIN chat_reads r ON r.group_id=m.group_id AND r.user_id=m.user_id
    WHERE m.group_id=? ORDER BY u.name`).all(g.id);
  attachReactions('chat', messages, req.user.id);
  res.json({ id: g.id, name: g.name, is_active: !!g.is_active, me: req.user.id, member, is_audit: !member && isAudit(req.user.role), can_delete: CAN_DELETE.includes(req.user.role), can_manage: canManageGroup(req.user, g), messages, reads });
});

// Toggle an emoji reaction on a chat message (tapback). Members of the group only.
router.post('/messages/:id/react', (req, res) => {
  const id = parseInt(req.params.id, 10);
  const emoji = String(req.body.emoji || '');
  const c = id && db.prepare(`SELECT id, group_id, sender_id FROM chat_messages WHERE id=?`).get(id);
  if (!c) return res.status(404).json({ error: 'Message not found.' });
  if (!isMember(c.group_id, req.user.id)) return res.status(403).json({ error: 'Not a member of this group.' });
  let reacted; try { reacted = toggleReaction('chat', id, req.user.id, emoji); } catch (e) { return res.status(400).json({ error: e.message }); }
  if (reacted) {   // notify everyone in the group (not the reactor)
    const members = db.prepare(`SELECT user_id FROM chat_group_members WHERE group_id=?`).all(c.group_id).map(r => Number(r.user_id));
    const audience = members.filter(uid => uid !== Number(req.user.id));
    const gname = (db.prepare(`SELECT name FROM chat_groups WHERE id=?`).get(c.group_id) || {}).name;
    markReactionUnseen('chat', c.group_id, audience);   // bump each member's Chat badge
    try { emitReaction({ user_ids: audience, kind: 'chat', target_id: id, group_id: c.group_id, group_name: gname, emoji, by_name: req.user.name }); } catch { /* best-effort */ }
    // OS push to EVERYONE in the group, like a message, deep-linking to the chat.
    try { pushToUsers(audience, { title: `${emoji} ${req.user.name} reacted`, body: `reacted in ${gname || 'chat'} — tap to open`, tag: 'rxn-chat-' + c.group_id, url: '/?n=chat&g=' + c.group_id }); } catch { /* best-effort */ }
  }
  const rows = [{ id }]; attachReactions('chat', rows, req.user.id);
  res.json({ success: true, reacted, reactions: rows[0].reactions });
});

// Post a message to a group. Members only (leadership audit is read-only).
router.post('/groups/:id/messages', (req, res) => {
  const g = db.prepare(`SELECT * FROM chat_groups WHERE id=? AND is_active=1`).get(req.params.id);
  if (!g) return res.status(404).json({ error: 'Group not found.' });
  if (!isMember(g.id, req.user.id)) return res.status(403).json({ error: 'Only members can post to this group.' });
  const body = String(req.body && req.body.body || '').trim().slice(0, MAX_BODY);
  if (!body) return res.status(400).json({ error: 'Message cannot be empty.' });
  // Optional quote-reply: the message being answered (must be in this group) so members see
  // exactly which message — and whose — this one is responding to.
  let replyTo = parseInt(req.body && req.body.reply_to, 10) || null;
  if (replyTo && !db.prepare(`SELECT 1 FROM chat_messages WHERE id=? AND group_id=?`).get(replyTo, g.id)) replyTo = null;
  const mid = Number(db.prepare(`INSERT INTO chat_messages (group_id, sender_id, body, reply_to) VALUES (?,?,?,?)`).run(g.id, req.user.id, body, replyTo).lastInsertRowid);
  markRead(g.id, req.user.id, mid);
  const memberIds = db.prepare(`SELECT user_id FROM chat_group_members WHERE group_id=?`).all(g.id).map(r => r.user_id);
  try { emitChat({ group_id: g.id, member_ids: memberIds, sender_id: req.user.id }); } catch { /* live push best-effort */ }
  try {
    const from = db.prepare(`SELECT name FROM users WHERE id=?`).get(req.user.id);
    const preview = body.replace(/\s+/g, ' ').trim().slice(0, 140);
    pushToUsers(memberIds.filter(uid => String(uid) !== String(req.user.id)), {
      title: `💬 ${g.name}`,
      body: `${(from && from.name) || 'Someone'}: ${preview}`,
      tag: 'chat-' + g.id,
      url: '/?n=chat',
    });
  } catch { /* OS push is best-effort */ }
  res.json({ success: true, id: mid });
});

// ── Chat message attachments (pictures & videos) ──────────────────────────────
// Resolve a chat message within a group and whether the caller may see it.
function chatMsgAccess(req) {
  const g = db.prepare(`SELECT * FROM chat_groups WHERE id=?`).get(req.params.id);
  if (!g) return { err: 404, msg: 'Group not found.' };
  const cm = db.prepare(`SELECT * FROM chat_messages WHERE id=? AND group_id=?`).get(req.params.mid, g.id);
  if (!cm) return { err: 404, msg: 'Message not found.' };
  const member = isMember(g.id, req.user.id);
  if (!member && !isAudit(req.user.role)) return { err: 403, msg: 'Not a member of this group.' };
  return { g, cm, member };
}

// Attach an image or video to a chat message you sent (raw bytes; member only).
router.post('/groups/:id/messages/:mid/attachment', express.raw({ type: () => true, limit: MAX_ANY }), (req, res) => {
  const a = chatMsgAccess(req);
  if (a.err) return res.status(a.err).json({ error: a.msg });
  if (!a.member || String(a.cm.sender_id) !== String(req.user.id)) return res.status(403).json({ error: 'You can only attach to your own message.' });
  if (!a.g.is_active) return res.status(404).json({ error: 'Group not found.' });
  const mime = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const filename = String(req.query.filename || '').slice(0, 200) || null;
  const cls = classify(mime, filename);
  if (!cls) return res.status(415).json({ error: REJECT_MSG });
  const bytes = req.body;
  if (!Buffer.isBuffer(bytes) || !bytes.length) return res.status(400).json({ error: 'No file received.' });
  if (bytes.length > cls.cap) return res.status(413).json({ error: `That ${cls.kind} is too large (max ${Math.round(cls.cap / 1048576)} MB).` });
  const count = db.prepare(`SELECT COUNT(*) n FROM chat_message_attachments WHERE chat_message_id=?`).get(a.cm.id).n;
  if (count >= MAX_ATTACH) return res.status(409).json({ error: `Up to ${MAX_ATTACH} attachments per message.` });
  const info = db.prepare(`INSERT INTO chat_message_attachments (chat_message_id, kind, mime, bytes, byte_size, filename) VALUES (?,?,?,?,?,?)`)
    .run(a.cm.id, cls.kind, mime, bytes, bytes.length, filename);
  // Nudge members to reload so the new attachment shows up live.
  const memberIds = db.prepare(`SELECT user_id FROM chat_group_members WHERE group_id=?`).all(a.g.id).map(r => r.user_id);
  try { emitChat({ group_id: a.g.id, member_ids: memberIds, sender_id: req.user.id }); } catch { /* best-effort */ }
  res.json({ success: true, id: Number(info.lastInsertRowid), kind: cls.kind, count: count + 1, byte_size: bytes.length });
});

// List a chat message's attachments (metadata only). Member or audit.
router.get('/groups/:id/messages/:mid/attachments', (req, res) => {
  const a = chatMsgAccess(req);
  if (a.err) return res.status(a.err).json({ error: a.msg });
  const attachments = db.prepare(`SELECT id, kind, mime, byte_size, filename FROM chat_message_attachments WHERE chat_message_id=? ORDER BY id`).all(a.cm.id);
  res.json({ id: a.cm.id, count: attachments.length, attachments });
});

// Stream one chat attachment's bytes. Member or audit. (Immutable cache + ETag/304
// + range support live in serveBytes.)
router.get('/groups/:id/messages/:mid/attachment/:aid', (req, res) => {
  const a = chatMsgAccess(req);
  if (a.err) return res.status(a.err).json({ error: a.msg });
  const att = db.prepare(`SELECT id, kind, mime, bytes, filename FROM chat_message_attachments WHERE id=? AND chat_message_id=?`).get(req.params.aid, a.cm.id);
  if (!att) return res.status(404).json({ error: 'No such attachment.' });
  return serveBytes(req, res, att);
});

// Mint a short-lived streaming ticket for one chat attachment (member/audit only).
router.get('/groups/:id/messages/:mid/attachment/:aid/ticket', (req, res) => {
  const a = chatMsgAccess(req);
  if (a.err) return res.status(a.err).json({ error: a.msg });
  const att = db.prepare(`SELECT id FROM chat_message_attachments WHERE id=? AND chat_message_id=?`).get(req.params.aid, a.cm.id);
  if (!att) return res.status(404).json({ error: 'No such attachment.' });
  res.json({ ticket: signMediaTicket('chat', att.id), ttl: 900 });
});

// Add members to a group (creator or leadership).
router.post('/groups/:id/members', (req, res) => {
  const g = db.prepare(`SELECT * FROM chat_groups WHERE id=? AND is_active=1`).get(req.params.id);
  if (!g) return res.status(404).json({ error: 'Group not found.' });
  if (!canManageGroup(req.user, g)) return res.status(403).json({ error: 'Only the group creator or a manager can change members.' });
  const ids = Array.isArray(req.body.member_ids) ? req.body.member_ids.map(n => parseInt(n, 10)).filter(Boolean) : [];
  const valid = ids.length ? db.prepare(`SELECT id FROM users WHERE is_active=1 AND id IN (${ids.map(() => '?').join(',')})`).all(...ids).map(r => r.id) : [];
  if (!valid.length) return res.status(400).json({ error: 'Pick at least one valid member.' });
  const ins = db.prepare(`INSERT OR IGNORE INTO chat_group_members (group_id, user_id) VALUES (?,?)`);
  let added = 0; valid.forEach(u => { added += ins.run(g.id, u).changes; });
  const memberIds = db.prepare(`SELECT user_id FROM chat_group_members WHERE group_id=?`).all(g.id).map(r => r.user_id);
  try { emitChat({ group_id: g.id, member_ids: memberIds, sender_id: req.user.id }); } catch { /* best-effort */ }
  res.json({ success: true, id: g.id, added, member_count: memberIds.length });
});

// Remove one member from a group (creator or leadership).
router.delete('/groups/:id/members/:uid', (req, res) => {
  const g = db.prepare(`SELECT * FROM chat_groups WHERE id=? AND is_active=1`).get(req.params.id);
  if (!g) return res.status(404).json({ error: 'Group not found.' });
  if (!canManageGroup(req.user, g)) return res.status(403).json({ error: 'Only the group creator or a manager can change members.' });
  const uid = parseInt(req.params.uid, 10);
  const info = db.prepare(`DELETE FROM chat_group_members WHERE group_id=? AND user_id=?`).run(g.id, uid);
  if (!info.changes) return res.status(404).json({ error: 'Not a member of this group.' });
  db.prepare(`DELETE FROM chat_reads WHERE group_id=? AND user_id=?`).run(g.id, uid);
  const memberIds = db.prepare(`SELECT user_id FROM chat_group_members WHERE group_id=?`).all(g.id).map(r => r.user_id);
  // Notify remaining members and the removed person (so their lists refresh).
  try { emitChat({ group_id: g.id, member_ids: [...memberIds, uid], sender_id: req.user.id }); } catch { /* best-effort */ }
  res.json({ success: true, id: g.id, member_count: memberIds.length });
});

// Designate (or clear) this group as a location's staff channel — leadership only.
// A store's time-off requests get posted into its channel (routes/schedule.js). One
// channel per location: binding here clears any other group tied to that location.
router.put('/groups/:id/location', (req, res) => {
  if (!isAudit(req.user.role)) return res.status(403).json({ error: 'Only leadership can set a group’s location channel.' });
  const g = db.prepare(`SELECT id FROM chat_groups WHERE id=? AND is_active=1`).get(req.params.id);
  if (!g) return res.status(404).json({ error: 'Group not found.' });
  let locId = parseInt(req.body && req.body.location_id, 10) || null;
  if (locId && !db.prepare(`SELECT 1 FROM locations WHERE id=?`).get(locId)) return res.status(400).json({ error: 'Unknown location.' });
  if (locId) db.prepare(`UPDATE chat_groups SET location_id=NULL WHERE location_id=? AND id<>?`).run(locId, g.id);
  db.prepare(`UPDATE chat_groups SET location_id=? WHERE id=?`).run(locId, g.id);
  res.json({ success: true, id: Number(g.id), location_id: locId });
});

// Deactivate a group (owner/admin). Messages are retained for audit.
router.delete('/groups/:id', (req, res) => {
  if (!CAN_DELETE.includes(req.user.role)) return res.status(403).json({ error: 'Only an owner or admin can delete a chat group.' });
  const g = db.prepare(`SELECT id FROM chat_groups WHERE id=?`).get(req.params.id);
  if (!g) return res.status(404).json({ error: 'Group not found.' });
  db.prepare(`UPDATE chat_groups SET is_active=0 WHERE id=?`).run(g.id);
  res.json({ success: true, id: Number(g.id) });
});

module.exports = router;
