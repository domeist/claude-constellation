#!/usr/bin/env node
// Scans a Claude Code home folder (default: ~/.claude) into a redacted knowledge graph and writes data.js.
//
//   node scripts/build.mjs                       your own brain -> ./data.js
//   node scripts/build.mjs --public              titles and descriptions only, no document contents
//   node scripts/build.mjs --home demo/ada --out demo/data.js
//   node scripts/build.mjs --redact my-handle    scrub extra words (also read from redact.local.txt)
import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, basename, dirname, resolve } from 'node:path';
import { homedir } from 'node:os';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { read, readJson, objectOr } from './lib/text.mjs';
import { createRedactor } from './lib/redact.mjs';
import { BrainGraph } from './lib/graph.mjs';
import { scanAll, hookNotes, fence } from './lib/sources.mjs';
import { fillAutoNotes } from './lib/autonotes.mjs';
import { checkHealth } from './lib/health.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function build({ home = homedir(), omitBodies = false, extraRedactions = [], now = Date.now(), scrubName = true, showHookCode = false,
  notesPath = join(ROOT, 'plain-notes.json'), autoNotesPath = join(ROOT, 'auto-notes.json'), autoNotes = showHookCode } = {}) {
  const started = performance.now();
  const claude = join(home, '.claude');
  if (!existsSync(claude)) throw new Error(`No Claude folder at ${claude}`);
  const userName = basename(home);
  const { redact, findLeak } = createRedactor(userName, extraRedactions, { scrubName });
  const graph = new BrainGraph({ redact, omitBodies });
  scanAll(graph, { home, claude, userName, showHookCode, notesPath, settings: objectOr(readJson(join(claude, 'settings.json'))) });

  if (showHookCode) {
    // Hand-written notes win; Claude-written ones (auto-notes.json) cover anything added since.
    const hand = hookNotes({ notesPath });
    const auto = autoNotes ? fillAutoNotes([...graph.nodes.values()], hand, autoNotesPath) : {};
    const merged = { ...auto };
    for (const [id, note] of Object.entries(hand)) merged[id] = { ...(merged[id] || {}), ...note };
    plainify(graph, merged);
  }
  const nodes = [...graph.nodes.values()];
  const of = (type) => nodes.filter((n) => n.type === type);
  const tally = (type) => ({ total: of(type).length, active: of(type).filter((n) => n.active !== false).length });
  const health = checkHealth(graph, now);
  const stats = {
    memories: of('memory').length,
    notes: of('note').filter((n) => n.id !== 'note:index').length,
    skills: tally('skill'), mods: tally('mod'), mcp: tally('mcp'), hooks: tally('hook'),
    agents: of('agent').length, models: tally('model'), projects: of('project').length,
    connections: graph.links.length, files: nodes.filter((n) => n.file).length,
    bytes: nodes.reduce((sum, n) => sum + n.size, 0),
    health: health.summary,
    public: omitBodies, builtAt: Date.now(), buildMs: Math.round(performance.now() - started),
  };
  const json = JSON.stringify(graph.toJSON(stats, health.items));
  const leak = findLeak(json);
  if (leak) throw new Error(`Refusing to write: personal info survived redaction ("${leak}")`);
  return { json, stats, nodeCount: nodes.length };
}

// Local build: a plain-language name and description on top, the actual file or code folded away below.
const FOLD = {
  core: 'Show the full text', section: 'Show the full text', memory: 'Show the full text', research: 'Show the full text',
  project: 'Show the full text', note: 'Show the full text', reference: 'Show the full text', mod: 'Show the full text',
  skill: 'Show the code', mcp: 'Show the setup', model: 'Show the details', agent: 'Show the code',
};
function plainify(graph, notes) {
  for (const n of graph.nodes.values()) {
    const note = notes[n.id] || {};
    if (note.name) n.label = graph.redact(note.name);
    if (note.desc) n.desc = graph.redact(note.desc);
    if (n.type === 'hook' || !n.body || !FOLD[n.type]) continue;
    const inner = n.type === 'skill' || n.type === 'agent' ? fence('markdown', n.body) : n.body;
    n.body = `<details><summary>${FOLD[n.type]}</summary>\n\n${inner}\n\n</details>`;
  }
}

function localRedactions() {
  const file = join(ROOT, 'redact.local.txt');
  return existsSync(file) ? read(file).split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')) : [];
}

// ---------- CLI ----------
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      home: { type: 'string' },
      out: { type: 'string', default: join(ROOT, 'data.js') },
      public: { type: 'boolean', default: false },
      redact: { type: 'string', multiple: true, default: [] },
      // Private local build for the setup page: keep your name in the text (emails and home paths are still scrubbed).
      'keep-name': { type: 'boolean', default: false },
      // Private local build: plain-language hook descriptions plus each hook's command and script (secrets masked).
      'show-hook-code': { type: 'boolean', default: false }, // = plain names/descriptions + folded code for every item
    },
  });
  try {
    const { json, stats, nodeCount } = build({
      home: values.home ? resolve(values.home) : homedir(),
      omitBodies: values.public,
      scrubName: !values['keep-name'],
      showHookCode: values['show-hook-code'],
      extraRedactions: [...values.redact, ...localRedactions()],
    });
    const out = resolve(values.out);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `// Generated by scripts/build.mjs on ${new Date(stats.builtAt).toISOString()}. Do not edit.\nwindow.BRAIN = ${json};\n`);
    const pair = ({ active, total }) => `${active}/${total} active`;
    console.log(`Constellation built in ${stats.buildMs}ms${stats.public ? ' (public: contents omitted)' : ''}`);
    console.log(`  ${nodeCount} nodes · ${stats.connections} connections`);
    console.log(`  ${stats.memories} memories · ${stats.notes} notes · ${stats.agents} agents · ${stats.models.active}/${stats.models.total} models`);
    console.log(`  skills ${pair(stats.skills)} · mods ${pair(stats.mods)} · mcp ${pair(stats.mcp)} · hooks ${pair(stats.hooks)}`);
    console.log(`  health ${stats.health.clean}/${stats.health.checked} clean`);
    console.log(`  -> ${out}`);
  } catch (err) {
    console.error(`Build failed: ${err.message}`);
    process.exit(1);
  }
}
