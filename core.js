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
  function readBackup(json) {
    const data = JSON.parse(json);
    const sources = Array.isArray(data?.maps) ? data.maps : [data];
    if (!sources.length) throw new Error('The file has no maps');
    return sources.map(source => {
      const map = mapFromTree(source?.tree);
      if (source.layout === 'both') map.layout = 'both';
      return map;
    });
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
    mapFromTree, blankMap, loadStore, backup, dropLayout, readBackup, search, outline, makePdf,
  });
})(typeof module === 'object' ? module.exports : (window.Core = {}));
