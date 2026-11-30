// js/common.js : 교사·학생 화면이 함께 쓰는 입력 검증과 도우미 함수

// 헷갈리는 글자(I, O, 0, 1)를 뺀 32자. database.rules.json의 정규식과 같아야 한다.
const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_PATTERN = /^[A-HJ-NP-Z2-9]{6}$/;
export const NAME_MAX = 20;

// 보안 난수로 6자리 교실 코드를 만든다. 256은 32의 배수라 글자별 확률이 같다.
export function createRoomCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(bytes, (b) => ROOM_ALPHABET[b % ROOM_ALPHABET.length]).join('');
}

export const normalizeRoomCode = (raw) => String(raw ?? '').toUpperCase().replace(/\s+/g, '');
export const isRoomCode = (value) => ROOM_PATTERN.test(value);

// 제어 문자와 글자 방향을 뒤집는 문자를 지우고 공백을 정리한다.
// 화면에 넣을 때는 이 함수와 별개로 반드시 textContent를 사용한다.
export function normalizeName(raw) {
  return String(raw ?? '')
    .replace(/[\u0000-\u001F\u007F-\u009F​‎‏‪-‮⁦-⁩]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export const $ = (selector) => document.querySelector(selector);

// data-view 속성이 있는 영역 중 하나만 보여준다.
export function showView(name) {
  document.querySelectorAll('[data-view]').forEach((el) => {
    el.hidden = el.dataset.view !== name;
  });
}

// 안내 문구 표시. 빈 문자열이면 숨긴다.
export function notice(element, message = '') {
  element.textContent = message;
  element.hidden = !message;
}

// 저장소는 브라우저 설정에 따라 예외를 던질 수 있다.
export const storage = {
  get(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 저장 불가: 무시 */ }
  },
  remove(key) {
    try { localStorage.removeItem(key); } catch { /* 저장 불가: 무시 */ }
  },
};

export const isConfigured = (...values) => !JSON.stringify(values).includes('YOUR_');
