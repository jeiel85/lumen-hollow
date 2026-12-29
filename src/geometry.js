import * as THREE from 'three';

// 정적인 마을 지오메트리를 메시 몇 개로 합치는 도구. 정점마다 위치·법선·색(+그늘짐)·재질 좌표를 담는다.
// 재질은 정점의 surf.z(칸 번호)로 고르므로, 재질이 달라도 드로우콜은 늘지 않는다(셰이더는 src/surface.js).

// 재질 칸. 순서는 tools/art/surfaces.py의 LAYERS와 같다. 값은 [칸 번호, 그림 한 장이 덮는 길이(m)]
export const SURFACES = {
  plain: [0, 3], roof: [1, 2.6], tin: [2, 2.6], plaster: [3, 3.6], brick: [4, 1.9], pave: [5, 2.4],
  asphalt: [6, 6], grass: [7, 4.2], dirt: [8, 4.5], wood: [9, 1.5], concrete: [10, 4], leaves: [11, 1.7],
};

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _v = new THREE.Vector3();
const _n = new THREE.Vector3();
const _nm = new THREE.Matrix3();
const _c = new THREE.Color();

const cache = new Map();

// 재질 좌표를 고를 기준 법선(면 법선)을 함께 남긴다. smooth면 그리는 법선은 부드럽게 둔다.
function prep(key, make, smooth = false) {
  let g = cache.get(key);
  if (!g) {
    g = make();
    if (g.index) g = g.toNonIndexed();
    const soft = smooth ? g.attributes.normal.clone() : null;
    g.computeVertexNormals();
    g.setAttribute('face', g.attributes.normal.clone());
    if (soft) g.setAttribute('normal', soft);
    cache.set(key, g);
  }
  return g;
}

// 박공 지붕용 삼각기둥. 단면은 x-y, 용마루는 z축. 모든 기본 도형처럼 원점 중심 단위 크기.
function makeGable() {
  const A = [-0.5, -0.5, 0.5], B = [-0.5, -0.5, -0.5], Cc = [0, 0.5, -0.5], D = [0, 0.5, 0.5];
  const E = [0.5, -0.5, 0.5], F = [0.5, -0.5, -0.5];
  const tris = [A, D, Cc, A, Cc, B, E, Cc, D, E, F, Cc, A, E, D, F, B, Cc];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(tris.flat(), 3));
  return g;
}

// 잎 뭉치: 울퉁불퉁한 공. 법선은 공 모양 그대로 두어 덩어리로 부드럽게 빛을 받는다.
function makeBlob(detail, seed) {
  const g = new THREE.IcosahedronGeometry(0.5, detail);
  const P = g.attributes.position;
  const N = g.attributes.normal;
  for (let i = 0; i < P.count; i++) {
    _v.fromBufferAttribute(P, i).normalize();
    const { x, y, z } = _v;
    const k = 1 + 0.13 * Math.sin(x * 7 + seed) * Math.sin(y * 6 + seed * 2.1) + 0.11 * Math.sin(z * 9 + seed * 3.7 + x * 4);
    P.setXYZ(i, x * 0.5 * k, y * 0.5 * k, z * 0.5 * k);
    N.setXYZ(i, x, y, z);
  }
  return g;
}

// 모서리를 깎은 상자의 본. 점마다 [부호 셋, 어느 면의 점인지]를 담고, 크기에 맞춘 좌표는 Builder.bev가 만든다.
const BEV = (() => {
  const out = [];
  const ax = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const at = (f, sg) => ({ f, s: sg });
  const push = (a, b, c, d, n) => {
    // 바깥을 보게 감는 방향을 맞춘다
    const p = [a, b, c, d].map((v) => v.s.map((k, i) => k * (v.f === i ? 1 : 0.9)));
    const e1 = p[1].map((k, i) => k - p[0][i]);
    const e2 = p[2].map((k, i) => k - p[0][i]);
    const cr = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const ok = cr[0] * n[0] + cr[1] * n[1] + cr[2] * n[2] > 0;
    const q = ok ? [a, b, c, d] : [a, d, c, b];
    if (a === d) out.push(...(ok ? [a, b, c] : [a, c, b]));
    else out.push(q[0], q[1], q[2], q[0], q[2], q[3]);
  };
  for (let f = 0; f < 3; f++) {
    const u = (f + 1) % 3, v = (f + 2) % 3;
    for (const s of [-1, 1]) {
      const mk = (a, b) => { const k = [0, 0, 0]; k[f] = s; k[u] = a; k[v] = b; return at(f, k); };
      push(mk(-1, -1), mk(1, -1), mk(1, 1), mk(-1, 1), ax[f].map((k) => k * s));
      // 면 f와 면 u 사이의 깎인 띠
      for (const t of [-1, 1]) {
        const e = (face, w) => { const k = [0, 0, 0]; k[f] = s; k[u] = t; k[v] = w; return at(face, k); };
        const n = [0, 0, 0]; n[f] = s; n[u] = t;
        push(e(f, -1), e(f, 1), e(u, 1), e(u, -1), n);
      }
    }
  }
  for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) {
    const a = at(0, [x, y, z]);
    push(a, at(1, [x, y, z]), at(2, [x, y, z]), a, [x, y, z]);
  }
  return out;
})();

export const geo = {
  box: () => prep('box', () => new THREE.BoxGeometry(1, 1, 1)),
  cyl: (seg = 8, top = 0.5) => prep(`cyl${seg}_${top}`, () => new THREE.CylinderGeometry(top, 0.5, 1, seg), true),
  cone: (seg = 7) => prep(`cone${seg}`, () => new THREE.ConeGeometry(0.5, 1, seg), seg > 5),
  ico: (detail = 0) => prep(`ico${detail}`, () => new THREE.IcosahedronGeometry(0.5, detail)),
  sphere: (w = 10, h = 6) => prep(`sph${w}_${h}`, () => new THREE.SphereGeometry(0.5, w, h), true),
  torus: (r = 0.12, seg = 16) => prep(`tor${r}_${seg}`, () => new THREE.TorusGeometry(0.5 - r, r, 6, seg), true),
  gable: () => prep('gable', makeGable),
  blob: (detail = 1, seed = 0) => prep(`blob${detail}_${seed}`, () => makeBlob(detail, seed), true),
};

// 이야기 무대(2~4장)와 소품의 색마다 정한 재질(Builder.dress). 마을은 짓는 자리에서 on()으로 고른다.
export const DRESS = {
  wood: [0x6e543d, 0x8a6a48, 0x9a6e4c, 0x5d4a3a, 0x8f6c4e, 0x7a4f36, 0x4f3627, 0xa8835c, 0x9a7650, 0x7a5a40, 0x4b3a32, 0x5a4232, 0x6b4e3a, 0xb89a6e, 0xb08a5a, 0x9a7a4a, 0x7a5a3e],
  plaster: [0xe6dccb, 0xd9cfbf, 0xe2d6bd, 0xc9b9a0, 0xb8b2a4, 0xc9c2b2, 0xbdb6a6, 0xe9e6dc, 0xf2f0ea, 0xe6e8e4, 0xeef0ec, 0xd9d4c8],
  concrete: [0x9a8f80, 0x8a9096, 0x6e747a, 0x5a5f64, 0x8f8a7c, 0x8c887e, 0x9a968a, 0xc9ccc8, 0x5d6a6e],
  tin: [0x5a7a96, 0x5a6a7a, 0x8a3a32],
  roof: [0x6d4e42],
  asphalt: [0x5a6062],
  grass: [0x7d8d5b, 0x86965c],
  dirt: [0xa8946a, 0x8a7a5a],
  leaves: [0x5f7a46, 0x6f8a4a],
};

export class Builder {
  constructor() {
    this.parts = [];
    this.count = 0;
    this._surf = 'plain';
    this._ao = 1;
    this._unit = -1;
    this._dress = null;
  }

  // 재질을 따로 고르지 않은 도형은 색으로 재질을 고른다. table: { 재질: [색...] }
  dress(table) {
    this._dress = new Map(Object.entries(table).flatMap(([surf, colors]) => colors.map((c) => [c, surf])));
    return this;
  }

  _surfOf(color) {
    return this._surf === 'plain' ? this._dress?.get(color) ?? 'plain' : this._surf;
  }

  // 이 뒤로 더하는 도형의 재질. b.on('brick').add(...)
  on(surf) {
    if (!SURFACES[surf]) throw new Error(`모르는 재질: ${surf}`);
    this._surf = surf;
    return this;
  }

  // 이 뒤로 더하는 도형의 그늘짐(1이면 없음)
  shade(ao) {
    this._ao = ao;
    return this;
  }

  // 이 뒤로 더하는 도형은 재질 좌표 대신 [0..1 가로, 0..1 세로, 종류 + 씨]를 담는다(창: windowMaterial이 읽는다)
  unit(kind) {
    this._unit = kind;
    return this;
  }

  _part(n, x, z) {
    const part = {
      n, x, z,
      pos: new Float32Array(n * 3), nor: new Int8Array(n * 4), col: new Uint16Array(n * 4), surf: new Float32Array(n * 3),
    };
    this.parts.push(part);
    this.count += n;
    return part;
  }

  _matrix(x, y, z, sx, sy, sz, color, ry, rx, rz) {
    _e.set(rx, ry, rz);
    _q.setFromEuler(_e);
    _p.set(x, y, z);
    _s.set(sx, sy, sz);
    _m.compose(_p, _q, _s);
    _nm.getNormalMatrix(_m);
    if (color && color.isColor) _c.copy(color);
    else _c.set(color);
  }

  // i번째 정점을 쓴다. (lx, ly, lz)는 크기를 곱한 지역 좌표(m), face는 면의 지역 법선 축 번호(재질 좌표용), jit은 도형마다 다른 어긋남
  _put(part, i, lx, ly, lz, face, layer, tile, ju, jv) {
    const k = i * 3;
    part.pos[k] = _v.x; part.pos[k + 1] = _v.y; part.pos[k + 2] = _v.z;
    const c = i * 4;
    part.nor[c] = Math.round(_n.x * 127); part.nor[c + 1] = Math.round(_n.y * 127); part.nor[c + 2] = Math.round(_n.z * 127);
    part.col[c] = Math.min(1, _c.r) * 65535; part.col[c + 1] = Math.min(1, _c.g) * 65535; part.col[c + 2] = Math.min(1, _c.b) * 65535;
    part.col[c + 3] = this._ao * 65535;
    const u = face === 0 ? lz : lx;
    const v = face === 1 ? -lz : ly;
    part.surf[k] = u / tile + ju; part.surf[k + 1] = v / tile + jv; part.surf[k + 2] = layer;
  }

  add(g, x, y, z, sx, sy, sz, color, ry = 0, rx = 0, rz = 0) {
    this._matrix(x, y, z, sx, sy, sz, color, ry, rx, rz);
    const [layer, tile] = SURFACES[this._surfOf(color)];
    const P = g.attributes.position;
    const N = g.attributes.normal;
    const F = g.attributes.face ?? N;
    const part = this._part(P.count, x, z);
    const ju = Math.abs(Math.sin(x * 1.7 + z * 2.3)) * 7;
    const jv = Math.abs(Math.sin(x * 3.1 - z * 1.1)) * 7;
    for (let i = 0; i < P.count; i++) {
      const px = P.getX(i), py = P.getY(i), pz = P.getZ(i);
      _v.set(px, py, pz).applyMatrix4(_m);
      _n.fromBufferAttribute(N, i).applyMatrix3(_nm).normalize();
      const fx = Math.abs(F.getX(i)) / sx, fy = Math.abs(F.getY(i)) / sy, fz = Math.abs(F.getZ(i)) / sz;
      const face = fy >= fx && fy >= fz ? 1 : fx > fz ? 0 : 2;
      this._put(part, i, px * sx, py * sy, pz * sz, face, layer, tile, ju, jv);
      if (this._unit >= 0) {
        part.surf[i * 3] = (face === 0 ? pz : px) + 0.5;
        part.surf[i * 3 + 1] = py + 0.5;
        part.surf[i * 3 + 2] = this._unit + (ju % 1) * 0.98;
      }
    }
    return this;
  }

  // 모서리를 r(m)만큼 깎은 상자. 깎인 띠의 법선은 두 면 사이를 이어 모서리에 빛이 맺힌다.
  bev(x, y, z, sx, sy, sz, color, ry = 0, rx = 0, rz = 0, r = 0.05) {
    this._matrix(x, y, z, 1, 1, 1, color, ry, rx, rz);
    const [layer, tile] = SURFACES[this._surfOf(color)];
    const h = [sx / 2, sy / 2, sz / 2];
    const b = Math.min(r, h[0] * 0.6, h[1] * 0.6, h[2] * 0.6);
    const part = this._part(BEV.length, x, z);
    const ju = Math.abs(Math.sin(x * 1.7 + z * 2.3)) * 7;
    const jv = Math.abs(Math.sin(x * 3.1 - z * 1.1)) * 7;
    const l = [0, 0, 0];
    for (let i = 0; i < BEV.length; i++) {
      const { f, s } = BEV[i];
      for (let k = 0; k < 3; k++) l[k] = s[k] * (k === f ? h[k] : h[k] - b);
      _v.set(l[0], l[1], l[2]).applyMatrix4(_m);
      _n.set(f === 0 ? s[0] : 0, f === 1 ? s[1] : 0, f === 2 ? s[2] : 0).applyMatrix3(_nm).normalize();
      this._put(part, i, l[0], l[1], l[2], f, layer, tile, ju, jv);
    }
    return this;
  }

  _join(parts) {
    let n = 0;
    for (const p of parts) n += p.n;
    const pos = new Float32Array(n * 3), nor = new Int8Array(n * 4), col = new Uint16Array(n * 4), surf = new Float32Array(n * 3);
    let o = 0;
    for (const p of parts) {
      pos.set(p.pos, o * 3); nor.set(p.nor, o * 4); col.set(p.col, o * 4); surf.set(p.surf, o * 3);
      o += p.n;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 4, true));
    g.setAttribute('color', new THREE.BufferAttribute(col, 4, true));
    g.setAttribute('surf', new THREE.BufferAttribute(surf, 3));
    g.computeBoundingSphere();
    return g;
  }

  build() {
    const g = this._join(this.parts);
    this.parts = null;
    return g;
  }

  // 한 변 size(m) 칸마다 지오메트리 하나씩. 화면 밖 칸은 그리지 않게(절두체 컬링) 큰 마을을 나눈다.
  buildChunks(size) {
    const cells = new Map();
    for (const p of this.parts) {
      const key = `${Math.round(p.x / size)},${Math.round(p.z / size)}`;
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(p);
    }
    this.parts = null;
    return [...cells.values()].map((parts) => this._join(parts));
  }
}

// 지역 좌표계(정면 = +z)로 건물을 짓고 a 라디안만큼 돌려 배치한다.
export class Frame {
  constructor(x, z, a) {
    this.x = x;
    this.z = z;
    this.a = a;
    this.c = Math.cos(a);
    this.s = Math.sin(a);
  }

  px(lx, lz) {
    return this.x + lx * this.c + lz * this.s;
  }

  pz(lx, lz) {
    return this.z - lx * this.s + lz * this.c;
  }

  add(b, g, lx, ly, lz, sx, sy, sz, color, ry = 0, rx = 0, rz = 0) {
    b.add(g, this.px(lx, lz), ly, this.pz(lx, lz), sx, sy, sz, color, this.a + ry, rx, rz);
  }

  bev(b, lx, ly, lz, sx, sy, sz, color, ry = 0, rx = 0, rz = 0, r = 0.05) {
    b.bev(this.px(lx, lz), ly, this.pz(lx, lz), sx, sy, sz, color, this.a + ry, rx, rz, r);
  }

  // 회전된 직사각형 바닥면의 AABB (90도 단위 회전만 사용)
  aabb(lx, lz, w, d, pad = 0) {
    const swap = Math.abs(this.s) > 0.5;
    const hw = (swap ? d : w) / 2 + pad;
    const hd = (swap ? w : d) / 2 + pad;
    const cx = this.px(lx, lz);
    const cz = this.pz(lx, lz);
    return { t: 0, x0: cx - hw, x1: cx + hw, z0: cz - hd, z1: cz + hd };
  }
}

export function tint(hex, rng, amount = 0.05) {
  const c = new THREE.Color(hex);
  const hsl = {};
  c.getHSL(hsl);
  c.setHSL(
    (hsl.h + rng.range(-amount, amount) * 0.25 + 1) % 1,
    hsl.s,
    THREE.MathUtils.clamp(hsl.l + rng.range(-amount, amount), 0, 1),
  );
  return c;
}
