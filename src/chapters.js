import * as THREE from 'three';
import { Builder, DRESS, Frame, geo } from './geometry.js';
import { waterMaterial } from './surface.js';
import { LAMP_RADIUS, makePoolTexture, pushOut, segmentBlocked, sightBoxes } from './world.js';
import { load, save, remove } from './storage.js';
import { LAKE, ISLAND, clueById } from './story.js';
import { CHAPTERS, OBJECTIVES, BEDS, NAMETAGS } from './script.js';
import { tr } from './i18n.js';

// 2~4장: 1장을 마친 뒤 이어지는 이야기. 마을과 겹치지 않는 두 무대(호수의 등대섬, 강 건너 옛 학교)를 짓고,
// 지금 무엇을 할 차례인지를 진행 상태(본 장면·주운 기록·아래 표시)에서 매번 다시 계산한다.
// 그래서 탭이 어디서 닫혀도 다시 열면 그 차례에서 이어진다. 대본은 script.js, 장면 재생·화면은 main·dialogue가 한다.

const KEY = 'lumen.chapters';
// 저장 형식: { v: 1, flags: [표시] }. 바꾸면 DECISIONS.md도 고친다. #58에서 표시만 늘었다(형식·버전 그대로,
// DECISIONS.md "2~4장 보강"). 표시 목록은 src/records.js CHAPTER_FLAGS와 같아야 한다.
const VERSION = 1;
// 장면·기록만으로는 알 수 없는 진행: 4장 예비등 둘, 목표 그림자 귀환 셋(장면보다 먼저 남긴다), 3장 사진 뒤집기,
// 2장 기름 두 곳·등잔 넷·첫 밤 당직(#58)
const FLAGS = new Set(['lampDoor', 'lampYard', 'home1', 'home2', 'home3', 'flip', 'oilCan', 'oilBottle', 'vigil', 'lampTower', 'lampSteps', 'lampHut', 'lampDock']);
const LANTERNS = ['lampTower', 'lampSteps', 'lampHut', 'lampDock'];
// 4장 운동장 가로등 셋(서·가운데·동). 배전반은 둘만 켠다. 꺼진 쪽으로 세 번째 그림자가 지나간다.
const LANE_NAMES = { west: tr('서쪽 골대 쪽'), mid: tr('구령대 앞'), east: tr('구호소 천막 쪽') };
const LANE_ORDER = ['east', 'mid', 'west'];
// 세 번째 그림자를 이만큼 본관 침상 가까이에서 흩어야 그 창으로 돌아간다(아니면 다시 모인다). 침상 자리에 선 사람의
// 손전등이 닿는 곳(FLASH_RANGE 13m)과 서쪽 길의 마지막 구간(13.7m에서 시작)을 다 덮어, 보이자마자 비춰도 난이도(빠르기)와
// 상관없이 통과한다. 10m였을 때는 느린 쉬움에서 늘 그 밖에서 흩어져 끝없이 다시 모였고 보통도 가끔 그랬다.
// 틀린 길(가운데 17.5m·동쪽 30m)은 그대로 걸러진다(tests/node/chapters.test.mjs).
export const BED_REACH = 14;
// 세 번째 그림자가 이 길로 오면 인정 거리 안까지 오는가(길의 마지막 점 = 그림자가 머무는 자리). 실패 안내에서 '기다렸다
// 비추기'(맞는 길)와 '본관까지 못 감'(틀린 길)을 가른다.
export const laneReachesBeds = (lane, mark) => {
  const end = lane[lane.length - 1];
  return Math.hypot(end.x - mark.x, end.z - mark.z) <= BED_REACH;
};

const WARM = new THREE.Color(1.0, 0.72, 0.42);
// 3·4장 무대(강 건너 옛 학교)의 원점. 마을 바닥(±150)과 호숫가 숲 밖이라 서로 보이지 않는다.
export const RIVER = { x: 300, z: 0 };
const REACH = 1.8;
const U = Math.SQRT1_2;
const clamp = (v, a, b) => Math.min(Math.max(v, a), b);

// 저장된 표시를 읽는다. 더 새 버전(v > 1)이 쓴 저장이면 newer: 읽지 않고, 덮어쓰지도 않는다
// (서비스 워커가 옛 코드를 띄운 탭에서 새 진행을 잃지 않게. lumen.run과 같은 규칙).
export function loadChapterFlags() {
  let raw = null;
  try {
    raw = JSON.parse(load(KEY));
  } catch {
    raw = null; // 손상된 기록은 처음부터
  }
  const flags = new Set();
  const newer = !!raw && typeof raw === 'object' && Number.isInteger(raw.v) && raw.v > VERSION;
  if (raw && typeof raw === 'object' && raw.v === VERSION && Array.isArray(raw.flags)) {
    for (const f of raw.flags) if (FLAGS.has(f)) flags.add(f);
  }
  return { flags, newer };
}

// ---------------------------------------------------------------- 무대

// 플레이어·그늘이가 쓰는 땅. World(마을)와 같은 이름의 함수(collide·heightAt·lightAt·addLoad·inBounds·nearestHome)를 갖춘다.
// 걸을 수 있는 곳은 원·직사각형(Frame 기준 지역 좌표)의 합집합이고, 그 밖으로 나가면 가장 가까운 곳으로 되돌린다.
class Stage {
  constructor(name, height) {
    this.name = name;
    this.height = height;
    this.areas = [];
    this.colliders = [];
    this.lamps = []; // 안전한 불빛 { x, z, r, on, level }
    this.homes = []; // 흩어진 그림자가 날아갈 창 { x, y, z }
    this.calm = []; // 그늘이가 깨어나지 않는 곳(건물 안) { x0, x1, z0, z1 }
    this.night = 0;
    this.spawnRange = [7, 12];
  }

  circle(x, z, r) {
    this.areas.push({ c: true, x, z, r });
  }

  rect(f, x0, x1, z0, z1) {
    this.areas.push({ f, x0, x1, z0, z1 });
  }

  heightAt(x, z) {
    return this.height(x, z);
  }

  _local(a, x, z) {
    const dx = x - a.f.x;
    const dz = z - a.f.z;
    return [dx * a.f.c - dz * a.f.s, dx * a.f.s + dz * a.f.c];
  }

  _in(a, x, z, m) {
    if (a.c) return (x - a.x) ** 2 + (z - a.z) ** 2 <= Math.max(0, a.r - m) ** 2;
    const [lx, lz] = this._local(a, x, z);
    return lx >= a.x0 + m && lx <= a.x1 - m && lz >= a.z0 + m && lz <= a.z1 - m;
  }

  _project(a, x, z, m) {
    if (a.c) {
      const dx = x - a.x;
      const dz = z - a.z;
      const d = Math.hypot(dx, dz) || 1e-6;
      const r = Math.max(0, a.r - m);
      return { x: a.x + (dx / d) * r, z: a.z + (dz / d) * r };
    }
    let [lx, lz] = this._local(a, x, z);
    lx = clamp(lx, a.x0 + m, a.x1 - m);
    lz = clamp(lz, a.z0 + m, a.z1 - m);
    return { x: a.f.px(lx, lz), z: a.f.pz(lx, lz) };
  }

  walkable(x, z, m = 0) {
    return this.areas.some((a) => this._in(a, x, z, m));
  }

  blocksSight(ax, az, bx, bz) {
    this._sight ??= sightBoxes(this.colliders);
    return segmentBlocked(this._sight, ax, az, bx, bz);
  }

  // 몸(반지름 r)이 영역들의 합집합 안에 있는가. 영역마다 따로 r만큼 줄여 보면, 두 영역이 2r보다 덜 겹치는
  // 이음매(빈터와 선착장 판자 등)에 넘을 수 없는 틈이 생긴다. 가운데와 둘레 여덟 점이 모두 어느 영역 안이면
  // 통과시킨다. 돌아간 영역 모서리에서 몸이 최대 r·(1 − cos 22.5°) ≈ 0.03만큼 삐져나갈 수 있다.
  _covered(x, z, r) {
    if (!this.walkable(x, z)) return false;
    for (let k = 0; k < 8; k++) {
      const a = (k * Math.PI) / 4;
      if (!this.walkable(x + Math.cos(a) * r, z + Math.sin(a) * r)) return false;
    }
    return true;
  }

  collide(p, r) {
    pushOut(this.colliders, p, r);
    if (this.walkable(p.x, p.z, r) || this._covered(p.x, p.z, r)) return;
    let best = null;
    let bd = Infinity;
    for (const a of this.areas) {
      const q = this._project(a, p.x, p.z, r);
      const d = (q.x - p.x) ** 2 + (q.z - p.z) ** 2;
      if (d < bd) {
        bd = d;
        best = q;
      }
    }
    if (best) {
      p.x = best.x;
      p.z = best.z;
    }
  }

  lightAt(x, z) {
    if (this.night < 0.3) return null;
    for (const L of this.lamps) {
      if (L.level < 0.5) continue;
      const dx = x - L.x;
      const dz = z - L.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < L.r * L.r) return { L, dx, dz, d: Math.sqrt(d2), r: L.r };
    }
    return null;
  }

  // 무대의 등은 차단기가 없다(그늘이가 몰려도 꺼지지 않는다). 2장 섬 등잔(oil)만 그늘이가 오래 몰리면 꺼진다(#58).
  addLoad(lit, amount) {
    const L = lit.L;
    if (!L.oil || !L.on) return;
    L.load += amount;
    if (L.load < 1) return;
    L.load = 0;
    L.on = false;
    L.out = true;
    this.onOut?.(L);
  }

  // 빛먹이가 찾아갈 등인가: 무대에서는 켜진 등잔만(고정등은 꺼지지 않으니 노리지 않는다).
  lampOn(L) {
    return !!L.oil && L.on && L.level >= 0.5;
  }

  inBounds(x, z) {
    if (!this.walkable(x, z, 0.6)) return false;
    if (this.calm.some((c) => x > c.x0 && x < c.x1 && z > c.z0 && z < c.z1)) return false;
    const p = { x, z };
    pushOut(this.colliders, p, 0.4);
    return Math.abs(p.x - x) + Math.abs(p.z - z) < 1e-6;
  }

  nearestHome(x, z) {
    let best = null;
    let bd = Infinity;
    for (const h of this.homes) {
      const d = (h.x - x) ** 2 + (h.z - z) ** 2;
      if (d < bd) {
        bd = d;
        best = h;
      }
    }
    return best;
  }
}

// ---------------------------------------------------------------- 사람

const SKIN = 0xefc8a6;
const LOOKS = {
  gran: { coat: 0x6e5a7e, pants: 0x4a4038, hair: 0xd8d4cc },
  pharm: { coat: 0xe8ece8, pants: 0x3a4658, hair: 0x2a2220 },
  owner: { coat: 0x8a3a32, pants: 0x3a3f44, hair: 0x3a3028 },
  jeong: { coat: 0x3f5a46, pants: 0x3a3f44, hair: 0x2a2220 },
  mom: { coat: 0xd9c8a8, pants: 0x5a5048, hair: 0x3a2a22 },
  patient: { coat: 0x8a8f96, pants: 0x4a4f56, hair: 0x8a8580 },
  n1: { coat: 0x5a7a96, pants: 0x3a3f44, hair: 0x2a2220 },
  n2: { coat: 0xb08a4a, pants: 0x4a4038, hair: 0x5a4030 },
  n3: { coat: 0x7a8a5a, pants: 0x3a4658, hair: 0x9a948a },
};

// 주인공과 비슷한 비율의 로우폴리 인물(발바닥이 원점, 정면 +z). pose: 'stand' | 'sit'(seat 높이에 걸터앉음)
// 누운 사람은 'stand'를 눕혀 쓴다(rotation.x = -π/2면 머리가 -z, 얼굴이 위).
function personGeo(look, pose = 'stand', seat = 0.45) {
  const b = new Builder();
  const { coat, pants, hair } = look;
  const boot = 0x3a2e28;
  const sit = pose === 'sit';
  const hip = sit ? seat + 0.06 : 0.62; // 옷자락 끝의 높이
  for (const s of [-1, 1]) {
    if (sit) {
      b.bev(s * 0.12, seat + 0.07, 0.2, 0.18, 0.18, 0.5, pants, 0, 0, 0, 0.07);
      b.add(geo.cyl(10, 0.56), s * 0.12, seat - 0.18, 0.4, 0.15, 0.44, 0.16, pants);
      b.bev(s * 0.12, Math.max(0.06, seat - 0.42), 0.45, 0.18, 0.13, 0.28, boot, 0, 0, 0, 0.05);
    } else {
      b.add(geo.cyl(10, 0.56), s * 0.12, 0.4, 0, 0.15, 0.54, 0.17, pants);
      b.bev(s * 0.12, 0.075, 0.035, 0.18, 0.14, 0.29, boot, 0, 0, 0, 0.055);
    }
  }
  // 웃옷: 아래로 퍼진 통에 둥근 어깨, 밝은 옷깃과 여밈
  b.add(geo.cyl(18, 0.34), 0, hip + 0.32, 0, 0.66, 0.66, 0.54, coat);
  b.add(geo.sphere(16, 10), 0, hip + 0.62, 0, 0.5, 0.34, 0.42, coat);
  b.add(geo.torus(0.13, 16), 0, hip + 0.76, 0.01, 0.62, 0.62, 0.9, shadeOf(coat, 0.72), 0, Math.PI / 2);
  b.bev(0, hip + 0.36, 0.215, 0.035, 0.5, 0.05, shadeOf(coat, 0.66), 0, -0.13, 0, 0.012);
  for (const s of [-1, 1]) {
    // 팔: 서 있으면 옆으로 늘어뜨리고, 앉으면 무릎 위에 손을 얹는다
    if (sit) {
      b.add(geo.cyl(10, 0.42), s * 0.27, hip + 0.44, 0.08, 0.17, 0.42, 0.18, coat, 0, -0.45, s * 0.1);
      b.add(geo.cyl(10, 0.42), s * 0.22, hip + 0.22, 0.26, 0.14, 0.26, 0.15, coat, 0, -1.25);
      b.add(geo.sphere(10, 8), s * 0.19, hip + 0.18, 0.4, 0.12, 0.11, 0.13, SKIN);
    } else {
      b.add(geo.cyl(10, 0.4), s * 0.3, hip + 0.38, 0, 0.17, 0.56, 0.19, coat, 0, 0, s * 0.16);
      b.add(geo.sphere(10, 8), s * 0.345, hip + 0.07, 0.01, 0.12, 0.14, 0.13, SKIN);
    }
  }
  // 머리: 얼굴, 눈, 귀, 뒤로 넘긴 머리카락
  const h = hip + 0.94;
  b.add(geo.sphere(18, 14), 0, h, 0.02, 0.44, 0.45, 0.43, SKIN);
  b.add(geo.sphere(18, 12), 0, h + 0.07, -0.045, 0.485, 0.41, 0.45, hair);
  b.add(geo.sphere(12, 8), 0, h + 0.16, 0.1, 0.36, 0.14, 0.24, hair, 0, 0.35);
  for (const s of [-1, 1]) {
    b.add(geo.sphere(8, 6), s * 0.075, h - 0.005, 0.226, 0.034, 0.052, 0.026, 0x1f1815);
    b.add(geo.sphere(8, 6), s * 0.222, h - 0.02, 0.01, 0.06, 0.1, 0.08, SKIN);
  }
  b.add(geo.sphere(8, 6), 0, h - 0.045, 0.238, 0.045, 0.04, 0.045, SKIN);
  return b.build();
}

// 같은 색의 짙은 톤
const shadeOf = (hex, k) => new THREE.Color(hex).multiplyScalar(k).getHex();

// ---------------------------------------------------------------- 장

export class Chapters {
  constructor(scene, world, story) {
    this.world = world;
    this.story = story;
    this.root = new THREE.Group();
    scene.add(this.root);
    ({ flags: this.flags, newer: this.locked } = loadChapterFlags());
    this.ch = 0; // 지금 하고 있는 장(2~4). 장 밖이면 0
    this.step = null;
    this.night = false; // 4장 마지막 밤이 시작됐는지(이번 실행 동안만)
    this.restDone = false; // 4장 첫 귀환 뒤 '다시 비추기'를 눌렀는지
    this.rowing = null;
    this.queued = new Set();
    this.timer = 0;
    this.wispBusy = false;
    this.knockAt = null;
    // 이번 실행 동안만 기억하는 것(#58): 3장 들고 있는 봉투, 2장 정시 무전, 4장 배전반에서 끈 가로등
    this.carry = null;
    this.calls = new Set();
    this.off = 'east';
    this.once = new Set();
    this.npcs = {};
    this.spots = [];
    this.links = null; // attach()로 받는 { api, shades, wisps }

    this.poolTex = makePoolTexture();
    this.headGeo = new THREE.SphereGeometry(0.22, 10, 6);
    this.poolGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    this.lake = this._buildLake();
    this.river = this._buildRiver();
    this.stage = null;
    this.end(); // 1장에서는 섬의 등·인물이 보이지 않는다(등대가 꺼진 섬에는 할머니의 등잔만 있다).
  }

  // main이 장면 재생·기록 읽기·안내를 맡긴다.
  attach(links) {
    this.links = links;
  }

  get api() {
    return this.links.api;
  }

  // ---------------------------------------------------------------- 진행 상태

  _save() {
    if (this.locked) return; // 더 새 버전이 쓴 저장은 남겨 둔다(이번 실행 동안만 기억)
    save(KEY, JSON.stringify({ v: VERSION, flags: [...this.flags] }));
  }

  flag(f) {
    return this.flags.has(f);
  }

  _setFlag(f) {
    if (this.flags.has(f)) return;
    this.flags.add(f);
    this._save();
  }

  // 수첩의 '이야기 처음부터'와 '2장부터 다시'
  // 수첩의 "이야기 처음부터"처럼 사용자가 직접 지울 때는 더 새 버전 저장이어도 지운다.
  wipe() {
    this.flags.clear();
    this.locked = false;
    remove(KEY);
  }

  get available() {
    return this.story.isSeen('finale');
  }

  // 끝 화면 앞의 마지막 장면. 0.23.0까지 방송에서 끝냈던 저장은 이어 가기로 「첫 제보 다음」을 본다.
  get done() {
    return this.story.isSeen('reports');
  }

  // 찾은 이름표 수(4장, 끝 화면)
  get nameTags() {
    return { found: NAMETAGS.filter((id) => this.story.isFound(id)).length, total: NAMETAGS.length };
  }

  // 처음 화면 단추에 쓸 다음 장: { ch, title, fresh(그 장을 아직 시작하지 않음) }. 1장을 마치지 않았거나 다 끝냈으면 null.
  nextInfo() {
    const d = this._derive(true);
    if (d.ch < 2 || d.ch > 4) return null;
    const first = { 2: 'ferry', 3: 'go', 4: 'roll' }[d.ch];
    return { ch: d.ch, title: CHAPTERS[d.ch - 1].title, fresh: d.step === first && !(d.ch === 2 && this.story.isSeen('ferry')) };
  }

  // 지금 할 차례. fresh면 이번 실행의 상태(진행 중인 장·밤)를 무시하고 저장된 진행만 본다.
  // #58에서 끼운 차례(등잔·첫 밤, 침상·둑길 밤, 세 번째 그림자)는 그 뒤 차례를 이미 지난 저장이면 건너뛴다.
  _derive(fresh = false) {
    const S = (id) => this.story.isSeen(id);
    const F = (id) => this.story.isFound(id);
    const G = (f) => this.flags.has(f);
    const ch = fresh ? 0 : this.ch;
    if (!S('finale')) return { ch: 0 };
    if (!S('bowls') || (ch === 2 && S('bowls'))) {
      if (S('bowls')) return { ch: 2, step: 'leave' };
      if (!S('ferry')) return { ch: 2, step: 'ferry' };
      if (!S('landing')) return { ch: 2, step: 'landing' };
      // 대타 뒤에는 등대 문 앞에서 첫 불을 넘기고(장마다 12장면 보강) 두 그릇
      if (S('relief')) return { ch: 2, step: S('switch') ? 'bowls' : 'tour' };
      if (!LANTERNS.every(G)) return { ch: 2, step: 'oil' };
      if (!S('rules')) return { ch: 2, step: 'rules' };
      if (!G('vigil')) return { ch: 2, step: 'vigil' };
      if (F('islandbook') && F('spare')) return { ch: 2, step: 'call' };
      return { ch: 2, step: 'search' };
    }
    if (!S('chair')) {
      if (!S('count')) return { ch: 3, step: 'go' };
      if (!G('flip') && !S('fivebeds')) return { ch: 3, step: BEDS.every(F) ? 'fivebeds' : 'beds' };
      if (!G('flip')) return { ch: 3, step: F('manifest') && F('tag') ? 'compare' : 'store' };
      if (!S('key')) return { ch: 3, step: 'key' };
      if (!S('knock')) return { ch: 3, step: 'knock' };
      if (!F('transfer')) return { ch: 3, step: S('stretchers') ? 'back' : 'levee' };
      return { ch: 3, step: 'annex' };
    }
    if (!S('reports')) {
      const night = !fresh && this.night;
      if (!S('roll')) return { ch: 4, step: 'roll' };
      if (!(G('lampDoor') && G('lampYard'))) return { ch: 4, step: 'lamps' };
      if (!G('home1')) return { ch: 4, step: night ? 'night1' : 'wait' };
      if (!S('firsthome')) return { ch: 4, step: 'firsthome' };
      if (!G('home2')) return { ch: 4, step: !fresh && this.restDone ? 'night2' : 'rest' };
      if (!S('secondhome')) return { ch: 4, step: 'secondhome' };
      if (!S('truth')) return { ch: 4, step: 'class' };
      // 장마다 12장면 보강: 세 사람 뒤 섬에서 온 정시 무전, 세 번째 그림자 뒤 아침 점호(그 뒤 차례를 지난 저장은 건너뛴다)
      if (!S('broadcast')) {
        if (!S('third')) return { ch: 4, step: S('island') ? 'third' : 'island' };
        if (!G('home3')) return { ch: 4, step: 'route' };
        return { ch: 4, step: S('rollcall') ? 'broadcast' : 'rollcall' };
      }
      return { ch: 4, step: 'reports' };
    }
    return { ch: 5 };
  }

  get objective() {
    return OBJECTIVES[{
      ferry: 'ferry', landing: 'ferry', oil: 'oil', rules: 'oil', vigil: 'vigil', search: 'search', call: 'call', tour: 'tour', bowls: 'call', leave: 'leave',
      go: 'go', beds: 'beds', fivebeds: 'beds', store: 'store', compare: 'store', key: 'store', knock: 'levee', levee: 'levee', back: 'back', annex: 'annex',
      roll: 'lamps', lamps: 'lamps', wait: 'wait', night1: 'night', firsthome: 'night', rest: 'rest', night2: 'night',
      secondhome: 'night', class: 'class', third: 'route', route: 'route', rollcall: 'broadcast', broadcast: 'broadcast', reports: 'broadcast',
    }[this.step]] ?? '';
  }

  get label() {
    return this.ch ? tr('{0}장 · {1}', [this.ch, CHAPTERS[this.ch - 1].title]) : '';
  }

  // 게임 시간이 흐르는 빠르기. 2장만 해가 지고, 3·4장은 이야기가 시각을 정한다.
  // 2장도 나룻배에 오르기 전(마을 선착장)에는 멈춘다: 첫 밤은 섬에서 맞는다(#33, 마을에 머물다 해가 지면
  // 갈 수 없는 섬의 돌계단으로 가라는 안내가 떴다).
  // 등잔을 채우는 동안은 멈춘다(#58: 다 채우면 「당직 수칙」이 해 질 녘으로 넘긴다). 첫 밤 당직은 조금 느리게 흘러
  // 정시 무전 사이에 등잔을 돌볼 틈이 있다(밤 약 2.5분).
  get timeScale() {
    if (this.ch !== 2 || ['ferry', 'landing', 'oil', 'rules'].includes(this.step)) return 0;
    return this.step === 'vigil' ? 0.6 : 1;
  }

  // 저절로 깨어나는 그늘이: 2장 밤, 3장 둑길 밤길, 4장 마지막 밤(목표 그림자를 쫓는 동안)
  spawning(night) {
    if (this.ch === 2) return night > 0.75;
    if (this.ch === 3) return this.step === 'levee' && night > 0.75;
    if (this.ch === 4) return ['night1', 'night2', 'route'].includes(this.step) && night > 0.75;
    return false;
  }

  get shadeCap() {
    return this.ch === 4 ? 2 : 3;
  }

  // ---------------------------------------------------------------- 시작

  // 지금 차례에 맞는 무대와 자리를 정한다. 플레이어·시각은 돌려준 값으로 main이 맞춘다.
  begin() {
    this.ch = 0;
    this.night = false;
    this.restDone = false;
    this.rowing = null;
    this.queued.clear();
    this.wispBusy = false;
    this.knockAt = null;
    this.timer = 0;
    this.carry = null;
    this.calls.clear();
    this.off = 'east';
    this.once.clear();
    for (const L of this.lanterns) {
      L.out = false;
      L.load = 0;
    }
    const d = this._derive(true);
    if (d.ch < 2 || d.ch > 4) return null;
    this.ch = d.ch;
    const play = [];
    let at;
    let hour;
    let rainy = false;
    let sub = null;
    if (d.ch === 2) {
      this.stage = this.lake;
      // 등잔을 채우는 동안은 시간이 멈춘 오후. 첫 밤 당직을 마친 뒤의 차례는 이튿날 아침에서 잇는다.
      hour = this.flags.has('vigil') ? 7.5 : 15.0;
      rainy = true;
      this.story.parkBoat();
      if (d.step === 'ferry') {
        at = this.villageStart;
        if (!this.story.isSeen('depart')) play.push('depart');
      } else {
        this._moorAtIsland();
        at = this.pierEnd;
        if (d.step === 'landing') play.push('landing');
        if (d.step === 'rules') play.push('rules');
        if (d.step === 'bowls') play.push('bowls');
        if (d.step === 'vigil') {
          // 첫 밤 당직을 다시: 해 질 녘 돌계단에서
          hour = 18.3;
          rainy = false;
          at = this.lakeRefs.stepsOut;
        }
      }
    } else {
      this.stage = this.river;
      this.story.parkBoat();
      hour = 10.5;
      if (d.ch === 3) {
        if (d.step === 'go') {
          at = this.river.start;
          if (!this.story.isSeen('riverside')) play.push('riverside');
        } else if (['beds', 'fivebeds', 'back', 'annex'].includes(d.step)) at = this.river.tentOut;
        else at = this.river.storeOut;
        if (d.step === 'fivebeds') play.push('fivebeds');
        if (d.step === 'key') play.push('key');
        if (d.step === 'knock') play.push('knock');
        // 문 밖의 아이 무전 뒤로는 그날 밤이다(#58: 둑길 밤길 → 반납 → 별관).
        if (['levee', 'back', 'annex'].includes(d.step)) {
          this.night = true;
          hour = 19.6;
        }
      } else {
        at = this.river.stepsOut;
        hour = 16.6;
        if (d.step === 'roll') {
          play.push('roll');
          sub = tr('이튿날 오후'); // 3장이 밤(보호자 자리)으로 끝난다
        }
        if (['firsthome', 'rest', 'secondhome', 'class', 'island', 'third', 'route'].includes(d.step)) {
          this.night = true;
          hour = 20.6;
        }
        if (d.step === 'firsthome') play.push('firsthome');
        if (d.step === 'secondhome') play.push('secondhome');
        if (d.step === 'island' || d.step === 'third') {
          at = this.river.classOut;
          play.push(d.step);
        }
        if (d.step === 'route') at = this.river.boardOut;
        if (['rollcall', 'broadcast', 'reports'].includes(d.step)) {
          at = d.step === 'rollcall' ? this.river.classOut : this.river.podiumOut;
          hour = 7.2;
        }
        if (d.step === 'rollcall' || d.step === 'reports') play.push(d.step);
      }
    }
    // 차례가 바뀔 때 트는 장면도 이어 하기에서는 제목 카드 뒤에 튼다(_refresh가 먼저 틀지 않게 줄 세워 둔다).
    const onStep = { call: 'tally', wait: 'watchman' }[d.step];
    if (onStep && !this.story.isSeen(onStep)) play.push(onStep);
    for (const id of play) this.queued.add(id);
    this._refresh();
    return { ch: d.ch, title: CHAPTERS[d.ch - 1].title, sub, x: at.x, z: at.z, facing: at.a ?? 0, hour, rainy, play };
  }

  // 장을 떠날 때(처음 화면, 끝 화면 뒤)
  end() {
    this.ch = 0;
    this.step = null;
    this.stage = null;
    this.rowing = null;
    this.night = false;
    this.story.parkBoat();
    for (const n of Object.values(this.npcs)) n.mesh.visible = false;
    this.workBoat.visible = false;
    for (const L of this.lake.lamps) {
      L.on = false;
      L.level = 0;
    }
    for (const c of this.oilCans) c.mesh.visible = false;
    this.radioMesh.visible = false;
    for (const t of this.river.nameTags) t.mesh.visible = false;
    for (const L of Object.values(this.river.laneLamps)) L.on = false;
  }

  // ---------------------------------------------------------------- 차례 맞추기

  _refresh() {
    if (!this.ch) return;
    const d = this._derive();
    this.step = d.step;
    this._dress();
    const api = this.links?.api;
    if (!api) return;
    // 진행만으로 정해지는 장면은 바로 튼다(이미 줄 섰으면 두 번 세우지 않는다).
    if (['landing', 'rules', 'bowls', 'fivebeds', 'key', 'roll', 'firsthome', 'secondhome', 'island', 'third', 'rollcall', 'reports'].includes(this.step)) this._play(this.step);
    // 차례가 바뀌면 바로 트는 장면(장마다 12장면 보강): 인계부·보관함을 다 본 뒤, 예비등 둘을 다 이은 뒤
    if (this.step === 'call') this._play('tally');
    if (this.step === 'wait') this._play('watchman');
    // 본관 침상에 첫 봉투를 제자리에 놓은 뒤(표찰을 닫으면). 다섯을 다 놓은 뒤에는 「다섯 자리」가 먼저라 틀지 않는다.
    if (this.step === 'beds' && BEDS.some((id) => this.story.isFound(id))) this._play('neighbors');
    if (this.step === 'tour' && this._first('tour')) api.toast(tr('할머니가 식당 주인을 데리고 등대 문 앞으로 갔다.'), 'story');
    if (this.step === 'annex' && this._first('annex')) api.toast(tr('할머니가 먼저 별관 쪽으로 걸어갔다.'), 'story');
    if (this.step === 'knock' && this.knockAt === null) {
      // 창고를 나서는 길에 걸려 오는 무전
      this.knockAt = 1;
      api.later(2.4, () => this._play('knock'));
    }
  }

  _play(id) {
    if (this.story.isSeen(id) || this.queued.has(id)) return;
    this.queued.add(id);
    this.api.queue(id);
  }

  // 장면이 끝났을 때(건너뛴 경우 포함). main의 playScene이 부른다.
  after(id) {
    this.queued.delete(id);
    if (!this.ch) return;
    const api = this.api;
    switch (id) {
      case 'ferry':
        this.rowing = null;
        this._moorAtIsland();
        api.place(this.pierEnd);
        break;
      case 'landing':
        api.later(0.8, () => api.toast(tr('등잔 넷을 채우자. 기름은 당직실 뒤 기름통과 나룻배 바닥에 있다.')));
        break;
      case 'rules':
        // 장면 첫 줄이 해 질 녘(18.3시)으로 넘겼다. 할머니는 돌계단에서 눈을 붙이고, 첫 밤 당직이 시작된다.
        this.timer = 12; // 첫 빛먹이까지
        api.later(0.8, () => api.toast(tr('해가 졌다. 등잔 넷을 새벽까지 지키자. 정시마다 돌계단 무전기로 부른다.'), 'warn'));
        break;
      case 'morning':
        api.later(0.8, () => api.toast(tr('인계부는 당직실 벽에, 예비 송수신기는 부두 보관함에 있다.')));
        break;
      case 'relief':
        api.toast(tr('식당 주인이 인계부에 이름을 적었다.'), 'story');
        api.later(2.6, () => api.toast(tr('식당 주인이 부두 등잔 밑 깡통에 접은 종이를 넣었다.'), 'story'));
        break;
      case 'bowls':
        api.later(0.8, () => api.toast(tr('섬을 떠날 때다. 부두의 나룻배로 가자.')));
        break;
      case 'farewell':
        // 섬을 떠났다. 3장으로.
        api.next();
        return;
      case 'count':
        api.later(0.8, () => api.toast(tr('짐 바구니는 구호소 탁자에 있다. 봉투를 하나씩 들고 침상으로 가자.')));
        break;
      case 'handback':
        // 반납을 마치면 약사의 인계 쪽지(다 읽고 닫으면 별관 차례)
        api.openDoc(clueById('transfer'));
        return;
      case 'fivebeds':
        api.later(0.8, () => api.toast(tr('약사에게 창고 열쇠를 받았다.'), 'good'));
        break;
      case 'knock':
        // 창고를 나서는 길의 무전 뒤로 해가 진다(#58). 둑길 가로등이 출렁인다.
        this.night = true;
        api.card(tr('그날 밤'));
        api.setHour(19.6);
        api.later(1.6, () => api.toast(tr('어느새 해가 졌다. 둑길 가로등이 웅웅거린다. 불빛을 따라 구호소로 돌아가자.'), 'warn'));
        break;
      case 'stretchers':
        this.links.shades.clear();
        break;
      case 'chair':
        // 이튿날 새벽, 문 밖에서 밤을 새운 할머니(「문 밖의 당직」). 차례는 다시 세지 않는다(4장 차례가 3장에서 틀지 않게).
        this._show('gran', null);
        this._show('granSit', this.river.granStepsSit, this.river.granStepsSit.a);
        this._play('outside');
        return;
      case 'outside':
        // 3장이 끝났다. 같은 무대에서 4장을 시작한다.
        api.next();
        return;
      case 'watchman':
        api.later(0.8, () => api.toast(tr('두 등이 켜지자 문가와 창가 의자 밑에 그림자가 생겼다. 두 사람의 몸 밑만 여전히 비어 있다.'), 'story'));
        break;
      case 'stairs':
        this._nightfall();
        return;
      case 'firsthome':
        api.later(0.6, () => api.toast(tr('약사가 물병을 들고 계단 아래에 서 있다.')));
        break;
      case 'water':
        this._rest();
        return;
      case 'truth':
        // 아직 밤이다. 이어서 「남은 창」(#58).
        this.links.shades.clear();
        break;
      case 'third':
        this.timer = 1.5;
        api.later(0.8, () => api.toast(tr('당직실 배전반으로 가자. 지금은 {0} 가로등이 꺼져 있다.', [LANE_NAMES[this.off]]), 'warn'));
        break;
      case 'reports':
        api.finish();
        return;
      default:
        break;
    }
    this._refresh();
  }

  // 기록을 다 읽었을 때(main의 openDoc이 부른다)
  docClosed() {
    this._refresh();
  }

  // ---------------------------------------------------------------- 상호작용

  // (x, z)에서 손이 닿는 가장 가까운 할 일. { label, dur, act } 또는 막힌 안내 { label, blocked: true }
  nearest(x, z) {
    let best = null;
    let bd = Infinity;
    for (const s of this.spots) {
      if (s.stage !== this.stage || !s.show()) continue;
      const d = Math.hypot(s.x - x, s.z - z);
      if (d < (s.reach ?? REACH) && d < bd) {
        bd = d;
        best = s;
      }
    }
    if (!best) return null;
    const label = typeof best.label === 'function' ? best.label() : best.label;
    const blocked = best.blocked?.() ?? null;
    return blocked ? { key: best, label: blocked, blocked: true } : { key: best, label, dur: best.dur ?? 0.6, act: () => best.act() };
  }

  // 화면 밖 푸른 화살표가 가리킬 곳
  // 지금 차례에 가야 할 곳들(화면 밖 화살표는 가장 가까운 하나, 지도는 전부)
  targetList() {
    let list = [];
    const st = this.step;
    const unread = (ids) => this.spots.filter((s) => ids.includes(s.clue) && !this.story.isFound(s.clue));
    if (st === 'ferry') list = [this.spot('boatVillage')];
    else if (st === 'oil') {
      // 기름이 있으면 아직 안 채운 등잔, 없으면 아직 안 주운 기름
      list = this.oilLeft > 0
        ? this.lanterns.filter((L) => !this.flag(L.id)).map((L) => this.spot(L.id))
        : ['oilCan', 'oilBottle'].filter((f) => !this.flag(f)).map((f) => this.spot(f));
    } else if (st === 'vigil') {
      const out = this.lanterns.filter((L) => L.out).map((L) => this.spot(L.id));
      list = this._callDue() ? [this.spot('radio')] : out;
    } else if (st === 'search') list = unread(['islandbook', 'spare']);
    else if (st === 'call') list = [this.spot('call')];
    else if (st === 'tour') list = [this.lakeRefs.towerMark];
    else if (st === 'leave') list = [this.spot('boatIsland')];
    else if (st === 'go') list = [this.river.tentMark];
    else if (st === 'beds') list = this.carry ? BEDS.filter((id) => !this.story.isFound(id)).map((id) => this.spot(id)) : [this.spot('basket')];
    else if (st === 'store') list = unread(['manifest', 'tag']);
    else if (st === 'compare') list = [this.spot('manifest')];
    else if (st === 'levee') list = [this.river.tentMark];
    else if (st === 'back') list = [this.spot('return')];
    else if (st === 'annex') list = [this.river.stepsMark];
    else if (st === 'lamps') list = ['lampDoor', 'lampYard'].filter((f) => !this.flag(f)).map((f) => this.spot(f));
    else if (st === 'wait') list = [this.spot('wait')];
    else if (st === 'rest') list = [this.spot('water')];
    else if (st === 'class') list = [this.spot('class')];
    else if (st === 'route') list = this.off === 'west' ? [this.river.bedsMark] : [this.spot('board')];
    else if (st === 'broadcast') list = [this.spot('podium')];
    return list.filter(Boolean);
  }

  target(x, z) {
    let best = null;
    let bd = Infinity;
    for (const s of this.targetList()) {
      if (!s) continue;
      const d = Math.hypot(s.x - x, s.z - z);
      if (d < bd) {
        bd = d;
        best = s;
      }
    }
    return best ? { x: best.x, z: best.z, top: best.top ?? 2.2, dist: bd } : null;
  }

  spot(id) {
    return this.spots.find((s) => s.id === id) ?? null;
  }

  _readClue(id) {
    const clue = clueById(id);
    if (!clue) return;
    const S = this.story;
    if (id === 'manifest' || id === 'tag') {
      const other = id === 'manifest' ? 'tag' : 'manifest';
      // 두 번째 것을 읽거나, 둘 다 읽고 아직 사진을 뒤집지 않았으면 17번을 나란히 맞춰 본다.
      if (!this.flag('flip') && S.isFound(other)) {
        this.api.compare(clueById('manifest'), clueById('tag'), () => {
          this._setFlag('flip');
        });
        return;
      }
    }
    this.api.openDoc(clue);
  }

  // 플레이 중 매 프레임(게임 시간): 다가가면 시작되는 장면, 2장 첫 밤의 빛먹이·정시 무전, 4장 목표 그림자
  update(dt, player) {
    if (!this.ch) return;
    const px = player.pos.x;
    const pz = player.pos.z;
    const R = this.river;
    const sh = this.links.shades;
    const near = (p, r) => Math.hypot(px - p.x, pz - p.z) < r;
    if (this.step === 'go' && near(R.tentMark, 8)) this._play('count');
    if (this.step === 'tour' && near(this.lakeRefs.towerMark, 3.2)) this._play('switch');
    if (this.step === 'annex' && near(R.stepsMark, 9) && !this.story.isSeen('doorstep') && !this.queued.has('doorstep')) {
      // 할머니가 먼저 와서 계단 앞에 서 있다(장면 첫 줄의 암전 동안 세운다).
      this._play('doorstep');
      this._dress();
    }
    if (this.step === 'annex' && near(R.stepsMark, 3.6)) this._play('chair');
    // 둑길 밤길의 절반(가운데 가로등)을 지나면 들것을 내려놓고 쉬어 간 자리를 본다.
    if (this.step === 'levee' && px > R.restLamp.x - 2) this._play('marks');
    if (this.step === 'levee' && near(R.tentMark, 7)) this._play('stretchers');
    if (this.step === 'beds' && near(R.bedsMark, 6) && this._first('beds')) {
      this.api.toast(tr('칸막이를 걷었다. 엄마가 아니었다. 이분들을 찾는 사람도 어딘가 있을 것이다.'), 'story');
    }
    if (this.step === 'vigil') {
      // 정시마다 한 번 알린다(21·0·3시). 빛먹이는 하나씩, 등잔이 켜져 있는 동안 깨어난다.
      const slot = this._slot();
      if (slot >= 0 && !this.calls.has(slot) && this._first(`call${slot}`)) this.api.toast(tr('정시다. 돌계단 무전기로 부르자.'), 'warn');
      // 새벽 세 시: 부르지 않아도 무전기가 저 혼자 지직거린다(「세 시의 잡음」).
      if (slot === 2) this._play('threeam');
      this.timer -= dt;
      if (this.stage.night > 0.75 && this.timer <= 0 && sh.count('eater') < 1 && this.lanterns.some((L) => L.on)) {
        if (sh.spawnKind(px, pz, this.stage, 'eater', 1.7)) {
          this.timer = 26;
          if (this._first('eater')) this.api.later(1.0, () => this.api.toast(tr('보랏빛 눈이 등잔 쪽으로 간다.'), 'warn'));
        } else this.timer = 2;
      }
    }
    const tag = { night1: 't1', night2: 't2', route: 't3' }[this.step];
    if (tag && !this.wispBusy && !sh.hasTarget(tag)) {
      this.timer -= dt;
      if (this.timer <= 0) {
        const t = { t1: R.target1, t2: R.target2, t3: R.target3 }[tag];
        const path = tag === 't3' ? R.lanes[this.off] : t.path;
        if (sh.spawnTarget(t.x, t.z, tag, { path, tough: 3.2, hold: tag === 't3' })) this.timer = 5;
      }
    }
  }

  // 이번 실행에서 처음이면 true(한 번만 띄울 안내)
  _first(key) {
    if (this.once.has(key)) return false;
    this.once.add(key);
    return true;
  }

  // 2장 정시 무전 차례: 21시 → 0, 0시 → 1, 3시 → 2. 그 사이 시각이면 -1
  _slot() {
    const h = this.links.api.hour();
    if (h >= 21) return 0;
    if (h < 3) return 1;
    if (h < 6) return 2;
    return -1;
  }

  _callDue() {
    const slot = this.step === 'vigil' ? this._slot() : -1;
    return slot >= 0 && !this.calls.has(slot);
  }

  // 2장 등잔에 쓸 남은 기름(기름통·기름병이 등잔 둘씩)
  get oilLeft() {
    const got = (this.flag('oilCan') ? 2 : 0) + (this.flag('oilBottle') ? 2 : 0);
    return got - LANTERNS.filter((f) => this.flag(f)).length;
  }

  // 흩어진 그늘이. 목표 그림자면 정해진 창으로 보내고 true(main이 따로 보내지 않는다).
  onReturned(p) {
    if (!this.ch || !p.tag) return false;
    const R = this.river;
    const { wisps, shades } = this.links;
    if (p.tag === 't3') {
      // 세 번째 그림자는 본관 침상 가까이에서 흩어야 그 창으로 돌아간다. 아니면 다시 모인다.
      if (Math.hypot(p.x - R.bedsMark.x, p.z - R.bedsMark.z) > BED_REACH) {
        this.timer = 5;
        // 맞는 길인데 마중 나가 일찍 비췄으면 어디까지 기다려야 하는지 알려 준다. 틀린 길이면 길을 다시 내야 하므로 기다리라고 하지 않는다.
        this.api.toast(laneReachesBeds(R.lanes[this.off], R.bedsMark)
          ? tr('빛이 본관까지 가지 못하고 흩어졌다. 그림자가 운동장 끝에 다시 모인다. 본관 처마 밑 병상 가까이 올 때까지 기다렸다 비추자.')
          : tr('빛이 본관까지 가지 못하고 흩어졌다. 그림자가 운동장 끝에 다시 모인다.'), 'warn');
        return true;
      }
      this._setFlag('home3');
      this.wispBusy = true;
      const win = R.bedWindow;
      this.api.sound('banish');
      wisps.spawn(p, { x: win.x, y: 2.2, z: win.z }, () => {
        this.wispBusy = false;
        if (this.ch !== 4) return;
        wisps.flash({ x: win.x, y: 1.6, z: win.z });
        this.api.sound('hint');
        this.api.toast(tr('빛이 본관 창으로 들어갔다.'), 'story');
        shades.clear();
        this._dress();
        this.api.later(2.2, () => this._morning());
      });
      return true;
    }
    const first = p.tag === 't1';
    this._setFlag(first ? 'home1' : 'home2');
    this.wispBusy = true;
    const bed = first ? R.doorBed : R.windowBed;
    this.api.sound('banish');
    wisps.spawn(p, { x: bed.x, y: 2.4, z: bed.z }, () => {
      this.wispBusy = false;
      if (this.ch !== 4) return;
      wisps.flash({ x: bed.x, y: 1.6, z: bed.z });
      this.api.sound('hint');
      this.api.toast(first ? tr('빛이 문가 쪽 창으로 들어갔다.') : tr('빛이 창가 쪽 창으로 들어갔다.'), 'story');
      shades.clear();
      this._refresh();
    });
    return true;
  }

  // 4장: 계단에서 밤을 기다린 뒤 마지막 밤이 시작된다(「계단에서」 다음, 이어 하기면 바로).
  _nightfall() {
    if (this.ch !== 4) return;
    this.night = true;
    this.timer = 2.5;
    this.api.card(tr('그날 밤'));
    this.api.setHour(20.6);
    this.api.place(this.river.stepsOut);
    this.api.later(1.2, () => this.api.toast(tr('운동장 끝에서 무언가 움직인다. 계단의 불빛 안에서 비추자.'), 'warn'));
    this._refresh();
  }

  // 4장: 약사에게 물을 받고 다시 비춘다(「열셋」 다음, 이어 하기면 바로).
  _rest() {
    if (this.ch !== 4) return;
    this.restDone = true;
    this.timer = 2.5;
    this.links.player.hp = Math.min(100, this.links.player.hp + 30);
    this.api.toast(tr('물을 마셨다. 운동장 끝을 다시 비춘다.'), 'good');
    this._refresh();
  }

  // 4장 마지막 밤이 끝나고 이튿날 아침(세 번째 그림자를 보낸 뒤)
  _morning() {
    if (this.ch !== 4) return;
    this.night = false;
    this.links.shades.clear();
    this.links.player.flashOn = false;
    this.api.card(tr('이튿날 아침'));
    this.api.setHour(7.2);
    this.api.place(this.river.classOut);
    this._refresh();
  }

  // 2장의 해질녘·밤·새벽 안내. 첫 밤 당직(vigil)은 새벽이 오면 끝난다.
  onTime(ev) {
    if (this.ch !== 2) return null;
    if (this.step === 'vigil') {
      if (ev === 'night') return [tr('그늘이가 섬으로 올라온다. 등잔에서 너무 멀어지지 말자.'), 'warn'];
      if (ev === 'dawn') {
        this._setFlag('vigil');
        this._refresh();
        this._play('morning'); // 할머니가 심지를 내리며 인계부를 보라고 한다
        return null;
      }
      return null;
    }
    if (ev === 'dusk') return [tr('해가 진다. 부두 돌계단의 고정등 아래로 가자.'), 'warn'];
    if (ev === 'night') return [tr('그늘이가 섬으로 올라온다.'), 'warn'];
    if (ev === 'dawn') return [tr('섬에 날이 밝는다.'), 'good'];
    return null;
  }

  // ---------------------------------------------------------------- 매 프레임 연출(모든 상태)

  tick(dt, t, night, player) {
    if (this.stage) this.stage.night = night;
    // 3장 둑길 밤길: 둑길 가로등이 차례로 깜박인 뒤 3초쯤 꺼진다(밤 사건 '전압 출렁임'과 같은 꼴, #58).
    const surge = this.ch === 3 && this.step === 'levee';
    this.river.leveeLamps.forEach((L, i) => {
      if (!surge) {
        L.on = true;
        return;
      }
      const ph = (t + i * 2.3) % 8.5;
      L.on = ph < 1.1 ? Math.sin(t * 38 + i) > 0 : ph >= 4.1;
      if (ph < 1.1 && this._first('surge')) this.api.toast(tr('가로등이 깜박인다. 꺼지기 전에 다음 불빛까지 가거나, 멈춰 서서 손전등을 켜 두자.'), 'warn');
    });
    for (const st of [this.lake, this.river]) {
      for (const L of st.lamps) {
        L.level += ((L.on ? 1 : 0) - L.level) * (1 - Math.exp(-dt * 3));
        const k = L.level;
        const g = k * (0.3 + 0.7 * night);
        L.headMat.color.setRGB(0.12 + g * 6.5, 0.12 + g * 5.0, 0.12 + g * 3.0);
        L.poolMat.opacity = k * night * 0.55;
        L.light.level = k * night;
      }
    }
    const glow = 0.2 + 0.8 * night;
    this.river.winMat.color.setRGB(1.0 * glow * 2.2, 0.78 * glow * 2.2, 0.48 * glow * 2.2);
    this.oilMat.color.setRGB((1.2 + 0.2 * Math.sin(t * 9)) * 2.4, 1.1, 0.35);
    // 2장 나룻배: 장면이 도는 동안 섬으로 저어 간다.
    if (this.rowing) {
      const r = this.rowing;
      r.t = Math.min(1, r.t + dt / r.dur);
      const e = r.t * r.t * (3 - 2 * r.t);
      const boat = this.story.boat;
      boat.position.set(r.from.x + (r.to.x - r.from.x) * e, Math.sin(t * 2.2) * 0.03, r.from.z + (r.to.z - r.from.z) * e);
      boat.rotation.set(Math.sin(t * 1.7) * 0.03, r.from.a, 0);
      player.pos.set(boat.position.x - Math.sin(r.from.a) * 0.4, 0.22, boat.position.z - Math.cos(r.from.a) * 0.4);
      player.model.rotation.y = r.from.a;
    }
  }

  // 카메라가 장면에서 바라볼 곳
  anchor(name) {
    const a = this.anchors[name];
    return a ? { x: a.x, z: a.z } : null;
  }

  // 가까이 있는 인물의 이름표 { text, x, y, z }
  labels(x, z, range = 9) {
    const out = [];
    for (const n of Object.values(this.npcs)) {
      if (!n.mesh.visible || !n.label) continue;
      const p = n.mesh.position;
      if (Math.hypot(p.x - x, p.z - z) > range) continue;
      out.push({ text: n.label, x: p.x, y: p.y + n.top, z: p.z });
    }
    return out;
  }

  // 4장 손전등 전지 보충
  get canRecharge() {
    return this.ch === 4 && this.night;
  }

  // ---------------------------------------------------------------- 인물 배치

  _npc(id, look, label, { pose = 'stand', seat = 0.45, lie = false } = {}) {
    const mesh = new THREE.Mesh(personGeo(LOOKS[look], pose, seat), this.world.staticMat);
    mesh.castShadow = !lie; // 잠든 사람에게는 그림자가 없다(그림자가 떨어져 나갔다)
    mesh.receiveShadow = true;
    mesh.visible = false;
    this.root.add(mesh);
    this.npcs[id] = { mesh, label, lie, top: pose === 'sit' ? seat + 1.5 : lie ? 0.6 : 2.05 };
    return this.npcs[id];
  }

  _show(id, at, a = 0) {
    const n = this.npcs[id];
    if (!at) {
      n.mesh.visible = false;
      return;
    }
    n.mesh.visible = true;
    n.mesh.position.set(at.x, at.y ?? this.stage?.heightAt(at.x, at.z) ?? 0, at.z);
    if (n.lie) n.mesh.rotation.set(-Math.PI / 2, 0, 0, 'YXZ');
    n.mesh.rotation.y = a;
  }

  // 진행에 맞춰 인물·배·등을 둔다.
  _dress() {
    for (const n of Object.values(this.npcs)) n.mesh.visible = false;
    const S = (id) => this.story.isSeen(id);
    const F = (id) => this.story.isFound(id);
    const G = (f) => this.flags.has(f);
    const L = this.lakeRefs;
    const R = this.river;
    this.workBoat.visible = this.ch === 2 && S('relief');
    for (const lamp of this.lake.lamps) lamp.on = this.ch === 2 && (!lamp.oil || (G(lamp.id) && !lamp.out));
    for (const c of this.oilCans) c.mesh.visible = this.ch === 2 && this.step !== 'ferry' && !G(c.id);
    this.radioMesh.visible = this.ch === 2 && (this.step === 'rules' || this.step === 'vigil');
    R.lampDoor.on = this.ch === 4 && G('lampDoor');
    R.lampYard.on = this.ch === 4 && G('lampYard');
    // 운동장 가로등 셋: 4장 세 번째 그림자 차례에만, 배전반에서 끈 하나를 빼고 켠다.
    for (const [k, lamp] of Object.entries(R.laneLamps)) lamp.on = this.ch === 4 && this.step === 'route' && this.off !== k;
    for (const t of R.nameTags) t.mesh.visible = this.ch === 4 && !F(t.id);
    R.chairShade.visible = this.ch === 4 && G('lampDoor') && G('lampYard');
    // 본관 처마 밑 침상 다섯(3·4장). 11번은 세 번째 그림자가 돌아가면 일어나 앉는다.
    const beds = this.ch === 3 || this.ch === 4;
    R.bedSpots.forEach((b, i) => {
      const up = this.ch === 4 && b.id === 'bed11' && G('home3');
      this._show(`bp${i}`, beds && !up ? b.lie : null, 0);
      if (b.id === 'bed11') this._show('bp11sit', up ? b.sit : null, 0);
    });
    if (this.ch === 2) {
      // 마을 선착장에서 배웅하는 식당 주인(「배웅」), 등대 문 앞에서 첫 불을 넘기는 두 사람(「둘이 정할 것」)
      if (this.step === 'ferry') this._show('owner', L.ownerDock, L.ownerDock.a);
      if (this.step === 'ferry' || this.step === 'landing') this._show('gran', L.granPier, L.granPier.a);
      else if (this.step === 'rules' || this.step === 'vigil') this._show('granSit', L.granSteps, L.granSteps.a);
      else if (this.step === 'tour') this._show('gran', L.towerGran, L.towerGran.a);
      else this._show('gran', L.granTable, L.granTable.a);
      if (this.step === 'tour') this._show('owner', L.towerOwner, L.towerOwner.a);
      else if (S('relief')) this._show('ownerSit', L.ownerSteps, L.ownerSteps.a);
    } else if (this.ch === 3) {
      const atBeds = this.step === 'beds' || this.step === 'fivebeds';
      this._show('pharm', atBeds ? R.pharmBeds : R.pharmTent, atBeds ? Math.PI : 0);
      // 별관 차례에는 할머니가 먼저 계단 앞에 와 있다(「문 앞에서」를 틀 때 세운다)
      if (this.step === 'annex' && (S('doorstep') || this.queued.has('doorstep'))) this._show('gran', R.granDoor, R.granDoor.a);
      else if (this.step === 'annex') this._show('gran', null);
      else this._show('gran', S('count') ? R.granTent : R.granStart, S('count') ? 0 : Math.PI / 2);
      this._show('patientTent', R.stretcher, 0);
      R.villagers.forEach((v, i) => this._show(`n${i + 1}`, v, 0));
      this._show('momLie', R.windowBedLie, 0);
    } else if (this.ch === 4) {
      this._show('pharm', R.pharmSteps, Math.PI / 2 + 0.4);
      this._show('granSit', R.granChair, -Math.PI / 2);
      this._show('jeongSit', R.jeongChair, -Math.PI / 2);
      if (G('home1')) this._show('patientSit', R.doorBedSit, 0);
      else this._show('patientLie', R.doorBedLie, 0);
      if (G('home2')) this._show('momSit', R.windowBedSit, 0);
      else this._show('momLie', R.windowBedLie, 0);
    }
  }

  _moorAtIsland() {
    const m = this.lakeRefs.mooring;
    this.story.boat.position.set(m.x, 0, m.z);
    this.story.boat.rotation.set(0, m.a, 0);
  }

  // 2장 등잔에 기름을 채운다. 앞의 셋은 밑 깡통에서 당직 일지 한 장이 나온다(다 읽고 닫으면 다음 차례를 센다).
  _fill(L) {
    this._setFlag(L.id);
    L.out = false;
    L.load = 0;
    this.api.sound('power');
    this.api.toast(tr('등잔에 불이 붙었다. ({0}/4)', [LANTERNS.filter((f) => this.flag(f)).length]), 'good');
    this._dress();
    const clue = L.clue ? clueById(L.clue) : null;
    if (clue) {
      this.api.later(0.9, () => {
        if (this.ch !== 2) return;
        this.api.toast(tr('등잔 밑 깡통에 접힌 종이가 있었다.'), 'story');
        this.api.openDoc(clue);
      });
    } else {
      this.api.later(0.9, () => this.ch === 2 && this.api.toast(tr('부두 등잔 밑 깡통은 비어 있었다.'), 'story'));
      this._refresh();
    }
  }

  // 첫 밤에 꺼진 등잔을 다시 붙인다(기름은 그대로 있다).
  _relight(L) {
    L.out = false;
    L.load = 0;
    this.api.sound('power');
    this.api.toast(tr('{0} 등잔을 다시 붙였다.', [L.where]), 'good');
    this._dress();
  }

  // 2장: 마을 선착장에서 배를 타고 섬으로(나루 장면이 도는 동안 저어 간다)
  _row() {
    const h = this.story.boatHome;
    const m = this.lakeRefs.mooring;
    this.rowing = { t: 0, dur: 9, from: { x: h.x, z: h.z, a: h.a }, to: { x: m.x, z: m.z } };
    this.links.player.flashOn = false;
    this._play('ferry');
  }

  // ---------------------------------------------------------------- 등

  _lamp(b, stage, x, z, on, y0 = 0) {
    b.add(geo.cyl(6), x, y0 + 1.7, z, 0.14, 3.4, 0.14, 0x3c4245);
    b.bev(x, y0 + 3.42, z + 0.25, 0.1, 0.08, 0.6, 0x3c4245);
    const headMat = new THREE.MeshBasicMaterial({ color: 0x222222 });
    const head = new THREE.Mesh(this.headGeo, headMat);
    head.position.set(x, y0 + 3.28, z + 0.52);
    head.scale.set(1, 0.6, 1);
    const poolMat = new THREE.MeshBasicMaterial({
      map: this.poolTex, color: new THREE.Color(1.0, 0.76, 0.46), blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, opacity: 0,
    });
    const pool = new THREE.Mesh(this.poolGeo, poolMat);
    pool.position.set(x, y0 + 0.07, z);
    pool.scale.set(LAMP_RADIUS * 2.3, 1, LAMP_RADIUS * 2.3);
    pool.renderOrder = 2;
    this.root.add(head, pool);
    const L = { x, z, r: LAMP_RADIUS, on, level: on ? 1 : 0, headMat, poolMat, light: { level: 0, power: 34 } };
    this.world.cands.push({ kind: 1, ref: L.light, x, y: y0 + 3.0, z: z + 0.4, color: WARM, i: 0, d: 0 });
    stage.lamps.push(L);
    stage.colliders.push({ t: 1, x, z, r: 0.16 });
    return L;
  }

  // 2장 섬 등잔(#58): 땅에 놓인 작은 석유등. 빛이 좁고(반경 3.4), 그늘이가 오래 몰리면 꺼진다(Stage.addLoad).
  _lantern(b, stage, x, z, y0, id) {
    b.add(geo.cyl(8), x, y0 + 0.06, z, 0.34, 0.12, 0.34, 0x6e543d);
    b.add(geo.cyl(8), x, y0 + 0.16, z, 0.26, 0.1, 0.26, 0xb08a4a);
    b.add(geo.cyl(8), x, y0 + 0.56, z, 0.18, 0.06, 0.18, 0xb08a4a);
    b.bev(x, y0 + 0.66, z, 0.03, 0.14, 0.2, 0x3c4245);
    const headMat = new THREE.MeshBasicMaterial({ color: 0x222222 });
    const head = new THREE.Mesh(this.headGeo, headMat);
    head.position.set(x, y0 + 0.36, z);
    head.scale.set(0.62, 0.95, 0.62);
    const poolMat = new THREE.MeshBasicMaterial({
      map: this.poolTex, color: new THREE.Color(1.0, 0.7, 0.38), blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, opacity: 0,
    });
    const pool = new THREE.Mesh(this.poolGeo, poolMat);
    pool.position.set(x, y0 + 0.07, z);
    pool.scale.set(3.4 * 2.3, 1, 3.4 * 2.3);
    pool.renderOrder = 2;
    this.root.add(head, pool);
    const L = { id, x, z, r: 3.4, on: false, level: 0, oil: true, out: false, load: 0, headMat, poolMat, light: { level: 0, power: 18 } };
    this.world.cands.push({ kind: 1, ref: L.light, x, y: y0 + 0.9, z, color: WARM, i: 0, d: 0 });
    stage.lamps.push(L);
    stage.colliders.push({ t: 1, x, z, r: 0.2 });
    return L;
  }

  // ---------------------------------------------------------------- 2장 무대: 마을 선착장과 등대섬

  _buildLake() {
    const story = this.story;
    // 높이: 섬 윗면, 섬 부두·마을 선착장 판자, 물가 모래
    const onPier = (f, x, z, z0, z1) => {
      const dx = x - f.x;
      const dz = z - f.z;
      const lz = dx * f.s + dz * f.c;
      return Math.abs(dx * f.c - dz * f.s) < 1.1 && lz > z0 && lz < z1;
    };
    const st = new Stage('lake', (x, z) => {
      if ((x - LAKE.x) ** 2 + (z - LAKE.z) ** 2 < (ISLAND.r + 0.6) ** 2) return ISLAND.top;
      if (onPier(story.islandPier, x, z, ISLAND.r, ISLAND.pier + 0.2) || onPier(story.dockPier, x, z, -1.4, 7.6)) return 0.48;
      return 0.02;
    });
    st.spawnRange = [6, 11];
    const b = new Builder().dress(DRESS);
    const pf = story.islandPier;
    const df = story.dockPier;
    const hf = story.hut;
    const R = ISLAND.r;
    // 걸을 수 있는 곳: 섬, 섬 부두, 마을 쪽 물가 빈터와 선착장
    st.circle(LAKE.x, LAKE.z, R);
    st.rect(pf, -0.95, 0.95, R - 1.2, ISLAND.pier - 0.1);
    st.rect(df, -5, 5, -7.5, -1.4);
    st.rect(df, -0.75, 0.75, -1.6, 7.3);
    // 등대·당직실·밥상·나무
    st.colliders.push({ t: 1, x: LAKE.x, z: LAKE.z, r: 1.75 });
    st.colliders.push({ t: 1, x: hf.x, z: hf.z, r: 1.95 });
    st.colliders.push({ t: 1, x: hf.px(0.75, 2.25), z: hf.pz(0.75, 2.25), r: 0.72 });
    for (const [hx, hz, r] of [[-2.6, -0.6, 0.6], [2.3, 0.6, 0.35], [-0.8, -2.4, 0.1], [1.2, -2.4, 0.1]]) st.colliders.push({ t: 1, x: hf.px(hx, hz), z: hf.pz(hx, hz), r });
    for (const [ox, oz] of [[-5.6, -4.4], [-3.2, -6.4], [-6.8, -1.2], [1.2, -7.0]]) st.colliders.push({ t: 1, x: LAKE.x + ox, z: LAKE.z + oz, r: 0.35 });
    st.calm.push({ x0: hf.x - 2.2, x1: hf.x + 2.2, z0: hf.z - 2.2, z1: hf.z + 2.2 });
    // 돌계단 위 고정등, 부두 보관함, 마을 선착장 등
    this._lamp(b, st, pf.px(1.25, R - 1.5), pf.pz(1.25, R - 1.5), true, ISLAND.top);
    this._lamp(b, st, df.px(-1.7, -2.6), df.pz(-1.7, -2.6), true);
    const bx = pf.px(-0.55, 12.4);
    const bz = pf.pz(-0.55, 12.4);
    pf.bev(b, -0.55, 0.78, 12.4, 0.8, 0.6, 0.55, 0x3f6a8a);
    pf.bev(b, -0.55, 1.1, 12.4, 0.84, 0.06, 0.6, 0x335874);
    pf.bev(b, -0.55, 0.82, 12.69, 0.3, 0.12, 0.02, 0xe8e2d0);
    st.colliders.push({ t: 1, x: bx, z: bz, r: 0.42 });
    // 섬 등잔 넷(#58): 등대 아래, 돌계단, 당직실 처마, 부두. 앞의 셋 밑 깡통에 당직 일지가 한 장씩 있다.
    const lan = (lx, lz, id, where, clue, y0 = ISLAND.top) => Object.assign(this._lantern(b, st, lx, lz, y0, id), { where, clue });
    this.lanterns = [
      lan(LAKE.x + 2.6, LAKE.z + 1.2, 'lampTower', tr('등대 아래'), 'page1926'),
      lan(pf.px(-1.1, R - 1.6), pf.pz(-1.1, R - 1.6), 'lampSteps', tr('돌계단'), 'page1979'),
      lan(hf.px(-1.95, 2.95), hf.pz(-1.95, 2.95), 'lampHut', tr('당직실 처마'), 'pagelast'),
      lan(pf.px(-0.62, R + 0.8), pf.pz(-0.62, R + 0.8), 'lampDock', tr('부두'), null, 0.48),
    ];
    st.onOut = (L) => {
      if (this.ch === 2) this.api.toast(tr('{0} 등잔이 꺼졌다. 다시 붙이자.', [L.where]), 'warn');
    };
    // 기름: 당직실 뒤 기름통, 나룻배 바닥의 기름병(2장에만 보인다), 첫 밤 당직의 돌계단 무전기
    const prop = (build) => {
      const pb = new Builder();
      build(pb);
      const m = new THREE.Mesh(pb.build(), this.world.staticMat);
      m.castShadow = true;
      m.visible = false;
      this.root.add(m);
      return m;
    };
    this.oilCans = [
      { id: 'oilCan', mesh: prop((pb) => {
        hf.bev(pb, 2.3, ISLAND.top + 0.26, -1.35, 0.36, 0.52, 0.22, 0xa8402f);
        hf.bev(pb, 2.3, ISLAND.top + 0.56, -1.35, 0.2, 0.08, 0.06, 0x3c4245);
      }) },
      { id: 'oilBottle', mesh: prop((pb) => {
        pf.add(pb, geo.cyl(8), 1.6, 0.32, 11.5, 0.16, 0.34, 0.16, 0x7a8a5a);
        pf.add(pb, geo.cyl(6), 1.6, 0.53, 11.5, 0.07, 0.1, 0.07, 0x3c4245);
      }) },
    ];
    st.colliders.push({ t: 1, x: hf.px(2.3, -1.35), z: hf.pz(2.3, -1.35), r: 0.26 });
    this.radioMesh = prop((pb) => {
      pf.bev(pb, -0.15, 0.56, R - 0.3, 0.34, 0.22, 0.18, 0x3a3f44);
      pf.add(pb, geo.cyl(6), -0.05, 0.8, R - 0.3, 0.03, 0.3, 0.03, 0x2a2a2a);
    });
    // 등대 문(부두 쪽). 「둘이 정할 것」에서 할머니가 연다.
    pf.bev(b, 0, ISLAND.top + 0.78, 1.56, 0.72, 1.56, 0.1, 0x4b3a32);
    pf.bev(b, 0.22, ISLAND.top + 0.82, 1.62, 0.06, 0.06, 0.04, 0xb08a4a);
    // 당직실 벽의 인계부
    hf.bev(b, -1.05, 1.55, 1.34, 0.62, 0.78, 0.05, 0x5d4a3a);
    hf.bev(b, -1.05, 1.55, 1.37, 0.5, 0.64, 0.02, 0xf2ecdc);
    hf.bev(b, -1.05, 1.98, 1.36, 0.08, 0.1, 0.04, 0xb8b2a4);
    // 작업배(교대 온 식당 주인이 타고 온 배)
    const wb = new Builder();
    wb.bev(0, 0.25, 0, 1.5, 0.5, 3.6, 0x3f6a8a);
    wb.bev(0, 0.32, 0, 1.3, 0.42, 3.3, 0x2b4a60);
    wb.bev(0, 0.42, 1.95, 1.0, 0.36, 0.5, 0x3f6a8a, 0, 0.3);
    wb.bev(0, 0.95, -0.6, 1.1, 0.9, 1.2, 0xe8e6de);
    wb.bev(0, 1.44, -0.6, 1.24, 0.08, 1.36, 0x5a6062);
    wb.bev(0, 1.05, -0.02, 0.8, 0.4, 0.04, 0x9fc4c8);
    this.workBoat = new THREE.Mesh(wb.build(), this.world.staticMat);
    this.workBoat.castShadow = true;
    this.workBoat.position.set(pf.px(-1.95, 12.0), 0, pf.pz(-1.95, 12.0));
    this.workBoat.rotation.y = pf.a + Math.PI;
    this.workBoat.visible = false;
    this.root.add(this.workBoat);

    const mesh = new THREE.Mesh(b.build(), this.world.staticMat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.root.add(mesh);

    // 흩어진 그림자는 물 건너 마을 쪽으로 날아간다.
    for (const an of [Math.PI / 4 - 0.5, Math.PI / 4, Math.PI / 4 + 0.5]) {
      st.homes.push({ x: LAKE.x + Math.cos(an) * (LAKE.r + 14), y: 2.2, z: LAKE.z + Math.sin(an) * (LAKE.r + 14) });
    }

    const at = (f, lx, lz, a = 0, y) => ({ x: f.px(lx, lz), z: f.pz(lx, lz), a: f.a + a, y });
    this.lakeRefs = {
      mooring: at(pf, 1.7, 11.8, Math.PI),
      granPier: at(pf, 0.7, R + 0.2, 0, ISLAND.top),
      granTable: at(hf, 2.0, 2.25, -Math.PI / 2, ISLAND.top),
      ownerSteps: at(pf, -0.75, R - 0.3, 0, 0.18),
      granSteps: at(pf, -0.75, R - 0.3, 0, 0.18), // 첫 밤 당직(식당 주인이 오기 전)
      stepsOut: at(pf, 0.3, R - 1.6, Math.PI),
      // 「배웅」: 마을 선착장 빈터에서 시작 자리를 보고 선 식당 주인(판자에는 오르지 않는다)
      ownerDock: at(df, -2.2, -3.6, Math.atan2(2.8, -1.2)),
      // 「둘이 정할 것」: 등대 문 앞의 할머니와 식당 주인(등대 아래 등잔과 겹치지 않게 서쪽으로)
      towerGran: at(pf, -0.5, 2.4, Math.PI, ISLAND.top),
      towerOwner: at(pf, -1.5, 3.1, Math.PI - 0.7, ISLAND.top),
      towerMark: { x: pf.px(0, 3.4), z: pf.pz(0, 3.4), top: 2.6 },
    };
    this.villageStart = at(df, 0.6, -4.8);
    this.pierEnd = at(pf, 0, ISLAND.pier - 0.8, Math.PI);
    this.anchors = {
      lake: { x: LAKE.x + 19.5 * U, z: LAKE.z + 19.5 * U },
      pier: at(pf, 0, R + 1.6),
      table: at(hf, 0.75, 2.6),
      stoneSteps: at(pf, -0.4, R - 0.6),
      towerDoor: at(pf, -0.4, 2.6),
    };

    this._npc('gran', 'gran', tr('할머니'));
    this._npc('owner', 'owner', tr('식당 주인'));
    this._npc('ownerSit', 'owner', tr('식당 주인'), { pose: 'sit', seat: 0.36 });

    const add = (s) => this.spots.push({ stage: st, ...s });
    add({ id: 'boatVillage', x: story.boatHome.x, z: story.boatHome.z, reach: 2.4, top: 1.2, show: () => this.step === 'ferry', label: tr('나룻배에 오르기'), dur: 0.8, act: () => this._row() });
    add({
      id: 'book', clue: 'islandbook', x: hf.px(-1.05, 2.35), z: hf.pz(-1.05, 2.35), top: 2.4, show: () => this.story.isUnlocked('islandbook'),
      label: () => tr('{0} · 인계부', [this.story.isFound('islandbook') ? tr('다시 읽기') : tr('읽기')]), act: () => this._readClue('islandbook'),
    });
    add({
      // 섬을 떠날 차례에는 숨긴다: 부두 끝에서 매어 둔 나룻배보다 보관함이 가까워 배에 오르기를 가로챈다(수첩에서 다시 볼 수 있다).
      id: 'spare', clue: 'spare', x: pf.px(0.25, 12.4), z: pf.pz(0.25, 12.4), top: 1.6, show: () => this.story.isUnlocked('spare') && this.step !== 'leave',
      label: () => (this.story.isFound('spare') ? tr('다시 읽기 · 예비 송수신기 종이띠') : tr('보관함 열기 · 예비 송수신기')), act: () => this._readClue('spare'),
    });
    add({ id: 'call', x: pf.px(0, R - 1.0), z: pf.pz(0, R - 1.0), top: 2.0, show: () => this.step === 'call', label: tr('예비 무전기로 다음 당직자 부르기'), dur: 1.0, act: () => this._play('relief') });
    // 2장 등잔·기름·정시 무전(#58)
    for (const L of this.lanterns) {
      add({
        id: L.id, x: L.x, z: L.z, top: 1.4,
        show: () => this.ch === 2 && ((this.step === 'oil' && !this.flag(L.id)) || (this.flag(L.id) && L.out)),
        label: () => (this.flag(L.id) ? tr('등잔 다시 붙이기 · {0}', [L.where]) : tr('등잔에 기름 채우기 · {0}', [L.where])),
        blocked: () => (!this.flag(L.id) && this.oilLeft <= 0 ? tr('기름이 없다 — 당직실 뒤 기름통이나 나룻배 바닥의 기름병을 가져오자') : null),
        dur: 1.0,
        act: () => (this.flag(L.id) ? this._relight(L) : this._fill(L)),
      });
    }
    const oil = (id, x, z, label, said) => add({
      id, x, z, top: 1.2, reach: 1.5, show: () => this.step === 'oil' && !this.flag(id), label, dur: 0.6,
      act: () => {
        this._setFlag(id);
        this.api.sound('pickup');
        this.api.toast(said, 'good');
        this._dress();
      },
    });
    oil('oilCan', hf.px(2.3, -0.75), hf.pz(2.3, -0.75), tr('기름통 들기 · 당직실 뒤'), tr('기름통을 들었다. 등잔 둘은 채울 수 있다.'));
    oil('oilBottle', pf.px(0.75, 11.6), pf.pz(0.75, 11.6), tr('기름병 꺼내기 · 나룻배 바닥'), tr('나룻배 바닥에서 기름병을 꺼냈다. 등잔 둘은 채울 수 있다.'));
    add({
      id: 'radio', x: pf.px(0.35, R - 0.5), z: pf.pz(0.35, R - 0.5), top: 1.4, reach: 1.6, show: () => this._callDue(),
      label: tr('정시 무전 · 여기는 등대섬. 들리는 분 있어요?'), dur: 1.0,
      act: () => {
        const slot = this._slot();
        this.calls.add(slot);
        this.api.sound('hint');
        // 자정 무전은 장면으로(「대답 없음」). 세 시에는 이미 저 혼자 지직거린 뒤다(「세 시의 잡음」).
        if (slot === 1 && !this.story.isSeen('midnight')) this._play('midnight');
        else this.api.toast(slot === 2 ? tr('다시 불렀다. 숫자를 세던 목소리는 다시 들리지 않았다.') : tr('대답 없음. 할머니처럼 적어 두었다.'), 'story');
      },
    });
    add({
      id: 'boatIsland', x: this.lakeRefs.mooring.x, z: this.lakeRefs.mooring.z, reach: 2.3, top: 1.2, show: () => this.step === 'leave', label: tr('나룻배로 마을에 돌아가기'), dur: 0.8,
      act: () => (this.story.isSeen('farewell') ? this.api.next() : this._play('farewell')),
    });
    return st;
  }

  // ---------------------------------------------------------------- 3·4장 무대: 강 건너 옛 학교

  _riverHeight(x, z) {
    if (x >= -10.4 && x <= 4.4 && z >= 5.6 && z <= 22.4) return 0.52; // 별관 교실 바닥
    if (z >= 12.3 && z <= 15.7 && x > 4.4 && x <= 6.5) return x < 5.1 ? 0.42 : x < 5.8 ? 0.28 : 0.14; // 교실 계단
    if (x >= -79.2 && x <= -76.8 && z < -29) return 0.48; // 나루 부두
    let h = 0;
    if (z >= -29.5 && z <= -19.5) {
      h = z < -27 ? (z + 29.5) / 2.5 : z <= -22 ? 1 : (-19.5 - z) / 2.5;
      h *= 0.7 * clamp(1 - (x - 32) / 8, 0, 1);
    }
    return 0.02 + h;
  }

  _buildRiver() {
    const st = new Stage('river', (x, z) => this._riverHeight(x - RIVER.x, z - RIVER.z));
    st.spawnRange = [8, 14];
    const b = new Builder().dress(DRESS);
    const f = new Frame(RIVER.x, RIVER.z, 0);
    // 손에 잡히는 크기의 상자는 모서리를 깎는다. 넓은 땅판은 맞닿은 데가 벌어지지 않게 그대로 둔다.
    const BOX = geo.box();
    const A = (g, lx, ly, lz, sx, sy, sz, c, ry = 0, rx = 0, rz = 0) => (g === BOX && Math.max(sx, sz) < 12 && Math.min(sx, sy, sz) > 0.03
      ? f.bev(b, lx, ly, lz, sx, sy, sz, c, ry, rx, rz) : f.add(b, g, lx, ly, lz, sx, sy, sz, c, ry, rx, rz));
    const box = (x0, x1, z0, z1) => st.colliders.push({ t: 0, x0: RIVER.x + x0, x1: RIVER.x + x1, z0: RIVER.z + z0, z1: RIVER.z + z1 });
    const circ = (x, z, r) => st.colliders.push({ t: 1, x: RIVER.x + x, z: RIVER.z + z, r });
    const P = (x, z, extra = {}) => ({ x: RIVER.x + x, z: RIVER.z + z, ...extra });
    const tree = (x, z, s = 1) => {
      A(geo.cyl(6), x, 0.9 * s, z, 0.3 * s, 1.8 * s, 0.3 * s, 0x6b4e3a);
      const k = Math.abs(Math.round(x * 3 + z));
      A(geo.blob(2, k % 5), x, 2.5 * s, z, 2.5 * s, 2.0 * s, 2.5 * s, 0x5f7a46, k);
      A(geo.blob(2, (k + 2) % 5), x + 0.7 * s, 2.0 * s, z + 0.4 * s, 1.6 * s, 1.3 * s, 1.6 * s, 0x5f7a46, k + 1);
      circ(x, z, 0.35 * s);
    };

    st.rect(f, -86, 70, -29.3, 40);
    st.rect(f, -79.1, -76.9, -35.8, -29);
    // 땅·강·둑길
    A(geo.box(), 0, -0.05, -10, 220, 0.1, 200, 0x7d8d5b);
    const water = new THREE.Mesh(
      new THREE.BoxGeometry(220, 0.04, 17),
      waterMaterial(),
    );
    water.position.set(RIVER.x, 0.03, RIVER.z - 38);
    water.receiveShadow = true;
    this.root.add(water);
    A(geo.box(), 0, 0.03, -30.1, 220, 0.04, 1.6, 0x8a7a5a);
    A(geo.box(), -27, 0.35, -24.5, 118, 0.7, 5, 0xa8946a);
    A(geo.box(), -23, 0.35, -28.25, 126, 0.12, 2.6, 0x86965c, 0, -0.273);
    A(geo.box(), -23, 0.35, -20.75, 126, 0.12, 2.6, 0x86965c, 0, 0.273);
    A(geo.box(), 36, 0.35, -24.5, 8.05, 0.12, 5, 0xa8946a, 0, 0, -0.0873);
    // 강 건너 마을(흩어진 그림자가 돌아가는 집)
    const winB = new Builder();
    [-70, -48, -26, -4, 18, 40].forEach((hx, i) => {
      const col = [0xe2d6bd, 0xd9cfbf, 0xc9b9a0][i % 3];
      A(geo.box(), hx, 1.3, -55, 5, 2.6, 4, col);
      A(geo.gable(), hx, 3.1, -55, 4.2, 1.0, 5.4, [0x6d4e42, 0x5a6a7a, 0x8a3a32][i % 3], Math.PI / 2);
      winB.bev(RIVER.x + hx + 1.1, 1.5, RIVER.z - 52.98, 0.9, 0.8, 0.04, 0xffffff);
      st.homes.push({ x: RIVER.x + hx + 1.1, y: 1.6, z: RIVER.z - 52.6 });
      tree(hx + 3.6, -58, 0.9);
    });
    // 나루: 부두, 매어 둔 나룻배, 푯말
    A(geo.box(), -78, 0.42, -32.5, 2.2, 0.12, 7, 0x8f6c4e);
    for (let k = -35.5; k < -29.5; k += 1) A(geo.box(), -78, 0.49, k, 2.22, 0.02, 0.06, 0x6e543d);
    for (const sx of [-79, -77]) for (const pz of [-35.8, -32.5, -29.6]) A(geo.cyl(6), sx, 0.3, pz, 0.16, 1.0, 0.16, 0x5a4232);
    A(geo.box(), -80.3, 0.2, -33.5, 1.05, 0.38, 2.6, 0x7a4f36);
    A(geo.box(), -80.3, 0.27, -33.5, 0.85, 0.3, 2.3, 0x4f3627);
    A(geo.box(), -74.6, 1.0 + 0.7, -22.2, 0.12, 2.0, 0.12, 0x5d4a3a);
    A(geo.box(), -74.6, 2.4 + 0.7, -22.1, 1.3, 0.5, 0.08, 0xe9e2cc);
    // 물에 잠긴 옛길(통행 금지)
    A(geo.box(), -40, 0.01, -9, 92, 0.02, 6, 0x5a6062);
    for (const [px, pz, sx, sz] of [[-60, -9, 9, 4.6], [-44, -8.4, 12, 5], [-26, -9.4, 7, 4], [-12, -8.8, 10, 4.8]]) A(geo.box(), px, 0.025, pz, sx, 0.02, sz, 0x4a6a72);
    for (const bz of [-11, -7]) A(geo.box(), -68, 0.5, bz, 0.12, 1.0, 0.12, 0x3a3f44);
    for (const [k, c] of [[0, 0xd8d4c8], [1, 0xc8372d], [2, 0xd8d4c8], [3, 0xc8372d]]) A(geo.box(), -68, 0.85, -10.25 + k * 0.85, 0.08, 0.22, 0.84, c);
    box(-68.2, -67.8, -11.2, -6.8);
    // 둑길 가로등(3장 둑길 밤길에 출렁인다, #58)
    const leveeLamps = [-62, -34, -6, 22].map((lx) => this._lamp(b, st, RIVER.x + lx, RIVER.z - 20.6, true));
    this._lamp(b, st, RIVER.x - 72.6, RIVER.z - 21.0, true, 0.5);
    for (const tx of [-56, -18, 8]) tree(tx, -16.5, 1.1);

    // 둑길 창고: 문(동쪽)·벽의 명부·바깥 선반의 소지품 봉투
    A(geo.box(), -40, 1.4, -15, 7, 2.8, 4.5, 0xb8b2a4);
    A(geo.box(), -40, 2.95, -15, 7.6, 0.12, 5.2, 0x5a7a96, 0, 0.12);
    A(geo.box(), -36.47, 1.0, -15.4, 0.05, 2.0, 1.4, 0x2f2a26);
    A(geo.box(), -35.9, 2.3, -15.2, 1.2, 0.08, 4.2, 0x5a7a96, 0, 0, -0.2);
    A(geo.box(), -36.42, 1.55, -13.5, 0.05, 0.78, 0.62, 0x5d4a3a);
    A(geo.box(), -36.39, 1.55, -13.5, 0.02, 0.64, 0.5, 0xf2ecdc);
    for (const sy of [0.45, 0.95]) A(geo.box(), -35.9, sy, -16.8, 0.5, 0.06, 1.0, 0x8a6a48);
    for (const sz of [-17.25, -16.35]) A(geo.box(), -35.9, 0.55, sz, 0.5, 1.1, 0.06, 0x6e543d);
    A(geo.box(), -35.9, 1.1, -16.9, 0.32, 0.22, 0.4, 0xc9a86a);
    A(geo.box(), -35.85, 0.6, -16.6, 0.3, 0.24, 0.3, 0xb08a4a);
    box(-43.5, -36.5, -17.25, -12.75);
    circ(-35.9, -16.8, 0.5);

    // 옛 학교 본관(2층). 아래층 동쪽은 구호소로 쓰여 밤에도 불이 켜져 있다.
    A(geo.box(), 31, 3.3, -15, 38, 6.6, 8, 0xd9cfbf);
    A(geo.box(), 31, 0.45, -10.96, 38.1, 0.9, 0.1, 0x9a8f80);
    A(geo.box(), 31, 6.75, -15, 38.4, 0.3, 8.4, 0x9a8f80);
    for (let fl = 0; fl < 2; fl++) {
      for (let i = 0; i < 12; i++) {
        const wx = 13.8 + i * 3.1;
        if (fl === 0 && Math.abs(wx - 31) < 2) continue;
        if (fl === 0 && i >= 7) winB.bev(RIVER.x + wx, 1.9 + fl * 3.0, RIVER.z - 10.93, 1.5, 1.1, 0.04, 0xffffff);
        else A(geo.box(), wx, 1.9 + fl * 3.0, -10.95, 1.5, 1.1, 0.04, 0x6d8a92);
      }
    }
    A(geo.box(), 31, 1.2, -10.95, 2.4, 2.4, 0.06, 0x3a3532);
    A(geo.box(), 31, 2.6, -10.2, 3.2, 0.12, 1.6, 0x5a6062);
    box(12, 50, -19, -11);
    this._lamp(b, st, RIVER.x + 33.4, RIVER.z - 9.6, true);
    // 본관 서쪽 처마 밑 병상(#58): 도시에서 온 환자 다섯의 침상(왼쪽부터 11·3·20·8·14번), 칸막이, 처마
    A(geo.box(), 17.6, 2.7, -10.25, 9.4, 0.1, 1.6, 0x5a6a7a, 0, 0.12);
    const bedXs = [14.2, 15.9, 17.6, 19.3, 21.0];
    const bedIds = ['bed11', 'bed3', 'bed20', 'bed8', 'bed14'];
    for (const bx of bedXs) {
      A(geo.box(), bx, 0.45, -9.4, 1.0, 0.08, 2.0, 0x8a9096);
      A(geo.box(), bx, 0.55, -9.4, 0.92, 0.16, 1.9, 0xe9e6dc);
      A(geo.box(), bx, 0.68, -10.05, 0.6, 0.1, 0.36, 0xf2f0ea);
      for (const [lx, lz] of [[-0.45, -0.95], [0.45, -0.95], [-0.45, 0.95], [0.45, 0.95]]) A(geo.box(), bx + lx, 0.2, -9.4 + lz, 0.06, 0.4, 0.06, 0x6e747a);
      A(geo.box(), bx, 0.9, -8.42, 0.34, 0.22, 0.03, 0xf2ecdc); // 표찰
    }
    for (const cx of [15.05, 16.75, 18.45, 20.15]) A(geo.box(), cx, 0.85, -9.7, 0.04, 1.5, 1.4, 0xc9d4d8);
    box(13.6, 21.6, -11, -8.35);
    // 구호소 탁자의 짐 바구니(봉투 다섯)와 약사의 이송 수첩
    A(geo.box(), 46.0, 0.96, -6.3, 0.56, 0.24, 0.4, 0x9a7a4a);
    for (const [ox, c] of [[-0.14, 0xc9a86a], [0.0, 0xb08a4a], [0.14, 0xd8c8a0]]) A(geo.box(), 46.0 + ox, 1.12, -6.3, 0.1, 0.16, 0.3, c);
    A(geo.box(), 44.95, 0.85, -6.15, 0.3, 0.02, 0.4, 0xf2ecdc);
    // 본관 신발장(이름표 하나가 위에 있다)
    A(geo.box(), 28.6, 0.5, -10.7, 1.4, 1.0, 0.45, 0x8a6a48);
    for (const sy of [0.3, 0.62]) A(geo.box(), 28.6, sy, -10.47, 1.3, 0.04, 0.02, 0x5d4a3a);
    box(27.9, 29.3, -10.95, -10.45);
    // 4장 운동장 가로등 셋(배전반이 둘만 켠다)과 당직실 서쪽 벽의 작은 배전반
    const laneLamps = {
      west: this._lamp(b, st, RIVER.x + 12.4, RIVER.z + 3.0, false),
      mid: this._lamp(b, st, RIVER.x + 30.5, RIVER.z + 4.4, false),
      east: this._lamp(b, st, RIVER.x + 46.2, RIVER.z + 3.6, false),
    };
    A(geo.box(), 60.92, 1.4, 2.6, 0.12, 0.8, 0.6, 0x5a6062);
    A(geo.box(), 60.85, 1.5, 2.6, 0.02, 0.5, 0.44, 0x2f3437);
    A(geo.box(), 67.5, 0.25, 1.6, 0.5, 0.5, 0.5, 0x8a6a48);
    circ(67.5, 1.6, 0.35);

    // 구호소 천막: 들것 둘(하나는 비었다), 신발 열한 켤레, 탁자의 무전기와 등, 깨어난 이웃의 걸상
    A(geo.box(), 42, 2.7, -5, 9, 0.1, 5, 0xeef0ec);
    A(geo.gable(), 42, 3.15, -5, 5.2, 0.8, 9.2, 0xe6e8e4, Math.PI / 2);
    for (const px of [37.6, 42, 46.4]) for (const pz of [-7.4, -2.6]) {
      A(geo.cyl(6), px, 1.35, pz, 0.1, 2.7, 0.1, 0x8a9096);
      circ(px, pz, 0.12);
    }
    for (const [sx, c] of [[39.4, 0x6f7a5a], [41.6, 0x6f7a5a]]) {
      A(geo.box(), sx, 0.35, -5.6, 0.72, 0.06, 2.0, c);
      for (const lz of [-6.5, -4.7]) A(geo.box(), sx, 0.18, lz, 0.72, 0.36, 0.06, 0x5a5f64);
      box(sx - 0.4, sx + 0.4, -6.65, -4.55);
    }
    const shoeCols = [0x3a3f44, 0x8a3a32, 0x5a4a3a, 0xe9e6dc, 0x3f5a7a, 0x6b4e3a, 0x2a2a2a, 0xb08a4a, 0x5a6a4a, 0x7a5a8a, 0x4a3a2a];
    for (let i = 0; i < 11; i++) {
      const sx = 37.9 + i * 0.62;
      for (const o of [-0.08, 0.08]) A(geo.box(), sx + o, 0.06, -3.55, 0.11, 0.08, 0.26, shoeCols[i]);
    }
    A(geo.box(), 45.6, 0.8, -6.4, 1.6, 0.06, 0.8, 0x9a6e4c);
    for (const [tx, tz] of [[-0.7, -0.3], [0.7, -0.3], [-0.7, 0.3], [0.7, 0.3]]) A(geo.box(), 45.6 + tx, 0.4, -6.4 + tz, 0.06, 0.8, 0.06, 0x6e543d);
    A(geo.box(), 45.2, 0.98, -6.4, 0.34, 0.3, 0.18, 0x3a3f44);
    A(geo.box(), 45.2, 1.2, -6.4, 0.03, 0.3, 0.03, 0x2a2a2a);
    box(44.7, 46.5, -6.85, -5.95);
    A(geo.box(), 45, 0.42, -7.9, 3.8, 0.08, 0.5, 0x8a6a48);
    for (const lx of [43.4, 46.6]) A(geo.box(), lx, 0.2, -7.9, 0.08, 0.4, 0.4, 0x6e543d);
    box(43, 47, -8.2, -7.6);
    this._lamp(b, st, RIVER.x + 36.6, RIVER.z - 2.2, true);

    // 구령대(방송대): 확성기 기둥 둘, 송신기 놓인 책상
    A(geo.box(), 26, 0.5, -2.2, 6.4, 1.0, 3.0, 0xbdb6a6);
    for (let k = 0; k < 2; k++) A(geo.box(), 26, 0.17 + k * 0.33, -0.45 + (1 - k) * 0.35, 3.2, 0.34 + k * 0.33, 0.36, 0xc9c2b2);
    for (const px of [22.6, 29.4]) {
      A(geo.cyl(6), px, 2.25, -3.3, 0.14, 4.5, 0.14, 0x5a6062);
      A(geo.cone(8), px, 4.3, -3.0, 0.5, 0.7, 0.5, 0xd8d4c8, 0, Math.PI / 2 - 0.25);
    }
    A(geo.box(), 26, 1.4, -2.6, 1.4, 0.8, 0.6, 0x6e543d);
    A(geo.box(), 25.8, 1.92, -2.6, 0.4, 0.24, 0.26, 0x3a3f44);
    A(geo.cyl(6), 26.4, 2.1, -2.5, 0.04, 0.6, 0.04, 0x2a2a2a);
    box(22.8, 29.2, -3.7, -0.7);
    circ(22.6, -3.3, 0.18);
    circ(29.4, -3.3, 0.18);

    // 운동장: 흙바닥, 흰 선, 골대 둘
    A(geo.box(), 34, 0.012, 19, 52, 0.02, 34, 0xb89a6e);
    for (const [cx, cz, sx, sz] of [[34, 3.2, 48, 0.12], [34, 34.8, 48, 0.12], [10.1, 19, 0.12, 31.6], [57.9, 19, 0.12, 31.6], [34, 19, 0.12, 31.6]]) A(geo.box(), cx, 0.028, cz, sx, 0.012, sz, 0xe9e6dc);
    for (const gx of [12, 56]) {
      for (const gz of [16, 21]) {
        A(geo.cyl(6), gx, 1.2, gz, 0.12, 2.4, 0.12, 0xe9e6dc);
        circ(gx, gz, 0.14);
      }
      A(geo.box(), gx, 2.4, 18.5, 0.12, 0.12, 5.1, 0xe9e6dc);
      A(geo.box(), gx + (gx < 30 ? -0.9 : 0.9), 1.2, 18.5, 0.04, 2.3, 5.0, 0xc9ccc8);
    }
    for (let tx = 10; tx <= 58; tx += 8) tree(tx, 39.5, 1.0);
    for (let tz = 10; tz <= 34; tz += 8) tree(66, tz, 0.95);

    // 별관 동쪽 교실(지붕 없이 안을 보인다): 뒤 벽(북·서)의 창, 앞쪽 허리 벽, 동쪽 문과 계단
    A(geo.box(), -3, 0.25, 14, 14.8, 0.5, 16.8, 0x9a8f80);
    A(geo.box(), -3, 0.51, 14, 14.0, 0.02, 16.0, 0xb08a5a);
    A(geo.box(), -3, 2.05, 5.9, 14.8, 3.1, 0.6, 0xe6dccb);
    A(geo.box(), -10.1, 2.05, 14, 0.6, 3.1, 16.8, 0xe6dccb);
    A(geo.box(), -3, 3.68, 5.3, 15.6, 0.16, 1.6, 0x5a6062);
    A(geo.box(), -10.7, 3.68, 14, 1.6, 0.16, 17.6, 0x5a6062);
    for (const wx of [-7.2, -3.0, 1.2]) {
      A(geo.box(), wx, 2.25, 6.22, 2.1, 1.5, 0.05, 0x5d6a6e);
      A(geo.box(), wx, 2.25, 6.24, 1.9, 1.3, 0.04, 0x9fc4c8);
      A(geo.box(), wx, 1.45, 6.4, 2.2, 0.08, 0.3, 0xd9cfbf);
    }
    A(geo.box(), -9.77, 2.1, 14, 0.05, 1.3, 4.0, 0x2f4a3a);
    A(geo.box(), -3, 1.0, 22.1, 14.8, 1.0, 0.6, 0xe6dccb);
    A(geo.box(), 4.1, 1.0, 9.05, 0.6, 1.0, 6.9, 0xe6dccb);
    A(geo.box(), 4.1, 1.0, 18.95, 0.6, 1.0, 6.9, 0xe6dccb);
    for (const dz of [12.4, 15.6]) A(geo.box(), 4.1, 1.8, dz, 0.7, 2.6, 0.2, 0xd9cfbf);
    for (let k = 0; k < 3; k++) A(geo.box(), 4.75 + k * 0.7, 0.21 - k * 0.07, 14, 0.7, 0.42 - k * 0.14, 3.4, 0xc9c2b2);
    box(-10.4, 4.4, 5.6, 6.2);
    box(-10.4, -9.8, 5.6, 22.4);
    box(-10.4, 4.4, 21.8, 22.4);
    box(3.8, 4.4, 5.6, 12.5);
    box(3.8, 4.4, 15.5, 22.4);
    st.calm.push({ x0: RIVER.x - 10.5, x1: RIVER.x + 6.6, z0: RIVER.z + 5.5, z1: RIVER.z + 22.5 });
    // 침대 둘(문가·창가)과 보호자 의자, 교탁, 밀어 둔 책걸상, 창턱의 석유등
    const bed = (bx) => {
      A(geo.box(), bx, 0.8, 8.6, 1.0, 0.08, 2.0, 0x8a9096);
      A(geo.box(), bx, 0.92, 8.6, 0.92, 0.16, 1.9, 0xe9e6dc);
      A(geo.box(), bx, 1.04, 7.85, 0.6, 0.1, 0.36, 0xf2f0ea);
      for (const [lx, lz] of [[-0.45, -0.95], [0.45, -0.95], [-0.45, 0.95], [0.45, 0.95]]) A(geo.box(), bx + lx, 0.62, 8.6 + lz, 0.06, 0.3, 0.06, 0x6e747a);
      box(bx - 0.55, bx + 0.55, 7.55, 9.65);
    };
    bed(1.2);
    bed(-7.2);
    const chair = (cx) => {
      A(geo.box(), cx, 0.95, 9.2, 0.5, 0.06, 0.5, 0x9a6e4c);
      A(geo.box(), cx + 0.22, 1.3, 9.2, 0.06, 0.66, 0.5, 0x9a6e4c);
      for (const [lx, lz] of [[-0.2, -0.2], [0.2, -0.2], [-0.2, 0.2], [0.2, 0.2]]) A(geo.box(), cx + lx, 0.72, 9.2 + lz, 0.05, 0.42, 0.05, 0x6e543d);
      circ(cx, 9.2, 0.32);
    };
    chair(2.5);
    chair(-5.9);
    A(geo.box(), -8.4, 0.95, 14, 0.9, 0.8, 1.6, 0x8a6a48);
    box(-8.85, -7.95, 13.2, 14.8);
    for (const [dx, dz] of [[-8.4, 19.5], [-6.6, 20.4], [-8.2, 20.9]]) {
      A(geo.box(), dx, 0.92, dz, 1.0, 0.06, 0.6, 0x9a6e4c);
      A(geo.box(), dx, 0.72, dz, 0.9, 0.4, 0.5, 0x6e747a);
    }
    box(-9, -6, 19, 21.4);
    A(geo.box(), -7.9, 1.62, 6.42, 0.18, 0.28, 0.18, 0x3a3f44);
    this.oilMat = new THREE.MeshBasicMaterial({ color: 0x000000 });
    const oil = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 6), this.oilMat);
    oil.position.set(RIVER.x - 7.9, 1.86, RIVER.z + 6.42);
    this.root.add(oil);
    // 두 예비등이 켜지면 보호자 의자 밑에만 그림자가 진다(잠든 두 사람 밑은 여전히 비어 있다).
    const shadeMat = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.42, depthWrite: false });
    const chairShade = new THREE.Group();
    for (const cx of [2.5, -5.9]) {
      const m = new THREE.Mesh(new THREE.CircleGeometry(0.42, 16).rotateX(-Math.PI / 2), shadeMat);
      m.position.set(RIVER.x + cx - 0.25, 0.535, RIVER.z + 9.45);
      m.scale.set(1.3, 1, 0.8);
      chairShade.add(m);
    }
    chairShade.visible = false;
    this.root.add(chairShade);
    const lampDoor = this._lamp(b, st, RIVER.x + 6.9, RIVER.z + 11.3, false);

    // 운동장 당직실: 남쪽 벽의 점호판, 예비등, 예비 전지 상자
    A(geo.box(), 64, 1.3, 2.5, 6, 2.6, 5, 0xe2d6bd);
    A(geo.gable(), 64, 3.05, 2.5, 5.4, 0.9, 6.4, 0x6d4e42, Math.PI / 2);
    A(geo.box(), 62.2, 1.0, 5.02, 0.9, 2.0, 0.05, 0x4b3a32);
    A(geo.box(), 65.9, 1.6, 5.02, 0.9, 0.7, 0.05, 0x9fc4c8);
    A(geo.box(), 64.2, 1.5, 5.04, 1.2, 0.9, 0.05, 0x7a5a40);
    A(geo.box(), 64.2, 1.5, 5.07, 1.06, 0.76, 0.02, 0x2f4a3a);
    A(geo.box(), 66.4, 0.22, 5.75, 0.6, 0.44, 0.42, 0x3f6a8a);
    A(geo.box(), 66.4, 0.46, 5.75, 0.64, 0.06, 0.46, 0x335874);
    box(61, 67, 0, 5);
    circ(66.4, 5.75, 0.4);
    const lampYard = this._lamp(b, st, RIVER.x + 59.6, RIVER.z + 6.4, false);

    const mesh = new THREE.Mesh(b.build(), this.world.staticMat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.root.add(mesh);
    st.winMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const wins = new THREE.Mesh(winB.build(), st.winMat);
    this.root.add(wins);

    // 이름표 다섯(4장, 줍고 나면 사라진다)
    const tagGeo = new THREE.BoxGeometry(0.16, 0.02, 0.1);
    const tagMat = new THREE.MeshBasicMaterial({ color: 0xf6f2e6 });
    const nameTags = [
      ['tag1958', 28.4, 1.02, -10.62, 28.6, -9.8],
      ['tag1960', 22.6, 0.04, -1.5, 22.1, -1.4],
      ['tag1963', 67.5, 0.52, 1.6, 68.0, 2.4],
      ['tag1986', -8.2, 1.37, 14.3, -7.3, 14.2],
      ['tag1991', -6.4, 0.97, 20.2, -5.4, 20.2],
    ].map(([id, mx, my, mz, sx, sz]) => {
      const mesh = new THREE.Mesh(tagGeo, tagMat);
      mesh.position.set(RIVER.x + mx, my, RIVER.z + mz);
      mesh.rotation.y = 0.4;
      mesh.visible = false;
      this.root.add(mesh);
      return { id, mesh, spot: P(sx, sz) };
    });
    const pathOf = (pts) => pts.map(([x, z]) => P(x, z));
    Object.assign(st, {
      leveeLamps, laneLamps, nameTags,
      bedSpots: bedXs.map((bx, i) => ({ id: bedIds[i], x: RIVER.x + bx, z: RIVER.z - 7.85, lie: P(bx, -8.45, { y: 0.93 }), sit: P(bx, -8.75, { y: 0 }) })),
      bedsMark: P(17.6, -7.6, { top: 2.6 }),
      bedWindow: P(13.8, -10.6),
      pharmBeds: P(17.6, -5.9),
      boardOut: P(59.4, 2.6, { a: Math.PI / 2 }),
      // 세 번째 그림자: 운동장 끝에서 꺼진 가로등 쪽 길로 온다. 서쪽 길만 본관 침상 앞에 닿는다(마지막 점에서 머문다).
      target3: P(60, 31),
      lanes: {
        west: pathOf([[40, 26], [22, 15], [13.2, 5.4], [15.2, -5.6]]),
        mid: pathOf([[44, 24], [32, 10], [30.2, 4.6]]),
        east: pathOf([[52, 20], [47, 7], [45.6, 3.2]]),
      },
      lampDoor, lampYard, chairShade,
      start: P(-73.5, -24.4, { a: Math.PI / 2 }),
      storeOut: P(-33.6, -15, { a: -Math.PI / 2 }),
      tentOut: P(40, 0.8, { a: Math.PI }),
      stepsOut: P(7.6, 14, { a: Math.PI / 2 }),
      classOut: P(7.2, 13.2, { a: -Math.PI / 2 }),
      podiumOut: P(26, 2.0, { a: Math.PI }),
      tentMark: P(41, -4.6, { top: 3.6 }),
      stepsMark: P(5.4, 14, { top: 2.4 }),
      doorBed: P(1.2, 8.6),
      windowBed: P(-7.2, 8.6),
      stretcher: P(41.6, -4.75, { y: 0.68 }),
      pharmTent: P(40.3, -2.5),
      granStart: P(-72, -22.8),
      granTent: P(38.4, -2.4),
      villagers: [P(43.8, -7.75), P(45, -7.75), P(46.2, -7.75)],
      windowBedLie: P(-7.2, 9.5, { y: 1.3 }),
      doorBedLie: P(1.2, 9.5, { y: 1.3 }),
      windowBedSit: P(-7.2, 9.3, { y: 0.52 }),
      doorBedSit: P(1.2, 9.3, { y: 0.52 }),
      granChair: P(-5.9, 9.2, { y: 0.52 }),
      jeongChair: P(2.5, 9.2, { y: 0.52 }),
      pharmSteps: P(7.4, 16.6),
      // 장마다 12장면 보강: 별관 계단 앞에 선 할머니(3장 「문 앞에서」), 계단 맨 위에 앉은 할머니(3장 「문 밖의 당직」, 4장 「계단에서」),
      // 둑길 가운데 가로등(3장 「불 밑의 자국」)
      granDoor: P(9.0, 13.2, { a: -Math.PI / 2 }),
      granStepsSit: P(5.0, 12.9, { y: -0.04, a: Math.PI / 2 }),
      restLamp: P(-6, -20.6),
      // 4장 목표 그림자: 첫째는 문가 쪽(서쪽) 골대를 돌아 들어오고, 둘째는 운동장 끝(동쪽)에서 곧장 온다.
      target1: P(21, 37, { path: [P(17, 28), P(10.6, 23.6), P(9.6, 19.6)] }),
      target2: P(59, 22, { path: [P(44, 20), P(28, 17)] }),
    });
    Object.assign(this.anchors ??= {}, {
      tent: P(41, -4.6),
      shoes: P(41, -3.6),
      classroom: P(-3, 12.5),
      windowBed: P(-6.4, 9.2),
      doorBed: P(1.8, 9.2),
      steps: P(5.4, 14),
      beds: P(17.6, -8.6),
      yard: P(42, 18),
      crossing: P(-74, -23.4),
      restLamp: P(-6, -21.4),
    });

    this._npc('pharm', 'pharm', tr('약사 한서윤'));
    this._npc('patientTent', 'patient', tr('잠든 사람'), { lie: true });
    this._npc('n1', 'n1', tr('깨어난 이웃'), { pose: 'sit', seat: 0.46 });
    this._npc('n2', 'n2', tr('깨어난 이웃'), { pose: 'sit', seat: 0.46 });
    this._npc('n3', 'n3', tr('깨어난 이웃'), { pose: 'sit', seat: 0.46 });
    this._npc('momLie', 'mom', tr('엄마'), { lie: true });
    this._npc('momSit', 'mom', tr('엄마'), { pose: 'sit', seat: 0.5 });
    this._npc('patientLie', 'patient', tr('낯선 환자'), { lie: true });
    this._npc('patientSit', 'patient', tr('낯선 환자'), { pose: 'sit', seat: 0.5 });
    this._npc('granSit', 'gran', tr('할머니'), { pose: 'sit', seat: 0.46 });
    this._npc('jeongSit', 'jeong', tr('오정석'), { pose: 'sit', seat: 0.46 });
    // 본관 처마 밑 병상의 환자 다섯(생김새는 깨어난 이웃들과 같은 묶음을 돌려 쓴다). 이름표 다섯이 겹치지 않게 이름표는 없다.
    ['patient', 'n1', 'n2', 'n3', 'patient'].forEach((look, i) => this._npc(`bp${i}`, look, null, { lie: true }));
    this._npc('bp11sit', 'patient', tr('깨어난 사람'), { pose: 'sit', seat: 0.62 });

    const add = (s) => this.spots.push({ stage: st, ...s });
    const on4 = () => this.ch === 4 && this.story.isSeen('roll');
    add({
      id: 'manifest', clue: 'manifest', ...P(-35.4, -13.5), top: 2.4, show: () => this.ch === 3 && this.story.isUnlocked('manifest'),
      label: () => (!this.flag('flip') && this.story.isFound('tag') ? tr('17번 맞춰 보기 · 명부와 봉투') : tr('{0} · 이송 명부', [this.story.isFound('manifest') ? tr('다시 읽기') : tr('읽기')])),
      act: () => this._readClue('manifest'),
    });
    add({
      id: 'tag', clue: 'tag', ...P(-35.0, -16.8), top: 1.8, show: () => this.ch === 3 && this.story.isUnlocked('tag'),
      label: () => (!this.flag('flip') && this.story.isFound('manifest') ? tr('17번 맞춰 보기 · 명부와 봉투') : tr('{0} · 17번 소지품 봉투', [this.story.isFound('tag') ? tr('다시 보기') : tr('열어 보기')])),
      act: () => this._readClue('tag'),
    });
    add({
      id: 'return', ...P(40.3, -1.5), reach: 2.2, top: 2.4, show: () => this.step === 'back', label: tr('약사에게 명부와 짐표 반납하기'), dur: 0.8,
      act: () => (this.story.isSeen('handback') ? this.api.openDoc(clueById('transfer')) : this._play('handback')),
    });
    // 3장 본관 침상 다섯(#58): 바구니에서 봉투를 하나 들고(누를 때마다 다음 봉투로 바꾼다) 짝이 맞는 침상에 놓는다.
    const bagLeft = () => BEDS.filter((id) => !this.story.isFound(id));
    const nextBag = () => {
      const left = bagLeft();
      return left[(left.indexOf(this.carry) + 1) % left.length];
    };
    const bagNo = (id) => id.slice(3);
    add({
      id: 'basket', ...P(46.1, -5.5), reach: 1.4, top: 2.0, show: () => this.step === 'beds' && bagLeft().length > 0,
      label: () => {
        const n = nextBag();
        const v = [bagNo(n), clueById(n).bag];
        return this.carry ? tr('봉투 바꾸기 · {0}번 — {1}', v) : tr('봉투 들기 · {0}번 — {1}', v);
      },
      dur: 0.5,
      act: () => {
        this.carry = nextBag();
        this.api.sound('pickup');
        this.api.toast(tr('{0}번 봉투를 들었다 — {1}', [bagNo(this.carry), clueById(this.carry).bag]));
      },
    });
    for (const b of st.bedSpots) {
      add({
        id: b.id, x: b.x, z: b.z, reach: 1.2, top: 1.8, show: () => this.step === 'beds' && !this.story.isFound(b.id),
        label: () => tr('봉투 놓기 · {0}번', [bagNo(this.carry ?? b.id)]),
        blocked: () => (this.carry ? null : tr('빈 표찰 · {0} — 바구니에서 봉투를 가져오자', [clueById(b.id).cue])),
        dur: 0.6,
        act: () => {
          if (this.carry !== b.id) {
            this.api.toast(tr('짝이 맞지 않는다. 이분에게 남은 것: {0}', [clueById(b.id).cue]), 'warn');
            return;
          }
          this.carry = null;
          this.api.openDoc(clueById(b.id));
        },
      });
    }
    add({
      id: 'carrybook', clue: 'carrybook', ...P(44.9, -5.5), reach: 1.3, top: 1.8, show: () => this.ch === 3 && this.story.isSeen('count'),
      label: () => tr('{0} · 약사의 이송 수첩', [this.story.isFound('carrybook') ? tr('다시 읽기') : tr('읽기')]), act: () => this._readClue('carrybook'),
    });
    // 4장 이름표 다섯(찾지 않아도 된다)
    for (const t of st.nameTags) {
      add({
        id: t.id, ...t.spot, reach: 1.4, top: 1.4, show: () => this.ch === 4 && !this.story.isFound(t.id),
        label: tr('주워 보기 · 이름표'), dur: 0.5, act: () => this._readClue(t.id),
      });
    }
    // 4장 세 번째 그림자: 운동장 당직실 배전반(셋 중 둘만 켠다). 누를 때마다 끄는 가로등이 다음으로 바뀐다.
    const nextOff = () => LANE_ORDER[(LANE_ORDER.indexOf(this.off) + 1) % LANE_ORDER.length];
    add({
      id: 'board', ...P(60.3, 2.6), reach: 1.6, top: 2.4, show: () => this.step === 'route',
      label: () => tr('배전반 · {0} 가로등 끄기', [LANE_NAMES[nextOff()]]),
      dur: 0.8,
      act: () => {
        this.off = nextOff();
        this.api.sound('power');
        this.api.toast(tr('{0} 가로등을 끄고 나머지 둘을 켰다.', [LANE_NAMES[this.off]]), 'good');
        this.links.shades.setPath('t3', st.lanes[this.off]);
        this._dress();
      },
    });
    const lampAct = (f, where) => () => {
      this._setFlag(f);
      this.api.sound('power');
      this.api.toast(tr('{0} 예비등을 이었다.', [where]), 'good');
      // 둘 다 이으면 「문가의 당번」(_refresh가 튼다). 의자 밑 그림자 안내는 그 장면 뒤에 띄운다.
      if (this.flag('lampDoor') && this.flag('lampYard') && this.story.isSeen('watchman')) {
        this.api.later(1.4, () => this.api.toast(tr('두 등이 켜지자 문가와 창가 의자 밑에 그림자가 생겼다. 두 사람의 몸 밑만 여전히 비어 있다.'), 'story'));
      }
      this._refresh();
    };
    add({ id: 'lampDoor', ...P(6.9, 12.3), top: 3.6, show: () => on4() && !this.flag('lampDoor'), label: tr('예비등 잇기 · 교실 문 앞'), dur: 1.4, act: lampAct('lampDoor', tr('교실 문 앞')) });
    add({ id: 'lampYard', ...P(59.6, 7.4), top: 3.6, show: () => on4() && !this.flag('lampYard'), label: tr('예비등 잇기 · 운동장 당직실'), dur: 1.4, act: lampAct('lampYard', tr('운동장 당직실')) });
    add({
      id: 'roster', clue: 'roster', ...P(64.2, 6.0), top: 2.4, show: () => this.ch === 4 && this.story.isUnlocked('roster'),
      label: () => tr('{0} · 당직실 점호판', [this.story.isFound('roster') ? tr('다시 읽기') : tr('읽기')]), act: () => this._readClue('roster'),
    });
    add({
      id: 'battery', ...P(66.4, 6.7), top: 1.4, show: () => this.canRecharge, label: tr('예비 전지 갈아 끼우기'), dur: 0.8,
      blocked: () => (this.links.player.battery >= 95 ? tr('예비 전지 상자 — 손전등 전지가 아직 넉넉하다') : null),
      act: () => this.api.recharge(),
    });
    add({
      id: 'wait', ...P(5.6, 15.4), top: 2.4, show: () => this.step === 'wait', label: tr('계단에 앉아 밤을 기다리기'), dur: 0.8,
      act: () => {
        if (this.story.isSeen('stairs')) {
          this._nightfall();
          return;
        }
        // 할머니가 나와 곁에 앉는다(「계단에서」). 끝나면 밤이 온다.
        this._show('granSit', st.granStepsSit, st.granStepsSit.a);
        this._play('stairs');
      },
    });
    add({
      id: 'water', ...P(7.4, 16.6), reach: 2.0, top: 2.4, show: () => this.step === 'rest', label: tr('물 한 모금 받고 다시 비추기'), dur: 0.8,
      act: () => (this.story.isSeen('water') ? this._rest() : this._play('water')),
    });
    add({ id: 'class', ...P(4.0, 14), reach: 2.2, top: 2.6, show: () => this.step === 'class', label: tr('교실로 들어가기'), dur: 0.6, act: () => this._play('truth') });
    add({ id: 'podium', ...P(26, 0.9), reach: 2.0, top: 2.6, show: () => this.step === 'broadcast', label: tr('송신 단추 누르기'), dur: 1.0, act: () => this._play('broadcast') });
    return st;
  }
}
