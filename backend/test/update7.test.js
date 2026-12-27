// 7차 업데이트: 아이템, 숙이기·슬라이딩·개구멍, 쓰레기통, 스킬 빨간 경로, 발전기 전선, 팔척귀신 점프 (일반 모드 전용)
import test from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../src/game.js';
import { mulberry32, generateMap } from '../src/mapgen.js';
import { CollisionWorld } from '../../shared/collision.js';
import { crawlBoxes } from '../../shared/holes.js';
import { RULES, CROUCH, BIN, ITEMS, WIRES, SPRINTER, jumpHeight, jumpHeightFor, speedFor } from '../../shared/constants.js';

const DT = 1 / 20;

function makeGame({ cls = 'maniac', n = 3, seed = 7, theme = 'village', mode, scls } = {}) {
  const events = [];
  const roster = Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}`, name: `P${i + 1}`, scls }));
  const game = new Game(roster, { seed, theme, mode, hunterId: 'p1', hunterClass: cls, rand: mulberry32(seed), emit: (to, msg) => events.push({ to, msg }) });
  const [h, s, s2] = [...'123'].map((i) => game.players.get(`p${i}`));
  return { game, events, h, s, s2, ev: (k) => events.filter((e) => e.msg.kind === k).map((e) => e.msg) };
}
const run = (game, sec) => {
  for (let i = 0; i < Math.round(sec / DT); i++) game.tick(DT);
};
const at = (p, x, z, extra = {}) => Object.assign(p, { x, z, ...extra });

/** 맵 밖 빈 들판에 세운다 (주변에 아무것도 없음) */
function field(opts) {
  const o = makeGame(opts);
  at(o.h, 500, 500, { yaw: 0 });
  at(o.s, 500, 494);
  if (o.s2) at(o.s2, 900, 900);
  o.game.items = [];
  return o;
}
/** 한 방향으로 계속 걷는 입력을 보낸다 */
function walk(game, p, dx, dz, speed, sec, extra = {}) {
  for (let i = 0; i < Math.round(sec / DT); i++) {
    game.tick(DT);
    game.handleInput(p.id, { x: p.x + dx * speed * DT, z: p.z + dz * speed * DT, moving: true, corr: p.corr, ...extra });
  }
}

test('개구멍: 세 맵 모두 담장에 뚫리고 숙인 생존자만 지나간다', () => {
  for (const theme of ['village', 'mine', 'backrooms']) {
    const map = generateMap(3, theme);
    const walls = map.boxes.filter((b) => CROUCH.HOLE_KINDS.includes(b.kind) && Math.max(b.w, b.d) >= CROUCH.HOLE_MIN_WALL);
    assert.ok(map.holes.length > walls.length * 0.9, `${theme} ${map.holes.length}/${walls.length}`);
    assert.equal(new Set(map.holes.map((h) => h.b)).size, map.holes.length, '담장마다 최대 하나');
    const full = new CollisionWorld(map.boxes);
    const crawl = new CollisionWorld(crawlBoxes(map.boxes, map.holes));
    for (const h of map.holes) {
      const [dx, dz] = h.ax ? [0, 1] : [1, 0];
      const from = [h.x - dx * 0.8, h.z - dz * 0.8];
      const past = (w) => {
        const p = w.move(...from, dx * 1.6, dz * 1.6, RULES.PLAYER_RADIUS);
        return (p.x - h.x) * dx + (p.z - h.z) * dz > 0.5;
      };
      assert.ok(!past(full), '서서는 막힘');
      assert.ok(past(crawl), '숙이면 통과');
    }
  }
  assert.equal(generateMap(3, 'titan').holes, undefined, '이벤트 맵에는 없음');
});

test('개구멍: 입력으로 통과하고, 안에서는 일어설 수 없으며, 걸쳐 있으면 입구 쪽에서 맞는다', () => {
  const { game, h, s } = makeGame();
  const hole = game.map.holes.find((o) => o.ax);
  at(h, 900, 900);
  at(s, hole.x, hole.z - 0.8);
  walk(game, s, 0, 1, CROUCH.SPEED, 1, { crouch: false });
  assert.ok(s.z < hole.z - 0.4, '서서는 못 지나감');
  at(s, hole.x, hole.z - 0.8);
  walk(game, s, 0, 1, CROUCH.SPEED, 0.35, { crouch: true });
  assert.ok(Math.abs(s.z - hole.z) < 0.3, `구멍 안 (${s.z - hole.z})`);
  game.handleInput('p2', { x: s.x, z: s.z, crouch: false, corr: s.corr });
  assert.equal(s.crouch, true, '구멍 안에서는 못 일어섬');
  // 양쪽 어디서든 구멍 앞의 술래에게 맞는다
  for (const side of [-1, 1]) {
    s.invulnUntil = 0;
    s.hits = 0;
    h.attackReadyAt = 0;
    at(h, hole.x, hole.z + side * 1.2);
    game.handleAttack('p1', { yaw: side > 0 ? 0 : Math.PI });
    assert.equal(s.hits, 1, `${side}쪽`);
  }
  // 완전히 건너간 생존자는 담장 너머라 안 맞는다
  s.invulnUntil = 0;
  h.attackReadyAt = 0;
  at(s, hole.x, hole.z + 0.7);
  at(h, hole.x, hole.z - 0.7);
  game.handleAttack('p1', { yaw: Math.PI });
  assert.equal(s.hits, 1);
});

test('숙이기 8km/h, 슬라이딩 0.6초 28km/h, 스태미나 1.5초분, 쿨타임 2초', () => {
  assert.ok(Math.abs(speedFor('survivor', true, { crouching: true }) * 3.6 - 8) < 1e-9);
  const { game, s } = field();
  walk(game, s, 0, -1, RULES.SURVIVOR_RUN_SPEED, 0.5, { run: true });
  const st = s.stamina;
  const z0 = s.z;
  game.handleNormal('p2', { t: 'slide' });
  assert.ok(Math.abs(st - s.stamina - 1.5) < 1e-9);
  game.handleJump('p2');
  assert.ok(!game.isAirborne(s), '미끄러지는 동안 점프 불가');
  const corr = s.corr;
  walk(game, s, 0, -1, CROUCH.SLIDE_SPEED, CROUCH.SLIDE_TIME, { run: true, crouch: true });
  assert.equal(s.corr, corr, '서버가 슬라이딩 속도를 인정');
  assert.ok(Math.abs(z0 - s.z - CROUCH.SLIDE_SPEED * CROUCH.SLIDE_TIME) < 0.05);
  walk(game, s, 0, -1, RULES.SURVIVOR_RUN_SPEED, 1.5, { run: true });
  let until = s.slideUntil;
  game.handleNormal('p2', { t: 'slide' });
  assert.equal(s.slideUntil, until, '쿨타임 중');
  walk(game, s, 0, -1, RULES.SURVIVOR_RUN_SPEED, 0.6, { run: true });
  game.handleNormal('p2', { t: 'slide' });
  assert.ok(s.slideUntil > until);
  // 숙인 채 달리기 속도로는 못 간다
  run(game, 1);
  const z1 = s.z;
  s.budget = 0;
  walk(game, s, 0, -1, RULES.SURVIVOR_RUN_SPEED, 1, { run: true, crouch: true });
  assert.ok(z1 - s.z < CROUCH.SPEED * 1.25);
});

test('쓰레기통: 15개, 숨으면 안 보이고 공격·스킬에 안 맞음, 정원 1명', () => {
  for (const theme of ['village', 'mine', 'backrooms']) assert.equal(makeGame({ theme }).game.bins.length, BIN.COUNT, theme);
  const { game, h, s, s2, ev } = makeGame({ cls: 'ghost' });
  const b = game.bins[0];
  at(s, b.x + 1.1, b.z);
  at(s2, b.x - 1.1, b.z);
  at(h, b.x, b.z + 1.2, { yaw: 0 });
  game.handleNormal('p2', { t: 'hide' });
  assert.equal(s.hiding, b.id);
  game.handleNormal('p3', { t: 'hide' });
  assert.equal(s2.hiding, null, '한 통에 1명');
  assert.equal(ev('binFull').length, 1);
  at(s2, 900, 900);
  assert.deepEqual(game.snapshotFor('p1').players.find((p) => p.id === 'p2'), { id: 'p2', hidden: 1, st: 'alive', hits: 0 });
  assert.equal(ev('hide').length > 0 && game.events === undefined, true);
  game.handleAttack('p1', { yaw: 0 });
  game.handleSkill('p1', { yaw: 0 });
  assert.equal(game.wisps.length, 0, '유도탄 대상이 아님');
  game.damage(s, 'p1', 1);
  assert.equal(s.hits, 0);
  // 나오기
  game.handleNormal('p2', { t: 'hide' });
  assert.equal(s.hiding, null);
  assert.ok(game.world.isFree(s.x, s.z, RULES.PLAYER_RADIUS - 0.01));
});

test('쓰레기통 숨기 소식은 살아 있는 술래에게 가지 않는다', () => {
  const { game, events, s } = makeGame();
  const b = game.bins[0];
  at(s, b.x + 1.1, b.z);
  game.handleNormal('p2', { t: 'hide' });
  const to = events.filter((e) => e.msg.kind === 'hide').map((e) => e.to);
  assert.ok(to.includes('p2') && !to.includes('p1') && !to.includes(null));
});

test('쓰레기통 뒤지기: 0.75초 동안 멈추고, 숨은 생존자를 꺼내 1.2초 스턴', () => {
  const { game, h, s, s2, ev } = makeGame();
  const b = game.bins[0];
  at(s2, 900, 900);
  at(s, b.x + 1.1, b.z);
  at(h, b.x, b.z + 1.2);
  game.handleNormal('p2', { t: 'hide' });
  game.handleNormal('p1', { t: 'search' });
  assert.ok(h.search);
  const x = h.x;
  game.tick(DT);
  game.handleInput('p1', { x: x + 0.2, z: h.z, moving: true, corr: h.corr });
  assert.equal(h.x, x, '뒤지는 동안 못 움직임');
  game.handleNormal('p2', { t: 'hide' });
  assert.equal(s.hiding, b.id, '뒤지는 동안 못 나옴');
  run(game, 0.6);
  assert.equal(s.hiding, b.id);
  run(game, 0.1);
  assert.equal(s.hiding, null);
  assert.ok(Math.abs(s.stunUntil - game.time - BIN.STUN) < 1e-9);
  assert.equal(ev('searched')[0].hit, 'p2');
  game.handleAttack('p1', { yaw: Math.atan2(-(s.x - h.x), -(s.z - h.z)) });
  assert.equal(s.hits, 1, '스턴 중 공격받을 수 있음');
  // 빈 통
  at(s, 900, 900);
  game.handleNormal('p1', { t: 'search' });
  run(game, 0.8);
  assert.equal(ev('searched')[1].hit, null);
  // 스턴되면 끊긴다
  game.handleNormal('p1', { t: 'search' });
  const a = [0, 1, 2, 3, 4, 5, 6].find((k) => !game.world.segmentBlocked(h.x, h.z, h.x + Math.sin(k) * 1.2, h.z + Math.cos(k) * 1.2));
  at(s, h.x + Math.sin(a) * 1.2, h.z + Math.cos(a) * 1.2, { item: 'gun', stunUntil: 0 });
  game.handleNormal('p2', { t: 'item', yaw: a });
  run(game, 0.1);
  assert.equal(h.search, null);
  assert.equal(b.searcher, null);
});

test('숨은 생존자가 나가면 통이 비고, 이벤트 모드에서는 새 기능이 모두 무시된다', () => {
  const { game, s } = makeGame();
  const b = game.bins[0];
  at(s, b.x + 1.1, b.z);
  game.handleNormal('p2', { t: 'hide' });
  game.removePlayer('p2');
  assert.equal(b.by, null);

  const t = makeGame({ mode: 'titan' });
  assert.equal(t.game.bins, undefined);
  for (const k of ['slide', 'hide', 'search', 'item', 'wires']) for (const id of ['p1', 'p2']) t.game.handleNormal(id, { t: k });
  t.game.handleInput('p2', { x: t.s.x, z: t.s.z, crouch: true, corr: t.s.corr });
  assert.equal(t.s.crouch, false);
  run(t.game, 0.5);
  const snap = t.game.snapshotFor('p2');
  assert.equal(snap.items, undefined);
});

test('아이템: 시작 7개, 20초마다 7개, 최대 21개, 골고루', () => {
  const { game, h, s, s2 } = makeGame();
  for (const p of [h, s, s2]) at(p, 900, 900);
  assert.equal(game.items.length, 7);
  run(game, 19.9);
  assert.equal(game.items.length, 7);
  run(game, 0.2);
  assert.equal(game.items.length, 14);
  run(game, 40);
  assert.equal(game.items.length, 21);
  for (const i of game.items) {
    assert.ok(game.world.isFree(i.x, i.z, 0.5));
    for (const j of game.items) if (i !== j) assert.ok(Math.hypot(i.x - j.x, i.z - j.z) > 4, '뭉치지 않음');
  }
});

test('아이템: 1.5m 안에서 자동으로 줍고 하나만 소지, 술래는 못 주움', () => {
  const { game, h, s } = field();
  game.items = [
    { id: 1, kind: 'gun', x: 500, z: 495 },
    { id: 2, kind: 'smoke', x: 500, z: 493 },
    { id: 3, kind: 'smoke', x: 500, z: 500 },
  ];
  game.tick(DT);
  assert.equal(s.item, 'gun');
  assert.equal(game.items.length, 2);
  assert.equal(h.item, null);
  assert.equal(game.snapshotFor('p2').me.item, 'gun');
});

test('총: 20m 안 술래 2초 스턴, 한 발, 벽에 막힘', () => {
  for (const [d, wall, hit] of [[19, false, true], [22, false, false], [10, true, false]]) {
    const { game, h, s } = field();
    at(s, 500, 500 + d, { item: 'gun' });
    if (wall) game.world.add({ x: 500, z: 500 + d / 2, w: 4, d: 0.3, h: 1.9 });
    game.handleNormal('p2', { t: 'item', yaw: 0 });
    assert.equal(s.item, null);
    run(game, 0.3);
    assert.equal(game.isStunned(h), hit, `${d}m`);
    if (hit) {
      assert.equal(s.hits + h.hits, 0, '피해 없음');
      run(game, 1.6);
      assert.ok(game.isStunned(h));
      run(game, 0.3);
      assert.ok(!game.isStunned(h));
    }
  }
});

test('연막탄: 최대 5m, 3m 안 술래만 2초간 시야 가림', () => {
  const { game, h, s, ev } = field();
  at(s, 500, 507.5, { item: 'smoke' });
  game.handleNormal('p2', { t: 'item', yaw: 0, pitch: 0.3 });
  run(game, 0.5);
  const e = ev('smoke')[0];
  assert.ok(Math.abs(e.z - 502.5) < 0.02, '5m 날아감');
  assert.deepEqual(e.hits, ['p1']);
  assert.ok(game.snapshotFor('p1').me.blind > 1.5);
  assert.equal(game.snapshotFor('p2').me.blind, undefined);
  run(game, 2);
  assert.equal(game.snapshotFor('p1').me.blind, undefined);
  at(h, 500, 499);
  s.item = 'smoke';
  game.handleNormal('p2', { t: 'item', yaw: 0, pitch: 0.3 });
  run(game, 0.5);
  assert.deepEqual(ev('smoke')[1].hits, []);
});

test('구급상자 0.5칸, 에너지 드링크 7초분, 가득이면 안 쓰임', () => {
  const { game, s, ev } = field();
  s.item = 'medkit';
  game.handleNormal('p2', { t: 'item' });
  assert.equal(s.item, 'medkit');
  s.hits = 1;
  game.handleNormal('p2', { t: 'item' });
  assert.equal(s.hits, 0.5);
  assert.equal(s.item, null);
  s.item = 'drink';
  game.handleNormal('p2', { t: 'item' });
  assert.equal(s.item, 'drink');
  assert.equal(ev('itemFail').length, 2);
  s.stamina = 3;
  game.handleNormal('p2', { t: 'item' });
  assert.equal(s.stamina, 10);
  s.item = 'drink';
  game.handleNormal('p2', { t: 'item' });
  assert.equal(s.stamina, RULES.STAMINA_MAX, '최대치를 넘지 않음');
});

test('빨간 경로: 선장·질주자는 0.5초 표시 후 발동, 그동안 멈추고 방향 고정, 벽에서 잘림', () => {
  for (const cls of ['captain', 'sprinter']) {
    const { game, h, s, ev } = field({ cls });
    at(s, 900, 900);
    game.world.add({ x: 500, z: 490, w: 4, d: 0.3, h: 1.9 });
    game.handleSkill('p1', { yaw: 0 });
    const t = ev('telegraph')[0];
    assert.equal(t.time, 0.5);
    assert.ok(Math.abs(t.len - 9.85) < 0.02 && t.dz === -1);
    game.handleInput('p1', { x: h.x, z: h.z + 0.2, yaw: 1.5, moving: true, corr: h.corr });
    run(game, 0.4);
    assert.equal(h.z, 500, '멈춰 있음');
    assert.equal(game.anchors.length, 0);
    run(game, 0.2);
    if (cls === 'captain') assert.ok(game.anchors[0].z < 499 && Math.abs(game.anchors[0].x - 500) < 1e-9, '누른 순간의 방향');
    else assert.equal(h.dashPhase, 'dash');
  }
  assert.equal(SPRINTER.WINDUP, 0.5);
});

test('빨간 경로: 팔척귀신은 들고 있는 시간이 다 돼도 준비 중이면 던지고, 스턴되면 놓친다', () => {
  const a = field({ cls: 'palcheok' });
  at(a.s, 500, 498);
  a.game.handleSkill('p1', { yaw: 0 });
  run(a.game, 4.8);
  a.game.handleSkill('p1', { yaw: 0 });
  assert.equal(a.ev('telegraph').length, 1);
  run(a.game, 0.55);
  assert.equal(a.ev('throw').length, 1);
  assert.equal(a.ev('drop').length, 0);

  const b = field({ cls: 'palcheok' });
  at(b.s, 500, 498);
  b.game.handleSkill('p1', { yaw: 0 });
  b.game.handleSkill('p1', { yaw: 0 });
  at(b.s2, 500, 505, { item: 'gun' });
  b.game.handleNormal('p3', { t: 'item', yaw: 0 });
  run(b.game, 1);
  assert.equal(b.ev('throw').length, 0);
  assert.equal(b.s.carriedBy, null);
  assert.equal(b.h.cast, null);
});

test('이벤트 모드: 선장 닻은 표시 없이 바로 나간다', () => {
  const { game, ev } = makeGame({ mode: 'titan', cls: 'captain' });
  game.handleSkill('p1', { yaw: 0 });
  assert.equal(game.anchors.length, 1);
  assert.equal(ev('telegraph').length, 0);
});

test('발전기 전선: 3·6·9초분에 멈추고, 맞게 이은 사람이 한 명 있으면 이어서 수리', () => {
  const { game, h, s, s2, ev } = makeGame({ scls: 'engineer' });
  at(h, 900, 900);
  const g = game.gens[0];
  at(s, g.x + 1.2, g.z, { interact: true });
  at(s2, 900, 900);
  for (let stage = 1; stage <= 3; stage++) {
    run(game, 5);
    assert.ok(Math.abs(g.progress - stage * WIRES.EVERY) < 1e-9, `${stage}단계 ${g.progress}`);
    const w = game.snapshotFor('p2').gens[0].w;
    assert.deepEqual([w.s, [...w.l].sort(), [...w.r].sort()], [stage, [0, 1, 2, 3], [0, 1, 2, 3]]);
    // 로봇도 멈춘다
    game.handleSkill('p2');
    run(game, 1);
    assert.ok(Math.abs(g.progress - stage * WIRES.EVERY) < 1e-9);
    const links = w.l.map((c) => w.r.indexOf(c));
    const wrong = [links[1], links[0], links[2], links[3]];
    game.handleNormal('p2', { t: 'wires', gen: g.id, stage, links: wrong });
    assert.ok(g.wires, '틀리면 그대로');
    game.handleNormal('p3', { t: 'wires', gen: g.id, stage, links });
    assert.ok(g.wires, '수리하고 있지 않은 사람은 못 이음');
    game.handleNormal('p2', { t: 'wires', gen: g.id, stage, links });
    assert.equal(g.wires, null);
  }
  run(game, 1.1);
  assert.ok(g.done);
  assert.ok(ev('wired').length >= 3);
});

test('팔척귀신 점프는 0.3m, 다른 술래와 이벤트 모드는 0.6m', () => {
  const top = (cls, titan) => jumpHeight(RULES.JUMP_TIME / 2, jumpHeightFor(cls, titan));
  assert.ok(Math.abs(top('palcheok') - 0.3) < 1e-9);
  assert.ok(Math.abs(top('maniac') - 0.6) < 1e-9);
  assert.ok(Math.abs(top('palcheok', true) - 0.6) < 1e-9);
});
