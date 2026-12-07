// 极简 .env 读取（零依赖）：只补全「尚未设置」的变量，不覆盖已有环境变量。
// 位置：项目根目录 .env（已在 .gitignore 中，不会被提交）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let loaded = false;

export function loadEnvFile(file = path.join(ROOT, '.env')) {
  if (loaded) return { file, filled: 0, skipped: true };
  loaded = true;
  if (!fs.existsSync(file)) return { file, filled: 0, missing: true };

  let filled = 0;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (value.length >= 2) {
      const q = value[0];
      if ((q === '"' || q === "'") && value.endsWith(q)) value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
      filled += 1;
    }
  }
  return { file, filled };
}

export const ENV_FILE = path.join(ROOT, '.env');
