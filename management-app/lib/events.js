// A tiny in-process event bus for live push. Visit mutations emit here; the SSE
// endpoint (routes/visits.js) fans out to subscribed clients so seatings, claims,
// and status changes reach every open board within a moment. Single-machine —
// fine for one Fly VM per app; a multi-instance deploy would need a shared pub/sub.
const { EventEmitter } = require('events');

const bus = new EventEmitter();
bus.setMaxListeners(0); // one listener per open SSE connection

module.exports = {
  emitVisits: (locationId) => {
    const id = locationId != null ? Number(locationId) : null;
    bus.emit('visits', { location_id: Number.isFinite(id) ? id : null });
  },
  onVisits: (handler) => { bus.on('visits', handler); return () => bus.off('visits', handler); },
  // A new message delivered to these recipient user ids — for live inbox/badge.
  emitMessages: (userIds) => { bus.emit('messages', { user_ids: (userIds || []).map(Number).filter(Boolean) }); },
  onMessages: (handler) => { bus.on('messages', handler); return () => bus.off('messages', handler); },
  // A floor alert was raised (the SSE stream decides who it matches) …
  emitAlert: (alert) => { bus.emit('alert', alert); },
  onAlert: (handler) => { bus.on('alert', handler); return () => bus.off('alert', handler); },
  // … and acknowledged (pushed back to the sender so they see who's on it).
  emitAlertAck: (ack) => { bus.emit('alert_ack', ack); },
  onAlertAck: (handler) => { bus.on('alert_ack', handler); return () => bus.off('alert_ack', handler); },
  // A new chat-group message — delivered live to the group's members.
  emitChat: (payload) => { bus.emit('chat', payload); },
  onChat: (handler) => { bus.on('chat', handler); return () => bus.off('chat', handler); },
  // Someone reacted to a message/chat — delivered live to that conversation's audience
  // (the sender + everyone in it), so they see who reacted with what.
  emitReaction: (payload) => { bus.emit('reaction', payload); },
  onReaction: (handler) => { bus.on('reaction', handler); return () => bus.off('reaction', handler); },
  // A comment/feedback was added to a day task — pushed live to the assignee so
  // their My Tasks "Comments & feedback" updates without a refresh.
  emitTaskComment: (payload) => { bus.emit('task_comment', payload); },
  onTaskComment: (handler) => { bus.on('task_comment', handler); return () => bus.off('task_comment', handler); },
  // Presence flips — a user came online or went offline (has / lost a live app
  // connection). Broadcast to every open stream so online dots update live.
  emitPresence: (changes) => { bus.emit('presence', changes); },
  onPresence: (handler) => { bus.on('presence', handler); return () => bus.off('presence', handler); },
  // In-app calling signals (ring / accept / decline / end) delivered to specific
  // user ids — payload is the event the client acts on. { user_ids, payload }.
  emitCall: (msg) => { bus.emit('call', msg); },
  onCall: (handler) => { bus.on('call', handler); return () => bus.off('call', handler); },
};
