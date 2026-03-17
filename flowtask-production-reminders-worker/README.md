# FlowTask Production Reminders + Digest Worker Upgrade

Этот апгрейд добавляет в FlowTask следующий сильный шаг:
- **deadline reminders** по задачам
- **daily / weekly digest worker**
- **snooze / mute уведомлений по проектам**
- ручной запуск worker из UI и через backend script
- защиту от дублей через `NotificationDeliveryLog`

## Что нового
- новые поля в `NotificationPreference`:
  - `deadlineRemindersEnabled`
  - `reminderLeadMinutes`
  - `digestHour`
- новая модель `ProjectNotificationSetting`
- новая модель `NotificationDeliveryLog`
- worker `backend/src/worker.js`
- логика digest/reminder в `backend/src/utils/reminderWorker.js`
- mute/snooze настроек проекта в `Notification Center`

## Быстрый старт

### 1) PostgreSQL
```bash
docker compose up -d
```

### 2) Backend
```bash
cd backend
cp ../.env.example .env
npm install
npx prisma generate
npx prisma migrate dev --name reminders_digest_project_mute
npm run dev
```

### 3) Frontend
```bash
cd frontend
cp ../.env.example .env
npm install
npm run dev
```

## Запуск worker
Одноразовый локальный запуск:
```bash
cd backend
npm run worker:run
```

Ручной запуск через UI:
- открой `Notification Center`
- нажми `Запустить worker сейчас`

Ручной запуск через API:
```bash
curl -X POST http://localhost:4000/api/notifications/worker/run \
  -H "Cookie: ..." \
  -H "x-worker-secret: your-secret"
```

## Новые env-переменные
- `WORKER_SECRET` — секрет для ручного запуска worker по API
- `NOTIFICATION_EMAILS_ENABLED`
- `VAPID_PUBLIC_KEY`
- `VAPID_PRIVATE_KEY`
- `VAPID_SUBJECT`

## Как это работает
### Deadline reminders
Worker находит незавершённые задачи, чей дедлайн попадает в окно `reminderLeadMinutes`, и создаёт уведомление один раз.

### Daily / Weekly digest
Worker собирает активные задачи пользователя и отправляет digest:
- daily — каждый день в `digestHour`
- weekly — по понедельникам в `digestHour`

### Project snooze / mute
Для выбранного проекта можно:
- выключить все уведомления
- отключить только comments / assignments / mentions / role changes
- поставить snooze на 1 час, 8 часов или 1 день

## Новые API ручки
- `GET /api/notifications`
- `GET /api/notifications/settings`
- `PATCH /api/notifications/settings`
- `GET /api/notifications/projects/:projectId/settings`
- `PATCH /api/notifications/projects/:projectId/settings`
- `POST /api/notifications/worker/run`

## Ограничения текущей реализации
- worker пока одноразовый, без встроенного cron scheduler
- в production лучше запускать worker по cron / queue / scheduler
- digest сейчас собирается по базовой логике без умного batching
- проектные mute-настройки влияют на новые уведомления, но не убирают уже созданные

## Что поставить следующим апгрейдом
- cron scheduler + Redis queue
- smart batching уведомлений
- SLA / escalation rules
- quiet hours и timezone-aware delivery
