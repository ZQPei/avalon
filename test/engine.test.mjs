import test from 'node:test';
import assert from 'node:assert/strict';

import { BOARD_CONFIGS, buildRoleDeck, computeVision } from '../dist/engine/roles.mjs';
import { applyAction, createGame, viewForPlayer } from '../dist/engine/game.mjs';
import { createRoom, newRoomId, roomCodePattern, roomRequest } from '../room-service.mjs';
import { applyStatsEvent, beijingDateKey, buildStatsReport, createEmptyStats } from '../stats-service.mjs';
import { buildMatchRecord, matchSummaryItem } from '../history-service.mjs';
import { generateQrMatrix, generateQrSvg } from '../dist/qr.mjs';

function makePlayers(n) {
  return Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}`, name: `玩家${i + 1}` }));
}

test('official 5-10 player configs and role deck validation', () => {
  for (let n = 5; n <= 10; n++) {
    const built = buildRoleDeck(n);
    assert.equal(built.error, undefined);
    assert.equal(built.deck.length, n);
    assert.equal(built.goodRoles.length, BOARD_CONFIGS[n].good);
    assert.equal(built.evilRoles.length, BOARD_CONFIGS[n].evil);
  }
  // 5 players only have 2 evil slots (assassin + 1); picking morgana + mordred should fail
  const invalid = buildRoleDeck(5, { morgana: true, mordred: true, oberon: false });
  assert.ok(invalid.error);
});

test('vision rules for Merlin, Percival, Evil, Mordred, and Oberon', () => {
  const players = [
    { id: 'p1', name: '梅林本人', seat: 1, role: 'merlin', team: 'good' },
    { id: 'p2', name: '派西', seat: 2, role: 'percival', team: 'good' },
    { id: 'p3', name: '忠臣', seat: 3, role: 'servant', team: 'good' },
    { id: 'p4', name: '刺客', seat: 4, role: 'assassin', team: 'evil' },
    { id: 'p5', name: '莫甘娜', seat: 5, role: 'morgana', team: 'evil' },
    { id: 'p6', name: '莫德雷德', seat: 6, role: 'mordred', team: 'evil' },
    { id: 'p7', name: '奥伯伦', seat: 7, role: 'oberon', team: 'evil' },
  ];
  const active = players.map(p => p.role);

  // Merlin sees Assassin, Morgana, Oberon — NOT Mordred
  const merlinVision = computeVision(players[0], players, active);
  assert.deepEqual(
    merlinVision.known.map(x => x.id).sort(),
    ['p4', 'p5', 'p7'],
  );

  // Percival sees Merlin & Morgana with identical mystery tag
  const percivalVision = computeVision(players[1], players, active);
  assert.deepEqual(
    percivalVision.known.map(x => x.id).sort(),
    ['p1', 'p5'],
  );
  assert.ok(percivalVision.known.every(x => x.tag === '梅林 / 莫甘娜'));

  // Servant sees nobody
  assert.equal(computeVision(players[2], players, active).known.length, 0);

  // Assassin sees Morgana & Mordred, NOT Oberon
  const assassinVision = computeVision(players[3], players, active);
  assert.deepEqual(
    assassinVision.known.map(x => x.id).sort(),
    ['p5', 'p6'],
  );

  // Oberon sees nobody
  assert.equal(computeVision(players[6], players, active).known.length, 0);
});

test('full game: 5 consecutive rejects -> evil wins immediately', () => {
  let game = createGame({ players: makePlayers(5), seed: 42 });
  for (let attempt = 1; attempt <= 5; attempt++) {
    const leaderId = game.players[game.leaderIndex].id;
    const team = game.players.slice(0, 2).map(p => p.id);
    game = applyAction(game, leaderId, { type: 'PROPOSE', team });
    // 2 approve, 3 reject -> rejected (tie or minority is rejected)
    for (let i = 0; i < 5; i++) {
      game = applyAction(game, game.players[i].id, { type: 'VOTE', approve: i < 2 });
    }
  }
  assert.equal(game.phase, 'gameover');
  assert.equal(game.winner, 'evil');
  assert.equal(game.winReason, 'reject_limit');
});

test('full game: strict privacy, good cannot fail quest, 7-player 4th quest needs 2 fails, Lady of the Lake & assassination', () => {
  let game = createGame({
    players: makePlayers(7),
    options: { percival: true, morgana: true, mordred: false, oberon: true, ladyOfTheLake: true },
    seed: 1001,
  });

  const merlin = game.players.find(p => p.role === 'merlin');
  const servant = game.players.find(p => p.role === 'servant');
  const assassin = game.players.find(p => p.role === 'assassin');
  const morgana = game.players.find(p => p.role === 'morgana');

  // Strict privacy before gameover: servant cannot see anyone else's role
  const servantView = viewForPlayer(game, servant.id);
  for (const p of servantView.players) {
    if (p.id === servant.id) assert.equal(p.role, 'servant');
    else assert.equal(p.role, null);
  }

  // Helper to pass a proposal and run a quest
  const runRound = (teamIds, failIds) => {
    const leaderId = game.players[game.leaderIndex].id;
    game = applyAction(game, leaderId, { type: 'PROPOSE', team: teamIds });
    for (const p of game.players) {
      game = applyAction(game, p.id, { type: 'VOTE', approve: true });
    }
    assert.equal(game.phase, 'quest');
    for (const id of teamIds) {
      const choice = failIds.includes(id) ? 'fail' : 'success';
      game = applyAction(game, id, { type: 'QUEST_VOTE', choice });
    }
  };

  // Round 1 (size 2): good player trying to vote fail must throw!
  const leader1 = game.players[game.leaderIndex].id;
  game = applyAction(game, leader1, { type: 'PROPOSE', team: [merlin.id, servant.id] });
  for (const p of game.players) game = applyAction(game, p.id, { type: 'VOTE', approve: true });
  assert.throws(
    () => applyAction(game, servant.id, { type: 'QUEST_VOTE', choice: 'fail' }),
    /蓝方玩家只能投/,
  );
  game = applyAction(game, merlin.id, { type: 'QUEST_VOTE', choice: 'success' });
  game = applyAction(game, servant.id, { type: 'QUEST_VOTE', choice: 'success' });
  assert.equal(game.goodScore, 1);
  assert.equal(game.phase, 'propose');

  // Round 2 (size 3): 1 fail -> evil scores 1 -> triggers Lady of the Lake!
  runRound([merlin.id, servant.id, assassin.id], [assassin.id]);
  assert.equal(game.evilScore, 1);
  assert.equal(game.phase, 'lady');

  const ladyHolder = game.lady.holderId;
  const inspectTarget = game.players.find(p => p.id !== ladyHolder);
  // Cannot inspect self
  assert.throws(
    () => applyAction(game, ladyHolder, { type: 'LADY_INSPECT', targetId: ladyHolder }),
    /不能查验/,
  );
  game = applyAction(game, ladyHolder, { type: 'LADY_INSPECT', targetId: inspectTarget.id });
  assert.equal(game.phase, 'propose');
  assert.equal(game.lady.holderId, inspectTarget.id);

  // Privacy check on Lady log: inspector sees team, other players see null
  const inspectorView = viewForPlayer(game, ladyHolder);
  const otherPlayer = game.players.find(p => p.id !== ladyHolder);
  const otherView = viewForPlayer(game, otherPlayer.id);
  assert.equal(inspectorView.lady.logs[0].team, inspectTarget.team);
  assert.equal(otherView.lady.logs[0].team, null);

  // Round 3 (size 3): good wins (goodScore=2) -> triggers Lady of the Lake
  const goodIds = game.players.filter(p => p.team === 'good').map(p => p.id);
  runRound(goodIds.slice(0, 3), []);
  assert.equal(game.goodScore, 2);
  assert.equal(game.phase, 'lady');
  const nextInspect = game.players.find(p => !game.lady.history.includes(p.id));
  game = applyAction(game, game.lady.holderId, { type: 'LADY_INSPECT', targetId: nextInspect.id });

  // Round 4 (size 4, 7-player game requires 2 fails!): 1 fail still succeeds -> goodScore=3 -> Assassinate!
  runRound([goodIds[0], goodIds[1], goodIds[2], assassin.id], [assassin.id]);
  assert.equal(game.quests[3].status, 'success');
  assert.equal(game.quests[3].failCount, 1);
  assert.equal(game.goodScore, 3);
  assert.equal(game.phase, 'assassinate');

  // Assassin cannot target known evil teammate (Morgana)
  assert.throws(
    () => applyAction(game, assassin.id, { type: 'ASSASSINATE', targetId: morgana.id }),
    /不能刺杀/,
  );

  // Assassin hits Merlin -> Evil wins!
  game = applyAction(game, assassin.id, { type: 'ASSASSINATE', targetId: merlin.id });
  assert.equal(game.phase, 'gameover');
  assert.equal(game.winner, 'evil');
  assert.equal(game.winReason, 'assassinated');

  // After gameover, all roles are revealed
  const finalView = viewForPlayer(game, servant.id);
  assert.ok(finalView.players.every(p => p.role !== null));
});

test('dealer mode anonymous quest voting and room-service lifecycle', () => {
  const code = newRoomId();
  assert.match(code, roomCodePattern);

  const created = createRoom(code, { name: '房主', mode: 'dealer' }, 'https://zqpei.github.io/game/avalon/');
  const room = created.room;
  const tokens = new Map([[created.body.room.you, created.body.token]]);

  for (let i = 2; i <= 5; i++) {
    const joined = roomRequest(room, {
      method: 'POST',
      endpoint: 'join',
      data: { name: `好友${i}` },
      publicOrigin: 'https://zqpei.github.io/game/avalon/',
    });
    tokens.set(joined.body.room.you, joined.body.token);
  }

  // Reorder seat 1 down: host privilege MUST stay with original host!
  const hostId = created.body.room.you;
  const hostAuth = 'Bearer ' + tokens.get(hostId);
  const reordered = roomRequest(room, {
    method: 'POST',
    endpoint: 'reorder',
    data: { memberId: hostId, direction: 'down' },
    authorization: hostAuth,
    publicOrigin: 'https://zqpei.github.io/game/avalon/',
  });
  assert.equal(reordered.body.room.owner, hostId);
  assert.equal(reordered.body.room.members[1].id, hostId);

  // Start dealer game
  const started = roomRequest(room, {
    method: 'POST',
    endpoint: 'start',
    data: {},
    authorization: hostAuth,
    publicOrigin: 'https://zqpei.github.io/game/avalon/',
  });
  assert.equal(started.body.room.state.phase, 'dealer');

  // Start anonymous quest for 2 players
  const pIds = started.body.room.members.slice(0, 2).map(m => m.id);
  roomRequest(room, {
    method: 'POST',
    endpoint: 'action',
    data: { action: { type: 'DEALER_START_QUEST', team: pIds } },
    authorization: hostAuth,
    publicOrigin: 'https://zqpei.github.io/game/avalon/',
  });

  // Both players submit quest votes concurrently (no revision mismatch!)
  for (const pid of pIds) {
    roomRequest(room, {
      method: 'POST',
      endpoint: 'action',
      data: { action: { type: 'QUEST_VOTE', choice: 'success' } },
      authorization: 'Bearer ' + tokens.get(pid),
      publicOrigin: 'https://zqpei.github.io/game/avalon/',
    });
  }

  const after = roomRequest(room, {
    method: 'GET',
    authorization: hostAuth,
    publicOrigin: 'https://zqpei.github.io/game/avalon/',
  });
  assert.equal(after.body.room.state.goodScore, 1);
  assert.equal(after.body.room.state.phase, 'dealer');

  // Reset back to lobby
  const reset = roomRequest(room, {
    method: 'POST',
    endpoint: 'reset',
    data: {},
    authorization: hostAuth,
    publicOrigin: 'https://zqpei.github.io/game/avalon/',
  });
  assert.equal(reset.body.room.state, null);
});

test('QR code generator produces valid square matrix and SVG', () => {
  const url = 'https://zqpei.github.io/game/avalon/?room=K7M3P9';
  const matrix = generateQrMatrix(url);
  assert.ok(matrix);
  assert.equal(matrix.length, matrix[0].length);
  assert.ok(matrix.length >= 29);
  const svg = generateQrSvg(url);
  assert.ok(svg.startsWith('<svg '));
  assert.ok(svg.includes('viewBox='));
});

test('stats service tracks daily (Beijing time) and cumulative unique players & games', () => {
  const day1 = Date.UTC(2026, 10, 27, 16, 30, 0); // 2026-11-28 00:30 Beijing time
  const day2 = Date.UTC(2026, 10, 28, 16, 30, 0); // 2026-11-29 00:30 Beijing time
  assert.equal(beijingDateKey(day1), '2026-11-28');
  assert.equal(beijingDateKey(day2), '2026-11-29');

  let store = createEmptyStats();
  store = applyStatsEvent(store, { type: 'room_created', visitorHash: 'u1' }, day1);
  store = applyStatsEvent(store, { type: 'room_joined', visitorHash: 'u2' }, day1);
  store = applyStatsEvent(store, { type: 'room_joined', visitorHash: 'u1' }, day1); // duplicate u1 same day
  store = applyStatsEvent(store, {
    type: 'game_started',
    mode: 'full',
    playerCount: 5,
    visitorHashes: ['u1', 'u2', 'u3', 'u4', 'u5'],
  }, day1);
  store = applyStatsEvent(store, { type: 'game_finished', winner: 'good' }, day1);

  // Day 2: u1 returns + new player u6 + offline dealer game
  store = applyStatsEvent(store, { type: 'room_created', visitorHash: 'u1' }, day2);
  store = applyStatsEvent(store, { type: 'offline_game_started', playerCount: 6, visitorHash: 'u6' }, day2);

  const report = buildStatsReport(store, { days: 7, now: day2 });
  assert.equal(report.todayDate, '2026-11-29');
  assert.equal(report.today.uniquePlayers, 2); // u1 + u6
  assert.equal(report.today.gamesStarted, 1);
  assert.equal(report.today.offlineGamesStarted, 1);
  assert.equal(report.totals.uniquePlayers, 6); // u1..u6 deduplicated across days!
  assert.equal(report.totals.gamesStarted, 2);
  assert.equal(report.totals.fullGamesStarted, 1);
  assert.equal(report.totals.offlineGamesStarted, 1);
  assert.equal(report.totals.gamesFinished, 1);
  assert.equal(report.totals.goodWins, 1);
  assert.equal(report.totals.roomsCreated, 2);
  assert.equal(report.daily[1].date, '2026-11-28');
  assert.equal(report.daily[1].uniquePlayers, 5);
});

test('match history records completed Avalon game players, quests, proposals, and result', () => {
  const code = newRoomId();
  const created = createRoom(code, { name: '房主', mode: 'dealer' }, 'https://zqlab.top/game/avalon/');
  const room = created.room;
  const hostAuth = 'Bearer ' + created.body.token;
  for (let i = 2; i <= 5; i++) {
    roomRequest(room, {
      method: 'POST',
      endpoint: 'join',
      data: { name: `玩家${i}` },
      publicOrigin: 'https://zqlab.top/game/avalon/',
    });
  }
  roomRequest(room, { method: 'POST', endpoint: 'start', data: {}, authorization: hostAuth, publicOrigin: 'https://zqlab.top/game/avalon/' });
  const revealed = roomRequest(room, {
    method: 'POST',
    endpoint: 'action',
    data: { action: { type: 'DEALER_REVEAL' } },
    authorization: hostAuth,
    publicOrigin: 'https://zqlab.top/game/avalon/',
  });
  assert.ok(revealed.matchRecord);
  assert.equal(revealed.matchRecord.players.length, 5);
  assert.equal(revealed.matchRecord.roomId, code);
  const summary = matchSummaryItem(revealed.matchRecord);
  assert.equal(summary.players.length, 5);
  assert.ok(summary.players.every(p => p.name && p.roleName));
  assert.ok(buildMatchRecord(room));
});
