FROM node:22-alpine
WORKDIR /app
COPY package.json server.js hale.js ./
COPY src ./src
COPY cli ./cli
COPY public ./public
ENV NODE_ENV=production DATA_DIR=/data PORT=4319
# No VOLUME line: Railway refuses images that have one. Mount a volume or a disk at /data.
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 4319
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4319)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "--disable-warning=ExperimentalWarning", "server.js"]
