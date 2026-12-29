import * as THREE from 'three';
import { litMaterial } from './surface.js';
import { DEFAULT_WEAR, buildPart, disposeTree, itemById } from './wardrobe.js';

export const SPEED = 5.2;
export const PLAYER_R = 0.36; // 충돌 반지름
export const FLASH_RANGE = 13;
const FLASH_ANGLE = 0.42;
const BEAM_LEN = 10;
const BEAM_HALF = 0.33;

// 손전등·전조등이 비 오는 밤공기에 그리는 빛줄기. 꼭짓점이 원점, 밑면이 +z 쪽(len)인 열린 원뿔.
export function makeBeam(len, half) {
  const geom = new THREE.ConeGeometry(Math.tan(half) * len, len, 28, 1, true)
    .translate(0, -len / 2, 0)
    .rotateX(-Math.PI / 2);
  const mat = new THREE.ShaderMaterial({
    uniforms: { uOpacity: { value: 0 }, uColor: { value: new THREE.Color(1.0, 0.92, 0.75) }, uLen: { value: len } },
    vertexShader: `uniform float uLen; varying float vT; varying vec3 vN;
      void main(){ vT = position.z / uLen; vN = normalize(normalMatrix * normal); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `uniform float uOpacity; uniform vec3 uColor; varying float vT; varying vec3 vN;
      void main(){ float edge = pow(clamp(abs(vN.z), 0.0, 1.0), 1.6); float a = pow(clamp(1.0 - vT, 0.0, 1.0), 2.0) * smoothstep(0.0, 0.06, vT) * edge * uOpacity; gl_FragColor = vec4(uColor, a); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geom, mat);
  mesh.renderOrder = 7;
  return mesh;
}

// 건물에 가려졌을 때 보이는 실루엣. 깊이 비교를 반전한 가산 재질을 불투명 패스에서
// 몸체보다 먼저(renderOrder 1 < 2) 그려서, 자기 몸에 가린 부분은 실루엣이 생기지 않게 한다.
export function addXray(meshes, color) {
  const xray = new THREE.MeshBasicMaterial({ color, blending: THREE.AdditiveBlending, depthFunc: THREE.GreaterDepth, depthWrite: false });
  for (const m of meshes) {
    m.renderOrder = 2;
    const ghost = new THREE.Mesh(m.geometry, xray);
    ghost.renderOrder = 1;
    m.add(ghost);
  }
}

const UP = new THREE.Vector3(0, 1, 0);

// 제자리에 놓인 조각 여럿을 지오메트리 하나로 합친다.
export function fuse(list) {
  const pos = [];
  const nor = [];
  const v = new THREE.Vector3();
  const nm = new THREE.Matrix3();
  for (const { geo, o } of list) {
    const g = geo.index ? geo.toNonIndexed() : geo;
    nm.getNormalMatrix(o.matrix);
    const P = g.attributes.position;
    const N = g.attributes.normal;
    for (let i = 0; i < P.count; i++) {
      v.fromBufferAttribute(P, i).applyMatrix4(o.matrix);
      pos.push(v.x, v.y, v.z);
      v.fromBufferAttribute(N, i).applyMatrix3(nm).normalize();
      nor.push(v.x, v.y, v.z);
    }
    geo.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  return out;
}

const lerpAngle = (a, b, t) => {
  let d = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
};

export class Player {
  constructor(scene, { mobile = false } = {}) {
    this.root = new THREE.Group();
    this.model = new THREE.Group();
    this.root.add(this.model);
    scene.add(this.root);

    this.model.scale.setScalar(1.14);

    // 밤에도 주인공이 가장 먼저 보이도록 자기 색으로 조금 빛나고, 위쪽 가장자리에 테두리 빛을 받는다(update에서 세기 조절)
    this.mats = [];
    const mat = (c, roughness = 0.72) => {
      const m = litMaterial(new THREE.MeshStandardMaterial({ color: c, roughness, emissive: c, emissiveIntensity: 0, side: THREE.DoubleSide }), { rim: 0.3 });
      this.mats.push(m);
      return m;
    };
    const coat = mat(0xe3b13d, 0.42); // 젖은 비옷이라 조금 반들거린다
    const pants = mat(0x33404f);
    const skin = mat(0xefc8a6);
    const boot = mat(0x2f3a35, 0.45);
    const dark = mat(0x22262a);
    const cheek = mat(0xe0917a);
    const hairMat = mat(0x4a3426);
    this.coatMat = coat;
    const meshes = [];
    // 같은 부모·같은 재질의 조각은 한 메시로 합친다(조각마다 그리면 그림자까지 세 번씩 그린다)
    const buckets = new Map();
    const add = (geo, m, x, y, z, parent = this.model, rot = null) => {
      const o = new THREE.Object3D();
      o.position.set(x, y, z);
      if (rot) o.rotation.set(...rot);
      o.updateMatrix();
      const key = `${parent.id}:${m.id}`;
      if (!buckets.has(key)) buckets.set(key, { parent, m, list: [] });
      const e = { geo, o };
      buckets.get(key).list.push(e);
      return o;
    };
    const own = (geo, m, x, y, z, parent) => {
      const me = new THREE.Mesh(geo, m);
      me.position.set(x, y, z);
      me.castShadow = true;
      parent.add(me);
      meshes.push(me);
      return me;
    };
    const cap = (r, len) => new THREE.CapsuleGeometry(r, len, 5, 12);
    const ball = (r, sx = 1, sy = 1, sz = 1) => new THREE.SphereGeometry(r, 18, 14).scale(sx, sy, sz);

    this.legs = [];
    for (const s of [-1, 1]) {
      const hip = new THREE.Group();
      hip.position.set(s * 0.115, 0.62, 0);
      this.model.add(hip);
      add(cap(0.085, 0.26), pants, 0, -0.18, 0, hip);
      add(new THREE.CylinderGeometry(0.115, 0.1, 0.27, 14), boot, 0, -0.43, 0, hip); // 장화 목
      add(new THREE.TorusGeometry(0.112, 0.016, 6, 16), dark, 0, -0.3, 0, hip, [Math.PI / 2, 0, 0]);
      add(ball(0.105, 1, 0.72, 1.45), boot, 0, -0.55, 0.05, hip);
      add(new THREE.CylinderGeometry(0.11, 0.115, 0.035, 14).scale(1, 1, 1.45), dark, 0, -0.605, 0.045, hip);
      this.legs.push(hip);
    }
    this.body = new THREE.Group();
    this.model.add(this.body);
    // 비옷: 어깨에서 종처럼 퍼지고 자락에 주름이 진다
    const bell = new THREE.LatheGeometry([
      [0.0, 1.4], [0.13, 1.385], [0.2, 1.33], [0.245, 1.25], [0.25, 1.12], [0.262, 0.98], [0.3, 0.8], [0.345, 0.62], [0.375, 0.5], [0.385, 0.485], [0.37, 0.48],
    ].map(([r, y]) => new THREE.Vector2(r, y)), 40);
    const bp = bell.attributes.position;
    for (let i = 0; i < bp.count; i++) {
      const x = bp.getX(i), y = bp.getY(i), z = bp.getZ(i);
      const a = Math.atan2(x, z);
      const k = 1 + 0.055 * Math.sin(a * 7 + 0.6) * Math.max(0, (1.0 - y) / 0.5);
      bp.setXYZ(i, x * k, y, z * k * 0.9);
    }
    bell.computeVertexNormals();
    add(bell, coat, 0, 0, 0, this.body);
    const trim = mat(0xb98a2a, 0.5); // 여밈단·주머니 덮개
    this.trimMat = trim;
    add(new THREE.BoxGeometry(0.045, 0.74, 0.02), trim, 0, 0.92, 0.272, this.body, [-0.13, 0, 0]);
    for (const y of [1.18, 1.0, 0.82, 0.64]) add(new THREE.CylinderGeometry(0.02, 0.02, 0.02, 10), dark, 0, y, 0.262 + (1.18 - y) * 0.13, this.body, [Math.PI / 2 - 0.13, 0, 0]);
    for (const s of [-1, 1]) add(new THREE.BoxGeometry(0.13, 0.05, 0.03), trim, s * 0.17, 0.78, 0.235, this.body, [-0.2, s * 0.62, 0]);
    add(new THREE.TorusGeometry(0.15, 0.045, 8, 22), coat, 0, 1.38, 0, this.body, [Math.PI / 2 - 0.1, 0, 0]); // 깃
    // 얼굴: 눈·볼·귀
    add(ball(0.215, 1, 1.02, 0.98), skin, 0, 1.52, 0.02, this.body);
    for (const s of [-1, 1]) {
      add(ball(0.027, 0.85, 1.3, 0.5), dark, s * 0.078, 1.525, 0.222, this.body);
      add(ball(0.034, 1.2, 0.7, 0.4), cheek, s * 0.128, 1.468, 0.198, this.body, [0, s * 0.5, 0]);
      add(ball(0.045, 0.5, 1, 0.8), skin, s * 0.212, 1.51, 0.0, this.body);
    }
    // 후드: 얼굴 둘레가 트인 두툼한 껍질, 뒤가 살짝 뾰족하다
    const hood = new THREE.SphereGeometry(0.275, 26, 18, 0, Math.PI * 2, 0, Math.PI * 0.68);
    const hp = hood.attributes.position;
    for (let i = 0; i < hp.count; i++) {
      const y = hp.getY(i);
      const k = Math.max(0, y / 0.275);
      hp.setXYZ(i, hp.getX(i) * (1 - 0.07 * k * k), y * 1.06, hp.getZ(i));
    }
    hood.computeVertexNormals();
    this.hood = new THREE.Group();
    this.hood.position.set(0, 1.545, -0.035);
    this.hood.rotation.x = -0.62;
    this.body.add(this.hood);
    own(hood, coat, 0, 0, 0, this.hood);
    own(new THREE.TorusGeometry(0.228, 0.024, 8, 30).rotateX(Math.PI / 2), coat, 0, -0.158, 0, this.hood);
    // 후드를 벗으면(모자를 쓰거나 맨머리) 보이는 머리카락. 이마가 드러나게 뒤로 기울인다.
    const hair = new THREE.SphereGeometry(0.236, 22, 14, 0, Math.PI * 2, 0, Math.PI * 0.6);
    const rp = hair.attributes.position;
    for (let i = 0; i < rp.count; i++) {
      const a = Math.atan2(rp.getX(i), rp.getZ(i));
      const k = 1 + 0.025 * Math.sin(a * 9) * (1 - Math.max(0, rp.getY(i)) / 0.236);
      rp.setXYZ(i, rp.getX(i) * k, rp.getY(i), rp.getZ(i) * k);
    }
    hair.computeVertexNormals();
    this.hair = own(hair, hairMat, 0, 1.53, 0, this.body);
    this.hair.rotation.x = -0.45;
    this.hair.visible = false;
    // 모자·안경·배낭은 setOutfit이 갈아 끼운다.
    this.parts = { hat: null, glasses: null, pack: null };
    this.partMats = [];

    // 오른팔(-x): 어깨에 매달려 걸음에 맞춰 흔든다. 앞으로 흔들 때 팔꿈치가 조금 더 굽는다.
    this.arm = new THREE.Group();
    this.arm.position.set(-0.235, 1.26, 0);
    this.arm.rotation.z = -0.24; // 몸통(아래로 넓어지는 종 모양)에 파묻히지 않게 살짝 벌린다
    this.body.add(this.arm);
    add(cap(0.078, 0.2), coat, 0, -0.12, 0, this.arm);
    this.elbow = new THREE.Group();
    this.elbow.position.y = -0.27;
    this.arm.add(this.elbow);
    add(new THREE.CylinderGeometry(0.07, 0.092, 0.26, 14), coat, 0, -0.1, 0, this.elbow);
    add(new THREE.TorusGeometry(0.08, 0.016, 6, 16), trim, 0, -0.225, 0, this.elbow, [Math.PI / 2, 0, 0]);
    add(ball(0.06, 0.9, 1.15, 1), skin, 0, -0.27, 0, this.elbow);

    // 왼팔(+x): 손전등을 허리 높이에서 앞으로 겨눈 채 고정한다. 빛줄기·조명이 model에 고정돼
    // 있으므로 이 팔은 흔들지 않는다. 어깨→팔꿈치→손목을 점으로 잡고 마디를 그 사이에 놓는다.
    const limb = (a, b, r0, r1) => {
      const dir = new THREE.Vector3().subVectors(b, a);
      const g = new THREE.CylinderGeometry(r1, r0, dir.length() + 0.05, 14);
      const o = add(g, coat, (a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2, this.body);
      o.quaternion.setFromUnitVectors(UP, dir.normalize());
      o.updateMatrix();
    };
    const shoulder = new THREE.Vector3(0.235, 1.27, 0);
    const elbow = new THREE.Vector3(0.35, 1.0, 0.05);
    const wrist = new THREE.Vector3(0.31, 0.93, 0.23);
    add(ball(0.082), coat, shoulder.x, shoulder.y, shoulder.z, this.body);
    limb(shoulder, elbow, 0.08, 0.076);
    add(ball(0.078), coat, elbow.x, elbow.y, elbow.z, this.body);
    limb(elbow, wrist, 0.072, 0.088);
    add(ball(0.062), skin, 0.3, 0.92, 0.28, this.body); // 손전등을 쥔 주먹
    add(new THREE.CylinderGeometry(0.036, 0.036, 0.2, 14), dark, 0.3, 0.92, 0.34, this.body, [Math.PI / 2, 0, 0]);
    add(new THREE.CylinderGeometry(0.062, 0.04, 0.08, 14), dark, 0.3, 0.92, 0.45, this.body, [Math.PI / 2, 0, 0]);
    this.lensMat = new THREE.MeshBasicMaterial({ color: 0x8c8878 });
    const lens = new THREE.Mesh(new THREE.CircleGeometry(0.052, 18), this.lensMat);
    lens.position.set(0.3, 0.92, 0.492);
    this.body.add(lens);

    for (const { parent, m, list } of buckets.values()) own(fuse(list), m, 0, 0, 0, parent);
    addXray(meshes, 0x6a5634);
    this.setOutfit(DEFAULT_WEAR);

    // 손전등
    this.flash = new THREE.SpotLight(0xfff0d2, 0, FLASH_RANGE + 7, FLASH_ANGLE, 0.5, 1.15);
    this.flash.position.set(0.3, 0.95, 0.52);
    this.flash.target.position.set(0.3, 0.2, 6);
    this.flash.castShadow = true;
    const fs = this.flash.shadow;
    fs.mapSize.set(mobile ? 512 : 1024, mobile ? 512 : 1024);
    fs.camera.near = 0.3;
    fs.camera.far = FLASH_RANGE + 7;
    fs.bias = -0.0008;
    fs.normalBias = 0.02;
    this.model.add(this.flash, this.flash.target);

    this.beam = makeBeam(BEAM_LEN, BEAM_HALF);
    this.beamMat = this.beam.material;
    this.beam.position.set(0.3, 0.95, 0.5);
    this.beam.rotation.x = 0.07;
    this.model.add(this.beam);

    // 발밑 표시 고리
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.5, 0.56, 48).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xfff1c9, transparent: true, opacity: 0.3, depthWrite: false, depthTest: false }),
    );
    ring.position.y = 0.03;
    ring.renderOrder = 1;
    this.root.add(ring);
    this.ring = ring;

    this.pos = this.root.position;
    this.vel = new THREE.Vector3();
    this.facing = 0;
    this.phase = 0;
    this.footfall = 0;
    this.drain = 1; // 손전등 배터리가 닳는 빠르기 배율(난이도 단계, main이 판마다 정한다)
    this.reach = 1; // 손전등이 닿는 거리 배율(안개 낀 밤에 줄어든다, #57)
    this.jam = 0; // 빛먹이가 곁에서 손전등을 방해하는 세기(0~1, #57)
    this.reset(0, 0);
  }

  reset(x, z) {
    this.pos.set(x, 0, z);
    this.vel.set(0, 0, 0);
    this.facing = 0;
    this.hp = 100;
    this.battery = 100;
    this.fuses = 1;
    this.bandages = 0;
    this.cans = 0;
    this.flashOn = false;
    // update가 돌지 않는 화면(처음 화면·옷장)에서도 지난 판의 손전등 빛이 남지 않게 바로 끈다.
    this.flash.intensity = 0;
    this.beamMat.uniforms.uOpacity.value = 0;
    this.invuln = 0;
    this.hurtFx = 0;
    this.alive = true;
    this.setRiding(false);
  }

  // 차에 타 있는 동안은 몸을 숨기고 손전등을 끈다. 손전등 조명 자체는 장면에 남겨 둔다
  // (조명 개수가 바뀌면 모든 재질의 셰이더가 다시 컴파일되어 프레임이 멈춘다).
  setRiding(on) {
    this.riding = on;
    this.body.visible = !on;
    for (const l of this.legs) l.visible = !on;
    this.ring.visible = !on;
    this.beam.visible = !on;
    if (on) this.flashOn = false;
    this.vel.set(0, 0, 0);
  }

  // 옷장 착용 상태를 모델에 반영한다. 비옷 색은 몸통·팔·후드가 함께 쓰는 재질 색을 바꾸고,
  // 모자·안경·배낭은 부품을 새로 만들어 끼운다(이전 부품은 GPU 자원까지 해제).
  setOutfit(wear) {
    const coat = itemById(wear.coat) ?? itemById(DEFAULT_WEAR.coat);
    this.coatMat.color.setHex(coat.color);
    this.coatMat.emissive.setHex(coat.color);
    this.trimMat.color.setHex(coat.color).multiplyScalar(0.62);
    this.trimMat.emissive.copy(this.trimMat.color);
    this.hood.visible = wear.hat === 'hat.hood';
    this.hair.visible = !this.hood.visible;
    // 모자 아래에서는 머리카락을 조금 줄여 모자 겉면을 뚫고 나오지 않게 한다.
    this.hair.scale.setScalar(wear.hat === 'hat.bare' ? 1 : 0.95);
    this.partMats.length = 0;
    const mat = (c, opts = {}) => {
      const m = litMaterial(new THREE.MeshStandardMaterial({ color: c, roughness: opts.roughness ?? 0.75, emissive: c, emissiveIntensity: 0, side: THREE.DoubleSide }), { rim: 0.3 });
      this.partMats.push(m);
      return m;
    };
    for (const slot of Object.keys(this.parts)) {
      const old = this.parts[slot];
      if (old) {
        this.body.remove(old);
        disposeTree(old);
      }
      const g = buildPart(wear[slot], mat);
      if (g) {
        const meshes = [];
        g.traverse((o) => {
          if (o.isMesh) {
            o.castShadow = true;
            meshes.push(o);
          }
        });
        addXray(meshes, 0x6a5634);
        this.body.add(g);
      }
      this.parts[slot] = g;
    }
    // 바뀐 재질의 밤 발광 세기를 다음 update 전에도 맞춰 둔다.
    for (const m of this.partMats) m.emissiveIntensity = this.mats[0].emissiveIntensity;
  }

  // 옷장 미리보기용 차렷 자세(걷기 흔적을 지우고 빈팔만 숨 쉬듯 살짝 흔든다)
  idlePose(t) {
    this.legs[0].rotation.x = 0;
    this.legs[1].rotation.x = 0;
    this.body.position.y = 0;
    this.body.rotation.z = 0;
    this.arm.rotation.x = Math.sin(t * 1.7) * 0.03;
    this.elbow.rotation.x = -0.18;
  }

  get flashActive() {
    return this.flashOn && this.battery > 0;
  }

  hurt(amount, fromX, fromZ) {
    if (this.invuln > 0 || !this.alive) return false;
    this.hp = Math.max(0, this.hp - amount);
    this.invuln = 0.9;
    this.hurtFx = 1;
    const dx = this.pos.x - fromX;
    const dz = this.pos.z - fromZ;
    const d = Math.hypot(dx, dz) || 1;
    this.vel.x += (dx / d) * 7;
    this.vel.z += (dz / d) * 7;
    if (this.hp <= 0) this.alive = false;
    return true;
  }

  // 빛줄기 안에 있으면 0~1 강도, 아니면 0
  beamStrength(x, z) {
    if (!this.flashActive) return 0;
    const dx = x - this.pos.x;
    const dz = z - this.pos.z;
    const d = Math.hypot(dx, dz);
    const range = FLASH_RANGE * this.reach;
    if (d > range || d < 0.01) return 0;
    const c = (dx * Math.sin(this.facing) + dz * Math.cos(this.facing)) / d;
    const edge = Math.cos(FLASH_ANGLE * 0.95);
    if (c < edge) return 0;
    return Math.min(1, (c - edge) / (1 - edge) * 3) * (1 - (d / range) * 0.5);
  }

  update(dt, t, move, aim, world, night, rain) {
    this.invuln = Math.max(0, this.invuln - dt);
    this.hurtFx = Math.max(0, this.hurtFx - dt * 1.8);
    this.footfall = 0;
    if (this.riding) {
      this.flash.intensity = 0;
      this.beamMat.uniforms.uOpacity.value = 0;
      return 0;
    }

    const k = 1 - Math.exp(-dt * 12);
    this.vel.x += (move.x * SPEED - this.vel.x) * k;
    this.vel.z += (move.z * SPEED - this.vel.z) * k;
    this.pos.x += this.vel.x * dt;
    this.pos.z += this.vel.z * dt;
    world.collide(this.pos, PLAYER_R);
    const gy = world.heightAt(this.pos.x, this.pos.z);
    this.pos.y += (gy - this.pos.y) * (1 - Math.exp(-dt * 20));

    const speed = Math.hypot(this.vel.x, this.vel.z);
    let want = this.facing;
    if (aim) want = Math.atan2(aim.x - this.pos.x, aim.z - this.pos.z);
    else if (speed > 0.4) want = Math.atan2(this.vel.x, this.vel.z);
    this.facing = lerpAngle(this.facing, want, 1 - Math.exp(-dt * 14));
    this.model.rotation.y = this.facing;

    const moving = Math.min(1, speed / SPEED);
    const prevPhase = this.phase;
    this.phase += dt * speed * 2.4;
    // 발이 땅에 닿는 순간(다리가 가장 멀리 벌어질 때, 위상 π/2 + kπ)이면 그 걸음의 빠르기(0~1), 아니면 0. 발소리에 쓴다.
    const stride = (p) => Math.floor((p - Math.PI / 2) / Math.PI);
    if (moving > 0.2 && stride(this.phase) !== stride(prevPhase)) this.footfall = moving;
    const sw = Math.sin(this.phase) * 0.7 * moving;
    this.legs[0].rotation.x = sw;
    this.legs[1].rotation.x = -sw;
    // 오른팔은 같은 쪽 다리(legs[0], -x)와 반대로 흔든다. 음수 회전이 앞쪽이다.
    const armSwing = -sw * 0.85 + Math.sin(t * 1.7) * 0.03 * (1 - moving);
    this.arm.rotation.x = armSwing;
    this.elbow.rotation.x = -0.18 - Math.max(0, -armSwing) * 0.6;
    this.body.position.y = Math.abs(Math.sin(this.phase)) * 0.05 * moving;
    this.body.rotation.z = Math.sin(this.phase) * 0.04 * moving;

    if (this.flashActive) this.battery = Math.max(0, this.battery - dt * 1.15 * this.drain);
    const on = this.flashActive ? 1 : 0;
    let flick = this.battery < 15 && on ? (Math.sin(t * 37) * Math.sin(t * 13) > 0.6 ? 0.25 : 1) : 1;
    // 빛먹이가 곁에 있으면 가까울수록 자주 깜박인다
    if (this.jam > 0 && on && Math.sin(t * 31) * Math.sin(t * 7.7) > 1 - this.jam * 1.3) flick *= 0.2;
    this.flash.intensity = on * flick * (14 + 26 * night);
    this.lensMat.color.setRGB(0.5 + 9 * on * flick, 0.48 + 7.6 * on * flick, 0.42 + 5 * on * flick);
    for (const list of [this.mats, this.partMats]) {
      for (const m of list) {
        m.emissiveIntensity = 0.2 * night;
        m.userData.rim.value = 0.05 + 0.5 * night;
      }
    }
    this.beamMat.uniforms.uOpacity.value = on * flick * night * (0.2 + rain * 0.18);
    return speed;
  }
}
