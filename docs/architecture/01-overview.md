# 01. Обзор системы

> Срез на 2026-12-07. Все утверждения проверены по коду; пути даны относительно `/home/deployuser/chess-school/`.

## 1. Что это за продукт

**Debiut / chess.motorcycles** — мультиклубная SaaS-платформа для шахматных школ. Один инстанс обслуживает много клубов (мультиарендность через `clubId` в данных и заголовок `X-Club-Id` в запросах).

Что умеет платформа:

| Область | Что есть |
|---|---|
| Клубы | создание клуба (`/create-club`), участники и клубные роли (owner/admin/manager/trainer/student/parent), настройки, медиатека, дашборд владельца |
| Тренеры | каталог тренеров, заявки «стать тренером» (модерация ADMIN), запросы ученик → тренер |
| Ученики и группы | список учеников, запись на курс (контракт), группы |
| Расписание | занятия `ScheduleV2` (индивидуальные / групповые / по курсу) |
| Домашние задания | задания (`Assignment`), сдача (`Submission`) текстом/скриншотом, проверка тренером |
| Курсы | конструктор курсов из блоков (текст, партии, задачи) + плеер с прогрессом |
| Задачи | тактика (случайная, рейтинговый подъём, выживание), «вслепую», задачники |
| Оцифровка PDF | Python-сервис превращает PDF-задачник в набор позиций/решений → задачник или курс |
| Онлайн-игра | лобби, вызовы, партии с часами (socket.io `/play`, состояние в Redis) |
| Интерактивный класс | общая доска + видео (LiveKit) + чат урока (socket.io `/classroom`) |
| Чат | личные/групповые комнаты (socket.io `/chat`) |
| Сайты клубов | публичный сайт из блоков (`/c/<slug>` или `<slug>.chess.motorcycles`), AI-генерация страниц |
| Лиды | форма «пробное занятие» на сайте клуба → CRM-список лидов в кабинете |
| Анализ | доска анализа со Stockfish (в браузере, WebWorker), база дебютов/партий |

## 2. Роли

Два уровня ролей.

**Платформенные роли** (`User.roles`): `USER`, `COACH`, `ADMIN`. На фронте они сводятся к аудиториям меню: guest, student (любой вошедший USER), coach (COACH/ADMIN), admin. Код: `new-front/src/components/AppShell/navigation.ts`.

**Клубные роли** (`ClubMembership.role`): `owner > admin > manager > trainer > student = parent`. Права (`billing`, `manageRoles`, `manageMembers`, `manageSite`, `manageLeads`, `teach`, `schedule`) зеркалируются на бэке и фронте: `backend/v2/utils/clubPermissions.js` ↔ `new-front/src/features/clubs/permissions.ts`.

| Кто | Что делает |
|---|---|
| Гость | лендинг, тарифы, каталог тренеров, публичные тренажёры (задачи, анализ, база), сайт клуба, заявка на пробное |
| Ученик | расписание и ДЗ, мои курсы, задачники, онлайн-игра, мои занятия/класс, чат, профиль |
| Тренер | ученики, группы, лиды, занятия, проверка ДЗ, курсы, оцифровщик, класс |
| Владелец / админ клуба | всё тренерское + участники и роли, сайт, медиатека, настройки, дашборд |
| ADMIN платформы | модерация заявок тренеров, «просмотр как роль» |

## 3. Диаграмма контекста (C4, уровень 1)

```mermaid
flowchart LR
    guest["Гость / родитель<br/>браузер"]
    student["Ученик"]
    coach["Тренер / владелец клуба"]
    admin["ADMIN платформы"]

    platform[["Chess School Platform<br/>chess.motorcycles"]]

    stripe["Stripe<br/>платежи — отключено"]
    smtp["SMTP-почта<br/>сейчас заглушка в лог"]
    livekit["LiveKit Cloud<br/>видео в классе"]
    deepl["DeepL<br/>перевод профилей тренеров"]
    google["Google OAuth<br/>в коде не найден"]
    dns["Vercel DNS<br/>DNS-зона домена"]
    claude["Claude CLI<br/>генерация страниц сайта клуба"]

    guest --> platform
    student --> platform
    coach --> platform
    admin --> platform

    platform -->|"Checkout + webhook"| stripe
    platform -->|"письма верификации и уведомления"| smtp
    platform -->|"токены комнат, webhook"| livekit
    platform -->|"translateText"| deepl
    platform -.->|"не реализовано"| google
    dns -.->|"A-записи chess.motorcycles"| platform
    platform -->|"execFile claude -p"| claude
```

Примечания:
- **Stripe** — `backend/v2/routes/payment.routes.js`, `webhook.router.js`; без `STRIPE_SECRET_KEY` сервер стартует, а оплата отвечает 503 (коммит `6102873`).
- **SMTP** — `nodemailer`, переменные `PROD_MAIL_*`; сейчас заглушка: письма со ссылками пишутся в лог (коммит `c3fdb97`).
- **LiveKit** — `livekit-server-sdk`, `backend/v2/services/classroom/livekitWebhook.js`; на фронте `@livekit/components-react`.
- **DeepL** — `backend/v2/services/translate.service.js` (`DEEPL_AUTH_KEY`), вызывается из `coach.controller.js`.
- **Google OAuth** — ни во фронте, ни в бэке кода OAuth нет: вход только email + пароль.
- **Vercel DNS** — в коде нет. Есть только CORS-исключение для превью-деплоев Vercel (`backend/config/cors.js`). Для wildcard-сертификата `*.chess.motorcycles` понадобится DNS-01 через DNS-провайдера.
- **Claude CLI** — `backend/v2/services/siteGenerate.service.js` (`CLAUDE_BIN`): AI-генерация страниц сайта клуба (`POST /site/pages/generate`).
- Файлы медиатеки по умолчанию лежат в PostgreSQL (`mediablobs`); S3/R2 подключается переменными (`backend/v2/services/storage/index.js`).

## 4. Диаграмма контейнеров (C4, уровень 2)

```mermaid
flowchart TB
    browser["Браузер<br/>React SPA, Vite build<br/>Stockfish WebWorker"]

    subgraph server["VPS chess.motorcycles"]
        nginx["nginx<br/>TLS, статика /var/www/chess-school"]
        subgraph pm2["PM2 cluster chess-cluster, 4 процесса"]
            api["Node.js API<br/>Express /api/v2<br/>socket.io /chat /play /classroom"]
        end
        pg[("PostgreSQL<br/>Prisma 7")]
        redis[("Redis<br/>живые партии, socket.io adapter")]
        digitizer["chess-pdf-digitizer<br/>FastAPI в Docker<br/>127.0.0.1:8100"]
    end

    livekit["LiveKit Cloud"]
    ext["Stripe / SMTP / DeepL"]

    browser -->|"HTTPS: статика"| nginx
    browser -->|"HTTPS /api, WSS /socket.io"| nginx
    nginx -->|"proxy 127.0.0.1:3000"| api
    api --> pg
    api --> redis
    api -->|"HTTP + JWT, DIGITIZER_URL"| digitizer
    api -->|"токены, webhook"| livekit
    browser -->|"WebRTC видео"| livekit
    api --> ext
```

Подробнее о слоях бэка, авторизации, realtime и деплое: [03-backend.md](03-backend.md).

## 5. Репозитории

| Каталог | Что внутри |
|---|---|
| `new-front/` | SPA на React 18 + Vite 6 + TypeScript + MUI 6. Роутер `src/App.tsx`, фичи `src/features/*`, страницы `src/pages/*`, API `src/api/*`, переводы `public/locales/{en,pl,uk}`, e2e на Playwright. Подробно: [05-frontend.md](05-frontend.md) |
| `backend/` | Node 20 + Express 4 + Prisma 7 (PostgreSQL) + ioredis + socket.io. `server.js`, `v2/{routes,controllers,services,repositories,domain,middleware,utils,lib}`, `sockets/*.sockets.js`, `prisma/schema.prisma` + migrations, `scripts/` (create-admin, e2e-token, `legacy-mongo/` — разовые скрипты миграции из Mongo), `ecosystem.config.js` (PM2), `docs/` |
| `chess-pdf-digitizer/` | Python 3 + FastAPI + PyMuPDF + OpenCV + python-chess + Tesseract. `app.py` (API: `POST /api/v1/digitize`, `GET /api/v1/tasks/{id}`, `/download/...`, `/health`), `core/` (распознавание доски, фигур, решений, PGN), `Dockerfile` (uvicorn, 1 worker: задачи хранятся в памяти процесса) |

## 6. Технологический стек

| Слой | Технологии |
|---|---|
| Фронтенд | React 18, TypeScript 5.6, Vite 6, React Router 7, MUI 6 + Emotion, SCSS, Zustand 5, axios, socket.io-client 4, i18next (http backend), react-hook-form, chess.js, react-chessboard, Stockfish 16 (WASM в WebWorker), LiveKit components, react-big-calendar, dayjs, react-helmet-async |
| Тесты фронта | Vitest + Testing Library + jest-axe; Playwright + axe-core (e2e) |
| Бэкенд | Node 20, Express 4, Prisma 7 (`@prisma/adapter-pg`), PostgreSQL, ioredis, socket.io 4 + `@socket.io/redis-adapter`, JWT (HttpOnly cookie), bcrypt, helmet, express-rate-limit, joi / express-validator, multer, sharp, nodemailer, stripe, livekit-server-sdk, deepl-node, @aws-sdk/client-s3, i18next |
| Оцифровщик | Python, FastAPI, uvicorn, PyMuPDF, OpenCV, numpy, python-chess, pytesseract, PyJWT |
| Инфраструктура | VPS, nginx (TLS), PM2 cluster (4 инстанса), Docker (digitizer), LiveKit Cloud |

## 7. Текущее состояние продакшена

| Пункт | Состояние |
|---|---|
| Домен | `https://chess.motorcycles` (+ `www`, `api`) — один `server` в `/etc/nginx/sites-enabled/chess-school` |
| Статика | `/var/www/chess-school` (копия `new-front/build`), SPA-fallback `try_files $uri /index.html`, `/assets/` кешируется на 30 дней |
| API / сокеты | `/api/` и `/socket.io/` → `127.0.0.1:3000` (PM2 `chess-cluster`) |
| Сборка фронта | `VITE_API_URL=https://chess.motorcycles/api` (клиент сам добавляет `/v2`) |
| БД | только PostgreSQL. MongoDB удалена (merge `pg-only`, коммит `45425da`); `MONGO_URI` остался лишь в `backend/scripts/legacy-mongo/` |
| Платежи | Stripe выключен (нет ключа → 503 на оплату); UI оплаты во фронте нет |
| Почта | заглушка: письма пишутся в лог со ссылками |
| Сайты клубов на поддоменах | код готов (`clubHost.ts`, CORS для `https://<slug>.chess.motorcycles`), но wildcard DNS/TLS ещё не выпущен: в nginx нет `*.chess.motorcycles`. Пока работает только путь `/c/<slug>` |
| Оцифровщик | Docker, слушает `127.0.0.1:8100`, бэк ходит по `DIGITIZER_URL` |
| Медиа | драйвер `db` (байты в PG); S3/R2 не настроен |

## 8. Как читать документацию

1. **01-overview.md** (этот файл) — общая картина.
2. [02-data-model.md](02-data-model.md) — модель данных PostgreSQL (Prisma-схема, домены, связи).
3. [03-backend.md](03-backend.md) — слои бэкенда, авторизация, мультиарендность, realtime, интеграции, деплой.
4. [04-processes.md](04-processes.md) — бизнес-процессы (sequence-диаграммы): регистрация, запись на курс, занятие, ДЗ, лиды, оцифровка и т. д.
5. [05-frontend.md](05-frontend.md) — устройство SPA: роутинг, состояние, API-слой, страницы, деплой, пробелы.

## 9. Глоссарий

| Термин | Значение | Где в коде |
|---|---|---|
| **Клуб** | арендатор платформы: шахматная школа со своими участниками, контентом, сайтом и slug | модель `Club`, `ClubMembership`; заголовок `X-Club-Id` |
| **Клубная роль** | роль участника внутри клуба (owner…parent), задаёт права | `features/clubs/permissions.ts` |
| **Контракт (TrainingContract)** | запись ученика на курс у тренера: снимок цены и пакета занятий, статус (`pending_payment`, …), прогресс. Уникален по паре (ученик, курс) | `prisma/schema.prisma` → `TrainingContract` |
| **Лид** | заявка с публичного сайта клуба («пробное занятие»), обрабатывается в кабинете `/club/leads` | модель `Lead`, `features/leads/*` |
| **Группа** | набор учеников клуба у тренера; к ней привязываются занятия и групповой класс | модель `Group`, `/groups` |
| **Занятие (ScheduleV2)** | урок в расписании: дата, длительность, тренер, контекст `contextType` + `contextRefId` (ученик / группа / курс), опционально `contractId` | модель `ScheduleV2`, `/schedule` |
| **ДЗ** | домашнее задание (`Assignment`: текст или набор задач) и его сдача (`Submission`) с проверкой тренером | `/assignments`, `/submissions` |
| **Класс (интерактивный класс)** | онлайн-урок в реальном времени: общая доска, видео LiveKit, чат, «руки», решение задач; сессия `ClassroomSession` | `features/Classroom`, `/classrooms`, socket `/classroom` |
| **Задачник (PuzzleBook)** | набор упражнений, обычно из оцифрованного PDF | `/puzzle-books`, `features/Digitizer` |
| **Курс** | учебный материал из блоков (текст, партия, задачи) с прогрессом `CourseProgress` | `features/CourseBuilder`, `features/CoursePlayer` |
| **Режим Learn / Coach** | два режима бокового меню; Coach доступен только COACH/ADMIN | `components/AppShell/ViewContext.tsx` |
