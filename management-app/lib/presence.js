// Who's online right now — tracked from live app connections (the SSE message
// stream in routes/messages.js). Both apps feed it: the console connects directly,
// and the Staff PWA's stream is proxied into the same endpoint (?as=email), so one
// hook covers everyone. Single Fly machine per app, so an in-process map is the
// source of truth (a multi-instance deploy would need shared pub/sub).
//
// A short GRACE window keeps someone "online" across a quick reconnect — EventSource
// drops and re-opens on navigation and network blips — so dots don't flap.
const { emitPresence } = require('./events');

const GRACE_MS = 12000;
const online = new Map(); // user_id -> { conns: number, last: ms, offTimer: Timeout|null }

const entryOnline = (e) => !!e && (e.conns > 0 || e.offTimer != null);

// A live stream opened for this user. Returns nothing; emits a presence change
// only when it actually flips them from offline → online.
function connect(userId) {
  const id = Number(userId); if (!id) return;
  const e = online.get(id) || { conns: 0, last: 0, offTimer: null };
  const was = entryOnline(e);
  if (e.offTimer) { clearTimeout(e.offTimer); e.offTimer = null; }
  e.conns += 1; e.last = Date.now();
  online.set(id, e);
  if (!was) { try { emitPresence([{ user_id: id, online: true }]); } catch { /* */ } }
}

// A live stream for this user closed. If it was their last connection, start the
// grace timer; only when it elapses with no reconnect do we flip them offline.
function disconnect(userId) {
  const id = Number(userId); if (!id) return;
  const e = online.get(id); if (!e) return;
  e.conns = Math.max(0, e.conns - 1); e.last = Date.now();
  if (e.conns === 0 && !e.offTimer) {
    e.offTimer = setTimeout(() => {
      const cur = online.get(id);
      if (cur && cur.conns === 0) { online.delete(id); try { emitPresence([{ user_id: id, online: false }]); } catch { /* */ } }
    }, GRACE_MS);
    if (e.offTimer.unref) e.offTimer.unref();
  }
}

const isOnline = (userId) => entryOnline(online.get(Number(userId)));
const onlineIds = () => [...online.keys()].filter((id) => entryOnline(online.get(id)));

module.exports = { connect, disconnect, isOnline, onlineIds };
