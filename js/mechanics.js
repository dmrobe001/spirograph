// Overdamped mechanics of one gear against one frame.
//
// Meshed: rolling without slipping leaves a single degree of freedom, the arc
// length s of the contact point along the frame. The pen is pulled by a force
// F = target - pen, and s slides downhill until F no longer does work on it.
// Backtracking needs no special case: the pen position is a function of s.
//
// Contact is one-sided. If the gear, released from the frame, would move its
// contact point away from the frame, it separates (an adjustable `grip` sets how
// hard the pull must be). Free gears have three degrees of freedom and mesh
// again, at the nearest tooth, when they next touch the frame.

import { mod, period } from './shapes.js';

const MAX_STEP = 0.3; // largest pen movement per step, in teeth
const EPS = 1e-3;

/** Pose of a meshed gear. u0 is the gear's tooth offset relative to the frame. */
export function poseAt(frame, gear, outside, u0, s) {
  const phiF = frame.phi(s);
  const phiG = gear.phi(outside ? u0 - s : u0 + s);
  const th = phiF - phiG + (outside ? Math.PI : 0);
  const [cx, cy] = frame.point(phiF);
  const [gx, gy] = gear.point(phiG);
  const c = Math.cos(th), sn = Math.sin(th);
  return {
    x: cx - (c * gx - sn * gy),
    y: cy - (sn * gx + c * gy),
    th, cx, cy,
    // unit normal pointing from the contact into the gear
    nx: outside ? Math.sin(phiF) : -Math.sin(phiF),
    ny: outside ? -Math.cos(phiF) : Math.cos(phiF),
    // rotation per tooth rolled
    w: 1 / frame.rho(phiF) + (outside ? 1 : -1) / gear.rho(phiG),
  };
}

export function toWorld(pose, [x, y]) {
  const c = Math.cos(pose.th), s = Math.sin(pose.th);
  return [pose.x + c * x - s * y, pose.y + s * x + c * y];
}

/** Pen positions along a rolled interval [a, b], finely enough to look smooth. */
export function* trace(frame, gear, hole, outside, u0, a, b, step = MAX_STEP) {
  const dir = b < a ? -1 : 1;
  for (let s = a; ;) {
    const pose = poseAt(frame, gear, outside, u0, s);
    const p = toWorld(pose, hole);
    yield p;
    if (s === b) return;
    const speed = Math.abs(pose.w) * Math.hypot(p[0] - pose.cx, p[1] - pose.cy);
    s += dir * Math.min(0.5, step / Math.max(speed, 1e-6));
    if ((b - s) * dir < 0.02) s = b;
  }
}

export class Rig {
  constructor(frame, gear, outside, holeIndex = 0) {
    this.s = 0;
    this.set(frame, gear, outside, holeIndex);
  }

  /** Fit new pieces, keeping the gear at the same place along the frame. */
  set(frame, gear, outside, holeIndex) {
    const u = this.frame ? (this.s / this.frame.n) * frame.n : 0;
    Object.assign(this, { frame, gear, outside, holeIndex });
    this.s = mod(Math.round(u), frame.n);
    // Teeth interlock when u - s (inside) or u + s - 1/2 (outside) is whole.
    // Start with the gear's own zero mark at the contact point.
    this.u0 = outside ? mod(this.s, gear.n) + 0.5 : mod(-this.s, gear.n);
    this.free = null;
  }

  get hole() { return this.gear.holes[this.holeIndex]; }
  get pose() {
    return this.free ?? poseAt(this.frame, this.gear, this.outside, this.u0, this.s);
  }
  get pen() { return toWorld(this.pose, this.hole); }
  get period() { return period(this.frame, this.gear); }

  /** Lift the gear and put it down `d` teeth further on, without rolling it. */
  shift(d) {
    if (this.free) this.mesh();
    this.s += d;
    this.u0 = mod(this.u0 + (this.outside ? d : -d), this.gear.n);
  }

  /** Smallest distance between gear and frame, and the frame normal angle there. */
  gap(pose = this.pose) {
    const { frame, gear, outside } = this;
    const f = (psi) => {
      const along = pose.x * Math.cos(psi) + pose.y * Math.sin(psi);
      return outside
        ? -(along - gear.support(psi + Math.PI - pose.th) - frame.support(psi))
        : frame.support(psi) - along - gear.support(psi - pose.th);
    };
    const N = 120, d = (2 * Math.PI) / N;
    let best = Infinity, psi = 0;
    for (let i = 0; i < N; i++) {
      const v = f(i * d);
      if (v < best) { best = v; psi = i * d; }
    }
    let lo = psi - d, hi = psi + d;
    for (let i = 0; i < 40; i++) {
      const a = lo + (hi - lo) * 0.382, b = lo + (hi - lo) * 0.618;
      if (f(a) < f(b)) hi = b; else lo = a;
    }
    psi = (lo + hi) / 2;
    return { distance: outside ? -f(psi) : f(psi), psi };
  }

  /** Engage the teeth at the point where a free gear is closest to the frame. */
  mesh() {
    const { frame, gear, outside, free } = this;
    const phiF = this.gap(free).psi + Math.PI / 2;
    const s = frame.arc(phiF);
    const u = gear.arc(phiF - free.th + (outside ? Math.PI : 0));
    this.s = mod(s, frame.n);
    this.u0 = mod(
      outside ? Math.round(u + this.s - 0.5) + 0.5 : Math.round(u - this.s),
      gear.n,
    );
    this.free = null;
  }

  /**
   * Pull the pen towards (tx, ty) until it settles or `budget` steps are used.
   * Hooks: onRoll(s, pen), onSlip(), onMesh(s, pen). Returns true once settled.
   */
  pull(tx, ty, { grip = 0, budget = 80, onRoll, onSlip, onMesh } = {}) {
    const k2 = this.gear.rho0 ** 2 / 2; // rotational / translational drag ratio
    let slack = 0; // distance a free gear can still move before it could touch
    while (budget-- > 0) {
      const pose = this.pose;
      const [px, py] = toWorld(pose, this.hole);
      const fx = tx - px, fy = ty - py;
      const F = Math.hypot(fx, fy);
      if (F < EPS) return true;
      const torque = (px - pose.x) * fy - (py - pose.y) * fx;

      if (!this.free) {
        // Velocity the contact point would have if the frame were not there.
        const spin = torque / k2;
        const vx = fx - spin * (pose.cy - pose.y);
        const vy = fy + spin * (pose.cx - pose.x);
        if (vx * pose.nx + vy * pose.ny > grip + 1e-6) {
          this.free = { x: pose.x, y: pose.y, th: pose.th };
          slack = 0;
          onSlip?.();
        } else {
          const gx = -pose.w * (py - pose.cy), gy = pose.w * (px - pose.cx);
          const g = Math.hypot(gx, gy);
          const max = Math.min(0.5, MAX_STEP / Math.max(g, 1e-9));
          let ds = (fx * gx + fy * gy) / Math.max(g * g, 1e-12);
          ds = Math.max(-max, Math.min(max, ds));
          let next;
          for (let i = 0; ; i++) {
            if (Math.abs(ds) * g < EPS / 4 || i > 12) return true;
            next = toWorld(
              poseAt(this.frame, this.gear, this.outside, this.u0, this.s + ds), this.hole);
            if (Math.hypot(tx - next[0], ty - next[1]) < F) break;
            ds /= 2;
          }
          this.s += ds;
          onRoll?.(this.s, next);
          continue;
        }
      }

      const arm2 = (px - pose.x) ** 2 + (py - pose.y) ** 2;
      const dt = Math.min(0.5 / (1 + arm2 / k2), MAX_STEP / F);
      const dth = (torque / k2) * dt;
      const free = { x: pose.x + fx * dt, y: pose.y + fy * dt, th: pose.th + dth };
      this.free = free;
      slack -= F * dt + Math.abs(dth) * this.gear.rMax;
      if (slack <= 0) {
        slack = this.gap(free).distance;
        if (slack <= 0) {
          this.mesh();
          onMesh?.(this.s, this.pen);
        }
      }
    }
    return false;
  }
}
