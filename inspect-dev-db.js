require('dotenv').config();

const { spawnSync } = require('child_process');

if (!process.env.MONGODB_URI) {
    console.error('MONGODB_URI is missing from .env');
    process.exit(1);
}

const code = [
    "const names = db.getCollectionNames();",
    "print('Database: ' + db.getName());",
    "print('Collections: ' + JSON.stringify(names));",
    "for (const n of names) print(n + ': ' + db.getCollection(n).countDocuments({}));"
].join('\n');

const result = spawnSync(
    'mongosh',
    [process.env.MONGODB_URI, '--quiet', '--eval', code],
    { stdio: 'inherit' }
);

if (result.error) {
    console.error('Could not start mongosh:', result.error.message);
    process.exit(1);
}

process.exit(result.status ?? 1);
