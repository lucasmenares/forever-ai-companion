// Test the AI configuration without the game:
//   npm run ask -- "Which dungeon do you recommend?"
// Uses sample/sample-context.json as the character.
import { loadConfig } from '../src/config.js';
import { sampleContext } from '../src/assets.js';
import { buildMessages, buildSystem, cleanAnswer, loadKnowledge } from '../src/prompt.js';
import { ask, canSearch, supportsContextTools, supportsLookupTools, usesClientWebSearch } from '../src/providers.js';
import { contextServer, lookupToolsServer } from '../src/context-tools.js';

const question = process.argv.slice(2).join(' ') || 'What is the best dungeon I can run right now?';
const cfg = loadConfig();
const req = { id: 'test', question, context: sampleContext(), history: [] };
const gated = supportsContextTools(cfg);
const clientWeb = usesClientWebSearch(cfg);
const lookupOnly = !gated && supportsLookupTools(cfg);
const dataPlane = gated
  ? contextServer(req, { webSearch: clientWeb })
  : lookupOnly
  ? lookupToolsServer(req, { webSearch: clientWeb })
  : null;
if (gated) console.log(`(context tools + Warcraft Wiki + glossary${clientWeb ? ' + web search' : ''} are on)\n`);
else if (lookupOnly) console.log(`(Warcraft Wiki + glossary${clientWeb ? ' + web search' : ''} tools are on; character data stays inline)\n`);

console.log(`Proveedor: ${cfg.provider}\nPregunta: ${question}\n`);
try {
  const { text, model } = await ask(
    cfg,
    buildSystem(loadKnowledge(), null, {
      canSearch: canSearch(cfg),
      hasWikiTools: Boolean(dataPlane?.hasWikiTools),
      contextTools: gated,
      question,
      context: req.context,
      toolsSection: dataPlane ? dataPlane.systemSection() : null,
    }),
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
