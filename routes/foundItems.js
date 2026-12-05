const express = require('express');
const router = express.Router();
const db = require('../services/db');
const { Challenge, FoundItem } = require('../services/models');
const { requireAuth, requireCsrf, requireRole } = require('../middleware/auth');
const { validateRequest } = require('../middleware/validate');
const {
  foundItemBody,
  foundItemUpdateBody,
  idParams,
  pageQuery,
  statusBody
} = require('../middleware/schemas');
const { sanitizeText } = require('../services/sanitizer');

const publicStatuses = new Set(['in_custody', 'at_reception']);
const foundStatuses = new Set([
  'pending_review',
  'in_custody',
  'at_reception',
  'claimed',
  'returned',
  'expired',
  'disposed'
]);

function publicItem(item, hasChallenge = false, challengeQuestions = null) {
  return {
    id: item.id,
    itemCode: item.itemCode,
    title: item.title,
    category: item.category,
    location: item.location,
    custodyLocation: item.custodyLocation,
    status: item.status,
    description: item.description,
    photoUrl: item.photoUrl,
    foundAt: item.foundAt,
    date: item.date,
    hasChallenge,
    challengeQuestions
  };
}

router.get('/', validateRequest({ query: pageQuery }), async (req, res) => {
  const { search, category, location, status, page, limit } = req.validated.query;
  if (status && status !== 'all' && !publicStatuses.has(status)) {
    return res.status(400).json({ error: 'Invalid public catalog status.' });
  }
  const result = await db.getFoundItems({
    search,
    category,
    location,
    status,
    publicOnly: true,
    page,
    limit
  });
  const ids = result.items.map(item => item.id);
  const challenges = ids.length
    ? await Challenge.find({ foundItemId: { $in: ids } }).select('foundItemId questions.prompt').lean()
    : [];
  const challengeItemIds = new Set(challenges
    .filter(challenge => challenge.questions && challenge.questions.length === 3)
    .map(challenge => String(challenge.foundItemId)));
  res.json({
    success: true,
    total: result.total,
    locations: result.locations,
    items: result.items.map(item => publicItem(item, challengeItemIds.has(item.id))),
    page: result.page,
    limit: result.limit
  });
});

router.get('/my-reports', requireAuth, async (req, res) => {
  const reports = await db.getFoundItemsByFinderId(req.user._id);
  return res.json({
    success: true,
    totalReports: reports.length,
    reports: reports.map(item => ({
      id: item.id,
      itemCode: item.itemCode,
      title: item.title,
      category: item.category,
      location: item.location,
      status: item.status,
      foundAt: item.foundAt,
      createdAt: item.createdAt
    }))
  });
});

router.get('/:id', validateRequest({ params: idParams }), async (req, res) => {
  const item = await db.getFoundItemById(req.validated.params.id);
  if (!item || !publicStatuses.has(item.status)) {
    return res.status(404).json({ error: 'Found item not found.' });
  }
  const challenge = await db.getChallengeByItemId(item.id);
  return res.json({
    success: true,
    item: publicItem(
      item,
      Boolean(challenge && challenge.questions && challenge.questions.length === 3),
      challenge && challenge.questions ? challenge.questions.map(question => question.prompt) : []
    )
  });
});

router.post(
  '/',
  requireAuth,
  requireCsrf,
  requireRole('student', 'security', 'admin'),
  validateRequest({ body: foundItemBody }),
  async (req, res) => {
    const body = req.validated.body;
    const pii = sanitizeText(body.description);
    const item = await db.createFoundItem({
      title: body.title,
      category: body.category,
      location: body.location,
      custodyLocation: body.custodyLocation || 'Central Security Desk (Room 104)',
      description: pii.sanitized,
      redactedPiiCount: pii.redactedCount,
      finderUserId: String(req.user._id),
      photoUrl: body.photoUrl || '',
      status: req.user.role === 'student' ? 'pending_review' : 'in_custody'
    });

    await db.createChallenge({
      foundItemId: item.id,
      questions: body.challengeQuestions
    });
    return res.status(201).json({
      success: true,
      message: 'Found item report submitted.',
      item: publicItem(item, true),
      piiSanitized: pii.redactedCount > 0
    });
  }
);

router.put(
  '/:id',
  requireAuth,
  requireCsrf,
  requireRole('security', 'admin'),
  validateRequest({ params: idParams, body: foundItemUpdateBody }),
  async (req, res) => {
    const { id } = req.validated.params;
    const body = req.validated.body;
    const before = await FoundItem.findOne({ $or: [{ _id: id }, { itemCode: id }] }).lean();
    if (!before) return res.status(404).json({ error: 'Found item not found.' });
    const pii = sanitizeText(body.description);
    const updated = await db.updateFoundItem(id, {
      title: body.title,
      category: body.category,
      location: body.location,
      custodyLocation: body.custodyLocation || 'Central Security Desk (Room 104)',
      description: pii.sanitized,
      redactedPiiCount: pii.redactedCount,
      photoUrl: body.photoUrl || ''
    });
    await db.audit({
      entityType: 'found_item',
      entityId: before._id,
      action: 'found_item_updated',
      actorUserId: req.user._id,
      actorRole: req.user.role,
      before: { title: before.title, status: before.status },
      after: { title: updated.title, status: updated.status }
    });
    return res.json({
      success: true,
      item: publicItem(updated),
      piiSanitized: pii.redactedCount > 0
    });
  }
);

router.delete(
  '/:id',
  requireAuth,
  requireCsrf,
  requireRole('admin'),
  validateRequest({ params: idParams }),
  async (req, res) => {
    const item = await db.getFoundItemById(req.validated.params.id);
    if (!item) return res.status(404).json({ error: 'Found item not found.' });
    if (item.status !== 'disposed' && item.status !== 'returned') {
      return res.status(409).json({ error: 'Only disposed or returned items can be removed.' });
    }
    return res.status(405).json({
      error: 'Permanent deletion is disabled; retain the record for audit and retention controls.'
    });
  }
);

router.patch(
  '/:id/status',
  requireAuth,
  requireCsrf,
  requireRole('security', 'admin'),
  validateRequest({ params: idParams, body: statusBody }),
  async (req, res) => {
    const { id } = req.validated.params;
    const { status } = req.validated.body;
    if (!foundStatuses.has(status)) {
      return res.status(400).json({ error: 'Invalid found-item status.' });
    }
    const before = await db.getFoundItemById(id);
    if (!before) return res.status(404).json({ error: 'Found item not found.' });
    const updated = await db.updateFoundItemStatus(id, status);
    if (!updated) return res.status(409).json({ error: 'Found-item status changed; reload and retry.' });
    await db.audit({
      entityType: 'found_item',
      entityId: before.id,
      action: 'found_item_status_changed',
      actorUserId: req.user._id,
      actorRole: req.user.role,
      before: { status: before.status },
      after: { status: updated.status }
    });
    return res.json({ success: true, item: publicItem(updated) });
  }
);

module.exports = router;
