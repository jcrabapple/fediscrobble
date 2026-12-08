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
ENV PORT=3042
ENV HOST=0.0.0.0
ENV BODY_SIZE_LIMIT=12M
ENV DATABASE_URL=/app/data/fediscrobble.db
ENV PUBLIC_ORIGIN=https://fediscrobble.app
ENV ORIGIN=https://fediscrobble.app

WORKDIR /app

# Prepare persistent data directory owned by built-in non-root `node` user (UID 1000)
RUN mkdir -p /app/data && chown -R node:node /app/data

COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/build ./build
COPY package.json drizzle.config.ts ./
COPY src/lib/server/db/schema.ts ./src/lib/server/db/schema.ts
COPY deploy/entrypoint.sh ./deploy/entrypoint.sh
RUN chmod 755 ./deploy/entrypoint.sh

USER node
EXPOSE 3042
VOLUME ["/app/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
	CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3042) + '/.well-known/fediscrobble').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["./deploy/entrypoint.sh"]
