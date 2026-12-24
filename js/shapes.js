// Convex shapes described by their radius of curvature as a function of the
// tangent angle phi:
//
//     rho(phi) = rho0 * (1 + eps * cos(k * phi)),   0 <= eps < 1
//
// k = 2, 3, 4... gives rounded ovals, triangles, squares... and eps = 0 a circle.
// Arc length, outline points and support function are then all closed-form, and
// lengths are measured in teeth: a shape with n teeth has perimeter exactly n.

const TAU = Math.PI * 2;

export const gcd = (a, b) => (b ? gcd(b, a % b) : a);
export const lcm = (a, b) => (a / gcd(a, b)) * b;
export const mod = (a, n) => ((a % n) + n) % n;

export class Shape {
  constructor(id, name, n, k = 1, eps = 0) {
    Object.assign(this, { id, name, n, k, eps, rho0: n / TAU });
    this.rhoMin = this.rho0 * (1 - eps);
    this.rhoMax = this.rho0 * (1 + eps);
    this.rMax = 0;
    for (let i = 0; i < 180; i++) {
      this.rMax = Math.max(this.rMax, Math.hypot(...this.point((i / 180) * TAU)));
    }
  }

  rho(phi) {
    return this.rho0 * (1 + this.eps * Math.cos(this.k * phi));
  }

  /** Arc length at tangent angle phi. */
  arc(phi) {
    return this.rho0 * (phi + (this.eps / this.k) * Math.sin(this.k * phi));
  }

  /** Tangent angle at arc length s (inverse of arc). */
  phi(s) {
    const m = s / this.rho0;
    if (!this.eps) return m;
    const e = this.eps / this.k;
    let lo = m - e, hi = m + e, p = m;
    for (let i = 0; i < 60; i++) {
      const f = p + e * Math.sin(this.k * p) - m;
      if (Math.abs(f) < 1e-13) break;
      if (f > 0) hi = p; else lo = p;
      p -= f / (1 + this.eps * Math.cos(this.k * p));
      if (!(p > lo && p < hi)) p = (lo + hi) / 2;
    }
    return p;
  }

  /** Outline point whose tangent points along phi, centred on the origin. */
  point(phi) {
    let x = Math.sin(phi), y = -Math.cos(phi);
    if (this.eps) {
      const a = this.k + 1, b = this.k - 1, h = this.eps / 2;
      x += h * (Math.sin(a * phi) / a + Math.sin(b * phi) / b);
      y += h * (-Math.cos(a * phi) / a + Math.cos(b * phi) / b);
    }
    return [x * this.rho0, y * this.rho0];
  }

  /** Support function: how far the shape reaches in direction psi. */
  support(psi) {
    if (!this.eps) return this.rho0;
    const { k, eps, rho0 } = this;
    return rho0 * (1 + (eps * Math.cos(k * (psi + Math.PI / 2))) / (1 - k * k));
  }

  /** SVG path of the outline, offset inwards by `inset`, with teeth of height h. */
  outline(inset = 0, h = 0) {
    const steps = h ? this.n * 8 : 120;
    let d = '';
    for (let i = 0; i < steps; i++) {
      const s = (i / steps) * this.n;
      const phi = this.phi(s);
      const [x, y] = this.point(phi);
      // Slightly squared-off cosine, which reads as a gear tooth.
      const c = Math.cos(TAU * s);
      const o = inset + h * Math.tanh(2 * c) / Math.tanh(2);
      d += `${i ? 'L' : 'M'}${(x - Math.sin(phi) * o).toFixed(3)} ${(y + Math.cos(phi) * o).toFixed(3)}`;
    }
    return d + 'Z';
  }
}

export class Gear extends Shape {
  constructor(...args) {
    super(...args);
    // Holes spiral inwards from near the rim, as on the plastic originals.
    const count = Math.max(4, Math.min(16, Math.round(this.rho0 * 1.15)));
    this.holes = Array.from({ length: count }, (_, i) => {
      const t = 0.86 - (0.72 * i) / (count - 1);
      const [x, y] = this.point(i * 2.39996);
      return [x * t, y * t];
    });
  }
}

const circles = [24, 30, 36, 40, 45, 48, 52, 56, 60, 63, 72, 80, 84];
export const GEARS = [
  ...circles.map((n) => new Gear(`c${n}`, 'Wheel', n)),
  new Gear('o30', 'Oval', 30, 2, 0.5),
  new Gear('o40', 'Oval', 40, 2, 0.5),
  new Gear('o56', 'Oval', 56, 2, 0.5),
  new Gear('b48', 'Bar', 48, 2, 0.85),
  new Gear('t27', 'Triangle', 27, 3, 0.8),
  new Gear('t45', 'Triangle', 45, 3, 0.8),
  new Gear('s28', 'Square', 28, 4, 0.8),
  new Gear('s52', 'Square', 52, 4, 0.8),
  new Gear('p50', 'Pentagon', 50, 5, 0.75),
];

export const FRAMES = [
  new Shape('r96', 'Ring', 96),
  new Shape('r105', 'Ring', 105),
  new Shape('r72', 'Ring', 72),
  new Shape('o120', 'Oval', 120, 2, 0.35),
  new Shape('t120', 'Triangle', 120, 3, 0.5),
  new Shape('s120', 'Square', 120, 4, 0.5),
  new Shape('h120', 'Hexagon', 120, 6, 0.45),
];

export const gearById = (id) => GEARS.find((g) => g.id === id);
export const frameById = (id) => FRAMES.find((f) => f.id === id);

/**
 * Any convex gear rolls around the outside of a convex frame. Inside, it only
 * keeps a single contact point if it is everywhere more sharply curved than the
 * frame (Blaschke's rolling theorem).
 */
export const fits = (frame, gear, outside) =>
  outside || gear.rhoMax < frame.rhoMin * 0.995;

/** Teeth rolled before the curve closes on itself. */
export const period = (frame, gear) => lcm(frame.n, gear.n);

/** Order of rotational symmetry of the closed curve. */
export function symmetryOrder(frame, gear) {
  const l = frame.eps ? lcm(gear.n, frame.n / frame.k) : gear.n;
  return frame.n / gcd(frame.n, l);
}
