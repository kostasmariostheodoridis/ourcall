import webpush from 'web-push'
import { readFileSync, writeFileSync, chmodSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { pushTargets, removePush, userPreferences } from './database.js'
let keys
const pending=[]; let active=0
export function initializePush(origin) {
  const path=fileURLToPath(new URL('./data/webpush-keys.json',import.meta.url))
  try { keys=JSON.parse(readFileSync(path,'utf8')) } catch(error) {
    if(error.code!=='ENOENT') throw error
    keys=webpush.generateVAPIDKeys();writeFileSync(path,JSON.stringify(keys)+'\n',{mode:0o600,flag:'wx'})
  }
  chmodSync(path,0o600)
  const subject = origin.startsWith('https:') ? origin : 'mailto:local-dev@example.invalid'
  webpush.setVapidDetails(subject,keys.publicKey,keys.privateKey)
}
export function pushPublicKey() { return keys.publicKey }
export function validatePush(input) {
  if(!input || typeof input.endpoint!=='string' || input.endpoint.length>2048) throw new Error('Invalid notification subscription.')
  const url=new URL(input.endpoint)
  const host=url.hostname.toLowerCase()
  const allowed=host==='fcm.googleapis.com'||host==='updates.push.services.mozilla.com'||host==='push.services.mozilla.com'||host.endsWith('.push.services.mozilla.com')||host==='web.push.apple.com'||host.endsWith('.push.apple.com')||host.endsWith('.notify.windows.com')
  if(url.protocol!=='https:'||url.port||url.username||url.password||url.hash||!allowed) throw new Error('Unsupported notification service.')
  const auth=input.keys?.auth, p256dh=input.keys?.p256dh
  const valid=(value,bytes)=>typeof value==='string'&&/^[A-Za-z0-9_-]+={0,2}$/.test(value)&&Buffer.from(value,'base64url').length===bytes
  if(!valid(auth,16)||!valid(p256dh,65)||Buffer.from(p256dh,'base64url')[0]!==4)throw new Error('Invalid notification keys.')
  return {endpoint:url.href,keys:{auth,p256dh}}
}
async function deliver(job) {
  if(userPreferences(job.userId).dnd) return
  for(const target of pushTargets(job.userId)) {
    try { await webpush.sendNotification(target.subscription,JSON.stringify(job.payload),{TTL:job.ttl,timeout:10000,urgency:['call','groupcall'].includes(job.payload.type)?'high':'normal'}) }
    catch(error){if([404,410].includes(error.statusCode))removePush(job.userId,target.endpoint)}
  }
}
function drain(){while(active<4&&pending.length){const job=pending.shift();active++;void deliver(job).catch(()=>{}).finally(()=>{active--;drain()})}}
export function notifyPush(userId,type,tag,ttl=300) {
  if(!keys||pending.length>=100||userPreferences(userId).dnd)return
  const language=userPreferences(userId).language
  const messages=language==='el'?{groupcall:'Ξεκίνησε ομαδική κλήση. Άνοιξε το OurCall.',group:'Έχεις πρόσκληση σε ομάδα.',message:'Έχεις νέο ιδιωτικό μήνυμα.',friend:'Έχεις νέο αίτημα φιλίας.',call:'Σε προσκαλούν σε κλήση. Άνοιξε το OurCall.',test:'Οι ειδοποιήσεις OurCall λειτουργούν.'}:{groupcall:'A group call started. Open OurCall.',group:'You have a group invitation.',message:'You have a new private message.',friend:'You have a new friend request.',call:'You have a call invitation. Open OurCall.',test:'OurCall notifications are working.'}
  pending.push({userId,ttl,payload:{title:'OurCall',body:messages[type]||messages.message,type,tag,url:'/?section='+({groupcall:'groups',group:'groups',message:'messages',friend:'friends',call:'calls',test:'calls'}[type]||'calls')}});drain()
}
