/**
 * routes/security.js
 * Campus Security Desk (Room 104) Handover & Audit Routes
 * Designed for desktop PC on wired campus network.
 */

const express = require('express');
const router = express.Router();
const db = require('../services/db');
const { requireAuth, requireCsrf, requireRole } = require('../middleware/auth');
const { validateRequest } = require('../middleware/validate');
const {
  claimReviewBody,
  handoverBody,
  idParams,
  securityLookupQuery
} = require('../middleware/schemas');

// GET /api/security/claims/lookup?query=...
router.get(
  '/claims/lookup',
  requireAuth,
  requireRole('security', 'admin'),
  validateRequest({ query: securityLookupQuery }),
  async (req, res) => {
  const { query } = req.validated.query;
  const q = query.trim().toUpperCase();
  const searchMatches = await db.searchClaims(q);

  if (searchMatches.length === 0) {
    return res.status(404).json({
      found: false,
      message: `No active claims found matching "${query}". Verify Student ID or Claim Code.`
    });
  }

  const enriched = searchMatches.map(({ claim, item }) => {
    return {
      claimId: claim.id,
      claimCode: claim.claimCode,
      status: claim.status,
      challengePassed: !!claim.challengePassed,
      claimant: {
        name: claim.claimantName,
        studentId: claim.studentId,
        phone: claim.phone
      },
      proofSubmitted: claim.proofDetails,
      item: item ? {
        id: item.id,
        itemCode: item.itemCode,
        title: item.title,
        category: item.category,
        custodyLocation: item.custodyLocation,
        currentStatus: item.status
      } : null,
      createdAt: claim.createdAt
    };
  });

  res.json({
    found: true,
    total: enriched.length,
    claims: enriched
  });
  }
);

router.patch(
  '/claims/:id/status',
  requireAuth,
  requireCsrf,
  requireRole('security', 'admin'),
  validateRequest({ params: idParams, body: claimReviewBody }),
  async (req, res) => {
    const id = req.validated.params.id;
    const before = await db.getClaimById(id);
    if (!before) return res.status(404).json({ error: 'Claim not found.' });
    const updated = await db.updateClaimStatus(id, req.validated.body.status);
    if (!updated) return res.status(409).json({ error: 'Claim status changed; reload and retry.' });
    await db.audit({
      entityType: 'claim',
      entityId: before.id,
      action: 'claim_reviewed',
      actorUserId: req.user._id,
      actorRole: req.user.role,
      before: { status: before.status },
      after: { status: updated.status }
    });
    return res.json({ success: true, claim: updated });
  }
);

// PATCH /api/security/claims/:id/handover
router.patch(
  '/claims/:id/handover',
  requireAuth,
  requireCsrf,
  requireRole('security', 'admin'),
  validateRequest({ params: idParams, body: handoverBody }),
  async (req, res) => {
  const { officerNotes } = req.validated.body;
  const claim = await db.updateClaimHandover(
    req.validated.params.id,
    officerNotes || 'Physical campus ID checked and item handed over.',
    req.user.badgeId || `ADMIN:${req.user._id}`,
    { userId: req.user._id, role: req.user.role, physicalIdVerified: true }
  );

  if (!claim) {
    return res.status(404).json({ error: 'Claim record not found' });
  }

  res.json({
    success: true,
    message: `Item custody handover successfully closed for claim ${claim.claimCode}. Item marked returned.`,
    claim
  });
  }
);

// GET /api/security/stats
router.get('/stats', requireAuth, requireRole('security', 'admin'), async (req, res) => {
  const stats = await db.getSecurityStats();

  res.json({
    success: true,
    desk: 'Central Block Room 104',
    stats
  });
});

module.exports = router;
