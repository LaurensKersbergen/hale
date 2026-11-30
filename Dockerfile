FROM node:22-alpine
WORKDIR /app
COPY package.json server.js vitals.js ./
COPY src ./src
COPY public ./public
ENV NODE_ENV=production DATA_DIR=/data PORT=4319
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 4319
CMD ["node", "--disable-warning=ExperimentalWarning", "server.js"]
