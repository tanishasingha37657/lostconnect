const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const EventEmitter = require('node:events');
const http = require('node:http');
const test = require('node:test');
const { Challenge } = require('../services/models');
const {
  authConfig,
  cookies,
  hashOpaqueToken,
  hashPassword,
  isAllowedEmail,
  signAccessToken,
  validPassword,
  verifyAccessToken,
  verifyPassword
} = require('../services/auth');
const authRouter = require('../routes/auth');
const emailService = require('../services/email');
const notificationsRouter = require('../routes/notifications');
const db = require('../services/db');
const { Session, User } = require('../services/models');
const {
  main: seedMain,
  resolveSeedConfiguration
} = require('../scripts/seed');
const {
  SMOKE_CLEANUP_ORDER,
  isVerifiedReadinessResponse,
  isExactSmokeMarker,
  isSmokeMarkerOwned,
  requestCleanup,
  buildSmokeRunResult,
  resolveServerListenOptions,
  waitForServer
} = require('../scripts/run-api-smoke');
const {
  LEGACY_ALGORITHM,
  createChallengeHash,
  hasUsableHash,
  verifyChallengeAnswer,
  verifyChallengeAnswers
} = require('../services/challengeAnswers');
const { claimBody, foundItemBody } = require('../middleware/schemas');
const {
  parseArguments,
  buildPlan,
  createPreviewToken,
  parseDocumentedDate,
  printableRows
} = require('../scripts/migrate-phase1');

function mockResponse() {
  return {
    headers: {},
    statusCode: 200,
    getHeader(name) { return this.headers[name]; },
    setHeader(name, value) { this.headers[name] = value; },
    status(status) { this.statusCode = status; return this; },
    json(body) { this.body = body; return this; }
  };
}

test('date parser accepts only unambiguous ISO dates and preserves instants', () => {
  assert.equal(parseDocumentedDate('Yesterday, 10:15 AM'), null);
  assert.equal(parseDocumentedDate('2026-11-29T10:15:00'), null);
  assert.equal(parseDocumentedDate('2026-02-30'), null);
  assert.equal(parseDocumentedDate('2026-11-29T10:15:00+14:30'), null);
  assert.equal(parseDocumentedDate('2026-11-29T10:15:00-00:00'), null);

  assert.equal(parseDocumentedDate('2026-11-29').toISOString(), '2026-11-29T00:00:00.000Z');
  assert.equal(
    parseDocumentedDate('2026-11-29T10:15:00+05:30').toISOString(),
    '2026-11-29T04:45:00.000Z'
  );
  const date = new Date('2026-11-29T04:45:00.000Z');
  assert.equal(parseDocumentedDate(date).getTime(), date.getTime());
});

test('shared authentication configuration, password hashing, and signed token validation', async () => {
  const environment = {
    NODE_ENV: 'development',
    AUTH_TOKEN_SECRET: 'test-secret-with-more-than-thirty-two-bytes',
    CLAIM_PASS_SECRET: 'test-claim-secret-with-more-than-thirty-two-bytes',
    ALLOWED_EMAIL_DOMAINS: 'christuniversity.in,christuniversity.edu,*.christuniversity.in',
    APP_BASE_URL: 'http://localhost:5173',
    BREVO_API_KEY: 'brevo_test_key',
    EMAIL_FROM: 'no-reply@example.invalid'
  };
  assert.deepEqual(authConfig(environment).domains, [
    'christuniversity.in',
    'christuniversity.edu',
    '*.christuniversity.in'
  ]);
  assert.equal(isAllowedEmail('Student@christuniversity.in', authConfig(environment).domains), true);
  assert.equal(isAllowedEmail('Student@msam.christuniversity.in', authConfig(environment).domains), true);
  assert.equal(isAllowedEmail('Student@dept.christuniversity.in', authConfig(environment).domains), true);
  assert.equal(isAllowedEmail('Student@nested.dept.christuniversity.in', authConfig(environment).domains), false);
  assert.equal(isAllowedEmail('person@example.invalid', authConfig(environment).domains), false);
  assert.equal(validPassword('UniversityPass123'), true);
  assert.equal(validPassword('weak'), false);
  assert.equal(validPassword(`${'A'.repeat(70)}a1`), true);
  assert.equal(validPassword(`${'A'.repeat(71)}a1`), false);
  assert.match(cookies(environment).refresh, /Path=\/api\/auth;/);
  assert.match(cookies(environment).clearRefresh, /Path=\/api\/auth;/);

  const passwordHash = await hashPassword('UniversityPass123');
  assert.equal(await verifyPassword('UniversityPass123', passwordHash), true);
  assert.equal(await verifyPassword('different-password', passwordHash), false);
  const maximumPassword = `${'A'.repeat(70)}a1`;
  const maximumPasswordHash = await hashPassword(maximumPassword);
  assert.equal(await verifyPassword(maximumPassword, maximumPasswordHash), true);
  assert.equal(await verifyPassword(`${maximumPassword}extra`, maximumPasswordHash), false);

  const token = signAccessToken({
    userId: 'user-1',
    sessionId: 'session-1',
    secret: environment.AUTH_TOKEN_SECRET,
    now: 1_800_000_000_000
  });
  assert.equal(
    verifyAccessToken(token, environment.AUTH_TOKEN_SECRET, 1_800_000_001_000).sub,
    'user-1'
  );
  assert.equal(verifyAccessToken(`${token.slice(0, -1)}x`, environment.AUTH_TOKEN_SECRET), null);
  assert.equal(verifyAccessToken(token, environment.AUTH_TOKEN_SECRET, 1_900_000_000_000), null);
  assert.throws(() => authConfig({ ...environment, AUTH_TOKEN_SECRET: 'short' }), /32 bytes/);
  assert.throws(() => authConfig({ ...environment, ALLOWED_EMAIL_DOMAINS: '' }), /valid domains/);
  assert.throws(() => authConfig({
    ...environment,
    ALLOWED_EMAIL_DOMAINS: 'christ*.in'
  }), /valid domains/);
  assert.throws(() => authConfig({
    ...environment,
    APP_BASE_URL: 'http://localhost:5173',
    NODE_ENV: 'production'
  }), /HTTPS in production/);
  assert.throws(() => authConfig({
    ...environment,
    APP_BASE_URL: 'file:///tmp/app',
    NODE_ENV: 'development'
  }), /HTTP\(S\) URL/);
  assert.throws(() => authConfig({
    ...environment,
    BREVO_API_KEY: '',
    EMAIL_FROM: ''
  }), /BREVO_API_KEY and EMAIL_FROM/);
  assert.throws(() => authConfig({
    ...environment,
    NODE_ENV: 'staging'
  }), /NODE_ENV must be/);
});

test('logout revokes only the session matching the supplied refresh secret', async () => {
  const layer = authRouter.stack.find(
    entry => entry.route && entry.route.path === '/logout'
  );
  const handler = layer.route.stack[0].handle;
  const originalUpdateOne = Session.updateOne;
  let updateFilter;
  Session.updateOne = async filter => {
    updateFilter = filter;
    return { matchedCount: 1 };
  };
  const csrfToken = 'csrf-token';
  const refreshSecret = 'refresh-secret';
  const response = mockResponse();
  try {
    await handler({
      headers: {
        cookie: `lc_csrf=${csrfToken}; lc_refresh=${encodeURIComponent(`session-id.${refreshSecret}`)}`
      },
      get: name => name.toLowerCase() === 'x-csrf-token' ? csrfToken : undefined
    }, response);
    assert.deepEqual(updateFilter, {
      _id: 'session-id',
      refreshTokenHash: hashOpaqueToken(refreshSecret),
      revokedAt: null
    });
    assert.equal(response.body.success, true);
  } finally {
    Session.updateOne = originalUpdateOne;
  }
});

test('concurrent refresh rotation loses safely when the stored hash changes', async () => {
  const env = {
    NODE_ENV: process.env.NODE_ENV,
    AUTH_TOKEN_SECRET: process.env.AUTH_TOKEN_SECRET,
    CLAIM_PASS_SECRET: process.env.CLAIM_PASS_SECRET,
    ALLOWED_EMAIL_DOMAINS: process.env.ALLOWED_EMAIL_DOMAINS,
    APP_BASE_URL: process.env.APP_BASE_URL,
    BREVO_API_KEY: process.env.BREVO_API_KEY,
    EMAIL_FROM: process.env.EMAIL_FROM
  };
  process.env.NODE_ENV = 'test';
  process.env.AUTH_TOKEN_SECRET = 'test-secret-with-more-than-thirty-two-bytes';
  process.env.CLAIM_PASS_SECRET = 'test-claim-secret-with-more-than-thirty-two-bytes';
  process.env.ALLOWED_EMAIL_DOMAINS = 'christuniversity.in';
  process.env.APP_BASE_URL = 'http://localhost:5173';
  const originalFindOne = Session.findOne;
  const originalUpdateOne = Session.updateOne;
  const originalFindById = User.findById;
  const refreshSecret = 'refresh-secret';
  const session = {
    _id: 'session-id',
    userId: 'user-id',
    refreshTokenHash: hashOpaqueToken(refreshSecret),
    expiresAt: new Date(Date.now() + 60_000)
  };
  Session.findOne = () => ({ select: async () => session });
  Session.updateOne = async () => ({ matchedCount: 0 });
  User.findById = async () => ({
    _id: 'user-id',
    name: 'Student',
    email: 'student@christuniversity.in',
    role: 'student'
  });
  const layer = authRouter.stack.find(
    entry => entry.route && entry.route.path === '/refresh'
  );
  const response = mockResponse();
  try {
    await layer.route.stack[0].handle({
      headers: {
        cookie: `lc_csrf=csrf-token; lc_refresh=${encodeURIComponent(`session-id.${refreshSecret}`)}`
      },
      get: name => name.toLowerCase() === 'x-csrf-token' ? 'csrf-token' : undefined
    }, response);
    assert.equal(response.statusCode, 401);
    assert.equal(response.body.error, 'Session expired. Sign in again.');
  } finally {
    Session.findOne = originalFindOne;
    Session.updateOne = originalUpdateOne;
    User.findById = originalFindById;
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('challenge hashes use scrypt and verify legacy SHA-256 records', async () => {
  const current = await createChallengeHash('olive green');
  assert.equal(current.answerHashAlgorithm, 'scrypt-v1');
  assert.equal(await verifyChallengeAnswer('Olive green', current), true);
  assert.equal(await verifyChallengeAnswer('wrong answer', current), false);

  const salt = crypto.randomBytes(16).toString('hex');
  const normalized = 'olive green';
  const legacy = {
    answerSalt: salt,
    answerHash: crypto.createHash('sha256').update(`${normalized}:${salt}`).digest('hex')
  };
  assert.equal(hasUsableHash(legacy), true);
  assert.equal(await verifyChallengeAnswer('Olive green', legacy), true);
  assert.equal(await verifyChallengeAnswer('wrong answer', legacy), false);
  assert.equal(hasUsableHash({ ...legacy, answerHashAlgorithm: '' }), false);
  assert.equal(hasUsableHash({ ...legacy, answerHash: '' }), false);
  assert.equal(await verifyChallengeAnswer('Olive green', { ...legacy, answerSalt: 'bad' }), false);
  assert.equal(LEGACY_ALGORITHM, 'sha256-v1');
});

test('found reports and claims require three ownership questions and answers, but not proof details', async () => {
  const foundItem = {
    title: 'Blue water bottle',
    category: 'accessories',
    location: 'Central Library',
    description: 'Blue steel bottle with a scratched base.',
    challengeQuestions: [1, 2, 3].map(index => ({
      prompt: `What is detail number ${index}?`,
      answer: `private answer ${index}`
    }))
  };
  assert.equal(foundItemBody.safeParse(foundItem).success, true);
  assert.equal(foundItemBody.safeParse({
    ...foundItem,
    challengeQuestions: foundItem.challengeQuestions.slice(0, 2)
  }).success, false);
  assert.equal(foundItemBody.safeParse({
    ...foundItem,
    challengeQuestions: undefined
  }).success, false);
  assert.equal(claimBody.safeParse({
    foundItemId: 'found_1',
    answers: ['private answer 1', 'private answer 2', 'private answer 3']
  }).success, true);
  assert.equal(claimBody.safeParse({
    foundItemId: 'found_1',
    answers: ['private answer 1', 'private answer 2']
  }).success, false);

  const questions = [];
  for (const [index, answer] of ['first answer', 'second answer', 'third answer'].entries()) {
    questions.push({
      prompt: `Question ${index + 1}`,
      ...(await createChallengeHash(answer))
    });
  }
  const challenge = { questions };
  assert.equal(await verifyChallengeAnswers(
    ['first answer', 'second answer', 'third answer'],
    challenge
  ), true);
  assert.equal(await verifyChallengeAnswers(
    ['first answer', 'wrong answer', 'third answer'],
    challenge
  ), false);
});

test('migration preview redacts challenge plaintext, hash, and salt', () => {
  const secretValues = ['answer text', 'hash value', 'salt value'];
  const fields = ['answerNormalized', 'answerHash', 'answerSalt'];
  const rows = printableRows(fields.map((field, index) => ({
    collection: Challenge.collection.collectionName,
    documentId: 'challenge-1',
    field,
    currentValue: secretValues[index],
    proposedValue: undefined,
    reason: 'safety test',
    changeType: 'challenge_hash_generation',
    status: 'ready'
  })));
  const output = JSON.stringify(rows);

  for (const secret of secretValues) assert.equal(output.includes(secret), false);
  assert.equal(rows.every(row => row.currentValue === '[redacted: present]'), true);
  assert.equal(rows.every(row => row.proposedValue === '[redacted: absent]'), true);
});

test('apply requires the development database confirmation', () => {
  assert.deepEqual(parseArguments([]), {
    apply: false,
    confirmedDatabase: null,
    confirmedPreview: null
  });
  assert.deepEqual(parseArguments([
    '--apply',
    '--confirm-db',
    'lostconnect_dev',
    '--confirm-preview',
    'a'.repeat(64)
  ]), {
    apply: true,
    confirmedDatabase: 'lostconnect_dev',
    confirmedPreview: 'a'.repeat(64)
  });
  assert.throws(() => parseArguments(['--apply', '--confirm-db', 'lostconnect']));
  assert.throws(() => parseArguments(['--apply']));
  assert.throws(() => parseArguments([
    '--apply',
    '--confirm-db',
    'lostconnect_dev',
    '--confirm-preview',
    'not-a-token'
  ]));
});

test('preview token is stable for the same source snapshot without exposing it', () => {
  const secret = 'private-migration-secret-that-is-at-least-32-bytes';
  const plan = {
    operations: [{
      collection: 'challenges',
      documentId: 'challenge-1',
      changeType: 'challenge_hash_generation',
      snapshot: {
        answerNormalized: { present: true, value: 'answer text' },
        updatedAt: { present: false, value: undefined }
      },
      set: { answerHash: 'secret hash' },
      unset: ['answerNormalized']
    }],
    rows: []
  };
  const token = createPreviewToken(plan, secret);
  assert.equal(token, createPreviewToken(plan, secret));
  assert.equal(token.includes('answer text'), false);
  assert.notEqual(token, createPreviewToken({
    ...plan,
    operations: [{
      ...plan.operations[0],
      snapshot: {
        ...plan.operations[0].snapshot,
        answerNormalized: { present: true, value: 'changed answer' }
      }
    }]
  }, secret));
});

test('standalone seed requires an explicit recognized target before connecting', async () => {
  const development = resolveSeedConfiguration(
    ['--confirm-db', 'lostconnect_dev'],
    {
      NODE_ENV: 'development',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/lostconnect_dev'
    }
  );
  const testTarget = resolveSeedConfiguration(
    ['--confirm-db', 'lostconnect_test'],
    {
      NODE_ENV: 'test',
      TEST_MONGODB_URI: 'mongodb://127.0.0.1:27017/lostconnect_test'
    }
  );
  assert.equal(development.databaseName, 'lostconnect_dev');
  assert.equal(testTarget.databaseName, 'lostconnect_test');

  assert.throws(() => resolveSeedConfiguration([], {}), /--confirm-db/);
  assert.throws(() => resolveSeedConfiguration(
    ['--confirm-db', 'lostconnect_dev'],
    { MONGODB_URI: 'mongodb://127.0.0.1:27017/lostconnect_dev' }
  ), /NODE_ENV/);
  assert.throws(() => resolveSeedConfiguration(
    ['--confirm-db', 'lostconnect_dev'],
    {
      NODE_ENV: 'production',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/lostconnect_dev'
    }
  ), /not permitted/);
  assert.throws(() => resolveSeedConfiguration(
    ['--confirm-db', 'lostconnect_dev'],
    {
      NODE_ENV: 'development',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/lostconnect_archive'
    }
  ), /must target exactly/);
  assert.throws(() => resolveSeedConfiguration(
    ['--confirm-db', 'lostconnect_dev'],
    { NODE_ENV: 'development' }
  ), /MONGODB_URI is required/);

  let connectCalls = 0;
  await assert.rejects(seedMain(
    ['--confirm-db', 'lostconnect_dev'],
    {
      NODE_ENV: 'production',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/lostconnect',
      ADMIN_EMAIL: 'admin@example.invalid',
      ADMIN_PASSWORD: 'test-only-password'
    },
    async () => { connectCalls += 1; }
  ), /not permitted/);
  await assert.rejects(seedMain(
    ['--confirm-db', 'lostconnect_dev'],
    {
      NODE_ENV: 'development',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/lostconnect',
      ADMIN_EMAIL: 'admin@example.invalid',
      ADMIN_PASSWORD: 'test-only-password'
    },
    async () => { connectCalls += 1; }
  ), /must target exactly/);
  await assert.rejects(seedMain(
    [],
    {
      NODE_ENV: 'development',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/lostconnect_dev',
      ADMIN_EMAIL: 'admin@example.invalid',
      ADMIN_PASSWORD: 'test-only-password'
    },
    async () => { connectCalls += 1; }
  ), /--confirm-db/);
  await assert.rejects(seedMain(
    ['--confirm-db', 'lostconnect_dev'],
    {
      NODE_ENV: 'development',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/lostconnect_dev',
      ADMIN_EMAIL: 'admin@example.invalid'
    },
    async () => { connectCalls += 1; }
  ), /ADMIN_PASSWORD/);
  assert.equal(connectCalls, 0);
});

test('application database URI resolution fails closed without explicit configuration', () => {
  assert.throws(() => db.resolveMongoUri({ NODE_ENV: 'development' }), /MONGODB_URI is required/);
  assert.throws(() => db.resolveMongoUri({ NODE_ENV: 'production' }), /MONGODB_URI is required/);
  assert.throws(() => db.resolveMongoUri({ NODE_ENV: 'test' }), /TEST_MONGODB_URI is required/);
  assert.equal(
    db.resolveMongoUri({
      NODE_ENV: 'production',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/lostconnect'
    }),
    'mongodb://127.0.0.1:27017/lostconnect'
  );
  assert.equal(
    db.resolveMongoUri({
      NODE_ENV: 'test',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/lostconnect',
      TEST_MONGODB_URI: 'mongodb://127.0.0.1:27017/lostconnect_test'
    }),
    'mongodb://127.0.0.1:27017/lostconnect_test'
  );
});

test('fixture seeding uses an exact development and test allowlist', () => {
  assert.equal(db.shouldSeedFixtures('development', 'lostconnect_dev'), true);
  assert.equal(db.shouldSeedFixtures('test', 'lostconnect_test'), true);
  assert.equal(db.shouldSeedFixtures('development', 'lostconnect_test'), false);
  assert.equal(db.shouldSeedFixtures('test', 'lostconnect_dev'), false);
  assert.equal(db.shouldSeedFixtures('development', 'lostconnect_prod'), false);
  assert.equal(db.shouldSeedFixtures('development', 'lostconnect_archive'), false);
  assert.equal(db.shouldSeedFixtures('production', 'lostconnect'), false);
  assert.equal(db.shouldSeedFixtures(undefined, 'lostconnect_dev'), false);
  assert.equal(db.shouldSeedFixtures('staging', 'lostconnect_test'), false);
});

test('smoke readiness rejects an unrelated server returning HTTP 200', async () => {
  const readinessToken = 'a'.repeat(64);
  assert.equal(isVerifiedReadinessResponse(200, {}, readinessToken), false);

  const unrelatedServer = http.createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ status: 'online' }));
  });
  await new Promise((resolve, reject) => {
    unrelatedServer.once('error', reject);
    unrelatedServer.listen(0, '127.0.0.1', resolve);
  });
  const address = unrelatedServer.address();
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;

  try {
    await assert.rejects(
      waitForServer(child, address.port, readinessToken, {
        timeoutMs: 100,
        pollIntervalMs: 5
      }),
      /expected API test server/
    );
  } finally {
    await new Promise(resolve => unrelatedServer.close(resolve));
  }
});

test('smoke server binding and cleanup are restricted to isolated runs', () => {
  assert.deepEqual(resolveServerListenOptions({
    NODE_ENV: 'test',
    API_SMOKE_RUNNER: '1'
  }), { host: '127.0.0.1' });
  assert.equal(resolveServerListenOptions({
    NODE_ENV: 'production',
    API_SMOKE_RUNNER: '1'
  }), undefined);
  assert.equal(resolveServerListenOptions({
    NODE_ENV: 'test'
  }), undefined);

  const marker = 'a'.repeat(32);
  assert.equal(isSmokeMarkerOwned({
    title: `Smoke Found smoke-${marker}`
  }, marker, 'foundItems'), true);
  assert.equal(isSmokeMarkerOwned({
    title: 'Existing fixture'
  }, marker, 'foundItems'), false);
  assert.equal(isSmokeMarkerOwned({
    proofDetails: `Claim smoke-${marker}`
  }, marker, 'claims'), true);
  assert.equal(isSmokeMarkerOwned({
    proofDetails: 'Pre-existing claim'
  }, marker, 'claims'), false);
});

test('cleanup requires exact marker and has explicit ordered failure reporting', async () => {
  const marker = 'b'.repeat(32);
  assert.equal(isExactSmokeMarker(marker, marker), true);
  assert.equal(isExactSmokeMarker(marker, 'c'.repeat(32)), false);
  assert.equal(isExactSmokeMarker('not-a-marker', marker), false);
  assert.deepEqual(SMOKE_CLEANUP_ORDER, [
    'notifications', 'challenges', 'matches', 'auditLogs',
    'claims', 'lostItems', 'foundItems'
  ]);

  const success = buildSmokeRunResult('passed', 'confirmed', 'normal');
  assert.equal(success.successful, true);
  assert.equal(success.exitCode, 0);
  assert.equal(success.recordsMayRemain, false);

  const testPassedCleanupFailed = buildSmokeRunResult('passed', 'failed', 'normal');
  assert.equal(testPassedCleanupFailed.successful, false);
  assert.equal(testPassedCleanupFailed.exitCode, 1);
  assert.equal(testPassedCleanupFailed.recordsMayRemain, true);

  const timeoutFailure = buildSmokeRunResult('failed', 'confirmed', 'forced or unconfirmed');
  assert.equal(timeoutFailure.successful, false);
  assert.equal(timeoutFailure.exitCode, 1);

  const cleanupConfirmedServerUnconfirmed = buildSmokeRunResult(
    'passed',
    'confirmed',
    'unconfirmed'
  );
  assert.equal(cleanupConfirmedServerUnconfirmed.successful, false);
  assert.equal(cleanupConfirmedServerUnconfirmed.exitCode, 1);
  assert.equal(cleanupConfirmedServerUnconfirmed.recordsMayRemain, false);

  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ success: true, cleaned: true }));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const address = server.address();
    const confirmed = await requestCleanup(address.port, 'd'.repeat(64), marker);
    assert.equal(confirmed.cleaned, true);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('test-mode email service and test-email route cannot call Brevo', async () => {
  const previousEnvironment = {
    NODE_ENV: process.env.NODE_ENV,
    BREVO_API_KEY: process.env.BREVO_API_KEY,
    EMAIL_FROM: process.env.EMAIL_FROM,
    EMAIL_FROM_NAME: process.env.EMAIL_FROM_NAME
  };
  const originalFetch = global.fetch;
  let externalFetchCalls = 0;
  try {
    process.env.NODE_ENV = 'test';
    process.env.BREVO_API_KEY = 'brevo_test_key';
    process.env.EMAIL_FROM = 'no-reply@example.invalid';
    process.env.EMAIL_FROM_NAME = 'LostConnect';
    global.fetch = async () => {
      externalFetchCalls += 1;
      throw new Error('External email API must not be called in test mode');
    };

    const result = await emailService.sendTestEmail('smoke@example.invalid');
    assert.equal(result.success, true);
    assert.equal(result.mode, 'test_mock');

    const route = notificationsRouter.stack.find(
      layer => layer.route && layer.route.path === '/test-email'
    );
    let responseStatus = 200;
    let responseBody;
    const response = {
      status(status) {
        responseStatus = status;
        return this;
      },
      json(body) {
        responseBody = body;
        return this;
      }
    };
    await route.route.stack[0].handle(
      { body: { email: 'smoke@example.invalid' } },
      response
    );
    assert.equal(responseStatus, 503);
    assert.equal(responseBody.mode, 'test_mock');

    process.env.NODE_ENV = 'development';
    delete process.env.BREVO_API_KEY;
    delete process.env.EMAIL_FROM;
    await assert.rejects(emailService.sendTransactionalEmail({
      recipientEmail: 'smoke@example.invalid',
      subject: 'Test',
      text: 'Test'
    }), /BREVO_API_KEY and EMAIL_FROM are required for email delivery/);
    assert.equal(externalFetchCalls, 0);
  } finally {
    global.fetch = originalFetch;
    for (const [key, value] of Object.entries(previousEnvironment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('Brevo email API uses HTTPS and surfaces provider failures', async () => {
  const previousEnvironment = {
    NODE_ENV: process.env.NODE_ENV,
    BREVO_API_KEY: process.env.BREVO_API_KEY,
    EMAIL_FROM: process.env.EMAIL_FROM,
    EMAIL_FROM_NAME: process.env.EMAIL_FROM_NAME
  };
  const originalFetch = global.fetch;
  let capturedUrl;
  let capturedOptions;
  try {
    process.env.NODE_ENV = 'production';
    process.env.BREVO_API_KEY = 'brevo_test_key';
    process.env.EMAIL_FROM = 'no-reply@example.invalid';
    process.env.EMAIL_FROM_NAME = 'LostConnect';
    global.fetch = async (url, options) => {
      capturedUrl = url;
      capturedOptions = options;
      return { ok: true, status: 201, json: async () => ({ messageId: '<brevo_test_message>' }) };
    };

    const sent = await emailService.sendTransactionalEmail({
      recipientEmail: 'student@example.invalid',
      subject: 'Verify account',
      text: 'Open the verification link.'
    });
    assert.equal(capturedUrl, 'https://api.brevo.com/v3/smtp/email');
    assert.equal(capturedOptions.method, 'POST');
    assert.equal(capturedOptions.headers['api-key'], 'brevo_test_key');
    assert.equal(capturedOptions.headers.Accept, 'application/json');
    assert.deepEqual(JSON.parse(capturedOptions.body), {
      sender: {
        name: 'LostConnect',
        email: 'no-reply@example.invalid'
      },
      to: [{ email: 'student@example.invalid' }],
      subject: 'Verify account',
      textContent: 'Open the verification link.'
    });
    assert.equal(sent.messageId, '<brevo_test_message>');
    assert.equal(sent.mode, 'brevo_api');

    const matchNotification = await emailService.sendMatchNotificationEmail({
      recipientEmail: 'student@example.invalid',
      lostItem: { title: 'Notebook' },
      matchedFoundItem: { title: 'Notebook', custodyLocation: 'Security desk' },
      matchScore: 0.94,
      matchPercentage: '94%'
    });
    assert.equal(matchNotification.success, true);
    const matchPayload = JSON.parse(capturedOptions.body);
    assert.match(matchPayload.htmlContent, /Potential Match Detected/);
    assert.equal(matchPayload.to[0].email, 'student@example.invalid');
    assert.equal(typeof matchPayload.textContent, 'string');

    global.fetch = async () => ({
      ok: true,
      status: 201,
      json: async () => ({})
    });
    const sentWithoutMessageId = await emailService.sendTransactionalEmail({
      recipientEmail: 'student@example.invalid',
      subject: 'Verify account',
      text: 'Open the verification link.'
    });
    assert.equal(sentWithoutMessageId.messageId, null);

    global.fetch = async () => ({
      ok: false,
      status: 422,
      json: async () => ({ message: 'Invalid sender.' })
    });
    await assert.rejects(
      emailService.sendTransactionalEmail({
        recipientEmail: 'student@example.invalid',
        subject: 'Verify account',
        text: 'Open the verification link.'
      }),
      error => error.code === 'EBREVO' && error.responseCode === 422
    );
  } finally {
    global.fetch = originalFetch;
    for (const [key, value] of Object.entries(previousEnvironment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('migration exports do not expose a database writer and replay is plan-bound', async () => {
  const migrationModule = require('../scripts/migrate-phase1');
  assert.equal(Object.prototype.hasOwnProperty.call(migrationModule, 'applyOperations'), false);

  const secret = 'private-migration-secret-that-is-at-least-32-bytes';
  const originalPlan = {
    operations: [{
      collection: 'foundItems',
      documentId: 'item-1',
      changeType: 'found_item_date',
      snapshot: {},
      set: { foundAt: new Date('2026-10-01T00:00:00.000Z') },
      unset: []
    }],
    rows: []
  };
  const changedPlan = {
    operations: [{
      ...originalPlan.operations[0],
      snapshot: { foundAt: { present: true, value: 'changed' } }
    }],
    rows: []
  };
  const token = createPreviewToken(originalPlan, secret);
  assert.equal(token, createPreviewToken(originalPlan, secret));
  assert.notEqual(token, createPreviewToken(changedPlan, secret));

  const records = [
    { _id: 'item-1', foundAt: '2026-10-01' },
    { _id: 'item-2', foundAt: '2026-10-02' },
    { _id: 'item-3', foundAt: '2026-10-03' }
  ];
  const attempted = [];
  let failedId = 'item-2';
  const FoundItemModel = {
    collection: {
      collectionName: 'foundItems',
      async updateOne(filter, update) {
        const documentId = filter.$and[0]._id;
        attempted.push(documentId);
        if (documentId === failedId) throw new Error('simulated update failure');
        const record = records.find(item => item._id === documentId);
        Object.assign(record, update.$set);
        for (const field of Object.keys(update.$unset || {})) delete record[field];
        return { matchedCount: 1 };
      }
    },
    find() {
      return { lean: async () => records };
    }
  };
  const emptyModel = collectionName => ({
    collection: { collectionName },
    find() { return { lean: async () => [] }; }
  });
  const models = {
    FoundItem: FoundItemModel,
    LostItem: emptyModel('lostItems'),
    Challenge: emptyModel('challenges'),
    Claim: emptyModel('claims')
  };

  const initialPlan = await buildPlan(models);
  assert.deepEqual(attempted, []);

  records[0].foundAt = new Date('2026-10-01T00:00:00.000Z');
  const replanned = await buildPlan(models);
  assert.deepEqual(
    replanned.operations.map(operation => String(operation.documentId)),
    ['item-2', 'item-3']
  );
});
