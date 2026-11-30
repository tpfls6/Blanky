# platform-foundation 배포 절차 (운영 DB 마이그레이션 · 배포 · 롤백)

대상 브랜치: `feat/platform-foundation`
운영 Supabase: `drqauskbpizxjnfquktz`
운영 웹: myblanky.vercel.app (main push 시 Vercel 자동 배포)

**운영 DB 변경, push, 배포는 각각 별도 승인을 받은 뒤에만 실행한다.**

## 0. 사전 조건
- [ ] `main` 작업 폴더에 남아 있는 다른 세션의 미커밋 작업(스토어·온보딩·독서 등 15개 파일)을 그 세션이 커밋했다.
- [ ] 그 커밋 뒤에 `main`에서 `git merge feat/platform-foundation`을 실행한다.
  - 예상 충돌은 2곳이다(`src/pages/Store/TemplateStore.tsx`, `src/pages/Themes/ThemePages.tsx`).
  - 두 곳 모두 브랜치 쪽(`publicUrl` 적용본)을 택한다. 2026-11-30 병합 모의에서 타입 검사, 단위 테스트, lint가 통과했다.
- [ ] 병합 결과에서 다음을 실행해 통과를 확인한다.
  - `npm test`, `npx tsc -b`, `npx eslint .`, `npm run build`
  - `supabase test db`(로컬)
  - 브라우저 회귀(`scripts/*-browser-test.mjs`, 이름에 live가 들어간 것과 운영 Edge 테스트 제외)

## 1. 배포 직전 점검 (읽기 전용)
1. 새 백업을 만든다.
   - `supabase db dump --linked`와 `--data-only -s public,auth,storage`를 받는다.
   - 받은 즉시 암호화한다. 2026-11-30 백업과 같은 방식이며 `Blanky-backups/<날짜>/README.txt`를 참고한다.
2. `supabase migration list --linked`: 원격의 마지막 마이그레이션이 `20261109120000`인지 확인한다.
3. 영향 점검 쿼리. 기대값과 다르면 중단하고 다시 검토한다.
   - `select schema_version, count(*) from public.user_pages group by 1` → 모두 1
   - `select count(*) from public.themes where pricing_type='paid'` → 0
   - `select count(*) from public.template_listings where creator_id is not null` → 0
4. CORS 점검: 운영 REST가 `x-blanky-page-schema` 헤더를 허용하는지 preflight로 확인한다(2026-11-30 허용 확인됨).

## 2. 운영 DB 마이그레이션 (승인 후)
`supabase db push --linked --dry-run`으로 적용 목록이 아래 4개뿐인지 확인한 뒤 `supabase db push --linked`를 실행한다.

| 순서 | 파일 | 내용 | 기존 사용자 영향 |
|---|---|---|---|
| 1 | `20261127120000_user_pages_schema_guard.sql` | 페이지 스키마 보호 트리거. 헤더 없는 쓰기는 schema 1로 판정한다 | 없음(모든 페이지가 schema 1) |
| 2 | `20261130100000_paid_theme_access.sql` | 유료 테마 행·에셋 권한 제한, `store_paid_themes()` 추가 | 없음(유료 테마 0개). 구버전 앱은 유료 테마를 목록에서 보지 못한다 |
| 3 | `20261130110000_template_page_types.sql` | 게시·설치 RPC가 페이지 종류를 유지한다 | 없음(함수 교체) |
| 4 | `20261130120000_client_devices.sql` | 기기별 앱 버전 기록 테이블 | 없음(새 테이블) |

**DB를 먼저 적용하고 앱을 나중에 배포한다.** 이 순서가 안전한 이유는 다음과 같다.
- 구버전 앱은 새 DB에서 정상 동작한다(호환 테스트 `test:compat-local-browser`로 확인).
- 새 앱은 새 RPC나 테이블이 없어도 오류 없이 동작한다(`store_paid_themes` 실패 시 빈 목록, `client_devices` 실패 시 무시).

적용 직후 점검:
- `select count(*) from public.user_pages`가 적용 전과 같아야 한다.
- 위 영향 점검 쿼리를 다시 실행해 결과가 같아야 한다.

## 3. 앱 배포 (승인 후)
1. `main` 병합 커밋을 `origin/main`에 push한다. Vercel이 자동으로 배포한다.
2. Vercel 배포 상태를 확인한다(GitHub commit status API).
3. 운영 빌드가 맞는지 확인한다. 로컬 `npm run build` 결과의 해시 파일(`/assets/index-*.js`)이 운영 도메인에서 200을 돌려주면 같은 빌드다.
4. PWA 사용자에게는 업데이트 안내가 뜨고, 새로고침해야 새 버전이 적용된다.
5. Android APK는 웹 배포와 별개다.
   - `npm run android:sync` 후 JDK 21로 `android/gradlew assembleDebug`(서명 빌드는 별도)를 실행한다.
   - Android Studio 내장 JDK 25로는 Gradle 8.14가 실패한다.
   - **실기기 검증은 아직 하지 않았다.**

## 4. 운영 재검증 (배포 후)
- 로그인 → 일정, 메모, 일기, 독서, 커스텀 페이지가 열리고 콘솔 오류가 없어야 한다.
- 메모 하나를 만들고 다른 브라우저(같은 계정)에서 보이는지 확인한다. 서버에 `blanky:system:memo:v1` 레코드가 생긴다.
- 페이지 이름 변경이 저장되는지 확인한다(헤더 포함 upsert가 트리거를 통과하는지).
- `select platform, app_version, count(*) from public.client_devices group by 1,2`에 새 빌드가 기록되는지 확인한다.
- 템플릿 스토어와 테마 스토어가 열리고 무료 테마를 설치할 수 있는지 확인한다.
- AI 입력 실패 시 '메모로 저장' 버튼이 나오고, 누르기 전에는 아무것도 저장되지 않는지 확인한다.

## 5. 롤백
### 앱
- Vercel에서 직전 배포를 Promote한다(가장 빠름). 또는 병합 커밋을 `git revert`한 뒤 push한다.
- 롤백한 구버전 앱도 새 DB와 호환된다(호환 테스트로 확인).
- 새 앱이 만든 메모·레이아웃 시스템 레코드는 구버전 앱에 보이지 않고 무해하다.
  - 각 기기의 localStorage 원본은 지우지 않으므로 메모가 사라지지 않는다.

### DB (필요할 때만, 역순으로)
각 마이그레이션 파일 머리말의 롤백 SQL을 실행한다.

4. `drop table public.client_devices;` (버전 기록만 사라진다)
3. `20261027160000_template_marketplace.sql`의 `publish_template`, `publish_template_version`, `install_template` 정의를 다시 실행한다.
2. `themes_read`를 원래 정책으로 되돌리고, `theme_object_read`와 `can_read_theme_object`를 `20261102120000_account_deletion.sql` 정의로 복원한다. 이어서 `drop function public.store_paid_themes(); drop function public.theme_object_allowed(text, text);`를 실행한다.
1. `drop trigger user_pages_keep_schema on public.user_pages; drop function public.keep_user_page_schema();`

롤백 SQL을 실행한 뒤에는 `supabase_migrations.schema_migrations`에서 해당 버전 행을 지워 이력을 맞춘다.

### 데이터 복구 (최후 수단)
- 암호화 백업을 복호화해 복원한다(README.txt 참고).
- 로컬 CLI와 운영의 auth/storage 내부 스키마 버전이 다르므로, 복원은 운영과 같은 버전의 프로젝트에서 수행한다.
