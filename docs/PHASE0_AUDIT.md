# Phase 0 - Audit and Baseline

## Architecture summary

- Express 5 serves the JSON API and, in production, the Vite React build.
- MongoDB is accessed through Mongoose models and thin database helpers in `services/db.js`.
- The API is split into auth, found items, lost items, claims, matches, security, sanitizer, upload, and notification routers.
- Matching is an in-process TF-IDF implementation.
- Email uses Gmail SMTP when credentials are present and otherwise creates an Ethereal test account.
- React 19 is the main frontend in `src/`; Vite serves it during development and builds it into `dist/`.
- Uploaded files are stored under `uploads/`.

## Baseline verification

- Working branch: `rebuild/university-portal`
- Working tree was clean before this audit document was added.
- Local MongoDB was reachable on `127.0.0.1:27017`; `mongod` was running.
- `npm run build` passed.
- `npm start` passed and connected to MongoDB.
- `GET /api/health` returned HTTP 200 with an online status.
- `node test_apis.js` passed all 12 existing API scenarios.
- One live test email was dispatched through Ethereal because no Gmail credentials were configured.

## Security and correctness audit

### Authentication and authorization

- Login ignores the submitted password, creates unknown email accounts, and derives the security role from email text.
- The login and registration routes issue an unsigned base64 token; `/me` decodes it without verification.
- There is no authentication or role middleware on API routes.
- Sensitive routes for security handover, statistics, lookup, catalog mutations, notification dispatch, matching re-scan, upload, and claim operations are exposed to callers.

### Identity and data ownership

- User identity is taken from query parameters or request bodies.
- Lost reports default to student ID `2600000`, while claims default to fake names, IDs, phone numbers, and contact details.
- `/my-reports` and `/my-claims` can be queried for another student's ID.
- Public found-item responses spread complete database records and can expose internal data.

### Found items and PII

- Found-item creation stores both the sanitized description and `rawDescriptionOriginal`.
- Finder contact details are stored and may be returned in catalog responses.
- The sanitizer preview route returns the original text and detailed redaction values.

### Claims and challenges

- Challenge matching uses exact, containing-either-way, substring logic, so short or broad answers can pass.
- Challenge answers are stored only as normalized plain text.
- Challenge attempts are not limited or locked out.
- A challenge pass automatically creates a pre-approved claim; one active claim per user/item is not enforced.
- Claims can be created for unavailable or returned items.
- Claim passes use predictable, unsigned payload formats rather than server-verified HMAC signatures.

### Handover and custody

- Handover trusts `physicalIdVerified` and `officerBadge` from the request body.
- Officer identity is not taken from an authenticated session.
- The claim and found-item updates are not atomic.
- `reunitedBelongings` adds a fake baseline of 14 through `Math.max`.

### Data model and querying

- Schemas are permissive (`strict: false`) and statuses are unconstrained strings.
- Date fields are not consistently real Mongoose `Date` values; display strings such as `Just now` and `Today, 10:15 AM` remain in use.
- Found and lost filtering happens by loading collections and filtering in memory.
- Security lookup loads all claims and then performs N+1 item lookups.
- There are no proper `User`, `FoundItem`, `LostItem`, `Claim`, `Challenge`, `Match`, `Notification`, or `AuditLog` indexes and migrations.
- Match dismiss is a successful no-op.

### Platform security

- CORS is open.
- Helmet and rate limiting are absent.
- The global error handler returns `err.message`.
- Upload validation relies on MIME and extension values supplied by the client.
- Configuration defaults are implicit; startup does not validate environment variables.
- Build tooling is in runtime dependencies.
- Local disk is the only upload storage.
- The health endpoint is static and does not report real dependency readiness.

## Legacy and unused-file audit

- `legacy.html`, `js/app.js`, `js/tailwind.min.js`, `css/all.min.css`, and `webfonts/` form a separate legacy HTML/Tailwind frontend.
- The running application entry uses `index.html`, `src/main.jsx`, and `src/App.jsx`; Express serves the Vite build from `dist/`.
- `legacy.html` is not linked by the React application or server fallback.
- `js/app.js` is not loaded by `index.html`; it is loaded only from `legacy.html`.
- `css/all.min.css` and `webfonts/` are referenced only by `legacy.html`.
- `js/tailwind.min.js` is referenced only by `legacy.html`.
- `data/lostconnect_db.json` is ignored and is not read by `services/db.js`; `data/seed.json` is the active seed source.
- `test_apis.js` is an imperative HTTP smoke script, not an automated test suite integrated with npm or assertions.
- `node_modules/` and `dist/` are generated dependencies/build output and are ignored.

No legacy files are removed in Phase 0.

## Environment audit

- `.env` is ignored by `.gitignore`.
- `.env.example` is tracked and contains only placeholders/local configuration.
- A complete search of Git history found no `.env`, `.env.local`, `.env.production`, or `.env.development` history.
- The repository is therefore not known to contain an environment file in Git history.

## Phase plan

1. Phase 1 - Replace permissive models with validated schemas, real dates, indexes, migration/seeding, database filtering, and legal state transitions.
2. Phase 2 - Implement database-backed authentication, passwords, verification/reset flows, secure sessions, role resolution, and frontend auth state.
3. Phase 3 - Add route authorization, ownership checks, permission matrix coverage, input validation, and safe response fields.
4. Phase 4 - Rebuild challenge, claim, pass, handover, audit, stats, and expiration workflows.
5. Phase 5 - Persist and manage match suggestions and notification delivery.
6. Phase 6 - Harden HTTP, uploads, configuration, logging, health checks, and shutdown behavior.
7. Phase 7 - Build the minimal functional role-aware UI with shared components and API client.
8. Phase 8 - Replace smoke tests with coverage, CI, containers, API documentation, deployment instructions, and final legacy cleanup.
