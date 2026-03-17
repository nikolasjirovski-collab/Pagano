import { prisma } from './prisma.js';

export function projectNotificationSettingSelect() {
  return {
    id: true,
    userId: true,
    projectId: true,
    mutedUntil: true,
    muteAll: true,
    muteComments: true,
    muteAssignments: true,
    muteMentions: true,
    muteRoleChanges: true,
    snoozeLabel: true,
    createdAt: true,
    updatedAt: true
  };
}

export async function getProjectNotificationSetting(userId, projectId) {
  return prisma.projectNotificationSetting.findUnique({
    where: { userId_projectId: { userId, projectId } },
    select: projectNotificationSettingSelect()
  });
}

export function isProjectNotificationMuted(setting, category = 'system') {
  if (!setting) return false;
  if (setting.muteAll) return true;
  if (setting.mutedUntil && new Date(setting.mutedUntil) > new Date()) return true;
  if (category === 'comments' && setting.muteComments) return true;
  if (category === 'assignments' && setting.muteAssignments) return true;
  if (category === 'mentions' && setting.muteMentions) return true;
  if (category === 'roleChanges' && setting.muteRoleChanges) return true;
  return false;
}
