# The isolated TOTP runner of e2e/run.sh --phase totp (D145): the tests and Chromium, with no docker socket. It reaches the
# stack only through e2e/runner-forward.ts on its own loopback, which does not forward Kratos' public API.
FROM mcr.microsoft.com/playwright:v1.62.1-noble
COPY --from=oven/bun:1.3.14-slim@sha256:d56a2534ffd262e92c12fd3249d3924d296d97086da773f821d7d0477435ea04 /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /web
COPY package.json bun.lock ./
COPY apps/booskiff-web/package.json apps/booskiff-web/package.json
COPY apps/emumet-web/package.json apps/emumet-web/package.json
COPY apps/ui-catalog/package.json apps/ui-catalog/package.json
COPY apps/shuttlepub-web/package.json apps/shuttlepub-web/package.json
COPY packages ./packages
RUN bun install --frozen-lockfile --ignore-scripts
COPY apps/emumet-web/tsconfig.json ./apps/emumet-web/tsconfig.json
COPY apps/emumet-web/e2e ./apps/emumet-web/e2e
RUN mkdir /results && chown pwuser:pwuser /results
WORKDIR /web/apps/emumet-web
ENV HOME=/home/pwuser E2E_TOTP_RUNNER=1 E2E_REPORT_DIR=/results/report NODE_OPTIONS=--dns-result-order=ipv4first
USER pwuser
CMD ["bun", "e2e/runner-forward.ts", "--", "/web/apps/emumet-web/node_modules/.bin/playwright", "test", "--config", "e2e/playwright.config.ts", "--output", "/results/artifacts"]
