'use strict';

const { parseDocument, DomUtils: dom } = require('htmlparser2');
const mathCss = require('hexo-filter-mathjax/lib/css');
const root = hexo.config.root || '/';
const link = path => root + path;
const has = (node, name) => (node.attribs?.class || '').split(/\s+/).includes(name);
const heading = node => /^h[1-6]$/.test(node.name);
const escape = value => String(value).replace(/[&"<>]/g, c => ({
  '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;',
}[c]));

function renderHome(main, find, original, html) {
  const stats = hexo.locals.get('posts').length;
  const counts = /window\.__SITE_STATS__=(\{[^<]+\});/.exec(html);
  const notes = counts ? JSON.parse(counts[1]).notes : '';
  const tagCount = hexo.locals.get('tags').length;
  const children = dom.getChildren(main);
  const feed = children.map(node => {
    if (!has(node, 'post-block')) return original(node);
    const title = dom.findOne(el => has(el, 'post-title-link'), node.children);
    const readmore = title
      ? `<a class="blog-home-readmore" href="${escape(title.attribs.href)}">阅读全文 <span aria-hidden="true">↗</span></a>`
      : '';
    return original(node).replace(/<div class="post-button">[\s\S]*?<\/div>/, '')
      .replace(/<\/article>/, readmore + '</article>');
  }).join('');
  const widgets = find(el => has(el, 'sidebar-widgets'));
  const tabs = widgets ? original(widgets).replace(/<(\/?)h3>/g, '<$1h2>') : '';
  return `<section class="blog-home-hero" aria-labelledby="home-title">
    <div class="blog-home-hero-inner">
      <h1 id="home-title">学习、记录<br>与持续构建</h1>
      <p>将实践写成文章，把零散知识整理成可以反复抵达的路径。</p>
      <a class="home-jump" href="#recent-posts">浏览最近文章 <span aria-hidden="true">↓</span></a>
    </div>
    <nav class="home-collections" aria-label="内容入口">
      <a href="${link('siyuan/')}" class="home-collection">
        <span>${notes === '' ? '按主题浏览' : notes + ' 篇主题文档'}</span><strong>学习笔记</strong><b aria-hidden="true">↗</b>
      </a>
      <a href="${link('archives/')}" class="home-collection">
        <span>${stats} 篇博客文章</span><strong>文章归档</strong><b aria-hidden="true">↗</b>
      </a>
    </nav>
  </section>
  <div class="blog-home-layout">
    <section class="blog-home-feed" aria-labelledby="recent-posts">
      <header class="blog-home-section-title"><h2 id="recent-posts">最近文章</h2><a href="${link('archives/')}">查看全部 <span aria-hidden="true">↗</span></a></header>
      ${feed}
    </section>
    <aside class="blog-home-rail" aria-label="作者与索引">
      <section class="blog-home-profile">
        <img src="${link('images/avatar-180.jpg')}" width="106" height="106" decoding="async" alt="YangHanLin">
        <h2>YangHanLin</h2>
        <p>个人博客与学习笔记知识库</p>
        <div class="blog-home-data">
          <a href="${link('archives/')}"><strong>${stats}</strong><span>文章</span></a>
          <a href="${link('siyuan/')}"><strong>${notes || '—'}</strong><span>笔记</span></a>
          <a href="${link('tags/')}"><strong>${tagCount}</strong><span>标签</span></a>
        </div>
      </section>
      <section class="blog-home-side-card"><h2>公告</h2><p>保持好奇，尊重事实，让每次记录都能成为下一次思考的起点。</p></section>
      ${tabs}
    </aside>
  </div>`;
}

function renderReadingSidebar(sidebar, original) {
  const hasOutline = Boolean(dom.findOne(node => has(node, 'nav-link'), sidebar.children));
  const label = hasOutline ? '文章目录' : '站点概览';
  const rail = original(sidebar)
    .replace(/^<aside\b[^>]*>/, '<aside class="sidebar reading-sidebar" aria-label="阅读侧栏">')
    .replace(/(<li class="sidebar-nav-(toc|overview)">)\s*([^<]+?)\s*<\/li>/g,
      (_, row, panel, title) => `${row}<button type="button" aria-pressed="${panel === (hasOutline ? 'toc' : 'overview')}">${title}</button></li>`);
  return `${rail}</div>
    <button type="button" class="reading-sidebar-toggle" aria-label="${label}" aria-controls="reading-sidebar-dialog" aria-expanded="false" aria-haspopup="dialog" hidden>
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M4 12h10M4 18h13"/></svg><span class="reading-sidebar-toggle-label">${label}</span>
    </button>
    <dialog id="reading-sidebar-dialog" class="reading-sidebar-dialog" aria-labelledby="reading-sidebar-title">
      <header class="reading-sidebar-heading"><h2 id="reading-sidebar-title">${hasOutline ? '阅读导航' : label}</h2>
        <form method="dialog"><button type="submit" class="reading-sidebar-close" autofocus>关闭</button></form>
      </header>
    </dialog>`;
}

hexo.extend.filter.register('after_render:html', (html, locals) => {
  if (!locals?.path || !html.includes('class="main-inner')) return html;
  const document = parseDocument(html, { withStartIndices: true, withEndIndices: true });
  const find = predicate => dom.findOne(predicate, document.children);
  const main = find(node => has(node, 'main-inner'));
  if (!main) return html;
  const body = find(node => node.name === 'body');
  const knowledgeHome = has(body, 'is-knowledge-home');
  const home = has(body, 'blog-home-mode');
  const archive = has(body, 'archive-mode');
  const notes = has(body, 'siyuan-mode');
  const edits = [];
  const original = (node) => html.slice(node.startIndex, node.endIndex + 1);
  const replace = (node, content) => edits.push([node.startIndex, node.endIndex + 1, content]);
  const tag = (node, name, attributes = '') => {
    if (node.name === name && !attributes) return;
    replace(node, original(node)
      .replace(new RegExp('^<' + node.name + '(?=[\\s>])'), '<' + name + attributes)
      .replace(new RegExp('</' + node.name + '>$'), '</' + name + '>'));
  };
  const siteTitle = find(node => has(node, 'site-title'));
  if (siteTitle) {
    const mark = '<span class="hanlin-mark" aria-hidden="true">学</span>';
    replace(siteTitle, original(siteTitle)
      .replace(/^<h1(?=[\s>])/, '<span').replace(/<\/h1>$/, '</span>')
      .replace('>', '>' + mark));
  }
  if (notes) {
    const hiddenAvatar = find(node => node.name === 'img' && has(node, 'site-author-image'));
    if (hiddenAvatar && !hiddenAvatar.attribs.loading) {
      edits.push([hiddenAvatar.startIndex + 4, hiddenAvatar.startIndex + 4, ' loading="lazy"']);
    }
  }

  const landmark = find(node => node.name === 'main');
  if (landmark && !landmark.attribs.id) {
    edits.push([landmark.startIndex + 5, landmark.startIndex + 5, ' id="main-content"']);
  }
  edits.push([main.startIndex + 4, main.startIndex + 4, ' id="reading-content" tabindex="-1"']);
  const siteNav = find(node => has(node, 'site-nav') && node.name === 'nav');
  const currentLink = siteNav && dom.findOne(node => node.name === 'a'
    && node.attribs.href === (home ? root : notes ? link('siyuan/') : link('archives/')), siteNav.children);
  if (currentLink && !currentLink.attribs['aria-current']) {
    edits.push([currentLink.startIndex + 2, currentLink.startIndex + 2, ` aria-current="${home ? 'page' : 'location'}"`]);
  }
  edits.push([body.startIndex + html.slice(body.startIndex).indexOf('>') + 1,
    body.startIndex + html.slice(body.startIndex).indexOf('>') + 1,
    '<a class="site-skip-link" href="#reading-content">跳到正文</a>']);

  if (home) {
    const contentStart = main.startIndex + original(main).indexOf('>') + 1;
    const contentEnd = main.endIndex - '</div>'.length + 1;
    edits.push([contentStart, contentEnd, renderHome(main, find, original, html)]);
  } else {
    if (has(body, 'blog-post-mode')) {
      const sidebar = find(node => node.name === 'aside' && has(node, 'sidebar'));
      if (sidebar) {
        // Put the existing outline next to the post in the initial HTML for a stable first paint.
        replace(sidebar, '');
        edits.push([main.startIndex, main.startIndex, '<div class="reading-frame">']);
        edits.push([main.endIndex + 1, main.endIndex + 1, renderReadingSidebar(sidebar, original)]);
      }
    }
    const postTitle = find(node => has(node, 'post-title') && heading(node));
    const noteHero = knowledgeHome && find(node => has(node, 'siyuan-hero'));
    if (noteHero && postTitle?.name === 'h1') tag(postTitle, 'p');
    else if (postTitle) tag(postTitle, 'h1');
    if (archive && !postTitle) {
      const timeline = find(node => has(node, 'posts-collapse'));
      if (timeline) {
        const headingFromList = dom.findOne(node => has(node, 'collection-header'), timeline.children);
        const isTaxonomy = !locals.path.startsWith('archives');
        if (isTaxonomy && headingFromList) tag(headingFromList, 'h1');
        else {
          const start = timeline.startIndex + original(timeline).indexOf('>') + 1;
          edits.push([start, start, '<h1 class="archive-title">文章归档</h1>']);
        }
      }
    }
    const article = find(node => has(node, 'post-body'));
    if (article) {
      const headings = dom.findAll(heading, article.children).filter(node => node.parent !== noteHero);
      const duplicate = headings[0];
      // On the notebook index, the original heading is the outline's link target.
      const indexTitle = noteHero && duplicate?.name === 'h1' ? duplicate : null;
      if (indexTitle) {
        const heroTitle = dom.findOne(heading, noteHero.children);
        if (heroTitle) replace(heroTitle, '');
      }
      const pageTitle = postTitle && dom.textContent(postTitle).trim();
      const duplicateText = duplicate && dom.textContent(duplicate).trim();
      let last = 1;
      for (const node of headings) {
        if (node === indexTitle) continue;
        if (notes && node === duplicate && node.name === 'h1' && duplicateText && pageTitle?.startsWith(duplicateText)) {
          const anchors = [node, ...dom.findAll(item => Boolean(item.attribs.id), node.children)]
            .filter(item => item.attribs.id)
            .map(item => `<span class="source-heading-anchor" id="${escape(item.attribs.id)}"></span>`).join('');
          replace(node, anchors);
          const toc = find(item => has(item, 'post-toc'));
          const entry = toc && dom.findOne(item => {
            if (!has(item, 'nav-link')) return false;
            try { return decodeURIComponent(item.attribs.href) === '#' + node.attribs.id; }
            catch { return false; }
          }, toc.children);
          if (entry) {
            const child = dom.getChildren(entry.parent).find(item => item.name === 'ol');
            const chapters = child ? dom.getChildren(child).map(original).join('') : '';
            replace(entry.parent, chapters.replace(/(class="[^"]*\bnav-level-)([1-6])\b/g,
              (_, prefix, level) => prefix + Math.max(1, Number(level) - 1)));
          }
          continue;
        }
        const level = Math.min(last + 1, Math.max(2, Number(node.name[1])));
        if (notes || node.name !== 'h' + level) {
          tag(node, 'h' + level, ` data-reading-level="${node.name[1]}"`);
        }
        last = level;
      }
    }
  }

  edits.sort((a, b) => b[0] - a[0]);
  for (const [start, end, replacement] of edits) html = html.slice(0, start) + replacement + html.slice(end);
  if (html.includes('<mjx-container')) html = html.replace('</head>', `<style>${mathCss}</style></head>`);
  return html;
}, 30);
