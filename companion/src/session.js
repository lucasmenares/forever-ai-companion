// The app remembers each chat's turns and, with the character data tools on,
// replays the whole conversation instead of the few inline turns the addon
// sends. The addon's inline history stays the source of truth: when it no
// longer matches the log's tail (new or cleared chat, another PC), the log
// resets.
export const SESSION_TURNS = 40;
export const SESSION_CHATS = 24;

// The addon truncates inline answers at 600 bytes (Core.lua
// HISTORY_ANSWER_CHARS), cutting mid-character where JS counts code units, so
// tail comparison forgives the cut: questions match exactly, answers as a
// prefix. This many leading code units stay inside the untruncated 600 bytes
// even for 3-byte UTF-8 (WoW text is BMP).
const SAFE_PREFIX_CHARS = 150;

export const sessionKey = (req) => {
  if (!req?.charKey) return null;
  const chat = req.chat?.id ?? req.chat?.title ?? 'chat';
  return `${req.charKey}|${chat}`;
};

const sentTurns = (history) => (history || [])
  .filter((t) => t && t.q && t.a)
  .map((t) => ({ q: String(t.q), a: String(t.a) }));

function aligns(log, history) {
  const s = sentTurns(history);
  if (!s.length) return log.length === 0; // a chat with no earlier turns is new
  if (s.length > log.length) return false;
  return s.every((t, i) => {
    const mine = log[log.length - s.length + i];
    return Boolean(mine)
      && mine.q === t.q
      && (mine.a.startsWith(t.a) || (mine.a.slice(0, SAFE_PREFIX_CHARS) === t.a.slice(0, SAFE_PREFIX_CHARS)));
  });
}

// Mutates state.chats (resetting on drift); persistence stays with saveState.
export function loadSession(state, req) {
  const key = sessionKey(req);
  if (!key) return [];
  const chats = (state.chats ||= {});
  const log = Array.isArray(chats[key]?.turns) ? chats[key].turns : [];
  if (!aligns(log, req.history)) {
    // The addon's view wins: brand-new chat, cleared chat or another PC.
    chats[key] = { at: Date.now(), turns: sentTurns(req.history) };
  }
  return (chats[key]?.turns || []).slice(-SESSION_TURNS);
}

// Call only for answered, non-proactive questions: the log must hold exactly
// what the player saw in the chat, or tail alignment with the addon breaks.
// (The addon excludes failed turns from its own history too.)
export function rememberTurn(state, req, question, answer) {
  const key = sessionKey(req);
  if (!key || !question || !answer) return;
  const chats = (state.chats ||= {});
  const entry = (chats[key] ||= { at: 0, turns: [] });
  entry.at = Date.now();
  entry.turns = [...entry.turns, { q: String(question), a: String(answer) }].slice(-SESSION_TURNS);
  const keys = Object.keys(chats);
  if (keys.length > SESSION_CHATS) {
    const drop = keys.sort((a, b) => (chats[a]?.at || 0) - (chats[b]?.at || 0))
      .slice(0, keys.length - SESSION_CHATS);
    for (const k of drop) delete chats[k];
  }
}