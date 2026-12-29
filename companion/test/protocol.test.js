// The addon is Lua and cannot import from src/, so these tests are the pin
// that keeps the wire protocol equal on both sides.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULTS, loadConfig } from '../src/config.js';
import { REASONS } from '../src/beacon.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const live = fs.readFileSync(path.resolve(root, '..', 'addon', 'WoWCopilot', 'Live.lua'), 'utf8');

test('Live.lua uses the same slot and signal counts as the config defaults', () => {
  assert.equal(Number(/Live\.SLOTS\s*=\s*(\d+)/.exec(live)[1]), DEFAULTS.slots);
  assert.equal(Number(/Live\.SIGNALS\s*=\s*(\d+)/.exec(live)[1]), DEFAULTS.signals);
});

test('Live.lua listens for the same status reasons the beacon writes', () => {
  const lua = [...live.matchAll(/local REASONS = \{([^}]*)\}/g)]
    .flatMap((m) => [...m[1].matchAll(/"([^"]+)"/g)].map((q) => q[1]));
  assert.ok(lua.length >= REASONS.length, 'Live.lua must list at least the beacon reasons');
  for (const reason of REASONS) assert.ok(lua.includes(reason), `Live.lua is missing "${reason}"`);
});

test('config.json cannot override the protocol numbers', () => {
  const cfg = { ...DEFAULTS, slots: 80, signals: 900 };
  const file = path.join(os.tmpdir(), `wwcp-protocol-${process.pid}.json`);
  fs.writeFileSync(file, JSON.stringify(cfg));
  try {
    const loaded = loadConfig(file);
    assert.equal(loaded.slots, DEFAULTS.slots);
    assert.equal(loaded.signals, DEFAULTS.signals);
  } finally {
    fs.rmSync(file, { force: true });
  }
});
