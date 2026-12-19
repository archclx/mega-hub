/* tactile.js — one-file engine for tactile, sound-first product UI.
 * Patterns studied from getkeeby.com and jiggicons.com, rewritten from scratch.
 * Spring-bake approach follows the MIT-licensed jiggicons runtime (c) Adrian Abelarde;
 * every material tuning, icon, motion and shape in this file is original.
 *
 * Classic script (works on file:// and http). Exposes window.Tactile.
 *   Audio:   Tactile.sfx(material, opts)   Tactile.ui(name, el)   Tactile.mute(bool)
 *   Keys:    Tactile.keys.down(code, opts) Tactile.keys.up(code) Tactile.keys.loadSprite(url, map)
 *   Motion:  Tactile.play(svg, motionName | spec, opts)  Tactile.motions[name] = spec
 *   Shapes:  Tactile.keycap(opts) Tactile.glass(layers, id) Tactile.scribble(opts)
 *   Layout:  Tactile.hscroll(section, track) Tactile.counter(el, opts) Tactile.countdown(el, deadline)
 *   Wiring:  Tactile.bind(root) — data-ui-sound, data-motion, data-keycap, data-counter, data-hscroll
 */
(function (g) {
  'use strict';
  const T = {};
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const TAU = Math.PI * 2;
  const reduced = () => g.matchMedia && g.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ------------------------------------------------------------------ audio core */
  const MUTE_KEY = 'tactile-muted';
  let ctx = null, out = null, surround = null;
  let muted = (() => { try { return localStorage.getItem(MUTE_KEY) === '1'; } catch { return false; } })();
  const muteListeners = new Set();

  // Browsers only allow audio after a gesture: never create the context before one.
  let unlocked = false;
  for (const ev of ['pointerdown', 'keydown', 'touchstart']) g.addEventListener(ev, () => { unlocked = true; }, { capture: true, passive: true });
  function audio(force) {
    if (!ctx && !unlocked && !force) return null;
    if (ctx) { if (ctx.state === 'suspended') ctx.resume().catch(() => {}); return ctx; }
    const AC = g.AudioContext || g.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC({ latencyHint: 'interactive' });
    // Glue: gentle bus compressor so stacked clicks never clip.
    out = ctx.createDynamicsCompressor();
    out.threshold.value = -14; out.knee.value = 8; out.ratio.value = 4;
    out.attack.value = 0.002; out.release.value = 0.16;
    out.connect(ctx.destination);
    const L = ctx.listener;
    if (L.positionX) { L.positionX.value = 0; L.positionY.value = 0; L.positionZ.value = 0; L.forwardZ.value = -1; L.upY.value = 1; }
    else if (L.setOrientation) L.setOrientation(0, 0, -1, 0, 1, 0);
    return ctx;
  }
  T.audio = audio;

  // Short-room "surround" send: 4 Haas reflections, lowpassed, alternating L/R.
  function surroundBus() {
    if (surround !== null) return surround;
    if (!ctx.createStereoPanner) return (surround = false);
    const inG = ctx.createGain(), lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 2600; inG.connect(lp);
    for (const [ms, pan, gain] of [[8, -0.9, 0.22], [13, 0.85, 0.2], [21, -0.6, 0.11], [27, 0.6, 0.09]]) {
      const d = ctx.createDelay(0.05), gg = ctx.createGain(), p = ctx.createStereoPanner();
      d.delayTime.value = ms / 1000; gg.gain.value = gain; p.pan.value = pan;
      lp.connect(d); d.connect(gg); gg.connect(p); p.connect(out);
    }
    return (surround = inG);
  }

  T.mute = (v) => {
    if (v === undefined) return muted;
    muted = !!v; try { localStorage.setItem(MUTE_KEY, muted ? '1' : '0'); } catch {}
    muteListeners.forEach((f) => f(muted));
    if (!muted) audio();
    return muted;
  };
  T.onMute = (f) => (muteListeners.add(f), () => muteListeners.delete(f));

  // Where an element sits on screen -> where its sound sits around the head.
  // Curve compresses the edges so the far left/right never feel hard-panned.
  T.placeOf = function (el, pointer) {
    if (!el || !el.getBoundingClientRect) return { pan: 0, y: 0 };
    const r = el.getBoundingClientRect(), w = Math.max(g.innerWidth, 1), h = Math.max(g.innerHeight, 1);
    const wide = r.width > 280 && pointer && isFinite(pointer.x);
    const cx = wide ? pointer.x : r.left + r.width / 2, cy = wide ? pointer.y : r.top + r.height / 2;
    const p = clamp((cx - w / 2) / Math.max(Math.min(w / 2, 360), 1), -1, 1);
    const pan = Math.sign(p) * Math.pow(Math.abs(p), 0.74) * 0.9;
    return { pan, y: clamp((0.5 - cy / h) * 1.4, -0.8, 0.8) };
  };

  // Play an AudioBuffer placed in space. pan -1..1, y -1..1, z distance offset,
  // sweep moves the source over 180ms (a swoosh), surround 0..0.4 room send.
  T.emit = function (buffer, o = {}) {
    if (muted || !audio() || !buffer) return;
    const t0 = ctx.currentTime + (o.delay || 0);
    const src = ctx.createBufferSource(), amp = ctx.createGain();
    src.buffer = buffer; amp.gain.value = (o.gain ?? 1) * (T.volume ?? 1);
    if (o.rate && o.rate !== 1) src.playbackRate.value = clamp(o.rate, 0.5, 2);
    src.connect(amp);
    let node = amp;
    if (o.pan !== undefined) {
      const a0 = 1.38 * clamp(o.pan, -0.95, 0.95), a1 = 1.38 * clamp(o.pan + (o.sweep || 0), -0.95, 0.95);
      const y = 0.75 * clamp(o.y || 0, -0.85, 0.85);
      const d0 = clamp(1.2 + (o.z || 0), 0.75, 2), d1 = clamp(d0 + (o.depthSweep || 0), 0.65, 2.2);
      if (ctx.createPanner) {
        const p = ctx.createPanner();
        p.panningModel = 'HRTF'; p.distanceModel = 'inverse'; p.refDistance = 1; p.maxDistance = 8;
        const at = (t, a, d, ramp) => {
          const x = Math.sin(a) * d, z = -Math.cos(a) * d;
          if (p.positionX) {
            const f = ramp ? 'linearRampToValueAtTime' : 'setValueAtTime';
            p.positionX[f](x, t); p.positionY[f](y, t); p.positionZ[f](z, t);
          } else if (!ramp) p.setPosition(x, y, z);
        };
        at(t0, a0, d0, false);
        if (o.sweep || o.depthSweep) at(t0 + 0.18, a1, d1, true);
        node.connect(p); node = p;
      }
      if (ctx.createStereoPanner) { // extra width on laptop speakers where HRTF is subtle
        const sp = ctx.createStereoPanner();
        sp.pan.setValueAtTime(clamp(0.48 * o.pan, -0.6, 0.6), t0);
        if (o.sweep) sp.pan.linearRampToValueAtTime(clamp(0.48 * (o.pan + o.sweep), -0.6, 0.6), t0 + 0.18);
        node.connect(sp); node = sp;
      }
    }
    node.connect(out);
    const send = (o.surround ?? 0.2) > 0 && surroundBus();
    if (send) { const s = ctx.createGain(); s.gain.value = o.surround ?? 0.2; amp.connect(s); s.connect(send); }
    src.start(t0);
  };

  /* --------------------------------------------- modal foley (no audio files) */
  // Each material = a few decaying sine modes [Hz, gain, decay s] + a short
  // filtered contact noise. Bodies sit 150 Hz–2.5 kHz, onsets 1–3 ms, decays
  // tens of ms: reads as "designed UI foley", never a toy synth or laser.
  const M = {
    wood:      { a: .0015, tex: .5,  tail: .2,  lvl: 1,   n: .3,  nd: .003, modes: [[410, .7, .042], [690, .38, .028], [1090, .2, .016], [1620, .08, .01]] },
    brass:     { a: .002,  tex: .4,  tail: 1.1, lvl: .62, n: .1,  nd: .004, modes: [[640, .4, .32], [644, .26, .27], [1290, .2, .2], [1660, .16, .13], [2110, .06, .08]] },
    glass:     { a: .0012, tex: .55, tail: .45, lvl: .55, n: .12, nd: .0015, modes: [[1230, .5, .09], [1239, .2, .075], [2480, .12, .04]] },
    metal:     { a: .0008, tex: .65, tail: .14, lvl: .8,  n: .3,  nd: .002, modes: [[440, .3, .026], [770, .44, .02], [1210, .26, .012], [1930, .09, .007]] },
    plastic:   { a: .001,  tex: .65, tail: .12, lvl: .95, n: .34, nd: .0025, modes: [[690, .52, .02], [1230, .26, .012], [1900, .08, .007]] },
    paper:     { a: .001,  tex: .45, tail: .08, lvl: .85, n: .3,  nd: .004, modes: [[540, .32, .011], [1010, .16, .007]] },
    cardboard: { a: .003,  tex: .38, tail: .2,  lvl: 1,   n: .32, nd: .01,  modes: [[200, .62, .04], [455, .3, .027], [860, .13, .014]] },
    cloth:     { a: .002,  tex: .22, tail: .1,  lvl: 1,   n: .5,  nd: .012, modes: [[180, .3, .02], [330, .14, .012]] },
    rubber:    { a: .002,  tex: .3,  tail: .14, lvl: 1,   n: .12, nd: .004, modes: [[240, .62, .05], [500, .2, .03]], glide: [1.04, 1, .03] },
    bubble:    { a: .002,  tex: .3,  tail: .12, lvl: .7,  n: .04, nd: .002, modes: [[820, .55, .05]], glide: [.96, 1.0, .04] },
    water:     { a: .002,  tex: .3,  tail: .16, lvl: .7,  n: .08, nd: .003, modes: [[1050, .5, .045], [1420, .18, .03]], glide: [.95, 1, .05] },
    coin:      { a: .0008, tex: .6,  tail: .6,  lvl: .5,  n: .14, nd: .0015, modes: [[1820, .4, .2], [2460, .26, .15], [1190, .18, .1]] },
    tick:      { a: .0005, tex: .75, tail: .04, lvl: .7,  n: .4,  nd: .0012, modes: [[1500, .3, .006], [2350, .14, .004]] },
    heartbeat: { a: .004,  tex: .2,  tail: .2,  lvl: 1,   n: .05, nd: .01,  modes: [[62, .9, .07], [120, .3, .05]] },
    air:       { a: .02,   tex: .15, tail: .25, lvl: .6,  n: .9,  nd: .08,  modes: [] },
    // Keyboard switches (synth fallback when no recorded sprite is loaded)
    thock:     { a: .0012, tex: .35, tail: .11, lvl: 1,   n: .28, nd: .004, modes: [[155, .8, .03], [310, .45, .022], [620, .22, .012], [1340, .08, .006]] },
    clack:     { a: .0006, tex: .7,  tail: .07, lvl: .9,  n: .42, nd: .002, modes: [[520, .4, .014], [1180, .36, .01], [2300, .14, .005]] },
    release:   { a: .0008, tex: .6,  tail: .05, lvl: .45, n: .3,  nd: .0018, modes: [[720, .3, .01], [1500, .16, .006]] },
  };
  T.MATERIALS = Object.keys(M);
  const cache = new Map();

  function renderMaterial(name, pitch = 1) {
    const key = name + '@' + pitch.toFixed(3);
    if (cache.has(key)) return cache.get(key);
    const m = M[name]; if (!m || !audio()) return null;
    const sr = ctx.sampleRate, len = Math.ceil(m.tail * sr), buf = ctx.createBuffer(1, len, sr), d = buf.getChannelData(0);
    let lp = 0, seed = 1234567 + name.length * 97, peak = 1e-6;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
    const [g0, g1, gt] = m.glide || [1, 1, 1];
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      lp += m.tex * (rnd() - lp); // one-pole lowpass on noise: lower tex = darker contact
      const glide = g1 + (g0 - g1) * Math.exp(-t / gt);
      let s = 0;
      for (const [hz, gain, decay] of m.modes) s += gain * Math.exp(-t / decay) * Math.sin(TAU * hz * pitch * glide * t);
      s += m.n * lp * Math.exp(-t / m.nd);
      if (name === 'air') s *= Math.sin(Math.PI * Math.min(1, t / m.tail)); // breathy swell
      s *= Math.min(1, t / m.a); // soft onset, no click
      d[i] = s; peak = Math.max(peak, Math.abs(s));
    }
    const fade = Math.floor(0.006 * sr);
    for (let i = 0; i < len; i++) { d[i] = (d[i] / peak) * 0.5 * m.lvl; if (i > len - fade) d[i] *= (len - i) / fade; }
    cache.set(key, buf);
    return buf;
  }
  T.renderMaterial = renderMaterial;

  // Tactile.sfx('brass', { el, pointer, pitch, gain, sweep, surround })
  T.sfx = function (material, o = {}) {
    if (muted) return;
    const buf = renderMaterial(material, o.pitch || 1);
    const place = o.el ? T.placeOf(o.el, o.pointer) : {};
    T.emit(buf, Object.assign({ gain: 0.8 }, place, o));
  };

  // Named UI cues. Hover round-robins 4 micro-pitches, throttled to 48ms.
  const UI = {
    press:   [['plastic', 1], .7],  tick: [['tick', 1], .45],  open: [['cardboard', 1.1], .6, { depthSweep: -.35 }],
    close:   [['cardboard', 1.25], .55, { depthSweep: .25 }],   success: [['glass', 1], .5], bell: [['brass', 1], .55],
    toggle:  [['metal', 1], .6],    hover: [['tick', [1, 1.06, .95, 1.11]], .22], error: [['rubber', .8], .6],
    coin:    [['coin', 1], .45],    pop: [['bubble', 1], .5],  paper: [['paper', 1], .7],
  };
  let lastHover = 0, hoverIx = 0;
  T.ui = function (name, el, pointer) {
    const cue = UI[name]; if (!cue || muted) return;
    if (name === 'hover') {
      if (!ctx || ctx.state !== 'running') return; // never wake audio on hover alone
      const now = performance.now(); if (now - lastHover < 48) return; lastHover = now;
    }
    const [[mat, p], gain, extra] = cue;
    const pitch = Array.isArray(p) ? p[hoverIx++ % p.length] : p;
    const place = T.placeOf(el, pointer);
    T.sfx(mat, Object.assign({ pitch, gain, el, pointer, rate: name === 'hover' ? 0.96 + (place.pan + 1) * 0.042 : 1 }, extra || {}));
  };
  T.UI = UI;

  /* ------------------------------------------- mechanical keyboard (Keeby-style) */
  // Column of each key on a 75% board -> stereo position: left keys left speaker.
  const ROWS = [
    'Escape F1 F2 F3 F4 F5 F6 F7 F8 F9 F10 F11 F12 Delete',
    'Backquote Digit1 Digit2 Digit3 Digit4 Digit5 Digit6 Digit7 Digit8 Digit9 Digit0 Minus Equal Backspace',
    'Tab KeyQ KeyW KeyE KeyR KeyT KeyY KeyU KeyI KeyO KeyP BracketLeft BracketRight Backslash',
    'CapsLock KeyA KeyS KeyD KeyF KeyG KeyH KeyJ KeyK KeyL Semicolon Quote Enter',
    'ShiftLeft KeyZ KeyX KeyC KeyV KeyB KeyN KeyM Comma Period Slash ShiftRight ArrowUp',
    'ControlLeft AltLeft MetaLeft Space MetaRight Fn ControlRight ArrowLeft ArrowDown ArrowRight',
  ].map((r) => r.split(' '));
  const COL = {};
  ROWS.forEach((row) => row.forEach((k, i) => (COL[k] = (i / (row.length - 1)) * 2 - 1)));
  COL.Space = 0;
  const BIG = new Set(['Space', 'Enter', 'Backspace', 'ShiftLeft', 'ShiftRight', 'CapsLock', 'Tab']);

  // Tone pad X (0 = deep thock .. 1 = bright clack) -> lowpass cutoff via RC curve.
  function cutoff(x, sr) {
    if (x >= 0.99) return Math.min(20000, sr / 2 - 100);
    const n = Math.max(0.06, x * x);
    return clamp((-sr / (TAU)) * Math.log(1 - n), 80, 20000);
  }

  const keys = { tone: { x: 0.55, y: 0.5 }, volume: 0.9, sprite: null, map: null, variance: 0.12 };
  keys.ROWS = ROWS;
  // map: { KeyA: { down: [startMs, durMs], up: [startMs, durMs] }, default: {...} }
  keys.loadSprite = async function (url, map) {
    if (!audio()) return;
    const ab = await (await fetch(url)).arrayBuffer();
    keys.sprite = await ctx.decodeAudioData(ab); keys.map = map;
  };
  function strike(code, dir, o = {}) {
    if (muted || !audio()) return;
    const tone = o.tone || keys.tone;
    const rate = 1 - keys.variance + Math.random() * keys.variance * 2; // never the same click twice
    const pan = (COL[code] ?? 0) * 0.9;
    const t0 = ctx.currentTime + 0.002;
    const src = ctx.createBufferSource();
    let off = 0, dur;
    const seg = keys.sprite && keys.map && (keys.map[code] || keys.map.default);
    if (seg && seg[dir]) { src.buffer = keys.sprite; off = seg[dir][0] / 1000; dur = seg[dir][1] / 1000; }
    else {
      const mat = dir === 'up' ? 'release' : tone.x < 0.5 ? 'thock' : 'clack';
      src.buffer = renderMaterial(mat, (BIG.has(code) ? 0.82 : 1) * (0.94 + tone.y * 0.12));
      dur = src.buffer.duration;
    }
    src.playbackRate.value = rate;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 0.5; lp.frequency.value = cutoff(tone.x, ctx.sampleRate);
    const body = ctx.createGain(); body.gain.value = 1 + (1 - tone.x) * (1 - tone.x) * 2.2; // thock = more low body
    const env = ctx.createGain(), peak = (dir === 'up' ? 0.55 : 1) * keys.volume * (BIG.has(code) ? 1.15 : 1);
    const real = dur / rate;
    env.gain.setValueAtTime(1e-4, t0); env.gain.linearRampToValueAtTime(peak, t0 + 0.003);
    if (real > 0.04) { env.gain.setValueAtTime(peak, t0 + real - 0.02); env.gain.linearRampToValueAtTime(1e-4, t0 + real); }
    const sp = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    src.connect(lp).connect(body).connect(env);
    if (sp) { sp.pan.value = pan; env.connect(sp).connect(out); } else env.connect(out);
    src.start(t0, off, dur); src.stop(t0 + real + 0.01);
  }
  keys.down = (code, o) => strike(code, 'down', o);
  keys.up = (code, o) => strike(code, 'up', o);
  keys.col = (code) => COL[code] ?? 0;
  T.keys = keys;

  /* ------------------------------------------------------------- motion rig */
  // Spec (24-unit artboard, seconds from tap):
  // { ms: 1100, sound: [{ m:'brass', t:.1, v:1, p:1 }],
  //   layers: { body:   { origin:[12,3], r:{ push:[[-22,0,.13],[8,.17,.3]], spring:[3.6,.25] } },
  //             clapper:{ origin:[12,18], r:{ follow:'body.r', spring:[3,.3], relative:true } } } }
  // Channels: x y (units) r (deg) sq (squash) s (scale offset) o (opacity offset)
  // Drives:  push [[amt,start,end]] sin² bump · hold [[amt,start,end,ramp]] · turn [[amt,start,end]] smoothstep that stays
  const RATE = 120, CH = ['x', 'y', 'r', 'sq', 's', 'o'];
  const bump = (t, a, b) => (t <= a || t >= b ? 0 : Math.sin((Math.PI * (t - a)) / (b - a)) ** 2);
  const plateau = (t, a, b, r) => (t <= a || t >= b ? 0 : t < a + r ? Math.sin((Math.PI / 2) * (t - a) / r) ** 2 : t > b - r ? Math.sin((Math.PI / 2) * (b - t) / r) ** 2 : 1);
  const smooth = (t, a, b) => (t <= a ? 0 : t >= b ? 1 : ((u) => u * u * (3 - 2 * u))((t - a) / (b - a)));
  function spring(target, hz, zeta) {
    const outA = new Float64Array(target.length), w = TAU * hz, sub = 4, dt = 1 / (RATE * sub);
    let x = 0, v = 0;
    for (let i = 0; i < target.length; i++) {
      for (let k = 0; k < sub; k++) { v += (w * w * (target[i] - x) - 2 * zeta * w * v) * dt; x += v * dt; }
      outA[i] = x;
    }
    return outA;
  }
  T.bake = function (spec) {
    const n = Math.round((spec.ms / 1000) * RATE) + 1, times = Array.from({ length: n }, (_, i) => i / RATE);
    const res = {};
    for (const [name, L] of Object.entries(spec.layers)) {
      res[name] = {};
      for (const c of CH) {
        const ch = L[c]; if (!ch) continue;
        let drive, rest = 0, leader = null;
        if (ch.follow) {
          const [ln, lc] = ch.follow.split('.'), lead = res[ln] && res[ln][lc];
          drive = lead ? Float64Array.from(lead, (v) => v * (ch.gain ?? 1)) : new Float64Array(n);
          rest = (lead ? lead.rest : 0) * (ch.gain ?? 1);
          leader = lead;
        } else {
          drive = Float64Array.from(times, (t) =>
            (ch.push || []).reduce((s, [a, b, e]) => s + a * bump(t, b, e), 0) +
            (ch.hold || []).reduce((s, [a, b, e, r]) => s + a * plateau(t, b, e, r), 0) +
            (ch.turn || []).reduce((s, [a, b, e]) => s + a * smooth(t, b, e), 0));
          rest = (ch.turn || []).reduce((s, [a]) => s + a, 0);
        }
        let vals = ch.spring ? spring(drive, ch.spring[0], ch.spring[1]) : drive;
        if (ch.follow && ch.relative && leader) { vals = vals.map((v, i) => v - leader[i]); rest -= leader.rest; }
        vals.rest = rest; res[name][c] = vals;
      }
    }
    return res;
  };
  function frames(chs, n) {
    const at = (c, i) => (chs[c] ? chs[c][i] : 0), fr = [];
    for (let i = 0; i < n; i += 2) {
      const last = i + 2 >= n, sq = last ? 0 : at('sq', i), s = 1 + (last ? 0 : at('s', i));
      const x = last ? 0 : at('x', i), y = last ? 0 : at('y', i), r = last ? (chs.r ? chs.r.rest : 0) : at('r', i);
      fr.push({ offset: last ? 1 : i / (n - 1), transform: `translate(${(x / 24) * 100}%,${(y / 24) * 100}%) rotate(${r}deg) scale(${s * (1 + sq)},${s * (1 - sq)})`, opacity: last ? 1 : clamp(1 + at('o', i), 0, 1) });
      if (last) break;
    }
    return fr;
  }
  T.motions = {};
  const bakedCache = new WeakMap();
  // Tactile.play(svgEl, 'bell', { sound: true }) — layers are <g data-rig="name">.
  T.play = function (svg, specOrName, o = {}) {
    const spec = typeof specOrName === 'string' ? T.motions[specOrName] : specOrName;
    if (!svg || !spec) return;
    if (o.sound !== false && spec.sound) {
      for (const s of spec.sound) T.sfx(s.m, { el: svg, pointer: o.pointer, pitch: s.p || 1, gain: (s.v ?? 1) * (o.volume ?? 0.8), delay: s.t, sweep: s.sweep || 0, surround: 0.22 });
    }
    if (reduced()) return;
    let baked = bakedCache.get(spec); if (!baked) bakedCache.set(spec, (baked = T.bake(spec)));
    const n = Math.round((spec.ms / 1000) * RATE) + 1;
    for (const [name, L] of Object.entries(spec.layers)) {
      const kf = frames(baked[name], n);
      svg.querySelectorAll(`[data-rig="${name}"]`).forEach((el) => {
        el.style.transformBox = 'view-box';
        el.style.transformOrigin = `${(L.origin[0] / 24) * 100}% ${(L.origin[1] / 24) * 100}%`;
        if (el._anim) el._anim.cancel();
        el._anim = el.animate(kf, { duration: spec.ms, easing: 'linear' });
      });
    }
  };

  /* --------------------------------------------------------- shape generators */
  // 3D keycap mascot (Keeby). face: smile | wink | dead | meh | flat | none, legend text optional.
  const CAPS = {
    orange: ['#FFB25C', '#FF8A1F', '#F06A0C', '#B8470A', '#8E3506'],
    grey:   ['#F4F4F5', '#D9D9DC', '#BDBDC1', '#8E8E93', '#6B6B70'],
    cream:  ['#FFF6E6', '#F2E4C6', '#E1CDA5', '#B59F78', '#8F7B57'],
    ink:    ['#5A5A5E', '#3A3A3D', '#2A2A2C', '#161617', '#0B0B0C'],
  };
  // Any brand hex -> [hi, top, side, edge, deep] keycap ramp (HSL lightness steps, warmer/darker skirt).
  T.capPalette = function (hex) {
    const n = parseInt(hex.replace('#', ''), 16), r = (n >> 16) / 255, gg = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
    const mx = Math.max(r, gg, b), mn = Math.min(r, gg, b), l = (mx + mn) / 2, d = mx - mn;
    const sat = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
    let h = 0; if (d) h = mx === r ? ((gg - b) / d) % 6 : mx === gg ? (b - r) / d + 2 : (r - gg) / d + 4; h = (h * 60 + 360) % 360;
    const hsl = (dl, ds, dh = 0) => `hsl(${(h + dh).toFixed(0)} ${(clamp(sat + ds, 0, 1) * 100).toFixed(0)}% ${(clamp(l + dl, .04, .97) * 100).toFixed(0)}%)`;
    return [hsl(.16, -.05, 6), hsl(0, 0), hsl(-.07, .02, -4), hsl(-.2, .02, -8), hsl(-.3, 0, -10)];
  };
  T.keycap = function (o = {}) {
    const [hi, top, side, edge, deep] = CAPS[o.color] || (Array.isArray(o.color) ? o.color : typeof o.color === 'string' && o.color[0] === '#' ? T.capPalette(o.color) : CAPS.orange);
    const id = 'kc' + Math.random().toString(36).slice(2, 7), size = o.size || 96, face = o.face ?? 'smile';
    const ink = o.ink || (o.color === 'grey' || o.color === 'cream' ? 'rgba(80,80,86,.75)' : 'rgba(255,255,255,.92)');
    const F = {
      smile: `<circle cx="38" cy="40" r="4.6" fill="${ink}"/><circle cx="62" cy="40" r="4.6" fill="${ink}"/><path d="M36 54q14 12 28 0" fill="none" stroke="${ink}" stroke-width="5" stroke-linecap="round"/>`,
      wink:  `<path d="M33 41h10" stroke="${ink}" stroke-width="4.6" stroke-linecap="round"/><circle cx="62" cy="40" r="4.6" fill="${ink}"/><path d="M36 54q14 12 28 0" fill="none" stroke="${ink}" stroke-width="5" stroke-linecap="round"/>`,
      dead:  `<path d="M33 35l9 9m0-9l-9 9M58 35l9 9m0-9l-9 9" stroke="${ink}" stroke-width="4" stroke-linecap="round"/><path d="M40 58h20" stroke="${ink}" stroke-width="4.6" stroke-linecap="round"/>`,
      meh:   `<path d="M32 41h11M57 41h11" stroke="${ink}" stroke-width="4.6" stroke-linecap="round"/><path d="M42 57h16" stroke="${ink}" stroke-width="4.6" stroke-linecap="round"/>`,
      flat:  `<circle cx="38" cy="42" r="4.2" fill="${ink}"/><circle cx="62" cy="42" r="4.2" fill="${ink}"/><path d="M41 57h18" stroke="${ink}" stroke-width="4.6" stroke-linecap="round"/>`,
      sleep: `<path d="M32 42q6 5 12 0M56 42q6 5 12 0" fill="none" stroke="${ink}" stroke-width="4.4" stroke-linecap="round"/><circle cx="50" cy="58" r="3.4" fill="${ink}"/>`,
      focus: `<path d="M33 39.5l9 1.2M67 39.5l-9 1.2" stroke="${ink}" stroke-width="4" stroke-linecap="round"/><circle cx="39" cy="45" r="3.6" fill="${ink}"/><circle cx="61" cy="45" r="3.6" fill="${ink}"/><path d="M43 58h14" stroke="${ink}" stroke-width="4.6" stroke-linecap="round"/>`,
      wow: `<circle cx="38" cy="40" r="5" fill="${ink}"/><circle cx="62" cy="40" r="5" fill="${ink}"/><ellipse cx="50" cy="58" rx="5.5" ry="6.5" fill="${ink}"/>`,
      none: '',
    }[face] || '';
    const legend = o.legend ? `<text x="50" y="${face === 'none' ? 52 : 80}" text-anchor="middle" font-family="Nunito,Inter,system-ui" font-weight="800" font-size="${face === 'none' ? 22 : 12}" fill="${ink}">${o.legend}</text>` : '';
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="${size}" height="${size}" class="t-keycap" style="overflow:visible;filter:drop-shadow(0 ${size * .05}px ${size * .05}px rgba(0,0,0,.22))" role="img" aria-label="${o.label || 'keycap'}">
<defs>
 <linearGradient id="${id}s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${side}"/><stop offset="1" stop-color="${deep}"/></linearGradient>
 <linearGradient id="${id}t" x1="0" y1="0" x2=".3" y2="1"><stop offset="0" stop-color="${hi}"/><stop offset=".55" stop-color="${top}"/><stop offset="1" stop-color="${side}"/></linearGradient>
 <radialGradient id="${id}g" cx=".35" cy=".2" r=".7"><stop offset="0" stop-color="#fff" stop-opacity=".55"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
</defs>
<g>
 <rect x="6" y="8" width="88" height="86" rx="22" fill="url(#${id}s)"/>
 <rect x="6" y="8" width="88" height="86" rx="22" fill="none" stroke="${edge}" stroke-opacity=".5"/>
 <g class="t-keycap-top">
  <rect x="13" y="10" width="74" height="72" rx="17" fill="url(#${id}t)"/>
  <rect x="13" y="10" width="74" height="72" rx="17" fill="url(#${id}g)"/>
  <rect x="13.5" y="10.5" width="73" height="71" rx="16.5" fill="none" stroke="#fff" stroke-opacity=".45"/>
  ${F}${legend}
 </g>
</g></svg>`;
  };

  // Glass icon recipe (Jiggicons "glass" style), from 2 layers of 24-unit paths:
  // back = the dark structural part, front = the frosted pane. Builds: dark gradient back,
  // masked so front overlap is cut, blurred copy of back seen *through* the front, translucent
  // front gradient, top white sheen. layers: { back: [d...], front: [d...] }
  T.glass = function (layers, id = 'g' + Math.random().toString(36).slice(2, 7), tint) {
    const tt = tint || ['#e2e2e6', '#a4a4ac'];
    const backList = (layers.back && layers.back.length) ? layers.back : layers.ghost ? (layers.front || []).map((d) => ({ d, t: 'translate(-1.4 -1.8)' })) : [];
    const back = backList.map((d) => typeof d === 'string' ? `<path fill-rule="evenodd" d="${d}"/>` : `<path fill-rule="evenodd" d="${d.d}" transform="${d.t}"/>`).join('');
    const front = (layers.front || []).map((d) => `<path fill-rule="evenodd" d="${d}"/>`).join('');
    return `<defs>
<linearGradient id="${id}-b" x1="0" y1="2" x2="0" y2="22" gradientUnits="userSpaceOnUse"><stop stop-color="${tt[2] || '#5b5b5f'}"/><stop offset="1" stop-color="${tt[3] || '#161617'}"/></linearGradient>
<linearGradient id="${id}-f" x1="0" y1="3" x2="0" y2="21" gradientUnits="userSpaceOnUse"><stop stop-color="${tt[0]}" stop-opacity=".72"/><stop offset="1" stop-color="${tt[1]}" stop-opacity=".78"/></linearGradient>
<linearGradient id="${id}-h" x1="0" y1="3" x2="0" y2="13" gradientUnits="userSpaceOnUse"><stop stop-color="#fff" stop-opacity=".9"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
<mask id="${id}-out" maskUnits="userSpaceOnUse" x="-12" y="-12" width="48" height="48"><rect x="-12" y="-12" width="48" height="48" fill="#fff"/><g fill="#000">${front}</g></mask>
<mask id="${id}-in" maskUnits="userSpaceOnUse" x="-12" y="-12" width="48" height="48"><g fill="#fff">${front}</g></mask>
<filter id="${id}-blur" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="1.6"/></filter>
<clipPath id="${id}-top"><rect x="0" y="0" width="24" height="11"/></clipPath>
</defs>
<g mask="url(#${id}-out)" fill="url(#${id}-b)">${back}</g>
<g mask="url(#${id}-in)"><g filter="url(#${id}-blur)" fill="url(#${id}-b)">${back}</g></g>
<g fill="url(#${id}-f)" stroke="#000" stroke-opacity=".14" stroke-width=".5">${front}</g>
<g fill="url(#${id}-h)" opacity=".55" clip-path="url(#${id}-top)">${front}</g>`;
  };

  // Hand-drawn arrow + label for "try typing!" style callouts. Seeded jitter so it
  // looks drawn but stays identical between renders.
  T.scribble = function (o = {}) {
    const w = o.width || 220, h = o.height || 64, dir = o.dir || 'left-up', seed0 = o.seed || 7;
    let s = seed0; const j = (a) => (((s = (s * 9301 + 49297) % 233280) / 233280) - 0.5) * a;
    const color = o.color || 'currentColor';
    const A = { 'left-up': [[28, 40], [8, 12]], 'right-up': [[w - 28, 40], [w - 8, 12]], 'left-down': [[28, 22], [8, 52]], 'right-down': [[w - 28, 22], [w - 8, 52]], left: [[30, 32], [6, 32]] }[dir];
    const [[x1, y1], [x2, y2]] = A, mx = (x1 + x2) / 2 + j(6), my = (y1 + y2) / 2 + j(6);
    const ang = Math.atan2(y2 - my, x2 - mx), hl = 9;
    const head = (da) => `M${x2 + j(1)} ${y2 + j(1)}L${(x2 - hl * Math.cos(ang + da)).toFixed(1)} ${(y2 - hl * Math.sin(ang + da)).toFixed(1)}`;
    const textX = dir.startsWith('left') ? 40 : 8, anchor = 'start';
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" class="t-scribble" aria-hidden="true">
<g fill="none" stroke="${color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
<path d="M${x1} ${y1}Q${mx} ${my} ${x2} ${y2}"/><path d="M${x1 + 0.8} ${y1 + 0.6}Q${mx + j(2)} ${my + j(2)} ${x2 + 0.5} ${y2 + 0.4}" opacity=".5"/>
<path d="${head(0.55)}"/><path d="${head(-0.55)}"/></g>
<text x="${dir.startsWith('left') ? textX : w - 40}" y="${h / 2 + 8}" text-anchor="${dir.startsWith('left') ? anchor : 'end'}" font-family="'Gochi Hand','Virgil','Comic Neue',cursive" font-size="${o.size || 24}" fill="${color}" transform="rotate(${o.tilt ?? -3} ${w / 2} ${h / 2})">${o.text || 'try it!'}</text></svg>`;
  };

  /* ------------------------------------------------------------------ layout */
  // Pinned horizontal track: vertical scroll drives translateX. section gets the
  // height = viewport + overflow so scroll distance == horizontal distance.
  T.hscroll = function (section, track) {
    const stage = section.firstElementChild;
    stage.style.position = 'sticky'; stage.style.top = '0'; stage.style.height = '100dvh'; stage.style.overflow = 'hidden';
    track.style.willChange = 'transform';
    let max = 0, start = 0, raf = 0, last = -1;
    const apply = () => {
      const y = clamp(scrollY - start, 0, max);
      const v = Math.round(y * 1000) / 1000;
      if (v !== last) { last = v; track.style.transform = `translate3d(${-v}px,0,0)`; const pr = max ? (v / max).toFixed(4) : 0; section.style.setProperty('--progress', pr); document.documentElement.style.setProperty('--progress', pr); }
    };
    const measure = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => {
      max = Math.max(0, track.scrollWidth - stage.clientWidth);
      start = section.getBoundingClientRect().top + scrollY;
      section.style.height = stage.clientHeight + max + 'px'; apply();
    }); };
    if (reduced() || matchMedia('(max-width: 760px)').matches) { track.style.flexWrap = 'wrap'; stage.style.position = 'static'; stage.style.height = 'auto'; return () => {}; }
    const ro = new ResizeObserver(measure); ro.observe(stage); ro.observe(track);
    addEventListener('scroll', apply, { passive: true }); measure();
    return () => { ro.disconnect(); removeEventListener('scroll', apply); };
  };

  // Live ticking counter: "12,127,725 thocks and counting". Tabular nums, eased bursts.
  T.counter = function (el, o = {}) {
    let v = o.start ?? (+el.dataset.counter || 0); const rate = o.perSecond ?? 3.2;
    const fmt = new Intl.NumberFormat(o.locale || 'en-US');
    el.style.fontVariantNumeric = 'tabular-nums';
    const tick = () => { v += Math.max(1, Math.round(rate * (0.4 + Math.random() * 1.2))); el.textContent = fmt.format(v); };
    el.textContent = fmt.format(v);
    const id = setInterval(tick, 1000); return () => clearInterval(id);
  };
  T.bump = (n = 1) => document.querySelectorAll('[data-counter]').forEach((el) => {
    const v = parseInt(el.textContent.replace(/\D/g, ''), 10) + n; el.textContent = v.toLocaleString('en-US');
  });

  // Countdown chips: 01d 12h 04m 33s 95 (centiseconds give it life).
  T.countdown = function (el, deadline) {
    const end = +new Date(deadline), cells = el.querySelectorAll('[data-unit]');
    const pad = (n) => String(n).padStart(2, '0');
    const f = () => {
      let ms = Math.max(0, end - Date.now());
      const parts = { d: Math.floor(ms / 864e5), h: Math.floor(ms / 36e5) % 24, m: Math.floor(ms / 6e4) % 60, s: Math.floor(ms / 1e3) % 60, cs: Math.floor(ms / 10) % 100 };
      cells.forEach((c) => (c.firstChild.nodeValue = pad(parts[c.dataset.unit])));
      if (ms > 0) requestAnimationFrame(f);
    };
    f();
  };


  /* ------------------------------------------------------------ rigged icon set */
  // One drawing -> five styles. Shapes: { l: layer, d: path, k: 'front'|'back', open: bool, cut: bool }
  // front = the main readable mass, back = structure behind it, open = stroke-only,
  // cut = knock-out line drawn over a filled front in solid/tonal styles.
  const poly = (pts) => 'M' + pts.map((p) => p.map((v) => v.toFixed(2)).join(' ')).join('L') + 'Z';
  const starD = (() => { const pts = []; for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + (i * Math.PI) / 5, r = i % 2 ? 4 : 9; pts.push([12 + r * Math.cos(a), 12.6 + r * Math.sin(a)]); } return poly(pts); })();
  const gearD = (() => { const pts = [], n = 8; for (let i = 0; i < n * 4; i++) { const a = (i / (n * 4)) * TAU - Math.PI / 2, r = [9, 9, 7, 7][i % 4]; pts.push([12 + r * Math.cos(a + 0.12), 12 + r * Math.sin(a + 0.12)]); } return poly(pts); })();
  const circ = (cx, cy, r) => `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;
  T.ICONS = {
    bell:   { layers: { body: {}, clapper: { parent: 'body' } }, shapes: [
      { l: 'body', d: 'M6 16.5V11a6 6 0 0 1 12 0v5.5l1.6 2.2H4.4z', k: 'front' },
      { l: 'body', d: 'M10.5 4.9v-.4a1.5 1.5 0 0 1 3 0v.4', k: 'back', open: true },
      { l: 'clapper', d: 'M10 19.8a2 2 0 0 0 4 0z', k: 'back' } ] },
    heart:  { layers: { body: {} }, shapes: [
      { l: 'body', d: 'M12 20.2S4.5 15.6 4.5 10A4.2 4.2 0 0 1 12 7.4 4.2 4.2 0 0 1 19.5 10c0 5.6-7.5 10.2-7.5 10.2z', k: 'front' } ], ghost: true },
    rocket: { layers: { body: {}, flame: { parent: 'body' } }, shapes: [
      { l: 'body', d: 'M12 2.8c3 2 4.6 5.6 4.6 9.6L15 16H9l-1.6-3.6C7.4 8.4 9 4.8 12 2.8z', k: 'front' },
      { l: 'body', d: 'M7.6 12.4 4.8 15.6l3.4.6zM16.4 12.4l2.8 3.2-3.4.6z', k: 'back' },
      { l: 'body', d: circ(12, 9.6, 1.7), k: 'back', cut: true },
      { l: 'flame', d: 'M10.4 17.4q1.6 4.2 1.6 4.4 0-.2 1.6-4.4z', k: 'back' } ] },
    send:   { layers: { body: {} }, shapes: [
      { l: 'body', d: 'M3.4 11.2 20.6 3.8l-6.9 16.6-2.6-6.7z', k: 'front' },
      { l: 'body', d: 'M11.1 13.7 20.6 3.8', k: 'back', open: true, cut: true } ], ghost: true },
    trash:  { layers: { lid: {}, body: {} }, shapes: [
      { l: 'lid', d: 'M4 6.4h16M9.4 6.4V4.6h5.2v1.8', k: 'back', open: true },
      { l: 'body', d: 'M5.9 8.6h12.2l-1 11a1.6 1.6 0 0 1-1.6 1.4H8.5a1.6 1.6 0 0 1-1.6-1.4z', k: 'front' },
      { l: 'body', d: 'M10 11.6v6M14 11.6v6', k: 'back', open: true, cut: true } ] },
    gear:   { layers: { body: {} }, shapes: [
      { l: 'body', d: gearD, k: 'front' }, { l: 'body', d: circ(12, 12, 2.8), k: 'back', cut: true } ] },
    check:  { layers: { body: {} }, shapes: [
      { l: 'body', d: circ(12, 12, 9), k: 'front' }, { l: 'body', d: 'M8 12.3l2.7 2.7L16 9.5', k: 'back', open: true, cut: true } ] },
    lock:   { layers: { shackle: {}, body: {} }, shapes: [
      { l: 'shackle', d: 'M8 10.4V8a4 4 0 0 1 8 0v2.4', k: 'back', open: true },
      { l: 'body', d: 'M6.6 10.4h10.8a1.6 1.6 0 0 1 1.6 1.6v7.4a1.6 1.6 0 0 1-1.6 1.6H6.6A1.6 1.6 0 0 1 5 19.4V12a1.6 1.6 0 0 1 1.6-1.6z', k: 'front' },
      { l: 'body', d: 'M12 14.2v2.6', k: 'back', open: true, cut: true } ] },
    mail:   { layers: { body: {}, flap: { parent: 'body' } }, shapes: [
      { l: 'body', d: 'M5 5.8h14a1.6 1.6 0 0 1 1.6 1.6v9.2a1.6 1.6 0 0 1-1.6 1.6H5a1.6 1.6 0 0 1-1.6-1.6V7.4A1.6 1.6 0 0 1 5 5.8z', k: 'front' },
      { l: 'flap', d: 'M3.9 6.9l8.1 6.2 8.1-6.2', k: 'back', open: true, cut: true } ] },
    coin:   { layers: { body: {} }, shapes: [
      { l: 'body', d: circ(12, 12, 8.6), k: 'front' },
      { l: 'body', d: 'M14.4 9.4c-.5-.8-1.4-1.2-2.4-1.2-1.4 0-2.5.7-2.5 1.8 0 2.6 5.1 1.4 5.1 4 0 1.1-1.2 1.9-2.6 1.9-1.1 0-2.1-.4-2.7-1.2M12 6.8v1.4M12 15.9v1.3', k: 'back', open: true, cut: true } ] },
    star:   { layers: { body: {} }, shapes: [{ l: 'body', d: starD, k: 'front' }], ghost: true },
    key:    { layers: { base: {}, top: { parent: 'base' } }, shapes: [
      { l: 'base', d: 'M6.4 5h11.2A2.4 2.4 0 0 1 20 7.4v9.2a2.4 2.4 0 0 1-2.4 2.4H6.4A2.4 2.4 0 0 1 4 16.6V7.4A2.4 2.4 0 0 1 6.4 5z', k: 'back' },
      { l: 'top', d: 'M8 6.4h8a1.6 1.6 0 0 1 1.6 1.6v5.6a1.6 1.6 0 0 1-1.6 1.6H8a1.6 1.6 0 0 1-1.6-1.6V8A1.6 1.6 0 0 1 8 6.4z', k: 'front', cut: true } ] },
  };
  T.VARIANTS = ['outline', 'solid', 'duotone', 'tonal', 'glass'];

  function layerBody(shapes, variant, uid, ghost, tint) {
    const P = (s, a) => `<path d="${s.d}" ${a}/>`;
    if (variant === 'glass') {
      const back = shapes.filter((s) => s.k === 'back' && !s.open).map((s) => s.d);
      const front = shapes.filter((s) => s.k === 'front').map((s) => s.d);
      const lines = shapes.filter((s) => s.open).map((s) => P(s, `fill="none" stroke="${s.cut ? 'rgba(255,255,255,.9)' : 'url(#' + uid + '-b)'}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"`)).join('');
      return T.glass({ back, front, ghost }, uid, tint) + lines;
    }
    return shapes.map((s) => {
      const line = (c, w) => P(s, `fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"`);
      if (variant === 'outline') return line('currentColor', 1.5);
      if (variant === 'duotone') return (s.open ? '' : P(s, 'fill="currentColor" fill-opacity=".2" fill-rule="evenodd"')) + line('currentColor', 1.5);
      if (variant === 'tonal') {
        if (s.open) return line('currentColor', 1.7);
        return P(s, `fill="currentColor" fill-rule="evenodd" fill-opacity="${s.cut ? .6 : s.k === 'front' ? .32 : 1}"`);
      }
      // solid: masses filled, details knocked out
      const knock = 'var(--t-knock,#fff)';
      if (s.open) return line(s.cut ? knock : 'currentColor', s.cut ? 1.6 : 2);
      return P(s, `fill="${s.cut ? knock : 'currentColor'}" fill-rule="evenodd"`);
    }).join('');
  }
  // Tactile.icon('bell', { variant:'glass', size:24, motion:true }) -> <svg> string with data-rig groups.
  let iconSeq = 0;
  T.icon = function (name, o = {}) {
    const def = T.ICONS[name]; if (!def) return '';
    const variant = o.variant || 'outline', size = o.size || 24, uid = 'ti' + iconSeq++;
    const build = (layer) => {
      const kids = Object.entries(def.layers).filter(([, v]) => v.parent === layer).map(([k]) => build(k)).join('');
      const shapes = def.shapes.filter((s) => s.l === layer);
      return `<g data-rig="${layer}">${layerBody(shapes, variant, uid + layer, def.ghost, o.tint)}${kids}</g>`;
    };
    const roots = Object.entries(def.layers).filter(([, v]) => !v.parent).map(([k]) => build(k)).join('');
    const label = o.title ? `role="img" aria-label="${o.title}"` : 'aria-hidden="true"';
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="${size}" height="${size}" data-icon="${name}" data-variant="${variant}" ${o.motion === false ? '' : `data-motion="${name}"`} ${label} style="overflow:visible">${roots}</svg>`;
  };
  // Fill every <i data-icon="bell" data-variant="glass"></i> placeholder.
  T.icons = function (root = document) {
    root.querySelectorAll('i[data-icon]').forEach((el) => {
      el.outerHTML = T.icon(el.dataset.icon, { variant: el.dataset.variant, size: +el.dataset.size || 24, title: el.dataset.title, motion: el.dataset.motion !== 'off' });
    });
  };

  /* ------------------------------------------------------ photo stand-ins
   * slideshow-style mocks need real-looking imagery. Use real photos when you have them.
   * Otherwise Tactile.photo(seed, { hue, kind:'scene'|'object'|'portrait', w, h }) gives a soft,
   * grainy, lit "photo" as a data URL, deterministic per seed. Tactile.avatar(seed) gives a face chip.
   */
  const rngOf = (seed) => { let s = (Math.abs(seed | 0) % 2147483646) + 1; return () => (s = (s * 16807) % 2147483647) / 2147483647; };
  const svgURL = (svg) => 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
  T.photo = function (seed = 1, o = {}) {
    const r = rngOf(seed * 7919), w = o.w || 400, h = o.h || 500, hue = o.hue ?? Math.floor(r() * 360), kind = o.kind || 'scene';
    const c = (dh, s, l, a = 1) => `hsla(${(hue + dh + 360) % 360},${s}%,${l}%,${a})`;
    let blobs = '';
    for (let i = 0; i < 5; i++) blobs += `<ellipse cx="${r() * w}" cy="${r() * h}" rx="${w * (.2 + r() * .35)}" ry="${h * (.12 + r() * .25)}" fill="${c(r() * 60 - 30, 35 + r() * 35, 45 + r() * 35, .75)}"/>`;
    let subject = '';
    // object = one lit product on a surface: pebble/vase, bowl or cup, chosen by seed
    if (kind === 'object') { const body = c(180, 18, 90), pick = Math.floor(r() * 3), cx = w / 2;
      const shape = [
        `<rect x="${w * .28}" y="${h * .38}" width="${w * .44}" height="${h * .42}" rx="${w * .2}"/>`,
        `<path d="M${w * .16} ${h * .6}h${w * .68}c0 ${h * .2}-${w * .14} ${h * .22}-${w * .34} ${h * .22}s-${w * .34}-${h * .02}-${w * .34}-${h * .22}z"/><ellipse cx="${cx}" cy="${h * .6}" rx="${w * .34}" ry="${h * .05}" fill="${c(30, 45, 55)}"/>`,
        `<rect x="${w * .3}" y="${h * .44}" width="${w * .34}" height="${h * .36}" rx="${w * .05}"/><path d="M${w * .64} ${h * .52}h${w * .05}a${w * .07} ${w * .07} 0 0 1 0 ${w * .14}h-${w * .05}" fill="none" stroke="${body}" stroke-width="${w * .035}"/>`][pick];
      subject = `<ellipse cx="${cx}" cy="${h * .81}" rx="${w * .34}" ry="${h * .04}" fill="rgba(0,0,0,.28)" filter="url(#b2)"/>
      <g fill="${body}">${shape}</g><g fill="url(#sh)">${shape}</g>`; }
    // portrait = a back-lit, slightly out-of-focus head and shoulders, so it reads as a photo, not a clip-art face
    if (kind === 'portrait') { const dk = c(200, 18, 14), x = w * (.42 + r() * .16);
      subject = `<g filter="url(#b3)"><ellipse cx="${x}" cy="${h * 1.06}" rx="${w * .4}" ry="${h * .34}" fill="${dk}"/>
      <path d="M${x - w * .07} ${h * .58}h${w * .14}v${h * .14}h-${w * .14}z" fill="${dk}"/>
      <ellipse cx="${x}" cy="${h * .47}" rx="${w * .15}" ry="${h * .14}" fill="${dk}"/>
      <ellipse cx="${x - w * .01}" cy="${h * .4}" rx="${w * .17}" ry="${h * .12}" fill="${c(20, 25, 10)}"/></g>
      <ellipse cx="${x + w * .12}" cy="${h * .46}" rx="${w * .03}" ry="${h * .1}" fill="${c(30, 60, 85, .5)}" filter="url(#b2)"/>`; }
    return svgURL(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" preserveAspectRatio="xMidYMid slice">
      <defs><linearGradient id="g" x2="0" y2="1"><stop offset="0" stop-color="${c(0, 30, 86)}"/><stop offset="1" stop-color="${c(20, 30, 62)}"/></linearGradient>
      <radialGradient id="sh" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#fff" stop-opacity=".55"/><stop offset=".6" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".25"/></radialGradient>
      <filter id="b"><feGaussianBlur stdDeviation="${w / 12}"/></filter><filter id="b2"><feGaussianBlur stdDeviation="${w / 40}"/></filter><filter id="b3"><feGaussianBlur stdDeviation="${w / 160}"/></filter>
      <filter id="n"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="2" seed="${seed}"/><feColorMatrix values="0 0 0 0 .5  0 0 0 0 .5  0 0 0 0 .5  0 0 0 .5 0"/></filter></defs>
      <rect width="100%" height="100%" fill="url(#g)"/><g filter="url(#b)">${blobs}</g>${subject}
      <rect width="100%" height="100%" filter="url(#n)" opacity=".22" style="mix-blend-mode:overlay"/></svg>`);
  };
  T.avatar = function (seed = 1) {
    const r = rngOf(seed * 104729), skin = ['#f1c7a5', '#e0a77f', '#c68a62', '#9b6544', '#6e4630'][Math.floor(r() * 5)];
    const hair = ['#2a1d16', '#4a3020', '#121212', '#7a5132', '#c9a26b'][Math.floor(r() * 5)], bg = `hsl(${Math.floor(r() * 360)},40%,82%)`;
    return svgURL(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="${bg}"/>
      <ellipse cx="16" cy="33" rx="12" ry="9" fill="hsl(${Math.floor(r() * 360)},25%,35%)"/><ellipse cx="16" cy="15" rx="6.2" ry="7" fill="${skin}"/>
      <path d="M9.6 15c-.6-6 3-9 6.6-9s7 2.6 6.2 9c-1-3-3-4.6-6.4-4.6S10.6 12 9.6 15z" fill="${hair}"/></svg>`);
  };

  /* -------------------------------------------------------------- auto wiring */
  T.bind = function (root = document) {
    T.icons(root);
    root.querySelectorAll('[data-keycap]').forEach((el) => {
      if (el.dataset.bound) return; el.dataset.bound = 1;
      const [color, face] = el.dataset.keycap.split(' ');
      el.innerHTML = T.keycap({ color: color || 'orange', face: face || 'smile', size: +el.dataset.size || 80, legend: el.dataset.legend });
    });
    root.querySelectorAll('[data-counter]').forEach((el) => { if (!el.dataset.bound) { el.dataset.bound = 1; T.counter(el); } });
    root.querySelectorAll('[data-hscroll]').forEach((sec) => { if (!sec.dataset.bound) { sec.dataset.bound = 1; T.hscroll(sec, sec.querySelector('[data-track]')); } });
    // <div class="t-tabs" data-tabs><button data-tab="a">  +  <div data-panel="a">. Panels are looked up document-wide.
    root.querySelectorAll('[data-tabs]').forEach((bar) => {
      if (bar.dataset.bound) return; bar.dataset.bound = 1;
      const tabs = [...bar.querySelectorAll('[data-tab]')];
      const pick = (t) => tabs.forEach((b) => { const on = b === t; b.setAttribute('aria-selected', on);
        document.querySelectorAll(`[data-panel="${b.dataset.tab}"]`).forEach((p) => { p.hidden = !on; if (on) T.stream(p, true); }); });
      bar.setAttribute('role', 'tablist'); tabs.forEach((b) => { b.setAttribute('role', 'tab'); b.addEventListener('click', (e) => { pick(b); T.ui('tick', b, e); }); });
      pick(tabs.find((b) => b.getAttribute('aria-selected') === 'true') || tabs[0]);
    });
    // <img data-photo="12" data-kind="portrait|object|scene" data-hue="20">  and  <img data-avatar="7">
    root.querySelectorAll('img[data-photo]').forEach((im) => { if (!im.getAttribute('src')) im.src = T.photo(+im.dataset.photo, { kind: im.dataset.kind, hue: im.dataset.hue ? +im.dataset.hue : undefined }); if (!im.alt) im.alt = ''; });
    root.querySelectorAll('img[data-avatar]').forEach((im) => { if (!im.getAttribute('src')) im.src = T.avatar(+im.dataset.avatar); if (!im.alt) im.alt = ''; });
    // <div data-stream="380"> reveals its children one by one the first time it scrolls into view (chat replies, feeds).
    root.querySelectorAll('[data-stream]').forEach((el) => {
      if (el.dataset.bound) return; el.dataset.bound = 1;
      new IntersectionObserver((ents, io) => ents.forEach((en) => { if (en.isIntersecting) { io.disconnect(); T.stream(el); } }), { threshold: .25 }).observe(el);
    });
    if (root._tactileBound) return; root._tactileBound = true;
    root.addEventListener('pointerdown', (e) => {
      const m = e.target.closest('[data-motion]');
      if (m) { const svg = m.tagName === 'svg' ? m : m.querySelector('svg'); T.play(svg, m.dataset.motion, { pointer: e }); }
      else { const s = e.target.closest('[data-ui-sound]'); if (s && s.dataset.uiSound !== 'hover') T.ui(s.dataset.uiSound, s, e); }
    });
    root.addEventListener('pointerover', (e) => {
      const m = e.target.closest('[data-motion-hover]');
      if (m && !m.contains(e.relatedTarget)) T.play(m.querySelector('svg') || m, m.dataset.motionHover, { sound: false });
      const s = e.target.closest('[data-ui-sound],[data-hover-sound]');
      if (s && !s.contains(e.relatedTarget)) T.ui('hover', s, e);
    });
    root.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.closest) {
        const m = e.target.closest('[data-motion]'); if (m) T.play(m.querySelector('svg') || m, m.dataset.motion);
      }
    });
  };

  T.stream = function (el, replay) {
    const step = +el.dataset.stream || 380;
    [...el.children].forEach((k, i) => { k.classList.remove('t-in'); if (replay) void k.offsetWidth; k.style.animationDelay = i * step + 'ms'; k.classList.add('t-in'); });
  };

  // Mute toggle button: <button data-mute-toggle> renders speaker + label.
  T.muteButton = function (btn) {
    const render = () => { btn.setAttribute('aria-pressed', String(!muted)); btn.dataset.state = muted ? 'off' : 'on';
      btn.innerHTML = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4z"/>${muted ? '<path d="M16 9.5l5 5m0-5l-5 5"/>' : '<path d="M16 9a4.5 4.5 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11"/>'}</svg><span>${muted ? 'Sound off' : 'Sound on'}</span>`; };
    btn.addEventListener('click', () => { T.mute(!muted); render(); if (!muted) T.ui('toggle', btn); });
    render();
  };

  /* ------------------------------------------------------- built-in motions */
  // Original choreography. Each: one idea, one main impulse, followers that lag.
  Object.assign(T.motions, {
    bell:   { ms: 1100, sound: [{ m: 'brass', t: .1, v: 1 }, { m: 'brass', t: .34, v: .35, p: 1.004 }],
              layers: { body: { origin: [12, 3.5], r: { push: [[-20, 0, .14], [9, .16, .32]], spring: [3.5, .26] } },
                        clapper: { origin: [12, 17], r: { follow: 'body.r', gain: 1.1, spring: [3, .3], relative: true } } } },
    heart:  { ms: 700, sound: [{ m: 'heartbeat', t: .02, v: 1 }, { m: 'heartbeat', t: .2, v: .7, p: 1.06 }],
              layers: { body: { origin: [12, 13], s: { push: [[.18, 0, .12], [.12, .18, .3]], spring: [6, .35] } } } },
    rocket: { ms: 1000, sound: [{ m: 'air', t: 0, v: .9, sweep: .25 }],
              layers: { body: { origin: [12, 12], x: { push: [[3, .05, .45]], spring: [3, .5] }, y: { push: [[-5, .05, .45]], spring: [3, .5] }, r: { push: [[-6, 0, .2]], spring: [4, .4] } },
                        flame: { origin: [7, 17], s: { push: [[.5, .02, .3]], spring: [7, .3] }, o: { push: [[-.4, .3, .6]] } } } },
    send:   { ms: 800, sound: [{ m: 'air', t: 0, v: .7, sweep: .3 }, { m: 'paper', t: .32, v: .5 }],
              layers: { body: { origin: [12, 12], x: { push: [[8, .02, .3]], spring: [5, .45] }, y: { push: [[-8, .02, .3]], spring: [5, .45] }, o: { push: [[-1, .12, .32]] } } } },
    trash:  { ms: 900, sound: [{ m: 'metal', t: .05, v: .7 }, { m: 'metal', t: .42, v: .9, p: .92 }],
              layers: { lid: { origin: [5, 6], y: { hold: [[-2.2, 0, .5, .1]], spring: [6, .4] }, r: { hold: [[-18, 0, .5, .1]], spring: [5, .35] } },
                        body: { origin: [12, 21], sq: { push: [[.06, .42, .55]], spring: [8, .3] } } } },
    gear:   { ms: 900, sound: [{ m: 'metal', t: .05, v: .6 }, { m: 'tick', t: .3, v: .5 }, { m: 'metal', t: .55, v: .5, p: 1.05 }],
              layers: { body: { origin: [12, 12], r: { turn: [[60, 0, .7]], spring: [3.2, .55] } } } },
    check:  { ms: 600, sound: [{ m: 'glass', t: .06, v: .8 }],
              layers: { body: { origin: [12, 12], s: { push: [[.22, 0, .18]], spring: [7, .3] } } } },
    lock:   { ms: 800, sound: [{ m: 'metal', t: .0, v: .6 }, { m: 'metal', t: .28, v: .9, p: .9 }],
              layers: { shackle: { origin: [12, 9], y: { push: [[-2.4, 0, .26]], spring: [7, .35] } }, body: { origin: [12, 18], sq: { push: [[.05, .26, .36]], spring: [9, .3] } } } },
    mail:   { ms: 900, sound: [{ m: 'paper', t: .04, v: .9 }, { m: 'paper', t: .3, v: .5, p: 1.08 }],
              layers: { flap: { origin: [12, 6], sq: { hold: [[.6, 0, .55, .12]], spring: [5, .4] } }, body: { origin: [12, 12], y: { push: [[-1.2, 0, .18]], spring: [6, .35] } } } },
    coin:   { ms: 900, sound: [{ m: 'coin', t: .05, v: 1 }],
              layers: { body: { origin: [12, 12], y: { push: [[-6, 0, .35]], spring: [4, .4] }, sq: { push: [[.7, 0, .35]], spring: [9, .3] } } } },
    star:   { ms: 900, sound: [{ m: 'glass', t: .05, v: .9 }, { m: 'glass', t: .22, v: .4, p: 1.5 }],
              layers: { body: { origin: [12, 12.5], r: { turn: [[72, 0, .5]], spring: [3.5, .45] }, s: { push: [[.25, 0, .3]], spring: [6, .3] } } } },
    key:    { ms: 260, sound: [{ m: 'thock', t: 0, v: 1 }, { m: 'release', t: .12, v: .6 }],
              layers: { top: { origin: [12, 12], y: { push: [[1.6, 0, .14]], spring: [18, .5] }, sq: { push: [[.04, 0, .1]] } } } },
  });

  g.Tactile = T;
  if (document.readyState !== 'loading') T.bind(); else document.addEventListener('DOMContentLoaded', () => T.bind());
})(window);
