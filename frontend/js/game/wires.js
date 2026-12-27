// 발전기 전선 퍼즐: 왼쪽 전선을 누른 뒤 오른쪽의 같은 색 자리를 누르거나, 끌어다 놓아 잇는다.
// 전선 수리 버튼으로 열고, 닫으면 처음부터 다시 한다. 정답 확인은 서버가 한다.
const $ = (id) => document.getElementById(id);
const NS = 'http://www.w3.org/2000/svg';
const COLORS = ['#ff4d4d', '#4d9bff', '#ffd23f', '#4fd17a'];
const MARKS = ['●', '▲', '■', '◆']; // 색을 구분하기 어려운 사람을 위한 무늬
const W = 300;
const H = 200;
const LX = 44;
const RX = W - 44;
const rowY = (i) => 28 + i * 48;

export class WirePuzzle {
  /** @param {(links:number[])=>void} onSolved @param {{ok:()=>void, bad:()=>void}} sound */
  constructor(onSolved, sound) {
    this.onSolved = onSolved;
    this.sound = sound;
    this.key = null; // 열려 있는 문제 (발전기 id : 단계)
    this.el = $('wire-box');
    this.svg = $('wire-svg');
    this.svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    this.on = [
      [this.svg, 'pointerdown', (e) => this.down(e)],
      [window, 'pointermove', (e) => this.move(e)],
      [window, 'pointerup', (e) => this.up(e)],
      [window, 'pointercancel', (e) => this.cancel(e)],
    ];
    for (const [t, k, f] of this.on) t.addEventListener(k, f);
    this.close();
  }

  get open() {
    return this.key !== null;
  }

  show(key, wires) {
    if (this.key === key) return;
    this.key = key;
    this.wires = wires;
    this.links = [null, null, null, null];
    this.drag = null;
    this.sel = null; // 눌러서 고른 왼쪽 전선
    this.sentAt = 0;
    this.el.classList.remove('hidden');
    this.render();
  }

  close() {
    this.key = null;
    this.drag = null;
    this.el.classList.add('hidden');
  }

  render() {
    const add = (tag, attrs, text) => {
      const n = document.createElementNS(NS, tag);
      for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
      if (text) n.textContent = text;
      this.svg.appendChild(n);
      return n;
    };
    this.svg.replaceChildren();
    this.paths = this.wires.l.map((c) => add('path', { fill: 'none', stroke: COLORS[c], 'stroke-width': 9, 'stroke-linecap': 'round' }));
    const node = (x, y, c, left) => {
      add('rect', { x: left ? 0 : x, y: y - 9, width: LX, height: 18, fill: COLORS[c], opacity: 0.55 });
      add('circle', { cx: x, cy: y, r: 17, fill: '#14161c', stroke: COLORS[c], 'stroke-width': 5 });
      add('text', { x, y: y + 5, 'text-anchor': 'middle', 'font-size': 14, fill: COLORS[c] }, MARKS[c]);
    };
    this.rings = this.wires.l.map((c, i) => add('circle', { cx: LX, cy: rowY(i), r: 22, fill: 'none', stroke: '#fff', 'stroke-width': 3 }));
    this.wires.l.forEach((c, i) => node(LX, rowY(i), c, true));
    this.wires.r.forEach((c, i) => node(RX, rowY(i), c, false));
    this.draw();
  }

  draw() {
    this.rings.forEach((r, i) => r.setAttribute('opacity', this.sel === i ? 1 : 0));
    this.paths.forEach((p, i) => {
      const to = this.links[i] !== null ? { x: RX, y: rowY(this.links[i]) } : this.drag?.i === i ? this.drag : null;
      const y = rowY(i);
      p.setAttribute('d', to ? `M${LX} ${y} C${(LX + to.x) / 2} ${y} ${(LX + to.x) / 2} ${to.y} ${to.x} ${to.y}` : '');
    });
  }

  at(e) {
    const r = this.svg.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H };
  }

  row(p) {
    const i = Math.round((p.y - 28) / 48);
    return i >= 0 && i < 4 ? i : null;
  }

  down(e) {
    if (!this.open || this.drag) return;
    e.preventDefault();
    const p = this.at(e);
    const i = this.row(p);
    if (i === null) return;
    if (p.x > W / 2) {
      // 고른 전선이 있으면 누른 자리에 잇는다
      if (this.sel !== null) this.connect(this.sel, i);
      return;
    }
    if (this.links[i] !== null) return;
    this.sel = i;
    this.drag = { id: e.pointerId, i, sx: p.x, sy: p.y, ...p };
    this.draw();
  }

  move(e) {
    if (this.drag?.id !== e.pointerId) return;
    Object.assign(this.drag, this.at(e));
    this.draw();
  }

  up(e) {
    if (this.drag?.id !== e.pointerId) return;
    const p = this.at(e);
    const { i, sx, sy } = this.drag;
    this.drag = null;
    const j = this.row(p);
    if (j !== null && Math.abs(p.x - RX) < 50) {
      this.connect(i, j);
      return;
    }
    // 제자리에서 뗐으면(탭) 고른 채로 두고, 끌다 말았으면 취소
    if (Math.hypot(p.x - sx, p.y - sy) > 25) this.sel = null;
    this.draw();
  }

  connect(i, j) {
    this.sel = null;
    if (this.wires.r[j] === this.wires.l[i]) {
      this.links[i] = j;
      this.sound.ok();
    } else {
      // 틀리면 그 전선만 다시
      this.sound.bad();
      this.el.classList.remove('wrong');
      void this.el.offsetWidth;
      this.el.classList.add('wrong');
    }
    this.draw();
    this.update();
  }

  cancel(e) {
    if (this.drag?.id !== e.pointerId) return;
    this.drag = null;
    this.draw();
  }

  /** 다 이었으면 서버에 보낸다 (서버가 받아들일 때까지 0.5초마다 다시) */
  update() {
    if (!this.open || this.links.includes(null) || performance.now() - this.sentAt < 500) return;
    this.sentAt = performance.now();
    this.onSolved(this.links);
  }

  dispose() {
    this.close();
    for (const [t, k, f] of this.on) t.removeEventListener(k, f);
  }
}
