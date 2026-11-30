// js/teacher-grid.js : 학생 화면 격자 - 타일, 36·25·16·9·4·1 보기, 넘김, 가리기, 검색, 선택, 수행평가 상태
// DB를 직접 다루지 않는다. 연결·내보내기는 teacher.js가 전달한 함수를 호출한다.
import { planQuality } from './rtc.js';
import {
  sortStudents, pageCount, clampPage, stepPage, pageItems, createRandomRotation,
} from './order.js';

const STATE_TEXT = {
  waiting: '연결 대기',
  new: '연결 중',
  connecting: '연결 중',
  connected: '',
  disconnected: '연결 불안정',
  failed: '연결 실패 · 재시도 대기',
  closed: '연결 종료',
};

// 문자열은 항상 textContent로 넣는다(HTML로 해석되지 않음).
function element(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function button(className, text, label, onClick) {
  const el = element('button', className, text);
  el.type = 'button';
  el.title = label;
  el.setAttribute('aria-label', label);
  el.addEventListener('click', onClick);
  return el;
}

export function createGrid({ container, onReconnect, onRemove, onChange }) {
  const tiles = new Map(); // uid -> 타일 정보
  const starred = new Set(); // 이름을 저장하지 않도록 메모리에만 둔다.
  const selected = new Set();
  const rotation = createRandomRotation();
  const view = {
    size: 25, page: 0, sort: 'joined', random: false,
    auto: false, seconds: 3, covered: true, filter: '', statusFilter: 'all',
  };
  let lastSize = 25; // 1화면에서 돌아갈 보기
  let focus = null; // 1화면에서 보고 있는 학생
  let timer = 0;

  const matchesStatus = (tile) => {
    if (view.statusFilter === 'all') return true;
    if (view.statusFilter === 'blackout') return tile.blackout;
    return tile.examStatus === view.statusFilter;
  };

  const ordered = () => {
    const query = view.filter.trim().toLowerCase();
    const list = [...tiles.values()]
      .filter((t) => (!query || t.info.name.toLowerCase().includes(query)) && matchesStatus(t))
      .map((t) => t.info);
    return sortStudents(list, { mode: view.sort, starred });
  };

  function updateMeta(tile) {
    const drop = tile.drops > 0 ? `끊김 ${tile.drops}` : '';
    const parts = [tile.routeText, tile.statsText, drop].filter(Boolean);
    tile.meta.textContent = parts.join(' · ');
  }

  function updateBadge(tile) {
    if (tile.blackout) {
      tile.badge.dataset.kind = 'blackout';
      tile.badge.textContent = '⬛ 검은 화면';
    } else if (tile.examStatus === 'help') {
      tile.badge.dataset.kind = 'help';
      tile.badge.textContent = '✋ 도움 요청';
    } else if (tile.examStatus === 'done') {
      tile.badge.dataset.kind = 'done';
      tile.badge.textContent = '✅ 제출 완료';
    } else {
      tile.badge.dataset.kind = '';
      tile.badge.textContent = '';
    }
  }

  function render() {
    const list = ordered();
    const count = pageCount(list.length, view.size);
    // 1화면에서는 인원·정렬이 바뀌어도 보던 학생을 유지한다.
    if (view.size === 1 && focus) {
      const index = list.findIndex((s) => s.uid === focus);
      if (index >= 0) view.page = index;
    }
    view.page = clampPage(view.page, count);
    if (view.size === 1) focus = list[view.page]?.uid ?? null;

    const visible = pageItems(list, view.page, view.size).map((s) => s.uid);

    // 1화면이거나 자동 넘김이면 다음 학생을 낮은 화질로 미리 받는다.
    let nextId = null;
    if (count > 1 && (view.size === 1 || view.auto)) {
      const next = view.auto && view.random
        ? rotation.peek(count, view.page)
        : stepPage(view.page, 1, count);
      nextId = pageItems(list, next, view.size)[0]?.uid ?? null;
    }

    // 가림 상태에서는 모든 학생의 영상 전송을 멈춘다.
    const allIds = [...tiles.keys()];
    const levels = planQuality(
      allIds,
      view.covered ? [] : visible,
      view.size,
      view.covered ? null : nextId,
    );

    const shown = new Set(visible);
    const orderIndex = new Map(list.map((s, i) => [s.uid, i]));
    let connected = 0;
    let helpCount = 0;
    let doneCount = 0;
    let blackoutCount = 0;

    tiles.forEach((tile, uid) => {
      const isShown = shown.has(uid);
      tile.root.style.order = orderIndex.get(uid) ?? 0; // DOM을 옮기지 않아 영상이 끊기지 않는다.
      tile.root.hidden = !isShown;
      tile.star.setAttribute('aria-pressed', String(starred.has(uid)));
      const isSelected = selected.has(uid);
      tile.select.checked = isSelected;
      tile.root.classList.toggle('selected', isSelected);

      if (tile.state === 'connected') connected += 1;
      if (tile.examStatus === 'help') helpCount += 1;
      if (tile.examStatus === 'done') doneCount += 1;
      if (tile.blackout) blackoutCount += 1;

      if (tile.level !== levels[uid]) {
        tile.level = levels[uid];
        tile.setLevel(tile.level);
      }
    });

    container.dataset.size = view.size;
    container.classList.toggle('covered', view.covered);
    onChange({
      ...view,
      pages: count,
      filteredTotal: list.length,
      total: tiles.size,
      connected,
      helpCount,
      doneCount,
      blackoutCount,
      selectedIds: [...selected],
      visibleIds: visible,
    });
  }

  function restartTimer() {
    clearInterval(timer);
    timer = 0;
    if (view.auto) timer = setInterval(advance, view.seconds * 1000);
  }

  function goTo(page) {
    view.page = page;
    focus = view.size === 1 ? ordered()[page]?.uid ?? null : null;
    render();
  }

  function advance() {
    const count = pageCount(ordered().length, view.size);
    if (view.covered || count <= 1) return; // 가림 중에는 넘기지 않는다.
    goTo(view.random ? rotation.take(count, view.page) : stepPage(view.page, 1, count));
  }

  function openOne(uid) {
    if (view.size === 1) {
      view.size = lastSize;
      focus = null;
      view.page = Math.floor(ordered().findIndex((s) => s.uid === uid) / view.size);
    } else {
      lastSize = view.size;
      view.size = 1;
      focus = uid;
    }
    rotation.reset();
    render();
  }

  return {
    // info: {uid, name, joinedAt}, setLevel: 화질 명령을 보내는 함수
    add(info, setLevel) {
      const root = element('figure', 'tile');
      root.dataset.state = 'waiting';
      root.dataset.exam = 'working';
      const screen = button('tile-screen', undefined, '크게 보기 / 돌아가기', () => openOne(info.uid));
      const video = element('video');
      video.muted = true;
      video.autoplay = true;
      video.playsInline = true;
      const cover = element('span', 'tile-cover', '화면 가림');
      const badge = element('span', 'tile-badge');
      const status = element('span', 'tile-status', STATE_TEXT.waiting);
      screen.append(video, cover, badge, status);

      const caption = element('figcaption');
      const select = element('input', 'tile-select');
      select.type = 'checkbox';
      select.setAttribute('aria-label', `${info.name} 선택`);
      select.addEventListener('change', () => {
        if (select.checked) selected.add(info.uid);
        else selected.delete(info.uid);
        render();
      });
      const dot = element('span', 'tile-dot');
      const star = button('star', '★', '위에 고정', () => {
        if (!starred.delete(info.uid)) starred.add(info.uid);
        render();
      });
      const name = element('span', 'tile-name', info.name);
      const meta = element('span', 'tile-meta');
      const reconnect = button('tile-action', '↻', '다시 연결', () => onReconnect(info.uid));
      const remove = button('tile-action', '✕', '내보내기', () => onRemove(tiles.get(info.uid).info));
      caption.append(select, dot, star, name, meta, reconnect, remove);

      root.append(screen, caption);
      container.append(root);
      tiles.set(info.uid, {
        info, root, video, name, status, meta, badge, select, star, setLevel,
        level: null, state: 'waiting', examStatus: 'working', blackout: false,
        routeText: '', statsText: '', drops: 0,
      });
      render();
    },

    update(info) {
      const tile = tiles.get(info.uid);
      if (!tile || (tile.info.name === info.name && tile.info.joinedAt === info.joinedAt)) return;
      tile.info = info;
      tile.name.textContent = info.name;
      tile.select.setAttribute('aria-label', `${info.name} 선택`);
      render();
    },

    setStream(uid, stream) {
      const tile = tiles.get(uid);
      if (!tile) return;
      tile.video.srcObject = stream;
      tile.video.play().catch(() => {});
    },

    setState(uid, state) {
      const tile = tiles.get(uid);
      if (!tile) return;
      const prev = tile.state;
      tile.state = state;
      tile.root.dataset.state = state;
      tile.status.textContent = STATE_TEXT[state] ?? '';
      if (prev === 'connected' && (state === 'disconnected' || state === 'failed')) {
        tile.drops += 1;
        updateMeta(tile);
      }
      if (state !== 'connected') {
        tile.routeText = '';
        tile.statsText = '';
        updateMeta(tile);
      }
      render();
    },

    setExamStatus(uid, examStatus) {
      const tile = tiles.get(uid);
      if (!tile) return;
      tile.examStatus = examStatus;
      tile.root.dataset.exam = examStatus;
      updateBadge(tile);
      render();
    },

    setBlackout(uid, active) {
      const tile = tiles.get(uid);
      if (!tile) return;
      tile.blackout = Boolean(active);
      updateBadge(tile);
      render();
    },

    selectVisible() {
      const visible = pageItems(ordered(), view.page, view.size);
      visible.forEach((s) => selected.add(s.uid));
      render();
    },

    selectIncomplete() {
      tiles.forEach((tile, uid) => {
        if (tile.examStatus !== 'done') selected.add(uid);
      });
      render();
    },

    clearSelection() {
      selected.clear();
      render();
    },

    resetExamStatuses() {
      tiles.forEach((tile) => {
        tile.examStatus = 'working';
        tile.root.dataset.exam = 'working';
        tile.drops = 0;
        updateBadge(tile);
        updateMeta(tile);
      });
      render();
    },

    // 연결 경로 표시: '직접' 또는 '중계'
    setRoute(uid, text) {
      const tile = tiles.get(uid);
      if (!tile) return;
      tile.routeText = text;
      updateMeta(tile);
    },

    // 해상도·프레임 표시 (예: '1080p 10fps')
    setStats(uid, text) {
      const tile = tiles.get(uid);
      if (!tile) return;
      tile.statsText = text;
      updateMeta(tile);
    },

    // 다시 연결할 때 이전 영상의 마지막 장면을 지운다.
    clearStream(uid) {
      const tile = tiles.get(uid);
      if (tile) tile.video.srcObject = null;
    },

    remove(uid) {
      const tile = tiles.get(uid);
      if (!tile) return;
      tile.video.srcObject = null;
      tile.root.remove();
      tiles.delete(uid);
      starred.delete(uid);
      selected.delete(uid);
      if (focus === uid) focus = null;
      render();
    },

    setSize(size) {
      if (size === view.size) return;
      if (size === 1) lastSize = view.size;
      view.size = size;
      view.page = 0;
      focus = null;
      rotation.reset();
      render();
    },

    move(delta) {
      goTo(stepPage(view.page, delta, pageCount(ordered().length, view.size)));
      restartTimer(); // 직접 넘긴 직후 자동으로 또 넘어가지 않게 한다.
    },

    // sort, random, auto, seconds, covered, filter, statusFilter 변경
    set(options) {
      Object.assign(view, options);
      if ('random' in options || 'filter' in options || 'statusFilter' in options) rotation.reset();
      if ('filter' in options || 'statusFilter' in options) view.page = 0;
      if ('auto' in options || 'seconds' in options) restartTimer();
      render();
    },

    // 교실을 나갈 때 초기 상태로 되돌린다.
    reset() {
      clearInterval(timer);
      tiles.forEach((t) => { t.video.srcObject = null; });
      tiles.clear();
      starred.clear();
      selected.clear();
      rotation.reset();
      container.replaceChildren();
      Object.assign(view, {
        size: 25, page: 0, sort: 'joined', random: false,
        auto: false, seconds: 3, covered: true, filter: '', statusFilter: 'all',
      });
      lastSize = 25;
      focus = null;
      render();
    },
  };
}
