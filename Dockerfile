# syntax=docker/dockerfile:1.7
FROM node:26.13-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5 AS deps
WORKDIR /app
COPY package*.json ./
COPY scripts/prepare-nuxt.mjs ./scripts/prepare-nuxt.mjs
RUN npm ci --legacy-peer-deps

FROM node:26.13-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5 AS build
WORKDIR /app
ARG POSTHOG_PROJECT_ID=281423
ARG POSTHOG_HOST=https://eu.posthog.com
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ARG APP_VERSION=development
ARG ORBI_PROJECT=10
RUN --mount=type=secret,id=posthog_source_map_api_key,required=true \
    POSTHOG_SOURCE_MAP_API_KEY="$(cat /run/secrets/posthog_source_map_api_key)" \
    POSTHOG_PROJECT_ID="$POSTHOG_PROJECT_ID" \
    POSTHOG_HOST="$POSTHOG_HOST" \
    npm run build
# Les source maps vont aussi à Orbi (si sa clé secrète est fournie), puis
# sont retirées : elles n'entrent jamais dans l'image servie.
RUN --mount=type=secret,id=orbi_source_map_secret,required=false \
    ORBI_SECRET="$(cat /run/secrets/orbi_source_map_secret 2>/dev/null || true)" \
    ORBI_PROJECT="$ORBI_PROJECT" \
    node scripts/upload-orbi-sourcemaps.mjs --release "$APP_VERSION" --dir .output/public/_nuxt --prefix /_nuxt \
    && find .output -name '*.map' -type f -delete

FROM node:26.13-alpine@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5 AS runner
WORKDIR /app
ARG APP_VERSION=development
ARG APP_BUILD_TIME=unknown
ENV NODE_ENV=production
ENV APP_VERSION=$APP_VERSION
ENV APP_BUILD_TIME=$APP_BUILD_TIME
RUN apk add --no-cache typst font-liberation ffmpeg
COPY --chown=node:node --from=build /app/.output ./.output
COPY --chown=node:node --from=build /app/typst ./typst
USER node
EXPOSE 3000
CMD ["node", ".output/server/index.mjs"]
