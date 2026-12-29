// Using a rigid body as a mouse. Pure maths and timing; app.js does the page work.
import { Still, dist, dot, sub } from './games.js';

// Two held positions, the screen's top left and bottom right, define the pointing area.
// They also reveal which way the screen faces, so nothing depends on the volume's axes.
export function area(topLeft, bottomRight) {
  const d = sub(bottomRight, topLeft), w = Math.hypot(d[0], d[2]), h = -d[1];
  if (w < 0.15 || h < 0.1) return null;
  return { origin: topLeft, right: [d[0] / w, 0, d[2] / w], w, h };
}

// Position on the screen as fractions, or null when well outside the area.
export function locate(a, p) {
  const d = sub(p, a.origin), u = dot(d, a.right) / a.w, v = -d[1] / a.h;
  if (u < -0.25 || u > 1.25 || v < -0.25 || v > 1.25) return null;
  return [Math.min(1, Math.max(0, u)), Math.min(1, Math.max(0, v))];
}

// Collects the two corners. Each needs a move and then a second of stillness, so an
// object lying on a table cannot answer for itself.
export class Corners {
  constructor() { this.points = []; this.next(); }
  next() { this.still = new Still(1, 0.015); this.from = null; this.moved = false; }
  get progress() { return this.moved ? this.still.progress : 0; }
  push(t, body) {
    if (!body.ok) { this.still.reset(); return; }
    this.from ??= body.p;
    if (!this.moved) { this.moved = dist(body.p, this.from) > 0.08; return; }
    const at = this.still.push(t, body);
    if (at) { this.points.push(at); this.next(); }
  }
}

// Fires once something has been pointed at for `hold` seconds.
export class Dwell {
  constructor(hold) { this.hold = hold; this.reset(); }
  // After a reset the object must travel 5 cm first. Otherwise one left lying
  // on a game's spot would play it for ever.
  reset() { this.from = null; this.armed = false; this.target = null; this.progress = 0; }
  update(t, p, target) {
    if (!p) { this.target = null; this.progress = 0; return null; }
    this.from ??= p;
    this.armed ||= dist(p, this.from) > 0.05;
    if (!this.armed) return null;
    if (target !== this.target) { this.target = target; this.since = t; }
    this.progress = target ? Math.min(1, (t - this.since) / this.hold) : 0;
    if (this.progress < 1) return null;
    this.reset();
    return target;
  }
}
