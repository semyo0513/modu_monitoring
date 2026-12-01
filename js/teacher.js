// js/teacher.js : 교사 화면 - 로그인, 교실 생성·삭제, 입장 승인, 학생 연결 관리
// 권한은 화면이 아니라 database.rules.json이 최종 판단한다.
import { TURN_WORKER_URL, firebaseConfig } from './config.js';
import { connectFirebase } from './firebase.js';
import { createTeacherPeer, getIceServers } from './rtc.js';
import { createGrid } from './teacher-grid.js';
import {
  $, NAME_MAX, showView, notice, storage, isConfigured,
  createRoomCode, isRoomCode, normalizeName,
} from './common.js';

const LAST_ROOM_KEY = 'class-screen:teacher-room'; // 교실 코드만 저장(학생 정보는 저장하지 않음)
const TURN_WARNING = '중계 서버(TURN) 계정을 받지 못했습니다. Worker 설정을 확인하세요.';
const ICE_MAX_AGE = 90 * 60 * 1000; // TURN 계정(2시간)이 끝나기 전에 새로 받는다.

const ui = {
  loginButton: $('#loginButton'),
  loginMessage: $('#loginMessage'),
  deniedUid: $('#deniedUid'),
  copyUid: $('#copyUid'),
  deniedLogout: $('#deniedLogout'),
  account: $('#account'),
  previous: $('#previousRoom'),
  previousText: $('#previousText'),
  resume: $('#resumeButton'),
  discard: $('#discardButton'),
  create: $('#createButton'),
  logout: $('#logoutButton'),
  lobbyMessage: $('#lobbyMessage'),
  code: $('#roomCode'),
  stats: $('#roomStats'),
  online: $('#onlineState'),
  sizeButtons: document.querySelectorAll('[data-size-button]'),
  prev: $('#prevButton'),
  next: $('#nextButton'),
  pageLabel: $('#pageLabel'),
  search: $('#searchInput'),
  statusFilter: $('#statusFilter'),
  auto: $('#autoCheck'),
  order: $('#orderSelect'),
  seconds: $('#secondsSelect'),
  sort: $('#sortSelect'),
  sound: $('#soundCheck'),
  cover: $('#coverButton'),
  lock: $('#lockButton'),
  inviteToggle: $('#inviteButton'),
  fullscreen: $('#fullscreenButton'),
  helpButton: $('#helpButton'),
  shortcutHelp: $('#shortcutHelp'),
  end: $('#endButton'),
  roomMessage: $('#roomMessage'),
  pendingPanel: $('#pendingPanel'),
  pendingTitle: $('#pendingTitle'),
  pendingList: $('#pendingList'),
  approveAll: $('#approveAllButton'),
  rejectAll: $('#rejectAllButton'),
  invite: $('#invite'),
  inviteCode: $('#inviteCode'),
  inviteUrl: $('#inviteUrl'),
  copyCode: $('#copyCode'),
  copyUrl: $('#copyUrl'),
  grid: $('#grid'),
  examMinutes: $('#examMinutes'),
  examStart: $('#examStartButton'),
  examReset: $('#examResetButton'),
  examCountdown: $('#examCountdown'),
  examAutoLock: $('#examAutoLock'),
  selectVisible: $('#selectVisibleButton'),
  selectIncomplete: $('#selectIncompleteButton'),
  clearSelect: $('#clearSelectButton'),
  selectedCount: $('#selectedCount'),
  openMessage: $('#openMessageButton'),
  blackoutSelected: $('#blackoutSelectedButton'),
  blackoutAll: $('#blackoutAllButton'),
  resetStatus: $('#resetStatusButton'),
  messageModal: $('#messageModal'),
  messageTarget: $('#messageTarget'),
  messageText: $('#messageText'),
  messageUrgent: $('#messageUrgent'),
  closeMessage: $('#closeMessageButton'),
  sendMessage: $('#sendMessageButton'),
  presetButtons: document.querySelectorAll('[data-preset]'),
};

let fb = null;
let user = null;
let room = null; // 열려 있는 교실의 상태
let showInvite = false;
let view = {
  covered: true, total: 0, filteredTotal: 0, connected: 0,
  helpCount: 0, doneCount: 0, blackoutCount: 0, selectedIds: [], visibleIds: [],
};
let busy = false;
let statsTimer = 0;
let audioCtx = null;

const grid = createGrid({
  container: ui.grid,
  onReconnect: reconnectStudent,
  onRemove: removeStudent,
  onChange: renderToolbar,
});

const roomPath = (code, rest = '') => `rooms/${code}${rest ? `/${rest}` : ''}`;

// 중복 클릭을 막고 실패하면 안내한다.
async function run(task, messageElement, failure) {
  if (busy) return;
  busy = true;
  notice(messageElement);
  try {
    await task();
  } catch (error) {
    console.warn(error);
    notice(messageElement, failure);
  } finally {
    busy = false;
  }
}

const report = (message) => (error) => {
  console.warn(error);
  notice(ui.roomMessage, message);
};

async function copy(text, button) {
  const label = button.textContent;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = '복사됨';
  } catch {
    button.textContent = '복사 실패: 직접 선택하세요';
  }
  setTimeout(() => { button.textContent = label; }, 1500);
}

// ── 로그인 ────────────────────────────────────
function login() {
  notice(ui.loginMessage);
  // 팝업 차단을 피하려고 클릭 직후 바로 호출한다.
  fb.signInTeacher()
    .then(afterLogin)
    .catch((error) => {
      console.warn(error);
      notice(ui.loginMessage, '로그인하지 못했습니다. 팝업 차단과 Firebase 승인 도메인을 확인하세요.');
    });
}

async function afterLogin(signedIn) {
  user = signedIn;
  const allowed = (await fb.read(`teachers/${user.uid}`)) === true;
  if (!allowed) {
    ui.deniedUid.textContent = user.uid;
    showView('denied');
    return;
  }
  await showLobby();
}

async function logout() {
  await fb.signOut();
  user = null;
  showView('login');
}

// ── 대기실: 지난 교실 확인 ────────────────────
async function findPreviousRoom() {
  const code = storage.get(LAST_ROOM_KEY);
  if (!isRoomCode(code)) return null;
  const meta = await fb.read(roomPath(code, 'meta'));
  if (meta?.teacherUid === user.uid) return code;
  storage.remove(LAST_ROOM_KEY);
  return null;
}

async function showLobby(message = '') {
  const previous = await findPreviousRoom();
  ui.account.textContent = user.email ?? user.uid;
  ui.previous.hidden = !previous;
  ui.previous.dataset.code = previous ?? '';
  ui.previousText.textContent = previous ? `지난 교실 ${previous}이(가) 남아 있습니다.` : '';
  ui.create.textContent = previous ? '지난 교실 삭제 후 새 교실 만들기' : '새 교실 만들기';
  notice(ui.lobbyMessage, message);
  showView('lobby');
}

async function deleteRoom(code) {
  await fb.erase(roomPath(code));
  storage.remove(LAST_ROOM_KEY);
}

async function createRoom() {
  const previous = await findPreviousRoom();
  if (previous) await deleteRoom(previous);

  let code = null;
  for (let i = 0; i < 5 && !code; i += 1) {
    const candidate = createRoomCode();
    if (!(await fb.read(roomPath(candidate, 'meta')))) code = candidate;
  }
  if (!code) throw new Error('교실 코드 생성 실패');

  // 보안 규칙이 저장된 meta를 확인하므로 meta를 먼저 저장하고 승인 항목을 나눠 쓴다.
  await fb.write(roomPath(code, 'meta'), {
    teacherUid: user.uid, createdAt: fb.serverTime(), locked: false,
  });
  storage.set(LAST_ROOM_KEY, code); // 다음 단계가 실패해도 삭제할 수 있게 먼저 기록
  await openRoom(code);
}

// ── 교실 ──────────────────────────────────────
async function openRoom(code, { resumed = false } = {}) {
  // Worker가 교사에게 TURN 계정을 발급할 때 이 항목을 확인한다.
  await fb.write(roomPath(code, `approved/${user.uid}`), true);

  if (resumed) {
    // 이전 신호를 지우면 학생 쪽에서 새 연결을 만든다.
    const [members, approved] = await Promise.all([
      fb.read(roomPath(code, 'members')),
      fb.read(roomPath(code, 'approved')),
    ]);
    await Promise.all(Object.keys(members ?? {})
      .filter((uid) => approved?.[uid] === true)
      .map((uid) => fb.erase(roomPath(code, `signals/${uid}`))));
  }

  grid.reset();
  room = {
    code, locked: false, members: {}, approved: {},
    students: new Map(), pending: [], watchers: [], ice: null,
    globalBlackout: false,
    blackoutMessage: '선생님을 봐 주세요',
    exam: { running: false, endAt: 0, remainingMs: 0, timer: 0 },
  };
  const current = room;

  const link = new URL(`student.html?room=${code}`, location.href);
  ui.code.textContent = code;
  ui.inviteCode.textContent = code;
  ui.inviteUrl.textContent = link.href;
  showInvite = false;
  ui.search.value = '';
  ui.statusFilter.value = 'all';
  ui.auto.checked = false;
  ui.order.value = 'sequence';
  ui.seconds.value = '3';
  ui.sort.value = 'joined';
  ui.examCountdown.hidden = true;
  ui.examStart.textContent = '타이머 시작';
  ui.blackoutAll.textContent = '⬛ 전체 검은 화면';
  ui.blackoutAll.setAttribute('aria-pressed', 'false');
  ui.messageModal.hidden = true;
  ui.shortcutHelp.hidden = true;
  ui.helpButton.setAttribute('aria-expanded', 'false');
  notice(ui.roomMessage);
  showView('room');
  renderPending();
  startStatsPolling();

  const lost = () => {
    if (room !== current) return;
    closeRoom();
    storage.remove(LAST_ROOM_KEY);
    showLobby('교실이 삭제되었습니다.').catch(console.warn);
  };

  current.watchers.push(
    fb.watch(roomPath(code, 'meta'), (meta) => {
      if (!meta) return lost();
      current.locked = meta.locked === true;
      ui.lock.setAttribute('aria-pressed', String(current.locked));
      ui.lock.textContent = current.locked ? '입장 마감 중' : '입장 마감';
    }),
    fb.watch(roomPath(code, 'members'), (value) => {
      current.members = value ?? {};
      sync(current);
    }, report('입장 목록을 읽지 못했습니다.')),
    fb.watch(roomPath(code, 'approved'), (value) => {
      current.approved = value ?? {};
      sync(current);
    }, report('승인 목록을 읽지 못했습니다.')),
    fb.watchConnection((online) => {
      ui.online.textContent = online ? '' : '인터넷 연결 끊김';
    }),
  );
}

// DB의 학생 정보는 신뢰하지 않고 형식을 다시 맞춘다.
function studentInfo(uid, member) {
  return {
    uid,
    name: normalizeName(member?.name).slice(0, NAME_MAX) || '(이름 없음)',
    joinedAt: Number(member?.joinedAt) || 0,
  };
}

// 입장 목록과 승인 목록을 비교해 대기 목록과 화면 연결을 맞춘다.
function sync(current) {
  if (room !== current) return;
  const active = new Map();
  const pending = [];
  Object.entries(current.members).forEach(([uid, member]) => {
    const info = studentInfo(uid, member);
    if (current.approved[uid] === true) active.set(uid, info);
    else pending.push(info);
  });

  [...current.students.keys()]
    .filter((uid) => !active.has(uid))
    .forEach((uid) => {
      dropStudent(current, uid);
      if (!current.members[uid]) {
        fb.erase(roomPath(current.code, `signals/${uid}`)).catch(console.warn);
      }
    });

  active.forEach((info, uid) => {
    if (current.students.has(uid)) grid.update(info);
    else addStudent(current, info);
  });

  const prevPendingCount = current.pending.length;
  current.pending = pending.sort((a, b) => a.joinedAt - b.joinedAt);
  if (current.pending.length > prevPendingCount && ui.sound.checked) {
    playPendingChime();
  }
  renderPending();
}

function playPendingChime() {
  try {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return;
    if (!audioCtx) audioCtx = new AudioContext();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, audioCtx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, audioCtx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.06, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.25);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + 0.26);
  } catch { /* 오디오 재생 불가 시 무시 */ }
}

function startStatsPolling() {
  clearInterval(statsTimer);
  statsTimer = setInterval(async () => {
    if (!room || view.covered || view.size > 4) return;
    const current = room;
    for (const uid of view.visibleIds ?? []) {
      const student = current.students.get(uid);
      const pc = student?.peer?.getPc();
      if (!pc || pc.connectionState !== 'connected') {
        grid.setStats(uid, '');
        continue;
      }
      try {
        const stats = await pc.getStats();
        if (room !== current) return;
        let text = '';
        stats.forEach((r) => {
          if (r.type === 'inbound-rtp' && r.kind === 'video' && r.frameHeight) {
            const fps = r.framesPerSecond ? ` ${Math.round(r.framesPerSecond)}fps` : '';
            text = `${r.frameHeight}p${fps}`;
          }
        });
        grid.setStats(uid, text);
      } catch { /* 통계 조회 실패 무시 */ }
    }
  }, 4000);
}

// 교사 PC의 TURN 계정은 한 번 받아 함께 쓰고 90분이 지나면 새로 받는다.
function iceProvider(current) {
  return () => {
    if (current.ice && Date.now() - current.ice.at < ICE_MAX_AGE) return current.ice.promise;
    const entry = { at: Date.now(), promise: null };
    entry.promise = getIceServers(TURN_WORKER_URL, user, current.code).then((servers) => {
      if (!TURN_WORKER_URL || TURN_WORKER_URL.includes('YOUR_')) return servers;
      const hasTurn = servers.some((s) => [].concat(s.urls).some((u) => u.startsWith('turn')));
      if (!hasTurn) {
        if (current.ice === entry) current.ice = null; // 다음 연결 때 다시 요청
        if (room === current) notice(ui.roomMessage, TURN_WARNING);
      } else if (room === current && ui.roomMessage.textContent === TURN_WARNING) {
        notice(ui.roomMessage);
      }
      return servers;
    });
    current.ice = entry;
    return entry.promise;
  };
}

function addStudent(current, info) {
  const { uid } = info;
  const student = { peer: null, level: 'off', blackout: current.globalBlackout };
  current.students.set(uid, student);
  grid.add(info, (level) => {
    student.level = level;
    student.peer?.setQuality(level);
  });
  grid.setBlackout(uid, student.blackout);
  connectPeer(current, uid, student);
}

function connectPeer(current, uid, student) {
  const isCurrent = (peer) => room === current
    && current.students.get(uid) === student && student.peer === peer;
  if (!current.getIce) current.getIce = iceProvider(current);

  const peer = createTeacherPeer({
    iceServers: current.getIce,
    io: fb.createIo(current.code, uid),
    onStream: (stream) => { if (isCurrent(peer)) grid.setStream(uid, stream); },
    onState: (state) => {
      if (!isCurrent(peer)) return;
      grid.setState(uid, state);
      if (state === 'connected') showRoute(peer, uid, isCurrent);
    },
    onChannelOpen: () => {
      if (!isCurrent(peer)) return;
      peer.send({
        type: 'blackout',
        active: student.blackout,
        text: current.blackoutMessage,
      });
      if (current.exam.running) {
        peer.send({ type: 'exam', active: true, remainingMs: Math.max(0, current.exam.endAt - Date.now()) });
      }
    },
    onMessage: (msg) => {
      if (!isCurrent(peer)) return;
      if (msg.type === 'status' && ['working', 'help', 'done'].includes(msg.status)) {
        grid.setExamStatus(uid, msg.status);
        if (msg.status === 'help' && ui.sound.checked) playPendingChime();
      }
    },
  });
  student.peer = peer;
  peer.setQuality(student.level);
}

// 학교 망 점검용: 직접 연결인지 TURN 중계인지 표시한다.
async function showRoute(peer, uid, isCurrent) {
  try {
    const stats = await peer.getPc()?.getStats();
    if (!stats || !isCurrent(peer)) return;
    let pair = null;
    stats.forEach((r) => {
      if (r.type === 'transport' && r.selectedCandidatePairId) {
        pair = stats.get(r.selectedCandidatePairId);
      }
    });
    if (!pair) return;
    const types = [pair.localCandidateId, pair.remoteCandidateId]
      .map((id) => stats.get(id)?.candidateType);
    grid.setRoute(uid, types.includes('relay') ? '중계' : '직접');
  } catch (error) {
    console.warn('연결 경로 확인 실패', error);
  }
}

function dropStudent(current, uid) {
  current.students.get(uid)?.peer?.close();
  current.students.delete(uid);
  grid.remove(uid);
}

// 신호를 지우면 학생 화면이 새 연결을 만든다.
function reconnectStudent(uid) {
  if (!room) return;
  grid.clearStream(uid);
  grid.setState(uid, 'waiting');
  fb.erase(roomPath(room.code, `signals/${uid}`)).catch(report('다시 연결하지 못했습니다.'));
}

function removeStudent(info) {
  if (!room || !window.confirm(`${info.name} 학생의 연결을 종료할까요?`)) return;
  // 세 항목을 한 번에 지운다. 학생은 승인 취소를 감지해 공유를 멈춘다.
  fb.patch(roomPath(room.code), {
    [`approved/${info.uid}`]: null,
    [`members/${info.uid}`]: null,
    [`signals/${info.uid}`]: null,
  }).catch(report('내보내지 못했습니다.'));
}

function approve(uid) {
  if (!room) return;
  fb.write(roomPath(room.code, `approved/${uid}`), true).catch(report('승인하지 못했습니다.'));
}

function reject(uid) {
  if (!room) return;
  fb.erase(roomPath(room.code, `members/${uid}`)).catch(report('거절하지 못했습니다.'));
}

function approveAll() {
  if (!room?.pending.length) return;
  const targets = room.pending.map((p) => p.uid); // 확인한 목록만 승인
  const code = room.code;
  const names = room.pending.map((p) => p.name).join(', ');
  if (!window.confirm(`대기 중인 ${targets.length}명을 모두 승인할까요?\n\n${names}`)) return;
  fb.patch(roomPath(code, 'approved'), Object.fromEntries(targets.map((uid) => [uid, true])))
    .catch(report('승인하지 못했습니다.'));
}

function rejectAll() {
  if (!room?.pending.length) return;
  const targets = room.pending.map((p) => p.uid);
  const code = room.code;
  const names = room.pending.map((p) => p.name).join(', ');
  if (!window.confirm(`대기 중인 ${targets.length}명을 모두 거절할까요?\n\n${names}`)) return;
  fb.patch(roomPath(code, 'members'), Object.fromEntries(targets.map((uid) => [uid, null])))
    .catch(report('거절하지 못했습니다.'));
}

// ── 화면 표시 ─────────────────────────────────
function renderPending() {
  const pending = room?.pending ?? [];
  ui.pendingPanel.hidden = pending.length === 0;
  ui.pendingTitle.textContent = `승인 대기 ${pending.length}명`;
  ui.pendingList.replaceChildren(...pending.map((info) => {
    const item = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = info.name; // HTML로 해석되지 않게 textContent 사용
    const make = (text, label, handler) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.textContent = text;
      el.setAttribute('aria-label', `${info.name} ${label}`);
      el.addEventListener('click', handler);
      return el;
    };
    item.append(name, make('승인', '승인', () => approve(info.uid)),
      make('거절', '거절', () => reject(info.uid)));
    return item;
  }));
}

function renderToolbar(state) {
  view = state;
  ui.sizeButtons.forEach((b) => {
    b.setAttribute('aria-pressed', String(Number(b.dataset.sizeButton) === state.size));
  });
  const shownCount = state.filteredTotal ?? state.total;
  ui.pageLabel.textContent = `${state.page + 1} / ${state.pages} · ${shownCount}명`;
  const parts = [];
  if (state.total > 0) parts.push(`연결 ${state.connected ?? 0}/${state.total}`);
  if (state.doneCount > 0) parts.push(`완료 ${state.doneCount}`);
  if (state.helpCount > 0) parts.push(`도움 ${state.helpCount}`);
  ui.stats.textContent = parts.join(' · ');

  const selCount = state.selectedIds?.length ?? 0;
  ui.selectedCount.textContent = `${selCount}명 선택`;
  ui.blackoutSelected.disabled = selCount === 0;
  if (selCount > 0 && room) {
    const allLocked = state.selectedIds.every((uid) => room.students.get(uid)?.blackout);
    ui.blackoutSelected.textContent = allLocked ? '⬜ 선택 검은 화면 해제' : '⬛ 선택 검은 화면';
  } else {
    ui.blackoutSelected.textContent = '⬛ 선택 검은 화면';
  }

  ui.cover.textContent = state.covered ? '가림 중 · 화면 보기' : '화면 가리기';
  ui.cover.classList.toggle('active', state.covered);
  renderStage();
}

// ── 수행평가 타이머 · 일괄 메세지 · 검은 화면 ─────
function broadcast(payload, targetIds = null) {
  if (!room) return 0;
  const ids = targetIds ?? [...room.students.keys()];
  let sent = 0;
  ids.forEach((uid) => {
    const student = room.students.get(uid);
    if (student?.peer?.send(payload)) sent += 1;
  });
  return sent;
}

function setBlackoutFor(uids, active, text = '선생님을 봐 주세요') {
  if (!room) return;
  room.blackoutMessage = text;
  uids.forEach((uid) => {
    const student = room.students.get(uid);
    if (!student) return;
    student.blackout = active;
    grid.setBlackout(uid, active);
    student.peer?.send({ type: 'blackout', active, text });
  });
}

function toggleSelectedBlackout() {
  if (!room || !view.selectedIds.length) return;
  const allLocked = view.selectedIds.every((uid) => room.students.get(uid)?.blackout);
  setBlackoutFor(view.selectedIds, !allLocked, '선생님을 봐 주세요');
}

function toggleAllBlackout() {
  if (!room) return;
  room.globalBlackout = !room.globalBlackout;
  const text = room.globalBlackout ? '선생님을 봐 주세요' : '';
  setBlackoutFor([...room.students.keys()], room.globalBlackout, text);
  ui.blackoutAll.textContent = room.globalBlackout ? '⬜ 전체 검은 화면 해제' : '⬛ 전체 검은 화면';
  ui.blackoutAll.setAttribute('aria-pressed', String(room.globalBlackout));
}

function formatDuration(ms) {
  const sec = Math.max(0, Math.ceil(ms / 1000));
  const m = String(Math.floor(sec / 60)).padStart(2, '0');
  const s = String(sec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

function renderExamTimer() {
  if (!room) return;
  const { exam } = room;
  const ms = exam.running ? Math.max(0, exam.endAt - Date.now()) : exam.remainingMs;
  ui.examCountdown.textContent = formatDuration(ms);
  ui.examCountdown.classList.toggle('urgent', ms > 0 && ms <= 60_000);
}

function stopExamInterval() {
  if (!room) return;
  clearInterval(room.exam.timer);
  room.exam.timer = 0;
}

function startOrPauseExam() {
  if (!room) return;
  const { exam } = room;
  if (exam.running) {
    exam.remainingMs = Math.max(0, exam.endAt - Date.now());
    exam.running = false;
    stopExamInterval();
    ui.examStart.textContent = '타이머 재개';
    broadcast({ type: 'exam', active: false, remainingMs: exam.remainingMs });
    renderExamTimer();
    return;
  }
  if (exam.remainingMs <= 0) {
    const mins = Math.min(180, Math.max(1, Number(ui.examMinutes.value) || 10));
    ui.examMinutes.value = String(mins);
    exam.remainingMs = mins * 60_000;
  }
  exam.running = true;
  exam.endAt = Date.now() + exam.remainingMs;
  ui.examCountdown.hidden = false;
  ui.examStart.textContent = '일시정지';
  broadcast({ type: 'exam', active: true, remainingMs: exam.remainingMs });
  renderExamTimer();

  stopExamInterval();
  exam.timer = setInterval(() => {
    if (!room || !room.exam.running) return;
    const left = room.exam.endAt - Date.now();
    if (left <= 0) {
      room.exam.running = false;
      room.exam.remainingMs = 0;
      stopExamInterval();
      renderExamTimer();
      ui.examStart.textContent = '타이머 시작';
      broadcast({ type: 'exam', active: false, remainingMs: 0 });
      if (ui.sound.checked) playPendingChime();
      if (ui.examAutoLock.checked) {
        room.globalBlackout = true;
        setBlackoutFor([...room.students.keys()], true, '수행평가 시간이 종료되었습니다');
        ui.blackoutAll.textContent = '⬜ 전체 검은 화면 해제';
        ui.blackoutAll.setAttribute('aria-pressed', 'true');
      } else {
        notice(ui.roomMessage, '수행평가 타이머가 종료되었습니다.');
      }
      return;
    }
    renderExamTimer();
  }, 500);
}

function resetExam() {
  if (!room) return;
  stopExamInterval();
  room.exam.running = false;
  room.exam.remainingMs = 0;
  room.exam.endAt = 0;
  ui.examCountdown.hidden = true;
  ui.examStart.textContent = '타이머 시작';
  broadcast({ type: 'exam', active: false, remainingMs: 0, reset: true });
}

function openMessageModal() {
  if (!room) return;
  const targets = view.selectedIds.length ? view.selectedIds : null;
  const count = targets ? targets.length : room.students.size;
  ui.messageTarget.textContent = targets
    ? `선택한 학생 ${count}명에게 발송합니다.`
    : `전체 학생(${count}명)에게 발송합니다.`;
  ui.messageText.value = '';
  ui.messageModal.hidden = false;
  ui.messageText.focus();
}

function sendBulkMessage() {
  if (!room) return;
  const text = normalizeName(ui.messageText.value).slice(0, 200);
  if (!text) return;
  const targets = view.selectedIds.length ? view.selectedIds : null;
  const sent = broadcast({
    type: 'notice',
    text,
    urgent: ui.messageUrgent.checked,
    at: Date.now(),
  }, targets);
  ui.messageModal.hidden = true;
  notice(ui.roomMessage, `${sent}명에게 메세지를 보냈습니다.`);
  setTimeout(() => {
    if (ui.roomMessage.textContent.endsWith('메세지를 보냈습니다.')) notice(ui.roomMessage);
  }, 2500);
}

function renderStage() {
  const invite = showInvite || view.total === 0;
  ui.invite.hidden = !invite;
  ui.grid.hidden = invite;
  ui.inviteToggle.setAttribute('aria-pressed', String(showInvite));
}

function closeRoom() {
  clearInterval(statsTimer);
  statsTimer = 0;
  if (!room) return;
  stopExamInterval();
  const closing = room;
  room = null; // 이후에 도착하는 콜백은 무시된다.
  closing.watchers.forEach((off) => off());
  closing.students.forEach((s) => s.peer?.close());
  closing.students.clear();
  grid.reset();
}

async function endRoom() {
  if (!room || !window.confirm('모든 학생의 화면 공유를 끝내고 교실을 삭제할까요?')) return;
  const { code } = room;
  closeRoom(); // 삭제 전에 구독을 먼저 해제한다.
  try {
    await deleteRoom(code);
    await showLobby('교실을 삭제했습니다.');
  } catch (error) {
    console.warn(error);
    await showLobby('교실을 삭제하지 못했습니다. 인터넷 연결 후 아래에서 다시 삭제하세요.');
  }
}

// ── 이벤트 ────────────────────────────────────
function bindEvents() {
  ui.loginButton.addEventListener('click', login);
  ui.copyUid.addEventListener('click', () => copy(ui.deniedUid.textContent, ui.copyUid));
  ui.deniedLogout.addEventListener('click', () => logout().catch(console.warn));
  ui.logout.addEventListener('click', () => logout().catch(console.warn));

  ui.create.addEventListener('click', () => run(createRoom, ui.lobbyMessage,
    '교실을 만들지 못했습니다. 보안 규칙과 교사 등록을 확인하세요.'));
  ui.resume.addEventListener('click', () => run(
    () => openRoom(ui.previous.dataset.code, { resumed: true }),
    ui.lobbyMessage, '교실을 열지 못했습니다.'));
  ui.discard.addEventListener('click', () => run(async () => {
    await deleteRoom(ui.previous.dataset.code);
    await showLobby('지난 교실을 삭제했습니다.');
  }, ui.lobbyMessage, '삭제하지 못했습니다.'));

  ui.sizeButtons.forEach((b) => {
    b.addEventListener('click', () => grid.setSize(Number(b.dataset.sizeButton)));
  });
  ui.prev.addEventListener('click', () => grid.move(-1));
  ui.next.addEventListener('click', () => grid.move(1));
  ui.search.addEventListener('input', () => grid.set({ filter: ui.search.value }));
  ui.statusFilter.addEventListener('change', () => grid.set({ statusFilter: ui.statusFilter.value }));
  ui.examStart.addEventListener('click', startOrPauseExam);
  ui.examReset.addEventListener('click', resetExam);
  ui.selectVisible.addEventListener('click', () => grid.selectVisible());
  ui.selectIncomplete.addEventListener('click', () => grid.selectIncomplete());
  ui.clearSelect.addEventListener('click', () => grid.clearSelection());
  ui.openMessage.addEventListener('click', openMessageModal);
  ui.blackoutSelected.addEventListener('click', toggleSelectedBlackout);
  ui.blackoutAll.addEventListener('click', toggleAllBlackout);
  ui.resetStatus.addEventListener('click', () => {
    if (!room) return;
    grid.resetExamStatuses();
    broadcast({ type: 'resetStatus' });
  });
  ui.closeMessage.addEventListener('click', () => { ui.messageModal.hidden = true; });
  ui.sendMessage.addEventListener('click', sendBulkMessage);
  ui.presetButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.messageText.value = btn.dataset.preset;
      ui.messageText.focus();
    });
  });
  ui.auto.addEventListener('change', () => grid.set({ auto: ui.auto.checked }));
  ui.order.addEventListener('change', () => grid.set({ random: ui.order.value === 'random' }));
  ui.seconds.addEventListener('change', () => grid.set({ seconds: Number(ui.seconds.value) }));
  ui.sort.addEventListener('change', () => grid.set({ sort: ui.sort.value }));
  ui.cover.addEventListener('click', () => grid.set({ covered: !view.covered }));
  ui.lock.addEventListener('click', () => {
    if (!room) return;
    fb.write(roomPath(room.code, 'meta/locked'), !room.locked)
      .catch(report('입장 설정을 바꾸지 못했습니다.'));
  });
  ui.inviteToggle.addEventListener('click', () => {
    showInvite = !showInvite;
    renderStage();
  });
  ui.fullscreen.addEventListener('click', () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else document.documentElement.requestFullscreen?.().catch(() => {});
  });
  ui.helpButton.addEventListener('click', () => {
    const next = !ui.shortcutHelp.hidden;
    ui.shortcutHelp.hidden = next;
    ui.helpButton.setAttribute('aria-expanded', String(!next));
  });
  ui.copyCode.addEventListener('click', () => copy(ui.inviteCode.textContent, ui.copyCode));
  ui.inviteCode.addEventListener('click', () => copy(ui.inviteCode.textContent, ui.copyCode));
  ui.copyUrl.addEventListener('click', () => copy(ui.inviteUrl.textContent, ui.copyUrl));
  ui.approveAll.addEventListener('click', approveAll);
  ui.rejectAll.addEventListener('click', rejectAll);
  ui.end.addEventListener('click', () => endRoom().catch(console.warn));

  // 단축키: Esc = 즉시 가리기, Space/H = 가림 전환, ← → = 넘김, 1~4 = 보기
  document.addEventListener('keydown', (event) => {
    if (!room) return;
    if (event.key === 'Escape') {
      if (!ui.messageModal.hidden) {
        ui.messageModal.hidden = true;
        return;
      }
      if (!ui.shortcutHelp.hidden) {
        ui.shortcutHelp.hidden = true;
        ui.helpButton.setAttribute('aria-expanded', 'false');
        return;
      }
      grid.set({ covered: true });
      return;
    }
    if (event.target.matches('input, select, textarea')) return;
    if ((event.key === ' ' || event.key === 'h' || event.key === 'H') && !event.target.matches('button')) {
      event.preventDefault();
      grid.set({ covered: !view.covered });
    } else if (event.key === 'ArrowLeft') {
      grid.move(-1);
    } else if (event.key === 'ArrowRight') {
      grid.move(1);
    } else if (event.key === '1') {
      grid.setSize(1);
    } else if (event.key === '2') {
      grid.setSize(4);
    } else if (event.key === '3') {
      grid.setSize(9);
    } else if (event.key === '4') {
      grid.setSize(25);
    }
  });
  window.addEventListener('beforeunload', (event) => {
    if (room) event.preventDefault();
  });
}

async function init() {
  if (!isConfigured(firebaseConfig, TURN_WORKER_URL)) {
    showView('login');
    ui.loginButton.disabled = true;
    notice(ui.loginMessage, '설정이 필요합니다. js/config.js를 입력하세요.');
    return;
  }
  fb = connectFirebase('teacher');
  bindEvents();
  const restored = await fb.currentUser();
  if (restored) await afterLogin(restored);
  else showView('login');
}

init().catch((error) => {
  console.warn(error);
  showView('login');
  notice(ui.loginMessage, '시작하지 못했습니다. 설정과 인터넷 연결을 확인하세요.');
});
