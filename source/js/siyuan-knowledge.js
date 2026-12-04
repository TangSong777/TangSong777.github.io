(function () {
  'use strict';
  var data = window.SiyuanKnowledgeData;
  if (!data || !Array.isArray(data.documents)) return;

  function normalize(path) {
    // Round 35b：这里原来用 decodeURI，它对「保留字符」的百分号编码不做解码 ——
    // `/siyuan/其他笔记/Rock5B%2B/串流方案/` 里的 %2B（加号）会原样留着，
    // 而树数据里的 url 写的是真的 `+`，两者永远不相等：
    //   当前页 → /siyuan/其他笔记/Rock5B%2B/串流方案
    //   树节点 → /siyuan/其他笔记/Rock5B+/串流方案
    // 结果是所有路径含 `+` 的笔记都没有 is-current 高亮，revealCurrentInTree()
    // 也永远找不到「当前项」。必须用 decodeURIComponent。
    try { path = decodeURIComponent(path); } catch (_) {}
    return (path.replace(/index\.html$/, '').replace(/\/+$/, '') || '/');
  }

  var currentPath = normalize(location.pathname);

  var knowledgeRoot = normalize((document.querySelector('script[src*="siyuan-knowledge.js"]') || {}).src ? new URL(document.querySelector('script[src*="siyuan-knowledge.js"]').src).pathname.replace(/js\/siyuan-knowledge\.js$/, 'siyuan/') : '/siyuan/');
  if (!(currentPath === knowledgeRoot || currentPath.indexOf(knowledgeRoot + '/') === 0)) return;
  document.body.classList.add('siyuan-mode');

  function focusReferencedBlock() {
    if (!location.hash) return;
    var id;
    try { id = decodeURIComponent(location.hash.slice(1)); } catch (_) { id = location.hash.slice(1); }
    if (!/^\d{14}-[a-z0-9]{7}$/i.test(id)) return;
    var anchor = document.getElementById(id);
    if (!anchor) return;
    var target = anchor.closest('h1, h2, h3, h4, h5, h6, li, blockquote, p') || anchor.parentElement || anchor;
    window.setTimeout(function () {
      target.scrollIntoView({ block: 'center', behavior: 'auto' });
      target.classList.remove('siyuan-reference-focus');
      void target.offsetWidth;
      target.classList.add('siyuan-reference-focus');
    }, 80);
  }

  focusReferencedBlock();
  window.addEventListener('hashchange', focusReferencedBlock);


})();

/* 笔记正文里每条链接前有一个 📄。没装 emoji 字体的系统（板子实测 emoji 字体数 = 0）
   会把它渲染成豆腐块 □，看着像排版坏了。这里把字符剥掉、给 li 打标记，
   由 CSS 画一个小文档图标，Windows / Linux 一致。 */
(function () {
  'use strict';
  function decorateDocLinks() {
    var items = document.querySelectorAll('.post-body li');
    for (var i = 0; i < items.length; i++) {
      var li = items[i];
      // siyuan 导出的列表有两种形态：
      //   <li>📄 <a>…</a></li>            ← 文字节点直接在 li 下
      //   <li><p>📄 <a>…</a></p></li>     ← 多包一层 p（大部分页面是这种）
      // 早先只认第一种，于是同一份目录里一部分行换成了小文档图标、另一部分还留着彩色 emoji，
      // 在没装 emoji 字体的机器上（开发板就是这样）后者直接渲染成方框。
      // 只认 📄。用 surrogate 高字节判断会把 📘 🔗 📋 🔐 一起剥掉（实测会误伤 10 处）。
      var first = li.firstChild;
      if (first && first.nodeType === 1 && first.tagName === 'P') first = first.firstChild;
      if (first && first.nodeType === 3) {
        // 只剥「这是一篇文档」这一类的标记，换成统一的灰色文档图标：
        //   📄 单篇文档、📑 目录/索引、📁 分组、📘 手册
        // 主题图标（📜 🔗 🔐 🐧 🖥 🧩 ⚙ …）保留，它们各自代表内容主题，不是「文档」的同义符号。
        //
        // 注意：emoji 是代理对。早先用 charAt(0) 取「第一个字符」，拿到的是高代理 U+D83D；
        // 再拿它去 DOC_MARKS（同样以 U+D83D 开头）里 indexOf，任何 U+D83D 开头的 emoji
        // （📜 📅 🗂 📋 …）都会命中下标 0，于是被当作文档标记剥掉 —— 一页目录里所有图标
        // 就都变成了同一个灰色文档图标。必须按码点比较。
        var DOC_MARKS = [0x1F4C4, 0x1F4D1, 0x1F4C1, 0x1F4D8];
        var trimmed = first.nodeValue.replace(/^\s+/, '');
        var cp = trimmed.codePointAt(0);
        if (DOC_MARKS.indexOf(cp) >= 0) {
          // 统一换成灰色文档图标
          li.className = (li.className ? li.className + ' ' : '') + 'doc-link';
          var lead = first.nodeValue.length - trimmed.length;
          first.nodeValue = first.nodeValue.slice(lead + String.fromCodePoint(cp).length);
        } else if (cp >= 0x1F000 && cp <= 0x1FAFF) {
          // 其它 emoji（📜 📅 🗂 📋 …）保留，但去掉项目符号：
          // 一个列表项前面同时有「圆点 + emoji」两个标记显得很挤。
          li.className = (li.className ? li.className + ' ' : '') + 'emoji-link';
        }
      }
    }
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', decorateDocLinks);
  } else {
    decorateDocLinks();
  }
})();
