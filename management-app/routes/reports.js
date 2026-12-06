// Reports module — inventory, sales, analytics, timesheets, payments, breaks.
// Owner/admin can report on any/all locations; a location manager is scoped to the
// stores they actually work — their home store plus any extra stores an admin granted.
const express = require('express');
const db = require('../db/database');
const { verifyToken, requireRole, ROLES, seesAllLocations, userSeesAll, accessibleLocationIds } = require('../lib/auth');
const { localTime, localDate, DEFAULT_TZ } = require('../lib/tz');
const { auditLog } = require('../lib/audit');
const gsheets = require('../lib/gsheets');
const { VERSION: ACK_VERSION } = require('../lib/acknowledgments');

const router = express.Router();
router.use(verifyToken);

// Resolve which locations this request may report on:
//   ids   — null => every location (no restriction); else the exact set to limit to.
//   locId — the single location when exactly one is in scope (for the response's
//           `location_id` echo and the one-location pre-filters), else null.
// A see-all viewer (owner/admin/GM, or a per-user all-locations grant) reports on every
// location, or just the one they pick. A location-scoped manager reports across every
// store they work — their home store plus any extra stores granted via extra_location_ids
// — and may narrow to any ONE of those. A location they can't access is ignored, so a
// manager can never widen their scope by passing ?location_id.
function scope(req) {
  const picked = Number(req.query.location_id);
  const pickedOk = Number.isFinite(picked) && picked > 0;
  let ids;
  if (userSeesAll(req)) {
    ids = pickedOk ? [picked] : null;
  } else {
    const accessible = (accessibleLocationIds(req) || []).filter((n) => Number.isFinite(n) && n > 0);
    ids = (pickedOk && accessible.includes(picked)) ? [picked] : accessible.slice();
    if (!ids.length) ids = [-1];   // a scoped user with no store at all → match nothing
  }
  const locId = ids && ids.length === 1 ? ids[0] : null;
  return { ids, locId };
}
// WHERE-fragment for a location column against a scope's `ids`. Returns '' when the scope
// is unrestricted (every location), else `col IN (?,?,…)`, pushing the bound ids onto
// `args`. Use everywhere a report filters by location so a multi-store manager sees ALL
// their stores, not just their home — and a scoped manager never leaks other stores.
function locCond(ids, col, args) {
  if (!ids) return '';
  for (const id of ids) args.push(id);
  return `${col} IN (${ids.map(() => '?').join(',')})`;
}
function dateRange(req) {
  const end = req.query.end || new Date().toISOString().slice(0, 10);
  const start = req.query.start || new Date(Date.now() - 29 * 864e5).toISOString().slice(0, 10);
  return { start, end };
}
// Optional single-staff filter for a report: the ?user_id param, when present and valid.
function staffFilter(req) {
  const uid = Number(req.query.user_id);
  return (Number.isFinite(uid) && uid > 0) ? uid : null;
}
// Staff dropdown source for the time-clock reports (Timesheets uses its own time_entries-only list).
// Everyone who has any clocked time OR a work shift within the viewer's location scope, date-INDEPENDENT
// (so the pick survives date-range changes) and scope-safe (staff outside scope never appear — and the
// report's own queries return nothing for an out-of-scope user anyway). Used by Shift Detail + Attendance.
function staffOptions(ids) {
  const a1 = [], a2 = [];
  const c1 = locCond(ids, 'te.location_id', a1);
  const c2 = locCond(ids, 's.location_id', a2);
  return db.prepare(`SELECT id, name FROM (
      SELECT DISTINCT u.id, u.name FROM time_entries te JOIN users u ON u.id=te.user_id WHERE te.worked_minutes IS NOT NULL${c1 ? ' AND ' + c1 : ''}
      UNION
      SELECT DISTINCT u.id, u.name FROM shifts s JOIN users u ON u.id=s.user_id WHERE s.kind='work'${c2 ? ' AND ' + c2 : ''}
    ) ORDER BY name COLLATE NOCASE`).all(...a1, ...a2);
}

// ── Items / inventory report ───────────────────────────────────────────────
router.get('/inventory', requireRole(ROLES.REPORTS), (req, res) => {
  const { ids } = scope(req);
  // Org-wide (no location filter) counts everything the group holds, including the
  // Central Kitchen warehouse; a scoped manager counts across the stores they work.
  const args = [];
  const lc = locCond(ids, 'i.location_id', args);
  const cond = lc ? `WHERE i.is_active=1 AND ${lc}` : 'WHERE i.is_active=1';
  const totals = db.prepare(`SELECT ROUND(COALESCE(SUM(quantity*unit_cost),0),2) value, COUNT(*) items,
    SUM(CASE WHEN quantity<min_quantity THEN 1 ELSE 0 END) low FROM inventory i ${cond}`).get(...args);
  const byCategory = db.prepare(`SELECT COALESCE(category,'Other') category, ROUND(SUM(quantity*unit_cost),2) value
    FROM inventory i ${cond} GROUP BY category ORDER BY value DESC`).all(...args);
  const byLocation = db.prepare(`SELECT l.name location, ROUND(SUM(i.quantity*i.unit_cost),2) value
    FROM inventory i JOIN locations l ON i.location_id=l.id ${cond} GROUP BY l.id ORDER BY value DESC`).all(...args);
  const topItems = db.prepare(`SELECT i.item_name, l.name location, i.quantity, i.unit, ROUND(i.quantity*i.unit_cost,2) value
    FROM inventory i JOIN locations l ON i.location_id=l.id ${cond} ORDER BY value DESC LIMIT 10`).all(...args);
  const cogsArgs = []; const cogsLc = locCond(ids, 't.from_location_id', cogsArgs);
  const cogs = db.prepare(`SELECT ROUND(COALESCE(SUM(t.quantity*i.unit_cost),0),2) cost FROM inventory_transactions t
    JOIN inventory i ON t.item_id=i.id WHERE t.type='out' AND date(t.created_at)>=date('now','-30 days')
    ${cogsLc ? 'AND ' + cogsLc : ''}`).get(...cogsArgs).cost;
  res.json({ total_value: totals.value, item_count: totals.items, low_stock: totals.low, consumed_cost_30d: cogs,
    by_category: byCategory, by_location: byLocation, top_items: topItems });
});

// ── Sales report ────────────────────────────────────────────────────────────
router.get('/sales', requireRole(ROLES.REPORTS), (req, res) => {
  const { ids } = scope(req); const { start, end } = dateRange(req);
  const conds = ['date(sale_date)>=?', 'date(sale_date)<=?'], args = [start, end];
  { const lc = locCond(ids, 'location_id', args); if (lc) conds.push(lc); }
  const where = 'WHERE ' + conds.join(' AND ');
  const byDay = db.prepare(`SELECT sale_date day, ROUND(SUM(total_revenue),2) revenue, SUM(cover_count) covers,
    ROUND(SUM(food_sales),2) food, ROUND(SUM(beverage_sales),2) beverage FROM daily_sales ${where} GROUP BY sale_date ORDER BY sale_date`).all(...args);
  const lconds = ['date(d.sale_date)>=?', 'date(d.sale_date)<=?'], largs = [start, end];
  { const lc = locCond(ids, 'd.location_id', largs); if (lc) lconds.push(lc); }
  const byLocation = db.prepare(`SELECT l.name location, ROUND(SUM(d.total_revenue),2) revenue, SUM(d.cover_count) covers
    FROM daily_sales d JOIN locations l ON d.location_id=l.id WHERE ${lconds.join(' AND ')} GROUP BY l.id ORDER BY revenue DESC`).all(...largs);
  const t = db.prepare(`SELECT ROUND(SUM(total_revenue),2) revenue, SUM(cover_count) covers FROM daily_sales ${where}`).get(...args);
  const days = byDay.length || 1;
  res.json({ start, end, total_revenue: t.revenue || 0, total_covers: t.covers || 0,
    avg_check: t.covers ? Math.round((t.revenue / t.covers) * 100) / 100 : 0,
    avg_daily: Math.round((t.revenue || 0) / days * 100) / 100, by_day: byDay, by_location: byLocation });
});

// ── Payments report (method breakdown) ──────────────────────────────────────
router.get('/payments', requireRole(ROLES.REPORTS), (req, res) => {
  const { ids } = scope(req); const { start, end } = dateRange(req);
  const conds = ['date(sale_date)>=?', 'date(sale_date)<=?'], args = [start, end];
  { const lc = locCond(ids, 'location_id', args); if (lc) conds.push(lc); }
  const totals = db.prepare(`SELECT ROUND(SUM(cash_revenue),2) cash, ROUND(SUM(card_revenue),2) card,
    ROUND(SUM(online_revenue),2) online, ROUND(SUM(total_revenue),2) total FROM daily_sales WHERE ${conds.join(' AND ')}`).get(...args);
  const lconds = ['date(d.sale_date)>=?', 'date(d.sale_date)<=?'], largs = [start, end];
  { const lc = locCond(ids, 'd.location_id', largs); if (lc) lconds.push(lc); }
  const byLocation = db.prepare(`SELECT l.name location, ROUND(SUM(d.cash_revenue),2) cash, ROUND(SUM(d.card_revenue),2) card,
    ROUND(SUM(d.online_revenue),2) online, ROUND(SUM(d.total_revenue),2) total
    FROM daily_sales d JOIN locations l ON d.location_id=l.id WHERE ${lconds.join(' AND ')} GROUP BY l.id ORDER BY total DESC`).all(...largs);
  res.json({ start, end, totals, by_location: byLocation });
});

// ── Timesheets report (hours, overtime & labor cost, for payroll) ───────────
// Reads clocked time from `time_entries` (the live time-clock ledger). Only
// completed shifts (clocked out → worked_minutes set) count toward pay. Overtime
// follows the platform's California daily rule (same as the Time Clock payroll
// export): regular ≤ 8h/day, OT 1.5× for 8–12h, double-time 2× beyond 12h — so
// it must split per day, then roll up per staff member and per location.
const TS_OT_AFTER = 8 * 60, TS_DT_AFTER = 12 * 60, TS_OT_MULT = 1.5, TS_DT_MULT = 2;
const tsDaySplit = (m) => ({
  reg: Math.min(m, TS_OT_AFTER),
  ot: Math.min(Math.max(m - TS_OT_AFTER, 0), TS_DT_AFTER - TS_OT_AFTER),
  dt: Math.max(m - TS_DT_AFTER, 0),
});
const tsHrs = (m) => Math.round(m / 60 * 100) / 100;
const TS_WEEK_OT_AFTER = 40 * 60;   // weekly overtime kicks in past 40h in the Sat–Fri workweek
// Saturday that starts the workweek containing `dateStr` (workweek = Sat → Fri). Pure calendar math
// in UTC so it never drifts with the server timezone. getUTCDay: Sun=0 … Sat=6 → Sat maps back 0 days.
const tsSatWeekStart = (dateStr) => { const d = new Date(dateStr + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 1) % 7)); return d.toISOString().slice(0, 10); };
const tsAddDays = (dateStr, n) => { const d = new Date(dateStr + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
// California overtime for ONE person's ONE Sat–Fri workweek, given { 'YYYY-MM-DD': worked_minutes }.
// Returns reg/ot/dt in MINUTES. Follows the CA DLSE method (no pyramiding / double-counting):
//   1. Daily OT/DT for each workday — 1.5× for the 8–12h band, 2× past 12h.
//   2. 7th CONSECUTIVE day — if all 7 days of the workweek were worked, the 7th day's hours are
//      1.5× for the first 8h and 2× beyond 8h (never straight time).
//   3. Weekly OT — any remaining straight-time (regular) hours over 40h in the week become 1.5× OT.
// This also satisfies federal (FLSA weekly-40) because California is at least as generous.
function tsWeekSplit(daysMap) {
  const dates = Object.keys(daysMap).sort();
  const seventh = dates.length === 7 ? dates[6] : null;   // all 7 Sat–Fri days worked → Friday is the 7th
  let reg = 0, ot = 0, dt = 0;
  for (const d of dates) {
    const m = daysMap[d];
    if (d === seventh) { ot += Math.min(m, TS_OT_AFTER); dt += Math.max(m - TS_OT_AFTER, 0); }
    else { const s = tsDaySplit(m); reg += s.reg; ot += s.ot; dt += s.dt; }
  }
  const over = Math.max(0, reg - TS_WEEK_OT_AFTER); reg -= over; ot += over;   // weekly OT on straight time
  return { reg, ot, dt };
}

// Compute the payroll timesheet (per-staff + per-location roll-ups) for the request's scope &
// date range. Shared by the GET report and the Google-Sheet export.
function timesheetReport(req) {
  const { ids, locId } = scope(req);
  // Weekly overtime + the 7th-day rule are computed per Sat–Fri workweek, so the range is SNAPPED
  // outward to whole workweeks (the Saturday that starts the first week → the Friday that ends the
  // last) — otherwise a partial week would mis-count weekly OT. `start`/`end` returned reflect this.
  const req0 = dateRange(req);
  const start = tsSatWeekStart(req0.start), end = tsAddDays(tsSatWeekStart(req0.end), 6);
  // Optional: narrow the whole report (staff table, per-location roll-up and totals) to ONE staff
  // member, for reviewing an individual's timesheet.
  const uid = Number(req.query.user_id);
  const hasUid = Number.isFinite(uid) && uid > 0;

  // Staff dropdown source: everyone who has any clocked time in the viewer's location scope,
  // date-INDEPENDENT, so the selected individual stays selectable when the date range changes.
  // Scope-safe — only staff who've worked at an accessible location appear (a user outside scope
  // has no rows here, and the main query below returns nothing for them anyway).
  const optConds = ['t.worked_minutes IS NOT NULL'], optArgs = [];
  { const lc = locCond(ids, 't.location_id', optArgs); if (lc) optConds.push(lc); }
  const staff_options = db.prepare(`SELECT DISTINCT u.id, u.name FROM time_entries t JOIN users u ON u.id=t.user_id
    WHERE ${optConds.join(' AND ')} ORDER BY u.name COLLATE NOCASE`).all(...optArgs);

  const conds = ['t.work_date>=?', 't.work_date<=?', 't.worked_minutes IS NOT NULL'], args = [start, end];
  { const lc = locCond(ids, 't.location_id', args); if (lc) conds.push(lc); }
  if (hasUid) { conds.push('t.user_id=?'); args.push(uid); }
  const rows = db.prepare(`SELECT t.id, t.user_id, t.work_date, t.worked_minutes, t.location_id,
      (SELECT COALESCE(SUM(b.minutes),0) FROM time_entry_breaks b WHERE b.time_entry_id=t.id AND b.break_in_at IS NOT NULL) AS break_min,
      (SELECT COALESCE(SUM(b.over_limit_min),0) FROM time_entry_breaks b WHERE b.time_entry_id=t.id AND b.break_in_at IS NOT NULL) AS break_over,
      (SELECT COUNT(*) FROM time_entry_breaks b WHERE b.time_entry_id=t.id AND b.break_in_at IS NOT NULL AND b.over_limit_min>0) AS long_breaks,
      u.name, u.role, u.employee_code, u.hourly_rate, l.name location
    FROM time_entries t JOIN users u ON u.id=t.user_id LEFT JOIN locations l ON l.id=t.location_id
    WHERE ${conds.join(' AND ')}`).all(...args);

  // Missed scheduled breaks per staffer in the same scope/range (durable record, for review).
  const mbConds = ['mb.work_date>=?', 'mb.work_date<=?'], mbArgs = [start, end];
  { const lc = locCond(ids, 'mb.location_id', mbArgs); if (lc) mbConds.push(lc); }
  const missedByUser = {};
  db.prepare(`SELECT user_id, COUNT(*) c FROM missed_breaks mb WHERE ${mbConds.join(' AND ')} GROUP BY user_id`).all(...mbArgs)
    .forEach(r => { missedByUser[r.user_id] = r.c; });

  const byUser = new Map(), byLoc = new Map();
  const locName = {};
  // Roll every punch up into per-(staff, work_date) day totals first — a split shift (two entries the
  // same day) must be ONE day for the daily 8/12h split and the "Days" count (distinct dates worked).
  const dayAgg = new Map();   // `${user_id}|${work_date}` -> { user_id, date, min, locMin:{} }
  const umeta = new Map();    // user_id -> metadata + break totals over the whole range
  for (const r of rows) {
    if (r.location_id != null) locName[r.location_id] = r.location;
    let um = umeta.get(r.user_id);
    if (!um) { um = { name: r.name, role: r.role, employee_code: r.employee_code, rate: r.hourly_rate || 0, breakMin: 0, breakOver: 0, longBreaks: 0 }; umeta.set(r.user_id, um); }
    um.breakMin += r.break_min || 0; um.breakOver += r.break_over || 0; um.longBreaks += r.long_breaks || 0;
    const k = r.user_id + '|' + r.work_date;
    let day = dayAgg.get(k);
    if (!day) { day = { user_id: r.user_id, date: r.work_date, min: 0, locMin: {} }; dayAgg.set(k, day); }
    day.min += r.worked_minutes || 0;
    day.locMin[r.location_id] = (day.locMin[r.location_id] || 0) + (r.worked_minutes || 0);
  }
  // Group each person's days into Sat–Fri workweeks, then apply the full California rule PER WEEK
  // (daily OT/DT → 7th-consecutive-day premium → weekly OT on straight time over 40h). Weekly OT and
  // the 7th-day premium can't be seen one day at a time, which is why the old daily-only split was wrong.
  const userWeeks = new Map();   // user_id -> Map(weekStart -> { days:{date:min}, locMin:{} })
  for (const day of dayAgg.values()) {
    const wk = tsSatWeekStart(day.date);
    let wm = userWeeks.get(day.user_id); if (!wm) { wm = new Map(); userWeeks.set(day.user_id, wm); }
    let w = wm.get(wk); if (!w) { w = { days: {}, locMin: {} }; wm.set(wk, w); }
    w.days[day.date] = (w.days[day.date] || 0) + day.min;
    for (const [lid, m] of Object.entries(day.locMin)) w.locMin[lid] = (w.locMin[lid] || 0) + m;
  }
  for (const [userId, wm] of userWeeks) {
    const um = umeta.get(userId); const rate = um.rate || 0;
    let u = byUser.get(userId);
    if (!u) { u = { user_id: userId, name: um.name, role: um.role, employee_code: um.employee_code, hourly_rate: rate, shifts: 0, min: 0, reg: 0, ot: 0, dt: 0, gross: 0, breakMin: um.breakMin, breakOver: um.breakOver, longBreaks: um.longBreaks, locMin: {} }; byUser.set(userId, u); }
    for (const [, w] of wm) {
      const sp = tsWeekSplit(w.days);                 // CA reg/ot/dt MINUTES for this workweek
      const wkMin = Object.values(w.days).reduce((a, b) => a + b, 0);
      const wkGross = tsHrs(sp.reg) * rate + tsHrs(sp.ot) * rate * TS_OT_MULT + tsHrs(sp.dt) * rate * TS_DT_MULT;
      u.shifts += Object.keys(w.days).length;         // distinct calendar days worked (the "Days" column)
      u.min += wkMin; u.reg += sp.reg; u.ot += sp.ot; u.dt += sp.dt; u.gross += wkGross;
      for (const [lid, m] of Object.entries(w.locMin)) u.locMin[lid] = (u.locMin[lid] || 0) + m;
      // Per-location roll-up: weekly OT isn't a single-day figure, so attribute this WORKWEEK's
      // hours/OT/DT/pay to the store where the person worked the most that week.
      let domLid = null, domMax = -1;
      for (const [lid, m] of Object.entries(w.locMin)) if (m > domMax) { domMax = m; domLid = lid; }
      let L = byLoc.get(domLid);
      if (!L) { L = { location_id: domLid, staff: new Set(), min: 0, ot: 0, dt: 0, gross: 0 }; byLoc.set(domLid, L); }
      L.staff.add(userId); L.min += wkMin; L.ot += sp.ot; L.dt += sp.dt; L.gross += wkGross;
    }
  }

  const by_staff = [...byUser.values()].map(u => {
    // Show the location where this person worked the most hours in range.
    let plId = null, mx = -1;
    for (const [lid, m] of Object.entries(u.locMin)) if (m > mx) { mx = m; plId = lid; }
    return {
      user_id: u.user_id, name: u.name, role: u.role, employee_code: u.employee_code,
      location: locName[plId] || null, location_id: plId != null ? Number(plId) : null,
      shifts: u.shifts, hours: tsHrs(u.min), reg_hours: tsHrs(u.reg),
      // California daily rule: OT = the 8–12h band (1.5×), DT = hours past 12 (2×). Kept SEPARATE
      // so each column is right — a >12h day must not add its double-time hours into the OT column.
      ot_hours: tsHrs(u.ot), dt_hours: tsHrs(u.dt),
      break_minutes: u.breakMin, break_over_minutes: u.breakOver,   // total break min in range + minutes over the per-break limit (not deducted from hours yet)
      long_breaks: u.longBreaks, missed_breaks: missedByUser[u.user_id] || 0,   // break-compliance counts (for performance review)
      hourly_rate: u.hourly_rate, labor_cost: Math.round(u.gross * 100) / 100,
    };
  }).sort((a, b) => b.hours - a.hours);

  const by_location = [...byLoc.values()].map(L => ({
    location: locName[L.location_id] || '—', location_id: L.location_id != null ? Number(L.location_id) : null,
    headcount: L.staff.size, hours: tsHrs(L.min), ot_hours: tsHrs(L.ot), dt_hours: tsHrs(L.dt),
    labor_cost: Math.round(L.gross * 100) / 100,
  })).sort((a, b) => b.labor_cost - a.labor_cost);

  const tot = by_staff.reduce((a, r) => ({ hours: a.hours + r.hours, ot: a.ot + r.ot_hours, dt: a.dt + r.dt_hours, labor: a.labor + r.labor_cost }), { hours: 0, ot: 0, dt: 0, labor: 0 });
  return {
    start, end, location_id: locId ? Number(locId) : null,
    requested_start: req0.start, requested_end: req0.end, snapped: req0.start !== start || req0.end !== end,
    ot_rule: { ot_after_h: 8, dt_after_h: 12, ot_mult: TS_OT_MULT, dt_mult: TS_DT_MULT, weekly_ot_after_h: 40, seventh_day: true, workweek: 'Sat–Fri' },
    total_hours: Math.round(tot.hours * 100) / 100, total_ot_hours: Math.round(tot.ot * 100) / 100, total_dt_hours: Math.round(tot.dt * 100) / 100,
    total_break_minutes: by_staff.reduce((a, r) => a + (r.break_minutes || 0), 0),
    total_break_over_minutes: by_staff.reduce((a, r) => a + (r.break_over_minutes || 0), 0),
    total_long_breaks: by_staff.reduce((a, r) => a + (r.long_breaks || 0), 0),
    total_missed_breaks: by_staff.reduce((a, r) => a + (r.missed_breaks || 0), 0),
    total_labor_cost: Math.round(tot.labor * 100) / 100, headcount: by_staff.length,
    staff_options, user_id: hasUid ? uid : null,
    by_staff, by_location,
  };
}

router.get('/timesheets', requireRole(ROLES.REPORTS), (req, res) => {
  // `gsheet` tells the client whether the "Create live Google Sheet" button is available.
  res.json({ ...timesheetReport(req), gsheet: gsheets.isConfigured() });
});

// Create a live Google Sheet of the timesheet and return its shareable link. Needs a Google
// service account configured on the server (GOOGLE_SA_KEY_B64); shares per GSHEET_* env vars.
router.post('/timesheets/gsheet', requireRole(ROLES.REPORTS), async (req, res) => {
  if (!gsheets.isConfigured()) return res.status(501).json({ error: 'Google Sheets export isn’t set up yet — a Google service account needs to be configured on the server.' });
  const d = timesheetReport(req);
  if (!d.by_staff.length) return res.status(400).json({ error: 'Nothing to export — run a range with clocked hours first.' });
  const roleLabels = Object.fromEntries(db.prepare('SELECT key, label FROM roles').all().map(r => [r.key, r.label]));
  const rl = (k) => roleLabels[k] || k;
  const shortLoc = (s) => (s || '').replace('Pho Ha Noi — ', '');
  const locName = d.location_id ? shortLoc((db.prepare('SELECT name FROM locations WHERE id=?').get(d.location_id) || {}).name || 'Selected location') : 'All locations';
  const cols = ['Staff', 'Employee code', 'Role', 'Location', 'Days', 'Total hours', 'Regular hrs', 'OT hrs', 'Double-time hrs', 'Break min', 'Break over-limit min', 'Long breaks', 'Missed breaks', 'Hourly rate', 'Gross pay'];
  const staffRows = d.by_staff.map(s => [s.name, s.employee_code || '', rl(s.role), shortLoc(s.location) || '', s.shifts, s.hours, s.reg_hours, s.ot_hours, s.dt_hours, s.break_minutes || 0, s.break_over_minutes || 0, s.long_breaks || 0, s.missed_breaks || 0, s.hourly_rate, s.labor_cost]);
  const staffTotal = ['TOTAL', '', '', '', '', d.total_hours, '', d.total_ot_hours, '', d.total_break_minutes || 0, d.total_break_over_minutes || 0, d.total_long_breaks || 0, d.total_missed_breaks || 0, '', d.total_labor_cost];
  const locCols = ['Location', 'Staff', 'Hours', 'OT hrs', 'Gross pay'];
  const locRows = (d.by_location || []).map(l => [shortLoc(l.location) || '—', l.headcount, l.hours, l.ot_hours, l.labor_cost]);
  const locTotal = ['All locations', d.headcount, d.total_hours, d.total_ot_hours, d.total_labor_cost];
  const title = `Phở Hà Nội — Timesheet · ${locName} · ${d.start} to ${d.end}`;
  const note = 'OT: California daily — over 8h/day at 1.5×, over 12h/day at 2× (double-time included in OT hrs & gross).';
  const values = [], boldRows = [];
  const push = (row, bold) => { if (bold) boldRows.push(values.length); values.push(row); };
  push([title], true); push([note]); push([]); push(cols, true);
  staffRows.forEach(r => push(r)); push([]); push(staffTotal, true); push([]);
  push(['Gross pay by location'], true); push(locCols, true); locRows.forEach(r => push(r)); push(locTotal, true);
  try {
    const { url } = await gsheets.createSheet({ title, sheetTitle: 'Timesheet', values, boldRows });
    try { auditLog(req, 'timesheet_gsheet_export', 'location', d.location_id || null, { start: d.start, end: d.end, staff: d.by_staff.length }); } catch { /* best-effort */ }
    res.json({ success: true, url, staff: d.by_staff.length });
  } catch (e) {
    res.status(502).json({ error: e.message || 'Could not create the Google Sheet.' });
  }
});

// Per-staff, per-day timesheet DETAIL — the data behind the individual printouts a manager
// hands each staffer to review and sign. One block per person: every clocked day in range with
// clock in/out, break minutes, worked hours and the California daily reg/OT/DT split + gross.
//
// Multi-location: a person's sheet covers ALL the locations they worked (so their totals are
// complete), even when the manager filtered the report to one store — that filter only decides
// WHICH people appear (those who worked the selected store). A location-scoped manager who can't
// see other stores still only gets their accessible stores' hours (permission boundary preserved).
router.get('/timesheets/detail', requireRole(ROLES.REPORTS), (req, res) => {
  const canSeeAll = userSeesAll(req);
  const { ids, locId } = scope(req);
  // Snap to whole Sat–Fri workweeks so weekly OT on the printout matches the main report.
  const req0 = dateRange(req);
  const start = tsSatWeekStart(req0.start), end = tsAddDays(tsSatWeekStart(req0.end), 6);
  const detailOtRule = { ot_after_h: 8, dt_after_h: 12, ot_mult: TS_OT_MULT, dt_mult: TS_DT_MULT, weekly_ot_after_h: 40, seventh_day: true, workweek: 'Sat–Fri' };

  // Which staff to print: everyone who clocked completed time at the SELECTED store (when one
  // store is in scope), or everyone in scope (no store picked — a see-all viewer's "all
  // locations", or a multi-store manager's "all my locations").
  const uid = Number(req.query.user_id);
  const hasUid = Number.isFinite(uid) && uid > 0;
  let userIds = null;
  if (hasUid) {
    // Reviewing one individual — print only their sheet (still covers all the locations they worked,
    // bounded by the viewer's permission via the locCond below).
    userIds = [uid];
  } else if (locId) {
    userIds = db.prepare(`SELECT DISTINCT user_id FROM time_entries
      WHERE work_date>=? AND work_date<=? AND worked_minutes IS NOT NULL AND location_id=?`).all(start, end, locId).map(r => r.user_id);
    if (!userIds.length) return res.json({ start, end, requested_start: req0.start, requested_end: req0.end, snapped: req0.start !== start || req0.end !== end, location_id: Number(locId), generated_at: new Date().toISOString(), ot_rule: detailOtRule, staff: [] });
  }

  const conds = ['t.work_date>=?', 't.work_date<=?', 't.worked_minutes IS NOT NULL'], args = [start, end];
  // Permission boundary: a scoped manager's rows are limited to the stores they can access
  // (home + extras). A see-all viewer has no row limit, so each selected person's sheet covers
  // ALL the locations they worked (complete totals).
  if (!canSeeAll) { const lc = locCond(ids, 't.location_id', args); if (lc) conds.push(lc); }
  if (userIds) { conds.push(`t.user_id IN (${userIds.map(() => '?').join(',')})`); args.push(...userIds); }
  const rows = db.prepare(`SELECT t.user_id, t.work_date, t.clock_in, t.clock_out, t.worked_minutes, t.location_id,
      (SELECT COALESCE(SUM(b.minutes),0) FROM time_entry_breaks b WHERE b.time_entry_id=t.id AND b.break_in_at IS NOT NULL) AS break_min,
      (SELECT COALESCE(SUM(b.over_limit_min),0) FROM time_entry_breaks b WHERE b.time_entry_id=t.id AND b.break_in_at IS NOT NULL) AS break_over,
      u.name, u.role, u.employee_code, u.hourly_rate, l.name location, l.timezone
    FROM time_entries t JOIN users u ON u.id=t.user_id LEFT JOIN locations l ON l.id=t.location_id
    WHERE ${conds.join(' AND ')}
    ORDER BY u.name, t.work_date, t.clock_in`).all(...args);

  const roleLabels = Object.fromEntries(db.prepare('SELECT key, label FROM roles').all().map(r => [r.key, r.label]));
  const shortLoc = (s) => (s || '').replace('Pho Ha Noi — ', '');
  const dow = (iso) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(iso + 'T12:00:00').getDay()];

  // user_id -> { meta, days: Map(date -> { entries[], min }) }
  const byUser = new Map();
  for (const r of rows) {
    let u = byUser.get(r.user_id);
    if (!u) { u = { user_id: r.user_id, name: r.name, role: r.role, role_label: roleLabels[r.role] || r.role, employee_code: r.employee_code, hourly_rate: r.hourly_rate || 0, days: new Map(), locs: new Set() }; byUser.set(r.user_id, u); }
    if (r.location) u.locs.add(shortLoc(r.location));
    let day = u.days.get(r.work_date);
    if (!day) { day = { date: r.work_date, dow: dow(r.work_date), entries: [], min: 0 }; u.days.set(r.work_date, day); }
    day.entries.push({
      location: shortLoc(r.location) || '—',
      in: r.clock_in ? localTime(r.timezone, new Date(r.clock_in)) : '—',
      out: r.clock_out ? localTime(r.timezone, new Date(r.clock_out)) : '—',
      worked_min: r.worked_minutes || 0,
      break_min: r.break_min || 0, break_over: r.break_over || 0,
    });
    day.min += r.worked_minutes || 0;
  }

  const staff = [...byUser.values()].map(u => {
    const rate = u.hourly_rate || 0;
    const allDays = [...u.days.values()].sort((a, b) => a.date.localeCompare(b.date));
    // Group the person's days into Sat–Fri workweeks; OT/DT (daily + weekly-40 + 7th-day) are computed
    // PER WEEK, so each printed sheet shows a per-week subtotal and the grand total is their sum.
    const weekMap = new Map();
    for (const day of allDays) { const wk = tsSatWeekStart(day.date); if (!weekMap.has(wk)) weekMap.set(wk, []); weekMap.get(wk).push(day); }
    const weeks = [...weekMap.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([wk, wdays]) => {
      const daysMap = {}; for (const day of wdays) daysMap[day.date] = day.min;
      const sp = tsWeekSplit(daysMap);
      const wkMin = wdays.reduce((a, d) => a + d.min, 0);
      const gross = tsHrs(sp.reg) * rate + tsHrs(sp.ot) * rate * TS_OT_MULT + tsHrs(sp.dt) * rate * TS_DT_MULT;
      const dayRows = wdays.map(day => ({
        date: day.date, dow: day.dow, entries: day.entries,
        break_min: day.entries.reduce((a, e) => a + e.break_min, 0),
        break_over: day.entries.reduce((a, e) => a + e.break_over, 0),
        hours: tsHrs(day.min),
      }));
      return {
        week_start: wk, week_end: tsAddDays(wk, 6), days: dayRows,
        totals: {
          days: wdays.length, hours: tsHrs(wkMin), reg_hours: tsHrs(sp.reg), ot_hours: tsHrs(sp.ot), dt_hours: tsHrs(sp.dt),
          break_min: dayRows.reduce((a, d) => a + d.break_min, 0), break_over: dayRows.reduce((a, d) => a + d.break_over, 0),
          gross: Math.round(gross * 100) / 100,
        },
      };
    });
    const T = weeks.reduce((a, w) => ({
      min: a.min + Math.round(w.totals.hours * 60), reg: a.reg + w.totals.reg_hours, ot: a.ot + w.totals.ot_hours, dt: a.dt + w.totals.dt_hours,
      gross: a.gross + w.totals.gross, bmin: a.bmin + w.totals.break_min, bover: a.bover + w.totals.break_over, days: a.days + w.totals.days,
    }), { min: 0, reg: 0, ot: 0, dt: 0, gross: 0, bmin: 0, bover: 0, days: 0 });
    return {
      user_id: u.user_id, name: u.name, role: u.role, role_label: u.role_label, employee_code: u.employee_code,
      hourly_rate: rate, locations: [...u.locs].sort(), weeks,
      totals: {
        days: T.days, hours: Math.round(T.min / 60 * 100) / 100,
        reg_hours: Math.round(T.reg * 100) / 100, ot_hours: Math.round(T.ot * 100) / 100, dt_hours: Math.round(T.dt * 100) / 100,
        break_min: T.bmin, break_over: T.bover, gross: Math.round(T.gross * 100) / 100,
      },
    };
  }).sort((a, b) => a.name.localeCompare(b.name));

  res.json({
    start, end, requested_start: req0.start, requested_end: req0.end, snapped: req0.start !== start || req0.end !== end,
    location_id: locId ? Number(locId) : null, generated_at: new Date().toISOString(), ot_rule: detailOtRule, staff,
  });
});

// ── Analytics report (executive summary) ────────────────────────────────────
router.get('/analytics', requireRole(ROLES.REPORTS), (req, res) => {
  const { ids } = scope(req); const { start, end } = dateRange(req);
  const sconds = ['date(sale_date)>=?', 'date(sale_date)<=?'], sargs = [start, end];
  { const lc = locCond(ids, 'location_id', sargs); if (lc) sconds.push(lc); }
  const swhere = 'WHERE ' + sconds.join(' AND ');
  const rev = db.prepare(`SELECT ROUND(SUM(total_revenue),2) revenue, SUM(cover_count) covers FROM daily_sales ${swhere}`).get(...sargs);
  const trend = db.prepare(`SELECT sale_date day, ROUND(SUM(total_revenue),2) revenue FROM daily_sales ${swhere} GROUP BY sale_date ORDER BY sale_date`).all(...sargs);
  const lconds = ['date(d.sale_date)>=?', 'date(d.sale_date)<=?'], largs = [start, end];
  { const lc = locCond(ids, 'd.location_id', largs); if (lc) lconds.push(lc); }
  const byLocation = db.prepare(`SELECT l.name location, ROUND(SUM(d.total_revenue),2) revenue FROM daily_sales d
    JOIN locations l ON d.location_id=l.id WHERE ${lconds.join(' AND ')} GROUP BY l.id ORDER BY revenue DESC`).all(...largs);
  const tconds = ['t.work_date>=?', 't.work_date<=?', 't.worked_minutes IS NOT NULL'], targs = [start, end];
  { const lc = locCond(ids, 't.location_id', targs); if (lc) tconds.push(lc); }
  const labor = db.prepare(`SELECT ROUND(COALESCE(SUM(t.worked_minutes / 60.0 * u.hourly_rate),0),2) cost FROM time_entries t
    JOIN users u ON t.user_id=u.id WHERE ${tconds.join(' AND ')}`).get(...targs).cost;
  // Menu food-cost % (average across priced items). Menus are per-location, so scope to the
  // selected store(s)' menu + inventory costs; with no restriction, average across all stores.
  const costArgs = []; const costLc = locCond(ids, 'location_id', costArgs);
  const costs = {}; db.prepare(`SELECT item_name, AVG(unit_cost) c FROM inventory WHERE is_active=1 ${costLc ? 'AND ' + costLc : ''} GROUP BY item_name`).all(...costArgs).forEach(r => costs[r.item_name] = r.c || 0);
  const fps = [];
  const miArgs = []; const miLc = locCond(ids, 'location_id', miArgs);
  db.prepare(`SELECT id, price FROM menu_items WHERE is_active=1 AND price>0 ${miLc ? 'AND ' + miLc : ''}`).all(...miArgs).forEach(it => {
    const c = db.prepare(`SELECT item_name, quantity FROM recipe_ingredients WHERE menu_item_id=?`).all(it.id)
      .reduce((s, i) => s + i.quantity * (costs[i.item_name] || 0), 0);
    if (c > 0) fps.push(c / it.price * 100);
  });
  const foodPct = fps.length ? Math.round(fps.reduce((a, b) => a + b, 0) / fps.length * 10) / 10 : null;
  const invArgs = []; const invLc = locCond(ids, 'location_id', invArgs);
  const invVal = db.prepare(`SELECT ROUND(COALESCE(SUM(quantity*unit_cost),0),2) v FROM inventory
    WHERE is_active=1 ${invLc ? 'AND ' + invLc : ''}`).get(...invArgs).v;
  const revenue = rev.revenue || 0, days = trend.length || 1;
  res.json({
    start, end, revenue, covers: rev.covers || 0,
    avg_daily: Math.round(revenue / days * 100) / 100,
    avg_check: rev.covers ? Math.round(revenue / rev.covers * 100) / 100 : 0,
    best_location: byLocation[0] ? byLocation[0].location : null,
    lowest_location: byLocation.length > 1 ? byLocation[byLocation.length - 1].location : null,
    labor_cost: labor, labor_cost_pct: revenue ? Math.round(labor / revenue * 1000) / 10 : null,
    food_cost_pct: foodPct, inventory_value: invVal,
    revenue_trend: trend, by_location: byLocation,
  });
});

// ── Break-reminders report (compliance archive across locations) ────────────
// A cross-location roll-up of the break reminders staff were sent — proof, for
// audit, that everyone was reminded to take their breaks. Owner/admin/GM see
// every location; a single-store manager sees only their own.
router.get('/break-reminders', requireRole(ROLES.REPORTS), (req, res) => {
  const { ids } = scope(req); const { start, end } = dateRange(req);
  const conds = ['br.work_date>=?', 'br.work_date<=?'], args = [start, end];
  { const lc = locCond(ids, 'br.location_id', args); if (lc) conds.push(lc); }
  const rows = db.prepare(`SELECT br.id, br.work_date, br.break_time, br.sent_at, br.acknowledged_at,
    u.name, u.employee_code, l.name location, l.timezone
    FROM break_reminders br JOIN users u ON u.id=br.user_id JOIN locations l ON l.id=br.location_id
    WHERE ${conds.join(' AND ')} ORDER BY br.work_date DESC, l.name, br.break_time, u.name`).all(...args);
  const fmt = (tz, ts) => ts ? localTime(tz || DEFAULT_TZ, new Date(ts.replace(' ', 'T') + 'Z')) : null;
  const reminders = rows.map(r => ({
    id: r.id, work_date: r.work_date, location: r.location, name: r.name,
    employee_code: r.employee_code, break_time: r.break_time,
    sent_at: fmt(r.timezone, r.sent_at), acknowledged_at: fmt(r.timezone, r.acknowledged_at),
  }));
  res.json({
    start, end,
    total: reminders.length,
    acknowledged: reminders.filter(r => r.acknowledged_at).length,
    pending: reminders.filter(r => !r.acknowledged_at).length,
    reminders,
  });
});

// ── Break-compliance report (missed + over-limit breaks, for performance review) ──
// The durable history a manager pulls for a review: every SCHEDULED break a staffer
// never took (missed_breaks, written by the end-of-day sweep) and every break that
// ran over the 10-min limit (time_entry_breaks.over_limit_min). Per-staff counts plus
// a flat, dated per-incident list. Owner/admin/GM see all locations; a manager theirs.
router.get('/break-compliance', requireRole(ROLES.REPORTS), (req, res) => {
  const { ids, locId } = scope(req); const { start, end } = dateRange(req);

  const mConds = ['mb.work_date>=?', 'mb.work_date<=?'], mArgs = [start, end];
  { const lc = locCond(ids, 'mb.location_id', mArgs); if (lc) mConds.push(lc); }
  const missed = db.prepare(`SELECT mb.work_date, mb.scheduled_time, u.id user_id, u.name, u.employee_code, u.role, l.name location
    FROM missed_breaks mb JOIN users u ON u.id=mb.user_id JOIN locations l ON l.id=mb.location_id
    WHERE ${mConds.join(' AND ')}`).all(...mArgs);

  const lConds = ['te.work_date>=?', 'te.work_date<=?', 'b.break_in_at IS NOT NULL', 'b.over_limit_min>0'], lArgs = [start, end];
  { const lc = locCond(ids, 'te.location_id', lArgs); if (lc) lConds.push(lc); }
  const long = db.prepare(`SELECT te.work_date, b.break_out_at, b.minutes, b.over_limit_min,
      u.id user_id, u.name, u.employee_code, u.role, l.name location, l.timezone
    FROM time_entry_breaks b JOIN time_entries te ON te.id=b.time_entry_id
    JOIN users u ON u.id=te.user_id JOIN locations l ON l.id=te.location_id
    WHERE ${lConds.join(' AND ')}`).all(...lArgs);

  const byUser = new Map();
  const staffOf = (r) => {
    let u = byUser.get(r.user_id);
    if (!u) { u = { user_id: r.user_id, name: r.name, employee_code: r.employee_code, role: r.role, location: r.location, missed: 0, long: 0 }; byUser.set(r.user_id, u); }
    return u;
  };
  const incidents = [];
  for (const r of missed) {
    staffOf(r).missed++;
    incidents.push({ work_date: r.work_date, type: 'missed', user_id: r.user_id, name: r.name, employee_code: r.employee_code, location: r.location,
      time: r.scheduled_time || null, detail: `Scheduled ${r.scheduled_time || ''} break not taken` });
  }
  for (const r of long) {
    staffOf(r).long++;
    const at = r.break_out_at ? localTime(r.timezone || DEFAULT_TZ, new Date(r.break_out_at)) : null;
    incidents.push({ work_date: r.work_date, type: 'long', user_id: r.user_id, name: r.name, employee_code: r.employee_code, location: r.location,
      time: at, detail: `${r.minutes} min break — ${r.over_limit_min} over the limit` });
  }
  incidents.sort((a, b) => (a.work_date < b.work_date ? 1 : a.work_date > b.work_date ? -1 : a.name.localeCompare(b.name)));
  const by_staff = [...byUser.values()].sort((a, b) => (b.missed + b.long) - (a.missed + a.long) || a.name.localeCompare(b.name));

  res.json({
    start, end, location_id: locId ? Number(locId) : null,
    total_missed: missed.length, total_long: long.length,
    staff_affected: by_staff.length,
    by_staff, incidents,
  });
});

// ── Worked-Hours Acknowledgment status (who has / hasn't signed) ─────────────
// Current-state report (no date range): every active staff member and whether
// they've e-signed the CURRENT version of the one-time acknowledgment.
router.get('/hours-ack', requireRole(ROLES.REPORTS), (req, res) => {
  const { ids, locId } = scope(req);
  const conds = ['u.is_active=1'], args = [];
  { const lc = locCond(ids, 'u.location_id', args); if (lc) conds.push(lc); }
  const rows = db.prepare(`
    SELECT u.id user_id, u.name, u.role, u.location_id, l.name location,
           sp.employee_code, sp.job_title,
           a.version signed_version, a.lang, a.signed_at, a.document_id
    FROM users u
    LEFT JOIN locations l ON l.id=u.location_id
    LEFT JOIN staff_profiles sp ON sp.user_id=u.id
    LEFT JOIN staff_acknowledgments a ON a.id=(
      SELECT z.id FROM staff_acknowledgments z WHERE z.user_id=u.id AND z.policy='worked_hours' ORDER BY z.id DESC LIMIT 1)
    WHERE ${conds.join(' AND ')}
    ORDER BY u.name COLLATE NOCASE`).all(...args);
  const staff = rows.map(r => ({
    user_id: r.user_id, name: r.name, role: r.role,
    employee_code: r.employee_code || null, job_title: r.job_title || null,
    location: r.location || null, location_id: r.location_id || null,
    status: r.signed_version === ACK_VERSION ? 'signed' : (r.signed_version ? 'outdated' : 'unsigned'),
    signed_at: r.signed_at || null, lang: r.lang || null, signed_version: r.signed_version || null,
    has_document: !!r.document_id,
  }));
  const signed = staff.filter(s => s.status === 'signed').length;
  const unsigned = staff.filter(s => s.status === 'unsigned').length;
  const outdated = staff.filter(s => s.status === 'outdated').length;
  res.json({ version: ACK_VERSION, location_id: locId ? Number(locId) : null, total: staff.length, signed, unsigned, outdated, staff });
});

// ── Cross-location schedule conflicts (who's double-booked right now) ─────────
// Read-only scan: staff with overlapping WORK shifts at DIFFERENT locations on the
// same day, from today forward. Mirrors the scheduling guard in routes/schedule.js
// so managers can find and clean up conflicts that predate that control.
router.get('/schedule-conflicts', requireRole(ROLES.REPORTS), (req, res) => {
  const { ids, locId } = scope(req);
  const today = localDate(DEFAULT_TZ);
  const rows = db.prepare(`
    SELECT s.user_id, u.name, u.role, sp.employee_code, s.shift_date,
           s.location_id, l.name AS loc, s.start_time, s.end_time
    FROM shifts s JOIN users u ON u.id=s.user_id JOIN locations l ON l.id=s.location_id
    LEFT JOIN staff_profiles sp ON sp.user_id=u.id
    WHERE s.kind='work' AND s.start_time IS NOT NULL AND s.end_time IS NOT NULL AND s.shift_date>=?
    ORDER BY s.user_id, s.shift_date, s.start_time`).all(today);
  const toMin = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };
  const byKey = new Map();
  for (const r of rows) { const k = r.user_id + '|' + r.shift_date; if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(r); }
  const conflicts = [];
  for (const arr of byKey.values()) {
    for (let i = 0; i < arr.length; i++) for (let j = i + 1; j < arr.length; j++) {
      const a = arr[i], b = arr[j];
      if (a.location_id === b.location_id) continue;
      let as = toMin(a.start_time), ae = toMin(a.end_time); if (ae <= as) ae += 1440;
      let bs = toMin(b.start_time), be = toMin(b.end_time); if (be <= bs) be += 1440;
      if (as < be && bs < ae) {
        // Scope to what the viewer may see: a conflict is shown only when at least one of its
        // two stores is in scope (all stores for a see-all viewer, else the manager's stores).
        if (ids && !ids.includes(a.location_id) && !ids.includes(b.location_id)) continue;
        conflicts.push({
          user_id: a.user_id, name: a.name, role: a.role, employee_code: a.employee_code || null, date: a.shift_date,
          a: { location: a.loc, location_id: a.location_id, start: a.start_time, end: a.end_time },
          b: { location: b.loc, location_id: b.location_id, start: b.start_time, end: b.end_time },
        });
      }
    }
  }
  conflicts.sort((x, y) => x.date.localeCompare(y.date) || x.name.localeCompare(y.name));
  res.json({ as_of: today, location_id: locId ? Number(locId) : null, total: conflicts.length, staff_count: new Set(conflicts.map(c => c.user_id)).size, conflicts });
});

// ── Attendance exceptions (all locations) ────────────────────────────────────
// One list of the punch/break incidents leaders review for a date range, across
// every location (a location manager sees only their store): forgotten clock-OUTS
// (auto-closed at the scheduled end, or manager-closed), forgotten clock-INS (a
// manager had to punch them in), LATE clock-ins, MISSED breaks, and LONG (over-limit)
// breaks. Each incident row carries its type; totals + per-staff counts summarise them.
router.get('/attendance-exceptions', requireRole(ROLES.REPORTS), (req, res) => {
  const { ids, locId } = scope(req); const { start, end } = dateRange(req);
  const uid = staffFilter(req);   // optional: narrow to one staff member
  const sel = `u.id user_id, u.name, u.employee_code, u.role, l.name location, l.id location_id, l.timezone`;
  const teWhere = (extra) => {
    const conds = ['te.work_date>=?', 'te.work_date<=?', ...extra], args = [start, end];
    const lc = locCond(ids, 'te.location_id', args); if (lc) conds.push(lc);
    if (uid) { conds.push('te.user_id=?'); args.push(uid); }
    return { sql: conds.join(' AND '), args };
  };

  const fo = teWhere([`te.overrun_decision IN ('auto','forced')`, 'te.clock_out IS NOT NULL']);
  const forgotOut = db.prepare(`SELECT te.work_date, te.clock_out, te.overrun_decision, ${sel}
    FROM time_entries te JOIN users u ON u.id=te.user_id JOIN locations l ON l.id=te.location_id
    WHERE ${fo.sql}`).all(...fo.args);

  // A manager/lead punched them in (they didn't self-clock-in on the kiosk).
  const fi = teWhere(['te.opened_by IS NOT NULL', 'te.opened_by<>te.user_id']);
  const forgotIn = db.prepare(`SELECT te.work_date, te.clock_in, ${sel}
    FROM time_entries te JOIN users u ON u.id=te.user_id JOIN locations l ON l.id=te.location_id
    WHERE ${fi.sql}`).all(...fi.args);

  const la = teWhere(['COALESCE(te.late_minutes,0)>0']);
  const lates = db.prepare(`SELECT te.work_date, te.clock_in, te.late_minutes, ${sel}
    FROM time_entries te JOIN users u ON u.id=te.user_id JOIN locations l ON l.id=te.location_id
    WHERE ${la.sql}`).all(...la.args);

  const mConds = ['mb.work_date>=?', 'mb.work_date<=?'], mArgs = [start, end];
  { const lc = locCond(ids, 'mb.location_id', mArgs); if (lc) mConds.push(lc); }
  if (uid) { mConds.push('mb.user_id=?'); mArgs.push(uid); }
  const missed = db.prepare(`SELECT mb.work_date, mb.scheduled_time, u.id user_id, u.name, u.employee_code, u.role, l.name location, l.id location_id
    FROM missed_breaks mb JOIN users u ON u.id=mb.user_id JOIN locations l ON l.id=mb.location_id
    WHERE ${mConds.join(' AND ')}`).all(...mArgs);

  const lConds = ['te.work_date>=?', 'te.work_date<=?', 'b.break_in_at IS NOT NULL', 'b.over_limit_min>0'], lArgs = [start, end];
  { const lc = locCond(ids, 'te.location_id', lArgs); if (lc) lConds.push(lc); }
  if (uid) { lConds.push('te.user_id=?'); lArgs.push(uid); }
  const long = db.prepare(`SELECT te.work_date, b.break_out_at, b.minutes, b.over_limit_min, ${sel}
    FROM time_entry_breaks b JOIN time_entries te ON te.id=b.time_entry_id
    JOIN users u ON u.id=te.user_id JOIN locations l ON l.id=te.location_id
    WHERE ${lConds.join(' AND ')}`).all(...lArgs);

  // No-shows: a scheduled shift the staffer never worked (the no_shows sweep records these).
  const nsConds = ['ns.work_date>=?', 'ns.work_date<=?'], nsArgs = [start, end];
  { const lc = locCond(ids, 'ns.location_id', nsArgs); if (lc) nsConds.push(lc); }
  if (uid) { nsConds.push('ns.user_id=?'); nsArgs.push(uid); }
  const noshow = db.prepare(`SELECT ns.work_date, ns.start_time, ns.end_time, u.id user_id, u.name, u.employee_code, u.role, l.name location, l.id location_id
    FROM no_shows ns JOIN users u ON u.id=ns.user_id JOIN locations l ON l.id=ns.location_id
    WHERE ${nsConds.join(' AND ')}`).all(...nsArgs);

  const T = (tz, iso) => iso ? localTime(tz || DEFAULT_TZ, new Date(iso)) : null;
  const byUser = new Map();
  const bump = (r, key) => {
    let u = byUser.get(r.user_id);
    if (!u) { u = { user_id: r.user_id, name: r.name, employee_code: r.employee_code || null, role: r.role, location: r.location, no_show: 0, forgot_out: 0, forgot_in: 0, late: 0, missed_break: 0, long_break: 0 }; byUser.set(r.user_id, u); }
    u[key]++; return u;
  };
  const mk = (r, type, time, detail) => ({ work_date: r.work_date, type, user_id: r.user_id, name: r.name, employee_code: r.employee_code || null, role: r.role, location: r.location, location_id: r.location_id, time, detail });
  const incidents = [];
  for (const r of noshow) { bump(r, 'no_show'); incidents.push(mk(r, 'no_show', r.start_time || null, `No-show — scheduled ${r.start_time || ''}–${r.end_time || ''} shift, never clocked in`)); }
  for (const r of forgotOut) { bump(r, 'forgot_out'); const t = T(r.timezone, r.clock_out); incidents.push(mk(r, 'forgot_out', t, r.overrun_decision === 'forced' ? `Didn’t clock out — a manager closed the shift at ${t}` : `Didn’t clock out — auto-closed at the scheduled end (${t})`)); }
  for (const r of forgotIn) { bump(r, 'forgot_in'); const t = T(r.timezone, r.clock_in); incidents.push(mk(r, 'forgot_in', t, `Didn’t clock in — a manager clocked them in at ${t}`)); }
  for (const r of lates) { bump(r, 'late'); incidents.push(mk(r, 'late', T(r.timezone, r.clock_in), `Clocked in ${r.late_minutes} min late`)); }
  for (const r of missed) { bump(r, 'missed_break'); incidents.push(mk(r, 'missed_break', r.scheduled_time || null, `Scheduled ${r.scheduled_time || ''} break not taken`.replace('  ', ' '))); }
  for (const r of long) { bump(r, 'long_break'); incidents.push(mk(r, 'long_break', T(r.timezone, r.break_out_at), `${r.minutes} min break — ${r.over_limit_min} over the limit`)); }

  incidents.sort((a, b) => (a.work_date < b.work_date ? 1 : a.work_date > b.work_date ? -1 : (a.location || '').localeCompare(b.location || '') || a.name.localeCompare(b.name)));
  const by_staff = [...byUser.values()].map(u => ({ ...u, total: u.no_show + u.forgot_out + u.forgot_in + u.late + u.missed_break + u.long_break }))
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  const totals = { no_show: noshow.length, forgot_out: forgotOut.length, forgot_in: forgotIn.length, late: lates.length, missed_break: missed.length, long_break: long.length };
  totals.all = totals.no_show + totals.forgot_out + totals.forgot_in + totals.late + totals.missed_break + totals.long_break;
  res.json({ start, end, location_id: locId ? Number(locId) : null, user_id: uid, staff_options: staffOptions(ids), totals, staff_affected: by_staff.length, by_staff, incidents });
});

// ── No-shows report (scheduled but never came to work) ───────────────────────
// A focused view of the no_shows ledger: every scheduled WORK shift a staffer never clocked into,
// shown WITH the actual shift they were scheduled for — date, scheduled start–end, scheduled hours,
// and the position(s) assigned on that shift. No hours are ever counted for a no-show, so this is the
// accountability record of who didn't come in and what they were supposed to work.
router.get('/no-shows', requireRole(ROLES.REPORTS), (req, res) => {
  const { ids, locId } = scope(req); const { start, end } = dateRange(req);
  const conds = ['ns.work_date>=?', 'ns.work_date<=?'], args = [start, end];
  { const lc = locCond(ids, 'ns.location_id', args); if (lc) conds.push(lc); }
  const rows = db.prepare(`SELECT ns.work_date, ns.start_time, ns.end_time, ns.scheduled_minutes, ns.shift_id,
      u.id user_id, u.name, u.employee_code, u.role, l.name location, l.id location_id
    FROM no_shows ns JOIN users u ON u.id=ns.user_id JOIN locations l ON l.id=ns.location_id
    WHERE ${conds.join(' AND ')}
    ORDER BY ns.work_date DESC, l.name, ns.start_time, u.name`).all(...args);
  // Position(s) scheduled on each missed shift (cached per shift_id).
  const jobStmt = db.prepare(`SELECT j.name FROM shift_jobs sj JOIN jobs j ON j.id=sj.job_id WHERE sj.shift_id=? ORDER BY j.name`);
  const posCache = new Map();
  const positionsFor = (sid) => {
    if (!sid) return [];
    if (!posCache.has(sid)) posCache.set(sid, jobStmt.all(sid).map(x => x.name).filter(Boolean));
    return posCache.get(sid);
  };
  const hhmm = (s) => (s ? String(s).slice(0, 5) : null);
  const incidents = rows.map(r => ({
    work_date: r.work_date, user_id: r.user_id, name: r.name, employee_code: r.employee_code || null,
    role: r.role, location: r.location, location_id: r.location_id,
    start_time: hhmm(r.start_time), end_time: hhmm(r.end_time),
    scheduled_minutes: r.scheduled_minutes || 0, positions: positionsFor(r.shift_id),
  }));
  const byUser = new Map();
  for (const i of incidents) {
    let u = byUser.get(i.user_id);
    if (!u) { u = { user_id: i.user_id, name: i.name, employee_code: i.employee_code, role: i.role, location: i.location, no_shows: 0, scheduled_minutes: 0 }; byUser.set(i.user_id, u); }
    u.no_shows++; u.scheduled_minutes += i.scheduled_minutes;
  }
  const by_staff = [...byUser.values()].sort((a, b) => b.no_shows - a.no_shows || a.name.localeCompare(b.name));
  const totals = {
    no_shows: incidents.length, staff_affected: by_staff.length,
    scheduled_minutes: incidents.reduce((a, i) => a + i.scheduled_minutes, 0),
  };
  res.json({ start, end, location_id: locId ? Number(locId) : null, totals, by_staff, incidents });
});

// ── Shift detail (a per-shift attendance report, grouped by staff) ────────────
// Like the Time Clock board but across a date range: for every scheduled shift it pairs the
// staffer's punches to that shift and shows scheduled vs worked hours, late, long break, forgot
// clock-in / clock-out, and NO-SHOW (scheduled but never clocked in). Unscheduled punches show too.
const sdHhmm = (s) => { const m = /^(\d{1,2}):(\d{2})/.exec(s || ''); return m ? (+m[1]) * 60 + (+m[2]) : null; };
const sdMinOfDay = (tz, d) => { const p = new Intl.DateTimeFormat('en-US', { timeZone: tz || DEFAULT_TZ, hour12: false, hour: '2-digit', minute: '2-digit' }).formatToParts(d); return (Number(p.find(x => x.type === 'hour').value) % 24) * 60 + Number(p.find(x => x.type === 'minute').value); };
const sdBlockEnd = (b) => (b.eMin <= b.sMin ? b.eMin + 1440 : b.eMin);      // minutes, overnight-aware
router.get('/shift-detail', requireRole(ROLES.REPORTS), (req, res) => {
  const { ids, locId } = scope(req); const { start, end } = dateRange(req);
  const uid = staffFilter(req);   // optional: narrow to one staff member
  const sConds = ["s.kind='work'", 's.start_time IS NOT NULL', 's.end_time IS NOT NULL', 's.shift_date>=?', 's.shift_date<=?'], sArgs = [start, end];
  { const lc = locCond(ids, 's.location_id', sArgs); if (lc) sConds.push(lc); }
  if (uid) { sConds.push('s.user_id=?'); sArgs.push(uid); }
  const shifts = db.prepare(`SELECT s.id shift_id, s.user_id, u.name, u.employee_code, u.role, s.shift_date, s.start_time, s.end_time, s.location_id, l.name loc, l.timezone,
      (SELECT j.name FROM shift_jobs sj JOIN jobs j ON j.id=sj.job_id WHERE sj.shift_id=s.id ORDER BY j.name LIMIT 1) job
    FROM shifts s JOIN users u ON u.id=s.user_id JOIN locations l ON l.id=s.location_id
    WHERE ${sConds.join(' AND ')}`).all(...sArgs);
  const eConds = ['te.work_date>=?', 'te.work_date<=?'], eArgs = [start, end];
  { const lc = locCond(ids, 'te.location_id', eArgs); if (lc) eConds.push(lc); }
  if (uid) { eConds.push('te.user_id=?'); eArgs.push(uid); }
  const entries = db.prepare(`SELECT te.id, te.user_id, u.name, u.employee_code, u.role, te.work_date, te.clock_in, te.clock_out,
      te.worked_minutes, te.scheduled_minutes, te.late_minutes, te.overrun_decision, te.opened_by, te.location_id, l.name loc, l.timezone,
      (SELECT COALESCE(SUM(over_limit_min),0) FROM time_entry_breaks b WHERE b.time_entry_id=te.id AND b.break_in_at IS NOT NULL) long_break_min,
      (SELECT COALESCE(SUM(minutes),0) FROM time_entry_breaks b WHERE b.time_entry_id=te.id AND b.break_in_at IS NOT NULL) break_min,
      (SELECT COUNT(*) FROM time_entry_breaks b WHERE b.time_entry_id=te.id AND b.break_in_at IS NOT NULL) breaks_count
    FROM time_entries te JOIN users u ON u.id=te.user_id JOIN locations l ON l.id=te.location_id
    WHERE ${eConds.join(' AND ')}`).all(...eArgs);
  // Individual break punches (start time + over-limit) per entry, for the break-time display.
  const brkArgs = [start, end]; const brkLc = locCond(ids, 'te.location_id', brkArgs); if (uid) brkArgs.push(uid);
  const brkRows = db.prepare(`SELECT b.time_entry_id, b.break_out_at, COALESCE(b.over_limit_min,0) over_min
    FROM time_entry_breaks b JOIN time_entries te ON te.id=b.time_entry_id
    WHERE te.work_date>=? AND te.work_date<=? ${brkLc ? 'AND ' + brkLc : ''} ${uid ? 'AND te.user_id=?' : ''} AND b.break_in_at IS NOT NULL
    ORDER BY b.break_out_at`).all(...brkArgs);
  const breaksByEntry = new Map();
  for (const b of brkRows) { if (!breaksByEntry.has(b.time_entry_id)) breaksByEntry.set(b.time_entry_id, []); breaksByEntry.get(b.time_entry_id).push(b); }
  // Missed scheduled breaks (the durable record) per (user, date) → attach to its shift via shift_id.
  const mbArgs = [start, end]; const mbLc = locCond(ids, 'mb.location_id', mbArgs); if (uid) mbArgs.push(uid);
  const mbRows = db.prepare(`SELECT mb.user_id, mb.work_date, mb.scheduled_time, sb.shift_id
    FROM missed_breaks mb LEFT JOIN shift_breaks sb ON sb.id=mb.shift_break_id
    WHERE mb.work_date>=? AND mb.work_date<=? ${mbLc ? 'AND ' + mbLc : ''} ${uid ? 'AND mb.user_id=?' : ''}`).all(...mbArgs);
  const missedByUD = new Map();
  for (const m of mbRows) { const k = m.user_id + '|' + m.work_date; if (!missedByUD.has(k)) missedByUD.set(k, []); missedByUD.get(k).push(m); }

  const blocksByUD = new Map(), entriesByUD = new Map(), umeta = new Map();
  const metaOf = (o, job) => { if (!umeta.has(o.user_id)) umeta.set(o.user_id, { user_id: o.user_id, name: o.name, employee_code: o.employee_code || null, role: o.role, location: o.loc, job: job || null }); else if (job && !umeta.get(o.user_id).job) umeta.get(o.user_id).job = job; return umeta.get(o.user_id); };
  for (const s of shifts) { metaOf(s, s.job); const k = s.user_id + '|' + s.shift_date; if (!blocksByUD.has(k)) blocksByUD.set(k, []); blocksByUD.get(k).push({ shift_id: s.shift_id, start: s.start_time, end: s.end_time, sMin: sdHhmm(s.start_time), eMin: sdHhmm(s.end_time), loc: s.loc, tz: s.timezone, entries: [] }); }
  for (const e of entries) { metaOf(e); const k = e.user_id + '|' + e.work_date; if (!entriesByUD.has(k)) entriesByUD.set(k, []); entriesByUD.get(k).push(e); }
  const pick = (blocks, ci) => { if (!blocks.length) return null; const inside = blocks.find(b => ci >= b.sMin && ci <= sdBlockEnd(b)); return inside || blocks.find(b => b.sMin >= ci) || blocks[blocks.length - 1]; };

  const now = new Date();
  const perUser = new Map();
  const ensureU = (uid) => { if (!perUser.has(uid)) { const m = umeta.get(uid); perUser.set(uid, { ...m, rows: [], totals: { scheduled_min: 0, worked_min: 0, late: 0, long_break: 0, missed_break: 0, forgot_in: 0, forgot_out: 0, no_show: 0, shifts: 0 } }); } return perUser.get(uid); };
  const breakTimesOf = (block, tz) => { const out = []; for (const e of block.entries) for (const bk of (breaksByEntry.get(e.id) || [])) out.push({ time: localTime(tz, new Date(bk.break_out_at)), over: bk.over_min || 0 }); return out; };
  for (const key of new Set([...blocksByUD.keys(), ...entriesByUD.keys()])) {
    const [uidStr, date] = key.split('|'); const uid = +uidStr;
    const blocks = blocksByUD.get(key) || [];
    const es = entriesByUD.get(key) || [];
    const missed = missedByUD.get(key) || [];     // missed scheduled breaks for this (user, date)
    const missedForShift = (sid) => missed.filter(m => String(m.shift_id) === String(sid)).length;
    const U = ensureU(uid);
    U.totals.missed_break += missed.length;
    const used = new Set();
    for (const e of es) { const b = pick(blocks, sdMinOfDay(e.timezone, new Date(e.clock_in))); if (b) { b.entries.push(e); used.add(e.id); } }
    for (const b of blocks) {
      const tz = b.tz || DEFAULT_TZ, schedMin = sdBlockEnd(b) - b.sMin;
      U.totals.scheduled_min += schedMin; U.totals.shifts++;
      if (b.entries.length) {
        const ein = b.entries.slice().sort((x, y) => new Date(x.clock_in) - new Date(y.clock_in));
        const worked = b.entries.reduce((a, e) => a + (e.worked_minutes || 0), 0);
        // Lateness is the FIRST clock-in to this shift — a later re-punch (e.g. clock out then back
        // in during the shift) isn't a fresh "late", so don't take the max across punches.
        const late = ein[0].late_minutes || 0;
        const longBreak = b.entries.reduce((a, e) => a + (e.long_break_min || 0), 0);
        const breakMin = b.entries.reduce((a, e) => a + (e.break_min || 0), 0);
        const forgotOut = b.entries.some(e => ['auto', 'forced'].includes(e.overrun_decision) && e.clock_out) ? 1 : 0;
        const forgotIn = b.entries.some(e => e.opened_by != null && String(e.opened_by) !== String(uid)) ? 1 : 0;
        const open = b.entries.some(e => !e.clock_out) ? 1 : 0;
        const last = ein[ein.length - 1];
        U.rows.push({ date, loc: b.loc, block_start: b.start, block_end: b.end, scheduled_min: schedMin,
          clock_in: localTime(tz, new Date(ein[0].clock_in)), clock_out: last.clock_out ? localTime(tz, new Date(last.clock_out)) : null,
          worked_min: worked, late_min: late, long_break_min: longBreak, break_min: breakMin, break_times: breakTimesOf(b, tz), missed_break: missedForShift(b.shift_id),
          forgot_in: forgotIn, forgot_out: forgotOut, no_show: 0, unscheduled: 0, open, status: open ? 'open' : 'worked' });
        U.totals.worked_min += worked;
        if (late > 0) U.totals.late++; if (longBreak > 0) U.totals.long_break++; if (forgotIn) U.totals.forgot_in++; if (forgotOut) U.totals.forgot_out++;
      } else {
        const todayLocal = localDate(tz);
        const past = date < todayLocal || (date === todayLocal && sdMinOfDay(tz, now) > sdBlockEnd(b));
        U.rows.push({ date, loc: b.loc, block_start: b.start, block_end: b.end, scheduled_min: schedMin,
          clock_in: null, clock_out: null, worked_min: 0, late_min: 0, long_break_min: 0, break_min: 0, break_times: [], missed_break: missedForShift(b.shift_id),
          forgot_in: 0, forgot_out: 0, no_show: past ? 1 : 0, unscheduled: 0, open: 0, status: past ? 'no_show' : 'scheduled' });
        if (past) U.totals.no_show++;
      }
    }
    for (const e of es) {
      if (used.has(e.id)) continue;
      const tz = e.timezone || DEFAULT_TZ;
      const forgotOut = ['auto', 'forced'].includes(e.overrun_decision) && e.clock_out ? 1 : 0;
      const forgotIn = e.opened_by != null && String(e.opened_by) !== String(uid) ? 1 : 0;
      U.rows.push({ date, loc: e.loc, block_start: null, block_end: null, scheduled_min: 0,
        clock_in: localTime(tz, new Date(e.clock_in)), clock_out: e.clock_out ? localTime(tz, new Date(e.clock_out)) : null,
        worked_min: e.worked_minutes || 0, late_min: e.late_minutes || 0, long_break_min: e.long_break_min || 0, break_min: e.break_min || 0,
        break_times: (breaksByEntry.get(e.id) || []).map(bk => ({ time: localTime(tz, new Date(bk.break_out_at)), over: bk.over_min || 0 })), missed_break: 0,
        forgot_in: forgotIn, forgot_out: forgotOut, no_show: 0, unscheduled: 1, open: e.clock_out ? 0 : 1, status: 'unscheduled' });
      U.totals.worked_min += e.worked_minutes || 0; U.totals.shifts++;
      if ((e.late_minutes || 0) > 0) U.totals.late++; if ((e.long_break_min || 0) > 0) U.totals.long_break++; if (forgotIn) U.totals.forgot_in++; if (forgotOut) U.totals.forgot_out++;
    }
  }
  const staff = [...perUser.values()].map(u => ({ ...u, rows: u.rows.sort((a, b) => a.date.localeCompare(b.date) || String(a.block_start || '~').localeCompare(String(b.block_start || '~'))) })).sort((a, b) => a.name.localeCompare(b.name));
  const T = { staff: staff.length, scheduled_min: 0, worked_min: 0, late: 0, long_break: 0, missed_break: 0, forgot_in: 0, forgot_out: 0, no_show: 0, shifts: 0 };
  for (const u of staff) for (const k of Object.keys(T)) if (k !== 'staff') T[k] += (u.totals[k] || 0);
  res.json({ start, end, location_id: locId ? Number(locId) : null, user_id: uid, staff_options: staffOptions(ids), totals: T, staff });
});

// ── Alerts Log ───────────────────────────────────────────────────────────────
// The searchable archive of operational alerts (timeclock exceptions, waitlist auto-clears,
// distribution order/cancellation notices) that used to flood Nha Le's inbox. Filter by date
// range (on the local alert_date), staff name, category and type; managers are scoped to their
// own location, admins/exec see all (or filter by location_id). Newest first, capped.
const OPS_ALERT_CAP = 3000;
router.get('/ops-alerts', requireRole(ROLES.REPORTS), (req, res) => {
  const { ids, locId } = scope(req);
  const { start, end } = dateRange(req);
  const conds = ['a.alert_date>=?', 'a.alert_date<=?'], args = [start, end];
  { const lc = locCond(ids, 'a.location_id', args); if (lc) conds.push(lc); }
  if (req.query.category) { conds.push('a.category=?'); args.push(String(req.query.category)); }
  if (req.query.type) { conds.push('a.type=?'); args.push(String(req.query.type)); }
  const staffQ = String(req.query.staff || '').trim();
  if (staffQ) { conds.push('a.staff_name LIKE ?'); args.push('%' + staffQ + '%'); }
  const where = conds.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) c FROM ops_alerts a WHERE ${where}`).get(...args).c;
  const rows = db.prepare(`SELECT a.id, a.created_at, a.alert_date, a.category, a.type, a.location_id, a.staff_id, a.staff_name,
      a.subject, a.body, l.name AS location
    FROM ops_alerts a LEFT JOIN locations l ON l.id=a.location_id
    WHERE ${where} ORDER BY a.created_at DESC, a.id DESC LIMIT ${OPS_ALERT_CAP}`).all(...args);
  // Breakdown by type + by category over the (filtered) set, for the summary tiles.
  const byType = db.prepare(`SELECT COALESCE(a.type,'(none)') type, COUNT(*) c FROM ops_alerts a WHERE ${where} GROUP BY a.type ORDER BY c DESC`).all(...args);
  const byCategory = db.prepare(`SELECT COALESCE(a.category,'(none)') category, COUNT(*) c FROM ops_alerts a WHERE ${where} GROUP BY a.category ORDER BY c DESC`).all(...args);
  // The distinct types/categories that exist at all (for the filter dropdowns), ignoring current filters.
  const allTypes = db.prepare(`SELECT DISTINCT type FROM ops_alerts WHERE type IS NOT NULL ORDER BY type`).all().map(r => r.type);
  const allCategories = db.prepare(`SELECT DISTINCT category FROM ops_alerts WHERE category IS NOT NULL ORDER BY category`).all().map(r => r.category);
  res.json({
    start, end, location_id: locId ? Number(locId) : null,
    total, returned: rows.length, truncated: total > rows.length,
    by_type: byType, by_category: byCategory, types: allTypes, categories: allCategories, rows,
  });
});

module.exports = router;
