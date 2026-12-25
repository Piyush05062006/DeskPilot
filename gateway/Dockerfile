FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY db ./db
COPY src ./src
COPY public ./public
# Inside a container the app must accept connections from outside it.
ENV HOST=0.0.0.0
USER node
CMD ["node", "src/server.js"]
