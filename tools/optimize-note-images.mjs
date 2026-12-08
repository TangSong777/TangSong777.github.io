#!/usr/bin/env node
/**
 * 笔记图片瘦身：把 source/images/siyuan 里的大 PNG 转成 WebP 并改写引用。
 *
 * 为什么需要它：思源导出的截图动辄 500KB~600KB，一篇 CNN 笔记光图片就 2.8MB，
 * 在国内访问 GitHub Pages 时每张要等好几秒。转成 WebP 后通常只剩 7%~15%。
 *
 * 用法：
 *   node tools/optimize-note-images.mjs           # 实际转换
 *   node tools/optimize-note-images.mjs --dry     # 只报告，不动文件
 *
 * 依赖：cwebp（apt install webp）。转换结果需要提交到仓库，
 * 构建（含 GitHub Actions）不需要 cwebp。
 *
 * 注意：重新跑 tools/import-siyuan-notes.mjs 会把 PNG 再拷回来，
 * 导入之后需要再执行一次本脚本。
 */
import { readdir, readFile, writeFile, stat, unlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';

const run = promisify(execFile);
const DRY = process.argv.includes('--dry');
const ASSET_DIR = 'source/images/siyuan';
const NOTE_ROOT = 'source/siyuan';
const MAX_WIDTH = 1400;
const MIN_BYTES = 60 * 1024;
const QUALITY = '82';

async function walk(dir, hit = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(full, hit);
    else if (/\.md$/i.test(entry.name)) hit.push(full);
  }
  return hit;
}

async function main() {
  if (!existsSync(ASSET_DIR)) {
    console.log(`[skip] ${ASSET_DIR} 不存在`);
    return;
  }

  const files = (await readdir(ASSET_DIR)).filter((f) => /\.(png|jpe?g)$/i.test(f));
  const converted = [];
  let before = 0;
  let after = 0;

  for (const name of files) {
    const src = path.join(ASSET_DIR, name);
    const info = await stat(src);
    if (info.size < MIN_BYTES) continue;

    const base = name.replace(/\.(png|jpe?g)$/i, '');
    const out = path.join(ASSET_DIR, `${base}.webp`);
    if (existsSync(out)) continue;

    before += info.size;
    if (DRY) {
      converted.push({ name, from: info.size, to: 0 });
      continue;
    }

    const args = ['-quiet', '-q', QUALITY, '-m', '6'];
    if (MAX_WIDTH > 0) args.push('-resize', String(MAX_WIDTH), '0');
    args.push(src, '-o', out);
    await run('cwebp', args);

    const outInfo = await stat(out);
    // 转换没带来明显收益就保留原图，删掉半成品。
    if (outInfo.size >= info.size * 0.85) {
      await unlink(out);
      console.log(`[keep] ${name}（WebP ${Math.round(outInfo.size / 1024)}KB 不比原图小）`);
      continue;
    }
    await unlink(src);
    after += outInfo.size;
    converted.push({ name: `${base}.webp`, from: info.size, to: outInfo.size });
  }

  if (DRY || !converted.length) {
    console.log(`[dry] 待转换 ${converted.length} 张`);
    converted.forEach((c) => console.log(`  ${Math.round(c.from / 1024)}KB  ${c.name}`));
    return;
  }

  // 改写所有笔记 Markdown 里的引用
  let touched = 0;
  for (const file of await walk(NOTE_ROOT)) {
    let body = await readFile(file, 'utf8');
    const original = body;
    for (const c of converted) {
      const oldName = c.name.replace(/\.webp$/, '');
      const re = new RegExp(`/images/siyuan/${oldName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.(png|jpe?g)`, 'gi');
      body = body.replace(re, `/images/siyuan/${c.name}`);
    }
    if (body !== original) {
      await writeFile(file, body);
      touched += 1;
    }
  }

  const pct = before ? Math.round((1 - after / before) * 100) : 0;
  console.log(`[完成] 转换 ${converted.length} 张，改写 ${touched} 个 Markdown`);
  console.log(`[体积] ${Math.round(before / 1024)}KB → ${Math.round(after / 1024)}KB（-${pct}%）`);
  converted
    .sort((a, b) => b.from - a.from)
    .slice(0, 8)
    .forEach((c) => console.log(`  ${Math.round(c.from / 1024)}KB → ${Math.round(c.to / 1024)}KB  ${c.name}`));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
