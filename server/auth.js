/** Hash sandi (scrypt) dan token sesi bertanda tangan HMAC — tanpa dependensi eksternal. */
const crypto = require('crypto');

const isProd = Boolean(process.env.VERCEL) || process.env.NODE_ENV === 'production';
const TOKEN_TTL_SEC = 7 * 24 * 3600;

let secret = process.env.AUTH_SECRET || '';
if (!secret && !isProd) secret = crypto.randomBytes(32).toString('hex'); // dev: acak per proses

function authConfigured() {
  return secret.length >= 16;
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 32);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

function verifyPassword(password, stored) {
  try {
    const [scheme, saltB64, hashB64] = String(stored || '').split('$');
    if (scheme !== 'scrypt') return false;
    const expected = Buffer.from(hashB64, 'base64');
    const actual = crypto.scryptSync(String(password), Buffer.from(saltB64, 'base64'), expected.length);
    return crypto.timingSafeEqual(actual, expected);
  } catch (e) {
    return false;
  }
}

const b64u = (buf) => Buffer.from(buf).toString('base64url');

function signToken(user) {
  const payload = { sub: user.id, tv: user.tokenVersion || 0, exp: Math.floor(Date.now() / 1000) + TOKEN_TTL_SEC };
  const body = b64u(JSON.stringify(payload));
  const sig = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function verifyToken(token) {
  if (!authConfigured() || typeof token !== 'string') return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expected = crypto.createHmac('sha256', secret).update(body).digest();
  let given;
  try {
    given = Buffer.from(sig, 'base64url');
  } catch (e) {
    return null;
  }
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload.exp || payload.exp < Date.now() / 1000) return null;
    return payload;
  } catch (e) {
    return null;
  }
}

module.exports = { hashPassword, verifyPassword, signToken, verifyToken, authConfigured, isProd };
