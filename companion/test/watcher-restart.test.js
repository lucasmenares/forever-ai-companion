// Every settings save restarts the watcher. An answer still being processed
// by the previous watcher must land in the new one's state, not roll it back.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { env, loadConfig, wowPaths } from '../src/config.js';
import { install } from '../src/install.js';
import { loadState } from '../src/state.js';
import { startWatcher } from '../src/watcher.js';
import { encodePNG, renderGrid, runLua } from './helpers.js';

env.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wwcp-restart-data-'));
// Keeps the silent voice's inbox out of the real one.
process.env.APPDATA = path.join(env.dataDir, 'roaming');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(what, fn) {
  for (let i = 0; i < 250; i++) {
    if (fn()) return;
    await sleep(40);
  }
  assert.fail(`timed out waiting for ${what}`);
}

// "Takes a screenshot" of a question carrying the given marker.
function shot(dir, id, marker) {
  const out = runLua(`
    local json = ns.Json.Encode({ v = 1, id = "${id}", sig = 1, question = "${marker} question",
      context = { character = { name = "Test", class = "Hunter", level = 24 } } })
    local W, H, cells = ns.Uplink.BuildGrid(ns.Uplink.Frame(json), 240)
    RESULT = W .. "," .. H .. "," .. table.concat(cells, ",")`);
  const [W, H, ...cells] = out.split(',').map(Number);
  fs.writeFileSync(path.join(dir, `WoWScrnShot_${marker}_111226_211500.png`),
    encodePNG(renderGrid(W, H, cells, { pitch: 6.2 })));
}

test('an answer in flight survives the restart a settings save does', async () => {
  const wowDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wwcp-restart-wow-'));
  fs.mkdirSync(path.join(wowDir, 'Interface', 'AddOns'), { recursive: true });
  const cfg = { ...loadConfig(path.join(os.tmpdir(), 'no-config.json')), wowDir, slots: 2, signals: 3, provider: 'openai', timeoutMs: 5000, pollMs: 40 };
  cfg.openai = { baseUrl: 'REPLACED', model: 'scripted' };
  install(cfg, { log: () => {}, resetState: false });
  const paths = wowPaths(wowDir);

  // ALPHA is answered 800 ms later: the restart happens while it is on its way.
  const scripted = { ALPHA: ['Alpha answer.', 800], BETA: ['Beta answer.', 0] };
  const hits = [];
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const [marker, [text, delay]] = Object.entries(scripted).find(([k]) => raw.includes(k));
      hits.push(marker);
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: text } }] }));
      }, delay);
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  cfg.openai.baseUrl = `http://127.0.0.1:${srv.address().port}/v1`;

  const logs = [];
  let second = null;
  try {
    const state = loadState();
    const first = startWatcher({ cfg, wowDir, log: (m) => logs.push(m), screenReader: false, state });
    shot(paths.screenshots, 'rs-a', 'ALPHA');
    await waitFor('the first question to reach the server', () => hits.includes('ALPHA'));

    // The restart every settings save does: stop, then start again with the same state.
    first.stop();
    second = startWatcher({ cfg, wowDir, log: (m) => logs.push(m), screenReader: false, state });
    shot(paths.screenshots, 'rs-b', 'BETA');

    // BETA is answered first; ALPHA arrives after the restart. Both must survive.
    await waitFor('both answers in state.json', () =>
      ['rs-a', 'rs-b'].every((id) => loadState().answers.some((a) => a.id === id)));
    const saved = loadState();
    assert.ok(saved.answers.every((a) => a.ok), 'both answers are ok');
    assert.equal(saved.nextSig, 3, 'signal numbering moved on twice, never back');
    assert.ok(state.answers.some((a) => a.id === 'rs-a'), 'the in-flight answer is in the running state');
    const inbox = fs.readFileSync(path.join(paths.slotDir(1), 'Inbox.lua'), 'utf8');
    assert.ok(inbox.includes('Alpha answer.') && inbox.includes('Beta answer.'), 'the inbox holds both answers');
  } finally {
    second?.stop();
    srv.close();
    srv.closeAllConnections();
    fs.rmSync(wowDir, { recursive: true, force: true });
  }
});
