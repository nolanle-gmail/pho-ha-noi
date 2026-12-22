// End-to-end smoke test for the inventory API. Starts the app on a test port
// and exercises the main flows. Run: node tests/smoke.js
process.env.DB_PATH = process.env.DB_PATH || require('path').join(__dirname, '..', 'db', 'phohanoi_management.db');
// Exercise the clock-in prior-hours reminder (off by default during staff training).
process.env.HOURS_SIGNOFF_REMINDER = process.env.HOURS_SIGNOFF_REMINDER || '1';
const app = require('../server');

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + '  ' + detail); }
};

(async () => {
  const server = app.listen(4099);
  const base = 'http://localhost:4099';
  const H = (t) => ({ 'Content-Type': 'application/json', Authorization: 'Bearer ' + t });
  const j = (r) => r.json();

  try {
    // Login — by phone number (formatted input is accepted and normalized).
    let r = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '(408) 483-0030', password: 'Harry123!' }) });
    check('owner login by phone (formatted)', r.status === 200);
    const { token } = await j(r);
    check('got token', !!token);

    r = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '4084830030', password: 'wrong' }) });
    check('bad password rejected', r.status === 401);
    r = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '408', password: 'Harry123!' }) });
    check('non-10-digit phone rejected (400)', r.status === 400, 'status=' + r.status);
    r = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'harry@phohanoi.com', password: 'Harry123!' }) });
    check('email login no longer works (400)', r.status === 400, 'status=' + r.status);

    // Locations
    const locs = await j(await fetch(base + '/api/inventory/locations', { headers: H(token) }));
    check('ten locations', locs.length === 10, JSON.stringify(locs.length));
    // Resolve by name — /locations returns alphabetical order, not seed order.
    const byName = Object.fromEntries(locs.map(l => [l.name, l.id]));
    const loc1 = byName['Pho Ha Noi — San Jose'];    // full stock, has manager1
    const loc2 = byName['Pho Ha Noi — Milpitas'];     // seeded below-min items

    // Dashboard
    const dash = await j(await fetch(base + `/api/inventory/dashboard?location_id=${loc1}`, { headers: H(token) }));
    check('dashboard totals', dash.item_count >= 48 && dash.total_value > 0, JSON.stringify(dash));

    // Stock levels
    const stock = await j(await fetch(base + `/api/inventory/?location_id=${loc1}`, { headers: H(token) }));
    check('stock list', stock.length >= 48);
    const beef = stock.find(s => s.item_name === 'Beef Brisket');
    check('has Beef Brisket', !!beef);

    // Create a new item
    r = await fetch(base + '/api/inventory/', { method: 'POST', headers: H(token),
      body: JSON.stringify({ location_id: loc1, item_name: 'Test Chili Oil', category: 'Pantry', unit: 'bottle', quantity: 10, min_quantity: 4, par_level: 20, unit_cost: 3.5 }) });
    check('create item', r.status === 200, await r.text());

    // ── Scan-to-receive: same GTIN + same weight + same label date warns before adding ──
    // Uses GS1 (11) PRODUCTION date (what the real meat/case labels carry), not (13) pack date.
    const sbScan = '(01)94000000000017(3202)004294(11)260818'; // 42.94 lb · prod 2026-08-18 · no serial
    r = await fetch(base + '/api/inventory/barcode/create', { method: 'POST', headers: H(token),
      body: JSON.stringify({ location_id: loc1, barcode: sbScan, item_name: 'Smoke SameBox Beef', category: 'Protein', unit: 'lb', is_catch_weight: true }) });
    check('scan-create a catch-weight item (opening weight)', r.status === 200, await r.text());
    const sb1 = await j(await fetch(base + '/api/inventory/barcode/receive', { method: 'POST', headers: H(token), body: JSON.stringify({ location_id: loc1, code: sbScan }) }));
    check('re-scan same weight + (11) prod date warns (same_box)', sb1.duplicate === true && sb1.kind === 'same_box', JSON.stringify(sb1).slice(0, 90));
    const sb2 = await j(await fetch(base + '/api/inventory/barcode/receive', { method: 'POST', headers: H(token), body: JSON.stringify({ location_id: loc1, code: sbScan, confirm: true }) }));
    check('confirm adds the same box', sb2.success === true && sb2.added > 0, JSON.stringify(sb2).slice(0, 90));
    const sb3 = await j(await fetch(base + '/api/inventory/barcode/receive', { method: 'POST', headers: H(token), body: JSON.stringify({ location_id: loc1, code: '(01)94000000000017(3202)005000(11)260818' }) }));
    check('a different weight is not flagged as the same box', sb3.success === true && sb3.added > 0, JSON.stringify(sb3).slice(0, 90));
    // A label that DOES carry a serial must still warn on a weight+date match (the serial here is not
    // on hand, but the same weight+date is) — the weight+date check runs regardless of serial.
    const sb4 = await j(await fetch(base + '/api/inventory/barcode/receive', { method: 'POST', headers: H(token), body: JSON.stringify({ location_id: loc1, code: '(01)94000000000017(3202)004294(11)260818(21)SMOKESER1' }) }));
    check('serialed label still warns on same weight + date (same_box)', sb4.duplicate === true && sb4.kind === 'same_box', JSON.stringify(sb4).slice(0, 90));

    // ── Per-purchase cost layers (true cost per receive, editable, FIFO COGS) ──────────────────
    // Flank bought 3 times at moving market prices: each receive is its own cost layer (lot).
    const flGtin = '95000000000011';
    await fetch(base + '/api/inventory/barcode/create', { method: 'POST', headers: H(token),
      body: JSON.stringify({ location_id: loc1, barcode: `(01)${flGtin}`, item_name: 'Smoke Flank Cost', category: 'Protein', unit: 'lb', is_catch_weight: true }) });
    const flRes = await j(await fetch(base + `/api/inventory/barcode/resolve/${encodeURIComponent('(01)' + flGtin)}?location_id=${loc1}`, { headers: H(token) }));
    const flId = flRes.item && flRes.item.id;
    // Three receives, distinct weights (so no same-box warning) and distinct unit costs.
    const recv = async (w, cost) => j(await fetch(base + '/api/inventory/barcode/receive', { method: 'POST', headers: H(token),
      body: JSON.stringify({ location_id: loc1, code: `(01)${flGtin}(3202)${w}`, unit_cost: cost }) }));
    const fl1 = await recv('002000', 5.20);   // 20.00 lb @ $5.20
    const fl2 = await recv('002001', 5.40);   // 20.01 lb @ $5.40
    const fl3 = await recv('002002', 6.00);   // 20.02 lb @ $6.00
    check('each receive records the price paid', fl1.unit_cost === 5.2 && fl2.unit_cost === 5.4 && fl3.unit_cost === 6, JSON.stringify([fl1.unit_cost, fl2.unit_cost, fl3.unit_cost]));
    check('latest purchase becomes the item current cost', fl3.item && fl3.item.unit_cost === 6, JSON.stringify(fl3.item && fl3.item.unit_cost));
    const ch = await j(await fetch(base + `/api/inventory/${flId}/cost-history`, { headers: H(token) }));
    check('cost history lists one layer per purchase', ch.totals.purchases === 3 && ch.lots.length === 3, JSON.stringify(ch.totals));
    check('cost history values the layers at their own cost', Math.abs(ch.totals.on_hand_value - (20 * 5.2 + 20.01 * 5.4 + 20.02 * 6)) < 0.05, JSON.stringify(ch.totals));
    // Edit the OLDEST layer's cost (the real invoice came in later): 5.20 → 5.25.
    const oldest = ch.lots[ch.lots.length - 1];   // lots are newest-first
    const edit = await j(await fetch(base + `/api/inventory/lots/${oldest.id}/cost`, { method: 'PATCH', headers: H(token), body: JSON.stringify({ unit_cost: 5.25 }) }));
    check('a purchase cost can be corrected later', edit.success === true && edit.unit_cost === 5.25, JSON.stringify(edit));
    const ch2 = await j(await fetch(base + `/api/inventory/${flId}/cost-history`, { headers: H(token) }));
    const oldest2 = ch2.lots.find(l => l.id === oldest.id);
    check('edited cost is reflected in the history', oldest2 && oldest2.unit_cost === 5.25, JSON.stringify(oldest2 && oldest2.unit_cost));
    check('editing an older layer does NOT change current cost', ch2.item.unit_cost === 6, JSON.stringify(ch2.item.unit_cost));
    // Use 25 lb → FIFO draws the oldest layer first: 20 @ $5.25 + 5 @ $5.40 = $132.00 COGS.
    const use = await j(await fetch(base + '/api/inventory/barcode/use', { method: 'POST', headers: H(token),
      body: JSON.stringify({ location_id: loc1, code: `(01)${flGtin}`, weight: 25, reason: 'smoke prep' }) }));
    check('FIFO use reports true COGS at each layer cost', use.success === true && Math.abs(use.cogs - (20 * 5.25 + 5 * 5.40)) < 0.05, JSON.stringify(use.cogs));
    // The same per-purchase ledger is reachable from the standalone kiosk (employee-code auth,
    // location-scoped). San Jose = loc1; owner code E0001 sees all locations.
    const kH = { 'Content-Type': 'application/json' };
    const kch = await j(await fetch(base + '/api/scannerkiosk/kiosk/san-jose/cost-history', { method: 'POST', headers: kH, body: JSON.stringify({ employee_code: 'E0001', item_id: flId }) }));
    check('kiosk cost history returns the purchase layers', kch.ok === true && kch.totals.purchases === 3, JSON.stringify(kch.totals || kch));
    const kedit = await j(await fetch(base + '/api/scannerkiosk/kiosk/san-jose/lot-cost', { method: 'POST', headers: kH, body: JSON.stringify({ employee_code: 'E0001', lot_id: oldest.id, unit_cost: 5.30 }) }));
    check('kiosk can correct a purchase cost', kedit.ok === true && kedit.unit_cost === 5.30, JSON.stringify(kedit));
    const kch2 = await j(await fetch(base + '/api/scannerkiosk/kiosk/san-jose/cost-history', { method: 'POST', headers: kH, body: JSON.stringify({ employee_code: 'E0001', item_id: flId }) }));
    check('kiosk cost edit persisted', (kch2.lots.find(l => l.id === oldest.id) || {}).unit_cost === 5.30, JSON.stringify((kch2.lots.find(l => l.id === oldest.id) || {}).unit_cost));
    const kchOther = await j(await fetch(base + '/api/scannerkiosk/kiosk/milpitas/cost-history', { method: 'POST', headers: kH, body: JSON.stringify({ employee_code: 'E0001', item_id: flId }) }));
    check('kiosk refuses an item from another location', kchOther.ok !== true, JSON.stringify(kchOther).slice(0, 60));

    // Stock "Unit cost" = TOTAL value of the on-hand lots, all-or-nothing if any lot is unpriced.
    const lvGtin = '95000000000035';
    await fetch(base + '/api/inventory/barcode/create', { method: 'POST', headers: H(token), body: JSON.stringify({ location_id: loc1, barcode: `(01)${lvGtin}`, item_name: 'Smoke LotValue', category: 'Pantry', unit: 'ea', unit_cost: 0 }) });
    const lvRecv = async (qty, cost) => j(await fetch(base + '/api/inventory/barcode/receive', { method: 'POST', headers: H(token), body: JSON.stringify(Object.assign({ location_id: loc1, code: `(01)${lvGtin}`, quantity: qty }, cost == null ? {} : { unit_cost: cost })) }));
    await lvRecv(10, 2.00); await lvRecv(5, 3.00);
    const lvId = (await j(await fetch(base + `/api/inventory/barcode/resolve/${encodeURIComponent('(01)' + lvGtin)}?location_id=${loc1}`, { headers: H(token) }))).item.id;
    const lvRow = async () => (await j(await fetch(base + `/api/inventory/?location_id=${loc1}`, { headers: H(token) }))).find(i => i.id === lvId);
    check('Stock unit cost = total value of the priced lots', Math.abs((await lvRow()).lots_value - (10 * 2 + 5 * 3)) < 0.005, JSON.stringify((await lvRow()).lots_value));
    await lvRecv(4, 0);   // a lot with no price
    check('one unpriced lot drops Stock unit cost to $0 (all-or-nothing)', (await lvRow()).lots_value === 0, JSON.stringify((await lvRow()).lots_value));
    const lvHist = await j(await fetch(base + `/api/inventory/${lvId}/cost-history`, { headers: H(token) }));
    const lvUnpriced = lvHist.lots.find(l => l.remaining > 0 && (!l.unit_cost || l.unit_cost <= 0));
    await fetch(base + `/api/inventory/lots/${lvUnpriced.id}/cost`, { method: 'PATCH', headers: H(token), body: JSON.stringify({ unit_cost: 1.50 }) });
    check('pricing the last lot restores the total', Math.abs((await lvRow()).lots_value - (10 * 2 + 5 * 3 + 4 * 1.5)) < 0.005, JSON.stringify((await lvRow()).lots_value));

    // Receive by item_id (adds a lot)
    r = await fetch(base + '/api/inventory/receive', { method: 'POST', headers: H(token),
      body: JSON.stringify({ item_id: beef.id, quantity: 20, expiry_date: '2030-01-01', lot_code: 'SMOKE1' }) });
    check('receive stock', r.status === 200, await r.text());

    // Waste
    r = await fetch(base + '/api/inventory/waste', { method: 'POST', headers: H(token),
      body: JSON.stringify({ item_id: beef.id, quantity: 2, reason: 'trim loss' }) });
    check('log waste', r.status === 200, await r.text());

    // Cycle count
    r = await fetch(base + '/api/inventory/count', { method: 'POST', headers: H(token),
      body: JSON.stringify({ item_id: beef.id, counted_quantity: 100 }) });
    const cc = await j(r);
    check('cycle count variance', r.status === 200 && 'variance' in cc, JSON.stringify(cc));

    // Vendors
    const vendors = await j(await fetch(base + '/api/inventory/vendors', { headers: H(token) }));
    check('vendors seeded', vendors.length >= 4);

    // Reorder suggestions (loc2 has forced-low items)
    const sugg = await j(await fetch(base + `/api/inventory/reorder-suggestions?location_id=${loc2}`, { headers: H(token) }));
    check('reorder suggestions', Array.isArray(sugg) && sugg.length >= 1, JSON.stringify(sugg.length));

    // Create PO from suggestions
    r = await fetch(base + '/api/inventory/reorder/create', { method: 'POST', headers: H(token),
      body: JSON.stringify({ location_id: loc2, items: sugg.slice(0, 2).map(s => ({ item_id: s.id, quantity: s.suggested_qty })) }) });
    check('create reorder PO', r.status === 200, await r.text());

    // Supply orders list + receive one
    const orders = await j(await fetch(base + `/api/inventory/supply-orders?location_id=${loc2}`, { headers: H(token) }));
    check('supply orders exist', orders.length >= 1);
    const pending = orders.find(o => o.status === 'pending');
    if (pending) {
      r = await fetch(base + `/api/inventory/order/${pending.id}`, { method: 'PUT', headers: H(token), body: JSON.stringify({ status: 'received' }) });
      check('receive PO -> stock', r.status === 200, await r.text());
    } else check('receive PO -> stock', false, 'no pending order');

    // Direct transfer loc1 -> loc2
    r = await fetch(base + '/api/inventory/transfer', { method: 'POST', headers: H(token),
      body: JSON.stringify({ item_id: beef.id, from_location_id: loc1, to_location_id: loc2, quantity: 5 }) });
    check('direct transfer', r.status === 200, await r.text());

    // Transactions ledger
    const txns = await j(await fetch(base + `/api/inventory/transactions?location_id=${loc1}`, { headers: H(token) }));
    check('transaction ledger', txns.length >= 3);

    // Lots + expiring
    const lots = await j(await fetch(base + `/api/inventory/lots?location_id=${loc1}`, { headers: H(token) }));
    check('active lots', lots.length >= 1);
    const exp = await j(await fetch(base + `/api/inventory/expiring?location_id=${loc1}&days=7`, { headers: H(token) }));
    check('expiring view', 'expired' in exp && Array.isArray(exp.lots), JSON.stringify(Object.keys(exp)));
    check('has expired lot', exp.expired >= 1, 'expired=' + exp.expired);

    // Discard the expired lot
    const expiredLot = exp.lots.find(l => l.days_left < 0);
    if (expiredLot) {
      r = await fetch(base + `/api/inventory/lots/${expiredLot.id}/discard`, { method: 'POST', headers: H(token), body: JSON.stringify({ reason: 'expired' }) });
      check('discard expired lot', r.status === 200, await r.text());
    } else check('discard expired lot', false, 'no expired lot found');

    // Valuation
    const val = await j(await fetch(base + `/api/inventory/valuation?location_id=${loc1}`, { headers: H(token) }));
    check('valuation + COGS', val.total_value > 0 && Array.isArray(val.by_category), JSON.stringify(val).slice(0, 80));

    // Warehouse view
    const wh = await j(await fetch(base + '/api/inventory/warehouse', { headers: H(token) }));
    check('warehouse view', wh.locations.length === 10 && wh.items.length >= 48, 'locs=' + wh.locations.length);

    // ── Glossary: descriptions/notes, edit, delete ─────────────
    const glossary = await j(await fetch(base + `/api/inventory/?location_id=${loc1}`, { headers: H(token) }));
    check('glossary items have descriptions', glossary.some(i => i.description), 'no descriptions');
    const fish = glossary.find(i => i.item_name === 'Fish Sauce');
    check('item carries notes', fish && !!fish.notes, JSON.stringify(fish && fish.notes));

    r = await fetch(base + '/api/inventory/' + fish.id, { method: 'PUT', headers: H(token), body: JSON.stringify({ description: 'Updated desc', notes: 'Updated note' }) });
    check('edit item desc/notes', r.status === 200, await r.text());
    const after = (await j(await fetch(base + `/api/inventory/?location_id=${loc1}`, { headers: H(token) }))).find(i => i.id === fish.id);
    check('desc/notes persisted', after.description === 'Updated desc' && after.notes === 'Updated note', JSON.stringify(after.description));

    // Soft-delete: create a throwaway item then remove it
    const tmp = await j(await fetch(base + '/api/inventory/', { method: 'POST', headers: H(token), body: JSON.stringify({ location_id: loc1, item_name: 'Delete Me', category: 'Other', unit: 'each' }) }));
    r = await fetch(base + '/api/inventory/' + tmp.id, { method: 'DELETE', headers: H(token) });
    check('remove item (soft delete)', r.status === 200, await r.text());
    const stillThere = (await j(await fetch(base + `/api/inventory/?location_id=${loc1}`, { headers: H(token) }))).some(i => i.id === tmp.id);
    check('removed item hidden from glossary', !stillThere);

    // ── Order from an item (as from stock/glossary) ────────────
    r = await fetch(base + '/api/inventory/order', { method: 'POST', headers: H(token), body: JSON.stringify({ location_id: loc1, item_id: beef.id, quantity: 40, vendor_id: vendors[0].id, notes: 'from stock hover' }) });
    check('create order for existing item', r.status === 200, await r.text());

    // Order with a brand-new item (create item then order)
    const newItem = await j(await fetch(base + '/api/inventory/', { method: 'POST', headers: H(token), body: JSON.stringify({ location_id: loc1, item_name: 'Chili Oil', category: 'Pantry', unit: 'bottle', unit_cost: 3.5, quantity: 0, min_quantity: 0 }) }));
    r = await fetch(base + '/api/inventory/order', { method: 'POST', headers: H(token), body: JSON.stringify({ location_id: loc1, item_id: newItem.id, quantity: 24 }) });
    check('order a newly-added item', r.status === 200, await r.text());

    // ── Audit: who did what ────────────────────────────────────
    const audit = await j(await fetch(base + '/api/inventory/audit', { headers: H(token) }));
    check('audit log populated', Array.isArray(audit) && audit.length >= 5, 'len=' + (audit && audit.length));
    check('audit records order_create', audit.some(a => a.action === 'order_create'), 'no order_create');
    check('audit records the actor', audit.every(a => 'user_name' in a) && audit.some(a => a.user_name === 'Harry Nguyen'), 'no user_name');
    check('audit records receive', audit.some(a => a.action === 'stock_received'), 'no stock_received');
    check('audit records transfer', audit.some(a => a.action === 'transfer'), 'no transfer');

    // ── Menu & Recipes module (per-location; seeded at San Jose = loc1) ─────────
    const cats = await j(await fetch(base + `/api/menu/categories?location_id=${loc1}`, { headers: H(token) }));
    check('menu categories seeded', cats.length >= 4, 'len=' + cats.length);
    const menuItems = await j(await fetch(base + `/api/menu/items?location_id=${loc1}`, { headers: H(token) }));
    check('menu items seeded', menuItems.length >= 8, 'len=' + menuItems.length);
    const pho = menuItems.find(m => m.name.includes('Đặc Biệt')) || menuItems[0];
    check('menu item has recipe cost + food %', pho.recipe_cost > 0 && pho.food_cost_pct > 0, JSON.stringify({ c: pho.recipe_cost, p: pho.food_cost_pct }));
    // A location with no menu yet returns an empty list (independent per-location menus).
    const emptyMenu = await j(await fetch(base + `/api/menu/items?location_id=${loc2}`, { headers: H(token) }));
    check('other location starts with empty menu', Array.isArray(emptyMenu) && emptyMenu.length === 0, 'len=' + (emptyMenu && emptyMenu.length));

    const ings = await j(await fetch(base + `/api/menu/ingredients?location_id=${loc1}`, { headers: H(token) }));
    check('ingredient picker from inventory', Array.isArray(ings) && ings.length >= 40, 'len=' + (ings && ings.length));

    const recipe = await j(await fetch(base + `/api/menu/items/${pho.id}/recipe`, { headers: H(token) }));
    check('recipe returns ingredients + cost', recipe.ingredients.length >= 3 && recipe.recipe_cost > 0, JSON.stringify(recipe.recipe_cost));

    // Create an item, set a recipe, verify costing reflects it
    const created = await j(await fetch(base + '/api/menu/items', { method: 'POST', headers: H(token),
      body: JSON.stringify({ location_id: loc1, category_id: cats[0].id, name: 'Test Bowl', price: 10 }) }));
    r = await fetch(base + `/api/menu/items/${created.id}/recipe`, { method: 'PUT', headers: H(token),
      body: JSON.stringify({ ingredients: [{ item_name: 'Rice Noodles (bánh phở)', quantity: 0.5 }, { item_name: 'Beef Brisket', quantity: 0.3 }] }) });
    check('set recipe', r.status === 200, await r.text());
    const rc = await j(await fetch(base + `/api/menu/items/${created.id}/recipe`, { headers: H(token) }));
    check('recipe cost computed from inventory', rc.recipe_cost > 0 && rc.ingredients.length === 2, JSON.stringify(rc.recipe_cost));

    const costing = await j(await fetch(base + `/api/menu/costing?location_id=${loc1}`, { headers: H(token) }));
    check('costing report', costing.items.length >= 8 && costing.avg_food_cost_pct > 0, JSON.stringify(costing.avg_food_cost_pct));

    // RBAC: employee cannot access menu module (owner/admin/manager only)
    const emp = await j(await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '4085550003', password: 'Employee123!' }) }));
    r = await fetch(base + `/api/menu/items?location_id=${loc1}`, { headers: H(emp.token) });
    check('employee BLOCKED from menu (403)', r.status === 403, 'status=' + r.status);

    // RBAC: manager sees only their location
    const mgr = await j(await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '4085550101', password: 'Manager123!' }) }));
    r = await fetch(base + '/api/inventory/', { headers: H(mgr.token) });
    const mgrStock = await j(r);
    check('manager sees only their location', mgrStock.every(s => s.location_id === loc1), 'mixed locations');
    // manager CAN access the menu module
    r = await fetch(base + `/api/menu/items?location_id=${loc1}`, { headers: H(mgr.token) });
    check('manager can access menu (200)', r.status === 200, 'status=' + r.status);

    // ── Staff management ───────────────────────────────────────
    const staffList = await j(await fetch(base + '/api/staff', { headers: H(token) }));
    check('staff list exposes employee codes', Array.isArray(staffList) && staffList.length > 0 && staffList.every(s => 'employee_code' in s) && staffList.some(s => s.employee_code), JSON.stringify((staffList[0] || {}).employee_code));
    const newStaff = await j(await fetch(base + '/api/staff', { method: 'POST', headers: H(token),
      body: JSON.stringify({ name: 'Test Support', phone: '(510) 555-0001', email: 'teststaff@phohanoi.com', password: 'TestPass123!', role: 'support', location_id: loc1 }) }));
    check('create staff account (phone mandatory)', newStaff.success === true && !!newStaff.id, JSON.stringify(newStaff));
    r = await fetch(base + '/api/staff', { method: 'POST', headers: H(token),
      body: JSON.stringify({ name: 'NoPhone', email: 'nophone@phohanoi.com', password: 'TestPass123!', role: 'support', location_id: loc1 }) });
    check('staff without phone rejected (400)', r.status === 400, 'status=' + r.status);
    r = await fetch(base + '/api/staff', { method: 'POST', headers: H(token),
      body: JSON.stringify({ name: 'BadPhone', phone: '12345', email: 'badphone@phohanoi.com', password: 'TestPass123!', role: 'support', location_id: loc1 }) });
    check('staff with non-10-digit phone rejected (400)', r.status === 400, 'status=' + r.status);
    r = await fetch(base + '/api/staff', { method: 'POST', headers: H(token),
      body: JSON.stringify({ name: 'DupPhone', phone: '5105550001', email: 'dupphone@phohanoi.com', password: 'TestPass123!', role: 'support', location_id: loc1 }) });
    check('duplicate phone rejected (409)', r.status === 409, 'status=' + r.status);
    r = await fetch(base + '/api/staff', { method: 'POST', headers: H(token),
      body: JSON.stringify({ name: 'Dup', phone: '5105550002', email: 'teststaff@phohanoi.com', password: 'TestPass123!', role: 'employee', location_id: loc1 }) });
    check('duplicate email rejected (409)', r.status === 409, 'status=' + r.status);
    r = await fetch(base + '/api/staff', { method: 'POST', headers: H(token),
      body: JSON.stringify({ name: 'NoLoc', phone: '5105550003', email: 'noloc@phohanoi.com', password: 'TestPass123!', role: 'employee' }) });
    check('non-admin role requires location (400)', r.status === 400, 'status=' + r.status);
    // Email is optional now — creating without one succeeds (placeholder identity generated).
    const noEmail = await j(await fetch(base + '/api/staff', { method: 'POST', headers: H(token),
      body: JSON.stringify({ name: 'No Email', phone: '5105550009', password: 'TestPass123!', role: 'support', location_id: loc1 }) }));
    check('create staff without email (optional)', noEmail.success === true && !!noEmail.id, JSON.stringify(noEmail));

    r = await fetch(base + `/api/staff/${newStaff.id}`, { method: 'PUT', headers: H(token), body: JSON.stringify({ name: 'Renamed Support', role: 'manager', location_id: loc1 }) });
    check('edit staff (name + role)', r.status === 200, await r.text());
    r = await fetch(base + `/api/staff/${newStaff.id}/reset-password`, { method: 'POST', headers: H(token), body: JSON.stringify({ new_password: 'ResetPass123!' }) });
    check('reset staff password', r.status === 200);
    const relog = await j(await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone: '5105550001', password: 'ResetPass123!' }) }));
    check('login by phone with reset password', !!relog.token);

    // Deactivating a staffer cancels their UPCOMING shifts (past shifts stay for history).
    { const sadb = require('../db/database');
      const fut = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
      const past = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10);
      sadb.prepare("INSERT INTO shifts (user_id,location_id,shift_date,start_time,end_time,kind) VALUES (?,?,?,?,?, 'work')").run(newStaff.id, loc1, fut, '10:00', '14:00');
      sadb.prepare("INSERT INTO shifts (user_id,location_id,shift_date,start_time,end_time,kind) VALUES (?,?,?,?,?, 'work')").run(newStaff.id, loc1, past, '10:00', '14:00');
      r = await fetch(base + `/api/staff/${newStaff.id}`, { method: 'PUT', headers: H(token), body: JSON.stringify({ is_active: false }) });
      check('deactivate staff', r.status === 200);
      const futLeft = sadb.prepare("SELECT COUNT(*) c FROM shifts WHERE user_id=? AND shift_date>=?").get(newStaff.id, fut).c;
      const pastLeft = sadb.prepare("SELECT COUNT(*) c FROM shifts WHERE user_id=? AND shift_date=?").get(newStaff.id, past).c;
      check('deactivation removes upcoming shifts, keeps past ones', futLeft === 0 && pastLeft === 1, JSON.stringify({ futLeft, pastLeft }));
    }
    r = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone: '5105550001', password: 'ResetPass123!' }) });
    check('deactivated account cannot log in (401)', r.status === 401, 'status=' + r.status);

    const meId = (await j(await fetch(base + '/api/auth/me', { headers: H(token) }))).id;
    r = await fetch(base + `/api/staff/${meId}`, { method: 'PUT', headers: H(token), body: JSON.stringify({ is_active: false }) });
    check('cannot deactivate self (400)', r.status === 400, 'status=' + r.status);

    const adminTok = (await j(await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone: '4085550001', password: 'Admin123!' }) }))).token;
    r = await fetch(base + '/api/staff', { method: 'POST', headers: H(adminTok), body: JSON.stringify({ name: 'X', phone: '5105550005', email: 'x@phohanoi.com', password: 'Password123!', role: 'owner' }) });
    check('admin cannot create owner (403)', r.status === 403, 'status=' + r.status);
    r = await fetch(base + '/api/staff', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ name: 'Y', phone: '5105550006', email: 'y@phohanoi.com', password: 'Password123!', role: 'employee', location_id: loc1 }) });
    check('manager cannot manage staff (403)', r.status === 403, 'status=' + r.status);
    // Owner can change a staff member's login phone, and the new number then signs in.
    r = await fetch(base + `/api/staff/${noEmail.id}`, { method: 'PUT', headers: H(token), body: JSON.stringify({ phone: '(510) 555-0099' }) });
    check('owner updates staff login phone', r.status === 200, await r.text());
    const rephone = await j(await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone: '5105550099', password: 'TestPass123!' }) }));
    check('login works with updated phone', !!rephone.token);
    r = await fetch(base + '/api/staff', { headers: H(emp.token) });
    check('employee blocked from staff directory (403)', r.status === 403, 'status=' + r.status);

    // ── Scheduling: job catalog ────────────────────────────────
    const jobs = await j(await fetch(base + '/api/schedule/jobs?active=1', { headers: H(token) }));
    check('job catalog seeded', Array.isArray(jobs) && jobs.length >= 20, 'count=' + (jobs || []).length);
    const jobIds = jobs.slice(0, 2).map(x => x.id);
    const newJob = await j(await fetch(base + '/api/schedule/jobs', { method: 'POST', headers: H(token),
      body: JSON.stringify({ code: 'TST-99', name: 'Smoke Test Task', department: 'Facilities', complexity: 'low', est_minutes: 10 }) }));
    check('create job (owner)', newJob.success === true && !!newJob.id, JSON.stringify(newJob));
    r = await fetch(base + '/api/schedule/jobs', { method: 'POST', headers: H(token), body: JSON.stringify({ code: 'TST-99', name: 'Dup Code' }) });
    check('duplicate Job ID rejected (409)', r.status === 409, 'status=' + r.status);
    const mgrJob = await j(await fetch(base + '/api/schedule/jobs', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ name: 'Mgr Job', department: 'Front of House' }) }));
    check('manager can add a job', mgrJob.success === true && !!mgrJob.id, JSON.stringify(mgrJob));
    // A day task (specific) requires an estimate; a standard job does not.
    r = await fetch(base + '/api/schedule/jobs', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ name: 'No-Est Task', department: 'Facilities', kind: 'specific' }) });
    check('specific task without est rejected (400)', r.status === 400, 'status=' + r.status);
    const taskJob = await j(await fetch(base + '/api/schedule/jobs', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ code: 'TST-EST', name: 'Est Task', department: 'Facilities', kind: 'specific', est_minutes: 15 }) }));
    check('specific task with est accepted', taskJob.success === true && !!taskJob.id, JSON.stringify(taskJob));
    r = await fetch(base + '/api/schedule/jobs/' + taskJob.id, { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ est_minutes: '' }) });
    check('cannot clear est on a specific task (400)', r.status === 400, 'status=' + r.status);
    r = await fetch(base + '/api/schedule/jobs', { headers: H(emp.token) });
    check('employee blocked from job catalog (403)', r.status === 403, 'status=' + r.status);

    // ── Scheduling: weekly shifts ──────────────────────────────
    const wk = await j(await fetch(base + `/api/schedule/week?location_id=${loc1}`, { headers: H(mgr.token) }));
    check('manager gets weekly schedule', Array.isArray(wk.staff) && !!wk.week_start && wk.days.length === 7, JSON.stringify(wk).slice(0, 80));
    const schedStaff = wk.staff.find(s => s.role !== 'manager') || wk.staff[0];
    // Start this person's week from a clean slate so the break-cap checks are deterministic
    // regardless of the seed's random demo shifts. Use the owner token (scope = all) so
    // shifts at any location are removed — a leftover shift would change a day's total hours
    // and flip the ≤10h break cap. Re-fetch fresh so nothing is missed.
    {
      const fresh = await j(await fetch(base + `/api/schedule/week?location_id=${loc1}`, { headers: H(token) }));
      const seeded = ((fresh.staff || []).find(s => s.id === schedStaff.id) || {}).shifts || [];
      for (const os of seeded) await fetch(base + `/api/schedule/shifts/${os.id}`, { method: 'DELETE', headers: H(token) });
    }
    const shiftRes = await j(await fetch(base + '/api/schedule/shifts', { method: 'POST', headers: H(mgr.token),
      body: JSON.stringify({ user_id: schedStaff.id, location_id: loc1, shift_date: wk.days[1], start_time: '09:00', end_time: '17:00', job_ids: jobIds, breaks: [{ start_time: '12:00', label: 'Lunch' }] }) }));
    check('manager creates shift with jobs', shiftRes.success === true && !!shiftRes.id, JSON.stringify(shiftRes));
    const wk2 = await j(await fetch(base + `/api/schedule/week?location_id=${loc1}`, { headers: H(mgr.token) }));
    const savedShift = (wk2.staff.find(s => s.id === schedStaff.id) || {}).shifts.find(s => s.id === shiftRes.id);
    check('shift appears with assigned jobs', !!savedShift && savedShift.jobs.length === jobIds.length, JSON.stringify(savedShift || {}).slice(0, 80));
    check('schedule jobs carry est + description (for tooltips)', !!savedShift && savedShift.jobs.length > 0 && ('est_minutes' in savedShift.jobs[0]) && ('description' in savedShift.jobs[0]), JSON.stringify(savedShift && savedShift.jobs[0]));
    check('break is 10 min with auto end time', !!savedShift && savedShift.breaks.length === 1 && savedShift.breaks[0].start_time === '12:00' && savedShift.breaks[0].end_time === '12:10', JSON.stringify(savedShift && savedShift.breaks));
    const shortRes = await j(await fetch(base + '/api/schedule/shifts', { method: 'POST', headers: H(mgr.token),
      body: JSON.stringify({ user_id: schedStaff.id, location_id: loc1, shift_date: wk.days[2], start_time: '09:00', end_time: '11:00', breaks: [{ start_time: '10:00' }] }) }));
    const wk3 = await j(await fetch(base + `/api/schedule/week?location_id=${loc1}`, { headers: H(mgr.token) }));
    const shortShift = (wk3.staff.find(s => s.id === schedStaff.id) || {}).shifts.find(s => s.id === shortRes.id);
    check('no break allowed on a short (<3.5h) shift', !!shortShift && shortShift.breaks.length === 0, JSON.stringify(shortShift && shortShift.breaks));
    const capRes = await j(await fetch(base + '/api/schedule/shifts', { method: 'POST', headers: H(mgr.token),
      body: JSON.stringify({ user_id: schedStaff.id, location_id: loc1, shift_date: wk.days[5], start_time: '08:00', end_time: '16:00', breaks: [{ start_time: '09:00' }, { start_time: '10:30' }, { start_time: '13:00' }] }) }));
    const wk4 = await j(await fetch(base + `/api/schedule/week?location_id=${loc1}`, { headers: H(mgr.token) }));
    const capShift = (wk4.staff.find(s => s.id === schedStaff.id) || {}).shifts.find(s => s.id === capRes.id);
    check('day capped at 2 breaks (≤10h)', !!capShift && capShift.breaks.length === 2, 'count=' + (capShift && capShift.breaks.length));
    const longRes = await j(await fetch(base + '/api/schedule/shifts', { method: 'POST', headers: H(mgr.token),
      body: JSON.stringify({ user_id: schedStaff.id, location_id: loc1, shift_date: wk.days[6], start_time: '06:00', end_time: '18:00', breaks: [{ start_time: '08:00' }, { start_time: '10:00' }, { start_time: '12:00' }, { start_time: '14:00' }] }) }));
    const wk5 = await j(await fetch(base + `/api/schedule/week?location_id=${loc1}`, { headers: H(mgr.token) }));
    const longShift = (wk5.staff.find(s => s.id === schedStaff.id) || {}).shifts.find(s => s.id === longRes.id);
    check('over-10h day allows more than 2 breaks', !!longShift && longShift.breaks.length === 4, 'count=' + (longShift && longShift.breaks.length));
    // Split shift whose pieces are each < 3.5h but the DAY totals 6h+ → breaks unlock (2026-12-11).
    // John-Doe case: 3h morning + 3h afternoon = 6h → a break on each (eligibility is save-time, so
    // the second shift's break sticks once the day is already 6h, and re-saving the first adds its own).
    const amRes = await j(await fetch(base + '/api/schedule/shifts', { method: 'POST', headers: H(mgr.token),
      body: JSON.stringify({ user_id: schedStaff.id, location_id: loc1, shift_date: wk.days[3], start_time: '09:00', end_time: '12:00' }) }));
    const pmRes = await j(await fetch(base + '/api/schedule/shifts', { method: 'POST', headers: H(mgr.token),
      body: JSON.stringify({ user_id: schedStaff.id, location_id: loc1, shift_date: wk.days[3], start_time: '13:00', end_time: '16:00', breaks: [{ start_time: '14:00' }] }) }));
    let wkSplit = await j(await fetch(base + `/api/schedule/week?location_id=${loc1}`, { headers: H(mgr.token) }));
    const findShift = (w, id) => (w.staff.find(s => s.id === schedStaff.id) || {}).shifts.find(s => s.id === id);
    check('6h split day: break unlocks on a <3.5h shift', (findShift(wkSplit, pmRes.id) || {}).breaks?.length === 1, 'pm breaks=' + (findShift(wkSplit, pmRes.id) || {}).breaks?.length);
    await fetch(base + `/api/schedule/shifts/${amRes.id}`, { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ breaks: [{ start_time: '10:00' }] }) });
    wkSplit = await j(await fetch(base + `/api/schedule/week?location_id=${loc1}`, { headers: H(mgr.token) }));
    check('6h split day: both shifts can hold a break (2/day)',
      (findShift(wkSplit, amRes.id) || {}).breaks?.length === 1 && (findShift(wkSplit, pmRes.id) || {}).breaks?.length === 1,
      `am=${(findShift(wkSplit, amRes.id) || {}).breaks?.length} pm=${(findShift(wkSplit, pmRes.id) || {}).breaks?.length}`);
    // Clean up the split-day shifts so they don't skew later weekly totals.
    await fetch(base + `/api/schedule/shifts/${amRes.id}`, { method: 'DELETE', headers: H(mgr.token) });
    await fetch(base + `/api/schedule/shifts/${pmRes.id}`, { method: 'DELETE', headers: H(mgr.token) });
    r = await fetch(base + `/api/schedule/shifts/${shiftRes.id}`, { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ start_time: '08:00', job_ids: [jobIds[0]] }) });
    check('manager updates shift', r.status === 200, await r.text());
    // Per-shift colour override — saves, returns on the grid, and an invalid value falls back to default.
    await fetch(base + `/api/schedule/shifts/${shiftRes.id}`, { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ color: 'red' }) });
    let wkc = await j(await fetch(base + `/api/schedule/week?location_id=${loc1}`, { headers: H(mgr.token) }));
    let cShift = (wkc.staff.find(s => s.id === schedStaff.id) || {}).shifts.find(s => s.id === shiftRes.id);
    check('per-shift colour override saves + returns on the grid', !!cShift && cShift.color === 'red', JSON.stringify(cShift && cShift.color));
    await fetch(base + `/api/schedule/shifts/${shiftRes.id}`, { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ color: 'not-a-color' }) });
    wkc = await j(await fetch(base + `/api/schedule/week?location_id=${loc1}`, { headers: H(mgr.token) }));
    cShift = (wkc.staff.find(s => s.id === schedStaff.id) || {}).shifts.find(s => s.id === shiftRes.id);
    check('an invalid colour falls back to default (null)', !!cShift && !cShift.color, JSON.stringify(cShift && cShift.color));
    // Reassign a shift to a different staffer (assigned person became unavailable → pick a replacement).
    const schedStaff2 = wk.staff.find(s => s.id !== schedStaff.id);
    if (schedStaff2) {
      // Clear the replacement's shifts that day (any location) so the reassignment can't hit an overlap.
      const fr = await j(await fetch(base + `/api/schedule/week?location_id=${loc1}`, { headers: H(token) }));
      for (const os of ((fr.staff.find(s => s.id === schedStaff2.id) || {}).shifts || []).filter(s => s.shift_date === wk.days[1])) await fetch(base + `/api/schedule/shifts/${os.id}`, { method: 'DELETE', headers: H(token) });
      r = await fetch(base + `/api/schedule/shifts/${shiftRes.id}`, { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ user_id: schedStaff2.id }) });
      check('reassign a shift to a different staffer (200)', r.status === 200, await r.text());
      const wkr = await j(await fetch(base + `/api/schedule/week?location_id=${loc1}`, { headers: H(mgr.token) }));
      const movedTo = (wkr.staff.find(s => s.id === schedStaff2.id) || {}).shifts.find(s => s.id === shiftRes.id);
      const goneFrom = (wkr.staff.find(s => s.id === schedStaff.id) || {}).shifts.find(s => s.id === shiftRes.id);
      check('reassigned shift moves to the new staffer, off the old one', !!movedTo && !goneFrom, JSON.stringify({ moved: !!movedTo, gone: !goneFrom }));
      await fetch(base + `/api/schedule/shifts/${shiftRes.id}`, { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ user_id: schedStaff.id }) });  // back, for downstream
    }
    const ownerRow = (await j(await fetch(base + '/api/staff', { headers: H(token) }))).find(s => s.role === 'owner');
    if (ownerRow) {
      r = await fetch(base + `/api/schedule/shifts/${shiftRes.id}`, { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ user_id: ownerRow.id }) });
      check('reassign to a non-scheduled (all-location) role is rejected', r.status === 400 || r.status === 404, 'status=' + r.status);
    }
    r = await fetch(base + '/api/schedule/shifts', { method: 'POST', headers: H(mgr.token),
      body: JSON.stringify({ user_id: schedStaff.id, location_id: loc2, shift_date: wk.days[1], start_time: '09:00', end_time: '17:00' }) });
    check('manager cannot schedule another location (403)', r.status === 403, 'status=' + r.status);
    // Same-location overlap / duplicate prevention: schedStaff already has 08:00–17:00 at loc1 on days[1].
    r = await fetch(base + '/api/schedule/shifts', { method: 'POST', headers: H(mgr.token),
      body: JSON.stringify({ user_id: schedStaff.id, location_id: loc1, shift_date: wk.days[1], start_time: '10:00', end_time: '12:00' }) });
    check('same-location overlapping shift rejected (409)', r.status === 409, 'status=' + r.status);
    r = await fetch(base + '/api/schedule/shifts', { method: 'POST', headers: H(mgr.token),
      body: JSON.stringify({ user_id: schedStaff.id, location_id: loc1, shift_date: wk.days[1], start_time: '18:00', end_time: '20:00' }) });
    const splitOk = await j(r);
    check('non-overlapping split shift still allowed (200)', r.status === 200 && !!splitOk.id, 'status=' + r.status + ' ' + JSON.stringify(splitOk).slice(0, 60));
    if (splitOk && splitOk.id) await fetch(base + `/api/schedule/shifts/${splitOk.id}`, { method: 'DELETE', headers: H(mgr.token) });
    r = await fetch(base + `/api/schedule/week?location_id=${loc1}`, { headers: H(emp.token) });
    check('employee blocked from location schedule (403)', r.status === 403, 'status=' + r.status);
    const myWk = await j(await fetch(base + '/api/schedule/my-week', { headers: H(emp.token) }));
    check('employee sees own schedule (my-week)', Array.isArray(myWk.shifts) && !!myWk.week_start && myWk.days.length === 7, JSON.stringify(myWk).slice(0, 60));

    // ── Draft / Publish workflow ─────────────────────────────────────────────
    // A brand-new WORK shift is a DRAFT: the manager sees it (published=0) but staff don't,
    // until the location-week is published. Use `emp` on a far, empty future week so nothing
    // else that week interferes with the counts.
    {
      const far = new Date(wk.days[0] + 'T00:00:00'); far.setDate(far.getDate() + 56);  // +8 weeks, still a Saturday
      const farWk = far.toISOString().slice(0, 10);
      // Staff get an app message when a change touches a schedule they can SEE (a published
      // shift added/changed/removed), and NOTHING while the week is still a draft. Track the
      // recipient's unread count and assert the delta each step (robust to other traffic).
      const empUnreadN = async () => (await j(await fetch(base + '/api/messages/unread-count', { headers: H(emp.token) }))).count;
      const uBase = await empUnreadN();
      const dRes = await j(await fetch(base + '/api/schedule/shifts', { method: 'POST', headers: H(mgr.token),
        body: JSON.stringify({ user_id: emp.user.id, location_id: loc1, shift_date: farWk, start_time: '09:00', end_time: '17:00' }) }));
      check('draft: new shift created', !!dRes.id, JSON.stringify(dRes).slice(0, 60));
      check('notify: creating a DRAFT shift sends the staffer no message', (await empUnreadN()) === uBase, 'base=' + uBase);
      const mw1 = await j(await fetch(base + `/api/schedule/week?location_id=${loc1}&week=${farWk}`, { headers: H(mgr.token) }));
      const dShift = (mw1.staff.find(s => s.id === emp.user.id) || { shifts: [] }).shifts.find(s => s.id === dRes.id);
      check('draft: manager sees it as unpublished (published=0)', !!dShift && dShift.published === 0, JSON.stringify(dShift && { p: dShift.published }));
      check('draft: manager week reports unpublished_count=1', mw1.unpublished_count === 1, 'count=' + mw1.unpublished_count);
      const emBefore = await j(await fetch(base + `/api/schedule/my-week?week=${farWk}`, { headers: H(emp.token) }));
      check('draft: staff do NOT see the unpublished shift', !(emBefore.shifts || []).some(s => s.id === dRes.id), 'n=' + (emBefore.shifts || []).length);
      const forbid = await fetch(base + '/api/schedule/publish', { method: 'POST', headers: H(emp.token), body: JSON.stringify({ location_id: loc1, week: farWk }) });
      check('publish: a non-manager is blocked (403)', forbid.status === 403, 'status=' + forbid.status);
      const pub = await j(await fetch(base + '/api/schedule/publish', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, week: farWk }) }));
      check('publish: manager publishes the week', pub.success === true && pub.published === 1 && pub.staff === 1, JSON.stringify(pub));
      const emAfter = await j(await fetch(base + `/api/schedule/my-week?week=${farWk}`, { headers: H(emp.token) }));
      check('publish: staff now see the shift', (emAfter.shifts || []).some(s => s.id === dRes.id), 'n=' + (emAfter.shifts || []).length);
      // A manager's per-shift colour override carries through to what the staffer sees (/schedule/mine).
      await fetch(base + `/api/schedule/shifts/${dRes.id}`, { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ color: 'blue' }) });
      const mineSched = await j(await fetch(base + `/api/schedule/mine?kind=weekly&anchor=${farWk}`, { headers: H(emp.token) }));
      const mineShift = (mineSched.shifts || []).find(s => s.id === dRes.id);
      check('staff My Schedule carries the manager’s per-shift colour', !!mineShift && mineShift.color === 'blue', JSON.stringify(mineShift && mineShift.color));
      const mw2 = await j(await fetch(base + `/api/schedule/week?location_id=${loc1}&week=${farWk}`, { headers: H(mgr.token) }));
      check('publish: unpublished_count clears to 0, published_count=1', mw2.unpublished_count === 0 && mw2.published_count === 1, JSON.stringify({ u: mw2.unpublished_count, p: mw2.published_count }));
      // Editing a shift that is already PUBLISHED (staff can see it) messages the staffer.
      const uBeforeEdit = await empUnreadN();
      const edit = await fetch(base + `/api/schedule/shifts/${dRes.id}`, { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ start_time: '10:00', end_time: '17:00' }) });
      check('edit published shift ok', edit.status === 200, 'status=' + edit.status);
      check('notify: editing a PUBLISHED shift messages the staffer', (await empUnreadN()) === uBeforeEdit + 1, `${uBeforeEdit}`);
      // Deleting a PUBLISHED shift also messages them. Use a 2nd shift so the dRes
      // unpublish flow below is untouched; publish it first so it's visible.
      const d2 = await j(await fetch(base + '/api/schedule/shifts', { method: 'POST', headers: H(mgr.token),
        body: JSON.stringify({ user_id: emp.user.id, location_id: loc1, shift_date: farWk, start_time: '18:00', end_time: '21:00' }) }));
      await fetch(base + '/api/schedule/publish', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, week: farWk }) });
      const uBeforeDel = await empUnreadN();
      await fetch(base + `/api/schedule/shifts/${d2.id}`, { method: 'DELETE', headers: H(mgr.token) });
      check('notify: deleting a PUBLISHED shift messages the staffer', (await empUnreadN()) === uBeforeDel + 1, `${uBeforeDel}`);
      // Unpublish — pull the week back to drafts; staff stop seeing it again.
      const unForbid = await fetch(base + '/api/schedule/unpublish', { method: 'POST', headers: H(emp.token), body: JSON.stringify({ location_id: loc1, week: farWk }) });
      check('unpublish: a non-manager is blocked (403)', unForbid.status === 403, 'status=' + unForbid.status);
      const un = await j(await fetch(base + '/api/schedule/unpublish', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, week: farWk }) }));
      check('unpublish: manager pulls the week back', un.success === true && un.unpublished === 1, JSON.stringify(un));
      const emPulled = await j(await fetch(base + `/api/schedule/my-week?week=${farWk}`, { headers: H(emp.token) }));
      check('unpublish: staff no longer see the shift', !(emPulled.shifts || []).some(s => s.id === dRes.id), 'n=' + (emPulled.shifts || []).length);
      const mw3 = await j(await fetch(base + `/api/schedule/week?location_id=${loc1}&week=${farWk}`, { headers: H(mgr.token) }));
      check('unpublish: it is a draft again (unpublished_count=1)', mw3.unpublished_count === 1 && mw3.published_count === 0, JSON.stringify({ u: mw3.unpublished_count, p: mw3.published_count }));
      // dRes is a draft again now → deleting it must be SILENT (staff never saw it since unpublish).
      const uBeforeDraftDel = await empUnreadN();
      await fetch(base + `/api/schedule/shifts/${dRes.id}`, { method: 'DELETE', headers: H(mgr.token) });
      check('notify: deleting a DRAFT shift is silent', (await empUnreadN()) === uBeforeDraftDel, 'u=' + uBeforeDraftDel);
    }

    // ── Copy a day to other days (same person, same week) ───────────────────
    // schedStaff has a work shift on days[1] (08:00–17:00, 1 job + a lunch break);
    // days[0], [3], [4] are empty. Copy day[1] → day[3] & day[4].
    const cdRes = await j(await fetch(base + '/api/schedule/day/copy', { method: 'POST', headers: H(mgr.token),
      body: JSON.stringify({ location_id: loc1, user_id: schedStaff.id, from_date: wk.days[1], to_dates: [wk.days[3], wk.days[4]] }) }));
    check('copy-day copies a day to other days', cdRes.success === true && cdRes.copied === 2, JSON.stringify(cdRes));
    const wkCd = await j(await fetch(base + `/api/schedule/week?location_id=${loc1}`, { headers: H(mgr.token) }));
    const cdStaff = wkCd.staff.find(s => s.id === schedStaff.id) || { shifts: [] };
    const cdD3 = cdStaff.shifts.filter(s => s.shift_date === wk.days[3] && s.kind === 'work');
    check('copy-day carries the shift with its job and break', cdD3.length === 1 && cdD3[0].start_time === '08:00' && cdD3[0].jobs.length === 1 && cdD3[0].breaks.length === 1, JSON.stringify(cdD3[0] || {}).slice(0, 120));
    // Copy NEVER overwrites: copying onto a day that already has a shift leaves it
    // untouched (counted in skipped_existing), copies nothing, and does not error.
    const cdSkip = await j(await fetch(base + '/api/schedule/day/copy', { method: 'POST', headers: H(mgr.token),
      body: JSON.stringify({ location_id: loc1, user_id: schedStaff.id, from_date: wk.days[1], to_dates: [wk.days[3]] }) }));
    check('copy-day leaves an already-scheduled day untouched (never overwrites)', cdSkip.success === true && cdSkip.copied === 0 && cdSkip.skipped_existing === 1, JSON.stringify(cdSkip));
    const wkSkip = await j(await fetch(base + `/api/schedule/week?location_id=${loc1}`, { headers: H(mgr.token) }));
    const skStaff = wkSkip.staff.find(s => s.id === schedStaff.id) || { shifts: [] };
    check('copy-day skip did not duplicate the day', skStaff.shifts.filter(s => s.shift_date === wk.days[3] && s.kind === 'work').length === 1, 'n=' + skStaff.shifts.filter(s => s.shift_date === wk.days[3] && s.kind === 'work').length);
    // A mixed copy fills only the empty day; the busy one (day[3]) is skipped.
    // Free day[4] first so we have a known-empty target (the suite schedules this
    // staffer on most days by now), then copy to [day3 (busy), day4 (empty)].
    {
      const fv = await j(await fetch(base + `/api/schedule/week?location_id=${loc1}`, { headers: H(mgr.token) }));
      for (const s of (((fv.staff || []).find(x => x.id === schedStaff.id) || {}).shifts || []).filter(x => x.shift_date === wk.days[4])) await fetch(base + `/api/schedule/shifts/${s.id}`, { method: 'DELETE', headers: H(mgr.token) });
    }
    const cdMix = await j(await fetch(base + '/api/schedule/day/copy', { method: 'POST', headers: H(mgr.token),
      body: JSON.stringify({ location_id: loc1, user_id: schedStaff.id, from_date: wk.days[1], to_dates: [wk.days[3], wk.days[4]] }) }));
    check('copy-day fills only the empty target, skips the busy one', cdMix.success === true && cdMix.copied === 1 && cdMix.skipped_existing === 1, JSON.stringify(cdMix));
    // Copying FROM a day with no work shifts → 400 empty; no target days → 400.
    r = await fetch(base + '/api/schedule/day/copy', { method: 'POST', headers: H(mgr.token),
      body: JSON.stringify({ location_id: loc1, user_id: schedStaff.id, from_date: wk.days[0], to_dates: [wk.days[3]] }) });
    check('copy-day from an empty day rejected (400)', r.status === 400, 'status=' + r.status);
    r = await fetch(base + '/api/schedule/day/copy', { method: 'POST', headers: H(mgr.token),
      body: JSON.stringify({ location_id: loc1, user_id: schedStaff.id, from_date: wk.days[1], to_dates: [] }) });
    check('copy-day with no target days rejected (400)', r.status === 400, 'status=' + r.status);
    r = await fetch(base + '/api/schedule/day/copy', { method: 'POST', headers: H(emp.token),
      body: JSON.stringify({ location_id: loc1, user_id: schedStaff.id, from_date: wk.days[1], to_dates: [wk.days[3]] }) });
    check('employee cannot copy a day (403)', r.status === 403, 'status=' + r.status);
    // Clean up the copied days so later break-cap / day-task assertions stay deterministic.
    {
      const fresh = await j(await fetch(base + `/api/schedule/week?location_id=${loc1}`, { headers: H(mgr.token) }));
      const mine = (((fresh.staff || []).find(x => x.id === schedStaff.id) || {}).shifts) || [];
      for (const s of mine.filter(x => x.shift_date === wk.days[3] || x.shift_date === wk.days[4])) await fetch(base + `/api/schedule/shifts/${s.id}`, { method: 'DELETE', headers: H(mgr.token) });
    }

    // ── Copy a WHOLE week — additive, never overwrites ──────────────────────
    // schedStaff still has 2 work shifts in the current week (days[1] & days[6]).
    // Copy the current week into a far-empty week: it fills in; copying again
    // leaves every slot untouched (never overwrites), copying nothing.
    {
      // How many WORK shifts this staffer has in the current (source) week right now.
      const srcView = await j(await fetch(base + `/api/schedule/week?location_id=${loc1}`, { headers: H(mgr.token) }));
      const srcMine = (((srcView.staff || []).find(x => x.id === schedStaff.id) || {}).shifts || []).filter(s => s.kind === 'work').length;
      const farTo = new Date(Date.now() + 70 * 86400000).toISOString().slice(0, 10);
      const cw1 = await j(await fetch(base + '/api/schedule/week/copy', { method: 'POST', headers: H(mgr.token),
        body: JSON.stringify({ location_id: loc1, to_week: farTo, from_week: wk.days[0] }) }));
      check('copy-week fills an empty week (additive)', cw1.success === true && cw1.copied >= srcMine && srcMine > 0, JSON.stringify(cw1) + ' src=' + srcMine);
      const tgtWeek = cw1.to_week;
      const cwView = await j(await fetch(base + `/api/schedule/week?location_id=${loc1}&week=${tgtWeek}`, { headers: H(mgr.token) }));
      const cwMine = (((cwView.staff || []).find(x => x.id === schedStaff.id) || {}).shifts || []).filter(s => s.kind === 'work');
      check('copy-week carried this staffer\'s shifts as drafts', cwMine.length === srcMine && cwMine.every(s => s.published === 0), `n=${cwMine.length} src=${srcMine}`);
      const cw2 = await j(await fetch(base + '/api/schedule/week/copy', { method: 'POST', headers: H(mgr.token),
        body: JSON.stringify({ location_id: loc1, to_week: tgtWeek, from_week: wk.days[0] }) }));
      check('copy-week a 2nd time overwrites nothing (all slots skipped)', cw2.success === true && cw2.copied === 0 && cw2.skipped_existing === cw1.copied, JSON.stringify(cw2));
      r = await fetch(base + '/api/schedule/week/copy', { method: 'POST', headers: H(emp.token),
        body: JSON.stringify({ location_id: loc1, to_week: tgtWeek, from_week: wk.days[0] }) });
      check('employee cannot copy a week (403)', r.status === 403, 'status=' + r.status);
      // Clean up the far week so it can't skew later counts.
      const clv = await j(await fetch(base + `/api/schedule/week?location_id=${loc1}&week=${tgtWeek}`, { headers: H(mgr.token) }));
      for (const st of (clv.staff || [])) for (const s of (st.shifts || [])) await fetch(base + `/api/schedule/shifts/${s.id}`, { method: 'DELETE', headers: H(mgr.token) });
    }

    // ── Day tasks (specific tasks assigned to that day's working staff) ─────
    const allJobs = await j(await fetch(base + '/api/schedule/jobs?active=1', { headers: H(mgr.token) }));
    check('catalog has specific + standard kinds', allJobs.some(x => x.kind === 'specific') && allJobs.some(x => x.kind === 'standard'), 'kinds missing');
    const dtDay = wk.days[6]; // schedStaff has a 12h (06:00–18:00) shift here
    const _dtdb = require('../db/database');
    // Scheduled-only assignee list: schedule a SECOND staffer (asg2) so the list has more than one name,
    // and keep a THIRD staffer unscheduled (to assert they're excluded and can't be assigned).
    const freeStaff = _dtdb.prepare("SELECT id, name FROM users WHERE location_id=? AND is_active=1 AND id<>? AND id NOT IN (SELECT user_id FROM shifts WHERE location_id=? AND shift_date=?) ORDER BY id LIMIT 2").all(loc1, schedStaff.id, loc1, dtDay);
    const asg2 = freeStaff[0];           // scheduled below → should appear in the Assigned-to list
    const unschedStaff = freeStaff[1];   // stays unscheduled → should be excluded + rejected
    const addedShiftIds = [];            // today/asg2 shifts we add for scheduled-only coverage, cleaned up later
    if (asg2) { const sr = await j(await fetch(base + '/api/schedule/shifts', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ user_id: asg2.id, location_id: loc1, shift_date: dtDay, start_time: '09:00', end_time: '17:00' }) })); if (sr && sr.id) addedShiftIds.push(sr.id); }
    const dt = await j(await fetch(base + `/api/schedule/day-tasks?location_id=${loc1}&date=${dtDay}`, { headers: H(mgr.token) }));
    check('day-tasks lists specific tasks + working staff', dt.tasks.length > 0 && dt.working.some(w => w.id === schedStaff.id), JSON.stringify(dt.summary));
    check('day-tasks carry est_minutes (for the Est. column)', dt.tasks.every(t => 'est_minutes' in t), JSON.stringify(dt.tasks[0]));
    check('day-tasks carry a code (for the Code column)', dt.tasks.every(t => 'code' in t), JSON.stringify(dt.tasks[0]));
    const codedTasks = dt.tasks.filter(t => t.code);
    check('day-tasks board is sorted by code (opening→closing order)', codedTasks.every((t, i) => i === 0 || codedTasks[i - 1].code <= t.code), JSON.stringify(codedTasks.slice(0, 6).map(t => t.code)));
    r = await fetch(base + '/api/schedule/day-tasks', { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, date: dtDay, job_id: dt.tasks[0].job_id, user_id: schedStaff.id }) });
    check('assign a specific day task', r.status === 200, await r.text());
    const dt2 = await j(await fetch(base + `/api/schedule/day-tasks?location_id=${loc1}&date=${dtDay}`, { headers: H(mgr.token) }));
    check('day task shows the assignee', (dt2.tasks.find(t => t.job_id === dt.tasks[0].job_id) || {}).user_id === schedStaff.id, JSON.stringify(dt2.summary));
    // Scheduled-only mode: the Assigned-to list is exactly the staff with a shift that day.
    check('day-tasks assignees are scheduled staff only (unscheduled excluded)', dt.all_staff_mode === false && Array.isArray(dt.assignees) && dt.assignees.length === dt.working.length && dt.assignees.every(a => a.scheduled === true) && (!asg2 || dt.assignees.some(a => a.id === asg2.id)) && (!unschedStaff || !dt.assignees.some(a => a.id === unschedStaff.id)), JSON.stringify({ assignees: (dt.assignees || []).length, working: dt.working.length, asg2: !!asg2, unsched: !!unschedStaff }));
    if (unschedStaff) {
      r = await fetch(base + '/api/schedule/day-tasks', { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, date: dtDay, job_id: dt.tasks[1].job_id, user_id: unschedStaff.id }) });
      check('cannot assign a day task to an un-scheduled staffer (400)', r.status === 400, 'status=' + r.status);
    }
    r = await fetch(base + '/api/schedule/day-tasks', { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, date: dtDay, job_id: dt.tasks[1].job_id, user_id: asg2.id }) });
    check('assign a day task to a 2nd scheduled staffer', r.status === 200, await r.text());
    const dtUn = await j(await fetch(base + `/api/schedule/day-tasks?location_id=${loc1}&date=${dtDay}`, { headers: H(mgr.token) }));
    check('2nd scheduled assignee shows on the task', (dtUn.tasks.find(t => t.job_id === dt.tasks[1].job_id) || {}).user_id === asg2.id, JSON.stringify(dtUn.tasks.find(t => t.job_id === dt.tasks[1].job_id)));
    // ── Manager verification step: staff Done → manager Verify ──────────────────────────────────
    const vjob = dt.tasks[2].job_id;
    await fetch(base + '/api/schedule/day-tasks', { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, date: dtDay, job_id: vjob, user_id: schedStaff.id }) });
    let rv = await fetch(base + '/api/schedule/day-tasks/verify', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, date: dtDay, job_id: vjob, verified: true }) });
    check('cannot verify a task before it is done (400)', rv.status === 400, 'status=' + rv.status);
    await fetch(base + '/api/schedule/day-tasks', { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, date: dtDay, job_id: vjob, done: true }) });
    rv = await fetch(base + '/api/schedule/day-tasks/verify', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, date: dtDay, job_id: vjob, verified: true }) });
    check('manager verifies a done task', rv.status === 200, await rv.text());
    const dv = await j(await fetch(base + `/api/schedule/day-tasks?location_id=${loc1}&date=${dtDay}`, { headers: H(mgr.token) }));
    const vt = dv.tasks.find(t => t.job_id === vjob) || {};
    check('verified task reports verified + verifier name + summary count', vt.verified === true && !!vt.verified_by_name && dv.summary.verified >= 1, JSON.stringify({ v: vt.verified, by: vt.verified_by_name, sum: dv.summary.verified }));
    rv = await fetch(base + '/api/schedule/day-tasks/verify', { method: 'POST', headers: H(emp.token), body: JSON.stringify({ location_id: loc1, date: dtDay, job_id: vjob, verified: true }) });
    check('a non-manager cannot verify (403)', rv.status === 403, 'status=' + rv.status);
    await fetch(base + '/api/schedule/day-tasks', { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, date: dtDay, job_id: vjob, done: false }) });
    const dv2 = await j(await fetch(base + `/api/schedule/day-tasks?location_id=${loc1}&date=${dtDay}`, { headers: H(mgr.token) }));
    check('reopening a task clears its verification', (dv2.tasks.find(t => t.job_id === vjob) || {}).verified === false, JSON.stringify(dv2.tasks.find(t => t.job_id === vjob)));
    // A manager sets the task's start time within the assignee's hours (asg2 works 09:00–17:00).
    r = await fetch(base + '/api/schedule/day-tasks', { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, date: dtDay, job_id: dt.tasks[1].job_id, time: '10:30' }) });
    check('set a task time for the 2nd assignee (within 09:00–17:00)', r.status === 200, await r.text());
    const dtTm = await j(await fetch(base + `/api/schedule/day-tasks?location_id=${loc1}&date=${dtDay}`, { headers: H(mgr.token) }));
    check('day task shows the picked time', (dtTm.tasks.find(t => t.job_id === dt.tasks[1].job_id) || {}).task_time === '10:30');
    // 5-min start reminder sweep: a timed task due in ~2 min (location-local, today) fires once.
    const tz = _dtdb.prepare("SELECT timezone FROM locations WHERE id=?").get(loc1).timezone || 'America/Los_Angeles';
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date());
    const gp = (t) => parts.find(x => x.type === t).value;
    const locToday = `${gp('year')}-${gp('month')}-${gp('day')}`;
    // Scheduled-only mode requires an assignee to have a shift on the target date. Give schedStaff + asg2
    // a shift on "today" for the reschedule / morning-recheck assignments below; cleaned up after this block.
    for (const u of [schedStaff, asg2].filter(Boolean)) {
      const has = _dtdb.prepare("SELECT 1 FROM shifts WHERE user_id=? AND location_id=? AND shift_date=? AND kind='work'").get(u.id, loc1, locToday);
      if (!has) { const sr = await j(await fetch(base + '/api/schedule/shifts', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ user_id: u.id, location_id: loc1, shift_date: locToday, start_time: '09:00', end_time: '17:00' }) })); if (sr && sr.id) addedShiftIds.push(sr.id); }
    }
    const soon = (+gp('hour')) * 60 + (+gp('minute')) + 2;
    if (soon < 1438) {   // skip near midnight to avoid a day-rollover edge
      const taRow = _dtdb.prepare("SELECT id FROM task_assignments WHERE location_id=? AND job_id=? AND task_date=?").get(loc1, dt.tasks[1].job_id, dtDay);
      const hhmm = `${String(Math.floor(soon / 60)).padStart(2, '0')}:${String(soon % 60).padStart(2, '0')}`;
      _dtdb.prepare("DELETE FROM task_assignments WHERE location_id=? AND job_id=? AND task_date=? AND id<>?").run(loc1, dt.tasks[1].job_id, locToday, taRow.id);
      _dtdb.prepare("UPDATE task_assignments SET task_date=?, task_time=?, done=0, reminded_at=NULL, user_id=? WHERE id=?").run(locToday, hhmm, asg2.id, taRow.id);
      require('../routes/timeclock').sweepTaskReminders();
      const after = _dtdb.prepare("SELECT reminded_at FROM task_assignments WHERE id=?").get(taRow.id);
      const alert = _dtdb.prepare("SELECT COUNT(*) c FROM floor_alerts WHERE location_id=? AND target_user_id=? AND body LIKE 'Task reminder:%'").get(loc1, asg2.id).c;
      check('task start-reminder sweep stamps reminded_at + raises an alert', !!after.reminded_at && alert >= 1, JSON.stringify({ reminded: after.reminded_at, alerts: alert }));
    }
    // ── Reschedule a day task to a future date (manager plans the week ahead) ───────────────────
    {
      const rsJob = dt.tasks[3].job_id;
      const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
      const future = addDays(locToday, 5);
      // Assign today, then move it to a future day.
      await fetch(base + '/api/schedule/day-tasks', { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, date: locToday, job_id: rsJob, user_id: schedStaff.id }) });
      let rr = await fetch(base + '/api/schedule/day-tasks/reschedule', { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, job_id: rsJob, from_date: locToday, to_date: future }) });
      check('reschedule an assigned day task to a future date', rr.status === 200, await rr.text());
      const todayBoard = await j(await fetch(base + `/api/schedule/day-tasks?location_id=${loc1}&date=${locToday}`, { headers: H(mgr.token) }));
      check('rescheduled task leaves today’s list', !(todayBoard.tasks.find(t => t.job_id === rsJob) || {}).user_id);
      const futBoard = await j(await fetch(base + `/api/schedule/day-tasks?location_id=${loc1}&date=${future}`, { headers: H(mgr.token) }));
      check('rescheduled task lands on the future day with the same staffer', (futBoard.tasks.find(t => t.job_id === rsJob) || {}).user_id === schedStaff.id, JSON.stringify(futBoard.tasks.find(t => t.job_id === rsJob)));
      rr = await fetch(base + '/api/schedule/day-tasks/reschedule', { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, job_id: rsJob, from_date: future, to_date: addDays(locToday, -3) }) });
      check('cannot reschedule into the past (400)', rr.status === 400, 'status=' + rr.status);
      // Conflict: the future day already holds this task, so moving another copy there is rejected.
      await fetch(base + '/api/schedule/day-tasks', { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, date: locToday, job_id: rsJob, user_id: schedStaff.id }) });
      rr = await fetch(base + '/api/schedule/day-tasks/reschedule', { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, job_id: rsJob, from_date: locToday, to_date: future }) });
      check('cannot reschedule onto a day that already has that task (400)', rr.status === 400, 'status=' + rr.status);
      _dtdb.prepare("DELETE FROM task_assignments WHERE location_id=? AND job_id=? AND task_date IN (?,?)").run(loc1, rsJob, future, locToday);
    }
    // ── 9 PM reminder to managers/shift-leads to verify the day's assigned tasks ────────────────
    const tmc = require('../routes/timeclock');
    check('verify-reminder SMS stays within 140 chars', tmc.verifyReminderSms('San Francisco', 29, 29).length <= 140, 'len=' + tmc.verifyReminderSms('San Francisco', 29, 29).length);
    await fetch(base + '/api/schedule/day-tasks', { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, date: locToday, job_id: dt.tasks[0].job_id, user_id: schedStaff.id }) });
    _dtdb.prepare("DELETE FROM daily_reminders WHERE location_id=? AND kind='daytask_verify' AND remind_date=?").run(loc1, locToday);
    tmc.sweepDayTaskVerifyReminders({ force: true });
    const mk1 = _dtdb.prepare("SELECT COUNT(*) c FROM daily_reminders WHERE location_id=? AND kind='daytask_verify' AND remind_date=?").get(loc1, locToday).c;
    check('9PM verify reminder fires once when tasks need verifying (marker created)', mk1 === 1, 'markers=' + mk1);
    tmc.sweepDayTaskVerifyReminders({ force: true });
    const mk2 = _dtdb.prepare("SELECT COUNT(*) c FROM daily_reminders WHERE location_id=? AND kind='daytask_verify' AND remind_date=?").get(loc1, locToday).c;
    check('verify reminder is idempotent (not re-sent the same day)', mk2 === 1, 'markers=' + mk2);
    const ckId = _dtdb.prepare("SELECT id FROM locations WHERE type='central_kitchen' LIMIT 1").get().id;
    const ckMk = _dtdb.prepare("SELECT COUNT(*) c FROM daily_reminders WHERE kind='daytask_verify' AND remind_date=? AND location_id=?").get(locToday, ckId).c;
    check('no verify reminder for a location with no assigned tasks (CK)', ckMk === 0, 'ckMarkers=' + ckMk);
    tmc.sweepDayTaskVerifyReminders({ force: true, locationId: ckId });   // location-scoped run
    const ckMk2 = _dtdb.prepare("SELECT COUNT(*) c FROM daily_reminders WHERE kind='daytask_verify' AND remind_date=? AND location_id=?").get(locToday, ckId).c;
    check('location-scoped verify-reminder respects the no-tasks skip', ckMk2 === 0, 'ckMarkers=' + ckMk2);
    // ── Morning re-check nudge for tasks assigned IN ADVANCE (staff may be out that day) ─────────
    check('morning-recheck SMS stays within 140 chars', tmc.morningRecheckSms('Fountain Valley', 12, 5).length <= 140, 'len=' + tmc.morningRecheckSms('Fountain Valley', 12, 5).length);
    const mrJob = dt.tasks[4].job_id;
    await fetch(base + '/api/schedule/day-tasks', { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, date: locToday, job_id: mrJob, user_id: asg2.id }) });
    _dtdb.prepare("DELETE FROM daily_reminders WHERE location_id=? AND kind='daytask_morning' AND remind_date=?").run(loc1, locToday);
    tmc.sweepDayTaskMorningRecheck({ force: true, locationId: loc1 });
    const mm0 = _dtdb.prepare("SELECT COUNT(*) c FROM daily_reminders WHERE location_id=? AND kind='daytask_morning' AND remind_date=?").get(loc1, locToday).c;
    check('no morning nudge when today’s tasks were all assigned same-day', mm0 === 0, 'markers=' + mm0);
    // Stamp it as assigned two days ago → it becomes a pre-assigned task the morning sweep flags.
    _dtdb.prepare("UPDATE task_assignments SET created_at = datetime('now','-2 days') WHERE location_id=? AND task_date=? AND job_id=?").run(loc1, locToday, mrJob);
    tmc.sweepDayTaskMorningRecheck({ force: true, locationId: loc1 });
    const mm1 = _dtdb.prepare("SELECT COUNT(*) c FROM daily_reminders WHERE location_id=? AND kind='daytask_morning' AND remind_date=?").get(loc1, locToday).c;
    check('morning re-check fires once for a pre-assigned task (marker created)', mm1 === 1, 'markers=' + mm1);
    tmc.sweepDayTaskMorningRecheck({ force: true, locationId: loc1 });
    const mm2 = _dtdb.prepare("SELECT COUNT(*) c FROM daily_reminders WHERE location_id=? AND kind='daytask_morning' AND remind_date=?").get(loc1, locToday).c;
    check('morning re-check is idempotent (one send per day)', mm2 === 1, 'markers=' + mm2);
    tmc.sweepDayTaskMorningRecheck({ force: true, locationId: ckId });
    const ckMm = _dtdb.prepare("SELECT COUNT(*) c FROM daily_reminders WHERE kind='daytask_morning' AND remind_date=? AND location_id=?").get(locToday, ckId).c;
    check('no morning nudge for a location with no tasks (CK)', ckMm === 0, 'ck=' + ckMm);
    const wk6 = await j(await fetch(base + `/api/schedule/week?location_id=${loc1}`, { headers: H(mgr.token) }));
    const st6 = (wk6.staff.find(s => s.id === schedStaff.id) || {}).shifts.find(s => s.shift_date === dtDay);
    check('assigned task appears on staff schedule summary', !!st6 && (st6.tasks || []).some(t => t.id === dt.tasks[0].job_id), JSON.stringify(st6 && st6.tasks));
    check('schedule subtasks carry est + description (for tooltips)', !!st6 && (st6.tasks || []).length > 0 && ('est_minutes' in st6.tasks[0]) && ('description' in st6.tasks[0]), JSON.stringify(st6 && st6.tasks[0]));
    // Task time must fall within the assignee's shift (schedStaff works 06:00–18:00 here).
    check('day-tasks lists each worker\'s hours', (dt.working.find(w => w.id === schedStaff.id) || {}).start_time === '06:00', JSON.stringify(dt.working.find(w => w.id === schedStaff.id)));
    r = await fetch(base + '/api/schedule/day-tasks', { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, date: dtDay, job_id: dt.tasks[0].job_id, time: '10:30' }) });
    check('set a task time within working hours', r.status === 200, await r.text());
    const dtT = await j(await fetch(base + `/api/schedule/day-tasks?location_id=${loc1}&date=${dtDay}`, { headers: H(mgr.token) }));
    check('day task shows the picked time', (dtT.tasks.find(t => t.job_id === dt.tasks[0].job_id) || {}).task_time === '10:30', JSON.stringify(dtT.tasks.find(t => t.job_id === dt.tasks[0].job_id)));
    const wkT = await j(await fetch(base + `/api/schedule/week?location_id=${loc1}`, { headers: H(mgr.token) }));
    const stT = (wkT.staff.find(s => s.id === schedStaff.id) || {}).shifts.find(s => s.shift_date === dtDay);
    check('task time appears on staff schedule summary', !!stT && (stT.tasks || []).some(t => t.id === dt.tasks[0].job_id && t.task_time === '10:30'), JSON.stringify(stT && stT.tasks));
    r = await fetch(base + '/api/schedule/day-tasks', { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, date: dtDay, job_id: dt.tasks[0].job_id, time: '20:00' }) });
    check('time outside working hours rejected (400)', r.status === 400, 'status=' + r.status);
    // schedStaff's 06:00–18:00 shift has 10-min breaks starting 08:00/10:00/12:00/14:00.
    check('day-tasks lists the worker\'s breaks', ((dt.working.find(w => w.id === schedStaff.id) || {}).breaks || []).length > 0, JSON.stringify((dt.working.find(w => w.id === schedStaff.id) || {}).breaks));
    r = await fetch(base + '/api/schedule/day-tasks', { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, date: dtDay, job_id: dt.tasks[0].job_id, time: '08:05' }) });
    check('time during a break rejected (400)', r.status === 400, 'status=' + r.status);
    r = await fetch(base + '/api/schedule/day-tasks', { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, date: dtDay, job_id: dt.tasks[0].job_id, time: '08:10' }) });
    check('time at a break\'s end is allowed', r.status === 200, await r.text());
    // Two tasks for the same person must not overlap. tasks[0] sits at 08:10.
    await fetch(base + '/api/schedule/day-tasks', { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, date: dtDay, job_id: dt.tasks[1].job_id, user_id: schedStaff.id }) });
    r = await fetch(base + '/api/schedule/day-tasks', { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, date: dtDay, job_id: dt.tasks[1].job_id, time: '08:10' }) });
    check('overlapping task time rejected (400)', r.status === 400, 'status=' + r.status);
    r = await fetch(base + '/api/schedule/day-tasks', { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, date: dtDay, job_id: dt.tasks[1].job_id, time: '15:30' }) });
    check('non-overlapping free time allowed', r.status === 200, await r.text());
    // Unassigning a task clears it completely — no orphaned row, no stale done flag/time.
    await fetch(base + '/api/schedule/day-tasks', { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, date: dtDay, job_id: dt.tasks[0].job_id, done: true }) });
    const dtDn = await j(await fetch(base + `/api/schedule/day-tasks?location_id=${loc1}&date=${dtDay}`, { headers: H(mgr.token) }));
    check('a day task can be marked done', !!(dtDn.tasks.find(t => t.job_id === dt.tasks[0].job_id) || {}).done, JSON.stringify(dtDn.tasks.find(t => t.job_id === dt.tasks[0].job_id)));
    r = await fetch(base + '/api/schedule/day-tasks', { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, date: dtDay, job_id: dt.tasks[0].job_id, user_id: null }) });
    check('unassign a day task', r.status === 200, await r.text());
    const dtU = await j(await fetch(base + `/api/schedule/day-tasks?location_id=${loc1}&date=${dtDay}`, { headers: H(mgr.token) }));
    const un = dtU.tasks.find(t => t.job_id === dt.tasks[0].job_id) || {};
    check('unassigning clears owner, time and done', !un.user_id && !un.task_time && !un.done, JSON.stringify(un));
    // Re-assign so the later assigned-count assertions still hold.
    await fetch(base + '/api/schedule/day-tasks', { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, date: dtDay, job_id: dt.tasks[0].job_id, user_id: schedStaff.id }) });
    const stdJob = allJobs.find(x => x.kind === 'standard');
    r = await fetch(base + '/api/schedule/day-tasks', { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, date: dtDay, job_id: stdJob.id, user_id: schedStaff.id }) });
    check('standard job rejected as a day task (400)', r.status === 400, 'status=' + r.status);
    r = await fetch(base + `/api/schedule/day-tasks?location_id=${loc1}`, { headers: H(emp.token) });
    check('employee blocked from day-tasks (403)', r.status === 403, 'status=' + r.status);

    // ── Per-location task lists ────────────────────────────────────────────
    const lt = await j(await fetch(base + `/api/schedule/location-tasks?location_id=${loc1}`, { headers: H(mgr.token) }));
    check('location-tasks lists catalog with enabled flags', Array.isArray(lt.catalog) && lt.catalog.some(t => t.enabled) && lt.catalog.some(t => !t.enabled), JSON.stringify({ n: lt.catalog.length, on: lt.enabled }));
    const offTask = lt.catalog.find(t => !t.enabled);
    // A task not on the location's list can't be assigned.
    r = await fetch(base + '/api/schedule/day-tasks', { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, date: dtDay, job_id: offTask.job_id, user_id: schedStaff.id }) });
    check('task off the location list is not assignable (400)', r.status === 400, 'status=' + r.status);
    // Enable it, then it shows on the board and becomes assignable.
    r = await fetch(base + '/api/schedule/location-tasks', { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, job_id: offTask.job_id, enabled: true }) });
    check('enable a task for the location', r.status === 200, await r.text());
    const dtE = await j(await fetch(base + `/api/schedule/day-tasks?location_id=${loc1}&date=${dtDay}`, { headers: H(mgr.token) }));
    check('enabled task now on the board', dtE.tasks.some(t => t.job_id === offTask.job_id), 'not present');
    // Disable it again → gone from the board.
    await fetch(base + '/api/schedule/location-tasks', { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, job_id: offTask.job_id, enabled: false }) });
    const dtD = await j(await fetch(base + `/api/schedule/day-tasks?location_id=${loc1}&date=${dtDay}`, { headers: H(mgr.token) }));
    check('disabled task removed from the board', !dtD.tasks.some(t => t.job_id === offTask.job_id), 'still present');
    // Different locations can have different lists.
    const lt2 = await j(await fetch(base + `/api/schedule/location-tasks?location_id=${loc2}`, { headers: H(token) }));
    check('per-location lists are independent', lt2.location.id === loc2 && Array.isArray(lt2.catalog), JSON.stringify(lt2.location));
    // RBAC on the list manager.
    r = await fetch(base + `/api/schedule/location-tasks?location_id=${loc1}`, { headers: H(emp.token) });
    check('employee blocked from location-tasks (403)', r.status === 403, 'status=' + r.status);
    r = await fetch(base + '/api/schedule/location-tasks', { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ location_id: loc2, job_id: offTask.job_id, enabled: true }) });
    check('manager cannot edit another location list (403)', r.status === 403, 'status=' + r.status);
    // Edit a task definition (name / department / complexity / estimate) — the Manage-list ✎ Edit → PUT /jobs/:id.
    const editJob = lt.catalog.find(t => t.job_id);
    if (editJob) {
      const newName = (editJob.name || 'Task') + ' (edited)';
      r = await fetch(base + '/api/schedule/jobs/' + editJob.job_id, { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ name: newName, department: 'Kitchen', complexity: 'high', est_minutes: 42 }) });
      check('edit a day-task definition (name/dept/complexity/est)', r.status === 200, await r.text());
      const ltE = await j(await fetch(base + `/api/schedule/location-tasks?location_id=${loc1}`, { headers: H(mgr.token) }));
      const e2 = ltE.catalog.find(t => t.job_id === editJob.job_id) || {};
      check('edited task reflects the new values', e2.name === newName && e2.complexity === 'high' && e2.est_minutes === 42 && e2.department === 'Kitchen', JSON.stringify(e2));
      r = await fetch(base + '/api/schedule/jobs/' + editJob.job_id, { method: 'PUT', headers: H(emp.token), body: JSON.stringify({ name: 'nope' }) });
      check('employee cannot edit a task definition (403)', r.status === 403, 'status=' + r.status);
      // Restore so later name-matching assertions still hold.
      await fetch(base + '/api/schedule/jobs/' + editJob.job_id, { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ name: editJob.name, department: editJob.department, complexity: editJob.complexity, est_minutes: editJob.est_minutes }) });
    }
    // Clean up the scheduled-only coverage shifts we added (today + asg2's day) so later attendance /
    // no-show sweeps aren't perturbed by shifts nobody clocked into.
    for (const sid of addedShiftIds) await fetch(base + `/api/schedule/shifts/${sid}`, { method: 'DELETE', headers: H(mgr.token) });

    r = await fetch(base + `/api/schedule/shifts/${shiftRes.id}`, { method: 'DELETE', headers: H(mgr.token) });
    check('manager deletes shift', r.status === 200, await r.text());

    // ── Time clock (check-in / check-out) ──────────────────────────────────
    // The clock uses each location's local timezone, so read "today" from the board
    // rather than the (possibly different) server-local date.
    const board0 = await j(await fetch(base + `/api/timeclock/board?location_id=${loc1}`, { headers: H(mgr.token) }));
    check('board reports location-local today + timezone', /^\d{4}-\d{2}-\d{2}$/.test(board0.today) && !!board0.timezone, JSON.stringify({ today: board0.today, tz: board0.timezone }));
    const today = board0.today;
    // Give Employee One (code PHN-0014) an 8h shift today so scheduled time is known.
    for (const os of ((await j(await fetch(base + `/api/schedule/week?location_id=${loc1}`, { headers: H(token) }))).staff.find(s => s.id === emp.user.id) || { shifts: [] }).shifts.filter(s => s.shift_date === today)) {
      await fetch(base + `/api/schedule/shifts/${os.id}`, { method: 'DELETE', headers: H(token) });
    }
    await fetch(base + '/api/schedule/shifts', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ user_id: emp.user.id, location_id: loc1, shift_date: today, start_time: '09:00', end_time: '17:00' }) });
    // Publish the week — a NEW shift is a draft, and the clock (like My Schedule) ignores drafts.
    await fetch(base + '/api/schedule/publish', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, week: today }) });
    const punch = (body, tok = mgr.token) => fetch(base + '/api/timeclock/punch', { method: 'POST', headers: H(tok), body: JSON.stringify(body) });
    r = await punch({ location_id: loc1, employee_code: 'PHN-0014', password: 'Employee123!', action: 'in' });
    const inRes = await j(r);
    check('staff check-in (code + password)', r.status === 200 && inRes.action === 'in' && inRes.scheduled_minutes === 480, JSON.stringify(inRes));
    r = await punch({ location_id: loc1, employee_code: 'PHN-0014', password: 'wrong', action: 'in' });
    check('wrong password rejected (401)', r.status === 401, 'status=' + r.status);
    r = await punch({ location_id: loc1, employee_code: 'PHN-0014', password: 'Employee123!', action: 'in' });
    check('double check-in rejected (409)', r.status === 409, 'status=' + r.status);
    r = await punch({ location_id: loc2, employee_code: 'PHN-0014', password: 'Employee123!', action: 'in' }, token); // owner opens loc2
    check('cannot clock at a location you are not assigned to (403)', r.status === 403, 'status=' + r.status);
    const warn = await j(await punch({ location_id: loc1, employee_code: 'PHN-0014', password: 'Employee123!', action: 'out' }));
    check('short check-out returns a warning (no finalize)', warn.warning === 'short_shift' && warn.scheduled_minutes === 480, JSON.stringify(warn));
    const outRes = await j(await punch({ location_id: loc1, employee_code: 'PHN-0014', password: 'Employee123!', action: 'out', confirm_short: true }));
    check('confirmed short check-out finalizes + flags short', outRes.action === 'out' && outRes.short === true, JSON.stringify(outRes));
    const board = await j(await fetch(base + `/api/timeclock/board?location_id=${loc1}&date=${today}`, { headers: H(mgr.token) }));
    check('board shows the entry + summary', board.entries.some(e => e.user_id === emp.user.id && e.status === 'out') && board.summary.short >= 1, JSON.stringify(board.summary));
    const al = await j(await fetch(base + `/api/timeclock/alerts?location_id=${loc1}`, { headers: H(mgr.token) }));
    check('short check-out raised a manager alert', al.alerts.some(a => a.kind === 'short_shift'), JSON.stringify(al.alerts.length));
    r = await fetch(base + `/api/timeclock/alerts/${al.alerts[0].id}/resolve`, { method: 'POST', headers: H(mgr.token) });
    check('manager resolves an alert', r.status === 200, await r.text());
    r = await fetch(base + `/api/timeclock/board?location_id=${loc1}`, { headers: H(emp.token) });
    check('employee blocked from clock board (403)', r.status === 403, 'status=' + r.status);
    r = await fetch(base + `/api/timeclock/board?location_id=${loc2}`, { headers: H(mgr.token) });
    check('manager blocked from another location board (403)', r.status === 403, 'status=' + r.status);
    r = await punch({ location_id: loc1, employee_code: 'PHN-0014', password: 'Employee123!', action: 'in' }, emp.token);
    check('non-manager cannot open a station / punch (403)', r.status === 403, 'status=' + r.status);

    // ── Manual time entry for a scheduled staffer who never clocked in (board "Not clocked in") ──
    { const _mdb = require('../db/database');
      const ni = _mdb.prepare("SELECT id FROM users WHERE location_id=? AND is_active=1 AND id<>? AND role<>'owner' ORDER BY id LIMIT 1").get(loc1, emp.user.id);
      // Clean slate for today: FK-safe purge of any time entry (breaks + alerts first), then shifts.
      for (const te of _mdb.prepare("SELECT id FROM time_entries WHERE user_id=? AND work_date=?").all(ni.id, today)) {
        _mdb.prepare("DELETE FROM time_entry_breaks WHERE time_entry_id=?").run(te.id);
        try { _mdb.prepare("DELETE FROM staff_alerts WHERE time_entry_id=?").run(te.id); } catch {}
        _mdb.prepare("DELETE FROM time_entries WHERE id=?").run(te.id);
      }
      _mdb.prepare("DELETE FROM shifts WHERE user_id=? AND location_id=? AND shift_date=?").run(ni.id, loc1, today);
      _mdb.prepare("INSERT INTO shifts (user_id,location_id,shift_date,start_time,end_time,kind) VALUES (?,?,?,?,?, 'work')").run(ni.id, loc1, today, '10:00', '14:00');
      let bd = await j(await fetch(base + `/api/timeclock/board?location_id=${loc1}&date=${today}`, { headers: H(mgr.token) }));
      check('scheduled, no punch → shows in board not_in', bd.not_in.some(x => x.user_id === ni.id), JSON.stringify(bd.not_in.map(x => x.user_id)));
      r = await fetch(base + '/api/timeclock/entry', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, user_id: ni.id, work_date: today, clock_in: '10:05', clock_out: '14:00' }) });
      const cr = await j(r);
      check('manager creates a manual entry for a not-clocked-in staffer', r.status === 200 && cr.success === true && !!cr.id, JSON.stringify(cr));
      bd = await j(await fetch(base + `/api/timeclock/board?location_id=${loc1}&date=${today}`, { headers: H(mgr.token) }));
      check('manual entry moves them from not_in → a real entry', bd.entries.some(e => e.user_id === ni.id && e.status === 'out') && !bd.not_in.some(x => x.user_id === ni.id), JSON.stringify({ inEntries: bd.entries.some(e => e.user_id === ni.id), stillNotIn: bd.not_in.some(x => x.user_id === ni.id) }));
      r = await fetch(base + '/api/timeclock/entry', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, user_id: ni.id, work_date: today, clock_in: '10:05', clock_out: '14:00' }) });
      check('duplicate manual entry rejected (409 → use Adjust)', r.status === 409, 'status=' + r.status);
      r = await fetch(base + '/api/timeclock/entry', { method: 'POST', headers: H(emp.token), body: JSON.stringify({ location_id: loc1, user_id: ni.id, work_date: today, clock_in: '10:05' }) });
      check('non-manager cannot create a manual entry (403)', r.status === 403, 'status=' + r.status);
      // Regression: a clock-out at/just-before the clock-in must NOT roll a full day forward into a
      // ~24h entry (the "forced out → re-punch → Adjust made it 24h" bug, Efren Martinez / San Jose).
      {
        const d3 = new Date(today + 'T00:00:00'); d3.setDate(d3.getDate() + 3);
        const futd = `${d3.getFullYear()}-${String(d3.getMonth() + 1).padStart(2, '0')}-${String(d3.getDate()).padStart(2, '0')}`;
        let rr = await fetch(base + '/api/timeclock/entry', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, user_id: ni.id, work_date: futd, clock_in: '11:56', clock_out: '11:56' }) });
        check('manual entry: clock-out equal to clock-in is rejected, not a 24h entry', rr.status === 400, 'status=' + rr.status);
        rr = await fetch(base + '/api/timeclock/entry', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, user_id: ni.id, work_date: futd, clock_in: '13:00', clock_out: '12:59' }) });
        check('manual entry: clock-out a minute before clock-in is rejected (not +24h)', rr.status === 400, 'status=' + rr.status);
        // A genuine overnight entry (22:00 → 02:00 = 4h) is still accepted and computes ~240 min.
        rr = await fetch(base + '/api/timeclock/entry', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, user_id: ni.id, work_date: futd, clock_in: '22:00', clock_out: '02:00' }) });
        const on = await j(rr);
        check('manual entry: genuine overnight (22:00→02:00) accepted', rr.status === 200 && on.success === true, JSON.stringify(on));
        const onw = on.id ? _mdb.prepare('SELECT worked_minutes FROM time_entries WHERE id=?').get(on.id) : null;
        check('manual entry: overnight worked is ~4h (240 min), not ~28h', !!onw && onw.worked_minutes === 240, 'w=' + (onw && onw.worked_minutes));
        if (on.id) _mdb.prepare('DELETE FROM time_entries WHERE id=?').run(on.id);
      }
      // Clean up so this staffer's today state doesn't collide with later tests that may reuse them.
      for (const te of _mdb.prepare("SELECT id FROM time_entries WHERE user_id=? AND work_date=?").all(ni.id, today)) {
        _mdb.prepare("DELETE FROM time_entry_breaks WHERE time_entry_id=?").run(te.id);
        try { _mdb.prepare("DELETE FROM staff_alerts WHERE time_entry_id=?").run(te.id); } catch {}
        _mdb.prepare("DELETE FROM time_entries WHERE id=?").run(te.id);
      }
      _mdb.prepare("DELETE FROM shifts WHERE user_id=? AND location_id=? AND shift_date=?").run(ni.id, loc1, today);
    }

    // ── Auto clock-out sweep closes an UNSCHEDULED punch left open from a prior day ──────────
    // Regression: a clock-in with no scheduled shift that day used to be skipped entirely by the
    // sweep (no nudge, never closed) → it sat open forever (the Antonio Bolaños case). It must now
    // be auto-closed at the clock-in with 0 worked once it's a prior day; a SAME-DAY one is left open.
    { const _sdb = require('../db/database');
      const su = _sdb.prepare("SELECT id FROM users WHERE location_id=? AND is_active=1 AND id<>? ORDER BY id DESC LIMIT 1").get(loc1, emp.user.id);
      _sdb.prepare("DELETE FROM time_entries WHERE user_id=? AND work_date IN ('2026-11-10','2026-11-11')").run(su.id);
      _sdb.prepare("DELETE FROM shifts WHERE user_id=? AND shift_date IN ('2026-11-10','2026-11-11')").run(su.id);
      // Prior-day unscheduled open punch (no shift that day).
      const oldOpen = Number(_sdb.prepare("INSERT INTO time_entries (user_id,location_id,work_date,clock_in,scheduled_minutes,opened_by) VALUES (?,?,?,?,0,?)")
        .run(su.id, loc1, '2026-11-10', '2026-11-10T19:00:00.000Z', su.id).lastInsertRowid);
      require('../routes/timeclock').sweepMissedClockOuts();
      const after = _sdb.prepare("SELECT clock_in, clock_out, worked_minutes, overrun_decision FROM time_entries WHERE id=?").get(oldOpen);
      check('sweep closes a prior-day UNSCHEDULED open punch at 0 worked (no phantom hours)',
        !!after.clock_out && after.clock_out === after.clock_in && after.worked_minutes === 0 && after.overrun_decision === 'auto',
        JSON.stringify(after));
      // A SAME-DAY unscheduled open punch (today) must be left open — they might still be working.
      const todayOpen = Number(_sdb.prepare("INSERT INTO time_entries (user_id,location_id,work_date,clock_in,scheduled_minutes,opened_by) VALUES (?,?,?,?,0,?)")
        .run(su.id, loc1, today, new Date().toISOString(), su.id).lastInsertRowid);
      require('../routes/timeclock').sweepMissedClockOuts();
      const td = _sdb.prepare("SELECT clock_out FROM time_entries WHERE id=?").get(todayOpen);
      check('sweep leaves a SAME-DAY unscheduled open punch open', td.clock_out === null, JSON.stringify(td));
      _sdb.prepare("DELETE FROM time_entries WHERE id IN (?,?)").run(oldOpen, todayOpen);
    }

    // ── Kiosk clock-in duplicate guard: a CLOSED manager "Enter hours" entry for the shift
    //    must make the kiosk WARN (confirm) instead of silently creating a second entry. ──
    { const _kdb = require('../db/database');
      const ks = _kdb.prepare("SELECT id, employee_code FROM users WHERE location_id=? AND is_active=1 AND role<>'owner' AND employee_code IS NOT NULL AND employee_code<>'' AND id<>? ORDER BY id LIMIT 1").get(loc1, emp.user.id);
      const kClean = () => { for (const te of _kdb.prepare("SELECT id FROM time_entries WHERE user_id=? AND work_date=?").all(ks.id, today)) {
          _kdb.prepare("DELETE FROM time_entry_breaks WHERE time_entry_id=?").run(te.id);
          try { _kdb.prepare("DELETE FROM staff_alerts WHERE time_entry_id=?").run(te.id); } catch {}
          _kdb.prepare("DELETE FROM time_entries WHERE id=?").run(te.id);
        } _kdb.prepare("DELETE FROM shifts WHERE user_id=? AND location_id=? AND shift_date=?").run(ks.id, loc1, today); };
      if (ks && ks.employee_code) {
        kClean();
        // Day-spanning shift so "now" is always inside the block regardless of CI wall-clock (no too-early block).
        _kdb.prepare("INSERT INTO shifts (user_id,location_id,shift_date,start_time,end_time,kind) VALUES (?,?,?,?,?, 'work')").run(ks.id, loc1, today, '00:01', '23:59');
        const mr = await j(await fetch(base + '/api/timeclock/entry', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, user_id: ks.id, work_date: today, clock_in: '09:00', clock_out: '17:00' }) }));
        check('kiosk-guard setup: manager recorded the shift via Enter hours', mr.success === true, JSON.stringify(mr));
        const kioskPunch = (body) => fetch(base + '/api/timeclock/kiosk/san-jose/punch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const g1 = await j(await kioskPunch({ employee_code: ks.employee_code, action: 'in' }));
        check('kiosk clock-in warns on an already-recorded shift (no silent dup)', g1.confirm === true && g1.reason === 'already_recorded', JSON.stringify(g1));
        const before = _kdb.prepare("SELECT COUNT(*) c FROM time_entries WHERE user_id=? AND work_date=?").get(ks.id, today).c;
        const g2 = await j(await kioskPunch({ employee_code: ks.employee_code, action: 'in', confirm: true }));
        const after = _kdb.prepare("SELECT COUNT(*) c FROM time_entries WHERE user_id=? AND work_date=?").get(ks.id, today).c;
        check('kiosk clock-in creates the second entry only on explicit confirm', g2.success === true && g2.action === 'in' && after === before + 1, JSON.stringify({ action: g2.action, before, after }));
        // The board flags both entries as duplicates and offers a Delete on the redundant one.
        let kbd = await j(await fetch(base + `/api/timeclock/board?location_id=${loc1}&date=${today}`, { headers: H(mgr.token) }));
        const ksEntries = kbd.entries.filter(e => e.user_id === ks.id);
        check('board flags the duplicate entries + counts them', ksEntries.length >= 2 && ksEntries.every(e => e.duplicate) && kbd.summary.duplicates >= 2, JSON.stringify({ n: ksEntries.length, dup: ksEntries.map(e => e.duplicate), sum: kbd.summary.duplicates }));
        const delId = ksEntries[ksEntries.length - 1].id;
        r = await fetch(base + '/api/timeclock/entry/' + delId, { method: 'DELETE', headers: H(emp.token) });
        check('non-manager cannot delete a time entry (403)', r.status === 403, 'status=' + r.status);
        r = await fetch(base + '/api/timeclock/entry/' + delId, { method: 'DELETE', headers: H(mgr.token) });
        check('manager deletes the redundant duplicate entry (200)', r.status === 200, 'status=' + r.status);
        const kleft = _kdb.prepare("SELECT COUNT(*) c FROM time_entries WHERE user_id=? AND work_date=?").get(ks.id, today).c;
        check('duplicate removed, the other entry kept', kleft === after - 1, 'left=' + kleft);
        kbd = await j(await fetch(base + `/api/timeclock/board?location_id=${loc1}&date=${today}`, { headers: H(mgr.token) }));
        check('board no longer flags a duplicate after the delete', !kbd.entries.filter(e => e.user_id === ks.id).some(e => e.duplicate), 'dupCount=' + kbd.summary.duplicates);
        // Soft-delete: the entry moved to Trash (restorable) rather than being gone for good.
        const trash1 = await j(await fetch(base + `/api/timeclock/trash?location_id=${loc1}&date=${today}`, { headers: H(mgr.token) }));
        const trashedRow = (trash1.trash || []).find(t => t.entry_id === delId);
        check('deleted entry moved to Trash (soft-delete)', !!trashedRow && !_kdb.prepare('SELECT 1 FROM time_entries WHERE id=?').get(delId), JSON.stringify((trash1.trash || []).map(t => t.entry_id)));
        let rr = await fetch(base + `/api/timeclock/trash/${trashedRow ? trashedRow.id : 0}/restore`, { method: 'POST', headers: H(emp.token) });
        check('non-manager cannot restore a deleted entry (403)', rr.status === 403, 'status=' + rr.status);
        const rj = await j(await fetch(base + `/api/timeclock/trash/${trashedRow.id}/restore`, { method: 'POST', headers: H(mgr.token) }));
        check('manager restores the deleted entry, original id preserved', rj.success === true && rj.entry_id === delId && !!_kdb.prepare('SELECT 1 FROM time_entries WHERE id=?').get(delId), JSON.stringify(rj));
        const trash2 = await j(await fetch(base + `/api/timeclock/trash?location_id=${loc1}&date=${today}`, { headers: H(mgr.token) }));
        check('restore returns the entry to time_entries + clears Trash', _kdb.prepare('SELECT COUNT(*) c FROM time_entries WHERE user_id=? AND work_date=?').get(ks.id, today).c === after && !(trash2.trash || []).some(t => t.entry_id === delId), JSON.stringify({ trash: (trash2.trash || []).map(t => t.entry_id) }));
        kClean();
      } else { check('kiosk-guard test has a staffer with an employee code', false, 'no eligible staffer found'); }
    }

    // Manager clock-in must also refuse to duplicate: Employee One already has a CLOSED entry for
    // today's shift (from the clock-out test above), so a fresh manager punch-in is blocked — the
    // manager should Adjust/Delete on the board instead of creating a second entry.
    r = await punch({ location_id: loc1, employee_code: 'PHN-0014', password: 'Employee123!', action: 'in' });
    check('manager clock-in blocked when the shift already has an entry (409)', r.status === 409, 'status=' + r.status);

    // ── Manager adds/removes a scheduled break from the Time Clock Adjust modal ──
    // Employee One has a 09:00–17:00 shift today; add a 12:00 break, see it on the board, remove it.
    r = await fetch(base + '/api/timeclock/break', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, user_id: emp.user.id, work_date: today, start_time: '12:00' }) });
    const brk = await j(r);
    check('manager adds a scheduled break (10-min)', r.status === 200 && !!brk.id && brk.start_time === '12:00' && brk.end_time === '12:10', JSON.stringify(brk));
    let bd2 = await j(await fetch(base + `/api/timeclock/board?location_id=${loc1}&date=${today}`, { headers: H(mgr.token) }));
    check('board entry now carries the scheduled break', bd2.entries.some(e => e.user_id === emp.user.id && (e.sched_breaks || []).some(b => b.start === '12:00')), JSON.stringify((bd2.entries.find(e => e.user_id === emp.user.id) || {}).sched_breaks));
    r = await fetch(base + '/api/timeclock/break', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, user_id: emp.user.id, work_date: today, start_time: '12:00' }) });
    check('duplicate break at same time rejected (409)', r.status === 409, 'status=' + r.status);
    r = await fetch(base + '/api/timeclock/break', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, user_id: emp.user.id, work_date: today, start_time: '23:30' }) });
    check('break outside the shift window rejected (400)', r.status === 400, 'status=' + r.status);
    r = await fetch(base + '/api/timeclock/break', { method: 'POST', headers: H(emp.token), body: JSON.stringify({ location_id: loc1, user_id: emp.user.id, work_date: today, start_time: '13:00' }) });
    check('non-manager cannot add a break (403)', r.status === 403, 'status=' + r.status);
    r = await fetch(base + `/api/timeclock/break/${brk.id}`, { method: 'DELETE', headers: H(mgr.token) });
    check('manager removes a scheduled break', r.status === 200, await r.text());
    bd2 = await j(await fetch(base + `/api/timeclock/board?location_id=${loc1}&date=${today}`, { headers: H(mgr.token) }));
    check('removed break no longer on the board entry', !bd2.entries.some(e => e.user_id === emp.user.id && (e.sched_breaks || []).some(b => b.start === '12:00')), 'ok');

    // ── Manager records/edits an ACTUAL break a staffer took but forgot to punch (time_entry_breaks) ──
    { const _tdb = require('../db/database');
      const tk = _tdb.prepare("SELECT id FROM users WHERE location_id=? AND is_active=1 AND id<>? AND role<>'owner' ORDER BY id LIMIT 1").get(loc1, emp.user.id);
      for (const te of _tdb.prepare("SELECT id FROM time_entries WHERE user_id=? AND work_date=?").all(tk.id, today)) {
        _tdb.prepare("DELETE FROM time_entry_breaks WHERE time_entry_id=?").run(te.id);
        try { _tdb.prepare("DELETE FROM staff_alerts WHERE time_entry_id=?").run(te.id); } catch {}
        _tdb.prepare("DELETE FROM time_entries WHERE id=?").run(te.id);
      }
      // A clocked-out entry spanning ~10:00–15:00 local (18:00–23:00Z in PST) so a midday break fits.
      const tkEntry = _tdb.prepare("INSERT INTO time_entries (user_id,location_id,work_date,clock_in,clock_out,scheduled_minutes,worked_minutes,opened_by) VALUES (?,?,?,?,?,?,?,?)")
        .run(tk.id, loc1, today, `${today}T18:00:00.000Z`, `${today}T23:00:00.000Z`, 300, 300, mgr.user.id).lastInsertRowid;
      const eid = Number(tkEntry);
      r = await fetch(base + `/api/timeclock/entry/${eid}/break`, { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ start: '12:00', end: '12:30' }) });
      const tb = await j(r);
      check('manager records an actual break (30m → 20 over)', r.status === 200 && tb.start === '12:00' && tb.end === '12:30' && tb.minutes === 30 && tb.over_min === 20, JSON.stringify(tb));
      let tbd = await j(await fetch(base + `/api/timeclock/board?location_id=${loc1}&date=${today}`, { headers: H(mgr.token) }));
      check('board entry carries the taken break', (((tbd.entries.find(e => e.id === eid) || {}).taken_breaks) || []).some(b => b.start === '12:00' && b.end === '12:30'), JSON.stringify((tbd.entries.find(e => e.id === eid) || {}).taken_breaks));
      r = await fetch(base + `/api/timeclock/entry/${eid}/break/${tb.id}`, { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ start: '12:00', end: '12:15' }) });
      const tbe = await j(r);
      check('manager edits the break (now 15m → 5 over)', r.status === 200 && tbe.minutes === 15 && tbe.over_min === 5, JSON.stringify(tbe));
      r = await fetch(base + `/api/timeclock/entry/${eid}/break`, { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ start: '16:00', end: '16:10' }) });
      check('break outside the clock window rejected (400)', r.status === 400, 'status=' + r.status);
      r = await fetch(base + `/api/timeclock/entry/${eid}/break`, { method: 'POST', headers: H(emp.token), body: JSON.stringify({ start: '13:00', end: '13:10' }) });
      check('non-manager cannot record a break (403)', r.status === 403, 'status=' + r.status);
      r = await fetch(base + `/api/timeclock/entry/${eid}/break/${tb.id}`, { method: 'DELETE', headers: H(mgr.token) });
      check('manager removes the taken break', r.status === 200, await r.text());
      tbd = await j(await fetch(base + `/api/timeclock/board?location_id=${loc1}&date=${today}`, { headers: H(mgr.token) }));
      check('removed taken break gone from the board entry', !(((tbd.entries.find(e => e.id === eid) || {}).taken_breaks) || []).length, 'ok');
      // Worked hours unchanged by the break (paid policy).
      check('recording a break did NOT change worked minutes', (tbd.entries.find(e => e.id === eid) || {}).worked_minutes === 300, JSON.stringify((tbd.entries.find(e => e.id === eid) || {}).worked_minutes));
      // cleanup
      _tdb.prepare("DELETE FROM time_entry_breaks WHERE time_entry_id=?").run(eid);
      try { _tdb.prepare("DELETE FROM staff_alerts WHERE time_entry_id=?").run(eid); } catch {}
      _tdb.prepare("DELETE FROM time_entries WHERE id=?").run(eid);
    }

    // ── Adjusting an entry's scheduled hours must NOT collapse a split shift or drop the job ──
    { const _adb = require('../db/database');
      const sp = _adb.prepare("SELECT id FROM users WHERE location_id=? AND is_active=1 AND id<>? AND role<>'owner' ORDER BY id DESC LIMIT 1").get(loc1, emp.user.id);
      for (const te of _adb.prepare("SELECT id FROM time_entries WHERE user_id=? AND work_date=?").all(sp.id, today)) { _adb.prepare("DELETE FROM time_entry_breaks WHERE time_entry_id=?").run(te.id); try { _adb.prepare("DELETE FROM staff_alerts WHERE time_entry_id=?").run(te.id); } catch {} _adb.prepare("DELETE FROM time_entries WHERE id=?").run(te.id); }
      for (const s of _adb.prepare("SELECT id FROM shifts WHERE user_id=? AND location_id=? AND shift_date=?").all(sp.id, loc1, today)) { _adb.prepare("DELETE FROM shift_jobs WHERE shift_id=?").run(s.id); _adb.prepare("DELETE FROM shift_breaks WHERE shift_id=?").run(s.id); _adb.prepare("DELETE FROM shifts WHERE id=?").run(s.id); }
      const jobId = (_adb.prepare("SELECT id FROM jobs WHERE name='Server' AND is_active=1 LIMIT 1").get() || _adb.prepare("SELECT id FROM jobs WHERE is_active=1 LIMIT 1").get()).id;
      const s1 = Number(_adb.prepare("INSERT INTO shifts (user_id,location_id,shift_date,start_time,end_time,kind) VALUES (?,?,?,?,?, 'work')").run(sp.id, loc1, today, '09:00', '13:00').lastInsertRowid);
      const s2 = Number(_adb.prepare("INSERT INTO shifts (user_id,location_id,shift_date,start_time,end_time,kind) VALUES (?,?,?,?,?, 'work')").run(sp.id, loc1, today, '17:00', '21:00').lastInsertRowid);
      _adb.prepare("INSERT INTO shift_jobs (shift_id, job_id) VALUES (?,?)").run(s1, jobId);
      _adb.prepare("INSERT INTO shift_jobs (shift_id, job_id) VALUES (?,?)").run(s2, jobId);
      // Entry clocked into block 1 (09:05–13:00 PST = 17:05–21:00Z).
      const eid2 = Number(_adb.prepare("INSERT INTO time_entries (user_id,location_id,work_date,clock_in,clock_out,scheduled_minutes,worked_minutes,opened_by) VALUES (?,?,?,?,?,?,?,?)").run(sp.id, loc1, today, `${today}T17:05:00.000Z`, `${today}T21:00:00.000Z`, 240, 235, mgr.user.id).lastInsertRowid);
      r = await fetch(base + `/api/timeclock/entry/${eid2}`, { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ start_time: '09:00', end_time: '13:30' }) });
      check('adjust entry hours succeeds', r.status === 200, await r.text());
      const after = _adb.prepare("SELECT id, start_time, end_time, (SELECT COUNT(*) FROM shift_jobs sj WHERE sj.shift_id=shifts.id) nj FROM shifts WHERE user_id=? AND location_id=? AND shift_date=? AND kind='work' ORDER BY start_time").all(sp.id, loc1, today);
      check('adjust keeps the split shift (2 blocks) + job, changes only block 1', after.length === 2 && after[0].start_time === '09:00' && after[0].end_time === '13:30' && after[0].nj === 1 && after[1].start_time === '17:00' && after[1].end_time === '21:00' && after[1].nj === 1, JSON.stringify(after));
      // Split shift, ONE block punched (eid2 is the 09:00 block): the board keeps the OTHER (17:00) block
      // visible as "not clocked in" — it must not vanish just because they punched the first shift.
      { const bd = await j(await fetch(base + `/api/timeclock/board?location_id=${loc1}&date=${today}`, { headers: H(mgr.token) }));
        const niSp = bd.not_in.find(x => x.user_id === sp.id);
        check('split shift: punched block in entries, UNPUNCHED block still shows in not_in', bd.entries.some(e => e.user_id === sp.id) && !!niSp && niSp.blocks.some(b => b.start === '17:00') && !niSp.blocks.some(b => b.start === '09:00'), JSON.stringify({ inEntries: bd.entries.some(e => e.user_id === sp.id), ni: niSp && niSp.blocks }));
      }
      // A manager can record the MISSED second (evening) shift — a non-overlapping 2nd entry is allowed.
      r = await fetch(base + '/api/timeclock/entry', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, user_id: sp.id, work_date: today, clock_in: '17:00', clock_out: '21:00' }) });
      const sp2 = await j(r);
      check('non-overlapping 2nd entry allowed (record the missed evening shift)', r.status === 200 && sp2.success === true && !!sp2.id, JSON.stringify(sp2));
      // But a new entry OVERLAPPING an existing one is still rejected (Adjust that entry instead).
      r = await fetch(base + '/api/timeclock/entry', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, user_id: sp.id, work_date: today, clock_in: '10:00', clock_out: '12:00' }) });
      check('overlapping manual entry still rejected (409)', r.status === 409, 'status=' + r.status);
      // Regression (edit/Adjust path): same guard — a clock-out before the clock-in is rejected
      // instead of silently rolling a full day forward (eid2 is punched 09:05 PST).
      r = await fetch(base + `/api/timeclock/entry/${eid2}`, { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ clock_out: '09:00' }) });
      check('adjust: clock-out before clock-in is rejected (not rolled to ~24h)', r.status === 400, 'status=' + r.status);
      r = await fetch(base + `/api/timeclock/entry/${eid2}`, { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ clock_in: '22:00', clock_out: '02:00' }) });
      check('adjust: genuine overnight correction (22:00→02:00) accepted', r.status === 200, await r.text());
      { const eb = _adb.prepare('SELECT worked_minutes FROM time_entries WHERE id=?').get(eid2);
        check('adjust: overnight worked is ~4h (240 min)', !!eb && eb.worked_minutes === 240, 'w=' + (eb && eb.worked_minutes)); }
      // Cuong-case regression: an entry with a STALE next-day clock-out; editing only the clock-in
      // must not leave a ~28h span (the manager-typo path that produced e1202 in prod).
      { const tmr = new Date(today + 'T00:00:00'); tmr.setDate(tmr.getDate() + 1);
        const tmrISO = `${tmr.getFullYear()}-${String(tmr.getMonth() + 1).padStart(2, '0')}-${String(tmr.getDate()).padStart(2, '0')}`;
        _adb.prepare('UPDATE time_entries SET clock_in=?, clock_out=? WHERE id=?').run(`${today}T18:20:00.000Z`, `${tmrISO}T23:00:00.000Z`, eid2);
        r = await fetch(base + `/api/timeclock/entry/${eid2}`, { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ clock_in: '10:20' }) });
        check('adjust: editing only clock-in with a stale next-day clock-out is rejected (no ~28h)', r.status === 400, 'status=' + r.status); }
      if (sp2 && sp2.id) { _adb.prepare("DELETE FROM time_entry_breaks WHERE time_entry_id=?").run(sp2.id); try { _adb.prepare("DELETE FROM staff_alerts WHERE time_entry_id=?").run(sp2.id); } catch {} _adb.prepare("DELETE FROM time_entries WHERE id=?").run(sp2.id); }
      _adb.prepare("DELETE FROM time_entry_breaks WHERE time_entry_id=?").run(eid2);
      try { _adb.prepare("DELETE FROM staff_alerts WHERE time_entry_id=?").run(eid2); } catch {}
      _adb.prepare("DELETE FROM time_entries WHERE id=?").run(eid2);
      for (const s of after) { _adb.prepare("DELETE FROM shift_jobs WHERE shift_id=?").run(s.id); _adb.prepare("DELETE FROM shifts WHERE id=?").run(s.id); }
    }

    // ── Break clock-out / clock-in (kiosk): break vs end-shift, 10-min over-limit, reminder sweep ──
    const _bdb = require('../db/database');
    let bslug = (_bdb.prepare("SELECT slug FROM locations WHERE id=?").get(loc1) || {}).slug;
    if (!bslug) { bslug = 'loc1-break-test'; _bdb.prepare("UPDATE locations SET slug=? WHERE id=?").run(bslug, loc1); }
    const bEmp = _bdb.prepare("SELECT id, employee_code FROM users WHERE location_id=? AND employee_code IS NOT NULL AND is_active=1 AND employee_code<>'PHN-0014' LIMIT 1").get(loc1);
    const bTz = (_bdb.prepare("SELECT timezone FROM locations WHERE id=?").get(loc1) || {}).timezone || 'America/Los_Angeles';
    const bParts = new Intl.DateTimeFormat('en-CA', { timeZone: bTz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
    const bToday = `${bParts.find(x => x.type === 'year').value}-${bParts.find(x => x.type === 'month').value}-${bParts.find(x => x.type === 'day').value}`;
    _bdb.prepare("DELETE FROM time_entries WHERE user_id=? AND location_id=? AND work_date=?").run(bEmp.id, loc1, bToday);
    const bEntryId = _bdb.prepare("INSERT INTO time_entries (user_id, location_id, work_date, clock_in, scheduled_minutes) VALUES (?,?,?,?,480)").run(bEmp.id, loc1, bToday, new Date(Date.now() - 3600000).toISOString()).lastInsertRowid;
    const kpunch = (body) => fetch(base + `/api/timeclock/kiosk/${encodeURIComponent(bslug)}/punch`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ employee_code: bEmp.employee_code }, body)) });
    let bres = await j(await kpunch({ action: 'out' }));
    check('clock-out asks: break or end of shift', bres.choose === true && Array.isArray(bres.options), JSON.stringify(bres));
    bres = await j(await kpunch({ action: 'out', kind: 'break' }));
    check('clock out for a break starts a break (shift stays open)', bres.success === true && bres.action === 'break_out' && _bdb.prepare("SELECT clock_out FROM time_entries WHERE id=?").get(bEntryId).clock_out === null, JSON.stringify(bres));
    const bstate = await j(await fetch(base + `/api/timeclock/kiosk/${encodeURIComponent(bslug)}/state`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ employee_code: bEmp.employee_code }) }));
    check('kiosk state reports on_break (clock-in only, no clock-out)', bstate.on_break === true && bstate.can_in === true && bstate.can_out === false, JSON.stringify(bstate));
    check('state shows the break isn’t finished yet (minutes left)', bstate.break_ready === false && bstate.break_min_left >= 1 && bstate.break_min_min === 10, JSON.stringify({ ready: bstate.break_ready, left: bstate.break_min_left }));
    r = await kpunch({ action: 'out', kind: 'shift' });
    check('cannot end the shift while on break (409)', r.status === 409, 'status=' + r.status);
    const brkId = _bdb.prepare("SELECT id FROM time_entry_breaks WHERE time_entry_id=? AND break_in_at IS NULL").get(bEntryId).id;
    // Minimum break: clocking in before 10 min is blocked (break stays open; tells them how long is left).
    const bEarly = await j(await kpunch({ action: 'in' }));
    check('clock-in before the 10-min break is finished is blocked, with minutes left', bEarly.break_wait === true && bEarly.min_left >= 1 && _bdb.prepare("SELECT break_in_at FROM time_entry_breaks WHERE id=?").get(brkId).break_in_at === null, JSON.stringify({ bw: bEarly.break_wait, left: bEarly.min_left }));
    _bdb.prepare("UPDATE time_entry_breaks SET break_out_at=? WHERE id=?").run(new Date(Date.now() - 12 * 60000).toISOString(), brkId);
    require('../routes/timeclock').sweepBreakReturnReminders();
    check('break-return reminder fires once past the 10-min limit', _bdb.prepare("SELECT reminded_10 FROM time_entry_breaks WHERE id=?").get(brkId).reminded_10 === 1);
    bres = await j(await kpunch({ action: 'in' }));
    check('clock in from break → "welcome back" + over-limit minutes', bres.action === 'break_in' && bres.welcome === true && bres.break_minutes >= 12 && bres.over_limit_min >= 2, JSON.stringify(bres));
    check('break return does NOT end the shift', _bdb.prepare("SELECT clock_out FROM time_entries WHERE id=?").get(bEntryId).clock_out === null);
    bres = await j(await kpunch({ action: 'out', kind: 'shift' }));
    check('end shift after a break clocks out for the day', bres.success === true && bres.action === 'out' && _bdb.prepare("SELECT clock_out FROM time_entries WHERE id=?").get(bEntryId).clock_out !== null, JSON.stringify(bres));
    const bts = await j(await fetch(base + `/api/reports/timesheets?location_id=${loc1}&start=${bToday}&end=${bToday}`, { headers: H(mgr.token) }));
    const btsRow = (bts.by_staff || []).find(s => s.user_id === bEmp.id);
    check('timesheet shows total break minutes for the day (hours unchanged)', !!btsRow && btsRow.break_minutes >= 12 && btsRow.break_over_minutes >= 2, JSON.stringify(btsRow && { b: btsRow.break_minutes, o: btsRow.break_over_minutes }));

    // ── Missed-break tracking + break-compliance report (durable, for performance review) ──────
    const tmcMB = require('../routes/timeclock');
    const mbDate = (() => { const x = new Date(bToday + 'T12:00:00'); x.setDate(x.getDate() - 2); return x.toISOString().slice(0, 10); })();
    // Fresh scenario for bEmp on a fully-past day: a work shift with one scheduled break at 14:00,
    // and a completed entry that day with NO break taken → that scheduled break was missed.
    _bdb.prepare("DELETE FROM missed_breaks WHERE user_id=? AND work_date=?").run(bEmp.id, mbDate);
    for (const id of _bdb.prepare("SELECT id FROM time_entries WHERE user_id=? AND work_date=?").all(bEmp.id, mbDate).map(r => r.id)) {
      _bdb.prepare("DELETE FROM time_entry_breaks WHERE time_entry_id=?").run(id); _bdb.prepare("DELETE FROM time_entries WHERE id=?").run(id);
    }
    for (const id of _bdb.prepare("SELECT id FROM shifts WHERE user_id=? AND location_id=? AND shift_date=?").all(bEmp.id, loc1, mbDate).map(r => r.id)) {
      _bdb.prepare("DELETE FROM shift_breaks WHERE shift_id=?").run(id); _bdb.prepare("DELETE FROM shifts WHERE id=?").run(id);
    }
    const mbShift = _bdb.prepare("INSERT INTO shifts (user_id, location_id, shift_date, start_time, end_time, kind) VALUES (?,?,?,?,?,'work')").run(bEmp.id, loc1, mbDate, '09:00', '17:00');
    _bdb.prepare("INSERT INTO shift_breaks (shift_id, start_time) VALUES (?, '14:00')").run(mbShift.lastInsertRowid);
    _bdb.prepare("INSERT INTO time_entries (user_id, location_id, work_date, clock_in, clock_out, scheduled_minutes, worked_minutes, late_minutes, opened_by) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(bEmp.id, loc1, mbDate, mbDate + 'T17:00:00.000Z', mbDate + 'T18:00:00.000Z', 480, 480, 0, bEmp.id);
    tmcMB.sweepMissedBreaks();
    const mbRow = _bdb.prepare("SELECT * FROM missed_breaks WHERE user_id=? AND work_date=?").get(bEmp.id, mbDate);
    check('missed-break sweep records an untaken scheduled break (durable)', !!mbRow && mbRow.scheduled_time === '14:00', JSON.stringify(mbRow || null));
    tmcMB.sweepMissedBreaks();
    const mbCnt = _bdb.prepare("SELECT COUNT(*) c FROM missed_breaks WHERE user_id=? AND work_date=?").get(bEmp.id, mbDate).c;
    check('missed-break sweep is idempotent (no duplicate on re-run)', mbCnt === 1, 'count=' + mbCnt);
    const bcomp = await j(await fetch(base + `/api/reports/break-compliance?location_id=${loc1}&start=${mbDate}&end=${bToday}`, { headers: H(mgr.token) }));
    check('break-compliance report ok + shape', Array.isArray(bcomp.by_staff) && Array.isArray(bcomp.incidents) && typeof bcomp.total_missed === 'number' && typeof bcomp.total_long === 'number', JSON.stringify({ bs: Array.isArray(bcomp.by_staff), inc: Array.isArray(bcomp.incidents) }));
    const bcMine = (bcomp.by_staff || []).find(s => s.user_id === bEmp.id);
    check('break-compliance counts the missed and the long break for the staffer', !!bcMine && bcMine.missed >= 1 && bcMine.long >= 1, JSON.stringify(bcMine || null));
    check('break-compliance lists a missed-break incident with its scheduled time', (bcomp.incidents || []).some(i => i.user_id === bEmp.id && i.type === 'missed' && i.time === '14:00'));

    // ── Regression: a NO-SHOW must never be counted as a missed break ────────────────────────────
    // Rule: "scheduled to work but didn't show up → no missed break." Covers the full-day no-show AND
    // the split-shift case (one block worked, another block a no-show the same day/location).
    const rbDate = (() => { const x = new Date(bToday + 'T12:00:00'); x.setDate(x.getDate() - 1); return x.toISOString().slice(0, 10); })();
    const mkTmpUser = (nm, sfx) => {
      _bdb.prepare("DELETE FROM users WHERE name=?").run(nm);
      return Number(_bdb.prepare("INSERT INTO users (name, role, location_id, is_active, email, password_hash, employee_code) VALUES (?, 'server', ?, 1, ?, 'x', ?)")
        .run(nm, loc1, 'rb' + sfx + Date.now() + '@x.invalid', 'RB' + sfx + String(Date.now()).slice(-6)).lastInsertRowid);
    };
    // (a) Split shift: WORKED 09:00–13:00 (break 11:00, not taken) + NO-SHOW 17:00–21:00 (break 19:00).
    const rbSplit = mkTmpUser('ZZ Regr Split NoShow', 'S');
    const rbA = _bdb.prepare("INSERT INTO shifts (user_id, location_id, shift_date, start_time, end_time, kind, published) VALUES (?,?,?,?,?, 'work', 1)").run(rbSplit, loc1, rbDate, '09:00', '13:00');
    _bdb.prepare("INSERT INTO shift_breaks (shift_id, start_time) VALUES (?, '11:00')").run(rbA.lastInsertRowid);
    const rbB = _bdb.prepare("INSERT INTO shifts (user_id, location_id, shift_date, start_time, end_time, kind, published) VALUES (?,?,?,?,?, 'work', 1)").run(rbSplit, loc1, rbDate, '17:00', '21:00');
    _bdb.prepare("INSERT INTO shift_breaks (shift_id, start_time) VALUES (?, '19:00')").run(rbB.lastInsertRowid);
    // Worked block A only: a completed entry whose clock-in (18:00Z ≈ 10:00 PT) lands inside block A's
    // window and NOT block B's, no break taken. No entry at all for block B → block B is a no-show.
    _bdb.prepare("INSERT INTO time_entries (user_id, location_id, work_date, clock_in, clock_out, scheduled_minutes, worked_minutes, late_minutes, opened_by) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(rbSplit, loc1, rbDate, rbDate + 'T18:00:00.000Z', rbDate + 'T20:00:00.000Z', 240, 240, 0, rbSplit);
    tmcMB.sweepMissedBreaks();
    const rbMissed = _bdb.prepare("SELECT scheduled_time FROM missed_breaks WHERE user_id=? AND work_date=? ORDER BY scheduled_time").all(rbSplit, rbDate).map(r => r.scheduled_time);
    check('split shift: the WORKED block’s untaken break IS counted missed (11:00)', rbMissed.length === 1 && rbMissed[0] === '11:00', JSON.stringify(rbMissed));
    check('split shift: the NO-SHOWED block’s break is NOT counted missed (no 19:00)', !rbMissed.includes('19:00'), JSON.stringify(rbMissed));
    // (b) Full-day no-show: scheduled 09:00–17:00 with a 14:00 break, never clocked in → zero missed.
    const rbFull = mkTmpUser('ZZ Regr Full NoShow', 'F');
    const rbF = _bdb.prepare("INSERT INTO shifts (user_id, location_id, shift_date, start_time, end_time, kind, published) VALUES (?,?,?,?,?, 'work', 1)").run(rbFull, loc1, rbDate, '09:00', '17:00');
    _bdb.prepare("INSERT INTO shift_breaks (shift_id, start_time) VALUES (?, '14:00')").run(rbF.lastInsertRowid);
    tmcMB.sweepMissedBreaks();
    const rbFullMissed = _bdb.prepare("SELECT COUNT(*) c FROM missed_breaks WHERE user_id=? AND work_date=?").get(rbFull, rbDate).c;
    check('full no-show (never clocked in) gets NO missed break', rbFullMissed === 0, 'missed=' + rbFullMissed);
    // (c) Stale pre-fix rows: a missed_breaks row previously recorded against the NO-SHOWED block's break
    // (as the old sweep did before the attended-shift guard) must be purged by cleanupNoShowMissedBreaks,
    // while the WORKED block's legit missed break survives. This is what clears already-affected staff.
    const rbBbreakId = _bdb.prepare("SELECT id FROM shift_breaks WHERE shift_id=?").get(rbB.lastInsertRowid).id;
    _bdb.prepare("INSERT OR IGNORE INTO missed_breaks (user_id, location_id, work_date, shift_break_id, scheduled_time, time_entry_id) VALUES (?,?,?,?, '19:00', NULL)")
      .run(rbSplit, loc1, rbDate, rbBbreakId);
    const rbBefore = _bdb.prepare("SELECT scheduled_time FROM missed_breaks WHERE user_id=? AND work_date=? ORDER BY scheduled_time").all(rbSplit, rbDate).map(r => r.scheduled_time);
    tmcMB.cleanupNoShowMissedBreaks();
    const rbAfter = _bdb.prepare("SELECT scheduled_time FROM missed_breaks WHERE user_id=? AND work_date=? ORDER BY scheduled_time").all(rbSplit, rbDate).map(r => r.scheduled_time);
    check('cleanup: a stale missed break on a no-showed shift is purged (19:00 gone)', rbBefore.includes('19:00') && !rbAfter.includes('19:00'), JSON.stringify({ rbBefore, rbAfter }));
    check('cleanup: the attended shift’s legit missed break survives (11:00 kept)', rbAfter.length === 1 && rbAfter[0] === '11:00', JSON.stringify(rbAfter));
    // Cleanup the throwaway regression users and their rows.
    for (const uid of [rbSplit, rbFull]) {
      for (const id of _bdb.prepare("SELECT id FROM time_entries WHERE user_id=?").all(uid).map(r => r.id)) _bdb.prepare("DELETE FROM time_entry_breaks WHERE time_entry_id=?").run(id);
      _bdb.prepare("DELETE FROM time_entries WHERE user_id=?").run(uid);
      _bdb.prepare("DELETE FROM missed_breaks WHERE user_id=?").run(uid);
      _bdb.prepare("DELETE FROM no_shows WHERE user_id=?").run(uid);
      for (const id of _bdb.prepare("SELECT id FROM shifts WHERE user_id=?").all(uid).map(r => r.id)) _bdb.prepare("DELETE FROM shift_breaks WHERE shift_id=?").run(id);
      _bdb.prepare("DELETE FROM shifts WHERE user_id=?").run(uid);
      _bdb.prepare("DELETE FROM users WHERE id=?").run(uid);
    }

    // ── Alerts Log: ops alerts are archived (not flooded to Nha Le), searchable by date/staff/type ──
    {
      const _ldb = require('../db/database');
      const tmcA = require('../routes/timeclock');
      const nha = _ldb.prepare("SELECT id FROM users WHERE is_active=1 AND name LIKE 'Nha Le%' ORDER BY id LIMIT 1").get();
      // A fresh staffer at loc1 with a PUBLISHED shift YESTERDAY and no clock-in → a guaranteed no-show.
      const nsName = 'ZZ Alertlog NoShow';
      _ldb.prepare("DELETE FROM users WHERE name=?").run(nsName);
      const nsU = Number(_ldb.prepare("INSERT INTO users (name, role, location_id, is_active, email, password_hash, employee_code) VALUES (?, 'server', ?, 1, ?, 'x', ?)")
        .run(nsName, loc1, 'zzalertlog+' + Date.now() + '@x.invalid', 'ZZAL' + String(Date.now()).slice(-6)).lastInsertRowid);
      const yest = (() => { const x = new Date(bToday + 'T12:00:00'); x.setDate(x.getDate() - 1); return x.toISOString().slice(0, 10); })();
      _ldb.prepare("INSERT INTO shifts (user_id, location_id, shift_date, start_time, end_time, kind, published) VALUES (?,?,?,?,?, 'work', 1)").run(nsU, loc1, yest, '09:00', '17:00');
      const nhaMsgBefore = nha ? _ldb.prepare("SELECT COUNT(*) c FROM message_recipients mr JOIN messages m ON m.id=mr.message_id WHERE mr.user_id=? AND m.subject='No-show'").get(nha.id).c : 0;
      tmcA.sweepNoShows();
      const logRow = _ldb.prepare("SELECT * FROM ops_alerts WHERE staff_id=? AND type='No-show' ORDER BY id DESC LIMIT 1").get(nsU);
      check('timeclock alert is written to the Alerts Log', !!logRow && logRow.category === 'timeclock' && logRow.location_id === loc1 && /did not show up/i.test(logRow.body || ''), JSON.stringify(logRow && { cat: logRow.category, loc: logRow.location_id }));
      const nhaMsgAfter = nha ? _ldb.prepare("SELECT COUNT(*) c FROM message_recipients mr JOIN messages m ON m.id=mr.message_id WHERE mr.user_id=? AND m.subject='No-show'").get(nha.id).c : 0;
      check('Nha Le is NO LONGER CC’d on the alert (only the Alerts Log has it)', nhaMsgAfter === nhaMsgBefore, `${nhaMsgBefore}->${nhaMsgAfter}`);

      // Endpoint: owner (sees all) can read + filter by staff name, type and category.
      const al = await j(await fetch(base + `/api/reports/ops-alerts?start=${yest}&end=${bToday}&staff=Alertlog`, { headers: H(token) }));
      check('alerts-log endpoint returns the logged alert, filtered by staff name', Array.isArray(al.rows) && al.rows.some(r => r.staff_id === nsU && r.type === 'No-show') && al.total >= 1, JSON.stringify({ total: al.total, got: al.rows.length }));
      check('alerts-log endpoint reports available types/categories for the filters', Array.isArray(al.types) && al.types.includes('No-show') && Array.isArray(al.categories) && al.categories.includes('timeclock'), JSON.stringify({ types: al.types, cats: al.categories }));
      const alCat = await j(await fetch(base + `/api/reports/ops-alerts?start=${yest}&end=${bToday}&category=waitlist&staff=Alertlog`, { headers: H(token) }));
      check('alerts-log category filter excludes non-matching alerts', !alCat.rows.some(r => r.staff_id === nsU), 'rows=' + alCat.rows.length);

      // Location scoping: seed a loc2 alert; a store manager at loc1 must NOT see it, the owner must.
      const mkName = 'ZZ Alertlog Loc2';
      _ldb.prepare("INSERT INTO ops_alerts (alert_date, category, type, location_id, staff_id, staff_name, subject, body) VALUES (?,?,?,?,?,?,?,?)")
        .run(bToday, 'timeclock', 'Late', loc2, null, mkName, 'Late', 'seeded loc2 alert for scoping test');
      const ownerSees = await j(await fetch(base + `/api/reports/ops-alerts?start=${yest}&end=${bToday}&staff=Alertlog%20Loc2`, { headers: H(token) }));
      const mgrSees = await j(await fetch(base + `/api/reports/ops-alerts?start=${yest}&end=${bToday}&staff=Alertlog%20Loc2`, { headers: H(mgr.token) }));
      check('alerts-log: owner sees a loc2 alert, a loc1 manager does not (scoped)', ownerSees.rows.some(r => r.staff_name === mkName) && !mgrSees.rows.some(r => r.staff_name === mkName), JSON.stringify({ owner: ownerSees.rows.length, mgr: mgrSees.rows.length }));

      // Gating: a plain employee (no reports cap) is blocked.
      const alForbid = await fetch(base + '/api/reports/ops-alerts', { headers: H(emp.token) });
      check('alerts-log endpoint requires the reports cap (employee 403)', alForbid.status === 403, 'status=' + alForbid.status);

      // Cleanup.
      _ldb.prepare("DELETE FROM ops_alerts WHERE staff_id=? OR staff_name IN (?,?)").run(nsU, mkName, nsName);
      _ldb.prepare("DELETE FROM no_shows WHERE user_id=?").run(nsU);
      for (const m of _ldb.prepare("SELECT id FROM messages WHERE subject='No-show' AND sender_id=?").all(nsU)) { _ldb.prepare("DELETE FROM message_recipients WHERE message_id=?").run(m.id); _ldb.prepare("DELETE FROM messages WHERE id=?").run(m.id); }
      _ldb.prepare("DELETE FROM shifts WHERE user_id=?").run(nsU);
      _ldb.prepare("DELETE FROM users WHERE id=?").run(nsU);
    }

    // ── Time Clock board warnings: archived to the Alerts Log on creation, auto-cleared at end of day ──
    {
      const _cdb = require('../db/database');
      const tmcC = require('../routes/timeclock');
      const clName = 'ZZ ClearAlert Staff';
      _cdb.prepare("DELETE FROM users WHERE name=?").run(clName);
      const clU = Number(_cdb.prepare("INSERT INTO users (name, role, location_id, is_active, email, password_hash, employee_code) VALUES (?, 'server', ?, 1, ?, 'x', ?)")
        .run(clName, loc1, 'zzclear+' + Date.now() + '@x.invalid', 'ZZCL' + String(Date.now()).slice(-6)).lastInsertRowid);
      // Raise a board warning the way a short shift does (also archives it to the Alerts Log).
      tmcC.boardAlert(loc1, clU, 'short_shift', clName + ' clocked out 2h early.', null);
      const raised = _cdb.prepare("SELECT * FROM staff_alerts WHERE user_id=? ORDER BY id DESC LIMIT 1").get(clU);
      check('board warning is raised unresolved on the Time Clock board', !!raised && raised.resolved === 0 && raised.kind === 'short_shift');
      const opsRow = _cdb.prepare("SELECT * FROM ops_alerts WHERE staff_id=? AND type='Short shift' ORDER BY id DESC LIMIT 1").get(clU);
      check('board warning is archived to the Alerts Log the moment it is raised', !!opsRow && opsRow.category === 'timeclock' && opsRow.location_id === loc1,
        JSON.stringify(opsRow && { cat: opsRow.category, loc: opsRow.location_id, type: opsRow.type }));
      // Before the end-of-day clear hour → the sweep leaves the warning on the board.
      process.env.TC_ALERT_CLEAR_HOUR = '25';   // impossible hour → never "end of day"
      tmcC.sweepClearBoardAlerts();
      check('board warning stays before the end-of-day clear hour', _cdb.prepare("SELECT resolved FROM staff_alerts WHERE id=?").get(raised.id).resolved === 0);
      // End of day reached → the sweep resolves (clears) it from the board.
      process.env.TC_ALERT_CLEAR_HOUR = '0';     // 00:00 → any time is past end of day
      const clearedN = tmcC.sweepClearBoardAlerts();
      delete process.env.TC_ALERT_CLEAR_HOUR;
      check('end-of-day sweep auto-clears the board warning', _cdb.prepare("SELECT resolved FROM staff_alerts WHERE id=?").get(raised.id).resolved === 1 && clearedN >= 1, 'cleared=' + clearedN);
      check('the archived Alerts Log copy survives the board clear', !!_cdb.prepare("SELECT 1 FROM ops_alerts WHERE id=?").get(opsRow.id));
      // Cleanup.
      _cdb.prepare("DELETE FROM ops_alerts WHERE staff_id=?").run(clU);
      _cdb.prepare("DELETE FROM staff_alerts WHERE user_id=?").run(clU);
      _cdb.prepare("DELETE FROM users WHERE id=?").run(clU);
    }

    // ── Time Clock change history: who adjusted the time clock on a day ──
    {
      const _hdb = require('../db/database');
      const hName = 'ZZ History Staff';
      _hdb.prepare("DELETE FROM users WHERE name=?").run(hName);
      const hU = Number(_hdb.prepare("INSERT INTO users (name, role, location_id, is_active, email, password_hash, employee_code) VALUES (?, 'server', ?, 1, ?, 'x', ?)")
        .run(hName, loc1, 'zzhist+' + Date.now() + '@x.invalid', 'ZZHI' + String(Date.now()).slice(-6)).lastInsertRowid);
      const hDate = bToday;
      const hEntry = Number(_hdb.prepare("INSERT INTO time_entries (user_id, location_id, work_date, clock_in, clock_out, worked_minutes, scheduled_minutes) VALUES (?,?,?,?,?,?,480)")
        .run(hU, loc1, hDate, new Date(Date.now() - 8 * 3600000).toISOString(), new Date(Date.now() - 1 * 3600000).toISOString(), 420).lastInsertRowid);
      // Owner makes two changes: a rounding adjust, and an assigned-hours edit on the entry.
      const ar = await fetch(base + '/api/timeclock/adjust', { method: 'PUT', headers: H(token), body: JSON.stringify({ location_id: loc1, user_id: hU, work_date: hDate, adjusted_minutes: 465, note: 'rounded up' }) });
      check('history setup: hours adjust saved', ar.ok, 'status=' + ar.status);
      await fetch(base + `/api/timeclock/entry/${hEntry}`, { method: 'PUT', headers: H(token), body: JSON.stringify({ start_time: '09:00', end_time: '17:00' }) });
      const hist = await j(await fetch(base + `/api/timeclock/audit?location_id=${loc1}&date=${hDate}`, { headers: H(token) }));
      const adj = (hist.entries || []).find(e => e.action === 'time_adjust' && e.staff_id === hU);
      check('audit history lists the hours adjustment — who, staffer, value & note', !!adj && !!adj.actor_name && adj.staff_name === hName
        && adj.detail && adj.detail.adjusted_minutes === 465 && adj.detail.note === 'rounded up', JSON.stringify(adj && { actor: adj.actor_name, staff: adj.staff_name, min: adj.detail && adj.detail.adjusted_minutes }));
      check('audit history includes the entry edit (enriched with location+date)', (hist.entries || []).some(e => e.action === 'time_entry_edit' && e.staff_id === hU), JSON.stringify((hist.entries || []).map(e => e.action)));
      check('audit history echoes the requested day', hist.date === hDate && hist.location_id === loc1);
      const hForbid = await fetch(base + `/api/timeclock/audit?location_id=${loc1}&date=${hDate}`, { headers: H(emp.token) });
      check('audit history requires the manage cap (employee 403)', hForbid.status === 403, 'status=' + hForbid.status);
      // Cleanup (the entry edit messages the staffer → clear message_recipients before the user).
      const hMsgs = _hdb.prepare("SELECT message_id FROM message_recipients WHERE user_id=?").all(hU).map(r => r.message_id);
      _hdb.prepare("DELETE FROM message_recipients WHERE user_id=?").run(hU);
      for (const mid of hMsgs) { try { _hdb.prepare("DELETE FROM messages WHERE id=?").run(mid); } catch { /* shared message */ } }
      _hdb.prepare("DELETE FROM audit_log WHERE entity_id=?").run(hU);
      _hdb.prepare("DELETE FROM time_adjustments WHERE user_id=?").run(hU);
      _hdb.prepare("DELETE FROM time_entry_breaks WHERE time_entry_id=?").run(hEntry);
      _hdb.prepare("DELETE FROM time_entries WHERE user_id=?").run(hU);
      _hdb.prepare("DELETE FROM shifts WHERE user_id=?").run(hU);
      _hdb.prepare("DELETE FROM users WHERE id=?").run(hU);
    }

    // ── Worked-hours end-of-day sign-off (confirm / dispute / reminder + kiosk popups) ──────────
    // Use a plain employee (not a manage-cap leader) so a dispute has a distinct manager to message.
    const tmc2 = require('../routes/timeclock');
    const soStaff = _bdb.prepare("SELECT id, email, employee_code FROM users WHERE is_active=1 AND location_id=? AND role='employee' AND employee_code IS NOT NULL ORDER BY id LIMIT 1").get(loc1);
    const soYest = (() => { const x = new Date(bToday + 'T12:00:00'); x.setDate(x.getDate() - 1); return x.toISOString().slice(0, 10); })();
    // FK-safe purge of this staffer's entries for the two test dates (time_entry_breaks + staff_alerts reference time_entries).
    const soPurge = () => {
      const ids = _bdb.prepare("SELECT id FROM time_entries WHERE user_id=? AND work_date IN (?,?)").all(soStaff.id, bToday, soYest).map(r => r.id);
      if (!ids.length) return;
      const qs = ids.map(() => '?').join(',');
      _bdb.prepare(`DELETE FROM time_entry_breaks WHERE time_entry_id IN (${qs})`).run(...ids);
      _bdb.prepare(`DELETE FROM staff_alerts WHERE time_entry_id IN (${qs})`).run(...ids);
      _bdb.prepare(`DELETE FROM time_entries WHERE id IN (${qs})`).run(...ids);
    };
    soPurge();
    const soEntryId = _bdb.prepare("INSERT INTO time_entries (user_id, location_id, work_date, clock_in, clock_out, worked_minutes, scheduled_minutes) VALUES (?,?,?,?,?,?,480)")
      .run(soStaff.id, loc1, bToday, new Date(Date.now() - 8 * 3600000).toISOString(), new Date(Date.now() - 1 * 3600000).toISOString(), 420).lastInsertRowid;
    const HK = { 'X-Service-Key': 'dev-floorplan-key', 'Content-Type': 'application/json' };
    const soGet = async () => j(await fetch(base + `/api/timeclock/my-hours?as=${encodeURIComponent(soStaff.email)}&kind=weekly&anchor=${bToday}`, { headers: HK }));
    const soDay = (resp) => (resp.days || []).find(x => x.date === bToday) || {};
    let soResp = await soGet();
    check('My Hours marks a completed, not-signed-off day as pending', soDay(soResp).review_status === 'pending' && (soResp.signoff || {}).pending >= 1, JSON.stringify({ rs: soDay(soResp).review_status, pending: (soResp.signoff || {}).pending }));
    // The one-time Worked-Hours Acknowledgment gates the daily confirm: it must be signed first.
    const hcGate = await fetch(base + `/api/timeclock/my-hours/confirm?as=${encodeURIComponent(soStaff.email)}`, { method: 'POST', headers: HK, body: JSON.stringify({ date: bToday }) });
    check('confirm is gated until the acknowledgment is signed (409 needs_ack)', hcGate.status === 409 && (await hcGate.json().catch(() => ({}))).needs_ack === true, 'status=' + hcGate.status);
    const ackSign = await fetch(base + `/api/timeclock/my-hours/ack?as=${encodeURIComponent(soStaff.email)}`, { method: 'POST', headers: HK, body: JSON.stringify({ full_name: 'ZZ Smoke Staff', agree: true }) });
    const ackSignJson = await ackSign.json().catch(() => ({}));
    check('staff signs the one-time acknowledgment (PDF filed in documents)', ackSign.status === 200 && ackSignJson.document_id > 0, 'status=' + ackSign.status);
    check('signed acknowledgment is a PDF in the staff document folder', _bdb.prepare("SELECT mime FROM staff_documents WHERE id=?").get(ackSignJson.document_id || 0)?.mime === 'application/pdf');
    let hc = await fetch(base + `/api/timeclock/my-hours/confirm?as=${encodeURIComponent(soStaff.email)}`, { method: 'POST', headers: HK, body: JSON.stringify({ date: bToday }) });
    check('staff confirms a day’s worked hours', hc.status === 200 && _bdb.prepare("SELECT hours_confirmed FROM time_entries WHERE id=?").get(soEntryId).hours_confirmed === 1, 'status=' + hc.status);
    soResp = await soGet();
    check('confirmed day shows as confirmed + drops out of pending', soDay(soResp).review_status === 'confirmed', JSON.stringify(soDay(soResp).review_status));
    const msgBefore = _bdb.prepare("SELECT COUNT(*) c FROM messages WHERE subject='Worked-hours correction requested'").get().c;
    hc = await fetch(base + `/api/timeclock/my-hours/dispute?as=${encodeURIComponent(soStaff.email)}`, { method: 'POST', headers: HK, body: JSON.stringify({ date: bToday, note: 'ZZ smoke — I worked longer' }) });
    const dRow = _bdb.prepare("SELECT hours_confirmed, hours_disputed FROM time_entries WHERE id=?").get(soEntryId);
    const msgAfter = _bdb.prepare("SELECT COUNT(*) c FROM messages WHERE subject='Worked-hours correction requested'").get().c;
    check('staff reports a day as wrong → disputed + manager messaged', hc.status === 200 && dRow.hours_disputed === 1 && dRow.hours_confirmed === 0 && msgAfter > msgBefore, JSON.stringify({ status: hc.status, dRow, msgBefore, msgAfter }));
    soResp = await soGet();
    check('disputed day shows as reported', soDay(soResp).review_status === 'disputed', JSON.stringify(soDay(soResp).review_status));
    // Forgot-to-sign-off reminder sweep: reset to pending, force a sweep, expect one nudge + stamp.
    _bdb.prepare("UPDATE time_entries SET hours_confirmed=0, hours_disputed=0, hours_reminded_at=NULL WHERE id=?").run(soEntryId);
    const remBefore = _bdb.prepare("SELECT COUNT(*) c FROM messages WHERE subject='Confirm your worked hours'").get().c;
    tmc2.sweepHoursSignoffReminders({ force: true });
    check('sign-off reminder sweep nudges once + stamps reminded_at', !!_bdb.prepare("SELECT hours_reminded_at FROM time_entries WHERE id=?").get(soEntryId).hours_reminded_at && _bdb.prepare("SELECT COUNT(*) c FROM messages WHERE subject='Confirm your worked hours'").get().c > remBefore);
    // Kiosk popups: clock-in flags a prior unsigned day; clock-out (end shift) prompts to review hours.
    // Clear today's schedule for this staffer so the clock-in isn't rejected by the early-clock-in block.
    _bdb.prepare("DELETE FROM shifts WHERE user_id=? AND shift_date=?").run(soStaff.id, bToday);
    _bdb.prepare("INSERT INTO time_entries (user_id, location_id, work_date, clock_in, clock_out, worked_minutes, scheduled_minutes) VALUES (?,?,?,?,?,?,480)")
      .run(soStaff.id, loc1, soYest, new Date(Date.now() - 26 * 3600000).toISOString(), new Date(Date.now() - 19 * 3600000).toISOString(), 420);
    const kin = await j(await fetch(base + `/api/timeclock/kiosk/${encodeURIComponent(bslug)}/punch`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ employee_code: soStaff.employee_code, action: 'in', confirm: true }) }));
    check('clock-in reminds about a prior unsigned day', kin.success === true && kin.hours_review_pending && kin.hours_review_pending.date === soYest, JSON.stringify(kin.hours_review_pending));
    const kout = await j(await fetch(base + `/api/timeclock/kiosk/${encodeURIComponent(bslug)}/punch`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ employee_code: soStaff.employee_code, action: 'out', kind: 'shift', confirm: true }) }));
    check('clock-out at end of shift prompts to review hours', kout.success === true && kout.remind_hours === true, JSON.stringify({ a: kout.action, r: kout.remind_hours }));
    // cleanup every entry this block created for the sign-off staffer (FK-safe)
    soPurge();

    // ── Payroll / overtime approval + export ───────────────────────────────
    const p2 = (x) => String(x).padStart(2, '0');
    const dOff = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };
    const range = `location_id=${loc1}&start=${dOff(-8)}&end=${dOff(0)}`;
    const pr = await j(await fetch(base + `/api/timeclock/payroll?${range}`, { headers: H(mgr.token) }));
    check('payroll returns rules + scheduled + OT days', Array.isArray(pr.staff) && pr.rules.ot_after_h === 8 && pr.rules.ot_mult === 1.5 && Array.isArray(pr.ot_days) && 'scheduled_hours' in (pr.staff[0] || {}), JSON.stringify(pr.rules));
    const supName = 'Support Staff';
    const sup0 = pr.staff.find(s => s.name === supName);
    // Fixture: 10h (2h OT) + 13h (4h OT incl. 1h DT). Unapproved → pending, not counted.
    check('unapproved OT is pending and NOT counted', !!sup0 && sup0.ot_hours === 0 && sup0.dt_hours === 0 && sup0.ot_pending_hours === 6 && sup0.dt_pending_hours === 1, JSON.stringify(sup0));
    check('gross excludes unapproved OT (regular only)', !!sup0 && sup0.gross_pay === Math.round(16 * sup0.rate * 100) / 100, JSON.stringify({ gross: sup0.gross_pay, rate: sup0.rate }));
    const supDays = pr.ot_days.filter(d => d.name === supName);
    check('OT occurrences are listed for approval', supDays.length === 2 && supDays.every(d => d.approved === 0), JSON.stringify(supDays.map(d => d.work_date)));
    // Reports → Timesheets must split the SAME days right: OT = 8–12h band only, DT = past 12h, kept
    // SEPARATE (a 13h day → 4 OT + 1 DT, NOT 5 OT bundled). Fixture total: 16 reg / 6 OT / 1 DT.
    const tsRep = await j(await fetch(base + `/api/reports/timesheets?${range}`, { headers: H(mgr.token) }));
    const tsRsup = (tsRep.by_staff || []).find(s => s.name === supName);
    check('timesheet report splits OT/DT correctly (13h → 4 OT + 1 DT, not 5 OT)', !!tsRsup && tsRsup.reg_hours === 16 && tsRsup.ot_hours === 6 && tsRsup.dt_hours === 1, JSON.stringify(tsRsup && { reg: tsRsup.reg_hours, ot: tsRsup.ot_hours, dt: tsRsup.dt_hours }));
    check('report totals carry OT and DT separately', tsRep.total_ot_hours >= 6 && tsRep.total_dt_hours >= 1, JSON.stringify({ ot: tsRep.total_ot_hours, dt: tsRep.total_dt_hours }));
    // My Hours (self-view) must also surface double-time for a >12h day.
    const supU = _bdb.prepare("SELECT id, email FROM users WHERE name=? LIMIT 1").get(supName);
    const bigDay = supU && _bdb.prepare("SELECT work_date FROM time_entries WHERE user_id=? AND worked_minutes>720 ORDER BY work_date DESC LIMIT 1").get(supU.id);
    if (supU && supU.email && bigDay) {
      const mh = await j(await fetch(base + `/api/timeclock/my-hours?as=${encodeURIComponent(supU.email)}&kind=daily&anchor=${bigDay.work_date}`, { headers: { 'X-Service-Key': 'dev-floorplan-key' } }));
      const bd = (mh.days || []).find(x => x.date === bigDay.work_date);
      check('My Hours shows the 13h day as 4 OT + 1 DT with dt_pending_hours', !!bd && bd.ot_min === 240 && bd.dt_min === 60 && mh.totals.dt_pending_hours === 1, JSON.stringify({ day: bd && { ot: bd.ot_min, dt: bd.dt_min }, dtp: mh.totals && mh.totals.dt_pending_hours }));
    }
    // Approval requires a note.
    r = await fetch(base + '/api/timeclock/ot-approval', { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, user_id: supDays[0].user_id, work_date: supDays[0].work_date, approved: true }) });
    check('OT approval requires a note (400)', r.status === 400, 'status=' + r.status);
    // Manager cannot change the OT amount.
    r = await fetch(base + '/api/timeclock/ot-approval', { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, user_id: supDays[0].user_id, work_date: supDays[0].work_date, approved: true, note: 'ok', ot_minutes: 30 }) });
    check('manager cannot change OT amount (403)', r.status === 403, 'status=' + r.status);
    // Manager approves both OT days (with a note).
    for (const d of supDays) {
      r = await fetch(base + '/api/timeclock/ot-approval', { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, user_id: d.user_id, work_date: d.work_date, approved: true, note: 'Approved — covered a call-out' }) });
      check('manager approves an OT day', r.status === 200, await r.text());
    }
    const pr2 = await j(await fetch(base + `/api/timeclock/payroll?${range}`, { headers: H(mgr.token) }));
    const sup2 = pr2.staff.find(s => s.name === supName);
    check('approved OT now counts on payroll', sup2.ot_hours === 6 && sup2.dt_hours === 1 && sup2.ot_pending_hours === 0, JSON.stringify(sup2));
    const expectGross = Math.round((16 * sup2.rate + 6 * sup2.rate * 1.5 + 1 * sup2.rate * 2) * 100) / 100;
    check('gross now includes approved OT/DT', sup2.gross_pay === expectGross, JSON.stringify({ gross: sup2.gross_pay, expect: expectGross }));
    // Owner can change (reduce) the approved OT amount — trim one day by 1h (60 min).
    r = await fetch(base + '/api/timeclock/ot-approval', { method: 'PUT', headers: H(token), body: JSON.stringify({ location_id: loc1, user_id: supDays[0].user_id, work_date: supDays[0].work_date, approved: true, note: 'Trimmed 1h', ot_minutes: supDays[0].computed_ot_minutes - 60 }) });
    check('owner can change the approved OT amount', r.status === 200, await r.text());
    const pr3 = await j(await fetch(base + `/api/timeclock/payroll?${range}`, { headers: H(mgr.token) }));
    const sup3 = pr3.staff.find(s => s.name === supName);
    check('owner OT adjustment reflected (6h → 5h)', sup3.ot_hours === 5, JSON.stringify({ ot: sup3.ot_hours }));
    // Period ranges + RBAC.
    const mo = await j(await fetch(base + `/api/timeclock/payroll?location_id=${loc1}&start=${dOff(-8).slice(0, 8)}01&end=${dOff(0)}`, { headers: H(mgr.token) }));
    check('payroll accepts an arbitrary (monthly) range', !!mo.start && !!mo.end, JSON.stringify({ start: mo.start, end: mo.end }));
    r = await fetch(base + `/api/timeclock/payroll?location_id=${loc1}`, { headers: H(emp.token) });
    check('employee blocked from payroll (403)', r.status === 403, 'status=' + r.status);
    r = await fetch(base + '/api/timeclock/ot-approval', { method: 'PUT', headers: H(emp.token), body: JSON.stringify({ location_id: loc1, user_id: supDays[0].user_id, work_date: supDays[0].work_date, approved: true, note: 'x' }) });
    check('employee blocked from approving OT (403)', r.status === 403, 'status=' + r.status);
    r = await fetch(base + `/api/timeclock/payroll?location_id=${loc2}`, { headers: H(mgr.token) });
    check('manager blocked from another location payroll (403)', r.status === 403, 'status=' + r.status);

    // ── Floor plan (shared with the Waitlist Front Desk) ───────────────────
    const svc = (extra) => ({ 'Content-Type': 'application/json', 'X-Service-Key': 'dev-floorplan-key', ...(extra || {}) });
    const fp = await j(await fetch(base + `/api/floorplan?location_id=${loc1}`, { headers: H(mgr.token) }));
    check('floor plan: areas + tables + status + outline', Array.isArray(fp.areas) && fp.areas.some(a => a.tables.length) && Array.isArray(fp.room_outline) && fp.summary.tables > 0 && fp.can_edit === true, JSON.stringify(fp.summary));
    // Service-flow display buckets: every table carries a 4-colour `display` the Floor Plan paints by.
    check('floor plan: service-flow display buckets', Array.isArray(fp.display_statuses)
      && ['available', 'seated', 'awaiting_food', 'ready_to_pay', 'cleaning'].every(k => fp.display_statuses.includes(k))
      && fp.areas.flatMap(a => a.tables).every(t => fp.display_statuses.includes(t.display)), JSON.stringify(fp.display_statuses));
    const aTable = fp.areas.flatMap(a => a.tables).find(t => t.status === 'available');
    r = await fetch(base + `/api/floorplan/tables/${aTable.id}/seat`, { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ guest_name: 'Kim', party_size: 3 }) });
    check('seat a guest → table occupied', r.status === 200, await r.text());
    const fp2 = await j(await fetch(base + `/api/floorplan?location_id=${loc1}`, { headers: H(mgr.token) }));
    const seated = fp2.areas.flatMap(a => a.tables).find(t => t.id === aTable.id);
    check('seated table shows status + ETA', seated.status === 'waiting_to_order' && seated.occupied === true && seated.minutes_to_free > 0 && fp2.summary.occupied >= 1, JSON.stringify({ s: seated.status, m: seated.minutes_to_free }));
    r = await fetch(base + `/api/floorplan/tables/${aTable.id}/seat`, { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ guest_name: 'X' }) });
    check('cannot seat an occupied table (409)', r.status === 409, 'status=' + r.status);
    r = await fetch(base + `/api/floorplan/tables/${aTable.id}/status`, { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ status: 'waiting_to_pay' }) });
    check('advance table status', r.status === 200, await r.text());
    r = await fetch(base + `/api/floorplan/tables/${aTable.id}/status`, { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ status: 'available' }) });
    check('free the table (back to available)', r.status === 200, await r.text());
    // Layout editing — manager own location; RBAC.
    const fArea = await j(await fetch(base + '/api/floorplan/areas', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ name: 'Mezzanine' }) }));
    check('manager adds a floor area', fArea.success === true && !!fArea.id, JSON.stringify(fArea));
    r = await fetch(base + '/api/floorplan/room', { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, outline: [{ x: 5, y: 5 }, { x: 95, y: 5 }, { x: 95, y: 95 }, { x: 5, y: 95 }] }) });
    check('manager reshapes the room', r.status === 200, await r.text());
    r = await fetch(base + `/api/floorplan?location_id=${loc1}`, { headers: H(emp.token) });
    check('employee blocked from floor plan (403)', r.status === 403, 'status=' + r.status);
    r = await fetch(base + `/api/floorplan?location_id=${loc2}`, { headers: H(mgr.token) });
    check('manager blocked from another location floor plan (403)', r.status === 403, 'status=' + r.status);
    // Waitlist service key: can view + seat, cannot edit layout.
    r = await fetch(base + `/api/floorplan?location_id=${loc1}`, { headers: svc() });
    const svcFp = await j(r);
    check('service key can view the floor plan', r.status === 200 && svcFp.can_edit === false, 'status=' + r.status);
    const aTable2 = svcFp.areas.flatMap(a => a.tables).find(t => t.status === 'available');
    r = await fetch(base + `/api/floorplan/tables/${aTable2.id}/seat`, { method: 'PUT', headers: svc(), body: JSON.stringify({ guest_name: 'FrontDesk', party_size: 2 }) });
    check('service key can seat a guest', r.status === 200, await r.text());
    r = await fetch(base + '/api/floorplan/areas', { method: 'POST', headers: svc(), body: JSON.stringify({ location_id: loc1, name: 'Nope' }) });
    check('service key cannot edit layout (403)', r.status === 403, 'status=' + r.status);

    // ── Public full-screen Floor Board (TV display, no login, read-only) ───────
    const fbList = await j(await fetch(base + '/api/floorboard/locations'));
    check('floor board: public locations picker', fbList.ok === true && Array.isArray(fbList.locations) && fbList.locations.some(l => l.tables > 0), JSON.stringify((fbList.locations || []).length));
    const fbBoard = await j(await fetch(base + '/api/floorboard/board?slug=SanJose')); // case/hyphen-insensitive slug
    check('floor board: resolves a store by slug, no auth', fbBoard.ok === true && fbBoard.location && Array.isArray(fbBoard.areas) && fbBoard.areas.some(a => a.tables.length), JSON.stringify(fbBoard.location || {}));
    check('floor board: carries the 4-colour display buckets', Array.isArray(fbBoard.display_statuses)
      && fbBoard.areas.flatMap(a => a.tables).every(t => fbBoard.display_statuses.includes(t.display)), JSON.stringify(fbBoard.display_statuses));
    r = await fetch(base + '/api/floorboard/board?slug=not-a-store');
    check('floor board: unknown slug → 404', r.status === 404, 'status=' + r.status);

    // ── Guest-visit lifecycle (the six Service lists) ──────────────────────
    const V = '/api/visits';
    const vl = await j(await fetch(base + `${V}?location_id=${loc1}`, { headers: H(token) }));
    check('visit lists: seeded stages present', vl.summary.waiting >= 3 && vl.summary.seated >= 2 && vl.summary.in_service >= 3 && vl.summary.paying >= 1, JSON.stringify(vl.summary));
    check('visit lists: checks due surfaced', vl.summary.checks_due >= 1 && vl.lists.in_service.some(v => v.check_due), 'due=' + vl.summary.checks_due);
    check('visit lists: servers offered for assignment', Array.isArray(vl.servers) && vl.servers.length >= 1, 'servers=' + vl.servers.length);
    check('summary includes walk-ins today', typeof vl.summary.walkins_today === 'number' && vl.summary.walkins_today >= 0, 'w=' + vl.summary.walkins_today);
    const vAll = await j(await fetch(base + V, { headers: H(token) }));
    check('owner sees all-location visits', vAll.all_locations === true && (vAll.lists.waiting.length + vAll.lists.in_service.length) >= 3, JSON.stringify(vAll.summary));

    const fpNow = await j(await fetch(base + `/api/floorplan?location_id=${loc1}`, { headers: H(token) }));
    const freeT = fpNow.areas.flatMap(a => a.tables).filter(t => t.status === 'available');
    const [T1, T2, T3] = freeT;
    const srv = vl.servers[0];

    let cr = await j(await fetch(base + V, { method: 'POST', headers: H(token), body: JSON.stringify({ location_id: loc1, guest_name: 'Smoke Party', party_size: 2, source: 'walkin' }) }));
    check('create a waiting visit', cr.success === true && cr.visit.stage === 'waiting', JSON.stringify(cr.visit && cr.visit.stage));
    const vid = cr.id;
    let sd = await j(await fetch(base + `${V}/${vid}/seat`, { method: 'PUT', headers: H(token), body: JSON.stringify({ table_id: T1.id, check_interval_min: 10 }) }));
    check('seat a visit → seated + table', sd.visit && sd.visit.stage === 'seated' && sd.visit.table_label === T1.label, JSON.stringify(sd.visit && { s: sd.visit.stage, t: sd.visit.table_label }));
    const fpOcc = await j(await fetch(base + `/api/floorplan?location_id=${loc1}`, { headers: H(token) }));
    const occT = fpOcc.areas.flatMap(a => a.tables).find(t => t.id === T1.id);
    check('seating reflects on the floor plan', occT.occupied === true && occT.status === 'waiting_to_order', occT.status);
    check('seated table → "Seated" bucket', occT.display === 'seated', occT.display);
    const dup = await j(await fetch(base + V, { method: 'POST', headers: H(token), body: JSON.stringify({ location_id: loc1, guest_name: 'Dupe', party_size: 2 }) }));
    r = await fetch(base + `${V}/${dup.id}/seat`, { method: 'PUT', headers: H(token), body: JSON.stringify({ table_id: T1.id }) });
    check('cannot seat two parties at one table (409)', r.status === 409, 'status=' + r.status);

    let cl = await j(await fetch(base + `${V}/${vid}/claim`, { method: 'PUT', headers: H(token), body: JSON.stringify({ server_id: srv.id, server_name: srv.name }) }));
    check('claim → in_service + server + check timer', cl.visit && cl.visit.stage === 'in_service' && cl.visit.server_name === srv.name && cl.visit.minutes_to_check > 0, JSON.stringify(cl.visit && { s: cl.visit.stage, m: cl.visit.minutes_to_check }));
    const fpSrv = await j(await fetch(base + `/api/floorplan?location_id=${loc1}`, { headers: H(token) }));
    const srvT = fpSrv.areas.flatMap(a => a.tables).find(t => t.id === T1.id);
    check('in-service reflects on the floor plan (served)', srvT.status === 'served');
    check('in-service table → "Ready to pay" bucket', srvT.display === 'ready_to_pay', srvT.display);
    let ck = await j(await fetch(base + `${V}/${vid}/check`, { method: 'PUT', headers: H(token), body: JSON.stringify({ note: 'all good' }) }));
    check('log a check → count up + timer reset', ck.visit.check_count >= 1 && ck.visit.minutes_to_check > 0, JSON.stringify({ c: ck.visit.check_count }));
    r = await fetch(base + `${V}/${vid}/interval`, { method: 'PUT', headers: H(token), body: JSON.stringify({ check_interval_min: 7 }) });
    check('invalid check interval rejected (400)', r.status === 400, 'status=' + r.status);
    r = await fetch(base + `${V}/${vid}/interval`, { method: 'PUT', headers: H(token), body: JSON.stringify({ check_interval_min: 5 }) });
    check('set check interval (5 min)', r.status === 200, await r.text());
    let py = await j(await fetch(base + `${V}/${vid}/pay`, { method: 'PUT', headers: H(token), body: JSON.stringify({}) }));
    check('move to paying', py.visit.stage === 'paying', py.visit.stage);
    let dn = await j(await fetch(base + `${V}/${vid}/done`, { method: 'PUT', headers: H(token), body: JSON.stringify({}) }));
    check('done → visit done', dn.visit.stage === 'done', dn.visit.stage);
    const fpFree = await j(await fetch(base + `/api/floorplan?location_id=${loc1}`, { headers: H(token) }));
    check('done frees the table (available again)', fpFree.areas.flatMap(a => a.tables).find(t => t.id === T1.id).status === 'available');

    r = await fetch(base + `${V}/${dup.id}/cancel`, { method: 'PUT', headers: H(token), body: JSON.stringify({ reason: 'left' }) });
    check('cancel a waiting visit', r.status === 200, await r.text());

    const wi = await j(await fetch(base + V, { method: 'POST', headers: H(token), body: JSON.stringify({ location_id: loc1, guest_name: 'Mover', party_size: 2, table_id: T2.id }) }));
    check('walk-in seated directly (no wait)', wi.visit.stage === 'seated' && wi.visit.table_label === T2.label, JSON.stringify(wi.visit && wi.visit.stage));
    let tr = await j(await fetch(base + `${V}/${wi.id}/transfer`, { method: 'PUT', headers: H(token), body: JSON.stringify({ table_id: T3.id }) }));
    check('transfer to another table', tr.visit.table_label === T3.label, JSON.stringify(tr.visit && tr.visit.table_label));
    const fpTr = await j(await fetch(base + `/api/floorplan?location_id=${loc1}`, { headers: H(token) }));
    check('transfer frees the old table', fpTr.areas.flatMap(a => a.tables).find(t => t.id === T2.id).status === 'available');

    const det = await j(await fetch(base + `${V}/${vid}`, { headers: H(token) }));
    check('visit history logs every movement', Array.isArray(det.events) && det.events.length >= 5 && det.events.some(e => e.event === 'seated') && det.events.some(e => e.event === 'done'), 'n=' + (det.events || []).length);
    const rep = await j(await fetch(base + `${V}/reports/servers?location_id=${loc1}`, { headers: H(token) }));
    check('server performance report', Array.isArray(rep.servers) && rep.servers.length >= 1 && rep.servers[0].tables_served >= 1, 'n=' + (rep.servers || []).length);
    check('report includes tips_total', rep.servers.every(x => 'tips_total' in x));

    // Server flags (call for help / ready to bus), a tip at close, and the tally
    const fx = await j(await fetch(base + V, { method: 'POST', headers: H(token), body: JSON.stringify({ location_id: loc1, guest_name: 'Flags Test', party_size: 2, notes: 'Nut allergy' }) }));
    let hf = await j(await fetch(base + `${V}/${fx.id}/help`, { method: 'PUT', headers: H(token), body: JSON.stringify({ on: true }) }));
    check('raise a call-for-help flag', hf.visit.help_flag === true, JSON.stringify(hf.visit && hf.visit.help_flag));
    let bf = await j(await fetch(base + `${V}/${fx.id}/bus`, { method: 'PUT', headers: H(token), body: JSON.stringify({ on: true }) }));
    check('raise a ready-to-bus flag', bf.visit.bus_flag === true, JSON.stringify(bf.visit && bf.visit.bus_flag));
    const fl = await j(await fetch(base + `${V}?location_id=${loc1}`, { headers: H(token) }));
    check('flags surface in needs_help + to_bus', fl.summary.help >= 1 && fl.summary.to_bus >= 1 && fl.needs_help.some(v => v.id === fx.id) && fl.to_bus.some(v => v.id === fx.id), JSON.stringify({ h: fl.summary.help, b: fl.summary.to_bus }));
    check('note carried on the visit', fl.needs_help.find(v => v.id === fx.id).notes === 'Nut allergy');
    let cf = await j(await fetch(base + `${V}/${fx.id}/help`, { method: 'PUT', headers: H(token), body: JSON.stringify({ on: false }) }));
    check('clear the help flag', cf.visit.help_flag === false);
    let df = await j(await fetch(base + `${V}/${fx.id}/done`, { method: 'PUT', headers: H(token), body: JSON.stringify({ tip_amount: 12.5 }) }));
    check('done records an optional tip', df.visit.stage === 'done' && df.visit.tip_amount === 12.5, JSON.stringify(df.visit && df.visit.tip_amount));
    const tally = await j(await fetch(base + `${V}/me/tally?location_id=${loc1}&server_id=${srv.id}`, { headers: H(token) }));
    check('server tally: covers + tips + open tables', typeof tally.covers === 'number' && typeof tally.tips === 'number' && typeof tally.open_tables === 'number', JSON.stringify(tally));

    // ── Seated-visit cleanup + paid-table free-up (keeps the Service Flow board honest) ──
    try {
      const tsync = require('../lib/toastSync');
      const vdb = require("./../db/database");
      const tbls = vdb.prepare(`SELECT id,label FROM restaurant_tables rt WHERE location_id=? AND (rt.status IS NULL OR rt.status='available')
        AND NOT EXISTS (SELECT 1 FROM service_visits sv WHERE sv.table_id=rt.id AND sv.stage IN ('seated','in_service','paying')) ORDER BY rt.id DESC LIMIT 3`).all(loc1);
      const nowIso = new Date().toISOString();
      const bizToday = tsync.pacificToday();
      const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
      const insV = vdb.prepare("INSERT INTO service_visits (location_id, source, guest_name, party_size, stage, table_id, seated_at, created_at) VALUES (?,?,?,?,?,?,?,?)");
      const setTbl = (id, st) => vdb.prepare("UPDATE restaurant_tables SET status=? WHERE id=?").run(st, id);
      // A) seated + a Toast order opened after seating → visit resolved to 'done' (guest still eating, table stays)
      const vA = Number(insV.run(loc1, 'walkin', 'ZZ Seated Ordered', 2, 'seated', tbls[0].id, ago(30), ago(30)).lastInsertRowid);
      vdb.prepare("INSERT INTO toast_config (location_id,type,guid,name) VALUES (?,?,?,?)").run(loc1, 'table', 'ZZSEATTBL', tbls[0].label);
      vdb.prepare("INSERT INTO toast_orders (guid,location_id,business_date,opened_at,voided,deleted,table_guid,num_guests) VALUES (?,?,?,?,?,?,?,?)").run('ZZSEATORD', loc1, bizToday, ago(25), 0, 0, 'ZZSEATTBL', 2);
      check('resolveSeatedByOrders closes a seated table that got a Toast order (→ done)', tsync.resolveSeatedByOrders(loc1) >= 1 && vdb.prepare("SELECT stage FROM service_visits WHERE id=?").get(vA).stage === 'done');
      // B) seated 10h ago, no order → visit canceled AND the table reopened to available
      const vB = Number(insV.run(loc1, 'walkin', 'ZZ Seated Stale', 2, 'seated', tbls[1].id, ago(600), ago(600)).lastInsertRowid);
      setTbl(tbls[1].id, 'waiting_to_order');
      const nExpired = tsync.expireStaleSeated(loc1, { maxHours: 6 });
      check('expireStaleSeated cancels a stale seated visit (→ canceled) and frees the table', nExpired >= 1
        && vdb.prepare("SELECT stage FROM service_visits WHERE id=?").get(vB).stage === 'canceled'
        && vdb.prepare("SELECT status FROM restaurant_tables WHERE id=?").get(tbls[1].id).status === 'available');
      // C) a fresh seated visit is left alone
      const vC = Number(insV.run(loc1, 'walkin', 'ZZ Seated Fresh', 2, 'seated', tbls[0].id, nowIso, nowIso).lastInsertRowid);
      tsync.expireStaleSeated(loc1, { maxHours: 6 });
      check('expireStaleSeated leaves a fresh seated visit alone', vdb.prepare("SELECT stage FROM service_visits WHERE id=?").get(vC).stage === 'seated');
      // D) a PAID table (Toast order paid within the bus grace) → freed to available + visit done
      const vD = Number(insV.run(loc1, 'walkin', 'ZZ Paid Party', 2, 'seated', tbls[2].id, ago(60), ago(60)).lastInsertRowid);
      setTbl(tbls[2].id, 'waiting_to_order');
      vdb.prepare("INSERT INTO toast_config (location_id,type,guid,name) VALUES (?,?,?,?)").run(loc1, 'table', 'ZZPAIDTBL', tbls[2].label);
      vdb.prepare("INSERT INTO toast_orders (guid,location_id,business_date,opened_at,paid_at,voided,deleted,table_guid,num_guests) VALUES (?,?,?,?,?,?,?,?,?)").run('ZZPAIDORD', loc1, bizToday, ago(30), ago(1), 0, 0, 'ZZPAIDTBL', 2);
      const nFreed = tsync.freePaidTables(loc1);
      check('freePaidTables reopens a paid table (→ available) and closes its visit (→ done)', nFreed >= 1
        && vdb.prepare("SELECT status FROM restaurant_tables WHERE id=?").get(tbls[2].id).status === 'available'
        && vdb.prepare("SELECT stage FROM service_visits WHERE id=?").get(vD).stage === 'done');
      // E) the "Done" group only shows just-finished tables: a done visit >3 min old drops off the board
      const vOld = Number(insV.run(loc1, 'walkin', 'ZZ Done Old', 2, 'done', null, ago(60), ago(60)).lastInsertRowid);
      vdb.prepare("UPDATE service_visits SET done_at=? WHERE id=?").run(ago(30), vOld);
      const vNew = Number(insV.run(loc1, 'walkin', 'ZZ Done New', 2, 'done', null, ago(2), ago(2)).lastInsertRowid);
      vdb.prepare("UPDATE service_visits SET done_at=? WHERE id=?").run(nowIso, vNew);
      const dl = await j(await fetch(base + `/api/visits?location_id=${loc1}&include=done`, { headers: H(token) }));
      const doneIds = (dl.lists.done || []).map(v => v.id);
      check('Done board shows a just-finished table but drops one done >3 min ago', doneIds.includes(vNew) && !doneIds.includes(vOld), JSON.stringify({ shown_new: doneIds.includes(vNew), shown_old: doneIds.includes(vOld) }));
      vdb.prepare("DELETE FROM service_visits WHERE guest_name IN ('ZZ Done Old','ZZ Done New')").run();
      // Clean up so these fixtures don't pollute later (table-dependent) tests.
      vdb.prepare("UPDATE service_visits SET stage='canceled' WHERE guest_name LIKE 'ZZ %' AND stage NOT IN ('done','canceled')").run();
      tbls.forEach(t => setTbl(t.id, 'available'));
      vdb.prepare("DELETE FROM toast_orders WHERE guid IN ('ZZSEATORD','ZZPAIDORD')").run();
      vdb.prepare("DELETE FROM toast_config WHERE guid IN ('ZZSEATTBL','ZZPAIDTBL')").run();
    } catch (e) { check('seated-cleanup functions run', false, e.message); }

    // ── My Tasks (staff day-task assignments) ──────────────────────────────
    const sara = vl.servers.find(s => s.name === 'Sara Tran') || vl.servers[0];
    const st = await j(await fetch(base + `/api/stafftasks?user_id=${sara.id}`, { headers: svc() }));
    check('staff day tasks: assigned list', Array.isArray(st.tasks) && st.tasks.length >= 1 && 'done' in st.tasks[0], JSON.stringify(st.summary));
    const myTask = st.tasks.find(t => !t.done) || st.tasks[0];
    r = await fetch(base + `/api/stafftasks/${myTask.id}/done`, { method: 'PUT', headers: svc(), body: JSON.stringify({ done: true, user_id: sara.id }) });
    const doneRes = await j(r);
    check('mark my task done', r.status === 200 && doneRes.done === true, JSON.stringify(doneRes));
    r = await fetch(base + '/api/stafftasks');
    check('staff tasks require auth (401)', r.status === 401, 'status=' + r.status);
    const otherStaff = vl.servers.find(s => s.id !== sara.id);
    if (otherStaff) {
      r = await fetch(base + `/api/stafftasks/${myTask.id}/done`, { method: 'PUT', headers: svc(), body: JSON.stringify({ done: false, user_id: otherStaff.id }) });
      check('cannot complete a task that is not yours (403)', r.status === 403, 'status=' + r.status);
    }

    // ── Multiple proof photos per day task ─────────────────────────────────
    const photoHdr = (mime) => ({ 'X-Service-Key': 'dev-floorplan-key', 'Content-Type': mime });
    const upUrl = `/api/stafftasks/${myTask.id}/photo?user_id=${sara.id}`;
    r = await fetch(base + upUrl, { method: 'POST', headers: photoHdr('image/png'), body: Buffer.from('fake-png-bytes-1') });
    const up1 = await j(r);
    check('staff uploads proof photo #1', r.status === 200 && up1.count === 1, JSON.stringify(up1));
    r = await fetch(base + upUrl, { method: 'POST', headers: photoHdr('image/jpeg'), body: Buffer.from('fake-jpeg-bytes-2') });
    const up2 = await j(r);
    check('staff uploads proof photo #2 (append, not replace)', r.status === 200 && up2.count === 2, JSON.stringify(up2));
    r = await fetch(base + upUrl, { method: 'POST', headers: photoHdr('application/pdf'), body: Buffer.from('not-an-image') });
    check('non-image upload rejected (415)', r.status === 415, 'status=' + r.status);
    // Manager (any role in MANAGE) can list every photo on the task.
    const plist = await j(await fetch(base + `/api/stafftasks/${myTask.id}/photos`, { headers: H(mgr.token) }));
    check('manager lists all proof photos', plist.count === 2 && plist.photos.length === 2 && plist.photos.every(p => p.id && 'uploaded_by_name' in p), JSON.stringify(plist.count));
    r = await fetch(base + `/api/stafftasks/${myTask.id}/photo/${plist.photos[0].id}`, { headers: H(mgr.token) });
    check('manager fetches one photo by id (image bytes)', r.status === 200 && /^image\//.test(r.headers.get('content-type') || ''), 'ct=' + r.headers.get('content-type'));
    const stP = await j(await fetch(base + `/api/stafftasks?user_id=${sara.id}`, { headers: svc() }));
    check('staff task list carries photo_count', (stP.tasks.find(t => t.id === myTask.id) || {}).photo_count === 2, JSON.stringify((stP.tasks.find(t => t.id === myTask.id) || {}).photo_count));
    if (otherStaff) {
      r = await fetch(base + `/api/stafftasks/${myTask.id}/photos?user_id=${otherStaff.id}`, { headers: svc() });
      check('another staff cannot view your photos (403)', r.status === 403, 'status=' + r.status);
    }
    r = await fetch(base + `/api/stafftasks/${myTask.id}/photo/${plist.photos[0].id}`, { method: 'DELETE', headers: H(mgr.token) });
    const del = await j(r);
    check('manager removes one photo', r.status === 200 && del.count === 1, JSON.stringify(del));

    // ── Comments / feedback on a day task ──────────────────────────────────
    const cUrl = `/api/stafftasks/${myTask.id}/comment?user_id=${sara.id}`;
    r = await fetch(base + cUrl, { method: 'POST', headers: svc(), body: JSON.stringify({ body: 'Ran low on sanitizer, used the backup.', user_id: sara.id }) });
    const c1 = await j(r);
    check('staff adds a task comment', r.status === 200 && c1.count === 1 && c1.comment.body.includes('sanitizer'), JSON.stringify(c1.count));
    r = await fetch(base + cUrl, { method: 'POST', headers: svc(), body: JSON.stringify({ body: '   ', user_id: sara.id }) });
    check('empty comment rejected (400)', r.status === 400, 'status=' + r.status);
    // Manager leaves feedback on the same task.
    r = await fetch(base + `/api/stafftasks/${myTask.id}/comment`, { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ body: 'Thanks — I reordered sanitizer.' }) });
    const c2 = await j(r);
    check('manager adds feedback comment', r.status === 200 && c2.count === 2, JSON.stringify(c2.count));
    const clist = await j(await fetch(base + `/api/stafftasks/${myTask.id}/comments`, { headers: H(mgr.token) }));
    check('comment thread lists both with authors', clist.count === 2 && clist.comments.every(c => 'author_name' in c), JSON.stringify(clist.count));
    const stC = await j(await fetch(base + `/api/stafftasks?user_id=${sara.id}`, { headers: svc() }));
    check('staff task list carries comment_count', (stC.tasks.find(t => t.id === myTask.id) || {}).comment_count === 2, JSON.stringify((stC.tasks.find(t => t.id === myTask.id) || {}).comment_count));
    if (otherStaff) {
      r = await fetch(base + `/api/stafftasks/${myTask.id}/comments?user_id=${otherStaff.id}`, { headers: svc() });
      check('another staff cannot view comments (403)', r.status === 403, 'status=' + r.status);
    }
    // A staff member cannot delete the manager's comment; the author can delete their own.
    const mgrComment = clist.comments.find(c => String(c.author_id) === String(mgr.user.id));
    const saraComment = clist.comments.find(c => String(c.author_id) === String(sara.id));
    r = await fetch(base + `/api/stafftasks/${myTask.id}/comment/${mgrComment.id}?user_id=${sara.id}`, { method: 'DELETE', headers: svc() });
    check('staff cannot delete a manager comment (403)', r.status === 403, 'status=' + r.status);
    r = await fetch(base + `/api/stafftasks/${myTask.id}/comment/${saraComment.id}?user_id=${sara.id}`, { method: 'DELETE', headers: svc() });
    const cd = await j(r);
    check('staff deletes their own comment', r.status === 200 && cd.count === 1, JSON.stringify(cd));
    r = await fetch(base + `/api/stafftasks/${myTask.id}/comment/${mgrComment.id}`, { method: 'DELETE', headers: H(mgr.token) });
    check('manager removes a comment', r.status === 200, await r.text());

    // ── Location activity trail (merged Management + Staff-app, filterable) ──
    const act1 = await j(await fetch(base + `/api/locations/${loc1}/activity?range=all&limit=200`, { headers: H(token) }));
    check('owner sees location activity', Array.isArray(act1) && act1.length >= 1, 'n=' + (act1 || []).length);
    check('activity is scoped to the location', act1.every(a => a.location_id === loc1), 'leak');
    check('activity rows carry a source', act1.every(a => a.source === 'management' || a.source === 'frontdesk'), 'no source');
    check('activity accepts a range filter', Array.isArray(await j(await fetch(base + `/api/locations/${loc1}/activity?range=week`, { headers: H(token) }))));
    r = await fetch(base + `/api/locations/${loc1}/activity`, { headers: H(mgr.token) });
    check('manager sees own location activity', r.status === 200, 'status=' + r.status);
    r = await fetch(base + `/api/locations/${loc2}/activity`, { headers: H(mgr.token) });
    check('manager blocked from another location activity (403)', r.status === 403, 'status=' + r.status);
    r = await fetch(base + `/api/locations/${loc1}/activity`, { headers: H(emp.token) });
    check('employee blocked from location activity (403)', r.status === 403, 'status=' + r.status);

    // RBAC — store staff can read their OWN location's service lists (for "My Tables" in the
    // Management console), but not another location's.
    r = await fetch(base + `${V}?location_id=${loc1}`, { headers: H(emp.token) });
    check('store employee reads own-location service lists (My Tables, 200)', r.status === 200, 'status=' + r.status);
    r = await fetch(base + `${V}?location_id=${loc2}`, { headers: H(emp.token) });
    check('employee blocked from another location service lists (403)', r.status === 403, 'status=' + r.status);
    r = await fetch(base + `${V}?location_id=${loc2}`, { headers: H(mgr.token) });
    check('manager blocked from another location visits (403)', r.status === 403, 'status=' + r.status);
    const mgrV = await j(await fetch(base + V, { headers: H(mgr.token) }));
    check('manager sees only own location visits', mgrV.all_locations === false && mgrV.location && mgrV.location.id === loc1, JSON.stringify(mgrV.location));

    // Staff app (service key): Front Desk creates+seats, server claims
    const fpS = await j(await fetch(base + `/api/floorplan?location_id=${loc1}`, { headers: svc() }));
    const freeS = fpS.areas.flatMap(a => a.tables).filter(t => t.status === 'available');
    const cs = await j(await fetch(base + V, { method: 'POST', headers: svc(), body: JSON.stringify({ location_id: loc1, guest_name: 'SvcWalk', party_size: 2, source: 'walkin', actor_name: 'Host', actor_role: 'host' }) }));
    check('service key creates a visit', cs.success === true && cs.visit.stage === 'waiting', JSON.stringify(cs.visit && cs.visit.stage));
    r = await fetch(base + `${V}/${cs.id}/seat`, { method: 'PUT', headers: svc(), body: JSON.stringify({ location_id: loc1, table_id: freeS[0].id }) });
    check('service key seats a visit', r.status === 200, await r.text());
    r = await fetch(base + `${V}/${cs.id}/claim`, { method: 'PUT', headers: svc(), body: JSON.stringify({ location_id: loc1, server_id: srv.id, server_name: srv.name, actor_name: srv.name, actor_role: 'server' }) });
    check('service key (server) claims a table', r.status === 200, await r.text());
    r = await fetch(base + V, { headers: svc() });
    check('service key requires a location (400)', r.status === 400, 'status=' + r.status);

    // ── Additional access levels ───────────────────────────────
    const login = async (phone, pw) => (await j(await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone, password: pw }) }))).token;
    const roleReg = await j(await fetch(base + '/api/auth/roles', { headers: H(token) }));
    check('role registry exposed', Array.isArray(roleReg) && roleReg.length >= 15, 'count=' + (roleReg || []).length);

    // ── Advanced-Admin (exec) tier ─────────────────────────────
    // token = owner (has exec); adminTok = a regular Admin (org but NOT exec).
    const advDef = (roleReg || []).find(r => r.key === 'advanced_admin');
    const ownDef = (roleReg || []).find(r => r.key === 'owner');
    check('Advanced Admin role exists with exec cap', !!advDef && advDef.caps.includes('exec') && advDef.scope === 'all', JSON.stringify(advDef || {}));
    check('Owner carries the exec cap', !!ownDef && ownDef.caps.includes('exec'), JSON.stringify(ownDef && ownDef.caps));
    // Exec-only Integration route: owner reaches it, a regular admin is forbidden.
    r = await fetch(base + '/api/toast/status', { headers: H(token) });
    check('owner (exec) can reach Integrations route', r.status !== 403, 'status=' + r.status);
    r = await fetch(base + '/api/toast/status', { headers: H(adminTok) });
    check('regular admin blocked from Integrations route (403)', r.status === 403, 'status=' + r.status);
    // A regular admin can't create an exec-tier account…
    r = await fetch(base + '/api/staff', { method: 'POST', headers: H(adminTok), body: JSON.stringify({ name: 'AA Nope', phone: '5105550071', email: 'aanope@phohanoi.com', password: 'Password123!', role: 'advanced_admin' }) });
    check('regular admin cannot create an Advanced Admin (403)', r.status === 403, 'status=' + r.status);
    // …but the owner can.
    const advCreate = await j(await fetch(base + '/api/staff', { method: 'POST', headers: H(token), body: JSON.stringify({ name: 'AA Yes', phone: '5105550072', email: 'aayes@phohanoi.com', password: 'Password123!', role: 'advanced_admin' }) }));
    check('owner can create an Advanced Admin', advCreate.success === true && !!advCreate.id, JSON.stringify(advCreate));
    // A regular admin can't edit/remove an exec-capable access level…
    r = await fetch(base + '/api/roles/advanced_admin', { method: 'PUT', headers: H(adminTok), body: JSON.stringify({ label: 'Hacked' }) });
    check('regular admin cannot edit the Advanced Admin level (403)', r.status === 403, 'status=' + r.status);
    r = await fetch(base + '/api/roles/owner', { method: 'DELETE', headers: H(adminTok) });
    check('owner level cannot be removed (400)', r.status === 400, 'status=' + r.status);
    // …nor grant the exec cap to another level (the cap is silently stripped).
    r = await fetch(base + '/api/roles/regional_manager', { method: 'PUT', headers: H(adminTok), body: JSON.stringify({ caps: ['manage', 'ops', 'reports', 'exec'] }) });
    const rmAfter = (await j(await fetch(base + '/api/auth/roles', { headers: H(token) }))).find(x => x.key === 'regional_manager');
    check('regular admin cannot grant the exec cap', r.status === 200 && rmAfter && !rmAfter.caps.includes('exec'), JSON.stringify(rmAfter && rmAfter.caps));
    // The owner CAN edit the Advanced Admin level.
    r = await fetch(base + '/api/roles/advanced_admin', { method: 'PUT', headers: H(token), body: JSON.stringify({ label: 'Advanced Admin' }) });
    check('owner can edit the Advanced Admin level', r.status === 200, await r.text());

    // ── Permission toggles: read-only + see-all-locations ──────
    // A throwaway single-location manager the owner can flip overrides on.
    const ptMgr = await j(await fetch(base + '/api/staff', { method: 'POST', headers: H(token), body: JSON.stringify({ name: 'PT Manager', phone: '5105550081', email: 'ptmgr@phohanoi.com', password: 'Password123!', role: 'manager', location_id: loc1 }) }));
    check('created a throwaway manager for toggle tests', ptMgr.success === true && !!ptMgr.id, JSON.stringify(ptMgr));
    const ptLogin1 = await login('5105550081', 'Password123!');
    // Baseline: a plain single-location manager is refused another store's schedule.
    r = await fetch(base + `/api/schedule/week?location_id=${loc2}`, { headers: H(ptLogin1) });
    check('plain manager is refused another location (403)', r.status === 403, 'status=' + r.status);
    // Grant "sees all locations" → now they can pull another store's schedule.
    r = await fetch(base + `/api/staff/${ptMgr.id}`, { method: 'PUT', headers: H(token), body: JSON.stringify({ view_all_locations: true }) });
    check('owner grants view_all_locations', r.status === 200, await r.text());
    const wkPt = await j(await fetch(base + `/api/schedule/week?location_id=${loc2}`, { headers: H(ptLogin1) }));
    check('view_all_locations manager can see another location', wkPt.location && String(wkPt.location.id) === String(loc2), 'loc=' + (wkPt.location && wkPt.location.id));
    // A regular manager cannot grant access overrides to anyone.
    r = await fetch(base + `/api/staff/${ptMgr.id}`, { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ read_only: true }) });
    check('a manager cannot set access overrides (403)', r.status === 403, 'status=' + r.status);
    // Grant read-only → GETs still work, but any write is blocked at the gate.
    r = await fetch(base + `/api/staff/${ptMgr.id}`, { method: 'PUT', headers: H(token), body: JSON.stringify({ read_only: true }) });
    check('owner grants read-only', r.status === 200, await r.text());
    r = await fetch(base + `/api/schedule/week?location_id=${loc1}`, { headers: H(ptLogin1) });
    check('read-only user can still GET (view)', r.status === 200, 'status=' + r.status);
    r = await fetch(base + '/api/schedule/shifts', { method: 'POST', headers: H(ptLogin1), body: JSON.stringify({ user_id: ptMgr.id, location_id: loc1, shift_date: wk.days[1], start_time: '09:00', end_time: '17:00' }) });
    check('read-only user is blocked from writing (403)', r.status === 403, 'status=' + r.status);
    // Lifting read-only restores write access.
    r = await fetch(base + `/api/staff/${ptMgr.id}`, { method: 'PUT', headers: H(token), body: JSON.stringify({ read_only: false }) });
    r = await fetch(base + '/api/schedule/shifts', { method: 'POST', headers: H(ptLogin1), body: JSON.stringify({ user_id: ptMgr.id, location_id: loc1, shift_date: wk.days[2], start_time: '09:00', end_time: '17:00' }) });
    check('lifting read-only restores writes', r.status === 200, await r.text());
    // You cannot make your own account read-only.
    const ptSelf = (require('../db/database')).prepare("SELECT id FROM users WHERE role='owner' AND is_active=1 ORDER BY id LIMIT 1").get();
    r = await fetch(base + `/api/staff/${ptSelf.id}`, { method: 'PUT', headers: H(token), body: JSON.stringify({ read_only: true }) });
    check('cannot make your own account read-only (400)', r.status === 400, 'status=' + r.status);
    // Per-ROLE view-only: flip a role to view_only; the registry reflects it.
    r = await fetch(base + '/api/roles/accountant', { method: 'PUT', headers: H(token), body: JSON.stringify({ view_only: true }) });
    const acctAfter = (await j(await fetch(base + '/api/auth/roles', { headers: H(token) }))).find(x => x.key === 'accountant');
    check('a role can be set view-only', r.status === 200 && acctAfter && !!acctAfter.view_only, JSON.stringify(acctAfter && { view_only: acctAfter.view_only }));
    // The exec tier can never be made view-only.
    r = await fetch(base + '/api/roles/owner', { method: 'PUT', headers: H(token), body: JSON.stringify({ view_only: true }) });
    const ownAfter = (await j(await fetch(base + '/api/auth/roles', { headers: H(token) }))).find(x => x.key === 'owner');
    check('owner role cannot be made view-only', ownAfter && !ownAfter.view_only, JSON.stringify(ownAfter && { view_only: ownAfter.view_only }));

    // ── Per-manager EXTRA locations (view + schedule a specific other store) ──
    const xMgr = await j(await fetch(base + '/api/staff', { method: 'POST', headers: H(token), body: JSON.stringify({ name: 'Extra-Loc Manager', phone: '5105550091', email: 'xmgr@phohanoi.com', password: 'Password123!', role: 'manager', location_id: loc1 }) }));
    const xLogin = await login('5105550091', 'Password123!');
    // Baseline: no extra grant → blocked from loc2's schedule, and loc2 not in their list.
    r = await fetch(base + `/api/schedule/week?location_id=${loc2}`, { headers: H(xLogin) });
    check('manager without a grant is refused another store (403)', r.status === 403, 'status=' + r.status);
    let xLocs = await j(await fetch(base + '/api/locations', { headers: H(xLogin) }));
    check('manager list shows only their home store', Array.isArray(xLocs) && xLocs.length === 1 && String(xLocs[0].id) === String(loc1), 'ids=' + (xLocs || []).map(l => l.id).join(','));
    // Grant loc2 as an extra location.
    r = await fetch(base + `/api/staff/${xMgr.id}`, { method: 'PUT', headers: H(token), body: JSON.stringify({ extra_location_ids: [loc2] }) });
    check('owner grants a specific extra location', r.status === 200, await r.text());
    const profX = await j(await fetch(base + `/api/staff/${xMgr.id}/profile`, { headers: H(token) }));
    check('profile returns the extra location', Array.isArray(profX.extra_location_ids) && profX.extra_location_ids.map(String).includes(String(loc2)), JSON.stringify(profX.extra_location_ids));
    // Now they can pull loc2's schedule, write a shift there, and see it in their list.
    const wkX = await j(await fetch(base + `/api/schedule/week?location_id=${loc2}`, { headers: H(xLogin) }));
    check('extra-location manager can see that store schedule', wkX.location && String(wkX.location.id) === String(loc2), 'loc=' + (wkX.location && wkX.location.id));
    // Schedule a freshly created, shift-free target at loc2 so this check never
    // collides with a seeded shift the roster's first staffer may already hold
    // (roster order isn't stable → that made this test flaky).
    const tgtA = await j(await fetch(base + '/api/staff', { method: 'POST', headers: H(token), body: JSON.stringify({ name: 'Sched Target A', phone: '5105550093', email: 'schedtgta@phohanoi.com', password: 'Password123!', role: 'server', location_id: loc2 }) }));
    r = await fetch(base + '/api/schedule/shifts', { method: 'POST', headers: H(xLogin), body: JSON.stringify({ user_id: tgtA.id, location_id: loc2, shift_date: wkX.days[3], start_time: '09:00', end_time: '17:00' }) });
    check('extra-location manager can schedule at that store', r.status === 200, await r.text());
    xLocs = await j(await fetch(base + '/api/locations', { headers: H(xLogin) }));
    check('extra location now appears in the manager list', (xLocs || []).map(l => String(l.id)).includes(String(loc2)) && xLocs.length === 2, 'ids=' + (xLocs || []).map(l => l.id).join(','));

    // ── Reports honour the manager's full accessible set (home + extras) ──
    // With loc2 granted, the manager's reports span BOTH stores by default and can narrow to
    // either — and a store they can't access can never widen their scope. Prove it on
    // shift-detail (scheduled shifts). A week's Saturday start is always ≤ today, so a shift
    // placed on wkX.days[0] is inside the report's default range.
    const sjName = 'Pho Ha Noi — San Jose', milName = 'Pho Ha Noi — Milpitas';
    const loc3 = byName['Pho Ha Noi — Cupertino'];   // a store this manager can NOT access
    const tgtHome = await j(await fetch(base + '/api/staff', { method: 'POST', headers: H(token), body: JSON.stringify({ name: 'Sched Home A', phone: '5105550095', email: 'schedhomea@phohanoi.com', password: 'Password123!', role: 'server', location_id: loc1 }) }));
    await fetch(base + '/api/schedule/shifts', { method: 'POST', headers: H(xLogin), body: JSON.stringify({ user_id: tgtHome.id, location_id: loc1, shift_date: wkX.days[0], start_time: '09:00', end_time: '17:00' }) });
    await fetch(base + '/api/schedule/shifts', { method: 'POST', headers: H(xLogin), body: JSON.stringify({ user_id: tgtA.id, location_id: loc2, shift_date: wkX.days[0], start_time: '09:00', end_time: '17:00' }) });
    const sdLocs = (d) => [...new Set((d.staff || []).flatMap(s => (s.rows || []).map(x => x.loc)).filter(Boolean))];
    const sdAll = await j(await fetch(base + '/api/reports/shift-detail', { headers: H(xLogin) }));
    check('reports: multi-store manager sees BOTH their stores by default (no leak)',
      sdLocs(sdAll).includes(sjName) && sdLocs(sdAll).includes(milName) && sdLocs(sdAll).every(n => n === sjName || n === milName) && sdAll.location_id === null,
      'locs=' + sdLocs(sdAll).join('|') + ' echo=' + sdAll.location_id);
    const sdMil = await j(await fetch(base + `/api/reports/shift-detail?location_id=${loc2}`, { headers: H(xLogin) }));
    check('reports: manager can narrow to just the extra store',
      sdLocs(sdMil).length > 0 && sdLocs(sdMil).every(n => n === milName) && String(sdMil.location_id) === String(loc2),
      'locs=' + sdLocs(sdMil).join('|') + ' echo=' + sdMil.location_id);
    const sdDenied = await j(await fetch(base + `/api/reports/shift-detail?location_id=${loc3}`, { headers: H(xLogin) }));
    check('reports: a non-accessible store is ignored — scope never widens',
      sdDenied.location_id === null && sdLocs(sdDenied).every(n => n === sjName || n === milName),
      'locs=' + sdLocs(sdDenied).join('|') + ' echo=' + sdDenied.location_id);

    // Revoking the grant locks them back out.
    r = await fetch(base + `/api/staff/${xMgr.id}`, { method: 'PUT', headers: H(token), body: JSON.stringify({ extra_location_ids: [] }) });
    r = await fetch(base + `/api/schedule/week?location_id=${loc2}`, { headers: H(xLogin) });
    check('revoking the extra location locks the manager out again (403)', r.status === 403, 'status=' + r.status);

    // ── Regional Manager: view + schedule ALL locations (role-wide) ──
    const rmUser = await j(await fetch(base + '/api/staff', { method: 'POST', headers: H(token), body: JSON.stringify({ name: 'Reg Manager', phone: '5105550092', email: 'rmgr@phohanoi.com', password: 'Password123!', role: 'regional_manager' }) }));
    check('created a regional manager', rmUser.success === true, JSON.stringify(rmUser));
    const rmLogin = await login('5105550092', 'Password123!');
    const rmWk1 = await j(await fetch(base + `/api/schedule/week?location_id=${loc1}`, { headers: H(rmLogin) }));
    const rmWk2 = await j(await fetch(base + `/api/schedule/week?location_id=${loc2}`, { headers: H(rmLogin) }));
    check('regional manager can view any location schedule', rmWk1.location && String(rmWk1.location.id) === String(loc1) && rmWk2.location && String(rmWk2.location.id) === String(loc2), `l1=${rmWk1.location && rmWk1.location.id} l2=${rmWk2.location && rmWk2.location.id}`);
    // Same deterministic approach: a fresh, shift-free target at loc2.
    const tgtB = await j(await fetch(base + '/api/staff', { method: 'POST', headers: H(token), body: JSON.stringify({ name: 'Sched Target B', phone: '5105550094', email: 'schedtgtb@phohanoi.com', password: 'Password123!', role: 'server', location_id: loc2 }) }));
    r = await fetch(base + '/api/schedule/shifts', { method: 'POST', headers: H(rmLogin), body: JSON.stringify({ user_id: tgtB.id, location_id: loc2, shift_date: rmWk2.days[4], start_time: '10:00', end_time: '16:00' }) });
    check('regional manager can schedule at any location', r.status === 200, await r.text());

    const gmTok = await login('4085550004', 'Gm123456!');
    const gmStaff = await j(await fetch(base + '/api/staff', { headers: H(gmTok) }));
    check('GM sees all-location staff', Array.isArray(gmStaff) && gmStaff.length > 20, 'count=' + (gmStaff || []).length);
    r = await fetch(base + '/api/central/summary', { headers: H(gmTok) });
    check('GM can access central kitchen', r.status === 200, 'status=' + r.status);
    const anTok = await login('4085550005', 'Analyst123!');
    r = await fetch(base + '/api/reports/sales', { headers: H(anTok) });
    check('analyst can view reports', r.status === 200, 'status=' + r.status);
    r = await fetch(base + '/api/staff', { headers: H(anTok) });
    check('analyst blocked from staff (403)', r.status === 403, 'status=' + r.status);
    r = await fetch(base + `/api/inventory/?location_id=${loc1}`, { headers: H(anTok) });
    check('analyst blocked from inventory (403)', r.status === 403, 'status=' + r.status);

    // ── Sales Analytics restricted to the `salesview` cap (leadership only) ──
    // Owner + GM carry salesview; a store Manager (manage, no salesview) and an
    // Analyst (reports, no salesview) do not.
    r = await fetch(base + '/api/toast/analytics/summary', { headers: H(token) });
    check('owner (salesview) can reach Sales Analytics', r.status !== 403, 'status=' + r.status);
    r = await fetch(base + '/api/toast/analytics/summary', { headers: H(gmTok) });
    check('GM (salesview) can reach Sales Analytics', r.status !== 403, 'status=' + r.status);
    r = await fetch(base + '/api/toast/analytics/summary', { headers: H(mgr.token) });
    check('store manager blocked from Sales Analytics (403)', r.status === 403, 'status=' + r.status);
    r = await fetch(base + '/api/toast/analytics/summary', { headers: H(anTok) });
    check('analyst blocked from Sales Analytics (403)', r.status === 403, 'status=' + r.status);
    {
      const reg = await j(await fetch(base + '/api/auth/roles', { headers: H(token) }));
      const has = (k) => { const d = reg.find(x => x.key === k); return d && d.caps.includes('salesview'); };
      check('salesview granted to leadership, not store managers', has('owner') && has('general_manager') && has('admin') && !has('manager') && !has('regional_manager') && !has('analyst'), JSON.stringify(reg.filter(x => x.caps.includes('salesview')).map(x => x.key)));
    }
    const drTok = await login('4085550006', 'Driver123!');
    r = await fetch(base + '/api/central/fulfillment', { headers: H(drTok) });
    check('driver can view fulfillment/deliveries', r.status === 200, 'status=' + r.status);
    r = await fetch(base + `/api/inventory/?location_id=${loc1}`, { headers: H(drTok) });
    check('driver blocked from inventory (403)', r.status === 403, 'status=' + r.status);
    const svTok = await login('4085550007', 'Server123!');
    r = await fetch(base + `/api/inventory/?location_id=${loc1}`, { headers: H(svTok) });
    check('server (position) blocked from inventory (403)', r.status === 403, 'status=' + r.status);
    const svWk = await j(await fetch(base + '/api/schedule/my-week', { headers: H(svTok) }));
    check('server sees own schedule', Array.isArray(svWk.shifts) && svWk.days.length === 7, JSON.stringify(svWk).slice(0, 40));
    r = await fetch(base + '/api/menu/items', { headers: H(svTok) });
    check('server blocked from menu (403)', r.status === 403, 'status=' + r.status);

    // ── Activity log (access trail) ────────────────────────────
    await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone: '4084830030', password: 'wrong' }) });
    const acts = await j(await fetch(base + '/api/activity', { headers: H(token) }));
    check('activity log records events', Array.isArray(acts) && acts.length > 0, 'len=' + (acts || []).length);
    check('successful login is logged', acts.some(a => a.path === '/api/auth/login' && a.status === 200), 'no login event');
    check('writes are logged', acts.some(a => ['POST', 'PUT', 'DELETE'].includes(a.method) && a.status < 400), 'no write event');
    const logins = await j(await fetch(base + '/api/activity?event=logins', { headers: H(token) }));
    check('failed login is logged', logins.some(a => a.status === 401), 'no failed login');
    r = await fetch(base + '/api/activity', { headers: H(mgr.token) });
    check('manager blocked from activity log (403)', r.status === 403, 'status=' + r.status);

    // ── Reports module ─────────────────────────────────────────
    const repInv = await j(await fetch(base + '/api/reports/inventory', { headers: H(token) }));
    // Org-wide report includes the Central Kitchen warehouse: 10 stores + 1 CK = 11 locations.
    check('inventory report', repInv.total_value > 0 && repInv.by_category.length >= 4 && repInv.by_location.length === 11 && repInv.by_location.some(l => /Central Kitchen/.test(l.location)) && repInv.top_items.length > 0, JSON.stringify({ v: repInv.total_value, locs: repInv.by_location.length }));
    const repSales = await j(await fetch(base + '/api/reports/sales', { headers: H(token) }));
    check('sales report', repSales.total_revenue > 0 && repSales.by_day.length >= 25 && repSales.by_location.length === 10 && repSales.avg_check > 0, JSON.stringify(repSales.total_revenue));
    const repPay = await j(await fetch(base + '/api/reports/payments', { headers: H(token) }));
    check('payments report totals add up', repPay.totals.total > 0 && Math.abs((repPay.totals.cash + repPay.totals.card + repPay.totals.online) - repPay.totals.total) < 5, JSON.stringify(repPay.totals));
    const repTs = await j(await fetch(base + '/api/reports/timesheets', { headers: H(token) }));
    check('timesheets report', repTs.total_hours > 0 && repTs.total_labor_cost > 0 && repTs.by_staff.length >= 3, JSON.stringify({ h: repTs.total_hours, cost: repTs.total_labor_cost, staff: repTs.by_staff.length }));
    check('timesheets report carries the gsheet flag', typeof repTs.gsheet === 'boolean', 'gsheet=' + JSON.stringify(repTs.gsheet));
    // Staff filter: the report offers a staff dropdown and can narrow to one individual.
    check('timesheets report offers a staff dropdown (id + name)', Array.isArray(repTs.staff_options) && repTs.staff_options.length >= 3
      && repTs.staff_options.every(o => o.id && typeof o.name === 'string'), 'opts=' + (repTs.staff_options || []).length);
    {
      const pick = repTs.by_staff[0];                         // an individual with hours in range
      const one = await j(await fetch(base + `/api/reports/timesheets?user_id=${pick.user_id}`, { headers: H(token) }));
      check('timesheets report narrows to the selected individual only', one.user_id === pick.user_id
        && one.by_staff.length === 1 && one.by_staff[0].user_id === pick.user_id
        && Math.abs(one.total_hours - pick.hours) < 0.01, JSON.stringify({ staff: one.by_staff.length, h: one.total_hours, want: pick.hours }));
      check('staff dropdown stays complete when filtered to one person (can switch back)', Array.isArray(one.staff_options)
        && one.staff_options.length === repTs.staff_options.length);
      // Detail (individual printouts) honours the filter too.
      const det = await j(await fetch(base + `/api/reports/timesheets/detail?user_id=${pick.user_id}`, { headers: H(token) }));
      check('individual printouts honour the staff filter (one sheet)', Array.isArray(det.staff) && det.staff.length === 1 && det.staff[0].user_id === pick.user_id,
        JSON.stringify({ sheets: (det.staff || []).length }));
    }
    // Google-Sheet export is gracefully gated off when no service account is configured (smoke env).
    r = await fetch(base + '/api/reports/timesheets/gsheet', { method: 'POST', headers: H(token), body: '{}' });
    check('gsheet export is gated off without credentials (501)', r.status === 501, 'status=' + r.status);
    // Staff filter on Shift Detail + Attendance (same picker as Timesheets).
    {
      const sd = await j(await fetch(base + '/api/reports/shift-detail', { headers: H(token) }));
      check('shift-detail offers a staff dropdown', Array.isArray(sd.staff_options) && sd.staff_options.length >= 3
        && sd.staff_options.every(o => o.id && typeof o.name === 'string'), 'opts=' + (sd.staff_options || []).length);
      const sdPick = (sd.staff[0] || sd.staff_options[0]);
      const sdId = sdPick.user_id || sdPick.id;
      const sd1 = await j(await fetch(base + `/api/reports/shift-detail?user_id=${sdId}`, { headers: H(token) }));
      check('shift-detail narrows to the selected individual only', sd1.user_id === sdId
        && (sd1.staff || []).every(s => s.user_id === sdId)
        && sd1.staff_options.length === sd.staff_options.length, JSON.stringify({ staff: (sd1.staff || []).length, echo: sd1.user_id }));

      const att = await j(await fetch(base + '/api/reports/attendance-exceptions', { headers: H(token) }));
      check('attendance offers a staff dropdown', Array.isArray(att.staff_options) && att.staff_options.length >= 3
        && att.staff_options.every(o => o.id && typeof o.name === 'string'), 'opts=' + (att.staff_options || []).length);
      const attId = att.staff_options[0].id;
      const att1 = await j(await fetch(base + `/api/reports/attendance-exceptions?user_id=${attId}`, { headers: H(token) }));
      check('attendance narrows to the selected individual only', att1.user_id === attId
        && (att1.by_staff || []).every(s => s.user_id === attId)
        && (att1.incidents || []).every(i => i.user_id === attId)
        && att1.staff_options.length === att.staff_options.length, JSON.stringify({ staff: (att1.by_staff || []).length, inc: (att1.incidents || []).length, echo: att1.user_id }));
    }
    // ── California overtime: daily + WEEKLY (40h) + 7th-consecutive-day, on the Sat–Fri workweek ──
    // Replicates two real production cases to lock the calculation.
    {
      const _odb = require('../db/database');
      const satOf = (ds) => { const d = new Date(ds + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 1) % 7) - 14); return d.toISOString().slice(0, 10); };
      const addU = (ds, n) => { const d = new Date(ds + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
      const sat = satOf(bToday), fri = addU(sat, 6);
      const mkOtStaff = (name, mins, dayOffsets) => {
        _odb.prepare("DELETE FROM users WHERE name=?").run(name);
        const u = Number(_odb.prepare("INSERT INTO users (name, role, location_id, is_active, email, password_hash, employee_code) VALUES (?, 'server', ?, 1, ?, 'x', ?)")
          .run(name, loc1, 'zzot' + Math.random().toString(36).slice(2, 8) + '@x.invalid', 'ZZ' + String(Date.now()).slice(-7)).lastInsertRowid);
        dayOffsets.forEach((off, i) => { const wd = addU(sat, off); _odb.prepare("INSERT INTO time_entries (user_id, location_id, work_date, clock_in, clock_out, worked_minutes, scheduled_minutes) VALUES (?,?,?,?,?,?,480)")
          .run(u, loc1, wd, wd + 'T16:00:00.000Z', wd + 'T23:59:00.000Z', mins[i]); });
        return u;
      };
      // Efren-like: all 7 days, long days → daily OT, weekly OT AND the 7th-day premium.
      const efMins = [644, 638, 519, 636, 444, 643, 601];
      const efU = mkOtStaff('ZZ OT Seven', efMins, [0, 1, 2, 3, 4, 5, 6]);
      // Dung-like: six ~7h days, no long day → PURE weekly OT (daily-only would show 0 OT).
      const dgU = mkOtStaff('ZZ OT Weekly', [440, 410, 409, 416, 400, 399], [1, 2, 3, 4, 5, 6]);

      const ef = await j(await fetch(base + `/api/reports/timesheets?user_id=${efU}&start=${sat}&end=${fri}`, { headers: H(token) }));
      const efR = ef.by_staff[0] || {};
      check('CA OT: 7-day week → 40 reg / 26.73 OT / 2.02 DT (daily + weekly-40 + 7th-day)',
        efR.reg_hours === 40 && efR.ot_hours === 26.73 && efR.dt_hours === 2.02 && efR.hours === 68.75,
        JSON.stringify({ reg: efR.reg_hours, ot: efR.ot_hours, dt: efR.dt_hours, tot: efR.hours }));
      check('CA OT: ot_rule advertises weekly-40 + 7th-day on the Sat–Fri workweek',
        ef.ot_rule && ef.ot_rule.weekly_ot_after_h === 40 && ef.ot_rule.seventh_day === true);

      const dg = await j(await fetch(base + `/api/reports/timesheets?user_id=${dgU}&start=${sat}&end=${fri}`, { headers: H(token) }));
      const dgR = dg.by_staff[0] || {};
      check('CA OT: pure weekly OT — six ~7h days (41.23h) → 40 reg / 1.23 OT / 0 DT (was 0 OT)',
        dgR.reg_hours === 40 && dgR.ot_hours === 1.23 && dgR.dt_hours === 0 && dgR.hours === 41.23,
        JSON.stringify({ reg: dgR.reg_hours, ot: dgR.ot_hours, dt: dgR.dt_hours }));

      // Individual printout uses the same weekly method, grouped into Sat–Fri workweek blocks.
      const efDet = await j(await fetch(base + `/api/reports/timesheets/detail?user_id=${efU}&start=${sat}&end=${fri}`, { headers: H(token) }));
      const efSheet = (efDet.staff || [])[0] || {};
      check('CA OT: individual printout totals match (40 / 26.73 / 2.02) + per-week blocks',
        efSheet.totals && efSheet.totals.reg_hours === 40 && efSheet.totals.ot_hours === 26.73 && efSheet.totals.dt_hours === 2.02
        && Array.isArray(efSheet.weeks) && efSheet.weeks.length === 1 && efSheet.weeks[0].totals.ot_hours === 26.73,
        JSON.stringify(efSheet.totals && { reg: efSheet.totals.reg_hours, ot: efSheet.totals.ot_hours, dt: efSheet.totals.dt_hours, weeks: (efSheet.weeks || []).length }));

      // Snap: a mid-week From/To expands to the whole Sat–Fri week, so weekly OT is still correct.
      const snap = await j(await fetch(base + `/api/reports/timesheets?user_id=${efU}&start=${addU(sat, 2)}&end=${addU(sat, 4)}`, { headers: H(token) }));
      check('CA OT: a partial-week range snaps out to the whole Sat–Fri workweek',
        snap.start === sat && snap.end === fri && snap.snapped === true
        && (snap.by_staff[0] || {}).ot_hours === 26.73, JSON.stringify({ start: snap.start, end: snap.end, snapped: snap.snapped }));

      _odb.prepare("DELETE FROM time_entries WHERE user_id IN (?,?)").run(efU, dgU);
      _odb.prepare("DELETE FROM users WHERE id IN (?,?)").run(efU, dgU);
    }

    const repAn = await j(await fetch(base + '/api/reports/analytics', { headers: H(token) }));
    check('analytics report', repAn.revenue > 0 && repAn.food_cost_pct > 0 && repAn.labor_cost_pct != null && repAn.revenue_trend.length >= 25, JSON.stringify({ f: repAn.food_cost_pct, l: repAn.labor_cost_pct }));
    // No-shows report: ok shape with per-staff rollup + per-incident schedule, hours-missed total.
    const repNs = await j(await fetch(base + '/api/reports/no-shows', { headers: H(token) }));
    check('no-shows report shape', Array.isArray(repNs.incidents) && Array.isArray(repNs.by_staff)
      && repNs.totals && typeof repNs.totals.no_shows === 'number' && typeof repNs.totals.scheduled_minutes === 'number'
      && repNs.incidents.every(i => 'start_time' in i && 'scheduled_minutes' in i && Array.isArray(i.positions)),
      JSON.stringify({ n: repNs.totals && repNs.totals.no_shows, staff: repNs.by_staff.length }));

    // manager scoped to their location; employee blocked
    const mgrSales = await j(await fetch(base + '/api/reports/sales', { headers: H(mgr.token) }));
    check('manager report scoped to one location', mgrSales.by_location.length === 1, 'locs=' + mgrSales.by_location.length);
    r = await fetch(base + '/api/reports/sales', { headers: H(emp.token) });
    check('employee blocked from reports (403)', r.status === 403, 'status=' + r.status);

    // ── Messages ───────────────────────────────────────────────
    const unread0 = await j(await fetch(base + '/api/messages/unread-count', { headers: H(token) }));
    check('owner has unread messages', unread0.count >= 2, 'count=' + unread0.count);
    const inbox = await j(await fetch(base + '/api/messages/inbox', { headers: H(token) }));
    check('owner inbox populated', inbox.length >= 2 && inbox.some(m => !m.is_read));

    const empMe = await j(await fetch(base + '/api/auth/me', { headers: H(emp.token) }));
    r = await fetch(base + '/api/messages', { method: 'POST', headers: H(token), body: JSON.stringify({ audience: 'direct', recipient_id: empMe.id, subject: 'Hi', body: 'Welcome aboard!' }) });
    const sentMsg = await j(r);
    check('send direct message', r.status === 200 && sentMsg.recipients === 1, JSON.stringify(sentMsg));
    const empInbox = await j(await fetch(base + '/api/messages/inbox', { headers: H(emp.token) }));
    check('recipient received message', empInbox.some(m => m.body === 'Welcome aboard!' && !m.is_read));
    const empUnread = await j(await fetch(base + '/api/messages/unread-count', { headers: H(emp.token) }));
    check('recipient unread count', empUnread.count >= 1);
    const theRow = empInbox.find(m => m.body === 'Welcome aboard!');
    r = await fetch(base + `/api/messages/thread/${theRow.thread_id}`, { headers: H(emp.token) });
    check('opening a thread marks it read', r.status === 200);
    const empUnread2 = await j(await fetch(base + '/api/messages/unread-count', { headers: H(emp.token) }));
    check('unread decremented after read', empUnread2.count === empUnread.count - 1, `${empUnread.count} -> ${empUnread2.count}`);

    r = await fetch(base + '/api/messages', { method: 'POST', headers: H(token), body: JSON.stringify({ audience: 'all', subject: 'Notice', body: 'All-staff notice' }) });
    const bc = await j(r);
    check('owner broadcast to all', r.status === 200 && bc.recipients >= 13, 'recipients=' + bc.recipients);
    r = await fetch(base + '/api/messages', { method: 'POST', headers: H(emp.token), body: JSON.stringify({ audience: 'all', body: 'spam' }) });
    check('employee cannot broadcast (403)', r.status === 403, 'status=' + r.status);
    const ownerSent = await j(await fetch(base + '/api/messages/sent', { headers: H(token) }));
    check('sent list includes broadcast', ownerSent.some(m => m.audience === 'all'));

    // ── Locations module ───────────────────────────────────────
    const locsList = await j(await fetch(base + '/api/locations', { headers: H(token) }));
    check('locations list (10 stores + central kitchen)', locsList.length === 11 && locsList.some(l => l.type === 'central_kitchen') && locsList.every(l => 'manager_name' in l && 'staff_count' in l), 'len=' + locsList.length);
    check('store switchers exclude central kitchen', locs.length === 10 && !locs.some(l => l.type === 'central_kitchen'));
    const locDet = await j(await fetch(base + `/api/locations/${loc1}`, { headers: H(token) }));
    check('location detail (info + 7 days hours)', !!locDet.city && locDet.hours.length === 7 && !!locDet.phone, JSON.stringify(locDet.city));
    const locStaff = await j(await fetch(base + `/api/locations/${loc1}/staff`, { headers: H(token) }));
    check('location staff roster', Array.isArray(locStaff) && locStaff.length >= 1);
    const locEq = await j(await fetch(base + `/api/locations/${loc1}/equipment`, { headers: H(token) }));
    check('location equipment (vendor + maintenance)', locEq.length === 12 && !!locEq[0].vendor && !!locEq[0].maintenance_freq && !!locEq[0].status, 'len=' + locEq.length);

    const newLoc = await j(await fetch(base + '/api/locations', { method: 'POST', headers: H(token), body: JSON.stringify({ name: 'Pho Ha Noi — Test', city: 'Testville', state: 'CA', phone: '(408) 555-9999', seats: 40 }) }));
    check('create location', newLoc.success === true && !!newLoc.id);
    const nd = await j(await fetch(base + `/api/locations/${newLoc.id}`, { headers: H(token) }));
    check('new location gets default hours', nd.hours.length === 7);
    r = await fetch(base + `/api/locations/${newLoc.id}`, { method: 'PUT', headers: H(token), body: JSON.stringify({ seats: 55, status: 'draft' }) });
    check('update location', r.status === 200);

    const ne = await j(await fetch(base + `/api/locations/${newLoc.id}/equipment`, { method: 'POST', headers: H(token), body: JSON.stringify({ name: 'Test Fryer', category: 'Cooking', vendor: 'Vulcan', maintenance_freq: 'monthly' }) }));
    check('add equipment', ne.success === true && !!ne.id);
    r = await fetch(base + `/api/locations/equipment/${ne.id}`, { method: 'PUT', headers: H(token), body: JSON.stringify({ status: 'needs_service' }) });
    check('edit equipment status', r.status === 200);
    r = await fetch(base + `/api/locations/equipment/${ne.id}`, { method: 'DELETE', headers: H(token) });
    check('delete equipment', r.status === 200);
    r = await fetch(base + `/api/locations/${loc1}/hours`, { method: 'PUT', headers: H(token), body: JSON.stringify({ hours: [{ day_of_week: 0, open_time: '11:00', close_time: '21:00', is_closed: 0 }] }) });
    check('set operating hours', r.status === 200);

    // RBAC
    r = await fetch(base + '/api/locations', { headers: H(emp.token) });
    check('employee blocked from locations (403)', r.status === 403, 'status=' + r.status);
    const mgrLocs = await j(await fetch(base + '/api/locations', { headers: H(mgr.token) }));
    check('manager sees only their location', mgrLocs.length === 1 && mgrLocs[0].id === loc1, 'len=' + mgrLocs.length);
    r = await fetch(base + '/api/locations', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ name: 'X' }) });
    check('manager cannot create location (403)', r.status === 403, 'status=' + r.status);
    r = await fetch(base + `/api/locations/${loc1}/equipment`, { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ name: 'Mgr Equip' }) });
    check('manager can add equipment to own location', r.status === 200, 'status=' + r.status);
    const otherLoc = locsList.find(l => l.id !== loc1 && l.type !== 'central_kitchen').id;
    r = await fetch(base + `/api/locations/${otherLoc}/equipment`, { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ name: 'Nope' }) });
    check('manager blocked from other location (403)', r.status === 403, 'status=' + r.status);

    // ── Central Kitchen module ─────────────────────────────────
    const ckSum = await j(await fetch(base + '/api/central/summary', { headers: H(token) }));
    check('CK summary', !!ckSum.location && ckSum.products === 7 && ckSum.low_stock >= 1 && ckSum.pending_stores === 10 && ckSum.staff === 3, JSON.stringify({ p: ckSum.products, s: ckSum.staff }));
    const ckDem = await j(await fetch(base + '/api/central/demand', { headers: H(token) }));
    check('CK demand aggregation', ckDem.products.length === 7 && ckDem.products[0].total_requested > 0 && Array.isArray(ckDem.products[0].by_store), JSON.stringify(ckDem.products[0].total_requested));
    const ckProds = await j(await fetch(base + '/api/central/products', { headers: H(token) }));
    check('CK products with recipes + cost', ckProds.length === 7 && ckProds.every(p => Array.isArray(p.ingredients)) && ckProds.some(p => p.batch_cost > 0));
    const ckPlan = await j(await fetch(base + '/api/central/batch-plan', { headers: H(token) }));
    const sheet = ckPlan.sheets.find(s => s.batches > 0);
    check('CK batch plan (scaling + yield + alerts)', ckPlan.alerts.length >= 1 && !!sheet && sheet.usable_output < sheet.gross_output && sheet.ingredients.length >= 1, JSON.stringify({ a: ckPlan.alerts.length }));

    r = await fetch(base + '/api/central/production', { method: 'POST', headers: H(token), body: JSON.stringify({ product_id: sheet.product_id, batches: 3 }) });
    const prod = await j(r);
    check('CK record production (updates on-hand)', r.status === 200 && prod.produced > 0, JSON.stringify(prod));
    const onHandBefore = ckProds.find(p => p.id === sheet.product_id).on_hand;
    const ckProds2 = await j(await fetch(base + '/api/central/products', { headers: H(token) }));
    check('CK on-hand increased after production', ckProds2.find(p => p.id === sheet.product_id).on_hand > onHandBefore);

    // Master-recipe editor: create product, update its attributes, set its recipe.
    r = await fetch(base + '/api/central/products', { method: 'POST', headers: H(token), body: JSON.stringify({ name: 'Test Chili Oil', unit: 'bottle', batch_yield: 50, shrinkage_pct: 0.05, safety_stock: 30, on_hand: 10 }) });
    const newProd = await j(r);
    check('CK create product', r.status === 200 && newProd.id > 0);
    r = await fetch(base + `/api/central/products/${newProd.id}`, { method: 'PUT', headers: H(token), body: JSON.stringify({ safety_stock: 80, shrinkage_pct: 0.12 }) });
    check('CK update product attributes', r.status === 200);
    const ingList = await j(await fetch(base + '/api/central/ingredients', { headers: H(token) }));
    check('CK ingredient picker (from inventory costs)', ingList.length > 0 && ingList.every(i => 'avg_cost' in i));
    r = await fetch(base + `/api/central/products/${newProd.id}/recipe`, { method: 'PUT', headers: H(token), body: JSON.stringify({ ingredients: [{ item_name: ingList[0].item_name, quantity: 4 }] }) });
    check('CK set recipe', r.status === 200);
    const edited = (await j(await fetch(base + '/api/central/products', { headers: H(token) }))).find(p => p.id === newProd.id);
    check('CK product reflects edits (attrs + recipe + cost)', edited.safety_stock === 80 && Math.abs(edited.shrinkage_pct - 0.12) < 1e-9 && edited.ingredients.length === 1 && edited.batch_cost > 0, JSON.stringify({ s: edited.safety_stock, i: edited.ingredients.length, c: edited.batch_cost }));

    const ckFul = await j(await fetch(base + '/api/central/fulfillment', { headers: H(token) }));
    check('CK fulfillment (stores, pick list, manifests)', ckFul.stores.length === 10 && ckFul.pick_list.length === 7 && ckFul.manifests.length >= 3 && ckFul.stores.every(s => s.location_id), 'manifests=' + ckFul.manifests.length);
    const fulStore = ckFul.stores.find(s => s.status === 'requested');
    const stockBefore = await j(await fetch(base + `/api/inventory/?location_id=${fulStore.location_id}`, { headers: H(token) }));
    const ful = await j(await fetch(base + `/api/central/fulfill/${fulStore.location_id}`, { method: 'POST', headers: H(token), body: '{}' }));
    check('CK fulfill a store', ful.fulfilled >= 1);
    // Fulfillment delivers the produced stock into the store's own inventory.
    const stockAfter = await j(await fetch(base + `/api/inventory/?location_id=${fulStore.location_id}`, { headers: H(token) }));
    const delivered = stockAfter.filter(i => i.category === 'Prepared (Central Kitchen)');
    check('CK delivery lands in store inventory', delivered.length >= 1 && stockAfter.length >= stockBefore.length, JSON.stringify({ before: stockBefore.length, after: stockAfter.length, delivered: delivered.length }));
    const deliveryTxn = (await j(await fetch(base + `/api/inventory/transactions?location_id=${fulStore.location_id}`, { headers: H(token) }))).some(t => t.notes === 'Central Kitchen delivery');
    check('CK delivery logged in store ledger', deliveryTxn);

    // Auto-generate store requests from each store's recent sales (7-day covers).
    const gen = await j(await fetch(base + '/api/central/generate-requests', { method: 'POST', headers: H(token), body: '{}' }));
    check('CK generate requests from sales', gen.success && gen.generated > 0 && gen.stores > 0, JSON.stringify({ g: gen.generated, s: gen.stores }));
    const demGen = await j(await fetch(base + '/api/central/demand', { headers: H(token) }));
    check('generated demand reflects sales volume', demGen.products.some(p => p.total_requested > 0 && p.by_store.length > 0));

    // RBAC: central kitchen is owner/admin only
    r = await fetch(base + '/api/central/summary', { headers: H(mgr.token) });
    check('manager blocked from central kitchen (403)', r.status === 403, 'status=' + r.status);
    r = await fetch(base + '/api/central/summary', { headers: H(emp.token) });
    check('employee blocked from central kitchen (403)', r.status === 403, 'status=' + r.status);

    // ── Central-Kitchen distribution (raw-food warehouse → stores) ──────────
    const ckStock = await j(await fetch(base + '/api/distribution/ck-stock', { headers: H(token) }));
    check('CK distribution stock lists warehouse items', !!ckStock.location && ckStock.items.length >= 40 && ckStock.items.some(i => i.low) && ckStock.items.every(i => 'free' in i && 'reserved' in i), 'n=' + ckStock.items.length);
    const ckStar0 = ckStock.items.find(i => i.item_name === 'Star Anise').quantity; // seeded low

    const avail = await j(await fetch(base + `/api/distribution/availability?location_id=${loc2}`, { headers: H(token) }));
    const availStar = avail.items.find(i => i.item_name === 'Star Anise');
    check('availability splits CK-first vs vendor', !!availStar && availStar.from_ck > 0 && availStar.from_vendor > 0 && availStar.need === availStar.from_ck + availStar.from_vendor, JSON.stringify(availStar && { need: availStar.need, ck: availStar.from_ck, v: availStar.from_vendor }));
    check('availability covers some items fully from CK', avail.items.some(i => i.from_vendor === 0 && i.from_ck > 0), 'none fully from CK');

    r = await fetch(base + '/api/distribution/order', { method: 'POST', headers: H(token), body: JSON.stringify({ location_id: loc2, items: [{ item_id: availStar.id, item_name: 'Star Anise', quantity: availStar.need }] }) });
    const placed = await j(r);
    check('place a CK-first distribution order', r.status === 200 && placed.created === 1, JSON.stringify(placed));

    const ckQueue = await j(await fetch(base + '/api/distribution/orders?scope=ck', { headers: H(token) }));
    const dord = ckQueue.orders.find(o => o.item_name === 'Star Anise' && o.status === 'requested' && o.to_location_id === loc2);
    check('order splits with an auto vendor PO', !!dord && dord.ck_qty === availStar.from_ck && dord.vendor_qty === availStar.from_vendor && dord.vendor_order_id > 0 && dord.vendor_status === 'pending', JSON.stringify(dord && { ck: dord.ck_qty, v: dord.vendor_qty, po: dord.vendor_order_id }));

    r = await fetch(base + `/api/distribution/orders/${dord.id}`, { method: 'PUT', headers: H(token), body: JSON.stringify({ status: 'shipped' }) });
    check('ship the CK order', r.status === 200, await r.text());
    const ckStar1 = (await j(await fetch(base + '/api/distribution/ck-stock', { headers: H(token) }))).items.find(i => i.item_name === 'Star Anise').quantity;
    check('shipping deducts CK stock', Math.abs(ckStar1 - (ckStar0 - dord.ck_qty)) < 1e-9, JSON.stringify({ before: ckStar0, after: ckStar1, ck: dord.ck_qty }));

    const storeStar0 = (await j(await fetch(base + `/api/inventory/?location_id=${loc2}`, { headers: H(token) }))).find(i => i.item_name === 'Star Anise').quantity;
    r = await fetch(base + `/api/distribution/orders/${dord.id}`, { method: 'PUT', headers: H(token), body: JSON.stringify({ status: 'received' }) });
    check('receive the CK order', r.status === 200, await r.text());
    const storeStar1 = (await j(await fetch(base + `/api/inventory/?location_id=${loc2}`, { headers: H(token) }))).find(i => i.item_name === 'Star Anise').quantity;
    check('receiving lands CK stock in the store', Math.abs(storeStar1 - (storeStar0 + dord.ck_qty)) < 1e-9, JSON.stringify({ before: storeStar0, after: storeStar1, ck: dord.ck_qty }));
    r = await fetch(base + `/api/distribution/orders/${dord.id}`, { method: 'PUT', headers: H(token), body: JSON.stringify({ status: 'shipped' }) });
    check('a received order cannot be re-shipped (400)', r.status === 400, 'status=' + r.status);

    r = await fetch(base + '/api/distribution/order', { method: 'POST', headers: H(token), body: JSON.stringify({ location_id: loc2, source: 'vendor', items: [{ item_id: availStar.id, item_name: 'Star Anise', quantity: 6 }] }) });
    check('vendor-only override order', (await j(r)).created === 1);
    const vOrder = (await j(await fetch(base + `/api/distribution/orders?scope=store&location_id=${loc2}`, { headers: H(token) }))).orders.find(o => o.item_name === 'Star Anise' && o.ck_qty === 0);
    check('vendor-only order skips CK (all vendor, settled)', !!vOrder && vOrder.vendor_qty === 6 && vOrder.status === 'received' && vOrder.vendor_order_id > 0, JSON.stringify(vOrder && { ck: vOrder.ck_qty, v: vOrder.vendor_qty, s: vOrder.status }));

    // ── Hub shipping: a Warehouse order + scan-to-fulfil (under / over ship) ──────
    const sdb = require('../db/database');
    const whId = sdb.prepare("INSERT INTO locations (name,type,is_active,slug) VALUES ('ZZ Test Warehouse','warehouse',1,'zz-test-wh')").run().lastInsertRowid;
    sdb.prepare("INSERT INTO inventory (location_id,item_name,category,unit,quantity,barcode,distributable,is_active) VALUES (?,?,?,?,?,?,1,1)").run(whId, 'WH Widget', 'Supplies', 'each', 100, 'WH0001');
    const whStoreItem = sdb.prepare("INSERT INTO inventory (location_id,item_name,category,unit,quantity,is_active) VALUES (?,?,?,?,0,1)").run(loc2, 'WH Widget', 'Supplies', 'each').lastInsertRowid;
    const po = await j(await fetch(base + '/api/distribution/order', { method: 'POST', headers: H(token), body: JSON.stringify({ location_id: loc2, source_location_id: whId, items: [{ item_id: whStoreItem, item_name: 'WH Widget', quantity: 10 }] }) }));
    check('place a Warehouse order', po.created === 1 && po.hub && po.hub.id === whId, JSON.stringify(po));
    // Orders are Ready to ship on arrival (no review) — the order is loadable immediately.
    const whQueue = await j(await fetch(base + `/api/distribution/ship-queue?source_location_id=${whId}`, { headers: H(token) }));
    check('warehouse ship-queue lists the ordering store', whQueue.orders.some(o => o.store_id === loc2 && o.lines === 1 && o.remaining === 10), JSON.stringify(whQueue.orders));
    const whLines = await j(await fetch(base + `/api/distribution/ship-queue/${loc2}?source_location_id=${whId}`, { headers: H(token) }));
    const wline = whLines.lines.find(l => l.item_name === 'WH Widget');
    check('ship-queue shows the line with hub on-hand + barcode', !!wline && wline.remaining === 10 && wline.on_hand === 100 && wline.barcode === 'WH0001', JSON.stringify(wline));
    const sc1 = await j(await fetch(base + '/api/distribution/ship-scan', { method: 'POST', headers: H(token), body: JSON.stringify({ source_location_id: whId, to_location_id: loc2, code: 'WH0001', quantity: 4 }) }));
    check('ship-scan under-ships (partial, stays open)', sc1.ok === true && sc1.shipped === 4 && sc1.order.remaining === 6 && sc1.order.done === false, JSON.stringify(sc1.order));
    const sc2 = await j(await fetch(base + '/api/distribution/ship-scan', { method: 'POST', headers: H(token), body: JSON.stringify({ source_location_id: whId, to_location_id: loc2, code: 'WH0001', quantity: 10 }) }));
    check('ship-scan over-ship asks to confirm', sc2.ok === false && sc2.over === true && sc2.new_total === 14, JSON.stringify(sc2));
    const sc3 = await j(await fetch(base + '/api/distribution/ship-scan', { method: 'POST', headers: H(token), body: JSON.stringify({ source_location_id: whId, to_location_id: loc2, code: 'WH0001', quantity: 10, confirm: true }) }));
    check('ship-scan over-ship keeps the ORIGINAL request, records what shipped', sc3.ok === true && sc3.order.requested_qty === 10 && sc3.order.ck_qty === 10 && sc3.order.shipped_qty === 14 && sc3.order.done === true, JSON.stringify(sc3.order));
    const whOnHand = sdb.prepare("SELECT quantity FROM inventory WHERE location_id=? AND item_name='WH Widget'").get(whId).quantity;
    check('warehouse stock decremented by total shipped (14)', Math.abs(whOnHand - (100 - 14)) < 1e-9, 'on_hand=' + whOnHand);
    const whOrd = sdb.prepare("SELECT id,status,shipped_qty FROM distribution_orders WHERE source_location_id=? AND to_location_id=? AND item_name='WH Widget'").get(whId, loc2);
    check('order marked shipped after full fulfilment', whOrd.status === 'shipped' && Math.abs(whOrd.shipped_qty - 14) < 1e-9, JSON.stringify(whOrd));
    check('scan-loading all approved items moved the header to loaded', (sdb.prepare("SELECT stage FROM distribution_order_headers WHERE order_no=?").get(po.order_no) || {}).stage === 'loaded');
    r = await fetch(base + `/api/distribution/orders/${whOrd.id}`, { method: 'PUT', headers: H(token), body: JSON.stringify({ status: 'received' }) });
    check('receive the warehouse order', r.status === 200, await r.text());
    check('receiving all approved items moved the header to delivered', (sdb.prepare("SELECT stage FROM distribution_order_headers WHERE order_no=?").get(po.order_no) || {}).stage === 'delivered');
    const whStoreQty = sdb.prepare("SELECT quantity FROM inventory WHERE location_id=? AND item_name='WH Widget'").get(loc2).quantity;
    check('store received the shipped qty (14)', Math.abs(whStoreQty - 14) < 1e-9, 'store=' + whStoreQty);
    const whOrdFinal = sdb.prepare("SELECT requested_qty, shipped_qty FROM distribution_orders WHERE source_location_id=? AND to_location_id=? AND item_name='WH Widget'").get(whId, loc2);
    check('original ordered qty (10) kept alongside shipped (14)', whOrdFinal.requested_qty === 10 && Math.abs(whOrdFinal.shipped_qty - 14) < 1e-9, JSON.stringify(whOrdFinal));
    const sc4 = await j(await fetch(base + '/api/distribution/ship-scan', { method: 'POST', headers: H(token), body: JSON.stringify({ source_location_id: whId, to_location_id: loc2, code: 'WH0001', quantity: 1 }) }));
    check('scanning an item no longer on the order is flagged', sc4.ok === false && sc4.not_on_order === true, JSON.stringify(sc4));

    // ── Order/transfer-aware RECEIVING at a store ──────────────────────────────────────────────
    // A fresh SHIPPED order to the store, received in two scans — closes only on an EXACT match.
    const roId = sdb.prepare(`INSERT INTO distribution_orders (to_location_id, source_location_id, item_name, unit, requested_qty, ck_qty, shipped_qty, received_qty, status) VALUES (?,?,?,?,8,8,8,0,'shipped')`).run(loc2, whId, 'WH Widget', 'each').lastInsertRowid;
    const wwBefore = sdb.prepare("SELECT quantity FROM inventory WHERE location_id=? AND item_name='WH Widget'").get(loc2).quantity;
    const ri1 = await j(await fetch(base + '/api/inventory/barcode/receive-inbound', { method: 'POST', headers: H(token), body: JSON.stringify({ location_id: loc2, order_id: roId, quantity: 3 }) }));
    check('receive-inbound partial keeps the order open', ri1.ok === true && ri1.order.received_qty === 3 && ri1.order.closed === false, JSON.stringify(ri1.order));
    const ri2 = await j(await fetch(base + '/api/inventory/barcode/receive-inbound', { method: 'POST', headers: H(token), body: JSON.stringify({ location_id: loc2, order_id: roId, quantity: 5 }) }));
    check('receive-inbound exact match closes the order', ri2.ok === true && ri2.order.received_qty === 8 && ri2.order.closed === true, JSON.stringify(ri2.order));
    const wwAfter = sdb.prepare("SELECT quantity FROM inventory WHERE location_id=? AND item_name='WH Widget'").get(loc2).quantity;
    check('received stock landed at the store (+8)', Math.abs(wwAfter - wwBefore - 8) < 1e-9, 'before=' + wwBefore + ' after=' + wwAfter);
    const ri3 = await j(await fetch(base + '/api/inventory/barcode/receive-inbound', { method: 'POST', headers: H(token), body: JSON.stringify({ location_id: loc2, order_id: roId, quantity: 1 }) }));
    check('cannot receive an already-closed order', !!ri3.error, JSON.stringify(ri3));

    // Two-step transfer loc2 → loc1: source decremented now, destination gets it only on receipt.
    const wwItem2 = sdb.prepare("SELECT id,quantity FROM inventory WHERE location_id=? AND item_name='WH Widget'").get(loc2);
    const l1Before = (sdb.prepare("SELECT quantity FROM inventory WHERE location_id=? AND item_name='WH Widget'").get(loc1) || { quantity: 0 }).quantity;
    const tx = await j(await fetch(base + '/api/inventory/transfer', { method: 'POST', headers: H(token), body: JSON.stringify({ item_id: wwItem2.id, from_location_id: loc2, to_location_id: loc1, quantity: 5 }) }));
    check('direct transfer is now two-step (in transit)', tx.in_transit === true && tx.transfer_id > 0, JSON.stringify(tx));
    const l2Mid = sdb.prepare("SELECT quantity FROM inventory WHERE location_id=? AND item_name='WH Widget'").get(loc2).quantity;
    const l1Mid = (sdb.prepare("SELECT quantity FROM inventory WHERE location_id=? AND item_name='WH Widget'").get(loc1) || { quantity: 0 }).quantity;
    check('transfer decrements source, destination unchanged until received', Math.abs(l2Mid - (wwItem2.quantity - 5)) < 1e-9 && Math.abs(l1Mid - l1Before) < 1e-9, `l2=${l2Mid} l1=${l1Mid}`);
    const trr = await j(await fetch(base + '/api/inventory/barcode/receive-inbound', { method: 'POST', headers: H(token), body: JSON.stringify({ location_id: loc1, transfer_id: tx.transfer_id, quantity: 5 }) }));
    check('receive-inbound closes the transfer', trr.ok === true && trr.transfer.closed === true, JSON.stringify(trr.transfer));
    const l1After = sdb.prepare("SELECT quantity FROM inventory WHERE location_id=? AND item_name='WH Widget'").get(loc1).quantity;
    check('transfer stock landed at the destination (+5)', Math.abs(l1After - l1Before - 5) < 1e-9, 'before=' + l1Before + ' after=' + l1After);
    const tx2 = await j(await fetch(base + '/api/inventory/transfer', { method: 'POST', headers: H(token), body: JSON.stringify({ item_id: wwItem2.id, from_location_id: loc2, to_location_id: loc1, quantity: 2 }) }));
    const mr = await j(await fetch(base + '/api/inventory/transfer-request/' + tx2.transfer_id, { method: 'PUT', headers: H(token), body: JSON.stringify({ status: 'received' }) }));
    check('Mark received closes an in-transit transfer', mr.success === true && mr.transfer && mr.transfer.closed === true, JSON.stringify(mr.transfer || mr));
    // Audit fields: created when/by + received when/by are stamped on the transfer.
    const txAudit = sdb.prepare("SELECT created_at, requested_by, received_at, received_by FROM transfer_requests WHERE id=?").get(tx.transfer_id);
    check('scanned transfer stamps created_at/by + received_at/by', !!txAudit.created_at && !!txAudit.requested_by && !!txAudit.received_at && !!txAudit.received_by, JSON.stringify(txAudit));
    const tx2Audit = sdb.prepare("SELECT created_at, requested_by, received_at, received_by FROM transfer_requests WHERE id=?").get(tx2.transfer_id);
    check('Mark-received transfer stamps received_at + received_by', !!tx2Audit.received_at && !!tx2Audit.received_by, JSON.stringify(tx2Audit));
    const tlist = await j(await fetch(base + '/api/inventory/transfer-requests', { headers: H(token) }));
    const tlrow = (tlist || []).find(t => t.id === tx2.transfer_id);
    check('transfer list returns received_by_name for the receiver', !!tlrow && !!tlrow.received_by_name, JSON.stringify(tlrow && { id: tlrow.id, received_by_name: tlrow.received_by_name, received_at: tlrow.received_at }));

    // ── Store orders: order number, priority, multi-item, CK-team notification ─────────────────
    const ckL = sdb.prepare("SELECT id FROM locations WHERE type='central_kitchen' LIMIT 1").get().id;
    sdb.prepare("INSERT OR IGNORE INTO users (name, phone, email, password_hash, role, location_id, is_active, employee_code) VALUES ('Nha Le Smoke','5550000199','nhale.smoke@phn.test','x','manager',?,1,'NHA-199')").run(ckL);
    const ckStocked = sdb.prepare("SELECT item_name FROM inventory WHERE location_id=? AND quantity>0 AND distributable=1 ORDER BY id LIMIT 2").all(ckL).map(r => r.item_name);
    const l1Items = ckStocked.map(nm => sdb.prepare("SELECT id FROM inventory WHERE location_id=? AND item_name=?").get(loc1, nm)).filter(Boolean);
    const sord = await j(await fetch(base + '/api/distribution/order', { method: 'POST', headers: H(token), body: JSON.stringify({ location_id: loc1, source_location_id: ckL, priority: 'urgent', items: l1Items.map((it, i) => ({ item_id: it.id, item_name: ckStocked[i], quantity: 5 })) }) }));
    check('multi-item order returns a tracked order number + priority', sord.success === true && sord.created === l1Items.length && /^[A-Z0-9]+-\d{6}-\d{2}$/.test(sord.order_no || '') && sord.priority === 'urgent', JSON.stringify({ order_no: sord.order_no, created: sord.created, priority: sord.priority }));
    const sordLines = sdb.prepare("SELECT order_no, priority, requested_by FROM distribution_orders WHERE order_no=?").all(sord.order_no);
    check('all lines of one order share the order number + priority', sordLines.length === l1Items.length && sordLines.every(l => l.order_no === sord.order_no && l.priority === 'urgent' && l.requested_by), 'sordLines=' + sordLines.length);
    const sseq = s => parseInt((s || '').split('-').pop(), 10);
    const sord2 = await j(await fetch(base + '/api/distribution/order', { method: 'POST', headers: H(token), body: JSON.stringify({ location_id: loc1, source_location_id: ckL, items: [{ item_id: l1Items[0].id, item_name: ckStocked[0], quantity: 2 }] }) }));
    check('same-day order increments the sequence', sseq(sord2.order_no) === sseq(sord.order_no) + 1 && sord2.priority === 'standard', JSON.stringify({ first: sord.order_no, second: sord2.order_no }));
    const nha = sdb.prepare("SELECT id FROM users WHERE email='nhale.smoke@phn.test'").get();
    const sordNote = sdb.prepare("SELECT m.subject FROM messages m JOIN message_recipients r ON r.message_id=m.id WHERE r.user_id=? AND m.subject LIKE ? ORDER BY m.id DESC LIMIT 1").get(nha.id, '%' + sord.order_no + '%');
    check('CK team (Nha Le) is notified on order submit', !!sordNote && /order/i.test(sordNote.subject || ''), JSON.stringify(sordNote));

    // Requester cancels an order after submitting (changed their mind / no longer needs it).
    r = await fetch(base + '/api/distribution/cancel-order', { method: 'POST', headers: H(token), body: JSON.stringify({ order_no: sord2.order_no }) });
    const cxl = await j(r);
    check('cancel a whole order by its number', r.status === 200 && cxl.cancelled === 1, JSON.stringify({ status: r.status, cxl }));
    check('cancelled order lines are marked cancelled', (sdb.prepare("SELECT status FROM distribution_orders WHERE order_no=?").get(sord2.order_no) || {}).status === 'cancelled');
    r = await fetch(base + '/api/distribution/cancel-order', { method: 'POST', headers: H(token), body: JSON.stringify({ order_no: sord2.order_no }) });
    check('re-cancelling an already-cancelled order is rejected (400)', r.status === 400, 'status=' + r.status);
    const sordLine = sdb.prepare("SELECT id FROM distribution_orders WHERE order_no=? AND status='requested' LIMIT 1").get(sord.order_no);
    r = await fetch(base + `/api/distribution/orders/${sordLine.id}`, { method: 'PUT', headers: H(token), body: JSON.stringify({ status: 'cancelled' }) });
    check('cancel a single item from a multi-item order', r.status === 200);
    check('that line is cancelled, the rest of the order stands',
      (sdb.prepare("SELECT status FROM distribution_orders WHERE id=?").get(sordLine.id) || {}).status === 'cancelled'
      && sdb.prepare("SELECT COUNT(*) c FROM distribution_orders WHERE order_no=? AND status='requested'").get(sord.order_no).c === l1Items.length - 1);
    r = await fetch(base + `/api/distribution/orders/${dord.id}`, { method: 'PUT', headers: H(token), body: JSON.stringify({ status: 'cancelled' }) });
    check('cannot cancel an order that already shipped/received (400)', r.status === 400, 'status=' + r.status);

    // Request-cancellation flow for a SHIPPED order (stock already in transit → ask the hub to recall).
    const shipItem = sdb.prepare("SELECT id, quantity FROM inventory WHERE location_id=? AND item_name=? LIMIT 1").get(ckL, ckStocked[0]);
    const storeShipItem = sdb.prepare("SELECT id FROM inventory WHERE location_id=? AND item_name=?").get(loc1, ckStocked[0]);
    const so = await j(await fetch(base + '/api/distribution/order', { method: 'POST', headers: H(token), body: JSON.stringify({ location_id: loc1, source_location_id: ckL, items: [{ item_id: storeShipItem.id, item_name: ckStocked[0], quantity: 3 }] }) }));
    const soLine = sdb.prepare("SELECT id FROM distribution_orders WHERE order_no=? LIMIT 1").get(so.order_no);
    r = await fetch(base + `/api/distribution/orders/${soLine.id}`, { method: 'PUT', headers: H(token), body: JSON.stringify({ status: 'shipped' }) });
    check('ship a fresh order (now only request-cancellable)', r.status === 200, 'status=' + r.status);
    const ckQtyAfterShip = sdb.prepare("SELECT quantity FROM inventory WHERE id=?").get(shipItem.id).quantity;
    r = await fetch(base + '/api/distribution/cancel-order', { method: 'POST', headers: H(token), body: JSON.stringify({ order_no: so.order_no }) });
    check('a shipped order can’t be hard-cancelled (400)', r.status === 400, 'status=' + r.status);
    r = await fetch(base + `/api/distribution/orders/${soLine.id}/request-cancel`, { method: 'POST', headers: H(token), body: JSON.stringify({ reason: 'ordered by mistake' }) });
    check('request cancellation of a shipped line', r.status === 200, 'status=' + r.status);
    check('line is flagged cancel_requested with the reason', (sdb.prepare("SELECT cancel_requested, cancel_reason FROM distribution_orders WHERE id=?").get(soLine.id) || {}).cancel_requested === 1);
    const nhaId2 = sdb.prepare("SELECT id FROM users WHERE email='nhale.smoke@phn.test'").get().id;
    check('hub (Nha Le) notified of the cancellation request', !!sdb.prepare("SELECT 1 FROM messages m JOIN message_recipients mr ON mr.message_id=m.id WHERE mr.user_id=? AND m.subject LIKE '%'||?||'%' AND m.subject LIKE '%ancel%' ORDER BY m.id DESC LIMIT 1").get(nhaId2, so.order_no));
    const recall = await j(await fetch(base + `/api/distribution/orders/${soLine.id}/resolve-cancel`, { method: 'POST', headers: H(token), body: JSON.stringify({ action: 'recall' }) }));
    check('hub recalls the shipment', recall.success === true && recall.action === 'recalled');
    const ckQtyAfterRecall = sdb.prepare("SELECT quantity FROM inventory WHERE id=?").get(shipItem.id).quantity;
    check('recall returns the stock to the hub and cancels the line',
      Math.abs(ckQtyAfterRecall - (ckQtyAfterShip + 3)) < 0.001
      && (sdb.prepare("SELECT status FROM distribution_orders WHERE id=?").get(soLine.id) || {}).status === 'cancelled',
      JSON.stringify({ afterShip: ckQtyAfterShip, afterRecall: ckQtyAfterRecall }));
    // Decline path: ship another, request, hub declines → stays shipped, flag cleared.
    const so2 = await j(await fetch(base + '/api/distribution/order', { method: 'POST', headers: H(token), body: JSON.stringify({ location_id: loc1, source_location_id: ckL, items: [{ item_id: storeShipItem.id, item_name: ckStocked[0], quantity: 2 }] }) }));
    const so2Line = sdb.prepare("SELECT id FROM distribution_orders WHERE order_no=? LIMIT 1").get(so2.order_no);
    await fetch(base + `/api/distribution/orders/${so2Line.id}`, { method: 'PUT', headers: H(token), body: JSON.stringify({ status: 'shipped' }) });
    await fetch(base + `/api/distribution/orders/${so2Line.id}/request-cancel`, { method: 'POST', headers: H(token), body: '{}' });
    const decline = await j(await fetch(base + `/api/distribution/orders/${so2Line.id}/resolve-cancel`, { method: 'POST', headers: H(token), body: JSON.stringify({ action: 'decline' }) }));
    const so2Row = sdb.prepare("SELECT status, cancel_requested FROM distribution_orders WHERE id=?").get(so2Line.id);
    check('hub declines a request — order stays shipped, flag cleared', decline.action === 'declined' && so2Row.status === 'shipped' && so2Row.cancel_requested === 0, JSON.stringify(so2Row));

    // ── Ready-to-ship → Load → Dispatch → Deliver workflow (no review step) ──
    const wf3 = sdb.prepare("SELECT item_name FROM inventory WHERE location_id=? AND quantity>50 AND distributable=1 ORDER BY id LIMIT 3").all(ckL).map(r => r.item_name);
    const wfStore = wf3.map(nm => sdb.prepare("SELECT id FROM inventory WHERE location_id=? AND item_name=?").get(loc1, nm)).filter(Boolean);
    const wf = await j(await fetch(base + '/api/distribution/order', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, source_location_id: ckL, priority: 'high', items: wfStore.map((it, i) => ({ item_id: it.id, item_name: wf3[i], quantity: 4 })) }) }));
    check('new order is Ready to ship — header stage=approved, every line approval=approved (no review)', (sdb.prepare("SELECT stage FROM distribution_order_headers WHERE order_no=?").get(wf.order_no) || {}).stage === 'approved' && sdb.prepare("SELECT COUNT(*) c FROM distribution_orders WHERE order_no=? AND approval='approved'").get(wf.order_no).c === wf3.length);
    const wfBoard = await j(await fetch(base + `/api/distribution/hub-orders?source_location_id=${ckL}`, { headers: H(token) }));
    const wfRow = (wfBoard.orders || []).find(o => o.order_no === wf.order_no);
    check('hub board shows the order as one row, status Ready to ship, with store_id', !!wfRow && wfRow.status_label === 'Ready to ship' && wfRow.items === wf3.length && String(wfRow.store_id) === String(loc1));
    const detail = await j(await fetch(base + `/api/distribution/hub-orders/${wf.order_no}`, { headers: H(token) }));
    check('order detail returns all its lines', (detail.lines || []).length === wf3.length);
    // Load all ready-to-ship items — hub stock drops, stage=loaded.
    const ckBeforeLoad = sdb.prepare("SELECT quantity FROM inventory WHERE location_id=? AND item_name=?").get(ckL, wf3[0]).quantity;
    r = await fetch(base + `/api/distribution/hub-orders/${wf.order_no}/load`, { method: 'POST', headers: H(token), body: '{}' });
    const loaded = await j(r);
    check('load: items loaded, hub stock deducted, stage=loaded', r.status === 200 && loaded.loaded === wf3.length
      && Math.abs(sdb.prepare("SELECT quantity FROM inventory WHERE location_id=? AND item_name=?").get(ckL, wf3[0]).quantity - (ckBeforeLoad - 4)) < 0.001
      && sdb.prepare("SELECT stage FROM distribution_order_headers WHERE order_no=?").get(wf.order_no).stage === 'loaded', JSON.stringify(loaded));
    // Dispatch (driver / leadership) → in_transit.
    r = await fetch(base + `/api/distribution/hub-orders/${wf.order_no}/dispatch`, { method: 'POST', headers: H(token), body: '{}' });
    check('dispatch: stage=in_transit', r.status === 200 && sdb.prepare("SELECT stage, driver_id FROM distribution_order_headers WHERE order_no=?").get(wf.order_no).stage === 'in_transit');
    // Deliver → store stock up, stage=delivered, label Received.
    const storeBeforeDeliver = (sdb.prepare("SELECT quantity FROM inventory WHERE location_id=? AND item_name=?").get(loc1, wf3[0]) || { quantity: 0 }).quantity;
    r = await fetch(base + `/api/distribution/hub-orders/${wf.order_no}/deliver`, { method: 'POST', headers: H(token), body: '{}' });
    const wfDeliv = await j(r);
    check('deliver: items land at the store, stage=delivered', r.status === 200 && wfDeliv.received === wf3.length
      && Math.abs(sdb.prepare("SELECT quantity FROM inventory WHERE location_id=? AND item_name=?").get(loc1, wf3[0]).quantity - (storeBeforeDeliver + 4)) < 0.001
      && sdb.prepare("SELECT stage FROM distribution_order_headers WHERE order_no=?").get(wf.order_no).stage === 'delivered', JSON.stringify(wfDeliv));
    const wfDetail = await j(await fetch(base + `/api/distribution/hub-orders/${wf.order_no}`, { headers: H(token) }));
    check('delivered order reads "Shipped" on the hub detail (CK viewpoint)', wfDetail.status_label === 'Shipped');

    // ── Multi-item order ships in several trips; items carry their own true status, order is Partial ──
    // Pick CK items with NO other open order to this store, so a scan fulfils THIS order's line
    // (ship-scan matches the oldest open line for an item name).
    const ml = sdb.prepare("SELECT id, item_name FROM inventory WHERE location_id=? AND quantity>50 AND distributable=1 AND item_name NOT IN (SELECT item_name FROM distribution_orders WHERE source_location_id=? AND to_location_id=? AND status IN ('requested','approved')) ORDER BY id LIMIT 2").all(ckL, ckL, loc1);
    sdb.prepare("UPDATE inventory SET barcode='ZZML1' WHERE id=?").run(ml[0].id);
    sdb.prepare("UPDATE inventory SET barcode='ZZML2' WHERE id=?").run(ml[1].id);
    const mlStore = ml.map(it => sdb.prepare("SELECT id FROM inventory WHERE location_id=? AND item_name=?").get(loc1, it.item_name));
    const mlOrder = await j(await fetch(base + '/api/distribution/order', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, source_location_id: ckL, items: ml.map((it, i) => ({ item_id: mlStore[i].id, item_name: it.item_name, quantity: 4 })) }) }));
    const dUrl = `/api/distribution/hub-orders/${mlOrder.order_no}`;
    // Scan item 1 fully → Loaded; item 2 untouched stays Ready to ship.
    const ms1 = await j(await fetch(base + '/api/distribution/ship-scan', { method: 'POST', headers: H(token), body: JSON.stringify({ source_location_id: ckL, to_location_id: loc1, code: 'ZZML1', quantity: 4 }) }));
    let dtl = await j(await fetch(base + dUrl, { headers: H(token) }));
    const lbl = (nm) => (dtl.lines.find(l => l.item_name === nm) || {}).stage_label;
    check('scan item 1 fully: item is Loaded, item 2 still Ready to ship', ms1.ok === true && lbl(ml[0].item_name) === 'Loaded' && lbl(ml[1].item_name) === 'Ready to ship', JSON.stringify({ a: lbl(ml[0].item_name), b: lbl(ml[1].item_name) }));
    check('part-way multi-item order reads "Partially Loaded"', dtl.status_label === 'Partially Loaded', dtl.status_label);
    // Item 2: CK only has 2 (ordered 4) → scan 2 and ADJUST the order down to 2; creator is messaged.
    const ms2 = await j(await fetch(base + '/api/distribution/ship-scan', { method: 'POST', headers: H(token), body: JSON.stringify({ source_location_id: ckL, to_location_id: loc1, code: 'ZZML2', quantity: 2, adjust: true }) }));
    const ml2row = sdb.prepare("SELECT requested_qty, ck_qty, shipped_qty, status FROM distribution_orders WHERE order_no=? AND item_name=?").get(mlOrder.order_no, ml[1].item_name);
    check('adjust short: order line reset to 2 and closed (Loaded), flagged adjusted', ms2.adjusted === true && Math.abs(ml2row.requested_qty - 2) < 0.001 && Math.abs(ml2row.ck_qty - 2) < 0.001 && Math.abs(ml2row.shipped_qty - 2) < 0.001 && ml2row.status === 'shipped', JSON.stringify({ ms2adj: ms2.adjusted, ml2row }));
    dtl = await j(await fetch(base + dUrl, { headers: H(token) }));
    check('both items loaded → order reads "Loaded"', dtl.status_label === 'Loaded', dtl.status_label);
    // Dispatch → both items become Shipped (in transit); order reads "In Transit".
    await fetch(base + dUrl + '/dispatch', { method: 'POST', headers: H(token), body: '{}' });
    dtl = await j(await fetch(base + dUrl, { headers: H(token) }));
    check('after dispatch items read "Shipped" and order "In Transit"', dtl.lines.filter(l => l.ck_qty > 0 && l.status !== 'cancelled').every(l => l.stage_label === 'Shipped') && dtl.status_label === 'In Transit', JSON.stringify({ labels: dtl.lines.map(l => l.stage_label), o: dtl.status_label }));
    // Receive item 1 only → order "Partially Received"; item 1 "Received".
    const mR1 = sdb.prepare("SELECT id FROM distribution_orders WHERE order_no=? AND item_name=?").get(mlOrder.order_no, ml[0].item_name);
    await fetch(base + `/api/distribution/orders/${mR1.id}`, { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ status: 'received' }) });
    dtl = await j(await fetch(base + dUrl, { headers: H(token) }));
    check('receive one of two → CK board "Partially Shipped", that item "Shipped"', dtl.status_label === 'Partially Shipped' && lbl(ml[0].item_name) === 'Shipped', JSON.stringify({ o: dtl.status_label, a: lbl(ml[0].item_name) }));
    // Receive item 2 → all received → order "Received", header delivered.
    const mR2 = sdb.prepare("SELECT id FROM distribution_orders WHERE order_no=? AND item_name=?").get(mlOrder.order_no, ml[1].item_name);
    await fetch(base + `/api/distribution/orders/${mR2.id}`, { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ status: 'received' }) });
    dtl = await j(await fetch(base + dUrl, { headers: H(token) }));
    check('receive the rest → CK board "Shipped", header delivered', dtl.status_label === 'Shipped' && dtl.header.stage === 'delivered', JSON.stringify({ o: dtl.status_label, s: dtl.header.stage }));

    // ── Partial RECEIPT: the store got fewer than were shipped (short in transit) ───────────────
    const prc = sdb.prepare("SELECT id, item_name FROM inventory WHERE location_id=? AND quantity>50 AND distributable=1 AND item_name NOT IN (SELECT item_name FROM distribution_orders WHERE source_location_id=? AND to_location_id=? AND status IN ('requested','approved')) ORDER BY id DESC LIMIT 1").get(ckL, ckL, loc1);
    const prcStore = sdb.prepare("SELECT id FROM inventory WHERE location_id=? AND item_name=?").get(loc1, prc.item_name);
    const prOrder = await j(await fetch(base + '/api/distribution/order', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, source_location_id: ckL, items: [{ item_id: prcStore.id, item_name: prc.item_name, quantity: 10 }] }) }));
    await fetch(base + `/api/distribution/hub-orders/${prOrder.order_no}/load`, { method: 'POST', headers: H(token), body: '{}' });       // loads the full 10
    await fetch(base + `/api/distribution/hub-orders/${prOrder.order_no}/dispatch`, { method: 'POST', headers: H(token), body: '{}' });
    const prLine = sdb.prepare("SELECT id FROM distribution_orders WHERE order_no=? AND ck_qty>0 LIMIT 1").get(prOrder.order_no);
    const prStoreBefore = (sdb.prepare("SELECT quantity FROM inventory WHERE location_id=? AND item_name=?").get(loc1, prc.item_name) || { quantity: 0 }).quantity;
    const prRecv = await j(await fetch(base + `/api/distribution/orders/${prLine.id}`, { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ status: 'received', received_qty: 6 }) }));
    const prRow = sdb.prepare("SELECT status, received_qty FROM distribution_orders WHERE id=?").get(prLine.id);
    check('partial receive: line received_qty=6, closed, flagged short', prRecv.short === true && Math.abs(prRow.received_qty - 6) < 0.001 && prRow.status === 'received', JSON.stringify({ prRecv, prRow }));
    check('partial receive lands only the 6 that arrived at the store', Math.abs(sdb.prepare("SELECT quantity FROM inventory WHERE location_id=? AND item_name=?").get(loc1, prc.item_name).quantity - (prStoreBefore + 6)) < 0.001);
    const prHdr = sdb.prepare("SELECT stage, partial_receipt FROM distribution_order_headers WHERE order_no=?").get(prOrder.order_no);
    const prFinal = await j(await fetch(base + `/api/distribution/hub-orders/${prOrder.order_no}`, { headers: H(token) }));
    // Short receipt is a STORE concern: the hub shipped the whole line ("Shipped"), the store got less ("Partially Received").
    const prStoreRow = ((await j(await fetch(base + '/api/distribution/orders?scope=store&location_id=' + loc1, { headers: H(mgr.token) }))).orders || []).find(o => o.order_no === prOrder.order_no);
    check('short receive → delivered + partial_receipt; CK "Shipped", store "Partially Received"', prHdr.stage === 'delivered' && prHdr.partial_receipt === 1 && prFinal.status_label === 'Shipped' && prStoreRow && prStoreRow.order_status === 'Partially Received', JSON.stringify({ hub: prFinal.status_label, store: prStoreRow && prStoreRow.order_status }));

    // ── 9 PM end-of-day close carries un-shipped items to a fresh order at the store's CURRENT need ──
    const cyItem = sdb.prepare("SELECT id, item_name FROM inventory WHERE location_id=? AND quantity>50 AND distributable=1 AND item_name NOT IN (SELECT item_name FROM distribution_orders WHERE source_location_id=? AND to_location_id=? AND status IN ('requested','approved')) ORDER BY id LIMIT 1").get(ckL, ckL, loc1);
    const cyStore = sdb.prepare("SELECT id FROM inventory WHERE location_id=? AND item_name=?").get(loc1, cyItem.item_name);
    const cyOrder = await j(await fetch(base + '/api/distribution/order', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, source_location_id: ckL, items: [{ item_id: cyStore.id, item_name: cyItem.item_name, quantity: 2 }] }) }));
    sdb.prepare("UPDATE distribution_order_headers SET created_at=datetime('now','-2 days') WHERE order_no=?").run(cyOrder.order_no);   // a prior-day order
    sdb.prepare("UPDATE inventory SET quantity=0, min_quantity=4, par_level=4 WHERE id=?").run(cyStore.id);                            // store now needs 4, not 2
    const cyRes = require('../routes/distribution').carryOpenOrders({ force: true, orderNo: cyOrder.order_no });
    const cyOld = sdb.prepare("SELECT status, carried_to FROM distribution_orders WHERE order_no=? AND item_name=?").get(cyOrder.order_no, cyItem.item_name);
    check('9PM close cancels the un-shipped line and records carried_to a new order', cyOld.status === 'cancelled' && cyOld.carried_to && cyOld.carried_to !== cyOrder.order_no, JSON.stringify({ cyRes, cyOld }));
    const cyNew = sdb.prepare("SELECT requested_qty, ck_qty FROM distribution_orders WHERE order_no=? AND item_name=?").get(cyOld.carried_to, cyItem.item_name);
    check('carried item quantity = the store CURRENT need (4), not the stale 2', cyNew && Math.abs(cyNew.requested_qty - 4) < 0.001 && Math.abs(cyNew.ck_qty - 4) < 0.001, JSON.stringify(cyNew));
    check('the fully-unshipped original order closes as cancelled', sdb.prepare("SELECT stage FROM distribution_order_headers WHERE order_no=?").get(cyOrder.order_no).stage === 'cancelled');

    // ── Viewpoint labels: the CK board ends at "Shipped" while the store board ends at "Received" ──
    const wfHub = (await j(await fetch(base + `/api/distribution/hub-orders?source_location_id=${ckL}`, { headers: H(token) }))).orders.find(o => o.order_no === wf.order_no);
    check('delivered order reads "Shipped" on the CK (hub) board', wfHub && wfHub.status_label === 'Shipped', wfHub && wfHub.status_label);
    const wfStoreList = await j(await fetch(base + '/api/distribution/orders?scope=store&location_id=' + loc1, { headers: H(mgr.token) }));
    const wfStoreRow = (wfStoreList.orders || []).find(o => o.order_no === wf.order_no);
    check('delivered order reads "Received" on the store board', wfStoreRow && wfStoreRow.order_status === 'Received', wfStoreRow && wfStoreRow.order_status);

    // ── Picking up: store collects at the CK; scan → "Ready to pick up" → Mark Received ──────────
    const pu = sdb.prepare("SELECT id, item_name FROM inventory WHERE location_id=? AND quantity>50 AND distributable=1 AND item_name NOT IN (SELECT item_name FROM distribution_orders WHERE source_location_id=? AND to_location_id=? AND status IN ('requested','approved')) ORDER BY id LIMIT 2").all(ckL, ckL, loc1);
    sdb.prepare("UPDATE inventory SET barcode='ZZPU1' WHERE id=?").run(pu[0].id);
    sdb.prepare("UPDATE inventory SET barcode='ZZPU2' WHERE id=?").run(pu[1].id);
    const puStore = pu.map(it => sdb.prepare("SELECT id FROM inventory WHERE location_id=? AND item_name=?").get(loc1, it.item_name));
    const puOrder = await j(await fetch(base + '/api/distribution/order', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, source_location_id: ckL, items: pu.map((it, i) => ({ item_id: puStore[i].id, item_name: it.item_name, quantity: 4 })) }) }));
    const puUrl = `/api/distribution/hub-orders/${puOrder.order_no}`;
    // Scan item 1 in PICKUP mode → order becomes a pickup, item is "Ready to pick up".
    const ps1 = await j(await fetch(base + '/api/distribution/ship-scan', { method: 'POST', headers: H(token), body: JSON.stringify({ source_location_id: ckL, to_location_id: loc1, code: 'ZZPU1', quantity: 4, pickup: true }) }));
    check('pickup scan marks the order a pickup', ps1.ok === true && sdb.prepare("SELECT pickup FROM distribution_order_headers WHERE order_no=?").get(puOrder.order_no).pickup === 1, JSON.stringify(ps1 && ps1.order));
    let puDtl = await j(await fetch(base + puUrl, { headers: H(token) }));
    const puLbl = (nm) => (puDtl.lines.find(l => l.item_name === nm) || {}).stage_label;
    check('scanned pickup item reads "Ready to pick up"; order "Ready to pick up"', puLbl(pu[0].item_name) === 'Ready to pick up' && puDtl.status_label === 'Ready to pick up', JSON.stringify({ a: puLbl(pu[0].item_name), o: puDtl.status_label }));
    const puStoreBefore = (sdb.prepare("SELECT quantity FROM inventory WHERE location_id=? AND item_name=?").get(loc1, pu[0].item_name) || { quantity: 0 }).quantity;
    // Mark Received → item 1 lands at the store, no second scan; order partial (item 2 still open).
    const pr1 = await j(await fetch(base + puUrl + '/pickup-receive', { method: 'POST', headers: H(token), body: '{}' }));
    check('pickup-receive lands item 1 at the store (+4), marks it received', pr1.received === 1
      && Math.abs(sdb.prepare("SELECT quantity FROM inventory WHERE location_id=? AND item_name=?").get(loc1, pu[0].item_name).quantity - (puStoreBefore + 4)) < 0.001
      && sdb.prepare("SELECT status FROM distribution_orders WHERE order_no=? AND item_name=?").get(puOrder.order_no, pu[0].item_name).status === 'received', JSON.stringify(pr1));
    puDtl = await j(await fetch(base + puUrl, { headers: H(token) }));
    check('after partial pickup: CK board "Partially Shipped", item "Shipped"', puDtl.status_label === 'Partially Shipped' && puLbl(pu[0].item_name) === 'Shipped', JSON.stringify({ o: puDtl.status_label, a: puLbl(pu[0].item_name) }));
    const puStoreRow = ((await j(await fetch(base + '/api/distribution/orders?scope=store&location_id=' + loc1, { headers: H(mgr.token) }))).orders || []).find(o => o.order_no === puOrder.order_no && o.item_name === pu[0].item_name);
    check('store side shows the picked item "Received" and order "Partially Received"', puStoreRow && puStoreRow.stage_label === 'Received' && puStoreRow.order_status === 'Partially Received', JSON.stringify(puStoreRow && { s: puStoreRow.stage_label, o: puStoreRow.order_status }));
    // Pick up item 2 → whole order received → CK "Shipped", store "Received".
    await fetch(base + '/api/distribution/ship-scan', { method: 'POST', headers: H(token), body: JSON.stringify({ source_location_id: ckL, to_location_id: loc1, code: 'ZZPU2', quantity: 4, pickup: true }) });
    await fetch(base + puUrl + '/pickup-receive', { method: 'POST', headers: H(token), body: '{}' });
    puDtl = await j(await fetch(base + puUrl, { headers: H(token) }));
    check('fully picked up: CK board "Shipped", header delivered', puDtl.status_label === 'Shipped' && puDtl.header.stage === 'delivered', JSON.stringify({ o: puDtl.status_label, s: puDtl.header.stage }));
    check('pickup-receive refuses when nothing is scanned', (await fetch(base + puUrl + '/pickup-receive', { method: 'POST', headers: H(token), body: '{}' })).status === 400);

    // Staff-app scan-to-LOAD (hub staff only), via the /invscan service-key proxy path.
    const KEY = process.env.FLOORPLAN_SERVICE_KEY || 'dev-floorplan-key';
    const ckEmail = (sdb.prepare("SELECT email FROM users WHERE location_id=? AND email IS NOT NULL AND is_active=1 LIMIT 1").get(ckL) || {}).email;
    const storeEmail = (sdb.prepare("SELECT email FROM users WHERE location_id=? AND email IS NOT NULL AND is_active=1 LIMIT 1").get(loc1) || {}).email;
    const asCK = `key=${KEY}&as=${encodeURIComponent(ckEmail)}`;
    const hubChk = await j(await fetch(base + '/api/invscan/hub?' + asCK));
    check('invscan/hub: a CK staffer is a hub (gets the Load mode)', hubChk.is_hub === true && hubChk.hub && hubChk.hub.type === 'central_kitchen', JSON.stringify(hubChk));
    const hubChk2 = await j(await fetch(base + `/api/invscan/hub?key=${KEY}&as=${encodeURIComponent(storeEmail)}`));
    check('invscan/hub: a store staffer is NOT a hub', hubChk2.is_hub === false);
    r = await fetch(base + `/api/invscan/ship-scan?key=${KEY}&as=${encodeURIComponent(storeEmail)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ to_location_id: ckL, code: 'X', quantity: 1 }) });
    check('invscan/ship-scan blocked for a store staffer (403)', r.status === 403, 'status=' + r.status);
    const ldItem = sdb.prepare("SELECT id, item_name FROM inventory WHERE location_id=? AND quantity>20 AND distributable=1 AND item_name NOT IN (SELECT item_name FROM distribution_orders WHERE source_location_id=? AND to_location_id=? AND status IN ('requested','approved')) ORDER BY id LIMIT 1").get(ckL, ckL, loc1);
    sdb.prepare("UPDATE inventory SET barcode='ZZLOADSCAN1' WHERE id=?").run(ldItem.id);
    const ldStore = sdb.prepare("SELECT id FROM inventory WHERE location_id=? AND item_name=?").get(loc1, ldItem.item_name);
    const ldOrder = await j(await fetch(base + '/api/distribution/order', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ location_id: loc1, source_location_id: ckL, items: [{ item_id: ldStore.id, item_name: ldItem.item_name, quantity: 4 }] }) }));
    // No review — the order is Ready to ship on arrival, so it's in the hub staffer's ship queue immediately.
    const sq = await j(await fetch(base + '/api/invscan/ship-queue?' + asCK));
    check('invscan/ship-queue lists the ready-to-ship order for a hub staffer', (sq.orders || []).some(o => String(o.store_id) === String(loc1)));
    const ckLoadBefore = sdb.prepare("SELECT quantity FROM inventory WHERE id=?").get(ldItem.id).quantity;
    const ls = await j(await fetch(base + '/api/invscan/ship-scan?' + asCK, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ to_location_id: loc1, code: 'ZZLOADSCAN1', quantity: 4 }) }));
    check('invscan/ship-scan loads the item, decrements the hub, order → loaded', ls.ok === true
      && Math.abs(sdb.prepare("SELECT quantity FROM inventory WHERE id=?").get(ldItem.id).quantity - (ckLoadBefore - 4)) < 0.001
      && sdb.prepare("SELECT stage FROM distribution_order_headers WHERE order_no=?").get(ldOrder.order_no).stage === 'loaded', JSON.stringify(ls));

    // RBAC: store staff can't touch the CK warehouse or its incoming queue.
    r = await fetch(base + '/api/distribution/ck-stock', { headers: H(mgr.token) });
    check('store manager blocked from CK warehouse (403)', r.status === 403, 'status=' + r.status);
    r = await fetch(base + '/api/distribution/orders?scope=ck', { headers: H(mgr.token) });
    check('store manager blocked from CK queue (403)', r.status === 403, 'status=' + r.status);
    r = await fetch(base + '/api/distribution/ck-stock', { headers: H(emp.token) });
    check('employee blocked from CK warehouse (403)', r.status === 403, 'status=' + r.status);

    // ck-catalog powers the Stock "Order" screen's Central-Kitchen-default source; any
    // OPS user (a store manager) may read it, unlike the CK-only warehouse view.
    // (Sriracha is a well-stocked CK item the earlier tests don't touch.)
    const ckCat = await j(await fetch(base + '/api/distribution/ck-catalog', { headers: H(mgr.token) }));
    check('ck-catalog readable by a store manager, lists CK stock', ckCat.items && ckCat.items['Sriracha'] > 0 && Object.keys(ckCat.items).length >= 40, JSON.stringify({ srir: ckCat.items && ckCat.items['Sriracha'], n: ckCat.items && Object.keys(ckCat.items).length }));
    // Withheld (non-distributable) items drop out of the catalog, then return when re-offered.
    const ckSrir = (await j(await fetch(base + '/api/distribution/ck-stock', { headers: H(token) }))).items.find(i => i.item_name === 'Sriracha');
    await fetch(base + `/api/distribution/ck-stock/${ckSrir.id}`, { method: 'PUT', headers: H(token), body: JSON.stringify({ distributable: false }) });
    const ckCat2 = await j(await fetch(base + '/api/distribution/ck-catalog', { headers: H(mgr.token) }));
    check('withheld CK item leaves the catalog', ckCat2.items['Sriracha'] === undefined, JSON.stringify({ srir: ckCat2.items['Sriracha'] }));
    await fetch(base + `/api/distribution/ck-stock/${ckSrir.id}`, { method: 'PUT', headers: H(token), body: JSON.stringify({ distributable: true }) });
    const ckCat3 = await j(await fetch(base + '/api/distribution/ck-catalog', { headers: H(mgr.token) }));
    check('re-offered CK item returns to the catalog', ckCat3.items['Sriracha'] > 0);

    // Audit trail: the CK + inventory actions performed above are all recorded for later audit.
    const auditActions = new Set((await j(await fetch(base + '/api/inventory/audit?limit=2000', { headers: H(token) }))).map(a => a.action));
    const mustLog = ['ck_product_update', 'ck_recipe_set', 'ck_production', 'distribution_order', 'distribution_ship', 'distribution_receive', 'ck_stock_update', 'item_update'];
    check('audit log captures CK + inventory activity', mustLog.every(x => auditActions.has(x)), 'missing: ' + mustLog.filter(x => !auditActions.has(x)).join(', '));

    // A reason/note supplied with an action is captured in the audit detail (who + why).
    const arItem = await j(await fetch(base + '/api/inventory/', { method: 'POST', headers: H(token), body: JSON.stringify({ location_id: loc1, item_name: 'Audit Reason Widget', category: 'Other', unit: 'each', quantity: 1, reason: 'audit-reason-check-42' }) }));
    const arAudit = (await j(await fetch(base + '/api/inventory/audit?limit=2000', { headers: H(token) }))).find(a => a.action === 'item_create' && a.entity_id === arItem.id);
    check('audit captures the reason/note on an action', !!arAudit && arAudit.detail && arAudit.detail.reason === 'audit-reason-check-42', JSON.stringify(arAudit && arAudit.detail));

    // ── Floor alerts (manager → working staff, live pop-up + acknowledge) ────
    const alsrv = await j(await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone: '4085550007', password: 'Server123!' }) }));
    r = await fetch(base + '/api/alerts', { method: 'POST', headers: H(alsrv.token), body: JSON.stringify({ target_type: 'all', body: 'nope' }) });
    check('non-manager cannot send floor alerts (403)', r.status === 403, 'status=' + r.status);
    const alStaff = await j(await fetch(base + '/api/alerts/staff', { headers: H(mgr.token) }));
    check('alert picker lists store staff + roles', Array.isArray(alStaff.staff) && alStaff.staff.length > 0 && alStaff.roles.includes('server'), JSON.stringify({ n: alStaff.staff.length, roles: alStaff.roles }));
    const al1 = await j(await fetch(base + '/api/alerts', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ target_type: 'user', target_user_id: alsrv.user.id, body: 'Help table 5 now', priority: 'urgent' }) }));
    check('send a direct floor alert', al1.success && al1.id > 0);
    let act = await j(await fetch(base + '/api/alerts/active', { headers: H(alsrv.token) }));
    check('recipient sees the active alert', act.alerts.some(a => a.id === al1.id && a.body === 'Help table 5 now' && a.sender_name), JSON.stringify(act.alerts.map(a => a.id)));
    r = await fetch(base + `/api/alerts/${al1.id}/ack`, { method: 'POST', headers: H(alsrv.token), body: '{}' });
    check('recipient acknowledges', r.status === 200);
    act = await j(await fetch(base + '/api/alerts/active', { headers: H(alsrv.token) }));
    check('acked alert stays on active until done (mine_ack)', act.alerts.some(a => a.id === al1.id && a.mine_ack === true), JSON.stringify(act.alerts.map(a => ({ id: a.id, m: a.mine_ack }))));
    r = await fetch(base + `/api/alerts/${al1.id}/complete`, { method: 'POST', headers: H(alsrv.token), body: '{}' });
    check('recipient marks the alert done', r.status === 200);
    act = await j(await fetch(base + '/api/alerts/active', { headers: H(alsrv.token) }));
    check('completed alert drops off active', !act.alerts.some(a => a.id === al1.id));
    const sentList = await j(await fetch(base + '/api/alerts/sent', { headers: H(mgr.token) }));
    const sent1 = sentList.alerts.find(a => a.id === al1.id) || {};
    check('sender sees the ack + done counts', sent1.ack_count === 1 && sent1.done_count === 1, JSON.stringify(sent1));
    check('single-recipient alert auto-closes on done', !sent1.active, JSON.stringify(sent1));
    const acks = await j(await fetch(base + `/api/alerts/${al1.id}/acks`, { headers: H(mgr.token) }));
    check('sender sees who acknowledged + completed', acks.acks.length === 1 && !!acks.acks[0].name && !!acks.acks[0].completed_at, JSON.stringify(acks.acks));
    const al2 = await j(await fetch(base + '/api/alerts', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ target_type: 'role', target_role: 'server', body: 'All servers: run food to 3 and 4' }) }));
    const al3 = await j(await fetch(base + '/api/alerts', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ target_type: 'all', body: 'Pre-shift huddle at 4' }) }));
    act = await j(await fetch(base + '/api/alerts/active', { headers: H(alsrv.token) }));
    check('role + everyone alerts reach a matching staffer', act.alerts.some(a => a.id === al2.id) && act.alerts.some(a => a.id === al3.id), JSON.stringify(act.alerts.map(a => a.id)));
    const alOther = locsList.find(l => l.id !== loc1 && l.type !== 'central_kitchen').id;
    r = await fetch(base + '/api/alerts', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ target_type: 'all', body: 'x', location_id: alOther }) });
    check('manager blocked from alerting another store (403)', r.status === 403, 'status=' + r.status);
    r = await fetch(base + `/api/alerts/${al3.id}/close`, { method: 'POST', headers: H(mgr.token), body: '{}' });
    check('sender closes an alert', r.status === 200);
    check('floor alert is audited', new Set((await j(await fetch(base + '/api/inventory/audit', { headers: H(token) }))).map(a => a.action)).has('floor_alert'));

    // ── Timesheet: late/OT flags, rounding, approve-total, OT escalation ──
    const tdb = require('../db/database');
    const tsLoc = mgr.user.location_id;
    const tsUser = (await j(await fetch(base + '/api/staff', { headers: H(mgr.token) })))[0];
    const TD = '2026-08-10';
    tdb.prepare(`DELETE FROM time_entries WHERE user_id=? AND work_date=?`).run(tsUser.id, TD);
    tdb.prepare(`DELETE FROM ot_approvals WHERE user_id=? AND work_date=?`).run(tsUser.id, TD);
    tdb.prepare(`DELETE FROM time_adjustments WHERE user_id=? AND work_date=?`).run(tsUser.id, TD);
    tdb.prepare(`DELETE FROM timesheet_approvals WHERE user_id=? AND period_start=?`).run(tsUser.id, TD);
    const ci = new Date(TD + 'T15:00:00Z'), co = new Date(ci.getTime() + 600 * 60000);
    tdb.prepare(`INSERT INTO time_entries (user_id,location_id,work_date,clock_in,clock_out,scheduled_minutes,worked_minutes,late_minutes,short_confirmed,opened_by) VALUES (?,?,?,?,?,?,?,?,0,?)`)
      .run(tsUser.id, tsLoc, TD, ci.toISOString(), co.toISOString(), 480, 600, 20, tsUser.id);
    const tsGet = async (tok) => j(await fetch(base + `/api/timeclock/payroll?location_id=${tsLoc}&kind=daily&start=${TD}&end=${TD}`, { headers: H(tok) }));
    let ts = await tsGet(mgr.token), row = ts.staff.find(s => s.user_id === tsUser.id);
    check('timesheet flags OT + late', row && row.ot_pending_hours === 2 && row.late_minutes === 20, JSON.stringify(row && { ot: row.ot_pending_hours, late: row.late_minutes }));
    r = await fetch(base + '/api/timeclock/ot-escalate', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ location_id: tsLoc, user_id: tsUser.id, work_date: TD, note: 'coverage' }) });
    check('manager escalates OT', r.status === 200, 'status=' + r.status);
    const reqs = await j(await fetch(base + '/api/timeclock/ot-requests', { headers: H(token) }));
    check('leadership sees escalated OT request', reqs.requests.some(x => x.user_id === tsUser.id && x.work_date === TD));
    r = await fetch(base + '/api/timeclock/ot-requests', { headers: H(mgr.token) });
    check('manager cannot see leadership OT queue (403)', r.status === 403, 'status=' + r.status);
    r = await fetch(base + '/api/timeclock/ot-approval', { method: 'PUT', headers: H(token), body: JSON.stringify({ location_id: tsLoc, user_id: tsUser.id, work_date: TD, approved: true, note: 'ok' }) });
    check('leadership approves escalated OT', r.status === 200, 'status=' + r.status);
    check('escalated queue clears after approval', !(await j(await fetch(base + '/api/timeclock/ot-requests', { headers: H(token) }))).requests.some(x => x.user_id === tsUser.id && x.work_date === TD));
    r = await fetch(base + '/api/timeclock/adjust', { method: 'PUT', headers: H(mgr.token), body: JSON.stringify({ location_id: tsLoc, user_id: tsUser.id, work_date: TD, adjusted_minutes: 480, note: 'rounded' }) });
    check('manager rounds a day', r.status === 200, 'status=' + r.status);
    ts = await tsGet(mgr.token); row = ts.staff.find(s => s.user_id === tsUser.id);
    check('rounding sets the effective total', row && row.total_hours === 8, 'total=' + (row && row.total_hours));
    r = await fetch(base + '/api/timeclock/approve-total', { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ location_id: tsLoc, user_id: tsUser.id, period_kind: 'daily', period_start: TD, period_end: TD, note: 'signed off' }) });
    check('approve the daily total', r.status === 200, 'status=' + r.status);
    check('period shows approved', (await tsGet(mgr.token)).staff.find(s => s.user_id === tsUser.id).approved === 1);
    // Staff self-view (my-hours) + manager performance history.
    const tsEmail = tdb.prepare(`SELECT email FROM users WHERE id=?`).get(tsUser.id).email;
    const mh = await j(await fetch(base + `/api/timeclock/my-hours?as=${encodeURIComponent(tsEmail)}&kind=daily&anchor=${TD}`, { headers: { 'X-Service-Key': 'dev-floorplan-key' } }));
    check('my-hours self-view returns the day (rounded 8h)', mh.days && mh.days.length === 1 && mh.days[0].effective_min === 480, JSON.stringify(mh.days && mh.days[0]));
    check('my-hours day lists per-shift entries (clock in/out)', Array.isArray(mh.days[0].entries) && mh.days[0].entries.length >= 1 && typeof mh.days[0].entries[0].clock_in === 'string', JSON.stringify(mh.days[0].entries));
    check('my-hours entries carry a breaks array (for the day-detail popup)', Array.isArray(mh.days[0].entries[0].breaks), JSON.stringify(mh.days[0].entries[0].breaks));
    check('my-hours returns a signoff_window summary for the smart default', mh.signoff_window && typeof mh.signoff_window.pending === 'number' && 'oldest' in mh.signoff_window && typeof mh.signoff_window.span_days === 'number', JSON.stringify(mh.signoff_window));
    r = await fetch(base + '/api/timeclock/my-hours');
    check('my-hours needs auth (401)', r.status === 401, 'status=' + r.status);
    const perf = await j(await fetch(base + `/api/timeclock/performance?location_id=${tsLoc}&start=${TD}&end=${TD}`, { headers: H(mgr.token) }));
    check('performance history tallies the day', perf.staff.some(s => s.user_id === tsUser.id && s.days === 1));
    r = await fetch(base + '/api/timeclock/performance?location_id=' + tsLoc, { headers: H(emp.token) });
    check('performance history blocked from staff (403)', r.status === 403, 'status=' + r.status);

    // ── Messaging: directory unification, group send, service-key as-user ──
    const mrecips = await j(await fetch(base + '/api/messages/recipients', { headers: H(token) }));
    check('directory unified: 10 front-desk hosts', mrecips.filter(u => u.role === 'frontdesk').length === 10, 'fd=' + mrecips.filter(u => u.role === 'frontdesk').length);
    const twoIds = mrecips.slice(0, 2).map(u => u.id);
    r = await fetch(base + '/api/messages', { method: 'POST', headers: H(token), body: JSON.stringify({ recipient_ids: twoIds, subject: 'Smoke group', body: 'hi team' }) });
    const gsend = await j(r);
    check('group send delivers to N recipients', r.status === 200 && gsend.recipients === 2, JSON.stringify(gsend));
    // Threading: reply to a message, then read the full conversation back.
    r = await fetch(base + '/api/messages/' + gsend.id + '/reply', { method: 'POST', headers: H(token), body: JSON.stringify({ body: 'follow-up' }) });
    check('reply to a message (threaded)', r.status === 200 && (await j(r)).success === true, 'status=' + r.status);
    const thread = await j(await fetch(base + '/api/messages/thread/' + gsend.id, { headers: H(token) }));
    check('thread returns the full conversation', Array.isArray(thread.messages) && thread.messages.length === 2, 'n=' + (thread.messages || []).length);
    // Quote-reply: reply to a SPECIFIC message in the thread → the reply carries the quoted original.
    r = await fetch(base + '/api/messages/' + gsend.id + '/reply', { method: 'POST', headers: H(token), body: JSON.stringify({ body: 'quoting you', reply_to: gsend.id }) });
    check('quote-reply to a specific message', r.status === 200 && (await j(r)).success === true, 'status=' + r.status);
    const qthread = await j(await fetch(base + '/api/messages/thread/' + gsend.id, { headers: H(token) }));
    const qmsg = (qthread.messages || []).find(m => m.reply_to === gsend.id);
    check('thread surfaces the quoted message (sender + body)', !!qmsg && !!qmsg.reply_sender && (qmsg.reply_body || '').includes('hi team'), JSON.stringify(qmsg && { rt: qmsg.reply_to, rs: qmsg.reply_sender, rb: qmsg.reply_body }));

    // ── Message attachments (pictures & videos) ────────────────────────────
    const attMsg = await j(await fetch(base + '/api/messages', { method: 'POST', headers: H(token), body: JSON.stringify({ audience: 'direct', recipient_id: empMe.id, subject: 'With media', body: 'see attached' }) }));
    const attHdr = (mime) => ({ Authorization: 'Bearer ' + token, 'Content-Type': mime });
    r = await fetch(base + `/api/messages/${attMsg.id}/attachment?filename=pic.png`, { method: 'POST', headers: attHdr('image/png'), body: Buffer.from('fake-image-bytes') });
    const a1 = await j(r);
    check('sender attaches a picture', r.status === 200 && a1.kind === 'image' && a1.count === 1, JSON.stringify(a1));
    r = await fetch(base + `/api/messages/${attMsg.id}/attachment?filename=clip.mp4`, { method: 'POST', headers: attHdr('video/mp4'), body: Buffer.from('fake-video-bytes-payload') });
    const a2 = await j(r);
    check('sender attaches a video', r.status === 200 && a2.kind === 'video' && a2.count === 2, JSON.stringify(a2));
    r = await fetch(base + `/api/messages/${attMsg.id}/attachment?filename=menu.pdf`, { method: 'POST', headers: attHdr('application/pdf'), body: Buffer.from('%PDF-1.4 fake') });
    const a3 = await j(r);
    check('sender attaches a document (PDF)', r.status === 200 && a3.kind === 'file' && a3.count === 3, JSON.stringify(a3));
    r = await fetch(base + `/api/messages/${attMsg.id}/attachment?filename=hack.exe`, { method: 'POST', headers: attHdr('application/octet-stream'), body: Buffer.from('MZ') });
    check('executable attachment rejected (415)', r.status === 415, 'status=' + r.status);
    const alist = await j(await fetch(base + `/api/messages/${attMsg.id}/attachments`, { headers: H(token) }));
    check('attachments listed with kinds', alist.count === 3 && ['image', 'video', 'file'].every(k => alist.attachments.some(a => a.kind === k)), JSON.stringify(alist.count));
    r = await fetch(base + `/api/messages/${attMsg.id}/attachment/${alist.attachments[0].id}`, { headers: H(token) });
    check('fetch attachment bytes', r.status === 200 && /^(image|video)\//.test(r.headers.get('content-type') || ''), 'ct=' + r.headers.get('content-type'));
    const attThread = await j(await fetch(base + `/api/messages/thread/${attMsg.id}`, { headers: H(token) }));
    check('thread carries attachment_count', (attThread.messages.find(m => m.id === attMsg.id) || {}).attachment_count === 3, JSON.stringify((attThread.messages.find(m => m.id === attMsg.id) || {}).attachment_count));
    r = await fetch(base + `/api/messages/${attMsg.id}/attachments`, { headers: H(emp.token) });
    check('recipient can view attachments', r.status === 200, 'status=' + r.status);
    r = await fetch(base + `/api/messages/${attMsg.id}/attachment`, { method: 'POST', headers: { Authorization: 'Bearer ' + emp.token, 'Content-Type': 'image/png' }, body: Buffer.from('x') });
    check('recipient cannot attach — sender only (403)', r.status === 403, 'status=' + r.status);
    r = await fetch(base + `/api/messages/${attMsg.id}/attachments`, { headers: H(mgr.token) });
    check('non-participant blocked from attachments (403)', r.status === 403, 'status=' + r.status);

    // ── Delete: sender or a manager ────────────────────────────────────────
    r = await fetch(base + `/api/messages/${attMsg.id}/attachment/${alist.attachments[0].id}`, { method: 'DELETE', headers: H(emp.token) });
    check('recipient cannot delete an attachment (403)', r.status === 403, 'status=' + r.status);
    r = await fetch(base + `/api/messages/${attMsg.id}`, { method: 'DELETE', headers: H(emp.token) });
    check('recipient cannot delete the message (403)', r.status === 403, 'status=' + r.status);
    r = await fetch(base + `/api/messages/${attMsg.id}/attachment/${alist.attachments[0].id}`, { method: 'DELETE', headers: H(token) });
    const adel = await j(r);
    check('sender deletes one attachment', r.status === 200 && adel.count === 2, JSON.stringify(adel));
    r = await fetch(base + `/api/messages/${attMsg.id}`, { method: 'DELETE', headers: H(token) });
    check('sender deletes the whole message', r.status === 200, await r.text());
    r = await fetch(base + `/api/messages/${attMsg.id}/attachments`, { headers: H(token) });
    check('deleted message is gone (404)', r.status === 404, 'status=' + r.status);
    r = await fetch(base + `/api/messages/${gsend.id}`, { method: 'DELETE', headers: H(mgr.token) });
    check('a manager can delete any message (moderation)', r.status === 200, await r.text());

    // ── Staff chat groups ──────────────────────────────────────────────────
    const cg = await j(await fetch(base + '/api/chat/groups', { method: 'POST', headers: H(token), body: JSON.stringify({ name: 'Smoke Chat', member_ids: [empMe.id, mgr.user.id] }) }));
    check('create chat group (creator auto-joins)', cg.success === true && !!cg.id && cg.member_count === 3, JSON.stringify(cg));
    r = await fetch(base + '/api/chat/groups', { method: 'POST', headers: H(token), body: JSON.stringify({ name: 'No members' }) });
    check('chat group needs another member (400)', r.status === 400, 'status=' + r.status);
    r = await fetch(base + `/api/chat/groups/${cg.id}/messages`, { method: 'POST', headers: H(token), body: JSON.stringify({ body: 'hello team' }) });
    check('member posts a chat message', r.status === 200, await r.text());
    const cgThread = await j(await fetch(base + `/api/chat/groups/${cg.id}/messages`, { headers: H(emp.token) }));
    check('member reads the chat thread', cgThread.member === true && cgThread.messages.length === 1 && cgThread.messages[0].body === 'hello team', JSON.stringify(cgThread.messages.length));
    r = await fetch(base + `/api/chat/groups/${cg.id}/messages`, { method: 'POST', headers: H(emp.token), body: JSON.stringify({ body: 'on it' }) });
    check('second member posts', r.status === 200, await r.text());
    // Quote-reply in chat: answer a specific message → it carries the quoted original.
    const firstChatId = cgThread.messages[0].id;
    r = await fetch(base + `/api/chat/groups/${cg.id}/messages`, { method: 'POST', headers: H(emp.token), body: JSON.stringify({ body: 'replying to the first', reply_to: firstChatId }) });
    check('chat quote-reply posts', r.status === 200, await r.text());
    const cgThread2 = await j(await fetch(base + `/api/chat/groups/${cg.id}/messages`, { headers: H(emp.token) }));
    const cq = (cgThread2.messages || []).find(m => m.reply_to === firstChatId);
    check('chat thread surfaces the quoted message', !!cq && !!cq.reply_sender && (cq.reply_body || '').includes('hello team'), JSON.stringify(cq && { rt: cq.reply_to, rs: cq.reply_sender }));
    // A non-member, non-leadership user is fully blocked.
    r = await fetch(base + `/api/chat/groups/${cg.id}/messages`, { headers: H(svTok) });
    check('non-member cannot read chat (403)', r.status === 403, 'status=' + r.status);
    r = await fetch(base + `/api/chat/groups/${cg.id}/messages`, { method: 'POST', headers: H(svTok), body: JSON.stringify({ body: 'sneak' }) });
    check('non-member cannot post chat (403)', r.status === 403, 'status=' + r.status);
    // Leadership (GM) can audit a group they are not a member of, but cannot post.
    const cgAudit = await j(await fetch(base + `/api/chat/groups/${cg.id}/messages`, { headers: H(gmTok) }));
    check('leadership can audit any group (read)', cgAudit.messages.length === 3 && cgAudit.is_audit === true && cgAudit.member === false, JSON.stringify({ n: cgAudit.messages.length, audit: cgAudit.is_audit }));
    r = await fetch(base + `/api/chat/groups/${cg.id}/messages`, { method: 'POST', headers: H(gmTok), body: JSON.stringify({ body: 'audit post' }) });
    check('audit viewer cannot post (403)', r.status === 403, 'status=' + r.status);
    // Group listing + unread for a member.
    const myGroups = await j(await fetch(base + '/api/chat/groups', { headers: H(emp.token) }));
    check('member sees the group in their list', Array.isArray(myGroups) && myGroups.some(g => g.id === cg.id), 'n=' + (myGroups || []).length);
    const auditAll = await j(await fetch(base + '/api/chat/groups?scope=all', { headers: H(gmTok) }));
    check('leadership lists all groups (audit scope)', Array.isArray(auditAll) && auditAll.some(g => g.id === cg.id), 'n=' + (auditAll || []).length);
    r = await fetch(base + '/api/chat/groups?scope=all', { headers: H(svTok) });
    const svScope = await j(r);
    check('non-leadership scope=all is ignored (own groups only)', !svScope.some(g => g.id === cg.id), JSON.stringify((svScope || []).length));

    // Membership editing (creator or leadership).
    const svMe = await j(await fetch(base + '/api/auth/me', { headers: H(svTok) }));
    r = await fetch(base + `/api/chat/groups/${cg.id}/members`, { method: 'POST', headers: H(token), body: JSON.stringify({ member_ids: [svMe.id] }) });
    const addRes = await j(r);
    check('creator adds a member', r.status === 200 && addRes.added === 1 && addRes.member_count === 4, JSON.stringify(addRes));
    r = await fetch(base + `/api/chat/groups/${cg.id}/messages`, { headers: H(svTok) });
    check('added member can now read the group', r.status === 200, 'status=' + r.status);
    r = await fetch(base + `/api/chat/groups/${cg.id}/members`, { method: 'POST', headers: H(mgr.token), body: JSON.stringify({ member_ids: [empMe.id] }) });
    check('non-creator member cannot edit membership (403)', r.status === 403, 'status=' + r.status);
    r = await fetch(base + `/api/chat/groups/${cg.id}/members/${svMe.id}`, { method: 'DELETE', headers: H(gmTok) });
    const rmRes = await j(r);
    check('leadership removes a member', r.status === 200 && rmRes.member_count === 3, JSON.stringify(rmRes));
    r = await fetch(base + `/api/chat/groups/${cg.id}/messages`, { headers: H(svTok) });
    check('removed member loses access (403)', r.status === 403, 'status=' + r.status);
    r = await fetch(base + `/api/chat/groups/${cg.id}/members/${svMe.id}`, { method: 'DELETE', headers: H(token) });
    check('removing a non-member returns 404', r.status === 404, 'status=' + r.status);
    // Delete: manager cannot; owner can; then members are locked out but audit persists.
    r = await fetch(base + `/api/chat/groups/${cg.id}`, { method: 'DELETE', headers: H(mgr.token) });
    check('manager cannot delete a chat group (403)', r.status === 403, 'status=' + r.status);
    r = await fetch(base + `/api/chat/groups/${cg.id}`, { method: 'DELETE', headers: H(token) });
    check('owner deletes (deactivates) the chat group', r.status === 200, await r.text());
    r = await fetch(base + `/api/chat/groups/${cg.id}/messages`, { method: 'POST', headers: H(emp.token), body: JSON.stringify({ body: 'after delete' }) });
    check('cannot post to a deleted group (404)', r.status === 404, 'status=' + r.status);
    const cgAfter = await j(await fetch(base + `/api/chat/groups/${cg.id}/messages`, { headers: H(gmTok) }));
    check('audit can still read a deleted group', cgAfter.messages.length === 3 && cgAfter.is_active === false, JSON.stringify({ n: cgAfter.messages.length, active: cgAfter.is_active }));
    // Archive + mark-unread (recipient state — test as the actual recipient host1).
    const SK = { 'X-Service-Key': 'dev-floorplan-key', 'Content-Type': 'application/json' };
    const host1 = mrecips.find(u => u.name === 'Front Desk 1');
    const arootId = (await j(await fetch(base + '/api/messages', { method: 'POST', headers: H(token), body: JSON.stringify({ recipient_ids: [host1.id], subject: 'Arch smoke', body: 'x' }) }))).id;
    // Collapsed inbox: a second message in the thread must not add a second row.
    await fetch(base + '/api/messages/' + arootId + '/reply', { method: 'POST', headers: H(token), body: JSON.stringify({ body: 'second' }) });
    const arow = (await j(await fetch(base + '/api/messages/inbox?as=host1@phohanoi.com', { headers: SK }))).filter(m => m.thread_id === arootId);
    check('inbox collapses a thread to one row', arow.length === 1 && arow[0].thread_count >= 2, 'rows=' + arow.length + ' count=' + (arow[0] && arow[0].thread_count));
    r = await fetch(base + '/api/messages/thread/' + arootId + '/archive?as=host1@phohanoi.com', { method: 'POST', headers: SK });
    check('archive a conversation', r.status === 200, 'status=' + r.status);
    let hInbox = await j(await fetch(base + '/api/messages/inbox?as=host1@phohanoi.com', { headers: SK }));
    check('archived thread leaves the active inbox', !hInbox.some(m => m.thread_id === arootId));
    hInbox = await j(await fetch(base + '/api/messages/inbox?archived=1&as=host1@phohanoi.com', { headers: SK }));
    check('archived thread shows in the archive', hInbox.some(m => m.thread_id === arootId));
    r = await fetch(base + '/api/messages/thread/' + arootId + '/unarchive?as=host1@phohanoi.com', { method: 'POST', headers: SK });
    check('unarchive a conversation', r.status === 200, 'status=' + r.status);
    r = await fetch(base + '/api/messages/thread/' + arootId + '/unread?as=host1@phohanoi.com', { method: 'POST', headers: SK });
    check('mark a conversation unread', r.status === 200, 'status=' + r.status);
    r = await fetch(base + '/api/messages/inbox?as=host1@phohanoi.com', { headers: { 'X-Service-Key': 'dev-floorplan-key' } });
    check('service-key as-user inbox (200)', r.status === 200 && Array.isArray(await r.json()), 'status=' + r.status);
    r = await fetch(base + '/api/messages/inbox?as=nobody@nowhere.test', { headers: { 'X-Service-Key': 'dev-floorplan-key' } });
    check('service-key unknown user rejected (401)', r.status === 401, 'status=' + r.status);
    r = await fetch(base + '/api/messages/inbox');
    check('messages needs auth (401)', r.status === 401, 'status=' + r.status);
    // Live message push (SSE): unauthenticated 401, authenticated event-stream.
    r = await fetch(base + '/api/messages/stream');
    check('message stream needs auth (401)', r.status === 401, 'status=' + r.status);
    {
      const ac = new AbortController();
      const sr = await fetch(base + '/api/messages/stream?token=' + token, { signal: ac.signal });
      check('message stream opens (200 + event-stream)',
        sr.status === 200 && /text\/event-stream/.test(sr.headers.get('content-type') || ''), 'ct=' + sr.headers.get('content-type'));
      ac.abort();
    }

    // Live push (SSE): the visit stream authenticates by query token and streams events.
    r = await fetch(base + '/api/visits/stream');
    check('visit stream needs auth (401)', r.status === 401, 'status=' + r.status);
    {
      const ac = new AbortController();
      const sr = await fetch(base + `/api/visits/stream?token=${token}`, { signal: ac.signal });
      check('visit stream opens (200 + event-stream)',
        sr.status === 200 && /text\/event-stream/.test(sr.headers.get('content-type') || ''),
        'ct=' + sr.headers.get('content-type'));
      ac.abort();
    }

    // ── Waitlist watchdog: AUTO-mark-left — SINGLE rule (≥35% tables free AND waited ≥60 min) ──
    {
      const wm = require('../lib/waitlistMonitor');
      const wdb = require('../db/database');
      const nhaW = wdb.prepare("SELECT id FROM users WHERE email='nhale.smoke@phn.test'").get();
      const mk = (id, mins, size) => ({ id, location_id: loc1, location_name: 'Pho Ha Noi — Smoke', guest_name: 'G' + id, party_size: size || 2, created_at: new Date(Date.now() - mins * 60000).toISOString() });
      const freeFloor = () => 100, busyFloor = () => 20, atThreshold = () => 35;
      // ≥35% free AND waited ≥60 → left; 59 min stays (under the 60-min floor).
      let d = wm.evaluateParties([mk(1, 60), mk(2, 59)], { availabilityFor: freeFloor });
      check('≥35% free & waited ≥60 min is auto-left, 59 stays', d.length === 1 && d[0].id === 1 && /tables free/.test(d[0].reason), JSON.stringify(d.map(x => [x.id, x.reason])));
      // Busy floor (<35% free) never auto-clears, however long the wait.
      d = wm.evaluateParties([mk(3, 120)], { availabilityFor: busyFloor });
      check('busy floor (<35% free) never auto-clears, even at 120 min', d.length === 0, JSON.stringify(d.map(x => [x.id, x.reason])));
      // Exactly at the 35% boundary and 60 min → left (bounds are inclusive).
      d = wm.evaluateParties([mk(4, 60)], { availabilityFor: atThreshold });
      check('exactly 35% free & 60 min → left (inclusive bounds)', d.length === 1 && d[0].id === 4, JSON.stringify(d.map(x => [x.id, x.reason])));
      // Just under the 35% free line → stays regardless of wait.
      d = wm.evaluateParties([mk(5, 200)], { availabilityFor: () => 34 });
      check('34% free (just under) → stays regardless of wait', d.length === 0, JSON.stringify(d.map(x => [x.id, x.reason])));
      // Auto-cleared guests are now LOGGED to the ops Alerts Log (one row per guest), NOT messaged to
      // Nha Le (his inbox was flooded). Assert a log row is written and NO waitlist message is sent.
      const msgBefore = wdb.prepare("SELECT COUNT(*) c FROM messages WHERE subject LIKE 'Waitlist:%'").get().c;
      const logBefore = wdb.prepare("SELECT COUNT(*) c FROM ops_alerts WHERE category='waitlist'").get().c;
      const nres = wm.notifyNhaLe([{ id: 1, location_id: loc1, location_name: 'Pho Ha Noi — Smoke', guest_name: 'ZZ Gone', party_size: 3, waited: 40, reason: '40% tables free & waited 40 min' }]);
      const logRow = wdb.prepare("SELECT * FROM ops_alerts WHERE category='waitlist' AND staff_name='ZZ Gone' ORDER BY id DESC LIMIT 1").get();
      check('waitlist auto-clear is written to the Alerts Log (not messaged to Nha Le)',
        nres.notified === 1
        && !!logRow && logRow.location_id === loc1 && /auto-cleared/i.test(logRow.body || '')
        && wdb.prepare("SELECT COUNT(*) c FROM ops_alerts WHERE category='waitlist'").get().c === logBefore + 1
        && wdb.prepare("SELECT COUNT(*) c FROM messages WHERE subject LIKE 'Waitlist:%'").get().c === msgBefore,
        JSON.stringify({ nres, logRow: logRow && { loc: logRow.location_id, name: logRow.staff_name } }));
      if (logRow) wdb.prepare("DELETE FROM ops_alerts WHERE id=?").run(logRow.id);
    }

    // ── Waitlist front-desk board: employee-code validation (service key) ──
    {
      const vdb = require('../db/database');
      const vcode = 'ZZBOARD' + String(Date.now()).slice(-6);
      const vId = vdb.prepare("INSERT INTO users (name, role, location_id, is_active, email, password_hash, employee_code) VALUES ('ZZ Board Host','server',?,1,?, 'x', ?)")
        .run(loc1, 'zzboard+' + Date.now() + '@x.invalid', vcode).lastInsertRowid;
      const V = async (body) => j(await fetch(base + '/api/wl-staff/validate', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Service-Key': 'dev-floorplan-key' }, body: JSON.stringify(body) }));
      let vr = await V({ employee_code: vcode, location_id: loc1 });
      check('wl-staff validate: host code at its location → ok + name', vr.ok === true && vr.name === 'ZZ Board Host', JSON.stringify(vr));
      vr = await V({ employee_code: vcode, location_id: loc2 });
      check('wl-staff validate: a different location → rejected', vr.ok === false && vr.reason === 'location', JSON.stringify(vr));
      vr = await V({ employee_code: 'NOPE-' + Date.now(), location_id: loc1 });
      check('wl-staff validate: unknown code → notfound', vr.ok === false && vr.reason === 'notfound', JSON.stringify(vr));
      vdb.prepare("UPDATE users SET role='employee' WHERE id=?").run(vId);   // not a board/host role
      vr = await V({ employee_code: vcode, location_id: loc1 });
      check('wl-staff validate: a non-host role → rejected', vr.ok === false && vr.reason === 'role', JSON.stringify(vr));
      const r401 = await fetch(base + '/api/wl-staff/validate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ employee_code: vcode, location_id: loc1 }) });
      check('wl-staff validate without the service key → 401', r401.status === 401, 'status=' + r401.status);
      vdb.prepare("DELETE FROM users WHERE id=?").run(vId);
    }

    // ── Public Shift Board TV display (no login) ────────────────────────────────
    {
      const SB = async (p) => j(await fetch(base + '/api/shiftboard' + p));
      const sbLocs = await SB('/locations');
      check('shiftboard locations list (all active)', sbLocs.ok === true && Array.isArray(sbLocs.locations) && sbLocs.locations.length >= 10, JSON.stringify(sbLocs.locations && sbLocs.locations.length));
      const slug = (sbLocs.locations && sbLocs.locations[0] && sbLocs.locations[0].slug) || 'cupertino';
      const sb = await SB('/board?slug=' + encodeURIComponent(slug));
      check('shiftboard board ok + shape', sb.ok === true && !!sb.location && Array.isArray(sb.staff) && !!sb.summary && typeof sb.summary.total === 'number' && typeof sb.summary.issues === 'number' && sb.staff.every(s => typeof s.show_on_issues === 'boolean' && 'missed_now' in s), JSON.stringify({ ok: sb.ok, hasLoc: !!sb.location, staff: Array.isArray(sb.staff), sum: !!sb.summary, issues: sb.summary.issues }));
      check('shiftboard carries tasks + task-soon/missed shape', sb.staff.every(s => Array.isArray(s.tasks) && 'task_soon' in s && 'task_missed' in s && 'task_soon_name' in s && s.tasks.every(t => 'name' in t && 'code' in t)) && typeof sb.summary.task_soon === 'number' && typeof sb.summary.task_missed === 'number' && sb.thresholds && typeof sb.thresholds.task_soon_lead_min === 'number', JSON.stringify({ task_soon_sum: sb.summary.task_soon, task_missed_sum: sb.summary.task_missed, lead: sb.thresholds && sb.thresholds.task_soon_lead_min }));
      check('shiftboard carries forgot-to-clock-out flag', sb.staff.every(s => 'forgot_out' in s && typeof s.forgot_out === 'boolean') && typeof sb.summary.forgot_out === 'number' && sb.thresholds && typeof sb.thresholds.out_grace_min === 'number', JSON.stringify({ forgot_sum: sb.summary.forgot_out, grace: sb.thresholds && sb.thresholds.out_grace_min }));
      const sbBad = await fetch(base + '/api/shiftboard/board?slug=nope-' + Date.now());
      check('shiftboard unknown slug → 404', sbBad.status === 404, 'status=' + sbBad.status);
    }

    // ── Staff HR documents (manager-authored, multilingual, e-signable) ─────────
    {
      const hdb = require('../db/database');
      // Meta + the seeded template library.
      const meta = await j(await fetch(base + '/api/hrdocs/meta', { headers: H(token) }));
      check('hrdocs meta: 3 languages + sign modes + templates seeded', Array.isArray(meta.languages) && meta.languages.length === 3 && Array.isArray(meta.signModes) && meta.templates.length >= 20, JSON.stringify({ langs: (meta.languages || []).length, tmpl: (meta.templates || []).length }));
      const tmpl = (meta.templates || []).find(t => t.template_key === 'disc_written');
      check('built-in "Written Warning" template present', !!tmpl, JSON.stringify((meta.templates || []).slice(0, 2)));
      const tmplFull = await j(await fetch(base + '/api/hrdocs/templates', { headers: H(token) }));
      check('template bodies carry English content', tmplFull.templates.some(t => t.body && t.body.en && t.body.en.body && t.body.en.body.length > 20));

      // Create a document from the Written Warning template, overriding to a hard gate.
      const mk = await j(await fetch(base + '/api/hrdocs/documents', { method: 'POST', headers: H(token),
        body: JSON.stringify({ template_id: tmpl.id, title: 'ZZ Smoke Written Warning', enforcement: 'block', due_date: '2099-01-01', location_id: loc1 }) }));
      check('author creates a document from a template (draft)', mk.success === true && mk.id > 0, JSON.stringify(mk));
      const docId = mk.id;
      check('new document starts as draft', hdb.prepare('SELECT status FROM hr_documents WHERE id=?').get(docId).status === 'draft');

      // Edit it, then auto-draft the ES/VI translations (network-tolerant: partial is OK).
      const ed = await fetch(base + `/api/hrdocs/documents/${docId}`, { method: 'PUT', headers: H(token),
        body: JSON.stringify({ body: { en: { title: 'ZZ Smoke Written Warning', body: 'You were late three times this month. Please arrive on time for every shift going forward.' }, es: { title: '', body: '' }, vi: { title: '', body: '' } } }) });
      check('author edits a draft document', ed.status === 200, 'status=' + ed.status);
      const tr = await fetch(base + `/api/hrdocs/documents/${docId}/translate`, { method: 'POST', headers: H(token), body: JSON.stringify({ from: 'en' }) });
      const trJson = await tr.json().catch(() => ({}));
      check('auto-translate returns ES + VI drafts (manager reviews)', tr.status === 200 && trJson.body && 'es' in trJson.body && 'vi' in trJson.body, 'status=' + tr.status);

      // Assign to a staff member → locks content + notifies them.
      const hStaff = hdb.prepare("SELECT id, email, name FROM users WHERE is_active=1 AND location_id=? AND role='employee' AND email IS NOT NULL AND email<>'' ORDER BY id LIMIT 1").get(loc1);
      const msgBefore = hdb.prepare("SELECT COUNT(*) c FROM messages WHERE subject LIKE 'New document to review:%'").get().c;
      const asg = await j(await fetch(base + `/api/hrdocs/documents/${docId}/assign`, { method: 'POST', headers: H(token), body: JSON.stringify({ user_ids: [hStaff.id] }) }));
      check('author assigns the document to staff (+notifies)', asg.success === true && asg.added === 1 && hdb.prepare("SELECT COUNT(*) c FROM messages WHERE subject LIKE 'New document to review:%'").get().c > msgBefore, JSON.stringify(asg));
      check('assigning locks the document (status=sent)', hdb.prepare('SELECT status FROM hr_documents WHERE id=?').get(docId).status === 'sent');
      const editLocked = await fetch(base + `/api/hrdocs/documents/${docId}`, { method: 'PUT', headers: H(token), body: JSON.stringify({ title: 'nope' }) });
      check('a sent document can no longer be edited (409)', editLocked.status === 409, 'status=' + editLocked.status);

      // Staff side (via the Waitlist service-key proxy identity).
      const SKH = { 'X-Service-Key': 'dev-floorplan-key', 'Content-Type': 'application/json' };
      const asEmail = encodeURIComponent(hStaff.email);
      const mine = await j(await fetch(base + `/api/hrdocs/mine?as=${asEmail}`, { headers: SKH }));
      const row = (mine.documents || []).find(d => d.document_id === docId);
      check('staff sees the assigned document in My Documents', !!row && row.status === 'pending', JSON.stringify(row));
      const pend = await j(await fetch(base + `/api/hrdocs/mine/pending?as=${asEmail}`, { headers: SKH }));
      check('gate payload lists it under the blocking tier', (pend.blocking || []).some(b => b.document_id === docId), JSON.stringify({ n: pend.count, blocking: (pend.blocking || []).length }));
      const aid = row.assignment_id;
      const readDoc = await j(await fetch(base + `/api/hrdocs/mine/${aid}?as=${asEmail}`, { headers: SKH }));
      check('reading the document returns localized content + marks it viewed', readDoc.title === 'ZZ Smoke Written Warning' && readDoc.body.includes('late') && hdb.prepare('SELECT status FROM hr_document_assignments WHERE id=?').get(aid).status === 'viewed', JSON.stringify({ t: readDoc.title, st: readDoc.status }));
      check('receipt-mode attestation makes clear signing ≠ agreement', readDoc.sign_mode === 'receipt' && /receipt/i.test(readDoc.attest.en) && readDoc.allow_response === true, JSON.stringify({ mode: readDoc.sign_mode, resp: readDoc.allow_response }));

      // Sign it (typed name + checkbox) with a written response.
      const sign = await j(await fetch(base + `/api/hrdocs/mine/${aid}/sign?as=${asEmail}`, { method: 'POST', headers: SKH, body: JSON.stringify({ full_name: 'ZZ Smoke Staff', agree: true, lang: 'en', response_text: 'I disagree about one of the dates.' }) }));
      check('staff e-signs → PDF filed in their document folder', sign.success === true && sign.document_id > 0 && hdb.prepare('SELECT mime FROM staff_documents WHERE id=?').get(sign.document_id).mime === 'application/pdf', JSON.stringify(sign));
      const asgRow = hdb.prepare('SELECT status, full_name, response_text, document_pdf_id FROM hr_document_assignments WHERE id=?').get(aid);
      check('assignment records signed status + name + written response', asgRow.status === 'signed' && asgRow.full_name === 'ZZ Smoke Staff' && /disagree/.test(asgRow.response_text || ''), JSON.stringify(asgRow));
      const sePdf = await fetch(base + `/api/hrdocs/mine/${aid}/pdf?as=${asEmail}`, { headers: { 'X-Service-Key': 'dev-floorplan-key' } });
      check('staff can view their own signed copy (PDF)', sePdf.status === 200 && (sePdf.headers.get('content-type') || '').includes('pdf'), 'status=' + sePdf.status);
      const gone = await j(await fetch(base + `/api/hrdocs/mine/pending?as=${asEmail}`, { headers: SKH }));
      check('signed document drops out of the gate', !(gone.blocking || []).some(b => b.document_id === docId), JSON.stringify({ n: gone.count }));

      // Author sees the signed status + can retrieve the signed PDF.
      const detail = await j(await fetch(base + `/api/hrdocs/documents/${docId}`, { headers: H(token) }));
      const da = (detail.assignments || []).find(a => a.id === aid);
      check('author sees the assignment signed + response, with counts', detail.document.counts.signed === 1 && da && da.status === 'signed' && /disagree/.test(da.response_text || ''), JSON.stringify({ c: detail.document.counts, st: da && da.status }));
      const authPdf = await fetch(base + `/api/hrdocs/documents/${docId}/assignment/${aid}/pdf`, { headers: H(token) });
      check('author can retrieve the signed PDF', authPdf.status === 200 && (authPdf.headers.get('content-type') || '').includes('pdf'), 'status=' + authPdf.status);

      // Decline flow on a second (free-form) document.
      const mk2 = await j(await fetch(base + '/api/hrdocs/documents', { method: 'POST', headers: H(token),
        body: JSON.stringify({ title: 'ZZ Smoke Notice', category: 'general', sign_mode: 'receipt', enforcement: 'reminder', body: { en: { title: 'ZZ Smoke Notice', body: 'Please note the schedule change.' }, es: { title: '', body: '' }, vi: { title: '', body: '' } } }) }));
      await fetch(base + `/api/hrdocs/documents/${mk2.id}/assign`, { method: 'POST', headers: H(token), body: JSON.stringify({ user_ids: [hStaff.id] }) });
      const mine2 = await j(await fetch(base + `/api/hrdocs/mine?as=${asEmail}`, { headers: SKH }));
      const aid2 = (mine2.documents.find(d => d.document_id === mk2.id) || {}).assignment_id;
      const decline = await j(await fetch(base + `/api/hrdocs/mine/${aid2}/decline?as=${asEmail}`, { method: 'POST', headers: SKH, body: JSON.stringify({ reason: 'I do not agree.' }) }));
      check('staff can decline to sign (recorded + author notified)', decline.success === true && hdb.prepare('SELECT status, decline_reason FROM hr_document_assignments WHERE id=?').get(aid2).status === 'declined', JSON.stringify(decline));

      // Delete (the hard alternative to archive): removes the document + its tracking,
      // but KEEPS the signed PDF already filed in the staffer's document folder.
      const signedPdfId = hdb.prepare('SELECT document_pdf_id FROM hr_document_assignments WHERE id=?').get(aid).document_pdf_id;
      const del = await j(await fetch(base + `/api/hrdocs/documents/${docId}`, { method: 'DELETE', headers: H(token) }));
      check('delete a document succeeds + reports how many had signed', del.success === true && del.signed === 1, JSON.stringify(del));
      check('deleted document + its assignments are gone', !hdb.prepare('SELECT 1 FROM hr_documents WHERE id=?').get(docId) && !hdb.prepare('SELECT 1 FROM hr_document_assignments WHERE document_id=?').get(docId));
      check('delete keeps the signed PDF filed in the staffer’s folder', !!signedPdfId && !!hdb.prepare('SELECT 1 FROM staff_documents WHERE id=?').get(signedPdfId));
      const delGone = await fetch(base + `/api/hrdocs/documents/${docId}`, { headers: H(token) });
      check('deleted document no longer loads (404)', delGone.status === 404, 'status=' + delGone.status);

      // Permission: author routes require a manage-cap token.
      const unauth = await fetch(base + '/api/hrdocs/documents');
      check('author document list requires auth (401)', unauth.status === 401, 'status=' + unauth.status);
    }

    // ── Time-off request recipients (local managers + HR + named admin) ─────────
    {
      const sdb = require('../db/database');
      const sched = require('../routes/schedule');
      const ins = sdb.prepare(`INSERT INTO users (name, email, password_hash, role, location_id, is_active) VALUES (?,?,?,?,?,1)`);
      const hrId = Number(ins.run('ZZ Smoke HR', 'zz_hr@phnsmoke.com', 'x', 'hr', null).lastInsertRowid);
      const dungId = Number(ins.run('Dung Nguyen', 'zz_dung@phnsmoke.com', 'x', 'admin', null).lastInsertRowid);
      const otherAdminId = Number(ins.run('ZZ Other Admin', 'zz_admin@phnsmoke.com', 'x', 'admin', null).lastInsertRowid);
      const extra = sched.extraApprovers();
      check('time-off extras include everyone in HR', extra.includes(hrId), JSON.stringify(extra));
      check('time-off extras include the named admin (Dung Nguyen)', extra.includes(dungId));
      check('time-off extras do NOT include other admins (named only)', !extra.includes(otherAdminId));
      // Local managers of the requester's store are still included on top of the extras.
      const locMgrs = sched.requestApprovers(loc1);
      check('local store managers are still the base recipients', Array.isArray(locMgrs));
      sdb.prepare(`DELETE FROM users WHERE id IN (?,?,?)`).run(hrId, dungId, otherAdminId);
    }

    // ── Job applications (public intake + reviewer side) ───────────────────────
    {
      // Public meta + locations (no auth).
      const meta = await j(await fetch(base + '/api/apply/meta'));
      check('apply meta lists positions', Array.isArray(meta.positions) && meta.positions.length > 0);
      const locsR = await j(await fetch(base + '/api/apply/locations'));
      check('apply locations are public', Array.isArray(locsR.locations) && locsR.locations.length > 0);

      // Submit a full application (no auth).
      const sub = await fetch(base + '/api/apply', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ location_id: loc1, first_name: 'Smoke', last_name: 'Candidate', email: 'smoke.cand@example.com',
          phone: '4085550123', positions: ['Server', 'Busser'], employment_type: 'part_time',
          availability: { days: ['Fri', 'Sat'], shifts: ['Evening'] }, work_authorized: '1', over_18: '1',
          refs: [{ name: 'Ref One', relationship: 'Manager', phone: '4085559999' }], certify_true: true, signature_name: 'Smoke Candidate' }) });
      const subJ = await j(sub);
      check('apply submit succeeds', sub.status === 200 && subJ.id > 0, 'status=' + sub.status);
      const appId = subJ.id, upTok = subJ.upload_token;

      // Validation: missing certify is rejected.
      const bad = await fetch(base + '/api/apply', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ location_id: loc1, first_name: 'No', last_name: 'Cert', email: 'n@e.com', phone: '1', positions: ['Server'] }) });
      check('apply rejects without certify_true (400)', bad.status === 400, 'status=' + bad.status);

      // Résumé upload (token-guarded); a second upload is rejected.
      const up = await fetch(base + `/api/apply/${appId}/resume?filename=resume.pdf`, { method: 'POST',
        headers: { 'Content-Type': 'application/pdf', 'x-apply-token': upTok }, body: Buffer.from('%PDF-1.4 smoke resume') });
      check('résumé upload with token succeeds', up.status === 200, 'status=' + up.status);
      const up2 = await fetch(base + `/api/apply/${appId}/resume?filename=x.pdf`, { method: 'POST',
        headers: { 'Content-Type': 'application/pdf', 'x-apply-token': upTok }, body: Buffer.from('again') });
      check('résumé re-upload is rejected (token consumed)', up2.status === 403 || up2.status === 409, 'status=' + up2.status);

      // Reviewer side (owner token).
      const listJ = await j(await fetch(base + '/api/apply/applications', { headers: H(token) }));
      const mine = (listJ.applications || []).find(a => a.id === appId);
      check('reviewer list includes the new application', !!mine);
      check('list parses positions + flags résumé', mine && Array.isArray(mine.positions) && mine.has_resume === true);
      check('status counts are returned', listJ.counts && typeof listJ.counts === 'object');

      const detJ = await j(await fetch(base + `/api/apply/applications/${appId}`, { headers: H(token) }));
      check('detail parses availability + refs', detJ.application && detJ.application.availability && detJ.application.refs.length === 1);

      const patch = await fetch(base + `/api/apply/applications/${appId}`, { method: 'PATCH', headers: H(token),
        body: JSON.stringify({ status: 'interview', rating: 4, bg_check_status: 'requested' }) });
      check('reviewer can update status/rating/bg (PATCH)', patch.status === 200, 'status=' + patch.status);
      const badStatus = await fetch(base + `/api/apply/applications/${appId}`, { method: 'PATCH', headers: H(token), body: JSON.stringify({ status: 'bogus' }) });
      check('PATCH rejects an unknown status (400)', badStatus.status === 400);

      const noteR = await j(await fetch(base + `/api/apply/applications/${appId}/notes`, { method: 'POST', headers: H(token), body: JSON.stringify({ note: 'Looks promising.' }) }));
      check('reviewer can add a note', noteR.success && noteR.note && noteR.note.id > 0);

      const resDl = await fetch(base + `/api/apply/applications/${appId}/resume`, { headers: H(token) });
      check('reviewer can download the résumé', resDl.status === 200);

      // Public list/detail require auth (no token → 401).
      const noAuth = await fetch(base + '/api/apply/applications');
      check('reviewer list requires auth (401)', noAuth.status === 401, 'status=' + noAuth.status);

      // Recipients: everyone in HR is pinged on a new application (named-admin set covered elsewhere).
      const apply = require('../routes/apply');
      const sdb2 = require('../db/database');
      const hrId2 = Number(sdb2.prepare(`INSERT INTO users (name, email, password_hash, role, location_id, is_active) VALUES (?,?,?,?,?,1)`).run('ZZ Apply HR', 'zz_applyhr@phnsmoke.com', 'x', 'hr', null).lastInsertRowid);
      const rec = apply.applicationRecipients(loc1);
      check('application recipients include HR', rec.includes(hrId2), JSON.stringify(rec));
      sdb2.prepare(`DELETE FROM users WHERE id=?`).run(hrId2);
    }

    // ── Careers page (public page + postings + content) ────────────────────────
    {
      const cauth = require('../lib/auth');
      const cdb = require('../db/database');
      // Public page ships with seeded default content.
      const page0 = await j(await fetch(base + '/api/careers/page'));
      check('careers page returns content + benefits', page0.content && Array.isArray(page0.content.benefits) && page0.content.benefits.length > 0);
      check('careers page postings is an array', Array.isArray(page0.postings));

      // Owner (all-location) creates a published posting for loc1.
      const cr = await fetch(base + '/api/careers/postings', { method: 'POST', headers: H(token),
        body: JSON.stringify({ title: 'Dishwasher', location_id: loc1, employment_type: 'part_time', pay_range: '$17/hr', description: 'Evenings', is_published: true }) });
      const crJ = await j(cr); check('owner can create a posting', cr.status === 200 && crJ.id > 0, 'status=' + cr.status);
      const postId = crJ.id;
      const page1 = await j(await fetch(base + '/api/careers/page'));
      check('published posting shows on the public page', (page1.postings || []).some(p => p.id === postId && p.title === 'Dishwasher'));

      // A store manager is scoped to their OWN location on create (and can't edit shared content).
      const mId = Number(cdb.prepare(`INSERT INTO users (name, email, password_hash, role, location_id, is_active) VALUES (?,?,?,?,?,1)`).run('ZZ Careers Mgr', 'zz_cmgr@phnsmoke.com', 'x', 'manager', loc2).lastInsertRowid);
      const mTok = cauth.signToken({ id: mId, name: 'ZZ Careers Mgr', role: 'manager', location_id: loc2 });
      const mCreate = await j(await fetch(base + '/api/careers/postings', { method: 'POST', headers: H(mTok), body: JSON.stringify({ title: 'Busser', location_id: loc1 }) }));
      check('manager can create a posting', mCreate.success === true);
      const mList = await j(await fetch(base + '/api/careers/postings', { headers: H(mTok) }));
      const mBusser = (mList.postings || []).find(p => p.title === 'Busser');
      check('manager posting is forced to their own store (not loc1)', mBusser && mBusser.location_id === loc2);
      check('manager cannot edit shared content (flag false)', mList.can_edit_content === false);

      const mContent = await fetch(base + '/api/careers/content', { method: 'PUT', headers: H(mTok), body: JSON.stringify({ headline: 'x' }) });
      check('manager content edit is forbidden (403)', mContent.status === 403, 'status=' + mContent.status);

      // Owner (org cap) may edit the shared intro + benefits; it reflects publicly.
      const oContent = await fetch(base + '/api/careers/content', { method: 'PUT', headers: H(token),
        body: JSON.stringify({ headline: 'Join Pho Ha Noi', intro: 'Come grow with us.', benefits: [{ title: 'Tips', text: 'Share the pool' }] }) });
      check('owner can edit careers content (200)', oContent.status === 200, 'status=' + oContent.status);
      const page2 = await j(await fetch(base + '/api/careers/page'));
      check('content edit reflects on the public page', page2.content.headline === 'Join Pho Ha Noi' && page2.content.benefits.length === 1);

      // Unpublishing hides the posting from the public page.
      await fetch(base + `/api/careers/postings/${postId}`, { method: 'PUT', headers: H(token), body: JSON.stringify({ is_published: false }) });
      const page3 = await j(await fetch(base + '/api/careers/page'));
      check('unpublished posting is hidden from the public page', !(page3.postings || []).some(p => p.id === postId));

      // Management list requires auth.
      const noAuth = await fetch(base + '/api/careers/postings');
      check('careers postings list requires auth (401)', noAuth.status === 401, 'status=' + noAuth.status);
      // (No user cleanup: this is the last block on a throwaway temp DB, and the
      // manager's POSTs leave audit/activity-log rows that reference the user.)
    }

    // ── 🏷️ Label Maker payloads (PHN-…|Q|W|L|D) parse + receive-by-count ─────────
    {
      const { parseScan } = require('../lib/barcode');
      const { resolveScan, receiveExisting, createAndReceive } = require('../lib/receive');
      const db = require('../db/database');

      const p1 = parseScan('PHN-EGGROLLS');
      check('PHN label: bare key keeps verbatim code', p1.code === 'PHN-EGGROLLS' && p1.gtin === null && p1.qty === null);
      const p2 = parseScan('PHN-EGGROLLS|Q12');
      check('PHN label: count (Q) parsed, code is the key', p2.code === 'PHN-EGGROLLS' && p2.qty === 12);
      const p3 = parseScan('PHN-EGGROLLS|Q25|W15.25|LA12|D261209');
      check('PHN label: Q/W/L/D all parsed', p3.qty === 25 && p3.weightLb === 15.25 && p3.lot === 'A12' && p3.packDate === '2026-12-09');
      check('PHN label: cost is never encoded (no cost field)', p3.unitCost === undefined && p3.cost === undefined);
      // Existing formats are untouched by the new branch.
      check('plain UPC still normalizes to a GTIN', parseScan('0602569000493').gtin === '602569000493');
      check('AvaWeigh scale label still decoded (weight only)', parseScan('2156000002372').weightLb === 2.37);
      check('GS1-128 still parsed (GTIN + net weight)', parseScan('(01)96063000120625(3202)004294').weightLb === 42.94);

      // End-to-end: a count encoded on the label is received without typing a quantity.
      const loc = db.prepare('SELECT id FROM locations ORDER BY id LIMIT 1').get().id;
      const user = { id: 1 };
      const cr = createAndReceive({ locId: loc, body: { barcode: 'PHN-SMOKE-ROLL|Q12', item_name: 'Smoke rolls', unit: 'each', is_catch_weight: 0 }, user });
      check('PHN receive: new count item opens at encoded Q12', cr.ok && cr.received === 12);
      const stored = db.prepare('SELECT barcode, quantity FROM inventory WHERE location_id=? AND barcode=?').get(loc, 'PHN-SMOKE-ROLL');
      check('PHN receive: stored barcode is the clean key (no |Q…)', !!stored && stored.barcode === 'PHN-SMOKE-ROLL');
      const info = resolveScan({ locId: loc, code: 'PHN-SMOKE-ROLL|Q25' });
      check('PHN receive: resolveScan matches the item by key', info.in_stock && info.code === 'PHN-SMOKE-ROLL' && info.parsed.qty === 25);
      const rx = receiveExisting({ locId: loc, item: info.item, body: { code: 'PHN-SMOKE-ROLL|Q25', confirm: true }, user });
      check('PHN receive: Q25 added with no typed quantity (12→37)', rx.ok && rx.added === 25 && rx.item.quantity === 37);
    }
  } catch (e) {
    fail++; console.log('  FAIL  exception: ' + e.message);
  } finally {
    server.close();
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
