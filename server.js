/**
 * server.js
 * LostConnect - Campus Lost & Found Portal
 * Full Stack REST API & Static Application Server
 */

require('dotenv').config();

const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const {
  SMOKE_CLEANUP_ORDER,
  isExactSmokeMarker,
  resolveServerListenOptions
} = require('./scripts/run-api-smoke');
const { authConfig } = require('./services/auth');

authConfig();

// Initialize app
const app = express();
const PORT = process.env.PORT || 8080;
const listenOptions = resolveServerListenOptions(process.env);
const isApiSmokeTest = listenOptions !== undefined;

if (process.env.NODE_ENV === 'production') {
  app.set('trust proxy', 1);
}

// Enable CORS and JSON parsing
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Ensure uploads directory exists
const uploadsDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

// Serve uploaded media
app.use('/uploads', express.static(uploadsDir));

// Import API Routers
const authRoutes = require('./routes/auth');
const foundItemsRoutes = require('./routes/foundItems');
const lostItemsRoutes = require('./routes/lostItems');
const claimsRoutes = require('./routes/claims');
const matchesRoutes = require('./routes/matches');
const securityRoutes = require('./routes/security');
const sanitizerRoutes = require('./routes/sanitizer');
const uploadRoutes = require('./routes/upload');
const notificationsRoutes = require('./routes/notifications');

// Mount API Endpoints
app.use('/api/auth', authRoutes);
app.use('/api/found-items', foundItemsRoutes);
app.use('/api/lost-items', lostItemsRoutes);
app.use('/api/claims', claimsRoutes);
app.use('/api/matches', matchesRoutes);
app.use('/api/security', securityRoutes);
app.use('/api/items', sanitizerRoutes);
app.use('/api/upload', uploadRoutes);
app.use('/api/notifications', notificationsRoutes);

if (isApiSmokeTest) {
  const {
    FoundItem,
    LostItem,
    Challenge,
    Claim,
    Match,
    Notification,
    AuditLog,
    User,
    Session
  } = require('./services/models');

  app.post('/api/__smoke_cleanup', async (req, res) => {
    const token = process.env.API_SMOKE_READINESS_TOKEN;
    if (req.get('x-api-smoke-readiness-token') !== token) {
      return res.status(403).json({ error: 'Smoke cleanup token mismatch' });
    }
    const marker = typeof req.body.marker === 'string' ? req.body.marker : '';
    const activeMarker = process.env.API_SMOKE_RUN_MARKER;
    if (!isExactSmokeMarker(marker, activeMarker)) {
      return res.status(400).json({ error: 'Invalid smoke run marker' });
    }

    const markerTag = `smoke-${marker}`;
    const exactMarker = new RegExp(markerTag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const completed = [];
    try {
      const foundItems = await FoundItem.find({
        $or: [{ title: exactMarker }, { description: exactMarker }]
      }).select({ _id: 1 }).lean();
      const lostItems = await LostItem.find({
        $or: [{ title: exactMarker }, { description: exactMarker }]
      }).select({ _id: 1 }).lean();
      const foundIds = foundItems.map(item => String(item._id));
      const lostIds = lostItems.map(item => String(item._id));

      const challenges = await Challenge.find(
        foundIds.length
          ? { foundItemId: { $in: foundIds }, prompt: exactMarker }
          : { _id: { $in: [] } }
      ).select({ _id: 1 }).lean();
      const challengeIds = challenges.map(item => String(item._id));

      const claims = await Claim.find({
        $or: [
          foundIds.length ? { foundItemId: { $in: foundIds }, claimantName: exactMarker } : { _id: { $in: [] } },
          { proofDetails: exactMarker },
          { claimantName: exactMarker },
          { studentId: `smoke-${marker}` }
        ]
      }).select({ _id: 1 }).lean();
      const claimIds = claims.map(item => String(item._id));

      const deleteSteps = [
        ['notifications', async () => Notification.deleteMany({
          $or: [
            { subject: exactMarker },
            { body: exactMarker }
          ]
        })],
        ['challenges', async () => foundIds.length
          ? Challenge.deleteMany({ foundItemId: { $in: foundIds }, prompt: exactMarker })
          : { deletedCount: 0 }],
        ['matches', async () => Match.deleteMany({
          $or: [
            foundIds.length ? { foundItemId: { $in: foundIds } } : { _id: { $in: [] } },
            lostIds.length ? { lostItemId: { $in: lostIds } } : { _id: { $in: [] } }
          ]
        })],
        ['auditLogs', async () => claimIds.length || foundIds.length || lostIds.length
          ? AuditLog.deleteMany({
              $or: [
                claimIds.length ? { entityId: { $in: claimIds }, 'metadata.officerNotes': exactMarker } : { _id: { $in: [] } },
                foundIds.length ? { entityId: { $in: foundIds } } : { _id: { $in: [] } },
                lostIds.length ? { entityId: { $in: lostIds } } : { _id: { $in: [] } }
              ]
            })
          : { deletedCount: 0 }],
        ['claims', async () => Claim.deleteMany({
          $or: [
            claimIds.length ? { _id: { $in: claimIds } } : { _id: { $in: [] } },
            { proofDetails: exactMarker },
            { claimantName: exactMarker },
            { studentId: `smoke-${marker}` }
          ]
        })],
        ['lostItems', async () => lostIds.length
          ? LostItem.deleteMany({ _id: { $in: lostIds }, $or: [{ title: exactMarker }, { description: exactMarker }] })
          : { deletedCount: 0 }],
        ['foundItems', async () => foundIds.length
          ? FoundItem.deleteMany({ _id: { $in: foundIds }, $or: [{ title: exactMarker }, { description: exactMarker }] })
          : { deletedCount: 0 }],
        ['sessions', async () => {
          const smokeUsers = await User.find({
            email: {
              $in: [
                `smoke-${marker}@christuniversity.in`,
                `smoke-security-${marker}@christuniversity.in`
              ]
            }
          }).select({ _id: 1 }).lean();
          return smokeUsers.length
            ? Session.deleteMany({ userId: { $in: smokeUsers.map(user => String(user._id)) } })
            : { deletedCount: 0 };
        }],
        ['users', async () => User.deleteMany({
          $or: [
            { email: `smoke-${marker}@christuniversity.in`, studentId: `smoke-${marker}` },
            { email: `smoke-security-${marker}@christuniversity.in` }
          ]
        })]
      ];

      const deleted = {};
      for (const [name, operation] of deleteSteps) {
        const result = await operation();
        deleted[name] = result.deletedCount || 0;
        completed.push(name);
      }
      return res.json({
        success: true,
        marker: markerTag,
        cleaned: true,
        completed,
        deleted
      });
    } catch (error) {
      return res.status(500).json({
        success: false,
        cleaned: false,
        marker: markerTag,
        completed,
        recordsMayRemain: true,
        error: 'Smoke cleanup stopped after a database deletion failure.'
      });
    }
  });
}

// Health check endpoint
app.get('/api/health', (req, res) => {
  const readinessToken = process.env.NODE_ENV === 'test'
    ? process.env.API_SMOKE_READINESS_TOKEN
    : null;
  if (readinessToken && req.get('x-api-smoke-readiness-token') === readinessToken) {
    res.setHeader('x-api-smoke-readiness-token', readinessToken);
  }
  res.json({
    status: 'online',
    portal: 'LostConnect - Christ University',
    timestamp: new Date().toISOString(),
    database: 'MongoDB',
    engine: 'Node.js In-Process TF-IDF Similarity + Weak-Signal Offline Passes'
  });
});

// Serve the React build when available.
const buildDir = path.join(__dirname, 'dist');
app.use(express.static(buildDir));

// Fallback to index.html for non-API routes
app.use((req, res, next) => {
  if (req.path.startsWith('/api')) {
    return res.status(404).json({ error: `API route ${req.method} ${req.path} not found` });
  }
  res.sendFile(path.join(fs.existsSync(path.join(buildDir, 'index.html')) ? buildDir : __dirname, 'index.html'));
});

// Global Error Handler
app.use((err, req, res, next) => {
  console.error('Server error:', err.message);
  res.status(500).json({ error: err.message || 'Internal Server Error' });
});

// Connect and seed before accepting requests so API handlers never run without a database.
require('./services/db').connect()
  .then(() => {
    const server = listenOptions
      ? app.listen(PORT, listenOptions.host, () => {})
      : app.listen(PORT, () => {});
    server.on('listening', () => {
      console.log(`====================================================`);
      console.log(`  LostConnect Full-Stack Server is running!`);
      console.log(`  Portal URL:       http://localhost:${PORT}/`);
      console.log(`  API Health:       http://localhost:${PORT}/api/health`);
      console.log(`  MongoDB:          Connected`);
      console.log(`  TF-IDF Matcher:   Active (In-process Node.js)`);
      console.log(`  Offline Pass:     Ready (Weak-Campus-Signal Compliant)`);
      console.log(`  Security Desk:    Central Block Room 104`);
      console.log(`====================================================`);
    });
  })
  .catch(error => {
    console.error('Unable to connect to MongoDB:', error.message);
    process.exitCode = 1;
  });
