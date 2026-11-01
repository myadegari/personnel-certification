# --- Install dependencies and build the app ---
FROM oven/bun:1-alpine AS builder

WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
# Public demo builds set this to "true" to show the demo-accounts card on the
# login page; production builds get the default (false) and never ship it.
ARG NEXT_PUBLIC_DEMO_MODE=false
ENV NEXT_PUBLIC_DEMO_MODE=$NEXT_PUBLIC_DEMO_MODE
RUN bun run build

# --- Production image ---
FROM oven/bun:1-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1

# Standalone output carries server.js plus the traced runtime dependencies,
# so the image no longer ships the full node_modules tree.
COPY --from=builder --chown=bun:bun /app/.next/standalone ./
COPY --from=builder --chown=bun:bun /app/.next/static ./.next/static
COPY --from=builder --chown=bun:bun /app/public ./public
# Seed/bun scripts import lib/ modules that use the "@/" alias; jsconfig.json
# is what makes those paths resolve outside the Next.js compiler.
COPY --from=builder --chown=bun:bun /app/package.json ./package.json
# Scripts reuse lib/ modules (seed-demo, imports) whose imports are bundled
# into route chunks at runtime, so the standalone trace leaves these packages
# out. They are copied explicitly so `bun run seed:demo` works in the image.
COPY --from=builder --chown=bun:bun /app/node_modules/next ./node_modules/next
COPY --from=builder --chown=bun:bun /app/node_modules/exceljs ./node_modules/exceljs
COPY --from=builder --chown=bun:bun /app/node_modules/date-fns ./node_modules/date-fns
COPY --from=builder --chown=bun:bun /app/node_modules/date-fns-jalali ./node_modules/date-fns-jalali
COPY --from=builder --chown=bun:bun /app/node_modules/clsx ./node_modules/clsx
COPY --from=builder --chown=bun:bun /app/node_modules/tailwind-merge ./node_modules/tailwind-merge
COPY --from=builder --chown=bun:bun /app/node_modules/nodemailer ./node_modules/nodemailer
COPY --from=builder --chown=bun:bun /app/node_modules/react-date-object ./node_modules/react-date-object
COPY --from=builder --chown=bun:bun /app/node_modules/react-multi-date-picker ./node_modules/react-multi-date-picker
COPY --from=builder --chown=bun:bun /app/node_modules/react-element-popper ./node_modules/react-element-popper
COPY --from=builder --chown=bun:bun /app/node_modules/@aws-sdk/s3-request-presigner ./node_modules/@aws-sdk/s3-request-presigner
COPY --from=builder --chown=bun:bun /app/jsconfig.json ./jsconfig.json
COPY --from=builder --chown=bun:bun /app/scripts ./scripts
COPY --from=builder --chown=bun:bun /app/lib ./lib
COPY --from=builder --chown=bun:bun /app/models ./models

# Shared SQLite file mount (SQLITE_PATH=/data/app.db). A named volume inherits
# the ownership of the directory it covers, so the container user can create
# and migrate the database on first boot.
RUN mkdir -p /data && chown bun:bun /data

USER bun

ENV PORT=3000 \
    HOSTNAME=0.0.0.0

EXPOSE 3000

# seed:superadmin keeps first-boot admin creation; server.js is the
# standalone entrypoint (equivalent to `next start`).
CMD ["sh", "-c", "bun run seed:superadmin && bun server.js"]
