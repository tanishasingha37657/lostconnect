const crypto = require('crypto');
const http = require('http');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');

const root = path.join(__dirname, '..');
const databaseName = 'lostconnect_test';
const READINESS_HEADER = 'x-api-smoke-readiness-token';
const SMOKE_CLEANUP_ORDER = [
  'notifications',
  'challenges',
  'matches',
  'auditLogs',
  'claims',
  'lostItems',
  'foundItems'
];

function assertTestDatabase(uri) {
  let parsed;
  try {
    parsed = new URL(uri);
  } catch {
    throw new Error('Set TEST_MONGODB_URI to a valid URI for lostconnect_test.');
  }
  const name = decodeURIComponent(parsed.pathname.replace(/^\/+/, '').split('/')[0] || '');
  if (name !== databaseName) {
    throw new Error(`API smoke tests require TEST_MONGODB_URI to target ${databaseName}.`);
  }
}

async function allocatePort() {
  const reservation = net.createServer();
  await new Promise((resolve, reject) => {
    reservation.once('error', reject);
    reservation.listen(0, '127.0.0.1', resolve);
  });
  const address = reservation.address();
  if (!address || typeof address === 'string') {
    await new Promise(resolve => reservation.close(resolve));
    throw new Error('Unable to allocate a local API test port.');
  }
  const port = address.port;
  await new Promise((resolve, reject) => {
    reservation.close(error => error ? reject(error) : resolve());
  });
  return port;
}

function isVerifiedReadinessResponse(statusCode, headers, token) {
  return statusCode === 200 &&
    headers[READINESS_HEADER] === token;
}

function resolveServerListenOptions(environment = process.env) {
  return environment.NODE_ENV === 'test' &&
    environment.API_SMOKE_RUNNER === '1'
    ? { host: '127.0.0.1' }
    : undefined;
}

function isSmokeMarkerOwned(record, marker, collectionName) {
  if (!record || typeof marker !== 'string' || !/^[a-f0-9]{32}$/i.test(marker)) return false;
  const tag = `smoke-${marker}`;
  if (collectionName === 'foundItems') {
    return String(record.title || '').includes(tag) || String(record.description || '').includes(tag);
  }
  if (collectionName === 'lostItems') {
    return String(record.title || '').includes(tag) || String(record.description || '').includes(tag);
  }
  if (collectionName === 'claims') {
    return String(record.claimantName || '').includes(tag) ||
      String(record.proofDetails || '').includes(tag) ||
      String(record.studentId || '') === `smoke-${marker}`;
  }
  return false;
}

function isExactSmokeMarker(marker, activeMarker) {
  return typeof marker === 'string' &&
    /^[a-f0-9]{32}$/i.test(marker) &&
    typeof activeMarker === 'string' &&
    marker === activeMarker;
}

function buildSmokeRunResult(testStatus, cleanupStatus, serverTermination) {
  const testPassed = testStatus === 'passed';
  const cleanupPassed = cleanupStatus === 'confirmed';
  const serverTerminated = serverTermination === 'normal' ||
    serverTermination === 'forced';
  return {
    testStatus,
    cleanupStatus,
    serverTermination,
    successful: testPassed && cleanupPassed && serverTerminated,
    recordsMayRemain: !cleanupPassed,
    exitCode: testPassed && cleanupPassed && serverTerminated ? 0 : 1
  };
}

function healthCheck(port, token) {
  return new Promise((resolve, reject) => {
    const request = http.get({
      host: '127.0.0.1',
      port,
      path: '/api/health',
      timeout: 1000,
      headers: { [READINESS_HEADER]: token }
    }, response => {
      response.resume();
      resolve(isVerifiedReadinessResponse(response.statusCode, response.headers, token));
    });
    request.on('timeout', () => request.destroy(new Error('Health check timed out')));
    request.on('error', reject);
  });
}

function delay(milliseconds) {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

function childHasExited(child) {
  return child.exitCode !== null || child.signalCode !== null;
}

async function waitForServer(server, port, token, options = {}) {
  const timeoutMs = options.timeoutMs || 30000;
  const pollIntervalMs = options.pollIntervalMs === undefined ? 250 : options.pollIntervalMs;
  const checkHealth = options.healthCheck || healthCheck;
  const deadline = Date.now() + timeoutMs;
  let spawnFailed = false;
  server.once('error', () => { spawnFailed = true; });
  while (Date.now() < deadline) {
    if (spawnFailed) throw new Error('Unable to start the isolated API test server.');
    if (childHasExited(server)) throw new Error('Test server exited before becoming ready.');
    try {
      if (await checkHealth(port, token)) return;
    } catch {
      // The child may refuse connections until its test database is ready.
    }
    await delay(pollIntervalMs);
  }
  throw new Error('Timed out waiting for the expected API test server.');
}

async function runTestProcess(env, timeoutMs = 120000) {
  const testProcess = spawn(process.execPath, [path.join(root, 'test_apis.js')], {
    cwd: root,
    env,
    stdio: 'inherit'
  });
  let timeout;
  const exitResult = new Promise((resolve, reject) => {
    testProcess.once('error', () => reject(new Error('Unable to start the API smoke-test process.')));
    testProcess.once('exit', (code, signal) => resolve({ code, signal }));
  });
  let result;
  try {
    result = await Promise.race([
      exitResult,
      new Promise(resolve => {
        timeout = setTimeout(() => resolve(null), timeoutMs);
      })
    ]);
  } finally {
    clearTimeout(timeout);
  }
  if (!result) {
    await terminateChild(testProcess);
    throw new Error('API smoke tests timed out and were terminated.');
  }
  if (result.code !== 0) {
    throw new Error(`API smoke tests exited with ${result.signal || result.code}.`);
  }
}

function requestCleanup(port, token, marker) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      host: '127.0.0.1',
      port,
      path: '/api/__smoke_cleanup',
      method: 'POST',
      timeout: 5000,
      headers: {
        'Content-Type': 'application/json',
        [READINESS_HEADER]: token
      }
    }, response => {
      let body = '';
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => {
        let parsed;
        try { parsed = JSON.parse(body); } catch { parsed = null; }
        if (response.statusCode === 200 && parsed && parsed.success && parsed.cleaned) {
          resolve(parsed);
        } else {
          reject(new Error(
            `Smoke cleanup failed; status=${response.statusCode}; recordsMayRemain=true`
          ));
        }
      });
    });
    request.on('timeout', () => request.destroy(new Error('Smoke cleanup timed out; recordsMayRemain=true')));
    request.on('error', reject);
    request.write(JSON.stringify({ marker }));
    request.end();
  });
}

function waitForChildExit(child, timeoutMs) {
  if (childHasExited(child)) return Promise.resolve(true);
  return new Promise(resolve => {
    const timer = setTimeout(() => finish(false), timeoutMs);
    const onExit = () => finish(true);
    function finish(exited) {
      clearTimeout(timer);
      child.removeListener('exit', onExit);
      resolve(exited);
    }
    child.once('exit', onExit);
  });
}

async function terminateChild(child) {
  if (!child.pid || childHasExited(child)) return;

  const gracefulExit = waitForChildExit(child, 5000);
  child.kill();
  if (await gracefulExit) return;

  const forcedExit = waitForChildExit(child, 5000);
  child.kill('SIGKILL');
  if (!await forcedExit) {
    throw new Error('Unable to confirm that the API test server terminated.');
  }
}

async function main() {
  const testUri = process.env.TEST_MONGODB_URI;
  if (!testUri) {
    throw new Error('TEST_MONGODB_URI is required; the shared development URI is not used for API smoke tests.');
  }
  assertTestDatabase(testUri);

  const port = await allocatePort();
  const readinessToken = crypto.randomBytes(32).toString('hex');
  const runMarker = crypto.randomBytes(16).toString('hex');
  const env = {
    ...process.env,
    NODE_ENV: 'test',
    TEST_MONGODB_URI: testUri,
    PORT: String(port),
    API_PORT: String(port),
    API_SMOKE_RUNNER: '1',
    API_SMOKE_READINESS_TOKEN: readinessToken,
    API_SMOKE_RUN_MARKER: runMarker
  };
  const server = spawn(process.execPath, [path.join(root, 'server.js')], {
    cwd: root,
    env,
    stdio: 'inherit'
  });
  let testStatus = 'passed';
  let testError = null;
  try {
    await waitForServer(server, port, readinessToken);
    await runTestProcess(env);
  } catch (error) {
    testStatus = 'failed';
    testError = error.message;
  } finally {
    let cleanupStatus = 'confirmed';
    let cleanupError = null;
    try {
      await requestCleanup(port, readinessToken, runMarker);
      console.log('Smoke cleanup status: confirmed');
    } catch (error) {
      cleanupStatus = 'failed';
      cleanupError = error.message;
      console.error(`Smoke cleanup status: failed; ${cleanupError}; records may remain.`);
    }

    let serverTermination = 'normal';
    try {
      await terminateChild(server);
    } catch {
      serverTermination = 'unconfirmed';
    }
    const result = buildSmokeRunResult(testStatus, cleanupStatus, serverTermination);
    console.log(`Smoke test status: ${result.testStatus}${testError ? ` (${testError})` : ''}`);
    console.log(`Smoke server termination: ${result.serverTermination}`);
    if (!result.successful) {
      throw new Error(
        `API smoke run failed; test=${testStatus}; cleanup=${cleanupStatus}; recordsMayRemain=${cleanupStatus === 'failed'}`
      );
    }
  }
}

if (require.main === module) {
  require('dotenv').config();
  main().catch(error => {
    console.error(`API smoke runner failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = {
  SMOKE_CLEANUP_ORDER,
  allocatePort,
  assertTestDatabase,
  buildSmokeRunResult,
  isVerifiedReadinessResponse,
  isExactSmokeMarker,
  isSmokeMarkerOwned,
  requestCleanup,
  resolveServerListenOptions,
  waitForServer
};
