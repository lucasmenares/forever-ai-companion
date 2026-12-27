// Test the AI configuration without the game:
//   npm run ask -- "Which dungeon do you recommend?"
// Uses sample/sample-context.json as the character.
import { loadConfig } from '../src/config.js';
import { sampleContext } from '../src/assets.js';
import { buildMessages, buildSystem, cleanAnswer, loadKnowledge } from '../src/prompt.js';
import { ask, canSearch, supportsContextTools, usesClientWebSearch } from '../src/providers.js';
import { contextServer } from '../src/context-tools.js';
import { webSearchServer } from '../src/web-search.js';

const question = process.argv.slice(2).join(' ') || 'What is the best dungeon I can run right now?';
const cfg = loadConfig();
const req = { id: 'test', question, context: sampleContext(), history: [] };
const gated = supportsContextTools(cfg);
const clientWeb = usesClientWebSearch(cfg);
const dataPlane = gated ? contextServer(req, { webSearch: clientWeb }) : clientWeb ? webSearchServer(req) : null;
if (gated) console.log(`(the character data tools are on${clientWeb ? ' + web/wiki search' : ''}: the model pulls the heavy sections with tools)\n`);
else if (clientWeb) console.log('(built-in Warcraft Wiki + web search tools are on; character data stays inline)\n');

console.log(`Proveedor: ${cfg.provider}\nPregunta: ${question}\n`);
try {
  const { text, model } = await ask(
    cfg,
    buildSystem(loadKnowledge(), null, { canSearch: canSearch(cfg), contextTools: gated, question, context: req.context, toolsSection: gated ? dataPlane.systemSection() : null }),
    buildMessages(req, { contextTools: gated, manifest: dataPlane?.manifest?.() ?? null }),
    req,
    dataPlane,
  );
  console.log(`[${model}]\n${cleanAnswer(text)}`);
  if (dataPlane) {
    const used = dataPlane.stats();
    console.log(`\n(context tools: ${used.calls} call(s), ${(used.bytes / 1024).toFixed(1)} KB served)`);
  }
} catch (e) {
  console.error(`Error: ${e.message}`);
  process.exit(1);
}
