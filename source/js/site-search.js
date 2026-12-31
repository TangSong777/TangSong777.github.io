(function () {
  'use strict';

  /*
   * 站内搜索：Ctrl/⌘ + K 或点右下角的放大镜打开。
   *
   * 索引由 scripts/search-index.js 在构建期生成，78 篇笔记约 66 KB，
   * 所以第一次打开时才 fetch，首屏一点负担都不加。
   *
   * 匹配规则：
   * - 空格分词，词之间是「与」关系（「numpy 广播」要两者都出现）
   * - 标题命中 > 小节标题命中 > 正文命中，同权重按标题长度短的靠前
   */

  var ENDPOINT = '/search-index.json';
  var compareTitles = new Intl.Collator('zh-Hans-CN').compare;
  var loading = null;
  var items = null;
  var overlay = null;
  var input = null;
  var resultBox = null;
  var lastFocus = null;
  var activeIndex = -1;
  // 视觉上是列表上方的「N 条结果」，同时对屏幕阅读器播报结果数量。
  // 必须常驻 DOM、只改 textContent —— 整体 innerHTML 重建不会触发 aria-live。
  var statusBox = null;

  function escapeHtml(text) {
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function escapeRegExp(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function highlighter(terms) {
    var pattern = new RegExp('(' + terms.slice().sort(function (a, b) {
      return b.length - a.length;
    }).map(escapeRegExp).join('|') + ')', 'gi');
    return function mark(text) {
      return String(text).split(pattern).map(function (part, index) {
        var escaped = escapeHtml(part);
        return index % 2 ? '<mark>' + escaped + '</mark>' : escaped;
      }).join('');
    };
  }

  function load() {
    if (items) return Promise.resolve(items);
    if (loading) return loading;
    loading = fetch(ENDPOINT, { credentials: 'same-origin' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (data) {
        if (!Array.isArray(data && data.items)) throw new Error('Invalid search index');
        items = data.items.map(function (item) {
          item.searchTitle = item.t.toLowerCase();
          item.searchHeadings = (item.h || []).join(' ').toLowerCase();
          item.searchBody = (item.s || '').toLowerCase();
          return item;
        });
        return items;
      })
      .finally(function () {
        loading = null;
      });
    return loading;
  }

  // 正文中段的关键词存成 2-gram：长词拆成相邻 2-gram 全部命中才算。
  function gramsMatch(grams, term) {
    if (!grams) return false;
    if (term.length <= 2) return grams.indexOf(term) !== -1;
    for (var i = 0; i < term.length - 1; i += 1) {
      if (grams.indexOf(term.slice(i, i + 2)) === -1) return false;
    }
    return true;
  }

  function score(item, terms, allowPartial) {
    var title = item.searchTitle;
    var headings = item.searchHeadings;
    var body = item.searchBody;
    var grams = item.g2 || '';
    var total = 0;
    var hits = 0;

    for (var i = 0; i < terms.length; i += 1) {
      var term = terms[i];
      if (title.indexOf(term) !== -1) {
        total += 60;
        hits += 1;
      } else if (headings.indexOf(term) !== -1) {
        total += 25;
        hits += 1;
      } else if (gramsMatch(grams, term)) {
        total += 15;
        hits += 1;
      } else if (body.indexOf(term) !== -1) {
        total += 10;
        hits += 1;
      } else if (!allowPartial) {
        return -1;
      }
    }

    if (!hits) return -1;
    // 放宽时：命中词越多的越靠前。
    if (allowPartial) total += hits * 20;

    // 标题越短越可能是读者要找的那篇（「NumPy专项」优于「NumPy 学习路线汇总」）。
    if (title.indexOf(terms[0]) !== -1) total += Math.max(0, 12 - item.t.length / 4);
    return total;
  }

  function rank(terms, allowPartial) {
    return (items || [])
      .map(function (item) {
        return { item: item, score: score(item, terms, allowPartial) };
      })
      .filter(function (row) {
        return row.score > 0;
      })
      .sort(function (a, b) {
        if (b.score !== a.score) return b.score - a.score;
        return compareTitles(a.item.t, b.item.t);
      })
      .slice(0, 30)
      .map(function (row) {
        return row.item;
      });
  }

  function search(query) {
    var terms = String(query || '')
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    if (!terms.length) return [];

    var results = rank(terms, false);
    // 「路由器 后台」这类多词查询要求每篇同时命中全部词，常常一条都没有；
    // 退回「命中任意一词、命中越多越靠前」，至少把相关方向给出来。
    if (!results.length && terms.length > 1) results = rank(terms, true);
    return results;
  }

  function render(terms) {
    var rows = search(terms.join(' '));
    activeIndex = -1;
    resultBox.scrollTop = 0;

    if (!terms.length) {
      setStatus('');
      resultBox.innerHTML = '<p class="site-search-tip">输入关键词，会同时搜标题、小节标题和正文。</p>';
      return;
    }

    if (!rows.length) {
      setStatus('没有找到相关的内容');
      resultBox.innerHTML = '<p class="site-search-tip">没有找到相关的内容，换个词试试。</p>';
      return;
    }

    setStatus(rows.length + ' 条结果');
    // 笔记和文章分开列：读者找「那个知识点」和找「那篇博客」是两种意图。
    var groups = [
      { label: '主题笔记', items: rows.filter(function (item) { return item.k !== 'post'; }) },
      { label: '博客文章', items: rows.filter(function (item) { return item.k === 'post'; }) },
    ].filter(function (group) {
      return group.items.length > 0;
    });

    var html = '';
    var index = 0;
    var mark = highlighter(terms);
    groups.forEach(function (group) {
      html += '<p class="site-search-sep">' + group.label + ' · ' + group.items.length + '</p>';
      html += '<ul class="site-search-list">';
      group.items.forEach(function (item) {
        var heading = '';
        // 把命中的小节标题单独列出来，比只给正文片段更接近读者想找的东西。
        for (var i = 0; i < (item.h || []).length; i += 1) {
          var hit = terms.some(function (term) {
            return item.h[i].toLowerCase().indexOf(term) !== -1;
          });
          if (hit) {
            heading = item.h[i];
            break;
          }
        }
        html += '<li><a href="' + escapeHtml(item.u) + '" data-index="' + index + '">';
        html += '<span class="site-search-title">' + mark(item.t) + '</span>';
        if (item.g) html += '<span class="site-search-group">' + escapeHtml(item.g) + '</span>';
        if (heading) html += '<span class="site-search-heading">' + mark(heading) + '</span>';
        if (item.s) html += '<span class="site-search-excerpt">' + mark(item.s) + '</span>';
        html += '</a></li>';
        index += 1;
      });
      html += '</ul>';
    });
    resultBox.innerHTML = html;
  }

  function setStatus(text) {
    if (!statusBox) return;
    statusBox.textContent = text;
  }

  function moveActive(delta) {
    var links = resultBox.querySelectorAll('.site-search-list a');
    if (!links.length) return;
    if (activeIndex >= 0) {
      links[activeIndex].classList.remove('is-active');
      links[activeIndex].removeAttribute('aria-current');
    }
    if (activeIndex < 0 && delta < 0) activeIndex = 0;
    activeIndex = (activeIndex + delta + links.length) % links.length;
    links[activeIndex].classList.add('is-active');
    links[activeIndex].setAttribute('aria-current', 'true');
    setStatus((activeIndex + 1) + ' / ' + links.length + ' · ' + links[activeIndex].querySelector('.site-search-title').textContent);
    links[activeIndex].scrollIntoView({ block: 'nearest' });
  }

  function close() {
    if (!overlay) return;
    var node = overlay;
    overlay = null;
    node.inert = true;
    node.classList.remove('is-open');
    document.body.classList.remove('site-search-open');
    var animations = node.getAnimations ? node.getAnimations() : [];
    if (animations.length) {
      Promise.allSettled(animations.map(function (a) { return a.finished; })).then(function () { node.remove(); });
    } else node.remove();
    if (lastFocus && lastFocus.isConnected) lastFocus.focus({ preventScroll: true });
    input = resultBox = statusBox = null;
    activeIndex = -1;
    lastFocus = null;
  }

  function open() {
    if (overlay) return;
    lastFocus = document.activeElement;

    overlay = document.createElement('div');
    overlay.className = 'site-search';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', '站内搜索');

    var panel = document.createElement('div');
    panel.className = 'site-search-panel';

    var field = document.createElement('div');
    field.className = 'site-search-field';

    var icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML = '<circle cx="11" cy="11" r="7"></circle><path d="M20 20l-3.6-3.6"></path>';
    field.appendChild(icon);

    input = document.createElement('input');
    input.type = 'search';
    input.className = 'site-search-input';
    input.placeholder = '搜索笔记标题、小节或正文…';
    input.setAttribute('aria-label', '搜索关键词');
    input.setAttribute('autocomplete', 'off');
    field.appendChild(input);

    var hint = document.createElement('button');
    hint.type = 'button';
    hint.setAttribute('aria-label', '关闭搜索');
    hint.addEventListener('click', close);
    hint.className = 'site-search-kbd';
    hint.textContent = 'Esc';
    field.appendChild(hint);

    panel.appendChild(field);

    statusBox = document.createElement('p');
    statusBox.className = 'site-search-count';
    statusBox.setAttribute('role', 'status');
    statusBox.setAttribute('aria-live', 'polite');
    statusBox.setAttribute('aria-atomic', 'true');
    panel.appendChild(statusBox);

    resultBox = document.createElement('div');
    resultBox.className = 'site-search-results';
    resultBox.innerHTML = '<p class="site-search-tip">正在载入索引…</p>';
    panel.appendChild(resultBox);

    overlay.appendChild(panel);
    document.body.appendChild(overlay);
    document.body.classList.add('site-search-open');
    var panelOverlay = overlay;
    window.requestAnimationFrame(function () {
      if (overlay === panelOverlay) overlay.classList.add('is-open');
    });

    input.focus();

    var lastQuery = null;
    var composing = false;
    function updateResults() {
      if (overlay !== panelOverlay) return;
      if (items) {
        if (composing || input.value === lastQuery) return;
        lastQuery = input.value;
        render(lastQuery.trim().toLowerCase().split(/\s+/).filter(Boolean));
        return;
      }
      if (loading && resultBox.getAttribute('aria-busy') === 'true') return;
      resultBox.setAttribute('aria-busy', 'true');
      resultBox.textContent = '正在载入索引…';
      load().then(updateResults, function () {
        if (overlay !== panelOverlay) return;
        resultBox.textContent = '索引加载失败，继续输入或重新打开可重试。';
      }).finally(function () {
        if (overlay === panelOverlay) resultBox.removeAttribute('aria-busy');
      });
    }
    input.addEventListener('input', function (event) {
      if (!event.isComposing) updateResults();
    });
    input.addEventListener('compositionstart', function () { composing = true; });
    input.addEventListener('compositionend', function () {
      composing = false;
      updateResults();
    });

    input.addEventListener('keydown', function (event) {
      if (composing || event.isComposing || event.keyCode === 229) return;
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        moveActive(1);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        moveActive(-1);
      } else if (event.key === 'Enter') {
        var links = resultBox.querySelectorAll('.site-search-list a');
        var target = activeIndex >= 0 ? links[activeIndex] : links[0];
        if (target) {
          event.preventDefault();
          window.location.href = target.getAttribute('href');
        }
      }
    });

    overlay.addEventListener('keydown', function (event) {
      if (event.key !== 'Tab' || event.isComposing) return;
      var links = resultBox.querySelectorAll('a[href]');
      var end = links[links.length - 1] || hint;
      if (event.shiftKey ? event.target === input : event.target === end) {
        event.preventDefault();
        (event.shiftKey ? end : input).focus();
      }
    });
    overlay.addEventListener('click', function (event) {
      if (event.target === overlay) close();
    });

    updateResults();
  }

  function isTyping(target) {
    if (!target) return false;
    var tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
  }

  function buildTrigger() {
    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'site-search-trigger';
    button.setAttribute('aria-label', '站内搜索（Ctrl 加 K）');
    button.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="M20 20l-3.6-3.6"></path></svg>' +
      '<span class="site-search-trigger-label">搜索</span>';
    button.addEventListener('click', open);
    document.body.appendChild(button);
  }

  document.addEventListener('keydown', function (event) {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    var key = (event.key || '').toLowerCase();
    if ((event.ctrlKey || event.metaKey) && key === 'k') {
      event.preventDefault();
      if (overlay) close();
      else open();
      return;
    }
    if (key === 'escape' && overlay) {
      event.preventDefault();
      close();
      return;
    }
    // 单按 / 也能开，和 GitHub、思源一致；输入框里打字时不拦。
    if (key === '/' && !overlay && !isTyping(event.target) && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      open();
    }
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', buildTrigger);
  } else {
    buildTrigger();
  }
})();
