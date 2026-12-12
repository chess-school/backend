# 03. Архитектура бэкенда

> Состояние на 2026-12-07, ветка `main` (после слияния `pg-only`: MongoDB удалена, только PostgreSQL).
> Пути указаны относительно `backend/`. Поля моделей здесь не перечисляются, они описаны в [02-data-model.md](02-data-model.md).
> Бизнес-процессы с диаграммами последовательностей вынесены в [04-processes.md](04-processes.md).

Стек: Node 20, Express 4, Prisma 7 (driver adapter `@prisma/adapter-pg`) поверх PostgreSQL 16, Redis (ioredis), socket.io 4 с `@socket.io/redis-adapter`, i18next (en/uk/pl), express-validator. Точка входа: `server.js`, прикладной код лежит в `v2/`.

---

## 1. Слоистая архитектура

```mermaid
flowchart LR
    C[Клиент SPA / сайт клуба] -->|HTTPS| N[nginx]
    N -->|/api/*| G[server.js<br/>глобальные middleware]
    N -->|/socket.io/*| S[socket.io<br/>namespaces /chat /play /classroom]
    G --> R[v2/routes/*.routes.js<br/>маршрут + validate]
    R --> M[v2/middleware<br/>authV2, optionalAuth,<br/>resolveClub, role, upload]
    M --> CT[v2/controllers/*.controller.js]
    CT --> SV[v2/services/*]
    CT -. часть модулей идёт напрямую .-> RP
    SV --> RP[v2/repositories/*.repo.js]
    S --> SV
    RP --> P[(Prisma Client<br/>v2/lib/prisma.js)]
    P --> PG[(PostgreSQL)]
    SV --> RD[(Redis<br/>состояние партий и уроков,<br/>локи, очередь подбора)]
    S <--> RD
    SV --> EXT[Внешние сервисы<br/>Stripe, SMTP, LiveKit, DeepL,<br/>digitizer, S3, claude CLI]
```

Слои на деле соблюдаются не строго:

- **Routes** (`v2/routes/*.routes.js`) объявляют пути, цепочку middleware и валидацию (`express-validator` через `v2/middleware/validate.js`, местами старый `validateRequest.js`). Каждый роутер оборачивается в `withErrorHandling` (`v2/utils/withErrorHandling.js`), который заворачивает последний обработчик маршрута в `errorHandlerV2`.
- **Controllers** разбирают `req` и формируют ответ. Многие модули (schedule, group, enrollment, course, payment, leads, puzzle, puzzleBook, admin) держат бизнес-логику прямо в контроллере и обращаются к репозиториям без сервиса.
- **Services** (`v2/services/`) есть у сложных доменов: student, coachRequest, coachApplication, homework, chat, club, members, play, classroom, media/storage, digitizer, site.
- **Repositories** (`v2/repositories/*.repo.js`) работают единственными «швами» к Prisma. Они возвращают объекты в бывшем Mongo-формате (`_id`, вложенные `progress.percentage` и т.п.) и поддерживают Mongo-подобные фильтры (`{ status: { $in: [...] } }`), чтобы код контроллеров не переписывался после миграции. Комментарии вида `// шов tenant (mongo|pg по TENANT_DB)` устарели: флагов `*_DB` больше нет.
- **Prisma**: один `PrismaClient` на процесс, создаётся лениво (`v2/lib/prisma.js`), размер пула задаёт `PG_POOL_MAX` (по умолчанию 10, при 4 воркерах это 40 соединений).
- Идентификаторы: 24-hex строки в формате ObjectId (`v2/lib/id.js`), поэтому в валидаторах остался `isMongoId()`. Публичный идентификатор пользователя: `uuid`.

### Жизненный цикл HTTP-запроса (`server.js`)

Порядок подключения такой:

1. `dotenv` с `override: true`: значения из `.env` перекрывают переменные, которые PM2 берёт из `ecosystem.config.js`.
2. `app.set('trust proxy', 1)`: `req.ip` и `req.secure` берутся из заголовков nginx.
3. `helmet` с выключенным CSP (CSP задаёт nginx) и `crossOriginResourcePolicy: cross-origin`.
4. `cors(corsOptions)` из `config/cors.js`. Разрешены localhost:3001/3002/5173, `CORS_ORIGINS`, поддомены `https://<slug>.chess.motorcycles` и Vercel-превью; запросы без Origin тоже проходят. Чужой origin отклоняется «мягко», без 500.
5. `/api/v2/payments/webhook`: `express.raw` и `webhook.router.js`. Маршрут подключён **до** `express.json` и до rate limit.
6. `express.json()` и `express.urlencoded()`.
7. `apiLimiter` на `/api`: 150 запросов за 15 минут с одного IP. Опрос `GET /v2/digitizer/tasks/:id` в лимит не считается.
8. `authLimiter`: 10 неудачных попыток за 15 минут на `/api/v2/auth/{login,register,resend-verification}` (в списке остались и несуществующие пути `/api/auth/*`).
9. `i18nextMiddleware` (`config/i18n.js`): язык берётся из `Accept-Language`, доступны en/uk/pl, переводы лежат в `locales/<lng>/translation.json`. Обработчики получают `req.t`.
10. `GET /api/ping` для keep-alive.
11. `app.use('/api/v2', v2/routes/index.js)`: в роутерах работают authV2 / optionalAuth / resolveClub / role / validate, затем контроллер.
12. `errorHandlerV2.middleware` ловит ошибки, возникшие до контроллера (например, битый JSON).
13. socket.io: `sockets/game.sockets.js` создаёт сервер и Redis-адаптер, затем подключаются `/chat`, `/play`, `/classroom`.
14. `server.listen(PORT, HOST)` с `HOST=127.0.0.1` по умолчанию. `requestTimeout` = 30 минут, чтобы успевали загрузки больших PDF.

Ещё в `server.js` стоит `dns.setServers(['8.8.8.8'])`: DNS-резолвинг процесса жёстко направлен на Google DNS.

**Формат ошибок** (`v2/middleware/errorHandlerV2.js`): `{ msg, code, details? }`. `msg` переводится по ключу `api.errors.<CODE>`. Соответствие статусов:

| Источник | Статус |
|---|---|
| `ApiError` (`v2/utils/apiError.js`) | её собственный статус |
| Prisma P2002 | 409 DUPLICATE |
| Prisma P2025 | 404 |
| Prisma P2023/P2007, `PrismaClientValidationError` | 400 |
| Битый JSON | 400 MALFORMED_JSON |
| Всё остальное | 500 INTERNAL_ERROR, подробности только в логе |

---

## 2. Карта модулей

Все пути REST начинаются с `/api/v2`. Подробное описание эндпоинтов есть в `docs/*_API.md`.

| Модуль | Маршрут(ы) | Controller | Service | Repository | Ответственность |
|---|---|---|---|---|---|
| auth | `/auth` — `routes/auth.routes.js` | `auth.controller.js` | (`utils/email/email.service.js`) | `user.repo`, `player.repo` | Регистрация, вход (JWT + cookie), выход, подтверждение email |
| users | `/users` — `user.routes.js` | `user.controller.js` | — | `user.repo` | Свой профиль, публичный профиль по uuid, аватар (загрузка отвечает 501) |
| admin | `/admin` — `admin.routes.js` | `admin.controller.js` | — | `user.repo`, `coach.repo` | Список пользователей, глобальные роли, верификация тренера (только ADMIN) |
| coaches | `/coaches` — `coach.routes.js`, `/auth/coaches-by-email` | `coach.controller.js`, `coachRequest.controller.js`, `coachApplication.controller.js` | `coachRequest.service`, `coachApplication.service`, `translate.service` | `coach.repo`, `coachRequest.repo`, `coachApplication.repo` | Каталог тренеров, свой профиль (автоперевод DeepL), заявки «стать тренером», заявки ученик→тренер. См. [COACHES_API](../COACHES_API.md) |
| students / enrollments | `/students` — `student.routes.js`; `/courses/:id/enroll`, `/my-training/contracts`, `/coaches/me/students` — `enrollment.routes.js` | `student.controller.js`, `enrollment.controller.js` | `student.service` | `trainingContract.repo`, `payment.repo`, `user.repo` | TrainingContract: ручная запись персоналом, самозапись, смена статусов. См. [STUDENTS_API](../STUDENTS_API.md) |
| groups | `/groups` — `group.routes.js`, `/coaches/me/groups` | `group.controller.js` | — | `group.repo`, `trainingContract.repo` | Группы тренера, добавление и удаление участников |
| schedule | `/schedule` — `schedule.routes.js` | `schedule.controller.js` | `lessonNotify.service` | `schedule.repo` | Занятия (ScheduleV2), уведомления и письма о новом уроке |
| courses | `/courses` — `course.routes.js`, `/coaches/me/courses` | `course.controller.js`, `courseProgress.controller.js` | `domain/courseContent.js` | `course.repo`, `courseProgress.repo` | Каталог и конструктор курсов, видимость, прогресс ученика |
| homework | `/assignments`, `/submissions` — `homework.routes.js` | `homework.controller.js` | `homework.service` | `assignment.repo`, `submission.repo` | ДЗ к занятию или по задачнику, сдача (текст + картинка до 5 МБ в БД), проверка. См. [HOMEWORK_API](../HOMEWORK_API.md) |
| puzzles | `/puzzles` — `puzzle.routes.js` | `puzzle.controller.js` | — (`utils/puzzleRatingCalculator.js`) | `puzzle.repo`, `user.repo` | Случайная задача и подборка, попытка с пересчётом Elo-рейтинга задач пользователя |
| puzzleBooks | `/puzzle-books` — `puzzleBook.routes.js` | `puzzleBook.controller.js` | `bookPuzzle.service` | `puzzleBook.repo`, `puzzleAttempt.repo`, `puzzle.repo` | Задачники из оцифрованных книг, правка упражнений, попытки, статистика |
| digitizer | `/digitizer` — `digitizer.routes.js` | прокси в роутере + `puzzleBook.controller.syncFromTask` | `digitizer.service` | `puzzleBook.repo` | Потоковый прокси PDF в микросервис, импорт PGN-глав в задачник |
| chessDB | `/chessdb` — `chessDB.routes.js` | `chessDB.controller.js` | — | `position.repo`, `game.repo` | Дебютная книга по FEN, партии игрока, поиск по истории ходов (публичный доступ) |
| play | `/play` — `play.routes.js` (логика прямо в роутере) + сокет `/play` | — | `services/play/*` (gameManager, challenge, matchmaking, clock, redis) | `liveGame.repo`, `user.repo` | Вызовы, лобби, автоподбор, партии с серверными часами, Glicko-2. См. [PLAY_API](../PLAY_API.md) |
| classroom | `/classrooms` — `classroom.routes.js` + сокет `/classroom` | `classroom.controller.js` | `services/classroom/*` | `classroomSession.repo`, `group.repo`, `schedule.repo` | Токен LiveKit, вход из расписания, посещаемость, вебхук LiveKit, общая доска |
| chat | `/chat` — `chatRoom.routes.js` + сокет `/chat`; `/conversations` — `chat.routes.js` (легаси) | `chatRoom.controller.js`, `chat.controller.js` | `chat.service`, `chatRealtime` | `chatRoom.repo`, `chatMessage.repo`, `conversation.repo`, `message.repo` | Личные сообщения тренер↔ученик. См. [CHAT_API](../CHAT_API.md) |
| notifications | `/notifications` — `notification.routes.js` | `notification.controller.js` | `notify.js` | `notification.repo` | Колокольчик: список, прочитано, удаление. Создаются только через `notify()` |
| clubs | `/clubs` — `club.routes.js` | `club.controller.js` | `club.service` | `club.repo`, `clubMembership.repo` | Создание клуба, мои клубы, сводка, публичная карточка по slug |
| members | `/members` — `members.routes.js` | `members.controller.js` | `members.service` | `clubMembership.repo` | Участники клуба: приглашение по email, смена роли, удаление |
| site | `/site` — `site.routes.js` | `site.controller.js`, `sitePage.controller.js`, `media.controller.js` | `sitePage.service`, `siteGenerate.service`, `media.service`, `storage/*` | `siteSettings.repo`, `sitePage.repo`, `media.repo` | Бренд и настройки сайта клуба, страницы из блоков, AI-генерация, медиатека |
| leads | `/clubs/by-slug/:slug/leads` (публичный), `/leads` — `leads.routes.js` | `leads.controller.js` | — | `leads.repo` | Заявки на пробное занятие с сайта клуба, воронка статусов |
| payments | `/payments` — `payment.routes.js`, `webhook.router.js` | `payment.controller.js` | — | `payment.repo`, `trainingContract.repo` | Stripe Checkout и вебхук (без ключа отвечает 503) |

Мёртвый и лишний код:

- `v2/services/notification.services.js` дублирует `notification.controller.js` и нигде не подключается.
- `routes/chat.routes.js` (`/conversations`) только читает ConversationV2/MessageV2, а записывать туда нечему.
- POST `/puzzles` закомментирован.
- `middleware/upload.js` (в корне) используется только в `user.routes`.

---

## 3. Диаграммы классов (по областям)

Модули показаны как классы с ключевыми методами. Стрелки означают «вызывает».

### 3.1. Обучение: тренеры, ученики, контракты, оплата

```mermaid
classDiagram
    class CoachApplicationService {
      submit(user, payload, club)
      list(user, filter, club)
      decide(user, id, status)
    }
    class CoachRequestService {
      createRequest(user, coachId, body, club)
      listCoachRequests(user, filter, club)
      decideRequest(user, id, status, courseId)
    }
    class StudentService {
      resolveScope(user)
      listStudents(scope, filters)
      getStudent(scope, uuid)
      enrollStudent(scope, payload)
      updateEnrollment(scope, uuid, id, payload)
      deleteEnrollment(scope, uuid, id)
    }
    class EnrollmentController {
      enrollInCourse()
      getMyContracts()
      getMyStudents()
    }
    class PaymentController {
      createCheckoutSession()
      handleStripeWebhook()
    }
    class GroupController {
      createGroup()
      addMemberToGroup()
      removeMemberFromGroup()
    }
    class Notify {
      notify(recipient, type, message)
      notifyMany(recipients, payload)
    }
    class TrainingContractRepo
    class CoachRepo
    class CoachRequestRepo
    class CoachApplicationRepo
    class CourseRepo
    class PaymentRepo
    class GroupRepo
    class UserRepo

    CoachApplicationService --> CoachApplicationRepo
    CoachApplicationService --> UserRepo : addRole COACH
    CoachApplicationService --> CoachRepo : upsertByUser
    CoachApplicationService --> Notify
    CoachRequestService --> CoachRequestRepo
    CoachRequestService --> StudentService : enrollStudent
    CoachRequestService --> CourseRepo : персональный курс
    CoachRequestService --> Notify
    StudentService --> TrainingContractRepo
    StudentService --> PaymentRepo
    StudentService --> GroupRepo
    StudentService --> CourseRepo
    EnrollmentController --> TrainingContractRepo
    EnrollmentController --> CourseRepo
    PaymentController --> TrainingContractRepo
    PaymentController --> PaymentRepo
    PaymentController --> Notify
    GroupController --> GroupRepo
    GroupController --> TrainingContractRepo
    GroupController --> Notify
```

### 3.2. Занятия, ДЗ, класс, задачи

```mermaid
classDiagram
    class ScheduleController {
      createScheduleEvent()
      getMySchedule()
      updateScheduleEvent()
      deleteScheduleEvent()
    }
    class LessonNotifyService {
      notifyLessonScheduled(event, coach, recipients)
    }
    class HomeworkService {
      createAssignment(user, payload, club)
      createPuzzleAssignment(user, payload, club)
      submitAssignment(user, id, payload, file)
      reviewSubmission(user, id, payload)
    }
    class ClassroomController {
      generateToken()
      enterFromSchedule()
      endSession()
      handleLivekitWebhook()
    }
    class ClassroomManager {
      authorize(roomId, user)
      state_in_Redis()
    }
    class LivekitWebhook {
      handleLivekitEvent(event)
    }
    class PuzzleBookController {
      syncFromTask()
      updateExercise()
      recordAttempt()
    }
    class DigitizerService {
      getTask(id, auth)
      loadChapterExercises(id, file, auth)
    }
    class BookPuzzleService {
      syncBookPuzzles(bookId)
      syncExercisePuzzle(book, ex)
    }
    class PuzzleController {
      getRandomPuzzle()
      recordAttempt()
    }
    class EmailService {
      sendEmail(to, subject, html)
      sendVerificationEmailV2()
    }

    ScheduleController --> LessonNotifyService
    LessonNotifyService --> EmailService
    LessonNotifyService --> Notify
    HomeworkService --> Notify
    ClassroomController --> ClassroomManager
    ClassroomController --> LivekitWebhook
    ClassroomController --> ClassroomSessionRepo
    LivekitWebhook --> ClassroomSessionRepo
    PuzzleBookController --> DigitizerService
    PuzzleBookController --> BookPuzzleService
    BookPuzzleService --> PuzzleRepo
    PuzzleController --> PuzzleRepo
    class Notify
    class ClassroomSessionRepo
    class PuzzleRepo
```

### 3.3. Реалтайм-игра и чат

```mermaid
classDiagram
    class PlaySockets {
      join_game()
      make_move()
      offer_draw()
      resign()
      seek()
      rematch()
    }
    class GameManager {
      activate(doc)
      load(gameId)
      move(gameId, userId, uci, ply)
      resign()
      abort()
      offerDraw()
      -finish(state, result)
      -applyRatings(state, winner)
    }
    class ChallengeService {
      createChallenge()
      acceptChallenge()
      cancelChallenge()
      rematch()
      createPairedGame()
    }
    class Matchmaking {
      seek(user, socketId, tc)
      cancel(userId)
      sweep()
    }
    class RedisPlay {
      saveState()
      loadState()
      withRedisLock(id, fn)
      getPubSub()
    }
    class GameClock
    class RatingCalculator {
      rateGame()
    }
    class ChatSockets {
      message_send()
      message_read()
      typing()
    }
    class ChatService {
      canChat()
      openRoom()
      sendMessage()
      markRead()
    }
    class ChatRealtime {
      emitToUsers()
    }
    PlaySockets --> GameManager
    PlaySockets --> Matchmaking
    PlaySockets --> ChallengeService
    Matchmaking --> ChallengeService : createPairedGame
    ChallengeService --> GameManager : activate
    GameManager --> RedisPlay
    GameManager --> GameClock
    GameManager --> RatingCalculator
    GameManager --> LiveGameRepo
    ChatSockets --> ChatService
    ChatService --> ChatRealtime
    ChatService --> ChatRoomRepo
    ChatService --> TrainingContractRepo : canChat
    class LiveGameRepo
    class ChatRoomRepo
    class TrainingContractRepo
```

### 3.4. Клубы и сайт

```mermaid
classDiagram
    class ClubService {
      createClub(ownerId, data)
      getUserClubs(userId)
      syncStaffCapability(userId, role, clubId)
    }
    class MembersService {
      listMembers(clubId)
      inviteByEmail(clubId, actorRole, email, role)
      changeRole(clubId, actorRole, userId, role)
      removeMember(clubId, actorRole, userId)
    }
    class ClubPermissions {
      can(role, cap)
      canManageMember(actor, target)
      canAssignRole(actor, role)
    }
    class LeadsController {
      createPublic()
      list()
      update()
    }
    class SitePageController {
      savePage()
      publishPage()
      generatePages()
    }
    class SiteGenerateService {
      generatePages()
    }
    class SitePageService {
      sanitizeBlocks()
      stripTags()
    }
    class MediaService {
      uploadMedia()
    }
    class Storage {
      put()
      remove()
      read()
    }
    MembersService --> ClubPermissions
    MembersService --> ClubService : syncStaffCapability
    ClubService --> UserRepo : addRole COACH
    ClubService --> CoachRepo : upsertByUser
    SitePageController --> SiteGenerateService
    SiteGenerateService --> SitePageService
    SitePageController --> SitePageService
    LeadsController --> SitePageService : stripTags
    LeadsController --> Notify
    MediaService --> Storage
    class UserRepo
    class CoachRepo
    class Notify
```

---

## 4. Аутентификация и права

### 4.1. Токен

- **Выдача**: `auth.controller.login`. Сначала проверяются пароль (bcrypt, `userRepo.comparePassword`) и `emailVerified`. Затем `userRepo.incrementSessionTokenVersion` и `jwt.sign({ id, roles, sessionTokenVersion, uuid, ver: 2 }, JWT_SECRET, { expiresIn: '6h' })`, алгоритм HS256 (по умолчанию в jsonwebtoken).
- **Транспорт** (`v2/utils/authCookie.js`): HttpOnly-cookie `accessToken` с параметрами `sameSite=strict`, `secure = req.secure`, `maxAge` 6 ч и `domain = COOKIE_DOMAIN`, если переменная задана (SSO между поддоменами клубов). Для совместимости токен дублируется в теле ответа. При чтении приоритет у `Authorization: Bearer`, затем cookie. В сокетах токен берётся из `handshake.auth.token`, затем из cookie.
- **Проверка** (`v2/utils/accessToken.js`, общая для REST и сокетов): подпись и срок, пользователь существует, `user.sessionTokenVersion === decoded.sessionTokenVersion`. Роли **берутся из БД**, а не из токена, поэтому смена ролей админом действует сразу. Ошибки: `TOKEN_REQUIRED`, `TOKEN_EXPIRED`, `TOKEN_INVALID`, `USER_NOT_FOUND`, `SESSION_REVOKED`. Сбой БД даёт 500, а не 401.
- **Отзыв**: каждый вход увеличивает `sessionTokenVersion`, и все ранее выданные токены перестают действовать. Получается **одна активная сессия на пользователя**: вход с другого устройства выкидывает первое. Logout (`POST /auth/logout`) только стирает cookie и версию не увеличивает, так что украденный токен живёт до истечения 6 ч.
- Тот же `JWT_SECRET` должен стоять у микросервиса digitizer: прокси передаёт ему `Authorization` пользователя как есть.

### 4.2. Middleware

| Файл | Что делает |
|---|---|
| `v2/middleware/authV2.middleware.js` | Обязательная аутентификация, заполняет `req.user = { id, uuid, roles }` |
| `optionalAuthV2.middleware.js` | То же, но без токена или с невалидным токеном обслуживает как гостя |
| `roleV2.middleware.js` | `roleMiddleware(['COACH','ADMIN'])`: пропускает, если у пользователя есть хотя бы одна из глобальных ролей |
| `resolveClubV2.middleware.js` | Ставится после auth. Клуб берётся из `X-Club-Id` или `?clubId`, без них выбирается клуб, где пользователь owner, иначе первое активное членство. Если пользователь не участник указанного клуба, ответ 403 `NOT_CLUB_MEMBER`. Выставляет `req.club`, `req.clubRole`, `req.membership`. `requireClub` требует определённого клуба (иначе 400) |

### 4.3. Две модели ролей

**Глобальные роли** `User.roles`: `USER`, `COACH`, `ADMIN`. Проверяются `roleMiddleware` и внутри сервисов (`isAdmin`). Кроме роли COACH, для работы тренеру нужен **профиль Coach**: без него сервисы отвечают `COACH_PROFILE_REQUIRED`. В каталоге видны только тренеры с `isVerified`.

**Клубные роли** `ClubMembership.role`, описаны в `v2/utils/clubPermissions.js`:

| Роль | Ранг | Капабилити |
|---|---|---|
| owner | 5 | billing, deleteClub, manageRoles, manageMembers, manageSite, manageLeads, teach, schedule |
| admin | 4 | всё перечисленное, кроме billing и deleteClub |
| manager | 3 | manageMembers, manageLeads, manageSite, schedule |
| trainer | 2 | teach, schedule |
| student, parent | 1 | — |

Управлять участником можно, только если ранг актёра строго выше ранга цели. Назначать роль owner нельзя. Обучающие роли (owner/admin/trainer) через `club.service.syncStaffCapability` автоматически получают глобальную роль **COACH** и профиль Coach.

**Где проверяется клубная роль:**

- `members.routes.js`: `requireCap('manageMembers' | 'manageRoles')` по clubPermissions.
- `leads.routes.js` и `site.routes.js` (настройки и страницы): локальный `requireOwner`, то есть `clubRole === 'owner'`.
- `site.routes.js` (медиа): `requireStaff`, то есть owner или trainer.
- Остальные модули используют `req.club` только как **фильтр** (курсы, каталог тренеров, задачники, ДЗ, расписание, заявки), а доступ решают глобальные роли и принадлежность объекта тренеру.

### 4.4. Известные пробелы в правах

1. **Обход модерации тренеров через клуб**. `POST /clubs` доступен любому авторизованному пользователю. Создатель становится owner и сразу получает глобальную роль COACH (`club.service.createClub` вызывает `syncStaffCapability`), минуя заявку CoachApplication. Профиль создаётся неверифицированным, поэтому в каталоге его нет, но кабинет тренера, курсы, группы, расписание и digitizer становятся доступны. То же происходит, когда owner или admin приглашает кого-то как trainer.
2. **COACH остаётся навсегда**. Роль, выданная через клуб, не снимается при удалении из клуба или понижении роли.
3. **Расхождение clubPermissions и гардов**. По модели admin и manager имеют `manageSite`/`manageLeads`, но `requireOwner` в leads и site пускает только owner, а `requireStaff` не пускает admin и manager.
4. **Мульти-арендность неполная**. `student.routes`, `group.routes` (кроме создания), `classroom` (кроме from-schedule), `chat`, `play` и `admin` не используют `resolveClub`. Изоляция там держится на связи «тренер — его объект», а не на клубе. Глобальный ADMIN видит данные всех клубов.
5. Logout не отзывает токен (см. 4.1). Нет refresh-токена и сброса пароля: эндпоинта forgot/reset password нет.
6. Попытка решения задачи (`POST /puzzles/attempt`) доверяет флагу `success` от клиента, поэтому рейтинг задач можно накрутить.
7. ~~В публичной форме лидов лимит считался по первому значению `X-Forwarded-For`~~: исправлено (`f065434`), теперь используется `req.ip` с учётом `trust proxy`.
8. Прокси digitizer передаёт микросервису только заголовок `Authorization`. Если клиент аутентифицирован одной cookie, микросервис ответит 401, и прокси превратит это в 502.
9. Rate limit (`express-rate-limit`, memory store) и антиспам лидов хранятся в памяти **каждого воркера**. При 4 воркерах реальные лимиты примерно вчетверо мягче заявленных.

---

## 5. Реалтайм (socket.io)

Один `Server` на общем HTTP-сервере (`sockets/game.sockets.js`), CORS как у Express. В корневом namespace обработчиков нет. Каждый namespace проверяет JWT в middleware рукопожатия через `verifyAccessToken`. Все клиентские события принимают ack `{ ok, data } | { ok:false, error }`.

| Namespace | Файл | Комнаты | События клиент→сервер | Где состояние |
|---|---|---|---|---|
| `/chat` | `sockets/chat.sockets.js`, `v2/services/chatRealtime.js` | `user:<id>` | `message:send`, `message:read`, `typing` | PostgreSQL (ChatRoom/ChatMessage). Сервер шлёт `message:new`, `message:read`, `typing`. REST-отправка тоже рассылает в сокет |
| `/play` | `sockets/play.sockets.js`, `v2/services/play/*` | `user:<id>`, `game:<id>` | `join_game`, `leave_game`, `make_move`, `offer_draw`/`accept_draw`/`decline_draw`, `resign`, `abort`, `seek`, `cancel_seek`, `rematch`, `latency_ping`/`latency_report` | Redis `play:game:<id>` (TTL 6 ч), лок `play:lock:<id>`, очередь `play:mm:queue`. В PostgreSQL (LiveGame) запись идёт с задержкой (write-behind ≤1,5 с), полный итог сохраняется при завершении партии |
| `/classroom` | `sockets/classroom.sockets.js`, `v2/services/classroom/*` | класс группы или урока, отдельная комната тренера | `join_class`, `leave_class`, `board:set/move/reset/annotate/tree`, `solve:start/move/answer/reset/hint/end`, `material:set`, `chat:send`, `eval:set`, `note:set`, `control:grant/revoke`, `hand:raise/lower`, `lesson:start/end` | Redis `class:group:<roomId>` (TTL 12 ч, лок `class:<id>`). Посещаемость хранится в PostgreSQL (ClassroomSession). Видео и аудио идут через LiveKit, а не через socket.io |

Уведомления (Notification) в реальном времени **не** рассылаются: фронт их опрашивает через `GET /notifications`.

### Кластерный режим (PM2 × 4)

- При заданном `REDIS_URL` (`v2/services/play/redis.js`, `isClustered()`) подключается `@socket.io/redis-adapter`. Тогда `nsp.to(room).emit` из любого воркера доходит до клиентов на всех воркерах.
- Партия: авторитетное состояние хранится в Redis, ходы одной партии сериализуются распределённым локом (`SET NX PX` и освобождение через Lua CAS), так что любой воркер может обработать ход.
- **Таймеры** флага и отмены партии живут в памяти воркера, который последним планировал партию. Если воркер перезапустится, флаг обнаружится при следующем `load()` партии (`clock.flagged`), а не точно в срок.
- Автоподбор в кластере идёт через Redis-hash и лок, без Redis используется очередь в памяти.
- Без `REDIS_URL` всё хранится в памяти процесса. Это корректно только при одном экземпляре (так работают тесты).
- **Sticky sessions нет**: nginx проксирует на один порт, PM2 cluster распределяет соединения по кругу. Клиенты (`new-front/src/features/{Chat,Play,Classroom}`) используют `transports: ['websocket', 'polling']`. WebSocket работает, а откат на long-polling в кластере будет ломаться: запросы одной сессии попадают в разные воркеры и получают «Session ID unknown».

---

## 6. Внешние интеграции

| Интеграция | Где в коде | Переменные | Поведение без настройки |
|---|---|---|---|
| Stripe Checkout | `v2/controllers/payment.controller.js`, `routes/webhook.router.js` | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `FRONTEND_BASE_URL` | Без ключа `create-checkout-session` отвечает 503 «Payments are disabled». Без ключа или секрета вебхук тоже отвечает 503. Сервер стартует. Комментарий в `.env.example` («без ключа бэкенд не стартует») устарел |
| SMTP (nodemailer) | `v2/utils/email/mailer.config.js`, `email.service.js`, `services/lessonNotify.service.js` | `NODE_ENV`, `PROD_MAIL_HOST/PORT/USER/PASS`, `MAILTRAP_*` | При `NODE_ENV=production` без `PROD_MAIL_USER/PASS` работает заглушка: письмо не уходит, в лог пишется `[MAIL STUB] to=… links=…`, ссылку подтверждения можно взять из `pm2 logs`. В dev без Mailtrap отправка падает, ошибка логируется и наружу не пробрасывается |
| LiveKit (WebRTC SFU) | `v2/controllers/classroom.controller.js`, `services/classroom/livekitWebhook.js` | `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `LIVEKIT_URL` | Токен и вебхук отвечают 503 `LIVEKIT_NOT_CONFIGURED`. Доска и сокет `/classroom` продолжают работать. На текущем сервере все три переменные пусты, видео выключено |
| DeepL | `v2/services/translate.service.js` (из `coach.controller.upsertMyCoachProfile`) | `DEEPL_AUTH_KEY` | Перевод отключён (возвращает `{}`), при старте в лог пишется `CRITICAL: DEEPL_AUTH_KEY is not set` |
| chess-pdf-digitizer | `v2/routes/digitizer.routes.js` (потоковый прокси), `v2/services/digitizer.service.js` | `DIGITIZER_URL` (по умолчанию `http://localhost:8000`; на сервере `127.0.0.1:8100`), общий `JWT_SECRET` | Недоступность даёт 502/504. 401 от микросервиса превращается в 502, чтобы фронт не разлогинил пользователя |
| Хранилище медиа | `v2/services/storage/{index,db.driver,s3.driver}.js` | `STORAGE_DRIVER`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_ENDPOINT`, `S3_REGION`, `S3_PUBLIC_URL`, `S3_FORCE_PATH_STYLE`, `MEDIA_PUBLIC_BASE` | По умолчанию используется `db`: байты лежат в таблице MediaBlob и отдаются через `GET /site/media/file/*`. S3/R2 включается явно или автоматически, когда заданы bucket и ключи |
| Генерация сайта (Claude API) | `v2/services/siteGenerate.service.js` | `ANTHROPIC_API_KEY`, `SITE_GEN_MODEL` (по умолчанию `claude-opus-5-5`), `SITE_GEN_TIMEOUT_MS` (300 с) | Запрос к Claude API через `@anthropic-ai/sdk`; ссылки читает серверный `web_fetch` на стороне Anthropic, домены ограничены присланными. Без ключа — 503 `AI_DISABLED` |
| Аватары по умолчанию | `auth.controller`, `user.controller` | — | Внешние URL `ui-avatars.com` |
| Google OAuth | — | (`GOOGLE_CLIENT_ID/SECRET` есть в `.env`, но в коде не используются) | Не реализован |
| Firebase | `firebase.json`, поле `User.firebaseUID` | — | Легаси, в коде не используется |
| Redis | `v2/services/play/redis.js` | `REDIS_URL` | Без него игра и класс работают в памяти процесса, Redis-адаптера нет (годится только для одного экземпляра) |

---

## 7. Переменные окружения

Источники: `.env.example` и `grep process.env` по коду. Значения здесь не приводятся.

| Переменная | Назначение | По умолчанию / если не задана |
|---|---|---|
| `PORT` | Порт HTTP | 5000 (на сервере 3000) |
| `HOST` | Адрес прослушивания | `127.0.0.1` |
| `NODE_ENV` | Выбор почтового транспорта | `development` |
| `BASE_URL` | Публичный адрес API (ссылки в письмах) | — |
| `FRONTEND_BASE_URL` | Адрес фронта (письма, возврат из Stripe) | — |
| `CORS_ORIGINS` | Дополнительные origin через запятую | только встроенный список |
| `COOKIE_DOMAIN` | Домен auth-cookie (SSO поддоменов) | без domain |
| `CLUSTER_INSTANCES` | Число воркеров PM2 | 4 |
| `DATABASE_URL` | PostgreSQL (поддерживает `?schema=`) | обязательна |
| `SHADOW_DATABASE_URL` | Теневая БД для `prisma migrate dev` | только для разработки |
| `PG_POOL_MAX` | Пул соединений на воркер | 10 |
| `TEST_DATABASE_URL` | БД для интеграционных тестов | `DATABASE_URL` |
| `REDIS_URL` | Redis: кластерный режим | in-memory режим |
| `JWT_SECRET` | Подпись JWT (общая с digitizer) | обязательна |
| `DIGITIZER_URL` | Адрес микросервиса оцифровки | `http://localhost:8000` |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Оплата | 503 на оплатных эндпоинтах |
| `DEEPL_AUTH_KEY` | Автоперевод профилей | перевод выключен |
| `PROD_MAIL_HOST`, `PROD_MAIL_PORT`, `PROD_MAIL_USER`, `PROD_MAIL_PASS` | SMTP в production | заглушка с записью в лог |
| `MAILTRAP_HOST`, `MAILTRAP_PORT`, `MAILTRAP_USER`, `MAILTRAP_PASS` | SMTP в development | отправка падает (логируется) |
| `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `LIVEKIT_URL` | Видео-класс | 503 |
| `STORAGE_DRIVER`, `S3_*`, `MEDIA_PUBLIC_BASE` | Хранилище медиа | `db` |
| `CLAUDE_BIN`, `SITE_GEN_TIMEOUT_MS` | AI-генерация страниц | `claude`, 180000 |
| `STRESS_URL`, `STRESS_SOCKETS`, `STRESS_DURATION` | `scripts/stressTest.js` | — |
| `MONGO_URI`, `TENANT_DB` | Только легаси-скрипты `scripts/legacy-mongo` и тесты | приложение их не читает |

В `.env.example` нет `REDIS_URL`, `HOST`, `COOKIE_DOMAIN`, `CLUSTER_INSTANCES`, `PG_POOL_MAX`, `STORAGE_DRIVER/S3_*` и `CLAUDE_BIN`, а `DIGITIZER_URL` там указывает на порт 8000, тогда как на сервере используется 8100.

---

## 8. Тестирование

- Раннер: встроенный `node --test` (Node 20). Команды в `package.json`: `npm test` запускает все `*.test.js`, `npm run test:unit` запускает только `tests/unit/**`.
- `tests/unit/` (рейтинги Glicko и Elo, CORS, курс-контент, PGN, генерация сайта, classroomManager) работает без БД.
- `tests/integration/` (clubs, members, leads, play, playEngine, chat, classroom, media, sitePage, coaches, видимость курсов и задачников и др.) поднимает Express-приложение на случайном порту и ходит в него через `fetch`. Токены тесты подписывают сами (`jwt.sign` с `sessionTokenVersion: 0`).
- `tests/helpers/pgTestDb.js`: каждый тестовый файл, который `node --test` запускает отдельным процессом, получает **собственную схему** `itest_<pid>` в `TEST_DATABASE_URL` (или `DATABASE_URL` из `.env`). В неё накатываются миграции (`prisma migrate deploy` с `PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK=1`), в конце схема удаляется (`DROP SCHEMA … CASCADE`). Между тестами таблицы очищает `reset()` (TRUNCATE). Боевые таблицы тесты не трогают, но **нужен доступный PostgreSQL** с правом создавать схемы.
- Redis в тестах не используется: `REDIS_URL` не задан, работает in-memory режим.

```bash
cd backend
npm run test:unit                                  # быстрые, без БД
TEST_DATABASE_URL=postgresql://... npm test        # всё, включая интеграционные
node --test tests/integration/leads.test.js        # один файл
```

---

## 9. Развёртывание на сервере

```mermaid
flowchart TB
    U[Браузер] -->|HTTPS 443, TLS Let's Encrypt / certbot| NG
    subgraph VPS[VPS chess.motorcycles]
        NG[nginx<br/>chess.motorcycles, www, api<br/>client_max_body_size 1024m]
        ST["/var/www/chess-school<br/>статический билд new-front"]
        subgraph PM2[PM2 chess-cluster, exec_mode cluster]
            W1["server.js worker 1"]
            W2["server.js worker 2"]
            W3["server.js worker 3"]
            W4["server.js worker 4"]
        end
        PG[(PostgreSQL 16<br/>systemd)]
        RD[(Redis<br/>systemd)]
        DG[Docker: chess-pdf-digitizer<br/>127.0.0.1:8100 to 8000]
        CL[claude CLI<br/>генерация сайтов]
    end
    NG -->|/ , /assets| ST
    NG -->|/api/ proxy 127.0.0.1:3000<br/>read_timeout 600s, без буферизации| PM2
    NG -->|/socket.io/ upgrade<br/>read_timeout 3600s| PM2
    PM2 --> PG
    PM2 --> RD
    PM2 -->|DIGITIZER_URL| DG
    PM2 -.->|execFile| CL
    PM2 -.->|если настроено| EXT[Stripe, SMTP, LiveKit, DeepL, S3]
```

- **PM2**: `ecosystem.config.js` описывает приложение `chess-cluster` в `exec_mode: 'cluster'`, `instances = CLUSTER_INSTANCES || 4`, в env задан `REDIS_URL` (из `.env` он перекрывается благодаря `override: true`). Запуск: `pm2 start ecosystem.config.js`, логи: `pm2 logs chess-cluster`. Все воркеры слушают `127.0.0.1:3000`, балансирует Node cluster.
- **nginx** (`/etc/nginx/sites-enabled/chess-school`): один server-блок на `chess.motorcycles`, `www` и `api`. `/api/` и `/socket.io/` проксируются на `127.0.0.1:3000` (для сокетов с Upgrade). `/assets/` кэшируется на 30 дней, остальное отдаёт SPA-фолбэк `index.html` из `/var/www/chess-school`. С порта 80 идёт редирект на HTTPS. Сертификаты Let's Encrypt обновляет certbot.
- **Поддомены клубов** `https://<slug>.chess.motorcycles` разрешены в CORS, но в текущем конфиге nginx их `server_name` нет.
- **БД**: схема накатывается командой `npx prisma migrate deploy` (`prisma/migrations`, `prisma.config.cjs`). Администратора создаёт `node scripts/create-admin.js`.
- **digitizer**: Docker-контейнер `digitizer` (образ `chess-pdf-digitizer:local`) опубликован только на loopback `127.0.0.1:8100`. Ему нужен тот же `JWT_SECRET`.
- **Отсутствует на сервере**: LiveKit (переменные пусты), SMTP (работает заглушка), Stripe (503), DeepL.
