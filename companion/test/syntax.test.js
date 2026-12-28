// Every source file parses, including the ones no other test imports
// (app/main.js, controller.js) and the window's modules: a typo there would
// otherwise only show up when building the exe.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function jsFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? jsFiles(p) : /\.[cm]?js$/.test(e.name) ? [p] : [];
  });
}

test('every JavaScript file parses', () => {
  for (const file of [...jsFiles(path.join(root, 'src')), ...jsFiles(path.join(root, 'bin')), ...jsFiles(path.join(root, 'scripts'))]) {
    const r = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${path.relative(root, file)}: ${r.stderr}`);
  }
});

test("the app window's scripts parse and its references resolve", async () => {
  const html = fs.readFileSync(path.join(root, 'src', 'app', 'ui.html'), 'utf8');
  assert.match(html, /<script type="module" src="\/ui\/app\.js"><\/script>/);
  assert.ok(!/<script>/.test(html), 'no inline scripts');
  const refs = [...html.matchAll(/(?:href|src)="(\/ui\/[^"]+)"/g)].map((m) => m[1]);
  assert.ok(refs.length >= 2, 'the page links style and script');
  for (const ref of refs) {
    const file = path.join(root, 'src', 'app', ...ref.slice(1).split('/'));
    assert.ok(fs.existsSync(file), `${ref} exists`);
  }
  // The walk above only --checks these as files; importing proves the module
  // wiring (the i18n re-exports) is valid.
  await import('../src/app/ui/i18n/index.js');
});
