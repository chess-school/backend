# 04. Бизнес-процессы

> Состояние на 2026-12-07. Архитектура, права и интеграции описаны в [03-backend.md](03-backend.md), модели и поля в [02-data-model.md](02-data-model.md).
> Все пути начинаются с `/api/v2`. На диаграммах участник `API` означает Express-приложение (контроллер вместе с сервисом и репозиторием), `DB` — PostgreSQL через Prisma.

Обозначения участников: Guest (гость), Student (ученик), Coach (тренер), ClubOwner (владелец клуба), Admin (глобальный ADMIN), Front (SPA `new-front`), API, DB, Redis, внешние сервисы.

---

## 1. Регистрация, подтверждение email, вход

Код: `v2/controllers/auth.controller.js`, `v2/utils/email/*`, `v2/utils/accessToken.js`.

```mermaid
sequenceDiagram
    actor G as Guest
    participant F as Front
    participant A as API
    participant D as DB
    participant M as SMTP или MAIL STUB
    G->>F: форма регистрации
    F->>A: POST /auth/register {firstName, lastName, email, password}
    A->>D: findByEmail
    alt email занят
        A-->>F: 400 userExistsError
    else новый
        A->>D: create User roles=[USER], verificationToken, аватар ui-avatars
        A->>D: create PlayerV2
        A->>M: письмо со ссылкой FRONTEND_BASE_URL/verify-email?token=...
        A-->>F: 201 {email}
    end
    loop страница «проверьте почту»
        F->>A: GET /auth/check-verification?email=
        A-->>F: {emailVerified}
    end
    G->>F: переходит по ссылке из письма
    F->>A: GET /auth/verify-email?token=
    A->>D: markEmailVerified
    A-->>F: 200
    G->>F: логин
    F->>A: POST /auth/login {email, password}
    A->>D: findByEmailForAuth и bcrypt compare
    alt неверно или email не подтверждён
        A-->>F: 400
    else ок
        A->>D: sessionTokenVersion += 1
        A-->>F: 200 {token, user{uuid, roles}} и Set-Cookie accessToken (HttpOnly, 6h)
    end
```

- Повторная отправка письма: `POST /auth/resend-verification` генерирует новый токен. Если email не найден, ответ всё равно «если email существует — отправлено».
- Пока SMTP не настроен (prod без `PROD_MAIL_USER/PASS`), письмо не отправляется, а ссылка пишется в `pm2 logs` строкой `[MAIL STUB]`.
- Каждый вход отзывает предыдущие токены (одна сессия на пользователя). `POST /auth/logout` только чистит cookie.
- Неудачные попытки ограничены 10 за 15 минут на IP (`authLimiter`).

---

## 2. Заявка «стать тренером» (USER → COACH)

Код: `v2/services/coachApplication.service.js`, маршруты `/coaches/applications*`.

```mermaid
sequenceDiagram
    actor U as Student (USER)
    actor AD as Admin
    participant F as Front
    participant A as API
    participant D as DB
    U->>F: форма заявки
    F->>A: POST /coaches/applications {motivation, headline, experience, specializations, fideProfile, sourceLang}
    A->>D: уже COACH? есть pending?
    alt да
        A-->>F: 409 ALREADY_COACH или APPLICATION_PENDING
    else нет
        A->>D: create CoachApplication status=pending (club из resolveClub, если есть)
        A->>D: Notification COACH_APPLICATION всем ADMIN
        A-->>F: 201
    end
    AD->>F: экран заявок
    F->>A: GET /coaches/applications?status=pending
    AD->>F: решение
    F->>A: PATCH /coaches/applications/:id {status, adminNote}
    alt approved
        A->>D: User.roles += COACH
        A->>D: upsert Coach из данных заявки, isVerified=true
    end
    A->>D: CoachApplication status, decidedAt, decidedBy
    A->>D: Notification COACH_APPLICATION_DECIDED заявителю
    A-->>F: 200
```

Статусы CoachApplication: `pending → approved | rejected`, решение окончательное (повторно решить нельзя, ответ 409). После отказа можно подать новую заявку.

Есть и другие пути к роли COACH. Админ может выдать её напрямую через `PATCH /admin/users/roles`, а `PATCH /admin/users/verify-coach` только верифицирует профиль уже существующего тренера. Кроме того, роль автоматически получает создатель клуба или приглашённый тренер клуба (см. раздел 14 и [03-backend.md §4.4](03-backend.md#44-известные-пробелы-в-правах)).

---

## 3. Заявка ученика тренеру → одобрение → TrainingContract

Код: `v2/services/coachRequest.service.js`, `v2/services/student.service.js` (`enrollStudent`). Подробности в [COACHES_API](../COACHES_API.md).

```mermaid
sequenceDiagram
    actor S as Student
    actor C as Coach
    participant F as Front
    participant A as API
    participant D as DB
    S->>F: «Записаться» на карточке тренера
    F->>A: POST /coaches/:coachId/requests {experience, goals}
    A->>D: Coach существует и isVerified? не сам себе?
    A->>D: есть живой контракт или pending-заявка?
    alt уже ученик или заявка висит
        A-->>F: 409 ALREADY_STUDENT или REQUEST_PENDING
    else
        A->>D: create CoachRequest pending
        A->>D: Notification COACH_REQUEST тренеру
        A-->>F: 201
    end
    C->>F: входящие заявки
    F->>A: GET /coaches/me/requests
    C->>F: одобрить (опционально выбрать курс)
    F->>A: PATCH /coaches/me/requests/:id {status: approved, courseId?}
    alt approved
        opt courseId не передан
            A->>D: найти или создать курс «Individual lessons» (price 0, draft)
        end
        A->>D: enrollStudent создаёт TrainingContract (бесплатно active, платно pending_payment)
    end
    A->>D: updateIfPending CoachRequest (защита от гонки)
    A->>D: Notification COACH_REQUEST_DECIDED ученику
    A-->>F: 200
```

Статусы CoachRequest: `pending → approved | rejected`. ADMIN видит и решает заявки любого тренера.

---

## 4. Ручная запись ученика персоналом

Код: `POST /students` → `student.service.enrollStudent`. Подробности в [STUDENTS_API](../STUDENTS_API.md).

```mermaid
sequenceDiagram
    actor C as Coach или Admin
    participant F as Front
    participant A as API
    participant D as DB
    C->>F: «Добавить ученика» (email или uuid, курс, группа, даты, статус)
    F->>A: POST /students
    A->>D: найти пользователя
    alt не зарегистрирован
        A-->>F: 404 USER_NOT_FOUND (ученик должен сначала зарегистрироваться)
    end
    A->>D: курс не archived и тренер его автор (ADMIN может передать coachId)
    A->>D: группа принадлежит тренеру и active
    A->>D: create TrainingContract status = payload.status или (price>0 ? pending_payment : active)
    opt указана группа
        A->>D: Group.members += student
    end
    A-->>F: 201 карточка ученика
```

Самозапись на опубликованный курс (`POST /courses/:courseId/enroll`, `enrollment.controller.js`) создаёт контракт с основным автором курса. Бесплатный курс сразу получает `active`, платный — `pending_payment`.

---

## 5. Статусы TrainingContract

Переходы, которые меняет человек, задаёт `STATUS_TRANSITIONS` в `v2/services/student.service.js` (`PATCH /students/:uuid/enrollments/:id`). Обновление условное, по текущему статусу, поэтому параллельная правка получает 409 `CONCURRENT_UPDATE`. В `refunded` может перевести только ADMIN.

```mermaid
stateDiagram-v2
    [*] --> active : бесплатный курс или запись персоналом
    [*] --> pending_payment : платный курс
    [*] --> pending_approval : только явно персоналом
    pending_payment --> active : вебхук Stripe или вручную
    pending_payment --> pending_approval : вручную
    pending_payment --> cancelled : вручную
    pending_approval --> active : вебхук Stripe или вручную
    pending_approval --> cancelled : вручную
    active --> completed : вручную
    active --> cancelled : вручную
    active --> refunded : только ADMIN
    completed --> active : вручную
    completed --> refunded : только ADMIN
    cancelled --> active : вручную
    cancelled --> refunded : только ADMIN
    refunded --> [*]
```

- Удалить контракт (`DELETE`) можно, только если по нему нет успешного платежа (иначе 409 `HAS_PAYMENTS`). Вместе с контрактом удаляются неоплаченные платежи и будущие индивидуальные занятия, а членство в группе снимается, если его больше не держит другой контракт.
- «Живыми» для групп, расписания и заявок считаются `pending_payment`, `pending_approval` и `active`. Чат доступен ещё и при `completed`.
- Автоматических переходов по датам (`endDate` → completed) нет.

---

## 6. Покупка курса через Stripe

Код: `v2/controllers/payment.controller.js`. **Сейчас выключено**: `STRIPE_SECRET_KEY` пуст, оба эндпоинта отвечают 503 «Payments are disabled».

```mermaid
sequenceDiagram
    actor S as Student
    participant F as Front
    participant A as API
    participant D as DB
    participant ST as Stripe
    S->>F: записаться на платный курс
    F->>A: POST /courses/:id/enroll
    A->>D: TrainingContract pending_payment, priceAtPurchase
    A-->>F: 201 contract
    F->>A: POST /payments/create-checkout-session {contractId}
    alt нет STRIPE_SECRET_KEY
        A-->>F: 503 Payments are disabled
    else
        A->>D: контракт этого ученика в pending_payment
        A->>ST: checkout.sessions.create (metadata contractId, userId, courseId, club)
        ST-->>A: session.url
        A-->>F: {url}
        F->>ST: редирект на оплату
        ST-->>F: success_url /payment-success
        ST->>A: POST /payments/webhook (raw body, stripe-signature)
        A->>A: constructEvent проверяет подпись
        alt checkout.session.completed
            A->>D: upsert Payment succeeded (идемпотентно по payment_intent)
            A->>D: Notification PAYMENT_SUCCESSFUL
            alt сумма и валюта совпадают с priceAtPurchase
                A->>D: Contract pending_* становится active, startDate
                A->>D: Notification CONTRACT_APPROVED
            else
                A->>A: лог ошибки, контракт не активируется
            end
        else checkout.session.async_payment_failed
            A->>D: Notification PAYMENT_FAILED
        end
        A-->>ST: 200
    end
```

Статусы Payment: `pending | succeeded | failed`. Фактически вебхук создаёт только `succeeded`. Возвраты через Stripe не обрабатываются: `refunded` ставится вручную ADMIN-ом.

---

## 7. Создание занятия в расписании и уведомления

Код: `v2/controllers/schedule.controller.js`, `v2/services/lessonNotify.service.js`.

```mermaid
sequenceDiagram
    actor C as Coach
    participant F as Front
    participant A as API
    participant D as DB
    participant M as SMTP
    C->>F: новое занятие (individual или group, дата, длительность, ссылка, сообщение)
    F->>A: POST /schedule {eventType, contextId, notify, message, personalMessages}
    A->>D: профиль Coach есть?
    alt individual
        A->>D: живой контракт ученика с этим тренером?
    else group
        A->>D: группа тренера и active? участники
    end
    A->>D: create ScheduleV2 status=scheduled (contract, club)
    opt notify != false
        loop каждый получатель
            A->>D: Notification NEW_LESSON или NEW_GROUP_LESSON
            A->>M: письмо от имени тренера (Reply-To тренер)
        end
    end
    A-->>F: 201 событие и сводка {total, failed}
```

Расписание пользователя (`GET /schedule`) объединяет индивидуальные занятия, занятия его групп и занятия, где он тренер, с фильтром по `req.club`. Тип `LESSON_REMINDER` в enum есть, но планировщика напоминаний нет.

### Статусы ScheduleV2

```mermaid
stateDiagram-v2
    [*] --> scheduled : POST /schedule
    scheduled --> completed : PUT тренером
    scheduled --> cancelled : PUT тренером
    scheduled --> missed : PUT тренером
    completed --> scheduled : PUT (переходы не ограничены)
    cancelled --> scheduled : PUT
    missed --> scheduled : PUT
    scheduled --> [*] : DELETE (ДЗ отвязываются)
```

Статус меняется только вручную через `PUT /schedule/:id`, и допустим любой переход между четырьмя значениями. Ни завершение урока в классе, ни время занятия статус не меняют.

---

## 8. Членство в группах

Код: `v2/controllers/group.controller.js`, `student.service`.

```mermaid
sequenceDiagram
    actor C as Coach
    actor S as Student
    participant A as API
    participant D as DB
    C->>A: POST /groups {name, ...}
    A->>D: create Group coach=профиль, status active, club
    C->>A: POST /groups/:id/members {userUuid}
    A->>D: группа своя и active?
    A->>D: живой контракт ученика с тренером?
    alt нет
        A-->>C: 403 NOT_YOUR_STUDENT
    end
    A->>D: Group.members += student (атомарно, дубль даёт 409)
    A->>D: Contract.group = группа, из старой группы выйти, если её не держит другой контракт
    A->>D: Notification GROUP_INVITE
    A-->>C: 200
    S->>A: GET /coaches/me/groups или расписание видит групповые занятия
    C->>A: DELETE /groups/:id/members/:uuid
    A->>D: members -= student, Contract.group = null
```

Группа также назначается через запись или правку контракта (`groupId` в `/students`). Связь «контракт ↔ группа» и `Group.members` синхронизируются вручную в коде, без транзакции.

---

## 9. Онлайн-класс (LiveKit, посещаемость, вебхук)

Код: `v2/controllers/classroom.controller.js`, `v2/services/classroom/*`, `sockets/classroom.sockets.js`. Комната — это группа (`classroom-<groupId>`) или индивидуальный урок (`classroom-lesson-<eventId>`).

```mermaid
sequenceDiagram
    actor C as Coach
    actor S as Student
    participant F as Front
    participant A as API
    participant D as DB
    participant R as Redis
    participant LK as LiveKit
    C->>F: «Начать урок» из расписания
    F->>A: POST /classrooms/from-schedule/:eventId
    A->>D: событие, authorize (тренер, участник или ADMIN)
    A->>D: ensureLive ClassroomSession (одна live на событие)
    A->>D: joinAttendance(user, role)
    A-->>F: {sessionId, groupId=roomId, role}
    F->>A: POST /classrooms/:roomId/token
    alt LIVEKIT_* не заданы
        A-->>F: 503 LIVEKIT_NOT_CONFIGURED (доска работает без видео)
    else
        A-->>F: JWT LiveKit (2h, coach публикует экран и roomAdmin)
        F->>LK: подключение WebRTC
    end
    F->>A: socket /classroom join_class
    A->>R: состояние доски class:group:roomId
    C->>A: board:move, solve:start, control:grant, lesson:start
    A->>R: обновить под локом
    A-->>S: рассылка через Redis-адаптер
    S->>F: тот же путь, from-schedule и token с ролью student
    LK->>A: POST /classrooms/webhooks/livekit (подпись)
    A->>D: participant_joined или left обновляют attendance, room_finished завершает сессию
    C->>A: POST /classrooms/sessions/:id/end
    A->>D: ClassroomSession status=ended
```

Статусы ClassroomSession: `live → ended` (по кнопке тренера или по `room_finished`). На текущем сервере LiveKit не настроен.

---

## 10. Домашние задания

Код: `v2/services/homework.service.js`. Подробности в [HOMEWORK_API](../HOMEWORK_API.md).

```mermaid
sequenceDiagram
    actor C as Coach
    actor S as Student
    participant A as API
    participant D as DB
    alt ДЗ к занятию
        C->>A: POST /assignments {scheduleId, description, dueDate}
        A->>D: занятие тренера, контекст individual/group/course_wide даёт student/group/course
        A->>D: create Assignment (одно на занятие, дубль даёт 409)
    else ДЗ по задачнику
        C->>A: POST /assignments/puzzles {contextType, contextRefId, puzzleBookId, puzzleTarget, plan}
        A->>D: create Assignment kind=puzzles
    end
    A->>D: Notification NEW_ASSIGNMENT адресатам
    S->>A: GET /assignments/my
    S->>A: PUT /assignments/:id/submission (contentText, file до 5 МБ)
    A->>D: ДЗ адресовано ученику? не approved?
    A->>D: upsert Submission status=submitted (картинка байтами в БД)
    A->>D: Notification SUBMISSION_RECEIVED тренеру
    C->>A: GET /submissions/review?status=submitted
    C->>A: PATCH /submissions/:id/review {status, comment}
    A->>D: Submission approved или needs_revision
    A->>D: Notification SUBMISSION_REVIEWED
```

Статусы Submission: `submitted → approved | needs_revision`, после `needs_revision` возможна повторная сдача (снова `submitted`). После `approved` сдать заново нельзя.

---

## 11. Решение задач и рейтинг

Код: `v2/controllers/puzzle.controller.js`, `v2/utils/puzzleRatingCalculator.js` (Elo), `v2/controllers/puzzleBook.controller.js`.

```mermaid
sequenceDiagram
    actor S as Student
    participant F as Front
    participant A as API
    participant D as DB
    S->>F: раздел «Задачи»
    F->>A: GET /puzzles/random?minRating&maxRating&source&theme&exclude
    A->>D: случайная Puzzle (lichess по умолчанию, book только из опубликованных книг)
    A-->>F: задача
    F->>F: ученик решает, проверка ходов на клиенте
    F->>A: POST /puzzles/attempt {puzzleId, success}
    A->>D: рейтинг задачи (из БД) и User.puzzleRating
    A->>A: Elo, S=1 решено с первой попытки без подсказок, иначе 0
    A->>D: update User.puzzleRating (рейтинг задачи не меняется)
    A-->>F: {userRating, userDelta}
    opt задачник
        F->>A: POST /puzzle-books/:id/attempts
        A->>D: PuzzleAttempt (статистика книги, GET /puzzle-books/:id/stats для тренера)
    end
```

Решение проверяется на клиенте, сервер доверяет флагу `success`.

---

## 12. Онлайн-партия

Код: `v2/services/play/*`, `sockets/play.sockets.js`. Подробности в [PLAY_API](../PLAY_API.md).

```mermaid
sequenceDiagram
    actor P1 as Student A
    actor P2 as Student B
    participant A as API (REST и /play)
    participant R as Redis
    participant D as DB
    alt вызов
        P1->>A: POST /play/challenges {minutes, increment, rated, color, isPrivate, ratingRange}
        A->>D: LiveGame status=created
        P2->>A: POST /play/challenges/:id/accept
        A->>D: атомарно created становится active, цвета назначены
    else автоподбор
        P1->>A: socket seek {minutes, increment, rated, ratingRange}
        P2->>A: socket seek
        A->>R: очередь play:mm:queue, sweep раз в 2 с (диапазон +100 каждые 10 с)
        A->>D: createPairedGame сразу active
        A-->>P1: seek_state {gameId}
        A-->>P2: seek_state {gameId}
    end
    A->>R: saveState play:game:id, таймер отмены 30 с до первых ходов
    P1->>A: join_game, make_move {uci, ply}
    A->>R: withRedisLock, chess.js проверяет ход, часы сервера
    A->>R: saveState
    A-->>P2: ход через Redis-адаптер
    A--)D: write-behind не чаще раза в 1.5 с
    Note over A: конец партии: мат, пат, повторение, 50 ходов, материал, флаг по серверному таймеру, сдача, ничья, abort
    A->>D: LiveGame finished или aborted, winner, endReason
    opt рейтинговая и не aborted
        A->>D: Glicko-2 обоих в категории bullet/blitz/rapid/classical
    end
    A->>R: deleteState
    A-->>P1: game_over с ratingChanges
    A-->>P2: game_over с ratingChanges
```

Статусы LiveGame: `created → active → finished | aborted`, а также `created → aborted` (отмена вызова создателем). Реванш создаёт новый закрытый вызов со сменой цветов. Если соперник уже предложил реванш, вызов принимается сразу.

---

## 13. Чат тренер ↔ ученик

Код: `v2/services/chat.service.js`, `sockets/chat.sockets.js`. Подробности в [CHAT_API](../CHAT_API.md).

```mermaid
sequenceDiagram
    actor S as Student
    actor C as Coach
    participant A as API
    participant D as DB
    S->>A: GET /chat/contacts
    A->>D: связи через TrainingContract (pending_*, active, completed), ADMIN пишет любому
    S->>A: POST /chat/rooms {userId, context?}
    A->>D: canChat? найти или создать ChatRoom
    S->>A: socket /chat message:send {roomId, text, clientId}
    A->>D: ChatMessage
    A-->>S: message:new (комната user:id)
    A-->>C: message:new через Redis-адаптер
    C->>A: message:read {roomId}
    A->>D: readAt
    A-->>S: message:read
```

Чужая комната выглядит как несуществующая (404). Тип уведомления `NEW_MESSAGE` в enum есть, но не используется: о новых сообщениях узнают через `/chat/unread` и сокет.

---

## 14. Клуб: создание, участники, сайт, лиды

Код: `club.service.js`, `members.service.js`, `site.routes.js`, `sitePage.controller.js`, `siteGenerate.service.js`, `leads.controller.js`.

```mermaid
sequenceDiagram
    actor O as ClubOwner
    actor G as Guest
    participant F as Front или сайт клуба
    participant A as API
    participant D as DB
    participant CL as Claude API
    O->>A: POST /clubs {name, slug?, city, plan}
    A->>D: Club (уникальный slug, лимиты плана), ClubMembership owner
    A->>D: User.roles += COACH, upsert Coach (syncStaffCapability)
    O->>A: POST /members/invite {email, role} с X-Club-Id
    A->>D: пользователь существует? canAssignRole? членство active, для trainer/admin выдаётся COACH
    O->>A: POST /site/pages/generate {text, urls, document}
    A->>CL: Claude API (web_fetch по ссылкам), строгий JSON блоков
    CL-->>A: pages home/about/coaches/achievements
    A->>D: sanitizeBlocks и SitePage draft
    O->>A: PUT /site/pages/:slug, затем POST /site/pages/:slug/publish
    A->>D: SitePage published
    O->>A: PATCH /site/settings (бренд, тексты), POST /site/media (WebP, storage db или s3)
    G->>F: открывает slug.chess.motorcycles
    F->>A: GET /clubs/by-slug/:slug, GET /site/pages/:slug, GET /site/settings?slug=
    G->>F: форма «пробное занятие»
    F->>A: POST /clubs/by-slug/:slug/leads {name, email/phone, consent, who, level, coachUuid?}
    A->>A: honeypot company, 5 заявок в час на IP (в памяти воркера)
    A->>D: Lead status=new
    A->>D: Notification SYSTEM_ANNOUNCEMENT владельцу и тренеру
    O->>A: GET /leads, PATCH /leads/:id {status, note, lostReason}
```

### Статусы Lead

```mermaid
stateDiagram-v2
    [*] --> new : публичная форма
    new --> contacted
    contacted --> trial_scheduled
    trial_scheduled --> trial_done
    trial_done --> converted
    new --> lost
    contacted --> lost
    trial_scheduled --> lost
    trial_done --> lost
    converted --> [*]
    lost --> [*]
```

Диаграмма показывает задуманную воронку. В коде (`leads.controller.update`) **любой** статус можно поставить из любого, проверок переходов нет. `converted` не создаёт ни пользователя, ни членство, ни контракт.

### Статусы CoachRequest (и CoachApplication)

```mermaid
stateDiagram-v2
    [*] --> pending : ученик отправил заявку
    pending --> approved : тренер или ADMIN, создаётся TrainingContract
    pending --> rejected : тренер или ADMIN
    approved --> [*]
    rejected --> [*]
```

Решение принимается один раз (`updateIfPending`). После `rejected` можно отправить новую заявку. CoachApplication проходит те же статусы, решает ADMIN, при `approved` пользователь получает COACH и верифицированный профиль Coach.

---

## 15. Оцифровка PDF → задачник → задачи

Код: `v2/routes/digitizer.routes.js` (потоковый прокси), `v2/services/digitizer.service.js`, `puzzleBook.controller.syncFromTask`, `v2/services/bookPuzzle.service.js`. Микросервис: Docker `chess-pdf-digitizer`, `127.0.0.1:8100`.

```mermaid
sequenceDiagram
    actor C as Coach
    participant F as Front
    participant A as API
    participant DG as Digitizer (FastAPI)
    participant D as DB
    C->>F: загрузить PDF, диапазон страниц, страницы решений
    F->>A: POST /digitizer/digitize multipart (Authorization Bearer)
    A->>DG: поток req в POST /api/v1/digitize, тот же JWT
    DG-->>A: 202 {task_id}
    A-->>F: 202 {task_id}
    loop раз в 5 с (вне rate limit)
        F->>A: GET /digitizer/tasks/:taskId
        A->>DG: GET /api/v1/tasks/:id
        DG-->>F: статус и готовые главы
    end
    F->>A: POST /digitizer/tasks/:taskId/course
    A->>DG: скачать готовые PGN-главы
    A->>A: splitPgnGames и gameToExercise
    A->>D: найти или создать PuzzleBook (draft, club), addChapter атомарно для каждой новой главы
    A->>D: syncBookPuzzles: Puzzle с id book-exerciseId для упражнений с легальным решением
    A-->>F: {exercisesCount, added, chapters, complete, puzzles {published, skipped}}
    C->>A: PATCH /puzzle-books/:id {status: published}
    A->>D: book published, задачи видны ученикам
```

Ответ 401 от микросервиса (рассинхрон `JWT_SECRET` или отсутствие Bearer-заголовка) прокси отдаёт как 502. Импорт можно повторять: уже импортированные главы пропускаются.

---

## Пробелы в процессах

1. **Роль тренера в обход модерации**: создание клуба или приглашение в клуб с ролью trainer/admin сразу даёт глобальную COACH без CoachApplication. Отзыва роли при выходе из клуба нет.
2. **Оплата выключена** (нет Stripe-ключей). Платные курсы оставляют контракты в `pending_payment` навсегда, если персонал не переведёт их вручную. Возвраты Stripe и `checkout.session.expired` не обрабатываются, `Payment.pending/failed` не создаются.
3. **`pending_approval` нигде не выставляется автоматически**: статус есть в модели и переходах, но процесса одобрения нет.
4. **Расписание без автоматики**: нет напоминаний (`LESSON_REMINDER` не используется), нет автоперехода в `completed` или `missed`, завершение урока в классе не меняет статус занятия. Переходы статусов не ограничены. Тип `course_wide` поддержан моделью и ДЗ, но создать такое занятие через API нельзя (валидатор разрешает только `individual` и `group`).
5. **Лиды**: переходы статусов не проверяются, `converted` не превращает лида в пользователя или ученика. Уведомление использует `SYSTEM_ANNOUNCEMENT`, отдельного типа нет. Антиспам по IP обходится подменой `X-Forwarded-For` и работает в памяти воркера.
6. **Права в клубе**: admin и manager по `clubPermissions` должны управлять сайтом и лидами, но гарды пускают только owner (медиа пускают owner и trainer).
7. **Приглашение в клуб** работает только для уже зарегистрированных email, писем-приглашений и статуса `invited` в процессе нет. Ручная запись ученика (`POST /students`) так же требует регистрации заранее.
8. **ДЗ по задачнику**: `contextRefId` не проверяется на принадлежность тренеру (ученик или группа могут быть чужими). ДЗ с контекстом `course` никого не уведомляет.
9. **Задачи**: правильность решения определяет клиент (`success`), рейтинг можно накрутить.
10. **Сессии**: одна активная сессия на пользователя, logout не отзывает токен, нет сброса пароля и refresh-токена.
11. **Уведомления** не приходят в реальном времени (только опрос), `NEW_MESSAGE` не создаётся. Письма уходят только при подтверждении email и создании урока, а пока SMTP не настроен, вместо них работает заглушка в логе.
12. **Класс без видео** на текущем сервере (LiveKit не настроен). Лимит `/api` (150 запросов за 15 минут на IP) распространяется и на вебхуки LiveKit.
13. **Кластер**: таймеры флага живут в памяти одного воркера (после рестарта флаг фиксируется только при следующем обращении к партии). Откат socket.io на polling без sticky sessions ломается.
14. **Нет транзакций** в многошаговых операциях: запись с группой, удаление контракта, одобрение заявки (контракт создаётся раньше, чем фиксируется решение), смена группы. Частичный сбой оставляет рассинхрон `Group.members` и `TrainingContract.group`.
15. **Легаси-чат** `/conversations` (ConversationV2/MessageV2) доступен только на чтение и ничем не наполняется.
