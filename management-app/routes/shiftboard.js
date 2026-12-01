// Full-screen Shift Board (/shiftboard/<slug>) — a no-login, always-on TV display for the back
// office / break room that shows TODAY's scheduled staff for ONE store and, at a glance, who is
// on time, who clocked in late, who's on a break (and whether it ran long), and who forgot/owes a
// break. It's READ-ONLY (a wall screen mutates nothing) and pinned to a store by its URL slug,
// like the clock kiosk and the Floor Board. The point is visibility: when everyone can see that a
// punch was late or a break ran long, the issue tends not to repeat.
const express = require('express');
const db = require('../db/database');
const { normSlug } = require('../lib/slug');
const { localDate, localTime, DEFAULT_TZ } = require('../lib/tz');

const router = express.Router();

// Thresholds (env-tunable, with the same defaults the clock kiosk uses).
const LATE_GRACE_MIN = parseInt(process.env.LATE_GRACE_MIN || '', 10) || 5;       // minutes past start before "late"
const BREAK_LIMIT_MIN = parseInt(process.env.BREAK_LIMIT_MIN || '', 10) || 10;     // a break over this is "long"
const BREAK_SOON_LEAD_MIN = parseInt(process.env.BREAK_SOON_LEAD_MIN || '', 10) || 10; // flash + flag an upcoming break this early
const BREAK_MISS_GRACE_MIN = parseInt(process.env.BREAK_MISS_GRACE_MIN || '', 10) || 15; // scheduled break this overdue → "missed"
const BREAK_DUE_AFTER_MIN = parseInt(process.env.BREAK_DUE_AFTER_MIN || '', 10) || 240;  // earns a rest break per this many worked minutes (CA ~4h)
const TASK_SOON_LEAD_MIN = parseInt(process.env.TASK_SOON_LEAD_MIN || '', 10) || 5;       // flash the row this many min before a timed task's start (until started/missed)
const TASK_MISS_GRACE_MIN = parseInt(process.env.TASK_MISS_GRACE_MIN || '', 10) || 15;    // overdue this long & still not started → "missed task" (flash stops, a dot shows instead)
const OUT_GRACE_MIN = parseInt(process.env.OUT_GRACE_MIN || '', 10) || 20;                 // still clocked in this long past shift end → "forgot to clock out" (Out cell turns red)
// "Issues only" display mode — how long a RESOLVED issue lingers on the board as a reminder before it clears.
const LATE_LINGER_MIN = parseInt(process.env.SB_LATE_LINGER_MIN || '', 10) || 10;          // a late staffer who has now clocked in stays up this long
const LONGBREAK_LINGER_MIN = parseInt(process.env.SB_LONGBREAK_LINGER_MIN || '', 10) || 10; // a staffer back from an over-limit break stays up this long
const MISSED_LINGER_MIN = parseInt(process.env.SB_MISSED_LINGER_MIN || '', 10) || 10;      // a missed break flashes this long after it's detected, then clears

// Light per-IP abuse guard (a TV polls on a timer; allow generous headroom).
const rate = new Map();
router.use((req, res, next) => {
  const ip = req.ip || 'x', now = Date.now(), e = rate.get(ip);
  if (!e || now - e.t > 60000) { rate.set(ip, { n: 1, t: now }); return next(); }
  if (e.n >= 240) return res.status(429).json({ ok: false, error: 'Too many requests — please wait a moment.' });
  e.n++; next();
});

const locBySlug = (slug) => db.prepare(`SELECT id, name, slug, timezone FROM locations WHERE is_active=1`).all()
  .find(l => normSlug(l.slug || '') === normSlug(slug) || normSlug(l.name) === normSlug(slug)) || null;

const hhmmToMin = (s) => { const m = /^(\d{1,2}):(\d{2})/.exec(s || ''); return m ? (+m[1]) * 60 + (+m[2]) : null; };
function localMinOfDay(tz, d) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour12: false, hour: '2-digit', minute: '2-digit' }).formatToParts(d);
  return (Number(p.find(x => x.type === 'hour').value) % 24) * 60 + Number(p.find(x => x.type === 'minute').value);
}
const hhmm = (s) => (s ? String(s).slice(0, 5) : null);

// The picker (bare /shiftboard): every active location.
router.get('/locations', (req, res) => {
  const rows = db.prepare(`SELECT id, name, slug FROM locations WHERE is_active=1 ORDER BY name`).all();
  res.json({ ok: true, locations: rows.map(r => ({ id: r.id, name: r.name, slug: r.slug || normSlug(r.name) })) });
});

// The board: today's scheduled staff + live clock / break status for one store.
router.get('/board', (req, res) => {
  const loc = locBySlug(req.query.slug);
  if (!loc) return res.status(404).json({ ok: false, error: 'Unknown Shift Board link.' });
  const tz = loc.timezone || DEFAULT_TZ;
  const date = localDate(tz);
  const now = new Date();
  const nowMin = localMinOfDay(tz, now);
  const toLocalHHMM = (iso) => { const m = localMinOfDay(tz, new Date(iso)); return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); };

  // Everyone scheduled to work here today, ONE ROW PER SHIFT BLOCK (a split shift — e.g.
  // 10:00–14:00 and 17:00–20:00 — yields two rows, both shown). Only people with a scheduled
  // shift here today appear on the board.
  const schedRows = db.prepare(`
    SELECT s.user_id, u.name, s.start_time, s.end_time
    FROM shifts s
    JOIN users u ON u.id = s.user_id
    WHERE s.location_id=? AND s.shift_date=? AND s.kind='work' AND s.published=1
    ORDER BY u.name, s.start_time`).all(loc.id, date);

  // TODAY's time entries here only — the board always shows current-day information, so a stale
  // punch left open from a previous day (someone who forgot to clock out) is NOT carried over and
  // never shows up as today's clock-in. (Unscheduled punches don't put anyone on the board either.)
  const entries = db.prepare(`SELECT te.*, u.name
    FROM time_entries te JOIN users u ON u.id=te.user_id
    WHERE te.location_id=? AND te.work_date=?
    ORDER BY te.id`).all(loc.id, date);

  // Scheduled break times for a user today (manager-set breaks that trigger reminders).
  const schedBreaksStmt = db.prepare(`SELECT sb.start_time FROM shift_breaks sb
    JOIN shifts s ON s.id=sb.shift_id AND s.kind='work' AND s.published=1
    WHERE s.user_id=? AND s.location_id=? AND s.shift_date=? AND sb.start_time IS NOT NULL AND sb.start_time<>''`);
  // All break punches for a time entry.
  const breaksStmt = db.prepare(`SELECT break_out_at, break_in_at, minutes, over_limit_min FROM time_entry_breaks WHERE time_entry_id=? ORDER BY id`);
  // Today's specific day-tasks assigned to a user at this store (code + scheduled start + progress).
  const tasksStmt = db.prepare(`SELECT j.code, j.name, ta.task_time, ta.started_at, ta.done
    FROM task_assignments ta JOIN jobs j ON j.id=ta.job_id
    WHERE ta.location_id=? AND ta.task_date=? AND ta.user_id=? AND j.kind='specific'
    ORDER BY (ta.task_time IS NULL OR ta.task_time=''), ta.task_time, j.code`);

  // One entry per user (prefer the one still open, else the latest).
  const entryByUser = {};
  for (const e of entries) {
    const cur = entryByUser[e.user_id];
    if (!cur) { entryByUser[e.user_id] = e; continue; }
    if (cur.clock_out && !e.clock_out) entryByUser[e.user_id] = e;       // open beats closed
    else if ((cur.clock_out ? 1 : 0) === (e.clock_out ? 1 : 0) && e.id > cur.id) entryByUser[e.user_id] = e;
  }

  // One entry per scheduled user, collecting ALL their shift blocks for the day.
  const byId = {};
  for (const r of schedRows) {
    if (!byId[r.user_id]) byId[r.user_id] = { user_id: r.user_id, name: r.name, blocks: [] };
    if (r.start_time) byId[r.user_id].blocks.push({ start: hhmm(r.start_time), end: hhmm(r.end_time) });
  }

  const staff = Object.values(byId).map(p => {
    const e = entryByUser[p.user_id] || null;
    const blocks = (p.blocks || []).slice().sort((a, b) => String(a.start).localeCompare(String(b.start)));
    const shift_start = blocks.length ? blocks[0].start : null;                                  // earliest block start
    const shift_end = blocks.reduce((mx, b) => (hhmmToMin(b.end) > hhmmToMin(mx || '00:00') ? b.end : mx), blocks.length ? blocks[0].end : null);
    const startMin = shift_start != null ? hhmmToMin(shift_start) : null;

    // Clock status.
    let status = 'not_in';
    let clock_in = null, clock_out = null, worked_min = 0, late_min = 0;
    let on_break = false, break_elapsed_min = 0, break_over_now = 0, break_start = null;
    let breaks_taken = 0, break_total_min = 0, break_over_total = 0, longBreakReturnMin = null;
    const breaks = [];   // completed breaks: { at:'HH:MM', minutes, over }
    const flags = [];

    if (e) {
      clock_in = localTime(tz, new Date(e.clock_in));
      late_min = e.late_minutes || 0;
      if (e.clock_out) {
        status = 'out';
        clock_out = localTime(tz, new Date(e.clock_out));
        worked_min = e.worked_minutes || 0;
      } else {
        status = 'in';
        worked_min = Math.max(0, Math.round((now.getTime() - new Date(e.clock_in).getTime()) / 60000));
      }
      // Breaks on this entry.
      for (const b of breaksStmt.all(e.id)) {
        if (b.break_in_at) {
          breaks_taken++; break_total_min += (b.minutes || 0); break_over_total += (b.over_limit_min || 0);
          breaks.push({ at: toLocalHHMM(b.break_out_at), minutes: b.minutes || 0, over: b.over_limit_min || 0 });
          if ((b.over_limit_min || 0) > 0) { const rm = localMinOfDay(tz, new Date(b.break_in_at)); if (longBreakReturnMin == null || rm > longBreakReturnMin) longBreakReturnMin = rm; }
        } else {
          on_break = true; status = 'on_break';
          break_start = toLocalHHMM(b.break_out_at);
          break_elapsed_min = Math.max(0, Math.round((now.getTime() - new Date(b.break_out_at).getTime()) / 60000));
          break_over_now = Math.max(0, break_elapsed_min - BREAK_LIMIT_MIN);
        }
      }
    }

    // Late — either clocked in late (stored on the entry, persists all day), or scheduled,
    // still not in, and already past their start (so a no-show reads as late right away).
    let not_in_late = 0;
    if (status === 'not_in' && startMin != null) {
      const over = nowMin - startMin;
      if (over > LATE_GRACE_MIN) { not_in_late = over; late_min = over; }
    }

    // Scheduled break times the manager set (shown on the board; drive the 10-min flash,
    // the "break in N" heads-up, and "break missed"). Sorted HH:MM list + minutes.
    const sched_breaks = schedBreaksStmt.all(p.user_id, loc.id, date).map(r => hhmm(r.start_time)).filter(Boolean).sort();
    const schedMins = sched_breaks.map(hhmmToMin);
    let break_soon_min = null, break_missed = false, next_break = null;
    const upcoming = schedMins.filter(m => m >= nowMin).sort((a, b) => a - b)[0];
    if (upcoming != null) next_break = sched_breaks[schedMins.indexOf(upcoming)];
    if (status === 'in' && !on_break) {
      // Flash/flag the next scheduled break only if they still owe one up to that slot.
      const dueBySlot = schedMins.filter(m => m <= (upcoming != null ? upcoming : -1)).length;
      if (upcoming != null && upcoming - nowMin <= BREAK_SOON_LEAD_MIN && breaks_taken < dueBySlot) break_soon_min = upcoming - nowMin;
      const overdueCount = schedMins.filter(m => nowMin - m > BREAK_MISS_GRACE_MIN).length;
      if (overdueCount > breaks_taken) break_missed = true;
    }

    // "Due a break" heuristic — works even when no break times were scheduled: a rest break
    // is earned per ~4 worked hours, so flag anyone on the clock who's earned more than they've
    // taken (and isn't already on break, about to take one, or flagged as having missed one).
    const breaks_earned = Math.floor(worked_min / BREAK_DUE_AFTER_MIN);
    const break_due = status === 'in' && !on_break && breaks_earned > breaks_taken && !break_missed && break_soon_min == null;

    const long_break = break_over_now > 0 || break_over_total > 0;

    // "Forgot to clock out" — still on the clock well past the shift's end (the latest block end),
    // so they never punched out. Only for normal same-day shifts (skip overnight, where end < start),
    // and never once they've actually clocked out. Drives the red "no out" Out pill on the board.
    const endMin = shift_end != null ? hhmmToMin(shift_end) : null;
    const forgot_out = status === 'in' && startMin != null && endMin != null
      && endMin >= startMin && (nowMin - endMin) > OUT_GRACE_MIN;

    // ── "Issues only" display window ──────────────────────────────────────────
    // The board can be set to show ONLY staff who need attention right now (hiding everyone on time).
    // A staffer shows while any condition below holds; the "linger" windows keep a RESOLVED issue up
    // for ~10 min as a reminder, then it clears on its own.
    const clockInMin = clock_in != null ? hhmmToMin(clock_in) : null;
    const since = (m) => (m != null ? nowMin - m : null);                 // minutes since a time-of-day
    const inWindow = (m, win) => { const d2 = since(m); return d2 != null && d2 >= 0 && d2 <= win; };
    const late_linger = late_min > 0 && status === 'in' && inWindow(clockInMin, LATE_LINGER_MIN);   // late but now clocked in
    const long_break_linger = inWindow(longBreakReturnMin, LONGBREAK_LINGER_MIN);                   // back from an over-limit break
    // Missed break: flash from the moment it's detected (scheduled + grace) for MISSED_LINGER_MIN.
    let missed_now = false;
    if (break_missed) {
      const overdue = schedMins.filter(m => nowMin - m > BREAK_MISS_GRACE_MIN).sort((a, b) => a - b);
      const uncovered = overdue.slice(breaks_taken);                      // not covered by breaks actually taken
      if (uncovered.length) missed_now = inWindow(uncovered[uncovered.length - 1] + BREAK_MISS_GRACE_MIN, MISSED_LINGER_MIN);
    }
    const show_on_issues =
      (status === 'not_in' && late_min > 0)   // scheduled, late, still not in → LATE blink
      || late_linger                           // late but arrived → 10-min reminder
      || break_soon_min != null                // break coming up (≤10 min before)
      || on_break                              // on break (incl. an over-limit break, which flashes)
      || long_break_linger                     // back from a long break → 10 min
      || missed_now;                           // missed break → flash 10 min then clear

    // Today's day-tasks for this person: code + scheduled start + progress. A timed task that isn't
    // started/done yet drives the "task soon" row flash from TASK_SOON_LEAD_MIN before its start time,
    // and keeps flashing past the start until they Start it (never while they've clocked out for the day).
    let task_soon_at = null, task_soon_code = null, task_soon_name = null, task_missed = false;
    const taskList = tasksStmt.all(loc.id, date, p.user_id).map(t => {
      const tmin = t.task_time ? hhmmToMin(hhmm(t.task_time)) : null;
      const started = !!t.started_at, done = !!t.done;
      const overdue = tmin != null ? nowMin - tmin : null;     // minutes past the scheduled start
      // Flash while it's actionable: from TASK_SOON_LEAD_MIN before the start until TASK_MISS_GRACE_MIN
      // after it, and only while unstarted/unfinished and not clocked out — the flash stops the moment
      // they tap Start (action taken) or once it tips over into "missed".
      const soon = tmin != null && !started && !done && status !== 'out'
        && nowMin >= (tmin - TASK_SOON_LEAD_MIN) && overdue < TASK_MISS_GRACE_MIN;
      // Missed = still not started/done once overdue past the grace (a persistent record, even after clock-out).
      const missed = tmin != null && !started && !done && overdue >= TASK_MISS_GRACE_MIN;
      if (soon && (task_soon_at == null || tmin < task_soon_at)) { task_soon_at = tmin; task_soon_code = t.code; task_soon_name = t.name || null; }
      if (missed) task_missed = true;
      return { code: t.code, name: t.name || null, time: t.task_time ? hhmm(t.task_time) : null, started, done, soon, missed };
    });
    const task_soon = task_soon_at != null;
    const task_soon_in = task_soon_at != null ? task_soon_at - nowMin : null; // ≤0 = due now / overdue to start

    // Flags, most-severe first (the frontend tints the row by the top flag).
    if (late_min > 0) flags.push({ kind: 'late', sev: 'red', min: late_min });
    if (long_break) flags.push({ kind: 'long_break', sev: 'red', min: break_over_now || break_over_total });
    if (break_missed) flags.push({ kind: 'break_missed', sev: 'red' });
    if (break_soon_min != null) flags.push({ kind: 'break_soon', sev: 'amber', min: break_soon_min });
    if (break_due) flags.push({ kind: 'break_due', sev: 'amber' });
    if (on_break && !long_break) flags.push({ kind: 'on_break', sev: 'blue', min: break_elapsed_min });

    return {
      user_id: p.user_id, name: p.name,
      shift_start, shift_end, shift_blocks: blocks,
      clock_in, clock_out, status, worked_min,
      late_min, not_in_late: not_in_late > 0 ? not_in_late : 0,
      on_break, break_start, break_elapsed_min, break_over_now, forgot_out,
      breaks_taken, break_total_min, break_over_total, breaks,
      sched_breaks, next_break, break_soon_min, break_missed, break_due, long_break,
      show_on_issues, missed_now,
      tasks: taskList, task_soon, task_soon_in, task_soon_code, task_soon_name, task_missed,
      flags,
      // Top severity for row tint / sort: 0 none, 1 blue, 2 amber, 3 red (a task about to start or missed sorts high).
      sev: (flags.some(f => f.sev === 'red') || task_soon || task_missed) ? 3 : flags.some(f => f.sev === 'amber') ? 2 : flags.some(f => f.sev === 'blue') ? 1 : 0,
    };
  });

  // Sort: on-the-clock first, then by severity (problems bubble up), then start time, then name.
  const statusRank = { on_break: 0, in: 0, not_in: 1, out: 2 };
  staff.sort((a, b) =>
    (statusRank[a.status] - statusRank[b.status])
    || (b.sev - a.sev)
    || String(a.shift_start || '~').localeCompare(String(b.shift_start || '~'))
    || a.name.localeCompare(b.name));

  const summary = {
    total: staff.length,
    issues: staff.filter(s => s.show_on_issues).length,
    on_clock: staff.filter(s => s.status === 'in' || s.status === 'on_break').length,
    on_break: staff.filter(s => s.status === 'on_break').length,
    not_in: staff.filter(s => s.status === 'not_in').length,
    done: staff.filter(s => s.status === 'out').length,
    late: staff.filter(s => s.late_min > 0).length,
    long_break: staff.filter(s => s.long_break).length,
    break_missed: staff.filter(s => s.break_missed).length,
    break_due: staff.filter(s => s.break_due).length,
    task_soon: staff.filter(s => s.task_soon).length,
    task_missed: staff.filter(s => s.task_missed).length,
    forgot_out: staff.filter(s => s.forgot_out).length,
  };

  res.json({
    ok: true,
    location: { id: loc.id, name: loc.name, slug: loc.slug || normSlug(loc.name) },
    date, timezone: tz, now_hhmm: localTime(tz, now), now_min: nowMin,
    thresholds: { break_limit_min: BREAK_LIMIT_MIN, late_grace_min: LATE_GRACE_MIN, task_soon_lead_min: TASK_SOON_LEAD_MIN, out_grace_min: OUT_GRACE_MIN },
    staff, summary,
  });
});

module.exports = router;
