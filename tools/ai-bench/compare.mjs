#!/usr/bin/env node
// 보고서 JSON 여러 개를 한 표로 비교: node tools/ai-bench/compare.mjs reports/rule-all.json reports/ai-*.json [--out reports/compare.md]
import fs from 'node:fs';
const args = process.argv.slice(2), oi = args.indexOf('--out'), out = oi >= 0 ? args.splice(oi, 2)[1] : null;
const pct = (a, b) => (b ? `${a}/${b} (${Math.round(100 * a / b)}%)` : '-');
const L = ['| 출처/모델 | 교구 | 사례 | 코드 만듦 | 정적 통과 | 실행 오류 없음 | 동작 맞음 | 평균 시도 | 평균 생성 초 | 429 포기 |', '|---|---|---|---|---|---|---|---|---|---|'];
for (const f of args) {
  const { meta, records } = JSON.parse(fs.readFileSync(f, 'utf8')), name = meta.source === 'ai' ? (meta.model || 'ai') : '규칙 도우미';
  for (const kit of [...new Set(records.map((r) => r.kit))]) {
    const R = records.filter((r) => r.kit === kit), P = R.filter((r) => r.produced), avg = (g) => (P.length ? (P.reduce((s, r) => s + (g(r) || 0), 0) / P.length).toFixed(1) : '-');
    L.push(`| ${name} | ${kit} | ${R.length} | ${pct(P.length, R.length)} | ${pct(R.filter((r) => r.staticOk).length, R.length)} | ${pct(R.filter((r) => r.ranOk).length, R.length)} | **${pct(R.filter((r) => r.behaviorOk).length, R.length)}** | ${avg((r) => r.attempts)} | ${avg((r) => r.genMs / 1000)} | ${R.filter((r) => r.genError === 'api_rate_limited').length} |`);
  }
}
const text = L.join('\n') + '\n'; console.log(text); if (out) fs.writeFileSync(out, text);
