/* 山の段取り Service Worker
   - 相対パスのみ（GitHub Pages のサブディレクトリ配信でも動く）
   - HTML/JS/CSS は network-first: オンラインなら常に最新を取りに行き、
     取れたらキャッシュも更新する。オフライン時はキャッシュで開ける。
   - キャッシュ名にバージョンを含み、古いキャッシュは activate で消す。 */
'use strict';

var CACHE_NAME = 'yama-dandori-v2-2';
var ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './core.js',
  './seed.js',
  './manifest.webmanifest',
  './icon.svg'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      // 1つ失敗しても全体を失敗させない
      return Promise.all(ASSETS.map(function (url) {
        return cache.add(url).catch(function () { /* 無視 */ });
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        return key === CACHE_NAME ? null : caches.delete(key);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

function isAppFile(url) {
  return /\.(?:html|js|css|webmanifest)$/.test(url.pathname) || url.pathname.endsWith('/');
}

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate' || isAppFile(url)) {
    // network-first（更新が届く）→ 失敗したらキャッシュ
    event.respondWith(
      fetch(req).then(function (res) {
        if (res && res.ok) {
          var copy = res.clone();
          caches.open(CACHE_NAME).then(function (cache) { cache.put(req, copy); });
        }
        return res;
      }).catch(function () {
        return caches.match(req).then(function (cached) {
          return cached || caches.match('./index.html');
        });
      })
    );
    return;
  }

  // その他（アイコン等）は stale-while-revalidate
  event.respondWith(
    caches.match(req).then(function (cached) {
      var network = fetch(req).then(function (res) {
        if (res && res.ok) {
          var copy = res.clone();
          caches.open(CACHE_NAME).then(function (cache) { cache.put(req, copy); });
        }
        return res;
      }).catch(function () { return cached; });
      return cached || network;
    })
  );
});
