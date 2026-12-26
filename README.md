# سامانه گواهی کارمندان — Personnel Certification System (standalone demo)

A pure Next.js showcase demo of the Mehyad Academy personnel certification
portal. It runs alone: no MongoDB, no Alarik object storage, no FastAPI
certificate service.

- Next.js 16 (App Router) + React 19
- NextAuth v4 (credentials provider, JWT sessions)
- Database: local SQLite file (dev) or Turso / libSQL (Vercel)
- Certificate PDFs: 23 pre-rendered files in `public/certificates/`
- Demo images (signatures + seal): `public/demo-files/`
- Uploads: local filesystem via `lib/storage.js` (`.data/uploads` locally)

## Run locally

```bash
cp .env.example .env.local   # or use .env.demo.example for demo mode
bun install
bun run dev                  # http://localhost:3000
```

On first run `scripts/ensure-local-demo.js` creates `.data/app.db` and
imports the demo snapshot (`scripts/vercel-demo-data/seed.json`, 133 rows).
Later runs keep your local data.

Every demo account signs in with password `Demo@1234`; admin personnel number
is `1001` (set `NEXT_PUBLIC_DEMO_MODE=true` to show the accounts card on the
login page).

## What is switched off in this demo

- **Certificate generation** is always disabled. Approving an enrollment,
  issuing a certificate, bulk issue and the webhook return a clear error.
  `/api/verify/<id>` checks the database and redirects to the static PDF
  `/certificates/<id>.pdf`.
- **No external services.** Seeded images are served from `public/demo-files/`
  through `/api/file/<id>`. New uploads are saved to disk and streamed through
  `/api/storage/<bucket>/<objectName>`.

## Scripts

| Command | Purpose |
|---|---|
| `bun run dev` | Seed local demo DB if empty, then start Next.js |
| `bun run build` | Production build |
| `bun run seed:vercel-demo` | Wipe and import the demo snapshot into local SQLite or Turso |
| `bun run test` | Database/repository tests (`bun test lib`) |

## Vercel + Turso

See [VERCEL.md](VERCEL.md) for deploying this branch to Vercel with Turso.
