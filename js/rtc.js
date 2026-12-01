// js/rtc.js : WebRTC 공통 모듈 (Firebase에 직접 의존하지 않음)
// io = rooms/{교실코드}/signals/{학생uid} 기준 신호 통로
//   io.set(key, value)   io.push(key, value)   io.remove()
//   io.onValue(key, cb)  io.onChild(key, cb)   -> 둘 다 구독 해제 함수를 반환

// 화질 목표값(시작값). 교실에서 측정한 뒤 조정한다.
export const QUALITY = Object.freeze({
  off:  { active: false },
  low:  { active: true, height: 360,  maxBitrate: 150_000,   maxFramerate: 3 },
  mid:  { active: true, height: 540,  maxBitrate: 400_000,   maxFramerate: 5 },
  high: { active: true, height: 1080, maxBitrate: 1_200_000, maxFramerate: 10 },
});

const FALLBACK_ICE = [
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.l.google.com:19302' },
];

// 승인된 사용자만 Worker에서 임시 TURN 자격증명을 받는다. Worker 주소가 비어 있으면 STUN 직접 연결을 사용한다.
export async function getIceServers(workerUrl, user, room) {
  if (!workerUrl || workerUrl.includes('YOUR_')) return FALLBACK_ICE;
  try {
    const res = await fetch(workerUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${await user.getIdToken()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ room, uid: user.uid }),
      signal: AbortSignal.timeout(8000), // 응답이 없으면 직접 연결로 넘어간다.
    });
    if (!res.ok) throw new Error(`TURN ${res.status}`);
    return (await res.json()).iceServers;
  } catch (err) {
    console.warn('TURN 없이 직접 연결만 시도합니다.', err);
    return FALLBACK_ICE;
  }
}

// 학생: 버튼 클릭 직후 가장 먼저 호출한다. 로그인 등을 먼저 await하면 거부될 수 있다.
export async function captureScreen() {
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: { displaySurface: 'monitor', frameRate: { max: 10 } },
    audio: false,
    monitorTypeSurfaces: 'include',
  });
  // 위 옵션은 선택창의 '힌트'일 뿐이므로 실제 선택 결과를 검사한다.
  // 이 값을 알려주지 않는 브라우저는 통과한다(수업용은 Chrome, Edge 권장).
  const surface = stream.getVideoTracks()[0].getSettings().displaySurface;
  if (surface && surface !== 'monitor') {
    stream.getTracks().forEach((t) => t.stop());
    throw new Error('FULL_SCREEN_REQUIRED');
  }
  return stream;
}

export async function applyQuality(sender, level) {
  const q = QUALITY[level];
  const params = sender.getParameters();
  if (!q || !params.encodings?.length) return;
  const enc = params.encodings[0];
  enc.active = q.active;
  if (q.active) {
    const height = sender.track?.getSettings().height || q.height;
    enc.scaleResolutionDownBy = Math.max(1, height / q.height);
    enc.maxBitrate = q.maxBitrate;
    enc.maxFramerate = q.maxFramerate;
  }
  await sender.setParameters(params);
}

// 교사 화면: 보이는 칸 수에 따라 학생별 화질을 정한다. nextId는 자동 넘김의 다음 학생.
export function planQuality(allIds, visibleIds, viewSize, nextId = null) {
  const visible = new Set(visibleIds);
  const shown = viewSize === 1 ? 'high' : viewSize <= 4 ? 'mid' : 'low';
  return Object.fromEntries(allIds.map((id) => [
    id, visible.has(id) ? shown : id === nextId ? 'low' : 'off',
  ]));
}

// 상대의 ICE 후보가 SDP보다 먼저 도착하면 잠시 보관한다.
function candidateQueue(pc) {
  const waiting = [];
  const add = (c) => pc.addIceCandidate(c).catch(console.warn);
  return {
    push(c) { if (pc.remoteDescription) add(c); else waiting.push(c); },
    flush() { waiting.splice(0).forEach(add); },
  };
}

// iceTransportPolicy: 'relay'는 학교 망에서 TURN 중계만 따로 시험할 때 사용한다.
export async function createStudentPeer({
  stream, iceServers, io, onState = () => {}, onCommand = () => {}, onChannelOpen = () => {},
  iceTransportPolicy = 'all',
}) {
  const pc = new RTCPeerConnection({ iceServers, iceTransportPolicy });
  const queue = candidateQueue(pc);
  const [track] = stream.getVideoTracks();
  track.contentHint = 'detail'; // 글자 선명도 우선
  const sender = pc.addTrack(track, stream);

  // 화질·제어 명령 통로(교사 <-> 학생)
  const channel = pc.createDataChannel('control');
  let level = 'low';
  let chain = Promise.resolve(); // setParameters가 겹치지 않게 순서대로 실행
  const apply = () => { chain = chain.then(() => applyQuality(sender, level)).catch(console.warn); };
  channel.onopen = () => {
    apply();
    onChannelOpen();
  };
  channel.onmessage = ({ data }) => {
    if (Object.hasOwn(QUALITY, data)) {
      level = data;
      apply();
      return;
    }
    try {
      const msg = JSON.parse(data);
      if (msg && typeof msg === 'object') {
        if (msg.type === 'quality' && Object.hasOwn(QUALITY, msg.level)) {
          level = msg.level;
          apply();
        } else {
          onCommand(msg);
        }
      }
    } catch { /* 잘못된 데이터 무시 */ }
  };

  pc.onicecandidate = ({ candidate }) => {
    if (candidate) io.push('studentIce', candidate.toJSON());
  };
  pc.onconnectionstatechange = () => onState(pc.connectionState);

  try {
    await io.remove(); // 이전 연결의 신호 삭제
    await pc.setLocalDescription(await pc.createOffer());
    await io.set('offer', { type: 'offer', sdp: pc.localDescription.sdp });
  } catch (err) {
    pc.close(); // 권한 오류 등으로 실패하면 연결 객체를 남기지 않는다.
    throw err;
  }

  const unsubscribe = [
    io.onValue('answer', async (answer) => {
      if (!answer || pc.signalingState !== 'have-local-offer') return;
      await pc.setRemoteDescription(answer);
      queue.flush();
    }),
    io.onChild('teacherIce', (c) => queue.push(c)),
  ];

  return {
    pc,
    send(payload) {
      if (channel.readyState !== 'open') return false;
      channel.send(typeof payload === 'string' ? payload : JSON.stringify(payload));
      return true;
    },
    async replaceTrack(newTrack) {
      newTrack.contentHint = 'detail';
      await sender.replaceTrack(newTrack);
      await applyQuality(sender, level);
    },
    // 화면 트랙 중지는 호출하는 쪽에서 한다(재연결 때 같은 화면을 다시 쓰기 위해).
    close() { unsubscribe.forEach((off) => off()); pc.close(); },
  };
}

// iceServers: 배열 또는 배열을 돌려주는 함수(만료 전에 새 TURN 계정을 받기 위함)
export function createTeacherPeer({
  iceServers, io, onStream, onState = () => {}, onMessage = () => {}, onChannelOpen = () => {},
}) {
  let pc = null;
  let channel = null;
  let offIce = null;
  let wanted = 'low';
  let sequence = 0; // 가장 최근 offer만 처리하기 위한 순번

  const reset = () => { offIce?.(); pc?.close(); offIce = pc = channel = null; };
  const sendQuality = () => { if (channel?.readyState === 'open') channel.send(wanted); };
  const sendPayload = (payload) => {
    if (channel?.readyState !== 'open') return false;
    channel.send(typeof payload === 'string' ? payload : JSON.stringify(payload));
    return true;
  };

  // 학생이 새 offer를 올릴 때마다(최초·재연결) 연결을 새로 만든다.
  const offOffer = io.onValue('offer', async (offer) => {
    const turn = ++sequence;
    reset();
    if (!offer) return;
    const servers = typeof iceServers === 'function' ? await iceServers() : iceServers;
    if (turn !== sequence) return;
    const peer = (pc = new RTCPeerConnection({ iceServers: servers }));
    const queue = candidateQueue(peer);
    peer.ontrack = ({ streams }) => onStream(streams[0]);
    peer.onconnectionstatechange = () => onState(peer.connectionState);
    peer.ondatachannel = (event) => {
      channel = event.channel;
      channel.onopen = () => {
        sendQuality();
        onChannelOpen();
      };
      channel.onmessage = ({ data }) => {
        try {
          const msg = JSON.parse(data);
          if (msg && typeof msg === 'object') onMessage(msg);
        } catch { /* 잘못된 데이터 무시 */ }
      };
      if (channel.readyState === 'open') {
        sendQuality();
        onChannelOpen();
      }
    };
    peer.onicecandidate = ({ candidate }) => {
      if (candidate) io.push('teacherIce', candidate.toJSON());
    };
    try {
      await peer.setRemoteDescription(offer);
      if (peer !== pc) return;
      offIce = io.onChild('studentIce', (c) => queue.push(c));
      queue.flush();
      await peer.setLocalDescription(await peer.createAnswer());
      if (peer !== pc) return;
      await io.set('answer', { type: 'answer', sdp: peer.localDescription.sdp });
    } catch (err) {
      if (peer === pc) console.error('연결 실패', err);
    }
  });

  return {
    setQuality(level) { wanted = level; sendQuality(); },
    send: sendPayload,
    getPc: () => pc,
    close() { sequence += 1; offOffer(); reset(); },
  };
}
