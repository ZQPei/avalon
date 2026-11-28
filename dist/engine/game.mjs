import {
  BOARD_CONFIGS,
  ROLES,
  buildRoleDeck,
  computeVision,
  questFailThreshold,
} from './roles.mjs';

export class EngineError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// Deterministic PRNG (Mulberry32) so tests can pass a fixed seed and production passes crypto seed.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(items, rand) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function randomSeed() {
  if (globalThis.crypto?.getRandomValues) {
    return globalThis.crypto.getRandomValues(new Uint32Array(1))[0];
  }
  return Math.floor(Math.random() * 0xffffffff) >>> 0;
}

function playerById(game, id) {
  return game.players.find(p => p.id === id);
}

function findAssassinId(players) {
  const assassin = players.find(p => p.role === 'assassin');
  if (assassin) return assassin.id;
  const evil = players.find(p => p.team === 'evil' && p.role !== 'oberon') || players.find(p => p.team === 'evil');
  return evil ? evil.id : null;
}

export function validAssassinationTargets(game, assassinId) {
  const assassin = playerById(game, assassinId);
  if (!assassin) return [];
  return game.players
    .filter(p => {
      if (p.id === assassin.id) return false;
      // Known evil teammates (excluding Oberon) are never valid assassination targets
      if (assassin.role !== 'oberon' && p.team === 'evil' && p.role !== 'oberon') return false;
      return true;
    })
    .map(p => p.id);
}

/**
 * Create a new Avalon game state.
 * mode: 'full' (complete online rules) | 'dealer' (face-to-face dealer + anonymous quest voting)
 */
export function createGame({ players, options = {}, mode = 'full', ownerId = null, seed = randomSeed() }) {
  if (!Array.isArray(players) || players.length < 5 || players.length > 10) {
    throw new EngineError('阿瓦隆需要 5 至 10 名玩家。', 400);
  }
  if (!['full', 'dealer'].includes(mode)) {
    throw new EngineError('无效的游戏模式。', 400);
  }

  const built = buildRoleDeck(players.length, options);
  if (built.error) {
    throw new EngineError(built.error, 400);
  }

  const rand = mulberry32(seed);
  const shuffledRoles = shuffle(built.deck, rand);
  const startLeaderIndex = Math.floor(rand() * players.length);

  const gamePlayers = players.map((p, index) => {
    const roleId = shuffledRoles[index];
    const meta = ROLES[roleId];
    return {
      id: p.id,
      name: p.name,
      seat: index + 1,
      role: roleId,
      team: meta.team,
    };
  });

  const ladyEnabled = Boolean(built.options.ladyOfTheLake);
  // Official rule: Lady of the Lake starts with the player to the right of the first leader (previous seat)
  const initialLadyIndex = (startLeaderIndex - 1 + gamePlayers.length) % gamePlayers.length;
  const initialLadyId = ladyEnabled ? gamePlayers[initialLadyIndex].id : null;

  const quests = built.board.quests.map((size, index) => ({
    round: index + 1,
    teamSize: size,
    failsRequired: questFailThreshold(gamePlayers.length, index),
    status: 'pending', // 'pending' | 'success' | 'fail'
    team: null,
    successCount: null,
    failCount: null,
    leaderId: null,
  }));

  return {
    mode,
    startedAt: Date.now(),
    ownerId: ownerId || gamePlayers[0].id,
    options: built.options,
    activeRoles: built.deck,
    players: gamePlayers,
    phase: mode === 'dealer' ? 'dealer' : 'propose',
    // phases: 'propose' | 'vote' | 'quest' | 'lady' | 'assassinate' | 'dealer' | 'dealer_quest' | 'gameover'
    round: 0, // 0..4
    leaderIndex: startLeaderIndex,
    rejectedCount: 0, // consecutive rejected proposals in current round (0..5)
    quests,
    goodScore: 0,
    evilScore: 0,
    proposal: null, // { round, attempt, leaderId, team: string[], votes: Record<playerId, boolean> }
    questRun: null, // { round, team: string[], votes: Record<playerId, 'success'|'fail'>, failsRequired }
    proposalHistory: [], // Array<{ round, attempt, leaderId, team, votes, approved }>
    lady: ladyEnabled
      ? {
          enabled: true,
          holderId: initialLadyId,
          history: [initialLadyId],
          logs: [], // Array<{ round, inspectorId, targetId, team }>
        }
      : { enabled: false, holderId: null, history: [], logs: [] },
    assassination: null, // { assassinId, targetId, hit }
    winner: null, // 'good' | 'evil' | null
    winReason: null, // 'quests_survived' | 'assassinated' | 'quests_failed' | 'reject_limit' | 'manual_reveal'
    lastEvent: mode === 'dealer'
      ? `身份已分发，${gamePlayers[startLeaderIndex].name} 为首任建议队长。`
      : `身份已分发，第 1 轮任务开始，由 ${gamePlayers[startLeaderIndex].name} 担任队长组队。`,
  };
}

function advanceAfterQuest(game, roundIndex, questSuccess) {
  if (questSuccess) game.goodScore += 1;
  else game.evilScore += 1;

  if (game.evilScore >= 3) {
    game.phase = 'gameover';
    game.winner = 'evil';
    game.winReason = 'quests_failed';
    game.lastEvent = `第 ${roundIndex + 1} 轮任务失败！红方达成 3 场任务破坏，获得胜利。`;
    return;
  }

  if (game.goodScore >= 3) {
    const hasMerlin = game.players.some(p => p.role === 'merlin');
    const assassinId = findAssassinId(game.players);
    if (hasMerlin && assassinId) {
      game.phase = 'assassinate';
      game.assassination = { assassinId, targetId: null, hit: null };
      const assassin = playerById(game, assassinId);
      game.lastEvent = `蓝方率先完成 3 次任务！进入最终刺杀阶段，等待 ${assassin.name} 指认梅林。`;
    } else {
      game.phase = 'gameover';
      game.winner = 'good';
      game.winReason = 'quests_survived';
      game.lastEvent = '蓝方率先完成 3 次任务，获得胜利！';
    }
    return;
  }

  // Advance leader for next round
  game.round = roundIndex + 1;
  game.rejectedCount = 0;
  game.leaderIndex = (game.leaderIndex + 1) % game.players.length;

  // Lady of the Lake triggers after rounds 2, 3, 4 (0-indexed: 1, 2, 3) in full mode
  if (
    game.mode === 'full' &&
    game.lady.enabled &&
    roundIndex >= 1 &&
    roundIndex <= 3 &&
    game.lady.history.length < game.players.length
  ) {
    game.phase = 'lady';
    const holder = playerById(game, game.lady.holderId);
    game.lastEvent = `第 ${roundIndex + 1} 轮任务${questSuccess ? '成功' : '失败'}！请湖中女神持有者 ${holder.name} 查验一名玩家阵营。`;
    return;
  }

  if (game.mode === 'dealer') {
    game.phase = 'dealer';
    game.lastEvent = `第 ${roundIndex + 1} 轮任务${questSuccess ? '成功' : '失败'}！可继续下一轮讨论或发起任务投票。`;
  } else {
    game.phase = 'propose';
    const nextLeader = game.players[game.leaderIndex];
    game.lastEvent = `第 ${roundIndex + 1} 轮任务${questSuccess ? '成功' : '失败'}！第 ${game.round + 1} 轮由 ${nextLeader.name} 担任队长组队。`;
  }
}

export function applyAction(prevGame, actorId, action) {
  if (!prevGame) throw new EngineError('当前没有进行中的对局。', 409);
  if (prevGame.phase === 'gameover') throw new EngineError('本局游戏已经结束。', 409);
  if (!action || typeof action.type !== 'string') throw new EngineError('无效的操作。', 400);

  const actor = playerById(prevGame, actorId);
  if (!actor) throw new EngineError('你不是本局参与者。', 403);

  const game = structuredClone(prevGame);

  switch (action.type) {
    case 'PROPOSE': {
      if (game.phase !== 'propose') throw new EngineError('当前不是组队阶段。', 409);
      const leader = game.players[game.leaderIndex];
      if (leader.id !== actorId) throw new EngineError('只有当前队长可以提议出战队伍。', 403);
      const quest = game.quests[game.round];
      const team = Array.isArray(action.team) ? [...new Set(action.team)] : [];
      if (team.length !== quest.teamSize) {
        throw new EngineError(`本轮任务需要选择恰好 ${quest.teamSize} 名队员。`, 400);
      }
      if (!team.every(id => playerById(game, id))) {
        throw new EngineError('所选队员中包含无效玩家。', 400);
      }
      game.proposal = {
        round: game.round + 1,
        attempt: game.rejectedCount + 1,
        leaderId: leader.id,
        team,
        votes: {},
      };
      game.phase = 'vote';
      const names = team.map(id => playerById(game, id).name).join('、');
      game.lastEvent = `${leader.name} 提议由 ${names} 执行第 ${game.round + 1} 轮任务，请全员表决。`;
      return game;
    }

    case 'VOTE': {
      if (game.phase !== 'vote' || !game.proposal) throw new EngineError('当前不是组队投票阶段。', 409);
      if (typeof action.approve !== 'boolean') throw new EngineError('请选择赞成或反对。', 400);
      if (Object.hasOwn(game.proposal.votes, actorId)) {
        throw new EngineError('你已经投过票了。', 409);
      }
      game.proposal.votes[actorId] = action.approve;

      const votedCount = Object.keys(game.proposal.votes).length;
      if (votedCount < game.players.length) {
        return game;
      }

      // All players have voted — resolve proposal
      const approvals = Object.values(game.proposal.votes).filter(Boolean).length;
      const approved = approvals > Math.floor(game.players.length / 2);

      game.proposalHistory.push({
        round: game.proposal.round,
        attempt: game.proposal.attempt,
        leaderId: game.proposal.leaderId,
        team: [...game.proposal.team],
        votes: { ...game.proposal.votes },
        approved,
      });

      if (approved) {
        const quest = game.quests[game.round];
        quest.leaderId = game.proposal.leaderId;
        quest.team = [...game.proposal.team];
        game.questRun = {
          round: game.round + 1,
          team: [...game.proposal.team],
          votes: {},
          failsRequired: quest.failsRequired,
        };
        game.proposal = null;
        game.phase = 'quest';
        game.lastEvent = `组队以 ${approvals} 赞成 / ${game.players.length - approvals} 反对通过！出战队员请秘密执行任务。`;
      } else {
        game.rejectedCount += 1;
        game.proposal = null;
        if (game.rejectedCount >= 5) {
          game.phase = 'gameover';
          game.winner = 'evil';
          game.winReason = 'reject_limit';
          game.lastEvent = `组队连续 5 次未通过（${approvals} 赞成 / ${game.players.length - approvals} 反对），红方直接获胜！`;
        } else {
          game.leaderIndex = (game.leaderIndex + 1) % game.players.length;
          game.phase = 'propose';
          const nextLeader = game.players[game.leaderIndex];
          game.lastEvent = `组队未通过（${approvals} 赞成 / ${game.players.length - approvals} 反对，本轮第 ${game.rejectedCount}/5 次否决），队长移交给 ${nextLeader.name}。`;
        }
      }
      return game;
    }

    case 'QUEST_VOTE': {
      if ((game.phase !== 'quest' && game.phase !== 'dealer_quest') || !game.questRun) {
        throw new EngineError('当前不是任务执行阶段。', 409);
      }
      if (!game.questRun.team.includes(actorId)) {
        throw new EngineError('你不在本轮出战队伍中。', 403);
      }
      if (Object.hasOwn(game.questRun.votes, actorId)) {
        throw new EngineError('你已经提交过任务票了。', 409);
      }
      const choice = action.choice;
      if (choice !== 'success' && choice !== 'fail') {
        throw new EngineError('任务票必须为成功或失败。', 400);
      }
      if (actor.team === 'good' && choice === 'fail') {
        throw new EngineError('蓝方玩家只能投「任务成功」。', 400);
      }
      game.questRun.votes[actorId] = choice;

      if (Object.keys(game.questRun.votes).length < game.questRun.team.length) {
        return game;
      }

      // Resolve quest anonymously
      const votes = Object.values(game.questRun.votes);
      const failCount = votes.filter(v => v === 'fail').length;
      const successCount = votes.length - failCount;
      const roundIndex = game.questRun.round - 1;
      const quest = game.quests[roundIndex];
      const questSuccess = failCount < quest.failsRequired;

      quest.status = questSuccess ? 'success' : 'fail';
      quest.team = [...game.questRun.team];
      quest.successCount = successCount;
      quest.failCount = failCount;
      game.questRun = null;

      advanceAfterQuest(game, roundIndex, questSuccess);
      return game;
    }

    case 'LADY_INSPECT': {
      if (game.phase !== 'lady' || !game.lady.enabled) {
        throw new EngineError('当前不是湖中女神查验阶段。', 409);
      }
      if (game.lady.holderId !== actorId) {
        throw new EngineError('只有湖中女神持有者可以执行查验。', 403);
      }
      const target = playerById(game, action.targetId);
      if (!target) throw new EngineError('查验目标无效。', 400);
      if (game.lady.history.includes(target.id)) {
        throw new EngineError('不能查验自己或曾经持有过湖中女神的玩家。', 400);
      }
      game.lady.logs.push({
        round: game.round, // completed round number (2, 3, or 4)
        inspectorId: actorId,
        targetId: target.id,
        team: target.team,
      });
      game.lady.holderId = target.id;
      game.lady.history.push(target.id);
      game.phase = 'propose';
      const nextLeader = game.players[game.leaderIndex];
      game.lastEvent = `${actor.name} 使用湖中女神查验了 ${target.name}（女神现移交至 ${target.name}）。第 ${game.round + 1} 轮由 ${nextLeader.name} 组队。`;
      return game;
    }

    case 'ASSASSINATE': {
      if (game.phase !== 'assassinate' || !game.assassination) {
        throw new EngineError('当前不是刺杀阶段。', 409);
      }
      if (game.assassination.assassinId !== actorId) {
        throw new EngineError('只有刺客可以执行刺杀。', 403);
      }
      const allowed = validAssassinationTargets(game, actorId);
      if (!allowed.includes(action.targetId)) {
        throw new EngineError('不能刺杀自己或已知红方同伙。', 400);
      }
      const target = playerById(game, action.targetId);
      const hit = target.role === 'merlin';
      game.assassination.targetId = target.id;
      game.assassination.hit = hit;
      game.phase = 'gameover';
      game.winner = hit ? 'evil' : 'good';
      game.winReason = hit ? 'assassinated' : 'quests_survived';
      game.lastEvent = hit
        ? `${actor.name} 精准刺杀了 ${target.name}（梅林）！红方逆转获胜！`
        : `${actor.name} 刺杀了 ${target.name}（${ROLES[target.role].name}），未能命中梅林，蓝方获得最终胜利！`;
      return game;
    }

    // --- Dealer mode (面杀发牌助手模式) exclusive actions ---
    case 'DEALER_START_QUEST': {
      if (game.mode !== 'dealer' || game.phase !== 'dealer') {
        throw new EngineError('当前无法发起面杀匿名任务。', 409);
      }
      if (game.ownerId !== actorId) {
        throw new EngineError('只有房主可以发起匿名任务投票。', 403);
      }
      const quest = game.quests[game.round];
      if (!quest || quest.status !== 'pending') {
        throw new EngineError('没有待执行的任务轮次。', 409);
      }
      const team = Array.isArray(action.team) ? [...new Set(action.team)] : [];
      if (team.length !== quest.teamSize) {
        throw new EngineError(`第 ${quest.round} 轮任务需要选择恰好 ${quest.teamSize} 名出战玩家。`, 400);
      }
      if (!team.every(id => playerById(game, id))) {
        throw new EngineError('所选队员中包含无效玩家。', 400);
      }
      game.questRun = {
        round: quest.round,
        team,
        votes: {},
        failsRequired: quest.failsRequired,
      };
      game.phase = 'dealer_quest';
      const names = team.map(id => playerById(game, id).name).join('、');
      game.lastEvent = `第 ${quest.round} 轮匿名任务开启！请 ${names} 在各自手机上秘密出牌。`;
      return game;
    }

    case 'DEALER_CANCEL_QUEST': {
      if (game.mode !== 'dealer' || game.phase !== 'dealer_quest') {
        throw new EngineError('当前没有进行中的面杀匿名任务。', 409);
      }
      if (game.ownerId !== actorId) {
        throw new EngineError('只有房主可以取消本次任务投票。', 403);
      }
      game.questRun = null;
      game.phase = 'dealer';
      game.lastEvent = '房主已取消刚才的匿名任务投票，可重新选择出战队员。';
      return game;
    }

    case 'DEALER_RECORD_QUEST': {
      if (game.mode !== 'dealer' || game.phase !== 'dealer') {
        throw new EngineError('当前无法手动记录任务结果。', 409);
      }
      if (game.ownerId !== actorId) {
        throw new EngineError('只有房主可以记录任务结果。', 403);
      }
      if (action.result !== 'success' && action.result !== 'fail') {
        throw new EngineError('结果必须为成功或失败。', 400);
      }
      const roundIndex = game.round;
      const quest = game.quests[roundIndex];
      if (!quest || quest.status !== 'pending') {
        throw new EngineError('所有任务已记录完毕。', 409);
      }
      const questSuccess = action.result === 'success';
      quest.status = action.result;
      quest.team = [];
      quest.successCount = null;
      quest.failCount = null;
      advanceAfterQuest(game, roundIndex, questSuccess);
      return game;
    }

    case 'DEALER_ASSASSINATE': {
      if (game.mode !== 'dealer' || game.phase !== 'dealer') {
        throw new EngineError('当前无法进入刺杀阶段。', 409);
      }
      if (game.ownerId !== actorId) {
        throw new EngineError('只有房主可以手动开启刺杀阶段。', 403);
      }
      const assassinId = findAssassinId(game.players);
      if (!assassinId) throw new EngineError('本局没有刺客。', 400);
      game.phase = 'assassinate';
      game.assassination = { assassinId, targetId: null, hit: null };
      const assassin = playerById(game, assassinId);
      game.lastEvent = `房主开启刺杀阶段！请 ${assassin.name} 指认梅林。`;
      return game;
    }

    case 'DEALER_REVEAL': {
      if (game.mode !== 'dealer') {
        throw new EngineError('只有面杀助手模式支持提前复盘亮牌。', 409);
      }
      if (game.ownerId !== actorId) {
        throw new EngineError('只有房主可以结束本局并亮出全部身份。', 403);
      }
      game.questRun = null;
      game.phase = 'gameover';
      game.winner = game.goodScore >= 3 ? 'good' : game.evilScore >= 3 ? 'evil' : null;
      game.winReason = 'manual_reveal';
      game.lastEvent = '房主已结束本局并亮出全体玩家真实身份。';
      return game;
    }

    default:
      throw new EngineError('不支持的操作类型。', 400);
  }
}

/**
 * Produce a strictly redacted view of the game state for a specific player.
 * NEVER leaks hidden roles, secret quest votes, unrevealed proposal votes, or private Lady inspections.
 */
export function viewForPlayer(game, viewerId) {
  if (!game) return null;
  const viewer = playerById(game, viewerId);
  if (!viewer) return null;
  const revealed = game.phase === 'gameover';

  const vision = computeVision(viewer, game.players, game.activeRoles);

  const players = game.players.map(p => ({
    id: p.id,
    name: p.name,
    seat: p.seat,
    role: revealed || p.id === viewerId ? p.role : null,
    team: revealed || p.id === viewerId ? p.team : null,
  }));

  const proposal = game.proposal
    ? {
        round: game.proposal.round,
        attempt: game.proposal.attempt,
        leaderId: game.proposal.leaderId,
        team: game.proposal.team,
        votedIds: Object.keys(game.proposal.votes),
        yourVote: Object.hasOwn(game.proposal.votes, viewerId) ? game.proposal.votes[viewerId] : null,
      }
    : null;

  const questRun = game.questRun
    ? {
        round: game.questRun.round,
        team: game.questRun.team,
        failsRequired: game.questRun.failsRequired,
        votedIds: Object.keys(game.questRun.votes),
        youVoted: Object.hasOwn(game.questRun.votes, viewerId),
        canFail: viewer.team === 'evil',
      }
    : null;

  const lady = {
    enabled: game.lady.enabled,
    holderId: game.lady.holderId,
    history: game.lady.history,
    logs: game.lady.logs.map(entry => ({
      round: entry.round,
      inspectorId: entry.inspectorId,
      targetId: entry.targetId,
      // Strict privacy: only the inspector (or everyone after gameover) sees the inspected team
      team: revealed || entry.inspectorId === viewerId ? entry.team : null,
    })),
  };

  const assassination = game.assassination
    ? {
        assassinId: game.assassination.assassinId,
        targetId: game.assassination.targetId,
        hit: game.assassination.hit,
        validTargets:
          game.phase === 'assassinate' && game.assassination.assassinId === viewerId
            ? validAssassinationTargets(game, viewerId)
            : [],
      }
    : null;

  return {
    mode: game.mode,
    ownerId: game.ownerId,
    options: game.options,
    activeRoles: game.activeRoles,
    phase: game.phase,
    round: game.round,
    leaderIndex: game.leaderIndex,
    leaderId: game.players[game.leaderIndex]?.id ?? null,
    rejectedCount: game.rejectedCount,
    goodScore: game.goodScore,
    evilScore: game.evilScore,
    quests: game.quests,
    players,
    self: {
      id: viewer.id,
      name: viewer.name,
      seat: viewer.seat,
      role: viewer.role,
      team: viewer.team,
      vision,
    },
    proposal,
    questRun,
    proposalHistory: game.proposalHistory,
    lady,
    assassination,
    winner: game.winner,
    winReason: game.winReason,
    lastEvent: game.lastEvent,
    isGameOver: game.phase === 'gameover',
  };
}
