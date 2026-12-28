// Electron desktop shell: native BrowserWindow, system tray / menu bar icon,
// close-to-tray confirmation dialog, notifications, and native file/folder
// pickers. Shared by Windows and macOS.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { t } from '../i18n.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PRELOAD = path.join(here, 'preload.cjs');
const BG_COLOR = '#0e1116';
const DEFAULT_BOUNDS = { w: 1280, h: 720, maximized: false };

export function windowBoundsFile(dir) {
  return path.join(dir, 'window.json');
}

export function loadWindowBounds(dir) {
  try {
    const raw = JSON.parse(fs.readFileSync(windowBoundsFile(dir), 'utf8'));
    const w = Number.isInteger(raw?.w) && raw.w >= 640 && raw.w <= 8000 ? raw.w : DEFAULT_BOUNDS.w;
    const h = Number.isInteger(raw?.h) && raw.h >= 420 && raw.h <= 5000 ? raw.h : DEFAULT_BOUNDS.h;
    return { w, h, maximized: Boolean(raw?.maximized) };
  } catch {
    return { ...DEFAULT_BOUNDS };
  }
}

export function saveWindowBounds(dir, bounds) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(windowBoundsFile(dir), JSON.stringify({
      w: Math.round(bounds.w),
      h: Math.round(bounds.h),
      maximized: Boolean(bounds.maximized),
    }));
  } catch { /* ignore */ }
}

// Converts WinForms-style filters ("Codex (codex*.exe;codex.cmd)|codex*.exe;codex.cmd")
// into Electron's dialog filter format ([{ name, extensions }]).
export function parseDialogFilters(filter) {
  if (!filter || typeof filter !== 'string') return undefined;
  const parts = filter.split('|');
  const out = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const name = parts[i].trim() || 'Files';
    const patterns = parts[i + 1].split(';').map((s) => s.trim()).filter(Boolean);
    const exts = [];
    for (const p of patterns) {
      if (p === '*' || p === '*.*') { exts.push('*'); continue; }
      const m = /\.([a-z0-9_-]+)$/i.exec(p);
      if (m && !exts.includes(m[1].toLowerCase())) exts.push(m[1].toLowerCase());
    }
    if (exts.length) out.push({ name, extensions: exts });
  }
  return out.length ? out : undefined;
}

function isLocalAppUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'about:' || ((u.protocol === 'http:' || u.protocol === 'https:') && (u.hostname === '127.0.0.1' || u.hostname === 'localhost'));
  } catch {
    return false;
  }
}

export function createElectronShell({
  electron,
  appName,
  boundsDir,
  iconIcoPath,
  iconPngBuffer,
  onOpen = () => {},
  onQuit = () => {},
  onChoice = () => {},
  onWindowClosed = () => {},
  log = () => {},
}) {
  const { app, BrowserWindow, Menu, Notification, Tray, dialog, nativeImage, nativeTheme, shell } = electron;
  const isMac = process.platform === 'darwin';
  const isWindows = process.platform === 'win32';

  nativeTheme.themeSource = 'dark';

  let win = null;
  let tray = null;
  let currentUrl = null;
  let asking = false;
  let quitting = false;

  const openExternal = (url) => {
    try { shell.openExternal(url).catch(() => {}); } catch { /* ignore */ }
  };

  function setupAppMenu() {
    if (!isMac) {
      Menu.setApplicationMenu(null);
      return;
    }
    const template = [
      {
        label: appName,
        submenu: [
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { label: t('trayClose'), accelerator: 'Cmd+Q', click: () => onQuit() },
        ],
      },
      {
        label: 'Edit',
        submenu: [
          { role: 'undo' }, { role: 'redo' }, { type: 'separator' },
          { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
        ],
      },
      {
        label: 'Window',
        submenu: [
          { role: 'close' },
          { role: 'minimize' },
          { role: 'reload' },
        ],
      },
    ];
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  }

  function makeTrayIcon() {
    if (isWindows && iconIcoPath && fs.existsSync(iconIcoPath)) {
      return nativeImage.createFromPath(iconIcoPath);
    }
    const img = nativeImage.createFromBuffer(iconPngBuffer);
    return img.resize({ width: isMac ? 18 : 16, height: isMac ? 18 : 16 });
  }

  function buildTrayMenu() {
    return Menu.buildFromTemplate([
      { label: t('trayOpen'), click: () => onOpen() },
      { type: 'separator' },
      { label: t('trayClose'), click: () => onQuit() },
    ]);
  }

  function startTray() {
    if (tray) return tray;
    try {
      tray = new Tray(makeTrayIcon());
      tray.setToolTip(t('trayRunning'));
      tray.setContextMenu(buildTrayMenu());
      if (isWindows) {
        tray.on('click', () => onOpen());
        tray.on('balloon-click', () => onOpen());
      }
    } catch (e) {
      log(`Tray icon: ${e.message}`);
      tray = null;
    }
    return tray;
  }

  function refreshTrayTexts() {
    if (!tray || tray.isDestroyed()) return;
    tray.setToolTip(t('trayRunning'));
    tray.setContextMenu(buildTrayMenu());
  }

  function openWindow(url = currentUrl) {
    if (url) currentUrl = url;
    if (!currentUrl) return;
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      if (isMac) app.dock?.show();
      win.show();
      win.focus();
      return;
    }

    const saved = loadWindowBounds(boundsDir);
    win = new BrowserWindow({
      width: saved.w,
      height: saved.h,
      minWidth: 640,
      minHeight: 420,
      title: appName,
      backgroundColor: BG_COLOR,
      show: false,
      autoHideMenuBar: !isMac,
      ...(isWindows && iconIcoPath && fs.existsSync(iconIcoPath) ? { icon: iconIcoPath } : {}),
      webPreferences: {
        preload: PRELOAD,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        devTools: !app.isPackaged,
      },
    });

    if (!isMac) win.removeMenu();

    win.once('ready-to-show', () => {
      if (!win || win.isDestroyed()) return;
      if (saved.maximized) win.maximize();
      if (isMac) app.dock?.show();
      win.show();
      win.focus();
    });

    win.webContents.setWindowOpenHandler(({ url: target }) => {
      openExternal(target);
      return { action: 'deny' };
    });

    win.webContents.on('will-navigate', (event, target) => {
      if (!isLocalAppUrl(target)) {
        event.preventDefault();
        openExternal(target);
      }
    });

    // Keep right-click useful for copy/paste in inputs while hiding browser chrome.
    win.webContents.on('context-menu', (_event, params) => {
      const items = [];
      if (params.isEditable) {
        if (params.editFlags.canCut) items.push({ role: 'cut' });
        if (params.editFlags.canCopy) items.push({ role: 'copy' });
        if (params.editFlags.canPaste) items.push({ role: 'paste' });
        if (params.editFlags.canSelectAll) items.push({ role: 'selectAll' });
      } else if (params.selectionText) {
        items.push({ role: 'copy' });
      }
      if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
    });

    win.on('close', () => {
      if (!win || win.isDestroyed()) return;
      const maximized = win.isMaximized();
      const b = maximized ? win.getNormalBounds() : win.getBounds();
      saveWindowBounds(boundsDir, { w: b.width, h: b.height, maximized });
    });

    win.on('closed', () => {
      win = null;
      if (isMac) app.dock?.hide();
      if (!quitting) onWindowClosed();
    });

    win.loadURL(currentUrl);
  }

  function closeWindow() {
    quitting = true;
    if (win && !win.isDestroyed()) win.destroy();
    win = null;
  }

  function notify(title, body) {
    try {
      if (Notification.isSupported()) {
        const n = new Notification({
          title: String(title || appName),
          body: String(body || ''),
          ...(isWindows && iconIcoPath && fs.existsSync(iconIcoPath) ? { icon: iconIcoPath } : {}),
        });
        n.on('click', () => onOpen());
        n.show();
        return;
      }
      if (isWindows && tray && !tray.isDestroyed()) {
        tray.displayBalloon({ title: String(title || appName), content: String(body || '') });
      }
    } catch { /* ignore */ }
  }

  function balloon(text) {
    notify(t('trayStillRunning'), text);
  }

  async function ask() {
    if (asking) return;
    asking = true;
    try {
      const result = await dialog.showMessageBox({
        type: 'question',
        title: appName,
        message: t('trayAskTitle'),
        detail: t('trayAskText'),
        buttons: [t('trayKeep'), t('trayQuit')],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        checkboxLabel: t('trayRemember'),
        checkboxChecked: false,
      });
      const choice = result.response === 1 ? 'quit' : 'tray';
      onChoice(choice, Boolean(result.checkboxChecked));
      if (choice === 'tray') balloon(t('trayClickHint'));
    } catch { /* ignore */ } finally {
      asking = false;
    }
  }

  async function pickFolder(title) {
    const res = await dialog.showOpenDialog(win && !win.isDestroyed() ? win : undefined, {
      title: title || t('pickFolder'),
      properties: ['openDirectory'],
    });
    return res.canceled || !res.filePaths[0] ? null : res.filePaths[0];
  }

  async function pickFile({ title = '', filter = '' } = {}) {
    const filters = parseDialogFilters(filter);
    const res = await dialog.showOpenDialog(win && !win.isDestroyed() ? win : undefined, {
      title,
      properties: ['openFile'],
      ...(filters ? { filters } : {}),
    });
    return res.canceled || !res.filePaths[0] ? null : res.filePaths[0];
  }

  function showError(message) {
    dialog.showErrorBox(appName, String(message));
  }

  function stop() {
    quitting = true;
    if (win && !win.isDestroyed()) win.destroy();
    win = null;
    if (tray && !tray.isDestroyed()) tray.destroy();
    tray = null;
  }

  setupAppMenu();

  return {
    startTray,
    refreshTrayTexts,
    openWindow,
    closeWindow,
    notify,
    balloon,
    ask,
    pickFolder,
    pickFile,
    showError,
    stop,
    hasTray: () => Boolean(tray && !tray.isDestroyed()),
  };
}
