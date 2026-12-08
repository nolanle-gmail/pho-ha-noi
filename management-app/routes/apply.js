// Job applications — a public "Apply to work at Pho Ha Noi" intake + the reviewer
// side for managers / HR / admins.
//
//   • PUBLIC (no login, rate-limited): the /apply page reads meta + locations, posts
//     the application, and (optionally) uploads a résumé with a one-time token.
//   • REVIEWERS (manage cap): list / detail / résumé download / status + review
//     updates / notes. Store managers see only their location's applicants; all-
//     location leadership (HR, Admin, GM, Owner, …) sees every store's.
//
// No SSN is ever collected (ERMS decision). The background check is a consent flag
// the applicant gives plus a status reviewers track as they run the check externally.
const express = require('express');
const crypto = require('crypto');
const db = require('../db/database');
const {
  verifyToken, requireRole, ROLES,
  userSeesAll, accessibleLocationIds, userCanAccessLocation, roleScope, roleHasCap,
} = require('../lib/auth');
const { auditLog } = require('../lib/audit');
const { notify } = require('./messages');
const { classify, serveBytes } = require('../lib/attachments');
const { DEFAULT_TZ } = require('../lib/tz');

const router = express.Router();
const RESUME_MAX = parseInt(process.env.RESUME_MAX || '', 10) || 15 * 1024 * 1024; // 15 MB

// ── Vocabulary (drives the public form's dropdowns + reviewer filters) ───────────
const POSITIONS = [
  'Server', 'Host / Front Desk', 'Cashier', 'Bartender', 'Barista', 'Busser',
  'Food Runner', 'Line Cook', 'Prep Cook', 'Dishwasher', 'Kitchen Helper',
  'Shift Lead', 'Manager', 'Delivery Driver', 'Other',
];
const EMPLOYMENT_TYPES = [
  { key: 'full_time', label: 'Full-time' },
  { key: 'part_time', label: 'Part-time' },
  { key: 'either', label: 'Either' },
  { key: 'seasonal', label: 'Seasonal / Temporary' },
];
const SHIFTS = ['Morning', 'Afternoon', 'Evening', 'Late night'];
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const REFERRAL_SOURCES = [
  'Walk-in', 'Current employee', 'Friend / Family', 'Indeed', 'Craigslist',
  'Social media', 'Google search', 'Flyer / Sign', 'Other',
];
const STATUSES = ['new', 'reviewing', 'interview', 'offer', 'hired', 'rejected', 'archived'];
const BG_STATUSES = ['not_started', 'requested', 'in_progress', 'clear', 'flagged'];

// ── small helpers ────────────────────────────────────────────────────────────
const s = (v, max = 200) => String(v == null ? '' : v).trim().slice(0, max);
const clientIp = (req) => String((req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.ip || '').slice(0, 60);
const clientUa = (req) => String(req.headers['user-agent'] || '').slice(0, 300);
const bool01 = (v) => (v === true || v === 1 || v === '1' || v === 'yes' || v === 'true') ? 1 : 0;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function jsonArr(v, mapFn, cap = 20) {
  if (!Array.isArray(v)) return [];
  return v.slice(0, cap).map(mapFn).filter((x) => x != null);
}
const activeLoc = (id) => db.prepare(`SELECT id, name FROM locations WHERE id=? AND is_active=1`).get(Number(id));

// Light per-IP abuse guard for the public endpoints (generous: a form has a few calls).
const rate = new Map();
function guard(limit) {
  return (req, res, next) => {
    const ip = req.ip || 'x', now = Date.now(), e = rate.get(ip);
    if (!e || now - e.t > 60000) { rate.set(ip, { n: 1, t: now }); return next(); }
    if (e.n >= limit) return res.status(429).json({ error: 'Too many requests — please wait a moment and try again.' });
    e.n++; next();
  };
}

// Who to ping on a new application: the applied store's local managers/leads +
// everyone in HR + every Admin + Advanced Admin (covers Nha Le). Owner is the sender.
function applicationRecipients(locId) {
  const set = new Set();
  try {
    const localManageRoles = ROLES.MANAGE.filter((r) => roleScope(r) === 'location');
    if (locId && localManageRoles.length) {
      const ph = localManageRoles.map(() => '?').join(',');
      for (const u of db.prepare(`SELECT id FROM users WHERE is_active=1 AND location_id=? AND role IN (${ph})`).all(locId, ...localManageRoles)) set.add(u.id);
    }
    for (const u of db.prepare(`SELECT id FROM users WHERE is_active=1 AND role IN ('hr','admin','advanced_admin')`).all()) set.add(u.id);
  } catch { /* best-effort */ }
  return [...set];
}
function systemSenderId() {
  const r = db.prepare(`SELECT id FROM users WHERE is_active=1 AND role='owner' ORDER BY id LIMIT 1`).get()
    || db.prepare(`SELECT id FROM users WHERE is_active=1 AND role IN ('advanced_admin','admin','hr') ORDER BY id LIMIT 1`).get();
  return r ? r.id : null;
}

// Columns returned to reviewers (never the résumé bytes). Qualified with the `a.`
// alias because the list/detail queries LEFT JOIN locations, which shares several
// column names (id, status, email, phone, address, city, state, zip, created_at).
const APP_COLS = [
  'id', 'status', 'location_id', 'first_name', 'last_name', 'full_name', 'email', 'phone',
  'address', 'city', 'state', 'zip', 'positions', 'employment_type', 'desired_pay', 'available_start',
  'availability', 'work_authorized', 'over_18', 'has_transport', 'years_experience', 'work_history',
  'education', 'certifications', 'languages', 'skills', 'refs', 'referral_source', 'referred_by',
  'cover_note', 'bg_check_consent', 'certify_true', 'signature_name', 'signed_at',
  'resume_filename', 'resume_kind', 'resume_size', 'rating', 'interview_at', 'interview_location',
  'interview_note', 'bg_check_status', 'bg_check_note', 'hired_user_id', 'status_changed_at',
  'status_changed_by', 'created_at', 'updated_at',
].map((c) => `a.${c}`).join(', ');

function parseApp(r) {
  if (!r) return r;
  const j = (v, d) => { try { const x = JSON.parse(v); return x == null ? d : x; } catch { return d; } };
  return {
    ...r,
    positions: j(r.positions, []),
    availability: j(r.availability, {}),
    work_history: j(r.work_history, []),
    refs: j(r.refs, []),
    has_resume: !!r.resume_filename,
  };
}

// ── PUBLIC: form metadata + location list ───────────────────────────────────────
router.get('/meta', guard(120), (req, res) => {
  res.json({
    positions: POSITIONS, employment_types: EMPLOYMENT_TYPES, shifts: SHIFTS,
    days: DAYS, referral_sources: REFERRAL_SOURCES, resume_max: RESUME_MAX,
  });
});

router.get('/locations', guard(120), (req, res) => {
  const rows = db.prepare(`SELECT id, name, city FROM locations WHERE is_active=1 AND type IN ('restaurant') ORDER BY name`).all();
  res.json({ locations: rows });
});

// ── PUBLIC: submit an application ────────────────────────────────────────────────
router.post('/', guard(20), (req, res) => {
  const b = req.body || {};
  const first = s(b.first_name, 80), last = s(b.last_name, 80);
  const email = s(b.email, 160).toLowerCase(), phone = s(b.phone, 40);
  if (!first || !last) return res.status(400).json({ error: 'Please enter your first and last name.' });
  if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'Please enter a valid email address.' });
  if (!phone) return res.status(400).json({ error: 'Please enter a phone number.' });
  const loc = activeLoc(b.location_id);
  if (!loc) return res.status(400).json({ error: 'Please choose which restaurant you’re applying to.' });
  const positions = jsonArr(b.positions, (p) => (POSITIONS.includes(p) ? p : null), 15);
  if (!positions.length) return res.status(400).json({ error: 'Please select at least one position you’re applying for.' });
  if (!bool01(b.certify_true)) return res.status(400).json({ error: 'Please certify that the information you provided is true.' });

  const availability = {
    days: jsonArr(b.availability && b.availability.days, (d) => (DAYS.includes(d) ? d : null), 7),
    shifts: jsonArr(b.availability && b.availability.shifts, (x) => (SHIFTS.includes(x) ? x : null), 4),
    hours_per_week: s(b.availability && b.availability.hours_per_week, 20),
    note: s(b.availability && b.availability.note, 500),
  };
  const workHistory = jsonArr(b.work_history, (w) => {
    if (!w || typeof w !== 'object') return null;
    const employer = s(w.employer, 120);
    if (!employer) return null;
    return { employer, title: s(w.title, 120), from: s(w.from, 20), to: s(w.to, 20), phone: s(w.phone, 40), reason: s(w.reason, 200) };
  }, 5);
  const refs = jsonArr(b.refs, (r) => {
    if (!r || typeof r !== 'object') return null;
    const name = s(r.name, 120);
    if (!name) return null;
    return { name, relationship: s(r.relationship, 80), phone: s(r.phone, 40) };
  }, 5);

  const employment_type = EMPLOYMENT_TYPES.some((e) => e.key === b.employment_type) ? b.employment_type : null;
  const referral_source = REFERRAL_SOURCES.includes(b.referral_source) ? b.referral_source : null;
  const full_name = `${first} ${last}`.trim();
  const upload_token = crypto.randomUUID();

  const info = db.prepare(`INSERT INTO job_applications
    (status, location_id, first_name, last_name, full_name, email, phone, address, city, state, zip,
     positions, employment_type, desired_pay, available_start, availability,
     work_authorized, over_18, has_transport, years_experience, work_history, education,
     certifications, languages, skills, refs, referral_source, referred_by, cover_note,
     bg_check_consent, certify_true, signature_name, signed_at, upload_token, ip, user_agent)
    VALUES ('new', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
     ?, ?, ?, ?, ?,
     ?, ?, ?, ?, ?, ?,
     ?, ?, ?, ?, ?, ?, ?,
     ?, 1, ?, datetime('now'), ?, ?, ?)`)
    .run(
      loc.id, first, last, full_name, email, phone, s(b.address, 200), s(b.city, 80), s(b.state, 40), s(b.zip, 20),
      JSON.stringify(positions), employment_type, s(b.desired_pay, 60), s(b.available_start, 20), JSON.stringify(availability),
      bool01(b.work_authorized), bool01(b.over_18), bool01(b.has_transport), s(b.years_experience, 40), JSON.stringify(workHistory), s(b.education, 200),
      s(b.certifications, 300), s(b.languages, 200), s(b.skills, 500), JSON.stringify(refs), referral_source, s(b.referred_by, 120), s(b.cover_note, 2000),
      bool01(b.bg_check_consent), s(b.signature_name || full_name, 120), upload_token, clientIp(req), clientUa(req),
    );
  const id = Number(info.lastInsertRowid);

  // Notify the hiring team (best-effort; never blocks the applicant).
  try {
    const sender = systemSenderId();
    if (sender) {
      const subj = `New job application · ${loc.name}`;
      const body = `${full_name} applied for ${positions.join(', ')} at ${loc.name}. Open Applicants in the console to review${refs.length ? '' : ''}.`;
      for (const uid of applicationRecipients(loc.id)) { try { notify(sender, uid, subj, body); } catch { /* */ } }
    }
  } catch { /* best-effort */ }

  res.json({ success: true, id, upload_token, resume_max: RESUME_MAX });
});

// ── PUBLIC: upload the résumé for a just-submitted application (token-guarded) ─────
router.post('/:id/resume', guard(20), express.raw({ type: () => true, limit: RESUME_MAX }), (req, res) => {
  const token = req.headers['x-apply-token'] || req.query.token;
  const app = db.prepare(`SELECT id, upload_token, resume_filename, created_at FROM job_applications WHERE id=?`).get(req.params.id);
  if (!app || !app.upload_token || !token || String(token) !== String(app.upload_token)) {
    return res.status(403).json({ error: 'This upload link is no longer valid.' });
  }
  if (app.resume_filename) return res.status(409).json({ error: 'A résumé has already been attached.' });
  const mime = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const filename = s(req.query.filename, 200) || 'resume';
  const cls = classify(mime, filename);
  if (!cls || cls.kind === 'video') return res.status(415).json({ error: 'Please upload a PDF, Word document, or image (no videos).' });
  const bytes = req.body;
  if (!Buffer.isBuffer(bytes) || !bytes.length) return res.status(400).json({ error: 'No file received.' });
  if (bytes.length > Math.min(cls.cap, RESUME_MAX)) return res.status(413).json({ error: `That file is too large (max ${Math.round(RESUME_MAX / 1048576)} MB).` });
  // Consume the token so the slot can't be overwritten later.
  db.prepare(`UPDATE job_applications SET resume_bytes=?, resume_mime=?, resume_filename=?, resume_kind=?, resume_size=?, upload_token=NULL WHERE id=?`)
    .run(bytes, mime, filename, cls.kind, bytes.length, app.id);
  res.json({ success: true, filename, byte_size: bytes.length });
});

// ── REVIEWERS (manage cap) ───────────────────────────────────────────────────────
const reviewer = [verifyToken, requireRole(ROLES.MANAGE)];
const isOrgAdmin = (req) => roleHasCap(req.user.role, 'org');

function canView(req, app) {
  if (!app) return false;
  if (userSeesAll(req)) return true;
  return app.location_id != null && userCanAccessLocation(req, app.location_id);
}

// List (scoped to the reviewer's locations; optional ?status= & ?q= search).
router.get('/applications', reviewer, (req, res) => {
  const q = s(req.query.q, 80);
  const like = `%${q}%`;
  // Scope + search conditions shared by the list and the status-count rollup. Columns
  // are qualified with `a.` so they're safe inside the LEFT JOIN below.
  const baseConds = [], baseArgs = [];
  if (!userSeesAll(req)) {
    const ids = accessibleLocationIds(req) || [];
    if (!ids.length) return res.json({ applications: [], counts: {}, statuses: STATUSES });
    baseConds.push(`a.location_id IN (${ids.map(() => '?').join(',')})`); baseArgs.push(...ids);
  }
  if (q) { baseConds.push(`(a.full_name LIKE ? OR a.email LIKE ? OR a.phone LIKE ?)`); baseArgs.push(like, like, like); }

  // The list additionally honors a status filter (the counts deliberately do NOT, so
  // the pills always show totals for every status within the current scope/search).
  const listConds = baseConds.slice(), listArgs = baseArgs.slice();
  if (STATUSES.includes(req.query.status)) { listConds.push(`a.status=?`); listArgs.push(req.query.status); }
  const listWhere = listConds.length ? `WHERE ${listConds.join(' AND ')}` : '';
  const rows = db.prepare(`SELECT ${APP_COLS}, l.name AS location
    FROM job_applications a LEFT JOIN locations l ON l.id=a.location_id
    ${listWhere} ORDER BY a.id DESC`).all(...listArgs);

  const cWhere = baseConds.length ? `WHERE ${baseConds.join(' AND ')}` : '';
  const counts = {};
  for (const r of db.prepare(`SELECT a.status, COUNT(*) n FROM job_applications a ${cWhere} GROUP BY a.status`).all(...baseArgs)) counts[r.status] = r.n;
  res.json({ applications: rows.map(parseApp), counts, statuses: STATUSES });
});

// Detail (+ notes thread).
router.get('/applications/:id', reviewer, (req, res) => {
  const app = db.prepare(`SELECT ${APP_COLS}, l.name AS location FROM job_applications a LEFT JOIN locations l ON l.id=a.location_id WHERE a.id=?`).get(req.params.id);
  if (!app) return res.status(404).json({ error: 'Application not found.' });
  if (!canView(req, app)) return res.status(403).json({ error: 'You cannot view applicants for that location.' });
  const notes = db.prepare(`SELECT n.id, n.note, n.created_at, u.name AS author FROM job_application_notes n LEFT JOIN users u ON u.id=n.author_id WHERE n.application_id=? ORDER BY n.id`).all(app.id);
  res.json({ application: parseApp(app), notes, statuses: STATUSES, bg_statuses: BG_STATUSES });
});

// Download the résumé.
router.get('/applications/:id/resume', reviewer, (req, res) => {
  const app = db.prepare(`SELECT id, location_id, resume_bytes, resume_mime, resume_kind, resume_filename FROM job_applications WHERE id=?`).get(req.params.id);
  if (!app) return res.status(404).json({ error: 'Application not found.' });
  if (!canView(req, app)) return res.status(403).json({ error: 'Not allowed.' });
  if (!app.resume_bytes) return res.status(404).json({ error: 'No résumé on file.' });
  serveBytes(req, res, { id: app.id, kind: app.resume_kind || 'file', mime: app.resume_mime, bytes: app.resume_bytes, filename: app.resume_filename });
});

// Update review fields (status / rating / interview / background check).
router.patch('/applications/:id', reviewer, (req, res) => {
  const app = db.prepare(`SELECT id, location_id, status, full_name FROM job_applications WHERE id=?`).get(req.params.id);
  if (!app) return res.status(404).json({ error: 'Application not found.' });
  if (!canView(req, app)) return res.status(403).json({ error: 'Not allowed.' });
  const b = req.body || {};
  // Validate enums up front.
  if (b.status !== undefined && !STATUSES.includes(b.status)) return res.status(400).json({ error: 'Unknown status.' });
  if (b.bg_check_status !== undefined && !BG_STATUSES.includes(b.bg_check_status)) return res.status(400).json({ error: 'Unknown background-check status.' });
  const sets = [], args = [];
  const newStatus = (b.status !== undefined && b.status !== app.status) ? b.status : null;
  if (newStatus) { sets.push('status=?', `status_changed_at=datetime('now')`, 'status_changed_by=?'); args.push(newStatus, req.user.id); }
  if (b.rating !== undefined) { const r = (b.rating === null || b.rating === '') ? null : Math.max(1, Math.min(5, parseInt(b.rating, 10) || 0)); sets.push('rating=?'); args.push(r); }
  if (b.interview_at !== undefined) { sets.push('interview_at=?'); args.push(s(b.interview_at, 40) || null); }
  if (b.interview_location !== undefined) { sets.push('interview_location=?'); args.push(s(b.interview_location, 200) || null); }
  if (b.interview_note !== undefined) { sets.push('interview_note=?'); args.push(s(b.interview_note, 1000) || null); }
  if (b.bg_check_status !== undefined) { sets.push('bg_check_status=?'); args.push(b.bg_check_status); }
  if (b.bg_check_note !== undefined) { sets.push('bg_check_note=?'); args.push(s(b.bg_check_note, 1000) || null); }
  if (!sets.length) return res.status(400).json({ error: 'Nothing to update.' });
  sets.push(`updated_at=datetime('now')`);
  db.prepare(`UPDATE job_applications SET ${sets.join(', ')} WHERE id=?`).run(...args, app.id);
  if (newStatus) { try { auditLog(req, 'job_app_status', 'job_application', app.id, { from: app.status, to: newStatus, name: app.full_name }); } catch { /* */ } }
  res.json({ success: true });
});

// Add a reviewer note.
router.post('/applications/:id/notes', reviewer, (req, res) => {
  const app = db.prepare(`SELECT id, location_id FROM job_applications WHERE id=?`).get(req.params.id);
  if (!app) return res.status(404).json({ error: 'Application not found.' });
  if (!canView(req, app)) return res.status(403).json({ error: 'Not allowed.' });
  const note = s(req.body && req.body.note, 2000);
  if (!note) return res.status(400).json({ error: 'Write a note first.' });
  const info = db.prepare(`INSERT INTO job_application_notes (application_id, author_id, note) VALUES (?,?,?)`).run(app.id, req.user.id, note);
  const row = db.prepare(`SELECT n.id, n.note, n.created_at, u.name AS author FROM job_application_notes n LEFT JOIN users u ON u.id=n.author_id WHERE n.id=?`).get(Number(info.lastInsertRowid));
  res.json({ success: true, note: row });
});

// Delete an application (org admins only — Owner / Admin / HR / exec).
router.delete('/applications/:id', reviewer, (req, res) => {
  if (!isOrgAdmin(req)) return res.status(403).json({ error: 'Only an administrator can delete an application.' });
  const app = db.prepare(`SELECT id, full_name, status FROM job_applications WHERE id=?`).get(req.params.id);
  if (!app) return res.status(404).json({ error: 'Application not found.' });
  db.prepare(`DELETE FROM job_application_notes WHERE application_id=?`).run(app.id);
  db.prepare(`DELETE FROM job_applications WHERE id=?`).run(app.id);
  try { auditLog(req, 'job_app_delete', 'job_application', app.id, { name: app.full_name, status: app.status }); } catch { /* */ }
  res.json({ success: true });
});

module.exports = router;
module.exports.applicationRecipients = applicationRecipients;
module.exports.POSITIONS = POSITIONS;
module.exports.STATUSES = STATUSES;
