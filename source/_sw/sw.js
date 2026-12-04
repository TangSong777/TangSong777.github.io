/* 站点 Service Worker
   目的：把「HTML → CSS/JS」这两轮往返压成一轮，二次访问几乎零等待。
   策略：
     - 带 ?v= 版本号的静态资源：缓存优先（URL 变了自然会取新的）
     - 不带宽高号的静态资源（主题自带的 utils/sidebar/next-boot）：先用缓存、后台刷新
     - 页面导航：网络优先，失败回落缓存（离线也能看）
   只有缓存规则改变时才切换版本。页面重新发布后，未变更的指纹资源仍可复用。 */
var VERSION = '__SITE_VERSION__';
var CACHE = 'yhblog-' + VERSION;
var ASSET_RE = /^\/(css|js|images|img|fonts)\//;

self.addEventListener('install', function () {
  self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        if (key.indexOf('yhblog-') === 0 && key !== CACHE) return caches.delete(key);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

function put(cache, request, response) {
  if (!response || !response.ok || response.status !== 200) return Promise.resolve();
  const copy = response.clone();
  return cache.then(function (opened) { return opened.put(request, copy); }).catch(function () {});
}

self.addEventListener('fetch', function (event) {
  var request = event.request;
  if (request.method !== 'GET') return;
  var url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (ASSET_RE.test(url.pathname)) {
    const versioned = url.searchParams.has('v');
    if (url.search && !versioned) return;
    const cache = caches.open(CACHE);
    const cached = cache.then(function (opened) { return opened.match(request); }).catch(function () { return null; });
    const network = cached.then(function (hit) {
      return hit && versioned ? null : fetch(request);
    });
    event.waitUntil(network.then(function (response) {
      return put(cache, request, response);
    }).catch(function () {}));
    event.respondWith(cached.then(function (hit) {
      return hit || network;
    }));
    return;
  }

  if (request.mode === 'navigate') {
    const network = fetch(request);
    event.waitUntil(network.then(function (response) {
      return put(caches.open(CACHE), request, response);
    }).catch(function () {}));
    event.respondWith(network.catch(async function () {
      return (await caches.match(request)) || (await caches.match('/')) || Response.error();
    }));
  }
});
