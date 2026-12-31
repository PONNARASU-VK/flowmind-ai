# FlowMind AI

FlowMind AI helps students plan projects together, chat in real time and turn a proposed study plan into tasks they approve. Each user also has a personal workspace for private notes, habits and focus sessions.

## Run locally

Use Node.js 24 LTS and npm from a non-root account. From the project root run

```sh
npm ci
npm run dev
```

Open http://localhost:3000. Register with a unique address ending in .test and open the local verification link. Under FlowMind AI, choose **Plan React practice**, edit the suggested tasks, then approve them. The local assistant uses sample responses. Approved items are saved in PostgreSQL.

No environment file is needed for local use. The bundled PostgreSQL 17 clusters use ports 55433 for development and 55434 for tests. Local credentials, databases and captured mail stay under the ignored .local directory. Use synthetic data. Stop the server with Ctrl+C.

## Project map

- **client/src** contains React pages, reusable components and CSS. Vite builds the browser app.
- **server/src** contains Express routes, session and workspace checks, Socket.IO events and the assistant. The server validates drafts and rechecks authorization before saving.
- **server/database/migrations** contains ordered SQL files applied at startup. Add a new migration for schema changes.
- **server/tests** and **tests** contain Node integration tests and Playwright browser scenarios.

## Verification

Run `npm test` and then `npm run test:browser` sequentially. Browser checks require Chromium available to Playwright or at /usr/bin/chromium. Use `npm audit` to check the dependency lockfile. The optional load and recovery tests run isolated local clusters. Recovery requires a build, OpenSSL and compatible PostgreSQL 17 client tools.

## Deployment

Run `npm run build` then `npm start` on one Node service. Serve the frontend, API and Socket.IO through one HTTPS origin. Allow socket upgrades and streaming responses. Use the health and database checks at /api/health and /api/ready.

The optional Render configuration lists production variables. Set real values through the hosting provider's secret settings. See server/src/config.js for validation. Production requires a direct PostgreSQL connection with sslmode=verify-full, a high-entropy session secret, one trusted HTTPS proxy that replaces forwarded headers, live Turnstile credentials and a verified Brevo sender. External AI defaults to off. Check eligibility, privacy and quotas before enabling Gemini.

Verify staging, backups, restore and rollback before inviting users. See [SECURITY.md](SECURITY.md) for reporting and repository safeguards.
