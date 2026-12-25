// A drawing is an ordered list of small vector operations; everything on the
// paper is derived by replaying them.
//
//   {t:'s', f, g, h, o, u, a, b, c, w, z}  stroke: frame, gear, hole, outside, tooth
//                                       offset, rolled interval [a, b], colour, width,
//                                       tooth size (1 if absent)
//   {t:'p', c, r, n:[x,y,...]}          finger paint: colour, brush radius, path
//   {t:'f', c, k, n:[x,y,...]}          fill: colour, symmetry order, one point per set
//
// Colour null means "remove colour". Coordinates have their origin at the centre
// of the frame, and a unit is one tooth of the standard size (z = 1).

import { frameById, gearById, gcd, symmetryOrder } from './shapes.js';
import { trace } from './mechanics.js';
import { findCells, symmetricCells } from './cells.js';

export const RASTER = 1800;
const MIN_REACH = 18.4;
export const BAND = 2.6; // width of the frame's rim
const UNDO_PIXELS = 12e6; // pixels of colour history kept for instant undo

const pathCache = new WeakMap();

/** Points of a rolled interval on paper, for teeth of size z. */
export function* inkPoints(z, ...interval) {
  for (const [x, y] of trace(...interval, 0.3 / Math.max(1, z))) yield [x * z, y * z];
}

export function strokePath(op) {
  let p = pathCache.get(op);
  if (!p) {
    p = new Path2D();
    const gear = gearById(op.g);
    let first = true;
    for (const [x, y] of inkPoints(op.z ?? 1, frameById(op.f), gear, gear.holes[op.h], !!op.o, op.u, op.a, op.b)) {
      if (first) p.moveTo(x, y); else p.lineTo(x, y);
      first = false;
    }
    pathCache.set(op, p);
  }
  return p;
}

export function drawStroke(ctx, op, width = op.w) {
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.strokeStyle = op.c;
  ctx.lineWidth = width;
  ctx.stroke(strokePath(op));
}

/** Half the paper's side length needed for a frame and gear. */
export const reach = (frame, gear, outside, z = 1) =>
  Math.max(MIN_REACH, z * (outside ? (frame.rMax + 2 * gear.rMax) * 1.04 : frame.rMax + BAND + 0.5));

export const isStroke = (op) => op.t === 's';

export function paperReach(ops) {
  let r = MIN_REACH;
  for (const op of ops) if (isStroke(op)) r = Math.max(r, reach(frameById(op.f), gearById(op.g), op.o, op.z));
  return r;
}

/** Symmetry shared by all curves of the drawing (0 if there are none). */
export function drawingOrder(ops) {
  let k = 0;
  for (const op of ops) if (isStroke(op)) k = gcd(k, symmetryOrder(frameById(op.f), gearById(op.g)));
  return k;
}

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** The colour layer: a bitmap underneath the lines. */
export class ColorLayer {
  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.canvas.height = RASTER;
    this.ctx = this.canvas.getContext('2d');
    this.image = this.ctx.createImageData(RASTER, RASTER);
    this.px = new Uint32Array(this.image.data.buffer);
    this.before = new Uint32Array(RASTER * RASTER);
    this.cover = new Uint8Array(RASTER * RASTER);
    this.undoable = []; // [{op, idx, old}]
    this.reach = MIN_REACH;
  }

  get scale() { return RASTER / (2 * this.reach); }
  toPixel(v) { return (v + this.reach) * this.scale - 0.5; }

  /** Cell map for a set of strokes; recomputed only when they change. */
  map(strokes) {
    const same = this.cached && this.cached.reach === this.reach &&
      this.cached.strokes.length === strokes.length &&
      this.cached.strokes.every((s, i) => s === strokes[i]);
    if (!same) {
      const c = document.createElement('canvas');
      c.width = c.height = RASTER;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.setTransform(this.scale, 0, 0, this.scale, RASTER / 2, RASTER / 2);
      // Always a thin line: cells must not depend on how thick the ink looks,
      // since it can also be shown as a hairline or hidden.
      for (const s of strokes) drawStroke(ctx, s, 2 / this.scale);
      const data = ctx.getImageData(0, 0, RASTER, RASTER).data;
      const ink = new Uint8Array(RASTER * RASTER);
      for (let i = 0; i < ink.length; i++) ink[i] = data[i * 4 + 3] > 90 ? 1 : 0;
      this.cached = { strokes: strokes.slice(), reach: this.reach, map: findCells(ink, RASTER) };
    }
    return this.cached.map;
  }

  cellAt(map, x, y) {
    const i = Math.round(this.toPixel(x)), j = Math.round(this.toPixel(y));
    if (i < 0 || j < 0 || i >= RASTER || j >= RASTER) return 0;
    return map.labels[j * RASTER + i];
  }

  begin(color) {
    this.live = { idx: [], rgb: color && rgb(color) };
    this.dirty = null;
  }

  put(p, cover) {
    const { live, px, before } = this;
    if (cover <= this.cover[p]) return;
    if (!this.cover[p]) { before[p] = px[p]; live.idx.push(p); }
    this.cover[p] = cover;
    const old = before[p], oa = old >>> 24;
    if (!live.rgb) {
      px[p] = ((old & 0xffffff) | (Math.round(oa * (1 - cover / 255)) << 24)) >>> 0;
      return;
    }
    const [r, g, b] = live.rgb;
    if (cover === 255) { px[p] = ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0; return; }
    const rest = oa * (1 - cover / 255), a = cover + rest;
    const mix = (n, o) => Math.round((n * cover + o * rest) / a);
    px[p] = ((Math.round(a) << 24) | (mix(b, (old >> 16) & 255) << 16) |
      (mix(g, (old >> 8) & 255) << 8) | mix(r, old & 255)) >>> 0;
  }

  /** Paint a round-ended segment, keeping to one cell. */
  dab(map, cell, r, x0, y0, x1, y1) {
    [x0, y0, x1, y1] = [x0, y0, x1, y1].map((v) => this.toPixel(v));
    r *= this.scale;
    const n = RASTER;
    const ax = Math.max(0, Math.floor(Math.min(x0, x1) - r - 1));
    const bx = Math.min(n - 1, Math.ceil(Math.max(x0, x1) + r + 1));
    const ay = Math.max(0, Math.floor(Math.min(y0, y1) - r - 1));
    const by = Math.min(n - 1, Math.ceil(Math.max(y0, y1) + r + 1));
    const dx = x1 - x0, dy = y1 - y0, len2 = dx * dx + dy * dy || 1;
    for (let y = ay; y <= by; y++) for (let x = ax; x <= bx; x++) {
      const p = y * n + x;
      if (map.labels[p] !== cell) continue;
      const t = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / len2));
      const c = r + 0.5 - Math.hypot(x - x0 - t * dx, y - y0 - t * dy);
      if (c > 0) this.put(p, c >= 1 ? 255 : Math.round(c * 255));
    }
    this.touch(ax, ay, bx, by);
  }

  fillCells(map, ids) {
    const [ax, ay, bx, by] = bounds(map, ids);
    for (let y = ay; y <= by; y++) for (let x = ax; x <= bx; x++) {
      const p = y * RASTER + x;
      if (ids.has(map.labels[p])) this.put(p, 255);
    }
    this.touch(ax, ay, bx, by);
  }

  touch(ax, ay, bx, by) {
    const d = this.dirty;
    this.dirty = d
      ? [Math.min(d[0], ax), Math.min(d[1], ay), Math.max(d[2], bx), Math.max(d[3], by)]
      : [ax, ay, bx, by];
  }

  /** Copy changed pixels to the canvas. */
  flush() {
    if (!this.dirty) return;
    const [ax, ay, bx, by] = this.dirty;
    if (bx >= ax && by >= ay) this.ctx.putImageData(this.image, 0, 0, ax, ay, bx - ax + 1, by - ay + 1);
    this.dirty = null;
  }

  /** Finish the live operation, remembering how to undo it. */
  end(op) {
    const idx = Uint32Array.from(this.live.idx);
    const old = new Uint32Array(idx.length);
    for (let i = 0; i < idx.length; i++) {
      old[i] = this.before[idx[i]];
      this.cover[idx[i]] = 0;
    }
    this.live = null;
    this.undoable.push({ op, idx, old });
    let total = this.undoable.reduce((s, u) => s + u.idx.length, 0);
    while (total > UNDO_PIXELS && this.undoable.length > 1) total -= this.undoable.shift().idx.length;
  }

  apply(op, strokes) {
    const map = this.map(strokes);
    this.begin(op.c);
    const n = op.n;
    if (op.t === 'p') {
      const cell = this.cellAt(map, n[0], n[1]);
      for (let i = 0; i < n.length; i += 2) {
        const j = Math.max(0, i - 2);
        if (cell) this.dab(map, cell, op.r, n[j], n[j + 1], n[i], n[i + 1]);
      }
    } else {
      const ids = new Set();
      for (let i = 0; i < n.length; i += 2) {
        const cell = this.cellAt(map, n[i], n[i + 1]);
        if (cell) for (const id of symmetricCells(map, cell, op.k)) ids.add(id);
      }
      if (ids.size) this.fillCells(map, ids);
    }
    this.end(op);
  }

  /** Undo a colour operation directly if its pixels are still remembered. */
  revert(op) {
    const last = this.undoable.at(-1);
    if (!last || last.op !== op) return false;
    this.undoable.pop();
    for (let i = 0; i < last.idx.length; i++) this.px[last.idx[i]] = last.old[i];
    this.touch(0, 0, RASTER - 1, RASTER - 1);
    this.flush();
    return true;
  }

  /** Rebuild from the operation list. */
  replay(ops) {
    this.reach = paperReach(ops);
    this.px.fill(0);
    this.undoable = [];
    const strokes = [];
    for (const op of ops) {
      if (isStroke(op)) strokes.push(op); else this.apply(op, strokes);
    }
    this.touch(0, 0, RASTER - 1, RASTER - 1);
    this.flush();
  }
}

export function bounds(map, ids) {
  let b = [RASTER, RASTER, 0, 0];
  for (const id of ids) {
    const c = map.cells[id];
    b = [Math.min(b[0], c.x0), Math.min(b[1], c.y0), Math.max(b[2], c.x1), Math.max(b[3], c.y1)];
  }
  // Cells extend a little way under their bounding lines.
  const pad = 60;
  return [Math.max(0, b[0] - pad), Math.max(0, b[1] - pad),
    Math.min(RASTER - 1, b[2] + pad), Math.min(RASTER - 1, b[3] + pad)];
}
