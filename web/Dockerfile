# The v2 front end, as it runs in production (infra/compose.prod.yml).
#
# The owner's programs are not in the image: their interfaces come from private
# repositories and are not in this one (see CLAUDE.md). On the server they are
# kept in a directory of their own, mounted read-only at /app/public/embedded;
# the home page lists the programs whose copy it finds there.

FROM node:22-slim AS build
WORKDIR /app
RUN npm install -g pnpm@11.29.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm build

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
COPY --from=build --chown=node:node /app ./
USER node
EXPOSE 3200
CMD ["node_modules/.bin/next", "start", "-p", "3200", "-H", "0.0.0.0"]
