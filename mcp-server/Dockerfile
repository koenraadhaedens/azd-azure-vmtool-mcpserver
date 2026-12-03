FROM node:20-alpine

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY index.js azure.js auth.js http.js ./

EXPOSE 80

CMD ["node", "index.js"]
