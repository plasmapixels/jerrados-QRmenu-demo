# For hosts that run containers (Railway, Fly.io, a VPS). Mount a volume at /data to keep the database.
FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY config ./config
COPY src ./src
RUN mkdir -p /data
ENV NODE_ENV=production DATABASE_FILE=/data/bot.db PORT=3000
EXPOSE 3000
CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.js"]
