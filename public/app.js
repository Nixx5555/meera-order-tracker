/* Order Tracker – single page frontend (no build step). */
(() => {
  'use strict';

  // ---------------- utilities ----------------
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (n) => '₹' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const fmtDate = (s) => { if (!s) return '—'; const [y, m, d] = s.slice(0, 10).split('-'); return `${d}/${m}/${y}`; };
  // server timestamps are UTC "YYYY-MM-DD HH:MM:SS"
  const fmtTime = (s) => { if (!s) return ''; const d = new Date(s.replace(' ', 'T') + 'Z'); return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }); };
  const isOverdue = (due, status) => due && due < todayStr() && status !== 'ready' && status !== 'delivered';
  const statusLabel = { active: 'Active', delivered: 'Delivered', cancelled: 'Cancelled', in_production: 'In production', ready: 'Ready', pending: 'Pending', in_progress: 'In progress', done: 'Done' };
  const badge = (status, text) => `<span class="badge ${esc(status)}">${esc(text || statusLabel[status] || status)}</span>`;
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
  const progressBar = (a, b) => `<div class="progress" title="${a}/${b} stages"><span style="width:${pct(a, b)}%"></span></div>`;
  const opts = (list, selected, { blank } = {}) => (blank !== undefined ? `<option value="">${esc(blank)}</option>` : '') +
    list.map((o) => { const v = typeof o === 'object' ? o.id : o; const t = typeof o === 'object' ? o.name : o; return `<option value="${esc(v)}" ${String(v) === String(selected ?? '') ? 'selected' : ''}>${esc(t)}</option>`; }).join('');
  const PAY_MODES = ['Cash', 'UPI', 'Bank transfer', 'Card', 'Cheque'];

  async function api(method, url, body) {
    const res = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
    let data = null;
    try { data = await res.json(); } catch { /* empty */ }
    if (res.status === 401 && !url.includes('/auth/')) { state.me = null; renderLogin(); throw new Error('Please log in'); }
    if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
    return data;
  }
  const GET = (u) => api('GET', u);
  const POST = (u, b) => api('POST', u, b || {});
  const PUT = (u, b) => api('PUT', u, b || {});
  const DEL = (u) => api('DELETE', u);

  function toast(msg, err = false) {
    const t = document.createElement('div');
    t.className = 'toast' + (err ? ' err' : '');
    t.textContent = msg;
    $('#toast-root').appendChild(t);
    setTimeout(() => t.remove(), err ? 5000 : 2600);
  }
  const fail = (e) => toast(e.message || String(e), true);

  function formData(form) {
    const o = {};
    new FormData(form).forEach((v, k) => { o[k] = v; });
    $$('input[type=checkbox]', form).forEach((c) => { o[c.name] = c.checked; });
    return o;
  }

  // ---------------- modal ----------------
  function modal({ title, body, foot = '', wide = false, onMount }) {
    const root = $('#modal-root');
    root.innerHTML = `<div class="modal-bg"><div class="modal ${wide ? 'wide' : ''}" role="dialog">
      <div class="modal-head"><h2>${esc(title)}</h2><button class="btn ghost sm" data-close>✕</button></div>
      <div class="modal-body">${body}</div>${foot ? `<div class="modal-foot">${foot}</div>` : ''}</div></div>`;
    const close = () => { root.innerHTML = ''; document.removeEventListener('keydown', onKey); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    $$('[data-close]', root).forEach((b) => b.addEventListener('click', close));
    $('.modal-bg', root).addEventListener('mousedown', (e) => { if (e.target.classList.contains('modal-bg')) close(); });
    const m = $('.modal', root);
    if (onMount) onMount(m, close);
    const first = $('input:not([type=hidden]), select, textarea', m);
    if (first) first.focus();
    return { el: m, close };
  }

  function confirmBox(message, { okText = 'Yes, continue', danger = false } = {}) {
    return new Promise((resolve) => {
      modal({
        title: 'Please confirm',
        body: `<p>${esc(message)}</p>`,
        foot: `<button class="btn" data-close>Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}" id="cf-ok">${esc(okText)}</button>`,
        onMount: (m, close) => {
          $('#cf-ok', m).addEventListener('click', () => { close(); resolve(true); });
          $$('[data-close]', m).forEach((b) => b.addEventListener('click', () => resolve(false)));
        },
      });
    });
  }

  // ---------------- state & shell ----------------
  const state = { me: null, meta: null };
  const isAdmin = () => state.me && state.me.user.role === 'admin';

  async function loadMeta() { state.meta = await GET('/api/meta'); }

  function renderLogin() {
    $('#modal-root').innerHTML = '';
    $('#app').innerHTML = `<div class="login-wrap"><form class="login" id="login-form">
      <div class="logo">🧵</div><h1>Order Tracker</h1><p class="muted" style="margin-top:0">Poshak & Saree manufacturing</p>
      <div class="field"><label>Username</label><input name="username" autocomplete="username" required></div>
      <div class="field"><label>Password</label><input name="password" type="password" autocomplete="current-password" required></div>
      <div class="err-text" id="login-err"></div>
      <button class="btn primary" style="width:100%">Log in</button></form></div>`;
    $('#login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await POST('/api/auth/login', formData(e.target));
        await start();
      } catch (err) { $('#login-err').textContent = err.message; }
    });
  }

  const WORKER_NAV = [
    { href: '#/', ico: '🧵', label: 'My work & stock' },
  ];
  const NAV = [
    { href: '#/', ico: '🏠', label: 'Dashboard' },
    { href: '#/orders', ico: '📋', label: 'Orders' },
    { href: '#/orders/new', ico: '➕', label: 'New order' },
    { href: '#/billing', ico: '🧾', label: 'Billing' },
    { href: '#/board', ico: '🧵', label: 'Production board' },
    { href: '#/workers', ico: '👷', label: 'Workers' },
    { href: '#/designs', ico: '🎨', label: 'Design catalogue' },
    { href: '#/stock', ico: '📦', label: 'Worker stock' },
    { href: '#/expenses', ico: '💸', label: 'Store expenses' },
    { href: '#/admin', ico: '⚙️', label: 'Admin', admin: true },
  ];

  function renderShell() {
    const { user, store, stores } = state.me;
    $('#app').innerHTML = `<div class="shell">
      <aside class="sidebar" id="sidebar">
        <div class="brand"><div class="logo">🧵</div><div><b>Order Tracker</b><span>${esc(store.name)}</span></div></div>
        <nav class="nav">${(user.role === 'worker' ? WORKER_NAV : NAV).filter((n) => !n.admin || user.role === 'admin').map((n) => `<a href="${n.href}" data-nav="${n.href}"><span class="ico">${n.ico}</span>${n.label}</a>`).join('')}</nav>
        <div class="spacer"></div>
        ${stores.length > 1 ? `<div class="store-switch field"><label style="color:#cbb5bc">Store</label><select id="store-switch">${opts(stores, store.id)}</select></div>` : ''}
        <div class="userbox"><div><b>${esc(user.full_name)}</b> <span class="role">${esc(user.role)}</span></div>
          <div style="margin-top:6px"><a href="#/account">My account</a> · <a href="#" id="logout">Log out</a></div></div>
      </aside>
      <main class="main" id="view"></main></div>`;
    $('#logout').addEventListener('click', async (e) => { e.preventDefault(); await POST('/api/auth/logout'); state.me = null; renderLogin(); });
    const sw = $('#store-switch');
    if (sw) sw.addEventListener('change', async () => { await POST('/api/me/store', { store_id: sw.value }); await start(); location.hash = '#/'; });
  }

  function setActiveNav(hash) {
    $$('[data-nav]').forEach((a) => {
      const h = a.dataset.nav;
      const on = h === '#/' ? (hash === '#/' || hash === '') : (hash === h || (hash.startsWith(h + '/') && !(h === '#/orders' && hash === '#/orders/new')));
      a.classList.toggle('active', on);
    });
    $('#sidebar')?.classList.remove('open');
  }

  const menuBtn = () => `<button class="btn sm menu-btn" onclick="document.getElementById('sidebar').classList.toggle('open')">☰</button>`;

  // ---------------- router ----------------
  const routes = [
    [/^#?\/?$/, viewDashboard],
    [/^#\/orders$/, viewOrders],
    [/^#\/orders\/new$/, () => viewOrderForm()],
    [/^#\/orders\/(\d+)$/, (m) => viewOrder(Number(m[1]))],
    [/^#\/board$/, viewBoard],
    [/^#\/workers$/, viewWorkers],
    [/^#\/workers\/(\d+)$/, (m) => viewWorker(Number(m[1]))],
    [/^#\/expenses$/, viewExpenses],
    [/^#\/designs$/, viewDesigns],
    [/^#\/billing$/, viewBilling],
    [/^#\/bills$/, viewBills],
    [/^#\/bills\/(\d+)$/, (m) => viewBill(Number(m[1]))],
    [/^#\/products$/, viewProducts],
    [/^#\/stock$/, viewStock],
    [/^#\/admin(?:\/(\w+))?$/, (m) => viewAdmin(m[1] || 'users')],
    [/^#\/account$/, viewAccount],
  ];

  async function route() {
    if (!state.me) return;
    const hash = location.hash || '#/';
    const path = hash.split('?')[0];
    setActiveNav(path);
    if (state.me.user.role === 'worker' && path !== '#/account') {
      $('#view').innerHTML = '<div class="empty">Loading…</div>';
      try { await viewMy(); } catch (e) { $('#view').innerHTML = `<div class="card empty">⚠️ ${esc(e.message)}</div>`; }
      return;
    }
    const view = $('#view');
    for (const [re, fn] of routes) {
      const m = path.match(re);
      if (m) {
        view.innerHTML = '<div class="empty">Loading…</div>';
        try { await fn(m); } catch (e) { view.innerHTML = `<div class="card empty">⚠️ ${esc(e.message)}</div>`; }
        return;
      }
    }
    view.innerHTML = '<div class="card empty">Page not found</div>';
  }
  const query = () => new URLSearchParams((location.hash.split('?')[1]) || '');

  // ---------------- dashboard ----------------
  async function viewDashboard() {
    const d = await GET('/api/dashboard');
    const s = d.stats;
    const list = (items, empty) => (items.length ? `<div class="table-wrap"><table><thead><tr><th>Order</th><th>Design</th><th>Customer</th><th>Stage</th><th>Due</th></tr></thead><tbody>
      ${items.map((i) => `<tr class="click" data-go="#/orders/${i.order_id}"><td>${esc(i.order_no)}</td><td><b>${esc(i.design_no)}</b> <span class="badge type">${esc(i.type)}</span></td>
      <td>${esc(i.customer)}</td><td>${esc(i.stage || 'Ready')}${i.worker ? `<div class="small muted">${esc(i.worker)}</div>` : ''}</td><td class="nowrap">${fmtDate(i.due)}</td></tr>`).join('')}
      </tbody></table></div>` : `<div class="empty small">${empty}</div>`);
    $('#view').innerHTML = `
      <div class="page-head">${menuBtn()}<h1 class="grow">Dashboard</h1><a class="btn primary" href="#/orders/new">➕ New order</a></div>
      <div class="stats">
        <div class="stat"><div class="label">Active orders</div><div class="value">${s.active_orders}</div></div>
        <div class="stat"><div class="label">Pieces in production</div><div class="value">${s.in_production}</div></div>
        <div class="stat ok"><div class="label">Ready for delivery</div><div class="value">${s.ready}</div></div>
        <div class="stat ${s.overdue ? 'danger' : ''}"><div class="label">Overdue pieces</div><div class="value">${s.overdue}</div></div>
        <div class="stat"><div class="label">Orders this month</div><div class="value">${s.orders_month}</div></div>
        <div class="stat"><div class="label">Pending payments</div><div class="value" style="font-size:1.35rem;color:${s.pending_payments > 0 ? 'var(--danger)' : 'inherit'}">${money(s.pending_payments)}</div><div class="small muted">Received this month ${money(s.received_month)}</div></div>
        <div class="stat"><div class="label">Expenses this month</div><div class="value" style="font-size:1.35rem">${money(s.expenses_month)}</div><div class="small muted">Today ${money(s.expenses_today)}</div></div>
      </div>
      <div class="card"><div class="card-head"><h2 class="grow">Production pipeline</h2><a href="#/board" class="btn sm">Open board →</a></div>
        ${d.pipeline.map((p) => `<div style="margin-bottom:14px"><h3 style="margin-bottom:8px">${esc(p.name)}</h3><div class="pipe">
          ${p.stages.map((st) => `<div class="p"><b>${st.count}</b><span>${esc(st.name)}</span></div><div class="arrow">›</div>`).join('')}
          <div class="p ready"><b>${p.ready}</b><span>Ready</span></div></div></div>`).join('')}
      </div>
      <div class="grid g2" style="margin-top:16px">
        <div class="card"><div class="card-head"><h2>⚠️ Overdue</h2></div>${list(d.overdue, 'Nothing overdue 🎉')}</div>
        <div class="card"><div class="card-head"><h2>📅 Due in next 7 days</h2></div>${list(d.due_soon, 'Nothing due this week')}</div>
        <div class="card"><div class="card-head"><h2>✅ Ready for delivery</h2></div>${list(d.ready, 'No pieces waiting for delivery')}</div>
        <div class="card"><div class="card-head"><h2>🕑 Recent activity</h2></div>${timeline(d.recent, true)}</div>
      </div>`;
    bindGo();
  }

  function timeline(list, linkOrders = false) {
    if (!list.length) return '<div class="empty small">No activity yet</div>';
    return `<ul class="timeline">${list.map((a) => `<li>${linkOrders && a.order_id ? `<a href="#/orders/${a.order_id}">${esc(a.details)}</a>` : esc(a.details)}
      <div class="meta">${fmtTime(a.created_at)}${a.user_name ? ' · ' + esc(a.user_name) : ''}</div></li>`).join('')}</ul>`;
  }
  function bindGo(root = document) {
    $$('[data-go]', root).forEach((el) => el.addEventListener('click', (e) => { if (e.target.closest('a,button,select,input')) return; location.hash = el.dataset.go; }));
  }

  // ---------------- orders list ----------------
  async function viewOrders() {
    const q = query();
    const f = { q: q.get('q') || '', status: q.get('status') || 'active', type_id: q.get('type_id') || '', worker_id: q.get('worker_id') || '', from: q.get('from') || '', to: q.get('to') || '' };
    const params = new URLSearchParams(Object.entries(f).filter(([, v]) => v));
    const list = await GET('/api/orders?' + params);
    $('#view').innerHTML = `
      <div class="page-head">${menuBtn()}<h1 class="grow">Orders</h1><a class="btn primary" href="#/orders/new">➕ New order</a></div>
      <div class="card">
        <form class="filters" id="of">
          <div class="search"><label>Search</label><input name="q" value="${esc(f.q)}" placeholder="Order no, customer, phone, design no…"></div>
          <div><label>Status</label><select name="status">${opts([{ id: 'active', name: 'Active' }, { id: 'delivered', name: 'Delivered' }, { id: 'cancelled', name: 'Cancelled' }, { id: 'all', name: 'All' }], f.status)}</select></div>
          <div><label>Type</label><select name="type_id">${opts(state.meta.product_types, f.type_id, { blank: 'All types' })}</select></div>
          <div><label>Worker</label><select name="worker_id">${opts(state.meta.workers, f.worker_id, { blank: 'Any worker' })}</select></div>
          <div><label>From</label><input type="date" name="from" value="${esc(f.from)}"></div>
          <div><label>To</label><input type="date" name="to" value="${esc(f.to)}"></div>
          <div><button class="btn">Filter</button></div>
        </form>
        ${list.length ? `<div class="table-wrap"><table><thead><tr><th>Order</th><th>Customer</th><th>Items</th><th>Order date</th><th>Due</th><th>Progress</th><th class="right">Agreed</th><th class="right">Received</th><th class="right">Pending</th><th>Status</th></tr></thead><tbody>
        ${list.map((o) => `<tr class="click" data-go="#/orders/${o.id}">
          <td><b>${esc(o.order_no)}</b></td>
          <td>${esc(o.customer_name)}${o.customer_phone ? `<div class="small muted">${esc(o.customer_phone)}</div>` : ''}</td>
          <td>${o.item_count} <span class="small muted">${esc(o.types || '')}</span><div class="small muted">${esc((o.designs || '').slice(0, 60))}</div></td>
          <td class="nowrap">${fmtDate(o.order_date)}</td>
          <td class="nowrap">${fmtDate(o.due_date)} ${o.status === 'active' && isOverdue(o.due_date) ? badge('overdue', 'Overdue') : ''}</td>
          <td style="min-width:110px">${progressBar(o.stages_done, o.stages_total)}<div class="small muted">${o.stages_done}/${o.stages_total} stages${o.delivered_count ? ` · ${o.delivered_count} delivered` : ''}</div></td>
          <td class="right money">${money(o.total_amount)}</td>
          <td class="right money">${money(o.paid)}</td>
          <td class="right money" style="color:${o.balance > 0 ? 'var(--danger)' : 'var(--ok)'}">${money(o.balance)}</td>
          <td>${badge(o.status)}</td></tr>`).join('')}
        </tbody></table></div>` : '<div class="empty">No orders found</div>'}
      </div>`;
    $('#of').addEventListener('submit', (e) => {
      e.preventDefault();
      const p = new URLSearchParams(Object.entries(formData(e.target)).filter(([, v]) => v));
      location.hash = '#/orders?' + p;
    });
    $$('#of select').forEach((s) => s.addEventListener('change', () => $('#of').requestSubmit()));
    bindGo();
  }

  // ---------------- order form (new) ----------------
  function itemRowHtml(idx, it = {}) {
    const types = state.meta.product_types;
    return `<div class="item-row" data-idx="${idx}">
      <button type="button" class="btn ghost sm rm" title="Remove item">✕</button>
      <h3>Item ${idx + 1}</h3>
      <div class="form-grid">
        <div class="field"><label>Product type *</label><select name="product_type_id" required>${opts(types, it.product_type_id ?? types[0]?.id)}</select></div>
        <div class="field"><label>Design no *</label><input name="design_no" value="${esc(it.design_no || '')}" required list="catalogue-list" autocomplete="off"><datalist id="catalogue-list">${(state.meta.designs || []).map((d) => `<option value="${esc(d.design_no)}">${esc(d.name || '')}</option>`).join('')}</datalist></div>
        <div class="field"><label>Assigned worker</label><select name="worker_id">${opts(state.meta.workers, it.worker_id, { blank: '— Not assigned —' })}</select></div>
        <div class="field"><label>Colour</label><input name="color" value="${esc(it.color || '')}"></div>
        <div class="field"><label>Quantity</label><input name="quantity" type="number" min="1" value="${esc(it.quantity || 1)}"></div>
        <div class="field"><label>Price per piece (₹)</label><input name="price" type="number" min="0" step="0.01" value="${esc(it.price ?? '')}"></div>
        <div class="field"><label>Item due date</label><input name="due_date" type="date" value="${esc(it.due_date || '')}"></div>
        <div class="field"><label>For (name, if different)</label><input name="customer_name" value="${esc(it.customer_name || '')}" placeholder="e.g. bride, sister"></div>
      </div>
      <div class="field"><label>Description / measurements / notes</label><textarea name="notes" rows="2">${esc(it.notes || '')}</textarea></div>
      <div class="small muted stage-preview" style="margin:-4px 0 10px"></div>
    </div>`;
  }

  function stagePreview(row) {
    const t = state.meta.product_types.find((x) => String(x.id) === $('[name=product_type_id]', row).value);
    $('.stage-preview', row).textContent = t ? 'Stages: ' + t.stages.map((s) => s.name).join(' → ') : '';
  }

  // When a catalogue design no is typed, fill in its type and (if only one) its worker.
  function bindCatalogue(row) {
    const inp = $('[name=design_no]', row);
    inp.addEventListener('change', () => {
      const d = (state.meta.designs || []).find((x) => x.design_no.toLowerCase() === inp.value.trim().toLowerCase());
      if (!d) return;
      if (d.product_type_id) { $('[name=product_type_id]', row).value = d.product_type_id; stagePreview(row); }
      const ws = String(d.worker_ids || '').split(',').filter(Boolean);
      const wsel = $('[name=worker_id]', row);
      if (ws.length === 1 && !wsel.value) wsel.value = ws[0];
      toast(`Design ${d.design_no} found in catalogue${d.name ? ': ' + d.name : ''}`);
    });
  }

  async function viewOrderForm() {
    const next = await GET('/api/orders/next-number');
    if (!state.meta.product_types.length) throw new Error('No product types set up. Ask an admin to add them in Admin → Stage flows.');
    $('#view').innerHTML = `
      <div class="page-head">${menuBtn()}<h1 class="grow">New order</h1></div>
      <form id="order-form">
        <div class="card"><div class="card-head"><h2>Customer & order</h2></div>
          <div class="form-grid">
            <div class="field"><label>Order no</label><input name="order_no" value="${esc(next.order_no)}"></div>
            <div class="field"><label>Customer name *</label><input name="customer_name" required></div>
            <div class="field"><label>Phone</label><input name="customer_phone" inputmode="tel"></div>
            <div class="field"><label>Order date</label><input type="date" name="order_date" value="${todayStr()}"></div>
            <div class="field"><label>Delivery due date</label><input type="date" name="due_date"></div>
          </div>
          <div class="form-grid">
            <div class="field"><label>Address</label><input name="customer_address"></div>
            <div class="field"><label>Order notes</label><input name="notes"></div>
          </div>
        </div>
        <div class="card"><div class="card-head"><h2 class="grow">Items (sub-orders)</h2><button type="button" class="btn sm" id="add-item">➕ Add item</button></div>
          <div id="items"></div>
          <button type="button" class="btn" id="add-item-2">➕ Add another item</button>
        </div>
        <div class="card"><div class="card-head"><h2>Payment</h2></div>
          <div class="form-grid">
            <div class="field"><label>Items total</label><input id="items-total" disabled></div>
            <div class="field"><label>Agreed amount (₹)</label><input name="total_amount" type="number" step="0.01" min="0" placeholder="Blank = items total"></div>
            <div class="field"><label>Advance received now (₹)</label><input name="advance" type="number" step="0.01" min="0"></div>
            <div class="field"><label>Advance mode</label><select name="advance_mode">${opts(PAY_MODES, 'Cash')}</select></div>
          </div>
          <div class="btn-row" style="justify-content:flex-end"><a class="btn" href="#/orders">Cancel</a><button class="btn primary">Save order</button></div>
        </div>
      </form>`;
    const itemsEl = $('#items');
    let count = 0;
    const renumber = () => $$('.item-row', itemsEl).forEach((r, i) => { $('h3', r).textContent = `Item ${i + 1}`; });
    const recalc = () => {
      const total = $$('.item-row', itemsEl).reduce((s, r) => s + (Number($('[name=price]', r).value) || 0) * (Number($('[name=quantity]', r).value) || 1), 0);
      $('#items-total').value = money(total);
    };
    const addItem = (it) => {
      const wrap = document.createElement('div');
      wrap.innerHTML = itemRowHtml(count++, it);
      const row = wrap.firstElementChild;
      itemsEl.appendChild(row);
      $('.rm', row).addEventListener('click', () => {
        if ($$('.item-row', itemsEl).length === 1) return toast('An order needs at least one item', true);
        row.remove(); renumber(); recalc();
      });
      $('[name=product_type_id]', row).addEventListener('change', () => stagePreview(row));
      row.addEventListener('input', recalc);
      bindCatalogue(row);
      stagePreview(row);
      renumber();
    };
    addItem();
    $('#add-item').addEventListener('click', () => addItem());
    $('#add-item-2').addEventListener('click', () => addItem());
    recalc();
    $('#order-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.target;
      const body = {};
      $$(':scope > .card:first-child [name], :scope > .card:last-child [name]', form).forEach((el) => { body[el.name] = el.value; });
      body.items = $$('.item-row', itemsEl).map((r) => {
        const o = {};
        $$('[name]', r).forEach((el) => { o[el.name] = el.value; });
        return o;
      });
      const btn = $('button.primary', form);
      btn.disabled = true;
      try {
        const o = await POST('/api/orders', body);
        toast(`Order ${o.order_no} saved`);
        location.hash = `#/orders/${o.id}`;
      } catch (err) { fail(err); btn.disabled = false; }
    });
  }

  // ---------------- order detail ----------------
  function flowHtml(it) {
    const steps = it.stages.map((s, i) => `<div class="step ${s.status}" data-stage="${s.id}" title="Click to edit this stage">
      <div class="dot">${s.status === 'done' ? '✓' : i + 1}</div>
      <div class="name">${esc(s.name)}</div>
      <div class="who">${esc(s.worker_name || '')}</div>
      <div class="when">${s.status === 'done' ? fmtTime(s.completed_at) : s.status === 'in_progress' ? 'since ' + fmtTime(s.started_at) : ''}</div></div>`).join('');
    const final = `<div class="step final ${it.delivered ? 'done' : it.status === 'ready' ? 'in_progress' : 'pending'}" data-deliver="1" title="Delivery">
      <div class="dot">${it.delivered ? '✓' : '🚚'}</div><div class="name">Delivered</div>
      <div class="when">${it.delivered ? fmtTime(it.delivered_at) : ''}</div></div>`;
    return `<div class="flow">${steps}${final}</div>`;
  }

  function itemCardHtml(it) {
    const cls = it.status === 'delivered' ? 'is-delivered' : it.status === 'ready' ? 'is-ready' : 'is-prod';
    const cur = it.stages.find((s) => s.status !== 'done');
    const next = cur ? it.stages.find((s) => s.seq > cur.seq) : null;
    const overdue = isOverdue(it.effective_due, it.status);
    let bar = '';
    if (it.status === 'in_production' && cur) {
      bar = `<div class="next-bar">
        <span>Now at <b>${esc(cur.name)}</b>${cur.worker_name ? ` with ${esc(cur.worker_name)}` : ''}.</span>
        ${next ? `<span class="muted">Next: ${esc(next.name)}, worker</span><select data-nextw>${opts(state.meta.workers, next.worker_id, { blank: '— choose later —' })}</select>` : ''}
        <button class="btn ok sm" data-advance>✓ Complete ${esc(cur.name)}${next ? ' → ' + esc(next.name) : ''}</button>
        ${it.stages_done ? '<button class="btn sm" data-revert title="Move back one stage">↩ Undo</button>' : ''}
      </div>`;
    } else if (it.status === 'ready') {
      bar = `<div class="next-bar"><span>✅ All stages done. Ready for delivery.</span><button class="btn primary sm" data-deliver-btn>🚚 Mark delivered</button><button class="btn sm" data-revert>↩ Undo last stage</button></div>`;
    } else if (it.status === 'delivered') {
      bar = `<div class="next-bar"><span>Delivered on ${fmtTime(it.delivered_at)}.</span><button class="btn sm" data-undeliver>Mark not delivered</button></div>`;
    }
    return `<div class="item-card ${cls}" data-item="${it.id}">
      <div class="item-top">
        ${it.design_photo_url ? `<img class="thumb" src="${esc(it.design_photo_url)}" data-zoom="${esc(it.design_photo_url)}" alt="">` : ''}
        <h3>#${it.item_no} · Design <span style="color:var(--brand)">${esc(it.design_no)}</span></h3>
        <span class="badge type">${esc(it.product_type_name)}</span> ${badge(it.status)} ${overdue ? badge('overdue', 'Overdue') : ''}
        <span class="grow"></span>
        <button class="btn sm" data-edit-item>✏️ Edit</button>
        ${isAdmin() ? '<button class="btn sm danger" data-del-item>Delete</button>' : ''}
      </div>
      <div class="kv">
        ${it.customer_name ? `<span><b>For</b>${esc(it.customer_name)}</span>` : ''}
        <span><b>Assigned worker</b>${esc(it.worker_name || '—')}</span>
        ${it.color ? `<span><b>Colour</b>${esc(it.color)}</span>` : ''}
        <span><b>Qty</b>${it.quantity}</span>
        <span><b>Price</b>${money(it.price)}${it.quantity > 1 ? ` × ${it.quantity}` : ''}</span>
        <span><b>Due</b>${fmtDate(it.effective_due)}</span>
        <span><b>Code</b><span class="mono">${itemCode(it.id)}</span></span>
      </div>
      ${it.notes ? `<div class="small" style="white-space:pre-wrap;margin:4px 0">📝 ${esc(it.notes)}</div>` : ''}
      ${flowHtml(it)}
      ${bar}
    </div>`;
  }

  async function viewOrder(id) {
    const o = await GET(`/api/orders/${id}`);
    renderOrder(o);
  }

  function renderOrder(o) {
    const sdone = o.items.reduce((s, i) => s + i.stages_done, 0);
    const stot = o.items.reduce((s, i) => s + i.stages_total, 0);
    $('#view').innerHTML = `
      <div class="page-head">${menuBtn()}<a href="#/orders" class="btn sm ghost no-print">← Orders</a>
        <h1 class="grow">Order ${esc(o.order_no)} ${badge(o.status)}</h1>
        <div class="btn-row no-print"><button class="btn" onclick="window.print()">🖨 Print</button><button class="btn" id="labels">🏷 Labels</button>${o.items.some((i) => !i.delivered) ? `<a class="btn primary" href="#/billing?order=${o.id}">🧾 Bill & deliver</a>` : ''}<button class="btn" id="edit-order">✏️ Edit order</button>
        ${isAdmin() ? '<button class="btn danger" id="del-order">Delete</button>' : ''}</div></div>
      <div class="grid g3">
        <div class="card"><div class="card-head"><h2>Customer</h2></div>
          <div style="font-size:1.1rem;font-weight:650">${esc(o.customer_name)}</div>
          ${o.customer_phone ? `<div><a href="tel:${esc(o.customer_phone)}">📞 ${esc(o.customer_phone)}</a></div>` : ''}
          ${o.customer_address ? `<div class="muted small">${esc(o.customer_address)}</div>` : ''}
          ${o.notes ? `<div class="small" style="margin-top:8px;white-space:pre-wrap">📝 ${esc(o.notes)}</div>` : ''}</div>
        <div class="card"><div class="card-head"><h2>Dates & progress</h2></div>
          <div class="kv" style="flex-direction:column;gap:4px"><span><b>Order date</b>${fmtDate(o.order_date)}</span>
          <span><b>Due</b>${fmtDate(o.due_date)} ${o.status === 'active' && isOverdue(o.due_date) ? badge('overdue', 'Overdue') : ''}</span>
          <span><b>Created by</b>${esc(o.created_by_name || '—')}</span></div>
          <div style="margin-top:8px">${progressBar(sdone, stot)}<div class="small muted">${sdone}/${stot} stages done · ${o.items.filter((i) => i.status === 'ready').length} ready · ${o.items.filter((i) => i.delivered).length}/${o.items.length} delivered</div></div></div>
        <div class="card"><div class="card-head"><h2 class="grow">Payment</h2><button class="btn sm no-print" id="add-pay">➕ Add payment received</button></div>
          <div class="sum-box"><span>Agreed amount</span><span class="right money">${money(o.total_amount)}</span>
          ${o.items_total !== o.total_amount ? `<span class="muted small">Items total</span><span class="right money muted small">${money(o.items_total)}</span>` : ''}
          <span>Received</span><span class="right money" style="color:var(--ok)">${money(o.paid)}</span>
          <span class="big">Pending</span><span class="right money big" style="color:${o.balance > 0 ? 'var(--danger)' : 'var(--ok)'}">${money(o.balance)}</span></div>
          ${o.payments.length ? `<div class="small muted" style="margin-top:12px;font-weight:600">Payments received (${o.payments.length})</div><table class="small" style="margin-top:4px"><tbody>${o.payments.map((p) => `<tr><td>${fmtDate(p.paid_on)}</td><td>${esc(p.mode)}${p.note ? ` · ${esc(p.note)}` : ''}</td><td class="right money">${money(p.amount)}</td>
            ${isAdmin() ? `<td class="no-print"><button class="btn ghost sm" data-del-pay="${p.id}" title="Delete payment">✕</button></td>` : ''}</tr>`).join('')}</tbody></table>` : ''}</div>
      </div>
      <div class="print-only" style="margin:8px 0">${Barcode.svg(o.order_no, { height: 40, module: 2 })}</div>
      <div class="card" style="margin-top:16px"><div class="card-head"><h2 class="grow">Items & stage flow</h2><button class="btn sm no-print" id="add-item">➕ Add item</button></div>
        <p class="small muted no-print" style="margin-top:-6px">Tip: click any stage circle to change its worker, status or notes.</p>
        <div id="item-list">${o.items.map(itemCardHtml).join('') || '<div class="empty">No items</div>'}</div></div>
      <div class="card"><div class="card-head"><h2>History</h2></div>${timeline(o.activity)}</div>`;

    const refresh = async () => renderOrder(await GET(`/api/orders/${o.id}`));
    $('#edit-order').addEventListener('click', () => editOrderModal(o, refresh));
    $('#labels').addEventListener('click', async () => {
      const S = state.billing || await billingSettingsCached();
      labelCopiesModal([
        { code: o.order_no, title: `Order ${o.order_no}`, sub: o.customer_name },
        ...o.items.map((it) => ({ code: itemCode(it.id), title: `${it.design_no} · ${it.product_type_name}`, sub: `${o.order_no} · ${it.customer_name || o.customer_name}`, price: null })),
      ], S.label_size);
    });
    $('#del-order')?.addEventListener('click', async () => {
      if (!(await confirmBox(`Delete order ${o.order_no} and all its items permanently?`, { okText: 'Delete', danger: true }))) return;
      try { await DEL(`/api/orders/${o.id}`); toast('Order deleted'); location.hash = '#/orders'; } catch (e) { fail(e); }
    });
    $('#add-pay').addEventListener('click', () => paymentModal(o, refresh));
    $$('[data-del-pay]').forEach((b) => b.addEventListener('click', async () => {
      if (!(await confirmBox('Delete this payment entry?', { okText: 'Delete', danger: true }))) return;
      try { renderOrder(await DEL(`/api/payments/${b.dataset.delPay}`)); toast('Payment removed'); } catch (e) { fail(e); }
    }));
    $('#add-item').addEventListener('click', () => itemModal(o, null, refresh));
    bindZoom();

    $$('[data-item]').forEach((card) => {
      const it = o.items.find((x) => String(x.id) === card.dataset.item);
      const act = async (fn, msg) => { try { await fn(); if (msg) toast(msg); await refresh(); } catch (e) { fail(e); } };
      $('[data-advance]', card)?.addEventListener('click', () => act(() => POST(`/api/items/${it.id}/advance`, { next_worker_id: $('[data-nextw]', card)?.value || null }), 'Stage completed'));
      $$('[data-revert]', card).forEach((b) => b.addEventListener('click', async () => {
        if (await confirmBox('Move this item back to the previous stage?')) act(() => POST(`/api/items/${it.id}/revert`), 'Moved back one stage');
      }));
      $('[data-deliver-btn]', card)?.addEventListener('click', () => act(() => POST(`/api/items/${it.id}/deliver`, { delivered: true }), 'Marked delivered'));
      $('[data-undeliver]', card)?.addEventListener('click', () => act(() => POST(`/api/items/${it.id}/deliver`, { delivered: false }), 'Marked not delivered'));
      $('[data-edit-item]', card).addEventListener('click', () => itemModal(o, it, refresh));
      $('[data-del-item]', card)?.addEventListener('click', async () => {
        if (await confirmBox(`Delete item #${it.item_no} (design ${it.design_no})?`, { okText: 'Delete', danger: true })) act(() => DEL(`/api/items/${it.id}`), 'Item deleted');
      });
      $$('[data-stage]', card).forEach((st) => st.addEventListener('click', () => stageModal(it, it.stages.find((s) => String(s.id) === st.dataset.stage), refresh)));
      $('[data-deliver]', card)?.addEventListener('click', async () => {
        if (it.status === 'in_production' && !(await confirmBox('This item still has stages pending. Mark it delivered anyway?'))) return;
        act(() => POST(`/api/items/${it.id}/deliver`, { delivered: !it.delivered }), it.delivered ? 'Marked not delivered' : 'Marked delivered');
      });
    });
  }

  function editOrderModal(o, done) {
    modal({
      title: `Edit order ${o.order_no}`,
      wide: true,
      body: `<form id="eo"><div class="form-grid">
        <div class="field"><label>Order no</label><input name="order_no" value="${esc(o.order_no)}"></div>
        <div class="field"><label>Customer name *</label><input name="customer_name" value="${esc(o.customer_name)}" required></div>
        <div class="field"><label>Phone</label><input name="customer_phone" value="${esc(o.customer_phone)}"></div>
        <div class="field"><label>Order date</label><input type="date" name="order_date" value="${esc(o.order_date)}"></div>
        <div class="field"><label>Due date</label><input type="date" name="due_date" value="${esc(o.due_date || '')}"></div>
        <div class="field"><label>Agreed amount (₹)</label><input type="number" step="0.01" name="total_amount" value="${esc(o.total_amount)}"></div>
        <div class="field"><label>Status</label><select name="status">${opts([{ id: 'active', name: 'Active' }, { id: 'delivered', name: 'Delivered' }, { id: 'cancelled', name: 'Cancelled' }], o.status)}</select></div>
        </div>
        <div class="field"><label>Address</label><input name="customer_address" value="${esc(o.customer_address)}"></div>
        <div class="field"><label>Notes</label><textarea name="notes">${esc(o.notes)}</textarea></div></form>`,
      foot: '<button class="btn" data-close>Cancel</button><button class="btn primary" id="eo-save">Save</button>',
      onMount: (m, close) => {
        $('#eo-save', m).addEventListener('click', async () => {
          try { await PUT(`/api/orders/${o.id}`, formData($('#eo', m))); close(); toast('Order updated'); done(); } catch (e) { fail(e); }
        });
      },
    });
  }

  function paymentModal(o, done) {
    modal({
      title: 'Record payment received',
      body: `<form id="pf"><div class="form-grid">
        <div class="field"><label>Amount (₹) *</label><input name="amount" type="number" step="0.01" min="0" value="${o.balance > 0 ? o.balance : ''}" required></div>
        <div class="field"><label>Date</label><input name="paid_on" type="date" value="${todayStr()}"></div>
        <div class="field"><label>Mode</label><select name="mode">${opts(PAY_MODES, 'Cash')}</select></div></div>
        <div class="field"><label>Note</label><input name="note"></div></form>`,
      foot: '<button class="btn" data-close>Cancel</button><button class="btn primary" id="pf-save">Save payment</button>',
      onMount: (m, close) => {
        $('#pf-save', m).addEventListener('click', async () => {
          try { await POST(`/api/orders/${o.id}/payments`, formData($('#pf', m))); close(); toast('Payment recorded'); done(); } catch (e) { fail(e); }
        });
      },
    });
  }

  function itemModal(o, it, done) {
    const editing = !!it;
    modal({
      title: editing ? `Edit item #${it.item_no}` : 'Add item',
      wide: true,
      body: `<form id="itf">${itemRowHtml(0, it || {})}</form>${editing && it.stages_done ? '<p class="small muted">Product type cannot be changed after a stage is completed.</p>' : ''}`,
      foot: `<button class="btn" data-close>Cancel</button><button class="btn primary" id="itf-save">${editing ? 'Save' : 'Add item'}</button>`,
      onMount: (m, close) => {
        const row = $('.item-row', m);
        $('.rm', row).remove();
        $('h3', row).remove();
        row.style.border = 'none'; row.style.padding = '0'; row.style.background = 'none';
        if (editing && it.stages_done) $('[name=product_type_id]', row).disabled = true;
        $('[name=product_type_id]', row).addEventListener('change', () => stagePreview(row));
        stagePreview(row);
        if (!editing) bindCatalogue(row);
        $('#itf-save', m).addEventListener('click', async () => {
          const body = {};
          $$('[name]', row).forEach((el) => { if (!el.disabled) body[el.name] = el.value; });
          try {
            if (editing) await PUT(`/api/items/${it.id}`, body); else await POST(`/api/orders/${o.id}/items`, body);
            close(); toast(editing ? 'Item updated' : 'Item added'); done();
          } catch (e) { fail(e); }
        });
      },
    });
  }

  function stageModal(it, s, done) {
    modal({
      title: `${s.name} – design ${it.design_no}`,
      body: `<form id="sf"><div class="form-grid">
        <div class="field"><label>Status</label><select name="status">${opts([{ id: 'pending', name: 'Pending' }, { id: 'in_progress', name: 'In progress' }, { id: 'done', name: 'Done' }], s.status)}</select></div>
        <div class="field"><label>Worker for this stage</label><select name="worker_id">${opts(state.meta.workers, s.worker_id, { blank: '— none —' })}</select></div></div>
        <div class="field"><label>Notes</label><textarea name="notes">${esc(s.notes || '')}</textarea></div>
        <div class="small muted">${s.started_at ? 'Started ' + fmtTime(s.started_at) : 'Not started'}${s.completed_at ? ' · Completed ' + fmtTime(s.completed_at) : ''}</div></form>`,
      foot: '<button class="btn" data-close>Cancel</button><button class="btn primary" id="sf-save">Save</button>',
      onMount: (m, close) => {
        $('#sf-save', m).addEventListener('click', async () => {
          try { await PUT(`/api/stages/${s.id}`, formData($('#sf', m))); close(); toast('Stage updated'); done(); } catch (e) { fail(e); }
        });
      },
    });
  }

  // ---------------- production board ----------------
  async function viewBoard() {
    const q = query();
    const types = state.meta.product_types;
    const typeId = q.get('type') || String(types[0]?.id || '');
    const workerF = q.get('worker') || '';
    const search = (q.get('q') || '').toLowerCase();
    const type = types.find((t) => String(t.id) === typeId);
    let items = type ? await GET(`/api/board?type_id=${type.id}`) : [];
    if (workerF) items = items.filter((i) => i.stages.some((s) => String(s.worker_id) === workerF && s.status === 'in_progress') || String(i.worker_id) === workerF);
    if (search) items = items.filter((i) => [i.design_no, i.order_no, i.customer_name, i.order_customer].join(' ').toLowerCase().includes(search));
    const card = (i) => {
      const od = isOverdue(i.effective_due, i.status);
      return `<div class="tcard ${od ? 'overdue' : ''}" data-go="#/orders/${i.order_id}">
        <div class="t1"><span>${esc(i.design_no)}</span><span class="small muted">${esc(i.order_no)}</span></div>
        <div class="t2">${esc(i.customer_name || i.order_customer)}${i.quantity > 1 ? ` · ×${i.quantity}` : ''}${i.current_stage_worker || i.worker_name ? `<br>👷 ${esc(i.current_stage_worker || i.worker_name)}` : ''}</div>
        <div class="t3"><span class="small" style="color:${od ? 'var(--danger)' : 'var(--muted)'}">${i.effective_due ? '📅 ' + fmtDate(i.effective_due) : ''}</span>
        ${i.status === 'ready' ? `<button class="btn sm primary" data-deliver="${i.id}">Deliver</button>` : `<button class="btn sm ok" data-adv="${i.id}" title="Complete ${esc(i.current_stage)}">Done →</button>`}</div></div>`;
    };
    const cols = type ? type.stages.map((s) => ({ name: s.name, items: items.filter((i) => i.current_stage === s.name) })) : [];
    // items whose stage flow came from an older template
    const known = new Set(cols.map((c) => c.name));
    const other = items.filter((i) => i.current_stage && !known.has(i.current_stage));
    if (other.length) cols.push({ name: 'Other stages', items: other });
    const ready = items.filter((i) => i.status === 'ready');
    const bq = (patch) => { const p = new URLSearchParams({ type: typeId, worker: workerF, q: q.get('q') || '', ...patch }); return '#/board?' + p; };
    $('#view').innerHTML = `
      <div class="page-head">${menuBtn()}<h1 class="grow">Production board</h1>
        <form id="bf" class="btn-row"><input name="q" placeholder="Search design / order / customer" value="${esc(q.get('q') || '')}" style="width:240px">
        <select name="worker" style="width:180px">${opts(state.meta.workers, workerF, { blank: 'All workers' })}</select></form></div>
      <div class="tabs">${types.map((t) => `<a href="${bq({ type: t.id })}" class="${String(t.id) === typeId ? 'active' : ''}">${esc(t.name)}</a>`).join('')}</div>
      ${type ? `<div class="board">
        ${cols.map((c) => `<div class="col"><div class="col-head">${esc(c.name)}<span class="count">${c.items.length}</span></div><div class="col-body">${c.items.map(card).join('') || '<div class="empty small">—</div>'}</div></div>`).join('')}
        <div class="col ready-col"><div class="col-head">✅ Ready<span class="count">${ready.length}</span></div><div class="col-body">${ready.map(card).join('') || '<div class="empty small">—</div>'}</div></div>
      </div>` : '<div class="card empty">No product types</div>'}`;
    const bf = $('#bf');
    bf.addEventListener('submit', (e) => { e.preventDefault(); location.hash = bq({ q: bf.q.value, worker: bf.worker.value }); });
    bf.worker.addEventListener('change', () => bf.requestSubmit());
    bindGo();
    $$('[data-adv]').forEach((b) => b.addEventListener('click', async () => {
      try { await POST(`/api/items/${b.dataset.adv}/advance`, {}); toast('Moved to next stage'); route(); } catch (e) { fail(e); }
    }));
    $$('[data-deliver]').forEach((b) => b.addEventListener('click', async () => {
      try { await POST(`/api/items/${b.dataset.deliver}/deliver`, { delivered: true }); toast('Marked delivered'); route(); } catch (e) { fail(e); }
    }));
  }

  // ---------------- workers ----------------
  async function viewWorkers() {
    const list = await GET('/api/workers');
    $('#view').innerHTML = `
      <div class="page-head">${menuBtn()}<h1 class="grow">Workers (karigars)</h1>${isAdmin() ? '<button class="btn primary" id="add-w">➕ Add worker</button>' : ''}</div>
      <div class="card">${list.length ? `<div class="table-wrap"><table><thead><tr><th>Name</th><th>Phone</th><th>Skills</th><th class="right">Working on now</th><th class="right">Assigned designs</th><th class="right">Stages completed</th><th></th></tr></thead><tbody>
        ${list.map((w) => `<tr class="click" data-go="#/workers/${w.id}"><td><b>${esc(w.name)}</b> ${w.active ? '' : badge('cancelled', 'Inactive')}</td><td>${esc(w.phone)}</td><td>${esc(w.skills)}</td>
        <td class="right">${w.active_stages}</td><td class="right">${w.assigned_items}</td><td class="right">${w.done_stages}</td>
        <td class="right">${isAdmin() ? `<button class="btn sm" data-edit-w="${w.id}">Edit</button>` : ''}</td></tr>`).join('')}
        </tbody></table></div>` : `<div class="empty">No workers yet.${isAdmin() ? ' Add your karigars so you can assign designs to them.' : ''}</div>`}</div>`;
    bindGo();
    $('#add-w')?.addEventListener('click', () => workerModal(null));
    $$('[data-edit-w]').forEach((b) => b.addEventListener('click', () => workerModal(list.find((w) => String(w.id) === b.dataset.editW))));
  }

  function workerModal(w) {
    modal({
      title: w ? `Edit ${w.name}` : 'Add worker',
      body: `<form id="wf"><div class="form-grid">
        <div class="field"><label>Name *</label><input name="name" value="${esc(w?.name || '')}" required></div>
        <div class="field"><label>Phone</label><input name="phone" value="${esc(w?.phone || '')}"></div></div>
        <div class="field"><label>Skills / stages they do</label><input name="skills" value="${esc(w?.skills || '')}" placeholder="e.g. Dyeing, Handwork"></div>
        <div class="field"><label>Gmail for their Google Sheet (optional)</label><input name="email" type="email" value="${esc(w?.email || '')}" placeholder="name@gmail.com"></div>
        <div class="field"><label>Notes</label><textarea name="notes">${esc(w?.notes || '')}</textarea></div>
        ${w ? `<label class="checkbox"><input type="checkbox" name="active" ${w.active ? 'checked' : ''}> Active (uncheck if they no longer work here)</label>` : ''}</form>`,
      foot: '<button class="btn" data-close>Cancel</button><button class="btn primary" id="wf-save">Save</button>',
      onMount: (m, close) => {
        $('#wf-save', m).addEventListener('click', async () => {
          try {
            const body = formData($('#wf', m));
            if (w) await PUT(`/api/workers/${w.id}`, body); else await POST('/api/workers', body);
            close(); toast('Worker saved'); await loadMeta(); route();
          } catch (e) { fail(e); }
        });
      },
    });
  }

  // ---- shared pieces for worker stock & designs ----
  const UNITS = ['pcs', 'meter', 'kg', 'gram', 'roll', 'bundle', 'set', 'saree', 'poshak'];

  function stockBalanceHtml(stock) {
    if (!stock.balance.length) return '<div class="empty small">No stock given yet</div>';
    return `<table><thead><tr><th>Material / item</th><th class="right">Given (IN)</th><th class="right">Returned (OUT)</th><th class="right">Balance with worker</th></tr></thead><tbody>
      ${stock.balance.map((b) => `<tr><td><b>${esc(b.material)}</b></td><td class="right mono">${b.given} ${esc(b.unit)}</td><td class="right mono">${b.returned} ${esc(b.unit)}</td>
      <td class="right mono" style="font-weight:700;color:${b.balance > 0 ? 'var(--warn)' : b.balance < 0 ? 'var(--danger)' : 'var(--ok)'}">${b.balance} ${esc(b.unit)}</td></tr>`).join('')}</tbody></table>`;
  }

  function stockLedgerHtml(entries, { showWorker = false, canEdit = false } = {}) {
    if (!entries.length) return '<div class="empty small">No entries yet</div>';
    return `<div class="table-wrap"><table><thead><tr><th>Date</th>${showWorker ? '<th>Worker</th>' : ''}<th>Type</th><th>Material / item</th><th>Design</th><th class="right">Qty</th><th>Notes</th>${canEdit ? '<th></th>' : ''}</tr></thead><tbody>
      ${entries.map((e) => `<tr><td class="nowrap">${fmtDate(e.entry_date)}</td>${showWorker ? `<td><a href="#/workers/${e.worker_id}">${esc(e.worker_name)}</a></td>` : ''}
      <td>${e.direction === 'given' ? badge('in_progress', 'IN · given') : badge('done', 'OUT · returned')}</td><td>${esc(e.material)}</td><td>${esc(e.design_no || '')}</td>
      <td class="right mono">${e.quantity} ${esc(e.unit)}</td><td class="small">${esc(e.notes || '')}${e.created_by_name ? `<div class="muted">by ${esc(e.created_by_name)}</div>` : ''}</td>
      ${canEdit ? `<td class="right nowrap"><button class="btn sm danger" data-del-stock="${e.id}" title="Delete entry">✕</button></td>` : ''}</tr>`).join('')}</tbody></table></div>`;
  }

  async function stockModal({ workerId = null, direction = 'given', done }) {
    const data = await GET('/api/stock');
    modal({
      title: direction === 'given' ? 'Give material / item to worker (IN)' : 'Receive back from worker (OUT)',
      body: `<form id="stf"><div class="form-grid">
        <div class="field"><label>Worker *</label><select name="worker_id" required>${opts(state.meta.workers, workerId, { blank: '— choose —' })}</select></div>
        <div class="field"><label>Type</label><select name="direction">${opts([{ id: 'given', name: 'IN: given to worker' }, { id: 'returned', name: 'OUT: returned to shop' }], direction)}</select></div>
        <div class="field"><label>Date</label><input type="date" name="entry_date" value="${todayStr()}"></div>
        <div class="field"><label>Material / item *</label><input name="material" list="mat-list" required placeholder="e.g. Georgette fabric, Gota, Finished poshak"><datalist id="mat-list">${data.materials.map((m) => `<option value="${esc(m)}">`).join('')}</datalist></div>
        <div class="field"><label>Quantity *</label><input type="number" step="0.001" min="0" name="quantity" required></div>
        <div class="field"><label>Unit</label><input name="unit" list="unit-list" value="pcs"><datalist id="unit-list">${UNITS.map((u) => `<option value="${u}">`).join('')}</datalist></div>
        <div class="field"><label>For design no (optional)</label><input name="design_no" list="design-list" placeholder="Design / order item"><datalist id="design-list">${data.designs.map((d) => `<option value="${esc(d.design_no)}">${esc(d.order_no)}</option>`).join('')}</datalist></div>
        </div><div class="field"><label>Notes</label><input name="notes"></div></form>`,
      foot: '<button class="btn" data-close>Cancel</button><button class="btn primary" id="stf-save">Save</button>',
      onMount: (m, close) => {
        $('#stf-save', m).addEventListener('click', async () => {
          const b = formData($('#stf', m));
          if (!b.worker_id) return toast('Choose a worker', true);
          try { await POST(`/api/workers/${b.worker_id}/stock`, b); close(); toast('Stock entry saved'); done && done(); } catch (e) { fail(e); }
        });
      },
    });
  }

  function designCardHtml(d, { canEdit = false } = {}) {
    return `<div class="dcard">
      ${d.photo_url ? `<img src="${esc(d.photo_url)}" alt="" data-zoom="${esc(d.photo_url)}">` : '<div class="nophoto">No photo</div>'}
      <div class="dbody"><div class="t1"><b>${esc(d.design_no)}</b>${d.product_type_name ? ` <span class="badge type">${esc(d.product_type_name)}</span>` : ''}</div>
      ${d.name ? `<div class="small">${esc(d.name)}</div>` : ''}
      ${d.workers ? `<div class="small muted">👷 ${d.workers.map((w) => esc(w.name)).join(', ') || '—'}</div>` : ''}
      ${d.times_ordered ? `<div class="small muted">Ordered ${d.times_ordered}×</div>` : ''}
      ${canEdit ? `<div class="btn-row" style="margin-top:6px"><button class="btn sm" data-edit-d="${d.id}">Edit</button></div>` : ''}</div></div>`;
  }

  function bindZoom(root = document) {
    $$('[data-zoom]', root).forEach((img) => img.addEventListener('click', (e) => {
      e.stopPropagation();
      modal({ title: 'Design photo', wide: true, body: `<img src="${esc(img.dataset.zoom)}" style="width:100%;border-radius:8px">` });
    }));
  }

  // shrink big phone photos before upload (max 1600px, JPEG)
  function readPhoto(file) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onerror = () => reject(new Error('Could not read the photo'));
      fr.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('That file is not an image'));
        img.onload = () => {
          const max = 1600; const k = Math.min(1, max / Math.max(img.width, img.height));
          const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          resolve(c.toDataURL('image/jpeg', 0.85));
        };
        img.src = fr.result;
      };
      fr.readAsDataURL(file);
    });
  }

  function designModal(d, { workerId = null, done } = {}) {
    const selected = new Set((d?.workers || []).map((w) => String(w.id)));
    if (workerId) selected.add(String(workerId));
    let photoData = null; let removePhoto = false;
    modal({
      title: d ? `Edit design ${d.design_no}` : 'Add design to catalogue',
      wide: true,
      body: `<form id="df"><div class="grid g2"><div>
        <div class="field"><label>Design no * (your own unique number)</label><input name="design_no" value="${esc(d?.design_no || '')}" required></div>
        <div class="field"><label>Name / description</label><input name="name" value="${esc(d?.name || '')}" placeholder="e.g. Rajputi poshak, mirror work"></div>
        <div class="field"><label>Product type</label><select name="product_type_id">${opts(state.meta.product_types, d?.product_type_id, { blank: '— any —' })}</select></div>
        <div class="field"><label>Notes</label><textarea name="notes">${esc(d?.notes || '')}</textarea></div>
        <div class="field"><label>Workers who make this design</label><div class="checks">${state.meta.workers.map((w) => `<label class="checkbox"><input type="checkbox" data-wk value="${w.id}" ${selected.has(String(w.id)) ? 'checked' : ''}> ${esc(w.name)}</label>`).join('') || '<span class="muted small">Add workers first</span>'}</div></div>
      </div><div>
        <label>Photo</label>
        <div class="photo-drop" id="pd">${d?.photo_url ? `<img src="${esc(d.photo_url)}">` : '<span>📷 Click to choose a photo<br><small>or drop it here</small></span>'}</div>
        <input type="file" accept="image/*" id="pf" style="display:none">
        ${d?.photo_url ? '<button type="button" class="btn sm danger" id="prm" style="margin-top:6px">Remove photo</button>' : ''}
      </div></div></form>`,
      foot: `${d && isAdmin() ? '<button class="btn danger" id="df-del" style="margin-right:auto">Delete design</button>' : ''}<button class="btn" data-close>Cancel</button><button class="btn primary" id="df-save">Save</button>`,
      onMount: (m, close) => {
        const pd = $('#pd', m); const pf = $('#pf', m);
        const take = async (file) => {
          try { photoData = await readPhoto(file); removePhoto = false; pd.innerHTML = `<img src="${photoData}">`; } catch (e) { fail(e); }
        };
        pd.addEventListener('click', () => pf.click());
        pf.addEventListener('change', () => pf.files[0] && take(pf.files[0]));
        pd.addEventListener('dragover', (e) => { e.preventDefault(); pd.classList.add('over'); });
        pd.addEventListener('dragleave', () => pd.classList.remove('over'));
        pd.addEventListener('drop', (e) => { e.preventDefault(); pd.classList.remove('over'); if (e.dataTransfer.files[0]) take(e.dataTransfer.files[0]); });
        $('#prm', m)?.addEventListener('click', () => { removePhoto = true; photoData = null; pd.innerHTML = '<span>📷 Click to choose a photo</span>'; });
        $('#df-del', m)?.addEventListener('click', async () => {
          close();
          if (!(await confirmBox(`Delete design ${d.design_no} from the catalogue? Orders that used it are not changed.`, { okText: 'Delete', danger: true }))) return;
          try { await DEL(`/api/designs/${d.id}`); toast('Design deleted'); await loadMeta(); done && done(); } catch (e) { fail(e); }
        });
        $('#df-save', m).addEventListener('click', async () => {
          const b = formData($('#df', m));
          b.worker_ids = $$('[data-wk]', m).filter((c) => c.checked).map((c) => c.value);
          delete b.undefined;
          if (photoData) b.photo = photoData;
          if (removePhoto) b.remove_photo = true;
          const btn = $('#df-save', m); btn.disabled = true;
          try {
            if (d) await PUT(`/api/designs/${d.id}`, b); else await POST('/api/designs', b);
            close(); toast('Design saved'); await loadMeta(); done && done();
          } catch (e) { fail(e); btn.disabled = false; }
        });
      },
    });
  }

  function sheetBox(w) {
    if (w.sheet_url) return `<a class="btn sm" href="${esc(w.sheet_url)}" target="_blank" rel="noopener">📊 Open Google Sheet</a>${w.sheet_error ? ` <span class="small" style="color:var(--danger)">Last sync failed: ${esc(w.sheet_error)}</span>` : w.sheet_synced_at ? ` <span class="small muted">synced ${fmtTime(w.sheet_synced_at)}${w.sheet_dirty ? ', update pending' : ''}</span>` : ''}`;
    if (w.email) return `<span class="small muted">Google Sheet will be created on the next sync (${esc(w.email)})</span>`;
    return isAdmin() ? '<span class="small muted">Add their Gmail (Edit) to give them a Google Sheet</span>' : '';
  }

  async function viewWorker(id) {
    const w = await GET(`/api/workers/${id}`);
    const paid = w.payments.reduce((s, p) => s + p.amount, 0);
    const outstanding = w.stock.balance.filter((b) => b.balance > 0).length;
    $('#view').innerHTML = `
      <div class="page-head">${menuBtn()}<a href="#/workers" class="btn sm ghost">← Workers</a><h1 class="grow">${esc(w.name)} ${w.active ? '' : badge('cancelled', 'Inactive')}</h1>
        ${isAdmin() ? '<button class="btn" id="edit-w">Edit</button>' : ''}</div>
      <div class="stats">
        <div class="stat"><div class="label">Working on now</div><div class="value">${w.current.length}</div></div>
        <div class="stat"><div class="label">Assigned designs</div><div class="value">${w.assigned.length}</div></div>
        <div class="stat"><div class="label">Stages completed</div><div class="value">${w.history.length}</div></div>
        <div class="stat"><div class="label">Materials with worker</div><div class="value">${outstanding}</div></div>
        <div class="stat"><div class="label">Paid (expenses)</div><div class="value" style="font-size:1.35rem">${money(paid)}</div></div>
      </div>
      <div class="card"><div class="kv">${w.phone ? `<span><b>Phone</b>${esc(w.phone)}</span>` : ''}${w.skills ? `<span><b>Skills</b>${esc(w.skills)}</span>` : ''}${w.email ? `<span><b>Gmail</b>${esc(w.email)}</span>` : ''}</div>
        ${w.notes ? `<div class="small">${esc(w.notes)}</div>` : ''}<div style="margin-top:8px">${sheetBox(w)}</div></div>
      <div class="card"><div class="card-head"><h2 class="grow">📦 Stock in / out</h2><button class="btn sm" id="st-in">➕ Give (IN)</button><button class="btn sm" id="st-out">↩ Receive back (OUT)</button></div>
        <div class="grid g2"><div><h3 style="margin-bottom:8px">Balance</h3>${stockBalanceHtml(w.stock)}</div>
        <div><h3 style="margin-bottom:8px">Ledger</h3><div style="max-height:360px;overflow:auto">${stockLedgerHtml(w.stock.entries, { canEdit: isAdmin() })}</div></div></div></div>
      <div class="card"><div class="card-head"><h2 class="grow">🎨 Designs this worker makes (${w.designs.length})</h2><button class="btn sm" id="add-d">➕ Add design</button></div>
        <div class="dgrid">${w.designs.map((d) => designCardHtml(d, { canEdit: true })).join('') || '<div class="empty small">No designs yet. Add the designs this worker makes, with your design no and a photo.</div>'}</div></div>
      <div class="grid g2" style="margin-top:16px">
        <div class="card"><div class="card-head"><h2>Stages in progress</h2></div>${w.current.length ? `<table><thead><tr><th>Design</th><th>Stage</th><th>Order</th><th>Due</th></tr></thead><tbody>
          ${w.current.map((c) => `<tr class="click" data-go="#/orders/${c.order_id}"><td><b>${esc(c.design_no)}</b> <span class="badge type">${esc(c.product_type_name)}</span></td><td>${esc(c.stage)}<div class="small muted">since ${fmtTime(c.started_at)}</div></td><td>${esc(c.order_no)}<div class="small muted">${esc(c.customer)}</div></td><td>${fmtDate(c.due)}</td></tr>`).join('')}
          </tbody></table>` : '<div class="empty small">Nothing in progress</div>'}</div>
        <div class="card"><div class="card-head"><h2>Designs assigned (orders)</h2></div>${w.assigned.length ? `<table><thead><tr><th>Design</th><th>Order</th><th>Current stage</th><th>Due</th></tr></thead><tbody>
          ${w.assigned.map((c) => `<tr class="click" data-go="#/orders/${c.order_id}"><td><b>${esc(c.design_no)}</b> <span class="badge type">${esc(c.product_type_name)}</span></td><td>${esc(c.order_no)}<div class="small muted">${esc(c.customer)}</div></td><td>${esc(c.current_stage || 'Ready')}</td><td>${fmtDate(c.due)}</td></tr>`).join('')}
          </tbody></table>` : '<div class="empty small">No designs assigned</div>'}</div>
        <div class="card"><div class="card-head"><h2>Completed work</h2></div>${w.history.length ? `<table><tbody>${w.history.map((h) => `<tr class="click" data-go="#/orders/${h.order_id}"><td>${fmtTime(h.completed_at)}</td><td><b>${esc(h.design_no)}</b></td><td>${esc(h.stage)}</td><td>${esc(h.order_no)}</td></tr>`).join('')}</tbody></table>` : '<div class="empty small">No completed stages yet</div>'}</div>
        <div class="card"><div class="card-head"><h2>Payments to worker</h2></div>${w.payments.length ? `<table><tbody>${w.payments.map((p) => `<tr><td>${fmtDate(p.expense_date)}</td><td>${esc(p.description || p.category)}</td><td class="right money">${money(p.amount)}</td></tr>`).join('')}</tbody></table>` : '<div class="empty small">Record worker payments in Store expenses and pick this worker.</div>'}</div>
      </div>`;
    bindGo(); bindZoom();
    $('#edit-w')?.addEventListener('click', () => workerModal(w));
    $('#st-in').addEventListener('click', () => stockModal({ workerId: w.id, direction: 'given', done: route }));
    $('#st-out').addEventListener('click', () => stockModal({ workerId: w.id, direction: 'returned', done: route }));
    $('#add-d').addEventListener('click', () => designModal(null, { workerId: w.id, done: route }));
    $$('[data-edit-d]').forEach((b) => b.addEventListener('click', () => designModal(w.designs.find((d) => String(d.id) === b.dataset.editD), { done: route })));
    $$('[data-del-stock]').forEach((b) => b.addEventListener('click', async () => {
      if (!(await confirmBox('Delete this stock entry?', { okText: 'Delete', danger: true }))) return;
      try { await DEL(`/api/stock/${b.dataset.delStock}`); toast('Entry deleted'); route(); } catch (e) { fail(e); }
    }));
  }

  // ---------------- worker's own page (worker logins) ----------------
  async function viewMy() {
    const w = await GET('/api/my');
    $('#view').innerHTML = `
      <div class="page-head">${menuBtn()}<h1 class="grow">Namaste, ${esc(w.name)} 🙏</h1>${w.sheet_url ? `<a class="btn" href="${esc(w.sheet_url)}" target="_blank" rel="noopener">📊 My Google Sheet</a>` : ''}</div>
      <div class="stats">
        <div class="stat"><div class="label">Working on now</div><div class="value">${w.current.length}</div></div>
        <div class="stat"><div class="label">Assigned designs</div><div class="value">${w.assigned.length}</div></div>
        <div class="stat"><div class="label">Stages completed</div><div class="value">${w.history.length}</div></div>
      </div>
      <div class="card"><div class="card-head"><h2>🧵 My current work</h2></div>${w.current.length ? `<table><thead><tr><th>Design</th><th>Stage</th><th>Colour / qty</th><th>Due</th></tr></thead><tbody>
        ${w.current.map((c) => `<tr><td><b>${esc(c.design_no)}</b> <span class="badge type">${esc(c.product_type_name)}</span></td><td>${esc(c.stage)}<div class="small muted">since ${fmtTime(c.started_at)}</div>${c.notes ? `<div class="small">📝 ${esc(c.notes)}</div>` : ''}</td>
        <td>${esc(c.color || '')} ×${c.quantity}${c.item_notes ? `<div class="small muted" style="white-space:pre-wrap">${esc(c.item_notes)}</div>` : ''}</td><td class="nowrap">${fmtDate(c.due)} ${isOverdue(c.due) ? badge('overdue', 'Late') : ''}</td></tr>`).join('')}
        </tbody></table>` : '<div class="empty small">No work in progress right now</div>'}</div>
      <div class="card"><div class="card-head"><h2>📦 My stock (material with me)</h2></div>${stockBalanceHtml(w.stock)}
        <h3 style="margin:14px 0 8px">All entries</h3><div style="max-height:400px;overflow:auto">${stockLedgerHtml(w.stock.entries)}</div></div>
      <div class="card"><div class="card-head"><h2>🎨 My designs</h2></div><div class="dgrid">${w.designs.map((d) => designCardHtml({ ...d, workers: null, times_ordered: 0 })).join('') || '<div class="empty small">No designs listed yet</div>'}</div></div>
      <div class="card"><div class="card-head"><h2>✅ Work I completed</h2></div>${w.history.length ? `<table><tbody>${w.history.slice(0, 50).map((h) => `<tr><td>${fmtTime(h.completed_at)}</td><td><b>${esc(h.design_no)}</b></td><td>${esc(h.stage)}</td></tr>`).join('')}</tbody></table>` : '<div class="empty small">Nothing yet</div>'}</div>
      <p class="small muted">${esc(w.stage_flow_hint)}</p>`;
    bindZoom();
  }

  // ---------------- design catalogue ----------------
  async function viewDesigns() {
    const q = query();
    const f = { q: q.get('q') || '', worker_id: q.get('worker_id') || '', type_id: q.get('type_id') || '' };
    const list = await GET('/api/designs?' + new URLSearchParams(Object.entries(f).filter(([, v]) => v)));
    $('#view').innerHTML = `
      <div class="page-head">${menuBtn()}<h1 class="grow">Design catalogue</h1><button class="btn primary" id="add-d">➕ Add design</button></div>
      <div class="card"><form class="filters" id="dfl">
        <div class="search"><label>Search</label><input name="q" value="${esc(f.q)}" placeholder="Design no or name"></div>
        <div><label>Worker</label><select name="worker_id">${opts(state.meta.workers, f.worker_id, { blank: 'All workers' })}</select></div>
        <div><label>Type</label><select name="type_id">${opts(state.meta.product_types, f.type_id, { blank: 'All types' })}</select></div>
        <div><button class="btn">Filter</button></div></form>
        <div class="dgrid">${list.map((d) => designCardHtml(d, { canEdit: true })).join('') || '<div class="empty">No designs yet. Add each design with your own unique design no and a photo.</div>'}</div></div>`;
    const fl = $('#dfl');
    fl.addEventListener('submit', (e) => { e.preventDefault(); location.hash = '#/designs?' + new URLSearchParams(Object.entries(formData(fl)).filter(([, v]) => v)); });
    $$('select', fl).forEach((s) => s.addEventListener('change', () => fl.requestSubmit()));
    $('#add-d').addEventListener('click', () => designModal(null, { done: route }));
    $$('[data-edit-d]').forEach((b) => b.addEventListener('click', () => designModal(list.find((d) => String(d.id) === b.dataset.editD), { done: route })));
    bindZoom();
  }

  // ---------------- worker stock overview ----------------
  async function viewStock() {
    const q = query();
    const f = { worker_id: q.get('worker_id') || '', q: q.get('q') || '', from: q.get('from') || '', to: q.get('to') || '' };
    const data = await GET('/api/stock?' + new URLSearchParams(Object.entries(f).filter(([, v]) => v)));
    const byWorker = {};
    data.balances.forEach((b) => { (byWorker[b.worker_name] ||= { id: b.worker_id, rows: [] }).rows.push(b); });
    $('#view').innerHTML = `
      <div class="page-head">${menuBtn()}<h1 class="grow">Worker stock (IN / OUT)</h1><button class="btn" id="st-out">↩ Receive back (OUT)</button><button class="btn primary" id="st-in">➕ Give to worker (IN)</button></div>
      <div class="card"><div class="card-head"><h2>Material currently with workers</h2></div>
        ${Object.keys(byWorker).length ? `<div class="grid g3">${Object.entries(byWorker).map(([name, v]) => `<div class="item-card"><h3><a href="#/workers/${v.id}">${esc(name)}</a></h3>
          <table class="small"><tbody>${v.rows.map((r) => `<tr><td>${esc(r.material)}</td><td class="right mono" style="font-weight:700;color:${r.balance < 0 ? 'var(--danger)' : 'inherit'}">${Math.round(r.balance * 1000) / 1000} ${esc(r.unit)}</td></tr>`).join('')}</tbody></table></div>`).join('')}</div>` : '<div class="empty small">Nothing is with any worker right now</div>'}</div>
      <div class="card"><form class="filters" id="sfl">
        <div><label>Worker</label><select name="worker_id">${opts(state.meta.workers, f.worker_id, { blank: 'All workers' })}</select></div>
        <div class="search"><label>Search</label><input name="q" value="${esc(f.q)}" placeholder="Material or design no"></div>
        <div><label>From</label><input type="date" name="from" value="${esc(f.from)}"></div>
        <div><label>To</label><input type="date" name="to" value="${esc(f.to)}"></div>
        <div><button class="btn">Filter</button></div></form>
        ${stockLedgerHtml(data.entries, { showWorker: true, canEdit: isAdmin() })}</div>`;
    const fl = $('#sfl');
    fl.addEventListener('submit', (e) => { e.preventDefault(); location.hash = '#/stock?' + new URLSearchParams(Object.entries(formData(fl)).filter(([, v]) => v)); });
    fl.worker_id.addEventListener('change', () => fl.requestSubmit());
    $('#st-in').addEventListener('click', () => stockModal({ workerId: f.worker_id || null, direction: 'given', done: route }));
    $('#st-out').addEventListener('click', () => stockModal({ workerId: f.worker_id || null, direction: 'returned', done: route }));
    $$('[data-del-stock]').forEach((b) => b.addEventListener('click', async () => {
      if (!(await confirmBox('Delete this stock entry?', { okText: 'Delete', danger: true }))) return;
      try { await DEL(`/api/stock/${b.dataset.delStock}`); toast('Entry deleted'); route(); } catch (e) { fail(e); }
    }));
  }

  // ---------------- admin: Google Sheets ----------------
  async function adminGsheets(el) {
    const g = await GET('/api/settings/gsheets');
    el.innerHTML = `<div class="grid g2">
      <div class="card"><div class="card-head"><h2>Worker Google Sheets</h2></div>
        <p class="small">Each worker with a Gmail gets their own Google Sheet (stock balance, stock ledger, current work and designs), shared <b>view-only</b> with only them. It syncs automatically when the internet is on, and the software works normally when it's off.</p>
        <p class="small">One-time setup: follow <b>google-sheets/SETUP.md</b> in the Order Tracker folder (about 10 minutes, using the shop owner's Google account).</p>
        <form id="gf">
          <div class="field"><label>Web app URL</label><input name="url" value="${esc(g.url)}" placeholder="https://script.google.com/macros/s/…/exec"></div>
          <div class="field"><label>Secret key ${g.has_secret ? '(saved, leave blank to keep)' : ''}</label><input name="secret" type="password" autocomplete="off"></div>
          <label class="checkbox"><input type="checkbox" name="enabled" ${g.enabled ? 'checked' : ''}> Turn on automatic sync</label>
          <div class="btn-row" style="margin-top:12px"><button class="btn primary">Save & test</button><button type="button" class="btn" id="gsync" ${g.url ? '' : 'disabled'}>🔄 Sync now</button></div>
          <div class="msg small" id="gmsg" style="margin-top:8px"></div>
        </form>
        <div class="small muted" style="margin-top:8px">${g.last_sync ? 'Last sync: ' + new Date(g.last_sync).toLocaleString('en-IN') : 'Not synced yet'}${g.last_error ? `<div style="color:var(--danger)">${esc(g.last_error)}</div>` : ''}</div>
      </div>
      <div class="card"><div class="card-head"><h2>Workers</h2></div><table><thead><tr><th>Worker</th><th>Gmail</th><th>Sheet</th></tr></thead><tbody>
        ${g.workers.map((w) => `<tr><td><a href="#/workers/${w.id}">${esc(w.name)}</a></td><td class="small">${esc(w.email || '—')}</td><td class="small">${w.sheet_url ? `<a href="${esc(w.sheet_url)}" target="_blank" rel="noopener">Open</a>${w.sheet_dirty ? ' · pending' : ''}` : w.email ? 'not created yet' : '<span class="muted">add Gmail</span>'}${w.sheet_error ? `<div style="color:var(--danger)">${esc(w.sheet_error)}</div>` : ''}</td></tr>`).join('') || '<tr><td colspan="3" class="empty">No workers</td></tr>'}
      </tbody></table></div></div>`;
    const msg = $('#gmsg');
    $('#gf').addEventListener('submit', async (e) => {
      e.preventDefault();
      msg.textContent = 'Saving…'; msg.style.color = '';
      try {
        const r = await PUT('/api/settings/gsheets', formData(e.target));
        if (r.test) { msg.textContent = r.test.ok ? `✓ Connected to Google account ${r.test.account}` : `✗ ${r.test.error}`; msg.style.color = r.test.ok ? 'var(--ok)' : 'var(--danger)'; } else { msg.textContent = 'Saved'; }
        if (r.test?.ok) $('#gsync').disabled = false;
      } catch (err) { msg.textContent = err.message; msg.style.color = 'var(--danger)'; }
    });
    $('#gsync').addEventListener('click', async () => {
      msg.textContent = 'Syncing… this can take a minute'; msg.style.color = '';
      try {
        const r = await POST('/api/settings/gsheets/sync');
        toast(`Synced ${r.synced} worker sheet(s)${r.failed ? `, ${r.failed} failed` : ''}`, !!r.failed);
        route();
      } catch (err) { msg.textContent = err.message; msg.style.color = 'var(--danger)'; }
    });
  }

  // ---------------- printing helper (labels, invoices) ----------------
  function printHtml(html, { page = 'A4' } = {}) {
    let area = $('#print-area');
    if (!area) { area = document.createElement('div'); area.id = 'print-area'; document.body.appendChild(area); }
    area.innerHTML = html;
    let st = $('#print-page-style');
    if (!st) { st = document.createElement('style'); st.id = 'print-page-style'; document.head.appendChild(st); }
    st.textContent = `@page { size: ${page}; margin: ${page.startsWith('80mm') ? '3mm' : page.includes('mm') ? '0' : '10mm'}; }`;
    document.body.classList.add('printing');
    const imgs = $$('img', area);
    Promise.all(imgs.map((i) => (i.complete ? null : new Promise((r) => { i.onload = r; i.onerror = r; })))).then(() => {
      setTimeout(() => { window.print(); document.body.classList.remove('printing'); }, 50);
    });
  }

  // labels: [{ code, title, sub, price }]
  function printLabels(labels, size) {
    const [w, h] = String(size || '50x25').split('x').map(Number);
    const html = labels.map((l) => `<div class="blabel" style="width:${w}mm;height:${h}mm">
      <div class="l-title">${esc(l.title)}</div>${l.sub ? `<div class="l-sub">${esc(l.sub)}</div>` : ''}
      <div class="l-code">${Barcode.svg(l.code, { height: 40, module: 2, fontSize: 13 })}</div>
      ${l.price != null && l.price !== '' ? `<div class="l-price">${money(l.price)}</div>` : ''}</div>`).join('');
    printHtml(`<div class="labels">${html}</div>`, { page: `${w}mm ${h}mm` });
  }

  function labelCopiesModal(labels, size) {
    modal({
      title: `Print ${labels.length} barcode label${labels.length > 1 ? 's' : ''}`,
      body: `<p class="small muted">Use a barcode label printer (e.g. TSC, Zebra, Xprinter) with ${esc(size)} mm labels, or plain paper. Set the label size in Admin → Billing & GST.</p>
        <div class="field"><label>Copies of each label</label><input type="number" min="1" max="50" value="1" id="lc"></div>
        <div style="display:flex;gap:10px;flex-wrap:wrap">${labels.slice(0, 3).map((l) => `<div class="blabel preview">${esc(l.title)}<br>${Barcode.svg(l.code, { height: 34, module: 1.5 })}</div>`).join('')}</div>`,
      foot: '<button class="btn" data-close>Cancel</button><button class="btn primary" id="lp">🖨 Print</button>',
      onMount: (m, close) => {
        $('#lp', m).addEventListener('click', () => {
          const n = Math.max(1, Math.min(50, Number($('#lc', m).value) || 1));
          close();
          printLabels(labels.flatMap((l) => Array(n).fill(l)), size);
        });
      },
    });
  }

  const itemCode = (id) => `IT${String(id).padStart(6, '0')}`;
  async function billingSettingsCached() { state.billing = await GET('/api/billing/settings'); return state.billing; }

  // ---------------- billing (POS) screen ----------------
  async function viewBilling() {
    const S = await billingSettingsCached();
    const bill = { lines: [], customer_name: '', customer_phone: '', customer_gstin: '', discount: 0, interstate: false, received: '', payment_mode: 'Cash', deliver_items: true, orders: {} };
    const q = query();
    $('#view').innerHTML = `
      <div class="page-head">${menuBtn()}<h1 class="grow">Billing</h1><a class="btn" href="#/bills">🧾 All bills</a><a class="btn" href="#/products">🏷 Products & labels</a></div>
      <div class="pos">
        <div>
          <div class="card scan-card"><label>Scan barcode (or type item code / order no / product code and press Enter)</label>
            <div class="row"><input id="scan" autocomplete="off" placeholder="▌▌▌ Scan here…" autofocus><button class="btn" id="scan-go">Add</button><button class="btn" id="add-custom">➕ Custom line</button></div>
            <div class="small muted" id="scan-msg" style="margin-top:6px">Order item labels (IT000123), order numbers (${esc(state.me.store.order_prefix || 'ORD')}-0001) and product barcodes all work.</div></div>
          <div class="card"><div class="table-wrap"><table class="bill-table"><thead><tr><th>#</th><th>Item</th><th style="width:80px">Qty</th><th style="width:110px">Rate ₹</th><th style="width:80px">GST %</th><th class="right">Amount</th><th></th></tr></thead><tbody id="lines"></tbody></table></div>
            <div id="no-lines" class="empty">Scan an item to start the bill</div></div>
        </div>
        <div>
          <div class="card"><h2 style="margin-bottom:10px">Customer</h2>
            <div class="field"><label>Name</label><input id="c-name"></div>
            <div class="form-grid"><div class="field"><label>Phone</label><input id="c-phone"></div><div class="field"><label>Customer GSTIN (B2B)</label><input id="c-gstin" maxlength="15"></div></div>
            ${S.gst_mode !== 'none' ? '<label class="checkbox"><input type="checkbox" id="c-inter"> Other state (IGST)</label>' : ''}
          </div>
          <div class="card"><div id="totals"></div>
            <div class="form-grid" style="margin-top:10px"><div class="field"><label>Discount ₹</label><input type="number" min="0" step="0.01" id="b-disc" value="0"></div>
              <div class="field"><label>Payment mode</label><select id="b-mode">${opts(PAY_MODES, 'Cash')}</select></div></div>
            <div class="field"><label>Amount received now ₹</label><input type="number" min="0" step="0.01" id="b-recv" style="font-size:1.2rem;font-weight:700"></div>
            <div id="change" class="small" style="margin:-4px 0 8px"></div>
            <label class="checkbox" id="deliver-wrap" style="display:none"><input type="checkbox" id="b-deliver" checked> Mark order items as delivered</label>
            <div class="field" style="margin-top:8px"><label>Notes</label><input id="b-notes"></div>
            <button class="btn primary" id="save-bill" style="width:100%;font-size:1.05rem;padding:12px">💾 Save & print bill</button>
          </div>
        </div>
      </div>`;
    const scan = $('#scan');
    const msg = (t, err) => { $('#scan-msg').textContent = t; $('#scan-msg').style.color = err ? 'var(--danger)' : 'var(--ok)'; };
    const calc = () => BillingCalc.compute(bill.lines, { gst_mode: S.gst_mode, discount: bill.discount, interstate: bill.interstate });
    const advanceFor = (c) => {
      // advance already paid on scanned orders (server makes the final adjustment)
      let adv = 0;
      Object.values(bill.orders).forEach((o) => {
        const linesTotal = c.lines.filter((l) => l.order_id === o.id).reduce((s, l) => s + l.taxable + l.tax, 0);
        adv += Math.min(o.paid, linesTotal);
      });
      return BillingCalc.r2(adv);
    };
    function render() {
      const c = calc();
      $('#no-lines').style.display = bill.lines.length ? 'none' : '';
      $('#lines').innerHTML = c.lines.map((l, i) => `<tr>
        <td>${i + 1}</td><td><b>${esc(l.description)}</b><div class="small muted">${esc(l.barcode || '')}${l.order_no ? ` · ${esc(l.order_no)}` : ''}${l.status && l.status !== 'ready' && l.kind === 'order_item' ? ` · <span style="color:var(--warn)">${esc(statusLabel[l.status] || l.status)}</span>` : ''}</div></td>
        <td><input type="number" min="0.001" step="any" value="${l.qty}" data-f="qty" data-i="${i}" ${l.kind === 'order_item' ? 'readonly' : ''}></td>
        <td><input type="number" min="0" step="0.01" value="${l.rate}" data-f="rate" data-i="${i}"></td>
        <td><input type="number" min="0" max="28" step="0.01" value="${l.gst_rate}" data-f="gst_rate" data-i="${i}" ${S.gst_mode === 'none' ? 'disabled' : ''}></td>
        <td class="right money">${money(l.amount)}</td><td><button class="btn ghost sm" data-rm="${i}">✕</button></td></tr>`).join('');
      const adv = advanceFor(c);
      const payable = BillingCalc.r2(c.total - adv);
      $('#totals').innerHTML = `<div class="sum-box">
        <span>Items total</span><span class="right money">${money(c.gross)}</span>
        ${c.discount ? `<span>Discount</span><span class="right money">− ${money(c.discount)}</span>` : ''}
        ${S.gst_mode !== 'none' ? `<span class="muted small">Taxable value</span><span class="right money muted small">${money(c.taxable)}</span>
          ${bill.interstate ? `<span class="muted small">IGST</span><span class="right money muted small">${money(c.igst)}</span>` : `<span class="muted small">CGST</span><span class="right money muted small">${money(c.cgst)}</span><span class="muted small">SGST</span><span class="right money muted small">${money(c.sgst)}</span>`}` : ''}
        ${c.round_off ? `<span class="muted small">Round off</span><span class="right money muted small">${money(c.round_off)}</span>` : ''}
        <span class="big">Bill total</span><span class="right money big">${money(c.total)}</span>
        ${adv ? `<span style="color:var(--ok)">Less advance already paid</span><span class="right money" style="color:var(--ok)">− ${money(adv)}</span><span class="big">To pay now</span><span class="right money big" style="color:var(--brand)">${money(payable)}</span>` : ''}
        </div>`;
      $('#b-recv').placeholder = String(payable);
      const recv = Number($('#b-recv').value || 0);
      $('#change').innerHTML = $('#b-recv').value === '' ? '' : recv > payable ? `Return change: <b>${money(recv - payable)}</b>` : recv < payable ? `<span style="color:var(--danger)">Pending after this bill: <b>${money(payable - recv)}</b></span>` : '<span style="color:var(--ok)">Fully paid ✓</span>';
      $('#deliver-wrap').style.display = bill.lines.some((l) => l.kind === 'order_item') ? '' : 'none';
      $$('#lines input').forEach((inp) => inp.addEventListener('change', () => { bill.lines[inp.dataset.i][inp.dataset.f] = Number(inp.value) || 0; render(); }));
      $$('#lines [data-rm]').forEach((b) => b.addEventListener('click', () => { bill.lines.splice(Number(b.dataset.rm), 1); render(); scan.focus(); }));
    }
    function addLine(line) {
      if (line.already_billed) return msg(`Already billed in ${line.already_billed}`, true);
      if (line.kind === 'order_item' && bill.lines.some((l) => l.kind === 'order_item' && l.ref_id === line.ref_id)) return msg('That item is already on this bill', true);
      const same = line.kind === 'product' && bill.lines.find((l) => l.kind === 'product' && l.ref_id === line.ref_id);
      if (same) same.qty += 1; else bill.lines.push({ ...line });
      if (line.customer_name && !$('#c-name').value) $('#c-name').value = line.customer_name;
      if (line.customer_phone && !$('#c-phone').value) $('#c-phone').value = line.customer_phone;
      msg(`Added: ${line.description}`);
      render();
    }
    async function lookup(code) {
      code = code.trim();
      if (!code) return;
      try {
        const r = await GET(`/api/billing/lookup?code=${encodeURIComponent(code)}`);
        if (r.kind === 'order') {
          if (!r.lines.length) return msg(`All items of ${r.order.order_no} are already delivered`, true);
          bill.orders[r.order.id] = r.order;
          if (!$('#c-name').value) $('#c-name').value = r.order.customer_name;
          if (!$('#c-phone').value) $('#c-phone').value = r.order.customer_phone || '';
          r.lines.forEach((l) => { if (!l.already_billed) addLine(l); });
        } else {
          if (r.line.kind === 'order_item' && !bill.orders[r.line.order_id]) {
            const o = await GET(`/api/billing/order/${r.line.order_id}`);
            bill.orders[r.line.order_id] = o.order;
          }
          addLine(r.line);
        }
      } catch (e) { msg(e.message, true); try { new Audio('data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=').play(); } catch { /* */ } }
    }
    scan.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); const v = scan.value; scan.value = ''; lookup(v); } });
    $('#scan-go').addEventListener('click', () => { const v = scan.value; scan.value = ''; lookup(v); scan.focus(); });
    $('#add-custom').addEventListener('click', () => {
      bill.lines.push({ kind: 'custom', description: 'Custom item', qty: 1, rate: 0, gst_rate: BillingCalc.defaultRate(S, 0), hsn: S.hsn_default || '' });
      render();
      const inputs = $$('#lines tr:last-child input'); if (inputs[1]) inputs[1].focus();
      modal({ title: 'Custom line', body: '<div class="field"><label>Description</label><input id="cl-d" value="Custom item"></div>', foot: '<button class="btn primary" id="cl-ok">OK</button>',
        onMount: (m, close) => { const ok = () => { bill.lines[bill.lines.length - 1].description = $('#cl-d', m).value || 'Custom item'; close(); render(); }; $('#cl-ok', m).onclick = ok; $('#cl-d', m).onkeydown = (e) => { if (e.key === 'Enter') ok(); }; } });
    });
    $('#b-disc').addEventListener('input', () => { bill.discount = Number($('#b-disc').value) || 0; render(); });
    $('#b-recv').addEventListener('input', render);
    $('#c-inter')?.addEventListener('change', () => { bill.interstate = $('#c-inter').checked; render(); });
    $('#save-bill').addEventListener('click', async () => {
      if (!bill.lines.length) return toast('Add items to the bill first', true);
      const notReady = bill.lines.filter((l) => l.kind === 'order_item' && l.status === 'in_production');
      if (notReady.length && $('#b-deliver').checked && !(await confirmBox(`${notReady.length} item(s) are still in production. Bill and mark them delivered anyway?`))) return;
      const c = calc();
      const payable = BillingCalc.r2(c.total - advanceFor(c));
      const body = {
        customer_name: $('#c-name').value, customer_phone: $('#c-phone').value, customer_gstin: $('#c-gstin').value,
        interstate: bill.interstate, discount: bill.discount, payment_mode: $('#b-mode').value, notes: $('#b-notes').value,
        received: $('#b-recv').value === '' ? payable : Math.min(Number($('#b-recv').value), payable),
        deliver_items: $('#b-deliver').checked,
        lines: bill.lines.map((l) => ({ kind: l.kind, ref_id: l.ref_id, qty: l.qty, rate: l.rate, gst_rate: l.gst_rate, description: l.description, hsn: l.hsn, barcode: l.barcode })),
      };
      const btn = $('#save-bill'); btn.disabled = true;
      try {
        const saved = await POST('/api/bills', body);
        toast(`Bill ${saved.bill_no} saved`);
        printInvoice(saved);
        location.hash = `#/bills/${saved.id}`;
      } catch (e) { fail(e); btn.disabled = false; }
    });
    render();
    scan.focus();
    // keep the scanner input focused when clicking empty space
    $('.pos').addEventListener('click', (e) => { if (!e.target.closest('input,select,button,textarea,a')) scan.focus(); });
    if (q.get('order')) {
      const o = await GET(`/api/billing/order/${q.get('order')}`);
      lookup(o.order.order_no);
    }
  }

  // ---------------- invoice ----------------
  function invoiceHtml(b, { thermal = false } = {}) {
    const S = b.settings; const st = b.store;
    const gst = b.gst_mode !== 'none';
    const lines = b.lines.map((l, i) => thermal
      ? `<tr><td colspan="3">${esc(l.description)}</td></tr><tr><td>${l.qty} × ${money(l.rate)}${gst ? ` <small>@${l.gst_rate}%</small>` : ''}</td><td></td><td class="right">${money(l.amount)}</td></tr>`
      : `<tr><td>${i + 1}</td><td>${esc(l.description)}${l.order_no ? `<div class="small">${esc(l.order_no)} · ${esc(l.barcode)}</div>` : l.barcode ? `<div class="small">${esc(l.barcode)}</div>` : ''}</td>${gst ? `<td>${esc(l.hsn || '')}</td>` : ''}<td class="right">${l.qty}</td><td class="right">${money(l.rate)}</td>${gst ? `<td class="right">${l.gst_rate}%</td><td class="right">${money(l.taxable)}</td><td class="right">${money(l.tax)}</td>` : ''}<td class="right">${money(l.amount)}</td></tr>`).join('');
    const totals = `
      <tr><td>Items total</td><td class="right">${money(b.gross)}</td></tr>
      ${b.discount ? `<tr><td>Discount</td><td class="right">− ${money(b.discount)}</td></tr>` : ''}
      ${gst ? `<tr><td>Taxable value</td><td class="right">${money(b.taxable)}</td></tr>${b.interstate ? `<tr><td>IGST</td><td class="right">${money(b.igst)}</td></tr>` : `<tr><td>CGST</td><td class="right">${money(b.cgst)}</td></tr><tr><td>SGST</td><td class="right">${money(b.sgst)}</td></tr>`}` : ''}
      ${b.round_off ? `<tr><td>Round off</td><td class="right">${money(b.round_off)}</td></tr>` : ''}
      <tr class="grand"><td>Total</td><td class="right">${money(b.total)}</td></tr>
      ${b.advance_adjusted ? `<tr><td>Less advance paid earlier</td><td class="right">− ${money(b.advance_adjusted)}</td></tr><tr class="grand"><td>Payable</td><td class="right">${money(b.payable_now)}</td></tr>` : ''}
      <tr><td>Received (${esc(b.payment_mode)})</td><td class="right">${money(b.received)}</td></tr>
      ${b.balance > 0 ? `<tr><td><b>Balance due</b></td><td class="right"><b>${money(b.balance)}</b></td></tr>` : ''}`;
    return `<div class="invoice ${thermal ? 'thermal' : ''}">
      ${b.status === 'cancelled' ? '<div class="stamp">CANCELLED</div>' : ''}
      <div class="inv-head"><div><h1>${esc(st.name)}</h1>${st.address ? `<div>${esc(st.address)}</div>` : ''}${st.phone ? `<div>📞 ${esc(st.phone)}</div>` : ''}${S.gstin ? `<div>GSTIN: <b>${esc(S.gstin)}</b></div>` : ''}${S.state_name ? `<div>State: ${esc(S.state_name)}</div>` : ''}</div>
        <div class="inv-meta"><h2>${gst && S.gstin ? 'TAX INVOICE' : 'BILL / CASH MEMO'}</h2><div>No: <b>${esc(b.bill_no)}</b></div><div>Date: ${fmtDate(b.bill_date)}</div></div></div>
      <div class="inv-cust">Bill to: <b>${esc(b.customer_name || 'Walk-in customer')}</b>${b.customer_phone ? ` · ${esc(b.customer_phone)}` : ''}${b.customer_gstin ? ` · GSTIN ${esc(b.customer_gstin)}` : ''}</div>
      <table class="inv-lines">${thermal ? '' : `<thead><tr><th>#</th><th>Item</th>${gst ? '<th>HSN</th>' : ''}<th class="right">Qty</th><th class="right">Rate</th>${gst ? '<th class="right">GST</th><th class="right">Taxable</th><th class="right">Tax</th>' : ''}<th class="right">Amount</th></tr></thead>`}<tbody>${lines}</tbody></table>
      <div class="inv-foot"><div class="inv-code">${Barcode.svg(b.bill_no, { height: 44, module: 2, fontSize: 12 })}${gst && b.gst_mode === 'inclusive' ? '<div class="small">Prices include GST</div>' : ''}</div><table class="inv-totals">${totals}</table></div>
      ${S.invoice_footer ? `<div class="inv-thanks">${esc(S.invoice_footer)}</div>` : ''}
      <div class="small" style="text-align:center;margin-top:6px">Computer generated bill</div></div>`;
  }
  function printInvoice(b, thermal) {
    const t = thermal ?? (localStorage.getItem('invoiceFormat') === 'thermal');
    printHtml(invoiceHtml(b, { thermal: t }), { page: t ? '80mm 297mm' : 'A4' });
  }

  async function viewBill(id) {
    const b = await GET(`/api/bills/${id}`);
    const thermal = localStorage.getItem('invoiceFormat') === 'thermal';
    $('#view').innerHTML = `
      <div class="page-head">${menuBtn()}<a href="#/bills" class="btn sm ghost">← Bills</a><h1 class="grow">Bill ${esc(b.bill_no)} ${b.status === 'cancelled' ? badge('cancelled', 'Cancelled') : ''}</h1>
        <select id="fmt" style="width:auto">${opts([{ id: 'a4', name: 'A4 invoice' }, { id: 'thermal', name: '80mm thermal receipt' }], thermal ? 'thermal' : 'a4')}</select>
        <button class="btn primary" id="print">🖨 Print</button>
        ${isAdmin() && b.status !== 'cancelled' ? '<button class="btn danger" id="cancel">Cancel bill</button>' : ''}
        <a class="btn" href="#/billing">➕ New bill</a></div>
      <div class="card" style="max-width:900px">${invoiceHtml(b, { thermal })}</div>
      ${[...new Set(b.lines.filter((l) => l.order_id).map((l) => l.order_id))].map((oid) => `<a class="btn sm" href="#/orders/${oid}" style="margin-top:10px">Open order ${esc(b.lines.find((l) => l.order_id === oid).order_no)}</a>`).join(' ')}`;
    $('#fmt').addEventListener('change', () => { localStorage.setItem('invoiceFormat', $('#fmt').value); route(); });
    $('#print').addEventListener('click', () => printInvoice(b));
    $('#cancel')?.addEventListener('click', async () => {
      if (!(await confirmBox(`Cancel bill ${b.bill_no}? Payments recorded by this bill are removed from the orders and product stock is put back.`, { okText: 'Cancel bill', danger: true }))) return;
      try { await POST(`/api/bills/${b.id}/cancel`); toast('Bill cancelled'); route(); } catch (e) { fail(e); }
    });
  }

  async function viewBills() {
    const q = query(); const t = todayStr();
    const f = { q: q.get('q') || '', from: q.get('from') ?? t.slice(0, 8) + '01', to: q.get('to') ?? t };
    const d = await GET('/api/bills?' + new URLSearchParams(Object.entries(f).filter(([, v]) => v)));
    const s = d.summary;
    $('#view').innerHTML = `
      <div class="page-head">${menuBtn()}<h1 class="grow">Bills</h1><a class="btn primary" href="#/billing">➕ New bill</a></div>
      <div class="card"><form class="filters" id="bf2">
        <div class="search"><label>Search</label><input name="q" value="${esc(f.q)}" placeholder="Bill no, customer, phone, order no, barcode"></div>
        <div><label>From</label><input type="date" name="from" value="${esc(f.from)}"></div><div><label>To</label><input type="date" name="to" value="${esc(f.to)}"></div>
        <div><button class="btn">Filter</button></div></form></div>
      <div class="stats" style="margin-top:16px">
        <div class="stat"><div class="label">Bills</div><div class="value">${s.bills}</div></div>
        <div class="stat"><div class="label">Sales (bill total)</div><div class="value" style="font-size:1.35rem">${money(s.total)}</div></div>
        <div class="stat"><div class="label">Taxable value</div><div class="value" style="font-size:1.35rem">${money(s.taxable)}</div></div>
        <div class="stat"><div class="label">GST collected</div><div class="value" style="font-size:1.35rem">${money(s.cgst + s.sgst + s.igst)}</div><div class="small muted">CGST ${money(s.cgst)} · SGST ${money(s.sgst)} · IGST ${money(s.igst)}</div></div>
        <div class="stat"><div class="label">Received at counter</div><div class="value" style="font-size:1.35rem">${money(s.received)}</div></div>
      </div>
      <div class="card">${d.list.length ? `<div class="table-wrap"><table><thead><tr><th>Bill no</th><th>Date</th><th>Customer</th><th class="right">Items</th><th class="right">Total</th><th class="right">Received</th><th>Mode</th><th>Status</th></tr></thead><tbody>
        ${d.list.map((b) => `<tr class="click" data-go="#/bills/${b.id}"><td><b>${esc(b.bill_no)}</b></td><td>${fmtDate(b.bill_date)}</td><td>${esc(b.customer_name || 'Walk-in')}${b.customer_phone ? `<div class="small muted">${esc(b.customer_phone)}</div>` : ''}</td>
        <td class="right">${b.line_count}</td><td class="right money">${money(b.total)}</td><td class="right money">${money(b.received)}</td><td>${esc(b.payment_mode)}</td><td>${b.status === 'cancelled' ? badge('cancelled', 'Cancelled') : badge('done', 'OK')}</td></tr>`).join('')}
        </tbody></table></div>` : '<div class="empty">No bills in this period</div>'}</div>`;
    $('#bf2').addEventListener('submit', (e) => { e.preventDefault(); location.hash = '#/bills?' + new URLSearchParams(formData(e.target)); });
    bindGo();
  }

  // ---------------- products & labels ----------------
  async function viewProducts() {
    const S = await billingSettingsCached();
    const q = query().get('q') || '';
    const list = await GET('/api/products?all=1' + (q ? '&q=' + encodeURIComponent(q) : ''));
    $('#view').innerHTML = `
      <div class="page-head">${menuBtn()}<h1 class="grow">Products & barcode labels</h1><button class="btn" id="lbl-sel">🏷 Print labels for selected</button><button class="btn primary" id="add-p">➕ Add product</button></div>
      <p class="small muted" style="margin-top:-8px">Ready items sold at the counter (dupattas, ready sarees, accessories…). Custom orders don't need to be added here: each order item already has its own barcode (Order page → 🏷 Labels).</p>
      <div class="card"><form class="filters" id="pf2"><div class="search"><label>Search</label><input name="q" value="${esc(q)}" placeholder="Name, barcode or category"></div><div><button class="btn">Search</button></div></form>
      ${list.length ? `<div class="table-wrap"><table><thead><tr><th><input type="checkbox" id="sel-all"></th><th>Barcode</th><th>Name</th><th>Category</th><th class="right">Price</th><th class="right">GST</th><th class="right">In stock</th><th></th></tr></thead><tbody>
        ${list.map((p) => `<tr style="${p.active ? '' : 'opacity:.5'}"><td><input type="checkbox" data-sel="${p.id}"></td><td class="mono">${esc(p.barcode)}</td><td><b>${esc(p.name)}</b>${p.active ? '' : ' ' + badge('cancelled', 'Removed')}</td><td>${esc(p.category)}</td>
        <td class="right money">${money(p.price)}</td><td class="right">${p.gst_rate == null ? `<span class="muted">auto (${BillingCalc.defaultRate(S, p.price)}%)</span>` : p.gst_rate + '%'}</td>
        <td class="right" style="color:${p.stock_qty <= 0 ? 'var(--danger)' : 'inherit'}">${p.stock_qty}</td>
        <td class="right nowrap"><button class="btn sm" data-lbl="${p.id}">🏷</button> <button class="btn sm" data-edit-p="${p.id}">Edit</button></td></tr>`).join('')}
        </tbody></table></div>` : '<div class="empty">No products yet</div>'}</div>`;
    const lbl = (p) => ({ code: p.barcode, title: p.name, sub: p.category, price: p.price });
    $('#pf2').addEventListener('submit', (e) => { e.preventDefault(); location.hash = '#/products?q=' + encodeURIComponent(e.target.q.value); });
    $('#sel-all')?.addEventListener('change', (e) => $$('[data-sel]').forEach((c) => { c.checked = e.target.checked; }));
    $('#lbl-sel').addEventListener('click', () => {
      const ids = $$('[data-sel]').filter((c) => c.checked).map((c) => c.dataset.sel);
      if (!ids.length) return toast('Tick the products to print labels for', true);
      labelCopiesModal(list.filter((p) => ids.includes(String(p.id))).map(lbl), S.label_size);
    });
    $$('[data-lbl]').forEach((b) => b.addEventListener('click', () => labelCopiesModal([lbl(list.find((p) => String(p.id) === b.dataset.lbl))], S.label_size)));
    $('#add-p').addEventListener('click', () => productModal(null));
    $$('[data-edit-p]').forEach((b) => b.addEventListener('click', () => productModal(list.find((p) => String(p.id) === b.dataset.editP))));
  }

  function productModal(p) {
    modal({
      title: p ? `Edit ${p.name}` : 'Add product',
      body: `<form id="prf"><div class="form-grid">
        <div class="field"><label>Name *</label><input name="name" value="${esc(p?.name || '')}" required></div>
        <div class="field"><label>Barcode (scan an existing one, or leave blank to create)</label><input name="barcode" value="${esc(p?.barcode || '')}"></div>
        <div class="field"><label>Category</label><input name="category" value="${esc(p?.category || '')}"></div>
        <div class="field"><label>Selling price ₹</label><input type="number" step="0.01" min="0" name="price" value="${esc(p?.price ?? '')}"></div>
        <div class="field"><label>GST % (blank = automatic)</label><input type="number" step="0.01" min="0" max="28" name="gst_rate" value="${esc(p?.gst_rate ?? '')}"></div>
        <div class="field"><label>HSN code</label><input name="hsn" value="${esc(p?.hsn || '')}"></div>
        <div class="field"><label>Stock quantity</label><input type="number" step="any" name="stock_qty" value="${esc(p?.stock_qty ?? 0)}"></div></div>
        ${p && isAdmin() ? `<label class="checkbox"><input type="checkbox" name="active" ${p.active ? 'checked' : ''}> Available for sale</label>` : ''}</form>`,
      foot: '<button class="btn" data-close>Cancel</button><button class="btn primary" id="prf-save">Save</button>',
      onMount: (m, close) => {
        $('#prf-save', m).addEventListener('click', async () => {
          try {
            const b = formData($('#prf', m));
            if (p) await PUT(`/api/products/${p.id}`, b); else await POST('/api/products', b);
            close(); toast('Product saved'); route();
          } catch (e) { fail(e); }
        });
      },
    });
  }

  // ---------------- admin: billing & GST ----------------
  async function adminBilling(el) {
    const S = await billingSettingsCached();
    el.innerHTML = `<div class="card" style="max-width:760px"><div class="card-head"><h2>Billing & GST</h2></div>
      <form id="bs"><div class="form-grid">
        <div class="field"><label>Shop GSTIN (blank if not registered)</label><input name="gstin" value="${esc(S.gstin)}" maxlength="15"></div>
        <div class="field"><label>State (for invoice)</label><input name="state_name" value="${esc(S.state_name)}" placeholder="e.g. Rajasthan (08)"></div>
        <div class="field"><label>Bill number prefix</label><input name="bill_prefix" value="${esc(S.bill_prefix)}" maxlength="10"></div>
        <div class="field"><label>Default HSN code</label><input name="hsn_default" value="${esc(S.hsn_default)}" placeholder="e.g. 6204 / 5407"></div>
        <div class="field"><label>Prices and GST</label><select name="gst_mode">${opts([{ id: 'inclusive', name: 'Prices include GST (usual for retail)' }, { id: 'exclusive', name: 'GST added on top of prices' }, { id: 'none', name: 'No GST on bills' }], S.gst_mode)}</select></div>
        <div class="field"><label>Default GST rate %</label><input type="number" step="0.01" name="default_rate" value="${S.default_rate}"></div>
      </div>
      <label class="checkbox"><input type="checkbox" name="slab_on" ${S.slab_on ? 'checked' : ''}> Use a higher rate for pieces priced above</label>
      <div class="form-grid" style="margin-top:6px"><div class="field"><label>Price limit per piece ₹</label><input type="number" name="slab_limit" value="${S.slab_limit}"></div><div class="field"><label>Higher GST rate %</label><input type="number" step="0.01" name="slab_high_rate" value="${S.slab_high_rate}"></div></div>
      <p class="small muted">Defaults follow the current apparel slabs (5% up to ₹2,500 per piece, 18% above). Please confirm the rates with your CA. You can also change the rate on any bill line.</p>
      <div class="form-grid"><div class="field"><label>Barcode label size (mm, width x height)</label><select name="label_size">${opts(['50x25', '38x25', '50x30', '75x50', '100x50'], S.label_size)}</select></div></div>
      <div class="field"><label>Invoice footer</label><input name="invoice_footer" value="${esc(S.invoice_footer)}"></div>
      <button class="btn primary">Save</button></form></div>`;
    $('#bs').addEventListener('submit', async (e) => {
      e.preventDefault();
      try { await PUT('/api/billing/settings', formData(e.target)); toast('Billing settings saved'); } catch (err) { fail(err); }
    });
  }

  // ---------------- expenses ----------------
  async function viewExpenses() {
    const q = query();
    const t = todayStr();
    const f = { from: q.get('from') ?? t.slice(0, 8) + '01', to: q.get('to') ?? t, category: q.get('category') || '', q: q.get('q') || '' };
    const data = await GET('/api/expenses?' + new URLSearchParams(Object.entries(f).filter(([, v]) => v)));
    const max = Math.max(1, ...data.by_category.map((c) => c.total));
    $('#view').innerHTML = `
      <div class="page-head">${menuBtn()}<h1 class="grow">Store expenses</h1><button class="btn primary" id="add-exp">➕ Add expense</button></div>
      <div class="card">
        <form class="filters" id="ef">
          <div><label>From</label><input type="date" name="from" value="${esc(f.from)}"></div>
          <div><label>To</label><input type="date" name="to" value="${esc(f.to)}"></div>
          <div><label>Category</label><select name="category">${opts(state.meta.expense_categories, f.category, { blank: 'All categories' })}</select></div>
          <div class="search"><label>Search</label><input name="q" value="${esc(f.q)}" placeholder="Description or paid to"></div>
          <div><button class="btn">Filter</button></div>
          <div class="btn-row"><button type="button" class="btn sm ghost" data-range="today">Today</button><button type="button" class="btn sm ghost" data-range="month">This month</button><button type="button" class="btn sm ghost" data-range="last">Last month</button><button type="button" class="btn sm ghost" data-range="year">This year</button></div>
        </form>
      </div>
      <div class="grid g3" style="margin-top:16px">
        <div class="stat"><div class="label">Total for period</div><div class="value">${money(data.total)}</div><div class="small muted">${data.list.length} entries</div></div>
        <div class="card" style="grid-column: span 2"><div class="card-head"><h3>By category</h3></div><div class="bars">
          ${data.by_category.map((c) => `<div class="bar-row"><span>${esc(c.category)}</span><div class="bar"><span style="width:${(c.total / max) * 100}%"></span></div><span class="right money">${money(c.total)}</span></div>`).join('') || '<div class="empty small">No expenses</div>'}
          ${data.by_mode.length ? `<div class="small muted" style="margin-top:6px">${data.by_mode.map((m) => `${esc(m.payment_mode)}: ${money(m.total)}`).join(' · ')}</div>` : ''}</div></div>
      </div>
      <div class="card" style="margin-top:16px">${data.list.length ? `<div class="table-wrap"><table><thead><tr><th>Date</th><th>Category</th><th>Description</th><th>Paid to</th><th>Mode</th><th class="right">Amount</th><th>By</th><th></th></tr></thead><tbody>
        ${data.list.map((e) => `<tr><td class="nowrap">${fmtDate(e.expense_date)}</td><td>${esc(e.category)}</td><td>${esc(e.description)}</td><td>${esc(e.worker_name || e.paid_to)}</td><td>${esc(e.payment_mode)}</td>
        <td class="right money">${money(e.amount)}</td><td class="small muted">${esc(e.created_by_name || '')}</td>
        <td class="nowrap right">${isAdmin() ? `<button class="btn sm" data-edit-e="${e.id}">Edit</button> <button class="btn sm danger" data-del-e="${e.id}">✕</button>` : ''}</td></tr>`).join('')}
        </tbody><tfoot><tr><td colspan="5">Total</td><td class="right money">${money(data.total)}</td><td colspan="2"></td></tr></tfoot></table></div>` : '<div class="empty">No expenses in this period</div>'}
        ${!isAdmin() ? '<p class="small muted">Only an admin can edit or delete expenses.</p>' : ''}</div>`;
    const ef = $('#ef');
    ef.addEventListener('submit', (e) => { e.preventDefault(); location.hash = '#/expenses?' + new URLSearchParams(formData(ef)); });
    ef.category.addEventListener('change', () => ef.requestSubmit());
    $$('[data-range]').forEach((b) => b.addEventListener('click', () => {
      const d = new Date(); const y = d.getFullYear(); const m = d.getMonth();
      const iso = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
      const r = { today: [t, t], month: [iso(new Date(y, m, 1)), t], last: [iso(new Date(y, m - 1, 1)), iso(new Date(y, m, 0))], year: [`${y}-01-01`, t] }[b.dataset.range];
      ef.from.value = r[0]; ef.to.value = r[1]; ef.requestSubmit();
    }));
    $('#add-exp').addEventListener('click', () => expenseModal(null));
    $$('[data-edit-e]').forEach((b) => b.addEventListener('click', () => expenseModal(data.list.find((e) => String(e.id) === b.dataset.editE))));
    $$('[data-del-e]').forEach((b) => b.addEventListener('click', async () => {
      if (!(await confirmBox('Delete this expense?', { okText: 'Delete', danger: true }))) return;
      try { await DEL(`/api/expenses/${b.dataset.delE}`); toast('Expense deleted'); route(); } catch (e) { fail(e); }
    }));
  }

  function expenseModal(e) {
    modal({
      title: e ? 'Edit expense' : 'Add expense',
      body: `<form id="xf"><div class="form-grid">
        <div class="field"><label>Date</label><input type="date" name="expense_date" value="${esc(e?.expense_date || todayStr())}"></div>
        <div class="field"><label>Amount (₹) *</label><input type="number" step="0.01" min="0" name="amount" value="${esc(e?.amount ?? '')}" required></div>
        <div class="field"><label>Category *</label><input name="category" list="cat-list" value="${esc(e?.category || '')}" required placeholder="Pick or type new"><datalist id="cat-list">${state.meta.expense_categories.map((c) => `<option value="${esc(c)}">`).join('')}</datalist></div>
        <div class="field"><label>Payment mode</label><select name="payment_mode">${opts(PAY_MODES, e?.payment_mode || 'Cash')}</select></div>
        <div class="field"><label>Paid to</label><input name="paid_to" value="${esc(e?.paid_to || '')}"></div>
        <div class="field"><label>Worker (if worker payment)</label><select name="worker_id">${opts(state.meta.workers, e?.worker_id, { blank: '— none —' })}</select></div></div>
        <div class="field"><label>Description</label><textarea name="description">${esc(e?.description || '')}</textarea></div></form>`,
      foot: '<button class="btn" data-close>Cancel</button><button class="btn primary" id="xf-save">Save</button>',
      onMount: (m, close) => {
        $('#xf-save', m).addEventListener('click', async () => {
          try {
            const body = formData($('#xf', m));
            if (e) await PUT(`/api/expenses/${e.id}`, body); else await POST('/api/expenses', body);
            close(); toast('Expense saved'); await loadMeta(); route();
          } catch (err) { fail(err); }
        });
      },
    });
  }

  // ---------------- admin ----------------
  async function viewAdmin(tab) {
    if (!isAdmin()) throw new Error('Admin access required');
    const tabs = [['users', 'Users & access'], ['flows', 'Stage flows'], ['stores', 'Stores'], ['categories', 'Expense categories'], ['billing', 'Billing & GST'], ['gsheets', 'Google Sheets'], ['activity', 'Activity log'], ['backup', 'Backup']];
    $('#view').innerHTML = `<div class="page-head">${menuBtn()}<h1 class="grow">Admin</h1></div>
      <div class="tabs">${tabs.map(([k, l]) => `<a href="#/admin/${k}" class="${k === tab ? 'active' : ''}">${l}</a>`).join('')}</div><div id="admin-body"></div>`;
    const body = $('#admin-body');
    const fns = { users: adminUsers, flows: adminFlows, stores: adminStores, categories: adminCategories, gsheets: adminGsheets, billing: adminBilling, activity: adminActivity, backup: adminBackup };
    await (fns[tab] || adminUsers)(body);
  }

  async function adminUsers(el) {
    const [users, stores] = await Promise.all([GET('/api/users'), GET('/api/stores')]);
    el.innerHTML = `<div class="card"><div class="card-head"><h2 class="grow">Users</h2><button class="btn primary" id="add-u">➕ Add user</button></div>
      <p class="small muted" style="margin-top:-6px"><b>Admin</b>: full access (users, workers, stage flows, delete, edit expenses, backup). <b>Staff</b>: create & update orders, move stages, record payments and add expenses. <b>Worker</b>: sees only their own current work, designs and stock (no prices, no other workers).</p>
      <div class="table-wrap"><table><thead><tr><th>Name</th><th>Username</th><th>Role</th><th>Store</th><th>Status</th><th></th></tr></thead><tbody>
      ${users.map((u) => `<tr><td><b>${esc(u.full_name)}</b></td><td>${esc(u.username)}</td><td>${badge(u.role === 'admin' ? 'admin' : u.role === 'worker' ? 'delivered' : 'pending', u.role)}${u.all_stores ? ' <span class="small muted">all stores</span>' : ''}${u.worker_name ? ` <span class="small muted">(${esc(u.worker_name)})</span>` : ''}</td>
      <td>${esc(u.store_name || '')}</td><td>${u.active ? badge('done', 'Active') : badge('cancelled', 'Disabled')}</td><td class="right"><button class="btn sm" data-edit-u="${u.id}">Edit</button></td></tr>`).join('')}
      </tbody></table></div></div>`;
    const form = (u) => modal({
      title: u ? `Edit ${u.username}` : 'Add user',
      body: `<form id="uf"><div class="form-grid">
        <div class="field"><label>Full name *</label><input name="full_name" value="${esc(u?.full_name || '')}" required></div>
        <div class="field"><label>Username *</label><input name="username" value="${esc(u?.username || '')}" ${u ? 'disabled' : ''} required></div>
        <div class="field"><label>${u ? 'New password (leave blank to keep)' : 'Password *'}</label><input name="password" type="password" autocomplete="new-password"></div>
        <div class="field"><label>Role</label><select name="role">${opts([{ id: 'staff', name: 'Staff' }, { id: 'admin', name: 'Admin' }, { id: 'worker', name: 'Worker (sees only own work & stock)' }], u?.role || 'staff')}</select></div>
        <div class="field" data-worker-field><label>Which worker?</label><select name="worker_id">${opts(state.meta.workers, u?.worker_id, { blank: '— choose —' })}</select></div>
        <div class="field"><label>Store</label><select name="store_id">${opts(stores, u?.store_id || state.me.store.id)}</select></div></div>
        ${state.me.user.all_stores ? `<label class="checkbox"><input type="checkbox" name="all_stores" ${u?.all_stores ? 'checked' : ''}> Can see and switch between all stores (admins only)</label>` : ''}
        ${u ? `<label class="checkbox"><input type="checkbox" name="active" ${u.active ? 'checked' : ''}> Active (uncheck to block login)</label>` : ''}</form>`,
      foot: '<button class="btn" data-close>Cancel</button><button class="btn primary" id="uf-save">Save</button>',
      onMount: (m, close) => {
        const roleSel = $('[name=role]', m);
        const syncRole = () => { $('[data-worker-field]', m).style.display = roleSel.value === 'worker' ? '' : 'none'; };
        roleSel.addEventListener('change', syncRole); syncRole();
        $('#uf-save', m).addEventListener('click', async () => {
          try {
            const b = formData($('#uf', m));
            if (u) { if (!b.password) delete b.password; await PUT(`/api/users/${u.id}`, b); } else await POST('/api/users', b);
            close(); toast('User saved'); route();
          } catch (e) { fail(e); }
        });
      },
    });
    $('#add-u').addEventListener('click', () => form(null));
    $$('[data-edit-u]').forEach((b) => b.addEventListener('click', () => form(users.find((u) => String(u.id) === b.dataset.editU))));
  }

  async function adminFlows(el) {
    const types = await GET('/api/product-types');
    el.innerHTML = `<div class="card"><div class="card-head"><h2 class="grow">Product types & stage flows</h2><button class="btn primary" id="add-t">➕ Add product type</button></div>
      <p class="small muted" style="margin-top:-6px">Changing a flow applies to <b>new</b> items. Existing items keep the stages they were created with.</p>
      ${types.map((t) => `<div class="item-card"><div class="item-top"><h3>${esc(t.name)}</h3>${t.active ? '' : badge('cancelled', 'Hidden')}<span class="grow"></span><button class="btn sm" data-edit-t="${t.id}">Edit flow</button></div>
        <div class="pipe">${t.stages.map((s, i) => `${i ? '<div class="arrow">›</div>' : ''}<div class="p"><span>${i + 1}</span><b style="font-size:.95rem">${esc(s.name)}</b></div>`).join('')}</div></div>`).join('')}</div>`;
    const form = (t) => modal({
      title: t ? `Edit ${t.name}` : 'Add product type',
      body: `<form id="tf"><div class="field"><label>Name *</label><input name="name" value="${esc(t?.name || '')}" required placeholder="e.g. Lehenga"></div>
        <div class="field"><label>Stages in order (one per line)</label><textarea name="stages" rows="8">${esc((t?.stages || []).map((s) => s.name).join('\n'))}</textarea></div>
        ${t ? `<label class="checkbox"><input type="checkbox" name="active" ${t.active ? 'checked' : ''}> Available for new items</label>` : ''}</form>`,
      foot: '<button class="btn" data-close>Cancel</button><button class="btn primary" id="tf-save">Save</button>',
      onMount: (m, close) => {
        $('#tf-save', m).addEventListener('click', async () => {
          const b = formData($('#tf', m));
          b.stages = b.stages.split('\n').map((s) => s.trim()).filter(Boolean);
          try {
            if (t) await PUT(`/api/product-types/${t.id}`, b); else await POST('/api/product-types', b);
            close(); toast('Saved'); await loadMeta(); route();
          } catch (e) { fail(e); }
        });
      },
    });
    $('#add-t').addEventListener('click', () => form(null));
    $$('[data-edit-t]').forEach((b) => b.addEventListener('click', () => form(types.find((t) => String(t.id) === b.dataset.editT))));
  }

  async function adminStores(el) {
    const stores = await GET('/api/stores');
    const canAdd = state.me.user.all_stores;
    el.innerHTML = `<div class="card"><div class="card-head"><h2 class="grow">Stores</h2>${canAdd ? '<button class="btn primary" id="add-s">➕ Add store</button>' : ''}</div>
      <p class="small muted" style="margin-top:-6px">Each store has its own orders, workers, stage flows and expenses. Admins with “all stores” access can switch store from the sidebar.</p>
      <table><thead><tr><th>Name</th><th>Order prefix</th><th>Phone</th><th>Address</th><th></th></tr></thead><tbody>
      ${stores.map((s) => `<tr><td><b>${esc(s.name)}</b>${s.id === state.me.store.id ? ' <span class="small muted">(current)</span>' : ''}</td><td>${esc(s.order_prefix)}</td><td>${esc(s.phone)}</td><td>${esc(s.address)}</td><td class="right"><button class="btn sm" data-edit-s="${s.id}">Edit</button></td></tr>`).join('')}
      </tbody></table></div>`;
    const form = (s) => modal({
      title: s ? `Edit ${s.name}` : 'Add store',
      body: `<form id="sf2"><div class="form-grid">
        <div class="field"><label>Store name *</label><input name="name" value="${esc(s?.name || '')}" required></div>
        <div class="field"><label>Order no prefix</label><input name="order_prefix" value="${esc(s?.order_prefix || 'ORD')}" maxlength="10"></div>
        <div class="field"><label>Phone</label><input name="phone" value="${esc(s?.phone || '')}"></div></div>
        <div class="field"><label>Address</label><input name="address" value="${esc(s?.address || '')}"></div></form>`,
      foot: '<button class="btn" data-close>Cancel</button><button class="btn primary" id="sf2-save">Save</button>',
      onMount: (m, close) => {
        $('#sf2-save', m).addEventListener('click', async () => {
          try {
            const b = formData($('#sf2', m));
            if (s) await PUT(`/api/stores/${s.id}`, b); else await POST('/api/stores', b);
            close(); toast('Store saved'); await start(); location.hash = '#/admin/stores';
          } catch (e) { fail(e); }
        });
      },
    });
    $('#add-s')?.addEventListener('click', () => form(null));
    $$('[data-edit-s]').forEach((b) => b.addEventListener('click', () => form(stores.find((s) => String(s.id) === b.dataset.editS))));
  }

  async function adminCategories(el) {
    await loadMeta();
    el.innerHTML = `<div class="card" style="max-width:560px"><div class="card-head"><h2>Expense categories</h2></div>
      <form id="cf" class="btn-row" style="margin-bottom:12px"><input name="name" placeholder="New category" style="flex:1"><button class="btn primary">Add</button></form>
      <table><tbody>${state.meta.expense_categories.map((c) => `<tr><td>${esc(c)}</td><td class="right"><button class="btn sm danger" data-del-c="${esc(c)}">Remove</button></td></tr>`).join('')}</tbody></table>
      <p class="small muted">Removing a category does not change past expenses.</p></div>`;
    $('#cf').addEventListener('submit', async (e) => {
      e.preventDefault();
      try { await POST('/api/expense-categories', formData(e.target)); route(); } catch (err) { fail(err); }
    });
    $$('[data-del-c]').forEach((b) => b.addEventListener('click', async () => {
      try { await DEL(`/api/expense-categories/${encodeURIComponent(b.dataset.delC)}`); route(); } catch (err) { fail(err); }
    }));
  }

  async function adminActivity(el) {
    const list = await GET('/api/activity?limit=500');
    el.innerHTML = `<div class="card"><div class="card-head"><h2>Activity log (last 500)</h2></div>
      <div class="table-wrap"><table><thead><tr><th>When</th><th>User</th><th>What</th></tr></thead><tbody>
      ${list.map((a) => `<tr><td class="nowrap small">${fmtTime(a.created_at)}</td><td class="small">${esc(a.user_name || '')}</td><td>${a.order_id ? `<a href="#/orders/${a.order_id}">${esc(a.details)}</a>` : esc(a.details)}</td></tr>`).join('')}
      </tbody></table></div></div>`;
  }

  async function adminBackup(el) {
    el.innerHTML = `<div class="card" style="max-width:640px"><div class="card-head"><h2>Backup</h2></div>
      <p>All data is stored in one database file on the server PC. The server automatically keeps a daily copy (last 30 days) in the <code>data/backups</code> folder.</p>
      <p>Download a copy now and keep it on a pen drive or Google Drive regularly.</p>
      <a class="btn primary" href="/api/admin/backup">⬇ Download backup now</a></div>`;
  }

  // ---------------- account ----------------
  async function viewAccount() {
    const { user, store } = state.me;
    $('#view').innerHTML = `<div class="page-head">${menuBtn()}<h1>My account</h1></div>
      <div class="card" style="max-width:480px"><div class="kv" style="flex-direction:column;gap:4px;margin-bottom:14px"><span><b>Name</b>${esc(user.full_name)}</span><span><b>Username</b>${esc(user.username)}</span><span><b>Role</b>${esc(user.role)}</span><span><b>Store</b>${esc(store.name)}</span></div>
      <h3 style="margin-bottom:10px">Change password</h3>
      <form id="pw"><div class="field"><label>Current password</label><input type="password" name="current" required autocomplete="current-password"></div>
      <div class="field"><label>New password (min 6 characters)</label><input type="password" name="password" required autocomplete="new-password"></div>
      <button class="btn primary">Update password</button></form></div>`;
    $('#pw').addEventListener('submit', async (e) => {
      e.preventDefault();
      try { await POST('/api/me/password', formData(e.target)); e.target.reset(); toast('Password changed'); } catch (err) { fail(err); }
    });
  }

  // ---------------- boot ----------------
  async function start() {
    try {
      state.me = await GET('/api/me');
    } catch { return renderLogin(); }
    if (state.me.user.role !== 'worker') await loadMeta();
    renderShell();
    route();
  }

  window.addEventListener('hashchange', route);
  start();
})();
