// 시뮬레이터는 넓은 화면에서 처음에 '코딩 집중' 배치로 열려요. 예전 '나란히' 배치(오른쪽에 무대·버튼·센서)를 전제로 한
// 시험은 이 도우미로 브라우저를 감싸 처음 배치를 '나란히'로 정해요(시험 안에서 바꾼 값은 그대로 둠).
// 새 배치는 tests/sim-viewmode.js 가 확인해요.
const init = () => { try { if (!localStorage.getItem('sim-view')) localStorage.setItem('sim-view', 'side'); } catch (e) {} };
module.exports = (b) => {
  const nc = b.newContext.bind(b), np = b.newPage.bind(b);
  b.newContext = async (...a) => { const c = await nc(...a); await c.addInitScript(init); return c; };
  b.newPage = async (...a) => { const p = await np(...a); await p.addInitScript(init); return p; };
  return b;
};
