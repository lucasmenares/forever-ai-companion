// The app remembers each chat's conversation and, with the character data
// tools on, replays it with every question. The addon signs how far the
// player has seen with req.seen = { count, last }: the id of the last answer
// that reached the game. The replay is the log up to that turn, so an answer
// still traveling — or one the player retried away — never becomes context.
// The inline turns (req.history, with ids) are the fallback for apps without
// a log and for adoption after drift.
export const SESSION_TURNS = 40;
export const SESSION_CHATS = 24;

export const sessionKey = (req) => {
  if (!req?.charKey) return null;
  const chat = req.chat?.id ?? req.chat?.title ?? 'chat';
  return `${req.charKey}|${chat}`;
};

const sentTurns = (history) => (history || [])
  .filter((t) => t && t.q && t.a)
  .map((t) => {
    const turn = { q: String(t.q), a: String(t.a) };
    if (t.id) turn.id = String(t.id);
    return turn;
  });

// Mutates state.chats (resetting on drift); persistence stays with saveState.
export function loadSession(state, req) {
  const key = sessionKey(req);
  const seen = req?.seen && typeof req.seen === 'object' ? req.seen : null;
  if (!key || !seen) return undefined;
  const chats = (state.chats ||= {});
  const log = Array.isArray(chats[key]?.turns) ? chats[key].turns : [];
  if (!seen.last) {
    // No answer has reached the game for this chat: nothing to replay. The
    // addon's view wins when the log disagrees (failed or removed turns).
    if (log.length) chats[key] = { at: Date.now(), turns: [] };
    return [];
  }
  const at = log.findIndex((t) => t.id === seen.last);
  if (at >= 0) return log.slice(0, at + 1);
  // The app does not know that turn (e.g. another PC or restored variables):
  // adopt the inline turns, keeping their ids so the next signifier aligns.
  const adopted = sentTurns(req.history);
  chats[key] = { at: Date.now(), turns: adopted };
  return adopted.slice(-SESSION_TURNS);
}

// Call only for answered, non-proactive questions: the log must hold exactly
// what the player saw in the chat. A retried question (req.retryOf) replaces
// the attempt it retries: that answer never reached the game.
// (The addon excludes failed turns from its own history too.)
export function rememberTurn(state, req, question, answer) {
  const key = sessionKey(req);
  if (!key || !question || !answer) return;
  const chats = (state.chats ||= {});
  const entry = (chats[key] ||= { at: 0, turns: [] });
  entry.at = Date.now();
  const kept = req.retryOf ? entry.turns.filter((t) => t.id !== req.retryOf) : entry.turns;
  const turn = { q: String(question), a: String(answer) };
  if (req.id) turn.id = String(req.id);
  entry.turns = [...kept, turn].slice(-SESSION_TURNS);
  const keys = Object.keys(chats);
  if (keys.length > SESSION_CHATS) {
    const drop = keys.sort((a, b) => (chats[a]?.at || 0) - (chats[b]?.at || 0))
      .slice(0, keys.length - SESSION_CHATS);
    for (const k of drop) delete chats[k];
  }
}