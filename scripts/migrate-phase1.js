require('dotenv').config();

const crypto = require('crypto');
const mongoose = require('mongoose');
const { FoundItem, LostItem, Challenge, Claim } = require('../services/models');

function normalizeAnswer(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

function parseLegacyDate(value) {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

async function main() {
  const dryRun = !process.argv.includes('--apply');
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is required');
  await mongoose.connect(uri);

  let changes = 0;
  const foundItems = await FoundItem.find({}, { _id: 1, createdAt: 1, foundAt: 1 }).lean();
  for (const item of foundItems) {
    const foundAt = parseLegacyDate(item.foundAt) || parseLegacyDate(item.createdAt);
    if (!item.foundAt && foundAt) {
      changes += 1;
      if (!dryRun) await FoundItem.updateOne({ _id: item._id }, { $set: { foundAt } });
    }
  }

  const lostItems = await LostItem.find({}, { _id: 1, createdAt: 1, lostAt: 1, lostDateTime: 1 }).lean();
  for (const item of lostItems) {
    const lostAt = parseLegacyDate(item.lostAt) || parseLegacyDate(item.lostDateTime) || parseLegacyDate(item.createdAt);
    if (!item.lostAt && lostAt) {
      changes += 1;
      if (!dryRun) await LostItem.updateOne({ _id: item._id }, { $set: { lostAt } });
    }
  }

  const claims = await Claim.find({}, { _id: 1, createdAt: 1, handedOverAt: 1 }).lean();
  for (const claim of claims) {
    if (typeof claim.handedOverAt === 'string') {
      const handedOverAt = parseLegacyDate(claim.handedOverAt);
      if (handedOverAt) {
        changes += 1;
        if (!dryRun) await Claim.updateOne({ _id: claim._id }, { $set: { handedOverAt } });
      }
    }
  }

  const challenges = await Challenge.find({}, { _id: 1, answerHash: 1, answerSalt: 1, answerNormalized: 1 }).lean();
  for (const challenge of challenges) {
    if (challenge.answerNormalized && challenge.answerHash) {
      changes += 1;
      if (!dryRun) await Challenge.updateOne({ _id: challenge._id }, { $unset: { answerNormalized: 1 } });
    } else if (!challenge.answerHash) {
      const normalized = normalizeAnswer(challenge.answerNormalized);
      if (normalized) {
        const salt = crypto.randomBytes(16).toString('hex');
        const answerHash = crypto.createHash('sha256').update(`${normalized}:${salt}`).digest('hex');
        changes += 1;
        if (!dryRun) {
          await Challenge.updateOne(
            { _id: challenge._id },
            { $set: { answerHash, answerSalt: salt }, $unset: { answerNormalized: 1 } }
          );
        }
      }
    }
  }

  console.log(`Phase 1 migration ${dryRun ? 'dry-run' : 'apply'}: ${changes} change(s) would be ${dryRun ? 'made' : 'made'}.`);
  await mongoose.disconnect();
}

main().catch(async error => {
  console.error(`Phase 1 migration failed: ${error.message}`);
  await mongoose.disconnect().catch(() => {});
  process.exitCode = 1;
});
