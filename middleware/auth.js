const { User, Session } = require('../services/models');
const { verifyAccessToken } = require('../services/auth');

function readCookie(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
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

async function requireAuth(req, res, next) {
  try {
    const secret = process.env.AUTH_TOKEN_SECRET;
    const payload = verifyAccessToken(readCookie(req, 'lc_access'), secret);
    if (!payload) return res.status(401).json({ error: 'Authentication required.' });
    const session = await Session.findOne({
      _id: payload.sid,
      userId: payload.sub,
      revokedAt: null,
      expiresAt: { $gt: new Date() }
    });
    if (!session) return res.status(401).json({ error: 'Authentication required.' });
    const user = await User.findById(payload.sub);
    if (!user || user.isActive === false) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    req.user = user;
    req.session = session;
    return next();
  } catch (error) {
    return next(error);
  }
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Authentication required.' });
    if (!roles.includes(req.user.role)) return res.status(403).json({ error: 'Insufficient permissions.' });
    return next();
  };
}

function requireCsrf(req, res, next) {
  const cookie = readCookie(req, 'lc_csrf');
  const header = req.get('x-csrf-token');
  if (!cookie || !header || cookie !== header) {
    return res.status(403).json({ error: 'CSRF validation failed.' });
  }
  return next();
}

module.exports = { requireAuth, requireCsrf, requireRole };
