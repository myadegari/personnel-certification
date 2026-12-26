# Vercel demo (`vercel-demo` branch)

This branch runs the public demo on Vercel with Turso (serverless SQLite).
Certificate generation is switched off: the 23 demo certificates are
pre-rendered PDFs committed in `public/certificates/`, and the seeded
signature/stamp images are committed in `public/demo-files/`.

## What is different from `demo`

| Area | `demo` | `vercel-demo` |
|---|---|---|
| Database | SQLite file (`SQLITE_PATH`) via bun:sqlite | Turso / libSQL (`TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`) via `@libsql/client` |
| Certificate PDFs | Rendered on demand by the FastAPI service | Pre-generated in `public/certificates/<certificationId>.pdf` |
| Issuance | Enabled | Disabled (approval / deputy issue / bulk-issue / webhook return 403/410) |
| Demo images | Alarik object storage | `public/demo-files/` fallback when `STORAGE_*` is not set |
| Seed | `bun run seed:demo` (generates certificates) | `bun run seed:vercel-demo` (loads the matching snapshot) |

The local SQLite path still works when `TURSO_DATABASE_URL` is not set, so
`bun test lib` and `next dev` work as before.

## Setup steps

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

## Certificate generation

Generation is disabled by default on this branch
(`DEMO_DISABLE_CERTIFICATE_GENERATION !== "0"`):

- Approving an enrollment, bulk approval, single issue, bulk issue and the
  webhook return a clear error instead of generating a certificate.
- `GET /api/verify/[id]` checks that the certificate exists and redirects to
  its static PDF (`/certificates/<id>.pdf`).
- To re-enable the real pipeline, set `DEMO_DISABLE_CERTIFICATE_GENERATION=0`
  and provide `MICROSERVICE_URL` / object storage.

To regenerate the PDFs after changing demo data, run the normal stack from the
`demo` branch, render each `/api/verify/<id>` and copy the files into
`public/certificates/`, then refresh `scripts/vercel-demo-data/seed.json`.
