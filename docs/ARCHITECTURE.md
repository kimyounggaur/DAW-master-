# FlowDAW 아키텍처

## 시스템 경계

FlowDAW는 React UI, Zustand 프로젝트 상태, Web Audio 실시간 엔진, 영속 저장소를 분리한다. UI는 AudioNode를 직접 조작하지 않고 스토어 액션을 호출한다. `src/audio/**`는 React에 의존하지 않고 스토어 변경을 구독해 오디오 그래프와 스케줄을 증분 동기화한다.

```mermaid
flowchart TB
  UI[React UI·Canvas] --> STATE[Zustand Project v3·Transport·History]
  STATE --> SCHED[AudioContext 기준 룩어헤드 스케줄러]
  SCHED --> GRAPH[트랙·send·bus·master 그래프]
  GRAPH --> OUTPUT[실시간 출력]
  STATE --> IDB[IndexedDB 프로젝트·리비전]
  STATE --> FILE[.flowdaw 번들]
  OPFS[OPFS 샘플] --> GRAPH
  OPFS --> FILE
  SCHED --> OFFLINE[OfflineAudioContext·WAV·스템]
```

## 오디오 그래프

일반 트랙의 개념적 구조다. send level과 mute/solo gate를 분리해 pre-fader send 오토메이션이 음소거나 solo를 뚫지 못하게 한다.

```mermaid
flowchart LR
  SRC[악기·샘플·마이크] --> IN[track input]
  IN --> PRE[pre-fader tap]
  PRE --> DEV[디바이스 체인]
  DEV --> GAIN[음량] --> PAN[좌우] --> GATE[mute/solo gate]
  GATE --> DEST[bus 또는 master]
  PRE --> SL[send level] --> SG[send gate] --> BUS[bus input]
  PAN --> PSL[post-fader send level] --> PSG[send gate] --> BUS
  DEST --> MASTER[마스터 체인·soft clipper] --> SPEAKER[출력]
```

트랙·send·디바이스 노드는 ID로 추적하며 트랙 삭제, 장치 교체, 프로젝트 교체 시 연결을 끊고 해제한다. 파라미터 변경은 적어도 5ms 이상 스무딩한다.

## 시간축 SSOT

비트 위치를 `requestAnimationFrame` 누적값으로 계산하지 않는다. 재생 앵커는 `AudioContext.currentTime`, 앵커 비트, BPM으로 구성되고 모든 현재 위치는 그 앵커에서 파생된다.

```mermaid
sequenceDiagram
  participant UI
  participant Transport
  participant Position as Position bus
  participant Ctx as AudioContext
  participant Scheduler
  UI->>Ctx: init/resume (사용자 제스처)
  UI->>Transport: play()
  Transport->>Position: reanchor(ctxTime, beat, bpm)
  loop lookahead tick
    Scheduler->>Ctx: currentTime 읽기
    Scheduler->>Position: ctxTime↔beat 변환
    Scheduler->>Scheduler: [fromBeat, toBeat) 생산자 실행
  end
  UI->>Transport: seek/BPM/loop/stop
  Transport->>Position: 새 앵커·generation
  Position->>Scheduler: 기존 예약 폐기·재동기화
```

BPM 변경은 변경 직전의 실제 비트를 새 앵커에 보존한다. 루프는 raw beat와 표시 beat를 구분하고, 스케줄 키에 generation·loop cycle을 포함해 이중 예약을 막는다.

## 스케줄러와 보이스 수명

스케줄러는 짧은 주기로 미래 구간 `[fromBeat, toBeat)`만 생산자에게 제공한다. 클립, 메트로놈, 오토메이션은 동일한 생산자 계약을 사용한다. 오프라인 바운스도 같은 이벤트 수집·장치 팩토리·오토메이션 예약 경로를 재사용한다.

- 재생·seek·BPM·루프 불연속에서 generation을 올린다.
- 중복 키는 이벤트 ID, generation, loop cycle, 이벤트 시각을 포함한다.
- 정지·일시정지·프로젝트 교체는 active source, MIDI voice, launcher voice를 순서대로 종료한다.
- 슬라이딩 윈도우 GC가 종료된 스케줄 키와 보이스를 제거한다.

## 녹음 경로

```mermaid
flowchart LR
  MIC[getUserMedia] --> MS[MediaStreamAudioSourceNode]
  MS --> AW[AudioWorklet Float32 capture]
  MS -. 기본 꺼짐 .-> MON[모니터 gain]
  AW --> PCM[Float32 chunks] --> WORKER[WAV worker 32f]
  WORKER --> OPFS[OPFS 저장·SHA-256] --> CLIP[오디오 클립]
```

녹음 시작 프레임은 AudioContext 시각으로 미리 arm한다. 자동 보정은 `baseLatency + outputLatency`, 수동 보정은 로컬 설정으로 더한다. 저장 전후로 project ID·load revision·armed track을 재검증해 다른 프로젝트에 느린 결과가 삽입되는 race를 막는다.

## 프로젝트와 저장

`Project.version`은 3이며 로더는 v1→v2→v3을 순차 마이그레이션한다. 손상된 외부 데이터는 가능한 항목만 구조적으로 복구하고 이슈 보고를 UI에 공개한다.

- IndexedDB: 현재 프로젝트, 자동 저장, 리비전 스냅샷
- OPFS: 해시 ID를 사용하는 오디오 샘플과 녹음
- `.flowdaw`: project JSON, 참조 샘플, manifest, 해시를 포함한 압축 번들
- 내보내기·가져오기는 Worker에서 압축하고 취소·진행률을 지원한다.

## 불변 규칙

1. `AudioContext`는 `src/audio/engine.ts`의 싱글턴 하나만 사용한다. `OfflineAudioContext`는 렌더 전용이다.
2. 오디오 엔진과 UI를 분리한다. 오디오 모듈은 React를 import하지 않고 UI는 노드를 직접 조작하지 않는다.
3. 시간의 단일 진실 공급원은 `AudioContext.currentTime`이다. 프레임 누적으로 비트를 계산하지 않는다.
4. 편집은 비파괴적이다. 원본 샘플을 변형하지 않는다.
5. 60fps 값은 React 상태에 넣지 않고 ref·구독·Canvas로 전달한다.
6. 오디오 파라미터는 최소 5ms 이상 스무딩한다.
7. 실시간과 오프라인 렌더는 악기·이펙트·스케줄 구현을 공유한다.
8. 포인터 상호작용은 Pointer Events, pointer capture, `touch-action`을 사용한다.
9. 모델 변경은 project version과 순차 마이그레이션을 함께 추가한다.
10. 다크 테마 토큰을 사용하고 컴포넌트에 색상 리터럴을 넣지 않는다.
11. React 19, strict TypeScript, Vite, Zustand, immer, CSS Modules 스택을 유지한다.
12. 변경 후 `pnpm typecheck`, `pnpm lint`, `pnpm test`를 모두 통과한다. `any`를 사용하지 않고 인덱스 접근을 방어한다.

## 성능·검증

- 타임라인은 배경·콘텐츠·오버레이 3레이어와 파형 Canvas 캐시를 사용한다.
- 미터는 프레임당 배열을 할당하지 않고 고정 버퍼와 구독을 사용한다.
- 드래그 중 저장·직렬화를 지연하고 한 상호작용을 하나의 히스토리로 묶는다.
- 오디오 테스트는 가짜 `AudioContext`·결정론적 시계·고정 란덤을 사용한다.
- 브라우저 검증은 375/767/768/1279/1280px 경계, 가로 오버플로, 키보드 흐름, WCAG A/AA를 포함한다.
