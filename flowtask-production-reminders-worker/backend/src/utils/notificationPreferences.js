import { prisma } from './prisma.js';

export const NOTIFICATION_CATEGORY_LABELS = {
  assignments: 'Назначения',
  mentions: 'Упоминания',
  comments: 'Комментарии',
  roleChanges: 'Роли и доступ',
  projectInvites: 'Приглашения',
  system: 'Системные'
};

const DEFAULT_PREFS = {
  inAppEnabled: true,
  emailEnabled: true,
  pushEnabled: false,
  assignmentsInApp: true,
  assignmentsEmail: true,
  assignmentsPush: true,
  mentionsInApp: true,
  mentionsEmail: true,
  mentionsPush: true,
  commentsInApp: true,
  commentsEmail: false,
  commentsPush: false,
  roleChangesInApp: true,
  roleChangesEmail: true,
  roleChangesPush: false,
  projectInvitesInApp: true,
  projectInvitesEmail: true,
  projectInvitesPush: false,
  systemInApp: true,
  systemEmail: false,
  systemPush: false,
  weeklyDigestEnabled: false,
  dailySummaryEnabled: false,
  deadlineRemindersEnabled: true,
  reminderLeadMinutes: 60,
  digestHour: 9
};

export async function getOrCreateNotificationPreference(userId) {
  let pref = await prisma.notificationPreference.findUnique({ where: { userId } });
  if (!pref) pref = await prisma.notificationPreference.create({ data: { userId, ...DEFAULT_PREFS } });
  return pref;
}

export function resolveNotificationChannels(pref, category = 'system') {
  const key = category in NOTIFICATION_CATEGORY_LABELS ? category : 'system';
  return {
    inApp: Boolean(pref.inAppEnabled && pref[`${key}InApp`] !== false),
    email: Boolean(pref.emailEnabled && pref[`${key}Email`] === true),
    push: Boolean(pref.pushEnabled && pref[`${key}Push`] === true)
  };
}

export function notificationPreferenceSelect() {
  return {
    id: true,
    userId: true,
    inAppEnabled: true,
    emailEnabled: true,
    pushEnabled: true,
    assignmentsInApp: true,
    assignmentsEmail: true,
    assignmentsPush: true,
    mentionsInApp: true,
    mentionsEmail: true,
    mentionsPush: true,
    commentsInApp: true,
    commentsEmail: true,
    commentsPush: true,
    roleChangesInApp: true,
    roleChangesEmail: true,
    roleChangesPush: true,
    projectInvitesInApp: true,
    projectInvitesEmail: true,
    projectInvitesPush: true,
    systemInApp: true,
    systemEmail: true,
    systemPush: true,
    weeklyDigestEnabled: true,
    dailySummaryEnabled: true,
    deadlineRemindersEnabled: true,
    reminderLeadMinutes: true,
    digestHour: true,
    updatedAt: true,
    createdAt: true
  };
}
