const express = require('express');
const cors = require('cors');
const path = require('path');
const { migrate } = require('./db/schema');

migrate();
// Seed the built-in HR-document template library (idempotent — INSERT OR IGNORE).
try { require('./lib/hrdocs').seedTemplates(require('./db/database')); } catch (e) { console.error('seedTemplates skipped:', e.message); }
// Front-desk host accounts are created by the seed only, not auto-provisioned on
// boot — so a production directory reflects exactly the staff that were added.
// (SEED_DIRECTORY=1 opts back into auto-creating the host1..10 demo accounts.)
if (process.env.SEED_DIRECTORY === '1') require('./db/ensure-directory').ensureDirectory();

const app = express();
// Behind a reverse proxy (Fly/Caddy/nginx), set TRUST_PROXY so req.ip is the real
// client IP recorded in the activity log. e.g. TRUST_PROXY=1
if (process.env.TRUST_PROXY) app.set('trust proxy', /^\d+$/.test(process.env.TRUST_PROXY) ? Number(process.env.TRUST_PROXY) : process.env.TRUST_PROXY);
app.use(cors());
app.use(express.json({ limit: '1mb' }));   // 1mb headroom for kiosk punch photos (small JPEGs)
app.use(express.static(path.join(__dirname, 'public')));

// Slow-request logging. node:sqlite is synchronous, so a request that takes a long
// time usually means a query (or a background sync) froze the single event-loop
// thread — the signature of the "app is slow" reports. Log any request slower than
// SLOW_REQ_MS (default 500 ms) with its method, path and duration so the cause is
// visible in `fly logs` instead of invisible. Near-zero overhead; health checks are
// excluded to keep the log clean.
const SLOW_REQ_MS = parseInt(process.env.SLOW_REQ_MS || '', 10) || 500;
app.use((req, res, next) => {
  if (req.path === '/health') return next();
  const t = process.hrtime.bigint();
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - t) / 1e6;
    if (ms >= SLOW_REQ_MS) console.warn(`[slow] ${ms.toFixed(0)}ms ${res.statusCode} ${req.method} ${req.originalUrl.split('?')[0]}`);
  });
  next();
});

app.get('/health', (req, res) => res.json({ status: 'ok', app: 'Enterprise Restaurant Management System' }));
// Per-location time-clock kiosk (staff clock in / out tablet, no login).
// Each location has its own URL: /clock/<slug> (e.g. /clock/milpitas). The bare
// /clock shows a location picker. The page reads the slug from its own path.
// Notification setup guide (public, no login) — a shareable how-to for staff.
app.get('/setup', (req, res) => res.sendFile(path.join(__dirname, 'public', 'setup.html')));
app.get('/clock', (req, res) => res.sendFile(path.join(__dirname, 'public', 'clock.html')));
app.get('/clock/:slug', (req, res) => res.sendFile(path.join(__dirname, 'public', 'clock.html')));
// Per-location barcode-scanner kiosk (staff identify with their employee code, no login).
// /scanner shows a location picker; /scanner/<slug> pins the store (e.g. /scanner/san-jose).
app.get('/scanner', (req, res) => res.sendFile(path.join(__dirname, 'public', 'scanner.html')));
app.get('/scanner/:slug', (req, res) => res.sendFile(path.join(__dirname, 'public', 'scanner.html')));
// Public Service Flow kiosk (no login). Bare /sflow lets a staffer pick among their own stores;
// /sflow/<slug> pins a store (e.g. /sflow/fountain-valley or /sflow/fountainvalley).
app.get('/sflow', (req, res) => res.sendFile(path.join(__dirname, 'public', 'sflow.html')));
app.get('/sflow/:slug', (req, res) => res.sendFile(path.join(__dirname, 'public', 'sflow.html')));
// Busser Cleanup board (no login) — always-on kitchen tablet: /cleanup/<slug> shows one store's
// ready-to-bus tables; bare /cleanup lets you pick a store.
app.get('/cleanup', (req, res) => res.sendFile(path.join(__dirname, 'public', 'cleanup.html')));
app.get('/cleanup/:slug', (req, res) => res.sendFile(path.join(__dirname, 'public', 'cleanup.html')));
// Full-screen Floor Board for a TV in the dining room (no login, read-only). /Floorplan shows a
// location picker; /Floorplan/<slug> pins one store (e.g. /Floorplan/SanJose, /Floorplan/Milpitas).
// Routing is case-insensitive, so /floorplan/san-jose works too.
app.get('/Floorplan', (req, res) => res.sendFile(path.join(__dirname, 'public', 'floorboard.html')));
app.get('/Floorplan/:slug', (req, res) => res.sendFile(path.join(__dirname, 'public', 'floorboard.html')));
// Full-screen Shift Board for a TV in the back office / break room (no login, read-only). Shows
// today's scheduled staff + their clock-in / out, late, and break status. /shiftboard = picker;
// /shiftboard/<slug> pins one store (e.g. /shiftboard/san-jose).
app.get('/shiftboard', (req, res) => res.sendFile(path.join(__dirname, 'public', 'shiftboard.html')));
app.get('/shiftboard/:slug', (req, res) => res.sendFile(path.join(__dirname, 'public', 'shiftboard.html')));

// Public "Apply to work here" job-application form (no login); the applicant picks
// which restaurant on the form.
app.get('/apply', (req, res) => res.sendFile(path.join(__dirname, 'public', 'apply.html')));
// Public careers landing page (no login): why-work-here + current openings, each
// linking to the /apply form. Managed by managers/HR/admins in the console.
app.get('/careers', (req, res) => res.sendFile(path.join(__dirname, 'public', 'careers.html')));

// Activity trail — records logins, writes, and denied attempts across the API.
app.use(require('./lib/activity').activityLogger);

app.use('/api/auth', require('./routes/auth'));
app.use('/api/roles', require('./routes/roles'));
// Mounted before the '/api' core router: these accept a Waitlist service key
// (no JWT), which core's verifyToken would otherwise reject. Messages does too
// (the Staff app proxies here with ?as=<email>).
app.use('/api/floorplan', require('./routes/floorplan'));
app.use('/api/visits', require('./routes/visits'));
app.use('/api/stafftasks', require('./routes/stafftasks'));
app.use('/api/messages', require('./routes/messages'));
app.use('/api/chat', require('./routes/chat'));
app.use('/api/call', require('./routes/call'));
app.use('/api/push', require('./routes/push'));
app.use('/api/alerts', require('./routes/alerts'));
// Staff-facing Service Flow (service key + ?as=). Mounted BEFORE the '/api' core router
// so its service-key requests aren't caught by core's verifyToken.
app.use('/api/sf', require('./routes/sfstaff'));
app.use('/api/sfkiosk', require('./routes/sfkiosk'));   // public Service Flow kiosk (employee code, no JWT)
app.use('/api/cleanup', require('./routes/cleanup'));   // public busser Cleanup board (no login)
app.use('/api/floorboard', require('./routes/floorboard')); // public full-screen Floor Board TV display (no login, read-only)
app.use('/api/shiftboard', require('./routes/shiftboard')); // public full-screen Shift Board TV display (no login, read-only)
app.use('/api/invscan', require('./routes/invscan'));
app.use('/api/scannerkiosk', require('./routes/scannerkiosk'));
app.use('/api/wl-staff', require('./routes/wlstaff'));   // service-key: validate an employee code for the Waitlist front-desk board
app.use('/api/sms', require('./routes/sms'));
app.use('/api/translate', require('./routes/translate'));
app.use('/api/timeclock', require('./routes/timeclock'));
// Staff HR documents (manager-authored, e-signable). Mounted before the '/api' core
// router so its staff self-service routes accept the Waitlist service key (?as=email).
app.use('/api/hrdocs', require('./routes/hrdocs'));
// Public job-application intake + reviewer side. Mounted before the '/api' core router
// so the public submit/meta/résumé routes aren't caught by core's verifyToken.
app.use('/api/apply', require('./routes/apply'));
// Public careers page data + the manager/admin side that manages openings & content.
app.use('/api/careers', require('./routes/careers'));
// Mounted before the '/api' core router: schedule's /mine accepts the Waitlist
// service key (core's verifyToken would otherwise reject the keyless request).
app.use('/api/schedule', require('./routes/schedule'));
app.use('/api', require('./routes/core'));
app.use('/api/inventory', require('./routes/inventory'));
app.use('/api/glossary', require('./routes/glossary'));
app.use('/api/menu', require('./routes/menu'));
app.use('/api/reports', require('./routes/reports'));
app.use('/api/locations', require('./routes/locations'));
app.use('/api/central', require('./routes/central'));
app.use('/api/distribution', require('./routes/distribution'));
app.use('/api/toast', require('./routes/toast'));
app.use('/api/waitlistfeed', require('./routes/waitlistfeed'));

const PORT = process.env.PORT || 4001;
if (require.main === module) {
  app.listen(PORT, () => console.log(`Enterprise Restaurant Management System running on http://localhost:${PORT}`));
  // Background sweeps (real server only): missed clock-outs + break reminders.
  try { require('./routes/timeclock').startClockSweep(); } catch { /* optional */ }
  try { require('./routes/timeclock').startBreakSweep(); } catch { /* optional */ }
  // Record missed scheduled breaks (for performance review) once each staffer's day is over.
  try { require('./routes/timeclock').startMissedBreakSweep(); } catch { /* optional */ }
  // Record no-shows (scheduled shift never worked) once the shift window is over; message leaders.
  try { require('./routes/timeclock').startNoShowSweep(); } catch { /* optional */ }
  // Auto-clear the Time Clock board's warning list at end of day (~11 PM local); the warnings stay in the Alerts Log.
  try { require('./routes/timeclock').startBoardAlertClearSweep(); } catch { /* optional */ }
  // Break-return reminders: nudge staff to clock back in once a break runs over the limit.
  try { require('./routes/timeclock').startBreakReturnSweep(); } catch { /* optional */ }
  // Day-task start reminders (notification + SMS ~5 min before a timed task is due to start).
  try { require('./routes/timeclock').startTaskReminderSweep(); } catch { /* optional */ }
  // 9 PM local reminder to each location's manager + shift lead to verify the day's assigned tasks.
  try { require('./routes/timeclock').startDayTaskVerifyReminderSweep(); } catch { /* optional */ }
  // Morning (~7 AM local) nudge to re-check tasks assigned in advance (staff may be out that day).
  try { require('./routes/timeclock').startDayTaskMorningRecheckSweep(); } catch { /* optional */ }
  // Remind staff who finished a day but haven't signed off (confirmed/disputed) their worked hours.
  try { require('./routes/timeclock').startHoursSignoffReminderSweep(); } catch { /* optional */ }
  // Remind staff with unsigned HR documents; promote overdue ones to a hard gate.
  try { require('./routes/hrdocs').startHrDocReminderSweep(); } catch { /* optional */ }
  // Auto-purge clock-kiosk punch photos older than the retention window (default 90 days).
  try { require('./routes/timeclock').startPunchPhotoPurge(); } catch { /* optional */ }
  // Auto-purge soft-deleted (trashed) time entries older than the retention window (default 30 days).
  try { require('./routes/timeclock').startTrashPurge(); } catch { /* optional */ }
  // Weekly schedule auto-roll for locations that opted in.
  try { require('./routes/schedule').startScheduleRoll(); } catch { /* optional */ }
  // Automatic Toast sales sync during each mapped location's operating hours.
  try { require('./lib/toastSync').startToastSweep(); } catch { /* optional */ }
  // Resume the history backfill if it was interrupted (survives restarts/deploys).
  try { require('./lib/toastSync').startToastBackfillResume(); } catch { /* optional */ }
  // Live 3-min service-flow sweep (dry-run: logs "check on table", pings no one yet).
  try { require('./lib/toastSync').startToastLiveSweep(); } catch { /* optional */ }
  // One-time background backfill of pay_minutes (open→paid duration) for old orders.
  try { require('./lib/toastSync').startPayMinutesBackfill(); } catch { /* optional */ }
  // 9 PM Pacific distribution day-close: roll each prior-day order's un-shipped items into a fresh
  // order at the store's current need.
  try { require('./routes/distribution').startDistributionDayClose(); } catch { /* optional */ }
  // Watch the live waitlist and alert Nha Le (app message + SMS, once per guest) when a party has
  // been waiting over 30 min — staff sometimes forget to clear guests who already left.
  try { require('./lib/waitlistMonitor').startWaitlistMonitor(); } catch { /* optional */ }
  // Self-check watchdog: alert owner/admins before the DB volume fills or the VM runs low on RAM
  // (the two silent app-killers). See lib/healthWatch.js.
  try { require('./lib/healthWatch').startHealthWatch(); } catch { /* optional */ }
}

module.exports = app;
