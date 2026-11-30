// worker/turn.js : 승인된 사용자에게만 임시 TURN 자격증명을 발급하는 Cloudflare Worker
// 환경변수: ALLOWED_ORIGIN(예: https://아이디.github.io), DB_URL(끝의 / 제외)
// 비밀값(Secret): TURN_KEY_ID, TURN_KEY_API_TOKEN  -> GitHub에는 절대 올리지 않는다.
export default {
  async fetch(request, env) {
    const cors = {
      'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Cache-Control': 'no-store',
      'Vary': 'Origin',
    };
    const reply = (status, body) => new Response(
      body ? JSON.stringify(body) : null,
      { status, headers: { ...cors, 'Content-Type': 'application/json' } },
    );

    if (request.headers.get('Origin') !== env.ALLOWED_ORIGIN) return reply(403, { error: 'origin' });
    if (request.method === 'OPTIONS') return reply(204);
    if (request.method !== 'POST') return reply(405, { error: 'method' });

    // 입력 검증
    const token = (request.headers.get('Authorization') || '').replace(/^Bearer /, '');
    const body = await request.json().catch(() => null);
    const room = String(body?.room ?? '');
    const uid = String(body?.uid ?? '');
    if (!token || !/^[A-HJ-NP-Z2-9]{6}$/.test(room) || !/^[A-Za-z0-9]{1,128}$/.test(uid)) {
      return reply(400, { error: 'input' });
    }

    try {
      // 토큰 검증과 권한 확인은 DB 보안 규칙이 한다.
      // 위조 토큰이거나 남의 uid면 거절되고, 승인 전이면 null이 온다.
      const check = await fetch(
        `${env.DB_URL}/rooms/${room}/approved/${uid}.json?auth=${encodeURIComponent(token)}`,
      );
      if (!check.ok || (await check.json()) !== true) return reply(403, { error: 'not-approved' });

      const turn = await fetch(
        `https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ ttl: 7200 }), // 2시간
        },
      );
      if (!turn.ok) return reply(502, { error: 'turn' });
      const { iceServers } = await turn.json();

      // 53번 포트 주소는 제외(브라우저에서 연결 지연의 원인이 될 수 있음)
      const filtered = [].concat(iceServers)
        .map((s) => ({ ...s, urls: [].concat(s.urls).filter((u) => !/:53(\?|$)/.test(u)) }))
        .filter((s) => s.urls.length);
      return reply(200, { iceServers: filtered });
    } catch {
      return reply(502, { error: 'upstream' });
    }
  },
};
