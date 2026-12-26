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
