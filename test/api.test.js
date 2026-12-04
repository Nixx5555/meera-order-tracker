// End-to-end API tests. Run with: npm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ordertest-'));
process.env.ADMIN_PASSWORD = 'admin123';
const app = require('../src/server');

let server; let base;
before(async () => {
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

function client() {
  let cookie = '';
  const call = async (method, url, body) => {
    const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const data = await res.json().catch(() => null);
    return { status: res.status, data };
  };
  return { call, cookie: () => cookie, login: (u, p) => call('POST', '/api/auth/login', { username: u, password: p }) };
}

const admin = client();
const staff = client();
let poshak; let saree; let workerA; let workerB; let order;

test('rejects unauthenticated and wrong password', async () => {
  const c = client();
  assert.equal((await c.call('GET', '/api/orders')).status, 401);
  assert.equal((await c.login('admin', 'nope')).status, 401);
});

test('admin logs in and sees seeded stage flows', async () => {
  assert.equal((await admin.login('admin', 'admin123')).status, 200);
  const meta = (await admin.call('GET', '/api/meta')).data;
  poshak = meta.product_types.find((t) => t.name === 'Poshak');
  saree = meta.product_types.find((t) => t.name === 'Saree');
  assert.deepEqual(poshak.stages.map((s) => s.name), ['Dyeing', 'Kali Cutting', 'Handwork', 'Tailor', 'Mangi Aari', 'Gota Patti']);
  assert.deepEqual(saree.stages.map((s) => s.name), ['Dyeing', 'Handwork', 'Fall Piku', 'Charak']);
});

test('admin creates workers and a staff user', async () => {
  workerA = (await admin.call('POST', '/api/workers', { name: 'Ramesh', skills: 'Dyeing' })).data.id;
  workerB = (await admin.call('POST', '/api/workers', { name: 'Salim', skills: 'Tailor' })).data.id;
  const r = await admin.call('POST', '/api/users', { username: 'counter1', full_name: 'Counter PC', password: 'secret1', role: 'staff' });
  assert.equal(r.status, 201);
  assert.equal((await staff.login('counter1', 'secret1')).status, 200);
});

test('staff creates an order with poshak + saree items and advance', async () => {
  const r = await staff.call('POST', '/api/orders', {
    customer_name: 'Sunita Sharma', customer_phone: '9876543210', due_date: '2030-01-10', advance: 1000,
    items: [
      { product_type_id: poshak.id, design_no: 'P-101', price: 5000, worker_id: workerA },
      { product_type_id: saree.id, design_no: 'S-22', price: 2000, quantity: 2, customer_name: 'Bride' },
    ],
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  order = r.data;
  assert.match(order.order_no, /^ORD-\d{4}$/);
  assert.equal(order.total_amount, 9000);
  assert.equal(order.paid, 1000);
  assert.equal(order.balance, 8000);
  assert.equal(order.items.length, 2);
  assert.equal(order.items[0].current_stage, 'Dyeing');
  assert.equal(order.items[0].stages[0].worker_id, workerA);
  assert.equal(order.items[1].stages.length, 4);
});

test('order validation', async () => {
  assert.equal((await staff.call('POST', '/api/orders', { customer_name: 'X', items: [] })).status, 400);
  assert.equal((await staff.call('POST', '/api/orders', { customer_name: '', items: [{ product_type_id: poshak.id, design_no: 'a' }] })).status, 400);
  assert.equal((await staff.call('POST', '/api/orders', { customer_name: 'X', items: [{ product_type_id: poshak.id }] })).status, 400);
});

test('advance through all poshak stages, undo, then deliver', async () => {
  const id = order.items[0].id;
  let it = (await staff.call('POST', `/api/items/${id}/advance`, { next_worker_id: workerB })).data;
  assert.equal(it.current_stage, 'Kali Cutting');
  assert.equal(it.stages[1].worker_id, workerB);
  it = (await staff.call('POST', `/api/items/${id}/revert`)).data;
  assert.equal(it.current_stage, 'Dyeing');
  for (let i = 0; i < 6; i += 1) it = (await staff.call('POST', `/api/items/${id}/advance`, {})).data;
  assert.equal(it.status, 'ready');
  assert.equal((await staff.call('POST', `/api/items/${id}/advance`, {})).status, 400);
  it = (await staff.call('POST', `/api/items/${id}/deliver`, { delivered: true })).data;
  assert.equal(it.status, 'delivered');
});

test('edit a stage directly and the item', async () => {
  const it0 = order.items[1];
  const st = it0.stages[2];
  let it = (await staff.call('PUT', `/api/stages/${st.id}`, { worker_id: workerB, notes: 'urgent' })).data;
  assert.equal(it.stages[2].worker_name, 'Salim');
  it = (await staff.call('PUT', `/api/items/${it0.id}`, { design_no: 'S-22B', product_type_id: poshak.id })).data;
  assert.equal(it.design_no, 'S-22B');
  assert.equal(it.stages.length, 6, 'type change rebuilds stages when nothing is done');
});

test('order history records stage moves', async () => {
  const o = (await staff.call('GET', `/api/orders/${order.id}`)).data;
  assert.ok(o.activity.some((a) => a.details.includes('Dyeing completed')));
  assert.ok(o.activity.some((a) => a.details.includes('READY')));
});

test('payments and dashboard', async () => {
  const o = (await staff.call('POST', `/api/orders/${order.id}/payments`, { amount: 3000, mode: 'UPI' })).data;
  assert.equal(o.balance, 5000);
  const d = (await staff.call('GET', '/api/dashboard')).data;
  assert.equal(d.stats.active_orders, 1);
  assert.equal(d.stats.in_production, 1);
});

test('agreed / received / pending with multiple payments', async () => {
  let o = (await staff.call('POST', `/api/orders/${order.id}/payments`, { amount: 500, mode: 'Cash', note: 'second' })).data;
  assert.equal(o.total_amount, 9000);
  assert.equal(o.payments.length, 3);
  assert.equal(o.paid, 4500);
  assert.equal(o.balance, 4500);
  assert.equal((await staff.call('POST', `/api/orders/${order.id}/payments`, { amount: 0 })).status, 400);
  assert.equal((await staff.call('DELETE', `/api/payments/${o.payments[2].id}`)).status, 403);
  o = (await admin.call('DELETE', `/api/payments/${o.payments[2].id}`)).data;
  assert.equal(o.balance, 5000);
  o = (await staff.call('PUT', `/api/orders/${order.id}`, { total_amount: 10000 })).data;
  assert.equal(o.balance, 6000, 'agreed amount can be changed later');
  const list = (await staff.call('GET', '/api/orders')).data;
  assert.equal(list[0].paid, 4000);
  assert.equal(list[0].balance, 6000);
  const d = (await staff.call('GET', '/api/dashboard')).data;
  assert.equal(d.stats.pending_payments, 6000);
  assert.equal(d.stats.received_month, 4000);
});

test('production board and worker pages', async () => {
  const board = (await staff.call('GET', `/api/board?type_id=${poshak.id}`)).data;
  assert.ok(board.every((i) => i.product_type_id === poshak.id && !i.delivered));
  const w = (await staff.call('GET', `/api/workers/${workerB}`)).data;
  assert.ok(w.history.length >= 1, 'Salim has completed stages');
  const ws = (await staff.call('GET', '/api/workers')).data;
  assert.equal(ws.length, 2);
  assert.ok(ws.every((x) => 'email' in x));
});

test('search and filters on orders', async () => {
  assert.equal((await staff.call('GET', '/api/orders?q=S-22B')).data.length, 1);
  assert.equal((await staff.call('GET', '/api/orders?q=9876543210')).data.length, 1);
  assert.equal((await staff.call('GET', '/api/orders?q=nomatch')).data.length, 0);
  assert.equal((await staff.call('GET', `/api/orders?worker_id=${workerB}`)).data.length, 1);
});

test('admin edits a stage flow; new items use it, old items keep theirs', async () => {
  await admin.call('PUT', `/api/product-types/${saree.id}`, { stages: ['Dyeing', 'Handwork', 'Fall Piku', 'Charak', 'Polish'] });
  const o = (await staff.call('POST', `/api/orders/${order.id}/items`, { product_type_id: saree.id, design_no: 'S-NEW' })).data;
  const newItem = o.items.find((i) => i.design_no === 'S-NEW');
  assert.equal(newItem.stages.length, 5);
  await admin.call('PUT', `/api/product-types/${saree.id}`, { stages: ['Dyeing', 'Handwork', 'Fall Piku', 'Charak'] });
});

test('disabled user cannot log in; password change works', async () => {
  const u = (await admin.call('POST', '/api/users', { username: 'temp1', full_name: 'Temp', password: 'temp123' })).data;
  const t = client();
  assert.equal((await t.login('temp1', 'temp123')).status, 200);
  assert.equal((await t.call('POST', '/api/me/password', { current: 'wrong', password: 'newpass1' })).status, 400);
  assert.equal((await t.call('POST', '/api/me/password', { current: 'temp123', password: 'newpass1' })).status, 200);
  await admin.call('PUT', `/api/users/${u.id}`, { active: false });
  assert.equal((await t.call('GET', '/api/me')).status, 401, 'session ended');
  assert.equal((await t.login('temp1', 'newpass1')).status, 401);
});

test('backup download (admin only)', async () => {
  assert.equal((await staff.call('GET', '/api/admin/backup')).status, 403);
  const res = await fetch(base + '/api/admin/backup', { headers: { cookie: admin.cookie() } });
  assert.equal(res.status, 200);
  const buf = Buffer.from(await res.arrayBuffer());
  assert.equal(buf.subarray(0, 15).toString(), 'SQLite format 3');
});

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
let designId;

test('design catalogue: unique design no, photo, linked workers and order items', async () => {
  const r = await staff.call('POST', '/api/designs', { design_no: 'P-101', name: 'Rajputi poshak', product_type_id: poshak.id, worker_ids: [workerA], photo: PNG });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  designId = r.data.id;
  assert.ok(r.data.photo_url);
  assert.deepEqual(r.data.workers.map((w) => w.name), ['Ramesh']);
  const dup = await staff.call('POST', '/api/designs', { design_no: 'p-101' });
  assert.equal(dup.status, 400, 'design no must be unique (case-insensitive)');
  const photo = await fetch(base + r.data.photo_url, { headers: { cookie: staff.cookie() } });
  assert.equal(photo.status, 200);
  const o = (await staff.call('GET', `/api/orders/${order.id}`)).data;
  assert.ok(o.items.find((i) => i.design_no === 'P-101').design_photo_url, 'order item shows catalogue photo');
  const w = (await staff.call('GET', `/api/workers/${workerA}`)).data;
  assert.equal(w.designs.length, 1);
  assert.equal((await staff.call('POST', '/api/designs', { design_no: 'X', photo: 'data:text/plain;base64,aGk=' })).status, 400);
});

test('worker stock ledger: given / returned / balance', async () => {
  await staff.call('POST', `/api/workers/${workerA}/stock`, { direction: 'given', material: 'Georgette', quantity: 10, unit: 'meter', design_no: 'P-101' });
  await staff.call('POST', `/api/workers/${workerA}/stock`, { direction: 'given', material: 'Gota', quantity: 5, unit: 'roll' });
  let st = (await staff.call('POST', `/api/workers/${workerA}/stock`, { direction: 'returned', material: 'georgette', quantity: 2.5, unit: 'meter' })).data;
  const g = st.balance.find((b) => b.material.toLowerCase() === 'georgette');
  assert.equal(g.balance, 7.5);
  assert.equal(st.entries.length, 3);
  assert.ok(st.entries.find((e) => e.design_no === 'P-101').item_id, 'linked to the order item');
  assert.equal((await staff.call('POST', `/api/workers/${workerA}/stock`, { direction: 'given', material: 'x', quantity: 0 })).status, 400);
  assert.equal((await staff.call('DELETE', `/api/stock/${st.entries[0].id}`)).status, 403);
  const all = (await staff.call('GET', '/api/stock')).data;
  assert.equal(all.balances.length, 2);
});

test('worker login sees only their own page', async () => {
  const r = await admin.call('POST', '/api/users', { username: 'ramesh', full_name: 'Ramesh', password: 'ramesh1', role: 'worker', worker_id: workerA });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal((await admin.call('POST', '/api/users', { username: 'nobody', full_name: 'X', password: 'xxxxxx', role: 'worker' })).status, 400);
  const wk = client();
  assert.equal((await wk.login('ramesh', 'ramesh1')).status, 200);
  const my = (await wk.call('GET', '/api/my')).data;
  assert.equal(my.name, 'Ramesh');
  assert.equal(my.stock.entries.length, 3);
  assert.equal(my.designs.length, 1);
  for (const url of ['/api/orders', '/api/workers', `/api/workers/${workerB}`, '/api/expenses', '/api/dashboard', '/api/stock', '/api/meta']) {
    assert.equal((await wk.call('GET', url)).status, 403, url);
  }
  const photo = await fetch(`${base}/api/designs/${designId}/photo`, { headers: { cookie: wk.cookie() } });
  assert.equal(photo.status, 200, 'worker can see photos of own designs');
  const other = (await staff.call('POST', '/api/designs', { design_no: 'OTHER-1', worker_ids: [workerB], photo: PNG })).data;
  const p2 = await fetch(`${base}/api/designs/${other.id}/photo`, { headers: { cookie: wk.cookie() } });
  assert.equal(p2.status, 403, "worker cannot see other workers' designs");
});

test('google sheets settings validate the URL and report offline errors', async () => {
  assert.equal((await admin.call('PUT', '/api/settings/gsheets', { url: 'https://evil.example.com/x', secret: 's' })).status, 400);
  assert.equal((await staff.call('GET', '/api/settings/gsheets')).status, 403);
  const g = (await admin.call('GET', '/api/settings/gsheets')).data;
  assert.equal(g.enabled, false);
  assert.equal((await admin.call('POST', '/api/settings/gsheets/sync')).status, 400, 'not set up yet');
});

test('google sheets sync sends only that worker\'s data and stores the sheet link', async () => {
  const http = require('node:http');
  const gsheets = require('../src/gsheets');
  const got = [];
  const mock = http.createServer((req, res) => {
    let body = ''; req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const b = JSON.parse(body); got.push(b);
      res.setHeader('Content-Type', 'application/json');
      if (b.secret !== 'sek') return res.end(JSON.stringify({ ok: false, error: 'Wrong secret key' }));
      res.end(JSON.stringify({ ok: true, results: b.workers.map((w) => ({ worker_id: w.worker_id, ok: true, sheet_id: 'S' + w.worker_id, url: 'https://docs.google.com/x/' + w.worker_id })) }));
    });
  }).listen(0);
  await new Promise((r) => mock.once('listening', r));
  await admin.call('PUT', `/api/workers/${workerA}`, { email: 'ramesh@gmail.com' });
  gsheets.setSetting(1, 'gsheet_url', `http://127.0.0.1:${mock.address().port}/exec`);
  gsheets.setSetting(1, 'gsheet_secret', 'sek');
  const r = await gsheets.syncStore(1);
  assert.equal(r.synced, 1);
  assert.equal(got[0].workers.length, 1, 'only workers with a Gmail');
  const w = got[0].workers[0];
  assert.equal(w.email, 'ramesh@gmail.com');
  assert.ok(w.ledger.length === 3 && w.balance.length === 2 && w.designs.length === 1);
  const after = (await admin.call('GET', `/api/workers/${workerA}`)).data;
  assert.equal(after.sheet_url, `https://docs.google.com/x/${workerA}`);
  assert.equal(after.sheet_dirty, 0);
  assert.equal((await gsheets.syncStore(1)).synced, 0, 'nothing changed, nothing sent');
  await staff.call('POST', `/api/workers/${workerA}/stock`, { direction: 'given', material: 'Zari', quantity: 1 });
  assert.equal((await gsheets.syncStore(1)).synced, 1, 'a new stock entry triggers a sync');
  gsheets.setSetting(1, 'gsheet_secret', 'bad');
  await assert.rejects(gsheets.syncStore(1, { force: true }), /Wrong secret/);
  mock.close();
  await staff.call('DELETE', '/api/none').catch(() => {});
});

test('GST calculation (inclusive / exclusive / slab)', () => {
  const C = require('../public/billing-calc');
  const inc = C.compute([{ qty: 1, rate: 1050, gst_rate: 5 }], { gst_mode: 'inclusive' });
  assert.equal(inc.total, 1050); assert.equal(inc.taxable, 1000); assert.equal(inc.cgst, 25); assert.equal(inc.sgst, 25);
  const exc = C.compute([{ qty: 2, rate: 1000, gst_rate: 5 }], { gst_mode: 'exclusive', discount: 200 });
  assert.equal(exc.taxable, 1800); assert.equal(exc.tax, 90); assert.equal(exc.total, 1890);
  const igst = C.compute([{ qty: 1, rate: 1000, gst_rate: 18 }], { gst_mode: 'exclusive', interstate: true });
  assert.equal(igst.igst, 180); assert.equal(igst.cgst, 0);
  assert.equal(C.defaultRate({ gst_mode: 'inclusive', default_rate: 5, slab_on: true, slab_limit: 2500, slab_high_rate: 18 }, 3000), 18);
  assert.equal(C.defaultRate({ gst_mode: 'inclusive', default_rate: 5, slab_on: true, slab_limit: 2500, slab_high_rate: 18 }, 2000), 5);
  assert.equal(C.defaultRate({ gst_mode: 'none' }, 2000), 0);
});

test('barcode billing: products, scan lookup, bill with order items + advance, cancel', async () => {
  const p = (await staff.call('POST', '/api/products', { name: 'Dupatta', price: 800, stock_qty: 10 })).data;
  assert.match(p.barcode, /^PR\d{6}$/);
  assert.equal((await staff.call('POST', '/api/products', { name: 'Dup', barcode: p.barcode })).status, 400);
  let look = (await staff.call('GET', `/api/billing/lookup?code=${p.barcode}`)).data;
  assert.equal(look.line.kind, 'product'); assert.equal(look.line.gst_rate, 5);
  const o = (await staff.call('POST', '/api/orders', { customer_name: 'Bill Test', advance: 1000,
    items: [{ product_type_id: poshak.id, design_no: 'B-1', price: 3000 }, { product_type_id: saree.id, design_no: 'B-2', price: 2000 }] })).data;
  const code = 'IT' + String(o.items[0].id).padStart(6, '0');
  look = (await staff.call('GET', `/api/billing/lookup?code=${code}`)).data;
  assert.equal(look.line.kind, 'order_item'); assert.equal(look.line.gst_rate, 18, 'above 2500 uses the high slab');
  const byOrder = (await staff.call('GET', `/api/billing/lookup?code=${o.order_no}`)).data;
  assert.equal(byOrder.kind, 'order'); assert.equal(byOrder.lines.length, 2); assert.equal(byOrder.order.paid, 1000);
  assert.equal((await staff.call('GET', '/api/billing/lookup?code=NOPE')).status, 404);

  const r = await staff.call('POST', '/api/bills', { customer_name: 'Bill Test', received: 4000, payment_mode: 'UPI',
    lines: [...byOrder.lines, { ...look.line, ...productLineOf(p) }].map((l) => ({ kind: l.kind, ref_id: l.ref_id, qty: l.qty, rate: l.rate, gst_rate: l.gst_rate, description: l.description })) });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const bill = r.data;
  assert.match(bill.bill_no, /^INV\/\d{2}-\d{2}\/0001$/);
  assert.equal(bill.total, 5800);
  assert.equal(bill.advance_adjusted, 1000);
  assert.equal(bill.payable_now, 4800);
  assert.equal(bill.balance, 800);
  const ord = (await staff.call('GET', `/api/orders/${o.id}`)).data;
  assert.equal(ord.paid, 5000, 'advance 1000 + 4000 from bill');
  assert.equal(ord.balance, 0);
  assert.equal(ord.status, 'delivered');
  assert.ok(ord.items.every((i) => i.delivered));
  const prod = (await staff.call('GET', '/api/products')).data.find((x) => x.id === p.id);
  assert.equal(prod.stock_qty, 9);
  assert.equal((await staff.call('POST', '/api/bills', { lines: [{ kind: 'order_item', ref_id: o.items[0].id, qty: 1, rate: 1 }] })).status, 400, 'cannot bill twice');
  const list = (await staff.call('GET', '/api/bills')).data;
  assert.equal(list.summary.total, 5800);
  assert.equal((await staff.call('POST', `/api/bills/${bill.id}/cancel`)).status, 403);
  const c = (await admin.call('POST', `/api/bills/${bill.id}/cancel`)).data;
  assert.equal(c.status, 'cancelled');
  assert.equal((await staff.call('GET', `/api/orders/${o.id}`)).data.paid, 1000, 'bill payment removed');
  assert.equal((await staff.call('GET', '/api/products')).data.find((x) => x.id === p.id).stock_qty, 10);
});
function productLineOf(p) { return { kind: 'product', ref_id: p.id, qty: 1, rate: p.price, gst_rate: 5, description: p.name }; }

test('expenses: staff adds, only admin edits/deletes', async () => {
  const r = await staff.call('POST', '/api/expenses', { category: 'Electricity', amount: 2500, description: 'Nov bill' });
  assert.equal(r.status, 201);
  assert.equal((await staff.call('DELETE', `/api/expenses/${r.data.id}`)).status, 403);
  assert.equal((await admin.call('PUT', `/api/expenses/${r.data.id}`, { amount: 2600 })).status, 200);
  const list = (await staff.call('GET', '/api/expenses')).data;
  assert.equal(list.total, 2600);
  assert.equal(list.by_category[0].category, 'Electricity');
});

test('role checks: staff cannot manage users, workers or delete orders', async () => {
  assert.equal((await staff.call('GET', '/api/users')).status, 403);
  assert.equal((await staff.call('POST', '/api/workers', { name: 'X' })).status, 403);
  assert.equal((await staff.call('DELETE', `/api/orders/${order.id}`)).status, 403);
});

test('multi-store: data is isolated per store', async () => {
  const s = await admin.call('POST', '/api/stores', { name: 'Branch 2', order_prefix: 'BR2' });
  assert.equal(s.status, 201);
  await admin.call('POST', '/api/me/store', { store_id: s.data.id });
  const orders = (await admin.call('GET', '/api/orders?status=all')).data;
  assert.equal(orders.length, 0);
  const meta = (await admin.call('GET', '/api/meta')).data;
  assert.equal(meta.product_types.length, 2, 'new store gets default flows');
  assert.equal((await admin.call('GET', `/api/orders/${order.id}`)).status, 404);
  const next = (await admin.call('GET', '/api/orders/next-number')).data;
  assert.equal(next.order_no, 'BR2-0001');
  assert.equal((await staff.call('POST', '/api/me/store', { store_id: s.data.id })).status, 403);
});

test('admin can delete the order', async () => {
  await admin.call('POST', '/api/me/store', { store_id: 1 });
  assert.equal((await admin.call('DELETE', `/api/orders/${order.id}`)).status, 200);
  assert.equal((await admin.call('GET', `/api/orders/${order.id}`)).status, 404);
});
