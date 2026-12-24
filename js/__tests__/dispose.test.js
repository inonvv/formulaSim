import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'fs';
import * as THREE from 'three';
import { disposeTree } from '../dispose.js';

/* Counts live dispose() events, the signal the renderer frees GPU memory on. */
const watch = (res) => { const fn = vi.fn(); res.addEventListener('dispose', fn); return fn; };

describe('disposeTree', () => {
  it('disposes every geometry, material (arrays too) and texture once', () => {
    const map = new THREE.Texture(), normalMap = new THREE.Texture();
    const geo = new THREE.BoxGeometry(), geo2 = new THREE.BoxGeometry();
    const a = new THREE.MeshStandardMaterial({ map, normalMap });
    const b = new THREE.MeshStandardMaterial({ map });
    const root = new THREE.Group(), inner = new THREE.Group();
    inner.add(new THREE.Mesh(geo, [a, b]));
    root.add(inner, new THREE.Mesh(geo, a), new THREE.LineSegments(geo2, b));
    const spies = [map, normalMap, geo, geo2, a, b].map(watch);
    disposeTree(root);
    for (const s of spies) expect(s).toHaveBeenCalledTimes(1);
  });

  it('accepts null and empty groups', () => {
    expect(() => { disposeTree(null); disposeTree(new THREE.Group()); }).not.toThrow();
  });
});

describe('scenery rebuild frees the old scenery', () => {
  it('leaving Spa disposes every scenery geometry', async () => {
    const ctx = new Proxy({}, { get: (_, k) => (k === 'measureText' ? () => ({ width: 10 }) : () => ({ addColorStop() {} })), set: () => true });
    vi.stubGlobal('document', { createElement: () => ({ width: 0, height: 0, getContext: () => ctx }) });
    try {
      const { buildTrack } = await import('../track.js');
      const { buildCircuit } = await import('../circuit.js');
      const { SPA } = await import('../circuits/spa-data.js');
      const { SPA_SCENERY } = await import('../circuits/spa-scenery.js');
      const track = buildTrack();
      track.setLayout('circuit', buildCircuit(SPA), SPA_SCENERY);
      const spies = [];
      track.group.getObjectByName('scenery').traverse(o => { if (o.geometry) spies.push(watch(o.geometry)); });
      expect(spies.length).toBeGreaterThan(50);
      track.setLayout('test');
      expect(spies.filter(s => !s.mock.calls.length).length).toBe(0);
    } finally { vi.unstubAllGlobals(); }
  });
});

/* main.js cannot load in node, so scan it like effect-stub.test.js does. */
describe('spawnCar frees cars', () => {
  const src = readFileSync(new URL('../main.js', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('async function spawnCar'), src.indexOf('let airflow, rain'));
  it('disposes a superseded load', () => {
    expect(body).toMatch(/if \(!carSpawnGuard\.isCurrent\(myToken\)\) \{\s*disposeTree\(grp\);\s*return;/);
  });
  it('disposes the replaced car only after the CFD overlay let go of it', () => {
    expect(body.indexOf('disposeTree(oldCar)')).toBeGreaterThan(body.indexOf('cfd.setCarType('));
  });
});
