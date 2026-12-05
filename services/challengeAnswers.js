const crypto = require('crypto');
const { promisify } = require('util');

const scrypt = promisify(crypto.scrypt);
const LEGACY_ALGORITHM = 'sha256-v1';
const CURRENT_ALGORITHM = 'scrypt-v1';
const SALT_BYTES = 16;
const KEY_BYTES = 32;
const HASH_PATTERN = /^[a-f0-9]{64}$/i;
const SALT_PATTERN = /^[a-f0-9]{32}$/i;
const SCRYPT_OPTIONS = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function normalizeAnswer(value) {
  if (typeof value !== 'string') return '';
  return value.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

function hasUsableHash(challenge) {
  if (!challenge || typeof challenge.answerHash !== 'string' || typeof challenge.answerSalt !== 'string') {
    return false;
  }
  const algorithm = challenge.answerHashAlgorithm === undefined
    ? LEGACY_ALGORITHM
    : challenge.answerHashAlgorithm;
  return [LEGACY_ALGORITHM, CURRENT_ALGORITHM].includes(algorithm) &&
    HASH_PATTERN.test(challenge.answerHash) &&
    SALT_PATTERN.test(challenge.answerSalt);
}

function equalHex(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' ||
      !HASH_PATTERN.test(left) || !HASH_PATTERN.test(right)) {
    return false;
  }
  const leftBuffer = Buffer.from(left, 'hex');
  const rightBuffer = Buffer.from(right, 'hex');
  return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

async function deriveScrypt(answer, salt) {
  return scrypt(answer, Buffer.from(salt, 'hex'), KEY_BYTES, SCRYPT_OPTIONS);
}

async function verifyChallengeAnswer(answer, challenge) {
  const normalized = normalizeAnswer(answer);
  if (!normalized || !hasUsableHash(challenge)) return false;

  const algorithm = challenge.answerHashAlgorithm || LEGACY_ALGORITHM;
  let actualHash;
  if (algorithm === LEGACY_ALGORITHM) {
    actualHash = crypto.createHash('sha256')
      .update(`${normalized}:${challenge.answerSalt}`)
      .digest('hex');
  } else {
    actualHash = (await deriveScrypt(normalized, challenge.answerSalt)).toString('hex');
  }
  return equalHex(actualHash, challenge.answerHash);
}

async function createChallengeHash(answer) {
  const normalized = normalizeAnswer(answer);
  if (!normalized) throw new Error('Challenge answer must contain at least one normalized character');

  const challenge = {
    answerHashAlgorithm: CURRENT_ALGORITHM,
    answerSalt: crypto.randomBytes(SALT_BYTES).toString('hex')
  };
  challenge.answerHash = (await deriveScrypt(normalized, challenge.answerSalt)).toString('hex');

  if (!await verifyChallengeAnswer(answer, challenge)) {
    throw new Error('Generated challenge hash could not be verified');
  }
  return challenge;
}

async function verifyChallengeAnswers(answers, challenge) {
  if (!Array.isArray(answers) || answers.length !== 3 ||
      !challenge || !Array.isArray(challenge.questions) || challenge.questions.length !== 3) {
    return false;
  }
  for (let index = 0; index < challenge.questions.length; index += 1) {
    if (!await verifyChallengeAnswer(answers[index], challenge.questions[index])) return false;
  }
  return true;
}

module.exports = {
  CURRENT_ALGORITHM,
  LEGACY_ALGORITHM,
  createChallengeHash,
  hasUsableHash,
  normalizeAnswer,
  verifyChallengeAnswer,
  verifyChallengeAnswers
};
