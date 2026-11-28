import {
  BOARD_CONFIGS,
  ROLES,
  buildRoleDeck,
  defaultOptionsForCount,
  roleSummaryText,
} from './engine/roles.mjs';
import { createGame, viewForPlayer } from './engine/game.mjs';
import { generateQrSvg } from './qr.mjs';

const appEl = document.querySelector('#app');
const modalEl = document.querySelector('#modal');
const toastEl = document.querySelector('#toast');
const topbarRoomBtn = document.querySelector('#topbar-room-btn');
const statsBtn = document.querySelector('#stats-btn');
const rulesBtn = document.querySelector('#rules-btn');
const themeBtn = document.querySelector('#theme-btn');
const brandHomeBtn = document.querySelector('#brand-home');

const ROOM_SERVER = document.querySelector('meta[name="room-server"]')?.content?.trim() || '';
const SESSION_KEY = 'avalon.online.session';
const VISITOR_KEY = 'avalon.visitor.id';
const NICK_KEY = 'avalon.nickname';
const THEME_KEY = 'play-hub-theme';
const ROOM_CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/;

const esc = value =>
  String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[ch]);

const normalizeCode = raw => String(raw ?? '').trim().toUpperCase();

const state = {
  screen: 'home', // 'home' | 'lobby' | 'game' | 'passplay'
  onlineAvailable: null, // null (checking) | true | false
  serverError: '',
  room: null,
  token: '',
  requestedRoom: '',
  nickname: loadString(NICK_KEY, ''),
  createMode: 'full',
  secretVisible: false,
  selectedTeam: [],
  selectedTarget: '',
  sending: false,
  disconnected: false,
  pollTimer: null,
  lastPhaseKey: '',
  // Offline pass-and-play dealer state
  pass: {
    step: 'setup', // 'setup' | 'cover' | 'reveal' | 'board'
    names: ['1号玩家', '2号玩家', '3号玩家', '4号玩家', '5号玩家', '6号玩家'],
    options: defaultOptionsForCount(6),
    customConfig: false,
    game: null,
    cursor: 0,
    revealedAll: false,
  },
};

function loadString(key, fallback = '') {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function saveString(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // ignore storage errors
  }
}

function readSession() {
  try {
    return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
  } catch {
    return null;
  }
}

function getRoomToken(code) {
  return loadString(`${SESSION_KEY}.${code}`, '');
}

function saveRoomSession(code, token) {
  saveString(SESSION_KEY, JSON.stringify({ id: code }));
  saveString(`${SESSION_KEY}.${code}`, token);
}

function clearRoomSession() {
  try {
    localStorage.removeItem(SESSION_KEY);
  } catch {
    // ignore
  }
}

let toastTimer = null;
function showToast(text, isError = false) {
  clearTimeout(toastTimer);
  toastEl.textContent = text;
  toastEl.classList.toggle('error', isError);
  toastEl.hidden = false;
  toastTimer = setTimeout(() => {
    toastEl.hidden = true;
  }, isError ? 3600 : 2400);
}

// --- Theme Sync ---
const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
function isDarkTheme() {
  const explicit = document.documentElement.dataset.theme;
  if (explicit === 'dark') return true;
  if (explicit === 'light') return false;
  return systemDark.matches;
}

function updateThemeButton() {
  const dark = isDarkTheme();
  themeBtn.textContent = dark ? '浅色' : '深色';
  themeBtn.setAttribute('aria-pressed', String(dark));
}

themeBtn.addEventListener('click', () => {
  const next = isDarkTheme() ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  saveString(THEME_KEY, next);
  updateThemeButton();
});
systemDark.addEventListener('change', updateThemeButton);
updateThemeButton();

// --- Network / Room API ---
function apiOrigin() {
  return ROOM_SERVER || location.origin;
}

function getVisitorId() {
  let id = loadString(VISITOR_KEY, '');
  if (!id) {
    const bytes = crypto.getRandomValues(new Uint8Array(12));
    id = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    saveString(VISITOR_KEY, id);
  }
  return id;
}

async function apiRequest(path, body = null, seatToken = '') {
  const response = await fetch(new URL(path, apiOrigin()), {
    method: body ? 'POST' : 'GET',
    headers: {
      ...(body ? { 'Content-Type': 'application/json', 'X-Visitor-Id': getVisitorId() } : {}),
      ...(seatToken ? { Authorization: 'Bearer ' + seatToken } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
    signal: AbortSignal.timeout(7000),
  });
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('联机服务尚未启动。');
  }
  const data = await response.json();
  if (!response.ok) {
    const err = new Error(data.error || '请求失败，请重试。');
    err.status = response.status;
    throw err;
  }
  return data;
}

async function checkServerHealth() {
  try {
    const data = await apiRequest('/api/health');
    state.onlineAvailable = Boolean(data?.online);
    state.serverError = '';
  } catch {
    state.onlineAvailable = false;
    state.serverError = ROOM_SERVER
      ? '公网联机服务器暂时无法连通，请稍后重试。'
      : '当前为纯静态页面，尚未配置公网联机房间服务。';
  }
}

function inviteUrl(room = state.room) {
  if (!room) return '';
  const base = room.publicOrigin || (location.origin + location.pathname);
  const url = new URL(base);
  url.search = '';
  url.hash = '';
  url.searchParams.set('room', room.id);
  return url.href;
}

function setUrlRoom(code) {
  const url = new URL(location.href);
  if (code) url.searchParams.set('room', code);
  else url.searchParams.delete('room');
  history.replaceState(null, '', url);
}

function stopPolling() {
  clearTimeout(state.pollTimer);
  state.pollTimer = null;
}

function schedulePoll() {
  stopPolling();
  if (!state.room) return;
  const delay = document.hidden ? 4500 : 1200;
  state.pollTimer = setTimeout(pollRoom, delay);
}

function applyRoomSnapshot(nextRoom) {
  if (!nextRoom) return;
  if (state.room && state.room.id === nextRoom.id && state.room.revision >= nextRoom.revision) {
    return;
  }
  const prevPhaseKey = state.lastPhaseKey;
  const g = nextRoom.state;
  const nextPhaseKey = g ? `${g.phase}:${g.round}:${g.rejectedCount}:${g.questRun?.round ?? ''}` : 'lobby';

  state.room = nextRoom;
  state.screen = g ? 'game' : 'lobby';
  state.lastPhaseKey = nextPhaseKey;

  if (prevPhaseKey !== nextPhaseKey) {
    state.selectedTeam = [];
    state.selectedTarget = '';
    if (!g) state.secretVisible = false;
  }

  render();
}

async function pollRoom() {
  const current = state.room;
  if (!current) return;
  try {
    const data = await apiRequest(
      `/api/rooms/${current.id}?since=${current.revision}`,
      null,
      state.token,
    );
    if (state.room?.id !== current.id) return;
    if (state.disconnected) {
      state.disconnected = false;
      render();
    }
    if (data.room) applyRoomSnapshot(data.room);
  } catch (err) {
    if (state.room?.id !== current.id) return;
    if (err.status === 404 || err.status === 401) {
      stopPolling();
      state.room = null;
      state.token = '';
      state.screen = 'home';
      setUrlRoom('');
      showToast(err.message || '房间已失效。', true);
      render();
      return;
    }
    if (!state.disconnected) {
      state.disconnected = true;
      render();
    }
  } finally {
    if (state.room) schedulePoll();
  }
}

async function postRoom(endpoint, body = {}) {
  if (!state.room || state.sending) return;
  state.sending = true;
  render();
  try {
    const data = await apiRequest(`/api/rooms/${state.room.id}/${endpoint}`, body, state.token);
    if (data.left) {
      stopPolling();
      state.room = null;
      state.token = '';
      state.screen = 'home';
      clearRoomSession();
      setUrlRoom('');
      showToast('已退出房间。');
      return;
    }
    if (data.room) applyRoomSnapshot(data.room);
  } catch (err) {
    showToast(err.message || '操作失败，请重试。', true);
    if (err.status === 409) void pollRoom();
  } finally {
    state.sending = false;
    render();
  }
}

async function tryResumeRoom(code) {
  const normalized = normalizeCode(code);
  if (!ROOM_CODE_RE.test(normalized)) return false;
  const savedToken = getRoomToken(normalized);
  if (!savedToken) return false;
  try {
    const data = await apiRequest(`/api/rooms/${normalized}`, null, savedToken);
    if (data.room) {
      state.token = savedToken;
      state.requestedRoom = '';
      setUrlRoom(data.room.id);
      applyRoomSnapshot(data.room);
      schedulePoll();
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

async function copyText(text, okMessage = '已复制到剪贴板') {
  try {
    await navigator.clipboard.writeText(text);
    showToast(okMessage);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      showToast(okMessage);
    } catch {
      showToast('请手动长按复制链接。', true);
    }
    ta.remove();
  }
}

// --- Modals ---
function openInviteModal() {
  if (!state.room) return;
  const url = inviteUrl();
  const qr = generateQrSvg(url);
  modalEl.innerHTML = `
    <div class="modal-header">
      <h2 id="modal-title">邀请好友加入房间</h2>
      <button type="button" class="btn btn-sm" data-modal-close>关闭</button>
    </div>
    <div class="form-stack">
      <div class="room-code-box">
        <div>
          <div class="muted small">6 位房间号</div>
          <div class="room-code-value">${esc(state.room.id)}</div>
        </div>
        <button type="button" class="btn btn-sm" data-copy-code="${esc(state.room.id)}">复制房间号</button>
      </div>
      ${qr ? `<div class="qr-wrap">${qr}<span class="muted small">微信或手机相机扫码即可直达本房间</span></div>` : ''}
      <div class="field">
        <label>邀请链接</label>
        <input class="input" type="url" readonly value="${esc(url)}">
      </div>
      <button type="button" class="btn btn-primary btn-block" data-copy-url="${esc(url)}">复制邀请链接发到微信群</button>
    </div>
  `;
  modalEl.showModal();
}

function renderStatsContent(report) {
  const t = report.totals || {};
  const today = report.today || {};
  const decided = (t.goodWins || 0) + (t.evilWins || 0);
  const goodRate = decided > 0 ? Math.round(((t.goodWins || 0) / decided) * 100) : null;

  const recent14 = (report.daily || []).slice(0, 14).reverse();
  const maxGames = Math.max(1, ...recent14.map(d => d.gamesStarted || 0));
  const barsHtml = recent14
    .map(d => {
      const val = d.gamesStarted || 0;
      const pct = val > 0 ? Math.max(12, Math.round((val / maxGames) * 100)) : 0;
      const label = d.date.slice(5);
      return `
        <div class="bar-col" title="${esc(d.date)}：${val} 盘，${d.uniquePlayers} 人">
          <div class="bar-fill ${val === 0 ? 'zero' : ''}" style="height: ${val === 0 ? 4 : Math.round(pct * 0.78)}px;"></div>
          <span class="bar-day">${esc(label.slice(3))}</span>
        </div>
      `;
    })
    .join('');

  const tableRows = (report.daily || [])
    .filter((d, idx) => idx < 7 || d.gamesStarted > 0 || d.roomsCreated > 0 || d.uniquePlayers > 0)
    .map(d => {
      const modeDetail = `${d.fullGamesStarted}/${d.dealerGamesStarted}/${d.offlineGamesStarted}`;
      return `
        <tr>
          <td><strong>${esc(d.date)}</strong>${d.date === report.todayDate ? ' <span class="tag gold">今日</span>' : ''}</td>
          <td>${d.uniquePlayers}</td>
          <td><strong>${d.gamesStarted}</strong> <span class="muted small">(${modeDetail})</span></td>
          <td>${d.roomsCreated}</td>
          <td>${d.gamesFinished} <span class="muted small">(${d.goodWins}蓝/${d.evilWins}红)</span></td>
        </tr>
      `;
    })
    .join('');

  return `
    <div class="stats-kpi-grid">
      <div class="kpi-card">
        <span class="kpi-label">独立使用人数（今日 / 累积）</span>
        <div class="kpi-main">${today.uniquePlayers ?? 0} / ${t.uniquePlayers ?? 0}</div>
        <span class="kpi-sub">累积参战座次 ${t.gamePlayerSeats ?? 0} 人次</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">开局盘数（今日 / 累积）</span>
        <div class="kpi-main">${today.gamesStarted ?? 0} / ${t.gamesStarted ?? 0}</div>
        <span class="kpi-sub">线上 ${t.fullGamesStarted ?? 0} · 面杀 ${t.dealerGamesStarted ?? 0} · 传阅 ${t.offlineGamesStarted ?? 0}</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">创建房间数（今日 / 累积）</span>
        <div class="kpi-main">${today.roomsCreated ?? 0} / ${t.roomsCreated ?? 0}</div>
        <span class="kpi-sub">累积入座 ${t.playerJoins ?? 0} 人次</span>
      </div>
      <div class="kpi-card">
        <span class="kpi-label">完赛盘数与胜率（累积）</span>
        <div class="kpi-main">${t.gamesFinished ?? 0} 盘</div>
        <span class="kpi-sub">${goodRate !== null ? `蓝方 ${t.goodWins} 胜 (${goodRate}%) · 红方 ${t.evilWins} 胜` : '暂无完赛胜负记录'}</span>
      </div>
    </div>
    <div class="rules-section">
      <h3>近 14 天每日开局盘数趋势</h3>
      <div class="stats-bars">${barsHtml}</div>
    </div>
    <div class="rules-section" style="margin-bottom: 0;">
      <h3>每日明细（北京时间 · 盘数括号内为 线上/面杀/传阅）</h3>
      <div class="table-scroll">
        <table class="history-table" style="min-width: 460px;">
          <thead><tr><th>日期</th><th>独立人数</th><th>开局盘数</th><th>建房数</th><th>完赛 (蓝/红)</th></tr></thead>
          <tbody>${tableRows}</tbody>
        </table>
      </div>
    </div>
  `;
}

function formatDuration(sec) {
  if (!sec || sec < 1) return '';
  if (sec < 60) return `${sec} 秒`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s ? `${m} 分 ${s} 秒` : `${m} 分钟`;
}

function buildAvalonCopyText(m) {
  const winText = m.winner === 'good' ? '蓝方获胜' : m.winner === 'evil' ? '红方获胜' : '复盘亮牌';
  const lines = [
    `【阿瓦隆战报】${m.timeText} · ${m.playerCount}人${m.mode === 'dealer' ? '面杀局' : '线上局'}`,
    `结果：${winText}（蓝 ${m.goodScore} : ${m.evilScore} 红）`,
    m.lastEvent ? `说明：${m.lastEvent}` : '',
    '',
    '玩家身份：',
    ...m.players.map(p => `${p.seat}号 ${p.name} - ${p.roleName}（${p.team === 'good' ? '蓝' : '红'}）`),
  ];
  const doneQuests = (m.quests || []).filter(q => q.status !== 'pending');
  if (doneQuests.length) {
    lines.push('', '任务进程：');
    for (const q of doneQuests) {
      const teamText = (q.team || [])
        .map(id => {
          const p = m.players.find(x => x.id === id);
          return p ? `${p.seat}号${p.name}` : id;
        })
        .join('、');
      const countText = q.successCount !== null ? `（${q.successCount}成${q.failCount}败）` : '';
      lines.push(`第${q.round}轮：${q.status === 'success' ? '成功' : '失败'}${countText}${teamText ? ' · 出战：' + teamText : ''}`);
    }
  }
  return lines.filter(Boolean).join('\n');
}

function renderMatchListContent(data) {
  if (!data.matches || data.matches.length === 0) {
    return `<div class="banner"><span>暂无已完赛的对局记录。完整打完一局（或面杀亮牌复盘）后会自动永久归档在这里。</span></div>`;
  }
  return `
    <div class="muted small" style="margin-bottom: 0.65rem;">共归档 <strong>${data.total}</strong> 局完整战报，点击任意一局查看玩家身份与全过程复盘：</div>
    <div class="match-list">
      ${data.matches
        .map(m => {
          const winTag =
            m.winner === 'good'
              ? '<span class="tag good">蓝方胜</span>'
              : m.winner === 'evil'
                ? '<span class="tag evil">红方胜</span>'
                : '<span class="tag gold">复盘</span>';
          const names = m.players.map(p => `${p.seat}号${p.name}(${p.roleName})`).join(' · ');
          return `
            <button type="button" class="match-item" data-match-id="${esc(m.id)}">
              <div class="match-item-head">
                <strong>${esc(m.timeText)} · ${m.playerCount}人${m.mode === 'dealer' ? '面杀' : '线上'}（${m.goodScore}:${m.evilScore}）</strong>
                <div class="btn-row">${winTag}<span class="tag">${esc(m.roomId)}</span></div>
              </div>
              <div class="match-players-line">${esc(names)}</div>
            </button>
          `;
        })
        .join('')}
    </div>
  `;
}

function renderMatchDetailContent(m) {
  const playerById = id => m.players.find(p => p.id === id);
  const winLabel = m.winner === 'good' ? '蓝方获胜' : m.winner === 'evil' ? '红方获胜' : '复盘亮牌';
  const winTone = m.winner === 'good' ? 'good' : m.winner === 'evil' ? 'warn' : 'gold';
  const dur = formatDuration(m.durationSec);

  const playerCards = m.players
    .map(
      p => `
        <div class="player-tile revealed-${p.team}">
          <div class="player-head">
            <span class="seat-num">${p.seat}</span>
            <strong class="seat-name" style="flex:1;">${esc(p.name)}</strong>
          </div>
          <div class="player-badges">
            <span class="tag ${p.team}">${esc(p.roleName)}</span>
          </div>
        </div>
      `,
    )
    .join('');

  const questRows = (m.quests || [])
    .filter(q => q.status !== 'pending')
    .map(q => {
      const team = (q.team || [])
        .map(id => {
          const p = playerById(id);
          return p ? `${p.seat}号${p.name}` : id;
        })
        .join('、');
      const votes = q.successCount !== null ? `${q.successCount}成 / ${q.failCount}败` : '手动记录';
      return `<tr>
        <td>第 ${q.round} 轮</td>
        <td><span class="tag ${q.status === 'success' ? 'good' : 'evil'}">${q.status === 'success' ? '成功' : '失败'}</span></td>
        <td>${esc(votes)}</td>
        <td>${esc(team || '—')}</td>
      </tr>`;
    })
    .join('');

  let proposalTable = '';
  if (m.proposalHistory && m.proposalHistory.length > 0) {
    const headers = m.players.map(p => `<th title="${esc(p.name)}">${p.seat}号</th>`).join('');
    const rows = m.proposalHistory
      .map(item => {
        const leader = playerById(item.leaderId);
        const cells = m.players
          .map(p => {
            const onTeam = item.team.includes(p.id);
            const yes = item.votes[p.id];
            return `<td>${onTeam ? '★' : ''}${yes ? '<span class="vote-yes">赞</span>' : '<span class="vote-no">反</span>'}</td>`;
          })
          .join('');
        return `<tr><td>R${item.round}-${item.attempt}·${leader?.seat ?? ''}号</td>${cells}<td>${item.approved ? '<span class="tag good">通</span>' : '<span class="tag evil">否</span>'}</td></tr>`;
      })
      .join('');
    proposalTable = `
      <div class="rules-section">
        <h3>完整组队与全员投票记录（★ 出战）</h3>
        <div class="table-scroll">
          <table class="history-table">
            <thead><tr><th>轮次·队长</th>${headers}<th>结果</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </div>
    `;
  }

  const ladyLogs = m.lady?.logs?.length
    ? `<div class="rules-section">
        <h3>湖中女神查验记录</h3>
        <div class="muted small">
          ${m.lady.logs
            .map(log => {
              const a = playerById(log.inspectorId);
              const b = playerById(log.targetId);
              return `• 第 ${log.round} 轮：${a?.seat}号 ${esc(a?.name)} 查验了 ${b?.seat}号 ${esc(b?.name)}（${log.team === 'good' ? '蓝方好人' : '红方坏人'}）`;
            })
            .join('<br>')}
        </div>
      </div>`
    : '';

  const assassinHtml = m.assassination?.targetId
    ? `<div class="banner ${m.assassination.hit ? 'warn' : 'good'}" style="margin-bottom: 0.9rem;">
        <span>刺杀环节：<strong>${esc(playerById(m.assassination.assassinId)?.name)}</strong> 指认了 <strong>${esc(playerById(m.assassination.targetId)?.name)}</strong>（${m.assassination.hit ? '命中梅林！' : '未命中梅林'}）</span>
      </div>`
    : '';

  return `
    <div class="btn-row" style="justify-content: space-between; margin-bottom: 0.8rem;">
      <button type="button" class="btn btn-sm" data-modal-tab="history">← 返回对局列表</button>
      <button type="button" class="btn btn-sm btn-primary" data-copy-match>复制微信战报</button>
    </div>
    <div class="banner ${winTone}" style="margin-bottom: 0.9rem;">
      <div>
        <strong>${winLabel} · ${m.playerCount}人${m.mode === 'dealer' ? '面杀局' : '线上局'}（蓝 ${m.goodScore} : ${m.evilScore} 红）</strong>
        <div class="small muted">${esc(m.timeText)}${dur ? ` · 用时 ${dur}` : ''} · 房间 ${esc(m.roomId)}</div>
        <div class="small" style="margin-top:0.2rem;">${esc(m.lastEvent || '')}</div>
      </div>
    </div>
    ${assassinHtml}
    <div class="rules-section">
      <h3>全员身份（${m.playerCount} 人）</h3>
      <div class="players-grid">${playerCards}</div>
    </div>
    ${
      questRows
        ? `<div class="rules-section">
            <h3>任务结果</h3>
            <div class="table-scroll">
              <table class="history-table" style="min-width: 360px;">
                <thead><tr><th>轮次</th><th>结果</th><th>票数</th><th>出战队员</th></tr></thead>
                <tbody>${questRows}</tbody>
              </table>
            </div>
          </div>`
        : ''
    }
    ${proposalTable}
    ${ladyLogs}
  `;
}

let activeMatchDetail = null;

function renderModalTabs(activeTab) {
  return `
    <div class="modal-tabs" role="tablist">
      <button type="button" class="modal-tab ${activeTab === 'stats' ? 'active' : ''}" data-modal-tab="stats">数据统计</button>
      <button type="button" class="modal-tab ${activeTab === 'history' ? 'active' : ''}" data-modal-tab="history">对局记录</button>
    </div>
  `;
}

async function openStatsModal(tab = 'stats') {
  activeMatchDetail = null;
  modalEl.innerHTML = `
    <div class="modal-header">
      <h2 id="modal-title">阿瓦隆战绩与复盘</h2>
      <button type="button" class="btn btn-sm" data-modal-close>关闭</button>
    </div>
    ${renderModalTabs(tab)}
    <p class="muted">正在加载数据…</p>
  `;
  if (!modalEl.open) modalEl.showModal();
  try {
    if (tab === 'history') {
      const data = await apiRequest('/api/matches?limit=30');
      modalEl.innerHTML = `
        <div class="modal-header">
          <h2 id="modal-title">阿瓦隆战绩与复盘</h2>
          <div class="btn-row">
            <button type="button" class="btn btn-sm" data-modal-tab="history">刷新</button>
            <button type="button" class="btn btn-sm" data-modal-close>关闭</button>
          </div>
        </div>
        ${renderModalTabs('history')}
        ${renderMatchListContent(data)}
      `;
    } else {
      const report = await apiRequest('/api/stats?days=30');
      modalEl.innerHTML = `
        <div class="modal-header">
          <h2 id="modal-title">阿瓦隆战绩与复盘</h2>
          <div class="btn-row">
            <button type="button" class="btn btn-sm" data-modal-tab="stats">刷新</button>
            <button type="button" class="btn btn-sm" data-modal-close>关闭</button>
          </div>
        </div>
        ${renderModalTabs('stats')}
        ${renderStatsContent(report)}
      `;
    }
  } catch (err) {
    modalEl.innerHTML = `
      <div class="modal-header">
        <h2 id="modal-title">阿瓦隆战绩与复盘</h2>
        <button type="button" class="btn btn-sm" data-modal-close>关闭</button>
      </div>
      ${renderModalTabs(tab)}
      <div class="banner warn"><span>${esc(err.message || '暂时无法获取数据。')}</span></div>
    `;
  }
}

async function openMatchDetail(matchId) {
  modalEl.innerHTML = `
    <div class="modal-header">
      <h2 id="modal-title">对局过程复盘</h2>
      <button type="button" class="btn btn-sm" data-modal-close>关闭</button>
    </div>
    <p class="muted">正在加载对局详情…</p>
  `;
  if (!modalEl.open) modalEl.showModal();
  try {
    const data = await apiRequest('/api/matches/' + encodeURIComponent(matchId));
    activeMatchDetail = data.match;
    modalEl.innerHTML = `
      <div class="modal-header">
        <h2 id="modal-title">对局过程复盘</h2>
        <button type="button" class="btn btn-sm" data-modal-close>关闭</button>
      </div>
      ${renderMatchDetailContent(data.match)}
    `;
  } catch (err) {
    modalEl.innerHTML = `
      <div class="modal-header">
        <h2 id="modal-title">对局过程复盘</h2>
        <button type="button" class="btn btn-sm" data-modal-close>关闭</button>
      </div>
      <div class="banner warn"><span>${esc(err.message || '加载对局详情失败。')}</span></div>
      <div style="margin-top:0.8rem;"><button type="button" class="btn btn-sm" data-modal-tab="history">← 返回对局列表</button></div>
    `;
  }
}

function openRulesModal() {
  const rows = Object.entries(BOARD_CONFIGS)
    .map(([count, cfg]) => {
      const qs = cfg.quests.map((n, i) => (cfg.twoFailsOnFourth && i === 3 ? `${n}*` : String(n))).join(' - ');
      return `<tr><td><strong>${count} 人</strong></td><td>${cfg.good} 蓝 / ${cfg.evil} 红</td><td>${qs}</td></tr>`;
    })
    .join('');

  const roleCards = ['merlin', 'percival', 'servant', 'assassin', 'morgana', 'mordred', 'oberon', 'minion']
    .map(id => {
      const r = ROLES[id];
      const tone = r.team === 'good' ? 'good' : 'evil';
      return `
        <div class="role-guide-item">
          <div class="role-header">
            <strong>${esc(r.name)} <span class="muted small">${esc(r.en)}</span></strong>
            <span class="tag ${tone}">${r.team === 'good' ? '蓝方好人' : '红方坏人'}</span>
          </div>
          <div class="muted small">${esc(r.desc)}</div>
        </div>
      `;
    })
    .join('');

  modalEl.innerHTML = `
    <div class="modal-header">
      <h2 id="modal-title">阿瓦隆规则与角色图鉴</h2>
      <button type="button" class="btn btn-sm" data-modal-close>关闭</button>
    </div>
    <div class="rules-section">
      <h3>核心胜负规则</h3>
      <div class="muted small">
        • <strong>5 轮任务五局三胜</strong>：每轮由当前队长提名出战队员，全员同时表决；赞成票<strong>严格超过半数</strong>才出发。<br>
        • <strong>连续 5 次组队否决</strong>：同一轮内若连续 5 次组队投票未通过，红方直接获胜。<br>
        • <strong>秘密执行任务</strong>：蓝方只能出「成功」，红方可选「成功」或「失败」。通常出现 1 张失败票即任务失败；<strong>7 人及以上第 4 轮任务（标有 *）需 2 张失败票才算失败</strong>。<br>
        • <strong>最终刺杀</strong>：蓝方率先赢下 3 次任务后，刺客有一次机会指认梅林；刺中则红方逆转胜利，否则蓝方获胜。<br>
        • <strong>湖中女神（可选）</strong>：初始由首任队长的上一位持有，在第 2、3、4 轮任务结束后查验一名未持有过女神的玩家阵营（仅查验者本人可见），随后女神移交被查验者。
      </div>
    </div>
    <div class="rules-section">
      <h3>5–10 人标准人数配置</h3>
      <div class="table-scroll">
        <table class="history-table" style="min-width: 320px;">
          <thead><tr><th>总人数</th><th>阵营配比</th><th>5 轮任务人数（* 为双败保护）</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </div>
    <div class="rules-section">
      <h3>角色与视野速查</h3>
      <div class="role-guide-list">${roleCards}</div>
    </div>
  `;
  modalEl.showModal();
}

// --- Render Helpers ---
function renderTopbar() {
  if (state.room) {
    topbarRoomBtn.hidden = false;
    topbarRoomBtn.textContent = `房间 ${state.room.id}`;
  } else {
    topbarRoomBtn.hidden = true;
  }
}

function renderRolePreview(count, options) {
  const clamped = Math.max(5, Math.min(10, count));
  const built = buildRoleDeck(clamped, options);
  const board = BOARD_CONFIGS[clamped];
  const questText = board.quests
    .map((n, idx) => (board.twoFailsOnFourth && idx === 3 ? `${n}*(2败)` : String(n)))
    .join(' / ');

  if (built.error) {
    return `<div class="banner warn"><span>${esc(built.error)}</span></div>`;
  }
  return `
    <div class="banner">
      <div>
        <div><strong>${clamped} 人板子</strong>：${board.good} 蓝 vs ${board.evil} 红 · 任务人数 ${esc(questText)}</div>
        <div class="muted small">角色：${esc(roleSummaryText(built.deck))}${options.ladyOfTheLake ? ' · 开启湖中女神' : ''}</div>
      </div>
    </div>
  `;
}

function renderSecretIdentityCard(g) {
  const me = g.self;
  const roleMeta = ROLES[me.role];
  const teamLabel = me.team === 'good' ? '蓝方 · 亚瑟忠臣阵营' : '红方 · 莫德雷德爪牙阵营';
  const myLadyLogs = (g.lady?.logs || []).filter(log => log.team !== null && log.inspectorId === me.id);

  if (!state.secretVisible) {
    return `
      <section class="card secret-card">
        <button type="button" class="secret-toggle" data-action="toggle-secret">
          <div>
            <strong>我的身份与视野（已防偷窥隐藏）</strong>
            <div class="muted small">你是 ${me.seat} 号位「${esc(me.name)}」，点击此处展开查看底牌</div>
          </div>
          <span class="tag gold">点击查看</span>
        </button>
      </section>
    `;
  }

  const visionRows = me.vision.known.length
    ? me.vision.known
        .map(
          item => `
            <div class="vision-item">
              <span><strong>${item.seat} 号 · ${esc(item.name)}</strong></span>
              <span class="tag ${item.tone}">${esc(item.tag)}</span>
            </div>
          `,
        )
        .join('')
    : `<div class="muted small">你在开局视野中看不到其他玩家。</div>`;

  const hintsHtml = me.vision.hints
    .map(h => `<div class="muted small">• ${esc(h)}</div>`)
    .join('');

  const ladyHtml = myLadyLogs.length
    ? `
      <div class="vision-list">
        <div class="small"><strong>你的湖中女神查验结果：</strong></div>
        ${myLadyLogs
          .map(log => {
            const target = g.players.find(p => p.id === log.targetId);
            return `
              <div class="vision-item">
                <span>第 ${log.round} 轮查验：${target ? `${target.seat} 号 ${esc(target.name)}` : ''}</span>
                <span class="tag ${log.team}">${log.team === 'good' ? '蓝方好人' : '红方坏人'}</span>
              </div>
            `;
          })
          .join('')}
      </div>
    `
    : '';

  return `
    <section class="card secret-card">
      <button type="button" class="secret-toggle" data-action="toggle-secret">
        <div>
          <strong>我的身份与视野（已展开）</strong>
          <div class="muted small">看完请随时点击此处收起，避免旁边玩家看到屏幕</div>
        </div>
        <span class="tag">点击隐藏</span>
      </button>
      <div class="secret-body ${me.team}">
        <div class="role-header">
          <div>
            <h2 class="role-name">${esc(roleMeta.name)} <span class="muted small">${esc(roleMeta.en)}</span></h2>
          </div>
          <span class="tag ${me.team}">${teamLabel}</span>
        </div>
        <div class="small">${esc(roleMeta.desc)}</div>
        <div class="vision-list">
          <div class="small"><strong>开局视野线索：</strong></div>
          ${visionRows}
        </div>
        ${hintsHtml}
        ${ladyHtml}
      </div>
    </section>
  `;
}

// --- Screen Renderers ---
function renderHome() {
  const lastSession = readSession();
  const isLocalStatic =
    ['127.0.0.1', 'localhost'].includes(location.hostname) && location.port === '8765';
  const prefilledCode = state.requestedRoom || '';

  let serverBanner = '';
  if (state.onlineAvailable === false) {
    if (isLocalStatic) {
      const target = `http://127.0.0.1:8767/${prefilledCode ? '?room=' + prefilledCode : ''}`;
      serverBanner = `
        <div class="banner gold">
          <span>本地静态预览未包含联机 API，请通过本地联机服务打开（端口 8767）。</span>
          <a class="btn btn-sm btn-primary" href="${esc(target)}">打开联机大厅</a>
        </div>
      `;
    } else {
      serverBanner = `
        <div class="banner">
          <span>${esc(state.serverError)} 你仍可直接使用下方的<strong>单机传阅发牌器</strong>离线开局。</span>
        </div>
      `;
    }
  }

  const resumeBanner =
    state.onlineAvailable && lastSession?.id && getRoomToken(lastSession.id) && !prefilledCode
      ? `
        <div class="banner gold">
          <span>检测到你上次所在的联机房间 <strong>${esc(lastSession.id)}</strong></span>
          <button type="button" class="btn btn-sm btn-primary" data-action="resume-room" data-code="${esc(lastSession.id)}">快速回到房间</button>
        </div>
      `
      : '';

  const onlineDisabled = state.onlineAvailable === false ? 'disabled' : '';

  const joinCard = `
    <section class="card">
      <h2 class="card-title">
        <span>加入房间</span>
        <span class="tag gold">输入 6 位房间号</span>
      </h2>
      <form class="form-stack" id="join-form">
        <div class="field">
          <label for="join-code">房间号</label>
          <input id="join-code" name="room" class="input input-code" type="text" maxlength="6" placeholder="例如 K7M3P9" value="${esc(prefilledCode)}" autocomplete="off" required ${onlineDisabled}>
        </div>
        <div class="field">
          <label for="join-name">你的昵称</label>
          <input id="join-name" name="name" class="input" type="text" maxlength="16" placeholder="输入在桌上显示的名字" value="${esc(state.nickname)}" autocomplete="nickname" required ${onlineDisabled}>
        </div>
        <button type="submit" class="btn btn-primary btn-block" ${onlineDisabled || state.sending ? 'disabled' : ''}>
          ${state.sending ? '正在加入…' : '加入联机房间'}
        </button>
      </form>
    </section>
  `;

  const createCard = `
    <section class="card">
      <h2 class="card-title">
        <span>创建联机房间</span>
        <span class="tag">5–10 人</span>
      </h2>
      <form class="form-stack" id="create-form">
        <div class="field">
          <label for="create-name">房主昵称</label>
          <input id="create-name" name="name" class="input" type="text" maxlength="16" placeholder="输入你的昵称" value="${esc(state.nickname)}" autocomplete="nickname" required ${onlineDisabled}>
        </div>
        <div class="field">
          <label>选择默认玩法（建房后仍可切换）</label>
          <div class="mode-switch">
            <button type="button" class="mode-option ${state.createMode === 'full' ? 'active' : ''}" data-action="pick-create-mode" data-mode="full">
              <strong>完整线上局</strong>
              <span>组队、全员公投、匿名任务、湖中女神、刺杀</span>
            </button>
            <button type="button" class="mode-option ${state.createMode === 'dealer' ? 'active' : ''}" data-action="pick-create-mode" data-mode="dealer">
              <strong>面杀发牌助手</strong>
              <span>手机扫码看身份视野 + 匿名任务出牌，口头讨论</span>
            </button>
          </div>
        </div>
        <button type="submit" class="btn btn-primary btn-block" ${onlineDisabled || state.sending ? 'disabled' : ''}>
          ${state.sending ? '正在创建…' : '创建房间并生成邀请码'}
        </button>
      </form>
    </section>
  `;

  appEl.innerHTML = `
    <section class="hero">
      <div class="hero-badge">THE RESISTANCE · AVALON</div>
      <h1>圆桌迷局 · 阿瓦隆</h1>
      <p>5–10 人多人联机与线下微信面杀发牌助手。服务端严格隔离隐秘身份与匿名任务票，发链接或扫码即可入座。</p>
    </section>
    ${serverBanner}
    ${resumeBanner}
    <div class="home-grid">
      ${prefilledCode ? joinCard + createCard : createCard + joinCard}
    </div>
    <section class="card">
      <div class="card-title">
        <span>单机传阅发牌器</span>
        <span class="tag good">零网络离线可用</span>
      </div>
      <p class="muted" style="margin: 0 0 0.85rem;">
        聚会没有网络或只想用一台手机发牌？直接输入 5–10 位玩家昵称，大家轮流点击查看自己的身份与视野，无需联机服务器。
      </p>
      <button type="button" class="btn" data-action="open-passplay">打开单机传阅发牌器 →</button>
    </section>
  `;
}

function renderLobby() {
  const room = state.room;
  const isOwner = room.you === room.owner;
  const count = room.members.length;
  const url = inviteUrl(room);
  const qr = generateQrSvg(url);
  const canStart = isOwner && count >= 5 && count <= 10 && room.configValid && !state.sending;

  const seatsHtml = room.members
    .map((m, idx) => {
      const isMe = m.id === room.you;
      const isHost = m.id === room.owner;
      return `
        <li class="seat-item ${isMe ? 'is-me' : ''}">
          <div class="seat-left">
            <span class="seat-num">${m.seat}</span>
            <i class="presence-dot ${m.online !== false ? 'online' : ''}" title="${m.online !== false ? '在线' : '暂离/掉线'}"></i>
            <span class="seat-name">${esc(m.name)}</span>
            ${isHost ? '<span class="tag gold">房主</span>' : ''}
            ${isMe ? '<span class="tag">你</span>' : ''}
          </div>
          ${
            isOwner
              ? `<div class="seat-controls">
                  <button type="button" class="icon-btn" title="向前调座" data-action="reorder" data-id="${esc(m.id)}" data-dir="up" ${idx === 0 || state.sending ? 'disabled' : ''}>↑</button>
                  <button type="button" class="icon-btn" title="向后调座" data-action="reorder" data-id="${esc(m.id)}" data-dir="down" ${idx === count - 1 || state.sending ? 'disabled' : ''}>↓</button>
                  ${!isHost ? `<button type="button" class="icon-btn" title="移除玩家" data-action="kick" data-id="${esc(m.id)}" ${state.sending ? 'disabled' : ''}>✕</button>` : ''}
                </div>`
              : ''
          }
        </li>
      `;
    })
    .join('');

  const opt = room.options;
  const toggleDisabled = !isOwner || state.sending ? 'disabled' : '';

  appEl.innerHTML = `
    ${state.disconnected ? '<div class="banner warn"><span>网络连接暂时中断，正在自动重连…</span></div>' : ''}
    <section class="card">
      <div class="lobby-top">
        <div class="form-stack">
          <div>
            <div class="muted small">把房间号或邀请链接发到微信群，好友点开即可入座</div>
            <div class="room-code-box" style="margin-top: 0.45rem;">
              <div>
                <div class="muted small">房间号</div>
                <div class="room-code-value">${esc(room.id)}</div>
              </div>
              <button type="button" class="btn btn-sm" data-copy-code="${esc(room.id)}">复制号码</button>
            </div>
          </div>
          <div class="btn-row">
            <button type="button" class="btn btn-primary" data-copy-url="${esc(url)}">复制邀请链接</button>
            <button type="button" class="btn" data-action="open-invite">放大二维码</button>
            <button type="button" class="btn btn-ghost" data-action="leave-room" ${state.sending ? 'disabled' : ''}>退出房间</button>
          </div>
        </div>
        ${qr ? `<div class="qr-wrap">${qr}<span class="muted small">面对面微信扫码进房</span></div>` : ''}
      </div>
    </section>

    <section class="card">
      <h2 class="card-title">
        <span>圆桌座位（${count} / 10 人）</span>
        <span class="muted small">${isOwner ? '可用 ↑↓ 按真实围坐顺时针排座' : '等待房主调整座位并开局'}</span>
      </h2>
      <ul class="seat-list">${seatsHtml}</ul>
      ${count < 5 ? `<p class="muted small" style="margin: 0.7rem 0 0;">至少需要 5 名玩家才能开始，还差 <strong>${5 - count}</strong> 人。</p>` : ''}
    </section>

    <section class="card form-stack">
      <h2 class="card-title" style="margin-bottom: 0;">
        <span>局内模式与角色板子</span>
        ${isOwner ? `<button type="button" class="btn btn-sm" data-action="config-recommend" ${state.sending ? 'disabled' : ''}>恢复推荐配置</button>` : '<span class="muted small">仅房主可调整</span>'}
      </h2>
      <div class="mode-switch">
        <button type="button" class="mode-option ${room.mode === 'full' ? 'active' : ''}" data-action="config-mode" data-mode="full" ${toggleDisabled}>
          <strong>完整线上局</strong>
          <span>全流程组队、公投亮票、匿名任务、湖中女神与刺杀</span>
        </button>
        <button type="button" class="mode-option ${room.mode === 'dealer' ? 'active' : ''}" data-action="config-mode" data-mode="dealer" ${toggleDisabled}>
          <strong>面杀发牌助手</strong>
          <span>仅手机发身份视野 + 按需发起匿名任务投票，还原公众号体验</span>
        </button>
      </div>
      <div>
        <div class="muted small" style="margin-bottom: 0.45rem;">特殊角色与扩展（梅林、刺客默认必选，其余空位由忠臣/爪牙补齐）</div>
        <div class="chip-grid">
          <span class="chip on good locked">✓ 梅林（必选）</span>
          <span class="chip on evil locked">✓ 刺客（必选）</span>
          <button type="button" class="chip ${opt.percival ? 'on good' : ''}" data-action="config-opt" data-key="percival" ${toggleDisabled}>${opt.percival ? '✓' : '+'} 派西维尔</button>
          <button type="button" class="chip ${opt.morgana ? 'on evil' : ''}" data-action="config-opt" data-key="morgana" ${toggleDisabled}>${opt.morgana ? '✓' : '+'} 莫甘娜</button>
          <button type="button" class="chip ${opt.mordred ? 'on evil' : ''}" data-action="config-opt" data-key="mordred" ${toggleDisabled}>${opt.mordred ? '✓' : '+'} 莫德雷德</button>
          <button type="button" class="chip ${opt.oberon ? 'on evil' : ''}" data-action="config-opt" data-key="oberon" ${toggleDisabled}>${opt.oberon ? '✓' : '+'} 奥伯伦</button>
          ${
            room.mode === 'full'
              ? `<button type="button" class="chip ${opt.ladyOfTheLake ? 'on gold' : ''}" data-action="config-opt" data-key="ladyOfTheLake" ${toggleDisabled}>${opt.ladyOfTheLake ? '✓' : '+'} 湖中女神</button>`
              : ''
          }
        </div>
      </div>
      ${renderRolePreview(count, opt)}
      ${
        isOwner
          ? `<button type="button" class="btn btn-primary btn-block" data-action="start-game" ${canStart ? '' : 'disabled'}>
              ${count < 5 ? `还差 ${5 - count} 人即可开局` : room.configValid ? '开始发牌' : '请先调整合法的角色配置'}
            </button>`
          : `<div class="banner"><span>准备就绪，等待房主点击「开始发牌」…</span></div>`
      }
    </section>
  `;
}

function renderQuestTrack(g) {
  const nodes = g.quests
    .map((q, idx) => {
      const isCurrent = !g.isGameOver && idx === g.round;
      const cls = ['quest-node', q.status !== 'pending' ? q.status : '', isCurrent ? 'current' : '']
        .filter(Boolean)
        .join(' ');
      let meta = q.failsRequired > 1 ? '需 2 败' : '需 1 败';
      if (q.status === 'success') {
        meta = q.successCount !== null ? `成功 (${q.successCount}成${q.failCount}败)` : '任务成功';
      } else if (q.status === 'fail') {
        meta = q.failCount !== null ? `失败 (${q.successCount}成${q.failCount}败)` : '任务失败';
      }
      return `
        <div class="${cls}">
          <div class="quest-round">第 ${q.round} 轮</div>
          <div class="quest-size">${q.teamSize} 人</div>
          <div class="quest-meta">${meta}</div>
        </div>
      `;
    })
    .join('');

  const rejectDots =
    g.mode === 'full'
      ? `
        <div class="reject-track">
          <span>蓝方 <strong>${g.goodScore}</strong> : <strong>${g.evilScore}</strong> 红方</span>
          <span class="reject-dots" title="同一轮连续 5 次组队否决，红方直接获胜">
            连续否决 ${g.rejectedCount}/5
            ${Array.from({ length: 5 }, (_, i) =>
              `<i class="reject-dot ${i < g.rejectedCount ? 'filled' : ''} ${i === 4 ? 'danger' : ''}"></i>`
            ).join('')}
          </span>
        </div>
      `
      : `
        <div class="reject-track">
          <span>面杀发牌助手模式 · 蓝方 <strong>${g.goodScore}</strong> : <strong>${g.evilScore}</strong> 红方</span>
          <span>共 ${g.players.length} 人 · ${esc(roleSummaryText(g.activeRoles))}</span>
        </div>
      `;

  return `
    <section class="card">
      <div class="quest-track">${nodes}</div>
      ${rejectDots}
    </section>
  `;
}

function renderActionPanel(g, isOwner) {
  const me = g.self;
  const playerById = id => g.players.find(p => p.id === id);

  if (g.phase === 'gameover') {
    const title =
      g.winner === 'good'
        ? '蓝方（亚瑟忠臣）获胜！'
        : g.winner === 'evil'
          ? '红方（莫德雷德爪牙）获胜！'
          : '本局复盘 · 全员身份已亮明';
    const bannerTone = g.winner === 'good' ? 'good' : g.winner === 'evil' ? 'warn' : 'gold';
    const assassinLine = g.assassination?.targetId
      ? `<div class="small">刺杀结果：${esc(playerById(g.assassination.assassinId)?.name)} 指认了 ${esc(playerById(g.assassination.targetId)?.name)}（${g.assassination.hit ? '命中梅林！' : '未命中梅林'}）</div>`
      : '';
    return `
      <section class="card action-box form-stack">
        <div class="banner ${bannerTone}">
          <div>
            <strong style="font-size: 1.08rem;">${title}</strong>
            <div class="small" style="margin-top: 0.25rem;">${esc(g.lastEvent)}</div>
            ${assassinLine}
          </div>
        </div>
        ${
          isOwner
            ? `<button type="button" class="btn btn-primary btn-block" data-action="reset-room" ${state.sending ? 'disabled' : ''}>返回房间大厅（原班人马再来一局）</button>`
            : `<div class="muted small">等待房主点击返回大厅开启下一局。</div>`
        }
      </section>
    `;
  }

  if (g.phase === 'propose') {
    const leader = playerById(g.leaderId);
    const quest = g.quests[g.round];
    const isLeader = g.leaderId === me.id;
    if (isLeader) {
      const picked = state.selectedTeam.length;
      const ready = picked === quest.teamSize && !state.sending;
      return `
        <section class="card action-box form-stack">
          <h2 class="card-title" style="margin-bottom: 0;">
            <span>你是第 ${quest.round} 轮队长 · 请组建出战队伍</span>
            <span class="tag gold">已选 ${picked} / ${quest.teamSize}</span>
          </h2>
          <p class="muted small" style="margin: 0;">点击下方圆桌上的玩家卡片选择 <strong>${quest.teamSize}</strong> 名出战队员（可包含自己）。</p>
          <button type="button" class="btn btn-primary btn-block" data-action="submit-propose" ${ready ? '' : 'disabled'}>
            ${ready ? '提交本轮出战队伍' : `请再选择 ${Math.max(0, quest.teamSize - picked)} 名队员`}
          </button>
        </section>
      `;
    }
    return `
      <section class="card action-box">
        <h2 class="card-title" style="margin-bottom: 0.35rem;">第 ${quest.round} 轮 · 队长组队中</h2>
        <p class="muted" style="margin: 0;">等待队长 <strong>${leader.seat} 号 ${esc(leader.name)}</strong> 选择 <strong>${quest.teamSize}</strong> 名队员执行任务…</p>
      </section>
    `;
  }

  if (g.phase === 'vote') {
    const prop = g.proposal;
    const leader = playerById(prop.leaderId);
    const teamTags = prop.team
      .map(id => {
        const p = playerById(id);
        return `<span class="tag gold">${p.seat}号 ${esc(p.name)}</span>`;
      })
      .join('');
    const votedCount = prop.votedIds.length;
    const total = g.players.length;
    const pendingNames = g.players
      .filter(p => !prop.votedIds.includes(p.id))
      .map(p => `${p.seat}号${p.name}`)
      .join('、');

    if (prop.yourVote !== null) {
      return `
        <section class="card action-box form-stack">
          <h2 class="card-title" style="margin-bottom: 0;">
            <span>第 ${prop.round} 轮组队公投（第 ${prop.attempt}/5 次提议）</span>
            <span class="tag">${votedCount} / ${total} 已投票</span>
          </h2>
          <div class="proposed-team">${teamTags}</div>
          <div class="banner">
            <span>你已投出 <strong>${prop.yourVote ? '赞成出发' : '反对否决'}</strong>，等待其余玩家：${esc(pendingNames || '即将亮票…')}</span>
          </div>
        </section>
      `;
    }

    return `
      <section class="card action-box form-stack">
        <h2 class="card-title" style="margin-bottom: 0;">
          <span>第 ${prop.round} 轮组队公投（第 ${prop.attempt}/5 次提议）</span>
          <span class="tag">${votedCount} / ${total} 已投</span>
        </h2>
        <div class="muted small">队长 <strong>${leader.seat} 号 ${esc(leader.name)}</strong> 提议以下队员出战：</div>
        <div class="proposed-team">${teamTags}</div>
        <div class="btn-row-2">
          <button type="button" class="btn btn-good vote-card-btn" data-action="submit-vote" data-approve="true" ${state.sending ? 'disabled' : ''}>
            <strong>赞成出发</strong>
            <span>同意此阵容执行任务</span>
          </button>
          <button type="button" class="btn btn-evil vote-card-btn" data-action="submit-vote" data-approve="false" ${state.sending ? 'disabled' : ''}>
            <strong>反对否决</strong>
            <span>换下一位队长重新组队</span>
          </button>
        </div>
      </section>
    `;
  }

  if (g.phase === 'quest' || g.phase === 'dealer_quest') {
    const run = g.questRun;
    const onTeam = run.team.includes(me.id);
    const teamTags = run.team
      .map(id => {
        const p = playerById(id);
        const done = run.votedIds.includes(id);
        return `<span class="tag ${done ? 'good' : 'gold'}">${p.seat}号 ${esc(p.name)} ${done ? '✓' : '…'}</span>`;
      })
      .join('');

    const cancelBtn =
      g.phase === 'dealer_quest' && isOwner
        ? `<button type="button" class="btn btn-sm btn-ghost" data-action="dealer-cancel-quest" ${state.sending ? 'disabled' : ''}>取消本次投票</button>`
        : '';

    if (onTeam && !run.youVoted) {
      return `
        <section class="card action-box form-stack">
          <h2 class="card-title" style="margin-bottom: 0;">
            <span>第 ${run.round} 轮任务 · 你已出战</span>
            ${cancelBtn || `<span class="tag gold">${run.votedIds.length} / ${run.team.length} 已出牌</span>`}
          </h2>
          <p class="muted small" style="margin: 0;">请秘密打出你的任务牌（出牌后全程匿名洗牌公布）：${run.failsRequired > 1 ? ' <strong>本轮需 2 张失败票才会破坏任务</strong>' : ''}</p>
          <div class="btn-row-2">
            <button type="button" class="btn btn-good vote-card-btn" data-action="submit-quest" data-choice="success" ${state.sending ? 'disabled' : ''}>
              <strong>任务成功</strong>
              <span>蓝方与红方皆可打出</span>
            </button>
            <button type="button" class="btn btn-evil vote-card-btn" data-action="submit-quest" data-choice="fail" ${!run.canFail || state.sending ? 'disabled' : ''}>
              <strong>任务失败</strong>
              <span>${run.canFail ? '红方专属 · 破坏本次任务' : '蓝方阵营不可投失败'}</span>
            </button>
          </div>
        </section>
      `;
    }

    return `
      <section class="card action-box form-stack">
        <h2 class="card-title" style="margin-bottom: 0;">
          <span>第 ${run.round} 轮秘密任务进行中</span>
          ${cancelBtn || `<span class="tag">${run.votedIds.length} / ${run.team.length} 已出牌</span>`}
        </h2>
        <div class="proposed-team">${teamTags}</div>
        <div class="muted small">
          ${onTeam ? '你已秘密出牌，等待其余出战队员完成…' : '等待出战队员秘密投票，完成后将匿名公布成败票数。'}
        </div>
      </section>
    `;
  }

  if (g.phase === 'lady') {
    const holder = playerById(g.lady.holderId);
    const isHolder = g.lady.holderId === me.id;
    if (isHolder) {
      const target = playerById(state.selectedTarget);
      return `
        <section class="card action-box form-stack">
          <h2 class="card-title" style="margin-bottom: 0;">
            <span>湖中女神 · 请选择查验目标</span>
            <span class="tag gold">仅你可见结果</span>
          </h2>
          <p class="muted small" style="margin: 0;">点击下方圆桌中一位<strong>从未持有过湖中女神</strong>的玩家，查看其真实阵营（好人/坏人）。</p>
          <button type="button" class="btn btn-primary btn-block" data-action="submit-lady" ${!target || state.sending ? 'disabled' : ''}>
            ${target ? `确认查验 ${target.seat} 号 ${esc(target.name)}` : '请先在下方点击一名玩家'}
          </button>
        </section>
      `;
    }
    return `
      <section class="card action-box">
        <h2 class="card-title" style="margin-bottom: 0.35rem;">湖中女神查验中</h2>
        <p class="muted" style="margin: 0;">等待湖中女神持有者 <strong>${holder.seat} 号 ${esc(holder.name)}</strong> 选择一名玩家查验阵营…</p>
      </section>
    `;
  }

  if (g.phase === 'assassinate') {
    const assassin = playerById(g.assassination.assassinId);
    const isAssassin = g.assassination.assassinId === me.id;
    if (isAssassin) {
      const target = playerById(state.selectedTarget);
      return `
        <section class="card action-box form-stack">
          <h2 class="card-title" style="margin-bottom: 0;">
            <span>最终时刻 · 刺杀梅林</span>
            <span class="tag evil">一剑定胜负</span>
          </h2>
          <p class="muted small" style="margin: 0;">蓝方已完成 3 次任务！请与红方商议后，点击下方玩家指认你认为的<strong>梅林</strong>。</p>
          <button type="button" class="btn btn-evil btn-block" data-action="submit-assassinate" ${!target || state.sending ? 'disabled' : ''}>
            ${target ? `确认刺杀 ${target.seat} 号 ${esc(target.name)}` : '请先在下方点击刺杀目标'}
          </button>
        </section>
      `;
    }
    return `
      <section class="card action-box">
        <h2 class="card-title" style="margin-bottom: 0.35rem;">最终刺杀阶段</h2>
        <p class="muted" style="margin: 0;">蓝方已赢下 3 场任务！等待刺客 <strong>${assassin.seat} 号 ${esc(assassin.name)}</strong> 指认梅林…</p>
      </section>
    `;
  }

  // Dealer mode idle board
  if (g.phase === 'dealer') {
    const quest = g.quests[g.round];
    if (isOwner) {
      const picked = state.selectedTeam.length;
      const ready = quest && picked === quest.teamSize && !state.sending;
      return `
        <section class="card action-box form-stack">
          <h2 class="card-title" style="margin-bottom: 0;">
            <span>房主面杀控制台 · 第 ${quest ? quest.round : 5} 轮</span>
            ${quest ? `<span class="tag gold">匿名任务已选 ${picked} / ${quest.teamSize}</span>` : ''}
          </h2>
          <p class="muted small" style="margin: 0;">
            讨论和公投可在线下口头完成；到了执行任务时，勾选下方出战的 <strong>${quest?.teamSize ?? 0}</strong> 名玩家，即可在各自手机上秘密出牌！
          </p>
          <button type="button" class="btn btn-primary btn-block" data-action="dealer-start-quest" ${ready ? '' : 'disabled'}>
            ${ready ? `发起第 ${quest.round} 轮匿名任务投票` : `请先在下方点击 ${quest?.teamSize ?? 0} 名出战玩家`}
          </button>
          <div class="btn-row">
            <button type="button" class="btn btn-sm" data-action="dealer-record" data-result="success" ${!quest || state.sending ? 'disabled' : ''}>手动记第 ${quest?.round ?? ''} 轮成功</button>
            <button type="button" class="btn btn-sm" data-action="dealer-record" data-result="fail" ${!quest || state.sending ? 'disabled' : ''}>手动记第 ${quest?.round ?? ''} 轮失败</button>
            <button type="button" class="btn btn-sm" data-action="dealer-assassinate" ${state.sending ? 'disabled' : ''}>进入刺杀阶段</button>
            <button type="button" class="btn btn-sm btn-ghost" data-action="dealer-reveal" ${state.sending ? 'disabled' : ''}>结束并亮出全部身份</button>
          </div>
        </section>
      `;
    }
    return `
      <section class="card action-box">
        <h2 class="card-title" style="margin-bottom: 0.35rem;">面杀讨论进行中</h2>
        <p class="muted" style="margin: 0;">请查看上方自己的身份与视野参与桌边发言。当需要秘密投任务票时，房主发起后本页会自动弹出出牌按钮。</p>
      </section>
    `;
  }

  return '';
}

function renderPlayersGrid(g, isOwner) {
  const me = g.self;
  const pickTeamMode =
    (g.phase === 'propose' && g.leaderId === me.id) ||
    (g.phase === 'dealer' && isOwner);
  const pickLadyMode = g.phase === 'lady' && g.lady.holderId === me.id;
  const pickAssassinMode = g.phase === 'assassinate' && g.assassination?.assassinId === me.id;
  const activeTeam = g.proposal?.team || g.questRun?.team || [];

  const tiles = g.players
    .map(p => {
      const isLeader = g.leaderId === p.id;
      const hasLady = g.lady?.enabled && g.lady.holderId === p.id;
      const hadLady = g.lady?.enabled && g.lady.history.includes(p.id);
      const onTeam = activeTeam.includes(p.id);
      const hasVoted =
        (g.proposal && g.proposal.votedIds.includes(p.id)) ||
        (g.questRun && g.questRun.votedIds.includes(p.id));

      let selectable = false;
      let selected = false;
      let clickAttr = '';

      if (pickTeamMode) {
        selectable = true;
        selected = state.selectedTeam.includes(p.id);
        clickAttr = `data-action="toggle-team" data-id="${esc(p.id)}"`;
      } else if (pickLadyMode && !hadLady) {
        selectable = true;
        selected = state.selectedTarget === p.id;
        clickAttr = `data-action="pick-target" data-id="${esc(p.id)}"`;
      } else if (pickAssassinMode && g.assassination.validTargets.includes(p.id)) {
        selectable = true;
        selected = state.selectedTarget === p.id;
        clickAttr = `data-action="pick-target" data-id="${esc(p.id)}"`;
      }

      const revealedCls = g.isGameOver && p.team ? `revealed-${p.team}` : '';
      const cls = [
        'player-tile',
        selectable ? 'selectable' : '',
        selected ? 'selected' : '',
        onTeam ? 'on-team' : '',
        revealedCls,
      ]
        .filter(Boolean)
        .join(' ');

      const badges = [];
      if (p.id === me.id) badges.push('<span class="tag">你</span>');
      if (isLeader && !g.isGameOver) badges.push('<span class="tag gold">队长</span>');
      if (hasLady && !g.isGameOver) badges.push('<span class="tag mystery">女神</span>');
      else if (hadLady && pickLadyMode) badges.push('<span class="tag">已持过</span>');
      if (onTeam && !g.isGameOver) badges.push('<span class="tag good">出战</span>');
      if (hasVoted && !g.isGameOver) badges.push('<span class="tag">已投✓</span>');
      if (g.isGameOver && p.role) {
        badges.push(`<span class="tag ${p.team}">${esc(ROLES[p.role].name)}</span>`);
      }

      const tag = selectable ? 'button' : 'div';
      const typeAttr = selectable ? 'type="button"' : '';

      return `
        <${tag} ${typeAttr} class="${cls}" ${clickAttr}>
          <div class="player-head">
            <span class="seat-num">${p.seat}</span>
            <strong class="seat-name" style="flex:1;">${esc(p.name)}</strong>
          </div>
          <div class="player-badges">${badges.join('')}</div>
        </${tag}>
      `;
    })
    .join('');

  return `
    <section class="card">
      <h2 class="card-title">
        <span>圆桌玩家</span>
        <span class="muted small">
          ${pickTeamMode ? '点击玩家卡片选人' : pickLadyMode || pickAssassinMode ? '点击目标玩家卡片' : '按顺时针座位排列'}
        </span>
      </h2>
      <div class="players-grid">${tiles}</div>
    </section>
  `;
}

function renderHistoryMatrix(g) {
  const hasProposals = g.proposalHistory && g.proposalHistory.length > 0;
  const hasLadyLogs = g.lady?.logs && g.lady.logs.length > 0;
  if (!hasProposals && !hasLadyLogs) return '';

  const playerHeaders = g.players.map(p => `<th title="${esc(p.name)}">${p.seat}号</th>`).join('');
  const rows = g.proposalHistory
    .slice()
    .reverse()
    .map(item => {
      const leader = g.players.find(p => p.id === item.leaderId);
      const cells = g.players
        .map(p => {
          const onTeam = item.team.includes(p.id);
          const yes = item.votes[p.id];
          const mark = yes ? '<span class="vote-yes">赞</span>' : '<span class="vote-no">反</span>';
          return `<td>${onTeam ? '★' : ''}${mark}</td>`;
        })
        .join('');
      return `
        <tr>
          <td>R${item.round}-${item.attempt} · ${leader ? `${leader.seat}号` : ''}</td>
          ${cells}
          <td>${item.approved ? '<span class="tag good">通过</span>' : '<span class="tag evil">否决</span>'}</td>
        </tr>
      `;
    })
    .join('');

  const ladyList = hasLadyLogs
    ? `
      <div class="small muted" style="margin-top: 0.75rem;">
        <strong>湖中女神记录：</strong>
        ${g.lady.logs
          .map(log => {
            const a = g.players.find(p => p.id === log.inspectorId);
            const b = g.players.find(p => p.id === log.targetId);
            const res = log.team ? `（${log.team === 'good' ? '蓝方好人' : '红方坏人'}）` : '（阵营仅查验者可见）';
            return `第 ${log.round} 轮：${a?.seat}号 ${esc(a?.name)} 查验了 ${b?.seat}号 ${esc(b?.name)}${res}`;
          })
          .join('；')}
      </div>
    `
    : '';

  return `
    <section class="card">
      <h2 class="card-title">
        <span>组队与投票历史</span>
        <span class="muted small">★ 表示被选入出战队伍</span>
      </h2>
      ${
        hasProposals
          ? `<div class="table-scroll">
              <table class="history-table">
                <thead><tr><th>轮次 / 队长</th>${playerHeaders}<th>结果</th></tr></thead>
                <tbody>${rows}</tbody>
              </table>
            </div>`
          : ''
      }
      ${ladyList}
    </section>
  `;
}

function renderGame() {
  const room = state.room;
  const g = room.state;
  const isOwner = room.you === room.owner;

  appEl.innerHTML = `
    ${state.disconnected ? '<div class="banner warn"><span>网络连接暂时中断，正在自动重连…</span></div>' : ''}
    ${renderQuestTrack(g)}
    <div class="banner gold">
      <span>${esc(g.lastEvent)}</span>
    </div>
    ${renderSecretIdentityCard(g)}
    ${renderActionPanel(g, isOwner)}
    ${renderPlayersGrid(g, isOwner)}
    ${renderHistoryMatrix(g)}
    ${
      isOwner && !g.isGameOver
        ? `<div class="btn-row" style="justify-content: flex-end;">
            <button type="button" class="btn btn-sm btn-ghost" data-action="confirm-reset">房主重置返回大厅</button>
          </div>`
        : ''
    }
  `;
}

// --- Offline Pass-and-Play Dealer Screen ---
function renderPassPlay() {
  const pass = state.pass;
  if (pass.step === 'setup') {
    const count = pass.names.length;
    const built = buildRoleDeck(count, pass.options);
    const inputs = pass.names
      .map(
        (name, i) => `
          <div class="seat-item">
            <span class="seat-num">${i + 1}</span>
            <input class="input" style="min-height: 36px; padding: 0.35rem 0.65rem;" type="text" maxlength="16" value="${esc(name)}" data-pass-name="${i}">
          </div>
        `,
      )
      .join('');
    const opt = pass.options;
    appEl.innerHTML = `
      <div class="btn-row">
        <button type="button" class="btn btn-sm" data-action="go-home">← 返回首页</button>
      </div>
      <section class="card form-stack">
        <h2 class="card-title" style="margin-bottom: 0;">
          <span>单机传阅发牌器（${count} 人）</span>
          <div class="btn-row">
            <button type="button" class="btn btn-sm" data-action="pass-count" data-delta="-1" ${count <= 5 ? 'disabled' : ''}>－ 减人</button>
            <button type="button" class="btn btn-sm" data-action="pass-count" data-delta="1" ${count >= 10 ? 'disabled' : ''}>＋ 加人</button>
          </div>
        </h2>
        <div class="seat-list">${inputs}</div>
        <div>
          <div class="muted small" style="margin-bottom: 0.45rem;">角色板子设置</div>
          <div class="chip-grid">
            <span class="chip on good locked">✓ 梅林</span>
            <span class="chip on evil locked">✓ 刺客</span>
            <button type="button" class="chip ${opt.percival ? 'on good' : ''}" data-action="pass-opt" data-key="percival">${opt.percival ? '✓' : '+'} 派西维尔</button>
            <button type="button" class="chip ${opt.morgana ? 'on evil' : ''}" data-action="pass-opt" data-key="morgana">${opt.morgana ? '✓' : '+'} 莫甘娜</button>
            <button type="button" class="chip ${opt.mordred ? 'on evil' : ''}" data-action="pass-opt" data-key="mordred">${opt.mordred ? '✓' : '+'} 莫德雷德</button>
            <button type="button" class="chip ${opt.oberon ? 'on evil' : ''}" data-action="pass-opt" data-key="oberon">${opt.oberon ? '✓' : '+'} 奥伯伦</button>
          </div>
        </div>
        ${renderRolePreview(count, opt)}
        <button type="button" class="btn btn-primary btn-block" data-action="pass-deal" ${built.error ? 'disabled' : ''}>洗牌并开始轮流看牌</button>
      </section>
    `;
    return;
  }

  const g = pass.game;
  const currentPlayer = g.players[pass.cursor];

  if (pass.step === 'cover') {
    appEl.innerHTML = `
      <section class="card pass-stage">
        <span class="tag gold">传阅发牌 · ${pass.cursor + 1} / ${g.players.length}</span>
        <h2>请将手机交给「${currentPlayer.seat} 号 · ${esc(currentPlayer.name)}」</h2>
        <p class="muted">确认周围无人看屏幕后，点击下方按钮查看你的身份与视野。</p>
        <button type="button" class="btn btn-primary" data-action="pass-show">我是 ${esc(currentPlayer.name)}，查看身份</button>
      </section>
    `;
    return;
  }

  if (pass.step === 'reveal') {
    const view = viewForPlayer(g, currentPlayer.id);
    const me = view.self;
    const roleMeta = ROLES[me.role];
    const visionRows = me.vision.known.length
      ? me.vision.known
          .map(
            item => `
              <div class="vision-item">
                <span><strong>${item.seat} 号 · ${esc(item.name)}</strong></span>
                <span class="tag ${item.tone}">${esc(item.tag)}</span>
              </div>
            `,
          )
          .join('')
      : '<div class="muted small">你在开局视野中看不到其他玩家。</div>';

    const isLast = pass.cursor === g.players.length - 1;
    appEl.innerHTML = `
      <section class="card pass-stage">
        <div class="pass-card secret-body ${me.team}" style="margin-top: 0;">
          <div class="role-header">
            <h2 class="role-name">${esc(roleMeta.name)}</h2>
            <span class="tag ${me.team}">${me.team === 'good' ? '蓝方好人' : '红方坏人'}</span>
          </div>
          <div class="small">${esc(roleMeta.desc)}</div>
          <div class="vision-list">
            <div class="small"><strong>你的视野线索：</strong></div>
            ${visionRows}
          </div>
          ${me.vision.hints.map(h => `<div class="muted small">• ${esc(h)}</div>`).join('')}
        </div>
        <button type="button" class="btn btn-primary" data-action="pass-next">
          ${isLast ? '记住身份 · 进入桌面阶段' : '我已记住 · 隐藏并传给下一位'}
        </button>
      </section>
    `;
    return;
  }

  // Board / Final Reveal
  const leader = g.players[g.leaderIndex];
  const board = BOARD_CONFIGS[g.players.length];
  const questBadges = board.quests
    .map(
      (n, idx) => `
        <div class="quest-node">
          <div class="quest-round">第 ${idx + 1} 轮</div>
          <div class="quest-size">${n} 人</div>
          <div class="quest-meta">${board.twoFailsOnFourth && idx === 3 ? '需 2 败' : '需 1 败'}</div>
        </div>
      `,
    )
    .join('');

  const tiles = g.players
    .map(p => {
      const cls = pass.revealedAll ? `player-tile revealed-${p.team}` : 'player-tile';
      return `
        <div class="${cls}">
          <div class="player-head">
            <span class="seat-num">${p.seat}</span>
            <strong class="seat-name" style="flex:1;">${esc(p.name)}</strong>
          </div>
          <div class="player-badges">
            ${p.id === leader.id ? '<span class="tag gold">建议首任队长</span>' : ''}
            ${pass.revealedAll ? `<span class="tag ${p.team}">${esc(ROLES[p.role].name)}</span>` : '<span class="tag">身份保密中</span>'}
          </div>
        </div>
      `;
    })
    .join('');

  appEl.innerHTML = `
    <section class="card form-stack">
      <div class="card-title" style="margin-bottom: 0;">
        <span>发牌完成 · 线下桌游参考板</span>
        <span class="tag gold">${g.players.length} 人局</span>
      </div>
      <div class="quest-track">${questBadges}</div>
      <div class="banner gold">
        <span>全员已看牌！随机指定 <strong>${leader.seat} 号 ${esc(leader.name)}</strong> 为首任队长。</span>
      </div>
      <div class="players-grid">${tiles}</div>
      <div class="btn-row">
        ${
          !pass.revealedAll
            ? '<button type="button" class="btn btn-evil" data-action="pass-reveal-all">游戏结束 · 亮出全部身份</button>'
            : ''
        }
        <button type="button" class="btn btn-primary" data-action="pass-deal">原班人马重新洗牌</button>
        <button type="button" class="btn" data-action="pass-back-setup">修改人数 / 板子</button>
        <button type="button" class="btn btn-ghost" data-action="go-home">返回首页</button>
      </div>
    </section>
  `;
}

function render() {
  renderTopbar();
  if (state.screen === 'lobby' && state.room) {
    renderLobby();
  } else if (state.screen === 'game' && state.room?.state) {
    renderGame();
  } else if (state.screen === 'passplay') {
    renderPassPlay();
  } else {
    renderHome();
  }
}

// --- Event Handlers ---
brandHomeBtn.addEventListener('click', () => {
  if (state.room) {
    openInviteModal();
    return;
  }
  state.screen = 'home';
  render();
});

topbarRoomBtn.addEventListener('click', openInviteModal);
statsBtn.addEventListener('click', () => { void openStatsModal(); });
rulesBtn.addEventListener('click', openRulesModal);

modalEl.addEventListener('click', event => {
  if (event.target === modalEl || event.target.closest('[data-modal-close]')) {
    modalEl.close();
    return;
  }
  const tabBtn = event.target.closest('[data-modal-tab]');
  if (tabBtn) {
    void openStatsModal(tabBtn.dataset.modalTab);
    return;
  }
  const matchBtn = event.target.closest('[data-match-id]');
  if (matchBtn) {
    void openMatchDetail(matchBtn.dataset.matchId);
    return;
  }
  if (event.target.closest('[data-copy-match]') && activeMatchDetail) {
    void copyText(buildAvalonCopyText(activeMatchDetail), '战报已复制，去微信群粘贴复盘吧');
    return;
  }
  const copyCode = event.target.closest('[data-copy-code]');
  if (copyCode) void copyText(copyCode.dataset.copyCode, '已复制房间号');
  const copyUrl = event.target.closest('[data-copy-url]');
  if (copyUrl) void copyText(copyUrl.dataset.copyUrl, '已复制邀请链接，去微信群粘贴吧');
});

document.addEventListener('input', event => {
  const passInput = event.target.closest('[data-pass-name]');
  if (passInput) {
    const idx = Number(passInput.dataset.passName);
    if (!Number.isNaN(idx)) state.pass.names[idx] = passInput.value;
    return;
  }
  if (event.target.id === 'create-name' || event.target.id === 'join-name') {
    state.nickname = event.target.value;
  } else if (event.target.id === 'join-code') {
    state.requestedRoom = normalizeCode(event.target.value);
  }
});

document.addEventListener('submit', async event => {
  const form = event.target;
  if (form.id !== 'create-form' && form.id !== 'join-form') return;
  event.preventDefault();
  if (state.sending) return;

  const fd = new FormData(form);
  const name = String(fd.get('name') ?? '').trim();
  if (!name) {
    showToast('请填写你的昵称。', true);
    return;
  }
  state.nickname = name;
  saveString(NICK_KEY, name);

  const isJoin = form.id === 'join-form';
  const code = isJoin ? normalizeCode(fd.get('room')) : '';
  if (isJoin && !ROOM_CODE_RE.test(code)) {
    showToast('请输入正确的 6 位房间号。', true);
    return;
  }

  state.sending = true;
  render();
  try {
    const existingToken = isJoin ? getRoomToken(code) : '';
    const data = isJoin
      ? await apiRequest(`/api/rooms/${code}/join`, { name }, existingToken)
      : await apiRequest('/api/rooms', { name, mode: state.createMode });
    state.token = data.token;
    state.requestedRoom = '';
    saveRoomSession(data.room.id, data.token);
    setUrlRoom(data.room.id);
    applyRoomSnapshot(data.room);
    schedulePoll();
  } catch (err) {
    showToast(err.message || '连接房间失败，请重试。', true);
  } finally {
    state.sending = false;
    render();
  }
});

document.addEventListener('click', async event => {
  const copyCode = event.target.closest('[data-copy-code]');
  if (copyCode && !modalEl.contains(copyCode)) {
    void copyText(copyCode.dataset.copyCode, '已复制房间号');
    return;
  }
  const copyUrl = event.target.closest('[data-copy-url]');
  if (copyUrl && !modalEl.contains(copyUrl)) {
    void copyText(copyUrl.dataset.copyUrl, '已复制邀请链接，去微信群粘贴吧');
    return;
  }

  const btn = event.target.closest('[data-action]');
  if (!btn || btn.disabled) return;
  const action = btn.dataset.action;

  switch (action) {
    case 'pick-create-mode':
      state.createMode = btn.dataset.mode === 'dealer' ? 'dealer' : 'full';
      render();
      break;

    case 'resume-room': {
      const ok = await tryResumeRoom(btn.dataset.code);
      if (!ok) {
        clearRoomSession();
        showToast('上次房间已过期或结束。', true);
        render();
      }
      break;
    }

    case 'open-invite':
      openInviteModal();
      break;

    case 'go-home':
      state.screen = 'home';
      render();
      break;

    case 'open-passplay':
      state.screen = 'passplay';
      state.pass.step = 'setup';
      render();
      break;

    case 'leave-room':
      await postRoom('leave', {});
      break;

    case 'reorder':
      await postRoom('reorder', { memberId: btn.dataset.id, direction: btn.dataset.dir });
      break;

    case 'kick':
      await postRoom('kick', { memberId: btn.dataset.id });
      break;

    case 'config-mode':
      await postRoom('config', { mode: btn.dataset.mode });
      break;

    case 'config-opt': {
      const key = btn.dataset.key;
      const cur = Boolean(state.room?.options?.[key]);
      await postRoom('config', { options: { [key]: !cur } });
      break;
    }

    case 'config-recommend':
      await postRoom('config', { useRecommended: true });
      break;

    case 'start-game':
      state.secretVisible = false;
      await postRoom('start', {});
      break;

    case 'reset-room':
      state.secretVisible = false;
      await postRoom('reset', {});
      break;

    case 'confirm-reset':
      if (window.confirm('确定要结束当前对局并返回房间大厅吗？')) {
        state.secretVisible = false;
        await postRoom('reset', {});
      }
      break;

    case 'toggle-secret':
      state.secretVisible = !state.secretVisible;
      render();
      break;

    case 'toggle-team': {
      const id = btn.dataset.id;
      const g = state.room?.state;
      if (!g) return;
      const maxSize = g.quests[g.round]?.teamSize ?? 0;
      const idx = state.selectedTeam.indexOf(id);
      if (idx >= 0) {
        state.selectedTeam.splice(idx, 1);
      } else if (state.selectedTeam.length < maxSize) {
        state.selectedTeam.push(id);
      } else {
        showToast(`本轮最多只能选择 ${maxSize} 名队员。`);
        return;
      }
      render();
      break;
    }

    case 'pick-target':
      state.selectedTarget = state.selectedTarget === btn.dataset.id ? '' : btn.dataset.id;
      render();
      break;

    case 'submit-propose':
      await postRoom('action', { action: { type: 'PROPOSE', team: state.selectedTeam } });
      break;

    case 'submit-vote':
      await postRoom('action', { action: { type: 'VOTE', approve: btn.dataset.approve === 'true' } });
      break;

    case 'submit-quest':
      await postRoom('action', { action: { type: 'QUEST_VOTE', choice: btn.dataset.choice } });
      break;

    case 'submit-lady':
      await postRoom('action', { action: { type: 'LADY_INSPECT', targetId: state.selectedTarget } });
      break;

    case 'submit-assassinate':
      if (window.confirm('确定刺杀该玩家作为梅林吗？此操作将直接决定胜负。')) {
        await postRoom('action', { action: { type: 'ASSASSINATE', targetId: state.selectedTarget } });
      }
      break;

    case 'dealer-start-quest':
      await postRoom('action', { action: { type: 'DEALER_START_QUEST', team: state.selectedTeam } });
      break;

    case 'dealer-cancel-quest':
      await postRoom('action', { action: { type: 'DEALER_CANCEL_QUEST' } });
      break;

    case 'dealer-record':
      await postRoom('action', { action: { type: 'DEALER_RECORD_QUEST', result: btn.dataset.result } });
      break;

    case 'dealer-assassinate':
      await postRoom('action', { action: { type: 'DEALER_ASSASSINATE' } });
      break;

    case 'dealer-reveal':
      if (window.confirm('确定提前结束本局并亮出全员身份吗？')) {
        await postRoom('action', { action: { type: 'DEALER_REVEAL' } });
      }
      break;

    // --- Pass-and-Play Actions ---
    case 'pass-count': {
      const delta = Number(btn.dataset.delta);
      const nextLen = Math.max(5, Math.min(10, state.pass.names.length + delta));
      while (state.pass.names.length < nextLen) {
        state.pass.names.push(`${state.pass.names.length + 1}号玩家`);
      }
      state.pass.names.length = nextLen;
      if (!state.pass.customConfig) {
        state.pass.options = defaultOptionsForCount(nextLen);
      }
      render();
      break;
    }

    case 'pass-opt': {
      const key = btn.dataset.key;
      state.pass.customConfig = true;
      state.pass.options[key] = !state.pass.options[key];
      render();
      break;
    }

    case 'pass-deal': {
      const players = state.pass.names.map((raw, i) => ({
        id: 'local-' + (i + 1),
        name: String(raw || '').trim() || `${i + 1}号玩家`,
      }));
      try {
        state.pass.game = createGame({
          players,
          options: { ...state.pass.options, ladyOfTheLake: false },
          mode: 'dealer',
        });
        state.pass.cursor = 0;
        state.pass.revealedAll = false;
        state.pass.step = 'cover';
        if (state.onlineAvailable) {
          void apiRequest('/api/stats/offline', { playerCount: players.length }).catch(() => {});
        }
        render();
      } catch (err) {
        showToast(err.message || '发牌失败，请检查角色配置。', true);
      }
      break;
    }

    case 'pass-show':
      state.pass.step = 'reveal';
      render();
      break;

    case 'pass-next':
      if (state.pass.cursor + 1 < state.pass.game.players.length) {
        state.pass.cursor += 1;
        state.pass.step = 'cover';
      } else {
        state.pass.step = 'board';
      }
      render();
      break;

    case 'pass-reveal-all':
      if (window.confirm('确定亮出全部玩家身份进行复盘吗？')) {
        state.pass.revealedAll = true;
        render();
      }
      break;

    case 'pass-back-setup':
      state.pass.step = 'setup';
      render();
      break;
  }
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state.room) {
    void pollRoom();
  }
});

// --- Bootstrap ---
async function init() {
  const params = new URLSearchParams(location.search);
  const urlCode = normalizeCode(params.get('room'));
  const wantStats = params.get('stats') === '1';
  const wantHistory = params.get('history') === '1';
  if (ROOM_CODE_RE.test(urlCode)) {
    state.requestedRoom = urlCode;
  }
  render();
  await checkServerHealth();
  if (state.onlineAvailable && state.requestedRoom) {
    const resumed = await tryResumeRoom(state.requestedRoom);
    if (resumed) return;
  }
  if (state.screen === 'home') render();
  if (state.onlineAvailable && (wantHistory || wantStats)) {
    void openStatsModal(wantHistory ? 'history' : 'stats');
  }
}

void init();
