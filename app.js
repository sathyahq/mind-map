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
  map.tree = data.tree;
  map.nextId = data.nextId;
  const path = sel !== null && Core.pathTo(map.tree, sel);
  // A selection inside a closed branch moves up to the node that hides it.
  sel = path ? (path.slice(0, -1).find(n => n.collapsed) || path[path.length - 1]).id : map.tree.id;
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

// ================= Layout =================
const measureCtx = document.createElement('canvas').getContext('2d');

function measure(node, isRoot) {
  measureCtx.font = (isRoot ? '600 15px ' : '13px ') + FONT;
  node._w = measureCtx.measureText(node.text).width + NODE_PAD_X * 2 + (isRoot ? ROOT_EXTRA * 2 : 0);
  node._h = NODE_H + (isRoot ? ROOT_EXTRA : 0);
  const kids = node.collapsed ? [] : node.children;
  kids.forEach(c => measure(c, false));
  node._kids = kids.reduce((sum, c, i) => sum + c._th + (i ? V_GAP : 0), 0);
  node._th = Math.max(node._h, node._kids);
}

// Positions the visible nodes. Returns [{ node, parent, color }] in drawing order.
function layoutTree(tree) {
  measure(tree, true);
  const list = [];
  (function place(node, parent, x, y, inherited) {
    const color = node.color || inherited;
    node._x = x;
    node._y = y + (node._th - node._h) / 2;
    list.push({ node, parent, color });
    if (node.collapsed) return;
    let childY = y + (node._th - node._kids) / 2;
    for (const c of node.children) {
      place(c, node, x + node._w + H_GAP, childY, color);
      childY += c._th + V_GAP;
    }
  })(tree, null, 0, 0, undefined);
  return list;
}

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
  for (const { node, parent, color } of layoutTree(map.tree)) {
    const midY = node._y + node._h / 2;
    const right = node._x + node._w;

    if (parent) {
      const x1 = parent._x + parent._w, y1 = parent._y + parent._h / 2;
      const mx = (x1 + node._x) / 2;
      const link = svg('path', { class: 'link', d: `M${x1},${y1} C${mx},${y1} ${mx},${midY} ${node._x},${midY}` }, linksG);
      if (color) link.style.stroke = color;
    }

    const g = svg('g', {
      class: 'node' + (parent ? '' : ' root') + (node.id === sel ? ' selected' : ''),
      'data-id': node.id,
    }, nodesG);
    // Invisible area that keeps the buttons on screen while the pointer moves to them.
    svg('rect', { class: 'hit', x: node._x, y: node._y, width: node._w + 44, height: node._h }, g);
    const box = svg('rect', { class: 'box', x: node._x, y: node._y, width: node._w, height: node._h, rx: 8 }, g);
    if (color) {
      box.style.stroke = color;
      box.style.fill = `color-mix(in srgb, ${color} 18%, #1a1a1a)`;
    }
    svg('text', { x: node._x + node._w / 2, y: midY }, g).textContent = node.text;

    const hasKids = node.children.length > 0;
    if (hasKids) {
      roundButton(g, 'toggle' + (node.collapsed ? ' closed' : ''), right + 11, midY,
        node.collapsed ? countBelow(node) : '−', 'toggle', node.id);
    }
    roundButton(g, 'add-btn', right + (hasKids ? 32 : 12), midY, '+', 'add', node.id);
  }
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
  if (!node || node._x === undefined) return;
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
    fontSize: (node === map.tree ? 15 : 13) * vz + 'px',
  });
  editor.value = firstText ?? node.text;
  editor.focus();
  if (firstText === undefined) editor.select();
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

function addSibling() {
  const node = selected();
  const parent = node && Core.parentOf(map.tree, sel);
  if (!parent) return toast('Select a sub-topic first');
  const sibling = Core.newNode(map, 'New idea');
  parent.children.splice(parent.children.indexOf(node) + 1, 0, sibling);
  sel = sibling.id;
  commit();
  startEdit(sibling.id);
}

function deleteSelected() {
  const parent = selected() && Core.parentOf(map.tree, sel);
  if (!parent) return toast("Can't delete the centre node");
  Core.detach(map.tree, sel);
  sel = parent.id;
  commit();
}

function toggle(id = sel) {
  const node = id === null ? null : Core.find(map.tree, id);
  if (!node || !node.children.length) return;
  if (node.collapsed) delete node.collapsed;
  else node.collapsed = true;
  if (sel !== null && sel !== id && Core.find(node, sel)) sel = id;
  commitView();
}

function copyNode() {
  const node = selected();
  if (!node) return false;
  try {
    localStorage.setItem(CLIP_KEY, JSON.stringify(node, Core.dropLayout));
  } catch (e) {
    toast('This branch is too large to copy');
    return false;
  }
  toast('Copied');
  return true;
}

function cutNode() {
  if (!selected() || sel === map.tree.id) return toast("Can't cut the centre node");
  if (copyNode()) { deleteSelected(); toast('Cut'); }
}

function pasteNode() {
  const target = selected();
  const clip = localStorage.getItem(CLIP_KEY);
  if (!target) return toast('Select a node first');
  if (!clip) return toast('Nothing to paste');
  const copy = Core.cloneInto(map, JSON.parse(clip));
  delete target.collapsed;
  target.children.push(copy);
  sel = copy.id;
  commit();
  reveal(sel);
}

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
    if (button.dataset.action === 'add') addChild();
    else toggle(id);
    return;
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
      } else if (drag.id !== map.tree.id) {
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
    const where = node === map.tree ? 'child' : part < 0.3 ? 'before' : part > 0.7 ? 'after' : 'child';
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
  const isRoot = node === map.tree;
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
  openPopup([
    swatches,
    item('Add sub-topic', addChild),
    item('Rename', () => startEdit(sel)),
    ...(node.children.length ? [item(node.collapsed ? 'Expand' : 'Collapse', () => toggle())] : []),
    item('Copy', copyNode),
    ...(isRoot ? [] : [item('Cut', cutNode)]),
    item('Paste', pasteNode),
    ...(isRoot ? [] : [item('Delete', deleteSelected)]),
  ], x, y);
}

function buttonMenu(event, items) {
  const r = event.currentTarget.getBoundingClientRect();
  openPopup(items, r.left, r.bottom + 4);
}

function exportMenu(event) {
  const heading = text => {
    const d = document.createElement('div');
    d.className = 'heading';
    d.textContent = text;
    return d;
  };
  const items = [];
  for (const [what, label] of [['picture', 'Map picture'], ['outline', 'Text outline'], ['both', 'Picture + outline']]) {
    items.push(heading(label));
    for (const format of ['png', 'pdf']) {
      items.push(item(format.toUpperCase(), async () => {
        try {
          download(await exportFile(map.tree, what, format), `${fileName()}-${what}.${format}`);
        } catch (e) {
          toast('Export failed: ' + e.message);
        }
      }));
    }
  }
  buttonMenu(event, items);
}

function backupMenu(event) {
  const day = new Date().toLocaleDateString('en-CA');
  buttonMenu(event, [
    item('Download this map', () => downloadJson([map], `${fileName()}.json`)),
    item('Download all maps', () => downloadJson(store.maps, `mindmaps-${day}.json`)),
    item('Import a file…', () => $('import-file').click()),
  ]);
}

// ================= Files =================
const fileName = () => map.tree.text.replace(/[\\/:*?"<>|]+/g, '').trim().slice(0, 60) || 'mindmap';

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
  if (!node) return select(map.tree.id);
  const parent = Core.parentOf(map.tree, sel);
  let next = null;
  if (key === 'ArrowRight' && node.children.length) {
    if (node.collapsed) return toggle();
    next = node.children[0];
  } else if (key === 'ArrowLeft') {
    next = parent;
  } else if (parent && (key === 'ArrowUp' || key === 'ArrowDown')) {
    next = parent.children[parent.children.indexOf(node) + (key === 'ArrowUp' ? -1 : 1)];
  }
  if (next) { select(next.id); reveal(next.id); }
}

document.addEventListener('keydown', e => {
  const ctrl = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  if (ctrl && key === 'k') { e.preventDefault(); return openSearch(); }
  if (editing !== null || searchBox.style.display === 'flex' || e.target.tagName === 'INPUT') return;
  if (e.target.tagName === 'SELECT' || (e.target.tagName === 'BUTTON' && (e.key === 'Enter' || e.key === ' '))) return;
  if (e.key === 'Escape') { closeMenu(); return select(null); }

  if (ctrl) {
    const actions = {
      z: e.shiftKey ? doRedo : doUndo,
      y: doRedo,
      c: copyNode,
      x: cutNode,
      v: pasteNode,
      s: () => downloadJson([map], `${fileName()}.json`),
    };
    if (actions[key] && !e.altKey) { e.preventDefault(); actions[key](); }
    return;
  }

  const actions = {
    Tab: addChild,
    Enter: addSibling,
    Delete: deleteSelected,
    Backspace: deleteSelected,
    F2: () => sel !== null && startEdit(sel),
    ' ': () => toggle(),
  };
  if (actions[e.key]) {
    e.preventDefault();
    closeMenu();
    actions[e.key]();
  } else if (e.key.startsWith('Arrow')) {
    e.preventDefault();
    navigate(e.key);
  } else if (e.key.length === 1 && !e.altKey && sel !== null) {
    e.preventDefault();
    startEdit(sel, e.key); // start typing to replace the text
  }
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
    toast('Saved maps could not be read. They are kept aside.');
  }
  openMap(store.currentId);
  world.focus();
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
    renderMapList();
    render();
  } catch (err) { /* ignore a half-written value */ }
});

start();
