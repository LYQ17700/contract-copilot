// Pod2 前端（5190）：静态页 + 反向代理。
//   /api/*（除 /api/v1）→ Pod2 服务 5182（原型同款接口：analyze/report/audit/kb）
//   /api/v1/*、/version、/__routes → Pod1 后端 5180（文档上传、解析、端到端分析）
// 前端只认「同源 /api」，因此 5178 的页面代码一行不用改；将来接后端文档流也只改路径前缀。
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB = path.join(ROOT, 'web');
const PORT = Number(process.env.POD2_UI_PORT || 5190);
const POD2 = new URL(process.env.POD2_UPSTREAM || 'http://127.0.0.1:5182');
const BACKEND = new URL(process.env.BACKEND_UPSTREAM || 'http://127.0.0.1:5180');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.md': 'text/markdown; charset=utf-8'
};

function sendJson(res, status, body, headers = {}) {
  const payload = Buffer.from(JSON.stringify(body, null, 2), 'utf8');
  res.writeHead(status, { 'content-length': payload.length, 'content-type': 'application/json; charset=utf-8', 'x-pod2-ui': '5190', ...headers });
  res.end(payload);
}

function proxy(req, res, target, label) {
  const upstream = http.request(
    {
      hostname: target.hostname,
      port: target.port,
      path: req.url,
      method: req.method,
      headers: { ...req.headers, host: target.host }
    },
    (up) => {
      res.writeHead(up.statusCode || 502, { ...up.headers, 'x-pod2-ui': '5190', 'x-pod2-upstream': label + ' ' + target.href });
      up.pipe(res);
    }
  );
  upstream.on('error', (error) => {
    sendJson(res, 502, {
      schemaVersion: '1.0',
      error: {
        code: 'UPSTREAM_UNAVAILABLE',
        message: label + '（' + target.href + '）不可达：' + error.message,
        hint: label === 'pod2' ? '先跑 node src/pod2/server.mjs（5182）' : '先在 backend 目录跑 node server.mjs（5180）',
        retryable: true
      }
    });
  });
  req.pipe(upstream);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname === '/health-ui') {
    return sendJson(res, 200, { ok: true, ui: 'pod2-ui', port: PORT, pod2: POD2.href, backend: BACKEND.href, root: WEB });
  }
  if (url.pathname === '/api/v1' || url.pathname.startsWith('/api/v1/') || url.pathname === '/version' || url.pathname === '/__routes') {
    return proxy(req, res, BACKEND, 'backend');
  }
  if (url.pathname.startsWith('/api/') || url.pathname === '/health') return proxy(req, res, POD2, 'pod2');
  const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
  const file = path.resolve(WEB, rel);
  if (!file.startsWith(WEB) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    return sendJson(res, 404, { error: { code: 'NOT_FOUND', message: '静态资源不存在：' + rel } });
  }
  const payload = fs.readFileSync(file);
  res.writeHead(200, { 'content-length': payload.length, 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'x-pod2-ui': '5190' });
  res.end(payload);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('Pod2 前端已启动 → http://127.0.0.1:' + PORT + '/');
  console.log('  /api/*     → Pod2 服务 ' + POD2.href);
  console.log('  /api/v1/*  → Pod1 后端 ' + BACKEND.href);
});
