# PageKerner: a static browser app plus a tiny zero-dependency Node server (server.mjs).
# Nothing is built or installed at image time; the Typst compiler is already a vendored wasm file.
#
#   docker build -t pagekerner .
#   docker run --rm -p 8080:8080 pagekerner        # then open http://localhost:8080
#
# Coolify: build pack "Dockerfile", and set "Ports Exposes" to 8080 (or set PORT and match it).
FROM node:22-alpine

ENV NODE_ENV=production \
    PORT=8080

WORKDIR /app

# Only what the app needs at runtime. Tests, tools and notes stay out of the image.
COPY --chown=node:node package.json LICENSE README.md THIRD-PARTY-NOTICES.md server.mjs index.html ./
COPY --chown=node:node src ./src
COPY --chown=node:node vendor ./vendor

USER node
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"

CMD ["node", "server.mjs"]
