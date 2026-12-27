// 개구멍: 담장·벽에 뚫린 낮은 구멍 (일반 모드 전용). 숙인 생존자만 지나간다.
// 충돌 박스(map.boxes)는 막힌 담장 그대로 두고, 구멍 목록(map.holes)만 따로 둔다.
//  - 술래·좀비·공격·시야는 원래 박스를 쓰므로 구멍이 막힌 벽과 같다
//  - 숙인 생존자만 crawlBoxes()로 만든 "구멍 뚫린" 충돌 세계를 쓴다
// 서버 검증과 클라이언트 예측·렌더링이 같은 계산을 쓴다.

import { RULES, CROUCH } from './constants.js';

/**
 * 구멍 뚫린 담장 하나를 좌우 조각 + 위쪽(인방)으로 나눈다.
 * 반환: { solid: [박스, 박스], lintel: 박스 } — lintel은 y0(아랫면 높이)부터 h까지
 */
export function splitWall(b, hole) {
  const half = CROUCH.HOLE_WIDTH / 2;
  const at = hole.ax ? hole.x : hole.z;
  const c = hole.ax ? b.x : b.z;
  const len = hole.ax ? b.w : b.d;
  const part = (a0, a1) => (hole.ax ? { ...b, x: (a0 + a1) / 2, w: a1 - a0 } : { ...b, z: (a0 + a1) / 2, d: a1 - a0 });
  return {
    solid: [part(c - len / 2, at - half), part(at + half, c + len / 2)],
    lintel: { ...part(at - half, at + half), y0: CROUCH.HOLE_HEIGHT },
  };
}

/** 숙인 생존자가 쓰는 충돌 박스 목록 */
export function crawlBoxes(boxes, holes = []) {
  const byBox = new Map(holes.map((h) => [h.b, h]));
  return boxes.flatMap((b, i) => (byBox.has(i) ? splitWall(b, byBox.get(i)).solid : [b]));
}

/** 렌더링용 박스 목록: 구멍 뚫린 담장은 좌우 조각과 위쪽 조각(y0)으로 */
export function visualBoxes(map) {
  const byBox = new Map((map.holes || []).map((h) => [h.b, h]));
  return map.boxes.flatMap((b, i) => {
    if (!byBox.has(i)) return [b];
    const s = splitWall(b, byBox.get(i));
    return [...s.solid, s.lintel].map((o) => ({ ...o, at: { x: b.x, z: b.z } })); // at: 원래 담장 (색을 맞추는 데 씀)
  });
}

/** (x,z)에 있는 사람의 몸이 걸쳐 있는 구멍 (여기서는 일어설 수 없다). 없으면 null */
export function holeAt(holes, x, z) {
  for (const h of holes || []) {
    const along = Math.abs(h.ax ? x - h.x : z - h.z);
    const across = Math.abs(h.ax ? z - h.z : x - h.x);
    if (along < CROUCH.HOLE_WIDTH / 2 && across < h.t / 2 + RULES.PLAYER_RADIUS - 0.02) return h;
  }
  return null;
}
