import { EngineError, applyAction, createGame, viewForPlayer } from './dist/engine/game.mjs';
import { buildRoleDeck, defaultOptionsForCount, normalizeOptions } from './dist/engine/roles.mjs';
import { buildMatchRecord } from './history-service.mjs';

export const roomLifetime = 24 * 60 * 60 * 1000;
// Unambiguous uppercase alphanumeric 6-char room code (easy to say aloud or share in WeChat)
const ROOM_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const roomCodePattern = /^[A-HJ-NP-Z2-9]{6}$/;
export const roomRoute = /^\/api\/rooms\/([A-Za-z0-9]{6})(?:\/(join|config|reorder|kick|leave|start|action|reset))?$/;

export class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function randomBytes(length) {
  return crypto.getRandomValues(new Uint8Array(length));
}

function randomToken(length = 24) {
  return btoa(String.fromCharCode(...randomBytes(length)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}

export function newRoomId() {
  const bytes = randomBytes(6);
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += ROOM_ALPHABET[bytes[i] % ROOM_ALPHABET.length];
  }
  return code;
}

export function normalizeRoomCode(raw) {
  return String(raw ?? '').trim().toUpperCase();
}

export async function readJson(contentType, stream) {
  if (!contentType?.startsWith('application/json')) {
    throw new RequestError(415, '请求格式无效。');
  }
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  if (!stream) throw new RequestError(400, '请求格式无效。');
  for await (const chunk of stream) {
    size += chunk.byteLength;
    if (size > 8192) throw new RequestError(413, '请求过大。');
    text += decoder.decode(chunk, { stream: true });
  }
  text += decoder.decode();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new RequestError(400, '请求格式无效。');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new RequestError(400, '请求格式无效。');
  }
  return data;
}

function seatMember(room, data, visitorHash = '') {
  const name = typeof data.name === 'string' ? data.name.trim() : '';
  if (!name || [...name].length > 16 || /[\p{C}]/u.test(name)) {
    throw new RequestError(400, '请填写 1–16 个字符的昵称。');
  }
  if (room.members.some(member => member.name === name)) {
    throw new RequestError(409, '这个昵称房间里已有人使用。');
  }
  const id = 'p' + (room.nextMemberSeq++);
  const player = { id, name, token: randomToken(24), visitorHash: visitorHash || '' };
  room.members.push(player);
  if (!room.customConfig) {
    room.options = defaultOptionsForCount(room.members.length);
  }
  room.revision += 1;
  room.touched = Date.now();
  return player;
}

function getOwnerId(room) {
  if (room.ownerId && room.members.some(m => m.id === room.ownerId)) {
    return room.ownerId;
  }
  return room.members[0]?.id ?? null;
}

function buildView(room, player, publicOrigin) {
  const count = Math.max(5, Math.min(10, room.members.length));
  const preview = buildRoleDeck(count, room.options);
  return {
    id: room.id,
    owner: getOwnerId(room),
    you: player.id,
    mode: room.mode,
    options: room.options,
    customConfig: Boolean(room.customConfig),
    configValid: !preview.error,
    configError: preview.error || null,
    members: room.members.map(({ id, name }, index) => ({ id, name, seat: index + 1 })),
    revision: room.revision,
    publicOrigin,
    state: room.game ? viewForPlayer(room.game, player.id) : null,
  };
}

export function createRoom(id, data, publicOrigin, visitorHash = '') {
  const mode = data?.mode === 'dealer' ? 'dealer' : 'full';
  const room = {
    id,
    members: [],
    ownerId: null,
    nextMemberSeq: 1,
    mode,
    options: defaultOptionsForCount(5),
    customConfig: false,
    revision: 0,
    game: null,
    touched: Date.now(),
  };
  const member = seatMember(room, data, visitorHash);
  room.ownerId = member.id;
  return {
    room,
    body: { token: member.token, room: buildView(room, member, publicOrigin) },
    statsEvents: [{ type: 'room_created', visitorHash }],
  };
}

export function roomRequest(room, { method, endpoint, data, authorization, since, publicOrigin, visitorHash = '' }) {
  if (!room || Date.now() - room.touched >= roomLifetime) {
    throw new RequestError(404, '房间不存在或已过期。');
  }

  if (method === 'POST' && endpoint === 'join') {
    // Allow reconnecting with an existing seat token even if game already started
    if (authorization) {
      const existing = room.members.find(entry => authorization === 'Bearer ' + entry.token);
      if (existing) {
        return { status: 200, body: { token: existing.token, room: buildView(room, existing, publicOrigin) } };
      }
    }
    if (room.game) throw new RequestError(409, '对局已经开始，无法加入新玩家。');
    if (room.members.length >= 10) throw new RequestError(409, '房间已满（最多 10 人）。');
    const member = seatMember(room, data, visitorHash);
    return {
      status: 201,
      body: { token: member.token, room: buildView(room, member, publicOrigin) },
      statsEvents: [{ type: 'room_joined', visitorHash }],
    };
  }

  const member = room.members.find(entry => authorization === 'Bearer ' + entry.token);
  if (!member) throw new RequestError(401, '此设备尚未加入房间，请重新输入昵称加入。');

  if (method === 'GET' && !endpoint) {
    const unchanged = since === String(room.revision);
    return {
      status: 200,
      body: unchanged ? { revision: room.revision } : { room: buildView(room, member, publicOrigin) },
    };
  }

  if (method !== 'POST') throw new RequestError(405, '请求方式无效。');

  const isOwner = getOwnerId(room) === member.id;

  if (endpoint === 'leave') {
    if (room.game) throw new RequestError(409, '对局进行中无法退出房间。');
    room.members = room.members.filter(entry => entry.id !== member.id);
    if (room.ownerId === member.id) {
      room.ownerId = room.members[0]?.id ?? null;
    }
    if (!room.customConfig && room.members.length > 0) {
      room.options = defaultOptionsForCount(room.members.length);
    }
    room.revision += 1;
    room.touched = Date.now();
    return { status: 200, body: { left: true } };
  }

  const statsEvents = [];
  let matchRecord = null;

  if (endpoint === 'config') {
    if (!isOwner) throw new RequestError(403, '只有房主可以修改房间配置。');
    if (room.game) throw new RequestError(409, '对局已开始，无法修改配置。');
    if (data.mode !== undefined) {
      if (!['full', 'dealer'].includes(data.mode)) throw new RequestError(400, '无效的游戏模式。');
      room.mode = data.mode;
    }
    if (data.useRecommended) {
      room.customConfig = false;
      room.options = defaultOptionsForCount(room.members.length);
    } else if (data.options && typeof data.options === 'object') {
      room.customConfig = true;
      room.options = normalizeOptions({ ...room.options, ...data.options }, room.members.length);
    }
  } else if (endpoint === 'reorder') {
    if (!isOwner) throw new RequestError(403, '只有房主可以调整座位顺序。');
    if (room.game) throw new RequestError(409, '对局已开始，无法调整座位。');
    const idx = room.members.findIndex(m => m.id === data.memberId);
    const delta = data.direction === 'up' ? -1 : data.direction === 'down' ? 1 : 0;
    if (idx < 0 || !delta) throw new RequestError(400, '无效的座位调整请求。');
    const target = idx + delta;
    if (target < 0 || target >= room.members.length) {
      return { status: 200, body: { room: buildView(room, member, publicOrigin) } };
    }
    // Keep owner at seat 1? No — owner is members[0], so preserve owner identity separately if moved,
    // OR keep owner fixed at index 0? Better: track ownerId explicitly? Wait: keeping seat 1 flexible is great!
    // Wait: if we swap index 0, who is owner? Let's keep owner as the first player who created the room:
    // Actually swapping seats shouldn't transfer host accidentally! Let's check: members[0] is host unless we store ownerId.
    // Wait: in face-to-face Avalon, host sits wherever they sit, so let's keep host fixed OR prevent moving index 0?
    // Even better: only allow reordering non-host or track ownerId! Let's check if room.ownerId is cleaner:
    // Wait: if we simply swap seats and keep host = members[0], moving seat 1 down would pass host.
    // Let's prevent host handoff surprise by swapping safely using ownerId! Wait — let's keep room.ownerId!
    const currentOwnerId = room.ownerId || room.members[0].id;
    room.ownerId = currentOwnerId;
    [room.members[idx], room.members[target]] = [room.members[target], room.members[idx]];
  } else if (endpoint === 'kick') {
    if (!isOwner) throw new RequestError(403, '只有房主可以移除玩家。');
    if (room.game) throw new RequestError(409, '对局已开始，无法移除玩家。');
    if (data.memberId === member.id) throw new RequestError(400, '不能移除自己。');
    const before = room.members.length;
    room.members = room.members.filter(m => m.id !== data.memberId);
    if (room.members.length === before) throw new RequestError(404, '未找到该玩家。');
    if (!room.customConfig) room.options = defaultOptionsForCount(room.members.length);
  } else if (endpoint === 'start') {
    if (!isOwner) throw new RequestError(403, '只有房主可以开始游戏。');
    if (room.game) throw new RequestError(409, '对局已经开始。');
    if (room.members.length < 5 || room.members.length > 10) {
      throw new RequestError(409, '阿瓦隆需要 5 至 10 名玩家到齐后才能开局。');
    }
    try {
      room.game = createGame({
        players: room.members.map(({ id, name }) => ({ id, name })),
        options: room.options,
        mode: room.mode,
        ownerId: room.ownerId || room.members[0].id,
      });
      statsEvents.push({
        type: 'game_started',
        mode: room.mode,
        playerCount: room.members.length,
        visitorHashes: room.members.map(m => m.visitorHash).filter(Boolean),
      });
    } catch (error) {
      if (error instanceof EngineError) throw new RequestError(error.status, error.message);
      throw error;
    }
  } else if (endpoint === 'action') {
    if (!room.game) throw new RequestError(409, '当前没有进行中的对局。');
    const wasGameOver = room.game.phase === 'gameover';
    try {
      room.game = applyAction(room.game, member.id, data.action);
      if (!wasGameOver && room.game.phase === 'gameover') {
        statsEvents.push({
          type: 'game_finished',
          winner: room.game.winner,
        });
        matchRecord = buildMatchRecord(room);
      }
    } catch (error) {
      if (error instanceof EngineError) throw new RequestError(error.status, error.message);
      throw error;
    }
  } else if (endpoint === 'reset') {
    if (!isOwner) throw new RequestError(403, '只有房主可以返回大厅开启新一局。');
    room.game = null;
  } else {
    throw new RequestError(405, '请求方式无效。');
  }

  room.revision += 1;
  room.touched = Date.now();
  return { status: 200, body: { room: buildView(room, member, publicOrigin) }, statsEvents, matchRecord };
}
