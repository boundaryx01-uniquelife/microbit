// 시뮬레이터 화면 배치: 나란히 / 코딩 집중(오른쪽 작은 미리 보기) / 실행 화면(전체 겹침)
// 서버: node .claude/skills/microbit-kit-site/scripts/rangeserve.js bridge 8765  후  node tests/sim-viewmode.js
const { chromium } = require('playwright');
const BASE = process.env.BASE || 'http://localhost:8765';
let pass = 0, fail = 0;
const ok = (c, m, x) => { c ? pass++ : fail++; console.log((c ? 'PASS  ' : 'FAIL  ') + m + (x !== undefined ? ' ' + JSON.stringify(x) : '')); };

(async () => {
  const b = await chromium.launch();
  for (const kit of ['robodog', 'ponybot']) {
    const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
    const p = await ctx.newPage(); const errs = [];
    p.on('pageerror', (e) => errs.push(e.message));
    await p.goto(`${BASE}/sim/?kit=${kit}`); await p.waitForTimeout(2500);
    const box = (sel) => p.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return { x: Math.round(r.x), w: Math.round(r.width), h: Math.round(r.height) }; }, sel);
    const vis = (sel) => p.evaluate((s) => { const e = document.querySelector(s); return !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden'; }, sel);

    ok(await vis('#viewMode'), `${kit}: 화면 배치 단추 보임`);
    const side = await box('#robotCol');
    ok(side.w > 330, `${kit}: 기본은 나란히(오른쪽 칸 넓음)`, side.w);

    await p.click('#vmFocus'); await p.waitForTimeout(400);
    const col = await box('#robotCol'), left = await box('main > section');
    ok(col.w <= 310 && left.w > 900, `${kit}: 코딩 집중 — 오른쪽은 좁은 미리 보기, 코드 칸 넓음`, { col: col.w, left: left.w });
    ok(!(await vis('#ctrlBox')) && !(await vis('#splitter')), `${kit}: 코딩 집중 — 버튼·센서 칸과 폭 막대 숨김`);
    const mini = await box(kit === 'ponybot' ? '#top2d' : '#view3d');
    ok(mini.w > 200 && mini.h > 100, `${kit}: 코딩 집중 — 작은 미리 보기에 로봇 화면이 보임`, mini);
    ok(await vis('#miniOpen'), `${kit}: 코딩 집중 — [크게 보기] 단추 보임`);
    ok(await p.evaluate(() => localStorage.getItem('sim-view')) === 'focus', `${kit}: 고른 배치를 기억`);

    await p.selectOption('#examples', { index: 1 });
    await p.click('#btnRun'); await p.waitForTimeout(1200);
    const rv = await p.evaluate(() => ({ on: document.body.classList.contains('run-view'), role: document.getElementById('robotCol').getAttribute('role'),
      inert: document.querySelector('main > section').inert, msg: document.getElementById('rhMsg').textContent, ov: document.documentElement.scrollWidth > innerWidth }));
    ok(rv.on && rv.role === 'dialog' && rv.inert, `${kit}: 코딩 집중에서 ▶ 실행 → 실행 화면이 열리고 뒤쪽은 비활성`, rv);
    ok(/실행 중/.test(rv.msg), `${kit}: 실행 화면 머리에 실행 상태 표시`, rv.msg);
    ok(!rv.ov, `${kit}: 실행 화면 가로 넘침 없음`);
    const big = await box(kit === 'ponybot' ? '#top2d' : '#view3d');
    ok(big.w > mini.w * 1.8, `${kit}: 실행 화면에서 로봇 화면이 크게`, { mini: mini.w, big: big.w });
    ok(await vis('#ctrlBox') && await vis('#runHead'), `${kit}: 실행 화면에 버튼·센서 칸과 조작 줄`);
    const vb = await box(kit === 'ponybot' ? '#top2d' : '#view3d');
    ok(await p.evaluate(() => { const r = document.querySelector('#stage').getBoundingClientRect(); return r.top >= 0; }) && vb.h < 768, `${kit}: 로봇 화면이 한 화면 안`, vb);

    await p.click('[data-rh="stop"]'); await p.waitForTimeout(300);
    ok(/멈/.test(await p.textContent('#rhMsg')), `${kit}: 실행 화면 [■ 정지]가 실제로 멈춤`);
    await p.keyboard.press('Escape'); await p.waitForTimeout(300);
    ok(await p.evaluate(() => !document.body.classList.contains('run-view') && !document.querySelector('[inert]')), `${kit}: Esc로 닫으면 코드 화면으로(비활성 풀림)`);

    await p.click('#miniOpen'); await p.waitForTimeout(300);
    ok(await p.evaluate(() => document.body.classList.contains('run-view')), `${kit}: [크게 보기]로 실행 화면 열기`);
    await p.click('#rhBack'); await p.waitForTimeout(300);
    ok(await p.evaluate(() => !document.body.classList.contains('run-view')), `${kit}: [코드로 돌아가기]로 닫기`);

    await p.click('#vmSide'); await p.waitForTimeout(300);
    ok((await box('#robotCol')).w > 330, `${kit}: [나란히]로 원래 배치`);

    // 새로 열어도 기억한 배치, 좁은 화면에서는 단추·실행 화면 없음
    await p.click('#vmFocus'); await p.reload(); await p.waitForTimeout(1500);
    ok(await p.evaluate(() => document.body.classList.contains('focus-code')), `${kit}: 다시 열어도 코딩 집중 유지`);
    await p.setViewportSize({ width: 390, height: 844 }); await p.waitForTimeout(400);
    ok(!(await vis('#viewMode')) && !(await vis('#runHead')), `${kit}: 390px — 배치 단추·실행 화면 머리 숨김(위 고정 무대 그대로)`);
    ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${kit}: 390px 가로 넘침 없음`);
    ok(errs.length === 0, `${kit}: 페이지 오류 없음`, errs);
    await ctx.close();
  }
  await b.close();
  console.log(`\n결과: ${pass} 통과 / ${fail} 실패 (총 ${pass + fail})`);
  process.exit(fail ? 1 : 0);
})();
