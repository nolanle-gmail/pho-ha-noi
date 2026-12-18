// Schema for the Pho Ha Noi inventory system. Ported from the source design
// (C:\Restaurant_Design) and consolidated so every column exists up front.
const db = require('./database');

function migrate() {
  db.exec(`
    -- Staff/user accounts with roles.
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      phone TEXT,                          -- 10-digit login credential (stored digits only)
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL, -- validated in code against the access-level registry (lib/auth.js)
      location_id INTEGER REFERENCES locations(id),
      hourly_rate REAL NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now'))
    );

    -- Access-level registry (the "Roles" managed on the Access Levels page).
    -- Seeded from lib/auth.js defaults; Owner/Admin can add/edit/remove rows.
    -- 'scope' is the role's access level (all / location / self); 'caps' is a
    -- JSON array of capabilities (org, manage, ops, reports, central, delivery).
    CREATE TABLE IF NOT EXISTS roles (
      key         TEXT PRIMARY KEY,
      label       TEXT NOT NULL,
      scope       TEXT NOT NULL DEFAULT 'self',
      rank        INTEGER NOT NULL DEFAULT 10,
      caps        TEXT NOT NULL DEFAULT '[]',
      is_builtin  INTEGER NOT NULL DEFAULT 0,
      is_active   INTEGER NOT NULL DEFAULT 1,
      created_at  TEXT DEFAULT (datetime('now'))
    );

    -- Physical locations (restaurants / central commissary).
    CREATE TABLE IF NOT EXISTS locations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      address TEXT,
      city TEXT,
      state TEXT,
      zip TEXT,
      phone TEXT,
      email TEXT,
      timezone TEXT DEFAULT 'America/Los_Angeles',
      opening_date TEXT,
      seats INTEGER DEFAULT 0,
      type TEXT NOT NULL DEFAULT 'restaurant',
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','draft','closed')),
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now'))
    );

    -- Operating hours per location (day_of_week 0=Mon … 6=Sun). Each day may have
    -- up to two service periods: period 1 (open_time/close_time) and an optional
    -- period 2 (open_time2/close_time2), e.g. lunch 11:00–15:00 + dinner 17:00–21:00.
    CREATE TABLE IF NOT EXISTS location_hours (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id INTEGER NOT NULL REFERENCES locations(id),
      day_of_week INTEGER NOT NULL,
      open_time TEXT,
      close_time TEXT,
      open_time2 TEXT,
      close_time2 TEXT,
      is_closed INTEGER NOT NULL DEFAULT 0,
      UNIQUE(location_id, day_of_week)
    );

    -- Equipment / assets at a location, with vendor + maintenance tracking.
    CREATE TABLE IF NOT EXISTS equipment (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id INTEGER NOT NULL REFERENCES locations(id),
      name TEXT NOT NULL,
      category TEXT,
      model TEXT,
      serial TEXT,
      vendor TEXT,
      vendor_phone TEXT,
      purchase_date TEXT,
      warranty_expiry TEXT,
      maintenance_freq TEXT DEFAULT 'quarterly',
      last_service TEXT,
      next_service TEXT,
      status TEXT NOT NULL DEFAULT 'operational' CHECK(status IN ('operational','needs_service','out_of_order')),
      notes TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_equip_loc ON equipment(location_id);

    -- ── Central Kitchen (production & supply hub) ─────────────────────────
    -- Items the central kitchen produces (broths, prepped proteins, sauces).
    CREATE TABLE IF NOT EXISTS ck_products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      unit TEXT DEFAULT 'each',
      batch_yield REAL NOT NULL DEFAULT 0,      -- gross output per batch
      shrinkage_pct REAL NOT NULL DEFAULT 0,    -- yield loss (0–1)
      safety_stock REAL NOT NULL DEFAULT 0,
      on_hand REAL NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    );
    -- Master recipe: raw inventory ingredients + quantity per batch.
    CREATE TABLE IF NOT EXISTS ck_recipe_ingredients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES ck_products(id),
      item_name TEXT NOT NULL,
      quantity REAL NOT NULL DEFAULT 0
    );
    -- Daily item requests submitted by each store location.
    CREATE TABLE IF NOT EXISTS store_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id INTEGER NOT NULL REFERENCES locations(id),
      product_id INTEGER NOT NULL REFERENCES ck_products(id),
      quantity REAL NOT NULL DEFAULT 0,
      request_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'requested' CHECK(status IN ('requested','fulfilled')),
      created_at TEXT DEFAULT (datetime('now'))
    );
    -- Production batch runs, with yield/shrinkage tracking.
    CREATE TABLE IF NOT EXISTS ck_production_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES ck_products(id),
      batches REAL NOT NULL,
      planned_output REAL NOT NULL,
      actual_output REAL NOT NULL,
      shrinkage_loss REAL NOT NULL DEFAULT 0,
      produced_at TEXT DEFAULT (datetime('now')),
      produced_by INTEGER REFERENCES users(id)
    );
    -- CK HR: task assignments (optionally photo-verified) and shift schedule.
    CREATE TABLE IF NOT EXISTS ck_tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      assigned_to INTEGER REFERENCES users(id),
      requires_photo INTEGER NOT NULL DEFAULT 0,
      photo_url TEXT,
      status TEXT NOT NULL DEFAULT 'assigned' CHECK(status IN ('assigned','done')),
      due TEXT,
      location_id INTEGER REFERENCES locations(id),
      created_at TEXT DEFAULT (datetime('now')),
      completed_at TEXT
    );
    CREATE TABLE IF NOT EXISTS ck_shifts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      shift_date TEXT NOT NULL,
      start_time TEXT,
      end_time TEXT,
      location_id INTEGER REFERENCES locations(id)
    );
    CREATE INDEX IF NOT EXISTS idx_sr_date ON store_requests(request_date, product_id);
    CREATE INDEX IF NOT EXISTS idx_ckrec_prod ON ck_recipe_ingredients(product_id);

    -- Inventory items — stock is per (item_name, location). Attributes: SKU,
    -- category, unit, reorder trigger (min_quantity), target level (par_level),
    -- and rolling unit cost for valuation/COGS.
    CREATE TABLE IF NOT EXISTS inventory (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id INTEGER NOT NULL REFERENCES locations(id),
      item_name TEXT NOT NULL,
      category TEXT,
      unit TEXT DEFAULT 'units',
      quantity REAL DEFAULT 0,
      min_quantity REAL DEFAULT 10,
      par_level REAL,
      unit_cost REAL NOT NULL DEFAULT 0,
      sku TEXT,
      description TEXT,
      notes TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      last_updated TEXT DEFAULT (datetime('now'))
    );

    -- Immutable movement ledger: every in/out/transfer.
    CREATE TABLE IF NOT EXISTS inventory_transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id INTEGER NOT NULL REFERENCES inventory(id),
      from_location_id INTEGER REFERENCES locations(id),
      to_location_id INTEGER REFERENCES locations(id),
      quantity REAL NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('in','out','transfer_sent')),
      user_id INTEGER REFERENCES users(id),
      notes TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    -- Received batches with expiry, drawn down FIFO. Parallel ledger to
    -- inventory.quantity for traceability and spoilage control.
    CREATE TABLE IF NOT EXISTS inventory_lots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id INTEGER NOT NULL REFERENCES inventory(id),
      location_id INTEGER REFERENCES locations(id),
      lot_code TEXT,
      received_qty REAL NOT NULL,
      quantity REAL NOT NULL,
      unit_cost REAL NOT NULL DEFAULT 0,
      expiry_date TEXT,
      pack_date TEXT,
      prod_date TEXT,
      serial TEXT,
      net_weight_lb REAL,
      net_weight_kg REAL,
      received_by INTEGER REFERENCES users(id),
      received_at TEXT DEFAULT (datetime('now')),
      depleted_at TEXT
    );

    -- Vendor master records (soft-deleted to preserve order history).
    CREATE TABLE IF NOT EXISTS vendors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      contact_name TEXT,
      phone TEXT,
      email TEXT,
      lead_time_days INTEGER DEFAULT 0,
      notes TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now'))
    );

    -- Purchase / supply orders with a lifecycle. Receiving one adds stock.
    CREATE TABLE IF NOT EXISTS supply_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id INTEGER REFERENCES inventory(id),
      item_name TEXT,
      location_id INTEGER NOT NULL REFERENCES locations(id),
      quantity REAL NOT NULL,
      vendor TEXT,
      vendor_id INTEGER REFERENCES vendors(id),
      shipping_address TEXT,
      tracking_number TEXT,
      expected_date TEXT,
      status TEXT DEFAULT 'pending' CHECK(status IN ('pending','approved','shipped','received','cancelled')),
      ordered_by INTEGER REFERENCES users(id),
      notes TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    -- Inter-location transfer requests with an approval workflow.
    CREATE TABLE IF NOT EXISTS transfer_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_name TEXT NOT NULL,
      quantity REAL NOT NULL,                                       -- how much the sender shipped (in transit)
      received_qty REAL NOT NULL DEFAULT 0,                         -- how much the destination has scanned in
      unit TEXT DEFAULT 'units',
      is_catch_weight INTEGER NOT NULL DEFAULT 0,
      from_location_id INTEGER NOT NULL REFERENCES locations(id),
      to_location_id INTEGER NOT NULL REFERENCES locations(id),
      requested_by INTEGER NOT NULL REFERENCES users(id),
      approved_by INTEGER REFERENCES users(id),
      received_by INTEGER REFERENCES users(id),
      status TEXT DEFAULT 'pending' CHECK(status IN ('pending','approved','in_transit','received','cancelled')),
      tracking_number TEXT,
      notes TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    -- Waste / spoilage write-offs with a reason.
    CREATE TABLE IF NOT EXISTS waste_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id INTEGER NOT NULL REFERENCES inventory(id),
      location_id INTEGER REFERENCES locations(id),
      quantity REAL NOT NULL,
      reason TEXT,
      user_id INTEGER REFERENCES users(id),
      created_at TEXT DEFAULT (datetime('now'))
    );

    -- Physical cycle counts with the system-vs-counted variance recorded.
    CREATE TABLE IF NOT EXISTS cycle_counts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id INTEGER NOT NULL REFERENCES inventory(id),
      location_id INTEGER REFERENCES locations(id),
      system_qty REAL NOT NULL,
      counted_qty REAL NOT NULL,
      variance REAL NOT NULL,
      user_id INTEGER REFERENCES users(id),
      created_at TEXT DEFAULT (datetime('now'))
    );

    -- Simple audit trail of write actions.
    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER REFERENCES users(id),
      action TEXT NOT NULL,
      entity TEXT,
      entity_id INTEGER,
      detail TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    -- Access / activity trail — every login, write, and denied attempt, with who,
    -- what, the response status, and the client IP. (Complements audit_log's
    -- richer business events.)
    CREATE TABLE IF NOT EXISTS activity_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER REFERENCES users(id),
      user_name TEXT,
      user_role TEXT,
      method TEXT,
      path TEXT,
      status INTEGER,
      ip TEXT,
      detail TEXT,
      location_id INTEGER,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_activity_created ON activity_log(created_at);

    -- ── Menu & Recipes ────────────────────────────────────────────────────
    CREATE TABLE IF NOT EXISTS menu_categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id INTEGER REFERENCES locations(id),
      name TEXT NOT NULL,
      sort_order INTEGER DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS menu_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id INTEGER REFERENCES locations(id),
      category_id INTEGER REFERENCES menu_categories(id),
      name TEXT NOT NULL,
      description TEXT,
      price REAL NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now'))
    );
    -- A recipe line ties a menu item to an inventory ingredient (by name) and a
    -- per-serving quantity. Costing multiplies quantity by the ingredient's
    -- average inventory unit cost across locations.
    CREATE TABLE IF NOT EXISTS recipe_ingredients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      menu_item_id INTEGER NOT NULL REFERENCES menu_items(id),
      item_name TEXT NOT NULL,
      quantity REAL NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_inv_loc ON inventory(location_id);
    CREATE INDEX IF NOT EXISTS idx_txn_item ON inventory_transactions(item_id);
    CREATE INDEX IF NOT EXISTS idx_lot_item ON inventory_lots(item_id);
    CREATE INDEX IF NOT EXISTS idx_so_loc ON supply_orders(location_id);
    CREATE INDEX IF NOT EXISTS idx_recipe_item ON recipe_ingredients(menu_item_id);

    -- ── Sales & Timesheets (for reporting) ────────────────────────────────
    CREATE TABLE IF NOT EXISTS daily_sales (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id INTEGER NOT NULL REFERENCES locations(id),
      sale_date TEXT NOT NULL,
      total_revenue REAL NOT NULL DEFAULT 0,
      cash_revenue REAL NOT NULL DEFAULT 0,
      card_revenue REAL NOT NULL DEFAULT 0,
      online_revenue REAL NOT NULL DEFAULT 0,
      cover_count INTEGER NOT NULL DEFAULT 0,
      food_sales REAL NOT NULL DEFAULT 0,
      beverage_sales REAL NOT NULL DEFAULT 0,
      UNIQUE(location_id, sale_date)
    );
    CREATE TABLE IF NOT EXISTS timesheets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      location_id INTEGER REFERENCES locations(id),
      clock_in TEXT NOT NULL,
      clock_out TEXT,
      hours REAL NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_sales_loc_date ON daily_sales(location_id, sale_date);
    CREATE INDEX IF NOT EXISTS idx_ts_user ON timesheets(user_id);

    -- ── Team messaging ────────────────────────────────────────────────────
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sender_id INTEGER NOT NULL REFERENCES users(id),
      audience TEXT NOT NULL DEFAULT 'direct' CHECK(audience IN ('direct','all','location')),
      location_id INTEGER REFERENCES locations(id),
      subject TEXT,
      body TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );
    -- One row per recipient (a broadcast fans out to many), tracking read state.
    CREATE TABLE IF NOT EXISTS message_recipients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      message_id INTEGER NOT NULL REFERENCES messages(id),
      user_id INTEGER NOT NULL REFERENCES users(id),
      is_read INTEGER NOT NULL DEFAULT 0,
      read_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_msg_recip ON message_recipients(user_id, is_read);
    CREATE INDEX IF NOT EXISTS idx_msg_sender ON messages(sender_id);

    -- Picture / video attachments on a message. Stored as bytes in the DB (like
    -- day-task proof photos) so they persist on the mounted volume; images and
    -- videos have their own size caps enforced in the route.
    CREATE TABLE IF NOT EXISTS message_attachments (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      kind       TEXT NOT NULL CHECK(kind IN ('image','video','file')),
      mime       TEXT NOT NULL,
      bytes      BLOB NOT NULL,
      byte_size  INTEGER NOT NULL DEFAULT 0,
      filename   TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_msg_attach ON message_attachments(message_id);

    -- Persistent staff chat groups (like channels). A group has a stable membership;
    -- only members see and post; leadership can audit any group; owner/admin can
    -- deactivate a group (is_active=0) — messages are retained for audit.
    CREATE TABLE IF NOT EXISTS chat_groups (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      name       TEXT NOT NULL,
      created_by INTEGER REFERENCES users(id),
      is_active  INTEGER NOT NULL DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS chat_group_members (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      group_id   INTEGER NOT NULL REFERENCES chat_groups(id) ON DELETE CASCADE,
      user_id    INTEGER NOT NULL REFERENCES users(id),
      created_at TEXT DEFAULT (datetime('now')),
      UNIQUE(group_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_chat_member ON chat_group_members(user_id);
    CREATE INDEX IF NOT EXISTS idx_chat_member_group ON chat_group_members(group_id);
    CREATE TABLE IF NOT EXISTS chat_messages (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      group_id   INTEGER NOT NULL REFERENCES chat_groups(id) ON DELETE CASCADE,
      sender_id  INTEGER NOT NULL REFERENCES users(id),
      body       TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_chat_msg_group ON chat_messages(group_id, id);
    -- Picture / video attachments on a chat message (same as message_attachments).
    CREATE TABLE IF NOT EXISTS chat_message_attachments (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_message_id INTEGER NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
      kind            TEXT NOT NULL CHECK(kind IN ('image','video','file')),
      mime            TEXT NOT NULL,
      bytes           BLOB NOT NULL,
      byte_size       INTEGER NOT NULL DEFAULT 0,
      filename        TEXT,
      created_at      TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_chat_attach ON chat_message_attachments(chat_message_id);
    -- Per-member read cursor, so the group list can show unread counts.
    CREATE TABLE IF NOT EXISTS chat_reads (
      group_id     INTEGER NOT NULL REFERENCES chat_groups(id) ON DELETE CASCADE,
      user_id      INTEGER NOT NULL REFERENCES users(id),
      last_read_id INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (group_id, user_id)
    );
    -- In-app call log (voice/video). One row per call attempt, for history + missed-call
    -- badges. A DM call has to_id; a group huddle has group_id. status: ringing → answered
    -- → ended, or declined / missed (caller gave up before the callee answered).
    CREATE TABLE IF NOT EXISTS call_logs (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      room        TEXT NOT NULL,
      kind        TEXT NOT NULL,                         -- 'dm' | 'group'
      from_id     INTEGER NOT NULL REFERENCES users(id), -- caller
      to_id       INTEGER REFERENCES users(id),          -- DM callee
      group_id    INTEGER REFERENCES chat_groups(id),    -- huddle channel
      video       INTEGER NOT NULL DEFAULT 0,
      status      TEXT NOT NULL DEFAULT 'ringing',       -- ringing|answered|declined|missed|ended
      seen        INTEGER NOT NULL DEFAULT 0,            -- callee has cleared the missed badge
      started_at  TEXT DEFAULT (datetime('now')),
      answered_at TEXT,
      ended_at    TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_call_logs_room ON call_logs(room, id);
    CREATE INDEX IF NOT EXISTS idx_call_logs_to ON call_logs(to_id, id);
    CREATE INDEX IF NOT EXISTS idx_call_logs_from ON call_logs(from_id, id);
  `);

  // Staff profiles: full HR record per person (1:1 with users). Sensitive
  // identifiers (SSN, bank/account numbers) are intentionally NOT stored here —
  // keep those in a dedicated payroll provider.
  db.exec(`
    CREATE TABLE IF NOT EXISTS staff_profiles (
      user_id           INTEGER PRIMARY KEY REFERENCES users(id),
      preferred_name    TEXT,
      legal_first_name  TEXT,
      legal_last_name   TEXT,
      dob               TEXT,
      gender            TEXT,
      personal_id       TEXT,   -- 9-char stored form of a 9-digit personal ID (transformed)
      personal_email    TEXT,
      phone             TEXT,
      alt_phone         TEXT,
      address_line1     TEXT,
      address_line2     TEXT,
      city              TEXT,
      state             TEXT,
      postal_code       TEXT,
      country           TEXT DEFAULT 'USA',
      emergency_name    TEXT,
      emergency_relation TEXT,
      emergency_phone   TEXT,
      employee_code     TEXT,
      job_title         TEXT,
      department        TEXT,
      employment_type   TEXT,
      status            TEXT DEFAULT 'active',
      hire_date         TEXT,
      termination_date  TEXT,
      supervisor_id     INTEGER REFERENCES users(id),
      pay_type          TEXT,
      payroll_ref       TEXT,
      preferred_contact TEXT,
      skills            TEXT,
      notes             TEXT,
      updated_at        TEXT DEFAULT (datetime('now'))
    );
    -- Additional locations a person can work at (home location is users.location_id).
    CREATE TABLE IF NOT EXISTS staff_locations (
      user_id     INTEGER NOT NULL REFERENCES users(id),
      location_id INTEGER NOT NULL REFERENCES locations(id),
      PRIMARY KEY (user_id, location_id)
    );

    -- Job/task catalog — the menu of jobs a manager can assign to staff on a shift.
    CREATE TABLE IF NOT EXISTS jobs (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      code        TEXT UNIQUE,                 -- Job ID, e.g. "FOH-02"
      name        TEXT NOT NULL,
      description TEXT,                         -- description / instructions
      department  TEXT,                         -- Front House / Kitchen / Bar / Management (empty = Department Not Set)
      complexity  TEXT DEFAULT 'medium',        -- low / medium / high
      est_minutes INTEGER,                      -- typical duration
      notes       TEXT,
      kind        TEXT NOT NULL DEFAULT 'standard', -- 'standard' (role duty) or 'specific' (day task)
      is_active   INTEGER NOT NULL DEFAULT 1,
      created_at  TEXT DEFAULT (datetime('now'))
    );

    -- Day-of assignment of a specific task to a working staff member.
    CREATE TABLE IF NOT EXISTS task_assignments (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id INTEGER NOT NULL REFERENCES locations(id),
      task_date   TEXT NOT NULL,               -- ISO date
      job_id      INTEGER NOT NULL REFERENCES jobs(id),
      user_id     INTEGER REFERENCES users(id),  -- NULL = unassigned
      task_time   TEXT,                          -- HH:MM, within the assignee's working hours
      done        INTEGER NOT NULL DEFAULT 0,
      created_by  INTEGER REFERENCES users(id),
      created_at  TEXT DEFAULT (datetime('now')),  -- when first assigned (advance vs same-day)
      updated_at  TEXT DEFAULT (datetime('now')),
      UNIQUE (location_id, task_date, job_id)
    );

    -- Proof photos for a day task (optional). Stored as bytes in the DB so they
    -- persist on the mounted volume with no extra file storage. Many per task —
    -- staff can attach several images; managers view them all in the Day Tasks tab.
    CREATE TABLE IF NOT EXISTS task_photos (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id     INTEGER NOT NULL REFERENCES task_assignments(id) ON DELETE CASCADE,
      mime        TEXT NOT NULL,
      bytes       BLOB NOT NULL,
      byte_size   INTEGER NOT NULL DEFAULT 0,
      uploaded_by INTEGER REFERENCES users(id),
      uploaded_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_task_photos_task ON task_photos(task_id);

    -- Comments / feedback on a day task (optional). Many per task — staff leave a
    -- note alongside their proof photos; managers can reply with feedback. Shown in
    -- My Tasks and in the Day Tasks board next to the photos.
    CREATE TABLE IF NOT EXISTS task_comments (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id    INTEGER NOT NULL REFERENCES task_assignments(id) ON DELETE CASCADE,
      body       TEXT NOT NULL,
      author_id  INTEGER REFERENCES users(id),
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_task_comments_task ON task_comments(task_id);

    -- Which specific tasks apply to which location. A row = the task is on that
    -- location's day-task list. Most restaurants share a set; each can add/remove,
    -- and the Central Kitchen has its own.
    CREATE TABLE IF NOT EXISTS location_tasks (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id INTEGER NOT NULL REFERENCES locations(id),
      job_id      INTEGER NOT NULL REFERENCES jobs(id),
      created_by  INTEGER REFERENCES users(id),
      created_at  TEXT DEFAULT (datetime('now')),
      UNIQUE (location_id, job_id)
    );

    -- Time clock: staff check-in / check-out punches from the Front-Desk kiosk.
    -- One row per work day per staff member; clock_out is null until they leave.
    CREATE TABLE IF NOT EXISTS time_entries (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id           INTEGER NOT NULL REFERENCES users(id),
      location_id       INTEGER NOT NULL REFERENCES locations(id),
      work_date         TEXT NOT NULL,               -- ISO date (local)
      clock_in          TEXT NOT NULL,               -- ISO datetime
      clock_out         TEXT,                        -- ISO datetime, null while on the clock
      scheduled_minutes INTEGER NOT NULL DEFAULT 0,  -- snapshot of the day's scheduled span at check-in
      worked_minutes    INTEGER,                     -- filled at check-out
      short_confirmed   INTEGER NOT NULL DEFAULT 0,  -- staff confirmed leaving early
      opened_by         INTEGER REFERENCES users(id),-- manager/opener who opened the station
      -- End-of-day sign-off: the staffer reviews their worked hours and either confirms them correct
      -- or disputes them (which messages their manager to fix it). Reminder stamp drives the nudge.
      hours_confirmed   INTEGER NOT NULL DEFAULT 0,
      hours_confirmed_at TEXT,
      hours_disputed    INTEGER NOT NULL DEFAULT 0,
      hours_disputed_at TEXT,
      hours_reminded_at TEXT,
      created_at        TEXT DEFAULT (datetime('now'))
    );

    -- Overtime approvals: a manager (or authorized person) must approve a staff
    -- member's overtime for a day, with a note, before it counts on payroll.
    -- Owner / General Manager can later adjust the approved minutes.
    CREATE TABLE IF NOT EXISTS ot_approvals (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id   INTEGER NOT NULL REFERENCES locations(id),
      user_id       INTEGER NOT NULL REFERENCES users(id),
      work_date     TEXT NOT NULL,               -- ISO date the OT was worked
      approved      INTEGER NOT NULL DEFAULT 0,
      ot_minutes    INTEGER NOT NULL DEFAULT 0,  -- approved overtime (1.5×) minutes
      dt_minutes    INTEGER NOT NULL DEFAULT 0,  -- approved double-time (2×) minutes
      note          TEXT,
      approved_by   INTEGER REFERENCES users(id),
      approved_at   TEXT,
      updated_at    TEXT DEFAULT (datetime('now')),
      UNIQUE (location_id, user_id, work_date)
    );

    -- Alerts raised to a location's manager (e.g. a staff member left early).
    CREATE TABLE IF NOT EXISTS staff_alerts (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id   INTEGER NOT NULL REFERENCES locations(id),
      user_id       INTEGER REFERENCES users(id),
      kind          TEXT NOT NULL,                   -- 'short_shift'
      message       TEXT NOT NULL,
      time_entry_id INTEGER REFERENCES time_entries(id),
      resolved      INTEGER NOT NULL DEFAULT 0,
      created_at    TEXT DEFAULT (datetime('now'))
    );

    -- Manager rounding of a day's worked minutes (e.g. 7.5h → 8h, or +30m → 1h OT).
    -- The adjusted total replaces clocked minutes when computing regular/OT/pay.
    CREATE TABLE IF NOT EXISTS time_adjustments (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id      INTEGER NOT NULL REFERENCES locations(id),
      user_id          INTEGER NOT NULL REFERENCES users(id),
      work_date        TEXT NOT NULL,
      adjusted_minutes INTEGER NOT NULL,
      note             TEXT,
      adjusted_by      INTEGER REFERENCES users(id),
      adjusted_at      TEXT DEFAULT (datetime('now')),
      UNIQUE (location_id, user_id, work_date)
    );

    -- A manager's sign-off on a person's total hours for a period (day/week/month).
    CREATE TABLE IF NOT EXISTS timesheet_approvals (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id   INTEGER NOT NULL REFERENCES locations(id),
      user_id       INTEGER NOT NULL REFERENCES users(id),
      period_kind   TEXT NOT NULL,                   -- 'daily' | 'weekly' | 'monthly'
      period_start  TEXT NOT NULL,
      period_end    TEXT NOT NULL,
      total_minutes INTEGER NOT NULL DEFAULT 0,      -- approved total (with adjustments)
      note          TEXT,
      approved_by   INTEGER REFERENCES users(id),
      approved_at   TEXT DEFAULT (datetime('now')),
      UNIQUE (location_id, user_id, period_kind, period_start)
    );

    -- Floor plan: areas + numbered tables per location, with a live seating status.
    -- The Management "Floor Plan" tab is the editor + status; the Waitlist Front Desk
    -- reads/seats through this (via a service key) so both apps share one source.
    CREATE TABLE IF NOT EXISTS floor_areas (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id INTEGER NOT NULL REFERENCES locations(id),
      name        TEXT NOT NULL,
      sort_order  INTEGER NOT NULL DEFAULT 0,
      created_at  TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS restaurant_tables (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id   INTEGER NOT NULL REFERENCES locations(id),
      area_id       INTEGER REFERENCES floor_areas(id),
      label         TEXT NOT NULL,
      seats         INTEGER NOT NULL DEFAULT 2,
      is_active     INTEGER NOT NULL DEFAULT 1,
      sort_order    INTEGER NOT NULL DEFAULT 0,
      pos_x         INTEGER NOT NULL DEFAULT 50,
      pos_y         INTEGER NOT NULL DEFAULT 50,
      shape         TEXT NOT NULL DEFAULT 'round',
      status        TEXT NOT NULL DEFAULT 'available', -- available|waiting_to_order|served|waiting_to_pay|cleaning
      guest_name    TEXT,
      party_size    INTEGER,
      seated_at     TEXT,
      est_free_at   TEXT,
      created_at    TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_tables_loc ON restaurant_tables(location_id);

    -- Guest-visit lifecycle: the spine that tracks a party from the waitlist through
    -- seating, service, timed checks, paying and done. Single source of truth — the
    -- Staff app (Front Desk + Servers) reads/writes this via a service key, and the
    -- floor plan reflects each visit's stage. A walk-in starts at 'seated' (no wait).
    CREATE TABLE IF NOT EXISTS service_visits (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id        INTEGER NOT NULL REFERENCES locations(id),
      source             TEXT NOT NULL DEFAULT 'walkin',   -- waitlist|walkin
      guest_name         TEXT,
      party_size         INTEGER NOT NULL DEFAULT 1,
      phone              TEXT,
      notes              TEXT,
      stage              TEXT NOT NULL DEFAULT 'waiting',  -- waiting|seated|in_service|paying|done|canceled
      table_id           INTEGER REFERENCES restaurant_tables(id),
      server_id          INTEGER REFERENCES users(id),
      server_name        TEXT,                             -- denormalized for display + history
      check_interval_min INTEGER,                          -- 5|10|20 (null = no timed checks)
      next_check_at      TEXT,
      last_checked_at    TEXT,
      check_count        INTEGER NOT NULL DEFAULT 0,
      waitlist_ref       TEXT,                             -- links to the Staff app's waitlist party
      quoted_minutes     INTEGER,
      help_flag          INTEGER NOT NULL DEFAULT 0,       -- server raised a hand (needs a manager)
      help_at            TEXT,
      bus_flag           INTEGER NOT NULL DEFAULT 0,       -- table flagged for a busser to clear
      bus_at             TEXT,
      tip_amount         REAL,                             -- optional tip recorded at close (server's own tally)
      created_at         TEXT DEFAULT (datetime('now')),
      seated_at          TEXT,
      service_started_at TEXT,
      paying_at          TEXT,
      done_at            TEXT,
      canceled_at        TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_visits_loc_stage ON service_visits(location_id, stage);
    CREATE INDEX IF NOT EXISTS idx_visits_server ON service_visits(server_id);
    CREATE INDEX IF NOT EXISTS idx_visits_table ON service_visits(table_id);

    -- Every stage transition + check, for movement history and performance reporting.
    CREATE TABLE IF NOT EXISTS visit_events (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      visit_id     INTEGER NOT NULL REFERENCES service_visits(id) ON DELETE CASCADE,
      location_id  INTEGER NOT NULL REFERENCES locations(id),
      event        TEXT NOT NULL,   -- created|seated|claimed|assigned|checked|paying|done|canceled|transferred|reopened
      from_stage   TEXT,
      to_stage     TEXT,
      actor_id     INTEGER REFERENCES users(id),
      actor_name   TEXT,
      actor_role   TEXT,
      detail       TEXT,            -- JSON
      created_at   TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_visit_events_visit ON visit_events(visit_id);
    CREATE INDEX IF NOT EXISTS idx_visit_events_loc ON visit_events(location_id);

    -- Weekly staff schedule — one row per staff member per working day per location.
    -- A person can have shifts at different locations on different days.
    CREATE TABLE IF NOT EXISTS shifts (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id     INTEGER NOT NULL REFERENCES users(id),
      location_id INTEGER NOT NULL REFERENCES locations(id),
      shift_date  TEXT NOT NULL,                -- ISO date (YYYY-MM-DD)
      start_time  TEXT,                         -- "09:00"
      end_time    TEXT,                         -- "17:00"
      notes       TEXT,
      color       TEXT,                         -- optional per-shift color key (e.g. 'purple'); null = color by job
      created_by  INTEGER REFERENCES users(id),
      created_at  TEXT DEFAULT (datetime('now')),
      updated_at  TEXT                          -- set when a shift is edited (read/unread eye)
    );

    -- Which staff have opened their OWN schedule for a given work week — drives the
    -- read/unread eye on the manager's schedule grid. One row per (user, week),
    -- upserted with a fresh seen_at each time the person views their schedule.
    CREATE TABLE IF NOT EXISTS schedule_views (
      user_id    INTEGER NOT NULL REFERENCES users(id),
      week_start TEXT NOT NULL,               -- Saturday ISO of the viewed week
      seen_at    TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (user_id, week_start)
    );

    -- Audit trail of a staff member's login-phone changes, so a previous number
    -- still links to the person (phone is the login; user_id stays the stable key).
    CREATE TABLE IF NOT EXISTS user_phone_history (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id    INTEGER NOT NULL REFERENCES users(id),
      old_phone  TEXT,
      new_phone  TEXT,
      changed_by INTEGER REFERENCES users(id),
      changed_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_uph_user ON user_phone_history(user_id);
    CREATE INDEX IF NOT EXISTS idx_uph_old ON user_phone_history(old_phone);

    -- Jobs/tasks assigned to a shift (a shift can carry several jobs).
    CREATE TABLE IF NOT EXISTS shift_jobs (
      shift_id INTEGER NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
      job_id   INTEGER NOT NULL REFERENCES jobs(id),
      PRIMARY KEY (shift_id, job_id)
    );

    -- Breaks within a shift (e.g. a 15-min break 10:45–11:00). Non-working time,
    -- netted out of the shift's worked hours.
    CREATE TABLE IF NOT EXISTS shift_breaks (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      shift_id   INTEGER NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
      start_time TEXT,
      end_time   TEXT,
      label      TEXT
    );

    -- Safety net for destructive schedule ops: a shift (with its jobs + breaks)
    -- can be snapshotted here as JSON before deletion so it's recoverable from
    -- inside the app instead of only from a volume snapshot. (Copy Week / Copy Day
    -- are now additive and never delete, so they don't write here — kept for any
    -- future destructive op and for the recovery path.)
    CREATE TABLE IF NOT EXISTS schedule_backups (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id INTEGER,
      week_start  TEXT,
      reason      TEXT,
      created_by  INTEGER,
      created_at  TEXT DEFAULT (datetime('now')),
      payload     TEXT
    );

    -- Time-off requests staff submit from My Schedule. A manager / owner / HR
    -- (anyone with the 'manage' cap) approves or rejects; approval writes leave
    -- shifts across the date range so the days show as vacation / sick hours.
    CREATE TABLE IF NOT EXISTS leave_requests (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id       INTEGER NOT NULL REFERENCES users(id),
      location_id   INTEGER REFERENCES locations(id),   -- the requester's home store at submit time
      kind          TEXT NOT NULL CHECK(kind IN ('vacation','sick','leave')),  -- vacation=PTO (legacy), sick=paid sick leave, leave=unpaid time off
      start_date    TEXT NOT NULL,                        -- ISO date
      end_date      TEXT NOT NULL,                        -- ISO date (>= start_date)
      all_day       INTEGER NOT NULL DEFAULT 1,           -- 1 = full days; 0 = a single day of "hours"
      hours         REAL,                                 -- hours when not all_day (single-day request)
      reason        TEXT,
      status        TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
      decided_by    INTEGER REFERENCES users(id),
      decided_at    TEXT,
      decision_note TEXT,
      created_at    TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_leave_req_status ON leave_requests(status, location_id);
    CREATE INDEX IF NOT EXISTS idx_leave_req_user ON leave_requests(user_id, created_at);

    -- Staff availability offers: "I'm free to work extra on a day I'm not normally
    -- scheduled." Purely informational (no approve/reject, writes no shift) — it tells
    -- managers/leads/HR a person is available so they can CHOOSE to schedule them. Each
    -- row is one date + a from–to window. location_id = the submitter's home store at
    -- submit time (for notification routing); the offer surfaces on every store they
    -- work at. status flips to 'withdrawn' when the staffer takes it back.
    CREATE TABLE IF NOT EXISTS availability_offers (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      location_id INTEGER REFERENCES locations(id),   -- submitter's home store at submit time
      avail_date  TEXT NOT NULL,                       -- ISO date (YYYY-MM-DD)
      start_time  TEXT NOT NULL,                       -- HH:MM (24h)
      end_time    TEXT NOT NULL,                       -- HH:MM (24h), after start_time
      note        TEXT,
      status      TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','withdrawn')),
      created_at  TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_avail_user ON availability_offers(user_id, avail_date);
    CREATE INDEX IF NOT EXISTS idx_avail_date ON availability_offers(avail_date, status);

    -- Central-Kitchen distribution: a store's raw-food order to the Central Kitchen,
    -- tracked as one unit with its CK-first / vendor-fallback split. The CK portion
    -- (ck_qty) moves through this row's own ship→receive lifecycle; the shortfall
    -- (vendor_qty) is an ordinary vendor supply_order linked via vendor_order_id.
    CREATE TABLE IF NOT EXISTS distribution_orders (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      to_location_id  INTEGER NOT NULL REFERENCES locations(id),  -- the ordering store
      source_location_id INTEGER REFERENCES locations(id),        -- the hub that fills it (CK or Warehouse)
      item_id         INTEGER REFERENCES inventory(id),           -- the store's inventory row (nullable)
      item_name       TEXT NOT NULL,
      unit            TEXT DEFAULT 'units',
      requested_qty   REAL NOT NULL,
      ck_qty          REAL NOT NULL DEFAULT 0,                     -- the hub portion (CK/Warehouse); rest is vendor
      vendor_qty      REAL NOT NULL DEFAULT 0,                     -- shortfall routed to a vendor
      shipped_qty     REAL NOT NULL DEFAULT 0,                     -- how much of the hub portion has shipped
      received_qty    REAL NOT NULL DEFAULT 0,                     -- how much the store has actually scanned in
      received_by     INTEGER REFERENCES users(id),               -- who received it at the store
      order_no        TEXT,                                        -- human order #, e.g. SJ-251008-01 (groups a multi-item order's lines)
      priority        TEXT NOT NULL DEFAULT 'standard',            -- urgent / high / standard / low
      status          TEXT NOT NULL DEFAULT 'requested'
                        CHECK(status IN ('requested','approved','shipped','received','cancelled')),
      vendor_order_id INTEGER REFERENCES supply_orders(id),       -- auto-created PO for the shortfall
      requested_by    INTEGER REFERENCES users(id),
      approved_by     INTEGER REFERENCES users(id),
      approval        TEXT NOT NULL DEFAULT 'pending',             -- review decision: pending/approved/held/rejected
      approval_note   TEXT,                                        -- reason/comment on a hold or reject
      cancel_requested INTEGER NOT NULL DEFAULT 0,                  -- store asked the hub to cancel a SHIPPED line
      cancel_reason   TEXT,                                         -- why (optional, from the requester)
      cancel_requested_by INTEGER REFERENCES users(id),
      notes           TEXT,
      created_at      TEXT DEFAULT (datetime('now')),
      updated_at      TEXT DEFAULT (datetime('now'))
    );
    -- One header per multi-item order (keyed by order_no) carrying the order-level fulfilment
    -- STAGE and who handled each step, over the per-item lines above. The CK/Warehouse board shows
    -- one row per order from here; the per-item approval decision lives on the lines.
    CREATE TABLE IF NOT EXISTS distribution_order_headers (
      order_no        TEXT PRIMARY KEY,
      to_location_id  INTEGER NOT NULL REFERENCES locations(id),   -- the ordering store
      source_location_id INTEGER REFERENCES locations(id),         -- the hub that fills it
      priority        TEXT NOT NULL DEFAULT 'standard',
      requested_by    INTEGER REFERENCES users(id),
      stage           TEXT NOT NULL DEFAULT 'new'
                        CHECK(stage IN ('new','approved','loaded','in_transit','delivered','cancelled','rejected')),
      reviewed_by     INTEGER REFERENCES users(id),
      reviewed_at     TEXT,
      driver_id       INTEGER REFERENCES users(id),
      loaded_at       TEXT,
      dispatched_at   TEXT,
      delivered_at    TEXT,
      created_at      TEXT DEFAULT (datetime('now')),
      updated_at      TEXT DEFAULT (datetime('now'))
    );

    -- Floor alerts: an urgent, on-screen ping a manager/owner pushes to working
    -- staff (e.g. "help table 5 now"). Targets one person, a whole role at the
    -- store, or everyone on the floor. Delivered live over SSE and popped up in
    -- the Staff app; recipients acknowledge ("On it") in floor_alert_acks.
    CREATE TABLE IF NOT EXISTS floor_alerts (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id    INTEGER NOT NULL REFERENCES locations(id),
      sender_id      INTEGER NOT NULL REFERENCES users(id),
      target_type    TEXT NOT NULL CHECK(target_type IN ('user','role','all')),
      target_user_id INTEGER REFERENCES users(id),   -- when target_type='user'
      target_role    TEXT,                            -- when target_type='role'
      body           TEXT NOT NULL,
      priority       TEXT NOT NULL DEFAULT 'urgent' CHECK(priority IN ('normal','urgent')),
      active         INTEGER NOT NULL DEFAULT 1,      -- sender can close it
      created_at     TEXT DEFAULT (datetime('now'))
    );
    -- One row per staff member who acknowledged an alert.
    CREATE TABLE IF NOT EXISTS floor_alert_acks (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      alert_id  INTEGER NOT NULL REFERENCES floor_alerts(id) ON DELETE CASCADE,
      user_id   INTEGER NOT NULL REFERENCES users(id),
      ack_at    TEXT DEFAULT (datetime('now')),
      UNIQUE(alert_id, user_id)
    );
  `);

  // Web Push subscriptions — one row per device/browser a user has enabled push
  // on. Endpoint is unique (the browser's push endpoint); keys encrypt the payload.
  // Dead endpoints are pruned on a 404/410 from the push service.
  db.exec(`
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      endpoint   TEXT NOT NULL UNIQUE,
      p256dh     TEXT NOT NULL,
      auth       TEXT NOT NULL,
      ua         TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_push_sub_user ON push_subscriptions(user_id);
  `);

  // Native push tokens (FCM) — the Capacitor native app can't receive Web Push, so it
  // registers an FCM token instead. Both Android and iOS deliver through FCM (the APNs
  // key is uploaded to Firebase), so one token column + one sender covers both. Keyed
  // by the unique token; re-registering the same device moves it to the current user.
  db.exec(`
    CREATE TABLE IF NOT EXISTS native_push_tokens (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token      TEXT NOT NULL UNIQUE,
      platform   TEXT,
      ua         TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_native_push_user ON native_push_tokens(user_id);
  `);

  // Break-reminder archive: one row per "your break is in 10 minutes" alert sent
  // to a staff member, kept for audit (proof staff were reminded of their breaks).
  db.exec(`
    CREATE TABLE IF NOT EXISTS break_reminders (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id         INTEGER NOT NULL REFERENCES users(id),
      location_id     INTEGER NOT NULL REFERENCES locations(id),
      shift_break_id  INTEGER,
      work_date       TEXT NOT NULL,
      break_time      TEXT NOT NULL,
      alert_id        INTEGER,
      sent_at         TEXT DEFAULT (datetime('now')),
      acknowledged_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_break_reminders ON break_reminders(location_id, work_date);

    -- Break punches WITHIN a shift. A staffer clocks out "for a break" (break_out_at) and clocks back
    -- in to end it (break_in_at + minutes). Separate from the shift's clock_out so worked_minutes stays
    -- the full span; break minutes are tracked here (daily total + per-break over-limit). Many per day.
    CREATE TABLE IF NOT EXISTS time_entry_breaks (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      time_entry_id  INTEGER NOT NULL REFERENCES time_entries(id),
      user_id        INTEGER NOT NULL REFERENCES users(id),
      location_id    INTEGER NOT NULL REFERENCES locations(id),
      break_out_at   TEXT NOT NULL,                 -- ISO datetime the break started
      break_in_at    TEXT,                          -- ISO datetime they returned (null = still on break)
      minutes        INTEGER,                        -- break length, filled on return / force-close
      over_limit_min INTEGER NOT NULL DEFAULT 0,     -- minutes beyond the per-break limit (default 10)
      reminded_10    INTEGER NOT NULL DEFAULT 0,     -- the "break's up, clock in" reminder has gone out
      last_nudge_at  TEXT,                           -- last 5-min nudge sent while still on break
      escalated      INTEGER NOT NULL DEFAULT 0,     -- shift-lead escalation sent (well over the limit)
      created_at     TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_te_breaks ON time_entry_breaks(time_entry_id);
    CREATE INDEX IF NOT EXISTS idx_te_breaks_open ON time_entry_breaks(break_in_at);

    -- Soft-deleted time-clock entries ("Trash"). When a manager deletes an entry from
    -- the Time Clock board it is MOVED here (full row + its breaks snapshotted as JSON)
    -- and removed from time_entries — so it drops out of every board / timesheet / payroll
    -- / report / sweep query automatically (fail-safe: there is no column to forget to
    -- filter). Restore reinserts the entry (its original id preserved so punch photos
    -- reconnect) and its breaks. A retention sweep purges rows after TRASH_RETENTION_DAYS.
    CREATE TABLE IF NOT EXISTS time_entry_trash (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_id    INTEGER NOT NULL,                 -- original time_entries.id
      user_id     INTEGER,
      location_id INTEGER,
      work_date   TEXT,
      clock_in    TEXT,
      clock_out   TEXT,
      entry_json  TEXT NOT NULL,                    -- full time_entries row snapshot
      breaks_json TEXT NOT NULL DEFAULT '[]',       -- the entry's time_entry_breaks rows
      deleted_by  INTEGER,
      deleted_at  TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_te_trash ON time_entry_trash(location_id, work_date, id);

    -- Ops/manager alert log. Every operational alert (timeclock exceptions, waitlist auto-clears,
    -- distribution order/cancellation notices) is written here so leadership can review them in one
    -- searchable place (Reports → Alerts Log) instead of each one flooding Nha Le's inbox. alert_date
    -- is the local date (store timezone) for easy date-range filtering; staff_id / staff_name is the
    -- staff member the alert is about (null for guest/waitlist alerts).
    CREATE TABLE IF NOT EXISTS ops_alerts (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at  TEXT DEFAULT (datetime('now')),
      alert_date  TEXT,
      category    TEXT,
      type        TEXT,
      location_id INTEGER,
      staff_id    INTEGER,
      staff_name  TEXT,
      subject     TEXT,
      body        TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_ops_alerts_date ON ops_alerts(alert_date);
    CREATE INDEX IF NOT EXISTS idx_ops_alerts_staff ON ops_alerts(staff_id);
    CREATE INDEX IF NOT EXISTS idx_ops_alerts_loc ON ops_alerts(location_id);
    CREATE INDEX IF NOT EXISTS idx_ops_alerts_cat ON ops_alerts(category);

    -- One row per waitlist guest we've already alerted Nha Le about (waiting > 30 min), so the
    -- monitor texts/messages once per guest, not every sweep. wl_entry_id = the waitlist app's row id.
    CREATE TABLE IF NOT EXISTS waitlist_over30_alerts (
      wl_entry_id INTEGER PRIMARY KEY,
      location_id INTEGER,
      alerted_at  TEXT DEFAULT (datetime('now'))
    );

    -- Once-per-day end-of-day reminders (e.g. the 9 PM "verify today's day tasks" nudge to a
    -- location's manager + shift lead). The UNIQUE key guards one send per location per day.
    CREATE TABLE IF NOT EXISTS daily_reminders (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id  INTEGER NOT NULL REFERENCES locations(id),
      kind         TEXT NOT NULL,
      remind_date  TEXT NOT NULL,
      sent_at      TEXT DEFAULT (datetime('now')),
      UNIQUE (location_id, kind, remind_date)
    );
  `);

  // Outbound SMS blasts a manager/owner/admin composes to staff (one row per
  // blast + one recipient row per person), kept for audit. Actual delivery is
  // via lib/sms.js (log-only until an SMS provider is configured).
  db.exec(`
    CREATE TABLE IF NOT EXISTS sms_messages (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      sender_id       INTEGER REFERENCES users(id),
      location_id     INTEGER,
      target_type     TEXT NOT NULL,           -- 'user' | 'role' | 'all'
      target_user_id  INTEGER,
      target_role     TEXT,
      body            TEXT NOT NULL,
      recipient_count INTEGER NOT NULL DEFAULT 0,
      sent_count      INTEGER NOT NULL DEFAULT 0,
      provider        TEXT,
      created_at      TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS sms_recipients (
      id       INTEGER PRIMARY KEY AUTOINCREMENT,
      sms_id   INTEGER NOT NULL REFERENCES sms_messages(id),
      user_id  INTEGER,
      name     TEXT,
      phone    TEXT,
      status   TEXT,                            -- 'sent' | 'logged' | 'failed' | 'no_phone'
      error    TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_sms_recipients ON sms_recipients(sms_id);
  `);

  // Per-staff document holder — signed contracts, certificates, licenses, scans,
  // photos, etc. Files are stored as bytes in the DB, each with an optional note.
  db.exec(`
    CREATE TABLE IF NOT EXISTS staff_documents (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      filename    TEXT,
      mime        TEXT NOT NULL,
      byte_size   INTEGER NOT NULL DEFAULT 0,
      note        TEXT,
      bytes       BLOB NOT NULL,
      uploaded_by INTEGER REFERENCES users(id),
      created_at  TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_staff_docs ON staff_documents(user_id, id);
  `);

  // One-time policy acknowledgments a staffer e-signs (typed name + checkbox).
  // Today: the Worked-Hours Review & Acknowledgment that must be signed once
  // before the daily My Hours confirm step unlocks. A row = a signing event; the
  // rendered PDF is also filed in staff_documents (document_id links to it).
  db.exec(`
    CREATE TABLE IF NOT EXISTS staff_acknowledgments (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      policy      TEXT NOT NULL DEFAULT 'worked_hours',
      version     TEXT NOT NULL,
      full_name   TEXT NOT NULL,            -- typed legal name as signed
      lang        TEXT NOT NULL DEFAULT 'en', -- language the form was read & signed in
      signed_at   TEXT NOT NULL DEFAULT (datetime('now')),
      ip          TEXT,
      user_agent  TEXT,
      document_id INTEGER REFERENCES staff_documents(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_staff_ack ON staff_acknowledgments(user_id, policy, version);
  `);

  // ── Staff HR documents (manager-authored, e-signable) ───────────────────────
  // A manager/admin authors a document (optionally from a reusable template),
  // in up to three languages (EN/ES/VI), then assigns it to staff who must
  // review and e-sign it. The signed PDF is filed in each staffer's
  // staff_documents folder (document_pdf_id on the assignment) and the signing
  // event is recorded in staff_acknowledgments (reusing the typed-name + checkbox
  // model, policy = 'hr_doc').
  //   kind='template' → a reusable library entry (no assignments)
  //   kind='document' → an authored instance that gets assigned & signed
  //   body = JSON { en:{title,body}, es:{title,body}, vi:{title,body} }
  //   sign_mode = 'view' | 'receipt' | 'agree'
  //   enforcement = 'block' (required first) | 'clockin' (prompt at clock-in) | 'reminder'
  db.exec(`
    CREATE TABLE IF NOT EXISTS hr_documents (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      kind           TEXT NOT NULL DEFAULT 'document',
      template_key   TEXT,                               -- stable key for built-in seeded templates
      category       TEXT NOT NULL DEFAULT 'general',    -- disciplinary|policy|onboarding|performance|general
      title          TEXT NOT NULL,
      body           TEXT,                               -- JSON { en:{title,body}, es:{...}, vi:{...} }
      primary_lang   TEXT NOT NULL DEFAULT 'en',
      sign_mode      TEXT NOT NULL DEFAULT 'receipt',    -- view | receipt | agree
      enforcement    TEXT NOT NULL DEFAULT 'clockin',    -- block | clockin | reminder
      allow_response INTEGER NOT NULL DEFAULT 0,         -- let the signer add a written response
      status         TEXT NOT NULL DEFAULT 'draft',      -- draft | sent | archived
      version        INTEGER NOT NULL DEFAULT 1,
      due_date       TEXT,                               -- ISO date the signer should sign by (optional)
      location_id    INTEGER REFERENCES locations(id),
      author_id      INTEGER REFERENCES users(id),
      created_at     TEXT DEFAULT (datetime('now')),
      updated_at     TEXT,
      sent_at        TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_hr_documents ON hr_documents(kind, status, id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_hr_tmpl_key ON hr_documents(template_key) WHERE template_key IS NOT NULL;

    -- One row per (document, staff) assignment: review/sign status + the signed
    -- artifact. ack_id → staff_acknowledgments (signing event); document_pdf_id →
    -- staff_documents (the filed PDF).
    CREATE TABLE IF NOT EXISTS hr_document_assignments (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      document_id     INTEGER NOT NULL REFERENCES hr_documents(id) ON DELETE CASCADE,
      user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status          TEXT NOT NULL DEFAULT 'pending',   -- pending | viewed | signed | declined
      lang            TEXT,                              -- language the staffer read & signed in
      full_name       TEXT,                              -- typed signature name
      response_text   TEXT,                              -- optional employee written response
      decline_reason  TEXT,                              -- reason if the staffer declined
      witness_note    TEXT,                              -- manager note (e.g. "presented, employee refused to sign")
      ack_id          INTEGER REFERENCES staff_acknowledgments(id) ON DELETE SET NULL,
      document_pdf_id INTEGER REFERENCES staff_documents(id) ON DELETE SET NULL,
      assigned_by     INTEGER REFERENCES users(id),
      assigned_at     TEXT DEFAULT (datetime('now')),
      viewed_at       TEXT,
      signed_at       TEXT,
      reminders       INTEGER NOT NULL DEFAULT 0,
      last_reminded_at TEXT,
      UNIQUE(document_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_hr_assign_user ON hr_document_assignments(user_id, status, id);
    CREATE INDEX IF NOT EXISTS idx_hr_assign_doc ON hr_document_assignments(document_id, id);
  `);

  // ── Job applications (public "Apply to work here" intake) ───────────────────
  // A public, no-login page (/apply) collects a typical restaurant job application
  // and files it here for managers / HR / admins to review, screen, background-check
  // and prepare for interview. No SSN is ever collected (per the ERMS decision); the
  // background check is a consent flag + a status reviewers track as they run it
  // externally. The optional résumé is stored inline as bytes (like message
  // attachments) and streamed back to authorized reviewers.
  //   status = new|reviewing|interview|offer|hired|rejected|archived
  //   positions / availability / work_history / refs = JSON
  db.exec(`
    CREATE TABLE IF NOT EXISTS job_applications (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      status             TEXT NOT NULL DEFAULT 'new',
      location_id        INTEGER REFERENCES locations(id),   -- preferred location
      first_name         TEXT,
      last_name          TEXT,
      full_name          TEXT,
      email              TEXT,
      phone              TEXT,
      address            TEXT,
      city               TEXT,
      state              TEXT,
      zip                TEXT,
      positions          TEXT,                               -- JSON array of positions applied for
      employment_type    TEXT,                               -- full_time|part_time|either|seasonal
      desired_pay        TEXT,
      available_start    TEXT,                               -- earliest start date (ISO)
      availability       TEXT,                               -- JSON { days:[], shifts:[], hours_per_week, note }
      work_authorized    INTEGER,                            -- eligible to work in the US (1/0)
      over_18            INTEGER,                            -- 18 or older (1/0)
      has_transport      INTEGER,                            -- reliable transportation (1/0)
      years_experience   TEXT,
      work_history       TEXT,                               -- JSON array [{employer,title,from,to,phone,reason}]
      education          TEXT,
      certifications     TEXT,                               -- e.g. food handler card / ServSafe
      languages          TEXT,
      skills             TEXT,
      refs               TEXT,                               -- JSON array [{name,relationship,phone}]
      referral_source    TEXT,                               -- how they heard about us
      referred_by        TEXT,
      cover_note         TEXT,                               -- anything else / why they want to work here
      bg_check_consent   INTEGER NOT NULL DEFAULT 0,
      certify_true       INTEGER NOT NULL DEFAULT 0,
      signature_name     TEXT,
      signed_at          TEXT,
      resume_bytes       BLOB,
      resume_mime        TEXT,
      resume_filename    TEXT,
      resume_kind        TEXT,
      resume_size        INTEGER,
      rating             INTEGER,                            -- reviewer rating 1..5
      interview_at       TEXT,
      interview_location TEXT,
      interview_note     TEXT,
      bg_check_status    TEXT NOT NULL DEFAULT 'not_started',-- not_started|requested|in_progress|clear|flagged
      bg_check_note      TEXT,
      hired_user_id      INTEGER REFERENCES users(id),       -- set if converted to a staff account (future)
      status_changed_at  TEXT,
      status_changed_by  INTEGER REFERENCES users(id),
      upload_token       TEXT,                               -- one-time token authorizing the résumé upload
      ip                 TEXT,
      user_agent         TEXT,
      created_at         TEXT DEFAULT (datetime('now')),
      updated_at         TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_job_apps ON job_applications(status, location_id, id);

    -- Reviewer notes thread on an application (interview prep, screening, decisions).
    CREATE TABLE IF NOT EXISTS job_application_notes (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      application_id INTEGER NOT NULL REFERENCES job_applications(id) ON DELETE CASCADE,
      author_id      INTEGER REFERENCES users(id),
      note           TEXT NOT NULL,
      created_at     TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_job_app_notes ON job_application_notes(application_id, id);
  `);

  // ── Careers page (public /careers) ──────────────────────────────────────────
  // The public careers landing page = a shared "why work here" block (intro +
  // benefits, admin-edited) plus a list of open job postings. Managers post
  // openings for their own store; all-location leadership posts for any store or
  // company-wide (location_id NULL). Each posting links to the /apply form.
  db.exec(`
    CREATE TABLE IF NOT EXISTS job_postings (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      title           TEXT NOT NULL,
      location_id     INTEGER REFERENCES locations(id),   -- NULL = all locations / company-wide
      employment_type TEXT,                               -- full_time|part_time|either|seasonal
      pay_range       TEXT,
      description     TEXT,
      is_published    INTEGER NOT NULL DEFAULT 1,
      posted_by       INTEGER REFERENCES users(id),
      created_at      TEXT DEFAULT (datetime('now')),
      updated_at      TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_job_postings ON job_postings(is_published, location_id, id);

    -- Single shared row (id=1) of the careers-page intro + benefits. Admin-edited.
    CREATE TABLE IF NOT EXISTS careers_content (
      id         INTEGER PRIMARY KEY CHECK (id = 1),
      headline   TEXT,
      intro      TEXT,
      benefits   TEXT,                                    -- JSON array of { title, text }
      updated_at TEXT,
      updated_by INTEGER REFERENCES users(id)
    );
  `);
  // Seed a friendly default careers page the first time (idempotent).
  try {
    db.prepare(`INSERT OR IGNORE INTO careers_content (id, headline, intro, benefits, updated_at)
      VALUES (1, ?, ?, ?, datetime('now'))`).run(
      'Build your career with Phở Hà Nội',
      "We're a growing family of Vietnamese restaurants, and our people are the heart of everything we serve. Whether you're just starting out or looking to grow into a leadership role, there's a place for you on our team.",
      JSON.stringify([
        { title: 'Flexible scheduling', text: 'We work with your availability — great for students, parents, and anyone balancing a busy life.' },
        { title: 'Free & discounted meals', text: 'Enjoy the pho you help make, on us or at a steep discount every shift.' },
        { title: 'Competitive pay + tips', text: 'Fair base pay plus a share of tips, with regular reviews as you grow.' },
        { title: 'Room to grow', text: 'Many of our leads and managers started on the floor or in the kitchen. We promote from within.' },
        { title: 'Paid training', text: "You'll be set up to succeed with hands-on training from day one." },
        { title: 'A team that feels like family', text: 'Supportive coworkers, a positive environment, and a shared pride in great food.' },
      ]),
    );
  } catch { /* table not migrated yet in this context */ }

  // ── Toast POS integration (read-only) ──────────────────────────────────────
  // Maps each of our locations to a Toast restaurant GUID, and records every data
  // pull so a sync can resume and be audited. The Toast API client itself is
  // configured via env / Fly secrets (lib/toast.js); no credentials live here.
  db.exec(`
    CREATE TABLE IF NOT EXISTS toast_locations (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id   INTEGER NOT NULL UNIQUE REFERENCES locations(id) ON DELETE CASCADE,
      toast_guid    TEXT NOT NULL UNIQUE,     -- Toast restaurant external GUID
      toast_name    TEXT,                     -- cached restaurant name (from Toast)
      active        INTEGER NOT NULL DEFAULT 1,
      last_synced_at TEXT,
      created_at    TEXT DEFAULT (datetime('now'))
    );
    -- One row per sync attempt per domain (orders / labor / menus / config / …),
    -- so pulls are auditable and incremental syncs know where they left off.
    CREATE TABLE IF NOT EXISTS toast_sync_log (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      domain       TEXT NOT NULL,             -- 'orders' | 'labor' | 'menus' | 'config' | 'ping' …
      location_id  INTEGER REFERENCES locations(id),
      toast_guid   TEXT,
      window_start TEXT,                      -- business-date / time window covered
      window_end   TEXT,
      status       TEXT NOT NULL DEFAULT 'running', -- running | ok | error
      record_count INTEGER NOT NULL DEFAULT 0,
      detail       TEXT,
      started_at   TEXT DEFAULT (datetime('now')),
      finished_at  TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_toast_sync ON toast_sync_log(domain, location_id, id);

    -- Mirror of Toast sales data (read-only copy; Toast stays the source of record).
    -- Orders → checks → payments, keyed by Toast GUIDs so re-syncing is idempotent.
    CREATE TABLE IF NOT EXISTS toast_orders (
      guid                 TEXT PRIMARY KEY,
      location_id          INTEGER,
      business_date        TEXT,               -- 'YYYY-MM-DD'
      opened_at            TEXT,
      closed_at            TEXT,
      paid_at             TEXT,
      source               TEXT,               -- 'In Store' / 'Online' / 'API' …
      voided               INTEGER NOT NULL DEFAULT 0,
      deleted              INTEGER NOT NULL DEFAULT 0,
      num_guests           INTEGER,
      dining_option_guid   TEXT,
      revenue_center_guid  TEXT,
      service_area_guid    TEXT,
      table_guid           TEXT,
      server_guid          TEXT,
      synced_at            TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_toast_orders_loc_date ON toast_orders(location_id, business_date);

    CREATE TABLE IF NOT EXISTS toast_checks (
      guid                 TEXT PRIMARY KEY,
      order_guid           TEXT,
      location_id          INTEGER,
      business_date        TEXT,
      amount               REAL,               -- pre-tax subtotal
      tax_amount           REAL,
      total_amount         REAL,               -- amount + tax − discounts + service charges
      tip_amount           REAL,
      discount_amount      REAL,
      service_charge_amount REAL,
      payment_status       TEXT,               -- OPEN / PAID / CLOSED …
      voided               INTEGER NOT NULL DEFAULT 0,
      synced_at            TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_toast_checks_loc_date ON toast_checks(location_id, business_date);

    CREATE TABLE IF NOT EXISTS toast_payments (
      guid                 TEXT PRIMARY KEY,
      check_guid           TEXT,
      order_guid           TEXT,
      location_id          INTEGER,
      business_date        TEXT,
      amount               REAL,
      tip_amount           REAL,
      type                 TEXT,               -- CREDIT / CASH / GIFTCARD / OTHER …
      card_type            TEXT,
      card_entry_mode      TEXT,
      refund_amount        REAL NOT NULL DEFAULT 0,
      paid_at              TEXT,
      synced_at            TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_toast_payments_loc_date ON toast_payments(location_id, business_date);

    -- Line items (menu-item selections) on each check — the item-level detail needed
    -- for sales analysis (item mix, category, quantity). Keyed by Toast selection GUID.
    CREATE TABLE IF NOT EXISTS toast_selections (
      location_id          INTEGER NOT NULL,
      guid                 TEXT NOT NULL,
      check_guid           TEXT,
      order_guid           TEXT,
      business_date        TEXT,
      item_name            TEXT,
      item_guid            TEXT,
      sales_category_guid  TEXT,
      selection_type       TEXT,
      quantity             REAL,
      price                REAL,
      pre_discount_price   REAL,
      voided               INTEGER NOT NULL DEFAULT 0,
      synced_at            TEXT,
      PRIMARY KEY (location_id, guid)
    );
    CREATE INDEX IF NOT EXISTS idx_toast_sel_loc_date ON toast_selections(location_id, business_date);
    CREATE INDEX IF NOT EXISTS idx_toast_sel_item ON toast_selections(location_id, item_name);

    -- Toast staff roster & job catalog (from the Labor API). Employees are matched to
    -- our own users (by email / phone / name) so Toast sales can be attributed to a
    -- real person in this system. NOTE: this restaurant tracks clock-in/out in THIS
    -- app, not Toast, so there are no Toast time entries to mirror.
    CREATE TABLE IF NOT EXISTS toast_employees (
      guid                 TEXT PRIMARY KEY,
      location_id          INTEGER,            -- last location synced under
      first_name           TEXT,
      last_name            TEXT,
      chosen_name          TEXT,
      email                TEXT,
      phone                TEXT,               -- digits only
      external_employee_id TEXT,
      deleted              INTEGER NOT NULL DEFAULT 0,
      user_id              INTEGER REFERENCES users(id),  -- matched app user (NULL = unmatched)
      match_by             TEXT,               -- 'email' | 'phone' | 'name' | NULL
      synced_at            TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_toast_emp_user ON toast_employees(user_id);

    CREATE TABLE IF NOT EXISTS toast_jobs (
      guid                 TEXT PRIMARY KEY,
      location_id          INTEGER,
      title                TEXT,
      tipped               INTEGER NOT NULL DEFAULT 0,
      default_wage         REAL,
      wage_frequency       TEXT,
      deleted              INTEGER NOT NULL DEFAULT 0,
      synced_at            TEXT
    );

    -- Toast published menu, flattened to one row per item per location. Replaced whole
    -- on each sync (a full snapshot). multi_location_id links the same item across
    -- stores (masterId is a big int that loses precision in JSON, so it is NOT used).
    CREATE TABLE IF NOT EXISTS toast_menu_items (
      location_id          INTEGER NOT NULL,
      guid                 TEXT NOT NULL,
      multi_location_id    TEXT,
      name                 TEXT,
      pos_name             TEXT,
      menu_name            TEXT,
      group_name           TEXT,
      price                REAL,
      pricing_strategy     TEXT,
      sku                  TEXT,
      plu                  TEXT,
      calories             INTEGER,
      visible              INTEGER NOT NULL DEFAULT 1,
      synced_at            TEXT,
      PRIMARY KEY (location_id, guid)
    );
    CREATE INDEX IF NOT EXISTS idx_toast_menu_loc ON toast_menu_items(location_id, group_name, name);
    CREATE INDEX IF NOT EXISTS idx_toast_menu_mli ON toast_menu_items(multi_location_id);

    -- Toast config reference data (per location): tables, dining options, service areas,
    -- revenue centers — used to resolve the GUIDs on orders into human-readable names.
    CREATE TABLE IF NOT EXISTS toast_config (
      location_id  INTEGER NOT NULL,
      type         TEXT NOT NULL,      -- 'table' | 'dining_option' | 'service_area' | 'revenue_center'
      guid         TEXT NOT NULL,
      name         TEXT,
      synced_at    TEXT,
      PRIMARY KEY (location_id, type, guid)
    );

    -- Service-flow "check on this table" events. In dry-run they are logged only
    -- (status='logged', no staff pinged); once live they become 'notified'. One row
    -- per order so a table isn't re-alerted every sweep.
    CREATE TABLE IF NOT EXISTS toast_service_alerts (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id  INTEGER,
      order_guid   TEXT UNIQUE,
      table_name   TEXT,
      server_name  TEXT,
      opened_at    TEXT,
      minutes_open INTEGER,
      status       TEXT NOT NULL DEFAULT 'logged',   -- 'logged' (dry-run) | 'notified'
      created_at   TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_toast_svc_alerts ON toast_service_alerts(location_id, id);

    -- Service Flow live board: manual "Served" / "Bussed (Done)" state per Toast order
    -- (Toast has no served/bussed signal, so staff mark these on the board).
    CREATE TABLE IF NOT EXISTS toast_flow_state (
      order_guid  TEXT PRIMARY KEY,
      location_id INTEGER,
      served_at   TEXT,
      served_by   INTEGER,
      bussed_at   TEXT,
      bussed_by   INTEGER,
      updated_at  TEXT
    );
    -- One row per (order, alert type) actually fired, so each escalation pings once.
    CREATE TABLE IF NOT EXISTS toast_flow_alerts (
      order_guid  TEXT,
      alert_type  TEXT,           -- 'food_late' | 'lingering' | 'ready_to_bus'
      location_id INTEGER,
      sent_at     TEXT DEFAULT (datetime('now')),
      PRIMARY KEY (order_guid, alert_type)
    );
    -- Audit trail of every staff action on a Service Flow alert — who, when, what — so
    -- managers can review how tables were handled and coach for better service.
    CREATE TABLE IF NOT EXISTS toast_flow_events (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id INTEGER,
      order_guid  TEXT,
      alert_id    INTEGER,
      flow_kind   TEXT,           -- food_late | lingering | ready_to_bus
      action      TEXT,           -- on_it | served | paid | notyet | waiting | bussed | done
      user_id     INTEGER,
      user_name   TEXT,
      created_at  TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_toast_flow_events ON toast_flow_events(location_id, id);
  `);

  // Migrations for databases created before these columns existed.
  for (const stmt of [
    `ALTER TABLE staff_profiles ADD COLUMN personal_id TEXT`,
    `ALTER TABLE inventory ADD COLUMN description TEXT`,
    `ALTER TABLE inventory ADD COLUMN notes TEXT`,
    `ALTER TABLE inventory ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1`,
    // Central-Kitchen stock only: whether this raw item is offered to stores for distribution.
    `ALTER TABLE inventory ADD COLUMN distributable INTEGER NOT NULL DEFAULT 1`,
    `ALTER TABLE users ADD COLUMN hourly_rate REAL NOT NULL DEFAULT 0`,
    // Phone is the login credential (10 digits, stored digits-only).
    `ALTER TABLE users ADD COLUMN phone TEXT`,
    `ALTER TABLE shifts ADD COLUMN color TEXT`,
    `ALTER TABLE locations ADD COLUMN city TEXT`,
    `ALTER TABLE locations ADD COLUMN state TEXT`,
    `ALTER TABLE locations ADD COLUMN zip TEXT`,
    `ALTER TABLE locations ADD COLUMN phone TEXT`,
    `ALTER TABLE locations ADD COLUMN email TEXT`,
    `ALTER TABLE locations ADD COLUMN timezone TEXT DEFAULT 'America/Los_Angeles'`,
    `ALTER TABLE locations ADD COLUMN opening_date TEXT`,
    `ALTER TABLE locations ADD COLUMN seats INTEGER DEFAULT 0`,
    `ALTER TABLE locations ADD COLUMN status TEXT NOT NULL DEFAULT 'active'`,
    `ALTER TABLE locations ADD COLUMN type TEXT NOT NULL DEFAULT 'restaurant'`,
    `ALTER TABLE users ADD COLUMN pin TEXT`,
    `ALTER TABLE staff_profiles ADD COLUMN status TEXT DEFAULT 'active'`,
    `ALTER TABLE jobs ADD COLUMN kind TEXT NOT NULL DEFAULT 'standard'`,
    `ALTER TABLE task_assignments ADD COLUMN task_time TEXT`,
    // Day-task progress: staff taps Start (started_at) then Done (done_at); a proof
    // photo can be attached before Done (stored in task_photos).
    `ALTER TABLE task_assignments ADD COLUMN started_at TEXT`,
    `ALTER TABLE task_assignments ADD COLUMN done_at TEXT`,
    // Manager/shift-lead verification: after staff mark a task Done, a manager reviews and confirms.
    // Cleared automatically if the task is reopened (done→0) or reassigned to someone else.
    `ALTER TABLE task_assignments ADD COLUMN verified INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE task_assignments ADD COLUMN verified_by INTEGER REFERENCES users(id)`,
    `ALTER TABLE task_assignments ADD COLUMN verified_at TEXT`,
    // When the "task starts in ~5 min" reminder was sent (notification + SMS). Reset when the task's
    // time or assignee changes so a fresh reminder fires.
    `ALTER TABLE task_assignments ADD COLUMN reminded_at TEXT`,
    // A schedule entry is a work shift by default, or a leave entry (sick /
    // vacation / on-leave). Leave carries its own hours — a full day, a number of
    // hours, or a from–to span — so the timesheet can total leave vs worked hours.
    `ALTER TABLE shifts ADD COLUMN kind TEXT NOT NULL DEFAULT 'work'`,
    `ALTER TABLE shifts ADD COLUMN all_day INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE shifts ADD COLUMN leave_hours REAL`,
    // Draft vs published. A shift stays hidden from staff — My Schedule, the Staff app, the
    // Shift Board and the clock kiosk's lateness check — until a manager hits Publish for that
    // location-week. DEFAULT 1 so every existing shift (and any insert that doesn't name the
    // column) is published, i.e. nothing is hidden on upgrade; the manager's own new and
    // copied/auto-rolled shifts are inserted explicitly as 0 (draft) and flipped to 1 on Publish.
    `ALTER TABLE shifts ADD COLUMN published INTEGER NOT NULL DEFAULT 1`,
    `ALTER TABLE locations ADD COLUMN room_outline TEXT`,
    `ALTER TABLE locations ADD COLUMN floor_aspect REAL`,
    `ALTER TABLE users ADD COLUMN employee_code TEXT`,
    `ALTER TABLE service_visits ADD COLUMN help_flag INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE service_visits ADD COLUMN help_at TEXT`,
    `ALTER TABLE service_visits ADD COLUMN bus_flag INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE service_visits ADD COLUMN bus_at TEXT`,
    `ALTER TABLE service_visits ADD COLUMN tip_amount REAL`,
    `ALTER TABLE activity_log ADD COLUMN location_id INTEGER`,
    `CREATE INDEX IF NOT EXISTS idx_activity_loc ON activity_log(location_id, created_at)`,
    // Message threading: a reply carries its thread's root id + the message it answers.
    `ALTER TABLE messages ADD COLUMN thread_id INTEGER`,
    `ALTER TABLE messages ADD COLUMN parent_id INTEGER`,
    `ALTER TABLE messages ADD COLUMN reply_to INTEGER`,        // quote-reply: the specific message this one answers (vs parent_id = thread chaining)
    `ALTER TABLE chat_messages ADD COLUMN reply_to INTEGER`,   // quote-reply: the chat message this one answers
    `CREATE INDEX IF NOT EXISTS idx_msg_thread ON messages(thread_id)`,
    // Per-recipient archive: a reader can file a conversation away from their inbox.
    `ALTER TABLE message_recipients ADD COLUMN archived INTEGER NOT NULL DEFAULT 0`,
    // Timesheet: late arrival (minutes past scheduled start) + OT escalation to leadership.
    `ALTER TABLE time_entries ADD COLUMN late_minutes INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE ot_approvals ADD COLUMN escalated INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE ot_approvals ADD COLUMN escalated_by INTEGER`,
    `ALTER TABLE ot_approvals ADD COLUMN escalated_at TEXT`,
    `ALTER TABLE ot_approvals ADD COLUMN rejected INTEGER NOT NULL DEFAULT 0`,
    // Per-location clock kiosk URL slug (/clock/<slug>).
    `ALTER TABLE locations ADD COLUMN slug TEXT`,
    // Missed clock-out sweep: set once the person + manager have been reminded.
    `ALTER TABLE time_entries ADD COLUMN overrun_notified INTEGER NOT NULL DEFAULT 0`,
    // Break reminder: set when the "break in 10 min" alert has been sent for a break.
    `ALTER TABLE shift_breaks ADD COLUMN reminded_at TEXT`,
    // How many minutes before a scheduled break the reminder fires (per location).
    `ALTER TABLE locations ADD COLUMN break_reminder_lead_min INTEGER NOT NULL DEFAULT 10`,
    // Manager decision on a missed clock-out: 'approved' (keep working) | 'forced' (clocked out).
    `ALTER TABLE time_entries ADD COLUMN overrun_decision TEXT`,
    `ALTER TABLE time_entries ADD COLUMN overrun_decided_by INTEGER`,
    `ALTER TABLE time_entries ADD COLUMN overrun_decided_at TEXT`,
    // Floor alert: staff mark a task done (not just acknowledged) — stamps when.
    `ALTER TABLE floor_alert_acks ADD COLUMN completed_at TEXT`,
    // Language a worked-hours acknowledgment was read & signed in (en/es/vi).
    `ALTER TABLE staff_acknowledgments ADD COLUMN lang TEXT NOT NULL DEFAULT 'en'`,
    // Auto clock-out for staff who work past their scheduled end (per location):
    // grace minutes past the end before the system clocks them out, and an on/off.
    `ALTER TABLE locations ADD COLUMN clock_out_grace_min INTEGER NOT NULL DEFAULT 30`,
    `ALTER TABLE locations ADD COLUMN auto_clock_out INTEGER NOT NULL DEFAULT 1`,
    // Extra minutes a manager/lead added to a shift so the person can keep working
    // past their scheduled end without being auto-clocked-out.
    `ALTER TABLE time_entries ADD COLUMN overrun_extra_min INTEGER NOT NULL DEFAULT 0`,
    // Opt-in: when set, a weekly sweep copies this location's current week's work
    // shifts into the upcoming week if that week is still empty (never overwrites).
    `ALTER TABLE locations ADD COLUMN auto_roll_schedule INTEGER NOT NULL DEFAULT 0`,
    // ── Permission toggles (2026-11-24) ──────────────────────────────────────
    // Per-USER access overrides, resolved fresh on each request (so a change takes
    // effect without re-login). read_only = can view but not modify anything;
    // view_all_locations = a normally single-location person (e.g. a store manager)
    // may see every location, not just their own.
    `ALTER TABLE users ADD COLUMN read_only INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE users ADD COLUMN view_all_locations INTEGER NOT NULL DEFAULT 0`,
    // Specific extra locations a manager may also see & schedule (JSON array of
    // location ids), on top of their home store. Admin ticks them on the profile.
    `ALTER TABLE users ADD COLUMN extra_location_ids TEXT`,
    // Per-ROLE "view only": everyone on this access level can look but not change
    // (a whole group set to read-only from the Access Levels page).
    `ALTER TABLE roles ADD COLUMN view_only INTEGER NOT NULL DEFAULT 0`,
    // Last time a shift row was edited — drives the read/unread eye (a change after
    // the staffer last viewed their schedule flips them back to unread).
    `ALTER TABLE shifts ADD COLUMN updated_at TEXT`,
    // A second, optional service period per day (e.g. dinner 17:00–21:00 alongside
    // lunch 11:00–15:00). Null when the day has only one period.
    `ALTER TABLE location_hours ADD COLUMN open_time2 TEXT`,
    `ALTER TABLE location_hours ADD COLUMN close_time2 TEXT`,
    // Per-location opt-out of the automatic Toast sync during operating hours.
    `ALTER TABLE toast_locations ADD COLUMN auto_sync INTEGER NOT NULL DEFAULT 1`,
    // Earliest business date backfilled for this location (how far history goes back).
    `ALTER TABLE toast_locations ADD COLUMN backfilled_from TEXT`,
    // Order-level lookups for the order browser + service flow (join by order_guid).
    `CREATE INDEX IF NOT EXISTS idx_toast_checks_order ON toast_checks(order_guid)`,
    `CREATE INDEX IF NOT EXISTS idx_toast_payments_order ON toast_payments(order_guid)`,
    `CREATE INDEX IF NOT EXISTS idx_toast_selections_order ON toast_selections(order_guid)`,
    // Service-flow settings per location: minutes-open before a "check on table" alert,
    // whether the live pull/flow is on, and whether alerts are live (0 = dry-run, log only).
    `ALTER TABLE toast_locations ADD COLUMN service_alert_min INTEGER NOT NULL DEFAULT 40`,
    `ALTER TABLE toast_locations ADD COLUMN service_flow_on INTEGER NOT NULL DEFAULT 1`,
    `ALTER TABLE toast_locations ADD COLUMN service_alerts_live INTEGER NOT NULL DEFAULT 0`,
    // Service Flow escalation thresholds (minutes) + the trial alert recipient. While
    // flow_alert_user_id is set, all of this location's Service Flow alerts go to that
    // one person (a safe single-recipient trial) instead of the role-based targeting.
    `ALTER TABLE toast_locations ADD COLUMN flow_served_min INTEGER NOT NULL DEFAULT 10`,
    `ALTER TABLE toast_locations ADD COLUMN flow_pay_min INTEGER NOT NULL DEFAULT 25`,
    `ALTER TABLE toast_locations ADD COLUMN flow_alert_user_id INTEGER`,
    // Precomputed open→paid duration in minutes (opened_at → paid_at), stored at sync
    // time so analytics can AVG it cheaply instead of parsing dates on every read.
    `ALTER TABLE toast_orders ADD COLUMN pay_minutes REAL`,
    // Covering index for avg time-to-pay: scans (loc,date,pay_minutes) without touching rows.
    `CREATE INDEX IF NOT EXISTS idx_toast_orders_pay ON toast_orders(location_id, business_date, pay_minutes)`,
    // Date-leading covering indexes for all-location analytics (no location filter).
    // Without these, SUM(quantity)/AVG(pay_minutes) over a date range full-scan the
    // whole table because the (location_id,business_date) indexes lead with location.
    `CREATE INDEX IF NOT EXISTS idx_toast_sel_date_cover ON toast_selections(business_date, voided, quantity)`,
    `CREATE INDEX IF NOT EXISTS idx_toast_orders_date_pay ON toast_orders(business_date, voided, pay_minutes)`,
    `CREATE INDEX IF NOT EXISTS idx_toast_checks_date_cover ON toast_checks(business_date, voided, amount)`,
    // Covering index for the Top-items report (all-location GROUP BY item_name).
    `CREATE INDEX IF NOT EXISTS idx_toast_sel_items ON toast_selections(business_date, voided, item_name, price, quantity, check_guid)`,
    // Menu categories can be archived (hidden) like menu items — 0 = archived.
    `ALTER TABLE menu_categories ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1`,
    // Menus & recipes are now PER-LOCATION (each store owns its own, independent). Add location_id
    // to categories & items (recipe lines inherit via their item). The previous single global menu
    // is cleared — every location starts empty and builds its own (owner's choice, 2026-10-05).
    `ALTER TABLE menu_categories ADD COLUMN location_id INTEGER REFERENCES locations(id)`,
    `ALTER TABLE menu_items ADD COLUMN location_id INTEGER REFERENCES locations(id)`,
    `DELETE FROM recipe_ingredients WHERE menu_item_id IN (SELECT id FROM menu_items WHERE location_id IS NULL)`,
    `DELETE FROM menu_items WHERE location_id IS NULL`,
    `DELETE FROM menu_categories WHERE location_id IS NULL`,
    `CREATE INDEX IF NOT EXISTS idx_menu_cat_loc ON menu_categories(location_id)`,
    `CREATE INDEX IF NOT EXISTS idx_menu_item_loc ON menu_items(location_id)`,
    // Service Flow alerts became claimable tasks with a status lifecycle. A flow
    // alert is tied to a dine-in order (flow_guid) + escalation (flow_kind); the
    // first staffer to tap "On It" claims it (claimed_by), which removes it from
    // everyone else. status walks open → claimed → waiting → resolved. next_alert_at
    // parks a "waiting" food alert for a 5-min re-nudge (managed by the sweep).
    `ALTER TABLE floor_alerts ADD COLUMN flow_guid TEXT`,
    `ALTER TABLE floor_alerts ADD COLUMN flow_kind TEXT`,
    `ALTER TABLE floor_alerts ADD COLUMN claimed_by INTEGER`,
    `ALTER TABLE floor_alerts ADD COLUMN claimed_at TEXT`,
    `ALTER TABLE floor_alerts ADD COLUMN status TEXT`,
    // When a claimed food alert is set to "Waiting", the sweep re-fires a fresh alert
    // once now >= next_at, then reschedules — recurring every ~5 min until the table is
    // served (drops off the board) or goes stale. NULL = no re-nudge pending.
    `ALTER TABLE toast_flow_alerts ADD COLUMN next_at TEXT`,
    `CREATE INDEX IF NOT EXISTS idx_floor_alerts_flow ON floor_alerts(flow_guid, flow_kind, active)`,
    // A table can be marked Paid by staff (from the "Ready to Pay" alert) as well as by
    // Toast — this is the manual paid mark, mirroring served_at/bussed_at.
    `ALTER TABLE toast_flow_state ADD COLUMN paid_at TEXT`,
    `ALTER TABLE toast_flow_state ADD COLUMN paid_by INTEGER`,
    // Per-location re-alert cadence for the food / pay escalations (minutes between
    // repeat pings after a "Waiting"/"Not yet"), so a manager can tune them per store.
    `ALTER TABLE toast_locations ADD COLUMN flow_food_renudge_min INTEGER NOT NULL DEFAULT 5`,
    `ALTER TABLE toast_locations ADD COLUMN flow_pay_renudge_min INTEGER NOT NULL DEFAULT 7`,
    // Re-fire mode for a marker: 'unclaimed' (re-pop every ~3 min until claimed) vs
    // 'waiting' (a staffer said Not yet/Waiting → re-alert on the kind's ~5/7-min cadence).
    `ALTER TABLE toast_flow_alerts ADD COLUMN mode TEXT`,
    // Reusable retail barcode (UPC/EAN GTIN) on an inventory item, so a phone scan of
    // a manufacturer barcode resolves straight to the item. Per (location, item).
    `ALTER TABLE inventory ADD COLUMN barcode TEXT`,
    `CREATE INDEX IF NOT EXISTS idx_inventory_barcode ON inventory(location_id, barcode)`,
    // Group-wide "known products" dictionary keyed by barcode (GTIN). Shared across every
    // location: the first time anyone names a barcode (or an external lookup resolves one),
    // it's cached here so future scans anywhere pre-fill the name/brand/size instantly.
    // `source` = 'staff' (someone named it — authoritative) or 'external' (an API filled it).
    `CREATE TABLE IF NOT EXISTS product_catalog (
      barcode    TEXT PRIMARY KEY,
      name       TEXT,
      brand      TEXT,
      size       TEXT,
      source     TEXT DEFAULT 'external',   -- 'staff' | 'external'
      updated_by INTEGER,
      updated_at TEXT DEFAULT (datetime('now'))
    )`,
    // Punch photos — a still captured on the clock kiosk when a staffer clocks in / out,
    // to deter buddy-punching. One row per (time entry, kind); best-effort (a shift is
    // never blocked if the camera is unavailable). Image bytes live in the DB like task_photos.
    `CREATE TABLE IF NOT EXISTS time_entry_photos (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_id   INTEGER NOT NULL,
      kind       TEXT NOT NULL,             -- 'in' | 'out'
      mime       TEXT,
      bytes      BLOB,
      byte_size  INTEGER,
      created_at TEXT DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_te_photos ON time_entry_photos(entry_id, kind)`,
    // Preferred supplier for an inventory item + that supplier's own product/ordering code,
    // so a scanned item records who sells it and how they list it (captured on the scan form).
    `ALTER TABLE inventory ADD COLUMN vendor_id INTEGER`,
    `ALTER TABLE inventory ADD COLUMN vendor_code TEXT`,
    // Durable per-scan record of everything a barcode carried — GTIN, net weight, pack /
    // production / expiry dates, lot & serial, plus a JSON of every GS1 Application Identifier
    // found (so no printed data is lost). One row per meaningful scan (receive/ship/create/link).
    `CREATE TABLE IF NOT EXISTS scan_events (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id     INTEGER,
      location_id INTEGER,
      action      TEXT,               -- receive | count | ship | create | link
      gtin        TEXT,
      quantity    REAL,
      weight_lb   REAL,
      weight_kg   REAL,
      prod_date   TEXT,
      pack_date   TEXT,
      expiry      TEXT,
      lot         TEXT,
      serial      TEXT,
      ais         TEXT,               -- JSON: every AI found, verbatim
      raw         TEXT,               -- the raw scanned string
      user_id     INTEGER,
      created_at  TEXT DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_scan_events_item ON scan_events(item_id, created_at)`,
    // Central Kitchen is the master catalog. Items/vendors added at the CK fan out
    // (one-way) to every restaurant; `source_id` links each replicated copy back to the
    // CK original so CK edits propagate to the copies. Vendors gain a `location_id` so
    // each location keeps its own vendor list (store-level adds stay local).
    `ALTER TABLE inventory ADD COLUMN source_id INTEGER`,
    `ALTER TABLE vendors ADD COLUMN location_id INTEGER`,
    `ALTER TABLE vendors ADD COLUMN source_id INTEGER`,
    `CREATE INDEX IF NOT EXISTS idx_inventory_source ON inventory(source_id)`,
    `CREATE INDEX IF NOT EXISTS idx_vendors_loc ON vendors(location_id, is_active)`,
    // Emoji reactions (iMessage-style tapbacks) on a direct message OR a chat message.
    // One row per person-per-emoji on a target; tapping the same emoji again removes it.
    `CREATE TABLE IF NOT EXISTS msg_reactions (
      kind TEXT NOT NULL,            -- 'message' | 'chat'
      target_id INTEGER NOT NULL,    -- messages.id or chat_messages.id
      user_id INTEGER NOT NULL,
      emoji TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now')),
      PRIMARY KEY (kind, target_id, user_id, emoji)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_msg_reactions ON msg_reactions(kind, target_id)`,
    // Unseen reactions per person per conversation — so a reaction bumps that person's
    // Messages/Chat unread badge like a new message, cleared when they open the
    // conversation (thread_id for a message, group_id for a chat).
    `CREATE TABLE IF NOT EXISTS reaction_unseen (
      user_id INTEGER NOT NULL,
      kind    TEXT NOT NULL,      -- 'message' | 'chat'
      conv_id INTEGER NOT NULL,   -- thread_id | group_id
      created_at TEXT DEFAULT (datetime('now')),
      PRIMARY KEY (user_id, kind, conv_id)
    )`,
    // ── Glossary enrichment ────────────────────────────────────────────────
    // The group-wide product dictionary (product_catalog) becomes the full "Glossary":
    // shared across the Central Kitchen and every location, hand-manageable (add/edit/
    // delete), and the source the smart receive flow pre-fills from. `barcode` is the GTIN
    // key. (No non-constant DEFAULTs here — SQLite rejects datetime('now') on ADD COLUMN.)
    `ALTER TABLE product_catalog ADD COLUMN description TEXT`,
    `ALTER TABLE product_catalog ADD COLUMN unit TEXT`,                                  // unit of measure
    `ALTER TABLE product_catalog ADD COLUMN category TEXT`,
    `ALTER TABLE product_catalog ADD COLUMN notes TEXT`,
    `ALTER TABLE product_catalog ADD COLUMN default_unit_cost REAL NOT NULL DEFAULT 0`,
    `ALTER TABLE product_catalog ADD COLUMN stackable INTEGER NOT NULL DEFAULT 1`,       // repeat barcode just adds count (soy sauce)
    `ALTER TABLE product_catalog ADD COLUMN is_catch_weight INTEGER NOT NULL DEFAULT 0`, // variable weight per unit (meat/produce)
    `ALTER TABLE product_catalog ADD COLUMN default_vendor_id INTEGER`,
    `ALTER TABLE product_catalog ADD COLUMN default_vendor_code TEXT`,
    `ALTER TABLE product_catalog ADD COLUMN barcode_type TEXT`,                          // UPC | EAN | GS1 | PLU
    `ALTER TABLE product_catalog ADD COLUMN image_url TEXT`,
    `ALTER TABLE product_catalog ADD COLUMN active INTEGER NOT NULL DEFAULT 1`,
    `ALTER TABLE product_catalog ADD COLUMN created_by INTEGER`,
    `ALTER TABLE product_catalog ADD COLUMN created_at TEXT`,
    // Deli price-computing scale item number (AvaWeigh "LF Code" / PLU) — the digits printed
    // inside the scale's price/weight-embedded EAN-13, used to resolve the item name on scan.
    `ALTER TABLE product_catalog ADD COLUMN scale_code TEXT`,
    // Translated item names shown to kitchen/warehouse staff on scan (Ship / Use). The English
    // `name` stays the canonical one; these are optional and populated by hand (or by Claude when
    // seeding items). Pho Ha Noi employs many Vietnamese- and Spanish-speaking staff.
    `ALTER TABLE product_catalog ADD COLUMN name_vi TEXT`,
    `ALTER TABLE product_catalog ADD COLUMN name_es TEXT`,
    // Storage layout — a managed, per-location list of shelves/sections (e.g. "Shelf A — meat",
    // "Section 5 — chicken") so staff know where to put away / pick an item. Each inventory row
    // may point at one. Deleting a section just nulls the items' section_id (stock is untouched).
    `CREATE TABLE IF NOT EXISTS storage_sections (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      location_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      note TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now')),
      UNIQUE(location_id, name)
    )`,
    `ALTER TABLE inventory ADD COLUMN section_id INTEGER`,
    `CREATE INDEX IF NOT EXISTS idx_storage_sections_loc ON storage_sections(location_id)`,
    `CREATE INDEX IF NOT EXISTS idx_inventory_section ON inventory(section_id)`,
    `CREATE INDEX IF NOT EXISTS idx_product_catalog_name ON product_catalog(name)`,
    `CREATE INDEX IF NOT EXISTS idx_product_catalog_cat ON product_catalog(category)`,
    `CREATE INDEX IF NOT EXISTS idx_product_catalog_scale ON product_catalog(scale_code)`,
    // Per-received-box detail on the lot ledger: the GS1 serial (a unique physical unit)
    // and net weight — so catch-weight stock and serial de-duplication work off the lots.
    `ALTER TABLE inventory_lots ADD COLUMN serial TEXT`,
    `ALTER TABLE inventory_lots ADD COLUMN net_weight_lb REAL`,
    `ALTER TABLE inventory_lots ADD COLUMN net_weight_kg REAL`,
    `CREATE INDEX IF NOT EXISTS idx_inventory_lots_serial ON inventory_lots(item_id, serial)`,
    // Per-box label dates kept on the lot too (not just scan_events), so FIFO/traceability can
    // read the production & pack dates a received box carried.
    `ALTER TABLE inventory_lots ADD COLUMN pack_date TEXT`,
    `ALTER TABLE inventory_lots ADD COLUMN prod_date TEXT`,
    // Catch-weight + stackable flags copied onto a stock item from its glossary entry at
    // create time, so receive/ship math knows whether `quantity` is a weight or a count.
    `ALTER TABLE inventory ADD COLUMN is_catch_weight INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE inventory ADD COLUMN stackable INTEGER NOT NULL DEFAULT 1`,
    // Busser "On It" claim on a ready-to-bus table (set from the no-login Cleanup board), so
    // other bussers see a table is being handled before it's marked Bussed (Done).
    `ALTER TABLE toast_flow_state ADD COLUMN bus_claimed_at TEXT`,
    `ALTER TABLE toast_flow_state ADD COLUMN bus_claimed_by INTEGER`,
    // Distribution orders can now be placed against a chosen hub (CK or Warehouse), and track how
    // much of the hub portion has actually shipped (so scan-to-ship progress isn't conflated with
    // the planned ck_qty). source_location_id is backfilled to the Central Kitchen below.
    `ALTER TABLE distribution_orders ADD COLUMN source_location_id INTEGER REFERENCES locations(id)`,
    `ALTER TABLE distribution_orders ADD COLUMN shipped_qty REAL NOT NULL DEFAULT 0`,
    // Order/transfer-aware receiving: the store scans incoming items to receive against the shipped
    // order or in-transit transfer; received_qty tracks what actually landed (closes only on an
    // exact match to what shipped). Transfers are now two-step (in_transit → received).
    `ALTER TABLE distribution_orders ADD COLUMN received_qty REAL NOT NULL DEFAULT 0`,
    `ALTER TABLE distribution_orders ADD COLUMN received_by INTEGER REFERENCES users(id)`,
    `ALTER TABLE transfer_requests ADD COLUMN received_qty REAL NOT NULL DEFAULT 0`,
    `ALTER TABLE transfer_requests ADD COLUMN received_by INTEGER REFERENCES users(id)`,
    `ALTER TABLE transfer_requests ADD COLUMN received_at TEXT`,   // when the destination closed it (audit)
    `ALTER TABLE transfer_requests ADD COLUMN unit TEXT DEFAULT 'units'`,
    `ALTER TABLE transfer_requests ADD COLUMN is_catch_weight INTEGER NOT NULL DEFAULT 0`,
    // Store orders to a hub get a trackable order number + priority; a multi-item order shares one
    // order_no across its line rows (grouped for display).
    `ALTER TABLE distribution_orders ADD COLUMN order_no TEXT`,
    `ALTER TABLE distribution_orders ADD COLUMN priority TEXT NOT NULL DEFAULT 'standard'`,
    // Hub HR (tasks & schedule) is now per-hub so a Warehouse has its own, like the Central Kitchen.
    `ALTER TABLE ck_tasks ADD COLUMN location_id INTEGER`,
    `ALTER TABLE ck_shifts ADD COLUMN location_id INTEGER`,
    // A store can ask the hub to cancel an order that already SHIPPED (stock is in transit).
    `ALTER TABLE distribution_orders ADD COLUMN cancel_requested INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE distribution_orders ADD COLUMN cancel_reason TEXT`,
    `ALTER TABLE distribution_orders ADD COLUMN cancel_requested_by INTEGER REFERENCES users(id)`,
    // Orders now go through a Review/Approve step: each line carries a per-item approval decision.
    `ALTER TABLE distribution_orders ADD COLUMN approval TEXT NOT NULL DEFAULT 'pending'`,
    `ALTER TABLE distribution_orders ADD COLUMN approval_note TEXT`,
    // Shipping lifecycle: a hub can ship a PARTIAL load (send some, drop the rest), and a store can
    // confirm a PARTIAL receipt (got less than shipped). These header flags drive the board labels
    // "Partially Loaded" / "Partially Received" without adding new stage values.
    `ALTER TABLE distribution_order_headers ADD COLUMN partial_load INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE distribution_order_headers ADD COLUMN partial_receipt INTEGER NOT NULL DEFAULT 0`,
    // Per-line dispatch flag: a scanned line is "Loaded" (on the truck at the hub) until the order is
    // dispatched, then "Shipped" (in transit). Lets one order ship in several trips — a line scanned
    // after an earlier dispatch is Loaded again until the next dispatch.
    `ALTER TABLE distribution_orders ADD COLUMN dispatched INTEGER NOT NULL DEFAULT 0`,
    // A leftover line carried to a fresh next-day order at the 9PM close points back at the new order.
    `ALTER TABLE distribution_orders ADD COLUMN carried_to TEXT`,
    // Pickup orders: the store collects the order AT the CK (no delivery). Scanned items are "Ready to
    // pick up"; Mark Received lands them at the store with no second scan there.
    `ALTER TABLE distribution_order_headers ADD COLUMN pickup INTEGER NOT NULL DEFAULT 0`,
    // When a day-task assignment was created — so a morning sweep can tell a task set up IN ADVANCE
    // (created before its task_date) from a same-day one, and remind managers to re-check the former.
    // (Can't ADD COLUMN with a datetime('now') default in SQLite, so backfill it right after.)
    `ALTER TABLE task_assignments ADD COLUMN created_at TEXT`,
    `UPDATE task_assignments SET created_at = COALESCE(updated_at, datetime('now')) WHERE created_at IS NULL`,
    // End-of-day worked-hours sign-off: a staffer confirms their hours are correct or disputes them.
    `ALTER TABLE time_entries ADD COLUMN hours_confirmed INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE time_entries ADD COLUMN hours_confirmed_at TEXT`,
    `ALTER TABLE time_entries ADD COLUMN hours_disputed INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE time_entries ADD COLUMN hours_disputed_at TEXT`,
    `ALTER TABLE time_entries ADD COLUMN hours_reminded_at TEXT`,
    // Durable record of a SCHEDULED break a staffer never took, captured once the work day is over
    // (so it survives past the live Shift Board, for performance review). Long/over-limit breaks are
    // already persisted on time_entry_breaks.over_limit_min, so only the "missed" case needs its own
    // row. One row per scheduled break slot per day (the UNIQUE guards the end-of-day sweep's re-runs).
    `CREATE TABLE IF NOT EXISTS missed_breaks (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id        INTEGER NOT NULL REFERENCES users(id),
      location_id    INTEGER NOT NULL REFERENCES locations(id),
      work_date      TEXT NOT NULL,                 -- ISO local date the break was scheduled for
      shift_break_id INTEGER,                        -- the scheduled shift_breaks slot that went untaken
      scheduled_time TEXT,                           -- HH:MM the break was scheduled for
      time_entry_id  INTEGER,                        -- the day's entry, for reference
      detected_at    TEXT DEFAULT (datetime('now')),
      UNIQUE (user_id, work_date, shift_break_id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_missed_breaks ON missed_breaks(location_id, work_date)`,
    // No-shows: a staffer scheduled for a WORK shift who never clocked in for it (and never
    // clocked in anywhere that paired to that block). Recorded once the shift window has fully
    // elapsed + a grace, so hours are never counted for it (there's no time_entry) and the
    // manager is messaged. One row per scheduled shift (the UNIQUE guards the sweep's re-runs).
    `CREATE TABLE IF NOT EXISTS no_shows (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id           INTEGER NOT NULL REFERENCES users(id),
      location_id       INTEGER NOT NULL REFERENCES locations(id),
      work_date         TEXT NOT NULL,                 -- ISO local date of the missed shift
      shift_id          INTEGER,                        -- the scheduled shifts row that went unworked
      start_time        TEXT,                           -- HH:MM scheduled start
      end_time          TEXT,                           -- HH:MM scheduled end
      scheduled_minutes INTEGER,                        -- the shift length (for reference; never paid)
      detected_at       TEXT DEFAULT (datetime('now')),
      UNIQUE (user_id, work_date, shift_id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_no_shows ON no_shows(location_id, work_date)`,
    // PERF: the pay_minutes backfill repeatedly ran `COUNT(*) WHERE pay_minutes IS NULL`
    // which full-scanned the 342k-row toast_orders table (~7.4 s on prod — a hard
    // event-loop freeze every boot) because no index had pay_minutes as a usable prefix.
    // This PARTIAL index holds only the not-yet-filled rows (≈0 once backfilled), so the
    // check is instant. Built once (one scan) then self-empty forever.
    `CREATE INDEX IF NOT EXISTS idx_toast_orders_paymin_pending ON toast_orders(guid)
       WHERE pay_minutes IS NULL AND opened_at IS NOT NULL AND paid_at IS NOT NULL`,
    // PERF: time_entries had ZERO indexes, so every My Hours / signoff-window / per-user or
    // per-location clock-board query full-SCANNED it. Harmless while small, but it grows by
    // ~one row per staffer per shift per day (hundreds/day across 10 stores) and node:sqlite is
    // synchronous — a growing scan on a polled endpoint (the clock board refreshes every 5 s)
    // freezes the event loop for every staff request. These two composite indexes cover the hot
    // predicates: (user_id, work_date) for My Hours / my-today / signoff-window / per-user board,
    // and (location_id, work_date) for the per-location clock board + payroll timesheet.
    `CREATE INDEX IF NOT EXISTS idx_time_entries_user_date ON time_entries(user_id, work_date)`,
    `CREATE INDEX IF NOT EXISTS idx_time_entries_loc_date ON time_entries(location_id, work_date)`,
    // PERF: the Day Tasks board (polled every 10 s) and the assignment lookups filter
    // task_assignments by (location_id, task_date); it had no index, so each poll scanned it.
    `CREATE INDEX IF NOT EXISTS idx_task_assign_loc_date ON task_assignments(location_id, task_date)`,
    // A chat group can be designated a location's staff channel, so a store's time-off
    // requests are also posted into it. Nullable: most groups aren't a location channel.
    `ALTER TABLE chat_groups ADD COLUMN location_id INTEGER REFERENCES locations(id)`,
  ]) { try { db.exec(stmt); } catch { /* column already exists */ } }
  // One-time auto-bind: tie each location's "all staff" group chat to its location so
  // time-off requests post there (routes/schedule.js). Match a group whose name contains
  // the location's city, but only when EXACTLY ONE active group matches — ambiguous or
  // no match is left unbound (a manager sets it from the group's member panel). Runs only
  // until the first binding exists, so a later manual change (or clearing one) is never
  // overwritten on the next boot.
  try {
    const anyBound = db.prepare(`SELECT COUNT(*) c FROM chat_groups WHERE location_id IS NOT NULL`).get().c;
    if (!anyBound) {
      const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      const groups = db.prepare(`SELECT id, name FROM chat_groups WHERE is_active=1`).all().map(g => ({ id: g.id, n: norm(g.name) }));
      if (groups.length) {
        for (const loc of db.prepare(`SELECT id, name FROM locations`).all()) {
          const city = norm(String(loc.name).split(/[—–-]/).pop());     // "Pho Ha Noi — San Jose" → "san jose"
          if (!city) continue;
          const matches = groups.filter(g => g.n.includes(city));
          if (matches.length === 1) db.prepare(`UPDATE chat_groups SET location_id=? WHERE id=?`).run(loc.id, matches[0].id);
        }
      }
    }
  } catch { /* chat_groups not present yet */ }
  // Backfill: existing distribution orders — and existing CK tasks/shifts — predate warehouses.
  try {
    const ck = db.prepare(`SELECT id FROM locations WHERE type='central_kitchen' LIMIT 1`).get();
    if (ck) {
      db.prepare(`UPDATE distribution_orders SET source_location_id=? WHERE source_location_id IS NULL`).run(ck.id);
      db.prepare(`UPDATE ck_tasks SET location_id=? WHERE location_id IS NULL`).run(ck.id);
      db.prepare(`UPDATE ck_shifts SET location_id=? WHERE location_id IS NULL`).run(ck.id);
    }
  } catch { /* table not present yet */ }
  // Backfill the order headers + approval for orders that predate the Review/Approve workflow, so
  // existing/legacy orders aren't stuck behind a review they never had. Grandfather every
  // non-cancelled line to 'approved', and derive each order's stage from its lines' statuses.
  try {
    const haveHdr = db.prepare(`SELECT COUNT(*) c FROM distribution_order_headers`).get().c;
    const orders = db.prepare(`SELECT order_no FROM distribution_orders WHERE order_no IS NOT NULL GROUP BY order_no`).all();
    if (orders.length && haveHdr < orders.length) {
      db.prepare(`UPDATE distribution_orders SET approval='approved' WHERE approval='pending' AND status<>'cancelled'`).run();
      db.prepare(`UPDATE distribution_orders SET approval='rejected' WHERE status='cancelled' AND approval='pending'`).run();
      const insH = db.prepare(`INSERT OR IGNORE INTO distribution_order_headers
        (order_no, to_location_id, source_location_id, priority, requested_by, stage, created_at)
        VALUES (?,?,?,?,?,?,?)`);
      for (const { order_no } of orders) {
        const lines = db.prepare(`SELECT * FROM distribution_orders WHERE order_no=?`).all(order_no);
        const h = lines[0];
        const active = lines.filter(l => l.status !== 'cancelled');
        let stage = 'approved';
        if (!active.length) stage = 'cancelled';
        else if (active.every(l => l.status === 'received')) stage = 'delivered';
        else if (active.some(l => l.status === 'shipped' || l.status === 'received')) stage = 'in_transit';
        insH.run(order_no, h.to_location_id, h.source_location_id, h.priority || 'standard', h.requested_by, stage, h.created_at);
      }
    }
  } catch { /* tables not present yet */ }

  // Review step removed (orders are Ready to ship on arrival): grandfather any order still sitting in
  // the old review states so nothing is stranded. Pending (non-cancelled) lines become ready to ship,
  // and any header still at 'new' advances to 'approved' (= Ready to ship). Idempotent.
  try {
    db.prepare(`UPDATE distribution_orders SET approval='approved' WHERE approval IN ('pending','held') AND status<>'cancelled'`).run();
    db.prepare(`UPDATE distribution_order_headers SET stage='approved', updated_at=datetime('now') WHERE stage='new'`).run();
  } catch { /* tables not present yet */ }

  // Attachments used to be restricted to CHECK(kind IN ('image','video')); relax that so
  // documents/files can be attached. SQLite can't ALTER a CHECK, so rebuild the table when
  // it still has the old constraint (data, FK cascade and index are preserved).
  for (const t of [
    { name: 'message_attachments', fk: 'message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE', idx: `CREATE INDEX IF NOT EXISTS idx_msg_attach ON message_attachments(message_id)`, cols: 'id, message_id, kind, mime, bytes, byte_size, filename, created_at' },
    { name: 'chat_message_attachments', fk: 'chat_message_id INTEGER NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE', idx: `CREATE INDEX IF NOT EXISTS idx_chat_attach ON chat_message_attachments(chat_message_id)`, cols: 'id, chat_message_id, kind, mime, bytes, byte_size, filename, created_at' },
  ]) {
    try {
      const row = db.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name=?`).get(t.name);
      if (row && row.sql && /IN\s*\(\s*'image'\s*,\s*'video'\s*\)/.test(row.sql)) {
        db.exec(`CREATE TABLE ${t.name}__new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ${t.fk},
          kind TEXT NOT NULL,
          mime TEXT NOT NULL,
          bytes BLOB NOT NULL,
          byte_size INTEGER NOT NULL DEFAULT 0,
          filename TEXT,
          created_at TEXT DEFAULT (datetime('now'))
        );
        INSERT INTO ${t.name}__new (${t.cols}) SELECT ${t.cols} FROM ${t.name};
        DROP TABLE ${t.name};
        ALTER TABLE ${t.name}__new RENAME TO ${t.name};
        ${t.idx};`);
      }
    } catch (e) { console.error(`attachment kind migration (${t.name}) failed:`, e.message); }
  }

  // Time-off requests used to allow CHECK(kind IN ('vacation','sick')); relax it so staff
  // can request 'leave' (unpaid time off). SQLite can't ALTER a CHECK, so rebuild the table
  // when it still carries the old 2-value constraint (data + indexes preserved).
  try {
    const row = db.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='leave_requests'`).get();
    if (row && row.sql && /IN\s*\(\s*'vacation'\s*,\s*'sick'\s*\)/.test(row.sql)) {
      db.exec(`CREATE TABLE leave_requests__new (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id       INTEGER NOT NULL REFERENCES users(id),
        location_id   INTEGER REFERENCES locations(id),
        kind          TEXT NOT NULL CHECK(kind IN ('vacation','sick','leave')),
        start_date    TEXT NOT NULL,
        end_date      TEXT NOT NULL,
        all_day       INTEGER NOT NULL DEFAULT 1,
        hours         REAL,
        reason        TEXT,
        status        TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
        decided_by    INTEGER REFERENCES users(id),
        decided_at    TEXT,
        decision_note TEXT,
        created_at    TEXT DEFAULT (datetime('now'))
      );
      INSERT INTO leave_requests__new (id, user_id, location_id, kind, start_date, end_date, all_day, hours, reason, status, decided_by, decided_at, decision_note, created_at)
        SELECT id, user_id, location_id, kind, start_date, end_date, all_day, hours, reason, status, decided_by, decided_at, decision_note, created_at FROM leave_requests;
      DROP TABLE leave_requests;
      ALTER TABLE leave_requests__new RENAME TO leave_requests;
      CREATE INDEX IF NOT EXISTS idx_leave_req_status ON leave_requests(status, location_id);
      CREATE INDEX IF NOT EXISTS idx_leave_req_user ON leave_requests(user_id, created_at);`);
    }
  } catch (e) { console.error('leave_requests kind migration failed:', e.message); }

  // Note: existing rows get pay_minutes filled by a background chunked backfill
  // (startPayMinutesBackfill in lib/toastSync), not here — a 247k-row UPDATE would
  // block boot and risk the deploy health check.

  // Backfill a URL slug for every location that doesn't have one (used by the
  // per-location clock kiosk). Slugs are derived from the name and kept unique.
  try {
    const { slugify } = require('../lib/slug');
    const locs = db.prepare(`SELECT id, name, slug FROM locations`).all();
    const taken = new Set(locs.map(l => (l.slug || '').toLowerCase()).filter(Boolean));
    const setSlug = db.prepare(`UPDATE locations SET slug=? WHERE id=?`);
    for (const l of locs) {
      if (l.slug) continue;
      let base = slugify(l.name) || ('loc-' + l.id), s = base, n = 2;
      while (taken.has(s.toLowerCase())) s = `${base}-${n++}`;
      taken.add(s.toLowerCase());
      setSlug.run(s, l.id);
    }
  } catch { /* locations table not ready */ }

  // Phone is now the login credential. Backfill a unique 10-digit login phone for
  // every account created before this existed, so no one is locked out. The named
  // demo accounts keep the fixed numbers documented in the handbook (so already-seeded
  // production matches the docs); everyone else gets a deterministic 408-<id> number
  // they can change later in the staff editor. A unique index then enforces one
  // account per phone. All updates are guarded on an empty phone, so a real edit is
  // never overwritten.
  try {
    const setPhone = db.prepare(`UPDATE users SET phone=? WHERE email=? AND (phone IS NULL OR phone='')`);
    const named = {
      'harry@phohanoi.com': '4084830030', 'admin@phohanoi.com': '4085550001',
      'support@phohanoi.com': '4085550002', 'employee@phohanoi.com': '4085550003',
      'gm@phohanoi.com': '4085550004', 'analyst@phohanoi.com': '4085550005',
      'driver@phohanoi.com': '4085550006', 'server@phohanoi.com': '4085550007',
      'server2@phohanoi.com': '4085550008', 'server3@phohanoi.com': '4085550009',
      'host@phohanoi.com': '4085550010', 'chef@phohanoi.com': '4085550011',
    };
    for (let i = 1; i <= 10; i++) named[`manager${i}@phohanoi.com`] = `40855501${String(i).padStart(2, '0')}`;
    for (let i = 1; i <= 10; i++) named[`host${i}@phohanoi.com`] = `40855502${String(i).padStart(2, '0')}`;
    for (const [email, phone] of Object.entries(named)) { try { setPhone.run(phone, email); } catch { /* number already taken by a real edit */ } }
    // Everyone else: a deterministic unique number from their id.
    db.exec(`UPDATE users SET phone = '408' || substr('0000000' || id, -7) WHERE phone IS NULL OR phone=''`);
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_phone ON users(phone)`);
  } catch { /* users table not present yet */ }

  // Day-task proof photos: rebuild the old one-per-task table (task_id was the
  // PRIMARY KEY) into a many-per-task table with its own autoincrement id, so
  // staff can attach several images. Runs once — detected by the absence of an
  // `id` column — and copies every existing photo across before dropping the old
  // table. Wrapped in a transaction so a failure leaves the original intact.
  try {
    const cols = db.prepare(`PRAGMA table_info('task_photos')`).all();
    if (cols.length && !cols.some(c => c.name === 'id')) {
      db.exec('BEGIN');
      try {
        db.exec(`
          CREATE TABLE task_photos_new (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            task_id     INTEGER NOT NULL REFERENCES task_assignments(id) ON DELETE CASCADE,
            mime        TEXT NOT NULL,
            bytes       BLOB NOT NULL,
            byte_size   INTEGER NOT NULL DEFAULT 0,
            uploaded_by INTEGER REFERENCES users(id),
            uploaded_at TEXT DEFAULT (datetime('now'))
          );
          INSERT INTO task_photos_new (task_id, mime, bytes, byte_size, uploaded_by, uploaded_at)
            SELECT task_id, mime, bytes, byte_size, uploaded_by, uploaded_at FROM task_photos;
          DROP TABLE task_photos;
          ALTER TABLE task_photos_new RENAME TO task_photos;
          CREATE INDEX IF NOT EXISTS idx_task_photos_task ON task_photos(task_id);`);
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    }
  } catch { /* task_photos not present yet, or already rebuilt */ }

  // Existing messages become the root of their own thread.
  try { db.exec(`UPDATE messages SET thread_id = id WHERE thread_id IS NULL`); } catch { /* messages table not present yet */ }

  // Give every user a login employee code: reuse their HR profile code if present,
  // otherwise generate a stable one from their id (E0001, E0002, …).
  try {
    db.exec(`UPDATE users SET employee_code = (SELECT sp.employee_code FROM staff_profiles sp WHERE sp.user_id = users.id)
             WHERE (employee_code IS NULL OR employee_code = '')
               AND EXISTS (SELECT 1 FROM staff_profiles sp WHERE sp.user_id = users.id AND sp.employee_code IS NOT NULL AND sp.employee_code <> '')`);
    db.exec(`UPDATE users SET employee_code = 'E' || substr('0000' || id, -4) WHERE employee_code IS NULL OR employee_code = ''`);
  } catch { /* staff_profiles not present yet */ }

  // Backfill per-location task lists for databases created before location_tasks
  // existed: if there are specific tasks but no memberships yet, enable every active
  // specific task at every active location (preserves the prior "all tasks show
  // everywhere" behavior). Fresh seeds set memberships explicitly, so this is a no-op there.
  try {
    const hasMembership = db.prepare(`SELECT 1 FROM location_tasks LIMIT 1`).get();
    const hasSpecific = db.prepare(`SELECT 1 FROM jobs WHERE kind='specific' AND is_active=1 LIMIT 1`).get();
    if (!hasMembership && hasSpecific) {
      db.exec(`INSERT OR IGNORE INTO location_tasks (location_id, job_id)
               SELECT l.id, j.id FROM locations l CROSS JOIN jobs j
               WHERE j.kind='specific' AND j.is_active=1 AND l.is_active=1`);
    }
  } catch { /* location_tasks not present yet */ }
}

module.exports = { migrate };

if (require.main === module) {
  migrate();
  console.log('Schema ready.');
}
