import { describe, it, expect, vi, beforeEach } from 'vitest';

/* ── DOM stub — canvas needed by _makePuffTexture in node environment ── */
if (typeof globalThis.document === 'undefined') {
  globalThis.document = {
    createElement(tag) {
      if (tag === 'canvas') {
        return {
          width: 0, height: 0,
          getContext() {
            return {
              createRadialGradient: () => ({ addColorStop: () => {} }),
              fillRect: () => {},
              set fillStyle(_v) {},
            };
          },
        };
      }
      return {};
    },
  };
}

/* ── Three.js mock ────────────────────────────────────────────────── */
vi.mock('three', () => {
  function Vec3(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  Vec3.prototype.set       = function (x, y, z) { this.x = x; this.y = y; this.z = z; return this; };
  Vec3.prototype.setScalar = function (s)       { this.x = s; this.y = s; this.z = s; return this; };

  function Euler(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  Euler.prototype.set = function (x, y, z) { this.x = x; this.y = y; this.z = z; return this; };

  function Group() {
    this.name = '';
    this.children = [];
    this.position = new Vec3();
    this.rotation = new Euler();
    this.visible = true;
  }
  Group.prototype.add    = function (...items) { this.children.push(...items); return this; };
  Group.prototype.remove = function (item)     { this.children = this.children.filter(c => c !== item); return this; };
  Group.prototype.traverse = function (fn) {
    fn(this);
    this.children.forEach(c => { if (c && c.traverse) c.traverse(fn); });
  };

  function Mesh(geo, mat) {
    this.name = '';
    this.geometry = geo || {};
    this.material = mat || {};
    this.position = new Vec3();
    this.rotation = new Euler();
    this.scale    = new Vec3(1, 1, 1);
    this.castShadow = false;
    this.receiveShadow = false;
    this.children = [];
    this.visible  = true;
    this.userData = {};
  }
  Mesh.prototype.add      = function (...items) { this.children.push(...items); return this; };
  Mesh.prototype.traverse = function (fn) {
    fn(this);
    this.children.forEach(c => { if (c && c.traverse) c.traverse(fn); });
  };

  function Points(geo, mat) {
    this.geometry = geo || { attributes: {}, setAttribute() {} };
    this.material = mat || {};
    this.children = [];
    this.visible  = true;
  }
  Points.prototype.traverse = function (fn) { fn(this); };

  function Line(geo, mat) {
    this.geometry = geo || { attributes: {}, setAttribute() {} };
    this.material = mat || {};
    this.children = [];
    this.visible  = true;
  }
  Line.prototype.traverse = function (fn) { fn(this); };

  function LineSegments(geo, mat) {
    this.geometry = geo || { attributes: {}, setAttribute() {} };
    this.material = mat || {};
    this.children = [];
    this.visible  = true;
  }
  LineSegments.prototype.traverse = function (fn) { fn(this); };

  function BufferGeometry() {
    this.attributes = {};
    this.setAttribute = function (name, attr) { this.attributes[name] = attr; };
    this.dispose = function () {};
  }

  function BufferAttribute(array, itemSize) {
    this.array = array;
    this.itemSize = itemSize;
    this.needsUpdate = false;
  }

  function PlaneGeometry(w, h, segW, segH) {
    const sw = segW || 1;
    const sh = segH || 1;
    const count = (sw + 1) * (sh + 1);
    const posArray = new Float32Array(count * 3);
    this.attributes = {
      position: { array: posArray, count, needsUpdate: false },
    };
    this.setAttribute = function (name, attr) { this.attributes[name] = attr; };
    this.dispose = function () {};
  }

  function SphereGeometry() {
    this.attributes = {};
    this.setAttribute = function () {};
    this.dispose = function () {};
  }

  function MeshStandardMaterial(opts = {}) { Object.assign(this, opts); this.dispose = () => {}; }
  function MeshBasicMaterial(opts = {})    { Object.assign(this, opts); this.dispose = () => {}; }
  function PointsMaterial(opts = {})       { Object.assign(this, opts); this.dispose = () => {}; }
  function LineBasicMaterial(opts = {})    { Object.assign(this, opts); this.dispose = () => {}; }
  function ShaderMaterial(opts = {}) {
    this.uniforms        = opts.uniforms        || {};
    this.vertexShader    = opts.vertexShader    || '';
    this.fragmentShader  = opts.fragmentShader  || '';
    this.transparent     = opts.transparent     || false;
    this.blending        = opts.blending;
    this.depthWrite      = opts.depthWrite !== undefined ? opts.depthWrite : true;
    this.side            = opts.side;
    this.dispose = () => {};
  }

  function Color(hex) { this.hex = hex; }

  function CanvasTexture(source) {
    this.image = source || {};
    this.needsUpdate = false;
    this.wrapS = this.wrapT = 0;
    this.minFilter = this.magFilter = 0;
    this.dispose = () => {};
  }

  const NormalBlending   = 1;
  const AdditiveBlending = 2;
  const DoubleSide       = 2;
  const BackSide         = 1;
  const FrontSide        = 0;

  const MathUtils = { degToRad: d => d * Math.PI / 180 };

  return {
    Group, Mesh, Points, Line, LineSegments,
    BufferGeometry, BufferAttribute,
    PlaneGeometry, SphereGeometry,
    MeshStandardMaterial, MeshBasicMaterial,
    PointsMaterial, LineBasicMaterial, ShaderMaterial,
    Color, CanvasTexture,
    MathUtils,
    Vector3: Vec3, Euler,
    NormalBlending, AdditiveBlending, DoubleSide, BackSide, FrontSide,
  };
});

/* ── Mock airflow-core dependency ─────────────────────────────────── */
vi.mock('../airflow-core.js', () => ({
  topViewVelocity:     () => ({ vxi: 0, veta: 1 }),
  pressureCoeff:       () => 0,
  cpToColor:           () => ({ r: 0.5, g: 0.5, b: 0.5 }),
  vortexVelocity:      () => ({ vxi: 0.1, veta: 0.2 }),
  sideViewVelocity:    () => ({ veta: 1, vy: 0 }),
  sumVelocity:         (xi, eta, baseFn) => baseFn(xi, eta),
  venturiSpeedRatio:   cp => Math.sqrt(Math.max(0, 1 - cp)),
  // Return a multi-vertex path so ribbon-line rendering (needs ≥2 vertices)
  // can exercise the update loop in tests.
  traceStreamlinePath: (seedXi, seedEta) => {
    const path = [];
    for (let i = 0; i < 16; i++) {
      path.push({ xi: seedXi, eta: seedEta + i * 0.5, vxi: 0, veta: 1 });
    }
    return path;
  },
}));

/* ── Scene stub ───────────────────────────────────────────────────── */
function makeScene() {
  return {
    _objects: [],
    add(obj)    { this._objects.push(obj); },
    remove(obj) { this._objects = this._objects.filter(o => o !== obj); },
  };
}

/* ── Tests ────────────────────────────────────────────────────────── */
describe('RainEffect', () => {
  it('constructs without throwing', async () => {
    const { RainEffect } = await import('../effects.js');
    const scene = makeScene();
    expect(() => new RainEffect(scene)).not.toThrow();
  });

  it('spray particle count > 0', async () => {
    const { RainEffect } = await import('../effects.js');
    const rain = new RainEffect(makeScene());
    expect(rain._sCount).toBeGreaterThan(0);
  });

  it('droplet vels are terminal velocities in [4, 9], correlated with drop size', async () => {
    const { RainEffect } = await import('../effects.js');
    const rain = new RainEffect(makeScene());
    for (let i = 0; i < rain._dCount; i++) {
      const v = rain._dVels[i];
      expect(v).toBeGreaterThanOrEqual(4);
      expect(v).toBeLessThanOrEqual(9);
      expect(v).toBeCloseTo(4 + 5 * rain._dSizes[i], 5);   // bigger ⇒ faster
    }
  });

  it('roosterCount > 0 after construction', async () => {
    const { RainEffect } = await import('../effects.js');
    const rain = new RainEffect(makeScene());
    expect(rain._roosterCount).toBeGreaterThan(0);
  });

  it('setCarType adopts measure.rearAxleZ and rearAxleX when supplied', async () => {
    const { RainEffect } = await import('../effects.js');
    const rain = new RainEffect(makeScene());
    // McLaren-style measure: rear axle Z = 2.10, X = 0.81
    rain.setCarType('F1', { rearAxleZ: 2.10, rearAxleX: 0.81 });
    expect(rain._rainPos.sprayZ).toBeCloseTo(2.10, 5);
    expect(rain._rainPos.sprayX).toBeCloseTo(0.81, 5);
    // Rooster preserves authored offset of ~0.07 outboard / ~0.13 aft from base RAIN_POS.F1
    expect(rain._rainPos.roosterX).toBeGreaterThan(rain._rainPos.sprayX);
    expect(rain._rainPos.roosterZ).toBeGreaterThan(rain._rainPos.sprayZ);
  });

  it('setCarType falls back to RAIN_POS when measure lacks axles', async () => {
    const { RainEffect } = await import('../effects.js');
    const rain = new RainEffect(makeScene());
    rain.setCarType('GT', {});     // measure without rearAxleZ
    // GT authored: sprayZ = 1.55
    expect(rain._rainPos.sprayZ).toBeCloseTo(1.55, 5);
  });
});

describe('OptimalWeatherEffect (removed)', () => {
  it('is no longer exported from effects.js', async () => {
    const mod = await import('../effects.js');
    expect(mod.OptimalWeatherEffect).toBeUndefined();
  });
});

describe('AirflowEffect', () => {
  it('_ribbonLines exists with one entry per seed', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    expect(Array.isArray(airflow._ribbonLines)).toBe(true);
    expect(airflow._ribbonLines.length).toBe(airflow._seeds.length);
  });

  it('setBaseY lifts the group position.y so local coords land on ground plane', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    expect(airflow.group.position.y).toBe(0);
    airflow.setBaseY(0.283);
    expect(airflow.group.position.y).toBeCloseTo(0.283, 6);
  });

  it('setBaseY persists across setCarType', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    airflow.setBaseY(0.42);
    airflow.setCarType('GT');
    expect(airflow.group.position.y).toBeCloseTo(0.42, 6);
  });

  it('setCarType accepts optional measure and stores it', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    const measure = { anchors: { halo: { x: 0, y: 0.373, z: -0.05 } } };
    airflow.setCarType('GT', measure);
    expect(airflow._measure).toBe(measure);
  });

  it('AD1. flow-plane dims derive from MEASURED geometry when anchors carry it', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    airflow.setCarType('GT', {
      anchors: {
        bodyShell: { x: 0, y: 0.66, z: 0.03,
                     bbox: { minX: -1.01, maxX: 1.01, minY: 0.10, maxY: 1.32, minZ: -2.13, maxZ: 2.19 } },
        frontWing: { x: 0, y: 0.0, z: -2.12 },
        rearWing:  { x: 0, y: 0.84, z: 2.09 },
        halo:      { x: 0, y: 1.29, z: 0.10 },
        floor:     { x: 0, y: 0.10, z: 0.03 },
      },
    });
    expect(airflow._halfW).toBeCloseTo(1.01, 3);            // measured body half-width
    expect(airflow._halfL).toBeCloseTo(2.12, 3);            // max |wing z|
    // halfH is GROUND-referenced (plan airflow-part-precision Phase 1):
    // groundY falls back to bodyShell.bbox.minY − 0.15 when the measure has
    // no groundContactY → (1.29 − (0.10 − 0.15)) / 1.93.
    expect(airflow._halfH).toBeCloseTo((1.29 + 0.05) / 1.93, 3);
  });

  it('AD2. without measure, profile dims are used (GT authored 1.05/2.40/0.65)', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    airflow.setCarType('GT');
    expect(airflow._halfW).toBeCloseTo(1.05, 3);
    expect(airflow._halfL).toBeCloseTo(2.40, 3);
    expect(airflow._halfH).toBeCloseTo(0.65, 3);
  });

  it('ribbon model: every seed is group "ribbon" or "underfloor" (no anchor-clustered groups)', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    airflow.setCarType('F1', { anchors: {
      frontWing:  { x: 0, y: 0.04,  z: -2.30 },
      rearWing:   { x: 0, y: 0.454, z:  2.412 },
      halo:       { x: 0, y: 0.373, z: -0.05 },
      sidepodTop: { x: 0, y: 0.28,  z:  0.0 },
      floor:      { x: 0, y: 0.014, z:  0.129 },
    } });
    for (const s of airflow._seeds) expect(['ribbon', 'underfloor']).toContain(s.group);
  });

  it('ribbon model: 10 band heights × 7 xiLanes + 5 underfloor lanes = 75 seeds on F1 + McLaren measure', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    airflow.setCarType('F1', { anchors: {
      frontWing:  { x: 0, y: 0.04,  z: -2.30 },
      rearWing:   { x: 0, y: 0.454, z:  2.412 },
      halo:       { x: 0, y: 0.373, z: -0.05 },
      sidepodTop: { x: 0, y: 0.28,  z:  0.0 },
      floor:      { x: 0, y: 0.014, z:  0.129 },
    } });
    expect(airflow._seeds.length).toBe(75);
    expect(airflow._seeds.filter(s => s.group === 'ribbon').length).toBe(70);
    expect(airflow._seeds.filter(s => s.group === 'underfloor').length).toBe(5);
  });

  it('ribbon model: no seed belongs to a banned generic or anchor-clustered group', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    airflow.setCarType('F1', { anchors: {
      frontWing:  { x: 0, y: 0.04,  z: -2.30 },
      rearWing:   { x: 0, y: 0.454, z:  2.412 },
      halo:       { x: 0, y: 0.373, z: -0.05 },
      sidepodTop: { x: 0, y: 0.28,  z:  0.0 },
      floor:      { x: 0, y: 0.014, z:  0.129 },
    } });
    const banned = new Set([
      'top', 'side', 'body', 'fw', 'under', 'spine', 'far',
      'nose', 'flank', 'halo', 'rearWing', 'frontWing', 'rearWheelWake', 'floor',
    ]);
    for (const s of airflow._seeds) expect(banned.has(s.group)).toBe(false);
  });

  it('ribbon model: 7 lateral lanes at xi in [-1.4, -0.9, -0.45, 0, 0.45, 0.9, 1.4]', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    airflow.setCarType('F1');
    const xis = [...new Set(airflow._seeds.filter(s => s.group === 'ribbon').map(s => s.seedXi))].sort((a, b) => a - b);
    expect(xis.length).toBe(7);
    expect(xis[0]).toBeCloseTo(-1.40, 6);
    expect(xis[1]).toBeCloseTo(-0.90, 6);
    expect(xis[2]).toBeCloseTo(-0.45, 6);
    expect(xis[3]).toBeCloseTo( 0.00, 6);
    expect(xis[4]).toBeCloseTo( 0.45, 6);
    expect(xis[5]).toBeCloseTo( 0.90, 6);
    expect(xis[6]).toBeCloseTo( 1.40, 6);
  });

  it('ribbon model: vertical coverage spans floor-skim to well-above-halo', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    const haloY = 0.66;
    airflow.setCarType('F1', { anchors: {
      halo:  { x: 0, y: haloY, z: -0.05 },
      floor: { x: 0, y: 0.02,  z:  0.0  },
      frontWing: { x: 0, y: 0.04, z: -2.30 },
    } });
    const ys = airflow._seeds.map(s => s.y);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    expect(minY).toBeLessThan(0.10);             // near floor
    expect(maxY).toBeGreaterThan(haloY + 0.30);  // above halo
  });

  it('ribbon model: fog seeds at -8; underfloor seeds at -2.2 (short venturi lead-in)', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    airflow.setCarType('F1');
    for (const s of airflow._seeds) {
      const expected = s.group === 'underfloor' ? -2.2 : -8;
      expect(Math.abs(s.seedEta - expected)).toBeLessThanOrEqual(0.1);
    }
  });

  it('ribbon model: seedEta jitter breaks perfect sync (distinct values present)', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    airflow.setCarType('F1');
    const etas = new Set(airflow._seeds.map(s => s.seedEta));
    // With 40 seeds and deterministic jitter, at least half should be distinct.
    expect(etas.size).toBeGreaterThanOrEqual(20);
  });

  it('F1 vortexMaxRadius stays small enough to avoid front-wheel overlap', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    airflow.setCarType('F1');
    // 0.25 m is the tuning ceiling — above that, the spiral visibly
    // overlaps a tyre (radius ~0.345). Reassert as a regression guard.
    expect(airflow._vortexMaxRadius).toBeLessThanOrEqual(0.25);
  });
});

describe('AirflowEffect — vortexDefs role tagging', () => {
  it('F1 vortexDefs tag roles frontWing / rearWing / floor with expected counts', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    airflow.setCarType('F1');
    const defs = airflow._profile.vortexDefs;
    const frontWing = defs.filter(d => d.role === 'frontWing');
    const rearWing  = defs.filter(d => d.role === 'rearWing');
    const floor     = defs.filter(d => d.role === 'floor');
    expect(frontWing.length).toBe(2);
    expect(rearWing.length).toBe(2);
    expect(floor.length).toBe(2);
    // Every def must be tagged (no untagged leftovers).
    expect(defs.every(d => d.role === 'frontWing' || d.role === 'rearWing' || d.role === 'floor'))
      .toBe(true);
  });

  it('F2 has its OWN aero profile (no F1 fallback); unknown types still fall back', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    airflow.setCarType('F2');   // restored — dedicated CAR_AERO.F2 entry
    expect(airflow._profile.halfW).toBeCloseTo(0.84, 5);
    const defs = airflow._profile.vortexDefs;
    expect(defs.filter(d => d.role === 'frontWing').length).toBe(2);
    expect(defs.filter(d => d.role === 'rearWing').length).toBe(2);
    expect(defs.filter(d => d.role === 'floor').length).toBe(2);
    airflow.setCarType('UNKNOWN');
    expect(airflow._profile.halfW).toBeCloseTo(0.90, 5);   // F1 fallback preserved
  });

  it('GT vortexDefs tagged rearWing', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    airflow.setCarType('GT');
    const defs = airflow._profile.vortexDefs;
    expect(defs.length).toBe(4);
    expect(defs.every(d => d.role === 'rearWing')).toBe(true);
  });
});

describe('AirflowEffect — vortex wz resolved from measure anchors', () => {
  it('F1 with measure: frontWing/rearWing wz snap to anchor.z, floor wz preserved', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    airflow.setCarType('F1', {
      anchors: {
        frontWing: { z: -2.297 },
        rearWing:  { z:  2.412 },
      },
    });
    const defs = airflow._vortexDefs;
    const fw = defs.filter(d => d.role === 'frontWing');
    const rw = defs.filter(d => d.role === 'rearWing');
    const fl = defs.filter(d => d.role === 'floor');
    expect(fw.length).toBe(2);
    expect(rw.length).toBe(2);
    expect(fl.length).toBe(2);
    for (const d of fw) expect(d.wz).toBeCloseTo(-2.297, 5);
    for (const d of rw) expect(d.wz).toBeCloseTo( 2.412, 5);
    // Floor authored wz = 0.50 — must be unchanged by measure.
    for (const d of fl) expect(d.wz).toBeCloseTo(0.50, 5);
  });

  it('profile.vortexDefs is NOT mutated — resolution returns a new array', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    airflow.setCarType('F1', {
      anchors: {
        frontWing: { z: -2.297 },
        rearWing:  { z:  2.412 },
      },
    });
    const authored = airflow._profile.vortexDefs;
    const authoredFw = authored.filter(d => d.role === 'frontWing');
    const authoredRw = authored.filter(d => d.role === 'rearWing');
    // Authored F1: frontWing wz = -2.60, rearWing wz = 1.85.
    for (const d of authoredFw) expect(d.wz).toBeCloseTo(-2.60, 5);
    for (const d of authoredRw) expect(d.wz).toBeCloseTo( 1.85, 5);
  });

  it('GT without measure: authored wz preserved', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    airflow.setCarType('GT');
    const defs = airflow._vortexDefs;
    const rw = defs.filter(d => d.role === 'rearWing');
    // Authored GT: rearWing wz = 1.80 (upper pair) / 1.60 (lower pair).
    expect(rw.length).toBe(4);
    for (const d of rw) expect([1.80, 1.60]).toContain(+d.wz.toFixed(2));
  });

  it('measure without frontWing/rearWing anchors: authored wz preserved', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    airflow.setCarType('F1', { anchors: { halo: { y: 0.373, z: -0.05 } } });
    const defs = airflow._vortexDefs;
    const fw = defs.filter(d => d.role === 'frontWing');
    const rw = defs.filter(d => d.role === 'rearWing');
    for (const d of fw) expect(d.wz).toBeCloseTo(-2.60, 5);
    for (const d of rw) expect(d.wz).toBeCloseTo( 1.85, 5);
  });
});

describe('AirflowEffect — Phase C modifiers from role-tagged anchors', () => {
  // Synthetic McLaren-style measure with role-tagged vent anchors +
  // frontWing/rearWing. Values roughly match docs/f1-bboxes.json.
  const mclarenMeasure = {
    anchors: {
      frontWing:       { x: 0,      y: 0.04,  z: -2.30 },
      rearWing:        { x: 0,      y: 0.454, z:  2.412 },
      sidepodInletL:   { x: -0.7,   y: 0.22,  z: -0.50, role: 'inlet'  },
      sidepodInletR:   { x:  0.7,   y: 0.22,  z: -0.50, role: 'inlet'  },
      sidepodExhaustL: { x: -0.6,   y: 0.27,  z:  1.33, role: 'outlet' },
      sidepodExhaustR: { x:  0.6,   y: 0.27,  z:  1.33, role: 'outlet' },
      airboxIntake:    { x: 0,      y: 0.673, z: -0.25, role: 'inlet'  },
      exhaustPipe:     { x: 0,      y: 0.154, z:  2.26, role: 'outlet' },
      frontBrakeDuctL: { x: -0.45,  y: 0.19,  z: -2.20, role: 'inlet'  },
      frontBrakeDuctR: { x:  0.45,  y: 0.19,  z: -2.20, role: 'inlet'  },
      rearBrakeDuctL:  { x: -0.90,  y: 0.754, z:  2.01, role: 'inlet'  },
      rearBrakeDuctR:  { x:  0.90,  y: 0.754, z:  2.01, role: 'inlet'  },
    },
  };

  it('populates _modifiers from role-tagged anchors (≥ 6 entries)', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    airflow.setCarType('F1', mclarenMeasure);
    expect(Array.isArray(airflow._modifiers)).toBe(true);
    expect(airflow._modifiers.length).toBeGreaterThanOrEqual(6);
  });

  it('modifier mix includes expected sidepod inlets, exhausts, airbox, exhaust pipe, wing dipoles', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    airflow.setCarType('F1', mclarenMeasure);
    const mods = airflow._modifiers;
    const sinks  = mods.filter(m => m.type === 'sink');
    const srcs   = mods.filter(m => m.type === 'source');
    const vorts  = mods.filter(m => m.type === 'vortex');

    // Sink count = 2 sidepod inlets + airbox + 2 front brake ducts + 2 rear brake ducts = 7
    expect(sinks.length).toBeGreaterThanOrEqual(5);
    // Source count = 2 sidepod exhausts + exhaust pipe = 3
    expect(srcs.length).toBeGreaterThanOrEqual(3);
    // Vortex dipoles: frontWing + rearWing
    expect(vorts.length).toBe(2);
  });

  it('no _modifiers entries when no measure supplied', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    airflow.setCarType('F1');   // no measure
    expect(airflow._modifiers).toEqual([]);
  });

  it('getModifiers() returns the same array reference as _modifiers', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    airflow.setCarType('F1', mclarenMeasure);
    const mods = airflow.getModifiers();
    expect(mods).toBe(airflow._modifiers);
    expect(mods.length).toBeGreaterThan(0);
  });

  it('GT vent anchors (992 layout) produce sinks/sources', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    airflow.setCarType('GT', {
      anchors: {
        frontIntake:  { x: 0,     y: 0.30, z: -2.10, role: 'inlet'  },
        engineIntake: { x: 0,     y: 1.05, z:  1.55, role: 'inlet'  },
        exhaustPipe:  { x: 0,     y: 0.20, z:  2.18, role: 'outlet' },
        fenderVentL:  { x: -0.78, y: 0.55, z: -1.10, role: 'outlet' },
        fenderVentR:  { x:  0.78, y: 0.55, z: -1.10, role: 'outlet' },
      },
    });
    const sinks   = airflow._modifiers.filter(m => m.type === 'sink');
    const sources = airflow._modifiers.filter(m => m.type === 'source');
    expect(sinks.length).toBe(2);     // frontIntake + engineIntake
    expect(sources.length).toBe(3);   // exhaustPipe + both fender vents
  });

  it('GT sidepod inlet anchors add exactly 2 sinks over the 992 baseline', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const baseAnchors = {
      frontIntake:  { x: 0,     y: 0.30, z: -2.10, role: 'inlet'  },
      engineIntake: { x: 0,     y: 1.05, z:  1.55, role: 'inlet'  },
      exhaustPipe:  { x: 0,     y: 0.20, z:  2.18, role: 'outlet' },
      fenderVentL:  { x: -0.78, y: 0.55, z: -1.10, role: 'outlet' },
      fenderVentR:  { x:  0.78, y: 0.55, z: -1.10, role: 'outlet' },
    };
    const before = new AirflowEffect(makeScene());
    before.setCarType('GT', { anchors: { ...baseAnchors } });
    const after = new AirflowEffect(makeScene());
    after.setCarType('GT', { anchors: {
      ...baseAnchors,
      // 992 rear-fender intakes — mirrored pair, landed from bodyShell + offset.
      sidepodInletL: { x: -0.92, y: 0.47, z: 0.78, role: 'inlet' },
      sidepodInletR: { x:  0.92, y: 0.47, z: 0.78, role: 'inlet' },
    } });
    const sinksBefore = before._modifiers.filter(m => m.type === 'sink');
    const sinksAfter  = after._modifiers.filter(m => m.type === 'sink');
    expect(sinksBefore.length).toBe(2);
    expect(sinksAfter.length).toBe(4);       // exactly 2 new sinks
    // Sources unchanged by the inlet pair.
    expect(after._modifiers.filter(m => m.type === 'source').length)
      .toBe(before._modifiers.filter(m => m.type === 'source').length);
  });

  it('modifier (xi, eta) coordinates divide anchor (x, z) by (halfW, halfL)', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    airflow.setCarType('F1', mclarenMeasure);
    const halfW = airflow._halfW;
    const halfL = airflow._halfL;
    // Sidepod inlet L: anchor x=-0.7, z=-0.50 → xi=-0.7/halfW, eta=-0.50/halfL
    const sinkL = airflow._modifiers.find(m =>
      m.type === 'sink' && Math.abs(m.x - (-0.7 / halfW)) < 1e-6
    );
    expect(sinkL).toBeDefined();
    expect(sinkL.e).toBeCloseTo(-0.50 / halfL, 6);
    expect(sinkL.strength).toBeCloseTo(0.25, 6);
  });
});

describe('AirflowEffect — ribbon streamlines', () => {
  it('1. _guideLines is undefined — legacy tube system removed', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    expect(airflow._guideLines).toBeUndefined();
  });

  it('2. smoke particle state is gone (no _smokePoints / _smokeLife / _smokeJx)', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    expect(airflow._smokePoints).toBeUndefined();
    expect(airflow._smokeLife).toBeUndefined();
    expect(airflow._smokeJx).toBeUndefined();
  });

  it('3. each fog ribbon has line + inner halo + outer halo materials with additive blending', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    for (const R of airflow._ribbonLines) {
      // Underfloor venturi streaks are deliberately crisp — no fog halos.
      if (airflow._seeds[R.seedIdx].group === 'underfloor') continue;
      expect(R.lineMat.vertexColors).toBe(true);
      expect(R.lineMat.transparent).toBe(true);
      expect(R.lineMat.blending).toBe(2);   // AdditiveBlending
      expect(R.lineMat.depthWrite).toBe(false);
      expect(R.haloMat.vertexColors).toBe(true);
      expect(R.haloMat.transparent).toBe(true);
      expect(R.haloMat.blending).toBe(2);
      expect(R.haloMat.map).toBeDefined();
      // Outer diffuse fog layer — bigger sprite, same texture, additive.
      expect(R.outerHaloMat.vertexColors).toBe(true);
      expect(R.outerHaloMat.transparent).toBe(true);
      expect(R.outerHaloMat.blending).toBe(2);
      expect(R.outerHaloMat.map).toBeDefined();
      expect(R.outerHaloMat.size).toBeGreaterThan(R.haloMat.size);
    }
  });

  it('4. each ribbon line has position+color buffers sized 3 × path.length', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    for (let s = 0; s < airflow._seeds.length; s++) {
      const R        = airflow._ribbonLines[s];
      const pathLen  = airflow._paths[s].length;
      expect(R.positions.length).toBe(pathLen * 3);
      expect(R.colors.length).toBe(pathLen * 3);
    }
  });

  it('5. ribbon vertex count is always >= 2 (degenerate 1-point paths filtered)', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    for (const R of airflow._ribbonLines) {
      expect(R.positions.length / 3).toBeGreaterThanOrEqual(2);
    }
  });

  it('6. update writes position buffer and marks line + both halo layers needsUpdate', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    airflow.setVisible(true);
    airflow.setSpeed(200);
    airflow.update(0.016, 0);
    const R = airflow._ribbonLines[0];
    expect(R.linePos.needsUpdate).toBe(true);
    expect(R.lineCol.needsUpdate).toBe(true);
    expect(R.haloPos.needsUpdate).toBe(true);
    expect(R.haloCol.needsUpdate).toBe(true);
    expect(R.outerHaloPos.needsUpdate).toBe(true);
    expect(R.outerHaloCol.needsUpdate).toBe(true);
    // At least one vertex moved away from the zero-initialised state.
    let nonZero = 0;
    for (let i = 0; i < R.positions.length; i++) {
      if (Math.abs(R.positions[i]) > 1e-9) nonZero++;
    }
    expect(nonZero).toBeGreaterThan(0);
  });

  it('6b. halo opacity stays under the side-view stacking budget at max speed', async () => {
    // From a low side angle all 7 xi-lanes project onto the same pixels —
    // additive halos multiply ×7. Caps keep the stack from washing to white.
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    airflow.setVisible(true);
    airflow.setSpeed(350);   // speedFactor 1 — worst case
    airflow.update(0.016, 0);
    for (const R of airflow._ribbonLines) {
      if (airflow._seeds[R.seedIdx].group === 'underfloor') continue;
      expect(R.haloMat.opacity).toBeLessThanOrEqual(0.30);
      expect(R.outerHaloMat.opacity).toBeLessThanOrEqual(0.12 + 1e-9);
    }
  });

  it('6c. haloViewScale keeps side/top views and thins the fog along the flow axis', async () => {
    // Seen from behind or in front, every vertex of a ribbon lands on the
    // same pixels (not just the 7 lanes), so the additive stack is far deeper.
    const { haloViewScale } = await import('../effects.js');
    expect(haloViewScale(0)).toBe(1);
    expect(haloViewScale(0.5)).toBe(1);
    expect(haloViewScale(1)).toBeLessThanOrEqual(0.3);
    expect(haloViewScale(1)).toBeGreaterThan(0.1);      // fog stays visible
    expect(haloViewScale(-1)).toBe(haloViewScale(1));   // front = rear
    let prev = 1;
    for (let a = 0; a <= 1.0001; a += 0.05) {
      const v = haloViewScale(a);
      expect(v).toBeLessThanOrEqual(prev + 1e-12);
      prev = v;
    }
  });

  it('6d. a camera looking along the flow gets thinner halos than a side camera', async () => {
    const { AirflowEffect, haloViewScale } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    airflow.setVisible(true);
    airflow.setSpeed(350);
    airflow.update(0.016, 0);
    const R = airflow._ribbonLines.find(r => r.haloMat);
    const side = [R.haloMat.opacity, R.outerHaloMat.opacity];
    airflow.setViewAlignment(1);            // chase camera, straight behind
    airflow.update(0.016, 0.016);
    expect(R.haloMat.opacity).toBeCloseTo(side[0] * haloViewScale(1), 9);
    expect(R.outerHaloMat.opacity).toBeCloseTo(side[1] * haloViewScale(1), 9);
    expect(R.haloMat.opacity).toBeLessThanOrEqual(0.09 + 1e-9);
  });

  it('6e. wake particles use the soft puff sprite (no hard white squares)', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    const haloMap = airflow._ribbonLines.find(r => r.haloMat).haloMat.map;
    expect(airflow._wakeMat.map).toBeDefined();
    expect(airflow._wakeMat.map).toBe(haloMap);
  });

  it('6f. haloViewScale stays inside [0.25, 1] for any input', async () => {
    const { haloViewScale } = await import('../effects.js');
    for (const a of [-5, -1, -0.75, 0, 0.25, 0.75, 1, 1.0000001, 5]) {
      expect(haloViewScale(a)).toBeGreaterThanOrEqual(0.25 - 1e-12);
      expect(haloViewScale(a)).toBeLessThanOrEqual(1);
    }
    expect(haloViewScale(5)).toBeCloseTo(0.25, 12);
    expect(haloViewScale(0.75)).toBeCloseTo(0.625, 12);   // smoothstep midpoint
  });

  it('6g. view alignment changes halo opacity only — not line, size or underfloor glow', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const snap = align => {
      const airflow = new AirflowEffect(makeScene());
      airflow.setVisible(true);
      airflow.setSpeed(350);
      if (align !== undefined) airflow.setViewAlignment(align);
      airflow.update(0.016, 0);
      const R = airflow._ribbonLines.find(r => r.haloMat);
      const U = airflow._ribbonLines.find(r => r.glowMat);
      return {
        halo: R.haloMat.opacity, outer: R.outerHaloMat.opacity,
        line: R.lineMat.opacity, size: R.haloMat.size, outerSize: R.outerHaloMat.size,
        glow: U.glowMat.opacity, glowSize: U.glowMat.size, ufLine: U.lineMat.opacity,
        wake: airflow._wakeMat.opacity,
      };
    };
    const side = snap(), rear = snap(1), front = snap(-1);
    expect(rear.halo).toBeLessThan(side.halo);
    expect(rear.outer).toBeLessThan(side.outer);
    for (const k of ['line', 'size', 'outerSize', 'glow', 'glowSize', 'ufLine', 'wake']) {
      expect(rear[k]).toBe(side[k]);
    }
    expect(front).toEqual(rear);                      // sign of the view axis is irrelevant
    expect(snap(0.5)).toEqual(side);                  // 60° off the axis: untouched
    expect(snap(NaN)).toEqual(side);                  // bad input falls back to side view
  });

  it('6h. the fog returns when the camera leaves the flow axis', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    airflow.setVisible(true);
    airflow.setSpeed(350);
    airflow.update(0.016, 0);
    const R = airflow._ribbonLines.find(r => r.haloMat);
    const side = R.haloMat.opacity;
    airflow.setViewAlignment(1);  airflow.update(0.016, 0.016);
    airflow.setViewAlignment(0);  airflow.update(0.016, 0.032);
    expect(R.haloMat.opacity).toBe(side);
  });

  it('6i. wake particles stay additive, depth-free and size-attenuated', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const m = new AirflowEffect(makeScene())._wakeMat;
    expect(m.blending).toBe(2);
    expect(m.depthWrite).toBe(false);
    expect(m.transparent).toBe(true);
    expect(m.sizeAttenuation).not.toBe(false);
  });

  it('6j. main.js feeds the camera view direction to the airflow every frame', async () => {
    const { readFileSync } = await import('fs');
    const { fileURLToPath } = await import('url');
    const src = readFileSync(fileURLToPath(new URL('../main.js', import.meta.url)), 'utf8');
    expect(src).toMatch(/airflow\.setViewAlignment\?\.\(camera\.getWorldDirection\(\w+\)\.z\)/);
    // Must be set before the update that reads it.
    expect(src.indexOf('airflow.setViewAlignment')).toBeLessThan(src.indexOf('airflow.update(dt'));
  });

  it('7. puff phase advances with dt (flow animation is live)', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    airflow.setVisible(true);
    airflow.setSpeed(200);
    const R0 = airflow._ribbonLines[0];
    const before = R0.phase;
    airflow.update(0.016, 0);
    const after = R0.phase;
    expect(after).not.toBe(before);
  });

  it('8. ribbon opacity rises with speed and is higher at 350 than at 0', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    airflow.setVisible(true);

    airflow.setSpeed(0);
    airflow.update(0.016, 0);
    const opacityAt0 = airflow._ribbonLines[0].lineMat.opacity;

    airflow.setSpeed(350);
    airflow.update(0.016, 0);
    const opacityAt350 = airflow._ribbonLines[0].lineMat.opacity;

    expect(opacityAt350).toBeGreaterThan(opacityAt0);
    expect(opacityAt350).toBeGreaterThan(0.5);
  });
});


describe('fog envelope — crisp entry, fog develops over the body', () => {
  it('fogEnvelope: ≈0.05 far upstream, 1.0 from the cockpit rearward, monotonic', async () => {
    const { fogEnvelope } = await import('../effects.js');
    expect(fogEnvelope(-8)).toBeCloseTo(0.05, 6);
    expect(fogEnvelope(-1.1)).toBeCloseTo(0.05, 6);
    expect(fogEnvelope(-0.5)).toBeCloseTo(0.525, 6);  // smoothstep midpoint
    expect(fogEnvelope(0.1)).toBeCloseTo(1.0, 6);
    expect(fogEnvelope(2)).toBeCloseTo(1.0, 6);
    let prev = -Infinity;
    for (let eta = -3; eta <= 1; eta += 0.1) {
      const v = fogEnvelope(eta);
      expect(v).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = v;
    }
  });

  it('fog ribbons carry a separate halo color buffer scaled by fogEnvelope(eta)', async () => {
    const { AirflowEffect, fogEnvelope } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    airflow.setCarType('F1');
    airflow.setVisible(true);
    airflow.setSpeed(280);
    airflow.update(0.016, 0);
    const R = airflow._ribbonLines.find(r => airflow._seeds[r.seedIdx].group === 'ribbon');
    const path = airflow._paths[R.seedIdx];
    expect(R.haloColors).not.toBe(R.colors);
    // Mocked paths run eta −8 → −0.5 and are shorter than 0.95·STEPS, so
    // the early-termination tail fade zeroes the last 6 verts (0/0 = NaN).
    // Probe the last vertex OUTSIDE the fade window instead — the halo
    // relation haloColors = colors × fogEnvelope(eta) holds everywhere.
    const vRef = path.length - 1 - 6;
    expect(R.haloColors[1] / R.colors[1]).toBeCloseTo(fogEnvelope(path[0].eta), 4);
    expect(R.haloColors[vRef * 3 + 1] / R.colors[vRef * 3 + 1])
      .toBeCloseTo(fogEnvelope(path[vRef].eta), 4);
    expect(R.haloColors[1] / R.colors[1]).toBeLessThan(0.2);
  });

  it('underfloor ribbons (no halos) have no halo color buffer', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    airflow.setCarType('F1');
    const R = airflow._ribbonLines.find(r => airflow._seeds[r.seedIdx].group === 'underfloor');
    expect(R.haloColors).toBeNull();
  });
});

/* ── f2-f3-cars P3: F2/F3 aero profiles + rain positions ─────────── */
describe('F2/F3 aero profiles (P3)', () => {
  it('SIZE ORDERING (hard requirement): halfW/halfL/halfH/wakeCount strictly F1 > F2 > F3', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    const p = {};
    for (const t of ['F1', 'F2', 'F3']) { airflow.setCarType(t); p[t] = airflow._profile; }
    for (const k of ['halfW', 'halfL', 'halfH', 'wakeCount']) {
      expect(p.F1[k]).toBeGreaterThan(p.F2[k]);
      expect(p.F2[k]).toBeGreaterThan(p.F3[k]);
    }
  });

  it('F2 profile: plan-authored dims + vortex defs verbatim', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    airflow.setCarType('F2');
    const p = airflow._profile;
    expect(p.halfW).toBeCloseTo(0.84, 5);
    expect(p.halfL).toBeCloseTo(2.30, 5);
    expect(p.halfH).toBeCloseTo(0.48, 5);
    expect(p.wakeCount).toBe(200);
    expect(p.strouhal).toBeCloseTo(0.21, 5);
    expect(p.vortexMaxRadius).toBeCloseTo(0.20, 5);
    const fw = p.vortexDefs.filter(d => d.role === 'frontWing');
    const rw = p.vortexDefs.filter(d => d.role === 'rearWing');
    const fl = p.vortexDefs.filter(d => d.role === 'floor');
    expect(fw.length).toBe(2); expect(rw.length).toBe(2); expect(fl.length).toBe(2);
    expect(Math.abs(fw[0].wx)).toBeCloseTo(0.78, 5);
    expect(fw[0].wz).toBeCloseTo(-2.36, 5);
    expect(fw[0].gamma).toBeCloseTo(0.50, 5);
    expect(fw[0].rc).toBeCloseTo(0.12, 5);
    expect(Math.abs(rw[0].wx)).toBeCloseTo(0.85, 5);
    expect(rw[0].wy).toBeCloseTo(0.78, 5);
    expect(rw[0].wz).toBeCloseTo(1.80, 5);
    expect(rw[0].gamma).toBeCloseTo(0.85, 5);
    expect(rw[0].rc).toBeCloseTo(0.16, 5);
    expect(Math.abs(fl[0].wx)).toBeCloseTo(0.80, 5);
    expect(fl[0].wy).toBeCloseTo(-0.05, 5);
    expect(fl[0].wz).toBeCloseTo(0.90, 5);
    expect(fl[0].gamma).toBeCloseTo(0.35, 5);
    expect(fl[0].rc).toBeCloseTo(0.10, 5);
  });

  it('F3 profile: plan-authored dims + vortex defs verbatim', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    airflow.setCarType('F3');
    const p = airflow._profile;
    expect(p.halfW).toBeCloseTo(0.76, 5);
    expect(p.halfL).toBeCloseTo(2.10, 5);
    expect(p.halfH).toBeCloseTo(0.46, 5);
    expect(p.wakeCount).toBe(180);
    expect(p.strouhal).toBeCloseTo(0.20, 5);
    expect(p.vortexMaxRadius).toBeCloseTo(0.18, 5);
    const fw = p.vortexDefs.filter(d => d.role === 'frontWing');
    const rw = p.vortexDefs.filter(d => d.role === 'rearWing');
    const fl = p.vortexDefs.filter(d => d.role === 'floor');
    expect(fw.length).toBe(2); expect(rw.length).toBe(2); expect(fl.length).toBe(2);
    expect(Math.abs(fw[0].wx)).toBeCloseTo(0.71, 5);
    expect(fw[0].wz).toBeCloseTo(-2.12, 5);
    expect(fw[0].gamma).toBeCloseTo(0.45, 5);
    expect(fw[0].rc).toBeCloseTo(0.11, 5);
    expect(Math.abs(rw[0].wx)).toBeCloseTo(0.76, 5);
    expect(rw[0].wy).toBeCloseTo(0.71, 5);
    expect(rw[0].wz).toBeCloseTo(1.68, 5);
    expect(rw[0].gamma).toBeCloseTo(0.75, 5);
    expect(rw[0].rc).toBeCloseTo(0.15, 5);
    expect(Math.abs(fl[0].wx)).toBeCloseTo(0.72, 5);
    expect(fl[0].wz).toBeCloseTo(0.80, 5);
    expect(fl[0].gamma).toBeCloseTo(0.28, 5);
    expect(fl[0].rc).toBeCloseTo(0.09, 5);
  });

  it('RAIN_POS: spray sits on each car\'s measured rear axle ±0.02 (F2 0.74/1.48, F3 0.66/1.35)', async () => {
    const { RainEffect } = await import('../effects.js');
    const rain = new RainEffect(makeScene());
    // No measure supplied → authored RAIN_POS table must already sit on the
    // builder's rear axle (F2: x 0.74 z 1.48; F3: x 0.66 z 1.35).
    rain.setCarType('F2', {});
    expect(Math.abs(rain._rainPos.sprayX - 0.74)).toBeLessThanOrEqual(0.02);
    expect(Math.abs(rain._rainPos.sprayZ - 1.48)).toBeLessThanOrEqual(0.02);
    expect(rain._rainPos.roosterX).toBeCloseTo(0.81, 5);
    expect(rain._rainPos.roosterZ).toBeCloseTo(1.63, 5);
    rain.setCarType('F3', {});
    expect(Math.abs(rain._rainPos.sprayX - 0.66)).toBeLessThanOrEqual(0.02);
    expect(Math.abs(rain._rainPos.sprayZ - 1.35)).toBeLessThanOrEqual(0.02);
    expect(rain._rainPos.roosterX).toBeCloseTo(0.73, 5);
    expect(rain._rainPos.roosterZ).toBeCloseTo(1.50, 5);
    // With a real measure the axle wins exactly (existing mechanism).
    rain.setCarType('F2', { rearAxleX: 0.74, rearAxleZ: 1.48 });
    expect(rain._rainPos.sprayX).toBeCloseTo(0.74, 5);
    expect(rain._rainPos.sprayZ).toBeCloseTo(1.48, 5);
  });
});

/* ══════════════════════════════════════════════════════════════════
   Phase C (arcade) — strafe crosswind coupling
   Sign chain (pinned in game-mode.test.js): strafe right ⇒ vx > 0 ⇒
   world −x ⇒ apparent wind −x in the car frame. main.js calls
   setCrosswind(−vx) on both effects, so vx > 0 ⇒ streaks/streamlines
   drift toward −x.
══════════════════════════════════════════════════════════════════ */
describe('AirflowEffect — arcade crosswind (Phase C)', () => {
  const SPEED = 180;                       // km/h — airV = 50 m/s
  const AIR_V = SPEED / 3.6;

  async function crosswindDeltas(c) {
    const { AirflowEffect } = await import('../effects.js');
    const airflow = new AirflowEffect(makeScene());
    airflow.setVisible(true);
    airflow.setSpeed(SPEED);
    airflow.setCrosswind(0);
    airflow.update(0.016, 0);
    const bases = airflow._ribbonLines.map(R => Float32Array.from(R.positions));
    airflow.setCrosswind(c);
    airflow.update(0.016, 0.016);
    const deltas = [];
    airflow._ribbonLines.forEach((R, r) => {
      const base = bases[r];
      for (let i = 0; i < base.length / 3; i++) {
        deltas.push({ dx: R.positions[i * 3] - base[i * 3], z: base[i * 3 + 2] });
      }
    });
    return deltas;
  }

  it('exposes setCrosswind(c)', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const a = new AirflowEffect(makeScene());
    expect(typeof a.setCrosswind).toBe('function');
  });

  it('shears every vertex by Δx = c·z/airV — growing downstream, at the pathBend point', async () => {
    const c = -6;
    const deltas = await crosswindDeltas(c);
    expect(deltas.length).toBeGreaterThan(100);
    let sawDownstream = false;
    for (const d of deltas) {
      expect(d.dx).toBeCloseTo((c * d.z) / AIR_V, 4);
      if (d.z > 2) sawDownstream = true;
    }
    expect(sawDownstream).toBe(true);
  });

  it('sign chain: strafe right (setCrosswind(−vx), vx > 0) drifts downstream verts −x', async () => {
    const deltas = await crosswindDeltas(-6);
    let checked = 0;
    for (const d of deltas) {
      if (d.z > 0.5) { expect(d.dx).toBeLessThan(0); checked++; }
    }
    expect(checked).toBeGreaterThan(50);
  });

  it('zero crosswind → zero drift (sim path byte-identical)', async () => {
    const deltas = await crosswindDeltas(0);
    for (const d of deltas) expect(d.dx).toBe(0);
  });

  it('composes additively with the road bend at the same application point', async () => {
    const { AirflowEffect } = await import('../effects.js');
    const { bendLookup } = await import('../track-path.js');
    const TABLE = {
      zMin: -24, step: 2,
      dx: Array.from({ length: 19 }, (_, i) => {
        const z = -24 + i * 2;
        return -(1 - Math.cos(z / 85)) * 85;   // analytic R 85 arc
      }),
    };
    const airflow = new AirflowEffect(makeScene());
    airflow.setVisible(true);
    airflow.setSpeed(SPEED);
    airflow.update(0.016, 0);
    const bases = airflow._ribbonLines.map(R => Float32Array.from(R.positions));
    airflow.setPathBend(TABLE);
    airflow.setCrosswind(-6);
    airflow.update(0.016, 0.016);
    airflow._ribbonLines.forEach((R, r) => {
      const base = bases[r];
      for (let i = 0; i < base.length / 3; i++) {
        const z = base[i * 3 + 2];
        expect(R.positions[i * 3] - base[i * 3])
          .toBeCloseTo(bendLookup(TABLE, z) + (-6 * z) / AIR_V, 4);
      }
    });
  });
});

describe('RainEffect — arcade crosswind (Phase C)', () => {
  it('exposes setCrosswind(c)', async () => {
    const { RainEffect } = await import('../effects.js');
    const rain = new RainEffect(makeScene());
    expect(typeof rain.setCrosswind).toBe('function');
  });

  it('streak tails drift by c·dt and heads lean toward c', async () => {
    const { RainEffect } = await import('../effects.js');
    const rain = new RainEffect(makeScene());
    rain.setVisible(true);
    rain.setSpeed(0);                        // windRear 0; gust(0) = 0 exactly
    const before = Float32Array.from(rain._dPos);
    rain.setCrosswind(5);
    rain.update(0.01, 0);
    const dp = rain._dPos;
    for (let i = 0; i < rain._dCount; i++) {
      expect(dp[i * 6]).toBeCloseTo(before[i * 6] + 5 * 0.01, 6);
      expect(dp[i * 6 + 3]).toBeGreaterThan(dp[i * 6]);   // head leans +x
    }
  });

  it('sign chain: strafe right (setCrosswind(−vx), vx > 0) sweeps streaks toward −x', async () => {
    const { RainEffect } = await import('../effects.js');
    const rain = new RainEffect(makeScene());
    rain.setVisible(true);
    rain.setSpeed(0);
    const before = Float32Array.from(rain._dPos);
    rain.setCrosswind(-6);
    rain.update(0.01, 0);
    const dp = rain._dPos;
    for (let i = 0; i < rain._dCount; i++) {
      expect(dp[i * 6]).toBeCloseTo(before[i * 6] - 6 * 0.01, 6);
      expect(dp[i * 6 + 3]).toBeLessThan(dp[i * 6]);      // head leans −x
    }
  });

  it('zero crosswind leaves the uncoupled x baseline byte-identical (ω = 0, t = 0)', async () => {
    const { RainEffect } = await import('../effects.js');
    const rain = new RainEffect(makeScene());
    rain.setVisible(true);
    rain.setSpeed(0);
    const before = Float32Array.from(rain._dPos);
    rain.setCrosswind(0);
    rain.update(0.01, 0);
    const dp = rain._dPos;
    for (let i = 0; i < rain._dCount; i++) {
      expect(dp[i * 6]).toBe(before[i * 6]);              // no lateral term at all
      expect(dp[i * 6 + 3]).toBe(dp[i * 6]);              // vertical streak
    }
  });
});
