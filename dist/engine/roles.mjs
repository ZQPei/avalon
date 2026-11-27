export const ROLES = {
  merlin: {
    id: 'merlin',
    name: '梅林',
    en: 'Merlin',
    team: 'good',
    special: true,
    short: '知晓多数红方，需隐藏身份防刺杀',
    desc: '蓝方核心。你能看见除莫德雷德外的所有红方玩家（包含奥伯伦）。蓝方率先完成 3 次任务后，若被刺客识破身份则红方反杀获胜。',
  },
  percival: {
    id: 'percival',
    name: '派西维尔',
    en: 'Percival',
    team: 'good',
    special: true,
    short: '看见梅林与莫甘娜，保护真梅林',
    desc: '蓝方守护者。开局你会看见梅林与莫甘娜（两人显示为相同线索），需要通过发言与投票辨别真假梅林并掩护真梅林。',
  },
  servant: {
    id: 'servant',
    name: '亚瑟的忠臣',
    en: 'Loyal Servant',
    team: 'good',
    special: false,
    short: '无特殊视野，靠推理投出正义之票',
    desc: '蓝方普通成员。没有开局视野，但你是蓝方的基石，通过观察组队、公投与任务结果找出潜伏的红方。',
  },
  assassin: {
    id: 'assassin',
    name: '刺客',
    en: 'Assassin',
    team: 'evil',
    special: true,
    short: '蓝方 3 胜后负责指认并刺杀梅林',
    desc: '红方利刃。与除奥伯伦外的红方同伙互认。即使蓝方完成 3 次任务，你仍有最后一次机会指认梅林实现翻盘。',
  },
  morgana: {
    id: 'morgana',
    name: '莫甘娜',
    en: 'Morgana',
    team: 'evil',
    special: true,
    short: '伪装成梅林迷惑派西维尔',
    desc: '红方幻术师。在派西维尔的视野中，你与梅林无法区分。善用伪装争夺派西维尔的信任，搅乱蓝方视线。',
  },
  mordred: {
    id: 'mordred',
    name: '莫德雷德',
    en: 'Mordred',
    team: 'evil',
    special: true,
    short: '对梅林隐身，深潜的红方首领',
    desc: '红方统帅。梅林的视野无法看见你！你与除奥伯伦外的红方同伙互认，极易取得梅林与好人的信任。',
  },
  oberon: {
    id: 'oberon',
    name: '奥伯伦',
    en: 'Oberon',
    team: 'evil',
    special: true,
    short: '孤狼红方，与红方互不相认但梅林可见',
    desc: '红方孤狼。你看不见其他红方，其他红方也看不见你，但梅林可以看见你。你依然属于红方阵营，可投出任务失败票。',
  },
  minion: {
    id: 'minion',
    name: '莫德雷德的爪牙',
    en: 'Minion of Mordred',
    team: 'evil',
    special: false,
    short: '与除奥伯伦外的红方互认',
    desc: '红方普通成员。开局与除奥伯伦外的红方同伙互相知晓身份，配合队友破坏任务或找出梅林。',
  },
};

export const OPTIONAL_ROLES = ['percival', 'morgana', 'mordred', 'oberon'];

// Official Avalon player count table (5-10 players)
export const BOARD_CONFIGS = {
  5:  { good: 3, evil: 2, quests: [2, 3, 2, 3, 3], twoFailsOnFourth: false },
  6:  { good: 4, evil: 2, quests: [2, 3, 4, 3, 4], twoFailsOnFourth: false },
  7:  { good: 4, evil: 3, quests: [2, 3, 3, 4, 4], twoFailsOnFourth: true  },
  8:  { good: 5, evil: 3, quests: [3, 4, 4, 5, 5], twoFailsOnFourth: true  },
  9:  { good: 6, evil: 3, quests: [3, 4, 4, 5, 5], twoFailsOnFourth: true  },
  10: { good: 6, evil: 4, quests: [3, 4, 4, 5, 5], twoFailsOnFourth: true  },
};

export const RECOMMENDED_OPTIONS = {
  5:  { percival: true, morgana: true, mordred: false, oberon: false, ladyOfTheLake: false },
  6:  { percival: true, morgana: true, mordred: false, oberon: false, ladyOfTheLake: false },
  7:  { percival: true, morgana: true, mordred: false, oberon: true,  ladyOfTheLake: false },
  8:  { percival: true, morgana: true, mordred: false, oberon: false, ladyOfTheLake: true  },
  9:  { percival: true, morgana: true, mordred: true,  oberon: false, ladyOfTheLake: true  },
  10: { percival: true, morgana: true, mordred: true,  oberon: true,  ladyOfTheLake: true  },
};

export function defaultOptionsForCount(count) {
  const clamped = Math.max(5, Math.min(10, Number(count) || 5));
  return { ...RECOMMENDED_OPTIONS[clamped] };
}

export function normalizeOptions(input = {}, count = 5) {
  const base = defaultOptionsForCount(count);
  return {
    percival: input.percival === undefined ? base.percival : Boolean(input.percival),
    morgana: input.morgana === undefined ? base.morgana : Boolean(input.morgana),
    mordred: input.mordred === undefined ? base.mordred : Boolean(input.mordred),
    oberon: input.oberon === undefined ? base.oberon : Boolean(input.oberon),
    ladyOfTheLake: input.ladyOfTheLake === undefined ? base.ladyOfTheLake : Boolean(input.ladyOfTheLake),
  };
}

/**
 * Build and validate the exact role deck for a given player count (5-10) and role options.
 * Always includes Merlin and Assassin in standard Avalon; fills remaining slots with
 * Loyal Servants (good) and Minions (evil).
 */
export function buildRoleDeck(playerCount, rawOptions = {}) {
  const board = BOARD_CONFIGS[playerCount];
  if (!board) {
    return { error: '阿瓦隆需要 5 至 10 名玩家。' };
  }
  const options = normalizeOptions(rawOptions, playerCount);

  const goodRoles = ['merlin'];
  if (options.percival) goodRoles.push('percival');
  if (goodRoles.length > board.good) {
    return { error: '蓝方特殊角色数量超过当前人数上限。' };
  }
  while (goodRoles.length < board.good) goodRoles.push('servant');

  const evilRoles = ['assassin'];
  if (options.morgana) evilRoles.push('morgana');
  if (options.mordred) evilRoles.push('mordred');
  if (options.oberon) evilRoles.push('oberon');
  if (evilRoles.length > board.evil) {
    return {
      error: `${playerCount} 人局红方共 ${board.evil} 人（刺客必选），最多再选 ${board.evil - 1} 个红方特殊角色。`,
    };
  }
  while (evilRoles.length < board.evil) evilRoles.push('minion');

  return {
    deck: [...goodRoles, ...evilRoles],
    goodRoles,
    evilRoles,
    board,
    options,
  };
}

/**
 * Compute what a given player sees at the start of the game (strictly following official Avalon rules).
 * Returns { known: Array<{ id, name, seat, tag, tone }>, hints: string[] }
 */
export function computeVision(viewer, players, activeRoles) {
  const roleSet = new Set(activeRoles);
  const known = [];
  const hints = [];

  if (viewer.role === 'merlin') {
    for (const p of players) {
      if (p.id === viewer.id) continue;
      if (p.team === 'evil' && p.role !== 'mordred') {
        known.push({ id: p.id, name: p.name, seat: p.seat, tag: '红方阵营', tone: 'evil' });
      }
    }
    if (roleSet.has('mordred')) {
      hints.push('本局包含「莫德雷德」，他对你隐身，不会出现在你的视野中。');
    }
    if (roleSet.has('oberon')) {
      hints.push('本局包含「奥伯伦」，他已显示在你的红方视野中（但其他红方看不见他）。');
    }
  } else if (viewer.role === 'percival') {
    const hasMorgana = roleSet.has('morgana');
    for (const p of players) {
      if (p.id === viewer.id) continue;
      if (p.role === 'merlin' || p.role === 'morgana') {
        known.push({
          id: p.id,
          name: p.name,
          seat: p.seat,
          tag: hasMorgana ? '梅林 / 莫甘娜' : '梅林',
          tone: 'mystery',
        });
      }
    }
    if (hasMorgana) {
      hints.push('其中一人是真梅林，另一人是伪装的莫甘娜，请结合发言辨别并保护真梅林。');
    }
  } else if (viewer.role === 'oberon') {
    hints.push('你是孤狼红方，看不到其他红方队友，他们也看不到你；但梅林能看见你。');
  } else if (viewer.team === 'evil') {
    for (const p of players) {
      if (p.id === viewer.id) continue;
      if (p.team === 'evil' && p.role !== 'oberon') {
        known.push({ id: p.id, name: p.name, seat: p.seat, tag: '红方同伙', tone: 'evil' });
      }
    }
    if (roleSet.has('oberon')) {
      hints.push('本局包含「奥伯伦」，你看不到他，他也看不到你，请注意不要在任务中撞车。');
    }
  } else {
    hints.push('你是亚瑟的忠臣，没有开局特殊视野，请通过发言、组队和投票逻辑寻找线索。');
  }

  return { known, hints };
}

export function questFailThreshold(playerCount, roundIndex) {
  const board = BOARD_CONFIGS[playerCount];
  if (!board) return 1;
  return board.twoFailsOnFourth && roundIndex === 3 ? 2 : 1;
}

export function roleSummaryText(deck) {
  const counts = new Map();
  for (const id of deck) counts.set(id, (counts.get(id) || 0) + 1);
  const order = ['merlin', 'percival', 'servant', 'assassin', 'morgana', 'mordred', 'oberon', 'minion'];
  const parts = [];
  for (const id of order) {
    const n = counts.get(id);
    if (!n) continue;
    parts.push(n > 1 ? `${ROLES[id].name}×${n}` : ROLES[id].name);
  }
  return parts.join('、');
}
