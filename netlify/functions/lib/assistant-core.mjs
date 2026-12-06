// 도우미 공용 코어 — 포니봇·로보독 두 서버 함수(그리고 tools/ai-bench)가 같이 쓴다.
//   providerInfo()      → { provider, model, configured, vendor }   (키는 절대 담지 않음)
//   generateCode(...)   → { code, explanation, warnings, refused?, attempts, model, usage? }  / 실패하면 Error(.code)
//
// 하는 일: 학생 문장 → 모델 호출 → 결정적 검사(포니봇 checkPonyCode, 로보독 validate-code + 손으로 둔 블록 표)
//          → 걸리면 오류 목록을 같은 대화의 다음 턴으로 돌려보내 고치게 함(최대 maxRepairs번, 기본 2). attempts = 모델 호출 횟수.
// 실패 Error.code: invalid_code(.detail: string[]) | bad_key | api_rate_limited | api_error | bad_output | too_long_output | not_configured
//
// 환경 변수 (Netlify 사이트 설정 → Environment variables. 키는 코드·로그·응답에 넣지 않음):
//   AI_PROVIDER     'anthropic'(기본) | 'openai'(OpenAI 호환 chat-completions: Groq, OpenRouter, Mistral, Cerebras …)
//   anthropic:  ANTHROPIC_API_KEY, PONYBOT_MODEL / ROBODOG_MODEL (선택, 기본 claude-sonnet-5-5)
//   openai:     AI_API_KEY (필수), AI_MODEL (필수, 기본값 없음), AI_BASE_URL (선택, 기본 https://api.groq.com/openai/v1)
//   AI_DEADLINE_MS  (선택, 기본 20000) 전체 제한 시간. 이 시간이 지났으면 더 고치지 않고 마지막 검사 오류로 실패한다.
//                   Netlify 동기 함수는 플랜에 따라 10초(길면 26초)쯤에서 끊기므로, 고치기 호출이 한도를 넘기지 않게 하는 안전장치다.
//                   (한 번의 호출이 길어지는 것은 막지 못한다 — 느린 모델이면 AI_DEADLINE_MS 를 줄이거나 maxRepairs 를 0~1로.)
import Anthropic from "@anthropic-ai/sdk";
import Babel from "../../../bridge/sim/lib/babel.min.js";
import blocks from "../../../kits/ponybot/blocks.json" with { type: "json" };
import policy from "../../../kits/ponybot/policy.json" with { type: "json" };
import { validateCode } from "../../../bridge/sim/validate-code.mjs";
import { configurePony, ponyAssistant, checkPonyCode } from "../../../bridge/sim/kits/ponybot/assistant.js";
import { EXAMPLES as PONY_SIM_EXAMPLES } from "../../../bridge/sim/kits/ponybot/examples.js";
import { buildSystemPrompt, OUTPUT_SCHEMA } from "../../../tools/build-assistant-prompt.mjs";
import * as robodog from "./robodog-kit.mjs";

const DEFAULT_ANTHROPIC_MODEL = "claude-sonnet-5-5";
const DEFAULT_BASE_URL = "https://api.groq.com/openai/v1";
const MAX_TOKENS = 4000;
const env = (k) => String(process.env[k] || "").trim();

// ───────────────────────── 제공자 ─────────────────────────
const VENDORS = { "api.groq.com": "Groq", "api.mistral.ai": "Mistral", "openrouter.ai": "OpenRouter", "api.cerebras.ai": "Cerebras", "api.openai.com": "OpenAI" };
function hostOf(url) { try { return new URL(url).hostname.toLowerCase(); } catch { return ""; } }

// kit 는 선택: 포니봇은 PONYBOT_MODEL → ROBODOG_MODEL, 로보독은 ROBODOG_MODEL 만 본다(kit 를 안 주면 포니봇 순서).
export function providerInfo(kit) {
  const provider = env("AI_PROVIDER").toLowerCase() === "openai" ? "openai" : "anthropic";
  if (provider === "openai") {
    // AI_MODEL 은 쉼표로 여러 개 가능: 앞 모델이 한도(429)에 걸리면 다음 모델로 넘긴다(무료 등급은 모델마다 한도가 따로)
    const models = env("AI_MODEL").split(",").map(s => s.trim()).filter(Boolean);
    const model = models[0] || "";
    const vendor = (() => { const h = hostOf(env("AI_BASE_URL") || DEFAULT_BASE_URL); return VENDORS[h] || h || "AI"; })();
    return { provider, model, models, configured: env("AI_API_KEY") !== "" && model !== "", vendor };   // 모델 이름도 있어야 쓸 수 있으므로 configured 에 포함
  }
  const model = (kit === "robodog" ? env("ROBODOG_MODEL") : env("PONYBOT_MODEL") || env("ROBODOG_MODEL")) || DEFAULT_ANTHROPIC_MODEL;
  return { provider, model, configured: env("ANTHROPIC_API_KEY") !== "", vendor: "Anthropic" };
}

function fail(code, message, extra = {}) { return Object.assign(new Error(message || code), { code }, extra); }

// 모델 한 번 호출 → { text, stop: 'ok'|'refusal'|'max_tokens', model, usage:{in,cached,out} }
async function callAnthropic({ info, system, messages, signal }) {
  const client = new Anthropic({ maxRetries: 1 });   // 기본 2번 재시도는 시간 제한을 넘기기 쉬움
  try {
    const response = await client.beta.messages.create({
      model: info.model,
      max_tokens: MAX_TOKENS,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",                              // 안전 분류기가 거절하면 서버가 다른 모델로 다시 시도
      output_config: { effort: "medium", format: { type: "json_schema", schema: OUTPUT_SCHEMA } },   // low 는 규칙을 자주 놓침 → medium
      system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],   // 고정 프롬프트 캐시(고치기 턴에서도 그대로 적중)
      messages,
    }, { signal });
    const usage = { in: response.usage?.input_tokens || 0, cached: response.usage?.cache_read_input_tokens || 0, out: response.usage?.output_tokens || 0 };
    const stop = response.stop_reason === "refusal" ? "refusal" : response.stop_reason === "max_tokens" ? "max_tokens" : "ok";
    return { text: response.content.filter(b => b.type === "text").map(b => b.text).join(""), stop, model: response.model, usage };
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw fail("bad_key");
    if (e instanceof Anthropic.RateLimitError) throw fail("api_rate_limited");
    throw fail("api_error", e && e.message, { status: e && e.status });
  }
}

const JSON_SHAPE = '\n\n# 출력 형식\n반드시 JSON 객체 하나만 출력한다(앞뒤 설명·코드펜스 없이): {"code": 코드 문자열, "explanation": 설명 문자열, "warnings": [문자열, ...]}';
// 429 를 받은 모델은 잠시 건너뛴다(같은 함수 인스턴스 안에서만 기억). retry-after 가 없으면 60초.
const cooldown = new Map();
async function callOpenAI({ info, system, messages, signal }) {
  const list = (info.models && info.models.length ? info.models : [info.model]);
  const now = Date.now();
  const order = [...list.filter(m => !(cooldown.get(m) > now)), ...list.filter(m => cooldown.get(m) > now)];
  let lastErr;
  for (const model of order) {
    try { return await callOpenAIModel({ model, system, messages, signal }); }
    catch (e) {
      if (e.code !== "api_rate_limited") throw e;
      cooldown.set(model, Date.now() + (e.retryAfterMs || 60000));
      lastErr = e;
    }
  }
  throw lastErr;
}

async function callOpenAIModel({ model, system, messages, signal }) {
  const info = { model };
  const base = (env("AI_BASE_URL") || DEFAULT_BASE_URL).replace(/\/+$/, "");
  const post = (withJsonMode) => fetch(`${base}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${env("AI_API_KEY")}` },
    body: JSON.stringify({
      model: info.model, max_tokens: MAX_TOKENS, temperature: 0.2,
      ...(withJsonMode ? { response_format: { type: "json_object" } } : {}),
      messages: [{ role: "system", content: system + JSON_SHAPE }, ...messages],
    }),
    signal,
  });
  let res;
  try {
    res = await post(true);
    // 일부 모델·서버는 response_format 을 거절한다(400) → 빼고 한 번 더. 출력은 어차피 방어적으로 파싱한다.
    if (res.status === 400) res = await post(false);
  } catch (e) { throw fail("api_error", e && e.message); }
  if (res.status === 401 || res.status === 403) throw fail("bad_key");
  if (res.status === 429) {
    const ra = Number(res.headers.get("retry-after"));
    throw fail("api_rate_limited", undefined, ra > 0 ? { retryAfterMs: Math.min(ra, 600) * 1000 } : {});
  }
  if (!res.ok) throw fail("api_error", `HTTP ${res.status}`, { status: res.status });
  let data;
  try { data = await res.json(); } catch { throw fail("bad_output"); }
  const choice = data && data.choices && data.choices[0];
  if (!choice || !choice.message) throw fail("bad_output");
  const u = data.usage || {};
  return {
    text: String(choice.message.content || ""),
    stop: choice.finish_reason === "length" ? "max_tokens" : "ok",
    model: data.model || info.model,
    usage: { in: u.prompt_tokens || 0, cached: 0, out: u.completion_tokens || 0 },
  };
}

// JSON 파싱: 코드펜스(```json … ```)·앞뒤 잡글을 걷어 내고 첫 { 부터 마지막 } 까지 읽는다
export function parseModelJson(text) {
  let t = String(text || "").trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) t = fence[1].trim();
  try { return JSON.parse(t); } catch { /* 아래에서 다시 */ }
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch { /* 실패 */ } }
  return null;
}

// ───────────────────────── 교구별 설정(프롬프트·검사) ─────────────────────────
const fmtErr = (e) => `${e.code}${e.line ? ` (줄 ${e.line})` : ""}: ${e.msg}`;

const PONY_COMMON_MISTAKES = [
  "# 자주 하는 실수 (검사기가 거절한다)",
  "- 표에 없는 함수 금지(aiPonybot.moveForward·turnLeft·stop 은 없다): 이동 = runMecanum(방향, 속도), 돌기 = runNormal(방향, 속도), 정지 = stopAllMotors().",
  "- enum 은 aiPonybot.Mecanum.Forward 처럼 aiPonybot. 을 붙이고 목록 값만(Mecanum.Front·DirectionControl.Left 는 없다). 속도는 0~255.",
  "- 옆으로 가거나 돌 때도 마지막에 정지 블록을 넣는다.",
].join("\n");

// 블록 문법을 짧게: 블록 옆 설명 주석을 빼고, 수업에서 거의 안 쓰는 묶음은 이름만 남긴다(입력 토큰 = 무료 등급 분당 한도)
const PONY_RARE_SECTIONS = ["모터 제어(심화)", "디스플레이 제어(도형)", "AI 데이터 활용", "서보모터 제어"];
const PONY_RARE_LINES = /^aiPonybot\.(invert|display|printString|printNumber)\(/;
const PONY_RARE_ENUMS = /^aiPonybot\.(Stepper|StepperPair|Servo|Motor|Direction|Display|UARTDataType|ColorDataType|ReturnFormat|FaceDataType|HandDataType):/;
function compactPonyGrammar(text) {
  const out = []; let skip = false;
  for (const raw of text.split("\n")) {
    if (raw.startsWith("## ") || raw.startsWith("# ")) skip = PONY_RARE_SECTIONS.some(n => raw.includes(n));
    if (skip) continue;
    if (PONY_RARE_LINES.test(raw) || PONY_RARE_ENUMS.test(raw)) continue;
    out.push(raw.startsWith("aiPonybot.") ? raw.replace(/\s+\/\/ .*$/, "") : raw);
    if (raw.startsWith("## enum")) out.splice(out.length - 1, 0, "## 그 밖의 블록 (요청에 직접 나올 때만)\naiPonybot.servo(aiPonybot.Servo.Servo1, 각도 0~180) · runMotor/stopMotor(바퀴 하나) · pixel/horizontalLine/verticalLine/rectangle(화면 도형) · parse…Unified(블루투스 AI 값)\n");
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n");
}

let ponyKit;
function buildPony() {
  if (ponyKit) return ponyKit;
  configurePony({ blocks, validateCode, Babel });
  const check = (code) => {
    const chk = checkPonyCode(code, policy);
    return { ok: chk.ok, errors: chk.errors.map(fmtErr), warnings: chk.warnings.map(w => w.msg) };
  };
  // 본보기: 규칙 도우미가 같은 블록 표로 만든 코드(검사 통과분)와 시뮬레이터 예제 중 짧은 것. 검사 못 통과하면 뺀다.
  const asked = [
    "라디오 1을 받으면 앞으로 가고 2를 받으면 멈춰",                          // 라디오 숫자
    "거리가 20cm보다 가까우면 멈추고, 아니면 앞으로 계속 가",                  // 거리 멈춤
  ];
  const examples = asked.map((q) => {
    const code = (ponyAssistant(q, policy).code || "").replace(/^\/\/ 포니봇 도우미가 만든 코드:.*\n/, `// ${q.length > 40 ? q.slice(0, 40) + "…" : q}\n`);
    return { q, code };
  });
  const line = PONY_SIM_EXAMPLES.find(e => e.id === "S1_line-follow");
  if (line) examples.splice(1, 0, { q: "A 버튼을 누르면 검은 선을 따라가고 B 버튼을 누르면 멈춰", code: "// 검은 선 따라가기 (A 출발, B 멈춤)\n" + line.code.replace(/^(\/\/.*\n)+/, "").replace(/^\n+/, "") });
  const good = examples.filter(e => e.code && check(e.code).ok);
  const system = [
    compactPonyGrammar(buildSystemPrompt(blocks, policy, "포니봇")),
    [
      "# 포니봇에서 자주 쓰는 구성",
      "- 돌기: 시계 방향(↷) = aiPonybot.DirectionControl.CounterClockwise, 반시계 방향(↶) = Clockwise (enum 이름과 화살표가 반대). 예: B 버튼 → runNormal(aiPonybot.DirectionControl.CounterClockwise, 200), basic.pause(2000), stopAllMotors().",
      "- 색: 맨 위 initColorSensor 뒤 basic.forever 안에서 aiPonybot.isColorAdvanced(aiPonybot.DetectedColor.Red, 40) 로 확인한다. OLED 글자는 aiPonybot.clear() 후 aiPonybot.showString(\"RED\", 0, 0, 1).",
      "- 메카넘 바퀴라서 몸을 돌리지 않고 옆·대각선으로 갈 수 있다. \"옆으로\"·\"대각선\" 요청은 돌기 대신 메카넘 이동 블록을 쓴다.",
      "- 포니봇에 꽂은 마이크로비트의 A·B 버튼은 그대로 쓴다(실물에서 손이 닿는지는 확인 전 — 필요하면 warnings 에 적는다).",
      `- 컬러센서는 맨 위에서 한 번 aiPonybot.initColorSensor(aiPonybot.SensorVersion.${policy.colorSensorVersion || "V2"}) 로 초기화한다.`,
      "- 여러 조건(선 따라가기 + 색 + 거리)을 한꺼번에 다룰 때는 basic.forever 한 곳에서 우선순위 순서(멈춤 조건 → 기다림 조건 → 이동)로 판단한다.",
    ].join("\n"),
    PONY_COMMON_MISTAKES,
    ...(good.length ? ["# 본보기 (검사를 통과한 코드. 형식 참고용 — 요청이 다르면 그대로 베끼지 않는다)\n" + good.map(e => `요청: ${e.q}\n코드:\n${e.code}`).join("\n\n")] : []),
  ].join("\n\n");
  ponyKit = {
    system, check, examples: good.length,
    refusal: "이 요청은 도와줄 수 없어요. 포니봇이 앞·옆·대각선으로 가기, 돌기, 선 따라가기, 화면에 글자 쓰기로 할 수 있는 일을 말해 보세요.",
  };
  return ponyKit;
}

let robodogKit;
function buildRobodog() {
  if (robodogKit) return robodogKit;
  const check = (code) => {
    const r = validateCode(code, robodog.ROBODOG_BLOCKS, { Babel, policy: robodog.ROBODOG_POLICY, strictPolicy: true });   // 속도 한도·music 금지는 거절로
    return { ok: r.ok, errors: r.errors.map(fmtErr), warnings: r.warnings.map(w => w.msg) };
  };
  const good = robodog.EXAMPLES.filter(e => check(e.code).ok);
  const system = [
    robodog.SYSTEM_BASE,
    robodog.COMMON_MISTAKES,
    ...(good.length ? ["# 본보기 (검사를 통과한 코드. 형식 참고용 — 요청이 다르면 그대로 베끼지 않는다)\n" + good.map(e => `요청: ${e.q}\n코드:\n${e.code}`).join("\n\n")] : []),
  ].join("\n\n");
  robodogKit = { system, check, examples: good.length, refusal: "이 요청은 도와줄 수 없어요. 로보독이 걷기·인사·불빛·소리로 할 수 있는 일을 말해 보세요." };
  return robodogKit;
}

const kitOf = (kit) => {
  if (kit === "ponybot") return buildPony();
  if (kit === "robodog") return buildRobodog();
  throw fail("not_configured", `unknown kit: ${kit}`);
};

// 시험·벤치용: 시스템 프롬프트와 결정적 검사를 그대로 꺼내 쓴다
export const systemPrompt = (kit) => kitOf(kit).system;
export const checkCode = (kit, code) => kitOf(kit).check(code);

// ───────────────────────── 생성 + 고치기 반복 ─────────────────────────
function repairPrompt(errors) {
  return [
    "방금 준 코드를 검사기가 확인했더니 다음 오류가 있었어요:",
    ...errors.slice(0, 8).map(e => `- ${e}`),
    "",
    "이 오류를 모두 고친 코드 전체를 같은 JSON 형식({\"code\": ..., \"explanation\": ..., \"warnings\": [...]})으로 다시 주세요.",
    "없는 함수·enum 값을 만들지 말고 \"블록 문법\" 표에 있는 것만 쓰세요. 요청한 동작은 그대로 유지하고 오류 난 부분만 고치세요.",
  ].join("\n");
}

export async function generateCode({ kit, request, currentCode = "", maxRepairs = 2 } = {}) {
  const kitDef = kitOf(kit);
  const info = providerInfo(kit);
  if (!info.configured) throw fail("not_configured");
  const call = info.provider === "openai" ? callOpenAI : callAnthropic;
  const deadlineMs = Number(env("AI_DEADLINE_MS")) > 0 ? Number(env("AI_DEADLINE_MS")) : 20000;
  const t0 = Date.now();
  const repairs = Math.max(0, Math.floor(Number(maxRepairs) || 0));

  const first = currentCode
    ? `지금 코드:\n\`\`\`\n${currentCode}\n\`\`\`\n\n요청: ${request}\n(지금 코드를 고치는 요청이면 고친 전체 코드를, 새 요청이면 새 코드를 주세요.)`
    : `요청: ${request}`;
  const messages = [{ role: "user", content: first }];
  const usage = { in: 0, cached: 0, out: 0 };
  let attempts = 0, lastErrors = [];

  for (;;) {
    attempts++;
    // 호출 하나가 영영 걸리지 않도록 남은 시간(최소 5초)으로 끊는다
    const signal = AbortSignal.timeout(Math.max(5000, deadlineMs * 1.5 - (Date.now() - t0)));
    const r = await call({ info, system: kitDef.system, messages, signal });
    usage.in += r.usage.in; usage.cached += r.usage.cached; usage.out += r.usage.out;
    if (r.stop === "refusal") return { code: "", explanation: kitDef.refusal, warnings: [], refused: true, attempts, model: r.model, usage };
    if (r.stop === "max_tokens") throw fail("too_long_output");
    const out = parseModelJson(r.text);
    if (!out || typeof out !== "object") throw fail("bad_output");

    const code = String(out.code || "");
    const warnings = Array.isArray(out.warnings) ? out.warnings.map(String).slice(0, 8) : [];
    const explanation = String(out.explanation || "");
    if (!code) return { code, explanation, warnings, attempts, model: r.model, usage };   // 코드 없는 안내 응답은 검사할 것이 없다

    // 프롬프트의 부탁만으로는 안전하지 않다 — 없는 블록·범위 밖 값·정책 위반은 여기서 결정적으로 막는다
    const chk = kitDef.check(code);
    if (chk.ok) {
      for (const w of chk.warnings.slice(0, 3)) if (!warnings.includes(w)) warnings.push(w);
      return { code, explanation, warnings: warnings.slice(0, 8), attempts, model: r.model, usage };
    }
    lastErrors = chk.errors;
    if (attempts > repairs || Date.now() - t0 > deadlineMs) throw fail("invalid_code", "invalid_code", { detail: lastErrors.slice(0, 5) });
    messages.push({ role: "assistant", content: r.text }, { role: "user", content: repairPrompt(lastErrors) });
  }
}
