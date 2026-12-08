#!/usr/bin/env node
/**
 * 按思源文档树顺序重排首页数据（history-site/source/js/siyuan-data.js）。
 *
 * 背景：import-siyuan-notes.mjs 的 order 来自「根文档正文链接顺序」，
 * 与思源笔记里文档树（listDocsByPath 的 sort 顺序）并不一致，
 * 导致首页各面板的文档列表顺序和思源里看到的不一样。
 *
 * 做法：调用思源内核 API 深度优先遍历（每个父目录按 sort 顺序），
 * 生成 url -> 前序号 映射，写回 siyuan-data.js 的 documents[].order。
 * 树里不存在的文档（如手工索引页）顺序号追加在最后。
 */
import fs from 'node:fs/promises';

const CONTAINER = process.env.SIYUAN_CONTAINER || 'http://127.0.0.1:6806';
const NOTEBOOK = process.env.HISTORY_NOTEBOOK_ID || '20261028212301-hv9o2vh';
const DATA_FILE = process.env.HISTORY_DATA_FILE || '/srv/blog/history-site/source/js/siyuan-data.js';
const CONF_FILE = process.env.SIYUAN_CONF_FILE || '/srv/siyuan/workspace/conf/conf.json';

const token = JSON.parse(await fs.readFile(CONF_FILE, 'utf8')).api?.token || null;
if (!token) throw new Error('思源 conf 中未找到 api.token');

async function api(endpoint, body) {
  const res = await fetch(CONTAINER + endpoint, {
    method: 'POST',
    headers: { Authorization: 'Token ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  if (json.code !== 0) throw new Error(endpoint + ': ' + json.msg);
  return json.data;
}

const order = [];
async function walk(path, names) {
  const data = await api('/api/filetree/listDocsByPath', { notebook: NOTEBOOK, path });
  for (const file of data.files || []) {
    order.push('/siyuan/' + [...names, file.name].join('/') + '/');
    if (file.subFileCount > 0) await walk(file.path, [...names, file.name]);
  }
}
await walk('/', []);

const PREFIX = 'window.SiyuanKnowledgeData = ';
const raw = await fs.readFile(DATA_FILE, 'utf8');
if (!raw.startsWith(PREFIX)) throw new Error('siyuan-data.js 格式不符');
const data = JSON.parse(raw.slice(PREFIX.length).replace(/;\s*$/, ''));

const index = new Map(order.map((url, i) => [url, i]));
let mapped = 0;
for (const doc of data.documents || []) {
  if (index.has(doc.url)) {
    doc.order = index.get(doc.url);
    mapped += 1;
  }
}
let next = order.length;
for (const doc of data.documents || []) {
  if (!index.has(doc.url)) {
    doc.order = next;
    next += 1;
  }
}

await fs.writeFile(DATA_FILE, PREFIX + JSON.stringify(data) + ';');

// 同时输出 url → 顺序 映射，供首页模板（index.ejs，读 site.data['home-order']）排序卡片列表
const HOME_ORDER_FILE = process.env.HOME_ORDER_FILE || '/srv/blog/history-site/source/_data/home-order.json';
const homeMap = {};
order.forEach((url, i) => { homeMap[url] = i; });
await fs.mkdir(HOME_ORDER_FILE.slice(0, HOME_ORDER_FILE.lastIndexOf('/')), { recursive: true });
await fs.writeFile(HOME_ORDER_FILE, JSON.stringify(homeMap, null, 1));
console.log(`[顺序] 思源树文档 ${order.length} 篇，映射 ${mapped}/${(data.documents || []).length}；home-order.json 已写`);
