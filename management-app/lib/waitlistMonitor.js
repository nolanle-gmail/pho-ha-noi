// Waitlist watchdog: guests often leave without staff clearing them, so a party can sit on the waitlist
// for ages. Every few minutes this reads the live waitlist (from the Waitlist app over the shared service
// key) and AUTO-MARKS a party 'left' when they've clearly walked off. SINGLE RULE (owner, 2026-11-22):
//   • the restaurant has at least AVAIL_PCT (35%) of its tables free AND they've waited AVAIL_WAIT_MIN
//     (60 min) — plenty of seating is open yet they're still waiting ⇒ they're gone.
// Nobody is auto-cleared early, and nobody is cleared while the floor is busy (< 35% free). It then sends
// Nha Le (the fulfilment contact) a single APP message listing who was cleared (no SMS).
// NOTE: a party is only ever auto-cleared where live floor availability can be computed; a store with no
// floor-plan data reads 0% free, so its guests are never auto-cleared — staff clear them by hand.
const db = require('./../db/database');
const { notify } = require('../routes/messages');
const { logOpsAlert } = require('./opsAlerts');

const WL_URL = (process.env.WAITLIST_URL || 'https://pho-ha-noi-waitlist.fly.dev').replace(/\/+$/, '');
const KEY = process.env.FLOORPLAN_SERVICE_KEY || 'dev-floorplan-key';
const AVAIL_PCT = parseInt(process.env.WAITLIST_LEAVE_AVAIL_PCT || '', 10) || 35;
const AVAIL_WAIT_MIN = parseInt(process.env.WAITLIST_LEAVE_AVAIL_WAIT_MIN || '', 10) || 60;

function nhaLe() { return db.prepare(`SELECT id, name FROM users WHERE is_active=1 AND name LIKE 'Nha Le%' ORDER BY id LIMIT 1`).get(); }
function sysSender() { const u = db.prepare(`SELECT id FROM users WHERE role IN ('owner','admin','ceo','president','hr') AND is_active=1 ORDER BY id LIMIT 1`).get(); return u && u.id; }
const shortLoc = (s) => String(s || '').replace('Pho Ha Noi — ', '');
const waitedMin = (createdAt, now) => Math.round((now - new Date(createdAt).getTime()) / 60000);

// Percentage of this location's tables that are free right now (0 when there's no floor data). Reuses
// the same live floor picture as the Floor Plan / TV board; read-only (reconcile:false).
function availabilityPct(locId) {
  try {
    const f = require('../routes/floorplan').buildFloorplan(locId, { reconcile: false });
    const total = (f.summary && f.summary.tables) || 0;
    return total > 0 ? Math.round(((f.summary.available || 0) / total) * 100) : 0;
  } catch { return 0; }
}

// Decide which waiting parties should be auto-marked 'left'. SINGLE RULE: at least AVAIL_PCT of the
// floor is free AND they've waited at least AVAIL_WAIT_MIN. Pure given the injected `availabilityFor`
// so it's unit-testable without the Waitlist app or a floor plan.
// Returns [{ id, location_id, location_name, guest_name, party_size, waited, reason }].
function evaluateParties(parties, opts = {}) {
  const now = opts.nowMs || Date.now();
  const availFor = opts.availabilityFor || availabilityPct;
  const availCache = {}, out = [];
  for (const p of (parties || [])) {
    if (!p || !p.created_at) continue;
    const waited = waitedMin(p.created_at, now);
    const loc = p.location_id;
    if (!(loc in availCache)) availCache[loc] = availFor(loc);
    const avail = availCache[loc];
    if (avail >= AVAIL_PCT && waited >= AVAIL_WAIT_MIN) {
      out.push({ id: p.id, location_id: loc, location_name: p.location_name, guest_name: p.guest_name, party_size: p.party_size, waited, reason: `${avail}% tables free & waited ${waited} min` });
    }
  }
  return out;
}

// Record each auto-cleared guest in the ops Alerts Log (Reports → Alerts Log) instead of messaging
// Nha Le (owner, 2026-12-04 — his inbox was flooded; leadership reviews the log instead). One row
// per cleared guest so it filters cleanly by location and date. No message, no SMS. (Function name
// and return shape kept so the sweep's result is unchanged.)
function notifyNhaLe(cleared) {
  if (!cleared || !cleared.length) return { notified: 0 };
  for (const c of cleared) {
    const loc = shortLoc(c.location_name) || ('Location ' + c.location_id);
    try {
      logOpsAlert({
        category: 'waitlist', type: 'Waitlist auto-clear', locationId: c.location_id || null,
        staffId: null, staffName: c.guest_name || 'Guest',
        subject: 'Waitlist: guest auto-cleared',
        body: `${c.guest_name || 'Guest'}${c.party_size ? ` (party of ${c.party_size})` : ''} auto-cleared from the ${loc} waitlist — ${c.reason}.`,
      });
    } catch { /* best-effort */ }
  }
  return { notified: cleared.length };
}

// Ask the Waitlist app to mark one party 'left' (service-key, server-to-server). Returns true on success.
async function markLeft(id, reason) {
  try {
    const r = await fetch(`${WL_URL}/api/wl-feed/left/${id}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Service-Key': KEY },
      body: JSON.stringify({ reason }),
    });
    return r.ok;
  } catch { return false; }
}

async function sweepWaitlist() {
  let parties = [];
  try {
    const r = await fetch(`${WL_URL}/api/wl-feed/active`, { headers: { 'X-Service-Key': KEY } });
    if (!r.ok) return { error: r.status };
    parties = (await r.json()).parties || [];
  } catch (e) { return { error: e.message }; }
  const decided = evaluateParties(parties);
  const cleared = [];
  for (const d of decided) { if (await markLeft(d.id, d.reason)) cleared.push(d); }   // only notify about ones we actually cleared
  const n = notifyNhaLe(cleared);
  return { evaluated: parties.length, cleared: cleared.length, notified: n.notified };
}

function startWaitlistMonitor() {
  const run = () => sweepWaitlist().catch((e) => console.error('[waitlist-monitor]', e.message));
  run();
  const t = setInterval(run, 5 * 60 * 1000);   // every 5 min
  if (t.unref) t.unref();
  return t;
}

module.exports = { evaluateParties, notifyNhaLe, markLeft, sweepWaitlist, startWaitlistMonitor, AVAIL_PCT, AVAIL_WAIT_MIN };
