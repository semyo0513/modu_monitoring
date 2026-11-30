// js/firebase.js : Firebase 초기화, 로그인, DB 접근, rtc.js용 신호 통로(io)
// 화면 코드(student.js, teacher.js)는 Firebase SDK를 직접 가져오지 않고 이 파일만 사용한다.
// SDK 버전을 올릴 때는 아래 세 줄의 버전을 같은 값으로 바꾼다.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js';
import {
  initializeAuth, browserSessionPersistence, browserPopupRedirectResolver,
  GoogleAuthProvider, signInAnonymously, signInWithPopup, signOut, deleteUser,
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js';
import {
  getDatabase, ref, get, set, update, push, remove,
  onValue, onChildAdded, onDisconnect, serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-database.js';
import { firebaseConfig } from './config.js';

const warn = (label) => (error) => console.warn(label, error);

// role: 'teacher' 또는 'student'
// 앱 이름을 나눠야 같은 브라우저에서 학생 익명 로그인이 교사 로그인을 덮어쓰지 않는다.
export function connectFirebase(role) {
  const app = initializeApp(firebaseConfig, role);
  const auth = initializeAuth(app, {
    persistence: browserSessionPersistence, // 탭을 닫으면 로그인 해제(공용 PC 대비)
    // 팝업 로그인 구성요소는 교사에게만 필요하다.
    ...(role === 'teacher' && { popupRedirectResolver: browserPopupRedirectResolver }),
  });
  const db = getDatabase(app);
  const at = (path) => ref(db, path);

  // 저장된 로그인 상태를 복원한 뒤의 사용자(없으면 null)
  async function currentUser() {
    await auth.authStateReady();
    return auth.currentUser;
  }

  return {
    currentUser,

    // ── 로그인 ───────────────────────────────
    async signInStudent() {
      return (await currentUser()) ?? (await signInAnonymously(auth)).user;
    },

    // 팝업 차단을 피하려면 클릭 처리 함수에서 await 없이 바로 호출해야 한다.
    signInTeacher() {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      return signInWithPopup(auth, provider).then((result) => result.user);
    },

    signOut: () => signOut(auth),

    // 수업이 끝난 학생의 익명 계정을 지운다. 삭제에 실패하면 로그아웃만 한다.
    async discardStudent() {
      const user = auth.currentUser;
      if (!user?.isAnonymous) return;
      try {
        await deleteUser(user);
      } catch (error) {
        console.warn('익명 계정 삭제 실패', error);
        await signOut(auth).catch(warn('로그아웃 실패'));
      }
    },

    // ── 데이터 ───────────────────────────────
    serverTime: () => serverTimestamp(),
    read: async (path) => (await get(at(path))).val(),
    write: (path, value) => set(at(path), value),
    patch: (path, values) => update(at(path), values),
    erase: (path) => remove(at(path)),
    // 구독 해제 함수를 반환한다.
    watch: (path, callback, onError = warn(`구독 실패: ${path}`)) =>
      onValue(at(path), (snap) => callback(snap.val()), onError),

    // ── 접속 상태 ────────────────────────────
    watchConnection: (callback) =>
      onValue(at('.info/connected'), (snap) => callback(snap.val() === true)),
    removeOnDisconnect: (path) => onDisconnect(at(path)).remove(),
    cancelOnDisconnect: (path) => onDisconnect(at(path)).cancel(),

    // ── rtc.js 신호 통로 (기준: rooms/{교실코드}/signals/{학생uid}) ──
    createIo(room, studentUid) {
      const base = `rooms/${room}/signals/${studentUid}`;
      const child = (key) => at(`${base}/${key}`);
      return {
        set: (key, value) => set(child(key), value),
        push: (key, value) => push(child(key), value).catch(warn(`신호 전송 실패: ${key}`)),
        remove: () => remove(at(base)),
        onValue: (key, cb) =>
          onValue(child(key), (snap) => cb(snap.val()), warn(`신호 구독 종료: ${key}`)),
        onChild: (key, cb) =>
          onChildAdded(child(key), (snap) => cb(snap.val()), warn(`신호 구독 종료: ${key}`)),
      };
    },
  };
}
