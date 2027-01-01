# emumet-web BFF image of the real E2E (e2e/run.sh). It also runs the netns holder, the mock BFF, the fault
# proxy and the in-namespace helpers. The bundles (dist/) are built on the host by run.sh before this build.
# bun 1.3.14 or newer: 1.3.13 sends a POST again when a reused connection is closed, which breaks the fault tests.
FROM oven/bun:1.3.14-slim@sha256:d56a2534ffd262e92c12fd3249d3924d296d97086da773f821d7d0477435ea04
WORKDIR /web
COPY package.json bun.lock ./
COPY apps/booskiff-web/package.json apps/booskiff-web/package.json
COPY apps/emumet-web/package.json apps/emumet-web/package.json
COPY apps/ui-catalog/package.json apps/ui-catalog/package.json
COPY apps/shuttlepub-web/package.json apps/shuttlepub-web/package.json
COPY packages ./packages
RUN bun install --frozen-lockfile --ignore-scripts
COPY apps/emumet-web/index.ts ./apps/emumet-web/index.ts
COPY apps/emumet-web/bff ./apps/emumet-web/bff
COPY apps/emumet-web/openapi ./apps/emumet-web/openapi
COPY apps/emumet-web/dist ./apps/emumet-web/dist
COPY apps/emumet-web/e2e/fault-proxy.ts apps/emumet-web/e2e/fb0.ts apps/emumet-web/e2e/kratos-inside.ts ./apps/emumet-web/e2e/
WORKDIR /web/apps/emumet-web
CMD ["bun", "index.ts"]
