/**
 * Typora 风格行内实时渲染（CodeMirror 6 扩展）
 *
 * 行为约定：
 *   · 光标不在某行 → 该行的 Markdown 标记符号隐藏，文本按格式渲染
 *   · 光标进入该行 → 标记符号恢复显示，可以直接改语法
 *
 * 底层始终是真正的 Markdown 源码，所以保存往返零损失。
 */
(function () {
  'use strict';

  var CM = window.CM;
  if (!CM) return;

  var Decoration = CM.Decoration;
  var ViewPlugin = CM.ViewPlugin;
  var WidgetType = CM.WidgetType;
  var syntaxTree = CM.syntaxTree;
  var ensureSyntaxTree = CM.ensureSyntaxTree;

  /* Round 43c: 解析没跑完也要渲染。
     syntaxTree(state) 读的是「后台增量解析的当前快照」—— 打开一篇长文时，
     树可能只解析到前几屏，后面还没有节点。原来的装饰只在
     docChanged / viewportChanged 时重建，而「解析又推进了一段」这两件事都不算，
     于是文档尾部（尤其表格这种整块 widget）会一直空着，直到你去滚动或改一个字。
     两个办法一起用：
       1. 生成装饰前对「要渲染到的位置」做一次有限时的同步解析；
       2. update 里发现语法树换了新对象就重建一次，兜住后台解析推进的情况。 */
  var EditorView = CM.EditorView;
  var tags = CM.tags;
  var HighlightStyle = CM.HighlightStyle;
  var syntaxHighlighting = CM.syntaxHighlighting;

  /* ---------------------------------------------------------------- widget */

  class ImageWidget extends WidgetType {
    constructor(url, alt) {
      super();
      this.url = url;
      this.alt = alt || '';
    }
    eq(other) {
      return other instanceof ImageWidget && other.url === this.url && other.alt === this.alt;
    }
    toDOM() {
      var wrap = document.createElement('span');
      var img = document.createElement('img');
      img.className = 'cm-md-image';
      img.loading = 'lazy';
      img.alt = this.alt;
      img.src = this.url;
      var self = this;
      img.addEventListener('error', function () {
        var fallback = document.createElement('span');
        fallback.className = 'cm-md-image-broken';
        fallback.textContent = '图片加载失败：' + (self.alt || self.url);
        wrap.replaceChildren(fallback);
      });
      wrap.append(img);
      return wrap;
    }
    ignoreEvent() { return false; }
  }

  class RuleWidget extends WidgetType {
    eq() { return true; }
    toDOM() {
      var span = document.createElement('span');
      span.className = 'cm-md-hr';
      return span;
    }
    ignoreEvent() { return true; }
  }

  class TaskWidget extends WidgetType {
    constructor(checked, from, to) {
      super();
      this.checked = checked;
      this.from = from;
      this.to = to;
    }
    eq(other) {
      return other instanceof TaskWidget
        && other.checked === this.checked
        && other.from === this.from
        && other.to === this.to;
    }
    toDOM(view) {
      var self = this;
      var span = document.createElement('span');
      span.className = 'cm-md-task' + (this.checked ? ' cm-md-task-done' : '');
      span.textContent = this.checked ? '✓' : '';
      span.title = this.checked ? '点击标记为未完成' : '点击标记为已完成';
      // 勾选框要能点。mousedown 上拦掉，避免光标先跳到别处再重建装饰导致点击丢失。
      span.addEventListener('mousedown', function (event) {
        event.preventDefault();
        event.stopPropagation();
        var marker = self.checked ? '[ ]' : '[x]';
        view.dispatch({
          changes: { from: self.from, to: self.to, insert: marker },
        });
      });
      return span;
    }
    ignoreEvent() { return true; }
  }

  /* -------------------------------------------------------------- 表格块级渲染
     块级 replace 装饰不能由 ViewPlugin 提供（CodeMirror 会抛
     "Block decorations may not be specified via plugins"），必须来自 state 派生的
     facet。所以表格渲染单独用 EditorView.decorations.compute 提供，与行内装饰的
     livePreview 插件并行存在：光标在表格外时看到真表格，点进表格就变回源码。 */
  class TableWidget extends WidgetType {
    /* Round 43: 表格卡点得进去。
       这个 widget 是 block replace，占位区间里没有可映射的文字，
       CodeMirror 的默认点击处理算不出文档位置 —— 以前点表格完全没反应，
       想改表格内容只能先用方向键把光标挪进去（或切源码模式）。
       这里自己接 mousedown，把选区落到表格起始位置，
       光标进入范围后 tablePreview 就不再替换，源码自然露出来。 */
    constructor(source, from, to) {
      super();
      this.source = source;
      this.from = from;
      this.to = to;
    }

    eq(other) {
      return other.source === this.source && other.from === this.from && other.to === this.to;
    }

    toDOM(view) {
      var wrap = document.createElement('div');
      wrap.className = 'cm-md-table-widget';
      var self = this;
      wrap.addEventListener('mousedown', function (event) {
        event.preventDefault();
        event.stopPropagation();
        /* 光标必须落在替换区间的「内部」，只贴边界时块级 replace 仍然会渲染出卡片，
           表现就是「点了没反应」。self.from + 1 一定在表格块里面。 */
        var anchor = typeof self.from === 'number' ? Math.min(self.from + 1, self.to || self.from + 1) : 0;
        if (view && typeof view.dispatch === 'function') {
          view.dispatch({ selection: { anchor: anchor, head: anchor }, scrollIntoView: true });
          view.focus();
        }
      });

      var rows = this.source.split('\n').filter(function (line) {
        return line.trim() !== '';
      });
      var cells = rows.map(function (line) {
        return line.trim().replace(/^\|/, '').replace(/\|$/, '')
          .split('|').map(function (cell) { return cell.trim(); });
      });

      var align = [];
      if (cells.length > 1 && /^[\s:|-]+$/.test(cells[1].join(''))) {
        align = cells[1].map(function (cell) {
          if (/^:.*:$/.test(cell)) return 'center';
          if (/^:/.test(cell)) return 'left';
          if (/:$/.test(cell)) return 'right';
          return '';
        });
        cells.splice(1, 1);
      }

      var table = document.createElement('table');
      cells.forEach(function (row, index) {
        var tr = document.createElement('tr');
        row.forEach(function (text, columnIndex) {
          var cell = document.createElement(index === 0 ? 'th' : 'td');
          if (align[columnIndex]) cell.style.textAlign = align[columnIndex];
          cell.textContent = text;
          tr.appendChild(cell);
        });
        table.appendChild(tr);
      });

      wrap.appendChild(table);
      return wrap;
    }

    ignoreEvent() {
      return false;
    }
  }

  class BulletWidget extends WidgetType {
    eq() { return true; }
    toDOM() {
      var span = document.createElement('span');
      span.className = 'cm-md-bullet';
      span.textContent = '•';
      return span;
    }
    ignoreEvent() { return true; }
  }

  /* ---------------------------------------------------------------- 样式 */

  var liveStyles = EditorView.baseTheme({
    /* 标题比例与 blogs 的 .post-body 完全一致：2 / 1.6 / 1.3 / 1.15 / 1.05 / 1 */
    '.cm-md-h1': { fontSize: '2em', fontWeight: '700', lineHeight: '1.35', color: 'var(--hanlin-accent-deep)' },
    '.cm-md-h2': { fontSize: '1.6em', fontWeight: '700', lineHeight: '1.4', color: 'var(--hanlin-accent-deep)' },
    '.cm-md-h3': { fontSize: '1.3em', fontWeight: '700', lineHeight: '1.45', color: 'var(--hanlin-accent-deep)' },
    '.cm-md-h4': { fontSize: '1.15em', fontWeight: '700', lineHeight: '1.5', color: 'var(--hanlin-accent-deep)' },
    '.cm-md-h5': { fontSize: '1.05em', fontWeight: '700', color: 'var(--hanlin-accent-deep)' },
    '.cm-md-h6': { fontSize: '1em', fontWeight: '700', color: 'var(--hanlin-muted)' },

    '.cm-md-strong': { fontWeight: '700' },
    '.cm-md-em': { fontStyle: 'italic' },
    '.cm-md-strike': { textDecoration: 'line-through', opacity: '.62' },
    '.cm-md-code': {
      fontFamily: 'ui-monospace, SFMono-Regular, "Cascadia Mono", Consolas, monospace',
      background: 'var(--hanlin-surface)',
      color: 'var(--hanlin-ink-soft)',
      borderRadius: '4px',
      padding: '.08em .32em',
      fontSize: '.88em',
    },
    '.cm-md-link': {
      color: 'var(--hanlin-accent-ink)',
      textDecoration: 'underline',
      textUnderlineOffset: '2px',
      cursor: 'pointer',
    },
    '.cm-md-quote-line': {
      borderLeft: '3px solid var(--hanlin-accent-ink)',
      boxShadow: 'inset 3px 0 0 var(--hanlin-selected-line)',
      paddingLeft: '.75em',
      color: 'var(--hanlin-accent-deep)',
      backgroundColor: 'var(--hanlin-row-hover)',
    },
    '.cm-md-bullet': {
      color: 'var(--hanlin-ink)',
      fontWeight: '700',
      display: 'inline-block',
      width: '.95em',
    },
    '.cm-md-hr': {
      display: 'inline-block',
      width: '100%',
      borderTop: '2px solid var(--hanlin-edge)',
      verticalAlign: 'middle',
      margin: '.4em 0',
    },
    '.cm-md-image': {
      display: 'block',
      maxWidth: '100%',
      borderRadius: '6px',
      margin: '.25em 0',
      border: '1px solid var(--hanlin-edge)',
    },
    '.cm-md-image-broken': {
      display: 'inline-block',
      padding: '.1em .45em',
      border: '1px dashed var(--hanlin-field-edge)',
      borderRadius: '4px',
      color: 'var(--hanlin-muted)',
      fontSize: '.9em',
    },
    '.cm-md-mark': { color: 'var(--hanlin-muted)' },

    /* 代码块：逐行加底色，视觉上连成一块 */
    '.cm-md-codeblock': {
      backgroundColor: 'var(--hanlin-surface)',
      fontFamily: 'ui-monospace, SFMono-Regular, "Cascadia Mono", Consolas, monospace',
      fontSize: '.88em',
    },
    '.cm-md-codeblock-first': {
      borderTopLeftRadius: '6px',
      borderTopRightRadius: '6px',
      paddingTop: '.35em',
    },
    '.cm-md-codeblock-last': {
      borderBottomLeftRadius: '6px',
      borderBottomRightRadius: '6px',
      paddingBottom: '.35em',
    },

    /* 任务列表勾选框 */
    '.cm-md-task': {
      display: 'inline-block',
      width: '1em',
      height: '1em',
      lineHeight: '1em',
      textAlign: 'center',
      borderRadius: '3px',
      border: '1.5px solid var(--hanlin-field-edge)',
      marginRight: '.35em',
      cursor: 'pointer',
      userSelect: 'none',
      transition: 'background-color .12s ease, border-color .12s ease',
      fontSize: '.85em',
      verticalAlign: 'baseline',
      color: 'var(--hanlin-ink)',
    },
    '.cm-md-task-done': {
      backgroundColor: 'var(--hanlin-accent)',
      borderColor: 'var(--hanlin-accent-ink)',
      color: 'var(--hanlin-action-ink)',
    },

    /* 表格：只做轻量的等宽与分隔感 */
    '.cm-md-table-line': {
      fontFamily: 'ui-monospace, SFMono-Regular, "Cascadia Mono", Consolas, monospace',
      fontSize: '.9em',
      color: 'var(--hanlin-ink-soft)',
    },
    '.cm-md-tok-keyword': { color: '#444', fontWeight: '700' },
    '.cm-md-tok-string': { color: '#880000' },
    '.cm-md-tok-number': { color: '#880000' },
    '.cm-md-tok-comment': { color: '#697070' },
    '.cm-md-tok-function': { color: '#880000', fontWeight: '700' },
    '.cm-md-tok-property': { color: '#444' },
    '.cm-md-tok-type': { color: '#880000' },
    '.cm-md-codeinfo': { color: 'var(--hanlin-muted)', fontStyle: 'italic' },
    '.cm-md-table-pipe': { color: 'var(--hanlin-field-edge)', fontWeight: '300' },
    '.cm-md-table-widget': {
      margin: '10px 0 14px 0',
    },
    /* 使用博客正文表格的颜色。 */
    '.cm-md-table-widget table': {
      borderCollapse: 'separate',
      borderSpacing: '0',
      width: '100%',
      fontSize: '.94em',
      lineHeight: '1.6',
      color: 'var(--hanlin-ink)',
      border: '1px solid var(--hanlin-edge)',
      borderRadius: '12px',
      overflow: 'hidden',
      display: 'table',
    },
    '.cm-md-table-widget th': {
      background: 'var(--hanlin-row-hover)',
      color: 'var(--hanlin-ink)',
      fontWeight: '700',
      padding: '9px 12px',
      borderBottom: '2px solid var(--hanlin-selected-line)',
      textAlign: 'left',
    },
    '.cm-md-table-widget td': {
      padding: '9px 12px',
      borderTop: '1px solid var(--hanlin-divider)',
    },
    '.cm-md-table-align': { color: 'var(--hanlin-muted)', fontStyle: 'italic', fontSize: '.82em' },
    '.cm-md-table-head': { fontWeight: '700', color: 'var(--hanlin-ink)' },
  });

  /* ---------------------------------------------------------------- 工具 */

  function collectActiveLines(state) {
    var lines = new Set();
    for (var i = 0; i < state.selection.ranges.length; i += 1) {
      var range = state.selection.ranges[i];
      var startLine = state.doc.lineAt(range.from).number;
      var endLine = state.doc.lineAt(range.to).number;
      for (var n = startLine; n <= endLine; n += 1) lines.add(n);
    }
    return lines;
  }

  var HIDE_WHEN_INACTIVE = new Set([
    'EmphasisMark',
    'CodeMark',
    'StrikethroughMark',
    'LinkMark',
    'URL',
    'QuoteMark',
    'ListMark',
    'HeaderMark',
  ]);

  /* ---------------------------------------------------------------- 主逻辑 */

  function buildDecorations(view) {
    try {
      return buildDecorationsUnsafe(view);
    } catch (err) {
      // 装饰构建抛异常时，CodeMirror 会静默丢掉整个插件，页面看起来"所有标记都露出来了"。
      // 把异常留在 window 上，方便在控制台 __CM_DECO_ERROR__ 里直接看到。
      window.__CM_DECO_ERROR__ = String((err && err.stack) || err);
      return { all: Decoration.none, atomic: Decoration.none };
    }
  }

  /* ---------------- 代码块轻量着色 ----------------
   * CodeMirror 的 parseMixed 在这套依赖组合下不产生子语言节点（nest 回调零调用），
   * 所以代码块内部的高亮自己分词，不依赖子语言 parser。够用且完全可控。 */
  var CODE_KEYWORDS = {
    js: ('var let const function return if else for while do switch case break continue new delete typeof instanceof in of '
      + 'class extends super this try catch finally throw async await yield import export from as default null undefined true false void').split(' '),
    python: ('def class return if elif else for while break continue import from as pass raise try except finally with '
      + 'lambda yield global nonlocal assert del in is not and or None True False self async await').split(' '),
    bash: ('if then else elif fi for while do done case esac function return exit local export source echo cd sudo '
      + 'set unset trap read eval exec test').split(' '),
    css: ('important media supports keyframes import charset font-face').split(' '),
    default: ('var let const function return if else for while class new this true false null undefined import export '
      + 'public private static void def self None True False').split(' '),
  };

  function codeKeywordSet(lang) {
    var key = lang === 'sh' ? 'bash' : lang;
    var list = CODE_KEYWORDS[key] || CODE_KEYWORDS.default;
    var set = Object.create(null);
    for (var i = 0; i < list.length; i += 1) set[list[i]] = true;
    return set;
  }

  // 返回相对偏移的 token：[{ from, to, cls }]
  function tokenizeCode(text, lang) {
    var tokens = [];
    var keywords = codeKeywordSet(lang);
    var hashComment = lang === 'python' || lang === 'bash' || lang === 'sh'
      || lang === 'yaml' || lang === 'yml' || lang === 'toml' || lang === 'ruby';
    var i = 0;
    var n = text.length;

    function push(from, to, cls) {
      if (to > from) tokens.push({ from: from, to: to, cls: cls });
    }

    while (i < n) {
      var ch = text.charAt(i);
      var next = text.charAt(i + 1);

      // 行注释
      if (hashComment && ch === '#' && text.charAt(i - 1) !== '\\') {
        var eol = text.indexOf('\n', i);
        if (eol < 0) eol = n;
        push(i, eol, 'cm-md-tok-comment');
        i = eol;
        continue;
      }
      if (!hashComment && ch === '/' && next === '/') {
        var eol2 = text.indexOf('\n', i);
        if (eol2 < 0) eol2 = n;
        push(i, eol2, 'cm-md-tok-comment');
        i = eol2;
        continue;
      }
      // 块注释
      if (ch === '/' && next === '*') {
        var close = text.indexOf('*/', i + 2);
        close = close < 0 ? n : close + 2;
        push(i, close, 'cm-md-tok-comment');
        i = close;
        continue;
      }
      // 字符串
      if (ch === '"' || ch === "'" || ch === '`') {
        var j = i + 1;
        while (j < n) {
          if (text.charAt(j) === '\\') { j += 2; continue; }
          if (text.charAt(j) === ch) { j += 1; break; }
          if (text.charAt(j) === '\n' && ch !== '`') break;
          j += 1;
        }
        push(i, Math.min(j, n), 'cm-md-tok-string');
        i = Math.min(j, n);
        continue;
      }
      // 数字（前面不能紧贴标识符字符，避免吃掉 foo2 里的 2）
      if (ch >= '0' && ch <= '9' && !/[A-Za-z_$]/.test(text.charAt(i - 1))) {
        var num = /^[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(text.slice(i));
        if (num) {
          push(i, i + num[0].length, 'cm-md-tok-number');
          i += num[0].length;
          continue;
        }
      }
      // 标识符 / 关键字 / 函数名 / 属性 / 类型
      if (/[A-Za-z_$]/.test(ch)) {
        var word = /^[A-Za-z_$][\w$]*/.exec(text.slice(i));
        var end = i + word[0].length;
        var body = word[0];
        if (keywords[body]) {
          push(i, end, 'cm-md-tok-keyword');
        } else if (text.charAt(i - 1) === '.') {
          push(i, end, 'cm-md-tok-property');
        } else if (body.charAt(0) >= 'A' && body.charAt(0) <= 'Z') {
          // 大驼峰优先判成类型：new Foo() / Foo.bar 这类更常见
          push(i, end, 'cm-md-tok-type');
        } else if (/^[ \t]*\(/.test(text.slice(end, end + 4))) {
          push(i, end, 'cm-md-tok-function');
        }
        i = end;
        continue;
      }
      i += 1;
    }
    return tokens;
  }

  // 把分词结果落到以 base 为原点的文档区间上
  function highlightCode(text, base, lang, out) {
    var tokens = tokenizeCode(text, lang);
    for (var i = 0; i < tokens.length; i += 1) {
      var t = tokens[i];
      out.push(Decoration.mark({ class: t.cls }).range(base + t.from, base + t.to));
    }
  }

  function buildDecorationsUnsafe(view) {
    var state = view.state;
    /* 用户要求：编辑时不显示 #、>、** 这类最终会被隐藏的语法符号。
       因此活动行也按普通行处理，activeLines 恒为空。
       若要恢复「光标所在行显示源码标记」的 Typora 行为，
       把下一行换回 collectActiveLines(state) 即可。 */
    var activeLines = new Set();
    var decorations = [];
    // 只收集 replace 装饰，供 atomicRanges 使用
    var atomicDecorations = [];

    /* CodeMirror 规定：由插件提供的装饰不能跨行，否则抛
       RangeError: Decorations that replace line breaks may not be specified via plugins。
       思源/lezer 的块级节点（HorizontalRule、ListMark 等）有时会把行尾换行
       也算进 node.to，直接拿来建 replace 装饰就会跨行。统一夹到行尾。 */
    function clampToLine(from, to) {
      if (to <= from) return to;
      var line = state.doc.lineAt(from);
      return to > line.to ? line.to : to;
    }

    function hide(from, to) {
      if (to <= from) return;
      to = clampToLine(from, to);
      if (to <= from) return;
      var deco = Decoration.replace({}).range(from, to);
      decorations.push(deco);
      atomicDecorations.push(deco);
    }

    function style(from, to, className) {
      if (to > from) decorations.push(Decoration.mark({ class: className }).range(from, to));
    }

    var visibleTo = state.doc.length;
    if (view.visibleRanges.length) {
      visibleTo = view.visibleRanges[view.visibleRanges.length - 1].to;
    }
    var tree = (ensureSyntaxTree && ensureSyntaxTree(state, Math.min(visibleTo + 2000, state.doc.length), 30)) || syntaxTree(state);

    /* ---- 前置属性区（YAML front matter）：Typora 里是一块灰色属性区 ----
       文档开头 --- … --- 之间的内容不是正文。不拦住的话，`title: xxx` 会被当成
       段落，`---` 会被当成水平分割线，整篇开头又粗又空。 */
    var fm = null;
    var docRef = state.doc;
    /* 开头可能先有几个空行（从别处复制过来时很常见），跳过它们再认 --- */
    var fmOpen = 0;
    for (var fo = 1; fo <= Math.min(docRef.lines, 5); fo += 1) {
      var foText = docRef.line(fo).text.trim();
      if (foText === '') continue;
      if (foText === '---' || foText === '---yaml') fmOpen = fo;
      break;
    }
    if (fmOpen && docRef.lines > fmOpen + 1) {
      var fmLimit = Math.min(docRef.lines, fmOpen + 300);
      for (var fi = fmOpen + 1; fi <= fmLimit; fi += 1) {
        var fmText = docRef.line(fi).text.trim();
        if (fmText === '---' || fmText === '...') {
          /* 光有 --- 包起来还不够：正文以水平分割线开头也很常见。
             这里再要求中间每一行都是 YAML 的「key: value」或空行，
             否则按普通正文处理，不做属性区样式。 */
          var looksYaml = true;
          for (var fy = fmOpen + 1; fy < fi; fy += 1) {
            var fyText = docRef.line(fy).text.trim();
            if (fyText === '') continue;
            if (!/^[-\w]+\s*:/.test(fyText) && fyText.charAt(0) !== '#') { looksYaml = false; break; }
          }
          if (looksYaml) fm = { from: docRef.line(fmOpen).from, to: docRef.line(fi).to, last: fi };
          break;
        }
      }
    }
    if (fm) {
      for (var fl = 1; fl <= fm.last; fl += 1) {
        decorations.push(Decoration.line({ class: 'cm-md-fm-line' }).range(docRef.line(fl).from));
      }
    }

    for (var r = 0; r < view.visibleRanges.length; r += 1) {
      var range = view.visibleRanges[r];

      tree.iterate({
        from: range.from,
        to: range.to,
        enter: function (node) {
          /* 属性区里的节点一律不套用任何 Markdown 装饰 */
          if (fm && node.from >= fm.from && node.to <= fm.to) return false;
          var name = node.name;
          var line = state.doc.lineAt(node.from);
          var isActive = activeLines.has(line.number);

          /* ---- 标题：整行放大 ---- */
          if (/^ATXHeading[1-6]$/.test(name)) {
            style(node.from, node.to, 'cm-md-h' + name.slice(-1));
            return true;
          }
          if (name === 'SetextHeading1') { style(node.from, node.to, 'cm-md-h1'); return true; }
          if (name === 'SetextHeading2') { style(node.from, node.to, 'cm-md-h2'); return true; }

          /* ---- 行内格式 ---- */
          if (name === 'StrongEmphasis') { style(node.from, node.to, 'cm-md-strong'); return true; }
          if (name === 'Emphasis') { style(node.from, node.to, 'cm-md-em'); return true; }
          if (name === 'Strikethrough') { style(node.from, node.to, 'cm-md-strike'); return true; }
          if (name === 'InlineCode') { style(node.from, node.to, 'cm-md-code'); return true; }
          if (name === 'Link') { style(node.from, node.to, 'cm-md-link'); return true; }
          /* ---- 引用：逐行加左边框，避免跨行时每行重复描边 ---- */
          if (name === 'Blockquote') {
            var bqStart = state.doc.lineAt(node.from).number;
            var bqEnd = state.doc.lineAt(node.to).number;
            for (var bqLine = bqStart; bqLine <= bqEnd; bqLine += 1) {
              var bqObj = state.doc.line(bqLine);
              decorations.push(Decoration.line({ class: 'cm-md-quote-line' }).range(bqObj.from));
            }
            return true;
          }

          /* ---- 图片：仅当独占一行时才替换成真实图片 ----
             行内图片保留源码，避免把段落切断 */
          if (name === 'Image') {
            if (!isActive) {
              var raw = state.doc.sliceString(node.from, node.to);
              var m = /^!\[([^\]]*)\]\(\s*([^)\s]+)/.exec(raw);
              if (m) {
                var lineFrom = line.from;
                var lineTo = line.to;
                var beforeText = state.doc.sliceString(lineFrom, node.from).trim();
                var afterText = state.doc.sliceString(node.to, lineTo).trim();
                var aloneOnLine = beforeText === '' && afterText === '';
                if (aloneOnLine) {
                  var imageDeco = Decoration.replace({
                    widget: new ImageWidget(m[2], m[1]),
                  }).range(node.from, clampToLine(node.from, node.to));
                  decorations.push(imageDeco);
                  atomicDecorations.push(imageDeco);
                  return false;
                }
              }
            }
            return true;
          }

          /* ---- 分隔线：替换成横线 ---- */
          if (name === 'HorizontalRule') {
            if (!isActive) {
              var ruleDeco = Decoration.replace({
                widget: new RuleWidget(),
              }).range(node.from, clampToLine(node.from, node.to));
              decorations.push(ruleDeco);
              atomicDecorations.push(ruleDeco);
              return false;
            }
            return true;
          }

          /* ---- 无序列表符号：普通项换成圆点，任务项只把 "-" 藏掉 ---- */
          if (name === 'ListMark') {
            var markText = state.doc.sliceString(node.from, node.to);
            // 后面紧跟 "[ ]" 或 "[x]" 说明这是任务列表项，勾选框由 TaskWidget 负责
            var afterMark = state.doc.sliceString(node.to, Math.min(node.to + 6, state.doc.length));
            var isTaskItem = /^\s+\[[ xX]\]/.test(afterMark);
            if (!isActive && /^[-*+]$/.test(markText)) {
              if (isTaskItem) {
                // 任务项：藏掉 "-" 与紧随其后的空格，让勾选框顶到行首
                var afterOne = node.to < state.doc.length ? state.doc.sliceString(node.to, node.to + 1) : '';
                hide(node.from, afterOne === ' ' ? node.to + 1 : node.to);
                return false;
              }
              var bulletDeco = Decoration.replace({
                widget: new BulletWidget(),
              }).range(node.from, clampToLine(node.from, node.to));
              decorations.push(bulletDeco);
              atomicDecorations.push(bulletDeco);
              return false;
            }
            return true;
          }

          /* ---- 代码块：逐行加底色，让整块看起来是一个盒子 ---- */
          if (name === 'FencedCode' || name === 'CodeBlock') {
            var startLine = state.doc.lineAt(node.from).number;
            var endLine = state.doc.lineAt(node.to).number;
            for (var ln = startLine; ln <= endLine; ln += 1) {
              var deco = Decoration.line({ class: 'cm-md-codeblock' });
              var lineObj = state.doc.line(ln);
              if (ln === startLine) deco = Decoration.line({ class: 'cm-md-codeblock cm-md-codeblock-first' });
              else if (ln === endLine) deco = Decoration.line({ class: 'cm-md-codeblock cm-md-codeblock-last' });
              decorations.push(deco.range(lineObj.from));
            }
            return true;
          }

          /* ---- 任务列表：[ ] / [x] ---- */
          // Task 是整个任务项的容器，范围覆盖正文（"- [x] 已完成的任务" 里的
          // "[x] 已完成的任务"），整体替换会把正文一起吞掉。只替换 TaskMarker。
          if (name === 'Task') return true;
          if (name === 'TaskMarker') {
            var marker = state.doc.sliceString(node.from, node.to);
            var taskMatch = /^\[([ xX])\]/.exec(marker);
            if (taskMatch && !isActive) {
              var taskDeco = Decoration.replace({
                widget: new TaskWidget(
                  taskMatch[1].toLowerCase() === 'x',
                  node.from,
                  clampToLine(node.from, node.to),
                ),
              }).range(node.from, clampToLine(node.from, node.to));
              decorations.push(taskDeco);
              atomicDecorations.push(taskDeco);
              return false;
            }
            return true;
          }

          /* ---- 代码块的语言标签 ---- */
          if (name === 'CodeInfo') {
            if (!isActive) style(node.from, node.to, 'cm-md-codeinfo');
            return false;
          }

          /* ---- 代码块正文：自己分词上色 ---- */
          if (name === 'CodeText') {
            var parent = node.node.parent;
            while (parent && parent.name !== 'FencedCode' && parent.name !== 'CodeBlock') parent = parent.parent;
            if (parent) {
              var infoNode = parent.getChild('CodeInfo');
              if (infoNode) {
                var lang = state.doc.sliceString(infoNode.from, infoNode.to).trim().split(/\s+/)[0].toLowerCase();
                if (lang) {
                  highlightCode(state.doc.sliceString(node.from, node.to), node.from, lang, decorations);
                }
              }
            }
            return false;
          }


          /* ---- 表格整块 ----
             光标不在表内时，整块由 tablePreview（EditorView.decorations.compute）
             替换成真表格。这里必须让路：同一段文字上既有 line 装饰又有 block replace
             时，CodeMirror 会丢掉块级替换，表现就是表格退回源码。
             光标进了表格才走下面那套「竖线弱化 + 表头加粗」的源码美化。 */
          if (name === 'Table') {
            var tableSelection = state.selection.main;
            if (!(tableSelection.from <= node.to && tableSelection.to >= node.from)) return false;
            return true;
          }

          /* ---- 表格：竖线弱化成网格线，表头加粗，对齐行再淡一档 ---- */
          if (name === 'TableDelimiter') {
            var delimText = state.doc.sliceString(node.from, node.to);
            if (delimText.length > 1) {
              /* 整段对齐行（| :--- | ---: |），压淡当分隔线看 */
              style(node.from, node.to, 'cm-md-table-align');
            } else {
              /* 单元格之间的单根竖线，弱化成网格线 */
              style(node.from, node.to, 'cm-md-table-pipe');
            }
            return false;
          }
          if (name === 'TableHeader' || name === 'TableRow') {
            style(node.from, node.to, 'cm-md-table-line');
            return true;
          }
          if (name === 'TableCell') {
            var cellParent = node.node.parent;
            if (cellParent && cellParent.name === 'TableHeader') {
              style(node.from, node.to, 'cm-md-table-head');
            }
            return false;
          }

          /* ---- 其余标记符号：非当前行时隐藏 ---- */
          if (HIDE_WHEN_INACTIVE.has(name)) {
            if (!isActive) {
              hide(node.from, node.to);
              return false;
            }
            style(node.from, node.to, 'cm-md-mark');
            return false;
          }

          return true;
        },
      });
    }

    decorations.sort(function (a, b) { return a.from - b.from || a.to - b.to; });
    atomicDecorations.sort(function (a, b) { return a.from - b.from || a.to - b.to; });
    return {
      all: Decoration.set((function () {
        var safe = [];
        for (var si = 0; si < decorations.length; si += 1) {
          var sr = decorations[si];
          if (sr.to > state.doc.lineAt(sr.from).to) continue;
          safe.push(sr);
        }
        return safe;
      })()),
      atomic: Decoration.set(atomicDecorations),
    };
  }

  /* 表格块级装饰：光标不在表格内时把整块替换成真表格，选区一进去就退回源码。 */
  function tableBlockStart(doc, tableFrom) {
    var line = doc.lineAt(tableFrom);
    while (line.number > 1) {
      var previous = doc.line(line.number - 1);
      if (previous.text.trim() !== '') break;
      line = previous;
    }
    return line.from;
  }

  var tickEffect = CM.StateEffect.define();

  /* Round 43d: 解析推进时重算整块装饰。
     表格 widget 是 block 装饰，只能来自 EditorView.decorations 的 compute，
     而 compute 只在它声明的依赖变化时才重算。原来依赖是 ['doc','selection']，
     于是「后台解析又多解析了一段」这件事它永远不知道 —— 打开一篇长文（40K 字符）
     时实测只有 1 张表格被渲染，滚到底也是 0 张，要等随便改一个字才补上。
     这里加一个 parseTick 状态字段：watch 插件发现语法树换了新对象就派发 tickEffect，
     compute 依赖里带上 parseTick，于是解析每推进一步就重算一次。
     tickEffect 不改文档，下一轮 startState 与 state 读到的是同一棵树，不会自激。 */
  var parseTick = CM.StateField.define({
    create: function () { return 0; },
    update: function (value, tr) {
      for (var i = 0; i < tr.effects.length; i += 1) {
        if (tr.effects[i].is(tickEffect)) return value + 1;
      }
      return value;
    },
  });

  var parseWatch = ViewPlugin.fromClass(
    class {
      update(update) {
        if (update.docChanged) return;
        // 组字期间不派发任何事务，否则输入法会把正在组的那几个字吐出来重排
        if (update.view.composing) return;
        if (CM.syntaxTree(update.state) !== CM.syntaxTree(update.startState)) {
          update.view.dispatch({ effects: tickEffect.of(null) });
        }
      }
    },
  );

  var tablePreview = EditorView.decorations.compute(['doc', 'selection', parseTick], function (state) {
    /* 表格是整块 widget，覆盖全文，解析得更彻底一点（预算 120ms，超时退回快照） */
    var tree = (ensureSyntaxTree && ensureSyntaxTree(state, state.doc.length, 120)) || syntaxTree(state);
    var ranges = state.selection.ranges;
    var items = [];

    tree.iterate({
      enter: function (node) {
        if (node.name !== 'Table') return;
        for (var index = 0; index < ranges.length; index += 1) {
          if (ranges[index].from <= node.to && ranges[index].to >= node.from) return false;
        }
        items.push(
          Decoration.replace({
            widget: new TableWidget(state.doc.sliceString(node.from, node.to), node.from, node.to),
            block: true,
          }).range(tableBlockStart(state.doc, node.from), node.to),
        );
        return false;
      },
    });

    return Decoration.set(items);
  });

  var livePreview = ViewPlugin.fromClass(
    class {
      constructor(view) {
        var result = buildDecorations(view);
        this.decorations = result.all;
        this.atomic = result.atomic;
      }
      update(update) {
        /* Round 43e: 中文输入法组字期间不动装饰。
           组字（composing）时每敲一个拼音就会触发一次 docChanged，
           过去每次都整棵重建装饰并替换 DOM —— 这正是「中文输入时字会跳、
           会重复、会吃字」的经典来源。组字期间只记一笔，等 compositionend
           之后的第一次 update（那时 view.composing 已经是 false）统一重建。 */
        /* 组字期间也必须重建：CodeMirror 会把插件装饰按变更映射到新文档上，
           而映射后的区间可能跨过换行（例如 `*` 单独一行被识别成 HorizontalRule，
           组字插入文本后区间被撑到 `*\n\n`），此时 CM 会抛
           RangeError: Decorations that replace line breaks may not be specified via plugins，
           随后整个编辑器崩掉（正文空白、行数塌到 1）。
           重建只是重算装饰、不改文档，不会干扰输入法组字。 */
        if (update.view.composing) this.deferred = true;
        else if (this.deferred) this.deferred = false;

        /* 只在这两种情况下重建：
             docChanged      —— 内容变了，装饰当然要重算
             viewportChanged —— 装饰是按 view.visibleRanges 逐段生成的，
                                滚动到新位置必须补上那一段
           特意不含 selectionSet：activeLines 恒为空（编辑时不显示源码标记），
           光标移动不会改变任何装饰的结果。以前每次点选、每次打字都白算一遍
           整棵语法树，长文档（近 400 行）在快速输入时会攒出可感的卡顿。 */
        if (update.docChanged || update.viewportChanged
            || (CM.syntaxTree(update.state) !== CM.syntaxTree(update.startState))) {
          var result = buildDecorations(update.view);
          this.decorations = result.all;
          this.atomic = result.atomic;
        }
      }
    },
    {
      decorations: function (value) { return value.decorations; },
      provide: function (plugin) {
        return EditorView.atomicRanges.of(function (view) {
          var instance = view.plugin(plugin);
          return instance ? instance.atomic : Decoration.none;
        });
      },
    },
  );

  /* ---------------------------------------------------------------- 语法高亮 */

  var markdownHighlight = HighlightStyle.define([
    /* --- Markdown 自身 --- */
    { tag: tags.heading, fontWeight: '700' },
    { tag: tags.strong, fontWeight: '700' },
    { tag: tags.emphasis, fontStyle: 'italic' },
    { tag: tags.strikethrough, textDecoration: 'line-through' },
    { tag: tags.link, color: 'var(--hanlin-accent-ink)' },
    { tag: tags.url, color: 'var(--hanlin-muted)' },
    { tag: tags.monospace, fontFamily: 'ui-monospace, monospace' },
    { tag: tags.quote, color: 'var(--hanlin-accent-deep)' },
    { tag: tags.list, color: 'var(--hanlin-ink)' },
    { tag: tags.contentSeparator, color: 'var(--hanlin-muted)' },

    /* --- 代码块里的编程语言 ---
       不补这一组的话，代码块能正确解析、也能折叠，但所有 token 都继承
       正文字色。编程语言保留 One Light 的语义颜色。 */
    { tag: [tags.keyword, tags.controlKeyword, tags.moduleKeyword, tags.definitionKeyword], color: '#a626a4' },
    { tag: [tags.string, tags.special(tags.string)], color: '#4e8a3f' },
    { tag: [tags.number, tags.bool, tags.null, tags.atom], color: '#b76b01' },
    { tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment], color: '#9aa1a8', fontStyle: 'italic' },
    { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: '#4078f2' },
    { tag: tags.variableName, color: '#3b4045' },
    { tag: [tags.propertyName, tags.attributeName], color: '#986801' },
    { tag: [tags.typeName, tags.className, tags.namespace], color: '#c18401' },
    { tag: [tags.tagName, tags.labelName], color: '#e45649' },
    { tag: [tags.operator, tags.punctuation, tags.bracket, tags.separator], color: '#5b6067' },
    { tag: [tags.regexp, tags.escape], color: '#c18401' },
    { tag: [tags.meta, tags.processingInstruction], color: '#9aa1a8' },
    { tag: tags.invalid, color: '#e45649', textDecoration: 'underline wavy #e45649' },
  ]);

  /* ---------------------------------------------------------------- 快捷键工具 */

  /**
   * 对选中文本套用/取消一层行内标记。
   * 已经包裹时再按一次会拆掉，符合 Typora 的直觉。
   */
  function toggleInlineMark(view, before, after, placeholder) {
    var state = view.state;
    var range = state.selection.main;
    var from = range.from;
    var to = range.to;
    var selected = state.sliceDoc(from, to);

    var outerFrom = from - before.length;
    var outerTo = to + after.length;
    var hasWrapper = outerFrom >= 0
      && outerTo <= state.doc.length
      && state.sliceDoc(outerFrom, from) === before
      && state.sliceDoc(to, outerTo) === after;

    if (hasWrapper) {
      view.dispatch({
        changes: [
          { from: outerFrom, to: from, insert: '' },
          { from: to, to: outerTo, insert: '' },
        ],
        selection: { anchor: outerFrom, head: outerFrom + selected.length },
      });
      return true;
    }

    var text = selected || (placeholder || '文本');
    view.dispatch({
      changes: { from: from, to: to, insert: before + text + after },
      selection: { anchor: from + before.length, head: from + before.length + text.length },
    });
    return true;
  }

  window.TyporaPreview = {
    livePreview: livePreview,
    liveStyles: liveStyles,
    highlight: syntaxHighlighting(markdownHighlight),
    toggleInlineMark: toggleInlineMark,
    tablePreview: tablePreview,
    parseWatch: parseWatch,
  };
})();
