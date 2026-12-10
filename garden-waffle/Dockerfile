FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production PORT=3000
COPY --chown=node:node package.json *.mjs ./
COPY --chown=node:node public public
RUN npm run build
RUN mkdir -p /app/data && chown node:node /app/data
CMD ["node","--import","./volume.mjs","server.mjs"]
