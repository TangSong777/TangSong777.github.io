#!/usr/bin/env node
/**
 * 页面截图 / 体检工具（基于 Chromium CDP）
 *
 * 板上 chromium 不支持 --headless（ozone platform headless 缺失），
 * 所以在 X display 里开一个有头实例，通过 CDP 控制它。
 *
 * 用法：
 *   node tools/ui-shot.mjs <url> <out.png> [选项]
 *
 * 选项：
 *   --w 1440          视口宽（默认 1440）
 *   --h 900           视口高（默认 900）
 *   --wait 2500       页面加载后额外等待（毫秒，默认 2500）
 *   --full            截整页（默认只截视口）
 *   --cookie "k=v;k2=v2"  注入 Cookie（用于 manager/console 等要登录的站点）
 *   --eval "<js>"     截图前在页面里执行一段 JS，打印返回值（体检用）
 *   --scroll 1200     截图前先滚动这么多像素（看吸顶元素）
 *   --json            只输出体检数据，不截图
 *
 * 示例：
 *   node tools/ui-shot.mjs https://blogs.yanghanlin.cn/ /tmp/home.png
 *   node tools/ui-shot.mjs http://127.0.0.1:4180/ /tmp/console.png --cookie "session=xxx"
 *   node tools/ui-shot.mjs https://blogs.yanghanlin.cn/ - --eval "document.title"
 */
import { spawn } from 'node:child_process';
import { writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';

const PORT = 9222;
const PROFILE = '/home/radxa/.cache/cdp-shot';
const BASE = `http://127.0.0.1:${PORT}`;

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
}

const url = process.argv[2];
const out = process.argv[3];
if (!url) {
  console.error('用法: node tools/ui-shot.mjs <url> <out.png> [--w 1440] [--h 900] [--wait 2500] [--full] [--cookie "..."] [--eval "js"] [--scroll N] [--json]');
  process.exit(2);
}

const W = Number(arg('w', 1440));
const H = Number(arg('h', 900));
const WAIT = Number(arg('wait', 2500));
const FULL = Boolean(arg('full', false));
const COOKIE = arg('cookie', null);
const EVAL = arg('eval', null);
const SCROLL = Number(arg('scroll', 0));
const JSON_ONLY = Boolean(arg('json', false));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function alive() {
  try {
    const r = await fetch(`${BASE}/json/version`, { signal: AbortSignal.timeout(1500) });
    return r.ok;
  } catch {
    return false;
  }
}

async function ensureBrowser() {
  if (await alive()) return false;
  await mkdir(PROFILE, { recursive: true });
  const child = spawn('chromium', [
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${PROFILE}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--hide-scrollbars',
    `--window-size=${W},${H}`,
    'about:blank',
  ], {
    env: { ...process.env, DISPLAY: process.env.DISPLAY || ':0' },
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    if (await alive()) return true;
  }
  throw new Error('chromium 起不来，检查 DISPLAY 与 9222 端口');
}

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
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
  async close() {
    try { await this.send('Target.closeTarget', {}); } catch { /* ignore */ }
    try { this.ws.close(); } catch { /* ignore */ }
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

async function main() {
  await ensureBrowser();

  // 创建 target（新版 Chromium 要求 PUT）
  const res = await fetch(`${BASE}/json/new?about:blank`, { method: 'PUT' });
  const target = await res.json();
  const cdp = await connect(target.webSocketDebuggerUrl);

  try {
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: W, height: H, deviceScaleFactor: 1, mobile: false,
    });

    if (COOKIE) {
      const parsed = String(COOKIE).split(';').filter(Boolean).map((p) => {
        const [name, ...rest] = p.split('=');
        return { name: name.trim(), value: rest.join('=').trim(), url };
      });
      await cdp.send('Network.enable');
      await cdp.send('Network.setCookies', { cookies: parsed });
    }

    await cdp.send('Page.navigate', { url });
    await sleep(WAIT);

    if (SCROLL > 0) {
      await cdp.send('Runtime.evaluate', {
        expression: `window.scrollTo(0, ${SCROLL}); null`,
        awaitPromise: true,
      });
      await sleep(600);
    }

    let evalResult = null;
    if (EVAL) {
      const r = await cdp.send('Runtime.evaluate', {
        expression: String(EVAL),
        returnByValue: true,
        awaitPromise: true,
      });
      evalResult = r.result?.value ?? r.result?.description ?? null;
    }

    // 顺手采集体检数据
    const probe = await cdp.send('Runtime.evaluate', {
      expression: `(() => {
        const de = document.documentElement;
        const overflowX = Math.max(0, de.scrollWidth - de.clientWidth);
        const imgsNoAlt = [...document.images].filter(i => !i.hasAttribute('alt')).length;
        const h1 = document.querySelectorAll('h1').length;
        const res = performance.getEntriesByType('resource');
        return {
          title: document.title,
          url: location.href,
          status: document.readyState,
          viewport: { w: innerWidth, h: innerHeight },
          docSize: { w: de.scrollWidth, h: de.scrollHeight },
          overflowX,
          imgs: document.images.length,
          imgsNoAlt,
          h1Count: h1,
          lang: de.lang || null,
          resources: res.length,
          transferKB: Math.round(res.reduce((a, r) => a + (r.transferSize || 0), 0) / 1024),
          errors: (window.__errs || []).slice(0, 10),
        };
      })()`,
      returnByValue: true,
    });
    const info = probe.result?.value || {};

    console.log(JSON.stringify({ ...info, eval: evalResult }, null, 2));

    if (!JSON_ONLY && out && out !== '-') {
      const shot = await cdp.send('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: FULL,
      });
      const buf = Buffer.from(shot.data, 'base64');
      await writeFile(out, buf);
      console.log(`\n[截图] ${out}  ${(buf.length / 1024).toFixed(1)} KB`);
    }
  } finally {
    await cdp.close();
  }
}

main().catch((err) => {
  console.error('[失败]', err.message);
  process.exit(1);
});
