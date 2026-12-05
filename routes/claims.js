const express = require('express');
const router = express.Router();
const db = require('../services/db');
const { Claim } = require('../services/models');
const { requireAuth, requireCsrf, requireRole } = require('../middleware/auth');
const { validateRequest } = require('../middleware/validate');
const { challengeBody, claimBody, idParams, qrPassBody } = require('../middleware/schemas');
const { normalizeAnswer } = require('../services/challengeAnswers');
const { consumeChallengeAttempt, lockChallengeAttempt } = require('../services/challengeAttempts');
const { verifyClaimPass } = require('../services/claimPass');

const activeItemStatuses = new Set(['in_custody', 'at_reception', 'claimed']);
const terminalClaimStatuses = new Set(['rejected', 'handed_over', 'cancelled', 'expired']);

function isOwner(claim, user) {
  return claim && String(claim.userId) === String(user._id);
}

async function createClaimForUser(req, foundItem, fields) {
  const active = await Claim.exists({
    userId: String(req.user._id),
    foundItemId: foundItem.id,
    status: { $nin: [...terminalClaimStatuses] }
  });
  if (active) return { conflict: true };
  try {
    const claim = await db.createClaim({
      ...fields,
      foundItemId: foundItem.id,
      foundItemTitle: foundItem.title,
      custodyLocation: foundItem.custodyLocation,
      claimantName: req.user.name,
      studentId: req.user.studentId,
      userId: String(req.user._id)
    });
    await db.audit({
      entityType: 'claim',
      entityId: claim.id,
      action: 'claim_created',
      actorUserId: req.user._id,
      actorRole: req.user.role,
      after: { foundItemId: foundItem.id, status: claim.status }
    });
    return { claim };
  } catch (error) {
    if (error && error.code === 11000) return { conflict: true };
    throw error;
  }
}

async function verifyClaimAnswers(userId, foundItemId, answers) {
  const challenge = await db.getChallengeByItemId(foundItemId);
  if (!challenge || !Array.isArray(challenge.questions) || challenge.questions.length !== 3) {
    return { unavailable: true };
  }
  if (answers.some(answer => normalizeAnswer(answer).length < 3)) {
    return { invalid: true };
  }
  const attempt = await consumeChallengeAttempt(userId, foundItemId, challenge.attemptsLimit || 5);
  if (!attempt.allowed) return { locked: true };
  const verified = await db.verifyChallengeAnswers(answers, challenge);
  if (!verified) {
    await lockChallengeAttempt(attempt, challenge.attemptsLimit || 5);
    return { verified: false };
  }
  return { verified: true };
}

router.post(
  '/',
  requireAuth,
  requireCsrf,
  requireRole('student'),
  validateRequest({ body: claimBody }),
  async (req, res) => {
    const foundItem = await db.getFoundItemById(req.validated.body.foundItemId);
    if (!foundItem || !activeItemStatuses.has(foundItem.status)) {
      return res.status(404).json({ error: 'Found item is not available for claims.' });
    }
    const verification = await verifyClaimAnswers(
      req.user._id,
      foundItem.id,
      req.validated.body.answers
    );
    if (verification.unavailable) {
      return res.status(409).json({ error: 'This item does not have three ownership questions configured.' });
    }
    if (verification.invalid) {
      return res.status(400).json({ error: 'Each answer must contain at least three meaningful characters.' });
    }
    if (verification.locked) {
      return res.status(429).json({ error: 'Challenge attempts are locked. Try again later.' });
    }
    if (!verification.verified) {
      return res.status(400).json({ error: 'One or more answers did not match. No claim was created.' });
    }
    const result = await createClaimForUser(req, foundItem, {
      proofDetails: req.validated.body.proofDetails || '',
      status: 'pre_approved_by_challenge',
      challengePassed: true
    });
    if (result.conflict) {
      return res.status(409).json({ error: 'You already have an active claim for this item.' });
    }
    return res.status(201).json({
      success: true,
      message: 'Ownership questions passed. Your claim is ready for security review.',
      claim: {
        id: result.claim.id,
        foundItemTitle: result.claim.foundItemTitle,
        status: result.claim.status
      },
      offlinePass: {
        claimCode: result.claim.claimCode,
        qrPayload: result.claim.qrPayload,
        custodyDesk: result.claim.custodyLocation,
        expiresAt: result.claim.passExpiresAt,
        instructions: 'Present the signed pass and your campus ID to authorized security staff.'
      }
    });
  }
);

router.post(
  '/challenge/verify',
  requireAuth,
  requireCsrf,
  requireRole('student'),
  validateRequest({ body: challengeBody }),
  async (req, res) => {
    const { foundItemId, answers } = req.validated.body;
    const foundItem = await db.getFoundItemById(foundItemId);
    if (!foundItem || !activeItemStatuses.has(foundItem.status)) {
      return res.status(404).json({ error: 'Found item is not available for claims.' });
    }
    const verification = await verifyClaimAnswers(req.user._id, foundItemId, answers);
    if (verification.unavailable) {
      return res.status(409).json({ error: 'This item does not have three ownership questions configured.' });
    }
    if (verification.invalid) {
      return res.status(400).json({ error: 'Each answer must contain at least three meaningful characters.' });
    }
    if (verification.locked) {
      return res.status(429).json({ error: 'Challenge attempts are locked. Try again later.' });
    }
    if (!verification.verified) {
      return res.status(200).json({
        success: false,
        verified: false,
        status: 'challenge_failed',
        message: 'One or more answers did not match. No claim was created.'
      });
    }
    const result = await createClaimForUser(req, foundItem, {
      proofDetails: 'Ownership challenge passed; awaiting security handover.',
      status: 'pre_approved_by_challenge',
      challengePassed: true
    });
    if (result.conflict) {
      return res.status(409).json({ error: 'You already have an active claim for this item.' });
    }
    return res.json({
      success: true,
      verified: true,
      status: result.claim.status,
      message: 'Challenge passed. Security staff must still verify your identity before handover.',
      claimCode: result.claim.claimCode,
      qrPayload: result.claim.qrPayload,
      pickupDesk: result.claim.custodyLocation,
      expiresAt: result.claim.passExpiresAt
    });
  }
);

router.get(
  '/my-claims',
  requireAuth,
  requireRole('student'),
  async (req, res) => {
    const claims = await db.getClaimsByUserId(req.user._id);
    return res.json({
      success: true,
      total: claims.length,
      claims: claims.map(claim => ({
        id: claim.id,
        foundItemTitle: claim.foundItemTitle,
        claimCode: claim.claimCode,
        status: claim.status,
        createdAt: claim.createdAt,
        passExpiresAt: claim.passExpiresAt
      }))
    });
  }
);

router.get(
  '/:id/pass',
  requireAuth,
  validateRequest({ params: idParams }),
  async (req, res) => {
    const claim = await db.getClaimById(req.validated.params.id);
    if (!claim || (!isOwner(claim, req.user) && !['security', 'admin'].includes(req.user.role))) {
      return res.status(404).json({ error: 'Claim pass not found.' });
    }
    if (claim.passExpiresAt && new Date(claim.passExpiresAt) <= new Date()) {
      return res.status(410).json({ error: 'Claim pass has expired.' });
    }
    return res.json({
      success: true,
      pass: {
        claimCode: claim.claimCode,
        claimId: claim.id,
        itemTitle: claim.foundItemTitle,
        custodyDesk: claim.custodyLocation,
        claimantName: claim.claimantName,
        studentId: claim.studentId,
        qrPayload: claim.qrPayload,
        status: claim.status,
        expiresAt: claim.passExpiresAt
      }
    });
  }
);

router.post(
  '/:id/verify-pass',
  requireAuth,
  requireCsrf,
  requireRole('security', 'admin'),
  validateRequest({ params: idParams, body: qrPassBody }),
  async (req, res) => {
    const token = req.validated.body.qrPayload;
    const payload = verifyClaimPass(token);
    if (!payload || payload.claimId !== req.validated.params.id) {
      return res.status(400).json({ error: 'Claim pass is invalid or expired.' });
    }
    const claim = await db.getClaimById(req.validated.params.id);
    if (!claim || claim.id !== payload.claimId ||
        String(claim.userId) !== payload.userId ||
        String(claim.foundItemId) !== payload.foundItemId ||
        !['approved', 'pre_approved_by_challenge'].includes(claim.status)) {
      return res.status(409).json({ error: 'Claim is not eligible for pass verification.' });
    }
    const updated = await Claim.findOneAndUpdate(
      { _id: claim.id, status: claim.status, passExpiresAt: { $gt: new Date() } },
      { $set: { passVerifiedAt: new Date(), passVerifiedBy: String(req.user._id) } },
      { new: true, runValidators: true }
    ).lean();
    if (!updated) return res.status(409).json({ error: 'Claim changed or its pass expired.' });
    await db.audit({
      entityType: 'claim',
      entityId: claim.id,
      action: 'claim_pass_verified',
      actorUserId: req.user._id,
      actorRole: req.user.role,
      after: { passVerifiedAt: updated.passVerifiedAt }
    });
    return res.json({ success: true, claimId: claim.id, passVerified: true });
  }
);

module.exports = router;
