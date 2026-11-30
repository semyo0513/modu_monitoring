# 모두의 모니터링 (교실 화면 공유 웹앱)

학생(윈도우 노트북)이 교실 코드로 입장해 전체 화면을 공유하면, 교사가 승인한 뒤 실시간으로 확인합니다.
빌드 과정이 없는 HTML·CSS·ES 모듈이며, GitHub Pages에 파일을 그대로 올립니다.
브라우저는 Chrome 또는 Edge를 사용합니다.

## 파일 구성

| 파일 | 역할 |
| --- | --- |
| `index.html` / `teacher.html` / `student.html` | 처음 화면 / 교사 / 학생 |
| `privacy.html` | 개인정보처리방침 초안(노란색 항목 작성 필요) |
| `css/style.css` | 화면 모양 |
| `js/config.js` | **배포할 때 수정하는 설정** |
| `js/firebase.js` | 로그인, DB, 연결 신호 통로 |
| `js/rtc.js` | 화면 캡처, WebRTC 연결, 화질 조절 |
| `js/student.js` | 입장, 승인 대기, 재연결, 중지 |
| `js/teacher.js` | 로그인, 교실 관리, 승인, 학생 연결 |
| `js/teacher-grid.js` / `js/order.js` | 화면 격자·넘김 / 정렬·순서 계산 |
| `js/common.js` | 입력 검증, 공통 함수 |
| `database.rules.json` | Firebase 콘솔에 붙여 넣는 접근 규칙 |
| `worker/turn.js` | Cloudflare Worker에 배포하는 TURN 계정 발급 코드 |

## 배포 순서

1. **Firebase 프로젝트**: Authentication에서 `익명`과 `Google` 로그인을 켭니다.
   승인된 도메인에 `아이디.github.io`를 추가합니다.
2. **Realtime Database**: 잠금 모드로 만들고, 규칙 탭에 `database.rules.json` 전체를 붙여 넣어 게시합니다.
   국내 리전은 없습니다. 선택 가능한 아시아 리전은 싱가포르(`asia-southeast1`)이며, 만든 뒤에는 바꿀 수 없습니다.
3. **웹 앱 등록**: Firebase 프로젝트 설정에서 웹 앱을 추가하고, 설정 값을 `js/config.js`에 넣습니다.
   `databaseURL`은 Realtime Database 화면의 주소를 복사합니다.
   이 API 키에는 사용하지 않는 API(Gemini 등)를 허용하지 않습니다.
4. **Cloudflare TURN**: TURN 키를 만듭니다.
   ([공식 문서](https://developers.cloudflare.com/calls/turn/generate-credentials))
5. **Cloudflare Worker**: `worker/turn.js`를 배포하고 아래 4개를 등록한 뒤,
   Worker 주소를 `js/config.js`의 `TURN_WORKER_URL`에 넣습니다.

   | 이름 | 종류 | 값 |
   | --- | --- | --- |
   | `ALLOWED_ORIGIN` | 변수 | `https://아이디.github.io` (저장소 경로와 끝의 `/` 없이) |
   | `DB_URL` | 변수 | `databaseURL`과 같은 값 (끝의 `/` 없이) |
   | `TURN_KEY_ID` | Secret | TURN 키 ID |
   | `TURN_KEY_API_TOKEN` | Secret | TURN 키 API 토큰 |

6. **GitHub**: 압축을 푼 뒤 폴더 구조를 유지해 공개 저장소에 올립니다(`index.html`이 최상위).
   Settings → Pages에서 `main` 브랜치의 `/(root)`를 선택합니다.
   TURN 토큰, 서비스 계정 키, 학생 명단은 올리지 않습니다.
7. **교사 등록**: `https://아이디.github.io/저장소이름/teacher.html`에서 로그인하면 UID가 표시됩니다.
   Realtime Database 데이터 탭에 `teachers/UID`를 불리언 `true`로 추가하고 새로고침합니다.
8. **확인**: 교실을 만들고 다른 노트북에서 학생 주소로 입장합니다. 시험할 때는 가명을 씁니다.

## 수업 전 점검 (순서대로)

| 단계 | 확인할 것 | 통과 기준 |
| --- | --- | --- |
| 1:1 연결 | 노트북 2대 | 화면이 보이고, 창·탭 선택은 거절됨 |
| 권한 | 등록하지 않은 Google 계정 | 교실을 만들 수 없음 |
| 학교 망 | 교실 와이파이에서 5대 | 모두 연결됨 |
| 중계 | 학생 주소 뒤에 `&relay=1` 추가 | 교사 타일에 `중계` 표시 |
| 학급 전체 | 30대, 10분 이상 | 교사 PC 부하, 끊김, 글자 판독에 문제가 없음 |
| 학교 절차 | 학운위 심의 대상 여부, 보호자 동의, 처리방침 | 담당자 확인 완료 |

## 사용법

- 화면은 **가림 상태로 시작**합니다. `가림 중 · 화면 보기`를 누르면 보입니다.
- **격자 보기**: `36` / `25` / `16` / `9` / `4` / `1` 화면 전환 지원
- **단축키**: `Esc` 즉시 가리기, `Space` / `H` 가림 전환, `←` `→` 이전·다음, `1` `2` `3` `4` 보기 전환(1/4/9/25)
- **검색·정렬·알림**: 학생 이름 실시간 검색, 입장순/이름순 정렬, `★` 상단 고정, 대기 학생 알림음
- **일괄 관리**: 승인 대기 학생 `모두 승인` / `모두 거절`
- 학생 화면을 누르면 1화면으로 확대되고, 다시 누르면 돌아갑니다. (`1`/`4` 화면에서는 해상도·FPS가 표시됩니다.)
- `↻` 다시 연결, `✕` 내보내기, `⛶` 전체 화면
- 학생은 공유 중에도 `화면 다시 선택`으로 승인 대기 없이 모니터를 바꿀 수 있습니다.
- 수업이 끝나면 **전체 종료**를 누릅니다. 창만 닫았다면 다음 로그인 때 지난 교실을 삭제합니다.
  로그인은 탭을 닫으면 해제되고, 지난 교실 코드는 그 컴퓨터의 브라우저에 기록됩니다.
- 교실 하나는 교사 탭 하나에서만 엽니다.

## 문제 해결

| 증상 | 확인할 것 |
| --- | --- |
| `설정이 필요합니다` | `js/config.js`에 `YOUR_`로 시작하는 값이 남았는지 |
| `불러오는 중`에서 멈춤 | 파일 위치, 학교 망의 `www.gstatic.com` 차단 여부, 브라우저 콘솔 오류 |
| 로그인 실패 | Google 로그인 사용 설정, 승인된 도메인, 팝업 차단 |
| 교실을 만들지 못함 | 규칙 게시 여부, `teachers/UID` 값이 불리언 `true`인지 |
| 중계 서버(TURN) 계정 경고 | Worker의 변수 2개와 Secret 2개, `config.js`의 Worker 주소 |
| 연결이 계속 실패 | 학교 방화벽, TURN 설정 |

주소를 파일로 직접 열면(`file://`) 동작하지 않습니다. GitHub Pages 주소로 접속합니다.
