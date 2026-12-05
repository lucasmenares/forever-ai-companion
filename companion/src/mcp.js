// The question's context tools over MCP, for the AI CLIs. Claude Code and
// Codex run their own tool loop inside the CLI, so the app cannot serve their
// tool calls inside ask() the way it does for the API providers. Instead, per
// question, the app serializes the snapshot to a temp file and points the CLI
// at this program as a stdio MCP server (claude: --mcp-config; codex:
// mcp_servers config). The child serves that one question's sections with the
// same data plane as the API providers (context-tools.js) and exits when the
// CLI closes the pipe.
import fs from 'node:fs';
import readline from 'node:readline';
import { TOOL_DEFS, contextServer } from './context-tools.js';

// Server name in the MCP configs; tools surface as mcp__forever__<tool> for
// Claude Code's permission rules.
export const MCP_SERVER_NAME = 'forever';
const MCP_FLAG = '--context-mcp-server';

// What the server child needs to serve one question: the full section
// snapshot and the parsed topics guide. JSON-safe by construction.
export function contextMcpPayload(dataPlane) {
  return { sections: dataPlane.snapshot.sections, topics: dataPlane.topics() };
}

// How a CLI spawns the server: this same program (the packaged exe carries
// its entry inside; in development the running entry script is passed on) plus
// the snapshot path. Backslashes become forward slashes upstream via
// TOML literals; here paths are passed as plain argv, spaces included.
export function contextMcpSpawn(snapshotFile) {
  const entry = process.argv[1] && /\.m?js$/i.test(String(process.argv[1])) ? process.argv[1] : null;
  return { command: process.execPath, args: [...(entry ? [entry] : []), MCP_FLAG, snapshotFile] };
}

// Entry bootstrap: invoked with the snapshot flag, serve it and return true
// (the entry then exits); otherwise return false and run as the app as usual.
export async function maybeRunContextMcpServer(argv = process.argv.slice(2)) {
  const i = argv.indexOf(MCP_FLAG);
  if (i === -1 || !argv[i + 1]) return false;
  await runContextMcpServer(argv[i + 1]);
  return true;
}

// Child side: serve one snapshot until the CLI closes the pipe, then remove
// the snapshot and resolve (the entry exits). Stdout carries only JSON-RPC;
// stderr is the log.
export async function runContextMcpServer(snapshotFile) {
  let sections = {};
  let topics = null;
  try {
    const snap = JSON.parse(fs.readFileSync(snapshotFile, 'utf8'));
    if (snap && typeof snap.sections === 'object' && snap.sections !== null) sections = snap.sections;
    if (snap && typeof snap.topics === 'object' && snap.topics !== null) topics = snap.topics;
  } catch (e) {
    process.stderr.write(`[context mcp] unreadable snapshot: ${e.message}\n`);
    return;
  }
  const dp = contextServer({ context: sections }, { topics });
  const write = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);
  const result = (id, r) => write({ jsonrpc: '2.0', id, result: r });
  const fail = (id, code, message) => write({ jsonrpc: '2.0', id, error: { code, message } });

// The snapshot goes with us however we end: when the pipe closes (the CLI is
  // done) or when the CLI died with the pipe still open and stdout errors on
  // EPIPE — that path exits without the close event, so it removes it too. It
  // holds the question's full character data and sits in the shared CLI folder.
  const cleanup = () => { try { fs.rmSync(snapshotFile, { force: true }); } catch { /* locked or gone */ } };

  // The CLI died with the pipe open: get out instead of erroring on EPIPE.
  process.stdout.on('error', () => { cleanup(); process.exit(0); });

  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  rl.on('line', (line) => {
    let msg;
    try { msg = JSON.parse(line); } catch { return; } // a partial or stray line: ignore
    if (!msg || typeof msg !== 'object' || msg.id == null) return; // a notification: nothing to answer
    try {
      if (msg.method === 'initialize') {
        // Echo the client's protocol version: nothing here is version-specific.
        result(msg.id, {
          protocolVersion: msg.params?.protocolVersion || '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: MCP_SERVER_NAME, version: '1.0.0' },
        });
      } else if (msg.method === 'tools/list') {
        result(msg.id, {
          tools: TOOL_DEFS.map(({ name, description, parameters }) => ({ name, description, inputSchema: parameters })),
        });
      } else if (msg.method === 'tools/call') {
        dp.call(String(msg.params?.name || ''), msg.params?.arguments ?? {})
          .then((text) => result(msg.id, { content: [{ type: 'text', text }] }))
          .catch((e) => fail(msg.id, -32603, String(e?.message || e).slice(0, 300)));
      } else if (msg.method === 'ping') {
        result(msg.id, {});
      } else {
        fail(msg.id, -32601, `Method not found: ${msg.method}`);
      }
    } catch (e) {
      fail(msg.id, -32603, String(e?.message || e).slice(0, 300));
    }
  });
  // Hold the caller (the entry's await) until the pipe closes: resolving early
  // would let the entry exit and kill the server before it ever answered.
  return new Promise((resolve) => {
    rl.on('close', () => {
      cleanup();
      resolve();
    });
  });
}