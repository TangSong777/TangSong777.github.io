'use strict';

/**
 * 站内搜索索引。
 *
 * 78 篇笔记、50 多万字，站上却没有任何搜索：读者只能靠左侧目录树按标题翻。
 * 想找「那个讲过 numpy 广播机制的地方」时，标题里没有这四个字就找不到。
 *
 * 这里在构建期扫一遍渲染好的 HTML，抽出「标题 + 小节标题 + 正文开头」，
 * 写成 public/search-index.json。前端点开搜索框时才 fetch，所以首屏不受影响。
 *
 * 只取小节标题不取全文：笔记的小节名往往就是知识点本身（「广播机制」
 * 「axis 的含义」），命中率比塞进几十万字正文高得多，索引体积也小一个量级。
 *
 * 两个和 Hexo 有关的坑：
 * 1. after_generate 在「路由表生成完、CLI 还没逐页写文件」时触发，那时
 *    after_render:html 一次都没跑。改用 exit 事件，此时全部页面都已交出。
 * 2. 收集状态挂在 global 上：scripts/ 下的文件可能被加载不止一次，
 *    模块作用域里的变量会各存一份，收尾时读到的是空数组。
 */

const fs = require('node:fs');
const path = require('node:path');

const BODY_CHARS = 800;
// 全文 2-gram 关键词上限：覆盖正文中段的关键词，又不会把索引撑得太大。
const GRAM_LIMIT = 240;
const HEADING_LIMIT = 40;
// 思源导出会在文末补三节引用块，它们不是正文小节。
const REFERENCE_TITLES = ['文档关系', '本文引用', '反向引用'];

const store = (global.__SEARCH_INDEX__ = global.__SEARCH_INDEX__ || {
  items: [],
  rendered: 0,
  skipped: 0,
  noTitle: 0,
  written: false,
});

function decodeEntities(text) {
  return String(text)
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

function stripTags(html) {
  return decodeEntities(
    String(html)
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim();
}

/** 只取正文容器那一段，否则侧栏卡片的 h3（标签/分类/归档）会混进来。 */
function postBodySlice(html) {
  const start = html.indexOf('<div class="post-body"');
  if (start === -1) return '';
  const refAt = html.indexOf('siyuan-references', start);
  let end = html.length;
  if (refAt !== -1) {
    // refAt 落在 class=" 里面，往前退到标签的尖括号，别把半截 <section class= 留在正文里。
    const tagStart = html.lastIndexOf('<', refAt);
    end = tagStart > start ? tagStart : refAt;
  }
  return html.slice(start, end);
}

function collectHeadings(slice) {
  const found = [];
  const re = /<h([23])[^>]*>([\s\S]*?)<\/h\1>/gi;
  let match;
  while ((match = re.exec(slice)) !== null && found.length < HEADING_LIMIT) {
    const text = stripTags(match[2]);
    // 思源导出的小节标题常带序号和强调符号，去掉纯装饰部分。
    const clean = text.replace(/^[\s\d.、)）]+/, '').trim();
    if (REFERENCE_TITLES.indexOf(clean) !== -1) continue;
    if (clean.length >= 2 && clean.length <= 60) found.push(clean);
  }
  return Array.from(new Set(found));
}

function bodyText(slice) {
  if (!slice) return '';
  let body = slice;
  // 开头那个 blockquote 是「标题：/类型：/状态：」的元数据，不是正文。
  const quoteEnd = body.indexOf('</blockquote>');
  if (quoteEnd !== -1 && quoteEnd < 900) body = body.slice(quoteEnd + 13);
  return stripTags(body);
}

function bodyExcerpt(slice) {
  const text = bodyText(slice);
  return text.length > BODY_CHARS ? text.slice(0, BODY_CHARS) : text;
}

/**
 * 全文 2-gram 关键词。
 *
 * 只留正文开头 800 字，笔记中段讲的「缓存」「反向代理」这类词就搜不到；
 * 存全文又会让索引涨到几百 KB。折中：把全文切成 2-gram 去重后存一串，
 * 前端按「长词拆成相邻 2-gram 全部命中」判断，索引只多几十 KB。
 */
function keywordGrams(text) {
  if (!text) return '';
  const clean = text.replace(/\s+/g, '');
  const seen = new Set();
  const out = [];
  for (let i = 0; i < clean.length - 1 && out.length < GRAM_LIMIT; i += 1) {
    const gram = clean.slice(i, i + 2).toLowerCase();
    if (!/^[一-龥a-z0-9]{2}$/.test(gram)) continue;
    if (seen.has(gram)) continue;
    seen.add(gram);
    out.push(gram);
  }
  return out.join(' ');
}

function pageTitle(html) {
  const og = /<meta property="og:title" content="([^"]*)"/.exec(html);
  if (og) return decodeEntities(og[1]).replace(/\s*[|｜]\s*学习与思考\s*$/, '').trim();
  const title = /<title>([\s\S]*?)<\/title>/.exec(html);
  if (title) return decodeEntities(stripTags(title[1])).replace(/\s*[|｜]\s*学习与思考\s*$/, '').trim();
  return '';
}

/** 面包屑是笔记页的运行时组件，构建期 HTML 里没有，只能从路由路径推。 */
function groupOf(route) {
  const parts = route.replace(/\/index\.html$/, '').split('/');
  parts.shift();
  parts.pop();
  return parts.join(' / ');
}

function urlPath(route) {
  if (route === 'index.html') return '/';
  return '/' + route.replace(/index\.html$/, '');
}

hexo.extend.filter.register('after_render:html', function (html, locals) {
  store.rendered += 1;
  if (!locals || typeof locals.path !== 'string') return html;
  const route = locals.path;
  const isHome = route === 'index.html';
  const isNote = route.indexOf('siyuan/') === 0 && route !== 'siyuan/index.html';
  const isPost = /^\d{4}\/\d{2}\/\d{2}\/[^/]+\/index\.html$/.test(route);
  if (!isHome && !isNote && !isPost) {
    store.skipped += 1;
    return html;
  }

  const title = pageTitle(html);
  if (!title) {
    store.noTitle += 1;
    return html;
  }
  if (isHome) return html;

  const slice = postBodySlice(html);
  store.items.push({
    t: title,
    u: urlPath(route),
    k: isNote ? 'note' : 'post',
    g: isNote ? groupOf(route) : '',
    h: isNote ? collectHeadings(slice) : [],
    s: bodyExcerpt(slice),
    g2: keywordGrams(bodyText(slice)),
  });
  return html;
});

hexo.on('exit', function () {
  if (store.written) return;
  store.written = true;

  const out = path.join(hexo.base_dir, 'public', 'search-index.json');
  fs.mkdirSync(path.dirname(out), { recursive: true });

  const items = store.items.slice().sort(function (a, b) {
    if (a.k !== b.k) return a.k === 'note' ? -1 : 1;
    return a.t.localeCompare(b.t, 'zh-Hans-CN');
  });

  fs.writeFileSync(out, JSON.stringify({ version: 1, count: items.length, items: items }), 'utf8');
  const size = fs.statSync(out).size;
  hexo.log.info(
    '[search-index] ' + items.length + ' 条 / ' + Math.round(size / 1024) + ' KB' +
    '（渲染 ' + store.rendered + '，跳过 ' + store.skipped + '，无标题 ' + store.noTitle + '）'
  );
});
