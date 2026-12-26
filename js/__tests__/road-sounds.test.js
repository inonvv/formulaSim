/**
 * road-sounds.test.js — the sounds around the engine (road-sounds.js).
 * RS1 pure mapping: state → layer levels. RS2 vertical load from the road.
 * RS3 events: bumps, stones, mud, air. RS4 graph: built once, scheduled only.
 */
import { describe, it, expect } from 'vitest';
import { ROAD_LEVELS, RoadSounds, roadMix, roadLoadG, airRelease } from '../road-sounds.js';

const st = (o = {}) => ({ speedMps: 25, usage: 0.4, kind: 'asphalt', dust: 0, mud: 0, roughMm: 0, loadG: 1, strike: 0,
  bottoming: false, wet: false, tyre: 'rally', load: 1, rpm01: 0.7, bumpM: 0, ...o });

describe('roadMix (RS1)', () => {
  it('a smooth dry road below the limit is silent', () => {
    const m = roadMix(st());
    for (const k of ['loose', 'squeal', 'strut', 'scrape']) expect(m[k], k).toBe(0);
  });
  it('a standing car makes no road sound on any surface', () => {
    for (const kind of ['asphalt', 'gravel', 'mud']) {
      const m = roadMix(st({ kind, speedMps: 0, usage: 1.2, roughMm: 15, mud: 1, loadG: 2, strike: 1 }));
      for (const k of ['loose', 'squeal', 'strut', 'scrape']) expect(m[k], `${kind} ${k}`).toBe(0);
    }
  });
  it('gravel is bright, mud is dull; both grow with speed', () => {
    const g = roadMix(st({ kind: 'gravel', roughMm: 8 })), m = roadMix(st({ kind: 'mud', mud: 0.8, roughMm: 12 }));
    expect(g.loose).toBeGreaterThan(0); expect(m.loose).toBeGreaterThan(0);
    expect(g.looseHz).toBeGreaterThan(2 * m.looseHz);
    expect(roadMix(st({ kind: 'gravel', speedMps: 10 })).loose).toBeLessThan(g.loose);
  });
  it('tyres squeal on dry asphalt near the limit, never on loose ground, less in the wet; a slick least', () => {
    const s = roadMix(st({ usage: 1 })).squeal;
    expect(s).toBeGreaterThan(0);
    expect(roadMix(st({ usage: 1, kind: 'gravel' })).squeal).toBe(0);
    expect(roadMix(st({ usage: 1, kind: 'mud' })).squeal).toBe(0);
    expect(roadMix(st({ usage: 1, wet: true })).squeal).toBeLessThan(s * 0.4);
    expect(roadMix(st({ usage: 1, tyre: 'slick' })).squeal).toBeLessThan(roadMix(st({ usage: 1, tyre: 'semi' })).squeal);
  });
  it('the suspension works on a rough road and in a dip, not over a crest', () => {
    expect(roadMix(st({ roughMm: 10 })).strut).toBeGreaterThan(0);
    expect(roadMix(st({ loadG: 1.6 })).strut).toBeGreaterThan(0);
    expect(roadMix(st({ loadG: 0.5 })).strut).toBe(0);
  });
  it('the floor scrapes when it strikes stones or bottoms out', () => {
    expect(roadMix(st({ strike: 0.4 })).scrape).toBeGreaterThan(0);
    expect(roadMix(st({ bottoming: true })).scrape).toBeGreaterThan(0);
  });
  it('a crest unloads the tyres: road noise drops', () => {
    expect(roadMix(st({ kind: 'gravel', loadG: 0.4 })).loose).toBeLessThan(roadMix(st({ kind: 'gravel' })).loose);
  });
  it('every level is bounded, junk included', () => {
    const m = roadMix(st({ speedMps: 1e4, usage: 99, kind: 'gravel', roughMm: 1e4, loadG: 99, strike: 9 }));
    for (const k of ['loose', 'squeal', 'strut', 'scrape', 'air']) { expect(m[k]).toBeGreaterThanOrEqual(0); expect(m[k]).toBeLessThanOrEqual(ROAD_LEVELS[k]); }
    expect(Object.values(roadMix({})).every(Number.isFinite)).toBe(true);
  });
});

describe('roadLoadG (RS2)', () => {
  const road = (kv) => ({ gradeAt: (s) => kv * s });
  it('is 1 g on an even slope and without a circuit', () => {
    expect(roadLoadG({ gradeAt: () => 0.1 }, 50, 60)).toBeCloseTo(1, 9);
    expect(roadLoadG(null, 50, 60)).toBe(1);
  });
  it('a dip presses with v² × curvature, a crest lifts, never below zero', () => {
    expect(roadLoadG(road(0.0016), 0, 80)).toBeCloseTo(1 + 6400 * 0.0016 / 9.81, 6);
    expect(roadLoadG(road(-0.001), 0, 60)).toBeLessThan(1);
    expect(roadLoadG(road(-0.01), 0, 80)).toBe(0);
  });
});

/* ── a tiny Web Audio mock ── */
function mock() {
  const made = { osc: 0, gain: 0, biquad: 0, src: 0 }, params = [];
  const param = (v) => { let x = v; const p = { sets: 0, last: v, setTargetAtTime(y) { x = p.last = y; }, setValueAtTime(y) { x = p.last = y; }, exponentialRampToValueAtTime(y) { x = p.last = y; } };
    Object.defineProperty(p, 'value', { get: () => x, set: (y) => { p.sets++; x = y; } }); params.push(p); return p; };
  const node = (o) => ({ connect() {}, disconnect() {}, start() {}, stop() {}, ...o });
  const ctx = { currentTime: 0, sampleRate: 44100,
    createOscillator: () => (made.osc++, node({ type: 'sine', frequency: param(440), detune: param(0) })),
    createGain: () => (made.gain++, node({ gain: param(1) })),
    createBiquadFilter: () => (made.biquad++, node({ type: 'lowpass', frequency: param(350), Q: param(1), gain: param(0) })),
    createBufferSource: () => (made.src++, node({ buffer: null, loop: false })) };
  return { made, params, engine: { ctx, nodes: { masterGain: node({}), noiseBuffer: { length: 44100, duration: 1 } } } };
}
const make = (rng = () => 0.5) => { const m = mock(), rs = new RoadSounds(m.engine); rs._rng = rng; return { ...m, rs }; };

describe('events (RS3)', () => {
  it('air release: only when the throttle shuts at revs, once per lift', () => {
    const a = { armed: false };
    expect(airRelease(a, 1, 0.8)).toBe(false);
    expect(airRelease(a, 0, 0.8)).toBe(true);
    expect(airRelease(a, 0, 0.8)).toBe(false);
    airRelease(a, 1, 0.1);
    expect(airRelease(a, 0, 0.1)).toBe(false);
  });
  it('a bump thumps once at its top; a smooth road does not', () => {
    const { rs } = make(() => 0.99);                      // no stones
    const hits = [0, 0.002, 0.004, 0.003, 0.001].map(b => { rs.update(0.016, st({ kind: 'gravel', roughMm: 8, bumpM: b })); rs.engine.ctx.currentTime += 0.016; return rs.count.thump; });
    expect(hits[hits.length - 1]).toBe(1);
    const flat = make(() => 0.99);
    for (let i = 0; i < 50; i++) flat.rs.update(0.016, st());
    expect(flat.rs.count.thump).toBe(0);
  });
  it('a hard dip thumps once, not every frame', () => {
    const { rs } = make(() => 0.99);
    for (const g of [1, 1.2, 1.6, 1.7, 1.7, 1.6]) { rs.update(0.016, st({ loadG: g })); rs.engine.ctx.currentTime += 0.3; }
    expect(rs.count.thump).toBe(1);
  });
  it('stones hit the floor on gravel, mud splashes in mud, neither on asphalt', () => {
    const run = (o) => { const { rs } = make(() => 0); for (let i = 0; i < 60; i++) { rs.update(0.016, st(o)); rs.engine.ctx.currentTime += 0.016; } return rs.count; };
    const g = run({ kind: 'gravel', dust: 0.8 }), m = run({ kind: 'mud', mud: 0.9 }), a = run({});
    expect(g.stone).toBeGreaterThan(5); expect(g.splat).toBe(0);
    expect(m.splat).toBeGreaterThan(3); expect(m.stone).toBe(0);
    expect(a.stone + a.splat).toBe(0);
    expect(g.stone).toBeLessThanOrEqual(30);              // capped: one second of road
  });
});

describe('graph (RS4)', () => {
  it('builds nothing before the engine sound is unlocked', () => {
    const rs = new RoadSounds({ ctx: null, nodes: null });
    expect(() => rs.update(0.016, st({ kind: 'mud' }))).not.toThrow();
    expect(rs.nodes).toBeNull();
  });
  it('builds once; quiet frames create nothing; no direct writes after the build', () => {
    const { rs, made, params } = make(() => 0.99);
    rs.update(0.016, st());
    const snap = { ...made }; params.forEach(p => { p.sets = 0; });
    for (let i = 0; i < 30; i++) rs.update(0.016, st({ usage: 1 }));
    expect(made).toEqual(snap);
    expect(params.every(p => p.sets === 0)).toBe(true);
  });
  it('paused: every layer goes to zero and no event fires', () => {
    const { rs } = make(() => 0);
    rs.update(0.016, st({ kind: 'gravel', dust: 1, roughMm: 9 }));
    const n = { ...rs.count };
    rs.update(0.016, null);
    expect(rs.count).toEqual(n);
    for (const k of ['loose', 'squeal', 'strut', 'scrape', 'air']) expect(rs.nodes[k].g.gain.last, k).toBe(0);
  });
});
