import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FRAME_SHAPES, GEAR_SHAPES, fits, frameById, frameTeeth, gearById, gearCounts, period, symmetryOrder,
} from '../js/shapes.js';
import { Rig, poseAt, toWorld } from '../js/mechanics.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) < tol, `${msg ?? ''} ${a} vs ${b}`);
// Smallest and largest frames, each with the smallest, a middling and the largest gear.
const FRAMES = FRAME_SHAPES.flatMap((s) => [60, 97, 150].map((n) => frameById(s.key + frameTeeth(s, n))));
const GEARS = GEAR_SHAPES.flatMap((s) => [12, 31, 52].map((n) => gearById(s.key + n)));
const combos = [];
for (const f of FRAMES) for (const s of GEAR_SHAPES) for (const o of [false, true]) {
  const counts = gearCounts(f, s, o);
  for (const i of [0, counts.length >> 1, counts.length - 1]) combos.push([f, gearById(s.key + counts[i]), o]);
}

test('all and only the gears that fit are offered', () => {
  for (const f of FRAMES) for (const s of GEAR_SHAPES) {
    const counts = gearCounts(f, s, false);
    assert.ok(counts.length, `${f.id} has a ${s.name}`);
    for (let n = 12; n <= f.n; n++) {
      assert.equal(counts.includes(n), fits(f, gearById(s.key + n), false));
    }
  }
});

test('shape parametrisation is self-consistent', () => {
  for (const s of [...FRAMES, ...GEARS]) {
    for (let i = 0; i < 40; i++) {
      const phi = i * 0.31 - 3, d = 1e-5;
      near(s.phi(s.arc(phi)), phi, 1e-9, 'phi inverse');
      const [x0, y0] = s.point(phi - d), [x1, y1] = s.point(phi + d);
      near((x1 - x0) / (2 * d), s.rho(phi) * Math.cos(phi), 1e-4);
      near((y1 - y0) / (2 * d), s.rho(phi) * Math.sin(phi), 1e-4);
      const [x, y] = s.point(phi);
      near(s.support(phi - Math.PI / 2), x * Math.sin(phi) - y * Math.cos(phi), 1e-9, 'support');
    }
    near(s.arc(Math.PI * 2) - s.arc(0), s.n, 1e-9, 'perimeter');
  }
});

test('meshed gears touch the frame without overlapping it', () => {
  for (const [f, g, o] of combos) {
    const rig = new Rig(f, g, o);
    for (let i = 0; i < 25; i++) {
      rig.s = i * 7.3;
      near(rig.gap().distance, 0, 1e-6, `${f.id}/${g.id}/${o}`);
    }
  }
});

test('rolling does not slip: the material point at the contact is at rest', () => {
  for (const [f, g, o] of combos) {
    const u0 = o ? 3.5 : 3, s = 11.3, d = 1e-4;
    const p = poseAt(f, g, o, u0, s);
    const c = g.point(g.phi(o ? u0 - s : u0 + s));
    const a = toWorld(poseAt(f, g, o, u0, s - d), c), b = toWorld(poseAt(f, g, o, u0, s + d), c);
    near(Math.hypot(b[0] - a[0], b[1] - a[1]) / (2 * d), 0, 1e-3);
    near((poseAt(f, g, o, u0, s + d).th - poseAt(f, g, o, u0, s - d).th) / (2 * d), p.w, 1e-4);
  }
});

test('curves close after one period and have the predicted symmetry', () => {
  for (const [f, g, o] of combos) {
    const at = (s) => toWorld(poseAt(f, g, o, o ? 0.5 : 0, s), g.holes[1]);
    const L = period(f, g), k = symmetryOrder(f, g);
    const [x0, y0] = at(4.2), [x1, y1] = at(4.2 + L);
    near(Math.hypot(x1 - x0, y1 - y0), 0, 1e-6);
    // The point rotated by 1/k of a turn must also lie on the curve.
    const a = (2 * Math.PI) / k, c = Math.cos(a), s = Math.sin(a);
    const rx = c * x0 - s * y0, ry = s * x0 + c * y0;
    let best = Infinity;
    for (let j = 0; j < L; j++) {
      const [x, y] = at(4.2 + j);
      best = Math.min(best, Math.hypot(x - rx, y - ry));
    }
    near(best, 0, 1e-6, `${f.id}/${g.id} order ${k}`);
  }
});

const ring = frameById('r96');

test('the pen follows the pointer forwards and retraces when it backtracks', () => {
  for (const [f, g, o] of combos) {
    const rig = new Rig(f, g, o, 2), ref = new Rig(f, g, o, 2);
    const follow = (s) => {
      ref.s = s;
      rig.pull(...ref.pen, { grip: 0.3, budget: 500 });
    };
    // Small steps: a pointer far ahead on an inward stretch rightly lifts the gear.
    for (let s = 0; s <= 60; s += 0.05) follow(s);
    assert.ok(!rig.free, `${f.id}/${g.id}/${o} stayed meshed`);
    near(rig.s, 60, 0.3, `${f.id}/${g.id}/${o}`);
    for (let s = 60; s >= 0; s -= 0.05) follow(s);
    // Near a cusp the pen barely moves as s changes, so judge the pen tightly, s loosely.
    near(rig.s, 0, 0.3);
    near(Math.hypot(rig.pen[0] - ref.pen[0], rig.pen[1] - ref.pen[1]), 0, 0.01, 'pen');
  }
});

test('pulling off the frame separates, pressing against it does not', () => {
  for (const o of [false, true]) {
    const rig = new Rig(ring, gearById('c52'), o);
    const pose = rig.pose, [x, y] = rig.pen;
    rig.pull(x - pose.nx * 5, y - pose.ny * 5, { budget: 500 });
    assert.equal(rig.free, null);
    let slips = 0;
    rig.pull(x + pose.nx * 1, y + pose.ny * 1, { grip: 3, onSlip: () => slips++ });
    assert.equal(slips, 0, 'grip holds a gentle pull');
    rig.set(ring, gearById('c52'), o, 0);
    rig.pull(x + pose.nx * 1, y + pose.ny * 1, { grip: 0, budget: 500, onSlip: () => slips++ });
    assert.equal(slips, 1);
    assert.ok(rig.free && rig.gap().distance > 0);
    near(rig.pen[0], x + pose.nx, 0.01, 'a free pen reaches the pointer');
  }
});

test('a free gear meshes on whole teeth and never crosses the frame', () => {
  let meshes = 0;
  for (const [f, g, o] of combos) {
    const rig = new Rig(f, g, o, 1);
    const R = f.rMax + (o ? g.rMax * 2 : 0);
    for (let i = 0; i < 30; i++) {
      const a = i * 2.4, r = R * ((i * 0.618) % 1);
      rig.pull(r * Math.cos(a), r * Math.sin(a), { grip: 0.5, budget: 600, onMesh: () => meshes++ });
      assert.ok(rig.gap().distance > -1e-6, `${f.id}/${g.id}/${o}`);
      near((rig.u0 + (o ? 0.5 : 0)) % 1, 0, 1e-9);
    }
  }
  assert.ok(meshes > 100);
});

test('shift moves the contact, not the gear tooth', () => {
  for (const o of [false, true]) {
    const rig = new Rig(ring, gearById('c36'), o);
    const r = Math.hypot(...rig.pen);
    rig.shift(1);
    near(Math.hypot(...rig.pen), r, 1e-9);
  }
});
