require('dotenv').config();

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const { User, FoundItem, LostItem, Challenge, Claim } = require('../services/models');

const seedPath = path.join(__dirname, '..', 'data', 'seed.json');

function passwordHash(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${hash}`;
}

function challengeHash(answer) {
  const normalized = String(answer).toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const salt = crypto.randomBytes(16).toString('hex');
  return {
    answerSalt: salt,
    answerHash: crypto.createHash('sha256').update(`${normalized}:${salt}`).digest('hex')
  };
}

async function seedCollection(Model, records, transform = record => record) {
  let inserted = 0;
  for (const input of records) {
    const { id, ...record } = input;
    const existing = await Model.findOne({ $or: [{ _id: String(id) }, ...(record.email ? [{ email: record.email }] : [])] }).lean();
    if (!existing) {
      await new Model({ ...transform(record), _id: String(id) }).save();
      inserted += 1;
    }
  }
  return inserted;
}

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is required');
  await mongoose.connect(uri);

  const seed = JSON.parse(fs.readFileSync(seedPath, 'utf8'));
  const environment = process.env.NODE_ENV || 'development';
  let testSeeded = 0;

  if (environment !== 'production') {
    testSeeded += await seedCollection(User, seed.users || [], record => ({
      ...record,
      email: String(record.email).toLowerCase().trim()
    }));
  }

  testSeeded += await seedCollection(
    FoundItem,
    environment === 'production' ? [] : (seed.foundItems || []).map(item => ({
      ...item,
      foundAt: item.createdAt ? new Date(item.createdAt) : new Date()
    }))
  );
  testSeeded += await seedCollection(
    LostItem,
    environment === 'production' ? [] : (seed.lostItems || []).map(item => ({
      ...item,
      lostAt: item.lostDateTime && !Number.isNaN(Date.parse(item.lostDateTime))
        ? new Date(item.lostDateTime)
          : (item.createdAt ? new Date(item.createdAt) : new Date())
    }))
  );
  testSeeded += await seedCollection(
    Challenge,
    environment === 'production' ? [] : (seed.challenges || []).map(challenge => {
      const hashed = challengeHash(challenge.answerNormalized || '');
      return { ...challenge, answerNormalized: undefined, ...hashed };
    })
  );
  testSeeded += await seedCollection(
    Claim,
    environment === 'production' ? [] : (seed.claims || [])
  );

  let adminResult = 'skipped';
  const adminEmail = process.env.ADMIN_EMAIL;
  const adminPassword = process.env.ADMIN_PASSWORD;
  if (adminEmail) {
    if (!adminPassword) throw new Error('ADMIN_PASSWORD is required when ADMIN_EMAIL is set');
    const normalizedEmail = adminEmail.toLowerCase().trim();
    const existing = await User.findOne({ email: normalizedEmail }).lean();
    if (!existing) {
      await User.create({
        _id: `usr_admin_${Date.now()}`,
        name: process.env.ADMIN_NAME || 'LostConnect Admin',
        email: normalizedEmail,
        passwordHash: passwordHash(adminPassword),
        role: 'admin',
        emailVerified: true
      });
      adminResult = 'created';
    } else if (existing.role !== 'admin') {
      await User.updateOne({ _id: existing._id }, { $set: { role: 'admin', emailVerified: true } });
      adminResult = 'promoted';
    } else {
      adminResult = 'unchanged';
    }
  }

  console.log(`Seed complete: test records inserted=${testSeeded}; admin=${adminResult}`);
  await mongoose.disconnect();
}

main().catch(async error => {
  console.error(`Seed failed: ${error.message}`);
  await mongoose.disconnect().catch(() => {});
  process.exitCode = 1;
});
