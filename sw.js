// Keeps the clock working when Wi-Fi drops. Always tries the network first,
// so updates show up right away; weather requests are never cached here.
var CACHE = 'clockweather-v1';
var FILES = ['./', 'index.html', 'style.css', 'app.js', 'flap.ttf', 'icon-180.png', 'manifest.json'];

self.addEventListener('install', function (event) {
  event.waitUntil(caches.open(CACHE).then(function (cache) {
    return cache.addAll(FILES);
  }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (event) {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', function (event) {
  var url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;

  event.respondWith(fetch(event.request).then(function (response) {
    var copy = response.clone();
    caches.open(CACHE).then(function (cache) { cache.put(event.request, copy); });
    return response;
  }).catch(function () {
    return caches.match(event.request).then(function (hit) {
      return hit || caches.match('index.html');
    });
  }));
});
