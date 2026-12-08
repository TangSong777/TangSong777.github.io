#!/usr/bin/env node
/**
 * 把历史源文件中的思源块引用 [标签](siyuan://blocks/<id>) 转换成相对路径链接。
 * 由 sync-history.mjs 在「导出 → 导入」之间调用（原地修改 /srv/blog/history-source）。
 * 依赖 rock 端思源 API（127.0.0.1:6806）解析块 id → 所属文档 hpath。
 */
import fs from 'node:fs/promises';
import path from 'node:path';

const SOURCE = '/srv/blog/history-source';
const API = 'http://127.0.0.1:6806';
const ID_RE = /\[([^\]]+)\]\(siyuan:\/\/blocks\/(\d{14}-[a-z0-9]{7})\)/g;

async function token() {
  const conf = JSON.parse(await fs.readFile('/srv/siyuan/workspace/conf/conf.json', 'utf8'));
  return conf.api.token;
}

async function post(tok, p, body) {
  const res = await fetch(API + p, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Token ' + tok },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${p}`);
  return res.json();
}

async function walk(dir) {
  const out = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p)));
    else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}

const tok = await token();
const files = await walk(SOURCE);
const ids = new Set();
for (const f of files) {
  const text = await fs.readFile(f, 'utf8');
  for (const m of text.matchAll(ID_RE)) ids.add(m[2]);
}
console.log(`[链接] 引用块 ${ids.size} 个`);
if (!ids.size) process.exit(0);

// 块 id → 所属文档 hpath（root_id join）
const hpaths = new Map();
const list = [...ids];
for (let i = 0; i < list.length; i += 150) {
  const chunk = list.slice(i, i + 150);
  const inClause = chunk.map(id => `'${id}'`).join(',');
  const r = await post(tok, '/api/query/sql', {
    stmt: `SELECT b.id AS bid, d.hpath AS hpath FROM blocks b JOIN blocks d ON b.root_id = d.id WHERE b.id IN (${inClause}) LIMIT 1000`,
  });
  for (const row of r.data || []) hpaths.set(row.bid, row.hpath);
}
console.log(`[链接] 已解析 ${hpaths.size}/${ids.size}`);

let filesChanged = 0, links = 0, missing = 0;
for (const f of files) {
  let text = await fs.readFile(f, 'utf8');
  if (!text.includes('siyuan://blocks/')) continue;
  const relBase = path.dirname(f);
  text = text.replace(ID_RE, (m, label, id) => {
    const hp = hpaths.get(id);
    if (!hp) { missing++; return m; }
    const targetFile = path.join(SOURCE, hp.replace(/^\//, '') + '.md');
    const rel = path.relative(relBase, targetFile).replaceAll('\\', '/');
    if (!rel || rel.startsWith('..') === false && rel === path.basename(targetFile)) {
      // 同目录直接用文件名
    }
    links++;
    return `[${label}](${rel})`;
  });
  await fs.writeFile(f, text);
  filesChanged++;
}
console.log(`[链接] 转换 ${links} 条，文件 ${filesChanged} 个，未解析 ${missing}`);
