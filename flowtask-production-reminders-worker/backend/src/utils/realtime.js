let ioInstance = null;
const projectPresence = new Map();

function serializePresence(projectId) {
  const room = projectPresence.get(projectId) || new Map();
  return Array.from(room.values()).map((item) => ({ userId: item.userId, name: item.name, email: item.email, connections: item.connections }));
}

export function attachIO(io) {
  ioInstance = io;
}

export function getIO() {
  return ioInstance;
}

export function emitUserEvent(userId, type, payload = {}) {
  if (!ioInstance || !userId) return;
  ioInstance.to(`user:${userId}`).emit('sync:event', { type, payload, at: new Date().toISOString() });
}

export function emitProjectEvent(projectId, type, payload = {}) {
  if (!ioInstance || !projectId) return;
  ioInstance.to(`project:${projectId}`).emit('sync:event', { type, payload, at: new Date().toISOString() });
}

export function joinProjectPresence(socket, project) {
  if (!ioInstance || !project?.id) return;
  const projectId = project.id;
  socket.join(`project:${projectId}`);
  const room = projectPresence.get(projectId) || new Map();
  const current = room.get(socket.userId) || {
    userId: socket.userId,
    name: socket.userName,
    email: socket.userEmail,
    connections: 0
  };
  current.connections += 1;
  room.set(socket.userId, current);
  projectPresence.set(projectId, room);
  ioInstance.to(`project:${projectId}`).emit('presence:update', { projectId, users: serializePresence(projectId) });
}

export function leaveProjectPresence(socket, projectId) {
  if (!ioInstance || !projectId) return;
  const room = projectPresence.get(projectId);
  if (!room) return;
  const current = room.get(socket.userId);
  if (!current) return;
  current.connections -= 1;
  if (current.connections <= 0) room.delete(socket.userId);
  if (room.size === 0) projectPresence.delete(projectId);
  ioInstance.to(`project:${projectId}`).emit('presence:update', { projectId, users: serializePresence(projectId) });
}

export function getProjectPresence(projectId) {
  return serializePresence(projectId);
}
