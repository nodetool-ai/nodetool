// Cross-runtime oracle comparing @nodetool-ai/protocol (TypeScript reference)
// against the C++20 nodetool_markdown_blocks library on a comprehensive corpus.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyBlockOps,
  convertOutsideWrite,
  diffBlocks,
  embedKindFromContentType,
  embedKindFromSrc,
  hashMarkdownBlock,
  identifyBlocks,
  joinMarkdownBlocks,
  markdownBlockSimilarity,
  mergeBlockDocuments,
  parseResourceEmbedSrc,
  resourceEmbedSrc,
  serializeMarkdownBlocks,
  splitMarkdownBlocks,
} from '@nodetool-ai/protocol';

const executable = process.argv[2];
if (!executable) {
  throw new Error('Pass the native markdown_blocks_oracle executable path.');
}

const counter = (prefix = 'b') => {
  let seq = 0;
  return () => `${prefix}${++seq}`;
};

const docOf = (source, prefix = 'b') => {
  const split = splitMarkdownBlocks(source);
  return { leading: split.leading, blocks: identifyBlocks([], split.blocks, counter(prefix)) };
};

const toPlain = (value) => JSON.parse(JSON.stringify(value));

const requests = [];
const expected = [];
const labels = [];

const add = (label, request, expectedValue) => {
  labels.push(label);
  requests.push(request);
  expected.push(toPlain(expectedValue));
};

// 1. splitMarkdownBlocks & joinMarkdownBlocks corpus
const splitCorpus = [
  ['empty', ''],
  ['only newlines', '\n\n\n'],
  ['only spaces and crlf', '   \r\n\t\r\n'],
  ['no trailing newline', 'para without newline'],
  ['crlf with leading blanks', '\n\n# A\r\n\r\npara\r\n'],
  ['many gaps', 'a\n\n\n\nb'],
  [
    'full mixed document',
    '# Title\nIntro line\nsecond line\n\n- a\n- b\n\n  more of b\n\n- c\n\n```js\nx\n\ny\n```\n\n> q\n> r\n\n---\n\n| a | b |\n| - | - |\n| 1 | 2 |\n',
  ],
  [
    'frontmatter yaml mapping',
    '---\ntitle: Hello\ntags:\n  - a\n  - b\n---\n\nBody text\n',
  ],
  [
    'frontmatter comment & dots close',
    '---\n# a comment\n"quoted key": 1\n...\n\nBody\n',
  ],
  ['frontmatter empty', '---\n---\n\nBody\n'],
  ['frontmatter crlf', '---\r\ntitle: crlf\r\n---\r\n\r\nBody\r\n'],
  ['frontmatter sequence start', '---\n- item1\n- item2\n---\n\nAfter\n'],
  ['frontmatter single-quoted key', "---\n'key' : val\n---\n\nAfter\n"],
  ['rule not frontmatter (blank after)', '---\n\nIntro paragraph.\n\n---\n\nBody.\n'],
  ['rule not frontmatter (prose after)', '---\nIntro paragraph.\n\nMore.\n\n---\n'],
  ['rule without newline', '---'],
  ['rules variants', '***\n\n_ _ _\n\n- - - -\n'],
  [
    'fences variants',
    '```ts\nconst a = 1;\n```\n\n~~~~\n~~~\n~~~~\n\n   ````\nunclosed fence\nwith blank\n\nline',
  ],
  [
    'lists tight, loose, ordered, nested fence',
    '- one\n- two\n\n  continued\n\n  ```sh\n  echo 1\n\n  echo 2\n  ```\n\n- three\n\n1. first\n2) second\n# Interrupting heading\n* star\n+ plus\n---\nAfter rule\n',
  ],
  [
    'list with inner fence on item line',
    '- ```js\n  a\n\n  b\n  ```\n- next\n',
  ],
  [
    'html blocks',
    '<div>\nhi\n</div>\n\n<details>\n<summary>More</summary>\n</details>\n\n<p align="center">centered</p>\n\n<img src="a.png" width="100">\n\n</div>\n\n<!DOCTYPE html>\n\n<?xml version="1.0"?>\n\n<!-- multi\nline\ncomment -->\n\n<script>\nlet a = 1;\n</script>\n',
  ],
  [
    'inline html & autolinks are paragraphs',
    '<kbd>Ctrl</kbd> + <kbd>S</kbd> saves.\n\n<b>Note:</b> read this.\n\n<https://example.com> is the site.\n\n<span class="x">inline</span> text\n\n<img src="a.png"> beside text\n',
  ],
  [
    'definitions and fallback to paragraph',
    '[a]: https://a.example\n[b]: https://b.example\n  "title"\n\n[c]: https://c.example\nnot a definition\n',
  ],
  [
    'indented code with blanks',
    '    line 1\n\n    line 2\n\tline 3\n\nregular paragraph\n',
  ],
  [
    'tables with and without leading pipe',
    '| h1 | h2 |\n| --- | :---: |\n| 1 | 2 |\n\na | b\n--- | ---\n3 | 4\n',
  ],
  [
    'quotes and headings and rules',
    '> quote 1\n> quote 2\n# Heading 1\n## Heading 2\n###### Heading 6\n####### Not heading\n',
  ],
  [
    'unicode emoji and non-ascii spaces',
    '# Café 🚀 résumé\n\nПривет мир — 日本語テキスト 😀🔥\n\n\u00A0NBSP paragraph\u2003here.\n',
  ],
  [
    'embeds in markdown',
    '![Hero](assets/hero.png)\n\n![Shot 1](storyboard://board1#shot=s2)\n\n![Cut](timeline://tl1)\n',
  ],
  [
    'linear-time pathological html tag',
    `<a${'\t'.repeat(5000)}x\n`,
  ],
];

for (const [name, source] of splitCorpus) {
  const split = splitMarkdownBlocks(source);
  add(`split:${name}`, { op: 'splitMarkdownBlocks', source }, split);
  add(
    `join:${name}`,
    { op: 'joinMarkdownBlocks', leading: split.leading, blocks: split.blocks },
    joinMarkdownBlocks(split.leading, split.blocks)
  );
}

// Also run splitMarkdownBlocks on real repository docs/*.md files (up to 40).
const docsRoot = fileURLToPath(new URL('../../../docs', import.meta.url));
const docFiles = [];
const walkDocs = (dir) => {
  for (const entry of readdirSync(dir).sort()) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walkDocs(full);
    else if (entry.endsWith('.md')) docFiles.push(full);
  }
};
walkDocs(docsRoot);
for (const file of docFiles.slice(0, 40)) {
  const source = readFileSync(file, 'utf8');
  const split = splitMarkdownBlocks(source);
  add(`doc-split:${file}`, { op: 'splitMarkdownBlocks', source }, split);
}

// 2. hashMarkdownBlock corpus (ASCII, empty, CRLF, Unicode, emoji surrogate pairs)
const hashCorpus = [
  '',
  ' ',
  'a',
  '# Title',
  'Intro line\nsecond line',
  'Intro line\r\nsecond line',
  'Café résumé naïve',
  '日本語テスト',
  'Emoji 🚀🔥👨‍👩‍👧‍👦',
  'a'.repeat(1000),
  '\u0000\u0001\uffff',
];
for (const text of hashCorpus) {
  add(`hash:${JSON.stringify(text.slice(0, 32))}`, { op: 'hashMarkdownBlock', text }, hashMarkdownBlock(text));
}

// 3. markdownBlockSimilarity corpus
const simPairs = [
  ['', ''],
  ['   ', '\t\n'],
  ['---', '***'],
  ['---', '  ---  '],
  ['Hello world', 'hello, WORLD!'],
  ['first paragraph here', 'first paragraph here, edited'],
  ['completely different words', 'nothing in common at all'],
  ['Café résumé 123', 'café RÉSUMÉ 123 456'],
  ['日本語 テスト', '日本語 テスト 追加'],
  ['Привет мир', 'привет мир друг'],
  ['🚀🔥', '🚀🔥'],
  ['🚀', '🔥'],
];
for (const [a, b] of simPairs) {
  add(
    `sim:${JSON.stringify(a)}|${JSON.stringify(b)}`,
    { op: 'markdownBlockSimilarity', a, b },
    markdownBlockSimilarity(a, b)
  );
}

// 4. identifyBlocks corpus
{
  const base = docOf('# A\n\nfirst paragraph here\n\nsecond paragraph text\n\nthird\n');
  const next = splitMarkdownBlocks(
    'third\n\n# A\n\nfirst paragraph here, edited\n\nnew block\n\nsecond paragraph text\n'
  ).blocks;
  add(
    'identify:unchanged-moved-edited-new',
    { op: 'identifyBlocks', previous: base.blocks, next, idPrefix: 'n' },
    identifyBlocks(base.blocks, next, counter('n'))
  );

  // Cache without text (hash only)
  const cache = base.blocks.map((b) => ({ id: b.id, hash: hashMarkdownBlock(b.text) }));
  const nextSameCount = splitMarkdownBlocks(
    '# A\n\nCOMPLETELY REPLACED\n\nsecond paragraph text\n\nthird\n'
  ).blocks;
  add(
    'identify:hash-only-same-count',
    { op: 'identifyBlocks', previous: cache, next: nextSameCount, idPrefix: 'h' },
    identifyBlocks(cache, nextSameCount, counter('h'))
  );

  // Hash-only with rule inside gap
  const ruleBase = docOf('one\n\n---\n\nthree\n');
  const ruleCache = ruleBase.blocks.map((b) => ({ id: b.id, hash: hashMarkdownBlock(b.text) }));
  const ruleNext = splitMarkdownBlocks('one\n\n***\n\nthree\n').blocks;
  add(
    'identify:hash-only-rule',
    { op: 'identifyBlocks', previous: ruleCache, next: ruleNext, idPrefix: 'r' },
    identifyBlocks(ruleCache, ruleNext, counter('r'))
  );

  // Deleted block + edited neighbor in gap (lookahead cursor+1)
  const gapBase = docOf('top\n\ndeleted block alpha\n\nkept block beta gamma delta\n\nbottom\n');
  const gapNext = splitMarkdownBlocks('top\n\nkept block beta gamma delta edited\n\nbottom\n').blocks;
  add(
    'identify:gap-lookahead',
    { op: 'identifyBlocks', previous: gapBase.blocks, next: gapNext, idPrefix: 'g' },
    identifyBlocks(gapBase.blocks, gapNext, counter('g'))
  );

  // Duplicate content gets distinct ids
  const dupNext = splitMarkdownBlocks('same\n\nsame\n\nsame\n').blocks;
  add(
    'identify:duplicates',
    { op: 'identifyBlocks', previous: [], next: dupNext, idPrefix: 'd' },
    identifyBlocks([], dupNext, counter('d'))
  );
}

// 5. diffBlocks, applyBlockOps, serializeMarkdownBlocks, convertOutsideWrite
{
  const base = docOf('a\n\nb\n\nc\n\nd\n');
  const [a, b, c, d] = base.blocks;
  const authorPerson = { kind: 'person', id: 'u1' };
  const authorOutside = { kind: 'outside' };
  const next = [
    d,
    { ...b, text: 'b2' },
    { id: 'x', text: 'x', gap: '\n\n', kind: 'paragraph' },
    a,
  ];
  const ops = diffBlocks(base.blocks, next, authorPerson);
  add('diffBlocks:mixed', { op: 'diffBlocks', base: base.blocks, next, author: authorPerson }, ops);
  add('applyBlockOps:mixed', { op: 'applyBlockOps', blocks: base.blocks, ops }, applyBlockOps(base.blocks, ops));

  const moveOps = diffBlocks(base.blocks, [b, c, d, a], authorPerson);
  add('diffBlocks:single-move', { op: 'diffBlocks', base: base.blocks, next: [b, c, d, a], author: authorPerson }, moveOps);
  add('applyBlockOps:single-move', { op: 'applyBlockOps', blocks: base.blocks, ops: moveOps }, applyBlockOps(base.blocks, moveOps));

  // Edge ops: duplicate create, missing delete, missing move, missing anchor
  const edgeOps = [
    { op: 'create', id: a.id, after: null, text: 'dup', gap: '\n', kind: 'paragraph', author: authorOutside },
    { op: 'delete', id: 'nonexistent', author: authorOutside },
    { op: 'move', id: 'nonexistent', after: a.id, author: authorOutside },
    { op: 'create', id: 'first', after: 'missing-anchor', text: 'inserted first', gap: '\n\n', kind: 'paragraph', author: authorOutside },
    { op: 'set_content', id: 'nonexistent', text: 'nope', gap: '\n', kind: 'paragraph', author: authorOutside },
  ];
  add('applyBlockOps:edge-ops', { op: 'applyBlockOps', blocks: base.blocks, ops: edgeOps }, applyBlockOps(base.blocks, edgeOps));

  add('serializeMarkdownBlocks', { op: 'serializeMarkdownBlocks', document: base }, serializeMarkdownBlocks(base));

  const outsideBase = docOf('# Notes\n\nintro text\n\nbody text\n\nfooter text\n');
  const outsideSource = '# Notes\n\nintro text, tightened\n\nnew section\n\nfooter text\n';
  add(
    'convertOutsideWrite:edit-insert-delete',
    { op: 'convertOutsideWrite', base: outsideBase, source: outsideSource, author: authorOutside, idPrefix: 'o' },
    convertOutsideWrite(outsideBase, outsideSource, authorOutside, counter('o'))
  );
}

// 6. mergeBlockDocuments corpus (clean, conflict modified, conflict deleted both ways, remote insert, leading)
{
  const setText = (doc, idx, text) => ({
    ...doc,
    blocks: doc.blocks.map((b, i) => (i === idx ? { ...b, text } : b)),
  });

  const base = docOf('one\n\ntwo\n\nthree\n');

  // Disjoint edits
  {
    const local = setText(base, 0, 'ONE');
    const remote = setText(base, 2, 'THREE');
    add('merge:disjoint', { op: 'mergeBlockDocuments', base, local, remote }, mergeBlockDocuments(base, local, remote));
  }

  // Same edit on both sides
  {
    const local = setText(base, 1, 'TWO');
    const remote = setText(base, 1, 'TWO');
    add('merge:identical-edits', { op: 'mergeBlockDocuments', base, local, remote }, mergeBlockDocuments(base, local, remote));
  }

  // Modify-modify conflict
  {
    const local = setText(base, 1, 'draft two');
    const remote = setText(base, 1, 'agent two');
    add('merge:modify-conflict', { op: 'mergeBlockDocuments', base, local, remote }, mergeBlockDocuments(base, local, remote));
  }

  // Local modified, remote deleted
  {
    const local = setText(base, 1, 'draft two');
    const remote = { ...base, blocks: [base.blocks[0], base.blocks[2]] };
    add('merge:local-mod-remote-del', { op: 'mergeBlockDocuments', base, local, remote }, mergeBlockDocuments(base, local, remote));
  }

  // Local unchanged, remote deleted
  {
    const local = base;
    const remote = { ...base, blocks: [base.blocks[0], base.blocks[2]] };
    add('merge:clean-remote-del', { op: 'mergeBlockDocuments', base, local, remote }, mergeBlockDocuments(base, local, remote));
  }

  // Local deleted, remote modified
  {
    const local = { ...base, blocks: [base.blocks[0], base.blocks[2]] };
    const remote = setText(base, 1, 'remote two');
    add('merge:local-del-remote-mod', { op: 'mergeBlockDocuments', base, local, remote }, mergeBlockDocuments(base, local, remote));
  }

  // Remote creates blocks at beginning, middle, end + local creates block
  {
    const local = {
      leading: '\n',
      blocks: [
        ...base.blocks,
        { id: 'loc1', text: 'local tail', gap: '\n', kind: 'paragraph' },
      ],
    };
    const remote = {
      leading: '\n\n',
      blocks: [
        { id: 'rem0', text: 'remote head', gap: '\n\n', kind: 'paragraph' },
        base.blocks[0],
        { id: 'rem1', text: 'remote mid', gap: '\n\n', kind: 'paragraph' },
        base.blocks[1],
        base.blocks[2],
        { id: 'rem2', text: 'remote end', gap: '\n', kind: 'paragraph' },
      ],
    };
    add('merge:insertions-and-leading', { op: 'mergeBlockDocuments', base, local, remote }, mergeBlockDocuments(base, local, remote));
  }
}

// 7. Embeds corpus
{
  const embedTargets = [
    { kind: 'shot', storyboardId: 'board1', shotId: 's2' },
    { kind: 'timeline', timelineId: 'tl_7' },
    { kind: 'script', scriptId: 'sc_42' },
  ];
  for (const target of embedTargets) {
    add(`resourceEmbedSrc:${target.kind}`, { op: 'resourceEmbedSrc', target }, resourceEmbedSrc(target));
  }

  const embedSrcs = [
    'storyboard://board1#shot=s2',
    '  timeline://tl1  ',
    'script://sc1',
    'nodetool://storyboard/b1#shot=s1',
    'nodetool://timeline/tl1',
    'nodetool://script/sc1',
    'asset://abc',
    'assets/clip.mp4',
    'storyboard://board1',
    'storyboard://board1#clip=c1',
    'storyboard://board1#shot=a=b',
    'storyboard://board1#shot=',
    'storyboard://board1#=s1',
    'storyboard://a/b#shot=s1',
    'timeline://tl1#clip=c1',
    'script://sc1#line=1',
    'sketch://sk1',
    '',
    '   ',
  ];
  for (const src of embedSrcs) {
    add(`parseResourceEmbedSrc:${JSON.stringify(src)}`, { op: 'parseResourceEmbedSrc', src }, parseResourceEmbedSrc(src));
  }

  const contentTypes = [
    'image/png',
    'IMAGE/WEBP',
    'audio/mpeg; codecs=mp3',
    'video/mp4; charset=utf-8',
    'model/gltf-binary',
    'model/gltf+json',
    'application/pdf',
    'text/plain',
    '',
    null,
  ];
  for (const ct of contentTypes) {
    add(`embedKindFromContentType:${JSON.stringify(ct)}`, { op: 'embedKindFromContentType', contentType: ct }, embedKindFromContentType(ct));
  }

  const mediaSrcs = [
    'assets/cover.PNG',
    'https://example.com/clip.mp4?x=1',
    '../audio/voice.m4a#t=3',
    'robot.glb',
    'scene.GLTF?v=2#cam=1',
    'data:video/webm;base64,AAAA',
    'DATA:image/png;base64,iVBOR',
    'data:;base64,AAAA',
    'asset://0123456789abcdef0123456789abcdef',
    'notes.pdf',
    '.png',
    'folder\\photo.jpg',
    'noext',
    '',
  ];
  for (const src of mediaSrcs) {
    add(`embedKindFromSrc:${JSON.stringify(src)}`, { op: 'embedKindFromSrc', src }, embedKindFromSrc(src));
  }
}

const native = spawnSync(executable, [], {
  input: JSON.stringify({ requests }),
  encoding: 'utf8',
  maxBuffer: 1 << 30,
});
assert.equal(native.status, 0, `Oracle process failed (status ${native.status}): ${native.stderr}`);
const { results } = JSON.parse(native.stdout);
assert.equal(results.length, expected.length, `Result count mismatch: ${results.length} vs ${expected.length}`);

let failures = 0;
for (let i = 0; i < expected.length; i++) {
  try {
    assert.deepEqual(results[i], expected[i]);
  } catch (error) {
    failures++;
    if (failures <= 10) {
      console.error(`FAIL [${labels[i]}]\n${error.message}\n`);
    }
  }
}
assert.equal(failures, 0, `${failures} of ${expected.length} oracle cases differ`);
console.log(`markdown blocks oracle: ${expected.length} cases match`);
