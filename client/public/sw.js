// OurCall build 3bb19aa247e8c05ac3de
/* Public assets only. Calls, accounts and messages always require the network. */
const CACHE = 'ourcall-public-v1'
const PUBLIC_ASSETS = ['/offline.html', '/offline.js', '/favicon.svg', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/maskable-512.png', '/icons/apple-touch-icon.png']
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(PUBLIC_ASSETS)))
})
self.addEventListener('message', event => {
  if (event.data?.type === 'ACTIVATE_UPDATE') event.waitUntil(self.skipWaiting())
})
self.addEventListener('fetch', event => {
  const request = event.request
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin) return
  if (PUBLIC_ASSETS.includes(url.pathname) && !url.search) {
    event.respondWith(caches.open(CACHE).then(async cache => await cache.match(url.pathname) || fetch(request)))
    return
  }
  if (request.mode !== 'navigate') return
  if (/^\/(api|socket\.io)(\/|$)/.test(url.pathname)) return
  event.respondWith(fetch(request, { cache: 'no-store' }).catch(async () => {
    const cache = await caches.open(CACHE)
    return await cache.match('/offline.html') || Response.error()
  }))
})
self.addEventListener('push',event=>{
 let data;try{data=event.data?.json()}catch{data=null}
 const type=['message','friend','call','test','group','groupcall'].includes(data?.type)?data.type:'message'
 const title='OurCall'; const body=typeof data?.body==='string'?data.body.slice(0,180):'You have an OurCall notification.'
 const section=({groupcall:'groups',group:'groups',message:'messages',friend:'friends',call:'calls',test:'calls'})[type]
 event.waitUntil(self.registration.showNotification(title,{body,icon:'/icons/icon-192.png',badge:'/icons/icon-192.png',tag:typeof data?.tag==='string'?data.tag.slice(0,120):'ourcall',data:{url:'/?section='+section},renotify:type==='call'||type==='groupcall'}))
})
self.addEventListener('notificationclick',event=>{
 event.notification.close()
 const url=new URL(event.notification.data?.url||'/',self.location.origin)
 if(url.origin!==self.location.origin)return
 event.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(async windows=>{
  for(const client of windows)if(new URL(client.url).origin===self.location.origin){await client.focus();client.postMessage({type:'OPEN_SECTION',section:url.searchParams.get('section')});return}
  await self.clients.openWindow(url.href)
 }))
})
