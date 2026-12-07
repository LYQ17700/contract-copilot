import { importBundle, bundleFile } from '../deps.mjs';

// Node 版 pdf.js 用 fs.readFile 读取这些资源，所以传目录路径（正斜杠 + 结尾斜杠），不是 URL。
const dirUrl = (name) => bundleFile('pdfjs-dist', name).split(String.fromCharCode(92)).join('/') + '/';

const CJK = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/;

/**
 * 兼容两种 pdfjs 构建：
 *   - Node 18+ / pdfjs 4.x：legacy/build/pdf.mjs（ESM）
 *   - Node 16 / pdfjs 2.x：legacy/build/pdf.js（UMD，动态 import 后挂在 default 上）
 * 项目目标是 Node 18+，但评审机 / 课程机常见 Node 16，这里保留回退，避免为了演示去升级系统 Node。
 */
async function loadPdfjs() {
  let lastError = null;
  for (const entry of ['pdfjs-dist/legacy/build/pdf.mjs', 'pdfjs-dist/legacy/build/pdf.js']) {
    try {
      const mod = await importBundle(entry);
      const lib = mod && typeof mod.getDocument === 'function' ? mod : (mod && mod.default) || {};
      if (typeof lib.getDocument === 'function') return lib;
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error('未找到可用的 pdfjs-dist 构建（需要 legacy/build/pdf.mjs 或 pdf.js）' + (lastError ? '：' + lastError.message : ''));
}

function joinRows(rows) {
  const lines = [];
  let current = null;
  for (const row of rows) {
    if (!current || Math.abs(current.y - row.y) > 3.5) {
      if (current) lines.push(current.text);
      current = { y: row.y, text: row.str, right: row.x + row.w };
      continue;
    }
    const gap = row.x - current.right;
    const needSpace = gap > 2.5 && !(CJK.test(current.text.slice(-1)) && CJK.test(row.str.charAt(0)));
    current.text += (needSpace ? ' ' : '') + row.str;
    current.right = row.x + row.w;
  }
  if (current) lines.push(current.text);
  return lines;
}

export async function extractPdf(buffer) {
  const { getDocument } = await loadPdfjs();
  const doc = await getDocument({
    data: new Uint8Array(buffer),
    cMapUrl: dirUrl('cmaps'),
    cMapPacked: true,
    // standardFontDataUrl / wasmUrl 只影响渲染，纯文本提取用不到；不传可以避开
    // pdfjs 2.x 缺少 FoxitSans.pfb 时的控制台告警。
    isEvalSupported: false,
    disableFontFace: true,
    // 只做文本提取：不渲染，也不让 pdfjs 为缺字体刷告警
    verbosity: 0
  }).promise;

  const pages = [];
  for (let num = 1; num <= doc.numPages; num += 1) {
    const page = await doc.getPage(num);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const rows = [];
    for (const item of content.items) {
      if (!('str' in item) || item.str.trim() === '') continue;
      rows.push({ y: item.transform[5], x: item.transform[4], w: item.width, str: item.str });
    }
    rows.sort((a, b) => b.y - a.y || a.x - b.x);
    pages.push({ page: num, height: Math.round(viewport.height), text: joinRows(rows).join('\n') });
  }
  const meta = await doc.getMetadata().catch(() => null);
  await doc.cleanup();
  return {
    engine: 'pdfjs-dist',
    pageCount: doc.numPages,
    title: meta?.info?.Title || '',
    text: pages.map((p) => p.text).join('\n')
  };
}