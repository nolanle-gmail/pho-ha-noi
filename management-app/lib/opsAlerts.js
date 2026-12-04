// Ops/manager alert log. One place every operational alert is recorded so leadership can review
// them searchably (Reports → Alerts Log) instead of each one flooding Nha Le's inbox. Best-effort:
// logging must never throw into the alert path (the alert itself is more important than the log row).
const db = require('../db/database');
const { localDate, DEFAULT_TZ } = require('./tz');

// Record one alert. `category` groups them ('timeclock' | 'waitlist' | 'distribution'); `type` is a
// short kind (usually the alert subject); `staffId` is the staff the alert is ABOUT (null for guest
// alerts). `alert_date` is stamped in the location's local timezone so date filters read naturally.
function logOpsAlert({ category, type = null, locationId = null, staffId = null, staffName = null, subject = null, body = null }) {
  try {
    let tz = DEFAULT_TZ;
    if (locationId) { try { const l = db.prepare('SELECT timezone FROM locations WHERE id=?').get(locationId); if (l && l.timezone) tz = l.timezone; } catch { /* */ } }
    if (staffId && !staffName) { try { const u = db.prepare('SELECT name FROM users WHERE id=?').get(staffId); staffName = u ? u.name : null; } catch { /* */ } }
    db.prepare(`INSERT INTO ops_alerts (alert_date, category, type, location_id, staff_id, staff_name, subject, body)
      VALUES (?,?,?,?,?,?,?,?)`).run(localDate(tz), category || null, type || subject || null, locationId, staffId || null, staffName, subject, body);
  } catch (e) { try { console.error('logOpsAlert failed:', e.message); } catch { /* */ } }
}

module.exports = { logOpsAlert };
