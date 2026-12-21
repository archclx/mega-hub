FROM node:26-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY src src
COPY public public
ENV HOST=0.0.0.0 PORT=8787 DB_PATH=/data/hub.db
RUN mkdir /data && chown node:node /data
VOLUME /data
EXPOSE 8787
USER node
# robots.txt is served without a session, so it's a cheap liveness probe
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -qO /dev/null "http://127.0.0.1:${PORT}/robots.txt" || exit 1
CMD ["node", "--disable-warning=ExperimentalWarning", "src/main.js"]
