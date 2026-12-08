# syntax=docker/dockerfile:1

FROM node:22-bookworm-slim AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable && apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

FROM deps AS build
COPY . .
RUN pnpm build

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
ENV PORT=3000
ENV HOST=0.0.0.0
ENV DATABASE_URL=/app/data/fediscrobble.db
ENV PUBLIC_ORIGIN=https://fediscrobble.snakepit.us
ENV ORIGIN=https://fediscrobble.snakepit.us

WORKDIR /app

# Create non-root user and persistent data directory
RUN groupadd --system fediscrobble && useradd --system --gid fediscrobble --home /app fediscrobble \
	&& mkdir -p /app/data && chown -R fediscrobble:fediscrobble /app

COPY --from=deps --chown=fediscrobble:fediscrobble /app/node_modules ./node_modules
COPY --from=build --chown=fediscrobble:fediscrobble /app/build ./build
COPY --chown=fediscrobble:fediscrobble package.json drizzle.config.ts ./
COPY --chown=fediscrobble:fediscrobble src/lib/server/db/schema.ts ./src/lib/server/db/schema.ts
COPY --chown=fediscrobble:fediscrobble deploy/entrypoint.sh ./deploy/entrypoint.sh
RUN chmod +x ./deploy/entrypoint.sh

USER fediscrobble
EXPOSE 3000
VOLUME ["/app/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
	CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/.well-known/fediscrobble').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["./deploy/entrypoint.sh"]
