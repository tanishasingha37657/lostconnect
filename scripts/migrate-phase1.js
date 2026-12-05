const crypto = require('crypto');
const readline = require('readline/promises');
const mongoose = require('mongoose');
mongoose.set('autoIndex', false);
const { FoundItem, LostItem, Challenge, Claim } = require('../services/models');
const {
  LEGACY_ALGORITHM,
  createChallengeHash,
  hasUsableHash,
  normalizeAnswer,
  verifyChallengeAnswer
} = require('../services/challengeAnswers');

const DEFAULT_MODELS = { FoundItem, LostItem, Challenge, Claim };
const DATABASE_NAME = 'lostconnect_dev';
const PLAN_VERSION = 'phase1-safety-v1';
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/i;
const SECRET_CHALLENGE_FIELDS = new Set(['answerNormalized', 'answerHash', 'answerSalt']);

function safeMigrationError(message) {
  const error = new Error(message);
  error.safeMigrationMessage = true;
  return error;
}

function parseDocumentedDate(value) {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : new Date(value.getTime());
  }
  if (typeof value !== 'string') return null;

  const text = value.trim();
  const dateOnly = DATE_ONLY.exec(text);
  const timestamp = ISO_TIMESTAMP.exec(text);
  const match = dateOnly || timestamp;
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const calendarCheck = new Date(0);
  calendarCheck.setUTCHours(0, 0, 0, 0);
  calendarCheck.setUTCFullYear(year, month - 1, day);
  if (calendarCheck.getUTCFullYear() !== year ||
      calendarCheck.getUTCMonth() !== month - 1 ||
      calendarCheck.getUTCDate() !== day) {
    return null;
  }

  if (dateOnly) {
    return calendarCheck;
  }

  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (hour > 23 || minute > 59 || second > 59) return null;
  const offset = /([+-])(\d{2}):(\d{2})$/.exec(text);
  if (offset && (Number(offset[2]) > 14 ||
      (Number(offset[2]) === 14 && Number(offset[3]) !== 0))) {
    return null;
  }
  if (offset && offset[1] === '-' && offset[2] === '00' && offset[3] === '00') {
    return null;
  }

  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function hasOwn(record, field) {
  return Object.prototype.hasOwnProperty.call(record, field);
}

function valueState(record, field) {
  return { present: hasOwn(record, field), value: record[field] };
}

function stateIsMissing(state) {
  return !state.present || state.value === null || state.value === undefined;
}

function addFieldRows(plan, operation, rows) {
  plan.operations.push(operation);
  for (const row of rows) {
    plan.rows.push({
      operationId: operation.id,
      collection: operation.collection,
      documentId: operation.documentId,
      field: row.field,
      currentValue: row.currentValue,
      proposedValue: row.proposedValue,
      reason: row.reason,
      changeType: operation.changeType,
      status: 'ready'
    });
  }
}

function snapshotFields(document, fields) {
  const allFields = [...new Set([...fields, 'updatedAt'])];
  return Object.fromEntries(allFields.map(field => [field, valueState(document, field)]));
}

function addManualReview(plan, model, document, field, currentValue, reason, changeType, snapshot) {
  plan.rows.push({
    collection: model.collection.collectionName,
    documentId: String(document._id),
    field,
    currentValue,
    proposedValue: 'Not changed; manual review required',
    reason,
    changeType,
    status: 'manual_review',
    snapshot: snapshot || snapshotFields(document, [field])
  });
}

function planDateField(plan, model, document, targetField, sourceFields, changeType) {
  const current = valueState(document, targetField);
  if (current.value instanceof Date && !Number.isNaN(current.value.getTime())) return;

  if (!stateIsMissing(current)) {
    const parsed = parseDocumentedDate(current.value);
    if (!parsed) {
      addManualReview(
        plan,
        model,
        document,
        targetField,
        current.value,
        'Existing value is invalid or outside the documented ISO date formats.',
        `manual_review_${changeType}`,
        snapshotFields(document, [targetField, ...sourceFields])
      );
      return;
    }

    addFieldRows(plan, {
      id: `${model.collection.collectionName}:${String(document._id)}:${targetField}`,
      model,
      collection: model.collection.collectionName,
      documentId: document._id,
      changeType,
      snapshot: snapshotFields(document, [targetField]),
      set: { [targetField]: parsed },
      unset: []
    }, [{
      field: targetField,
      currentValue: current.value,
      proposedValue: parsed,
      reason: 'Convert an existing documented ISO date string to a Date without changing its instant.'
    }]);
    return;
  }

  for (const sourceField of sourceFields) {
    const source = valueState(document, sourceField);
    if (stateIsMissing(source)) continue;

    const parsed = parseDocumentedDate(source.value);
    if (!parsed) {
      addManualReview(
        plan,
        model,
        document,
        sourceField,
        source.value,
        `Legacy source field "${sourceField}" is invalid or ambiguous; "${targetField}" was not changed.`,
        `manual_review_${changeType}`,
        snapshotFields(document, [targetField, ...sourceFields])
      );
      return;
    }

    addFieldRows(plan, {
      id: `${model.collection.collectionName}:${String(document._id)}:${targetField}`,
      model,
      collection: model.collection.collectionName,
      documentId: document._id,
      changeType,
      snapshot: snapshotFields(document, [targetField, sourceField]),
      set: { [targetField]: parsed },
      unset: []
    }, [{
      field: targetField,
      currentValue: current.value,
      proposedValue: parsed,
      reason: `Convert the documented ISO value in legacy field "${sourceField}"; preserve that field.`
    }]);
    return;
  }

  addManualReview(
    plan,
    model,
    document,
    targetField,
    current.value,
    'No unambiguous event date is available; createdAt was not substituted.',
    `manual_review_${changeType}`,
    snapshotFields(document, [targetField, ...sourceFields])
  );
}

function challengeSnapshot(document) {
  return Object.fromEntries(
    ['answerNormalized', 'answerHash', 'answerSalt', 'answerHashAlgorithm', 'updatedAt']
      .map(field => [field, valueState(document, field)])
  );
}

function challengeSecretState(document, field) {
  const state = valueState(document, field);
  return state.present && state.value !== null && state.value !== undefined
    ? 'present'
    : 'absent';
}

function planChallengeChange(plan, model, document, set, unset, changeType, reason) {
  const snapshot = challengeSnapshot(document);
  const rows = [];

  for (const [field, proposedValue] of Object.entries(set)) {
    rows.push({
      field,
      currentValue: document[field],
      proposedValue,
      reason
    });
  }
  for (const field of unset) {
    rows.push({
      field,
      currentValue: document[field],
      proposedValue: undefined,
      reason
    });
  }

  addFieldRows(plan, {
    id: `${model.collection.collectionName}:${String(document._id)}:${changeType}`,
    model,
    collection: model.collection.collectionName,
    documentId: document._id,
    changeType,
    snapshot,
    set,
    unset
  }, rows);
}

function planManualChallengeReview(plan, model, document, reason, changeType) {
  const hasPlaintext = challengeSecretState(document, 'answerNormalized') === 'present';
  addManualReview(
    plan,
    model,
    document,
    'answerNormalized',
    hasPlaintext ? '[redacted: present]' : '[redacted: absent]',
    reason,
    `manual_review_${changeType}`,
    challengeSnapshot(document)
  );
}

async function buildPlan(models = DEFAULT_MODELS) {
  const { FoundItem, LostItem, Challenge, Claim } = models;
  const plan = { operations: [], rows: [] };
  const foundItems = await FoundItem.find(
    {},
    { _id: 1, foundAt: 1, date: 1, updatedAt: 1 }
  ).lean();
  for (const item of foundItems) {
    planDateField(plan, FoundItem, item, 'foundAt', ['date'], 'found_item_date');
  }

  const lostItems = await LostItem.find(
    {},
    { _id: 1, lostAt: 1, lostDateTime: 1, updatedAt: 1 }
  ).lean();
  for (const item of lostItems) {
    planDateField(plan, LostItem, item, 'lostAt', ['lostDateTime'], 'lost_item_date');
  }

  const claims = await Claim.find({}, { _id: 1, handedOverAt: 1, status: 1, updatedAt: 1 }).lean();
  for (const claim of claims) {
    const current = valueState(claim, 'handedOverAt');
    if (current.value instanceof Date && !Number.isNaN(current.value.getTime())) continue;
    if (stateIsMissing(current)) {
      if (claim.status === 'handed_over') {
        addManualReview(
          plan,
          Claim,
          claim,
          'handedOverAt',
          current.value,
          'A handed-over claim has no handover date; createdAt was not substituted.',
          'manual_review_claim_handover_date',
          {
            handedOverAt: current,
            status: valueState(claim, 'status'),
            updatedAt: valueState(claim, 'updatedAt')
          }
        );
      }
      continue;
    }

    const parsed = parseDocumentedDate(current.value);
    if (!parsed) {
      addManualReview(
        plan,
        Claim,
        claim,
        'handedOverAt',
        current.value,
        'Existing value is invalid or outside the documented ISO date formats.',
        'manual_review_claim_handover_date',
        {
          handedOverAt: current,
          status: valueState(claim, 'status'),
          updatedAt: valueState(claim, 'updatedAt')
        }
      );
      continue;
    }
    addFieldRows(plan, {
      id: `${Claim.collection.collectionName}:${String(claim._id)}:handedOverAt`,
      model: Claim,
      collection: Claim.collection.collectionName,
      documentId: claim._id,
      changeType: 'claim_handover_date',
      snapshot: {
        handedOverAt: current,
        status: valueState(claim, 'status'),
        updatedAt: valueState(claim, 'updatedAt')
      },
      set: { handedOverAt: parsed },
      unset: []
    }, [{
      field: 'handedOverAt',
      currentValue: current.value,
      proposedValue: parsed,
      reason: 'Convert an existing documented ISO date string to a Date without changing its instant.'
    }]);
  }

  const challenges = await Challenge.find(
    {},
    { _id: 1, answerHash: 1, answerSalt: 1, answerHashAlgorithm: 1, answerNormalized: 1, questions: 1, updatedAt: 1 }
  ).lean();
  for (const challenge of challenges) {
    if (hasOwn(challenge, 'questions')) {
      const questionsValid = Array.isArray(challenge.questions) &&
        challenge.questions.length === 3 &&
        challenge.questions.every(question =>
          typeof question.prompt === 'string' &&
          !hasOwn(question, 'answerNormalized') &&
          hasUsableHash(question)
        );
      if (questionsValid) continue;
      planManualChallengeReview(
        plan,
        Challenge,
        challenge,
        'One or more ownership question hashes are missing or malformed; no values were discarded.',
        'incomplete_question_hashes'
      );
      continue;
    }

    const plaintextPresent = hasOwn(challenge, 'answerNormalized') &&
      challenge.answerNormalized !== null &&
      challenge.answerNormalized !== undefined;
    const plaintextValid = plaintextPresent &&
      typeof challenge.answerNormalized === 'string' &&
      normalizeAnswer(challenge.answerNormalized).length > 0;
    const hashMetadataPresent = hasOwn(challenge, 'answerHash');
    const saltMetadataPresent = hasOwn(challenge, 'answerSalt');
    const algorithmMetadataPresent = hasOwn(challenge, 'answerHashAlgorithm');
    const hashPresent = typeof challenge.answerHash === 'string' && challenge.answerHash.length > 0;

    if (hashMetadataPresent) {
      if (!hashPresent || !hasUsableHash(challenge)) {
        planManualChallengeReview(
          plan,
          Challenge,
          challenge,
          'Hash, salt, or algorithm is missing, malformed, or unsupported; plaintext was retained.',
          'incomplete_hash'
        );
        continue;
      }

      if (plaintextPresent) {
        if (!plaintextValid || !await verifyChallengeAnswer(challenge.answerNormalized, challenge)) {
          planManualChallengeReview(
            plan,
            Challenge,
            challenge,
            'Existing hash did not verify against the non-empty plaintext; plaintext was retained.',
            'hash_mismatch'
          );
          continue;
        }

        const algorithm = challenge.answerHashAlgorithm || LEGACY_ALGORITHM;
        let set = {};
        let changeType = 'challenge_plaintext_removal';
        let reason = 'The existing versioned scrypt hash was validated against the plaintext before removing it.';
        if (algorithm === LEGACY_ALGORITHM) {
          const upgraded = await createChallengeHash(challenge.answerNormalized);
          if (!await verifyChallengeAnswer(challenge.answerNormalized, upgraded)) {
            planManualChallengeReview(
              plan,
              Challenge,
              challenge,
              'The legacy hash verified, but the replacement scrypt hash did not; plaintext was retained.',
              'hash_upgrade_failed'
            );
            continue;
          }
          set = upgraded;
          changeType = 'challenge_hash_upgrade';
          reason = 'Validate the legacy hash, create and verify a versioned scrypt hash, then atomically replace the hash and remove plaintext.';
        }
        planChallengeChange(
          plan,
          Challenge,
          challenge,
          set,
          ['answerNormalized'],
          changeType,
          reason
        );
      }
      continue;
    }

    if (saltMetadataPresent || algorithmMetadataPresent || !plaintextValid) {
      planManualChallengeReview(
        plan,
        Challenge,
        challenge,
        'Challenge answer is empty or hash metadata is incomplete; no values were discarded.',
        'incomplete_challenge'
      );
      continue;
    }

    const generated = await createChallengeHash(challenge.answerNormalized);
    if (!await verifyChallengeAnswer(challenge.answerNormalized, generated)) {
      planManualChallengeReview(
        plan,
        Challenge,
        challenge,
        'Generated hash did not verify against the plaintext; plaintext was retained.',
        'generated_hash_failed'
      );
      continue;
    }
    planChallengeChange(
      plan,
      Challenge,
      challenge,
      generated,
      ['answerNormalized'],
      'challenge_hash_generation',
      'Create and verify a versioned scrypt hash before atomically removing plaintext.'
    );
  }

  plan.rows.sort((left, right) =>
    left.collection.localeCompare(right.collection) ||
    left.documentId.localeCompare(right.documentId) ||
    left.changeType.localeCompare(right.changeType) ||
    left.field.localeCompare(right.field)
  );
  return plan;
}

function displayValue(collection, field, value, present = true) {
  if (collection === Challenge.collection.collectionName && SECRET_CHALLENGE_FIELDS.has(field)) {
    return present ? '[redacted: present]' : '[redacted: absent]';
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '[invalid Date]' : value.toISOString();
  }
  return present ? value : '[missing]';
}

function printableRows(rows) {
  return rows.map(row => ({
    collection: row.collection,
    documentId: row.documentId,
    field: row.field,
    currentValue: displayValue(row.collection, row.field, row.currentValue, row.currentValue !== undefined),
    proposedValue: displayValue(row.collection, row.field, row.proposedValue, row.proposedValue !== undefined),
    reason: row.reason,
    changeType: row.changeType,
    status: row.status,
    ...(row.operationId ? { operationId: row.operationId } : {})
  }));
}

function groupedSummary(rows) {
  const grouped = new Map();
  for (const row of rows) {
    const key = `${row.collection}\u0000${row.changeType}`;
    if (!grouped.has(key)) {
      grouped.set(key, {
        collection: row.collection,
        changeType: row.changeType,
        records: new Set(),
        fieldChanges: 0,
        manualReviews: 0
      });
    }
    const entry = grouped.get(key);
    entry.records.add(row.documentId);
    if (row.status === 'manual_review') entry.manualReviews += 1;
    else entry.fieldChanges += 1;
  }
  return [...grouped.values()]
    .sort((left, right) => left.collection.localeCompare(right.collection) ||
      left.changeType.localeCompare(right.changeType))
    .map(entry => ({
      collection: entry.collection,
      changeType: entry.changeType,
      records: entry.records.size,
      fieldChanges: entry.fieldChanges,
      manualReviews: entry.manualReviews
    }));
}

function canonicalValue(value) {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? { invalidDate: true } : { date: value.toISOString() };
  }
  if (value && typeof value.toHexString === 'function') return { objectId: value.toHexString() };
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort()
      .map(key => [key, canonicalValue(value[key])]));
  }
  return value;
}

function createPreviewToken(plan, secret) {
  const operations = plan.operations.map(operation => ({
    collection: operation.collection,
    documentId: String(operation.documentId),
    changeType: operation.changeType,
    snapshot: canonicalValue(operation.snapshot),
    setFields: Object.keys(operation.set).sort(),
    unsetFields: [...operation.unset].sort()
  })).sort((left, right) =>
    left.collection.localeCompare(right.collection) ||
    left.documentId.localeCompare(right.documentId) ||
    left.changeType.localeCompare(right.changeType)
  );
  const manualReviews = plan.rows
    .filter(row => row.status === 'manual_review')
    .map(row => ({
      collection: row.collection,
      documentId: row.documentId,
      field: row.field,
      changeType: row.changeType,
      snapshot: canonicalValue(row.snapshot)
    }))
    .sort((left, right) =>
      left.collection.localeCompare(right.collection) ||
      left.documentId.localeCompare(right.documentId) ||
      left.changeType.localeCompare(right.changeType)
    );
  const material = JSON.stringify({
    version: PLAN_VERSION,
    database: DATABASE_NAME,
    operations,
    manualReviews
  });
  return crypto.createHmac('sha256', secret).update(material).digest('hex');
}

function tokensMatch(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' ||
      !/^[a-f0-9]{64}$/i.test(left) || !/^[a-f0-9]{64}$/i.test(right)) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
}

function buildSnapshotFilter(documentId, snapshot) {
  const clauses = [{ _id: documentId }];
  for (const [field, state] of Object.entries(snapshot)) {
    clauses.push(state.present
      ? { [field]: { $exists: true, $eq: state.value } }
      : { [field]: { $exists: false } });
  }
  return { $and: clauses };
}

async function revalidateOperations(operations) {
  for (const operation of operations) {
    const current = await operation.model.collection.findOne(
      buildSnapshotFilter(operation.documentId, operation.snapshot),
      { projection: { _id: 1 } }
    );
    if (!current) {
      throw safeMigrationError(
        `Preview is stale for ${operation.collection}/${String(operation.documentId)}; no migration writes were started.`
      );
    }
  }
}

async function writeOperations(operations, report = message => console.log(message)) {
  let completed = 0;
  for (let index = 0; index < operations.length; index += 1) {
    const operation = operations[index];
    if (mongoose.connection.name !== DATABASE_NAME) {
      throw safeMigrationError(
        `Migration stopped: connected database is not ${DATABASE_NAME}; ${completed}/${operations.length} operation(s) completed.`
      );
    }
    let result;
    try {
      const set = { ...operation.set, updatedAt: new Date() };
      const update = { $set: set };
      if (operation.unset.length) {
        update.$unset = Object.fromEntries(operation.unset.map(field => [field, 1]));
      }
      result = await operation.model.collection.updateOne(
        buildSnapshotFilter(operation.documentId, operation.snapshot),
        update
      );
    } catch {
      const failedId = `${operation.collection}/${String(operation.documentId)}`;
      throw safeMigrationError(
        `Migration stopped: completed ${completed}/${operations.length}; failed or unconfirmed ${failedId}; ` +
        `${operations.length - index - 1} later operation(s) were not attempted. Earlier updates remain applied; ` +
        'run a fresh dry-run to replan remaining operations.'
      );
    }
    if (!result || result.matchedCount !== 1) {
      const failedId = `${operation.collection}/${String(operation.documentId)}`;
      throw safeMigrationError(
        `Migration stopped: completed ${completed}/${operations.length}; stale or unmatched ${failedId}; ` +
        `${operations.length - index - 1} later operation(s) were not attempted. Earlier updates remain applied; ` +
        'run a fresh dry-run to replan remaining operations.'
      );
    }
    completed += 1;
    report(`Completed migration operation ${completed}/${operations.length}: ${operation.collection}/${String(operation.documentId)}`);
  }
  return completed;
}

async function authorizedApplyOperations({
  confirmedDatabase,
  confirmedPreview,
  typedConfirmation,
  planSecret,
  plan,
  previewToken
}) {
  if (confirmedDatabase !== DATABASE_NAME ||
      typeof confirmedPreview !== 'string' ||
      !tokensMatch(confirmedPreview, previewToken)) {
    throw safeMigrationError('Apply database target or preview token is not authorized.');
  }
  if (mongoose.connection.name !== DATABASE_NAME) {
    throw safeMigrationError(`Connected database must be exactly ${DATABASE_NAME}; no writes were started.`);
  }
  if (!planSecret || Buffer.byteLength(planSecret, 'utf8') < 32) {
    throw safeMigrationError('MIGRATION_PLAN_SECRET must contain at least 32 bytes.');
  }
  const expectedConfirmation = `APPLY ${plan.operations.length} CHANGES TO ${DATABASE_NAME}`;
  if (typedConfirmation !== expectedConfirmation) {
    throw safeMigrationError('Apply confirmation did not match; no writes were started.');
  }
  if (!tokensMatch(confirmedPreview, createPreviewToken(plan, planSecret))) {
    throw safeMigrationError('Preview token does not match the current plan; no writes were started.');
  }
  const currentPlan = await buildPlan();
  if (!tokensMatch(createPreviewToken(currentPlan, planSecret), confirmedPreview)) {
    throw safeMigrationError('Database state changed after the preview; no migration writes were started.');
  }
  await revalidateOperations(currentPlan.operations);
  return writeOperations(currentPlan.operations);
}
function parseArguments(args) {
  const options = { apply: false, confirmedDatabase: null, confirmedPreview: null };
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '--apply') {
      options.apply = true;
    } else if (args[index] === '--confirm-db' && args[index + 1]) {
      options.confirmedDatabase = args[index + 1];
      index += 1;
    } else if (args[index] === '--confirm-preview' && args[index + 1]) {
      options.confirmedPreview = args[index + 1];
      index += 1;
    } else {
      throw safeMigrationError('Unknown or incomplete migration argument; pass database targets only as the documented name.');
    }
  }
  if (options.apply && (options.confirmedDatabase !== DATABASE_NAME || !options.confirmedPreview)) {
    throw safeMigrationError(`Apply requires --apply --confirm-db ${DATABASE_NAME} --confirm-preview <token>.`);
  }
  if (options.apply && !/^[a-f0-9]{64}$/i.test(options.confirmedPreview)) {
    throw safeMigrationError('--confirm-preview must be the 64-character token printed by the dry-run.');
  }
  if (!options.apply && (options.confirmedDatabase || options.confirmedPreview)) {
    throw safeMigrationError('--confirm-db and --confirm-preview are only valid together with --apply.');
  }
  return options;
}

async function confirmApply(operationCount) {
  if (!process.stdin.isTTY) {
    throw safeMigrationError('Apply requires an interactive terminal to confirm the displayed preview.');
  }
  const confirmation = `APPLY ${operationCount} CHANGES TO ${DATABASE_NAME}`;
  const terminal = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await terminal.question(`Type "${confirmation}" to continue: `);
    if (answer !== confirmation) {
      throw safeMigrationError('Apply confirmation did not match; no writes were started.');
    }
    return confirmation;
  } finally {
    terminal.close();
  }
}

function safeErrorMessage(error) {
  if (error && error.safeMigrationMessage) return error.message;
  const name = error && error.name ? String(error.name) : 'Error';
  const code = error && (typeof error.code === 'string' || typeof error.code === 'number')
    ? ` (${error.code})`
    : '';
  return `${name}${code}; sensitive details were suppressed.`;
}

async function main(args = process.argv.slice(2)) {
  const options = parseArguments(args);
  const uri = process.env.MONGODB_URI;
  const planSecret = process.env.MIGRATION_PLAN_SECRET;
  if (!uri) {
    throw safeMigrationError('MONGODB_URI is required; no fallback database is permitted for this migration.');
  }
  if (!planSecret || Buffer.byteLength(planSecret, 'utf8') < 32) {
    throw safeMigrationError('MIGRATION_PLAN_SECRET must contain at least 32 bytes and must not be printed or committed.');
  }

  await mongoose.connect(uri, { autoIndex: false, autoCreate: false });
  if (mongoose.connection.name !== DATABASE_NAME) {
    throw safeMigrationError(`Connected database must be exactly ${DATABASE_NAME}; migration stopped.`);
  }

  const plan = await buildPlan();
  const previewToken = createPreviewToken(plan, planSecret);
  const output = {
    mode: options.apply ? 'apply-preview' : 'dry-run',
    database: mongoose.connection.name,
    changes: printableRows(plan.rows),
    summary: groupedSummary(plan.rows),
    applyOperations: plan.operations.length,
    previewToken
  };
  console.log(JSON.stringify(output, null, 2));

  if (!options.apply || plan.operations.length === 0) return;
  const confirmation = await confirmApply(plan.operations.length);
  const completed = await authorizedApplyOperations({
    confirmedDatabase: options.confirmedDatabase,
    confirmedPreview: options.confirmedPreview,
    typedConfirmation: confirmation,
    planSecret,
    plan,
    previewToken
  });
  console.log(`Applied ${completed}/${plan.operations.length} validated operation(s) to ${DATABASE_NAME}.`);
}

if (require.main === module) {
  require('dotenv').config();
  main()
    .catch(error => {
      console.error(`Phase 1 migration failed: ${safeErrorMessage(error)}`);
      process.exitCode = 1;
    })
    .finally(async () => {
      if (mongoose.connection.readyState !== 0) {
        await mongoose.disconnect();
      }
    });
}

module.exports = {
  buildPlan,
  buildSnapshotFilter,
  groupedSummary,
  parseArguments,
  parseDocumentedDate,
  createPreviewToken,
  printableRows
};
