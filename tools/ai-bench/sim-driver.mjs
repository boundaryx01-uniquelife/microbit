// 시뮬레이터 구동기: 코드 한 개 + 입력 단계 → 로봇 상태 기록(시간순 표본).
// 페이지에 이미 있는 창구만 쓴다(index.html 은 건드리지 않음):
//   포니봇  window.__pony (KIT.expose): robot·runner·world·props·PROPS·setScene·oled.textRows()·api
//   로보독  window.__sim: robot·runner·world·PROPS   (본체 버튼 = runner.robotButton())
//   버튼 = runner.press('A'|'B'|'AB'), 라디오 = runner.radioReceive(n), 실행 = #btnRun 클릭
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

export function loadPlaywright() {
  try { return require('playwright'); } catch (e) { /* 아래 */ }
  try { return require('/opt/node-tools/node_modules/playwright'); } catch (e) { /* 아래 */ }
  throw new Error('playwright 를 찾을 수 없어요 (npm i -D playwright 또는 NODE_PATH 지정)');
}

// 페이지 안에서 한 번 실행: 기록기와 도우미를 window.__bench 에 만든다
function pageInit(kit) {
  const sim = kit === 'ponybot' ? window.__pony : window.__sim;
  const { robot, runner, world, PROPS } = sim;
  const props = world.props;
  const B = (window.__bench = { kit, samples: [], events: [], t0: performance.now(), oledSeen: [], timer: null });
  const dist = () => {
    if (kit === 'ponybot') { const d = robot.sonarTrue(); return isFinite(d) && d < 500 ? d : 500; }
    const d = robot.tof(); return d >= 255 ? 255 : d;
  };
  B.dist = dist;
  const moving = () => kit === 'ponybot'
    ? robot.pwm.some((v) => v !== 0)
    : (robot.vel !== 0 || (robot.rotTarget !== null && Math.abs(robot.rotDelta()) > 0.5));
  const size = () => (kit === 'ponybot' ? world.size : world.table);
  B.size = size;
  const lit = () => { let n = 0; for (const r of runner.display) for (const v of r) if (v) n++; return n; };
  let lastOled = -1;
  B.sample = () => {
    const s = { t: Math.round(performance.now() - B.t0), x: robot.x, y: robot.y, h: robot.heading, mv: moving() ? 1 : 0, bump: robot.bumped ? 1 : 0, d: dist(), led: lit() };
    if (kit === 'ponybot') {
      const o = runner.oled;
      if (o.version !== lastOled) { lastOled = o.version; const rows = o.textRows().filter(Boolean); if (rows.length) B.oledSeen.push(rows.join(' | ')); s.oledLit = (() => { let n = 0; for (let i = 0; i < 1024; i++) if (o.shown[i]) n++; return n; })(); }
    } else {
      s.fall = robot.fallen ? 1 : 0; s.hm = robot.headMode; s.expr = robot.expr; s.bub = robot.bubble || ''; s.body = robot.bodyLed.slice(); s.mode = robot.mode; s.post = robot.posture; s.leg = Math.round(robot.joint.flat().reduce((a, v) => a + v, 0));
    }
    B.samples.push(s);
  };
  B.timer = setInterval(B.sample, 40);
  B.mark = (type, label, extra) => { B.events.push({ type, label, t: Math.round(performance.now() - B.t0), ...(extra || {}) }); };
  // 장애물: 지금 로봇 앞 cm 에 40×40 상자를 놓음(센서가 읽는 값으로 맞춤)
  B.obstacle = (cm) => {
    const rad = robot.heading * Math.PI / 180, dx = Math.sin(rad), dy = -Math.cos(rad), half = 20;
    props.boxes.length = 0;
    let off = kit === "ponybot" ? 9.6 : 7;
    let box = null;
    for (let k = 0; k < 4; k++) {
      props.boxes.length = 0;
      const c = off + cm + half;
      box = PROPS.addProp(props, 'box', robot.x + dx * c, robot.y + dy * c, { w: 2 * half, h: 2 * half });
      const d = dist(); if (Math.abs(d - cm) < 0.6) break;
      off -= d - cm;   // 읽은 값이 크면 그만큼 가깝게
    }
    return dist();
  };
  B.clearObstacles = () => { props.boxes.length = 0; };
}

const SIDE_INIT = () => { try { if (!localStorage.getItem('sim-view')) localStorage.setItem('sim-view', 'side'); } catch (e) { /* 무시 */ } };

export async function newKitPage(browser, base, kit) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript(SIDE_INIT);
  const page = await ctx.newPage();
  page.__errs = [];
  page.on('pageerror', (e) => page.__errs.push(String(e.message || e)));
  page.on('console', (m) => { if (m.type() === 'error' && /코드 실행 오류|Error/.test(m.text())) page.__errs.push('console: ' + m.text().slice(0, 200)); });
  page.__ctx = ctx;
  const url = `${base.replace(/\/?$/, '/')}sim/?${kit === 'ponybot' ? 'kit=ponybot&' : ''}tab=js&demo=0`;
  await page.goto(url);
  await page.waitForFunction((k) => (k === 'ponybot' ? window.__pony : window.__sim) && document.getElementById('code'), kit, { timeout: 60000 });
  await page.evaluate(() => { window.__noAutoSetup = true; });   // 장면은 사례가 정한 대로만(코드를 보고 자동으로 놓지 않음)
  return page;
}

// 한 사례를 실행. c = { setup, steps }, code = 시험할 코드
export async function runInSim(page, kit, code, c) {
  const setup = c.setup || {};
  // 1) 장면 준비
  await page.evaluate(({ kit, setup }) => {
    const sim = kit === 'ponybot' ? window.__pony : window.__sim;
    sim.runner.stop();
    if (kit === 'ponybot') sim.setScene(setup.scene || 'free');
    const { robot, world } = sim;
    if (kit === 'robodog') { const P = world.props; P.boxes.length = 0; P.objects.length = 0; P.chips.length = 0; P.tracks.length = 0; if (sim.stopDemo) sim.stopDemo(); }
    if (setup.pose) world.start = { ...world.start, x: setup.pose[0], y: setup.pose[1], heading: setup.pose[2] || 0 };
    for (const c of setup.chips || []) sim.PROPS.addProp(world.props, 'chip', c.x, c.y, { color: c.color });
    robot.reset();
    document.getElementById('code').value = '';
    const lg = document.getElementById('log'); if (lg) lg.innerHTML = '';
  }, { kit, setup });
  await page.evaluate(pageInit, kit);
  if (setup.obstacleCm) await page.evaluate((cm) => window.__bench.obstacle(cm), setup.obstacleCm);
  // 2) 실행(코드 칸에 넣고 ▶)
  await page.evaluate((src) => { document.getElementById('code').value = src; }, code);
  await page.evaluate(() => { window.__bench.mark('run', 'run'); document.getElementById('btnRun').click(); });
  try { await page.waitForFunction((k) => (k === 'ponybot' ? window.__pony : window.__sim).runner.running, kit, { timeout: 8000 }); }
  catch (e) { /* 코드를 못 읽으면 running 이 곧 false → 아래 로그에서 확인 */ }
  await page.waitForTimeout(setup.warmupMs ?? 700);
  // 3) 입력 단계
  const steps = c.steps || [];
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i], label = s.label || String(i);
    if (s.wait) { await page.waitForTimeout(s.wait); continue; }
    await page.evaluate(({ s, label, kit }) => {
      const sim = kit === 'ponybot' ? window.__pony : window.__sim, B = window.__bench;
      if (s.press) { B.mark('input', label, { what: 'press ' + s.press }); sim.runner.press(s.press); }
      else if (s.radio !== undefined) { B.mark('input', label, { what: 'radio ' + s.radio }); sim.runner.radioReceive(s.radio); }
      else if (s.bodyButton) { B.mark('input', label, { what: 'body' }); sim.runner.robotButton(); }
      else if (s.obstacleCm !== undefined) { B.mark('setup', label, { what: 'obstacle ' + s.obstacleCm }); B.obstacle(s.obstacleCm); }
      else if (s.clearObstacles) { B.mark('setup', label, { what: 'clear' }); B.clearObstacles(); }
      else if (s.pose) { B.mark('setup', label, { what: 'pose' }); sim.robot.x = s.pose[0]; sim.robot.y = s.pose[1]; sim.robot.heading = s.pose[2] || 0; }
    }, { s, label, kit });
  }
  // 4) 수집
  const out = await page.evaluate(({ kit }) => {
    const B = window.__bench; clearInterval(B.timer); B.sample();
    const sim = kit === 'ponybot' ? window.__pony : window.__sim;
    const lines = [...document.querySelectorAll('#log > *')].map((e) => e.textContent.trim()).filter(Boolean);
    const P = sim.world.props;
    return { tracks: P.tracks.map((t) => sim.PROPS.trackSegs(t)), chips: P.chips.map((c) => ({ x: c.x, y: c.y, w: c.w, h: c.h, color: c.color })), samples: B.samples, events: B.events, oledSeen: B.oledSeen, size: B.size(), logs: lines, running: sim.runner.running };
  }, { kit });
  out.errs = page.__errs.splice(0);
  await page.evaluate(() => { try { (window.__pony || window.__sim).runner.stop(); } catch (e) { /* 무시 */ } });
  return out;
}

// 실행 로그에서 '코드를 읽을 수 없어요 / 실행 오류 / 지원하지 않는 블록' 분류
export function classifyLogs(res) {
  const compile = res.logs.filter((l) => /코드를 읽을 수 없어요/.test(l));
  const runtime = res.logs.filter((l) => /코드 실행 오류/.test(l)).concat(res.errs);
  const unsupported = res.logs.filter((l) => /지원하지 않는 블록/.test(l));
  return { compile, runtime, unsupported };
}
