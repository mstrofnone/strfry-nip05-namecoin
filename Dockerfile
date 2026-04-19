# Multi-stage build: tiny runtime, non-root user.
FROM node:20-alpine AS build
WORKDIR /app
COPY package.json ./
# No runtime deps today — this just normalizes package-lock placement for later.
RUN npm install --omit=dev --no-audit --no-fund || true
COPY src ./src
COPY bin ./bin

FROM node:20-alpine AS runtime
RUN addgroup -S app && adduser -S app -G app
WORKDIR /app
COPY --from=build /app /app
USER app

ENV PORT=8787 \
    BIND_ADDR=0.0.0.0 \
    LOG_LEVEL=info

EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O- http://127.0.0.1:${PORT}/healthz || exit 1

ENTRYPOINT ["node", "/app/bin/strfry-nip05-namecoin.js"]
