/**
 * 为订阅器兼容再输出一份 /rss.xml（内容与 /atom.xml 相同）。
 *
 * 主题只生成 /atom.xml；不少阅读器默认轮询 /rss.xml，访问到 404 便判定
 * 「该站没有 feed」。GitHub Pages 不能做重定向，所以直接复制一份文件。
 */
'use strict';

const fs = require('fs');
const path = require('path');

hexo.extend.filter.register('after_generate', function () {
  const src = path.join(hexo.public_dir, 'atom.xml');
  const dest = path.join(hexo.public_dir, 'rss.xml');
  if (!fs.existsSync(src)) {
    hexo.log.warn('[feed] 找不到 atom.xml，跳过 rss.xml');
    return;
  }
  fs.copyFileSync(src, dest);
  hexo.log.info('[feed] 已写出 ' + dest);
});
