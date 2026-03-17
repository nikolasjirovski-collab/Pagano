import { prisma } from '../utils/prisma.js';
import { verifyAccessToken } from '../utils/jwt.js';
import { getAccessTokenFromRequest } from '../utils/auth.js';

export async function requireAuth(req, res, next) {
  try {
    const token = getAccessTokenFromRequest(req);
    if (!token) return res.status(401).json({ message: 'Требуется авторизация' });

    const payload = verifyAccessToken(token);
    const user = await prisma.user.findUnique({
      where: { id: payload.sub },
      select: { id: true, name: true, email: true, emailVerifiedAt: true, createdAt: true }
    });

    if (!user) return res.status(401).json({ message: 'Пользователь не найден' });
    req.user = user;
    next();
  } catch {
    res.status(401).json({ message: 'Недействительный токен' });
  }
}
