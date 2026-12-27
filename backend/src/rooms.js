// 방(로비) 관리: 방 만들기, 4자리 코드로 참가, 공개 방 목록·비공개 설정, 강퇴, 호스트 위임, 게임 시작/종료.

import { RULES, ROLE, HUNTER_CLASS, CLASS_PICK_TIME, matchRules, validSurvivorClass, DEFAULT_SURVIVOR_CLASS, GAME_MODES, titanClasses } from '../../shared/constants.js';
import { Game } from './game.js';
import { MAP_THEMES } from './mapgen.js';
import { TITAN_MAP } from './titanmap.js';

/** 모드에 따라 고를 수 있는 술래 직업 (입체기동은 살덩이 금지) */
const classesFor = (mode) => (mode === 'titan' ? titanClasses() : Object.values(HUNTER_CLASS));
/** 모드에 따른 술래 수 (입체기동은 항상 1명) */
const huntersFor = (mode, n) => (mode === 'titan' ? 1 : matchRules(n).hunters);

const randomCode = (rand) => String(1000 + Math.floor(rand() * 9000));

export function sanitizeName(name, fallback) {
  const clean = String(name ?? '')
    .replace(/[\u0000-\u001f<>]/g, '')
    .trim()
    .slice(0, 12);
  return clean || fallback;
}

export class RoomManager {
  /**
   * @param {{rand?:()=>number, tickRate?:number, autoTick?:boolean, theme?:string}} opts
   */
  constructor(opts = {}) {
    this.rand = opts.rand || Math.random;
    this.tickRate = opts.tickRate || RULES.TICK_RATE;
    this.autoTick = opts.autoTick !== false;
    this.forceTheme = MAP_THEMES[opts.theme] ? opts.theme : null; // 개발용: 맵 고정
    this.rooms = new Map();
    this.clients = new Map(); // id -> client
    this.watchers = new Set(); // 방 목록 화면을 보고 있는 클라이언트
    this.lastListJson = '';
    this.seq = 0;
  }

  /** @param {(msg:object)=>void} send */
  connect(send) {
    const id = `p${++this.seq}`;
    const client = { id, name: `플레이어${this.seq}`, scls: DEFAULT_SURVIVOR_CLASS, room: null, send };
    this.clients.set(id, client);
    send({ t: 'welcome', id });
    return client;
  }

  disconnect(client) {
    this.watchers.delete(client);
    this.leaveRoom(client);
    this.clients.delete(client.id);
  }

  handle(client, msg) {
    if (!msg || typeof msg !== 'object') return;
    switch (msg.t) {
      case 'hello':
        client.name = sanitizeName(msg.name, client.name);
        if (msg.scls !== undefined) client.scls = validSurvivorClass(msg.scls); // 메인 화면에서 고른 생존자 직업
        if (client.room) this.broadcastRoom(client.room);
        break;
      case 'create':
        if (msg.scls !== undefined) client.scls = validSurvivorClass(msg.scls);
        this.create(client, msg.name, msg.private);
        break;
      case 'rooms':
        // 방 목록 보기 시작(watch: true, 기본) / 그만 보기(watch: false)
        if (msg.watch === false) this.watchers.delete(client);
        else {
          this.watchers.add(client);
          client.send({ t: 'roomList', rooms: this.roomList() });
        }
        break;
      case 'setPrivate':
        this.setPrivate(client, msg.on);
        break;
      case 'setMap':
        this.setMap(client, msg.map);
        break;
      case 'join':
        if (msg.scls !== undefined) client.scls = validSurvivorClass(msg.scls);
        this.join(client, msg.code, msg.name);
        break;
      case 'leave':
        this.leaveRoom(client);
        client.send({ t: 'left' });
        break;
      case 'kick':
        this.kick(client, msg.id);
        break;
      case 'start':
        this.start(client);
        break;
      case 'training':
        this.startTraining(client, msg);
        break;
      case 'input':
        if (client.room?.game) client.room.game.handleInput(client.id, msg);
        break;
      case 'attack':
        if (client.room?.game) client.room.game.handleAttack(client.id, msg);
        break;
      case 'pickClass':
        this.pickClass(client, msg.cls);
        break;
      case 'trap':
        if (client.room?.game) client.room.game.handleTrap(client.id, msg);
        break;
      case 'jump':
        if (client.room?.game) client.room.game.handleJump(client.id);
        break;
      case 'wire':
        if (client.room?.game) client.room.game.handleWire(client.id, msg);
        break;
      case 'slide':
      case 'hide':
      case 'search':
      case 'item':
      case 'wires':
        if (client.room?.game) client.room.game.handleNormal(client.id, msg);
        break;
      case 'setMode':
        this.setMode(client, msg.mode);
        break;
      case 'skill':
        if (client.room?.game) client.room.game.handleSkill(client.id, msg);
        break;
      case 'rtc':
        this.relayRtc(client, msg);
        break;
      case 'mic':
        client.mic = msg.on === true;
        if (client.room) this.broadcastRoom(client.room);
        break;
      case 'ping':
        client.send({ t: 'pong', at: msg.at });
        break;
      default:
        break;
    }
  }

  /** 음성 채팅 연결(WebRTC) 신호를 같은 방 사람에게만 전달한다. 소리 자체는 서버를 거치지 않는다 */
  relayRtc(client, msg) {
    const room = client.room;
    if (!room || !msg.sig || typeof msg.sig !== 'object') return;
    const target = room.members.find((m) => m.id === msg.to);
    if (!target || target === client) return;
    target.send({ t: 'rtc', from: client.id, sig: msg.sig });
  }

  error(client, code, message) {
    client.send({ t: 'error', code, message });
  }

  create(client, name, isPrivate = false) {
    if (name !== undefined) client.name = sanitizeName(name, client.name);
    this.leaveRoom(client);
    let code;
    do code = randomCode(this.rand);
    while (this.rooms.has(code));
    // 새 방은 기본 공개(방 목록에 보임). 비공개 방은 목록에 안 나오고 코드로만 들어온다
    const room = { code, hostId: client.id, members: [client], state: 'lobby', private: isPrivate === true, map: 'random', mode: 'normal', game: null, timer: null, select: null };
    this.rooms.set(code, room);
    client.room = room;
    this.watchers.delete(client);
    this.broadcastRoom(room);
    return room;
  }

  join(client, code, name) {
    if (name !== undefined) client.name = sanitizeName(name, client.name);
    code = String(code ?? '').trim();
    if (!/^\d{4}$/.test(code)) return this.error(client, 'badCode', '참가 코드는 숫자 4자리예요.');
    const room = this.rooms.get(code);
    if (!room) return this.error(client, 'notFound', '그 코드의 방을 찾을 수 없어요.');
    if (room === client.room) return this.broadcastRoom(room);
    if (room.state !== 'lobby') return this.error(client, 'inGame', '이미 게임이 진행 중인 방이에요.');
    if (room.members.length >= RULES.MAX_PLAYERS)
      return this.error(client, 'full', `방이 가득 찼어요. (최대 ${RULES.MAX_PLAYERS}명)`);
    this.leaveRoom(client);
    room.members.push(client);
    client.room = room;
    this.watchers.delete(client);
    this.broadcastRoom(room);
  }

  /** 방장이 공개/비공개를 바꾼다 */
  setPrivate(client, on) {
    const room = client.room;
    if (!room) return;
    if (room.hostId !== client.id) return this.error(client, 'notHost', '방장만 공개 설정을 바꿀 수 있어요.');
    room.private = on === true;
    this.broadcastRoom(room);
  }

  /** 방장이 맵을 정한다: 'random'(판마다 무작위) 또는 맵 id */
  setMap(client, map) {
    const room = client.room;
    if (!room) return;
    if (room.hostId !== client.id) return this.error(client, 'notHost', '방장만 맵을 정할 수 있어요.');
    if (room.state !== 'lobby') return;
    if (map !== 'random' && !Object.hasOwn(MAP_THEMES, map)) return;
    room.map = map;
    this.broadcastRoom(room);
  }

  /** 방장이 게임 모드를 정한다: 'normal' 또는 'titan'(입체기동 이벤트, 전용 맵) */
  setMode(client, mode) {
    const room = client.room;
    if (!room) return;
    if (room.hostId !== client.id) return this.error(client, 'notHost', '방장만 모드를 정할 수 있어요.');
    if (room.state !== 'lobby' || !Object.hasOwn(GAME_MODES, mode)) return;
    room.mode = mode;
    this.broadcastRoom(room);
  }

  /** 방 목록: 대기 중인 공개 방만 (게임 중·비공개 방은 제외) */
  roomList() {
    const list = [];
    for (const room of this.rooms.values()) {
      if (room.private || room.state !== 'lobby') continue;
      const host = room.members.find((m) => m.id === room.hostId);
      list.push({ code: room.code, host: host?.name ?? '', count: room.members.length, max: RULES.MAX_PLAYERS, mode: room.mode || 'normal' });
    }
    return list;
  }

  /** 목록이 바뀌었으면 보고 있는 사람들에게 보낸다 */
  pushRoomList() {
    if (this.watchers.size === 0) {
      this.lastListJson = '';
      return;
    }
    const rooms = this.roomList();
    const json = JSON.stringify(rooms);
    if (json === this.lastListJson) return;
    this.lastListJson = json;
    for (const w of this.watchers) w.send({ t: 'roomList', rooms });
  }

  leaveRoom(client) {
    const room = client.room;
    if (!room) return;
    room.members = room.members.filter((m) => m !== client);
    client.room = null;
    if (room.game) room.game.removePlayer(client.id);
    if (room.select) {
      // 술래가 나가거나, 인원이 바뀌어 술래 수 규칙이 달라지면 대기실로
      if (room.select.hunterIds.includes(client.id)) this.cancelSelect(room, '술래가 나가서 대기실로 돌아왔어요.');
      else if (room.members.length < RULES.MIN_PLAYERS) this.cancelSelect(room, '인원이 부족해서 대기실로 돌아왔어요.');
      else if (huntersFor(room.select.mode, room.members.length) !== room.select.hunterIds.length)
        this.cancelSelect(room, '인원이 바뀌어 술래 수가 달라졌어요. 다시 시작해 주세요.');
    }
    if (room.members.length === 0) {
      this.closeRoom(room);
      return;
    }
    if (room.hostId === client.id) room.hostId = room.members[0].id;
    this.broadcastRoom(room);
  }

  kick(client, targetId) {
    const room = client.room;
    if (!room) return;
    if (room.hostId !== client.id) return this.error(client, 'notHost', '방장만 강퇴할 수 있어요.');
    if (room.state !== 'lobby') return this.error(client, 'inGame', '게임 중에는 강퇴할 수 없어요.');
    const target = room.members.find((m) => m.id === targetId);
    if (!target || target === client) return;
    this.leaveRoom(target);
    target.send({ t: 'kicked', code: room.code });
  }

  start(client) {
    const room = client.room;
    if (!room) return;
    if (room.hostId !== client.id) return this.error(client, 'notHost', '방장만 시작할 수 있어요.');
    if (room.state !== 'lobby') return;
    if (room.members.length < RULES.MIN_PLAYERS)
      return this.error(client, 'notEnough', `최소 ${RULES.MIN_PLAYERS}명이 있어야 시작할 수 있어요.`);

    // 1) 무작위로 술래를 정하고(6명 이상이면 2명), 술래가 직업을 고르는 동안 생존자는 대기
    const mode = room.mode === 'titan' ? 'titan' : 'normal';
    const count = huntersFor(mode, room.members.length);
    const pool = [...room.members];
    const hunters = [];
    while (hunters.length < count) hunters.push(pool.splice(Math.floor(this.rand() * pool.length), 1)[0]);
    room.state = 'selecting';
    // 맵: 방장이 정한 맵, '랜덤'이면 술래가 직업을 고르는 동안 무작위로 정해진다
    const themes = Object.keys(MAP_THEMES);
    const theme =
      mode === 'titan'
        ? 'titan'
        : room.map !== 'random' && MAP_THEMES[room.map]
          ? room.map
          : this.forceTheme ?? themes[Math.floor(this.rand() * themes.length)];
    room.select = { hunterIds: hunters.map((h) => h.id), picks: {}, timer: null, theme, mode };
    const msg = {
      t: 'classSelect',
      hunterIds: hunters.map((h) => h.id),
      hunterNames: hunters.map((h) => h.name),
      time: CLASS_PICK_TIME,
      classes: classesFor(mode),
      mode,
      map: mode === 'titan' ? TITAN_MAP : MAP_THEMES[theme],
    };
    for (const m of room.members) m.send(msg);
    this.broadcastRoom(room);
    if (this.autoTick) room.select.timer = setTimeout(() => this.selectTimeout(room), CLASS_PICK_TIME * 1000);
  }

  /** 술래가 직업을 골랐을 때. 술래가 모두 고르면 바로 시작 (같은 직업도 가능) */
  pickClass(client, cls) {
    const room = client.room;
    const sel = room?.select;
    if (!sel || !sel.hunterIds.includes(client.id) || sel.picks[client.id]) return;
    if (!classesFor(sel.mode).includes(cls)) return;
    sel.picks[client.id] = cls;
    // 다른 술래에게 알려 준다
    for (const id of sel.hunterIds) {
      if (id !== client.id) room.members.find((m) => m.id === id)?.send({ t: 'classPicked', id: client.id, name: client.name, cls });
    }
    if (sel.hunterIds.every((id) => sel.picks[id])) this.beginGame(room);
  }

  /** 15초 안에 고르지 않은 술래는 무작위 직업 */
  selectTimeout(room) {
    const sel = room.select;
    if (!sel) return;
    const list = classesFor(sel.mode);
    const auto = [];
    for (const id of sel.hunterIds) {
      if (sel.picks[id]) continue;
      sel.picks[id] = list[Math.floor(this.rand() * list.length)];
      auto.push(id);
    }
    this.beginGame(room, auto);
  }

  cancelSelect(room, message) {
    if (room.select?.timer) clearTimeout(room.select.timer);
    room.select = null;
    room.state = 'lobby';
    for (const m of room.members) m.send({ t: 'notice', message });
  }

  /** 2) 직업이 정해지면 게임 시작 */
  beginGame(room, autoPicked = []) {
    const sel = room.select;
    if (sel.timer) clearTimeout(sel.timer);
    room.select = null;
    const hunters = sel.hunterIds.map((id) => ({ id, cls: sel.picks[id] }));
    const roster = room.members.map((m) => ({ id: m.id, name: m.name, scls: m.scls }));
    room.state = 'playing';
    room.game = new Game(roster, {
      hunters,
      theme: sel.theme,
      mode: sel.mode,
      rand: this.rand,
      emit: (toId, msg) => {
        if (toId === null) for (const m of room.members) m.send(msg);
        else room.members.find((m) => m.id === toId)?.send(msg);
      },
    });
    for (const m of room.members) m.send({ ...room.game.startPayload(m.id), autoPicked: autoPicked.includes(m.id) });
    this.broadcastRoom(room);

    if (this.autoTick) {
      const dt = 1 / this.tickRate;
      room.timer = setInterval(() => this.step(room, dt), 1000 / this.tickRate);
    }
  }

  /**
   * 훈련장: 혼자 쓰는 비공개 방에서 바로 시작한다 (방 목록·코드 참가 불가, 대기실 없음).
   * msg: { role: 'hunter'|'survivor', cls: 술래 직업, scls: 생존자 직업, map: 맵 id 또는 'random' }
   * 훈련장 안에서 다시 보내면 같은 맵에서 새 직업으로 다시 시작한다 (map을 주면 그 맵으로)
   */
  startTraining(client, msg = {}) {
    const role = msg.role === ROLE.SURVIVOR ? ROLE.SURVIVOR : ROLE.HUNTER;
    const cls = Object.values(HUNTER_CLASS).includes(msg.cls) ? msg.cls : HUNTER_CLASS.MANIAC;
    if (msg.scls !== undefined) client.scls = validSurvivorClass(msg.scls);
    let room = client.room;
    if (!room?.training) {
      this.leaveRoom(client);
      this.watchers.delete(client);
      const code = `T${client.id}`; // 숫자 4자리가 아니므로 코드로 참가할 수 없다
      room = { code, hostId: client.id, members: [client], state: 'playing', private: true, training: null, map: 'random', game: null, timer: null, select: null };
      this.rooms.set(code, room);
      client.room = room;
    }
    const themes = Object.keys(MAP_THEMES);
    let theme = room.training?.theme;
    if (msg.map === 'random' || !theme) theme = this.forceTheme ?? themes[Math.floor(this.rand() * themes.length)];
    if (Object.hasOwn(MAP_THEMES, msg.map)) theme = msg.map;
    room.training = { role, cls, theme };
    this.beginTraining(room);
  }

  /** 훈련장 게임을 (다시) 만든다. restarted: 탈출해서 처음부터 다시 */
  beginTraining(room, restarted = false) {
    if (room.timer) clearInterval(room.timer);
    room.timer = null;
    const client = room.members[0];
    if (!client) return;
    room.game = new Game([{ id: client.id, name: client.name, scls: client.scls }], {
      training: { mode: room.training.role, cls: room.training.cls },
      theme: room.training.theme,
      rand: this.rand,
      emit: (toId, msg) => {
        if (toId === null || toId === client.id) client.send(msg);
      },
    });
    client.send({ ...room.game.startPayload(client.id), ...(restarted ? { restarted: true } : {}) });
    if (this.autoTick) {
      const dt = 1 / this.tickRate;
      room.timer = setInterval(() => this.step(room, dt), 1000 / this.tickRate);
    }
  }

  /** 게임 한 틱 진행 + 상태 전송. 테스트에서는 직접 호출한다. */
  step(room, dt) {
    const game = room.game;
    if (!game) return;
    game.tick(dt);
    for (const m of room.members) m.send(game.snapshotFor(m.id));
    if (room.training && game.restartTraining) this.beginTraining(room, true);
    else if (game.ended) this.endGame(room);
  }

  endGame(room) {
    if (room.timer) clearInterval(room.timer);
    room.timer = null;
    room.game = null;
    if (room.training) {
      // 훈련장은 대기실이 없다
      for (const m of room.members) m.room = null;
      return this.closeRoom(room);
    }
    room.state = 'lobby';
    if (room.members.length === 0) this.closeRoom(room);
    else this.broadcastRoom(room);
  }

  closeRoom(room) {
    if (room.select?.timer) clearTimeout(room.select.timer);
    room.select = null;
    if (room.timer) clearInterval(room.timer);
    room.timer = null;
    room.game = null;
    this.rooms.delete(room.code);
    this.pushRoomList();
  }

  broadcastRoom(room) {
    if (room.training) return; // 훈련장은 대기실 화면이 없다
    const msg = {
      t: 'room',
      code: room.code,
      hostId: room.hostId,
      state: room.state,
      private: room.private,
      map: room.map,
      maps: Object.values(MAP_THEMES),
      mode: room.mode || 'normal',
      modes: Object.values(GAME_MODES),
      titanMap: TITAN_MAP,
      maxPlayers: RULES.MAX_PLAYERS,
      minPlayers: RULES.MIN_PLAYERS,
      players: room.members.map((m) => ({ id: m.id, name: m.name, mic: m.mic === true, scls: m.scls })),
    };
    for (const m of room.members) m.send(msg);
    this.pushRoomList();
  }
}
