// 업데이트 6: 해커, 군인 소총 감속 중첩, 선장 닻 쿨타임, 입체기동 관성
import test from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../src/game.js';
import { mulberry32 } from '../src/mapgen.js';
import { SOLDIER, HACKER, TITAN, CAPTAIN, speedFor, rifleSlowFactor, survivorSkillCooldown, SURVIVOR_CLASS_INFO } from '../../shared/constants.js';

const DT = 1 / 20;
const run = (game, seconds) => {
  for (let i = 0; i < Math.round(seconds / DT); i++) game.tick(DT);
};

function makeGame({ n = 3, hunters = [{ id: 'p1', cls: 'maniac' }], scls = [], seed = 7, mode } = {}) {
  const events = [];
  const roster = Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}`, name: `P${i + 1}` }));
  roster.slice(hunters.length).forEach((p, i) => (p.scls = scls[i]));
  const game = new Game(roster, { seed, hunters, mode, rand: mulberry32(seed), emit: (to, msg) => events.push({ to, msg }) });
  const ev = (kind) => events.filter((e) => e.msg.kind === kind);
  return { game, events, ev, p: (id) => game.players.get(id) };
}

// ───────────── 해커 ─────────────

test('해커: 스킬을 쓰면 7초 동안 나에게만 술래 위치가 보이고, 쿨타임 25초', () => {
  assert.equal(SURVIVOR_CLASS_INFO.hacker.skill, '해킹');
  assert.equal(survivorSkillCooldown('hacker'), 25);
  const { game, p, ev } = makeGame({ n: 3, scls: ['hacker', 'doctor'] });
  const h = p('p1');
  const hk = p('p2');
  assert.equal(hk.scls, 'hacker');
  assert.equal(game.snapshotFor('p2').me.hack, undefined, '쓰기 전에는 안 보임');
  game.handleSkill('p2', {});
  assert.equal(ev('hack').length, 1);
  assert.equal(ev('hack')[0].to, 'p2', '해커에게만 알림');
  const snap = game.snapshotFor('p2').me.hack;
  assert.ok(snap, '해킹 중');
  assert.deepEqual(snap.hunters.map((q) => q.id), ['p1']);
  assert.ok(Math.abs(snap.hunters[0].x - h.x) < 0.01 && Math.abs(snap.hunters[0].z - h.z) < 0.01);
  assert.ok(Math.abs(snap.left - HACKER.DURATION) < 0.01);
  assert.equal(game.snapshotFor('p3').me.hack, undefined, '다른 생존자는 못 봄');
  assert.equal(game.snapshotFor('p1').me.hack, undefined);
  // 술래가 움직이면 따라간다
  h.x += 10;
  assert.ok(Math.abs(game.snapshotFor('p2').me.hack.hunters[0].x - h.x) < 0.01);
  // 투명한 암살자도 보인다
  h.invisUntil = game.time + 100;
  assert.equal(game.snapshotFor('p2').me.hack.hunters.length, 1);
  // 쿨타임 중엔 다시 못 씀
  assert.ok(Math.abs(hk.sskillReadyAt - (game.time + HACKER.COOLDOWN)) < 1e-6);
  run(game, HACKER.DURATION + 0.1);
  assert.equal(game.snapshotFor('p2').me.hack, undefined, '7초 뒤 사라짐');
  game.handleSkill('p2', {});
  assert.equal(ev('hack').length, 1, '쿨타임 중');
  run(game, HACKER.COOLDOWN - HACKER.DURATION);
  game.handleSkill('p2', {});
  assert.equal(ev('hack').length, 2, '25초 뒤 다시');
});

// ───────────── 군인 소총 중첩 ─────────────

test('군인 소총 감속: 첫 발 29.74%, 한 발마다 2%씩 더, 최대 10발분(47.74%)', () => {
  assert.equal(rifleSlowFactor(0), 1);
  assert.ok(Math.abs(rifleSlowFactor(1) - 0.7026) < 1e-9);
  assert.ok(Math.abs(rifleSlowFactor(2) - 0.6826) < 1e-9);
  assert.ok(Math.abs(rifleSlowFactor(10) - (1 - 0.4774)) < 1e-9);
  assert.ok(Math.abs(rifleSlowFactor(15) - rifleSlowFactor(10)) < 1e-9, '최대 10발분');
  const base = speedFor('hunter', false, { cls: 'maniac' });
  assert.ok(Math.abs(speedFor('hunter', false, { cls: 'maniac', rifleStacks: 3 }) - base * (0.7026 - 0.04)) < 1e-9);

  const { game, p, ev } = makeGame({ n: 2, scls: ['soldier'] });
  const h = p('p1');
  const so = p('p2');
  Object.assign(so, { x: 500, z: 500, yaw: 0 });
  Object.assign(h, { x: 500, z: 490 });
  for (let i = 0; i < SOLDIER.MAG; i++) {
    so.sskillReadyAt = 0;
    game.handleSkill('p2', { yaw: 0 });
    run(game, 0.15);
  }
  assert.equal(ev('rifleEnd').filter((e) => e.msg.hit === 'p1').length, 10);
  assert.equal(h.rifleStacks, 10);
  assert.equal(game.snapshotFor('p1').me.rifleStacks, 10);
  // 2초 동안 안 맞으면 모두 풀리고, 다음에 맞으면 다시 첫 발부터
  run(game, SOLDIER.SLOW_TIME + 0.1);
  assert.equal(game.snapshotFor('p1').me.rifleStacks, 0);
});

test('선장 닻 쿨타임 12초', () => {
  assert.equal(CAPTAIN.SKILL_COOLDOWN, 12);
});

// ───────────── 입체기동 ─────────────

test('입체기동: 거인 체력 10칸, 공중에서 와이어를 다시 쏘면 속도가 이어진다', () => {
  assert.equal(TITAN.HP, 10);
  const { game, p } = makeGame({ n: 2, mode: 'titan', seed: 11 });
  assert.equal(p('p1').maxHits, 10);
  const s = p('p2');
  // 집 하나 옆 공중에서 옆으로 날아가는 중 (떨어지는 중)
  const b = game.map.boxes.find((q) => {
    if (q.kind !== 'thouse') return false;
    for (let d = 1; d <= 15; d += 0.5) for (const ox of [0, 2, 4]) if (!game.world.isFree(q.x + ox, q.z + q.d / 2 + d, 0.6)) return false;
    return true;
  });
  Object.assign(s, { x: b.x, z: b.z + b.d / 2 + 15, y: 8, air: 'fall', vx: 12, vy: 0, vz: 0, peakY: 8 });
  const dx = b.x - s.x;
  const dz = b.z + b.d / 2 - s.z;
  game.handleWire('p2', { yaw: Math.atan2(-dx, -dz), pitch: 0 });
  assert.equal(s.air, 'fly');
  assert.equal(s.vx, 12, '쏘는 순간 속도가 그대로');
  game.tick(DT);
  assert.ok(s.vx > 5, `옆으로 가던 관성이 남아 있음 ${s.vx}`);
});

test('입체기동: 주운 총은 쏠 때까지 남아 있다 (잡혀도, 떨어져도)', () => {
  const { game, p } = makeGame({ n: 2, mode: 'titan', seed: 11 });
  const s = p('p2');
  s.gun = true;
  Object.assign(s, { y: 15, air: 'fall', vx: 0, vy: 0, vz: 0, peakY: 15 });
  run(game, 3);
  assert.equal(s.air, null);
  assert.equal(s.gun, true, '떨어져도 총은 남음');
  assert.equal(game.snapshotFor('p2').players.find((q) => q.id === 'p2').gun, 1);
});
