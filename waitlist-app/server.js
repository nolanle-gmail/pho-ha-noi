const express = require('express');
const cors = require('cors');
const path = require('path');
const { migrate } = require('./db/schema');

migrate();

const app = express();
// Behind a reverse proxy (Caddy/nginx/Lightsail LB), set TRUST_PROXY so req.ip is
// the real client IP (needed for rate limiting). e.g. TRUST_PROXY=1 or "loopback".
if (process.env.TRUST_PROXY) app.set('trust proxy', /^\d+$/.test(process.env.TRUST_PROXY) ? Number(process.env.TRUST_PROXY) : process.env.TRUST_PROXY);
app.use(cors());
app.use(express.json({ limit: '16kb' })); // small bodies only — this is a waitlist
app.use(express.static(path.join(__dirname, 'public')));

app.get('/health', (req, res) => res.json({ status: 'ok', app: 'Pho Ha Noi — Waitlist' }));
// Notification setup guide (public, no login) — a shareable how-to for staff.
app.get('/setup', (req, res) => res.sendFile(path.join(__dirname, 'public', 'setup.html')));
// SMS terms & privacy policy (public) — required for A2P / toll-free registration.
app.get('/sms-policy', (req, res) => res.sendFile(path.join(__dirname, 'public', 'sms-policy.html')));
// Customer self-check-in kiosk (public, no login). /checkin/<slug> pins a store.
app.get(['/checkin', '/checkin/*'], (req, res) => res.sendFile(path.join(__dirname, 'public', 'checkin.html')));
// Activity trail — logins, writes (incl. self check-ins), and denied attempts.
app.use(require('./lib/activity').activityLogger);
app.use('/api/auth', require('./routes/auth'));
app.use('/api/public', require('./routes/public'));
app.use('/api/waitlist', require('./routes/waitlist'));
app.use('/api/floormap', require('./routes/floormap'));
app.use('/api/service', require('./routes/service'));
app.use('/api/mytasks', require('./routes/mytasks'));
app.use('/api/myschedule', require('./routes/schedule'));
app.use('/api/activity-feed', require('./routes/activityfeed'));
app.use('/api/messages', require('./routes/messages'));
app.use('/api/chat', require('./routes/chat'));
app.use('/api/call', require('./routes/call'));
app.use('/api/push', require('./routes/push'));
app.use('/api/alerts', require('./routes/alerts'));
app.use('/api/serviceflow', require('./routes/serviceflow'));
app.use('/api/invscan', require('./routes/invscan'));
app.use('/api/timeclock', require('./routes/timeclock'));
app.use('/api/hrdocs', require('./routes/hrdocs'));   // staff review & e-sign HR documents (proxy)
app.use('/api/translate', require('./routes/translate'));
app.use('/api/stream', require('./routes/stream'));
app.use('/api/wl-feed', require('./routes/wl-feed'));   // read feed for the Management app (service key)

const PORT = process.env.PORT || 4002;
if (require.main === module) app.listen(PORT, () => console.log(`Pho Ha Noi Waitlist running on http://localhost:${PORT}`));

module.exports = app;
