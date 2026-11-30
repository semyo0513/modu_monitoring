// js/order.js : 학생 정렬, 페이지 계산, 랜덤 넘김 (화면에 의존하지 않는 순수 함수)

// 별표(★) 학생을 위에 고정하고, 그 안에서 입장순 또는 이름순으로 정렬한다.
export function sortStudents(students, { mode = 'joined', starred = new Set() } = {}) {
  const byJoined = (a, b) => a.joinedAt - b.joinedAt || a.uid.localeCompare(b.uid);
  const byName = (a, b) => a.name.localeCompare(b.name, 'ko', { numeric: true }) || byJoined(a, b);
  const compare = mode === 'name' ? byName : byJoined;
  return [...students].sort(
    (a, b) => Number(starred.has(b.uid)) - Number(starred.has(a.uid)) || compare(a, b),
  );
}

export const pageCount = (total, size) => Math.max(1, Math.ceil(total / size));
export const clampPage = (page, count) => Math.min(Math.max(page, 0), count - 1);
export const stepPage = (page, delta, count) => (((page + delta) % count) + count) % count;
export const pageItems = (items, page, size) => items.slice(page * size, (page + 1) * size);

// 랜덤 넘김: 한 바퀴 동안 모든 페이지를 한 번씩 보여준다.
// peek()은 다음 페이지를 미리 알려주고(미리 받기), take()가 실제로 넘긴다.
export function createRandomRotation(random = Math.random) {
  let queue = [];
  let size = 0;

  function shuffle(list) {
    for (let i = list.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
    return list;
  }

  function prepare(count, current) {
    const pages = [...Array(count).keys()];
    if (count !== size) {
      // 첫 바퀴(또는 인원 변경): 지금 보는 페이지는 이미 본 것으로 친다.
      size = count;
      queue = shuffle(pages.filter((p) => p !== current));
    } else if (!queue.length) {
      // 다음 바퀴: 방금 본 페이지가 바로 다시 나오지 않게 한다.
      queue = shuffle(pages);
      if (queue.length > 1 && queue[0] === current) queue.push(queue.shift());
    }
  }

  return {
    peek(count, current) {
      if (count <= 1) return 0;
      prepare(count, current);
      return queue[0];
    },
    take(count, current) {
      if (count <= 1) return 0;
      prepare(count, current);
      return queue.shift();
    },
    reset() {
      queue = [];
      size = 0;
    },
  };
}
