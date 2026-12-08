#!/usr/bin/env node
/**
 * 生成后重排首页 index.html 的文档列表（<ul class="home-list"> 内的 <li>），
 * 让每个面板里的文档顺序与思源文档树顺序一致。
 *
 * 不依赖 hexo after_generate filter（那个 filter 在当前的 hexo 版本里静默不生效），
 * 而是直接对 public/index.html 做字符串后处理；顺序取自 source/js/siyuan-data.js 的
 * documents[].order（由 fix-home-order.mjs 按思源树重写）。
 */
import fs from 'node:fs';

const DATA_FILE = process.env.HISTORY_DATA_FILE || '/srv/blog/history-site/source/js/siyuan-data.js';
const HOME_FILE = process.env.HISTORY_HOME_FILE || '/srv/blog/history-site/public/index.html';
const PREFIX = 'window.SiyuanKnowledgeData = ';

const raw = fs.readFileSync(DATA_FILE, 'utf8');
if (!raw.startsWith(PREFIX)) throw new Error('siyuan-data.js 格式不符');
const data = JSON.parse(raw.slice(PREFIX.length).replace(/;\s*$/, ''));
const orderOf = new Map((data.documents || []).map((doc) => [doc.url, doc.order]));

const decode = (value) => {
  try { return decodeURIComponent(value); } catch { return value; }
};

let html = fs.readFileSync(HOME_FILE, 'utf8');
let changed = 0;
html = html.replace(/<ul class="home-list">([\s\S]*?)<\/ul>/g, (all, inner) => {
  // 逐个 <li> 取 href/title——宽松匹配，避免属性顺序或嵌套结构差异导致条目被丢
  const items = [...inner.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((match) => {
    const body = match[1];
    const href = body.match(/href="([^"]+)"/);
    const url = href ? decode(href[1]) : '';
    return { url, order: orderOf.has(url) ? orderOf.get(url) : 1e9, raw: match[0] };
  });
  if (items.length < 2) return all;
  items.sort((a, b) => a.order - b.order);
  changed += 1;
  return '<ul class="home-list">\n      ' + items.map((item) => item.raw).join('\n      ') + '\n    </ul>';
});

fs.writeFileSync(HOME_FILE, html);
console.log(`[首页] 已按思源树顺序重排 ${changed} 个文档列表`);
