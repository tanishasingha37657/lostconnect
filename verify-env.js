require('dotenv').config();

function getDatabaseName(variable) {
    const value = process.env[variable];

    if (!value) {
        console.log(`${variable}: MISSING`);
        return null;
    }

    try {
        return new URL(value).pathname.replace(/^\/+/, '').split('/')[0];
    } catch {
        console.log(`${variable}: INVALID URI`);
        return null;
    }
}

const dev = getDatabaseName('MONGODB_URI');
const test = getDatabaseName('TEST_MONGODB_URI');
const secret = process.env.MIGRATION_PLAN_SECRET;

console.log('MONGODB_URI database:', dev);
console.log('TEST_MONGODB_URI database:', test);
console.log('MIGRATION_PLAN_SECRET:', secret && Buffer.byteLength(secret) >= 32
    ? 'Valid length'
    : 'Missing or too short');

if (dev !== 'lostconnect_dev' ||
    test !== 'lostconnect_test' ||
    !secret ||
    Buffer.byteLength(secret) < 32) {
    console.error('CONFIGURATION CHECK FAILED');
    process.exit(1);
}

console.log('CONFIGURATION CHECK PASSED');
