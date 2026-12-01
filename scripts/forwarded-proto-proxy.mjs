// Minimal local proxy for the isolated test server: forwards http://localhost:<from> to
// http://127.0.0.1:<to> and adds X-Forwarded-Proto: https so production-mode Secure session
// cookies are issued and accepted (wiki log para 196). Handles WebSocket upgrades too.
import http from 'node:http';
import net from 'node:net';

const [from, to] = process.argv.slice(2).map(Number);
const target = { host: '127.0.0.1', port: to };

const server = http.createServer((req, res) => {
  const headers = { ...req.headers, 'x-forwarded-proto': 'https', host: req.headers.host };
  const up = http.request({ ...target, method: req.method, path: req.url, headers }, (r) => {
    res.writeHead(r.statusCode || 502, r.headers);
    r.pipe(res);
  });
  up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end('proxy error'); });
  req.on('error', () => up.destroy());
  res.on('error', () => up.destroy());
  req.pipe(up);
});
server.on('upgrade', (req, socket, head) => {
  const up = net.connect(target.port, target.host, () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (const [k, v] of Object.entries({ ...req.headers, 'x-forwarded-proto': 'https' })) lines.push(`${k}: ${v}`);
    up.write(lines.join('\r\n') + '\r\n\r\n');
    if (head?.length) up.write(head);
    up.pipe(socket); socket.pipe(up);
  });
  // A closed browser tab gives EPIPE/ECONNRESET on either side; never let that kill the proxy.
  up.on('error', () => socket.destroy());
  socket.on('error', () => up.destroy());
  up.on('close', () => socket.destroy());
  socket.on('close', () => up.destroy());
});
server.on('clientError', (_err, socket) => socket.destroy());
process.on('uncaughtException', (err) => console.error('[proxy] ignored', err.code || err.message));
server.listen(from, '127.0.0.1', () => console.log(`[proxy] ${from} -> ${to} with X-Forwarded-Proto: https`));
