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

  // Deep copy of a subtree with fresh ids from this map. Also drops unknown fields.
  function cloneInto(map, node) {
    const copy = newNode(map, String(node.text));
    if (node.collapsed) copy.collapsed = true;
    if (COLORS.includes(node.color)) copy.color = node.color;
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
    const trees = Array.isArray(data?.maps) ? data.maps.map(m => m.tree) : [data?.tree];
    if (!trees.length) throw new Error('The file has no maps');
    return trees.map(mapFromTree);
  }

  // ---- Search and outline ----
  function search(maps, query, limit = 30) {
    const q = query.trim().toLowerCase();
    const results = [];
    if (!q) return results;
    for (const map of maps) {
      walk(map.tree, node => {
        if (results.length < limit && node.text.toLowerCase().includes(q)) {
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
    COLORS, walk, pathTo, find, parentOf, newNode, detach, move, cloneInto,
    mapFromTree, blankMap, loadStore, backup, dropLayout, readBackup, search, outline, makePdf,
  });
})(typeof module === 'object' ? module.exports : (window.Core = {}));
