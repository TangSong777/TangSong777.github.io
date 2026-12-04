(function () {
  'use strict';

  var path = location.pathname.replace(/index\.html$/, '').replace(/\/+$/, '') || '/';
  if (/\/(?:archives|tags|categories)(?:\/|$)/.test(path)) {
    document.body.classList.add('archive-mode');
  }
  if (document.querySelector('.main-inner.post') && path.indexOf('/siyuan') < 0) {
    document.body.classList.add('blog-post-mode');
  }
  // 学习笔记站：造型与博客文章页不同（三栏、树形目录、独立侧栏），
  // 对应的 55 条规则一直写在 siyuan-knowledge.css 里，但从没被激活过。
  if (/^\/siyuan(?:\/|$)/.test(path)) {
    document.body.classList.add('siyuan-mode');
  }

  var main = document.querySelector('main, .main');
  if (main && !main.id) main.id = 'main-content';
  if (main && !document.querySelector('.site-skip-link')) {
    var skip = document.createElement('a');
    skip.className = 'site-skip-link';
    skip.href = '#main-content';
    skip.textContent = '跳到正文';
    document.body.insertBefore(skip, document.body.firstChild);
  }

/* siyuan 的「文档关系」区块里，「本文引用」在没有引用时仍然输出标题 + 空列表，
   正文白白多一行小标题、右侧目录也多一个点不动的锚点。
   这里把空分组连同目录里对应的那一条一起去掉。 */
(function () {
  var wrap = document.querySelector('.siyuan-references');
  if (!wrap) return;

  Array.prototype.forEach.call(wrap.querySelectorAll('h3'), function (head) {
    var list = head.nextElementSibling;
    if (!list || list.tagName !== 'UL') return;
    if (list.children.length > 0) return;

    var id = head.id;
    head.parentNode.removeChild(head);
    list.parentNode.removeChild(list);

    if (!id) return;
    Array.prototype.forEach.call(document.querySelectorAll('.post-toc a[href]'), function (link) {
      if (link.getAttribute('href') !== '#' + encodeURIComponent(id)) return;
      var item = link.closest('li');
      if (item) item.parentNode.removeChild(item);
    });
  });
})();

})();

/* Accessible image preview, including keyboard and focus restoration. */
(function () {
  var images = Array.from(document.querySelectorAll('.post-body img')).filter(function (image) {
    return !image.closest('a');
  });

  function zoom(image) {
    var dialog = document.createElement('dialog');
    dialog.className = 'img-zoom-overlay';
    dialog.setAttribute('aria-label', '图片预览');
    var close = document.createElement('button');
    close.type = 'button';
    close.className = 'img-zoom-close';
    close.textContent = '关闭';
    close.addEventListener('click', function () { dialog.close(); });
    var large = document.createElement('img');
    large.src = image.currentSrc || image.src;
    large.alt = image.alt;
    large.addEventListener('error', function () { dialog.close(); });
    dialog.append(close, large);
    if (image.alt && !/^(image|img|图片|picture|photo)$/i.test(image.alt.trim())) {
      var caption = document.createElement('p');
      caption.className = 'img-zoom-caption';
      caption.textContent = image.alt;
      dialog.append(caption);
    }
    dialog.addEventListener('click', function (event) {
      if (event.target === dialog) dialog.close();
    });
    dialog.addEventListener('close', function () {
      dialog.remove();
      document.body.classList.remove('image-preview-open');
      image.focus({ preventScroll: true });
    });
    document.body.append(dialog);
    document.body.classList.add('image-preview-open');
    dialog.showModal();
  }

  images.forEach(function (image) {
    image.tabIndex = 0;
    image.setAttribute('role', 'button');
    image.setAttribute('aria-label', image.alt
      ? '放大图片：' + image.alt
      : '放大图片');
    image.addEventListener('click', function () { zoom(image); });
    image.addEventListener('keydown', function (event) {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      zoom(image);
    });
  });
})();

(function () {
  var footer = document.querySelector('.footer-inner');
  if (!footer) return;
  var runtime = document.createElement('div');
  runtime.className = 'site-runtime';
  footer.appendChild(runtime);
  var since = new Date('2026-09-01T00:00:00+08:00').getTime();
  var timer;
  var inView = typeof IntersectionObserver !== 'function';

  function update() {
    var seconds = Math.max(0, Math.floor((Date.now() - since) / 1000));
    var days = Math.floor(seconds / 86400);
    var clock = [Math.floor(seconds / 3600) % 24, Math.floor(seconds / 60) % 60, seconds % 60];
    var timeText = '建站已有 ' + days + ' 天 ' + clock.map(function (time) {
      return String(time).padStart(2, '0');
    }).join(':');
    if (runtime.textContent !== timeText) runtime.textContent = timeText;
  }

  function syncRuntime() {
    clearInterval(timer);
    if (document.hidden || !inView) return;
    update();
    timer = setInterval(update, 1000);
  }

  document.addEventListener('visibilitychange', syncRuntime);
  update();
  if (inView) {
    syncRuntime();
  } else {
    new IntersectionObserver(function (entries) {
      var visible = entries[entries.length - 1].isIntersecting;
      if (inView === visible) return;
      inView = visible;
      syncRuntime();
    }).observe(runtime);
  }
})();

/* 目录为空时（例如索引页：整页唯一的 h1 就是标题本身，被判重逻辑删掉后一条不剩），
   右侧栏只剩一个标题为「文章目录」的空面板，看上去像加载失败。
   这种情况下把侧栏切到「站点概览」，并把空的目录标签隐藏掉。 */
(function () {
  'use strict';
  if (document.body.className.indexOf('siyuan-mode') < 0) return;
  var nav = document.querySelector('.post-toc .nav');
  if (!nav || nav.children.length) return;
  var inner = document.querySelector('.sidebar-inner');
  if (!inner) return;
  inner.classList.remove('sidebar-toc-active');
  inner.classList.add('sidebar-overview-active');
  var tocTab = inner.querySelector('.sidebar-nav-toc');
  if (tocTab) tocTab.style.display = 'none';
})();

/* 分类/标签索引页（Round 76 的 taxonomy-index.js 把统计块插在 .post-body 之前），
   于是页面自带的说明文字被挤到网格下面，读起来像「先看表、后看说明」。
   这里把统计块挪到正文之后：标题 → 正文说明 → 分类/标签网格。 */
(function () {
  'use strict';
  var index = document.querySelector('.post-block .tag-index, main .tag-index');
  var body = document.querySelector('.post-block .post-body, main .post-body');
  if (!index || !body || index.parentNode !== body.parentNode) return;
  // 已经排在正文后面就什么都不做
  if (body.compareDocumentPosition(index) & Node.DOCUMENT_POSITION_FOLLOWING) return;
  body.parentNode.insertBefore(index, body.nextSibling);
})();
