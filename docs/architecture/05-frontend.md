# 05. Фронтенд (new-front)

> Срез на 2026-12-07. Пути ниже даны относительно `new-front/`, если не сказано иное. Обзор системы: [01-overview.md](01-overview.md); эндпоинты на стороне сервера: [03-backend.md](03-backend.md); сценарии: [04-processes.md](04-processes.md).

## 1. Стек и структура проекта

React 18 + TypeScript + Vite 6, UI на MUI 6 (Emotion) + SCSS, роутер React Router 7. Алиас `@` → `src/` (`vite.config.ts`).

```
new-front/
├── index.html, vite.config.ts      # сборка + SEO-пререндер публичных маршрутов
├── public/
│   ├── locales/{en,pl,uk}/translation.json   # переводы (~1630 строк каждый)
│   ├── workers/                     # Stockfish WebWorker
│   └── robots.txt, sitemap.xml, fonts, images
├── e2e/                             # Playwright + axe-core
└── src/
    ├── main.tsx                     # провайдеры: Helmet, Router, Theme, Auth, View, Toast, Confirm
    ├── App.tsx                      # все маршруты + выбор каркаса (AppShell / Marketing / сайт клуба)
    ├── i18n.ts                      # i18next
    ├── api/                         # axios-инстанс (index.ts) + модули по доменам
    ├── context/AuthContext.tsx      # текущий пользователь
    ├── components/                  # общие компоненты: AppShell, route-гарды, Schedule, Homework, Profile, …
    ├── features/                    # фичи-модули: свои pages/components/hooks/api
    ├── pages/                       # «плоские» страницы (kebab-case папки *-page)
    ├── shared/                      # UI-кит: Calendar, PageHeader, SEO, toast, confirm, validation
    ├── theme/, styles/              # MUI-тема, токены, SCSS-переменные
    ├── types/                       # доменные типы (User, Course, Homework, …)
    ├── hooks/, utils/
    └── test/                        # настройка jest-axe
```

Конвенции:
- **Новые фичи** живут в `src/features/<Feature>/` со своими `pages/`, `components/`, `hooks/` и API-файлом (`playApi.ts`, `classroomApi.ts`, `clubsApi.ts` …). Старые домены — в `src/api/<domain>/` (по файлу на функцию + `index.ts`).
- Тяжёлые страницы (chess.js, Stockfish, LiveKit) грузятся через `React.lazy` (`App.tsx`). Vite режет `node_modules` на чанки по пакету (`manualChunks`).
- Тексты только через `t('key', 'English fallback')`.
- Ошибки API показывает общий тост; страница может забрать обработку себе через `{ silent: true }`.
- Юнит-тесты лежат рядом с кодом (`*.test.ts(x)`, 24 файла), запуск `npm test` (Vitest).

## 2. Модульная структура (диаграмма)

```mermaid
flowchart TB
    main["main.tsx<br/>Helmet, Router, Theme, AuthProvider, ViewProvider"]
    app["App.tsx<br/>Routes + выбор каркаса"]
    main --> app

    subgraph shells["Каркасы"]
        appshell["AppShell<br/>сайдбар Learn/Coach, чат, уведомления, выбор клуба"]
        marketing["MarketingShell<br/>лендинг, pricing, create-club"]
        clubsite["ClubSitePage<br/>брендированный сайт клуба"]
    end
    app --> appshell
    app --> marketing
    app --> clubsite

    subgraph guards["Гарды"]
        gr["GuestRoute"]
        pr["PrivateRoute"]
        rr["RoleRoute"]
    end
    app --> guards

    subgraph features["features/*"]
        chess["Chess<br/>анализ, задачи, база"]
        play["Play"]
        classroom["Classroom"]
        chat["Chat"]
        digit["Digitizer"]
        cb["CourseBuilder / CoursePlayer"]
        console["console<br/>кабинет клуба"]
        site["site / clubs / leads"]
        blind["Blindfold"]
    end
    subgraph pages["pages/*"]
        sched["schedule, students, groups, inbox, profile, coaches, …"]
    end
    appshell --> features
    appshell --> pages

    subgraph state["Состояние"]
        auth["AuthContext"]
        view["ViewContext"]
        clubstore["useClubStore<br/>zustand"]
        sitectx["SiteSettingsContext"]
    end

    subgraph net["Сеть"]
        axios["api/index.ts<br/>axios, withCredentials, X-Club-Id"]
        sock["socket.io-client<br/>/chat /play /classroom"]
        lk["livekit-client"]
    end

    features --> axios
    pages --> axios
    chat --> sock
    play --> sock
    classroom --> sock
    classroom --> lk
    clubstore --> axios
    auth --> axios
    axios -->|"VITE_API_URL + /v2"| backend[("Backend /api/v2")]
    sock -->|"/socket.io"| backend
```

## 3. Роутинг

Все маршруты описаны в `src/App.tsx`. Гарды:

| Гард | Файл | Поведение |
|---|---|---|
| `GuestRoute` | `components/GuestRoute/GuestRoute.tsx` | вошедшего уводит на `/profile/<uuid>` |
| `PrivateRoute` | `components/PrivateRoute/PrivateRoute.tsx` | нет сессии → `/login` |
| `RoleRoute roles=[COACH, ADMIN]` / `[ADMIN]` | `components/RoleRoute/RoleRoute.tsx` | нет сессии → `/login`; нет роли → `/`; роль есть, но выбран режим Learn или ADMIN «смотрит как ученик» → `/puzzles` |

Пока `AuthContext.loading`, гарды показывают спиннер.

### Таблица маршрутов по аудитории

| Аудитория | Маршруты |
|---|---|
| **Гость (публичные)** | `/` (лендинг или сайт клуба на поддомене), `/pricing`, `/create-club`, `/about`, `/achievements`, `/coaches`, `/verify-email`, `/c/:slug`, `/c/:slug/:page`, `/c/:slug/coaches/:uuid`; тренажёры: `/puzzles`, `/rating`, `/survival`, `/blindfold`, `/analysis`, `/book` |
| **Только гость** (`GuestRoute`) | `/login`, `/register` (оба → `AuthPage`) |
| **Любой вошедший** (`PrivateRoute`) | `/profile/:uuid`, `/schedule` (`/students-shedule` → редирект), `/my-games`, `/inbox`, `/books`, `/books/:bookId/solve`, `/my-courses`, `/courses/:courseId`, `/play`, `/play/:gameId`, `/my-classes`, `/classroom/:eventId`, `/classroom/group/:groupId` |
| **Тренер / админ** (`RoleRoute COACH, ADMIN`) | кабинет клуба `/club`, `/club/settings`, `/club/members`, `/club/media`, `/club/site`, `/club/leads`, `/club/courses`, `/club/courses/:courseId/edit`; `/students`, `/groups`, `/digitizer`, `/digitizer/books/:bookId/edit` |
| **ADMIN платформы** (`RoleRoute ADMIN`) | `/coach-applications` |
| — | `*` → `NotFoundPage` |

**Владелец клуба** отдельным гардом не выделен: кабинет `/club/*` открыт любому COACH/ADMIN. Тонкие права (кто меняет роли, сайт, лиды) проверяются по клубной роли через `can()` из `features/clubs/permissions.ts` на экранах и, главное, на бэке.

## 4. Каркас приложения (AppShell) и два режима сайдбара

`App.tsx → MainLayout` выбирает обёртку:
- `/login`, `/register` — без каркаса;
- `/`, `/pricing`, `/create-club` — `MarketingShell`;
- `/c/*` и корень поддомена клуба — собственный каркас сайта клуба;
- всё остальное — `AppShell` (`components/AppShell/AppShell.tsx`).

В AppShell есть сайдбар, переключатель клуба (`useClubStore`), колокольчик уведомлений (`components/Notifications`), чат (`ChatProvider` + `ChatDrawer`), язык, тема, `SitePing`.

**Меню** декларативно описано в `components/AppShell/navigation.ts` (`NAV_GROUPS`). У каждого пункта есть `audience` (guest/student/coach/admin), у группы — `mode`:
- **Learn** (ученик): Game (Play, My games) · Puzzles (Puzzles, Rating climb, Survival, Blindfold) · Study (My courses, Puzzle books, Analysis, Database) · My club (My classes, Schedule & homework).
- **Coach** (тренер/админ): Club overview · People (Students, Groups, Leads) · Teaching (Lessons, Review work → `/inbox?tab=homework`, Courses) · Tools (Book digitizer, Analysis, Database) · Club (Members, Website, Media, Settings, публичная страница клуба) · Administration (Coach applications, только ADMIN).

Режим переключается тумблером и хранится в `localStorage['debiut.navMode']`. `ViewContext.tsx` вычисляет эффективный вид: не-тренер всегда в Learn. Настоящий ADMIN может «смотреть как» admin/coach/student/guest (`debiut.roleView`). Это влияет только на отрисовку; права на сервере реальные. Флаги `canViewCoach` / `canViewAdmin` используют и меню, и `RoleRoute`, и кнопки на страницах (например, «Create lesson» на `/schedule`).

## 5. Управление состоянием

Глобальных сторов мало, Redux нет.

| Что | Чем | Файл |
|---|---|---|
| Текущий пользователь, login/logout | React Context | `context/AuthContext.tsx` (на старте `GET /users/me` с `skipAuthRedirect`) |
| Режим меню, симуляция роли | React Context + localStorage | `components/AppShell/ViewContext.tsx` |
| Мои клубы, активный клуб | **Zustand** (единственный zustand-стор) | `features/clubs/clubStore.ts` (`GET /clubs/mine`, `localStorage['debiut.activeClub']`; смена клуба → `window.location.reload()`) |
| Брендинг/настройки сайта | React Context | `features/site/SiteSettingsContext.tsx` (`GET /site/settings`, по slug или активному клубу) |
| Чат | Context + `useReducer` | `features/Chat/ChatProvider.tsx`, `chatReducer.ts` |
| Онлайн-партия | `useReducer` + сокет | `features/Play/gameReducer.ts`, `usePlayGame.ts` |
| Класс | хук + сокет | `features/Classroom/useClassroom.ts`, `useClassroomSocket.ts` |
| Тосты / подтверждения | модульные синглтоны + Host-компоненты | `shared/toast/*`, `shared/confirm/*` |
| Данные страниц | локальный `useState` + `useEffect` (React Query нет) | — |

## 6. API-слой

`src/api/index.ts` — единый axios-инстанс:
- `baseURL = (VITE_API_URL || 'http://localhost:3000/api') + '/v2'`;
- `withCredentials: true`: **JWT лежит в HttpOnly-cookie**, JS его не видит и не хранит. Вход `POST /auth/login` ставит cookie, выход `POST /auth/logout` её удаляет (`api/auth.ts`);
- request-интерсептор добавляет `Accept-Language` (язык i18n) и **`X-Club-Id`** из `localStorage['debiut.activeClub']` (мультиарендность);
- response-интерсептор: на 401 показывает тост, чистит `localStorage.user` и делает редирект на `/login` (кроме запросов с `skipAuthRedirect`). Прочие ошибки разбирает (форматы v2 `{msg, code}` и старые) и показывает тост, если не передан `silent`.

`fetch()` напрямую используется только в мёртвом `components/CoachesBlock/CoachDialog.tsx`.

**Сокеты** (`socket.io-client`): origin берётся из `VITE_API_URL` (`chatSocketOrigin()` в `features/Chat/chatSocket.ts`), путь `/socket.io`, `withCredentials: true` (авторизация той же cookie). Namespace:
- `/chat` — `features/Chat/chatSocket.ts`;
- `/play` — `features/Play/playApi.ts`;
- `/classroom` — `features/Classroom/classroomApi.ts`.

Видео в классе: `livekit-client` + `@livekit/components-react`, токен из `POST /classrooms/:groupId/token`.

В dev Vite проксирует `/api` и `/socket.io` (ws) на `localhost:3000` (`vite.config.ts`).

## 7. Локализация (i18n)

`src/i18n.ts`: i18next + `i18next-http-backend`, файлы `public/locales/{lng}/translation.json`. Языки **en, pl, uk**; русского нет намеренно. Порядок выбора языка: `?lng=` → `localStorage['debiut.lang']` → язык браузера → `en`. При смене языка обновляется `<html lang>`, а язык уходит на бэк в `Accept-Language`. Переключатель: `components/LanguageSwitcher`.

## 8. Страницы и вызываемые эндпоинты

Префикс всех путей — `/api/v2`.

| Раздел / маршрут | Компонент | API-модуль | Эндпоинты |
|---|---|---|---|
| Вход / регистрация `/login` `/register` | `pages/auth-page` | `api/login`, `api/register` | `POST /auth/login`, `POST /auth/register`, `GET /site/settings?slug=` (бренд клуба) |
| Подтверждение email `/verify-email` | `pages/verify-email-page` | `api/email-verify` | `GET /auth/verify-email`, `GET /auth/check-verification`, `POST /auth/resend-verification` |
| Профиль `/profile/:uuid` | `pages/profile-page/profile-v2-page` | `api/profile` | `GET/PUT /users/me`, `GET /users/:uuid`, `GET /player/:id` |
| Каталог тренеров `/coaches` | `pages/coaches-page` | `api/coaches` | `GET /coaches`, `GET/PUT /coaches/me`, `POST /coaches/applications`, `GET /coaches/applications/me`, `POST /coaches/:id/requests` |
| Заявки тренеров `/coach-applications` | `pages/coach-applications-page` | `api/coaches` | `GET /coaches/applications`, `PATCH /coaches/applications/:id` |
| Расписание и ДЗ `/schedule` | `pages/students-shedule-page` | `api/lessons`, `api/homework` | `GET/POST/PUT/DELETE /schedule`, `GET /assignments/my`, `PUT /assignments/:id/submission` |
| Inbox / проверка ДЗ `/inbox` | `pages/inbox-page` | `api/homework`, `api/coaches`, `api/students` | `GET /submissions/review`, `PATCH /submissions/:id/review`, `GET /submissions/:id/attachment`, `GET/PATCH /coaches/me/requests` |
| Ученики `/students` | `pages/students-page` | `api/students` | `GET/POST /students`, `PATCH/DELETE /students/:uuid/enrollments/:id`, `GET /coaches/me/courses` |
| Группы `/groups` | `pages/groups-page` | `api/students`, `classroomApi` | `GET /coaches/me/groups`, `POST /groups`, `POST/DELETE /groups/:id/members` |
| Мои занятия `/my-classes` | `features/Classroom/pages/MyClassesPage` | `api/lessons`, `api/students` | `GET /schedule`, группы тренера |
| Класс `/classroom/:eventId`, `/classroom/group/:groupId` | `features/Classroom/pages/ClassroomPage` | `classroomApi` | `POST /classrooms/from-schedule/:eventId`, `POST /classrooms/:groupId/token`, `GET /classrooms/:groupId/sessions`, `POST /classrooms/sessions/:id/end` + socket `/classroom` |
| Онлайн-игра `/play`, `/play/:gameId`, `/my-games` | `features/Play/pages/*`, `pages/my-games-page` | `playApi` | `GET /play/presets`, `GET /play/me`, `GET/POST/DELETE /play/challenges`, `POST /play/challenges/:id/accept`, `GET /play/games[/:id]` + socket `/play` |
| Чат (drawer в AppShell) | `features/Chat` | `api/chat` | `GET /chat/contacts`, `GET/POST /chat/rooms`, `GET/POST /chat/rooms/:id/messages`, `POST /chat/rooms/:id/read`, `GET /chat/unread` + socket `/chat` |
| Уведомления (колокольчик) | `components/Notifications` | `api/notifications` | `GET /notifications`, `PATCH /notifications/:id/read`, `DELETE /notifications/:id` |
| Задачи `/puzzles` | `features/Chess/pages/PuzzlePage` | `api/puzzles` | `GET /puzzles/random`, `GET /puzzles/pick`, `POST /puzzles/attempt` |
| Rating climb / Survival | `features/Chess/pages/ratingClimbPage`, `SurvivalModePage` | `api/puzzles` (через `utils/fetchPuzzle`) | `GET /puzzles/random` |
| Blindfold `/blindfold` | `features/Blindfold` | — | без API, работает полностью на клиенте |
| Анализ `/analysis`, база `/book` | `features/Chess/pages/AnalysisPage`, `BookPage` | `api/chessDB` | `GET /chessdb/book/:fen`, `GET /chessdb/player/:name`, `POST /chessdb/games-by-history`; движок — Stockfish в браузере |
| Задачники `/books`, решение | `features/Digitizer/pages/PuzzleBooksPage`, `BookSolvePage` | `api/digitizer` | `GET /puzzle-books`, `GET /puzzle-books/:id`, `GET /puzzle-books/:id/stats` |
| Оцифровщик `/digitizer`, редактор книги | `features/Digitizer/pages/DigitizerPage`, `BookEditorPage` | `api/digitizer` | `POST /digitizer/digitize`, `GET /digitizer/tasks/:id`, `POST /digitizer/tasks/:id/course`, `PATCH /puzzle-books/:id`, `PUT /puzzle-books/:id/exercises/:exId` |
| Курсы (тренер) `/club/courses`, редактор | `features/CourseBuilder/pages/*` | `api/courses` | `GET/POST /courses`, `GET/PUT /courses/:id`, `PATCH /courses/:id/status`, `GET /courses/:id/progress/summary` |
| Мои курсы / плеер | `features/CoursePlayer/pages/*` | `api/courses` | `GET /courses/enrolled`, `GET /courses/:id`, `GET/POST /courses/:id/progress` |
| Назначение ДЗ / задач | `components/Homework/*` | `api/homework` | `POST /assignments`, `POST /assignments/puzzles`, `PATCH/DELETE /assignments/:id`, `GET /assignments` |
| Дашборд клуба `/club` | `features/console/OwnerDashboardPage` | `clubsApi` | `GET /clubs/overview` |
| Создать клуб `/create-club` | `pages/create-club-page` | `clubsApi` | `POST /clubs`, `GET /clubs/mine` |
| Участники `/club/members` | `features/console/MembersPage` | `clubsApi` | `GET /members`, `POST /members/invite`, `PATCH /members/:id/role`, `DELETE /members/:id` |
| Сайт клуба (редактор) `/club/site` | `features/console/ClubSitePagesPage`, `SiteBlockEditor` | `pagesApi` | `GET /site/pages`, `GET /site/pages/admin/:page`, `PUT/DELETE /site/pages/:page`, `POST /site/pages/:page/publish`, `POST /site/pages/generate` (AI) |
| Настройки `/club/settings` | `features/console/ClubSettingsPage` | `siteApi` | `GET /site/settings/admin`, `PATCH /site/settings` |
| Медиатека `/club/media` | `features/site/MediaLibrary` | `mediaApi` | `GET/POST /site/media`, `DELETE /site/media/:id` |
| Лиды `/club/leads` | `features/console/LeadsPage` | `leadsApi` | `GET /leads`, `PATCH /leads/:id` |
| Публичный сайт клуба | `pages/club-site/*` | `clubsApi`, `pagesApi`, `leadsApi` | `GET /clubs/by-slug/:slug`, `GET /clubs/by-slug/:slug/coaches/:uuid`, `GET /site/pages/:page?slug=`, `POST /clubs/by-slug/:slug/leads` |
| Лендинг, pricing, about, achievements | `pages/*` | — | статичные |

## 9. Сайт клуба и поддомены

- `features/clubs/clubHost.ts`: `clubSlugFromHost()` возвращает slug для хоста `<slug>.chess.motorcycles`: только один уровень, без зарезервированных `www/api/app/admin/…`. На apex и localhost возвращает `null`, поэтому код безопасен до выпуска wildcard-DNS. `clubSiteUrl(slug)` даёт ссылку на поддомен на нашем домене, иначе путь `/c/<slug>`.
- `App.tsx`: если есть `hostSlug` и путь `/`, рендерится `ClubSitePage slug={hostSlug}` без AppShell. Пути `/c/:slug[/:page]` работают везде.
- `ClubSitePage` (`pages/club-site/club-site-page.tsx`) загружает клуб по slug и опубликованные страницы (`home` + стандартные). `PageRenderer` (`features/site/PageRenderer.tsx`) рисует блоки `banner`, `heading`, `text`, `photo`, `gallery`, `slider`, `video`, `quote`, `divider`, `coaches`. Форма `TrialRequestForm` создаёт лид.
- `SiteSettingsContext` берёт брендинг по slug из `/c/<slug>` или `?club=<slug>` на `/login`; иначе берётся активный клуб.
- `clubStore.load()` на поддомене делает этот клуб активным, если пользователь в нём состоит.
- **Ограничение прода:** wildcard-сертификата и `server_name *.chess.motorcycles` в nginx пока нет, поэтому поддомены не открываются. Рабочий путь сейчас — `https://chess.motorcycles/c/<slug>`.

## 10. Сборка и деплой

- `npm run build` = `tsc -b && vite build`, результат в `build/`. Переменные `VITE_*` вшиваются при сборке; для прода в `.env.production` задан `VITE_API_URL=https://chess.motorcycles/api`.
- Плагин `seoPrerender` (`vite.config.ts`) после сборки пишет `build/<route>/index.html` с title/description/OG/JSON-LD для каждого маршрута из `shared/components/seo/routes.ts`. Боты получают мету без JS.
- Деплой — копирование `build/` в `/var/www/chess-school` (скрипта в репо нет). nginx отдаёт статику с SPA-fallback, `/assets/` кешируется на 30 дней (immutable).
- Защита от «белого экрана» после деплоя: при `vite:preloadError` (пропал старый чанк) страница один раз перезагружается (`main.tsx`).
- `vercel.json` (rewrite на `index.html`, кроме `api/`) остался от превью-деплоев на Vercel; прод его не использует.
- Pre-commit: husky + lint-staged (eslint --fix, prettier).

## 11. E2E-тесты

Каталог `e2e/`, конфиг `playwright.config.ts`. По умолчанию тесты идут **против прода** (`E2E_BASE_URL` переопределяет), Chromium, 2 воркера.

| Спека | Что проверяет |
|---|---|
| `smoke.spec.ts` | публичные маршруты открываются |
| `authed.spec.ts` | маршруты, требующие входа; токен через `E2E_TOKEN` (`backend/scripts/e2e-token.js`), без него тесты пропускаются |
| `board.spec.ts` | доска рендерится на шахматных страницах |
| `axe.contrast.spec.ts` | WCAG-контраст (axe-core) в светлой и тёмной теме |
| `toast.spec.ts` | ошибка API показывает MUI-тост |
| `club.spec.ts` | рендер публичного сайта клуба `/c/<slug>` |

Подробности запуска: `e2e/README.md`. Юнит/a11y-тесты: Vitest + jest-axe (`src/a11y.axe.test.tsx` и `*.test.tsx`).

## 12. Известные пробелы во фронте

| Пробел | Подтверждение в коде |
|---|---|
| **Нет UI оплаты.** Нет ни вызовов `/payments`, ни Stripe Checkout | grep по `payment`/`stripe` в `src/` находит только маркетинговые тексты, KPI «Payments» в `OwnerDashboardPage` и статус `pending_payment` в `types/Student.ts` |
| **Нет страницы `/payment-success`** (и cancel) | маршрута нет в `App.tsx` |
| **Ученик не может сам выбрать время или слот тренера.** Занятия создаёт только тренер | на `/schedule` кнопка «Create lesson» (`CreateLessonDialog`) видна только при `canViewCoach`; эндпоинтов слотов/бронирования нет |
| **Нет журнала посещаемости.** Отметки посещений и отчёта нет | есть только поле `attendanceCount` в типах сессий класса (`classroomApi.ts`) и `attendance` в KPI дашборда (`clubsApi.ts`); экрана журнала нет |
| **Нет входа через Google** | OAuth-кода во фронте нет |
| **Поддомены клубов не работают в проде** | нет wildcard TLS/nginx (см. §9) |
| **Мёртвый код** (нигде не импортируется) | `components/Profile/Dashboard.tsx` и всё, что тянет только он: `UpcomingLessonsWidget.tsx`, `HomeworkTodayWidget.tsx`, `MyCoachWidget.tsx`; также `components/Profile/EditProfileForm.tsx`, `components/Profile/index.ts` (barrel никто не импортирует); `components/NextLessonWidget/NextLessonWidget.tsx`; `components/CoachesBlock/CoachesBlock.tsx` + `CoachDialog.tsx` (в `PageRenderer.tsx` есть своя локальная `CoachesBlock`); `components/EventCard` (используется только мёртвыми виджетами); `components/PuzzleEditor/PuzzleEditor.tsx`; `shared/components/CustomTable`; `shared/components/PageTitle` |
| Опечатка в имени папки | `pages/students-shedule-page` (старый маршрут `/students-shedule` редиректит на `/schedule`) |
