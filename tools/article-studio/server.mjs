import { createServer } from 'node:http';
import { brotliCompressSync, gzipSync, constants as zlibConstants } from 'node:zlib';
import { readFile, writeFile, mkdir, readdir, stat, rename, unlink, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { createHmac, createPublicKey, randomBytes, scryptSync, timingSafeEqual, verify as verifySignature } from 'node:crypto';
import { spawn } from 'node:child_process';
import { verifyTotp } from './totp.mjs';
import { SSO_COOKIE, createSsoToken, ssoCookie, verifySsoToken } from '../shared/sso.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { networkInterfaces } from 'node:os';
import Hexo from 'hexo';
import { readSticky, writeSticky, planArticleOrder } from './pin-order.mjs';

const studioDir = dirname(fileURLToPath(import.meta.url));
const toolRepoDir = resolve(studioDir, '..', '..');
const repoDir = resolve(process.env.ARTICLE_STUDIO_REPO_DIR || toolRepoDir);
const postsDir = join(repoDir, 'source', '_posts');
const imagesDir = join(repoDir, 'source', 'images', 'posts');
const publicDir = join(studioDir, 'public');
const toastEditorDist = join(toolRepoDir, 'node_modules', '@toast-ui', 'editor', 'dist');
const networkMode = process.argv.includes('--network');
const authMode = String(process.env.ARTICLE_STUDIO_AUTH_MODE || (networkMode ? 'key' : 'local')).toLowerCase();
if (!['local', 'key', 'password', 'cloudflare'].includes(authMode)) throw new Error('ARTICLE_STUDIO_AUTH_MODE 只允许 local、key、password 或 cloudflare');
const host = authMode === 'key' ? '0.0.0.0' : '127.0.0.1';
const requestedPort = Number(process.env.ARTICLE_STUDIO_PORT || 4173);
const csrfToken = randomBytes(24).toString('hex');
const accessKey = authMode === 'key' ? randomBytes(24).toString('base64url') : '';
const passwordHash = String(process.env.ARTICLE_STUDIO_PASSWORD_HASH || '').trim();
const totpSecret = String(process.env.YANGHANLIN_TOTP_SECRET || process.env.ARTICLE_STUDIO_TOTP_SECRET || '').trim();
const ssoSecret = String(process.env.YANGHANLIN_SSO_SECRET || '').trim();
const sessionSecret = String(process.env.ARTICLE_STUDIO_SESSION_SECRET || '').trim();
const sessionMaxAgeSeconds = 12 * 60 * 60;
if (authMode === 'password' && (!passwordHash || !sessionSecret)) {
  throw new Error('密码模式必须设置 ARTICLE_STUDIO_PASSWORD_HASH 和 ARTICLE_STUDIO_SESSION_SECRET');
}
const maxBodyBytes = 25 * 1024 * 1024;
const renameStateFile = join(repoDir, '.article-studio-renames.json');
const privateValuesFile = join(repoDir, 'tools', 'siyuan-private-values.txt');
const studioSettingsFile = resolve(process.env.ARTICLE_STUDIO_SETTINGS_FILE || (process.platform === 'linux'
  ? '/srv/blog/state/article-studio-settings.json'
  : join(repoDir, '.article-studio-settings.json')));
const siyuanPrivacyFile = resolve(process.env.SIYUAN_PRIVACY_RULES_FILE || (process.platform === 'linux'
  ? '/srv/blog/state/siyuan-privacy-rules.json'
  : join(repoDir, '.siyuan-privacy-rules.json')));
const siyuanSourceDir = resolve(process.env.SIYUAN_SOURCE_DIR || join(repoDir, 'origin', '学习笔记.md'));
const historySourceDir = resolve(process.env.HISTORY_SOURCE_DIR || '/srv/blog/history-source');
const historyPrivacyFile = resolve(process.env.HISTORY_PRIVACY_RULES_FILE || (process.platform === 'linux'
  ? '/srv/blog/state/history-privacy-rules.json'
  : join(repoDir, '.history-privacy-rules.json')));
const historySyncScript = join(repoDir, 'tools', 'sync-history.mjs');
const articlePendingFile = '/srv/blog/state/article-pending-push.json';
const publishLockFile = '/srv/blog/locks/publish.lock';
const lockHolderFile = join(studioDir, 'lock-holder.mjs');
const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const allowedRemotes = new Set([
  'git@github.com:TangSong777/TangSong777.github.io.git',
  'https://github.com/TangSong777/TangSong777.github.io.git',
]);
const cloudflareIssuer = String(process.env.CF_ACCESS_TEAM_DOMAIN || '').replace(/\/$/, '');
const cloudflareAudience = String(process.env.CF_ACCESS_AUD || '').trim();
const allowedEmails = new Set(String(process.env.ARTICLE_STUDIO_ALLOWED_EMAILS || '')
  .split(',').map((item) => item.trim().toLowerCase()).filter(Boolean));
if (authMode === 'cloudflare' && (!cloudflareIssuer.startsWith('https://') || !cloudflareAudience || !allowedEmails.size)) {
  throw new Error('Cloudflare 模式必须设置 CF_ACCESS_TEAM_DOMAIN、CF_ACCESS_AUD 和 ARTICLE_STUDIO_ALLOWED_EMAILS');
}
let previewHexoPromise;
let previewAssetPromise;
let previewRenderQueue = Promise.resolve();
let cloudflareKeysCache;
let localPublishing = false;
let publishRequestActive = false;

function send(res, status, body, contentType = 'application/json; charset=utf-8', extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex, nofollow',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    // index.html 里有一段内联的 /api/config 预取脚本（提前并行发出，省一次往返）。
    // CSP 只放行 'self' 时它会被静默拦掉并在控制台报错，这里按内容哈希放行；
    // 改动那段内联脚本必须同步更新这个 sha256（对脚本正文算，不含 <script> 标签）。
    'Content-Security-Policy': "default-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'sha256-6Xn2+Rak8nbPG+FsxONe1jZI2LFvARGpYvwGjT+SbkU='; frame-src 'self'; connect-src 'self'",
    ...extraHeaders,
  });
  res.end(contentType.startsWith('application/json') ? JSON.stringify(body) : body);
  return true;
}

function fail(res, status, message, details = '') {
  send(res, status, { ok: false, message, details });
}

function parseCookies(req) {
  return Object.fromEntries(String(req.headers.cookie || '').split(';').map((part) => {
    const index = part.indexOf('=');
    if (index < 0) return ['', ''];
    return [part.slice(0, index).trim(), decodeURIComponent(part.slice(index + 1).trim())];
  }).filter(([key]) => key));
}

function encodeBase64Url(value) {
  return Buffer.from(value).toString('base64url');
}

function createSessionToken() {
  const payload = encodeBase64Url(JSON.stringify({
    exp: Math.floor(Date.now() / 1000) + sessionMaxAgeSeconds,
    nonce: randomBytes(24).toString('base64url'),
  }));
  const signature = createHmac('sha256', sessionSecret).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

function verifySessionToken(token) {
  const [payload, signature] = String(token || '').split('.');
  if (!payload || !signature) return null;
  const expected = createHmac('sha256', sessionSecret).update(payload).digest();
  const supplied = Buffer.from(signature, 'base64url');
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return Number.isFinite(data.exp) && data.exp >= Math.floor(Date.now() / 1000) ? data : null;
  } catch {
    return null;
  }
}

function verifyPassword(value) {
  const parts = passwordHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !/^[a-f0-9]{128}$/i.test(expectedHex)) return false;
  const actual = scryptSync(String(value || ''), Buffer.from(salt, 'hex'), 64);
  const expected = Buffer.from(expectedHex, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function isSecureRequest(req) {
  if (String(req.headers['x-forwarded-proto'] || '').toLowerCase() === 'https') return true;
  try { return JSON.parse(String(req.headers['cf-visitor'] || '{}')).scheme === 'https'; } catch { return false; }
}

function sessionCookie(token, maxAge = sessionMaxAgeSeconds, secure = false) {
  return `article_studio_session=${encodeURIComponent(token)}; Max-Age=${maxAge}; Path=/; HttpOnly;${secure ? ' Secure;' : ''} SameSite=Lax`;
}

/** 经 Cloudflare Tunnel 时 remoteAddress 恒为回环地址，真实来源在 cf-connecting-ip。 */
function clientAddress(req) {
  const cf = String(req.headers['cf-connecting-ip'] || '').trim();
  if (cf) return cf;
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  if (forwarded) return forwarded;
  return String(req.socket.remoteAddress || 'unknown');
}

const failedLogins = new Map();
function loginAllowed(address) {
  const now = Date.now();
  const item = failedLogins.get(address);
  if (!item || item.resetAt <= now) return true;
  return item.count < 8;
}

function recordFailedLogin(address) {
  const now = Date.now();
  const item = failedLogins.get(address);
  if (!item || item.resetAt <= now) failedLogins.set(address, { count: 1, resetAt: now + 15 * 60 * 1000 });
  else item.count += 1;
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBodyBytes) throw new Error('请求内容超过 25 MB，请压缩图片后重试。');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw new Error('请求数据格式无效。');
  }
}

function requireLocalMutation(req) {
  const origin = req.headers.origin;
  const hostHeader = req.headers.host;
  const sameOrigin = !origin || (() => {
    try { return new URL(origin).host === hostHeader; } catch { return false; }
  })();
  const fetchSite = String(req.headers['sec-fetch-site'] || 'same-origin');
  return sameOrigin
    && ['same-origin', 'none'].includes(fetchSite)
    && req.headers['x-article-studio-token'] === csrfToken;
}

function isLoopback(address) {
  return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(String(address || ''));
}

function decodeJwtPart(value) {
  return JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
}

async function cloudflareKeys() {
  if (cloudflareKeysCache?.expiresAt > Date.now()) return cloudflareKeysCache.keys;
  const response = await fetch(`${cloudflareIssuer}/cdn-cgi/access/certs`, {
    headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10000), redirect: 'error',
  });
  if (!response.ok) throw new Error(`Cloudflare Access 公钥读取失败：HTTP ${response.status}`);
  const data = await response.json();
  const keys = Array.isArray(data.keys) ? data.keys : [];
  if (!keys.length) throw new Error('Cloudflare Access 没有返回可用公钥');
  cloudflareKeysCache = { keys, expiresAt: Date.now() + 60 * 60 * 1000 };
  return keys;
}

export function verifyAccessJwtWithKeys(token, keys, { issuer, audience, emails, now = Math.floor(Date.now() / 1000) }) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new Error('缺少有效的 Cloudflare Access JWT');
  let header;
  let payload;
  try {
    header = decodeJwtPart(parts[0]);
    payload = decodeJwtPart(parts[1]);
  } catch {
    throw new Error('Cloudflare Access JWT 格式无效');
  }
  if (header.alg !== 'RS256' || !header.kid) throw new Error('Cloudflare Access JWT 算法或密钥标识无效');
  const key = keys.find((item) => item.kid === header.kid);
  if (!key) throw new Error('Cloudflare Access JWT 使用了未知公钥，请刷新后重试');
  const publicKey = typeof key === 'string'
    ? key
    : createPublicKey({ key, format: 'jwk' });
  const valid = verifySignature('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), publicKey, Buffer.from(parts[2], 'base64url'));
  if (!valid) throw new Error('Cloudflare Access JWT 签名无效');
  if (!Number.isFinite(payload.exp) || payload.exp < now - 30) throw new Error('Cloudflare Access 登录已过期');
  if (Number.isFinite(payload.nbf) && payload.nbf > now + 30) throw new Error('Cloudflare Access JWT 尚未生效');
  if (String(payload.iss || '').replace(/\/$/, '') !== issuer) throw new Error('Cloudflare Access JWT 签发者不匹配');
  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!audiences.includes(audience)) throw new Error('Cloudflare Access JWT audience 不匹配');
  const email = String(payload.email || '').trim().toLowerCase();
  if (!emails.has(email)) throw new Error('当前 Cloudflare 身份没有工作台权限');
  return { email, subject: String(payload.sub || '') };
}

export async function verifyCloudflareAccessJwt(token) {
  let keys = await cloudflareKeys();
  try {
    return verifyAccessJwtWithKeys(token, keys, {
      issuer: cloudflareIssuer, audience: cloudflareAudience, emails: allowedEmails,
    });
  } catch (error) {
    if (!String(error.message).includes('未知公钥')) throw error;
    cloudflareKeysCache = undefined;
    keys = await cloudflareKeys();
    return verifyAccessJwtWithKeys(token, keys, {
      issuer: cloudflareIssuer, audience: cloudflareAudience, emails: allowedEmails,
    });
  }
}

async function authenticateRequest(req) {
  if (authMode === 'local') {
    if (!isLoopback(req.socket.remoteAddress)) throw new Error('本地模式只允许回环地址访问');
    return { mode: 'local', email: '' };
  }
  if (authMode === 'key') {
    if (req.url?.startsWith('/api/') && req.headers['x-article-studio-key'] !== accessKey) throw new Error('临时访问密钥无效');
    return { mode: 'key', email: '' };
  }
  if (authMode === 'password') {
    const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    const cookies = parseCookies(req);
    const localSession = verifySessionToken(cookies.article_studio_session);
    const session = localSession
      || (ssoSecret ? verifySsoToken(cookies[SSO_COOKIE], ssoSecret) : null);
    if (pathname === '/api/login' || pathname === '/api/config' || !pathname.startsWith('/api/')) {
      return { mode: 'password', email: '', authenticated: Boolean(session) };
    }
    if (!session) throw new Error('工作台需要登录。');
    return { mode: 'password', email: '', authenticated: true };
  }
  const identity = await verifyCloudflareAccessJwt(req.headers['cf-access-jwt-assertion']);
  return { mode: 'cloudflare', ...identity };
}

function isPrivateIPv4(address) {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  return parts[0] === 10
    || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31)
    || (parts[0] === 192 && parts[1] === 168)
    || (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127)
    || (parts[0] === 198 && (parts[1] === 18 || parts[1] === 19));
}

function normalizeRelativePath(value) {
  return String(value || '').replaceAll('\\', '/').replace(/^\/+/, '');
}

export function normalizeArticlePath(value) {
  const normalized = normalizeRelativePath(value);
  const parts = normalized.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..' || part.startsWith('.'))) throw new Error('文章路径包含不允许的目录。');
  if (parts[0].toLowerCase() === 'siyuan') throw new Error('思源笔记目录由自动发布链路维护，文章工作台不能修改。');
  return normalized;
}

export function resolveInside(base, relPath, extension = '') {
  const normalized = normalizeRelativePath(relPath);
  if (!normalized || normalized.includes('\0')) throw new Error('文件路径不能为空。');
  if (extension && extname(normalized).toLowerCase() !== extension) throw new Error(`只允许 ${extension} 文件。`);
  const target = resolve(base, normalized);
  const prefix = resolve(base) + sep;
  if (!target.startsWith(prefix)) throw new Error('文件路径超出允许目录。');
  return target;
}

function toPosix(value) {
  return value.split(sep).join('/');
}

function stripFrontMatter(markdown) {
  return markdown.replace(/^---\s*\r?\n[\s\S]*?\r?\n---\s*(?:\r?\n|$)/, '');
}

async function ensurePreviewAssets() {
  if (previewAssetPromise) return previewAssetPromise;
  previewAssetPromise = (async () => {
    const finalCss = join(repoDir, 'public', 'css', 'main.css');
    const styleInputs = [
      join(repoDir, '_config.yml'),
      join(repoDir, '_config.next.yml'),
      join(repoDir, 'source', '_data', 'styles.styl'),
    ].filter((item) => existsSync(item));
    const cssTime = existsSync(finalCss) ? (await stat(finalCss)).mtimeMs : 0;
    const newestInput = Math.max(0, ...await Promise.all(styleInputs.map(async (item) => (await stat(item)).mtimeMs)));
    if (!cssTime || newestInput > cssTime) {
      console.log('正在生成与最终网站一致的预览样式…');
      await runChecked(npmCommand, ['run', 'build'], 'Hexo 预览样式构建');
    }
  })();
  return previewAssetPromise;
}

async function renderWithHexo(markdown) {
  await ensurePreviewAssets();
  if (!previewHexoPromise) {
    previewHexoPromise = (async () => {
      const instance = new Hexo(repoDir, { silent: true });
      await instance.init();
      return instance;
    })();
  }
  const renderTask = async () => {
    const instance = await previewHexoPromise;
    const rendered = await instance.post.render(null, {
      content: stripFrontMatter(String(markdown || '')),
      engine: 'markdown',
    });
    return rendered.content;
  };
  previewRenderQueue = previewRenderQueue.then(renderTask, renderTask);
  return previewRenderQueue;
}

function frontMatterValue(markdown, key) {
  const match = markdown.match(/^---\s*\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return '';
  const line = match[1].split(/\r?\n/).find((item) => item.match(new RegExp(`^${key}\\s*:`)));
  return line ? line.replace(new RegExp(`^${key}\\s*:\\s*`), '').replace(/^['"]|['"]$/g, '').trim() : '';
}

async function walkMarkdown(dir, base = dir) {
  if (!existsSync(dir)) return [];
  const output = [];
  for (const item of await readdir(dir, { withFileTypes: true })) {
    if (item.name.startsWith('.')) continue;
    if (item.isDirectory() && item.name.toLowerCase() === 'siyuan') continue;
    const full = join(dir, item.name);
    if (item.isDirectory()) output.push(...await walkMarkdown(full, base));
    else if (item.isFile() && extname(item.name).toLowerCase() === '.md') {
      const info = await stat(full);
      const content = await readFile(full, 'utf8');
      output.push({
        path: toPosix(relative(base, full)),
        title: frontMatterValue(content, 'title') || item.name.replace(/\.md$/i, ''),
        date: frontMatterValue(content, 'date'),
        sticky: readSticky(content),
        updatedAt: info.mtime.toISOString(),
      });
    }
  }
  return output.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

async function readRenameState() {
  if (!existsSync(renameStateFile)) return {};
  try {
    return JSON.parse(await readFile(renameStateFile, 'utf8'));
  } catch {
    return {};
  }
}

async function writeRenameState(value) {
  await writeAtomic(renameStateFile, `${JSON.stringify(value, null, 2)}\n`);
}

async function writeAtomic(target, content) {
  const temporary = `${target}.${process.pid}.${randomBytes(5).toString('hex')}.tmp`;
  await writeFile(temporary, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  try {
    await rename(temporary, target);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
}

function yamlString(value) {
  return JSON.stringify(String(value || '').replace(/[\r\n]+/g, ' ').trim());
}

export function safeSlug(value) {
  const slug = String(value || '')
    .normalize('NFKC')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[. ]+$/g, '');
  if (!slug) throw new Error('请输入有效的文章 slug。');
  return slug;
}

function safeImageName(value, mime) {
  const extensionByMime = {
    'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif',
    'image/webp': '.webp',
  };
  const expectedExt = extensionByMime[mime];
  if (!expectedExt) throw new Error('仅支持 PNG、JPEG、GIF 和 WebP 图片；SVG/AVIF 不进入文章上传目录。');
  const raw = String(value || 'image').normalize('NFKC').replace(/[<>:"/\\|?*\x00-\x1F]/g, '-');
  const base = raw.replace(/\.[^.]+$/, '').replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^[.-]+|[. ]+$/g, '') || 'image';
  return `${Date.now()}-${randomBytes(4).toString('hex')}-${base}${expectedExt}`;
}

function stripJpegMetadata(bytes) {
  const output = [bytes.subarray(0, 2)];
  let offset = 2;
  while (offset + 4 <= bytes.length && bytes[offset] === 0xff) {
    const marker = bytes[offset + 1];
    if (marker === 0xda || marker === 0xd9) {
      output.push(bytes.subarray(offset));
      return Buffer.concat(output);
    }
    if (marker === 0x00 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) {
      output.push(bytes.subarray(offset, offset + 2));
      offset += 2;
      continue;
    }
    const length = bytes.readUInt16BE(offset + 2);
    const end = offset + 2 + length;
    if (length < 2 || end > bytes.length) throw new Error('JPEG 分段结构无效。');
    if (![0xe1, 0xed, 0xfe].includes(marker)) output.push(bytes.subarray(offset, end));
    offset = end;
  }
  throw new Error('JPEG 没有有效的图像数据段。');
}

function stripPngMetadata(bytes) {
  const output = [bytes.subarray(0, 8)];
  let offset = 8;
  let hasIend = false;
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (end > bytes.length) throw new Error('PNG 数据块长度无效。');
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    if (!['tEXt', 'zTXt', 'iTXt', 'eXIf'].includes(type)) output.push(bytes.subarray(offset, end));
    offset = end;
    if (type === 'IEND') { hasIend = true; break; }
  }
  if (!hasIend || offset !== bytes.length) throw new Error('PNG 结尾结构无效。');
  return Buffer.concat(output);
}

function stripWebpMetadata(bytes) {
  const chunks = [];
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const type = bytes.toString('ascii', offset, offset + 4);
    const length = bytes.readUInt32LE(offset + 4);
    const end = offset + 8 + length + (length % 2);
    if (end > bytes.length) throw new Error('WebP 数据块长度无效。');
    if (!['EXIF', 'XMP '].includes(type)) {
      const chunk = Buffer.from(bytes.subarray(offset, end));
      if (type === 'VP8X' && length >= 1) chunk[8] &= ~0x0c;
      chunks.push(chunk);
    }
    offset = end;
  }
  if (offset !== bytes.length || !chunks.length) throw new Error('WebP 结构无效。');
  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(body.length + 4, 4);
  header.write('WEBP', 8, 'ascii');
  return Buffer.concat([header, body]);
}

export function validateAndSanitizeImage(bytes, mime) {
  if (!Buffer.isBuffer(bytes) || !bytes.length) throw new Error('图片内容为空。');
  if (bytes.length > 20 * 1024 * 1024) throw new Error('单张图片不能超过 20 MB。');
  if (mime === 'image/png') {
    if (!bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) throw new Error('文件内容不是有效的 PNG。');
    return stripPngMetadata(bytes);
  }
  if (mime === 'image/jpeg') {
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) throw new Error('文件内容不是有效的 JPEG。');
    return stripJpegMetadata(bytes);
  }
  if (mime === 'image/gif') {
    const signature = bytes.toString('ascii', 0, 6);
    if (!['GIF87a', 'GIF89a'].includes(signature) || bytes.at(-1) !== 0x3b) throw new Error('文件内容不是有效的 GIF。');
    return bytes;
  }
  if (mime === 'image/webp') {
    if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP') throw new Error('文件内容不是有效的 WebP。');
    return stripWebpMetadata(bytes);
  }
  throw new Error('图片 MIME 类型不受支持。');
}

async function loadPrivateValues() {
  if (!existsSync(privateValuesFile)) return [];
  return (await readFile(privateValuesFile, 'utf8'))
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter((item) => item && !item.startsWith('#') && item.length >= 4);
}

export async function scanSensitive(content) {
  const body = String(content || '');
  const rules = [
    ['block', '私钥', /-----BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY-----/g],
    ['block', 'GitHub Token', /\b(?:ghp|github_pat)_[A-Za-z0-9_]{20,}\b/g],
    ['block', '疑似通用密钥', /\b(?:api[_-]?key|access[_-]?token|secret(?:[_-]?key)?)\s*[:=]\s*['"]?[A-Za-z0-9_\-]{12,}/gi],
    ['warning', '疑似 ZeroTier 网络 ID', /\b[0-9a-fA-F]{16}\b/g],
    ['warning', '私有 IPv4 地址', /\b(?:10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2})\b/g],
    ['warning', '电子邮箱', /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi],
  ];
  const findings = rules.flatMap(([severity, label, regex]) => {
    const matches = [...body.matchAll(regex)];
    return matches.slice(0, 3).map((match) => ({
      severity, label,
      line: body.slice(0, match.index).split('\n').length,
      sample: severity === 'block' ? '内容已隐藏' : `${match[0].slice(0, 3)}…${match[0].slice(-3)}`,
    }));
  });
  for (const value of await loadPrivateValues()) {
    let start = 0;
    while (findings.length < 40) {
      const index = body.indexOf(value, start);
      if (index < 0) break;
      findings.push({
        severity: 'block', label: '命中项目私密值词表',
        line: body.slice(0, index).split('\n').length, sample: '内容已隐藏',
      });
      start = index + value.length;
    }
  }
  return findings.slice(0, 40);
}

function run(command, args, options = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd: repoDir,
      windowsHide: true,
      shell: process.platform === 'win32' && /\.cmd$/i.test(command),
      env: process.env,
      ...options,
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (data) => { stdout += data; });
    child.stderr?.on('data', (data) => { stderr += data; });
    child.on('error', reject);
    child.on('close', (code) => resolvePromise({ code, stdout, stderr }));
  });
}

async function runChecked(command, args, label) {
  const result = await run(command, args);
  if (result.code !== 0) {
    const error = new Error(`${label}失败。`);
    error.details = `${result.stdout}\n${result.stderr}`.trim();
    throw error;
  }
  return result;
}

async function git(...args) {
  return (await runChecked('git', args, `Git ${args[0]}`)).stdout.trim();
}

export function parseGitPaths(output) {
  return output.split('\0').filter((name) => name.length > 0);
}

export function articleDiffCheckArgs(paths) {
  return ['-c', 'core.whitespace=-blank-at-eol,-blank-at-eof,-space-before-tab,-indent-with-non-tab,-tab-in-indent,-cr-at-eol',
    'diff', '--cached', '--check', '--', ...paths];
}

async function gitPaths(...args) {
  // NUL-delimited output disables Git path quoting and preserves whitespace.
  return parseGitPaths((await runChecked('git', args, `Git ${args[0]}`)).stdout);
}

async function writeJsonAtomic(target, value) {
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  const temporary = `${target}.${process.pid}.${randomBytes(5).toString('hex')}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  await rename(temporary, target);
}

export function normalizeAutoSaveMinutes(value) {
  const minutes = Number(value);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
    throw new Error('自动保存间隔必须是 1 到 1440 分钟之间的整数。');
  }
  return minutes;
}

async function loadStudioSettings() {
  if (!existsSync(studioSettingsFile)) return { autoSaveMinutes: 3 };
  try {
    const stored = JSON.parse(await readFile(studioSettingsFile, 'utf8'));
    return { autoSaveMinutes: normalizeAutoSaveMinutes(stored.autoSaveMinutes) };
  } catch (error) {
    console.warn(`无法读取工作台设置，将使用默认值：${error.message}`);
    return { autoSaveMinutes: 3 };
  }
}

async function saveStudioSettings(input) {
  const settings = { autoSaveMinutes: normalizeAutoSaveMinutes(input.autoSaveMinutes) };
  await writeJsonAtomic(studioSettingsFile, settings);
  return settings;
}

export function normalizeSiyuanPrivacyRules(input = {}) {
  const clean = (values, minimumLength) => [...new Set((Array.isArray(values) ? values : [])
    .map((value) => String(value).trim().replaceAll('\\', '/'))
    .filter((value) => value.length >= minimumLength))].slice(0, 500);
  return {
    excludedDocuments: clean(input.excludedDocuments, 3),
    privateValues: clean(input.privateValues, 4),
  };
}

async function loadSiyuanPrivacyRules() {
  if (!existsSync(siyuanPrivacyFile)) return normalizeSiyuanPrivacyRules();
  try { return normalizeSiyuanPrivacyRules(JSON.parse(await readFile(siyuanPrivacyFile, 'utf8'))); }
  catch (error) {
    console.warn(`无法读取思源隐私规则，将使用空规则：${error.message}`);
    return normalizeSiyuanPrivacyRules();
  }
}

/* --------------------------------- 岁月史书隐私规则 */

function normalizeHistoryPrivacyRules(input = {}) {
  const clean = (values, minimumLength) => [...new Set((Array.isArray(values) ? values : [])
    .map((value) => String(value).trim().replaceAll('\\', '/'))
    .filter((value) => value.length >= minimumLength))].slice(0, 500);
  return {
    excludedDocuments: clean(input.excludedDocuments, 3),
    privateValues: clean(input.privateValues, 4),
  };
}

async function loadHistoryPrivacyRules() {
  if (!existsSync(historyPrivacyFile)) return normalizeHistoryPrivacyRules();
  try { return normalizeHistoryPrivacyRules(JSON.parse(await readFile(historyPrivacyFile, 'utf8'))); }
  catch (error) {
    console.warn(`无法读取岁月史书隐私规则，将使用空规则：${error.message}`);
    return normalizeHistoryPrivacyRules();
  }
}

async function listHistoryDocuments() {
  if (!existsSync(historySourceDir)) return [];
  const documents = [];
  async function visit(directory) {
    for (const item of await readdir(directory, { withFileTypes: true })) {
      const target = join(directory, item.name);
      if (item.isDirectory()) { await visit(target); continue; }
      if (!item.name.toLowerCase().endsWith('.md')) continue;
      const content = await readFile(target, 'utf8');
      const title = frontMatterValue(content, 'title') || item.name.replace(/\.md$/i, '');
      documents.push({ path: toPosix(relative(historySourceDir, target)), title });
    }
  }
  await visit(historySourceDir);
  return documents.sort((left, right) => left.path.localeCompare(right.path, 'zh-CN'));
}

let historySyncTask = null;

function historySyncSnapshot() {
  if (!historySyncTask) return { running: false, ok: null, message: '', startedAt: null, tail: '' };
  return {
    running: historySyncTask.running,
    ok: historySyncTask.ok,
    message: historySyncTask.message,
    startedAt: historySyncTask.startedAt,
    tail: historySyncTask.tail,
  };
}

function startHistorySync() {
  if (historySyncTask && historySyncTask.running) return false;
  historySyncTask = { running: true, ok: null, message: '正在重新导出并生成岁月史书…', startedAt: Date.now(), tail: '' };
  let child;
  try {
    child = spawn(process.execPath, [historySyncScript], {
      cwd: repoDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
  } catch (error) {
    historySyncTask.running = false;
    historySyncTask.ok = false;
    historySyncTask.message = `无法启动同步：${error.message}`;
    return false;
  }
  const append = (data) => {
    historySyncTask.tail = `${historySyncTask.tail}${String(data)}`.slice(-4000);
  };
  child.stdout.on('data', append);
  child.stderr.on('data', append);
  child.on('close', (code) => {
    historySyncTask.running = false;
    historySyncTask.ok = code === 0;
    historySyncTask.message = code === 0 ? '岁月史书已重新生成' : `同步失败（退出码 ${code}）`;
  });
  child.on('error', (error) => {
    historySyncTask.running = false;
    historySyncTask.ok = false;
    historySyncTask.message = `同步进程异常：${error.message}`;
  });
  return true;
}

async function listSiyuanDocuments() {
  const candidates = [siyuanSourceDir, join(repoDir, 'source', 'siyuan')];
  const roots = [];
  for (const candidate of candidates) {
    if (roots.includes(candidate)) continue;
    try {
      if ((await stat(candidate)).isDirectory()) roots.push(candidate);
    } catch {
      // 不存在或不可读，跳过
    }
  }
  const documents = new Map();
  async function visit(root, directory) {
    for (const item of await readdir(directory, { withFileTypes: true })) {
      const target = join(directory, item.name);
      if (item.isDirectory()) await visit(root, target);
      else if (item.isFile() && item.name.toLowerCase().endsWith('.md')) {
        const content = await readFile(target, 'utf8');
        const source = frontMatterValue(content, 'siyuan_source') || toPosix(relative(root, target));
        const title = frontMatterValue(content, 'title') || item.name.replace(/\.md$/i, '');
        if (!documents.has(source)) documents.set(source, { path: source, title });
      }
    }
  }
  for (const root of roots) await visit(root, root);
  return [...documents.values()].sort((left, right) => left.path.localeCompare(right.path, 'zh-CN'));
}

/* --------------------------------- 隐私规则保存后自动重发布 */

let republishTask = null;

function republishSnapshot() {
  if (!republishTask) return { running: false, ok: null, message: '', startedAt: null, tail: '' };
  return {
    running: republishTask.running,
    ok: republishTask.ok,
    message: republishTask.message,
    startedAt: republishTask.startedAt,
    tail: republishTask.tail,
  };
}

function startRepublishTask() {
  if (publishRequestActive || (republishTask && republishTask.running)) return false;
  republishTask = { running: true, ok: null, message: '正在重新导入并构建…', startedAt: Date.now(), tail: '' };
  const script = join(repoDir, 'tools', 'republish-siyuan.mjs');
  let child;
  try {
    child = spawn(process.execPath, [script], {
      cwd: repoDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
  } catch (error) {
    republishTask.running = false;
    republishTask.ok = false;
    republishTask.message = `无法启动发布：${error.message}`;
    return false;
  }
  const append = (data) => {
    republishTask.tail = `${republishTask.tail}${String(data)}`.slice(-4000);
  };
  child.stdout.on('data', append);
  child.stderr.on('data', append);
  child.on('close', (code) => {
    republishTask.running = false;
    republishTask.ok = code === 0;
    republishTask.message = code === 0 ? '已提交并推送，GitHub Actions 正在部署' : `发布失败（退出码 ${code}）`;
  });
  child.on('error', (error) => {
    republishTask.running = false;
    republishTask.ok = false;
    republishTask.message = `发布进程异常：${error.message}`;
  });
  return true;
}

async function withPublishLock(action) {
  if (localPublishing) throw new Error('已有文章发布任务正在运行，请稍后再试。');
  localPublishing = true;
  if (process.platform !== 'linux') {
    try { return await action(); } finally { localPublishing = false; }
  }
  await mkdir(dirname(publishLockFile), { recursive: true, mode: 0o700 });
  const child = spawn('flock', [
    '--exclusive', '--nonblock', '--conflict-exit-code', '75',
    publishLockFile, process.execPath, lockHolderFile,
  ], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let stderr = '';
  child.stderr.on('data', (data) => { if (stderr.length < 2048) stderr += data; });
  try {
    await new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => reject(new Error('等待发布锁超时。')), 5000);
      child.stdout.once('data', (data) => {
        clearTimeout(timer);
        if (String(data).includes('LOCKED')) resolvePromise();
        else reject(new Error('发布锁握手失败。'));
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(code === 75 ? '笔记刷新或其他文章发布正在运行，请稍后再试。' : `无法获取发布锁：${stderr.trim() || `退出码 ${code}`}`));
      });
      child.once('error', reject);
    });
    return await action();
  } finally {
    child.stdin.end();
    await new Promise((resolvePromise) => {
      if (child.exitCode !== null) return resolvePromise();
      child.once('exit', resolvePromise);
      setTimeout(() => { child.kill(); resolvePromise(); }, 2000);
    });
    localPublishing = false;
  }
}

function articleGitPaths(articlePath, originalPath = '') {
  const paths = [];
  for (const item of [articlePath, originalPath].filter(Boolean)) {
    const normalized = normalizeArticlePath(item);
    const slug = safeSlug(normalized.replace(/\.md$/i, '').replaceAll('/', '-'));
    paths.push(toPosix(relative(repoDir, resolveInside(postsDir, normalized, '.md'))));
    paths.push(toPosix(relative(repoDir, resolveInside(imagesDir, slug))));
  }
  return [...new Set(paths)];
}

function pathAllowed(name, roots) {
  const normalized = normalizeRelativePath(name);
  return roots.some((root) => normalized === root || normalized.startsWith(`${root}/`));
}

// 上传文章只关心会影响发布正确性的仓库状态。工作区里与本次文章无关的改动
// 不再阻断上传：提交始终由 `git commit --only` 限定在文章路径上，索引里其他
// 已暂存内容既不会被提交，也不会被推送。
export function repositorySnapshotBlockers({ branch, origin, pushUrls, hasIdentity, behind = null, ahead = null }) {
  if (branch !== 'main') return '文章发布只允许在 main 分支运行。';
  if (!allowedRemotes.has(origin) || pushUrls.length !== 1 || !allowedRemotes.has(pushUrls[0])) return 'Git origin 不是唯一授权的博客仓库。';
  if (!hasIdentity) return 'Git 提交身份尚未配置。';
  if (behind === null || ahead === null) return '';
  if (behind) return 'GitHub 有较新的提交，请先更新 Rock 仓库再发布文章。';
  if (ahead) return 'Rock 存在未推送提交，且没有可验证的文章待推送记录。';
  return '';
}

async function gitAt(root, ...args) {
  return (await runChecked('git', ['-C', root, ...args], `Git ${args[0]}`)).stdout.trim();
}

export async function repositoryLocalBlockers(root = repoDir) {
  const local = {
    branch: await gitAt(root, 'branch', '--show-current'),
    origin: await gitAt(root, 'remote', 'get-url', 'origin'),
    pushUrls: (await gitAt(root, 'remote', 'get-url', '--push', '--all', 'origin')).split('\n').filter(Boolean),
    hasIdentity: Boolean(await gitAt(root, 'config', 'user.name') && await gitAt(root, 'config', 'user.email')),
  };
  return { local, blocker: repositorySnapshotBlockers(local) };
}

async function verifyRepositoryForArticle() {
  const { local, blocker: localBlocker } = await repositoryLocalBlockers();
  if (localBlocker) throw new Error(localBlocker);
  await git('fetch', '--prune', 'origin', 'main');
  const [behind, ahead] = (await git('rev-list', '--left-right', '--count', 'origin/main...HEAD')).split(/\s+/).map(Number);
  const blocker = repositorySnapshotBlockers({ ...local, behind, ahead });
  if (blocker) throw new Error(blocker);
}

async function pushPendingArticle() {
  if (!existsSync(articlePendingFile)) return false;
  const pending = JSON.parse(await readFile(articlePendingFile, 'utf8'));
  if (!/^[0-9a-f]{40}$/.test(pending.commit || '') || await git('rev-parse', 'HEAD') !== pending.commit) throw new Error('文章待推送记录与当前 HEAD 不一致，需要人工检查。');
  await git('fetch', '--prune', 'origin', 'main');
  if (await git('rev-parse', 'origin/main') === pending.commit) {
    await unlink(articlePendingFile);
    return true;
  }
  const commits = (await git('rev-list', 'origin/main..HEAD')).split('\n').filter(Boolean);
  if (commits.length !== 1 || commits[0] !== pending.commit) throw new Error('文章待推送记录之外还有本地提交。');
  const names = await gitPaths('diff-tree', '--root', '--no-commit-id', '--name-only', '-z', '-r', pending.commit);
  if (!names.length || names.some((name) => !pathAllowed(name, pending.allowedPaths || []))) throw new Error('待推送文章提交包含白名单之外的文件。');
  if (!/^(?:feat|fix|docs)\(article\):/.test(await git('log', '-1', '--format=%s'))) throw new Error('待推送提交说明不是文章提交格式。');
  await git('push', 'origin', 'HEAD:main');
  await unlink(articlePendingFile);
  return true;
}

/** 把已经准备好的文章改动提交并推送；单篇与批量发布共用这一段。 */
async function finalizeArticlePublish({ pathspecs, allowedPaths, message, buildLog, pendingPushed, warnings, articlePath = '' }) {
  let commit;
  try {
    await runChecked('git', ['add', '-A', '--', ...pathspecs], '暂存文章改动');
    const stagedNames = await gitPaths('diff', '--cached', '--name-only', '-z', '--', ...pathspecs);
    if (stagedNames.some((name) => !pathAllowed(name, allowedPaths))) {
      await run('git', ['restore', '--staged', '--', ...pathspecs]);
      throw new Error('暂存区包含当前文章白名单之外的文件。');
    }
    const diff = await run('git', ['diff', '--cached', '--quiet', '--', ...pathspecs]);
    if (diff.code === 0) {
      return {
        committed: false, pendingPushed, warnings,
        logs: [buildLog, pendingPushed ? '已补推送上次经过验证的文章提交。' : '没有需要提交的新改动。'].filter(Boolean).join('\n').trim(),
      };
    }
    if (diff.code !== 1) throw new Error('无法检查文章 Git 改动。');
    // Markdown trailing spaces can mean a hard line break. Only conflict
    // markers, not code-style whitespace rules, should block publication.
    await git(...articleDiffCheckArgs(pathspecs));
    if (!/^(?:feat|fix|docs)\(article\):\s+\S/.test(message)) {
      await run('git', ['restore', '--staged', '--', ...pathspecs]);
      throw new Error('提交说明必须以 feat(article):、fix(article): 或 docs(article): 开头。');
    }
    commit = await runChecked('git', [
      'commit', '--only', '-m', message,
      '-m', '更新普通文章 Markdown 与关联图片；已通过敏感信息检查和 Hexo 构建。',
      '--', ...pathspecs,
    ], 'Git 提交');
  } catch (error) {
    await run('git', ['restore', '--staged', '--', ...pathspecs]);
    throw error;
  }
  const commitHash = await git('rev-parse', 'HEAD');
  await writeJsonAtomic(articlePendingFile, {
    commit: commitHash, allowedPaths, articlePath, createdAt: new Date().toISOString(),
  });
  try {
    const push = await runChecked('git', ['push', 'origin', 'HEAD:main'], 'Git 推送');
    await unlink(articlePendingFile);
    return {
      committed: true, pendingPushed, commitHash, warnings,
      logs: [buildLog, commit.stdout, push.stdout, push.stderr].filter(Boolean).join('\n').trim(),
    };
  } catch (error) {
    error.message = `${error.message} 本地提交 ${commitHash.slice(0, 8)} 已保留；再次点击上传会先安全重试推送。`;
    throw error;
  }
}

/** 列出 source/_posts 下「保存过、还没提交」的文章（新增/修改/删除都算）。 */
async function collectPendingArticleFiles() {
  const output = (await runChecked('git', ['status', '--porcelain', '-z', '--', 'source/_posts'], '列出待上传文章')).stdout;
  const parts = output.split('\0');
  const files = [];
  for (let index = 0; index < parts.length; index += 1) {
    const entry = parts[index];
    if (!entry || entry.length < 4) continue;
    // 重命名/复制在 -z 输出里多一个旧路径字段，跳过它。
    if (/^[RC]/.test(entry.slice(0, 1))) index += 1;
    files.push(entry.slice(3));
  }
  return [...new Set(files)].filter((name) => name.startsWith('source/_posts/') && /\.md$/i.test(name));
}

async function publishPendingArticles(data) {
  return withPublishLock(async () => {
    const pendingPushed = await pushPendingArticle();
    const files = await collectPendingArticleFiles();
    if (!files.length) {
      const message = pendingPushed ? '已补推送上次经过验证的文章提交。' : '没有需要上传的文章改动。';
      return { committed: false, pendingPushed, warnings: [], articles: [], message, logs: message };
    }
    const articlePaths = files.map((name) => name.slice('source/_posts/'.length));
    const allowedPaths = [...new Set(articlePaths.flatMap((path) => articleGitPaths(path)))];
    const warnings = [];
    for (const path of articlePaths) {
      const target = resolveInside(postsDir, path, '.md');
      if (!existsSync(target)) continue;
      const found = await scanSensitive(await readFile(target, 'utf8'));
      for (const item of found) warnings.push({ ...item, article: path });
    }
    if (warnings.some((item) => item.severity === 'block')) return { blocked: true, warnings };
    if (warnings.length && !data.confirmWarnings) return { needsConfirm: true, warnings };

    await verifyRepositoryForArticle();
    await runChecked(npmCommand, ['run', 'clean'], '清理 Hexo 缓存');
    const build = await runChecked(npmCommand, ['run', 'build'], 'Hexo 构建检查');
    const fallback = `docs(article): 批量更新 ${articlePaths.length} 篇文章`;
    const message = String(data.message || fallback).replace(/[\r\n]/g, ' ').trim();
    const result = await finalizeArticlePublish({
      pathspecs: files, allowedPaths, message, buildLog: build.stdout, pendingPushed, warnings, articlePath: '',
    });
    return { ...result, articles: articlePaths };
  });
}

async function publishCurrentArticle(data, warnings) {
  return withPublishLock(async () => {
    const pendingPushed = await pushPendingArticle();
    const articlePath = normalizeArticlePath(data.path);
    const renameState = await readRenameState();
    const renameInfo = renameState[articlePath];
    const allowedPaths = articleGitPaths(articlePath, renameInfo?.originalPath);
    await verifyRepositoryForArticle();

    await runChecked(npmCommand, ['run', 'clean'], '清理 Hexo 缓存');
    const build = await runChecked(npmCommand, ['run', 'build'], 'Hexo 构建检查');
    const articleRepoPath = toPosix(relative(repoDir, resolveInside(postsDir, articlePath, '.md')));
    const articleSlug = safeSlug(articlePath.replace(/\.md$/i, '').replaceAll('/', '-'));
    const imageRoot = toPosix(relative(repoDir, resolveInside(imagesDir, articleSlug)));
    const pathspecs = [articleRepoPath];
    if (existsSync(join(repoDir, imageRoot))) pathspecs.push(imageRoot);
    if (renameInfo?.originalPath) {
      const originalPaths = articleGitPaths('', renameInfo.originalPath);
      for (const name of originalPaths) {
        if ((await run('git', ['ls-files', '--error-unmatch', '--', name])).code === 0) pathspecs.push(name);
      }
    }
    const title = frontMatterValue(data.content, 'title') || articleSlug;
    const tracked = (await run('git', ['cat-file', '-e', `HEAD:${articleRepoPath}`])).code === 0;
    const fallback = tracked ? `docs(article): 更新《${title}》` : `feat(article): 发布《${title}》`;
    const message = String(data.message || fallback).replace(/[\r\n]/g, ' ').trim();
    const result = await finalizeArticlePublish({
      pathspecs, allowedPaths, message, buildLog: build.stdout, pendingPushed, warnings, articlePath,
    });
    if (result.committed && renameInfo) {
      delete renameState[articlePath];
      await writeRenameState(renameState);
    }
    return result;
  });
}

async function saveArticle(articlePath, content) {
  const target = resolveInside(postsDir, normalizeArticlePath(articlePath), '.md');
  if (typeof content !== 'string' || content.length === 0) throw new Error('文章内容不能为空。');
  if (Buffer.byteLength(content, 'utf8') > 4 * 1024 * 1024) throw new Error('单篇 Markdown 不能超过 4 MB。');
  await mkdir(dirname(target), { recursive: true });
  let finalContent = content.replace(/\r?\n/g, '\n');
  // 排序保护：编辑器缓冲可能是「文章排序」页改过顺序之前的版本，
  // 直接落盘会把磁盘上新的 sticky 冲掉，导致刚调好的顺序悄悄复位。
  // 提交内容里没有 sticky 行、而磁盘上有，就以磁盘为准补回去。
  if (existsSync(target)) {
    const diskSticky = readSticky(await readFile(target, 'utf8'));
    if (diskSticky !== null && readSticky(finalContent) === null) {
      finalContent = writeSticky(finalContent, diskSticky);
    }
  }
  await writeAtomic(target, finalContent);
  return target;
}

async function beginArticleDeletion(articlePath, renameState) {
  const normalizedPath = normalizeArticlePath(articlePath);
  const target = resolveInside(postsDir, normalizedPath, '.md');
  if (!existsSync(target)) throw new Error('文章不存在，可能已经被删除。');
  const articleSlug = safeSlug(normalizedPath.replace(/\.md$/i, '').replaceAll('/', '-'));
  const imageDirectory = resolveInside(imagesDir, articleSlug);
  const backupRoot = join(dirname(articlePendingFile), 'article-delete-backups', `${Date.now()}-${randomBytes(5).toString('hex')}`);
  const backupArticle = join(backupRoot, 'article.md');
  const backupImages = join(backupRoot, 'images');
  const renameStateRaw = existsSync(renameStateFile) ? await readFile(renameStateFile, 'utf8') : null;
  const backup = {
    normalizedPath, target, imageDirectory, backupRoot, backupArticle, backupImages, renameStateRaw,
    imageExisted: existsSync(imageDirectory), articleMoved: false, imageMoved: false,
  };
  await mkdir(backupRoot, { recursive: true, mode: 0o700 });
  try {
    await rename(target, backupArticle);
    backup.articleMoved = true;
    if (backup.imageExisted) {
      await rename(imageDirectory, backupImages);
      backup.imageMoved = true;
    }
    if (renameState[normalizedPath]) {
      delete renameState[normalizedPath];
      await writeJsonAtomic(renameStateFile, renameState);
    }
    return backup;
  } catch (error) {
    await restoreArticleDeletion(backup).catch(() => {});
    throw error;
  }
}

async function restoreArticleDeletion(backup) {
  if (backup.articleMoved) {
    await rm(backup.target, { force: true }).catch(() => {});
    await mkdir(dirname(backup.target), { recursive: true });
    if (existsSync(backup.backupArticle)) await rename(backup.backupArticle, backup.target);
  }
  if (backup.imageMoved && existsSync(backup.backupImages)) {
    await rm(backup.imageDirectory, { recursive: true, force: true });
    await mkdir(dirname(backup.imageDirectory), { recursive: true });
    await rename(backup.backupImages, backup.imageDirectory);
  }
  if (backup.renameStateRaw === null) await unlink(renameStateFile).catch(() => {});
  else await writeAtomic(renameStateFile, backup.renameStateRaw);
  await rm(backup.backupRoot, { recursive: true, force: true });
}

async function finishArticleDeletion(backup) {
  await rm(backup.backupRoot, { recursive: true, force: true });
}

async function deleteAndPublishArticle(articlePath) {
  const normalizedPath = normalizeArticlePath(articlePath);
  const target = resolveInside(postsDir, normalizedPath, '.md');
  if (!existsSync(target)) throw new Error('文章不存在，可能已经被删除。');

  const content = await readFile(target, 'utf8');
  const title = frontMatterValue(content, 'title') || normalizedPath.replace(/\.md$/i, '');
  const renameState = await readRenameState();
  const renameInfo = renameState[normalizedPath];
  const allowedPaths = articleGitPaths(normalizedPath, renameInfo?.originalPath);

  // Reuse the same repository safety checks as normal article publishing.
  const pendingPushed = await pushPendingArticle();
  await verifyRepositoryForArticle();

  const deletion = await beginArticleDeletion(normalizedPath, renameState);
  let build;
  let commit;
  let commitHash = '';
  try {
    await runChecked(npmCommand, ['run', 'clean'], '清理 Hexo 缓存');
    build = await runChecked(npmCommand, ['run', 'build'], 'Hexo 构建检查');
    // -A is intentional: the article and its image directory may now be
    // absent, so Git must record deletions as well as any rename cleanup.
    const pathspecs = [];
    for (const name of allowedPaths) {
      const tracked = await run('git', ['ls-files', '--error-unmatch', '--', name]);
      if (existsSync(join(repoDir, name)) || tracked.code === 0) pathspecs.push(name);
    }
    if (!pathspecs.length) {
      await finishArticleDeletion(deletion);
      return {
        committed: false, pendingPushed, title,
        logs: [build.stdout, pendingPushed ? '已补推送上次经过验证的文章提交。' : '', '删除内容没有对应的 Git 记录，因此没有生成新提交。']
          .filter(Boolean).join('\n').trim(),
      };
    }
    await runChecked('git', ['add', '-A', '--', ...pathspecs], '暂存文章删除');
    const stagedNames = await gitPaths('diff', '--cached', '--name-only', '-z', '--', ...pathspecs);
    if (stagedNames.some((name) => !pathAllowed(name, allowedPaths))) {
      await run('git', ['restore', '--staged', '--', ...pathspecs]);
      throw new Error('暂存区包含当前文章白名单之外的文件。');
    }
    const diff = await run('git', ['diff', '--cached', '--quiet', '--', ...pathspecs]);
    if (diff.code === 0) {
      await finishArticleDeletion(deletion);
      return {
        committed: false, pendingPushed, title,
        logs: [build.stdout, pendingPushed ? '已补推送上次经过验证的文章提交。' : '', '删除内容没有对应的 Git 记录，因此没有生成新提交。']
          .filter(Boolean).join('\n').trim(),
      };
    }
    if (diff.code !== 1) throw new Error('无法检查文章删除的 Git 改动。');
    await git(...articleDiffCheckArgs(pathspecs));
    commit = await runChecked('git', [
      'commit', '--only', '-m', `docs(article): 删除《${title}》`,
      '-m', '删除文章 Markdown 与关联图片；已通过 Hexo 构建检查。',
      '--', ...pathspecs,
    ], 'Git 提交文章删除');
  } catch (error) {
    await run('git', ['restore', '--staged', '--', ...allowedPaths]);
    if (!commitHash) {
      await restoreArticleDeletion(deletion).catch((restoreError) => {
        error.message = `${error.message}；并且无法自动恢复本地文章：${restoreError.message}`;
      });
      error.message = `${error.message} 本地删除未提交，已恢复文章文件。`;
    }
    throw error;
  }

  commitHash = await git('rev-parse', 'HEAD');
  await writeJsonAtomic(articlePendingFile, {
    commit: commitHash, allowedPaths, articlePath: normalizedPath, createdAt: new Date().toISOString(),
  });
  try {
    const push = await runChecked('git', ['push', 'origin', 'HEAD:main'], 'Git 推送文章删除');
    await unlink(articlePendingFile);
    await finishArticleDeletion(deletion);
    return {
      committed: true, pendingPushed, title, commitHash,
      logs: [build.stdout, commit.stdout, push.stdout, push.stderr].filter(Boolean).join('\n').trim(),
    };
  } catch (error) {
    error.message = `${error.message} 本地删除提交 ${commitHash.slice(0, 8)} 已保留；再次上传或删除文章时会先安全重试推送。`;
    throw error;
  }
}

async function routeApi(req, res, url, identity) {
  if (req.method === 'POST' && url.pathname === '/api/login') {
    if (authMode !== 'password') return fail(res, 404, '当前工作台未启用密码登录。');
    const address = clientAddress(req);
    if (!loginAllowed(address)) return fail(res, 429, '登录尝试过多，请 15 分钟后重试。');
    const body = await readJson(req);
    if (!verifyPassword(body.password)) {
      recordFailedLogin(address);
      return fail(res, 401, '密码错误。');
    }
    if (totpSecret) {
      const code = String(body.totp || '').replace(/\s+/g, '');
      if (!code) return fail(res, 401, '请输入动态验证码。');
      if (!verifyTotp(totpSecret, code)) {
        recordFailedLogin(address);
        return fail(res, 401, '动态验证码不正确。');
      }
    }
    failedLogins.delete(address);
    const token = createSessionToken();
    const loginCookies = [sessionCookie(token, sessionMaxAgeSeconds, isSecureRequest(req))];
    if (ssoSecret) {
      loginCookies.push(ssoCookie(createSsoToken(ssoSecret, sessionMaxAgeSeconds), {
        maxAge: sessionMaxAgeSeconds,
        secure: isSecureRequest(req),
        host: req.headers.host,
      }));
    }
    return send(res, 200, { ok: true, token, authMode, authenticated: true }, 'application/json; charset=utf-8', {
      'Set-Cookie': loginCookies,
    });
  }

  if (req.method === 'POST' && url.pathname === '/api/logout') {
    if (authMode !== 'password') return fail(res, 404, '当前工作台未启用密码登录。');
    const logoutCookies = [sessionCookie('', 0, isSecureRequest(req))];
    if (ssoSecret) {
      logoutCookies.push(ssoCookie('', { maxAge: 0, secure: isSecureRequest(req), host: req.headers.host }));
    }
    return send(res, 200, { ok: true }, 'application/json; charset=utf-8', {
      'Set-Cookie': logoutCookies,
    });
  }

  if (req.method === 'GET' && url.pathname === '/api/config') {
    return send(res, 200, {
      ok: true, ...(authMode === 'password' && !identity.authenticated ? {} : { token: csrfToken }), authMode,
      authenticated: authMode === 'password' ? Boolean(identity.authenticated) : true,
      identity: identity.email ? { email: identity.email } : null,
      settings: await loadStudioSettings(),
      totpEnabled: Boolean(totpSecret),
    });
  }

  if (req.method === 'GET' && url.pathname === '/api/articles') {
    return send(res, 200, { ok: true, articles: await walkMarkdown(postsDir) });
  }

  // 还没上线的改动：本机改过但没提交的文章 + 已提交但没推的提交数。
  // 前端用它显示「N 篇未上线」，让排序/保存之后知道还差最后一步。
  if (req.method === 'GET' && url.pathname === '/api/pending') {
    const files = await collectPendingArticleFiles();
    let ahead = 0;
    try {
      ahead = Number(await git('rev-list', '--count', 'origin/main..HEAD')) || 0;
    } catch {
      ahead = 0;
    }
    return send(res, 200, {
      ok: true,
      articles: files.map((name) => name.replace(/^source\/_posts\//, '')),
      ahead,
    });
  }

  if (req.method === 'GET' && url.pathname === '/api/siyuan-privacy') {
    const [rules, documents] = await Promise.all([loadSiyuanPrivacyRules(), listSiyuanDocuments()]);
    // 笔记本根文档名（导出目录名去掉 .md），前端据此把根文档提为树根
    const notebook = siyuanSourceDir.split(/[\\/]/).pop().replace(/\.md$/i, '');
    return send(res, 200, { ok: true, rules, documents, notebook });
  }

  if (req.method === 'GET' && url.pathname === '/api/history-privacy') {
    const [rules, documents] = await Promise.all([loadHistoryPrivacyRules(), listHistoryDocuments()]);
    return send(res, 200, { ok: true, rules, documents, source: historySourceDir, sync: historySyncSnapshot() });
  }

  if (req.method === 'GET' && url.pathname === '/api/history-doc') {
    const docPath = String(url.searchParams.get('path') || '');
    const target = resolveInside(historySourceDir, docPath, '.md');
    if (!existsSync(target)) return fail(res, 404, '文档不存在。');
    return send(res, 200, { ok: true, path: docPath, content: await readFile(target, 'utf8') });
  }

  if (req.method === 'GET' && url.pathname === '/api/article') {
    const articlePath = normalizeArticlePath(url.searchParams.get('path'));
    const target = resolveInside(postsDir, articlePath, '.md');
    if (!existsSync(target)) return fail(res, 404, '文章不存在。');
    return send(res, 200, { ok: true, path: normalizeRelativePath(articlePath), content: await readFile(target, 'utf8') });
  }

  if (req.method !== 'GET' && !requireLocalMutation(req)) return fail(res, 403, '本地会话校验失败，请刷新页面。');
  if (req.method !== 'GET' && publishRequestActive && url.pathname !== '/api/publish') {
    return fail(res, 423, '文章正在构建并上传，请完成后再修改内容。');
  }

  if (req.method === 'POST' && url.pathname === '/api/settings') {
    const settings = await saveStudioSettings(await readJson(req));
    return send(res, 200, { ok: true, settings });
  }

  if (req.method === 'GET' && url.pathname === '/api/siyuan-privacy/status') {
    return send(res, 200, { ok: true, republish: republishSnapshot() });
  }

  if (req.method === 'POST' && url.pathname === '/api/siyuan-privacy') {
    const rules = normalizeSiyuanPrivacyRules(await readJson(req));
    await writeJsonAtomic(siyuanPrivacyFile, rules);
    const started = startRepublishTask();
    return send(res, 200, { ok: true, rules, republish: { started } });
  }

  if (req.method === 'GET' && url.pathname === '/api/history-privacy/status') {
    return send(res, 200, { ok: true, sync: historySyncSnapshot() });
  }

  if (req.method === 'POST' && url.pathname === '/api/history-privacy') {
    const rules = normalizeHistoryPrivacyRules(await readJson(req));
    await writeJsonAtomic(historyPrivacyFile, rules);
    const started = startHistorySync();
    return send(res, 200, { ok: true, rules, sync: { started } });
  }

  if (req.method === 'POST' && url.pathname === '/api/create') {
    const data = await readJson(req);
    const slug = safeSlug(String(data.slug || '').replace(/\.md$/i, ''));
    const articlePath = `${slug}.md`;
    const target = resolveInside(postsDir, articlePath, '.md');
    if (existsSync(target)) return fail(res, 409, '同名文章已经存在。');
    const now = new Date();
    const localDate = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    }).format(now).replace(',', '');
    const title = String(data.title || slug).replace(/[\r\n]/g, ' ').trim();
    const content = `---\ntitle: ${yamlString(title)}\ndate: ${localDate}\nupdated: ${localDate}\ncategories:\ntags:\ndescription: \"\"\n---\n\n在这里写文章摘要。\n\n<!-- more -->\n\n在这里继续写正文。\n`;
    await saveArticle(articlePath, content);
    return send(res, 201, { ok: true, path: articlePath, content });
  }

  if (req.method === 'POST' && url.pathname === '/api/save') {
    const data = await readJson(req);
    await saveArticle(data.path, data.content);
    return send(res, 200, { ok: true, message: '文章已保存到本地。', warnings: await scanSensitive(data.content) });
  }

  if (req.method === 'POST' && url.pathname === '/api/pin-order') {
    const data = await readJson(req);
    if (!Array.isArray(data.order)) return fail(res, 400, '排序列表格式不正确。');
    if (data.order.length > 500) return fail(res, 400, '排序列表里的文章太多了。');
    const order = [];
    for (const item of data.order) {
      try {
        const normalized = normalizeArticlePath(String(item));
        if (!order.includes(normalized)) order.push(normalized);
      } catch {
        return fail(res, 400, '排序列表里有不合法的文章路径。');
      }
    }
    const articles = await walkMarkdown(postsDir);
    const known = new Set(articles.map((item) => item.path));
    const missing = order.find((path) => !known.has(path));
    if (missing) return fail(res, 404, `排序列表里的文章不存在：${missing}`);
    if (order.length !== known.size) return fail(res, 400, '排序列表必须包含全部文章。');
    const entries = [];
    for (const item of articles) {
      entries.push({
        path: item.path,
        date: item.date,
        updatedAt: item.updatedAt,
        content: await readFile(join(postsDir, item.path), 'utf8'),
      });
    }
    const updates = planArticleOrder(entries, order);
    for (const update of updates) await saveArticle(update.path, update.content);
    return send(res, 200, {
      ok: true,
      updated: updates.map((item) => item.path),
      order: order,
    });
  }

  if (req.method === 'POST' && url.pathname === '/api/delete') {
    const data = await readJson(req);
    const articlePath = normalizeArticlePath(data.path);
    if (publishRequestActive) return fail(res, 423, '已有文章发布任务正在运行，请稍后再试。');
    publishRequestActive = true;
    try {
      const result = await withPublishLock(() => deleteAndPublishArticle(articlePath));
      return send(res, 200, {
        ok: true,
        path: articlePath,
        committed: result.committed,
        commitHash: result.commitHash || '',
        message: result.committed
          ? '文章及其图片已删除、构建并推送；GitHub Actions 将同步删除网站文章。'
          : '文章及其图片已删除；没有对应的 Git 文件改动，因此未生成新提交。',
        logs: result.logs,
      });
    } finally {
      publishRequestActive = false;
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/preview') {
    const data = await readJson(req);
    return send(res, 200, { ok: true, html: await renderWithHexo(data.content) });
  }

  if (req.method === 'POST' && url.pathname === '/api/rename') {
    const data = await readJson(req);
    const oldPath = normalizeArticlePath(data.path);
    const oldTarget = resolveInside(postsDir, oldPath, '.md');
    if (!existsSync(oldTarget)) return fail(res, 404, '原文章文件不存在。');

    const requestedName = String(data.fileName || '').replace(/\.md$/i, '');
    const newName = `${safeSlug(requestedName)}.md`;
    const parent = oldPath.includes('/') ? oldPath.slice(0, oldPath.lastIndexOf('/') + 1) : '';
    const newPath = `${parent}${newName}`;
    const newTarget = resolveInside(postsDir, newPath, '.md');
    if (oldPath.toLowerCase() === newPath.toLowerCase()) {
      return send(res, 200, { ok: true, path: oldPath, content: await readFile(oldTarget, 'utf8'), message: '文件名没有变化。' });
    }
    if (existsSync(newTarget)) return fail(res, 409, '目标文件名已经存在。');

    const oldSlug = safeSlug(oldPath.replace(/\.md$/i, '').replaceAll('/', '-'));
    const newSlug = safeSlug(newPath.replace(/\.md$/i, '').replaceAll('/', '-'));
    const oldImageDir = resolveInside(imagesDir, oldSlug);
    const newImageDir = resolveInside(imagesDir, newSlug);
    if (existsSync(oldImageDir) && existsSync(newImageDir)) return fail(res, 409, '新文件名对应的图片目录已经存在。');

    await rename(oldTarget, newTarget);
    if (existsSync(oldImageDir)) await rename(oldImageDir, newImageDir);
    let content = await readFile(newTarget, 'utf8');
    content = content.replaceAll(`/images/posts/${oldSlug}/`, `/images/posts/${newSlug}/`);
    await writeAtomic(newTarget, content);

    const renameState = await readRenameState();
    const originalPath = renameState[oldPath]?.originalPath || oldPath;
    delete renameState[oldPath];
    renameState[newPath] = { originalPath, renamedAt: new Date().toISOString() };
    await writeRenameState(renameState);

    return send(res, 200, { ok: true, path: newPath, content, message: '文章文件名和图片路径已更新。' });
  }

  if (req.method === 'POST' && url.pathname === '/api/image') {
    const data = await readJson(req);
    const articlePath = normalizeArticlePath(data.articlePath);
    resolveInside(postsDir, articlePath, '.md');
    const mime = String(data.mime || '');
    const fileName = safeImageName(data.name, mime);
    const base64 = String(data.data || '').replace(/^data:[^;]+;base64,/, '');
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(base64) || base64.length % 4 !== 0) throw new Error('图片 Base64 数据无效。');
    const bytes = validateAndSanitizeImage(Buffer.from(base64, 'base64'), mime);
    const articleSlug = safeSlug(articlePath.replace(/\.md$/i, '').replaceAll('/', '-'));
    const folder = resolveInside(imagesDir, articleSlug);
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, fileName), bytes, { flag: 'wx', mode: 0o600 });
    return send(res, 201, { ok: true, markdownPath: `/images/posts/${articleSlug}/${encodeURIComponent(fileName)}` });
  }

  if (req.method === 'POST' && url.pathname === '/api/publish') {
    if (publishRequestActive) return fail(res, 423, '已有文章发布任务正在运行，请稍后再试。');
    publishRequestActive = true;
    try {
      const data = await readJson(req);
      if (!data.path) {
        const result = await publishPendingArticles(data);
        if (result.blocked) {
          return send(res, 422, { ok: false, code: 'SENSITIVE_BLOCK', message: '检测到禁止公开的敏感内容，必须删除后才能发布。', warnings: result.warnings });
        }
        if (result.needsConfirm) {
          return send(res, 409, { ok: false, code: 'SENSITIVE_WARNING', message: '检测到可能的敏感内容，请检查后确认。', warnings: result.warnings });
        }
        const count = (result.articles || []).length;
        return send(res, 200, {
          ok: true,
          message: result.message || (result.committed
            ? `已构建、提交并推送 ${count} 篇文章，GitHub Actions 将继续部署。`
            : '当前没有需要提交的新改动。'),
          logs: result.logs,
          warnings: result.warnings || [],
          articles: result.articles || [],
        });
      }
      await saveArticle(data.path, data.content);
      const warnings = await scanSensitive(data.content);
      const blocked = warnings.filter((item) => item.severity === 'block');
      if (blocked.length) {
        return send(res, 422, { ok: false, code: 'SENSITIVE_BLOCK', message: '检测到禁止公开的敏感内容，必须删除后才能发布。', warnings });
      }
      if (warnings.length && !data.confirmWarnings) {
        return send(res, 409, { ok: false, code: 'SENSITIVE_WARNING', message: '检测到可能的敏感内容，请检查后确认。', warnings });
      }

      const result = await publishCurrentArticle(data, warnings);
      return send(res, 200, {
        ok: true,
        message: result.committed
          ? '文章已构建、提交并推送。GitHub Actions 将继续部署。'
          : result.pendingPushed
            ? '已安全补推送上次的文章提交；当前文章没有新改动。'
            : '当前文章没有需要提交的新改动。',
        logs: result.logs,
        warnings,
      });
    } finally {
      publishRequestActive = false;
    }
  }

  // ---- 岁月史书管理：评论与补充申请 ----
  const historyDataDir = '/srv/blog/history-site/data';

  async function readList(file) {
    try { return JSON.parse(await readFile(file, 'utf8')); } catch { return []; }
  }

  async function writeList(file, data) {
    const temporary = `${file}.tmp-${process.pid}`;
    await writeFile(temporary, JSON.stringify(data, null, 2), 'utf8');
    await rename(temporary, file);
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/comments') {
    const list = await readList(join(historyDataDir, 'comments.json'));
    return send(res, 200, { ok: true, comments: list.slice().reverse() });
  }

  if (req.method === 'DELETE' && url.pathname === '/api/admin/comments') {
    const id = url.searchParams.get('id');
    const list = await readList(join(historyDataDir, 'comments.json'));
    await writeList(join(historyDataDir, 'comments.json'), list.filter((item) => item.id !== id));
    return send(res, 200, { ok: true });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/comments/review') {
    const body = await readJson(req);
    const id = String(body.id || '');
    const status = body.status === 'approved' ? 'approved' : body.status === 'rejected' ? 'rejected' : '';
    if (!id || !status) return send(res, 400, { ok: false, error: '参数不正确。' });
    const list = await readList(join(historyDataDir, 'comments.json'));
    const target = list.find((item) => item.id === id);
    if (!target) return send(res, 404, { ok: false, error: '评论不存在。' });
    target.status = status;
    await writeList(join(historyDataDir, 'comments.json'), list);
    return send(res, 200, { ok: true, id, status });
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/submissions') {
    const list = await readList(join(historyDataDir, 'submissions.json'));
    // 垃圾桶：被忽略超过 30 天的申请自动删除
    const cutoff = Date.now() - 30 * 24 * 3600 * 1000;
    const kept = list.filter((item) => !(item.status === 'rejected' && new Date(item.createdAt || 0).getTime() < cutoff));
    if (kept.length !== list.length) await writeList(join(historyDataDir, 'submissions.json'), kept);
    return send(res, 200, { ok: true, submissions: kept.slice().reverse() });
  }

  if (req.method === 'DELETE' && url.pathname === '/api/admin/submissions') {
    const id = url.searchParams.get('id');
    const purgeAll = url.searchParams.get('all') === '1';
    const list = await readList(join(historyDataDir, 'submissions.json'));
    // all=1 清空垃圾桶（只删已忽略的，不动待处理与已采纳）
    const next = purgeAll
      ? list.filter((item) => (item.status || 'pending') !== 'rejected')
      : list.filter((item) => item.id !== id);
    if (next.length === list.length) return fail(res, 404, purgeAll ? '垃圾桶已经是空的。' : '申请不存在。');
    await writeList(join(historyDataDir, 'submissions.json'), next);
    return send(res, 200, { ok: true, removed: list.length - next.length });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/submissions/status') {
    const body = await readJson(req);
    const list = await readList(join(historyDataDir, 'submissions.json'));
    const target = list.find((item) => item.id === body.id);
    if (!target) return fail(res, 404, '申请不存在。');
    target.status = ['approved', 'rejected', 'pending'].includes(body.status) ? body.status : 'pending';
    await writeList(join(historyDataDir, 'submissions.json'), list);
    return send(res, 200, { ok: true });
  }

  return false;
}

const mimeTypes = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
};

/* ---------------------------------------------------------- 静态资源压缩与缓存
   编辑器启动一次要拉 vendor/codemirror.bundle.js（562 KB）+ app.js 61 KB
   + typora-live-preview.js 33 KB + styles.css 33 KB，合计约 690 KB。
   原来这里对所有响应一律 no-store、也不压缩 —— 每次打开都要原样重下 690 KB。
   现在：文本资源按 Accept-Encoding 走 brotli/gzip，带 ?v= 指纹的走一年 immutable
   缓存，HTML 仍 no-store（避免拿到旧页面结构）。 */

const COMPRESSIBLE = new Set(['.js', '.css', '.html', '.json', '.svg', '.txt', '.map', '.webmanifest']);
const compressCache = new Map();

function pickEncoding(req) {
  const header = String(req.headers['accept-encoding'] || '');
  if (/\bbr\b/.test(header)) return 'br';
  if (/\bgzip\b/.test(header)) return 'gzip';
  return '';
}

function encodeStaticBody(cacheKey, body, encoding) {
  const key = cacheKey + '|' + encoding;
  const cached = compressCache.get(key);
  if (cached) return cached;
  const encoded = encoding === 'br'
    ? brotliCompressSync(body, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5 } })
    : gzipSync(body, { level: 6 });
  if (compressCache.size > 120) compressCache.clear();
  compressCache.set(key, encoded);
  return encoded;
}

async function sendStatic(req, res, url, target, contentType) {
  const info = await stat(target);
  const etag = 'W/"' + info.size.toString(16) + '-' + Math.round(info.mtimeMs).toString(16) + '"';
  const isHtml = contentType.startsWith('text/html');
  const versioned = isHtml
    ? false
    : (/[?&]v=/.test(url.search) || /^\/(vendor|js)\//.test(url.pathname));
  const headers = {
    'Cache-Control': isHtml ? 'no-store' : (versioned ? 'public, max-age=31536000, immutable' : 'public, max-age=300'),
    ETag: etag,
    Vary: 'Accept-Encoding',
  };
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, {
      'Cache-Control': headers['Cache-Control'],
      ETag: etag,
      Vary: 'Accept-Encoding',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end();
    return true;
  }
  let body = await readFile(target);
  const ext = extname(target).toLowerCase();
  if (COMPRESSIBLE.has(ext) && body.length > 1024) {
    const encoding = pickEncoding(req);
    if (encoding) {
      body = encodeStaticBody(target + ':' + Math.round(info.mtimeMs), body, encoding);
      headers['Content-Encoding'] = encoding;
    }
  }
  headers['Content-Length'] = body.length;
  return send(res, 200, body, contentType, headers);
}

async function routeStatic(req, res, url) {
  // 页面入口只有一个：管理中心。单独打开工作台（不带 embed=1）时直接转回去，
  // 避免用户看到两套界面（文章工作台现在是管理中心里的一块编辑器）。
  if (url.pathname === '/studio.html' && url.searchParams.get('embed') !== '1') {
    res.writeHead(302, { Location: '/' });
    res.end();
    return true;
  }
  let target;
  const vendorFiles = {
    '/vendor/toastui-editor.js': join(publicDir, 'vendor', 'toastui-editor.bundle.js'),
    '/vendor/toastui-editor.css': join(toastEditorDist, 'toastui-editor.css'),
  };
  if (vendorFiles[url.pathname]) {
    target = vendorFiles[url.pathname];
  } else if (url.pathname.startsWith('/images/')) {
    target = resolveInside(join(repoDir, 'source'), decodeURIComponent(url.pathname.slice(1)));
  } else if (url.pathname.startsWith('/site-preview/')) {
    target = resolveInside(join(repoDir, 'public'), decodeURIComponent(url.pathname.slice('/site-preview/'.length)));
  } else {
    const pathname = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    // 自检桩（__fakeapi.js / __studio_fake.html / __studio_probe.*）是开发期用的假后端，
    // 默认一律 404，只有显式设了 STUDIO_HARNESS=1 才放行，避免线上被人摸到调试页面。
    if (pathname.startsWith('__') && process.env.STUDIO_HARNESS !== '1') return false;
    target = resolveInside(publicDir, pathname);
  }
  if (!existsSync(target) || !(await stat(target)).isFile()) return false;
  return sendStatic(req, res, url, target, mimeTypes[extname(target).toLowerCase()] || 'application/octet-stream');
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${host}`);
    let identity;
    try {
      identity = await authenticateRequest(req);
    } catch (error) {
      fail(res, 401, error.message || '身份验证失败。');
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      const handled = await routeApi(req, res, url, identity);
      if (handled === false) fail(res, 404, '接口不存在。');
      return;
    }
    if (!await routeStatic(req, res, url)) fail(res, 404, '页面不存在。');
  } catch (error) {
    console.error(error);
    fail(res, 500, error.message || '本地工具发生错误。', error.details || '');
  }
});

export function startServer() {
  return server.listen(requestedPort, host, async () => {
  const address = server.address();
  const localUrl = `http://127.0.0.1:${address.port}${authMode === 'key' ? `/?key=${accessKey}` : ''}`;
  console.log(`\n文章工作台已启动：${localUrl}`);
  if (authMode === 'key') {
    console.log('\n手机模式已开启。请让手机连接可信 Wi-Fi 或 ZeroTier，然后打开以下临时链接：');
    const addresses = Object.values(networkInterfaces()).flat().filter((item) => item && item.family === 'IPv4' && !item.internal && isPrivateIPv4(item.address));
    for (const item of addresses) console.log(`  http://${item.address}:${address.port}/?key=${accessKey}`);
    if (!addresses.length) console.log('  未发现可信的局域网 IPv4 地址，请检查 Wi-Fi 或 ZeroTier 连接。');
    console.log('\n该链接包含本次启动的临时密钥，请勿转发。不要把此端口映射到公网。');
  } else if (authMode === 'cloudflare') {
    console.log('Cloudflare Access 身份验证已启用；服务仅监听本机地址。');
  } else {
    console.log('仅监听本机地址。');
  }
  console.log('按 Ctrl+C 停止。\n');
  if (!process.argv.includes('--no-open') && process.platform === 'win32') {
    const child = spawn('cmd.exe', ['/d', '/s', '/c', `start "" "${localUrl}"`], { detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
  }
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) startServer();

server.on('close', async () => {
  if (previewHexoPromise) {
    try { await (await previewHexoPromise).exit(); } catch { /* 退出时无需阻断 */ }
  }
});
