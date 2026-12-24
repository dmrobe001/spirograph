import test from 'node:test';
import assert from 'node:assert/strict';
import { findCells, symmetricCells } from '../js/cells.js';

/** A wheel: one circle and `spokes` radii. */
function wheel(n, spokes, skip = -1) {
  const ink = new Uint8Array(n * n), c = (n - 1) / 2, R = n * 0.4;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const dx = x - c, dy = y - c, r = Math.hypot(dx, dy);
    if (Math.abs(r - R) < 1.5) ink[y * n + x] = 1;
    for (let k = 0; k < spokes; k++) {
      if (k === skip) continue;
      const a = (k + 0.3) * 2 * Math.PI / spokes;
      const along = dx * Math.cos(a) + dy * Math.sin(a);
      if (along > 0 && r < R && Math.abs(dx * Math.sin(a) - dy * Math.cos(a)) < 1.2) ink[y * n + x] = 1;
    }
  }
  return ink;
}

test('cells are separated by lines and cover every pixel', () => {
  const { labels, cells } = findCells(wheel(300, 6), 300);
  assert.equal(cells.length - 1, 7); // six sectors and the background
  assert.ok(labels.every((l) => l > 0));
  for (const c of cells.slice(1)) assert.ok(c.depth > 0);
});

test('rotation finds every equivalent cell, and only those', () => {
  const map = findCells(wheel(300, 6), 300);
  const background = map.labels[0];
  const sector = map.labels[150 * 300 + 220];
  assert.equal(symmetricCells(map, sector, 6).size, 6);
  assert.equal(symmetricCells(map, sector, 3).size, 3);
  assert.deepEqual([...symmetricCells(map, background, 6)], [background]);
});

test('a missing line leaves the merged cell out of the set', () => {
  const map = findCells(wheel(300, 6, 0), 300);
  const areas = map.cells.slice(1).map((c) => c.area);
  const sector = map.cells.findIndex((c, i) => i && Math.abs(c.area - Math.min(...areas)) < 50);
  assert.equal(symmetricCells(map, sector, 6).size, 4);
});
