/**
 * 把笔记 / 文章里的大图换成 WebP。
 *
 * 为什么不在构建时现转：GitHub Actions 只跑 `npm ci && npm run build`，
 * 没有 cwebp，装了也是每次重跑一遍。这里改成「预生成 + 构建期换引用」：
 * source/images 下同名 .webp 已经存在时才换，不存在就保持原样，
 * 所以没转过的图、外链图、emoji 图床都不会被误伤。
 *
 * 换法是直接改 src，不是 <picture>：webp 的浏览器支持率已经 97%+，
 * 为了 3% 的旧浏览器把每张图撑成三段标签不划算。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const MIN_BYTES = 100 * 1024; // 和转换脚本的阈值一致

let webpCache = null;

function collectWebp() {
  if (webpCache) return webpCache;
  webpCache = new Set();
  const root = path.join(hexo.base_dir, 'source', 'images');
  const walk = dir => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.webp')) {
        webpCache.add('/' + path.relative(path.join(hexo.base_dir, 'source'), full).split(path.sep).join('/'));
      }
    }
  };
  walk(root);
  return webpCache;
}

hexo.extend.filter.register('after_render:html', html => {
  if (!html.includes('.png')) return html;
  const webps = collectWebp();
  if (!webps.size) return html;
  let swapped = 0;
  const out = html.replace(/(<img\b[^>]*?\bsrc=")([^"]+?\.png)(")/gi, (m, head, src, tail) => {
    let decoded;
    try {
      decoded = decodeURI(src.startsWith('/') ? src : '/' + src);
    } catch (e) {
      return m;
    }
    const webp = decoded.replace(/\.png$/i, '.webp');
    if (!webps.has(webp)) return m;
    swapped++;
    return head + src.replace(/\.png(["']?)$/i, '.webp') + tail;
  });
  if (swapped) hexo.log.debug('[webp] 换了 ' + swapped + ' 处图片引用');
  return out;
});
