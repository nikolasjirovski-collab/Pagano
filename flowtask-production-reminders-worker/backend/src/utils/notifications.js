import { prisma } from './prisma.js';
import { emitUserEvent } from './realtime.js';
import { sendEmail } from './mail.js';
import { getOrCreateNotificationPreference, resolveNotificationChannels } from './notificationPreferences.js';
import { sendPushNotification } from './push.js';
import { getProjectNotificationSetting, isProjectNotificationMuted } from './projectNotificationSettings.js';

export async function createNotification({
  userId,
  type,
  category = 'system',
  title,
  body,
  link = null,
  projectId = null,
  taskId = null,
  meta = undefined,
  email = null,
  emailSubject = null,
  push = null,
  ignoreProjectMute = false
}) {
  const pref = await getOrCreateNotificationPreference(userId);
  const channels = resolveNotificationChannels(pref, category);

  if (projectId && !ignoreProjectMute) {
    const projectSetting = await getProjectNotificationSetting(userId, projectId);
    if (isProjectNotificationMuted(projectSetting, category)) return null;
  }

  let notification = null;
  if (channels.inApp) {
    notification = await prisma.notification.create({
      data: { userId, type, title, body, link, projectId, taskId, meta: { category, ...(meta || {}) } }
    });
    emitUserEvent(userId, 'notification.created', { notificationId: notification.id, type, category, projectId, taskId });
  }

  if (channels.email && email) {
    await sendEmail({
      to: email,
      subject: emailSubject || title,
      text: `${title}\n\n${body}${link ? `\n\nОткрыть: ${link}` : ''}`,
      html: `<p><strong>${title}</strong></p><p>${body}</p>${link ? `<p><a href="${link}">Открыть в FlowTask</a></p>` : ''}`
    });
  }

  if (channels.push) {
    await sendPushNotification(userId, {
      title,
      body,
      url: link || process.env.CLIENT_URL?.split(',')[0] || 'http://localhost:5173',
      tag: push?.tag || `${category}:${taskId || projectId || type}`,
      data: { projectId, taskId, type, category, ...(push?.data || {}) }
    });
  }

  return notification;
}

export async function createBulkNotifications(items = []) {
  const filtered = items.filter((item, index) => item?.userId && items.findIndex((other) => other.userId === item.userId && other.title === item.title && other.taskId === item.taskId && other.projectId === item.projectId) === index);
  const results = [];
  for (const item of filtered) results.push(await createNotification(item));
  return results;
}
