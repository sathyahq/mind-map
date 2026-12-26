// Draws the map picture and the outline on canvases, then saves them as PNG or PDF.
'use strict';

const FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const MAX_SIDE = 8000; // browsers refuse very large canvases

function makeCanvas(width, height, scale, background) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, width, height);
  return { canvas, ctx };
}

const scaleFor = (width, height) => Math.min(2, MAX_SIDE / Math.max(width, height));

// The whole map, with every branch open.
function pictureCanvas(tree) {
  const copy = JSON.parse(JSON.stringify(tree, Core.dropLayout));
  Core.walk(copy, n => delete n.collapsed);
  const nodes = layoutTree(copy); // from app.js
  const pad = 40;
  const minY = Math.min(...nodes.map(n => n.node._y));
  const width = Math.max(...nodes.map(n => n.node._x + n.node._w)) + pad * 2;
  const height = Math.max(...nodes.map(n => n.node._y + n.node._h)) - minY + pad * 2;
  const { canvas, ctx } = makeCanvas(width, height, scaleFor(width, height), '#111111');
  ctx.translate(pad, pad - minY);

  ctx.lineWidth = 2;
  for (const { node, parent, color } of nodes) {
    if (!parent) continue;
    const x1 = parent._x + parent._w, y1 = parent._y + parent._h / 2;
    const x2 = node._x, y2 = node._y + node._h / 2;
    const mx = (x1 + x2) / 2;
    ctx.strokeStyle = color || '#333333';
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.bezierCurveTo(mx, y1, mx, y2, x2, y2);
    ctx.stroke();
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const { node, parent, color } of nodes) {
    ctx.beginPath();
    ctx.roundRect(node._x, node._y, node._w, node._h, 8);
    ctx.fillStyle = parent ? '#1a1a1a' : '#222222';
    ctx.fill();
    if (color) {
      ctx.fillStyle = color + '2e';
      ctx.fill();
    }
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = color || (parent ? '#333333' : '#555555');
    ctx.stroke();
    ctx.fillStyle = parent ? '#cccccc' : '#eeeeee';
    ctx.font = (parent ? '13px ' : '600 15px ') + FONT;
    ctx.fillText(node.text, node._x + node._w / 2, node._y + node._h / 2);
  }
  return canvas;
}

// Breaks one outline entry into lines that fit the width.
function wrap(ctx, text, width) {
  const lines = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    const next = line ? line + ' ' + word : word;
    if (ctx.measureText(next).width <= width) { line = next; continue; }
    if (line) lines.push(line);
    line = '';
    for (const ch of word) { // a single word can be wider than the page
      if (ctx.measureText(line + ch).width > width) { lines.push(line); line = ''; }
      line += ch;
    }
  }
  lines.push(line);
  return lines;
}

// Outline rows laid out for a page of the given width.
function outlineRows(tree, width, margin) {
  const ctx = document.createElement('canvas').getContext('2d');
  const rows = [];
  for (const { depth, text } of Core.outline(tree)) {
    const title = depth === 0;
    const font = (title ? '600 18px ' : '13px ') + FONT;
    const x = margin + Math.min(Math.max(depth - 1, 0), 10) * 22;
    const textX = title ? x : x + 14;
    ctx.font = font;
    wrap(ctx, text, width - margin - textX).forEach((line, i) => {
      rows.push({ line, font, x, textX, height: title ? 34 : 21, bullet: !title && i === 0 });
    });
  }
  return rows;
}

function outlineCanvas(rows, width, height, margin, scale) {
  const { canvas, ctx } = makeCanvas(width, height, scale, '#ffffff');
  ctx.fillStyle = '#111111';
  ctx.textBaseline = 'middle';
  let y = margin;
  for (const row of rows) {
    ctx.font = row.font;
    if (row.bullet) ctx.fillText('•', row.x, y + row.height / 2);
    ctx.fillText(row.line, row.textX, y + row.height / 2);
    y += row.height;
  }
  return canvas;
}

const OUTLINE_WIDTH = 595; // A4 width in points
const PAGE_HEIGHT = 842;
const MARGIN = 40;

function wholeOutlineCanvas(tree) {
  const rows = outlineRows(tree, OUTLINE_WIDTH, MARGIN);
  const height = rows.reduce((sum, r) => sum + r.height, 0) + MARGIN * 2;
  return outlineCanvas(rows, OUTLINE_WIDTH, height, MARGIN, scaleFor(OUTLINE_WIDTH, height));
}

function outlinePageCanvases(tree) {
  const pages = [[]];
  let used = MARGIN * 2;
  for (const row of outlineRows(tree, OUTLINE_WIDTH, MARGIN)) {
    if (used + row.height > PAGE_HEIGHT) { pages.push([]); used = MARGIN * 2; }
    pages[pages.length - 1].push(row);
    used += row.height;
  }
  return pages.map(rows => outlineCanvas(rows, OUTLINE_WIDTH, PAGE_HEIGHT, MARGIN, 2));
}

// Picture above outline, as one image.
function stacked(top, bottom) {
  const width = Math.max(top.width, bottom.width);
  const height = top.height + bottom.height;
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
  const { canvas, ctx } = makeCanvas(width, height, scale, '#ffffff');
  ctx.fillStyle = '#111111';
  ctx.fillRect(0, 0, width, top.height);
  ctx.drawImage(top, (width - top.width) / 2, 0);
  ctx.drawImage(bottom, 0, top.height);
  return canvas;
}

function pdfPage(canvas, width, height) {
  const data = atob(canvas.toDataURL('image/jpeg', 0.95).split(',')[1]);
  const fit = Math.min(width / canvas.width, height / canvas.height);
  const drawWidth = canvas.width * fit, drawHeight = canvas.height * fit;
  return {
    jpeg: Uint8Array.from(data, c => c.charCodeAt(0)),
    pxWidth: canvas.width, pxHeight: canvas.height,
    width, height, drawWidth, drawHeight,
    x: (width - drawWidth) / 2, y: (height - drawHeight) / 2,
  };
}

// what: 'picture' | 'outline' | 'both'; format: 'png' | 'pdf'
function exportFile(tree, what, format) {
  if (format === 'png') {
    const lines = outlineRows(tree, OUTLINE_WIDTH, MARGIN).reduce((sum, r) => sum + r.height, 0);
    if (what !== 'picture' && lines > MAX_SIDE) {
      return Promise.reject(new Error('The outline is too long for PNG. Choose PDF.'));
    }
    const canvas = what === 'picture' ? pictureCanvas(tree)
      : what === 'outline' ? wholeOutlineCanvas(tree)
      : stacked(pictureCanvas(tree), wholeOutlineCanvas(tree));
    return new Promise((resolve, reject) => canvas.toBlob(
      blob => blob ? resolve(blob) : reject(new Error('The map is too large for PNG')), 'image/png'));
  }
  const pages = [];
  if (what !== 'outline') {
    const picture = pictureCanvas(tree);
    // One page shaped like the map, so nothing is shrunk onto A4. PDF pages stop at 14400 pt.
    const fit = Math.min(0.5, 14400 / Math.max(picture.width, picture.height));
    pages.push(pdfPage(picture, picture.width * fit, picture.height * fit));
  }
  if (what !== 'picture') {
    for (const page of outlinePageCanvases(tree)) pages.push(pdfPage(page, OUTLINE_WIDTH, PAGE_HEIGHT));
  }
  return Promise.resolve(new Blob([Core.makePdf(pages)], { type: 'application/pdf' }));
}
