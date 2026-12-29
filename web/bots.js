// Simulator only: two so-so players who can play every game.
// Each returns a command for body i: { pos }, { spin } or { throw }.
// t is seconds since play began, negative during the countdown. m is scratch memory.
const vary = (x) => (Math.random() - 0.5) * 2 * x;
const base = (i) => [i ? 0.6 : -0.6, 1.1, 0];

export const BOTS = {
  spin: (game, i, t) => ({ pos: base(i), spin: t > 0 ? (12 + i * 1.2) + 4 * Math.sin(t * 0.9 + i * 2) : 0 }),
  freeze: (game, i) => ({ pos: base(i) }),
  tenfeet(game, i, t, m) {
    const p = game.players[i], start = [-1.5, 1.2, i ? 0.8 : -0.8];
    if (t < 0) return { pos: start };
    const n = p.throws.length;
    if (n !== m.n) { m.n = n; m.at = t + (n ? 1.2 : 0); m.thrown = false; }
    if (m.thrown || t < m.at) return {};
    if (t < m.at + 1.4 + i * 0.7) return { pos: start };
    m.thrown = true;
    return { throw: [2.8 + vary(0.35), 2.5, vary(0.15)] };
  },
  putback(game, i, t, m) {
    const p = game.players[i], home = [i ? 0.6 : -0.6, 0.05, 0];
    if (p.state !== m.state) { m.state = p.state; m.at = t; }
    if (p.state === 'carry' || (p.state === 'return' && t - m.at < 1.5 + i)) return { pos: [home[0], 1, 0.8] };
    if (p.state !== 'return') return p.state === 'place' ? { pos: home } : {};
    m.miss ??= [vary(0.012), vary(0.012)];
    return { pos: [home[0] + m.miss[0], 0.05, m.miss[1]] };
  },
  circle(game, i, t, m) {
    m.wobble ??= 0.01 + Math.random() * 0.05;
    const a = Math.min(Math.max(0, t - 0.8 - i * 0.5) * (2.2 - i * 0.3), Math.PI * 2 + 0.3);
    const r = 0.32 * (1 + m.wobble * Math.sin(a * 3 + i));
    return { pos: [base(i)[0] + r * Math.cos(a), 1.2 + r * Math.sin(a), 0.03 * Math.sin(a * 2)] };
  },
  quickdraw(game, i, t, m) {
    if (game.phase !== 'go' && game.phase !== 'pause') { m.at = null; return { pos: base(i) }; }
    m.at ??= t + 0.16 + Math.random() * 0.08;
    return t > m.at ? { pos: [base(i)[0], 1.45, 0] } : {};
  },
  shadow(game, i, t, m) {
    if (game.phase !== 'play') { m.t = null; return { pos: base(i) }; }
    m.t ??= t;
    const s = Math.max(0, t - m.t - (i === game.round ? 0 : 0.14 + i * 0.03)), k = Math.min(1, s);
    const b = base(i);
    return { pos: [b[0] + k * 0.45 * Math.sin(s * 1.9), b[1] + k * 0.15 * Math.sin(s * 2.7), k * 0.4 * Math.sin(s * 1.3 + 0.6)] };
  },
  gap(game, i, t, m) {
    if (game.phase !== 'place' || t < 0) return { pos: base(i) };
    if (m.turn !== game.turns.length) { m.turn = game.turns.length; m.at = t; m.miss = vary(0.04); }
    if (t - m.at < 1.5) return { pos: base(i) };
    return { pos: [(i ? 0.5 : -0.5) * (game.target / 1000 + m.miss), 0.05, 0] };
  },
};
