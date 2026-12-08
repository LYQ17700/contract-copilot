// Pod2 服务骨架（5182）：/health、/api/analyze、/api/report、/api/audit 等。
// 只做 HTTP 层：参数收敛、错误码映射、CORS、静态与只读数据接口；
// 业务编排在 service.mjs，契约校验在 contract.mjs。
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { analyzeContract, serviceInfo, mockResponse } from './service.mjs';
import { loadKb, kbMeta } from './kb.mjs';
import { loadRules } from './agent.mjs';
import { readAudit, sanitizeLog } from './trust.mjs';
import { SYSTEM_PROMPT } from './prompts.mjs';
import { llmConfig } from './llm.mjs';
import { dependencyReport } from '../deps.mjs';
import { parseDocument } from '../pod1/parse.mjs';
import { ContractError, CONTRACT_VERSION, errorBody } from './contract.mjs';
import { loadEnvFile } from '../env.mjs';

// 入口负责加载 .env（项目根目录，已被 .gitignore 忽略）；模块本身只读 process.env。
loadEnvFile();

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DATA = path.join(ROOT, 'data');
const OUT = path.join(ROOT, 'outputs');
const MAX_BYTES = 12 * 1024 * 1024;
const PORT = Number(process.env.POD2_PORT || 5182);
const startedAt = Date.now();

function send(res, status, body, headers = {}) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body, null, 2), 'utf8');
  res.writeHead(status, {
    'content-length': payload.length,
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type, x-pod2-mode, x-request-id',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'x-pod2-contract': CONTRACT_VERSION,
    ...headers
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BYTES) {
        reject(new ContractError('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function parseMultipart(buffer, contentType) {
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || '');
  if (!match) throw new ContractError('INVALID_REQUEST', '缺少 multipart boundary');
  const boundary = Buffer.from('--' + (match[1] || match[2]));
  const parts = [];
  let cursor = buffer.indexOf(boundary);
  while (cursor >= 0) {
    const start = cursor + boundary.length + 2;
    const next = buffer.indexOf(boundary, start);
    if (next < 0) break;
    const slice = buffer.subarray(start, next - 2);
    const split = slice.indexOf('\r\n\r\n');
    if (split > 0) {
      const head = slice.subarray(0, split).toString('utf8');
      const name = /name="([^"]*)"/i.exec(head)?.[1] || '';
      const filename = /filename="([^"]*)"/i.exec(head)?.[1];
      parts.push({ name, filename, data: slice.subarray(split + 4) });
    }
    cursor = next;
  }
  return parts;
}

function modeOf(req, url) {
  const fromQuery = (url.searchParams.get('mode') || '').toLowerCase();
  const fromHeader = String(req.headers['x-pod2-mode'] || '').toLowerCase();
  const fallback = String(process.env.POD2_MODE || '').toLowerCase();
  const mode = fromQuery || fromHeader || fallback || 'real';
  if (!['mock', 'real'].includes(mode)) throw new ContractError('INVALID_REQUEST', 'mode 只能是 mock 或 real');
  return mode;
}

async function handleAnalyze(req, res, url) {
  const mode = modeOf(req, url);
  const type = String(req.headers['content-type'] || '');
  const body = await readBody(req);
  let input;

  if (type.includes('multipart/form-data')) {
    const parts = parseMultipart(body, type);
    const file = parts.find((p) => p.name === 'file' && p.filename);
    const textPart = parts.find((p) => p.name === 'text');
    const requestId = parts.find((p) => p.name === 'requestId')?.data.toString('utf8').trim() || String(req.headers['x-request-id'] || '') || undefined;
    if (file && file.data.length) {
      if (mode === 'mock') {
        // mock 不解析文件，直接按文件名返回固定结构，保证前端不被解析依赖卡住
        return send(res, 200, await analyzeContract({ text: '（mock）' + file.filename, filename: file.filename, requestId }, { mode: 'mock' }));
      }
      let parsed;
      try {
        parsed = await parseDocument({ buffer: file.data, filename: file.filename });
      } catch (error) {
        throw new ContractError('POD1_PARSE_FAILED', '文件解析失败：' + error.message, '本机缺少 pdfjs-dist / jszip 时请改用文本入参，或设置 CONTRACT_COPILOT_NODE_MODULES');
      }
      if (!parsed.text || !parsed.text.trim()) throw new ContractError('EMPTY_EXTRACTION', '文件解析成功但没有文字（可能是扫描件）');
      input = { text: parsed.text, filename: parsed.filename, clauses: parsed.clauses, requestId, pageCount: parsed.pageCount };
    } else if (textPart && textPart.data.length) {
      input = { text: textPart.data.toString('utf8'), filename: 'pasted.txt', requestId };
    } else {
      throw new ContractError('INVALID_REQUEST', '未收到 file 或 text 字段');
    }
  } else {
    let json;
    try {
      json = JSON.parse(body.toString('utf8') || '{}');
    } catch {
      throw new ContractError('INVALID_JSON');
    }
    input = {
      text: json.text,
      filename: json.filename,
      clauses: json.clauses,
      requestId: json.requestId || String(req.headers['x-request-id'] || '') || undefined,
      schemaVersion: json.schemaVersion
    };
  }

  const payload = await analyzeContract(input, { mode });
  return send(res, 200, payload);
}

function reportFile(id) {
  const safe = String(id || '').replace(/[^0-9a-zA-Z-]/g, '');
  if (!safe) throw new ContractError('INVALID_REQUEST', 'report 需要 id 参数');
  const file = path.join(OUT, safe + '.report.md');
  if (!fs.existsSync(file)) throw new ContractError('REPORT_NOT_FOUND', '找不到 runId=' + safe + ' 的报告');
  return { file, safe };
}

async function route(req, res) {
  const url = new URL(req.url, 'http://127.0.0.1');
  const t0 = Date.now();
  res.on('finish', () => {
    console.log(sanitizeLog(`[${new Date().toISOString()}] ${req.method} ${url.pathname}${url.search} ${res.statusCode} ${Date.now() - t0}ms`));
  });

  if (req.method === 'OPTIONS') return send(res, 204, '');
  if (url.pathname === '/health' || url.pathname === '/api/health') {
    const info = serviceInfo();
    return send(res, 200, {
      ...info,
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      deps: dependencyReport(),
      audit: { records: readAudit(200).length }
    });
  }
  if (url.pathname === '/api/analyze' && req.method === 'POST') return handleAnalyze(req, res, url);
  if (url.pathname === '/api/analyze') return send(res, 405, errorBody('INVALID_REQUEST', '请使用 POST /api/analyze', ''));
  if (url.pathname === '/api/report') {
    const { file, safe } = reportFile(url.searchParams.get('id'));
    return send(res, 200, fs.readFileSync(file), {
      'content-type': 'text/markdown; charset=utf-8',
      'content-disposition': 'attachment; filename="contract-report-' + safe + '.md"'
    });
  }
  if (url.pathname === '/api/audit') {
    const limit = Math.min(Number(url.searchParams.get('limit') || 20) || 20, 200);
    return send(res, 200, { records: readAudit(limit) });
  }
  if (url.pathname === '/api/kb') {
    return send(res, 200, JSON.parse(fs.readFileSync(path.join(DATA, 'kb_laws.json'), 'utf8')));
  }
  if (url.pathname === '/api/rules') return send(res, 200, loadRules());
  if (url.pathname === '/api/prompt') return send(res, 200, { system: SYSTEM_PROMPT, note: '离线演示不依赖大模型；设置 CONTRACT_COPILOT_LLM_KEY 后该提示词会被真实调用。' });
  if (url.pathname === '/api/samples') {
    const dir = path.join(DATA, 'samples');
    const samples = fs.readdirSync(dir).map((name) => ({ name, size: fs.statSync(path.join(dir, name)).size, kind: path.extname(name).replace('.', '') }));
    return send(res, 200, { samples });
  }
  if (url.pathname === '/api/sample') {
    const name = String(url.searchParams.get('name') || '');
    const file = path.join(DATA, 'samples', path.basename(name));
    if (!fs.existsSync(file)) throw new ContractError('REPORT_NOT_FOUND', '样例不存在');
    return send(res, 200, fs.readFileSync(file), { 'content-type': 'application/octet-stream' });
  }
  if (url.pathname === '/') {
    return send(res, 200, {
      service: 'pod2-contract-service',
      contract: CONTRACT_VERSION,
      endpoints: ['GET /health', 'POST /api/analyze（JSON 或 multipart；?mode=mock 返回 fixture）', 'GET /api/report?id=', 'GET /api/audit?limit=', 'GET /api/kb', 'GET /api/rules', 'GET /api/samples', 'GET /api/sample?name='],
      docs: 'docs/pod2/contract.md',
      ui: '前端请走 5190（tools/serve_ui.mjs），5178 为原型对照链路'
    });
  }
  if (url.pathname === '/api/mock') {
    return send(res, 200, mockResponse({ text: 'mock', filename: 'mock.txt' }));
  }
  return send(res, 404, errorBody('REPORT_NOT_FOUND', '没有这个接口：' + url.pathname, '见 GET / 的接口清单'));
}

export function createServer() {
  loadKb();
  const server = http.createServer(async (req, res) => {
    try {
      await route(req, res);
    } catch (error) {
      if (error instanceof ContractError) {
        return send(res, error.status, errorBody(error.code, sanitizeLog(error.message), sanitizeLog(error.hint)));
      }
      console.error(sanitizeLog(error && (error.stack || error.message) ? error.stack || error.message : String(error), { singleLine: false }));
      return send(res, 500, errorBody('INTERNAL_ERROR', sanitizeLog(error.message), '查看服务端日志'));
    }
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createServer().listen(PORT, '127.0.0.1', () => {
    console.log('Pod2 服务骨架已启动 → http://127.0.0.1:' + PORT + '/health');
    console.log('契约版本：', CONTRACT_VERSION, '｜默认模式：', process.env.POD2_MODE || 'real', '｜超时：', process.env.POD2_TIMEOUT_MS || 20000, 'ms');
    console.log('依赖：', JSON.stringify(dependencyReport()));
    console.log('大模型：', llmConfig().enabled ? llmConfig().model : '未启用（离线规则引擎）');
  });
}
