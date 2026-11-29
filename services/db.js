const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const mongoose = require('mongoose');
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
  return `LC-CLAIM-${Math.floor(1000 + Math.random() * 9000)}`;
}

function normalizeAnswer(text) {
  if (!text) return '';
  return String(text).toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

function challengeSalt() {
  return crypto.randomBytes(16).toString('hex');
}

function hashChallengeAnswer(answer, salt) {
  return crypto.createHash('sha256').update(`${normalizeAnswer(answer)}:${salt}`).digest('hex');
}

async function seedCollection(Model, records) {
  if (await Model.exists({})) return;
  if (records.length === 0) return;
  await Model.insertMany(records.map(({ id, ...record }) => ({ ...record, _id: String(id) })));
}

async function connect() {
  const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/lostconnect';
  await mongoose.connect(uri);

  const seed = JSON.parse(fs.readFileSync(seedPath, 'utf8'));
  await Promise.all([
    seedCollection(User, seed.users || []),
    seedCollection(FoundItem, (seed.foundItems || []).map(item => ({
      ...item,
      foundAt: item.createdAt ? new Date(item.createdAt) : undefined,
      createdAt: item.createdAt ? new Date(item.createdAt) : undefined
    }))),
    seedCollection(LostItem, (seed.lostItems || []).map(item => ({
      ...item,
      lostAt: item.lostDateTime && !Number.isNaN(Date.parse(item.lostDateTime))
        ? new Date(item.lostDateTime)
        : undefined
    }))),
    seedCollection(Challenge, (seed.challenges || []).map(challenge => {
      const answer = challenge.answerNormalized || '';
      const salt = challengeSalt();
      return {
        ...challenge,
        answerNormalized: undefined,
        answerSalt: salt,
        answerHash: hashChallengeAnswer(answer, salt)
      };
    })),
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
  const saved = await new Model({ ...record, _id: idFor(prefix) }).save();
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
  normalizeAnswer,
  hashChallengeAnswer,

  getUserByEmail: async email => serialize(await User.findOne({ email: email.toLowerCase().trim() }).lean()),
  getUserByStudentId: async id => serialize(await User.findOne({ studentId: String(id) }).lean()),
  createUser: user => createRecord(User, 'usr', { ...user, email: user.email.toLowerCase().trim() }),

  getFoundItems: async ({ search, category, location, status, page = 1, limit = 24 } = {}) => {
    const filter = {};
    if (category && category !== 'all') filter.category = category.toLowerCase();
    if (location && location !== 'all') filter.location = { $regex: location, $options: 'i' };
    if (status && status !== 'all') filter.status = status;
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
  createChallenge: challenge => {
    const { answer, ...fields } = challenge;
    const salt = challengeSalt();
    return createRecord(Challenge, 'chal', {
      ...fields,
      answerSalt: salt,
      answerHash: hashChallengeAnswer(answer, salt)
    });
  },

  getAllClaims: async (filter = {}) => (await Claim.find(filter).sort({ createdAt: -1 }).lean()).map(serialize),
  getClaimById: async id => {
    const key = String(id);
    return serialize(await Claim.findOne({ $or: [{ _id: key }, { claimCode: key }] }).lean());
  },
  getClaimsByStudentId: async studentId =>
    (await Claim.find({ studentId: String(studentId) }).sort({ createdAt: -1 }).lean()).map(serialize),
  searchClaims: async query => {
    const q = String(query).trim();
    const claims = await Claim.find({
      $or: [
        { claimCode: { $regex: q, $options: 'i' } },
        { studentId: q },
        { qrPayload: { $regex: q, $options: 'i' } },
        { foundItemId: q }
      ]
    }).sort({ createdAt: -1 }).lean();
    if (claims.length === 0) return [];
    const foundIds = [...new Set(claims.map(claim => String(claim.foundItemId)))];
    const foundItems = await FoundItem.find({ _id: { $in: foundIds } }).lean();
    const foundById = new Map(foundItems.map(item => [String(item._id), serialize(item)]));
    return claims.map(claim => ({ claim: serialize(claim), item: foundById.get(String(claim.foundItemId)) || null }));
  },
  createClaim: async claim => {
    const code = claim.claimCode || claimCode();
    return createRecord(Claim, 'claim', {
      ...claim,
      claimCode: code,
      status: claim.status || 'pending_verification',
      qrPayload: claim.qrPayload || `LOSTCONNECT:${code}:${claim.studentId}:${claim.foundItemId}`
    });
  },
  updateClaimStatus: (id, status) => updateStatus(Claim, id, status, { claimCode: true }, assertClaimTransition),
  updateClaimHandover: async (claimId, officerNotes, officerBadge) => {
    const key = String(claimId);
    const claim = await Claim.findOne({ $or: [{ _id: key }, { claimCode: key }] }).lean();
    if (!claim) return null;
    assertClaimTransition(claim.status, 'handed_over');
    const foundItem = await FoundItem.findOne({ _id: String(claim.foundItemId) }).lean();
    if (foundItem && foundItem.status !== 'returned') {
      assertFoundItemTransition(foundItem.status, 'returned');
    }

    const handedOverAt = new Date();
    await Claim.updateOne(
      { $or: [{ _id: key }, { claimCode: key }], status: claim.status },
      { $set: { status: 'handed_over', handedOverAt, officerNotes, officerBadge: officerBadge || 'SEC-ROOM104' } },
      { runValidators: true }
    );
    await FoundItem.updateOne(
      { _id: String(claim.foundItemId), status: { $ne: 'returned' } },
      { $set: { status: 'returned' } },
      { runValidators: true }
    );
    await audit({
      entityType: 'custody',
      entityId: String(claim._id),
      action: 'claim_handed_over',
      before: { claimStatus: claim.status, foundItemId: claim.foundItemId },
      after: { claimStatus: 'handed_over', foundItemStatus: 'returned', handedOverAt },
      metadata: { officerNotes, officerBadge: officerBadge || 'SEC-ROOM104' }
    });
    return serialize(await Claim.findById(claim._id).lean());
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
