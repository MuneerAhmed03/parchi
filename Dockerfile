FROM node:22.22.0-alpine AS builder

RUN npm install --global pnpm@9.15.9


WORKDIR /app

COPY pnpm-lock.yaml package.json ./
RUN pnpm install --frozen-lockfile

COPY tsconfig.json ./
COPY src ./src

RUN pnpm build

FROM node:22.22.0-alpine AS production

RUN npm install --global pnpm@9.15.9

WORKDIR /app

COPY pnpm-lock.yaml package.json ./
RUN pnpm install --frozen-lockfile --prod

COPY --from=builder /app/dist ./dist


ENV NODE_ENV=production
ENV PORT=8082

EXPOSE 8082

USER node
CMD ["node", "dist/index.js"]
