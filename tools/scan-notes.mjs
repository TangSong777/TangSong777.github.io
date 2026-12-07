#!/usr/bin/env node
/**
 * 批量体检笔记页（一个 CDP 连接里循环导航，比每次起浏览器快一个数量级）
 *
 * 用法（在板上跑，需 DISPLAY=:0 与 9222 上有 chromium）：
 *   node tools/scan-notes.mjs <baseUrl> <页面清单> [--w 390] [--h 844] [--mobile] [--limit N]
 *
 * 「页面清单」可以是目录（递归找 index.html，转成相对路径），
 * 也可以是 JSON 数组文件。一次 CDP 连接里循环导航，72 页约 3 分钟。
 *
 * 检查项：横向溢出、表格被压扁、懒加载之外的真破图、图片超宽、
 *         长串撑破容器、h1 数量、控制台报错。
 *
 * 示例：
 *   node tools/scan-notes.mjs https://blogs.yanghanlin.cn/siyuan/ public/siyuan --w 390 --h 844 --mobile
 */
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

const PORT = 9222;
const BASE = `http://127.0.0.1:${PORT}`;
const PROFILE = '/home/radxa/.cache/cdp-scan';

const argv = process.argv.slice(2);
function arg(name, def) {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return def;
  const v = argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
}

const baseUrl = argv[0];
const pagesFile = argv[1];
const W = Number(arg('w', 1440));
const H = Number(arg('h', 900));
const MOBILE = Boolean(arg('mobile', false));
const LIMIT = Number(arg('limit', 0));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function alive() {
  try {
    const r = await fetch(`${BASE}/json/version`, { signal: AbortSignal.timeout(1500) });
    return r.ok;
  } catch {
    return false;
  }
}

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
        return;
      }
      if (msg.method && this.listeners.has(msg.method)) {
        for (const fn of this.listeners.get(msg.method)) fn(msg.params);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP 超时: ${method}`));
        }
      }, 30000);
    });
  }
  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
    return () => {
      const arr = this.listeners.get(method) || [];
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    };
  }
}

async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', () => reject(new Error('WebSocket 连接失败')), { once: true });
    setTimeout(() => reject(new Error('WebSocket 连接超时')), 10000);
  });
  return new CDP(ws);
}

const CHECK = String.raw`(function(){
  var de = document.documentElement;
  var body = document.querySelector('.post-body');
  var out = { ox: de.scrollWidth - de.clientWidth };

  // 真表格（排除代码块行号表）被压扁：3 列以上但首列挤到 60px 以内且容器没横向溢出
  var squished = [];
  document.querySelectorAll('.post-body table').forEach(function(t){
    if (t.closest('figure.highlight')) return;
    var cols = t.rows[0] ? t.rows[0].cells.length : 0;
    if (cols < 3) return;
    var first = t.rows[0].cells[0];
    var w = first ? first.getBoundingClientRect().width : 0;
    var p = t.parentElement;
    var cw = p ? p.clientWidth : 0;
    var sw = p ? p.scrollWidth : 0;
    if (w < 60 && sw <= cw) squished.push({ cols: cols, colW: Math.round(w), cw: cw, text: (first ? first.textContent : '').trim().slice(0, 20) });
  });
  if (squished.length) out.squished = squished;

  // 图片：只把「已加载完但解码失败」算破图（懒加载未触发的 complete 是 false，不能算）
  var broken = [], over = 0;
  document.querySelectorAll('.post-body img').forEach(function(im){
    if (im.complete && im.naturalWidth === 0) broken.push(im.getAttribute('src').split('/').pop());
    if (body && im.getBoundingClientRect().width > body.clientWidth + 2) over++;
  });
  if (broken.length) out.brokenImg = broken.slice(0, 5);
  if (over) out.overImg = over;

  // 长英文串 / 长 URL 撑破容器（只看真正露在外面的）
  if (body) {
    var wide = [];
    body.querySelectorAll('p, li, td, h1, h2, h3').forEach(function(el){
      if (el.closest('figure.highlight')) return;
      if (el.scrollWidth > el.clientWidth + 4 && el.getBoundingClientRect().right > de.clientWidth + 2) {
        wide.push({ tag: el.tagName.toLowerCase(), w: Math.round(el.getBoundingClientRect().width), text: (el.textContent || '').trim().slice(0, 24) });
      }
    });
    if (wide.length) out.wideText = wide.slice(0, 4);
  }

  out.h1 = document.querySelectorAll('h1').length;
  out.title = (document.querySelector('.post-title') || {}).textContent || '';
  return JSON.stringify(out);
})()`;

async function listPages(root) {
  const out = [];
  async function walk(dir, prefix) {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(path.join(dir, entry.name), rel);
      else if (entry.name === 'index.html') out.push(prefix);
    }
  }
  await walk(root, '');
  return out.filter(Boolean).sort();
}

async function loadPages(target) {
  try {
    const stat = await readFile(target, 'utf8').then((raw) => ({ raw }));
    const parsed = JSON.parse(stat.raw);
    if (Array.isArray(parsed)) return parsed;
  } catch { /* 不是 JSON，当目录处理 */ }
  return listPages(target);
}

async function main() {
  const pages = await loadPages(pagesFile);
  const list = LIMIT > 0 ? pages.slice(0, LIMIT) : pages;
  if (!(await alive())) {
    console.error('chromium 没在 9222 上跑，先用 ui-shot 或手动拉起');
    process.exit(2);
  }

  const res = await fetch(`${BASE}/json/new?about:blank`, { method: 'PUT' });
  const target = await res.json();
  const cdp = await connect(target.webSocketDebuggerUrl);

  const errors = [];
  cdp.on('Runtime.exceptionThrown', (p) => {
    errors.push((p.exceptionDetails && p.exceptionDetails.text) || 'exception');
  });
  cdp.on('Runtime.consoleAPICalled', (p) => {
    if (p.type === 'error') errors.push((p.args || []).map((a) => a.value || a.description || '').join(' '));
  });

  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Network.clearBrowserCache');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: W, height: H, deviceScaleFactor: 1, mobile: MOBILE,
  });

  const rows = [];
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    const url = baseUrl + encodeURI(p) + '/';
    errors.length = 0;

    let loaded = false;
    const off = cdp.on('Page.loadEventFired', () => { loaded = true; });
    try {
      await cdp.send('Page.navigate', { url });
    } catch {
      off();
      rows.push({ page: p, navFail: true });
      continue;
    }
    const t0 = Date.now();
    while (!loaded && Date.now() - t0 < 15000) await sleep(60);
    off();
    await sleep(500);
    // 滚到底再滚回，触发 loading="lazy" 的图片，避免把未加载误判成破图
    try {
      await cdp.send('Runtime.evaluate', {
        expression: '(function(){var h=document.body.scrollHeight;window.scrollTo(0,h);return h;})()',
        returnByValue: true,
      });
      await sleep(700);
      await cdp.send('Runtime.evaluate', {
        expression: '(function(){window.scrollTo(0,0);return 1;})()',
        returnByValue: true,
      });
      await sleep(200);
    } catch { /* ignore */ }
    await sleep(400);

    let data = {};
    try {
      const r = await cdp.send('Runtime.evaluate', { expression: CHECK, returnByValue: true, awaitPromise: false });
      data = JSON.parse(r.result.value);
    } catch (e) {
      data = { evalFail: String(e).slice(0, 80) };
    }
    data.page = p;
    if (errors.length) data.errors = errors.slice(0, 3);
    rows.push(data);
    process.stderr.write(`\r${i + 1}/${list.length}   `);
  }
  process.stderr.write('\n');

  const bad = rows.filter((r) => r.ox > 2 || r.squished || r.brokenImg || r.overImg || r.preOver || r.preNoScroll || r.wideText || r.errors || r.evalFail || r.navFail);
  console.log(JSON.stringify({ total: rows.length, badCount: bad.length, bad, ok: rows.length - bad.length }, null, 2));

  try { await cdp.send('Target.closeTarget', { targetId: target.id }); } catch { /* ignore */ }
  try { cdp.ws.close(); } catch { /* ignore */ }
}

main().catch((e) => {
  console.error('FATAL', e);
  process.exit(1);
});
