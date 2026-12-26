# Vercel demo (`vercel-demo` branch)

This branch is a pure Next.js showcase demo. It needs no MongoDB, no Alarik
object storage and no FastAPI certificate service. It runs alone locally with
a SQLite file, and on Vercel with Turso (serverless SQLite).

## What is different from `demo`

| Area | `demo` | `vercel-demo` |
|---|---|---|
| Database | SQLite file (`SQLITE_PATH`) via bun:sqlite | Local SQLite file, or Turso / libSQL (`TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`) via `@libsql/client` |
| Certificate PDFs | Rendered on demand by the FastAPI service | Pre-rendered in `public/certificates/<certificationId>.pdf` |
| Issuance | Enabled | Always disabled (approval / deputy issue / bulk-issue / webhook return an error) |
| Demo images | Alarik object storage | Committed in `public/demo-files/` |
| New uploads | Alarik object storage | Local filesystem (`lib/storage.js`), served by `/api/storage/...` |
| Seed | `bun run seed:demo` | `bun run seed:vercel-demo` (or automatic on `bun run dev`) |

Locally, `bun run dev` creates `.data/app.db` and loads the demo snapshot if the
database has no users. `bun test lib` and `next build` still work as before.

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
   This imports 133 rows (deputies, users, courses, enrollments, 23
   certificates, 6 guest certificates, files, audit logs, indicators) whose
   ids match the committed PDFs.
4. Set the remaining project variables (Production and Preview):
   - `NEXTAUTH_URL` — the public URL of the deployment
   - `NEXTAUTH_SECRET` — any long random string
   - `NEXT_PUBLIC_DEMO_MODE=true` — shows the demo accounts card on the login page
   - `PUBLIC_SITE_URL` — optional, defaults to `NEXTAUTH_URL`
5. Push the `vercel-demo` branch and import the repo in Vercel, or deploy
   with `vercel --prod`.

Every demo account signs in with the password `Demo@1234`.

## Notes

- Certificate generation is always off on this branch. `GET /api/verify/[id]`
  checks that the certificate exists and redirects to its static PDF
  (`/certificates/<id>.pdf`).
- On Vercel, new uploads (signatures, stamps, media) are written to the
  instance temp folder (`/tmp`), so they last only for the life of that
  serverless instance. The seeded demo images always load from
  `public/demo-files/`.
- To regenerate the PDFs after changing demo data, render `/api/verify/<id>`
  with the full stack from the `demo` branch, copy the files into
  `public/certificates/`, and refresh `scripts/vercel-demo-data/seed.json`.
