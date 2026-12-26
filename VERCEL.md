# Vercel demo (`vercel-demo` branch)

This branch is a pure Next.js showcase demo. It runs alone locally with a
SQLite file, and on Vercel with Turso (serverless SQLite).

## How it runs

- **Database** — local SQLite file (`SQLITE_PATH`) by default; when
  `TURSO_DATABASE_URL` is set, the same SQLite schema runs on Turso / libSQL
  through `@libsql/client`.
- **Certificates** — 23 pre-rendered PDFs are committed in
  `public/certificates/<certificationId>.pdf`. Issuance routes always return a
  disabled error; `/api/verify/[id]` checks the database and redirects to the
  matching PDF.
- **Images** — seeded signatures and the academy seal are committed in
  `public/demo-files/`. New uploads are written to local disk by
  `lib/storage.js` and served through `/api/storage/...`.
- **Seed** — demo data lives in `scripts/vercel-demo-data/seed.json` (133
  rows). `bun run dev` imports it when the local database is empty.

## Setup steps for Vercel

1. In the Vercel project, open **Storage** → **Create Database** → **Turso**
   (Serverless SQLite) and connect it to the project. Vercel adds
   `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` to the project environment.
2. Link the folder and pull the environment variables:
   ```bash
   vercel link
   vercel env pull .env.local
   ```
3. Load the demo snapshot into Turso (schema migrations run automatically):
   ```bash
   bun run seed:vercel-demo
   ```
   The ids in the database match the committed PDFs.
4. Set the remaining project variables (Production and Preview):
   - `NEXTAUTH_URL` — the public URL of the deployment
   - `NEXTAUTH_SECRET` — any long random string
   - `NEXT_PUBLIC_DEMO_MODE=true` — shows the demo accounts card on the login page
   - `PUBLIC_SITE_URL` — optional, defaults to `NEXTAUTH_URL`
5. Push the `vercel-demo` branch and import the repo in Vercel, or deploy
   with `vercel --prod`.

Every demo account signs in with the password `Demo@1234`.

## Notes

- On Vercel, new uploads (signatures, stamps, media) are written to the
  instance temp folder (`/tmp`), so they last only for the life of that
  serverless instance. The seeded demo images always load from
  `public/demo-files/`.
- To regenerate the PDFs after changing demo data, render `/api/verify/<id>`
  with the full issuance pipeline, copy the files into
  `public/certificates/`, and refresh `scripts/vercel-demo-data/seed.json`.
