// Careers page — the public /careers landing page (a shared "why work here"
// block + current job openings) and the console side that manages it.
//
//   • PUBLIC (no login): GET /page → the intro/benefits content + published
//     openings, each linking to the /apply form.
//   • MANAGERS (manage cap): create / edit / delete / publish job postings.
//     Store managers are scoped to their OWN location; all-location leadership
//     (HR, Admin, GM, Owner, …) can post for any store or company-wide.
//   • ADMINS (org cap): edit the shared intro + benefits content.
const express = require('express');
const db = require('../db/database');
const {
  verifyToken, requireRole, ROLES,
  userSeesAll, accessibleLocationIds, userCanAccessLocation, roleHasCap,
} = require('../lib/auth');
const { auditLog } = require('../lib/audit');

const router = express.Router();

const EMPLOYMENT_TYPES = [
  { key: 'full_time', label: 'Full-time' },
  { key: 'part_time', label: 'Part-time' },
  { key: 'either', label: 'Either' },
  { key: 'seasonal', label: 'Seasonal / Temporary' },
];
const EMP_LABEL = Object.fromEntries(EMPLOYMENT_TYPES.map((e) => [e.key, e.label]));
// Suggested titles (shared with the apply form's position list, minus "Other").
const POSITIONS = [
  'Server', 'Host / Front Desk', 'Cashier', 'Bartender', 'Barista', 'Busser',
  'Food Runner', 'Line Cook', 'Prep Cook', 'Dishwasher', 'Kitchen Helper',
  'Shift Lead', 'Manager', 'Delivery Driver',
];

const s = (v, max = 400) => String(v == null ? '' : v).trim().slice(0, max);
const isOrgAdmin = (req) => roleHasCap(req.user.role, 'org');
const activeLoc = (id) => db.prepare(`SELECT id, name FROM locations WHERE id=? AND is_active=1`).get(Number(id));

// Light per-IP abuse guard for the public page.
const rate = new Map();
function guard(limit) {
  return (req, res, next) => {
    const ip = req.ip || 'x', now = Date.now(), e = rate.get(ip);
    if (!e || now - e.t > 60000) { rate.set(ip, { n: 1, t: now }); return next(); }
    if (e.n >= limit) return res.status(429).json({ error: 'Too many requests — please wait a moment.' });
    e.n++; next();
  };
}

function getContent() {
  const row = db.prepare(`SELECT headline, intro, benefits FROM careers_content WHERE id=1`).get() || {};
  let benefits = []; try { benefits = JSON.parse(row.benefits || '[]'); } catch { benefits = []; }
  return { headline: row.headline || 'Join our team', intro: row.intro || '', benefits: Array.isArray(benefits) ? benefits : [] };
}

// May this user create/edit/delete a posting at this location? Company-wide
// postings (location_id NULL) are all-location-leadership only.
function canManagePosting(req, locId) {
  if (userSeesAll(req)) return true;
  return locId != null && userCanAccessLocation(req, locId);
}
const getPosting = (id) => db.prepare(`SELECT * FROM job_postings WHERE id=?`).get(id);

// ── PUBLIC: the careers landing page data ────────────────────────────────────
router.get('/page', guard(120), (req, res) => {
  const content = getContent();
  const postings = db.prepare(`SELECT p.id, p.title, p.location_id, p.employment_type, p.pay_range, p.description, p.created_at, l.name AS location
    FROM job_postings p LEFT JOIN locations l ON l.id=p.location_id
    WHERE p.is_published=1 ORDER BY (p.location_id IS NULL) DESC, l.name, p.id DESC`).all()
    .map((p) => ({ ...p, employment_label: EMP_LABEL[p.employment_type] || null }));
  res.json({ content, postings });
});

// ── MANAGERS: metadata for the posting editor ────────────────────────────────
const manager = [verifyToken, requireRole(ROLES.MANAGE)];
router.get('/meta', manager, (req, res) => {
  const seesAll = userSeesAll(req);
  let locations;
  if (seesAll) {
    locations = db.prepare(`SELECT id, name FROM locations WHERE is_active=1 AND type IN ('restaurant') ORDER BY name`).all();
  } else {
    const ids = accessibleLocationIds(req) || [];
    locations = ids.length ? db.prepare(`SELECT id, name FROM locations WHERE id IN (${ids.map(() => '?').join(',')}) ORDER BY name`).all(...ids) : [];
  }
  res.json({
    positions: POSITIONS, employment_types: EMPLOYMENT_TYPES, locations,
    sees_all: seesAll, can_edit_content: isOrgAdmin(req), my_location_id: req.user.location_id || null,
  });
});

// List postings in scope (managers: own location(s) + company-wide read-only).
router.get('/postings', manager, (req, res) => {
  let where = '', args = [];
  if (!userSeesAll(req)) {
    const ids = accessibleLocationIds(req) || [];
    const parts = [];
    if (ids.length) parts.push(`p.location_id IN (${ids.map(() => '?').join(',')})`), args.push(...ids);
    parts.push('p.location_id IS NULL'); // company-wide postings are visible (read-only)
    where = `WHERE ${parts.join(' OR ')}`;
  }
  const rows = db.prepare(`SELECT p.id, p.title, p.location_id, p.employment_type, p.pay_range, p.description, p.is_published, p.created_at, p.updated_at, l.name AS location, u.name AS posted_by_name
    FROM job_postings p LEFT JOIN locations l ON l.id=p.location_id LEFT JOIN users u ON u.id=p.posted_by
    ${where} ORDER BY p.id DESC`).all(...args);
  res.json({
    postings: rows.map((p) => ({ ...p, employment_label: EMP_LABEL[p.employment_type] || null, can_edit: canManagePosting(req, p.location_id) })),
    content: getContent(), can_edit_content: isOrgAdmin(req),
  });
});

// Create a posting.
router.post('/postings', manager, (req, res) => {
  const b = req.body || {};
  const title = s(b.title, 120);
  if (!title) return res.status(400).json({ error: 'A job title is required.' });
  // Resolve location: managers are forced to their own store; all-location roles
  // may choose a specific store or company-wide (null).
  let location_id;
  if (userSeesAll(req)) {
    location_id = b.location_id ? Number(b.location_id) : null;
    if (location_id != null && !activeLoc(location_id)) return res.status(400).json({ error: 'Unknown location.' });
  } else {
    location_id = req.user.location_id || null;
    if (location_id == null) return res.status(403).json({ error: 'Your account has no home location to post for.' });
  }
  const employment_type = EMPLOYMENT_TYPES.some((e) => e.key === b.employment_type) ? b.employment_type : null;
  const info = db.prepare(`INSERT INTO job_postings (title, location_id, employment_type, pay_range, description, is_published, posted_by)
    VALUES (?,?,?,?,?,?,?)`).run(title, location_id, employment_type, s(b.pay_range, 80), s(b.description, 4000), b.is_published === false ? 0 : 1, req.user.id);
  const id = Number(info.lastInsertRowid);
  try { auditLog(req, 'job_posting_create', 'job_posting', id, { title, location_id }); } catch { /* */ }
  res.json({ success: true, id });
});

// Edit a posting.
router.put('/postings/:id', manager, (req, res) => {
  const p = getPosting(req.params.id);
  if (!p) return res.status(404).json({ error: 'Posting not found.' });
  if (!canManagePosting(req, p.location_id)) return res.status(403).json({ error: 'You cannot edit this posting.' });
  const b = req.body || {};
  const title = s(b.title || p.title, 120);
  // Only all-location leadership may move a posting to another location / company-wide.
  let location_id = p.location_id;
  if (userSeesAll(req) && b.location_id !== undefined) {
    location_id = b.location_id ? Number(b.location_id) : null;
    if (location_id != null && !activeLoc(location_id)) return res.status(400).json({ error: 'Unknown location.' });
  }
  const employment_type = b.employment_type !== undefined ? (EMPLOYMENT_TYPES.some((e) => e.key === b.employment_type) ? b.employment_type : null) : p.employment_type;
  const pay_range = b.pay_range !== undefined ? s(b.pay_range, 80) : p.pay_range;
  const description = b.description !== undefined ? s(b.description, 4000) : p.description;
  const is_published = b.is_published !== undefined ? (b.is_published ? 1 : 0) : p.is_published;
  db.prepare(`UPDATE job_postings SET title=?, location_id=?, employment_type=?, pay_range=?, description=?, is_published=?, updated_at=datetime('now') WHERE id=?`)
    .run(title, location_id, employment_type, pay_range, description, is_published, p.id);
  try { auditLog(req, 'job_posting_update', 'job_posting', p.id, { title }); } catch { /* */ }
  res.json({ success: true });
});

// Delete a posting.
router.delete('/postings/:id', manager, (req, res) => {
  const p = getPosting(req.params.id);
  if (!p) return res.status(404).json({ error: 'Posting not found.' });
  if (!canManagePosting(req, p.location_id)) return res.status(403).json({ error: 'You cannot delete this posting.' });
  db.prepare(`DELETE FROM job_postings WHERE id=?`).run(p.id);
  try { auditLog(req, 'job_posting_delete', 'job_posting', p.id, { title: p.title }); } catch { /* */ }
  res.json({ success: true });
});

// ── ADMINS: edit the shared intro + benefits content ─────────────────────────
const contentAdmin = [verifyToken, requireRole(ROLES.ADMIN)];
router.put('/content', contentAdmin, (req, res) => {
  const b = req.body || {};
  const headline = s(b.headline, 160);
  const intro = s(b.intro, 2000);
  const benefits = Array.isArray(b.benefits) ? b.benefits.slice(0, 12).map((x) => ({
    title: s(x && x.title, 80), text: s(x && x.text, 400),
  })).filter((x) => x.title || x.text) : [];
  db.prepare(`INSERT INTO careers_content (id, headline, intro, benefits, updated_at, updated_by)
    VALUES (1, ?, ?, ?, datetime('now'), ?)
    ON CONFLICT(id) DO UPDATE SET headline=excluded.headline, intro=excluded.intro, benefits=excluded.benefits, updated_at=excluded.updated_at, updated_by=excluded.updated_by`)
    .run(headline, intro, JSON.stringify(benefits), req.user.id);
  try { auditLog(req, 'careers_content_update', 'careers_content', 1, { benefits: benefits.length }); } catch { /* */ }
  res.json({ success: true });
});

module.exports = router;
module.exports.POSITIONS = POSITIONS;
