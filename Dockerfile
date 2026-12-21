# Image unique : frontend (React/Vite, buildé en statique) + backend (Fastify),
# servis depuis le même process/port — l'architecture "/api" de l'app suppose une
# seule origine (pas de CORS, cookie de session SameSite=Strict).

FROM node:22-alpine AS web-build
WORKDIR /app/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
# Calculs du roadbook partagés avec le serveur (importés par web/src/lib/roadbook.ts).
COPY src/shared /app/src/shared
# Le code partagé (src/shared) importe des dépendances (zod) : depuis /app/src/shared, Node
# les cherche dans /app/node_modules, qui n'existe pas dans cette étape. On y relie celles
# de l'interface (mêmes versions) pour que la construction trouve les mêmes modules qu'en local.
RUN ln -s /app/web/node_modules /app/node_modules
RUN npm run build

FROM node:22-alpine AS backend-build
RUN apk add --no-cache openssl
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY prisma ./prisma
RUN npx prisma generate
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

FROM node:22-alpine
# OCR des confirmations scannées ou en capture d'écran (Mon dossier) : tesseract + poppler.
RUN apk add --no-cache openssl tesseract-ocr tesseract-ocr-data-fra tesseract-ocr-data-eng tesseract-ocr-data-spa poppler-utils
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci
COPY prisma ./prisma
RUN npx prisma generate

COPY --from=backend-build /app/dist ./dist
COPY --from=web-build /app/web/dist ./web/dist

# /app/data est monté en volume (voir docker-compose.yml) : la base SQLite doit
# survivre aux mises à jour de l'image, donc jamais dans une couche de l'image.
RUN mkdir -p /app/data

# En fin de fichier : changer de version n'invalide que cette couche, pas le cache
# des étapes de build au-dessus.
ARG APP_VERSION=dev
ENV APP_VERSION=$APP_VERSION

EXPOSE 3001

# "prisma migrate deploy" est idempotent : sans danger de le relancer à chaque démarrage.
CMD ["sh", "-c", "npx prisma migrate deploy && node dist/server.js"]
