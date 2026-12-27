// 일반 모드 전용 규칙 (훈련장 포함, 입체기동 이벤트 모드에는 없음):
// 숙이기·슬라이딩·개구멍, 쓰레기통(숨기·뒤지기), 맵에 떨어지는 아이템, 스킬 빨간 경로 표시, 발전기 전선.
// Game 인스턴스(game)를 받아 상태를 바꾸는 함수들. 판정은 모두 서버가 한다.

import { CollisionWorld } from '../../shared/collision.js';
import { RULES, ROLE, STATUS, CROUCH, BIN, ITEMS, ITEM_INFO, TELEGRAPH_TIME, WIRES, aimDirection } from '../../shared/constants.js';
import { crawlBoxes, holeAt } from '../../shared/holes.js';
import { mulberry32, reachableCells, generatorBox } from './mapgen.js';
import { isForced } from './abilities.js';
import { isCarriedOrThrown } from './palcheok.js';
import { stunHunter } from './survivors.js';
import { zombieAt } from './gravedigger.js';

const r2 = (v) => Math.round(v * 100) / 100;
const alive = (p) => p && p.status === STATUS.ALIVE;
const forward = (yaw) => ({ x: -Math.sin(yaw), z: -Math.cos(yaw) });
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

const binBox = (b) => ({ kind: 'bin', x: b.x, z: b.z, w: BIN.SIZE, d: BIN.SIZE, h: BIN.HEIGHT });

/** 판을 시작할 때 한 번: 쓰레기통을 놓고, 숙인 생존자용 충돌 세계와 첫 아이템을 만든다 */
export function initNormal(game, plan) {
  // 시작 위치·발전기 등 다른 배치가 바뀌지 않도록 다른 난수를 쓴다
  game.normalRand = mulberry32((game.seed ^ 0x2545f491) >>> 0);
  const start = plan.hunterSpawns[0];
  game.bins = placeBins(game, plan, reachableCells(game.world, start.x, start.z));
  for (const b of game.bins) {
    game.world.add(binBox(b));
    game.ghostWorld.add(binBox(b));
  }
  game.crawlWorld = new CollisionWorld(crawlBoxes(game.map.boxes, game.map.holes));
  for (const g of game.gens) game.crawlWorld.add(generatorBox(g));
  for (const b of game.bins) game.crawlWorld.add(binBox(b));
  // 아이템이 생길 수 있는 곳: 걸어서 갈 수 있는 빈 곳
  game.itemCells = reachableCells(game.world, start.x, start.z).filter((c) => game.world.isFree(c.x, c.z, 0.6));
  game.items = [];
  game.itemSeq = 0;
  game.itemTimer = 0;
  game.itemShots = [];
  game.smokes = [];
  spawnItems(game);
}

/** 쓰레기통 15개: 벽 근처지만 둘레에 지나갈 틈이 있는 곳에, 서로 멀리 골고루 */
function placeBins(game, plan, cells) {
  const rand = game.normalRand;
  const world = game.world;
  const clear = BIN.SIZE / Math.SQRT2 + RULES.PLAYER_RADIUS * 2 + 0.1; // 어느 쪽으로든 돌아갈 수 있게
  const ok = cells.filter(
    (c) =>
      world.isFree(c.x, c.z, clear) &&
      !world.isFree(c.x, c.z, clear + 0.6) &&
      plan.generators.every((g) => dist(g, c) > 4) &&
      [...plan.hunterSpawns, ...plan.survivorSpawns].every((s) => dist(s, c) > 3) &&
      game.map.exits.every((e) => dist(e, c) > 4) &&
      game.map.holes.every((h) => dist(h, c) > 1.8),
  );
  const bins = [];
  for (let i = 0; i < BIN.COUNT && ok.length; i++) {
    const c = spread(ok, bins, rand, 12);
    bins.push({ id: i + 1, x: c.x, z: c.z, by: null, searcher: null });
  }
  return bins;
}

/** 후보 중 k개를 뽑아 이미 놓인 것들에서 가장 먼 곳 (골고루 퍼지게) */
function spread(cells, placed, rand, k) {
  let best = null;
  let bestD = -1;
  for (let i = 0; i < k; i++) {
    const c = cells[Math.floor(rand() * cells.length)];
    const d = placed.length ? Math.min(...placed.map((o) => dist(o, c))) : 0;
    if (d > bestD) {
      best = c;
      bestD = d;
    }
  }
  return best;
}

// ───────────── 숙이기·슬라이딩·개구멍 ─────────────

/** 매 입력: 숙였는지 정한다. 개구멍 안에서는 일어설 수 없다 */
export function updateCrouch(game, p, wants) {
  if (p.role !== ROLE.SURVIVOR) return;
  if (isCarriedOrThrown(p)) {
    p.crouch = false; // 들려 있거나 던져지는 중, 숨은 중
    return;
  }
  p.crouch = !!wants || isSliding(game, p) || !!holeAt(game.map.holes, p.x, p.z);
}

export function isSliding(game, p) {
  return game.time < p.slideUntil;
}

/** 달리면서 숙이기: 0.6초 동안 28km/h로 미끄러진다. 스태미나 1.5초분, 끝난 뒤 쿨타임 2초 */
export function handleSlide(game, p) {
  if (p.role !== ROLE.SURVIVOR || !alive(p)) return;
  if (game.time < p.slideReadyAt || game.isStunned(p) || isForced(game, p) || game.isAirborne(p) || game.isRepairing(p)) return;
  if (!p.wantsRun || !p.moving || p.crouch || game.slowState(p).noRun) return;
  if (!game.isBoosted(p)) {
    if (p.stamina < CROUCH.SLIDE_STAMINA) return;
    p.stamina -= CROUCH.SLIDE_STAMINA;
    p.regenWait = RULES.STAMINA_REGEN_DELAY;
  }
  p.slideUntil = game.time + CROUCH.SLIDE_TIME;
  p.slideReadyAt = p.slideUntil + CROUCH.SLIDE_COOLDOWN;
  p.crouch = true;
}

/**
 * 공격자가 노리는 자리. 보통은 그 사람 위치지만, 개구멍에 걸쳐 있으면 공격자 쪽 구멍 입구로 본다
 * (구멍 안에 멈춰 서서 양쪽 공격을 모두 피할 수 없게)
 */
export function targetPoint(game, from, s) {
  const h = s.crouch && holeAt(game.map.holes, s.x, s.z);
  if (!h) return s;
  const out = h.t / 2 + 0.02;
  if (h.ax) return { x: s.x, z: h.z + (from.z >= h.z ? 1 : -1) * Math.max(out, (from.z >= h.z ? 1 : -1) * (s.z - h.z)) };
  return { x: h.x + (from.x >= h.x ? 1 : -1) * Math.max(out, (from.x >= h.x ? 1 : -1) * (s.x - h.x)), z: s.z };
}

// ───────────── 쓰레기통 ─────────────

function nearestBin(game, p) {
  let best = null;
  let bestD = BIN.USE_RANGE;
  for (const b of game.bins) {
    const d = dist(b, p);
    if (d <= bestD) {
      best = b;
      bestD = d;
    }
  }
  return best;
}

/** 쓰레기통 옆 설 수 있는 곳: toward 쪽부터. aside면 그 사람과 겹치지 않게 옆으로 비켜서 */
function besideBin(game, b, toward, aside) {
  const a0 = Math.atan2(toward.x - b.x, toward.z - b.z);
  for (const off of aside ? [0.9, -0.9, 1.3, -1.3, 1.8, -1.8, 2.4, -2.4, Math.PI, 0.5, -0.5, 0] : [0, 0.4, -0.4, 0.8, -0.8, 1.2, -1.2, 1.6, -1.6, 2.4, -2.4, Math.PI]) {
    const x = b.x + Math.sin(a0 + off) * 1.05;
    const z = b.z + Math.cos(a0 + off) * 1.05;
    if (game.world.isFree(x, z, RULES.PLAYER_RADIUS)) return { x, z };
  }
  return { x: toward.x, z: toward.z };
}

/** 생존자 E: 가까운 쓰레기통에 들어가거나 나온다. 술래가 뒤지는 중에는 들어가거나 나올 수 없다 */
export function handleHide(game, p) {
  if (p.role !== ROLE.SURVIVOR || !alive(p)) return;
  if (p.hiding) {
    const b = game.bins.find((o) => o.id === p.hiding);
    if (!b.searcher) leaveBin(game, p, b, p.hideFrom);
    return;
  }
  if (game.isStunned(p) || isForced(game, p) || game.isAirborne(p) || game.nearestGen(p)) return;
  const b = nearestBin(game, p);
  if (!b || b.searcher) return;
  if (b.by) {
    game.emit(p.id, { t: 'event', kind: 'binFull' });
    return;
  }
  b.by = p.id;
  p.hiding = b.id;
  p.hideFrom = { x: p.x, z: p.z };
  p.crouch = false;
  p.slideUntil = 0;
  p.interact = false;
  p.repairing = false;
  p.x = b.x;
  p.z = b.z;
  p.budget = 0;
  game.correct(p);
  // 술래에게는 알리지 않는다
  game.emitToSurvivors({ t: 'event', kind: 'hide', id: p.id, bin: b.id });
}

function leaveBin(game, p, b, toward, aside = false) {
  const at = besideBin(game, b, toward, aside);
  b.by = null;
  p.hiding = null;
  p.x = at.x;
  p.z = at.z;
  p.budget = 0;
  game.correct(p);
}

/** 나간 사람이 들어 있던 통을 비우고, 뒤지던 통을 풀어 준다 */
export function releaseBins(game, id) {
  for (const b of game.bins || []) {
    if (b.by === id) b.by = null;
    if (b.searcher === id) b.searcher = null;
  }
}

/** 술래 F: 가까운 쓰레기통을 0.75초 동안 뒤진다 (그동안 이동·공격·스킬 불가) */
export function handleSearch(game, p) {
  if (p.role !== ROLE.HUNTER || !alive(p) || game.isStunned(p) || isForced(game, p) || game.isAirborne(p) || p.carrying) return;
  const b = nearestBin(game, p);
  if (!b || b.searcher) return;
  b.searcher = p.id;
  p.search = { bin: b.id, until: game.time + BIN.SEARCH_TIME };
  p.budget = 0;
  game.emit(null, { t: 'event', kind: 'search', id: p.id, bin: b.id, time: BIN.SEARCH_TIME });
}

function stepSearches(game) {
  for (const p of game.players.values()) {
    if (!p.search || game.time < p.search.until) continue;
    const b = game.bins.find((o) => o.id === p.search.bin);
    endSearch(game, p);
    game.correct(p);
    const s = game.players.get(b.by);
    if (alive(s) && s.hiding === b.id) {
      leaveBin(game, s, b, p, true);
      s.stunUntil = Math.max(s.stunUntil, game.time + BIN.STUN);
    }
    game.emit(null, { t: 'event', kind: 'searched', id: p.id, bin: b.id, hit: alive(s) ? s.id : null, time: BIN.STUN });
  }
}

function endSearch(game, p) {
  const b = game.bins.find((o) => o.id === p.search.bin);
  b.searcher = null;
  p.search = null;
  p.budget = 0;
}

/** 술래가 스턴되면 뒤지기와 빨간 경로 준비가 끊긴다 */
export function interruptHunter(game, p) {
  if (p.search) {
    endSearch(game, p);
    game.correct(p);
  }
  if (p.cast) {
    p.cast = null;
    game.correct(p);
  }
  game.emit(null, { t: 'event', kind: 'telegraphEnd', id: p.id });
}

// ───────────── 아이템 ─────────────

function spawnItems(game) {
  const kinds = Object.keys(ITEM_INFO);
  for (let i = 0; i < ITEMS.BATCH && game.items.length < ITEMS.MAX; i++) {
    const c = spread(game.itemCells, game.items, game.normalRand, 16);
    if (!c) return;
    const kind = kinds[Math.floor(game.normalRand() * kinds.length)];
    game.items.push({ id: ++game.itemSeq, kind, x: c.x, z: c.z });
  }
}

function pickUpItems(game) {
  for (const p of game.players.values()) {
    if (p.role !== ROLE.SURVIVOR || !alive(p) || p.dummy || p.item || isCarriedOrThrown(p)) continue;
    const i = game.items.findIndex((it) => dist(it, p) <= ITEMS.PICKUP_RANGE && !game.world.segmentBlocked(p.x, p.z, it.x, it.z));
    if (i === -1) continue;
    const [it] = game.items.splice(i, 1);
    p.item = it.kind;
    game.emit(p.id, { t: 'event', kind: 'itemGot', id: p.id, item: it.kind });
  }
}

/** 들고 있는 아이템 사용. 쓸모가 없으면(체력·스태미나가 가득) 그대로 남는다 */
export function handleItem(game, p, msg = {}) {
  if (p.role !== ROLE.SURVIVOR || !alive(p) || !p.item || p.hiding) return;
  if (Number.isFinite(msg.yaw)) p.yaw = msg.yaw;
  if (Number.isFinite(msg.pitch)) p.pitch = Math.max(-1.5, Math.min(1.5, msg.pitch));
  const item = p.item;
  const extra = {};
  if (item === 'medkit') {
    if (p.hits <= 0) return itemFail(game, p, item);
    p.hits = Math.max(0, Math.round((p.hits - ITEMS.MEDKIT_HEAL) * 1e6) / 1e6);
    Object.assign(extra, { hits: p.hits, max: p.maxHits });
  } else if (item === 'drink') {
    if (p.stamina >= p.staminaMax - 0.01) return itemFail(game, p, item);
    p.stamina = Math.min(p.staminaMax, p.stamina + ITEMS.DRINK_STAMINA);
    extra.stamina = r2(p.stamina);
  } else if (item === 'gun') {
    const dir = forward(p.yaw);
    const b = { id: ++game.itemSeq, owner: p.id, x: p.x + dir.x * 0.3, y: 1.0, z: p.z + dir.z * 0.3, dir, traveled: 0 };
    game.itemShots.push(b);
    Object.assign(extra, { sid: b.id, x: r2(b.x), z: r2(b.z), dx: r2(dir.x), dz: r2(dir.z) });
  } else {
    // 연막탄: 조준한 땅으로 최대 5m, 벽에 막히면 그 앞에 떨어진다
    const dir = aimDirection(p.yaw, p.pitch);
    const flat = Math.hypot(dir.x, dir.z) || 1;
    const f = forward(p.yaw);
    let d = dir.y < -0.01 ? Math.min(ITEMS.SMOKE_RANGE, (RULES.EYE_HEIGHT / -dir.y) * flat) : ITEMS.SMOKE_RANGE;
    d = Math.max(0, Math.min(d, game.world.rayDistance(p.x, p.z, f.x, f.z, d + 0.2) - 0.2));
    const time = Math.max(0.1, d / ITEMS.SMOKE_SPEED);
    const s = { owner: p.id, x: p.x + f.x * d, z: p.z + f.z * d, at: game.time + time };
    game.smokes.push(s);
    Object.assign(extra, { fx: r2(p.x), fz: r2(p.z), x: r2(s.x), z: r2(s.z), time: r2(time) });
  }
  p.item = null;
  game.emit(null, { t: 'event', kind: 'itemUsed', id: p.id, item, ...extra });
}

function itemFail(game, p, item) {
  game.emit(p.id, { t: 'event', kind: 'itemFail', item });
}

function stepItemShots(game, dt) {
  const STEP = 0.25;
  for (const b of [...game.itemShots]) {
    let remain = ITEMS.GUN_SPEED * dt;
    let end = null;
    while (remain > 0 && !end) {
      const s = Math.min(STEP, remain);
      remain -= s;
      b.x += b.dir.x * s;
      b.z += b.dir.z * s;
      b.traveled += s;
      for (const h of game.players.values()) {
        if (h.role !== ROLE.HUNTER || !alive(h) || h.dive) continue; // 땅속의 익사자는 안 맞음
        if (dist(h, b) > ITEMS.GUN_RADIUS + RULES.PLAYER_RADIUS) continue;
        stunHunter(game, h, ITEMS.GUN_STUN);
        end = { hit: h.id };
        break;
      }
      const zb = !end && zombieAt(game, b.x, b.z, ITEMS.GUN_RADIUS);
      if (zb) {
        zb.stunUntil = Math.max(zb.stunUntil, game.time + ITEMS.GUN_STUN);
        end = { hit: null, zombie: zb.id };
      }
      if (!end && (game.world.pointBlocked(b.x, b.y, b.z) || b.traveled >= ITEMS.GUN_RANGE)) end = { hit: null };
    }
    if (!end) continue;
    game.itemShots.splice(game.itemShots.indexOf(b), 1);
    game.emit(null, { t: 'event', kind: 'gunEnd', sid: b.id, id: b.owner, x: r2(b.x), z: r2(b.z), hit: end.hit, time: ITEMS.GUN_STUN, ...(end.zombie ? { zombie: end.zombie } : {}) });
  }
}

function stepSmokes(game) {
  for (const s of game.smokes.filter((o) => game.time >= o.at)) {
    game.smokes.splice(game.smokes.indexOf(s), 1);
    const hits = [];
    for (const h of game.players.values()) {
      if (h.role !== ROLE.HUNTER || !alive(h) || h.dive || dist(h, s) > ITEMS.SMOKE_RADIUS) continue;
      h.blindUntil = game.time + ITEMS.SMOKE_BLIND;
      hits.push(h.id);
    }
    game.emit(null, { t: 'event', kind: 'smoke', id: s.owner, x: r2(s.x), z: r2(s.z), r: ITEMS.SMOKE_RADIUS, time: ITEMS.SMOKE_BLIND, hits });
  }
}

// ───────────── 스킬 빨간 경로 표시 ─────────────

/** 바닥에 빨간 경로를 모두에게 보여 준다 (벽까지). half: 경로 반폭 */
export function telegraph(game, p, dir, len, half) {
  const reach = Math.min(len, game.world.rayDistance(p.x, p.z, dir.x, dir.z, len));
  game.emit(null, { t: 'event', kind: 'telegraph', id: p.id, x: r2(p.x), z: r2(p.z), dx: r2(dir.x), dz: r2(dir.z), len: r2(reach), half, time: TELEGRAPH_TIME });
}

/** 0.5초 동안 멈춰 방향을 고정하고 빨간 경로를 보여 준 뒤 fire(dir)를 부른다 */
export function castAfterTelegraph(game, p, len, half, fire) {
  const dir = forward(p.yaw);
  p.cast = { until: game.time + TELEGRAPH_TIME, dir, fire };
  p.budget = 0;
  telegraph(game, p, dir, len, half);
}

function stepCasts(game) {
  for (const p of game.players.values()) {
    if (!p.cast || game.time < p.cast.until - 1e-9) continue;
    const { dir, fire } = p.cast;
    p.cast = null;
    if (!alive(p)) continue;
    game.correct(p);
    fire(dir);
  }
}

// ───────────── 발전기 전선 ─────────────

/** 수리 진행. 3·6·9초분에 닿으면 멈추고 전선 문제를 낸다 */
export function advanceGenerator(game, g, amount) {
  if (g.wires) return;
  const next = (g.wireStage + 1) * WIRES.EVERY;
  if (g.wireStage < WIRES.STAGES && g.progress < next && g.progress + amount >= next - 1e-9) {
    g.progress = next;
    g.wireStage++;
    const shuffle = () => {
      const a = Array.from({ length: WIRES.COUNT }, (_, i) => i);
      for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(game.normalRand() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
      }
      return a;
    };
    g.wires = { left: shuffle(), right: shuffle() }; // 위에서부터 놓인 색 번호
    return;
  }
  g.progress = Math.min(1, g.progress + amount);
}

/** 전선 연결 제출: links[i] = 왼쪽 i번째 전선을 이은 오른쪽 자리. 그 발전기를 수리하고 있는 사람만 */
export function handleWires(game, p, msg = {}) {
  const g = game.isRepairing(p) && game.nearestGen(p);
  if (!g?.wires || g.id !== msg.gen || g.wireStage !== msg.stage || !Array.isArray(msg.links)) return;
  if (!g.wires.left.every((c, i) => g.wires.right[msg.links[i]] === c)) return;
  g.wires = null;
  game.emitToSurvivors({ t: 'event', kind: 'wired', id: p.id, genId: g.id });
}

// ───────────── 매 틱 ─────────────

export function stepNormal(game, dt) {
  stepCasts(game);
  stepSearches(game);
  stepItemShots(game, dt);
  stepSmokes(game);
  game.itemTimer += dt;
  if (game.itemTimer >= ITEMS.INTERVAL - 1e-9) {
    game.itemTimer -= ITEMS.INTERVAL;
    spawnItems(game);
  }
  pickUpItems(game);
}
