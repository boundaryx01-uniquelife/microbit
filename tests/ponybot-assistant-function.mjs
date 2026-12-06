// 포니봇 도우미 서버 함수 오프라인 시험: 가짜 Claude API 서버로 요청 형식·응답 처리·오류 처리를 확인 (실제 API 호출·요금 없음)
// 실행: node tests/ponybot-assistant-function.mjs
import http from 'node:http';

let last = null, mode = 'ok';
let seq = [];            // 호출마다 차례로 쓸 코드 종류(고치기 시험용). 비면 mode 를 씀
const reqs = [];         // 받은 요청 본문 전부
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => body += c);
  req.on('end', () => {
    last = { url: req.url, headers: req.headers, body: JSON.parse(body || '{}') };
    reqs.push(last.body);
    const send = (status, obj) => { res.writeHead(status, { 'content-type': 'application/json', 'request-id': 'req_test' }); res.end(JSON.stringify(obj)); };
    if (mode === 'ratelimit') return send(429, { type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } });
    if (mode === 'auth') return send(401, { type: 'error', error: { type: 'authentication_error', message: 'bad key' } });
    const GOOD = '// 옆으로 가기\ninput.onButtonPressed(Button.A, function () {\n    aiPonybot.runMecanum(aiPonybot.Mecanum.Right, 100)\n    basic.pause(1000)\n    aiPonybot.stopAllMotors()\n})';
    const CODES = { ok: GOOD, fake: 'aiPonybot.flyToMoon(3)', range: 'aiPonybot.runMecanum(aiPonybot.Mecanum.Forward, 999)', empty: '' };
    const payload = mode === 'refusal' ? { content: [], stop_reason: 'refusal' } : {
      content: [{ type: 'text', text: JSON.stringify({ code: CODES[seq.length ? seq.shift() : mode] ?? GOOD, explanation: '설명', warnings: [] }) }],
      stop_reason: 'end_turn',
    };
    send(200, { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 5000 }, ...payload });
  });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.address().port}`;
process.env.ANTHROPIC_API_KEY = 'test-key';
process.env.ASSISTANT_CLASS_CODE = '1234';
const { default: handler } = await import('../netlify/functions/ponybot-assistant.mjs');

const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${detail}`); };
const call = async (body, ip = '1.1.1.1') => {
  const req = new Request('http://localhost/api/ponybot-assistant', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
  const r = await handler(req, { ip });
  return { status: r.status, body: await r.json() };
};

let r = await call({ request: '앞으로 2초 걸어', classCode: '1234' });
check('정상 응답 200 + 코드', r.status === 200 && r.body.code.includes('aiPonybot.runMecanum'), JSON.stringify(r.body).slice(0, 80));
check('기본 모델 claude-sonnet-5-5', last.body.model === 'claude-sonnet-5-5');
check('구조화 출력(json_schema)', last.body.output_config && last.body.output_config.format && last.body.output_config.format.type === 'json_schema');
check('effort medium (low 는 규칙을 자주 놓침)', last.body.output_config.effort === 'medium');
check('성공 응답에 attempts=1', r.body.attempts === 1 && r.body.model, JSON.stringify(r.body.attempts));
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
const get = async () => (await handler(new Request('http://localhost/api/ponybot-assistant'), { ip: '9.9.9.9' })).json();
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
const sys = last.body.system[0].text;
check('프롬프트가 블록 표에서 만들어짐(aiPonybot 블록·enum 포함)', sys.includes('aiPonybot.runMecanum(') && sys.includes('aiPonybot.Mecanum') && sys.includes('포니봇'));
check('프롬프트에 로보독 블록이 없음', !sys.includes('robodog.'));
check('프롬프트에 검사 통과한 본보기 3개(라디오·선·거리) + 돌기·색 규칙 + 자주 하는 실수, 짧은 블록 문법(설명 주석·드문 묶음 뺌)', (sys.match(/^요청: /gm) || []).length === 3 && sys.includes('checkTwoLineState') && sys.includes('radio.onReceivedNumber') && sys.includes('자주 하는 실수') && sys.includes('DirectionControl.CounterClockwise') && sys.includes('isColorAdvanced') && !sys.includes('%index') && !sys.includes('parseFaceUnified(data') && sys.length < 8000, String((sys.match(/^요청: /gm) || []).length));
reqs.length = 0;
mode = 'fake'; r = await call({ request: '달로 가', classCode: '1234' }, '11.0.0.1');
check('고치기가 안 되면 maxRepairs(2)번 더 불러 총 3번 호출', reqs.length === 3, String(reqs.length));
check('없는 블록을 쓴 AI 코드는 422 invalid_code(코드 안 돌려줌)', r.status === 422 && r.body.error === 'invalid_code' && !r.body.code, JSON.stringify(r.body));
mode = 'range'; r = await call({ request: '속도 999', classCode: '1234' }, '11.0.0.2');
check('범위 밖 속도(999)도 422', r.status === 422 && r.body.error === 'invalid_code', JSON.stringify(r.body));
mode = 'empty'; r = await call({ request: '숙제 해 줘', classCode: '1234' }, '11.0.0.3');
check('코드 없는 안내 응답은 200 그대로', r.status === 200 && r.body.code === '' && r.body.explanation === '설명');
mode = 'refusal'; r = await call({ request: '이상한 요청', classCode: '1234' }, '2.2.2.2');
check('거절 응답을 친절한 안내로', r.status === 200 && r.body.refused === true && r.body.code === '');
mode = 'ok';
// ── 고치기 반복 ──
reqs.length = 0; seq = ['fake', 'ok']; r = await call({ request: '옆으로 가', classCode: '1234' }, '12.0.0.1');
check('고치기: 2번째 시도에서 고쳐지면 200 + attempts 2', r.status === 200 && r.body.attempts === 2 && r.body.code.includes('runMecanum(aiPonybot.Mecanum.Right'), JSON.stringify(r.body).slice(0, 100));
const rp = reqs[1] && reqs[1].messages;
check('고치기 요청 = 대화 3턴(요청 → 내 이전 답 → 오류 목록)', reqs.length === 2 && rp.length === 3 && rp[1].role === 'assistant' && rp[1].content.includes('flyToMoon') && rp[2].role === 'user' && rp[2].content.includes('E1') && rp[2].content.includes('같은 JSON 형식'), rp && rp[2] && rp[2].content.slice(0, 120));
check('고치기에서도 프롬프트 캐시·효과 설정 유지', reqs[1].system[0].cache_control && reqs[1].output_config.effort === 'medium');
check('성공 시 usage 합산(2번 호출분)', r.body.usage && r.body.usage.out === 40 && r.body.usage.cached === 10000, JSON.stringify(r.body.usage));
reqs.length = 0; seq = ['fake', 'range', 'ok']; r = await call({ request: '옆으로 가', classCode: '1234' }, '12.0.0.2');
check('고치기: 3번째(마지막 기회)에 고쳐져도 200 + attempts 3', r.status === 200 && r.body.attempts === 3, JSON.stringify(r.body).slice(0, 60));
reqs.length = 0; seq = ['fake', 'range', 'fake']; r = await call({ request: '옆으로 가', classCode: '1234' }, '12.0.0.3');
check('고치기 실패(maxRepairs 소진) → 422 invalid_code + detail, 코드는 안 줌', r.status === 422 && r.body.error === 'invalid_code' && r.body.detail.length > 0 && !r.body.code && reqs.length === 3, JSON.stringify(r.body));
seq = [];
{
  const core = await import('../netlify/functions/lib/assistant-core.mjs');
  reqs.length = 0; mode = 'fake';
  await core.generateCode({ kit: 'ponybot', request: '달로 가', maxRepairs: 0 }).then(() => check('maxRepairs 0 → invalid_code', false), (e) => check('maxRepairs 0 이면 1번만 부르고 invalid_code(.detail)', e.code === 'invalid_code' && Array.isArray(e.detail) && reqs.length === 1));
  process.env.AI_DEADLINE_MS = '1'; reqs.length = 0;
  await core.generateCode({ kit: 'ponybot', request: '달로 가' }).then(() => check('deadline', false), (e) => check('제한 시간(AI_DEADLINE_MS)이 지나면 고치기를 멈춤', e.code === 'invalid_code' && reqs.length === 1, String(reqs.length)));
  delete process.env.AI_DEADLINE_MS; mode = 'ok';
  const info = core.providerInfo();
  check('providerInfo(anthropic): provider·model·configured, 키는 없음', info.provider === 'anthropic' && info.model === 'claude-sonnet-5-5' && info.configured === true && !JSON.stringify(info).includes('test-key'), JSON.stringify(info));
  process.env.PONYBOT_MODEL = 'my-pony'; check('PONYBOT_MODEL 이 모델에 반영', core.providerInfo('ponybot').model === 'my-pony');
  await call({ request: '앞으로', classCode: '1234' }, '12.0.0.9'); check('PONYBOT_MODEL 이 요청에 실림', last.body.model === 'my-pony'); delete process.env.PONYBOT_MODEL;
}
// GET: provider·vendor
g = await get();
check('GET: provider=anthropic, vendor=Anthropic, 키 없음', g.provider === 'anthropic' && g.vendor === 'Anthropic' && !JSON.stringify(g).includes('test-key'), JSON.stringify(g));

// ── openai 호환 제공자(가짜 서버) ──
let oMode = 'ok', oLast = null, oSeq = []; const oReqs = [];
const GOODJ = '// 옆으로 가기\ninput.onButtonPressed(Button.A, function () {\n    aiPonybot.runMecanum(aiPonybot.Mecanum.Right, 100)\n    basic.pause(1000)\n    aiPonybot.stopAllMotors()\n})';
const oserver = http.createServer((req, res) => {
  let b = ''; req.on('data', c => b += c);
  req.on('end', () => {
    oLast = { url: req.url, headers: req.headers, body: JSON.parse(b || '{}') }; oReqs.push(oLast.body);
    const send = (st, obj) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
    const m = oSeq.length ? oSeq.shift() : oMode;
    if (m === '401') return send(401, { error: { message: 'Invalid API Key' } });
    if (m === '429') return send(429, { error: { message: 'rate limit' } });
    if (m === '500') return send(500, { error: { message: 'boom' } });
    if (m === 'garbage') return send(200, { choices: [{ message: { content: '죄송합니다, 못 했어요' }, finish_reason: 'stop' }] });
    if (m === 'length') return send(200, { choices: [{ message: { content: '{"code":"' }, finish_reason: 'length' }] });
    const code = m === 'fake' ? 'aiPonybot.flyToMoon(3)' : GOODJ;
    const json = JSON.stringify({ code, explanation: '설명', warnings: [] });
    send(200, { model: 'llama-test', choices: [{ message: { role: 'assistant', content: m === 'fence' ? '```json\n' + json + '\n```' : m === 'chatty' ? '네, 여기 있어요:\n' + json + '\n도움이 되길!' : json }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 50 } });
  });
});
await new Promise(r => oserver.listen(0, '127.0.0.1', r));
process.env.AI_PROVIDER = 'openai';
process.env.AI_BASE_URL = `http://127.0.0.1:${oserver.address().port}/v1/`;
process.env.AI_API_KEY = 'oai-secret'; process.env.AI_MODEL = 'llama-test';
delete process.env.ANTHROPIC_API_KEY;      // openai 일 때는 Anthropic 키가 없어도 켜짐
last = null; reqs.length = 0;
r = await call({ request: '옆으로 가', classCode: '1234' }, '13.0.0.1');
check('openai: 200 + 코드 + attempts 1 + model', r.status === 200 && r.body.code.includes('runMecanum') && r.body.attempts === 1 && r.body.model === 'llama-test', JSON.stringify(r.body).slice(0, 100));
check('openai: /v1/chat/completions + Bearer 키 + JSON 모드 + 시스템 프롬프트에 JSON 형식', oLast.url === '/v1/chat/completions' && oLast.headers.authorization === 'Bearer oai-secret' && oLast.body.response_format.type === 'json_object' && oLast.body.model === 'llama-test' && oLast.body.messages[0].role === 'system' && oLast.body.messages[0].content.includes('"code"') && oLast.body.messages[0].content.includes('aiPonybot.runMecanum('));
check('openai: Claude 서버는 안 부름', last === null);
check('openai: usage 변환', r.body.usage && r.body.usage.in === 100 && r.body.usage.out === 50, JSON.stringify(r.body.usage));
oMode = 'fence'; r = await call({ request: '옆으로 가', classCode: '1234' }, '13.0.0.2');
check('openai: ``` 코드펜스로 감싼 JSON도 읽음', r.status === 200 && r.body.code.includes('runMecanum'), JSON.stringify(r.body).slice(0, 80));
oMode = 'chatty'; r = await call({ request: '옆으로 가', classCode: '1234' }, '13.0.0.3');
check('openai: 앞뒤 잡글이 붙은 JSON도 읽음', r.status === 200 && r.body.code.includes('runMecanum'));
oMode = '401'; r = await call({ request: '옆으로 가', classCode: '1234' }, '13.0.0.4');
check('openai: 401 → 503 bad_key', r.status === 503 && r.body.error === 'bad_key' && !JSON.stringify(r.body).includes('oai-secret'), JSON.stringify(r.body));
oMode = '429'; r = await call({ request: '옆으로 가', classCode: '1234' }, '13.0.0.5');
check('openai: 429 → 429 api_rate_limited', r.status === 429 && r.body.error === 'api_rate_limited');
oMode = '500'; r = await call({ request: '옆으로 가', classCode: '1234' }, '13.0.0.6');
check('openai: 500 → 502 api_error', r.status === 502 && r.body.error === 'api_error');
oMode = 'garbage'; r = await call({ request: '옆으로 가', classCode: '1234' }, '13.0.0.7');
check('openai: JSON 아닌 답 → 502 bad_output', r.status === 502 && r.body.error === 'bad_output');
oMode = 'length'; r = await call({ request: '옆으로 가', classCode: '1234' }, '13.0.0.8');
check('openai: finish_reason length → 502 too_long_output', r.status === 502 && r.body.error === 'too_long_output');
oMode = 'ok'; oReqs.length = 0; oSeq = ['fake', 'ok']; r = await call({ request: '옆으로 가', classCode: '1234' }, '13.0.0.9');
check('openai: 고치기 반복도 동작(attempts 2, 3턴 대화)', r.status === 200 && r.body.attempts === 2 && oReqs[1].messages.length === 4 && oReqs[1].messages[3].content.includes('E1'), JSON.stringify(r.body).slice(0, 60));
oReqs.length = 0; oSeq = ['fake', 'fake', 'fake']; r = await call({ request: '옆으로 가', classCode: '1234' }, '13.0.0.10');
check('openai: 고치기 실패 → 422 invalid_code', r.status === 422 && r.body.error === 'invalid_code' && oReqs.length === 3);
g = await get();
check('GET(openai): provider=openai, vendor=호스트 이름, 키·주소 없음', g.provider === 'openai' && g.configured === true && g.vendor === '127.0.0.1' && !JSON.stringify(g).includes('oai-secret') && !JSON.stringify(g).includes('http'), JSON.stringify(g));
for (const [u, v] of [['https://api.groq.com/openai/v1', 'Groq'], ['https://api.mistral.ai/v1', 'Mistral'], ['https://openrouter.ai/api/v1', 'OpenRouter'], ['https://api.cerebras.ai/v1', 'Cerebras'], ['https://llm.example.org/v1', 'llm.example.org']]) {
  process.env.AI_BASE_URL = u; g = await get(); check(`GET vendor: ${u} → ${v}`, g.vendor === v, g.vendor);
}
delete process.env.AI_BASE_URL; g = await get();
check('AI_BASE_URL 없으면 기본 Groq', g.vendor === 'Groq');
process.env.AI_BASE_URL = `http://127.0.0.1:${oserver.address().port}/v1`;
delete process.env.AI_MODEL; g = await get(); r = await call({ request: '옆으로 가', classCode: '1234' }, '13.0.1.1');
check('openai: AI_MODEL 이 없으면 configured=false + 503 not_configured', g.configured === false && r.status === 503 && r.body.error === 'not_configured');
process.env.AI_MODEL = 'llama-test'; const sk = process.env.AI_API_KEY; delete process.env.AI_API_KEY; g = await get();
check('openai: AI_API_KEY 가 없으면 configured=false', g.configured === false); process.env.AI_API_KEY = sk;
process.env.AI_PROVIDER = 'anthropic'; process.env.ANTHROPIC_API_KEY = 'test-key';
oserver.close();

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
