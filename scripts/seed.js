const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const { createChallengeHash } = require('../services/challengeAnswers');
const { hashPassword, validPassword } = require('../services/auth');
const { User, FoundItem, LostItem, Challenge, Claim } = require('../services/models');

const seedPath = path.join(__dirname, '..', 'data', 'seed.json');

function seedError(message) {
  const error = new Error(message);
  error.safeSeedMessage = true;
  return error;
}

function parseSeedConfirmation(args) {
  if (args.length !== 2 || args[0] !== '--confirm-db' ||
      !['lostconnect_dev', 'lostconnect_test'].includes(args[1])) {
    throw seedError('Pass exactly --confirm-db lostconnect_dev or --confirm-db lostconnect_test.');
  }
  return args[1];
}

function databaseNameFromUri(uri) {
  let parsed;
  try {
    parsed = new URL(uri);
    return decodeURIComponent(parsed.pathname.replace(/^\/+/, '').split('/')[0] || '');
  } catch {
    throw seedError('The configured MongoDB URI is invalid or does not identify a database.');
  }
}

function resolveSeedConfiguration(args, environment = process.env) {
  const confirmedDatabase = parseSeedConfirmation(args);
  const expectedDatabase = environment.NODE_ENV === 'development'
    ? 'lostconnect_dev'
    : environment.NODE_ENV === 'test'
      ? 'lostconnect_test'
      : null;
  if (!expectedDatabase) {
    throw seedError('Set NODE_ENV to development or test; production and unknown environments are not permitted.');
  }
  if (confirmedDatabase !== expectedDatabase) {
    throw seedError(`The confirmation must name ${expectedDatabase} for NODE_ENV=${environment.NODE_ENV}.`);
  }

  const uriVariable = environment.NODE_ENV === 'test' ? 'TEST_MONGODB_URI' : 'MONGODB_URI';
  const uri = environment[uriVariable];
  if (!uri) throw seedError(`${uriVariable} is required for the selected seed target.`);
  if (databaseNameFromUri(uri) !== expectedDatabase) {
    throw seedError(`${uriVariable} must target exactly ${expectedDatabase}.`);
  }
  return { uri, databaseName: expectedDatabase };
}

async function seedCollection(Model, records, transform = record => record) {
  let inserted = 0;
  for (const input of records) {
    const { id, ...record } = input;
    const existing = await Model.findOne({ $or: [{ _id: String(id) }, ...(record.email ? [{ email: record.email }] : [])] }).lean();
    if (!existing) {
      await new Model({ ...(await transform(record)), _id: String(id) }).save();
      inserted += 1;
    }
  }
  return inserted;
}

async function main(
  args = process.argv.slice(2),
  environment = process.env,
  connectDatabase = (uri, options) => mongoose.connect(uri, options)
) {
  const configuration = resolveSeedConfiguration(args, environment);
  const seed = JSON.parse(fs.readFileSync(seedPath, 'utf8'));

  const adminEmail = environment.ADMIN_EMAIL;
  const adminPassword = environment.ADMIN_PASSWORD;
  let adminPasswordHash;
  if (adminEmail || adminPassword) {
    if (!adminEmail) throw seedError('ADMIN_EMAIL is required when ADMIN_PASSWORD is set.');
    if (!adminPassword || !adminPassword.trim()) {
      throw seedError('ADMIN_PASSWORD is required and must not be blank when ADMIN_EMAIL is set.');
    }
    if (!validPassword(adminPassword)) {
      throw seedError('ADMIN_PASSWORD must meet the 12-character, 72-byte, mixed-case, and numeric password policy.');
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(adminEmail).trim())) {
      throw seedError('ADMIN_EMAIL must be a valid email address.');
    }
    adminPasswordHash = await hashPassword(adminPassword);
  }
  for (const challenge of seed.challenges || []) {
    if (typeof challenge.answerNormalized !== 'string' ||
        !challenge.answerNormalized.trim()) {
      throw seedError('Seed challenge answers must be non-empty strings.');
    }
  }

  await connectDatabase(configuration.uri, {
    dbName: configuration.databaseName,
    autoIndex: false,
    autoCreate: false
  });
  if (mongoose.connection.name !== configuration.databaseName) {
    await mongoose.disconnect();
    throw seedError('Connected database did not match the confirmed seed target.');
  }

  let testSeeded = 0;

  testSeeded += await seedCollection(User, seed.users || [], record => ({
    ...record,
    email: String(record.email).toLowerCase().trim()
  }));

  testSeeded += await seedCollection(
    FoundItem,
    seed.foundItems || []
  );
  testSeeded += await seedCollection(
    LostItem,
    (seed.lostItems || []).map(item => ({
      ...item,
      lostAt: item.lostDateTime && !Number.isNaN(Date.parse(item.lostDateTime))
        ? new Date(item.lostDateTime)
          : undefined
    }))
  );
  testSeeded += await seedCollection(
    Challenge,
    seed.challenges || [],
    async challenge => {
      const questions = [];
      for (const question of challenge.questions) {
        questions.push({
          prompt: question.prompt,
          ...(await createChallengeHash(question.answer))
        });
      }
      return { foundItemId: challenge.foundItemId, questions };
    }
  );
  testSeeded += await seedCollection(
    Claim,
    seed.claims || []
  );

  let adminResult = 'skipped';
  if (adminEmail) {
    if (!adminPassword) throw seedError('ADMIN_PASSWORD is required when ADMIN_EMAIL is set.');
    const normalizedEmail = adminEmail.toLowerCase().trim();
    const existing = await User.findOne({ email: normalizedEmail }).lean();
    if (!existing) {
      await User.create({
        _id: `usr_admin_${Date.now()}`,
        name: environment.ADMIN_NAME || 'LostConnect Admin',
        email: normalizedEmail,
        passwordHash: adminPasswordHash,
        role: 'admin',
        emailVerified: true
      });
      adminResult = 'created';
    } else if (existing.role !== 'admin') {
      await User.updateOne({ _id: existing._id }, {
        $set: {
          role: 'admin',
          emailVerified: true,
          passwordHash: adminPasswordHash
        }
      });
      adminResult = 'promoted';
    } else {
      adminResult = 'unchanged';
    }
  }

  console.log(`Seed complete: test records inserted=${testSeeded}; admin=${adminResult}`);
  await mongoose.disconnect();
}

function safeSeedErrorMessage(error) {
  if (error && error.safeSeedMessage) return error.message;
  const name = error && error.name ? String(error.name) : 'Error';
  const code = error && (typeof error.code === 'string' || typeof error.code === 'number')
    ? ` (${error.code})`
    : '';
  return `Seed failed: ${name}${code}; sensitive details were suppressed.`;
}

if (require.main === module) {
  require('dotenv').config();
  main().catch(async error => {
    console.error(safeSeedErrorMessage(error));
    await mongoose.disconnect().catch(() => {});
    process.exitCode = 1;
  });
}

module.exports = {
  main,
  parseSeedConfirmation,
  resolveSeedConfiguration
};
