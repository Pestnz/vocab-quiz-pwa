// 入試解説ワークベンチ デスクトップ版の殻。
// PWA本体(../dist)を、app:// という専用の入り口から読み込む。本体のコードは基本的に変更しない。
const { app, BrowserWindow, protocol, net, shell, dialog, ipcMain, Tray, Menu, nativeImage } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');

const DIST = app.isPackaged ? path.join(process.resourcesPath, 'dist') : path.join(__dirname, '..', 'dist');
const ORIGIN = 'app://workbench';

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

function registerAppProtocol() {
  protocol.handle('app', (request) => {
    const url = new URL(request.url);
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    let file = path.normalize(path.join(DIST, rel));
    // dist の外は読ませない
    if (!file.startsWith(DIST + path.sep) && file !== DIST) return new Response('forbidden', { status: 403 });
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      // 拡張子のないパスだけ index.html に戻す(画面遷移用)。存在しない assets は 404
      if (path.extname(rel)) return new Response('not found', { status: 404 });
      file = path.join(DIST, 'index.html');
    }
    return net.fetch(pathToFileURL(file).toString());
  });
}

// ---- 最近開いたPDF(パスと名前だけをこの端末の userData に保存。PDFの中身は保存しない) ----
const RECENT_MAX = 15;
const recentFile = () => path.join(app.getPath('userData'), 'recent-pdfs.json');

function loadRecent() {
  try {
    const list = JSON.parse(fs.readFileSync(recentFile(), 'utf8'));
    return Array.isArray(list) ? list.filter((r) => r && typeof r.path === 'string') : [];
  } catch {
    return [];
  }
}

function addRecent(p) {
  const rest = loadRecent().filter((r) => r.path !== p);
  const next = [{ path: p, name: path.basename(p), openedAt: new Date().toISOString() }, ...rest].slice(0, RECENT_MAX);
  try {
    fs.writeFileSync(recentFile(), JSON.stringify(next));
  } catch {
    /* 履歴が書けなくても、PDFは開ける */
  }
  return next;
}

function readPdfFile(p) {
  if (!/\.pdf$/i.test(p)) throw new Error('PDFファイルではありません');
  const buf = fs.readFileSync(p);
  addRecent(p);
  return { name: path.basename(p), path: p, bytes: new Uint8Array(buf) };
}

function registerIpc() {
  ipcMain.handle('pdf:pick', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const last = loadRecent()[0];
    const r = await dialog.showOpenDialog(win, {
      title: 'PDFを開く',
      defaultPath: last ? path.dirname(last.path) : app.getPath('documents'),
      properties: ['openFile'],
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    });
    if (r.canceled || r.filePaths.length === 0) return null;
    return readPdfFile(r.filePaths[0]);
  });

  ipcMain.handle('pdf:recent', () => loadRecent().filter((r) => fs.existsSync(r.path)));

  ipcMain.handle('pdf:read', (_e, p) => {
    // 履歴にあるファイルだけ読む(画面側から任意のパスは読ませない)
    if (typeof p !== 'string' || !loadRecent().some((r) => r.path === p)) throw new Error('履歴にないファイルです');
    return readPdfFile(p);
  });

  // いま表示している印刷プレビューを、A4のPDFとして保存する(印刷用CSSがそのまま効く)
  ipcMain.handle('print:saveAsPdf', async (e, defaultName) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const safe = String(defaultName || '解説').replace(/[\\/:*?"<>|]/g, '_').slice(0, 80);
    const r = await dialog.showSaveDialog(win, {
      title: 'PDFとして保存',
      defaultPath: path.join(app.getPath('documents'), safe + '.pdf'),
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    });
    if (r.canceled || !r.filePath) return { saved: false };
    const data = await e.sender.printToPDF({ preferCSSPageSize: true, printBackground: true });
    fs.writeFileSync(r.filePath, data);
    return { saved: true, path: r.filePath };
  });
}

// ---- 手前に出し続ける、ポモドーロの小さな窓 ----
let miniWin = null;
const isMiniOpen = () => Boolean(miniWin && !miniWin.isDestroyed());

function broadcastMiniState() {
  const open = isMiniOpen();
  for (const w of BrowserWindow.getAllWindows()) {
    if (w !== miniWin && !w.isDestroyed()) w.webContents.send('mini:state', open);
  }
}

function openMiniWindow() {
  if (isMiniOpen()) {
    miniWin.show();
    return;
  }
  const { screen } = require('electron');
  const wa = screen.getPrimaryDisplay().workArea;
  miniWin = new BrowserWindow({
    width: 250,
    height: 170,
    x: wa.x + wa.width - 270,
    y: wa.y + wa.height - 190,
    alwaysOnTop: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    autoHideMenuBar: true,
    title: 'タイマー',
    backgroundColor: '#0f172a',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });
  miniWin.setAlwaysOnTop(true, 'floating');
  miniWin.setMenuBarVisibility(false);
  miniWin.loadURL(ORIGIN + '/#pomodoro-mini');
  miniWin.on('closed', () => {
    miniWin = null;
    broadcastMiniState();
  });
  broadcastMiniState();
}

function registerMiniIpc() {
  ipcMain.handle('mini:open', () => {
    openMiniWindow();
    return true;
  });
  ipcMain.handle('mini:close', () => {
    if (isMiniOpen()) miniWin.close();
    return true;
  });
  ipcMain.handle('mini:isOpen', () => isMiniOpen());
}

// ---- 集中のための、アプリの起動ブロック(Windows) ----
// 画面側(タイマー)が「いまブロックする」と伝えている間だけ、指定された実行ファイル名のプロセスを閉じる。
// - 閉じるのは、画面側から渡された名前(英数字・_・-・. の .exe)に完全一致するプロセスだけ
// - 画面側からの合図が一定時間途切れたら(アプリの異常終了など)、自動でブロックをやめる
const FOCUS_CHECK_MS = 3000;
const FOCUS_LEASE_MS = 20000;
let focusNames = [];
let focusActive = false;
let focusTimer = null;
let focusLastUpdate = 0;
const focusFailed = new Set(); // 閉じられなかった名前(同じ案内を何度も出さない)

function sanitizeExeNames(list) {
  const out = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    const n = String(raw).trim().toLowerCase();
    if (/^[a-z0-9_.-]{1,64}\.exe$/.test(n)) out.add(n);
  }
  return [...out].slice(0, 20);
}

function listRunningProcessNames() {
  return new Promise((resolve) => {
    require('node:child_process').execFile('tasklist', ['/FO', 'CSV', '/NH'], { windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve(new Set());
      const names = new Set();
      for (const line of String(stdout).split(/\r?\n/)) {
        const m = /^"([^"]+)"/.exec(line);
        if (m) names.add(m[1].toLowerCase());
      }
      resolve(names);
    });
  });
}

function killByName(name) {
  return new Promise((resolve) => {
    require('node:child_process').execFile('taskkill', ['/F', '/IM', name], { windowsHide: true }, (err) => resolve(!err));
  });
}

function sendToAppWindows(channel, payload) {
  for (const w of BrowserWindow.getAllWindows()) {
    if (w !== miniWin && !w.isDestroyed()) w.webContents.send(channel, payload);
  }
}

async function focusCheck() {
  if (!focusActive || focusNames.length === 0) return;
  const running = await listRunningProcessNames();
  for (const name of focusNames.filter((n) => running.has(n))) {
    const ok = await killByName(name);
    if (ok) {
      focusFailed.delete(name);
      sendToAppWindows('focus:blocked', { name, at: new Date().toISOString() });
    } else if (!focusFailed.has(name)) {
      focusFailed.add(name);
      sendToAppWindows('focus:failed', { name });
    }
  }
}

function focusEnsureTimer() {
  if (focusActive && !focusTimer) {
    focusTimer = setInterval(() => {
      if (Date.now() - focusLastUpdate > FOCUS_LEASE_MS) {
        focusActive = false;
        focusEnsureTimer();
        return;
      }
      void focusCheck();
    }, FOCUS_CHECK_MS);
  } else if (!focusActive && focusTimer) {
    clearInterval(focusTimer);
    focusTimer = null;
  }
}

function registerFocusIpc() {
  ipcMain.handle('focus:set', (_e, arg) => {
    const supported = process.platform === 'win32';
    focusNames = sanitizeExeNames(arg && arg.names);
    const wasActive = focusActive;
    focusActive = supported && Boolean(arg && arg.active) && focusNames.length > 0;
    focusLastUpdate = Date.now();
    if (!focusActive) focusFailed.clear();
    focusEnsureTimer();
    if (focusActive && !wasActive) void focusCheck(); // 始めた時点で起動していれば、すぐ閉じる
    return { supported, names: focusNames, active: focusActive };
  });
}

function isInternal(url) {
  return url.startsWith(ORIGIN + '/');
}

// ---- 常駐(通知領域のアイコン)・自動起動 ----
// - 「閉じるとトレイに隠れる」と「ログイン時に自動で起動」は、設定(この端末の userData の app-prefs.json)に持つ
// - 隠れていても、画面側のタイマーと集中モードは動き続ける(backgroundThrottling を切っている)
// - トレイの「終了」だけが、アプリを完全に終える
let mainWin = null;
let tray = null;
let quitting = false;
let trayHintShown = false; // 「トレイに隠れました」の案内は、起動中に1回だけ
const startHidden = process.argv.includes('--hidden');
const prefsFile = () => path.join(app.getPath('userData'), 'app-prefs.json');
const DEFAULT_PREFS = { closeToTray: false, openAtLogin: false };
let prefs = { ...DEFAULT_PREFS };
const testState = { forcePackaged: false, loginCalls: [] };
const loginItemsSupported = () => process.platform === 'win32' && (app.isPackaged || testState.forcePackaged);

function loadPrefs() {
  try {
    const raw = JSON.parse(fs.readFileSync(prefsFile(), 'utf8'));
    return { closeToTray: raw.closeToTray === true, openAtLogin: raw.openAtLogin === true };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

function savePrefs() {
  try {
    fs.writeFileSync(prefsFile(), JSON.stringify(prefs));
  } catch {
    /* 保存できなくても、今回の起動では有効 */
  }
}

// 隠れた状態から、確実に戻れるよう、どちらかが有効なあいだは、トレイのアイコンを出す
const needTray = () => prefs.closeToTray || prefs.openAtLogin;

function showMainWindow() {
  if (!mainWin || mainWin.isDestroyed()) {
    mainWin = createWindow(true);
    return;
  }
  if (mainWin.isMinimized()) mainWin.restore();
  mainWin.show();
  mainWin.focus();
}

function quitApp() {
  quitting = true;
  app.quit();
}

function buildTrayMenu() {
  return Menu.buildFromTemplate([
    { label: '開く', click: showMainWindow },
    { label: 'タイマーの小窓', click: openMiniWindow },
    { label: '集中モードを10分だけ解除', click: () => sendToAppWindows('tray:cmd', 'pause-focus') },
    { type: 'separator' },
    { label: '終了', click: quitApp },
  ]);
}

function ensureTray() {
  if (needTray() && !tray) {
    let icon = nativeImage.createFromPath(path.join(DIST, 'pwa-192x192.png'));
    if (!icon.isEmpty()) icon = icon.resize({ width: 16, height: 16 });
    tray = new Tray(icon);
    tray.setToolTip('入試解説ワークベンチ');
    tray.setContextMenu(buildTrayMenu());
    tray.on('click', showMainWindow);
    tray.on('double-click', showMainWindow);
  } else if (!needTray() && tray) {
    tray.destroy();
    tray = null;
  }
}

function applyLoginItem() {
  if (!loginItemsSupported()) return;
  const args = { openAtLogin: prefs.openAtLogin, args: prefs.openAtLogin ? ['--hidden'] : [] };
  testState.loginCalls.push(args);
  if (!testState.forcePackaged) app.setLoginItemSettings(args);
}

function registerAppPrefsIpc() {
  ipcMain.handle('app:getPrefs', () => ({ ...prefs, loginSupported: loginItemsSupported() }));
  ipcMain.handle('app:setPrefs', (_e, arg) => {
    const next = {
      closeToTray: arg && typeof arg.closeToTray === 'boolean' ? arg.closeToTray : prefs.closeToTray,
      openAtLogin: arg && typeof arg.openAtLogin === 'boolean' ? arg.openAtLogin : prefs.openAtLogin,
    };
    // 自動起動は、トレイから戻れる形でしか使わない(隠れて起動するため)。インストール版でのみ有効
    if (!loginItemsSupported()) next.openAtLogin = false;
    const loginChanged = next.openAtLogin !== prefs.openAtLogin;
    prefs = next;
    savePrefs();
    ensureTray();
    if (loginChanged) applyLoginItem();
    return { ...prefs, loginSupported: loginItemsSupported() };
  });
}

function createWindow(show = true) {
  const win = new BrowserWindow({
    width: 1500,
    height: 950,
    show,
    backgroundColor: '#0f172a',
    title: '入試解説ワークベンチ',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.cjs'),
      backgroundThrottling: false, // 隠れていても、タイマーと集中モードの時計を止めない
    },
  });
  mainWin = win;
  // PDFの別ウィンドウ(window.open)はアプリ内で開く。外部サイトは既定のブラウザへ
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isInternal(url)) return { action: 'allow' };
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!isInternal(url)) {
      e.preventDefault();
      if (/^https:\/\//.test(url)) shell.openExternal(url);
    }
  });
  // 「閉じるとトレイに隠れる」が有効なら、×ではアプリを終えず、隠す(トレイの「終了」で終える)
  win.on('close', (e) => {
    if (!quitting && prefs.closeToTray && tray) {
      e.preventDefault();
      win.hide();
      if (!trayHintShown) {
        trayHintShown = true;
        try {
          tray.displayBalloon({ title: '入試解説ワークベンチ', content: 'トレイに隠れました。終了するときは、トレイのアイコンを右クリックして「終了」を選びます。' });
        } catch {
          /* 案内が出せなくても、動作は変わらない */
        }
      }
    }
  });
  // Windowsのログオフ・シャットダウンを、隠す処理で止めない
  win.on('session-end', () => {
    quitting = true;
  });
  // 本体の窓を閉じたら、手前の小窓も閉じる(小窓だけが残って、アプリが終わらないのを防ぐ)
  win.on('closed', () => {
    if (mainWin === win) mainWin = null;
    if (isMiniOpen()) miniWin.close();
  });
  win.loadURL(ORIGIN + '/');
  return win;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.whenReady().then(() => {
    prefs = loadPrefs();
    registerAppProtocol();
    registerIpc();
    registerMiniIpc();
    registerFocusIpc();
    registerAppPrefsIpc();
    ensureTray();
    // ログイン時の自動起動(--hidden)は、トレイから戻れるときだけ、窓を出さずに起動する
    createWindow(!(startHidden && tray));
    app.on('activate', () => {
      if (!mainWin) showMainWindow();
    });
  });
  app.on('before-quit', () => {
    quitting = true;
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('second-instance', () => {
    showMainWindow(); // もう一度起動されたら、隠れている窓を出す
  });
}

// 自動テスト用(通常の動作には使わない)
module.exports = {
  __test: {
    state: testState,
    getTray: () => tray,
    getMainWindow: () => mainWin,
    trayMenu: () => buildTrayMenu(),
    quitApp,
    showMainWindow,
    getPrefs: () => ({ ...prefs }),
  },
};
