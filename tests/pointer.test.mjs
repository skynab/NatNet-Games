import test from 'node:test';
import assert from 'node:assert/strict';
import { area, locate, Corners, Dwell } from '../web/pointer.js';

const close = (a, b) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-9, `${a} is not ${b}`));

test('the area works facing any direction and ignores depth', () => {
  for (const turn of [0, 1, 2.5, -2]) {
    const r = [Math.cos(turn), 0, Math.sin(turn)], out = [-r[2], 0, r[0]];
    const at = (u, v, depth = 0) => [1 + r[0] * u * 0.8 + out[0] * depth, 1.6 - v * 0.5, 2 + r[2] * u * 0.8 + out[2] * depth];
    const a = area(at(0, 0), at(1, 1));
    close(locate(a, at(0.5, 0.25, 0.7)), [0.5, 0.25]);
    close(locate(a, at(1.1, -0.1)), [1, 0]);
    assert.equal(locate(a, at(1.4, 0.5)), null);
  }
});

test('corners that are too close or the wrong way up are refused', () => {
  assert.equal(area([0, 1, 0], [0.05, 0.5, 0]), null);
  assert.equal(area([0, 1, 0], [0.5, 1.4, 0]), null);
});

test('corners need a move and then stillness', () => {
  const c = new Corners();
  let t = 0;
  const hold = (p, s) => { for (const end = t + s; t < end; t += 0.01) c.push(t, { p, ok: true }); };
  hold([0, 0, 0], 5);
  assert.equal(c.points.length, 0);
  hold([0, 1.5, 0], 1.5);
  assert.equal(c.points.length, 1);
  hold([0, 1.5, 0], 5);
  assert.equal(c.points.length, 1);
  hold([0.6, 1.1, 0], 1.5);
  close(c.points[1], [0.6, 1.1, 0]);
});

test('dwell fires once, needs a steady target, and ignores a resting object', () => {
  const d = new Dwell(1.5);
  let t = 0;
  const run = (p, target, s) => { let n = 0; for (const end = t + s; t < end; t += 0.01) if (d.update(t, p, target)) n++; return n; };
  assert.equal(run([0, 1, 0], 'a', 10), 0);          // never moved
  assert.equal(run([0.2, 1, 0], 'a', 1.4), 0);
  assert.equal(run([0.2, 1, 0], 'b', 1.4), 0);       // switching starts over
  assert.equal(run([0.2, 1, 0], 'b', 10), 1);        // once, not repeatedly
  assert.equal(run([0.4, 1, 0], 'b', 1), 0);
  run(null, 'b', 0.05);                              // lost tracking starts over
  assert.equal(run([0.4, 1, 0], 'b', 1), 0);
  assert.equal(run([0.4, 1, 0], null, 5), 0);
});
