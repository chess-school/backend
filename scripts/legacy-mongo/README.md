# legacy-mongo — разовый перенос данных из MongoDB Atlas в PostgreSQL

Приложение больше НЕ использует MongoDB. Здесь лежат только ETL-скрипты переноса старых данных
и копии прежних mongoose-моделей, которые им нужны для чтения коллекций.

mongoose не входит в зависимости проекта. Чтобы запустить перенос:

```bash
npm i --no-save mongoose@8
MONGO_URI='mongodb+srv://...' node scripts/legacy-mongo/migrate-users.js
```

Порядок (зависимости по внешним ключам): users → coaching → tenant/multitenancy → content →
puzzles/positions → learning → payments → notifications → realtime-misc. После успешного переноса
каталог можно удалить.
