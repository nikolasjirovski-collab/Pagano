
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../utils/prisma.js';
import { emitProjectEvent, emitUserEvent, getProjectPresence } from '../utils/realtime.js';
import { getProjectAccess, listProjectUserIds } from '../utils/access.js';
import { randomToken, sha256 } from '../utils/hash.js';
import { sendEmail } from '../utils/mail.js';
import { createNotification } from '../utils/notifications.js';

const router = Router();

const projectSchema = z.object({
  name: z.string().min(1).max(80),
  description: z.string().max(500).optional().nullable(),
  color: z.string().max(30).optional().nullable()
});

const inviteSchema = z.object({
  email: z.string().email(),
  role: z.enum(['ADMIN', 'MEMBER']).default('MEMBER')
});

const membershipSchema = z.object({
  role: z.enum(['ADMIN', 'MEMBER'])
});

const acceptInviteSchema = z.object({ token: z.string().min(20) });

function projectSelectForList(userId) {
  return {
    id: true,
    name: true,
    description: true,
    color: true,
    ownerId: true,
    createdAt: true,
    updatedAt: true,
    _count: { select: { tasks: true, members: true } },
    members: { where: { userId }, select: { id: true, role: true } }
  };
}

async function logProjectActivity(projectId, actorId, action, entityType, message, meta = undefined) {
  await prisma.activityEvent.create({ data: { projectId, actorId, action, entityType, message, meta } });
}

router.get('/', async (req, res) => {
  const projects = await prisma.project.findMany({
    where: { members: { some: { userId: req.user.id } } },
    select: projectSelectForList(req.user.id),
    orderBy: { createdAt: 'asc' }
  });
  res.json({ projects: projects.map((project) => ({ ...project, accessRole: project.members[0]?.role || null, members: undefined })) });
});

router.post('/', async (req, res, next) => {
  try {
    const data = projectSchema.parse(req.body);
    const project = await prisma.project.create({
      data: { ...data, ownerId: req.user.id, members: { create: { userId: req.user.id, role: 'OWNER' } } },
      select: projectSelectForList(req.user.id)
    });
    await logProjectActivity(project.id, req.user.id, 'created', 'project', `Создан проект «${project.name}»`);
    emitUserEvent(req.user.id, 'project.created', { projectId: project.id });
    res.status(201).json({ project: { ...project, accessRole: 'OWNER', members: undefined } });
  } catch (error) { next(error); }
});

router.get('/:id/collaboration', async (req, res) => {
  const access = await getProjectAccess(req.params.id, req.user.id);
  if (!access) return res.status(404).json({ message: 'Проект не найден' });
  const [project, audit] = await Promise.all([
    prisma.project.findUnique({
      where: { id: req.params.id },
      include: {
        members: { include: { user: { select: { id: true, name: true, email: true } } }, orderBy: [{ role: 'asc' }, { joinedAt: 'asc' }] },
        invites: { where: { acceptedAt: null, expiresAt: { gt: new Date() } }, orderBy: { createdAt: 'desc' } }
      }
    }),
    prisma.activityEvent.findMany({
      where: { projectId: req.params.id },
      include: { actor: { select: { id: true, name: true, email: true } } },
      orderBy: { createdAt: 'desc' },
      take: 80
    })
  ]);
  res.json({
    project: { id: project.id, name: project.name, color: project.color, accessRole: access.role },
    members: project.members,
    invites: project.invites,
    presence: getProjectPresence(project.id),
    audit
  });
});

router.get('/:id/audit', async (req, res) => {
  const access = await getProjectAccess(req.params.id, req.user.id);
  if (!access) return res.status(404).json({ message: 'Проект не найден' });
  const audit = await prisma.activityEvent.findMany({
    where: { projectId: req.params.id },
    include: { actor: { select: { id: true, name: true, email: true } } },
    orderBy: { createdAt: 'desc' },
    take: 100
  });
  res.json({ audit });
});

router.patch('/:id', async (req, res, next) => {
  try {
    const access = await getProjectAccess(req.params.id, req.user.id);
    if (!access) return res.status(404).json({ message: 'Проект не найден' });
    if (!access.canManage) return res.status(403).json({ message: 'Недостаточно прав' });
    const data = projectSchema.partial().parse(req.body);
    const project = await prisma.project.update({ where: { id: req.params.id }, data, select: projectSelectForList(req.user.id) });
    await logProjectActivity(project.id, req.user.id, 'updated', 'project', `Обновлён проект «${project.name}»`);
    const userIds = await listProjectUserIds(project.id);
    userIds.forEach((userId) => emitUserEvent(userId, 'project.updated', { projectId: project.id }));
    emitProjectEvent(project.id, 'project.updated', { projectId: project.id });
    res.json({ project: { ...project, accessRole: access.role, members: undefined } });
  } catch (error) { next(error); }
});

router.delete('/:id', async (req, res) => {
  const access = await getProjectAccess(req.params.id, req.user.id);
  if (!access) return res.status(404).json({ message: 'Проект не найден' });
  if (access.role !== 'OWNER') return res.status(403).json({ message: 'Удалить проект может только владелец' });
  const userIds = await listProjectUserIds(req.params.id);
  await prisma.project.delete({ where: { id: req.params.id } });
  userIds.forEach((userId) => emitUserEvent(userId, 'project.deleted', { projectId: req.params.id }));
  res.status(204).send();
});

router.post('/:id/invitations', async (req, res, next) => {
  try {
    const access = await getProjectAccess(req.params.id, req.user.id);
    if (!access) return res.status(404).json({ message: 'Проект не найден' });
    if (!access.canManage) return res.status(403).json({ message: 'Недостаточно прав для приглашения участников' });
    const data = inviteSchema.parse(req.body);
    const email = data.email.toLowerCase();
    const existingMember = await prisma.projectMember.findFirst({ where: { projectId: req.params.id, user: { email } } });
    if (existingMember) return res.status(409).json({ message: 'Пользователь уже состоит в проекте' });
    await prisma.projectInvite.updateMany({ where: { projectId: req.params.id, email, acceptedAt: null }, data: { acceptedAt: new Date() } });
    const rawToken = randomToken(32);
    const invite = await prisma.projectInvite.create({ data: { email, role: data.role, tokenHash: sha256(rawToken), expiresAt: new Date(Date.now() + 1000 * 60 * 60 * 24 * 7), projectId: req.params.id, invitedById: req.user.id } });
    const inviteBase = process.env.PROJECT_INVITE_URL || `${process.env.CLIENT_URL?.split(',')[0] || 'http://localhost:5173'}/?inviteToken={token}`;
    const inviteUrl = inviteBase.replace('{token}', rawToken);
    await sendEmail({ to: email, subject: `Приглашение в проект ${access.project.name} в FlowTask`, text: `Вас пригласили в проект ${access.project.name}. Ссылка: ${inviteUrl}`, html: `<p>Вас пригласили в проект <strong>${access.project.name}</strong> в FlowTask.</p><p><a href="${inviteUrl}">Принять приглашение</a></p>` });
    await logProjectActivity(req.params.id, req.user.id, 'created', 'invite', `Отправлено приглашение на ${email}`);
    emitProjectEvent(req.params.id, 'project.invite.created', { projectId: req.params.id });
    res.status(201).json({ message: 'Приглашение отправлено', invite, ...(process.env.NODE_ENV !== 'production' ? { inviteUrl } : {}) });
  } catch (error) { next(error); }
});

router.post('/invitations/accept', async (req, res, next) => {
  try {
    const data = acceptInviteSchema.parse(req.body);
    const invite = await prisma.projectInvite.findUnique({ where: { tokenHash: sha256(data.token) }, include: { project: true } });
    if (!invite || invite.acceptedAt || invite.expiresAt < new Date()) return res.status(400).json({ message: 'Приглашение недействительно или истекло' });
    if (invite.email.toLowerCase() !== req.user.email.toLowerCase()) return res.status(403).json({ message: 'Это приглашение предназначено для другого email' });
    await prisma.projectMember.upsert({ where: { projectId_userId: { projectId: invite.projectId, userId: req.user.id } }, update: { role: invite.role }, create: { projectId: invite.projectId, userId: req.user.id, role: invite.role } });
    await prisma.projectInvite.update({ where: { id: invite.id }, data: { acceptedAt: new Date() } });
    await logProjectActivity(invite.projectId, req.user.id, 'accepted', 'invite', `${req.user.name} присоединился к проекту`);
    const userIds = await listProjectUserIds(invite.projectId);
    userIds.forEach((userId) => emitUserEvent(userId, 'project.member.joined', { projectId: invite.projectId, userId: req.user.id }));
    emitProjectEvent(invite.projectId, 'project.member.joined', { projectId: invite.projectId, userId: req.user.id });
    if (invite.project.ownerId !== req.user.id) {
      const owner = await prisma.user.findUnique({ where: { id: invite.project.ownerId } });
      if (owner) await createNotification({ userId: owner.id, category: 'system', type: 'project_member_joined', title: 'Новый участник в проекте', body: `${req.user.name} присоединился к проекту «${invite.project.name}».`, projectId: invite.projectId, email: owner.email, emailSubject: `Новый участник в ${invite.project.name}` });
    }
    res.json({ message: `Вы присоединились к проекту ${invite.project.name}` });
  } catch (error) { next(error); }
});

router.patch('/:id/members/:memberId', async (req, res, next) => {
  try {
    const access = await getProjectAccess(req.params.id, req.user.id);
    if (!access) return res.status(404).json({ message: 'Проект не найден' });
    if (!access.canManage) return res.status(403).json({ message: 'Недостаточно прав' });
    const target = await prisma.projectMember.findUnique({ where: { id: req.params.memberId }, include: { user: true } });
    if (!target || target.projectId !== req.params.id) return res.status(404).json({ message: 'Участник не найден' });
    if (target.role === 'OWNER') return res.status(400).json({ message: 'Нельзя изменить роль владельца' });
    const data = membershipSchema.parse(req.body);
    const member = await prisma.projectMember.update({ where: { id: target.id }, data: { role: data.role }, include: { user: true } });
    await logProjectActivity(req.params.id, req.user.id, 'updated', 'member', `Роль ${member.user.email} изменена на ${data.role}`);
    await createNotification({ userId: member.userId, category: 'roleChanges', type: 'project_role_changed', title: 'Изменилась ваша роль в проекте', body: `Теперь ваша роль в проекте «${access.project.name}» — ${data.role}.`, projectId: req.params.id, email: member.user.email });
    emitUserEvent(member.userId, 'project.member.updated', { projectId: req.params.id });
    emitProjectEvent(req.params.id, 'project.member.updated', { projectId: req.params.id, memberId: member.id });
    res.json({ member });
  } catch (error) { next(error); }
});

router.delete('/:id/members/:memberId', async (req, res) => {
  const access = await getProjectAccess(req.params.id, req.user.id);
  if (!access) return res.status(404).json({ message: 'Проект не найден' });
  if (!access.canManage) return res.status(403).json({ message: 'Недостаточно прав' });
  const target = await prisma.projectMember.findUnique({ where: { id: req.params.memberId }, include: { user: true } });
  if (!target || target.projectId !== req.params.id) return res.status(404).json({ message: 'Участник не найден' });
  if (target.role === 'OWNER') return res.status(400).json({ message: 'Нельзя удалить владельца' });
  await prisma.projectMember.delete({ where: { id: target.id } });
  await prisma.task.updateMany({ where: { projectId: req.params.id, assigneeId: target.userId }, data: { assigneeId: null } });
  await logProjectActivity(req.params.id, req.user.id, 'removed', 'member', `${target.user.email} удалён из проекта`);
  await createNotification({ userId: target.userId, category: 'roleChanges', type: 'project_member_removed', title: 'Вас удалили из проекта', body: `Вы больше не участвуете в проекте «${access.project.name}».`, projectId: req.params.id, email: target.user.email });
  emitUserEvent(target.userId, 'project.member.removed', { projectId: req.params.id });
  emitProjectEvent(req.params.id, 'project.member.removed', { projectId: req.params.id, memberId: target.id });
  res.status(204).send();
});

export default router;
