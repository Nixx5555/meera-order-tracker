// Database layer: SQLite via Node's built-in node:sqlite (no native build step needed on store PCs).
const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const { hashPassword } = require('./auth-utils');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_FILE = process.env.DB_FILE || path.join(DATA_DIR, 'orders.db');

const db = new DatabaseSync(DB_FILE);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

// Every business table carries store_id so the app can run several stores from one server.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS stores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  address TEXT DEFAULT '',
  phone TEXT DEFAULT '',
  order_prefix TEXT DEFAULT 'ORD',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER REFERENCES stores(id),
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  full_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','staff','worker')),
  worker_id INTEGER REFERENCES workers(id),
  all_stores INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  current_store_id INTEGER REFERENCES stores(id),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS workers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  name TEXT NOT NULL,
  phone TEXT DEFAULT '',
  skills TEXT DEFAULT '',
  notes TEXT DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS product_types (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  name TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  UNIQUE (store_id, name)
);
CREATE TABLE IF NOT EXISTS stage_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_type_id INTEGER NOT NULL REFERENCES product_types(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  name TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  order_no TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_phone TEXT DEFAULT '',
  customer_address TEXT DEFAULT '',
  order_date TEXT NOT NULL,
  due_date TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','delivered','cancelled')),
  total_amount REAL NOT NULL DEFAULT 0,
  notes TEXT DEFAULT '',
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (store_id, order_no)
);
CREATE TABLE IF NOT EXISTS order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  item_no INTEGER NOT NULL,
  product_type_id INTEGER NOT NULL REFERENCES product_types(id),
  product_type_name TEXT NOT NULL,
  customer_name TEXT DEFAULT '',
  design_no TEXT NOT NULL,
  description TEXT DEFAULT '',
  color TEXT DEFAULT '',
  quantity INTEGER NOT NULL DEFAULT 1,
  price REAL NOT NULL DEFAULT 0,
  worker_id INTEGER REFERENCES workers(id),
  due_date TEXT,
  delivered INTEGER NOT NULL DEFAULT 0,
  delivered_at TEXT,
  notes TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS item_stages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','in_progress','done')),
  worker_id INTEGER REFERENCES workers(id),
  started_at TEXT,
  completed_at TEXT,
  notes TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  amount REAL NOT NULL,
  paid_on TEXT NOT NULL,
  mode TEXT DEFAULT 'Cash',
  note TEXT DEFAULT '',
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS expense_categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  name TEXT NOT NULL,
  UNIQUE (store_id, name)
);
CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  expense_date TEXT NOT NULL,
  category TEXT NOT NULL,
  description TEXT DEFAULT '',
  amount REAL NOT NULL,
  payment_mode TEXT DEFAULT 'Cash',
  paid_to TEXT DEFAULT '',
  worker_id INTEGER REFERENCES workers(id),
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS activity_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER,
  user_id INTEGER REFERENCES users(id),
  user_name TEXT,
  entity TEXT NOT NULL,
  entity_id INTEGER,
  order_id INTEGER,
  item_id INTEGER,
  action TEXT NOT NULL,
  details TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_orders_store ON orders(store_id, status);
CREATE INDEX IF NOT EXISTS idx_items_order ON order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_items_store ON order_items(store_id);
CREATE INDEX IF NOT EXISTS idx_stages_item ON item_stages(item_id, seq);
CREATE INDEX IF NOT EXISTS idx_expenses_store ON expenses(store_id, expense_date);
CREATE INDEX IF NOT EXISTS idx_activity_order ON activity_log(order_id);
CREATE INDEX IF NOT EXISTS idx_activity_store ON activity_log(store_id, created_at);
CREATE TABLE IF NOT EXISTS worker_stock (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  worker_id INTEGER NOT NULL REFERENCES workers(id),
  entry_date TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('given','returned')),
  material TEXT NOT NULL,
  quantity REAL NOT NULL,
  unit TEXT DEFAULT 'pcs',
  item_id INTEGER REFERENCES order_items(id) ON DELETE SET NULL,
  design_no TEXT DEFAULT '',
  notes TEXT DEFAULT '',
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_stock_worker ON worker_stock(worker_id, entry_date);
CREATE TABLE IF NOT EXISTS designs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  design_no TEXT NOT NULL COLLATE NOCASE,
  name TEXT DEFAULT '',
  product_type_id INTEGER REFERENCES product_types(id),
  notes TEXT DEFAULT '',
  photo TEXT DEFAULT '',
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (store_id, design_no)
);
CREATE TABLE IF NOT EXISTS design_workers (
  design_id INTEGER NOT NULL REFERENCES designs(id) ON DELETE CASCADE,
  worker_id INTEGER NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
  PRIMARY KEY (design_id, worker_id)
);
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  barcode TEXT NOT NULL COLLATE NOCASE,
  name TEXT NOT NULL,
  category TEXT DEFAULT '',
  hsn TEXT DEFAULT '',
  price REAL NOT NULL DEFAULT 0,
  gst_rate REAL,
  stock_qty REAL NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (store_id, barcode)
);
CREATE TABLE IF NOT EXISTS bills (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  bill_no TEXT NOT NULL,
  bill_date TEXT NOT NULL,
  customer_name TEXT DEFAULT '',
  customer_phone TEXT DEFAULT '',
  customer_gstin TEXT DEFAULT '',
  gst_mode TEXT NOT NULL DEFAULT 'inclusive',
  interstate INTEGER NOT NULL DEFAULT 0,
  gross REAL NOT NULL DEFAULT 0,
  discount REAL NOT NULL DEFAULT 0,
  taxable REAL NOT NULL DEFAULT 0,
  cgst REAL NOT NULL DEFAULT 0,
  sgst REAL NOT NULL DEFAULT 0,
  igst REAL NOT NULL DEFAULT 0,
  round_off REAL NOT NULL DEFAULT 0,
  total REAL NOT NULL DEFAULT 0,
  advance_adjusted REAL NOT NULL DEFAULT 0,
  received REAL NOT NULL DEFAULT 0,
  payment_mode TEXT DEFAULT 'Cash',
  notes TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled')),
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (store_id, bill_no)
);
CREATE TABLE IF NOT EXISTS bill_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bill_id INTEGER NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('order_item','product','custom')),
  ref_id INTEGER,
  order_id INTEGER,
  barcode TEXT DEFAULT '',
  description TEXT NOT NULL,
  hsn TEXT DEFAULT '',
  qty REAL NOT NULL,
  rate REAL NOT NULL,
  gst_rate REAL NOT NULL DEFAULT 0,
  amount REAL NOT NULL,
  taxable REAL NOT NULL DEFAULT 0,
  tax REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_bills_store ON bills(store_id, bill_date);
CREATE INDEX IF NOT EXISTS idx_bill_lines_bill ON bill_lines(bill_id);
CREATE TABLE IF NOT EXISTS settings (
  store_id INTEGER NOT NULL REFERENCES stores(id),
  key TEXT NOT NULL,
  value TEXT,
  PRIMARY KEY (store_id, key)
);
`;
db.exec(SCHEMA);

// ---------- migrations for databases created by older versions ----------
function hasColumn(table, col) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
}
function addColumn(table, col, def) {
  if (!hasColumn(table, col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
}
(function migrate() {
  const usersSql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'").get().sql;
  if (!usersSql.includes("'worker'")) {
    db.exec('PRAGMA foreign_keys = OFF; BEGIN;');
    db.exec(`CREATE TABLE users_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT, store_id INTEGER REFERENCES stores(id),
      username TEXT NOT NULL UNIQUE COLLATE NOCASE, full_name TEXT NOT NULL, password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin','staff','worker')), worker_id INTEGER REFERENCES workers(id),
      all_stores INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')));
      INSERT INTO users_new (id, store_id, username, full_name, password_hash, role, all_stores, active, created_at)
        SELECT id, store_id, username, full_name, password_hash, role, all_stores, active, created_at FROM users;
      DROP TABLE users; ALTER TABLE users_new RENAME TO users;`);
    db.exec('COMMIT; PRAGMA foreign_keys = ON;');
  }
  addColumn('workers', 'email', "TEXT DEFAULT ''");
  addColumn('workers', 'sheet_id', "TEXT DEFAULT ''");
  addColumn('workers', 'sheet_url', "TEXT DEFAULT ''");
  addColumn('workers', 'sheet_dirty', 'INTEGER NOT NULL DEFAULT 1');
  addColumn('workers', 'sheet_synced_at', 'TEXT');
  addColumn('workers', 'sheet_error', "TEXT DEFAULT ''");
  addColumn('payments', 'bill_id', 'INTEGER');
}());

const DEFAULT_TYPES = {
  Poshak: ['Dyeing', 'Kali Cutting', 'Handwork', 'Tailor', 'Mangi Aari', 'Gota Patti'],
  Saree: ['Dyeing', 'Handwork', 'Fall Piku', 'Charak'],
};
const DEFAULT_EXPENSE_CATEGORIES = [
  'Raw material / Fabric', 'Dye & colours', 'Worker payment', 'Rent', 'Electricity',
  'Transport', 'Tea / Refreshments', 'Repairs & maintenance', 'Miscellaneous',
];

function seedStore(storeId) {
  const insType = db.prepare('INSERT OR IGNORE INTO product_types (store_id, name) VALUES (?, ?)');
  const getType = db.prepare('SELECT id FROM product_types WHERE store_id = ? AND name = ?');
  const countStages = db.prepare('SELECT COUNT(*) c FROM stage_templates WHERE product_type_id = ?');
  const insStage = db.prepare('INSERT INTO stage_templates (product_type_id, seq, name) VALUES (?, ?, ?)');
  for (const [name, stages] of Object.entries(DEFAULT_TYPES)) {
    insType.run(storeId, name);
    const { id } = getType.get(storeId, name);
    if (countStages.get(id).c === 0) stages.forEach((s, i) => insStage.run(id, i + 1, s));
  }
  const insCat = db.prepare('INSERT OR IGNORE INTO expense_categories (store_id, name) VALUES (?, ?)');
  DEFAULT_EXPENSE_CATEGORIES.forEach((c) => insCat.run(storeId, c));
}

function bootstrap() {
  const storeCount = db.prepare('SELECT COUNT(*) c FROM stores').get().c;
  if (storeCount === 0) {
    const r = db.prepare('INSERT INTO stores (name, order_prefix) VALUES (?, ?)')
      .run(process.env.STORE_NAME || 'Main Store', 'ORD');
    seedStore(Number(r.lastInsertRowid));
  }
  const userCount = db.prepare('SELECT COUNT(*) c FROM users').get().c;
  if (userCount === 0) {
    const storeId = db.prepare('SELECT id FROM stores ORDER BY id LIMIT 1').get().id;
    const pwd = process.env.ADMIN_PASSWORD || 'admin123';
    db.prepare(`INSERT INTO users (store_id, username, full_name, password_hash, role, all_stores)
                VALUES (?, 'admin', 'Administrator', ?, 'admin', 1)`).run(storeId, hashPassword(pwd));
    console.log(`\n  Created default admin user -> username: admin  password: ${pwd}`);
    console.log('  Log in and change this password from "My account".\n');
  }
  db.prepare("DELETE FROM sessions WHERE expires_at < datetime('now')").run();
}

function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

module.exports = { db, bootstrap, seedStore, tx, DB_FILE, DATA_DIR };
