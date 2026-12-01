// js/config.js : 배포하는 사람이 수정하는 설정 파일
//
// - Firebase 웹 설정 값은 브라우저에 공개되는 값이다. 접근 제어는 database.rules.json이 맡는다.
// - TURN 키, TURN API 토큰, 서비스 계정 키는 이 파일에 절대 넣지 않는다(GitHub에 공개됨).
// - 'YOUR_'로 시작하는 값이 하나라도 남아 있으면 화면에 "설정이 필요합니다"가 표시된다.

export const firebaseConfig = {
  apiKey: 'AIzaSyDXU-6uUn9ZnRI6K4RDBOUES_kKVSVsT9s',
  authDomain: 'gas-web-80bc9.firebaseapp.com',
  // Realtime Database 화면에 표시되는 주소를 그대로 복사한다(리전에 따라 형식이 다르다).
  databaseURL: 'https://gas-web-80bc9-default-rtdb.asia-southeast1.firebasedatabase.app',
  projectId: 'gas-web-80bc9',
  appId: '1:980627123442:web:ff58d6eec064ff0e52b46b',
};

// worker/turn.js를 배포한 Cloudflare Worker 주소 (비워 두면 Worker 없이 STUN 직접 연결로 동작)
export const TURN_WORKER_URL = '';
