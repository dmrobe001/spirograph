// Splits a line drawing into cells (connected regions between the lines) and
// finds rotationally equivalent ones. Works on plain arrays, no DOM.

/**
 * @param {Uint8Array} ink  1 where a line passes, 0 elsewhere (n * n)
 * @returns {{n, labels: Int32Array, cells: Array<null|{area,x0,y0,x1,y1,depth,cx,cy}>}}
 *   labels are 1-based. Pixels under a line belong to the nearest cell, so
 *   colour reaches underneath the line and leaves no pale fringe. (cx, cy) is
 *   the point of the cell furthest from any line.
 */
export function findCells(ink, n, minArea = 8) {
  const size = n * n;
  const labels = new Int32Array(size);
  const queue = new Int32Array(size);
  const cells = [null];

  for (let start = 0; start < size; start++) {
    if (ink[start] || labels[start]) continue;
    const id = cells.length;
    let head = 0, tail = 0;
    let x0 = n, y0 = n, x1 = 0, y1 = 0;
    queue[tail++] = start;
    labels[start] = id;
    while (head < tail) {
      const p = queue[head++];
      const x = p % n, y = (p / n) | 0;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (x > 0 && !ink[p - 1] && !labels[p - 1]) { labels[p - 1] = id; queue[tail++] = p - 1; }
      if (x < n - 1 && !ink[p + 1] && !labels[p + 1]) { labels[p + 1] = id; queue[tail++] = p + 1; }
      if (y > 0 && !ink[p - n] && !labels[p - n]) { labels[p - n] = id; queue[tail++] = p - n; }
      if (y < n - 1 && !ink[p + n] && !labels[p + n]) { labels[p + n] = id; queue[tail++] = p + n; }
    }
    if (tail < minArea) {
      // Specks between nearly coincident lines are treated as part of the line.
      for (let i = 0; i < tail; i++) { labels[queue[i]] = 0; ink[queue[i]] = 1; }
    } else {
      cells.push({ area: tail, x0, y0, x1, y1, depth: 0, cx: 0, cy: 0 });
    }
  }

  // Chamfer (3-4) distance to the nearest line or paper edge.
  const dist = new Uint16Array(size);
  for (let y = 0, p = 0; y < n; y++) {
    for (let x = 0; x < n; x++, p++) {
      if (!labels[p]) continue;
      if (x === 0 || y === 0 || x === n - 1 || y === n - 1) { dist[p] = 3; continue; }
      dist[p] = Math.min(dist[p - 1] + 3, dist[p - n] + 3, dist[p - n - 1] + 4, dist[p - n + 1] + 4);
    }
  }
  for (let y = n - 2; y > 0; y--) {
    for (let x = n - 2; x > 0; x--) {
      const p = y * n + x;
      if (!labels[p]) continue;
      const d = Math.min(dist[p], dist[p + 1] + 3, dist[p + n] + 3, dist[p + n + 1] + 4, dist[p + n - 1] + 4);
      dist[p] = d;
      const c = cells[labels[p]];
      if (d > c.depth) { c.depth = d; c.cx = x; c.cy = y; }
    }
  }

  // Grow the labels under the lines.
  let head = 0, tail = 0;
  for (let p = 0; p < size; p++) if (labels[p]) {
    const x = p % n;
    if ((x > 0 && !labels[p - 1]) || (x < n - 1 && !labels[p + 1]) ||
        (p >= n && !labels[p - n]) || (p < size - n && !labels[p + n])) queue[tail++] = p;
  }
  while (head < tail) {
    const p = queue[head++], id = labels[p], x = p % n;
    if (x > 0 && !labels[p - 1]) { labels[p - 1] = id; queue[tail++] = p - 1; }
    if (x < n - 1 && !labels[p + 1]) { labels[p + 1] = id; queue[tail++] = p + 1; }
    if (p >= n && !labels[p - n]) { labels[p - n] = id; queue[tail++] = p - n; }
    if (p < size - n && !labels[p + n]) { labels[p + n] = id; queue[tail++] = p + n; }
  }
  return { n, labels, cells };
}

/**
 * The cells that `id` maps to under rotations by 1/order of a turn about the
 * centre. Each counterpart must be of similar size, so where the drawing is
 * unfinished and the symmetry is broken, unrelated cells are left out.
 */
export function symmetricCells({ n, labels, cells }, id, order) {
  const found = new Set([id]);
  const cell = cells[id];
  const c = (n - 1) / 2;
  for (let j = 1; j < order; j++) {
    const a = (2 * Math.PI * j) / order, cos = Math.cos(a), sin = Math.sin(a);
    const x = Math.round(c + cos * (cell.cx - c) - sin * (cell.cy - c));
    const y = Math.round(c + sin * (cell.cx - c) + cos * (cell.cy - c));
    if (x < 0 || y < 0 || x >= n || y >= n) continue;
    const other = labels[y * n + x];
    if (Math.abs(cells[other].area - cell.area) <= 0.2 * cell.area + 25) found.add(other);
  }
  return found;
}
