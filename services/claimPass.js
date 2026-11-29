const crypto = require('crypto');

function getPassSecret(environment = process.env) {
  const secret = environment.CLAIM_PASS_SECRET;
  if (typeof secret !== 'string' || Buffer.byteLength(secret, 'utf8') < 32) {
    throw new Error('CLAIM_PASS_SECRET must contain at least 32 bytes.');
  }
  return secret;
}

function createClaimPass({ claimId, userId, foundItemId, expiresAt }, secret = getPassSecret()) {
  const payload = Buffer.from(JSON.stringify({
    v: 1,
    claimId: String(claimId),
    userId: String(userId),
    foundItemId: String(foundItemId),
    exp: Math.floor(new Date(expiresAt).getTime() / 1000)
  })).toString('base64url');
  const signature = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

function verifyClaimPass(token, secret = getPassSecret(), now = Date.now()) {
  if (typeof token !== 'string') return null;
  const [payload, signature, ...rest] = token.split('.');
  if (!payload || !signature || rest.length) return null;
  const expected = crypto.createHmac('sha256', secret).update(payload).digest();
  let actual;
  try {
    actual = Buffer.from(signature, 'base64url');
  } catch {
    return null;
  }
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;
  try {
    const value = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (value.v !== 1 || typeof value.claimId !== 'string' ||
        typeof value.userId !== 'string' || typeof value.foundItemId !== 'string' ||
        !Number.isInteger(value.exp) || value.exp <= Math.floor(now / 1000)) {
      return null;
    }
    return value;
  } catch {
    return null;
  }
}

module.exports = { createClaimPass, getPassSecret, verifyClaimPass };
