// Staff HR documents — manager-authored, multilingual, e-signable documents.
// Authors (manage cap) create documents from the template library or free-form,
// auto-draft Spanish/Vietnamese versions (reviewed before sending), assign to staff,
// and track who has reviewed/signed. Staff read & e-sign in their language; the
// signed PDF is filed in their staff_documents folder and the signing event recorded
// in staff_acknowledgments (policy='hr_doc'). See lib/hrdocs.js for the content model.
const express = require('express');
const jwt = require('jsonwebtoken');
const db = require('../db/database');
const {
  verifyToken, requireRole, ROLES, SECRET,
  userSeesAll, userCanAccessLocation, accessibleLocationIds, roleHasCap,
} = require('../lib/auth');
const { auditLog } = require('../lib/audit');
const { notify } = require('./messages');
const { DEFAULT_TZ, localDate } = require('../lib/tz');
const { translate } = require('../lib/translate');
const H = require('../lib/hrdocs');

const router = express.Router();
const SERVICE_KEY = process.env.FLOORPLAN_SERVICE_KEY || 'dev-floorplan-key';

// ── Helpers ────────────────────────────────────────────────────────────────────
function signedLabel(iso) {
  try { return new Intl.DateTimeFormat('en-US', { timeZone: DEFAULT_TZ, dateStyle: 'long', timeStyle: 'short' }).format(new Date(iso)) + ` (${DEFAULT_TZ})`; }
  catch { return iso; }
}
const clientIp = (req) => String((req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.ip || '').slice(0, 60);
const clientUa = (req) => String(req.headers['user-agent'] || '').slice(0, 300);

// Resolve the acting staff member for a self-service call — a JWT, or the Staff app
// on their behalf (service key + ?as=email). Returns the full user row or null.
function resolveMyUser(req) {
  const key = req.headers['x-service-key'] || req.query.key;
  if (key && key === SERVICE_KEY) {
    const email = String(req.query.as || '').toLowerCase().trim();
    return email ? db.prepare(`SELECT id, name, email, location_id FROM users WHERE lower(email)=? AND is_active=1`).get(email) : null;
  }
  try { const p = jwt.verify((req.headers.authorization || '').replace('Bearer ', ''), SECRET); return db.prepare(`SELECT id, name, email, location_id FROM users WHERE id=? AND is_active=1`).get(p.id); }
  catch { return null; }
}
const staffAuth = (req, res, next) => { const u = resolveMyUser(req); if (!u) return res.status(401).json({ error: 'Authentication required' }); req.me = u; next(); };

// Author guards.
const author = [verifyToken, requireRole(ROLES.MANAGE)];
const templateAdmin = [verifyToken, requireRole(ROLES.ADMIN)];
const isOrgAdmin = (req) => roleHasCap(req.user.role, 'org');

function staffLocation(uid) { return (db.prepare(`SELECT location_id FROM users WHERE id=?`).get(uid) || {}).location_id; }
// May this author act on this staffer (assign to / view their signed doc)?
function canManageUser(req, uid) {
  if (userSeesAll(req)) return true;
  const loc = staffLocation(uid);
  const ids = (accessibleLocationIds(req) || []).map(String);
  return loc != null && ids.includes(String(loc));
}
// May this author view this document / its signed copies?
function canViewDoc(req, doc) {
  if (userSeesAll(req) || isOrgAdmin(req)) return true;
  if (doc.author_id === req.user.id) return true;
  if (doc.location_id != null && userCanAccessLocation(req, doc.location_id)) return true;
  return false;
}
const getDoc = (id) => db.prepare(`SELECT * FROM hr_documents WHERE id=?`).get(id);

// Validate + normalize a body payload { en:{title,body}, es, vi }.
function cleanBody(raw) {
  const out = {};
  for (const l of H.LANGS) {
    const v = (raw && raw[l]) || {};
    out[l] = { title: String(v.title || '').trim().slice(0, 200), body: String(v.body || '').slice(0, 20000) };
  }
  return out;
}

// ── Meta (dropdowns) + template library ─────────────────────────────────────────
router.get('/meta', author, (req, res) => {
  const templates = db.prepare(`SELECT id, template_key, category, title, sign_mode, allow_response FROM hr_documents WHERE kind='template' AND status='template' ORDER BY category, title`).all();
  res.json({ ...H.meta(), templates });
});

router.get('/templates', author, (req, res) => {
  const rows = db.prepare(`SELECT id, template_key, category, title, body, primary_lang, sign_mode, allow_response FROM hr_documents WHERE kind='template' AND status='template' ORDER BY category, title`).all();
  res.json({ templates: rows.map((r) => ({ ...r, body: H.parseBody(r.body), builtin: !!r.template_key })) });
});

router.post('/templates', templateAdmin, (req, res) => {
  const b = req.body || {};
  const title = String(b.title || '').trim().slice(0, 200);
  if (!title) return res.status(400).json({ error: 'A template title is required.' });
  const body = JSON.stringify(cleanBody(b.body));
  const info = db.prepare(`INSERT INTO hr_documents (kind, category, title, body, primary_lang, sign_mode, enforcement, allow_response, status, author_id)
    VALUES ('template', ?, ?, ?, ?, ?, 'clockin', ?, 'template', ?)`)
    .run(H.normCategory(b.category), title, body, H.normLang(b.primary_lang), H.normSignMode(b.sign_mode), b.allow_response ? 1 : 0, req.user.id);
  try { auditLog(req, 'hrdoc_template_create', 'hr_document', Number(info.lastInsertRowid), { title }); } catch { /* best-effort */ }
  res.json({ success: true, id: Number(info.lastInsertRowid) });
});

router.put('/templates/:id', templateAdmin, (req, res) => {
  const t = getDoc(req.params.id);
  if (!t || t.kind !== 'template') return res.status(404).json({ error: 'Template not found.' });
  const b = req.body || {};
  const title = String(b.title || t.title).trim().slice(0, 200);
  const body = b.body ? JSON.stringify(cleanBody(b.body)) : t.body;
  db.prepare(`UPDATE hr_documents SET title=?, body=?, category=?, sign_mode=?, allow_response=?, primary_lang=?, updated_at=datetime('now') WHERE id=?`)
    .run(title, body, H.normCategory(b.category || t.category), H.normSignMode(b.sign_mode || t.sign_mode), b.allow_response != null ? (b.allow_response ? 1 : 0) : t.allow_response, H.normLang(b.primary_lang || t.primary_lang), t.id);
  try { auditLog(req, 'hrdoc_template_update', 'hr_document', t.id, { title }); } catch { /* best-effort */ }
  res.json({ success: true });
});

router.delete('/templates/:id', templateAdmin, (req, res) => {
  const t = getDoc(req.params.id);
  if (!t || t.kind !== 'template') return res.status(404).json({ error: 'Template not found.' });
  // Built-in templates are hidden (archived) so they can be restored; custom ones are removed.
  if (t.template_key) db.prepare(`UPDATE hr_documents SET status='archived' WHERE id=?`).run(t.id);
  else db.prepare(`DELETE FROM hr_documents WHERE id=?`).run(t.id);
  try { auditLog(req, 'hrdoc_template_delete', 'hr_document', t.id, { title: t.title }); } catch { /* best-effort */ }
  res.json({ success: true });
});

// ── Authored documents ───────────────────────────────────────────────────────
// Status rollup for a document (assigned / signed / pending / declined / viewed).
function counts(docId) {
  const rows = db.prepare(`SELECT status, COUNT(*) n FROM hr_document_assignments WHERE document_id=? GROUP BY status`).all(docId);
  const c = { assigned: 0, pending: 0, viewed: 0, signed: 0, declined: 0 };
  for (const r of rows) { c[r.status] = r.n; c.assigned += r.n; }
  return c;
}
// Status rollup for many documents in ONE query (avoids an N+1 per-row count on list views).
function countsForDocs(ids) {
  const out = new Map();
  for (const id of ids) out.set(id, { assigned: 0, pending: 0, viewed: 0, signed: 0, declined: 0 });
  if (!ids.length) return out;
  const ph = ids.map(() => '?').join(',');
  const rows = db.prepare(`SELECT document_id, status, COUNT(*) n FROM hr_document_assignments WHERE document_id IN (${ph}) GROUP BY document_id, status`).all(...ids);
  for (const r of rows) { const c = out.get(r.document_id); if (c) { c[r.status] = r.n; c.assigned += r.n; } }
  return out;
}

router.get('/documents', author, (req, res) => {
  const conds = [`kind='document'`], args = [];
  if (!(userSeesAll(req) || isOrgAdmin(req))) {
    const ids = accessibleLocationIds(req) || [];
    const ph = ids.map(() => '?').join(',');
    conds.push(`(author_id=?${ids.length ? ` OR location_id IN (${ph})` : ''})`);
    args.push(req.user.id, ...ids);
  }
  if (['draft', 'sent', 'archived'].includes(req.query.status)) { conds.push(`status=?`); args.push(req.query.status); }
  if (H.CATEGORIES.includes(req.query.category)) { conds.push(`category=?`); args.push(req.query.category); }
  const rows = db.prepare(`SELECT d.id, d.category, d.title, d.sign_mode, d.enforcement, d.allow_response, d.status, d.due_date,
      d.location_id, d.author_id, d.created_at, d.sent_at, l.name AS location, u.name AS author
    FROM hr_documents d LEFT JOIN locations l ON l.id=d.location_id LEFT JOIN users u ON u.id=d.author_id
    WHERE ${conds.join(' AND ')} ORDER BY d.id DESC`).all(...args);
  const today = localDate(DEFAULT_TZ);
  const cmap = countsForDocs(rows.map((r) => r.id));
  res.json({ documents: rows.map((r) => { const c = cmap.get(r.id); return { ...r, counts: c, overdue: !!(r.due_date && r.status === 'sent' && r.due_date < today && (c.pending + c.viewed) > 0) }; }) });
});

router.post('/documents', author, (req, res) => {
  const b = req.body || {};
  let category = H.normCategory(b.category), sign_mode = H.normSignMode(b.sign_mode), allow_response = b.allow_response ? 1 : 0, bodyObj = cleanBody(b.body), primary_lang = H.normLang(b.primary_lang);
  // Starting from a template copies its content + defaults (unless overridden).
  if (b.template_id) {
    const t = getDoc(b.template_id);
    if (t && t.kind === 'template') {
      if (!b.body) bodyObj = H.parseBody(t.body);
      if (b.category == null) category = t.category;
      if (b.sign_mode == null) sign_mode = t.sign_mode;
      if (b.allow_response == null) allow_response = t.allow_response;
      if (b.primary_lang == null) primary_lang = t.primary_lang;
    }
  }
  const title = String(b.title || bodyObj[primary_lang].title || '').trim().slice(0, 200);
  if (!title) return res.status(400).json({ error: 'A document title is required.' });
  if (!bodyObj[primary_lang].title) bodyObj[primary_lang].title = title;
  let location_id = b.location_id ? Number(b.location_id) : null;
  if (location_id != null && !(userSeesAll(req) || userCanAccessLocation(req, location_id))) return res.status(403).json({ error: 'You cannot author documents for that location.' });
  const enforcement = H.normEnforcement(b.enforcement);
  const due_date = /^\d{4}-\d{2}-\d{2}$/.test(b.due_date || '') ? b.due_date : null;
  const info = db.prepare(`INSERT INTO hr_documents (kind, category, title, body, primary_lang, sign_mode, enforcement, allow_response, status, due_date, location_id, author_id)
    VALUES ('document', ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?)`)
    .run(category, title, JSON.stringify(bodyObj), primary_lang, sign_mode, enforcement, allow_response, due_date, location_id, req.user.id);
  const id = Number(info.lastInsertRowid);
  try { auditLog(req, 'hrdoc_create', 'hr_document', id, { title, category }); } catch { /* best-effort */ }
  res.json({ success: true, id });
});

router.get('/documents/:id', author, (req, res) => {
  const d = getDoc(req.params.id);
  if (!d || d.kind !== 'document') return res.status(404).json({ error: 'Document not found.' });
  if (!canViewDoc(req, d)) return res.status(403).json({ error: 'You do not have access to this document.' });
  const assignments = db.prepare(`SELECT a.id, a.user_id, a.status, a.lang, a.full_name, a.response_text, a.decline_reason, a.witness_note,
      a.assigned_at, a.viewed_at, a.signed_at, a.reminders, a.document_pdf_id, u.name, u.employee_code, u.role, l.name AS location
    FROM hr_document_assignments a JOIN users u ON u.id=a.user_id LEFT JOIN locations l ON l.id=u.location_id
    WHERE a.document_id=? ORDER BY u.name`).all(d.id);
  res.json({ document: { ...d, body: H.parseBody(d.body), filled_langs: H.filledLangs(d.body), counts: counts(d.id) }, assignments });
});

router.put('/documents/:id', author, (req, res) => {
  const d = getDoc(req.params.id);
  if (!d || d.kind !== 'document') return res.status(404).json({ error: 'Document not found.' });
  if (!(d.author_id === req.user.id || isOrgAdmin(req) || userSeesAll(req))) return res.status(403).json({ error: 'You cannot edit this document.' });
  if (d.status !== 'draft') return res.status(409).json({ error: 'This document has already been sent and can no longer be edited. Create a new version instead.' });
  const b = req.body || {};
  const bodyObj = b.body ? cleanBody(b.body) : H.parseBody(d.body);
  const primary_lang = H.normLang(b.primary_lang || d.primary_lang);
  const title = String(b.title || bodyObj[primary_lang].title || d.title).trim().slice(0, 200);
  if (!bodyObj[primary_lang].title) bodyObj[primary_lang].title = title;
  let location_id = b.location_id !== undefined ? (b.location_id ? Number(b.location_id) : null) : d.location_id;
  if (location_id != null && !(userSeesAll(req) || userCanAccessLocation(req, location_id))) return res.status(403).json({ error: 'You cannot author documents for that location.' });
  const due_date = b.due_date !== undefined ? (/^\d{4}-\d{2}-\d{2}$/.test(b.due_date || '') ? b.due_date : null) : d.due_date;
  db.prepare(`UPDATE hr_documents SET title=?, body=?, category=?, sign_mode=?, enforcement=?, allow_response=?, primary_lang=?, due_date=?, location_id=?, updated_at=datetime('now') WHERE id=?`)
    .run(title, JSON.stringify(bodyObj), H.normCategory(b.category || d.category), H.normSignMode(b.sign_mode || d.sign_mode), H.normEnforcement(b.enforcement || d.enforcement), b.allow_response != null ? (b.allow_response ? 1 : 0) : d.allow_response, primary_lang, due_date, location_id, d.id);
  res.json({ success: true });
});

// Auto-draft the non-primary languages (manager reviews before sending).
router.post('/documents/:id/translate', author, async (req, res) => {
  const d = getDoc(req.params.id);
  if (!d || (d.kind !== 'document' && d.kind !== 'template')) return res.status(404).json({ error: 'Document not found.' });
  if (!(d.author_id === req.user.id || isOrgAdmin(req) || userSeesAll(req))) return res.status(403).json({ error: 'You cannot edit this document.' });
  if (d.status === 'sent') return res.status(409).json({ error: 'This document has already been sent.' });
  const body = H.parseBody(d.body);
  const from = H.normLang(req.body && req.body.from) || d.primary_lang;
  const src = body[from];
  if (!src || !src.body.trim()) return res.status(400).json({ error: `There is no ${from.toUpperCase()} content to translate from.` });
  const targets = Array.isArray(req.body && req.body.to) && req.body.to.length ? req.body.to.filter((l) => H.LANGS.includes(l) && l !== from) : H.LANGS.filter((l) => l !== from);
  const result = {}; let anyPartial = false;
  // Translate every target language concurrently, and within each the body chunks +
  // title in parallel too (bounded), so a multi-paragraph doc drafts in a few seconds
  // instead of ~15s of back-to-back MyMemory calls. Failures still degrade gracefully.
  await Promise.all(targets.map(async (to) => {
    try {
      const [tb, tt] = await Promise.all([
        H.translateLong(translate, src.body, from, to),
        (async () => { try { const r = await translate(src.title.slice(0, 480), from, to); return (r && r.text) ? r.text : src.title; } catch { return src.title; } })(),
      ]);
      body[to] = { title: tt, body: tb.text };
      result[to] = { partial: tb.partial };
      if (tb.partial) anyPartial = true;
    } catch (e) { result[to] = { error: true }; }
  }));
  db.prepare(`UPDATE hr_documents SET body=?, updated_at=datetime('now') WHERE id=?`).run(JSON.stringify(body), d.id);
  res.json({ success: true, body, result, partial: anyPartial, note: 'Machine-drafted — please review and edit each translation before sending.' });
});

// Assign to staff + send (locks content).
router.post('/documents/:id/assign', author, (req, res) => {
  const d = getDoc(req.params.id);
  if (!d || d.kind !== 'document') return res.status(404).json({ error: 'Document not found.' });
  if (!(d.author_id === req.user.id || isOrgAdmin(req) || userSeesAll(req) || (d.location_id != null && userCanAccessLocation(req, d.location_id)))) return res.status(403).json({ error: 'You cannot send this document.' });
  if (d.status === 'archived') return res.status(409).json({ error: 'This document is archived.' });
  const ids = (Array.isArray(req.body && req.body.user_ids) ? req.body.user_ids : []).map((n) => Number(n)).filter(Boolean);
  if (!ids.length) return res.status(400).json({ error: 'Select at least one staff member.' });
  const allowed = ids.filter((uid) => canManageUser(req, uid) && db.prepare(`SELECT 1 FROM users WHERE id=? AND is_active=1`).get(uid));
  if (!allowed.length) return res.status(400).json({ error: 'None of the selected staff are ones you can send to.' });
  const ins = db.prepare(`INSERT OR IGNORE INTO hr_document_assignments (document_id, user_id, assigned_by) VALUES (?,?,?)`);
  let added = 0;
  const title = H.pickLang(d.body, d.primary_lang, d.primary_lang).title || d.title;
  for (const uid of allowed) {
    const r = ins.run(d.id, uid, req.user.id);
    if (r.changes) {
      added++;
      try { notify(req.user.id, uid, `New document to review: ${title}`, `You have a document to review and sign: “${title}”. Open My Documents in the app to read and sign it.${d.due_date ? ` Please complete it by ${d.due_date}.` : ''}`); } catch { /* best-effort */ }
    }
  }
  if (d.status === 'draft') db.prepare(`UPDATE hr_documents SET status='sent', sent_at=datetime('now') WHERE id=?`).run(d.id);
  try { auditLog(req, 'hrdoc_assign', 'hr_document', d.id, { added, user_ids: allowed }); } catch { /* best-effort */ }
  res.json({ success: true, added, assigned: allowed.length, counts: counts(d.id) });
});

// Manually nudge everyone still pending.
router.post('/documents/:id/remind', author, (req, res) => {
  const d = getDoc(req.params.id);
  if (!d || d.kind !== 'document') return res.status(404).json({ error: 'Document not found.' });
  if (!canViewDoc(req, d)) return res.status(403).json({ error: 'You do not have access to this document.' });
  const title = H.pickLang(d.body, d.primary_lang, d.primary_lang).title || d.title;
  const pend = db.prepare(`SELECT id, user_id FROM hr_document_assignments WHERE document_id=? AND status IN ('pending','viewed')`).all(d.id);
  for (const a of pend) {
    try { notify(d.author_id || req.user.id, a.user_id, `Reminder: please sign “${title}”`, `This is a reminder to review and sign “${title}” in My Documents.${d.due_date ? ` Due ${d.due_date}.` : ''}`); } catch { /* best-effort */ }
    db.prepare(`UPDATE hr_document_assignments SET reminders=reminders+1, last_reminded_at=datetime('now') WHERE id=?`).run(a.id);
  }
  res.json({ success: true, reminded: pend.length });
});

router.post('/documents/:id/archive', author, (req, res) => {
  const d = getDoc(req.params.id);
  if (!d || d.kind !== 'document') return res.status(404).json({ error: 'Document not found.' });
  if (!(d.author_id === req.user.id || isOrgAdmin(req) || userSeesAll(req))) return res.status(403).json({ error: 'You cannot archive this document.' });
  db.prepare(`UPDATE hr_documents SET status='archived' WHERE id=?`).run(d.id);
  res.json({ success: true });
});

// Permanently delete a document — the hard alternative to archiving, e.g. for a
// draft or a document created by mistake. Removes the document and its assignment
// tracking. Signed PDFs already filed in each staffer's document folder are KEPT
// (that's the employee's record), as are the signing acknowledgments.
router.delete('/documents/:id', author, (req, res) => {
  const d = getDoc(req.params.id);
  if (!d || d.kind !== 'document') return res.status(404).json({ error: 'Document not found.' });
  if (!(d.author_id === req.user.id || isOrgAdmin(req) || userSeesAll(req))) return res.status(403).json({ error: 'You cannot delete this document.' });
  const c = counts(d.id);
  db.prepare(`DELETE FROM hr_document_assignments WHERE document_id=?`).run(d.id);
  db.prepare(`DELETE FROM hr_documents WHERE id=?`).run(d.id);
  try { auditLog(req, 'hrdoc_delete', 'hr_document', d.id, { title: d.title, status: d.status, signed: c.signed, assigned: c.assigned }); } catch { /* best-effort */ }
  res.json({ success: true, signed: c.signed });
});

// Record a manager witness note on an assignment (e.g. "presented in person,
// employee refused to sign"), optionally marking it declined.
router.post('/documents/:id/assignment/:aid/witness', author, (req, res) => {
  const d = getDoc(req.params.id);
  if (!d || d.kind !== 'document') return res.status(404).json({ error: 'Document not found.' });
  const a = db.prepare(`SELECT * FROM hr_document_assignments WHERE id=? AND document_id=?`).get(req.params.aid, d.id);
  if (!a) return res.status(404).json({ error: 'Assignment not found.' });
  if (!canManageUser(req, a.user_id) && !canViewDoc(req, d)) return res.status(403).json({ error: 'You cannot act on this assignment.' });
  const note = String(req.body && req.body.note || '').trim().slice(0, 1000);
  const markDeclined = !!(req.body && req.body.mark_declined) && a.status !== 'signed';
  db.prepare(`UPDATE hr_document_assignments SET witness_note=?${markDeclined ? `, status='declined'` : ''} WHERE id=?`).run(note || a.witness_note, a.id);
  try { auditLog(req, 'hrdoc_witness', 'hr_document', d.id, { assignment_id: a.id, mark_declined: markDeclined }); } catch { /* best-effort */ }
  res.json({ success: true });
});

// View a signed PDF (author / admin / the signer's manager).
router.get('/documents/:id/assignment/:aid/pdf', author, (req, res) => {
  const d = getDoc(req.params.id);
  if (!d || d.kind !== 'document') return res.status(404).json({ error: 'Document not found.' });
  const a = db.prepare(`SELECT * FROM hr_document_assignments WHERE id=? AND document_id=?`).get(req.params.aid, d.id);
  if (!a || !a.document_pdf_id) return res.status(404).json({ error: 'No signed copy on file.' });
  if (!(canViewDoc(req, d) || canManageUser(req, a.user_id))) return res.status(403).json({ error: 'You do not have access to this signed copy.' });
  const doc = db.prepare(`SELECT filename, mime, bytes FROM staff_documents WHERE id=? AND user_id=?`).get(a.document_pdf_id, a.user_id);
  if (!doc) return res.status(404).json({ error: 'No signed copy on file.' });
  const buf = Buffer.from(doc.bytes);
  res.setHeader('Content-Type', doc.mime || 'application/pdf');
  res.setHeader('Content-Length', buf.length);
  res.setHeader('Content-Disposition', `inline; filename="${(doc.filename || 'document.pdf').replace(/[^\w.\-]+/g, '_')}"`);
  res.setHeader('Cache-Control', 'private, max-age=60');
  res.end(buf);
});

// Reports → Documents: status rollup across documents the viewer can see.
router.get('/report', author, (req, res) => {
  const conds = [`kind='document'`, `status!='archived'`], args = [];
  if (!(userSeesAll(req) || isOrgAdmin(req))) {
    const ids = accessibleLocationIds(req) || [];
    const ph = ids.map(() => '?').join(',');
    conds.push(`(author_id=?${ids.length ? ` OR location_id IN (${ph})` : ''})`);
    args.push(req.user.id, ...ids);
  }
  const rows = db.prepare(`SELECT d.id, d.category, d.title, d.sign_mode, d.enforcement, d.status, d.due_date, d.sent_at, d.created_at, l.name AS location, u.name AS author
    FROM hr_documents d LEFT JOIN locations l ON l.id=d.location_id LEFT JOIN users u ON u.id=d.author_id
    WHERE ${conds.join(' AND ')} ORDER BY d.id DESC`).all(...args);
  const today = localDate(DEFAULT_TZ);
  const cmap = countsForDocs(rows.map((r) => r.id));
  res.json({ documents: rows.map((r) => { const c = cmap.get(r.id); return { ...r, counts: c, overdue: !!(r.due_date && r.status === 'sent' && r.due_date < today && (c.pending + c.viewed) > 0) }; }) });
});

// ════════════════════════════════ STAFF SIDE ════════════════════════════════
// Serialize an assignment + its document for a staffer, localized to `lang`.
function myView(a, lang) {
  const d = db.prepare(`SELECT * FROM hr_documents WHERE id=?`).get(a.document_id);
  const authorName = (db.prepare(`SELECT name FROM users WHERE id=?`).get(d.author_id) || {}).name || null;
  const chosen = H.pickLang(d.body, lang, d.primary_lang);
  return {
    assignment_id: a.id, document_id: d.id, category: d.category, category_label: H.CATEGORY_LABEL,
    sign_mode: d.sign_mode, enforcement: d.enforcement, allow_response: !!d.allow_response, due_date: d.due_date,
    status: a.status, assigned_at: a.assigned_at, viewed_at: a.viewed_at, signed_at: a.signed_at,
    from: authorName, lang: chosen.lang, title: chosen.title, body: chosen.body,
    filled_langs: H.filledLangs(d.body), bodies: H.parseBody(d.body),
    response_text: a.response_text, decline_reason: a.decline_reason,
    has_pdf: !!a.document_pdf_id, signed_name: a.full_name,
    attest: H.ATTEST[d.sign_mode], attest_heading: H.ATTEST_HEADING[d.sign_mode], action_label: H.ACTION_LABEL[d.sign_mode], ui: H.UI,
  };
}

// List my assignments (pending first), with localized titles.
router.get('/mine', staffAuth, (req, res) => {
  const lang = H.normLang(req.query.lang);
  const rows = db.prepare(`SELECT a.*, d.category, d.sign_mode, d.enforcement, d.due_date, d.body, d.primary_lang, d.author_id
    FROM hr_document_assignments a JOIN hr_documents d ON d.id=a.document_id
    WHERE a.user_id=? AND d.status!='archived' ORDER BY (a.status IN ('signed','declined')), a.id DESC`).all(req.me.id);
  const order = { pending: 0, viewed: 1, declined: 2, signed: 3 };
  const items = rows.map((a) => {
    const chosen = H.pickLang(a.body, lang, a.primary_lang);
    return { assignment_id: a.id, document_id: a.document_id, category: a.category, sign_mode: a.sign_mode, enforcement: a.enforcement,
      status: a.status, due_date: a.due_date, assigned_at: a.assigned_at, signed_at: a.signed_at, title: chosen.title, has_pdf: !!a.document_pdf_id };
  }).sort((x, y) => (order[x.status] - order[y.status]) || (y.assignment_id - x.assignment_id));
  res.json({ documents: items, pending: items.filter((i) => i.status === 'pending' || i.status === 'viewed').length });
});

// Gate payload — what I must act on, split by enforcement tier.
router.get('/mine/pending', staffAuth, (req, res) => {
  const lang = H.normLang(req.query.lang);
  const rows = db.prepare(`SELECT a.id AS assignment_id, a.document_id, a.status, d.enforcement, d.sign_mode, d.category, d.due_date, d.body, d.primary_lang
    FROM hr_document_assignments a JOIN hr_documents d ON d.id=a.document_id
    WHERE a.user_id=? AND a.status IN ('pending','viewed') AND d.status='sent'
    ORDER BY (d.enforcement='block') DESC, a.id`).all(req.me.id);
  const map = (a) => { const c = H.pickLang(a.body, lang, a.primary_lang); return { assignment_id: a.assignment_id, document_id: a.document_id, enforcement: a.enforcement, sign_mode: a.sign_mode, category: a.category, due_date: a.due_date, title: c.title }; };
  const items = rows.map(map);
  res.json({
    count: items.length,
    blocking: items.filter((i) => i.enforcement === 'block'),
    clockin: items.filter((i) => i.enforcement === 'clockin'),
    reminder: items.filter((i) => i.enforcement === 'reminder'),
  });
});

const myAssignment = (req) => db.prepare(`SELECT * FROM hr_document_assignments WHERE id=? AND user_id=?`).get(req.params.aid, req.me.id);

// Read one document (marks it viewed).
router.get('/mine/:aid', staffAuth, (req, res) => {
  const a = myAssignment(req);
  if (!a) return res.status(404).json({ error: 'Document not found.' });
  if (a.status === 'pending') { db.prepare(`UPDATE hr_document_assignments SET status='viewed', viewed_at=datetime('now') WHERE id=?`).run(a.id); a.status = 'viewed'; a.viewed_at = new Date().toISOString(); }
  res.json(myView(a, H.normLang(req.query.lang)));
});

// Sign (typed name + checkbox). Idempotent once signed.
router.post('/mine/:aid/sign', staffAuth, async (req, res) => {
  const a = myAssignment(req);
  if (!a) return res.status(404).json({ error: 'Document not found.' });
  if (a.status === 'signed') return res.json({ success: true, already: true, signed_at: a.signed_at, document_id: a.document_pdf_id });
  const d = db.prepare(`SELECT * FROM hr_documents WHERE id=?`).get(a.document_id);
  if (!d) return res.status(404).json({ error: 'Document not found.' });
  const agree = req.body && (req.body.agree === true || req.body.agree === 'true' || req.body.agree === 1);
  const fullName = String((req.body && req.body.full_name) || '').trim().replace(/\s+/g, ' ').slice(0, 120);
  const lang = H.normLang(req.body && req.body.lang);
  const responseText = d.allow_response ? String((req.body && req.body.response_text) || '').trim().slice(0, 4000) : '';
  if (!agree) return res.status(400).json({ error: 'Please tick the box to confirm.' });
  if (fullName.length < 2 || !/\p{L}/u.test(fullName)) return res.status(400).json({ error: 'Please type your full name as your signature.' });

  const prof = db.prepare(`SELECT employee_code FROM staff_profiles WHERE user_id=?`).get(req.me.id) || {};
  const usr = db.prepare(`SELECT name, email FROM users WHERE id=?`).get(req.me.id) || {};
  const chosen = H.pickLang(d.body, lang, d.primary_lang);
  const nowIso = new Date().toISOString();
  const label = signedLabel(nowIso);
  const ip = clientIp(req), ua = clientUa(req);

  // Record the signing event, then render + file the PDF.
  const ins = db.prepare(`INSERT INTO staff_acknowledgments (user_id, policy, version, full_name, lang, signed_at, ip, user_agent) VALUES (?,?,?,?,?,?,?,?)`)
    .run(req.me.id, H.POLICY, String(d.version || 1), fullName, lang, nowIso, ip, ua);
  const ackId = Number(ins.lastInsertRowid);
  let pdf;
  try {
    pdf = await H.renderDocPdf({ docId: d.id, version: d.version, category: d.category, signMode: d.sign_mode, title: chosen.title, body: chosen.body,
      employeeName: usr.name || req.me.name, employeeRef: prof.employee_code || usr.email || '', fullName, signedAtLabel: label, ip, userAgent: ua, assignmentId: a.id, lang, responseText });
  } catch (e) { db.prepare(`DELETE FROM staff_acknowledgments WHERE id=?`).run(ackId); return res.status(500).json({ error: 'Could not generate your signed form — please try again.' }); }
  const filename = `${(chosen.title || 'Document').slice(0, 60)} (${lang}, signed ${nowIso.slice(0, 10)}).pdf`;
  const note = `${chosen.title} — ${d.sign_mode} (${H.LANG_LABEL[lang]}), e-signed ${label}`;
  const docInfo = db.prepare(`INSERT INTO staff_documents (user_id, filename, mime, byte_size, note, bytes, uploaded_by) VALUES (?,?,?,?,?,?,?)`)
    .run(req.me.id, filename, 'application/pdf', pdf.length, note, pdf, req.me.id);
  const documentId = Number(docInfo.lastInsertRowid);
  db.prepare(`UPDATE staff_acknowledgments SET document_id=? WHERE id=?`).run(documentId, ackId);
  db.prepare(`UPDATE hr_document_assignments SET status='signed', signed_at=?, lang=?, full_name=?, response_text=?, ack_id=?, document_pdf_id=? WHERE id=?`)
    .run(nowIso, lang, fullName, responseText || null, ackId, documentId, a.id);
  // Let the author know it's done (and surface any written response).
  try { notify(req.me.id, d.author_id, `Signed: ${chosen.title}`, `${usr.name || req.me.name} signed “${chosen.title}”.${responseText ? ` Response: “${responseText}”` : ''}`); } catch { /* best-effort */ }
  res.json({ success: true, signed_at: nowIso, document_id: documentId, lang });
});

// Decline to sign (records the refusal + notifies the author).
router.post('/mine/:aid/decline', staffAuth, (req, res) => {
  const a = myAssignment(req);
  if (!a) return res.status(404).json({ error: 'Document not found.' });
  if (a.status === 'signed') return res.status(409).json({ error: 'You have already signed this document.' });
  const d = db.prepare(`SELECT * FROM hr_documents WHERE id=?`).get(a.document_id);
  const reason = String((req.body && req.body.reason) || '').trim().slice(0, 1000);
  db.prepare(`UPDATE hr_document_assignments SET status='declined', decline_reason=? WHERE id=?`).run(reason || null, a.id);
  const title = H.pickLang(d.body, d.primary_lang, d.primary_lang).title || d.title;
  try { notify(req.me.id, d.author_id, `Declined: ${title}`, `${req.me.name} declined to sign “${title}”.${reason ? ` Reason: “${reason}”` : ''}`); } catch { /* best-effort */ }
  res.json({ success: true });
});

// Stream my own signed PDF.
router.get('/mine/:aid/pdf', staffAuth, (req, res) => {
  const a = myAssignment(req);
  if (!a || !a.document_pdf_id) return res.status(404).json({ error: 'No signed copy on file.' });
  const doc = db.prepare(`SELECT filename, mime, bytes FROM staff_documents WHERE id=? AND user_id=?`).get(a.document_pdf_id, req.me.id);
  if (!doc) return res.status(404).json({ error: 'No signed copy on file.' });
  const buf = Buffer.from(doc.bytes);
  res.setHeader('Content-Type', doc.mime || 'application/pdf');
  res.setHeader('Content-Length', buf.length);
  res.setHeader('Content-Disposition', `inline; filename="${(doc.filename || 'document.pdf').replace(/[^\w.\-]+/g, '_')}"`);
  res.setHeader('Cache-Control', 'private, max-age=60');
  res.end(buf);
});

// ── Reminder / escalation sweep ─────────────────────────────────────────────
// Once a day per pending assignment: nudge the staffer; past the due date, promote
// the document to a hard gate and tell the author. Idempotent + best-effort.
let hrSweepTimer = null;
function runHrDocReminderSweep() {
  try {
    const today = localDate(DEFAULT_TZ);
    const docs = db.prepare(`SELECT * FROM hr_documents WHERE kind='document' AND status='sent'`).all();
    for (const d of docs) {
      const overdue = d.due_date && d.due_date < today;
      if (overdue && d.enforcement !== 'block') { db.prepare(`UPDATE hr_documents SET enforcement='block' WHERE id=?`).run(d.id); d.enforcement = 'block'; }
      const title = H.pickLang(d.body, d.primary_lang, d.primary_lang).title || d.title;
      const pend = db.prepare(`SELECT * FROM hr_document_assignments WHERE document_id=? AND status IN ('pending','viewed')`).all(d.id);
      for (const a of pend) {
        const last = a.last_reminded_at ? new Date(a.last_reminded_at).getTime() : 0;
        if (Date.now() - last < 20 * 3600 * 1000) continue; // at most ~once a day
        try { notify(d.author_id, a.user_id, `${overdue ? 'Overdue' : 'Reminder'}: please sign “${title}”`, `Please review and sign “${title}” in My Documents.${d.due_date ? ` Due ${d.due_date}.` : ''}`); } catch { /* best-effort */ }
        db.prepare(`UPDATE hr_document_assignments SET reminders=reminders+1, last_reminded_at=datetime('now') WHERE id=?`).run(a.id);
      }
      // (Overdue status is also surfaced to authors on Reports → Documents.)
    }
  } catch (e) { console.error('hrDocReminderSweep failed:', e.message); }
}
function startHrDocReminderSweep() {
  if (hrSweepTimer) return;
  const everyMs = (parseInt(process.env.HRDOC_SWEEP_MIN || '', 10) || 180) * 60 * 1000; // default every 3h
  hrSweepTimer = setInterval(runHrDocReminderSweep, everyMs);
  if (hrSweepTimer.unref) hrSweepTimer.unref();
  setTimeout(runHrDocReminderSweep, 60 * 1000); // first pass shortly after boot
}

module.exports = router;
module.exports.startHrDocReminderSweep = startHrDocReminderSweep;
module.exports.runHrDocReminderSweep = runHrDocReminderSweep;
