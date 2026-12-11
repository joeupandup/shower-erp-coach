// Shower ERP Coach: offline support.
// Keeps the app page, the two voice indexes and every voice clip that has been fetched on the device,
// so a shower still works when bathroom Wi-Fi drops or stalls. Nothing is requested from another origin.
const SHELL = 'erp-shell-v2';   // the page and the voice indexes: network first, saved copy after a short wait
const CLIPS = 'erp-clips-v2';   // voice clips: every URL carries the clip's own revision, so a saved clip never goes stale
const SCOPE = new URL(self.registration.scope).pathname;          // the app's folder, e.g. "/" or "/shower/"
const PAGE = SCOPE;                                               // one saved page, whatever the query string
const INDEXES = ['audio/en/index.json', 'audio/zh/index.json'].map(p => SCOPE + p);
const NET_WAIT_MS = 2500;       // connected-but-dead Wi-Fi: after this, use the saved copy

const isHtml = res => /text\/html/i.test(res.headers.get('Content-Type') || '');
// A response that followed a redirect cannot answer a page navigation, so save a plain copy of it.
const plain = res => (!res.redirected ? Promise.resolve(res)
  : res.blob().then(body => new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers })));

function save(cache, key, res) {
  return plain(res).then(copy => cache.put(key, copy)).catch(() => {});
}

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(SHELL).then(cache => Promise.all([
      fetch(new Request(PAGE, { cache: 'reload' }))
        .then(res => (res.ok && isHtml(res) ? save(cache, PAGE, res) : null)).catch(() => {}),
      ...INDEXES.map(u => fetch(new Request(u, { cache: 'reload' }))
        .then(res => (res.ok && !isHtml(res) ? save(cache, u, res) : null)).catch(() => {}))
    ])).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      // Cache Storage is shared by the whole origin: remove only this app's own older caches.
      .then(keys => Promise.all(keys.filter(k => k.indexOf('erp-') === 0 && k !== SHELL && k !== CLIPS).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Network first, but never wait long: a slow or dead connection gets the saved copy, and a late
// network answer still refreshes the saved copy for next time.
function networkFirst(req, key, wantHtml) {
  return caches.open(SHELL).then(cache => {
    const net = fetch(req).then(res => {
      if (res.status >= 500) throw new Error('server error ' + res.status);
      if (res.ok && isHtml(res) === wantHtml) save(cache, key, res.clone());
      return res;
    });
    const quiet = net.catch(() => null);
    const timer = new Promise(resolve => setTimeout(() => resolve(null), NET_WAIT_MS));
    return Promise.race([quiet, timer]).then(first => first || cache.match(key).then(saved => saved || net));
  }).catch(() => Response.error());
}

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.indexOf(SCOPE) !== 0) return;

  // Voice clips: saved copy first. Only real audio is ever saved: some hosts answer a missing file
  // with their home page and status 200, and that must not be kept as a clip.
  if (/\/audio\/[a-z]+\/[0-9a-z]+\.mp3$/.test(url.pathname)) {
    event.respondWith(
      caches.open(CLIPS).then(cache => cache.match(req).then(hit => hit || fetch(req).then(res => {
        if (res.status !== 200 || isHtml(res)) return res.ok ? Response.error() : res;
        cache.put(req, res.clone()).catch(() => {});
        return res;
      })))
    );
    return;
  }

  if (INDEXES.indexOf(url.pathname) >= 0) { event.respondWith(networkFirst(req, url.pathname, false)); return; }

  const isPage = req.mode === 'navigate' && (url.pathname === SCOPE || url.pathname === SCOPE + 'index.html');
  if (isPage) event.respondWith(networkFirst(req, PAGE, true));
  // Anything else goes to the network untouched.
});
