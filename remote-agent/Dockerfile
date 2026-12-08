# syntax=docker/dockerfile:1.7
FROM node:22-alpine AS builder
WORKDIR /app
RUN corepack enable pnpm
COPY package.json tsconfig.json pnpm-lock.yaml* ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    if [ -f pnpm-lock.yaml ]; then \
      pnpm install --frozen-lockfile --store-dir=/pnpm/store; \
    else \
      pnpm install --store-dir=/pnpm/store; \
    fi
COPY server.ts ./
RUN pnpm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
RUN corepack enable pnpm
COPY --chown=node:node package.json pnpm-lock.yaml* ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    if [ -f pnpm-lock.yaml ]; then \
      pnpm install --prod --frozen-lockfile --store-dir=/pnpm/store; \
    else \
      pnpm install --prod --store-dir=/pnpm/store; \
    fi
COPY --from=builder --chown=node:node /app/dist ./dist
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8787
CMD ["node", "dist/server.js"]
