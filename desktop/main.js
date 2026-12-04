// Desktop (Electron) wrapper for Order Tracker.
// "Main PC" mode runs the database + server inside the app; other PCs run in "connect" mode.
const { app, BrowserWindow, Tray, Menu, ipcMain, dialog, shell, nativeImage, Notification } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const dgram = require('node:dgram');
const http = require('node:http');

const APP_NAME = 'Order Tracker';
const DISCOVERY_PORT = 41234;
const DISCOVER_MSG = 'ORDERTRACKER_DISCOVER';
const HERE_MSG = 'ORDERTRACKER_HERE';

app.setName(APP_NAME);
if (process.platform === 'win32') app.setAppUserModelId('com.ordertracker.desktop');

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

const CONFIG_FILE = path.join(app.getPath('userData'), 'config.json');
const ICON = path.join(__dirname, 'icon.png');
let config = null;
let mainWin = null;
let tray = null;
let quitting = false;
let serverPort = 3000;
let discoverySocket = null;

function readConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch { return null; }
}
function writeConfig(c) {
  fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(c, null, 2));
}
const dataDir = () => path.join(app.getPath('documents'), 'Order Tracker Data');

// ---------- windows ----------
function createWindow(url, { show = true } = {}) {
  const win = new BrowserWindow({
    width: 1360, height: 860, minWidth: 900, minHeight: 600,
    title: APP_NAME, icon: ICON, show: false, autoHideMenuBar: false,
    backgroundColor: '#f6f4f1',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, spellcheck: false },
  });
  win.once('ready-to-show', () => { if (show) { win.show(); win.focus(); } });
  win.webContents.setWindowOpenHandler(({ url: u }) => { shell.openExternal(u); return { action: 'deny' }; });
  win.on('page-title-updated', (e) => e.preventDefault());
  win.loadURL(url);
  return win;
}

function showSetup() {
  mainWin = createWindow(`file://${path.join(__dirname, 'setup.html')}`);
  mainWin.setMenuBarVisibility(false);
  mainWin.setSize(820, 680);
  mainWin.center();
}

function appUrl() {
  return config.mode === 'server' ? `http://localhost:${serverPort}` : config.serverUrl;
}

function showApp({ hidden = false } = {}) {
  mainWin = createWindow(appUrl(), { show: !hidden });
  mainWin.webContents.on('did-fail-load', (_e, code, desc, url, isMain) => {
    if (!isMain || code === -3) return; // -3 = aborted (navigation), ignore
    mainWin.loadURL(`file://${path.join(__dirname, 'offline.html')}?url=${encodeURIComponent(appUrl())}&mode=${config.mode}`);
  });
  mainWin.on('close', (e) => {
    if (config.mode === 'server' && !quitting) {
      e.preventDefault();
      mainWin.hide();
      if (!config.trayHintShown && Notification.isSupported()) {
        new Notification({ title: APP_NAME, body: 'Still running in the background so other PCs can stay connected. Right-click the tray icon to quit.', icon: ICON }).show();
        config.trayHintShown = true; writeConfig(config);
      }
    }
  });
  buildMenu();
}

function openMain() {
  if (!mainWin || mainWin.isDestroyed()) return showApp();
  if (mainWin.isMinimized()) mainWin.restore();
  mainWin.show(); mainWin.focus();
}

// ---------- server mode ----------
async function startServer() {
  process.env.DATA_DIR = dataDir();
  serverPort = Number(config.port) || 3000;
  const server = require('../src/server');
  try {
    await server.start({ port: serverPort, host: '0.0.0.0', quiet: true });
  } catch (e) {
    const msg = e.code === 'EADDRINUSE'
      ? `Port ${serverPort} is already in use. Order Tracker may already be running on this PC, or another program is using this port.`
      : e.message;
    dialog.showErrorBox(APP_NAME, `Could not start the server.\n\n${msg}`);
    app.exit(1);
    return false;
  }
  startDiscoveryResponder();
  app.setLoginItemSettings({ openAtLogin: config.autoStart !== false, args: ['--hidden'] });
  return true;
}

function startDiscoveryResponder() {
  discoverySocket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  discoverySocket.on('message', (msg, rinfo) => {
    if (msg.toString() === DISCOVER_MSG) {
      const reply = Buffer.from(`${HERE_MSG}:${serverPort}:${require('node:os').hostname()}`);
      discoverySocket.send(reply, rinfo.port, rinfo.address);
    }
  });
  discoverySocket.on('error', () => { /* discovery is optional */ });
  discoverySocket.bind(DISCOVERY_PORT);
}

function lanAddresses() {
  return Object.values(require('node:os').networkInterfaces()).flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal).map((a) => a.address);
}

function broadcastAddresses() {
  const out = new Set(['255.255.255.255', '127.0.0.1']);
  Object.values(require('node:os').networkInterfaces()).flat().forEach((a) => {
    if (!a || a.family !== 'IPv4' || a.internal) return;
    const ip = a.address.split('.').map(Number);
    const mask = a.netmask.split('.').map(Number);
    out.add(ip.map((b, i) => (b | (~mask[i] & 255))).join('.'));
  });
  return [...out];
}

// ---------- client helpers ----------
function discover(timeoutMs = 2500) {
  return new Promise((resolve) => {
    const found = new Map();
    const sock = dgram.createSocket('udp4');
    sock.on('message', (msg, rinfo) => {
      const [tag, port, name] = msg.toString().split(':');
      if (tag !== HERE_MSG) return;
      const key = `${name}:${port}`;
      const prev = found.get(key);
      if (prev && rinfo.address === '127.0.0.1') return; // prefer the real network address
      found.set(key, { url: `http://${rinfo.address}:${port}`, name: name || rinfo.address, ip: rinfo.address });
    });
    sock.on('error', () => {});
    sock.bind(0, () => {
      sock.setBroadcast(true);
      const send = () => broadcastAddresses().forEach((b) => sock.send(DISCOVER_MSG, DISCOVERY_PORT, b, () => {}));
      send(); setTimeout(send, 700); setTimeout(send, 1500);
    });
    setTimeout(() => { try { sock.close(); } catch { /* */ } resolve([...found.values()]); }, timeoutMs);
  });
}

function normalizeUrl(input) {
  let s = String(input || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
  const u = new URL(s);
  if (!u.port && u.protocol === 'http:') u.port = '3000';
  return `${u.protocol}//${u.host}`;
}

function testServer(url) {
  return new Promise((resolve) => {
    let target;
    try { target = new URL('/api/me', normalizeUrl(url)); } catch { return resolve({ ok: false, error: 'Invalid address' }); }
    const req = http.get(target, { timeout: 4000 }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => {
        const ok = res.statusCode === 401 || res.statusCode === 200;
        resolve(ok && body.includes('"') ? { ok: true, url: normalizeUrl(url) } : { ok: false, error: 'Something answered at that address, but it is not Order Tracker' });
      });
    });
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, error: 'No answer. Check the address and that the main PC is on and running Order Tracker.' }); });
    req.on('error', (e) => resolve({ ok: false, error: e.code === 'ECONNREFUSED' ? 'Connection refused. Is Order Tracker running on the main PC?' : 'Could not reach that address' }));
  });
}

// ---------- IPC ----------
ipcMain.handle('setup:info', () => ({ lan: lanAddresses(), dataDir: dataDir(), version: app.getVersion() }));
ipcMain.handle('setup:discover', () => discover());
ipcMain.handle('setup:test', (_e, url) => testServer(url));
ipcMain.handle('setup:save', async (_e, c) => {
  const next = { mode: c.mode === 'server' ? 'server' : 'client', port: Number(c.port) || 3000, serverUrl: c.serverUrl ? normalizeUrl(c.serverUrl) : '', autoStart: c.autoStart !== false };
  writeConfig(next);
  app.relaunch(); app.exit(0);
});
ipcMain.handle('app:retry', () => { if (mainWin) mainWin.loadURL(appUrl()); });
ipcMain.handle('app:reconfigure', () => reconfigure());
ipcMain.handle('app:rediscover', async () => {
  const list = await discover();
  if (list.length) {
    config.serverUrl = list[0].url; writeConfig(config);
    mainWin.loadURL(appUrl());
    return { ok: true, url: list[0].url };
  }
  return { ok: false };
});

async function reconfigure() {
  const r = await dialog.showMessageBox(mainWin, {
    type: 'question', buttons: ['Cancel', 'Change setup'], defaultId: 1, cancelId: 0,
    message: 'Change how this PC is set up?',
    detail: 'You can switch between "Main PC" and "Connect to main PC". Your data is not deleted.',
  });
  if (r.response !== 1) return;
  const c = readConfig() || {};
  writeConfig({ ...c, mode: null });
  quitting = true;
  app.relaunch(); app.exit(0);
}

// ---------- menu & tray ----------
function showAddresses() {
  const addrs = lanAddresses();
  dialog.showMessageBox(mainWin, {
    type: 'info', title: 'Connect other PCs',
    message: 'Other PCs connect to this main PC',
    detail: `Install Order Tracker on the other PC, choose "Connect to main PC" and press "Find automatically".\n\nOr type one of these addresses:\n${addrs.map((a) => `   ${a}:${serverPort}`).join('\n') || '   (no network found)'}\n\nPhones and tablets can open the same address in a browser, for example http://${addrs[0] || 'IP'}:${serverPort}`,
  });
}

function buildMenu() {
  const isServer = config && config.mode === 'server';
  const template = [
    { label: 'File', submenu: [
      { label: 'Print…', accelerator: 'CmdOrCtrl+P', click: () => mainWin?.webContents.print() },
      { type: 'separator' },
      ...(isServer ? [{ label: 'Open data folder', click: () => shell.openPath(dataDir()) }, { label: 'Connect other PCs…', click: showAddresses }] : [
        { label: `Connected to ${config?.serverUrl || ''}`, enabled: false }]),
      { label: 'Change setup…', click: reconfigure },
      { type: 'separator' },
      { label: 'Quit', accelerator: 'CmdOrCtrl+Q', click: () => { quitting = true; app.quit(); } },
    ] },
    { label: 'View', submenu: [
      { label: 'Refresh', accelerator: 'F5', click: () => mainWin?.webContents.reload() },
      { type: 'separator' },
      { role: 'zoomIn', accelerator: 'CmdOrCtrl+=' }, { role: 'zoomOut' }, { role: 'resetZoom' },
      { type: 'separator' }, { role: 'togglefullscreen' },
      { label: 'Developer tools', accelerator: 'CmdOrCtrl+Shift+I', click: () => mainWin?.webContents.toggleDevTools() },
    ] },
    { label: 'Help', submenu: [
      { label: 'Google Sheets setup guide', click: () => shell.openPath(app.isPackaged ? path.join(process.resourcesPath, 'google-sheets') : path.join(__dirname, '..', 'google-sheets')) },
      { label: `About ${APP_NAME}`, click: () => dialog.showMessageBox(mainWin, { type: 'info', message: `${APP_NAME} ${app.getVersion()}`, detail: isServer ? `Main PC. Data folder:\n${dataDir()}` : `Connected to ${config.serverUrl}` }) },
    ] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createTray() {
  let img = nativeImage.createFromPath(ICON);
  if (!img.isEmpty()) img = img.resize({ width: 16, height: 16 });
  tray = new Tray(img);
  tray.setToolTip(`${APP_NAME} (main PC, running)`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Order Tracker', click: openMain },
    { label: 'Connect other PCs…', click: showAddresses },
    { label: 'Open data folder', click: () => shell.openPath(dataDir()) },
    { type: 'separator' },
    { label: 'Quit (other PCs will disconnect)', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('click', openMain);
  tray.on('double-click', openMain);
}

// ---------- startup ----------
app.on('second-instance', () => openMain());
app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', () => {
  if (!config || config.mode !== 'server') app.quit();
});

app.whenReady().then(async () => {
  config = readConfig();
  if (!config || !config.mode) return showSetup();
  if (config.mode === 'server') {
    if (!(await startServer())) return;
    createTray();
    showApp({ hidden: process.argv.includes('--hidden') });
  } else {
    showApp();
  }
});
