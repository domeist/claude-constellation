import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { frontmatter, firstHeading, modelFamily, catalogModel, MODEL_CATALOG } from '../scripts/lib/text.mjs';
import { createRedactor } from '../scripts/lib/redact.mjs';
import { BrainGraph, mentionPattern } from '../scripts/lib/graph.mjs';
import { mcpEndpoint, projectLabel, splitPluginDirs, hookScript } from '../scripts/lib/sources.mjs';
import { build } from '../scripts/build.mjs';

const DEMO_HOME = fileURLToPath(new URL('../demo/ada', import.meta.url));

test('frontmatter: flat keys, one level of nesting and folded block scalars', () => {
  const { meta, body } = frontmatter('---\nname: toolbox\nmetadata:\n  type: project\ndescription: >\n  first line\n  second line\n---\nBody');
  assert.equal(meta.name, 'toolbox');
  assert.equal(meta.metadata.type, 'project');
  assert.equal(meta.description, 'first line second line');
  assert.equal(body, 'Body');
  assert.deepEqual(frontmatter('no frontmatter').meta, {});
});

test('frontmatter: a blank value is an empty string, not a parent object', () => {
  const { meta } = frontmatter('---\nname:\ndescription: hi\n---\n');
  assert.equal(meta.name, '');
  assert.equal(meta.description, 'hi');
});

test('plugin dirs split on ":" for POSIX and ";" for Windows', () => {
  assert.deepEqual(splitPluginDirs('/Users/me/a:/Users/me/b'), ['/Users/me/a', '/Users/me/b']);
  assert.deepEqual(splitPluginDirs('C:\\a;D:/b'), ['C:\\a', 'D:/b']);
  assert.deepEqual(splitPluginDirs('C:\\only'), ['C:\\only']);
  assert.deepEqual(splitPluginDirs(undefined), []);
});

test('firstHeading drops a trailing aside', () => {
  assert.equal(firstHeading('intro\n# Claude Code cheat sheet (Pro plan)\n'), 'Claude Code cheat sheet');
});

test('a newline before an @decorator is not mistaken for an email in the leak check', () => {
  const { findLeak } = createRedactor('ada');
  assert.equal(findLeak(JSON.stringify({ body: 'line\n@pytest.mark.slow' })), null);
  assert.ok(findLeak(JSON.stringify({ body: 'mail ada@example.com' })));
});

test('redaction scrubs emails, home paths and usernames, and keeps package specs', () => {
  const { redact, findLeak } = createRedactor('ada', ['s1234567']);
  const cases = [
    ['mail ada@example.com', 'mail ‹redacted›'],
    ['C:\\Users\\ada\\x', '~\\x'],
    ['C:\\\\Users\\\\ada\\\\x', '~\\\\x'],
    ['/c/Users/ada/y', '~/y'],
    ['/home/ada/z', '~/z'],
    ['C--Users-ada-Code-app', 'Code-app'],
    ['student s1234567', 'student ‹user›'],
    ['adapter for ada', 'adapter for ‹user›'],
    ['npm i react@18.2.0', 'npm i react@18.2.0'],
  ];
  for (const [input, expected] of cases) assert.equal(redact(input), expected, input);
  assert.equal(findLeak('safe adapter text'), null);
  assert.equal(findLeak('oops ada was here'), 'ada');
});

test('graph de-duplicates links and ignores missing endpoints', () => {
  const g = new BrainGraph({ redact: (s) => s });
  g.addNode('a', { label: 'A', type: 'hub' });
  g.addNode('b', { label: 'B', type: 'hub' });
  g.link('a', 'b'); g.link('b', 'a'); g.link('a', 'missing'); g.link('a', 'a');
  assert.equal(g.links.length, 1);
  assert.equal(g.addNode('a', { label: 'A again', type: 'hub' }), 'a~2', 'collisions get a suffix');
});

test('mentions: distinctive names match anywhere, plain words need context', () => {
  const review = mentionPattern({ id: 'skill:review', label: 'review', type: 'skill' });
  assert.equal(review.test('please review this'), false);
  assert.equal(review.test('run the `review` skill'), true);
  assert.equal(review.test('use /review first'), true);
  const hyphen = mentionPattern({ id: 'agent:ui-checker', label: 'ui-checker', type: 'agent' });
  assert.equal(hyphen.test('then ui-checker screenshots it'), true);
  const mod = mentionPattern({ id: 'mod:toolbox', label: 'Toolbox', type: 'mod' });
  assert.equal(mod.test('Toolbox parks it'), true);
  assert.equal(mod.test('a toolbox of ideas'), false);
});

test('MCP endpoints never expose arguments, headers or URLs beyond the host', () => {
  assert.deepEqual(mcpEndpoint({ type: 'http', url: 'https://mcp.example.com/v1?token=abc' }), { transport: 'http', endpoint: 'mcp.example.com' });
  assert.equal(mcpEndpoint({ command: 'npx', args: ['-y', '@scope/server-pg', 'postgresql://u:p@db/app'] }).endpoint, '@scope/server-pg');
  assert.equal(mcpEndpoint({ command: 'node', args: ['C:\\npm\\node_modules\\@playwright\\mcp\\cli.js'] }).endpoint, '@playwright/mcp');
});

test('project labels drop container folders', () => {
  assert.equal(projectLabel('OneDrive-Documents-CSC384-A2'), 'CSC384 A2');
  assert.equal(projectLabel('Downloads-Coding-Projects-Filmverse'), 'Filmverse');
  assert.equal(projectLabel('AppData-Roaming-Claude-scratch-x'), 'Scratch Session');
});

test('demo build: counts active and parked tools, links documents, leaks nothing', () => {
  const { json, stats } = build({ home: DEMO_HOME });
  const { nodes, links } = JSON.parse(json);
  assert.deepEqual(stats.skills, { total: 11, active: 7 });
  assert.deepEqual(stats.mods, { total: 4, active: 2 });
  assert.deepEqual(stats.mcp, { total: 5, active: 3 });
  assert.equal(nodes.find((n) => n.id === 'skill:sql-tuner').active, false);
  assert.ok(links.some((l) => l.kind === 'wikilink'), 'wikilinks resolve');
  assert.ok(links.some((l) => l.kind === 'mention' && l.target === 'skill:code-review'), 'mentions resolve');
  for (const secret of ['demo-secret-token-123', 'hunter2', 'Authorization']) assert.ok(!json.includes(secret), `leaked ${secret}`);
  const ids = new Set(nodes.map((n) => n.id));
  assert.ok(links.every((l) => ids.has(l.source) && ids.has(l.target)), 'no dangling links');
});

test('public build keeps structure but drops document contents', () => {
  const { json, stats } = build({ home: DEMO_HOME, omitBodies: true });
  const { nodes } = JSON.parse(json);
  assert.equal(stats.public, true);
  assert.ok(nodes.every((n) => n.body === ''));
  assert.ok(nodes.some((n) => n.size > 0 && n.desc), 'sizes and descriptions survive');
});

test('MCP endpoint skips values of unknown flags', () => {
  assert.equal(mcpEndpoint({ command: 'npx', args: ['--api-key', 'abc123', '@scope/mcp-server'] }).endpoint, '@scope/mcp-server');
  assert.equal(mcpEndpoint({ command: 'npx.cmd', args: ['-y', 'shadcn@latest', 'mcp'] }).endpoint, 'shadcn@latest');
});

test('demo build: plugin dirs, marketplace plugins, synced skills and parked MCP precedence', () => {
  const { nodes } = JSON.parse(build({ home: DEMO_HOME }).json);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  assert.equal(byId.get('mod:focus-mode').active, true, 'listed in CLAUDE_CODE_PLUGIN_DIRS');
  assert.equal(byId.get('mod:cost-meter').active, false, 'not listed');
  assert.equal(byId.get('mod:jira-sync').active, false, 'enabledPlugins: false');
  assert.equal(byId.get('skill:deep-research').sub, 'claude.ai');
  assert.equal(byId.get('mcp:figma').active, false);
  assert.equal(byId.get('mcp:github').active, true);
});

test('hooks: one node per script, merged across events, commands never emitted', () => {
  const { json, stats, health } = (() => { const r = build({ home: DEMO_HOME }); return { ...r, health: JSON.parse(r.json).health }; })();
  const hooks = new Map(JSON.parse(json).nodes.filter((n) => n.type === 'hook').map((n) => [n.id, n]));
  assert.deepEqual(stats.hooks, { total: 5, active: 5 }); // 4 of yours + 1 from the Focus Mode mod
  assert.equal(hooks.get('hook:format-on-save').sub, 'PostToolUse · Stop');
  assert.equal(hooks.get('hook:block-force-push').file, '~/.claude/hooks/block-force-push.mjs');
  assert.match(hooks.get('hook:block-force-push').desc, /^PreToolUse guard/);
  assert.equal(hooks.get('hook:notify-done').missing, true);
  assert.ok(hooks.has('hook:Notification inline'));
  assert.deepEqual(health.filter((h) => h.kind === 'missing-script').map((h) => h.id), ['hook:notify-done']);
  for (const s of ['demo-secret-token-123', 'hunter2', 'say-it', '--final']) assert.ok(!json.includes(s), `leaked ${s}`);
});

test('hooks from mods and projects are found, grouped by owner and linked to their mod', () => {
  const { json } = build({ home: DEMO_HOME });
  const { nodes, links } = JSON.parse(json);
  const modHook = nodes.find((n) => n.id === 'hook:focus-mode/collapse-output');
  assert.equal(modHook?.from, 'Focus Mode plugin');
  assert.equal(modHook.missing, false, '${CLAUDE_PLUGIN_ROOT} resolves to the mod folder');
  assert.match(modHook.desc, /^Collapses long read/);
  assert.ok(links.some((l) => l.source === 'mod:focus-mode' && l.target === modHook.id));
  assert.ok(links.some((l) => l.source === 'group:hooks-mods' && l.target === modHook.id && l.kind === 'structure'));
  assert.ok(!json.includes('demo-secret-token-123'));

  // A project folder found through its session log, with hooks in .claude/settings.json.
  const home = mkdtempSync(join(tmpdir(), 'brain-hooks-'));
  const proj = join(home, 'Code', 'Shop');
  const put = (p, text) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); };
  put(join(home, '.claude', 'CLAUDE.md'), '# Me');
  put(join(home, '.claude', 'projects', 'C--x-Code-Shop', 'abc.jsonl'), JSON.stringify({ type: 'user', cwd: proj }) + '\n');
  put(join(proj, '.claude', 'settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'bash "$CLAUDE_PROJECT_DIR"/.claude/hooks/ship.sh --token hunter2' }] }] } }));
  put(join(proj, '.claude', 'hooks', 'ship.sh'), '# Ships it\n');
  try {
    const out = build({ home }).json;
    const hook = JSON.parse(out).nodes.find((n) => n.type === 'hook');
    assert.equal(hook.label, 'ship');
    assert.match(hook.from, /project$/);
    assert.equal(hook.missing, false, '$CLAUDE_PROJECT_DIR resolves to the project folder');
    assert.equal(hook.file, undefined, 'paths outside ~/.claude are never emitted');
    assert.ok(!out.includes('hunter2') && !out.includes('Shop/.claude'));
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('hook script detection', () => {
  const home = '/home/ada';
  assert.deepEqual(hookScript('node ~/.claude/hooks/guard.mjs', home), { name: 'guard', path: '/home/ada/.claude/hooks/guard.mjs' });
  assert.equal(hookScript('powershell -File "C:\\Users\\ada\\.claude\\hooks\\sync skills.ps1" -x', home).name, 'sync skills');
  assert.equal(hookScript('node ~/.claude/skills/free-helpers/helper.mjs models', home).name, 'free-helpers');
  assert.equal(hookScript('echo done', home), null);
  // Env-var and relative paths can't be checked, so they must never be reported as missing.
  assert.deepEqual(hookScript('bash "$CLAUDE_PROJECT_DIR"/.claude/hooks/x.sh', home), { name: 'x', path: null });
  assert.equal(hookScript('node ${CLAUDE_PLUGIN_ROOT}/hooks/y.mjs', home).path, null);
  assert.equal(hookScript('bash ./hooks/z.sh', home).path, null);
  assert.equal(hookScript('node $HOME/.claude/hooks/ok.mjs', home).path, '/home/ada/.claude/hooks/ok.mjs');
  // The folder-name fallback only applies inside ~/.claude, where a parent folder can't be a username.
  assert.equal(hookScript('node /home/ada/index.js', home).name, 'index');
});

test('agents in subfolders load like Claude Code loads them; kit files without frontmatter do not', () => {
  const { nodes } = JSON.parse(build({ home: DEMO_HOME }).json);
  const agents = nodes.filter((n) => n.type === 'agent');
  const designer = agents.find((n) => n.id === 'agent:designer');
  assert.equal(designer?.sub, 'design');
  assert.equal(designer.file, '~/.claude/agents/design/designer.md');
  assert.ok(!agents.some((n) => /README/i.test(n.id)), 'kit README is not an agent');
  assert.equal(agents.length, 3);
});

test('model families: aliases, full ids and inherit', () => {
  assert.equal(modelFamily('opus'), 'opus');
  assert.equal(modelFamily('claude-sonnet-4-5'), 'sonnet');
  assert.equal(modelFamily('Haiku'), 'haiku');
  assert.equal(modelFamily('sonnet[1m]'), 'sonnet');
  assert.equal(modelFamily('inherit'), null);
  assert.equal(modelFamily(''), null);
  assert.equal(modelFamily('gpt-4o'), undefined);
});

test('model catalog: ids and names map to their entry', () => {
  assert.equal(catalogModel('qwen3.8-27b').id, 'qwen');
  assert.equal(catalogModel('gemini-flash').id, 'gemini-flash');
  assert.equal(catalogModel('poolside-laguna-s-2.1').id, 'laguna');
  assert.equal(catalogModel('nemotron-3-ultra-550b').id, 'nemotron');
  assert.equal(catalogModel('auto:smart'), undefined);
  assert.ok(MODEL_CATALOG.find((m) => m.id === 'gpt-luna').match.test('I use ChatGPT Luna'));
  assert.ok(!MODEL_CATALOG.find((m) => m.id === 'llama').match.test('Ollama 0.3'), 'Ollama is not Llama');
});

test('models: the whole catalog appears, active only when something names it', () => {
  const { json } = build({ home: DEMO_HOME });
  assert.ok(!json.includes('freellmapi-demo-hub-key-456'), 'the hub key never reaches the output');
  const { nodes, links, stats } = JSON.parse(json);
  const models = nodes.filter((n) => n.type === 'model');
  assert.equal(models.length, MODEL_CATALOG.length);
  const active = models.filter((n) => n.active).map((n) => n.id).sort();
  assert.deepEqual(active, ['model:gemini-flash', 'model:haiku', 'model:opus', 'model:qwen', 'model:sonnet']);
  assert.deepEqual(stats.models, { total: MODEL_CATALOG.length, active: 5 });
  assert.equal(nodes.find((n) => n.id === 'model:qwen').from, 'FreeLLMAPI');
  assert.equal(nodes.find((n) => n.id === 'model:grok').sub, 'xAI');
  const has = (a, b, kind) => links.some((l) => ((l.source === a && l.target === b) || (l.source === b && l.target === a)) && (!kind || l.kind === kind));
  assert.ok(has('hub:model', 'model:sonnet', 'structure'));
  assert.ok(has('agent:reviewer', 'model:sonnet', 'link'));
  assert.ok(has('agent:test-runner', 'model:haiku', 'link'));
  assert.ok(has('core', 'model:opus', 'link'), 'the default model links to the core');
  assert.equal(nodes.find((n) => n.id === 'model:opus').sub, 'default');
  assert.ok(links.some((l) => l.target === 'model:haiku' && l.kind === 'mention'), 'WORKFLOW.md names Haiku');
});

test('odd but valid files never crash the build', () => {
  const home = mkdtempSync(join(tmpdir(), 'brain-'));
  const claude = join(home, '.claude');
  const put = (rel, text) => { mkdirSync(dirname(join(claude, rel)), { recursive: true }); writeFileSync(join(claude, rel), text); };
  put('CLAUDE.md', '## First section on line one\nbody\n## Second\nmore');
  put('settings.json', 'null');
  put('toolbox/parked-mcp.json', '[]');
  put('skills/synced/b/manifest.json', '{"skills":[{"description":"no name"},null,{"name":"ok"}]}');
  put('plugins/installed_plugins.json', '{"plugins":null}');
  writeFileSync(join(home, '.claude.json'), '{"mcpServers":null}');
  try {
    const { nodes } = JSON.parse(build({ home }).json);
    assert.equal(nodes.filter((n) => n.type === 'section').length, 2, 'a section on line one is kept');
    assert.ok(nodes.some((n) => n.id === 'skill:ok'));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
