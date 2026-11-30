const crypto = require('crypto');
const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { User, Session } = require('../services/models');
const bcrypt = require('bcryptjs');
const { sendTransactionalEmail } = require('../services/email');
const {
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
} = require('../services/auth');

const router = express.Router();
const dummyPasswordHash = bcrypt.hashSync(crypto.randomBytes(32).toString('hex'), 12);
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Too many authentication attempts. Try again later.' }
});
const registrationLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-8',
  legacyHeaders: false
});

function appendCookies(res, values) {
  const current = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', [...(Array.isArray(current) ? current : current ? [current] : []), ...values]);
}

function readCookie(req, name) {
  const cookieHeader = req.headers.cookie || '';
  for (const part of cookieHeader.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() === name) {
      try {
        return decodeURIComponent(part.slice(separator + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

function publicUser(user) {
  return {
    id: String(user._id),
    name: user.name,
    email: user.email,
    studentId: user.studentId,
    department: user.department,
    role: user.role
  };
}

function csrfMatches(req) {
  const cookieToken = readCookie(req, 'lc_csrf');
  const headerToken = req.get('x-csrf-token');
  return Boolean(cookieToken && headerToken && cookieToken === headerToken);
}

function issueCsrf(res) {
  const token = randomToken();
  appendCookies(res, [`lc_csrf=${encodeURIComponent(token)}; ${cookies().csrf}`]);
  return token;
}

async function issueSession(res, user, session = null) {
  const refreshSecret = randomToken();
  const refreshExpiresAt = new Date(Date.now() + REFRESH_TTL_MS);
  const activeSession = session || await Session.create({
    _id: crypto.randomUUID(),
    userId: String(user._id),
    refreshTokenHash: hashOpaqueToken(refreshSecret),
    expiresAt: refreshExpiresAt
  });
  if (session) {
    const updated = await Session.updateOne(
      {
        _id: session._id,
        refreshTokenHash: session.refreshTokenHash,
        revokedAt: null,
        expiresAt: { $gt: new Date() }
      },
      {
        $set: {
          refreshTokenHash: hashOpaqueToken(refreshSecret),
          expiresAt: refreshExpiresAt,
          lastUsedAt: new Date()
        }
      }
    );
    if (updated.matchedCount !== 1) {
      const error = new Error('Refresh session was already rotated or revoked.');
      error.code = 'REFRESH_SESSION_CONFLICT';
      throw error;
    }
  }
  const { secret } = authConfig();
  const accessToken = signAccessToken({
    userId: user._id,
    sessionId: activeSession._id,
    secret
  });
  const csrfToken = issueCsrf(res);
  appendCookies(res, [
    `lc_access=${encodeURIComponent(accessToken)}; ${cookies().access}`,
    `lc_refresh=${encodeURIComponent(`${activeSession._id}.${refreshSecret}`)}; ${cookies().refresh}`
  ]);
  return csrfToken;
}

async function sendAccountEmail(email, subject, url) {
  try {
    await sendTransactionalEmail({
      recipientEmail: email,
      subject,
      text: `Use this link within the allowed time to continue: ${url}`
    });
    return true;
  } catch (error) {
    console.error('[Auth] Account email delivery failed.', {
      name: error instanceof Error ? error.name : 'UnknownError',
      code: error && typeof error === 'object' ? error.code : undefined,
      responseCode: error && typeof error === 'object' ? error.responseCode : undefined,
      command: error && typeof error === 'object' ? error.command : undefined
    });
    return false;
  }
}

function authUrl(path, token) {
  const { appBaseUrl } = authConfig();
  return `${appBaseUrl}/?${path}=${encodeURIComponent(token)}`;
}

async function revokeUserSessions(userId) {
  await Session.updateMany(
    { userId: String(userId), revokedAt: null },
    { $set: { revokedAt: new Date() } }
  );
}

async function authenticatedSession(req) {
  const token = readCookie(req, 'lc_access');
  const { secret } = authConfig();
  const payload = verifyAccessToken(token, secret);
  if (!payload) return null;
  const session = await Session.findOne({
    _id: payload.sid,
    userId: payload.sub,
    revokedAt: null,
    expiresAt: { $gt: new Date() }
  });
  if (!session) return null;
  const user = await User.findById(payload.sub);
  return user ? { session, user } : null;
}

router.get('/csrf', (req, res) => {
  res.json({ csrfToken: issueCsrf(res) });
});

router.post('/register', registrationLimiter, async (req, res) => {
  const { name, email, password } = req.body || {};
  const normalizedEmail = normalizeEmail(email);
  const { domains } = authConfig();
  if (typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 120 ||
      !isAllowedEmail(normalizedEmail, domains) || !validPassword(password)) {
    return res.status(400).json({ error: 'Provide a valid name, allowed university email, and password meeting the stated policy.' });
  }
  const existing = await User.findOne({ email: normalizedEmail }).lean();
  if (existing) {
    return res.status(409).json({
      error: 'An account already exists for this email. Sign in or use Forgot password. If you have not verified the email yet, choose Resend verification email.'
    });
  }

  const verificationToken = randomToken();
  let user;
  try {
    user = await User.create({
      _id: crypto.randomUUID(),
      name: name.trim(),
      email: normalizedEmail,
      passwordHash: await hashPassword(password),
      role: 'student',
      emailVerified: false,
      emailVerificationTokenHash: hashOpaqueToken(verificationToken),
      emailVerificationExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000)
    });
  } catch (error) {
    if (error && error.code === 11000) {
      return res.status(409).json({
        error: 'An account already exists for this email. Sign in or use Forgot password. If you have not verified the email yet, choose Resend verification email.'
      });
    }
    throw error;
  }
  const emailSent = await sendAccountEmail(
    normalizedEmail,
    'Verify your LostConnect account',
    authUrl('verify-email', verificationToken)
  );
  if (!emailSent) {
    return res.status(503).json({
      success: false,
      message: 'Your account was created, but verification email delivery failed. Request a new verification email.'
    });
  }
  return res.status(201).json({
    success: true,
    message: 'Account created. Verify your university email before signing in.',
    user: publicUser(user)
  });
});

router.post('/verify-email/resend', registrationLimiter, async (req, res) => {
  const normalizedEmail = normalizeEmail(req.body && req.body.email);
  const user = await User.findOne({ email: normalizedEmail });
  if (user && !user.emailVerified && isAllowedEmail(normalizedEmail, authConfig().domains)) {
    const token = randomToken();
    user.emailVerificationTokenHash = hashOpaqueToken(token);
    user.emailVerificationExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    await user.save();
    await sendAccountEmail(normalizedEmail, 'Verify your LostConnect account', authUrl('verify-email', token));
  }
  return res.json({ success: true, message: 'If the account can be verified, an email has been sent.' });
});

router.post('/verify-email', async (req, res) => {
  const token = typeof req.body?.token === 'string' ? req.body.token : '';
  if (!token) return res.status(400).json({ error: 'Verification token is required.' });
  const user = await User.findOneAndUpdate({
    emailVerified: false,
    emailVerificationTokenHash: hashOpaqueToken(token),
    emailVerificationExpiresAt: { $gt: new Date() }
  }, {
    $set: { emailVerified: true },
    $unset: {
      emailVerificationTokenHash: 1,
      emailVerificationExpiresAt: 1
    }
  }, { new: true });
  if (!user) return res.status(400).json({ error: 'Verification link is invalid or expired.' });
  return res.json({ success: true, message: 'Email verified. You can now sign in.' });
});

router.post('/login', loginLimiter, async (req, res) => {
  const normalizedEmail = normalizeEmail(req.body && req.body.email);
  const suppliedPassword = req.body && req.body.password;
  const password = typeof suppliedPassword === 'string' ? suppliedPassword : '';
  const user = await User.findOne({ email: normalizedEmail }).select('+passwordHash');
  const storedPasswordHash = user && user.passwordHash
    ? user.passwordHash
    : dummyPasswordHash;
  const matches = await verifyPassword(password, storedPasswordHash);
  if (!user || !matches || user.isActive === false) {
    if (user && user.isActive !== false) {
      const attempts = (user.failedLoginAttempts || 0) + 1;
      user.failedLoginAttempts = attempts;
      if (attempts >= 5) user.lockedUntil = new Date(Date.now() + 15 * 60 * 1000);
      await user.save();
    }
    return res.status(401).json({
      error: 'We could not sign you in. Check your email and password. If you already registered, use Forgot password. If you have not verified your email, choose Resend verification email.'
    });
  }
  if (user.lockedUntil && user.lockedUntil > new Date()) {
    return res.status(401).json({ error: 'Too many failed attempts. Your account is temporarily locked. Wait a while before trying again.' });
  }
  if (!user.emailVerified) {
    return res.status(403).json({ error: 'Verify your university email before signing in.' });
  }
  user.failedLoginAttempts = 0;
  user.lockedUntil = undefined;
  user.lastLoginAt = new Date();
  await user.save();
  const csrfToken = await issueSession(res, user);
  return res.json({ success: true, user: publicUser(user), csrfToken });
});

router.get('/me', async (req, res) => {
  const auth = await authenticatedSession(req);
  if (!auth) return res.json({ authenticated: false, user: null });
  return res.json({ authenticated: true, user: publicUser(auth.user) });
});

router.post('/refresh', async (req, res) => {
  if (!csrfMatches(req)) return res.status(403).json({ error: 'CSRF validation failed.' });
  const rawToken = readCookie(req, 'lc_refresh');
  const separator = rawToken ? rawToken.indexOf('.') : -1;
  if (separator < 1) return res.status(401).json({ error: 'Session expired. Sign in again.' });
  const sessionId = rawToken.slice(0, separator);
  const refreshSecret = rawToken.slice(separator + 1);
  const session = await Session.findOne({
    _id: sessionId,
    refreshTokenHash: hashOpaqueToken(refreshSecret),
    revokedAt: null,
    expiresAt: { $gt: new Date() }
  }).select('+refreshTokenHash');
  if (!session) return res.status(401).json({ error: 'Session expired. Sign in again.' });
  const user = await User.findById(session.userId);
  if (!user) return res.status(401).json({ error: 'Session expired. Sign in again.' });
  let csrfToken;
  try {
    csrfToken = await issueSession(res, user, session);
  } catch (error) {
    if (error && error.code === 'REFRESH_SESSION_CONFLICT') {
      return res.status(401).json({ error: 'Session expired. Sign in again.' });
    }
    throw error;
  }
  return res.json({ success: true, user: publicUser(user), csrfToken });
});

router.post('/logout', async (req, res) => {
  if (!csrfMatches(req)) return res.status(403).json({ error: 'CSRF validation failed.' });
  const rawToken = readCookie(req, 'lc_refresh');
  if (rawToken) {
    const separator = rawToken.indexOf('.');
    if (separator > 0) {
      const sessionId = rawToken.slice(0, separator);
      const refreshSecret = rawToken.slice(separator + 1);
      if (refreshSecret) {
        await Session.updateOne(
          {
            _id: sessionId,
            refreshTokenHash: hashOpaqueToken(refreshSecret),
            revokedAt: null
          },
          { $set: { revokedAt: new Date() } }
        );
      }
    }
  }
  const cookieOptions = cookies();
  appendCookies(res, [
    `lc_access=; ${cookieOptions.clearAccess}`,
    `lc_refresh=; ${cookieOptions.clearRefresh}`,
    `lc_csrf=; ${cookieOptions.clearCsrf}`
  ]);
  return res.json({ success: true });
});

router.post('/forgot-password', registrationLimiter, async (req, res) => {
  const email = normalizeEmail(req.body && req.body.email);
  const user = await User.findOne({ email });
  if (user && user.emailVerified && user.isActive !== false &&
      isAllowedEmail(email, authConfig().domains)) {
    const token = randomToken();
    user.passwordResetTokenHash = hashOpaqueToken(token);
    user.passwordResetExpiresAt = new Date(Date.now() + 60 * 60 * 1000);
    await user.save();
    await sendAccountEmail(email, 'Reset your LostConnect password', authUrl('reset-password', token));
  }
  return res.json({ success: true, message: 'If an eligible account exists, password reset instructions have been sent.' });
});

router.post('/reset-password', registrationLimiter, async (req, res) => {
  const token = typeof req.body?.token === 'string' ? req.body.token : '';
  const password = req.body?.password;
  if (!token || !validPassword(password)) {
    return res.status(400).json({ error: 'Provide a valid reset token and a password meeting the stated policy.' });
  }
  const user = await User.findOneAndUpdate({
    passwordResetTokenHash: hashOpaqueToken(token),
    passwordResetExpiresAt: { $gt: new Date() }
  }, {
    $set: {
      passwordHash: await hashPassword(password),
      failedLoginAttempts: 0,
      emailVerified: true
    },
    $unset: {
      passwordResetTokenHash: 1,
      passwordResetExpiresAt: 1,
      lockedUntil: 1
    }
  }, { new: true });
  if (!user) return res.status(400).json({ error: 'Reset link is invalid or expired.' });
  await revokeUserSessions(user._id);
  return res.json({ success: true, message: 'Password reset. Sign in with your new password.' });
});

router.use((error, req, res, next) => {
  console.error('[Auth] Request failed.');
  if (res.headersSent) return next(error);
  return res.status(500).json({ error: 'Authentication request failed.' });
});

module.exports = router;
