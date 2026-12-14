FROM node:22-bookworm-slim AS builder

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    git \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/denoise-oidn/package.json ./packages/denoise-oidn/package.json

RUN npm ci --ignore-scripts

COPY config ./config
COPY src ./src
COPY scripts ./scripts
COPY bin ./bin
COPY assets ./assets
COPY skills ./skills
COPY docs ./docs
COPY licenses ./licenses
COPY packages ./packages
COPY LICENSE README.md THIRD-PARTY-NOTICES.md ./

RUN npm run build:lib

FROM node:22-bookworm-slim AS runtime

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    chromium \
  && rm -rf /var/lib/apt/lists/* \
  && useradd -m -s /bin/sh crucible

WORKDIR /app

COPY package.json LICENSE THIRD-PARTY-NOTICES.md ./
COPY bin ./bin
COPY assets/looks ./assets/looks
COPY assets/wasm ./assets/wasm
COPY skills ./skills
COPY docs ./docs
COPY --from=builder /app/build ./build

RUN npm install --no-save --omit=dev --ignore-scripts --no-audit --no-fund playwright-core@1.65.1 \
  && chown -R crucible:crucible /app

USER crucible

ENV CRUCIBLE_CHROME_ARGS="--no-sandbox --disable-dev-shm-usage"

ENTRYPOINT ["node", "bin/crucible-mcp.mjs"]
CMD ["--backend", "cpu", "--browser", "/usr/bin/chromium", "--memory", "192"]
