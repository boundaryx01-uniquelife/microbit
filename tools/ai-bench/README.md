# 말로 코드 만들기 벤치 (ai-bench)

학생이 한국어로 말한 문장으로 도우미(규칙 도우미 또는 AI)가 만든 코드가 **글자만 맞는 게 아니라 실제로 그 문장대로 움직이는지** 시뮬레이터에서 재서 점수를 냅니다.
"코드는 나왔는데 안 돼요"가 어디서 생기는지(코드가 안 나옴 / 없는 블록 / 실행 오류 / 움직임이 다름)를 단계별로 나눠 보여 줍니다.

## 무엇을 재나

사례(`cases.json`) 28개: 포니봇 17개 + 로보독 11개. 쉬운 것(버튼 → 앞으로 2초)부터 어려운 것(메카넘 대각선, 라디오 숫자 둘, 거리센서로 멈추기·피하기, 선 따라가다 빨간색에서 멈추고 OLED에 쓰기, N번 반복, 걷고 돌고 걷기, 춤)까지 섞여 있습니다.
사례마다 **입력 단계**(A·B 버튼, 라디오 숫자, 본체 버튼, 기다리기, 앞에 장애물 놓기, 장면 놓기)와 **기대 항목**(로봇 상태에 대한 판정)이 있습니다.

한 사례는 네 단계를 차례로 통과해야 "동작 맞음"입니다.

| 단계 | 뜻 |
|---|---|
| 코드 만듦 | 도우미가 코드를 돌려줬나(거절·오류·빈 응답이면 실패) |
| 정적 검사 통과 | 블록 표 검사(없는 블록·범위 밖 값·정책). 가능하면 서버가 쓰는 `assistant-core.mjs`의 `checkCode`, 없으면 포니봇만 `checkPonyCode` |
| 실행 오류 없음 | 시뮬레이터에서 코드를 읽고 돌릴 때 오류가 없나 |
| 동작 맞음 | 위 + 기대 항목이 모두 통과 |

### 판정 방법 (judge.mjs)

시뮬레이터는 실제 시간으로 돌고, 40ms마다 로봇 위치·방향·바퀴(다리)가 도는지·앞 물체까지 거리·OLED 글·마이크로비트 LED·(로보독) 눈 LED·몸통 불·소리·자세를 기록합니다. 입력 단계도 시각을 기록해, 그 기록으로 다음을 판정합니다.
(기본 구간은 "첫 입력부터 끝까지", 단계에 `label`을 붙이면 `from`/`to`로 구간 지정.)

- `idleBeforeInput` 입력 전에는 가만히 있나(버튼 안 누르고 출발하면 실패)
- `forward` `backward` `side`(right/left/any) `diagonal` `turn`(최소·최대 각도, 방향) 기준 시점의 몸 방향 기준 이동·회전
- `maxSide` `maxForward` `maxDisplacement(Final)` 옆으로 새지 않나, 제자리인가, 돌아왔나
- `stopsWithin` `stoppedAtEnd` `movingTime` 멈췄나, 움직인 시간
- `minDist` `finalDist` `noBump` `noFall` `inArena` 거리센서 기준 안전(부딪힘·낙하·경기장 밖)
- `oled` `led` `eyes` `bodyLed` `sound` `posture` `activity` 화면·불빛·소리·자세
- `followsLine` `endsOnChip` 검은 선에서 벗어난 최대 거리, 끝 자리가 색 칩 위인가

**일부러 느슨합니다.** 시뮬레이터 값(속도 cm/초, 회전 °/초)은 추정이라 기준을 넉넉하게 잡았고(예: "2초 앞으로" → 8cm 이상), 방향 부호는 포니봇의 "시계 방향" 이름 문제(블록 이름 Clockwise가 위에서 보면 반시계로 도는 걸로 모델링됨) 때문에 포니봇에서는 각도 크기만 봅니다. 실물과의 일치는 따로 확인해야 합니다.

시뮬레이터 구동은 페이지에 이미 있는 창구(`window.__pony`, `window.__sim`, `runner.press`, `runner.radioReceive`, `runner.robotButton`, `#btnRun`)만 씁니다. `window.__noAutoSetup = true`로 코드를 보고 장면을 자동으로 채우는 기능을 꺼서, 장면은 사례가 정한 대로만 놓입니다.

## 실행

Playwright(크로미움)가 필요합니다. 사이트 서버(`bridge/`를 8765 포트로)가 없으면 스스로 띄웁니다.

```bash
# 규칙 도우미(키 필요 없음)
node tools/ai-bench/run.mjs --kit ponybot --source rule
node tools/ai-bench/run.mjs --kit all --source rule --out tools/ai-bench/reports/rule.md

# 판정기 자체 점검(맞는 코드는 통과, 일부러 틀린 코드는 실패해야 함)
node tools/ai-bench/run.mjs --selftest

# 일부만
node tools/ai-bench/run.mjs --kit robodog --source rule --only d01,d02
```

옵션: `--kit ponybot|robodog|all`, `--source rule|ai`, `--base 주소`(기본 http://localhost:8765), `--out 보고서.md`, `--only 사례아이디앞부분,...`, `--delay ms`(AI 호출 사이 쉼, 기본 1500), `--repairs N`(AI 자동 고치기 횟수, 기본 2), `--retry-wait ms`(429 뒤 한 번 다시 시도하기 전 쉼, 기본 20000).

### AI 모드 (Groq 등 OpenAI 호환 서버)

`source=ai`는 `netlify/functions/lib/assistant-core.mjs`의 `generateCode`를 그대로 씁니다. 환경변수는 서버 함수와 같습니다. **키는 환경변수로만 넣고 파일·커밋에 남기지 마세요.**

```bash
AI_PROVIDER=openai AI_API_KEY=여기에_키 AI_MODEL=openai/gpt-oss-120b \
  AI_BASE_URL=https://api.groq.com/openai/v1 \
  node tools/ai-bench/run.mjs --kit all --source ai --delay 3000
```

- Anthropic은 `AI_PROVIDER` 없이 `ANTHROPIC_API_KEY`(+ 모델 환경변수, 서버 함수 설명 참고).
- 무료 요금제는 분당 제한(429)이 있어 `--delay`를 3000 정도로 두세요. 429가 나면 한 번 다시 시도하고, 그래도 실패하면 그 사례는 "코드 없음(api_rate_limited)"으로 기록됩니다.
- 프록시 뒤(회사·샌드박스)에서는 Node에 `NODE_USE_ENV_PROXY=1 NODE_EXTRA_CA_CERTS=<CA 파일>`이 필요할 수 있습니다.
- `assistant-core.mjs`가 없거나 설정이 없으면(`not_configured`) 안내 문구를 출력하고 종료 코드 3으로 끝납니다. `--source rule`은 이 파일이 없어도 동작합니다.
- 모델 여러 개를 비교하려면 모델마다 한 번씩 돌린 뒤 `node tools/ai-bench/compare.mjs reports/rule-all.json reports/ai-*.json` 으로 한 표를 만듭니다.

## 보고서 읽는 법

`reports/` 에 `.md`(보고서)와 `.json`(사례별 생성 코드·설명·판정 상세)이 같은 이름으로 저장됩니다. 이 폴더는 커밋되지 않습니다.

1. **교구별 통과율 표**: 코드 만듦 → 정적 검사 → 실행 오류 없음 → 동작 맞음. 앞 단계가 100%인데 마지막이 낮으면 "블록은 맞는데 안 움직이는" 문제입니다(가장 중요한 숫자는 마지막 칸). 평균 시도·생성 초는 AI 자동 고치기 횟수와 속도입니다.
2. **실패한 사례 표**: 단계와 이유. "동작 다름"이면 어떤 판정이 왜 실패했는지 숫자로 나옵니다(예: `forward: 앞으로 최대 3.1cm (기준 8cm 이상)`).
3. **사례별 결과 표**: 한눈에 O/X.
4. JSON의 `code`를 시뮬레이터에 붙여 넣어 같은 장면(`setup`)에서 직접 확인해 볼 수 있습니다.

실패가 곧 도우미 잘못은 아닙니다. 판정 기준이 너무 빡빡한지 의심되면 먼저 `--selftest`와 `cases.json`의 기준값을 보세요. 사례를 늘릴 때는 맞는 코드와 틀린 코드를 `selftest.json`에도 넣어 판정이 둘을 구분하는지 확인하세요.

## 한계

- 시뮬레이터는 추정 모델입니다(속도·회전·센서 범위). "동작 맞음"은 실물 동작을 보장하지 않습니다.
- 한 번 실행 결과만 봅니다(AI는 같은 문장도 매번 달라질 수 있음). 정확도를 보려면 여러 번 돌려 평균을 보세요.
- 시간은 실제 시계로 기다립니다(전체 약 3~4분). 컴퓨터가 많이 바쁘면 시간 판정이 흔들릴 수 있습니다.
- 로보독 정적 검사는 서버 검사(`checkCode`)가 있을 때만 의미가 있습니다. 시뮬레이터가 지원하지 않는 블록은 실행 로그에 따로 표시됩니다.
- 사례 문장은 예시입니다. 실제 수업 문장으로 바꾸거나 늘리려면 `cases.json`만 고치면 됩니다.
