# Hardened multi-stage build for XPR Sentinel.
# Runtime base = node:22-alpine pinned by IMMUTABLE DIGEST. Alpine gives a minimal OS surface
# (few CVEs, all apk-patchable); Node 22 provides the global WebSocket that SHIP requires.
# The runtime contains ONLY: the node binary, the app's production node_modules (pg, psl, zod),
# the compiled dist, and runtime data (config, migrations, fixtures). npm / npx / corepack and
# all dev dependencies are removed; OS packages are upgraded. The app starts directly with `node`.
ARG NODE_IMAGE=node:22-alpine@sha256:c610fcdfb1d5b4740dd70c284ed3cb16bb857e0f7166196e36a5501df7a3aa32

# ---- build stage: full deps (incl. dev) + TypeScript compile ----
FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# ---- prod-deps stage: production node_modules only (no dev deps, no build tools) ----
FROM ${NODE_IMAGE} AS proddeps
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

# ---- runtime stage: minimal, hardened ----
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
WORKDIR /app

# Upgrade OS packages to patched versions, then REMOVE the npm CLI + corepack and their bundled
# (vulnerable) dependencies — the app never invokes npm at runtime. Clean all caches.
RUN set -eux; \
    apk update; \
    apk upgrade --no-cache; \
    rm -rf /usr/local/lib/node_modules/npm \
           /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack; \
    rm -rf /root/.npm /tmp/* /var/cache/apk/*

# Production dependencies + compiled app + runtime data only.
COPY --from=proddeps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY config ./config
COPY migrations ./migrations
COPY fixtures ./fixtures

# Non-root runtime user (Alpine/BusyBox). Pin the UID to 999 to MATCH the existing evidence
# named-volume ownership (owner-write) so evidence writes keep working across the base-image
# change. (gid 999 is taken by 'ping' in Alpine; the group gid is irrelevant here since access
# is by owner uid, so we let the sentinel group take a free system gid.)
RUN addgroup -S sentinel \
    && adduser -S -u 999 -G sentinel sentinel \
    && mkdir -p /app/evidence && chown -R sentinel:sentinel /app
USER sentinel

EXPOSE 8080
# Liveness probe via the node binary (no npm required).
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node","-e","fetch('http://127.0.0.1:'+(process.env.XPR_API_PORT||8080)+'/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

CMD ["node", "dist/index.js"]
