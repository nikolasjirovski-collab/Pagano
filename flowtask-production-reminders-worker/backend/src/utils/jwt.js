import jwt from 'jsonwebtoken';

const accessSecret = () => process.env.JWT_SECRET;
const refreshSecret = () => process.env.JWT_REFRESH_SECRET || process.env.JWT_SECRET;

export function signAccessToken(userId) {
  return jwt.sign({ sub: userId, typ: 'access' }, accessSecret(), { expiresIn: process.env.ACCESS_TOKEN_TTL || '15m' });
}

export function signRefreshToken(payload) {
  return jwt.sign({ ...payload, typ: 'refresh' }, refreshSecret(), { expiresIn: process.env.REFRESH_TOKEN_TTL || '30d' });
}

export function verifyAccessToken(token) {
  return jwt.verify(token, accessSecret());
}

export function verifyRefreshToken(token) {
  return jwt.verify(token, refreshSecret());
}
