/* Custom assets injected without modifying the NexT theme package. */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const siteRoot = hexo.config.root || '/';

/**
 * 笔记里的截图大多是思源自动命名的 2026-06-03_15-32-08.png，导入后 alt 就是文件名。
 * 屏幕阅读器和图片加载失败时读出来的是一串时间戳，没有信息。
 *
 * 这里给这类图片补一个能读的 alt：取它前面最近的一个标题（h1–h6），
 * 拼成「章节标题 · 截图」。已经有像样 alt 的一律不动。
 */
function enrichNoteImageAlt(html) {
  const start = html.indexOf('<div class="post-body">');
  if (start < 0) return html;
  const head = html.slice(0, start);
  let body = html.slice(start);

  const heads = [];
  const hRe = /<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/g;
  let hm;
  while ((hm = hRe.exec(body))) {
    const text = hm[1]
      .replace(/<[^>]+>/g, '')
      .replace(/&[a-z#\d]+;/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (text) heads.push({ at: hm.index, text: text.slice(0, 36) });
  }
  if (!heads.length) return html;

  const altRe = /\balt="([^"]*)"/;
  body = body.replace(/<img\b[^>]*>/g, (tag, offset) => {
    const am = altRe.exec(tag);
    const alt = am ? am[1].trim() : '';
    const isAuto = !alt
      || /^\d{4}-\d{2}-\d{2}[_\d\-]*$/.test(alt)
      || /^[\w\-]+\.(png|jpe?g|gif|webp)$/i.test(alt);
    if (!isAuto) return tag;

    let label = '';
    for (const hd of heads) {
      if (hd.at < offset) label = hd.text;
      else break;
    }
    const next = label ? label + ' · 截图' : '笔记截图';
    return tag.replace(/\balt="[^"]*"/, 'alt="' + next.replace(/"/g, '&quot;') + '"');
  });

  return head + body;
}


/**
 * 笔记页的 description 原本是 NexT 直接取正文前 N 字的结果，开头就是
 * 「标题：xxx 类型：笔记 状态：已完成 标签：#文档/笔记# 创建：… 来源：原创」，
 * 搜索结果和分享卡片里全是元数据，看不出这篇讲什么。
 *
 * 这里从正文里挑真正的第一段：跳过思源头部的 <blockquote> 元数据块，
 * 往后连续取 <p>，拼到 110 字左右（太短就把下一段也带上），
 * 剥标签、解实体、压空白。抽不出来返回空串，调用方保持 NexT 原值。
 */
function notableDescription(html) {
  const start = html.indexOf('<div class="post-body">');
  if (start < 0) return '';
  let slice = html.slice(start);
  const metaEnd = slice.indexOf('</blockquote>');
  if (metaEnd >= 0) slice = slice.slice(metaEnd + 13);
  const parts = [];
  let total = 0;
  const re = /<p>([\s\S]{8,600}?)<\/p>/g;
  let m;
  while ((m = re.exec(slice)) && total < 110) {
    const text = m[1]
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]+>/g, '')
      .replace(/&[a-z#\d]+;/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (text.length < 8) continue;
    parts.push(text);
    total += text.length;
  }
  if (!parts.length) {
    // 纯索引页（正文只有一串子文档链接）没有段落，用条目名兜一句。
    const names = [];
    const liRe = /<li[^>]*>\s*(?:<[^>]+>\s*)*([^<]{2,40})/g;
    let lm;
    while ((lm = liRe.exec(slice)) && names.length < 5) {
      const t = lm[1].trim();
      if (t && !/文档关系|本文引用|反向引用/.test(t)) names.push(t);
    }
    if (names.length) return '包含：' + names.join('、') + '。';
  }
  return parts.join(' ').slice(0, 150);
}

/**
 * CSS 缓存指纹。
 *
 * 背景：站点样式曾使用不带版本号的静态链接，
 * 而 blogs 走 Fastly（cache-control: max-age=600）—— 改完样式发布后，
 * 用户（包括我自己）最多要看 10 分钟的旧样式，好几次误判成「改动没生效」。
 *
 * 做法：构建时按内容算 md5 前 8 位挂到 `?v=` 上。内容一变指纹就变，
 * CDN 缓存自然失效；内容没变则链接不变，缓存照旧命中。
 * 这样不用手工 bump 版本号，也不会每次构建都无意义地失效缓存。
 */
function hashOf(relPath) {
  try {
    const file = path.join(hexo.base_dir, relPath);
    return crypto.createHash('md5').update(fs.readFileSync(file)).digest('hex').slice(0, 8);
  } catch (err) {
    hexo.log.warn(`[assets] 读不到 ${relPath}，缓存指纹降级为 0：${err.message}`);
    return '0';
  }
}

const mainCssVersion = hashOf('source/_data/styles.styl');

// 这两个脚本也用内容指纹：以前写死 `?v=20261037`，每次改完都得手工 bump，
// 忘了就是「改了没生效」；siyuan-data.js 还会在每次笔记同步时整体重写。
const shellVersion = hashOf('source/js/site-shell.js');
const knowledgeVersion = hashOf('source/js/siyuan-knowledge.js');
const dataVersion = hashOf('source/js/siyuan-data.js');
const polishJsVersion = hashOf('source/js/polish.js');
const polishScript = `<script src="${siteRoot}js/polish.js?v=${polishJsVersion}" defer></script>`;
const notesCssVersion = hashOf('source/css/notes-v2.css');
const notesJsVersion = hashOf('source/js/notes-v2.js');
const notesStyle = `<link rel="stylesheet" href="${siteRoot}css/notes-v2.css?v=${notesCssVersion}">`;
const notesScript = `<script src="${siteRoot}js/notes-v2.js?v=${notesJsVersion}" defer></scr` + 'ipt>';
const treeJsVersion = hashOf('source/js/notes-tree.js');
const treeScript = `<script src="${siteRoot}js/notes-tree.js?v=${treeJsVersion}" defer></scr` + 'ipt>';
const shell = `<script src="${siteRoot}js/site-shell.js?v=${shellVersion}" defer></script>`;
// SVG 版 favicon：比 32px PNG 缩放后清晰，也和另外三个站点的字母方块形成区分。
// NexT 的 favicon 配置只认 png / ico，SVG 只能在这里补一条；它排在已有 icon 之后，
// 支持 SVG 的浏览器会自动优先用它，不支持的仍回落到 _config.next.yml 里的 PNG。
const searchCssVersion = hashOf('source/css/site-search.css');
const searchJsVersion = hashOf('source/js/site-search.js');
const searchStyle = `<link rel="stylesheet" href="${siteRoot}css/site-search.css?v=${searchCssVersion}">`;
const searchScript = `<script src="${siteRoot}js/site-search.js?v=${searchJsVersion}" defer></scr` + 'ipt>';
const faviconSvg = `<link rel="icon" type="image/svg+xml" href="${siteRoot}images/favicon-blog.svg?v=16" sizes="any">`;
/* RSS/Atom 自动发现：阅读器打开任意页面都能自己找到 /atom.xml。 */
const feedLink = `<link rel="alternate" type="application/atom+xml" title="学习与思考" href="${siteRoot}atom.xml">`;
const knowledge = `<script src="${siteRoot}js/siyuan-data.js?v=${dataVersion}" defer></script><script src="${siteRoot}js/siyuan-knowledge.js?v=${knowledgeVersion}" defer></script>`;

['home', 'post', 'page', 'archive', 'tag', 'category'].forEach(type => {
  hexo.extend.injector.register('body_end', shell, type);
  hexo.extend.injector.register('body_end', polishScript, type);
  hexo.extend.injector.register('head_begin', faviconSvg, type);
  hexo.extend.injector.register('head_end', feedLink, type);
  // 搜索是全站入口，四类页面都挂上；索引 json 要等到第一次打开才拉。
  hexo.extend.injector.register('head_end', searchStyle, type);
  hexo.extend.injector.register('body_end', searchScript, type);
});

hexo.extend.filter.register('after_render:html', (html, locals) => {
  const path = locals?.path || '';
  if (!path.startsWith('siyuan/')) return html;
  return html.replace('</head>', notesStyle + '</head>')
    .replace('</body>', knowledge + notesScript + treeScript + '</body>');
});

/* 关掉 JavaScript 时：首页列表、笔记的目录树、侧栏卡片都不出现，
   正文虽然还在，但页面上没有任何可点的入口。这里塞一段纯 HTML 的提示。 */
const noScriptHint = '<noscript class="noscript-hint">启用 JavaScript 可搜索全文档目录。'
  + '你也可以直接浏览 <a href="/archives/">文章归档</a>、'
  + '<a href="/siyuan/">学习笔记</a>、<a href="/tags/">标签</a>。</noscript>';
hexo.extend.filter.register('after_render:html', (html, locals) => {
  if (!locals?.path?.startsWith('siyuan/') || html.includes('noscript-hint')) return html;
  return html.replace(/<body([^>]*)>/i, function (m, attrs) {
    return '<body' + attrs + '>' + noScriptHint;
  });
});

/* 思源导出的图片很多没写 alt（markdown 里是 ![](url)），
   读屏会念出一长串文件名。这里把正文里缺 alt 的图片显式标成装饰图，
   顺带在构建日志里报一行，提醒回思源补一句图片说明。 */
hexo.extend.filter.register('after_render:html', (html, locals) => {
  const p = (locals && locals.path) || '';
  if (!p.startsWith('siyuan/') && !/^\d{4}\//.test(p)) return html;
  let missing = 0;
  const replaced = html.replace(/<img\b([^>]*)>/gi, (tag, attrs) => {
    if (/\balt\s*=/.test(attrs)) return tag;
    missing++;
    return '<img' + attrs + ' alt="">';
  });
  if (missing) hexo.log.debug('[a11y] ' + p + ' 有 ' + missing + ' 张图片没有 alt，已按装饰图处理');
  return replaced;
});

hexo.extend.filter.register('after_render:html', (html, locals) => {
  if (!locals || !locals.path) return html;
  const page = locals.page || {};
  const p = '/' + String(locals.path).replace(/index\.html$/, '').replace(/^\/+|\/+$/g, '');
  const cls = [];

  if (/^\/(archives|tags|categories)(\/|$)/.test(p)) {
    cls.push('archive-mode');
  } else if (/^\/siyuan(\/|$)/.test(p)) {
    cls.push('siyuan-mode');
    if (p === '/siyuan') cls.push('is-knowledge-home');
  } else if (p === '/' || /class="main-inner index\b/.test(html)) {
    cls.push('blog-home-mode');
  } else if (page.layout === 'post') {
    cls.push('blog-post-mode');
  }
  if (!cls.length) return html;

  const names = cls.join(' ');
  return html.replace(/<body\b([^>]*)>/i, (match, attrs) => {
    if (/\sclass\s*=\s*"[^"]*"/i.test(attrs)) {
      return match.replace(/\sclass\s*=\s*"([^"]*)"/i, (m, old) => ` class="${old} ${names}"`);
    }
    return `<body${attrs} class="${names}">`;
  });
});

// 给主题自己输出的 main.css 补上同样的缓存指纹（NexT 模板不改，只在渲染结果里替换）。
hexo.extend.filter.register('after_render:html', (html, locals) => {
  const p = (locals && locals.path) || '';
  const m = /^archives\/(\d{4})(?:\/(\d{2}))?\/index\.html$/.exec(p);
  if (!m) return html;
  const [, year, month] = m;
  const label = month ? `${year} 年 ${Number(month)} 月归档` : `${year} 年归档`;
  const siteName = (hexo.config.title || '').trim();
  const title = siteName ? `${label} | ${siteName}` : label;
  return html
    .replace(/<title>[^<]*<\/title>/, `<title>${title}</title>`)
    .replace(/(property="og:title"\s+content=")[^"]*(")/, `$1${label}$2`)
    .replace(/(name="twitter:title"\s+content=")[^"]*(")/, `$1${label}$2`);
});

hexo.extend.filter.register('after_render:html', html => html.replace(
  /(<link[^>]+href=")([^"]*?css\/main\.css)(")/gi,
  (match, head, href, tail) => (/[?&]v=/.test(href) ? match : `${head}${href}?v=${mainCssVersion}${tail}`)
));

/**
 * 构建期统计。
 *
 * 首页右侧的「N 文章 / N 笔记」原来读的是 `source/js/siyuan-data.js` 里的
 * `articleCount` —— 那是笔记同步脚本（每天 04:15 / 13:10）抓的快照。
 * 文章是用工作台单独上传的，同步没跑，这个数字就一直停在旧值：
 * 11-02 发了《岁月史书》，首页还写着 5 篇。
 *
 * 所以这里在构建时直接数：文章数取 Hexo 的 posts，笔记数数 `source/siyuan`
 * 下生成的 index.md（排除 daily-note）。构建一次就一定是当次真实的数。
 */
function countSiteStats() {
  const stats = { articles: 0, notes: 0, daily: 0 };
  try {
    stats.articles = hexo.locals.get('posts').length;
  } catch (err) {
    hexo.log.warn(`[stats] 读不到文章列表：${err.message}`);
  }
  const siyuanRoot = path.join(hexo.base_dir, 'source', 'siyuan');
  try {
    const walk = dir => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.name === 'index.md') {
          const relative = path.relative(siyuanRoot, full).split(path.sep).join('/');
          /* 首页自身（relative === 'index.md'）不算一个分区。 */
          const top = relative.indexOf('/') > 0 ? relative.split('/')[0] : '';
          if (top) (stats.partitions = stats.partitions || {})[top] = true;
          /* 日记只算「按天」的那层：daily-note/2026/08/2026-08-03/index.md。
             daily-note/、daily-note/2026/、daily-note/2026/08/ 是目录枢纽页，
             算进「日记文档」会让首页数字比实际日记条数多。 */
          const isDatedDiary = /^daily-note\/(?:\d{4}\/)?(?:\d{2}\/)?\d{4}-\d{2}-\d{2}\/index\.md$/.test(relative);
          if (isDatedDiary) stats.daily += 1;
          else if (relative.startsWith('daily-note/')) stats.dailyHubs = (stats.dailyHubs || 0) + 1;
          else stats.notes += 1;
        }
      }
    };
    walk(siyuanRoot);
  } catch (err) {
    hexo.log.warn(`[stats] 数不到笔记目录：${err.message}`);
  }
  stats.partitions = Object.keys(stats.partitions || {}).length;
  return stats;
}

// 注意：脚本是在 Hexo 载入阶段执行的，那时 posts 还没读完，
// `hexo.locals.get('posts').length` 会得到 0。所以必须等到真正渲染时才数，
// 并且缓存第一次的结果，避免每页都去遍历一遍目录。
let cachedStats = null;

/**
 * 学习笔记首页的 hero 在构建期就写进 HTML。
 *
 * 原来这块是 `source/js/siyuan-knowledge.js` 在 DOMContentLoaded 之后插到
 * `.post-body` 最前面的 —— 插入的瞬间正文整体下移上百像素，是笔记首页
 * CLS 的主要来源（实测 0.12）。改成构建期注入后首帧就是最终布局。
 * 同时把这个页面上与 hero 重复的 `<header class="post-header">` 直接隐藏，
 * 免得客户端再隐藏一次又跳一下。
 */
function injectKnowledgeHero(html, locals) {
  if (html.indexOf('class="siyuan-hero"') >= 0) return html;
  const stats = cachedStats || { notes: 0, daily: 0, partitions: 0 };
  const title = (locals.page && locals.page.title) || '学习笔记';
  const hero = `<section class="siyuan-hero" aria-label="学习笔记概览">`
    + `<div class="siyuan-hero-kicker">PERSONAL KNOWLEDGE BASE</div>`
    + `<h1>${title}</h1>`
    + `<p>沿着主题探索笔记，也可以顺着引用回到知识形成的上下文。这里与普通博客时间线相互独立。</p>`
    + `<div class="siyuan-stats">`
    + `<div class="siyuan-stat"><strong>${stats.notes}</strong><span>主题文档</span></div>`
    + `<div class="siyuan-stat"><strong>${stats.daily || 0}</strong><span>日记文档</span></div>`
    + `<div class="siyuan-stat"><strong>${stats.partitions || 0}</strong><span>知识分区</span></div>`
    + `</div></section>`;

  let out = html;
  const open = /<div\b[^>]*class="[^"]*\bpost-body\b[^"]*"[^>]*>/.exec(out);
  if (open) {
    const at = open.index + open[0].length;
    out = out.slice(0, at) + hero + out.slice(at);
  }
  out = out.replace(/<header\b([^>]*class="[^"]*\bpost-header\b[^"]*"[^>]*)>/,
    '<header$1 style="display:none">');
  return out;
}


/**
 * 学习笔记索引页（/siyuan/）的正文是 markdown 嵌套列表，整页只有一个 H1：
 * NexT 生成的右侧目录只剩「学习笔记」一条，notes-v2 干脆把这张卡在索引页收掉。
 * 这里在构建期把列表前两层提升成真正的 h2 / h3 ——
 *   · 第 1 层 = 7 个知识分区      → <h2>
 *   · 第 2 层 = 分区下的文档/子分区 → <h3>
 *   · 第 3 层及更深仍是原来的列表链接
 * 右侧目录因此能列出「分类 + 分类下的文档」，同时全部内链保持不变。
 */
function promoteIndexOutline(html) {
  if (html.indexOf('class="idx-outline"') >= 0) return html;
  let start = html.indexOf('<section class="siyuan-hero"');
  if (start < 0) start = html.indexOf('<div class="post-body"');
  if (start < 0) start = 0;
  const navMark = html.indexOf('<div class="note-nav-wrap"', start);
  const limit = navMark > start ? navMark : html.length;
  const h1 = html.indexOf('<h1 id="', start);
  if (h1 < 0 || h1 > limit) return html;
  const ulStart = html.indexOf('<ul>', h1);
  if (ulStart < 0 || ulStart >= limit) return html;

  const src = html.slice(ulStart);
  let pos = 0;
  const ws = /^\s*/;
  function skip() { pos += ws.exec(src.slice(pos))[0].length; }
  function take(token) {
    skip();
    if (src.slice(pos, pos + token.length) !== token) return false;
    pos += token.length;
    return true;
  }
  function readAnchor() {
    if (!take('<a href="')) return null;
    const close = src.indexOf('">', pos);
    if (close < 0) return null;
    const href = src.slice(pos, close);
    pos = close + 2;
    const end = src.indexOf('</a>', pos);
    if (end < 0) return null;
    const title = src.slice(pos, end);
    pos = end + 4;
    return { href, title };
  }
  function readItem() {
    if (!take('<li>')) return null;
    skip();
    const wrapped = take('<p>');
    const anchor = readAnchor();
    if (!anchor) return null;
    if (wrapped) take('</p>');
    const item = { href: anchor.href, title: anchor.title, children: null };
    skip();
    if (src.slice(pos, pos + 4) === '<ul>') item.children = readList();
    skip();
    if (!take('</li>')) return null;
    return item;
  }
  function readList() {
    if (!take('<ul>')) return null;
    const items = [];
    for (;;) {
      skip();
      if (src.slice(pos, pos + 5) === '</ul>') { pos += 5; return items; }
      const item = readItem();
      if (!item) return null;
      items.push(item);
    }
  }

  const tree = (function () { try { return readList(); } catch (e) { return null; } })();
  if (!tree || !tree.length) return html;

  let seq = 0;
  const head = (level, item) => {
    seq += 1;
    return `<h${level} id="idx-${seq}" class="idx-sec idx-sec-${level}">`
      + `<a href="${item.href}">${item.title}</a></h${level}>`;
  };
  const renderDeep = list => list.map(item => `<li><a href="${item.href}">${item.title}</a>`
    + (item.children && item.children.length ? renderDeep(item.children) : '') + '</li>').join('');

  let outline = '<ul class="idx-outline">';
  for (const section of tree) {
    outline += '<li class="idx-section">' + head(2, section);
    if (section.children && section.children.length) {
      outline += '<ul class="idx-group">';
      for (const group of section.children) {
        outline += '<li class="idx-sub">' + head(3, group);
        if (group.children && group.children.length) {
          outline += '<ul class="idx-deep">' + renderDeep(group.children) + '</ul>';
        }
        outline += '</li>';
      }
      outline += '</ul>';
    }
    outline += '</li>';
  }
  outline += '</ul>';

  const outlineEnd = ulStart + pos;
  return html.slice(0, ulStart) + outline + html.slice(outlineEnd);
}

// 目录（NexT 的 .post-toc）是在 layout 渲染时从 post.content 生成的，
// 必须赶在 layout 之前把列表提升成 h2/h3，否则右侧目录永远只有「学习笔记」一条。
hexo.extend.filter.register('after_post_render', data => {
  if (!data) return data;
  if (data.source !== 'siyuan/index.md' && data.permalink !== 'siyuan/' && data.path !== 'siyuan/index.html') return data;
  data.content = promoteIndexOutline(data.content || '');
  return data;
});

hexo.extend.filter.register('after_render:html', (html, locals) => {
  if (!cachedStats) {
    cachedStats = countSiteStats();
    hexo.log.info(`[stats] 文章 ${cachedStats.articles} 篇，笔记 ${cachedStats.notes} 篇（日记 ${cachedStats.daily} 篇，知识分区 ${cachedStats.partitions} 个）`);
  }
  const payload = JSON.stringify(cachedStats).replace(/</g, '\\u003c');
  const tag = `<script>window.__SITE_STATS__=${payload};</script>`;
  let out = html.includes('</head>') ? html.replace('</head>', `${tag}</head>`) : html;
  if (locals && locals.path === 'siyuan/index.html') out = promoteIndexOutline(injectKnowledgeHero(out, locals));
  return out;
});

// Defer below-the-fold content images without delaying the small profile avatar.
hexo.extend.filter.register('after_render:html', html => html.replace(/<img\b(?![^>]*\bloading=)([^>]*?)>/gi, (tag, attrs) => {
  if (/\/images\/avatar\.(?:jpe?g|png|webp)/i.test(attrs)) return tag;
  return `<img loading="lazy" decoding="async"${attrs}>`;
}));

/**
 * 同名文档消歧。
 * 思源里允许两个目录下各有一篇同名文档（例如「嵌入式/STM32/知识点大纲」和
 * 「嵌入式/ESP32/知识点大纲」），导出来就是两个 <title>知识点大纲 | 学习与思考</title>：
 * 浏览器标签、收藏夹、搜索结果里完全分不清是谁。这里给重复的标题补上父级名称，
 * 变成「知识点大纲 · STM32 | 学习与思考」；只改 <title> 和 og:title，正文标题不动。
 */
let duplicateTitleMap = null;
function loadDuplicateTitles() {
  if (duplicateTitleMap) return duplicateTitleMap;
  duplicateTitleMap = new Map();
  try {
    const file = path.join(hexo.base_dir, 'source/js/siyuan-data.js');
    const raw = fs.readFileSync(file, 'utf8');
    const data = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));
    const byTitle = new Map();
    (data.documents || []).forEach(doc => {
      const list = byTitle.get(doc.title) || [];
      list.push(doc);
      byTitle.set(doc.title, list);
    });
    byTitle.forEach((docs, title) => { if (docs.length > 1) duplicateTitleMap.set(title, docs); });
    if (duplicateTitleMap.size) {
      hexo.log.info(`[notes] 同名文档 ${duplicateTitleMap.size} 组，已按父级补全标题`);
    }
  } catch (err) {
    hexo.log.warn(`[notes] 同名标题检测跳过：${err.message}`);
  }
  return duplicateTitleMap;
}

/**
 * 社交卡片：NexT 默认只输出 og:title/description，没有配图，
 * 于是微信、Telegram、Twitter 抓到的都是纯文字卡片。
 * 这里给全站补一张 1200×630 的封面（source/images/og-cover.jpg，
 * 由首页 hero 的配色渲染而来），并把 twitter:card 升成大图模式。
 */
hexo.extend.filter.register('after_render:html', (html, locals) => {
  if (!html.includes('</head>')) return html;

  // 0) 笔记页是内容页而不是站点入口。NexT 对 page 类型一律写 og:type=website，
  //    分享出去会被当成一个"网站"，改成 article 让平台按文章卡片处理。
  if (locals && typeof locals.path === 'string' && locals.path.indexOf('siyuan/') === 0) {
    html = html.replace(
      /<meta property="og:type" content="[^"]*">/,
      '<meta property="og:type" content="article">'
    );
  }

  // 0.5) 移动端地址栏配色。NexT 默认写 #222（深灰），和米白玫瑰粉的画布撞色，
  //      换成 --hanlin-canvas 的值，浏览器 UI 才和页面连成一片。
  html = html.replace(
    /<meta name="theme-color" content="[^"]*">/,
    '<meta name="theme-color" content="#f4efea">'
  );

  // 1) og:url 尾部的 index.html 去掉：社交平台展示和去重都按规范 URL 来，
  //    `.../2026/10/21/xxx/index.html` 与 `.../xxx/` 会被当成两个地址。
  let out = html.replace(
    /(<meta property="og:url" content=")([^"]+?)index\.html(")/,
    (m, head, url, tail) => head + url + tail
  );

  // 1.5) 笔记页换个像样的 description：去掉那串「标题/类型/状态/标签/来源」
  //      元数据，改用正文第一段。抽不出来就保持 NexT 原值。
  if (locals && typeof locals.path === 'string' && locals.path.indexOf('siyuan/') === 0) {
    const better = notableDescription(out);
    if (better && better.length >= 20) {
      out = out
        .replace(/(<meta name="description" content=")[^"]*(")/, '$1' + better + '$2')
        .replace(/(<meta property="og:description" content=")[^"]*(")/, '$1' + better + '$2');
    }
  }

  // 2) 补 twitter:title / twitter:description。NexT 只输出 og:*，部分平台
  //    （微博、部分 Telegram 客户端）只读 twitter:* 标签，缺了就是空标题。
  if (!out.includes('name="twitter:title"')) {
    const title = out.match(/<meta property="og:title" content="([^"]*)">/);
    const desc = out.match(/<meta property="og:description" content="([^"]*)">/);
    let extra = '';
    if (title) extra += `<meta name="twitter:title" content="${title[1]}">`;
    if (desc) extra += `<meta name="twitter:description" content="${desc[1]}">`;
    if (extra) out = out.replace('</head>', extra + '</head>');
  }

  // 3) 配图：NexT 默认不输出 og:image，微信 / Telegram / Twitter 抓到的都是纯文字卡片。
  if (out.includes('property="og:image"')) return out;
  const image = `${hexo.config.url.replace(/\/$/, '')}${siteRoot}images/og-cover.jpg`;
  const tags = [
    `<meta property="og:image" content="${image}">`,
    '<meta property="og:image:type" content="image/jpeg">',
    '<meta property="og:image:width" content="1200">',
    '<meta property="og:image:height" content="630">',
    '<meta property="og:image:alt" content="学习与思考 · 个人博客与学习笔记知识库">',
    `<meta name="twitter:image" content="${image}">`,
  ].join('');
  const withImage = out.replace('</head>', tags + '</head>');
  // NexT 已经写过 <meta name="twitter:card" content="summary">，
  // 带图时应当是大图卡片，直接改值而不是再塞一个重复标签。
  return withImage.replace(
    /<meta name="twitter:card" content="[^"]*">/,
    '<meta name="twitter:card" content="summary_large_image">'
  );
});

hexo.extend.filter.register('after_render:html', (html, locals) => {
  const p = (locals && locals.path) || '';
  if (p.indexOf('siyuan/') !== 0) return html;
  const dups = loadDuplicateTitles();
  if (!dups.size) return html;
  const pageUrl = '/' + p.replace(/index\.html$/, '');
  let hit = null;
  dups.forEach(docs => docs.forEach(doc => { if (doc.url === pageUrl) hit = doc; }));
  if (!hit || !hit.parts || hit.parts.length < 2) return html;
  const suffix = ' · ' + hit.parts[hit.parts.length - 2];
  return html
    .replace(/<title>([^<|]*?)(\s*\|)/, (m, t, bar) => `<title>${t.trim()}${suffix}${bar}`)
    .replace(/(property="og:title"\s+content=")([^"]*)(")/, (m, a, t, b) => a + t + suffix + b);
});

hexo.extend.filter.register('after_render:html', (html, locals) => {
  if (!locals || typeof locals.path !== 'string') return html;
  if (locals.path.indexOf('siyuan/') !== 0) return html;
  return enrichNoteImageAlt(html);
});
