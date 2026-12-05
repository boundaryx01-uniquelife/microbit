#!/usr/bin/env node
// 말로 코드 만들기 벤치: 문장 → 생성 코드 → 시뮬레이터에서 '실제로 그렇게 움직이는지' 판정
//   node tools/ai-bench/run.mjs --kit ponybot|robodog|all --source rule|ai [--base http://localhost:8765] [--out report.md]
//        [--only p01,d02] [--delay 1500] [--repairs 2] [--selftest]
// source=ai 는 netlify/functions/lib/assistant-core.mjs 의 generateCode 를 쓴다(AI_PROVIDER·AI_API_KEY·AI_MODEL·AI_BASE_URL 환경변수).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadPlaywright, newKitPage, runInSim, classifyLogs } from './sim-driver.mjs';
import { judge } from './judge.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf('--' + k); return i < 0 ? d : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true); };
const KIT = String(arg('kit', 'all')), SOURCE = String(arg('source', 'rule')), BASE = String(arg('base', 'http://localhost:8765'));
const SELFTEST = argv.includes('--selftest'), ONLY = arg('only', null) && String(arg('only')).split(',');
const RETRY_WAIT = Number(arg('retry-wait', 15000)), RETRIES = Number(arg('retries', 3));
const DELAY = Number(arg('delay', SOURCE === 'ai' ? 1500 : 0)), REPAIRS = Number(arg('repairs', 2));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJson = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));

// ───────── 사이트 서버(없으면 띄움) ─────────
async function ensureServer() {
  const up = async () => { try { return (await fetch(BASE + '/sim/', { method: 'HEAD' })).ok; } catch { return false; } };
  if (await up()) return null;
  const u = new URL(BASE);
  if (!['localhost', '127.0.0.1'].includes(u.hostname)) throw new Error(`${BASE} 에 연결할 수 없어요`);
  const child = spawn('node', [path.join(ROOT, '.claude/skills/microbit-kit-site/scripts/rangeserve.js'), path.join(ROOT, 'bridge'), u.port || '8765'], { stdio: 'ignore' });
  for (let i = 0; i < 30; i++) { await sleep(200); if (await up()) return child; }
  child.kill(); throw new Error('사이트 서버를 띄우지 못했어요');
}

// ───────── 생성기 ─────────
async function makeRuleGenerators() {
  const { validateCode, loadBabel } = await import(pathToFileURL(path.join(ROOT, 'bridge/sim/validate-code.mjs')));
  const Babel = await loadBabel(path.join(ROOT, 'bridge/sim/lib/babel.min.js'));
  const pony = await import(pathToFileURL(path.join(ROOT, 'bridge/sim/kits/ponybot/assistant.js')));
  const blocks = readJson('kits/ponybot/blocks.json'), policy = readJson('kits/ponybot/policy.json');
  pony.configurePony({ blocks, validateCode, Babel });
  // 로보독 규칙 도우미: package.json 에 type 이 없어 .mjs 로 복사해서 불러옴
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aib-')), 'a.mjs');
  fs.copyFileSync(path.join(ROOT, 'bridge/sim/assistant.js'), tmp);
  const dog = await import(pathToFileURL(tmp));
  return {
    ponybot: async (request) => { const r = pony.ponyAssistant(request, policy); return { code: r.code || '', explanation: r.explanation || '', warnings: r.warnings || [], attempts: 1, model: 'rule' }; },
    robodog: async (request) => { const r = dog.ruleAssistant(request); return { code: r.code || '', explanation: r.explanation || '', warnings: r.warnings || [], attempts: 1, model: 'rule' }; },
    ponyCheck: (code) => { const r = pony.checkPonyCode(code, policy); return { ok: r.ok, errors: r.errors.map((e) => `${e.code}: ${e.msg}`) }; },
  };
}
let CORE = null;
async function loadCore() {
  if (CORE !== null) return CORE;
  const f = path.join(ROOT, 'netlify/functions/lib/assistant-core.mjs');
  if (!fs.existsSync(f)) return (CORE = false);
  try { CORE = await import(pathToFileURL(f)); } catch (e) { console.error('assistant-core.mjs 를 불러오지 못했어요:', e.message); CORE = false; }
  return CORE;
}
async function makeAiGenerator() {
  const core = await loadCore();
  if (!core || !core.generateCode) throw Object.assign(new Error('netlify/functions/lib/assistant-core.mjs (generateCode)가 아직 없어요. 다른 작업이 끝난 뒤 다시 실행하세요.'), { code: 'no_core' });
  return async (request, kit) => {
    for (let attempt = 0; ; attempt++) {
      try { return await core.generateCode({ kit, request, currentCode: '', maxRepairs: REPAIRS }); }
      catch (e) {
        if (e.code === 'api_rate_limited' && attempt < RETRIES) { const w = RETRY_WAIT * (attempt + 1); console.log(`  (429 — ${Math.round(w / 1000)}초 뒤 다시, ${attempt + 1}/${RETRIES})`); await sleep(w); continue; }
        throw e;
      }
    }
  };
}
// 정적 검사: 서버가 쓰는 검사(assistant-core.checkCode)가 있으면 그것, 없으면 포니봇만 규칙 쪽 검사
async function staticCheck(kit, code, rule) {
  const core = await loadCore();
  if (core && core.checkCode) { try { const r = core.checkCode(kit, code); return { ok: !!r.ok, errors: (r.errors || []).map(String), via: 'assistant-core' }; } catch (e) { return { ok: false, errors: ['검사 오류: ' + e.message], via: 'assistant-core' }; } }
  if (kit === 'ponybot' && rule && rule.ponyCheck) return { ...rule.ponyCheck(code), via: 'checkPonyCode' };
  return { ok: true, errors: [], via: 'none' };
}

// ───────── 한 사례 판정 ─────────
async function behave(page, kit, code, c) {
  const t0 = Date.now();
  const res = await runInSim(page, kit, code, c);
  const logs = classifyLogs(res);
  const assertions = judge(c, res);
  const ranOk = logs.compile.length === 0 && logs.runtime.length === 0;
  return { ranOk, runErrors: [...logs.compile, ...logs.runtime].slice(0, 3), unsupported: [...new Set(logs.unsupported)].slice(0, 5), assertions, behaviorOk: ranOk && assertions.every((a) => a.ok), simMs: Date.now() - t0 };
}

// ───────── 자체 시험 ─────────
async function selftest(browser) {
  const cases = Object.fromEntries(readJson('tools/ai-bench/cases.json').cases.map((c) => [c.id, c]));
  const st = readJson('tools/ai-bench/selftest.json');
  const pages = {}; let bad = 0, n = 0;
  for (const t of st.items) {
    const c = cases[t.case]; if (!c) { console.log('FAIL 없는 사례', t.case); bad++; continue; }
    pages[c.kit] = pages[c.kit] || await newKitPage(browser, BASE, c.kit);
    for (const v of t.variants) {
      const r = await behave(pages[c.kit], c.kit, v.code, c); n++;
      const fails = r.assertions.filter((a) => !a.ok).map((a) => a.type);
      const ok = v.expect === 'pass' ? r.behaviorOk : (!r.behaviorOk && (!v.failing || v.failing.every((f) => fails.includes(f))));
      if (!ok) bad++;
      console.log(`${ok ? 'PASS' : 'FAIL'}  ${t.case} / ${v.name}: 기대 ${v.expect === 'pass' ? '통과' : '실패' + (v.failing ? '(' + v.failing.join(',') + ')' : '')} → 실제 ${r.behaviorOk ? '통과' : '실패(' + (r.ranOk ? fails.join(',') : '실행 오류') + ')'}`);
      if (!ok) r.assertions.forEach((a) => console.log(`        ${a.ok ? 'ok ' : 'NG '} ${a.type}: ${a.detail}`));
    }
  }
  console.log(`\n자체 시험: ${n - bad} 통과 / ${bad} 어긋남 (총 ${n})`);
  return bad === 0;
}

// ───────── 보고서 ─────────
const pct = (a, b) => (b ? `${a}/${b} (${Math.round(100 * a / b)}%)` : '-');
function report(records, meta) {
  const L = [];
  L.push(`# 말로 코드 만들기 벤치 보고서`, '', `- 실행: ${meta.when} · 출처: **${meta.source}**${meta.model ? ` · 모델: **${meta.model}**` : ''} · 시뮬레이터: ${meta.base}`, `- 판정: 시뮬레이터 로봇이 한 일(위치·방향·멈춤·OLED·LED·소리)로 판정. 값은 추정 모델이라 느슨한 기준입니다.`, '');
  L.push('## 교구별 통과율', '', '| 교구 | 사례 | 코드 만듦 | 정적 검사 통과 | 실행 오류 없음 | 동작 맞음 | 평균 시도 | 평균 생성 초 | 429 포기 |', '|---|---|---|---|---|---|---|---|---|');
  for (const kit of [...new Set(records.map((r) => r.kit))]) {
    const R = records.filter((r) => r.kit === kit), prod = R.filter((r) => r.produced);
    const avg = (f) => (prod.length ? (prod.reduce((s, r) => s + (f(r) || 0), 0) / prod.length).toFixed(1) : '-');
    L.push(`| ${kit} | ${R.length} | ${pct(prod.length, R.length)} | ${pct(R.filter((r) => r.staticOk).length, R.length)} | ${pct(R.filter((r) => r.ranOk).length, R.length)} | **${pct(R.filter((r) => r.behaviorOk).length, R.length)}** | ${avg((r) => r.attempts)} | ${avg((r) => r.genMs / 1000)} | ${R.filter((r) => r.genError === 'api_rate_limited').length} |`);
  }
  const fails = records.filter((r) => !r.behaviorOk);
  L.push('', `## 실패한 사례 (${fails.length}개)`, '');
  if (!fails.length) L.push('없음');
  else {
    L.push('| 사례 | 난이도 | 문장 | 단계 | 이유 |', '|---|---|---|---|---|');
    for (const r of fails) {
      let stage, why;
      if (!r.produced) { stage = '코드 없음'; why = r.genError ? `${r.genError}${r.genDetail ? ' — ' + r.genDetail : ''}` : (r.explanation || '코드를 만들지 않음').replace(/\n/g, ' ').slice(0, 140); }
      else if (!r.staticOk) { stage = '정적 검사'; why = r.staticErrors.slice(0, 2).join('; '); }
      else if (!r.ranOk) { stage = '실행 오류'; why = r.runErrors.join('; '); }
      else { stage = '동작 다름'; why = r.assertions.filter((a) => !a.ok).map((a) => `${a.type}: ${a.detail}`).join('<br>'); }
      L.push(`| ${r.id} | ${r.level} | ${r.request.replace(/\|/g, '/')} | ${stage} | ${String(why).replace(/\|/g, '/').replace(/\n/g, ' ').slice(0, 400)} |`);
    }
  }
  const unsup = records.filter((r) => r.unsupported && r.unsupported.length);
  if (unsup.length) { L.push('', '## 시뮬레이터가 지원하지 않는 블록을 쓴 사례', ''); unsup.forEach((r) => L.push(`- ${r.id}: ${r.unsupported.join('; ')}`)); }
  L.push('', '## 사례별 결과', '', '| 사례 | 코드 | 정적 | 실행 | 동작 | 시도 | 생성 초 |', '|---|---|---|---|---|---|---|');
  const m = (b) => (b ? 'O' : 'X');
  records.forEach((r) => L.push(`| ${r.id} | ${m(r.produced)} | ${m(r.staticOk)} | ${m(r.ranOk)} | ${m(r.behaviorOk)} | ${r.attempts ?? '-'} | ${(r.genMs / 1000).toFixed(1)} |`));
  return L.join('\n') + '\n';
}

// ───────── 본체 ─────────
async function main() {
  const server = await ensureServer();
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch();
  const done = async (code) => { await browser.close().catch(() => {}); if (server) server.kill(); process.exit(code); };
  try {
    if (SELFTEST) return await done((await selftest(browser)) ? 0 : 1);

    const kits = KIT === 'all' ? ['ponybot', 'robodog'] : [KIT];
    if (!kits.every((k) => ['ponybot', 'robodog'].includes(k))) throw new Error('--kit 은 ponybot|robodog|all');
    let cases = readJson('tools/ai-bench/cases.json').cases.filter((c) => kits.includes(c.kit));
    if (ONLY) cases = cases.filter((c) => ONLY.some((o) => c.id.startsWith(o)));
    let gen, rule = null;
    if (SOURCE === 'rule') { rule = await makeRuleGenerators(); gen = (req, kit) => rule[kit](req); }
    else if (SOURCE === 'ai') {
      try { gen = await makeAiGenerator(); }
      catch (e) { console.error('\n[source=ai] ' + e.message); return await done(3); }
      if (!process.env.AI_API_KEY && !process.env.ANTHROPIC_API_KEY && !process.env.ROBODOG_MODEL) console.error('(경고) AI_API_KEY 가 없어요 — 곧 not_configured 가 날 수 있어요)');
    } else throw new Error('--source 는 rule|ai');

    const pages = {}, records = [];
    for (const c of cases) {
      const r = { id: c.id, kit: c.kit, level: c.level, request: c.request, produced: false, staticOk: false, ranOk: false, behaviorOk: false, assertions: [], genMs: 0, attempts: null, code: '' };
      const t0 = Date.now();
      try {
        if (DELAY && records.length) await sleep(DELAY);
        const g = await gen(c.request, c.kit);
        r.genMs = Date.now() - t0; r.code = g.code || ''; r.explanation = g.explanation; r.warnings = g.warnings; r.attempts = g.attempts; r.model = g.model; r.produced = !!r.code.trim();
      } catch (e) {
        r.genMs = Date.now() - t0; r.genError = e.code || e.message; r.genDetail = e.detail ? JSON.stringify(e.detail).slice(0, 200) : '';
        if (e.code === 'not_configured' || e.code === 'bad_key') { console.error(`\n[source=ai] ${e.code}: AI 설정이 없거나 키가 틀렸어요 (AI_PROVIDER, AI_API_KEY, AI_MODEL 확인).`); return await done(3); }
      }
      if (r.produced) {
        const s = await staticCheck(c.kit, r.code, rule); r.staticOk = s.ok; r.staticErrors = s.errors;
        pages[c.kit] = pages[c.kit] || await newKitPage(browser, BASE, c.kit);
        try { Object.assign(r, await behave(pages[c.kit], c.kit, r.code, c)); }
        catch (e) { r.runErrors = ['시뮬레이터 구동 오류: ' + e.message]; try { await pages[c.kit].context().close(); } catch { /* 무시 */ } delete pages[c.kit]; }
      }
      records.push(r);
      const bad = r.assertions.filter((a) => !a.ok).map((a) => a.type);
      console.log(`${r.behaviorOk ? 'PASS' : 'FAIL'}  ${c.id.padEnd(20)} 코드 ${r.produced ? 'O' : 'X'} 정적 ${r.staticOk ? 'O' : 'X'} 실행 ${r.ranOk ? 'O' : 'X'} 시도 ${r.attempts ?? '-'} ${(r.genMs / 1000).toFixed(1)}s${r.behaviorOk ? '' : '  → ' + (!r.produced ? (r.genError || '코드 없음') : !r.staticOk ? '정적: ' + r.staticErrors[0] : !r.ranOk ? '실행: ' + (r.runErrors[0] || '') : bad.join(','))}`);
    }
    const meta = { when: new Date().toISOString().slice(0, 16).replace('T', ' '), source: SOURCE, model: SOURCE === 'ai' ? (records.find((r) => r.model) || {}).model || process.env.AI_MODEL : '', base: BASE, kit: KIT };
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
    const out = String(arg('out', path.join(HERE, 'reports', `${SOURCE}${meta.model && SOURCE === 'ai' ? '-' + String(meta.model).replace(/[^\w.-]+/g, '_') : ''}-${KIT}-${stamp}.md`)));
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    fs.writeFileSync(out, report(records, meta));
    const jsonOut = out.replace(/\.md$/, '') + '.json';
    fs.writeFileSync(jsonOut, JSON.stringify({ meta, records }, null, 1));
    console.log('\n' + report(records, meta).split('## 실패한 사례')[0].split('## 교구별 통과율')[1].trim());
    console.log(`\n보고서: ${out}\n생성 코드: ${jsonOut}`);
    return await done(0);
  } catch (e) { console.error(e); return await done(2); }
}
main();
