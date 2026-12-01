import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../../../', import.meta.url)).replaceAll('\\', '/');
const bundled = await build({
  stdin: {
    contents: `export * from '${root}/web/src/stores/game/GamePanelLayout.ts'; export * from '${root}/web/src/components/dock/dockTargets.ts';`,
    resolveDir: root,
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
});

const { gameDockLayoutModel: web, GAME_LAYOUT_PRESETS: presets, dockDropAction, dockMoveToRegion } =
  await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));

const binary = process.argv[2];
assert.ok(binary, 'Usage: node dock-conformance-game.mjs <tst_dock_model>');

let comparisons = 0;
function compare(method, args, expected, identity = false) {
  const run = spawnSync(binary, ['--conformance'], {
    input: JSON.stringify({ method, args, identity }) + '\n',
    encoding: 'utf8',
    timeout: 10000,
  });
  assert.equal(run.status, 0, run.stderr);
  const result = JSON.parse(run.stdout);
  assert.ok(!result.error, result.error);
  assert.deepEqual(result.value, expected, `${method} ${JSON.stringify(args)}`);
  comparisons += 1;
}

// 1. Preset names and every preset layout match field-for-field.
compare('presets', [], [...presets]);
for (const name of presets) {
  compare('createLayout', [name], web.createLayout(name));
}
assert.ok(comparisons >= 5, 'Oracle must compare all 4 game presets');

// 2. Registering extension panels + full transition sequence.
let layout = web.createLayout();
const extensions = [
  { id: 'console', title: 'Console', icon: null, defaultRegion: 'bottom' },
  { id: 'assets', title: 'Assets', icon: null, defaultRegion: 'left' },
];
compare('registerMissingPanels', [layout, extensions], web.registerMissingPanels(layout, extensions));
layout = web.registerMissingPanels(layout, extensions);

const actions = [
  { type: 'activate', panelId: 'revisions' },
  { type: 'reveal', panelId: 'assistant' },
  { type: 'hide', panelId: 'inspector' },
  { type: 'hide', panelId: 'inspector' },
  { type: 'hide', panelId: 'viewport' },
  { type: 'reveal', panelId: 'inspector' },
  { type: 'move', panelId: 'revisions', region: 'right', groupId: 'right-main', index: 1 },
  { type: 'move', panelId: 'console', region: 'viewport', groupId: 'viewport-console', index: 0,
    anchor: { groupId: 'viewport-main', side: 'after' } },
  { type: 'move', panelId: 'viewport', region: 'viewport', groupId: 'viewport-main', index: 0 },
  { type: 'hide', panelId: 'assets' },
  { type: 'resize', region: 'bottom', size: 420 },
  { type: 'resize', region: 'left', size: 100 },
  { type: 'resize', region: 'right', size: 600 },
  { type: 'resizeGroups', region: 'viewport', weights: { 'viewport-main': 1.75, 'viewport-console': 0.75 } },
  ...presets.map((name) => ({ type: 'preset', name })),
];

for (const action of actions) {
  const expected = web.transition(layout, action);
  compare('transition', [layout, action], expected);
  layout = expected;
}

// 3. Hydration of valid and invalid inputs.
for (const invalid of [
  null,
  {},
  { ...layout, version: 2 },
  { ...layout, hidden: ['viewport'] },
  { ...layout, hidden: ['inspector', 'inspector'] },
  { ...layout, extra: true },
  { ...layout, sizes: { ...layout.sizes, left: 99 } },
  { ...layout, sizes: { ...layout.sizes, bottom: 79 } },
  { ...layout, regions: { ...layout.regions, right: [{ id: 'bad', panels: ['inspector'], activePanelId: 'missing' }] } },
]) {
  compare('hydrate', [invalid], web.hydrate(invalid));
}
compare('hydrate', [layout], web.hydrate(layout));

// 4. Drop targets and move-to-region parity.
const available = ['viewport', 'hierarchy', 'revisions', 'inspector', 'scripts', 'console', 'assets'];
const dragLayout = web.registerMissingPanels(web.createLayout(), extensions);
for (const target of [
  { kind: 'region', region: 'left' },
  { kind: 'zone', region: 'viewport', groupId: 'viewport-main', zone: 'center' },
  { kind: 'zone', region: 'right', groupId: 'right-main', zone: 'bottom' },
  { kind: 'zone', region: 'right', groupId: 'right-main', zone: 'top' },
  { kind: 'tab', region: 'left', groupId: 'left-main', index: 0 },
  { kind: 'tab', region: 'left', groupId: 'left-main', index: 2 },
  { kind: 'zone', region: 'right', groupId: 'missing', zone: 'center' },
]) {
  compare(
    'dockDropAction',
    [dragLayout, 'scripts', target, available],
    dockDropAction(dragLayout, 'scripts', target, (id) => available.includes(id)),
  );
}
for (const region of ['left', 'right', 'bottom', 'viewport']) {
  compare('dockMoveToRegion', [dragLayout, 'scripts', region], dockMoveToRegion(dragLayout, 'scripts', region));
}

// 5. No-op identity preservation.
for (const action of [
  { type: 'hide', panelId: 'viewport' },
  { type: 'activate', panelId: 'hierarchy' },
  { type: 'resize', region: 'bottom', size: 240 },
  { type: 'resizeGroups', region: 'viewport', weights: {} },
]) {
  const initial = web.createLayout();
  compare('transition', [initial, action], web.transition(initial, action) === initial, true);
}

// 6. Invalid actions rejected identically.
for (const action of [
  { type: 'move', panelId: 'hierarchy', region: 'right', groupId: 'right-main', index: -1 },
  { type: 'move', panelId: 'hierarchy', region: 'left', groupId: 'right-main', index: 0 },
  { type: 'move', panelId: 'hierarchy', region: 'right', groupId: 'new-group', index: 1 },
  { type: 'move', panelId: 'missing', region: 'left', groupId: 'left-main', index: 0 },
  { type: 'resize', region: 'bottom', size: 1001 },
  { type: 'resizeGroups', region: 'viewport', weights: { 'viewport-main': 0.01 } },
]) {
  const initial = web.createLayout();
  assert.throws(() => web.transition(initial, action));
  const result = spawnSync(binary, ['--conformance'], {
    input: JSON.stringify({ method: 'transition', args: [initial, action] }) + '\n',
    encoding: 'utf8',
    timeout: 10000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(JSON.parse(result.stdout).error, `Native must reject ${JSON.stringify(action)}`);
  comparisons += 1;
}

console.log(`Game dock conformance: ${comparisons} comparisons passed`);
