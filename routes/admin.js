const crypto = require('crypto');
const express = require('express');
const { rateLimit } = require('express-rate-limit');
const router = express.Router();
const { User, Session, AuditLog, FoundItem, LostItem, Claim } = require('../services/models');
const db = require('../services/db');
const { requireAuth, requireCsrf, requireRole } = require('../middleware/auth');
const { validateRequest } = require('../middleware/validate');
const {
  adminUserBody,
  adminUsersQuery,
  auditQuery,
  idParams,
  userActiveBody,
  userRoleBody
} = require('../middleware/schemas');
const { authConfig, hashOpaqueToken, isAllowedEmail, normalizeEmail, randomToken } = require('../services/auth');
const { sendTransactionalEmail } = require('../services/email');

const adminLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-8',
  legacyHeaders: false
});

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function publicUser(user) {
  return {
    id: String(user._id),
    name: user.name,
    email: user.email,
    studentId: user.studentId,
    department: user.department,
    badgeId: user.badgeId,
    role: user.role,
    isActive: user.isActive !== false,
    emailVerified: Boolean(user.emailVerified),
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt
  };
}

router.get(
  '/users',
  requireAuth,
  requireRole('admin'),
  validateRequest({ query: adminUsersQuery }),
  async (req, res) => {
    const { page = 1, limit = 25, search, role } = req.validated.query;
    const filter = {};
    if (role) filter.role = role;
    if (search) {
      const escaped = escapeRegex(search);
      filter.$or = [
        { name: { $regex: escaped, $options: 'i' } },
        { email: { $regex: escaped, $options: 'i' } },
        { studentId: search }
      ];
    }
    const [users, total] = await Promise.all([
      User.find(filter)
        .select('_id name email studentId department badgeId role isActive emailVerified createdAt lastLoginAt')
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      User.countDocuments(filter)
    ]);
    return res.json({
      success: true,
      users: users.map(publicUser),
      total,
      page,
      limit
    });
  }
);

router.post(
  '/users',
  requireAuth,
  requireCsrf,
  requireRole('admin'),
  adminLimiter,
  validateRequest({ body: adminUserBody }),
  async (req, res) => {
    const body = req.validated.body;
    const email = normalizeEmail(body.email);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
        !isAllowedEmail(email, authConfig().domains)) {
      return res.status(400).json({ error: 'The account email must use an allowed university domain.' });
    }
    if (await User.exists({ email })) {
      return res.status(409).json({ error: 'An account with those details already exists.' });
    }

    const token = randomToken();
    let user;
    try {
      user = await User.create({
        _id: crypto.randomUUID(),
        name: body.name,
        email,
        role: body.role,
        badgeId: body.role === 'security' ? body.badgeId : undefined,
        isActive: true,
        emailVerified: false,
        passwordResetTokenHash: hashOpaqueToken(token),
        passwordResetExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000)
      });
    } catch (error) {
      if (error && error.code === 11000) {
        return res.status(409).json({ error: 'An account with those details already exists.' });
      }
      throw error;
    }

    try {
      await sendTransactionalEmail({
        recipientEmail: email,
        subject: 'Set up your LostConnect staff account',
        text: `An administrator created a LostConnect account for you. Set your password within 24 hours: ${authConfig().appBaseUrl}/?reset-password=${encodeURIComponent(token)}`
      });
    } catch {
      await User.deleteOne({ _id: user._id, emailVerified: false });
      return res.status(503).json({
        error: 'The invitation could not be delivered. No account was retained.'
      });
    }
    await db.audit({
      entityType: 'user',
      entityId: user._id,
      action: 'staff_account_invited',
      actorUserId: req.user._id,
      actorRole: req.user.role,
      after: { email, role: body.role }
    });
    return res.status(201).json({
      success: true,
      message: 'Invitation sent.',
      user: publicUser(user)
    });
  }
);

router.patch(
  '/users/:id/role',
  requireAuth,
  requireCsrf,
  requireRole('admin'),
  validateRequest({ params: idParams, body: userRoleBody }),
  async (req, res) => {
    const { id } = req.validated.params;
    const { role, badgeId } = req.validated.body;
    const before = await User.findById(id).lean();
    if (!before) return res.status(404).json({ error: 'User not found.' });
    if (String(before._id) === String(req.user._id) && role !== 'admin') {
      return res.status(409).json({ error: 'Administrators cannot remove their own administrator role.' });
    }
    if (before.role === 'admin' && role !== 'admin' &&
        before.isActive !== false &&
        await User.countDocuments({ role: 'admin', isActive: { $ne: false } }) <= 1) {
      return res.status(409).json({ error: 'The last active administrator cannot be demoted.' });
    }
    const update = { role };
    if (role === 'security') update.badgeId = badgeId;
    else update.badgeId = null;
    const user = await User.findOneAndUpdate(
      { _id: id },
      { $set: update },
      { new: true, runValidators: true }
    ).lean();
    await db.audit({
      entityType: 'user',
      entityId: id,
      action: 'user_role_changed',
      actorUserId: req.user._id,
      actorRole: req.user.role,
      before: { role: before.role },
      after: { role: user.role }
    });
    return res.json({ success: true, user: publicUser(user) });
  }
);

router.patch(
  '/users/:id/active',
  requireAuth,
  requireCsrf,
  requireRole('admin'),
  validateRequest({ params: idParams, body: userActiveBody }),
  async (req, res) => {
    const { id } = req.validated.params;
    const { isActive } = req.validated.body;
    const before = await User.findById(id).lean();
    if (!before) return res.status(404).json({ error: 'User not found.' });
    if (!isActive && String(before._id) === String(req.user._id)) {
      return res.status(409).json({ error: 'Administrators cannot deactivate their own account.' });
    }
    if (!isActive && before.role === 'admin' && before.isActive !== false &&
        await User.countDocuments({ role: 'admin', isActive: { $ne: false } }) <= 1) {
      return res.status(409).json({ error: 'The last active administrator cannot be deactivated.' });
    }
    const user = await User.findOneAndUpdate(
      { _id: id },
      { $set: { isActive } },
      { new: true, runValidators: true }
    ).lean();
    if (!isActive) {
      await Session.updateMany(
        { userId: id, revokedAt: null },
        { $set: { revokedAt: new Date() } }
      );
    }
    await db.audit({
      entityType: 'user',
      entityId: id,
      action: isActive ? 'user_activated' : 'user_deactivated',
      actorUserId: req.user._id,
      actorRole: req.user.role,
      before: { isActive: before.isActive !== false },
      after: { isActive }
    });
    return res.json({ success: true, user: publicUser(user) });
  }
);

router.get(
  '/audit',
  requireAuth,
  requireRole('admin'),
  validateRequest({ query: auditQuery }),
  async (req, res) => {
    const { page = 1, limit = 50, entityType, action } = req.validated.query;
    const filter = {};
    if (entityType) filter.entityType = entityType;
    if (action) filter.action = action;
    const [entries, total] = await Promise.all([
      AuditLog.find(filter)
        .sort({ occurredAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      AuditLog.countDocuments(filter)
    ]);
    return res.json({ success: true, entries, total, page, limit });
  }
);

router.get('/stats', requireAuth, requireRole('admin'), async (req, res) => {
  const [security, users, lostReports, claims] = await Promise.all([
    db.getSecurityStats(),
    User.countDocuments({ isActive: { $ne: false } }),
    LostItem.countDocuments(),
    Claim.countDocuments()
  ]);
  const foundItems = await FoundItem.countDocuments();
  return res.json({
    success: true,
    stats: { ...security, activeUsers: users, lostReports, claims, foundItems }
  });
});

module.exports = router;
