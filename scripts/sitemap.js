/* 生成 sitemap.xml。
 *
 * 没有用 hexo-generator-sitemap：这个站的笔记页（source/siyuan/**）和它们的标签页
 * 都是构建期从思源导出的，数量随发布变化，遍历路由表比维护插件配置更省心，
 * 也顺带把中文路径按 URL 规则编码好（XML 里必须是百分号编码）。
 *
 * 时机说明：Hexo 的 after_generate 在「路由表刷新完、但 CLI 还没把文件写进 public」
 * 时触发，所以这里读 hexo.route.list() 而不是扫 public。写完的 sitemap.xml 不会被
 * 后续的路由写入覆盖（CLI 只写路由表里存在的文件）。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const SITE_ROOT = 'https://blogs.yanghanlin.cn';

// 标签/分类聚合页对搜索引擎价值不大，robots.txt 里也 Disallow 了，这里一并排除，
// 避免 sitemap 出现禁止抓取的地址。
const EXCLUDE_PREFIX = ['/tags/', '/categories/', '/siyuan/tags/'];

function toUrlPath(routePath) {
  if (routePath === 'index.html') return '/';
  const rel = routePath.replace(/\/?index\.html$/, '');
  return rel ? '/' + rel + '/' : '/';
}

function encodePath(urlPath) {
  return urlPath
    .split('/')
    .map(function (seg) {
      return seg ? encodeURIComponent(seg) : seg;
    })
    .join('/');
}

function escapeXml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

hexo.extend.filter.register('after_generate', function () {
  const routes = hexo.route
    .list()
    .filter(function (item) {
      return item === 'index.html' || /\/index\.html$/.test(item);
    })
    .sort();

  const today = new Date().toISOString().slice(0, 10);
  const seen = new Set();
  const rows = [];

  for (const routePath of routes) {
    const urlPath = toUrlPath(routePath);
    if (EXCLUDE_PREFIX.some(function (prefix) { return urlPath.indexOf(prefix) === 0; })) continue;
    if (seen.has(urlPath)) continue;
    seen.add(urlPath);

    let priority = '0.6';
    let changefreq = 'monthly';
    if (urlPath === '/') {
      priority = '1.0';
      changefreq = 'weekly';
    } else if (/^\/\d{4}\//.test(urlPath)) {
      priority = '0.9';
    } else if (urlPath.indexOf('/siyuan/') === 0) {
      priority = '0.8';
    }

    rows.push(
      '  <url>\n' +
      '    <loc>' + escapeXml(SITE_ROOT + encodePath(urlPath)) + '</loc>\n' +
      '    <lastmod>' + today + '</lastmod>\n' +
      '    <changefreq>' + changefreq + '</changefreq>\n' +
      '    <priority>' + priority + '</priority>\n' +
      '  </url>'
    );
  }

  const xml =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    rows.join('\n') + '\n</urlset>\n';

  const out = path.join(hexo.base_dir, 'public', 'sitemap.xml');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, xml, 'utf8');
  console.log('[sitemap] 已写入 %d 条 URL', seen.size);
});
