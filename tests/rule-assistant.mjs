// 규칙 도우미 안전 규칙 시험(브라우저 없이): node tests/rule-assistant.mjs
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
const src = fs.readFileSync(new URL('../bridge/sim/assistant.js', import.meta.url), 'utf8');
const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rb-')), 'a.mjs'); fs.writeFileSync(tmp, src);
const { ruleAssistant, SAMPLE_REQUESTS } = await import(tmp);
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${ok ? '' : detail}`); };
const R = (t) => ruleAssistant(t);
const speeds = (c) => [...c.matchAll(/move\([^,]+,\s*(\d+)\)/g)].map(m => Number(m[1]));

for (const s of SAMPLE_REQUESTS) check('예시 문장 코드 생성: ' + s, !!R(s).code);
let r = R('빠르게 10초 달려'); check('속도 30 이하로 제한(빠르게)', speeds(r.code).every(v => v <= 30), r.code);
r = R('속도 100으로 걸어'); check('속도 100 → 30으로 줄이고 알림', speeds(r.code).every(v => v <= 30) && /줄였어요/.test(r.explanation));
r = R('B 버튼을 누르면 계속 앞으로 걸어');
check('버튼+계속 → 그 버튼으로 켜고 끄기', /Button\.B/.test(r.code) && /걷는중 = !\(걷는중\)/.test(r.code), r.code);
check('계속 걷기는 10초 뒤 자동 멈춤', /runningTime\(\) - 시작시간 > 10000/.test(r.code));
check('켜자마자 걷지 않음', !r.code.split('input.onButtonPressed')[0].includes('robodog.move('));
r = R('버튼이 눌리면 앉아'); check('어느 버튼인지 모르면 코드 안 만듦', !r.code && /어느 버튼/.test(r.explanation));
r = R('로보독 버튼을 누르면 멍멍'); check('로보독 버튼 → getButton 사용', /robodog\.getButton\(\)/.test(r.code) && /이전버튼/.test(r.code));
r = R('본체 버튼을 누르면 멍멍'); check('본체 버튼 → getButton 사용', /robodog\.getButton\(\)/.test(r.code));
r = R('장애물이 가까우면 멈추고 비켜라고 말해, 아니면 천천히 앞으로 걸어');
check('거리 0이면 멈춤', /거리 == 0[\s\S]*?robodog\.stop\(\)/.test(r.code), r.code);
check('상태가 바뀔 때만 명령(소리 반복 없음)', /상태 != 1/.test(r.code) && /상태 != 2/.test(r.code));
r = R('10cm보다 가까우면 뒤로 2초 걸어'); check('가까우면 뒤로 2초: 기다림 유지', /Backward[\s\S]*basic\.pause\(2000\)/.test(r.code) && !r.warnings.some(w => /이해하지/.test(w)), r.code);
r = R('장애물이 가까우면 멈추고 멀면 뒤로 걸어'); check('멀면 뒤로 계속 걷기 거절', !/상태 = 2[\s\S]*Backward/.test(r.code) && r.warnings.some(w => /뒤로 계속/.test(w)));
r = R('라디오 1을 받으면 멈춰, 라디오 3을 받으면 초록 불 켜고 앞으로 걸어');
check('라디오: 2초 무신호 멈춤', /마지막신호 > 2000/.test(r.code));
check('라디오: 본체 버튼 = 멈춤 잠금 토글(꽂으면 A·B가 가려짐)', /잠금 = !\(잠금\)/.test(r.code) && /robodog\.getButton\(\)/.test(r.code) && !/Button\.A/.test(r.code), r.code);
check('라디오: 수신 처리기 안에서 기다리지 않음', !/onReceivedNumber\(function \(받은수\) \{[^}]*basic\.pause/.test(r.code));
r = R('a누르면 짖어'); check('소문자 a + 버튼 생략', /Button\.A/.test(r.code));
r = R('앞으로가서 뒤로와'); check('한 구절 안 순서(앞→뒤)', r.code.indexOf('Forward') > 0 && r.code.indexOf('Forward') < r.code.indexOf('Backward'));
r = R('뒤로 돌아'); check('뒤로 돌아 = 180° 회전(후진 아님)', /180/.test(r.code) && !/Backward/.test(r.code));
r = R('오른쪽으로 걸어'); check('오른쪽으로 걸어 = 돌고 걷기', /Clockwise, 90/.test(r.code) && /Forward/.test(r.code));
r = R('높게 서서 춤춰 5번'); check('높게 → 춤 순서', r.code.indexOf('AllLegs, 100)') < r.code.indexOf('for (let'));
r = R('일어서'); check('일어서 = 준비 자세', /Posture\.Ready/.test(r.code.split('\n').slice(2).join('\n')));
r = R('앞으로 계속 걸어'); check('앞으로 계속 걸어 → 켜자마자 걷지 않음(걷는중일 때만)', r.code.indexOf('robodog.move(') > r.code.indexOf('if (걷는중)') && r.code.indexOf('if (걷는중)') > 0, r.code);
check('앞으로 계속 걸어 → 본체 버튼으로 켜고 끔', /robodog\.getButton\(\)/.test(r.code) && !/input\.onButtonPressed/.test(r.code), r.code);
r = R('A 버튼 누르면 멍멍 짖어'); check('A·B 버튼 코드는 "꽂으면 가려짐" 경고', r.warnings.some(w => /가려져/.test(w)));
r = R('본체 버튼 누르면 인사해'); check('본체 버튼 코드는 가려짐 경고 없음', !r.warnings.some(w => /가려져/.test(w)));
r = R('속도 80으로 걸어'); check('조사: 30으로, 80은', /속도 30으로/.test(r.explanation) && /80은/.test(r.explanation), r.explanation);
r = R('하늘을 날아'); check('모르는 말 → 코드 없음 + 한 문장과 예시 3개', !r.code && /이렇게 말해 볼래요/.test(r.explanation) && r.explanation.split('\n').length === 4);
r = R(''); check('빈 입력 안내', !r.code && /적어/.test(r.explanation));
r = R('앞으로 가고 '.repeat(60)); check('너무 긴 입력 거절', !r.code && /너무 길어요/.test(r.explanation));
for (const t of ['A 버튼을 누르면 계속 빨간 불 깜박여', '계속 앞으로 걸어', 'A+B 버튼을 누르면 물구나무']) {
  const c = R(t).code; check('화살표 함수·템플릿 문자열 없음: ' + t, c && !/=>|`/.test(c));
}
// "라디오 A 버튼" = 손에 든 리모컨의 A(→숫자 1)·B(→2). 붙여 써도(라디오A) 같다. 오타(짓어)여도 멍멍이면 만든다
for (const t of ['라디오A 버튼을 누르면 멍멍 짓어', '라디오 A 버튼을 누르면 멍멍 짖어', '리모컨 A 버튼을 누르면 멍멍 짖어']) {
  r = R(t);
  check('라디오 A 버튼 → 라디오 1 규칙 + 멍멍: ' + t, /신호 == 1/.test(r.code) && /SoundEffect\.Bark/.test(r.code) && !/input\.onButtonPressed\(Button\.A/.test(r.code), r.explanation);
  check('리모컨이 보낼 숫자 안내 + "이해하지 못한 말" 없음: ' + t, r.warnings.some(w => /sendNumber\(1\)/.test(w)) && !r.warnings.some(w => /이해하지 못한/.test(w)), JSON.stringify(r.warnings));
}
r = R('라디오 B 버튼을 누르면 앉아'); check('라디오 B 버튼 → 라디오 2', /신호 == 2/.test(r.code) && /SitDown/.test(r.code));
r = R('A 버튼을 누르면 멍멍 짖어'); check('그냥 A 버튼은 그대로 버튼 이벤트', /input\.onButtonPressed\(Button\.A/.test(r.code) && !/radio/.test(r.code));
r = R('라디오 3을 받으면 인사해'); check('라디오 숫자 규칙은 그대로', /신호 == 3/.test(r.code));
r = R('빨간 카드 보면 멈추고 초록 보면 걸어');
check('카드·색 → AI 카메라 안내 + 엉뚱한 코드 없음', !r.code && r.warnings.some(w => /AI 카메라/.test(w) && /AI 신호등 안내견/.test(w)), JSON.stringify(r));
r = R('리모컨으로 조종하다 장애물 있으면 멈춰');
check('리모컨 → 21·20 예제 안내(거리 규칙은 유지)', r.warnings.some(w => /리모컨은 예제/.test(w) && /21/.test(w) && /20/.test(w)) && /getTof/.test(r.code), JSON.stringify(r.warnings));
r = R('라디오 3을 받으면 앉아'); check('라디오 규칙이 되면 리모컨 안내 없음', !r.warnings.some(w => /리모컨은 예제/.test(w)));
r = R('하늘을 날고 앞으로 걸어');
check('못 알아들은 조각 → "이 부분은 알아듣지 못했어요"', r.warnings.some(w => /이 부분은 알아듣지 못했어요: .*하늘/.test(w)), JSON.stringify(r.warnings));

// 아이 말투
{
  const kid = (t, re, extra = () => true) => { const q = R(t); check(`아이 말투 "${t}"`, !!q.code && re.test(q.code) && extra(q) && speeds(q.code).every(v => v <= 30) && !/music\./.test(q.code), q.code); return q; };
  kid('빙글빙글 돌아', /rotation\(deflib\.RotateDirection\.Clockwise, 360/);
  kid('뱅글뱅글 돌아', /rotation\([^)]*360/);
  kid('돌아', /rotation\(deflib\.RotateDirection\.Clockwise, 90/);
  kid('춤춰', /legBend/);
  kid('앞으로 쭉 가다가 멈춰', /move\(deflib\.MoveDirection\.Forward, \d+\)\s*\n\s*basic\.pause\(2000\)\s*\n\s*robodog\.stop\(\)/, q => (q.code.match(/robodog\.stop\(\)/g) || []).length === 1);
  kid('3초 동안 가다가 멈춰', /pause\(3000\)/);
  kid('앞으로가라고ㅋㅋ', /MoveDirection\.Forward/);
  kid('앞으로가', /MoveDirection\.Forward/);
  kid('쭉 가', /MoveDirection\.Forward/);
  kid('후진', /MoveDirection\.Backward/);
  kid('스톱', /robodog\.stop\(\)/);
  kid('오른쪽으로 꺾어', /Clockwise, 90/);
  kid('왼쪽으로 꺾어', /Counterclockwise, 90/);
  kid('인사해', /Posture\.SayHello/);
  kid('속도 100으로 앞으로 가다가 멈춰', /Forward, 30\)/);
  r = R('앞으로 걷다가 장애물이 가까우면 멈춰'); check('조건 있는 가다가 멈춰는 거리 규칙 유지', /robodog\.getTof\(\)/.test(r.code), r.code);
  r = R('하늘을 날아'); check('못 알아들음: 한 문장 + 예시 3개', r.explanation.split('\n').length === 4 && !/CAN_DO|물구나무/.test(r.explanation), r.explanation);
}
const fail = results.filter(x => !x).length;
console.log(`\n${results.length - fail}/${results.length} PASS`);
process.exit(fail ? 1 : 0);
