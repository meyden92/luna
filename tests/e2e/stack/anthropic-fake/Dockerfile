# The E2E stack's fake Anthropic service (docker-compose.e2e.yml).
# Same version as .bun-version.
FROM oven/bun:1.5.0-alpine
WORKDIR /fake
COPY server.ts ./
USER bun
CMD ["bun", "server.ts"]
