# Lifeboat backend: relayer + indexer + alerts + keeper + copilot behind one Bun server.
# Holds only the relayer's fee-paying testnet key (RELAYER_SECRET, set as a platform
# variable). It never sees user keys.
FROM oven/bun:1.4.2-slim
WORKDIR /app
ENV NODE_ENV=production

COPY package.json bun.lock tsconfig.json ./
COPY packages ./packages
COPY services ./services
COPY apps/web/package.json ./apps/web/package.json
RUN bun install --production --ignore-scripts

COPY deployments ./deployments

ENV PORT=8787 INDEXER_DB=/data/lifeboat-indexer.sqlite
RUN mkdir -p /data
EXPOSE 8787
CMD ["bun", "run", "services/api/src/server.ts"]
