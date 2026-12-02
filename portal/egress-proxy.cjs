'use strict';

const http = require('node:http');
const net = require('node:net');

const DEFAULT_ALLOWED_HOSTS = ['api.stripe.com', 'api.brevo.com'];
const HOST_PATTERN = /^(?=.{1,253}$)(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z]{2,63}$/i;

function parseAllowedHosts(value = DEFAULT_ALLOWED_HOSTS.join(',')) {
    const hosts = String(value).split(',').map(host => host.trim().toLowerCase());
    if (!hosts.length || hosts.some(host => !HOST_PATTERN.test(host))) {
        throw new Error('EGRESS_PROXY_ALLOWED_HOSTS muss eine Liste exakter DNS-Hostnamen sein.');
    }
    return new Set(hosts);
}

function createPortalEgressProxy({ allowedHosts = DEFAULT_ALLOWED_HOSTS, connectUpstream = (hostname, port) => net.connect({ host: hostname, port }), tunnelTimeoutMs = 10_000 } = {}) {
    const allowed = new Set([...allowedHosts].map(host => String(host).trim().toLowerCase()));
    if (!allowed.size || [...allowed].some(host => !HOST_PATTERN.test(host))) throw new Error('Egress-Allowlist enthält einen ungültigen Hostnamen.');
    const server = http.createServer((_request, response) => response.writeHead(405, { connection: 'close' }).end('Only allowlisted HTTPS CONNECT tunnels are supported.'));
    server.on('connect', (request, client, head) => {
        const authority = /^([a-z\d.-]+):(\d{1,5})$/i.exec(request.url || '');
        const hostname = authority?.[1].toLowerCase();
        const port = authority ? Number(authority[2]) : 0;
        if (request.headers['proxy-authorization'] || !hostname || port !== 443 || !allowed.has(hostname)) {
            client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
            return;
        }
        let upstream;
        try { upstream = connectUpstream(hostname, port); }
        catch { client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'); return; }
        const timeout = setTimeout(() => { client.destroy(); upstream.destroy(); }, tunnelTimeoutMs);
        timeout.unref();
        upstream.once('connect', () => {
            clearTimeout(timeout);
            client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
            if (head.length) upstream.write(head);
            upstream.pipe(client); client.pipe(upstream);
        });
        upstream.once('error', () => { clearTimeout(timeout); if (!client.destroyed) client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'); });
        client.once('close', () => { clearTimeout(timeout); upstream.destroy(); });
    });
    server.on('clientError', (_error, socket) => socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'));
    return server;
}

if (require.main === module) {
    const port = Number(process.env.EGRESS_PROXY_PORT || 3128);
    const server = createPortalEgressProxy({ allowedHosts: parseAllowedHosts(process.env.EGRESS_PROXY_ALLOWED_HOSTS) });
    server.listen(port, '0.0.0.0', () => console.log(`[Portal Egress] Listening on port ${port}`));
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close());
}

module.exports = { createPortalEgressProxy, parseAllowedHosts };
