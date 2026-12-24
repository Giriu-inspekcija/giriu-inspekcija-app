// Cache only public PWA shell. NEVER cache Supabase requests, user data or auth tokens.
const CACHE='gi-pilot-shell-4.5.0-source';
const ASSETS=['./video.html','./video.mjs','./video-v4.mjs','./vendor/sha256.js','./vendor/sha256-LICENSE.txt','./video-recipes.mjs','./video-desk.mjs','./video-assist.mjs','./video-speech.mjs','./video-listen.mjs','./video-project.mjs','./video-plan.mjs','./video-render.mjs','./vendor/mediabunny-1.66.8.min.mjs','./vendor/mediabunny-LICENSE.txt','./','./index.html','./app.js','./i18n.js','./translations-en.js','./team-thread.js','./scoped-cases.js','./team-hours.js','./workspace-navigation.js','./feedback-attachments.js','./profile-name.js','./incident-location.js','./deadlines.js','./document-export.js','./vendor/fflate-0.8.2.js','./manifest.webmanifest','../logo.png','../icon-192.png','../icon-512.png','../icon-192-maskable.png','../icon-512-maskable.png','../apple-touch-icon.png','../favicon-64.png'];
self.addEventListener('install',event=>{
  event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(ASSETS)).then(()=>self.skipWaiting()));
});
self.addEventListener('activate',event=>{
  event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('gi-pilot-shell-')&&k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));
});
self.addEventListener('fetch',event=>{
  const request=event.request,url=new URL(request.url);
  if(request.method!=='GET'||url.origin!==self.location.origin)return;
  if(request.mode==='navigate'&&url.pathname.includes('/pilot/')){
    event.respondWith(fetch(request).catch(()=>caches.match(/\/video(?:\.html)?$/.test(url.pathname) ? './video.html' : './index.html')));
    return;
  }
  if(!ASSETS.some(path=>new URL(path,self.registration.scope).pathname===url.pathname))return;
  // Network first: a freshly deployed app.js must not stay stale in installed PWA.
  // Keep only this public shell in the cache; authenticated API traffic bypasses the SW.
  event.respondWith(fetch(request).then(response=>{
    if(response.ok){
      const copy=response.clone();
      event.waitUntil(caches.open(CACHE).then(cache=>cache.put(request,copy)));
    }
    return response;
  }).catch(()=>caches.match(request)));
});


