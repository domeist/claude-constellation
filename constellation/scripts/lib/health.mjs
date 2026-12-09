// Read-only health checks over the built graph: things worth tidying in ~/.claude.
// Pure function of the graph and `now`, so tests can pin the clock.
import { modelFamily } from './text.mjs';

export const STALE_DAYS = 120;
export const RESEARCH_DAYS = 30; // matches the research rule in CLAUDE.md: older reports get re-researched
const DAY = 86_400_000;
const DOCS = new Set(['memory', 'note']);
const DESCRIBED = new Set(['memory', 'skill', 'agent', 'mod', 'research']);
const PARKABLE = new Set(['skill', 'mod', 'mcp', 'hook']);
const isIndex = (n) => n.id === 'note:index' || n.id === 'research:index';
// Links from an index (MEMORY.md, notes/INDEX.md) don't count as a real connection for the orphan check.
const isIndexId = (id) => id === 'note:index' || id === 'research:index' || id.startsWith('project:');

/** Kinds in display order. `warn` kinds lower the score; `info` kinds are just listed. */
export const HEALTH_KINDS = [
  { kind: 'missing-script', level: 'warn', title: 'Hook script missing' },
  { kind: 'unknown-model', level: 'warn', title: 'Unknown model' },
  { kind: 'unindexed', level: 'warn', title: 'Not in the memory index' },
  { kind: 'research-unindexed', level: 'warn', title: 'Not in the research index' },
  { kind: 'research-old', level: 'info', title: 'Research over 30 days old' },
  { kind: 'missing-link', level: 'warn', title: 'Links to nothing' },
  { kind: 'no-description', level: 'warn', title: 'No description' },
  { kind: 'orphan', level: 'info', title: 'Not linked' }, // common and harmless, so it doesn't lower the score
  { kind: 'stale', level: 'warn', title: 'Not touched lately' },
  { kind: 'parked', level: 'info', title: 'Parked' },
];

/**
 * @param {{ nodes: Map<string, object>, links: object[], refs: object[], unresolved: {source:string,target:string}[] }} graph
 * @returns {{ items: {kind:string,id:string,label:string,detail:string}[], summary: object }}
 */
export function checkHealth(graph, now = Date.now()) {
  const nodes = [...graph.nodes.values()];
  const items = [];
  const add = (kind, n, detail) => items.push({ kind, id: n.id, label: n.label || n.id, detail });

  for (const { source, target } of graph.unresolved) {
    const n = graph.nodes.get(source);
    if (n) add('missing-link', n, `points to "${target}", which doesn't exist yet`);
  }

  const linked = new Set(), indexed = new Set();
  const refs = graph.refs || [];
  for (const r of refs) if (r.source.startsWith('project:')) indexed.add(r.target);
  for (const l of [...refs, ...graph.links.filter((l) => l.kind === 'mention')]) {
    if (l.source === l.target || isIndexId(l.source) || isIndexId(l.target)) continue;
    linked.add(l.source); linked.add(l.target);
  }
  // Memories whose own project has a non-empty MEMORY.md (matched by the project->memory structure link, not the lossy label).
  const underIndex = new Set();
  for (const l of graph.links) {
    const p = graph.nodes.get(l.source);
    if (l.kind === 'structure' && p?.type === 'project' && p.size > 0) underIndex.add(l.target);
  }

  // Reports the research INDEX.md links to (resolved .md links from the index node).
  const inResearchIndex = new Set(refs.filter((r) => r.source === 'research:index').map((r) => r.target));
  const hasResearchIndex = graph.nodes.has('research:index');

  for (const n of nodes) {
    if (n.type === 'research' && !isIndex(n) && n.sub !== 'notes') {
      if (hasResearchIndex && !inResearchIndex.has(n.id)) add('research-unindexed', n, 'missing from research/INDEX.md, so Claude won\'t find it before researching again');
      const when = n.researched || n.mtime;
      const days = when ? Math.floor((now - when) / DAY) : 0;
      if (days > RESEARCH_DAYS) add('research-old', n, `researched ${days} days ago, so the next question on it triggers fresh research`);
    }
    if (DESCRIBED.has(n.type) && !n.desc && !isIndex(n) && n.sub !== 'notes') add('no-description', n, 'no description in its frontmatter');
    if (n.type === 'memory' && underIndex.has(n.id) && !indexed.has(n.id)) add('unindexed', n, 'missing from MEMORY.md, so Claude never loads it');
    if (DOCS.has(n.type) && !isIndex(n)) {
      if (!linked.has(n.id)) add('orphan', n, 'no links to other memories, notes or tools');
      const days = n.mtime ? Math.floor((now - n.mtime) / DAY) : 0;
      if (days > STALE_DAYS) add('stale', n, `last edited ${days} days ago`);
    }
    if ((n.type === 'agent' || n.type === 'skill') && n.model && modelFamily(n.model) === undefined) add('unknown-model', n, `asks for model "${n.model}", which isn't Fable, Opus, Sonnet or Haiku`);
    if (n.type === 'hook' && n.missing === true) add('missing-script', n, 'its script file is gone, so this hook fails every time it fires');
    // A parked mod is already listed; its hooks being off follows from that, so they aren't listed again.
    if (PARKABLE.has(n.type) && n.active === false && !(n.type === 'hook' && n.from)) add('parked', n, n.type === 'hook' ? 'all hooks are off (disableAllHooks)' : `${n.type} is switched off`);
  }

  const warnKinds = new Set(HEALTH_KINDS.filter((k) => k.level === 'warn').map((k) => k.kind));
  const checked = nodes.filter((n) => (DESCRIBED.has(n.type) || DOCS.has(n.type) || n.type === 'hook') && !isIndex(n)).length;
  const flagged = new Set(items.filter((i) => warnKinds.has(i.kind)).map((i) => i.id)).size;
  const counts = Object.fromEntries(HEALTH_KINDS.map(({ kind }) => [kind, items.filter((i) => i.kind === kind).length]));
  return { items, summary: { checked, clean: checked - flagged, flagged, counts } };
}
