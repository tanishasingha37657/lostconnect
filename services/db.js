const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const mongoose = require('mongoose');
const {
  createChallengeHash,
  normalizeAnswer,
  verifyChallengeAnswer,
  verifyChallengeAnswers
} = require('./challengeAnswers');
const {
  User,
  FoundItem,
  LostItem,
  Challenge,
  Claim,
  Match,
  Notification,
  AuditLog
} = require('./models');
const { createClaimPass } = require('./claimPass');
const {
  assertFoundItemTransition,
  assertLostItemTransition,
  assertClaimTransition
} = require('./stateTransitions');

const seedPath = path.join(__dirname, '..', 'data', 'seed.json');

function serialize(record) {
  if (!record) return null;
  const { _id, __v, ...fields } = record;
  return { ...fields, id: String(_id) };
}

function idFor(prefix) {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function claimCode() {
  return `LC-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
}

async function seedCollection(Model, records, transform = record => record) {
  if (await Model.exists({})) return;
  if (records.length === 0) return;
  const documents = await Promise.all(records.map(async input => {
    const { id, ...record } = input;
    return { ...(await transform(record)), _id: String(id) };
  }));
  await Model.insertMany(documents);
}

function resolveMongoUri(environment = process.env) {
  if (environment.NODE_ENV === 'test') {
    if (!environment.TEST_MONGODB_URI) {
      throw new Error('TEST_MONGODB_URI is required when NODE_ENV=test');
    }
    return environment.TEST_MONGODB_URI;
  }
  if (!environment.MONGODB_URI) {
    throw new Error('MONGODB_URI is required; no default database is selected.');
  }
  return environment.MONGODB_URI;
}

function shouldSeedFixtures(environmentName, connectedDatabaseName) {
  if (environmentName === 'development') return connectedDatabaseName === 'lostconnect_dev';
  if (environmentName === 'test') return connectedDatabaseName === 'lostconnect_test';
  return false;
}

async function connect() {
  const isTest = process.env.NODE_ENV === 'test';
  const uri = resolveMongoUri();
  if (isTest) {
    await mongoose.connect(uri, { dbName: 'lostconnect_test' });
  } else {
    await mongoose.connect(uri);
  }
  if (isTest && mongoose.connection.name !== 'lostconnect_test') {
    await mongoose.disconnect();
    throw new Error('NODE_ENV=test requires a database named lostconnect_test');
  }
  const canSeedFixtures = shouldSeedFixtures(process.env.NODE_ENV, mongoose.connection.name);
  if (!canSeedFixtures) return;

  const seed = JSON.parse(fs.readFileSync(seedPath, 'utf8'));
  await Promise.all([
    seedCollection(User, seed.users || []),
    seedCollection(FoundItem, (seed.foundItems || []).map(item => ({
      ...item,
      createdAt: item.createdAt ? new Date(item.createdAt) : undefined
    }))),
    seedCollection(LostItem, (seed.lostItems || []).map(item => ({
      ...item,
      lostAt: item.lostDateTime && !Number.isNaN(Date.parse(item.lostDateTime))
        ? new Date(item.lostDateTime)
        : undefined
    }))),
    seedCollection(Challenge, seed.challenges || [], async challenge => {
      const questions = [];
      for (const question of challenge.questions) {
        questions.push({
          prompt: question.prompt,
          ...(await createChallengeHash(question.answer))
        });
      }
      return { foundItemId: challenge.foundItemId, questions };
    }),
    seedCollection(Claim, seed.claims || [])
  ]);
}

async function findItem(Model, id, fields = {}) {
  const key = String(id);
  const record = await Model.findOne({
    $or: [{ _id: key }, ...(fields.itemCode ? [{ itemCode: key }] : [])]
  }).lean();
  return serialize(record);
}

async function updateStatus(Model, id, status, fields = {}, transitionAssert) {
  const key = String(id);
  const existing = await Model.findOne({
    $or: [{ _id: key }, ...(fields.itemCode ? [{ itemCode: key }] : [])]
  }).lean();
  if (!existing) return null;
  transitionAssert(existing.status, status);
  const record = await Model.findOneAndUpdate(
    { $or: [{ _id: key }, ...(fields.itemCode ? [{ itemCode: key }] : [])], status: existing.status },
    { $set: { status } },
    { new: true, runValidators: true }
  ).lean();
  return serialize(record);
}

async function createRecord(Model, prefix, record) {
  const saved = await new Model({ ...record, _id: record._id || idFor(prefix) }).save();
  return serialize(saved.toObject());
}

async function audit({ entityType, entityId, action, actorUserId, actorRole, before, after, metadata }) {
  await AuditLog.create({
    _id: idFor('audit'),
    entityType,
    entityId: String(entityId),
    action,
    actorUserId,
    actorRole,
    before,
    after,
    metadata,
    occurredAt: new Date()
  });
}

module.exports = {
  connect,
  mongoose,
  resolveMongoUri,
  shouldSeedFixtures,
  normalizeAnswer,
  verifyChallengeAnswer,
  verifyChallengeAnswers,

  getUserByEmail: async email => serialize(await User.findOne({ email: email.toLowerCase().trim() }).lean()),
  getUserByStudentId: async id => serialize(await User.findOne({ studentId: String(id) }).lean()),
  createUser: user => createRecord(User, 'usr', { ...user, email: user.email.toLowerCase().trim() }),

  getFoundItems: async ({ search, category, location, status, publicOnly = false, page = 1, limit = 24 } = {}) => {
    const filter = {};
    if (category && category !== 'all') filter.category = category.toLowerCase();
    if (location && location !== 'all') {
      filter.location = { $regex: location.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
    }
    if (publicOnly) filter.status = { $in: ['in_custody', 'at_reception'] };
    if (status && status !== 'all') {
      if (publicOnly && !['in_custody', 'at_reception'].includes(status)) {
        return { items: [], total: 0, page: 1, limit: 24, locations: [] };
      }
      filter.status = status;
    }
    if (search && search.trim()) filter.$text = { $search: search.trim() };

    const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
    const safeLimit = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 24));
    const [items, total, locationRows] = await Promise.all([
      FoundItem.find(filter).sort({ foundAt: -1, createdAt: -1 }).skip((safePage - 1) * safeLimit).limit(safeLimit).lean(),
      FoundItem.countDocuments(filter),
      FoundItem.distinct('location')
    ]);
    return {
      items: items.map(serialize),
      total,
      page: safePage,
      limit: safeLimit,
      locations: locationRows.filter(Boolean).sort()
    };
  },
  getAllFoundItems: async (filter = {}) => (await FoundItem.find(filter).sort({ foundAt: -1, createdAt: -1 }).lean()).map(serialize),
  getFoundItemsByFinderId: async finderUserId =>
    (await FoundItem.find({ finderUserId: String(finderUserId) })
      .sort({ foundAt: -1, createdAt: -1 })
      .lean()).map(serialize),
  getFoundItemById: id => findItem(FoundItem, id, { itemCode: true }),
  createFoundItem: item => createRecord(FoundItem, 'found', {
    ...item,
    itemCode: item.itemCode || `LC-${Math.floor(1000 + Math.random() * 9000)}`,
    status: item.status || 'pending_review',
    foundAt: item.foundAt ? new Date(item.foundAt) : new Date()
  }),
  updateFoundItem: async (id, fields) => {
    const key = String(id);
    const item = await FoundItem.findOneAndUpdate(
      { $or: [{ _id: key }, { itemCode: key }] },
      { $set: fields },
      { new: true, runValidators: true }
    ).lean();
    return serialize(item);
  },
  deleteFoundItem: async id => {
    const key = String(id);
    const item = await FoundItem.findOneAndDelete({ $or: [{ _id: key }, { itemCode: key }] }).lean();
    if (!item) return null;
    await Promise.all([
      Challenge.deleteMany({ foundItemId: String(item._id) }),
      Claim.deleteMany({ foundItemId: String(item._id) }),
      Match.deleteMany({ foundItemId: String(item._id) })
    ]);
    return serialize(item);
  },
  updateFoundItemStatus: (id, status) =>
    updateStatus(FoundItem, id, status, { itemCode: true }, assertFoundItemTransition),

  getAllLostItems: async (filter = {}) => (await LostItem.find(filter).sort({ lostAt: -1, createdAt: -1 }).lean()).map(serialize),
  getLostItemById: id => findItem(LostItem, id),
  getLostItemsByStudentId: async studentId =>
    (await LostItem.find({ studentId: String(studentId) }).sort({ lostAt: -1, createdAt: -1 }).lean()).map(serialize),
  getLostItemsByUserId: async userId =>
    (await LostItem.find({ userId: String(userId) }).sort({ lostAt: -1, createdAt: -1 }).lean()).map(serialize),
  getLostItemsPage: async ({ studentId, status, page = 1, limit = 24 } = {}) => {
    const filter = {};
    if (studentId) filter.studentId = String(studentId);
    if (status) filter.status = status;
    const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
    const safeLimit = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 24));
    const [items, total] = await Promise.all([
      LostItem.find(filter).sort({ lostAt: -1, createdAt: -1 }).skip((safePage - 1) * safeLimit).limit(safeLimit).lean(),
      LostItem.countDocuments(filter)
    ]);
    return { items: items.map(serialize), total, page: safePage, limit: safeLimit };
  },
  createLostItem: item => createRecord(LostItem, 'lost', {
    ...item,
    status: item.status || 'active',
    lostAt: item.lostAt ? new Date(item.lostAt) : (item.lostDateTime && !Number.isNaN(Date.parse(item.lostDateTime)) ? new Date(item.lostDateTime) : new Date())
  }),
  updateLostItemStatus: (id, status) =>
    updateStatus(LostItem, id, status, {}, assertLostItemTransition),

  getChallengeByItemId: async foundItemId =>
    serialize(await Challenge.findOne({ foundItemId: String(foundItemId) }).lean()),
  createChallenge: async challenge => {
    const questions = [];
    for (const question of challenge.questions) {
      questions.push({
        prompt: question.prompt,
        ...(await createChallengeHash(question.answer))
      });
    }
    return createRecord(Challenge, 'chal', {
      foundItemId: challenge.foundItemId,
      questions
    });
  },

  getAllClaims: async (filter = {}) => (await Claim.find(filter).sort({ createdAt: -1 }).lean()).map(serialize),
  getClaimById: async id => {
    const key = String(id);
    return serialize(await Claim.findOne({ $or: [{ _id: key }, { claimCode: key }] }).lean());
  },
  getClaimsByStudentId: async studentId =>
    (await Claim.find({ studentId: String(studentId) }).sort({ createdAt: -1 }).lean()).map(serialize),
  getClaimsByUserId: async userId =>
    (await Claim.find({ userId: String(userId) }).sort({ createdAt: -1 }).lean()).map(serialize),
  searchClaims: async query => {
    const q = String(query).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').slice(0, 100);
    const claims = await Claim.find({
      $or: [
        { claimCode: { $regex: q, $options: 'i' } },
        { studentId: q },
        { qrPayload: { $regex: q, $options: 'i' } },
        { foundItemId: q }
      ]
    }).sort({ createdAt: -1 }).limit(50).lean();
    if (claims.length === 0) return [];
    const foundIds = [...new Set(claims.map(claim => String(claim.foundItemId)))];
    const foundItems = await FoundItem.find({ _id: { $in: foundIds } }).lean();
    const foundById = new Map(foundItems.map(item => [String(item._id), serialize(item)]));
    return claims.map(claim => ({ claim: serialize(claim), item: foundById.get(String(claim.foundItemId)) || null }));
  },
  createClaim: async claim => {
    const code = claim.claimCode || claimCode();
    const id = claim._id || idFor('claim');
    const passExpiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const qrPayload = createClaimPass({
      claimId: id,
      userId: claim.userId,
      foundItemId: claim.foundItemId,
      expiresAt: passExpiresAt
    });
    return createRecord(Claim, 'claim', {
      ...claim,
      _id: id,
      claimCode: code,
      status: claim.status || 'pending_verification',
      qrPayload,
      passExpiresAt,
      activeClaimKey: `${claim.userId}:${claim.foundItemId}`
    });
  },
  updateClaimStatus: async (id, status) => {
    const key = String(id);
    const existing = await Claim.findOne({ $or: [{ _id: key }, { claimCode: key }] }).lean();
    if (!existing) return null;
    assertClaimTransition(existing.status, status);
    const update = { $set: { status } };
    if (['rejected', 'handed_over', 'cancelled', 'expired'].includes(status)) {
      update.$unset = { activeClaimKey: 1 };
    }
    return serialize(await Claim.findOneAndUpdate(
      { $or: [{ _id: key }, { claimCode: key }], status: existing.status },
      update,
      { new: true, runValidators: true }
    ).lean());
  },
  updateClaimHandover: async (claimId, officerNotes, officerBadge, actor) => {
    const key = String(claimId);
    const handedOverAt = new Date();
    const topologyType = mongoose.connection.client?.topology?.description?.type;
    const executeHandover = async session => {
      const claim = await Claim.findOne({
        $or: [{ _id: key }, { claimCode: key }]
      }).session(session);
      if (!claim) return null;
      if (!['approved', 'pre_approved_by_challenge'].includes(claim.status) ||
          !claim.passVerifiedAt) {
        throw new Error('Claim must be approved and its signed pass verified before handover.');
      }
      assertClaimTransition(claim.status, 'handed_over');
      const foundItem = await FoundItem.findOne({ _id: String(claim.foundItemId) }).session(session);
      if (!foundItem || !['in_custody', 'at_reception', 'claimed'].includes(foundItem.status)) {
        throw new Error('Found item is not available for handover.');
      }
      assertFoundItemTransition(foundItem.status, 'returned');
      const updatedClaim = await Claim.findOneAndUpdate(
        {
          _id: String(claim._id),
          status: claim.status,
          passVerifiedAt: { $ne: null }
        },
        {
          $set: {
            status: 'handed_over',
            handedOverAt,
            officerNotes,
            officerBadge
          },
          $unset: { activeClaimKey: 1 }
        },
        { new: true, runValidators: true, session }
      );
      if (!updatedClaim) throw new Error('Claim changed before handover could be recorded.');
      const updatedItem = await FoundItem.findOneAndUpdate(
        { _id: String(foundItem._id), status: foundItem.status },
        { $set: { status: 'returned' } },
        { new: true, runValidators: true, session }
      );
      if (!updatedItem) throw new Error('Found item changed before handover could be recorded.');
      await AuditLog.create([{
        _id: idFor('audit'),
        entityType: 'custody',
        entityId: String(claim._id),
        action: 'claim_handed_over',
        actorUserId: String(actor.userId),
        actorRole: actor.role,
        before: {
          claimStatus: claim.status,
          foundItemStatus: foundItem.status
        },
        after: {
          claimStatus: 'handed_over',
          foundItemStatus: 'returned',
          handedOverAt
        },
        metadata: {
          officerNotes,
          officerBadge,
          physicalIdVerified: actor.physicalIdVerified === true
        },
        occurredAt: handedOverAt
      }], { session });
      return serialize(updatedClaim.toObject());
    };
    if (topologyType === 'Single') {
      const claim = await Claim.findOne({ $or: [{ _id: key }, { claimCode: key }] });
      if (!claim) return null;
      if (!['approved', 'pre_approved_by_challenge'].includes(claim.status) ||
          !claim.passVerifiedAt) {
        throw new Error('Claim must be approved and its signed pass verified before handover.');
      }
      assertClaimTransition(claim.status, 'handed_over');
      const foundItem = await FoundItem.findOne({ _id: String(claim.foundItemId) });
      if (!foundItem || !['in_custody', 'at_reception', 'claimed'].includes(foundItem.status)) {
        throw new Error('Found item is not available for handover.');
      }
      assertFoundItemTransition(foundItem.status, 'returned');
      const updatedClaim = await Claim.findOneAndUpdate(
        { _id: String(claim._id), status: claim.status, passVerifiedAt: { $ne: null } },
        {
          $set: { status: 'handed_over', handedOverAt, officerNotes, officerBadge },
          $unset: { activeClaimKey: 1 }
        },
        { new: true, runValidators: true }
      );
      if (!updatedClaim) throw new Error('Claim changed before handover could be recorded.');
      const updatedItem = await FoundItem.findOneAndUpdate(
        { _id: String(foundItem._id), status: foundItem.status },
        { $set: { status: 'returned' } },
        { new: true, runValidators: true }
      );
      if (!updatedItem) throw new Error('Found item changed before handover could be recorded.');
      await AuditLog.create({
        _id: idFor('audit'),
        entityType: 'custody',
        entityId: String(claim._id),
        action: 'claim_handed_over',
        actorUserId: String(actor.userId),
        actorRole: actor.role,
        before: { claimStatus: claim.status, foundItemStatus: foundItem.status },
        after: { claimStatus: 'handed_over', foundItemStatus: 'returned', handedOverAt },
        metadata: {
          officerNotes,
          officerBadge,
          physicalIdVerified: actor.physicalIdVerified === true
        },
        occurredAt: handedOverAt
      });
      return serialize(updatedClaim.toObject());
    }
    return mongoose.connection.transaction(async session => {
      return executeHandover(session);
    });
  },

  getSecurityStats: async () => {
    const [itemsInCustody, atReception, pendingClaims, reunited, activeLost] = await Promise.all([
      FoundItem.countDocuments({ status: 'in_custody' }),
      FoundItem.countDocuments({ status: 'at_reception' }),
      Claim.countDocuments({ status: 'pending_verification' }),
      FoundItem.countDocuments({ status: 'returned' }),
      LostItem.countDocuments({ status: 'active' })
    ]);
    return { itemsInCustody: itemsInCustody + atReception, pendingClaims, reunitedBelongings: reunited, activeLostReports: activeLost };
  },

  Match,
  Notification,
  AuditLog,
  audit
};
