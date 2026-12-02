FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production EGRESS_PROXY_PORT=3128
COPY --chown=node:node portal/egress-proxy.cjs ./egress-proxy.cjs
USER node
EXPOSE 3128
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 CMD node -e "const s=require('node:net').connect(3128,'127.0.0.1',()=>s.end());s.on('error',()=>process.exit(1))"
CMD ["node", "/app/egress-proxy.cjs"]
