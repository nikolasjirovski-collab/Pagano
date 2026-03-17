import { prisma } from './prisma.js';
import { createNotification } from './notifications.js';

function startOfToday(hour = 0) {
  const d = new Date();
  d.setHours(hour, 0, 0, 0);
  return d;
}

function endOfToday() {
  const d = new Date();
  d.setHours(23, 59, 59, 999);
  return d;
}

async function ensureDelivery(key, kind, userId, projectId = null, taskId = null, targetDate = null, metadata = null) {
  try {
    await prisma.notificationDeliveryLog.create({ data: { key, kind, userId, projectId, taskId, targetDate, metadata } });
    return true;
  } catch {
    return false;
  }
}

export async function runDeadlineReminderWorker({ now = new Date() } = {}) {
  const prefs = await prisma.notificationPreference.findMany({ where: { deadlineRemindersEnabled: true } });
  let sent = 0;
  for (const pref of prefs) {
    const windowStart = new Date(now.getTime());
    const windowEnd = new Date(now.getTime() + pref.reminderLeadMinutes * 60 * 1000);
    const tasks = await prisma.task.findMany({
      where: {
        dueDate: { gte: windowStart, lte: windowEnd },
        status: { not: 'DONE' },
        OR: [{ assigneeId: pref.userId }, { ownerId: pref.userId }]
      },
      include: { project: true, assignee: true, owner: true }
    });
    for (const task of tasks) {
      const key = `deadline:${pref.userId}:${task.id}:${task.dueDate?.toISOString()}:${pref.reminderLeadMinutes}`;
      const ok = await ensureDelivery(key, 'deadline_reminder', pref.userId, task.projectId, task.id, task.dueDate, { reminderLeadMinutes: pref.reminderLeadMinutes });
      if (!ok) continue;
      await createNotification({
        userId: pref.userId,
        type: 'deadline_reminder',
        category: 'system',
        title: 'Скоро дедлайн задачи',
        body: `Задача «${task.title}» истекает в ближайшие ${pref.reminderLeadMinutes} мин.`,
        projectId: task.projectId,
        taskId: task.id,
        link: `${process.env.CLIENT_URL?.split(',')[0] || 'http://localhost:5173'}${task.projectId ? `/?project=${task.projectId}&task=${task.id}` : `/?task=${task.id}`}`,
        email: task.assignee?.id === pref.userId ? task.assignee?.email : task.owner?.email,
        emailSubject: `Напоминание о дедлайне: ${task.title}`,
        meta: { kind: 'deadline_reminder', dueDate: task.dueDate }
      });
      sent += 1;
    }
  }
  return { sent };
}

async function createDigestForUser(pref, type) {
  const now = new Date();
  const since = type === 'weekly' ? new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000) : startOfToday();
  const until = type === 'weekly' ? now : endOfToday();
  const tasks = await prisma.task.findMany({
    where: {
      AND: [
        { OR: [{ assigneeId: pref.userId }, { ownerId: pref.userId }] },
        { status: { not: 'DONE' } },
        { OR: [{ dueDate: { gte: since, lte: until } }, { updatedAt: { gte: since } }] }
      ]
    },
    include: { project: true },
    orderBy: [{ dueDate: 'asc' }, { updatedAt: 'desc' }],
    take: 12
  });
  if (!tasks.length) return false;
  const dateKey = type === 'weekly' ? `${now.getUTCFullYear()}-W${Math.ceil((((now - new Date(now.getUTCFullYear(),0,1)) / 86400000) + new Date(now.getUTCFullYear(),0,1).getDay()+1)/7)}` : now.toISOString().slice(0,10);
  const key = `digest:${type}:${pref.userId}:${dateKey}`;
  const ok = await ensureDelivery(key, `${type}_digest`, pref.userId, null, null, now, { size: tasks.length });
  if (!ok) return false;
  const body = tasks.map((task, i) => `${i + 1}. ${task.title}${task.project ? ` · ${task.project.name}` : ''}${task.dueDate ? ` · дедлайн ${new Date(task.dueDate).toLocaleString('ru-RU')}` : ''}`).join('\n');
  await createNotification({
    userId: pref.userId,
    type: `${type}_digest`,
    category: 'system',
    title: type === 'weekly' ? 'Еженедельный digest FlowTask' : 'Ежедневный digest FlowTask',
    body: `У вас ${tasks.length} активных задач в digest. Откройте центр уведомлений, чтобы быстро вернуться к работе.`,
    link: process.env.CLIENT_URL?.split(',')[0] || 'http://localhost:5173',
    meta: { kind: `${type}_digest`, tasks: tasks.map((t) => ({ id: t.id, title: t.title, dueDate: t.dueDate, projectId: t.projectId })) },
    email: (await prisma.user.findUnique({ where: { id: pref.userId }, select: { email: true } }))?.email,
    emailSubject: type === 'weekly' ? 'FlowTask weekly digest' : 'FlowTask daily digest',
    push: { tag: `${type}-digest` }
  });
  // augment email body by directly sending a second summarized notification in-app isn't needed; keep meta
  return true;
}

export async function runDigestWorker() {
  const prefs = await prisma.notificationPreference.findMany();
  let daily = 0;
  let weekly = 0;
  const currentHour = new Date().getHours();
  const day = new Date().getDay();
  for (const pref of prefs) {
    if (pref.digestHour !== currentHour) continue;
    if (pref.dailySummaryEnabled && await createDigestForUser(pref, 'daily')) daily += 1;
    if (pref.weeklyDigestEnabled && day === 1 && await createDigestForUser(pref, 'weekly')) weekly += 1;
  }
  return { daily, weekly };
}

export async function runAllWorkers() {
  const deadline = await runDeadlineReminderWorker();
  const digest = await runDigestWorker();
  return { deadline, digest, ranAt: new Date().toISOString() };
}
