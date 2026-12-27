'use strict';

const STORE_KEY = 'mindmap3';
const LEGACY_KEY = 'mindmap2'; // the old single map; read once, never deleted
const CLIP_KEY = 'mindmap-clipboard';

const NODE_H = 32;
const NODE_PAD_X = 20;
const H_GAP = 40;
const V_GAP = 8;
const ROOT_EXTRA = 8;

const $ = id => document.getElementById(id);
const world = $('world');
const viewport = $('viewport');
const linksG = $('links');
const nodesG = $('nodes-g');
const editor = $('edit-input');
const menu = $('menu');
const searchBox = $('search');
const searchInput = $('search-input');

let store;                  // { version, maps: [{ id, nextId, tree }], currentId }
let map;                    // the open map
let sel = null;             // selected node id
let editing = null;         // id of the node being edited
let focusId = null;         // id of the focused branch, or null for the whole map
const history = new Map();  // map id -> { undo: [], redo: [] }; the last undo entry is the current state
let vx = 0, vy = 0, vz = 1; // pan and zoom

// ================= Storage and undo =================
const snapshot = () => JSON.stringify({ tree: map.tree, nextId: map.nextId }, Core.dropLayout);

function historyOf() {
  if (!history.has(map.id)) history.set(map.id, { undo: [snapshot()], redo: [] });
  return history.get(map.id);
}

function save() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(store, Core.dropLayout));
    $('save-error').hidden = true;
  } catch (e) {
    $('save-error').hidden = false;
  }
  Backup.changed();
}

// Call after a change that Undo must be able to reverse.
function commit() {
  const h = historyOf();
  h.undo.push(snapshot());
  if (h.undo.length > 100) h.undo.shift();
  h.redo = [];
  save();
  render();
}

// For view changes (open or close a branch): saved, but not an undo step.
function commitView() {
  const h = historyOf();
  h.undo[h.undo.length - 1] = snapshot();
  save();
  render();
}

function restore(state) {
  const data = JSON.parse(state);
  const before = Core.mapLinks(map.tree);
  map.tree = data.tree;
  map.nextId = data.nextId;
  syncMadeMaps(before);
  const path = sel !== null && Core.pathTo(map.tree, sel);
  // A selection inside a closed branch moves up to the node that hides it.
  // The node on screen as the centre always shows its children, so only look below it.
  const from = path ? Math.max(path.indexOf(viewRoot()), 0) + 1 : 0;
  sel = path ? (path.slice(from, -1).find(n => n.collapsed) || path[path.length - 1]).id : map.tree.id;
  save();
  renderMapList();
  render();
}

function doUndo() {
  const h = historyOf();
  if (h.undo.length < 2) return toast('Nothing to undo');
  h.redo.push(h.undo.pop());
  restore(h.undo[h.undo.length - 1]);
  toast('Undo');
}

function doRedo() {
  const h = historyOf();
  if (!h.redo.length) return toast('Nothing to redo');
  h.undo.push(h.redo.pop());
  restore(h.undo[h.undo.length - 1]);
  toast('Redo');
}

// ---- Linked maps ----
// Maps that an action here created or removed, so that Undo and Redo can follow.
const made = new Map(); // map id -> { parent, saved }
const mapText = m => JSON.stringify(m, Core.dropLayout);
const rememberMap = m => made.set(m.id, { parent: map.id, saved: mapText(m) });
const linkedMap = node => (node?.mapLink && node.mapLink !== map.id
  ? store.maps.find(m => m.id === node.mapLink) : undefined);

function syncMadeMaps(before) {
  const after = Core.mapLinks(map.tree);
  for (const [id, entry] of made) {
    if (entry.parent !== map.id || before.has(id) === after.has(id)) continue;
    const existing = store.maps.find(m => m.id === id);
    if (after.has(id)) {
      if (!existing) store.maps.push(JSON.parse(entry.saved));
    } else if (existing && mapText(existing) === entry.saved
        && !store.maps.some(m => Core.mapLinks(m.tree).has(id))) {
      store.maps = store.maps.filter(m => m !== existing);
      history.delete(id);
    }
  }
}

function makeMap() {
  const node = movable('This node is already the centre');
  if (!node) return;
  const created = Core.extractMap(map, node.id);
  if (!created) return;
  store.maps.push(created);
  rememberMap(created);
  commit();
  renderMapList();
  toast('New map made. Click ⧉ to open it.');
}

function openLinked(id = sel) {
  const target = linkedMap(Core.find(map.tree, id));
  if (target) openMap(target.id);
}

function bringBack() {
  const node = selected();
  const target = linkedMap(node);
  if (!target) return;
  if (!confirm(`Move everything from "${target.tree.text}" back here? That map is then removed.`)) return;
  rememberMap(target);
  Core.mergeMap(map, node.id, target);
  store.maps = store.maps.filter(m => m !== target);
  history.delete(target.id);
  commit();
  renderMapList();
}

function chooseMapLink(x, y) {
  const node = selected();
  openPopup([
    heading('Link this node to'),
    ...store.maps.filter(m => m !== map).map(m => item(m.tree.text, () => {
      node.mapLink = m.id;
      commit();
    })),
  ], x, y);
}

function removeMapLink() {
  delete selected().mapLink;
  commit();
}

// ================= Layout =================
const measureCtx = document.createElement('canvas').getContext('2d');

const CHECK_W = 20;
const ICON_W = 18;

function measure(node, isRoot) {
  measureCtx.font = (isRoot ? '600 15px ' : '13px ') + FONT;
  node._tw = measureCtx.measureText(node.text).width;
  const [done, total] = Core.progress(node);
  node._progress = total ? `${done}/${total}` : '';
  measureCtx.font = '11px ' + FONT;
  node._pw = node._progress ? measureCtx.measureText(node._progress).width + 8 : 0;
  node._map = !!linkedMap(node);
  node._w = node._tw + node._pw + NODE_PAD_X * 2 + (isRoot ? ROOT_EXTRA * 2 : 0)
    + (node.task ? CHECK_W : 0) + (node.note ? ICON_W : 0) + (node.link ? ICON_W : 0)
    + (node._map ? ICON_W : 0);
  node._h = NODE_H + (isRoot ? ROOT_EXTRA : 0);
  const kids = node.collapsed && !isRoot ? [] : node.children;
  kids.forEach(c => measure(c, false));
  node._kids = stackHeight(kids);
  node._th = Math.max(node._h, node._kids);
}

const stackHeight = nodes => nodes.reduce((sum, c, i) => sum + c._th + (i ? V_GAP : 0), 0);

// How many of the main branches go to the right, so that both sides have a similar height.
function splitPoint(kids) {
  let best = kids.length, score = Infinity;
  for (let k = 1; k <= kids.length; k++) {
    const taller = Math.max(stackHeight(kids.slice(0, k)), stackHeight(kids.slice(k)));
    if (taller < score) { score = taller; best = k; }
  }
  return best;
}

// Positions the visible nodes. Returns [{ node, parent, color }] in drawing order.
// _side is 1 for nodes right of the top node and -1 for nodes left of it.
function layoutTree(top, both = false, topColor = undefined) {
  measure(top, true);
  const list = [];
  const place = (node, parent, x, centreY, inherited, side) => {
    const color = node.color || inherited;
    node._side = side;
    node._x = x;
    node._y = centreY - node._h / 2;
    list.push({ node, parent, color });
    if (node !== top && node.collapsed) return;
    if (node === top) {
      const split = both ? splitPoint(node.children) : node.children.length;
      column(node, node.children.slice(0, split), color, 1, centreY);
      column(node, node.children.slice(split), color, -1, centreY);
    } else {
      column(node, node.children, color, side, centreY);
    }
  };
  const column = (parent, kids, color, side, centreY) => {
    let y = centreY - stackHeight(kids) / 2;
    for (const c of kids) {
      const x = side === 1 ? parent._x + parent._w + H_GAP : parent._x - H_GAP - c._w;
      place(c, parent, x, y + c._th / 2, color, side);
      y += c._th + V_GAP;
    }
  };
  place(top, null, 0, 0, topColor, 1);
  return list;
}

// Start and end of the line from a node to its sub-topic.
function linkPoints(parent, node) {
  const right = node._side === 1;
  return [right ? parent._x + parent._w : parent._x, parent._y + parent._h / 2,
    right ? node._x : node._x + node._w, node._y + node._h / 2];
}

// Where each part inside a node sits.
function parts(node, isTop) {
  const extra = isTop ? ROOT_EXTRA : 0;
  let x = node._x + NODE_PAD_X + extra;
  const p = {};
  if (node.task) { p.check = x + 7; x += CHECK_W; }
  p.text = x + node._tw / 2;
  x += node._tw;
  if (node._progress) { p.progress = x + 8; x += node._pw; }
  if (node.note) { p.note = x + 12; x += ICON_W; }
  if (node.link) { p.link = x + 12; x += ICON_W; }
  if (node._map) p.map = x + 12;
  return p;
}

// The node shown as the centre: the focused branch, or the whole map.
const viewRoot = () => (focusId !== null && Core.find(map.tree, focusId)) || map.tree;

// ================= Drawing =================
function svg(tag, attrs, parent) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const key in attrs) el.setAttribute(key, attrs[key]);
  if (parent) parent.appendChild(el);
  return el;
}

function roundButton(group, cls, x, y, label, action, id) {
  const btn = svg('g', { class: cls, 'data-action': action, 'data-id': id }, group);
  svg('circle', { cx: x, cy: y, r: 9 }, btn);
  svg('text', { x, y }, btn).textContent = label;
}

function render() {
  linksG.innerHTML = '';
  nodesG.innerHTML = '';
  if (focusId !== null && !Core.find(map.tree, focusId)) focusId = null;
  const top = viewRoot();
  if (sel !== null && !Core.find(top, sel)) sel = top.id;
  renderCrumbs();
  const topColor = Core.pathTo(map.tree, top.id).reduce((color, n) => n.color || color, undefined);

  for (const { node, parent, color } of layoutTree(top, map.layout === 'both', topColor)) {
    const midY = node._y + node._h / 2;
    const side = node._side;
    const edge = side === 1 ? node._x + node._w : node._x;

    if (parent) {
      const [x1, y1, x2, y2] = linkPoints(parent, node);
      const mx = (x1 + x2) / 2;
      const link = svg('path', { class: 'link', d: `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}` }, linksG);
      if (color) link.style.stroke = color;
    }

    const g = svg('g', {
      class: 'node' + (parent ? '' : ' root') + (node.id === sel ? ' selected' : '') + (node.task === 'done' ? ' done' : ''),
      'data-id': node.id,
    }, nodesG);
    // Invisible area that keeps the buttons on screen while the pointer moves to them.
    svg('rect', { class: 'hit', x: side === 1 ? node._x : node._x - 44, y: node._y, width: node._w + 44, height: node._h }, g);
    const box = svg('rect', { class: 'box', x: node._x, y: node._y, width: node._w, height: node._h, rx: 8 }, g);
    if (color) {
      box.style.stroke = color;
      box.style.fill = `color-mix(in srgb, ${color} 18%, #1a1a1a)`;
    }

    const p = parts(node, !parent);
    svg('text', { class: 'label', x: p.text, y: midY }, g).textContent = node.text;
    if (node.task) {
      const check = svg('g', { class: 'check', 'data-action': 'check', 'data-id': node.id }, g);
      svg('rect', { x: p.check - 6, y: midY - 6, width: 12, height: 12, rx: 3 }, check);
      if (node.task === 'done') svg('path', { d: `M${p.check - 3},${midY} l2.5,2.5 l4,-5` }, check);
    }
    if (p.progress) svg('text', { class: 'progress', x: p.progress + (node._pw - 8) / 2, y: midY }, g).textContent = node._progress;
    for (const [kind, sign] of [['note', '≡'], ['link', '↗'], ['map', '⧉']]) {
      if (!p[kind]) continue;
      const icon = svg('g', { class: 'icon', 'data-action': kind, 'data-id': node.id }, g);
      svg('circle', { cx: p[kind], cy: midY, r: 8 }, icon);
      svg('text', { x: p[kind], y: midY }, icon).textContent = sign;
      svg('title', {}, icon).textContent = kind === 'note' ? node.note.slice(0, 500)
        : kind === 'link' ? node.link : 'Open the linked map';
    }

    const hasKids = node.children.length > 0 && parent !== null;
    if (hasKids) {
      roundButton(g, 'toggle' + (node.collapsed ? ' closed' : ''), edge + side * 11, midY,
        node.collapsed ? countBelow(node) : '−', 'toggle', node.id);
    }
    roundButton(g, 'add-btn', edge + side * (hasKids ? 32 : 12), midY, '+', 'add', node.id);
  }
}

// The path shows the maps above a linked map, then the focused branch.
function renderCrumbs() {
  const bar = $('crumbs');
  const crumb = (text, action) => {
    const b = document.createElement('button');
    b.textContent = text;
    b.onclick = action;
    return b;
  };
  const items = Core.mapPath(store.maps, map.id).map(step => crumb(step.map.tree.text, () => {
    openMap(step.map.id);
    showNode(step.nodeId);
  }));
  if (focusId !== null) {
    items.push(...Core.pathTo(map.tree, focusId).map((node, i) => crumb(node.text, () => focusOn(i === 0 ? null : node.id))));
  } else if (items.length) {
    items.push(crumb(map.tree.text, () => {}));
  }
  bar.hidden = !items.length;
  bar.replaceChildren(...items.flatMap((b, i) => i ? [' › ', b] : [b]));
}

// Opens the branches above a node, selects it and brings it on screen.
function showNode(id) {
  for (const n of Core.pathTo(map.tree, id).slice(0, -1)) delete n.collapsed;
  sel = id;
  save();
  render();
  reveal(id);
}

function countBelow(node) {
  let count = -1;
  Core.walk(node, () => count++);
  return count > 99 ? '99+' : count;
}

function markSelected() {
  nodesG.querySelectorAll('.node').forEach(g => g.classList.toggle('selected', Number(g.dataset.id) === sel));
}

function select(id) {
  sel = id;
  markSelected(); // no re-render: it would break double-click
}

// ================= Pan and zoom =================
function applyView() {
  viewport.setAttribute('transform', `translate(${vx},${vy}) scale(${vz})`);
}

const clampZoom = z => Math.max(0.2, Math.min(3, z));

function zoomAt(x, y, zoom) {
  const nz = clampZoom(zoom);
  vx = x - (x - vx) * (nz / vz);
  vy = y - (y - vy) * (nz / vz);
  vz = nz;
  applyView();
}

function fitView() {
  const box = nodesG.getBBox();
  if (!box.width) return;
  const w = world.clientWidth, h = world.clientHeight;
  vz = clampZoom(Math.min(w / (box.width + 120), h / (box.height + 120), 1.2));
  vx = (w - box.width * vz) / 2 - box.x * vz;
  vy = (h - box.height * vz) / 2 - box.y * vz;
  applyView();
}

// Pan only when the node is off screen.
function reveal(id) {
  const node = Core.find(map.tree, id);
  if (!node || !Core.find(viewRoot(), id) || node._x === undefined) return;
  const w = world.clientWidth, h = world.clientHeight;
  const left = node._x * vz + vx, top = node._y * vz + vy;
  if (left >= 0 && top >= 0 && left + node._w * vz <= w && top + node._h * vz <= h) return;
  vx = w / 2 - (node._x + node._w / 2) * vz;
  vy = h / 2 - (node._y + node._h / 2) * vz;
  applyView();
}

// Point on screen -> point on the map.
function toMap(clientX, clientY) {
  const r = world.getBoundingClientRect();
  return { x: (clientX - r.left - vx) / vz, y: (clientY - r.top - vy) / vz };
}

// ================= Editing =================
function startEdit(id, firstText) {
  const node = Core.find(map.tree, id);
  if (!node) return;
  finishEdit(true);
  reveal(id);
  select(id);
  editing = id;
  const r = world.getBoundingClientRect();
  const width = Math.max(node._w * vz, 140);
  Object.assign(editor.style, {
    display: 'block',
    left: r.left + node._x * vz + vx + (node._w * vz - width) / 2 + 'px',
    top: r.top + node._y * vz + vy + 'px',
    width: width + 'px',
    height: node._h * vz + 'px',
    fontSize: (node === viewRoot() ? 15 : 13) * vz + 'px',
  });
  editor.value = firstText ?? node.text;
  editor.focus();
  if (firstText === undefined) editor.select();
  else editor.setSelectionRange(editor.value.length, editor.value.length);
}

function finishEdit(keep) {
  if (editing === null) return;
  const node = Core.find(map.tree, editing);
  editing = null;
  const text = editor.value.trim();
  editor.style.display = 'none';
  if (keep && node && text && text !== node.text) {
    node.text = text;
    commit();
    if (node === map.tree) renderMapList();
  }
}

editor.addEventListener('blur', () => finishEdit(true));
editor.addEventListener('keydown', e => {
  e.stopPropagation();
  if (e.isComposing) return;
  if (e.key === 'Enter') { e.preventDefault(); finishEdit(true); }
  if (e.key === 'Escape') finishEdit(false);
  if (e.key === 'Tab') { e.preventDefault(); finishEdit(true); addChild(); }
});

// ================= Node actions =================
const selected = () => sel === null ? null : Core.find(map.tree, sel);

function addChild() {
  const parent = selected();
  if (!parent) return toast('Select a node first');
  const child = Core.newNode(map, 'New idea');
  delete parent.collapsed;
  parent.children.push(child);
  sel = child.id;
  commit();
  startEdit(child.id);
}

// The centre node on screen cannot be moved, removed or given siblings.
function movable(message = 'Not possible for the centre node') {
  const node = selected();
  if (!node) { toast('Select a node first'); return null; }
  if (node === viewRoot()) { toast(message); return null; }
  return node;
}

function addSibling(before = false) {
  const node = movable('Select a sub-topic first');
  if (!node) return;
  const parent = Core.parentOf(map.tree, sel);
  const sibling = Core.newNode(map, 'New idea');
  parent.children.splice(parent.children.indexOf(node) + (before ? 0 : 1), 0, sibling);
  sel = sibling.id;
  commit();
  startEdit(sibling.id);
}

function addParent() {
  if (!movable()) return;
  const parent = Core.insertParent(map, sel, 'New idea');
  sel = parent.id;
  commit();
  startEdit(parent.id);
}

function deleteSelected() {
  if (!movable("Can't delete the centre node")) return;
  const parent = Core.parentOf(map.tree, sel);
  Core.detach(map.tree, sel);
  sel = parent.id;
  commit();
}

function deleteOnly() {
  if (!movable("Can't delete the centre node")) return;
  sel = Core.dissolve(map.tree, sel).id;
  commit();
}

function moveSelected(how) {
  if (!movable()) return;
  if (how === 'out' && Core.parentOf(map.tree, sel) === viewRoot()) return toast('Already a main branch');
  if (!Core.shift(map.tree, sel, how)) return;
  commit();
  reveal(sel);
}

function toggle(id = sel) {
  const node = id === null ? null : Core.find(map.tree, id);
  if (!node || !node.children.length || node === viewRoot()) return;
  if (node.collapsed) delete node.collapsed;
  else node.collapsed = true;
  if (sel !== null && sel !== id && Core.find(node, sel)) sel = id;
  commitView();
}

function toggleTask(id = sel) {
  const node = id === null ? null : Core.find(map.tree, id);
  if (!node) return;
  if (node.task) delete node.task;
  else node.task = 'todo';
  commit();
}

function toggleDone(id = sel) {
  const node = id === null ? null : Core.find(map.tree, id);
  if (!node) return;
  node.task = node.task === 'done' ? 'todo' : 'done';
  commit();
}

function focusOn(id) {
  finishEdit(true);
  const node = id === null ? null : Core.find(map.tree, id);
  const previous = focusId;
  focusId = node && node !== map.tree ? node.id : null;
  sel = focusId ?? previous ?? map.tree.id;
  render();
  fitView();
}

function openLink(id = sel) {
  const node = id === null ? null : Core.find(map.tree, id);
  const url = node && Core.safeLink(node.link);
  if (url) window.open(url, '_blank', 'noopener');
}

// ---- Copy and paste ----
const normalise = text => text.replace(/\r\n/g, '\n').trim();

// Remembers the branch with all its details. text is the indented list for other apps;
// kept is false when there was no room to store notes, links and colours.
function remember(node) {
  const text = Core.toList(node);
  try {
    localStorage.setItem(CLIP_KEY, JSON.stringify({ text, node }, Core.dropLayout));
    return { text, kept: true };
  } catch (e) {
    localStorage.removeItem(CLIP_KEY);
    return { text, kept: false };
  }
}

const NO_ROOM = 'Storage is full, so nothing was cut. Only the text was copied.';

function savedClip() {
  try { return JSON.parse(localStorage.getItem(CLIP_KEY)); } catch (e) { return null; }
}

function copyNode() {
  const node = selected();
  if (!node) return false;
  const { text, kept } = remember(node);
  navigator.clipboard?.writeText(text).catch(() => {});
  toast(kept ? 'Copied' : 'Copied the text only. Storage is full.');
  return kept;
}

function cutNode() {
  if (!movable("Can't cut the centre node")) return;
  if (!copyNode()) return toast(NO_ROOM);
  deleteSelected();
  toast('Cut');
}

// text: what the system clipboard holds, or null if it could not be read.
// Our own copy keeps colours and notes.
function pasteText(text) {
  const target = selected();
  if (!target) return toast('Select a node first');
  const clip = savedClip();
  const own = clip?.node && (text === null || normalise(text) === normalise(clip.text));
  const sources = own ? [clip.node] : Core.parseList(text || '');
  if (!sources.length) return toast('Nothing to paste');
  const copies = sources.map(source => Core.cloneInto(map, source));
  delete target.collapsed;
  target.children.push(...copies);
  sel = copies[0].id;
  commit();
  reveal(sel);
}

async function pasteNode() {
  let text = null;
  try { text = await navigator.clipboard.readText(); } catch (e) { /* use our own copy */ }
  pasteText(text);
}

// Ctrl+C, Ctrl+X and Ctrl+V arrive here.
const forCanvas = e => editing === null && !overlayOpen() && !e.target.closest?.('input, textarea, select');

for (const type of ['copy', 'cut']) {
  document.addEventListener(type, e => {
    if (!forCanvas(e) || !selected()) return;
    if (type === 'cut' && !movable("Can't cut the centre node")) return;
    e.preventDefault();
    const { text, kept } = remember(selected());
    e.clipboardData.setData('text/plain', text);
    if (!kept) toast(type === 'cut' ? NO_ROOM : 'Copied the text only. Storage is full.');
    else if (type === 'cut') { deleteSelected(); toast('Cut'); }
    else toast('Copied');
  });
}

document.addEventListener('paste', e => {
  if (!forCanvas(e)) return;
  e.preventDefault();
  pasteText(e.clipboardData.getData('text/plain'));
});

// ---- Note and link panel ----
let noteFor = null;
let noteWas = '';
const noteFields = () => JSON.stringify([$('note-text').value, $('note-link').value]);
const notePanel = $('note-panel');
const overlayOpen = () => [searchBox, notePanel, $('help')].some(el => el.style.display === 'flex');

function openNote(id = sel) {
  const node = id === null ? null : Core.find(map.tree, id);
  if (!node) return toast('Select a node first');
  finishEdit(true);
  closeMenu();
  noteFor = node.id;
  $('note-title').textContent = node.text;
  $('note-text').value = node.note || '';
  $('note-link').value = node.link || '';
  noteWas = noteFields();
  notePanel.style.display = 'flex';
  $('note-text').focus();
}

function closeNote(keep) {
  if (noteFor === null) return;
  const node = Core.find(map.tree, noteFor);
  const note = $('note-text').value.trim();
  const typed = $('note-link').value.trim();
  const link = Core.safeLink(typed);
  if (keep && noteFields() === noteWas) keep = false; // untouched: don't overwrite another tab's note
  if (keep && typed && !link) return toast('Use a web address or a mailto: link');
  noteFor = null;
  notePanel.style.display = 'none';
  world.focus();
  if (!keep || !node || (note === (node.note || '') && link === (node.link || ''))) return;
  if (note) node.note = note; else delete node.note;
  if (link) node.link = link; else delete node.link;
  commit();
}

notePanel.addEventListener('keydown', e => {
  e.stopPropagation();
  if (e.key === 'Escape') closeNote(false);
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || e.target.id === 'note-link')) { e.preventDefault(); closeNote(true); }
});
notePanel.addEventListener('pointerdown', e => { if (e.target === notePanel) closeNote(true); });

function showHelp() {
  finishEdit(true);
  $('help').style.display = 'flex';
  $('help').querySelector('button').focus();
}

function closeHelp() {
  $('help').style.display = 'none';
  world.focus();
}
$('help').addEventListener('pointerdown', e => { if (e.target === $('help')) closeHelp(); });

function setColor(color) {
  const node = selected();
  if (!node) return;
  if (color) node.color = color;
  else delete node.color;
  commit();
}

// ================= Pointer: select, pan, pinch, drag to move =================
const pointers = new Map();
let drag = null;   // { id, x, y, active, touch }
let pan = null;    // { x, y }
let pinch = 0;     // distance between two fingers
let holdTimer = null;
let lastTap = { id: null, time: 0 };

const nodeAt = e => e.target.closest?.('.node');

world.addEventListener('pointerdown', e => {
  closeMenu();
  if (e.button !== 0) return;
  e.preventDefault(); // no text selection while dragging
  finishEdit(true);
  world.focus();

  const button = e.target.closest('[data-action]');
  if (button) {
    const id = Number(button.dataset.id);
    select(id);
    const action = button.dataset.action;
    if (action === 'add') addChild();
    else if (action === 'toggle') toggle(id);
    else if (action === 'check') toggleDone(id);
    return; // note and link act on click, so that a new tab may open
  }

  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 2) {
    cancelDrag();
    pan = null;
    pinch = 0;
    return;
  }

  const g = nodeAt(e);
  if (!g) {
    select(null);
    pan = { x: e.clientX - vx, y: e.clientY - vy };
    return;
  }
  const id = Number(g.dataset.id);
  select(id);
  const touch = e.pointerType !== 'mouse';
  drag = { id, x: e.clientX, y: e.clientY, active: false, held: false, touch };
  if (touch) {
    // Touch: hold first, then move the node or release for the menu. A quick swipe pans.
    holdTimer = setTimeout(() => {
      if (drag) { drag.held = true; navigator.vibrate?.(15); g.classList.add('lifted'); }
    }, 400);
  }
});

window.addEventListener('pointermove', e => {
  if (!pointers.has(e.pointerId)) return;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    const dist = Math.hypot(a.x - b.x, a.y - b.y);
    const r = world.getBoundingClientRect();
    if (pinch) zoomAt((a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top, vz * dist / pinch);
    pinch = dist;
    return;
  }

  if (drag) {
    const far = Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 6;
    if (!drag.active && far) {
      if (drag.touch && !drag.held) {
        cancelDrag();
        pan = { x: e.clientX - vx, y: e.clientY - vy };
      } else if (drag.id !== viewRoot().id) {
        drag.active = true;
        document.body.classList.add('dragging');
      }
    }
    if (drag?.active) showDrop(dropTarget(e.clientX, e.clientY));
  } else if (pan) {
    vx = e.clientX - pan.x;
    vy = e.clientY - pan.y;
    applyView();
  }
});

world.addEventListener('click', e => {
  const button = e.target.closest('[data-action]');
  if (button?.dataset.action === 'note') openNote(Number(button.dataset.id));
  if (button?.dataset.action === 'link') openLink(Number(button.dataset.id));
  if (button?.dataset.action === 'map') openLinked(Number(button.dataset.id));
});

function endPointer(e) {
  if (!pointers.delete(e.pointerId)) return;
  const d = drag;
  cancelDrag();
  pan = null;
  pinch = 0;
  if (!d || e.type === 'pointercancel') return;

  if (d.active) {
    const target = dropTarget(e.clientX, e.clientY, d.id);
    if (target && Core.move(map.tree, d.id, target.id, target.where)) {
      sel = d.id;
      commit();
    }
    return;
  }
  if (d.held) return openMenu(d.id, e.clientX, e.clientY);

  // Two quick taps or clicks open the editor.
  const now = Date.now();
  if (lastTap.id === d.id && now - lastTap.time < 400) {
    lastTap = { id: null, time: 0 };
    startEdit(d.id);
  } else {
    lastTap = { id: d.id, time: now };
  }
}
window.addEventListener('pointerup', endPointer);
window.addEventListener('pointercancel', endPointer);

function cancelDrag() {
  clearTimeout(holdTimer);
  drag = null;
  document.body.classList.remove('dragging');
  showDrop(null);
  nodesG.querySelector('.lifted')?.classList.remove('lifted');
}

// Which node is under the pointer, and would the drop go into it or next to it?
function dropTarget(clientX, clientY, id = drag?.id) {
  const p = toMap(clientX, clientY);
  const moving = Core.find(map.tree, id);
  if (!moving) return null;
  for (const g of nodesG.querySelectorAll('.node')) {
    const node = Core.find(map.tree, Number(g.dataset.id));
    if (p.x < node._x || p.x > node._x + node._w) continue;
    if (p.y < node._y - V_GAP / 2 || p.y > node._y + node._h + V_GAP / 2) continue;
    if (Core.find(moving, node.id)) return null; // not into itself
    const part = (p.y - node._y) / node._h;
    const where = node === viewRoot() ? 'child' : part < 0.3 ? 'before' : part > 0.7 ? 'after' : 'child';
    return { id: node.id, where };
  }
  return null;
}

function showDrop(target) {
  $('drop-mark').replaceChildren();
  nodesG.querySelector('.drop-into')?.classList.remove('drop-into');
  if (!target) return;
  if (target.where === 'child') {
    nodesG.querySelector(`.node[data-id="${target.id}"]`)?.classList.add('drop-into');
    return;
  }
  const node = Core.find(map.tree, target.id);
  const y = target.where === 'before' ? node._y - V_GAP / 2 : node._y + node._h + V_GAP / 2;
  svg('line', { x1: node._x, x2: node._x + node._w, y1: y, y2: y }, $('drop-mark'));
}

world.addEventListener('wheel', e => {
  e.preventDefault();
  finishEdit(true);
  closeMenu();
  if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
    vx -= e.deltaX;
    return applyView();
  }
  const r = world.getBoundingClientRect();
  zoomAt(e.clientX - r.left, e.clientY - r.top, vz * (e.deltaY > 0 ? 0.92 : 1.08));
}, { passive: false });

world.addEventListener('contextmenu', e => {
  e.preventDefault();
  const g = nodeAt(e);
  if (!g || e.pointerType === 'touch') return; // touch uses hold-and-release
  openMenu(Number(g.dataset.id), e.clientX, e.clientY);
});

// ================= Menus =================
function openPopup(items, x, y) {
  menu.replaceChildren(...items);
  menu.style.display = 'block';
  menu.style.left = Math.max(8, Math.min(x, innerWidth - menu.offsetWidth - 8)) + 'px';
  menu.style.top = Math.max(8, Math.min(y, innerHeight - menu.offsetHeight - 8)) + 'px';
}

function closeMenu() {
  menu.style.display = 'none';
}

function item(label, action) {
  const b = document.createElement('button');
  b.className = 'item';
  b.textContent = label;
  b.onclick = () => { closeMenu(); action(); };
  return b;
}

function openMenu(id, x, y) {
  select(id);
  const node = selected();
  const top = node === viewRoot();
  const swatches = document.createElement('div');
  swatches.className = 'swatches';
  for (const color of ['', ...Core.COLORS]) {
    const b = document.createElement('button');
    b.className = 'swatch';
    b.title = color ? 'Colour this branch' : 'No colour';
    b.style.background = color || 'transparent';
    b.textContent = color ? '' : '✕';
    b.onclick = () => { closeMenu(); setColor(color); };
    swatches.appendChild(b);
  }
  const when = (condition, ...items) => condition ? items : [];
  openPopup([
    swatches,
    item('Add sub-topic', addChild),
    ...when(!top, item('Add sibling above', () => addSibling(true)), item('Add parent', addParent)),
    item('Rename', () => startEdit(sel)),
    item('Note and link…', () => openNote()),
    ...when(node.link, item('Open link', () => openLink())),
    item(node.task ? 'Remove task' : 'Make task', () => toggleTask()),
    ...when(node.task, item(node.task === 'done' ? 'Mark not done' : 'Mark done', () => toggleDone())),
    separator(),
    ...when(linkedMap(node),
      item('Open linked map', () => openLinked()),
      item('Bring back into this map', bringBack),
      item('Remove map link', removeMapLink)),
    ...when(!linkedMap(node) && !top, item('Make this a new map', makeMap)),
    ...when(!linkedMap(node) && store.maps.length > 1, item('Link to map…', () => chooseMapLink(x, y))),
    separator(),
    ...when(node.children.length && !top, item(node.collapsed ? 'Expand' : 'Collapse', () => toggle())),
    ...when(node.children.length && !top, item('Focus on this branch', () => focusOn(sel))),
    ...when(focusId !== null, item('Show whole map', () => focusOn(null))),
    item('Copy', copyNode),
    ...when(!top, item('Cut', cutNode)),
    item('Paste', pasteNode),
    ...when(!top, separator(),
      item('Delete this node only', deleteOnly),
      item('Delete with sub-topics', deleteSelected)),
  ], x, y);
}

function separator() {
  const d = document.createElement('div');
  d.className = 'line';
  return d;
}

function moreMenu(event) {
  const layout = (value, label) => item((!!map.layout === !!value ? '✓ ' : '\u2003') + label, () => setLayout(value));
  buttonMenu(event, [
    heading('Layout of this map'),
    layout(undefined, 'Right'),
    layout('both', 'Both sides'),
    separator(),
    item('Keyboard shortcuts', showHelp),
    item('Delete this map…', deleteMap),
  ]);
}

function setLayout(value) {
  if (value) map.layout = value;
  else delete map.layout;
  save();
  render();
  fitView();
}

function heading(text) {
  const d = document.createElement('div');
  d.className = 'heading';
  d.textContent = text;
  return d;
}

function buttonMenu(event, items) {
  const r = event.currentTarget.getBoundingClientRect();
  openPopup(items, r.left, r.bottom + 4);
}

function exportMenu(event) {
  const items = [];
  const section = (title, tree) => {
    if (title) items.push(heading(title));
    for (const [what, label] of [['picture', 'Map picture'], ['outline', 'Text outline'], ['both', 'Picture + outline']]) {
      items.push(heading(label));
      for (const format of ['png', 'pdf']) {
        items.push(item(format.toUpperCase(), async () => {
          try {
            download(await exportFile(tree, what, format, map.layout === 'both'), `${fileName(tree)}-${what}.${format}`);
          } catch (e) {
            toast('Export failed: ' + e.message);
          }
        }));
      }
    }
  };
  if (focusId !== null) {
    section('— Focused branch —', viewRoot());
    items.push(separator());
    section('— Whole map —', map.tree);
  } else {
    section('', map.tree);
  }
  buttonMenu(event, items);
}

function backupMenu(event) {
  const day = new Date().toLocaleDateString('en-CA');
  buttonMenu(event, [
    item('Download this map', () => downloadJson([map], `${fileName()}.json`)),
    item('Download all maps', () => downloadJson(store.maps, `mindmaps-${day}.json`)),
    item('Import a file…', () => $('import-file').click()),
    separator(),
    ...autoBackupItems(),
  ]);
}

function autoBackupItems() {
  if (!Backup.supported()) return [heading('Auto-backup needs Chrome or Edge on a computer')];
  const { state, folder, time, waiting, message } = Backup.info;
  if (state === 'off') return [item('Auto-backup to a folder…', Backup.connect)];
  const items = [];
  if (state === 'ok') {
    const at = time.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    items.push(heading(`Auto-backup to “${folder}” · saved ${at}`), item('Back up now', () => Backup.run()));
  } else if (state === 'paused') {
    items.push(heading(`Auto-backup needs access to “${folder}”`), item('Allow access', Backup.allow));
  } else if (state === 'held') {
    items.push(heading(waiting.length
      ? `“${folder}” has ${waiting.length} map(s) that are not here`
      : `The backup file in “${folder}” cannot be read`));
    if (waiting.length) items.push(item('Load them into this browser', Backup.load));
    items.push(item('Replace the folder copy', () => Backup.run(true)));
  } else {
    items.push(heading(`Auto-backup failed: ${message}`), item('Try again', () => Backup.run()));
  }
  items.push(item('Choose another folder…', Backup.connect), item('Stop auto-backup', Backup.stop));
  return items;
}

function showBackupState() {
  const { state, folder } = Backup.info;
  const button = $('btn-backup');
  const bad = ['paused', 'held', 'error'].includes(state);
  button.textContent = state === 'ok' ? 'Backup ✓' : bad ? 'Backup !' : 'Backup';
  button.classList.toggle('warn', bad);
  button.title = state === 'ok' ? `Auto-backup to “${folder}” is on` : bad ? 'Auto-backup stopped' : '';
}

// ================= Files =================
const fileName = (tree = map.tree) => tree.text.replace(/[\\/:*?"<>|]+/g, '').trim().slice(0, 60) || 'mindmap';

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

function downloadJson(maps, name) {
  download(new Blob([Core.backup(maps)], { type: 'application/json' }), name);
}

$('import-file').addEventListener('change', async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const maps = Core.readBackup(await file.text());
    store.maps.push(...maps);
    openMap(maps[0].id);
    toast(`Imported ${maps.length} map(s)`);
  } catch (err) {
    toast('That file is not a mind map backup');
  }
});

// ================= Maps =================
function openMap(id) {
  finishEdit(true);
  map = store.maps.find(m => m.id === id) || store.maps[0];
  store.currentId = map.id;
  focusId = null;
  sel = map.tree.id;
  historyOf();
  save();
  renderMapList();
  render();
  fitView();
}

function renderMapList() {
  $('maps').replaceChildren(...store.maps.map(m => new Option(m.tree.text, m.id, false, m === map)));
}

function newMap() {
  const created = Core.blankMap();
  store.maps.push(created);
  openMap(created.id);
  startEdit(map.tree.id);
}

function deleteMap() {
  if (!confirm(`Delete the map "${map.tree.text}"? Undo cannot bring it back.`)) return;
  store.maps = store.maps.filter(m => m !== map);
  history.delete(map.id);
  if (!store.maps.length) store.maps.push(Core.blankMap());
  openMap(store.maps[0].id);
}

// ================= Search =================
let results = [];
let active = 0;

function openSearch() {
  finishEdit(true);
  closeMenu();
  searchBox.style.display = 'flex';
  searchInput.value = '';
  showResults();
  searchInput.focus();
}

function closeSearch() {
  searchBox.style.display = 'none';
  world.focus();
}

function showResults() {
  results = Core.search(store.maps, searchInput.value);
  active = 0;
  const list = results.map((r, i) => {
    const li = document.createElement('li');
    const name = document.createElement('div');
    name.textContent = r.text;
    const path = document.createElement('small');
    path.textContent = r.path.join(' › ') || 'Centre node';
    li.append(name, path);
    li.onclick = () => goTo(i);
    return li;
  });
  if (!list.length && searchInput.value.trim()) {
    const li = document.createElement('li');
    li.textContent = 'No match';
    list.push(li);
  }
  $('search-results').replaceChildren(...list);
  markResult();
}

function markResult() {
  [...$('search-results').children].forEach((li, i) => li.classList.toggle('active', i === active && !!results.length));
  $('search-results').children[active]?.scrollIntoView({ block: 'nearest' });
}

function goTo(i) {
  const r = results[i];
  if (!r) return;
  closeSearch();
  if (map.id !== r.mapId) openMap(r.mapId);
  for (const n of Core.pathTo(map.tree, r.nodeId).slice(0, -1)) delete n.collapsed;
  sel = r.nodeId;
  focusId = null;
  commitView();
  reveal(sel);
}

searchInput.addEventListener('input', showResults);
searchInput.addEventListener('keydown', e => {
  e.stopPropagation();
  if (e.key === 'Escape') closeSearch();
  if (e.key === 'Enter') goTo(active);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    active = Math.max(0, Math.min(results.length - 1, active + (e.key === 'ArrowDown' ? 1 : -1)));
    markResult();
  }
});
searchBox.addEventListener('pointerdown', e => { if (e.target === searchBox) closeSearch(); });

// ================= Keyboard =================
function navigate(key) {
  const node = selected();
  const top = viewRoot();
  if (!node) return select(top.id);
  const parent = node === top ? null : Core.parentOf(map.tree, sel);
  let next = null;
  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    const direction = key === 'ArrowRight' ? 1 : -1;
    if (node === top) {
      next = node.children.find(c => c._side === direction);
    } else if (direction !== node._side) {
      next = parent;
    } else if (node.children.length) {
      if (node.collapsed) return toggle();
      next = node.children[0];
    }
  } else if (parent) {
    next = parent.children[parent.children.indexOf(node) + (key === 'ArrowUp' ? -1 : 1)];
  }
  if (next) { select(next.id); reveal(next.id); }
}

// Alt + arrow: towards the centre moves a level out, away from it moves a level in.
function moveByArrow(key) {
  if (key === 'ArrowUp' || key === 'ArrowDown') return moveSelected(key === 'ArrowUp' ? 'up' : 'down');
  const node = selected();
  if (node) moveSelected((key === 'ArrowRight' ? 1 : -1) === node._side ? 'in' : 'out');
}

document.addEventListener('keydown', e => {
  const ctrl = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  if (e.key === 'Escape' && $('help').style.display === 'flex') return closeHelp();
  // A click on the panel's blank area moves focus out of it; its keys must still work.
  if (noteFor !== null) {
    if (e.key === 'Escape') closeNote(false);
    if (e.key === 'Enter' && ctrl) { e.preventDefault(); closeNote(true); }
    return;
  }
  if (ctrl && key === 'k' && !overlayOpen()) { e.preventDefault(); return openSearch(); }
  if (editing !== null || overlayOpen() || e.target.tagName === 'INPUT') return;
  if (e.target.tagName === 'SELECT' || (e.target.tagName === 'BUTTON' && (e.key === 'Enter' || e.key === ' '))) return;
  if (e.key === 'Escape') { closeMenu(); return select(null); }

  const run = action => {
    e.preventDefault();
    closeMenu();
    action();
  };

  if (e.altKey && !ctrl) {
    // e.code, because Alt changes the typed character on some keyboards
    const actions = { KeyN: () => openNote(), KeyT: () => toggleTask(), KeyX: () => toggleDone() };
    if (e.key.startsWith('Arrow')) run(() => moveByArrow(e.key));
    else if (actions[e.code]) run(actions[e.code]);
    return;
  }

  if (ctrl) {
    // Ctrl+C, X and V are left to the browser: see the copy and paste events.
    const actions = {
      z: e.shiftKey ? doRedo : doUndo,
      y: doRedo,
      s: () => downloadJson([map], `${fileName()}.json`),
      '/': () => toggle(),
      enter: addParent,
    };
    if (actions[key] && !e.altKey) run(actions[key]);
    return;
  }

  const actions = {
    Tab: addChild,
    Enter: () => addSibling(e.shiftKey),
    Delete: e.shiftKey ? deleteOnly : deleteSelected,
    Backspace: e.shiftKey ? deleteOnly : deleteSelected,
    F2: () => sel !== null && startEdit(sel),
    F6: () => focusOn(e.shiftKey ? null : sel),
    ' ': () => sel !== null && startEdit(sel, selected().text),
  };
  if (actions[e.key]) run(actions[e.key]);
  else if (e.key.startsWith('Arrow')) run(() => navigate(e.key));
  else if (e.key.length === 1 && sel !== null) run(() => startEdit(sel, e.key)); // typing replaces the text
});

// ================= Start =================
let toastTimer;
function toast(message) {
  const t = $('toast');
  t.textContent = message;
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), 2500);
}

document.addEventListener('pointerdown', e => {
  if (!menu.contains(e.target) && !e.target.closest('#bar')) closeMenu();
});

// A focused button would run again on Enter or Space.
$('bar').addEventListener('click', e => e.target.closest('button')?.blur());

function start() {
  const raw = localStorage.getItem(STORE_KEY);
  try {
    store = Core.loadStore(raw, localStorage.getItem(LEGACY_KEY));
  } catch (e) {
    // Keep the unreadable data instead of overwriting it.
    if (raw) localStorage.setItem(STORE_KEY + '-unreadable', raw);
    store = Core.loadStore(null, null);
    Backup.forget(); // the folder copy may be the only good one: do not write over it
    toast('Saved maps could not be read. They are kept aside.');
  }
  openMap(store.currentId);
  world.focus();
  Backup.init({
    maps: () => store.maps,
    add: maps => { store.maps.push(...maps); openMap(maps[0].id); },
    onState: showBackupState,
    notify: toast,
  });
}

// Another tab saved: take its data, so this tab does not overwrite it.
window.addEventListener('storage', e => {
  if (e.key !== STORE_KEY || !e.newValue) return;
  try {
    const next = Core.loadStore(e.newValue);
    const openId = map.id;
    editing = null;
    editor.style.display = 'none';
    cancelDrag();
    store = next;
    map = store.maps.find(m => m.id === openId) || store.maps[0];
    store.currentId = map.id;
    for (const [id, h] of history) {
      const m = store.maps.find(x => x.id === id);
      const now = m && JSON.stringify({ tree: m.tree, nextId: m.nextId }, Core.dropLayout);
      if (now !== h.undo[h.undo.length - 1]) history.delete(id);
    }
    historyOf();
    if (!Core.find(map.tree, sel)) sel = map.tree.id;
    // Keep a half-typed note open unless its node is gone (ids repeat across maps).
    if (noteFor !== null && (map.id !== openId || !Core.find(map.tree, noteFor))) closeNote(false);
    renderMapList();
    render();
  } catch (err) { /* ignore a half-written value */ }
});

start();
