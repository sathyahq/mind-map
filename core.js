// Data and tree logic. No DOM here, so it also runs under `node --test`.
(function (exports) {
  'use strict';

  const COLORS = ['#e5484d', '#f76b15', '#ffc53d', '#46a758', '#12a594', '#0090ff', '#8e4ec6', '#d6409f'];

  // ---- Tree helpers ----
  function walk(node, fn, parent = null, depth = 0) {
    fn(node, parent, depth);
    for (const c of node.children) walk(c, fn, node, depth + 1);
  }

  // Path from the root to the node with this id, or null.
  function pathTo(node, id) {
    if (node.id === id) return [node];
    for (const c of node.children) {
      const rest = pathTo(c, id);
      if (rest) return [node, ...rest];
    }
    return null;
  }

  function find(tree, id) {
    const path = pathTo(tree, id);
    return path ? path[path.length - 1] : null;
  }

  function parentOf(tree, id) {
    const path = pathTo(tree, id);
    return path && path.length > 1 ? path[path.length - 2] : null;
  }

  // ---- Changes ----
  function newNode(map, text) {
    return { id: map.nextId++, text, children: [] };
  }

  // Removes a node (never the root) and returns it, or null.
  function detach(tree, id) {
    const parent = parentOf(tree, id);
    if (!parent) return null;
    const i = parent.children.findIndex(c => c.id === id);
    return parent.children.splice(i, 1)[0];
  }

  // Moves a node. where: 'child' (into target), 'before' or 'after' (next to target).
  // Returns false when the move is not possible.
  function move(tree, id, targetId, where) {
    const node = find(tree, id);
    if (!node || node === tree || find(node, targetId)) return false; // not into itself
    const target = find(tree, targetId);
    if (!target) return false;
    if (where !== 'child' && target === tree) return false;

    detach(tree, id);
    if (where === 'child') {
      target.children.push(node);
      delete target.collapsed;
    } else {
      const parent = parentOf(tree, targetId);
      const i = parent.children.indexOf(target);
      parent.children.splice(where === 'after' ? i + 1 : i, 0, node);
    }
    return true;
  }

  // Puts a new node between this node and its parent. Returns it, or null for the root.
  function insertParent(map, id, text) {
    const parent = parentOf(map.tree, id);
    if (!parent) return null;
    const i = parent.children.findIndex(c => c.id === id);
    const node = newNode(map, text);
    node.children = [parent.children[i]];
    parent.children[i] = node;
    return node;
  }

  // Removes one node; its sub-topics take its place. Returns the parent, or null for the root.
  function dissolve(tree, id) {
    const parent = parentOf(tree, id);
    if (!parent) return null;
    const i = parent.children.findIndex(c => c.id === id);
    parent.children.splice(i, 1, ...parent.children[i].children);
    return parent;
  }

  // Keyboard move: 'up', 'down' (reorder), 'out' (one level up), 'in' (under the sibling above).
  function shift(tree, id, how) {
    const parent = parentOf(tree, id);
    if (!parent) return false;
    const list = parent.children;
    const i = list.findIndex(c => c.id === id);
    if (how === 'out') return parent !== tree && move(tree, id, parent.id, 'after');
    if (how === 'in') return i > 0 && move(tree, id, list[i - 1].id, 'child');
    const j = i + (how === 'up' ? -1 : 1);
    if (j < 0 || j >= list.length) return false;
    [list[i], list[j]] = [list[j], list[i]];
    return true;
  }

  // [done, total] of the tasks below a node.
  function progress(node) {
    let done = 0, total = 0;
    walk(node, n => {
      if (n === node || !n.task) return;
      total++;
      if (n.task === 'done') done++;
    });
    return [done, total];
  }

  // Only web and mail links are allowed. Returns '' for anything else.
  function safeLink(text) {
    const value = String(text || '').trim();
    if (!value || /\s/.test(value)) return '';
    if (/^(https?:\/\/|mailto:)/i.test(value)) return value;
    if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(value)) return ''; // javascript:, data:, file:
    return 'https://' + value;
  }

  // ---- Indented lists ----
  function toList(node) {
    const lines = [];
    walk(node, (n, parent, depth) => {
      const box = n.task ? (n.task === 'done' ? '[x] ' : '[ ] ') : '';
      lines.push('  '.repeat(depth) + '- ' + box + n.text);
    });
    return lines.join('\n');
  }

  // Indented or bulleted text -> array of { text, task, children }.
  function parseList(text) {
    const top = [];
    const stack = []; // { indent, node }
    for (const line of String(text).split(/\r?\n/).slice(0, 2000)) {
      const indent = line.match(/^\s*/)[0].replace(/\t/g, '    ').length;
      let value = line.trim().replace(/^([-*+•◦▪]|\d{1,3}[.)])(\s+|$)/, '');
      const box = value.match(/^\[([ xX]?)\]\s*/);
      if (box) value = value.slice(box[0].length);
      if (!value) continue;
      const node = { text: value, children: [] };
      if (box) node.task = box[1].toLowerCase() === 'x' ? 'done' : 'todo';
      while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
      (stack.length ? stack[stack.length - 1].node.children : top).push(node);
      stack.push({ indent, node });
    }
    return top;
  }

  // Deep copy of a subtree with fresh ids from this map. Also drops unknown fields.
  function cloneInto(map, node) {
    const copy = newNode(map, String(node.text));
    if (node.collapsed) copy.collapsed = true;
    if (COLORS.includes(node.color)) copy.color = node.color;
    if (typeof node.note === 'string' && node.note) copy.note = node.note;
    if (safeLink(node.link)) copy.link = safeLink(node.link);
    if (typeof node.mapLink === 'string' && node.mapLink) copy.mapLink = node.mapLink;
    if (node.task === 'todo' || node.task === 'done') copy.task = node.task;
    copy.children = (Array.isArray(node.children) ? node.children : [])
      .map(c => cloneInto(map, c));
    return copy;
  }

  // ---- Maps ----
  let mapCounter = 0;
  function mapFromTree(source) {
    if (!source || typeof source.text !== 'string') throw new Error('Not a mind map');
    const map = { id: 'm' + Date.now().toString(36) + (mapCounter++).toString(36), nextId: 1 };
    map.tree = cloneInto(map, source);
    return map;
  }

  function blankMap(text = 'Central Idea') {
    return mapFromTree({ text, children: [] });
  }

  // Reads what is in browser storage. `legacy` is the old single-map value.
  function loadStore(raw, legacy) {
    if (raw) {
      const data = JSON.parse(raw);
      if (!data || !Array.isArray(data.maps) || !data.maps.length) throw new Error('Bad saved data');
      return data;
    }
    const maps = legacy ? [mapFromTree(JSON.parse(legacy).tree)] : [blankMap()];
    return { version: 3, maps, currentId: maps[0].id };
  }

  // ---- Backup files ----
  function backup(maps) {
    return JSON.stringify({ app: 'mindmap', version: 3, maps }, dropLayout, 2);
  }

  // Layout values start with "_" and are never saved.
  function dropLayout(key, value) {
    return key.startsWith('_') ? undefined : value;
  }

  // Accepts a backup file, or the old "Save" file ({ tree, nextId }). Returns new maps.
  // Imported maps get new ids, and links between them follow. keepIds leaves the ids as they are.
  function readBackup(json, keepIds = false) {
    const data = JSON.parse(json);
    const sources = Array.isArray(data?.maps) ? data.maps : [data];
    if (!sources.length) throw new Error('The file has no maps');
    const fresh = new Map(); // id in the file -> id here
    const maps = sources.map(source => {
      const map = mapFromTree(source?.tree);
      if (source.layout === 'both') map.layout = 'both';
      if (typeof source.id === 'string') {
        if (keepIds) map.id = source.id;
        else fresh.set(source.id, map.id);
      }
      return map;
    });
    for (const map of maps) {
      walk(map.tree, n => { if (fresh.has(n.mapLink)) n.mapLink = fresh.get(n.mapLink); });
    }
    return maps;
  }

  // ---- Auto-backup ----
  // Maps in the folder file that this browser neither has nor put there itself.
  // Writing over them would lose them. null when the file cannot be read.
  function unknownMaps(json, maps, written) {
    let found;
    try {
      found = readBackup(json, true);
    } catch (e) {
      return null;
    }
    const known = new Set([...maps.map(m => m.id), ...written]);
    return found.filter(map => !known.has(map.id));
  }

  // Dated copies beyond the newest `keep`. Other files are never listed.
  function oldBackups(names, keep) {
    return names.filter(n => /^mindmap-\d{4}-\d{2}-\d{2}\.json$/.test(n)).sort().reverse().slice(keep);
  }

  // ---- Linked maps ----
  // Ids of the maps that the nodes of this tree point to.
  function mapLinks(tree) {
    const ids = new Set();
    walk(tree, n => { if (n.mapLink) ids.add(n.mapLink); });
    return ids;
  }

  // Maps above this one, top first: [{ map, nodeId }]. Stops when links go in a circle.
  function mapPath(maps, id) {
    const path = [];
    const seen = new Set([id]);
    let current = id;
    for (;;) {
      const parent = maps.find(m => !seen.has(m.id) && mapLinks(m.tree).has(current));
      if (!parent) return path;
      let nodeId = null;
      walk(parent.tree, n => { if (nodeId === null && n.mapLink === current) nodeId = n.id; });
      path.unshift({ map: parent, nodeId });
      seen.add(parent.id);
      current = parent.id;
    }
  }

  // Moves a node's sub-topics and note into a new map with that node as its centre.
  // Returns the new map, or null for the centre node.
  function extractMap(map, id) {
    const node = find(map.tree, id);
    if (!node || node === map.tree) return null;
    const { collapsed, link, task, mapLink, ...central } = node;
    const created = mapFromTree(central);
    if (map.layout) created.layout = map.layout;
    node.children = [];
    delete node.note;
    delete node.collapsed;
    node.mapLink = created.id;
    return created;
  }

  // The reverse: the linked map's content comes back under the node.
  function mergeMap(map, id, source) {
    const node = find(map.tree, id);
    delete node.mapLink;
    delete node.collapsed;
    const centre = cloneInto(map, source.tree);
    node.children.push(...centre.children);
    const note = [node.note, centre.note].filter(Boolean).join('\n');
    if (note) node.note = note;
    for (const key of ['link', 'task', 'color']) {
      if (!node[key] && centre[key]) node[key] = centre[key];
    }
    // A link back to the merged map, or to this map, no longer means anything.
    walk(map.tree, n => { if (n.mapLink === source.id || n.mapLink === map.id) delete n.mapLink; });
  }

  // ---- Search and outline ----
  function search(maps, query, limit = 30) {
    const q = query.trim().toLowerCase();
    const results = [];
    if (!q) return results;
    for (const map of maps) {
      walk(map.tree, node => {
        if (results.length < limit && (node.text + '\n' + (node.note || '')).toLowerCase().includes(q)) {
          const path = pathTo(map.tree, node.id).slice(0, -1).map(n => n.text);
          results.push({ mapId: map.id, nodeId: node.id, text: node.text, path });
        }
      });
    }
    return results;
  }

  function outline(tree) {
    const lines = [];
    walk(tree, (node, parent, depth) => lines.push({ depth, text: node.text, node }));
    return lines;
  }

  // ---- PDF ----
  // Builds a PDF with one JPEG picture per page.
  // pages: [{ jpeg: Uint8Array, pxWidth, pxHeight, width, height, x, y, drawWidth, drawHeight }]
  // Sizes and positions are in PDF points; x/y start at the bottom left.
  function makePdf(pages) {
    const enc = new TextEncoder();
    const chunks = [];
    const offsets = [];
    let length = 0;
    const push = data => {
      const bytes = typeof data === 'string' ? enc.encode(data) : data;
      chunks.push(bytes);
      length += bytes.length;
    };
    const object = (id, body, stream) => {
      offsets[id] = length;
      push(`${id} 0 obj\n${body}\n`);
      if (stream) {
        push('stream\n');
        push(stream);
        push('\nendstream\n');
      }
      push('endobj\n');
    };

    push('%PDF-1.4\n');
    const pageId = i => 3 + i * 3;
    object(1, '<< /Type /Catalog /Pages 2 0 R >>');
    object(2, `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((p, i) => `${pageId(i)} 0 R`).join(' ')}] >>`);
    pages.forEach((p, i) => {
      const id = pageId(i);
      const content = `q ${p.drawWidth} 0 0 ${p.drawHeight} ${p.x} ${p.y} cm /I Do Q`;
      object(id, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${p.width} ${p.height}] /Resources << /XObject << /I ${id + 2} 0 R >> >> /Contents ${id + 1} 0 R >>`);
      object(id + 1, `<< /Length ${content.length} >>`, content);
      object(id + 2, `<< /Type /XObject /Subtype /Image /Width ${p.pxWidth} /Height ${p.pxHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>`, p.jpeg);
    });

    const xref = length;
    push(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
    for (let id = 1; id < offsets.length; id++) push(String(offsets[id]).padStart(10, '0') + ' 00000 n \n');
    push(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);

    const out = new Uint8Array(length);
    let at = 0;
    for (const chunk of chunks) { out.set(chunk, at); at += chunk.length; }
    return out;
  }

  Object.assign(exports, {
    COLORS, insertParent, dissolve, shift, progress, safeLink, toList, parseList, walk, pathTo, find, parentOf, newNode, detach, move, cloneInto,
    mapFromTree, blankMap, loadStore, backup, dropLayout, readBackup, unknownMaps, oldBackups, mapLinks, mapPath, extractMap, mergeMap, search, outline, makePdf,
  });
})(typeof module === 'object' ? module.exports : (window.Core = {}));
