/**
 * 为订阅器兼容再输出一份 /rss.xml（内容与 /atom.xml 相同）。
 *
 * 主题只生成 /atom.xml；不少阅读器默认轮询 /rss.xml，访问到 404 便判定
 * 「该站没有 feed」。GitHub Pages 不能做重定向，所以直接复制一份文件。
 *
 * 注意：hexo 8 的 after_generate 触发在写盘之前（真正落盘由 CLI 的
 * Generator.firstGenerate 完成），此时 public/atom.xml 还不存在，必须从
 * 内存路由 hexo.route 取流再 set 到 rss.xml。
 */
'use strict';

hexo.extend.filter.register('after_generate', function () {
  const stream = hexo.route.get('atom.xml');
  if (!stream) {
    hexo.log.warn('[feed] 路由里没有 atom.xml，跳过 rss.xml');
    return;
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    stream.on('data', chunk => chunks.push(Buffer.from(chunk)));
    stream.on('end', () => {
      hexo.route.set('rss.xml', Buffer.concat(chunks));
      hexo.log.info('[feed] 已注册 rss.xml');
      resolve();
    });
    stream.on('error', reject);
  });
});
