# Бэкенд: Node 20 + pm2-runtime (кластер из CLUSTER_INSTANCES процессов, как раньше под pm2).
# HEALTHCHECK бьёт в /healthz (вне /api и его rate-limit): любой ответ <500 = процесс жив.
FROM node:20-bookworm-slim

ENV NODE_ENV=production
WORKDIR /app

RUN npm install -g pm2@6 && npm cache clean --force && chown node:node /app
USER node

# Зависимости отдельным слоем. Dev-зависимости оставляем: в них prisma CLI для migrate deploy.
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --include=dev && npm cache clean --force

COPY --chown=node:node . .
# prisma.config.cjs требует URL даже для generate — подставляем заглушки только на время сборки
RUN DATABASE_URL=postgresql://x:x@localhost/x SHADOW_DATABASE_URL=postgresql://x:x@localhost/x npx prisma generate

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))"

CMD ["pm2-runtime", "ecosystem.config.js"]
