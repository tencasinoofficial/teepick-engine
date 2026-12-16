# The engine has no npm dependencies; the image is Node plus package.json and src/.
# Base image pinned by digest (node:22-alpine). Reproducible: built with SOURCE_DATE_EPOCH = commit time and
# rewrite-timestamp (see .github/workflows/image.yml), so the same commit gives the same digest.
FROM node:22-alpine@sha256:0e1754758c2df4cfa3e68d59e2e1b7374bb7fd9ea6328eaaacf15cc934af8202

WORKDIR /app
COPY package.json ./
COPY src ./src

# Only public values live on the data disk (the log of opened rounds); it is encrypted with a key only the TEE gets.
RUN mkdir -p /data && chown -R node:node /data

ARG GIT_COMMIT=unknown
ENV ENGINE_COMMIT=$GIT_COMMIT

ENV NODE_ENV=production \
    ENGINE_MODE=dstack \
    ENGINE_HOST=0.0.0.0 \
    ENGINE_PORT=8790 \
    ENGINE_DATA=/data/

USER node
EXPOSE 8790
CMD ["node", "src/engine.js"]
