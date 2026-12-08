(function () {
  'use strict';

  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');

  function setupHomeReveal() {
    if (!document.body.classList.contains('blog-home-mode') || reduceMotion?.matches || !window.IntersectionObserver) return;
    var observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('reading-enter');
        observer.unobserve(entry.target);
      });
    }, { threshold: .08 });
    document.querySelectorAll('.blog-home-feed > .post-block, .blog-home-rail > section').forEach(function (card) {
      // Keep articles already visible at first paint outside the entrance animation.
      if (card.getBoundingClientRect().top >= window.innerHeight) observer.observe(card);
    });
  }

  function setupReadingSidebar() {
    var rail = document.querySelector('.reading-frame > .reading-sidebar');
    if (!rail) return;
    var frame = rail.parentElement;
    var nav = rail.querySelector('.sidebar-nav');
    nav?.addEventListener('click', function (event) {
      if (!event.target.closest('button')) return;
      nav.querySelectorAll('button').forEach(function (button) {
        button.setAttribute('aria-pressed', String(button.contains(event.target)));
      });
      rail.scrollTop = 0;
    });

    var dialog = document.querySelector('.reading-sidebar-dialog');
    var toggle = document.querySelector('.reading-sidebar-toggle');
    if (!toggle || typeof dialog?.showModal !== 'function') return;
    var wide = window.matchMedia('(min-width: 1200px)');
    function placeSidebar() {
      if (wide.matches && dialog.open) dialog.close();
      var host = wide.matches ? frame : dialog;
      if (rail.parentElement !== host) host.append(rail);
      toggle.hidden = wide.matches;
    }

    toggle.addEventListener('click', function () {
      dialog.showModal();
      toggle.setAttribute('aria-expanded', 'true');
      var current = rail.querySelector('.active-current > .nav-link');
      if (current) {
        var bounds = rail.getBoundingClientRect();
        var row = current.getBoundingClientRect();
        if (row.top < bounds.top + (nav?.offsetHeight || 0) || row.bottom > bounds.bottom) {
          rail.scrollTop += row.top - bounds.top - bounds.height / 2;
        }
      }
    });
    dialog.addEventListener('close', function () {
      toggle.setAttribute('aria-expanded', String(dialog.open));
    });
    dialog.addEventListener('click', function (event) {
      if (event.target !== dialog) return;
      var bounds = dialog.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right ||
          event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
    });
    wide.addEventListener('change', placeSidebar);
    placeSidebar();
  }

  /* ── 3. 代码块复制 ───────────────────────────────────────── */
  function setupCodeCopy() {
    var blocks = document.querySelectorAll('figure.highlight');
    if (!blocks.length) return;

    Array.prototype.forEach.call(blocks, function (block) {
      if (block.querySelector('.code-copy-btn')) return;
      var codeHost = block.querySelector('td.code pre') || block.querySelector('pre');
      if (!codeHost) return;

      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'code-copy-btn';
      btn.textContent = '复制';
      btn.setAttribute('aria-label', '复制这段代码');

      btn.addEventListener('click', function () {
        var text = codeHost.innerText.replace(/\n$/, '');
        var done = function () {
          btn.textContent = '已复制';
          btn.classList.add('is-done');
          window.setTimeout(function () {
            btn.textContent = '复制';
            btn.classList.remove('is-done');
          }, 1600);
        };
        var fail = function () {
          btn.textContent = '复制失败';
          window.setTimeout(function () { btn.textContent = '复制'; }, 1600);
        };

        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(done, fail);
        } else {
          // 老浏览器 / 非安全上下文
          var area = document.createElement('textarea');
          area.value = text;
          area.setAttribute('readonly', '');
          area.style.cssText = 'position:fixed;left:-9999px;top:0;';
          document.body.appendChild(area);
          area.select();
          try { document.execCommand('copy'); done(); } catch (_) { fail(); }
          document.body.removeChild(area);
        }
      });

      block.appendChild(btn);
    });
  }

  /* ── 4. 阅读时长 ─────────────────────────────────────────── */
  /* 右侧目录卡片：补一个带百分比的卡头，并随滚动更新百分比。
     主题的 TOC 面板没有卡头，条目在窄栏里又被 ellipsis 截断，
     参考 yhblogs.cn 的 #card-toc 做了这一层。 */
  // 思源导出的文末「文档关系 / 本文引用 / 反向引用」也是 h2/h3，会被 NexT 收进目录。
  // 它们不是正文大纲，留在目录里既占位置又让人以为「大纲没了」。这里把它们摘掉；
  // 摘完如果一条不剩（说明这篇正文没有任何标题），就把右栏切回「站点概览」，
  // 免得留一个只有三条元信息的空目录。
  function pruneReferenceToc() {
    var toc = document.querySelector(".post-toc .nav");
    if (!toc) return;
    var refIds = {};
    Array.prototype.forEach.call(
      document.querySelectorAll(".post-body .siyuan-references [id]"),
      function (el) { refIds[el.id] = true; }
    );
    var removed = 0;
    Array.prototype.forEach.call(toc.querySelectorAll("li"), function (li) {
      var a = li.querySelector("a[href^='#']");
      if (!a) return;
      var id = a.getAttribute("href").slice(1);
      try { id = decodeURIComponent(id); } catch (e) {}
      if (!refIds[id]) return;
      if (li.parentNode) { li.parentNode.removeChild(li); removed += 1; }
    });
    if (!removed) return;

    // 删完可能出现空的分组 <ol>，一并收掉
    Array.prototype.forEach.call(toc.querySelectorAll("ol"), function (ol) {
      if (!ol.querySelector("li") && ol !== toc && ol.parentNode) ol.parentNode.removeChild(ol);
    });

    if (toc.querySelector("li")) return;
    var inner = document.querySelector(".sidebar-inner");
    if (!inner) return;
    inner.classList.remove("sidebar-toc-active");
    inner.classList.add("sidebar-overview-active");
    var tocTab = inner.querySelector(".sidebar-nav-toc");
    if (tocTab) tocTab.style.display = "none";
  }

  // 思源导出的标题常是 `## **1.卷积运算**`，NexT 的目录会连 <strong> 一起搬过去，
  // 于是目录里二级标题加粗、三级不加粗，看着像乱掉的层级。这里把 strong/em 拆掉，
  // 只保留纯文本，粗细交给 CSS（当前项加粗）。
  function normalizeTocText() {
    Array.prototype.forEach.call(document.querySelectorAll(".post-toc .nav-link"), function (a) {
      Array.prototype.forEach.call(a.querySelectorAll("strong, b, em, i, code"), function (el) {
        while (el.firstChild) el.parentNode.insertBefore(el.firstChild, el);
        el.parentNode.removeChild(el);
      });
    });
  }

  function setupTocCard() {
    normalizeTocText();
    pruneReferenceToc();

    var wrap = document.querySelector(".post-toc-wrap");
    var toc = wrap && wrap.querySelector(".post-toc");
    if (!wrap || !toc || wrap.querySelector(".toc-card-head")) return;

    var head = document.createElement("div");
    head.className = "toc-card-head";
    head.innerHTML =
      '<span class="toc-card-icon" aria-hidden="true">' +
      '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">' +
      '<path d="M4 6h16M4 12h10M4 18h13"/></svg></span>' +
      '<span>' + (wrap.closest('.reading-sidebar') ? '阅读进度' : '目录') + '</span>' +
      '<span class="toc-percentage">0%</span>';
    wrap.insertBefore(head, toc);

    var pct = head.querySelector(".toc-percentage");
    var body = document.querySelector(".post-body");
    if (!body || !pct) return;

    var ticking = false;
    function update() {
      ticking = false;
      var rect = body.getBoundingClientRect();
      var total = body.offsetHeight - window.innerHeight;
      var done = total > 0 ? (-rect.top) / total : 1;
      done = Math.max(0, Math.min(1, done));
      var label = Math.round(done * 100) + '%';
      if (pct.textContent !== label) pct.textContent = label;
    }
    function onScroll() {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(update);
    }
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    update();
  }

  function setupReadingTime() {
    var body = document.querySelector('body.blog-post-mode .post-body');
    if (!body) return;
    var holder = document.querySelector('body.blog-post-mode .post-meta-container');
    if (!holder || holder.querySelector('.post-reading-time')) return;
    // 优先塞进 .post-meta 这个 flex 行里；直接 append 到 container 会自成一行，
    // 让「· 约 N 分钟」孤零零挂在日期下面。
    var meta = holder.querySelector('.post-meta') || holder;

    var text = body.innerText || '';
    var cjk = (text.match(/[\u4e00-\u9fa5]/g) || []).length;
    var words = (text.replace(/[\u4e00-\u9fa5]/g, ' ').match(/[A-Za-z0-9]+/g) || []).length;
    // 中文按 400 字/分钟，英文按 220 词/分钟
    var minutes = Math.max(1, Math.round(cjk / 400 + words / 220));
    if (!cjk && !words) return;

    var span = document.createElement('span');
    span.className = 'post-reading-time';
    span.textContent = '· 约 ' + minutes + ' 分钟';
    meta.appendChild(span);
  }

  /* polish.js 是 defer 脚本，执行时机在「解析结束、DOMContentLoaded 之前」，
     而首页的 hero / 卡片是 siyuan-knowledge.js（下一个 defer 脚本）才拼出来的；
     直接跑会一条都匹配不到，所以统一等 DOMContentLoaded（此前的 defer 都已执行）。
     另挂 window.load 与超时兜底，防止脚本被异步加载时 DCL 已经错过。 */
  /* 宽表在窄屏上要横向滚动，可卡片边缘没有任何提示，读者不知道右边还有内容。
     这里只负责标出「谁真的能滚」，视觉提示交给 CSS 的渐变阴影
     （background-attachment: local / scroll，滚到最右自动消失）。 */

  /* NexT 的 utils.js 在运行时会对「全站所有 <table>」套一层 .table-container
     （wrapTableWithBox），连代码高亮里的行号表也包。而我们自己在构建期
     已经用 scripts/table-wrap.js 给正文的真表格包过了，结果：
       · 真表格被套两层，外层 scrollWidth == clientWidth，横滚提示永远不触发；
       · 代码块里多出一层 div，跟着影响 .code-container 的结构。
     这里把多出来的那层剥掉：代码块里的直接拆掉，正文里嵌套的只留一层。 */
  function normalizeTableWraps() {
    var inCode = document.querySelectorAll('figure.highlight .table-container');
    Array.prototype.forEach.call(inCode, function (box) {
      var table = box.querySelector('table');
      if (table && box.parentNode) box.parentNode.replaceChild(table, box);
    });
    var nested = document.querySelectorAll('.table-container > .table-container');
    Array.prototype.forEach.call(nested, function (inner) {
      var table = inner.firstElementChild;
      if (table && inner.parentNode) inner.parentNode.replaceChild(table, inner);
    });
  }

  function markScrollableTables() {
    var boxes = document.querySelectorAll('.post-body .table-container');
    Array.prototype.forEach.call(boxes, function (box) {
      if (box.closest('figure.highlight')) return;
      if (box.scrollWidth > box.clientWidth + 1) box.classList.add('is-scrollable');
      else box.classList.remove('is-scrollable');
    });
  }

  var tableTimer = null;
  window.addEventListener('resize', function () {
    window.clearTimeout(tableTimer);
    tableTimer = window.setTimeout(markScrollableTables, 180);
  });
  window.addEventListener('load', function () {
    window.setTimeout(markScrollableTables, 200);
  });

  function ready(fn) {
    if (document.readyState === 'complete') { fn(); return; }
    var done = false;
    function run() { if (done) return; done = true; fn(); }
    document.addEventListener('DOMContentLoaded', run);
    window.addEventListener('load', run);
    window.setTimeout(run, 1200);
  }

  /* 目录与标题锚点的跳转。
     NexT 的 registerSidebarTOC() 用的是 `target.getBoundingClientRect().top + scrollY`，
     它不知道页面顶部有 60px 的固定导航，点目录后标题会正好被盖住（实测 top 0）。
     这里在捕获阶段接管：scrollIntoView 会遵守 CSS 的 scroll-margin-top（92px）。 */
  function setupAnchorScroll() {
    /* 固定顶栏 60px + 32px 呼吸缝，与 CSS 的 scroll-margin-top 一致 */
    var OFFSET = 92;
    var correction;

    function jump(target) {
      window.clearTimeout(correction);
      var top = target.getBoundingClientRect().top + window.pageYOffset - OFFSET;
      window.scrollTo({ top: top, behavior: reduceMotion?.matches ? 'instant' : 'smooth' });
      if (reduceMotion?.matches) return;
      /* 文章页图片是懒加载的：滚动过程中上方图片撑开会把目标往下推，
         平滑滚动按开始时的坐标停下来就会「停短」，这里补一次校正。 */
      correction = window.setTimeout(function () {
        var drift = target.getBoundingClientRect().top - OFFSET;
        if (Math.abs(drift) > 12) {
          window.scrollTo({ top: window.pageYOffset + drift, behavior: 'auto' });
        }
      }, 700);
    }

    document.addEventListener('click', function (event) {
      var link = event.target && event.target.closest ? event.target.closest('a[href^="#"]') : null;
      if (!link) return;
      if (!link.classList.contains('nav-link') && !link.classList.contains('headerlink')) return;
      var raw = (link.getAttribute('href') || '').slice(1);
      if (!raw) return;
      var target = null;
      try { target = document.getElementById(decodeURIComponent(raw)); } catch (err) { target = null; }
      if (!target) return;
      event.preventDefault();
      event.stopPropagation();
      var dialog = link.closest('.reading-sidebar-dialog[open]');
      if (dialog) {
        dialog.close();
        if (!target.hasAttribute('tabindex')) target.tabIndex = -1;
        target.focus({ preventScroll: true });
      }
      jump(target);
      if (history.pushState) history.pushState(null, document.title, link.href);
    }, true);
  }

  /* Service Worker：把静态资源缓存到本地，二次打开不再重新下载 CSS/JS。
    只在 https（或 localhost）下注册，失败静默忽略，不影响其它功能。 */
  function setupKnowledgeIndexToc() {
    /* 索引页正文在构建期被提升成 7 个 h2 + 28 个 h3（见 scripts/siyuan-knowledge.js
       的 promoteIndexOutline），目录卡终于有内容可列。notes-v2.css 为了省版面在索引页
       用 display:none !important 把它收掉了，而它比 polish.css 后加载，所以这里用
       行内 !important 重新打开，不能再靠样式表覆盖。 */
    if (!document.body.classList.contains('is-knowledge-home')) return;
    var toc = document.getElementById('nv2-toc');
    if (!toc) return;
    toc.style.setProperty('display', 'block', 'important');
  }

  /* 沉浸阅读：隐藏右侧栏与目录，正文居中加宽。偏好存 localStorage。 */
  function setupReaderMode() {
    if (!document.body.classList.contains('blog-post-mode') && !document.body.classList.contains('siyuan-mode')) return;
    var btn = document.createElement('button');
    btn.className = 'reader-toggle';
    btn.type = 'button';
    btn.title = '沉浸阅读：隐藏侧栏与目录';
    btn.setAttribute('aria-label', '切换沉浸阅读模式');
    btn.textContent = '◧';
    function apply(on) {
      document.body.classList.toggle('reader-mode', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      try { localStorage.setItem('readerMode', on ? '1' : '0'); } catch (e) {}
    }
    btn.addEventListener('click', function () {
      apply(!document.body.classList.contains('reader-mode'));
    });
    document.body.appendChild(btn);
    try { if (localStorage.getItem('readerMode') === '1') apply(true); } catch (e) {}
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') return;
    window.setTimeout(function () {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(function () {});
    }, 1500);
  }

  ready(function () {
    setupReadingSidebar();
    setupHomeReveal();
    setupCodeCopy();
    setupReadingTime();
    setupTocCard();
    setupKnowledgeIndexToc();
    normalizeTableWraps();
    markScrollableTables();
    setupAnchorScroll();
    setupReaderMode();
    registerServiceWorker();
  });
})();
