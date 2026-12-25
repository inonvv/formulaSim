/**
 * dust-effect.js — what the tyres throw up on a rally road.
 *
 * Dust: soft puffs that leave the tyre with the ground (in the car's frame
 * the ground runs backwards at road speed), then hang, grow and fade.
 * Clods: small solid stones, or mud when the road is wet, on ballistic arcs.
 * The amounts come from rally-surface.js, so the picture follows the road.
 */
import * as THREE from 'three';

const DUST = 420, CLODS = 260;
const GROUND_Y = -0.33;
const rnd = (a, b) => a + Math.random() * (b - a);

function material(soft) {
  return new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color(0xffffff) } },
    vertexShader: /* glsl */ `
      attribute float aSize;
      attribute float aFade;
      varying float vFade;
      void main() {
        vFade = aFade;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        // World metres to pixels; the cap keeps phones fast when a puff is close.
        gl_PointSize = min(aSize * projectionMatrix[1][1] * 420.0 / max(-mv.z, 0.1), ${soft ? '190.0' : '14.0'});
        // Fade out in front of the lens instead of filling it.
        vFade *= smoothstep(0.6, 3.0, -mv.z);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      varying float vFade;
      void main() {
        float r = length(gl_PointCoord - vec2(0.5));
        if (r > 0.5 || vFade < 0.004) discard;
        gl_FragColor = vec4(uColor, vFade * ${soft ? 'smoothstep(0.5, 0.0, r)' : 'smoothstep(0.5, 0.38, r)'});
      }`,
    transparent: true,
    depthWrite: false,
  });
}

function pool(n, soft) {
  const geo = new THREE.BufferGeometry();
  const p = { n, pos: new Float32Array(n * 3).fill(-999), vel: new Float32Array(n * 3), size: new Float32Array(n), fade: new Float32Array(n),
    age: new Float32Array(n).fill(9), life: new Float32Array(n).fill(1), peak: new Float32Array(n), next: 0, due: 0, geo, mat: material(soft) };
  geo.setAttribute('position', new THREE.BufferAttribute(p.pos, 3));
  geo.setAttribute('aSize', new THREE.BufferAttribute(p.size, 1));
  geo.setAttribute('aFade', new THREE.BufferAttribute(p.fade, 1));
  p.points = new THREE.Points(geo, p.mat);
  p.points.frustumCulled = false;
  return p;
}

const DRY = new THREE.Color(0xa58c6b), PALE = new THREE.Color(0xe0cfb2), MUD = new THREE.Color(0x2c1e14), STONE = new THREE.Color(0x6a5a48);

export class DustEffect {
  constructor(scene) {
    this.group = new THREE.Group();
    this.group.name = 'dust';
    this.dust = pool(DUST, true);
    this.clods = pool(CLODS, false);
    this.group.add(this.dust.points, this.clods.points);
    scene.add(this.group);
    this.wheels = [];
    this.setCar(null);
  }

  /** Wheel contact points from the car's measure; the driven ones throw more. */
  setCar(m, awd = false) {
    const fx = m?.frontAxleX ?? 0.8, rx = m?.rearAxleX ?? 0.8, fz = m?.frontAxleZ ?? -1.5, rz = m?.rearAxleZ ?? 1.6;
    const f = awd ? 0.7 : 0.35;
    this.wheels = [[-fx, fz, f], [fx, fz, f], [-rx, rz, 1], [rx, rz, 1]];
  }

  _spawn(p, w, v, slip, soft) {
    const i = p.next; p.next = (i + 1) % p.n;
    const [x, z] = w, j = i * 3;
    p.pos[j] = x + rnd(-0.12, 0.12); p.pos[j + 1] = GROUND_Y + rnd(0.02, 0.12); p.pos[j + 2] = z + rnd(0.05, 0.35);
    p.age[i] = 0;
    if (soft) {
      p.vel[j] = Math.sign(x) * rnd(0, 0.9) + rnd(-0.4, 0.4); p.vel[j + 1] = rnd(0.3, 1.3); p.vel[j + 2] = v * rnd(0.45, 0.8);
      p.life[i] = rnd(0.9, 1.9); p.peak[i] = rnd(0.22, 0.45);
    } else {
      const k = 0.12 + 0.3 * slip;                                   // spinning tyres throw further
      p.vel[j] = Math.sign(x) * rnd(-0.3, 1.2); p.vel[j + 1] = rnd(0.8, 1.6 + v * k); p.vel[j + 2] = rnd(2, 4 + v * 0.5);
      p.life[i] = rnd(0.4, 0.9); p.peak[i] = 0.95; p.size[i] = rnd(0.02, 0.055);
    }
  }

  /**
   * @param {object} s  surface state (rally-surface.js) or null: nothing new
   *                    is thrown up, what hangs in the air fades out
   * @param {number} v  road speed [m/s];  slip 0..1 how hard the tyres work
   */
  update(dt, s, v, slip = 0, ax = 0) {
    if (!(dt > 0)) return;
    const { dust, clods } = this;
    if (s && v > 1) {
      const mud = s.mud ?? 0;
      dust.mat.uniforms.uColor.value.copy(DRY).lerp(PALE, s.dust);
      clods.mat.uniforms.uColor.value.copy(STONE).lerp(MUD, Math.min(1, mud * 2));
      const speed = Math.min(1, v / 22);
      dust.due += dt * 300 * s.dust * speed * (0.5 + 0.5 * slip);
      clods.due += dt * 220 * Math.max(s.dust * 0.45, mud) * speed * (0.35 + 0.65 * slip);
      for (const [p, soft] of [[dust, true], [clods, false]]) {
        p.due = Math.min(p.due, 40);
        for (; p.due >= 1; p.due--) {
          const w = this.wheels[Math.floor(Math.random() * 4)];
          if (Math.random() < w[2]) this._spawn(p, w, v, slip, soft);
        }
      }
    }
    let live = false;
    for (const p of [dust, clods]) {
      const soft = p === dust;
      for (let i = 0; i < p.n; i++) {
        if (p.age[i] >= p.life[i]) { p.fade[i] = 0; continue; }
        live = true;
        p.age[i] += dt;
        const j = i * 3, u = Math.min(1, p.age[i] / p.life[i]);
        if (soft) {
          p.vel[j + 1] *= 1 - Math.min(1, 1.5 * dt);
          p.vel[j + 2] += (v - p.vel[j + 2]) * Math.min(1, 2.5 * dt);      // air drag: it stays with the ground
          p.size[i] = 0.35 + 3.0 * Math.sqrt(u);
          p.fade[i] = p.peak[i] * Math.min(1, u * 10) * (1 - u) ** 1.3;
        } else {
          p.vel[j + 1] -= 9.8 * dt;
          p.fade[i] = p.pos[j + 1] < GROUND_Y ? 0 : p.peak[i] * Math.min(1, 4 * (1 - u));
        }
        p.vel[j] += ax * dt;
        for (let k = 0; k < 3; k++) p.pos[j + k] += p.vel[j + k] * dt;
      }
      for (const a of ['position', 'aSize', 'aFade']) p.geo.attributes[a].needsUpdate = true;
    }
    this.group.visible = live;
  }
}
