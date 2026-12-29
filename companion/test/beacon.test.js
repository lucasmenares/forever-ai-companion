// The app's status for the game: sig/*.wav files that play (a silent WAV) or
// not (empty), read by the addon (Live:CheckApp).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CHOICES, REASONS, createStatusFiles, startBeacon, statusFile } from '../src/beacon.js';
import { isGameDbReadyForInstall, openWritableGameDb } from '../src/game-db.js';
import { wowPaths } from '../src/config.js';
import { ensureAddon, install } from '../src/install.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wwcp-beacon-'));
const playing = (p, name) => fs.statSync(statusFile(p, name)).size > 0;
const snapshot = (p) => Object.fromEntries(['st', 'beat1', 'beat2', ...REASONS, ...CHOICES].map((n) => [n, playing(p, n)]));

test('the installer creates every status file: only the marker plays', () => {
  const dir = tmp();
  try {
    const cfg = { slots: 2, signals: 3 };
    install(cfg, { wowDir: dir, log: () => {}, resetState: false, wowRunning: false });
    const p = wowPaths(dir);
    assert.deepEqual(snapshot(p), { st: true, beat1: false, beat2: false, 'need-ai': false, 'need-login': false, problem: false, strip: false, 'db-ready': false });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('updating an older install adds the missing status files and keeps the rest', () => {
  const dir = tmp();
  try {
    const cfg = { slots: 2, signals: 3 };
    install(cfg, { wowDir: dir, log: () => {}, resetState: false, wowRunning: false });
    const p = wowPaths(dir);
    for (const n of ['st', 'beat1', 'beat2', ...REASONS]) fs.rmSync(statusFile(p, n));
    fs.writeFileSync(statusFile(p, 'beat1'), Buffer.from('RIFF')); // something already there stays
    assert.equal(ensureAddon(cfg, { wowDir: dir, wowRunning: false }), true);
    assert.equal(playing(p, 'st'), true);
    assert.equal(playing(p, 'beat1'), true);
    assert.equal(playing(p, 'need-ai'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the beat switches, the reason follows the app, and closing silences everything', () => {
  const dir = tmp();
  try {
    const p = wowPaths(dir);
    createStatusFiles(p);
    let reason = 'need-ai';
    const b = startBeacon({ paths: () => p, reason: () => reason, intervalMs: 60000 });
    const first = snapshot(p);
    assert.equal(first.beat1 !== first.beat2, true, 'exactly one beat plays');
    assert.equal(first['need-ai'], true);

    // refresh(): the reason changes now, the beat doesn't move.
    reason = 'need-login';
    b.refresh();
    const second = snapshot(p);
    assert.deepEqual([second.beat1, second.beat2], [first.beat1, first.beat2]);
    assert.deepEqual([second['need-ai'], second['need-login'], second.problem], [false, true, false]);

    reason = null;
    b.refresh();
    assert.deepEqual(REASONS.map((r) => playing(p, r)), [false, false, false], 'ready: no reason plays');

    b.stop();
    assert.deepEqual(snapshot(p), { st: true, beat1: false, beat2: false, 'need-ai': false, 'need-login': false, problem: false, strip: false, 'db-ready': false });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the strip file follows the player\'s channel choice', () => {
  const dir = tmp();
  try {
    const p = wowPaths(dir);
    createStatusFiles(p);
    let channel = 'voice';
    const b = startBeacon({ paths: () => p, reason: () => null, stripOnly: () => channel === 'strip', intervalMs: 60000 });
    assert.equal(playing(p, 'strip'), false);
    channel = 'strip';
    b.refresh();
    assert.equal(playing(p, 'strip'), true);
    channel = 'voice';
    b.refresh();
    assert.equal(playing(p, 'strip'), false);
    channel = 'strip';
    b.refresh();
    b.stop();
    assert.equal(playing(p, 'strip'), false, 'closed: silent again');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the db-ready file follows dbReady() and isGameDbReadyForInstall matches CASC build', () => {
  const dir = tmp();
  try {
    const p = wowPaths(dir);
    createStatusFiles(p);
    let ready = false;
    const b = startBeacon({ paths: () => p, reason: () => null, dbReady: () => ready, intervalMs: 60000 });
    assert.equal(playing(p, 'db-ready'), false);
    ready = true;
    b.refresh();
    assert.equal(playing(p, 'db-ready'), true);
    ready = false;
    b.refresh();
    assert.equal(playing(p, 'db-ready'), false);
    ready = true;
    b.refresh();
    b.stop();
    assert.equal(playing(p, 'db-ready'), false, 'closed: silent again');

    // isGameDbReadyForInstall: true only when game-data.sqlite build matches newest Data/config build
    const wowRoot = path.join(dir, 'wow');
    const flavour = path.join(wowRoot, '_forever_');
    const cfgDir = path.join(wowRoot, 'Data', 'config', 'aa', 'bb');
    fs.mkdirSync(flavour, { recursive: true });
    fs.mkdirSync(cfgDir, { recursive: true });
    fs.writeFileSync(path.join(cfgDir, 'aabb01'), [
      '# Build Configuration',
      'build-name = WOW-71619patch1.60.1_Retail',
      `root = ${'11'.repeat(16)}`,
      `encoding = ${'22'.repeat(16)} ${'33'.repeat(16)}`,
    ].join('\n'));
    const dataDir = path.join(dir, 'appdata');
    assert.equal(isGameDbReadyForInstall(flavour, dataDir), false, 'no sqlite yet');
    const db = openWritableGameDb(dataDir);
    db.prepare('INSERT OR REPLACE INTO meta VALUES (?, ?)').run('build', '71000');
    db.close();
    assert.equal(isGameDbReadyForInstall(flavour, dataDir), false, 'stale build');
    const db2 = openWritableGameDb(dataDir);
    db2.prepare('INSERT OR REPLACE INTO meta VALUES (?, ?)').run('build', '71619');
    db2.close();
    assert.equal(isGameDbReadyForInstall(flavour, dataDir), true, 'exact build match');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the beat switches on every tick', async () => {
  const dir = tmp();
  try {
    const p = wowPaths(dir);
    createStatusFiles(p);
    const b = startBeacon({ paths: () => p, reason: () => null, intervalMs: 30 });
    const seen = new Set();
    for (let i = 0; i < 12; i++) {
      await new Promise((r) => setTimeout(r, 15));
      const s = snapshot(p);
      assert.equal(s.beat1 && s.beat2, false, 'never both at once');
      if (s.beat1 || s.beat2) seen.add(s.beat1 ? 1 : 2);
    }
    b.stop();
    assert.deepEqual([...seen].sort(), [1, 2]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('no game folder, or an addon without status files: nothing is written', () => {
  const dir = tmp();
  try {
    const p = wowPaths(dir);
    const none = startBeacon({ paths: () => null, reason: () => null });
    none.stop();
    const old = startBeacon({ paths: () => p, reason: () => null });
    old.stop();
    assert.equal(fs.existsSync(p.sigDir), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
