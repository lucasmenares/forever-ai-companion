// The API provider tool loops, driven by a scripted model: a fake client that
// emits tool_use sequences — happy path, many rounds, pause_turn, refusal, and
// an OpenAI-compatible endpoint that refuses tools failing the question.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { ask, runToolLoop, TOOL_ROUNDS_MAX } from '../src/providers.js';
import { contextServer } from '../src/context-tools.js';
import { buildMessages, buildSystem } from '../src/prompt.js';
import { env, loadConfig, wowPaths } from '../src/config.js';
import { install } from '../src/install.js';
import { handleRequest } from '../src/watcher.js';
import { t } from '../src/i18n.js';

// handleRequest reads and writes price files under env.dataDir: without this the
// tests below leave a fake "not installed" note in the app's real data folder.
env.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-loop-data-'));

const toolReq = () => ({
  id: 'r1',
  question: 'What is my wool worth?',
  history: [{ q: 'hi', a: 'hello' }],
  context: {
    character: { name: 'Sharp', level: 24 },
    gear: [{ slot: 'MainHand', name: 'Sharp Sword' }],
    bank: { seenAt: '2026-12-01 12:00', items: [{ name: 'Wool', count: 40 }] },
  },
});

const usage = (input, cached, output) => ({ input_tokens: input, cache_read_input_tokens: cached, cache_creation_input_tokens: 0, output_tokens: output });

const anthropicCfg = ({ webSearch = false, ...over } = {}) => ({
  provider: 'anthropic',
  timeoutMs: 5000,
  webSearch,
  contextTools: true,
  anthropic: { model: 'claude-test-1-1', maxTokens: 100, effort: 'low', apiKey: 'sk-test', fallbacks: false, ...over },
});

// A scripted Anthropic client: each create() consumes the next step (a
// response object, or a fn(params) for dynamic answers). The messages are
// snapshotted: every send passes a fresh messages array.
function scriptedAnthropic(script) {
  const calls = [];
  let i = 0;
  return {
    calls,
    messages: {
      create: async (params) => {
        calls.push({ ...params, messages: params.messages.map((m) => ({ ...m })) });
        const step = script[Math.min(i, script.length - 1)];
        i++;
        return typeof step === 'function' ? step(params, calls.length) : structuredClone(step);
      },
    },
  };
}

test('anthropic: happy path — pull a section, answer, usage summed over turns', async () => {
  const client = scriptedAnthropic([
    { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'get_bank', input: {} }], usage: usage(100, 0, 5), model: 'm1' },
    { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Wool sells at 1s50c.' }], usage: usage(200, 100, 7), model: 'm2' },
  ]);
  const dp = contextServer(toolReq());
  const out = await ask(anthropicCfg(), 'SYS', [{ role: 'user', content: 'Q' }], toolReq(), dp, { client });
  assert.equal(out.text, 'Wool sells at 1s50c.');
  assert.equal(out.model, 'm2');
  assert.deepEqual(out.usage, { input: 400, cached: 100, output: 12 });

  const first = client.calls[0];
  assert.ok(first.tools.map((x) => x.name).includes('get_bank'));
  assert.ok(!first.tools.map((x) => x.name).includes('get_pet'), 'unavailable sections are filtered out');
  assert.match(first.system[0].text, /## Character data tools/);
  assert.match(first.system[0].text, /get_gear/);
  assert.equal(first.system[0].cache_control.type, 'ephemeral');

  const second = client.calls[1];
  assert.equal(second.messages.length, 3);
  assert.equal(second.messages[1].role, 'assistant');
  assert.deepEqual(second.messages[1].content[0], { type: 'tool_use', id: 't1', name: 'get_bank', input: {} });
  assert.equal(second.messages[2].role, 'user');
  const result = second.messages[2].content[0];
  assert.equal(result.type, 'tool_result');
  assert.equal(result.tool_use_id, 't1');
  assert.match(result.content, /^bank: last opened \d+ days ago\n\{"/);
  assert.equal(dp.stats().calls, 1);
});

test('anthropic: many tool rounds in a row keep working — no data limits', async () => {
  const script = [];
  for (let i = 0; i < TOOL_ROUNDS_MAX - 1; i++) {
    script.push({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: `t${i}`, name: 'get_bank', input: { filter: `item${i}` } }], usage: usage(10, 0, 1), model: 'm' });
  }
  script.push({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done' }], usage: usage(10, 0, 1), model: 'm' });
  const client = scriptedAnthropic(script);
  const dp = contextServer(toolReq());
  const out = await ask(anthropicCfg(), 'S', [{ role: 'user', content: 'Q' }], toolReq(), dp, { client });
  assert.equal(out.text, 'Done');
  assert.equal(dp.stats().calls, TOOL_ROUNDS_MAX - 1, 'every distinct pull served');
  for (const k of [1, 3, TOOL_ROUNDS_MAX - 1]) {
    const result = client.calls[k].messages.at(-1).content[0].content;
    assert.match(result, /^bank: last opened \d+ days ago · nothing matches/);
    assert.ok(!/truncated/i.test(result));
  }
});

test('anthropic: a runaway tool loop is stopped — one forced round answers with what it has', async () => {
  let n = 0;
  const client = scriptedAnthropic([
    (params) => (params.tools === undefined
      ? { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Answering with what I have.' }], usage: usage(10, 0, 1), model: 'm' }
      : { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: `t${n}`, name: 'get_bank', input: { filter: `q${n++}` } }], usage: usage(10, 0, 1), model: 'm' }),
  ]);
  const dp = contextServer(toolReq());
  const out = await ask(anthropicCfg(), 'S', [{ role: 'user', content: 'Q' }], toolReq(), dp, { client });
  assert.equal(client.calls.length, TOOL_ROUNDS_MAX + 1, 'the cap, plus one forced final round');
  assert.equal(dp.stats().calls, TOOL_ROUNDS_MAX);
  assert.equal(client.calls.at(-1).tools, undefined, 'the forced round drops the tools entirely');
  assert.equal(out.text, 'Answering with what I have.');
});

test('anthropic: a model that ignores even the forced round still owes its last words', async () => {
  let n = 0;
  const toolUse = (text) => ({
    stop_reason: 'tool_use',
    content: [...(text ? [{ type: 'text', text }] : []), { type: 'tool_use', id: `t${n++}`, name: 'get_travel', input: {} }],
    usage: usage(10, 0, 1),
    model: 'm',
  });
  const client = scriptedAnthropic([
    (params) => (params.tools === undefined ? toolUse() : toolUse('Let me check the map again.')),
  ]);
  const out = await ask(anthropicCfg(), 'S', [{ role: 'user', content: 'Q' }], toolReq(), contextServer(toolReq()), { client });
  assert.equal(out.text, 'Let me check the map again.', 'the text from the earlier rounds is not lost');
});

test('anthropic: pause_turn interleaved with tool calls', async () => {
  const pauseContent = [{ type: 'text', text: 'searching the web...' }];
  const client = scriptedAnthropic([
    { stop_reason: 'pause_turn', content: pauseContent, usage: usage(50, 0, 2), model: 'm' },
    { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'get_gear', input: {} }], usage: usage(60, 0, 2), model: 'm' },
    { stop_reason: 'end_turn', content: [{ type: 'text', text: 'The sword, pal.' }], usage: usage(70, 0, 2), model: 'm' },
  ]);
  const out = await ask(anthropicCfg(), 'S', [{ role: 'user', content: 'Q' }], toolReq(), contextServer(toolReq()), { client });
  assert.equal(out.text, 'The sword, pal.');
  // Each send pins its last message so the next round hits the prompt cache.
  assert.deepEqual(client.calls[1].messages[1], {
    role: 'assistant',
    content: [{ type: 'text', text: 'searching the web...', cache_control: { type: 'ephemeral' } }],
  });
  assert.equal(client.calls[2].messages.length, 4);
  assert.equal(client.calls[2].messages[3].content[0].type, 'tool_result');
  assert.equal(client.calls[2].messages[3].content[0].cache_control.type, 'ephemeral');
});

test('anthropic: web search pauses share the tool round cap', async () => {
  const pause = { stop_reason: 'pause_turn', content: [{ type: 'text', text: 'searching the web...' }], usage: usage(5, 0, 1), model: 'm' };
  const script = [];
  for (let i = 0; i < 3; i++) script.push({ ...pause });
  for (let i = TOOL_ROUNDS_MAX - 3; i > 0; i--) {
    script.push({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: `t${i}`, name: 'get_bank', input: { filter: `f${i}` } }], usage: usage(5, 0, 1), model: 'm' });
  }
  script.push({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Answering with what the pauses and pulls gave me.' }], usage: usage(5, 0, 1), model: 'm' });
  const client = scriptedAnthropic(script);
  const dp = contextServer(toolReq());
  const out = await ask(anthropicCfg(), 'S', [{ role: 'user', content: 'Q' }], toolReq(), dp, { client });
  assert.equal(out.text, 'Answering with what the pauses and pulls gave me.');
  // Initial send + one send per round (3 pauses + 5 pulls = the cap), where the
  // last one is forced to answer: the pauses counted against the cap.
  assert.equal(client.calls.length, 1 + TOOL_ROUNDS_MAX);
  assert.equal(dp.stats().calls, TOOL_ROUNDS_MAX - 3, 'the pauses took room from the pulls');
  assert.equal(client.calls.at(-1).tools, undefined, 'the forced round drops the tools, web search included');
});

test('anthropic: refusal errors and max_tokens keeps the [...] suffix', async () => {
  const refused = scriptedAnthropic([{ stop_reason: 'refusal', content: [], usage: usage(1, 0, 1), model: 'm' }]);
  await assert.rejects(
    ask(anthropicCfg(), 'S', [{ role: 'user', content: 'Q' }], toolReq(), contextServer(toolReq()), { client: refused }),
    { message: t('refused') },
  );

  const clipped = scriptedAnthropic([{ stop_reason: 'max_tokens', content: [{ type: 'text', text: 'The best is' }], usage: usage(1, 0, 9), model: 'm' }]);
  const out = await ask(anthropicCfg(), 'S', [{ role: 'user', content: 'Q' }], toolReq(), null, { client: clipped });
  assert.equal(out.text, 'The best is [...]');
});

test('anthropic: web search tools still ride along when search is on', async () => {
  const client = scriptedAnthropic([{ stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }], usage: usage(1, 0, 1), model: 'm' }]);
  await ask(anthropicCfg({ webSearch: true }), 'S', [{ role: 'user', content: 'Q' }], toolReq(), contextServer(toolReq()), { client });
  const types = client.calls[0].tools.map((x) => x.type || x.name);
  assert.ok(types.includes('web_search_20260209'), 'server-side search first');
  assert.ok(types.includes('get_context_index'), 'context tools after');
});

test('anthropic: without a data plane the request carries no tools', async () => {
  const client = scriptedAnthropic([{ stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }], usage: usage(1, 0, 1), model: 'm' }]);
  await ask(anthropicCfg(), 'PLAIN', [{ role: 'user', content: 'Q' }], toolReq(), null, { client });
  assert.equal(client.calls[0].tools, undefined);
  assert.equal(client.calls[0].system[0].text, 'PLAIN');
  assert.equal(client.calls[0].messages.length, 1);
});

// --- The loop driver ---------------------------------------------------------

test('tool loop driver: the cap drops the tools on the final round, deduplicates repeats, and tracks usage', async () => {
  const sends = [];
  let n = 0;
  const send = async (convo, { noTools } = {}) => {
    sends.push({ convo, noTools });
    if (noTools) return { stop: 'done', text: '', usage: { input: 1, cached: 0, output: 1 }, toolCalls: [], resume: null, raw: null };
    return {
      stop: 'tool_use',
      text: n === 0 ? 'thinking...' : '',
      usage: { input: 2, cached: 0, output: 1 },
      toolCalls: [{ id: '', name: 'get_bank', args: { filter: `k${n++}` } }],
      resume: { role: 'assistant', content: 'm' },
      raw: null,
    };
  };
  const served = [];
  const out = await runToolLoop({
    send,
    toolMessages: (results) => [{ role: 'tool', tool_call_id: results[0].id, content: results[0].text }],
    execute: async (name) => { served.push(name); return 'data'; },
    messages: [{ role: 'user', content: 'Q' }],
  });
  assert.equal(sends.length, TOOL_ROUNDS_MAX + 1, 'initial send, one per round, plus the forced final one');
  assert.equal(sends.at(-1).noTools, true);
  assert.equal(served.length, TOOL_ROUNDS_MAX);
  assert.deepEqual(out.usage, { input: 2 * TOOL_ROUNDS_MAX + 1, cached: 0, output: TOOL_ROUNDS_MAX + 1 });
  assert.equal(out.text, 'thinking...', 'the last words along the way');
  assert.deepEqual(sends[1].convo, [
    { role: 'user', content: 'Q' },
    { role: 'assistant', content: 'm' },
    { role: 'tool', tool_call_id: 'tool_0', content: 'data' },
  ]);

  // Duplicate identical call is nudged instead of re-executing.
  let dupStep = 0;
  const dupExecuted = [];
  const dupSeen = [];
  const dupOut = await runToolLoop({
    send: async (convo) => {
      dupSeen.push(convo);
      if (dupStep < 2) {
        return {
          stop: 'tool_use',
          toolCalls: [{ id: `d${dupStep++}`, name: 'get_gear', args: { b: 2, a: 1 } }],
          resume: { role: 'assistant', content: null },
        };
      }
      return { stop: 'done', text: 'Answered after nudge.' };
    },
    toolMessages: (results) => results.map((r) => ({ role: 'tool', tool_call_id: r.id, content: r.text })),
    execute: async (name) => { dupExecuted.push(name); return 'gear-json'; },
    messages: [{ role: 'user', content: 'Q' }],
  });
  assert.equal(dupOut.text, 'Answered after nudge.');
  assert.equal(dupExecuted.length, 1, 'identical repeat call is not re-executed');
  assert.match(dupSeen[2].at(-1).content, /Already called get_gear/);
});

// --- OpenAI-compatible ------------------------------------------------------

const openaiCfg = (baseUrl, over = {}) => ({
  provider: 'openai',
  timeoutMs: 5000,
  contextTools: true,
  openai: { baseUrl, model: 'test-model', apiKey: 'k', ...over },
});

const openaiResponse = (body, status = 200) => new Response(JSON.stringify(body), { status });

test('openai-compatible: a tool loop with usage accumulated', async () => {
  const bodies = [];
  const replies = [
    // The question: one tool call.
    { choices: [{ message: { tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_bank', arguments: '{}' } }] } }], usage: { prompt_tokens: 100, completion_tokens: 5, total_tokens: 105 } },
    // After the tool result: the answer.
    { choices: [{ message: { content: 'Sell it in Stormwind.' } }], usage: { prompt_tokens: 150, completion_tokens: 8, total_tokens: 158 } },
  ];
  let n = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    bodies.push(JSON.parse(init.body));
    return openaiResponse(replies[Math.min(n++, replies.length - 1)]);
  };
  try {
    const out = await ask(openaiCfg('https://a.test/v1'), 'SYS', [{ role: 'user', content: 'Q' }], toolReq(), contextServer(toolReq()));
    assert.equal(out.text, 'Sell it in Stormwind.');
    assert.deepEqual(out.usage, { input: 250, cached: 0, output: 13 }, 'usage from both loop turns');
    assert.ok(bodies[0].tools.map((x) => x.function.name).includes('get_bank'));
    assert.match(bodies[0].messages[0].content, /## Character data tools/);
    const toolTurn = bodies[1].messages.at(-1);
    assert.equal(toolTurn.role, 'tool');
    assert.equal(toolTurn.tool_call_id, 'c1');
    assert.match(toolTurn.content, /^bank: last opened \d+ days ago\n\{"/);

    // Second question of the session: the tools come again.
    await ask(openaiCfg('https://a.test/v1'), 'SYS', [{ role: 'user', content: 'Q2' }], toolReq(), contextServer(toolReq()));
    assert.equal(bodies.length, 3);
    assert.ok(bodies[2].tools.map((x) => x.function.name).includes('get_context_index'));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('openai-compatible: an endpoint that refuses tools falls back to full inline context; other 400s fail', async () => {
  const bodies = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const body = init ? JSON.parse(init.body) : null;
    bodies.push(body);
    if (body?.tools) return openaiResponse({ error: { message: 'tools are not supported' } }, 400);
    return openaiResponse({ choices: [{ message: { content: 'Answered inline.' } }], usage: { prompt_tokens: 40, completion_tokens: 4, total_tokens: 44 } });
  };
  try {
    const cfg = openaiCfg('https://b.test/v1');
    const req = toolReq();
    const forked = buildMessages(req, { contextTools: true });
    const out = await ask(cfg, 'SYS', forked, req, contextServer(req), { fallbackSystem: 'INLINE_SYS' });
    assert.equal(out.text, 'Answered inline.');
    assert.equal(bodies.length, 2, 'retries once without tools');
    assert.ok(bodies[0].tools.length > 0);
    assert.equal(bodies[1].tools, undefined);
    assert.equal(bodies[1].messages[0].content, 'INLINE_SYS');
    assert.ok(bodies[1].messages.at(-1).content.includes('"bank"'), 'fallback includes full inline context');

    // Unrelated HTTP 400 still fails immediately without fallback.
    bodies.length = 0;
    globalThis.fetch = async (url, init) => {
      bodies.push(init ? JSON.parse(init.body) : null);
      return openaiResponse({ error: { message: 'max_tokens must be positive' } }, 400);
    };
    await assert.rejects(ask(cfg, 'SYS', forked, req, contextServer(req)), /HTTP 400/);
    assert.equal(bodies.length, 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('openai-compatible: malformed JSON tool args return a retryable tool error instead of silent {}', async () => {
  const bodies = [];
  const replies = [
    { choices: [{ message: { tool_calls: [{ id: 'bad1', type: 'function', function: { name: 'get_bank', arguments: '{not-valid-json' } }] } }], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } },
    { choices: [{ message: { content: 'Fixed and answered.' } }], usage: { prompt_tokens: 20, completion_tokens: 3, total_tokens: 23 } },
  ];
  let n = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    bodies.push(JSON.parse(init.body));
    return openaiResponse(replies[Math.min(n++, replies.length - 1)]);
  };
  try {
    const dp = contextServer(toolReq());
    const out = await ask(openaiCfg('https://badargs.test/v1'), 'S', [{ role: 'user', content: 'Q' }], toolReq(), dp);
    assert.equal(out.text, 'Fixed and answered.');
    assert.equal(dp.stats().calls, 0, 'broken JSON never executed the tool with silent {}');
    assert.match(bodies[1].messages.at(-1).content, /Invalid JSON arguments for get_bank/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('openai-compatible: a model that skips the tools still answers, and tools stay on', async () => {
  const bodies = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    bodies.push(init ? JSON.parse(init.body) : null);
    return openaiResponse({ choices: [{ message: { content: 'Answered without pulling anything.' } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
  };
  try {
    const cfg = openaiCfg('https://d.test/v1');
    const req = toolReq();
    const out = await ask(cfg, 'S', [{ role: 'user', content: 'Q' }], req, contextServer(req));
    assert.equal(out.text, 'Answered without pulling anything.');
    await ask(cfg, 'S', [{ role: 'user', content: 'Q' }], req, contextServer(req));
    assert.ok(bodies[1].tools, 'the tools are offered again on the next question');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('openai-compatible: a runaway tool loop is stopped — the forced round answers with what it has', async () => {
  const bodies = [];
  const toolCalls = {
    choices: [{ message: { tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_travel', arguments: '{}' } }] } }],
    usage: { prompt_tokens: 11, completion_tokens: 1, total_tokens: 12 },
  };
  const replies = [];
  // The initial call and every round but the last keep calling tools.
  for (let i = 0; i < TOOL_ROUNDS_MAX; i++) replies.push({ ...toolCalls });
  replies.push({ choices: [{ message: { content: 'Answering with what I have.' } }], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } });
  let n = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    bodies.push(init ? JSON.parse(init.body) : null);
    return openaiResponse(replies[Math.min(n++, replies.length - 1)]);
  };
  try {
    const out = await ask(openaiCfg('https://e.test/v1'), 'S', [{ role: 'user', content: 'Q' }], toolReq(), contextServer(toolReq()));
    assert.equal(out.text, 'Answering with what I have.');
    assert.equal(bodies.length, 1 + TOOL_ROUNDS_MAX, 'initial call + one send per round, cap enforced');
    assert.equal(bodies.at(-1).tools, undefined, 'the forced round drops the tools entirely (portable across servers)');
    assert.equal(bodies.at(-1).tool_choice, undefined);
    assert.deepEqual(
      out.usage,
      { input: 11 * TOOL_ROUNDS_MAX + 10, cached: 0, output: TOOL_ROUNDS_MAX + 2 },
      'usage summed across every turn of the loop',
    );
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('openai-compatible: calls without ids pair up, only wire fields replay (plus the reasoning trace)', async () => {
  const bodies = [];
  const replies = [
    // An id-less tool call plus a reasoning trace some servers attach.
    { choices: [{ message: { content: null, reasoning_content: 'thinking...', tool_calls: [{ type: 'function', function: { name: 'get_bank', arguments: '{}' } }] } }], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } },
    { choices: [{ message: { content: 'Wool sells at 1s50c.' } }], usage: { prompt_tokens: 15, completion_tokens: 3, total_tokens: 18 } },
  ];
  let n = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    bodies.push(init ? JSON.parse(init.body) : null);
    return openaiResponse(replies[Math.min(n++, replies.length - 1)]);
  };
  try {
    const out = await ask(openaiCfg('https://f.test/v1'), 'S', [{ role: 'user', content: 'Q' }], toolReq(), contextServer(toolReq()));
    assert.equal(out.text, 'Wool sells at 1s50c.');
    const assistant = bodies[1].messages[2];
    assert.equal(assistant.role, 'assistant');
    assert.equal(assistant.content, null);
    assert.equal(assistant.reasoning_content, 'thinking...', 'the reasoning trace comes back so the model does not re-think');
    assert.deepEqual(assistant.tool_calls, [{ id: 'call_0', type: 'function', function: { name: 'get_bank', arguments: '{}' } }], 'a missing id gets a stable one');
    assert.equal(bodies[1].messages[3].tool_call_id, 'call_0', 'the tool result answers the generated id');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('openai-compatible: every request of a tool loop gets its own timeout', async () => {
  // Each 250ms round fits timeoutMs; two back to back do not.
  const replies = [
    { choices: [{ message: { tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_bank', arguments: '{}' } }] } }], usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 } },
    { choices: [{ message: { content: 'Wool sells at 1s50c.' } }], usage: { prompt_tokens: 12, completion_tokens: 2, total_tokens: 14 } },
  ];
  let n = 0;
  const startedAt = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (url, init) => {
    startedAt.push(Date.now());
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(openaiResponse(replies[Math.min(n++, replies.length - 1)])), 250);
      init.signal.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(new DOMException('The operation timed out.', 'TimeoutError'));
      });
    });
  };
  try {
    const cfg = { ...openaiCfg('https://g.test/v1'), timeoutMs: 400 };
    const out = await ask(cfg, 'S', [{ role: 'user', content: 'Q' }], toolReq(), contextServer(toolReq()));
    assert.equal(out.text, 'Wool sells at 1s50c.');
    assert.equal(startedAt.length, 2);
    assert.ok(startedAt[1] - startedAt[0] >= 200, 'the rounds run one after another, so a shared deadline would be exceeded');
  } finally {
    globalThis.fetch = realFetch;
  }
});

// --- The whole question, through the watcher ---------------------------------

test('end to end: a request with the data tools on forks the context and the model pulls the rest', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'faic-wow-'));
  fs.mkdirSync(path.join(dir, 'Interface', 'AddOns'), { recursive: true });
  const cfg = { ...loadConfig(path.join(os.tmpdir(), 'no-config.json')), wowDir: dir, slots: 2, signals: 3, provider: 'openai', contextTools: true, timeoutMs: 5000 };
  cfg.openai = { baseUrl: 'REPLACED', model: 'scripted' };
  install(cfg, { log: () => {}, resetState: false });

  const bodies = [];
  const replies = [
    { choices: [{ message: { tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_bank', arguments: '{}' } }] } }], usage: { prompt_tokens: 50, completion_tokens: 5, total_tokens: 55 } },
    { choices: [{ message: { content: 'Wool sells for about 1s50c.' } }], usage: { prompt_tokens: 80, completion_tokens: 6, total_tokens: 86 } },
  ];
  let step = 0;
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      bodies.push(JSON.parse(raw));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(replies[Math.min(step++, replies.length - 1)]));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  cfg.openai.baseUrl = `http://127.0.0.1:${srv.address().port}/v1`;

  const logs = [];
  const events = [];
  const req = {
    id: 'e2e-1', sig: 2, question: 'What is my wool worth?',
    context: {
      character: { name: 'Sharp', class: 'Hunter', level: 24 },
      position: { zone: 'Stormwind' },
      bank: { seenAt: '2026-12-01 12:00', items: [{ name: 'Wool', count: 40 }] },
    },
    history: [],
  };
  try {
    const state = { nextSig: 1, answers: [], processed: [] };
    const answer = await handleRequest(req, {
      cfg, paths: wowPaths(dir), state, system: buildSystem(''), save: () => {}, log: (m) => logs.push(m),
      onEvent: (e) => events.push(e),
    });
    assert.ok(answer.ok);
    assert.equal(answer.answer, 'Wool sells for about 1s50c.');
    assert.deepEqual(answer.tokens, { i: 130, c: 0, o: 11 }, 'usage summed over the loop turns');

    assert.deepEqual(events[0], { type: 'question', id: 'e2e-1', who: 'Sharp (Hunter 24)', chat: null, question: 'What is my wool worth?' });
    assert.equal(events[1].type, 'think', 'each model round reports its duration');
    assert.equal(events[1].id, 'e2e-1');
    assert.ok(events[1].seconds >= 0);
    assert.deepEqual(events[2], { type: 'tool', id: 'e2e-1', tool: 'get_bank' }, 'each pull is reported as it happens');
    assert.equal(events[3].type, 'think');
    assert.equal(events[4].type, 'answer');

    const firstReal = bodies[0];
    const userJson = firstReal.messages.at(-1).content;
    assert.ok(userJson.includes('"character"') && userJson.includes('"position"'));
    assert.ok(!userJson.includes('"bank"'));
    assert.match(firstReal.messages[0].content, /## Character data tools/);
    const toolTurn = bodies[1].messages.at(-1);
    assert.equal(toolTurn.role, 'tool');
    assert.match(toolTurn.content, /^bank: last opened \d+ days ago\n\{"bank":/);

    const inbox = fs.readFileSync(path.join(wowPaths(dir).slotDir(1), 'Inbox.lua'), 'utf8');
    assert.ok(inbox.includes('Wool sells for about 1s50c.'));
    assert.ok(logs.some((m) => /Context tools: 1 call\(s\), \d+\.\d KB served/.test(m)));
  } finally {
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('end to end: the session log replays earlier turns, harness-style', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'faic-wow-'));
  fs.mkdirSync(path.join(dir, 'Interface', 'AddOns'), { recursive: true });
  const cfg = { ...loadConfig(path.join(os.tmpdir(), 'no-config.json')), wowDir: dir, slots: 2, signals: 3, provider: 'openai', contextTools: true, timeoutMs: 5000 };
  cfg.openai = { baseUrl: 'REPLACED', model: 'scripted' };
  install(cfg, { log: () => {}, resetState: false });

  const q1 = 'What is my wool worth?';
  const a1 = 'Wool sells for about 1s50c.';
  const bodies = [];
  const replies = [
    { choices: [{ message: { content: a1 } }], usage: { prompt_tokens: 50, completion_tokens: 5, total_tokens: 55 } },
    { choices: [{ message: { content: 'Still about 1s50c, pal.' } }], usage: { prompt_tokens: 90, completion_tokens: 6, total_tokens: 96 } },
  ];
  let step = 0;
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      bodies.push(JSON.parse(raw));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(replies[Math.min(step++, replies.length - 1)]));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  cfg.openai.baseUrl = `http://127.0.0.1:${srv.address().port}/v1`;

  const chat = { id: 7, title: 'Wool' };
  const base = {
    charKey: 'Sharp-Forever',
    chat,
    context: { character: { name: 'Sharp', class: 'Hunter', level: 24 } },
  };
  try {
    const state = { nextSig: 1, answers: [], processed: [] };
    const opts = { cfg, paths: wowPaths(dir), state, system: buildSystem(''), save: () => {}, log: () => {} };

    // First question of the chat: no session yet, plain one-shot shape.
    await handleRequest({ ...base, id: 's1', sig: 1, question: q1, history: [] }, opts);
    assert.deepEqual(bodies[0].messages.filter((m) => m.role !== 'system').length, 1, 'nothing replayed before the first turn');
    assert.equal(state.chats['Sharp-Forever|7'].turns.length, 1, 'the answered turn joined the log');

    // Second question: the addon sends the first turn inline (as it always
    // does); the log aligns and the model sees the same turn as messages.
    await handleRequest({ ...base, id: 's2', sig: 2, question: 'And linen?', history: [{ q: q1, a: a1 }] }, opts);
    const second = bodies[1].messages.filter((m) => m.role !== 'system');
    assert.deepEqual(second[0], { role: 'user', content: q1 });
    assert.deepEqual(second[1], { role: 'assistant', content: a1 });
    assert.ok(second.at(-1).content.includes('And linen?'), 'the new question comes last');

    // The log grows; a follow-up asked before the answers reached the game
    // (empty inline history, same chat id) keeps replaying the whole log.
    assert.equal(state.chats['Sharp-Forever|7'].turns.length, 2);
    await handleRequest({ ...base, id: 's3', sig: 3, question: 'Fresh chat?', history: [] }, opts);
    assert.equal(state.chats['Sharp-Forever|7'].turns.length, 3);
    assert.ok(bodies[2].messages.some((m) => m.content === q1), 'earlier turns still replay');
  } finally {
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- Provider failures --------------------------------------------------------

// A question whose provider fails once still reaches the player: the app
// retries transient failures on its own instead of surfacing the error.
test('a transient provider failure is retried without bothering the player', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'faic-wow-'));
  fs.mkdirSync(path.join(dir, 'Interface', 'AddOns'), { recursive: true });
  const cfg = { ...loadConfig(path.join(os.tmpdir(), 'no-config.json')), wowDir: dir, slots: 2, signals: 3, provider: 'openai', contextTools: false, timeoutMs: 5000, providerRetries: [10] };
  cfg.openai = { baseUrl: 'REPLACED', model: 'scripted' };
  install(cfg, { log: () => {}, resetState: false });

  const bodies = [];
  let hits = 0;
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      bodies.push(JSON.parse(raw));
      hits++;
      if (hits === 1) {
        res.writeHead(502, { 'content-type': 'text/plain' });
        res.end('bad gateway');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'Wool sells for about 1s50c.' } }], usage: { prompt_tokens: 50, completion_tokens: 5, total_tokens: 55 } }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  cfg.openai.baseUrl = `http://127.0.0.1:${srv.address().port}/v1`;

  const logs = [];
  try {
    const state = { nextSig: 1, answers: [], processed: [] };
    const answer = await handleRequest({ id: 'retry-1', sig: 1, question: 'What is my wool worth?', context: { character: { name: 'Sharp' } }, history: [] }, {
      cfg, paths: wowPaths(dir), state, system: buildSystem(''), save: () => {}, log: (m) => logs.push(m),
    });
    assert.ok(answer.ok, answer.answer);
    assert.equal(answer.answer, 'Wool sells for about 1s50c.');
    assert.equal(bodies.length, 2, 'the question went out twice');
    assert.ok(logs.some((m) => m.includes('Provider failed (attempt 1)') && m.includes('retrying in 0 s')), logs.join('\n'));
  } finally {
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a fatal provider failure is not retried: the error shows at once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'faic-wow-'));
  fs.mkdirSync(path.join(dir, 'Interface', 'AddOns'), { recursive: true });
  const cfg = { ...loadConfig(path.join(os.tmpdir(), 'no-config.json')), wowDir: dir, slots: 2, signals: 3, provider: 'openai', contextTools: false, timeoutMs: 5000, providerRetries: [10] };
  cfg.openai = { baseUrl: 'REPLACED', model: 'scripted' };
  install(cfg, { log: () => {}, resetState: false });

  const bodies = [];
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      bodies.push(JSON.parse(raw));
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Incorrect API key provided' } }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  cfg.openai.baseUrl = `http://127.0.0.1:${srv.address().port}/v1`;

  const logs = [];
  try {
    const state = { nextSig: 1, answers: [], processed: [] };
    const answer = await handleRequest({ id: 'fatal-1', sig: 1, question: 'What is my wool worth?', context: { character: { name: 'Sharp' } }, history: [] }, {
      cfg, paths: wowPaths(dir), state, system: buildSystem(''), save: () => {}, log: (m) => logs.push(m),
    });
    assert.ok(!answer.ok);
    assert.match(answer.answer, /Error:/);
    assert.equal(bodies.length, 1, 'no second attempt for a bad key');
    assert.ok(!logs.some((m) => m.includes('Provider failed')), logs.join('\n'));
  } finally {
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});