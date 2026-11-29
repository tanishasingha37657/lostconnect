/**
 * routes/security.js
 * Campus Security Desk (Room 104) Handover & Audit Routes
 * Designed for desktop PC on wired campus network.
 */

const express = require('express');
const router = express.Router();
const db = require('../services/db');

// GET /api/security/claims/lookup?query=...
router.get('/claims/lookup', async (req, res) => {
  const { query } = req.query;

  if (!query || query.trim() === '') {
    return res.status(400).json({ error: 'Search query (Claim Code or Student ID) is required' });
  }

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
});

// PATCH /api/security/claims/:id/handover
router.patch('/claims/:id/handover', async (req, res) => {
  const { officerNotes, officerBadge, physicalIdVerified } = req.body;

  if (!physicalIdVerified) {
    return res.status(400).json({
      error: 'Physical Student ID must be checked and confirmed before handover authorization.'
    });
  }

  const claim = await db.updateClaimHandover(
    req.params.id,
    officerNotes || 'Physical Christ University Student ID checked and item handed over.',
    officerBadge || 'SEC-ROOM104'
  );

  if (!claim) {
    return res.status(404).json({ error: 'Claim record not found' });
  }

  res.json({
    success: true,
    message: `Item custody handover successfully closed for claim ${claim.claimCode}. Item marked returned.`,
    claim
  });
});

// GET /api/security/stats
router.get('/stats', async (req, res) => {
  const stats = await db.getSecurityStats();

  res.json({
    success: true,
    desk: 'Central Block Room 104',
    stats
  });
});

module.exports = router;
