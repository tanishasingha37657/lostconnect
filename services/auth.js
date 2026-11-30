const crypto = require('crypto');
const bcrypt = require('bcryptjs');

const ACCESS_TTL_SECONDS = 15 * 60;
const REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const PASSWORD_HASH_ROUNDS = 12;

function authConfig(environment = process.env) {
  if (!['development', 'test', 'production'].includes(environment.NODE_ENV)) {
    throw new Error('NODE_ENV must be development, test, or production.');
  }
  const secret = environment.AUTH_TOKEN_SECRET;
  const claimPassSecret = environment.CLAIM_PASS_SECRET;
  const domains = String(environment.ALLOWED_EMAIL_DOMAINS || '')
    .split(',')
    .map(domain => domain.trim().toLowerCase())
    .filter(Boolean);
  const appBaseUrl = environment.APP_BASE_URL;

  if (!secret || Buffer.byteLength(secret, 'utf8') < 32) {
    throw new Error('AUTH_TOKEN_SECRET must contain at least 32 bytes.');
  }
  if (!claimPassSecret || Buffer.byteLength(claimPassSecret, 'utf8') < 32) {
    throw new Error('CLAIM_PASS_SECRET must contain at least 32 bytes.');
  }
  if (domains.length === 0 || domains.some(domain => {
    const wildcard = domain.startsWith('*.');
    const baseDomain = wildcard ? domain.slice(2) : domain;
    return (domain.includes('*') && !wildcard) ||
      !/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(baseDomain);
  })) {
    throw new Error('ALLOWED_EMAIL_DOMAINS must contain comma-separated valid domains.');
  }
  if (!appBaseUrl) throw new Error('APP_BASE_URL is required for verification and password-reset links.');

  let base;
  try {
    base = new URL(appBaseUrl);
  } catch {
    throw new Error('APP_BASE_URL must be a valid absolute URL.');
  }
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password) {
    throw new Error('APP_BASE_URL must be an HTTP(S) URL without embedded credentials.');
  }
  if (base.protocol !== 'https:' && environment.NODE_ENV === 'production') {
    throw new Error('APP_BASE_URL must use HTTPS in production.');
  }
  if (environment.NODE_ENV !== 'test' &&
      (!environment.GMAIL_USER || !environment.GMAIL_APP_PASS)) {
    throw new Error('GMAIL_USER and GMAIL_APP_PASS are required for authentication email.');
  }

  return { secret, claimPassSecret, domains, appBaseUrl: base.origin };
}

function normalizeEmail(email) {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

function isAllowedEmail(email, domains) {
  const normalized = normalizeEmail(email);
  const separator = normalized.lastIndexOf('@');
  if (separator <= 0) return false;
  const emailDomain = normalized.slice(separator + 1);
  return domains.some(domain => {
    if (domain === emailDomain) return true;
    if (!domain.startsWith('*.')) return false;
    const suffix = domain.slice(1);
    if (!emailDomain.endsWith(suffix)) return false;
    const subdomain = emailDomain.slice(0, -suffix.length);
    return Boolean(subdomain) && !subdomain.includes('.');
  });
}

function validPassword(password) {
  return typeof password === 'string' &&
    password.length >= 12 &&
    Buffer.byteLength(password, 'utf8') <= 72 &&
    /[a-z]/.test(password) &&
    /[A-Z]/.test(password) &&
    /\d/.test(password);
}

async function hashPassword(password) {
  if (!validPassword(password)) {
    throw new Error('Password must be 12-72 UTF-8 bytes and include lower-case, upper-case, and numeric characters.');
  }
  return bcrypt.hash(password, PASSWORD_HASH_ROUNDS);
}

async function verifyPassword(password, hash) {
  if (typeof password !== 'string' || typeof hash !== 'string') return false;
  const isWithinBcryptLimit = Buffer.byteLength(password, 'utf8') <= 72;
  const matches = await bcrypt.compare(password, hash);
  return isWithinBcryptLimit && matches;
}

function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function hashOpaqueToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function signAccessToken({ userId, sessionId, secret, now = Date.now() }) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({
    sub: String(userId),
    sid: String(sessionId),
    iat: Math.floor(now / 1000),
    exp: Math.floor(now / 1000) + ACCESS_TTL_SECONDS
  })).toString('base64url');
  const content = `${header}.${payload}`;
  const signature = crypto.createHmac('sha256', secret).update(content).digest('base64url');
  return `${content}.${signature}`;
}

function verifyAccessToken(token, secret, now = Date.now()) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const content = `${parts[0]}.${parts[1]}`;
  const expected = crypto.createHmac('sha256', secret).update(content).digest();
  let supplied;
  try {
    supplied = Buffer.from(parts[2], 'base64url');
  } catch {
    return null;
  }
  if (expected.length !== supplied.length || !crypto.timingSafeEqual(expected, supplied)) return null;
  try {
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (header.alg !== 'HS256' || typeof payload.sub !== 'string' ||
        typeof payload.sid !== 'string' || !Number.isInteger(payload.exp) ||
        payload.exp <= Math.floor(now / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

function cookies(environment = process.env) {
  const secure = environment.NODE_ENV === 'production';
  return {
    access: `Path=/; HttpOnly; SameSite=Strict; Max-Age=${ACCESS_TTL_SECONDS}${secure ? '; Secure' : ''}`,
    refresh: `Path=/api/auth; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(REFRESH_TTL_MS / 1000)}${secure ? '; Secure' : ''}`,
    csrf: `Path=/; SameSite=Strict${secure ? '; Secure' : ''}`,
    clearAccess: `Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`,
    clearRefresh: `Path=/api/auth; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`,
    clearCsrf: `Path=/; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`
  };
}

module.exports = {
  ACCESS_TTL_SECONDS,
  REFRESH_TTL_MS,
  authConfig,
  cookies,
  hashOpaqueToken,
  hashPassword,
  isAllowedEmail,
  normalizeEmail,
  randomToken,
  signAccessToken,
  validPassword,
  verifyAccessToken,
  verifyPassword
};
