// The app's chat session (session.js): the addon's inline history stays the
// source of truth for session boundaries.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMessages } from '../src/prompt.js';
import { SESSION_TURNS, loadSession, rememberTurn, sessionKey } from '../src/session.js';

const state = () => ({ nextSig: 1, answers: [], processed: [], chats: {} });
const req = (over = {}) => ({
  charKey: 'Sharp-Forever',
  chat: { id: 7, title: 'Wool' },
  question: 'q3',
  history: [],
  ...over,
});

test('sessionKey separates characters and chats', () => {
  assert.equal(sessionKey(req()), 'Sharp-Forever|7');
  assert.equal(sessionKey(req({ chat: { title: 'Dungeons' } })), 'Sharp-Forever|Dungeons', 'addons without chat id');
  assert.equal(sessionKey(req({ charKey: 'Other-R' })), 'Other-R|7');
  assert.equal(sessionKey({ chat: { id: 1 } }), null, 'no character, no session');
});

test('bootstrap: an empty log adopts the addon\'s inline history', () => {
  const s = state();
  const history = [{ q: 'q1', a: 'a1' }, { q: 'q2', a: 'a2' }];
  assert.deepEqual(loadSession(s, req({ history })), history.map(({ q, a }) => ({ q, a })));
  assert.deepEqual(loadSession(s, req({ history: [] })), []);
});

test('the log grows with answered turns and replays beyond the inline window', () => {
  const s = state();
  const turns = Array.from({ length: 8 }, (_, i) => ({ q: `q${i}`, a: `a${i}` }));
  // The app accumulated all 8 turns over previous questions:
  for (const { q, a } of turns) rememberTurn(s, req(), q, a);
  // A new question arrives; the addon sends the last 6 turns inline — they
  // match the log's tail, so the replay covers all 8, not just the 6 inline.
  const replay = loadSession(s, req({ history: turns.slice(-6) }));
  assert.equal(replay.length, 8);
  assert.deepEqual(replay.map((t) => t.q), turns.map((t) => t.q));
});

test('failed turns stay out of the log, like the addon\'s own history', () => {
  const s = state();
  rememberTurn(s, req(), 'q1', 'a1');
  // The addon would not send the failed turn inline; the app never stored it.
  const replay = loadSession(s, req({ history: [{ q: 'q1', a: 'a1' }] }));
  assert.deepEqual(replay, [{ q: 'q1', a: 'a1' }]);
  rememberTurn(s, req(), 'q2', ''); // an empty answer is not a turn either
  assert.equal(loadSession(s, req({ history: [{ q: 'q1', a: 'a1' }] })).length, 1);
});

test('drift resets the session: cleared chat, edited tail, another PC', () => {
  const s = state();
  rememberTurn(s, req(), 'q1', 'a1');
  rememberTurn(s, req(), 'q2', 'a2');
  // The player cleared the chat in game: empty inline history, log not empty.
  assert.deepEqual(loadSession(s, req({ history: [] })), []);
  assert.equal(s.chats['Sharp-Forever|7'].turns.length, 0);
  // A tail that does not match (another PC, restored variables): the addon wins.
  rememberTurn(s, req(), 'q3', 'a3');
  const history = [{ q: 'other', a: 'turns' }];
  const replay = loadSession(s, req({ history }));
  assert.deepEqual(replay, history);
  assert.deepEqual(s.chats['Sharp-Forever|7'].turns, history);
});

test('the addon truncates inline answers: alignment forgives the cut', () => {
  const s = state();
  const long = 'x'.repeat(900);
  rememberTurn(s, req(), 'q1', long);
  // The addon sends the first 600 characters of the same answer.
  const replay = loadSession(s, req({ history: [{ q: 'q1', a: long.slice(0, 600) }] }));
  assert.equal(replay.length, 1);
  assert.equal(replay[0].a.length, 900, 'the app keeps the full answer for the replay');
});

test('compaction: only the last 40 turns replay and are stored per chat', () => {
  const s = state();
  for (let i = 0; i < 45; i++) rememberTurn(s, req(), `q${i}`, `a${i}`);
  const replay = loadSession(s, req({ history: [{ q: 'q44', a: 'a44' }] }));
  assert.equal(replay.length, SESSION_TURNS);
  assert.equal(replay[0].q, 'q5');
  assert.equal(s.chats['Sharp-Forever|7'].turns.length, SESSION_TURNS);
});

test('buildMessages: the session replay replaces the addon\'s inline turns', () => {
  const reqWithSession = req({
    session: [{ q: 'q1', a: 'a1' }, { q: 'q2', a: 'a2' }],
    history: [{ q: 'ignored', a: 'ignored' }],
  });
  const messages = buildMessages(reqWithSession);
  assert.deepEqual(messages.slice(0, 4), [
    { role: 'user', content: 'q1' },
    { role: 'assistant', content: 'a1' },
    { role: 'user', content: 'q2' },
    { role: 'assistant', content: 'a2' },
  ]);
});

test('buildMessages: without a session, the addon\'s inline history', () => {
  const plain = req({ history: [{ q: 'h1', a: 'H1' }], context: { character: { name: 'S' } } });
  const messages = buildMessages(plain);
  assert.deepEqual(messages, [
    { role: 'user', content: 'h1' },
    { role: 'assistant', content: 'H1' },
    { role: 'user', content: 'Current state of my character (JSON):\n{"character":{"name":"S"}}\n\nQuestion: q3' },
  ]);
  // A proactive tip stands alone even when a session is attached.
  const tip = buildMessages({ ...req({ session: [{ q: 'q1', a: 'a1' }] }), proactive: { kind: 'level' } });
  assert.equal(tip.length, 1);
  assert.ok(tip[0].content.startsWith('Current state of my character (JSON):'));
});