# Changelog

주요 변경을 단계별로 기록합니다.

## Unreleased

### Phase 10 — 녹음·MIDI·오토메이션·코드 위생

- AudioWorklet Float32 녹음, 1–2마디 카운트인, 자동·수동 지연 보정
- Web MIDI 장치·채널·벨로시티 설정과 A–L 컴퓨터 건반
- Project v3 오토메이션, 실시간·오프라인 공유 스케줄러, 편집 레인
- `.flowdaw` Web Share와 파일 다운로드 폴백
- 타입 안전 i18n, 동적 `<html lang>`, 빈 폴더·죽은 코드 정리
- README, 아키텍처, 브라우저·단축키·기여 문서화

## Phase 9 — 반응형·터치·접근성

- compact/medium/expanded 3단계 레이아웃과 영속 패널 크기
- 스크롤·핀치·길게 누르기·더블탭 터치 제스처
- 타임라인·피아노 롤 병렬 DOM, 한국어 ARIA, 키보드 편집, 색 외 상태 표시
- 모바일 오디오 첫 제스처, iOS 오디오 세션·백그라운드 정책
- reduced-motion 재생헤드 제한과 WCAG AA 대비 토큰

## Phase 8 — 프로젝트 이식성

- Project v2 스키마와 순차·손상 복구 마이그레이션
- Worker 기반 `.flowdaw` 압축 번들과 샘플 해시 검증
- File System Access·다운로드 폴백, 최근 프로젝트, 전역 드롭
- 자동 저장·리비전 복구·비정상 세션 표시와 누락 샘플 재연결

## Phase 7 — 내보내기 신뢰성

- 실시간 엔진과 이벤트·장치 팩토리를 공유하는 OfflineAudioContext 바운스
- 전체·루프·선택 구간, 포스트·리버브 테일, 메트로놈·런처 포함
- 16/24-bit·32-bit float WAV Worker, 디더링, 정규화, true peak, 스템 ZIP

## Phase 6 — 편집 UX

- Pointer Events 기반 클립 드래그·복제·리사이즈·마케·드롭
- 클립보드, 단축키, 히스토리 그룹, 재생 트랜스포트 의미 정리
- 피아노 롤 노트·벨로시티·퀀타이즈 편집과 통합 드롭

## Phase 5 — 렌더링 성능

- 3레이어 타임라인 Canvas, 파형 캐시, 고빈도 값의 React 이탈
- 리버브 IR 캐시, 고정 미터 버퍼, 증분 디바이스 동기화
- 드래그 중 저장·직렬화 제거와 성능 측정 장치

## Phase 4 — 믹서 라우팅

- send, bus, master, solo 규칙과 스무딩된 증분 동기화
- bypass 크로스페이드와 트랙·디바이스 노드 수명 관리

## Phase 3 — 오디오 클립 정확성

- 샘플 오프셋·트림·피치·페이드를 반영한 sample-accurate 재생
- 소스 추적 키, 정적 import, 클립 프리페치

## Phase 2 — 스케줄러·보이스 수명

- playback generation, 중복 예약 방지, 슬라이딩 윈도우 GC
- 정지 파이프라인과 synth·launcher 보이스 정리

## Phase 1 — 시간축 단일화

- `AudioContext.currentTime` 앵커 모델과 beat↔context-time SSOT
- 루프, BPM 변경, 백그라운드 복귀 재동기화

## Phase 0 — 안전망

- 결정론적 시계·가짜 오디오 컨텍스트·회귀 테스트
- TypeScript, ESLint, Vitest 검증 게이트
