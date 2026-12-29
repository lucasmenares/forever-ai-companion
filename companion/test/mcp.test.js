// The per-question MCP server for the AI CLIs: the stdio protocol round trip
// through the dev entry, the snapshot handoff, and each CLI's argument shape.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { contextMcpPayload, contextMcpSpawn } from '../src/mcp.js';
import { contextServer, TOOL_NAMES } from '../src/context-tools.js';
import { parseTopics } from '../src/guide.js';
import { claudeCodeArgs } from '../src/providers.js';
import { codexArgs } from '../src/codex.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const START = path.join(root, 'bin', 'start.js');

test('the MCP server serves one snapshot over stdio, then cleans up', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wwcp-mcp-'));
  const snapshotFile = path.join(dir, 'snapshot.json');
  const topics = parseTopics(`date = "2026-11-15"
gameVersion = "1.60.1"

[[sections]]
id = "gnomeregan"
title = "Gnomeregan"
keywords = ["gnomer"]
body = '''
- Level 29-38.
'''`);
  fs.writeFileSync(snapshotFile, JSON.stringify({
    sections: {
      character: { name: 'Sharp', class: 'Hunter', level: 24 },
      bank: { seenAt: '2026-12-01 12:00', items: [{ name: 'Wool', count: 40 }] },
    },
    topics,
  }));

  const child = spawn(process.execPath, [START, '--context-mcp-server', snapshotFile], { stdio: ['pipe', 'pipe', 'pipe'] });
  const pending = [];
  const waiters = [];
  let buf = '';
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      let msg;
      try { msg = JSON.parse(line); } catch { continue; } // stdout must carry only JSON-RPC
      const w = waiters.shift();
      if (w) w(msg); else pending.push(msg);
    }
  });
  const next = () => (pending.length ? Promise.resolve(pending.shift()) : new Promise((r) => waiters.push(r)));
  const rpc = (msg) => child.stdin.write(`${JSON.stringify(msg)}\n`);

  try {
    // Handshake: the client's protocol version comes back untouched.
    rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {} } });
    const init = await next();
    assert.equal(init.id, 1);
    assert.equal(init.result.protocolVersion, '2025-03-26');
    assert.equal(init.result.serverInfo.name, 'forever');
    assert.deepEqual(init.result.capabilities.tools, {});
    // A notification (no id) is never answered: the next reply is id 2's.
    rpc({ jsonrpc: '2.0', method: 'notifications/initialized' });

    // The tool list is filtered to the data sources present on this snapshot, MCP-shaped.
    rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const listed = await next();
    assert.equal(listed.id, 2);
    assert.deepEqual(
      [...listed.result.tools.map((t) => t.name)].sort(),
      ['get_bank', 'get_context_index', 'get_guide_topic', 'get_wiki_page', 'lookup_glossary', 'search_wiki'],
    );
    assert.ok(listed.result.tools.every((t) => t.inputSchema?.type === 'object'), 'schemas ride along');
    assert.ok(TOOL_NAMES.includes('get_bank'));

    // A pull comes back with the same staleness header and JSON as in-process.
    rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_bank', arguments: {} } });
    const pulled = await next();
    assert.equal(pulled.id, 3);
    const text = pulled.result.content[0].text;
    assert.equal(pulled.result.content[0].type, 'text');
    assert.match(text, /^bank: last opened \d+ days ago\n/);
    assert.equal(JSON.parse(text.split('\n')[1]).bank.items[0].name, 'Wool');

    // The guide topic comes fenced, like in-process.
    rpc({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'get_guide_topic', arguments: { topic: 'gnomer' } } });
    const topic = await next();
    assert.ok(topic.result.content[0].text.includes('Gnomeregan'));
    assert.ok(topic.result.content[0].text.includes('<forever-guide>'));

    // An unknown tool names itself; an unknown method is a JSON-RPC error.
    rpc({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'get_not_a_tool' } });
    const unknown = await next();
    assert.match(unknown.result.content[0].text, /^\[Unknown tool: get_not_a_tool/);
    rpc({ jsonrpc: '2.0', id: 6, method: 'resources/list' });
    const nope = await next();
    assert.equal(nope.id, 6);
    assert.equal(nope.error.code, -32601);
  } finally {
    // The CLI is done: pipe closes, the child removes the snapshot and exits 0.
    child.stdin.end();
  }
  const code = await new Promise((r) => child.on('close', (c) => r(c)));
  assert.equal(code, 0);
  assert.ok(!fs.existsSync(snapshotFile), 'the child removed the snapshot');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('contextMcpSpawn: this program with the snapshot flag', () => {
  const s = contextMcpSpawn('C:/tmp/snap.json');
  assert.equal(s.command, process.execPath);
  const entry = process.argv[1] && /\.m?js$/i.test(String(process.argv[1])) ? [process.argv[1]] : [];
  assert.deepEqual(s.args, [...entry, '--context-mcp-server', 'C:/tmp/snap.json']);
});

test('contextMcpPayload: the full section snapshot plus the topics guide', () => {
  const topics = { meta: { date: '2026-11-15' }, sections: [{ id: 'x', title: 'X', keywords: [], always: false, text: 'x', plain: ' x ' }] };
  const dp = contextServer({ id: 'r1', context: { character: { name: 'S' }, quests: [] } }, { topics });
  const payload = contextMcpPayload(dp);
  assert.deepEqual(payload.sections, { character: { name: 'S' }, quests: [] });
  assert.deepEqual(payload.stale, [], 'nothing is stale without the addon saying so');
  assert.deepEqual(payload.topics, topics);
  const staleDp = contextServer({ id: 'r3', context: { bank: [] }, staleResolved: ['bank'] });
  assert.deepEqual(contextMcpPayload(staleDp).stale, ['bank'], 'the child must announce stale sections like the app');
  const none = contextMcpPayload(contextServer({ id: 'r2', context: {} }));
  assert.deepEqual(none.sections, {});
  assert.equal(none.topics, null);
});

test('claude-code args: the context MCP server rides on --mcp-config and --allowedTools', () => {
  const withMcp = claudeCodeArgs({ model: 'sonnet' }, 'sys.txt', false, { mcpConfig: 'mcp.json' });
  assert.deepEqual(
    withMcp.slice(withMcp.indexOf('--tools'), withMcp.indexOf('--tools') + 4),
    ['--tools', '', '--allowedTools', 'mcp__forever'],
    'built-in tools stay off; the MCP server is the one allowed tool',
  );
  assert.equal(withMcp[withMcp.indexOf('--mcp-config') + 1], 'mcp.json');
  assert.ok(withMcp.includes('--strict-mcp-config'), 'no other MCP servers');

  const both = claudeCodeArgs({ model: 'sonnet' }, 'sys.txt', false, { webSearch: true, mcpConfig: 'mcp.json' });
  assert.equal(both[both.indexOf('--allowedTools') + 1], 'WebSearch,WebFetch,mcp__forever', 'search and context tools allowed together');

  const plain = claudeCodeArgs({ model: 'sonnet' }, 'sys.txt', false, {});
  assert.ok(!plain.includes('--mcp-config') && !plain.includes('--allowedTools'), 'without a data plane, nothing MCP');
});

test('codex args: the context MCP server rides in mcp_servers config', () => {
  const args = codexArgs({ model: 'default' }, {
    instructionsFile: 'a', outFile: 'b', workDir: 'c', webSearch: false,
    mcp: { command: 'C:\\Program Files\\nodejs\\node.exe', args: ['C:/Users/Ana Pérez/main.js', '--context-mcp-server', 'C:/tmp/snap.json'] },
  });
  const configs = args.filter((_, i) => args[i - 1] === '-c');
  assert.ok(configs.includes("mcp_servers.forever.command='C:/Program Files/nodejs/node.exe'"), 'TOML literal: backslashes become forward slashes');
  assert.ok(configs.includes("mcp_servers.forever.args=['C:/Users/Ana Pérez/main.js','--context-mcp-server','C:/tmp/snap.json']"));

  const plain = codexArgs({ model: 'default' }, { instructionsFile: 'a', outFile: 'b', workDir: 'c', webSearch: false });
  assert.ok(plain.every((a) => !String(a).includes('mcp_servers')), 'without a data plane, no MCP config');

  // A path with an apostrophe survives: a literal string cannot hold one, so
  // it falls back to a multi-line literal ('''...''') instead of being cut.
  const weird = codexArgs({ model: 'default' }, {
    instructionsFile: 'a', outFile: 'b', workDir: 'c', webSearch: false,
    mcp: { command: "C:\\Users\\O'Brien\\node.exe", args: ["C:/Users/O'Brien/app/main.js", '--context-mcp-server', 'C:/tmp/snap.json'] },
  });
  const weirdConfigs = weird.filter((_, i) => weird[i - 1] === '-c');
  assert.ok(weirdConfigs.includes("mcp_servers.forever.command='''C:/Users/O'Brien/node.exe'''"));
  assert.ok(weirdConfigs.includes("mcp_servers.forever.args=['''C:/Users/O'Brien/app/main.js''','--context-mcp-server','C:/tmp/snap.json']"));
});