const mongoose = require('mongoose');

const options = {
  strict: true,
  versionKey: false,
  timestamps: true,
  minimize: false
};

function createSchema(fields) {
  return new mongoose.Schema({ _id: String, ...fields }, options);
}

const emailValidator = {
  validator: value => !value || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value),
  message: 'Invalid email address'
};

const User = mongoose.model('User', createSchema({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true, validate: emailValidator },
  passwordHash: { type: String, select: false },
  studentId: { type: String, trim: true, index: true },
  role: { type: String, enum: ['student', 'security', 'admin'], required: true, default: 'student', index: true },
  isActive: { type: Boolean, default: true, index: true },
  department: { type: String, trim: true, maxlength: 120 },
  badgeId: { type: String, trim: true },
  emailVerified: { type: Boolean, default: false },
  emailVerificationTokenHash: { type: String, select: false },
  emailVerificationExpiresAt: { type: Date, select: false },
  passwordResetTokenHash: { type: String, select: false },
  passwordResetExpiresAt: { type: Date, select: false },
  failedLoginAttempts: { type: Number, default: 0, min: 0 },
  lockedUntil: Date,
  lastLoginAt: Date
}), 'users');

const FoundItem = mongoose.model('FoundItem', createSchema({
  itemCode: { type: String, trim: true, unique: true, sparse: true, index: true },
  title: { type: String, required: true, trim: true, maxlength: 160, index: true },
  category: { type: String, required: true, trim: true, lowercase: true, index: true },
  location: { type: String, required: true, trim: true, maxlength: 240, index: true },
  custodyLocation: { type: String, trim: true, maxlength: 240 },
  status: {
    type: String,
    enum: ['pending_review', 'in_custody', 'at_reception', 'claimed', 'returned', 'expired', 'disposed'],
    required: true,
    default: 'pending_review',
    index: true
  },
  finderUserId: { type: String, index: true },
  description: { type: String, trim: true, maxlength: 3000 },
  rawDescriptionOriginal: { type: String, select: false, maxlength: 3000 },
  finderContact: { type: mongoose.Schema.Types.Mixed, select: false },
  photoUrl: { type: String, trim: true, maxlength: 1000 },
  redactedPiiCount: { type: Number, default: 0, min: 0 },
  sanitized: { type: Boolean, default: false },
  foundAt: { type: Date, index: true },
  date: { type: String, trim: true, maxlength: 100 }
}), 'foundItems');
FoundItem.schema.index({ title: 'text', description: 'text', location: 'text' });

const LostItem = mongoose.model('LostItem', createSchema({
  title: { type: String, required: true, trim: true, maxlength: 160, index: true },
  category: { type: String, required: true, trim: true, lowercase: true, index: true },
  approxLocation: { type: String, required: true, trim: true, maxlength: 240, index: true },
  lostAt: { type: Date, index: true },
  lostDateTime: { type: mongoose.Schema.Types.Mixed },
  userId: { type: String, index: true },
  contactEmail: { type: String, trim: true, lowercase: true, validate: emailValidator },
  studentId: { type: String, trim: true, index: true },
  description: { type: String, trim: true, maxlength: 3000 },
  status: { type: String, enum: ['active', 'resolved', 'cancelled', 'expired'], required: true, default: 'active', index: true },
  photoUrl: { type: String, trim: true, maxlength: 1000 }
}), 'lostItems');
LostItem.schema.index({ title: 'text', description: 'text', approxLocation: 'text' });

const challengeQuestionSchema = new mongoose.Schema({
  prompt: { type: String, required: true, trim: true, maxlength: 500 },
  answerHash: { type: String, required: true, trim: true },
  answerSalt: { type: String, required: true, trim: true },
  answerHashAlgorithm: { type: String, enum: ['sha256-v1', 'scrypt-v1'], required: true }
}, { _id: false, strict: true });

const Challenge = mongoose.model('Challenge', createSchema({
  foundItemId: { type: String, required: true, index: true },
  questions: {
    type: [challengeQuestionSchema],
    required: true,
    validate: value => value.length === 3
  },
  prompt: { type: String, trim: true, maxlength: 500 },
  answerHash: { type: String, trim: true },
  answerSalt: { type: String, trim: true },
  answerHashAlgorithm: { type: String, enum: ['sha256-v1', 'scrypt-v1'] },
  answerNormalized: { type: String, trim: true },
  attemptsLimit: { type: Number, default: 5, min: 1, max: 20 },
  lockoutUntil: Date
}), 'challenges');

const Claim = mongoose.model('Claim', createSchema({
  foundItemId: { type: String, required: true, index: true },
  lostItemId: { type: String, index: true },
  userId: { type: String, index: true },
  foundItemTitle: { type: String, required: true, trim: true, maxlength: 160 },
  custodyLocation: { type: String, trim: true, maxlength: 240 },
  claimantName: { type: String, required: true, trim: true, maxlength: 120 },
  studentId: { type: String, trim: true, index: true },
  phone: { type: String, trim: true, maxlength: 30 },
  proofDetails: { type: String, trim: true, maxlength: 3000 },
  claimCode: { type: String, required: true, unique: true, index: true },
  qrPayload: { type: String, trim: true, maxlength: 1000 },
  passExpiresAt: Date,
  passVerifiedAt: Date,
  passVerifiedBy: String,
  activeClaimKey: { type: String, unique: true, sparse: true, index: true },
  status: {
    type: String,
    enum: ['pending_verification', 'pre_approved_by_challenge', 'approved', 'rejected', 'handed_over', 'cancelled', 'expired'],
    required: true,
    default: 'pending_verification',
    index: true
  },
  challengePassed: { type: Boolean, default: false },
  attempts: { type: Number, default: 0, min: 0 },
  handedOverAt: Date,
  officerNotes: { type: String, maxlength: 2000 },
  officerBadge: { type: String, maxlength: 100 }
}), 'claims');
Claim.schema.index({ userId: 1, foundItemId: 1, status: 1 });

const ChallengeAttempt = mongoose.model('ChallengeAttempt', createSchema({
  userId: { type: String, required: true, index: true },
  foundItemId: { type: String, required: true, index: true },
  attempts: { type: Number, required: true, default: 0, min: 0 },
  lockedUntil: Date,
  lastAttemptAt: Date
}), 'challengeAttempts');
ChallengeAttempt.schema.index({ userId: 1, foundItemId: 1 }, { unique: true });

const Match = mongoose.model('Match', createSchema({
  lostItemId: { type: String, required: true, index: true },
  foundItemId: { type: String, required: true, index: true },
  score: { type: Number, required: true, min: 0, max: 1 },
  matchPercentage: { type: String, required: true },
  confidence: { type: String, enum: ['low', 'medium', 'high'], required: true },
  status: { type: String, enum: ['suggested', 'dismissed', 'confirmed', 'rejected'], default: 'suggested', index: true },
  dismissedBy: String,
  confirmedBy: String
}), 'matches');
Match.schema.index({ lostItemId: 1, foundItemId: 1 }, { unique: true });

const Notification = mongoose.model('Notification', createSchema({
  userId: { type: String, index: true },
  recipientEmail: { type: String, trim: true, lowercase: true, validate: emailValidator },
  type: { type: String, enum: ['match', 'claim', 'handover', 'system'], required: true, index: true },
  status: { type: String, enum: ['pending', 'sent', 'failed', 'cancelled'], default: 'pending', index: true },
  readAt: Date,
  subject: { type: String, maxlength: 300 },
  body: { type: String, maxlength: 10000 },
  deliveryAttempts: { type: Number, default: 0, min: 0 },
  sentAt: Date,
  failedAt: Date,
  error: { type: String, select: false, maxlength: 2000 }
}), 'notifications');

const AuditLog = mongoose.model('AuditLog', createSchema({
  entityType: { type: String, required: true, enum: ['user', 'found_item', 'lost_item', 'claim', 'challenge', 'match', 'notification', 'custody'], index: true },
  entityId: { type: String, required: true, index: true },
  action: { type: String, required: true, maxlength: 100, index: true },
  actorUserId: { type: String, index: true },
  actorRole: { type: String, enum: ['student', 'security', 'admin'] },
  before: mongoose.Schema.Types.Mixed,
  after: mongoose.Schema.Types.Mixed,
  metadata: mongoose.Schema.Types.Mixed,
  occurredAt: { type: Date, default: Date.now, required: true, index: true }
}), 'auditLogs');

const Session = mongoose.model('Session', createSchema({
  userId: { type: String, required: true, index: true },
  refreshTokenHash: { type: String, required: true, select: false },
  expiresAt: { type: Date, required: true, index: { expires: 0 } },
  revokedAt: Date,
  lastUsedAt: Date
}), 'sessions');

module.exports = {
  User,
  FoundItem,
  LostItem,
  Challenge,
  Claim,
  ChallengeAttempt,
  Match,
  Notification,
  AuditLog,
  Session
};
