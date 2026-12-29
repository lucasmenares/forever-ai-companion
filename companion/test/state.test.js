// state.json holds chat memory, the dedup list and the signal counter: an
// interrupted save must not lose the previous one, and a corrupt file must
// stay recoverable instead of being silently replaced by an empty state.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadState, saveState } from '../src/state.js';

const fresh = { nextSig: 1, answers: [], processed: [], chats: {} };
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wwcp-state-')), 'state.json');

test('a save round-trips and leaves no tmp file behind', (t) => {
  const file = tmpFile();
  t.after(() => fs.rmSync(path.dirname(file), { recursive: true, force: true }));
  const state = { nextSig: 7, answers: [{ id: 'a', ok: true }], processed: ['q1'], chats: { Test: [{ role: 'user', content: 'hi' }] } };
  saveState(state, file);
  assert.deepEqual(loadState(file), state);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['state.json']);
});

test('an interrupted save leaves the previous state readable', (t) => {
  const file = tmpFile();
  t.after(() => fs.rmSync(path.dirname(file), { recursive: true, force: true }));
  saveState({ nextSig: 4, answers: [], processed: ['q1'], chats: {} }, file);
  const real = fs.writeFileSync;
  t.mock.method(fs, 'writeFileSync', (target, ...rest) => {
    if (String(target).includes('.tmp-')) throw Object.assign(new Error('interrupted'), { code: 'ENOSPC' });
    return real(target, ...rest);
  });
  assert.throws(() => saveState({ nextSig: 5, answers: [], processed: [], chats: {} }, file));
  const restored = loadState(file);
  assert.equal(restored.nextSig, 4, 'the signal counter did not roll back');
  assert.deepEqual(restored.processed, ['q1']);
});

test('a corrupt state file is quarantined instead of silently discarded', (t) => {
  const file = tmpFile();
  t.after(() => fs.rmSync(path.dirname(file), { recursive: true, force: true }));
  const corrupt = '{"nextSig": 3, "chats": {';
  fs.writeFileSync(file, corrupt);
  assert.deepEqual(loadState(file), fresh);
  const quarantined = fs.readdirSync(path.dirname(file)).filter((f) => f.startsWith('state.json.corrupt-'));
  assert.equal(quarantined.length, 1, 'the corrupt bytes were moved aside, not deleted');
  assert.equal(fs.readFileSync(path.join(path.dirname(file), quarantined[0]), 'utf8'), corrupt);
  assert.ok(!fs.existsSync(file), 'the corrupt file no longer sits at the state path');
});

test('a missing state file starts fresh', (t) => {
  const file = tmpFile();
  t.after(() => fs.rmSync(path.dirname(file), { recursive: true, force: true }));
  assert.deepEqual(loadState(file), fresh);
});
