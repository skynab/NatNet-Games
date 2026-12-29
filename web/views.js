// One drawing function per game. They read game state and never change it.
import { FT, TenFeet, Gap } from './games.js';

export const COLOR = ['', ''];   // filled in by style()
const TEXT = '#e7e9eb', BG = '#0d0f11';
let LINE, DIM, weight = 1;

// Appearance settings. Lines and greys match the custom properties in style.css.
export function style({ colors, projector }) {
  COLOR.splice(0, 2, ...colors);
  LINE = projector ? '#4a525a' : '#262b30';
  DIM = projector ? '#b4bcc3' : '#89929a';
  weight = projector ? 1.8 : 1;
}
const TAU = Math.PI * 2;

// Sizes a canvas to its box, at device resolution, and clears it.
export function prepare(canvas) {
  const k = devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * k) || canvas.height !== Math.round(h * k)) {
    canvas.width = Math.round(w * k); canvas.height = Math.round(h * k);
  }
  const g = canvas.getContext('2d');
  g.setTransform(k, 0, 0, k, 0, 0);
  g.clearRect(0, 0, w, h);
  g.lineCap = g.lineJoin = 'round';
  return { g, w, h };
}

function line(g, pts, color, width = 1) {
  if (pts.length < 2) return;
  g.beginPath();
  pts.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])));
  g.strokeStyle = color; g.lineWidth = width * weight; g.stroke();
}
function ring(g, x, y, r, color, width = 1, from = 0, to = TAU) {
  g.beginPath(); g.arc(x, y, Math.max(0, r), from, to); g.strokeStyle = color; g.lineWidth = width * weight; g.stroke();
}
function dot(g, x, y, r, color) { g.beginPath(); g.arc(x, y, r, 0, TAU); g.fillStyle = color; g.fill(); }
export function text(g, s, x, y, size, color = DIM, align = 'center', bold = 400) {
  g.font = `${bold} ${size}px "Avenir Next", "Segoe UI", system-ui, sans-serif`;
  g.textAlign = align; g.textBaseline = 'middle'; g.fillStyle = color; g.fillText(s, x, y);
}

// Lays out one round field per active player.
function fields(game, w, h, draw) {
  const both = game.active[0] && game.active[1];
  const r = Math.min(both ? w * 0.21 : w * 0.4, h * 0.43);
  game.each((p, i) => draw(p, i, both ? w * (i ? 0.75 : 0.25) : w / 2, h / 2, r));
}

const VIEWS = {
  spin(g, w, h, game) {
    fields(game, w, h, (p, i, x, y, r) => {
      ring(g, x, y, r, LINE);
      const a = p.turns * TAU - TAU / 4;
      ring(g, x, y, r, COLOR[i], 5, -TAU / 4, -TAU / 4 + (p.turns % 1) * TAU);
      line(g, [[x + Math.cos(a) * r * 0.82, y + Math.sin(a) * r * 0.82], [x + Math.cos(a) * r, y + Math.sin(a) * r]], TEXT, 3);
      // One tick inside the dial per completed turn, ten to a spoke.
      for (let n = 0; n < Math.floor(p.turns); n++) {
        const t = (Math.floor(n / 10) / 12) * TAU - TAU / 4, d = r * (0.12 + (n % 10) * 0.058);
        dot(g, x + Math.cos(t) * d, y + Math.sin(t) * d, 2.5, COLOR[i]);
      }
    });
  },

  tenfeet(g, w, h, game) {
    // Side view with both players sharing one floor, everyone released at zero.
    const paths = [];
    game.each((p, i) => {
      p.throws.forEach((t, n) => paths.push({ ...t, color: COLOR[i], faint: n < p.throws.length - 1 || p.state === 'flight' }));
      if (p.state === 'flight' && p.path.length > 1) paths.push({ path: p.path, from: p.from, color: COLOR[i], live: true });
    });
    let far = 14 * FT, high = 0.5;
    for (const q of paths) {
      q.floor = Math.min(q.from[1] - 0.6, ...q.path.map((v) => v[1]));
      far = Math.max(far, (q.distance ?? 0) + FT);
      high = Math.max(high, ...q.path.map((v) => v[1] - q.floor));
    }
    const left = 24, base = h - 40, k = (w - left - 24) / far, ky = Math.min(k, (base - 34) / high);
    const goal = left + TenFeet.TARGET * k;
    line(g, [[left, base], [w - 24, base]], LINE);
    for (let ft = 0; ft * FT < far; ft++) {
      const x = left + ft * FT * k;
      line(g, [[x, base], [x, base + (ft % 5 ? 6 : 12)]], DIM);
      if (ft % 5 === 0) text(g, `${ft} ft`, x, base + 26, 14, ft === 10 ? TEXT : DIM, ft ? 'center' : 'left');
    }
    line(g, [[goal, 20], [goal, base + 12]], TEXT, 1.5);
    for (const q of paths) {
      g.globalAlpha = q.faint ? 0.3 : 1;
      const pts = q.path.map((v) => [left + Math.hypot(v[0] - q.from[0], v[2] - q.from[2]) * k, base - (v[1] - q.floor) * ky]);
      line(g, pts, q.color, q.faint ? 1.5 : 2.5);
      dot(g, ...pts.at(-1), q.live ? 7 : 5, q.color);
    }
    g.globalAlpha = 1;
  },

  putback(g, w, h, game) {
    // Logarithmic rings, so 0.1 mm and 10 cm both have somewhere to be.
    const mm = [0.1, 1, 10, 100], scale = (d) => Math.max(0, (Math.log10(Math.max(d, 0.01)) + 2) / 4);
    fields(game, w, h, (p, i, x, y, r) => {
      mm.forEach((m) => {
        ring(g, x, y, r * scale(m), LINE);
        text(g, m < 100 ? `${m} mm` : '10 cm', x, y - r * scale(m) - 9, 12);
      });
      if (p.state === 'place') ring(g, x, y, r * 1.06, COLOR[i], 3, -TAU / 4, -TAU / 4 + p.still.progress * TAU);
      else dot(g, x, y, 3, TEXT);
      if (p.off) {
        const d = Math.hypot(p.off[0], p.off[2]) || 1e-9, s = (r * scale(d * 1000)) / d;
        line(g, [[x, y], [x + p.off[0] * s, y + p.off[2] * s]], COLOR[i], 1.5);
        dot(g, x + p.off[0] * s, y + p.off[2] * s, 8, COLOR[i]);
      }
    });
  },

  freeze(g, w, h, game) {
    fields(game, w, h, (p, i, x, y, r) => {
      // Zoom to fit, in whole steps so the scale does not swim.
      const spread = Math.max(0, ...p.trail.map((q) => Math.hypot(q[0] - p.mean[0], q[1] - p.mean[1]))) * 1000;
      const full = [1, 2, 5, 10, 20, 50, 100, 500].find((v) => v >= spread) ?? 2000;
      ring(g, x, y, r, LINE); ring(g, x, y, r / 2, LINE);
      text(g, `${full} mm`, x, y - r - 10, 12); text(g, `${full / 2} mm`, x, y - r / 2 - 10, 12);
      const k = (r * 1000) / full;
      line(g, p.trail.map((q) => [x + (q[0] - p.mean[0]) * k, y - (q[1] - p.mean[1]) * k]), COLOR[i], 1.5);
      const last = p.trail.at(-1);
      if (last) dot(g, x + (last[0] - p.mean[0]) * k, y - (last[1] - p.mean[1]) * k, 4, TEXT);
    });
  },

  circle(g, w, h, game) {
    fields(game, w, h, (p, i, x, y, r) => {
      if (p.fit) {
        const k = (r * 0.92) / p.fit.r;
        ring(g, x, y, r * 0.92, DIM);
        line(g, p.fit.points.map((q) => [x + q[0] * k, y - q[1] * k]), COLOR[i], 3);
        return;
      }
      if (p.line.length < 2) { dot(g, x, y, 5, COLOR[i]); return; }
      // Until the plane is known, draw against the two axes the line covers most.
      const lo = [0, 1, 2].map((a) => Math.min(...p.line.map((q) => q[a]))), hi = [0, 1, 2].map((a) => Math.max(...p.line.map((q) => q[a])));
      const thin = [0, 1, 2].reduce((a, b) => (hi[b] - lo[b] < hi[a] - lo[a] ? b : a));
      const [u, v] = [[2, 1], [0, 2], [0, 1]][thin], flip = v === 2 ? 1 : -1;
      const k = (r * 1.7) / Math.max(0.5, hi[u] - lo[u], hi[v] - lo[v]);
      const at = (q) => [x + (q[u] - (lo[u] + hi[u]) / 2) * k, y + flip * (q[v] - (lo[v] + hi[v]) / 2) * k];
      line(g, p.line.map(at), COLOR[i], 3);
      ring(g, ...at(p.line[0]), 8, DIM);
    });
  },

  quickdraw(g, w, h, game) {
    const r = Math.min(w * 0.18, h * 0.36), x = w / 2, y = h / 2;
    if (game.phase === 'go') dot(g, x, y, r, TEXT); else ring(g, x, y, r, game.phase === 'wait' ? DIM : LINE, 2);
    game.each((p, i) => {
      for (let n = 0; n < 3; n++) {
        const px = x + (i ? 1 : -1) * (r + 50 + n * 34);
        if (n < game.points[i]) dot(g, px, y, 9, COLOR[i]); else ring(g, px, y, 9, LINE, 2);
      }
    });
  },

  shadow(g, w, h, game) {
    const x = w / 2, y = h / 2, r = Math.min(w * 0.4, h * 0.46);
    const all = game.players.flatMap((p) => p.trail);
    const reach = Math.max(0.6, ...all.map((q) => Math.max(Math.abs(q[0]) * (h / w), Math.abs(q[2]))));
    const k = (h * 0.44) / reach;
    line(g, [[x - 8, y], [x + 8, y]], DIM); line(g, [[x, y - 8], [x, y + 8]], DIM);
    const ends = game.players.map((p) => p.trail.at(-1)).map((q) => q && [x + q[0] * k, y + q[2] * k]);
    // The leader leaves a wide track; the follower draws a thin line that should stay on it.
    for (const i of [game.round, 1 - game.round]) {
      const lead = i === game.round;
      g.globalAlpha = lead ? 0.3 : 0.9;
      line(g, game.players[i].trail.slice(-360).map((q) => [x + q[0] * k, y + q[2] * k]), COLOR[i], lead ? 16 / weight : 2);
    }
    g.globalAlpha = 1;
    if (ends[0] && ends[1]) { line(g, ends, TEXT, 1.5); ends.forEach((e, i) => dot(g, ...e, 9, COLOR[i])); }
    else ring(g, x, y, r * 0.5, LINE);
  },

  gap(g, w, h, game) {
    const x = w / 2, k = (w * 0.8) / 2000, last = game.turns.at(-1);
    const show = game.phase === 'show', target = show ? last.target : game.target;
    text(g, `${target} mm`, x, h * 0.36, Math.min(w * 0.13, h * 0.36), TEXT, 'center', 200);
    const bar = (mm, y, color) => {
      const a = x - (target * k) / 2, b = a + mm * k;
      line(g, [[a, y], [b, y]], color, 2);
      dot(g, a, y, 7, color); dot(g, b, y, 7, color);
    };
    if (show) {
      bar(target, h * 0.68, DIM);
      if (last.actual !== null) {
        bar(last.actual, h * 0.82, COLOR[last.player]);
        text(g, `${last.actual.toFixed(1)} mm`, x, h * 0.93, 18, TEXT);
      }
    } else if (game.moved && game.stills) {
      const done = Math.min(...game.stills.map((s) => s.progress));
      line(g, [[x - 120, h * 0.7], [x + 120, h * 0.7]], LINE, 3);
      if (done > 0.15) line(g, [[x - 120, h * 0.7], [x - 120 + 240 * done, h * 0.7]], COLOR[game.turn], 3);
    }
    for (let n = 0; n < Gap.TURNS; n++) {
      const px = x + (n - (Gap.TURNS - 1) / 2) * 24;
      if (n < game.turns.length) dot(g, px, h * 0.08, 5, COLOR[n % 2]); else ring(g, px, h * 0.08, 5, COLOR[n % 2]);
    }
  },
};
export const drawGame = (g, w, h, game) => VIEWS[game.constructor.id](g, w, h, game);

// Menu: both objects from above on a 1 m grid.
let reach = 2;
export function drawPlan({ g, w, h }, bodies) {
  const live = bodies.filter((b) => b.ok);
  const half = Math.min(w, h) / 2;
  const want = Math.max(1.5, ...live.map((b) => Math.max(Math.abs(b.p[0]) * (half / (w / 2)), Math.abs(b.p[2]) * (half / (h / 2))) * 1.2));
  reach += (want - reach) * 0.08;
  const k = half / reach, x = w / 2, y = h / 2;
  g.globalAlpha = 0.7;
  for (let m = 0; m * k < Math.max(w, h) / 2; m++) for (const s of m ? [-1, 1] : [1]) {
    line(g, [[x + s * m * k, 0], [x + s * m * k, h]], LINE); line(g, [[0, y + s * m * k], [w, y + s * m * k]], LINE);
  }
  g.globalAlpha = 1;
  if (live.length === 2) {
    const [a, b] = live.map((v) => [x + v.p[0] * k, y + v.p[2] * k]);
    line(g, [a, b], DIM);
    const d = Math.hypot(...[0, 1, 2].map((n) => live[0].p[n] - live[1].p[n]));
    const label = `${(d * 1000).toFixed(1)} mm`, mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
    g.fillStyle = BG; g.fillRect(mx - 54, my - 13, 108, 26);
    text(g, label, mx, my, 16, TEXT);
  }
  bodies.forEach((b, i) => {
    if (!b.ok) return;
    const px = x + b.p[0] * k, py = y + b.p[2] * k, [qx, qy, qz, qw] = b.q;
    // Heading: where the object's own x axis points on the floor
    const hx = 1 - 2 * (qy * qy + qz * qz), hz = 2 * (qx * qz - qw * qy);
    line(g, [[px, py], [px + hx * 24, py + hz * 24]], COLOR[i], 2);
    dot(g, px, py, 9, COLOR[i]);
  });
  if (!live.length) { g.fillStyle = BG; g.fillRect(x - 110, y - 16, 220, 32); text(g, 'No objects tracked', x, y, 16); }
}
