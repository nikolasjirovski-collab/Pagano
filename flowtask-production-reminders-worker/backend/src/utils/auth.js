import { sha256, randomToken } from './hash.js';
import { signAccessToken, signRefreshToken, verifyRefreshToken } from './jwt.js';
import { prisma } from './prisma.js';

const ACCESS_COOKIE = 'flowtask_access';
const REFRESH_COOKIE = 'flowtask_refresh';

function isProduction() {
  return process.env.NODE_ENV === 'production';
}

function baseCookieOptions(maxAge) {
  return {
    httpOnly: true,
    secure: isProduction(),
    sameSite: isProduction() ? 'none' : 'lax',
    path: '/',
    maxAge
  };
}

export function getCookieNames() {
  return { ACCESS_COOKIE, REFRESH_COOKIE };
}

export function setAuthCookies(res, { accessToken, refreshToken }) {
  res.cookie(ACCESS_COOKIE, accessToken, baseCookieOptions(1000 * 60 * 15));
  res.cookie(REFRESH_COOKIE, refreshToken, baseCookieOptions(1000 * 60 * 60 * 24 * 30));
}

export function clearAuthCookies(res) {
  res.clearCookie(ACCESS_COOKIE, { ...baseCookieOptions(0), maxAge: 0 });
  res.clearCookie(REFRESH_COOKIE, { ...baseCookieOptions(0), maxAge: 0 });
}

export function getAccessTokenFromRequest(req) {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) return authHeader.slice(7);
  return req.cookies?.[ACCESS_COOKIE] || null;
}

export function getRefreshTokenFromRequest(req) {
  return req.cookies?.[REFRESH_COOKIE] || null;
}

export async function createSession(userId) {
  const accessToken = signAccessToken(userId);
  const refreshTokenId = randomToken(16);
  const refreshTokenSecret = randomToken(32);
  const refreshToken = signRefreshToken({ sub: userId, jti: refreshTokenId });
  const tokenHash = sha256(refreshToken);
  const decoded = verifyRefreshToken(refreshToken);

  await prisma.refreshToken.create({
    data: {
      userId,
      tokenHash,
      expiresAt: new Date(decoded.exp * 1000)
    }
  });

  return { accessToken, refreshToken };
}

export async function rotateRefreshToken(currentToken) {
  const payload = verifyRefreshToken(currentToken);
  const currentHash = sha256(currentToken);
  const stored = await prisma.refreshToken.findUnique({ where: { tokenHash: currentHash } });

  if (!stored || stored.revokedAt || stored.expiresAt < new Date()) {
    throw new Error('INVALID_REFRESH_TOKEN');
  }

  const nextAccessToken = signAccessToken(payload.sub);
  const nextRefreshToken = signRefreshToken({ sub: payload.sub, jti: randomToken(16) });
  const nextHash = sha256(nextRefreshToken);
  const nextPayload = verifyRefreshToken(nextRefreshToken);

  const created = await prisma.refreshToken.create({
    data: {
      userId: payload.sub,
      tokenHash: nextHash,
      expiresAt: new Date(nextPayload.exp * 1000)
    }
  });

  await prisma.refreshToken.update({
    where: { tokenHash: currentHash },
    data: { revokedAt: new Date(), replacedByTokenId: created.id }
  });

  return { accessToken: nextAccessToken, refreshToken: nextRefreshToken, userId: payload.sub };
}

export async function revokeRefreshToken(token) {
  if (!token) return;
  const tokenHash = sha256(token);
  await prisma.refreshToken.updateMany({
    where: { tokenHash, revokedAt: null },
    data: { revokedAt: new Date() }
  });
}

export async function revokeAllUserRefreshTokens(userId) {
  await prisma.refreshToken.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: new Date() }
  });
}
