# FlowDAW

FlowDAW는 브라우저에서 작곡·편집·녹음·믹싱·내보내기까지 수행하는 반응형 Web DAW입니다. 한국 음악교육 현장에서 데스크톱, 태블릿, 모바일을 오가며 사용하는 흐름을 우선합니다. 프로젝트와 참조 샘플은 하나의 `.flowdaw` 파일로 옮길 수 있습니다.

![FlowDAW 전체 화면](docs/images/flowdaw-overview.png)

## 주요 기능

- 타임라인·클립 런처·믹서를 오가는 편집 흐름
- MIDI, 패턴, 오디오 클립의 비파괴 편집과 클립 다중 선택
- 피아노 롤, 스텝 시퀀서, 스냅, 퀀타이즈, 스윙
- EQ, 압축, 지연, 잔향, 리미터와 send/bus/master 라우팅
- AudioWorklet Float32 녹음, 카운트인, 지연 보정, 입력 모니터링
- Web MIDI 입력, 채널 필터, 벨로시티 커브, A–L 컴퓨터 건반
- 음량·좌우·send·디바이스 파라미터 오토메이션과 오프라인 렌더 동일성
- 선택 구간·루프·전체·스템 WAV 내보내기, 16/24-bit·32-bit float, 디더링, 정규화
- 자동 저장, 리비전 복구, 누락 샘플 재연결, `.flowdaw` 공유
- 375px부터의 3단계 반응형 레이아웃, 터치 제스처, 키보드·스크린리더 편집

## 빠른 시작

필요 환경은 Node.js 20 이상과 pnpm입니다.

```bash
pnpm install
pnpm dev
```

개발 서버가 알려 준 로컬 URL을 Chrome 또는 Edge에서 엽니다. 마이크, MIDI, 파일 기능은 보안 컨텍스트(`localhost` 또는 HTTPS)에서만 완전히 작동합니다.

```bash
pnpm verify  # TypeScript + ESLint + Vitest
pnpm build   # 프로덕션 빌드
```

## 아키텍처

```mermaid
flowchart LR
  UI[React UI] --> STORE[Zustand 프로젝트·히스토리 스토어]
  STORE --> SCHED[AudioContext 시간축 스케줄러]
  SCHED --> GRAPH[트랙 그래프·send·bus·master]
  STORE --> SAVE[IndexedDB·OPFS·.flowdaw]
  SCHED --> OFFLINE[OfflineAudioContext]
  GRAPH --> OUT[실시간 출력]
  OFFLINE --> WAV[WAV·스템 ZIP]
```

세부 설계와 시간축·오디오 그래프 수명 규칙은 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)에 있습니다.

## 반응형 작업 화면

| 폭           | 모드     | 구성                                                   |
| ------------ | -------- | ------------------------------------------------------ |
| `≤767px`     | compact  | 런처 기본 단일 화면, 하단 탐색, 브라우저·인스펙터 시트 |
| `768–1279px` | medium   | 52px 도구 레일, 오버레이 패널, 하단 편집기             |
| `≥1280px`    | expanded | 좌·우·하단 패널과 키보드/포인터 리사이저               |

## 브라우저 지원

| 기능               | Chromium(Chrome/Edge)         | Firefox           | Safari/iOS Safari            |
| ------------------ | ----------------------------- | ----------------- | ---------------------------- |
| 재생·편집·믹싱·WAV | 지원                          | 지원              | 지원, 첫 제스처 필요         |
| `.flowdaw` 저장    | File System Access + 다운로드 | 다운로드          | 다운로드/공유 시트           |
| 오디오 녹음        | AudioWorklet·OPFS 지원 시     | 역량 감지 후 표시 | 역량 감지 후 표시            |
| Web MIDI           | 지원                          | 역량 감지         | 미지원 안내, A–L 건반은 지원 |

앱은 브라우저 이름 대신 실제 API 역량을 감지합니다. 지원하지 않는 기능은 이유를 표시하고, 파일 저장·공유는 다운로드로 폴백합니다.

## 단축키

| 키                               | 동작                                                    |
| -------------------------------- | ------------------------------------------------------- |
| `Space` / `Shift+Space`          | 재생·일시정지 / 처음부터 재생                           |
| `Enter`                          | 재생헤드를 처음으로                                     |
| `Ctrl/Cmd+Z`, `Ctrl/Cmd+Shift+Z` | 실행 취소 / 다시 실행                                   |
| `Ctrl/Cmd+C/X/V/D/A`             | 복사 / 잘라내기 / 붙여넣기 / 복제 / 현재 트랙 전체 선택 |
| `Delete` / `Backspace`           | 선택 클립 또는 노트 삭제                                |
| `E` / `L`                        | 재생헤드에서 분할 / 선택 구간을 루프로                  |
| `← →`, `Shift+← →`, `↑ ↓`        | 스냅 이동 / 10칸 이동 / 트랙 이동                       |
| `1` / `2` / `3`                  | 스냅을 마디 / 박 / 1/16로                               |
| `?`                              | 단축키 도움말                                           |
| `A–L`                            | 컴퓨터 MIDI 건반(활성화 시)                             |

## 프로젝트 구조

```text
src/audio/       오디오 엔진, 스케줄러, 녹음, MIDI, 렌더
src/model/       버전된 프로젝트 스키마와 마이그레이션
src/state/       Zustand 스토어와 히스토리
src/storage/     IndexedDB, OPFS, `.flowdaw` 번들
src/ui/          React 화면, Canvas, 반응형·접근성 UI
src/workers/     WAV, IR, 프로젝트 번들 워커
tests/unit/      오디오·모델 결정론적 테스트
tests/dom/       happy-dom 기반 UI·통합 테스트
```

## 기여 가이드

1. 변경 전에 관련 테스트를 추가하고, 오디오 시계와 란덤을 가짜 시계로 고정합니다.
2. `src/audio/**`에서 React를 import하지 않고, 새 `AudioContext`를 만들지 않습니다.
3. 프로젝트 타입을 바꾸면 버전을 올리고 순차 마이그레이션과 손상 복구 테스트를 함께 추가합니다.
4. 높은 빈도의 포인터·재생 위치·미터 값을 React state에 넣지 않습니다.
5. 포인터 상호작용은 Pointer Events·pointer capture·`touch-action`을 함께 사용합니다.
6. 변경 파일만 Prettier로 확인하고 `pnpm verify && pnpm build`를 통과합니다.

변경 이력은 [CHANGELOG.md](CHANGELOG.md)를 참고하세요.
