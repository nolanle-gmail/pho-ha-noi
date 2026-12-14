// In-app calling (Staff app) — a thin proxy to the Management call service, acting
// "as" the signed-in staff email. Management mints the LiveKit token; the browser
// connects to LiveKit directly. Ring/decline/end signals arrive over the shared
// stream (forwarded from Management), so nothing extra is needed for incoming calls.
const express = require('express');
const { verifyToken } = require('../lib/auth');

const router = express.Router();
router.use(verifyToken);
const MGMT_URL = (process.env.MGMT_URL || 'http://localhost:4001').replace(/\/$/, '');
const KEY = process.env.FLOORPLAN_SERVICE_KEY || 'dev-floorplan-key';

async function proxy(res, path, opts = {}) {
  try {
    const r = await fetch(`${MGMT_URL}${path}`, {
      method: opts.method || 'GET',
      headers: { 'X-Service-Key': KEY, ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
      body: opts.body,
    });
    res.status(r.status).json(await r.json().catch(() => ({})));
  } catch { res.status(502).json({ error: 'Calling is temporarily unavailable.' }); }
}
const asParam = (req) => `as=${encodeURIComponent((req.user.email || '').toLowerCase())}`;
const hasEmail = (req, res) => { if ((req.user.email || '').toLowerCase()) return true; res.status(400).json({ error: 'No staff identity for this account.' }); return false; };

router.get('/config', (req, res) => { if (!hasEmail(req, res)) return; proxy(res, `/api/call/config?${asParam(req)}`); });
router.post('/token', (req, res) => { if (!hasEmail(req, res)) return; proxy(res, `/api/call/token?${asParam(req)}`, { method: 'POST', body: JSON.stringify(req.body || {}) }); });
router.post('/signal', (req, res) => { if (!hasEmail(req, res)) return; proxy(res, `/api/call/signal?${asParam(req)}`, { method: 'POST', body: JSON.stringify(req.body || {}) }); });
router.get('/history', (req, res) => { if (!hasEmail(req, res)) return; proxy(res, `/api/call/history?${asParam(req)}`); });
router.get('/missed-count', (req, res) => { if (!hasEmail(req, res)) return; proxy(res, `/api/call/missed-count?${asParam(req)}`); });
router.post('/seen', (req, res) => { if (!hasEmail(req, res)) return; proxy(res, `/api/call/seen?${asParam(req)}`, { method: 'POST', body: '{}' }); });

module.exports = router;
