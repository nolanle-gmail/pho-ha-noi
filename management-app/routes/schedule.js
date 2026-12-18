// Scheduling module — the job/task catalog plus the weekly staff schedule.
// Managers build shifts (with assigned jobs) for staff at their own location;
// owner/admin can schedule any location and curate the job catalog.
const express = require('express');
const db = require('../db/database');
const { verifyToken, requireRole, ROLES, seesAllLocations, userSeesAll, userCanAccessLocation, roleScope, roleHasCap } = require('../lib/auth');
const { auditLog } = require('../lib/audit');
const { notify } = require('./messages');
const { postToGroup } = require('../lib/chatpost');
const { localDate, DEFAULT_TZ } = require('../lib/tz');
const locTz = (locId) => (db.prepare(`SELECT timezone FROM locations WHERE id=?`).get(locId) || {}).timezone || DEFAULT_TZ;

const router = express.Router();

// ── Staff self-schedule (Staff app) ──────────────────────────────────────────
// A signed-in staff member's own schedule for a period (day / week / bi-weekly /
// month), with the same shift detail managers see (hours, jobs, breaks). Defined
// BEFORE the JWT gate below so the Waitlist Staff app can reach it with the shared
// service key acting "as" the signed-in staff email; a Management JWT also works.
const SCHED_SERVICE_KEY = process.env.FLOORPLAN_SERVICE_KEY || 'dev-floorplan-key';
const SCHED_BIWEEKLY_EPOCH = '2024-01-06'; // a Saturday — matches My Hours / payroll
function schedPeriod(kind, anchor) {
  const a = /^\d{4}-\d{2}-\d{2}$/.test(anchor || '') ? anchor : fmtLocal(new Date());
  if (kind === 'daily') return { start: a, end: a };
  if (kind === 'monthly') { const d = new Date(a + 'T00:00:00'); const first = new Date(d.getFullYear(), d.getMonth(), 1); const last = new Date(d.getFullYear(), d.getMonth() + 1, 0); return { start: fmtLocal(first), end: fmtLocal(last) }; }
  if (kind === 'biweekly') { const ws = weekStart(a); const weeks = Math.round((new Date(ws + 'T00:00:00') - new Date(SCHED_BIWEEKLY_EPOCH + 'T00:00:00')) / (7 * 86400000)); const start = (weeks % 2 === 0) ? ws : addDays(ws, -7); return { start, end: addDays(start, 13) }; }
  const ws = weekStart(a); return { start: ws, end: addDays(ws, 6) };
}
router.get('/mine',
  (req, res, next) => { const key = req.headers['x-service-key'] || req.query.key; if (key && key === SCHED_SERVICE_KEY) return next(); return verifyToken(req, res, next); },
  (req, res) => {
    let user;
    const key = req.headers['x-service-key'] || req.query.key;
    if (key && key === SCHED_SERVICE_KEY) {
      const email = String(req.query.as || '').toLowerCase().trim();
      user = email && db.prepare(`SELECT id, name, role, location_id FROM users WHERE lower(email)=? AND is_active=1`).get(email);
    } else if (req.user) {
      user = db.prepare(`SELECT id, name, role, location_id FROM users WHERE id=?`).get(req.user.id);
    }
    if (!user) return res.status(401).json({ error: 'Unknown staff member.' });
    const kind = ['daily', 'weekly', 'biweekly', 'monthly'].includes(req.query.kind) ? req.query.kind : 'weekly';
    const { start, end } = schedPeriod(kind, req.query.anchor);
    const rows = db.prepare(`SELECT s.id, s.shift_date, s.start_time, s.end_time, s.kind, s.all_day, s.leave_hours, s.color, l.name AS location_name
      FROM shifts s JOIN locations l ON l.id = s.location_id
      WHERE s.user_id=? AND s.shift_date BETWEEN ? AND ? AND s.published=1 ORDER BY s.shift_date, s.start_time IS NULL, s.start_time`).all(user.id, start, end);
    const jobsBy = db.prepare(`SELECT j.name, j.code, j.department FROM shift_jobs sj JOIN jobs j ON j.id = sj.job_id WHERE sj.shift_id=? ORDER BY j.name`);
    const breaksBy = db.prepare(`SELECT start_time, end_time FROM shift_breaks WHERE shift_id=? ORDER BY start_time`);
    const shifts = rows.map(s => ({ ...s, jobs: jobsBy.all(s.id), breaks: breaksBy.all(s.id) }));
    const days = []; for (let d = start; d <= end; d = addDays(d, 1)) days.push(d);
    const tz = (db.prepare(`SELECT timezone FROM locations WHERE id=?`).get(user.location_id) || {}).timezone || DEFAULT_TZ;
    markScheduleSeen(user.id, start, end);   // the staff opened their own schedule
    res.json({ kind, start, end, days, today: localDate(tz), shifts });
  });

// The whole LOCATION's schedule for a period — for shift/kitchen leads and managers
// (any role with the 'manage' cap) to see who's on. Read-only; scoped to their own
// store (all-location roles may pass ?location_id). Same auth as /mine.
router.get('/location',
  (req, res, next) => { const key = req.headers['x-service-key'] || req.query.key; if (key && key === SCHED_SERVICE_KEY) return next(); return verifyToken(req, res, next); },
  (req, res) => {
    let user;
    const key = req.headers['x-service-key'] || req.query.key;
    if (key && key === SCHED_SERVICE_KEY) {
      const email = String(req.query.as || '').toLowerCase().trim();
      user = email && db.prepare(`SELECT id, name, role, location_id, view_all_locations, extra_location_ids FROM users WHERE lower(email)=? AND is_active=1`).get(email);
    } else if (req.user) {
      user = db.prepare(`SELECT id, name, role, location_id, view_all_locations, extra_location_ids FROM users WHERE id=?`).get(req.user.id);
    }
    if (!user) return res.status(401).json({ error: 'Unknown staff member.' });
    if (!roleHasCap(user.role, 'manage')) return res.status(403).json({ error: 'Not allowed to view the team schedule.' });
    const seesAll = seesAllLocations(user.role) || !!user.view_all_locations;
    // Locations this manager may open: home + any extra stores an admin granted.
    let extra = []; try { extra = JSON.parse(user.extra_location_ids || '[]'); } catch { extra = []; }
    const accessible = (id) => seesAll || String(id) === String(user.location_id) || extra.map(String).includes(String(id));
    const requested = parseInt(req.query.location_id, 10);
    const locId = (requested && accessible(requested)) ? requested : user.location_id;
    if (!locId) return res.status(400).json({ error: 'No location for this account.' });
    const loc = db.prepare(`SELECT id, name, timezone FROM locations WHERE id=?`).get(locId);
    if (!loc) return res.status(404).json({ error: 'Location not found.' });
    const kind = ['daily', 'weekly', 'biweekly', 'monthly'].includes(req.query.kind) ? req.query.kind : 'weekly';
    const { start, end } = schedPeriod(kind, req.query.anchor);
    const rows = db.prepare(`SELECT s.id, s.user_id, u.name AS user_name, u.role AS user_role, s.shift_date, s.start_time, s.end_time, s.kind, s.all_day, s.leave_hours, s.color, s.created_at, s.updated_at
      FROM shifts s JOIN users u ON u.id = s.user_id
      WHERE s.location_id=? AND s.shift_date BETWEEN ? AND ? AND s.published=1 ORDER BY s.shift_date, s.start_time IS NULL, s.start_time, u.name`).all(locId, start, end);
    const jobsBy = db.prepare(`SELECT j.name FROM shift_jobs sj JOIN jobs j ON j.id = sj.job_id WHERE sj.shift_id=? ORDER BY j.name`);
    const breaksBy = db.prepare(`SELECT start_time, end_time FROM shift_breaks WHERE shift_id=? ORDER BY start_time`);
    // Read/unread per person for this period: has each staffer opened their own
    // schedule since their shifts here last changed? Same eye as the manager grid.
    const lastChangeBy = {}, seenBy = {};
    for (const s of rows) { const ts = s.updated_at || s.created_at; if (ts && (!lastChangeBy[s.user_id] || ts > lastChangeBy[s.user_id])) lastChangeBy[s.user_id] = ts; }
    const userIds = [...new Set(rows.map(s => s.user_id))];
    if (userIds.length) {
      const ph = userIds.map(() => '?').join(',');
      for (const r of db.prepare(`SELECT user_id, MAX(seen_at) AS seen_at FROM schedule_views WHERE user_id IN (${ph}) AND week_start BETWEEN ? AND ? GROUP BY user_id`).all(...userIds, weekStart(start), weekStart(end))) seenBy[r.user_id] = r.seen_at;
    }
    const shifts = rows.map(s => {
      const seen_at = seenBy[s.user_id] || null;
      return { ...s, jobs: jobsBy.all(s.id), breaks: breaksBy.all(s.id), seen_at, schedule_seen: !!seen_at && (!lastChangeBy[s.user_id] || seen_at >= lastChangeBy[s.user_id]) };
    });
    const days = []; for (let d = start; d <= end; d = addDays(d, 1)) days.push(d);
    res.json({ kind, start, end, days, today: localDate(loc.timezone || DEFAULT_TZ), location: { id: loc.id, name: loc.name }, shifts });
  });

// ── Time-off requests (vacation / sick) ─────────────────────────────────────
// Staff submit from My Schedule (Staff app via service key, or the console with a
// JWT); anyone with the 'manage' cap approves/rejects from Messages → Requests.
// Approval writes leave shifts across the range so those days show as vacation /
// sick hours; rejection changes nothing. Both notify the requester. Defined
// BEFORE the JWT gate so the Staff app can reach them with the shared service key.
const svcKeyOrJwt = (req, res, next) => { const key = req.headers['x-service-key'] || req.query.key; if (key && key === SCHED_SERVICE_KEY) return next(); return verifyToken(req, res, next); };
function schedActor(req) {
  const key = req.headers['x-service-key'] || req.query.key;
  if (key && key === SCHED_SERVICE_KEY) {
    const email = String(req.query.as || (req.body && req.body.as) || '').toLowerCase().trim();
    return email ? db.prepare(`SELECT id, name, role, location_id, email FROM users WHERE lower(email)=? AND is_active=1`).get(email) : null;
  }
  if (req.user) return db.prepare(`SELECT id, name, role, location_id, email FROM users WHERE id=?`).get(req.user.id);
  return null;
}
const isValidDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) ? String(s) : null;
const LEAVE_LABEL = { vacation: 'PTO', sick: 'sick leave', leave: 'unpaid time off' };
const LEAVE_REQUEST_KINDS = ['sick', 'leave', 'vacation']; // 'vacation' kept for legacy rows; the form offers sick + leave
const MAX_LEAVE_DAYS = 60;
// Location-scoped leaders to ping when a request lands (all-location leadership
// review from the Requests tab instead, so they aren't pinged per store).
// A manager/lead who works at this store is pinged whether it's their HOME store or
// a store they ALSO work at (staff_locations) — so e.g. a manager based in Cupertino
// who also works Milpitas gets Milpitas requests too.
// Recipients = anyone at this store who EITHER carries the location-scoped `manage`
// cap (Manager / Assistant Manager / Kitchen Manager) OR has a lead job title (Shift
// Lead / Kitchen Lead), since shift leads are tracked by TITLE and their role may not
// carry the manage cap — the owner wants every shift lead pinged for their store.
const isLeadTitle = (t) => /lead/i.test(String(t || ''));
function requestApprovers(locId) {
  if (!locId) return [];
  return db.prepare(`
    SELECT u.id, u.role, COALESCE(sp.job_title,'') AS job_title
    FROM users u LEFT JOIN staff_profiles sp ON sp.user_id=u.id
    WHERE u.is_active=1 AND (
      u.location_id=?
      OR EXISTS (SELECT 1 FROM staff_locations sl WHERE sl.user_id=u.id AND sl.location_id=?)
    )`).all(locId, locId)
    .filter(u => !seesAllLocations(u.role) && (roleHasCap(u.role, 'manage') || isLeadTitle(u.job_title)))
    .map(u => u.id);
}
// The chat group designated as a location's staff channel (chat_groups.location_id),
// so a store's time-off requests are also posted there. Null when none is set.
function locationChatGroup(locId) {
  if (!locId) return null;
  const g = db.prepare(`SELECT id FROM chat_groups WHERE is_active=1 AND location_id=? ORDER BY id LIMIT 1`).get(locId);
  return g ? g.id : null;
}
// Who may REVIEW / APPROVE time-off requests, and for which stores. Mirrors who gets
// pinged (requestApprovers): managers with the `manage` cap AND shift leads matched by
// job title (even without the cap — owner's request) can act on the store(s) they WORK
// at (home + also-works). All-location leadership sees every store. null = not a reviewer.
function leaveReviewer(u) {
  if (!u) return null;
  if (seesAllLocations(u.role)) return { all: true, locs: null };
  const jt = (db.prepare(`SELECT job_title FROM staff_profiles WHERE user_id=?`).get(u.id) || {}).job_title;
  if (!roleHasCap(u.role, 'manage') && !isLeadTitle(jt)) return null;
  const locs = new Set();
  if (u.location_id != null) locs.add(Number(u.location_id));
  for (const r of db.prepare(`SELECT location_id FROM staff_locations WHERE user_id=?`).all(u.id)) locs.add(Number(r.location_id));
  return { all: false, locs: [...locs] };
}
// Org-level people who ALSO get pinged on every time-off request (across all stores),
// on top of the requester's local managers — owner's request (2026-12-06): everyone in
// HR, plus the named admin(s) below. Named (not the whole 'admin' role) so the system /
// IT admins aren't spammed. Both HR and admin carry the 'manage' cap, so they can act.
const EXTRA_APPROVER_ADMINS = ['Dung Nguyen'];
function extraApprovers() {
  const ph = EXTRA_APPROVER_ADMINS.map(() => '?').join(',');
  return db.prepare(`SELECT id FROM users WHERE is_active=1 AND (role='hr'${EXTRA_APPROVER_ADMINS.length ? ` OR (role='admin' AND name IN (${ph}))` : ''})`)
    .all(...EXTRA_APPROVER_ADMINS).map(u => u.id);
}
function leaveDateList(start, end) { const out = []; for (let d = start; d <= end; d = addDays(d, 1)) { out.push(d); if (out.length > 366) break; } return out; }
function fmtRange(a, b) { return a === b ? a : `${a} → ${b}`; }

// Staff: submit a request.
router.post('/leave-requests', svcKeyOrJwt, (req, res) => {
  const u = schedActor(req);
  if (!u) return res.status(401).json({ error: 'Unknown staff member.' });
  const kind = LEAVE_REQUEST_KINDS.includes(req.body.kind) ? req.body.kind : null;
  if (!kind) return res.status(400).json({ error: 'Choose a time-off type.' });
  const start = isValidDate(req.body.start_date);
  const end = isValidDate(req.body.end_date || req.body.start_date);
  if (!start || !end) return res.status(400).json({ error: 'Pick valid start and end dates.' });
  if (end < start) return res.status(400).json({ error: 'The end date is before the start date.' });
  if (leaveDateList(start, end).length > MAX_LEAVE_DAYS) return res.status(400).json({ error: `A single request can span at most ${MAX_LEAVE_DAYS} days.` });
  const allDay = (req.body.all_day === false || req.body.all_day === 0 || req.body.all_day === 'false') ? 0 : 1;
  let hours = null;
  if (!allDay) {
    if (start !== end) return res.status(400).json({ error: 'For a set number of hours, request a single day.' });
    const n = parseFloat(req.body.hours);
    if (!(Number.isFinite(n) && n > 0)) return res.status(400).json({ error: 'Enter the number of hours.' });
    hours = Math.round(n * 100) / 100;
  }
  const reason = (req.body.reason || '').toString().trim().slice(0, 500) || null;
  if (!u.location_id) return res.status(400).json({ error: 'Your account has no home location, so leave can’t be scheduled. Ask a manager.' });
  const r = db.prepare(`INSERT INTO leave_requests (user_id, location_id, kind, start_date, end_date, all_day, hours, reason) VALUES (?,?,?,?,?,?,?,?)`)
    .run(u.id, u.location_id, kind, start, end, allDay, hours, reason);
  const span = allDay ? fmtRange(start, end) : `${start} (${hours}h)`;
  const recipients = new Set([...requestApprovers(u.location_id), ...extraApprovers()]);
  for (const mgr of recipients) {
    try { notify(u.id, mgr, 'Time-off request', `${u.name} requested ${LEAVE_LABEL[kind]} for ${span}. Review it under Messages → Requests.`); } catch { /* */ }
  }
  // Also drop a note in this store's staff channel (if one is designated), so the
  // location's team sees it. Name + type + dates only — no reason (kept private).
  const gid = locationChatGroup(u.location_id);
  if (gid) {
    try { postToGroup({ groupId: gid, senderId: u.id, body: `📅 Time-off request — ${u.name} requested ${LEAVE_LABEL[kind]} for ${span}. Managers/leads: review under Messages → Requests.` }); } catch { /* best-effort */ }
  }
  res.json({ success: true, id: r.lastInsertRowid });
});

// Staff: my own requests (most recent first).
router.get('/leave-requests/mine', svcKeyOrJwt, (req, res) => {
  const u = schedActor(req);
  if (!u) return res.status(401).json({ error: 'Unknown staff member.' });
  const rows = db.prepare(`SELECT lr.*, d.name AS decided_by_name FROM leave_requests lr
    LEFT JOIN users d ON d.id = lr.decided_by WHERE lr.user_id=? ORDER BY lr.created_at DESC LIMIT 100`).all(u.id);
  res.json({ requests: rows });
});

// Approvers: list requests (pending by default), scoped to what they can see.
router.get('/leave-requests', svcKeyOrJwt, (req, res) => {
  const u = schedActor(req);
  if (!u) return res.status(401).json({ error: 'Unknown staff member.' });
  const rev = leaveReviewer(u);
  if (!rev) return res.status(403).json({ error: 'Not allowed to review time-off requests.' });
  const status = ['pending', 'approved', 'rejected', 'all'].includes(req.query.status) ? req.query.status : 'pending';
  const wantLoc = parseInt(req.query.location_id, 10) || 0;
  // Which store(s) are in scope. All-location leadership may narrow to one store (the
  // Schedule tab's Time-off filter); a location reviewer (manager or shift lead) sees
  // the store(s) they WORK at, and may narrow to one of their own.
  let scopeLocs;   // null = every location
  if (rev.all) scopeLocs = wantLoc ? [wantLoc] : null;
  else scopeLocs = (wantLoc && rev.locs.includes(wantLoc)) ? [wantLoc] : rev.locs;
  // works_at=1 (Schedule tab's Time-off panel) widens a store's list to everyone who
  // WORKS there — home store OR an also-works link — not only staff whose home is there.
  const worksAt = req.query.works_at === '1' || req.query.works_at === 'true';
  const inScope = (locs) => {
    const ph = locs.map(() => '?').join(',');
    return worksAt
      ? { pred: `(lr.location_id IN (${ph}) OR EXISTS (SELECT 1 FROM staff_locations sl WHERE sl.user_id=lr.user_id AND sl.location_id IN (${ph})))`, args: [...locs, ...locs] }
      : { pred: `lr.location_id IN (${ph})`, args: [...locs] };
  };
  const where = [], args = [];
  if (status !== 'all') { where.push('lr.status=?'); args.push(status); }
  if (scopeLocs && scopeLocs.length) { const s = inScope(scopeLocs); where.push(s.pred); args.push(...s.args); }
  else if (scopeLocs) { where.push('1=0'); }   // a location reviewer with no store → nothing
  const sql = `SELECT lr.*, u.name AS user_name, u.role AS user_role, l.name AS location_name, d.name AS decided_by_name
    FROM leave_requests lr JOIN users u ON u.id=lr.user_id
    LEFT JOIN locations l ON l.id=lr.location_id LEFT JOIN users d ON d.id=lr.decided_by
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY CASE lr.status WHEN 'pending' THEN 0 ELSE 1 END, lr.created_at DESC LIMIT 300`;
  const requests = db.prepare(sql).all(...args);
  let pending_count;
  if (scopeLocs && scopeLocs.length) { const s = inScope(scopeLocs); pending_count = db.prepare(`SELECT COUNT(*) c FROM leave_requests lr WHERE lr.status='pending' AND ${s.pred}`).get(...s.args).c; }
  else if (scopeLocs) pending_count = 0;
  else pending_count = db.prepare(`SELECT COUNT(*) c FROM leave_requests WHERE status='pending'`).get().c;
  res.json({ requests, pending_count, scope: scopeLocs ? 'location' : 'all' });
});

// Approvers: count of pending requests they can act on (for the Requests badge).
router.get('/leave-requests/pending-count', svcKeyOrJwt, (req, res) => {
  const u = schedActor(req);
  const rev = u && leaveReviewer(u);
  if (!rev) return res.json({ count: 0, can_review: false });
  let count;
  if (rev.all) count = db.prepare(`SELECT COUNT(*) c FROM leave_requests WHERE status='pending'`).get().c;
  else if (!rev.locs.length) count = 0;
  else { const ph = rev.locs.map(() => '?').join(','); count = db.prepare(`SELECT COUNT(*) c FROM leave_requests WHERE status='pending' AND location_id IN (${ph})`).get(...rev.locs).c; }
  res.json({ count, can_review: true });   // can_review drives the Requests tab's visibility client-side
});

// Write leave shifts across a request's date range so the days read as leave hours.
// Existing WORK shifts that day are converted (their scheduled span becomes the
// leave hours); a day with nothing scheduled becomes a full-day (8h) leave.
function applyApprovedLeave(reqRow, deciderId) {
  const locId = reqRow.location_id;
  const insShift = db.prepare(`INSERT INTO shifts (user_id,location_id,shift_date,start_time,end_time,notes,created_by,kind,all_day,leave_hours) VALUES (?,?,?,?,?,?,?,?,?,?)`);
  db.exec('BEGIN');
  try {
    for (const d of leaveDateList(reqRow.start_date, reqRow.end_date)) {
      const works = db.prepare(`SELECT id, start_time, end_time FROM shifts WHERE user_id=? AND location_id=? AND shift_date=? AND kind='work'`).all(reqRow.user_id, locId, d);
      let leaveHours, allDay;
      if (!reqRow.all_day && reqRow.hours) { leaveHours = reqRow.hours; allDay = 0; }
      else if (works.length) { leaveHours = Math.round(works.reduce((n, s) => n + spanHours(s.start_time, s.end_time), 0) * 100) / 100; allDay = 0; }
      else { leaveHours = FULL_DAY_HOURS; allDay = 1; }
      for (const w of works) { db.prepare(`DELETE FROM shift_jobs WHERE shift_id=?`).run(w.id); db.prepare(`DELETE FROM shift_breaks WHERE shift_id=?`).run(w.id); db.prepare(`DELETE FROM shifts WHERE id=?`).run(w.id); }
      db.prepare(`DELETE FROM shifts WHERE user_id=? AND location_id=? AND shift_date=? AND kind IN ('sick','vacation','leave')`).run(reqRow.user_id, locId, d);
      insShift.run(reqRow.user_id, locId, d, null, null, `Approved ${reqRow.kind} request`, deciderId, reqRow.kind, allDay, leaveHours);
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

// Approvers: approve or reject a request.
router.post('/leave-requests/:id/decide', svcKeyOrJwt, (req, res) => {
  const u = schedActor(req);
  if (!u) return res.status(401).json({ error: 'Unknown staff member.' });
  const rev = leaveReviewer(u);
  if (!rev) return res.status(403).json({ error: 'Not allowed to decide time-off requests.' });
  const lr = db.prepare(`SELECT * FROM leave_requests WHERE id=?`).get(req.params.id);
  if (!lr) return res.status(404).json({ error: 'Request not found.' });
  if (!rev.all && !rev.locs.includes(Number(lr.location_id))) return res.status(403).json({ error: 'That request is for another location.' });
  if (lr.status !== 'pending') return res.status(400).json({ error: `This request was already ${lr.status}.` });
  const decision = req.body.decision === 'approve' ? 'approved' : req.body.decision === 'reject' ? 'rejected' : null;
  if (!decision) return res.status(400).json({ error: 'Decision must be approve or reject.' });
  const note = (req.body.note || '').toString().trim().slice(0, 500) || null;
  if (decision === 'approved') {
    try { applyApprovedLeave(lr, u.id); } catch (e) { return res.status(500).json({ error: 'Could not apply the leave to the schedule.' }); }
  }
  db.prepare(`UPDATE leave_requests SET status=?, decided_by=?, decided_at=datetime('now'), decision_note=? WHERE id=?`).run(decision, u.id, note, lr.id);
  const span = lr.all_day ? fmtRange(lr.start_date, lr.end_date) : `${lr.start_date} (${lr.hours}h)`;
  const body = decision === 'approved'
    ? `Your ${LEAVE_LABEL[lr.kind]} request for ${span} was approved — your schedule now shows those ${LEAVE_LABEL[lr.kind]} hours.${note ? ` Note: ${note}` : ''}`
    : `Your ${LEAVE_LABEL[lr.kind]} request for ${span} was not approved. Your schedule is unchanged.${note ? ` Note: ${note}` : ''}`;
  try { notify(u.id, lr.user_id, `Time-off ${decision}`, body); } catch { /* */ }
  auditLog({ user: u }, decision === 'approved' ? 'leave_approve' : 'leave_reject', 'leave_request', lr.id, { kind: lr.kind, start: lr.start_date, end: lr.end_date });
  res.json({ success: true, status: decision });
});

// ── Availability offers ──────────────────────────────────────────────────────
// Staff tell their managers/leads/HR they're FREE to work on day(s) they're not
// normally scheduled (e.g. a Mon–Fri server offering Saturday 9–3). Informational
// only: no approve/reject, writes no shift — a manager then decides whether to
// schedule them. Shares the leave-request auth (svcKeyOrJwt + schedActor) so both
// the Management console and the Staff app can submit.
const isValidTime = (s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(s || '')) ? String(s) : null;
const AVAIL_MAX_BLOCKS = 20;   // per submission
const avail12 = (hhmm) => { const [h, m] = String(hhmm).split(':').map(Number); const ap = h < 12 ? 'a' : 'p'; const h12 = ((h + 11) % 12) + 1; return `${h12}:${String(m).padStart(2, '0')}${ap}`; };
const availDateLabel = (iso) => new Date(iso + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });

// Staff: submit one or more availability blocks (one date + from–to each).
router.post('/availability', svcKeyOrJwt, (req, res) => {
  const u = schedActor(req);
  if (!u) return res.status(401).json({ error: 'Unknown staff member.' });
  // Accept {blocks:[{date,start_time,end_time,note}]} or a single flat block.
  let blocks = Array.isArray(req.body.blocks) ? req.body.blocks : [req.body];
  blocks = blocks.filter(b => b && (b.date || b.avail_date));
  if (!blocks.length) return res.status(400).json({ error: 'Add at least one time you’re available.' });
  if (blocks.length > AVAIL_MAX_BLOCKS) return res.status(400).json({ error: `At most ${AVAIL_MAX_BLOCKS} availability blocks at once.` });
  const today = localDate(locTz(u.location_id));
  const clean = [];
  for (const b of blocks) {
    const date = isValidDate(b.date || b.avail_date);
    const start = isValidTime(b.start_time);
    const end = isValidTime(b.end_time);
    if (!date) return res.status(400).json({ error: 'Pick a valid date for each availability block.' });
    if (date < today) return res.status(400).json({ error: 'Availability can only be for today or a future date.' });
    if (!start || !end) return res.status(400).json({ error: 'Each block needs a valid start and end time.' });
    if (end <= start) return res.status(400).json({ error: 'Each block’s end time must be after its start time.' });
    clean.push({ date, start, end, note: (b.note || '').toString().trim().slice(0, 300) || null });
  }
  const ins = db.prepare(`INSERT INTO availability_offers (user_id, location_id, avail_date, start_time, end_time, note) VALUES (?,?,?,?,?,?)`);
  const ids = [];
  db.exec('BEGIN');
  try { for (const c of clean) ids.push(ins.run(u.id, u.location_id || null, c.date, c.start, c.end, c.note).lastInsertRowid); db.exec('COMMIT'); }
  catch (e) { db.exec('ROLLBACK'); return res.status(500).json({ error: 'Could not save your availability.' }); }
  // Ping the same people who review time off: local managers/leads + all HR + named admin(s).
  const summary = clean.map(c => `${availDateLabel(c.date)} ${avail12(c.start)}–${avail12(c.end)}`).join('; ');
  const recipients = new Set([...requestApprovers(u.location_id), ...extraApprovers()]);
  for (const mgr of recipients) {
    try { notify(u.id, mgr, 'Availability submitted', `${u.name} is available to work extra: ${summary}. It shows on the schedule — a green band in By-staff view and in the staff picker in By-role view.`); } catch { /* */ }
  }
  res.json({ success: true, count: ids.length, ids });
});

// Staff: my own upcoming availability (active, today onward).
router.get('/availability/mine', svcKeyOrJwt, (req, res) => {
  const u = schedActor(req);
  if (!u) return res.status(401).json({ error: 'Unknown staff member.' });
  const today = localDate(locTz(u.location_id));
  const rows = db.prepare(`SELECT id, avail_date, start_time, end_time, note, status, created_at
    FROM availability_offers WHERE user_id=? AND status='active' AND avail_date >= ?
    ORDER BY avail_date, start_time LIMIT 200`).all(u.id, today);
  res.json({ availability: rows });
});

// Staff: withdraw one of my own offers.
router.post('/availability/:id/withdraw', svcKeyOrJwt, (req, res) => {
  const u = schedActor(req);
  if (!u) return res.status(401).json({ error: 'Unknown staff member.' });
  const row = db.prepare(`SELECT * FROM availability_offers WHERE id=?`).get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Not found.' });
  if (Number(row.user_id) !== Number(u.id)) return res.status(403).json({ error: 'That’s not your availability.' });
  if (row.status !== 'active') return res.json({ success: true });   // already withdrawn — idempotent
  db.prepare(`UPDATE availability_offers SET status='withdrawn' WHERE id=?`).run(row.id);
  res.json({ success: true });
});

router.use(verifyToken);

const ownsLocation = (req, locId) => userCanAccessLocation(req, locId);
const COMPLEXITY = ['low', 'medium', 'high'];

// Local-date ISO (YYYY-MM-DD) — avoids the UTC shift that toISOString() causes
// in negative-offset timezones (e.g. US Pacific).
function fmtLocal(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
// Saturday (ISO) of the work week containing `dateStr` (defaults to today).
// The work week runs Saturday → Friday.
function weekStart(dateStr) {
  const d = dateStr ? new Date(dateStr + 'T00:00:00') : new Date();
  if (isNaN(d)) return weekStart(null);
  const day = (d.getDay() + 1) % 7; // 0 = Saturday (getDay: Sun=0..Sat=6)
  d.setDate(d.getDate() - day);
  return fmtLocal(d);
}
function addDays(iso, n) { const d = new Date(iso + 'T00:00:00'); d.setDate(d.getDate() + n); return fmtLocal(d); }

// Record that a staff member opened their OWN schedule — one upsert per work week
// covered by [start,end]. Feeds the read/unread eye on the manager's schedule grid.
const _seenUpsert = db.prepare(`INSERT INTO schedule_views (user_id, week_start, seen_at) VALUES (?,?,datetime('now'))
  ON CONFLICT(user_id, week_start) DO UPDATE SET seen_at=datetime('now')`);
function markScheduleSeen(userId, start, end) {
  try {
    let w = weekStart(start); const last = weekStart(end);
    for (let guard = 0; guard < 8; guard++) { _seenUpsert.run(userId, w); if (w >= last) break; w = addDays(w, 7); }
  } catch { /* seen-tracking is best-effort, never block the schedule */ }
}

// ── Job/task catalog ─────────────────────────────────────────────────────────
router.get('/jobs', requireRole(ROLES.MANAGE), (req, res) => {
  const activeOnly = req.query.active === '1';
  res.json(db.prepare(`SELECT * FROM jobs ${activeOnly ? 'WHERE is_active=1' : ''}
    ORDER BY department, code, name`).all());
});

const JOB_KINDS = ['standard', 'specific'];
const JOB_FIELDS = ['code', 'name', 'description', 'department', 'complexity', 'est_minutes', 'notes', 'kind'];
// Managers can grow the shared catalog too, not just owner/admin.
router.post('/jobs', requireRole(ROLES.MANAGE), (req, res) => {
  const name = (req.body.name || '').toString().trim();
  if (!name) return res.status(400).json({ error: 'Job name is required.' });
  const code = (req.body.code || '').toString().trim() || null;
  if (code && db.prepare(`SELECT id FROM jobs WHERE code=?`).get(code)) return res.status(409).json({ error: 'That Job ID is already in use.' });
  const complexity = COMPLEXITY.includes(req.body.complexity) ? req.body.complexity : 'medium';
  const kind = JOB_KINDS.includes(req.body.kind) ? req.body.kind : 'standard';
  const estNum = req.body.est_minutes === '' || req.body.est_minutes == null ? null : parseInt(req.body.est_minutes, 10);
  // A day task (specific) must carry an estimate so the manager can plan when to assign it.
  if (kind === 'specific' && (!Number.isFinite(estNum) || estNum <= 0)) {
    return res.status(400).json({ error: 'Estimated minutes is required for a task (a positive number).' });
  }
  const r = db.prepare(`INSERT INTO jobs (code,name,description,department,complexity,est_minutes,notes,kind) VALUES (?,?,?,?,?,?,?,?)`)
    .run(code, name, req.body.description || null, req.body.department || null, complexity,
      estNum, req.body.notes || null, kind);
  auditLog(req, 'job_create', 'job', r.lastInsertRowid, { name, code, kind });
  res.json({ success: true, id: r.lastInsertRowid });
});

router.put('/jobs/:id', requireRole(ROLES.MANAGE), (req, res) => {
  const job = db.prepare(`SELECT * FROM jobs WHERE id=?`).get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found.' });
  if (req.body.code !== undefined && req.body.code !== job.code) {
    const dup = db.prepare(`SELECT id FROM jobs WHERE code=? AND id<>?`).get(req.body.code, job.id);
    if (dup) return res.status(409).json({ error: 'That Job ID is already in use.' });
  }
  // Keep the "task has an estimate" invariant: don't let an edit leave a specific task without one.
  const resultKind = req.body.kind !== undefined && JOB_KINDS.includes(req.body.kind) ? req.body.kind : job.kind;
  if (resultKind === 'specific') {
    const estIn = req.body.est_minutes;
    const estNum = estIn === undefined ? job.est_minutes : (estIn === '' || estIn == null ? null : parseInt(estIn, 10));
    if (!Number.isFinite(estNum) || estNum <= 0) return res.status(400).json({ error: 'Estimated minutes is required for a task (a positive number).' });
  }
  const fields = [], vals = [];
  JOB_FIELDS.forEach(k => {
    if (req.body[k] === undefined) return;
    if (k === 'complexity' && !COMPLEXITY.includes(req.body[k])) return;
    if (k === 'kind' && !JOB_KINDS.includes(req.body[k])) return;
    if (k === 'est_minutes') { fields.push('est_minutes=?'); vals.push(req.body[k] === '' || req.body[k] == null ? null : parseInt(req.body[k], 10)); return; }
    fields.push(`${k}=?`); vals.push(req.body[k] === '' ? null : req.body[k]);
  });
  if (req.body.is_active !== undefined) { fields.push('is_active=?'); vals.push(req.body.is_active ? 1 : 0); }
  if (!fields.length) return res.status(400).json({ error: 'Nothing to update.' });
  vals.push(job.id);
  db.prepare(`UPDATE jobs SET ${fields.join(',')} WHERE id=?`).run(...vals);
  auditLog(req, 'job_update', 'job', job.id, { name: job.name });
  res.json({ success: true });
});

// Soft-delete (retire) a job so historical shift assignments stay intact.
router.delete('/jobs/:id', requireRole(ROLES.MANAGE), (req, res) => {
  const job = db.prepare(`SELECT * FROM jobs WHERE id=?`).get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found.' });
  db.prepare(`UPDATE jobs SET is_active=0 WHERE id=?`).run(job.id);
  auditLog(req, 'job_retire', 'job', job.id, { name: job.name });
  res.json({ success: true });
});

// ── Day tasks — assign specific tasks to that day's working staff ────────────
// The Assigned-to dropdown lists only the staff scheduled that day at this location (owner request,
// 2026-11-28 — reverted the temporary all-staff mode). Flip this to `true` to list ALL active staff
// at the location again, even those with no shift that day. Governs both the GET candidate list and
// the PUT check (an unscheduled staffer is rejected while this is false).
const DAYTASK_ASSIGN_ALL_STAFF = false;
// All active staff at a location — home staff plus anyone who can cover it (staff_locations).
function locationStaff(locId) {
  return db.prepare(`SELECT DISTINCT u.id, u.name, u.role FROM users u
    LEFT JOIN staff_locations sl ON sl.user_id=u.id AND sl.location_id=?
    WHERE u.is_active=1 AND (u.location_id=? OR sl.location_id IS NOT NULL) ORDER BY u.name`).all(locId, locId);
}
function isLocationStaff(uid, locId) {
  return !!db.prepare(`SELECT 1 FROM users u LEFT JOIN staff_locations sl ON sl.user_id=u.id AND sl.location_id=?
    WHERE u.id=? AND u.is_active=1 AND (u.location_id=? OR sl.location_id IS NOT NULL)`).get(locId, uid, locId);
}
router.get('/day-tasks', requireRole(ROLES.MANAGE), (req, res) => {
  const locId = parseInt(req.query.location_id, 10);
  if (!locId) return res.status(400).json({ error: 'location_id is required.' });
  if (!ownsLocation(req, locId)) return res.status(403).json({ error: 'Not your location.' });
  const loc = db.prepare(`SELECT id, name FROM locations WHERE id=?`).get(locId);
  if (!loc) return res.status(404).json({ error: 'Location not found.' });
  const tz = locTz(locId);
  const today = localDate(tz);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : today;
  // Each working person's shift hours + breaks that day, so the manager can pick a
  // task time inside their hours but not during a break.
  const shiftRows = db.prepare(`SELECT u.id, u.name, u.role, s.id AS shift_id, s.start_time, s.end_time
    FROM shifts s JOIN users u ON u.id=s.user_id
    WHERE s.location_id=? AND s.shift_date=? AND s.kind='work' ORDER BY u.name, s.start_time`).all(locId, date);
  const breaksForShift = db.prepare(`SELECT start_time, end_time FROM shift_breaks WHERE shift_id=? ORDER BY start_time`);
  const workingBy = {};
  for (const r of shiftRows) {
    const w = workingBy[r.id] || (workingBy[r.id] = { id: r.id, name: r.name, role: r.role, hours: [], breaks: [] });
    w.hours.push({ start_time: r.start_time, end_time: r.end_time });
    for (const b of breaksForShift.all(r.shift_id)) w.breaks.push(b);
  }
  const working = Object.values(workingBy).map(w => ({
    ...w,
    breaks: w.breaks.sort((a, b) => a.start_time < b.start_time ? -1 : 1),
    start_time: w.hours.reduce((a, h) => a < h.start_time ? a : h.start_time, w.hours[0].start_time),
    end_time: w.hours.reduce((a, h) => a > h.end_time ? a : h.end_time, w.hours[0].end_time),
  }));
  const tasks = db.prepare(`
    SELECT j.id AS job_id, j.code, j.name, j.description, j.department, j.complexity, j.est_minutes,
           ta.id AS assignment_id, ta.user_id, ta.task_time, ta.done, ta.started_at, ta.done_at,
           ta.verified, ta.verified_at, vu.name AS verified_by_name,
           (SELECT COUNT(*) FROM task_photos tp WHERE tp.task_id=ta.id) AS photo_count,
           (SELECT COUNT(*) FROM task_comments tc WHERE tc.task_id=ta.id) AS comment_count, u.name AS assignee_name
    FROM location_tasks lt
    JOIN jobs j ON j.id = lt.job_id
    LEFT JOIN task_assignments ta ON ta.job_id=j.id AND ta.location_id=lt.location_id AND ta.task_date=?
    LEFT JOIN users u ON u.id=ta.user_id
    LEFT JOIN users vu ON vu.id=ta.verified_by
    WHERE lt.location_id=? AND j.kind='specific' AND j.is_active=1
    ORDER BY (j.code IS NULL OR j.code='') , j.code, j.department, j.name`).all(date, locId).map(t => ({ ...t, verified: !!t.verified, photo_count: t.photo_count || 0, comment_count: t.comment_count || 0, has_photo: (t.photo_count || 0) > 0 }));
  const assigned = tasks.filter(t => t.user_id).length;
  const doneCount = tasks.filter(t => t.done).length;
  const verifiedCount = tasks.filter(t => t.verified).length;
  // Assignee candidates for the "Assigned to" dropdown. All-staff mode (temp) merges every active
  // location staffer with the scheduled ones (who keep their hours for the time picker); otherwise
  // it's exactly the scheduled staff — the original behavior.
  let assignees;
  if (DAYTASK_ASSIGN_ALL_STAFF) {
    const byId = {}; working.forEach(w => { byId[w.id] = w; });
    assignees = locationStaff(locId).map(u => byId[u.id]
      ? { ...byId[u.id], scheduled: true }
      : { id: u.id, name: u.name, role: u.role, scheduled: false, hours: [], breaks: [] });
  } else {
    assignees = working.map(w => ({ ...w, scheduled: true }));
  }
  res.json({ location: loc, date, today, timezone: tz, working, assignees, all_staff_mode: DAYTASK_ASSIGN_ALL_STAFF, tasks, summary: { total: tasks.length, assigned, unassigned: tasks.length - assigned, done: doneCount, verified: verifiedCount } });
});

// Assign / unassign / complete a specific task for a location + date.
router.put('/day-tasks', requireRole(ROLES.MANAGE), (req, res) => {
  const locId = parseInt(req.body.location_id, 10);
  const jobId = parseInt(req.body.job_id, 10);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(req.body.date || '') ? req.body.date : null;
  if (!locId || !jobId || !date) return res.status(400).json({ error: 'location_id, job_id and date are required.' });
  if (!ownsLocation(req, locId)) return res.status(403).json({ error: 'Not your location.' });
  const job = db.prepare(`SELECT id, name, kind, est_minutes FROM jobs WHERE id=? AND is_active=1`).get(jobId);
  if (!job || job.kind !== 'specific') return res.status(400).json({ error: 'That is not an assignable day task.' });
  if (!db.prepare(`SELECT 1 FROM location_tasks WHERE location_id=? AND job_id=?`).get(locId, jobId)) {
    return res.status(400).json({ error: "That task isn't on this location's list." });
  }
  const hasUser = Object.prototype.hasOwnProperty.call(req.body, 'user_id');
  const userId = hasUser ? (req.body.user_id ? parseInt(req.body.user_id, 10) : null) : undefined;
  const breaksForShift = db.prepare(`SELECT start_time, end_time FROM shift_breaks WHERE shift_id=? ORDER BY start_time`);
  const shiftsFor = (uid) => {
    const rows = db.prepare(`SELECT id, start_time, end_time FROM shifts WHERE user_id=? AND location_id=? AND shift_date=? AND kind='work'`).all(uid, locId, date);
    rows.forEach(s => { s.breaks = breaksForShift.all(s.id); });
    return rows;
  };
  if (hasUser && userId && !shiftsFor(userId).length) {
    // All-staff mode: allow any active staffer at this location even with no shift today.
    if (DAYTASK_ASSIGN_ALL_STAFF) {
      if (!isLocationStaff(userId, locId)) return res.status(400).json({ error: 'Pick an active staff member at this location.' });
    } else {
      return res.status(400).json({ error: 'Assign the task to someone working that day.' });
    }
  }
  const hasTime = Object.prototype.hasOwnProperty.call(req.body, 'time');
  let time = undefined;
  if (hasTime) {
    time = req.body.time ? String(req.body.time).trim() : null;
    if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return res.status(400).json({ error: 'Time must be HH:MM (24-hour).' });
  }
  const done = req.body.done !== undefined ? (req.body.done ? 1 : 0) : null;
  const existing = db.prepare(`SELECT id, user_id, task_time, done FROM task_assignments WHERE location_id=? AND task_date=? AND job_id=?`).get(locId, date, jobId);
  const nu = hasUser ? userId : (existing ? existing.user_id : null);
  let nt = hasTime ? time : (existing ? existing.task_time : null);
  if (!nu) nt = null; // an unassigned task has no owner, so it has no scheduled time either
  // A task time must fall inside one of the assignee's shifts that day, and not during a break —
  // but only when they actually have a shift. In all-staff mode an unscheduled assignee has no hours,
  // so any valid HH:MM is accepted (the manager sets when it should start).
  if (nt) {
    if (!nu) return res.status(400).json({ error: 'Assign the task to someone before setting a time.' });
    const spans = shiftsFor(nu);
    const inHours = spans.length === 0 || spans.some(s => nt >= s.start_time && nt <= s.end_time
      && !s.breaks.some(b => nt >= b.start_time && nt < b.end_time));
    if (!inHours) {
      if (hasTime) {
        const hrs = spans.map(s => {
          const br = s.breaks.map(b => `${b.start_time}–${b.end_time}`).join(', ');
          return `${s.start_time}–${s.end_time}${br ? ` excl. break ${br}` : ''}`;
        }).join(', ');
        return res.status(400).json({ error: `Pick a time within the staff's working hours (${hrs}).` });
      }
      nt = null; // reassigned to someone whose hours don't cover the old time — drop it
    }
  }
  // Two day tasks for the same person must not overlap in time.
  if (nt && nu) {
    const dur = taskDuration(job.est_minutes);
    const s0 = toMin(nt), e0 = s0 + dur;
    const others = db.prepare(`SELECT j.name, ta.task_time, j.est_minutes FROM task_assignments ta
      JOIN jobs j ON j.id = ta.job_id
      WHERE ta.location_id=? AND ta.task_date=? AND ta.user_id=? AND ta.job_id<>? AND ta.task_time IS NOT NULL`).all(locId, date, nu, jobId);
    for (const o of others) {
      const os = toMin(o.task_time), oe = os + taskDuration(o.est_minutes);
      if (s0 < oe && os < e0) return res.status(400).json({ error: `That overlaps “${o.name}” at ${o.task_time}. Pick a free time.` });
    }
  }
  if (!nu) {
    // Unassigned ⇒ no assignment at all. Delete the row so nothing is left behind:
    // a done flag or time on a task with no owner is meaningless (and would show a
    // stale "done" tick on the board).
    if (existing) db.prepare(`DELETE FROM task_assignments WHERE id=?`).run(existing.id);
  } else if (existing) {
    const nd = done !== null ? done : existing.done;
    const userChanged = String(existing.user_id) !== String(nu);
    // A reopened (done→0) or reassigned task loses any prior manager verification — it must be re-reviewed.
    const clearVerify = (nd === 0) || userChanged;
    // A new time or new assignee needs a fresh start-reminder.
    const clearRemind = userChanged || (String(nt || '') !== String(existing.task_time || ''));
    db.prepare(`UPDATE task_assignments SET user_id=?, task_time=?, done=?${clearVerify ? ', verified=0, verified_by=NULL, verified_at=NULL' : ''}${clearRemind ? ', reminded_at=NULL' : ''}, updated_at=datetime('now') WHERE id=?`).run(nu, nt, nd, existing.id);
  } else {
    db.prepare(`INSERT INTO task_assignments (location_id, task_date, job_id, user_id, task_time, done, created_by, created_at) VALUES (?,?,?,?,?,?,?,datetime('now'))`)
      .run(locId, date, jobId, nu, nt, done || 0, req.user.id);
  }
  auditLog(req, 'day_task_assign', 'job', jobId, { location_id: locId, date, user_id: hasUser ? userId : undefined, time: hasTime ? time : undefined, done });
  // Notify the assignee when a task is newly assigned or handed to someone else.
  if (nu && (!existing || existing.user_id !== nu)) {
    notify(req.user.id, nu, 'New task assigned',
      `You've been assigned "${job.name}"${nt ? ` at ${nt}` : ''} on ${date}.`);
  }
  res.json({ success: true });
});

// Reschedule an assigned day task from one date to another — so a manager can set up a task for a
// future day (e.g. plan the week ahead). Moving carries the assignee + time (dropping the time if it
// no longer fits the new day's shift) and resets any progress/verification, since it's a fresh
// occurrence. The task then shows on that staffer's My Tasks on the new day.
router.put('/day-tasks/reschedule', requireRole(ROLES.MANAGE), (req, res) => {
  const locId = parseInt(req.body.location_id, 10);
  const jobId = parseInt(req.body.job_id, 10);
  const fromDate = /^\d{4}-\d{2}-\d{2}$/.test(req.body.from_date || '') ? req.body.from_date : null;
  const toDate = /^\d{4}-\d{2}-\d{2}$/.test(req.body.to_date || '') ? req.body.to_date : null;
  if (!locId || !jobId || !fromDate || !toDate) return res.status(400).json({ error: 'location_id, job_id, from_date and to_date are required.' });
  if (!ownsLocation(req, locId)) return res.status(403).json({ error: 'Not your location.' });
  const job = db.prepare(`SELECT id, name, kind FROM jobs WHERE id=? AND is_active=1`).get(jobId);
  if (!job || job.kind !== 'specific') return res.status(400).json({ error: 'That is not an assignable day task.' });
  if (!db.prepare(`SELECT 1 FROM location_tasks WHERE location_id=? AND job_id=?`).get(locId, jobId)) {
    return res.status(400).json({ error: "That task isn't on this location's list." });
  }
  const today = localDate(locTz(locId));
  if (toDate < today) return res.status(400).json({ error: 'Pick today or a future date.' });
  const existing = db.prepare(`SELECT id, user_id, task_time FROM task_assignments WHERE location_id=? AND task_date=? AND job_id=?`).get(locId, fromDate, jobId);
  if (!existing || !existing.user_id) return res.status(400).json({ error: 'Assign the task to someone before scheduling a date.' });
  if (toDate === fromDate) return res.json({ success: true, to_date: toDate, time: existing.task_time, time_cleared: false });
  if (db.prepare(`SELECT 1 FROM task_assignments WHERE location_id=? AND task_date=? AND job_id=?`).get(locId, toDate, jobId)) {
    return res.status(400).json({ error: `“${job.name}” is already on the list for ${toDate}.` });
  }
  // Keep the time only if it still falls inside the assignee's shift on the NEW day (an unscheduled
  // staffer that day has no hours to check, so any time stands); otherwise drop it to re-pick there.
  let time = existing.task_time;
  const hadTime = !!time;
  if (time) {
    const breaksForShift = db.prepare(`SELECT start_time, end_time FROM shift_breaks WHERE shift_id=? ORDER BY start_time`);
    const spans = db.prepare(`SELECT id, start_time, end_time FROM shifts WHERE user_id=? AND location_id=? AND shift_date=? AND kind='work'`).all(existing.user_id, locId, toDate);
    spans.forEach(s => { s.breaks = breaksForShift.all(s.id); });
    const fits = spans.length === 0 || spans.some(s => time >= s.start_time && time <= s.end_time
      && !s.breaks.some(b => time >= b.start_time && time < b.end_time));
    if (!fits) time = null;
  }
  db.prepare(`UPDATE task_assignments SET task_date=?, task_time=?, done=0, started_at=NULL, done_at=NULL,
      verified=0, verified_by=NULL, verified_at=NULL, reminded_at=NULL, updated_at=datetime('now') WHERE id=?`)
    .run(toDate, time, existing.id);
  auditLog(req, 'day_task_reschedule', 'job', jobId, { location_id: locId, from_date: fromDate, to_date: toDate, user_id: existing.user_id, time });
  try { notify(req.user.id, existing.user_id, 'Task rescheduled', `"${job.name}" is now scheduled for ${toDate}${time ? ` at ${time}` : ''}.`); } catch { /* best-effort */ }
  res.json({ success: true, to_date: toDate, time, time_cleared: hadTime && !time });
});

// Manager / shift-lead VERIFICATION: after staff mark a day task Done, a manager reviews and confirms
// it. A task must be assigned AND done before it can be verified; un-verifying is always allowed.
router.post('/day-tasks/verify', requireRole(ROLES.MANAGE), (req, res) => {
  const locId = parseInt(req.body.location_id, 10);
  const jobId = parseInt(req.body.job_id, 10);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(req.body.date || '') ? req.body.date : null;
  if (!locId || !jobId || !date) return res.status(400).json({ error: 'location_id, job_id and date are required.' });
  if (!ownsLocation(req, locId)) return res.status(403).json({ error: 'Not your location.' });
  const verified = req.body.verified === undefined ? 1 : (req.body.verified ? 1 : 0);
  const ta = db.prepare(`SELECT id, user_id, done FROM task_assignments WHERE location_id=? AND task_date=? AND job_id=?`).get(locId, date, jobId);
  if (!ta || !ta.user_id) return res.status(400).json({ error: 'Assign the task first.' });
  if (verified && !ta.done) return res.status(400).json({ error: 'Staff must mark the task Done before you can verify it.' });
  if (verified) db.prepare(`UPDATE task_assignments SET verified=1, verified_by=?, verified_at=datetime('now'), updated_at=datetime('now') WHERE id=?`).run(req.user.id, ta.id);
  else db.prepare(`UPDATE task_assignments SET verified=0, verified_by=NULL, verified_at=NULL, updated_at=datetime('now') WHERE id=?`).run(ta.id);
  auditLog(req, verified ? 'day_task_verify' : 'day_task_unverify', 'job', jobId, { location_id: locId, date });
  res.json({ success: true, verified: !!verified });
});

// ── Per-location task lists — which specific tasks apply at a location ────────
// The full specific-task catalog with an `enabled` flag for this location.
router.get('/location-tasks', requireRole(ROLES.MANAGE), (req, res) => {
  const locId = parseInt(req.query.location_id, 10);
  if (!locId) return res.status(400).json({ error: 'location_id is required.' });
  if (!ownsLocation(req, locId)) return res.status(403).json({ error: 'Not your location.' });
  const loc = db.prepare(`SELECT id, name FROM locations WHERE id=?`).get(locId);
  if (!loc) return res.status(404).json({ error: 'Location not found.' });
  const catalog = db.prepare(`
    SELECT j.id AS job_id, j.code, j.name, j.description, j.department, j.complexity, j.est_minutes,
           CASE WHEN lt.job_id IS NULL THEN 0 ELSE 1 END AS enabled
    FROM jobs j
    LEFT JOIN location_tasks lt ON lt.job_id=j.id AND lt.location_id=?
    WHERE j.kind='specific' AND j.is_active=1
    ORDER BY enabled DESC, (j.code IS NULL OR j.code=''), j.code, j.name`).all(locId);
  res.json({ location: loc, catalog, enabled: catalog.filter(t => t.enabled).length });
});

// Add or remove a specific task from a location's list.
router.put('/location-tasks', requireRole(ROLES.MANAGE), (req, res) => {
  const locId = parseInt(req.body.location_id, 10);
  const jobId = parseInt(req.body.job_id, 10);
  if (!locId || !jobId) return res.status(400).json({ error: 'location_id and job_id are required.' });
  if (!ownsLocation(req, locId)) return res.status(403).json({ error: 'Not your location.' });
  const job = db.prepare(`SELECT id, kind FROM jobs WHERE id=? AND is_active=1`).get(jobId);
  if (!job || job.kind !== 'specific') return res.status(400).json({ error: 'That is not a specific task.' });
  const enabled = req.body.enabled === true || req.body.enabled === 1 || req.body.enabled === 'true';
  if (enabled) {
    db.prepare(`INSERT OR IGNORE INTO location_tasks (location_id, job_id, created_by) VALUES (?,?,?)`).run(locId, jobId, req.user.id);
  } else {
    db.prepare(`DELETE FROM location_tasks WHERE location_id=? AND job_id=?`).run(locId, jobId);
  }
  auditLog(req, enabled ? 'location_task_add' : 'location_task_remove', 'job', jobId, { location_id: locId });
  res.json({ success: true });
});

// ── Weekly schedule ──────────────────────────────────────────────────────────
// Staff schedulable at a location: home location OR an "also works at" location.
// Any shift-scheduled role (manager/support/driver and all job-title positions —
// i.e. everyone whose scope isn't "all locations").
function locationStaff(locId) {
  const roles = ROLES.SCHEDULED;
  const ph = roles.map(() => '?').join(',');
  return db.prepare(`
    SELECT DISTINCT u.id, u.name, u.role, u.location_id AS home_location_id, u.hourly_rate, sp.job_title
    FROM users u
    LEFT JOIN staff_locations sl ON sl.user_id = u.id
    LEFT JOIN staff_profiles sp ON sp.user_id = u.id
    WHERE u.is_active=1 AND u.role IN (${ph})
      AND (u.location_id = ? OR sl.location_id = ?)
    ORDER BY u.name
  `).all(...roles, locId, locId);
}
function shiftsForUsers(userIds, weekStartIso, { publishedOnly = false } = {}) {
  if (!userIds.length) return {};
  const end = addDays(weekStartIso, 6);
  const ph = userIds.map(() => '?').join(',');
  const rows = db.prepare(`
    SELECT s.*, l.name AS location_name
    FROM shifts s JOIN locations l ON l.id = s.location_id
    WHERE s.user_id IN (${ph}) AND s.shift_date BETWEEN ? AND ?${publishedOnly ? ' AND s.published=1' : ''}
    ORDER BY s.shift_date, s.start_time
  `).all(...userIds, weekStartIso, end);
  const jobsBy = db.prepare(`SELECT sj.shift_id, j.id, j.code, j.name, j.complexity, j.department, j.description, j.est_minutes
    FROM shift_jobs sj JOIN jobs j ON j.id = sj.job_id WHERE sj.shift_id = ?`);
  const breaksBy = db.prepare(`SELECT id, start_time, end_time, label FROM shift_breaks WHERE shift_id=? ORDER BY start_time`);
  // Specific day-tasks assigned to this person for the shift's date + location.
  const tasksBy = db.prepare(`SELECT j.id, j.code, j.name, j.complexity, j.description, j.est_minutes, ta.task_time, ta.done
    FROM task_assignments ta JOIN jobs j ON j.id = ta.job_id
    WHERE ta.user_id = ? AND ta.task_date = ? AND ta.location_id = ? ORDER BY ta.task_time IS NULL, ta.task_time, j.name`);
  const byUser = {};
  for (const s of rows) {
    s.jobs = jobsBy.all(s.id);
    s.breaks = breaksBy.all(s.id);
    s.tasks = tasksBy.all(s.user_id, s.shift_date, s.location_id);
    (byUser[s.user_id] = byUser[s.user_id] || []).push(s);
  }
  return byUser;
}
// Active availability offers for a set of users within a week (Sat..Fri), keyed by
// user_id — attached to the week grid so managers see who offered extra hours.
function availabilityForUsers(userIds, weekStartIso) {
  if (!userIds.length) return {};
  const end = addDays(weekStartIso, 6);
  const ph = userIds.map(() => '?').join(',');
  const rows = db.prepare(`SELECT id, user_id, avail_date, start_time, end_time, note
    FROM availability_offers WHERE status='active' AND user_id IN (${ph}) AND avail_date BETWEEN ? AND ?
    ORDER BY avail_date, start_time`).all(...userIds, weekStartIso, end);
  const by = {};
  for (const r of rows) (by[r.user_id] = by[r.user_id] || []).push(r);
  return by;
}

router.get('/week', requireRole(ROLES.MANAGE), (req, res) => {
  const locId = parseInt(req.query.location_id, 10);
  if (!locId) return res.status(400).json({ error: 'location_id is required.' });
  if (!ownsLocation(req, locId)) return res.status(403).json({ error: 'Not your location.' });
  const loc = db.prepare(`SELECT id, name, timezone, COALESCE(auto_roll_schedule,0) AS auto_roll_schedule FROM locations WHERE id=?`).get(locId);
  if (!loc) return res.status(404).json({ error: 'Location not found.' });
  loc.auto_roll_schedule = !!loc.auto_roll_schedule;
  const ws = weekStart(req.query.week);
  const staff = locationStaff(locId);
  const byUser = shiftsForUsers(staff.map(s => s.id), ws);
  const availBy = availabilityForUsers(staff.map(s => s.id), ws);
  const days = Array.from({ length: 7 }, (_, i) => addDays(ws, i));
  // Read/unread: has each staffer opened THEIR schedule for this week since it last
  // changed? seen_at (their last view of this week) vs the newest shift that week.
  const seenBy = {};
  if (staff.length) {
    const ph = staff.map(() => '?').join(',');
    for (const r of db.prepare(`SELECT user_id, seen_at FROM schedule_views WHERE week_start=? AND user_id IN (${ph})`).all(ws, ...staff.map(s => s.id))) seenBy[r.user_id] = r.seen_at;
  }
  // Draft vs live counts for this location-week — drive the grid's "N unpublished · Publish"
  // banner and, once everything is live, the "Published · Unpublish" line.
  const unpublished = db.prepare(`SELECT COUNT(*) c FROM shifts WHERE location_id=? AND shift_date BETWEEN ? AND ? AND published=0`).get(locId, ws, addDays(ws, 6)).c;
  const publishedWork = db.prepare(`SELECT COUNT(*) c FROM shifts WHERE location_id=? AND shift_date BETWEEN ? AND ? AND kind='work' AND published=1`).get(locId, ws, addDays(ws, 6)).c;
  res.json({
    location: loc,
    week_start: ws,
    days,
    today: localDate(loc.timezone || DEFAULT_TZ), // location-local "today" for the grid highlight
    timezone: loc.timezone || DEFAULT_TZ,
    unpublished_count: unpublished,
    published_count: publishedWork,
    staff: staff.map(s => {
      const shifts = byUser[s.id] || [];
      const lastChange = shifts.reduce((mx, x) => { const ts = x.updated_at || x.created_at; return ts && ts > mx ? ts : mx; }, '');
      const seen_at = seenBy[s.id] || null;
      return { ...s, shifts, availability: availBy[s.id] || [], seen_at, has_schedule: shifts.length > 0, schedule_seen: !!seen_at && (!lastChange || seen_at >= lastChange) };
    }),
  });
});

// Publish a location-week — flip ALL its draft shifts to live so staff finally see them in
// My Schedule / the Staff app / the Shift Board. Bumps updated_at so each affected staffer's
// read/unread eye shows "new", and sends each one a single in-app notice (no SMS — owner's
// choice). Idempotent: nothing to do when the week has no drafts.
router.post('/publish', requireRole(ROLES.MANAGE), (req, res) => {
  const locId = parseInt(req.body.location_id, 10);
  if (!locId) return res.status(400).json({ error: 'location_id is required.' });
  if (!ownsLocation(req, locId)) return res.status(403).json({ error: 'Not your location.' });
  const ws = weekStart(req.body.week);
  const we = addDays(ws, 6);
  const drafts = db.prepare(`SELECT id, user_id FROM shifts WHERE location_id=? AND shift_date BETWEEN ? AND ? AND published=0`).all(locId, ws, we);
  if (!drafts.length) return res.json({ success: true, published: 0, staff: 0 });
  db.prepare(`UPDATE shifts SET published=1, updated_at=datetime('now') WHERE location_id=? AND shift_date BETWEEN ? AND ? AND published=0`).run(locId, ws, we);
  const loc = db.prepare(`SELECT name FROM locations WHERE id=?`).get(locId) || {};
  const locName = String(loc.name || '').replace(/^Ph[oở]\s*H[aà]\s*N[oộ]i\s*[—–-]\s*/i, '').trim() || loc.name || 'your location';
  const wl = (iso) => new Date(iso + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const label = `${wl(ws)}–${wl(we)}`;
  const users = [...new Set(drafts.map(d => d.user_id))];
  for (const uid of users) { try { notify(req.user.id, uid, 'Schedule posted', `Your schedule for ${label} at ${locName} is now posted — check My Schedule.`); } catch { /* best-effort */ } }
  auditLog(req, 'schedule_publish', 'location', locId, { week: ws, shifts: drafts.length, staff: users.length });
  res.json({ success: true, published: drafts.length, staff: users.length });
});

// Unpublish a location-week — pull it back to drafts so staff stop seeing it (a manager wants to
// rework an already-posted week). Flips published WORK shifts back to 0; approved LEAVE stays
// visible. Silent — no staff notice (the manager is retracting, and will republish). The grid
// then shows those shifts as drafts again with the Publish banner.
router.post('/unpublish', requireRole(ROLES.MANAGE), (req, res) => {
  const locId = parseInt(req.body.location_id, 10);
  if (!locId) return res.status(400).json({ error: 'location_id is required.' });
  if (!ownsLocation(req, locId)) return res.status(403).json({ error: 'Not your location.' });
  const ws = weekStart(req.body.week);
  const we = addDays(ws, 6);
  const r = db.prepare(`UPDATE shifts SET published=0, updated_at=datetime('now') WHERE location_id=? AND shift_date BETWEEN ? AND ? AND kind='work' AND published=1`).run(locId, ws, we);
  auditLog(req, 'schedule_unpublish', 'location', locId, { week: ws, shifts: r.changes });
  res.json({ success: true, unpublished: r.changes });
});

// Month view — a per-day roll-up for the calendar (how many staff are scheduled
// and the total hours each day), for the whole calendar grid that shows the month.
// Light payload: aggregates only, not every shift. Weeks run Saturday → Friday to
// match the week grid.
router.get('/month', requireRole(ROLES.MANAGE), (req, res) => {
  const locId = parseInt(req.query.location_id, 10);
  if (!locId) return res.status(400).json({ error: 'location_id is required.' });
  if (!ownsLocation(req, locId)) return res.status(403).json({ error: 'Not your location.' });
  const loc = db.prepare(`SELECT id, name, timezone FROM locations WHERE id=?`).get(locId);
  if (!loc) return res.status(404).json({ error: 'Location not found.' });
  const tz = loc.timezone || DEFAULT_TZ;
  const today = localDate(tz);
  const m = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : today.slice(0, 7);
  const [Y, M] = m.split('-').map(Number);
  const firstIso = `${m}-01`;
  const lastIso = `${m}-${String(new Date(Y, M, 0).getDate()).padStart(2, '0')}`;
  const gridStart = weekStart(firstIso);               // Saturday on/before the 1st
  const gridEnd = addDays(weekStart(lastIso), 6);      // Friday on/after the last
  const rows = db.prepare(`
    SELECT s.shift_date, s.user_id, s.start_time, s.end_time, s.kind, s.leave_hours
    FROM shifts s WHERE s.location_id=? AND s.shift_date BETWEEN ? AND ?
  `).all(locId, gridStart, gridEnd);
  const acc = {};
  for (const s of rows) {
    const r = acc[s.shift_date] || (acc[s.shift_date] = { work: {}, hours: 0, leave: {}, leaveHours: 0 });
    if (s.kind === 'work') {
      r.work[s.user_id] = 1;
      if (s.start_time && s.end_time) r.hours += spanHours(s.start_time, s.end_time);
    } else { r.leave[s.user_id] = 1; r.leaveHours += Number(s.leave_hours) || 0; }
  }
  const days = {};
  for (const [d, r] of Object.entries(acc)) {
    const scheduled = new Set([...Object.keys(r.work), ...Object.keys(r.leave)]).size;
    days[d] = {
      staff: Object.keys(r.work).length, scheduled, hours: Math.round(r.hours * 100) / 100,
      leave: Object.keys(r.leave).length, leave_hours: Math.round(r.leaveHours * 100) / 100,
    };
  }
  res.json({
    location: { id: loc.id, name: loc.name }, month: m,
    grid_start: gridStart, grid_end: gridEnd, month_first: firstIso, month_last: lastIso,
    today, timezone: tz, days,
  });
});

// Any signed-in staff member can see their own week (all locations they work).
router.get('/my-week', (req, res) => {
  const ws = weekStart(req.query.week);
  const byUser = shiftsForUsers([req.user.id], ws, { publishedOnly: true });   // staff never see unpublished drafts
  const days = Array.from({ length: 7 }, (_, i) => addDays(ws, i));
  markScheduleSeen(req.user.id, ws, ws);   // the staff opened their own schedule
  res.json({ week_start: ws, days, shifts: byUser[req.user.id] || [] });
});

// A leave entry (sick / vacation / on-leave) carries its own hours: a full day,
// a number of hours, or a from–to span. Returns {kind, allDay, leaveHours[, error]}.
const LEAVE_KINDS = ['sick', 'vacation', 'leave'];
const SHIFT_KINDS = ['work', ...LEAVE_KINDS];
const FULL_DAY_HOURS = 8;
function leaveSpec(body) {
  const kind = SHIFT_KINDS.includes(body.kind) ? body.kind : 'work';
  if (kind === 'work') return { kind, allDay: 0, leaveHours: null };
  const allDay = body.all_day ? 1 : 0;
  let leaveHours = null;
  if (allDay) leaveHours = FULL_DAY_HOURS;
  else if (body.start_time && body.end_time) leaveHours = Math.round(spanHours(body.start_time, body.end_time) * 100) / 100;
  else { const n = parseFloat(body.leave_hours); if (Number.isFinite(n) && n > 0) leaveHours = Math.round(n * 100) / 100; }
  return { kind, allDay, leaveHours, error: leaveHours ? null : 'Leave needs a duration — all day, a number of hours, or a from–to time.' };
}

// Validate + normalize a shift body against a location the requester owns.
// Optional per-shift color override. A fixed palette (keys mirror the frontend's
// SCHED_COLORS); anything else → null (color by job, the default).
const SHIFT_COLORS = new Set(['purple', 'blue', 'teal', 'green', 'olive', 'amber', 'orange', 'red', 'pink', 'gray']);
const normColor = (c) => (SHIFT_COLORS.has(String(c || '').toLowerCase()) ? String(c).toLowerCase() : null);

function prepareShift(req, res) {
  const locId = parseInt(req.body.location_id, 10);
  const userId = parseInt(req.body.user_id, 10);
  if (!locId || !userId || !req.body.shift_date) { res.status(400).json({ error: 'user_id, location_id and shift_date are required.' }); return null; }
  if (!ownsLocation(req, locId)) { res.status(403).json({ error: 'You can only schedule your own location.' }); return null; }
  const user = db.prepare(`SELECT id, role FROM users WHERE id=? AND is_active=1`).get(userId);
  if (!user) { res.status(404).json({ error: 'Staff member not found.' }); return null; }
  if (roleScope(user.role) === 'all') { res.status(400).json({ error: 'This role is not shift-scheduled.' }); return null; }
  // The person must actually belong to this location (home or also-works).
  const linked = db.prepare(`SELECT 1 FROM users WHERE id=? AND location_id=?
    UNION SELECT 1 FROM staff_locations WHERE user_id=? AND location_id=?`).get(userId, locId, userId, locId);
  if (!linked) { res.status(400).json({ error: 'That staff member is not assigned to this location.' }); return null; }
  const spec = leaveSpec(req.body);
  if (spec.error) { res.status(400).json({ error: spec.error }); return null; }
  const jobIds = spec.kind === 'work' && Array.isArray(req.body.job_ids)
    ? [...new Set(req.body.job_ids.map(n => parseInt(n, 10)).filter(Boolean))] : [];
  return { locId, userId, jobIds, ...spec };
}
function setShiftJobs(shiftId, jobIds) {
  db.prepare(`DELETE FROM shift_jobs WHERE shift_id=?`).run(shiftId);
  if (!jobIds.length) return;
  const ins = db.prepare(`INSERT OR IGNORE INTO shift_jobs (shift_id, job_id) VALUES (?,?)`);
  const valid = db.prepare(`SELECT id FROM jobs WHERE id=?`);
  for (const jid of jobIds) if (valid.get(jid)) ins.run(shiftId, jid);
}
// Replace a shift's breaks. Rules: 10 min each (end auto-computed from start); only within
// the shift; a break is allowed when the SHIFT is 3.5h+, OR the person's whole-day worked
// total is 6h+ (so split shifts whose pieces are each under 3.5h — e.g. 3h + 3h = 6h — still
// earn breaks); and a staff member gets at most 2 breaks per DAY (across all their shifts that
// day) unless the day totals more than 10 hours worked, in which case there's no per-day limit.
const BREAK_MIN = 10;
const MIN_BREAK_HOURS = 3.5;
const DAY_BREAK_HOURS = 6;
const DAY_BREAK_CAP = 2;
const LONG_DAY_HOURS = 10;
const MAX_SHIFT_BREAKS = 24; // sanity ceiling
const toMin = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };
const spanHours = (a, b) => { let s = toMin(a), e = toMin(b); if (e <= s) e += 1440; return (e - s) / 60; };
const fmtMin = (m) => { const x = ((m % 1440) + 1440) % 1440; return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`; };
// A day task occupies at least one 15-min slot, rounded up to the slot grid.
const TASK_SLOT_MIN = 15;
const taskDuration = (est) => Math.max(TASK_SLOT_MIN, Math.ceil((Number(est) || 0) / TASK_SLOT_MIN) * TASK_SLOT_MIN);
function setShiftBreaks(shiftId, userId, shiftDate, breaks, shiftStart, shiftEnd) {
  db.prepare(`DELETE FROM shift_breaks WHERE shift_id=?`).run(shiftId);
  const valid = (t) => /^\d{2}:\d{2}$/.test(t);
  if (!Array.isArray(breaks) || !valid(shiftStart) || !valid(shiftEnd)) return;
  const st = toMin(shiftStart); let en = toMin(shiftEnd); if (en <= st) en += 1440;
  const thisH = (en - st) / 60;
  // Day totals from the person's OTHER shifts that day (this shift's breaks were just cleared).
  const others = db.prepare(`SELECT s.start_time, s.end_time,
      (SELECT COUNT(*) FROM shift_breaks b WHERE b.shift_id=s.id) AS bc
    FROM shifts s WHERE s.user_id=? AND s.shift_date=? AND s.id<>?`).all(userId, shiftDate, shiftId);
  let otherH = 0, otherBreaks = 0;
  for (const o of others) { if (valid(o.start_time) && valid(o.end_time)) otherH += spanHours(o.start_time, o.end_time); otherBreaks += o.bc; }
  const dayHours = otherH + thisH;
  // Eligibility: a long-enough single shift (3.5h+), OR a long-enough DAY total (6h+) — the
  // latter covers split shifts whose pieces are each under 3.5h (e.g. 3h + 3h = 6h).
  if (thisH < MIN_BREAK_HOURS && dayHours < DAY_BREAK_HOURS) return;
  const dayAllowed = dayHours > LONG_DAY_HOURS ? MAX_SHIFT_BREAKS : Math.max(0, DAY_BREAK_CAP - otherBreaks);
  if (dayAllowed <= 0) return;
  const ins = db.prepare(`INSERT INTO shift_breaks (shift_id, start_time, end_time, label) VALUES (?,?,?,?)`);
  let count = 0;
  for (const b of breaks) {
    if (count >= dayAllowed) break;
    const s = String(b.start_time || '').slice(0, 5);
    if (!valid(s)) continue;
    let bs = toMin(s); if (bs < st) bs += 1440;              // normalize into the shift window
    if (bs < st || bs + BREAK_MIN > en) continue;            // must fit inside the shift
    ins.run(shiftId, s, fmtMin(toMin(s) + BREAK_MIN), (b.label ? String(b.label).slice(0, 40) : null));
    count++;
  }
}

// A staff member can't be in two places at once: a WORK shift must not overlap the
// same person's WORK shift at a DIFFERENT location on the same day. Only shifts with
// concrete start/end times are compared (a timeless placeholder can't be checked).
// Returns an error string to block on, or null when there's no conflict.
// A WORK shift must not overlap the same person's other WORK shift on the same day —
// NOT at another location (they can't be in two places at once) AND not at THIS location
// (an overlapping or exact-duplicate shift is never valid; non-overlapping blocks of a
// split shift are fine). Only shifts with concrete start/end times are compared. Pass the
// shift's own id as excludeShiftId when editing so it isn't compared against itself.
// Returns an error string to block on, or null when there's no conflict.
function shiftConflict(userId, locId, date, start, end, excludeShiftId = null) {
  const valid = (t) => /^\d{2}:\d{2}$/.test(String(t || ''));
  if (!valid(start) || !valid(end)) return null;
  let s0 = toMin(start), e0 = toMin(end); if (e0 <= s0) e0 += 1440;   // handle an overnight shift
  const rows = db.prepare(`SELECT s.id, s.start_time, s.end_time, s.location_id, l.name AS loc_name
    FROM shifts s JOIN locations l ON l.id = s.location_id
    WHERE s.user_id=? AND s.shift_date=? AND s.kind='work'
      AND s.start_time IS NOT NULL AND s.end_time IS NOT NULL
      AND (? IS NULL OR s.id<>?)`).all(userId, date, excludeShiftId, excludeShiftId);
  for (const o of rows) {
    if (!valid(o.start_time) || !valid(o.end_time)) continue;
    let os = toMin(o.start_time), oe = toMin(o.end_time); if (oe <= os) oe += 1440;
    if (s0 < oe && os < e0) {                                          // the two time ranges overlap
      const where = String(o.loc_name || '').replace(/^Ph[oở]\s*H[aà]\s*N[oộ]i\s*[—–-]\s*/i, '').trim() || o.loc_name;
      return String(o.location_id) === String(locId)
        ? `That staff member already has a shift from ${o.start_time} to ${o.end_time} that day at this location — overlapping or duplicate shifts aren’t allowed. Edit the existing shift instead.`
        : `That staff member is already scheduled at ${where} from ${o.start_time} to ${o.end_time} that day — they can't be at two locations at the same time.`;
    }
  }
  return null;
}
// Older name kept for the copy-week / copy-day call sites that reference it.
const crossLocationConflict = shiftConflict;

// ── Notify staff when a change touches a schedule they can already SEE ─────────
// A shift is only visible to staff once its week is published (published=1). So we
// message the affected staffer when a PUBLISHED shift is added, changed or removed,
// and stay SILENT while the week is still a draft — the manager is still building it,
// and Publish sends its own "Schedule posted" notice. App message only (no SMS).
const LEAVE_WHAT = { vacation: 'PTO', sick: 'paid sick leave', leave: 'unpaid time off' };
function fmtShiftDate(iso) {
  return new Date(iso + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}
function fmt12h(hhmm) {
  if (!hhmm || !/^\d{1,2}:\d{2}/.test(String(hhmm))) return hhmm || '';
  const [h, m] = String(hhmm).split(':').map(Number);
  const ap = h < 12 ? 'AM' : 'PM'; const h12 = ((h + 11) % 12) + 1;
  return `${h12}:${String(m).padStart(2, '0')} ${ap}`;
}
function shiftWhat(shift) {
  if (shift.kind && shift.kind !== 'work') return LEAVE_WHAT[shift.kind] || 'time off';
  if (shift.start_time && shift.end_time) return `${fmt12h(shift.start_time)}–${fmt12h(shift.end_time)} shift`;
  return 'shift';
}
function locShortName(locId) {
  const loc = db.prepare(`SELECT name FROM locations WHERE id=?`).get(locId) || {};
  return String(loc.name || '').replace(/^Ph[oở]\s*H[aà]\s*N[oộ]i\s*[—–-]\s*/i, '').trim() || loc.name || 'your location';
}
// Message the staffer about a change to a shift they can see. `action` is
// 'added' | 'changed' | 'removed'. Best-effort, app message only (no SMS).
function notifyShiftChange(actorId, shift, action) {
  try {
    const body = `Your ${shiftWhat(shift)} on ${fmtShiftDate(shift.shift_date)} at ${locShortName(shift.location_id)} was ${action}. Check My Schedule.`;
    notify(actorId, shift.user_id, 'Schedule updated', body);
  } catch { /* best-effort */ }
}

router.post('/shifts', requireRole(ROLES.MANAGE), (req, res) => {
  const p = prepareShift(req, res);
  if (!p) return;
  const isLeave = p.kind !== 'work';
  // Leave stores its hours; a work shift keeps start/end. From–to leave keeps its span too.
  const start = isLeave && p.allDay ? null : (req.body.start_time || null);
  const end = isLeave && p.allDay ? null : (req.body.end_time || null);
  if (!isLeave) {
    const conflict = crossLocationConflict(p.userId, p.locId, req.body.shift_date, start, end);
    if (conflict) return res.status(409).json({ error: conflict });
  }
  // A new WORK shift starts as a DRAFT (published=0) — hidden from staff until the manager
  // hits Publish for that week; leave is visible immediately (published=1).
  const r = db.prepare(`INSERT INTO shifts (user_id,location_id,shift_date,start_time,end_time,notes,color,created_by,kind,all_day,leave_hours,published) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(p.userId, p.locId, req.body.shift_date, start, end, req.body.notes || null, isLeave ? null : normColor(req.body.color), req.user.id, p.kind, p.allDay, p.leaveHours, isLeave ? 1 : 0);
  setShiftJobs(Number(r.lastInsertRowid), p.jobIds);
  if (!isLeave) setShiftBreaks(Number(r.lastInsertRowid), p.userId, req.body.shift_date, req.body.breaks, start, end);
  auditLog(req, 'shift_create', 'shift', r.lastInsertRowid, { user_id: p.userId, location_id: p.locId, date: req.body.shift_date, kind: p.kind });
  // A new WORK shift is a draft (silent until Publish); leave is visible at once, so tell them.
  if (isLeave) notifyShiftChange(req.user.id, { user_id: p.userId, location_id: p.locId, shift_date: req.body.shift_date, start_time: start, end_time: end, kind: p.kind }, 'added');
  res.json({ success: true, id: r.lastInsertRowid });
});

router.put('/shifts/:id', requireRole(ROLES.MANAGE), (req, res) => {
  const shift = db.prepare(`SELECT * FROM shifts WHERE id=?`).get(req.params.id);
  if (!shift) return res.status(404).json({ error: 'Shift not found.' });
  if (!ownsLocation(req, shift.location_id)) return res.status(403).json({ error: 'Not your location.' });
  const spec = leaveSpec(req.body.kind !== undefined ? req.body : { ...req.body, kind: shift.kind || 'work' });
  if (spec.error) return res.status(400).json({ error: spec.error });
  const isLeave = spec.kind !== 'work';
  const start = isLeave && spec.allDay ? null : (req.body.start_time !== undefined ? (req.body.start_time || null) : shift.start_time);
  const end = isLeave && spec.allDay ? null : (req.body.end_time !== undefined ? (req.body.end_time || null) : shift.end_time);
  const date = req.body.shift_date !== undefined ? req.body.shift_date : shift.shift_date;
  const notes = req.body.notes !== undefined ? (req.body.notes || null) : shift.notes;
  const color = isLeave ? null : (req.body.color !== undefined ? normColor(req.body.color) : shift.color);
  // Optional reassignment to a DIFFERENT staff member (the assigned person became
  // unavailable). Validate the replacement like a new shift: active, shift-scheduled,
  // and actually linked to this location.
  let newUserId = shift.user_id;
  const reqUid = req.body.user_id !== undefined ? parseInt(req.body.user_id, 10) : null;
  if (reqUid && reqUid !== shift.user_id) {
    const nu = db.prepare(`SELECT id, role FROM users WHERE id=? AND is_active=1`).get(reqUid);
    if (!nu) return res.status(404).json({ error: 'Replacement staff member not found.' });
    if (roleScope(nu.role) === 'all') return res.status(400).json({ error: 'That role is not shift-scheduled.' });
    const linked = db.prepare(`SELECT 1 FROM users WHERE id=? AND location_id=?
      UNION SELECT 1 FROM staff_locations WHERE user_id=? AND location_id=?`).get(reqUid, shift.location_id, reqUid, shift.location_id);
    if (!linked) return res.status(400).json({ error: 'That staff member is not assigned to this location.' });
    newUserId = reqUid;
  }
  if (!isLeave) {
    const conflict = shiftConflict(newUserId, shift.location_id, date, start, end, shift.id);
    if (conflict) return res.status(409).json({ error: conflict });
  }
  db.prepare(`UPDATE shifts SET user_id=?, shift_date=?, start_time=?, end_time=?, notes=?, color=?, kind=?, all_day=?, leave_hours=?, updated_at=datetime('now') WHERE id=?`)
    .run(newUserId, date, start, end, notes, color, spec.kind, spec.allDay, spec.leaveHours, shift.id);
  // Leave has no jobs or breaks; a work shift keeps them.
  if (isLeave) { db.prepare(`DELETE FROM shift_jobs WHERE shift_id=?`).run(shift.id); db.prepare(`DELETE FROM shift_breaks WHERE shift_id=?`).run(shift.id); }
  else {
    if (Array.isArray(req.body.job_ids)) setShiftJobs(shift.id, [...new Set(req.body.job_ids.map(n => parseInt(n, 10)).filter(Boolean))]);
    if (Array.isArray(req.body.breaks)) setShiftBreaks(shift.id, newUserId, date, req.body.breaks, start, end);
  }
  const reassigned = newUserId !== shift.user_id;
  auditLog(req, 'shift_update', 'shift', shift.id, { date, kind: spec.kind, reassigned_from: reassigned ? shift.user_id : undefined, reassigned_to: reassigned ? newUserId : undefined });
  // Only tell staff if this shift was already PUBLISHED (something they can see). A draft
  // edit stays silent — the manager is still building the week, Publish will announce it.
  if (shift.published === 1) {
    if (reassigned) {
      notifyShiftChange(req.user.id, { user_id: shift.user_id, location_id: shift.location_id, shift_date: date, start_time: start, end_time: end, kind: spec.kind }, 'removed');
      notifyShiftChange(req.user.id, { user_id: newUserId, location_id: shift.location_id, shift_date: date, start_time: start, end_time: end, kind: spec.kind }, 'added');
    } else {
      notifyShiftChange(req.user.id, { user_id: shift.user_id, location_id: shift.location_id, shift_date: date, start_time: start, end_time: end, kind: spec.kind }, 'changed');
    }
  }
  res.json({ success: true });
});

router.delete('/shifts/:id', requireRole(ROLES.MANAGE), (req, res) => {
  const shift = db.prepare(`SELECT * FROM shifts WHERE id=?`).get(req.params.id);
  if (!shift) return res.status(404).json({ error: 'Shift not found.' });
  if (!ownsLocation(req, shift.location_id)) return res.status(403).json({ error: 'Not your location.' });
  db.prepare(`DELETE FROM shift_jobs WHERE shift_id=?`).run(shift.id);
  db.prepare(`DELETE FROM shift_breaks WHERE shift_id=?`).run(shift.id);
  db.prepare(`DELETE FROM shifts WHERE id=?`).run(shift.id);
  // A removal changes their week too — touch their other shifts that week so the
  // read/unread eye flips back to unread until they look again.
  const ws = weekStart(shift.shift_date);
  db.prepare(`UPDATE shifts SET updated_at=datetime('now') WHERE user_id=? AND shift_date BETWEEN ? AND ?`).run(shift.user_id, ws, addDays(ws, 6));
  auditLog(req, 'shift_delete', 'shift', shift.id, { date: shift.shift_date });
  // Only tell them if the removed shift was PUBLISHED (one they could see). Removing a draft is silent.
  if (shift.published === 1) notifyShiftChange(req.user.id, shift, 'removed');
  res.json({ success: true });
});

// ── Copy a whole week's schedule into another week ────────────────────────────
// Fills a new week from an earlier one in a single confirm, so staff on a steady
// weekly pattern don't have to be re-entered by hand. Copies WORK shifts only
// (with their assigned jobs and breaks) for people still on this location's roster;
// leave (sick / vacation / on-leave) is date-specific and is NOT carried over.
// If the target week already has work shifts, the caller must pass overwrite=true
// (which clears them first) — otherwise it returns 409 so the UI can confirm.
// Core copy used by both the manual route and the weekly auto-roll sweep. Clones
// the from-week's WORK shifts (with jobs + breaks) into the to-week for people on
// the location's current roster. `createdBy` is stamped on the new shifts (the
// acting user, or null for the automated sweep).
// Copy a week's WORK shifts forward. ADDITIVE ONLY — it NEVER overwrites an
// existing schedule. For each source shift it fills the matching (person, day)
// slot only when that person has NO work shift at this location that day (draft
// OR published); any day someone is already set up for is left exactly as is.
// So a copy can only ever ADD to the week, never wipe what a manager already
// built. Also skips a shift that would double-book the person at another
// location. Copied shifts are drafts (published=0) until Publish.
function copyWeek(locId, fromWeek, toWeek, { createdBy = null } = {}) {
  if (fromWeek === toWeek) return { error: 'same_week' };
  const staffIds = new Set(locationStaff(locId).map(s => s.id));
  const fromEnd = addDays(fromWeek, 6), toEnd = addDays(toWeek, 6);
  const src = db.prepare(`SELECT * FROM shifts WHERE location_id=? AND kind='work' AND shift_date BETWEEN ? AND ?`)
    .all(locId, fromWeek, fromEnd).filter(s => staffIds.has(s.user_id));
  if (!src.length) return { empty: true, copied: 0 };

  // (user|date) slots already scheduled in the target week — left untouched.
  const already = new Set(
    db.prepare(`SELECT DISTINCT user_id, shift_date FROM shifts WHERE location_id=? AND kind='work' AND shift_date BETWEEN ? AND ?`)
      .all(locId, toWeek, toEnd).map(r => r.user_id + '|' + r.shift_date)
  );

  const offset = Math.round((new Date(toWeek + 'T00:00:00') - new Date(fromWeek + 'T00:00:00')) / 86400000);
  const jobsBy = db.prepare(`SELECT job_id FROM shift_jobs WHERE shift_id=?`);
  const breaksBy = db.prepare(`SELECT start_time, end_time, label FROM shift_breaks WHERE shift_id=?`);
  const insShift = db.prepare(`INSERT INTO shifts (user_id,location_id,shift_date,start_time,end_time,notes,created_by,kind,all_day,leave_hours,published) VALUES (?,?,?,?,?,?,?,?,?,?,0)`);
  const insJob = db.prepare(`INSERT OR IGNORE INTO shift_jobs (shift_id, job_id) VALUES (?,?)`);
  const insBrk = db.prepare(`INSERT INTO shift_breaks (shift_id, start_time, end_time, label) VALUES (?,?,?,?)`);

  db.exec('BEGIN');
  try {
    let copied = 0, skippedConflict = 0;
    const skippedSlots = new Set(); // (user|date) left alone because already scheduled
    for (const s of src) {
      const nd = addDays(s.shift_date, offset);
      const slot = s.user_id + '|' + nd;
      if (already.has(slot)) { skippedSlots.add(slot); continue; }         // never overwrite
      if (crossLocationConflict(s.user_id, locId, nd, s.start_time, s.end_time)) { skippedConflict++; continue; }
      const r = insShift.run(s.user_id, locId, nd, s.start_time, s.end_time, s.notes, createdBy, 'work', 0, null);
      const nid = Number(r.lastInsertRowid);
      for (const j of jobsBy.all(s.id)) insJob.run(nid, j.job_id);
      for (const b of breaksBy.all(s.id)) insBrk.run(nid, b.start_time, b.end_time, b.label);
      copied++;
    }
    db.exec('COMMIT');
    return { copied, skipped_existing: skippedSlots.size, skipped_conflict: skippedConflict };
  } catch (e) { db.exec('ROLLBACK'); return { error: e.message || 'copy_failed' }; }
}

router.post('/week/copy', requireRole(ROLES.MANAGE), (req, res) => {
  const locId = parseInt(req.body.location_id, 10);
  if (!locId) return res.status(400).json({ error: 'location_id is required.' });
  if (!ownsLocation(req, locId)) return res.status(403).json({ error: 'You can only schedule your own location.' });
  if (!db.prepare(`SELECT 1 FROM locations WHERE id=?`).get(locId)) return res.status(404).json({ error: 'Location not found.' });
  const toWeek = weekStart(req.body.to_week);
  const fromWeek = weekStart(req.body.from_week || addDays(toWeek, -7));

  // Copy is ADDITIVE and never overwrites — it fills only the days/people with
  // nothing scheduled yet and leaves everything already set up untouched.
  const r = copyWeek(locId, fromWeek, toWeek, { createdBy: req.user.id });
  if (r.error === 'same_week') return res.status(400).json({ error: 'Pick a different week to copy from.' });
  if (r.empty) return res.status(400).json({ error: 'That week has no work shifts to copy at this location.' });
  if (r.error) return res.status(500).json({ error: 'Could not copy the week.' });
  auditLog(req, 'schedule_week_copy', 'location', locId, { from_week: fromWeek, to_week: toWeek, ...r });
  const bits = [];
  if (r.skipped_existing) bits.push(`left ${r.skipped_existing} already-scheduled slot${r.skipped_existing === 1 ? '' : 's'} untouched`);
  if (r.skipped_conflict) bits.push(`skipped ${r.skipped_conflict} that would double-book another location`);
  res.json({ success: true, from_week: fromWeek, to_week: toWeek, ...r,
    message: `Added ${r.copied} shift${r.copied === 1 ? '' : 's'}${bits.length ? ' — ' + bits.join('; ') : ''}.` });
});

// ── Copy ONE person's day to other days ───────────────────────────────────────
// A staffer who works the same hours several days a week only has to be set up
// once: build one day, then copy it to the other days. Copies that person's WORK
// shifts on `from_date` (with their jobs and breaks) to each date in `to_dates`;
// leave (sick / vacation / on-leave) is date-specific and is NOT carried over.
// NEVER overwrites: a target date that already has ANY work shift for this person
// (draft or published) is left completely untouched and counted in
// `skipped_existing` — copy only fills in empty days. A copy that would double-book
// the person at another location that day is skipped too (counted in `skipped_conflict`).
function copyDayForUser(locId, userId, fromDate, toDates, { createdBy = null } = {}) {
  const src = db.prepare(`SELECT * FROM shifts WHERE location_id=? AND user_id=? AND kind='work' AND shift_date=?`)
    .all(locId, userId, fromDate);
  if (!src.length) return { empty: true, copied: 0 };
  // Only real future/other days, de-duped, never the source day itself.
  const targets = [...new Set((toDates || []).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d) && d !== fromDate))];
  if (!targets.length) return { error: 'no_targets' };

  const hasWork = db.prepare(`SELECT 1 FROM shifts WHERE location_id=? AND user_id=? AND kind='work' AND shift_date=? LIMIT 1`);
  const jobsBy = db.prepare(`SELECT job_id FROM shift_jobs WHERE shift_id=?`);
  const breaksBy = db.prepare(`SELECT start_time, end_time, label FROM shift_breaks WHERE shift_id=?`);
  const insShift = db.prepare(`INSERT INTO shifts (user_id,location_id,shift_date,start_time,end_time,notes,created_by,kind,all_day,leave_hours,published) VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
  const insJob = db.prepare(`INSERT OR IGNORE INTO shift_jobs (shift_id, job_id) VALUES (?,?)`);
  const insBrk = db.prepare(`INSERT INTO shift_breaks (shift_id, start_time, end_time, label) VALUES (?,?,?,?)`);

  db.exec('BEGIN');
  try {
    let copied = 0, skippedExisting = 0, skippedConflict = 0;
    for (const d of targets) {
      // Never overwrite: if this person already has any work shift that day, leave it be.
      if (hasWork.get(locId, userId, d)) { skippedExisting++; continue; }
      for (const s of src) {
        // Don't copy a shift that would double-book them at another location then.
        if (crossLocationConflict(userId, locId, d, s.start_time, s.end_time)) { skippedConflict++; continue; }
        const r = insShift.run(userId, locId, d, s.start_time, s.end_time, s.notes, createdBy, 'work', 0, null, 0);  // copied shifts are drafts until Publish
        const nid = Number(r.lastInsertRowid);
        for (const j of jobsBy.all(s.id)) insJob.run(nid, j.job_id);
        for (const b of breaksBy.all(s.id)) insBrk.run(nid, b.start_time, b.end_time, b.label);
        copied++;
      }
    }
    db.exec('COMMIT');
    return { copied, skipped_existing: skippedExisting, skipped_conflict: skippedConflict };
  } catch (e) { db.exec('ROLLBACK'); return { error: e.message || 'copy_failed' }; }
}

router.post('/day/copy', requireRole(ROLES.MANAGE), (req, res) => {
  const locId = parseInt(req.body.location_id, 10);
  const userId = parseInt(req.body.user_id, 10);
  if (!locId || !userId) return res.status(400).json({ error: 'location_id and user_id are required.' });
  if (!ownsLocation(req, locId)) return res.status(403).json({ error: 'You can only schedule your own location.' });
  const fromDate = String(req.body.from_date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate)) return res.status(400).json({ error: 'from_date is required.' });
  const toDates = Array.isArray(req.body.to_dates) ? req.body.to_dates.map(String) : [];

  // Copy is ADDITIVE and never overwrites — it fills only the days with nothing
  // scheduled for this person and leaves any day already set up untouched.
  const r = copyDayForUser(locId, userId, fromDate, toDates, { createdBy: req.user.id });
  if (r.error === 'no_targets') return res.status(400).json({ error: 'Pick at least one day to copy to.' });
  if (r.empty) return res.status(400).json({ error: 'That day has no work shifts to copy — set the day up first.' });
  if (r.error) return res.status(500).json({ error: 'Could not copy the day.' });
  auditLog(req, 'schedule_day_copy', 'user', userId, { location_id: locId, from_date: fromDate, to_dates: toDates, ...r });
  const bits = [];
  if (r.skipped_existing) bits.push(`left ${r.skipped_existing} already-scheduled day${r.skipped_existing === 1 ? '' : 's'} untouched`);
  if (r.skipped_conflict) bits.push(`skipped ${r.skipped_conflict} that would double-book another location`);
  res.json({ success: true, ...r,
    message: `Added shifts to ${r.copied} day${r.copied === 1 ? '' : 's'}${bits.length ? ' — ' + bits.join('; ') : ''}.` });
});

// Per-location opt-in for the weekly auto-roll (manager / shift-lead, own store).
router.put('/auto-roll', requireRole(ROLES.MANAGE), (req, res) => {
  const locId = parseInt(req.body.location_id, 10);
  if (!locId) return res.status(400).json({ error: 'location_id is required.' });
  if (!ownsLocation(req, locId)) return res.status(403).json({ error: 'Not your location.' });
  if (!db.prepare(`SELECT 1 FROM locations WHERE id=?`).get(locId)) return res.status(404).json({ error: 'Location not found.' });
  const enabled = req.body.enabled === true || req.body.enabled === 1 || req.body.enabled === 'true' ? 1 : 0;
  db.prepare(`UPDATE locations SET auto_roll_schedule=? WHERE id=?`).run(enabled, locId);
  auditLog(req, 'schedule_auto_roll', 'location', locId, { enabled });
  res.json({ success: true, auto_roll_schedule: enabled });
});

// Weekly auto-roll sweep — for each location that opted in, copy the CURRENT
// week's work shifts into the UPCOMING week if that week is still empty. The
// "only when empty" guard makes it idempotent and self-rolling: once the upcoming
// week is filled it's skipped, and when the week flips the newly-empty week gets
// filled. Never overwrites a week someone already started; never carries leave.
function sweepWeeklyScheduleRoll() {
  try {
    const locs = db.prepare(`SELECT id, name, timezone FROM locations WHERE auto_roll_schedule=1`).all();
    for (const loc of locs) {
      try {
        const tz = loc.timezone || DEFAULT_TZ;
        const cur = weekStart(localDate(tz));       // week containing "today" at the store
        const next = addDays(cur, 7);
        // Only roll into the upcoming week while it is STILL EMPTY. Copy itself is
        // additive (fills gaps), so without this guard the sweep would keep topping
        // up a week a manager has already started — we only want the hands-off roll.
        const nextEnd = addDays(next, 6);
        const already = db.prepare(`SELECT 1 FROM shifts WHERE location_id=? AND kind='work' AND shift_date BETWEEN ? AND ? LIMIT 1`).get(loc.id, next, nextEnd);
        if (already) continue;
        const r = copyWeek(loc.id, cur, next, { createdBy: null });
        if (r.copied || r.skipped_conflict) console.log(`schedule auto-roll: ${loc.name} — copied ${r.copied} shifts into week ${next}${r.skipped_conflict ? `, skipped ${r.skipped_conflict} (double-booked elsewhere)` : ''}`);
      } catch (e) { console.error(`schedule auto-roll failed for location ${loc.id}:`, e.message); }
    }
  } catch (err) { console.error('schedule auto-roll sweep failed:', err.message); }
}

module.exports = router;
module.exports.sweepWeeklyScheduleRoll = sweepWeeklyScheduleRoll; // exported for tests/manual runs
module.exports.requestApprovers = requestApprovers;               // exported for tests
module.exports.extraApprovers = extraApprovers;                   // exported for tests
// Roll the schedule forward weekly. Runs on startup and every 12h; the empty-week
// guard dedupes, so the exact cadence only affects how soon after week-flip the
// upcoming week is populated.
module.exports.startScheduleRoll = function startScheduleRoll() {
  sweepWeeklyScheduleRoll();
  const t = setInterval(sweepWeeklyScheduleRoll, 12 * 60 * 60 * 1000);
  if (t.unref) t.unref();
  return t;
};
