const test = require('node:test');
const assert = require('node:assert');
const Core = require('../core.js');

const sample = () => Core.mapFromTree({
  text: 'Root',
  children: [
    { text: 'A', children: [{ text: 'A1', children: [] }] },
    { text: 'B', color: Core.COLORS[0], children: [] },
  ],
});
const byText = (map, text) => Core.outline(map.tree).find(l => l.text === text).node;
const shape = map => Core.outline(map.tree).map(l => '.'.repeat(l.depth) + l.text).join(' ');

test('the old single map moves into the new storage unchanged', () => {
  const legacy = JSON.stringify({
    nextId: 9,
    tree: { id: 1, text: 'Old', children: [{ id: 5, text: 'Kid', children: [], _x: 3 }] },
  });
  const store = Core.loadStore(null, legacy);
  assert.equal(store.maps.length, 1);
  assert.equal(shape(store.maps[0]), 'Old .Kid');
  assert.equal(store.currentId, store.maps[0].id);
});

test('unreadable saved data throws instead of being replaced silently', () => {
  assert.throws(() => Core.loadStore('{"maps":[]}', null));
  assert.throws(() => Core.loadStore('not json', null));
});

test('move: into, before, after, and never into itself', () => {
  const map = sample();
  const id = t => byText(map, t).id;
  assert.equal(Core.move(map.tree, id('B'), id('A1'), 'child'), true);
  assert.equal(shape(map), 'Root .A ..A1 ...B');
  assert.equal(Core.move(map.tree, id('B'), id('A'), 'before'), true);
  assert.equal(shape(map), 'Root .B .A ..A1');
  assert.equal(Core.move(map.tree, id('B'), id('A'), 'after'), true);
  assert.equal(shape(map), 'Root .A ..A1 .B');
  assert.equal(Core.move(map.tree, id('A'), id('A1'), 'child'), false);
  assert.equal(Core.move(map.tree, id('A'), id('A'), 'child'), false);
  assert.equal(Core.move(map.tree, map.tree.id, id('A'), 'child'), false);
  assert.equal(Core.move(map.tree, id('A'), map.tree.id, 'before'), false);
  assert.equal(shape(map), 'Root .A ..A1 .B');
});

test('a pasted copy gets new ids and keeps colour', () => {
  const map = sample();
  const copy = Core.cloneInto(map, byText(map, 'B'));
  map.tree.children.push(copy);
  const ids = Core.outline(map.tree).map(l => l.node.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(copy.color, Core.COLORS[0]);
});

test('backup and import keep content; old Save files also import', () => {
  const map = sample();
  byText(map, 'A').collapsed = true;
  map.tree._x = 10;
  const json = Core.backup([map]);
  assert.ok(!json.includes('_x'));
  const [back] = Core.readBackup(json);
  assert.notEqual(back.id, map.id);
  assert.equal(shape(back), shape(map));
  assert.equal(byText(back, 'A').collapsed, true);
  const [old] = Core.readBackup('{"tree":{"id":1,"text":"T","children":[]},"nextId":2}');
  assert.equal(old.tree.text, 'T');
  assert.throws(() => Core.readBackup('{"hello":1}'));
});

test('import drops unsafe colour values', () => {
  const [map] = Core.readBackup('{"tree":{"text":"T","color":"url(https://x.test)","children":[]}}');
  assert.equal(map.tree.color, undefined);
});

test('search finds nodes in every map with their path', () => {
  const results = Core.search([sample(), sample()], 'a1');
  assert.equal(results.length, 2);
  assert.deepEqual(results[0].path, ['Root', 'A']);
  assert.deepEqual(Core.search([sample()], '  '), []);
});

test('PDF offsets point at their objects', () => {
  const page = { jpeg: new Uint8Array([255, 216, 255, 217]), pxWidth: 1, pxHeight: 1,
    width: 100, height: 100, x: 0, y: 0, drawWidth: 100, drawHeight: 100 };
  const text = Buffer.from(Core.makePdf([page, page])).toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4'));
  const xref = Number(text.match(/startxref\n(\d+)/)[1]);
  assert.ok(text.slice(xref).startsWith('xref'));
  [...text.slice(xref).matchAll(/(\d{10}) 00000 n/g)].forEach((m, i) => {
    assert.ok(text.slice(Number(m[1])).startsWith(`${i + 1} 0 obj`));
  });
});

test('add a parent, delete one node only, and move with the keyboard', () => {
  const map = sample();
  const id = t => byText(map, t).id;
  Core.insertParent(map, id('A'), 'P');
  assert.equal(shape(map), 'Root .P ..A ...A1 .B');
  Core.dissolve(map.tree, id('A'));
  assert.equal(shape(map), 'Root .P ..A1 .B');
  assert.equal(Core.shift(map.tree, id('B'), 'up'), true);
  assert.equal(shape(map), 'Root .B .P ..A1');
  assert.equal(Core.shift(map.tree, id('P'), 'in'), true);
  assert.equal(shape(map), 'Root .B ..P ...A1');
  assert.equal(Core.shift(map.tree, id('P'), 'out'), true);
  assert.equal(shape(map), 'Root .B .P ..A1');
  assert.equal(Core.shift(map.tree, id('B'), 'out'), false);
  assert.equal(Core.shift(map.tree, id('B'), 'in'), false);
  assert.equal(Core.insertParent(map, map.tree.id, 'X'), null);
  assert.equal(Core.dissolve(map.tree, map.tree.id), null);
});

test('indented lists read and write, with tasks', () => {
  const list = Core.parseList('- One\r\n\t- [x] Two\r\n\t\t* Three\r\n\r\n2. Four\n-5 degrees');
  assert.deepEqual(list.map(n => n.text), ['One', 'Four', '-5 degrees']);
  assert.equal(list[0].children[0].task, 'done');
  assert.equal(list[0].children[0].children[0].text, 'Three');
  const map = Core.mapFromTree(list[0]);
  assert.equal(Core.toList(map.tree), '- One\n  - [x] Two\n    - Three');
  assert.deepEqual(Core.progress(map.tree), [1, 1]);
});

test('only web and mail links are kept', () => {
  assert.equal(Core.safeLink('example.com/a'), 'https://example.com/a');
  assert.equal(Core.safeLink('localhost:3000'), 'https://localhost:3000');
  assert.equal(Core.safeLink('mailto:a@b.co'), 'mailto:a@b.co');
  for (const bad of ['javascript:alert(1)', 'JavaScript:x', 'data:text/html,x', 'file:///c', 'two words', '']) {
    assert.equal(Core.safeLink(bad), '', bad);
  }
});

test('backup keeps notes, links, tasks and layout; search reads notes', () => {
  const map = sample();
  map.layout = 'both';
  Object.assign(byText(map, 'A'), { note: 'remember the milk', link: 'https://x.test', task: 'todo' });
  const [back] = Core.readBackup(Core.backup([map]));
  const a = byText(back, 'A');
  assert.deepEqual([back.layout, a.note, a.link, a.task], ['both', 'remember the milk', 'https://x.test', 'todo']);
  assert.equal(Core.search([back], 'milk')[0].text, 'A');
});

test('auto-backup stops before writing over maps the browser does not know', () => {
  const [a, b] = [Core.blankMap('A'), Core.blankMap('B')];
  const file = Core.backup([a, b]);
  assert.deepEqual(Core.unknownMaps(file, [a, b], []), []);
  assert.deepEqual(Core.unknownMaps(file, [a], [a.id, b.id]), []); // B was deleted here
  const [missing] = Core.unknownMaps(file, [a], []); // browser data was cleared
  assert.deepEqual([missing.id, missing.tree.text], [b.id, 'B']);
  assert.equal(Core.unknownMaps('not json', [a], []), null);
});

test('only old dated copies are removed', () => {
  const names = ['mindmap-2026-01-02.json', 'mindmap-latest.json', 'mindmap-2026-01-03.json',
    'mindmap-2026-01-01.json', 'mindmap-before-replace-2026-01-01T00-00-00.json', 'notes.txt'];
  assert.deepEqual(Core.oldBackups(names, 2), ['mindmap-2026-01-01.json']);
});

test('a node becomes its own map and can come back', () => {
  const map = sample();
  const a = byText(map, 'A');
  a.note = 'why';
  const created = Core.extractMap(map, a.id);
  assert.deepEqual([shape(map), shape(created), created.tree.note], ['Root .A .B', 'A .A1', 'why']);
  assert.deepEqual([a.mapLink, a.note], [created.id, undefined]);
  assert.equal(Core.extractMap(map, map.tree.id), null);
  Core.mergeMap(map, a.id, created);
  assert.deepEqual([shape(map), a.note, a.mapLink], ['Root .A ..A1 .B', 'why', undefined]);
});

test('links between maps survive import, and the path does not loop', () => {
  const map = sample();
  const child = Core.extractMap(map, byText(map, 'A').id);
  const [p, c] = Core.readBackup(Core.backup([map, child]));
  assert.notEqual(c.id, child.id);
  assert.equal(byText(p, 'A').mapLink, c.id);
  assert.equal(Core.readBackup(Core.backup([map, child]), true)[0].id, map.id);
  byText(c, 'A1').mapLink = p.id; // a circle
  assert.deepEqual(Core.mapPath([p, c], c.id).map(s => s.map.id), [p.id]);
});
