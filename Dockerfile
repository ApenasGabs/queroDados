FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev --prefer-offline || npm install --omit=dev
COPY src ./src
EXPOSE 3014
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD wget -qO- http://127.0.0.1:3014/healthz || exit 1
CMD ["node", "src/server.js"]
