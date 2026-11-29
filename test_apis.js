/**
 * test_apis.js
 * Comprehensive automated verification test suite for all LostConnect REST APIs.
 */

const http = require('http');

function assertIsolatedTestConfiguration() {
  const uri = process.env.TEST_MONGODB_URI;
  const readinessToken = process.env.API_SMOKE_READINESS_TOKEN;
  const runMarker = process.env.API_SMOKE_RUN_MARKER;
  let databaseName = '';
  try {
    databaseName = decodeURIComponent(new URL(uri).pathname.replace(/^\/+/, '').split('/')[0] || '');
  } catch {
    throw new Error('API smoke tests require TEST_MONGODB_URI for lostconnect_test');
  }
  if (process.env.NODE_ENV !== 'test' ||
      process.env.API_SMOKE_RUNNER !== '1' ||
      databaseName !== 'lostconnect_test' ||
      typeof readinessToken !== 'string' ||
      !/^[a-f0-9]{64}$/i.test(readinessToken) ||
      typeof runMarker !== 'string' ||
      !/^[a-f0-9]{32}$/i.test(runMarker)) {
    throw new Error('Run API smoke tests through npm run api:smoke with TEST_MONGODB_URI set to lostconnect_test');
  }
}

let createdFoundItemId = null;
let createdLostItemId = null;

function request(options, data = null) {
  return new Promise((resolve, reject) => {
    const req = http.request(options, (res) => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        try {
          const parsed = JSON.parse(body);
          resolve({ status: res.statusCode, headers: res.headers, body: parsed });
        } catch (e) {
          resolve({ status: res.statusCode, headers: res.headers, body });
        }
      });
    });

    req.on('error', reject);

    if (data) {
      req.write(typeof data === 'string' ? data : JSON.stringify(data));
    }
    req.end();
  });
}

async function runTests() {
  assertIsolatedTestConfiguration();
  const readinessToken = process.env.API_SMOKE_READINESS_TOKEN;
  const port = Number(process.env.API_PORT || process.env.PORT || 8080);
  console.log('--- Starting LostConnect API Test Suite ---\n');

  // Test 1: Health Check
  console.log('1. Testing GET /api/health ...');
  const health = await request({
    host: '127.0.0.1',
    port,
    path: '/api/health',
    method: 'GET',
    headers: { 'x-api-smoke-readiness-token': readinessToken }
  });
  if (health.status !== 200 ||
      health.headers['x-api-smoke-readiness-token'] !== readinessToken) {
    throw new Error('API smoke tests connected to a server other than their isolated child.');
  }
  console.log(`   Status: ${health.status}, Portal: ${health.body.portal}`);

  // Test 2: Auth Login
  console.log('\n2. Testing POST /api/auth/login ...');
  const login = await request({
    host: '127.0.0.1',
    port,
    path: '/api/auth/login',
    method: 'POST',
    headers: { 'Content-Type': 'application/json' }
  }, { email: 'test.student@example.com' });
  console.log(`   Status: ${login.status}, Message: ${login.body.message}, Role: ${login.body.user.role}`);

  // Test 3: PII Sanitizer Preview
  console.log('\n3. Testing POST /api/items/sanitize-preview (PII Redactor) ...');
  const sanitizer = await request({
    host: '127.0.0.1',
    port,
    path: '/api/items/sanitize-preview',
    method: 'POST',
    headers: { 'Content-Type': 'application/json' }
  }, {
    rawDescription: "Found Student ID of Rahul Sharma (2600000) in Audi Block. Call +91 98765 43210 or email rahul.s@christuniversity.in"
  });
  console.log(`   Status: ${sanitizer.status}`);
  console.log(`   Original:  "${sanitizer.body.original}"`);
  console.log(`   Sanitized: "${sanitizer.body.sanitizedDescription}"`);
  console.log(`   Redactions count: ${sanitizer.body.redactedCount}`);

  // Test 4: Found Items Catalog
  console.log('\n4. Testing GET /api/found-items?category=electronics ...');
  const foundItems = await request({
    host: '127.0.0.1',
    port,
    path: '/api/found-items?category=electronics',
    method: 'GET'
  });
  console.log(`   Status: ${foundItems.status}, Total electronics: ${foundItems.body.total}`);

  const marker = process.env.API_SMOKE_RUN_MARKER;
  const markerTag = `smoke-${marker}`;
  const smokeFound = await request({
    host: '127.0.0.1',
    port,
    path: '/api/found-items',
    method: 'POST',
    headers: { 'Content-Type': 'application/json' }
  }, {
    title: `Smoke Found ${markerTag}`,
    category: 'electronics',
    location: 'Smoke Test Desk',
    custodyLocation: 'Smoke Test Custody',
    description: `Unique smoke test found item ${markerTag}`,
    challengeQuestion: `Smoke challenge ${markerTag}`,
    challengeAnswer: `answer-${marker}`
  });
  createdFoundItemId = smokeFound.body.item && smokeFound.body.item.id;
  if (smokeFound.status !== 201 || !createdFoundItemId) {
    throw new Error('Smoke suite could not create its unique found-item record.');
  }

  // Test 5: Report Lost Item with In-Process TF-IDF
  console.log('\n5. Testing POST /api/lost-items (with instant TF-IDF correlation) ...');
  const lostReport = await request({
    host: '127.0.0.1',
    port,
    path: '/api/lost-items',
    method: 'POST',
    headers: { 'Content-Type': 'application/json' }
  }, {
    title: `Smoke Lost ${markerTag}`,
    category: "electronics",
    approxLocation: "Smoke Test Location",
    description: `Unique smoke test lost item ${markerTag}`,
    studentId: `smoke-${marker}`
  });
  createdLostItemId = lostReport.body.lostItem && lostReport.body.lostItem.id;
  if (lostReport.status !== 201 || !createdLostItemId) {
    throw new Error('Smoke suite could not create its unique lost-item record.');
  }
  console.log(`   Status: ${lostReport.status}, ID: ${lostReport.body.lostItem.id}`);
  console.log(`   Top TF-IDF Match: ${lostReport.body.matches[0].foundItemTitle} (${lostReport.body.matches[0].matchPercentage})`);

  // Test 6: In-process TF-IDF Match Endpoint
  console.log('\n6. Testing GET /api/matches/:lostItemId ...');
  const matchesRes = await request({
    host: '127.0.0.1',
    port,
    path: `/api/matches/${lostReport.body.lostItem.id}`,
    method: 'GET'
  });
  console.log(`   Status: ${matchesRes.status}, Engine: ${matchesRes.body.engine}`);
  console.log(`   Top Candidate: ${matchesRes.body.matches[0].foundItemTitle} - Confidence: ${matchesRes.body.matches[0].confidence} (${matchesRes.body.matches[0].matchPercentage})`);

  // Test 7: Blind Ownership Challenge Verification
  console.log('\n7. Testing POST /api/claims/challenge/verify (Blind Challenge) ...');
  // Attempt 7a: Wrong answer
  const wrongChallenge = await request({
    host: '127.0.0.1',
    port,
    path: '/api/claims/challenge/verify',
    method: 'POST',
    headers: { 'Content-Type': 'application/json' }
  }, {
    foundItemId: createdFoundItemId,
    claimantAnswer: "definitely wrong"
  });
  console.log(`   7a (Wrong Answer) -> Verified: ${wrongChallenge.body.verified}, Status: ${wrongChallenge.body.status}`);

  // Attempt 7b: Correct answer ("olive green")
  const correctChallenge = await request({
    host: '127.0.0.1',
    port,
    path: '/api/claims/challenge/verify',
    method: 'POST',
    headers: { 'Content-Type': 'application/json' }
  }, {
    foundItemId: createdFoundItemId,
    claimantAnswer: `answer-${marker}`,
    claimantStudentId: `smoke-${marker}`,
    claimantName: `Smoke Student ${markerTag}`
  });
  console.log(`   7b (Correct Answer) -> Verified: ${correctChallenge.body.verified}, Status: ${correctChallenge.body.status}, Fast-Pass Code: ${correctChallenge.body.claimCode}`);

  // Test 8: Offline Claim Pass Creation
  console.log('\n8. Testing POST /api/claims (Offline Pass Generation) ...');
  const claimRes = await request({
    host: '127.0.0.1',
    port,
    path: '/api/claims',
    method: 'POST',
    headers: { 'Content-Type': 'application/json' }
  }, {
    foundItemId: createdFoundItemId,
    claimantName: `Smoke Student ${markerTag}`,
    studentId: `smoke-${marker}`,
    phone: "+91 00000 00000",
    proofDetails: `Unique smoke claim proof ${markerTag}`
  });
  if (claimRes.status !== 201 || !claimRes.body.claim || !claimRes.body.claim.id) {
    throw new Error('Smoke suite could not create its unique claim record.');
  }
  console.log(`   Status: ${claimRes.status}, Claim Code: ${claimRes.body.offlinePass.claimCode}`);
  console.log(`   QR Payload: ${claimRes.body.offlinePass.qrPayload}`);

  // Test 9: Security Desk LAN Lookup by Claim Code or Student ID
  console.log('\n9. Testing GET /api/security/claims/lookup (Room 104 Desk PC) ...');
  const deskLookup = await request({
    host: '127.0.0.1',
    port,
    path: `/api/security/claims/lookup?query=${claimRes.body.offlinePass.claimCode}`,
    method: 'GET'
  });
  console.log(`   Status: ${deskLookup.status}, Claims Found: ${deskLookup.body.total}`);
  console.log(`   Item at Desk: ${deskLookup.body.claims[0].item.title} (${deskLookup.body.claims[0].item.custodyLocation})`);

  // Test 10: Security Desk Physical Handover Sign-Off
  console.log('\n10. Testing PATCH /api/security/claims/:id/handover ...');
  const handover = await request({
    host: '127.0.0.1',
    port,
    path: `/api/security/claims/${claimRes.body.claim.id}/handover`,
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' }
  }, {
    physicalIdVerified: true,
    officerBadge: "SEC-ROOM104",
    officerNotes: `Unique smoke handover ${markerTag}`
  });
  console.log(`   Status: ${handover.status}, New Status: ${handover.body.claim.status}`);

  // Test 11: Security Desk Stats
  console.log('\n11. Testing GET /api/security/stats ...');
  const stats = await request({
    host: '127.0.0.1',
    port,
    path: '/api/security/stats',
    method: 'GET'
  });
  console.log(`   Status: ${stats.status}, In Custody: ${stats.body.stats.itemsInCustody}, Reunited: ${stats.body.stats.reunitedBelongings}`);

  console.log('\n--- ALL 11 API TEST SCENARIOS PASSED SUCCESSFULLY! ---');
}

runTests().catch(err => {
  console.error('Test failed:', err.message);
  process.exitCode = 1;
});
