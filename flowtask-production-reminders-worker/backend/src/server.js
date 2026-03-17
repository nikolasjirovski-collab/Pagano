import 'dotenv/config';
import http from 'http';
import { Server } from 'socket.io';
import cookie from 'cookie';
import { app, allowedOrigins } from './app.js';
import { prisma } from './utils/prisma.js';
import { attachIO, joinProjectPresence, leaveProjectPresence } from './utils/realtime.js';
import { verifyAccessToken } from './utils/jwt.js';
import { getProjectAccess } from './utils/access.js';

const port = Number(process.env.PORT || 4000);
const httpServer = http.createServer(app);

const io = new Server(httpServer, {
  cors: {
    origin: allowedOrigins,
    credentials: true
  }
});

io.use(async (socket, next) => {
  try {
    const cookies = cookie.parse(socket.handshake.headers.cookie || '');
    const token = cookies.flowtask_access;
    if (!token) return next(new Error('UNAUTHORIZED'));
    const payload = verifyAccessToken(token);
    const user = await prisma.user.findUnique({ where: { id: payload.sub }, select: { id: true, name: true, email: true } });
    if (!user) return next(new Error('UNAUTHORIZED'));
    socket.userId = user.id;
    socket.userName = user.name;
    socket.userEmail = user.email;
    socket.watchingProjectId = null;
    next();
  } catch {
    next(new Error('UNAUTHORIZED'));
  }
});

io.on('connection', (socket) => {
  socket.join(`user:${socket.userId}`);
  socket.emit('sync:ready', { ok: true, userId: socket.userId });

  socket.on('presence:watch', async ({ projectId }) => {
    if (socket.watchingProjectId) {
      leaveProjectPresence(socket, socket.watchingProjectId);
      socket.leave(`project:${socket.watchingProjectId}`);
      socket.watchingProjectId = null;
    }

    if (!projectId) return;
    const access = await getProjectAccess(projectId, socket.userId);
    if (!access) return;
    socket.watchingProjectId = projectId;
    joinProjectPresence(socket, access.project);
  });

  socket.on('disconnect', () => {
    if (socket.watchingProjectId) leaveProjectPresence(socket, socket.watchingProjectId);
  });
});

attachIO(io);

const server = httpServer.listen(port, () => {
  console.log(`FlowTask API + Collaboration WebSocket running on http://localhost:${port}`);
});

async function shutdown() {
  await prisma.$disconnect();
  io.close();
  server.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
