import {
  FRAME_SHAPES, FRAME_TEETH, GEAR_SHAPES, fits, frameById, frameTeeth, gearById, gearCounts, symmetryOrder,
} from './shapes.js';
import { Rig, toWorld } from './mechanics.js';
import { symmetricCells } from './cells.js';
import {
  BAND, ColorLayer, RASTER, bounds, drawStroke, drawingOrder, inkPoints, isStroke, paperReach, reach,
} from './drawing.js';
import * as store from './store.js';

const $ = (id) => document.getElementById(id);
const $$ = (sel) => [...document.querySelectorAll(sel)];

const INKS = ['#1b3fa8', '#c9241f', '#0b7a4b', '#1a1a1f', '#7a2a9c', '#d9650b', '#0a86a8', '#d02a78', '#8a5a2b', '#7d8794'];
const COLORS = [
  '#f2c230', '#f08a24', '#e2492f', '#d63a7c', '#8e46b0', '#4a4fc4', '#2f86d6', '#23a9b8', '#2c9a5b', '#93c13d',
  '#fbe9a6', '#fbcfa4', '#f7b3a8', '#f4b6d2', '#d6bdea', '#b9c4f2', '#b4dcf5', '#aee4e2', '#b3e0c0', '#dcebb0',
  '#ffffff', '#c3ccd5', '#74808d', '#22262e', '#8b5a35',
];
const TEETH = 0.28;
const STANDARD = 96; // a frame of this many standard teeth has size 100
const DEFAULTS = {
  f: 'r96', g: 'c52', h: 1, o: 0, ink: INKS[0], width: 0.14, grip: 3, down: true,
  color: COLORS[0], brush: 1.6, mode: 'draw', sub: 'gear', lines: 'full',
};

const layer = new ColorLayer();
let doc, ui, rig, redo = [];
let live = null;      // stroke being drawn
let auto = null;      // automatic roll in progress
let queue = [];       // pointer path still to be followed by the pen
let target = null;    // where the pen is being pulled
let painting = null;  // finger paint operation in progress
let selection = [];   // [{seed: [x, y], ids: Set}]
let order = 1;
const gearBefore = new WeakMap(); // stroke -> gear position before and after it

/* ---------- drawings ---------- */

function openDoc(d, setup = {}) {
  finishAll();
  doc = d ?? { v: 1, id: Date.now().toString(36), updated: Date.now(), ops: [], ui: setup };
  ui = doc.ui = { ...DEFAULTS, ...doc.ui };
  redo = [];
  selection = [];
  rig = new Rig(frameById(ui.f), gearById(ui.g), !!ui.o, ui.h);
  // Drawings from before sizes existed have standard teeth.
  ui.size ??= Math.round((100 * rig.frame.n) / STANDARD);
  scaleRig();
  if (ui.rig) Object.assign(rig, ui.rig);
  layer.replay(doc.ops);
  buildPanel();
  setMode(ui.mode);
  fitView();
}

let saveTimer;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 600);
}
function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = null;
  ui.rig = { s: rig.s, u0: rig.u0, free: rig.free };
  if (!doc.ops.length && !store.load(doc.id)) return true; // nothing worth keeping yet
  try {
    store.save(doc, picture(180, 'full').toDataURL('image/png'));
    return true;
  } catch {
    toast('This drawing could not be saved: browser storage is full. Delete an old drawing to make room.', 6000);
    return false;
  }
}

function commit(op) {
  doc.ops.push(op);
  doc.updated = Date.now();
  redo = [];
  changed();
}

function changed() {
  linesStale = true;
  updateButtons();
  scheduleSave();
  invalidate();
}

const strokes = () => doc.ops.filter(isStroke);

function undo() {
  if (live || auto || painting) { finishAll(); }
  const op = doc.ops.pop();
  if (!op) return;
  redo.push(op);
  if (isStroke(op)) {
    placeGear(op, gearBefore.get(op)?.[0] ?? op.a);
    if (paperReach(doc.ops) !== layer.reach) layer.replay(doc.ops);
    strokesChanged();
  } else if (!layer.revert(op)) {
    layer.replay(doc.ops);
  }
  doc.updated = Date.now();
  changed();
}

function redoOp() {
  finishAll();
  const op = redo.pop();
  if (!op) return;
  const before = strokes();
  doc.ops.push(op);
  if (isStroke(op)) {
    placeGear(op, gearBefore.get(op)?.[1] ?? op.b);
    if (paperReach(doc.ops) !== layer.reach) layer.replay(doc.ops);
    strokesChanged();
  } else {
    layer.apply(op, before);
    layer.flush();
  }
  doc.updated = Date.now();
  changed();
}

/** Tooth size follows from the frame's size and tooth count; the gear shares it. */
function scaleRig() {
  rig.z = Math.round((ui.size / 100) * (STANDARD / rig.frame.n) * 1e6) / 1e6;
}
const sizeOf = (piece) => Math.round((100 * rig.z * piece.n) / STANDARD);
const penOnPaper = () => rig.pen.map((v) => v * rig.z);

function placeGear(op, s) {
  Object.assign(ui, { f: op.f, g: op.g, h: op.h, o: op.o });
  rig.set(frameById(op.f), gearById(op.g), !!op.o, op.h);
  rig.z = op.z ?? 1;
  ui.size = sizeOf(rig.frame);
  rig.u0 = op.u;
  rig.s = s;
  buildPieces();
}

function strokesChanged() {
  selection = [];
  if (ui.mode !== 'draw') setMode(ui.mode);
}

/* ---------- gear ---------- */

function startStroke() {
  if (!ui.down || rig.free) return;
  live = { a: rig.s, b: rig.s, from: rig.s, u: rig.u0, fwd: new Path2D(), bwd: new Path2D(), fa: rig.s, fb: rig.s };
  live.fwd.moveTo(...penOnPaper());
  live.bwd.moveTo(...penOnPaper());
}

function extendStroke(s) {
  if (!live) return;
  live.a = Math.min(live.a, Math.max(s, live.b - rig.period));
  live.b = Math.max(live.b, Math.min(s, live.a + rig.period));
  const add = (path, from, to) => {
    for (const p of inkPoints(rig.z, rig.frame, rig.gear, rig.hole, rig.outside, live.u, from, to)) path.lineTo(...p);
  };
  if (live.b > live.fb + 0.04) { add(live.fwd, live.fb, live.b); live.fb = live.b; }
  if (live.a < live.fa - 0.04) { add(live.bwd, live.fa, live.a); live.fa = live.a; }
}

function endStroke() {
  if (!live) return;
  const { a, b, u, from } = live;
  live = null;
  if (b - a < 0.05) return;
  const r = (v) => Math.round(v * 1e4) / 1e4;
  const op = {
    t: 's', f: rig.frame.id, g: rig.gear.id, h: rig.holeIndex, o: rig.outside ? 1 : 0,
    u, a: r(a), b: r(b), c: ui.ink, w: ui.width, z: rig.z,
  };
  gearBefore.set(op, [from, rig.s]);
  commit(op);
  // A larger paper means the colour bitmap has to be rebuilt.
  if (paperReach(doc.ops) !== layer.reach) layer.replay(doc.ops);
}

const hooks = {
  onRoll: extendStroke,
  onSlip() {
    endStroke();
    navigator.vibrate?.(25);
    toast('The gear slipped off. Push it against the frame to mesh again.');
  },
  onMesh() { navigator.vibrate?.(10); startStroke(); },
};

function follow(budget) {
  while (queue.length && budget > 0) {
    const [x, y] = queue[0];
    const n = Math.min(budget, 40);
    if (rig.pull(x / rig.z, y / rig.z, { ...hooks, grip: ui.grip / rig.z, budget: n })) { queue.shift(); budget -= 2; } else budget -= n;
  }
}

function endPull() {
  if (!target) return;
  follow(4000);
  queue = [];
  target = null;
  endStroke();
  scheduleSave();
  invalidate();
}

function startAuto() {
  finishAll();
  if (rig.free) rig.mesh();
  auto = { from: rig.s, to: rig.s + rig.period, start: null };
  auto.ms = Math.max(1200, Math.min(4500, rig.period * 4));
  startStroke();
  updateButtons();
  invalidate();
}

function stepAuto(now) {
  auto.start ??= now;
  const t = Math.min(1, (now - auto.start) / auto.ms);
  rig.s = auto.from + (auto.to - auto.from) * t;
  extendStroke(rig.s);
  if (t === 1) stopAuto();
}

function stopAuto() {
  if (!auto) return;
  auto = null;
  endStroke();
  updateButtons();
  invalidate();
}

function finishAll() {
  stopAuto();
  endPull();
  endPaint();
}

function choosePieces(change) {
  finishAll();
  const next = { ...ui, ...change };
  let gear = gearById(next.g);
  const frame = frameById(next.f);
  if (!fits(frame, gear, next.o)) {
    // Keep the shape and take the largest gear that fits.
    const shape = GEAR_SHAPES.find((x) => x.key === next.g[0]);
    gear = gearById(shape.key + gearCounts(frame, shape, next.o).at(-1));
  }
  next.g = gear.id;
  next.h = Math.min(next.h, gear.holes.length - 1);
  Object.assign(ui, { f: next.f, g: next.g, h: next.h, o: next.o, size: next.size });
  if (rig.frame === frame && rig.gear === gear && rig.outside === !!ui.o) rig.holeIndex = ui.h;
  else rig.set(frame, gear, !!ui.o, ui.h);
  scaleRig();
  const r = paperSize();
  if (r !== view.reach) fitView();
  buildPieces();
  scheduleSave();
  invalidate();
}

/* ---------- colour ---------- */

function setMode(mode) {
  finishAll();
  ui.mode = mode;
  selection = [];
  for (const b of $$('[data-mode]')) b.setAttribute('aria-selected', b.dataset.mode === mode);
  for (const e of $$('[data-for]')) e.hidden = !e.dataset.for.split(' ').includes(mode);
  if (mode === 'draw') showChosen();
  resize();
  if (view.fitted && paperSize() !== view.reach) fitView();
  if (mode === 'fill') buildOrders();
  if (mode !== 'draw' && doc.ops.length) {
    // Finding the cells takes a moment, so let the new panel appear first.
    setTimeout(() => ui.mode === mode && layer.map(strokes()), 30);
  }
  updateFill();
  scheduleSave();
  invalidate();
}

function buildOrders() {
  const k = drawingOrder(doc.ops);
  const options = [];
  for (let d = k; d > 1; d--) if (k % d === 0) options.push(new Option(`1/${d} turn, up to ${d} cells`, d));
  options.push(new Option('Single cells', 1));
  $('order').replaceChildren(...options);
  order = +$('order').value;
}

function updateFill() {
  const cells = selection.reduce((n, s) => n + s.ids.size, 0);
  $('clear').disabled = !selection.length;
  const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  $('fillHint').textContent = !strokes().length ? 'Draw some curves first, then come back to colour them.'
    : selection.length ? `${count(selection.length, 'set')}, ${count(cells, 'cell')} selected. Choose a colour, or tap a highlighted cell to drop its set.`
      : 'Tap cells to select them with all their rotated copies, then choose a colour.';
  paintOverlay();
}

function toggleCell(x, y) {
  const map = layer.map(strokes());
  const id = layer.cellAt(map, x, y);
  if (!id) return;
  const hit = selection.findIndex((s) => s.ids.has(id));
  if (hit >= 0) selection.splice(hit, 1);
  else selection.push({ seed: [x, y].map(round3), ids: symmetricCells(map, id, order) });
  updateFill();
  invalidate();
}

function fillSelection(color) {
  if (!selection.length) { toast('Tap a cell on the drawing first.'); return; }
  const op = { t: 'f', c: color, k: order, n: selection.flatMap((s) => s.seed) };
  layer.apply(op, strokes());
  layer.flush();
  selection = [];
  updateFill();
  commit(op);
}

const round3 = (v) => Math.round(v * 1e3) / 1e3;

function startPaint(x, y) {
  const map = layer.map(strokes());
  [x, y] = [round3(x), round3(y)];
  const cell = layer.cellAt(map, x, y);
  if (!cell) return;
  painting = { map, cell, moved: 0, op: { t: 'p', c: ui.color, r: ui.brush, n: [x, y] } };
  layer.begin(ui.color);
  layer.dab(map, cell, ui.brush, x, y, x, y);
  invalidate();
}

function movePaint(x, y) {
  const { op, map, cell } = painting, n = op.n;
  [x, y] = [round3(x), round3(y)];
  const [x0, y0] = n.slice(-2);
  const d = Math.hypot(x - x0, y - y0);
  if (d < Math.max(0.05, op.r * 0.08)) return;
  painting.moved += d;
  n.push(x, y);
  layer.dab(map, cell, op.r, x0, y0, x, y);
  invalidate();
}

function endPaint(cancel = false) {
  if (!painting) return;
  const { op } = painting;
  painting = null;
  layer.end(op);
  if (cancel) layer.revert(op);
  else { layer.flush(); commit(op); }
  invalidate();
}

/* ---------- view and rendering ---------- */

const stage = $('stage'), ctx = stage.getContext('2d');
const lines = document.createElement('canvas'), lctx = lines.getContext('2d');
const overlay = document.createElement('canvas');
const view = { x: 0, y: 0, scale: 1, w: 1, h: 1, dpr: 1, reach: 0, fitted: true };
let linesStale = true, scheduled = false;

function invalidate() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(render);
}

function paperSize() {
  const r = paperReach(doc.ops);
  return ui.mode === 'draw' ? Math.max(r, reach(rig.frame, rig.gear, rig.outside, rig.z)) : r;
}

function fitView() {
  view.reach = paperSize();
  view.scale = (Math.min(view.w, view.h) / 2 / view.reach) * 0.97;
  view.x = view.w / 2;
  view.y = view.h / 2;
  view.fitted = true;
  linesStale = true;
  invalidate();
}

function resize() {
  const { clientWidth: w, clientHeight: h } = stage.parentElement;
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  if (w === view.w && h === view.h && dpr === view.dpr) return;
  view.x += (w - view.w) / 2;
  view.y += (h - view.h) / 2;
  Object.assign(view, { w, h, dpr });
  for (const c of [stage, lines]) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
  linesStale = true;
  if (doc && view.fitted) fitView(); else invalidate();
}

function zoomAt(sx, sy, factor) {
  const min = (Math.min(view.w, view.h) / 2 / view.reach) * 0.6;
  const s = Math.max(min, Math.min(view.scale * factor, 260));
  const f = s / view.scale;
  view.x = sx - (sx - view.x) * f;
  view.y = sy - (sy - view.y) * f;
  view.scale = s;
  view.fitted = false;
  // Keep some paper in sight.
  const m = view.reach * s - 40;
  view.x = Math.max(-m, Math.min(view.w + m, view.x));
  view.y = Math.max(-m, Math.min(view.h + m, view.y));
  linesStale = true;
  invalidate();
}

const world = (sx, sy) => [(sx - view.x) / view.scale, (sy - view.y) / view.scale];

function useWorld(c) {
  const k = view.scale * view.dpr;
  c.setTransform(k, 0, 0, k, view.x * view.dpr, view.y * view.dpr);
}

/** Ink width in teeth; a hairline is one screen pixel at any zoom. */
const lineWidth = (w) => (ui.lines === 'thin' ? 1 / (view.scale * view.dpr) : w);

function render(now) {
  scheduled = false;
  if (auto) stepAuto(now);
  if (queue.length) follow(120);

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, stage.width, stage.height);
  useWorld(ctx);
  const R = paperSize();
  ctx.save();
  ctx.shadowColor = '#20304d55';
  ctx.shadowBlur = 12 * view.dpr;
  ctx.shadowOffsetY = 3 * view.dpr;
  ctx.fillStyle = '#fff';
  ctx.fillRect(-R, -R, 2 * R, 2 * R);
  ctx.restore();

  layer.flush();
  ctx.imageSmoothingQuality = 'high';
  const r = layer.reach;
  ctx.drawImage(layer.canvas, -r, -r, 2 * r, 2 * r);
  if (selection.length) ctx.drawImage(overlay, -r, -r, 2 * r, 2 * r);

  if (linesStale) {
    linesStale = false;
    lctx.setTransform(1, 0, 0, 1, 0, 0);
    lctx.clearRect(0, 0, lines.width, lines.height);
    useWorld(lctx);
    if (ui.lines !== 'hidden') for (const s of strokes()) drawStroke(lctx, s, lineWidth(s.w));
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(lines, 0, 0);
  useWorld(ctx);

  if (live && ui.lines !== 'hidden') {
    ctx.strokeStyle = ui.ink;
    ctx.lineWidth = lineWidth(ui.width);
    ctx.lineJoin = ctx.lineCap = 'round';
    ctx.stroke(live.fwd);
    ctx.stroke(live.bwd);
  }
  if (ui.mode === 'draw') drawRig();
  if (painting) {
    const n = painting.op.n;
    ctx.beginPath();
    ctx.arc(n.at(-2), n.at(-1), painting.op.r, 0, 7);
    ctx.lineWidth = 1.5 / view.scale;
    ctx.strokeStyle = '#20304d88';
    ctx.stroke();
  }
  if (auto || queue.length) invalidate();
}

const partCache = new Map();
function part(key, make) {
  if (!partCache.has(key)) partCache.set(key, new Path2D(make()));
  return partCache.get(key);
}

function drawRig() {
  const { frame, gear, outside, pose, z } = rig;
  const px = 1 / (view.scale * z);
  ctx.save();
  ctx.scale(z, z); // from here on in teeth
  const band = part(`${frame.id}${outside}`, () => outside
    ? frame.outline(0, TEETH) + frame.outline(BAND)
    : frame.outline(-BAND) + frame.outline(0, TEETH));
  ctx.lineWidth = px;
  ctx.fillStyle = 'rgba(70, 110, 150, .30)';
  ctx.strokeStyle = 'rgba(32, 60, 95, .55)';
  ctx.fill(band, 'evenodd');
  ctx.stroke(band);

  ctx.save();
  ctx.translate(pose.x, pose.y);
  ctx.rotate(pose.th);
  const body = part(gear.id, () => gear.outline(0.05, TEETH));
  ctx.fillStyle = rig.free ? 'rgba(215, 70, 40, .20)' : 'rgba(20, 150, 165, .24)';
  ctx.strokeStyle = rig.free ? 'rgba(170, 50, 25, .7)' : 'rgba(5, 95, 110, .7)';
  ctx.fill(body);
  ctx.stroke(body);
  gear.holes.forEach(([x, y], i) => {
    ctx.beginPath();
    ctx.arc(x, y, 0.33, 0, 7);
    ctx.fillStyle = 'rgba(255, 255, 255, .75)';
    ctx.fill();
    ctx.stroke();
    if (i !== rig.holeIndex) return;
    ctx.beginPath();
    ctx.arc(x, y, Math.max(0.5, 5 * px), 0, 7);
    if (ui.down) { ctx.fillStyle = ui.ink; ctx.fill(); }
    ctx.lineWidth = 2.5 * px;
    ctx.strokeStyle = ui.ink;
    ctx.stroke();
    ctx.lineWidth = px;
    ctx.strokeStyle = 'rgba(5, 95, 110, .7)';
  });
  ctx.restore();

  ctx.restore();

  if (target) {
    const px = 1 / view.scale;
    const [x, y] = penOnPaper();
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(...target);
    ctx.lineWidth = 2 * px;
    ctx.strokeStyle = '#c9341f';
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(...target, 5 * px, 0, 7);
    ctx.fillStyle = '#c9341f';
    ctx.fill();
  }
}

/** Shade over the selected cells: a mid tone, visible on light and dark colours. */
function paintOverlay() {
  if (!selection.length) return;
  const map = layer.map(strokes());
  const ids = new Set(selection.flatMap((s) => [...s.ids]));
  overlay.width = overlay.height = RASTER;
  const [ax, ay, bx, by] = bounds(map, ids);
  const w = bx - ax + 1, h = by - ay + 1;
  const o = overlay.getContext('2d'), image = o.createImageData(w, h);
  const px = new Uint32Array(image.data.buffer);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (ids.has(map.labels[(y + ay) * RASTER + x + ax])) px[y * w + x] = 0xa8a07050; // ABGR
  }
  o.putImageData(image, ax, ay);
}

/** The picture without gears, with lines shown as asked. */
function picture(size, show) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const r = layer.reach, k = size / (2 * r);
  g.fillStyle = '#fff';
  g.fillRect(0, 0, size, size);
  g.imageSmoothingQuality = 'high';
  g.drawImage(layer.canvas, 0, 0, size, size);
  g.setTransform(k, 0, 0, k, size / 2, size / 2);
  if (show !== 'hidden') for (const s of strokes()) drawStroke(g, s, show === 'thin' ? 1 / k : Math.max(s.w, 0.5 / k));
  return c;
}

/* ---------- pointer input ---------- */

const pointers = new Map();
let gesture = null; // {id, x, y, moved, kind}

const local = (e) => {
  const b = stage.getBoundingClientRect();
  return [e.clientX - b.left, e.clientY - b.top];
};

stage.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'mouse' && e.button > 1) return;
  try { stage.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
  const [x, y] = local(e);
  pointers.set(e.pointerId, [x, y]);
  if (auto) stopAuto();
  if (pointers.size > 1) {
    // A second finger turns the gesture into pan and zoom.
    if (painting) endPaint(painting.moved < painting.op.r * 0.5);
    endPull();
    gesture = { kind: 'view' };
    return;
  }
  gesture = { kind: e.button === 1 ? 'view' : ui.mode, id: e.pointerId, x, y, moved: false };
  if (gesture.kind === 'paint') startPaint(...world(x, y));
});

stage.addEventListener('pointermove', (e) => {
  const old = pointers.get(e.pointerId);
  if (!old || !gesture) return;
  const [x, y] = local(e);

  if (gesture.kind === 'view') {
    const others = [...pointers].filter(([id]) => id !== e.pointerId).map(([, p]) => p);
    pointers.set(e.pointerId, [x, y]);
    const o = others[0];
    view.x += (x - old[0]) / (o ? 2 : 1);
    view.y += (y - old[1]) / (o ? 2 : 1);
    const f = o ? Math.hypot(x - o[0], y - o[1]) / Math.max(20, Math.hypot(old[0] - o[0], old[1] - o[1])) : 1;
    zoomAt(o ? (x + o[0]) / 2 : x, o ? (y + o[1]) / 2 : y, f);
    return;
  }
  pointers.set(e.pointerId, [x, y]);
  if (e.pointerId !== gesture.id) return;
  if (!gesture.moved && Math.hypot(x - gesture.x, y - gesture.y) > 6) {
    gesture.moved = true;
    if (gesture.kind === 'draw') startStroke();
  }
  const events = e.getCoalescedEvents?.() ?? [];
  for (const ev of events.length ? events : [e]) {
    const p = world(...local(ev));
    if (gesture.kind === 'paint' && painting) movePaint(...p);
    if (gesture.kind === 'draw' && gesture.moved) {
      // Follow the pointer's path, not just its samples: a chord across a bend
      // would tug the gear off the frame.
      const q = target ?? p;
      const n = Math.max(1, Math.ceil(Math.hypot(p[0] - q[0], p[1] - q[1]) / 0.25));
      for (let i = 1; i <= n; i++) queue.push([q[0] + ((p[0] - q[0]) * i) / n, q[1] + ((p[1] - q[1]) * i) / n]);
      target = p;
      invalidate();
    }
  }
});

function pointerEnd(e) {
  if (!pointers.delete(e.pointerId) || !gesture) return;
  const g = gesture;
  if (g.kind === 'view') {
    if (!pointers.size) gesture = null;
    return;
  }
  if (e.pointerId !== g.id) return;
  gesture = null;
  if (g.kind === 'paint') endPaint();
  if (g.kind === 'draw') {
    if (g.moved) endPull(); else if (e.type === 'pointerup') tapHole(g.x, g.y);
  }
  if (g.kind === 'fill' && !g.moved && e.type === 'pointerup') toggleCell(...world(g.x, g.y));
}
stage.addEventListener('pointerup', pointerEnd);
stage.addEventListener('pointercancel', pointerEnd);
stage.addEventListener('wheel', (e) => {
  e.preventDefault();
  zoomAt(...local(e), Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)));
}, { passive: false });

function tapHole(sx, sy) {
  const [x, y] = world(sx, sy).map((v) => v / rig.z), pose = rig.pose;
  let best = 24 / (view.scale * rig.z), hole = -1;
  rig.gear.holes.forEach((h, i) => {
    const p = toWorld(pose, h), d = Math.hypot(p[0] - x, p[1] - y);
    if (d < best) { best = d; hole = i; }
  });
  if (hole >= 0) choosePieces({ h: hole });
}

/* ---------- panel ---------- */

const el = (tag, props = {}, ...children) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
};

const frameShape = () => FRAME_SHAPES.find((x) => x.key === ui.f[0]);

function shapeButton({ key, name }, isFrame) {
  // Icons are drawn from a mid-sized piece of that shape.
  const s = isFrame ? frameById(`${key}96`) : gearById(`${key}40`);
  const half = s.rMax + (isFrame ? BAND : 0.6);
  const d = isFrame ? s.outline(-BAND) + s.outline(0, 0.5) : s.outline(0, 0.35);
  const b = el('button', { className: 'piece' });
  b.innerHTML = `<svg viewBox="${-half} ${-half} ${2 * half} ${2 * half}" aria-hidden="true"><path d="${d}"
    fill="${isFrame ? 'rgba(70,110,150,.35)' : 'rgba(20,150,165,.32)'}" fill-rule="evenodd" vector-effect="non-scaling-stroke"/></svg>`;
  b.append(name);
  b.dataset.key = key;
  b.onclick = () => choosePieces(isFrame
    ? { f: key + frameTeeth(FRAME_SHAPES.find((x) => x.key === key), rig.frame.n) }
    : { g: key + rig.gear.n });
  return b;
}

let countsFor = '';

function buildPieces() {
  if (!$('frames').children.length) {
    $('frames').append(...FRAME_SHAPES.map((s) => shapeButton(s, true)));
    $('gears').append(...GEAR_SHAPES.map((s) => shapeButton(s, false)));
    [$('teeth').min, $('teeth').max] = FRAME_TEETH;
  }
  const { frame, gear, outside } = rig;
  for (const b of $('frames').children) b.setAttribute('aria-pressed', b.dataset.key === ui.f[0]);
  for (const b of $('gears').children) b.setAttribute('aria-pressed', b.dataset.key === ui.g[0]);
  for (const b of $$('[data-side]')) b.setAttribute('aria-pressed', +b.dataset.side === +ui.o);
  $('size').value = $('sizeNow').textContent = ui.size;
  $('teeth').step = frame.k;
  $('teeth').value = frame.n;
  $('teethNow').textContent = frame.n;
  const shape = frameShape();
  $('fewer').disabled = frame.n === frameTeeth(shape, frame.n - frame.k);
  $('more').disabled = frame.n === frameTeeth(shape, frame.n + frame.k);
  $('frameTab').textContent = `${frame.name} ${frame.n}`;
  $('gearTab').textContent = `${gear.name} ${gear.n}`;

  const shapeCounts = gearCounts(frame, GEAR_SHAPES.find((x) => x.key === ui.g[0]), outside);
  $('gearSize').min = shapeCounts[0];
  $('gearSize').max = shapeCounts.at(-1);
  $('gearSize').value = gear.n;
  $('gearSizeNow').textContent = sizeOf(gear);
  $('smaller').disabled = gear.n <= shapeCounts[0];
  $('larger').disabled = gear.n >= shapeCounts.at(-1);

  const key = `${frame.id}${ui.g[0]}${outside}`;
  if (key !== countsFor) {
    countsFor = key;
    $('counts').replaceChildren(...shapeCounts.map((n) => {
      const points = symmetryOrder(frame, { n });
      const b = el('button', { className: 'count', ariaLabel: `${n} teeth, ${points}-fold curve` },
        el('b', { textContent: n }), `×${points}`);
      b.dataset.n = n;
      b.onclick = () => choosePieces({ g: ui.g[0] + n });
      return b;
    }));
  }
  for (const b of $('counts').children) b.setAttribute('aria-pressed', +b.dataset.n === gear.n);
  showChosen();
  $('holeName').textContent = `${ui.h + 1} of ${gear.holes.length}`;
  $('holeOut').disabled = ui.h === 0;
  $('holeIn').disabled = ui.h === gear.holes.length - 1;
}

function swatches(box, colors, current, pick, allowNone) {
  const buttons = [];
  const mark = (c) => buttons.forEach((b) => b.setAttribute('aria-pressed', b.dataset.c === String(c)));
  const add = (c, className, label) => {
    const b = el('button', { className: `swatch ${className}`, title: label, ariaLabel: label });
    b.dataset.c = String(c);
    if (c) b.style.background = c;
    b.onclick = () => { mark(c); pick(c); };
    buttons.push(b);
    box.append(b);
  };
  box.replaceChildren();
  for (const c of colors) add(c, '', c);
  if (allowNone) add(null, 'none', 'Remove colour');
  const input = el('input', { type: 'color', value: current ?? '#888888', ariaLabel: 'Custom colour' });
  const custom = el('span', { className: 'swatch custom', title: 'Custom colour' }, input);
  // "change" fires once the picker closes, so a fill is one undoable step.
  input.onchange = () => { mark(null); buttons.at(-1).setAttribute('aria-pressed', false); pick(input.value); };
  box.append(custom);
  mark(current);
}

function showChosen() {
  for (const b of $$('.strip [aria-pressed=true]')) b.scrollIntoView({ block: 'nearest', inline: 'center' });
}

function setSub(sub) {
  ui.sub = sub;
  for (const b of $$('[data-sub]')) b.setAttribute('aria-selected', b.dataset.sub === sub);
  for (const e of $$('[data-sub-for]')) e.hidden = e.dataset.subFor !== sub;
  showChosen();
  resize();
}

function buildPanel() {
  buildPieces();
  swatches($('inks'), INKS, ui.ink, (c) => { ui.ink = c; invalidate(); scheduleSave(); });
  swatches($('colors'), COLORS, ui.color, (c) => {
    ui.color = c;
    if (ui.mode === 'fill') fillSelection(c); else scheduleSave();
  }, true);
  for (const k of ['width', 'grip', 'brush']) $(k).value = ui[k];
  setSub(ui.sub);
  showLines();
  updateButtons();
}

function showLines() {
  for (const b of $$('[data-lines]')) b.setAttribute('aria-pressed', b.dataset.lines === ui.lines);
  linesStale = true;
  invalidate();
}

function updateButtons() {
  $('undo').disabled = !doc.ops.length;
  $('redo').disabled = !redo.length;
  $('save').disabled = !doc.ops.length;
  $('pen').setAttribute('aria-checked', ui.down);
  $('pen').textContent = ui.down ? 'Pen down' : 'Pen up';
  $('auto').textContent = auto ? 'Stop' : 'Roll a full cycle';
}

let toastTimer;
function toast(text, ms = 2600) {
  $('toast').textContent = text;
  $('toast').classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('on'), ms);
}

for (const b of $$('[data-mode]')) b.onclick = () => setMode(b.dataset.mode);
for (const b of $$('[data-sub]')) b.onclick = () => setSub(b.dataset.sub);
for (const b of $$('[data-lines]')) b.onclick = () => { ui.lines = b.dataset.lines; showLines(); scheduleSave(); };
const setTeeth = (n) => choosePieces({ f: ui.f[0] + frameTeeth(frameShape(), n) });
$('size').oninput = () => choosePieces({ size: +$('size').value });
// The gear's teeth match the frame's, so its size moves in whole teeth.
const setGear = (n) => choosePieces({ g: ui.g[0] + n });
$('gearSize').oninput = () => setGear(+$('gearSize').value);
$('smaller').onclick = () => setGear(rig.gear.n - 1);
$('larger').onclick = () => setGear(rig.gear.n + 1);
$('teeth').oninput = () => setTeeth(+$('teeth').value);
$('fewer').onclick = () => setTeeth(rig.frame.n - rig.frame.k);
$('more').onclick = () => setTeeth(rig.frame.n + rig.frame.k);
for (const b of $$('[data-side]')) b.onclick = () => choosePieces({ o: +b.dataset.side });
for (const k of ['width', 'grip', 'brush']) $(k).oninput = () => { ui[k] = +$(k).value; scheduleSave(); };
$('undo').onclick = undo;
$('redo').onclick = redoOp;
$('fit').onclick = fitView;
$('pen').onclick = () => { finishAll(); ui.down = !ui.down; updateButtons(); scheduleSave(); invalidate(); };
$('auto').onclick = () => (auto ? stopAuto() : startAuto());
const shift = (d) => () => { finishAll(); rig.shift(d); scheduleSave(); invalidate(); };
$('back').onclick = shift(-1);
$('ahead').onclick = shift(1);
$('holeOut').onclick = () => choosePieces({ h: ui.h - 1 });
$('holeIn').onclick = () => choosePieces({ h: ui.h + 1 });
$('order').onchange = () => { order = +$('order').value; selection = []; updateFill(); invalidate(); };
$('clear').onclick = () => { selection = []; updateFill(); invalidate(); };
$('save').onclick = () => {
  finishAll();
  picture(2400, ui.lines).toBlob((blob) => {
    const a = el('a', { href: URL.createObjectURL(blob), download: 'spirograph.png' });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  });
};

window.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || $('gallery').open) return;
  const key = e.key.toLowerCase();
  if (key === 'z' || key === 'y') {
    e.preventDefault();
    if (key === 'y' || e.shiftKey) redoOp(); else undo();
  }
});

/* ---------- gallery ---------- */

function showGallery() {
  finishAll();
  saveNow();
  const items = store.list().map((d) => {
    const when = new Date(d.updated).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
    const open = el('button', { className: 'open' }, el('img', { src: d.thumb, alt: '' }), when);
    open.onclick = () => { $('gallery').close(); if (d.id !== doc.id) openDoc(store.load(d.id)); };
    const del = el('button', { className: 'delete', textContent: 'Delete', ariaLabel: `Delete drawing from ${when}` });
    del.onclick = () => {
      if (!confirm('Delete this drawing? This cannot be undone.')) return;
      store.remove(d.id);
      if (d.id === doc.id) openDoc(null);
      showGallery();
    };
    return el('li', { className: d.id === doc.id ? 'current' : '' }, open, del);
  });
  $('galleryList').replaceChildren(...(items.length ? items : [el('li', { textContent: 'No saved drawings yet.' })]));
  if (!$('gallery').open) $('gallery').showModal();
}
$('new').onclick = () => {
  finishAll();
  if (!saveNow() && !confirm('The current drawing could not be saved. Start a new one and lose it?')) return;
  const kept = doc.ops.length > 0;
  openDoc(null, { ...ui, mode: 'draw', rig: null, lines: ui.lines === 'hidden' ? 'full' : ui.lines });
  if (kept) toast('New drawing. The previous one is under Drawings.');
};
$('drawings').onclick = showGallery;
$('closeGallery').onclick = () => $('gallery').close();


/* ---------- start-up ---------- */

// Android kills background tabs without warning, so save on the way out.
const leave = () => { finishAll(); if (saveTimer) saveNow(); };
document.addEventListener('visibilitychange', () => document.hidden && leave());
window.addEventListener('pagehide', leave);

let installPrompt;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  $('install').hidden = false;
});
$('install').onclick = async () => {
  $('install').hidden = true;
  await installPrompt?.prompt();
};
window.addEventListener('appinstalled', () => { $('install').hidden = true; });

new ResizeObserver(resize).observe(stage.parentElement);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
{
  const last = store.lastId();
  openDoc(last && store.load(last));
}
