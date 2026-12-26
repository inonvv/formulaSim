/**
 * road-sounds.js — everything you hear that is not the engine.
 *
 *   loose    stones or mud under the tyres
 *   squeal   tyres at the grip limit on asphalt
 *   strut    springs and dampers at work: rough road, or pressed into a dip
 *   scrape   the floor on the road
 *   air      hot exhaust gas rushing out under load
 * plus one-shots: a bump, a stone against the floor, a mud splash and the
 * sigh of hot gas when the throttle shuts.
 *
 * It reads the same surface state as the physics and the dust, so the sound
 * cannot differ from the picture. roadMix() is pure; RoadSounds only writes
 * its numbers into a small graph that hangs on the engine sound's master
 * (volume, mute and limiter come for free).
 */
import { G } from './vehicle-model.js';

/** Loudness of each sound. ESTIMATES until the user has chosen by ear. */
export const ROAD_LEVELS = { loose: 1.9, squeal: 0.6, strut: 3.2, scrape: 1.3, air: 0.28,
  thump: 1.3, stone: 1.5, splat: 2.8, sigh: 1.3 };
/** Squeal per tyre: [share of full loudness, pitch Hz]. A slick mostly scrubs. */
export const SQUEAL = { slick: [0.3, 520], semi: [0.8, 760], rally: [1, 900] };

const TAU = 0.05;             // s — parameter smoothing
const THUMP_GAP = 0.13;       // s between two bumps you can still tell apart
const HIT_GAP = 0.04;         // s between two stones or splashes
const DIP_G = 1.35;           // load at which a dip bottoms the springs audibly
const clamp01 = (v) => Math.min(1, Math.max(0, v || 0));

/** Load the road presses into the car [g]: 1 on the level, more in a dip, less over a crest. */
export function roadLoadG(circuit, s, v, reach = 12) {
  if (!circuit) return 1;
  const kv = (circuit.gradeAt(s + reach) - circuit.gradeAt(s - reach)) / (2 * reach);
  return Math.max(0, 1 + v * v * kv / G);
}

/** State → level of every continuous layer (0 = silent) and its pitch. */
export function roadMix(d) {
  const L = ROAD_LEVELS, v = Math.max(0, d.speedMps || 0), move = clamp01(v / 6), fast = clamp01(v / 40);
  const loadG = Number.isFinite(d.loadG) ? d.loadG : 1, press = Math.min(1.3, Math.max(0, loadG));
  const isLoose = d.kind === 'gravel' || d.kind === 'mud', mud = clamp01(d.mud);
  const [share, hz] = SQUEAL[d.tyre] ?? SQUEAL.slick;
  const over = clamp01(((d.usage || 0) - 0.82) / 0.2);
  return {
    loose: isLoose ? L.loose * move * (0.3 + 0.7 * fast) * press / 1.3 * (1 + 0.3 * mud) / 1.3 : 0,
    looseHz: (d.kind === 'mud' ? 300 : 1050 - 350 * mud) * (0.8 + 0.5 * fast),
    squeal: isLoose ? 0 : L.squeal * share * over * move * (d.wet ? 0.2 : 1) * Math.min(1, press),
    squealHz: hz * (0.92 + 0.12 * over + 0.06 * fast),
    strut: L.strut * move * clamp01((d.roughMm || 0) / 14 * (0.3 + 0.7 * fast) + 1.6 * Math.max(0, loadG - 1.1)),
    scrape: L.scrape * move * clamp01(Math.max(1.6 * (d.strike || 0), d.bottoming ? 0.6 : 0)),
    air: L.air * clamp01(d.load) * clamp01(d.rpm01),
  };
}

/** True on the frame the throttle shuts after pulling at revs. `mem` holds the arming. */
export function airRelease(mem, load, rpm01) {
  if (load > 0.5) { mem.armed = rpm01 > 0.4; return false; }
  if (load > 0.1 || !mem.armed) return false;
  mem.armed = false;
  return true;
}

export class RoadSounds {
  /** @param engine EngineAudio — its context, noise buffer and master are shared. */
  constructor(engine) {
    this.engine = engine;
    this.nodes = null;
    this.count = { thump: 0, stone: 0, splat: 0, sigh: 0 };   // for the checks
    this._air = { armed: false };
    this._bump = [0, 0];
    this._lastThump = this._lastHit = -1;
    this._inDip = false;
    this._rng = Math.random;
  }

  _build() {
    const { ctx, nodes: eng } = this.engine;
    const layer = (src, type, hz, q) => {
      const f = ctx.createBiquadFilter(), g = ctx.createGain();
      f.type = type; f.frequency.value = hz; f.Q.value = q;
      g.gain.value = 0;
      src.forEach(s => s.connect(f));
      f.connect(g); g.connect(eng.masterGain);
      return { f, g };
    };
    const noise = () => { const s = ctx.createBufferSource(); s.buffer = eng.noiseBuffer; s.loop = true; s.start(0, this._rng()); return s; };
    const tone = (cents) => { const o = ctx.createOscillator(); o.type = 'sawtooth'; o.detune.value = cents; o.start(); return o; };
    const tones = [tone(0), tone(24)];
    this.nodes = {
      loose:  layer([noise()], 'bandpass', 900, 0.7),
      squeal: layer(tones, 'bandpass', 1500, 3),
      strut:  layer([noise()], 'bandpass', 85, 1.4),
      scrape: layer([noise()], 'bandpass', 2700, 2.2),
      air:    layer([noise()], 'bandpass', 2300, 0.8),
      tones,
    };
  }

  /** One frame. `d` = null when paused: silence, no events. */
  update(dt, d) {
    const { ctx } = this.engine;
    if (!ctx || !this.engine.nodes) return;               // sound not unlocked yet
    if (!this.nodes) this._build();
    const n = this.nodes, t = ctx.currentTime, r = this._rng;
    const set = (p, v, tau = TAU) => p.setTargetAtTime(v, t, tau);
    if (!d) {
      for (const k of ['loose', 'squeal', 'strut', 'scrape', 'air']) set(n[k].g.gain, 0);
      return;
    }
    const m = roadMix(d);
    // Stones and ruts are never even: the level flickers a little every frame.
    set(n.loose.g.gain, m.loose * (0.65 + 0.7 * r()), 0.02);
    set(n.loose.f.frequency, m.looseHz);
    set(n.strut.g.gain, m.strut * (0.6 + 0.8 * r()), 0.03);
    set(n.scrape.g.gain, m.scrape * (0.3 + 1.4 * r()), 0.02);
    set(n.air.g.gain, m.air);
    // The rubber sticks and slips: pitch and loudness waver.
    set(n.squeal.g.gain, m.squeal * (0.8 + 0.4 * r()));
    const hz = m.squealHz * (0.985 + 0.03 * r());
    for (const o of n.tones) set(o.frequency, hz, 0.08);
    set(n.squeal.f.frequency, hz * 1.9);

    this._events(dt, d, t);
  }

  _events(dt, d, t) {
    const L = ROAD_LEVELS, r = this._rng, v = d.speedMps || 0, fast = clamp01(v / 30);
    // Bump: the top of the body movement the picture shows.
    const [b0, b1] = this._bump, b = d.bumpM || 0;
    this._bump = [b1, b];
    const top = v > 3 && b1 > b0 && b1 > b && b1 > 0.0012;
    const dip = v > 3 && (d.loadG ?? 1) > DIP_G;
    if ((top || (dip && !this._inDip)) && t - this._lastThump >= THUMP_GAP) {
      const hard = dip && !this._inDip ? clamp01(d.loadG - 0.7) : clamp01(b1 / 0.008) * (0.4 + 0.6 * fast);
      this._lastThump = t;
      this._thump(t, L.thump * Math.max(0.15, hard));
    }
    this._inDip = dip;
    // Stones thrown at the floor, mud thrown at the arches: random, up to a rate.
    const free = t - this._lastHit >= HIT_GAP;
    if (free && d.kind === 'gravel' && r() < 26 * fast * (0.3 + 0.7 * clamp01(d.dust)) * dt) this._burst('stone', t, 'bandpass', 2200 + 3200 * r(), 5, L.stone * (0.3 + 0.7 * r()), 0.03);
    if (free && d.kind === 'mud' && r() < 12 * fast * (0.3 + 0.7 * clamp01(d.mud)) * dt) this._burst('splat', t, 'lowpass', 320 + 420 * r(), 1.5, L.splat * (0.3 + 0.7 * r()), 0.14);
    if (airRelease(this._air, d.load || 0, d.rpm01 || 0)) this._burst('sigh', t, 'bandpass', 1900, 0.9, L.sigh, 0.45);
  }

  /** Filtered noise with a fast attack and a decay over `len` seconds. */
  _burst(name, t, type, hz, q, level, len) {
    const { ctx, nodes: eng } = this.engine;
    const src = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    src.buffer = eng.noiseBuffer;
    f.type = type;
    f.frequency.setValueAtTime(hz, t);
    f.frequency.exponentialRampToValueAtTime(hz * 0.55, t + len);
    f.Q.setValueAtTime(q, t);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, level), t + Math.min(0.02, len * 0.15));
    g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    src.connect(f); f.connect(g); g.connect(eng.masterGain);
    src.start(t, this._rng() * 0.5);
    src.stop(t + len + 0.02);
    if (name !== 'sigh') this._lastHit = t;
    this.count[name]++;
  }

  /** Spring and damper: a low knock, then the oil hiss of the damper. */
  _thump(t, level) {
    const { ctx, nodes: eng } = this.engine;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(135, t);
    o.frequency.exponentialRampToValueAtTime(52, t + 0.12);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(level, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.17);
    o.connect(g); g.connect(eng.masterGain);
    o.start(t); o.stop(t + 0.19);
    this.count.thump++;
    this._burst('sigh', t + 0.02, 'bandpass', 850, 1, level * 0.6, 0.1);
    this.count.sigh--;                                     // the damper is part of the bump
  }
}
