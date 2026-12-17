FROM node:24-bookworm-slim AS assets
WORKDIR /app
COPY package*.json ./
RUN npm ci --ignore-scripts
COPY web ./web
RUN npm run build

FROM node:24-bookworm-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts && mkdir /app/data && chown node:node /app/data
COPY src ./src
COPY agents ./agents
COPY cli ./cli
COPY database/sqlite ./database/sqlite
COPY --from=assets /app/web/public ./web/public
ENV CONTAINER_STATE=/app/data HOST=0.0.0.0 NODE_ENV=production TARGETS_FILE=data/targets.json
USER node
EXPOSE 8795
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:8795/api/health').then(r=>process.exit(r.ok?0:1))"
CMD ["node","src/server.js"]
