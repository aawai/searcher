FROM node:26-alpine AS build

WORKDIR /app

RUN npm install -g pnpm@12.10.1

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
RUN pnpm install --frozen-lockfile

COPY src ./src
COPY web ./web
COPY scripts/build-server.ts ./scripts/build-server.ts

RUN pnpm run build \
    && rm -f /app/web/dist/bundle-report.json /app/web/dist/manifest.json /app/dist/*.js.map


FROM node:26-alpine AS runtime-deps

WORKDIR /app

RUN npm install -g pnpm@12.10.1

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
RUN pnpm install --prod --frozen-lockfile


FROM node:26-alpine AS runtime

WORKDIR /app

ENV NODE_ENV=production \
    PORT=34567 \
    DATABASE_PATH=/app/data/searcher.sqlite

COPY --from=runtime-deps /app/node_modules ./node_modules
COPY package.json ./package.json
COPY --from=build /app/dist ./dist
COPY drizzle ./drizzle
COPY --from=build /app/web/dist ./web/dist

# sharp 的 musl 原生模块需要 libstdc++。
RUN apk add --no-cache libstdc++ && mkdir -p /app/data && chown node:node /app/data

USER node

VOLUME ["/app/data"]
EXPOSE 34567

CMD ["node", "dist/main.js"]
