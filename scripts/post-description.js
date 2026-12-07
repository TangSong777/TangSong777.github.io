/**
 * 详情页去掉与正文导语重复的 description。
 *
 * NexT 的 post.njk 会让详情页在 .post-meta-container 里再渲染一遍
 * post.description，而我们的文章正文开头往往已经有一段引用块导语
 * （思源文档的摘要块）。两段文字一模一样，读起来像复制粘贴。
 *
 * 这里只在「详情页」处理（详情页标题是 h1，首页列表是 h2），
 * 比较前 20 个字，相同就把 meta 区那份删掉，正文导语保留。
 */
'use strict';

function plain(html) {
  return String(html)
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, '')
    .trim();
}

hexo.extend.filter.register('after_render:html', function (str) {
  // 只有详情页有 <h1 class="post-title">，列表页是 h2
  if (!/<h1[^>]*class="[^"]*post-title/.test(str)) return str;

  const descMatch = str.match(/<div class="post-description">([\s\S]*?)<\/div>/);
  if (!descMatch) return str;

  const quoteMatch = str.match(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/);
  if (!quoteMatch) return str;

  const desc = plain(descMatch[1]);
  const quote = plain(quoteMatch[1]);
  if (desc.length < 8 || quote.length < 8) return str;

  const head = desc.slice(0, 20);
  if (!quote.startsWith(head)) return str;

  hexo.log.info('[post-description] 去掉重复导语：' + head);
  return str.replace(/<div class="post-description">[\s\S]*?<\/div>/, '');
});
