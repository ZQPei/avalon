// 桌游小馆（Board & Brew）全站统一会员与积分商城后端服务（SQLite Durable Object）

const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000; // 90 天
const PBKDF2_ITERATIONS = 100000;
const USERNAME_RE = /^[a-z0-9_]{3,16}$/;
const VALID_GAME_RE = /^[a-z0-9-]{1,32}$/;

export const SHOP_CATALOG = [
  // ---- 头像边框 (frames) ----
  { id: 'frame_none',     type: 'frame',  name: '简约素框',   price: 0,    tier: 'free',      desc: '干净利落的默认头像边框。' },
  { id: 'frame_leaf',     type: 'frame',  name: '常磐翠叶',   price: 60,   tier: 'common',    desc: '清新森林绿双环，桌游小馆的入门纪念框。' },
  { id: 'frame_amber',    type: 'frame',  name: '暖木琥珀',   price: 120,  tier: 'common',    desc: '胡桃木与琥珀金温润描边，古典桌游质感。' },
  { id: 'frame_ocean',    type: 'frame',  name: '华蓝水韵',   price: 180,  tier: 'uncommon',  desc: '蔚蓝波光渐变边框，如海风般清澈舒爽。' },
  { id: 'frame_flame',    type: 'frame',  name: '红莲烈焰',   price: 280,  tier: 'uncommon',  desc: '赤红与炽橙熔岩光环，自带温暖微光呼吸。' },
  { id: 'frame_thunder',  type: 'frame',  name: '枯叶雷鸣',   price: 360,  tier: 'rare',      desc: '金黄电光双层脉冲边框，锐利夺目。' },
  { id: 'frame_nebula',   type: 'frame',  name: '星渊紫霭',   price: 500,  tier: 'rare',      desc: '深紫与星青流动渐变框，神秘优雅。' },
  { id: 'frame_champion', type: 'frame',  name: '关都冠军',   price: 800,  tier: 'epic',      desc: '尊贵黑金宝石光环与冠军皇冠徽记。' },
  { id: 'frame_prism',    type: 'frame',  name: '大师霓虹',   price: 1200, tier: 'epic',      desc: '七彩棱镜旋转流光边框，全场瞩目焦点。' },
  { id: 'frame_mythic',   type: 'frame',  name: '传说幻彩',   price: 1800, tier: 'legendary', desc: '顶级鎏金星芒动态光环，馆内最高荣誉象征。' },

  // ---- 精选头像 (avatars) ----
  { id: 'avatar_dice',      type: 'avatar', name: '桌游骰子', price: 0,   tier: 'free',      icon: '🎲', desc: '默认桌游人专属头像。' },
  { id: 'avatar_chess',     type: 'avatar', name: '策略棋手', price: 0,   tier: 'free',      icon: '♟️', desc: '沉着冷静的谋略派头像。' },
  { id: 'avatar_pikachu',   type: 'avatar', name: '雷电伙伴', price: 80,  tier: 'common',    icon: '⚡', desc: '元气满满的十万伏特搭档。' },
  { id: 'avatar_charizard', type: 'avatar', name: '烈焰龙魂', price: 150, tier: 'uncommon',  icon: '🔥', desc: '炽热霸气的喷火龙徽记。' },
  { id: 'avatar_blastoise', type: 'avatar', name: '碧海重炮', price: 150, tier: 'uncommon',  icon: '🌊', desc: '稳健坚实的碧海之盾。' },
  { id: 'avatar_venusaur',  type: 'avatar', name: '翠叶花灵', price: 150, tier: 'uncommon',  icon: '🌿', desc: '生机盎然的森林守护者。' },
  { id: 'avatar_gengar',    type: 'avatar', name: '暗影戏法', price: 220, tier: 'rare',      icon: '👻', desc: '神出鬼没的战术奇兵。' },
  { id: 'avatar_dragonite', type: 'avatar', name: '快龙信使', price: 350, tier: 'rare',      icon: '🐉', desc: '翱翔关都天际的精英龙系。' },
  { id: 'avatar_crown',     type: 'avatar', name: '黄金王冠', price: 600, tier: 'epic',      icon: '👑', desc: '百战不殆的王者象征。' },
  { id: 'avatar_mewtwo',    type: 'avatar', name: '超梦幻影', price: 900, tier: 'legendary', icon: '✨', desc: '传说级念力大师限定头像。' },

  // ---- 专属称号 (titles) ----
  { id: 'title_guest',      type: 'title', name: '小馆常客',   price: 0,    tier: 'free',      desc: '桌游小馆注册会员默认称号。' },
  { id: 'title_rookie',     type: 'title', name: '策略新星',   price: 100,  tier: 'common',    desc: '初露锋芒的桌游新秀。' },
  { id: 'title_collector',  type: 'title', name: '桌游收藏家', price: 240,  tier: 'uncommon',  desc: '涉猎多款精品桌游的资深玩家。' },
  { id: 'title_elite',      type: 'title', name: '四天王劲敌', price: 450,  tier: 'rare',      desc: '能在高压对局中稳健翻盘的强者。' },
  { id: 'title_master',     type: 'title', name: '关都大师',   price: 900,  tier: 'epic',      desc: '令冠军赤红都敬畏三分的大师。' },
  { id: 'title_legend',     type: 'title', name: '传奇馆主',   price: 1500, tier: 'legendary', desc: '桌游小馆殿堂级传奇人物。' },
];

const CATALOG_MAP = new Map(SHOP_CATALOG.map(item => [item.id, item]));
const FREE_ITEMS = SHOP_CATALOG.filter(i => i.price === 0).map(i => i.id);

function toHex(buf) {
  return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
}

function randomHex(byteLen = 16) {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return toHex(bytes);
}

async function hashPassword(password, saltHex) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(saltHex), iterations: PBKDF2_ITERATIONS },
    key,
    256,
  );
  return toHex(bits);
}

function constantTimeEq(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function ensureMemberTables(sql) {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS members (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      nickname TEXT NOT NULL,
      pw_salt TEXT NOT NULL,
      pw_hash TEXT NOT NULL,
      points INTEGER NOT NULL DEFAULT 0,
      total_earned INTEGER NOT NULL DEFAULT 0,
      equipped_frame TEXT NOT NULL DEFAULT 'frame_none',
      equipped_avatar TEXT NOT NULL DEFAULT 'avatar_dice',
      equipped_title TEXT NOT NULL DEFAULT 'title_guest',
      owned_items TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      last_earn_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      member_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_member ON sessions (member_id);
    CREATE TABLE IF NOT EXISTS point_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id TEXT NOT NULL,
      delta INTEGER NOT NULL,
      balance INTEGER NOT NULL,
      source TEXT NOT NULL,
      reason TEXT NOT NULL,
      match_key TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ledger_member ON point_ledger (member_id, id DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_ledger_match ON point_ledger (member_id, match_key) WHERE match_key IS NOT NULL;
  `);
}

function serializeMember(row) {
  let owned = FREE_ITEMS;
  try {
    const parsed = JSON.parse(row.owned_items);
    if (Array.isArray(parsed)) owned = [...new Set([...FREE_ITEMS, ...parsed.filter(id => CATALOG_MAP.has(id))])];
  } catch {}
  return {
    id: row.id,
    username: row.username,
    nickname: row.nickname,
    points: Number(row.points) || 0,
    totalEarned: Number(row.total_earned) || 0,
    equippedFrame: CATALOG_MAP.has(row.equipped_frame) ? row.equipped_frame : 'frame_none',
    equippedAvatar: CATALOG_MAP.has(row.equipped_avatar) ? row.equipped_avatar : 'avatar_dice',
    equippedTitle: CATALOG_MAP.has(row.equipped_title) ? row.equipped_title : 'title_guest',
    ownedItems: owned,
    createdAt: Number(row.created_at) || 0,
  };
}

function getLedger(sql, memberId, limit = 25) {
  const rows = [...sql.exec(
    `SELECT id, delta, balance, source, reason, created_at FROM point_ledger WHERE member_id = ? ORDER BY id DESC LIMIT ?`,
    memberId,
    limit,
  )];
  return rows.map(r => ({
    id: Number(r.id),
    delta: Number(r.delta),
    balance: Number(r.balance),
    source: r.source,
    reason: r.reason,
    createdAt: Number(r.created_at),
  }));
}

function extractBearer(request) {
  const auth = request.headers.get('Authorization') || '';
  const m = /^Bearer\s+([a-f0-9]{32,128})$/i.exec(auth.trim());
  return m ? m[1] : '';
}

function getAuthedMember(sql, request) {
  const token = extractBearer(request);
  if (!token) return null;
  const now = Date.now();
  const sess = [...sql.exec(`SELECT member_id, expires_at FROM sessions WHERE token = ?`, token)][0];
  if (!sess) return null;
  if (Number(sess.expires_at) < now) {
    sql.exec(`DELETE FROM sessions WHERE token = ?`, token);
    return null;
  }
  const member = [...sql.exec(`SELECT * FROM members WHERE id = ?`, sess.member_id)][0];
  if (!member) return null;
  return { token, member };
}

function cleanNickname(raw, fallback) {
  const s = String(raw || '').trim().replace(/\s+/g, ' ').slice(0, 14);
  return s.length >= 1 ? s : fallback;
}

function createSession(sql, memberId) {
  const now = Date.now();
  const token = randomHex(32);
  sql.exec(
    `INSERT INTO sessions (token, member_id, created_at, expires_at) VALUES (?, ?, ?, ?)`,
    token, memberId, now, now + SESSION_TTL_MS,
  );
  // Keep at most 10 active sessions per member
  sql.exec(
    `DELETE FROM sessions WHERE member_id = ? AND token NOT IN (SELECT token FROM sessions WHERE member_id = ? ORDER BY created_at DESC LIMIT 10)`,
    memberId, memberId,
  );
  return token;
}

function appendLedger(sql, memberId, delta, balance, source, reason, matchKey = null) {
  sql.exec(
    `INSERT INTO point_ledger (member_id, delta, balance, source, reason, match_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    memberId, delta, balance, source, reason, matchKey, Date.now(),
  );
}

export async function handleMemberRequest(sql, request, url) {
  ensureMemberTables(sql);
  const { method } = request;
  const path = url.pathname;

  if (method === 'GET' && path === '/api/member/catalog') {
    return { status: 200, body: { catalog: SHOP_CATALOG } };
  }

  if (method === 'POST' && path === '/api/member/register') {
    let data = {};
    try { data = await request.json(); } catch { return { status: 400, body: { error: '请求格式不正确。' } }; }
    const username = String(data.username || '').trim().toLowerCase();
    const password = String(data.password || '');
    if (!USERNAME_RE.test(username)) {
      return { status: 400, body: { error: '用户名需为 3–16 位英文字母、数字或下划线。' } };
    }
    if (password.length < 6 || password.length > 64) {
      return { status: 400, body: { error: '密码长度需在 6–64 位之间。' } };
    }
    const existing = [...sql.exec(`SELECT id FROM members WHERE username = ?`, username)][0];
    if (existing) {
      return { status: 409, body: { error: '该用户名已被注册，请换一个或直接登录。' } };
    }

    const nickname = cleanNickname(data.nickname, username);
    const salt = randomHex(16);
    const pwHash = await hashPassword(password, salt);
    const now = Date.now();
    const id = 'u_' + now.toString(36) + '_' + randomHex(4);

    // Welcome bonus (20 pts) + optional one-time guest points migration (capped at 150 pts)
    const welcomeBonus = 20;
    const guestCarry = Math.max(0, Math.min(150, Math.floor(Number(data.guestPoints) || 0)));
    const initialPoints = welcomeBonus + guestCarry;

    sql.exec(
      `INSERT INTO members (id, username, nickname, pw_salt, pw_hash, points, total_earned, equipped_frame, equipped_avatar, equipped_title, owned_items, created_at, updated_at, last_earn_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'frame_none', 'avatar_dice', 'title_guest', ?, ?, ?, 0)`,
      id, username, nickname, salt, pwHash, initialPoints, initialPoints, JSON.stringify(FREE_ITEMS), now, now,
    );
    appendLedger(sql, id, welcomeBonus, welcomeBonus, 'hub', '欢迎注册桌游小馆会员');
    if (guestCarry > 0) {
      appendLedger(sql, id, guestCarry, initialPoints, 'migrate', '游客本地积分继承入账');
    }

    const token = createSession(sql, id);
    const row = [...sql.exec(`SELECT * FROM members WHERE id = ?`, id)][0];
    return {
      status: 201,
      body: {
        token,
        member: serializeMember(row),
        ledger: getLedger(sql, id),
        catalog: SHOP_CATALOG,
      },
    };
  }

  if (method === 'POST' && path === '/api/member/login') {
    let data = {};
    try { data = await request.json(); } catch { return { status: 400, body: { error: '请求格式不正确。' } }; }
    const username = String(data.username || '').trim().toLowerCase();
    const password = String(data.password || '');
    if (!username || !password) {
      return { status: 400, body: { error: '请输入用户名和密码。' } };
    }
    const row = [...sql.exec(`SELECT * FROM members WHERE username = ?`, username)][0];
    if (!row) {
      return { status: 401, body: { error: '用户名或密码不正确。' } };
    }
    const candidate = await hashPassword(password, row.pw_salt);
    if (!constantTimeEq(candidate, row.pw_hash)) {
      return { status: 401, body: { error: '用户名或密码不正确。' } };
    }
    const token = createSession(sql, row.id);
    return {
      status: 200,
      body: {
        token,
        member: serializeMember(row),
        ledger: getLedger(sql, row.id),
        catalog: SHOP_CATALOG,
      },
    };
  }

  if (method === 'POST' && path === '/api/member/logout') {
    const token = extractBearer(request);
    if (token) sql.exec(`DELETE FROM sessions WHERE token = ?`, token);
    return { status: 200, body: { ok: true } };
  }

  const authed = getAuthedMember(sql, request);
  if (!authed) {
    return { status: 401, body: { error: '登录已过期或尚未登录，请重新登录会员账号。' } };
  }
  const { member: row } = authed;

  if (method === 'GET' && path === '/api/member/me') {
    return {
      status: 200,
      body: {
        member: serializeMember(row),
        ledger: getLedger(sql, row.id),
        catalog: SHOP_CATALOG,
      },
    };
  }

  if (method === 'POST' && path === '/api/member/profile') {
    let data = {};
    try { data = await request.json(); } catch { return { status: 400, body: { error: '请求格式不正确。' } }; }
    const nickname = cleanNickname(data.nickname, '');
    if (!nickname) {
      return { status: 400, body: { error: '昵称不能为空。' } };
    }
    sql.exec(`UPDATE members SET nickname = ?, updated_at = ? WHERE id = ?`, nickname, Date.now(), row.id);
    const updated = [...sql.exec(`SELECT * FROM members WHERE id = ?`, row.id)][0];
    return { status: 200, body: { member: serializeMember(updated) } };
  }

  if (method === 'POST' && path === '/api/member/buy') {
    let data = {};
    try { data = await request.json(); } catch { return { status: 400, body: { error: '请求格式不正确。' } }; }
    const item = CATALOG_MAP.get(String(data.itemId || ''));
    if (!item) return { status: 404, body: { error: '商品不存在。' } };
    const current = serializeMember(row);
    if (current.ownedItems.includes(item.id)) {
      return { status: 400, body: { error: '你已经拥有该装扮了。' } };
    }
    if (current.points < item.price) {
      return { status: 400, body: { error: `积分不足，还差 ${item.price - current.points} 积分。` } };
    }

    const nextPoints = current.points - item.price;
    const nextOwned = [...current.ownedItems, item.id];
    const equipCol = item.type === 'frame' ? 'equipped_frame' : item.type === 'avatar' ? 'equipped_avatar' : 'equipped_title';
    sql.exec(
      `UPDATE members SET points = ?, owned_items = ?, ${equipCol} = ?, updated_at = ? WHERE id = ?`,
      nextPoints, JSON.stringify(nextOwned), item.id, Date.now(), row.id,
    );
    const typeLabel = item.type === 'frame' ? '头像框' : item.type === 'avatar' ? '头像' : '称号';
    appendLedger(sql, row.id, -item.price, nextPoints, 'shop', `兑换${typeLabel}「${item.name}」`);

    const updated = [...sql.exec(`SELECT * FROM members WHERE id = ?`, row.id)][0];
    return {
      status: 200,
      body: {
        member: serializeMember(updated),
        ledger: getLedger(sql, row.id),
      },
    };
  }

  if (method === 'POST' && path === '/api/member/equip') {
    let data = {};
    try { data = await request.json(); } catch { return { status: 400, body: { error: '请求格式不正确。' } }; }
    const item = CATALOG_MAP.get(String(data.itemId || ''));
    if (!item) return { status: 404, body: { error: '装扮不存在。' } };
    const current = serializeMember(row);
    if (!current.ownedItems.includes(item.id)) {
      return { status: 403, body: { error: '尚未解锁该装扮，请先用积分兑换。' } };
    }
    const equipCol = item.type === 'frame' ? 'equipped_frame' : item.type === 'avatar' ? 'equipped_avatar' : 'equipped_title';
    sql.exec(`UPDATE members SET ${equipCol} = ?, updated_at = ? WHERE id = ?`, item.id, Date.now(), row.id);
    const updated = [...sql.exec(`SELECT * FROM members WHERE id = ?`, row.id)][0];
    return { status: 200, body: { member: serializeMember(updated) } };
  }

  if (method === 'POST' && path === '/api/member/earn') {
    let data = {};
    try { data = await request.json(); } catch { return { status: 400, body: { error: '请求格式不正确。' } }; }
    const game = String(data.game || '').trim().toLowerCase();
    if (!VALID_GAME_RE.test(game)) {
      return { status: 400, body: { error: '无效的游戏来源。' } };
    }
    const amount = Math.floor(Number(data.amount) || 0);
    if (amount <= 0 || amount > 350) {
      return { status: 400, body: { error: '积分变动数值无效。' } };
    }
    const reason = String(data.reason || '对局胜利奖励').trim().slice(0, 60);
    const matchKey = data.matchId ? `${game}:${String(data.matchId).slice(0, 64)}` : null;

    if (matchKey) {
      const dup = [...sql.exec(`SELECT id FROM point_ledger WHERE member_id = ? AND match_key = ?`, row.id, matchKey)][0];
      if (dup) {
        return { status: 200, body: { earned: 0, duplicate: true, member: serializeMember(row) } };
      }
    }

    const now = Date.now();
    // Basic anti-spam throttle (minimum 4s between awards)
    if (now - Number(row.last_earn_at || 0) < 4000) {
      return { status: 429, body: { error: '积分结算过于频繁，请稍后再试。' } };
    }

    const nextPoints = Number(row.points) + amount;
    const nextTotal = Number(row.total_earned) + amount;
    sql.exec(
      `UPDATE members SET points = ?, total_earned = ?, last_earn_at = ?, updated_at = ? WHERE id = ?`,
      nextPoints, nextTotal, now, now, row.id,
    );
    appendLedger(sql, row.id, amount, nextPoints, game, reason, matchKey);
    const updated = [...sql.exec(`SELECT * FROM members WHERE id = ?`, row.id)][0];
    return {
      status: 200,
      body: {
        earned: amount,
        member: serializeMember(updated),
      },
    };
  }

  return { status: 404, body: { error: '没有找到该会员接口。' } };
}
