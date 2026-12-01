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
  up.on('error', () => { res.writeHead(502); res.end('proxy error'); });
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
  up.on('error', () => socket.destroy());
});
server.listen(from, '127.0.0.1', () => console.log(`[proxy] ${from} -> ${to} with X-Forwarded-Proto: https`));
