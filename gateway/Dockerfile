# syntax=docker/dockerfile:1
# No runtime dependencies: Node runs the TypeScript sources directly (type stripping).
FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json ./
COPY src ./src
COPY scripts ./scripts
USER node
EXPOSE 8080
STOPSIGNAL SIGTERM
CMD ["node", "--disable-warning=ExperimentalWarning", "src/main.ts"]
