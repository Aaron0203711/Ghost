// 사람 모양 캐릭터 모델 (절차적 생성). 실제 사람 비율(약 1.75m)에
// 관절(어깨·팔꿈치·손목, 엉덩이·무릎)과 얼굴(눈·눈썹·코·귀·입), 머리 모양, 옷 디테일을 갖춘다.
// 생존자 5명은 피부·머리·옷이 서로 다르고, 술래는 직업마다 의상과 소품이 다르다.
import * as THREE from 'three';
import { canvasTexture, noise } from './textures.js';

// ───────────── 재질 ─────────────

/** 옷감 질감 (색은 재질 색으로 곱해진다) */
const fabricTex = () =>
  canvasTexture('fabric', 64, 64, (g, w, h) => {
    g.fillStyle = '#d8d8d8';
    g.fillRect(0, 0, w, h);
    for (let y = 0; y < h; y += 2) {
      g.fillStyle = `rgba(0,0,0,${0.05 + Math.random() * 0.05})`;
      g.fillRect(0, y, w, 1);
    }
    for (let x = 0; x < w; x += 2) {
      g.fillStyle = `rgba(255,255,255,${0.04 + Math.random() * 0.04})`;
      g.fillRect(x, 0, 1, h);
    }
    noise(g, w, h, 0.12, 300);
  });

const cloth = (color, rough = 0.9) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: 0, map: fabricTex() });
const skinMat = (color) => new THREE.MeshStandardMaterial({ color, roughness: 0.62, metalness: 0 });
const solid = (color, rough = 0.6, metal = 0) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal });

const capsule = (r, len, seg = 8) => new THREE.CapsuleGeometry(r, len, 4, seg);
const mesh = (geo, mat, x = 0, y = 0, z = 0) => {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  return m;
};

// ───────────── 생존자 외형 5가지 ─────────────

export const SURVIVOR_LOOKS = [
  // 파란 후드티, 짧은 검은 머리
  { skin: '#e8c4a0', hair: '#1d1712', hairStyle: 'short', top: 'hoodie', topColor: '#3566b8', pants: '#2b3140', shoes: '#e9e9e9' },
  // 노란 우비 같은 재킷, 단발
  { skin: '#f0d1b4', hair: '#5a3a22', hairStyle: 'bob', top: 'jacket', topColor: '#d9a21f', pants: '#3a3f4b', shoes: '#4a2f22' },
  // 초록 티셔츠, 야구모자
  { skin: '#c99a73', hair: '#141110', hairStyle: 'cap', top: 'tshirt', topColor: '#3c9a60', pants: '#5a4a3a', shoes: '#2a2a2a', capColor: '#1f2a44' },
  // 분홍 셔츠, 포니테일
  { skin: '#f3d6be', hair: '#7a4a2a', hairStyle: 'ponytail', top: 'shirt', topColor: '#c85a9c', pants: '#22273a', shoes: '#f0f0f0' },
  // 보라 재킷, 곱슬머리
  { skin: '#8d5f45', hair: '#0f0c0b', hairStyle: 'curly', top: 'jacket', topColor: '#7a52c8', pants: '#33302e', shoes: '#b23a3a' },
];

// ───────────── 기본 인체 ─────────────

/**
 * 사람 모델을 만든다. 발바닥이 원점, 얼굴이 -z 방향.
 * spec: { skin, topColor, pants, shoes, sleeves('short'|'long'), hairStyle, hair, ... }
 * 반환: { root, parts } — parts에는 관절 피벗(armL/armR 어깨, elbowL/R, handL/R, legL/R 엉덩이, kneeL/R, head, chest)
 */
export function buildHumanoid(spec) {
  const root = new THREE.Group();
  const P = {};
  const skin = skinMat(spec.skin);
  const top = cloth(spec.topColor);
  const pants = cloth(spec.pants, 0.95);
  const shoes = solid(spec.shoes || '#222', 0.7);
  const sole = solid('#1a1a1a', 0.9);
  const longSleeves = spec.sleeves !== 'short';

  // 골반과 몸통 (허리→가슴→어깨 곡선)
  const hips = mesh(new THREE.SphereGeometry(0.17, 14, 10), pants, 0, 0.95, 0);
  hips.scale.set(1.05, 0.55, 0.7);
  root.add(hips);
  const torsoProfile = [
    [0.0, 0.0],
    [0.155, 0.0],
    [0.15, 0.08],
    [0.155, 0.18],
    [0.185, 0.32],
    [0.195, 0.4],
    [0.17, 0.47],
    [0.1, 0.52],
    [0.0, 0.53],
  ].map(([r, y]) => new THREE.Vector2(r, y));
  const torso = mesh(new THREE.LatheGeometry(torsoProfile, 18), top, 0, 0.95, 0);
  torso.scale.z = 0.68;
  root.add(torso);
  P.chest = torso;

  // 목과 머리
  root.add(mesh(new THREE.CylinderGeometry(0.048, 0.055, 0.12, 10), skin, 0, 1.51, 0));
  const head = new THREE.Group();
  head.position.set(0, 1.56, 0);
  root.add(head);
  P.head = head;
  const skull = mesh(new THREE.SphereGeometry(0.105, 18, 14), skin, 0, 0.09, 0);
  skull.scale.set(0.92, 1.13, 1.0);
  const jaw = mesh(new THREE.SphereGeometry(0.08, 14, 10), skin, 0, 0.035, -0.022);
  jaw.scale.set(0.95, 0.85, 1.0);
  head.add(skull, jaw);
  if (!spec.noFace) addFace(head, spec);
  addHair(head, spec);

  // 팔: 어깨 피벗 → 위팔 → 팔꿈치 → 아래팔 → 손목 → 손
  const arm = (side) => {
    const shoulder = new THREE.Group();
    shoulder.position.set(0.215 * side, 1.4, 0);
    const deltoid = mesh(new THREE.SphereGeometry(0.054, 10, 8), top, 0, -0.015, 0);
    const upper = mesh(capsule(0.048, 0.2), top, 0, -0.14, 0);
    const elbow = new THREE.Group();
    elbow.position.y = -0.28;
    const forearm = mesh(capsule(0.04, 0.19), longSleeves ? top : skin, 0, -0.13, 0);
    if (longSleeves) elbow.add(mesh(new THREE.CylinderGeometry(0.044, 0.044, 0.035, 10), top, 0, -0.24, 0)); // 소매 끝
    const hand = new THREE.Group();
    hand.position.y = -0.27;
    const palm = mesh(new THREE.BoxGeometry(0.075, 0.09, 0.03), skin, 0, -0.045, 0);
    const fingers = mesh(new THREE.BoxGeometry(0.07, 0.05, 0.026), skin, 0, -0.11, -0.004);
    fingers.rotation.x = 0.25;
    const thumb = mesh(capsule(0.012, 0.035), skin, -0.04 * side, -0.04, -0.015);
    thumb.rotation.z = 0.5 * side;
    hand.add(palm, fingers, thumb);
    elbow.add(forearm, hand);
    shoulder.add(deltoid, upper, elbow);
    root.add(shoulder);
    return { shoulder, elbow, hand };
  };
  const L = arm(-1);
  const R = arm(1);
  Object.assign(P, { armL: L.shoulder, armR: R.shoulder, elbowL: L.elbow, elbowR: R.elbow, handL: L.hand, handR: R.hand });

  // 다리: 엉덩이 피벗 → 허벅지 → 무릎 → 정강이 → 신발
  const leg = (side) => {
    const hip = new THREE.Group();
    hip.position.set(0.095 * side, 0.92, 0);
    const thigh = mesh(capsule(0.072, 0.3), pants, 0, -0.21, 0);
    const knee = new THREE.Group();
    knee.position.y = -0.43;
    const shin = mesh(capsule(0.056, 0.32), pants, 0, -0.2, 0);
    const shoe = mesh(new THREE.BoxGeometry(0.105, 0.075, 0.25), shoes, 0, -0.43, -0.045);
    const toe = mesh(new THREE.SphereGeometry(0.053, 10, 8), shoes, 0, -0.44, -0.16);
    toe.scale.set(1, 0.7, 1);
    const soleM = mesh(new THREE.BoxGeometry(0.11, 0.02, 0.27), sole, 0, -0.47, -0.05);
    knee.add(shin, shoe, toe, soleM);
    hip.add(thigh, knee);
    root.add(hip);
    return { hip, knee };
  };
  const LL = leg(-1);
  const RL = leg(1);
  Object.assign(P, { legL: LL.hip, legR: RL.hip, kneeL: LL.knee, kneeR: RL.knee });

  // 옷 디테일
  const belt = mesh(new THREE.TorusGeometry(0.155, 0.014, 6, 24), solid('#2a2420', 0.6), 0, 0.98, 0);
  belt.rotation.x = Math.PI / 2;
  belt.scale.y = 0.68;
  root.add(belt);
  addTopDetails(root, spec, top);

  return { root, parts: P, materials: { skin, top, pants } };
}

function addFace(head, spec) {
  const white = solid('#f4f1ea', 0.3);
  const iris = solid(spec.eyes || '#3a2a1e', 0.2);
  const brow = solid(spec.hair || '#222', 0.9);
  for (const s of [-1, 1]) {
    const eye = mesh(new THREE.SphereGeometry(0.017, 10, 8), white, 0.037 * s, 0.105, -0.088);
    const pupil = mesh(new THREE.SphereGeometry(0.009, 8, 6), iris, 0.037 * s, 0.105, -0.102);
    const b = mesh(new THREE.BoxGeometry(0.035, 0.008, 0.01), brow, 0.038 * s, 0.13, -0.093);
    b.rotation.z = -0.12 * s;
    const ear = mesh(new THREE.SphereGeometry(0.028, 8, 6), head.children[0].material, 0.097 * s, 0.09, 0.005);
    ear.scale.set(0.45, 1, 0.75);
    head.add(eye, pupil, b, ear);
  }
  const nose = mesh(new THREE.ConeGeometry(0.016, 0.045, 8), head.children[0].material, 0, 0.078, -0.107);
  nose.rotation.x = -Math.PI / 2 + 0.35;
  const mouth = mesh(new THREE.BoxGeometry(0.04, 0.007, 0.01), solid('#8a4a42', 0.6), 0, 0.035, -0.098);
  head.add(nose, mouth);
}

function addHair(head, spec) {
  if (!spec.hairStyle || spec.hairStyle === 'none') return;
  const hm = solid(spec.hair, 0.85);
  // 머리 덮개를 뒤로 기울여 앞머리 선은 이마 위, 뒷머리는 목덜미까지 오게 한다
  const cap = (scale = 1.06, thetaLen = Math.PI / 2.1) => {
    const m = mesh(new THREE.SphereGeometry(0.108, 16, 12, 0, Math.PI * 2, 0, thetaLen), hm, 0, 0.11, 0.01);
    m.scale.set(0.95 * scale, 1.15 * scale, 1.05 * scale);
    m.rotation.x = -0.45;
    return m;
  };
  switch (spec.hairStyle) {
    case 'short':
      head.add(cap());
      break;
    case 'bob': {
      head.add(cap(1.1, Math.PI / 1.7));
      const back = mesh(new THREE.BoxGeometry(0.2, 0.13, 0.08), hm, 0, 0.06, 0.06);
      head.add(back);
      for (const s of [-1, 1]) head.add(mesh(new THREE.BoxGeometry(0.03, 0.13, 0.1), hm, 0.095 * s, 0.07, 0.01)); // 옆머리
      break;
    }
    case 'ponytail': {
      head.add(cap(1.07));
      const tail = mesh(capsule(0.03, 0.14), hm, 0, 0.05, 0.12);
      tail.rotation.x = 0.4;
      head.add(tail);
      break;
    }
    case 'curly':
      head.add(cap(1.12, Math.PI / 1.9));
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * Math.PI * 2;
        head.add(mesh(new THREE.SphereGeometry(0.035, 6, 5), hm, Math.cos(a) * 0.085, 0.16 + Math.sin(i) * 0.02, Math.sin(a) * 0.085));
      }
      break;
    case 'cap': {
      head.add(cap(1.02, Math.PI / 2.4));
      const cm = cloth(spec.capColor || '#223');
      const c = mesh(new THREE.SphereGeometry(0.112, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2), cm, 0, 0.12, 0.005);
      c.scale.set(0.97, 0.9, 1.05);
      const brim = mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.012, 16, 1, false, Math.PI / 2, Math.PI), cm, 0, 0.13, -0.09);
      brim.scale.z = 1.2;
      head.add(c, brim);
      break;
    }
    default:
      head.add(cap());
  }
}

function addTopDetails(root, spec, top) {
  const darker = new THREE.Color(spec.topColor).multiplyScalar(0.7);
  const trim = cloth(`#${darker.getHexString()}`);
  switch (spec.top) {
    case 'hoodie': {
      // 후드와 앞주머니, 끈
      const hood = mesh(new THREE.TorusGeometry(0.1, 0.04, 8, 16, Math.PI), trim, 0, 1.46, 0.06);
      hood.rotation.x = -0.3;
      const pocket = mesh(new THREE.BoxGeometry(0.2, 0.09, 0.02), trim, 0, 1.08, -0.104);
      root.add(hood, pocket);
      for (const s of [-1, 1]) root.add(mesh(new THREE.CylinderGeometry(0.004, 0.004, 0.12, 4), solid('#eee'), 0.03 * s, 1.37, -0.115));
      break;
    }
    case 'jacket': {
      // 지퍼와 깃
      root.add(mesh(new THREE.BoxGeometry(0.012, 0.42, 0.01), solid('#bbb', 0.3, 0.6), 0, 1.2, -0.125));
      for (const s of [-1, 1]) {
        const collar = mesh(new THREE.BoxGeometry(0.09, 0.06, 0.02), trim, 0.06 * s, 1.44, -0.08);
        collar.rotation.z = 0.5 * s;
        root.add(collar);
      }
      break;
    }
    case 'shirt': {
      // 셔츠 깃과 단추
      for (const s of [-1, 1]) {
        const collar = mesh(new THREE.BoxGeometry(0.07, 0.04, 0.015), solid('#f4f4f4'), 0.045 * s, 1.45, -0.075);
        collar.rotation.z = 0.6 * s;
        root.add(collar);
      }
      for (let i = 0; i < 4; i++) root.add(mesh(new THREE.SphereGeometry(0.008, 6, 4), solid('#f4f4f4'), 0, 1.38 - i * 0.09, -0.128));
      break;
    }
    case 'tshirt':
    default: {
      const neck = mesh(new THREE.TorusGeometry(0.055, 0.01, 6, 16), trim, 0, 1.46, -0.01);
      neck.rotation.x = Math.PI / 2;
      root.add(neck);
    }
  }
}

// ───────────── 술래 눈빛 ─────────────

const eyeHalo = () =>
  canvasTexture(
    'eye-halo',
    32,
    32,
    (g, w, h) => {
      const grd = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
      grd.addColorStop(0, 'rgba(255,255,255,0.9)');
      grd.addColorStop(0.35, 'rgba(255,255,255,0.35)');
      grd.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = grd;
      g.fillRect(0, 0, w, h);
    },
    { repeat: false },
  );

/**
 * 살짝 빛나는 눈: 빛나는 눈동자 + 작은 빛 번짐.
 * h.glow 목록에 넣어 두면 아바타가 켜고 끈다 (저격수는 조준하는 동안 끔).
 * points: 머리 기준 [x, y, z] 목록, size: 눈동자 반지름
 */
function addGlowEyes(h, points, color, size = 0.011) {
  h.glow = h.glow || [];
  const on = new THREE.Color(color);
  for (const [x, y, z] of points) {
    const pupil = mesh(new THREE.SphereGeometry(size, 8, 6), new THREE.MeshBasicMaterial({ color: on }), x, y, z);
    const halo = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: eyeHalo(), color: on, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending }),
    );
    halo.material.userData.keepOpacity = true; // 반투명 처리(setGhost)에서 제외
    halo.position.set(x, y, z - 0.004);
    halo.scale.setScalar(size * 7);
    h.parts.head.add(pupil, halo);
    h.glow.push({ mesh: pupil, halo, on, off: new THREE.Color('#1a1a1a') });
  }
}

// 얼굴이 있는 직업의 눈 위치 (흰자 바로 앞)
const FACE_EYES = [
  [-0.037, 0.105, -0.104],
  [0.037, 0.105, -0.104],
];

// ───────────── 직업별 술래 의상 ─────────────

const HUNTER_SPECS = {
  maniac: { skin: '#a8322a', topColor: '#4a443c', pants: '#2a2622', shoes: '#1e1a16', hairStyle: 'none', top: 'tshirt', noFace: true },
  assassin: { skin: '#d9b38f', topColor: '#1c2230', pants: '#141822', shoes: '#111', hairStyle: 'none', top: 'jacket', eyes: '#111' },
  sniper: { skin: '#c99a73', topColor: '#3e4a33', pants: '#2c3326', shoes: '#2a2018', hairStyle: 'none', top: 'jacket' },
  captain: { skin: '#d7b089', topColor: '#1f2f5a', pants: '#2b2420', shoes: '#140f0b', hairStyle: 'short', hair: '#3a2a1e', top: 'jacket' },
  ghost: { skin: '#eef3f8', topColor: '#dfe6ee', pants: '#dfe6ee', shoes: '#dfe6ee', hairStyle: 'none', top: 'tshirt', noFace: true },
  skinwalker: { skin: '#d9a58e', topColor: '#c79a86', pants: '#7a4f3f', shoes: '#3a2418', hairStyle: 'none', top: 'tshirt', noFace: true },
  sprinter: { skin: '#e3b98f', topColor: '#c8282d', pants: '#1c1c22', shoes: '#f2f2f2', hairStyle: 'short', hair: '#1b1410', top: 'jacket' },
  clown: { skin: '#f4f1ea', topColor: '#e0393e', pants: '#2f6fd6', shoes: '#e0393e', hairStyle: 'curly', hair: '#ff7a1a', top: 'tshirt', eyes: '#111' },
  // 익사자: 옛날 잠수복 (누런 캔버스 천, 놋쇠 투구, 납 신발)
  drowned: { skin: '#7d8f86', topColor: '#7a6d52', pants: '#6e6249', shoes: '#2e2c2a', hairStyle: 'none', top: 'jacket', noFace: true },
  // 팔척귀신: 아주 큰 키, 하얀 원피스, 챙 넓은 하얀 모자, 얼굴을 가린 긴 검은 머리
  palcheok: { skin: '#e9e6e1', topColor: '#f2f0ea', pants: '#f2f0ea', shoes: '#e9e6e1', hairStyle: 'none', top: 'tshirt', noFace: true, sleeves: 'short' },
  // 살덩이: 껍질이 벗겨진 듯한 붉은 고깃덩이, 온몸에서 점액이 흘러내림
  flesh: { skin: '#b4474b', topColor: '#9a3439', pants: '#7c2a2f', shoes: '#5e2024', hairStyle: 'none', top: 'tshirt', noFace: true, sleeves: 'short' },
  // 파묘자: 흙 묻은 낡은 작업복, 챙 넓은 모자, 창백한 얼굴, 허리춤의 등불
  gravedigger: { skin: '#b9b2a2', topColor: '#3b352c', pants: '#2c2822', shoes: '#1d1914', hairStyle: 'none', top: 'jacket', eyes: '#111' },
  // 무덤에서 나온 좀비: 썩은 초록빛 피부, 해진 수의
  zombie: { skin: '#7f9468', topColor: '#8c8572', pants: '#5d5848', shoes: '#3a352c', hairStyle: 'none', top: 'tshirt', noFace: true, sleeves: 'short' },
};

/** 좀비 피부색 (생존자가 좀비가 되면 그 생존자의 옷 그대로 피부만 바뀜) */
export const ZOMBIE_SKIN = '#7f9468';

/** 좀비 얼굴: 퀭한 눈자위, 빛나는 붉은 눈, 벌어진 입. 옷에 흙 얼룩 */
export function dressZombie(h) {
  const { head } = h.parts;
  const dark = solid('#2c2a1e', 0.8);
  for (const s of [-1, 1]) head.add(mesh(new THREE.SphereGeometry(0.024, 8, 6), dark, 0.037 * s, 0.103, -0.094));
  head.add(mesh(new THREE.BoxGeometry(0.05, 0.03, 0.02), solid('#3a1a14', 0.7), 0, 0.03, -0.1));
  addGlowEyes(h, FACE_EYES, '#ff3b2a', 0.009);
  const dirt = solid('#4a3f2c', 1);
  for (let i = 0; i < 7; i++) {
    h.root.add(mesh(new THREE.SphereGeometry(0.03 + (i % 3) * 0.01, 6, 4), dirt, (((i * 41) % 9) / 9 - 0.5) * 0.32, 0.9 + ((i * 29) % 9) * 0.06, i % 2 ? -0.12 : 0.12));
  }
}

export function hunterSpec(cls) {
  return { sleeves: 'long', ...(HUNTER_SPECS[cls] || HUNTER_SPECS.maniac) };
}

/** 직업별 머리·몸 소품 */
export function dressHunter(cls, h) {
  const { head } = h.parts;
  const root = h.root;
  switch (cls) {
    case 'maniac': {
      // 도깨비 탈: 붉은 얼굴, 뿔, 송곳니, 노란 눈 / 찢어진 작업복과 피 얼룩
      const maskMat = solid('#b0261e', 0.5);
      const mask = mesh(new THREE.SphereGeometry(0.1, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.62), maskMat, 0, 0.08, -0.03);
      mask.rotation.x = -Math.PI / 2;
      mask.scale.set(1, 1, 1.15);
      head.add(mask);
      for (const s of [-1, 1]) {
        const horn = mesh(new THREE.ConeGeometry(0.022, 0.12, 8), solid('#e8dcc0', 0.4), 0.055 * s, 0.22, -0.01);
        horn.rotation.z = -0.35 * s;
        const fang = mesh(new THREE.ConeGeometry(0.008, 0.03, 5), solid('#f4efe0', 0.3), 0.022 * s, 0.03, -0.108);
        fang.rotation.x = Math.PI;
        head.add(horn, fang);
      }
      addGlowEyes(h, [
        [-0.038, 0.11, -0.113],
        [0.038, 0.11, -0.113],
      ], '#ffd23a', 0.016);
      const brows = mesh(new THREE.BoxGeometry(0.1, 0.02, 0.02), solid('#2a0a08'), 0, 0.14, -0.11);
      const hair = mesh(new THREE.SphereGeometry(0.11, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2.2), solid('#141010', 0.9), 0, 0.12, 0.02);
      head.add(brows, hair);
      for (let i = 0; i < 5; i++) {
        root.add(mesh(new THREE.SphereGeometry(0.02 + Math.random() * 0.03, 6, 4), solid('#5a0d0a', 0.4), (Math.random() - 0.5) * 0.25, 1.05 + Math.random() * 0.35, -0.12));
      }
      break;
    }
    case 'assassin': {
      const navy = cloth('#1c2230');
      const hood = mesh(new THREE.SphereGeometry(0.118, 16, 12, 0, Math.PI * 2, 0, Math.PI / 1.85), navy, 0, 0.1, 0.01);
      hood.scale.set(0.96, 1.12, 1.05);
      const maskM = mesh(new THREE.BoxGeometry(0.18, 0.08, 0.12), navy, 0, 0.05, -0.045);
      const band = mesh(new THREE.TorusGeometry(0.108, 0.012, 6, 20), cloth('#b3262b'), 0, 0.15, 0);
      band.rotation.x = Math.PI / 2;
      const tail = mesh(new THREE.BoxGeometry(0.03, 0.18, 0.01), cloth('#b3262b'), 0.03, 0.08, 0.12);
      tail.rotation.z = 0.3;
      head.add(hood, maskM, band, tail);
      addGlowEyes(h, FACE_EYES, '#ff4a4a');
      // 허리 띠와 쿠나이 주머니
      root.add(mesh(new THREE.BoxGeometry(0.09, 0.07, 0.04), cloth('#2a2f3c'), 0.12, 0.96, -0.1));
      break;
    }
    case 'sniper': {
      const olive = cloth('#2c3326');
      const capM = mesh(new THREE.SphereGeometry(0.114, 14, 10, 0, Math.PI * 2, 0, Math.PI / 2), olive, 0, 0.13, 0);
      const balaclava = mesh(new THREE.SphereGeometry(0.108, 14, 10), olive, 0, 0.07, 0.004);
      balaclava.scale.set(0.95, 0.9, 1.0);
      const goggles = mesh(new THREE.BoxGeometry(0.17, 0.035, 0.03), new THREE.MeshBasicMaterial({ color: '#ff3b2f' }), 0, 0.11, -0.1);
      head.add(capM, balaclava, goggles);
      addGlowEyes(h, [
        [-0.04, 0.11, -0.117],
        [0.04, 0.11, -0.117],
      ], '#ff3b2f', 0.012);
      h.glow.push({ mesh: goggles, on: new THREE.Color('#ff3b2f'), off: new THREE.Color('#2a1210') });
      // 전술 조끼와 탄약 주머니
      root.add(mesh(new THREE.BoxGeometry(0.34, 0.3, 0.06), cloth('#3a4430'), 0, 1.22, -0.1));
      for (const x of [-0.1, 0, 0.1]) root.add(mesh(new THREE.BoxGeometry(0.07, 0.08, 0.04), cloth('#2a3022'), x, 1.12, -0.14));
      break;
    }
    case 'captain': {
      const black = solid('#15151a', 0.8);
      const brim = mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.02, 3), black, 0, 0.21, 0);
      const crown = mesh(new THREE.CylinderGeometry(0.085, 0.11, 0.1, 14), black, 0, 0.27, 0);
      const trimHat = mesh(new THREE.TorusGeometry(0.105, 0.007, 4, 18), solid('#c9a23a', 0.3, 0.8), 0, 0.225, 0);
      trimHat.rotation.x = Math.PI / 2;
      const beard = mesh(new THREE.SphereGeometry(0.08, 12, 8), solid('#3a2a1e', 0.95), 0, 0.02, -0.06);
      beard.scale.set(1, 1.2, 0.8);
      const patch = mesh(new THREE.BoxGeometry(0.04, 0.035, 0.01), solid('#111'), 0.037, 0.105, -0.107);
      const strap = mesh(new THREE.TorusGeometry(0.1, 0.004, 4, 20), solid('#111'), 0, 0.12, 0);
      strap.rotation.set(Math.PI / 2, 0.4, 0);
      head.add(brim, crown, trimHat, beard, patch, strap);
      addGlowEyes(h, [FACE_EYES[0]], '#ffb347'); // 안대 없는 왼쪽 눈만
      // 코트 자락, 금 단추, 견장
      const gold = solid('#c9a23a', 0.3, 0.8);
      for (let i = 0; i < 5; i++) for (const s of [-1, 1]) root.add(mesh(new THREE.SphereGeometry(0.01, 6, 4), gold, 0.05 * s, 1.38 - i * 0.08, -0.13));
      for (const s of [-1, 1]) {
        root.add(mesh(new THREE.BoxGeometry(0.1, 0.02, 0.09), gold, 0.2 * s, 1.47, 0));
        const tail = mesh(new THREE.BoxGeometry(0.13, 0.42, 0.03), cloth('#1f2f5a'), 0.08 * s, 0.82, 0.1);
        tail.rotation.x = -0.12;
        root.add(tail);
      }
      break;
    }
    case 'ghost': {
      // 텅 빈 검은 눈구멍과 벌린 입, 너덜너덜한 천 자락
      const hole = solid('#05070c', 1);
      for (const s of [-1, 1]) {
        const e = mesh(new THREE.SphereGeometry(0.028, 10, 8), hole, 0.04 * s, 0.11, -0.092);
        addGlowEyes(h, [[0.04 * s, 0.11, -0.112]], '#a8e4ff', 0.01); // 눈구멍 속 창백한 빛
        e.scale.set(1, 1.5, 0.6);
        head.add(e);
      }
      const mouth = mesh(new THREE.SphereGeometry(0.03, 10, 8), hole, 0, 0.03, -0.094);
      mouth.scale.set(0.8, 1.7, 0.5);
      head.add(mouth);
      const profile = [];
      for (let i = 0; i <= 10; i++) profile.push(new THREE.Vector2(0.12 + i * 0.022, 1.45 - i * 0.11));
      const sheetGeo = new THREE.LatheGeometry(profile, 24);
      // 아랫단을 들쭉날쭉하게
      const pos = sheetGeo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        if (pos.getY(i) < 0.5) pos.setY(i, pos.getY(i) + Math.sin(i * 1.7) * 0.06);
      }
      sheetGeo.computeVertexNormals();
      root.add(mesh(sheetGeo, new THREE.MeshStandardMaterial({ color: '#dfe6ee', roughness: 0.9, side: THREE.DoubleSide }), 0, 0, 0));
      h.parts.legL.visible = false;
      h.parts.legR.visible = false;
      break;
    }
    case 'skinwalker': {
      // 꿰맨 가죽 얼굴, 짝짝이 눈, 찢어진 입 / 몸 곳곳의 다른 색 가죽 조각과 바늘땀
      const stitch = solid('#3a1a14', 0.9);
      for (const [x, y, rz, len] of [
        [-0.03, 0.14, 0.3, 0.1],
        [0.04, 0.06, -0.5, 0.12],
        [0, 0.17, 1.4, 0.08],
        [-0.05, 0.02, 0.9, 0.06],
      ]) {
        const st = mesh(new THREE.BoxGeometry(len, 0.006, 0.006), stitch, x, y, -0.104);
        st.rotation.z = rz;
        head.add(st);
      }
      head.add(mesh(new THREE.SphereGeometry(0.026, 10, 8), solid('#f2efe4', 0.2), 0.038, 0.105, -0.092));
      head.add(mesh(new THREE.SphereGeometry(0.008, 6, 4), solid('#111'), 0.038, 0.105, -0.117));
      head.add(mesh(new THREE.SphereGeometry(0.013, 8, 6), solid('#111'), -0.036, 0.1, -0.1));
      addGlowEyes(h, [
        [0.038, 0.105, -0.118],
        [-0.036, 0.1, -0.112],
      ], '#9dff6a', 0.009); // 짝짝이 눈에 병든 초록빛
      const mouth = mesh(new THREE.BoxGeometry(0.08, 0.01, 0.01), solid('#4a0e0a'), 0.01, 0.035, -0.1);
      mouth.rotation.z = 0.15;
      head.add(mouth);
      const hair = mesh(new THREE.SphereGeometry(0.11, 12, 8, 0, Math.PI * 1.3, 0, Math.PI / 2.4), solid('#3a2a20', 0.95), 0, 0.12, 0);
      head.add(hair);
      const patchColors = ['#b98670', '#e0b39c', '#a06a55', '#d1957c'];
      for (let i = 0; i < 7; i++) {
        const p = mesh(new THREE.BoxGeometry(0.08 + Math.random() * 0.06, 0.07 + Math.random() * 0.05, 0.01), solid(patchColors[i % 4], 0.7), (Math.random() - 0.5) * 0.24, 1.0 + Math.random() * 0.4, -0.128);
        root.add(p);
      }
      break;
    }
    case 'sprinter': {
      const band = mesh(new THREE.TorusGeometry(0.106, 0.012, 6, 20), cloth('#f2f2f2'), 0, 0.15, 0);
      band.rotation.x = Math.PI / 2;
      head.add(band);
      addGlowEyes(h, FACE_EYES, '#ff9a3c');
      // 운동복 흰 줄
      for (const s of [-1, 1]) {
        root.add(mesh(new THREE.BoxGeometry(0.012, 0.45, 0.012), cloth('#f2f2f2'), 0.19 * s, 1.2, 0));
        const legStripe = mesh(new THREE.BoxGeometry(0.012, 0.7, 0.012), cloth('#f2f2f2'), 0.073 * s * 1.0, -0.35, 0);
        (s < 0 ? h.parts.legL : h.parts.legR).add(legStripe);
      }
      root.add(mesh(new THREE.BoxGeometry(0.05, 0.06, 0.01), cloth('#f2f2f2'), 0.08, 1.33, -0.13)); // 등번호 대신 가슴 로고
      break;
    }
    case 'clown': {
      // 하얀 분장 얼굴, 빨간 코, 크게 웃는 입, 별 모양 눈 화장, 주름 깃(러프), 고깔모자와 방울 단추
      head.add(mesh(new THREE.SphereGeometry(0.024, 12, 10), solid('#e0201a', 0.3), 0, 0.08, -0.115));
      const smile = mesh(new THREE.TorusGeometry(0.045, 0.008, 6, 16, Math.PI), solid('#c2121a', 0.4), 0, 0.05, -0.097);
      smile.rotation.z = Math.PI;
      head.add(smile);
      for (const s of [-1, 1]) {
        const paint = mesh(new THREE.BoxGeometry(0.008, 0.05, 0.004), solid('#2a3fbf'), 0.037 * s, 0.105, -0.104);
        head.add(paint);
      }
      addGlowEyes(h, FACE_EYES, '#7dff6a');
      const hat = mesh(new THREE.ConeGeometry(0.06, 0.2, 12), cloth('#f2c230'), 0.02, 0.29, 0.01);
      hat.rotation.z = -0.2;
      const pom = mesh(new THREE.SphereGeometry(0.025, 8, 6), solid('#2fb35a'), 0.04, 0.39, 0.01);
      head.add(hat, pom);
      const ruffColors = ['#ffffff', '#f2c230', '#2fb35a', '#2f6fd6'];
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        root.add(mesh(new THREE.SphereGeometry(0.045, 8, 6), solid(ruffColors[i % 4], 0.8), Math.cos(a) * 0.13, 1.47, Math.sin(a) * 0.1));
      }
      for (let i = 0; i < 3; i++) root.add(mesh(new THREE.SphereGeometry(0.026, 8, 6), solid(ruffColors[(i + 1) % 4]), 0, 1.33 - i * 0.12, -0.13));
      // 커다란 신발
      for (const leg of [h.parts.kneeL, h.parts.kneeR]) {
        const big = mesh(new THREE.SphereGeometry(0.09, 10, 8), solid('#e0393e', 0.5), 0, -0.44, -0.12);
        big.scale.set(1, 0.55, 1.7);
        leg.add(big);
      }
      break;
    }
    case 'drowned': {
      // 옛날 잠수복: 커다란 놋쇠 투구(앞·양옆 둥근 창), 어깨 위 놋쇠 가슴판과 볼트, 등 공기 호스, 납 벨트와 납 신발, 미역
      const brass = solid('#b08a3e', 0.35, 0.85);
      const copper = solid('#8a5a32', 0.4, 0.8);
      const glass = new THREE.MeshStandardMaterial({ color: '#1c3a36', roughness: 0.1, metalness: 0.2, transparent: true, opacity: 0.85 });
      const helmet = mesh(new THREE.SphereGeometry(0.17, 18, 14), copper, 0, 0.09, 0);
      head.add(helmet);
      const port = (x, y, z, ry, r) => {
        const ring = mesh(new THREE.TorusGeometry(r, 0.014, 6, 18), brass, x, y, z);
        ring.rotation.y = ry;
        const pane = mesh(new THREE.CircleGeometry(r, 16), glass, x, y, z);
        pane.rotation.y = ry + Math.PI;
        head.add(ring, pane);
      };
      port(0, 0.1, -0.168, 0, 0.068); // 앞 창
      port(-0.165, 0.09, -0.02, -Math.PI / 2, 0.045);
      port(0.165, 0.09, -0.02, Math.PI / 2, 0.045);
      for (let i = 0; i < 4; i++) {
        const bar = mesh(new THREE.BoxGeometry(0.006, 0.13, 0.006), brass, -0.045 + i * 0.03, 0.1, -0.172); // 앞 창 창살
        head.add(bar);
      }
      head.add(mesh(new THREE.CylinderGeometry(0.025, 0.03, 0.05, 10), brass, 0, 0.27, 0)); // 꼭대기 밸브
      addGlowEyes(h, [
        [-0.03, 0.105, -0.13],
        [0.03, 0.105, -0.13],
      ], '#4dffd2', 0.014);
      const plate = mesh(new THREE.CylinderGeometry(0.21, 0.25, 0.1, 18), brass, 0, 1.47, 0);
      plate.scale.z = 0.8;
      root.add(plate);
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        root.add(mesh(new THREE.SphereGeometry(0.012, 6, 4), copper, Math.cos(a) * 0.22, 1.43, Math.sin(a) * 0.18));
      }
      // 등 공기 호스
      const hose = mesh(new THREE.TorusGeometry(0.2, 0.022, 6, 16, Math.PI), solid('#2b2b2b', 0.8), 0, 1.35, 0.2);
      hose.rotation.y = Math.PI / 2;
      root.add(hose);
      // 납 벨트
      root.add(mesh(new THREE.BoxGeometry(0.34, 0.06, 0.24), solid('#55585c', 0.5, 0.6), 0, 0.98, 0));
      for (const s of [-1, 1]) root.add(mesh(new THREE.BoxGeometry(0.08, 0.1, 0.04), solid('#4a4d50', 0.5, 0.6), 0.1 * s, 0.97, -0.13));
      // 납 신발
      for (const leg of [h.parts.kneeL, h.parts.kneeR]) {
        const boot = mesh(new THREE.BoxGeometry(0.13, 0.08, 0.24), solid('#3c3e40', 0.5, 0.6), 0, -0.44, -0.04);
        leg.add(boot);
      }
      // 몸에 엉겨 붙은 미역
      const weed = solid('#2f5a2a', 0.9);
      for (let i = 0; i < 6; i++) {
        const strand = mesh(new THREE.BoxGeometry(0.02, 0.18 + (i % 3) * 0.06, 0.006), weed, -0.15 + i * 0.06, 1.15 - (i % 2) * 0.2, -0.13);
        strand.rotation.z = (i % 2 ? 0.3 : -0.2);
        root.add(strand);
      }
      break;
    }
    case 'palcheok': {
      // 하얀 원피스 치마(무릎 아래까지), 챙 넓은 하얀 모자와 검은 띠, 얼굴과 등을 덮는 긴 검은 머리, 머리카락 사이로 희미한 눈빛
      const dress = cloth('#f2f0ea', 0.95);
      const skirt = mesh(new THREE.CylinderGeometry(0.17, 0.3, 0.62, 18, 1, true), dress, 0, 0.67, 0);
      skirt.material.side = THREE.DoubleSide;
      skirt.scale.z = 0.8;
      root.add(skirt);
      const hairMat = solid('#0b0b0d', 0.9);
      head.add(mesh(new THREE.SphereGeometry(0.115, 16, 12, 0, Math.PI * 2, 0, Math.PI / 1.8), hairMat, 0, 0.1, 0));
      const back = mesh(new THREE.BoxGeometry(0.22, 0.62, 0.05), hairMat, 0, -0.2, 0.09); // 등까지 내려오는 뒷머리
      head.add(back);
      const front = mesh(new THREE.BoxGeometry(0.19, 0.3, 0.02), hairMat, 0, -0.01, -0.112); // 얼굴을 가린 앞머리
      head.add(front);
      for (const sx of [-1, 1]) head.add(mesh(new THREE.BoxGeometry(0.03, 0.45, 0.13), hairMat, 0.1 * sx, -0.1, 0));
      const hatMat = cloth('#f6f4ee', 0.9);
      const brim = mesh(new THREE.CylinderGeometry(0.26, 0.26, 0.012, 24), hatMat, 0, 0.2, 0);
      const crown = mesh(new THREE.CylinderGeometry(0.1, 0.11, 0.11, 18), hatMat, 0, 0.26, 0);
      const ribbon = mesh(new THREE.CylinderGeometry(0.112, 0.112, 0.025, 18), solid('#1a1a1a', 0.8), 0, 0.225, 0);
      head.add(brim, crown, ribbon);
      addGlowEyes(h, [
        [-0.03, 0.1, -0.125],
        [0.03, 0.1, -0.125],
      ], '#e8e8ff', 0.007);
      break;
    }
    case 'gravedigger': {
      // 챙 넓은 검은 모자, 목도리, 허리에 매단 등불
      const hat = mesh(new THREE.CylinderGeometry(0.1, 0.11, 0.12, 14), solid('#1e1b17', 0.85), 0, 0.24, 0);
      const brim = mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.012, 18), solid('#1e1b17', 0.85), 0, 0.185, 0);
      head.add(hat, brim);
      addGlowEyes(h, FACE_EYES, '#d8e86a', 0.008);
      const scarf = mesh(new THREE.TorusGeometry(0.075, 0.025, 6, 16), cloth('#5b2a22'), 0, 1.5, 0);
      scarf.rotation.x = Math.PI / 2;
      root.add(scarf);
      const lamp = new THREE.Group();
      lamp.add(mesh(new THREE.BoxGeometry(0.07, 0.09, 0.07), solid('#3a3127', 0.5, 0.6)));
      lamp.add(mesh(new THREE.SphereGeometry(0.025, 8, 6), new THREE.MeshBasicMaterial({ color: '#ffcf6a' })));
      lamp.position.set(-0.2, 0.88, -0.04);
      root.add(lamp);
      // 흙 얼룩
      const dirt = solid('#4d3f2a', 1);
      for (let i = 0; i < 6; i++) root.add(mesh(new THREE.SphereGeometry(0.03, 6, 4), dirt, (((i * 37) % 9) / 9 - 0.5) * 0.3, 0.7 + i * 0.1, -0.12));
      break;
    }
    case 'zombie':
      dressZombie(h);
      break;
    case 'flesh': {
      // 울퉁불퉁한 살덩이 혹, 갈라진 입, 노란 눈, 몸에서 뚝뚝 떨어지는 초록빛 점액
      const meat = solid('#b4474b', 0.45);
      const dark = solid('#6e1d22', 0.5);
      const slime = new THREE.MeshStandardMaterial({ color: '#9bd34a', roughness: 0.15, metalness: 0.1, transparent: true, opacity: 0.85 });
      const lumps = [
        [0.12, 1.35, -0.08, 0.11],
        [-0.14, 1.25, -0.06, 0.1],
        [0.05, 1.05, -0.12, 0.12],
        [-0.08, 1.48, 0.1, 0.12],
        [0.16, 1.12, 0.08, 0.1],
        [-0.17, 0.98, 0.04, 0.09],
        [0, 1.2, 0.14, 0.13],
      ];
      for (const [x, y, z, r] of lumps) root.add(mesh(new THREE.SphereGeometry(r, 10, 8), meat, x, y, z));
      head.add(mesh(new THREE.SphereGeometry(0.13, 12, 10), meat, 0.02, 0.06, 0.01));
      head.add(mesh(new THREE.SphereGeometry(0.07, 10, 8), meat, -0.08, 0.15, 0.02));
      const mouth = mesh(new THREE.BoxGeometry(0.12, 0.025, 0.02), dark, 0, 0.0, -0.125);
      mouth.rotation.z = 0.12;
      head.add(mouth);
      addGlowEyes(h, [
        [-0.04, 0.09, -0.12],
        [0.035, 0.07, -0.125],
      ], '#ffe14a', 0.014);
      // 흘러내리는 점액 방울
      for (let i = 0; i < 8; i++) {
        const drip = mesh(new THREE.SphereGeometry(0.025 + (i % 3) * 0.01, 8, 6), slime, -0.18 + i * 0.05, 0.85 + ((i * 37) % 7) * 0.08, -0.13 + (i % 2) * 0.26);
        drip.scale.y = 1.8;
        root.add(drip);
      }
      break;
    }
    default:
      break;
  }
}

// ───────────── 생존자 직업별 의상 ─────────────

/** 직업마다 옷 색과 종류를 바꾼다 (피부·머리색은 사람마다 다른 기본 외형을 따름) */
const SURVIVOR_CLASS_SPECS = {
  doctor: { top: 'shirt', topColor: '#f3f5f7', pants: '#7fa7c9', shoes: '#f0f0f0' },
  police: { top: 'shirt', topColor: '#2a3d6e', pants: '#1b2238', shoes: '#151515', hairStyle: 'short' },
  soldier: { top: 'jacket', topColor: '#56613d', pants: '#4a5236', shoes: '#1e1a14', hairStyle: 'short' },
  foodfighter: { top: 'tshirt', topColor: '#d8452f', pants: '#3a3a3a', shoes: '#f0f0f0' },
  ninja: { top: 'jacket', topColor: '#1b1b22', pants: '#1b1b22', shoes: '#111', hairStyle: 'none' },
  engineer: { top: 'jacket', topColor: '#e3802a', pants: '#c86a1e', shoes: '#4a3420', hairStyle: 'short' },
  marathoner: { top: 'tshirt', topColor: '#1fa3c9', pants: '#1c2233', shoes: '#f45b2a' },
  hacker: { top: 'jacket', topColor: '#2b2f36', pants: '#1d2430', shoes: '#2a2a2a' },
};

export function survivorSpec(scls, look) {
  const spec = { ...look, ...(SURVIVOR_CLASS_SPECS[scls] || {}) };
  if (spec.hairStyle === 'cap' && SURVIVOR_CLASS_SPECS[scls]) spec.hairStyle = 'short';
  spec.sleeves = spec.top === 'tshirt' ? 'short' : 'long';
  return spec;
}

/** 생존자 직업 소품: 한눈에 구분되도록 모자·도구를 단다 */
export function dressSurvivor(scls, h) {
  const { head, chest } = h.parts;
  const root = h.root;
  switch (scls) {
    case 'doctor': {
      // 흰 가운 자락, 청진기, 이마의 반사경, 등의 빨간 십자
      for (const s of [-1, 1]) {
        const tail = mesh(new THREE.BoxGeometry(0.16, 0.45, 0.025), cloth('#f3f5f7'), 0.09 * s, 0.78, -0.02);
        tail.rotation.x = 0.05;
        root.add(tail);
      }
      const steth = mesh(new THREE.TorusGeometry(0.08, 0.009, 6, 18, Math.PI * 1.3), solid('#2a2a2a', 0.4), 0, 1.36, -0.1);
      steth.rotation.z = Math.PI * 1.15;
      root.add(steth, mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.012, 10), solid('#c8ccd2', 0.2, 0.8), 0.05, 1.28, -0.13));
      const mirror = mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.006, 14), solid('#e8edf2', 0.1, 0.9), 0, 0.17, -0.1);
      mirror.rotation.x = Math.PI / 2 - 0.3;
      const strap = mesh(new THREE.TorusGeometry(0.108, 0.006, 4, 20), solid('#333'), 0, 0.16, 0);
      strap.rotation.x = Math.PI / 2;
      head.add(mirror, strap);
      const red = solid('#e0262e', 0.5);
      root.add(mesh(new THREE.BoxGeometry(0.12, 0.035, 0.01), red, 0, 1.25, 0.13), mesh(new THREE.BoxGeometry(0.035, 0.12, 0.01), red, 0, 1.25, 0.13));
      break;
    }
    case 'police': {
      // 경찰 모자(챙과 금색 휘장), 가슴 배지, 허리의 테이저건
      const navy = cloth('#1b2a52');
      const crown = mesh(new THREE.CylinderGeometry(0.12, 0.105, 0.07, 16), navy, 0, 0.22, 0.005);
      const band = mesh(new THREE.CylinderGeometry(0.108, 0.108, 0.03, 16), solid('#111'), 0, 0.185, 0.005);
      const visor = mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.01, 16, 1, false, Math.PI / 2, Math.PI), solid('#0d0d0d', 0.3), 0, 0.175, -0.07);
      visor.scale.z = 1.2;
      const crest = mesh(new THREE.BoxGeometry(0.035, 0.035, 0.01), solid('#e8c24a', 0.3, 0.8), 0, 0.22, -0.118);
      head.add(crown, band, visor, crest);
      root.add(mesh(new THREE.BoxGeometry(0.04, 0.05, 0.012), solid('#e8c24a', 0.3, 0.8), -0.08, 1.32, -0.13));
      root.add(mesh(new THREE.BoxGeometry(0.06, 0.1, 0.04), solid('#f2d21e', 0.5), 0.17, 0.95, -0.02));
      break;
    }
    case 'soldier': {
      // 철모, 얼룩무늬, 탄띠
      const helmet = mesh(new THREE.SphereGeometry(0.125, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2), solid('#4b5634', 0.7), 0, 0.12, 0.005);
      helmet.scale.set(1, 0.9, 1.05);
      const rim = mesh(new THREE.TorusGeometry(0.125, 0.012, 6, 20), solid('#3e472b', 0.7), 0, 0.12, 0.005);
      rim.rotation.x = Math.PI / 2;
      head.add(helmet, rim);
      const camo = ['#3b4428', '#6f6a45', '#2c3320'];
      for (let i = 0; i < 9; i++) {
        root.add(mesh(new THREE.SphereGeometry(0.03 + (i % 3) * 0.008, 6, 4), solid(camo[i % 3], 0.9), (((i * 37) % 9) / 9 - 0.5) * 0.3, 1.0 + ((i * 53) % 10) * 0.045, -0.115));
      }
      const belt = mesh(new THREE.BoxGeometry(0.06, 0.5, 0.02), cloth('#3a3220'), 0, 1.2, -0.12);
      belt.rotation.z = 0.7;
      root.add(belt);
      break;
    }
    case 'foodfighter': {
      // 불룩한 배, 머리띠, 앞치마
      chest.scale.set(1.28, 1, 0.68 * 1.35);
      const belly = mesh(new THREE.SphereGeometry(0.2, 16, 12), h.materials.top, 0, 1.08, -0.04);
      belly.scale.set(1.05, 0.9, 0.95);
      root.add(belly);
      const band = mesh(new THREE.TorusGeometry(0.108, 0.014, 6, 20), cloth('#f4f4f4'), 0, 0.15, 0);
      band.rotation.x = Math.PI / 2;
      const dot = mesh(new THREE.SphereGeometry(0.018, 8, 6), solid('#e0262e'), 0, 0.15, -0.11);
      head.add(band, dot);
      root.add(mesh(new THREE.BoxGeometry(0.28, 0.32, 0.01), cloth('#f4f4f4'), 0, 1.0, -0.235));
      break;
    }
    case 'ninja': {
      // 복면, 빨간 머리띠와 꼬리, 등에 멘 칼
      const black = cloth('#15151b');
      const hood = mesh(new THREE.SphereGeometry(0.116, 16, 12, 0, Math.PI * 2, 0, Math.PI / 1.8), black, 0, 0.1, 0.008);
      hood.scale.set(0.97, 1.12, 1.05);
      const mask = mesh(new THREE.BoxGeometry(0.18, 0.07, 0.11), black, 0, 0.045, -0.05);
      const band = mesh(new THREE.TorusGeometry(0.11, 0.012, 6, 20), cloth('#c62a2a'), 0, 0.15, 0);
      band.rotation.x = Math.PI / 2;
      head.add(hood, mask, band);
      for (const s of [-1, 1]) {
        const tail = mesh(new THREE.BoxGeometry(0.025, 0.16, 0.008), cloth('#c62a2a'), 0.02 * s, 0.09, 0.12);
        tail.rotation.z = 0.25 * s;
        head.add(tail);
      }
      const sword = new THREE.Group();
      sword.add(mesh(new THREE.BoxGeometry(0.03, 0.6, 0.02), solid('#2a2a2a', 0.5), 0, 0, 0));
      sword.add(mesh(new THREE.BoxGeometry(0.1, 0.015, 0.03), solid('#b8962e', 0.4, 0.6), 0, 0.2, 0));
      sword.position.set(0, 1.22, 0.14);
      sword.rotation.z = 0.7;
      root.add(sword);
      break;
    }
    case 'marathoner': {
      // 땀 흡수 머리띠, 가슴의 번호표, 손목 시계
      const band = mesh(new THREE.TorusGeometry(0.108, 0.013, 6, 20), cloth('#f45b2a'), 0, 0.15, 0);
      band.rotation.x = Math.PI / 2;
      head.add(band);
      root.add(mesh(new THREE.BoxGeometry(0.16, 0.12, 0.01), cloth('#f4f4f4'), 0, 1.22, -0.135));
      for (const [x, w] of [[-0.035, 0.02], [0.03, 0.04]]) root.add(mesh(new THREE.BoxGeometry(w, 0.06, 0.012), solid('#222'), x, 1.22, -0.142));
      h.parts.handL.add(mesh(new THREE.BoxGeometry(0.05, 0.03, 0.05), solid('#222', 0.4), 0, 0.03, 0));
      break;
    }
    case 'hacker': {
      // 초록 렌즈 안경, 헤드셋, 등에 멘 노트북 가방, 손에 든 작은 노트북
      const frame = solid('#111', 0.4);
      const lens = solid('#3dff7a', 0.2, 0.3);
      for (const s of [-1, 1]) {
        head.add(mesh(new THREE.BoxGeometry(0.05, 0.03, 0.012), frame, 0.042 * s, 0.03, -0.112));
        head.add(mesh(new THREE.BoxGeometry(0.04, 0.02, 0.006), lens, 0.042 * s, 0.03, -0.12));
        head.add(mesh(new THREE.BoxGeometry(0.02, 0.05, 0.05), solid('#222', 0.4), 0.115 * s, 0.02, 0));
      }
      head.add(mesh(new THREE.BoxGeometry(0.02, 0.012, 0.012), frame, 0, 0.03, -0.114));
      const band = mesh(new THREE.TorusGeometry(0.12, 0.008, 4, 20, Math.PI), solid('#222', 0.4), 0, 0.04, 0);
      head.add(band);
      root.add(mesh(new THREE.BoxGeometry(0.3, 0.34, 0.06), cloth('#3a3f48'), 0, 1.15, 0.16));
      const laptop = new THREE.Group();
      laptop.add(mesh(new THREE.BoxGeometry(0.16, 0.012, 0.11), solid('#9aa3ad', 0.3, 0.6), 0, 0, 0));
      const screen = mesh(new THREE.BoxGeometry(0.16, 0.1, 0.008), solid('#0d1a12', 0.3), 0, 0.05, 0.055);
      screen.rotation.x = -0.3;
      laptop.add(screen);
      laptop.position.set(0, -0.05, -0.04);
      h.parts.handL.add(laptop);
      break;
    }
    case 'engineer': {
      // 노란 안전모, 반사띠, 공구 벨트와 스패너
      const hat = mesh(new THREE.SphereGeometry(0.122, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2), solid('#f2c51e', 0.4), 0, 0.13, 0.005);
      hat.scale.set(1, 0.85, 1.08);
      const brim = mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.012, 18), solid('#f2c51e', 0.4), 0, 0.13, -0.01);
      const ridge = mesh(new THREE.BoxGeometry(0.02, 0.03, 0.22), solid('#e0b218', 0.4), 0, 0.23, 0);
      head.add(hat, brim, ridge);
      for (const y of [1.12, 1.3]) root.add(mesh(new THREE.BoxGeometry(0.36, 0.025, 0.25), solid('#e8f0b0', 0.3, 0.2), 0, y, 0));
      root.add(mesh(new THREE.BoxGeometry(0.36, 0.06, 0.25), cloth('#5a3a1e'), 0, 0.95, 0));
      const wrench = mesh(new THREE.BoxGeometry(0.02, 0.18, 0.01), solid('#b8bec6', 0.3, 0.8), 0.15, 0.88, -0.1);
      wrench.rotation.z = 0.3;
      root.add(wrench, mesh(new THREE.BoxGeometry(0.07, 0.08, 0.05), cloth('#4a2f18'), -0.15, 0.9, -0.08));
      break;
    }
    default:
      break;
  }
}
