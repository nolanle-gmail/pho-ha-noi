// Post a message into a chat group from outside routes/chat.js (e.g. the schedule
// routes posting a staff time-off request into a location's staff channel). Inserts
// the message, advances the sender's own read cursor, and nudges the other members
// live + via OS push — mirroring routes/chat.js's own POST handler. Best-effort:
// callers wrap in try/catch; a missing/inactive group returns null.
const db = require('../db/database');
const { emitChat } = require('./events');
const { pushToUsers } = require('./push');

function postToGroup({ groupId, senderId, body }) {
  if (!groupId || !senderId || !body) return null;
  const g = db.prepare(`SELECT id, name, is_active FROM chat_groups WHERE id=?`).get(groupId);
  if (!g || !g.is_active) return null;
  const text = String(body).slice(0, 4000);
  const mid = Number(db.prepare(`INSERT INTO chat_messages (group_id, sender_id, body) VALUES (?,?,?)`)
    .run(groupId, senderId, text).lastInsertRowid);
  // Sender's own read cursor, so the post isn't counted unread for them.
  try {
    db.prepare(`INSERT INTO chat_reads (group_id, user_id, last_read_id) VALUES (?,?,?)
      ON CONFLICT(group_id, user_id) DO UPDATE SET last_read_id=MAX(last_read_id, excluded.last_read_id)`)
      .run(groupId, senderId, mid);
  } catch { /* read cursor is best-effort */ }
  const memberIds = db.prepare(`SELECT user_id FROM chat_group_members WHERE group_id=?`).all(groupId).map(r => r.user_id);
  try { emitChat({ group_id: groupId, member_ids: memberIds, sender_id: senderId }); } catch { /* live push best-effort */ }
  try {
    const from = db.prepare(`SELECT name FROM users WHERE id=?`).get(senderId);
    const preview = text.replace(/\s+/g, ' ').trim().slice(0, 140);
    pushToUsers(memberIds.filter(uid => String(uid) !== String(senderId)), {
      title: `💬 ${g.name}`,
      body: `${(from && from.name) || 'Someone'}: ${preview}`,
      tag: 'chat-' + groupId,
      url: '/?n=chat',
    });
  } catch { /* OS push is best-effort */ }
  return mid;
}

module.exports = { postToGroup };
