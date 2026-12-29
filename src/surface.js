import * as THREE from 'three';

// 마을의 재질과 빛. three의 표준 재질 위에 네 가지를 얹는다.
// 1) 결: 정점 surf(u, v, 칸)로 고른 재질 그림을 정점 색에 곱하고, 그 밝기로 요철을 만든다(art/surfaces.webp).
// 2) 빛판: 가로등·간판·창에서 새는 빛을 위에서 내려다본 작은 그림 한 장(LightField)에 모아 그리고, 모든 면이 그것을 읽는다.
//    등이 몇 개든 비용이 같고, 결 위에 빛이 얹혀 바닥에 붙인 원판처럼 보이지 않는다.
// 3) 젖음: 비가 오면 바닥이 어두워지고 웅덩이가 고인다. 웅덩이에는 빗방울 고리가 인다.
// 4) 반사: 젖은 바닥이 건물·창·간판을 비춘다(WetMirror, 화질 '낮음'에서는 끈다).

const LAYERS = 12;
const CELL = 512;
const FIELD_SPAN = 52; // 빛판이 덮는 반폭(m)
const FIELD_PX = 384;
export const MIRROR_LAYER = 2; // 이 레이어에 든 물체만 바닥에 비친다
const MIRROR_Y = 0.03;

const blank = (r, g, b, a = 255) => {
  const t = new THREE.DataTexture(new Uint8Array([r, g, b, a]), 1, 1);
  t.needsUpdate = true;
  return t;
};

function surfaceArray() {
  // 그림이 오기 전에는 칸마다 회색 한 점(값 128 = 결 없음). 오면 같은 텍스처 객체의 내용을 바꾼다.
  const t = new THREE.DataArrayTexture(new Uint8Array(LAYERS * 4).fill(128), 1, 1, LAYERS);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

// 모든 재질이 함께 쓰는 값. 한 곳에서 바꾸면 모두 따라온다.
export const shared = {
  uTex: { value: surfaceArray() },
  uGrain: { value: 1 },
  uField: { value: blank(0, 0, 0) },
  uFieldRect: { value: new THREE.Vector3(0, 0, FIELD_SPAN) },
  uAO: { value: blank(255, 255, 255) },
  uAOHalf: { value: 90 },
  uWet: { value: 0 },
  uRain: { value: 0 },
  uTime: { value: 0 },
  uLite: { value: 0 }, // 1이면 요철과 벽의 빛 방향을 뺀다(화질 '낮음')
  uMirror: { value: blank(0, 0, 0) },
  uMirrorM: { value: new THREE.Matrix4() },
  uMirrorOn: { value: 0 },
  uSky: { value: new THREE.Color(0, 0, 0) },
};

// 재질 그림을 읽어 배열 텍스처로 올린다. 실패하면 결 없이 색만으로 그린다(게임은 그대로 된다).
export async function loadSurfaces(url = 'art/surfaces.webp') {
  const img = new Image();
  img.src = url;
  await img.decode();
  const cv = document.createElement('canvas');
  cv.width = CELL;
  cv.height = CELL;
  const g = cv.getContext('2d', { willReadFrequently: true });
  const data = new Uint8Array(CELL * CELL * 4 * LAYERS);
  for (let i = 0; i < LAYERS; i++) {
    g.setTransform(1, 0, 0, -1, 0, CELL); // 아래가 v=0이 되게 뒤집는다
    g.drawImage(img, (i % 4) * CELL, Math.floor(i / 4) * CELL, CELL, CELL, 0, 0, CELL, CELL);
    data.set(g.getImageData(0, 0, CELL, CELL).data, i * CELL * CELL * 4);
  }
  const t = new THREE.DataArrayTexture(data, CELL, CELL, LAYERS);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  shared.uTex.value.dispose();
  shared.uTex.value = t;
}

const FIELD_GLSL = `
  uniform sampler2D uField; uniform vec3 uFieldRect; uniform float uLite;
  vec3 fieldAt(vec2 p){
    vec2 q = (p - uFieldRect.xy) / uFieldRect.z;
    float k = 1.0 - smoothstep(0.9, 1.0, max(abs(q.x), abs(q.y)));
    return textureLod(uField, q * 0.5 + 0.5, 0.0).rgb * k;
  }
  // 위를 보는 면은 그 자리의 빛을, 벽은 바로 앞 땅의 빛을 받는다. 빛이 밝아지는 쪽을 보는 벽이 더 밝다.
  vec3 fieldLight(vec3 wp, vec3 wn){
    if (!(dot(wn, wn) > 0.01)) return vec3(0.0);
    float high = 1.0 - smoothstep(2.6, 6.5, wp.y);
    if (high <= 0.0) return vec3(0.0);
    vec3 flat_ = fieldAt(wp.xz + wn.xz * 0.25);
    float up = clamp(wn.y, 0.0, 1.0);
    // 위를 보는 면은 기울기를 재지 않아도 같은 값이다. 화질 '낮음'은 벽도 한 번만 읽는다.
    if (up > 0.93) return flat_ * high;
    if (uLite > 0.5) return flat_ * mix(0.5, 1.0, up * up) * high;
    vec2 p = wp.xz + wn.xz * 0.9;
    vec3 f = fieldAt(p);
    vec3 w = vec3(0.35);
    float gx = dot(fieldAt(p + vec2(0.7, 0.0)) - fieldAt(p - vec2(0.7, 0.0)), w);
    float gz = dot(fieldAt(p + vec2(0.0, 0.7)) - fieldAt(p - vec2(0.0, 0.7)), w);
    vec2 g = vec2(gx, gz);
    float face = 0.5 + 0.5 * dot(wn.xz, g / (length(g) + 0.02));
    return mix(f * face * 0.85, flat_, up * up) * high;
  }`;

const VERT_HEAD = `
  attribute vec3 surf; varying vec3 vSurf; varying vec3 vWP; varying vec3 vWN; uniform float uTime;`;
const VERT_SWAY = `
  #include <begin_vertex>
  vSurf = surf;
  if (surf.z > 10.5) {
    float sw = sin(uTime * 1.3 + position.x * 0.35 + position.z * 0.27) + 0.5 * sin(uTime * 2.7 + position.x * 1.1);
    transformed.xz += vec2(0.7, 0.4) * sw * 0.022 * max(0.0, position.y - 0.6);
  }`;
const VERT_WORLD = `
  #include <project_vertex>
  {
    vec4 wp4 = vec4(transformed, 1.0); vec3 wn3 = objectNormal;
    #ifdef USE_INSTANCING
      wp4 = instanceMatrix * wp4; wn3 = mat3(instanceMatrix) * wn3;
    #endif
    vWP = (modelMatrix * wp4).xyz; vWN = mat3(modelMatrix) * wn3;
  }`;

const FRAG_HEAD = `
  precision highp sampler2DArray;
  uniform sampler2DArray uTex; uniform float uGrain; uniform float uTime; uniform float uWet; uniform float uRain;
  uniform sampler2D uAO; uniform float uAOHalf; uniform sampler2D uMirror; uniform mat4 uMirrorM; uniform float uMirrorOn; uniform vec3 uSky;
  varying vec3 vSurf; varying vec3 vWP; varying vec3 vWN;
  float gHeight; float gPuddle; vec2 gRipple; float gGlassy;
  ${FIELD_GLSL}
  float hash21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  // 빗방울 고리: 칸마다 하나씩 퍼졌다 사라진다. 물 높이의 기울기를 돌려준다.
  vec2 ripples(vec2 p){
    vec2 acc = vec2(0.0);
    for (int k = 0; k < 2; k++) {
      vec2 q = p * (k == 0 ? 1.7 : 2.6) + float(k) * 7.3;
      vec2 id = floor(q); vec2 f = fract(q) - 0.5;
      float h = hash21(id + float(k) * 3.1);
      float t = fract(uTime * 0.9 + h); float cyc = floor(uTime * 0.9 + h);
      vec2 c = (vec2(hash21(id + cyc), hash21(id + cyc + 9.7)) - 0.5) * 0.4;
      vec2 d = f - c; float r = length(d);
      float w = (r - t * 0.42) * 34.0;
      acc += d / (r + 0.01) * sin(w) * exp(-w * w * 0.06) * (1.0 - t) * (1.0 - t);
    }
    return acc;
  }`;

const fragColor = (ground) => `
  #include <color_fragment>
  {
    vec3 t = texture(uTex, vSurf).rgb;
    vec3 k = mix(vec3(1.0), t * t * 4.0, uGrain);
    gHeight = dot(t, vec3(0.333));
    diffuseColor.rgb *= k;
    gPuddle = 0.0; gRipple = vec2(0.0); gGlassy = 0.0;
    float ao = vColor.a;
    ${ground ? `
    ao *= mix(0.42, 1.0, texture2D(uAO, vWP.xz / (2.0 * uAOHalf) + 0.5).r);
    float layer = vSurf.z;
    float soak = layer > 5.5 && layer < 6.5 ? 1.0 : layer > 4.5 && layer < 5.5 ? 0.62 : layer > 7.5 && layer < 8.5 ? 0.5 : layer > 6.5 && layer < 7.5 ? 0.0 : 0.4;
    // 큰 얼룩으로 되풀이되는 결을 흩는다
    float big = texture(uTex, vec3(vWP.xz * 0.021, 0.0)).g + texture(uTex, vec3(vWP.zx * 0.057 + 0.3, 0.0)).g - 1.0;
    diffuseColor.rgb *= 1.0 + big * 1.1;
    float pool = big * 5.0 + (0.5 - gHeight) * 0.5;
    gPuddle = smoothstep(0.30, 0.0, 0.10 - pool + (1.0 - uWet) * 0.9) * soak * step(0.02, uWet);
    float damp = uWet * mix(0.35, 1.0, soak);
    diffuseColor.rgb *= mix(1.0, 0.62, damp * (0.65 + 0.35 * gPuddle));
    gGlassy = damp * (0.34 + 0.66 * gPuddle);
    if (uRain > 0.02) gRipple = ripples(vWP.xz) * uRain * (0.25 + 0.75 * gPuddle);
    ` : `
    // 벽 아래쪽은 땅에 가려 어둡고, 비가 오면 젖어 올라온다
    float base = smoothstep(0.1, 1.5, vWP.y);
    float side = 1.0 - clamp(vWN.y, 0.0, 1.0);
    ao *= mix(1.0, mix(0.6, 1.0, base), side);
    diffuseColor.rgb *= 1.0 - 0.28 * uWet * mix(1.0, 1.0 - base, side * 0.7);
    if (vSurf.z > 10.5) {
      // 잎: 덩어리 가장자리를 잎 모양으로 뜯어 공처럼 보이지 않게 한다
      float rim = clamp(normalize(vNormal).z, 0.0, 1.0);
      if (gHeight < (0.46 - rim) * 1.35) discard;
      diffuseColor.rgb *= 0.62 + 0.55 * clamp(vWN.y * 0.5 + 0.5, 0.0, 1.0);
    }
    `}
    diffuseColor.rgb *= ao;
  }`;

const fragNormal = (ground) => `
  #include <normal_fragment_maps>
  if (uLite < 0.5) {
    float bump = (vSurf.z > 10.5 ? 1.6 : 1.0) * uGrain ${ground ? '* (1.0 - gPuddle * 0.95)' : ''};
    vec2 dU = dFdx(vSurf.xy), dV = dFdy(vSurf.xy);
    float hx = dot(texture(uTex, vec3(vSurf.xy + dU, vSurf.z)).rgb, vec3(0.333)) - gHeight;
    float hy = dot(texture(uTex, vec3(vSurf.xy + dV, vSurf.z)).rgb, vec3(0.333)) - gHeight;
    vec3 sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition);
    vec3 r1 = cross(sy, normal), r2 = cross(normal, sx);
    float det = dot(sx, r1);
    vec3 grad = sign(det) * (hx * r1 + hy * r2) * 0.075 * bump;
    vec3 bn = abs(det) * normal - grad;
    if (dot(bn, bn) > 1e-14) normal = normalize(bn);
    ${ground ? 'normal = normalize(normal + mat3(viewMatrix) * vec3(gRipple.x, 0.0, gRipple.y) * 0.25);' : ''}
  }`;

const fragRough = (ground) => `
  #include <roughnessmap_fragment>
  ${ground ? 'roughnessFactor = mix(0.95, 0.2, gGlassy);' : 'roughnessFactor = mix(roughnessFactor, 0.42, uWet * clamp(vWN.y, 0.0, 1.0));'}`;

const FRAG_LIGHT = `
  #include <lights_fragment_end>
  reflectedLight.indirectDiffuse += fieldLight(vWP, normalize(inverseTransformDirection(normal, viewMatrix))) * diffuseColor.rgb;`;

const fragOut = (ground) => (ground ? `
  if (gGlassy > 0.01) {
    vec4 m4 = uMirrorM * vec4(vWP.x, ${MIRROR_Y.toFixed(3)}, vWP.z, 1.0);
    vec2 muv = m4.xy / m4.w + gRipple * 0.02 + (gHeight - 0.5) * 0.05 * (1.0 - gPuddle);
    vec3 m = uSky + fieldAt(vWP.xz) * 0.16;
    if (uMirrorOn > 0.5) {
      // 젖은 길의 반사는 위아래로 길게 번진다. 웅덩이는 또렷하고 젖은 아스팔트는 많이 번진다.
      float spread = mix(0.055, 0.006, gPuddle);
      m = vec3(0.0); float wsum = 0.0;
      float j = hash21(gl_FragCoord.xy) - 0.5;
      for (int i = -3; i <= 3; i++) {
        float o = (float(i) + j) / 3.0; float w = 1.0 - 0.75 * abs(o);
        m += min(texture2D(uMirror, muv + vec2(0.0, o * spread)).rgb, vec3(6.0)) * w; wsum += w;
      }
      m = m / wsum * 1.4 + fieldAt(vWP.xz) * 0.16;
    }
    outgoingLight = mix(outgoingLight, outgoingLight * 0.55 + m * mix(0.5, 0.95, gPuddle), gGlassy * mix(0.55, 0.8, gPuddle));
  }
  #include <opaque_fragment>` : '#include <opaque_fragment>');

// 마을 재질. ground면 젖고 비치는 바닥.
export function surfaceMaterial({ ground = false } = {}) {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.86, metalness: 0 });
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, shared);
    s.vertexShader = `${VERT_HEAD}\n` + s.vertexShader.replace('#include <begin_vertex>', VERT_SWAY).replace('#include <project_vertex>', VERT_WORLD);
    s.fragmentShader = `${FRAG_HEAD}\n` + s.fragmentShader
      .replace('#include <color_fragment>', fragColor(ground))
      .replace('#include <normal_fragment_maps>', fragNormal(ground))
      .replace('#include <roughnessmap_fragment>', fragRough(ground))
      .replace('#include <lights_fragment_end>', FRAG_LIGHT)
      .replace('#include <opaque_fragment>', fragOut(ground));
  };
  mat.customProgramCacheKey = () => `surface-${ground}`;
  return mat;
}

// 창: 불이 꺼지면 하늘을 비추는 짙은 유리, 켜지면 커튼·살림 그림자가 비치는 방. surf = [가로, 세로, 종류(0 집, 1 가게) + 씨]
export function windowMaterial(glass, warm) {
  const mat = new THREE.MeshStandardMaterial({ color: glass, vertexColors: true, roughness: 0.25, metalness: 0.1, emissive: warm, emissiveIntensity: 0 });
  // 점등이 퍼지는 원: (중심 x, 중심 z, 반지름). 이 안의 창만 켜져 있다.
  const wave = { value: new THREE.Vector3(0, 0, 1e4) };
  mat.userData.wave = wave;
  mat.onBeforeCompile = (s) => {
    s.uniforms.uWave = wave;
    s.vertexShader = 'attribute vec3 surf; varying vec3 vSurf; varying vec2 vAt;\n' + s.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vSurf = surf; vAt = position.xz;');
    s.fragmentShader = `varying vec3 vSurf; varying vec2 vAt; uniform vec3 uWave;
      float w21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }\n` + s.fragmentShader
      .replace('#include <color_fragment>', `diffuseColor.rgb *= 0.75 + 0.9 * smoothstep(0.35, 0.0, abs(fract(vSurf.x * 0.7 + vSurf.y * 0.5 + vSurf.z * 3.0) - 0.5));`)
      .replace('#include <emissivemap_fragment>', `
        { vec2 q = vSurf.xy; float seed = fract(vSurf.z); float shop = step(1.0, vSurf.z);
          vec3 room = vec3(0.55 + 0.75 * smoothstep(0.0, 0.95, q.y));
          room *= mix(0.72, 1.15, exp(-dot(q - vec2(0.5, 0.82), q - vec2(0.5, 0.82)) * 4.0) + 0.3);
          // 집: 양쪽으로 걷은 커튼과 창가 화분·사람 그림자
          float open = 0.16 + 0.2 * w21(vec2(seed, 1.0));
          float cx = min(q.x, 1.0 - q.x);
          float curtain = smoothstep(open + 0.02, open - 0.02, cx + 0.05 * (1.0 - q.y));
          vec3 cloth = mix(vec3(1.0, 0.86, 0.66), vec3(0.95, 0.66, 0.5), step(0.5, w21(vec2(seed, 2.0)))) * (0.72 + 0.16 * sin(q.x * 70.0));
          float pot = smoothstep(0.1, 0.08, length((q - vec2(0.3 + 0.4 * w21(vec2(seed, 3.0)), 0.12)) * vec2(1.0, 0.8)));
          vec3 home = mix(room, room * cloth * 0.85, curtain) * (1.0 - 0.75 * pot * step(0.45, w21(vec2(seed, 4.0))));
          // 가게: 선반 줄과 물건
          float row = fract(q.y * 4.0); float cell = floor(q.x * 11.0) + floor(q.y * 4.0) * 17.0;
          float item = step(row, 0.35 + 0.45 * w21(vec2(cell, seed))) * step(0.12, fract(q.x * 11.0)) * step(q.y, 0.78);
          vec3 goods = mix(vec3(0.95, 0.55, 0.35), vec3(0.5, 0.8, 0.75), w21(vec2(cell, seed + 5.0))) * 0.62;
          vec3 store = mix(room * 1.1, room * goods, item * 0.8) * (1.0 - 0.6 * step(0.92, row));
          totalEmissiveRadiance *= vColor.rgb * mix(home, store, shop) * step(distance(vAt, uWave.xy) + w21(vec2(seed, 7.0)) * 9.0, uWave.z); }`);
  };
  mat.customProgramCacheKey = () => 'window';
  return mat;
}

// 사람·트럭처럼 결이 없는 표준 재질에도 빛판을 비추고, 카메라 반대쪽에서 오는 테두리 빛을 넣는다.
export function litMaterial(mat, { rim = 0 } = {}) {
  const uRim = { value: rim };
  mat.userData.rim = uRim;
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, { uField: shared.uField, uFieldRect: shared.uFieldRect, uLite: shared.uLite, uRim });
    s.vertexShader = 'varying vec3 vWP;\n' + s.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\n vWP = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    s.fragmentShader = `varying vec3 vWP; uniform float uRim; ${FIELD_GLSL}\n` + s.fragmentShader
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        reflectedLight.indirectDiffuse += fieldLight(vWP, normalize(inverseTransformDirection(normal, viewMatrix))) * diffuseColor.rgb;`)
      .replace('#include <opaque_fragment>', `
        { float e = pow(1.0 - clamp(normal.z, 0.0, 1.0), 2.5) * smoothstep(-0.3, 0.6, normal.y);
          outgoingLight += (diffuseColor.rgb * 0.7 + 0.12) * e * uRim; }
        #include <opaque_fragment>`);
  };
  mat.customProgramCacheKey = () => 'lit';
  return mat;
}

// 호수와 강: 두 겹의 잔물결이 어긋나 흐르고, 물마루에 하늘빛과 등불이 얹힌다.
export function waterMaterial() {
  const mat = new THREE.MeshStandardMaterial({ color: 0x2f6470, roughness: 0.24, metalness: 0.05 });
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, { uField: shared.uField, uFieldRect: shared.uFieldRect, uLite: shared.uLite, uTime: shared.uTime, uTex: shared.uTex });
    s.vertexShader = 'varying vec3 vWP;\n' + s.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\n vWP = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    s.fragmentShader = `precision highp sampler2DArray; uniform sampler2DArray uTex; uniform float uTime; varying vec3 vWP; float gWave; float gCrest; ${FIELD_GLSL}
      float waveAt(vec2 p){
        p += 0.5 * sin(p.yx * 0.7 + uTime * 0.35);
        float a = sin(p.x * 1.9 + p.y * 0.8 + uTime * 0.9) + sin(p.x * -1.1 + p.y * 2.3 - uTime * 0.7) + 0.6 * sin(p.x * 3.7 - p.y * 2.9 + uTime * 1.5);
        return a * 0.38;
      }\n` + s.fragmentShader
      .replace('#include <color_fragment>', `#include <color_fragment>
        gWave = waveAt(vWP.xz);
        float deep = texture(uTex, vec3(vWP.xz * 0.013 + uTime * 0.0015, 0.0)).g + texture(uTex, vec3(vWP.zx * 0.041 - uTime * 0.002, 0.0)).g - 1.0;
        diffuseColor.rgb *= 1.0 + deep * 1.5 + gWave * 0.05;
        // 물마루는 물결이 0을 지나는 가는 선. 넓은 얼룩(deep)으로 군데군데 끊는다.
        gCrest = (1.0 - smoothstep(0.0, 0.09, abs(gWave + deep * 2.0))) * smoothstep(-0.05, 0.25, deep + 0.1 * gWave);`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        { vec2 g = vec2(waveAt(vWP.xz + vec2(0.12, 0.0)) - gWave, waveAt(vWP.xz + vec2(0.0, 0.12)) - gWave);
          normal = normalize(normal - mat3(viewMatrix) * vec3(g.x, 0.0, g.y) * 0.3); }`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        vec3 lampGlow = fieldAt(vWP.xz + vec2(gWave * 0.5));
        reflectedLight.indirectDiffuse += lampGlow * diffuseColor.rgb;
        reflectedLight.indirectSpecular += (lampGlow * 0.3 + irradiance * 0.05) * gCrest;`);
  };
  mat.customProgramCacheKey = () => 'water';
  return mat;
}

// ---------------------------------------------------------------- 빛판

// 위에서 내려다본 빛의 그림. 가로등·간판·창에서 새는 빛을 원반으로 더해 그린다(카메라 없이 셰이더가 바로 자리를 정한다).
export class LightField {
  constructor(max) {
    this.max = max;
    this.n = 0;
    this.rt = new THREE.WebGLRenderTarget(FIELD_PX, FIELD_PX, { type: THREE.HalfFloatType, depthBuffer: false });
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    this.at = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4).setUsage(THREE.DynamicDrawUsage); // x, z, 반지름, 가장자리 또렷함
    this.col = new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('aAt', this.at);
    g.setAttribute('aCol', this.col);
    g.instanceCount = 0;
    const mat = new THREE.ShaderMaterial({
      uniforms: { uRect: shared.uFieldRect },
      vertexShader: `attribute vec4 aAt; attribute vec3 aCol; uniform vec3 uRect; varying vec2 vQ; varying vec3 vC; varying float vE;
        void main(){ vQ = position.xy * 1.15; vC = aCol; vE = aAt.w;
          gl_Position = vec4((aAt.xy + vQ * aAt.z - uRect.xy) / uRect.z, 0.0, 1.0); }`,
      // 가운데는 등 바로 아래라 밝고 멀수록 옅다. vE가 1이면 안전 반경 가장자리가 눈에 보이게 끊긴다(놀이에 필요한 정보).
      fragmentShader: `varying vec2 vQ; varying vec3 vC; varying float vE;
        void main(){ float r = length(vQ); float core = 1.0 / (1.0 + 5.5 * r * r);
          float soft = 1.0 - smoothstep(0.2, 1.0, r); float safe = (1.0 - smoothstep(0.9, 1.04, r));
          float a = mix(core * soft, (core * 0.85 + 0.13) * safe, vE);
          gl_FragColor = vec4(vC * a, 1.0); }`,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, depthTest: false, depthWrite: false, transparent: true,
    });
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.scene = new THREE.Scene();
    this.scene.add(this.mesh);
    this.cam = new THREE.Camera();
    this._clear = new THREE.Color();
    this.begin(0, 0);
  }

  begin(x, z) {
    shared.uFieldRect.value.set(x, z, FIELD_SPAN);
    this.n = 0;
  }

  put(x, z, r, color, k, edge = 0) {
    if (k <= 0.002 || this.n >= this.max) return;
    const c = shared.uFieldRect.value;
    if (Math.abs(x - c.x) > FIELD_SPAN + r || Math.abs(z - c.y) > FIELD_SPAN + r) return;
    const i = this.n++;
    this.at.array.set([x, z, r, edge], i * 4);
    this.col.array.set([color.r * k, color.g * k, color.b * k], i * 3);
  }

  render(renderer) {
    this.mesh.geometry.instanceCount = this.n;
    this.at.needsUpdate = true;
    this.col.needsUpdate = true;
    renderer.getClearColor(this._clear);
    const a = renderer.getClearAlpha();
    renderer.setRenderTarget(this.rt);
    renderer.setClearColor(0x000000, 1);
    renderer.clear();
    renderer.render(this.scene, this.cam);
    renderer.setClearColor(this._clear, a);
    renderer.setRenderTarget(null);
    shared.uField.value = this.rt.texture;
  }
}

// ---------------------------------------------------------------- 젖은 길의 거울

// 땅(y = MIRROR_Y)에 비친 모습을 작은 그림에 한 번 더 그린다. 바닥은 빼고 MIRROR_LAYER에 든 것만 그린다.
export class WetMirror {
  constructor() {
    this.scale = 0; // 화면 높이에 대한 비율. 0이면 끈다.
    this.rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType });
    this.cam = new THREE.OrthographicCamera();
    this.cam.layers.set(MIRROR_LAYER);
    this._p = new THREE.Vector3();
    this._d = new THREE.Vector3();
    this._old = new THREE.Color();
  }

  // 반사용 셰이더를 미리 만든다. 마른 날에 시작하면 처음 비가 오는 순간 만들게 되어 화면이 멈칫한다.
  // 화면 밖 물체까지 그리도록 잠깐 컬링을 끈다.
  warm(renderer, scene, camera, sky) {
    const culled = [];
    scene.traverse((o) => {
      if (o.frustumCulled && o.layers.isEnabled(MIRROR_LAYER)) culled.push(o);
    });
    for (const o of culled) o.frustumCulled = false;
    this.render(renderer, scene, camera, sky, true);
    for (const o of culled) o.frustumCulled = true;
  }

  render(renderer, scene, camera, sky, force = false) {
    shared.uSky.value.copy(sky);
    const on = this.scale > 0 && (force || shared.uWet.value > 0.03);
    shared.uMirrorOn.value = on ? 1 : 0;
    if (!on) return;
    const w = Math.max(4, Math.round(renderer.domElement.width * this.scale));
    const h = Math.max(4, Math.round(renderer.domElement.height * this.scale));
    if (this.rt.width !== w || this.rt.height !== h) this.rt.setSize(w, h);
    const c = this.cam;
    c.left = camera.left; c.right = camera.right; c.top = camera.top; c.bottom = camera.bottom;
    c.near = camera.near; c.far = camera.far;
    c.updateProjectionMatrix();
    camera.getWorldDirection(this._d);
    const p = c.position.copy(camera.position);
    p.y = 2 * MIRROR_Y - p.y;
    this._d.y *= -1;
    c.up.set(0, 1, 0);
    c.lookAt(this._p.copy(p).add(this._d));
    c.updateMatrixWorld();
    shared.uMirrorM.value.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1).multiply(c.projectionMatrix).multiply(c.matrixWorldInverse);
    // 그림자는 본 화면을 그릴 때 갱신한다(여기서는 직전 것을 쓴다). 그러지 않으면 그림자를 두 번 그린다.
    const auto = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false;
    renderer.getClearColor(this._old);
    renderer.setClearColor(sky, 1);
    shared.uMirror.value = blankMirror;
    renderer.setRenderTarget(this.rt);
    renderer.clear();
    renderer.render(scene, c);
    renderer.setRenderTarget(null);
    renderer.setClearColor(this._old, 1);
    renderer.shadowMap.autoUpdate = auto;
    shared.uMirror.value = this.rt.texture;
  }
}
const blankMirror = shared.uMirror.value;

// 물체와 그 아래 전부가 바닥에 비치게 한다.
export function mirrored(obj) {
  obj.traverse((o) => o.layers.enable(MIRROR_LAYER));
  return obj;
}

// ---------------------------------------------------------------- 바닥 그늘

// 건물·차·나무 밑동 둘레의 땅을 어둡게 하는 그림. 충돌체 모양을 칠하고 흐린다(마을을 지을 때 한 번).
export function bakeGroundShade(colliders, half = 90, size = 1024) {
  const a = new Float32Array(size * size);
  const px = size / (2 * half);
  const at = (v) => (v + half) * px;
  for (const c of colliders) {
    const r = c.t === 1 ? c.r * 1.15 : 0;
    const [x0, x1, z0, z1] = c.t === 0 ? [c.x0, c.x1, c.z0, c.z1] : [c.x - r, c.x + r, c.z - r, c.z + r];
    const thin = c.t === 0 && Math.min(x1 - x0, z1 - z0) < 0.5;
    const v = thin ? 0.4 : 1;
    for (let j = Math.max(0, Math.floor(at(z0))); j <= Math.min(size - 1, Math.floor(at(z1))); j++) {
      for (let i = Math.max(0, Math.floor(at(x0))); i <= Math.min(size - 1, Math.floor(at(x1))); i++) {
        a[j * size + i] = Math.max(a[j * size + i], v);
      }
    }
  }
  // 상자 흐림을 가로·세로 두 번씩: 가까운 틈은 진하고 1m 남짓에서 사라진다
  const tmp = new Float32Array(size * size);
  const R = Math.max(1, Math.round(0.62 * px));
  const pass = (src, dst, step, line) => {
    for (let l = 0; l < size; l++) {
      let sum = 0;
      const o = l * line;
      for (let k = -R; k <= R; k++) sum += src[o + Math.min(size - 1, Math.max(0, k)) * step];
      for (let k = 0; k < size; k++) {
        dst[o + k * step] = sum / (2 * R + 1);
        sum += src[o + Math.min(size - 1, k + R + 1) * step] - src[o + Math.max(0, k - R) * step];
      }
    }
  };
  for (let n = 0; n < 2; n++) {
    pass(a, tmp, 1, size);
    pass(tmp, a, size, 1);
  }
  const out = new Uint8Array(size * size);
  for (let i = 0; i < out.length; i++) out[i] = 255 * (1 - Math.min(1, a[i] * 1.25));
  const t = new THREE.DataTexture(out, size, size, THREE.RedFormat);
  t.magFilter = t.minFilter = THREE.LinearFilter;
  t.unpackAlignment = 1;
  t.needsUpdate = true;
  shared.uAO.value = t;
  shared.uAOHalf.value = half;
}
