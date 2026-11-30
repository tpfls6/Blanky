# Blanky 플랫폼·위젯·커스텀 페이지 설계 (분석 단계)

- 작성일: 2026-11-27
- 범위: 코드베이스 전수 분석, 목표 아키텍처, 위젯 시스템·커스텀 페이지 설계, 단계별 구현 계획
- 이번 단계 제약: 코드·DB 수정 없음. 분석 기준은 `main`(be1ff45) 작업 트리이며, 아직 커밋되지 않은 다른 세션의 변경(Store, Themes, Reading 등)은 읽기만 했다.
- 근거: 실제 코드, 마이그레이션, 테스트. 확인되지 않은 내용은 **(추정)**으로 표시했다.
- 기준 테스트: `npm test` 562개 전부 통과(2026-11-27).

---

## 1. 현재 아키텍처

### 1.1 플랫폼과 빌드

| 플랫폼 | 실제 구현 | 근거 |
|---|---|---|
| Web / PWA | React 19 + Vite 8 + Tailwind 4. Vercel이 `main`을 자동 배포한다. 서비스 워커는 커스텀 Vite 플러그인이 만든다. | `vite.config.ts` `serviceWorker()`, `src/pwa/serviceWorker.js`, `public/manifest.webmanifest` |
| Desktop | **별도 셸(Electron/Tauri)이 없다.** 데스크톱은 같은 웹 앱의 `lg` 이상 레이아웃(Sidebar)이다. | `AppLayout.tsx:31-39` |
| Android | Capacitor 8 기본 셸이다. `MainActivity extends BridgeActivity {}` 한 줄뿐이고, 플러그인·딥링크 intent-filter·AppWidgetProvider가 없으며 권한은 INTERNET 하나다. | `android/app/src/main/...`, `capacitor.plugins.json = []` |
| 공용 패키지 | `packages/{api,parse,scheduling,types,utils}`. Vite alias로 연결되지만 `scheduling`은 alias가 없어 상대경로로 import한다. | `vite.config.ts` alias, `ExistingTaskPlanner.tsx:4-6` |
| 백엔드 | Supabase: Postgres + RLS, Edge Functions 10개, Storage 버킷(테마 3개) | `supabase/migrations` 34개 |

**플랫폼 분기 현황**
- 폼팩터는 `PHONE_QUERY = (max-width: 1023px)` 하나로만 나눈다. 태블릿은 폰 레이아웃을 쓴다(`useMediaQuery.ts:18`). 사용처는 20여 곳이다. 예외로 `IconPicker`만 639px을 하드코딩한다.
- 네이티브 분기는 `register.ts:33` `Capacitor.isNativePlatform()` 한 곳뿐이다(서비스 워커를 등록하지 않음).
- 모바일 전용 컴포넌트가 따로 있다: `MobileCalendarHome`, `MobileDraftPage`, `MobileSchedulePager`, `MobileCalendarBar`, `MobileNavSection`. 폰의 일정 화면은 레이아웃 그리드를 무시하고 고정된 화면을 렌더한다(`SchedulePage.tsx:465-483`).
- 결론: 플랫폼 분기가 아직 적다. 지금이 어댑터 계층을 들이기에 비용이 가장 낮은 시점이다.

### 1.2 인증
- Supabase 클라이언트는 기본 옵션으로 생성된다(localStorage에 세션 저장, URL에서 세션 감지) (`packages/api/src/supabase.ts:18-24`). 주석에 예전 Expo 흔적이 남아 있다.
- Google OAuth 리디렉트 주소는 `${window.location.origin}/`이다. **Android 앱에서는 Google 로그인과 캘린더 연결이 되지 않는다.** WebView가 OAuth를 막고, 딥링크도 없기 때문이다(`docs/mobile-pwa.md:120-121`).
- Supabase가 설정되지 않은 경우를 위한 `LocalSessionProvider`(로컬 계정) 경로가 있다(`session.tsx:34-38`).

### 1.3 저장과 동기화

| 데이터 | 저장 위치 | 동기화 방식 | 문제 |
|---|---|---|---|
| 일정·할 일 | `schedules` | `workQueue`로 서버에 먼저 저장한 뒤 화면을 갱신한다. Realtime 구독, 재연결 시 전체 다시 불러오기 | 오프라인에서는 쓸 수 없다 |
| 일기 | `custom_records` (marker `blanky:system:diary:v1`) | `diaryQueue`로 서버에 먼저 저장 | — |
| 독서 | `books`, `user_books`, `reading_*` | repository | — |
| 카테고리·레코드·사용자 페이지 | 해당 테이블 | `services/mirror.ts`: 로컬에 먼저 쓰고 서버 전송은 결과를 기다리지 않는다. **실패는 `.catch(() => undefined)`로 버리고 재시도하지 않는다** | 조용한 데이터 불일치 |
| **기본 메모** | **localStorage(`blanky.library.<uid>`)만** | 없음 | **기기 간 동기화가 안 된다. 브라우저 데이터를 지우면 사라진다** |
| **내장 페이지 레이아웃(`pageLayouts`, `pageGaps`)** | localStorage만 | 없음 | 기기마다 따로 저장된다 |
| 설정 | `user_preferences`(정해진 컬럼) + localStorage | 일부만 | — |
| 테마·템플릿 패키지 | IndexedDB(`blanky-theme-packages`, `blanky-template-packages`) + 테마는 Storage | 템플릿 패키지는 로컬에만 | — |
| 플래너 초안 | sessionStorage | — | 페이지 위젯이 이 값에 의존한다 |

- `state/library.tsx`(1595줄, 78KB)가 거의 모든 도메인 상태를 컨텍스트 하나에 담고, localStorage에 통째로 저장한다. **아무 값이나 바뀌어도 `useLibrary()`를 쓰는 모든 컴포넌트가 다시 렌더된다.** 위젯이 많은 페이지에서 성능 문제가 될 수 있다.
- 오프라인 쓰기 대기열(outbox)이 없다.

### 1.4 블록·페이지·템플릿 현황 (커스텀 페이지의 기반)

**서로 겹치는 블록 시스템이 4개 있다.**

| 시스템 | 위치 | 용도 | 위치·크기 모델 |
|---|---|---|---|
| Builder `BuilderBlock` | `features/builder` | 사용자 페이지(`/pages/:id`). 텍스트 계열 13종, columns, `widget-*` 8종, collection | 문서 트리. columns는 % 너비. `span` 필드는 있지만 사용되지 않는다 |
| Pages `PageBlock` | `features/pages/layout.ts` | 내장 4화면(schedule/diary/reading/memo)의 레이아웃 | `lg:grid-cols-3` + `span 1-3`. 폰에서는 무시된다 |
| Records `Block` | `features/records` | 사용자 정의 레코드 타입의 입력 폼(23종) | full/half |
| 패키지 snapshot | `marketplace/schema.ts`, `.blankytpl` | BuilderBlock 트리 + 컬렉션 + 샘플 | — |

**확인된 사실**
- **편집 모드에 들어갈 수 없다.** 앱 안의 `<PageBuilder>` 호출은 모두 `editing={false}`다(`UserPage.tsx:114`, `PackageControls`, `TemplateStore`, `TemplateThumbnail`).
- `duplicateUserPage`, `moveUserPage`, `reorderUserPages`, `savePageTemplate`, `addPageFromTemplate`는 정의만 되어 있고 UI에서 호출하는 곳이 없다. `BUILTIN_TEMPLATES`는 테스트에서만 쓴다.
- 위젯은 **type만 저장하고 인스턴스별 설정이 없다.** 데이터 범위가 고정되어 있다(예: 최대 8개).
- `features/workspace/Sources.tsx`는 import되지 않는 죽은 코드다(`widgets.tsx`와 중복).
- 드래그는 직접 만든 pointer 이벤트 `Sortable`로 처리하고, 같은 레벨의 리스트 순서 바꾸기만 된다. DnD 라이브러리는 없다.
- `coerceBlock`은 **알 수 없는 블록 타입과 props를 조용히 버린다**(`schema.ts:141-161`). 구버전 클라이언트가 신버전 페이지를 열고 저장하면 데이터가 사라진다. `SCHEMA_VERSION = 1`은 기본값으로만 쓰이고 마이그레이션에는 쓰이지 않는다.
- 삭제한 페이지는 휴지통으로 가고 복원할 수 있다. 페이지, 레코드 타입, 레코드, 내비게이션이 함께 처리된다.

### 1.5 테마·템플릿 패키지·스토어
- 테마: `ThemeConfig`를 `--blanky-<group>-<key>` CSS 변수와 레거시 별칭으로 바꿔 래퍼 div에 inline으로 적용한다. 패키지 CSS는 `[data-theme-slot=…]` 선택자만 쓸 수 있고, 슬롯 36개가 allow-list로 정해져 있다. 검증은 엄격하다(`formatVersion`은 1만 허용, SVG/CSS 새니타이즈, ZIP 폭탄 방어, 크기 제한).
- `.blankytpl`: `formatVersion 1`, `kind: blanky.template-package`, `pageType`, snapshot(`version: 1`, `blocks`, `collections`, `samples`, `guide`). **테마는 참조하지 않는다.** 검증이 느슨해 알 수 없는 블록을 버린다. 설치한 패키지는 IndexedDB에만 저장한다.
- 스토어: `template_listings`, `template_versions`, `template_installs`, `template_favorites`, `template_reports`가 있고, 심사 흐름은 `pending_review` → admin 승인이다. 공식 템플릿은 4종(영화, 공부, 가계부, 여행)이다.
- **유료화 관련 공백**
  - 템플릿 리스팅에 가격 필드가 없다.
  - `install_template` RPC가 **클라이언트가 보낸 payload를 검증 없이 그대로 쓴다.** 저장된 버전 snapshot과 같은지 비교하지 않는다.
  - 서명, 저자 인증, 업데이트, 버전 고정 기능이 없다.
  - 테마에는 `pricing_type`/`price`가 있지만 결제 RPC가 없다. 유료 테마 에셋은 RLS로 보호되지 않을 수 있다 **(추정)**.
  - `publish_template`이 만드는 snapshot에서 `pageType`/`fieldLabels`가 빠진다 **(추정: diary/reading/memo 템플릿을 게시하면 페이지 타입이 사라질 수 있다)**.

### 1.6 기술 부채 요약

| 항목 | 내용 | 영향 |
|---|---|---|
| 거대 파일 | `library.tsx` 1595줄, `SchedulePage` 1150줄, `ReadingPage` 83KB(300자 넘는 줄 44개), `index.css` 1621줄 | 변경 위험이 크고 리뷰가 어렵다 |
| 압축된 코드 스타일 | `App.tsx`, `vite.config.ts`, `ReadingPage`, `HomePage` 등에 한 줄로 몰아 쓴 코드가 있다 | 가독성이 떨어진다 |
| 레거시 | `legacyLibrary.ts`, `legacyNotes.ts`, 빈 폴더(`pages/Journal`, `Project`, `Workspace`), Expo 주석, 테스트가 `../../../src` import | 정리 대상 |
| 번들 | dist 3.5MB. MemoPage 433KB(tiptap), SchedulePage 229KB, supabase 214KB, react 219KB | 위젯을 늘릴 때 lazy 분리가 반드시 필요하다 |
| 테스트 | 단위 테스트는 `node --test` 562개. 브라우저 테스트는 raw CDP + Playwright가 캐시한 Chrome(Windows 경로 하드코딩). SQL 테스트는 pgTAP 14개. **CI가 없다** | 회귀를 막을 장치가 수동 실행뿐이다 |
| 오래된 테스트 | `scripts/workspace-builder-test.mjs`가 지금은 없는 UI 문구를 사용한다 **(추정)** | 재정비가 필요하다 |

### 1.7 문제점 우선순위
1. **데이터 손실·불일치 위험(높음)**: 메모와 내장 레이아웃이 로컬에만 있고, mirror는 실패해도 재시도하지 않는다. 구버전 클라이언트는 알 수 없는 블록을 지운 채 저장한다.
2. **Android 기능 공백(높음)**: OAuth, 딥링크, 네이티브 플러그인이 모두 없다.
3. **블록 시스템 4중화(중간)**: 위젯 시스템을 추가하면 5번째가 생길 위험이 있다.
4. **스토어 보안(중간)**: 설치 payload를 신뢰하고, 서버 snapshot과 클라이언트 snapshot이 불일치한다.
5. **성능(중간)**: 단일 컨텍스트가 매번 전체를 다시 렌더하고, 번들이 크다.

---

## 2. 목표 아키텍처

### 2.1 원칙
- 프레임워크는 바꾸지 않는다(React/Vite/Capacitor/Supabase 유지). 데스크톱 네이티브 셸은 만들지 않고, 설치형 PWA를 데스크톱 앱으로 쓴다. Tauri는 수요가 확인되면 다시 검토한다.
- **블록 시스템을 새로 만들지 않는다.** 기존 `BuilderBlock`과 `PageBlock`을 하나의 Widget Registry로 수렴시킨다. Records `Block`은 폼 스키마라는 별도 관심사이므로 유지한다(템플릿 가이드 `:437`의 방침과 같다).
- 스키마를 바꿀 때는 항상 **앞으로의 호환성 가드를 먼저 배포**하고, 클라이언트가 충분히 갱신된 뒤에 실제 스키마를 바꾼다. PWA와 APK는 구버전이 오래 살아남는다.

### 2.2 계층 구조

```
src/ (React UI)
 ├─ app shell / routes / pages          ← 화면
 ├─ widgets/                            ← 위젯 UI 구현(lazy)
 ├─ features/board/                     ← 보드 편집기(DnD, 리사이즈, 설정 패널)
 └─ platform/                           ← 플랫폼 어댑터 (web | pwa | android)
packages/
 ├─ types       ← 도메인 타입 + WidgetDefinition/PageDoc 타입
 ├─ core (신규, 순수 TS) ← widget registry 메타데이터, config 스키마 검증,
 │                         레이아웃 엔진(배치/충돌/압축/파생), 페이지 마이그레이션,
 │                         도메인 selector(오늘 일정, 마감 임박 …)
 ├─ api         ← Supabase repository + outbox(신규)
 ├─ parse / scheduling / utils (기존)
```

- `packages/core`에는 React와 DOM이 없다. 따라서 `node --test`로 바로 테스트할 수 있고, Android 위젯 데이터 직렬화도 같은 selector를 쓸 수 있다.
- 기존 `utils`와 `types`에서 순수 로직만 옮긴다. 파일 이동은 기능 단위로 조금씩 진행한다.

### 2.3 플랫폼 어댑터

```ts
// src/platform/types.ts
export interface PlatformAdapter {
  kind: 'web' | 'pwa' | 'android'
  formFactor(): 'phone' | 'tablet' | 'desktop'        // PHONE_QUERY 대체(태블릿 구간 추가 가능)
  authRedirectUrl(): string                            // web: origin, android: com.blanky.app://auth
  openExternal(url: string): Promise<void>             // android: Custom Tabs
  onDeepLink(handler: (url: string) => void): () => void
  kv: { get(k: string): Promise<string | null>; set(k: string, v: string): Promise<void> }
  homeWidgets?: {                                      // android 전용
    publish(snapshot: HomeWidgetSnapshot): Promise<void>
    onAction(handler: (a: HomeWidgetAction) => void): () => void
  }
}
```
- 웹 구현은 지금 동작을 그대로 감싼다. Android 구현에는 `@capacitor/app`(딥링크)과 `@capacitor/browser`(OAuth)를 추가하고, 홈 위젯용 커스텀 플러그인을 하나 만든다.
- 앱 용량 영향: 공식 플러그인 2개와 작은 커스텀 플러그인 1개라 APK 증가폭이 작다 **(추정)**.

### 2.4 동기화 코어 (outbox)
- `mirror.ts`의 fire-and-forget 전송을 **영속 outbox**로 바꾼다. outbox는 IndexedDB에 `{id, table, op, payload, updatedAt, attempts}`를 저장하고, 백오프 재시도(1/2/5/15/30분, `useCalendarAutoSync`와 같은 정책)와 `online` 이벤트 시 비우기를 지원한다.
- 충돌 해결은 지금처럼 `updatedAt` 기준 last-write-wins를 유지한다. 페이지 문서는 `revision` 정수를 추가해 낙관적 동시성으로 처리하고, 충돌하면 로컬 사본을 "충돌 사본"으로 남긴다.
- 메모와 내장 레이아웃을 서버 테이블로 옮긴다. 기존 localStorage 데이터는 처음 불러올 때 서버로 업로드한다(일기에서 이미 쓴 패턴을 재사용).
- `library.tsx`에 selector 구독(`useLibrarySelector(fn)`, `useSyncExternalStore` 기반)을 추가해 위젯이 필요한 조각만 구독하게 한다. 기존 `useLibrary()`는 그대로 둔다.

### 2.5 데이터 구조

#### 페이지 문서 (`user_pages` 확장)

```ts
type PageMode = 'document' | 'board'           // document = 기존 PageBuilder 흐름

interface PageDocV2 {
  schemaVersion: 2
  mode: PageMode
  blocks: BuilderBlock[]                        // document 모드 본문 (기존 그대로)
  widgets: Record<string, WidgetInstance>       // board 모드 위젯 인스턴스
  layouts: {
    desktop?: GridItem[]                        // 12열
    mobile?: GridItem[]                         // 4열 (없으면 desktop에서 파생)
  }
  layoutMeta: { gap: 8|12|16|24|32; rowHeight: number; background?: StyleRef }
  revision: number
}

interface WidgetInstance {
  id: string
  type: string                                   // 'tasks.list', 'deco.sticker' …
  version: number                                // 해당 위젯 config 스키마 버전
  config: Record<string, unknown>                // 스키마로 검증
  style?: WidgetStyle
}

interface GridItem { id: string; x: number; y: number; w: number; h: number; hidden?: boolean }

interface WidgetStyle {                          // 원시 CSS 금지, 테마 토큰만 참조
  surface?: 'card' | 'plain' | 'tinted' | 'outline'
  accent?: 'primary' | 'secondary' | 'category' | `cat:${string}`
  radius?: 'theme' | 'none' | 'lg'
  padding?: 'sm' | 'md' | 'lg'
  showTitle?: boolean
  title?: string
}
```

**DB 변경안 (다음 단계에서 마이그레이션, 이번에는 미적용)**
- `user_pages`에 `mode text default 'document'`, `widgets jsonb default '{}'`, `layouts jsonb default '{}'`, `layout_meta jsonb default '{}'`, `revision int default 0`을 추가한다. `schema_version`은 v2 저장 시 2가 된다. 기존 행은 v1로 유지한다(무변경 호환).
- `memos` 테이블을 새로 만든다(owner RLS). 또는 일기처럼 `custom_records`의 시스템 marker로 저장하는 방법도 있다. **추천은 custom_records 재사용이다.** 이미 정해진 패턴이고 마이그레이션이 적다.
- 내장 페이지 레이아웃은 `user_preferences.page_layouts jsonb`나 `user_pages`의 시스템 행(`kind='system'`)으로 저장한다. **추천은 user_pages 시스템 행이다.** 그러면 커스텀 페이지와 같은 편집기를 쓸 수 있다.

#### 버전 호환 규칙
- 클라이언트에 `SUPPORTED_PAGE_SCHEMA = n`을 둔다. `schemaVersion > n`이면 **읽기 전용**으로 열고 "앱 업데이트 필요" 배너를 띄우며, 저장을 막는다.
- 알 수 없는 블록이나 위젯은 버리지 않는다. `UnsupportedWidget` 자리표시자로 렌더하고 원본 JSON을 보존한다. `coerceBlock`의 동작을 바꿔야 하며, 기존 테스트 "unknown block dropped"는 **템플릿 import 경로에만** 유지한다.
- 위젯 config는 `definition.migrate(config, fromVersion)`로 올린다. 다운그레이드는 하지 않는다.

---

## 3. 위젯 시스템 설계

### 3.1 Widget Registry 인터페이스

```ts
// packages/core/widgets/types.ts (순수 메타데이터)
interface WidgetMeta<C = Record<string, unknown>> {
  type: string                                  // 'domain.name'
  version: number
  category: 'schedule' | 'task' | 'diary' | 'reading' | 'memo' | 'stats' | 'record' | 'deco' | 'system'
  titleKey: string; descriptionKey: string; icon: string   // i18n 키, lucide 아이콘명
  sizes: {
    desktop: { min: Size; max: Size; default: Size }        // 12열 기준
    mobile:  { min: Size; max: Size; default: Size }        // 4열 기준
    presets?: Array<'S' | 'M' | 'L' | 'XL'>                 // 모바일 편집용 단순 프리셋
  }
  config: ConfigField[]                          // 선언형 → 설정 패널 자동 생성 + 검증
  defaults: C
  migrate?: (old: unknown, from: number) => C
  data: DataBinding                              // 사용하는 도메인과 권한
  singleton?: boolean                            // 페이지당 1개 (quick-input 등)
  pageScope?: PageId[]                           // system 위젯: 특정 내장 페이지 전용
  native?: { android?: HomeWidgetKind }          // 홈 화면 위젯으로도 쓸 수 있으면
  tier?: 'free' | 'premium'                      // 스토어 확장 대비
}

type ConfigField =
  | { key: string; kind: 'number'; min: number; max: number; step?: number; labelKey: string }
  | { key: string; kind: 'select'; options: string[]; labelKey: string }
  | { key: string; kind: 'multiSelect'; source: 'categories' | 'calendars' | 'shelves' | 'recordTypes'; labelKey: string }
  | { key: string; kind: 'toggle' | 'text' | 'date' | 'color' | 'image' | 'recordType'; labelKey: string }
  | { key: string; kind: 'dateRange'; presets: Array<'today' | 'week' | 'month' | 'custom'>; labelKey: string }

type DataBinding = {
  domains: Array<'items' | 'memos' | 'diaries' | 'books' | 'logs' | 'activities' | 'categories' | 'records' | 'calendars' | 'planner'>
  writes?: boolean                               // 체크 토글·빠른 입력 등
}
```

```ts
// src/widgets/registry.ts (UI 바인딩)
interface WidgetDefinition<C> extends WidgetMeta<C> {
  load: () => Promise<{ default: ComponentType<WidgetProps<C>> }>   // React.lazy, 위젯별 청크
  select?: (lib: LibrarySnapshot, config: C, now: Date) => unknown  // packages/core selector
}
interface WidgetProps<C> {
  instance: WidgetInstance; config: C; data: unknown
  size: { w: number; h: number; breakpoint: 'desktop' | 'mobile' }
  editing: boolean; onConfig(patch: Partial<C>): void
}
```

- **데이터 연결**: 위젯은 `useLibrary()` 전체가 아니라 `useLibrarySelector(def.select)`로 필요한 조각만 받는다. selector는 `packages/core`에 순수 함수로 두어 단위 테스트한다.
- **크기**: 그리드 단위다(desktop 12열 × rowHeight 기본 72px, mobile 4열). 위젯은 `size`를 받아 S/M/L 변형을 스스로 고른다(예: 캘린더는 S에서 주간 스트립, L에서 월간).
- **위치**: `GridItem`의 x/y/w/h. 레이아웃 엔진(`packages/core/layout`)은 순수 함수다.
  - `place(items, item)`: 충돌하면 아래로 밀고 위로 압축한다(vertical compaction).
  - `deriveMobile(desktop)`: y, x 순서로 정렬해 1열로 쌓고 너비를 4로 맞춘다. 모바일 레이아웃이 없을 때 쓴다.
  - `clamp(item, meta.sizes)`
- **스타일**: `WidgetStyle`은 테마 CSS 변수만 참조한다. 위젯 루트에 `data-theme-slot="widget"`과 `data-widget-type`을 붙여 테마 패키지 CSS가 꾸밀 수 있게 한다. 이 슬롯을 테마 allow-list에 추가하는 것은 하위 호환이다. 다만 새 슬롯을 쓰는 테마를 구버전 클라이언트가 import하면 거부되므로 테마 쪽 `minAppVersion` 안내가 필요하다.
- **반응형**: 레이아웃 데이터는 breakpoint를 기준으로 고른다(`formFactor()`: phone은 mobile, desktop은 desktop. tablet은 현재 정책대로 mobile이며 나중에 8열로 분리할 수 있다). 위젯 내부 반응형은 CSS container query(`@container`)로 처리한다. 뷰포트가 아니라 위젯 크기에 반응한다.
- **오류 격리**: 위젯마다 ErrorBoundary와 Suspense skeleton을 두어 위젯 하나가 깨져도 페이지 전체가 깨지지 않게 한다.
- **성능**:
  - 위젯별 lazy 청크로 나눈다. tiptap이나 차트처럼 무거운 위젯은 화면에 보일 때만 로드한다(IntersectionObserver).
  - 페이지당 위젯 수에 상한을 둔다(권장 40개). 기존 템플릿 블록 상한 80개와 맞춘다.
  - 위젯을 `React.memo`로 감싸고, selector 결과는 얕은 비교로 판단한다.

### 3.2 기존 자산 수렴
| 기존 | 레지스트리 이전 |
|---|---|
| builder `widget-today/tasks/calendar/memos/diary/reading/activity/planner` | 같은 type alias로 등록한다. config 기본값은 기존 고정값과 같다(예: max 8) |
| pages `CORE_TYPES`(date-header, quick-input, timeline, task-list, calendar, unscheduled, completed, category-summary) | `system` 카테고리 위젯이 된다. `pageScope: ['schedule']`, required 속성은 유지한다 |
| collection 블록 + 6개 뷰 + notebook | `record.collection` 위젯으로 감싸고 내부는 기존 `CollectionBlock`을 재사용한다 |
| `Sources.tsx` | 삭제 대상(죽은 코드) |
| 플래너 위젯의 sessionStorage 의존 | `planner_drafts` 서버 데이터로 바꾼다 |

### 3.3 위젯 기획 (46종)

크기 표기는 desktop 기본 w×h / mobile 기본 w×h다. **MVP** = 1차 출시 대상이고, ★ = 기존 구현을 재사용한다.

**일정 (8)**
| # | type | 이름 | 데이터 / 설정 | 크기 | 단계 |
|---|---|---|---|---|---|
| 1 | schedule.today ★ | 오늘 일정 | items(event) / 캘린더 선택, 최대 개수 | 4×3 / 4×3 | MVP |
| 2 | schedule.week | 주간 스트립 | items / 시작 요일, 주말 표시 | 6×2 / 4×2 | MVP |
| 3 | schedule.month ★ | 월간 캘린더 | items + 공휴일 / 캘린더 필터 | 6×5 / 4×5 | MVP |
| 4 | schedule.upcoming | 다가오는 일정 | items / 기간(7·14·30일) | 4×3 / 4×3 | 2차 |
| 5 | schedule.dday | D-day 카운트다운 | 특정 일정 또는 직접 입력 날짜 | 2×2 / 2×2 | MVP |
| 6 | schedule.timeline ★ | 오늘 타임라인 | items / 시작·끝 시간 | 4×6 / 4×6 | 2차 |
| 7 | schedule.shared | 공유 캘린더 | calendars, items / 캘린더 지정 | 4×3 / 4×3 | 2차 |
| 8 | schedule.holidays | 공휴일·기념일 | holidays 캐시 | 3×2 / 2×2 | 3차 |

**할 일 (8)**
| 9 | task.list ★ | 할 일 목록 | items(task) / 카테고리, 정렬, 완료 숨김 | 4×4 / 4×4 | MVP |
| 10 | task.today | 오늘 할 일 | items / — | 4×3 / 4×3 | MVP |
| 11 | task.deadline | 마감 임박 | items(deadline) / 기간 | 4×3 / 4×3 | MVP |
| 12 | task.priority | 우선순위 매트릭스 | items(priority) | 6×4 / 4×4 | 2차 |
| 13 | task.habit | 반복 습관 체크 | 반복 task series / 시리즈 선택 | 4×2 / 4×2 | 2차 |
| 14 | task.unscheduled ★ | 미배정 할 일 | items | 4×3 / 4×3 | 2차 |
| 15 | task.completed ★ | 완료 기록 | items(done) / 기간 | 4×3 / 4×3 | 2차 |
| 16 | task.quickAdd ★ | 빠른 추가(자연어) | parse + AI / 기본 카테고리 | 6×1 / 4×1 | MVP |

**일기 (5)**
| 17 | diary.today | 오늘의 일기 작성 카드 | diaries / 질문 프롬프트 | 4×2 / 4×2 | MVP |
| 18 | diary.recent ★ | 최근 일기 | diaries / 개수 | 4×3 / 4×3 | MVP |
| 19 | diary.moodCalendar | 기분 캘린더 | diaries(기분 필드) **(추정: 필드 존재 여부 확인 필요)** | 4×4 / 4×4 | 3차 |
| 20 | diary.onThisDay | n년 전 오늘 | diaries | 4×2 / 4×2 | 3차 |
| 21 | diary.streak | 연속 작성 | diaries | 2×2 / 2×2 | 2차 |

**독서 (5)**
| 22 | reading.current ★ | 읽는 중인 책 | books / 책장 선택 | 4×3 / 4×3 | MVP |
| 23 | reading.goal | 독서 목표 진행률 | books, logs / 연간 목표 권수 | 3×2 / 2×2 | 2차 |
| 24 | reading.quote | 오늘의 문장 | reading_highlights | 4×2 / 4×2 | 2차 |
| 25 | reading.shelf | 책장 미리보기 | reading_shelves | 6×3 / 4×3 | 3차 |
| 26 | reading.heatmap | 독서 기록 히트맵 | logs | 6×2 / 4×2 | 3차 |

**메모 (4)**
| 27 | memo.recent ★ | 최근 메모 | memos / 개수 | 4×3 / 4×3 | MVP |
| 28 | memo.pinned | 고정 메모 | 특정 memo id | 4×3 / 4×3 | 2차 |
| 29 | memo.quick | 빠른 메모 | memos(write) | 4×2 / 4×2 | 2차 |
| 30 | memo.search | 메모 검색 | memos | 4×1 / 4×1 | 3차 |

**통계 (6)**
| 31 | stats.completion | 완료율(주·월) | items | 3×2 / 2×2 | 2차 |
| 32 | stats.categoryTime | 카테고리별 시간 분포 | items, categories | 4×3 / 4×3 | 2차 |
| 33 | stats.activity ★ | 활동 로그 | activities | 4×3 / 4×3 | MVP |
| 34 | stats.heatmap | 생산성 히트맵 | items(done) | 6×2 / 4×2 | 3차 |
| 35 | stats.recordChart ★ | 컬렉션 차트 | records (`chartSeries`) | 4×3 / 4×3 | 2차 |
| 36 | stats.planner ★ | AI 플래너 요약 | planner_drafts | 4×3 / 4×3 | 3차 |

**기록·컬렉션 (2)**
| 37 | record.collection ★ | 컬렉션 뷰(table, card, gallery, calendar, kanban, chart) | records | 6×4 / 4×4 | MVP |
| 38 | record.notebookSummary ★ | 노트북 요약(가계부 잔액 등) | records (`notebookSummary`) | 3×2 / 4×2 | 2차 |

**꾸미기 (8)**
| 39 | deco.text ★ | 제목·텍스트 | config | 4×1 / 4×1 | MVP |
| 40 | deco.image ★ | 이미지·스티커 | 업로드 이미지 / 맞춤 방식 | 3×3 / 2×2 | MVP |
| 41 | deco.quote | 문구 카드 | config | 4×2 / 4×2 | 2차 |
| 42 | deco.clock | 시계·날짜 | — / 형식 | 2×2 / 2×2 | 2차 |
| 43 | deco.spacer ★ | 구분선·여백 | — | 12×1 / 4×1 | MVP |
| 44 | deco.links ★ | 링크 버튼 모음 | config(https만) | 4×2 / 4×2 | 2차 |
| 45 | deco.photoFrame | 포토 프레임 | 이미지 + 테마 프레임 에셋 | 3×4 / 2×3 | 3차 |
| 46 | deco.pattern | 색 블록·패턴 | 테마 asset 슬롯 | 자유 | 3차 |

- 이미지 위젯은 Storage 버킷(`page-assets`, owner 경로)이 필요하다. 테마 버킷 정책을 재사용한다.
- 쓰기 위젯(체크 토글, 빠른 추가, 빠른 메모)은 기존 mutation(`toggleItem`, `addItem`, `addMemo`)만 호출한다. 새로운 쓰기 경로는 만들지 않는다.

### 3.4 Android 홈 화면 위젯 검토
- **가능성: 가능하지만 네이티브 작업이 필요하다.** 홈 화면 위젯은 WebView를 쓸 수 없고 `AppWidgetProvider`와 RemoteViews(또는 Jetpack Glance)로만 그릴 수 있다. React 위젯 UI를 재사용할 수 없고, 데이터와 selector만 공유된다.
- **구조**
  1. JS: 앱이 포그라운드일 때, 그리고 데이터가 바뀔 때 `packages/core` selector로 `HomeWidgetSnapshot`(오늘 일정 N개, 할 일 N개, D-day, 테마 색 몇 개)을 만들어 커스텀 Capacitor 플러그인 `HomeWidgets.publish(json)`에 넘긴다. 플러그인은 SharedPreferences에 저장하고 `AppWidgetManager.updateAppWidget`을 호출한다.
  2. 네이티브: provider가 저장된 snapshot을 그린다. 갱신은 앱의 push와 `updatePeriodMillis`(최소 30분)나 WorkManager로 한다.
  3. 액션: 항목을 탭하면 딥링크(`com.blanky.app://schedule?date=…`)로 앱을 연다. 할 일 체크는 1차에서 "앱 열기"로 처리하고, 2차에서 네이티브 outbox(SharedPreferences 대기열 → 앱이 열리면 반영)를 붙인다. 위젯이 직접 Supabase를 호출하는 방식은 토큰 보관과 보안 비용 때문에 보류한다.
- **후보(1차)**: 오늘 일정, 오늘 할 일, D-day, 빠른 추가 버튼(앱 입력창 딥링크). 디자인은 `widget-mockup.html`을 따른다.
- **제약**
  - 앱을 열지 않으면 데이터가 갱신되지 않는다. 백그라운드 동기화를 하려면 네이티브 Supabase 호출과 토큰 공유가 필요하다(3차).
  - RemoteViews 레이아웃이 제한적이다(커스텀 폰트·그림자 제한). 테마는 색상만 반영한다.
  - 딥링크 intent-filter가 필요하다. 이 작업은 OAuth 리디렉트 문제 해결과 같은 작업이므로 묶어서 진행한다.
  - iOS는 범위 밖이다(Capacitor iOS가 없음).
- PWA 홈 화면 위젯은 표준이 없어(Windows Edge 실험 기능만 있음) 제외한다. 기존 manifest shortcuts를 확장하는 것으로 대체한다.

---

## 4. 커스텀 페이지 시스템 설계

### 4.1 페이지 모드
- **document**: 지금의 `PageBuilder` 흐름형 문서(텍스트, 컬렉션 중심)다. 기존 페이지와 템플릿은 모두 이 모드로 남는다.
- **board**: 위젯 그리드(새 모드)다. 새 대시보드형 페이지와 템플릿의 기본값이다.
- document 안에 board 위젯을 블록으로 넣는 기능(`widget` 블록 = WidgetInstance 참조)도 지원해, 기존 `widget-*` 블록을 레지스트리 위젯으로 자연스럽게 승격한다.

### 4.2 페이지 수명주기
| 기능 | 구현 방향 |
|---|---|
| 생성 | 빈 페이지 / 템플릿 선택 / `.blankytpl` 가져오기. 현재 브라우저 테스트가 "템플릿 선택 그리드가 없다"고 확인하므로, 새 생성 흐름을 도입하면 테스트도 함께 갱신해야 한다 |
| 복제 | 기존 `duplicateUserPage`에 UI를 연결한다. 컬렉션은 `forkCollections`로 새 ID를 받는다(레코드 복제 여부는 옵션) |
| 삭제 | 기존 휴지통 흐름을 그대로 쓴다(page, record type, records, nav 원자 처리) |
| 정렬 | 기존 `reorderUserPages`에 UI(사이드바, 더보기 메뉴 드래그)를 연결한다 |
| 템플릿으로 저장 | 기존 `savePageTemplate`. 샘플 데이터는 PII 새니타이즈 후 포함한다 |
| 편집 진입 | 페이지 헤더에 "편집" 버튼을 둔다(지금은 진입점이 없음). 편집 중 상태는 URL `?edit=1`로 표현한다 |

### 4.3 편집기(보드) UX
- **데스크톱**: 12열 그리드 오버레이, 위젯 드래그(이동), 모서리 리사이즈, 우측 설정 패널(config 스키마로 자동 생성되는 폼 + 스타일 탭), 위젯 추가 시트(카테고리, 검색, 미리보기). undo/redo는 기존 history(최대 80)를 재사용한다.
- **모바일**: 롱프레스로 편집에 들어간다. 1열 정렬 순서 바꾸기(기존 `Sortable` 재사용)와 S/M/L/XL 크기 프리셋만 제공한다. 자유 배치는 하지 않는다(작은 화면에서는 오조작 위험이 크다). 설정은 하단 시트로 연다.
- **레이아웃 분리**: 편집 중인 breakpoint를 토글(데스크톱/모바일)로 표시한다. 모바일 레이아웃을 한 번도 편집하지 않았으면 `deriveMobile`로 자동 파생하고, 편집한 순간부터 따로 저장한다. "데스크톱 배치로 다시 맞추기" 버튼을 제공한다.
- **DnD 구현**: 라이브러리를 추가하지 않는다. 기존 `Sortable`의 pointer, threshold, FLIP 로직을 일반화해 `GridDrag`(pointer 위치를 셀로 바꾸고 `place()`를 미리 보여 줌)를 만든다. 키보드 대안(방향키 이동, Shift+방향키 리사이즈)과 aria-live 안내를 넣는다.
- **저장**: 편집 중에는 로컬 상태만 바꾸고, 편집이 끝나거나 1초 debounce가 지나면 outbox로 저장한다. `revision`이 충돌하면 사용자에게 선택하게 한다.

### 4.4 내장 페이지와의 관계
- 내장 4화면(schedule, diary, reading, memo)의 `PageCanvas` 레이아웃을 `user_pages`의 시스템 행(`kind='system'`, mode board)으로 옮겨 같은 편집기를 쓴다. required 위젯(system 카테고리)은 숨길 수만 있고 삭제할 수 없다는 기존 규칙을 유지한다.
- 폰의 일정 화면(`MobileCalendarHome`)은 지금 레이아웃을 무시한다. 1차에서는 그대로 두고, 2차에서 "모바일 레이아웃 = MobileCalendarHome 고정 + 아래 위젯 영역"으로 일부만 연다.

### 4.5 테마·`.blankytpl` 호환성
| 항목 | 방침 |
|---|---|
| 테마 | 위젯은 테마 변수만 쓰므로 모든 기존 테마와 자동 호환된다. 새 슬롯 `widget`과 `widget-header`를 allow-list에 추가한다(테마 `formatVersion`은 1로 유지, 슬롯만 늘림) |
| 템플릿의 테마 연결 | snapshot에 `themeRef?: { id, version }`(선택)를 추가한다. 설치할 때 "이 테마도 적용할까요?"를 묻고, 강제 적용은 하지 않는다 |
| `.blankytpl` 포맷 | manifest `formatVersion`은 1로 유지한다. snapshot `version`은 2가 되고 `mode`, `widgets`, `layouts`, `layoutMeta`를 추가한다. 새 클라이언트는 v1과 v2를 모두 읽고 v1→v2 변환 함수로 처리한다. 구버전 클라이언트가 v2를 읽으면 board 데이터가 무시된다. 이를 막기 위해 manifest에 `minAppVersion`을 추가하고, 스토어는 클라이언트 버전으로 필터링한다 |
| 검증 | `TemplateValidator`에서 위젯 type이 레지스트리에 있는지 확인한다. 모르는 위젯은 **import 경로에서만** 제거하고 경고를 보여 준다. config는 각 위젯 스키마로 검증한다(URL https, 문자열 길이, 숫자 범위) |
| 크기 제한 | snapshot 200KB와 위젯 40개 상한을 유지한다 |

### 4.6 템플릿 기획 (24종)
공통 위젯만 조합한다. 가격은 향후 스토어의 후보안이며 확정이 아니다.

| # | 템플릿 | 주요 위젯 | 대상 | 후보 가격 |
|---|---|---|---|---|
| 1 | 하루 대시보드 | today, task.today, quickAdd, clock, memo.recent | 공통 | 무료(기본) |
| 2 | 주간 플래너 | week, task.list(주), completion, deco.text | 직장인·학생 | 무료 |
| 3 | 월간 리뷰 | month, completion, categoryTime, diary.recent | 회고 | 무료 |
| 4 | 학생 시간표 | timeline, task.deadline, dday, memo.quick | 학생 | 무료 |
| 5 | 시험 D-day 공부 | dday×3, habit, record.collection(공부 노트북) | 수험생 | 유료 후보 |
| 6 | 독서 대시보드 | reading.current, goal, quote, heatmap | 독서가 | 무료 |
| 7 | 독서 챌린지 | goal, shelf, streak, deco.image | 독서 모임 | 유료 후보 |
| 8 | 감성 일기장 | diary.today, onThisDay, photoFrame, deco.quote | 다꾸 | 유료 후보 |
| 9 | 감사 일기 | diary.today(프롬프트), streak, deco.text | 웰빙 | 무료 |
| 10 | 습관 트래커 | habit×N, heatmap, completion | 공통 | 무료 |
| 11 | 운동 기록 | record.collection(운동), recordChart, habit | 운동 | 무료 |
| 12 | 가계부 ★ | collection(finance), notebookSummary, recordChart | 공통 | 무료(기존 공식) |
| 13 | 여행 플래너 ★ | collection(travel), dday, links, image | 여행 | 무료(기존 공식) |
| 14 | 영화·콘텐츠 기록 ★ | collection(movie, gallery), recordChart | 취미 | 무료(기존 공식) |
| 15 | 공부 노트 ★ | collection(study), deadline | 학생 | 무료(기존 공식) |
| 16 | 프로젝트 보드 | collection(kanban), task.list, upcoming | 업무 | 무료 |
| 17 | 회의·업무 노트 | memo.pinned, upcoming, task.list | 업무 | 유료 후보 |
| 18 | 미니멀 홈 | clock, today, task.today | 공통 | 무료 |
| 19 | 아이디어 보드 | memo.quick, memo.recent, image | 크리에이터 | 무료 |
| 20 | 연간 목표(OKR) | collection(목표, progress), completion, dday | 자기계발 | 유료 후보 |
| 21 | 주간 회고 | diary.today(회고 질문), completion, categoryTime | 자기계발 | 무료 |
| 22 | 가족 일정 | shared, month, task.list(공유) | 가족 | 무료 |
| 23 | 식단·다이어트 | collection(식단), recordChart, habit | 건강 | 유료 후보 |
| 24 | 다꾸 커버 페이지 | image, pattern, text, quote, clock | 다꾸 | 유료(테마 세트) |

### 4.7 무료·유료 스토어 확장 준비
- **필수 보안 수정(유료화 이전)**
  - `install_template`이 클라이언트 payload 대신 `template_versions.snapshot`을 기준으로 서버에서 fork하도록 바꾼다. 또는 payload를 snapshot과 대조하게 한다.
  - `publish_template` snapshot에 `pageType`, `fieldLabels`, 새 v2 필드를 포함한다.
- **스키마 추가안**
  - `template_listings`에 `pricing_type`, `price`, `currency`, `min_app_version`, `widget_types text[]`를 추가한다.
  - 템플릿과 테마를 함께 다루는 `entitlements(user_id, product_type, product_id, source, receipt_ref, granted_at)` 테이블을 만든다.
- **결제 채널 제약**
  - Android 앱 안에서 디지털 상품을 팔려면 Google Play Billing 정책을 따라야 한다.
  - 웹은 PG(Toss, Stripe 등)를 쓸 수 있다.
  - 영수증은 Edge Function에서 검증하고 entitlements에 부여한다.
- **유료 에셋 보호**: 유료 테마와 템플릿의 패키지·에셋 읽기 RLS를 entitlement 기준으로 바꾼다. 지금은 public이면 jsonb와 에셋을 읽을 수 있는 것으로 보인다 **(추정, 검증 필요)**.
- **업데이트 흐름**: `template_installs.version_id`로 새 버전 알림을 보여 준다. 설치된 페이지는 사용자 데이터이므로 자동으로 덮어쓰지 않는다. "새 버전으로 새 페이지 만들기"만 제공한다.

---

## 5. 플랫폼별 기술적 제약

| 영역 | Web/PWA | Android(Capacitor) | Desktop(웹) |
|---|---|---|---|
| 레이아웃 | 반응형 전체 | 폰·태블릿 = mobile 레이아웃 | 12열 board |
| 드래그 편집 | pointer 이벤트 | 터치: 롱프레스와 프리셋. 스크롤과 충돌하지 않게 `touch-action` 관리 | 자유 배치·리사이즈 |
| 인증 | OAuth 리디렉트 정상 | **딥링크와 Custom Tabs가 필요하다(지금은 불가)** | 정상 |
| 저장 | localStorage 용량(약 5MB) 한계 → IndexedDB outbox | WebView 저장소는 앱 삭제 시 사라진다 | 동일 |
| 오프라인 | SW 앱 셸만 있고 데이터 캐시 없음 → outbox와 마지막 snapshot으로 보완 | SW를 쓰지 않는다. 번들이 APK 안에 있다 | 동일 |
| 업데이트 | SW 업데이트는 사용자 수락 시 반영된다. 구버전이 오래 남는다 | APK 업데이트에 의존한다. **구버전이 가장 오래 남는다** | PWA와 같다 |
| 홈 위젯 | 불가(shortcuts만) | AppWidgetProvider 가능, 데이터는 앱이 push | 해당 없음 |
| 앱 용량 | 위젯마다 lazy 청크, 초기 번들은 늘리지 않는다 | 번들 전체가 APK에 들어간다(dist 3.5MB). 이미지 에셋은 Storage에 둔다 | — |
| 렌더링 | 위젯 수 상한, selector 구독, 보이는 영역만 로드 | 저사양 WebView를 고려해 애니메이션을 축소한다(`prefers-reduced-motion`) | — |

---

## 6. 단계별 구현 계획

각 단계는 독립 브랜치와 worktree에서 진행하고, 단계마다 `main` 병합 승인을 받는다. DB 마이그레이션은 단계별로 명시 승인을 받은 뒤 적용한다.

| 단계 | 내용 | 선행 | 위험 | 검증 기준 |
|---|---|---|---|---|
| **P0 호환성 가드** | ① `SUPPORTED_PAGE_SCHEMA` 읽기 전용 가드 ② 저장 시 알 수 없는 블록·props 보존(import 경로는 지금처럼 제거) ③ `UnsupportedWidget` 자리표시자 ④ 오래된 브라우저 테스트 정리, CI(GitHub Actions: `npm test`, lint, build) 도입 | 없음 | 낮음 | 기존 562 테스트 통과. "미래 버전 페이지는 저장 안 됨"과 "알 수 없는 블록 왕복 보존" 단위 테스트 추가. **배포 후 2~4주 대기**(구버전 비율 감소) |
| **P1 동기화 기반** | ① IndexedDB outbox + 재시도(mirror 대체) ② 메모를 서버에 저장(custom_records marker) + 로컬 데이터 업로드 ③ 내장 레이아웃을 `user_pages` system 행으로 ④ `useLibrarySelector` ⑤ PlatformAdapter(web 구현) | P0 | **높음**(데이터) | 오프라인에서 쓰고 온라인 복귀 후 서버 반영 확인(브라우저 테스트). 메모 이전 전후 개수와 내용 일치. 두 기기(두 브라우저 프로필) 교차 확인. pgTAP RLS 테스트. 운영 반영 전 백업 |
| **P2 Widget Registry** | ① `packages/core` 생성(registry 메타, config 검증, selector) ② 기존 8종 위젯과 schedule `CORE_TYPES`를 레지스트리로 이전(동작 동일) ③ 설정 패널 자동 생성 ④ `Sources.tsx` 제거 | P1 ④ | 중간 | 기존 페이지 렌더 결과가 이전 전후로 같다(스크린샷 비교, 390/768/1440). selector 단위 테스트. 번들 초기 청크 증가 ≤ 5KB |
| **P3 Board 편집기** | ① 레이아웃 엔진(place, compact, deriveMobile) ② user_pages v2 컬럼 마이그레이션 ③ 편집 진입, GridDrag, 리사이즈, 모바일 프리셋 ④ 생성·복제·정렬·템플릿 저장 UI 연결 | P0 배포 완료, P2 | 중간~높음 | 레이아웃 엔진 속성 테스트(겹침 없음, 경계 안). 편집 → 새로고침 → 다른 기기에서 동일. 키보드 편집. v1 페이지는 그대로 열린다 |
| **P4 위젯 확장** | MVP 18종 → 2차 → 3차 순서로 46종(배치마다 6~8종) | P3 | 낮음~중간 | 위젯마다 selector 테스트, 3개 뷰포트 렌더, 빈 상태와 오류 격리 |
| **P5 템플릿 v2·스토어 정비** | ① snapshot v2와 v1→v2 변환 ② `minAppVersion` ③ install RPC 서버 검증, publish snapshot 필드 보완 ④ 템플릿 24종 제작(공식 리스팅) ⑤ 위젯 테마 슬롯 | P3, P4 일부 | 중간 | `.blankytpl` v1·v2 왕복 테스트. 조작된 payload로 설치 시도 시 거부(pgTAP). 기존 설치 페이지 무변경 |
| **P6 Android 네이티브** | ① `@capacitor/app`/`browser`, 딥링크, OAuth 수정 ② HomeWidgets 플러그인과 위젯 4종 ③ (2차) 네이티브 액션 큐 | P1 ⑤, P2 selector | **높음**(네이티브 빌드, 정책) | 실기기에서 Google 로그인. 위젯이 데이터 변경 후 30분 안에 또는 앱을 열 때 갱신된다. 딥링크 라우팅. APK 크기 증가량 기록 |
| **P7 유료 스토어** | entitlements, 결제(Play Billing / 웹 PG), 영수증 검증 Edge Function, 유료 에셋 RLS, 리뷰·평점 | P5 | **높음**(결제, 법무, 정책) | 결제 sandbox E2E. 미구매자는 에셋에 접근할 수 없다(RLS 테스트). 환불 시 권한 회수 |

**의존 관계 요약**: P0 → P1 → P2 → P3 → (P4 ∥ P5) → P7, 그리고 P1·P2 → P6(P3와 병렬 가능).

**병렬화**: P4의 위젯 배치와 P6 Android는 파일이 겹치지 않으므로 별도 worktree에서 병렬로 진행할 수 있다. `library.tsx`를 건드리는 P1과 P3 ①②는 직렬로 진행한다.

---

## 7. 위험과 대응

| 위험 | 영향 | 대응 |
|---|---|---|
| 구버전 클라이언트가 v2 페이지를 덮어쓴다 | 데이터 손실 | P0 가드를 먼저 배포하고 보급될 때까지 기다린다. 서버에서 `schema_version`이 낮아지는 update를 거부하는 트리거(P3)를 둔다 |
| 메모와 레이아웃을 서버로 옮기다 중복·유실 | 데이터 손실 | 일기 이전 패턴을 재사용한다(idempotent id 유지). 이전 전 localStorage 백업 키를 보존한다 |
| `library.tsx` 수정 충돌 | 회귀 | selector는 추가만 하고 기존 API는 유지한다. 단계마다 전체 회귀 테스트 |
| 위젯이 늘면서 번들이 커진다 | 로딩 성능 | 위젯별 lazy 로딩, 무거운 의존성(차트)은 직접 구현하거나 SVG로 처리하고 라이브러리를 추가하지 않는다 |
| 홈 위젯 데이터가 오래된 상태로 남는다 | UX 혼란 | 마지막 갱신 시각을 표시하고, 위젯을 탭하면 앱을 열어 갱신한다 |
| 결제 정책 위반 | 앱 스토어 제재 | Android 앱 안에서는 Play Billing만 쓴다. 웹 결제 안내 방식은 정책을 확인한 뒤 정한다 |
| 다른 세션의 진행 중 변경(Store, Themes, Reading) | 충돌 | P5 착수 전 해당 변경이 병합됐는지 확인한다 |

## 8. 확정 결정사항 (2026-11-30)
- **메모 저장**: 별도 테이블을 만들지 않고 `custom_records`를 재사용한다. 일기의 `blanky:system:diary:v1` marker 패턴을 따르며, 기존 localStorage 메모는 서버로 안전하게 이전한다(로컬 원본 보존).
- **데스크톱**: 공통 코드와 플랫폼 어댑터를 정리한 뒤 Tauri 기반 개발을 검토한다(P6 이후).
- **버전 호환**: 2~4주 대기를 일괄 적용하지 않는다. 실제 사용자 수, 사용 중인 앱 버전, 업데이트 현황을 확인한 뒤 전환 방식을 정한다.

## 9. 사전 검증 결과 (2026-11-30)
| 항목 | 결과 | 근거 |
|---|---|---|
| 유료 테마 에셋 무단 접근 | **가능(정책상 취약)**. `themes_read`는 공개 테마의 `theme_package` jsonb를 가격과 무관하게 읽게 한다. `theme-assets`/`theme-previews` 버킷의 `can_read_theme_object`도 가격을 확인하지 않는다. `theme-packages` 버킷만 무료·소유·설치 여부를 확인한다. 운영 DB의 유료 테마는 **0개**라 현재 실제 노출은 없다 | `20261007150000_theme_store.sql:15`, `20261007170000_theme_packages.sql:36-49`, 운영 조회 |
| 템플릿 게시·설치 시 페이지 종류 유지 | **유지되지 않음**. `publish_template(_version)`의 snapshot에 `pageType`/`fieldLabels`가 없고, `install_template`도 `template`/`field_labels`를 쓰지 않는다. diary·reading·memo 페이지를 게시하면 빈 일반 페이지로 설치된다. 로컬 모드와 공식 템플릿은 클라이언트 snapshot을 쓰므로 영향이 없다. 운영 DB의 사용자 게시 리스팅은 **0개** | `20261027160000_template_marketplace.sql:191-200,306-326` |
| 일기 기분 필드 | **있음**. `DiaryEntry.mood?: string`, 선택지는 `pages/Diary/diaryChoices.ts`. 위젯 19(기분 캘린더)를 구현할 수 있다 | `src/types/records.ts:36` |
| 기존 페이지 빌더 브라우저 테스트 | **무효(stale)**. `scripts/workspace-builder-test.mjs`가 없어진 생성 마법사("wizard kinds")에서 시간 초과로 실패한다. P3에서 편집 모드와 함께 다시 작성한다 | 실행 결과 |
| 데이터 백업·마이그레이션 | **가능**. `supabase db dump --linked`로 스키마 덤프에 성공했고, `--data-only`로 데이터 백업도 된다. 로컬 Supabase(Docker)에서 전체 마이그레이션 재적용과 pgTAP 실행에 성공했다. 메모와 레이아웃은 서버가 아니라 기기 localStorage에 있으므로, 이전은 클라이언트에서 업로드하고 원본을 보존하는 방식이 백업 역할을 한다 | 실행 결과 |
| 사용자·버전 현황 | 계정 15개, 최근 30일 로그인 13명, `user_pages` 5행, `custom_records` 23행. **앱 버전은 수집하지 않아 확인할 수 없다** | 운영 읽기 전용 조회 |
| 플랫폼 중복·의존성 | Capacitor 분기는 1곳(`register.ts:33`), 폼팩터 분기는 `PHONE_QUERY` 20여 곳 + `IconPicker` 639px 하드코딩 1곳. 모바일 전용 컴포넌트 5종(1.1 참고). Android 네이티브 의존성은 `@capacitor/android`·`core`뿐이다. 웹·PWA·Android의 런타임 코드는 사실상 같다 | 1.1 참고 |
| 기존 SQL 테스트 | `template_marketplace.sql` 10번("install count is protected")은 이번 변경과 무관한 테이블에서 실패한다(기존 실패로 추정) | 로컬 pgTAP |

## 10. 진행 기록
- **1단계(데이터 손실 방지)** 구현:
  - `services/outbox.ts`: 영속 대기열. 키별로 병합하되 순서를 유지하고, 재시도 백오프 후에도 계속 실패하면 stalled로 표시한다. 대기열 항목은 버리지 않는다.
  - `mirror.ts`가 이 outbox를 쓰도록 바꿨다.
  - 서버 데이터를 불러와 병합할 때 아직 전송되지 않은 변경(삭제 포함)이 서버 사본에 덮이지 않게 했다.
  - 새 스키마 페이지는 읽기 전용으로 열리며 원본을 보존한다(`isPageLocked`).
  - 서버 트리거 `user_pages_keep_schema`가 스키마 버전을 낮추는 저장을 거부한다. 마이그레이션 파일은 로컬에서만 검증했고 **운영에는 미적용**이다.
- **2단계(메모·레이아웃 서버 저장, 기기 간 동기화)** 구현. DB 스키마는 변경하지 않았다.
  - 메모는 계정별 시스템 레코드 타입(`blanky:system:memo:v1`)의 `custom_records`로 저장한다. 레거시 비 UUID id는 고정 UUID로 매핑하고 `values.sourceId`에 원래 id를 둔다.
  - 레이아웃도 `blanky:system:layout:v1` 레코드 1건으로 저장한다. **설계 4.4의 `user_pages` 시스템 행 대신 이 방식을 택했다.** `user_pages.kind` check 제약을 바꾸는 마이그레이션을 피하기 위해서다.
  - 공통 헬퍼는 `packages/api/src/systemRecords.ts`이고, 일기 저장소도 이 헬퍼를 쓰도록 바꿨다(생성되는 id는 동일).
  - 동기화 규칙(`src/state/systemSync.ts`):
    - 처음 동기화할 때 로컬 메모를 1회 업로드한다. localStorage 원본은 유지한다.
    - 아직 전송 대기 중인 로컬 변경이 우선한다. 그다음은 최신본이 우선한다.
    - 다른 기기에서 삭제된 메모는 이 기기의 휴지통으로 옮긴다.
    - 앱이 포그라운드로 돌아오거나 다시 온라인이 되면(30초 간격 제한) 다시 불러온다.
  - 롤백: 클라이언트만 이전 버전으로 되돌리면 된다. 로컬 원본이 남아 있고, 서버 레코드는 시스템 타입이라 UI에 노출되지 않는다.
- **3단계(공통 로직·플랫폼 정리)**: 범위를 줄여 진행했다.
  - `src/platform/`을 추가했다. 네이티브 여부, PWA 여부, 외부 공개 URL, 인증 리디렉트를 한곳에서 판단한다.
  - Capacitor 직접 참조와 `window.location.origin` 외부 링크 6곳을 이 모듈로 옮겼다.
    - **동작 변화(Android 앱만)**: 초대 링크, 공유 링크, 가입 확인 메일 리디렉트가 `https://localhost` 대신 배포 주소(`VITE_PUBLIC_APP_URL`, 기본 myblanky.vercel.app)를 가리킨다.
    - Google OAuth 리디렉트는 8단계(딥링크)에서 바꾼다.
  - 죽은 코드(`workspace/Sources.tsx`, `BLANKY_SOURCES`)와 Expo 주석을 제거했다.
  - `packages/scheduling` 상대경로 import는 **유지**한다. node 단위 테스트가 Vite alias를 해석하지 못하기 때문이다(기술 부채 1.6의 판단을 정정).
  - `packages/core` 신설은 4단계(위젯 레지스트리)에서 실제 소비자가 생길 때 진행한다.
- 브라우저 회귀 결과:
  - 기존 실패(기준 커밋 4d7f872에서도 동일): `mobile-ux-browser-test`(tab-header-alignment, nav-more-current, desktop-unchanged), `shared-calendar-browser-test`("realtime insert on member").
  - `shared-calendar-browser-test`의 "member is notified on the phone" 단계는 데스크톱 사이드바 벨만으로 대기 조건이 충족되는 경쟁 조건이 있다. 모바일 헤더가 그려지기 전에 검사하면 실패한다(테스트 측 타이밍 문제, 기능 정상 확인).
- **보완 작업(2026-11-30, 2차)**
  - 유료 테마
    - 유료 공개 테마의 행(패키지·CSS)은 제작자와 권한 보유자(`user_themes`)만 읽는다. 이 권한은 클라이언트가 직접 만들 수 없다.
    - 스토어 목록은 `store_paid_themes()`가 패키지가 빠진 필드만 돌려준다.
    - Storage는 `theme_object_allowed()`가 권한을 판정한다. 미리보기는 공개, 에셋과 패키지는 권한이 필요하다.
  - 템플릿 페이지 종류
    - `publish_template(_version)` snapshot에 `pageType`과 `fieldLabels`를 넣는다. 일기·독서·메모 항목은 게시하지 않는다.
    - `install_template`이 `template`과 `field_labels`를 저장하고 페이지 레코드 타입을 만든다.
  - 앱 버전 기록
    - `client_devices` 테이블(기기 무작위 id, 빌드, 플랫폼, 시각)에 기록한다.
    - `user_preferences`는 쓰지 않았다. 행이 바뀌면 플래너 승인이 초기화되기 때문이다(`lock_planner_owner`).
    - **구버전 앱은 기록하지 않는다.** 따라서 "최근 접속했는데 기기 행이 없는 계정"이 구버전 사용자다.
  - **구버전 저장 차단 강화(중요)**
    - 호환성 테스트에서 실제 구버전(배포본 4b98aa8)이 v2 페이지를 저장하면 `schema_version`은 2로 둔 채 블록만 비우는 것을 확인했다.
    - 그래서 페이지 쓰기에만 `x-blanky-page-schema` 헤더를 보내고, 서버 트리거가 헤더 없는 쓰기를 schema 1로 판정해 더 높은 버전 페이지의 수정·삭제를 거부하게 했다.
    - Edge Function CORS가 헤더를 고정 목록으로 허용하므로 전역 헤더는 쓰지 않는다.
    - 운영 preflight에서 REST, Storage, Auth가 이 헤더를 허용하는 것을 확인했다.
  - **v2 설계 규칙(추가)**: v2 데이터는 구버전이 쓰지 않는 새 컬럼(`widgets`, `layouts` 등)에 둔다. 구버전이 이해하지 못하는 블록 타입은 `blocks`에 넣지 않는다.
  - 기존 테스트 정비
    - `workspace-builder-test`: 현재 UI(패키지 → 페이지 생성)를 기준으로 다시 작성했다.
    - `mobile-ux-browser-test`: 일기 헤더에 공통 클래스를 추가했다(제품 수정). 휴지통 등 하위 화면의 뒤로 가기 링크를 반영했고, 헤드리스 포인터 환경의 hover 기대값을 고쳤다.
    - 독서 상태 필터의 데스크톱 `display:contents`를 복원했다(8beffa9에서 실수로 삭제됨).
    - `shared-calendar-browser-test`: 폰 편집기 셀렉터를 갱신하고 경쟁 조건을 제거했다.
    - SQL 테스트: `template_marketplace`(관리자를 겸한 제작자는 트리거 예외), `theme_packages`(깨진 `$$` 인용, Storage의 직접 삭제 금지), `google_calendar_peer`(plan 수 불일치)를 고쳤다.
- **통합 검증(2026-11-30, 3차)**
  - 브라우저 회귀: 51개 중 기준 커밋(배포본 4b98aa8)에서도 실패하던 17개를 원인별로 분류했다.
    - 데스크톱/폰 레이아웃 경계 변경(e508e50, 태블릿 = 폰), 폰 월간 홈 도입, `/` 홈 제거, 다이어리·독서 재디자인으로 낡은 테스트: 해당 테스트를 현재 UI에 맞게 고쳤다.
    - 헤드리스 Chromium에 hover 포인터가 없는 문제: 기대값을 `matchMedia`에 맞췄다.
    - 테스트 경쟁 조건(시트 애니메이션 중 클릭, 온보딩 투어의 '다음' 버튼과 충돌): 대기 조건을 보강하고 클릭 범위를 좁혔다.
  - 이번 브랜치에서만 실패하던 1개(`schedule-draft-sheet`): e508e50의 레이아웃 경계 변경을 반영하지 않은 테스트였다.
  - **수정하지 않고 남긴 것**
    - `personalization-browser-test`(실제 AI·운영 테스트 계정 사용): 개별 적용 직후 '다른 기기에서 초안이 변경되었어요' 오탐 알림이 성공 메시지를 가린다. 실제 버그이며 기준 커밋에서도 같다.
    - `weekly-timetable-browser-test` 마지막 사례: AI가 없는 로컬 모드에서 복합 문장을 메모로 저장하던 동작이 사라졌다. 지금은 'AI 분석이 아직 설정되지 않았어요'만 표시하고, 입력은 유지된다. 제품 결정이 필요하다.
    - `workspace-pointer-drag-test`: 설치되지 않은 playwright 패키지가 필요하다(환경 문제).
  - **운영 접근 주의**: 이름에 `live`가 없는 `personalization`, `planner-drafts`, `ai-weekly-edge` 테스트도 운영 Supabase에 임시 테스트 계정을 만들고 지운다. 정리가 끝났는지 확인했다(남은 계정 0개).
  - 백업 복원: 운영 덤프를 로컬 격리 DB(운영과 같은 마이그레이션 단계)에 복원했다.
    - 25개 테이블, 836행이 운영과 내용 해시까지 일치했다. `auth.users`는 이후 바뀐 로그인 시각을 빼면 일치한다.
    - 그 위에 신규 마이그레이션 4개를 적용해도 데이터가 그대로였다.
    - 검증이 끝난 뒤 로컬 DB를 초기화했다.
    - 로컬 CLI와 운영의 auth/storage 내부 스키마 버전 차이로, 세션·토큰 같은 일시 데이터와 `storage.buckets` 행은 복원 대상에서 뺐다. 실제 복구는 운영과 같은 버전의 프로젝트에 수행해야 한다.
