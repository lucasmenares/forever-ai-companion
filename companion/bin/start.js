// Developer mode: run the companion in the terminal (no window).
import { loadConfig } from '../src/config.js';
import { findWowDir } from '../src/detect.js';
import { ensureAddon, isAddonInstalled } from '../src/install.js';
import { startWatcher } from '../src/watcher.js';
import { loadKnowledge } from '../src/prompt.js';
import { maybeRunContextMcpServer } from '../src/mcp.js';
import { maybeRunGameDbRefresh } from '../src/game-db.js';

// One-shot child modes: MCP server or off-thread game-db indexer.
if (await maybeRunContextMcpServer()) process.exit(0);
if (await maybeRunGameDbRefresh()) process.exit(0);

const log = (...a) => console.log(`[${new Date().toLocaleTimeString()}]`, ...a);

try {
  const cfg = loadConfig();
  const wowDir = await findWowDir(cfg);
  // Updates the addon's files (or installs it under its current name when only
  // the one from before the rename is there).
  ensureAddon(cfg, { wowDir, log });
  if (!isAddonInstalled(wowDir, cfg)) {
    throw new Error('The addon is not installed. Run first: npm run install-addon');
  }
  const knowledge = loadKnowledge();
  log(`Forever AI Companion ready. Provider: ${cfg.provider}. WoW: ${wowDir}`);
  if (knowledge) log(`Knowledge loaded: ${knowledge.length} characters.`);
  log('Waiting for questions from the game... (Ctrl+C to quit)');
  startWatcher({ cfg, wowDir, log });
} catch (e) {
  console.error(`Error: ${e.message}`);
  process.exit(1);
}
