import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../utils/prisma.js';
import { comparePassword, hashPassword, randomToken, sha256 } from '../utils/hash.js';
import { requireAuth } from '../middleware/auth.js';
import {
  clearAuthCookies,
  createSession,
  getRefreshTokenFromRequest,
  revokeAllUserRefreshTokens,
  revokeRefreshToken,
  rotateRefreshToken,
  setAuthCookies
} from '../utils/auth.js';
import { sendEmail } from '../utils/mail.js';

const router = Router();

const registerSchema = z.object({
  name: z.string().min(2).max(80),
  email: z.string().email(),
  password: z.string().min(8).max(100)
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8).max(100)
});

const forgotSchema = z.object({
  email: z.string().email()
});

const resetSchema = z.object({
  token: z.string().min(20),
  password: z.string().min(8).max(100)
});

const verifySchema = z.object({
  token: z.string().min(20)
});

const resendVerificationSchema = z.object({
  email: z.string().email()
});

function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    emailVerifiedAt: user.emailVerifiedAt,
    createdAt: user.createdAt
  };
}

async function issueEmailVerification(user) {
  await prisma.emailVerificationToken.updateMany({
    where: { userId: user.id, usedAt: null },
    data: { usedAt: new Date() }
  });

  const rawToken = randomToken(32);
  const expiresAt = new Date(Date.now() + 1000 * 60 * 60 * 24);

  await prisma.emailVerificationToken.create({
    data: {
      userId: user.id,
      tokenHash: sha256(rawToken),
      expiresAt
    }
  });

  const verificationBaseUrl = process.env.EMAIL_VERIFICATION_URL || `${process.env.CLIENT_URL?.split(',')[0] || 'http://localhost:5173'}/?verifyToken=${rawToken}`;
  const verificationUrl = verificationBaseUrl.includes('{token}') ? verificationBaseUrl.replace('{token}', rawToken) : verificationBaseUrl;

  await sendEmail({
    to: user.email,
    subject: 'Подтвердите email в FlowTask',
    text: `Подтвердите email по ссылке: ${verificationUrl}`,
    html: `<p>Подтвердите email в <strong>FlowTask</strong>.</p><p><a href="${verificationUrl}">Подтвердить email</a></p><p>Ссылка действует 24 часа.</p>`
  });

  return verificationUrl;
}

router.post('/register', async (req, res, next) => {
  try {
    const data = registerSchema.parse(req.body);
    const email = data.email.toLowerCase();
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) return res.status(409).json({ message: 'Пользователь с таким email уже существует' });

    const user = await prisma.user.create({
      data: {
        name: data.name,
        email,
        passwordHash: await hashPassword(data.password)
      }
    });

    const verificationUrl = await issueEmailVerification(user);

    res.status(201).json({
      message: 'Аккаунт создан. Подтвердите email, чтобы войти.',
      ...(process.env.NODE_ENV !== 'production' ? { verificationUrl } : {})
    });
  } catch (error) {
    next(error);
  }
});

router.post('/login', async (req, res, next) => {
  try {
    const data = loginSchema.parse(req.body);
    const user = await prisma.user.findUnique({ where: { email: data.email.toLowerCase() } });
    if (!user) return res.status(401).json({ message: 'Неверный email или пароль' });

    const isValid = await comparePassword(data.password, user.passwordHash);
    if (!isValid) return res.status(401).json({ message: 'Неверный email или пароль' });

    if (!user.emailVerifiedAt) {
      return res.status(403).json({
        message: 'Сначала подтвердите email.',
        code: 'EMAIL_NOT_VERIFIED'
      });
    }

    const session = await createSession(user.id);
    setAuthCookies(res, session);
    res.json({ user: publicUser(user) });
  } catch (error) {
    next(error);
  }
});

router.get('/me', requireAuth, async (req, res) => {
  res.json({ user: req.user });
});

router.post('/refresh', async (req, res) => {
  try {
    const refreshToken = getRefreshTokenFromRequest(req);
    if (!refreshToken) {
      clearAuthCookies(res);
      return res.status(401).json({ message: 'Нет refresh token' });
    }

    const session = await rotateRefreshToken(refreshToken);
    const user = await prisma.user.findUnique({ where: { id: session.userId } });
    if (!user) {
      clearAuthCookies(res);
      return res.status(401).json({ message: 'Пользователь не найден' });
    }

    setAuthCookies(res, session);
    res.json({ user: publicUser(user) });
  } catch {
    clearAuthCookies(res);
    res.status(401).json({ message: 'Не удалось обновить сессию' });
  }
});

router.post('/logout', async (req, res) => {
  const refreshToken = getRefreshTokenFromRequest(req);
  await revokeRefreshToken(refreshToken);
  clearAuthCookies(res);
  res.status(204).send();
});

router.post('/verify-email', async (req, res, next) => {
  try {
    const { token } = verifySchema.parse(req.body);
    const tokenHash = sha256(token);
    const verification = await prisma.emailVerificationToken.findUnique({ where: { tokenHash } });

    if (!verification || verification.usedAt || verification.expiresAt < new Date()) {
      return res.status(400).json({ message: 'Токен подтверждения недействителен или истёк' });
    }

    const user = await prisma.user.update({
      where: { id: verification.userId },
      data: { emailVerifiedAt: new Date() }
    });

    await prisma.emailVerificationToken.update({
      where: { tokenHash },
      data: { usedAt: new Date() }
    });

    res.json({ message: 'Email подтверждён. Теперь можно войти.', user: publicUser(user) });
  } catch (error) {
    next(error);
  }
});

router.post('/resend-verification', async (req, res, next) => {
  try {
    const { email } = resendVerificationSchema.parse(req.body);
    const user = await prisma.user.findUnique({ where: { email: email.toLowerCase() } });

    if (!user) {
      return res.json({ message: 'Если аккаунт существует, письмо с подтверждением уже отправлено.' });
    }

    if (user.emailVerifiedAt) {
      return res.json({ message: 'Email уже подтверждён.' });
    }

    const verificationUrl = await issueEmailVerification(user);

    res.json({
      message: 'Если аккаунт существует, письмо с подтверждением уже отправлено.',
      ...(process.env.NODE_ENV !== 'production' ? { verificationUrl } : {})
    });
  } catch (error) {
    next(error);
  }
});

router.post('/forgot-password', async (req, res, next) => {
  try {
    const { email } = forgotSchema.parse(req.body);
    const user = await prisma.user.findUnique({ where: { email: email.toLowerCase() } });
    if (!user) {
      return res.json({ message: 'Если аккаунт существует, письмо для восстановления уже отправлено.' });
    }

    await prisma.passwordResetToken.updateMany({
      where: { userId: user.id, usedAt: null },
      data: { usedAt: new Date() }
    });

    const rawToken = randomToken(32);
    const expiresAt = new Date(Date.now() + 1000 * 60 * 30);
    await prisma.passwordResetToken.create({
      data: {
        userId: user.id,
        tokenHash: sha256(rawToken),
        expiresAt
      }
    });

    const resetBaseUrl = process.env.PASSWORD_RESET_URL || `${process.env.CLIENT_URL?.split(',')[0] || 'http://localhost:5173'}/?resetToken=${rawToken}`;
    const resetUrl = resetBaseUrl.includes('{token}') ? resetBaseUrl.replace('{token}', rawToken) : resetBaseUrl;

    await sendEmail({
      to: user.email,
      subject: 'Сброс пароля FlowTask',
      text: `Ссылка для сброса пароля: ${resetUrl}`,
      html: `<p>Для смены пароля перейдите по ссылке:</p><p><a href="${resetUrl}">Сменить пароль</a></p><p>Ссылка действует 30 минут.</p>`
    });

    res.json({
      message: 'Если аккаунт существует, письмо для восстановления уже отправлено.',
      ...(process.env.NODE_ENV !== 'production' ? { resetUrl } : {})
    });
  } catch (error) {
    next(error);
  }
});

router.post('/reset-password', async (req, res, next) => {
  try {
    const data = resetSchema.parse(req.body);
    const tokenHash = sha256(data.token);
    const resetRecord = await prisma.passwordResetToken.findUnique({ where: { tokenHash } });

    if (!resetRecord || resetRecord.usedAt || resetRecord.expiresAt < new Date()) {
      return res.status(400).json({ message: 'Токен восстановления недействителен или истёк' });
    }

    const user = await prisma.user.update({
      where: { id: resetRecord.userId },
      data: { passwordHash: await hashPassword(data.password) }
    });

    await prisma.passwordResetToken.update({
      where: { tokenHash },
      data: { usedAt: new Date() }
    });

    await revokeAllUserRefreshTokens(user.id);
    clearAuthCookies(res);
    res.json({ message: 'Пароль обновлён. Войдите снова.', user: publicUser(user) });
  } catch (error) {
    next(error);
  }
});

router.post('/resend-my-verification', requireAuth, async (req, res, next) => {
  try {
    if (req.user.emailVerifiedAt) {
      return res.json({ message: 'Email уже подтверждён.' });
    }

    const user = await prisma.user.findUnique({ where: { id: req.user.id } });
    const verificationUrl = await issueEmailVerification(user);
    res.json({
      message: 'Письмо с подтверждением отправлено повторно.',
      ...(process.env.NODE_ENV !== 'production' ? { verificationUrl } : {})
    });
  } catch (error) {
    next(error);
  }
});

export default router;
