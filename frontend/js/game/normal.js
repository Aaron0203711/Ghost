// 일반 모드 전용 화면 (훈련장 포함, 입체기동 이벤트 모드에는 없음):
// 아이템, 쓰레기통, 숙이기·슬라이딩, 스킬 빨간 경로, 연막, 발전기 전선. 판정은 모두 서버가 한다.
import * as THREE from 'three';
import { CollisionWorld } from '@shared/collision.js';
import { crawlBoxes, holeAt } from '@shared/holes.js';
import { RULES, STATUS, CROUCH, BIN, ITEMS, ITEM_INFO, WIRES } from '@shared/constants.js';
import { Tracer, makeImpact } from './models.js';
import { enableShadows } from './headlamp.js';
import { WirePuzzle } from './wires.js';
import { sfx } from './audio.js';

const $ = (id) => document.getElementById(id);
const lam = (color, extra) => new THREE.MeshLambertMaterial({ color, ...extra });
const isTouch = () => document.body.classList.contains('touch');

function mesh(geo, mat, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  return m;
}

function disposeAll(scene, o) {
  scene.remove(o);
  o.traverse((n) => {
    n.geometry?.dispose();
    n.material?.dispose();
  });
}

/** 뚜껑 달린 초록 쓰레기통 */
function makeBin() {
  const g = new THREE.Group();
  const s = BIN.SIZE;
  const h = BIN.HEIGHT;
  const body = lam('#3f6b4a');
  const dark = lam('#26382c');
  g.add(mesh(new THREE.BoxGeometry(s, h - 0.22, s), body, 0, 0.08 + (h - 0.22) / 2, 0));
  for (const x of [-0.28, 0, 0.28]) g.add(mesh(new THREE.BoxGeometry(0.07, h - 0.4, s + 0.05), dark, x, h / 2, 0));
  g.add(mesh(new THREE.BoxGeometry(s + 0.1, 0.06, s + 0.1), dark, 0, h - 0.17, 0));
  const lid = new THREE.Group();
  lid.position.set(0, h - 0.13, s / 2);
  lid.add(mesh(new THREE.BoxGeometry(s + 0.06, 0.1, s + 0.06), lam('#4f8560'), 0, 0.05, -s / 2));
  lid.add(mesh(new THREE.BoxGeometry(0.3, 0.05, 0.08), dark, 0, 0.12, -s + 0.14));
  g.add(lid);
  g.add(mesh(new THREE.BoxGeometry(0.34, 0.2, 0.02), lam('#e8e4d4'), 0, 0.62, -s / 2 - 0.035));
  g.userData = { lid, open: 0 };
  return g;
}

/** 바닥에 떠 있는 아이템 + 멀리서도 보이는 바닥 고리 */
function makeItem(kind) {
  const g = new THREE.Group();
  const spin = new THREE.Group();
  spin.position.y = 0.55;
  if (kind === 'gun') {
    const metal = lam('#5a626e', { emissive: '#20242a' });
    spin.add(mesh(new THREE.BoxGeometry(0.09, 0.12, 0.46), metal, 0, 0.06, 0));
    const grip = mesh(new THREE.BoxGeometry(0.08, 0.24, 0.11), lam('#6b4428', { emissive: '#23160c' }), 0, -0.08, 0.15);
    grip.rotation.x = -0.25;
    spin.add(grip);
  } else if (kind === 'smoke') {
    spin.add(mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.32, 12), lam('#8a93a0', { emissive: '#2a2d32' })));
    spin.add(mesh(new THREE.CylinderGeometry(0.113, 0.113, 0.07, 12), lam('#e8e8e8', { emissive: '#444' })));
    spin.add(mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.1, 8), lam('#3a3f47'), 0, 0.2, 0));
  } else if (kind === 'medkit') {
    spin.add(mesh(new THREE.BoxGeometry(0.46, 0.32, 0.2), lam('#f2f2f2', { emissive: '#4a4a4a' })));
    const red = new THREE.MeshBasicMaterial({ color: '#e0363c' });
    spin.add(mesh(new THREE.BoxGeometry(0.2, 0.065, 0.215), red));
    spin.add(mesh(new THREE.BoxGeometry(0.065, 0.2, 0.215), red));
    spin.add(mesh(new THREE.BoxGeometry(0.18, 0.05, 0.05), lam('#b02a30'), 0, 0.19, 0));
  } else {
    spin.add(mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.34, 14), lam('#2fa8e0', { emissive: '#0c3548' })));
    spin.add(mesh(new THREE.CylinderGeometry(0.103, 0.103, 0.1, 14), new THREE.MeshBasicMaterial({ color: '#ffe14d' })));
    spin.add(mesh(new THREE.CylinderGeometry(0.08, 0.1, 0.03, 14), lam('#d0d4da'), 0, 0.185, 0));
  }
  g.add(spin);
  const color = { gun: '#ff9a5a', smoke: '#d8dce4', medkit: '#ff6a78', drink: '#6ad4ff' }[kind];
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.34, 0.44, 32),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.75, depthWrite: false }),
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.05;
  g.add(ring);
  g.userData = { spin, ring };
  return g;
}

/** 스킬 경로: 바닥의 빨간 띠. time초 동안 앞으로 차오른다. cancel()하면 바로 사라짐 */
function makeTelegraph(scene, e) {
  const g = new THREE.Group();
  g.position.set(e.x, 0.06, e.z);
  g.rotation.y = Math.atan2(-e.dx, -e.dz);
  const strip = (w, opacity, y, x = 0) => {
    const geo = new THREE.PlaneGeometry(w, 1).rotateX(-Math.PI / 2).translate(0, 0, -0.5); // 발밑에서 앞(-z)으로
    const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: '#ff2020', transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide, fog: false }));
    m.position.set(x, y, 0);
    m.scale.z = Math.max(0.01, e.len);
    m.renderOrder = 2;
    g.add(m);
    return m;
  };
  strip(e.half * 2, 0.28, 0);
  const fill = strip(e.half * 2, 0.4, 0.01);
  const edges = [strip(0.08, 0.95, 0.02, -e.half), strip(0.08, 0.95, 0.02, e.half)];
  scene.add(g);
  let t = 0;
  let dead = false;
  const fx = (dt) => {
    t += dt;
    if (dead || t > e.time + 0.1) {
      disposeAll(scene, g);
      return false;
    }
    fill.scale.z = Math.max(0.01, e.len * Math.min(1, t / e.time));
    for (const m of edges) m.material.opacity = 0.7 + Math.sin(t * 40) * 0.25;
    return true;
  };
  fx.cancel = () => (dead = true);
  return fx;
}

/** 던진 연막탄: time초 동안 포물선으로 날아간다 */
function makeSmokeCan(scene, e) {
  const can = mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.24, 10), lam('#8a93a0'));
  scene.add(can);
  let t = 0;
  return (dt) => {
    t += dt;
    const k = Math.min(1, t / e.time);
    can.position.set(e.fx + (e.x - e.fx) * k, 1.3 * (1 - k) + 0.1 + Math.sin(k * Math.PI) * 0.6, e.fz + (e.z - e.fz) * k);
    can.rotation.x += dt * 14;
    if (k < 1) return true;
    disposeAll(scene, can);
    return false;
  };
}

/** 연막 구름: 반경 r까지 부풀었다가 흩어진다 */
function makeSmoke(scene, x, z, r, time) {
  const g = new THREE.Group();
  g.position.set(x, 0, z);
  const mat = new THREE.MeshLambertMaterial({ color: '#c9ccd2', transparent: true, opacity: 0.8, depthWrite: false });
  const geo = new THREE.SphereGeometry(1, 12, 8);
  const puffs = [];
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2 + Math.random() * 0.4;
    const d = i % 4 === 0 ? 0.2 : 0.35 + Math.random() * 0.4;
    const m = new THREE.Mesh(geo, mat);
    puffs.push({ m, x: Math.cos(a) * d * r, z: Math.sin(a) * d * r, y: 0.5 + Math.random() * 1.4, s: r * (0.25 + Math.random() * 0.14) });
    g.add(m);
  }
  scene.add(g);
  let t = 0;
  return (dt) => {
    t += dt;
    const k = 1 - (1 - Math.min(1, t / 0.35)) ** 3;
    for (const p of puffs) {
      p.m.position.set(p.x * k, p.y * k + t * 0.12, p.z * k);
      p.m.scale.setScalar(0.1 + p.s * k);
    }
    mat.opacity = 0.8 * Math.min(1, Math.max(0, (time + 0.6 - t) / 0.6));
    if (t < time + 0.6) return true;
    disposeAll(scene, g);
    return false;
  };
}

export class NormalFx {
  constructor(session, start) {
    this.s = session;
    this.holes = start.map.holes || [];
    this.items = new Map(); // 서버 id → 모델
    this.shots = new Map(); // 총알 id → 궤적
    this.casts = new Map(); // 술래 id → 빨간 경로 효과
    this.item = null; // 들고 있는 아이템
    this.crouch = false; // 숙인 상태 (개구멍 통과 가능)
    this.crouchOn = false; // 휴대폰: 숙이기 켜짐
    this.crouchK = 0; // 눈높이 전환 0(섬) → 1(숙임)
    this.slideLeft = 0;
    this.slideCd = 0;
    this.runT = 0; // 달리기 시작한 뒤 지난 시간
    this.slideDir = { x: 0, z: 0 };
    this.hiding = null; // 숨어 있는 쓰레기통 id
    this.searchLeft = 0; // 술래: 뒤지는 남은 시간
    this.blindLeft = 0;

    this.bins = new Map();
    // 숙인 생존자의 충돌: 담장마다 구멍이 뚫려 있다 (서버와 같은 계산)
    this.crawl = new CollisionWorld(crawlBoxes(start.map.boxes, this.holes));
    for (const b of start.bins || []) {
      const box = { x: b.x, z: b.z, w: BIN.SIZE, d: BIN.SIZE, h: BIN.HEIGHT };
      session.collision.add(box);
      this.crawl.add(box);
      const m = makeBin();
      m.position.set(b.x, 0, b.z);
      m.rotation.y = (b.id % 4) * (Math.PI / 2);
      if (session.castShadows) enableShadows(m);
      session.scene.add(m);
      this.bins.set(b.id, { ...b, m });
    }
    this.puzzle = session.isHunter
      ? null
      : new WirePuzzle(
          (links) => {
            const g = session.nearestGen();
            if (g?.wires) session.net.send({ t: 'wires', gen: g.id, stage: g.wires.s, links });
          },
          { ok: () => sfx.wireOk(), bad: () => sfx.wireBad() },
        );
    this.wireKey = null; // 열어 둔 전선 창 (발전기 id : 단계)
    this.onWireBtn = (e) => {
      e.preventDefault();
      this.pressWire();
    };
    for (const id of ['btn-wire', 'btn-wire-close']) $(id).addEventListener('pointerdown', this.onWireBtn);
    this.renderItem();
    $('btn-crouch').classList.remove('active');
  }

  // ───────────── 조작 ─────────────

  can() {
    const s = this.s;
    return s.status === STATUS.ALIVE && s.stunLeft <= 0;
  }

  /** 숙이기 키를 누른 순간: 달리는 중이면 슬라이딩. 휴대폰은 켜고 끄기 */
  pressCrouch() {
    const s = this.s;
    if (s.isHunter || !this.can() || s.forced) return;
    // 휴대폰: 슬라이딩이 되면 끝난 뒤 저절로 일어나 계속 달리고, 아니면 숙이기를 켜고 끈다
    if (!this.trySlide() && isTouch()) this.crouchOn = !this.crouchOn;
  }

  /** 슬라이딩 (조건이 안 되면 false) */
  trySlide() {
    const s = this.s;
    if (s.isHunter || !this.can() || s.forced) return false;
    if (this.crouch || !s.running || this.runT < 0.1 || s.noRun || this.slideCd > 0 || s.jumpT !== null || s.isRepairing()) return false;
    if (s.boostLeft <= 0) {
      if (s.stam.stamina < CROUCH.SLIDE_STAMINA) return false;
      s.stam.stamina -= CROUCH.SLIDE_STAMINA;
      s.stam.regenWait = RULES.STAMINA_REGEN_DELAY;
    }
    this.slideLeft = CROUCH.SLIDE_TIME;
    this.slideCd = CROUCH.SLIDE_TIME + CROUCH.SLIDE_COOLDOWN;
    this.slideDir = { ...this.dir };
    this.crouch = true;
    sfx.slide();
    s.net.send({ t: 'slide' });
    return true;
  }

  /** 생존자 E(숨기·나오기), 술래 F(뒤지기) */
  pressBin() {
    const s = this.s;
    if (!this.can()) return;
    if (s.isHunter) {
      if (!s.forced && !s.carrying && this.nearestBin()) s.net.send({ t: 'search' });
    } else if (this.hiding || (!s.forced && !s.nearestGen() && this.nearestBin())) s.net.send({ t: 'hide' });
  }

  /** 전선이 나온 발전기 옆에서 수리 버튼(E): 전선 창을 열고 닫는다 */
  pressWire() {
    if (this.wireKey) this.wireKey = null;
    else this.wireKey = this.wireGen()?.key ?? null;
    this.wireStill = false;
  }

  /** 지금 전선을 이을 수 있는 발전기 */
  wireGen() {
    const s = this.s;
    if (s.isHunter || !this.can() || s.forced || s.jumpT !== null) return null;
    const g = s.nearestGen();
    return g?.wires ? { g, key: `${g.id}:${g.wires.s}` } : null;
  }

  /** 수리 중인지 (session.update에서 부름). 전선이 나오면 수리는 멈추고, 전선 창이 열려 있는 동안만 발전기를 붙잡는다 */
  interact(held, mv) {
    const w = this.wireGen();
    if (this.wireKey && this.wireKey !== w?.key) this.wireKey = null;
    if (this.wireKey) {
      // 창을 연 뒤 새로 움직이면 닫고 바로 도망칠 수 있다
      const moving = mv.x !== 0 || mv.y !== 0;
      if (!moving) this.wireStill = true;
      else if (this.wireStill) this.wireKey = null;
    }
    return w ? !!this.wireKey : held;
  }

  pressItem() {
    const s = this.s;
    if (!this.item || this.hiding || s.status !== STATUS.ALIVE) return;
    s.net.send({ t: 'item', yaw: s.yaw, pitch: s.pitch });
  }

  nearestBin() {
    let best = null;
    let bestD = BIN.USE_RANGE;
    for (const b of this.bins.values()) {
      const d = Math.hypot(b.x - this.s.pos.x, b.z - this.s.pos.z);
      if (d <= bestD) {
        best = b;
        bestD = d;
      }
    }
    return best;
  }

  // ───────────── 이동 예측 (session.update에서 부름) ─────────────

  /** 이번 프레임에 숙였는지 정한다. 서버와 같은 규칙: 개구멍 안에서는 못 일어선다 */
  stepCrouch(dt, held) {
    const s = this.s;
    this.slideLeft = Math.max(0, this.slideLeft - dt);
    this.slideCd = Math.max(0, this.slideCd - dt);
    this.runT = s.running ? this.runT + dt : 0;
    if (s.isHunter) return;
    if (s.status !== STATUS.ALIVE || s.forced || s.stunLeft > 0) this.slideLeft = 0;
    if (s.forced) this.crouchOn = false;
    this.wants = held || this.crouchOn;
    this.crouch = !s.forced && (this.wants || this.slideLeft > 0 || !!holeAt(this.holes, s.pos.x, s.pos.z));
    this.crouchK += ((this.crouch ? 1 : 0) - this.crouchK) * Math.min(1, dt * 14);
  }

  get sliding() {
    return this.slideLeft > 0;
  }

  /** 눈높이: 숙이면 0.75m, 쓰레기통 안에서는 1m */
  eye(base) {
    if (this.hiding) return 1;
    return base + (CROUCH.EYE_HEIGHT - base) * this.crouchK;
  }

  // ───────────── 서버 상태·이벤트 ─────────────

  onState(st) {
    const s = this.s;
    const me = st.players.find((p) => p.id === s.myId);
    this.setHiding(me?.hide || null);
    if (!me?.srch) this.searchLeft = 0;
    const list = st.items || [];
    const ids = new Set(list.map((i) => i.id));
    for (const [id, m] of this.items) {
      if (ids.has(id)) continue;
      disposeAll(s.scene, m);
      this.items.delete(id);
    }
    for (const i of list) {
      if (this.items.has(i.id)) continue;
      const m = makeItem(i.k);
      m.position.set(i.x, 0, i.z);
      if (s.castShadows) enableShadows(m.userData.spin);
      s.scene.add(m);
      this.items.set(i.id, m);
    }
    const item = st.me?.item || null;
    if (item !== this.item) {
      this.item = item;
      this.renderItem();
    }
    this.blindLeft = st.me?.blind || 0;
    for (const g of st.gens) {
      const gen = s.gens.get(g.id);
      if (gen) gen.wires = g.w || null;
    }
  }

  setHiding(id) {
    if (id === this.hiding) return;
    const old = this.bins.get(this.hiding);
    if (old) old.m.visible = true;
    this.hiding = id;
    const b = this.bins.get(id);
    if (b) b.m.visible = false; // 안에서는 밖이 보이게
    $('screen-game').classList.toggle('hiding', !!id);
  }

  renderItem() {
    const info = ITEM_INFO[this.item];
    for (const id of ['btn-item', 'cd-item']) {
      $(id).classList.toggle('hidden', !info || this.s.isHunter);
      $(id).querySelector('.ico').textContent = info?.icon || '';
    }
    $('btn-item').querySelector('.lbl').textContent = info ? { gun: '총', smoke: '연막탄', medkit: '구급상자', drink: '드링크' }[this.item] : '';
  }

  near(x, z, range) {
    return Math.max(0, 1 - Math.hypot(x - this.s.pos.x, z - this.s.pos.z) / range);
  }

  onEvent(e) {
    const s = this.s;
    const me = e.id === s.myId;
    const name = (id) => s.info.get(id)?.name ?? '?';
    const seesHunter = s.isHunter && s.status === STATUS.ALIVE;
    switch (e.kind) {
      case 'telegraph': {
        const fx = makeTelegraph(s.scene, e);
        this.casts.get(e.id)?.cancel();
        this.casts.set(e.id, fx);
        s.effects.push(fx);
        if (s.info.get(e.id)?.cls !== 'sprinter') sfx.dashCharge((me ? 1 : 0.15 + 0.85 * this.near(e.x, e.z, 40)) * 0.8);
        break;
      }
      case 'telegraphEnd':
        this.casts.get(e.id)?.cancel();
        this.casts.delete(e.id);
        if (me) this.searchLeft = 0;
        break;
      case 'anchor':
        if (me) {
          sfx.throwAnchor();
          s.viewBat?.playSwing();
        }
        break;
      case 'throw':
        if (me) {
          s.carrying = null;
          s.skillLeft = s.skillCooldown;
          s.lastSkillAt = performance.now();
          s.viewBat?.playSwing();
          sfx.hurl();
        }
        break;
      case 'itemGot': {
        const i = ITEM_INFO[e.item];
        sfx.pickup();
        s.centerMsg(`${i.icon} ${i.name} 획득! ${isTouch() ? '버튼' : '좌클릭'}으로 사용`, 1.6);
        break;
      }
      case 'itemFail':
        s.centerMsg(e.item === 'medkit' ? '🩹 체력이 이미 가득해요' : '🥤 스태미나가 이미 가득해요', 1.2);
        break;
      case 'itemUsed':
        this.onItemUsed(e, me);
        break;
      case 'gunEnd': {
        const t = this.shots.get(e.sid);
        if (t) t.stopAt(new THREE.Vector3(e.x, t.pos.y, e.z));
        this.shots.delete(e.sid);
        if (e.hit || e.zombie) s.effects.push(makeImpact(s.scene, new THREE.Vector3(e.x, 1.2, e.z), '#ffb347'));
        if (e.hit === s.myId) {
          s.stunLeft = e.time;
          s.stunLabel = '🔫 총에 맞아 스턴!';
          s.flash('stun');
          s.controls.releaseAll();
          sfx.hit();
          s.centerMsg(`🔫 총에 맞았다! ${e.time}초 동안 움직일 수 없다`, 1.8);
        } else if (e.hit) {
          if (me) s.hitMarker();
          s.feed(`🔫 ${name(e.id)}의 총이 술래를 맞혔다! (${e.time}초 스턴)`, s.isHunter ? 'bad' : 'good');
        } else if (e.zombie && me) s.feed(`🔫 좀비를 ${e.time}초 동안 멈췄다`, 'good');
        break;
      }
      case 'smoke':
        s.effects.push(makeSmoke(s.scene, e.x, e.z, e.r, e.time));
        sfx.smoke(0.15 + 0.85 * this.near(e.x, e.z, 40));
        if (e.hits.includes(s.myId)) {
          this.blindLeft = e.time;
          s.centerMsg('💨 연막에 시야가 가려졌다!', e.time);
        } else if (e.hits.length && !seesHunter) s.feed(`💨 ${name(e.id)}의 연막탄이 술래의 시야를 가렸다`, 'good');
        break;
      case 'hide':
        this.lift(e.bin);
        sfx.bin(me ? 1 : this.near(this.bins.get(e.bin).x, this.bins.get(e.bin).z, 20) * 0.7);
        if (me) {
          s.forced = true;
          this.setHiding(e.bin);
          s.centerMsg(`🗑️ 숨었다! ${isTouch() ? '버튼' : 'E'}으로 나가기`, 1.6);
        }
        break;
      case 'binFull':
        s.centerMsg('🗑️ 이미 다른 생존자가 숨어 있어요', 1.2);
        break;
      case 'search': {
        const b = this.bins.get(e.bin);
        b.searchT = e.time;
        sfx.bin(me ? 1 : this.near(b.x, b.z, 25));
        if (me) {
          this.searchLeft = e.time;
          s.forced = true;
        } else {
          s.avatars.get(e.id)?.playSwing();
          if (this.hiding === e.bin) {
            s.shake = 0.3;
            s.centerMsg('🗑️ 술래가 이 쓰레기통을 뒤진다!', 0.75);
          }
        }
        break;
      }
      case 'searched': {
        const b = this.bins.get(e.bin);
        b.searchT = 0;
        if (me) this.searchLeft = 0;
        if (!e.hit) {
          if (me) s.centerMsg('🗑️ 비어 있다', 1);
          break;
        }
        this.lift(e.bin);
        sfx.bin(me || e.hit === s.myId ? 1 : this.near(b.x, b.z, 25));
        if (e.hit === s.myId) {
          this.setHiding(null);
          s.stunLeft = e.time;
          s.stunLabel = '🗑️ 끌려 나왔다!';
          s.flash('stun');
          s.controls.releaseAll();
          s.shake = 0.3;
          s.centerMsg('🗑️ 쓰레기통에서 끌려 나왔다!', 1.2);
        } else if (me) s.centerMsg(`🗑️ ${name(e.hit)}을(를) 찾아냈다!`, 1.5);
        else s.feed(`🗑️ ${name(e.hit)}이(가) 쓰레기통에서 끌려 나왔다`, 'warn');
        break;
      }
      case 'wired':
        sfx.wireDone();
        s.feed(`🔌 ${name(e.id)}이(가) 전선을 이었다`, 'good');
        break;
      default:
        break;
    }
  }

  /** 뚜껑을 잠깐 들썩인다 */
  lift(id) {
    const b = this.bins.get(id);
    if (b) b.m.userData.open = 1;
  }

  onItemUsed(e, me) {
    const s = this.s;
    const a = s.avatars.get(e.id);
    const vol = me ? 1 : 0.15 + 0.85 * (a ? this.near(a.pos.x, a.pos.z, 60) : 0);
    if (e.item === 'gun') {
      const dir = new THREE.Vector3(e.dx, 0, e.dz);
      const origin = me
        ? new THREE.Vector3(0.18, -0.15, -0.6).applyQuaternion(s.camera.quaternion).add(s.camera.position)
        : new THREE.Vector3(e.x, 1.2, e.z);
      const t = new Tracer(s.scene, origin, dir, ITEMS.GUN_SPEED);
      this.shots.set(e.sid, t);
      s.liveTracers.push(t);
      s.effects.push(makeImpact(s.scene, origin, '#ffd27a'));
      sfx.gunshot(vol);
      if (me) s.shake = 0.15;
    } else if (e.item === 'smoke') {
      s.effects.push(makeSmokeCan(s.scene, e));
      if (me || vol > 0.5) sfx.swing();
    } else if (me && e.item === 'medkit') {
      sfx.heal();
      s.hits = e.hits;
      s.centerMsg('🩹 체력 0.5칸 회복', 1.4);
    } else if (me) {
      sfx.sprint();
      s.stam.stamina = e.stamina;
      s.centerMsg(`🥤 스태미나 ${ITEMS.DRINK_STAMINA}초분 회복`, 1.4);
    }
    a?.playSwing();
  }

  // ───────────── 매 프레임 ─────────────

  update(dt) {
    const s = this.s;
    const now = performance.now();
    for (const [id, m] of this.items) {
      m.userData.spin.rotation.y += dt * 1.6;
      m.userData.spin.position.y = 0.55 + Math.sin(now / 450 + id) * 0.06;
      m.userData.ring.material.opacity = 0.6 + Math.sin(now / 300 + id) * 0.2;
    }
    for (const b of this.bins.values()) {
      const u = b.m.userData;
      if (b.searchT > 0) {
        b.searchT -= dt;
        u.open = 0.35 + Math.abs(Math.sin(now / 70)) * 0.4;
        b.m.rotation.z = Math.sin(now / 40) * 0.03;
      } else {
        u.open = Math.max(0, u.open - dt * 2.5);
        b.m.rotation.z = 0;
      }
      u.lid.rotation.x = u.open * 1.3;
    }
    this.blindLeft = Math.max(0, this.blindLeft - dt);
    this.searchLeft = Math.max(0, this.searchLeft - dt);
    this.updateHud();
    if (this.puzzle) this.updatePuzzle();
  }

  updateHud() {
    const s = this.s;
    const alive = s.status === STATUS.ALIVE && !s.cinematic;
    const blind = $('smoke-blind');
    blind.style.opacity = alive && s.isHunter ? String(Math.min(1, this.blindLeft / 0.3)) : '0';
    const touch = isTouch();
    let text = '';
    let frac = null;
    if (!alive || s.stunLeft > 0) text = '';
    else if (s.isHunter) {
      if (this.searchLeft > 0) {
        text = '🗑️ 뒤지는 중…';
        frac = 1 - this.searchLeft / BIN.SEARCH_TIME;
      } else if (!s.forced && !s.carrying && this.nearestBin()) text = touch ? '🗑️ 버튼으로 쓰레기통 뒤지기' : '🗑️ F 쓰레기통 뒤지기';
    } else if (this.hiding) text = touch ? '🗑️ 숨는 중 · 버튼으로 나가기' : '🗑️ 숨는 중 · E 나가기';
    else if (!s.forced && !s.nearestGen() && this.nearestBin()) text = touch ? '🗑️ 버튼으로 숨기' : '🗑️ E 쓰레기통에 숨기';
    $('hud-bin').classList.toggle('hidden', !text);
    $('hud-bin-text').textContent = text;
    $('hud-bin').querySelector('.bar').classList.toggle('hidden', frac === null);
    if (frac !== null) $('hud-bin-fill').style.transform = `scaleX(${frac})`;
    const btn = $('btn-bin');
    btn.classList.toggle('hidden', !text || frac !== null);
    btn.querySelector('.lbl').textContent = s.isHunter ? '뒤지기' : this.hiding ? '나가기' : '숨기';
    if (!s.isHunter) {
      const c = $('btn-crouch');
      c.classList.toggle('active', this.crouch);
      c.style.setProperty('--cd', String(this.crouch ? 0 : Math.min(1, this.slideCd / CROUCH.SLIDE_COOLDOWN)));
    }
  }

  /** 전선 수리 버튼과 전선 창. PC는 창이 떠 있는 동안 마우스 커서를 풀어 준다 */
  updatePuzzle() {
    const s = this.s;
    const w = s.cinematic ? null : this.wireGen();
    const g = w && this.wireKey === w.key ? w.g : null;
    $('btn-wire').classList.toggle('hidden', !w || !!g);
    $('btn-main').querySelector('.ico').textContent = w ? '🔌' : '🔧';
    $('btn-main').querySelector('.lbl').textContent = w ? '전선' : '수리';
    const was = this.puzzle.open;
    if (g?.wires) this.puzzle.show(`${g.id}:${g.wires.s}`, g.wires);
    else if (was) this.puzzle.close();
    if (this.puzzle.open !== was) {
      s.controls.cursorFree = this.puzzle.open;
      $('screen-game').classList.toggle('wiring', this.puzzle.open);
      const canvas = s.renderer.domElement;
      if (this.puzzle.open) {
        this.relock = document.pointerLockElement === canvas;
        if (this.relock) document.exitPointerLock();
        $('wire-title').textContent = `🔌 같은 색 전선을 이으세요 (${g.wires.s}/${WIRES.STAGES})`;
      } else if (this.relock) canvas.requestPointerLock?.()?.catch?.(() => {}); // 안 되면 다음 클릭에 고정된다
    }
    this.puzzle.update();
  }

  dispose() {
    this.puzzle?.dispose();
    for (const id of ['btn-wire', 'btn-wire-close']) $(id).removeEventListener('pointerdown', this.onWireBtn);
    for (const id of ['btn-item', 'cd-item', 'btn-bin', 'hud-bin', 'btn-wire']) $(id).classList.add('hidden');
    $('smoke-blind').style.opacity = '0';
    $('screen-game').classList.remove('hiding', 'wiring');
  }
}

/** 수리 진행도 예측이 서버가 전선 문제를 낼 자리를 앞지르지 않게 하는 상한 */
export function repairCap(progress) {
  return Math.min(0.999, (Math.floor(progress / WIRES.EVERY + 1e-3) + 1) * WIRES.EVERY);
}
