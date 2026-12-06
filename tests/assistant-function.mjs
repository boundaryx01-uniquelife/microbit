// 도우미 서버 함수 오프라인 시험: 가짜 Claude API 서버로 요청 형식·응답 처리·오류 처리를 확인 (실제 API 호출·요금 없음)
// 실행: node tests/assistant-function.mjs
import http from 'node:http';

let last = null, mode = 'ok';
let seq = [];
const reqs = [];
const GOOD = '// 앞으로 걷기\nrobodog.gesture(deflib.Posture.Ready)\nrobodog.move(deflib.MoveDirection.Forward, 25)\nbasic.pause(2000)\nrobodog.stop()';
const CODES = {
  ok: GOOD,
  nofn: 'robodog.walk(25)',                                                                  // E1 없는 블록
  noenum: 'robodog.gesture(deflib.Posture.Sit)',                                             // E2 없는 enum
  short: 'robodog.gesture(Posture.Ready)',                                                   // E6 deflib. 빠짐
  fast: 'robodog.move(deflib.MoveDirection.Forward, 80)\nbasic.pause(1000)\nrobodog.stop()',  // 속도 30 초과(정책)
  range: 'robodog.bodyLed(300, 0, 0)',                                                       // E3 범위 밖
  music: 'music.playTone(262, 500)',                                                         // 금지 블록
  syntax: 'robodog.move(deflib.MoveDirection.Forward, ',                                     // E5 문법
};
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => body += c);
  req.on('end', () => {
    last = { url: req.url, headers: req.headers, body: JSON.parse(body || '{}') };
    reqs.push(last.body);
    const send = (status, obj) => { res.writeHead(status, { 'content-type': 'application/json', 'request-id': 'req_test' }); res.end(JSON.stringify(obj)); };
    if (mode === 'ratelimit') return send(429, { type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } });
    if (mode === 'auth') return send(401, { type: 'error', error: { type: 'authentication_error', message: 'bad key' } });
    const payload = mode === 'refusal' ? { content: [], stop_reason: 'refusal' } : {
      content: [{ type: 'text', text: JSON.stringify({ code: CODES[seq.length ? seq.shift() : mode] ?? GOOD, explanation: '앞으로 2초 걸어요.', warnings: [] }) }],
      stop_reason: 'end_turn',
    };
    send(200, { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 5000 }, ...payload });
  });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.address().port}`;
process.env.ANTHROPIC_API_KEY = 'test-key';
process.env.ASSISTANT_CLASS_CODE = '1234';
const { default: handler } = await import('../netlify/functions/robodog-assistant.mjs');

const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${detail}`); };
const call = async (body, ip = '1.1.1.1') => {
  const req = new Request('http://localhost/api/robodog-assistant', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
  const r = await handler(req, { ip });
  return { status: r.status, body: await r.json() };
};

let r = await call({ request: '앞으로 2초 걸어', classCode: '1234' });
check('정상 응답 200 + 코드', r.status === 200 && r.body.code.includes('robodog.move'), JSON.stringify(r.body).slice(0, 80));
check('기본 모델 claude-sonnet-5-5', last.body.model === 'claude-sonnet-5-5');
check('구조화 출력(json_schema)', last.body.output_config && last.body.output_config.format && last.body.output_config.format.type === 'json_schema');
check('effort medium', last.body.output_config.effort === 'medium');
check('성공 응답에 attempts=1', r.body.attempts === 1, JSON.stringify(r.body.attempts));
check('프롬프트: 본보기 3개 + 자주 하는 실수 + 기존 규칙(본체 버튼·속도 30)', (last.body.system[0].text.match(/^요청: /gm) || []).length === 3 && last.body.system[0].text.includes('자주 하는 실수') && last.body.system[0].text.includes('robodog.getButton()'));
check('거절 대비 fallbacks: "default" + 베타 헤더', last.body.fallbacks === 'default' && String(last.headers['anthropic-beta']).includes('server-side-fallback-2026-07-01'), String(last.headers['anthropic-beta']));
check('시스템 프롬프트 캐시(cache_control)', Array.isArray(last.body.system) && last.body.system[0].cache_control && last.body.system[0].cache_control.type === 'ephemeral');
check('키는 서버에서만 헤더로 전송', last.headers['x-api-key'] === 'test-key' || String(last.headers['authorization'] || '').includes('test-key'), Object.keys(last.headers).filter(k => /key|auth/i.test(k)).join(','));

r = await call({ request: '앞으로', classCode: 'wrong' });
check('수업 코드 틀리면 401', r.status === 401 && r.body.error === 'class_code');
r = await call({ request: '앞으로' }, '7.7.7.7');
check('수업 코드를 안 보내면 401(코드 없이는 사용 불가)', r.status === 401 && r.body.error === 'class_code');
r = await call({ request: '앞으로', classCode: '' }, '7.7.7.7');
check('빈 수업 코드도 401', r.status === 401);
r = await call({ request: '앞으로', classCode: ' 1234 ' }, '7.7.7.7');
check('앞뒤 공백은 무시하고 맞으면 200', r.status === 200);
let locked = null;
for (let i = 0; i < 7; i++) { const x = await call({ request: '앞으로', classCode: 'g' + i }, '8.8.8.8'); if (x.status === 429 && x.body.error === 'too_many_wrong_codes') locked = i; }
check('수업 코드를 5번 틀리면 잠김(429 too_many_wrong_codes)', locked !== null && locked >= 5, String(locked));
r = await call({ request: '앞으로', classCode: '1234' }, '8.8.8.8');
check('잠긴 뒤에는 맞는 코드도 잠시 막힘', r.status === 429);
const get = async () => (await handler(new Request('http://localhost/api/robodog-assistant'), { ip: '9.9.9.9' })).json();
let g = await get();
check('GET: 키·코드 모두 있으면 configured + needsCode', g.configured === true && g.needsCode === true);
const savedCode = process.env.ASSISTANT_CLASS_CODE; delete process.env.ASSISTANT_CLASS_CODE;
g = await get();
check('GET: 수업 코드 설정이 없으면 configured=false(AI 꺼짐) + 안내', g.configured === false && g.needsCode === true && g.setup === 'no_class_code');
r = await call({ request: '앞으로' }, '10.0.0.1');
check('수업 코드 설정이 없으면 코드 없이는 못 씀(503 not_configured)', r.status === 503 && r.body.error === 'not_configured');
r = await call({ request: '앞으로', classCode: '' }, '10.0.0.2');
check('서버에 코드가 없을 때 빈 코드로도 못 씀', r.status === 503);
process.env.ASSISTANT_CLASS_CODE = savedCode;
r = await call({ request: 'x'.repeat(700), classCode: '1234' });
check('너무 긴 요청 400', r.status === 400 && r.body.error === 'too_long');
mode = 'ok';
// ── 결정적 검사(로보독 블록 표) + 고치기 반복 ──
for (const [k, why] of [['nofn', '없는 블록'], ['noenum', '없는 enum 값'], ['short', 'deflib. 빠짐'], ['fast', '이동 속도 30 초과'], ['range', '범위 밖 숫자'], ['music', '금지 블록 music.*'], ['syntax', '문법 오류']]) {
  reqs.length = 0; seq = []; mode = k;
  r = await call({ request: '걸어', classCode: '1234' }, `20.0.0.${reqs.length}${k.length}`);
  check(`검사: ${why} → 422 invalid_code (총 3번 호출)`, r.status === 422 && r.body.error === 'invalid_code' && r.body.detail.length > 0 && !r.body.code && reqs.length === 3, JSON.stringify(r.body).slice(0, 100));
}
mode = 'ok';
reqs.length = 0; seq = ['nofn', 'ok']; r = await call({ request: '걸어', classCode: '1234' }, '21.0.0.1');
check('고치기: 2번째 시도에서 고쳐지면 200 + attempts 2', r.status === 200 && r.body.attempts === 2 && r.body.code.includes('robodog.move'), JSON.stringify(r.body).slice(0, 100));
check('고치기 요청 = 3턴(요청 → 이전 답 → 오류 목록)', reqs.length === 2 && reqs[1].messages.length === 3 && reqs[1].messages[2].content.includes('E1') && reqs[1].messages[2].content.includes('robodog.walk') && reqs[1].messages[2].content.includes('같은 JSON 형식'));
reqs.length = 0; seq = ['fast', 'fast', 'fast']; r = await call({ request: '걸어', classCode: '1234' }, '21.0.0.2');
check('고치기 실패(maxRepairs 소진) → 422 invalid_code', r.status === 422 && r.body.error === 'invalid_code' && reqs.length === 3);
seq = [];
g = await (await handler(new Request('http://localhost/api/robodog-assistant'), { ip: '9.9.9.9' })).json();
check('GET: provider=anthropic, vendor=Anthropic, 키 없음', g.provider === 'anthropic' && g.vendor === 'Anthropic' && !JSON.stringify(g).includes('test-key'), JSON.stringify(g));

// ── openai 호환 제공자(가짜 서버) ──
let oMode = 'ok', oLast = null, oSeq = [];
const oserver = http.createServer((req, res) => {
  let b = ''; req.on('data', c => b += c);
  req.on('end', () => {
    oLast = { url: req.url, headers: req.headers, body: JSON.parse(b || '{}') };
    const send = (st, obj) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
    const m = oSeq.length ? oSeq.shift() : oMode;
    if (m === '401') return send(401, { error: { message: 'bad key' } });
    if (m === '429') return send(429, { error: { message: 'slow' } });
    const json = JSON.stringify({ code: m === 'nofn' ? 'robodog.walk(25)' : GOOD, explanation: '설명', warnings: [] });
    send(200, { model: 'llama-test', choices: [{ message: { content: m === 'fence' ? '```json\n' + json + '\n```' : json }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 50 } });
  });
});
await new Promise(r => oserver.listen(0, '127.0.0.1', r));
process.env.AI_PROVIDER = 'openai'; process.env.AI_BASE_URL = `http://127.0.0.1:${oserver.address().port}/v1`;
process.env.AI_API_KEY = 'oai-secret'; process.env.AI_MODEL = 'llama-test'; delete process.env.ANTHROPIC_API_KEY;
r = await call({ request: '걸어', classCode: '1234' }, '22.0.0.1');
check('openai: 200 + 코드 + attempts 1', r.status === 200 && r.body.code.includes('robodog.move') && r.body.attempts === 1 && oLast.headers.authorization === 'Bearer oai-secret' && oLast.body.response_format.type === 'json_object', JSON.stringify(r.body).slice(0, 80));
oMode = 'fence'; r = await call({ request: '걸어', classCode: '1234' }, '22.0.0.2');
check('openai: ``` 코드펜스 JSON 읽음', r.status === 200 && r.body.code.includes('robodog.move'));
oMode = '401'; r = await call({ request: '걸어', classCode: '1234' }, '22.0.0.3');
check('openai: 401 → 503 bad_key', r.status === 503 && r.body.error === 'bad_key');
oMode = '429'; r = await call({ request: '걸어', classCode: '1234' }, '22.0.0.4');
check('openai: 429 → 429 api_rate_limited', r.status === 429 && r.body.error === 'api_rate_limited');
oMode = 'ok'; oSeq = ['nofn', 'ok']; r = await call({ request: '걸어', classCode: '1234' }, '22.0.0.5');
check('openai: 고치기 반복 attempts 2', r.status === 200 && r.body.attempts === 2);
process.env.AI_MODEL = 'm-first, m-second'; oSeq = ['429', 'ok']; r = await call({ request: '걸어', classCode: '1234' }, '22.0.0.6');
check('openai: 앞 모델 429 → 다음 모델로 넘겨 200', r.status === 200 && oLast.body.model === 'm-second', oLast.body.model);
oSeq = ['ok']; r = await call({ request: '걸어', classCode: '1234' }, '22.0.0.7');
check('openai: 한도 걸린 모델은 잠시 건너뜀', r.status === 200 && oLast.body.model === 'm-second', oLast.body.model);
oSeq = ['429', '429']; r = await call({ request: '걸어', classCode: '1234' }, '22.0.0.8');
check('openai: 모든 모델 429 → 429 api_rate_limited', r.status === 429 && r.body.error === 'api_rate_limited');
process.env.AI_MODEL = 'llama-test';
g = await (await handler(new Request('http://localhost/api/robodog-assistant'), { ip: '9.9.9.9' })).json();
check('GET(openai): provider=openai, vendor=호스트 이름, 키 없음', g.provider === 'openai' && g.configured === true && g.vendor === '127.0.0.1' && !JSON.stringify(g).includes('oai-secret'), JSON.stringify(g));
process.env.AI_BASE_URL = 'https://api.groq.com/openai/v1';
g = await (await handler(new Request('http://localhost/api/robodog-assistant'), { ip: '9.9.9.9' })).json();
check('GET vendor: groq → Groq', g.vendor === 'Groq');
process.env.AI_PROVIDER = 'anthropic'; process.env.ANTHROPIC_API_KEY = 'test-key'; oserver.close();

mode = 'refusal'; r = await call({ request: '이상한 요청', classCode: '1234' }, '2.2.2.2');
check('거절 응답을 친절한 안내로', r.status === 200 && r.body.refused === true && r.body.code === '');
mode = 'ratelimit'; r = await call({ request: '앞으로', classCode: '1234' }, '3.3.3.3');
check('API 429 → 429', r.status === 429, JSON.stringify(r.body));
mode = 'auth'; r = await call({ request: '앞으로', classCode: '1234' }, '4.4.4.4');
check('잘못된 키 → 503 bad_key', r.status === 503 && r.body.error === 'bad_key');
mode = 'ok';
let limited = false;
for (let i = 0; i < 8; i++) { const x = await call({ request: '앞으로', classCode: '1234' }, '5.5.5.5'); if (x.status === 429) limited = true; }
check('같은 IP 1분 6회 초과 시 429', limited);
delete process.env.ANTHROPIC_API_KEY;
r = await call({ request: '앞으로', classCode: '1234' }, '6.6.6.6');
check('키가 없으면 503 not_configured', r.status === 503 && r.body.error === 'not_configured');

server.close();
const fail = results.filter(x => !x).length;
console.log(`\n${results.length - fail}/${results.length} PASS`);
process.exit(fail ? 1 : 0);
