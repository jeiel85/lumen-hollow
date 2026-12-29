import * as THREE from 'three';
import { Builder, Frame, geo, tint } from './geometry.js';
import { Rng } from './rng.js';
import { tr, isKo } from './i18n.js';
import { surfaceMaterial, windowMaterial, LightField, bakeGroundShade, mirrored, shared } from './surface.js';

// 마을: 5x5 블록, 블록 24m(인도 포함) + 도로 8m = 피치 32m.
export const PITCH = 32;
export const EDGE = 84; // 아스팔트 끝
export const BOUND = 87; // 플레이어 이동 한계
export const LAMP_RADIUS = 5.6; // 켜진 가로등의 안전 반경
export const TRUCK_LAMP_RADIUS = 4.2; // 트럭 짐칸 작업등의 안전 반경
// 배전: 빛 경계에 붙어 버티는 그늘이 하나가 그 구역 부하를 초당 이만큼 올린다. 부하가 1이 되면 차단기가 내려간다.
export const LOAD_PER_SHADE = 0.016;
const LOAD_DECAY = 0.04; // 아무도 누르지 않을 때 초당 빠지는 부하
// 전압 출렁임(#57 밤 사건): 깜박이며 알리는 시간과 그 뒤 꺼져 있는 시간(초)
export const DIP_WARN = 0.8;
export const DIP_DARK = 3.2;
// 탈 수 있는 트럭을 세워 두는 곳: 은신처 남쪽 도로의 북쪽 차선, 앞이 트인 서쪽을 향해.
export const CAR_SPAWN = { x: 4, z: 13.4, a: -Math.PI / 2 };
const LOT_Y = 0.16;
const ROADS = [-80, -48, -16, 16, 48, 80];

const C = {
  grassOuter: 0x6d7a4a, road: 0x54595a, line: 0xe4d9bc, crosswalk: 0xd8d3c4,
  sidewalk: 0xa9a69b, curb: 0xb9b5a8, grass: 0x7f8d52, dirt: 0x94724c, gravel: 0x958f80, paving: 0xaaa290, path: 0xa88e68,
  foundation: 0x86827a,
  // 읍내 주택: 붉은 벽돌·미색 미장, 함석지붕은 파랑·초록·빨강, 기와는 먹색
  houseWalls: [0xe2d3b6, 0xa0523f, 0xcfcab9, 0xb06246, 0xdccfae, 0x94493a, 0xbdb8a2, 0xd8c294],
  roofs: [0x35638f, 0x3f7a5b, 0x9c4133, 0x33747b, 0x4a5560, 0x565a5e],
  shopWalls: [0xcdbd9e, 0xb9a585, 0xa6b6ae, 0xc9a68b, 0x8fa699, 0xc0b3a2],
  roofFlat: 0x7f7c72, trim: 0xe6dfcd, glass: 0x2c3a42, door: 0x4a372b, wood: 0x7d5c40, brick: 0x8f4d3e,
  slab: 0xbcb6a6, tank: [0x2f7a4b, 0x2c5f96, 0x3f8a6a], jar: 0x5d3524, concrete: 0x94938a, wire: 0x15191b,
  center: 0xcf9f2c, paddy: 0x4f6f68, rice: [0x86a83f, 0x93b84c, 0x7a9e3b],
  pine: [0x48623f, 0x556b3d, 0x3f5638, 0x657540], leaf: [0x5f7d40, 0x7b8d45, 0x50704a, 0x8f924a], trunk: 0x5f4532,
  barn: 0xb9b6a8, fence: 0x7d654d, crop: [0x70843a, 0x809541, 0x627d38], hay: 0xc6a452,
  cars: [0x8a5f4c, 0x567882, 0xbfae80, 0x68784f, 0x9c4b3b, 0xcfc8b8, 0x4b5c70], tyre: 0x1f2022,
  tower: 0xb2ab99, metal: 0x737a7d, dark: 0x2a2f32, awning: [0xa8483c, 0x3f6f61, 0xc08f36, 0x4c5f86],
  bench: 0x74553a, water: 0x2f4d54, pole: 0x2f3638, boxBody: 0x55705d, sign: 0x262c30,
};
// 벽돌로 쌓는 벽 색(나머지는 미장)
const BRICKS = new Set([0xa0523f, 0xb06246, 0x94493a]);
const TILES = new Set([0x4a5560, 0x565a5e]);

const TYPES = [
  ['farm', 'houses', 'tower', 'houses', 'farm'],
  ['houses', 'shops', 'pharmacy', 'shops', 'houses'],
  ['park', 'shops', 'home', 'diner', 'park'],
  ['houses', 'houses', 'shops', 'houses', 'houses'],
  ['barn', 'houses', 'park', 'houses', 'farm'],
];

const ZONE_MAP = ['AABCC', 'AABCC', 'DDHEE', 'FFGII', 'FFGII'];
// 배전반에 그리는 3×3 구역 배치(북쪽이 위). 블록 지도 ZONE_MAP을 구역 단위로 줄인 것.
export const ZONE_GRID = ['ABC', 'DHE', 'FGI'];

export const ZONE_NAMES = {
  A: tr('서북 농장'), B: tr('약국 거리'), C: tr('동북 주택가'), D: tr('서쪽 공원'), E: tr('골목식당 거리'),
  F: tr('헛간 들판'), G: tr('남쪽 광장'), H: tr('은신처'), I: tr('동남 주택가'),
};

// 마을 번호(#59). 0은 이야기·공유 보급품이 묶인 기본 마을이고, 1~999999는 1장을 마친 뒤 새 판에서 고르는 다른 마을이다.
// 다른 마을은 블록 종류 배치를 8가지 대칭(돌리기·뒤집기) 가운데 하나로 바꾸고(은신처는 가운데 그대로) 마을 난수를 바꾼다.
// 구역 글자(A~I)는 자리(ZONE_GRID)를 가리키고, 이름은 그 자리에 온 동네와 방위로 다시 짓는다. 설계는 DECISIONS.md "마을 번호".
export const DEFAULT_VILLAGE = 0;
export const MAX_VILLAGE = 999999;
export const isVillage = (v) => Number.isInteger(v) && v >= 0 && v <= MAX_VILLAGE;
// 기본 마을에서 각 구역에 있던 동네: 이름 뒷부분과 방위를 붙이는지
const QUARTER = {
  A: [tr('농장'), true], B: [tr('약국 거리'), false], C: [tr('주택가'), true], D: [tr('공원'), true], E: [tr('골목식당 거리'), false],
  F: [tr('헛간 들판'), false], G: [tr('광장'), true], H: [tr('은신처'), false], I: [tr('주택가'), true],
};
const BEARING = { A: tr('서북'), B: tr('북쪽'), C: tr('동북'), D: tr('서쪽'), E: tr('동쪽'), F: tr('서남'), G: tr('남쪽'), I: tr('동남') };

// 다른 마을의 대칭 번호(1~7, 기본 마을은 0 = 그대로)
export function villageTurn(v) {
  return v === DEFAULT_VILLAGE ? 0 : 1 + ((Math.imul(v, 2654435761) >>> 0) % 7);
}

// 대칭 t로 (row, col) 자리에 올 원래 자리. t: 0~3은 90°씩 돌리기, 4~7은 좌우로 뒤집은 뒤 돌리기.
function source(t, row, col) {
  let r = row;
  let c = t >= 4 ? 4 - col : col;
  for (let k = 0; k < t % 4; k++) [r, c] = [4 - c, r];
  return [r, c];
}

// 마을 번호의 블록 종류 배치와 구역 이름
export function villageLayout(v) {
  const t = villageTurn(v);
  const types = [];
  const names = {};
  for (let row = 0; row < 5; row++) {
    types.push([]);
    for (let col = 0; col < 5; col++) {
      const [r, c] = source(t, row, col);
      types[row].push(TYPES[r][c]);
      const here = ZONE_MAP[row][col];
      const [word, bearing] = QUARTER[ZONE_MAP[r][c]];
      names[here] = bearing ? `${BEARING[here]} ${word}` : word;
    }
  }
  return { types, names };
}

const LOT_COLOR = {
  houses: C.grass, home: C.grass, park: C.grass, farm: C.dirt, barn: C.dirt,
  tower: C.gravel, shops: C.paving, pharmacy: C.paving, diner: C.paving,
};

const LOT_SURF = {
  houses: 'grass', home: 'grass', park: 'grass', farm: 'dirt', barn: 'dirt',
  tower: 'dirt', shops: 'pave', pharmacy: 'pave', diner: 'pave',
};

const WARM = new THREE.Color(1.0, 0.72, 0.42);
const SODIUM = new THREE.Color(1.0, 0.47, 0.12); // 나트륨 가로등
const _col = new THREE.Color();
const _mat4 = new THREE.Matrix4();

// 신호 기둥: 위로 갈수록 옅어지는 가산 원통(uv.y 0→1). 배전함과 옷가지 꾸러미가 같은 셰이더를 써서
// 프로그램을 공유한다(시작 때 미리 컴파일되므로 꾸러미가 처음 나타날 때 멈추지 않는다).
export function makeBeaconMaterial(color) {
  return new THREE.ShaderMaterial({
    uniforms: { uOpacity: { value: 0 }, uColor: { value: new THREE.Color(color) } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: 'uniform float uOpacity; uniform vec3 uColor; varying vec2 vUv; void main(){ float a = pow(clamp(1.0 - vUv.y, 0.0, 1.0), 2.2) * uOpacity; gl_FragColor = vec4(uColor, a); }',
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  });
}

// 한글 간판. [글귀, 바탕, 글자색]. 약국·골목식당은 이야기에 나오는 가게라 따로 고정한다.
// 글귀는 한국어가 열쇠이고(가게 고르기), 그릴 때 tr()로 화면 언어로 바꾼다(영어판은 간판도 영어, #60 사용자 결정).
const SIGNS = [
  ['약국', '#2f7d5a', '#ffffff'], ['골목식당', '#b34d5a', '#fff3e6'],
  ['슈퍼', '#c8372d', '#ffffff'], ['철물점', '#2d5f9a', '#ffffff'], ['세탁소', '#ffffff', '#2d5f9a'],
  ['다방', '#6a3b2a', '#ffe7b8'], ['미용실', '#ffffff', '#c8372d'], ['분식', '#f2c230', '#2a1c10'],
  ['문구사', '#3f8a5a', '#ffffff'], ['정육점', '#ffffff', '#b8241f'], ['식당', '#c8372d', '#fff3c4'],
  ['전파사', '#2d4f7a', '#ffe48a'], ['양품점', '#ffffff', '#3a3a3a'], ['부동산', '#1f6b8a', '#ffffff'],
  ['사진관', '#ffffff', '#1f4f7a'], ['방앗간', '#f0e2c0', '#8a3a1c'], ['이발소', '#ffffff', '#c8372d'],
  ['꽃집', '#f6d7e0', '#a8325a'], ['수선집', '#e9e3d4', '#3a4a5a'], ['반찬가게', '#f2c230', '#3a2a10'],
];
const SIGN_COLS = 2;
const SIGN_ROWS = 16;

// 간판 글귀를 한 장의 캔버스에 모은다. 서버 테스트(Node)처럼 글자를 못 그리는 환경에서는 바탕색만 칠한다.
function makeSignAtlas() {
  const cw = 256, ch = 64;
  const cv = document.createElement('canvas');
  cv.width = cw * SIGN_COLS;
  cv.height = ch * SIGN_ROWS;
  const g = cv.getContext('2d');
  SIGNS.forEach(([text, bg, fg], i) => {
    const x = (i % SIGN_COLS) * cw;
    const y = Math.floor(i / SIGN_COLS) * ch;
    g.fillStyle = bg;
    g.fillRect(x, y, cw, ch);
    if (typeof g.fillText !== 'function') return;
    g.fillStyle = fg;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const label = isKo ? text : tr(text).toUpperCase();
    const size = isKo ? (text.length > 3 ? 36 : 44) : label.length > 9 ? 28 : label.length > 6 ? 32 : 38;
    // 한글 글꼴은 주요 운영체제에 다 있다(윈도 맑은 고딕, 애플 SD 산돌고딕, 안드로이드 Noto Sans CJK). 없는 기기(한글 글꼴 없는 리눅스)는
    // 빈 상자가 될 수 있어, 간판 글귀만 담은 부분 글꼴을 함께 둘지는 Backlog(#25).
    g.font = `800 ${size}px "Malgun Gothic", "Apple SD Gothic Neo", "Noto Sans KR", "Noto Sans CJK KR", sans-serif`;
    g.fillText(label, x + cw / 2, y + ch / 2 + 2, cw - 24);
  });
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function hash(n) {
  const s = Math.sin(n * 127.1) * 43758.5453;
  return s - Math.floor(s);
}

export function makePoolTexture() {
  const size = 128;
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const g = cv.getContext('2d');
  const grd = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.35, 'rgba(150,150,150,1)');
  grd.addColorStop(0.75, 'rgba(40,40,40,1)');
  grd.addColorStop(1, 'rgba(0,0,0,1)');
  g.fillStyle = grd;
  g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// 시야를 가리는 충돌체: 건물·차처럼 두께가 있는 상자만(울타리·전봇대·나무 줄기는 손전등 빛이 넘어간다).
export function sightBoxes(colliders) {
  return colliders.filter((c) => c.t === 0 && Math.min(c.x1 - c.x0, c.z1 - c.z0) >= 0.6);
}

// 선분 a→b가 상자 가운데 하나라도 지나는가(손전등·전조등이 벽 너머를 비추지 못하게, #14). 슬랩 방식.
export function segmentBlocked(boxes, ax, az, bx, bz) {
  const dx = bx - ax;
  const dz = bz - az;
  for (const c of boxes) {
    if (Math.max(ax, bx) < c.x0 || Math.min(ax, bx) > c.x1 || Math.max(az, bz) < c.z0 || Math.min(az, bz) > c.z1) continue;
    let t0 = 0;
    let t1 = 1;
    let hit = true;
    for (const [o, d, lo, hi] of [[ax, dx, c.x0, c.x1], [az, dz, c.z0, c.z1]]) {
      if (Math.abs(d) < 1e-9) {
        if (o < lo || o > hi) { hit = false; break; }
        continue;
      }
      let u = (lo - o) / d;
      let v = (hi - o) / d;
      if (u > v) [u, v] = [v, u];
      t0 = Math.max(t0, u);
      t1 = Math.min(t1, v);
      if (t0 > t1) { hit = false; break; }
    }
    if (hit) return true;
  }
  return false;
}

// ---------------------------------------------------------------- 충돌체 격자
// 정적 충돌체(t: 0 축 정렬 상자, t: 1 원)를 한 변 GRID_CELL m 칸에 나눠 담아, 질의 근처 칸에 걸친 것만 훑는다
// (마을은 충돌체가 약 930개라 매번 전부 훑으면 트럭·플레이어 충돌이 그만큼 돈다).
// 충돌체는 만든 뒤 움직이지 않고 목록 끝에 더해지기만 한다(이야기 소품이 마을 생성 뒤에 더해진다).
// 그래서 목록 길이나 마지막 충돌체가 달라졌을 때만 다시 만든다. 목록 배열(마을·2~4장 무대)마다 따로 둔다.
// 충돌체를 제자리에서 옮기거나 바꿔 끼우면 격자가 따라가지 못한다(그럴 땐 목록을 새로 만든다).
const GRID_CELL = 4;
const GRID_MIN = 48; // 이보다 적으면 격자 없이 전부 훑는다(2~4장 무대처럼 작은 목록)
const grids = new WeakMap();

function gridOf(colliders) {
  const n = colliders.length;
  let g = grids.get(colliders);
  if (g && g.n === n && g.last === colliders[n - 1]) return g;
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  const box = new Float64Array(n * 4); // 충돌체마다 경계 상자(x0, z0, x1, z1)
  for (let i = 0; i < n; i++) {
    const c = colliders[i];
    const b = c.t === 0 ? [c.x0, c.z0, c.x1, c.z1] : [c.x - c.r, c.z - c.r, c.x + c.r, c.z + c.r];
    box.set(b, i * 4);
    x0 = Math.min(x0, b[0]);
    z0 = Math.min(z0, b[1]);
    x1 = Math.max(x1, b[2]);
    z1 = Math.max(z1, b[3]);
  }
  const cols = Math.max(1, Math.floor((x1 - x0) / GRID_CELL) + 1);
  const rows = Math.max(1, Math.floor((z1 - z0) / GRID_CELL) + 1);
  const cellX = (x) => Math.min(cols - 1, Math.max(0, Math.floor((x - x0) / GRID_CELL)));
  const cellZ = (z) => Math.min(rows - 1, Math.max(0, Math.floor((z - z0) / GRID_CELL)));
  // 칸마다 충돌체 번호(오름차순)를 이어 붙인 배열(start[k]..start[k+1])
  const start = new Int32Array(cols * rows + 1);
  const each = (i, fn) => {
    const ca = cellX(box[i * 4]), cb = cellX(box[i * 4 + 2]);
    const ra = cellZ(box[i * 4 + 1]), rb = cellZ(box[i * 4 + 3]);
    for (let r = ra; r <= rb; r++) for (let c = ca; c <= cb; c++) fn(r * cols + c);
  };
  for (let i = 0; i < n; i++) each(i, (k) => start[k + 1]++);
  for (let k = 0; k < cols * rows; k++) start[k + 1] += start[k];
  const items = new Int32Array(start[cols * rows]);
  const fill = start.slice(0, cols * rows);
  for (let i = 0; i < n; i++) each(i, (k) => { items[fill[k]++] = i; });
  g = { n, last: colliders[n - 1], x0, z0, x1, z1, cols, rows, cellX, cellZ, start, items, seen: new Uint32Array(n), stamp: 0 };
  grids.set(colliders, g);
  return g;
}

// 사각형 [x0, x1]×[z0, z1]에 걸친 칸에 든 충돌체 번호를 목록 순서(오름차순)로 out에 담아 돌려준다.
// 칸 단위로 고르므로 실제로는 닿지 않는 것도 섞여 있다(정확한 판정은 부르는 쪽이 한다).
export function queryColliders(colliders, x0, z0, x1, z1, out = []) {
  out.length = 0;
  const n = colliders.length;
  if (n < GRID_MIN) {
    for (let i = 0; i < n; i++) out.push(i);
    return out;
  }
  const g = gridOf(colliders);
  if (x1 < g.x0 || x0 > g.x1 || z1 < g.z0 || z0 > g.z1) return out;
  const ca = g.cellX(x0), cb = g.cellX(x1), ra = g.cellZ(z0), rb = g.cellZ(z1);
  if (++g.stamp === 0xffffffff) {
    g.seen.fill(0);
    g.stamp = 1;
  }
  const { start, items, seen, stamp } = g;
  for (let r = ra; r <= rb; r++) {
    for (let c = ca; c <= cb; c++) {
      const k = r * g.cols + c;
      for (let j = start[k]; j < start[k + 1]; j++) {
        const i = items[j];
        if (seen[i] === stamp) continue;
        seen[i] = stamp;
        out.push(i);
      }
    }
  }
  // 칸마다는 이미 오름차순이라 한 칸이면 그대로, 여러 칸이면 삽입 정렬(보통 수십 개 안쪽)
  if (ca !== cb || ra !== rb) {
    for (let a = 1; a < out.length; a++) {
      const v = out[a];
      let b = a - 1;
      while (b >= 0 && out[b] > v) {
        out[b + 1] = out[b];
        b--;
      }
      out[b + 1] = v;
    }
  }
  return out;
}

// 원 p(반지름 r)를 충돌체 c 하나에서 밀어낸다.
function pushOne(c, p, r) {
  if (c.t === 0) {
    if (p.x < c.x0 - r || p.x > c.x1 + r || p.z < c.z0 - r || p.z > c.z1 + r) return;
    const nx = Math.min(Math.max(p.x, c.x0), c.x1);
    const nz = Math.min(Math.max(p.z, c.z0), c.z1);
    const dx = p.x - nx;
    const dz = p.z - nz;
    const d2 = dx * dx + dz * dz;
    if (d2 >= r * r) return;
    if (d2 > 1e-8) {
      const d = Math.sqrt(d2);
      p.x = nx + (dx / d) * r;
      p.z = nz + (dz / d) * r;
    } else {
      const l = p.x - c.x0, rr = c.x1 - p.x, u = p.z - c.z0, dd = c.z1 - p.z;
      const m = Math.min(l, rr, u, dd);
      if (m === l) p.x = c.x0 - r;
      else if (m === rr) p.x = c.x1 + r;
      else if (m === u) p.z = c.z0 - r;
      else p.z = c.z1 + r;
    }
  } else {
    const dx = p.x - c.x;
    const dz = p.z - c.z;
    const rr = c.r + r;
    const d2 = dx * dx + dz * dz;
    if (d2 >= rr * rr || d2 < 1e-8) return;
    const d = Math.sqrt(d2);
    p.x = c.x + (dx / d) * rr;
    p.z = c.z + (dz / d) * rr;
  }
}

const PUSH_MARGIN = 0.5;
const _near = [];

// 원(반지름 r) vs 정적 충돌체 목록. p를 직접 밀어낸다. 마을과 2~4장 무대가 함께 쓴다.
// 목록 전체를 차례로 밀어내는 것과 결과가 같다: 격자로 고른 후보를 목록 순서대로 밀다가, 원이 질의 범위
// (처음 자리 ± r + PUSH_MARGIN) 밖으로 밀려나면 남은 충돌체를 목록에서 차례로 마저 훑는다.
export function pushOut(colliders, p, r) {
  const m = r + PUSH_MARGIN;
  const qx0 = p.x - m, qx1 = p.x + m, qz0 = p.z - m, qz1 = p.z + m;
  const near = queryColliders(colliders, qx0, qz0, qx1, qz1, _near);
  for (let k = 0; k < near.length; k++) {
    const i = near[k];
    pushOne(colliders[i], p, r);
    if (p.x - r < qx0 || p.x + r > qx1 || p.z - r < qz0 || p.z + r > qz1) {
      for (let j = i + 1; j < colliders.length; j++) pushOne(colliders[j], p, r);
      return;
    }
  }
}

export class World {
  constructor(scene, { mobile = false, village = DEFAULT_VILLAGE } = {}) {
    if (!isVillage(village)) throw new Error(`마을 번호가 올바르지 않습니다: ${village}`);
    this.village = village;
    ({ types: this.types, names: this.zoneNames } = villageLayout(village));
    this.root = new THREE.Group();
    scene.add(this.root);
    this.sb = new Builder();
    this.gb = new Builder(); // 바닥(젖고 비치는 면)은 따로 모은다
    this.spills = []; // 불 켜진 창이 바닥에 흘리는 빛: { x, z, r, zone, k }
    this.fine = new Rng(90210 + village * 53); // 살림살이·얼룩 같은 잔장식 전용 난수(배치 난수를 건드리지 않게)
    // 전선 굵기: 휴대폰(낮은 DPR·작은 화면)에서는 0.05m가 1px보다 가늘어 끊기거나 반짝여 보여 조금 굵게(#25)
    this.wireW = mobile ? 0.06 : 0.032;
    this.colliders = [];
    this.lamps = [];
    this.signs = [];
    this.loot = [];
    this.fuseBoxes = [];
    this.night = 0;
    this.zones = {};
    for (const id of Object.keys(ZONE_NAMES)) {
      this.zones[id] = {
        id, name: this.zoneNames[id], powered: false, on: true, load: 0, tripped: false,
        level: 0, glow: 0, win: new Builder(), mat: null, seed: hash(id.charCodeAt(0)) * 100,
      };
    }
    this.homeBreaker = null; // 은신처 발전기의 차단기(은신처에는 배전함이 없다)
    // 트럭 짐칸 작업등. 가로등처럼 안전 반경을 만들고, 그늘이가 몰리면 따로 과부하가 걸린다.
    this.truckLamp = { extra: true, x: 0, z: 0, on: false, level: 0, glow: 0, load: 0, r: TRUCK_LAMP_RADIUS };
    this.events = [];
    this.anchors = this._findAnchors();
    // 장식 전용 난수. 마을 생성 난수(rng)의 순서를 바꾸면 뒤질 곳·가로수 자리가 바뀌어
    // 공유 보급품 슬롯 목록(서버와의 약속)과 이야기 기록 자리가 어긋나므로, 새 장식은 모두 이것으로 고른다.
    this.deco = new Rng(1926 + village * 31);
    this.signQuads = {}; // 구역별 간판 글귀 사각형(마감 때 구역마다 메시 하나로 합친다)
    this.homes = []; // 사람이 잠들어 있는 집의 현관(돌려보낸 그림자가 날아가는 곳)
    this.wireSparks = {}; // 구역별 점등 불꽃이 흐를 전선 조각
    const rng = new Rng(20261105 + village * 104729);
    this._ground();
    this._roads(rng);
    for (let row = 0; row < 5; row++) for (let col = 0; col < 5; col++) this._block(row, col, rng);
    this._forest(rng);
    this._cars(rng);
    this._utility();
    this._finalize(mobile);
    this.reset(1);
  }

  // ---------------------------------------------------------------- 생성

  _findAnchors() {
    const out = {};
    for (let row = 0; row < 5; row++) {
      for (let col = 0; col < 5; col++) {
        const id = ZONE_MAP[row][col];
        const d = Math.abs(row - 2) + Math.abs(col - 2);
        if (!out[id] || d < out[id].d) out[id] = { row, col, d };
      }
    }
    return out;
  }

  _ground() {
    const b = this.gb;
    b.on('grass').add(geo.box(), 0, -0.05, 0, 300, 0.1, 300, C.grassOuter);
    b.on('asphalt').add(geo.box(), 0, 0, 0, EDGE * 2, 0.02, EDGE * 2, C.road);
    // 땜질 자국·맨홀·가장자리 흙먼지
    const r = this.fine;
    for (let i = 0; i < 90; i++) {
      const rc = r.pick(ROADS.slice(1, 5));
      const t = r.range(-76, 76), o = r.range(-3.2, 3.2);
      const [x, z] = r.chance(0.5) ? [rc + o, t] : [t, rc + o];
      const c = tint(r.chance(0.6) ? 0x474c4e : 0x646866, r, 0.03);
      b.add(geo.box(), x, 0.0105, z, r.range(0.8, 2.6), 0.003, r.range(0.8, 2.6), c);
    }
    for (const rx of ROADS.slice(1, 5)) {
      for (const rz of ROADS.slice(1, 5)) {
        const x = rx + r.pick([-1.6, 1.6]), z = rz + r.range(-1.5, 1.5);
        b.on('concrete').add(geo.cyl(20), x, 0.012, z, 0.95, 0.012, 0.95, 0x4a4e4d);
        b.add(geo.cyl(20), x, 0.014, z, 0.72, 0.014, 0.72, 0x62665f);
      }
    }
  }

  _roads(rng) {
    const b = this.gb.on('asphalt');
    // 중앙선: 교차로 사이마다 노란 두 줄 실선
    const stops = [-EDGE + 1, ...ROADS.flatMap((r) => [r - 6, r + 6]), EDGE - 1].sort((p, q) => p - q);
    for (const rc of ROADS) {
      for (let i = 0; i + 1 < stops.length; i += 2) {
        const a = stops[i], e = stops[i + 1];
        if (e - a < 1) continue;
        const mid = (a + e) / 2, len = e - a;
        for (const o of [-0.14, 0.14]) {
          b.add(geo.box(), rc + o, 0.021, mid, 0.1, 0.02, len, C.center);
          b.add(geo.box(), mid, 0.021, rc + o, len, 0.02, 0.1, C.center);
        }
      }
    }
    for (const rx of ROADS) {
      for (const rz of ROADS) {
        for (const s of [-1, 1]) {
          if (Math.abs(rz + s * 5.3) < 80 && rng.chance(0.55)) {
            for (let i = 0; i < 7; i++) b.add(geo.box(), rx - 3.3 + i * 1.1, 0.02, rz + s * 5.3, 0.55, 0.02, 1.8, C.crosswalk);
          }
          if (Math.abs(rx + s * 5.3) < 80 && rng.chance(0.55)) {
            for (let i = 0; i < 7; i++) b.add(geo.box(), rx + s * 5.3, 0.02, rz - 3.3 + i * 1.1, 1.8, 0.02, 0.55, C.crosswalk);
          }
        }
      }
    }
  }

  _block(row, col, rng) {
    const type = this.types[row][col];
    const zone = ZONE_MAP[row][col];
    const cx = (col - 2) * PITCH;
    const cz = (row - 2) * PITCH;
    const g = this.gb;
    g.on('pave').add(geo.box(), cx, 0.07, cz, 23.6, 0.14, 23.6, C.sidewalk);
    for (const s of [-1, 1]) {
      // 연석: 1.2m 토막마다 밝기가 조금씩 다르다
      for (let k = -10; k < 10; k++) {
        const c = tint(C.curb, this.fine, 0.05);
        g.on('concrete').bev(cx + s * 11.9, 0.075, cz + (k + 0.5) * 1.2, 0.24, 0.16, 1.18, c, 0, 0, 0, 0.03);
        g.bev(cx + (k + 0.5) * 1.2, 0.075, cz + s * 11.9, 1.18, 0.16, 0.24, c, 0, 0, 0, 0.03);
      }
    }
    g.on(LOT_SURF[type]).add(geo.box(), cx, 0.15, cz, 20, 0.02, 20, LOT_COLOR[type]);
    // 빗물받이
    for (const [sx, sz] of [[1, 0.35], [-1, -0.4]]) {
      g.on('concrete').add(geo.box(), cx + sx * 12.25, 0.013, cz + sz * 12, 0.42, 0.01, 0.9, 0x2c3032);
      for (let k = -3; k <= 3; k++) g.add(geo.box(), cx + sx * 12.25, 0.016, cz + sz * 12 + k * 0.12, 0.38, 0.014, 0.05, 0x6a6e6c);
    }

    const ctx = { cx, cz, zone, rng, row, col, near: Math.abs(row - 2) + Math.abs(col - 2) === 1 };
    const diag = (row + col) % 2 === 0 ? [[1, 1], [-1, -1]] : [[1, -1], [-1, 1]];
    const corners = type === 'home' ? [[1, 1], [1, -1], [-1, 1], [-1, -1]] : diag;
    for (const [sx, sz] of corners) this._lamp(cx + sx * 10.9, cz + sz * 10.9, sx, sz, zone);

    const anchor = this.anchors[zone];
    if (zone !== 'H' && anchor.row === row && anchor.col === col) this._fuseBox(ctx);

    switch (type) {
      case 'houses': this._houses(ctx); break;
      case 'shops': this._shops(ctx, null); break;
      case 'pharmacy': this._shops(ctx, 'pharmacy'); break;
      case 'diner': this._shops(ctx, 'diner'); break;
      case 'park': this._park(ctx); break;
      case 'farm': this._farm(ctx, false); break;
      case 'barn': this._farm(ctx, true); break;
      case 'tower': this._tower(ctx); break;
      case 'home': this._home(ctx); break;
      default: throw new Error(`unknown block type ${type}`);
    }
    this._streetTrees(ctx);
    if (type !== 'farm' && type !== 'barn') this._tufts(ctx, type === 'park' || type === 'houses' || type === 'home' ? 22 : 6);
  }

  _addLoot(x, z, ctx) {
    this.loot.push({ x, z, near: ctx.near, item: 'empty', searched: false });
  }

  _boxCollider(x0, x1, z0, z1) {
    this.colliders.push({ t: 0, x0, x1, z0, z1 });
  }

  _circleCollider(x, z, r) {
    this.colliders.push({ t: 1, x, z, r });
  }

  _lamp(x, z, sx, sz, zone) {
    const b = this.sb.on('concrete');
    const dx = sx * 0.55, dz = sz * 0.55;
    const a = Math.atan2(sx, sz);
    b.bev(x, 0.22, z, 0.42, 0.16, 0.42, 0x6a6b66, a);
    b.on('plain').add(geo.cyl(10, 0.42), x, 0.6, z, 0.2, 0.7, 0.2, C.pole);
    b.add(geo.cyl(10, 0.36), x, 2.35, z, 0.14, 3.5, 0.14, C.pole);
    // 위로 휘어 나가는 팔: 세 토막
    const arm = [[0, 3.9], [0.16, 4.12], [0.42, 4.2], [0.8, 4.12]];
    for (let i = 0; i < 3; i++) {
      const [r0, y0] = arm[i], [r1, y1] = arm[i + 1];
      const rm = (r0 + r1) / 2;
      b.add(geo.box(), x + Math.sin(a) * rm, (y0 + y1) / 2, z + Math.cos(a) * rm, 0.07, 0.07, Math.hypot(r1 - r0, y1 - y0) + 0.04, C.pole, a, Math.atan2(y0 - y1, r1 - r0));
    }
    b.bev(x + dx, 4.06, z + dz, 0.34, 0.16, 0.74, 0x3a4244, a, 0, 0, 0.05);
    b.bev(x + dx, 3.96, z + dz, 0.4, 0.06, 0.82, 0x2c3335, a, 0, 0, 0.02);
    // 기둥 번호판
    b.bev(x + sx * 0.06, 1.7, z + sz * 0.06, 0.16, 0.24, 0.03, 0xd9d4c4, a, 0, 0, 0.01);
    this.lamps.push({ x: x + dx, y: 3.9, z: z + dz, zone, a });
    this._circleCollider(x, z, 0.22);
  }

  _fuseBox(ctx) {
    const { cx, cz, row, col, zone } = ctx;
    const b = this.sb;
    const dcol = Math.sign(2 - col);
    const drow = Math.sign(2 - row);
    let x, z, a;
    if (dcol !== 0) {
      x = cx + dcol * 11;
      z = cz + 4;
      a = dcol > 0 ? Math.PI / 2 : -Math.PI / 2;
    } else {
      x = cx + 4;
      z = cz + drow * 11;
      a = drow > 0 ? 0 : Math.PI;
    }
    const f = new Frame(x, z, a);
    f.bev(b.on('concrete'), 0, 0.23, 0, 1.36, 0.2, 0.96, C.foundation);
    f.bev(b.on('plain'), 0, 1.02, 0, 1.0, 1.42, 0.6, C.boxBody, 0, 0, 0, 0.04);
    f.bev(b, 0, 1.77, 0, 1.16, 0.1, 0.78, 0x4b6152, 0, 0, 0, 0.04);
    for (const s of [-1, 1]) {
      f.bev(b, s * 0.235, 1.04, 0.31, 0.44, 1.18, 0.05, 0x5f7c67, 0, 0, 0, 0.02);
      for (let k = 0; k < 4; k++) f.add(b, geo.box(), s * 0.235, 0.62 + k * 0.07, 0.34, 0.3, 0.025, 0.02, 0x35463b);
    }
    f.bev(b, 0.05, 1.05, 0.35, 0.04, 0.2, 0.05, 0xb9bdb6, 0, 0, 0, 0.01);
    f.add(b, geo.cone(3), -0.235, 1.36, 0.342, 0.3, 0.26, 0.01, 0xe0b02c);
    f.add(b, geo.box(), -0.235, 1.34, 0.35, 0.03, 0.12, 0.01, 0x1d1d1d, 0, 0, 0.35);
    // 전봇대에서 내려오는 전선관
    f.add(b, geo.cyl(8), 0.42, 1.6, -0.36, 0.08, 2.8, 0.08, 0x7b807c);
    this.fuseBoxes.push({ x, z, zone, ix: f.px(0, 0.9), iz: f.pz(0, 0.9), light: null, beacon: null });
    this.colliders.push(f.aabb(0, 0, 1.0, 0.6, 0.05));
  }

  _windows(f, zone, w, d, floors, y0, fh, spacing, doorX, rng, st) {
    const faces = [[w, d / 2, 0, 1], [w, d / 2, 0, -1], [d, w / 2, 1, 1], [d, w / 2, 1, -1]];
    const winB = this.zones[zone].win;
    const b = this.sb;
    for (let fi = 0; fi < 4; fi++) {
      if (st.faces && !st.faces[fi]) continue;
      const [len, off, side, sign] = faces[fi];
      const n = Math.max(1, Math.floor((len - 0.6) / spacing));
      // 면에서 바깥으로 o만큼, 옆으로 t만큼 떨어진 자리
      const at = (t, o) => (side ? [sign * (off + o), t] : [t, sign * (off + o)]);
      const ry = side ? Math.PI / 2 : 0;
      let glow = 0;
      for (let fl = st.firstFloor ?? 0; fl < floors; fl++) {
        for (let i = 0; i < n; i++) {
          const t = (i - (n - 1) / 2) * spacing;
          if (fi === 0 && fl === 0 && Math.abs(t - doorX) < st.doorClear) continue;
          if (st.skip && rng.chance(st.skip)) continue;
          const y = y0 + fl * fh + fh * st.yFrac;
          const { ww, wh } = st;
          const [gx, gz] = at(t, 0.0);
          if (rng.chance(st.lit)) {
            _col.setRGB(1, rng.range(0.8, 1), rng.range(0.6, 0.9));
            f.add(winB.unit(0), geo.box(), gx, y, gz, ww, wh, 0.06, _col, ry);
            if (fl === (st.firstFloor ?? 0) && fl === 0) glow++;
          } else {
            f.add(b.on('plain'), geo.box(), gx, y, gz, ww, wh, 0.06, C.glass, ry);
          }
          // 알루미늄 창틀: 둘레 넷, 가운데 문설주, 창턱
          const fc = this._frame ?? C.trim;
          const [ox, oz] = at(t, 0.045);
          b.on('plain');
          f.add(b, geo.box(), ox, y + wh / 2 + 0.03, oz, ww + 0.16, 0.08, 0.09, fc, ry);
          for (const e of [-1, 1]) {
            const [ex, ez] = at(t + e * (ww / 2 + 0.03), 0.045);
            f.add(b, geo.box(), ex, y, ez, 0.08, wh + 0.1, 0.09, fc, ry);
          }
          const [mx, mz] = at(t, 0.035);
          f.add(b, geo.box(), mx, y, mz, 0.05, wh, 0.05, fc, ry);
          const [sx, sz] = at(t, 0.1);
          f.bev(b.on('concrete'), sx, y - wh / 2 - 0.05, sz, ww + 0.24, 0.09, 0.22, st.sill ? C.slab : 0x9a958a, ry, 0, 0, 0.02);
          // 1층 창에는 가끔 방범창
          if (fl === 0 && st.sill && this.fine.chance(0.3)) {
            for (let k = -2; k <= 2; k++) {
              const [bx, bz] = at(t + (k * ww) / 5, 0.14);
              f.add(b.on('plain'), geo.box(), bx, y, bz, 0.025, wh, 0.025, 0x3b4042, ry);
            }
          }
        }
      }
      if (glow) {
        const [lx, lz] = at(0, 1.5);
        this.spills.push({ x: f.px(lx, lz), z: f.pz(lx, lz), r: 2.6 + len * 0.22, zone, k: 0.34 + 0.1 * glow });
      }
    }
  }

  _house(x, z, a, ctx, o = {}) {
    const { rng, zone } = ctx;
    const b = this.sb;
    const fr = this.fine;
    const f = new Frame(x, z, a);
    const w = o.w ?? rng.range(4.8, 6.4);
    const d = o.d ?? rng.range(4.4, 5.6);
    const floors = o.floors ?? (rng.chance(0.35) ? 2 : 1);
    const fh = 2.5;
    const y0 = LOT_Y + 0.3;
    const wallH = floors * fh + 0.2;
    const top = y0 + wallH;
    const wallHex = o.wall ?? rng.pick(C.houseWalls);
    const wall = tint(wallHex, rng, 0.04);
    const roofHex = o.roof ?? rng.pick(C.roofs);
    const roof = tint(roofHex, rng, 0.04);
    const ws = BRICKS.has(wallHex) ? 'brick' : 'plaster';

    f.bev(b.on('concrete'), 0, LOT_Y + 0.15, 0, w + 0.24, 0.3, d + 0.24, C.foundation);
    f.bev(b.on(ws), 0, y0 + wallH / 2, 0, w, wallH, d, wall, 0, 0, 0, 0.035);
    // 층 사이 띠
    for (let k = 1; k < floors; k++) f.bev(b.on('concrete'), 0, y0 + k * fh, 0, w + 0.1, 0.14, d + 0.1, C.slab, 0, 0, 0, 0.03);

    // 평지붕 양옥(옥상 난간·물탱크·장독)과 박공지붕을 섞는다. 고르는 건 장식 난수로,
    // 마을 난수는 박공지붕일 때와 똑같이 뽑아 순서를 지킨다.
    const flat = !o.gable && this.deco.chance(0.45);
    const rh = rng.range(1.5, 2.1);
    const chimney = rng.chance(0.45);
    if (flat) this._flatRoof(f, w, d, top, wall, ws);
    else this._gableRoof(f, w, d, top, rh, wall, ws, roof, TILES.has(roofHex) ? 'roof' : 'tin', chimney);

    const doorX = o.doorX ?? rng.range(-w * 0.2, w * 0.2);
    // 현관: 새시문, 디딤돌, 기둥 둘과 처마
    b.on('plain');
    f.bev(b, doorX, y0 + 1.02, d / 2 + 0.03, 1.24, 2.14, 0.1, C.trim, 0, 0, 0, 0.02);
    f.bev(b, doorX, y0 + 0.95, d / 2 + 0.07, 0.96, 1.92, 0.07, C.door, 0, 0, 0, 0.02);
    f.add(b, geo.box(), doorX, y0 + 1.38, d / 2 + 0.11, 0.6, 0.7, 0.02, 0x55666a);
    f.add(b, geo.box(), doorX, y0 + 1.38, d / 2 + 0.12, 0.03, 0.7, 0.03, C.door);
    f.bev(b, doorX + 0.36, y0 + 0.92, d / 2 + 0.13, 0.05, 0.2, 0.05, 0xc9b27a, 0, 0, 0, 0.01);
    f.bev(b.on('concrete'), doorX, LOT_Y + 0.14, d / 2 + 0.75, 2.4, 0.26, 1.4, C.slab);
    f.bev(b, doorX, LOT_Y + 0.06, d / 2 + 1.55, 1.7, 0.12, 0.36, C.foundation);
    for (const s of [-1, 1]) f.bev(b.on('wood'), doorX + s * 1.05, y0 + 1.1, d / 2 + 1.3, 0.13, 2.2, 0.13, 0x6e5138, 0, 0, 0, 0.02);
    f.bev(b, doorX, y0 + 2.17, d / 2 + 1.3, 2.4, 0.12, 0.12, 0x6e5138, 0, 0, 0, 0.02);
    f.bev(b.on(TILES.has(roofHex) ? 'roof' : 'tin'), doorX, y0 + 2.34, d / 2 + 0.8, 2.8, 0.1, 1.75, roof, 0, 0.16, 0, 0.03);

    this._frame = ws === 'brick' ? 0xd8d2c2 : 0x6b5a48;
    this._windows(f, zone, w, d, floors, y0, fh, 1.7, doorX, rng, { ww: 0.85, wh: 1.0, yFrac: 0.55, doorClear: 1.1, lit: o.lit ?? 0.7, sill: true });
    this._frame = null;

    for (const s of [-1, 1]) {
      if (rng.chance(0.7)) {
        const c = tint(rng.pick(C.leaf), rng, 0.05);
        const bx = s * (w / 2 - 0.4);
        b.on('leaves');
        f.add(b, geo.blob(1, 1), bx, LOT_Y + 0.36, d / 2 + 0.52, 0.95, 0.8, 0.75, c);
        f.add(b, geo.blob(1, 3), bx - s * 0.42, LOT_Y + 0.26, d / 2 + 0.6, 0.6, 0.55, 0.6, c, 1.1);
      }
    }
    this._homeStuff(f, w, d, y0, wallH);
    this.colliders.push(f.aabb(0, 0, w + 0.24, d + 0.24));
    if (o.loot !== false) this._addLoot(f.px(doorX, d / 2 + 2.0), f.pz(doorX, d / 2 + 2.0), ctx);
    // 은신처(loot: false)는 주인공의 집이라 빼고, 나머지 집 현관 위 창가를 기억해 둔다.
    // nx, nz: 현관 쪽 벽이 바라보는 방향(깨어난 집의 창에 불을 켤 때 쓴다)
    if (o.loot !== false) {
      this.homes.push({
        x: f.px(doorX, d / 2 + 0.3), y: y0 + 2.2, z: f.pz(doorX, d / 2 + 0.3), zone,
        nx: f.px(0, 1) - f.px(0, 0), nz: f.pz(0, 1) - f.pz(0, 0),
      });
    }
    return { f, w, d, doorX, top };
  }

  // 벽에 붙은 살림: 실외기, 가스 계량기, 화분, 접시 안테나. 벽에서 0.45m 안에만 두어 걸음을 막지 않는다.
  _homeStuff(f, w, d, y0, wallH) {
    const b = this.sb;
    const r = this.fine;
    if (r.chance(0.7)) {
      const s = r.pick([-1, 1]), z = r.range(-d * 0.3, d * 0.3);
      const y = wallH > 4 && r.chance(0.5) ? y0 + 2.9 : y0 + 0.35;
      this._aircon(f, s * (w / 2 + 0.2), y, z, s > 0 ? Math.PI / 2 : -Math.PI / 2);
    }
    if (r.chance(0.6)) {
      const s = r.pick([-1, 1]), z = r.pick([-1, 1]) * d * 0.4;
      f.bev(b.on('plain'), s * (w / 2 + 0.09), y0 + 1.15, z, 0.16, 0.34, 0.26, 0xc9c3b0);
      f.add(b, geo.cyl(6), s * (w / 2 + 0.07), y0 + 1.15 + (wallH - 1.3) / 2, z, 0.05, wallH - 1.3, 0.05, 0xc2a23c);
      f.add(b, geo.cyl(6), s * (w / 2 + 0.07), y0 + 0.5, z, 0.05, 1.0, 0.05, 0xc2a23c);
    }
    const n = r.int(0, 3);
    for (let i = 0; i < n; i++) {
      const s = r.pick([-1, 1]);
      const x = s * r.range(w * 0.28, w * 0.42), z = d / 2 + 0.32;
      f.add(b.on('plain'), geo.cyl(10, 0.6), x, LOT_Y + 0.17, z, 0.3, 0.3, 0.3, r.pick([0x9a4f34, 0x7b3f5a, 0x4e5a5c]));
      f.add(b.on('leaves'), geo.blob(1, i), x, LOT_Y + 0.46, z, 0.42, 0.42, 0.42, r.pick([0x6f8f48, 0x587a44, 0x9a5a50]));
    }
  }

  _aircon(f, x, y, z, ry) {
    const b = this.sb.on('plain');
    const c = Math.cos(ry), s = Math.sin(ry);
    f.bev(b, x, y + 0.28, z, 0.84, 0.56, 0.32, 0xc8c5b8, ry, 0, 0, 0.03);
    f.add(b, geo.cyl(16), x + s * 0.165 - c * 0.1, y + 0.28, z + c * 0.165 + s * 0.1, 0.44, 0.03, 0.44, 0x3b4143, ry, Math.PI / 2);
    f.add(b, geo.torus(0.05), x + s * 0.18 - c * 0.1, y + 0.28, z + c * 0.18 + s * 0.1, 0.46, 0.46, 0.3, 0xa9a698, ry);
    for (const k of [-0.3, 0.3]) f.add(b, geo.box(), x + c * k, y - 0.03, z - s * k, 0.05, 0.05, 0.36, 0x55595a, ry);
  }

  // 박공지붕: 두 경사면, 용마루, 박공널, 처마 홈통과 선홈통
  _gableRoof(f, w, d, top, rh, wall, ws, roof, rs, chimney) {
    const b = this.sb;
    const hw = d / 2 + 0.5;
    const L = Math.hypot(hw, rh) + 0.08;
    const th = Math.atan2(rh, hw);
    f.add(b.on(ws), geo.gable(), 0, top + rh / 2, 0, d, rh, w, wall, Math.PI / 2);
    for (const s of [1, -1]) {
      // 뒤쪽 면은 반 바퀴 돌려 놓아 기왓골이 늘 아래로 흐르게 한다
      f.bev(b.on(rs), 0, top + rh / 2 + 0.05, (s * hw) / 2, w + 0.8, 0.13, L, roof, s > 0 ? 0 : Math.PI, th, 0, 0.03);
      for (const e of [-1, 1]) f.bev(b.on('wood'), e * (w / 2 + 0.36), top + rh / 2 - 0.04, (s * hw) / 2, 0.07, 0.2, L, 0x5b4433, s > 0 ? 0 : Math.PI, th, 0, 0.015);
      f.add(b.on('plain'), geo.cyl(8), 0, top - 0.02, s * (hw + 0.07), 0.15, w + 0.82, 0.15, 0x8b9190, 0, 0, Math.PI / 2);
    }
    if (rs === 'roof') {
      const n = Math.round((w + 0.9) / 0.34);
      for (let i = 0; i < n; i++) f.add(b.on('plain'), geo.cyl(8), -w / 2 - 0.4 + (i + 0.5) * ((w + 0.8) / n), top + rh + 0.13, 0, 0.24, (w + 0.8) / n - 0.02, 0.24, 0x3d4449, 0, 0, Math.PI / 2);
    } else {
      f.bev(b.on('plain'), 0, top + rh + 0.1, 0, w + 0.84, 0.07, 0.4, _col.copy(roof).multiplyScalar(0.8));
    }
    const ps = this.fine.pick([-1, 1]);
    f.add(b.on('plain'), geo.cyl(8), ps * (w / 2 - 0.05), top / 2 + 0.1, d / 2 + 0.1, 0.09, top - 0.2, 0.09, 0x8b9190);
    if (chimney) {
      f.bev(b.on('brick'), w * 0.28, top + rh * 0.7, -d * 0.18, 0.55, 1.5, 0.55, C.brick);
      f.bev(b.on('concrete'), w * 0.28, top + rh * 0.7 + 0.78, -d * 0.18, 0.68, 0.1, 0.68, C.slab);
      f.add(b.on('plain'), geo.cyl(8), w * 0.28, top + rh * 0.7 + 0.95, -d * 0.18, 0.24, 0.3, 0.24, 0x6b3a2a);
    }
  }

  // 옥상: 슬래브, 낮은 난간, 물탱크(받침 위 원통), 장독 몇 개
  _flatRoof(f, w, d, top, wall, ws) {
    const b = this.sb;
    const dr = this.deco;
    const fr = this.fine;
    f.bev(b.on('concrete'), 0, top + 0.08, 0, w + 0.36, 0.18, d + 0.36, C.slab);
    // 옥상 바닥은 초록 방수 페인트
    f.add(b, geo.box(), 0, top + 0.18, 0, w + 0.1, 0.02, d + 0.1, fr.pick([0x4d7a5c, 0x567f63, 0x77786f]));
    const ph = 0.55;
    for (const [x, z, sx, sz] of [[0, d / 2 + 0.08, w + 0.3, 0.14], [0, -d / 2 - 0.08, w + 0.3, 0.14], [w / 2 + 0.08, 0, 0.14, d + 0.3], [-w / 2 - 0.08, 0, 0.14, d + 0.3]]) {
      f.bev(b.on(ws), x, top + 0.16 + ph / 2, z, sx, ph, sz, wall, 0, 0, 0, 0.02);
      f.bev(b.on('concrete'), x, top + 0.18 + ph, z, sx + 0.08, 0.07, sz + 0.08, C.slab, 0, 0, 0, 0.02);
    }
    const tx = dr.pick([-1, 1]) * (w / 2 - 1.0);
    const tz = -d / 2 + 1.0;
    this._waterTank(f, tx, top + 0.18, tz, 1.25, dr.pick(C.tank));
    if (dr.chance(0.6)) {
      for (let i = 0; i < 3; i++) {
        const jx = -tx * 0.5 + (i - 1) * 0.55;
        const jz = d / 2 - 0.9;
        const k = 1 - i * 0.12;
        b.on('plain');
        f.add(b, geo.sphere(12, 8), jx, top + 0.45, jz, 0.54 * k, 0.6 * k, 0.54 * k, C.jar);
        f.add(b, geo.cyl(12), jx, top + 0.45 + 0.29 * k, jz, 0.36 * k, 0.05, 0.36 * k, 0x3e2418);
        f.add(b, geo.sphere(8, 5), jx, top + 0.48 + 0.29 * k, jz, 0.12, 0.08, 0.12, 0x3e2418);
      }
    }
    // 빨랫줄: 기둥 둘과 널린 옷 몇 장
    if (fr.chance(0.55)) {
      const lz = 0.1;
      b.on('plain');
      for (const s of [-1, 1]) f.add(b, geo.cyl(6), s * (w / 2 - 0.7), top + 0.9, lz, 0.05, 1.5, 0.05, 0x8b9190);
      f.add(b, geo.box(), 0, top + 1.6, lz, w - 1.4, 0.02, 0.02, C.wire);
      const n = fr.int(2, 4);
      for (let i = 0; i < n; i++) {
        const cx = -w / 2 + 1.2 + ((w - 2.4) * (i + 0.5)) / n;
        const h = fr.range(0.45, 0.8);
        f.add(b, geo.box(), cx, top + 1.58 - h / 2, lz, fr.range(0.4, 0.65), h, 0.03, fr.pick([0xd8d2c4, 0x8a4a42, 0x4f6f86, 0xc9a24a, 0x6d7a5c]), 0, fr.range(-0.12, 0.12));
      }
    }
  }

  // 물탱크: 받침, 골이 진 통, 뚜껑, 관
  _waterTank(f, x, y, z, s, color) {
    const b = this.sb;
    f.bev(b.on('concrete'), x, y + 0.18, z, s + 0.1, 0.36, s + 0.1, 0x77756c);
    b.on('plain');
    f.add(b, geo.cyl(18), x, y + 0.36 + s * 0.5, z, s, s, s, color);
    for (const k of [0.2, 0.5, 0.8]) f.add(b, geo.torus(0.03, 18), x, y + 0.36 + s * k, z, s * 1.05, s * 1.05, s, color, 0, Math.PI / 2);
    f.add(b, geo.cone(18), x, y + 0.36 + s * 1.09, z, s * 1.02, s * 0.2, s * 1.02, color);
    f.add(b, geo.cyl(12), x, y + 0.36 + s * 1.18, z, s * 0.36, s * 0.08, s * 0.36, 0x25352c);
    f.add(b, geo.cyl(6), x + s * 0.52, y + 0.3, z, 0.06, 0.7, 0.06, 0x9aa09e);
  }

  _houses(ctx) {
    const { cx, cz, rng } = ctx;
    for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const px = cx + sx * 5;
      const pz = cz + sz * 5;
      if (rng.chance(0.15)) {
        this._roundTree(px + rng.range(-2, 2), pz + rng.range(-2, 2), rng.range(0.9, 1.2), rng);
        this._pineTree(px + rng.range(-3, 3), pz + rng.range(-3, 3), rng.range(0.8, 1.1), rng);
        continue;
      }
      const faceX = rng.chance(0.5);
      const a = faceX ? (sx > 0 ? Math.PI / 2 : -Math.PI / 2) : (sz > 0 ? 0 : Math.PI);
      this._house(px, pz, a, ctx);
      if (rng.chance(0.6)) {
        const tx = px + (faceX ? -sx * 3.8 : rng.range(-3.5, 3.5));
        const tz = pz + (faceX ? rng.range(-3.5, 3.5) : -sz * 3.8);
        if (rng.chance(0.5)) this._pineTree(tx, tz, rng.range(0.8, 1.15), rng);
        else this._roundTree(tx, tz, rng.range(0.8, 1.1), rng);
      }
    }
  }

  _shop(x, z, a, ctx, o = {}) {
    const { rng, zone } = ctx;
    const b = this.sb;
    const f = new Frame(x, z, a);
    const w = o.w ?? rng.range(11, 15.5);
    const d = o.d ?? rng.range(6.8, 8.2);
    const floors = o.floors ?? rng.int(1, 3);
    const fh = 3.0;
    const y0 = LOT_Y;
    const h = floors * fh + 0.5;
    const top = y0 + h;
    const wall = tint(o.wall ?? rng.pick(C.shopWalls), rng, 0.04);
    const fr = this.fine;
    const ws = !o.wall && fr.chance(0.3) ? 'brick' : o.wall ? 'plaster' : fr.pick(['plaster', 'concrete']);

    f.bev(b.on(ws), 0, y0 + h / 2, 0, w, h, d, wall, 0, 0, 0, 0.04);
    f.bev(b.on('concrete'), 0, y0 + 0.16, 0, w + 0.08, 0.32, d + 0.08, 0x77756c);
    f.add(b, geo.box(), 0, top + 0.03, 0, w - 0.4, 0.06, d - 0.4, fr.pick([0x5a7a63, C.roofFlat, C.roofFlat]));
    for (const [x, z, sx, sz] of [[0, d / 2 - 0.12, w, 0.24], [0, -d / 2 + 0.12, w, 0.24], [w / 2 - 0.12, 0, 0.24, d], [-w / 2 + 0.12, 0, 0.24, d]]) {
      f.bev(b.on(ws), x, top + 0.25, z, sx, 0.5, sz, wall, 0, 0, 0, 0.02);
      f.bev(b.on('concrete'), x, top + 0.53, z, sx + 0.1, 0.08, sz + 0.1, C.slab, 0, 0, 0, 0.02);
    }
    for (let k = 1; k <= floors; k++) f.bev(b, 0, k === floors ? top - 0.05 : y0 + k * fh + 0.25, 0, w + 0.14, 0.16, d + 0.14, k === floors ? C.trim : C.slab, 0, 0, 0, 0.03);
    for (const s of [-1, 1]) f.add(b.on('plain'), geo.cyl(8), s * (w / 2 - 0.12), top / 2 + 0.1, d / 2 + 0.09, 0.1, top - 0.3, 0.1, 0x7d8482);
    const units = rng.int(1, 3);
    for (let k = 0; k < units; k++) {
      const ux = rng.range(-w / 2 + 1.6, w / 2 - 1.6);
      const uz = rng.range(-d / 2 + 1.4, d / 2 - 1.4);
      f.bev(b.on('plain'), ux, top + 0.55, uz, 1.3, 0.8, 1.0, 0xb4b3a8);
      f.bev(b, ux, top + 0.12, uz, 1.4, 0.14, 1.1, 0x55595a);
      f.add(b, geo.cyl(16), ux, top + 0.97, uz, 0.78, 0.08, 0.78, 0x33383a);
      f.add(b, geo.torus(0.05), ux, top + 1.02, uz, 0.8, 0.8, 0.4, 0x8f918a, 0, Math.PI / 2);
      for (let k = 0; k < 5; k++) f.add(b, geo.box(), ux, top + 0.36 + k * 0.1, uz + 0.505, 1.1, 0.03, 0.02, 0x6f716a);
    }
    if (this.deco.chance(0.6)) {
      const tx = this.deco.pick([-1, 1]) * (w / 2 - 1.2);
      this._waterTank(f, tx, top + 0.05, -d / 2 + 1.2, 1.35, this.deco.pick(C.tank));
    }

    const doorX = o.doorX ?? rng.range(-w * 0.22, w * 0.22);
    f.bev(b.on('concrete'), doorX, y0 + 0.07, d / 2 + 0.35, 2.0, 0.14, 0.7, C.slab);
    f.bev(b.on('plain'), doorX, y0 + 1.2, d / 2 + 0.03, 1.5, 2.35, 0.1, 0x8a8f8c, 0, 0, 0, 0.02);
    f.add(b, geo.box(), doorX, y0 + 1.2, d / 2 + 0.085, 1.28, 2.15, 0.02, 0x2b3336);
    f.add(b, geo.box(), doorX, y0 + 1.2, d / 2 + 0.1, 0.06, 2.15, 0.03, 0x8a8f8c);
    f.add(b, geo.box(), doorX, y0 + 0.3, d / 2 + 0.1, 1.28, 0.3, 0.03, 0x8a8f8c);
    for (const s of [-1, 1]) f.add(b, geo.box(), doorX + s * 0.14, y0 + 1.15, d / 2 + 0.13, 0.04, 0.5, 0.04, 0xc7bfa5);
    const winB = this.zones[zone].win;
    for (const side of [-1, 1]) {
      const edge = side < 0 ? -w / 2 + 0.6 : w / 2 - 0.6;
      const inner = doorX + side * 1.0;
      const len = Math.abs(edge - inner);
      if (len < 1.2) continue;
      const mid = (edge + inner) / 2;
      _col.setRGB(1, rng.range(0.85, 1), rng.range(0.7, 0.9));
      const panes = Math.max(1, Math.round(len / 1.6));
      if (o.darkFront) {
        // 셔터를 내린 가게
        f.add(b.on('plain'), geo.box(), mid, y0 + 1.35, d / 2 + 0.04, len, 1.7, 0.08, 0x7f8a88);
        for (let k = 0; k < 11; k++) f.add(b, geo.box(), mid, y0 + 0.58 + k * 0.155, d / 2 + 0.09, len, 0.05, 0.03, 0x5e6866);
        f.bev(b, mid, y0 + 2.28, d / 2 + 0.16, len + 0.1, 0.24, 0.26, 0x6b7573);
      } else {
        for (let p = 0; p < panes; p++) f.add(winB.unit(1), geo.box(), mid - len / 2 + (len * (p + 0.5)) / panes, y0 + 1.35, d / 2 + 0.04, len / panes, 1.7, 0.08, _col);
        this.spills.push({ x: f.px(mid, d / 2 + 1.5), z: f.pz(mid, d / 2 + 1.5), r: 2.4 + len * 0.35, zone, k: 0.8 });
      }
      b.on('plain');
      for (let p = 0; p <= panes; p++) f.add(b, geo.box(), mid - len / 2 + (len * p) / panes, y0 + 1.35, d / 2 + 0.09, 0.07, 1.8, 0.06, 0x8a8f8c);
      for (const y of [0.47, 2.23]) f.add(b, geo.box(), mid, y0 + y, d / 2 + 0.09, len, 0.07, 0.07, 0x8a8f8c);
      f.bev(b.on('brick'), mid, y0 + 0.3, d / 2 + 0.05, len, 0.28, 0.12, 0x7a4436, 0, 0, 0, 0.02);
    }
    const aw = o.awning ?? rng.pick(C.awning);
    const awW = Math.min(w - 1, 7.5);
    // 천막 차양: 세로 줄무늬와 앞에 늘어진 자락
    b.on('plain');
    const stripes = Math.round(awW / 0.42);
    for (let k = 0; k < stripes; k++) {
      const c = k % 2 ? 0xd9cfb8 : aw;
      const sx = doorX * 0.4 - awW / 2 + (awW * (k + 0.5)) / stripes;
      f.add(b, geo.box(), sx, y0 + 2.78, d / 2 + 0.65, awW / stripes, 0.05, 1.4, c, 0, 0.32);
      f.add(b, geo.box(), sx, y0 + 2.45, d / 2 + 1.31, awW / stripes, k % 2 ? 0.2 : 0.26, 0.03, c);
    }
    for (const s of [-1, 1]) f.add(b, geo.box(), doorX * 0.4 + s * (awW / 2 - 0.1), y0 + 2.5, d / 2 + 0.6, 0.04, 0.04, 1.3, 0x54595a, 0, 0.1);
    // 간판: 바탕판 + 한글 글귀. 바탕판 색은 마을 난수 순서를 지키려 뽑기만 하고 글귀 바탕색을 쓴다.
    const signW = Math.min(w - 2, 5);
    const oldSign = o.signColor ?? tint(rng.pick(C.awning), rng, 0.08);
    const si = o.signText != null ? SIGNS.findIndex((x) => x[0] === o.signText) : 2 + Math.floor(this.deco.next() * (SIGNS.length - 2));
    const sign = SIGNS[si] ? new THREE.Color(SIGNS[si][1]) : oldSign;
    f.bev(b, doorX * 0.4, y0 + 3.5, d / 2 + 0.05, signW + 0.14, 1.0, 0.18, 0x3b4143, 0, 0, 0, 0.03);
    f.add(b, geo.box(), doorX * 0.4, y0 + 3.5, d / 2 + 0.12, signW, 0.86, 0.06, sign);
    if (si >= 0) this._signQuad(zone, f, doorX * 0.4, y0 + 3.5, d / 2 + 0.16, Math.min(signW - 0.2, 3.2), 0.8, si);
    this._shopStuff(f, w, d, y0, floors, fh, si, zone, doorX);

    if (floors > 1) {
      this._windows(f, zone, w, d, floors, y0, fh, 1.8, doorX, rng, { ww: 1.1, wh: 1.3, yFrac: 0.5, doorClear: 0, lit: 0.55, firstFloor: 1, skip: 0.1 });
    }
    this._windows(f, zone, w, d, 1, y0, fh, 2.4, doorX, rng, { ww: 0.9, wh: 1.0, yFrac: 0.5, doorClear: 0, lit: 0.35, faces: [false, true, true, true], skip: 0.35 });

    this.colliders.push(f.aabb(0, 0, w, d));
    if (o.loot !== false) this._addLoot(f.px(doorX, d / 2 + 1.7), f.pz(doorX, d / 2 + 1.7), ctx);

    if (o.openSign) {
      const lx = doorX + (doorX > 0 ? -1.9 : 1.9);
      const ly = y0 + 1.75;
      const lz = d / 2 + 0.12;
      const parts = [
        [lx, ly + 0.22, 0.9, 0.07], [lx, ly - 0.22, 0.9, 0.07],
        [lx - 0.45, ly, 0.07, 0.5], [lx + 0.45, ly, 0.07, 0.5], [lx, ly, 0.5, 0.08],
      ].map(([px, py, sx, sy]) => ({ x: f.px(px, lz), y: py, z: f.pz(px, lz), sx, sy, sz: 0.05, ry: f.a }));
      this._neon(zone, parts, o.openSign, { x: f.px(lx, lz + 0.6), y: ly, z: f.pz(lx, lz + 0.6) }, 6);
    }
    return { f, w, d, top, doorX, y0 };
  }

  // 가게 살림: 옆으로 내민 간판, 벽에 단 실외기, 문 앞 화분·입간판(벽에서 0.45m 안)
  _shopStuff(f, w, d, y0, floors, fh, si, zone, doorX) {
    const b = this.sb;
    const r = this.fine;
    if (si >= 0) {
      const s = r.pick([-1, 1]);
      const lx = s * (w / 2 - 0.45);
      const y = y0 + (floors > 1 ? 4.7 : 3.55);
      f.bev(b.on('plain'), lx, y, d / 2 + 0.75, 0.2, 0.92, 1.24, 0x3b4143, 0, 0, 0, 0.03);
      for (const k of [-0.3, 0.3]) f.add(b, geo.box(), lx, y + k, d / 2 + 0.1, 0.05, 0.05, 0.3, 0x54595a);
      for (const q of [-1, 1]) {
        const g = new Frame(f.px(lx, d / 2 + 0.75), f.pz(lx, d / 2 + 0.75), f.a + (q * Math.PI) / 2);
        this._signQuad(zone, g, 0, y, 0.106, 1.16, 0.5, si);
      }
    }
    const n = r.int(0, 2);
    for (let i = 0; i < n; i++) {
      const s = r.pick([-1, 1]);
      this._aircon(f, s * (w / 2 + 0.2), y0 + (floors > 1 ? fh + 0.6 : 0.3), r.range(-d * 0.35, d * 0.35), s > 0 ? Math.PI / 2 : -Math.PI / 2);
    }
    for (const s of [-1, 1]) {
      if (!r.chance(0.55)) continue;
      const x = doorX + s * 1.05;
      f.add(b.on('plain'), geo.cyl(10, 0.6), x, y0 + 0.2, d / 2 + 0.34, 0.34, 0.4, 0.34, r.pick([0x8f4a32, 0x5c6462, 0x3f5a52]));
      f.add(b.on('leaves'), geo.blob(1, 2), x, y0 + 0.66, d / 2 + 0.34, 0.5, 0.66, 0.5, r.pick([0x5d7d42, 0x748a48]));
    }
  }

  _shops(ctx, variant) {
    const { cx, cz, rng, zone } = ctx;
    const neonColors = [new THREE.Color(0.2, 0.8, 1.0), new THREE.Color(1.0, 0.3, 0.25), new THREE.Color(1.0, 0.7, 0.2)];
    if (variant === 'pharmacy') {
      const s = this._shop(cx, cz + 4.6, 0, ctx, { w: 13, d: 7.6, floors: 2, wall: 0xe4e6dc, awning: 0x4f8a6e, signColor: 0x6fb28f, doorX: -1.5, signText: '약국' });
      const { f, w, d, y0 } = s;
      const lx = w / 2 - 0.6;
      const ly = y0 + 4.3;
      this.sb.on('plain');
      f.add(this.sb, geo.box(), lx, ly, d / 2 + 0.45, 0.08, 0.08, 0.9, C.dark);
      f.add(this.sb, geo.box(), lx, ly, d / 2 + 1.05, 0.12, 1.25, 1.25, C.sign);
      const lz = d / 2 + 1.05;
      const parts = [
        { x: f.px(lx, lz), y: ly, z: f.pz(lx, lz), sx: 0.2, sy: 0.9, sz: 0.3, ry: f.a },
        { x: f.px(lx, lz), y: ly, z: f.pz(lx, lz), sx: 0.2, sy: 0.3, sz: 0.9, ry: f.a },
      ];
      this._neon(zone, parts, new THREE.Color(0.15, 1.0, 0.45), { x: f.px(lx + 0.8, lz), y: ly - 0.4, z: f.pz(lx + 0.8, lz) }, 22);
    } else if (variant === 'diner') {
      const s = this._shop(cx, cz + 4.6, 0, ctx, { w: 15, d: 7.4, floors: 1, wall: 0xe8dcc4, awning: 0xb34d5a, signColor: 0xc96a76, doorX: 2.5, signText: '골목식당' });
      const { f, w, d, top } = s;
      const pink = new THREE.Color(1.0, 0.28, 0.55);
      this._neon(zone, [{ x: f.px(0, d / 2 + 0.16), y: top - 0.3, z: f.pz(0, d / 2 + 0.16), sx: w - 0.4, sy: 0.08, sz: 0.06, ry: f.a }], pink, { x: f.px(-3, d / 2 + 1.2), y: top - 0.6, z: f.pz(-3, d / 2 + 1.2) }, 10);
      const px = -w / 2 - 1.4;
      const pz = d / 2 + 1.0;
      f.add(this.sb.on('plain'), geo.cyl(12), px, 2.9, pz, 0.22, 5.6, 0.22, C.dark);
      f.bev(this.sb, px, 5.6, pz, 2.86, 1.46, 0.24, 0x5b2f36);
      const parts = [];
      for (const side of [-1, 1]) {
        const zz = pz + side * 0.15;
        parts.push(
          { x: f.px(px, zz), y: 6.3, z: f.pz(px, zz), sx: 2.8, sy: 0.08, sz: 0.06, ry: f.a },
          { x: f.px(px, zz), y: 4.9, z: f.pz(px, zz), sx: 2.8, sy: 0.08, sz: 0.06, ry: f.a },
          { x: f.px(px - 1.4, zz), y: 5.6, z: f.pz(px - 1.4, zz), sx: 0.08, sy: 1.4, sz: 0.06, ry: f.a },
          { x: f.px(px + 1.4, zz), y: 5.6, z: f.pz(px + 1.4, zz), sx: 0.08, sy: 1.4, sz: 0.06, ry: f.a },
          { x: f.px(px, zz), y: 5.78, z: f.pz(px, zz), sx: 1.8, sy: 0.14, sz: 0.06, ry: f.a },
          { x: f.px(px - 0.3, zz), y: 5.42, z: f.pz(px - 0.3, zz), sx: 1.2, sy: 0.1, sz: 0.06, ry: f.a },
        );
      }
      this._neon(zone, parts, pink, { x: f.px(px, pz + 1), y: 5.2, z: f.pz(px, pz + 1) }, 18);
      this._circleCollider(f.px(px, pz), f.pz(px, pz), 0.3);
    } else {
      this._shop(cx, cz + 4.6, 0, ctx, { openSign: rng.chance(0.6) ? rng.pick(neonColors) : null });
    }
    // 북쪽 절반: 뒤를 보는 상점 (카메라에서는 뒷면이 보인다)
    this._shop(cx, cz - 4.8, Math.PI, ctx, { d: rng.range(6.5, 7.6), openSign: null, darkFront: rng.chance(0.4) });
    if (rng.chance(0.7)) this._roundTree(cx + rng.pick([-8.6, 8.6]), cz - 0.2, 0.75, rng);
    if (variant === null && rng.chance(0.5)) this._addLoot(cx + rng.range(-6, 6), cz - 0.1, ctx);
  }

  // 간판 글귀 사각형(정면 +z). 마감 때 구역마다 메시 하나로 합쳐, 그 구역에 불이 들어오면 밤에 빛난다.
  _signQuad(zone, f, lx, ly, lz, w, h, idx) {
    const u0 = (idx % SIGN_COLS) / SIGN_COLS;
    const v1 = 1 - Math.floor(idx / SIGN_COLS) / SIGN_ROWS;
    const u1 = u0 + 1 / SIGN_COLS;
    const v0 = v1 - 1 / SIGN_ROWS;
    const pts = [[-w / 2, -h / 2, u0, v0], [w / 2, -h / 2, u1, v0], [w / 2, h / 2, u1, v1], [-w / 2, h / 2, u0, v1]];
    const q = pts.map(([x, y, u, v]) => ({ x: f.px(lx + x, lz), y: ly + y, z: f.pz(lx + x, lz), u, v }));
    (this.signQuads[zone] ??= []).push({ q, nx: Math.sin(f.a), nz: Math.cos(f.a) });
  }

  _neon(zone, parts, color, light, power) {
    const nb = new Builder();
    for (const p of parts) nb.add(geo.box(), p.x, p.y, p.z, p.sx, p.sy, p.sz, 0xffffff, p.ry ?? 0);
    const mat = new THREE.MeshBasicMaterial({ color: 0x000000 });
    const mesh = new THREE.Mesh(nb.build(), mat);
    this.root.add(mirrored(mesh));
    this.signs.push({ mat, color, zone, x: light.x, y: light.y, z: light.z, power, fire: false, flick: 0, seed: hash(this.signs.length + 3) * 50, level: 0 });
  }

  _pineTree(x, z, s, rng, y = LOT_Y) {
    const b = this.sb;
    const col = tint(rng.pick(C.pine), rng, 0.05);
    const slim = rng.chance(0.5);
    b.on('wood').add(geo.cyl(7, 0.34), x, y + 0.5 * s, z, 0.3 * s, 1.0 * s, 0.3 * s, C.trunk);
    b.on('leaves');
    const n = slim ? 5 : 4;
    const w = (slim ? 1.75 : 2.3) * s;
    for (let k = 0; k < n; k++) {
      const u = k / n;
      const r = w * (1 - u * 0.78);
      const hh = (slim ? 1.25 : 1.15) * s;
      b.shade(0.72 + 0.28 * u);
      b.add(geo.cone(9), x + Math.sin(k * 2.4 + x) * 0.05 * s, y + (0.55 + k * (slim ? 0.74 : 0.7)) * s + hh / 2, z + Math.cos(k * 2.4 + z) * 0.05 * s, r, hh, r, col, k * 0.7 + x);
    }
    b.shade(1);
    this._circleCollider(x, z, 0.3 * s);
  }

  _roundTree(x, z, s, rng, y = LOT_Y) {
    const b = this.sb;
    const col = tint(rng.pick(C.leaf), rng, 0.05);
    const turn = rng.range(0, 3);
    const tall = rng.chance(0.5);
    if (tall) rng.range(0, 3);
    b.on('wood').add(geo.cyl(8, 0.32), x, y + 0.75 * s, z, 0.32 * s, 1.5 * s, 0.32 * s, C.trunk);
    // 가지 둘
    for (const k of [0, 1]) {
      const a = turn + k * 2.6;
      b.add(geo.cyl(5, 0.3), x + Math.sin(a) * 0.26 * s, y + 1.45 * s, z + Math.cos(a) * 0.26 * s, 0.13 * s, 0.8 * s, 0.13 * s, C.trunk, a, 0.65);
    }
    // 잎 뭉치: 아래는 넓고 어둡게, 위는 좁고 밝게
    b.on('leaves');
    const blob = (dx, dy, dz, r, ao, seed) => b.shade(ao).add(geo.blob(2, seed), x + dx * s, y + dy * s, z + dz * s, r * s, r * 0.84 * s, r * s, col, turn + seed);
    const far = y === 0; // 마을 밖 숲은 덩어리를 줄인다
    for (let k = 0; k < (far ? 2 : 4); k++) {
      const a = turn + (k * Math.PI * 2) / (far ? 2 : 4);
      blob(Math.sin(a) * 0.55, 1.75 + (k % 2) * 0.22, Math.cos(a) * 0.55, 1.45, 0.78, k % 3);
    }
    blob(0.05, tall ? 2.55 : 2.3, 0, 1.6, 1, 1);
    if (tall && !far) blob(0.35, 2.95, -0.2, 1.0, 1, 2);
    b.shade(1);
    this._circleCollider(x, z, 0.3 * s);
  }

  // 풀포기: 밖으로 휜 잎 셋
  _sprout(x, y, z, r, h, c, rot, surf = 'plain') {
    const b = this.sb.on(surf);
    for (let k = 0; k < 3; k++) {
      const a = rot + (k * Math.PI * 2) / 3;
      b.add(geo.cone(3), x + Math.sin(a) * r * 0.35, y + h * 0.45, z + Math.cos(a) * r * 0.35, r * 0.5, h, r * 0.3, c, a, 0.38);
    }
  }

  _streetTrees(ctx) {
    const { cx, cz, rng } = ctx;
    const sides = [[0, 1], [0, -1], [1, 0], [-1, 0]];
    for (const [sx, sz] of sides) {
      if (!rng.chance(0.45)) continue;
      const t = rng.pick([-6, 6]) + rng.range(-1, 1);
      const x = sx ? cx + sx * 11 : cx + t;
      const z = sz ? cz + sz * 11 : cz + t;
      if (this.fuseBoxes.some((f) => Math.hypot(f.x - x, f.z - z) < 2.6)) continue;
      this.gb.on('dirt').add(geo.box(), x, 0.145, z, 1.1, 0.02, 1.1, 0x6e5a48);
      for (const s of [-1, 1]) {
        this.gb.on('concrete').bev(x + s * 0.58, 0.16, z, 0.1, 0.08, 1.26, C.curb);
        this.gb.bev(x, 0.16, z + s * 0.58, 1.06, 0.08, 0.1, C.curb);
      }
      this._roundTree(x, z, rng.range(0.6, 0.8), rng, 0.14);
    }
  }

  _tufts(ctx, count) {
    const { cx, cz, rng } = ctx;
    for (let i = 0; i < count; i++) {
      const x = cx + rng.range(-9.5, 9.5);
      const z = cz + rng.range(-9.5, 9.5);
      const c = tint(rng.pick(C.pine), rng, 0.06);
      this._sprout(x, LOT_Y, z, 0.3, 0.38, c, rng.range(0, 3));
    }
  }

  _fence(x0, z0, x1, z1, collide = true) {
    const b = this.sb.on('wood');
    const len = Math.hypot(x1 - x0, z1 - z0);
    if (len < 0.5) return;
    const n = Math.max(1, Math.round(len / 1.3));
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      b.bev(x0 + (x1 - x0) * t, LOT_Y + 0.47, z0 + (z1 - z0) * t, 0.13, 0.94, 0.13, C.fence, 0, 0, 0, 0.025);
    }
    const ry = Math.atan2(x1 - x0, z1 - z0);
    for (const hy of [0.45, 0.75]) b.bev((x0 + x1) / 2, LOT_Y + hy, (z0 + z1) / 2, 0.05, 0.11, len, C.fence, ry, 0, 0, 0.015);
    if (collide) this._boxCollider(Math.min(x0, x1) - 0.08, Math.max(x0, x1) + 0.08, Math.min(z0, z1) - 0.08, Math.max(z0, z1) + 0.08);
  }

  // 사각 울타리, 각 변 가운데에 폭 3m 출입구
  _fenceRing(cx, cz, r) {
    const g = 1.5;
    this._fence(cx - r, cz - r, cx - g, cz - r); this._fence(cx + g, cz - r, cx + r, cz - r);
    this._fence(cx - r, cz + r, cx - g, cz + r); this._fence(cx + g, cz + r, cx + r, cz + r);
    this._fence(cx - r, cz - r, cx - r, cz - g); this._fence(cx - r, cz + g, cx - r, cz + r);
    this._fence(cx + r, cz - r, cx + r, cz - g); this._fence(cx + r, cz + g, cx + r, cz + r);
  }

  _bench(x, z, ry) {
    const f = new Frame(x, z, ry);
    const b = this.sb.on('wood');
    for (const k of [-1, 0, 1]) f.bev(b, 0, LOT_Y + 0.46, k * 0.165, 1.8, 0.06, 0.14, C.bench, 0, 0, 0, 0.015);
    for (const k of [0, 1]) f.bev(b, 0, LOT_Y + 0.68 + k * 0.18, -0.25, 1.8, 0.14, 0.05, C.bench, 0, 0, 0, 0.015);
    b.on('plain');
    for (const s of [-0.75, 0.75]) {
      f.bev(b, s, LOT_Y + 0.22, 0, 0.07, 0.44, 0.42, C.dark);
      f.bev(b, s, LOT_Y + 0.62, -0.28, 0.07, 0.56, 0.05, C.dark);
    }
    this.colliders.push(f.aabb(0, 0, 1.8, 0.5));
  }

  _park(ctx) {
    const { cx, cz, rng } = ctx;
    const b = this.sb;
    const g = this.gb.on('dirt');
    g.add(geo.box(), cx, LOT_Y + 0.012, cz, 20, 0.02, 1.8, C.path);
    g.add(geo.box(), cx, LOT_Y + 0.013, cz, 1.8, 0.02, 20, C.path);
    const q = rng.pick([[1, 1], [-1, 1], [1, -1], [-1, -1]]);
    const px = cx + q[0] * 5.4;
    const pz = cz + q[1] * 5.4;
    g.on('asphalt').add(geo.cyl(36), px, LOT_Y + 0.02, pz, 6.6, 0.05, 5.2, C.water);
    for (let i = 0; i < 24; i++) {
      const an = (i / 24) * Math.PI * 2;
      const k = 0.8 + 0.4 * Math.abs(Math.sin(i * 2.3));
      b.on('concrete').add(geo.blob(1, i % 4), px + Math.cos(an) * 3.36, LOT_Y + 0.1, pz + Math.sin(an) * 2.66, 0.72 * k, 0.42 * k, 0.6 * k, i % 3 ? 0x8f8c80 : 0x7b7a70, an);
      if (i % 4 === 1) this._sprout(px + Math.cos(an) * 3.0, LOT_Y, pz + Math.sin(an) * 2.3, 0.34, 1.0, 0x6f8646, an);
    }
    this._circleCollider(px, pz, 2.7);
    // 가운데 조각상
    b.on('concrete').bev(cx, LOT_Y + 0.12, cz, 1.6, 0.24, 1.6, 0xa39e90);
    b.bev(cx, LOT_Y + 0.6, cz, 1.2, 0.8, 1.2, 0xb7b2a6);
    b.bev(cx, LOT_Y + 1.03, cz, 1.34, 0.12, 1.34, 0xa39e90);
    b.on('plain').add(geo.cyl(14, 0.28), cx, LOT_Y + 1.62, cz, 0.68, 1.1, 0.6, 0x5f7f74);
    b.add(geo.sphere(14, 10), cx, LOT_Y + 2.36, cz, 0.42, 0.48, 0.42, 0x6b8d80);
    b.add(geo.cyl(10, 0.4), cx + 0.25, LOT_Y + 2.1, cz + 0.1, 0.16, 0.8, 0.16, 0x5f7f74, 0, 0.3, -0.7);
    this._circleCollider(cx, cz, 0.85);

    for (let i = 0; i < 16; i++) {
      const tx = cx + rng.range(-9, 9);
      const tz = cz + rng.range(-9, 9);
      if (Math.abs(tx - cx) < 1.8 || Math.abs(tz - cz) < 1.8) continue;
      if (Math.hypot(tx - px, tz - pz) < 4.4) continue;
      if (rng.chance(0.45)) this._pineTree(tx, tz, rng.range(0.7, 1.1), rng);
      else this._roundTree(tx, tz, rng.range(0.7, 1.15), rng);
    }
    this._bench(cx + 3.6, cz + 1.5, Math.PI);
    this._bench(cx - 1.5, cz - 4.2, -Math.PI / 2);
    const binX = cx - 1.4;
    const binZ = cz + 3.0;
    b.on('plain').add(geo.cyl(14), binX, LOT_Y + 0.42, binZ, 0.58, 0.84, 0.58, 0x4d6457);
    b.add(geo.torus(0.08), binX, LOT_Y + 0.85, binZ, 0.64, 0.64, 0.4, 0x37463e, 0, Math.PI / 2);
    this._circleCollider(binX, binZ, 0.35);
    this._addLoot(cx + 3.6, cz + 0.6, ctx);
    if (rng.chance(0.6)) this._addLoot(binX - 0.8, binZ, ctx);
    this._parkFurniture(cx, cz, q, ctx);
  }

  // 공원의 정자와 운동기구(#25 읍내 공원). 마을 난수(rng)도 공용 장식 난수(this.deco)도 쓰지 않고 블록마다 따로 씨를 둔다 —
  // 뒤따르는 장식·충돌체 자리와 보급품 슬롯·기록 자리가 바뀌지 않게. 연못 반대쪽부터 나무·벤치·뒤질 곳과 겹치지 않는 자리에 둔다.
  _parkFurniture(cx, cz, pond, ctx) {
    const r = new Rng(7000 + ctx.row * 5 + ctx.col + this.village * 97);
    // 연못이 없는 세 사분면의 후보 점들(길에서 2.6m, 담에서 2.4m 떨어진 곳). 연못 반대쪽 사분면을 먼저 본다.
    const quads = [[-pond[0], -pond[1]], ...(r.chance(0.5) ? [[pond[0], -pond[1]], [-pond[0], pond[1]]] : [[-pond[0], pond[1]], [pond[0], -pond[1]]])];
    const spots = [];
    for (const [sx, sz] of quads) for (const [a, c] of [[5.2, 5.2], [4.0, 6.6], [6.6, 4.0], [4.0, 4.0], [6.6, 6.6]]) spots.push([cx + sx * a, cz + sz * c]);
    const free = (x, z, need) => this.colliders.every((c) => (c.t === 1
      ? Math.hypot(c.x - x, c.z - z) > need + c.r
      : x < c.x0 - need || x > c.x1 + need || z < c.z0 - need || z > c.z1 + need))
      && this.loot.every((l) => Math.hypot(l.x - x, l.z - z) > need + 0.8);
    const b = this.sb;
    const at = spots.findIndex(([x, z]) => free(x, z, 3.1)); // 지붕 반폭 2.2 + 나무 갓 약 1.2 — 줄기 충돌체(0.35) 밖으로 이만큼
    if (at >= 0) {
      // 정자: 낮은 마루, 기둥 넷, 기와지붕(사각뿔)
      const [x, z] = spots.splice(at, 1)[0];
      const f = new Frame(x, z, r.range(-0.2, 0.2));
      b.on('wood');
      f.bev(b, 0, LOT_Y + 0.08, 0, 2.8, 0.14, 2.8, 0x8a6a4a);
      for (const [px, pz] of [[-1.2, -1.2], [1.2, -1.2], [-1.2, 1.2], [1.2, 1.2]]) {
        f.add(b, geo.cyl(12, 0.5), px, LOT_Y + 1.15, pz, 0.2, 2.1, 0.2, 0x7a4a2e);
        this._circleCollider(f.px(px, pz), f.pz(px, pz), 0.16);
      }
      f.bev(b, 0, LOT_Y + 2.25, 0, 3.0, 0.18, 3.0, 0x6a3f28);
      f.add(b.on('roof'), geo.cone(4), 0, LOT_Y + 2.88, 0, 4.4, 1.1, 4.4, 0x4a5257, Math.PI / 4);
      f.add(b.on('plain'), geo.sphere(8, 6), 0, LOT_Y + 3.45, 0, 0.3, 0.34, 0.3, 0x3d4449);
      for (const [px, pz, ax, az] of [[0, -1.2, 2.3, 0.06], [-1.2, 0, 0.06, 2.3]]) f.bev(b.on('wood'), px, LOT_Y + 0.55, pz, ax, 0.1, az, 0x7a4a2e, 0, 0, 0, 0.02);
    }
    const at2 = spots.findIndex(([x, z]) => free(x, z, 1.8));
    if (at2 >= 0) {
      // 운동기구: 철봉과 허리 돌리기 원판
      const [x, z] = spots[at2];
      const f = new Frame(x, z, r.range(0, Math.PI));
      b.on('plain');
      for (const s of [-0.8, 0.8]) {
        f.add(b, geo.cyl(10, 0.5), s, LOT_Y + 1.0, 0, 0.12, 2.0, 0.12, 0x4f7f9a);
        this._circleCollider(f.px(s, 0), f.pz(s, 0), 0.12);
      }
      f.add(b, geo.cyl(6, 0.5), 0, LOT_Y + 1.95, 0, 0.07, 1.7, 0.07, 0xc8c2b4, 0, 0, Math.PI / 2);
      f.add(b, geo.cyl(16, 0.5), 0, LOT_Y + 0.12, 1.3, 0.8, 0.08, 0.8, 0xd8a33a);
      f.add(b, geo.cyl(6, 0.5), 0, LOT_Y + 0.6, 1.3, 0.1, 1.0, 0.1, 0x4f7f9a);
      this._circleCollider(f.px(0, 1.3), f.pz(0, 1.3), 0.4);
    }
  }

  _farm(ctx, withBarn) {
    const { cx, cz, rng } = ctx;
    const b = this.sb;
    this._fenceRing(cx, cz, 9.6);
    const z0 = withBarn ? 1.6 : -8.2;
    // 헛간 없는 농장은 물 댄 논(벼), 헛간 농장은 밭. 마을 난수 순서는 그대로 두고 색만 바꾼다.
    const paddy = !withBarn;
    const g = this.gb;
    if (paddy) g.on('asphalt').add(geo.box(), cx, LOT_Y + 0.04, cz, 18.6, 0.06, 18.6, C.paddy);
    for (let z = z0; z <= 8.3; z += 1.25) {
      if (!paddy) b.on('dirt').bev(cx, LOT_Y + 0.05, cz + z, 17.5, 0.18, 0.62, 0x8a6a4a, 0, 0, 0, 0.12);
      for (let x = -8.4; x <= 8.4; x += 0.9) {
        if (Math.abs(x) < 1.4) continue;
        const c = tint(rng.pick(paddy ? C.rice : C.crop), rng, 0.05);
        // 마을 난수는 원래 호출 순서(흔들림 → 키 → 방향) 그대로 뽑는다.
        const jx = rng.range(-0.1, 0.1);
        const hgt = rng.range(0.5, 0.75);
        const rot = rng.range(0, 3);
        this._sprout(cx + x + jx, LOT_Y + 0.05, cz + z, paddy ? 0.34 : 0.46, paddy ? hgt * 0.95 : hgt, c, rot);
      }
    }
    // 논두렁: 가운데 통로 양옆 흙둑
    if (paddy) for (const s of [-1, 1]) b.on('dirt').bev(cx + s * 1.05, LOT_Y + 0.1, cz, 0.5, 0.18, 18.6, 0x8f7a58, 0, 0, 0, 0.08);
    if (withBarn) {
      const f = new Frame(cx - 2.5, cz - 4.2, 0);
      const w = 10, d = 7.2, h = 5.0, top = LOT_Y + h;
      f.bev(b.on('tin'), 0, LOT_Y + h / 2, 0, w, h, d, C.barn);
      f.bev(b.on('concrete'), 0, LOT_Y + 0.2, 0, w + 0.14, 0.4, d + 0.14, C.foundation);
      b.on('tin');
      const rh = 3.0, hw = d / 2 + 0.5, L = Math.hypot(hw, rh) + 0.1, th = Math.atan2(rh, hw);
      f.add(b, geo.gable(), 0, top + rh / 2, 0, d, rh, w, C.barn, Math.PI / 2);
      for (const s of [1, -1]) f.bev(b, 0, top + rh / 2 + 0.06, (s * hw) / 2, w + 0.6, 0.14, L, 0x35638f, s > 0 ? 0 : Math.PI, th);
      f.bev(b.on('plain'), 0, top + rh + 0.12, 0, w + 0.64, 0.08, 0.5, 0x2a5075);
      b.on('wood');
      f.add(b, geo.box(), 0, LOT_Y + 1.6, d / 2 + 0.04, 3.4, 3.2, 0.08, 0xefe8da);
      f.add(b, geo.box(), 0, LOT_Y + 1.6, d / 2 + 0.07, 3.0, 2.9, 0.06, 0x7c3a2d);
      f.add(b, geo.box(), 0, LOT_Y + 1.6, d / 2 + 0.1, 0.16, 3.9, 0.04, 0xefe8da, 0, 0, 0.83);
      f.add(b, geo.box(), 0, LOT_Y + 1.6, d / 2 + 0.1, 0.16, 3.9, 0.04, 0xefe8da, 0, 0, -0.83);
      f.add(b, geo.box(), 0, top + 1.0, d / 2 + 0.06, 1.4, 1.0, 0.06, 0xefe8da);
      this._windows(f, ctx.zone, w, d, 1, LOT_Y, h, 2.6, 0, rng, { ww: 1.0, wh: 1.0, yFrac: 0.62, doorClear: 2.2, lit: 0.6, faces: [true, false, true, true] });
      this.colliders.push(f.aabb(0, 0, w, d));
      this._addLoot(f.px(0, d / 2 + 1.4), f.pz(0, d / 2 + 1.4), ctx);
      // 사일로
      const sx = cx + 6.0, sz = cz - 5.0;
      b.on('tin').add(geo.cyl(24), sx, LOT_Y + 3.6, sz, 3.0, 7.2, 3.0, 0xb9b5a8);
      b.on('plain').add(geo.sphere(24, 10), sx, LOT_Y + 7.2, sz, 3.0, 2.2, 3.0, 0x8a8f8c);
      for (const k of [1.6, 3.6, 5.6]) b.add(geo.cyl(24), sx, LOT_Y + k, sz, 3.08, 0.12, 3.08, 0x9a9384);
      this._circleCollider(sx, sz, 1.6);
    }
    // 건초 더미, 상자
    const bales = rng.int(2, 3);
    for (let i = 0; i < bales; i++) {
      const hx = cx + rng.pick([-7.5, 7.5]) + rng.range(-0.5, 0.5);
      const hz = cz + (withBarn ? rng.range(2, 8) : rng.range(-8, 8));
      b.on('grass').add(geo.cyl(18), hx, LOT_Y + 0.6, hz, 1.2, 1.1, 1.2, C.hay, 0, 0, Math.PI / 2);
      for (const k of [-0.28, 0.28]) b.on('plain').add(geo.cyl(18), hx + k, LOT_Y + 0.6, hz, 1.22, 0.04, 1.22, 0x7f6a34, 0, 0, Math.PI / 2);
      this._circleCollider(hx, hz, 0.65);
    }
    const crX = cx + 1.0 + rng.range(-0.2, 0.2);
    const crZ = cz + (withBarn ? 0.4 : rng.range(-6, 6));
    b.on('wood').bev(crX, LOT_Y + 0.4, crZ, 0.82, 0.78, 0.82, C.wood, 0.3);
    for (const y of [0.08, 0.72]) b.bev(crX, LOT_Y + y, crZ, 0.9, 0.12, 0.9, 0x6e543d, 0.3, 0, 0, 0.02);
    this._circleCollider(crX, crZ, 0.5);
    this._addLoot(crX - 0.9, crZ, ctx);
    // 허수아비
    if (!withBarn) {
      const sx = cx - 4.5, sz = cz + rng.range(-5, 5);
      b.on('wood').add(geo.box(), sx, LOT_Y + 1.0, sz, 0.1, 2.0, 0.1, C.wood);
      b.add(geo.box(), sx, LOT_Y + 1.5, sz, 1.4, 0.08, 0.08, C.wood);
      b.on('plain').bev(sx, LOT_Y + 1.35, sz, 0.55, 0.74, 0.3, 0x5d5478, 0, 0, 0, 0.08);
      for (const q of [-1, 1]) b.bev(sx + q * 0.5, LOT_Y + 1.5, sz, 0.5, 0.24, 0.24, 0x5d5478, 0, 0, q * -0.12, 0.05);
      b.add(geo.sphere(12, 8), sx, LOT_Y + 1.95, sz, 0.38, 0.42, 0.38, 0xc9b48a);
      b.on('grass').add(geo.cone(16), sx, LOT_Y + 2.22, sz, 0.95, 0.4, 0.95, C.hay);
    }
  }

  _tower(ctx) {
    const { cx, cz, rng } = ctx;
    const b = this.sb.on('plain');
    const tx = cx + 2.5, tz = cz - 2.0;
    for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      b.add(geo.cyl(10), tx + sx * 1.4, LOT_Y + 3.6, tz + sz * 1.4, 0.22, 7.2, 0.22, C.metal);
      this._circleCollider(tx + sx * 1.4, tz + sz * 1.4, 0.2);
    }
    for (const y of [2.4, 4.8]) {
      b.add(geo.box(), tx, LOT_Y + y, tz - 1.4, 2.8, 0.1, 0.1, C.metal);
      b.add(geo.box(), tx, LOT_Y + y, tz + 1.4, 2.8, 0.1, 0.1, C.metal);
      b.add(geo.box(), tx - 1.4, LOT_Y + y, tz, 0.1, 0.1, 2.8, C.metal);
      b.add(geo.box(), tx + 1.4, LOT_Y + y, tz, 0.1, 0.1, 2.8, C.metal);
    }
    b.on('concrete').add(geo.cyl(28), tx, LOT_Y + 8.4, tz, 4.4, 2.6, 4.4, C.tower);
    b.on('plain').add(geo.cyl(28), tx, LOT_Y + 7.12, tz, 5.0, 0.14, 5.0, 0x5f7a70);
    b.on('tin').add(geo.cone(28), tx, LOT_Y + 10.25, tz, 4.8, 1.1, 4.8, 0x5f8577);
    b.on('plain');
    for (const y of [7.6, 9.4]) b.add(geo.torus(0.012, 28), tx, LOT_Y + y, tz, 4.56, 4.56, 3, 0x7d8378, 0, Math.PI / 2);
    b.add(geo.torus(0.008, 28), tx, LOT_Y + 7.95, tz, 4.98, 4.98, 3, C.metal, 0, Math.PI / 2);
    for (let k = 0; k < 14; k++) b.add(geo.box(), tx + Math.sin(k * 0.4488) * 2.46, LOT_Y + 7.55, tz + Math.cos(k * 0.4488) * 2.46, 0.04, 0.8, 0.04, C.metal);
    // 엇갈린 버팀대와 사다리
    for (const [y0, y1] of [[0.2, 2.4], [2.4, 4.8], [4.8, 7.0]]) {
      const L = Math.hypot(2.8, y1 - y0), th = Math.atan2(y1 - y0, 2.8);
      for (const q of [-1, 1]) {
        b.add(geo.box(), tx, LOT_Y + (y0 + y1) / 2, tz + 1.4, L, 0.05, 0.05, 0x5f6668, 0, 0, q * th);
        b.add(geo.box(), tx + 1.4, LOT_Y + (y0 + y1) / 2, tz, L, 0.05, 0.05, 0x5f6668, Math.PI / 2, 0, q * th);
      }
    }
    for (const q of [-0.2, 0.2]) b.add(geo.box(), tx + 2.42, LOT_Y + 3.6, tz + q, 0.05, 7.2, 0.05, C.metal);
    for (let k = 0; k < 20; k++) b.add(geo.box(), tx + 2.42, LOT_Y + 0.3 + k * 0.36, tz, 0.04, 0.04, 0.4, C.metal);
    // 창고
    const f = new Frame(cx - 5.5, cz + 4.5, 0);
    const w = 4.6, d = 3.6, h = 2.6;
    f.bev(b.on('concrete'), 0, LOT_Y + h / 2, 0, w, h, d, 0xb9b39e);
    const rh = 1.2, hw = d / 2 + 0.3, L = Math.hypot(hw, rh) + 0.1, th = Math.atan2(rh, hw);
    f.add(b, geo.gable(), 0, LOT_Y + h + rh / 2, 0, d, rh, w, 0xb9b39e, Math.PI / 2);
    for (const s of [1, -1]) f.bev(b.on('tin'), 0, LOT_Y + h + rh / 2 + 0.05, (s * hw) / 2, w + 0.5, 0.12, L, 0x7f8b88, s > 0 ? 0 : Math.PI, th);
    b.on('wood');
    f.add(b, geo.box(), 0, LOT_Y + 1.0, d / 2 + 0.04, 1.6, 2.0, 0.06, 0x6b6358);
    this.colliders.push(f.aabb(0, 0, w, d));
    this._addLoot(f.px(0, d / 2 + 1.3), f.pz(0, d / 2 + 1.3), ctx);
    for (let i = 0; i < 5; i++) {
      const x = cx + rng.range(-9, 9), z = cz + rng.range(-9, 9);
      if (Math.hypot(x - tx, z - tz) < 4 || Math.hypot(x - (cx - 5.5), z - (cz + 4.5)) < 4) continue;
      this._pineTree(x, z, rng.range(0.8, 1.1), rng);
    }
    this._fence(cx - 9.6, cz - 9.6, cx + 9.6, cz - 9.6);
    this._fence(cx - 9.6, cz - 9.6, cx - 9.6, cz + 2);
  }

  _home(ctx) {
    const { cx, cz, rng } = ctx;
    const b = this.sb;
    this._house(cx, cz - 2.5, 0, ctx, { w: 7.2, d: 5.6, floors: 1, wall: 0xe9d6b4, roof: 0x3f6f9e, doorX: 0, lit: 1, loot: false, gable: true });
    // 정원, 장작, 발전기, 모닥불
    for (const s of [-1, 1]) {
      b.on('wood').bev(cx + s * 6.5, LOT_Y + 0.15, cz - 3, 2.6, 0.34, 4.6, 0x7a5a42);
      b.on('dirt').add(geo.box(), cx + s * 6.5, LOT_Y + 0.33, cz - 3, 2.4, 0.02, 4.4, 0x5f4631);
      b.on('leaves');
      for (let i = 0; i < 6; i++) {
        b.add(geo.blob(1, i % 4), cx + s * 6.5 + rng.range(-0.9, 0.9), LOT_Y + 0.5, cz - 3 + rng.range(-1.9, 1.9), 0.62, 0.52, 0.62, tint(rng.pick(C.crop), rng, 0.06));
      }
      this._boxCollider(cx + s * 6.5 - 1.3, cx + s * 6.5 + 1.3, cz - 5.3, cz - 0.7);
    }
    const gx = cx + 7.5, gz = cz + 5.5;
    b.on('plain').bev(gx, LOT_Y + 0.12, gz, 1.7, 0.16, 1.1, 0x3b4143);
    b.bev(gx, LOT_Y + 0.56, gz, 1.56, 0.8, 0.96, 0x9c7a2c, 0, 0, 0, 0.08);
    for (let k = 0; k < 6; k++) b.add(geo.box(), gx + 0.38, LOT_Y + 0.36 + k * 0.08, gz + 0.485, 0.6, 0.03, 0.02, 0x5a4718);
    b.bev(gx - 0.4, LOT_Y + 0.62, gz + 0.48, 0.5, 0.5, 0.05, 0x2c3233, 0, 0, 0, 0.02);
    b.add(geo.cyl(12), gx - 0.1, LOT_Y + 1.02, gz, 0.6, 0.2, 0.6, 0x4a4f50);
    b.add(geo.cyl(10), gx + 0.55, LOT_Y + 1.25, gz, 0.16, 0.7, 0.16, C.dark);
    b.on('plain');
    this._boxCollider(gx - 0.85, gx + 0.85, gz - 0.55, gz + 0.55);
    this.homeBreaker = { x: gx, z: gz, zone: 'H', ix: gx, iz: gz + 1.25, home: true };
    this._neon('H', [{ x: gx - 0.4, y: LOT_Y + 1.05, z: gz + 0.51, sx: 0.12, sy: 0.12, sz: 0.04 }], new THREE.Color(0.3, 1.0, 0.4), { x: gx, y: 1.6, z: gz + 0.8 }, 3);
    const fx = cx - 4.2, fz = cz + 4.8;
    this.gb.on('dirt').add(geo.cyl(20), fx, LOT_Y + 0.012, fz, 3.4, 0.02, 3.4, 0x6f5a43);
    for (let i = 0; i < 10; i++) {
      const an = (i / 10) * Math.PI * 2;
      b.on('concrete').add(geo.blob(1, i % 4), fx + Math.cos(an) * 0.75, LOT_Y + 0.12, fz + Math.sin(an) * 0.75, 0.42, 0.32, 0.36, 0x7d796f, an);
    }
    for (let i = 0; i < 3; i++) b.on('wood').add(geo.cyl(8), fx, LOT_Y + 0.16, fz, 0.17, 1.1, 0.17, 0x4a3526, (i * Math.PI) / 3, 0, Math.PI / 2 + 0.1);
    this._circleCollider(fx, fz, 0.8);
    const fire = new Builder();
    fire.add(geo.cone(5), fx, LOT_Y + 0.55, fz, 0.6, 0.8, 0.6, 0xffffff);
    fire.add(geo.cone(5), fx + 0.15, LOT_Y + 0.45, fz + 0.1, 0.4, 0.55, 0.4, 0xffffff, 1);
    const fireMat = new THREE.MeshBasicMaterial({ color: 0x000000 });
    this.root.add(mirrored(new THREE.Mesh(fire.build(), fireMat)));
    this.signs.push({ mat: fireMat, color: new THREE.Color(1.0, 0.45, 0.12), zone: 'H', x: fx, y: 1.3, z: fz, power: 16, fire: true, flick: 0, seed: 7, level: 0 });
    this._bench(fx + 2.3, fz + 0.2, -Math.PI / 2);
    for (let i = 0; i < 3; i++) b.on('wood').add(geo.cyl(12), cx + 4.6, LOT_Y + 0.22 + i * 0.4, cz + 1.3 + (i % 2) * 0.2, 0.36, 1.4, 0.36, 0x7a5a40, 0, Math.PI / 2);
    this._boxCollider(cx + 3.8, cx + 5.4, cz + 1.0, cz + 1.8);
    this._pineTree(cx - 8, cz + 8, 1.0, rng);
    this._roundTree(cx + 8.2, cz - 8.2, 1.1, rng);
    this._addLoot(cx + 5.6, cz + 2.4, ctx);
  }

  _forest(rng) {
    let placed = 0;
    let guard = 0;
    while (placed < 560 && guard++ < 5000) {
      const x = rng.range(-118, 118);
      const z = rng.range(-118, 118);
      if (Math.max(Math.abs(x), Math.abs(z)) < 89) continue;
      const s = rng.range(0.9, 1.5);
      if (rng.chance(0.75)) this._pineTree(x, z, s, rng, 0);
      else this._roundTree(x, z, s, rng, 0);
      placed++;
    }
    for (let i = 0; i < 260; i++) {
      const x = rng.range(-100, 100);
      const z = rng.range(-100, 100);
      if (Math.max(Math.abs(x), Math.abs(z)) < 85) continue;
      const c = tint(rng.pick(C.pine), rng, 0.06);
      this._sprout(x, 0, z, 0.36, 0.44, c, rng.range(0, 3));
    }
  }

  _cars(rng) {
    const b = this.sb;
    let made = 0;
    let guard = 0;
    while (made < 16 && guard++ < 200) {
      const rc = rng.pick(ROADS.slice(1, 5));
      const vertical = rng.chance(0.5);
      const t = rng.range(-76, 76);
      if (ROADS.some((r) => Math.abs(t - r) < 8)) continue;
      const lane = rng.pick([-2.2, 2.2, -3.0, 3.0]);
      const x = vertical ? rc + lane : t;
      const z = vertical ? t : rc + lane;
      if (this.colliders.some((c) => c.car && Math.abs((c.x0 + c.x1) / 2 - x) < 6 && Math.abs((c.z0 + c.z1) / 2 - z) < 6)) continue;
      // 다른 마을(#59)에서는 배전함·발전기·뒤질 곳 앞을 막는 자리에 세우지 않는다(차가 배전함 앞을 막아 판을 깰 수 없던 번호가 있었다).
      // 기본 마을은 난수 순서가 공유 보급품 슬롯·기록 자리 약속에 묶여 있어 그대로 둔다(기본 마을에는 막힌 곳이 없다, tests/node/village.test.mjs).
      if (this.village !== DEFAULT_VILLAGE && this._carBlocks(x, z, vertical)) continue;
      const a = (vertical ? 0 : Math.PI / 2) + (rng.chance(0.5) ? Math.PI : 0) + rng.range(-0.08, 0.08);
      const f = new Frame(x, z, a);
      const body = tint(rng.pick(C.cars), rng, 0.04);
      this._carBody(f, body);
      const box = f.aabb(0, 0, 1.8, 3.9, 0.05);
      box.car = true;
      this.colliders.push(box);
      if (rng.chance(0.55)) this._addLoot(f.px(0, -2.6), f.pz(0, -2.6), { near: false });
      made++;
    }
  }

  // 버려진 승용차. 유리는 짙고, 앞뒤 등·범퍼·바퀴 테를 갖춘다.
  _carBody(f, body) {
    const b = this.sb.on('plain');
    const dark = _col.copy(body).multiplyScalar(0.7).clone();
    f.bev(b, 0, 0.6, 0, 1.76, 0.44, 3.86, body, 0, 0, 0, 0.12);
    f.bev(b, 0, 0.42, 0, 1.7, 0.2, 3.7, dark, 0, 0, 0, 0.06);
    f.bev(b, 0, 0.8, 1.28, 1.62, 0.16, 1.22, body, 0, 0.05, 0, 0.07);
    f.bev(b, 0, 0.82, -1.55, 1.62, 0.14, 0.7, body, 0, -0.06, 0, 0.06);
    // 객실: 창 띠, 지붕, 앞뒤 유리
    f.bev(b, 0, 1.08, -0.35, 1.5, 0.5, 1.7, 0x1f2a2f, 0, 0, 0, 0.1);
    f.bev(b, 0, 1.36, -0.38, 1.42, 0.1, 1.45, body, 0, 0, 0, 0.05);
    f.add(b, geo.box(), 0, 1.08, 0.56, 1.36, 0.03, 0.66, 0x33454c, 0, 0.86);
    f.add(b, geo.box(), 0, 1.09, -1.24, 1.36, 0.03, 0.56, 0x2b3a40, 0, -0.95);
    for (const s of [-1, 1]) {
      for (const z of [0.42, -0.4, -1.14]) f.bev(b, s * 0.745, 1.1, z, 0.05, 0.48, 0.08, body, 0, z > 0 ? -0.4 : z < -1 ? 0.35 : 0, 0, 0.015);
      f.add(b, geo.box(), s * 0.885, 0.62, -0.38, 0.01, 0.4, 0.015, dark);
      f.bev(b, s * 0.96, 0.96, 0.45, 0.16, 0.12, 0.1, body, 0, 0, 0, 0.03);
      f.bev(b, s * 0.62, 0.64, 1.93, 0.36, 0.16, 0.05, 0xe6dcc0, 0, 0, 0, 0.03);
      f.bev(b, s * 0.66, 0.68, -1.93, 0.3, 0.16, 0.05, 0x7c2320, 0, 0, 0, 0.03);
      f.add(b, geo.box(), s * 0.885, 0.74, -0.7, 0.02, 0.03, 0.16, 0xa9a99f);
    }
    f.bev(b, 0, 0.44, 1.93, 1.72, 0.18, 0.14, 0x3a3f41);
    f.bev(b, 0, 0.44, -1.93, 1.72, 0.18, 0.14, 0x3a3f41);
    f.add(b, geo.box(), 0, 0.62, 1.945, 0.7, 0.14, 0.03, 0x272c2e);
    f.add(b, geo.box(), 0, 0.56, -1.95, 0.44, 0.12, 0.02, 0xd8d3c4);
    for (const [wx, wz] of [[-0.8, 1.2], [0.8, 1.2], [-0.8, -1.2], [0.8, -1.2]]) {
      f.add(b, geo.cyl(16), wx, 0.33, wz, 0.66, 0.24, 0.66, C.tyre, 0, 0, Math.PI / 2);
      f.add(b, geo.cyl(12), wx * 1.03, 0.33, wz, 0.4, 0.24, 0.4, 0x8d918c, 0, 0, Math.PI / 2);
      f.add(b, geo.cyl(8), wx * 1.05, 0.33, wz, 0.14, 0.24, 0.14, 0x4a4f50, 0, 0, Math.PI / 2);
    }
  }

  // 차(1.8×3.9m)를 이 자리에 세우면 손이 닿아야 하는 곳(배전함·발전기 앞, 뒤질 곳)에서 1.3m 안이거나 트럭 자리를 막는가
  _carBlocks(x, z, vertical) {
    const hw = (vertical ? 0.9 : 1.95) + 1.3;
    const hd = (vertical ? 1.95 : 0.9) + 1.3;
    const near = (px, pz) => Math.abs(px - x) < hw && Math.abs(pz - z) < hd;
    if (this.fuseBoxes.some((f) => near(f.ix, f.iz) || near(f.x, f.z))) return true;
    if (this.homeBreaker && near(this.homeBreaker.ix, this.homeBreaker.iz)) return true;
    // 은신처 앞 트럭 자리(트럭 길이 4.6m를 넉넉히)
    if (Math.abs(CAR_SPAWN.x - x) < hw + 3 && Math.abs(CAR_SPAWN.z - z) < hd + 1.5) return true;
    return this.loot.some((l) => near(l.x, l.z));
  }

  // 전봇대와 전선: 안쪽 도로마다 한쪽 인도(블록 변 가운데)에 전봇대를 세우고 전선을 잇는다.
  // 장식 난수만 쓰고, 충돌체는 보급품 슬롯(인도 중심선에서 ±1.5m 간격)에서 1m 넘게 떨어진 자리에만 둔다.
  _utility() {
    const b = this.sb;
    const dr = this.deco;
    const centers = [-64, -32, 0, 32, 64];
    const HV = 7.15; // 고압선 높이
    const lines = [];
    for (const rc of ROADS.slice(1, 5)) {
      const off = rc + 4.6;
      lines.push(centers.map((t) => ({ x: off, z: t, along: 'z' })));
      lines.push(centers.map((t) => ({ x: t, z: off, along: 'x' })));
    }
    const zoneOf = (x, z) => this.zoneAt(x, z);
    for (const poles of lines) {
      for (const P of poles) {
        const across = P.along === 'z' ? [1, 0] : [0, 1];
        b.on('concrete').add(geo.cyl(12, 0.36), P.x, 3.8, P.z, 0.3, 7.6, 0.3, C.concrete);
        b.on('plain');
        for (let k = 0; k < 4; k++) b.add(geo.cyl(12), P.x, 0.8 + k * 0.2, P.z, 0.325, 0.2, 0.325, k % 2 ? 0x2a2c2c : 0xcfa132); // 노랑·검정 전주 표지
        b.bev(P.x, HV - 0.12, P.z, across[0] ? 1.8 : 0.12, 0.12, across[1] ? 1.8 : 0.12, 0x5c6163, 0, 0, 0, 0.02);
        b.bev(P.x, 5.18, P.z, across[0] ? 0.7 : 0.1, 0.1, across[1] ? 0.7 : 0.1, 0x5c6163, 0, 0, 0, 0.02);
        for (let k = 0; k < 9; k++) b.add(geo.box(), P.x + across[1] * (k % 2 ? 0.17 : -0.17), 2.2 + k * 0.36, P.z + across[0] * (k % 2 ? 0.17 : -0.17), across[1] ? 0.18 : 0.03, 0.03, across[0] ? 0.18 : 0.03, 0x5c6163);
        b.bev(P.x + across[0] * 0.2, 2.5, P.z + across[1] * 0.2, 0.22, 0.34, 0.22, 0x8f948f, 0, 0, 0, 0.03);
        for (const k of [-0.75, 0, 0.75]) b.add(geo.cyl(8, 0.3), P.x + across[0] * k, HV - 0.02, P.z + across[1] * k, 0.1, 0.18, 0.1, 0xd8d4c8);
        if (dr.chance(0.45)) {
          const tx = P.x + across[0] * 0.38, tz = P.z + across[1] * 0.38;
          b.add(geo.cyl(18), tx, 5.95, tz, 0.55, 0.9, 0.55, 0x8c9294); // 변압기
          for (const k of [5.55, 6.42]) b.add(geo.cyl(18), tx, k, tz, 0.61, 0.07, 0.61, 0x6c7274);
          for (const k of [-0.12, 0.12]) b.add(geo.cyl(8, 0.3), tx + k, 6.56, tz, 0.09, 0.22, 0.09, 0x7a4a38);
        }
        this.colliders.push({ t: 1, x: P.x, z: P.z, r: 0.17, pole: true });
      }
      for (let i = 0; i + 1 < poles.length; i++) {
        const A = poles[i], B = poles[i + 1];
        const across = A.along === 'z' ? [1, 0] : [0, 1];
        // 고압선 세 가닥(불꽃이 흐르는 선)과 아래쪽 통신선 두 가닥
        for (const [k, y0, sag, spark] of [[-0.75, HV, 0.9, true], [0, HV, 0.9, true], [0.75, HV, 0.9, true], [-0.2, 5.3, 0.6, false], [0.15, 5.05, 0.7, false]]) {
          const ax = A.x + across[0] * k, az = A.z + across[1] * k;
          const bx = B.x + across[0] * k, bz = B.z + across[1] * k;
          this._wire(ax, az, bx, bz, y0, sag, spark ? (t) => zoneOf(t < 0.5 ? A.x : B.x, t < 0.5 ? A.z : B.z) : null);
        }
      }
    }
  }

  // 처지는 전선 한 가닥: 포물선을 8토막 상자로. spark(t)가 있으면 토막마다 그 구역 불꽃 조각에도 넣는다.
  _wire(ax, az, bx, bz, y, sag, spark) {
    const n = 8;
    const P = [];
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      P.push([ax + (bx - ax) * t, y - 4 * sag * t * (1 - t), az + (bz - az) * t]);
    }
    for (let i = 0; i < n; i++) {
      const [x0, y0, z0] = P[i];
      const [x1, y1, z1] = P[i + 1];
      const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
      const h = Math.hypot(dx, dz);
      const len = Math.hypot(h, dy);
      const ry = Math.atan2(dx, dz);
      const rx = Math.atan2(-dy, h);
      const mx = (x0 + x1) / 2, my = (y0 + y1) / 2, mz = (z0 + z1) / 2;
      this.sb.on('plain').add(geo.box(), mx, my, mz, this.wireW, this.wireW, len + 0.02, C.wire, ry, rx);
      if (spark) {
        const zid = spark((i + 0.5) / n);
        if (zid) (this.wireSparks[zid] ??= new Builder()).add(geo.box(), mx, my, mz, 0.11, 0.11, len + 0.02, 0xffffff, ry, rx);
      }
    }
  }

  _finalize(mobile) {
    this.staticMat = surfaceMaterial();
    this.groundMat = surfaceMaterial({ ground: true });
    // 마을을 32m 칸으로 나눠, 화면·그림자에 걸리는 칸만 그린다
    for (const g of this.sb.buildChunks(PITCH)) {
      const mesh = new THREE.Mesh(g, this.staticMat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.root.add(mirrored(mesh));
    }
    for (const g of this.gb.buildChunks(PITCH)) {
      const mesh = new THREE.Mesh(g, this.groundMat);
      mesh.receiveShadow = true;
      this.root.add(mesh);
    }
    this.sb = null;
    this.gb = null;
    bakeGroundShade(this.colliders);

    for (const z of Object.values(this.zones)) {
      if (z.win.count === 0) continue;
      const mat = windowMaterial(C.glass, WARM);
      const from = this.breakerOf(z.id) ?? { x: 0, z: 0 };
      mat.userData.wave.value.set(from.x, from.z, 1e4);
      z.mat = mat;
      const wm = new THREE.Mesh(z.win.build(), mat);
      wm.receiveShadow = true;
      wm.frustumCulled = false;
      this.root.add(mirrored(wm));
      z.win = null;
    }

    // 간판: 구역마다 글귀 사각형을 메시 하나로. 낮엔 색이 보이고, 불 들어온 구역은 밤에 뒤에서 켠 것처럼 빛난다.
    const atlas = makeSignAtlas();
    for (const [zid, quads] of Object.entries(this.signQuads)) {
      const pos = [], nor = [], uv = [], idx = [];
      for (const { q, nx, nz } of quads) {
        const base = pos.length / 3;
        for (const v of q) {
          pos.push(v.x, v.y, v.z);
          nor.push(nx, 0, nz);
          uv.push(v.u, v.v);
        }
        idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.setIndex(idx);
      const mat = new THREE.MeshStandardMaterial({ map: atlas, emissiveMap: atlas, emissive: 0xffffff, emissiveIntensity: 0, roughness: 0.55 });
      const mesh = new THREE.Mesh(g, mat);
      mesh.frustumCulled = false;
      mesh.receiveShadow = true;
      this.root.add(mirrored(mesh));
      this.zones[zid].signMat = mat;
    }
    this.signQuads = null;

    // 전선 불꽃: 구역에 불이 들어오는 순간 배전함에서 전선을 따라 퍼져 나가는 빛. 구역마다 따로 그린다.
    for (const [zid, sb] of Object.entries(this.wireSparks)) {
      const z = this.zones[zid];
      const origin = this.breakerOf(zid) ?? { x: 0, z: 0 };
      const mat = new THREE.ShaderMaterial({
        uniforms: { uT: { value: 0 }, uA: { value: 0 }, uO: { value: new THREE.Vector2(origin.x, origin.z) } },
        vertexShader: 'uniform vec2 uO; varying float vD; void main(){ vD = distance(position.xz, uO); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: 'uniform float uT; uniform float uA; varying float vD; void main(){ float k = (vD - uT) / 3.0; float a = exp(-k * k) * uA; gl_FragColor = vec4(vec3(1.0, 0.86, 0.55) * 3.2, a); }',
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      });
      const mesh = new THREE.Mesh(sb.build(), mat);
      mesh.frustumCulled = false;
      mesh.renderOrder = 5;
      mesh.visible = false;
      this.root.add(mesh);
      z.spark = { mesh, mat };
      z.pulse = -1;
    }
    this.wireSparks = null;

    // 가로등 머리(불빛 판)와 빛기둥(인스턴싱), 그리고 바닥에 퍼지는 빛(빛판)
    const n = this.lamps.length;
    for (const L of this.lamps) {
      const o = this.breakerOf(L.zone) ?? L;
      L.far = Math.hypot(L.x - o.x, L.z - o.z);
    }
    this.heads = new THREE.InstancedMesh(new THREE.BoxGeometry(0.3, 0.05, 0.64), new THREE.MeshBasicMaterial({ color: 0xffffff }), n);
    this.shafts = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.16, 2.5, 3.7, 20, 1, true), shaftMaterial(), n);
    this.shafts.renderOrder = 3;
    for (let i = 0; i < n; i++) {
      const L = this.lamps[i];
      _mat4.makeRotationY(L.a).setPosition(L.x, L.y + 0.02, L.z);
      this.heads.setMatrixAt(i, _mat4);
      this.heads.setColorAt(i, _col.setRGB(0, 0, 0));
      _mat4.makeTranslation(L.x, L.y - 1.85, L.z);
      this.shafts.setMatrixAt(i, _mat4);
      this.shafts.setColorAt(i, _col.setRGB(0, 0, 0));
    }
    this.heads.frustumCulled = false;
    this.shafts.frustumCulled = false;
    this.root.add(mirrored(this.heads), this.shafts);
    this.field = new LightField(n + this.signs.length + this.spills.length + 48);
    this.glows = []; // 그 프레임에만 있는 빛(주인공 손전등·깨지는 빛 따위). 매 프레임 비운다: { x, z, r, color, k }
    this.rain = 0;
    this.wet = 0;

    // 배전함 상태등과 신호 기둥
    const lightGeo = new THREE.SphereGeometry(0.11, 8, 6);
    const beaconGeo = new THREE.CylinderGeometry(0.3, 0.3, 18, 12, 1, true).translate(0, 9, 0);
    this.beaconMat = makeBeaconMaterial(new THREE.Color(1.0, 0.35, 0.25));
    for (const fb of this.fuseBoxes) {
      fb.light = new THREE.Mesh(lightGeo, new THREE.MeshBasicMaterial({ color: 0xff0000 }));
      fb.light.position.set(fb.x, 1.92, fb.z);
      fb.beacon = new THREE.Mesh(beaconGeo, this.beaconMat);
      fb.beacon.position.set(fb.x, 1.9, fb.z);
      fb.beacon.renderOrder = 3;
      this.root.add(fb.light, fb.beacon);
    }

    // 수색 가능 지점 반짝임
    const ln = this.loot.length;
    const lp = new Float32Array(ln * 3);
    const seeds = new Float32Array(ln);
    for (let i = 0; i < ln; i++) {
      const l = this.loot[i];
      lp[i * 3] = l.x;
      lp[i * 3 + 1] = this.heightAt(l.x, l.z) + 0.75;
      lp[i * 3 + 2] = l.z;
      seeds[i] = hash(i + 0.5) * 10;
    }
    const gg = new THREE.BufferGeometry();
    gg.setAttribute('position', new THREE.BufferAttribute(lp, 3));
    gg.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
    this.glintOn = new THREE.BufferAttribute(new Float32Array(ln).fill(1), 1);
    gg.setAttribute('aOn', this.glintOn);
    // 깨어난 주민이 촛불로 알려 준 퓨즈 자리는 금빛으로 크게 반짝인다.
    this.glintHint = new THREE.BufferAttribute(new Float32Array(ln), 1);
    gg.setAttribute('aHint', this.glintHint);
    this.glintMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uPx: { value: 30 }, uNight: { value: 0 } },
      vertexShader: `
        attribute float aSeed; attribute float aOn; attribute float aHint;
        varying float vH;
        uniform float uTime; uniform float uPx;
        varying float vA;
        void main(){
          vec3 p = position; p.y += sin(uTime * 2.0 + aSeed) * 0.08;
          float tw = 0.65 + 0.35 * sin(uTime * 3.1 + aSeed * 2.3);
          vA = aOn * tw;
          vH = aHint;
          gl_PointSize = aOn * uPx * 0.9 * (0.8 + 0.2 * tw) * (1.0 + aHint * 0.7);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
        }`,
      fragmentShader: `
        uniform float uNight; varying float vA; varying float vH;
        void main(){
          vec2 q = gl_PointCoord - 0.5;
          float core = exp(-dot(q, q) * 90.0);
          float rays = max(0.0, 1.0 - abs(q.x) * 14.0) * max(0.0, 1.0 - abs(q.y) * 2.2)
                     + max(0.0, 1.0 - abs(q.y) * 14.0) * max(0.0, 1.0 - abs(q.x) * 2.2);
          float a = (core + rays * 0.6) * vA;
          gl_FragColor = vec4(mix(vec3(1.0, 0.9, 0.65), vec3(1.0, 0.62, 0.2), vH) * mix(1.4, 2.6, uNight) * (1.0 + vH * 0.4), a);
        }`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    this.glints = new THREE.Points(gg, this.glintMat);
    this.glints.frustumCulled = false;
    this.glints.renderOrder = 4;
    this.root.add(this.glints);

    // 근처 광원만 실제 PointLight로 비춘다. 개수가 바뀌면 셰이더가 재컴파일되므로 항상 고정 개수 유지.
    this.pool = [];
    const count = mobile ? 4 : 6;
    for (let i = 0; i < count; i++) {
      const pl = new THREE.PointLight(0xffffff, 0, 12, 1.6);
      this.pool.push(pl);
      this.root.add(mirrored(pl)); // 빛도 거울 카메라의 레이어에 들어야 비친 모습이 같은 밝기로 나온다
    }
    this.cands = [
      ...this.lamps.map((L) => ({ kind: 0, ref: L, x: L.x, y: L.y - 0.2, z: L.z, color: SODIUM, i: 0, d: 0 })),
      ...this.signs.map((S) => ({ kind: 1, ref: S, x: S.x, y: S.y, z: S.z, color: S.color, i: 0, d: 0 })),
      { kind: 2, ref: this.truckLamp, x: 0, y: 5.2, z: 0, color: new THREE.Color(1.0, 0.86, 0.66), i: 0, d: 0 },
    ];
    this.active = [];
  }

  // ---------------------------------------------------------------- 상태

  reset(seed) {
    for (const z of Object.values(this.zones)) {
      z.powered = z.id === 'H';
      z.on = true;
      z.load = 0;
      z.tripped = false;
      z.level = z.powered ? 1 : 0;
      z.glow = z.level;
      z.pulse = -1;
      z.dip = 0;
    }
    Object.assign(this.truckLamp, { on: false, level: 0, glow: 0, load: 0 });
    this.events.length = 0;
    const rng = new Rng(seed * 7919 + 13);
    const n = this.loot.length;
    const items = [];
    const add = (k, c) => { for (let i = 0; i < c; i++) items.push(k); };
    add('fuse', 11);
    add('battery', 13);
    add('bandage', 8);
    add('fuel', 7);
    while (items.length < n) items.push('empty');
    items.length = n;
    rng.shuffle(items);
    for (let i = 0; i < n; i++) {
      this.loot[i].item = items[i];
      this.loot[i].searched = false;
      this.loot[i].hinted = false;
      this.glintOn.array[i] = 1;
      this.glintHint.array[i] = 0;
    }
    // 은신처 옆 블록에 퓨즈가 하나는 있도록 보장
    const near = this.loot.filter((l) => l.near);
    if (near.length && !near.some((l) => l.item === 'fuse')) {
      const donor = this.loot.find((l) => !l.near && l.item === 'fuse');
      const tgt = rng.pick(near);
      if (donor) [donor.item, tgt.item] = [tgt.item, donor.item];
    }
    this.glintOn.needsUpdate = true;
    this.glintHint.needsUpdate = true;
  }

  // 돌려보낸 그림자가 찾아갈 집: 가장 가까운 집 현관 창가
  nearestHome(x, z) {
    let best = null;
    let bd = Infinity;
    for (const h of this.homes) {
      const d = (h.x - x) ** 2 + (h.z - z) ** 2;
      if (d < bd) { bd = d; best = h; }
    }
    return best;
  }

  // 촛불 단서를 둘 숨은 퓨즈: 단서가 가장 적게 놓인 구역을 먼저 고르고, 그 안에서 (x, z)에 가장 가까운 것.
  // 한곳에서만 버텨도 단서가 그 주변에 몰리지 않고 마을에 고르게 퍼진다(#28).
  hiddenFuseSpread(x, z) {
    const hints = {};
    for (const l of this.loot) if (l.hinted) hints[this.zoneAt(l.x, l.z)] = (hints[this.zoneAt(l.x, l.z)] ?? 0) + 1;
    let best = null;
    let bs = Infinity;
    for (const l of this.loot) {
      if (l.item !== 'fuse' || l.searched || l.hinted) continue;
      const score = (hints[this.zoneAt(l.x, l.z)] ?? 0) * 1e6 + (l.x - x) ** 2 + (l.z - z) ** 2;
      if (score < bs) { bs = score; best = l; }
    }
    return best;
  }

  hintLoot(loot) {
    const i = this.loot.indexOf(loot);
    if (i < 0) return;
    loot.hinted = true;
    this.glintHint.array[i] = 1;
    this.glintHint.needsUpdate = true;
  }

  get totalZones() {
    return Object.keys(this.zones).length;
  }

  get poweredZones() {
    return Object.values(this.zones).filter((z) => z.powered).length;
  }

  // ---------------------------------------------------------------- 배전
  // 은신처는 자체 발전기로 늘 켜져 있고 변전소 출력(capacity)을 쓰지 않는다. 나머지 구역은 배전함을 고친 뒤에도
  // 변전소 출력만큼만 동시에 켤 수 있다. 출력은 배전함을 셋 고칠 때마다 하나씩 오르고, 여덟 곳을 다 고치면
  // 변전소가 정상 출력으로 돌아와 마을 전체가 켜진다(승리).

  get repairedCount() {
    let n = 0;
    for (const z of Object.values(this.zones)) if (z.id !== 'H' && z.powered) n++;
    return n;
  }

  // 다 고치면 변전소가 제 출력을 되찾아 한도가 없어진다(승리 뒤 산책에서도 껐다 켤 수 있게).
  get capacity() {
    const r = this.repairedCount;
    return r >= this.totalZones - 1 ? r : 2 + Math.floor(r / 3);
  }

  get onCount() {
    let n = 0;
    for (const z of Object.values(this.zones)) if (z.id !== 'H' && z.powered && z.on) n++;
    return n;
  }

  get trippedCount() {
    let n = 0;
    for (const z of Object.values(this.zones)) if (z.powered && z.tripped) n++;
    return n;
  }

  // 배전함을 고친다. 출력이 남으면 바로 켜고, 모자라면 꺼 둔 채로 고쳐 둔다. { on }을 돌려준다.
  powerZone(id) {
    const z = this.zones[id];
    if (!z || z.powered) return null;
    z.on = false;
    z.powered = true;
    z.load = 0;
    z.tripped = false;
    z.on = this.onCount < this.capacity;
    if (z.on) z.pulse = 0;
    return { on: z.on };
  }

  // 마지막 배전함을 고치면 변전소가 정상 출력을 되찾아 출력 한도와 상관없이 모든 구역을 켠다.
  restoreAll() {
    for (const z of Object.values(this.zones)) {
      if (!z.powered) continue;
      if (!z.on || z.tripped) z.pulse = 0;
      z.on = true;
      z.tripped = false;
      z.load = 0;
    }
  }

  // 배전반 스위치. 켜려는데 출력이 모자라면 false.
  setSwitch(id, on) {
    const z = this.zones[id];
    if (!z || !z.powered || z.id === 'H') return false;
    if (on === z.on) return true;
    if (on && this.onCount >= this.capacity) return false;
    // 부하와 차단 상태는 그대로 둔다. 껐다 켜는 것으로 차단기를 원격으로 올리거나 부하를 비울 수 없게.
    z.on = on;
    if (on && !z.tripped) z.pulse = 0;
    return true;
  }

  // 빛 경계에 붙은 그늘이가 그 빛의 부하를 올린다. lit은 lightAt의 결과.
  addLoad(lit, amount) {
    const src = lit.L.extra ? lit.L : this.zones[lit.L.zone];
    if (!src || src.tripped) return;
    src.load += amount;
    if (src.load < 1) return;
    src.load = 0;
    if (lit.L.extra) {
      src.on = false;
      this.events.push({ type: 'truckTrip' });
    } else {
      src.tripped = true;
      this.events.push({ type: 'trip', zone: src.id });
    }
  }

  resetBreaker(id) {
    const z = this.zones[id];
    if (!z || !z.tripped) return false;
    z.tripped = false;
    z.load = 0.35; // 올리자마자 다시 내려가지 않게 조금 여유를 둔다
    if (z.on) z.pulse = 0;
    return true;
  }

  // 전압 출렁임: 그 구역 가로등이 DIP_WARN 동안 깜박인 뒤 DIP_DARK 동안 꺼졌다가 다시 켜진다(차단기·부하와는 따로).
  // 켜져 있는 구역에만 건다. 걸었으면 true.
  dip(id) {
    const z = this.zones[id];
    if (!z || !z.powered || !z.on || z.tripped || z.dip > 0) return false;
    z.dip = DIP_WARN + DIP_DARK;
    return true;
  }

  // 새벽: 내려간 차단기는 마을 관리 회로가 다시 올리고 부하도 비운다. 다시 올린 구역 수를 돌려준다.
  dawnReset() {
    let n = 0;
    for (const z of Object.values(this.zones)) {
      if (z.tripped) n++;
      z.tripped = false;
      z.load = 0;
    }
    this.truckLamp.load = 0;
    return n;
  }

  takeEvents() {
    if (!this.events.length) return null;
    const out = this.events.slice();
    this.events.length = 0;
    return out;
  }

  // 트럭 작업등 위치·상태를 매 프레임 넘겨받는다.
  setTruckLamp(x, z, on) {
    const L = this.truckLamp;
    L.x = x;
    L.z = z;
    if (on && !L.on) L.load = 0;
    L.on = on;
  }

  breakerOf(id) {
    return id === 'H' ? this.homeBreaker : this.fuseBoxes.find((f) => f.zone === id) ?? null;
  }

  // 블록 좌표로 구역을 찾는다(도로 위는 가장 가까운 블록). 마을 밖이면 null.
  zoneAt(x, z) {
    const col = Math.round(x / PITCH) + 2;
    const row = Math.round(z / PITCH) + 2;
    if (col < 0 || col > 4 || row < 0 || row > 4) return null;
    return ZONE_MAP[row][col];
  }

  // 플레이어 근처에서 켜져 있는(또는 차단된) 빛 가운데 가장 부하가 신경 쓰이는 것: HUD 부하 막대용.
  nearbyLoad(x, z, reach) {
    let best = null;
    const r2 = (LAMP_RADIUS + reach) ** 2;
    for (const L of this.lamps) {
      const zn = this.zones[L.zone];
      if (!zn.powered || !zn.on) continue;
      if ((L.x - x) ** 2 + (L.z - z) ** 2 > r2) continue;
      if (!best || zn.tripped || zn.load > best.load) best = zn;
      if (zn.tripped) break;
    }
    const T = this.truckLamp;
    if (T.on && (T.x - x) ** 2 + (T.z - z) ** 2 < (T.r + reach) ** 2 && (!best || (!best.tripped && T.load > best.load))) {
      return { name: tr('트럭 작업등'), load: T.load, tripped: false };
    }
    return best ? { name: best.name, load: best.load, tripped: best.tripped } : null;
  }

  markSearched(loot) {
    loot.searched = true;
    const i = this.loot.indexOf(loot);
    if (i >= 0) {
      this.glintOn.array[i] = 0;
      this.glintOn.needsUpdate = true;
    }
  }

  nearestDeadBox(x, z) {
    let best = null;
    let bd = Infinity;
    for (const f of this.fuseBoxes) {
      if (this.zones[f.zone].powered) continue;
      const d = Math.hypot(f.x - x, f.z - z);
      if (d < bd) { bd = d; best = f; }
    }
    return best ? { box: best, dist: bd } : null;
  }

  nearestInteractable(x, z, r) {
    let best = null;
    let bd = r * r;
    for (const l of this.loot) {
      if (l.searched) continue;
      const d = (l.x - x) ** 2 + (l.z - z) ** 2;
      if (d < bd) { bd = d; best = { kind: 'loot', ref: l }; }
    }
    for (const f of this.fuseBoxes) {
      const zn = this.zones[f.zone];
      if (zn.powered && !zn.tripped) continue;
      const d = (f.ix - x) ** 2 + (f.iz - z) ** 2;
      if (d < bd * 1.4) { bd = d; best = { kind: zn.powered ? 'breaker' : 'fuse', ref: f }; }
    }
    const hb = this.homeBreaker;
    if (hb && this.zones.H.tripped) {
      const d = (hb.ix - x) ** 2 + (hb.iz - z) ** 2;
      if (d < bd * 1.4) { bd = d; best = { kind: 'breaker', ref: hb }; }
    }
    return best;
  }

  heightAt(x, z) {
    const bx = Math.round(x / PITCH);
    const bz = Math.round(z / PITCH);
    if (Math.abs(bx) > 2 || Math.abs(bz) > 2) return 0.01;
    const lx = Math.abs(x - bx * PITCH);
    const lz = Math.abs(z - bz * PITCH);
    if (lx < 10 && lz < 10) return LOT_Y;
    if (lx < 12 && lz < 12) return 0.14;
    return 0.01;
  }

  // 원(플레이어) vs 정적 충돌체. p를 직접 밀어낸다.
  collide(p, r) {
    pushOut(this.colliders, p, r);
    p.x = Math.min(Math.max(p.x, -BOUND), BOUND);
    p.z = Math.min(Math.max(p.z, -BOUND), BOUND);
  }

  // 그늘이가 깨어날 수 있는 곳(마을 이동 한계 안)
  inBounds(x, z) {
    return Math.abs(x) <= BOUND && Math.abs(z) <= BOUND;
  }

  // a에서 b가 건물에 가려 보이지 않는가(손전등이 벽 너머를 태우지 않게)
  blocksSight(ax, az, bx, bz) {
    this._sight ??= sightBoxes(this.colliders);
    return segmentBlocked(this._sight, ax, az, bx, bz);
  }

  // 켜진 가로등(또는 트럭 작업등) 불빛 안인지. 안이면 빛의 중심·거리·안전 반경을 돌려준다.
  // 깜박임(glow)이 아니라 켜진 정도(level)로 판단해, 과부하로 깜박이는 동안 경계가 흔들리지 않게 한다.
  lightAt(x, z) {
    if (this.night < 0.3) return null;
    for (const L of this.lamps) {
      if (this.zones[L.zone].level < 0.5) continue;
      const dx = x - L.x;
      const dz = z - L.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < LAMP_RADIUS * LAMP_RADIUS) return { L, dx, dz, d: Math.sqrt(d2), r: LAMP_RADIUS };
    }
    const T = this.truckLamp;
    if (T.level >= 0.5) {
      const dx = x - T.x;
      const dz = z - T.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < T.r * T.r) return { L: T, dx, dz, d: Math.sqrt(d2), r: T.r };
    }
    return null;
  }

  // ---------------------------------------------------------------- 프레임 갱신

  update(dt, t, night, focus, pxPerUnit) {
    this.night = night;
    for (const z of Object.values(this.zones)) {
      if (z.dip > 0) z.dip = Math.max(0, z.dip - dt);
      const lit = z.powered && z.on && !z.tripped && !(z.dip > 0 && z.dip <= DIP_DARK);
      if (lit && z.level < 1) z.level = Math.min(1, z.level + dt / 1.8);
      else if (!lit && z.level > 0) z.level = Math.max(0, z.level - dt / (z.tripped ? 0.5 : 0.9));
      z.load = Math.max(0, z.load - dt * LOAD_DECAY);
      let flick = z.level > 0 && z.level < 1 ? (hash(Math.floor(t * 16) + z.seed) > 0.45 ? 1 : 0.12) : 1;
      // 과부하가 걸리면 부하가 클수록 자주 깜박인다(차단기가 내려가기 전 경고).
      if (lit && z.load > 0.5 && hash(Math.floor(t * 14) + z.seed * 3.1) < (z.load - 0.5) * 1.1) flick *= 0.3;
      if (z.dip > DIP_DARK && hash(Math.floor(t * 18) + z.seed * 5.3) > 0.5) flick *= 0.2; // 출렁임 직전의 깜박임
      z.glow = z.level * flick;
      if (z.mat) {
        z.mat.emissiveIntensity = 1.25 * night * z.glow;
        z.mat.userData.wave.value.z = z.pulse >= 0 ? z.pulse * WAVE : 1e4;
      }
      if (z.signMat) z.signMat.emissiveIntensity = 0.06 + 1.5 * night * z.glow;
      if (z.spark) {
        const on = z.pulse >= 0 && z.pulse < 3.2;
        z.spark.mesh.visible = on;
        if (on) {
          z.pulse += dt;
          z.spark.mat.uniforms.uT.value = z.pulse * WAVE;
          z.spark.mat.uniforms.uA.value = Math.min(1, z.pulse * 4) * Math.min(1, (3.2 - z.pulse) * 1.5);
        } else if (z.pulse >= 3.2) {
          z.pulse = -1;
        }
      }
    }
    const T = this.truckLamp;
    T.load = Math.max(0, T.load - dt * LOAD_DECAY);
    T.level = T.on ? Math.min(1, T.level + dt / 0.35) : Math.max(0, T.level - dt / 0.35);
    const tg = T.level * night * (T.load > 0.5 && hash(Math.floor(t * 14) + 91) < (T.load - 0.5) * 1.1 ? 0.3 : 1);
    T.glow = tg;
    // 빛판: 화면에 걸리는 빛만 모은다
    const F = this.field;
    F.begin(focus.x, focus.z);
    F.put(T.x, T.z, T.r, TRUCK_LIGHT, tg * 1.5, 1);

    for (let i = 0; i < this.lamps.length; i++) {
      const L = this.lamps[i];
      const zn = this.zones[L.zone];
      let g = zn.glow * night;
      // 불이 들어오는 순간: 배전함에서 가까운 등부터 차례로, 켜질 때 한 번 세게 튄다
      if (zn.pulse >= 0 && g > 0) {
        const s = zn.pulse - L.far / WAVE;
        g = s < 0 ? 0 : g * (1 + 1.6 * Math.exp(-s * 5));
      }
      const base = 0.45 * (1 - night) + 0.04;
      this.heads.setColorAt(i, _col.setRGB(base + g * 7.0, base + g * 5.4, base * 0.95 + g * 3.2));
      this.shafts.setColorAt(i, _col.copy(SODIUM).multiplyScalar(g * (0.8 + 0.5 * this.rain)));
      F.put(this.lamps[i].x, this.lamps[i].z, LAMP_RADIUS, SODIUM, g * 2.9, 1);
    }
    this.heads.instanceColor.needsUpdate = true;
    this.shafts.instanceColor.needsUpdate = true;
    for (const p of this.spills) F.put(p.x, p.z, p.r, SPILL, this.zones[p.zone].glow * night * p.k * 1.7);

    for (const s of this.signs) {
      let k = s.fire ? 1 : this.zones[s.zone].glow;
      if (s.fire) {
        k *= 0.78 + 0.22 * Math.sin(t * 11 + s.seed) * Math.sin(t * 7.3 + s.seed * 2);
      } else if (k > 0) {
        s.flick -= dt;
        if (s.flick < -2 - hash(Math.floor(t) + s.seed) * 6) s.flick = 0.25;
        if (s.flick > 0 && hash(Math.floor(t * 30) + s.seed) > 0.5) k *= 0.15;
      }
      s.level = k * (0.3 + 0.7 * night);
      s.mat.color.copy(s.color).multiplyScalar(0.22 + s.level * (s.fire ? 4.5 : 3.6));
      F.put(s.x, s.z, s.fire ? 6.5 : 3.2 + s.power * 0.14, s.color, s.level * (s.fire ? 2.6 : 0.5 + s.power * 0.06));
    }

    const blink = Math.sin(t * 5) > 0 ? 1 : 0.15;
    for (const fb of this.fuseBoxes) {
      const zn = this.zones[fb.zone];
      const on = zn.powered;
      // 상태등: 미복구 빨강 깜박임, 차단됨 주황 깜박임, 켜짐 초록, 꺼 둠 어두운 초록
      if (!on) fb.light.material.color.setRGB(3.0 * blink, 0.2 * blink, 0.15 * blink);
      else if (zn.tripped) fb.light.material.color.setRGB(3.2 * blink, 1.5 * blink, 0.1 * blink);
      else if (zn.on) fb.light.material.color.setRGB(0.3, 2.6, 0.5);
      else fb.light.material.color.setRGB(0.08, 0.5, 0.12);
      fb.beacon.visible = !on;
    }
    this.beaconMat.uniforms.uOpacity.value = (0.05 + 0.4 * night) * (0.75 + 0.25 * Math.sin(t * 2.2));

    this.glintMat.uniforms.uTime.value = t;
    this.glintMat.uniforms.uPx.value = pxPerUnit;
    this.glintMat.uniforms.uNight.value = night;

    for (const g of this.glows) F.put(g.x, g.z, g.r, g.color, g.k);
    this.glows.length = 0;

    // 비가 오면 곧 젖고, 그친 뒤에는 1분 남짓에 걸쳐 마른다. 밤이슬로 길은 늘 조금 젖어 있다.
    const target = Math.max(this.rain, 0.42 * night);
    this.wet += (target - this.wet) * (1 - Math.exp(-dt / (target > this.wet ? 5 : 40)));
    shared.uWet.value = this.wet;
    shared.uRain.value = this.rain;
    shared.uTime.value = t;

    this._updateLights(focus, night);
  }

  _updateLights(focus, night) {
    const act = this.active;
    act.length = 0;
    if (night > 0.02) {
      for (const c of this.cands) {
        if (c.kind === 2) {
          c.x = c.ref.x;
          c.z = c.ref.z;
        }
        const g = c.kind === 0 ? this.zones[c.ref.zone].glow * night * 16 : c.kind === 2 ? c.ref.glow * 18 : c.ref.level * c.ref.power;
        if (g < 0.05) continue;
        c.i = g;
        c.d = (c.x - focus.x) ** 2 + (c.z - focus.z) ** 2;
        act.push(c);
      }
      act.sort((a, b) => a.d - b.d);
    }
    for (let i = 0; i < this.pool.length; i++) {
      const pl = this.pool[i];
      const c = act[i];
      if (!c) {
        pl.intensity = 0;
        continue;
      }
      pl.position.set(c.x, c.y, c.z);
      pl.color.copy(c.color);
      pl.intensity = c.i;
    }
  }

  setWetness(w) {
    this.rain = w;
  }
}

const SPILL = new THREE.Color(1.0, 0.58, 0.26);
const WAVE = 26; // 점등이 배전함에서 퍼져 나가는 빠르기(m/s)
const TRUCK_LIGHT = new THREE.Color(1.0, 0.8, 0.55);

// 가로등 빛기둥: 위가 진하고 아래로 옅어지며, 옆으로 갈수록 사라진다.
function shaftMaterial() {
  return new THREE.ShaderMaterial({
    vertexShader: `varying float vH; varying float vE; varying vec3 vC;
      void main(){ vH = uv.y; vC = instanceColor;
        vec3 n = normalize(mat3(modelViewMatrix) * mat3(instanceMatrix) * normal);
        vE = abs(n.z);
        gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0); }`,
    fragmentShader: `varying float vH; varying float vE; varying vec3 vC;
      void main(){ float a = pow(max(vE, 0.0), 2.2) * (0.12 + 0.88 * vH * vH) * smoothstep(0.0, 0.25, vH); gl_FragColor = vec4(vC * a, 1.0); }`,
    transparent: true, depthWrite: false, side: THREE.BackSide, blending: THREE.AdditiveBlending,
  });
}
