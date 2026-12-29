import { GAMES } from './games.js';
import { drawGame, drawPlan, prepare, style, text, COLOR } from './views.js';
import { BOTS } from './bots.js';
import { area, locate, Corners, Dwell } from './pointer.js';

const $ = (s, el = document) => el.querySelector(s);
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(`natnet.${k}`)); } catch { return null; } },
  remove(k) { try { localStorage.removeItem(`natnet.${k}`); } catch { /* private window */ } },
  set(k, v) { try { localStorage.setItem(`natnet.${k}`, JSON.stringify(v)); } catch { /* private window */ } },
};
const set = (el, s) => { if (el.textContent !== s) el.textContent = s; };

const prefs = { colors: ['#f0a860', '#74b9e6'], projector: false, countdown: 3, pointer: null, best: true, ...store.get('prefs') };

const nobody = () => ({ p: [0, 0, 0], q: [0, 0, 0, 1], ok: false });
let source = { names: {} };          // connection status from play.py
let ids = [null, null];              // streaming id of each player's rigid body
let seen = [];                       // ids in the latest frame
let frame = { t: 0, b: [nobody(), nobody()] };
let rawT = null, arrived = 0;
let arrivals = 0, rate = 0;           // frames since the last tally, and per second

let Current = null, game = null, stage = 'menu';   // menu, intro, count, play, result
let countFrom = 0, playFrom = 0;

// --- Stream ------------------------------------------------------------------------------

const stream = new EventSource('/stream');
stream.addEventListener('status', (e) => {
  const was = source.sim;
  source = JSON.parse(e.data);
  $('#sim').hidden = !source.sim;
  if (was !== source.sim) { list(); scoreRows(); }   // the simulator keeps its own best scores
  assign();
});
stream.onerror = () => { source.connected = false; source.error = 'play.py is not running'; };
stream.onmessage = (e) => { for (const f of JSON.parse(e.data)) receive(f); };

function receive([t, rows]) {
  // Keep time moving forward even if Motive loops or restarts a take.
  const dt = rawT === null ? 0 : t - rawT;
  rawT = t; arrived = performance.now(); arrivals++;
  if (dt === 0 && frame.t) return;
  const next = { t: frame.t + (dt > 0 && dt < 2 ? dt : 1e-3), b: [] };
  const now = rows.map((r) => r[0]);
  if (now.join() !== seen.join()) { seen = now; assign(); }
  next.b = ids.map((id, i) => {
    const r = rows.find((x) => x[0] === id);
    return r && r[8] ? { p: r.slice(1, 4), q: r.slice(4, 8), ok: true } : { ...frame.b[i], ok: false };
  });
  frame = next;
  if (corners) takeCorners();
  if (stage === 'count' && frame.t - countFrom >= prefs.countdown) { stage = 'play'; playFrom = frame.t; game.start(frame); }
  if (stage === 'play') { game.step(frame); if (game.done) finish(); }
}

// --- Players -----------------------------------------------------------------------------

function assign() {
  const wanted = store.get('bodies') ?? [];
  const old = ids.join();
  ids = [0, 1].map((i) => (seen.includes(wanted[i]) ? wanted[i] : null));
  for (const i of [0, 1]) ids[i] ??= seen.find((id) => !ids.includes(id)) ?? null;
  [0, 1].forEach((i) => {
    const options = seen.map((id) => new Option(source.names[id] ?? `Rigid body ${id}`, id, false, id === ids[i]));
    if (ids[i] === null) options.unshift(new Option('None', '', false, true));
    const key = options.map((o) => o.text + o.value + o.selected).join('|');
    const el = $(`#body${i}`);
    if (el.dataset.key !== key) { el.dataset.key = key; el.replaceChildren(...options); }
    set($(`.player.p${i} h3`), ids[i] === null ? `Player ${i + 1}` : `Player ${i + 1}, ${source.names[ids[i]] ?? ids[i]}`);
  });
  if (old !== ids.join()) frame.b = frame.b.map((b) => ({ ...b, ok: false }));
}
[0, 1].forEach((i) => $(`#body${i}`).addEventListener('change', (e) => {
  const pick = Number(e.target.value), next = [...ids];
  if (next[1 - i] === pick) next[1 - i] = next[i];   // choosing the other player's body swaps them
  next[i] = pick;
  store.set('bodies', next);
  assign();
}));

// --- Flow --------------------------------------------------------------------------------

const bestKey = (G) => `${source.sim ? 'sim.' : ''}best.${G.id}`;
function list() {
  $('#list').replaceChildren(...GAMES.map((G) => {
    const li = document.createElement('li'), b = document.createElement('button');
    const best = store.get(bestKey(G));
    for (const [tag, s] of [['b', G.title], ['span', G.rule], ['em', best === null || !prefs.best ? '' : `Best ${G.format(best)}`]]) {
      const el = document.createElement(tag); el.textContent = s; b.append(el);
    }
    b.onclick = () => open(G);
    li.append(b);
    return li;
  }));
}

function show(name) {
  stage = name;
  dwell.reset();
  $('#menu').hidden = name !== 'menu';
  $('#game').hidden = name === 'menu';
  $('#card').hidden = name !== 'intro';
  set($('#go'), { intro: 'Start', result: 'Play again' }[name] ?? 'Restart');
  document.querySelectorAll('.player').forEach((el) => el.classList.remove('win'));
}

function open(G) {
  Current = G; game = null; single = false;
  set($('#card h2'), G.title); set($('#card .rule'), G.rule); set($('#card .how'), G.how);
  show('intro');
  document.activeElement?.blur();
}

const present = () => ids.map((id, i) => id !== null && frame.b[i].ok && performance.now() - arrived < 1000);
function blocked() {
  const here = present();
  if (!here[0] && !here[1]) return 'Waiting for your objects';
  if (!Current.solo && !(here[0] && here[1])) return 'This one needs two objects';
  return null;
}

function start() {
  if (blocked()) return;
  game = new Current({ active: present() });
  memory = [{}, {}];
  countFrom = frame.t;
  show('count');
}

function finish() {
  show('result');
  shownAt = performance.now();
  const w = game.winner();
  if (w === 0 || w === 1) $(`.player.p${w}`).classList.add('win');
  let line = w === 'tie' ? 'A tie' : w === null ? 'Done' : `Player ${w + 1} wins`;
  const r = game.record(), G = Current, old = store.get(bestKey(G));
  const lower = G.lower || G.recordLower;
  if (!demo && r !== null && (old === null || (lower ? r < old : r > old))) {
    store.set(bestKey(G), r);
    if (old !== null && prefs.best) line += `, new best ${G.format(r)}`;
  }
  set($('#status'), line);
  if (source.sim) send([0, 1].map((i) => ({ i, spin: 0 })));
}

function menu() { game = null; show('menu'); list(); if (source.sim) send([0, 1].map((i) => ({ i, spin: 0 }))); }
$('#back').onclick = menu;
$('#go').onclick = (e) => { e.currentTarget.blur(); start(); };
addEventListener('keydown', (e) => {
  if (demo) {   // nothing else should interfere, and Esc has to work at every step
    if (e.key === 'Escape') demo.stop = true;
    if (e.key === 'Escape' || e.key === ' ') e.preventDefault();
    return;
  }
  if ($('#settings').open || $('#aim').open || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
  if (stage === 'menu') {
    if (GAMES[e.key - 1] && !e.target.closest('select, input')) open(GAMES[e.key - 1]);
    return;
  }
  if (e.key === 'Escape') menu();
  else if (e.key === ' ' && !e.target.closest('button, input') && (stage === 'intro' || stage === 'result')) { e.preventDefault(); start(); }
});

// --- Drawing -----------------------------------------------------------------------------

function render() {
  requestAnimationFrame(render);
  const quiet = performance.now() - arrived > 1000;
  const link = $('#link'), good = source.connected && !quiet && !source.error;
  link.classList.toggle('bad', !good);
  const state = source.error ? source.error
    : !source.connected ? (source.sim ? 'Starting the simulator' : `Looking for Motive at ${source.server ?? '…'}`)
    : quiet ? `Connected to ${source.app}, but no frames are arriving. Is streaming on and the take playing?`
    : source.sim ? 'Simulated data'
    : `${source.app} at ${source.server}, NatNet ${source.version}, ${source.transport}`;
  set(link, state);
  if ($('#settings').open) set($('#health'), problem ?? (good ? `${state}, ${rate} frames per second` : state));

  if (source.sim) pads();
  demo?.track?.();
  const bodies = frame.b.map((b) => ({ ...b, ok: b.ok && !quiet }));
  point(bodies);
  if (stage === 'menu') {
    $('#clock i').style.transform = 'scaleX(0)';
    drawPlan(prepare($('#plan')), bodies);
    bodies.forEach((b, i) => set($(`#pos${i}`), b.ok ? b.p.map((v) => (v * 1000).toFixed(1)).join(', ') + ' mm' : 'Not tracked'));
    return;
  }

  const { g, w, h } = prepare($('#view'));
  // After a round started by pointing, the top line shows how long until the menu returns.
  const left = single && stage === 'result' ? Math.max(0, 1 - (performance.now() - shownAt) / 8000) : 0;
  $('#clock i').style.transform = `scaleX(${stage === 'play' && game.clock !== null ? 1 - game.clock : left})`;
  if (single && stage === 'result' && !left && !dwell.target) { menu(); return; }
  if (stage === 'intro') { set($('#status'), blocked() ?? ''); $('#go').disabled = !!blocked(); }
  else $('#go').disabled = false;
  if (stage === 'count') {
    set($('#status'), single ? Current.rule : 'Get ready');
    text(g, String(Math.max(1, Math.ceil(prefs.countdown - (frame.t - countFrom)))), w / 2, h / 2, h * 0.7, '#e7e9eb', 'center', 200);
  } else if (game) drawGame(g, w, h, game);
  if (stage === 'play') set($('#status'), game.status);

  [0, 1].forEach((i) => {
    const el = $(`.player.p${i}`), p = game?.players[i];
    set($('b', el), stage === 'intro' ? '' : p.big);
    set($('span', el), stage === 'intro' || p.big === '–' ? '' : p.unit);
    set($('.note', el), stage === 'intro' || stage === 'count' ? '' : p.note);
    el.classList.toggle('lost', ids[i] !== null && !bodies[i].ok && stage !== 'result');
  });
}

// --- Pointing with an object ---------------------------------------------------------------

const dwell = new Dwell(1.5);
let corners = null;                  // set while the pointing area is being defined
let single = false, shownAt = 0;     // this round was started by pointing; when it ended
let aimed = null;
const areaKey = () => `${source.sim ? 'sim.' : ''}area`;
// The demonstration borrows player 1's object and an area of its own, and saves neither.
let demo = null;
const pointer = () => (demo ? 0 : prefs.pointer);
const getArea = () => (demo ? demo.area : store.get(areaKey()));

function point(bodies) {
  const cursor = $('#cursor'), who = pointer(), a = getArea(), body = bodies[who];
  const idle = stage === 'count' || stage === 'play' || $('#settings').open || corners;
  const at = who !== null && a && !idle && body.ok ? locate(a, body.p) : null;
  cursor.hidden = !at;
  let target = null;
  if (at) {
    const x = at[0] * innerWidth, y = at[1] * innerHeight;
    cursor.style.transform = `translate(${x}px, ${y}px)`;
    target = document.elementFromPoint(Math.min(x, innerWidth - 1), Math.min(y, innerHeight - 1))?.closest('#list button');
    // In a short window the list overflows; pointing near either end scrolls it.
    const pick = $('.pick'), box = pick.getBoundingClientRect();
    if (stage === 'menu' && x > box.left && x < box.right) pick.scrollTop += y > box.bottom - 40 ? 5 : y < box.top + 40 ? -5 : 0;
    // The two header buttons are small, so give them some slack.
    if (stage !== 'menu') target = [$('#back'), $('#go')].find((b) => {
      const r = b.getBoundingClientRect(), pad = 40;
      return !b.disabled && x > r.left - pad && x < r.right + pad && y > r.top - pad && y < r.bottom + pad;
    });
  }
  const hit = dwell.update(performance.now() / 1000, at && body.p, target ?? null);
  cursor.style.setProperty('--done', `${dwell.progress * 100}%`);
  if (aimed !== dwell.target) {
    aimed?.classList.remove('aimed');
    aimed = dwell.target;
    aimed?.classList.add('aimed');
  }
  if (!hit) return;
  if (hit === $('#back')) return menu();
  if (stage === 'menu') open(GAMES[[...$('#list').children].indexOf(hit.parentElement)]);
  single = true;
  start();                           // stays on the title card if an object is missing
}

function askCorners() {
  corners = new Corners();
  $('#settings').close();
  $('#aim').className = `p${pointer()}`;
  set($('#aim .hint'), demo ? 'Demonstration. Esc to stop' : 'Esc to cancel');
  set($('#aim-text'), 'Hold your object where the top left of the screen should be');
  $('#aim').showModal();
}
function takeCorners() {
  const had = corners.points.length;
  corners.push(frame.t, frame.b[pointer()]);
  $('#aim i').style.setProperty('--done', `${corners.progress * 100}%`);
  if (corners.points.length === had) return;
  if (corners.points.length === 1) {
    $('#aim').classList.add('second');
    set($('#aim-text'), 'Now where the bottom right should be');
    return;
  }
  const a = area(...corners.points);
  if (a) { if (demo) demo.area = a; else store.set(areaKey(), a); $('#aim').close(); return; }
  askAgain();
}
function askAgain() {
  corners = new Corners();
  $('#aim').classList.remove('second');
  set($('#aim-text'), 'The second spot must be lower and to the right. Start again from the top left');
}
$('#aim').onclose = () => {
  corners = null;
  dwell.reset();
  if (demo) { if (!demo.area) demo.stop = true; return; }
  if (!store.get(areaKey())) setPointer(null);   // cancelled before there was an area to use
};
function setPointer(i) {
  prefs.pointer = i;
  applyPrefs();
  $('#cursor').className = `p${i}`;
  $('#pointer').value = i ?? '';
  $('#corners-row').hidden = i === null;
}
$('#pointer').onchange = (e) => {
  setPointer(e.target.value === '' ? null : Number(e.target.value));
  if (prefs.pointer !== null && !store.get(areaKey())) askCorners();
};
$('#corners').onclick = askCorners;

// Demonstration: a simulated hand goes through setup, starts a round and comes back.
async function runDemo() {
  const me = demo = { area: null, stop: false }, wasSim = source.sim;
  const box = { x: -0.4, y: 1.6, w: 0.8, h: 0.5 };          // where the hand draws its screen
  const sleep = async (ms) => { await new Promise((r) => setTimeout(r, ms)); if (me.stop) throw new Error('stopped'); };
  const until = async (ready, seconds) => {
    for (const end = performance.now() + seconds * 1000; !ready();) {
      if (performance.now() > end) throw new Error('timed out');
      await sleep(50);
    }
  };
  const say = (s) => {
    const small = document.createElement('small');
    small.textContent = 'Demonstration with a simulated object. Esc to stop';
    $('#tour').replaceChildren(s, small);
    $('#tour').hidden = !s;
  };
  let hand = [0.5, 0.5];
  const put = (u, v) => send([{ i: ids[0] - 1, pos: [box.x + u * box.w, box.y - v * box.h, 0] }]);
  const glide = async (u, v, ms = 1100) => {
    const [u0, v0] = hand, start = performance.now();
    for (let k = 0; k < 1;) {
      await sleep(25);
      k = Math.min(1, (performance.now() - start) / ms);
      const e = k * k * (3 - 2 * k);
      put(u0 + (u - u0) * e, v0 + (v - v0) * e);
    }
    hand = [u, v];
  };
  const glideTo = (el) => { const r = el.getBoundingClientRect(); return glide((r.x + r.width / 2) / innerWidth, (r.y + r.height / 2) / innerHeight); };

  $('#settings').close();
  $('#cursor').className = 'p0';
  $('#gear').disabled = true;
  menu();
  try {
    if (!wasSim) {
      say('Switching to the simulator');
      if (await connect({ sim: true })) throw new Error('no simulator');
    }
    await until(() => source.sim && ids[0] !== null && frame.b[0].ok && performance.now() - arrived < 1000, 8);
    say('');
    put(...hand);
    await sleep(600);
    askCorners();
    const dot = $('#aim b');
    me.track = () => {
      const p = frame.b[0].p;
      dot.style.transform = `translate(${((p[0] - box.x) / box.w) * innerWidth}px, ${((box.y - p[1]) / box.h) * innerHeight}px)`;
    };
    me.track();
    dot.hidden = false;
    await sleep(1800);
    await glide(0.045, 0.07);
    await until(() => corners?.points.length === 1, 8);
    await sleep(1200);
    await glide(0.955, 0.93);
    await until(() => me.area, 8);

    say('Moving the object now moves the pointer');
    await glide(0.75, 0.3);
    await glide(0.6, 0.6);
    await sleep(900);
    say('Linger on a game to play one round');
    await sleep(900);
    const button = $(`#list li:nth-child(${GAMES.findIndex((G) => G.id === 'freeze') + 1}) button`);
    button.scrollIntoView({ block: 'center' });
    await glideTo(button);
    await until(() => stage === 'count', 8);
    say('The pointer is off during the round, so the object is free to play with');
    await until(() => stage === 'result', 45);
    say('Afterwards the menu returns by itself, or you can linger on a button');
    await sleep(1800);
    hand = [(frame.b[0].p[0] - box.x) / box.w, (box.y - frame.b[0].p[1]) / box.h];
    await glideTo($('#back'));
    await until(() => stage === 'menu', 12);
    say('That’s it. Turn it on in settings under Point with an object');
    await sleep(3500);
  } catch { /* stopped, or a step never came about: tidy up either way */ }
  demo = null;
  $('#aim b').hidden = true;
  if ($('#aim').open) $('#aim').close();
  corners = null;
  menu();
  if (!wasSim) { say('Going back to Motive'); await connect({ sim: false }); }
  say('');
  $('#gear').disabled = false;
  setPointer(prefs.pointer);
}
$('#show-me').onclick = () => { if (!demo) runDemo(); };
// Any click takes over from the demonstration.
addEventListener('pointerdown', (e) => { if (demo && e.isTrusted) demo.stop = true; }, true);

// --- Settings ----------------------------------------------------------------------------

const PALETTE = { Amber: '#f0a860', Blue: '#74b9e6', Coral: '#ec7f78', Green: '#7fcf9f', Violet: '#b79cf0', Yellow: '#e6d36a' };
let problem = null;                  // why the last reconnect was refused

function applyPrefs() {
  store.set('prefs', prefs);
  style(prefs);
  document.documentElement.classList.toggle('projector', prefs.projector);
  prefs.colors.forEach((c, i) => document.documentElement.style.setProperty(`--p${i}`, c));
  document.querySelectorAll('.swatches').forEach((el) => {
    for (const s of el.children) s.checked = s.value === prefs.colors[el.dataset.i];
  });
}
document.querySelectorAll('.swatches').forEach((el) => {
  const i = Number(el.dataset.i);
  el.append(...Object.entries(PALETTE).map(([name, value]) => {
    const s = document.createElement('input');
    Object.assign(s, { type: 'radio', name: `color${i}`, value, title: name, ariaLabel: name });
    s.style.setProperty('--s', value);
    s.onchange = () => {
      // Taking the other player's color swaps the two.
      if (prefs.colors[1 - i] === value) prefs.colors[1 - i] = prefs.colors[i];
      prefs.colors[i] = value;
      applyPrefs();
    };
    return s;
  }));
});
$('#projector').checked = prefs.projector;
$('#projector').onchange = (e) => { prefs.projector = e.target.checked; applyPrefs(); };
$('#countdown').value = prefs.countdown;
$('#countdown').onchange = (e) => { prefs.countdown = Number(e.target.value); applyPrefs(); };

$('#best').checked = prefs.best;
$('#best').onchange = (e) => { prefs.best = e.target.checked; applyPrefs(); list(); };

// One row per game, then one for the lot. Only the scores on show are touched: the
// simulator and Motive keep separate sets.
function scoreRows() {
  const row = (name, value, games) => {
    const el = document.createElement('div'), label = document.createElement('span');
    const out = document.createElement('output'), button = document.createElement('button');
    el.className = 'row';
    label.textContent = name; out.textContent = value; button.textContent = 'Reset';
    button.ariaLabel = `Reset ${name}`;
    button.disabled = games.every((G) => store.get(bestKey(G)) === null);
    button.onclick = () => {
      if (button.textContent === 'Reset') { button.textContent = 'Sure?'; button.ariaLabel = `Confirm reset of ${name}`; return; }
      games.forEach((G) => store.remove(bestKey(G)));
      scoreRows();
      list();
    };
    button.onblur = () => { button.textContent = 'Reset'; button.ariaLabel = `Reset ${name}`; };
    el.append(label, out, button);
    return el;
  };
  $('#scores').replaceChildren(
    ...GAMES.map((G) => { const v = store.get(bestKey(G)); return row(G.title, v === null ? 'None yet' : G.format(v), [G]); }),
    row(source.sim ? 'All simulator scores' : 'All games', '', GAMES));
}

const form = $('#connection'), sheet = $('#settings');
const field = (name) => form.elements.namedItem(name);
const lockFields = () => { $('fieldset', form).disabled = field('sim').value === '1'; };
field('sim').onchange = lockFields;
$('#gear').onclick = () => {
  for (const [k, v] of Object.entries(source.config ?? {})) field(k).value = typeof v === 'boolean' ? (v ? '1' : '') : v;
  lockFields();
  problem = null;
  scoreRows();
  sheet.showModal();
};
$('#close').onclick = () => sheet.close();
sheet.onclick = (e) => {
  if (e.target !== sheet || !e.detail) return;
  const r = sheet.getBoundingClientRect();   // clicks on the backdrop land on the dialog itself
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) sheet.close();
};
// Asks play.py for a new connection. Returns what went wrong, or null.
async function connect(wanted) {
  try {
    const r = await fetch('/connect', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(wanted) });
    if (!r.ok) return await r.text();
    arrived = 0; rate = 0;
    return null;
  } catch { return 'play.py is not running'; }
}
form.onsubmit = async (e) => {
  e.preventDefault();
  const button = $('#reconnect'), wanted = { sim: field('sim').value === '1' };
  if (!wanted.sim) Object.assign(wanted, {
    server: field('server').value, local: field('local').value, mode: field('mode').value, z_up: field('z_up').value === '1',
  });
  button.disabled = true;
  problem = 'Resetting the connection';
  problem = await connect(wanted);
  button.disabled = false;
};
setInterval(() => { rate = arrivals; arrivals = 0; }, 1000);

// --- Simulator ---------------------------------------------------------------------------

let memory = [{}, {}];
let busy = false, waiting = {};
// One request at a time; newer values for a body replace unsent ones.
async function send(commands) {
  for (const c of commands) waiting[c.i] = { ...waiting[c.i], ...c };
  if (busy) return;
  busy = true;
  while (Object.keys(waiting).length) {
    const body = JSON.stringify(Object.values(waiting));
    waiting = {};
    try { await fetch('/sim', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }); } catch { break; }
  }
  busy = false;
}
setInterval(() => {
  if (!source.sim || !(demo || $('#auto').checked) || (stage !== 'play' && stage !== 'count')) return;
  const t = stage === 'count' ? frame.t - countFrom - prefs.countdown : frame.t - playFrom;
  const out = [0, 1].map((i) => ({ i: ids[i] - 1, ...BOTS[Current.id](game, i, t, memory[i]) }));
  send(out.filter((c) => c.i >= 0 && Object.keys(c).length > 1));
}, 16);

const SPAN = 4; // metres across a pad
function pads() {
  document.querySelectorAll('.pad').forEach((el) => {
    const i = Number(el.dataset.i), g = $('canvas', el).getContext('2d'), p = frame.b[ids.indexOf(i + 1)]?.p;
    g.clearRect(0, 0, 96, 96);
    if (p) { g.beginPath(); g.arc(48 + (p[0] / SPAN) * 96, 48 + (p[2] / SPAN) * 96, 5, 0, 7); g.fillStyle = COLOR[i]; g.fill(); }
  });
}
document.querySelectorAll('.pad').forEach((el) => {
  const i = Number(el.dataset.i), pad = $('canvas', el), height = $('input', el);
  let xz = [i ? 0.6 : -0.6, 0];
  const move = () => { $('#auto').checked = false; send([{ i, pos: [xz[0], Number(height.value), xz[1]] }]); };
  const drag = (e) => {
    const r = pad.getBoundingClientRect();
    xz = [((e.clientX - r.left) / r.width - 0.5) * SPAN, ((e.clientY - r.top) / r.height - 0.5) * SPAN];
    move();
  };
  pad.onpointerdown = (e) => { pad.setPointerCapture(e.pointerId); drag(e); };
  pad.onpointermove = (e) => { if (e.buttons) drag(e); };
  height.oninput = move;
  const spin = $('.spin', el), stop = () => send([{ i, spin: 0 }]);
  spin.onpointerdown = () => { $('#auto').checked = false; send([{ i, spin: 15 }]); };
  spin.onpointerup = spin.onpointerleave = stop;
  $('.throw', el).onclick = () => { $('#auto').checked = false; send([{ i, throw: [2.8 + (Math.random() - 0.5) * 0.8, 2.5, 0] }]); };
});

setPointer(prefs.pointer);
list();
render();
