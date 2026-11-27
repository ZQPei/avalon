// Companion test bots for local/LAN Avalon testing.
// Usage:
//   node test/bots.mjs <ROOM_CODE> [BOT_COUNT=4] [SERVER_URL=http://127.0.0.1:8767]

const BOT_NAMES = [
  '兰斯洛特(Bot)',
  '高文(Bot)',
  '加拉哈德(Bot)',
  '特里斯坦(Bot)',
  '贝狄威尔(Bot)',
  '凯爵士(Bot)',
  '帕拉米德(Bot)',
  '加雷斯(Bot)',
  '鲍斯(Bot)',
];

const code = String(process.argv[2] ?? '').trim().toUpperCase();
const count = Math.max(1, Math.min(9, Number(process.argv[3] ?? 4) || 4));
const baseUrl = String(process.argv[4] ?? 'http://127.0.0.1:8767').replace(/\/$/, '');

if (!/^[A-HJ-NP-Z2-9]{6}$/.test(code)) {
  console.error('用法: node test/bots.mjs <6位房间号> [机器人数=4] [服务地址]');
  process.exit(1);
}

async function api(path, body, token) {
  const res = await fetch(baseUrl + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`${res.status} ${data.error || '请求失败'}`);
  return data;
}

const bots = [];

for (let i = 0; i < count; i++) {
  const name = BOT_NAMES[i] || `骑士${i + 1}(Bot)`;
  const joined = await api(`/api/rooms/${code}/join`, { name });
  bots.push({
    name,
    id: joined.room.you,
    token: joined.token,
    actedKey: '',
  });
  console.log(`[加入成功] ${name} -> 房间 ${code} (${joined.room.members.length} 人)`);
}

console.log(`\n已为房间 ${code} 补齐 ${bots.length} 名自动陪玩机器人！请在浏览器点击「开始发牌」。`);
console.log('按 Ctrl+C 可随时停止陪玩脚本。\n');

function pickRandom(items, n) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, n);
}

async function tick() {
  for (const bot of bots) {
    try {
      const data = await api(`/api/rooms/${code}`, null, bot.token);
      const room = data.room;
      const g = room?.state;
      if (!g || g.isGameOver) {
        bot.actedKey = '';
        continue;
      }

      const phaseKey = `${g.phase}:${g.round}:${g.rejectedCount}:${g.questRun?.round ?? ''}:${g.lady?.logs?.length ?? 0}`;
      if (bot.actedKey === phaseKey) continue;

      if (g.phase === 'propose' && g.leaderId === bot.id) {
        const size = g.quests[g.round].teamSize;
        const others = g.players.filter(p => p.id !== bot.id).map(p => p.id);
        const team = [bot.id, ...pickRandom(others, size - 1)];
        await api(`/api/rooms/${code}/action`, { action: { type: 'PROPOSE', team } }, bot.token);
        bot.actedKey = phaseKey;
        console.log(`[组队] ${bot.name} 提议了第 ${g.round + 1} 轮出战队伍`);
      } else if (g.phase === 'vote' && g.proposal && g.proposal.yourVote === null) {
        // Mostly approve so solo testing moves smoothly; occasionally reject on early attempts
        const approve = g.rejectedCount >= 2 ? true : Math.random() < 0.78;
        await api(`/api/rooms/${code}/action`, { action: { type: 'VOTE', approve } }, bot.token);
        bot.actedKey = phaseKey;
        console.log(`[公投] ${bot.name} 投了 ${approve ? '赞成' : '反对'}`);
      } else if (
        (g.phase === 'quest' || g.phase === 'dealer_quest') &&
        g.questRun &&
        g.questRun.team.includes(bot.id) &&
        !g.questRun.youVoted
      ) {
        const choice = g.questRun.canFail && Math.random() < 0.7 ? 'fail' : 'success';
        await api(`/api/rooms/${code}/action`, { action: { type: 'QUEST_VOTE', choice } }, bot.token);
        bot.actedKey = phaseKey;
        console.log(`[任务] ${bot.name} 已秘密出牌`);
      } else if (g.phase === 'lady' && g.lady?.holderId === bot.id) {
        const candidates = g.players.filter(p => !g.lady.history.includes(p.id));
        if (candidates.length) {
          const target = pickRandom(candidates, 1)[0];
          await api(`/api/rooms/${code}/action`, { action: { type: 'LADY_INSPECT', targetId: target.id } }, bot.token);
          bot.actedKey = phaseKey;
          console.log(`[湖中女神] ${bot.name} 查验了 ${target.name}`);
        }
      } else if (g.phase === 'assassinate' && g.assassination?.assassinId === bot.id) {
        const targets = g.assassination.validTargets || [];
        if (targets.length) {
          const targetId = pickRandom(targets, 1)[0];
          const targetName = g.players.find(p => p.id === targetId)?.name || targetId;
          await api(`/api/rooms/${code}/action`, { action: { type: 'ASSASSINATE', targetId } }, bot.token);
          bot.actedKey = phaseKey;
          console.log(`[刺杀] ${bot.name} 刺杀了 ${targetName}`);
        }
      }
    } catch (err) {
      if (String(err.message).includes('404')) {
        console.log('房间已关闭或过期，陪玩机器人退出。');
        process.exit(0);
      }
    }
  }
}

setInterval(() => { void tick(); }, 1000);
