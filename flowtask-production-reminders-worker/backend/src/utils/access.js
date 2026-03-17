import { prisma } from './prisma.js';

export async function getProjectAccess(projectId, userId) {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    include: {
      members: {
        where: { userId },
        include: { user: { select: { id: true, name: true, email: true } } }
      }
    }
  });

  if (!project) return null;
  const membership = project.members[0] || null;
  if (!membership) return null;
  return {
    project,
    membership,
    role: membership.role,
    canManage: membership.role === 'OWNER' || membership.role === 'ADMIN'
  };
}

export async function listProjectUserIds(projectId) {
  const members = await prisma.projectMember.findMany({
    where: { projectId },
    select: { userId: true }
  });
  return members.map((item) => item.userId);
}

export async function taskAccessibleWhere(userId) {
  const memberships = await prisma.projectMember.findMany({
    where: { userId },
    select: { projectId: true }
  });
  const projectIds = memberships.map((item) => item.projectId);
  return {
    OR: [
      { ownerId: userId, projectId: null },
      { projectId: { in: projectIds.length ? projectIds : ['__none__'] } }
    ]
  };
}
