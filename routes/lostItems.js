const express = require('express');
const router = express.Router();
const db = require('../services/db');
const { requireAuth, requireCsrf, requireRole } = require('../middleware/auth');
const { validateRequest } = require('../middleware/validate');
const { idParams, lostItemBody, statusBody } = require('../middleware/schemas');
const { findMatches } = require('../services/matcher');

const lostStatuses = new Set(['active', 'resolved', 'cancelled', 'expired']);

function publicLostItem(item) {
  return {
    id: item.id,
    title: item.title,
    category: item.category,
    approxLocation: item.approxLocation,
    lostAt: item.lostAt,
    description: item.description,
    photoUrl: item.photoUrl,
    status: item.status,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt
  };
}

function isOwner(item, user) {
  return item && String(item.userId) === String(user._id);
}

router.post(
  '/',
  requireAuth,
  requireCsrf,
  requireRole('student'),
  validateRequest({ body: lostItemBody }),
  async (req, res) => {
    const body = req.validated.body;
    const lostItem = await db.createLostItem({
      title: body.title,
      category: body.category,
      approxLocation: body.approxLocation,
      lostDateTime: body.lostDateTime,
      lostAt: body.lostDateTime ? new Date(body.lostDateTime) : new Date(),
      contactEmail: req.user.email,
      studentId: req.user.studentId,
      userId: String(req.user._id),
      description: body.description,
      photoUrl: body.photoUrl || '',
      status: 'active'
    });
    await db.audit({
      entityType: 'lost_item',
      entityId: lostItem.id,
      action: 'lost_item_created',
      actorUserId: req.user._id,
      actorRole: req.user.role,
      after: { title: lostItem.title, status: lostItem.status }
    });
    const foundItems = await db.getAllFoundItems({ status: { $in: ['in_custody', 'at_reception'] } });
    const matches = findMatches(lostItem, foundItems);
    return res.status(201).json({
      success: true,
      message: 'Lost report submitted.',
      lostItem: publicLostItem(lostItem),
      matches: matches.slice(0, 3)
    });
  }
);

router.get('/my-reports', requireAuth, requireRole('student'), async (req, res) => {
  const reports = await db.getLostItemsByUserId(req.user._id);
  const foundItems = await db.getAllFoundItems({ status: { $in: ['in_custody', 'at_reception'] } });
  const enriched = reports.map(item => ({
    ...publicLostItem(item),
    matchCount: findMatches(item, foundItems).length,
    candidates: findMatches(item, foundItems).slice(0, 3)
  }));
  return res.json({
    success: true,
    totalReports: enriched.length,
    reports: enriched
  });
});

router.get('/:id', requireAuth, validateRequest({ params: idParams }), async (req, res) => {
  const report = await db.getLostItemById(req.validated.params.id);
  if (!report || (!isOwner(report, req.user) && !['security', 'admin'].includes(req.user.role))) {
    return res.status(404).json({ error: 'Lost report not found.' });
  }
  const foundItems = await db.getAllFoundItems({ status: { $in: ['in_custody', 'at_reception'] } });
  const matches = findMatches(report, foundItems);
  return res.json({
    success: true,
    report: {
      ...publicLostItem(report),
      matches
    }
  });
});

router.patch(
  '/:id/status',
  requireAuth,
  requireCsrf,
  validateRequest({ params: idParams, body: statusBody }),
  async (req, res) => {
    const id = req.validated.params.id;
    const { status } = req.validated.body;
    const canModerate = ['security', 'admin'].includes(req.user.role);
    if (!lostStatuses.has(status) || (!canModerate && status !== 'cancelled')) {
      return res.status(403).json({ error: 'You cannot set that lost-report status.' });
    }
    const before = await db.getLostItemById(id);
    if (!before || (!canModerate && !isOwner(before, req.user))) {
      return res.status(404).json({ error: 'Lost report not found.' });
    }
    const updated = await db.updateLostItemStatus(id, status);
    if (!updated) return res.status(409).json({ error: 'Lost-report status changed; reload and retry.' });
    await db.audit({
      entityType: 'lost_item',
      entityId: before.id,
      action: 'lost_item_status_changed',
      actorUserId: req.user._id,
      actorRole: req.user.role,
      before: { status: before.status },
      after: { status: updated.status }
    });
    return res.json({ success: true, report: publicLostItem(updated) });
  }
);

module.exports = router;
