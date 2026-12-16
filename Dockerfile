FROM node:20-alpine

ENV NODE_ENV=production \
    PORT=7000 \
    HOST=0.0.0.0

WORKDIR /app

COPY package.json ./
COPY src ./src

EXPOSE 7000

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/index.js"]
