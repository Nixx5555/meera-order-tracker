// Pushes each worker's stock ledger, balance, current work and designs to their own Google Sheet.
// Works through a small Google Apps Script web app that the shop owner deploys once (see google-sheets/SETUP.md).
// The software keeps working offline; changes are marked "dirty" and pushed whenever the internet is available.
const { db } = require('./db');

const getSetting = (storeId, key) => db.prepare('SELECT value FROM settings WHERE store_id = ? AND key = ?').get(storeId, key)?.value || '';
const setSetting = (storeId, key, value) => db.prepare(`INSERT INTO settings (store_id, key, value) VALUES (?, ?, ?)
  ON CONFLICT (store_id, key) DO UPDATE SET value = excluded.value`).run(storeId, key, value == null ? '' : String(value));

function config(storeId) {
  return { url: getSetting(storeId, 'gsheet_url'), secret: getSetting(storeId, 'gsheet_secret'), enabled: getSetting(storeId, 'gsheet_enabled') === '1' };
}

async function callScript(cfg, payload, timeoutMs = 90000) {
  const res = await fetch(cfg.url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // Apps Script reads e.postData.contents
    body: JSON.stringify({ ...payload, secret: cfg.secret }),
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch {
    throw new Error(res.status >= 400 ? `Google returned HTTP ${res.status}` : 'Unexpected answer from Google. Check the web app URL and that access is set to "Anyone".');
  }
  if (!data.ok) throw new Error(data.error || 'Google Sheets sync failed');
  return data;
}

const fmt = (d) => { if (!d) return ''; const [y, m, dd] = String(d).slice(0, 10).split('-'); return `${dd}/${m}/${y}`; };

function workerPayload(storeName, w) {
  const ledger = db.prepare(`SELECT entry_date, direction, material, quantity, unit, design_no, notes FROM worker_stock
    WHERE worker_id = ? ORDER BY entry_date, id`).all(w.id)
    .map((e) => [fmt(e.entry_date), e.direction === 'given' ? 'IN (given to worker)' : 'OUT (returned to shop)', e.material, e.design_no || '', e.quantity, e.unit, e.notes || '']);
  const balance = db.prepare(`SELECT material, unit,
      SUM(CASE WHEN direction = 'given' THEN quantity ELSE 0 END) g, SUM(CASE WHEN direction = 'returned' THEN quantity ELSE 0 END) r
    FROM worker_stock WHERE worker_id = ? GROUP BY material COLLATE NOCASE, unit ORDER BY material`).all(w.id)
    .map((b) => [b.material, b.unit, b.g, b.r, Math.round((b.g - b.r) * 1000) / 1000]);
  const work = db.prepare(`SELECT i.design_no, i.product_type_name, s.name AS stage, o.order_no, COALESCE(i.due_date, o.due_date) AS due, s.started_at
    FROM item_stages s JOIN order_items i ON i.id = s.item_id JOIN orders o ON o.id = i.order_id
    WHERE s.worker_id = ? AND s.status = 'in_progress' AND i.delivered = 0 AND o.status = 'active' ORDER BY due`).all(w.id)
    .map((x) => [x.design_no, x.product_type_name, x.stage, x.order_no, fmt(x.due), fmt(x.started_at)]);
  const designs = db.prepare(`SELECT d.design_no, d.name, t.name AS type, d.notes FROM design_workers x JOIN designs d ON d.id = x.design_id
    LEFT JOIN product_types t ON t.id = d.product_type_id WHERE x.worker_id = ? ORDER BY d.design_no`).all(w.id)
    .map((d) => [d.design_no, d.name || '', d.type || '', d.notes || '']);
  return { worker_id: w.id, name: w.name, email: w.email, sheet_id: w.sheet_id || '', store: storeName, ledger, balance, work, designs };
}

let running = false;

// Sync every worker that changed (or all, when force=true) for one store. Returns a summary.
async function syncStore(storeId, { force = false } = {}) {
  const cfg = config(storeId);
  if (!cfg.url || !cfg.secret) throw new Error('Google Sheets is not set up yet');
  const store = db.prepare('SELECT name FROM stores WHERE id = ?').get(storeId);
  const workers = db.prepare(`SELECT * FROM workers WHERE store_id = ? AND active = 1 AND email != '' ${force ? '' : 'AND sheet_dirty = 1'}`).all(storeId);
  const summary = { synced: 0, failed: 0, errors: [] };
  // small batches keep each Apps Script call well under its time limit
  for (let i = 0; i < workers.length; i += 5) {
    const batch = workers.slice(i, i + 5);
    const data = await callScript(cfg, { action: 'sync', folder: `Order Tracker - ${store.name}`, workers: batch.map((w) => workerPayload(store.name, w)) });
    for (const r of data.results || []) {
      if (r.ok) {
        db.prepare("UPDATE workers SET sheet_id = ?, sheet_url = ?, sheet_dirty = 0, sheet_synced_at = datetime('now'), sheet_error = '' WHERE id = ?")
          .run(r.sheet_id, r.url, r.worker_id);
        summary.synced += 1;
      } else {
        db.prepare('UPDATE workers SET sheet_error = ? WHERE id = ?').run(String(r.error || 'failed').slice(0, 300), r.worker_id);
        summary.failed += 1;
        summary.errors.push(r.error);
      }
    }
  }
  setSetting(storeId, 'gsheet_last_sync', new Date().toISOString());
  setSetting(storeId, 'gsheet_last_error', summary.errors[0] || '');
  return summary;
}

async function syncAll({ force = false } = {}) {
  if (running) return;
  running = true;
  try {
    const stores = db.prepare("SELECT store_id FROM settings WHERE key = 'gsheet_enabled' AND value = '1'").all();
    for (const { store_id: sid } of stores) {
      try { await syncStore(sid, { force }); } catch (e) {
        setSetting(sid, 'gsheet_last_error', `${new Date().toLocaleString('en-IN')}: ${e.message}`);
      }
    }
  } finally { running = false; }
}

function startBackgroundSync() {
  setTimeout(() => syncAll(), 15000).unref();
  setInterval(() => syncAll(), 2 * 60 * 1000).unref(); // changed workers every 2 minutes
  setInterval(() => syncAll({ force: true }), 60 * 60 * 1000).unref(); // full refresh hourly (current work changes)
}

module.exports = { config, getSetting, setSetting, callScript, syncStore, syncAll, startBackgroundSync };
