# Open Recomp: plain Node, no runtime dependencies and no build step
# (Node runs the TypeScript directly).
#   docker build -t recomp --build-arg RECOMP_BUILD=$(git rev-parse --short=12 HEAD) .
# Self-host with docker-compose.yml (or deploy a prebuilt image with docker-compose.prebuilt.yml).
FROM node:24-bookworm-slim
WORKDIR /app
ARG RECOMP_BUILD=dev
ENV RECOMP_BUILD=$RECOMP_BUILD \
    NODE_ENV=production \
    PORT=3000 \
    RECOMP_DATA_DIR=/data
COPY --chown=node:node package.json ./
COPY --chown=node:node src ./src
COPY --chown=node:node static ./static
# The Android app's APK(s), offered at /download/recomp.apk (scripts/build-apk.sh).
COPY --chown=node:node downloads ./downloads
# The SQLite database and progress photos live here; a volume keeps them across deploys.
RUN mkdir -p /data && chown node:node /data
VOLUME /data
USER node
EXPOSE 3000
HEALTHCHECK --interval=60s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.ts"]
