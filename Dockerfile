FROM node:22-alpine
WORKDIR /app
COPY package.json server.js server.json hale.js ./
COPY src ./src
COPY cli ./cli
COPY public ./public
# The privacy statement, the terms and the security page, which the server shows itself.
COPY docs/privacy.md docs/terms.md docs/security.md ./docs/
ENV NODE_ENV=production DATA_DIR=/data PORT=4319 HALE_DROP_TO=node
# No VOLUME line: Railway refuses images that have one. Mount a volume or a disk at /data.
# No USER line either: the server starts as root so it can take a disk that a host mounted
# as root, gives /data to the user "node", and continues as that user (src/privileges.js).
RUN mkdir /data && chown node:node /data
EXPOSE 4319
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4319)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "--disable-warning=ExperimentalWarning", "server.js"]
