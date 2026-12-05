// 로보독 도우미 (Netlify Function) — 자연어 요청 → 로보독 MakeCode JavaScript
// 모델 호출·검사·고치기 반복은 lib/assistant-core.mjs 가 한다(포니봇 도우미와 같은 코어). 프롬프트·블록 표·본보기는 lib/robodog-kit.mjs.
// 필요한 환경 변수(Netlify 사이트 설정 → Environment variables, 키는 코드에 넣지 않음):
//   AI_PROVIDER          (선택) 'anthropic'(기본) | 'openai'(OpenAI 호환 chat-completions. Groq·OpenRouter·Mistral·Cerebras 등)
//   ANTHROPIC_API_KEY    (anthropic 일 때 필수) Claude API 키. 브라우저에는 절대 노출되지 않음
//   AI_API_KEY, AI_MODEL (openai 일 때 필수; AI_MODEL 은 기본값 없음), AI_BASE_URL (선택, 기본 https://api.groq.com/openai/v1)
//   ASSISTANT_CLASS_CODE (필수) 수업 코드. 이 코드를 아는 사람만 AI 도우미를 쓸 수 있음(요금 보호).
//                        설정하지 않으면 AI 도우미는 꺼져 있고(503 not_configured) 화면은 규칙 기반 도우미만 씀.
//   AI_DEADLINE_MS       (선택, 기본 20000) 코드 고치기 반복의 전체 제한 시간(netlify 동기 함수 시간 제한 대비)
//   ROBODOG_MODEL        (anthropic, 선택) 기본 claude-sonnet-5-5 (빠르고 저렴. 더 어려운 요청이 많으면 claude-opus-5-5)
// 모델이 만든 코드는 서버에서 블록 표(없는 블록·enum·범위 밖 숫자·이동 속도 30 초과)로 다시 검사하고, 걸리면 오류를 모델에게 돌려보내 최대 2번 고치게 한다.
// 그래도 안 되면 422 invalid_code → 화면은 규칙 기반 도우미로 바뀜. 성공 응답에는 attempts(모델 호출 횟수)가 들어 있다.
// 키(와 openai 일 때 모델) 또는 수업 코드가 없으면 503 { error: "not_configured" } 를 돌려주고, 화면은 규칙 기반 도우미로 바뀜.
// GET 은 { configured, needsCode, provider, vendor } (제공자 이름·회사 이름만, 키·주소는 절대 안 줌).
import { createHash, timingSafeEqual } from "node:crypto";
import { generateCode, providerInfo } from "./lib/assistant-core.mjs";

const KIT = "robodog";
const MAX_INPUT = 600;              // 요청 글자 수 제한(학생 입력)
const RATE_PER_MIN = 6;             // 같은 IP 1분당 요청 수(함수 인스턴스 단위의 간단한 제한)
const hits = new Map();
const MAX_WRONG = 5;                // 같은 IP가 수업 코드를 틀릴 수 있는 횟수(WRONG_WINDOW 안에서)
const WRONG_WINDOW = 10 * 60000;    // 10분
const wrong = new Map();
const classCode = () => String(process.env.ASSISTANT_CLASS_CODE || "").trim();
const isReady = () => providerInfo(KIT).configured && classCode() !== "";   // 선택한 제공자의 키(와 모델)와 수업 코드가 모두 있어야 켜짐
const sha = (t) => createHash("sha256").update(String(t)).digest();
const codeMatches = (given) => timingSafeEqual(sha(String(given || "").trim()), sha(classCode()));

const json = (status, body) => new Response(JSON.stringify(body), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
});

// generateCode 의 실패(Error.code) → 기존 응답 모양
const failure = (e) => {
  switch (e && e.code) {
    case "invalid_code": return json(422, { error: "invalid_code", detail: (e.detail || []).slice(0, 5) });
    case "bad_key": return json(503, { error: "bad_key" });
    case "not_configured": return json(503, { error: "not_configured" });
    case "api_rate_limited": return json(429, { error: "api_rate_limited" });
    case "too_long_output": return json(502, { error: "too_long_output" });
    case "bad_output": return json(502, { error: "bad_output" });
    case "api_error": return json(502, { error: "api_error", status: e.status });
    default: return json(500, { error: "server_error" });
  }
};

export default async (req, context) => {
  if (req.method === "GET") {
    const info = providerInfo(KIT);
    return json(200, { ok: true, configured: isReady(), needsCode: true, provider: info.provider, vendor: info.vendor, ...(info.configured && !classCode() ? { setup: "no_class_code" } : {}) });
  }
  if (req.method !== "POST") return json(405, { error: "method" });
  if (!isReady()) return json(503, { error: "not_configured" });

  let body;
  try { body = await req.json(); } catch { return json(400, { error: "bad_json" }); }
  // 간단한 요청 수 제한(서버리스 인스턴스마다 따로 셈 — 완전한 보호는 아님). 수업 코드 확인보다 먼저 세어서 코드 추측도 막음
  const ip = (context && context.ip) || req.headers.get("x-nf-client-connection-ip") || "unknown";
  const now = Date.now(), list = (hits.get(ip) || []).filter(t => now - t < 60000);
  if (list.length >= RATE_PER_MIN) return json(429, { error: "rate_limited" });
  list.push(now); hits.set(ip, list);

  // 수업 코드: 모든 요청에 필요. 틀린 횟수가 많으면 잠시 막음(코드 알아맞히기 방지)
  const bad = (wrong.get(ip) || []).filter(t => now - t < WRONG_WINDOW);
  if (bad.length >= MAX_WRONG) return json(429, { error: "too_many_wrong_codes" });
  if (!codeMatches(body.classCode)) { bad.push(now); wrong.set(ip, bad); return json(401, { error: "class_code" }); }

  const request = String(body.request || "").trim();
  const currentCode = String(body.currentCode || "").slice(0, 6000);
  if (!request) return json(400, { error: "empty" });
  if (request.length > MAX_INPUT) return json(400, { error: "too_long", max: MAX_INPUT });

  try {
    const out = await generateCode({ kit: KIT, request, currentCode });
    return json(200, out);   // { code, explanation, warnings, refused?, attempts, model, usage }
  } catch (e) {
    return failure(e);
  }
};

export const config = { path: "/api/robodog-assistant" };
