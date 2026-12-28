// Electron desktop shell: window bounds persistence, file filter parsing,
// BrowserWindow lifecycle, tray, close confirmation, and native dialogs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createElectronShell, loadWindowBounds, parseDialogFilters, saveWindowBounds } from '../src/app/electron-shell.js';

function fakeElectron() {
  const createdWindows = [];
  const createdTrays = [];
  const externalUrls = [];
  let messageBoxResult = { response: 0, checkboxChecked: false };
  let openDialogResult = { canceled: false, filePaths: ['/chosen/path'] };
  const notifications = [];

  class FakeBrowserWindow extends EventEmitter {
    constructor(opts) {
      super();
      this.opts = opts;
      this.destroyed = false;
      this.maximized = false;
      this.shown = false;
      this.loadedUrl = null;
      this.webContents = new EventEmitter();
      this.webContents.setWindowOpenHandler = (fn) => { this.windowOpenHandler = fn; };
      createdWindows.push(this);
    }
    isDestroyed() { return this.destroyed; }
    isMinimized() { return false; }
    isMaximized() { return this.maximized; }
    restore() {}
    maximize() { this.maximized = true; }
    show() { this.shown = true; }
    focus() {}
    removeMenu() {}
    getBounds() { return { width: 1400, height: 900 }; }
    getNormalBounds() { return { width: 1280, height: 720 }; }
    loadURL(url) { this.loadedUrl = url; }
    destroy() { this.destroyed = true; }
  }

  class FakeTray extends EventEmitter {
    constructor(img) {
      super();
      this.img = img;
      this.destroyed = false;
      createdTrays.push(this);
    }
    isDestroyed() { return this.destroyed; }
    setToolTip(t) { this.tooltip = t; }
    setContextMenu(m) { this.menu = m; }
    displayBalloon(b) { this.lastBalloon = b; }
    destroy() { this.destroyed = true; }
  }

  class FakeNotification extends EventEmitter {
    constructor(opts) { super(); this.opts = opts; notifications.push(this); }
    show() { this.shown = true; }
    static isSupported() { return true; }
  }

  const electron = {
    app: { isPackaged: false, dock: { show() {}, hide() {} } },
    BrowserWindow: FakeBrowserWindow,
    Tray: FakeTray,
    Notification: FakeNotification,
    Menu: {
      setApplicationMenu() {},
      buildFromTemplate(tpl) { return { tpl, popup() {} }; },
    },
    nativeImage: {
      createFromPath(p) { return { path: p }; },
      createFromBuffer(b) { return { buf: b, resize(s) { return { buf: b, size: s }; } }; },
    },
    nativeTheme: { themeSource: 'system' },
    shell: {
      openExternal: async (u) => { externalUrls.push(u); },
    },
    dialog: {
      showMessageBox: async () => messageBoxResult,
      showOpenDialog: async (_win, opts) => ({ ...openDialogResult, opts }),
      showErrorBox() {},
    },
  };

  return {
    electron,
    createdWindows,
    createdTrays,
    externalUrls,
    notifications,
    setMessageBox: (r) => { messageBoxResult = r; },
    setOpenDialog: (r) => { openDialogResult = r; },
  };
}

test('window bounds persist and clamp invalid values to defaults', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'faic-bounds-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  assert.deepEqual(loadWindowBounds(dir), { w: 1280, h: 720, maximized: false });
  saveWindowBounds(dir, { w: 1440.4, h: 860.6, maximized: true });
  assert.deepEqual(loadWindowBounds(dir), { w: 1440, h: 861, maximized: true });

  fs.writeFileSync(path.join(dir, 'window.json'), JSON.stringify({ w: 50, h: 99999 }));
  assert.deepEqual(loadWindowBounds(dir), { w: 1280, h: 720, maximized: false });
});

test('parseDialogFilters converts WinForms filter strings to Electron filters', () => {
  assert.deepEqual(
    parseDialogFilters('Codex (codex*.exe;codex.cmd)|codex*.exe;codex.cmd'),
    [{ name: 'Codex (codex*.exe;codex.cmd)', extensions: ['exe', 'cmd'] }],
  );
  assert.deepEqual(
    parseDialogFilters('All files (*.*)|*.*'),
    [{ name: 'All files (*.*)', extensions: ['*'] }],
  );
  assert.equal(parseDialogFilters(''), undefined);
});

test('Electron shell manages window, tray, close choice, external links and dialogs', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'faic-shell-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const f = fakeElectron();
  const events = [];
  const shell = createElectronShell({
    electron: f.electron,
    appName: 'Forever AI Companion',
    boundsDir: dir,
    iconIcoPath: null,
    iconPngBuffer: Buffer.from('png'),
    onOpen: () => events.push('open'),
    onQuit: () => events.push('quit'),
    onChoice: (c, rem) => events.push(`choice:${c}:${rem}`),
    onWindowClosed: () => events.push('closed'),
  });

  assert.equal(f.electron.nativeTheme.themeSource, 'dark');
  shell.startTray();
  assert.equal(shell.hasTray(), true);
  assert.equal(f.createdTrays.length, 1);

  shell.openWindow('http://127.0.0.1:47365/');
  assert.equal(f.createdWindows.length, 1);
  const win = f.createdWindows[0];
  assert.equal(win.loadedUrl, 'http://127.0.0.1:47365/');
  assert.equal(win.opts.webPreferences.contextIsolation, true);
  assert.equal(win.opts.webPreferences.sandbox, true);
  assert.equal(win.opts.webPreferences.nodeIntegration, false);
  assert.match(win.opts.webPreferences.preload, /preload\.cjs$/);

  // External link opens in system browser instead of inside the window.
  assert.deepEqual(win.windowOpenHandler({ url: 'https://example.com' }), { action: 'deny' });
  assert.deepEqual(f.externalUrls, ['https://example.com']);

  // Closing saves bounds and notifies the controller.
  win.emit('close');
  win.emit('closed');
  assert.deepEqual(loadWindowBounds(dir), { w: 1400, h: 900, maximized: false });
  assert.ok(events.includes('closed'));

  // Close confirmation routes user choice + remember checkbox.
  f.setMessageBox({ response: 0, checkboxChecked: true });
  await shell.ask();
  assert.ok(events.includes('choice:tray:true'));
  assert.equal(f.notifications.length, 1);

  f.setMessageBox({ response: 1, checkboxChecked: false });
  await shell.ask();
  assert.ok(events.includes('choice:quit:false'));

  // Native folder and file pickers.
  assert.equal(await shell.pickFolder('Pick'), '/chosen/path');
  assert.equal(await shell.pickFile({ title: 'Pick file', filter: 'All (*.*)|*.*' }), '/chosen/path');
  f.setOpenDialog({ canceled: true, filePaths: [] });
  assert.equal(await shell.pickFolder('Pick'), null);

  shell.stop();
  assert.equal(shell.hasTray(), false);
});
