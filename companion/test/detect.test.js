// Detect and install must wait without blocking the main thread: while a
// registry query runs or a drive wakes up, the beat timer has to keep firing.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { env } from '../src/config.js';
import { findWowDirs, isWowRunningAsync } from '../src/detect.js';
import { createController } from '../src/app/controller.js';
import { createServer } from '../src/app/server.js';

test('findWowDirs resolves without returning synchronously', async () => {
  const pending = findWowDirs();
  assert.ok(pending instanceof Promise);
  const dirs = await pending;
  assert.ok(Array.isArray(dirs));
  for (const d of dirs) {
    assert.equal(path.basename(d).toLowerCase(), '_forever_');
    assert.ok(fs.existsSync(d));
  }
});

test('isWowRunningAsync answers true/false without blocking', async () => {
  assert.equal(typeof await isWowRunningAsync(), 'boolean');
});

test('detect-wow and install-addon are answered through the server', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wwcp-detect-'));
  const prevDataDir = env.dataDir;
  const prevWowDir = process.env.WOW_DIR;
  env.dataDir = path.join(dir, 'data');
  // Keep detection inside the temp folder even on a PC with a real install.
  process.env.WOW_DIR = path.join(dir, 'World of Warcraft', '_forever_');
  t.after(() => {
    env.dataDir = prevDataDir;
    if (prevWowDir === undefined) delete process.env.WOW_DIR;
    else process.env.WOW_DIR = prevWowDir;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const wowDir = process.env.WOW_DIR;
  fs.mkdirSync(path.join(wowDir, 'Interface', 'AddOns'), { recursive: true });
  fs.mkdirSync(env.dataDir, { recursive: true });
  fs.writeFileSync(path.join(env.dataDir, 'config.json'), JSON.stringify({ wowDir }));

  const controller = createController({ log: () => {} });
  const server = createServer(controller, { log: () => {} });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => {
    controller.stop();
    server.close();
  });

  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (p) => fetch(`${base}/api/${p}`, {
    method: 'POST', headers: { 'x-wow-copilot': '1' },
  }).then(async (r) => ({ status: r.status, body: await r.json() }));

  const found = await post('detect-wow');
  assert.equal(found.status, 200);
  assert.ok(Array.isArray(found.body.found));

  const installed = await post('install-addon');
  assert.equal(installed.status, 200);
  assert.equal(typeof installed.body.wowRunning, 'boolean');

  const status = await fetch(`${base}/api/status`).then((r) => r.json());
  assert.equal(status.wow.addonInstalled, true);
  assert.equal(status.running, true);
});
