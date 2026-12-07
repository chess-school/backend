# 02. Модель данных

Источник истины: `prisma/schema.prisma` (33 модели), миграции в `prisma/migrations/`, доступ к данным через `v2/repositories/*.repo.js`.

## 1. Общие принципы

- **СУБД:** PostgreSQL. **ORM:** Prisma 7 (рантайм через driver adapter `@prisma/adapter-pg`, `v2/lib/prisma.js`; URL для Migrate CLI в `prisma.config.cjs`).
- **MongoDB полностью удалена.** В `scripts/legacy-mongo/` остались только старые ETL-скрипты и Mongoose-модели переноса. Redis не является хранилищем данных: в нём живёт горячее состояние онлайн-партий и адаптер socket.io.
- **Идентификаторы:** `id String @id` — 24-символьная hex-строка в формате Mongo ObjectId (`v2/lib/id.js`: 8 hex секунд Unix-времени + 16 hex случайных байт). Формат оставлен для совместимости со старыми данными и фронтом. Из id можно достать время создания (`idTimestamp`). Исключения: `Puzzle.id` (исходный Lichess id), `Position.id` (FEN-строка), `User.uuid` (дополнительный UUID).
- **Нет внешних ключей и Prisma-relations.** Ссылки — обычные строковые колонки (`userId`, `coachId`, …) и массивы строк (`memberIds`, `authorIds`, `allowedGroupIds`, …). Последствия:
  - JOIN-ы делаются в коде репозиториев/сервисов (несколько запросов + сборка в памяти), а не SQL-ом;
  - БД не гарантирует ссылочную целостность: возможны «сироты» (например, Submission удалённого Assignment, контракт на удалённый курс); каскадного удаления нет, чистить надо в коде;
  - «Полиморфные» ссылки `contextType` + `contextRefId` (Assignment, ScheduleV2, SavedGame) указывают на разные таблицы в зависимости от типа.
- **Мультитенантность:** колонка `clubId` (ссылка на `Club.id`). Обязательная (`String`): `ClubMembership`, `SiteSettings` (unique), `SitePage`, `MediaAsset`, `MediaBlob`, `Lead`. Необязательная (`String?`, `null` = «без клуба», платформенный контент): `Payment`, `Coach`, `TrainingContract`, `Course`, `PuzzleBook`, `Assignment`, `Submission`, `Group`, `CoachApplication`, `CoachRequest`, `ScheduleV2`, `ClassroomSession`, `SavedGame`. Нет `clubId`: `User`, `Notification`, `Puzzle`, `Position`, `CourseProgress`, `PuzzleAttempt`, `PlayerV2`, `Game`, `LiveGame`, `ChatRoom`, `ChatMessage`, `ConversationV2`, `MessageV2`.
- Почти у всех моделей есть `createdAt` / `updatedAt` (на диаграммах ниже они опущены).

> На всех диаграммах связи **логические**: в БД им не соответствует никакой FK, их соблюдает только код.

## 2. Домены

| Домен | Модели |
|---|---|
| Пользователи | User, Notification |
| Клубы и членство | Club, ClubMembership, SiteSettings, SitePage, Lead |
| Тренерство | Coach, CoachApplication, CoachRequest, TrainingContract, Group, ScheduleV2, Payment |
| Курсы и обучение | Course, CourseProgress, Assignment, Submission |
| Задачи | Puzzle, PuzzleBook, PuzzleAttempt, Position |
| Игра | PlayerV2, LiveGame, Game, SavedGame |
| Классная комната | ClassroomSession |
| Чат | ChatRoom, ChatMessage, ConversationV2, MessageV2 |
| Медиа | MediaAsset, MediaBlob |

---

### 2.1. Пользователи и уведомления

```mermaid
erDiagram
    User {
        string id PK
        string uuid UK
        string firebaseUID UK
        string email UK
        string password
        string_array roles
        int sessionTokenVersion
        float blitzRating
        float puzzleRating
    }
    Notification {
        string id PK
        string recipientId
        NotificationType type
        boolean read
        string metadataEntityType
        string metadataEntityId
    }
    User ||--o{ Notification : "recipientId"
```

| Модель | Назначение и ключевые поля | Ограничения / индексы |
|---|---|---|
| **User** (`users`) | Единственная таблица пользователей. `email` (всегда lowercase), `phone` (E.164), `password` (bcrypt), `emailVerified`, `verificationToken`, `roles String[]` (по умолчанию `["USER"]`, также `ADMIN`, `COACH` и др.; не enum), `sessionTokenVersion` (инкремент = отзыв всех сессий). Рейтинги Glicko-2 развёрнуты в 16 колонок: `{bullet,blitz,rapid,classical}{Rating,Rd,Vol,Games}` (атомарный `increment` после партии). `puzzleRating`, `puzzleRatingGames` — Elo по задачам. Нормализация и хеширование — в `user.repo.js`. | unique: `uuid`, `email`, `firebaseUID` (несколько NULL допустимы); index: `verificationToken`, `(lastName, firstName)` |
| **Notification** (`notifications`) | In-app уведомление. `recipientId` → User, `message`, `description`, `read`, `metadataLink`, `metadataEntityType` + `metadataEntityId` (полиморфная ссылка). Enum **NotificationType**: NEW_ASSIGNMENT, SUBMISSION_RECEIVED, SUBMISSION_REVIEWED, GROUP_INVITE, NEW_GROUP_LESSON, NEW_LESSON, LESSON_REMINDER, CONTRACT_APPROVED, COACH_REQUEST, COACH_REQUEST_DECIDED, PAYMENT_SUCCESSFUL, PAYMENT_FAILED, COACH_APPLICATION, COACH_APPLICATION_DECIDED, NEW_MESSAGE, SYSTEM_ANNOUNCEMENT. **NotificationEntityType**: Course, Group, Assignment, User. | index `(recipientId, read)` |

---

### 2.2. Клубы, членство, сайт клуба, лиды

```mermaid
erDiagram
    Club {
        string id PK
        string slug UK
        string ownerId
        ClubPlan plan
        ClubStatus status
        int limitsMaxStudents
        string billingStripeSubscriptionId
    }
    ClubMembership {
        string id PK
        string clubId
        string userId
        MembershipRole role
        MembershipStatus status
        string_array childrenIds
    }
    User {
        string id PK
        string email UK
    }
    SiteSettings {
        string id PK
        string clubId UK
        json menu
        json theme
    }
    SitePage {
        string id PK
        string clubId
        string slug
        json blocks
        json draftBlocks
        SitePageStatus status
    }
    Lead {
        string id PK
        string clubId
        LeadStatus status
        string coachId
        string groupId
        string assigneeId
    }
    User ||--o{ Club : "ownerId"
    Club ||--o{ ClubMembership : "clubId"
    User ||--o{ ClubMembership : "userId"
    Club ||--o| SiteSettings : "clubId"
    Club ||--o{ SitePage : "clubId"
    Club ||--o{ Lead : "clubId"
```

| Модель | Назначение и ключевые поля | Ограничения / индексы |
|---|---|---|
| **Club** (`clubs`) | Тенант (школа). `name`, `slug`, `city`, `logoUrl`, `brandPrimaryColor` (по умолчанию `#2B50E0`), `ownerId` → User. Enum **ClubPlan**: start, club, academy; **ClubStatus**: active, suspended. Лимиты тарифа `limitsMaxStudents/Trainers/LessonSize` (null = без лимита). Биллинг Stripe: `billingStripeCustomerId`, `billingStripeSubscriptionId`, `billingCurrentPeriodEnd`. `botConfig` (JSON: telegram/whatsapp). | unique `slug`; index `ownerId` |
| **ClubMembership** (`clubmemberships`) | Роль пользователя в клубе. Enum **MembershipRole**: owner, admin, trainer, manager, student, parent; **MembershipStatus**: active, invited, removed. `childrenIds` → User[] (дети родителя). | unique `(clubId, userId)` — одна роль на человека в клубе; index `(userId, status)`, `(clubId, role, status)` |
| **SiteSettings** (`sitesettings`) | Настройки публичного сайта клуба: `siteName`, `logoUrl`, `tagline`, JSON `auth`, `footer`, `socials`, `menu`, `theme` (`{mode: light/dark}`). | unique `clubId` (одна запись на клуб) |
| **SitePage** (`sitepages`) | Страница сайта клуба из блоков. Опубликованный снимок (`title`, `blocks`, `version`, `status`) и черновик (`draftTitle`, `draftBlocks`, `draftVersion`, `hasDraft`); publish копирует draft* в основные поля. Enum **SitePageStatus**: draft, published. `updatedById` → User. | unique `(clubId, slug)` |
| **Lead** (`leads`) | Заявка на пробное занятие с сайта. `source` (site/manual), `who` (self/child), `name`, `childAge`, `email`, `phone`, `level`, `format`, `preferredTime`, `coachId`, `groupId`, `assigneeId`, `note`, `lostReason`, согласие `consentAt`/`consentIp`. Enum **LeadStatus**: new, contacted, trial_scheduled, trial_done, converted, lost. | index `(clubId, status, createdAt)` |

---

### 2.3. Тренерство: тренеры, заявки, контракты, группы, расписание, оплата

```mermaid
erDiagram
    User {
        string id PK
    }
    Coach {
        string id PK
        string userId UK
        string clubId
        json headline
        boolean isVerified
        boolean showOnSite
        float platformRatingAverage
    }
    CoachApplication {
        string id PK
        string applicantId
        ApplicationStatus status
        string decidedById
    }
    CoachRequest {
        string id PK
        string studentId
        string coachId
        ApplicationStatus status
        string enrollmentId
    }
    TrainingContract {
        string id PK
        string studentId
        string courseId
        string coachId
        string groupId
        ContractStatus status
        int priceAmount
        json packageSnapshot
    }
    Group {
        string id PK
        string coachId
        string_array memberIds
        GroupStatus status
    }
    ScheduleV2 {
        string id PK
        string coachId
        ScheduleContextType contextType
        string contextRefId
        string contractId
        datetime date
        ScheduleStatus status
    }
    Payment {
        string id PK
        string userId
        string contractId UK
        string gatewayTransactionId UK
        int amount
        PaymentStatus status
    }
    Course {
        string id PK
    }
    User ||--o| Coach : "userId"
    User ||--o{ CoachApplication : "applicantId"
    User ||--o{ CoachRequest : "studentId"
    Coach ||--o{ CoachRequest : "coachId"
    CoachRequest |o--o| TrainingContract : "enrollmentId"
    User ||--o{ TrainingContract : "studentId"
    Coach ||--o{ TrainingContract : "coachId"
    Course ||--o{ TrainingContract : "courseId"
    Group |o--o{ TrainingContract : "groupId"
    Coach ||--o{ Group : "coachId"
    Coach ||--o{ ScheduleV2 : "coachId"
    TrainingContract |o--o{ ScheduleV2 : "contractId"
    TrainingContract ||--o| Payment : "contractId"
```

| Модель | Назначение и ключевые поля | Ограничения / индексы |
|---|---|---|
| **Coach** (`coaches`) | Профиль тренера, 1:1 к User. Локализованные JSON `headline`, `bio`, `specializations` (`{en, uk?, pl?}`), `fideProfile` (JSON), `isVerified`, `showOnSite`, `platformRatingAverage`/`platformRatingCount` (колонки — для сортировки каталога), `payoutInfo` (JSON, приватное). | unique `userId`; index `clubId`, `platformRatingAverage` |
| **CoachApplication** (`coachapplications`) | Заявка пользователя стать тренером. `applicantId` → User, `headline`, `motivation`, `experience`, `specializations String[]`, `contact`, `fideProfile`, `sourceLang`, `adminNote`, `decidedAt`, `decidedById` → User. Enum **ApplicationStatus**: pending, approved, rejected. | index `(status, createdAt)`, `applicantId` |
| **CoachRequest** (`coachrequests`) | Запрос ученика на занятия у тренера. `studentId` → User, `coachId` → Coach, `experience` (строка Beginner/Intermediate/Advanced), `goals`, `status` (ApplicationStatus), `decidedAt`, `enrollmentId` → TrainingContract (создаётся при одобрении). | index `(coachId, status, createdAt)`, `(studentId, coachId)` |
| **TrainingContract** (`trainingcontracts`) | Центральная сущность «ученик учится у тренера по курсу». `studentId` → User, `courseId` → Course, `coachId` → Coach, `groupId?` → Group. Снимок цены `priceAmount` (minor units) + `priceCurrency`. `packageSnapshot` (JSON). Прогресс: `progressCompletedLessons String[]`, `progressLessonsCompletedCount`, `progressPercentage`. `startDate`, `endDate`. Enum **ContractStatus**: pending_payment, pending_approval, active, completed, cancelled, refunded. | unique `(studentId, courseId)`; index `(coachId, status)`, `(courseId, status)`, `groupId`, `studentId`, `clubId` |
| **Group** (`groups`) | Учебная группа тренера. `name`, `description`, `coachId` → Coach, `memberIds` → User[] (массив, не таблица связи). Enum **GroupStatus**: active, archived. | index `coachId` |
| **ScheduleV2** (`schedulev2`) | Занятие в расписании. `title`, `description`, `date`, `durationMinutes`, `link`, `coachId` → Coach, полиморфный контекст `contextType` + `contextRefId` (individual → User, group → Group, course_wide → Course), `contractId?` → TrainingContract. Enum **ScheduleContextType**: individual, group, course_wide; **ScheduleStatus**: scheduled, completed, cancelled, missed. | index `(coachId, date)`, `(contextRefId, date)` |
| **Payment** (`payments`) | Оплата контракта. `userId` → User, `contractId` → TrainingContract, `amount` (центы), `currency` (ISO-4217), `gatewayTransactionId`, `receiptUrl`, `metadata` (JSON). Enum **PaymentGateway**: Stripe, PayPal, Manual; **PaymentStatus**: pending, succeeded, failed. | unique `contractId` (один платёж на контракт), unique `gatewayTransactionId` (идемпотентность вебхука Stripe, `upsertStripePayment`); index `userId`, `clubId` |

---

### 2.4. Курсы и обучение

```mermaid
erDiagram
    Course {
        string id PK
        string clubId
        string_array authorIds
        json modules
        string visibility
        string_array allowedUserIds
        string_array allowedGroupIds
        int priceAmount
    }
    CourseProgress {
        string id PK
        string courseId
        string studentId
        string blockId
        datetime completedAt
    }
    Assignment {
        string id PK
        string authorId
        AssignmentContextType contextType
        string contextRefId
        string scheduleId UK
        AssignmentKind kind
        string puzzleBookId
    }
    Submission {
        string id PK
        string assignmentId
        string studentId
        SubmissionStatus status
        bytes attachmentData
        string reviewReviewedBy
    }
    Coach {
        string id PK
    }
    User {
        string id PK
    }
    ScheduleV2 {
        string id PK
    }
    PuzzleBook {
        string id PK
    }
    Coach }o--o{ Course : "authorIds"
    Course ||--o{ CourseProgress : "courseId"
    User ||--o{ CourseProgress : "studentId"
    Coach ||--o{ Assignment : "authorId"
    ScheduleV2 |o--o| Assignment : "scheduleId"
    PuzzleBook |o--o{ Assignment : "puzzleBookId"
    Assignment ||--o{ Submission : "assignmentId"
    User ||--o{ Submission : "studentId"
```

| Модель | Назначение и ключевые поля | Ограничения / индексы |
|---|---|---|
| **Course** (`courses`) | Курс. `title`, `description`, `thumbnailUrl`, `authorIds` → Coach[], `isSchoolCourse`, `modules` (JSON: модули → уроки/блоки), `priceAmount` + `priceCurrency` (по умолчанию USD), `status` (строка draft/published/archived, легаси), `visibility` (строка draft/private/group/public), доступ `allowedUserIds` → User[], `allowedGroupIds` → Group[], `isArchived`, `level`, `tags`, `language` (en/uk/pl). Статусы — строки, не enum. | index `clubId`, `(visibility, isArchived)` |
| **CourseProgress** (`course_progress`) | Прогресс по курсу-конструктору: одна строка = один пройденный блок. `courseId`, `studentId`, `blockId` и `chapterId` (id внутри `Course.modules`), `completedAt`. | unique `(courseId, studentId, blockId)` (идемпотентная отметка); index `(courseId, studentId)`, `courseId` |
| **Assignment** (`assignments`) | Домашнее задание. `authorId` → Coach, полиморфный адресат `contextType` + `contextRefId` (student → User, group → Group, course → Course), `lessonId` (урок внутри `Course.modules`), `scheduleId?` → ScheduleV2, `dueDate`. Задачное ДЗ: `kind=puzzles`, `puzzleBookId`, `puzzleTarget`, `plan` (JSON по дням). Enum **AssignmentContextType**: student, group, course; **AssignmentKind**: generic, puzzles. | unique `scheduleId` (не больше одного ДЗ на занятие); index `(authorId, createdAt)`, `(contextType, contextRefId)` |
| **Submission** (`submissions`) | Сдача ДЗ. `assignmentId`, `studentId`, `contentText`, `contentFileUrl`, вложение прямо в БД (`attachmentData Bytes`, `attachmentContentType`, `attachmentSize`, `attachmentFilename` — байты читаются отдельным запросом), `submittedAt`, ревью `reviewComment`, `reviewReviewedBy` → Coach, `reviewReviewedAt`. Enum **SubmissionStatus**: submitted, needs_revision, approved. | unique `(assignmentId, studentId)`; index `(studentId, status)` |

---

### 2.5. Задачи и справочная база

```mermaid
erDiagram
    PuzzleBook {
        string id PK
        string createdById
        string visibility
        string sourceTaskId UK
        json exercises
        json solveSettings
    }
    Puzzle {
        string id PK
        string fen
        string_array moves
        int rating
        string_array themes
        string sourceKind
        string sourceBook
        string sourceExercise
        boolean sourcePublished
    }
    PuzzleAttempt {
        string id PK
        string studentId
        string puzzleBookId
        string exerciseId
        boolean solved
        boolean usedHint
    }
    Position {
        string id PK
        int t
        json m
    }
    User {
        string id PK
        float puzzleRating
    }
    User ||--o{ PuzzleBook : "createdById"
    PuzzleBook |o--o{ Puzzle : "sourceBook"
    PuzzleBook ||--o{ PuzzleAttempt : "puzzleBookId"
    User ||--o{ PuzzleAttempt : "studentId"
```

| Модель | Назначение и ключевые поля | Ограничения / индексы |
|---|---|---|
| **PuzzleBook** (`puzzlebooks`) | Задачник клуба/тренера. `title`, `description`, `createdById` → User, `solveSettings` (JSON: подсказки, показ решения), `status` (draft/published), `visibility` (draft/private/group/public), `allowedUserIds`, `allowedGroupIds`, `isArchived`, `exercises` (JSON-массив упражнений со своими `_id`), импорт: `sourceTaskId`, `sourceImportedChapters`. | unique `sourceTaskId`; index `clubId`, `(visibility, isArchived)` |
| **Puzzle** (`puzzles`) | Общая база задач (Lichess, миллионы строк) + копии книжных задач. `fen`, `moves`, `rating`, `themes String[]`, `popularity`, `nbPlays`. Для книжных `sourceKind='book'`, `sourceBook` → PuzzleBook, `sourceExercise` → `PuzzleBook.exercises._id`, `sourceExerciseNumber`, `sourceTitle`, `sourceSideToMove`, `sourceSolutionSan`, `sourcePublished`. | index `rating`, `(sourceKind, sourcePublished, rating)`, `sourceBook`, GIN `themes` (`puzzles_themes_gin`) |
| **PuzzleAttempt** (`puzzleattempts`) | Попытка решения упражнения из задачника. `studentId`, `puzzleBookId`, `exerciseId` (внутри JSON книги), `solved`, `timeTakenSeconds`, `attemptsCount`, `usedHint`. | index `(puzzleBookId, studentId)`, `studentId` |
| **Position** (`positions`) | Справочная статистика дебютных позиций (около 1 млн строк, только чтение). `id` = FEN, `t` = всего партий, `m` = JSON `[{s: SAN, g, w, d, l}]`. | PK по FEN |

---

### 2.6. Игра

```mermaid
erDiagram
    User {
        string id PK
        float blitzRating
    }
    PlayerV2 {
        string id PK
        string userId UK
        json ratings
        int statsTotalWins
    }
    LiveGame {
        string id PK
        string whitePlayerId
        string blackPlayerId
        string createdById
        LiveGameStatus status
        LiveGameSource source
        TimeControlKind timeControlKind
        string fen
        string rematchOfId
    }
    Game {
        string id PK
        string white
        string black
        string result
        string eco
    }
    SavedGame {
        string id PK
        string pgn
        SavedGameContext contextType
        string contextRefId
        json annotations
    }
    User ||--o| PlayerV2 : "userId"
    User ||--o{ LiveGame : "white/black/createdBy"
    LiveGame |o--o| LiveGame : "rematchOfId"
```

| Модель | Назначение и ключевые поля | Ограничения / индексы |
|---|---|---|
| **LiveGame** (`livegames`) | Онлайн-партия между пользователями (запись в БД; живое состояние во время игры — в Redis). `whitePlayerId`, `blackPlayerId`, `createdById` → User, `creatorColor`, `source`, `isPrivate`, `isRated`, контроль времени `timeControlKind/InitialSeconds/IncrementSeconds/Custom`, `fen`, `moves`, `sanMoves`, `pgn`, `winner` (white/black/draw), `endReason`, часы `clockWhiteMs/clockBlackMs/clockTurnStartedAt`, `drawOfferBy`, изменения рейтинга `ratingChangesWhite/Black`, `ratingsWhite/Black` (JSON), `ratingRange`, `rematchOfId` → LiveGame, `startedAt`, `finishedAt`. Enum **LiveGameStatus**: created, active, finished, aborted; **LiveGameSource**: challenge, lobby, pairing, rematch; **CreatorColor**: white, black, random; **TimeControlKind**: bullet, blitz, rapid, classical. | index `(whitePlayerId, createdAt)`, `(blackPlayerId, createdAt)`, `(status, isPrivate, createdAt)` (лобби) |
| **PlayerV2** (`playerv2s`) | Игровой профиль: `ratings` (JSON по контролям), `statsTotalWins`. Создаётся при регистрации (`auth.controller` → `playerRepo.createForUser`). | unique `userId` |
| **Game** (`games`) | Справочный архив партий (около 17 тыс.) для шахматной базы (`chessDB.controller`). `white`/`black` — имена-строки, не ссылки на User; `result`, `eco`, `an` (нотация). | index `white`, `black` |
| **SavedGame** (`savedgames`) | Сохранённый анализ партии: `pgn`, `title`, `description`, `annotations` (JSON: комментарии, стрелки), контекст `contextType` + `contextRefId`, `lastUpdatedById`. Enum **SavedGameContext**: personal_training, group_study. | только PK |

---

### 2.7. Классная комната

```mermaid
erDiagram
    ClassroomSession {
        string id PK
        string coachId
        string scheduleId
        string groupId
        string studentId
        ClassroomStatus status
        json attendance
    }
    ScheduleV2 {
        string id PK
    }
    Coach {
        string id PK
    }
    Group {
        string id PK
    }
    User {
        string id PK
    }
    ScheduleV2 |o--o{ ClassroomSession : "scheduleId"
    Coach ||--o{ ClassroomSession : "coachId"
    Group |o--o{ ClassroomSession : "groupId"
    User |o--o{ ClassroomSession : "studentId"
```

| Модель | Назначение и ключевые поля | Ограничения / индексы |
|---|---|---|
| **ClassroomSession** (`classroomsessions`) | Сессия онлайн-урока (доска + видео). `coachId`, `scheduleId?` → ScheduleV2, `groupId?` (групповое занятие) или `studentId?` (индивидуальное), `startedAt`, `endedAt`, `attendance` (JSON `[{user, role, joinedAt, lastSeenAt, leftAt}]`, обновляется read-modify-write). Enum **ClassroomStatus**: live, ended. | index `(groupId, startedAt)` |

---

### 2.8. Чат

```mermaid
erDiagram
    ChatRoom {
        string id PK
        string key UK
        string_array memberIds
        ChatContextKind contextKind
        string contextRefId
        datetime lastMessageAt
    }
    ChatMessage {
        string id PK
        string roomId
        string senderId
        string text
        datetime readAt
        string clientId
    }
    ConversationV2 {
        string id PK
        ConversationType type
        string_array memberIds
        string groupContextId
    }
    MessageV2 {
        string id PK
        string conversationId
        string senderId
        string text
    }
    User {
        string id PK
    }
    ChatRoom ||--o{ ChatMessage : "roomId"
    User ||--o{ ChatMessage : "senderId"
    User }o--o{ ChatRoom : "memberIds"
    ConversationV2 ||--o{ MessageV2 : "conversationId"
    User }o--o{ ConversationV2 : "memberIds"
```

| Модель | Назначение и ключевые поля | Ограничения / индексы |
|---|---|---|
| **ChatRoom** (`chat_rooms`) | Личный чат на двоих (`memberIds` — ровно 2) с опциональным контекстом: `contextKind`, `contextRefId`, `contextTitle`. Денормализованное последнее сообщение `lastMessageText/SenderId/CreatedAt`, `lastMessageAt`. Enum **ChatContextKind**: direct, puzzle, homework, book. `key` — детерминированный ключ пары + контекста. | unique `key`; index `lastMessageAt` |
| **ChatMessage** (`chat_messages`) | Сообщение в ChatRoom. `roomId`, `senderId`, `text`, `readAt` (прочтение), `clientId` (дедупликация повторной отправки с клиента). | index `(roomId, createdAt)`, `(roomId, readAt, senderId)` |
| **ConversationV2** (`conversations`) | Второй (старый) механизм бесед: `type` (enum **ConversationType**: private, group), `memberIds`, `groupContextId` → Group, last-message поля. Используется `chat.controller` (`/api/v2/conversations`). | только PK |
| **MessageV2** (`messages`) | Сообщение в ConversationV2: `conversationId`, `senderId`, `text`. | index `conversationId` |

---

### 2.9. Медиа

```mermaid
erDiagram
    MediaAsset {
        string id PK
        string clubId
        MediaKind kind
        MediaStorage storage
        json variants
        string url
        string uploadedById
    }
    MediaBlob {
        string id PK
        string key UK
        string clubId
        bytes data
    }
    Club {
        string id PK
    }
    Club ||--o{ MediaAsset : "clubId"
    Club ||--o{ MediaBlob : "clubId"
    MediaAsset ||--o{ MediaBlob : "variants keys"
```

| Модель | Назначение и ключевые поля | Ограничения / индексы |
|---|---|---|
| **MediaAsset** (`mediaassets`) | Метаданные загруженного изображения клуба: `mimeType`, `originalName`, `originalMime`, `alt`, `width`, `height`, `size`, `variants` (JSON: thumb/medium/large), `url`, `uploadedById`. Enum **MediaKind**: image; **MediaStorage**: db (байты в `mediablobs`, по умолчанию), s3. | index `(clubId, createdAt)` |
| **MediaBlob** (`mediablobs`) | Байты файла при `storage=db`. `key` — ключ объекта (тот же, что был бы в S3), `contentType`, `data Bytes`. С MediaAsset связан через ключи в `variants`, отдельного `assetId` нет. | unique `key` |

## 3. Как данные связаны в ключевых сценариях

1. **Регистрация.** `User` (+ `PlayerV2` 1:1). Вход в клуб — `ClubMembership(clubId, userId, role)`; родитель видит детей через `childrenIds`.
2. **Стать тренером.** `CoachApplication(pending)` → админ одобряет (`decidedById`) → пользователю добавляется роль `COACH` в `User.roles` и создаётся/обновляется `Coach(userId, isVerified=true)` (`coachApplication.service`).
3. **Ученик записывается к тренеру.**
   - Через запрос: `CoachRequest(studentId, coachId)` → одобрение → `TrainingContract`, его id пишется в `CoachRequest.enrollmentId`.
   - Через покупку курса: `TrainingContract(studentId, courseId, coachId, status=pending_payment)` → вебхук Stripe → `Payment(contractId, gatewayTransactionId, succeeded)` → контракт из `pending_payment`/`pending_approval` переводится в `active` (`payment.controller`).
4. **Обучение по контракту.** `TrainingContract` → `Course` (контент в `modules`), `Coach`, опционально `Group` (ученик также лежит в `Group.memberIds`). Занятия: `ScheduleV2(coachId, contextType=individual|group, contextRefId, contractId?)` → в момент урока `ClassroomSession(scheduleId)` с `attendance`. Прогресс: `CourseProgress` (по блокам) и/или поля `progress*` в контракте.
5. **Домашка.** `Assignment(authorId=Coach, contextType/contextRefId, scheduleId?)` → `Submission(assignmentId, studentId)` → ревью тренера (`reviewReviewedBy`) → `Notification`. Задачное ДЗ: `Assignment.puzzleBookId` → решения пишутся в `PuzzleAttempt(puzzleBookId, exerciseId)`.
6. **Доступ к контенту.** `Course`/`PuzzleBook` видимы по `visibility` + `allowedUserIds` / `allowedGroupIds` (членство в группе проверяется по `Group.memberIds`).
7. **Онлайн-игра.** Вызов/лобби → `LiveGame(created)`; ходы и часы во время игры в Redis, итог пишется в `LiveGame`; рейтинги обновляются атомарным `increment` по колонкам `User.*Rating/Rd/Vol/Games`.
8. **Публичный сайт клуба.** `Club(slug)` → `SiteSettings` + `SitePage(clubId, slug)` + `MediaAsset/MediaBlob`; карточки тренеров — `Coach.showOnSite`; форма заявки → `Lead` → менеджер ведёт статусы → `converted`.

## 4. Известные проблемы модели данных

| # | Проблема | Последствие |
|---|---|---|
| 1 | Нет FK и каскадов | Сироты при удалениях, целостность держится только в коде; любая ошибка в репозитории оставляет висячие ссылки. Массивы id (`memberIds`, `authorIds`, `allowed*Ids`, `childrenIds`) не индексированы, поиск «где участвует пользователь» идёт сканированием. |
| 2 | `Payment.contractId @unique` | Один платёж на контракт: продление, доплата, повторная попытка после `failed` невозможны без нового контракта (`upsertStripePayment` при конфликте возвращает `duplicateContract`). |
| 3 | `TrainingContract @@unique([studentId, courseId])` | Ученик не может повторно записаться на тот же курс (например, к другому тренеру или после `cancelled`/`completed`): нужно переиспользовать старую запись. |
| 4 | `TrainingContract.packageSnapshot` фактически не заполняется | Репозиторий его пробрасывает, но в `enrollment.controller` только TODO-комментарий. Пакет занятий (`individualLessonsTotal`/`groupLessonsTotal`) нигде не учитывается. |
| 5 | `ScheduleV2.status` без побочных эффектов | Статус меняется как обычное поле (`UPDATABLE_EVENT_FIELDS`): `completed`/`missed` не списывают занятия с контракта, не двигают прогресс и не закрывают `ClassroomSession`. |
| 6 | `ClassroomSession.attendance` — JSON, правится read-modify-write | Гонки при одновременных входах устранены блокировкой строки (`b6c7a3b`); посещаемость нельзя запросить SQL-ом (в дашборде клуба `metrics.attendance: null`). |
| 7 | Нет уникальности «одна live-сессия на занятие» | `classroomSession.repo` ловит `P2002` при создании, но уникального (частичного) индекса по `scheduleId WHERE status='live'` в миграциях нет. При гонке появятся две live-сессии. |
| 8 | Два параллельных чата | `ChatRoom/ChatMessage` и `ConversationV2/MessageV2` решают одну задачу; у `conversations` нет индекса по участникам. |
| 9 | Дублирование рейтингов | Glicko-2 в колонках `User.*` и отдельный `PlayerV2.ratings` (JSON); источник истины для онлайн-партий — `User`. |
| 10 | Дублирование прогресса | `CourseProgress` (по блокам) и `TrainingContract.progress*` (по урокам, в том числе ручной `progressPercentage` из `student.service`) могут расходиться. |
| 11 | Статусы-строки вместо enum | `Course.status`/`visibility`/`level`, `PuzzleBook.status`/`visibility`, `CoachRequest.experience`, `Lead.source/who/level/format`, `LiveGame.winner`, `User.roles` — БД не валидирует значения. У Course одновременно `status`, `visibility` и `isArchived`. |
| 12 | Бинарные данные в основной БД | `Submission.attachmentData` и `MediaBlob.data` (Bytes) раздувают Postgres и бэкапы; для медиа предусмотрен переход на `storage=s3`. |
| 13 | Ссылки внутрь JSON | `Assignment.lessonId`, `CourseProgress.blockId/chapterId`, `PuzzleAttempt.exerciseId`, `Puzzle.sourceExercise` указывают на `_id` внутри JSON (`Course.modules`, `PuzzleBook.exercises`): при правке JSON ссылки молча ломаются. |
| 14 | `SavedGame` без репозитория | Модель и таблица есть, но в `v2/` не используются (остались от переноса из Mongo). |
| 15 | Неполная мультитенантность | У `CourseProgress`, `PuzzleAttempt`, `LiveGame`, чатов нет `clubId`, изоляция клубов для них держится только на косвенных проверках. Во многих таблицах `clubId` nullable. |
