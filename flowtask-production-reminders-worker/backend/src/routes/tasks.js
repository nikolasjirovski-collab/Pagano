
import { Router } from 'express';
import { z } from 'zod';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import fsp from 'fs/promises';
import { fileURLToPath } from 'url';
import { prisma } from '../utils/prisma.js';
import { emitProjectEvent, emitUserEvent } from '../utils/realtime.js';
import { getProjectAccess, listProjectUserIds, taskAccessibleWhere } from '../utils/access.js';
import { createBulkNotifications, createNotification } from '../utils/notifications.js';

const router = Router();
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const uploadsDir = path.resolve(__dirname, '..', '..', 'uploads');
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

const taskSchema = z.object({
  title: z.string().min(1).max(160),
  description: z.string().max(2000).optional().nullable(),
  status: z.enum(['TODO', 'IN_PROGRESS', 'DONE']).optional(),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH']).optional(),
  dueDate: z.string().datetime().optional().nullable(),
  projectId: z.string().optional().nullable(),
  assigneeId: z.string().optional().nullable(),
  position: z.number().int().optional()
});
const subtaskSchema = z.object({ title: z.string().min(1).max(160), completed: z.boolean().optional() });
const commentSchema = z.object({ body: z.string().min(1).max(2000) });
const includeTask = { project: { select: { id: true, name: true, color: true } }, subtasks: true, assignee: { select: { id: true, name: true, email: true } } };

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadsDir),
    filename: (_req, file, cb) => {
      const safeBase = path.basename(file.originalname).replace(/[^a-zA-Z0-9._-]/g, '_');
      cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}-${safeBase}`);
    }
  }),
  limits: { fileSize: 8 * 1024 * 1024 }
});

async function emitTaskChange(task, type, payload = {}) {
  if (task.projectId) {
    const userIds = await listProjectUserIds(task.projectId);
    userIds.forEach((userId) => emitUserEvent(userId, type, { taskId: task.id, projectId: task.projectId, ...payload }));
    emitProjectEvent(task.projectId, type, { taskId: task.id, projectId: task.projectId, ...payload });
  } else {
    emitUserEvent(task.ownerId, type, { taskId: task.id, ...payload });
  }
}

async function logTaskActivity(task, actorId, action, entityType, message, meta = undefined) {
  await prisma.activityEvent.create({ data: { actorId, taskId: task.id, projectId: task.projectId, action, entityType, message, meta } });
}

async function validateTaskAccess(userId, projectId, assigneeId) {
  if (!projectId) {
    if (assigneeId && assigneeId !== userId) throw new Error('PERSONAL_TASK_ASSIGNEE');
    return { project: null, access: null };
  }
  const access = await getProjectAccess(projectId, userId);
  if (!access) throw new Error('INVALID_PROJECT');
  if (assigneeId) {
    const member = await prisma.projectMember.findFirst({ where: { projectId, userId: assigneeId } });
    if (!member) throw new Error('INVALID_ASSIGNEE');
  }
  return { project: access.project, access };
}

async function loadAccessibleTask(taskId, userId) {
  return prisma.task.findFirst({ where: { id: taskId, ...(await taskAccessibleWhere(userId)) }, include: includeTask });
}

async function getTaskLink(task) {
  const base = process.env.CLIENT_URL?.split(',')[0] || 'http://localhost:5173';
  return `${base}/?taskId=${task.id}`;
}

async function notifyAssignee(task, assigneeId, triggeredByUserId, title) {
  if (!assigneeId || assigneeId === triggeredByUserId) return;
  const assignee = await prisma.user.findUnique({ where: { id: assigneeId } });
  if (!assignee) return;
  await createNotification({
    userId: assignee.id,
    category: 'assignments',
    type: 'task_assigned',
    title: title || 'Вам назначили задачу',
    body: `Задача «${task.title}» назначена вам.`,
    projectId: task.projectId,
    taskId: task.id,
    link: await getTaskLink(task),
    email: assignee.email,
    emailSubject: `Новая задача: ${task.title}`
  });
}

async function findMentionedUsers(task, body) {
  if (!task.projectId) return [];
  const members = await prisma.projectMember.findMany({ where: { projectId: task.projectId }, include: { user: true } });
  const lower = body.toLowerCase();
  const mentioned = [];
  for (const member of members) {
    const nameToken = `@${member.user.name.toLowerCase().replace(/\s+/g, '')}`;
    const emailToken = `@${member.user.email.toLowerCase()}`;
    if (lower.includes(nameToken) || lower.includes(emailToken)) mentioned.push(member.user);
  }
  return mentioned;
}

router.get('/', async (req, res) => {
  const tasks = await prisma.task.findMany({ where: await taskAccessibleWhere(req.user.id), include: includeTask, orderBy: [{ dueDate: 'asc' }, { createdAt: 'desc' }] });
  res.json({ tasks });
});

router.get('/:id/details', async (req, res) => {
  const task = await loadAccessibleTask(req.params.id, req.user.id);
  if (!task) return res.status(404).json({ message: 'Задача не найдена' });
  const [comments, attachments, activity] = await Promise.all([
    prisma.taskComment.findMany({ where: { taskId: task.id }, include: { author: { select: { id: true, name: true, email: true } } }, orderBy: { createdAt: 'asc' } }),
    prisma.taskAttachment.findMany({ where: { taskId: task.id }, include: { uploadedBy: { select: { id: true, name: true, email: true } } }, orderBy: { createdAt: 'desc' } }),
    prisma.activityEvent.findMany({ where: { taskId: task.id }, include: { actor: { select: { id: true, name: true, email: true } } }, orderBy: { createdAt: 'desc' }, take: 50 })
  ]);
  res.json({ comments, attachments, activity });
});

router.post('/', async (req, res, next) => {
  try {
    const data = taskSchema.parse(req.body);
    await validateTaskAccess(req.user.id, data.projectId, data.assigneeId);
    const task = await prisma.task.create({ data: { ...data, dueDate: data.dueDate ? new Date(data.dueDate) : null, ownerId: req.user.id, assigneeId: data.assigneeId || null }, include: includeTask });
    await logTaskActivity(task, req.user.id, 'created', 'task', `Создана задача «${task.title}»`);
    await notifyAssignee(task, task.assigneeId, req.user.id, 'Вам назначили новую задачу');
    await emitTaskChange(task, 'task.created');
    res.status(201).json({ task });
  } catch (error) {
    if (error.message === 'INVALID_PROJECT') return res.status(400).json({ message: 'Неверный projectId' });
    if (error.message === 'INVALID_ASSIGNEE') return res.status(400).json({ message: 'Исполнитель должен быть участником проекта' });
    if (error.message === 'PERSONAL_TASK_ASSIGNEE') return res.status(400).json({ message: 'Для личной задачи исполнителем можете быть только вы' });
    next(error);
  }
});

router.patch('/:id', async (req, res, next) => {
  try {
    const existing = await loadAccessibleTask(req.params.id, req.user.id);
    if (!existing) return res.status(404).json({ message: 'Задача не найдена' });
    const data = taskSchema.partial().parse(req.body);
    const nextProjectId = data.projectId === undefined ? existing.projectId : data.projectId;
    const nextAssigneeId = data.assigneeId === undefined ? existing.assigneeId : data.assigneeId;
    await validateTaskAccess(req.user.id, nextProjectId, nextAssigneeId);
    const task = await prisma.task.update({ where: { id: req.params.id }, data: { ...data, assigneeId: data.assigneeId === undefined ? undefined : data.assigneeId, dueDate: data.dueDate === null ? null : data.dueDate ? new Date(data.dueDate) : undefined }, include: includeTask });
    await logTaskActivity(task, req.user.id, 'updated', 'task', `Обновлена задача «${task.title}»`);
    if (existing.assigneeId !== task.assigneeId && task.assigneeId) await notifyAssignee(task, task.assigneeId, req.user.id, 'Вам переназначили задачу');
    await emitTaskChange(task, 'task.updated');
    if (existing.projectId && existing.projectId !== task.projectId) {
      const userIds = await listProjectUserIds(existing.projectId);
      userIds.forEach((userId) => emitUserEvent(userId, 'task.moved', { taskId: task.id, fromProjectId: existing.projectId, toProjectId: task.projectId }));
      emitProjectEvent(existing.projectId, 'task.moved', { taskId: task.id, fromProjectId: existing.projectId, toProjectId: task.projectId });
    }
    res.json({ task });
  } catch (error) {
    if (error.message === 'INVALID_PROJECT') return res.status(400).json({ message: 'Неверный projectId' });
    if (error.message === 'INVALID_ASSIGNEE') return res.status(400).json({ message: 'Исполнитель должен быть участником проекта' });
    if (error.message === 'PERSONAL_TASK_ASSIGNEE') return res.status(400).json({ message: 'Для личной задачи исполнителем можете быть только вы' });
    next(error);
  }
});

router.delete('/:id', async (req, res) => {
  const existing = await prisma.task.findFirst({ where: { id: req.params.id, ...(await taskAccessibleWhere(req.user.id)) } });
  if (!existing) return res.status(404).json({ message: 'Задача не найдена' });
  await emitTaskChange(existing, 'task.deleted');
  await prisma.task.delete({ where: { id: req.params.id } });
  res.status(204).send();
});

router.post('/:id/subtasks', async (req, res, next) => {
  try {
    const data = subtaskSchema.parse(req.body);
    const task = await prisma.task.findFirst({ where: { id: req.params.id, ...(await taskAccessibleWhere(req.user.id)) } });
    if (!task) return res.status(404).json({ message: 'Задача не найдена' });
    const subtask = await prisma.subtask.create({ data: { ...data, taskId: req.params.id } });
    await logTaskActivity(task, req.user.id, 'created', 'subtask', `Добавлена подзадача «${subtask.title}»`);
    await emitTaskChange(task, 'subtask.created', { subtaskId: subtask.id });
    res.status(201).json({ subtask });
  } catch (error) { next(error); }
});

router.patch('/subtasks/:subtaskId', async (req, res, next) => {
  try {
    const data = subtaskSchema.partial().parse(req.body);
    const subtask = await prisma.subtask.findFirst({ where: { id: req.params.subtaskId, task: await taskAccessibleWhere(req.user.id) }, include: { task: true } });
    if (!subtask) return res.status(404).json({ message: 'Подзадача не найдена' });
    const updated = await prisma.subtask.update({ where: { id: req.params.subtaskId }, data });
    await logTaskActivity(subtask.task, req.user.id, 'updated', 'subtask', `Обновлена подзадача «${updated.title}»`);
    await emitTaskChange(subtask.task, 'subtask.updated', { subtaskId: updated.id });
    res.json({ subtask: updated });
  } catch (error) { next(error); }
});

router.delete('/subtasks/:subtaskId', async (req, res) => {
  const subtask = await prisma.subtask.findFirst({ where: { id: req.params.subtaskId, task: await taskAccessibleWhere(req.user.id) }, include: { task: true } });
  if (!subtask) return res.status(404).json({ message: 'Подзадача не найдена' });
  await prisma.subtask.delete({ where: { id: req.params.subtaskId } });
  await logTaskActivity(subtask.task, req.user.id, 'deleted', 'subtask', `Удалена подзадача «${subtask.title}»`);
  await emitTaskChange(subtask.task, 'subtask.deleted', { subtaskId: req.params.subtaskId });
  res.status(204).send();
});

router.post('/:id/comments', async (req, res, next) => {
  try {
    const data = commentSchema.parse(req.body);
    const task = await prisma.task.findFirst({ where: { id: req.params.id, ...(await taskAccessibleWhere(req.user.id)) }, include: { assignee: true, owner: true, project: true } });
    if (!task) return res.status(404).json({ message: 'Задача не найдена' });
    const comment = await prisma.taskComment.create({ data: { taskId: task.id, authorId: req.user.id, body: data.body }, include: { author: { select: { id: true, name: true, email: true } } } });
    const mentionedUsers = await findMentionedUsers(task, data.body);
    await logTaskActivity(task, req.user.id, 'created', 'comment', 'Добавлен комментарий', { commentId: comment.id, mentions: mentionedUsers.map((u) => u.id) });
    const baseLink = await getTaskLink(task);
    const notifyItems = [];
    for (const mentioned of mentionedUsers) {
      if (mentioned.id === req.user.id) continue;
      notifyItems.push({ userId: mentioned.id, category: 'mentions', type: 'mention', title: 'Вас упомянули в комментарии', body: `${comment.author.name} упомянул(а) вас в задаче «${task.title}».`, projectId: task.projectId, taskId: task.id, link: baseLink, email: mentioned.email, emailSubject: `Упоминание в задаче ${task.title}` });
    }
    for (const target of [task.assignee, task.owner]) {
      if (!target || target.id === req.user.id) continue;
      notifyItems.push({ userId: target.id, category: 'comments', type: 'task_comment', title: 'Новый комментарий в задаче', body: `${comment.author.name} оставил(а) комментарий в задаче «${task.title}».`, projectId: task.projectId, taskId: task.id, link: baseLink, email: target.email, emailSubject: `Комментарий в задаче ${task.title}` });
    }
    await createBulkNotifications(notifyItems);
    await emitTaskChange(task, 'comment.created', { commentId: comment.id });
    res.status(201).json({ comment, mentions: mentionedUsers.map((u) => ({ id: u.id, name: u.name, email: u.email })) });
  } catch (error) { next(error); }
});

router.delete('/comments/:commentId', async (req, res) => {
  const comment = await prisma.taskComment.findFirst({ where: { id: req.params.commentId, task: await taskAccessibleWhere(req.user.id) }, include: { task: true } });
  if (!comment) return res.status(404).json({ message: 'Комментарий не найден' });
  if (comment.authorId !== req.user.id) {
    const access = comment.task.projectId ? await getProjectAccess(comment.task.projectId, req.user.id) : null;
    if (!access?.canManage) return res.status(403).json({ message: 'Удалить комментарий может автор или админ проекта' });
  }
  await prisma.taskComment.delete({ where: { id: req.params.commentId } });
  await logTaskActivity(comment.task, req.user.id, 'deleted', 'comment', 'Комментарий удалён', { commentId: comment.id });
  await emitTaskChange(comment.task, 'comment.deleted', { commentId: comment.id });
  res.status(204).send();
});

router.post('/:id/attachments', upload.single('file'), async (req, res) => {
  const task = await prisma.task.findFirst({ where: { id: req.params.id, ...(await taskAccessibleWhere(req.user.id)) }, include: { assignee: true, owner: true } });
  if (!task) {
    if (req.file?.path) await fsp.unlink(req.file.path).catch(() => {});
    return res.status(404).json({ message: 'Задача не найдена' });
  }
  if (!req.file) return res.status(400).json({ message: 'Файл не получен' });
  const attachment = await prisma.taskAttachment.create({ data: { taskId: task.id, uploadedById: req.user.id, filename: req.file.filename, originalName: req.file.originalname, mimeType: req.file.mimetype, size: req.file.size, path: req.file.path, url: `/uploads/${req.file.filename}` }, include: { uploadedBy: { select: { id: true, name: true, email: true } } } });
  await logTaskActivity(task, req.user.id, 'created', 'attachment', `Загружен файл «${attachment.originalName}»`, { attachmentId: attachment.id });
  await emitTaskChange(task, 'attachment.created', { attachmentId: attachment.id });
  res.status(201).json({ attachment });
});

router.delete('/attachments/:attachmentId', async (req, res) => {
  const attachment = await prisma.taskAttachment.findFirst({ where: { id: req.params.attachmentId, task: await taskAccessibleWhere(req.user.id) }, include: { task: true } });
  if (!attachment) return res.status(404).json({ message: 'Файл не найден' });
  await prisma.taskAttachment.delete({ where: { id: attachment.id } });
  await fsp.unlink(attachment.path).catch(() => {});
  await logTaskActivity(attachment.task, req.user.id, 'deleted', 'attachment', `Удалён файл «${attachment.originalName}»`, { attachmentId: attachment.id });
  await emitTaskChange(attachment.task, 'attachment.deleted', { attachmentId: attachment.id });
  res.status(204).send();
});

export default router;
