// js/student.js : 학생 화면 - 입장, 승인 대기, 화면 공유, 중지
//
// 원칙
// 1) 버튼을 누르면 화면 선택(captureScreen)을 가장 먼저 호출한다.
// 2) 교사가 승인하기 전에는 연결을 만들지 않는다(화면이 전송되지 않는다).
// 3) 녹화·저장·오디오 기능은 두지 않는다.
import { TURN_WORKER_URL, firebaseConfig } from './config.js';
import { connectFirebase } from './firebase.js';
import { captureScreen, createStudentPeer, getIceServers } from './rtc.js';
import {
  $, NAME_MAX, showView, notice, storage, isConfigured,
  normalizeRoomCode, isRoomCode, normalizeName,
} from './common.js';

const SAVE_KEY = 'class-screen:student';
const RETRY_DELAYS = [2000, 5000, 10000, 20000, 30000]; // 재연결 대기(ms)
const DISCONNECT_GRACE = 8000; // '불안정' 상태를 기다리는 시간
const REMOVAL_CHECK_DELAY = 1500; // 내 입장 정보가 사라졌을 때 다시 확인하기까지

// 공유가 끝난 이유별 안내
const END_MESSAGES = {
  STOPPED: '화면 공유를 중지했습니다.',
  TRACK_ENDED: '브라우저에서 화면 공유가 중지되었습니다.',
  ROOM_CLOSED: '수업이 종료되어 화면 공유를 끝냈습니다.',
  REMOVED: '선생님이 화면 공유 연결을 종료했습니다.',
  REJECTED: '입장이 거절되었거나 연결이 끊겼습니다. 선생님께 확인한 뒤 다시 입장하세요.',
  LOCKED: '입장이 마감된 교실입니다.',
};

const JOIN_ERRORS = {
  NO_ROOM: '교실을 찾을 수 없습니다. 코드를 확인하세요.',
  LOCKED: END_MESSAGES.LOCKED,
  TRACK_ENDED: END_MESSAGES.TRACK_ENDED,
};

const STATUS_TEXT = {
  waiting: ['선생님의 승인을 기다리는 중', '승인 전에는 화면이 전송되지 않습니다.'],
  connecting: ['선생님 화면에 연결하는 중', '잠시만 기다려 주세요.'],
  sharing: ['화면 공유 중', '지금 컴퓨터 화면 전체를 선생님이 볼 수 있습니다.'],
  unstable: ['연결이 불안정합니다', '자동으로 다시 연결합니다.'],
  blocked: ['연결이 계속 실패합니다', '와이파이 상태를 확인하고 선생님께 알려 주세요.'],
  offline: ['인터넷 연결이 끊겼습니다', '연결이 돌아오면 자동으로 이어집니다.'],
};

const ui = {
  form: $('#joinForm'),
  room: $('#roomInput'),
  name: $('#nameInput'),
  save: $('#saveCheck'),
  join: $('#joinButton'),
  message: $('#formMessage'),
  status: $('#status'),
  statusTitle: $('#statusTitle'),
  statusDetail: $('#statusDetail'),
  who: $('#who'),
  timer: $('#sessionTimer'),
  examBanner: $('#examBanner'),
  examRemaining: $('#examRemaining'),
  teacherMsgBox: $('#teacherMessageBox'),
  teacherMsgText: $('#teacherMessageText'),
  teacherMsgTime: $('#teacherMessageTime'),
  ackMsg: $('#ackMessageButton'),
  examStatusButtons: document.querySelectorAll('[data-exam-status]'),
  blackoutOverlay: $('#blackoutOverlay'),
  blackoutText: $('#blackoutText'),
  switchScreen: $('#switchScreenButton'),
  stop: $('#stopButton'),
};

// 학교 망 시험용: 주소에 relay=1을 붙이면 TURN 중계로만 연결한다.
const query = new URLSearchParams(location.search);
const iceTransportPolicy = query.get('relay') === '1' ? 'relay' : 'all';

let fb = null;
let session = null; // 공유 중일 때만 값이 있다.
let joining = false;
let cleanup = Promise.resolve(); // 이전 세션 정리 작업

class JoinError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function setStatus(state) {
  const [title, detail] = STATUS_TEXT[state];
  ui.status.dataset.state = state;
  ui.statusTitle.textContent = title;
  ui.statusDetail.textContent = detail;
}

function captureMessage(error) {
  if (error.message === 'FULL_SCREEN_REQUIRED') {
    return '창이나 탭이 아니라 "전체 화면"을 선택해 주세요. 버튼을 다시 누르면 됩니다.';
  }
  if (error.name === 'NotAllowedError') {
    return '화면 공유가 취소되었거나 차단되었습니다. 다시 눌러 "전체 화면"을 선택해 주세요.';
  }
  return '화면을 가져오지 못했습니다. Chrome 또는 Edge에서 다시 시도해 주세요.';
}

// ── 입장 ──────────────────────────────────────
async function join() {
  if (joining || session) return;
  const room = normalizeRoomCode(ui.room.value);
  const name = normalizeName(ui.name.value);
  ui.room.value = room;

  // 아래 검사는 모두 동기 작업이라 화면 선택 권한(클릭 직후)에 영향이 없다.
  if (!isRoomCode(room)) return notice(ui.message, '교실 코드 6자리를 확인하세요.');
  if (!name || name.length > NAME_MAX) {
    return notice(ui.message, `이름을 1~${NAME_MAX}자로 입력하세요.`);
  }

  joining = true;
  ui.join.disabled = true;
  notice(ui.message);
  let stream = null;
  try {
    try {
      stream = await captureScreen(); // 반드시 첫 번째 await
    } catch (error) {
      notice(ui.message, captureMessage(error));
      return;
    }
    await startSession(room, name, stream);
  } catch (error) {
    console.warn(error);
    stream?.getTracks().forEach((t) => t.stop());
    notice(ui.message, JOIN_ERRORS[error.code]
      ?? '입장하지 못했습니다. 인터넷 연결과 교실 코드를 확인하고 다시 시도하세요.');
  } finally {
    joining = false;
    ui.join.disabled = false;
  }
}

async function startSession(room, name, stream) {
  await cleanup;
  const user = await fb.signInStudent();
  const base = `rooms/${room}`;
  const paths = {
    meta: `${base}/meta`,
    member: `${base}/members/${user.uid}`,
    approval: `${base}/approved/${user.uid}`,
    signal: `${base}/signals/${user.uid}`,
  };

  const meta = await fb.read(paths.meta);
  if (!meta) throw new JoinError('NO_ROOM');
  const alreadyApproved = (await fb.read(paths.approval)) === true;
  if (meta.locked && !alreadyApproved) throw new JoinError('LOCKED');

  const [track] = stream.getVideoTracks();
  if (track.readyState === 'ended') throw new JoinError('TRACK_ENDED');

  // 접속이 끊기면 서버가 내 입장 정보를 지우도록 먼저 예약한다.
  await fb.removeOnDisconnect(paths.member);
  await fb.write(paths.member, { name, joinedAt: fb.serverTime() });
  const joinedAt = (await fb.read(`${paths.member}/joinedAt`).catch(() => null)) ?? Date.now();

  const current = {
    room, name, user, stream, paths, joinedAt, startedAt: Date.now(),
    approved: false, ended: false, online: true, wasOffline: false,
    examStatus: 'working', examEndAt: 0, examRunning: false, examRemainingMs: 0,
    peer: null, offOffer: null, generation: 0, attempt: 0,
    timers: { restart: 0, drop: 0, member: 0, clock: 0, exam: 0 },
    watchers: [],
  };
  session = current;

  if (ui.save.checked) storage.set(SAVE_KEY, { room, name });
  else storage.remove(SAVE_KEY);

  ui.who.textContent = `교실 ${room} · ${name}`;
  ui.examBanner.hidden = true;
  ui.teacherMsgBox.hidden = true;
  ui.blackoutOverlay.hidden = true;
  setExamStatusButtons('working');
  updateClock(current);
  current.timers.clock = setInterval(() => updateClock(current), 1000);
  setStatus('waiting');
  showView('session');

  // 사용자가 브라우저의 '공유 중지'를 누른 경우
  const bindTrackEnd = (t) => {
    t.addEventListener('ended', () => {
      if (current.stream.getVideoTracks()[0] === t) endSession(current, 'TRACK_ENDED');
    });
  };
  current.bindTrackEnd = bindTrackEnd;
  bindTrackEnd(track);
  if (track.readyState === 'ended') return endSession(current, 'TRACK_ENDED');

  current.watchers.push(
    fb.watch(paths.meta, (value) => { if (!value) endSession(current, 'ROOM_CLOSED'); }),
    fb.watch(paths.approval, (value) => onApproval(current, value === true)),
    fb.watch(paths.member, (value) => onMember(current, value)),
    fb.watchConnection((online) => onConnection(current, online)),
  );
}

// ── 승인 상태 ─────────────────────────────────
async function onApproval(s, approved) {
  if (s.ended) return;
  if (approved) {
    if (s.approved) return;
    s.approved = true;
    startPeer(s);
    return;
  }
  if (!s.approved) return; // 아직 승인 전
  // 승인이 취소됨: 교실 삭제인지, 이 학생만 내보낸 것인지 구분한다.
  s.approved = false;
  stopPeer(s);
  const meta = await fb.read(s.paths.meta).catch(() => null);
  endSession(s, meta ? 'REMOVED' : 'ROOM_CLOSED');
}

// 내 입장 정보가 사라진 경우: 교사의 거절인지, 일시적 접속 끊김인지 확인한다.
function onMember(s, value) {
  clearTimeout(s.timers.member);
  if (value || s.ended) return;
  s.timers.member = setTimeout(async () => {
    if (s.ended || !s.online) return; // 끊긴 동안에는 재접속 때 복구한다.
    try {
      const [member, meta] = await Promise.all([fb.read(s.paths.member), fb.read(s.paths.meta)]);
      if (s.ended || member) return;
      if (!meta) endSession(s, 'ROOM_CLOSED');
      else if (s.approved) restorePresence(s); // 승인된 학생은 입장 정보를 되살린다.
      else endSession(s, 'REJECTED');
    } catch (error) {
      console.warn('입장 정보 확인 실패', error);
    }
  }, REMOVAL_CHECK_DELAY);
}

function onConnection(s, online) {
  if (s.ended) return;
  s.online = online;
  if (!online) {
    s.wasOffline = true;
    setStatus('offline');
    return;
  }
  if (!s.wasOffline) return;
  s.wasOffline = false;
  if (!s.approved) setStatus('waiting');
  else setStatus(s.peer?.pc.connectionState === 'connected' ? 'sharing' : 'connecting');
  restorePresence(s);
}

async function restorePresence(s) {
  try {
    await fb.removeOnDisconnect(s.paths.member);
    if (s.ended) return;
    await fb.write(s.paths.member, { name: s.name, joinedAt: s.joinedAt });
  } catch (error) {
    console.warn('다시 입장 실패', error);
    const meta = await fb.read(s.paths.meta).catch(() => undefined);
    if (meta === null) endSession(s, 'ROOM_CLOSED');
    else if (meta?.locked && !s.approved) endSession(s, 'LOCKED');
  }
}

// ── 연결 ──────────────────────────────────────
function stopPeer(s) {
  clearTimeout(s.timers.restart);
  clearTimeout(s.timers.drop);
  s.offOffer?.();
  s.peer?.close(); // 화면 트랙은 유지한다(재연결에 다시 사용).
  s.offOffer = null;
  s.peer = null;
}

function scheduleRestart(s, delay) {
  clearTimeout(s.timers.restart);
  s.timers.restart = setTimeout(() => startPeer(s), delay);
}

function nextDelay(s) {
  const delay = RETRY_DELAYS[Math.min(s.attempt, RETRY_DELAYS.length - 1)];
  s.attempt += 1;
  return delay;
}

async function startPeer(s) {
  if (s.ended || !s.approved) return;
  stopPeer(s);
  const generation = ++s.generation;
  const stale = () => s.ended || generation !== s.generation;
  setStatus(s.attempt >= 3 ? 'blocked' : 'connecting');

  try {
    const iceServers = await getIceServers(TURN_WORKER_URL, s.user, s.room);
    if (stale()) return;
    const io = fb.createIo(s.room, s.user.uid);
    const peer = await createStudentPeer({
      stream: s.stream,
      iceServers,
      io,
      iceTransportPolicy,
      onState: (state) => { if (!stale()) onPeerState(s, state); },
      onChannelOpen: () => {
        if (!stale() && s.examStatus !== 'working') {
          peer.send({ type: 'status', status: s.examStatus });
        }
      },
      onCommand: (cmd) => { if (!stale()) handleTeacherCommand(s, cmd); },
    });
    if (stale()) {
      peer.close();
      return;
    }
    s.peer = peer;
    // 교사가 신호를 지우면(재연결 요청, 교사 화면 다시 열기) 새 offer를 만든다.
    s.offOffer = io.onValue('offer', (offer) => {
      if (!offer && !stale()) scheduleRestart(s, 1000);
    });
  } catch (error) {
    console.warn('연결 시작 실패', error);
    if (!stale()) scheduleRestart(s, nextDelay(s));
  }
}

function onPeerState(s, state) {
  clearTimeout(s.timers.drop);
  if (state === 'connected') {
    s.attempt = 0;
    setStatus('sharing');
  } else if (state === 'disconnected') {
    setStatus('unstable');
    s.timers.drop = setTimeout(() => startPeer(s), DISCONNECT_GRACE);
  } else if (state === 'failed') {
    setStatus(s.attempt >= 2 ? 'blocked' : 'unstable');
    scheduleRestart(s, nextDelay(s));
  }
}

function setExamStatusButtons(status) {
  ui.examStatusButtons.forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.examStatus === status));
  });
}

function playAlertChime() {
  try {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return;
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(784, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(1046, ctx.currentTime + 0.14);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.3);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.31);
    setTimeout(() => ctx.close().catch(() => {}), 500);
  } catch { /* 오디오 재생 불가 시 무시 */ }
}

function renderStudentExamTimer(s) {
  const ms = s.examRunning ? Math.max(0, s.examEndAt - Date.now()) : s.examRemainingMs;
  const sec = Math.max(0, Math.ceil(ms / 1000));
  const m = String(Math.floor(sec / 60)).padStart(2, '0');
  const r = String(sec % 60).padStart(2, '0');
  ui.examRemaining.textContent = `${m}:${r}`;
  ui.examBanner.classList.toggle('urgent', ms > 0 && ms <= 60_000);
}

function handleTeacherCommand(s, cmd) {
  if (cmd.type === 'blackout') {
    ui.blackoutText.textContent = normalizeName(cmd.text).slice(0, 100) || '선생님을 봐 주세요';
    ui.blackoutOverlay.hidden = !cmd.active;
    return;
  }
  if (cmd.type === 'notice') {
    const text = normalizeName(cmd.text).slice(0, 200);
    if (!text) return;
    const now = new Date();
    ui.teacherMsgTime.textContent = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    ui.teacherMsgText.textContent = text;
    ui.teacherMsgBox.hidden = false;
    if (cmd.urgent) playAlertChime();
    return;
  }
  if (cmd.type === 'exam') {
    clearInterval(s.timers.exam);
    if (cmd.reset) {
      s.examRunning = false;
      s.examRemainingMs = 0;
      ui.examBanner.hidden = true;
      return;
    }
    ui.examBanner.hidden = false;
    s.examRunning = Boolean(cmd.active);
    s.examRemainingMs = Math.max(0, Number(cmd.remainingMs) || 0);
    s.examEndAt = Date.now() + s.examRemainingMs;
    renderStudentExamTimer(s);
    if (s.examRunning) {
      s.timers.exam = setInterval(() => {
        if (s.ended || !s.examRunning) return;
        renderStudentExamTimer(s);
        if (s.examEndAt - Date.now() <= 0) {
          s.examRunning = false;
          s.examRemainingMs = 0;
          clearInterval(s.timers.exam);
        }
      }, 500);
    }
    return;
  }
  if (cmd.type === 'resetStatus') {
    s.examStatus = 'working';
    setExamStatusButtons('working');
  }
}

function updateClock(s) {
  const sec = Math.max(0, Math.floor((Date.now() - s.startedAt) / 1000));
  const h = Math.floor(sec / 3600);
  const m = String(Math.floor((sec % 3600) / 60)).padStart(2, '0');
  const r = String(sec % 60).padStart(2, '0');
  ui.timer.textContent = h > 0 ? `${h}:${m}:${r}` : `${m}:${r}`;
}

async function switchScreen() {
  const s = session;
  if (!s || s.ended) return;
  let newStream = null;
  try {
    newStream = await captureScreen();
  } catch (error) {
    if (error.message === 'FULL_SCREEN_REQUIRED') {
      window.alert('창이나 탭이 아니라 "전체 화면"을 선택해 주세요.');
    }
    return;
  }
  if (s.ended || session !== s) {
    newStream.getTracks().forEach((t) => t.stop());
    return;
  }
  const [newTrack] = newStream.getVideoTracks();
  const oldStream = s.stream;
  s.stream = newStream;
  s.bindTrackEnd(newTrack);
  try {
    if (s.peer) await s.peer.replaceTrack(newTrack);
    oldStream.getTracks().forEach((t) => t.stop());
  } catch (error) {
    console.warn('화면 전환 실패', error);
    s.stream = oldStream;
    newStream.getTracks().forEach((t) => t.stop());
  }
}

// ── 종료 ──────────────────────────────────────
function endSession(s, reason) {
  if (s.ended) return;
  s.ended = true;
  stopPeer(s);
  clearTimeout(s.timers.member);
  clearInterval(s.timers.clock);
  clearInterval(s.timers.exam);
  ui.blackoutOverlay.hidden = true;
  ui.teacherMsgBox.hidden = true;
  ui.examBanner.hidden = true;
  s.watchers.forEach((off) => off());
  s.stream.getTracks().forEach((t) => t.stop()); // 화면 캡처 완전 종료
  if (session === s) session = null;

  cleanup = removeMyData(s, reason);
  showView('form');
  notice(ui.message, END_MESSAGES[reason] ?? END_MESSAGES.STOPPED);
}

async function removeMyData(s, reason) {
  const quietly = (promise) => promise.catch((error) => console.warn('정리 건너뜀', error));
  if (reason === 'ROOM_CLOSED') {
    quietly(fb.cancelOnDisconnect(s.paths.member));
    await quietly(fb.discardStudent());
    return;
  }
  // 오프라인이면 삭제가 늦어질 수 있어 기다리지 않는다.
  if (s.approved) quietly(fb.erase(s.paths.signal));
  quietly(fb.erase(s.paths.member).then(() => fb.cancelOnDisconnect(s.paths.member)));
}

// ── 시작 ──────────────────────────────────────
function init() {
  const saved = storage.get(SAVE_KEY);
  ui.room.value = normalizeRoomCode(query.get('room') ?? saved?.room ?? '').slice(0, 6);
  ui.name.value = saved?.name ?? '';
  ui.save.checked = Boolean(saved);
  showView('form');

  if (!isConfigured(firebaseConfig, TURN_WORKER_URL)) {
    ui.join.disabled = true;
    notice(ui.message, '설정이 필요합니다. 관리자는 js/config.js를 입력하세요.');
    return;
  }
  if (!navigator.mediaDevices?.getDisplayMedia) {
    ui.join.disabled = true;
    notice(ui.message,
      '이 기기나 브라우저는 화면 공유를 지원하지 않습니다. 노트북의 Chrome 또는 Edge로 접속하세요.');
    return;
  }

  fb = connectFirebase('student');
  notice(ui.message);
  ui.join.disabled = false;
  ui.room.addEventListener('input', () => {
    const cleaned = normalizeRoomCode(ui.room.value).slice(0, 6);
    if (ui.room.value !== cleaned) ui.room.value = cleaned;
  });
  ui.form.addEventListener('submit', (event) => {
    event.preventDefault();
    join();
  });
  ui.examStatusButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!session || session.ended) return;
      const status = btn.dataset.examStatus;
      session.examStatus = status;
      setExamStatusButtons(status);
      session.peer?.send({ type: 'status', status });
    });
  });
  ui.ackMsg.addEventListener('click', () => {
    ui.teacherMsgBox.hidden = true;
    session?.peer?.send({ type: 'ack' });
  });
  ui.switchScreen.addEventListener('click', () => switchScreen());
  ui.stop.addEventListener('click', () => { if (session) endSession(session, 'STOPPED'); });
  // 공유 중에 실수로 탭을 닫지 않도록 확인한다.
  window.addEventListener('beforeunload', (event) => {
    if (session) event.preventDefault();
  });
}

init();
