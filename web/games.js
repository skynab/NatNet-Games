// Game rules and scoring. No drawing and no wall clock in here: every game is fed
// mocap frames one at a time and measures with their timestamps, so scoring runs at
// the full camera rate whatever the display is doing.
//
// frame = { t: seconds, b: [body, body] }, body = { p: [x,y,z] metres, q: [x,y,z,w], ok }
// Y is up.

export const FT = 0.3048;
const G = 9.81;
const TAU = Math.PI * 2;

export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) =>
  [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = (a) => Math.hypot(a[0], a[1], a[2]);
export const dist = (a, b) => len(sub(a, b));
const flat = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);
const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;

// Rotation vector (world axes, radians) that carries orientation a to b, short way round.
export function rotationBetween(a, b) {
  let x = -b[3] * a[0] + b[0] * a[3] - b[1] * a[2] + b[2] * a[1];
  let y = -b[3] * a[1] + b[0] * a[2] + b[1] * a[3] - b[2] * a[0];
  let z = -b[3] * a[2] - b[0] * a[1] + b[1] * a[0] + b[2] * a[3];
  let w = b[3] * a[3] + b[0] * a[0] + b[1] * a[1] + b[2] * a[2];
  if (w < 0) [x, y, z, w] = [-x, -y, -z, -w];
  const s = Math.hypot(x, y, z);
  if (s < 1e-9) return [0, 0, 0];
  return scale([x, y, z], (2 * Math.atan2(s, w)) / s);
}

// Reports the average position once something has stayed within `tol` for `hold` seconds.
export class Still {
  constructor(hold, tol) { this.hold = hold; this.tol = tol; this.reset(); }
  reset() { this.anchor = null; this.progress = 0; }
  push(t, body) {
    if (!body.ok) { this.reset(); return null; }
    if (!this.anchor || dist(body.p, this.anchor) > this.tol) {
      this.anchor = body.p; this.t0 = t; this.sum = [0, 0, 0]; this.n = 0;
    }
    this.sum = add(this.sum, body.p); this.n++;
    this.progress = Math.min(1, (t - this.t0) / this.hold);
    return this.progress >= 1 ? scale(this.sum, 1 / this.n) : null;
  }
}

class Game {
  constructor({ active = [true, true], rng = Math.random } = {}) {
    this.active = active;
    this.rng = rng;
    this.done = false;
    this.status = '';
    this.clock = null;              // 0..1 of the time used, or null
    this.scores = [null, null];     // null = no score
    this.players = [0, 1].map((i) => ({ big: '–', unit: '', note: active[i] ? '' : 'not playing' }));
    this.init();
  }
  init() {}
  each(fn) { for (const i of [0, 1]) if (this.active[i]) fn(this.players[i], i); }
  every(fn) { return [0, 1].every((i) => !this.active[i] || fn(this.players[i], i)); }
  start(f) { this.t0 = f.t; this.begin(f); }
  begin() {}
  // Fraction of a time limit used; sets the on-screen clock.
  elapsed(f, limit) { this.clock = Math.min(1, (f.t - this.t0) / limit); return this.clock; }
  // The figure worth remembering between sessions, if any.
  record() {
    const s = this.scores.filter((v) => v !== null);
    if (!s.length) return null;
    return this.constructor.lower ? Math.min(...s) : Math.max(...s);
  }
  // 0 or 1, 'tie', or null when there is nobody to beat
  winner() {
    const [a, b] = this.scores;
    if (!this.active[0] || !this.active[1] || (a === null && b === null)) return null;
    if (a === null) return 1;
    if (b === null) return 0;
    if (a === b) return 'tie';
    return (a < b) === !!this.constructor.lower ? 0 : 1;
  }
}

// ---------------------------------------------------------------------------------------

export class Spin extends Game {
  static id = 'spin';
  static title = 'Spin Count';
  static rule = 'Most full turns in 15 seconds.';
  static how = 'Spin your object around one axis, any axis. Turning back undoes your count, so shaking it earns nothing.';
  static solo = true;
  static format = (v) => `${v.toFixed(2)} turns`;
  static LIMIT = 15;
  init() { this.each((p) => { p.sum = [0, 0, 0]; p.big = '0.00'; p.unit = 'turns'; p.rate = 0; p.turns = 0; }); }
  step(f) {
    const over = this.elapsed(f, Spin.LIMIT) >= 1;
    this.status = 'Spin';
    this.each((p, i) => {
      const b = f.b[i];
      if (!b.ok) return;
      // Across a longer dropout the number of turns is unknowable, so none are credited.
      if (p.q && f.t - p.t < 0.1) {
        const r = rotationBetween(p.q, b.q);
        p.sum = add(p.sum, r);
        const k = Math.min(1, (f.t - p.t) / 0.25);
        if (f.t > p.t) p.rate += (len(r) / TAU / (f.t - p.t) - p.rate) * k;
        p.turns = len(p.sum) / TAU;
      }
      p.q = b.q; p.t = f.t;
      p.big = p.turns.toFixed(2);
      p.note = `${p.rate.toFixed(1)} turns per second`;
    });
    if (over) {
      this.each((p, i) => { this.scores[i] = p.turns; p.note = `${(p.turns / Spin.LIMIT).toFixed(2)} turns per second on average`; });
      this.done = true;
    }
  }
}

// ---------------------------------------------------------------------------------------

export class TenFeet extends Game {
  static id = 'tenfeet';
  static title = 'Ten Feet';
  static rule = 'Throw it exactly 10 feet. Best of three.';
  static how = 'Distance runs along the floor from where the object leaves your hand to where it comes to rest. Use something that survives a landing.';
  static solo = true;
  static lower = true;
  static format = (v) => `${(v / 0.0254).toFixed(2)} in off`;
  static TARGET = 10 * FT;
  static THROWS = 3;
  init() {
    this.each((p) => { p.throws = []; p.buf = []; p.state = 'ready'; p.path = []; p.rest = new Still(0.5, 0.005); p.unit = 'ft'; });
  }
  // Free fall is the one motion a hand cannot fake for long: vertical acceleration of
  // -1 g and nothing sideways, measured over the last 80 ms.
  static falling(buf, t) {
    const at = (when) => buf.findLast((s) => Math.abs(s.t - when) < 0.006);
    const h = 0.04, a = at(t - 2 * h), b = at(t - h), c = buf[buf.length - 1];
    if (!a || !b) return null;
    const h1 = b.t - a.t, h2 = c.t - b.t;
    const acc = scale(sub(scale(sub(c.p, b.p), 1 / h2), scale(sub(b.p, a.p), 1 / h1)), 2 / (h1 + h2));
    return Math.hypot(acc[0], acc[1] + G, acc[2]) < 3 ? a : null;
  }
  // The detector above is a frame or two loose. Fit the arc to samples that are certainly
  // in flight, then walk back to the earliest sample still on it: that is the release.
  static release(buf, since) {
    const base = buf[buf.length - 1].t;
    const rows = buf.map((s) => { const t = s.t - base; return { t, y: [s.p[0], s.p[1] + (G / 2) * t * t, s.p[2]] }; });
    const fit = rows.filter((r, i) => buf[i].t >= since + 0.04);
    const mt = mean(fit.map((r) => r.t));
    const tt = fit.reduce((a, r) => a + (r.t - mt) ** 2, 0);
    const m = scale(fit.map((r) => r.y).reduce(add), 1 / fit.length);
    const v = scale(fit.map((r) => scale(sub(r.y, m), r.t - mt)).reduce(add), 1 / tt);
    const miss = (r) => dist(r.y, add(m, scale(v, r.t - mt)));
    // An object spinning off-centre wobbles around its arc, so allow for its own scatter.
    const tol = Math.max(0.0004, 3 * Math.sqrt(mean(fit.map((r) => miss(r) ** 2))));
    let k = rows.indexOf(fit[0]);
    while (k > 0 && miss(rows[k - 1]) < tol) k--;
    return k;
  }
  step(f) {
    this.status = 'Throw when you like';
    this.each((p, i) => {
      const b = f.b[i];
      if (p.throws.length >= TenFeet.THROWS) return;
      if (b.ok) {
        p.buf.push({ t: f.t, p: b.p });
        while (f.t - p.buf[0].t > 0.3) p.buf.shift();
      }
      if (p.state === 'ready') {
        p.note = `Throw ${p.throws.length + 1} of ${TenFeet.THROWS}`;
        if (!b.ok) return;
        const from = TenFeet.falling(p.buf, f.t);
        if (!from) { p.fall = null; return; }
        p.fall ??= from;
        if (f.t - p.fall.t < 0.16) return;
        p.state = 'flight';
        const flight = p.buf.slice(TenFeet.release(p.buf, p.fall.t));
        p.from = flight[0].p;
        p.path = flight.map((s) => s.p);
        p.fall = null;
        p.rest.reset();
      } else {
        if (!b.ok) return;
        p.path.push(b.p);
        const d = flat(b.p, p.from);
        p.big = (d / FT).toFixed(2);
        p.note = 'Waiting for it to stop';
        const rest = p.rest.push(f.t, b);
        if (!rest) return;
        p.state = 'ready';
        p.buf = [];
        const distance = flat(rest, p.from);
        if (distance < 0.5) { p.big = '–'; return; }   // a toss in place, not a throw
        const off = distance - TenFeet.TARGET;
        p.throws.push({ distance, off, path: p.path, from: p.from });
        const best = Math.min(...p.throws.map((x) => Math.abs(x.off)));
        this.scores[i] = best;
        p.big = (distance / FT).toFixed(2);
        p.last = `${Math.abs(off / 0.0254).toFixed(1)} in ${off < 0 ? 'short' : 'long'}`;
        p.note = p.last;
      }
    });
    this.done = this.every((p) => p.throws.length >= TenFeet.THROWS);
    if (this.done) this.each((p, i) => {
      const t = p.throws.find((x) => Math.abs(x.off) === this.scores[i]);
      p.big = (t.distance / FT).toFixed(2);
      p.note = `Best throw, ${Math.abs(t.off / 0.0254).toFixed(2)} in ${t.off < 0 ? 'short' : 'long'}`;
    });
  }
}

// ---------------------------------------------------------------------------------------

export class PutItBack extends Game {
  static id = 'putback';
  static title = 'Put It Back';
  static rule = 'Return it to exactly where it was.';
  static how = 'Set your object down and let go. Once its spot is stored, carry it at least half a metre away, then put it back from memory.';
  static solo = true;
  static lower = true;
  static format = (v) => `${v.toFixed(2)} mm`;
  static LIMIT = 60;
  static AWAY = 0.5;
  init() { this.each((p) => { p.state = 'place'; p.still = new Still(1, 0.0015); p.unit = 'mm'; }); }
  step(f) {
    const over = this.elapsed(f, PutItBack.LIMIT) >= 1;
    this.status = this.every((p) => p.state === 'place') ? 'Set it down and let go' : 'Put it back';
    this.each((p, i) => {
      const b = f.b[i];
      if (p.state === 'done') return;
      const at = p.still.push(f.t, b);
      if (p.state === 'place') {
        p.note = 'Set it down';
        if (at) { p.home = at; p.homeQ = b.q; p.state = 'carry'; }
      } else if (p.state === 'carry') {
        p.note = 'Stored. Carry it away';
        if (b.ok && dist(b.p, p.home) > PutItBack.AWAY) p.state = 'return';
      } else {
        p.note = 'Now put it back';
        // Settled near home and at its original height, so a hand hovering does not count.
        if (at && flat(at, p.home) < 0.3 && Math.abs(at[1] - p.home[1]) < 0.03) {
          p.off = sub(at, p.home);
          p.turn = (len(rotationBetween(p.homeQ, b.q)) * 180) / Math.PI;
          this.scores[i] = len(p.off) * 1000;
          p.big = this.scores[i].toFixed(2);
          p.note = `Rotated ${p.turn.toFixed(2)}°`;
          p.state = 'done';
        }
      }
    });
    if (over) this.each((p) => { if (p.state !== 'done') { p.state = 'done'; p.note = 'Ran out of time'; } });
    this.done = this.every((p) => p.state === 'done');
  }
}

// ---------------------------------------------------------------------------------------

export class Freeze extends Game {
  static id = 'freeze';
  static title = 'Freeze';
  static rule = 'Hold still for 10 seconds. Least wobble wins.';
  static how = 'Hold your object out at arm’s length. The score is how far it strays from its average position (RMS), to a hundredth of a millimetre.';
  static solo = true;
  static lower = true;
  static format = (v) => `${v.toFixed(2)} mm`;
  static LIMIT = 10;
  static RESTING = 0.1; // mm; no hand is steadier than this
  init() { this.each((p) => { p.n = 0; p.mean = [0, 0, 0]; p.m2 = 0; p.trail = []; p.unit = 'mm'; }); }
  step(f) {
    const over = this.elapsed(f, Freeze.LIMIT) >= 1;
    this.status = 'Hold still';
    this.each((p, i) => {
      const b = f.b[i];
      if (!b.ok) return;
      const d = sub(b.p, p.mean);
      p.mean = add(p.mean, scale(d, 1 / ++p.n));
      p.m2 += dot(d, sub(b.p, p.mean));
      p.rms = Math.sqrt(p.m2 / p.n) * 1000;
      p.trail.push(b.p);
      p.big = p.rms.toFixed(2);
    });
    if (!over) return;
    this.each((p, i) => {
      if (p.n < 2) p.note = 'Not tracked';
      else if (p.rms < Freeze.RESTING) p.note = 'Too still to be in a hand. No score';
      else { this.scores[i] = p.rms; p.note = 'RMS drift'; }
    });
    this.done = true;
  }
}

// ---------------------------------------------------------------------------------------

// Best-fit plane and circle for a closed loop of points.
export function fitCircle(points) {
  const c = scale(points.reduce(add), 1 / points.length);
  let n = [0, 0, 0];
  points.forEach((p, i) => { n = add(n, cross(sub(p, c), sub(points[(i + 1) % points.length], c))); });
  n = scale(n, 1 / (len(n) || 1));
  // In-plane axes, with v as close to up as the plane allows.
  let v = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [0, 0, -1];
  v = sub(v, scale(n, dot(v, n)));
  v = scale(v, 1 / len(v));
  const u = cross(v, n);
  const flatPts = points.map((p) => { const d = sub(p, c); return [dot(d, u), dot(d, v), dot(d, n)]; });
  // Least squares on x² + y² = 2ax + 2by + k. Points are centred, so k separates out.
  let xx = 0, xy = 0, yy = 0, xz = 0, yz = 0, zz = 0;
  for (const [x, y] of flatPts) {
    const z = x * x + y * y;
    xx += x * x; xy += x * y; yy += y * y; xz += x * z; yz += y * z; zz += z;
  }
  const det = 2 * (xx * yy - xy * xy);
  const a = (xz * yy - yz * xy) / det, b = (yz * xx - xz * xy) / det;
  const r = Math.sqrt(zz / points.length + a * a + b * b);
  const rms = Math.sqrt(mean(flatPts.map(([x, y, w]) => (Math.hypot(x - a, y - b) - r) ** 2 + w * w)));
  return { r, rms, points: flatPts.map(([x, y]) => [x - a, y - b]) };
}

export class Circle extends Game {
  static id = 'circle';
  static title = 'Perfect Circle';
  static rule = 'Draw the roundest circle in the air.';
  static how = 'Start moving to begin the line and come back to where you started to finish it. Any size over 20 cm across, in any plane. Leaving the plane costs you too.';
  static solo = true;
  static format = (v) => `${v.toFixed(1)}% round`;
  static LIMIT = 20;
  init() { this.each((p) => { p.state = 'wait'; p.line = []; p.buf = []; p.unit = '%'; }); }
  step(f) {
    const over = this.elapsed(f, Circle.LIMIT) >= 1;
    this.status = 'Draw a circle';
    this.each((p, i) => {
      const b = f.b[i];
      if (p.state === 'done' || !b.ok) return;
      if (p.state === 'wait') {
        p.note ||= 'Start when ready';
        p.buf.push({ t: f.t, p: b.p });
        while (f.t - p.buf[0].t > 0.1) p.buf.shift();
        const s = p.buf[0];
        if (f.t - s.t > 0.05 && dist(b.p, s.p) / (f.t - s.t) > 0.15) {
          p.state = 'draw'; p.line = p.buf.map((x) => x.p); p.far = 0; p.near = Infinity; p.note = 'Drawing';
        }
        return;
      }
      p.line.push(b.p);
      const d = dist(b.p, p.line[0]);
      p.far = Math.max(p.far, d);
      if (p.far < 0.15 || d > p.far * 0.35) return;
      // Back near the start: keep going until it stops getting closer.
      if (d < p.near) { p.near = d; p.nearAt = p.line.length; }
      else if (d > p.near + 0.003 || p.near < 0.003) {
        p.line.length = p.nearAt;
        const fit = fitCircle(p.line);
        if (!(fit.r >= 0.1)) { p.state = 'wait'; p.buf = []; p.line = []; p.note = 'Too small. Go again'; return; }
        p.fit = fit;
        p.state = 'done';
        this.scores[i] = Math.max(0, 100 * (1 - fit.rms / fit.r));
        p.big = this.scores[i].toFixed(1);
        p.note = `${(fit.r * 200).toFixed(1)} cm across, off by ${(fit.rms * 1000).toFixed(1)} mm`;
      }
    });
    if (over) this.each((p) => { if (p.state !== 'done') { p.state = 'done'; p.note = 'Never closed the loop'; } });
    this.done = this.every((p) => p.state === 'done');
  }
}

// ---------------------------------------------------------------------------------------

export class QuickDraw extends Game {
  static id = 'quickdraw';
  static title = 'Quick Draw';
  static rule = 'When the light comes on, move first.';
  static how = 'Hold still until the disc fills, then move your object 5 cm in any direction. Moving early gives away the point. First to three.';
  static solo = false;
  static format = (v) => `${v.toFixed(0)} ms`;
  static WIN = 3;
  static MOVE = 0.05;
  init() {
    this.points = [0, 0];
    this.times = [];
    this.each((p) => { p.still = new Still(1, 0.015); p.big = '–'; p.unit = 'ms'; });
  }
  begin(f) { this.arm(f); }
  arm(f) { this.phase = 'settle'; this.status = 'Hold still'; this.since = f.t; this.each((p) => { p.still.reset(); p.time = null; p.note = ''; }); }
  point(i, f, why) {
    if (i !== null) this.points[i]++;
    this.phase = 'pause'; this.since = f.t; this.status = why;
  }
  step(f) {
    if (this.phase === 'settle') {
      this.each((p, i) => { p.ready = p.still.push(f.t, f.b[i]) !== null; p.note = p.ready ? 'Ready' : 'Hold still'; });
      if (this.every((p) => p.ready)) {
        this.phase = 'wait';
        this.goAt = f.t + 1.5 + this.rng() * 3;
        this.each((p, i) => { p.anchor = f.b[i].p; p.big = '–'; p.note = ''; });
        this.status = 'Wait for it';
      }
    } else if (this.phase === 'wait') {
      const early = [0, 1].filter((i) => f.b[i].ok && dist(f.b[i].p, this.players[i].anchor) > QuickDraw.MOVE);
      if (early.length) {
        early.forEach((i) => { this.players[i].note = 'Too soon'; });
        this.point(early.length === 2 ? null : 1 - early[0], f, 'False start');
      } else if (f.t >= this.goAt) {
        this.phase = 'go'; this.go = f.t; this.status = 'Go';
        this.each((p, i) => { p.anchor = f.b[i].ok ? f.b[i].p : p.anchor; p.d = 0; p.t = f.t; });
      }
    } else if (this.phase === 'go') {
      this.each((p, i) => {
        if (p.time !== null || !f.b[i].ok) return;
        const d = dist(f.b[i].p, p.anchor);
        if (d > QuickDraw.MOVE) {
          // Interpolate the crossing, for better than one-frame resolution.
          const k = (QuickDraw.MOVE - p.d) / (d - p.d);
          p.time = (p.t + (f.t - p.t) * k - this.go) * 1000;
          p.big = p.time.toFixed(0);
          this.times.push(p.time);
        }
        p.d = d; p.t = f.t;
      });
      const [a, b] = this.players.map((p) => p.time ?? Infinity);
      if ((a < Infinity && b < Infinity) || f.t - this.go > 1.5) {
        if (a === b) this.point(null, f, a === Infinity ? 'Nobody moved' : 'Dead heat');
        else {
          const gap = Math.abs(a - b);
          this.point(a < b ? 0 : 1, f, gap < Infinity ? `By ${gap.toFixed(1)} ms` : 'Only one of you moved');
        }
      }
    } else if (f.t - this.since > 2.2) {
      if (Math.max(...this.points) >= QuickDraw.WIN) {
        this.scores = [...this.points];
        this.each((p, i) => { p.big = String(this.points[i]); p.unit = this.points[i] === 1 ? 'point' : 'points'; p.note = ''; });
        this.done = true;
      } else this.arm(f);
    }
  }
  static recordLower = true;
  record() { return this.times.length ? Math.min(...this.times) : null; }
}

// ---------------------------------------------------------------------------------------

export class Shadow extends Game {
  static id = 'shadow';
  static title = 'Shadow';
  static rule = 'One leads, the other copies every move.';
  static how = 'Stand side by side, facing the same way. The leader has 12 seconds to shake off the follower and must cover at least 3 metres. Then you swap.';
  static solo = false;
  static lower = true;
  static format = (v) => `${v.toFixed(1)} mm`;
  static LIMIT = 12;
  static PATH = 3;
  init() { this.round = 0; this.phase = 'rest'; this.each((p) => { p.unit = 'mm'; p.trail = []; }); }
  begin(f) { this.rest(f); }
  rest(f) { this.phase = 'rest'; this.since = f.t; this.each((p) => { p.trail = []; }); }
  step(f) {
    const lead = this.players[this.round], follow = this.players[1 - this.round];
    const [L, F] = [f.b[this.round], f.b[1 - this.round]];
    if (this.phase === 'rest') {
      this.clock = null;
      this.status = `${Math.max(1, Math.ceil(3 - (f.t - this.since)))}`;
      lead.note = 'You lead'; follow.note = 'You follow';
      if (f.t - this.since >= 3 && L.ok && F.ok) {
        this.phase = 'play'; this.t0 = f.t; this.home = [L.p, F.p]; this.path = 0; this.last = L.p; this.sum = 0; this.n = 0;
        this.status = 'Move';
      }
      return;
    }
    const over = this.elapsed(f, Shadow.LIMIT) >= 1;
    if (L.ok && F.ok) {
      const l = sub(L.p, this.home[0]), g = sub(F.p, this.home[1]);
      lead.trail.push(l); follow.trail.push(g);
      // Count movement in 2 cm steps so that tremor does not add up to distance.
      if (dist(L.p, this.last) > 0.02) { this.path += dist(L.p, this.last); this.last = L.p; }
      this.sum += dist(l, g); this.n++;
      follow.big = ((this.sum / this.n) * 1000).toFixed(1);
      lead.note = `You lead. ${this.path.toFixed(1)} m covered`;
    }
    if (!over) return;
    const i = 1 - this.round;
    if (this.path < Shadow.PATH) { this.scores[i] = 0; follow.big = '0.0'; follow.note = 'Leader moved too little. Free round'; }
    else { this.scores[i] = (this.sum / this.n) * 1000; follow.note = 'Average distance off'; this.real = Math.min(this.real ?? Infinity, this.scores[i]); }
    if (this.round) { lead.note = this.kept; this.status = ''; this.done = true; }
    else { this.kept = follow.note; this.round = 1; this.rest(f); }
  }
  record() { return this.real ?? null; }
}

// ---------------------------------------------------------------------------------------

export class Gap extends Game {
  static id = 'gap';
  static title = 'Mind the Gap';
  static rule = 'Set them an exact distance apart, by eye.';
  static how = 'Take turns, two each. Place both objects on the floor so their centres are the target distance apart, then let go. No rulers.';
  static solo = false;
  static lower = true;
  static format = (v) => `${v.toFixed(1)} mm off`;
  static TURNS = 4;
  static LIMIT = 45;
  static MISS = 500;
  init() { this.turns = []; this.each((p) => { p.unit = 'mm off'; p.total = 0; }); }
  begin(f) { this.next(f); }
  next(f) {
    this.phase = 'place';
    this.t0 = f.t;
    this.turn = this.turns.length % 2;
    this.target = 300 + Math.floor(this.rng() * 121) * 10;
    this.moved = false;
    this.from = f.b.map((b) => b.p);
    this.stills = [new Still(1.2, 0.002), new Still(1.2, 0.002)];
    this.players[this.turn].note = 'Your turn';
    this.players[1 - this.turn].note = '';
  }
  step(f) {
    if (this.phase === 'show') {
      if (f.t - this.since < 3.5) return;
      if (this.turns.length < Gap.TURNS) return this.next(f);
      this.each((p, i) => { this.scores[i] = p.total / 2; p.big = this.scores[i].toFixed(1); p.note = 'Average miss'; });
      this.done = true;
      return;
    }
    const over = this.elapsed(f, Gap.LIMIT) >= 1;
    this.status = `Turn ${this.turns.length + 1} of ${Gap.TURNS}`;
    this.moved ||= f.b.some((b, i) => b.ok && dist(b.p, this.from[i]) > 0.05);
    const at = this.stills.map((s, i) => s.push(f.t, f.b[i]));
    const ready = this.moved && at[0] && at[1];
    if (!ready && !over) return;
    const actual = ready ? dist(at[0], at[1]) * 1000 : null;
    const miss = ready ? Math.min(Gap.MISS, Math.abs(actual - this.target)) : Gap.MISS;
    this.turns.push({ player: this.turn, target: this.target, actual, miss });
    const p = this.players[this.turn];
    p.total += miss;
    p.big = miss.toFixed(1);
    p.note = ready ? (actual < this.target ? 'Too close' : 'Too far apart') : 'Out of time';
    this.phase = 'show'; this.since = f.t; this.clock = null;
  }
  record() { const m = this.turns.filter((t) => t.actual !== null).map((t) => t.miss); return m.length ? Math.min(...m) : null; }
}

export const GAMES = [Spin, TenFeet, PutItBack, Freeze, Circle, QuickDraw, Shadow, Gap];
