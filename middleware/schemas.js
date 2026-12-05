// const { z } = require('zod');

// const id = z.string().trim().min(1).max(100).regex(/^[A-Za-z0-9_-]+$/);
// const text = (min, max) => z.string().trim().min(min).max(max);
// const optionalPhoto = z.string().max(1200).regex(/^$|^\/uploads\/[A-Za-z0-9._-]+$/).optional();

// const foundItemBody = z.object({
//   title: text(2, 160),
//   category: text(2, 80),
//   location: text(2, 240),
//   custodyLocation: text(2, 240).optional(),
//   description: text(3, 3000),
//   photoUrl: optionalPhoto,
//   challengeQuestion: text(3, 500).optional(),
//   challengeAnswer: text(3, 200).optional()
// }).strict().refine(
//   value => Boolean(value.challengeQuestion) === Boolean(value.challengeAnswer),
//   'Challenge question and answer must be supplied together.'
// );

// const foundItemUpdateBody = z.object({
//   title: text(2, 160),
//   category: text(2, 80),
//   location: text(2, 240),
//   custodyLocation: text(2, 240).optional(),
//   description: text(3, 3000),
//   photoUrl: optionalPhoto
// }).strict();

// const lostItemBody = z.object({
//   title: text(2, 160),
//   category: text(2, 80),
//   approxLocation: text(2, 240),
//   lostDateTime: z.string().datetime({ offset: true }).optional(),
//   description: text(3, 3000),
//   photoUrl: optionalPhoto
// }).strict();

const { z } = require('zod');

const id = z.string().trim().min(1).max(100).regex(/^[A-Za-z0-9_-]+$/);
const text = (min, max) => z.string().trim().min(min).max(max);

// Optional text field: a missing value or "" means "not provided" (becomes undefined)
const optionalText = (min, max) =>
  z.string().trim().max(max)
    .refine(v => v === '' || v.length >= min, `Must be at least ${min} characters.`)
    .optional()
    .transform(v => v || undefined);

// Optional email: a missing value or "" means "not provided"
const optionalEmail = z.string().trim().max(254)
  .refine(v => v === '' || z.string().email().safeParse(v).success, 'Invalid email address.')
  .optional()
  .transform(v => v || undefined);

const optionalPhoto = z.string().max(1200).regex(/^$|^\/uploads\/[A-Za-z0-9._-]+$/).optional();

const foundItemBody = z.object({
  title: text(2, 160),
  category: text(2, 80),
  location: text(2, 240),
  custodyLocation: optionalText(2, 240),
  description: text(3, 3000),
  photoUrl: optionalPhoto,
  challengeQuestion: optionalText(3, 500),
  challengeAnswer: optionalText(3, 200),
  finderName: optionalText(2, 120),
  finderEmail: optionalEmail
}).strict().refine(
  value => Boolean(value.challengeQuestion) === Boolean(value.challengeAnswer),
  'Challenge question and answer must be supplied together.'
);

const foundItemUpdateBody = z.object({
  title: text(2, 160),
  category: text(2, 80),
  location: text(2, 240),
  custodyLocation: optionalText(2, 240),
  description: text(3, 3000),
  photoUrl: optionalPhoto,
  finderName: optionalText(2, 120),
  finderEmail: optionalEmail
}).strict();

const lostItemBody = z.object({
  title: text(2, 160),
  category: text(2, 80),
  approxLocation: text(2, 240),
  lostDateTime: z.string().datetime({ offset: true }).optional(),
  description: text(3, 3000),
  photoUrl: optionalPhoto,
  contactEmail: optionalEmail,
  studentId: optionalText(1, 50)
}).strict();

const claimBody = z.object({
  foundItemId: id,
  proofDetails: text(10, 3000)
}).strict();

const challengeBody = z.object({
  foundItemId: id,
  claimantAnswer: text(3, 200)
}).strict();

const statusBody = z.object({
  status: z.string().trim().min(1).max(40)
}).strict();

const idParams = z.object({ id }).strict();
const lostIdParams = z.object({ lostItemId: id }).strict();
const pageQuery = z.object({
  page: z.coerce.number().int().min(1).max(100000).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  search: z.string().trim().max(200).optional(),
  category: z.string().trim().max(80).optional(),
  location: z.string().trim().max(240).optional(),
  status: z.string().trim().max(40).optional()
}).strict();

const securityLookupQuery = z.object({
  query: text(1, 100)
}).strict();

const handoverBody = z.object({
  physicalIdVerified: z.literal(true),
  officerNotes: text(1, 2000).optional()
}).strict();
const claimReviewBody = z.object({
  status: z.enum(['approved', 'rejected'])
}).strict();
const qrPassBody = z.object({
  qrPayload: z.string().min(1).max(1000)
}).strict();

const matchScanBody = z.object({
  lostItemId: id.optional()
}).strict();

const adminUserBody = z.object({
  name: text(2, 120),
  email: z.string().trim().email().max(254),
  role: z.enum(['security', 'admin']),
  badgeId: text(1, 100).optional()
}).strict().refine(
  value => value.role !== 'security' || Boolean(value.badgeId),
  'Security accounts require a badge identifier.'
);

const userRoleBody = z.object({
  role: z.enum(['student', 'security', 'admin']),
  badgeId: text(1, 100).optional()
}).strict().refine(
  value => value.role !== 'security' || Boolean(value.badgeId),
  'Security accounts require a badge identifier.'
);

const userActiveBody = z.object({ isActive: z.boolean() }).strict();
const adminUsersQuery = z.object({
  page: z.coerce.number().int().min(1).max(100000).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  search: z.string().trim().max(200).optional(),
  role: z.enum(['student', 'security', 'admin']).optional()
}).strict();
const auditQuery = z.object({
  page: z.coerce.number().int().min(1).max(100000).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  entityType: z.string().trim().max(40).optional(),
  action: z.string().trim().max(100).optional()
}).strict();

const sanitizerBody = z.object({
  rawDescription: text(1, 3000)
}).strict();

module.exports = {
  adminUserBody,
  adminUsersQuery,
  auditQuery,
  challengeBody,
  claimReviewBody,
  claimBody,
  foundItemBody,
  foundItemUpdateBody,
  handoverBody,
  idParams,
  lostIdParams,
  lostItemBody,
  matchScanBody,
  pageQuery,
  qrPassBody,
  sanitizerBody,
  securityLookupQuery,
  statusBody,
  userActiveBody,
  userRoleBody
};
