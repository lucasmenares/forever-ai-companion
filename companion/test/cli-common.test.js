// cli-common.js: the plumbing shared by the three CLI providers.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  classify, firstExisting, forEachJsonLine, pathDirs, runCli, shellQuote, shQuote, spawnArgs,
} from '../src/cli-common.js';

const isWin = process.platform === 'win32';

test('spawnArgs uses a shell only for .cmd/.bat on Windows', () => {
  assert.deepEqual(spawnArgs('/usr/bin/claude'), { file: '/usr/bin/claude', shell: false });
  if (isWin) {
    assert.deepEqual(spawnArgs('C:\\npm\\claude.cmd'), { file: '"C:\\npm\\claude.cmd"', shell: true });
    assert.deepEqual(spawnArgs('C:\\npm\\claude.exe'), { file: 'C:\\npm\\claude.exe', shell: false });
  }
});

test('quoting: POSIX literals and cmd.exe arguments', () => {
  assert.equal(shQuote("it's"), `'it'\\''s'`);
  assert.deepEqual(shellQuote(['a', 'no-quote_needed']), ['a', 'no-quote_needed']);
  // cmd.exe splits on spaces and metacharacters (#14): a profile path with a
  // space must arrive as one argument.
  assert.deepEqual(
    shellQuote(['--system-prompt-file', 'C:\\Users\\John Smith\\Temp\\system-1-2.txt']),
    ['--system-prompt-file', '"C:\\Users\\John Smith\\Temp\\system-1-2.txt"']);
  assert.deepEqual(shellQuote(['a&b']), ['"a&b"']);
});

test('firstExisting picks the first candidate on disk', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wwcp-clicommon-'));
  try {
    const real = path.join(dir, 'agy.exe');
    fs.writeFileSync(real, 'x');
    assert.deepEqual(
      firstExisting([[null, 'config'], [path.join(dir, 'nope.exe'), 'path'], [real, 'native']]),
      { path: real, source: 'native' });
    assert.equal(firstExisting([[null, 'config'], [path.join(dir, 'nope.exe'), 'path']]), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('classify: first matching arm wins, fallback keeps 300 characters', () => {
  const arms = [[/401|unauthori[sz]ed/i, 'signedOut'], [/quota/i, 'limit']];
  assert.deepEqual(classify('got a 401', arms, 'error'), { key: 'signedOut' });
  assert.deepEqual(classify('over QUOTA', arms, 'error'), { key: 'limit' });
  const f = classify('boom', arms, 'error');
  assert.equal(f.key, 'error');
  assert.equal(f.vars.error, 'boom');
  assert.equal(classify('x'.repeat(400), arms, 'error').vars.error.length, 300);
});

test('forEachJsonLine skips logs and broken lines in the stream', () => {
  const seen = [];
  forEachJsonLine(['  {"a":1}', 'WARNING: not json', '{broken', ' ', '{"b":2}'].join('\r\n'), (ev) => seen.push(ev));
  assert.deepEqual(seen, [{ a: 1 }, { b: 2 }]);
  // Spinner output: a bare \r ends a line too (raw \r cannot sit inside a JSON string).
  forEachJsonLine('Fetching models...\r{"c":3}\r', (ev) => seen.push(ev));
  assert.deepEqual(seen.at(-1), { c: 3 });
  forEachJsonLine(null, () => assert.fail('nothing to see'));
});

test('runCli reports code/stdout/stderr and never rejects', async () => {
  const spaced = 'C:\\Users\\John Smith\\system-1-2.txt';
  const ok = await runCli(process.execPath, ['-e', 'console.log(process.argv[1])', spaced]);
  assert.equal(ok.code, 0);
  assert.equal(String(ok.stdout).trim(), spaced, 'the spaced argument arrives whole');

  const missing = await runCli(isWin ? 'C:\\no-such\\tool.cmd' : '/no-such/tool', ['--version']);
  assert.notEqual(missing.code, 0, 'a CLI that cannot start is a non-zero code');

  const slow = await runCli(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { timeout: 300 });
  assert.notEqual(slow.code, 0, 'a timeout is a non-zero code');
});

test('runCli quotes arguments through a .cmd shim (the shell path)', { skip: !isWin }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wwcp-runcli-'));
  try {
    // %~2 hands back the second argument with its shell quotes removed.
    const shim = path.join(dir, 'tool.cmd');
    fs.writeFileSync(shim, '@echo %~2\r\n');
    const spaced = 'C:\\Users\\John Smith\\system-1-2.txt';
    const r = await runCli(shim, ['--file', spaced]);
    assert.equal(r.code, 0);
    assert.equal(String(r.stdout).trim(), spaced, 'cmd.exe does not split it at the space');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('pathDirs returns non-empty, deduplicated PATH entries', () => {
  const dirs = pathDirs();
  assert.ok(dirs.length > 0);
  assert.equal(new Set(dirs.map((d) => d.toLowerCase())).size, dirs.length);
});
