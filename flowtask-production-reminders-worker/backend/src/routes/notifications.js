import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../utils/prisma.js';
import { getOrCreateNotificationPreference, notificationPreferenceSelect, NOTIFICATION_CATEGORY_LABELS } from '../utils/notificationPreferences.js';
import { getPublicVapidKey, hasPushConfig, sendPushNotification } from '../utils/push.js';
import { getProjectNotificationSetting, projectNotificationSettingSelect } from '../utils/projectNotificationSettings.js';
import { runAllWorkers } from '../utils/reminderWorker.js';

const router = Router();

const settingsSchema = z.object({
  inAppEnabled: z.boolean().optional(),
  emailEnabled: z.boolean().optional(),
  pushEnabled: z.boolean().optional(),
  assignmentsInApp: z.boolean().optional(),
  assignmentsEmail: z.boolean().optional(),
  assignmentsPush: z.boolean().optional(),
  mentionsInApp: z.boolean().optional(),
  mentionsEmail: z.boolean().optional(),
  mentionsPush: z.boolean().optional(),
  commentsInApp: z.boolean().optional(),
  commentsEmail: z.boolean().optional(),
  commentsPush: z.boolean().optional(),
  roleChangesInApp: z.boolean().optional(),
  roleChangesEmail: z.boolean().optional(),
  roleChangesPush: z.boolean().optional(),
  projectInvitesInApp: z.boolean().optional(),
  projectInvitesEmail: z.boolean().optional(),
  projectInvitesPush: z.boolean().optional(),
  systemInApp: z.boolean().optional(),
  systemEmail: z.boolean().optional(),
  systemPush: z.boolean().optional(),
  weeklyDigestEnabled: z.boolean().optional(),
  dailySummaryEnabled: z.boolean().optional(),
  deadlineRemindersEnabled: z.boolean().optional(),
  reminderLeadMinutes: z.number().int().min(5).max(1440).optional(),
  digestHour: z.number().int().min(0).max(23).optional()
});

const projectSettingsSchema = z.object({
  mutedUntil: z.string().datetime().nullable().optional(),
  muteAll: z.boolean().optional(),
  muteComments: z.boolean().optional(),
  muteAssignments: z.boolean().optional(),
  muteMentions: z.boolean().optional(),
  muteRoleChanges: z.boolean().optional(),
  snoozeLabel: z.string().max(80).nullable().optional()
});

const pushSchema = z.object({
  endpoint: z.string().url(),
  keys: z.object({ p256dh: z.string().min(1), auth: z.string().min(1) })
});

router.get('/', async (req, res) => {
  const [pref, notifications, unreadCount, subscriptionsCount, projectOverrides] = await Promise.all([
    getOrCreateNotificationPreference(req.user.id),
    prisma.notification.findMany({ where: { userId: req.user.id }, orderBy: { createdAt: 'desc' }, take: 100 }),
    prisma.notification.count({ where: { userId: req.user.id, readAt: null } }),
    prisma.pushSubscription.count({ where: { userId: req.user.id } }),
    prisma.projectNotificationSetting.findMany({ where: { userId: req.user.id }, include: { project: { select: { id: true, name: true, color: true } } }, orderBy: { updatedAt: 'desc' }, take: 50 })
  ]);

  res.json({
    notifications,
    unreadCount,
    settings: pref,
    categories: NOTIFICATION_CATEGORY_LABELS,
    projectOverrides,
    push: { configured: hasPushConfig(), publicKey: hasPushConfig() ? getPublicVapidKey() : null, subscriptionsCount }
  });
});

router.get('/settings', async (req, res) => {
  const settings = await getOrCreateNotificationPreference(req.user.id);
  const subscriptionsCount = await prisma.pushSubscription.count({ where: { userId: req.user.id } });
  res.json({
    settings,
    categories: NOTIFICATION_CATEGORY_LABELS,
    push: { configured: hasPushConfig(), publicKey: hasPushConfig() ? getPublicVapidKey() : null, subscriptionsCount }
  });
});

router.patch('/settings', async (req, res) => {
  const data = settingsSchema.parse(req.body);
  await getOrCreateNotificationPreference(req.user.id);
  const settings = await prisma.notificationPreference.update({ where: { userId: req.user.id }, data, select: notificationPreferenceSelect() });
  res.json({ message: 'Настройки уведомлений обновлены', settings });
});

router.get('/projects/:projectId/settings', async (req, res) => {
  const member = await prisma.projectMember.findFirst({ where: { projectId: req.params.projectId, userId: req.user.id } });
  if (!member) return res.status(404).json({ message: 'Проект не найден' });
  const setting = await getProjectNotificationSetting(req.user.id, req.params.projectId);
  const project = await prisma.project.findUnique({ where: { id: req.params.projectId }, select: { id: true, name: true, color: true } });
  res.json({ project, setting });
});

router.patch('/projects/:projectId/settings', async (req, res) => {
  const member = await prisma.projectMember.findFirst({ where: { projectId: req.params.projectId, userId: req.user.id } });
  if (!member) return res.status(404).json({ message: 'Проект не найден' });
  const data = projectSettingsSchema.parse(req.body);
  const setting = await prisma.projectNotificationSetting.upsert({
    where: { userId_projectId: { userId: req.user.id, projectId: req.params.projectId } },
    create: {
      userId: req.user.id,
      projectId: req.params.projectId,
      ...data,
      mutedUntil: data.mutedUntil ? new Date(data.mutedUntil) : null
    },
    update: {
      ...data,
      mutedUntil: data.mutedUntil === undefined ? undefined : data.mutedUntil ? new Date(data.mutedUntil) : null
    },
    select: projectNotificationSettingSelect()
  });
  res.json({ message: 'Настройки проекта обновлены', setting });
});

router.post('/worker/run', async (req, res) => {
  const workerSecret = process.env.WORKER_SECRET;
  if (workerSecret && req.headers['x-worker-secret'] !== workerSecret) return res.status(403).json({ message: 'Недостаточно прав для запуска worker' });
  const result = await runAllWorkers();
  res.json({ message: 'Worker выполнен', result });
});

router.get('/push/public-key', async (_req, res) => {
  res.json({ configured: hasPushConfig(), publicKey: hasPushConfig() ? getPublicVapidKey() : null });
});

router.post('/push/subscribe', async (req, res) => {
  const data = pushSchema.parse(req.body);
  const subscription = await prisma.pushSubscription.upsert({
    where: { endpoint: data.endpoint },
    create: { endpoint: data.endpoint, p256dh: data.keys.p256dh, auth: data.keys.auth, userId: req.user.id, userAgent: req.headers['user-agent'] || null, lastUsedAt: new Date() },
    update: { p256dh: data.keys.p256dh, auth: data.keys.auth, userId: req.user.id, userAgent: req.headers['user-agent'] || null, lastUsedAt: new Date() }
  });
  await prisma.notificationPreference.upsert({ where: { userId: req.user.id }, create: { userId: req.user.id, pushEnabled: true }, update: { pushEnabled: true } });
  res.status(201).json({ message: 'Web push включён', subscriptionId: subscription.id });
});

router.post('/push/unsubscribe', async (req, res) => {
  const data = pushSchema.partial().extend({ endpoint: z.string().url() }).parse(req.body);
  await prisma.pushSubscription.deleteMany({ where: { endpoint: data.endpoint, userId: req.user.id } });
  res.json({ message: 'Web push отключён' });
});

router.post('/push/test', async (req, res) => {
  const me = await prisma.user.findUnique({ where: { id: req.user.id }, select: { name: true } });
  const result = await sendPushNotification(req.user.id, {
    title: 'Тест FlowTask Push',
    body: `Проверка браузерных уведомлений для ${me?.name || 'пользователя'}`,
    url: process.env.CLIENT_URL?.split(',')[0] || 'http://localhost:5173',
    tag: 'flowtask-test',
    data: { kind: 'test' }
  });
  res.json({ message: result.delivered ? 'Тестовое push-уведомление отправлено' : 'Подписка не найдена или VAPID не настроен', result });
});

router.post('/read-all', async (req, res) => {
  await prisma.notification.updateMany({ where: { userId: req.user.id, readAt: null }, data: { readAt: new Date() } });
  res.json({ message: 'Все уведомления отмечены прочитанными' });
});

router.post('/:id/read', async (req, res) => {
  const notification = await prisma.notification.findFirst({ where: { id: req.params.id, userId: req.user.id } });
  if (!notification) return res.status(404).json({ message: 'Уведомление не найдено' });
  const updated = await prisma.notification.update({ where: { id: notification.id }, data: { readAt: notification.readAt || new Date() } });
  res.json({ notification: updated });
});

export default router;
