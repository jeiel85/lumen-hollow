import * as THREE from 'three';

// 짧게 지나가는 효과: 그늘이가 흩어질 때의 재와 불티, 웅덩이를 밟을 때의 물방울.
// 점 한 묶음을 돌려 쓴다(판 도중에 새 물체·셰이더를 만들지 않는다).
const MAX = 420;

export class Fx {
  constructor(scene) {
    this.p = new Float32Array(MAX * 3);
    this.v = new Float32Array(MAX * 3);
    this.c = new Float32Array(MAX * 4);
    this.size = new Float32Array(MAX);
    this.life = new Float32Array(MAX); // 남은 수명 비율(1 → 0)
    this.rate = new Float32Array(MAX);
    this.heavy = new Float32Array(MAX); // 아래로 당기는 힘(음수면 떠오른다)
    this.next = 0;
    this.live = 0;
    this.flashes = []; // 흩어지는 자리에 잠깐 번지는 빛: { x, z, t }
    const g = new THREE.BufferGeometry();
    const dyn = (a, n) => new THREE.BufferAttribute(a, n).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', dyn(this.p, 3));
    g.setAttribute('aC', dyn(this.c, 4));
    g.setAttribute('aS', dyn(this.size, 1));
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uPx: { value: 30 } },
      vertexShader: `attribute vec4 aC; attribute float aS; uniform float uPx; varying vec4 vC;
        void main(){ vC = aC; gl_PointSize = aC.a > 0.0 ? max(1.0, aS * uPx) : 0.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      // 알파를 미리 곱해 섞는다: a가 0에 가까우면 더하는 빛(불티), 1이면 덮는 재
      fragmentShader: `varying vec4 vC;
        void main(){ vec2 q = gl_PointCoord - 0.5; float r = length(q) * 2.0; if (r > 1.0) discard;
          float k = 1.0 - r * r; float glow = step(1.0, max(vC.r, max(vC.g, vC.b)));
          gl_FragColor = vec4(vC.rgb * k * vC.a, k * vC.a * (1.0 - glow)); }`,
      transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    });
    this.points = new THREE.Points(g, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 8;
    scene.add(this.points);
  }

  _emit(x, y, z, vx, vy, vz, r, g, b, size, sec, heavy) {
    const i = this.next;
    this.next = (i + 1) % MAX;
    this.p.set([x, y, z], i * 3);
    this.v.set([vx, vy, vz], i * 3);
    this.c.set([r, g, b, 1], i * 4);
    this.size[i] = size;
    this.life[i] = 1;
    this.rate[i] = 1 / sec;
    this.heavy[i] = heavy;
    this.live = Math.max(this.live, sec);
  }

  // 그늘이가 빛에 타 흩어진다: 검은 재가 밀려나고 불티가 떠오르고, 바닥에 빛이 한 번 번진다.
  scatter(x, y, z) {
    for (let k = 0; k < 46; k++) {
      const a = Math.random() * Math.PI * 2;
      const h = Math.random() * 1.7;
      const s = 0.8 + Math.random() * 2.6;
      if (k % 5 < 3) this._emit(x + Math.cos(a) * 0.25, y + h, z + Math.sin(a) * 0.25, Math.cos(a) * s, 0.6 + Math.random() * 1.6, Math.sin(a) * s, 0.012, 0.02, 0.024, 0.1 + Math.random() * 0.16, 0.5 + Math.random() * 0.6, -0.6);
      else this._emit(x, y + h, z, Math.cos(a) * s * 0.7, 1.2 + Math.random() * 2.4, Math.sin(a) * s * 0.7, 5.5, 2.1, 0.45, 0.05 + Math.random() * 0.06, 0.6 + Math.random() * 0.8, -1.2);
    }
    this.flashes.push({ x, z, t: 0 });
  }

  // 젖은 길을 딛는 물방울
  splash(x, y, z, k) {
    for (let i = 0; i < 5; i++) {
      const a = Math.random() * Math.PI * 2;
      this._emit(x, y + 0.04, z, Math.cos(a) * 0.9 * k, 1.1 + Math.random() * 0.8, Math.sin(a) * 0.9 * k, 0.3, 0.42, 0.46, 0.045, 0.32, 9);
    }
  }

  // glows: 이번 프레임에 바닥 빛판에 더할 빛 목록(world.glows)
  update(dt, pxPerUnit, glows) {
    this.mat.uniforms.uPx.value = pxPerUnit;
    for (const f of this.flashes) {
      f.t += dt * 2.6;
      if (f.t < 1) glows.push({ x: f.x, z: f.z, r: 1.6 + f.t * 3.2, color: EMBER, k: (1 - f.t) * (1 - f.t) * 3.4 });
    }
    if (this.flashes.length && this.flashes[0].t >= 1) this.flashes.shift();
    this.points.visible = this.live > 0;
    if (this.live <= 0) return;
    this.live -= dt;
    for (let i = 0; i < MAX; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] = Math.max(0, this.life[i] - dt * this.rate[i]);
      const k = i * 3;
      const drag = Math.exp(-dt * 2.4);
      this.v[k] *= drag;
      this.v[k + 1] = this.v[k + 1] * drag - this.heavy[i] * dt;
      this.v[k + 2] *= drag;
      this.p[k] += this.v[k] * dt;
      this.p[k + 1] = Math.max(0.03, this.p[k + 1] + this.v[k + 1] * dt);
      this.p[k + 2] += this.v[k + 2] * dt;
      this.c[i * 4 + 3] = Math.min(1, this.life[i] * 1.8);
    }
    const at = this.points.geometry.attributes;
    at.position.needsUpdate = at.aC.needsUpdate = at.aS.needsUpdate = true;
  }
}

const EMBER = new THREE.Color(1.0, 0.5, 0.18);
