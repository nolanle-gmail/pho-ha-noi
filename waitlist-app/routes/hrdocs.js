// Staff-app "My Documents" — a thin proxy to Management's HR-document self-service,
// acting as the signed-in staff member (service key + ?as=email), like the My Hours
// and messages proxies. Staff read & e-sign manager-authored documents here; the
// signed PDF is filed in their document folder on the Management side.
const express = require('express');
const { verifyToken } = require('../lib/auth');

const router = express.Router();
router.use(verifyToken);

const MGMT_URL = (process.env.MGMT_URL || 'http://localhost:4001').replace(/\/$/, '');
const KEY = process.env.FLOORPLAN_SERVICE_KEY || 'dev-floorplan-key';

const emailOf = (req) => (req.user.email || '').toLowerCase();
const fwd = (req) => ({
  'X-Service-Key': KEY,
  'User-Agent': req.headers['user-agent'] || '',
  'X-Forwarded-For': (req.headers['x-forwarded-for'] || req.ip || '').toString(),
});

// GET passthroughs: list, gate payload, a single document.
for (const [path, qextra] of [['/mine', true], ['/mine/pending', true]]) {
  router.get(path, async (req, res) => {
    const email = emailOf(req); if (!email) return res.status(400).json({ error: 'No identity for this account.' });
    const lang = /^(en|es|vi)$/.test(req.query.lang || '') ? `&lang=${req.query.lang}` : '';
    try {
      const r = await fetch(`${MGMT_URL}/api/hrdocs${path}?as=${encodeURIComponent(email)}${lang}`, { headers: { 'X-Service-Key': KEY } });
      res.status(r.status).json(await r.json().catch(() => ({})));
    } catch { res.status(502).json({ error: 'Documents are temporarily unavailable.' }); }
  });
}

router.get('/mine/:aid', async (req, res) => {
  const email = emailOf(req); if (!email) return res.status(400).json({ error: 'No identity for this account.' });
  const lang = /^(en|es|vi)$/.test(req.query.lang || '') ? `&lang=${req.query.lang}` : '';
  try {
    const r = await fetch(`${MGMT_URL}/api/hrdocs/mine/${encodeURIComponent(req.params.aid)}?as=${encodeURIComponent(email)}${lang}`, { headers: { 'X-Service-Key': KEY } });
    res.status(r.status).json(await r.json().catch(() => ({})));
  } catch { res.status(502).json({ error: 'The document is temporarily unavailable.' }); }
});

// Sign / decline — preserve the staffer's device for the signed record's audit trail.
for (const action of ['sign', 'decline']) {
  router.post(`/mine/:aid/${action}`, async (req, res) => {
    const email = emailOf(req); if (!email) return res.status(400).json({ error: 'No identity for this account.' });
    try {
      const r = await fetch(`${MGMT_URL}/api/hrdocs/mine/${encodeURIComponent(req.params.aid)}/${action}?as=${encodeURIComponent(email)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...fwd(req) }, body: JSON.stringify(req.body || {}),
      });
      res.status(r.status).json(await r.json().catch(() => ({})));
    } catch { res.status(502).json({ error: 'Could not record that right now — please try again.' }); }
  });
}

// Stream the staffer's own signed PDF back through the proxy.
router.get('/mine/:aid/pdf', async (req, res) => {
  const email = emailOf(req); if (!email) return res.status(400).json({ error: 'No identity for this account.' });
  try {
    const r = await fetch(`${MGMT_URL}/api/hrdocs/mine/${encodeURIComponent(req.params.aid)}/pdf?as=${encodeURIComponent(email)}`, { headers: { 'X-Service-Key': KEY } });
    if (!r.ok) return res.status(r.status).json(await r.json().catch(() => ({ error: 'No signed copy on file.' })));
    const buf = Buffer.from(await r.arrayBuffer());
    res.setHeader('Content-Type', r.headers.get('content-type') || 'application/pdf');
    res.setHeader('Content-Length', buf.length);
    res.setHeader('Content-Disposition', r.headers.get('content-disposition') || 'inline; filename="document.pdf"');
    res.setHeader('Cache-Control', 'private, max-age=60');
    res.end(buf);
  } catch { res.status(502).json({ error: 'Your signed copy is temporarily unavailable.' }); }
});

module.exports = router;
