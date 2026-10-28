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

COPY --from=builder --chown=bun:bun /app/package.json ./package.json
COPY --from=builder --chown=bun:bun /app/node_modules ./node_modules
COPY --from=builder --chown=bun:bun /app/.next ./.next
COPY --from=builder --chown=bun:bun /app/public ./public
COPY --from=builder --chown=bun:bun /app/next.config.mjs ./next.config.mjs
# Seed/bun scripts import lib/ modules that use the "@/" alias; jsconfig.json
# is what makes those paths resolve outside the Next.js compiler.
COPY --from=builder --chown:bun:bun /app/jsconfig.json ./jsconfig.json
COPY --from=builder --chown=bun:bun /app/scripts ./scripts
COPY --from=builder --chown=bun:bun /app/lib ./lib
COPY --from=builder --chown=bun:bun /app/models ./models

USER bun

EXPOSE 3000

CMD ["bun", "run", "start"]
