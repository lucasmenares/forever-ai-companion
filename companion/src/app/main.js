// Entry point of the Forever AI Companion Electron app (and child helper modes).
//
// Child modes (--context-mcp-server, --refresh-game-db) run before importing
// Electron so `ELECTRON_RUN_AS_NODE=1` executes them as pure Node with zero
// GUI startup overhead.
//
// Desktop mode:
//   - single-instance lock via Electron (a second launch focuses the open window);
//   - starts the local HTTP server, WoW watcher, and system tray / menu bar;
//   - opens the native Electron BrowserWindow (unless `--background` / `--no-window`).
import fs from 'node:fs';
import path from 'node:path';
import { env, envVar } from '../config.js';
import { createController } from './controller.js';
import { createServer, findRunningInstance, listen, quitRunningInstance } from './server.js';
import * as sys from './system.js';
import { appIconIco, appIconPng } from '../assets.js';
import { createElectronShell } from './electron-shell.js';
import { fixMacPath } from '../mac-path.js';
import { t } from '../i18n.js';
import { maybeRunContextMcpServer } from '../mcp.js';
import { maybeRunGameDbRefresh } from '../game-db.js';
import { sweepSandbox } from '../providers.js';

const args = process.argv.slice(2);
// --background: started with Windows/macOS login, no window. --no-window: for testing.
const background = args.includes('--background') || args.includes('--no-window');

const LOG_FILE = 'forever-ai-companion.log';

function makeLogger() {
  const file = path.join(env.dataDir, LOG_FILE);
  try {
    if (fs.existsSync(file) && fs.statSync(file).size > 1_000_000) fs.renameSync(file, `${file}.old`);
  } catch { /* ignore */ }
  return (...parts) => {
    const line = `[${new Date().toLocaleString()}] ${parts.join(' ')}\n`;
    try { fs.appendFileSync(file, line); } catch { /* ignore */ }
    if (!sys.isPackaged()) process.stdout.write(line);
  };
}

async function main() {
  // One-shot child modes run before any Electron/app logic.
  if (await maybeRunContextMcpServer()) process.exit(0);
  if (await maybeRunGameDbRefresh()) process.exit(0);

  const electron = await import('electron');
  const { app } = electron;
  sys.setElectron(electron);

  // Keep Chromium's cache/profile in LocalAppData (or under FAIC_DATA_DIR for
  // isolated tests) instead of roaming %APPDATA%\ForeverAICompanion.
  const dataOverride = envVar('DATA_DIR');
  const chromiumDir = dataOverride
    ? path.join(dataOverride, 'electron')
    : path.join(sys.localDataDir(), 'electron');
  fs.mkdirSync(chromiumDir, { recursive: true });
  app.setPath('userData', chromiumDir);

  if (sys.isWindows) app.setAppUserModelId('io.github.lucasmenares.ForeverAICompanion');

  // Single instance lock: a second launch focuses the running window instead.
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }

  // Keep running in the tray / menu bar when the window closes.
  app.on('window-all-closed', () => {});

  await app.whenReady();

  // macOS: launch as menu bar accessory (no Dock icon until a window opens).
  if (sys.isMac) app.dock?.hide();

  if (sys.isPackaged()) env.dataDir = sys.appDataDir();
  if (dataOverride) env.dataDir = dataOverride;
  fs.mkdirSync(env.dataDir, { recursive: true });
  const log = makeLogger();

  if (sys.isMac) await fixMacPath(log);

  // If another instance is already listening on our port, replace it.
  const runningUrl = await findRunningInstance();
  if (runningUrl) {
    await quitRunningInstance(runningUrl);
  }

  // After single-instance checks: a running copy's live files must survive.
  sweepSandbox();

  let serverUrl = null;
  let shell = null;
  let quitting = false;

  const quit = () => {
    if (quitting) return;
    quitting = true;
    controller.stop();
    shell?.stop();
    log('Forever AI Companion closed.');
    setTimeout(() => app.exit(0), 150);
  };

  const controller = createController({
    log,
    onUpdateAvailable: (version) => shell?.notify(t('updateNoticeTitle', { version }), t('updateNoticeText')),
    onQuit: () => quit(),
  });

  // Closing the window: ask, keep running in the tray/menu bar, or quit.
  let remindedTray = false;
  const onWindowClosed = () => {
    if (!shell?.hasTray()) return;
    const action = controller.closeAction();
    if (action === 'quit') return quit();
    if (action === 'tray') {
      if (!remindedTray) shell.balloon(t('trayClickHint'));
      remindedTray = true;
      return;
    }
    shell.ask();
  };

  const icoPath = path.join(chromiumDir, 'app.ico');
  try { fs.writeFileSync(icoPath, appIconIco()); } catch { /* ignore */ }

  shell = createElectronShell({
    electron,
    appName: sys.DISPLAY_NAME,
    boundsDir: chromiumDir,
    iconIcoPath: icoPath,
    iconPngBuffer: appIconPng(),
    onOpen: () => sys.openWindow(serverUrl),
    onQuit: quit,
    onChoice: (choice, remember) => {
      if (remember) { try { controller.setCloseAction({ action: choice }); } catch (e) { log(e.message); } }
      if (choice === 'quit') quit();
      else remindedTray = true;
    },
    onWindowClosed,
    log,
  });
  sys.setShell(shell);

  app.on('second-instance', (_event, argv) => {
    if (!argv.includes('--background') && !argv.includes('--no-window')) {
      sys.openWindow(serverUrl);
    }
  });
  app.on('activate', () => {
    if (serverUrl) sys.openWindow(serverUrl);
  });
  app.on('before-quit', () => {
    if (!quitting) {
      quitting = true;
      controller.stop();
      shell?.stop();
    }
  });

  const server = createServer(controller, {
    onQuit: quit,
    onWindowClosed,
    onShowWindow: () => sys.openWindow(serverUrl),
    log,
  });
  const port = await listen(server);
  serverUrl = `http://127.0.0.1:${port}/`;
  log(`Forever AI Companion ${background ? 'running in the background' : 'open'}: ${serverUrl}`);

  if (!args.includes('--no-tray')) {
    const tray = shell.startTray();
    controller.setTrayReady(Boolean(tray));
    if (sys.isWindows && tray) {
      setTimeout(() => {
        controller.voiceStatus()
          .then((v) => { if (v?.needsUpdate) shell.notify(t('voiceUpdateNoticeTitle'), t('voiceUpdateNoticeText')); })
          .catch(() => {});
      }, 8000);
    }
  }

  // macOS: detect launch-as-login-item so we stay hidden in the menu bar.
  const openedAtLogin = sys.isMac && app.getLoginItemSettings?.().wasOpenedAtLogin;
  if (!background && !openedAtLogin) sys.openWindow(serverUrl);
}

process.on('uncaughtException', (e) => {
  try { fs.appendFileSync(path.join(env.dataDir, LOG_FILE), `[${new Date().toLocaleString()}] [fatal] ${e?.stack || e}\n`); } catch { /* ignore */ }
  process.exit(1);
});
process.on('unhandledRejection', (e) => {
  try { fs.appendFileSync(path.join(env.dataDir, LOG_FILE), `[${new Date().toLocaleString()}] [error] ${e?.stack || e}\n`); } catch { /* ignore */ }
});

main().catch(async (e) => {
  try { fs.appendFileSync(path.join(env.dataDir, LOG_FILE), `[fatal] ${e.stack || e}\n`); } catch { /* ignore */ }
  if (sys.isPackaged()) await sys.showError(`${t('startFailed')}\n\n${e.message}`);
  else console.error(e);
  process.exit(1);
});
