// 서버 권한 게임 시뮬레이션.
// 이동은 클라이언트가 예측해 위치를 보내고, 서버가 속도/충돌/덫 상태를 검증한다.
// 공격, 덫, 발전기, 탈출, 승패 판정은 모두 서버가 결정한다.

import { CollisionWorld } from '../../shared/collision.js';
import {
  RULES,
  ROLE,
  STATUS,
  stepStamina,
  SKINWALKER,
  SKINWALKER_STAMINA_REGEN,
  speedFor,
  matchRules,
  HUNTER_CLASS,
  SNIPER,
  ASSASSIN,
  MELEE,
  GHOST,
  aimDirection,
  VOICE,
  voiceGain,
  MANIAC,
  CLOWN,
  trapChargesFor,
  synergiesFor,
  validSurvivorClass,
  survivorStats,
  ghostWallExit,
  TRAINING,
  SPIES,
  eyeHeightFor,
  MAP_SIGHT,
  SOLDIER,
  TITAN,
  SURVIVOR_CLASS,
} from '../../shared/constants.js';
import { initTitan, handleWire, titanGrab, titanShoot, stepTitan, titanSnapshot, titanClimb } from './titan.js';
import { planTitanMatch } from './titanmap.js';
import { titanTrapSpot, titanThreadSpan } from '../../shared/titanplace.js';
import { stepGravedigger, zombifies, spawnZombie } from './gravedigger.js';
import { stepSlime } from './flesh.js';
import { stepDives } from './drowned.js';
import { stepPalcheok, isCarriedOrThrown } from './palcheok.js';
import { trainingRoster, placeDummies } from './training.js';
import {
  isForced,
  worldFor,
  useSkill,
  endDisguise,
  endPull,
  stepAnchors,
  stepPulls,
  stepWisps,
  stepDashes,
} from './abilities.js';
import { throwBall, stepBalls, placeThread, stepThreads, stepHomingTraps, distToSegment } from './clown.js';
import { useSurvivorSkill, stepTasers, stepRifles, stepClones, stepRobots, removeClone, hackView } from './survivors.js';
import {
  initNormal,
  stepNormal,
  updateCrouch,
  isSliding,
  handleSlide,
  handleHide,
  handleSearch,
  handleItem,
  handleWires,
  releaseBins,
  targetPoint,
  advanceGenerator,
} from './normal.js';
import { generateMap, planMatch, generatorBox } from './mapgen.js';

const r2 = (v) => Math.round(v * 100) / 100;

export class Game {
  /**
   * @param {{id:string,name:string,scls?:string}[]} roster  scls: 생존자 직업 (메인 화면에서 고름)
   * @param {{hunterId?:string, hunterClass?:string, hunters?:{id:string,cls:string}[], theme?:string, seed?:number, rand?:()=>number, emit:(toId:string|null,msg:object)=>void}} opts
   *   hunters: 술래 목록과 각자의 직업 (6명 이상이면 2명). 없으면 hunterId/hunterClass 하나
   *   theme: 맵 테마 ('village' | 'mine')
   *   emit(null, msg)는 전체 방송, emit(id, msg)는 한 명에게 전송
   *   training: { mode: 'hunter'|'survivor', cls } 훈련장 (roster는 나 한 명, 허수아비는 여기서 만든다)
   */
  constructor(roster, opts) {
    this.rand = opts.rand || Math.random;
    this.emit = opts.emit;
    this.seed = opts.seed ?? Math.floor(this.rand() * 2 ** 31);
    // 입체기동 이벤트 모드: 전용 맵, 술래(거인) 1명, 발전기 없음, 10분
    this.titan = opts.mode === 'titan' && !opts.training;
    this.mode = this.titan ? 'titan' : 'normal';
    this.map = generateMap(this.seed, this.titan ? 'titan' : opts.theme);
    this.matchTime = this.titan ? TITAN.MATCH_TIME : RULES.MATCH_TIME;
    this.S = this.titan ? TITAN.SKILL_SCALE : 1; // 거인 직업 스킬 사거리·크기 배율
    this.hunterRadius = this.titan ? TITAN.RADIUS : RULES.PLAYER_RADIUS;

    // 훈련장: 제한 시간·승패 없음, 기본 규칙(체력 3칸, 발전기 5개, 피해 감소 없음)
    this.training = null;
    let dummies = [];
    if (opts.training) {
      const mode = opts.training.mode === ROLE.SURVIVOR ? ROLE.SURVIVOR : ROLE.HUNTER;
      this.training = { mode };
      const t = trainingRoster(roster[0], mode, opts.training.cls);
      roster = t.roster;
      opts = { ...opts, hunters: t.hunters };
      dummies = t.dummies;
    }
    this.rules = matchRules(this.training ? 1 : roster.length);
    if (this.titan) this.rules = { ...this.rules, hunters: 1, generators: 0, titan: true };
    const validCls = (c) =>
      Object.values(HUNTER_CLASS).includes(c) && !(this.titan && TITAN.BANNED_CLASSES.includes(c)) ? c : HUNTER_CLASS.MANIAC;
    let hunters = opts.hunters;
    if (!hunters) {
      const id = opts.hunterId ?? roster[Math.floor(this.rand() * roster.length)].id;
      hunters = [{ id, cls: opts.hunterClass }];
    }
    hunters = hunters.filter((h) => roster.some((p) => p.id === h.id)).map((h) => ({ id: h.id, cls: validCls(h.cls) }));
    if (this.titan) hunters = hunters.slice(0, 1);
    const hunterCls = new Map(hunters.map((h) => [h.id, h.cls]));
    this.hunterIds = hunters.map((h) => h.id);
    this.hunterClass = hunters[0].cls; // 첫 번째 술래의 직업 (호환용)
    const survivors = roster.filter((p) => !hunterCls.has(p.id));
    const plan = this.titan
      ? planTitanMatch(this.map, survivors.length, this.rand)
      : planMatch(this.map, survivors.length, this.rand, this.rules.generators, hunters.length);

    this.world = new CollisionWorld(this.map.boxes);
    // 유령 전용: 담장·벽을 뺀 충돌 세계
    this.ghostWorld = new CollisionWorld(this.map.boxes.filter((b) => !GHOST.PASS_KINDS.includes(b.kind)));
    // 유령이 통과하는 담장·벽만: 빠져나오는 순간을 감지해 1초 감속
    this.ghostWallWorld = new CollisionWorld(this.map.boxes.filter((b) => GHOST.PASS_KINDS.includes(b.kind)));
    // 생존자 시야 판정용: 발전기 상자를 넣기 전 세계 (발전기 자신에 가리지 않도록)
    this.sightWorld = new CollisionWorld(this.map.boxes);
    this.gens = plan.generators.map((g) => ({ ...g, progress: 0, done: false, repairers: 0, wireStage: 0, wires: null }));
    for (const g of this.gens) {
      this.world.add(generatorBox(g));
      this.ghostWorld.add(generatorBox(g));
    }

    this.players = new Map();
    const make = (p, role, spawn) => {
      const yaw = this.rand() * Math.PI * 2;
      const cls = role === ROLE.HUNTER ? hunterCls.get(p.id) : null;
      const scls = role === ROLE.SURVIVOR ? validSurvivorClass(p.scls) : null;
      const stats = survivorStats(scls, this.rules.hitsToCatch);
      if (cls === HUNTER_CLASS.SKINWALKER) stats.staminaMax = SKINWALKER.STAMINA_MAX; // 살가죽: 변장 중 달리기용 5초
      this.players.set(p.id, {
        id: p.id,
        name: p.name,
        role,
        x: spawn.x,
        z: spawn.z,
        yaw,
        pitch: 0,
        status: STATUS.ALIVE,
        hits: 0,
        invulnUntil: 0,
        stunUntil: 0,
        stamina: stats.staminaMax,
        staminaMax: stats.staminaMax,
        maxHits: stats.maxHits, // 푸드파이터는 +4칸
        regenWait: 0,
        wantsRun: false,
        moving: false,
        running: false,
        interact: false,
        repairing: false,
        budget: 0,
        corr: 0,
        charges: trapChargesFor(cls).max, // 미치광이 덫 3개, 광대 실 4개
        chargeTimer: 0,
        attackReadyAt: 0,
        aiming: false,
        invisUntil: 0, // 암살자 투명화 끝나는 시각
        skillReadyAt: 0,
        slowUntil: 0, // 기습 후 감속 끝나는 시각
        wallSlowUntil: 0, // 유령: 벽을 빠져나온 뒤 감속 끝나는 시각
        inWall: false, // 유령: 벽을 지나는 중
        jumpUntil: 0, // 점프 착지 시각
        pullUntil: 0, // 선장 닻에 끌려오는 중
        pulledBy: null,
        carrying: null, // 팔척귀신: 들고 있는 생존자 id
        carryUntil: 0,
        carriedBy: null, // 생존자: 나를 들고 있는 팔척귀신 id
        thrown: null, // 생존자: 팔척귀신이 던져 날아가는 중 { by, dir, traveled }
        disguiseAs: null, // 살가죽: 변장한 생존자 id
        dashPhase: null, // 질주자: 'windup' | 'dash'
        dashT: 0,
        dashDir: null,
        slows: [], // 생존자 감속 목록 { from, until, factor, noRun }
        revealUntil: 0, // 광대 실에 걸려 몸이 빛나는 동안
        sskillReadyAt: 0, // 생존자 직업 스킬 쿨타임
        rifleSlowUntil: 0, // 술래: 군인 소총에 맞아 느려진 동안
        rifleStacks: 0, // 술래: 소총 감속 겹 수 (첫 발 29.74%, 한 발마다 2% 더)
        hackUntil: 0, // 해커: 술래 위치가 보이는 동안
        slimeTimer: 0, // 살덩이: 움직인 시간 (1초마다 웅덩이)
        lastMovedAt: -1, // 마지막으로 위치가 바뀐 시각
        slimeNextAt: 0, // 생존자: 다음 점액 피해를 받을 수 있는 시각
        ammo: scls === 'soldier' ? SOLDIER.MAG : 0, // 군인 소총 남은 탄
        reloadUntil: 0, // 군인: 장전이 끝나는 시각
        boostUntil: 0, // 마라토너: 스퍼트(스태미나 무제한 + 3% 빠름)가 끝나는 시각
        // 일반 모드 전용 (normal.js)
        crouch: false, // 생존자: 숙임 (개구멍 통과 가능)
        slideUntil: 0,
        slideReadyAt: 0,
        hiding: null, // 생존자: 숨어 있는 쓰레기통 id
        item: null, // 생존자: 들고 있는 아이템
        search: null, // 술래: 쓰레기통을 뒤지는 중 { bin, until }
        cast: null, // 술래: 빨간 경로를 보여 주는 중 { until, dir, fire }
        blindUntil: 0, // 술래: 연막탄에 시야가 가려진 동안
        graveTimer: 0, // 파묘자: 12초마다 무덤
        cls,
        scls,
        dummy: !!p.dummy, // 훈련장 허수아비 (움직이지 않고 공격하지 않음)
      });
    };
    hunters.forEach((h, i) => make(roster.find((p) => p.id === h.id), ROLE.HUNTER, plan.hunterSpawns[i]));
    survivors.forEach((p, i) => make(p, ROLE.SURVIVOR, plan.survivorSpawns[i]));
    if (this.training) this.placeTrainingDummies(roster[0].id, dummies);

    this.hunterId = this.hunterIds[0];
    this.traps = [];
    this.trapSeq = 0;
    this.bullets = [];
    this.bulletSeq = 0;
    this.anchors = [];
    this.anchorSeq = 0;
    this.wisps = [];
    this.wispSeq = 0;
    this.balls = [];
    this.ballSeq = 0;
    this.threads = [];
    this.threadSeq = 0;
    this.tasers = [];
    this.taserSeq = 0;
    this.rifleShots = [];
    this.rifleSeq = 0;
    this.slimes = []; // 살덩이 점액 웅덩이 { id, owner, x, z, born, r0(처음 반경) }
    this.slimeSeq = 0;
    this.clones = [];
    this.cloneSeq = 0;
    this.robots = [];
    this.robotSeq = 0;
    this.graves = []; // 파묘자 무덤 { id, owner, x, z, rot }
    this.graveSeq = 0;
    this.zombies = []; // 좀비 (AI)
    this.zombieSeq = 0;
    this.synergies = synergiesFor(hunters.map((h) => h.cls)); // 술래 2명의 직업 조합 (함정 듀오)
    // 생존자 지도: 생존자가 다가가 찾은 발전기(모두 공유), 생존자가 잡힌 자리
    this.foundGens = new Set();
    this.deaths = [];
    this.exit = null;
    this.time = 0;
    this.ended = false;
    this.result = null;
    if (this.titan) initTitan(this);
    else initNormal(this, plan);
  }

  /** a가 b를 볼 수 있는지 (벽에 가리지 않음). 입체기동 모드는 높이까지 따진다 (거인은 머리·가슴·발 높이 중 하나) */
  lineOfSight(a, b) {
    if (!this.titan) {
      const t = targetPoint(this, a, b);
      return !this.world.segmentBlocked(a.x, a.z, t.x, t.z);
    }
    const by = (b.y || 0) + 1;
    const from = a.role === ROLE.HUNTER ? [TITAN.EYE_HEIGHT, TITAN.HEIGHT * 0.55, 2] : [(a.y || 0) + RULES.EYE_HEIGHT];
    return from.some((ay) => !this.world.segmentBlocked3(a.x, ay, a.z, b.x, by, b.z));
  }

  /** 훈련장: 허수아비를 내 시작 위치 주변 정해진 거리쯤에 세우고, 나는 가장 가까운 허수아비를 바라본다 */
  placeTrainingDummies(meId, dummies) {
    const me = this.players.get(meId);
    const spots = placeDummies(this.world, me, dummies.map((d) => d.dist), this.rand);
    const face = (a, b) => Math.atan2(-(b.x - a.x), -(b.z - a.z));
    dummies.forEach((d, i) => {
      const q = this.players.get(d.id);
      Object.assign(q, spots[i]);
      q.yaw = face(q, me);
      q.home = { x: q.x, z: q.z, yaw: q.yaw };
    });
    if (spots.length) me.yaw = face(me, spots[0]);
  }

  /** 훈련장: 쓰러진 허수아비는 3초 뒤 제자리에서 체력이 가득 찬 채로 다시 일어난다 */
  reviveDummies() {
    for (const q of this.players.values()) {
      if (!q.dummy || q.status !== STATUS.CAUGHT || this.time < q.reviveAt) continue;
      Object.assign(q, { status: STATUS.ALIVE, hits: 0, x: q.home.x, z: q.home.z, yaw: q.home.yaw, slows: [], stunUntil: 0, revealUntil: 0, carriedBy: null, thrown: null });
      this.emit(null, { t: 'event', kind: 'revived', id: q.id, name: q.name });
    }
  }

  /** 게임 시작 시 각 플레이어에게 보낼 데이터 */
  startPayload(forId) {
    return {
      t: 'start',
      you: forId,
      rules: this.rules,
      hunterClass: this.players.get(forId)?.cls ?? this.hunterClass,
      map: this.map,
      generators: this.gens.map((g) => ({ id: g.id, x: g.x, z: g.z, rot: g.rot })),
      slimes: this.slimes.map((w) => ({ id: w.id, x: r2(w.x), z: r2(w.z), born: r2(w.born), r0: w.r0 })),
      synergies: this.synergies,
      mode: this.mode,
      matchTime: this.matchTime,
      ...(this.titan ? { guns: this.guns.map((g) => ({ id: g.id, x: g.x, y: g.y, z: g.z })) } : { bins: this.bins.map((b) => ({ id: b.id, x: b.x, z: b.z })) }),
      ...(this.training ? { training: this.training } : {}),
      players: [...this.players.values()].map((p) => ({
        id: p.id,
        name: p.name,
        ...(p.dummy ? { dummy: 1 } : {}),
        role: p.role,
        cls: p.cls,
        scls: p.scls,
        mx: p.maxHits,
        stm: p.staminaMax,
        x: r2(p.x),
        z: r2(p.z),
        yaw: r2(p.yaw),
      })),
    };
  }

  isStunned(p) {
    return this.time < p.stunUntil;
  }

  /** 발전기 수리 중: 살아 있는 생존자가 고치지 않은 발전기 옆에서 상호작용 키를 누르고 있음 */
  isRepairing(p) {
    return p.role === ROLE.SURVIVOR && p.status === STATUS.ALIVE && p.interact && !p.pulledBy && !isCarriedOrThrown(p) && !!this.nearestGen(p);
  }

  /** 생존자 감속: factor 배율로 duration초 (from부터, 기본은 지금). noRun이면 그동안 달리기 불가 */
  addSlow(s, factor, duration, { noRun = false, from = this.time } = {}) {
    s.slows.push({ from, until: from + duration, factor, noRun });
  }

  /** 지금 걸린 감속 중 가장 센 것 (여러 개가 겹치면 곱하지 않고 가장 느린 배율) */
  slowState(s) {
    let factor = 1;
    let noRun = false;
    let left = 0;
    for (const sl of s.slows) {
      if (this.time < sl.from || this.time >= sl.until) continue;
      factor = Math.min(factor, sl.factor);
      noRun ||= sl.noRun;
      left = Math.max(left, sl.until - this.time);
    }
    return { factor, noRun, left };
  }

  isRevealed(p) {
    return this.time < p.revealUntil;
  }

  /** (x,z) 반경 r 안의 닌자 분신을 지운다 (술래 공격에 맞음). 지웠으면 true */
  hitCloneNear(x, z, r, byId) {
    const c = this.clones.find((c) => Math.hypot(c.x - x, c.z - z) <= r);
    if (!c) return false;
    removeClone(this, c, byId);
    return true;
  }

  /** 클라이언트 입력: 위치/시점/달리기/상호작용 */
  handleInput(id, msg) {
    const p = this.players.get(id);
    if (!p || this.ended || p.status !== STATUS.ALIVE) return;
    if (typeof msg.yaw === 'number' && Number.isFinite(msg.yaw)) p.yaw = msg.yaw;
    if (typeof msg.pitch === 'number' && Number.isFinite(msg.pitch)) p.pitch = Math.max(-1.5, Math.min(1.5, msg.pitch));
    p.wantsRun = (p.role === ROLE.SURVIVOR || p.cls === HUNTER_CLASS.SKINWALKER) && !!msg.run;
    p.moving = !!msg.moving;
    p.interact = p.role === ROLE.SURVIVOR && !!msg.interact;
    p.aiming = p.cls === HUNTER_CLASS.SNIPER && !!msg.aim;

    if (!this.titan) updateCrouch(this, p, msg.crouch);

    // 서버가 위치를 보정한 뒤에 도착한 옛 입력은 위치를 무시한다
    if (msg.corr !== p.corr) return;
    if (!Number.isFinite(msg.x) || !Number.isFinite(msg.z)) return;

    // 덫에 걸렸거나 발전기를 수리하는 동안에는 움직일 수 없다
    if (this.isStunned(p) || this.isRepairing(p)) {
      if (Math.hypot(msg.x - p.x, msg.z - p.z) > 0.05) this.correct(p);
      return;
    }
    // 닻에 끌려오거나 질주 중에는 서버가 위치를 정한다 (끝날 때 위치 보정을 보냄)
    if (isForced(this, p)) return;

    let tx = msg.x;
    let tz = msg.z;
    const dx = tx - p.x;
    const dz = tz - p.z;
    const dist = Math.hypot(dx, dz);
    let clamped = false;
    if (dist > p.budget) {
      const k = p.budget / dist;
      tx = p.x + dx * k;
      tz = p.z + dz * k;
      clamped = true;
    }
    const radius = p.role === ROLE.HUNTER ? this.hunterRadius : RULES.PLAYER_RADIUS;
    const res = worldFor(this, p).move(p.x, p.z, tx - p.x, tz - p.z, radius);
    p.budget = Math.max(0, p.budget - Math.hypot(res.x - p.x, res.z - p.z));
    if (p.cls === HUNTER_CLASS.GHOST && ghostWallExit(p, this.ghostWallWorld, p.x, p.z, res.x, res.z)) {
      p.wallSlowUntil = this.time + GHOST.WALL_SLOW_TIME;
      p.budget = Math.min(p.budget, RULES.HUNTER_SPEED * GHOST.WALL_SLOW_FACTOR * 0.6);
    }
    if (Math.hypot(res.x - p.x, res.z - p.z) > 1e-4) p.lastMovedAt = this.time;
    p.x = res.x;
    p.z = res.z;
    if (clamped || Math.hypot(res.x - msg.x, res.z - msg.z) > 0.15) this.correct(p);
  }

  correct(p) {
    p.corr++;
    this.emit(p.id, { t: 'correct', x: r2(p.x), z: r2(p.z), corr: p.corr, ...(this.titan ? { y: r2(p.y || 0) } : {}) });
  }

  /** 공격 키: 미치광이는 방망이, 저격수는 저격총. msg.yaw/pitch는 누른 순간의 시점 */
  handleAttack(id, msg = {}) {
    const p = this.players.get(id);
    if (!p || this.ended || p.status !== STATUS.ALIVE) return;
    // 입체기동 모드의 생존자: 지붕에서 주운 총 한 발
    if (this.titan && p.role === ROLE.SURVIVOR && !isCarriedOrThrown(p)) {
      titanShoot(this, p, msg);
      return;
    }
    if (p.role !== ROLE.HUNTER) return;
    if (this.time < p.attackReadyAt || isForced(this, p) || this.isStunned(p)) return;
    if (p.carrying) return; // 팔척귀신: 생존자를 들고 있는 동안에는 주먹 불가
    if (p.cls === HUNTER_CLASS.FLESH) return; // 살덩이: 기본 공격 없음
    if (Number.isFinite(msg.yaw)) p.yaw = msg.yaw;
    if (Number.isFinite(msg.pitch)) p.pitch = Math.max(-1.5, Math.min(1.5, msg.pitch));
    if (this.titan) {
      // 입체기동 모드의 거인: 기본 공격은 모두 잡기 (살가죽은 변장이 풀림)
      if (p.disguiseAs) endDisguise(this, p);
      if (this.isInvisible(p)) this.endInvis(p, 'hit');
      titanGrab(this, p);
      return;
    }
    if (p.cls === HUNTER_CLASS.SNIPER) {
      this.fire(p);
      return;
    }
    if (p.cls === HUNTER_CLASS.CLOWN) {
      throwBall(this, p);
      return;
    }
    // 근접 공격: 직업마다 사거리·쿨타임이 다르다 (방망이, 쿠나이, 후크, 할퀴기, 갈고리, 발차기)
    const melee = MELEE[p.cls] || MELEE.maniac;
    const range = melee.range;
    p.attackReadyAt = this.time + melee.cooldown;
    // 살가죽: 공격 키를 누르면 명중과 상관없이 변장이 풀린다
    if (p.disguiseAs) endDisguise(this, p);
    // 투명한 암살자의 휘두르기는 생존자에게 알리지 않는다
    if (this.isInvisible(p)) this.emitToSeers({ t: 'event', kind: 'swing', id });
    else this.emit(null, { t: 'event', kind: 'swing', id });

    const fx = -Math.sin(p.yaw);
    const fz = -Math.cos(p.yaw);
    let best = null;
    let bestDist = Infinity;
    // 닌자 분신도 맞힐 수 있다 (맞으면 사라짐). 가장 가까운 대상 하나만
    for (const s of [...this.players.values(), ...this.clones.map((c) => ({ ...c, clone: c, role: ROLE.SURVIVOR, status: STATUS.ALIVE }))]) {
      if (s.role !== ROLE.SURVIVOR || s.status !== STATUS.ALIVE || s.hiding) continue;
      const dx = s.x - p.x;
      const dz = s.z - p.z;
      const d = Math.hypot(dx, dz);
      if (d > range + RULES.PLAYER_RADIUS) continue;
      if (d > 0.4) {
        const cos = (dx * fx + dz * fz) / d;
        if (cos < Math.cos(RULES.ATTACK_HALF_ANGLE)) continue;
      }
      if (!this.lineOfSight(p, s)) continue;
      if (d < bestDist) {
        best = s;
        bestDist = d;
      }
    }
    if (best?.clone) {
      removeClone(this, best.clone, id);
      return;
    }
    if (!best || this.time < best.invulnUntil) return;
    this.damage(best, id, 1);
    // 투명화 중 생존자를 맞히면 바로 풀린다
    if (this.isInvisible(p)) this.endInvis(p, 'hit');
  }

  isInvisible(p) {
    return p.cls === HUNTER_CLASS.ASSASSIN && this.time < p.invisUntil;
  }

  /** 생존자(관전 중인 생존자 포함)에게만 보낸다 */
  emitToSurvivors(msg) {
    for (const q of this.players.values()) if (q.role === ROLE.SURVIVOR) this.emit(q.id, msg);
  }

  /** 생존자가 아닌 사람(술래, 관전자)에게만 보낸다 */
  emitToSeers(msg) {
    for (const q of this.players.values()) {
      if (q.role !== ROLE.SURVIVOR || q.status !== STATUS.ALIVE) this.emit(q.id, msg);
    }
  }

  /** 마라토너 스퍼트 중: 스태미나 무제한 + 이동 속도 3% 증가 */
  isBoosted(p) {
    return p.scls === SURVIVOR_CLASS.MARATHONER && this.time < p.boostUntil;
  }

  isAirborne(p) {
    return this.time < p.jumpUntil;
  }

  /** 점프: 땅에 있을 때만. 생존자는 스태미나 1초분이 있어야 한다. 덫에 걸린 동안은 못 뜀 */
  handleJump(id) {
    const p = this.players.get(id);
    if (!p || this.ended || p.status !== STATUS.ALIVE) return;
    if (this.titan && p.air) {
      titanClimb(this, p); // 입체기동: 벽에 붙은 채 점프하면 지붕으로 (공중에서는 점프 없음)
      return;
    }
    if (this.isAirborne(p) || this.isStunned(p) || this.isRepairing(p) || isForced(this, p)) return; // 수리 중에도 못 뜀
    if (p.crouch) return; // 숙이거나 미끄러지는 동안에는 못 뜀
    if (p.role === ROLE.SURVIVOR && !this.isBoosted(p)) {
      // 마라토너 스퍼트 중에는 스태미나를 쓰지 않는다
      if (p.stamina < RULES.JUMP_STAMINA) return;
      p.stamina -= RULES.JUMP_STAMINA;
      p.regenWait = RULES.STAMINA_REGEN_DELAY;
    }
    p.jumpUntil = this.time + RULES.JUMP_TIME;
  }

  /** 입체기동 모드: 와이어 키 (생존자) */
  handleWire(id, msg = {}) {
    const p = this.players.get(id);
    if (!p || this.ended) return;
    handleWire(this, p, msg);
  }

  /** 일반 모드 전용 조작: 슬라이딩, 쓰레기통 숨기·뒤지기, 아이템, 전선 (입체기동 모드에서는 무시) */
  handleNormal(id, msg) {
    const p = this.players.get(id);
    if (!p || this.ended || this.titan || p.status !== STATUS.ALIVE) return;
    if (msg.t === 'slide') handleSlide(this, p);
    else if (msg.t === 'hide') handleHide(this, p);
    else if (msg.t === 'search') handleSearch(this, p);
    else if (msg.t === 'item') handleItem(this, p, msg);
    else if (msg.t === 'wires') handleWires(this, p, msg);
  }

  /** 스킬 키: 직업마다 다르다. msg.yaw는 누른 순간의 시점 */
  handleSkill(id, msg = {}) {
    const p = this.players.get(id);
    if (!p || this.ended || p.status !== STATUS.ALIVE) return;
    if (p.role === ROLE.SURVIVOR) {
      useSurvivorSkill(this, p, msg); // 의사·경찰·군인·닌자·엔지니어
      return;
    }
    if (this.isStunned(p)) return; // 테이저건에 맞은 술래
    if (Number.isFinite(msg.yaw)) p.yaw = msg.yaw;
    if (p.cls !== HUNTER_CLASS.ASSASSIN) {
      useSkill(this, p, msg); // 선장·유령·살가죽·질주자·익사자
      return;
    }
    // 암살자 투명화 (15초, 끝난 뒤 쿨타임 8초)
    if (this.isInvisible(p) || this.time < p.skillReadyAt || isForced(this, p)) return;
    p.invisUntil = this.time + ASSASSIN.INVIS_TIME;
    this.emitToSeers({ t: 'event', kind: 'invis', id, on: true });
    // 최고의 스파이들: 투명해지는 순간 0.5초 동안 모든 생존자 위치가 암살자에게 보인다 (벽 너머로 빛남)
    if (this.synergies.includes('spies')) this.emit(id, { t: 'event', kind: 'spyReveal', id, time: SPIES.REVEAL_TIME });
  }

  endInvis(p, reason) {
    p.invisUntil = 0;
    p.skillReadyAt = this.time + ASSASSIN.SKILL_COOLDOWN;
    // 생존자를 맞혀서 풀렸을 때만 3.5초간 감속 (시간이 다 돼서 풀리면 감속 없음)
    if (reason === 'hit') p.slowUntil = this.time + ASSASSIN.SLOW_TIME;
    this.emit(null, { t: 'event', kind: 'invis', id: p.id, on: false, reason });
  }

  /** 생존자에게 피해. 맞으면 1.5초 무적(invuln: false면 무적 없음), 체력이 다 닳으면 잡힘. 2인 규칙이면 모든 피해 절반 */
  damage(s, byId, amount, extra = {}, { invuln = true, raw = false } = {}) {
    if (s.hiding) return; // 쓰레기통에 숨은 동안에는 맞지 않는다
    if (!raw) amount *= this.rules.damageFactor ?? 1; // raw: 배율을 받지 않음 (입체기동 낙하 피해, 살덩이 점액)
    // 0.2칸 같은 소수 피해가 쌓여도 오차가 남지 않도록
    s.hits = Math.min(s.maxHits, Math.round((s.hits + amount) * 1e6) / 1e6); // 광대 공은 0.75칸
    if (invuln) s.invulnUntil = this.time + RULES.HIT_INVULNERABLE;
    if (s.hits >= s.maxHits - 1e-9) {
      s.status = STATUS.CAUGHT;
      if (s.dummy) s.reviveAt = this.time + TRAINING.REVIVE_TIME;
      else this.deaths.push({ x: r2(s.x), z: r2(s.z), id: s.id });
      s.repairing = false;
      // 좀비나 파묘자에게 잡힌 생존자는 그 자리에서 바로 좀비가 된다 (훈련장 허수아비는 다시 일어나므로 제외)
      const zombie = !s.dummy && zombifies(this, byId, extra) ? spawnZombie(this, byId, s.x, s.z, s) : null;
      this.emit(null, { t: 'event', kind: 'caught', id: s.id, by: byId, name: s.name, dmg: amount, ...extra, ...(zombie ? { zombified: zombie.id } : {}) });
      this.checkEnd();
    } else {
      this.emit(null, {
        t: 'event',
        kind: 'hit',
        id: s.id,
        by: byId,
        hits: s.hits,
        max: s.maxHits,
        dmg: amount,
        ...extra,
      });
    }
  }

  /** 저격총 발사: 총알은 초속 150m로 날아가며 장애물에 막힌다 (거리 제한 없음) */
  fire(p) {
    p.attackReadyAt = this.time + SNIPER.SHOT_COOLDOWN;
    const dir = aimDirection(p.yaw, p.pitch);
    const b = {
      id: ++this.bulletSeq,
      owner: p.id,
      ox: p.x,
      oy: eyeHeightFor(p.cls),
      oz: p.z,
      x: p.x,
      y: eyeHeightFor(p.cls),
      z: p.z,
      dir,
      traveled: 0,
      aimed: p.aiming, // 조준한 상태로 쏜 총알: 맞은 생존자 2초간 10% 감속
    };
    this.bullets.push(b);
    this.emit(null, {
      t: 'event',
      kind: 'shot',
      id: p.id,
      bid: b.id,
      x: r2(b.x),
      y: r2(b.y),
      z: r2(b.z),
      dx: Math.round(dir.x * 1e4) / 1e4,
      dy: Math.round(dir.y * 1e4) / 1e4,
      dz: Math.round(dir.z * 1e4) / 1e4,
    });
    return b;
  }

  /** 총알을 dt만큼 진행. 작은 간격으로 나눠 생존자 → 장애물 순으로 검사 */
  stepBullets(dt) {
    const STEP = 0.25;
    const LIMIT = 100; // 맵(±75) 밖으로 나가면 사라짐
    for (const b of [...this.bullets]) {
      let remain = SNIPER.BULLET_SPEED * dt;
      let end = null;
      while (remain > 0 && !end) {
        const s = Math.min(STEP, remain);
        remain -= s;
        b.x += b.dir.x * s;
        b.y += b.dir.y * s;
        b.z += b.dir.z * s;
        b.traveled += s;
        for (const t of this.players.values()) {
          if (t.role !== ROLE.SURVIVOR || t.status !== STATUS.ALIVE || t.hiding) continue;
          if (b.y < 0 || b.y > SNIPER.BODY_HEIGHT) continue;
          if (Math.hypot(t.x - b.x, t.z - b.z) > SNIPER.HIT_RADIUS) continue;
          end = { hit: t.id };
          // 무적 중이면 피해 없이 막힌다
          if (this.time >= t.invulnUntil) {
            const flat = Math.hypot(b.x - b.ox, b.z - b.oz);
            const far = flat >= SNIPER.FAR_DISTANCE;
            const dist = Math.round(flat);
            // 최고의 스파이들: 35m 밖에서 맞히면 즉사 (푸드파이터도)
            if (this.synergies.includes('spies') && flat >= SPIES.KILL_DISTANCE) {
              this.damage(t, b.owner, t.maxHits - t.hits, { far, dist, aimed: b.aimed ? 1 : 0, spyKill: 1 });
            } else this.damage(t, b.owner, far ? SNIPER.FAR_DAMAGE : SNIPER.NEAR_DAMAGE, { far, dist, aimed: b.aimed ? 1 : 0 });
            if (b.aimed && t.status === STATUS.ALIVE) this.addSlow(t, SNIPER.AIM_HIT_SLOW_FACTOR, SNIPER.AIM_HIT_SLOW_TIME);
          } else end.blocked = true;
          break;
        }
        if (!end && b.y >= 0 && b.y <= SNIPER.BODY_HEIGHT && this.hitCloneNear(b.x, b.z, SNIPER.HIT_RADIUS, b.owner)) end = { hit: null };
        if (!end && this.world.pointBlocked(b.x, b.y, b.z)) end = { hit: null };
        if (!end && (Math.abs(b.x) > LIMIT || Math.abs(b.z) > LIMIT || b.y > 80)) end = { hit: null, out: true };
      }
      if (end) {
        this.bullets.splice(this.bullets.indexOf(b), 1);
        this.emit(null, { t: 'event', kind: 'bulletEnd', bid: b.id, x: r2(b.x), y: r2(b.y), z: r2(b.z), hit: end.hit, out: !!end.out });
      }
    }
  }

  handleTrap(id, msg = {}) {
    const p = this.players.get(id);
    if (!p || this.ended || p.role !== ROLE.HUNTER || p.status !== STATUS.ALIVE || this.isStunned(p) || p.search) return;
    if (p.charges <= 0) return;
    if (this.titan) {
      this.handleTitanTrap(p, msg);
      return;
    }
    if (p.cls === HUNTER_CLASS.CLOWN) {
      placeThread(this, p); // 광대: 좌우 벽 사이 실 함정
      return;
    }
    if (p.cls !== HUNTER_CLASS.MANIAC) return;
    p.charges--;
    const trap = { id: ++this.trapSeq, x: p.x, z: p.z, owner: id };
    this.traps.push(trap);
    this.emit(id, { t: 'event', kind: 'trapPlaced', trapId: trap.id });
  }

  /** 입체기동 모드: 조준한 곳(거인 몸 바깥 25m 안)에 미치광이 덫(지붕·땅) 또는 광대 공중 실(벽·집 사이) */
  handleTitanTrap(p, msg) {
    if (p.cls !== HUNTER_CLASS.MANIAC && p.cls !== HUNTER_CLASS.CLOWN) return;
    if (isForced(this, p)) return;
    if (Number.isFinite(msg.yaw)) p.yaw = msg.yaw;
    if (Number.isFinite(msg.pitch)) p.pitch = Math.max(-1.5, Math.min(1.5, msg.pitch));
    if (p.cls === HUNTER_CLASS.MANIAC) {
      const spot = titanTrapSpot(this.world, p.x, p.z, p.yaw, p.pitch);
      if (!spot) {
        this.emit(p.id, { t: 'event', kind: 'trapFail' });
        return;
      }
      p.charges--;
      const trap = { id: ++this.trapSeq, x: spot.x, y: spot.y, z: spot.z, owner: p.id };
      this.traps.push(trap);
      this.emit(p.id, { t: 'event', kind: 'trapPlaced', trapId: trap.id });
      return;
    }
    const span = titanThreadSpan(this.world, p.x, p.z, p.yaw, p.pitch);
    if (!span) {
      this.emit(p.id, { t: 'event', kind: 'threadFail' });
      return;
    }
    p.charges--;
    const th = { id: ++this.threadSeq, owner: p.id, ...span, cx: span.ax, cz: span.az, fx: 0, fz: 0, rx: 0, rz: 0, t: 0, dir: 1, tMin: 0, tMax: 0 };
    this.threads.push(th);
    this.emit(p.id, { t: 'event', kind: 'threadPlaced', threadId: th.id });
  }

  removePlayer(id) {
    const p = this.players.get(id);
    if (!p) return;
    this.players.delete(id);
    releaseBins(this, id);
    // 그 선장에게 끌려오던 생존자는 풀어 준다
    for (const s of this.players.values()) if (s.pulledBy === id) endPull(this, s);
    // 그 팔척귀신이 들고 있던 생존자는 그 자리에 내려온다
    for (const s of this.players.values()) {
      if (s.carriedBy !== id) continue;
      s.carriedBy = null;
      s.budget = 0;
      if (s.status === STATUS.ALIVE) this.correct(s);
    }
    this.wisps = this.wisps.filter((w) => w.target !== id);
    this.clones = this.clones.filter((c) => c.owner !== id);
    if (this.ended) return;
    const huntersLeft = [...this.players.values()].some((q) => q.role === ROLE.HUNTER);
    if (p.role === ROLE.HUNTER && !huntersLeft) {
      // 술래가 모두 나가면 생존자 승리
      this.finish('survivors', 'hunterLeft');
    } else {
      this.emit(null, { t: 'event', kind: 'left', id, name: p.name });
      this.checkEnd();
    }
  }

  tick(dt) {
    if (this.ended) return;
    this.time += dt;
    if (this.training) this.reviveDummies();

    for (const p of this.players.values()) {
      if (p.status !== STATUS.ALIVE) continue;
      const stunned = this.isStunned(p);
      const slow = p.role === ROLE.SURVIVOR ? this.slowState(p) : { factor: 1, noRun: false };
      if (p.role === ROLE.SURVIVOR) {
        p.slows = p.slows.filter((sl) => this.time < sl.until);
        if (this.isBoosted(p)) {
          // 마라토너 스퍼트: 달려도 스태미나가 줄지 않는다 (회복은 그대로)
          p.running = p.wantsRun && !stunned && !slow.noRun && !p.crouch && p.moving;
          stepStamina(p, false, false, dt, p.staminaMax);
        } else p.running = stepStamina(p, p.wantsRun && !stunned && !slow.noRun && !p.crouch, p.moving && !stunned, dt, p.staminaMax);
      } else {
        // 살가죽: 변장 중에만 달릴 수 있음 (변장이 아니면 회복만)
        p.running =
          p.cls === HUNTER_CLASS.SKINWALKER
            ? stepStamina(p, p.wantsRun && !!p.disguiseAs && !stunned, p.moving && !stunned, dt, p.staminaMax, SKINWALKER_STAMINA_REGEN)
            : false;
        // 덫(실) 충전: 최대치보다 적으면 미치광이 30초, 광대 23초마다 1개 회복
        const ch = trapChargesFor(p.cls);
        if (p.charges < ch.max) {
          p.chargeTimer += dt;
          if (p.chargeTimer >= ch.cooldown) {
            p.charges++;
            p.chargeTimer -= ch.cooldown;
          }
        }
        if (p.charges >= ch.max) p.chargeTimer = 0;
      }
      // 이동 허용량(속도 × 시간, 네트워크 지연을 위해 약간의 여유)
      const speed = speedFor(p.role, p.running || (p.wantsRun && (p.stamina > 0 || this.isBoosted(p))), {
        cls: p.cls,
        scls: p.scls,
        aiming: p.aiming,
        invisible: this.isInvisible(p),
        slowed: this.time < p.slowUntil,
        wallSlowed: this.time < p.wallSlowUntil,
        disguised: !!p.disguiseAs,
        rifleStacks: p.role === ROLE.HUNTER && this.time < p.rifleSlowUntil ? p.rifleStacks || 1 : 0,
        titan: this.titan,
        boosted: this.isBoosted(p),
        slowFactor: slow.factor,
        noRun: slow.noRun,
        crouching: p.crouch,
        sliding: isSliding(this, p),
      });
      if (stunned || isForced(this, p) || this.isRepairing(p)) p.budget = 0;
      else p.budget = Math.min(p.budget + speed * dt * 1.2, speed * 0.6);
    }

    if (!this.titan) stepNormal(this, dt);
    this.stepBullets(dt);
    stepAnchors(this, dt);
    stepPulls(this, dt);
    stepPalcheok(this, dt);
    stepWisps(this, dt);
    stepDashes(this, dt);
    stepDives(this);
    stepBalls(this, dt);
    stepTasers(this, dt);
    stepRifles(this, dt);
    stepClones(this, dt);
    stepSlime(this, dt);
    if (this.titan) stepTitan(this, dt);
    if (this.ended) return;
    stepGravedigger(this, dt);
    if (this.ended) return;
    stepHomingTraps(this, dt);
    stepThreads(this, dt);
    if (this.ended) return;

    // 투명화 시간 종료
    for (const p of this.players.values()) {
      if (p.cls === HUNTER_CLASS.ASSASSIN && p.invisUntil > 0 && this.time >= p.invisUntil) this.endInvis(p, 'timeout');
    }

    // 덫 밟기
    for (const s of this.players.values()) {
      if (s.role !== ROLE.SURVIVOR || s.status !== STATUS.ALIVE) continue;
      if (this.isAirborne(s) || isCarriedOrThrown(s)) continue; // 공중에서는 덫을 밟지 않는다 (팔척귀신에게 들림·던져짐도)
      if (this.titan && s.air) continue; // 입체기동: 공중에서는 안 밟음 (지붕 위 덫은 지붕 위에서 밟음)
      const idx = this.traps.findIndex((t) =>
        this.titan
          ? Math.abs((t.y || 0) - (s.y || 0)) < 0.5 && Math.hypot(t.x - s.x, t.z - s.z) < RULES.TRAP_TRIGGER_RADIUS * TITAN.TRAP_SCALE
          : Math.hypot(t.x - s.x, t.z - s.z) < RULES.TRAP_TRIGGER_RADIUS * this.S,
      );
      if (idx === -1) continue;
      const [trap] = this.traps.splice(idx, 1);
      s.stunUntil = this.time + RULES.TRAP_STUN;
      // 덫이 풀린 뒤 1.5초 동안 15% 감속 + 달리기 불가
      this.addSlow(s, MANIAC.RELEASE_SLOW_FACTOR, MANIAC.RELEASE_SLOW_TIME, { noRun: true, from: s.stunUntil });
      s.x = trap.x;
      s.z = trap.z;
      if (this.titan) s.y = trap.y || 0;
      s.budget = 0;
      this.correct(s);
      this.emit(null, { t: 'event', kind: 'trapped', id: s.id, name: s.name, x: r2(trap.x), z: r2(trap.z) });
    }

    // 발전기 발견: 생존자 시야에 들어오거나 수리 거리까지 다가가면 모든 생존자 지도에 표시
    for (const s of this.players.values()) {
      if (s.role !== ROLE.SURVIVOR || s.status !== STATUS.ALIVE || s.dummy) continue;
      for (const g of this.gens) {
        if (!this.foundGens.has(g.id) && this.seesGenerator(s, g)) {
          this.foundGens.add(g.id);
          this.emitToSurvivors({ t: 'event', kind: 'genFound', genId: g.id, by: s.id });
        }
      }
    }

    // 발전기 수리: 범위 안에서 상호작용 키를 누르고 있는 생존자 수만큼 빨라진다
    for (const g of this.gens) {
      g.repairers = 0;
      g.fake = false;
    }
    for (const s of this.players.values()) {
      s.repairing = false;
      if (s.role !== ROLE.SURVIVOR || s.status !== STATUS.ALIVE || !s.interact || s.pulledBy || isCarriedOrThrown(s)) continue;
      const g = this.nearestGen(s);
      if (!g) continue;
      g.repairers++;
      s.repairing = true;
    }
    // 살가죽 변장: 발전기 옆에 멈춰 서 있으면 생존자처럼 수리하는 척 (진행도는 오르지 않음)
    for (const h of this.players.values()) {
      if (h.role !== ROLE.HUNTER || !h.disguiseAs || h.moving || this.isStunned(h) || h.pulledBy) continue;
      const g = this.nearestGen(h);
      if (!g) continue;
      h.repairing = true;
      g.fake = true; // 노란 불빛도 진짜 수리처럼 켜진다
    }
    const robotWork = stepRobots(this, dt); // 엔지니어 로봇: 매초 4%
    for (const g of this.gens) {
      const bonus = robotWork.get(g.id) || 0;
      // 누군가 수리 중(로봇·변장한 살가죽 포함)이면 노란 불빛
      g.active = !g.done && (g.repairers > 0 || bonus > 0 || g.fake);
      if (g.done || (g.repairers === 0 && bonus === 0)) continue;
      advanceGenerator(this, g, (g.repairers * dt) / RULES.GENERATOR_REPAIR_TIME + bonus);
      if (g.progress >= 1) {
        g.done = true;
        const doneCount = this.gens.filter((x) => x.done).length;
        this.emit(null, { t: 'event', kind: 'genDone', genId: g.id, done: doneCount });
        if (doneCount >= this.gens.length) this.openExit();
      }
    }

    // 탈출
    if (this.exit) {
      for (const s of this.players.values()) {
        if (s.role !== ROLE.SURVIVOR || s.status !== STATUS.ALIVE || isCarriedOrThrown(s)) continue; // 들려서는 탈출 못 함
        if (Math.hypot(s.x - this.exit.x, s.z - this.exit.z) < RULES.EXIT_RADIUS) {
          s.status = STATUS.ESCAPED;
          s.repairing = false;
          this.emit(null, { t: 'event', kind: 'escaped', id: s.id, name: s.name });
          if (this.training) this.restartTraining = true; // 훈련장: 탈출하면 처음부터 다시 (방 관리자가 새로 시작)
        }
      }
    }

    this.checkEnd();
    if (!this.ended && !this.training && this.time >= this.matchTime) this.timeUp();
  }

  /** 제한 시간 종료: 탈출한 생존자가 1명이라도 있으면 생존자 승리, 아무도 없으면 술래 승리 */
  timeUp() {
    if (this.titan) {
      this.finish('hunter', 'titanTimeUp'); // 입체기동: 시간이 다 지나면 술래 승리
      return;
    }
    const escaped = [...this.players.values()].filter(
      (p) => p.role === ROLE.SURVIVOR && p.status === STATUS.ESCAPED,
    ).length;
    if (escaped > 0) this.finish('survivors', 'timeUpEscaped');
    else this.finish('hunter', 'timeUp');
  }

  /** 생존자 시야: 바라보는 방향 ±60°, 맵 시야 거리(마을·백룸 75m, 폐광산 60m) 안, 벽에 가리지 않음. 2m 안이면 방향 무관 */
  seesGenerator(s, g) {
    const dx = g.x - s.x;
    const dz = g.z - s.z;
    const d = Math.hypot(dx, dz);
    if (d <= RULES.GENERATOR_INTERACT_RANGE) return true;
    if (d > (MAP_SIGHT.RANGE[this.map.theme] ?? MAP_SIGHT.RANGE.village)) return false;
    const cos = (dx * -Math.sin(s.yaw) + dz * -Math.cos(s.yaw)) / d;
    if (cos < Math.cos(MAP_SIGHT.HALF_ANGLE)) return false;
    return !this.sightWorld.segmentBlocked(s.x, s.z, g.x, g.z);
  }

  nearestGen(s) {
    let best = null;
    let bestD = RULES.GENERATOR_INTERACT_RANGE;
    for (const g of this.gens) {
      if (g.done) continue;
      const d = Math.hypot(g.x - s.x, g.z - s.z);
      if (d <= bestD) {
        best = g;
        bestD = d;
      }
    }
    return best;
  }

  openExit() {
    if (this.exit) return;
    const list = this.map.exits;
    // 생존자 평균 위치와 너무 가깝지 않은 곳 중 무작위
    const e = list[Math.floor(this.rand() * list.length)];
    this.exit = { x: e.x, z: e.z, rot: e.rot };
    this.emit(null, { t: 'event', kind: 'exitOpen', exit: this.exit });
  }

  checkEnd() {
    if (this.ended || this.training) return; // 훈련장은 승패가 없다
    const survivors = [...this.players.values()].filter((p) => p.role === ROLE.SURVIVOR);
    const alive = survivors.filter((p) => p.status === STATUS.ALIVE).length;
    if (alive > 0) return;
    const escaped = survivors.filter((p) => p.status === STATUS.ESCAPED).length;
    if (survivors.length === 0) this.finish('hunter', 'survivorsLeft');
    else this.finish(escaped > 0 ? 'survivors' : 'hunter', escaped > 0 ? 'escaped' : 'allCaught');
  }

  finish(winner, reason) {
    if (this.ended) return;
    this.ended = true;
    this.result = {
      t: 'end',
      winner,
      reason,
      hunterClass: this.hunterClass,
      theme: this.map.theme,
      mode: this.mode,
      hunterClasses: [...this.players.values()].filter((p) => p.role === ROLE.HUNTER).map((p) => p.cls),
      players: [...this.players.values()].map((p) => ({
        id: p.id,
        name: p.name,
        role: p.role,
        cls: p.cls,
        scls: p.scls,
        status: p.status,
        hits: p.hits,
        ...(this.titan ? { x: r2(p.x), y: r2(p.y || 0), z: r2(p.z), yaw: r2(p.yaw || 0) } : {}),
      })),
    };
    this.emit(null, this.result);
  }

  /**
   * 듣는 사람(listenerId) 기준으로 다른 사람 목소리 크기를 정한다. { 말하는사람id: [크기 0~1, 벽너머 0/1] }
   * - 살아 있는 사람끼리: 거리에 따라 (2m 최대 → 35m 무음), 벽에 가리면 70% + 먹먹하게
   * - 투명화 중인 암살자는 살아 있는 생존자에게 들리지 않는다
   * - 잡히거나 탈출한 사람(관전자)끼리는 거리 상관없이 최대 크기, 살아 있는 사람과는 서로 안 들린다
   */
  voiceFor(listenerId) {
    const me = this.players.get(listenerId);
    const out = {};
    if (!me) return out;
    const meAlive = me.status === STATUS.ALIVE;
    for (const p of this.players.values()) {
      if (p.id === listenerId || p.dummy) continue;
      const alive = p.status === STATUS.ALIVE;
      if (!meAlive || !alive) {
        out[p.id] = [!meAlive && !alive ? 1 : 0, 0];
        continue;
      }
      if (me.role === ROLE.SURVIVOR && this.isInvisible(p)) {
        out[p.id] = [0, 0];
        continue;
      }
      let g = voiceGain(Math.hypot(p.x - me.x, p.z - me.z));
      let m = 0;
      if (g > 0 && this.world.segmentBlocked(me.x, me.z, p.x, p.z)) {
        g *= VOICE.WALL_FACTOR;
        m = 1;
      }
      out[p.id] = [r2(g), m];
    }
    return out;
  }

  snapshotFor(id) {
    const me = this.players.get(id);
    const spectator = !me || me.status !== STATUS.ALIVE;
    const seesAllTraps = spectator || me.role === ROLE.HUNTER;
    const traps = this.traps
      .filter((t) => seesAllTraps || Math.hypot(t.x - me.x, t.z - me.z) <= RULES.TRAP_VISIBLE_RANGE * this.S)
      .map((t) => ({ id: t.id, x: r2(t.x), z: r2(t.z), ...(t.y ? { y: r2(t.y) } : {}) }));
    // 광대 실: 술래·관전자는 모두, 생존자는 0.5m 안의 실만 (정신병원 시너지면 생존자에게 아예 안 보임)
    const threadsHidden = this.synergies.includes('trapDuo');
    const threads = this.threads
      .filter((t) => seesAllTraps || (!threadsHidden && distToSegment(me.x, me.z, t.ax, t.az, t.bx, t.bz) <= CLOWN.THREAD_VISIBLE_RANGE * this.S))
      .map((t) => ({ id: t.id, ax: r2(t.ax), az: r2(t.az), bx: r2(t.bx), bz: r2(t.bz), ...(t.y !== undefined ? { y: t.y } : {}) }));
    // 살아 있는 생존자에게는 투명한 암살자의 위치를 아예 보내지 않는다
    const hideInvis = !spectator && me.role === ROLE.SURVIVOR;
    const snap = {
      t: 'state',
      time: r2(this.time),
      players: [...this.players.values()].map((p) => {
        const invis = this.isInvisible(p);
        // 쓰레기통에 숨은 생존자의 위치는 살아 있는 술래에게 보내지 않는다
        if (p.hiding && !spectator && me.role === ROLE.HUNTER) return { id: p.id, hidden: 1, st: p.status, hits: p.hits };
        // 땅속의 익사자도 생존자에게는 위치를 보내지 않는다
        if ((invis || p.dive) && hideInvis) return { id: p.id, hidden: 1, st: p.status, hits: p.hits };
        return {
          id: p.id,
          x: r2(p.x),
          z: r2(p.z),
          yaw: r2(p.yaw),
          pitch: r2(p.pitch),
          st: p.status,
          hits: p.hits,
          stun: this.isStunned(p) ? r2(p.stunUntil - this.time) : 0,
          inv: this.time < p.invulnUntil ? 1 : 0,
          run: p.running ? 1 : 0,
          rep: p.repairing ? 1 : 0,
          aim: p.aiming ? 1 : 0,
          invis: invis ? 1 : 0,
          jmp: this.isAirborne(p) ? r2(RULES.JUMP_TIME - (p.jumpUntil - this.time)) : 0, // 점프 경과 시간
          // 살가죽 변장: 살아 있는 생존자에게는 "그 생존자처럼 그려라"만, 같은 편·관전자에게는 변장 중 표시
          ...(p.disguiseAs ? (hideInvis ? { look: p.disguiseAs } : { disg: p.disguiseAs }) : {}),
          ...(p.pulledBy ? { pull: p.pulledBy } : {}), // 선장 닻에 끌려오는 중
          ...(p.dashPhase ? { dash: p.dashPhase } : {}), // 질주자
          ...(p.crouch ? { cr: isSliding(this, p) ? 2 : 1 } : {}), // 숙임(1)·슬라이딩(2)
          ...(p.hiding ? { hide: p.hiding } : {}), // 쓰레기통에 숨음
          ...(p.search ? { srch: 1 } : {}), // 술래: 쓰레기통을 뒤지는 중
          ...(p.dive ? { dive: 1 } : {}), // 익사자: 땅속
          ...(p.carriedBy ? { carry: p.carriedBy } : {}), // 팔척귀신에게 들려 있음
          ...(p.thrown ? { thrown: 1 } : {}), // 팔척귀신이 던져 날아가는 중
          ...(this.isRevealed(p) ? { glow: 1 } : {}), // 광대 실에 걸려 빛나는 중 (벽 너머로 보임)
          ...(this.titan ? titanSnapshot(p) : {}), // 입체기동: 높이·와이어·총
        };
      }),
      threads,
      clones: this.clones.map((c) => ({ id: c.id, o: c.owner, x: r2(c.x), z: r2(c.z), yaw: r2(c.yaw), ...(c.y ? { y: r2(c.y) } : {}) })),
      ...(this.titan ? { guns: this.guns.map((g) => ({ id: g.id, x: g.x, y: g.y, z: g.z })) } : { items: this.items.map((i) => ({ id: i.id, k: i.kind, x: r2(i.x), z: r2(i.z) })) }),
      robots: this.robots.map((r) => ({ id: r.id, g: r.genId })),
      graves: this.graves.map((g) => ({ id: g.id, x: r2(g.x), z: r2(g.z), r: r2(g.rot) })),
      // 좀비: 모두에게 보임. ch=쫓는 중, lk=좀비가 된 생존자의 직업 모습, f=그 생존자
      zombies: this.zombies.map((zb) => ({
        id: zb.id,
        x: r2(zb.x),
        z: r2(zb.z),
        yaw: r2(zb.yaw),
        ...(zb.mode === 'chase' ? { ch: 1 } : {}),
        ...(this.time < zb.stunUntil ? { stun: 1 } : {}),
        ...(zb.from ? { f: zb.from, lk: zb.look } : {}),
      })),
      anchors: this.anchors.map((a) => ({ id: a.id, x: r2(a.x), z: r2(a.z) })),
      wisps: this.wisps.map((w) => ({ id: w.id, x: r2(w.x), z: r2(w.z) })),
      gens: this.gens.map((g) => ({ id: g.id, p: r2(g.progress), done: g.done ? 1 : 0, ...(g.active ? { rep: 1 } : {}), ...(g.wires ? { w: { s: g.wireStage, l: g.wires.left, r: g.wires.right } } : {}) })),
      traps,
      exit: this.exit,
      voice: this.voiceFor(id),
    };
    if (me) {
      snap.me = {
        stamina: r2(me.stamina),
        charges: me.charges,
        chargeLeft: me.charges < trapChargesFor(me.cls).max ? r2(trapChargesFor(me.cls).cooldown - me.chargeTimer) : 0,
        attackLeft: r2(Math.max(0, me.attackReadyAt - this.time)),
        invisLeft: this.isInvisible(me) ? r2(me.invisUntil - this.time) : 0,
        skillLeft: r2(Math.max(0, me.skillReadyAt - this.time)),
        slowLeft: r2(Math.max(0, me.slowUntil - this.time)),
        forced: isForced(this, me) ? 1 : 0, // 서버가 내 위치를 움직이는 중
        disguised: me.disguiseAs ? 1 : 0,
        sskillLeft: r2(Math.max(0, me.sskillReadyAt - this.time)), // 생존자 직업 스킬 쿨타임
        rifleSlow: r2(Math.max(0, me.rifleSlowUntil - this.time)), // 술래: 군인 소총에 맞아 느려진 남은 시간
        rifleStacks: this.time < me.rifleSlowUntil ? me.rifleStacks || 1 : 0, // 술래: 소총 감속 겹 수
        ...(me.item ? { item: me.item } : {}), // 들고 있는 아이템
        ...(this.time < me.blindUntil ? { blind: r2(me.blindUntil - this.time) } : {}), // 연막탄에 가려진 남은 시간
        ...(this.isBoosted(me) ? { boost: r2(me.boostUntil - this.time) } : {}), // 마라토너 스퍼트 남은 시간
        ...(me.scls === 'soldier' ? { ammo: me.ammo, reloadLeft: r2(Math.max(0, me.reloadUntil - this.time)) } : {}),
        ...(me.carrying ? { carrying: me.carrying, carryLeft: r2(Math.max(0, me.carryUntil - this.time)) } : {}), // 팔척귀신
      };
      if (me.role === ROLE.SURVIVOR) {
        const sl = this.slowState(me);
        snap.me.slow = sl.factor; // 감속 배율 (1 = 보통)
        snap.me.noRun = sl.noRun ? 1 : 0;
        snap.me.slowLeft = r2(sl.left);
        const hk = hackView(this, me); // 해커: 해킹 중이면 술래 위치
        if (hk) snap.me.hack = hk;
      }
      // 생존자 지도 정보 (술래는 지도를 볼 수 없으므로 보내지 않는다)
      if (me.role === ROLE.SURVIVOR) {
        snap.map = { found: [...this.foundGens], deaths: this.deaths.map((d) => ({ x: d.x, z: d.z })) };
      }
    }
    return snap;
  }
}
