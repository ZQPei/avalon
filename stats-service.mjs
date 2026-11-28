// Daily (Asia/Shanghai UTC+8) and cumulative anonymous usage statistics for Avalon.
// Shared between Node.js local server (server.mjs) and Cloudflare Durable Object (worker.mjs).

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const MAX_DAILY_BUCKETS = 120;
const MAX_SEEN_TOTAL = 50000;

export function beijingDateKey(timestamp = Date.now()) {
  const d = new Date(timestamp + BEIJING_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export async function hashVisitor(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  const data = new TextEncoder().encode('avalon-stats-v1:' + text);
  const digest = await crypto.subtle.digest('SHA-256', data);
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < 8; i++) hex += bytes[i].toString(16).padStart(2, '0');
  return hex;
}

export function createEmptyStats() {
  return {
    version: 1,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    totals: {
      uniquePlayers: 0,
      roomsCreated: 0,
      playerJoins: 0,
      gamesStarted: 0,
      fullGamesStarted: 0,
      dealerGamesStarted: 0,
      offlineGamesStarted: 0,
      gamePlayerSeats: 0,
      gamesFinished: 0,
      goodWins: 0,
      evilWins: 0,
    },
    seenVisitors: [], // capped array of hashed visitor IDs for cumulative dedup
    daily: {}, // Record<'YYYY-MM-DD', DayBucket>
  };
}

function emptyDayBucket() {
  return {
    uniquePlayers: 0,
    roomsCreated: 0,
    playerJoins: 0,
    gamesStarted: 0,
    fullGamesStarted: 0,
    dealerGamesStarted: 0,
    offlineGamesStarted: 0,
    gamePlayerSeats: 0,
    gamesFinished: 0,
    goodWins: 0,
    evilWins: 0,
    visitors: [], // hashed visitor IDs for that day
  };
}

function registerVisitor(store, dayBucket, hash) {
  if (!hash) return;
  if (!dayBucket.visitors.includes(hash)) {
    dayBucket.visitors.push(hash);
    dayBucket.uniquePlayers = dayBucket.visitors.length;
  }
  if (!store.seenVisitors.includes(hash)) {
    if (store.seenVisitors.length < MAX_SEEN_TOTAL) {
      store.seenVisitors.push(hash);
    }
    store.totals.uniquePlayers += 1;
  }
}

function pruneDailyBuckets(store) {
  const keys = Object.keys(store.daily).sort();
  if (keys.length <= MAX_DAILY_BUCKETS) return;
  const toRemove = keys.slice(0, keys.length - MAX_DAILY_BUCKETS);
  for (const key of toRemove) delete store.daily[key];
}

export function applyStatsEvent(prevStore, event, now = Date.now()) {
  const store = prevStore && prevStore.totals ? prevStore : createEmptyStats();
  const dateKey = beijingDateKey(now);
  if (!store.daily[dateKey]) {
    store.daily[dateKey] = emptyDayBucket();
    pruneDailyBuckets(store);
  }
  const day = store.daily[dateKey];
  const t = store.totals;

  switch (event?.type) {
    case 'room_created': {
      day.roomsCreated += 1;
      t.roomsCreated += 1;
      day.playerJoins += 1;
      t.playerJoins += 1;
      registerVisitor(store, day, event.visitorHash);
      break;
    }
    case 'room_joined': {
      day.playerJoins += 1;
      t.playerJoins += 1;
      registerVisitor(store, day, event.visitorHash);
      break;
    }
    case 'game_started': {
      const seats = Math.max(0, Math.min(20, Number(event.playerCount) || 0));
      day.gamesStarted += 1;
      t.gamesStarted += 1;
      day.gamePlayerSeats += seats;
      t.gamePlayerSeats += seats;
      if (event.mode === 'dealer') {
        day.dealerGamesStarted += 1;
        t.dealerGamesStarted += 1;
      } else {
        day.fullGamesStarted += 1;
        t.fullGamesStarted += 1;
      }
      if (Array.isArray(event.visitorHashes)) {
        for (const h of event.visitorHashes) registerVisitor(store, day, h);
      }
      break;
    }
    case 'offline_game_started': {
      const seats = Math.max(5, Math.min(10, Number(event.playerCount) || 5));
      day.gamesStarted += 1;
      t.gamesStarted += 1;
      day.offlineGamesStarted += 1;
      t.offlineGamesStarted += 1;
      day.gamePlayerSeats += seats;
      t.gamePlayerSeats += seats;
      registerVisitor(store, day, event.visitorHash);
      break;
    }
    case 'game_finished': {
      day.gamesFinished += 1;
      t.gamesFinished += 1;
      if (event.winner === 'good') {
        day.goodWins += 1;
        t.goodWins += 1;
      } else if (event.winner === 'evil') {
        day.evilWins += 1;
        t.evilWins += 1;
      }
      break;
    }
  }

  store.updatedAt = now;
  return store;
}

function cleanDay(date, bucket) {
  const b = bucket || emptyDayBucket();
  return {
    date,
    uniquePlayers: b.uniquePlayers || 0,
    roomsCreated: b.roomsCreated || 0,
    playerJoins: b.playerJoins || 0,
    gamesStarted: b.gamesStarted || 0,
    fullGamesStarted: b.fullGamesStarted || 0,
    dealerGamesStarted: b.dealerGamesStarted || 0,
    offlineGamesStarted: b.offlineGamesStarted || 0,
    gamePlayerSeats: b.gamePlayerSeats || 0,
    gamesFinished: b.gamesFinished || 0,
    goodWins: b.goodWins || 0,
    evilWins: b.evilWins || 0,
  };
}

export function buildStatsReport(rawStore, { days = 30, now = Date.now() } = {}) {
  const store = rawStore && rawStore.totals ? rawStore : createEmptyStats();
  const todayKey = beijingDateKey(now);
  const daily = [];
  const limit = Math.max(1, Math.min(90, Number(days) || 30));

  for (let i = 0; i < limit; i++) {
    const key = beijingDateKey(now - i * 24 * 60 * 60 * 1000);
    daily.push(cleanDay(key, store.daily[key]));
  }

  return {
    timezone: 'Asia/Shanghai',
    todayDate: todayKey,
    updatedAt: store.updatedAt,
    today: cleanDay(todayKey, store.daily[todayKey]),
    totals: { ...store.totals },
    daily,
  };
}
