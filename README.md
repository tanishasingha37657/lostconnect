# LostConnect

LostConnect is a campus lost-and-found portal built with React, Express, Node.js, and MongoDB. It includes a searchable found-items catalog, student reports, similarity matching, ownership challenges, claims, and security-desk pickup passes.

Found-item reports require three private ownership questions and answers. Claimants must answer all three correctly; proof-of-ownership details are optional.

## Run locally

1. Install Node.js 20.19+ and start a local MongoDB server, or create a MongoDB Atlas database.
2. Copy `.env.example` to `.env`. Set `MONGODB_URI` to your MongoDB connection string; application startup fails if it is missing. Set `AUTH_TOKEN_SECRET` and `CLAIM_PASS_SECRET` to separate private random values of at least 32 bytes, `ALLOWED_EMAIL_DOMAINS` to the university email domains, `APP_BASE_URL` to the UI origin, and `BREVO_API_KEY`/`EMAIL_FROM` for verification, recovery, and notification emails. Verify the sender address/domain in Brevo before using it; `EMAIL_FROM` is the sender email address and `EMAIL_FROM_NAME` is its display name (default: `LostConnect`). Domain entries are comma-separated; a leading `*.` allows exactly one subdomain level (for example, `*.christuniversity.in` allows `name@msam.christuniversity.in`). These authentication settings are required outside test mode; production also requires an HTTPS `APP_BASE_URL`.
   For API smoke tests, separately set `TEST_MONGODB_URI` to a database named `lostconnect_test`.
3. Install dependencies with `npm install`.
4. Start the API and Vite development server with `npm run dev`.
5. Open the Vite URL printed in the terminal. The Express API runs on port 8080 by default.

The server seeds empty MongoDB collections from `data/seed.json` only under an explicit allowlist: `NODE_ENV=development` requires the connected database to be `lostconnect_dev`, and `NODE_ENV=test` requires `lostconnect_test`. Production, missing, and unrecognized environments never seed fixtures. Existing collections are left intact. For a production build, run `npm run build` and then `npm start`; Express serves the built React app.

The standalone seed command requires an explicit environment, matching URI, and database confirmation. For development, set `NODE_ENV=development` and use `MONGODB_URI` for `lostconnect_dev`, then run `npm run seed -- --confirm-db lostconnect_dev`. For test fixtures, set `NODE_ENV=test` and `TEST_MONGODB_URI` for `lostconnect_test`, then confirm with `npm run seed -- --confirm-db lostconnect_test`. Admin creation and promotion are subject to the same guard.

## Found-item catalog API

`GET /api/found-items` supports `search`, `category`, `location`, and `status` query parameters. Use `GET /api/found-items/:id`, `POST /api/found-items`, `PUT /api/found-items/:id`, and `DELETE /api/found-items/:id` to read, create, update, and delete records. The React catalog uses these endpoints for filtering and item management.

## Account access

Register with an address from `ALLOWED_EMAIL_DOMAINS`, verify it through the configured mail account, then sign in with the password you chose. Self-registration always creates a student account. Fixture users in `data/seed.json` do not contain passwords and cannot sign in. Security and administrator accounts cannot self-register; the standalone seed command can create the first administrator through `ADMIN_EMAIL` and `ADMIN_PASSWORD`. Once signed in, an administrator can use **Invite personnel** to invite security or administrator accounts by university email. The invitee receives a password setup link, and security invitations require a badge ID. All roles use the same sign-in form; permissions come from the role stored on the account.

Passwords must be 12-72 UTF-8 bytes and include lowercase, uppercase, and numeric characters. Access tokens are short-lived, signed, and stored in HTTP-only cookies; refresh sessions are stored server-side and revoked on logout or password reset. The browser uses a same-site CSRF token for session-changing requests. Configure the Brevo API key and a verified sender address before starting the application so verification and recovery links can be delivered.

## Phase 1 migration safety

`npm run migrate:phase1` (also `npm run migrate:phase1:dry`) is read-only and previews changes. Only `YYYY-MM-DD` dates (interpreted as UTC midnight) and ISO timestamps with seconds, an optional 1-3 digit fraction, and an explicit `Z` or `+/-HH:mm` timezone are converted; the unknown `-00:00` offset is rejected. Invalid, ambiguous, or missing event dates are reported for manual review; `createdAt` is never substituted. Existing `date` and `lostDateTime` compatibility fields are retained.

Set a random, private `MIGRATION_PLAN_SECRET` of at least 32 bytes in `.env`. The dry-run prints a preview token authenticated with this secret; the token contains no source values and binds the plan to the current source fields. Do not commit or print the secret.

Apply is restricted to the MongoDB database named `lostconnect_dev` and requires both the preview token and an interactive confirmation:

```text
npm run migrate:phase1:apply -- --confirm-preview <PREVIEW_TOKEN>
```

The apply command prints a fresh preview, compares it with the supplied token, asks for a typed confirmation, and revalidates the planned source fields before each atomic document update. The migration is not atomic across documents: it stops at the first failed or stale operation, reports completed/failed work, and does not roll back earlier updates. After a partial failure, run a fresh dry-run; completed records are no longer eligible and the new preview covers remaining changes. Challenge answer values, salts, and hashes are redacted from previews. Re-run dry-run after changing the data, rotating the connection credentials, or rotating `MIGRATION_PLAN_SECRET`; the apply command will reject a stale token.

The preview token is HMAC-bound to the plan and database name. This implementation does not maintain a persistent one-time token store, so an unchanged plan can be replayed with the same secret until the plan changes; replay cannot authorize a changed or unrelated plan. This limitation is intentional to avoid database writes used solely for token tracking.

## Isolated API smoke tests

`npm run api:smoke` starts the API with `NODE_ENV=test` and `TEST_MONGODB_URI`, and refuses to run unless that URI targets `lostconnect_test`. It allocates a loopback port and verifies a per-run readiness token before sending requests. The test server listens on `127.0.0.1` in smoke mode. Every smoke write uses a unique per-run marker and is cleaned by the test-only cleanup endpoint only after that endpoint verifies ownership of each record. Email delivery is disabled/mock-only in test mode, and the smoke suite skips the test-email endpoint.
