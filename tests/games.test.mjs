// node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { Spin, TenFeet, PutItBack, Freeze, Circle, QuickDraw, Shadow, Gap, fitCircle, FT } from '../web/games.js';

const HZ = 120;
const near = (a, b, tol, what = '') => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} is not within ${tol} of ${b}`);
const Q = [0, 0, 0, 1];
const yaw = (a) => [0, Math.sin(a / 2), 0, Math.cos(a / 2)];
const at = (p, q = Q, ok = true) => ({ p, q, ok });
const away = at([5, 1, 5]);
// Repeatable noise with a 0.05 mm spread, about what a mocap volume gives.
let seed = 1;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const fuzz = (p, s = 0.00005) => p.map((v) => v + (rnd() + rnd() + rnd() - 1.5) * 2 * s);

function run(game, bodies, max = 120) {
  const frame = (n) => ({ t: 100 + n / HZ, b: bodies(n / HZ, game) });
  game.start(frame(0));
  for (let n = 0; n < max * HZ && !game.done; n++) game.step(frame(n));
  assert.ok(game.done, 'game never finished');
  return game;
}

test('spin counts net turns; shaking earns nothing; dropouts are not credited', () => {
  let g = run(new Spin(), (t) => [at([0, 1, 0], yaw(t * 2 * Math.PI * 3)), at([1, 1, 0], yaw(Math.sin(t * 30)))]);
  near(g.scores[0], 45, 0.05);
  assert.ok(g.scores[1] < 0.35);
  assert.equal(g.winner(), 0);
  g = run(new Spin({ active: [true, false] }), (t) => [at([0, 1, 0], yaw(t * 2 * Math.PI), t < 5 || t > 10), away]);
  near(g.scores[0], 10, 0.05);
  assert.equal(g.winner(), null);
});

test('spin works about a tilted axis and backwards', () => {
  const tilt = (a) => [Math.sin(a / 2) * 0.6, 0, Math.sin(a / 2) * 0.8, Math.cos(a / 2)];
  const g = run(new Spin(), (t) => [at([0, 1, 0], tilt(-t * 20)), at([0, 1, 0], tilt(t * 10))]);
  near(g.scores[0], (15 * 20) / (2 * Math.PI), 0.05);
});

// Hold 1 s, swing the arm for 0.3 s, fly, stop dead, wait, walk back. Repeats every 5 s.
function thrower(ranges) {
  return (t) => {
    const k = Math.min(ranges.length - 1, Math.floor(t / 5));
    const range = ranges[k], T = 0.8, vx = range / T, h = 1.2, vy = (4.905 * T * T - h + 0.05) / T;
    let s = t - k * 5;
    if (s < 1) return fuzz([-vx * 0.15, h - vy * 0.15, 0]);
    s -= 1.3;
    if (s < 0) { const u = (s + 0.3) / 0.3; return fuzz([vx * 0.15 * (u * u - 1), h + vy * 0.15 * (u * u - 1), 0]); }
    if (s < T) return fuzz([vx * s, h + vy * s - 4.905 * s * s, 0]);
    if (s < 2.5) return fuzz([range, 0.05, 0]);
    const u = Math.min(1, (s - 2.5) / 1.1);
    return fuzz([range + (-vx * 0.15 - range) * u, 0.05 + (h - vy * 0.15 - 0.05) * u, 0]);
  };
}

test('ten feet measures from release to rest', () => {
  const a = thrower([9 * FT, 10.1 * FT, 12 * FT]), b = thrower([8 * FT, 9 * FT, 11 * FT]);
  const g = run(new TenFeet(), (t) => [at(a(t)), at(b(t))]);
  assert.equal(g.players[0].throws.length, 3);
  near(g.players[0].throws[0].distance / FT, 9, 0.05);
  near(g.scores[0] / FT, 0.1, 0.05);
  near(g.players[1].throws[2].distance / FT, 11, 0.05);
  assert.equal(g.winner(), 0);
});

test('ten feet ignores carrying, setting down and tossing in place', () => {
  const g = new TenFeet({ active: [true, false] });
  g.start({ t: 0, b: [at([0, 1, 0]), away] });
  for (let n = 0; n < 20 * HZ; n++) {
    const t = n / HZ, s = t % 4;
    const p = t < 12 ? [1.5 * (1 - Math.cos(t * 2)), 0.6 + 0.5 * Math.cos(t * 3), 0]
      : [0, s > 1 && s < 1.6 ? 1 + 2.943 * (s - 1) - 4.905 * (s - 1) ** 2 : 1, 0];
    g.step({ t, b: [at(fuzz(p)), away] });
  }
  assert.equal(g.players[0].throws.length, 0);
});

const placer = (off, lift = 1) => (t) => {
  const home = [0, 0.05, 0];
  if (t < 2) return fuzz(home);
  if (t < 5) { const u = Math.sin(((t - 2) / 3) * Math.PI); return fuzz([u * lift + off[0] * (t - 2) / 3, 0.05 + u * 0.8, off[2] * (t - 2) / 3]); }
  return fuzz([home[0] + off[0], home[1], home[2] + off[2]]);
};

test('put it back measures sub-millimetre placement, and needs a real trip', () => {
  const a = placer([0.0003, 0, 0.0004]), b = placer([0.006, 0, 0.008]);
  let g = run(new PutItBack(), (t) => [at(a(t)), at(b(t))]);
  near(g.scores[0], 0.5, 0.05);
  near(g.scores[1], 10, 0.05);
  assert.equal(g.winner(), 0);
  const lazy = () => fuzz([0, 0.05, 0]);
  g = run(new PutItBack({ active: [true, false] }), (t) => [at(lazy(t)), away]);
  assert.equal(g.scores[0], null);
});

test('freeze scores rms drift, and voids an object left on the floor', () => {
  const g = run(new Freeze(), (t) => [at([0.001 * Math.SQRT2 * Math.sin(t * 2 * Math.PI), 1, 0]), at(fuzz([0, 0.05, 0]))]);
  near(g.scores[0], 1, 0.01);
  assert.equal(g.scores[1], null);
  assert.equal(g.winner(), 0);
});

test('circle fit recovers the radius in any plane', () => {
  const pts = Array.from({ length: 400 }, (_, i) => {
    const a = (i / 400) * 2 * Math.PI;
    return [2 + 0.3 * Math.cos(a) * 0.6, 1 + 0.3 * Math.sin(a), 0.3 * Math.cos(a) * 0.8];
  });
  const f = fitCircle(pts);
  near(f.r, 0.3, 1e-4); near(f.rms, 0, 1e-4);
});

test('circle rates a true circle above an oval, and a line gets nothing', () => {
  const loop = (rx, ry) => (t) => { const a = Math.min(Math.max(t - 1, 0) * 2.5, 2 * Math.PI * 1.05); return at(fuzz([rx * Math.cos(a), 1 + ry * Math.sin(a), 0])); };
  const good = loop(0.3, 0.3), oval = loop(0.3, 0.24);
  let g = run(new Circle(), (t) => [good(t), oval(t)]);
  assert.ok(g.scores[0] > 99, `circle ${g.scores[0]}`);
  assert.ok(g.scores[1] > 80 && g.scores[1] < 96, `oval ${g.scores[1]}`);
  g = run(new Circle({ active: [true, false] }), (t) => [at([0.3 * Math.min(1, t / 3), 1, 0]), away]);
  assert.equal(g.scores[0], null);
});

test('quick draw times both players from the light', () => {
  // Constant speed of 2 m/s after the delay, so 5 cm takes another 25 ms.
  const mover = (delay) => (t, g, x) => { const s = g.phase === 'go' ? 100 + t - g.go - delay : 0; return at([x, 1 + Math.max(0, s) * 2, 0]); };
  const a = mover(0.2), b = mover(0.21);
  const g = run(new QuickDraw({ rng: () => 0.5 }), (t, game) => [a(t, game, 0), b(t, game, 1)]);
  assert.deepEqual(g.points, [3, 0]);
  near(g.record(), 225, 0.5);
  near(g.times[1] - g.times[0], 10, 0.5);
  assert.equal(g.winner(), 0);
});

test('quick draw punishes a false start', () => {
  const g = run(new QuickDraw(), (t, game) => [at([0, 1 + (game.phase === 'wait' || game.phase === 'pause' ? 0.1 : 0), 0]), at([1, 1, 0])]);
  assert.deepEqual(g.points, [0, 3]);
});

test('shadow averages the offset, and a lazy leader gives the round away', () => {
  const path = (t) => [Math.sin(t * 2) * 0.5, 1 + Math.sin(t * 3) * 0.2, 0];
  const g = run(new Shadow(), (t) => {
    const p = path(t);
    // Second round begins 15 s in; body 1 leads then but hardly moves.
    return t < 15.5 ? [at(p), at([p[0] + 1 + (t > 3 ? 0.02 : 0), p[1], p[2]])] : [at([0, 1, 0]), at([1, 1, 0])];
  });
  near(g.scores[1], 20, 0.5);
  assert.equal(g.scores[0], 0);
  assert.equal(g.record(), g.scores[1]);
});

test('gap measures centre to centre and only locks a fresh placement', () => {
  const g = run(new Gap({ rng: () => 0.5 }), (t, game) => {
    // Both held in the air for 3 s, then placed: player 1 misses by 2 mm, player 2 by 5 mm.
    const s = 100 + t - (game.t0 ?? 100);
    if (game.phase === 'place' && s < 3) return [at([0, 0.5, 0]), at([Math.sin(s) + 0.1, 0.5, 0])];
    const miss = game.turn === 0 ? 2 : 5;
    return [at(fuzz([0, 0.05, 0])), at(fuzz([(game.target + miss) / 1000, 0.05, 0]))];
  });
  assert.equal(g.turns.length, 4);
  near(g.scores[0], 2, 0.05);
  near(g.scores[1], 5, 0.05);
  assert.equal(g.winner(), 0);
  near(g.record(), 2, 0.05);
});
