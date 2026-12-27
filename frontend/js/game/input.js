// 입력: 모바일 멀티터치(조이스틱 + 버튼 + 시점 회전 동시 입력)와 PC 키보드/마우스.
//
// 모든 터치를 화면 전체를 덮는 레이어 하나에서 pointerId별로 추적한다.
// 손가락마다 "조이스틱 / 버튼 / 시점" 역할을 따로 배정하므로
// 조이스틱으로 이동하는 중에도 공격·덫·달리기 버튼이 그대로 눌린다.

const TOUCH_LOOK = 0.0055;
const MOUSE_LOOK = 0.0022;

export class Controls {
  /**
   * @param {HTMLElement} layer 터치를 받을 전체 화면 요소
   * @param {{joy:HTMLElement, knob:HTMLElement, buttons:Record<string,HTMLElement>, canvas:HTMLElement}} els
   * @param {()=>number} getSensitivity
   */
  constructor(layer, els, getSensitivity) {
    this.layer = layer;
    this.els = els;
    this.getSensitivity = getSensitivity;
    this.move = { x: 0, y: 0 };
    this.look = { dx: 0, dy: 0 };
    this.held = {}; // 버튼 이름 -> 누르고 있는지
    this.pointers = new Map(); // pointerId -> { kind, name?, lastX, lastY }
    this.joyPointer = null;
    this.keys = new Set();
    this.mouseHeld = {};
    this.handlers = {}; // 버튼 이름 -> 눌렀을 때 콜백
    this.enabled = true;
    this.isHunter = false; // 술래면 E가 스킬, 생존자면 E가 수리 (세션이 설정)
    this.joyRadius = 60;
    this.listeners = [];

    const on = (target, type, fn, opts) => {
      target.addEventListener(type, fn, opts);
      this.listeners.push([target, type, fn, opts]);
    };

    on(layer, 'pointerdown', (e) => this.onDown(e), { passive: false });
    on(window, 'pointermove', (e) => this.onMove(e), { passive: false });
    on(window, 'pointerup', (e) => this.onUp(e));
    on(window, 'pointercancel', (e) => this.onUp(e));
    on(layer, 'contextmenu', (e) => e.preventDefault());
    on(layer, 'touchstart', (e) => {
      if (!e.target.closest('[data-ui]')) e.preventDefault();
    }, { passive: false });

    on(window, 'keydown', (e) => this.onKey(e, true));
    on(window, 'keyup', (e) => this.onKey(e, false));
    on(window, 'blur', () => this.releaseAll());
    on(document, 'mousemove', (e) => {
      if (document.pointerLockElement !== this.els.canvas) return;
      const s = MOUSE_LOOK * this.getSensitivity();
      this.look.dx += e.movementX * s;
      this.look.dy += e.movementY * s;
    });
    // 마우스가 고정(포인터 잠금)되면 클릭은 캔버스로 가므로 문서 전체에서 받는다
    on(document, 'mousedown', (e) => {
      if (!this.enabled || document.pointerLockElement !== this.els.canvas) return;
      if (e.target.closest?.('[data-ui]')) return;
      const name = this.mouseName(e.button);
      this.mouseHeld[name] = true;
      this.press(name);
    });
    on(document, 'contextmenu', (e) => {
      if (document.pointerLockElement === this.els.canvas) e.preventDefault();
    });
    on(document, 'pointerlockchange', () => {
      if (document.pointerLockElement !== this.els.canvas) this.mouseHeld = {};
    });
  }

  /** 마우스 버튼 → 동작 이름. 입체기동 모드의 생존자는 우클릭 와이어, 좌클릭 총 */
  mouseName(button) {
    if (this.titanSurvivor) return button === 2 ? 'wire' : 'tgun';
    if (this.normal && !this.isHunter && button !== 2) return 'item'; // 일반 모드 생존자: 좌클릭 = 아이템 사용
    return button === 2 ? 'action' : 'main';
  }

  /** 버튼이 눌렸을 때(손가락이 닿는 순간) 실행할 동작 */
  onPress(name, fn) {
    this.handlers[name] = fn;
  }

  isHeld(name) {
    return !!this.held[name] || !!this.mouseHeld[name] || this.keyHeld(name);
  }

  /**
   * PC 키 배치
   * - 공통: 마우스 좌클릭 = main(공격/발사, 생존자는 수리), Space = 점프
   * - 생존자: Shift = 달리기(action), E 꾹 = 수리(main)
   * - 술래: E = 스킬(action: 덫 / 투명화 / 누르고 있는 동안 조준), 살가죽은 Shift = 변장 중 달리기(hrun)
   * - 생존자 직업 스킬: Q (sskill)
   * - 일반 모드: 생존자 좌클릭 = 아이템(item), C 꾹 = 숙이기(crouch), E = 쓰레기통 숨기(bin) / 술래 F = 쓰레기통 뒤지기(bin)
   */
  keyHeld(name) {
    const k = this.keys;
    if (name === 'action') return this.isHunter ? k.has('KeyE') : k.has('ShiftLeft') || k.has('ShiftRight');
    if (name === 'main') return !this.isHunter && k.has('KeyE');
    if (name === 'crouch') return !!this.normal && !this.isHunter && k.has('KeyC');
    if (name === 'hrun') return this.isHunter && (k.has('ShiftLeft') || k.has('ShiftRight'));
    if (name === 'sskill') return !this.isHunter && k.has('KeyQ'); // 군인 소총: 누르고 있으면 연사
    return false;
  }

  press(name) {
    this.handlers[name]?.();
  }

  buttonAt(x, y) {
    for (const [name, el] of Object.entries(this.els.buttons)) {
      if (!el || el.offsetParent === null || el.classList.contains('hidden')) continue;
      const r = el.getBoundingClientRect();
      const pad = 10;
      if (x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad) return name;
    }
    return null;
  }

  onDown(e) {
    if (!this.enabled) return;
    if (e.target.closest('[data-ui]')) return; // 설정 버튼 등 일반 UI
    if (e.pointerType === 'mouse') {
      this.onMouseDown(e);
      return;
    }
    e.preventDefault();
    const x = e.clientX;
    const y = e.clientY;
    const btn = this.buttonAt(x, y);
    if (btn) {
      this.pointers.set(e.pointerId, { kind: 'button', name: btn, lastX: x, lastY: y });
      this.held[btn] = true;
      this.els.buttons[btn].classList.add('pressed');
      this.press(btn);
      return;
    }
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (this.joyPointer === null && x < w * 0.45 && y > h * 0.3) {
      this.joyPointer = e.pointerId;
      this.pointers.set(e.pointerId, { kind: 'joy' });
      // 조이스틱은 왼쪽 아래 구역 안에서 손가락이 닿은 곳으로 옮겨진다
      const base = this.els.joy;
      const r = base.getBoundingClientRect();
      const cx = Math.max(r.width / 2 + 8, Math.min(x, w * 0.45));
      const cy = Math.max(h * 0.3, Math.min(y, h - r.height / 2 - 8));
      base.style.left = `${cx - r.width / 2}px`;
      base.style.top = `${cy - r.height / 2}px`;
      base.style.bottom = 'auto';
      base.classList.add('active');
      this.joyCenter = { x: cx, y: cy };
      this.joyRadius = r.width / 2;
      this.updateJoy(x, y);
      return;
    }
    this.pointers.set(e.pointerId, { kind: 'look', lastX: x, lastY: y });
  }

  onMove(e) {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    e.preventDefault();
    if (p.kind === 'joy') {
      this.updateJoy(e.clientX, e.clientY);
      return;
    }
    if (p.name === 'action' && this.slideDrag(e, p)) return;
    // 시점 손가락, 그리고 버튼을 누른 채 미는 손가락도 화면을 돌린다
    const s = TOUCH_LOOK * this.getSensitivity();
    this.look.dx += (e.clientX - p.lastX) * s;
    this.look.dy += (e.clientY - p.lastY) * s;
    p.lastX = e.clientX;
    p.lastY = e.clientY;
  }

  /**
   * 휴대폰 생존자: 달리기를 누른 손가락을 숙이기 버튼으로 밀면 슬라이딩. 달리기는 계속 눌린 상태로 남는다.
   * 두 버튼 위와 그 사이에서는 시점이 돌지 않는다 (미끄러질 방향이 틀어지지 않게). 돌리지 않았으면 true
   */
  slideDrag(e, p) {
    const crouch = this.els.buttons.crouch;
    if (!this.normal || !crouch || crouch.offsetParent === null) return false;
    const c = crouch.getBoundingClientRect();
    const r = this.els.buttons.action.getBoundingClientRect();
    const x = e.clientX;
    const y = e.clientY;
    const on = x >= c.left && x <= c.right && y >= c.top && y <= c.bottom;
    if (on && !p.onCrouch) this.press('slide');
    p.onCrouch = on;
    const between = x >= Math.min(c.left, r.left) && x <= Math.max(c.right, r.right) && y >= Math.min(c.top, r.top) && y <= Math.max(c.bottom, r.bottom);
    if (!between) return false;
    p.lastX = x;
    p.lastY = y;
    return true;
  }

  onUp(e) {
    if (e.pointerType === 'mouse') {
      const name = this.mouseName(e.button);
      this.mouseHeld[name] = false;
      return;
    }
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    this.pointers.delete(e.pointerId);
    if (p.kind === 'joy') this.resetJoy();
    else if (p.kind === 'button') {
      // 같은 버튼을 다른 손가락이 아직 누르고 있으면 유지
      const still = [...this.pointers.values()].some((q) => q.kind === 'button' && q.name === p.name);
      if (!still) {
        this.held[p.name] = false;
        this.els.buttons[p.name]?.classList.remove('pressed');
      }
    }
  }

  updateJoy(x, y) {
    let dx = x - this.joyCenter.x;
    let dy = y - this.joyCenter.y;
    const r = this.joyRadius;
    const d = Math.hypot(dx, dy);
    if (d > r) {
      dx = (dx / d) * r;
      dy = (dy / d) * r;
    }
    this.els.knob.style.transform = `translate(${dx}px, ${dy}px)`;
    const nx = dx / r;
    const ny = -dy / r;
    const mag = Math.hypot(nx, ny);
    if (mag < 0.18) this.move = { x: 0, y: 0 };
    else this.move = { x: nx / mag, y: ny / mag };
  }

  resetJoy() {
    this.joyPointer = null;
    this.move = { x: 0, y: 0 };
    this.els.knob.style.transform = 'translate(0px, 0px)';
    const base = this.els.joy;
    base.classList.remove('active');
    base.style.left = '';
    base.style.top = '';
    base.style.bottom = '';
  }

  /** 마우스가 아직 고정되지 않았을 때의 첫 클릭: 고정만 한다 (고정된 뒤의 클릭은 document mousedown에서 처리) */
  onMouseDown() {
    const canvas = this.els.canvas;
    if (this.cursorFree) return; // 전선 퍼즐 중에는 커서를 풀어 둔다
    if (document.pointerLockElement !== canvas) canvas.requestPointerLock?.();
  }

  onKey(e, down) {
    if (!this.enabled) return;
    if (e.target instanceof HTMLInputElement) return;
    const code = e.code;
    if (down) {
      if (this.keys.has(code)) return;
      this.keys.add(code);
      if (code === 'Space') {
        e.preventDefault();
        this.press('jump'); // 스페이스바 = 점프
      }
      if (code === 'KeyE' && this.isHunter) this.press('action'); // 술래 스킬
      if (code === 'KeyQ' && !this.isHunter) this.press('sskill'); // 생존자 직업 스킬
      if (this.normal) {
        if (code === 'KeyC' && !this.isHunter) this.press('crouch');
        if (code === (this.isHunter ? 'KeyF' : 'KeyE')) this.press('bin');
        if (code === 'KeyE' && !this.isHunter) this.press('main'); // 전선 수리 열기·닫기
      }
      if (code === 'KeyF' && this.titanSurvivor) this.press('wire'); // 입체기동 와이어
    } else {
      this.keys.delete(code);
    }
  }

  /** 이번 프레임의 이동 벡터 (x: 오른쪽, y: 앞) */
  moveVector() {
    if (this.move.x || this.move.y) return this.move;
    const k = this.keys;
    let x = 0;
    let y = 0;
    if (k.has('KeyW') || k.has('ArrowUp')) y += 1;
    if (k.has('KeyS') || k.has('ArrowDown')) y -= 1;
    if (k.has('KeyD') || k.has('ArrowRight')) x += 1;
    if (k.has('KeyA') || k.has('ArrowLeft')) x -= 1;
    const m = Math.hypot(x, y);
    return m ? { x: x / m, y: y / m } : { x: 0, y: 0 };
  }

  consumeLook() {
    const l = this.look;
    this.look = { dx: 0, dy: 0 };
    return l;
  }

  releaseAll() {
    this.keys.clear();
    this.mouseHeld = {};
    for (const [name, el] of Object.entries(this.els.buttons)) {
      this.held[name] = false;
      el?.classList.remove('pressed');
    }
    this.pointers.clear();
    this.resetJoy();
  }

  dispose() {
    for (const [t, type, fn, opts] of this.listeners) t.removeEventListener(type, fn, opts);
    this.listeners = [];
    if (document.pointerLockElement) document.exitPointerLock?.();
  }
}
