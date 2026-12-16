'use strict';

const CACHE_NAME = 'zvonok-shell-v2';
const APP_SHELL = [
  './',
  './index.html',
  './app.css',
  './app.js',
  './app-config.js',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './vendor/peerjs-1.5.5.min.js',
  './vendor/qrcode-generator-1.4.4.js'
];
const APP_SHELL_URLS = new Set(APP_SHELL.map(path => new URL(path, self.registration.scope).href));

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys
        .filter(key => key.startsWith('zvonok-shell-') && key !== CACHE_NAME)
        .map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).then(response => {
        if (response.ok) {
          const copy = response.clone();
          event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.put(request, copy)));
        }
        return response;
      }).catch(() => caches.match(new URL('./index.html', self.registration.scope).href))
    );
    return;
  }

  if (!APP_SHELL_URLS.has(url.href)) return;
  event.respondWith(
    fetch(request).then(response => {
      if (response.ok) {
        const copy = response.clone();
        event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.put(request, copy)));
      }
      return response;
    }).catch(() => caches.match(request))
  );
});

self.addEventListener('push', event => {
  let payload = {};
  try {
    payload = event.data?.json() || {};
  } catch {
    payload = {body: event.data?.text() || ''};
  }
  const callerCode = typeof payload.callerCode === 'string' &&
    /^[a-z0-9-]{1,14}$/i.test(payload.callerCode)
    ? payload.callerCode.toLowerCase()
    : '';
  event.waitUntil(self.registration.showNotification('Входящий звонок', {
    body: callerCode ? `Код собеседника: ${callerCode}` : 'Кто-то хочет с вами связаться.',
    tag: callerCode ? `zvonok-call-${callerCode}` : 'zvonok-call',
    data: {url: callerCode ? `./#${callerCode}` : './'}
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({type: 'window', includeUncontrolled: true}).then(clients => {
    const target = new URL(event.notification.data?.url || './', self.registration.scope).href;
    const existing = clients.find(client => client.url.startsWith(self.registration.scope));
    if (existing) return existing.navigate(target).then(client => client.focus());
    return self.clients.openWindow(target);
  }));
});
