const crypto = require('crypto');
const { ChallengeAttempt } = require('./models');

const LOCKOUT_MS = 15 * 60 * 1000;

function attemptId(userId, foundItemId) {
  return crypto.createHash('sha256')
    .update(`${String(userId)}:${String(foundItemId)}`)
    .digest('hex');
}

async function consumeChallengeAttempt(userId, foundItemId, limit = 5, now = new Date()) {
  const id = attemptId(userId, foundItemId);
  for (let retry = 0; retry < 3; retry += 1) {
    let current = await ChallengeAttempt.findById(id).lean();
    if (!current) {
      try {
        current = await ChallengeAttempt.create({
          _id: id,
          userId: String(userId),
          foundItemId: String(foundItemId),
          attempts: 0,
          lastAttemptAt: now
        });
        current = current.toObject();
      } catch (error) {
        if (error && error.code === 11000) continue;
        throw error;
      }
    }

    if (current.lockedUntil && current.lockedUntil > now) {
      return { allowed: false, lockedUntil: current.lockedUntil };
    }
    if (current.attempts >= limit) {
      if (current.lockedUntil && current.lockedUntil <= now) {
        await ChallengeAttempt.updateOne(
          { _id: id, attempts: current.attempts, lockedUntil: current.lockedUntil },
          { $set: { attempts: 0, lockedUntil: null } }
        );
        continue;
      }
      return { allowed: false, lockedUntil: null };
    }

    const updated = await ChallengeAttempt.findOneAndUpdate(
      { _id: id, attempts: current.attempts, $or: [{ lockedUntil: null }, { lockedUntil: { $exists: false } }] },
      { $inc: { attempts: 1 }, $set: { lastAttemptAt: now } },
      { new: true, runValidators: true }
    ).lean();
    if (updated) {
      return {
        allowed: true,
        attemptId: id,
        attempts: updated.attempts,
        limitReached: updated.attempts >= limit
      };
    }
  }
  return { allowed: false, lockedUntil: null };
}

async function lockChallengeAttempt(attempt, limit, now = new Date()) {
  if (!attempt || attempt.attempts < limit) return;
  const lockedUntil = new Date(now.getTime() + LOCKOUT_MS);
  await ChallengeAttempt.updateOne(
    { _id: attempt.attemptId, attempts: attempt.attempts },
    { $set: { lockedUntil } }
  );
}

module.exports = {
  LOCKOUT_MS,
  consumeChallengeAttempt,
  lockChallengeAttempt
};
