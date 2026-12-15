FROM node:24-alpine
WORKDIR /app
COPY --chown=node:node package.json .env.example ./
COPY --chown=node:node src src
COPY --chown=node:node test test
RUN mkdir /data && chown node /data
USER node
CMD ["node","src/service.js"]
