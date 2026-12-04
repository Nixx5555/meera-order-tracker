// Order tracking server for custom poshak & saree manufacturing.
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const crypto = require('node:crypto');
const express = require('express');
const { db, bootstrap, seedStore, tx, DATA_DIR } = require('./db');
const { hashPassword, verifyPassword, newToken } = require('./auth-utils');
const gsheets = require('./gsheets');

bootstrap();

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '15mb' })); // photos are sent as base64

// ---------- helpers ----------
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (msg) => new HttpError(400, msg);
const plain = (row) => (row ? { ...row } : row);
const rows = (list) => list.map((r) => ({ ...r }));

function str(v, max = 500) {
  if (v === undefined || v === null) return '';
  return String(v).trim().slice(0, max);
}
function reqStr(v, field, max = 200) {
  const s = str(v, max);
  if (!s) throw bad(`${field} is required`);
  return s;
}
function num(v, def = 0) {
  if (v === undefined || v === null || v === '') return def;
  const n = Number(v);
  if (!Number.isFinite(n)) throw bad('Invalid number');
  return n;
}
function dateOrNull(v) {
  const s = str(v, 10);
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw bad('Dates must be YYYY-MM-DD');
  return s;
}
function idOrNull(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw bad('Invalid id');
  return n;
}
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const nowSql = "datetime('now')";

function parseCookies(header) {
  const out = {};
  (header || '').split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}

function log(req, { entity, entity_id = null, order_id = null, item_id = null, action, details = '' }) {
  db.prepare(`INSERT INTO activity_log (store_id, user_id, user_name, entity, entity_id, order_id, item_id, action, details)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(req.storeId ?? null, req.user?.id ?? null, req.user?.full_name ?? null, entity, entity_id, order_id, item_id, action, details);
}

// ---------- auth ----------
const SESSION_DAYS = 30;
const WORKER_PATHS = new Set(['/me', '/me/password', '/my']);
const WORKER_PATH_RE = /^\/designs\/\d+\/photo$/; // checked per design below
const loginAttempts = new Map();

function auth(req, res, next) {
  const token = parseCookies(req.headers.cookie).sid;
  if (!token) return res.status(401).json({ error: 'Not logged in' });
  const s = db.prepare(`SELECT s.token, s.current_store_id, u.* FROM sessions s JOIN users u ON u.id = s.user_id
                        WHERE s.token = ? AND s.expires_at > datetime('now') AND u.active = 1`).get(token);
  if (!s) return res.status(401).json({ error: 'Session expired, please log in again' });
  req.token = token;
  req.user = { id: s.id, username: s.username, full_name: s.full_name, role: s.role, all_stores: !!s.all_stores, store_id: s.store_id, worker_id: s.worker_id };
  req.storeId = (req.user.all_stores && s.current_store_id) ? s.current_store_id : s.store_id;
  // Worker logins can only see their own page.
  if (req.user.role === 'worker' && !WORKER_PATHS.has(req.path) && !WORKER_PATH_RE.test(req.path)) return res.status(403).json({ error: 'Workers can only see their own work and stock' });
  next();
}
function adminOnly(req, res, next) {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin access required' });
  next();
}

app.post('/api/auth/login', (req, res) => {
  const ip = req.ip;
  const a = loginAttempts.get(ip) || { n: 0, t: Date.now() };
  if (Date.now() - a.t > 15 * 60 * 1000) { a.n = 0; a.t = Date.now(); }
  if (a.n >= 10) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  const username = str(req.body.username, 100);
  const user = db.prepare('SELECT * FROM users WHERE username = ? AND active = 1').get(username);
  if (!user || !verifyPassword(req.body.password || '', user.password_hash)) {
    a.n += 1; loginAttempts.set(ip, a);
    return res.status(401).json({ error: 'Wrong username or password' });
  }
  loginAttempts.delete(ip);
  const token = newToken();
  db.prepare(`INSERT INTO sessions (token, user_id, current_store_id, expires_at)
              VALUES (?, ?, ?, datetime('now', '+${SESSION_DAYS} days'))`).run(token, user.id, user.store_id);
  res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}`);
  res.json({ ok: true });
});

app.post('/api/auth/logout', (req, res) => {
  const token = parseCookies(req.headers.cookie).sid;
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
  res.json({ ok: true });
});

app.use('/api', auth);

app.get('/api/me', (req, res) => {
  const store = plain(db.prepare('SELECT * FROM stores WHERE id = ?').get(req.storeId));
  const stores = req.user.all_stores
    ? rows(db.prepare('SELECT id, name FROM stores WHERE active = 1 ORDER BY id').all())
    : [{ id: store.id, name: store.name }];
  res.json({ user: req.user, store, stores });
});

app.post('/api/me/password', (req, res) => {
  const u = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
  if (!verifyPassword(req.body.current || '', u.password_hash)) throw bad('Current password is wrong');
  const pwd = str(req.body.password, 200);
  if (pwd.length < 6) throw bad('New password must be at least 6 characters');
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(pwd), req.user.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(req.user.id, req.token);
  res.json({ ok: true });
});

app.post('/api/me/store', (req, res) => {
  if (!req.user.all_stores) throw new HttpError(403, 'You can only access your own store');
  const id = idOrNull(req.body.store_id);
  const s = db.prepare('SELECT id FROM stores WHERE id = ? AND active = 1').get(id);
  if (!s) throw bad('Store not found');
  db.prepare('UPDATE sessions SET current_store_id = ? WHERE token = ?').run(id, req.token);
  res.json({ ok: true });
});

// ---------- meta (dropdown data) ----------
function productTypes(storeId, includeInactive = false) {
  const types = rows(db.prepare(`SELECT * FROM product_types WHERE store_id = ? ${includeInactive ? '' : 'AND active = 1'} ORDER BY id`).all(storeId));
  const st = db.prepare('SELECT id, seq, name FROM stage_templates WHERE product_type_id = ? ORDER BY seq');
  types.forEach((t) => { t.stages = rows(st.all(t.id)); });
  return types;
}

app.get('/api/meta', (req, res) => {
  res.json({
    product_types: productTypes(req.storeId),
    workers: rows(db.prepare('SELECT id, name, skills FROM workers WHERE store_id = ? AND active = 1 ORDER BY name').all(req.storeId)),
    expense_categories: rows(db.prepare('SELECT id, name FROM expense_categories WHERE store_id = ? ORDER BY name').all(req.storeId)).map((c) => c.name),
    designs: rows(db.prepare(`SELECT d.id, d.design_no, d.name, d.product_type_id, (d.photo != '') AS has_photo,
        (SELECT GROUP_CONCAT(worker_id) FROM design_workers x WHERE x.design_id = d.id) AS worker_ids
      FROM designs d WHERE d.store_id = ? ORDER BY d.design_no`).all(req.storeId)),
  });
});

// ---------- items / stages helpers ----------
const ITEM_SELECT = `SELECT i.*, w.name AS worker_name, o.order_no, o.customer_name AS order_customer, o.customer_phone,
  o.due_date AS order_due_date, o.status AS order_status
  FROM order_items i JOIN orders o ON o.id = i.order_id LEFT JOIN workers w ON w.id = i.worker_id`;

function decorateItems(items) {
  if (!items.length) return items;
  const ids = items.map((i) => i.id);
  const stages = rows(db.prepare(`SELECT s.*, w.name AS worker_name FROM item_stages s LEFT JOIN workers w ON w.id = s.worker_id
    WHERE s.item_id IN (${ids.map(() => '?').join(',')}) ORDER BY s.item_id, s.seq`).all(...ids));
  const byItem = {};
  stages.forEach((s) => { (byItem[s.item_id] ||= []).push(s); });
  const designMap = {};
  const dq = db.prepare("SELECT id, photo FROM designs WHERE store_id = ? AND design_no = ?");
  items.forEach((it) => {
    const key = `${it.store_id}|${String(it.design_no).toLowerCase()}`;
    if (!(key in designMap)) designMap[key] = it.store_id ? (dq.get(it.store_id, it.design_no) || null) : null;
    const d = designMap[key];
    it.catalogue_design_id = d ? d.id : null;
    it.design_photo_url = d && d.photo ? `/api/designs/${d.id}/photo?v=${encodeURIComponent(d.photo)}` : '';
  });
  items.forEach((it) => {
    it.stages = byItem[it.id] || [];
    const cur = it.stages.find((s) => s.status !== 'done');
    it.current_stage = cur ? cur.name : null;
    it.current_stage_id = cur ? cur.id : null;
    it.current_stage_worker = cur ? (cur.worker_name || null) : null;
    it.stages_done = it.stages.filter((s) => s.status === 'done').length;
    it.stages_total = it.stages.length;
    it.status = it.delivered ? 'delivered' : (cur ? 'in_production' : 'ready');
    it.effective_due = it.due_date || it.order_due_date || null;
  });
  return items;
}

function getItem(storeId, id) {
  const it = db.prepare(`${ITEM_SELECT} WHERE i.id = ? AND i.store_id = ?`).get(id, storeId);
  if (!it) throw new HttpError(404, 'Item not found');
  return decorateItems([{ ...it }])[0];
}

function workerCheck(storeId, workerId) {
  if (!workerId) return null;
  const w = db.prepare('SELECT id FROM workers WHERE id = ? AND store_id = ?').get(workerId, storeId);
  if (!w) throw bad('Worker not found');
  return workerId;
}

function insertItem(req, orderId, data) {
  const type = db.prepare('SELECT * FROM product_types WHERE id = ? AND store_id = ?').get(idOrNull(data.product_type_id), req.storeId);
  if (!type) throw bad('Choose a product type (Poshak / Saree) for every item');
  const designNo = reqStr(data.design_no, 'Design no', 100);
  const workerId = workerCheck(req.storeId, idOrNull(data.worker_id));
  const itemNo = (db.prepare('SELECT COALESCE(MAX(item_no), 0) m FROM order_items WHERE order_id = ?').get(orderId).m) + 1;
  const r = db.prepare(`INSERT INTO order_items (store_id, order_id, item_no, product_type_id, product_type_name, customer_name,
      design_no, description, color, quantity, price, worker_id, due_date, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(req.storeId, orderId, itemNo, type.id, type.name, str(data.customer_name, 200), designNo, str(data.description, 1000),
      str(data.color, 100), Math.max(1, Math.round(num(data.quantity, 1))), num(data.price, 0), workerId, dateOrNull(data.due_date), str(data.notes, 2000));
  const itemId = Number(r.lastInsertRowid);
  createStages(itemId, type.id, workerId);
  log(req, { entity: 'item', entity_id: itemId, order_id: orderId, item_id: itemId, action: 'created', details: `Item #${itemNo} ${type.name} – design ${designNo}` });
  return itemId;
}

function createStages(itemId, typeId, firstWorkerId) {
  const templates = db.prepare('SELECT seq, name FROM stage_templates WHERE product_type_id = ? ORDER BY seq').all(typeId);
  const ins = db.prepare(`INSERT INTO item_stages (item_id, seq, name, status, worker_id, started_at) VALUES (?, ?, ?, ?, ?, ${'?'})`);
  templates.forEach((t, i) => {
    if (i === 0) ins.run(itemId, t.seq, t.name, 'in_progress', firstWorkerId, new Date().toISOString().slice(0, 19).replace('T', ' '));
    else ins.run(itemId, t.seq, t.name, 'pending', null, null);
  });
}

function nextOrderNo(storeId) {
  const store = db.prepare('SELECT order_prefix FROM stores WHERE id = ?').get(storeId);
  const prefix = store.order_prefix || 'ORD';
  const list = db.prepare('SELECT order_no FROM orders WHERE store_id = ? AND order_no LIKE ?').all(storeId, `${prefix}-%`);
  let max = 0;
  list.forEach((o) => { const n = parseInt(o.order_no.slice(prefix.length + 1), 10); if (n > max) max = n; });
  return `${prefix}-${String(max + 1).padStart(4, '0')}`;
}

function touchOrder(orderId) {
  db.prepare(`UPDATE orders SET updated_at = ${nowSql} WHERE id = ?`).run(orderId);
  // the workers on this order get their Google Sheet refreshed
  db.prepare(`UPDATE workers SET sheet_dirty = 1 WHERE id IN (SELECT s.worker_id FROM item_stages s JOIN order_items i ON i.id = s.item_id
    WHERE i.order_id = ? AND s.worker_id IS NOT NULL)`).run(orderId);
}

// ---------- dashboard ----------
app.get('/api/dashboard', (req, res) => {
  const sid = req.storeId;
  const t = today();
  const activeOrders = db.prepare("SELECT COUNT(*) c FROM orders WHERE store_id = ? AND status = 'active'").get(sid).c;
  const items = decorateItems(rows(db.prepare(`${ITEM_SELECT} WHERE i.store_id = ? AND o.status = 'active' AND i.delivered = 0`).all(sid)));
  const inProd = items.filter((i) => i.status === 'in_production');
  const ready = items.filter((i) => i.status === 'ready');
  const overdue = inProd.filter((i) => i.effective_due && i.effective_due < t);
  const weekAhead = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  const dueSoon = inProd.filter((i) => i.effective_due && i.effective_due >= t && i.effective_due <= weekAhead);

  const types = productTypes(sid);
  const pipeline = types.map((ty) => ({
    id: ty.id,
    name: ty.name,
    stages: ty.stages.map((s) => ({ name: s.name, count: inProd.filter((i) => i.product_type_id === ty.id && i.current_stage === s.name).length })),
    ready: ready.filter((i) => i.product_type_id === ty.id).length,
  }));

  const month = t.slice(0, 7);
  const expMonth = db.prepare("SELECT COALESCE(SUM(amount),0) s FROM expenses WHERE store_id = ? AND substr(expense_date,1,7) = ?").get(sid, month).s;
  const expToday = db.prepare('SELECT COALESCE(SUM(amount),0) s FROM expenses WHERE store_id = ? AND expense_date = ?').get(sid, t).s;
  const ordersMonth = db.prepare("SELECT COUNT(*) c FROM orders WHERE store_id = ? AND substr(order_date,1,7) = ? AND status != 'cancelled'").get(sid, month).c;
  const recent = rows(db.prepare('SELECT * FROM activity_log WHERE store_id = ? ORDER BY id DESC LIMIT 15').all(sid));
  const pending = db.prepare(`SELECT COALESCE(SUM(MAX(o.total_amount - COALESCE((SELECT SUM(amount) FROM payments p WHERE p.order_id = o.id), 0), 0)), 0) s
    FROM orders o WHERE o.store_id = ? AND o.status != 'cancelled'`).get(sid).s;
  const receivedMonth = db.prepare("SELECT COALESCE(SUM(amount),0) s FROM payments WHERE store_id = ? AND substr(paid_on,1,7) = ?").get(sid, month).s;
  const slim = (i) => ({ id: i.id, order_id: i.order_id, order_no: i.order_no, customer: i.customer_name || i.order_customer, design_no: i.design_no,
    type: i.product_type_name, stage: i.current_stage, due: i.effective_due, worker: i.current_stage_worker || i.worker_name });
  res.json({
    stats: { active_orders: activeOrders, in_production: inProd.length, ready: ready.length, overdue: overdue.length, orders_month: ordersMonth, expenses_month: expMonth, expenses_today: expToday, pending_payments: pending, received_month: receivedMonth },
    pipeline,
    overdue: overdue.sort((a, b) => a.effective_due.localeCompare(b.effective_due)).slice(0, 20).map(slim),
    due_soon: dueSoon.sort((a, b) => a.effective_due.localeCompare(b.effective_due)).slice(0, 20).map(slim),
    ready: ready.slice(0, 20).map(slim),
    recent,
  });
});

// ---------- orders ----------
app.get('/api/orders', (req, res) => {
  const where = ['o.store_id = ?'];
  const params = [req.storeId];
  const q = str(req.query.q, 100);
  if (q) {
    where.push(`(o.order_no LIKE ? OR o.customer_name LIKE ? OR o.customer_phone LIKE ? OR EXISTS
      (SELECT 1 FROM order_items x WHERE x.order_id = o.id AND (x.design_no LIKE ? OR x.customer_name LIKE ?)))`);
    params.push(...Array(5).fill(`%${q}%`));
  }
  const status = str(req.query.status, 20);
  if (status && status !== 'all') { where.push('o.status = ?'); params.push(status); }
  if (req.query.from) { where.push('o.order_date >= ?'); params.push(dateOrNull(req.query.from)); }
  if (req.query.to) { where.push('o.order_date <= ?'); params.push(dateOrNull(req.query.to)); }
  if (req.query.type_id) { where.push('EXISTS (SELECT 1 FROM order_items x WHERE x.order_id = o.id AND x.product_type_id = ?)'); params.push(idOrNull(req.query.type_id)); }
  if (req.query.worker_id) {
    where.push(`EXISTS (SELECT 1 FROM order_items x LEFT JOIN item_stages s ON s.item_id = x.id
      WHERE x.order_id = o.id AND (x.worker_id = ? OR s.worker_id = ?))`);
    const w = idOrNull(req.query.worker_id); params.push(w, w);
  }
  const list = rows(db.prepare(`SELECT o.*,
      (SELECT COUNT(*) FROM order_items i WHERE i.order_id = o.id) AS item_count,
      (SELECT COUNT(*) FROM order_items i WHERE i.order_id = o.id AND i.delivered = 1) AS delivered_count,
      (SELECT COUNT(*) FROM item_stages s JOIN order_items i ON i.id = s.item_id WHERE i.order_id = o.id) AS stages_total,
      (SELECT COUNT(*) FROM item_stages s JOIN order_items i ON i.id = s.item_id WHERE i.order_id = o.id AND s.status = 'done') AS stages_done,
      (SELECT COALESCE(SUM(amount),0) FROM payments p WHERE p.order_id = o.id) AS paid,
      (SELECT GROUP_CONCAT(DISTINCT i.product_type_name) FROM order_items i WHERE i.order_id = o.id) AS types,
      (SELECT GROUP_CONCAT(i.design_no, ', ') FROM order_items i WHERE i.order_id = o.id) AS designs
    FROM orders o WHERE ${where.join(' AND ')} ORDER BY o.id DESC LIMIT 500`).all(...params));
  list.forEach((o) => { o.balance = o.total_amount - o.paid; });
  res.json(list);
});

function loadOrder(storeId, id) {
  const o = plain(db.prepare(`SELECT o.*, u.full_name AS created_by_name FROM orders o LEFT JOIN users u ON u.id = o.created_by
    WHERE o.id = ? AND o.store_id = ?`).get(id, storeId));
  if (!o) throw new HttpError(404, 'Order not found');
  o.items = decorateItems(rows(db.prepare(`${ITEM_SELECT} WHERE i.order_id = ? ORDER BY i.item_no`).all(id)));
  o.payments = rows(db.prepare('SELECT p.*, u.full_name AS created_by_name FROM payments p LEFT JOIN users u ON u.id = p.created_by WHERE p.order_id = ? ORDER BY p.paid_on, p.id').all(id));
  o.paid = o.payments.reduce((s, p) => s + p.amount, 0);
  o.items_total = o.items.reduce((s, i) => s + i.price * i.quantity, 0);
  o.balance = o.total_amount - o.paid;
  o.activity = rows(db.prepare('SELECT * FROM activity_log WHERE order_id = ? ORDER BY id DESC LIMIT 300').all(id));
  return o;
}

app.get('/api/orders/next-number', (req, res) => res.json({ order_no: nextOrderNo(req.storeId) }));

app.get('/api/orders/:id', (req, res) => res.json(loadOrder(req.storeId, idOrNull(req.params.id))));

app.post('/api/orders', (req, res) => {
  const b = req.body || {};
  const items = Array.isArray(b.items) ? b.items : [];
  if (!items.length) throw bad('Add at least one item (sub-order)');
  const id = tx(() => {
    let orderNo = str(b.order_no, 50) || nextOrderNo(req.storeId);
    if (db.prepare('SELECT 1 FROM orders WHERE store_id = ? AND order_no = ?').get(req.storeId, orderNo)) throw bad(`Order number ${orderNo} already exists`);
    const itemsTotal = items.reduce((s, i) => s + num(i.price, 0) * Math.max(1, Math.round(num(i.quantity, 1))), 0);
    const total = b.total_amount === '' || b.total_amount === undefined || b.total_amount === null ? itemsTotal : num(b.total_amount, 0);
    const r = db.prepare(`INSERT INTO orders (store_id, order_no, customer_name, customer_phone, customer_address, order_date, due_date, total_amount, notes, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(req.storeId, orderNo, reqStr(b.customer_name, 'Customer name'), str(b.customer_phone, 30), str(b.customer_address, 500),
        dateOrNull(b.order_date) || today(), dateOrNull(b.due_date), total, str(b.notes, 2000), req.user.id);
    const orderId = Number(r.lastInsertRowid);
    log(req, { entity: 'order', entity_id: orderId, order_id: orderId, action: 'created', details: `Order ${orderNo} for ${str(b.customer_name)}` });
    items.forEach((it) => insertItem(req, orderId, it));
    const adv = num(b.advance, 0);
    if (adv > 0) {
      db.prepare('INSERT INTO payments (store_id, order_id, amount, paid_on, mode, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(req.storeId, orderId, adv, dateOrNull(b.order_date) || today(), str(b.advance_mode, 30) || 'Cash', 'Advance', req.user.id);
      log(req, { entity: 'payment', order_id: orderId, action: 'payment', details: `Advance ₹${adv} received` });
    }
    return orderId;
  });
  res.status(201).json(loadOrder(req.storeId, id));
});

app.put('/api/orders/:id', (req, res) => {
  const id = idOrNull(req.params.id);
  const o = db.prepare('SELECT * FROM orders WHERE id = ? AND store_id = ?').get(id, req.storeId);
  if (!o) throw new HttpError(404, 'Order not found');
  const b = req.body || {};
  const orderNo = str(b.order_no, 50) || o.order_no;
  if (orderNo !== o.order_no && db.prepare('SELECT 1 FROM orders WHERE store_id = ? AND order_no = ? AND id != ?').get(req.storeId, orderNo, id)) {
    throw bad(`Order number ${orderNo} already exists`);
  }
  const status = b.status ? str(b.status, 20) : o.status;
  if (!['active', 'delivered', 'cancelled'].includes(status)) throw bad('Invalid status');
  db.prepare(`UPDATE orders SET order_no = ?, customer_name = ?, customer_phone = ?, customer_address = ?, order_date = ?, due_date = ?,
      status = ?, total_amount = ?, notes = ?, updated_at = ${nowSql} WHERE id = ?`)
    .run(orderNo, reqStr(b.customer_name ?? o.customer_name, 'Customer name'), str(b.customer_phone ?? o.customer_phone, 30),
      str(b.customer_address ?? o.customer_address, 500), dateOrNull(b.order_date ?? o.order_date) || o.order_date,
      b.due_date === undefined ? o.due_date : dateOrNull(b.due_date), status, num(b.total_amount ?? o.total_amount, 0), str(b.notes ?? o.notes, 2000), id);
  if (status !== o.status) {
    if (status === 'delivered') db.prepare(`UPDATE order_items SET delivered = 1, delivered_at = COALESCE(delivered_at, ${nowSql}) WHERE order_id = ?`).run(id);
    log(req, { entity: 'order', entity_id: id, order_id: id, action: 'status', details: `Order status: ${o.status} → ${status}` });
  } else {
    log(req, { entity: 'order', entity_id: id, order_id: id, action: 'updated', details: 'Order details updated' });
  }
  res.json(loadOrder(req.storeId, id));
});

app.delete('/api/orders/:id', adminOnly, (req, res) => {
  const id = idOrNull(req.params.id);
  const o = db.prepare('SELECT * FROM orders WHERE id = ? AND store_id = ?').get(id, req.storeId);
  if (!o) throw new HttpError(404, 'Order not found');
  tx(() => {
    db.prepare('DELETE FROM orders WHERE id = ?').run(id);
    log(req, { entity: 'order', entity_id: id, action: 'deleted', details: `Order ${o.order_no} (${o.customer_name}) deleted` });
  });
  res.json({ ok: true });
});

// ---------- items ----------
app.post('/api/orders/:id/items', (req, res) => {
  const orderId = idOrNull(req.params.id);
  const o = db.prepare('SELECT id FROM orders WHERE id = ? AND store_id = ?').get(orderId, req.storeId);
  if (!o) throw new HttpError(404, 'Order not found');
  tx(() => { insertItem(req, orderId, req.body || {}); touchOrder(orderId); });
  res.status(201).json(loadOrder(req.storeId, orderId));
});

app.put('/api/items/:id', (req, res) => {
  const it = getItem(req.storeId, idOrNull(req.params.id));
  const b = req.body || {};
  tx(() => {
    let typeId = it.product_type_id;
    let typeName = it.product_type_name;
    const newType = idOrNull(b.product_type_id);
    if (newType && newType !== it.product_type_id) {
      if (it.stages_done > 0) throw bad('Cannot change product type after a stage has been completed');
      const t = db.prepare('SELECT * FROM product_types WHERE id = ? AND store_id = ?').get(newType, req.storeId);
      if (!t) throw bad('Product type not found');
      typeId = t.id; typeName = t.name;
      db.prepare('DELETE FROM item_stages WHERE item_id = ?').run(it.id);
    }
    const workerId = b.worker_id === undefined ? it.worker_id : workerCheck(req.storeId, idOrNull(b.worker_id));
    db.prepare(`UPDATE order_items SET product_type_id = ?, product_type_name = ?, customer_name = ?, design_no = ?, description = ?, color = ?,
        quantity = ?, price = ?, worker_id = ?, due_date = ?, notes = ?, updated_at = ${nowSql} WHERE id = ?`)
      .run(typeId, typeName, str(b.customer_name ?? it.customer_name, 200), reqStr(b.design_no ?? it.design_no, 'Design no', 100),
        str(b.description ?? it.description, 1000), str(b.color ?? it.color, 100), Math.max(1, Math.round(num(b.quantity ?? it.quantity, 1))),
        num(b.price ?? it.price, 0), workerId, b.due_date === undefined ? it.due_date : dateOrNull(b.due_date), str(b.notes ?? it.notes, 2000), it.id);
    if (typeId !== it.product_type_id) createStages(it.id, typeId, workerId);
    const changes = [];
    if (workerId !== it.worker_id) {
      const w = workerId ? db.prepare('SELECT name FROM workers WHERE id = ?').get(workerId).name : 'nobody';
      changes.push(`assigned to ${w}`);
    }
    if (typeId !== it.product_type_id) changes.push(`type changed to ${typeName}`);
    log(req, { entity: 'item', entity_id: it.id, order_id: it.order_id, item_id: it.id, action: 'updated',
      details: `Item #${it.item_no} (design ${it.design_no}) updated${changes.length ? ': ' + changes.join(', ') : ''}` });
    touchOrder(it.order_id);
  });
  res.json(getItem(req.storeId, it.id));
});

app.delete('/api/items/:id', adminOnly, (req, res) => {
  const it = getItem(req.storeId, idOrNull(req.params.id));
  tx(() => {
    db.prepare('DELETE FROM order_items WHERE id = ?').run(it.id);
    log(req, { entity: 'item', entity_id: it.id, order_id: it.order_id, action: 'deleted', details: `Item #${it.item_no} (design ${it.design_no}) deleted` });
    touchOrder(it.order_id);
  });
  res.json({ ok: true });
});

const sqlNow = () => new Date().toISOString().slice(0, 19).replace('T', ' ');

// Mark the current stage done and start the next one.
app.post('/api/items/:id/advance', (req, res) => {
  const it = getItem(req.storeId, idOrNull(req.params.id));
  if (it.delivered) throw bad('Item already delivered');
  const cur = it.stages.find((s) => s.status !== 'done');
  if (!cur) throw bad('All stages are already complete');
  const nextWorker = workerCheck(req.storeId, idOrNull(req.body?.next_worker_id));
  const note = str(req.body?.notes, 1000);
  tx(() => {
    db.prepare(`UPDATE item_stages SET status = 'done', started_at = COALESCE(started_at, ?), completed_at = ?,
        notes = CASE WHEN ? != '' THEN ? ELSE notes END WHERE id = ?`).run(sqlNow(), sqlNow(), note, note, cur.id);
    const next = it.stages.find((s) => s.seq > cur.seq && s.status !== 'done');
    let details = `Design ${it.design_no}: ${cur.name} completed${cur.worker_name ? ` (by ${cur.worker_name})` : ''}`;
    if (next) {
      db.prepare(`UPDATE item_stages SET status = 'in_progress', started_at = COALESCE(started_at, ?), worker_id = COALESCE(?, worker_id) WHERE id = ?`)
        .run(sqlNow(), nextWorker, next.id);
      const wn = nextWorker ? db.prepare('SELECT name FROM workers WHERE id = ?').get(nextWorker).name : next.worker_name;
      details += ` → moved to ${next.name}${wn ? ` (${wn})` : ''}`;
    } else {
      details += ' → all stages done, READY for delivery';
    }
    log(req, { entity: 'stage', entity_id: cur.id, order_id: it.order_id, item_id: it.id, action: 'advanced', details });
    touchOrder(it.order_id);
  });
  res.json(getItem(req.storeId, it.id));
});

// Undo: reopen the last completed stage.
app.post('/api/items/:id/revert', (req, res) => {
  const it = getItem(req.storeId, idOrNull(req.params.id));
  const done = it.stages.filter((s) => s.status === 'done');
  if (!done.length) throw bad('Nothing to undo');
  const last = done[done.length - 1];
  tx(() => {
    it.stages.filter((s) => s.seq > last.seq && s.status === 'in_progress')
      .forEach((s) => db.prepare("UPDATE item_stages SET status = 'pending', started_at = NULL WHERE id = ?").run(s.id));
    db.prepare("UPDATE item_stages SET status = 'in_progress', completed_at = NULL WHERE id = ?").run(last.id);
    db.prepare('UPDATE order_items SET delivered = 0, delivered_at = NULL WHERE id = ?').run(it.id);
    log(req, { entity: 'stage', entity_id: last.id, order_id: it.order_id, item_id: it.id, action: 'reverted', details: `Design ${it.design_no}: moved back to ${last.name}` });
    touchOrder(it.order_id);
  });
  res.json(getItem(req.storeId, it.id));
});

// Edit one stage directly (worker, status, notes, dates).
app.put('/api/stages/:id', (req, res) => {
  const sid = idOrNull(req.params.id);
  const st = db.prepare(`SELECT s.*, i.store_id, i.order_id, i.design_no FROM item_stages s JOIN order_items i ON i.id = s.item_id WHERE s.id = ?`).get(sid);
  if (!st || st.store_id !== req.storeId) throw new HttpError(404, 'Stage not found');
  const b = req.body || {};
  const status = b.status ? str(b.status, 20) : st.status;
  if (!['pending', 'in_progress', 'done'].includes(status)) throw bad('Invalid status');
  const workerId = b.worker_id === undefined ? st.worker_id : workerCheck(req.storeId, idOrNull(b.worker_id));
  let started = st.started_at;
  let completed = st.completed_at;
  if (status === 'pending') { started = null; completed = null; }
  if (status === 'in_progress') { started = started || sqlNow(); completed = null; }
  if (status === 'done') { started = started || sqlNow(); completed = completed || sqlNow(); }
  tx(() => {
    db.prepare('UPDATE item_stages SET status = ?, worker_id = ?, notes = ?, started_at = ?, completed_at = ? WHERE id = ?')
      .run(status, workerId, str(b.notes ?? st.notes, 1000), started, completed, sid);
    const parts = [];
    if (status !== st.status) parts.push(`status ${st.status.replace('_', ' ')} → ${status.replace('_', ' ')}`);
    if (workerId !== st.worker_id) parts.push(`worker → ${workerId ? db.prepare('SELECT name FROM workers WHERE id = ?').get(workerId).name : 'none'}`);
    if (b.notes !== undefined && str(b.notes, 1000) !== st.notes) parts.push('notes updated');
    if (parts.length) {
      log(req, { entity: 'stage', entity_id: sid, order_id: st.order_id, item_id: st.item_id, action: 'stage_updated', details: `Design ${st.design_no} – ${st.name}: ${parts.join(', ')}` });
    }
    touchOrder(st.order_id);
  });
  res.json(getItem(req.storeId, st.item_id));
});

app.post('/api/items/:id/deliver', (req, res) => {
  const it = getItem(req.storeId, idOrNull(req.params.id));
  const delivered = req.body?.delivered !== false;
  tx(() => {
    db.prepare(`UPDATE order_items SET delivered = ?, delivered_at = ? WHERE id = ?`).run(delivered ? 1 : 0, delivered ? sqlNow() : null, it.id);
    log(req, { entity: 'item', entity_id: it.id, order_id: it.order_id, item_id: it.id, action: delivered ? 'delivered' : 'undelivered',
      details: `Design ${it.design_no} ${delivered ? 'delivered to customer' : 'marked not delivered'}` });
    const remaining = db.prepare('SELECT COUNT(*) c FROM order_items WHERE order_id = ? AND delivered = 0').get(it.order_id).c;
    const o = db.prepare('SELECT status FROM orders WHERE id = ?').get(it.order_id);
    if (delivered && remaining === 0 && o.status === 'active') {
      db.prepare("UPDATE orders SET status = 'delivered' WHERE id = ?").run(it.order_id);
      log(req, { entity: 'order', entity_id: it.order_id, order_id: it.order_id, action: 'status', details: 'All items delivered – order marked delivered' });
    }
    if (!delivered && o.status === 'delivered') db.prepare("UPDATE orders SET status = 'active' WHERE id = ?").run(it.order_id);
    touchOrder(it.order_id);
  });
  res.json(getItem(req.storeId, it.id));
});

// ---------- payments ----------
app.post('/api/orders/:id/payments', (req, res) => {
  const orderId = idOrNull(req.params.id);
  const o = db.prepare('SELECT id FROM orders WHERE id = ? AND store_id = ?').get(orderId, req.storeId);
  if (!o) throw new HttpError(404, 'Order not found');
  const amount = num(req.body.amount, 0);
  if (amount <= 0) throw bad('Amount must be more than 0');
  db.prepare('INSERT INTO payments (store_id, order_id, amount, paid_on, mode, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(req.storeId, orderId, amount, dateOrNull(req.body.paid_on) || today(), str(req.body.mode, 30) || 'Cash', str(req.body.note, 300), req.user.id);
  log(req, { entity: 'payment', order_id: orderId, action: 'payment', details: `Payment ₹${amount} received (${str(req.body.mode, 30) || 'Cash'})` });
  touchOrder(orderId);
  res.status(201).json(loadOrder(req.storeId, orderId));
});

app.delete('/api/payments/:id', adminOnly, (req, res) => {
  const p = db.prepare('SELECT * FROM payments WHERE id = ? AND store_id = ?').get(idOrNull(req.params.id), req.storeId);
  if (!p) throw new HttpError(404, 'Payment not found');
  db.prepare('DELETE FROM payments WHERE id = ?').run(p.id);
  log(req, { entity: 'payment', order_id: p.order_id, action: 'payment_deleted', details: `Payment of ₹${p.amount} removed` });
  res.json(loadOrder(req.storeId, p.order_id));
});

// ---------- production board ----------
app.get('/api/board', (req, res) => {
  const where = ["i.store_id = ?", "o.status = 'active'", 'i.delivered = 0'];
  const params = [req.storeId];
  if (req.query.type_id) { where.push('i.product_type_id = ?'); params.push(idOrNull(req.query.type_id)); }
  const items = decorateItems(rows(db.prepare(`${ITEM_SELECT} WHERE ${where.join(' AND ')} ORDER BY COALESCE(i.due_date, o.due_date, '9999'), i.id`).all(...params)));
  res.json(items);
});

// ---------- workers ----------
app.get('/api/workers', (req, res) => {
  const list = rows(db.prepare(`SELECT w.*,
      (SELECT COUNT(*) FROM item_stages s JOIN order_items i ON i.id = s.item_id JOIN orders o ON o.id = i.order_id
        WHERE s.worker_id = w.id AND s.status = 'in_progress' AND i.delivered = 0 AND o.status = 'active') AS active_stages,
      (SELECT COUNT(*) FROM item_stages s WHERE s.worker_id = w.id AND s.status = 'done') AS done_stages,
      (SELECT COUNT(*) FROM order_items i JOIN orders o ON o.id = i.order_id WHERE i.worker_id = w.id AND i.delivered = 0 AND o.status = 'active') AS assigned_items
    FROM workers w WHERE w.store_id = ? ORDER BY w.active DESC, w.name`).all(req.storeId));
  res.json(list);
});

function stockFor(workerId) {
  const entries = rows(db.prepare(`SELECT k.*, u.full_name AS created_by_name FROM worker_stock k LEFT JOIN users u ON u.id = k.created_by
    WHERE k.worker_id = ? ORDER BY k.entry_date DESC, k.id DESC LIMIT 1000`).all(workerId));
  const balance = rows(db.prepare(`SELECT material, unit,
      SUM(CASE WHEN direction = 'given' THEN quantity ELSE 0 END) AS given,
      SUM(CASE WHEN direction = 'returned' THEN quantity ELSE 0 END) AS returned
    FROM worker_stock WHERE worker_id = ? GROUP BY material COLLATE NOCASE, unit ORDER BY material`).all(workerId));
  balance.forEach((b) => { b.balance = Math.round((b.given - b.returned) * 1000) / 1000; });
  return { entries, balance };
}

function workerDetail(storeId, id) {
  const w = plain(db.prepare('SELECT * FROM workers WHERE id = ? AND store_id = ?').get(id, storeId));
  if (!w) throw new HttpError(404, 'Worker not found');
  w.current = rows(db.prepare(`SELECT s.id, s.name AS stage, s.started_at, s.notes, i.id AS item_id, i.design_no, i.product_type_name, i.order_id,
      o.order_no, COALESCE(NULLIF(i.customer_name,''), o.customer_name) AS customer, COALESCE(i.due_date, o.due_date) AS due, i.color, i.quantity, i.notes AS item_notes
    FROM item_stages s JOIN order_items i ON i.id = s.item_id JOIN orders o ON o.id = i.order_id
    WHERE s.worker_id = ? AND s.status = 'in_progress' AND i.delivered = 0 AND o.status = 'active' ORDER BY due`).all(w.id));
  w.assigned = rows(db.prepare(`SELECT i.id AS item_id, i.design_no, i.product_type_name, i.order_id, o.order_no,
      COALESCE(NULLIF(i.customer_name,''), o.customer_name) AS customer, COALESCE(i.due_date, o.due_date) AS due
    FROM order_items i JOIN orders o ON o.id = i.order_id WHERE i.worker_id = ? AND i.delivered = 0 AND o.status = 'active' ORDER BY due`).all(w.id));
  decorateItems(w.assigned.map((a) => { a.id = a.item_id; return a; }));
  w.history = rows(db.prepare(`SELECT s.name AS stage, s.completed_at, i.design_no, i.product_type_name, i.order_id, o.order_no
    FROM item_stages s JOIN order_items i ON i.id = s.item_id JOIN orders o ON o.id = i.order_id
    WHERE s.worker_id = ? AND s.status = 'done' ORDER BY s.completed_at DESC LIMIT 200`).all(w.id));
  w.payments = rows(db.prepare('SELECT * FROM expenses WHERE worker_id = ? ORDER BY expense_date DESC LIMIT 100').all(w.id));
  w.stock = stockFor(w.id);
  w.designs = designList(storeId, { workerId: w.id });
  return w;
}

app.get('/api/workers/:id', (req, res) => res.json(workerDetail(req.storeId, idOrNull(req.params.id))));

// A worker's own page (worker logins).
app.get('/api/my', (req, res) => {
  if (!req.user.worker_id) throw bad('This login is not linked to a worker');
  const w = workerDetail(req.storeId, req.user.worker_id);
  delete w.notes;
  w.stage_flow_hint = 'Ask the shop to update a stage when your work is done.';
  res.json(w);
});

const markSheetDirty = (workerId) => { if (workerId) db.prepare('UPDATE workers SET sheet_dirty = 1 WHERE id = ?').run(workerId); };

// ---------- design catalogue (shop's own design numbers + photo, linked to workers) ----------
const PHOTO_DIR = path.join(DATA_DIR, 'photos');
fs.mkdirSync(PHOTO_DIR, { recursive: true });
const PHOTO_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };

function savePhoto(dataUrl) {
  const m = /^data:(image\/[a-z]+);base64,(.+)$/s.exec(String(dataUrl || ''));
  if (!m || !PHOTO_TYPES[m[1]]) throw bad('Photo must be a JPG, PNG, WEBP or GIF image');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 10 * 1024 * 1024) throw bad('Photo is too large (max 10 MB)');
  const name = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}.${PHOTO_TYPES[m[1]]}`;
  fs.writeFileSync(path.join(PHOTO_DIR, name), buf);
  return name;
}
function removePhoto(name) {
  if (name && /^[\w.-]+$/.test(name)) fs.rm(path.join(PHOTO_DIR, name), { force: true }, () => {});
}

function designList(storeId, { workerId = null, q = '', typeId = null } = {}) {
  const where = ['d.store_id = ?'];
  const params = [storeId];
  if (workerId) { where.push('EXISTS (SELECT 1 FROM design_workers x WHERE x.design_id = d.id AND x.worker_id = ?)'); params.push(workerId); }
  if (q) { where.push('(d.design_no LIKE ? OR d.name LIKE ? OR d.notes LIKE ?)'); params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  if (typeId) { where.push('d.product_type_id = ?'); params.push(typeId); }
  const list = rows(db.prepare(`SELECT d.*, t.name AS product_type_name,
      (SELECT COUNT(*) FROM order_items i WHERE i.store_id = d.store_id AND i.design_no = d.design_no COLLATE NOCASE) AS times_ordered
    FROM designs d LEFT JOIN product_types t ON t.id = d.product_type_id WHERE ${where.join(' AND ')} ORDER BY d.design_no`).all(...params));
  const ws = db.prepare('SELECT w.id, w.name FROM design_workers x JOIN workers w ON w.id = x.worker_id WHERE x.design_id = ? ORDER BY w.name');
  list.forEach((d) => { d.workers = rows(ws.all(d.id)); d.has_photo = !!d.photo; d.photo_url = d.photo ? `/api/designs/${d.id}/photo?v=${encodeURIComponent(d.photo)}` : ''; delete d.photo; });
  return list;
}

function saveDesignWorkers(designId, storeId, workerIds) {
  db.prepare('DELETE FROM design_workers WHERE design_id = ?').run(designId);
  const ins = db.prepare('INSERT OR IGNORE INTO design_workers (design_id, worker_id) VALUES (?, ?)');
  (Array.isArray(workerIds) ? workerIds : []).map(idOrNull).filter(Boolean).forEach((w) => {
    if (!db.prepare('SELECT 1 FROM workers WHERE id = ? AND store_id = ?').get(w, storeId)) throw bad('Worker not found');
    ins.run(designId, w);
  });
}

app.get('/api/designs', (req, res) => {
  res.json(designList(req.storeId, { workerId: idOrNull(req.query.worker_id), q: str(req.query.q, 100), typeId: idOrNull(req.query.type_id) }));
});

app.get('/api/designs/by-no/:no', (req, res) => {
  const d = db.prepare('SELECT id FROM designs WHERE store_id = ? AND design_no = ?').get(req.storeId, str(req.params.no, 100));
  if (!d) throw new HttpError(404, 'Not in catalogue');
  res.json(designList(req.storeId).find((x) => x.id === d.id));
});

app.post('/api/designs', (req, res) => {
  const b = req.body || {};
  const designNo = reqStr(b.design_no, 'Design no', 100);
  if (db.prepare('SELECT 1 FROM designs WHERE store_id = ? AND design_no = ?').get(req.storeId, designNo)) throw bad(`Design no ${designNo} already exists. Each design no must be unique.`);
  const typeId = idOrNull(b.product_type_id);
  if (typeId && !db.prepare('SELECT 1 FROM product_types WHERE id = ? AND store_id = ?').get(typeId, req.storeId)) throw bad('Product type not found');
  const id = tx(() => {
    const photo = b.photo ? savePhoto(b.photo) : '';
    const r = db.prepare('INSERT INTO designs (store_id, design_no, name, product_type_id, notes, photo, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(req.storeId, designNo, str(b.name, 200), typeId, str(b.notes, 1000), photo, req.user.id);
    const did = Number(r.lastInsertRowid);
    saveDesignWorkers(did, req.storeId, b.worker_ids);
    return did;
  });
  (b.worker_ids || []).forEach((w) => markSheetDirty(idOrNull(w)));
  log(req, { entity: 'design', entity_id: id, action: 'created', details: `Design ${designNo} added to catalogue` });
  res.status(201).json(designList(req.storeId).find((x) => x.id === id));
});

app.put('/api/designs/:id', (req, res) => {
  const d = db.prepare('SELECT * FROM designs WHERE id = ? AND store_id = ?').get(idOrNull(req.params.id), req.storeId);
  if (!d) throw new HttpError(404, 'Design not found');
  const b = req.body || {};
  const designNo = reqStr(b.design_no ?? d.design_no, 'Design no', 100);
  if (db.prepare('SELECT 1 FROM designs WHERE store_id = ? AND design_no = ? AND id != ?').get(req.storeId, designNo, d.id)) throw bad(`Design no ${designNo} already exists. Each design no must be unique.`);
  const typeId = b.product_type_id === undefined ? d.product_type_id : idOrNull(b.product_type_id);
  let photo = d.photo;
  tx(() => {
    if (b.photo) photo = savePhoto(b.photo);
    else if (b.remove_photo) photo = '';
    db.prepare('UPDATE designs SET design_no = ?, name = ?, product_type_id = ?, notes = ?, photo = ? WHERE id = ?')
      .run(designNo, str(b.name ?? d.name, 200), typeId, str(b.notes ?? d.notes, 1000), photo, d.id);
    if (b.worker_ids) saveDesignWorkers(d.id, req.storeId, b.worker_ids);
  });
  if (photo !== d.photo) removePhoto(d.photo);
  log(req, { entity: 'design', entity_id: d.id, action: 'updated', details: `Design ${designNo} updated` });
  res.json(designList(req.storeId).find((x) => x.id === d.id));
});

app.delete('/api/designs/:id', adminOnly, (req, res) => {
  const d = db.prepare('SELECT * FROM designs WHERE id = ? AND store_id = ?').get(idOrNull(req.params.id), req.storeId);
  if (!d) throw new HttpError(404, 'Design not found');
  db.prepare('DELETE FROM designs WHERE id = ?').run(d.id);
  removePhoto(d.photo);
  log(req, { entity: 'design', entity_id: d.id, action: 'deleted', details: `Design ${d.design_no} removed from catalogue` });
  res.json({ ok: true });
});

app.get('/api/designs/:id/photo', (req, res) => {
  const d = db.prepare('SELECT id, photo FROM designs WHERE id = ? AND store_id = ?').get(idOrNull(req.params.id), req.storeId);
  if (!d || !d.photo) throw new HttpError(404, 'No photo');
  if (req.user.role === 'worker' && !db.prepare('SELECT 1 FROM design_workers WHERE design_id = ? AND worker_id = ?').get(d.id, req.user.worker_id)) {
    throw new HttpError(403, 'Not your design');
  }
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.sendFile(path.join(PHOTO_DIR, d.photo));
});

// ---------- worker stock (material given to / returned by workers) ----------
function stockFields(req, b) {
  const direction = b.direction === 'returned' ? 'returned' : (b.direction === 'given' ? 'given' : null);
  if (!direction) throw bad('Choose Given or Returned');
  const quantity = num(b.quantity, 0);
  if (quantity <= 0) throw bad('Quantity must be more than 0');
  let itemId = idOrNull(b.item_id);
  let designNo = str(b.design_no, 100);
  if (itemId) {
    const it = db.prepare('SELECT design_no FROM order_items WHERE id = ? AND store_id = ?').get(itemId, req.storeId);
    if (!it) throw bad('Design not found');
    designNo = it.design_no;
  } else if (designNo) {
    const it = db.prepare(`SELECT i.id FROM order_items i JOIN orders o ON o.id = i.order_id WHERE i.store_id = ? AND i.design_no = ?
      ORDER BY (o.status = 'active') DESC, i.id DESC LIMIT 1`).get(req.storeId, designNo);
    itemId = it ? it.id : null;
  }
  return { entry_date: dateOrNull(b.entry_date) || today(), direction, material: reqStr(b.material, 'Material / item', 200), quantity,
    unit: str(b.unit, 20) || 'pcs', item_id: itemId, design_no: designNo, notes: str(b.notes, 500) };
}

app.get('/api/workers/:id/stock', (req, res) => {
  const w = db.prepare('SELECT id FROM workers WHERE id = ? AND store_id = ?').get(idOrNull(req.params.id), req.storeId);
  if (!w) throw new HttpError(404, 'Worker not found');
  res.json(stockFor(w.id));
});

app.post('/api/workers/:id/stock', (req, res) => {
  const w = db.prepare('SELECT id, name FROM workers WHERE id = ? AND store_id = ?').get(idOrNull(req.params.id), req.storeId);
  if (!w) throw new HttpError(404, 'Worker not found');
  const f = stockFields(req, req.body || {});
  const r = db.prepare(`INSERT INTO worker_stock (store_id, worker_id, entry_date, direction, material, quantity, unit, item_id, design_no, notes, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(req.storeId, w.id, f.entry_date, f.direction, f.material, f.quantity, f.unit, f.item_id, f.design_no, f.notes, req.user.id);
  markSheetDirty(w.id);
  log(req, { entity: 'stock', entity_id: Number(r.lastInsertRowid), item_id: f.item_id, action: f.direction,
    details: `Stock ${f.direction === 'given' ? 'given to' : 'returned by'} ${w.name}: ${f.quantity} ${f.unit} ${f.material}${f.design_no ? ` (design ${f.design_no})` : ''}` });
  res.status(201).json(stockFor(w.id));
});

app.put('/api/stock/:id', adminOnly, (req, res) => {
  const e = db.prepare('SELECT * FROM worker_stock WHERE id = ? AND store_id = ?').get(idOrNull(req.params.id), req.storeId);
  if (!e) throw new HttpError(404, 'Entry not found');
  const f = stockFields(req, { ...e, ...req.body });
  db.prepare('UPDATE worker_stock SET entry_date = ?, direction = ?, material = ?, quantity = ?, unit = ?, item_id = ?, design_no = ?, notes = ? WHERE id = ?')
    .run(f.entry_date, f.direction, f.material, f.quantity, f.unit, f.item_id, f.design_no, f.notes, e.id);
  markSheetDirty(e.worker_id);
  log(req, { entity: 'stock', entity_id: e.id, action: 'updated', details: `Stock entry edited: ${f.quantity} ${f.unit} ${f.material}` });
  res.json(stockFor(e.worker_id));
});

app.delete('/api/stock/:id', adminOnly, (req, res) => {
  const e = db.prepare('SELECT * FROM worker_stock WHERE id = ? AND store_id = ?').get(idOrNull(req.params.id), req.storeId);
  if (!e) throw new HttpError(404, 'Entry not found');
  db.prepare('DELETE FROM worker_stock WHERE id = ?').run(e.id);
  markSheetDirty(e.worker_id);
  log(req, { entity: 'stock', entity_id: e.id, action: 'deleted', details: `Stock entry deleted: ${e.quantity} ${e.unit} ${e.material}` });
  res.json(stockFor(e.worker_id));
});

// Stock overview for all workers.
app.get('/api/stock', (req, res) => {
  const where = ['k.store_id = ?'];
  const params = [req.storeId];
  if (req.query.worker_id) { where.push('k.worker_id = ?'); params.push(idOrNull(req.query.worker_id)); }
  if (req.query.from) { where.push('k.entry_date >= ?'); params.push(dateOrNull(req.query.from)); }
  if (req.query.to) { where.push('k.entry_date <= ?'); params.push(dateOrNull(req.query.to)); }
  const q = str(req.query.q, 100);
  if (q) { where.push('(k.material LIKE ? OR k.design_no LIKE ?)'); params.push(`%${q}%`, `%${q}%`); }
  const entries = rows(db.prepare(`SELECT k.*, w.name AS worker_name, u.full_name AS created_by_name FROM worker_stock k
    JOIN workers w ON w.id = k.worker_id LEFT JOIN users u ON u.id = k.created_by
    WHERE ${where.join(' AND ')} ORDER BY k.entry_date DESC, k.id DESC LIMIT 1000`).all(...params));
  const balances = rows(db.prepare(`SELECT w.id AS worker_id, w.name AS worker_name, k.material, k.unit,
      SUM(CASE WHEN k.direction = 'given' THEN k.quantity ELSE -k.quantity END) AS balance
    FROM worker_stock k JOIN workers w ON w.id = k.worker_id WHERE k.store_id = ?
    GROUP BY w.id, k.material COLLATE NOCASE, k.unit HAVING ABS(balance) > 0.0001 ORDER BY w.name, k.material`).all(req.storeId));
  const materials = rows(db.prepare('SELECT DISTINCT material FROM worker_stock WHERE store_id = ? ORDER BY material').all(req.storeId)).map((m) => m.material);
  const designs = rows(db.prepare(`SELECT i.id, i.design_no, o.order_no FROM order_items i JOIN orders o ON o.id = i.order_id
    WHERE i.store_id = ? AND o.status = 'active' AND i.delivered = 0 ORDER BY i.design_no`).all(req.storeId));
  res.json({ entries, balances, materials, designs });
});

function emailOrBlank(v) {
  const e = str(v, 200).toLowerCase();
  if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw bad('Enter a valid email address (their Gmail)');
  return e;
}

app.post('/api/workers', adminOnly, (req, res) => {
  const b = req.body || {};
  const r = db.prepare('INSERT INTO workers (store_id, name, phone, skills, notes, email) VALUES (?, ?, ?, ?, ?, ?)')
    .run(req.storeId, reqStr(b.name, 'Name'), str(b.phone, 30), str(b.skills, 300), str(b.notes, 1000), emailOrBlank(b.email));
  log(req, { entity: 'worker', entity_id: Number(r.lastInsertRowid), action: 'created', details: `Worker ${str(b.name)} added` });
  res.status(201).json({ id: Number(r.lastInsertRowid) });
});

app.put('/api/workers/:id', adminOnly, (req, res) => {
  const w = db.prepare('SELECT * FROM workers WHERE id = ? AND store_id = ?').get(idOrNull(req.params.id), req.storeId);
  if (!w) throw new HttpError(404, 'Worker not found');
  const b = req.body || {};
  db.prepare('UPDATE workers SET name = ?, phone = ?, skills = ?, notes = ?, active = ?, email = ?, sheet_dirty = 1 WHERE id = ?')
    .run(reqStr(b.name ?? w.name, 'Name'), str(b.phone ?? w.phone, 30), str(b.skills ?? w.skills, 300), str(b.notes ?? w.notes, 1000),
      b.active === undefined ? w.active : (b.active ? 1 : 0), b.email === undefined ? w.email : emailOrBlank(b.email), w.id);
  log(req, { entity: 'worker', entity_id: w.id, action: 'updated', details: `Worker ${b.name ?? w.name} updated` });
  res.json({ ok: true });
});

// ---------- expenses ----------
app.get('/api/expenses', (req, res) => {
  const where = ['e.store_id = ?'];
  const params = [req.storeId];
  if (req.query.from) { where.push('e.expense_date >= ?'); params.push(dateOrNull(req.query.from)); }
  if (req.query.to) { where.push('e.expense_date <= ?'); params.push(dateOrNull(req.query.to)); }
  if (req.query.category) { where.push('e.category = ?'); params.push(str(req.query.category, 100)); }
  const q = str(req.query.q, 100);
  if (q) { where.push('(e.description LIKE ? OR e.paid_to LIKE ?)'); params.push(`%${q}%`, `%${q}%`); }
  const w = where.join(' AND ');
  const list = rows(db.prepare(`SELECT e.*, u.full_name AS created_by_name, wk.name AS worker_name FROM expenses e
    LEFT JOIN users u ON u.id = e.created_by LEFT JOIN workers wk ON wk.id = e.worker_id
    WHERE ${w} ORDER BY e.expense_date DESC, e.id DESC LIMIT 2000`).all(...params));
  const byCategory = rows(db.prepare(`SELECT category, SUM(amount) total, COUNT(*) count FROM expenses e WHERE ${w} GROUP BY category ORDER BY total DESC`).all(...params));
  const byMode = rows(db.prepare(`SELECT payment_mode, SUM(amount) total FROM expenses e WHERE ${w} GROUP BY payment_mode ORDER BY total DESC`).all(...params));
  const total = list.reduce((s, e) => s + e.amount, 0);
  res.json({ list, by_category: byCategory, by_mode: byMode, total });
});

function expenseFields(req, b) {
  const amount = num(b.amount, 0);
  if (amount <= 0) throw bad('Amount must be more than 0');
  return [dateOrNull(b.expense_date) || today(), reqStr(b.category, 'Category', 100), str(b.description, 500), amount,
    str(b.payment_mode, 30) || 'Cash', str(b.paid_to, 200), workerCheck(req.storeId, idOrNull(b.worker_id))];
}

app.post('/api/expenses', (req, res) => {
  const f = expenseFields(req, req.body || {});
  const r = db.prepare(`INSERT INTO expenses (store_id, expense_date, category, description, amount, payment_mode, paid_to, worker_id, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(req.storeId, ...f, req.user.id);
  db.prepare('INSERT OR IGNORE INTO expense_categories (store_id, name) VALUES (?, ?)').run(req.storeId, f[1]);
  log(req, { entity: 'expense', entity_id: Number(r.lastInsertRowid), action: 'created', details: `Expense ₹${f[3]} – ${f[1]}${f[2] ? ': ' + f[2] : ''}` });
  res.status(201).json({ id: Number(r.lastInsertRowid) });
});

app.put('/api/expenses/:id', adminOnly, (req, res) => {
  const e = db.prepare('SELECT * FROM expenses WHERE id = ? AND store_id = ?').get(idOrNull(req.params.id), req.storeId);
  if (!e) throw new HttpError(404, 'Expense not found');
  const f = expenseFields(req, { ...e, ...req.body });
  db.prepare(`UPDATE expenses SET expense_date = ?, category = ?, description = ?, amount = ?, payment_mode = ?, paid_to = ?, worker_id = ? WHERE id = ?`)
    .run(...f, e.id);
  log(req, { entity: 'expense', entity_id: e.id, action: 'updated', details: `Expense updated: ₹${f[3]} – ${f[1]}` });
  res.json({ ok: true });
});

app.delete('/api/expenses/:id', adminOnly, (req, res) => {
  const e = db.prepare('SELECT * FROM expenses WHERE id = ? AND store_id = ?').get(idOrNull(req.params.id), req.storeId);
  if (!e) throw new HttpError(404, 'Expense not found');
  db.prepare('DELETE FROM expenses WHERE id = ?').run(e.id);
  log(req, { entity: 'expense', entity_id: e.id, action: 'deleted', details: `Expense deleted: ₹${e.amount} – ${e.category}` });
  res.json({ ok: true });
});

app.post('/api/expense-categories', adminOnly, (req, res) => {
  db.prepare('INSERT OR IGNORE INTO expense_categories (store_id, name) VALUES (?, ?)').run(req.storeId, reqStr(req.body.name, 'Name', 100));
  res.json({ ok: true });
});
app.delete('/api/expense-categories/:name', adminOnly, (req, res) => {
  db.prepare('DELETE FROM expense_categories WHERE store_id = ? AND name = ?').run(req.storeId, str(req.params.name, 100));
  res.json({ ok: true });
});

// ---------- admin: users ----------
app.get('/api/users', adminOnly, (req, res) => {
  const scope = req.user.all_stores ? '' : 'WHERE u.store_id = ?';
  const list = rows(db.prepare(`SELECT u.id, u.username, u.full_name, u.role, u.all_stores, u.active, u.store_id, u.worker_id, u.created_at, s.name AS store_name, w.name AS worker_name
    FROM users u LEFT JOIN stores s ON s.id = u.store_id LEFT JOIN workers w ON w.id = u.worker_id ${scope} ORDER BY u.active DESC, u.full_name`).all(...(scope ? [req.user.store_id] : [])));
  res.json(list);
});

function userStore(req, v) {
  const id = idOrNull(v) || req.storeId;
  if (!req.user.all_stores && id !== req.user.store_id) throw new HttpError(403, 'You can only manage users of your store');
  if (!db.prepare('SELECT 1 FROM stores WHERE id = ?').get(id)) throw bad('Store not found');
  return id;
}

function userWorker(storeId, v) {
  const id = idOrNull(v);
  if (!id) throw bad('Choose which worker this login belongs to');
  if (!db.prepare('SELECT 1 FROM workers WHERE id = ? AND store_id = ?').get(id, storeId)) throw bad('Worker not found in that store');
  return id;
}

app.post('/api/users', adminOnly, (req, res) => {
  const b = req.body || {};
  const username = reqStr(b.username, 'Username', 50).toLowerCase();
  if (!/^[a-z0-9._-]{3,50}$/.test(username)) throw bad('Username: 3+ characters, letters/numbers/._- only');
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) throw bad('Username already taken');
  const pwd = str(b.password, 200);
  if (pwd.length < 6) throw bad('Password must be at least 6 characters');
  const role = ['admin', 'staff', 'worker'].includes(b.role) ? b.role : 'staff';
  const allStores = req.user.all_stores && role === 'admin' && b.all_stores ? 1 : 0;
  const storeId = userStore(req, b.store_id);
  const workerId = role === 'worker' ? userWorker(storeId, b.worker_id) : null;
  const r = db.prepare('INSERT INTO users (store_id, username, full_name, password_hash, role, all_stores, worker_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(storeId, username, reqStr(b.full_name, 'Full name', 100), hashPassword(pwd), role, allStores, workerId);
  log(req, { entity: 'user', entity_id: Number(r.lastInsertRowid), action: 'created', details: `User ${username} (${role}) created` });
  res.status(201).json({ id: Number(r.lastInsertRowid) });
});

app.put('/api/users/:id', adminOnly, (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(idOrNull(req.params.id));
  if (!u || (!req.user.all_stores && u.store_id !== req.user.store_id)) throw new HttpError(404, 'User not found');
  const b = req.body || {};
  const role = b.role ? (['admin', 'staff', 'worker'].includes(b.role) ? b.role : 'staff') : u.role;
  const active = b.active === undefined ? u.active : (b.active ? 1 : 0);
  if (u.id === req.user.id && (role !== 'admin' || !active)) throw bad('You cannot remove your own admin access');
  const allStores = req.user.all_stores ? (role === 'admin' && (b.all_stores ?? u.all_stores) ? 1 : 0) : u.all_stores;
  const storeId = b.store_id ? userStore(req, b.store_id) : u.store_id;
  const workerId = role === 'worker' ? userWorker(storeId, b.worker_id ?? u.worker_id) : null;
  db.prepare('UPDATE users SET full_name = ?, role = ?, active = ?, store_id = ?, all_stores = ?, worker_id = ? WHERE id = ?')
    .run(reqStr(b.full_name ?? u.full_name, 'Full name', 100), role, active, storeId, allStores, workerId, u.id);
  if (role !== u.role) db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(u.id, req.token);
  if (b.password) {
    const pwd = str(b.password, 200);
    if (pwd.length < 6) throw bad('Password must be at least 6 characters');
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(pwd), u.id);
  }
  if (!active || b.password) db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(u.id, req.token);
  log(req, { entity: 'user', entity_id: u.id, action: 'updated', details: `User ${u.username} updated` });
  res.json({ ok: true });
});

// ---------- admin: product types & stage flows ----------
app.get('/api/product-types', adminOnly, (req, res) => res.json(productTypes(req.storeId, true)));

function saveStages(typeId, stages) {
  const names = (Array.isArray(stages) ? stages : []).map((s) => str(typeof s === 'string' ? s : s.name, 100)).filter(Boolean);
  if (!names.length) throw bad('Add at least one stage');
  db.prepare('DELETE FROM stage_templates WHERE product_type_id = ?').run(typeId);
  const ins = db.prepare('INSERT INTO stage_templates (product_type_id, seq, name) VALUES (?, ?, ?)');
  names.forEach((n, i) => ins.run(typeId, i + 1, n));
}

app.post('/api/product-types', adminOnly, (req, res) => {
  const name = reqStr(req.body.name, 'Name', 100);
  if (db.prepare('SELECT 1 FROM product_types WHERE store_id = ? AND name = ?').get(req.storeId, name)) throw bad('That product type already exists');
  const id = tx(() => {
    const r = db.prepare('INSERT INTO product_types (store_id, name) VALUES (?, ?)').run(req.storeId, name);
    saveStages(Number(r.lastInsertRowid), req.body.stages);
    return Number(r.lastInsertRowid);
  });
  log(req, { entity: 'product_type', entity_id: id, action: 'created', details: `Product type ${name} created` });
  res.status(201).json({ id });
});

app.put('/api/product-types/:id', adminOnly, (req, res) => {
  const t = db.prepare('SELECT * FROM product_types WHERE id = ? AND store_id = ?').get(idOrNull(req.params.id), req.storeId);
  if (!t) throw new HttpError(404, 'Product type not found');
  tx(() => {
    db.prepare('UPDATE product_types SET name = ?, active = ? WHERE id = ?')
      .run(reqStr(req.body.name ?? t.name, 'Name', 100), req.body.active === undefined ? t.active : (req.body.active ? 1 : 0), t.id);
    if (req.body.stages) saveStages(t.id, req.body.stages);
  });
  log(req, { entity: 'product_type', entity_id: t.id, action: 'updated', details: `Stage flow for ${req.body.name ?? t.name} updated (applies to new items)` });
  res.json({ ok: true });
});

// ---------- admin: stores ----------
app.get('/api/stores', adminOnly, (req, res) => {
  const list = req.user.all_stores
    ? rows(db.prepare('SELECT * FROM stores ORDER BY id').all())
    : rows(db.prepare('SELECT * FROM stores WHERE id = ?').all(req.user.store_id));
  res.json(list);
});

app.post('/api/stores', adminOnly, (req, res) => {
  if (!req.user.all_stores) throw new HttpError(403, 'Only an all-stores admin can add stores');
  const b = req.body || {};
  const id = tx(() => {
    const r = db.prepare('INSERT INTO stores (name, address, phone, order_prefix) VALUES (?, ?, ?, ?)')
      .run(reqStr(b.name, 'Store name', 100), str(b.address, 300), str(b.phone, 30), (str(b.order_prefix, 10) || 'ORD').toUpperCase());
    const sid = Number(r.lastInsertRowid);
    seedStore(sid);
    return sid;
  });
  log(req, { entity: 'store', entity_id: id, action: 'created', details: `Store ${b.name} created` });
  res.status(201).json({ id });
});

app.put('/api/stores/:id', adminOnly, (req, res) => {
  const id = idOrNull(req.params.id);
  if (!req.user.all_stores && id !== req.user.store_id) throw new HttpError(403, 'Not allowed');
  const s = db.prepare('SELECT * FROM stores WHERE id = ?').get(id);
  if (!s) throw new HttpError(404, 'Store not found');
  const b = req.body || {};
  db.prepare('UPDATE stores SET name = ?, address = ?, phone = ?, order_prefix = ? WHERE id = ?')
    .run(reqStr(b.name ?? s.name, 'Store name', 100), str(b.address ?? s.address, 300), str(b.phone ?? s.phone, 30),
      (str(b.order_prefix ?? s.order_prefix, 10) || 'ORD').toUpperCase(), id);
  log(req, { entity: 'store', entity_id: id, action: 'updated', details: `Store ${b.name ?? s.name} updated` });
  res.json({ ok: true });
});

// ---------- barcode billing ----------
const BillingCalc = require('../public/billing-calc');
const BILLING_DEFAULTS = { bill_prefix: 'INV', gstin: '', gst_mode: 'inclusive', default_rate: '5', slab_on: '1', slab_limit: '2500', slab_high_rate: '18',
  hsn_default: '', state_name: '', invoice_footer: 'Thank you for shopping with us!', label_size: '50x25' };

function billingSettings(storeId) {
  const out = { ...BILLING_DEFAULTS };
  rows(db.prepare("SELECT key, value FROM settings WHERE store_id = ? AND key LIKE 'bill.%'").all(storeId)).forEach((r) => { out[r.key.slice(5)] = r.value; });
  out.slab_on = out.slab_on === '1';
  ['default_rate', 'slab_limit', 'slab_high_rate'].forEach((k) => { out[k] = Number(out[k]) || 0; });
  return out;
}

app.get('/api/billing/settings', (req, res) => {
  const store = plain(db.prepare('SELECT name, address, phone FROM stores WHERE id = ?').get(req.storeId));
  res.json({ ...billingSettings(req.storeId), store });
});

app.put('/api/billing/settings', adminOnly, (req, res) => {
  const b = req.body || {};
  if (b.gst_mode && !['none', 'inclusive', 'exclusive'].includes(b.gst_mode)) throw bad('Invalid GST mode');
  if (b.gstin && !/^[0-9A-Z]{15}$/i.test(str(b.gstin, 20))) throw bad('GSTIN must be 15 characters');
  const set = db.prepare('INSERT INTO settings (store_id, key, value) VALUES (?, ?, ?) ON CONFLICT (store_id, key) DO UPDATE SET value = excluded.value');
  Object.keys(BILLING_DEFAULTS).forEach((k) => {
    if (b[k] === undefined) return;
    let v = k === 'slab_on' ? (b[k] ? '1' : '0') : str(b[k], 300);
    if (k === 'gstin') v = v.toUpperCase();
    set.run(req.storeId, `bill.${k}`, v);
  });
  log(req, { entity: 'settings', action: 'updated', details: 'Billing & GST settings updated' });
  res.json(billingSettings(req.storeId));
});

const itemBarcode = (id) => `IT${String(id).padStart(6, '0')}`;

function orderItemLine(storeId, item, settings) {
  const billed = db.prepare(`SELECT b.bill_no FROM bill_lines l JOIN bills b ON b.id = l.bill_id
    WHERE l.kind = 'order_item' AND l.ref_id = ? AND b.status = 'active' LIMIT 1`).get(item.id);
  return {
    kind: 'order_item', ref_id: item.id, order_id: item.order_id, order_no: item.order_no, barcode: itemBarcode(item.id),
    description: `${item.product_type_name} – Design ${item.design_no}${item.color ? ` (${item.color})` : ''}`,
    customer_name: item.customer_name || item.order_customer, customer_phone: item.customer_phone || '',
    hsn: settings.hsn_default || '', qty: item.quantity, rate: item.price,
    gst_rate: BillingCalc.defaultRate(settings, item.price), status: item.status, already_billed: billed ? billed.bill_no : null,
  };
}

function productLine(p, settings) {
  return { kind: 'product', ref_id: p.id, barcode: p.barcode, description: p.name, hsn: p.hsn || settings.hsn_default || '', qty: 1, rate: p.price,
    gst_rate: p.gst_rate == null ? BillingCalc.defaultRate(settings, p.price) : p.gst_rate, stock_qty: p.stock_qty };
}

function orderLines(storeId, orderId, settings) {
  const o = db.prepare('SELECT * FROM orders WHERE id = ? AND store_id = ?').get(orderId, storeId);
  if (!o) throw new HttpError(404, 'Order not found');
  const items = decorateItems(rows(db.prepare(`${ITEM_SELECT} WHERE i.order_id = ? AND i.delivered = 0 ORDER BY i.item_no`).all(orderId)));
  const paid = db.prepare('SELECT COALESCE(SUM(amount),0) s FROM payments WHERE order_id = ?').get(orderId).s;
  return { kind: 'order', order: { id: o.id, order_no: o.order_no, customer_name: o.customer_name, customer_phone: o.customer_phone, total_amount: o.total_amount, paid },
    lines: items.map((it) => orderItemLine(storeId, it, settings)) };
}

// Scan / type a code: product barcode, order item barcode (IT000123) or order number.
app.get('/api/billing/lookup', (req, res) => {
  const code = str(req.query.code, 100);
  if (!code) throw bad('Scan or type a barcode');
  const settings = billingSettings(req.storeId);
  const p = db.prepare('SELECT * FROM products WHERE store_id = ? AND barcode = ? AND active = 1').get(req.storeId, code);
  if (p) return res.json({ kind: 'line', line: productLine(p, settings) });
  const m = /^IT0*(\d+)$/i.exec(code);
  if (m) {
    const it = db.prepare(`${ITEM_SELECT} WHERE i.id = ? AND i.store_id = ?`).get(Number(m[1]), req.storeId);
    if (it) return res.json({ kind: 'line', line: orderItemLine(req.storeId, decorateItems([{ ...it }])[0], settings) });
  }
  const o = db.prepare('SELECT id FROM orders WHERE store_id = ? AND order_no = ?').get(req.storeId, code);
  if (o) return res.json(orderLines(req.storeId, o.id, settings));
  throw new HttpError(404, `No product, order item or order found for "${code}"`);
});

app.get('/api/billing/order/:id', (req, res) => res.json(orderLines(req.storeId, idOrNull(req.params.id), billingSettings(req.storeId))));

function financialYear(dateStr) {
  const [y, mo] = dateStr.split('-').map(Number);
  const start = mo >= 4 ? y : y - 1;
  return `${String(start).slice(2)}-${String(start + 1).slice(2)}`;
}
function nextBillNo(storeId, dateStr) {
  const prefix = `${billingSettings(storeId).bill_prefix || 'INV'}/${financialYear(dateStr)}/`;
  const list = db.prepare('SELECT bill_no FROM bills WHERE store_id = ? AND bill_no LIKE ?').all(storeId, `${prefix}%`);
  let max = 0;
  list.forEach((b) => { const n = parseInt(b.bill_no.slice(prefix.length), 10); if (n > max) max = n; });
  return `${prefix}${String(max + 1).padStart(4, '0')}`;
}

app.post('/api/bills', (req, res) => {
  const b = req.body || {};
  const settings = billingSettings(req.storeId);
  const inLines = Array.isArray(b.lines) ? b.lines : [];
  if (!inLines.length) throw bad('Add at least one item to the bill');
  const lines = inLines.map((l) => {
    const kind = ['order_item', 'product', 'custom'].includes(l.kind) ? l.kind : 'custom';
    const qty = num(l.qty, 1);
    if (qty <= 0) throw bad('Quantity must be more than 0');
    const rate = num(l.rate, 0);
    if (rate < 0) throw bad('Rate cannot be negative');
    const gst = num(l.gst_rate, 0);
    if (gst < 0 || gst > 28) throw bad('GST rate must be between 0 and 28');
    const line = { kind, ref_id: null, order_id: null, barcode: str(l.barcode, 50), description: str(l.description, 300), hsn: str(l.hsn, 20), qty, rate, gst_rate: gst };
    if (kind === 'order_item') {
      const it = db.prepare('SELECT i.*, o.order_no FROM order_items i JOIN orders o ON o.id = i.order_id WHERE i.id = ? AND i.store_id = ?').get(idOrNull(l.ref_id), req.storeId);
      if (!it) throw bad('Order item not found');
      const billed = db.prepare(`SELECT b.bill_no FROM bill_lines x JOIN bills b ON b.id = x.bill_id WHERE x.kind = 'order_item' AND x.ref_id = ? AND b.status = 'active'`).get(it.id);
      if (billed) throw bad(`Design ${it.design_no} (${it.order_no}) is already billed in ${billed.bill_no}`);
      Object.assign(line, { ref_id: it.id, order_id: it.order_id, barcode: itemBarcode(it.id), description: line.description || `${it.product_type_name} – Design ${it.design_no}` });
    } else if (kind === 'product') {
      const p = db.prepare('SELECT * FROM products WHERE id = ? AND store_id = ?').get(idOrNull(l.ref_id), req.storeId);
      if (!p) throw bad('Product not found');
      Object.assign(line, { ref_id: p.id, barcode: p.barcode, description: line.description || p.name });
    }
    if (!line.description) throw bad('Every line needs a description');
    return line;
  });
  const gstMode = settings.gst_mode;
  const interstate = !!b.interstate;
  const calc = BillingCalc.compute(lines, { gst_mode: gstMode, discount: num(b.discount, 0), interstate });
  const billDate = dateOrNull(b.bill_date) || today();
  const received = Math.max(0, num(b.received, 0));

  const id = tx(() => {
    // advance already paid on the orders in this bill is adjusted against it
    const byOrder = {};
    calc.lines.forEach((l) => { if (l.order_id) byOrder[l.order_id] = (byOrder[l.order_id] || 0) + l.taxable + l.tax; });
    let advance = 0;
    const orderDue = {};
    for (const [oid, linesTotal] of Object.entries(byOrder)) {
      const paid = db.prepare('SELECT COALESCE(SUM(amount),0) s FROM payments WHERE order_id = ?').get(oid).s;
      const usedElsewhere = db.prepare(`SELECT COALESCE(SUM(l.taxable + l.tax),0) s FROM bill_lines l JOIN bills b ON b.id = l.bill_id
        WHERE l.order_id = ? AND b.status = 'active'`).get(oid).s;
      const adj = Math.max(0, Math.min(paid - usedElsewhere, linesTotal));
      advance += adj;
      orderDue[oid] = linesTotal - adj;
    }
    advance = BillingCalc.r2(advance);
    const billNo = str(b.bill_no, 50) || nextBillNo(req.storeId, billDate);
    if (db.prepare('SELECT 1 FROM bills WHERE store_id = ? AND bill_no = ?').get(req.storeId, billNo)) throw bad(`Bill number ${billNo} already exists`);
    const r = db.prepare(`INSERT INTO bills (store_id, bill_no, bill_date, customer_name, customer_phone, customer_gstin, gst_mode, interstate, gross, discount, taxable,
        cgst, sgst, igst, round_off, total, advance_adjusted, received, payment_mode, notes, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(req.storeId, billNo, billDate, str(b.customer_name, 200), str(b.customer_phone, 30), str(b.customer_gstin, 20).toUpperCase(), gstMode, interstate ? 1 : 0,
        calc.gross, calc.discount, calc.taxable, calc.cgst, calc.sgst, calc.igst, calc.round_off, calc.total, advance, received, str(b.payment_mode, 30) || 'Cash', str(b.notes, 500), req.user.id);
    const billId = Number(r.lastInsertRowid);
    const ins = db.prepare(`INSERT INTO bill_lines (bill_id, kind, ref_id, order_id, barcode, description, hsn, qty, rate, gst_rate, amount, taxable, tax)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    calc.lines.forEach((l) => ins.run(billId, l.kind, l.ref_id, l.order_id, l.barcode, l.description, l.hsn, l.qty, l.rate, l.gst_rate, l.amount, l.taxable, l.tax));

    // money received goes to the orders first (by what is still due on each), the rest is a counter sale
    let left = received;
    const totalDue = Object.values(orderDue).reduce((s, v) => s + v, 0);
    const oids = Object.keys(orderDue);
    oids.forEach((oid, i) => {
      if (left <= 0 || totalDue <= 0) return;
      let part = i === oids.length - 1 ? Math.min(left, orderDue[oid]) : Math.min(left, BillingCalc.r2((received * orderDue[oid]) / Math.max(totalDue, received)));
      part = Math.min(part, orderDue[oid]);
      if (part <= 0) return;
      left -= part;
      db.prepare('INSERT INTO payments (store_id, order_id, amount, paid_on, mode, note, created_by, bill_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(req.storeId, oid, BillingCalc.r2(part), billDate, str(b.payment_mode, 30) || 'Cash', `Bill ${billNo}`, req.user.id, billId);
      log(req, { entity: 'payment', order_id: Number(oid), action: 'payment', details: `Payment ₹${BillingCalc.r2(part)} received with bill ${billNo}` });
    });
    // stock & delivery
    calc.lines.forEach((l) => {
      if (l.kind === 'product') db.prepare('UPDATE products SET stock_qty = stock_qty - ? WHERE id = ?').run(l.qty, l.ref_id);
      if (l.kind === 'order_item' && b.deliver_items !== false) {
        db.prepare(`UPDATE order_items SET delivered = 1, delivered_at = COALESCE(delivered_at, ?) WHERE id = ?`).run(sqlNow(), l.ref_id);
      }
    });
    oids.forEach((oid) => {
      if (b.deliver_items !== false) {
        const remaining = db.prepare('SELECT COUNT(*) c FROM order_items WHERE order_id = ? AND delivered = 0').get(oid).c;
        if (remaining === 0) db.prepare("UPDATE orders SET status = 'delivered' WHERE id = ? AND status = 'active'").run(oid);
      }
      log(req, { entity: 'bill', entity_id: billId, order_id: Number(oid), action: 'billed', details: `Bill ${billNo} made${b.deliver_items !== false ? ' and items delivered' : ''}` });
      touchOrder(Number(oid));
    });
    log(req, { entity: 'bill', entity_id: billId, action: 'created', details: `Bill ${billNo}: ₹${calc.total} (${lines.length} item${lines.length > 1 ? 's' : ''})` });
    return billId;
  });
  res.status(201).json(loadBill(req.storeId, id));
});

function loadBill(storeId, id) {
  const bill = plain(db.prepare('SELECT b.*, u.full_name AS created_by_name FROM bills b LEFT JOIN users u ON u.id = b.created_by WHERE b.id = ? AND b.store_id = ?').get(id, storeId));
  if (!bill) throw new HttpError(404, 'Bill not found');
  bill.lines = rows(db.prepare(`SELECT l.*, o.order_no FROM bill_lines l LEFT JOIN orders o ON o.id = l.order_id WHERE l.bill_id = ? ORDER BY l.id`).all(id));
  bill.payable_now = BillingCalc.r2(bill.total - bill.advance_adjusted);
  bill.balance = BillingCalc.r2(bill.payable_now - bill.received);
  bill.store = plain(db.prepare('SELECT name, address, phone FROM stores WHERE id = ?').get(storeId));
  bill.settings = billingSettings(storeId);
  return bill;
}

app.get('/api/bills', (req, res) => {
  const where = ['b.store_id = ?'];
  const params = [req.storeId];
  if (req.query.from) { where.push('b.bill_date >= ?'); params.push(dateOrNull(req.query.from)); }
  if (req.query.to) { where.push('b.bill_date <= ?'); params.push(dateOrNull(req.query.to)); }
  const q = str(req.query.q, 100);
  if (q) { where.push('(b.bill_no LIKE ? OR b.customer_name LIKE ? OR b.customer_phone LIKE ? OR EXISTS (SELECT 1 FROM bill_lines l LEFT JOIN orders o ON o.id = l.order_id WHERE l.bill_id = b.id AND (l.barcode LIKE ? OR o.order_no LIKE ?)))'); params.push(...Array(5).fill(`%${q}%`)); }
  const w = where.join(' AND ');
  const list = rows(db.prepare(`SELECT b.*, (SELECT COUNT(*) FROM bill_lines l WHERE l.bill_id = b.id) AS line_count FROM bills b WHERE ${w} ORDER BY b.id DESC LIMIT 1000`).all(...params));
  const summary = plain(db.prepare(`SELECT COUNT(*) bills, COALESCE(SUM(total),0) total, COALESCE(SUM(taxable),0) taxable, COALESCE(SUM(cgst),0) cgst,
      COALESCE(SUM(sgst),0) sgst, COALESCE(SUM(igst),0) igst, COALESCE(SUM(received),0) received FROM bills b WHERE ${w} AND b.status = 'active'`).get(...params));
  res.json({ list, summary });
});

app.get('/api/bills/:id', (req, res) => res.json(loadBill(req.storeId, idOrNull(req.params.id))));

app.post('/api/bills/:id/cancel', adminOnly, (req, res) => {
  const bill = loadBill(req.storeId, idOrNull(req.params.id));
  if (bill.status === 'cancelled') throw bad('Bill is already cancelled');
  tx(() => {
    db.prepare("UPDATE bills SET status = 'cancelled' WHERE id = ?").run(bill.id);
    const pays = db.prepare('SELECT * FROM payments WHERE bill_id = ?').all(bill.id);
    db.prepare('DELETE FROM payments WHERE bill_id = ?').run(bill.id);
    pays.forEach((p) => log(req, { entity: 'payment', order_id: p.order_id, action: 'payment_deleted', details: `Payment ₹${p.amount} removed (bill ${bill.bill_no} cancelled)` }));
    bill.lines.filter((l) => l.kind === 'product').forEach((l) => db.prepare('UPDATE products SET stock_qty = stock_qty + ? WHERE id = ?').run(l.qty, l.ref_id));
    log(req, { entity: 'bill', entity_id: bill.id, action: 'cancelled', details: `Bill ${bill.bill_no} cancelled` });
  });
  res.json(loadBill(req.storeId, bill.id));
});

// ---------- products (ready stock sold over the counter) ----------
app.get('/api/products', (req, res) => {
  const q = str(req.query.q, 100);
  const all = req.query.all === '1';
  const list = rows(db.prepare(`SELECT * FROM products WHERE store_id = ? ${all ? '' : 'AND active = 1'} ${q ? 'AND (name LIKE ? OR barcode LIKE ? OR category LIKE ?)' : ''}
    ORDER BY active DESC, name`).all(req.storeId, ...(q ? [`%${q}%`, `%${q}%`, `%${q}%`] : [])));
  res.json(list);
});

function productFields(req, b, existing = {}) {
  const gst = b.gst_rate === '' || b.gst_rate == null ? null : num(b.gst_rate, 0);
  if (gst != null && (gst < 0 || gst > 28)) throw bad('GST rate must be between 0 and 28');
  return { name: reqStr(b.name ?? existing.name, 'Product name', 200), category: str(b.category ?? existing.category, 100), hsn: str(b.hsn ?? existing.hsn, 20),
    price: num(b.price ?? existing.price, 0), gst_rate: b.gst_rate === undefined ? existing.gst_rate ?? null : gst, stock_qty: num(b.stock_qty ?? existing.stock_qty, 0) };
}

app.post('/api/products', (req, res) => {
  const b = req.body || {};
  const f = productFields(req, b);
  const id = tx(() => {
    let barcode = str(b.barcode, 50);
    if (barcode && db.prepare('SELECT 1 FROM products WHERE store_id = ? AND barcode = ?').get(req.storeId, barcode)) throw bad(`Barcode ${barcode} is already used`);
    if (/^IT\d+$/i.test(barcode)) throw bad('Barcodes starting with IT are reserved for order items');
    const r = db.prepare('INSERT INTO products (store_id, barcode, name, category, hsn, price, gst_rate, stock_qty) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(req.storeId, barcode || `TMP${Date.now()}`, f.name, f.category, f.hsn, f.price, f.gst_rate, f.stock_qty);
    const pid = Number(r.lastInsertRowid);
    if (!barcode) db.prepare('UPDATE products SET barcode = ? WHERE id = ?').run(`PR${String(pid).padStart(6, '0')}`, pid);
    return pid;
  });
  log(req, { entity: 'product', entity_id: id, action: 'created', details: `Product ${f.name} added` });
  res.status(201).json(plain(db.prepare('SELECT * FROM products WHERE id = ?').get(id)));
});

app.put('/api/products/:id', (req, res) => {
  const p = db.prepare('SELECT * FROM products WHERE id = ? AND store_id = ?').get(idOrNull(req.params.id), req.storeId);
  if (!p) throw new HttpError(404, 'Product not found');
  const b = req.body || {};
  const f = productFields(req, b, p);
  const barcode = str(b.barcode ?? p.barcode, 50) || p.barcode;
  if (barcode !== p.barcode && db.prepare('SELECT 1 FROM products WHERE store_id = ? AND barcode = ? AND id != ?').get(req.storeId, barcode, p.id)) throw bad(`Barcode ${barcode} is already used`);
  const active = b.active === undefined ? p.active : (b.active ? 1 : 0);
  if (!active && req.user.role !== 'admin') throw new HttpError(403, 'Only an admin can remove products');
  db.prepare('UPDATE products SET barcode = ?, name = ?, category = ?, hsn = ?, price = ?, gst_rate = ?, stock_qty = ?, active = ? WHERE id = ?')
    .run(barcode, f.name, f.category, f.hsn, f.price, f.gst_rate, f.stock_qty, active, p.id);
  log(req, { entity: 'product', entity_id: p.id, action: 'updated', details: `Product ${f.name} updated` });
  res.json(plain(db.prepare('SELECT * FROM products WHERE id = ?').get(p.id)));
});

// ---------- admin: Google Sheets sync ----------
app.get('/api/settings/gsheets', adminOnly, (req, res) => {
  const c = gsheets.config(req.storeId);
  const workers = rows(db.prepare(`SELECT id, name, email, sheet_url, sheet_dirty, sheet_synced_at, sheet_error FROM workers
    WHERE store_id = ? AND active = 1 ORDER BY name`).all(req.storeId));
  res.json({ url: c.url, has_secret: !!c.secret, enabled: c.enabled, last_sync: gsheets.getSetting(req.storeId, 'gsheet_last_sync'),
    last_error: gsheets.getSetting(req.storeId, 'gsheet_last_error'), workers });
});

app.put('/api/settings/gsheets', adminOnly, async (req, res, next) => {
  try {
    const b = req.body || {};
    const url = str(b.url, 500);
    if (url && !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url)) throw bad('The Web app URL should look like https://script.google.com/macros/s/…/exec');
    gsheets.setSetting(req.storeId, 'gsheet_url', url);
    if (b.secret) gsheets.setSetting(req.storeId, 'gsheet_secret', str(b.secret, 200));
    gsheets.setSetting(req.storeId, 'gsheet_enabled', b.enabled ? '1' : '0');
    log(req, { entity: 'settings', action: 'updated', details: 'Google Sheets settings updated' });
    let test = null;
    if (url && gsheets.config(req.storeId).secret) {
      try { test = await gsheets.callScript(gsheets.config(req.storeId), { action: 'ping' }, 30000); } catch (e) { test = { ok: false, error: e.message }; }
    }
    res.json({ ok: true, test });
  } catch (e) { next(e); }
});

app.post('/api/settings/gsheets/sync', adminOnly, async (req, res, next) => {
  try {
    const r = await gsheets.syncStore(req.storeId, { force: true });
    log(req, { entity: 'settings', action: 'sync', details: `Google Sheets synced: ${r.synced} worker(s)${r.failed ? `, ${r.failed} failed` : ''}` });
    res.json(r);
  } catch (e) { next(bad(e.message)); }
});

// ---------- admin: activity & backup ----------
app.get('/api/activity', adminOnly, (req, res) => {
  const limit = Math.min(1000, Math.max(1, Math.round(num(req.query.limit, 300))));
  res.json(rows(db.prepare('SELECT * FROM activity_log WHERE store_id = ? ORDER BY id DESC LIMIT ?').all(req.storeId, limit)));
});

app.get('/api/admin/backup', adminOnly, (req, res) => {
  const dir = path.join(DATA_DIR, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `orders-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  log(req, { entity: 'backup', action: 'created', details: 'Database backup downloaded' });
  res.download(file, path.basename(file));
});

// ---------- static frontend ----------
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
app.use(express.static(path.join(__dirname, '..', 'public'), { index: 'index.html', maxAge: 0 }));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  const status = err.status || (err.type === 'entity.parse.failed' ? 400 : 500);
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? 'Something went wrong on the server' : err.message });
});

// ---------- automatic daily backup ----------
function autoBackup() {
  try {
    const dir = path.join(DATA_DIR, 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `auto-${today()}.db`);
    if (!fs.existsSync(file)) db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
    const autos = fs.readdirSync(dir).filter((f) => f.startsWith('auto-')).sort();
    autos.slice(0, Math.max(0, autos.length - 30)).forEach((f) => fs.unlinkSync(path.join(dir, f)));
  } catch (e) { console.error('Auto backup failed:', e.message); }
}

function lanAddresses() {
  return Object.values(os.networkInterfaces()).flat().filter((a) => a && a.family === 'IPv4' && !a.internal).map((a) => a.address);
}

// Start the HTTP server. Used by `npm start` and by the desktop app.
function start({ port = Number(process.env.PORT) || 3000, host = process.env.HOST || '0.0.0.0', quiet = false } = {}) {
  return new Promise((resolve, reject) => {
    const server = app.listen(port, host, () => {
      if (!quiet) {
        console.log('Order tracker running.');
        console.log(`  On this PC:        http://localhost:${port}`);
        lanAddresses().forEach((a) => console.log(`  Other store PCs:   http://${a}:${port}`));
      }
      autoBackup();
      setInterval(autoBackup, 6 * 3600 * 1000).unref();
      gsheets.startBackgroundSync();
      resolve(server);
    });
    server.once('error', reject);
  });
}

if (require.main === module) start();

module.exports = app;
module.exports.start = start;
module.exports.lanAddresses = lanAddresses;
module.exports.DATA_DIR = DATA_DIR;
