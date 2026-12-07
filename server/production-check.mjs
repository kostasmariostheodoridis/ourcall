// Reports setting names/statuses only; never prints their values.
import { loadEnvFile } from 'node:process'
import { readFileSync, lstatSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateEnvironment } from './security.js'
const root = process.argv[2] || fileURLToPath(new URL('./', import.meta.url))
loadEnvFile(join(root,'.env'))
process.env.NODE_ENV = 'production'
const { origin } = validateEnvironment()
if (origin !== 'https://ourcall.eu') throw new Error('Production origin does not match the reviewed deployment.')
function privateFile(file, directory = false) {
  const info = lstatSync(file)
  if (info.isSymbolicLink() || (directory ? !info.isDirectory() : !info.isFile()) || (info.mode & 0o077)) throw new Error('Private path permissions need correction: ' + file)
}
privateFile(join(root,'.env'))
for (const name of ['data','uploads']) if (existsSync(join(root,name))) privateFile(join(root,name),true)
if (existsSync(join(root,'data/ourcall.sqlite'))) privateFile(join(root,'data/ourcall.sqlite'))
if (existsSync(join(root,'data/webpush-keys.json'))) privateFile(join(root,'data/webpush-keys.json'))
const turn = readFileSync('/etc/turnserver.conf','utf8')
if (/^\s*no-auth\s*(?:#.*)?$/m.test(turn)) throw new Error('TURN authentication must not be disabled.')
const secrets = turn.split(/\r?\n/).filter(line => /^\s*static-auth-secret\s*=/.test(line)).map(line => line.slice(line.indexOf('=')+1).trim())
if (secrets.length !== 1 || secrets[0] !== process.env.TURN_SECRET || !/^\s*use-auth-secret\s*$/m.test(turn)) throw new Error('TURN shared-secret configuration needs correction.')
const forbidden = /(^|\/)(\.[^/]+|node_modules|server|client|data|uploads)(\/|$)|\.(sqlite3?|db|sql|pem|key|tar|gz|bak|log|map)$/i
function inspect(dir, prefix = '') {
  for (const entry of readdirSync(dir,{withFileTypes:true})) {
    const name = prefix + entry.name
    if (forbidden.test(name) || entry.isSymbolicLink()) throw new Error('Private or unexpected path in public files: ' + name)
    if (entry.isDirectory()) inspect(join(dir,entry.name),name+'/')
    else {
      const content = readFileSync(join(dir,entry.name))
      for (const [key,value] of Object.entries(process.env)) {
        if (/SECRET|PASSWORD|SMTP_PASS|API_?KEY/i.test(key) && typeof value === 'string' && value.length >= 12 && content.includes(Buffer.from(value))) throw new Error('Server secret found in public files; affected setting: ' + key)
      }
    }
  }
}
if (existsSync('/srv/ourcall/public')) inspect('/srv/ourcall/public')
for (const area of [root,join(root,'../client')]) {
 for (const name of readdirSync(area).filter(name => name.startsWith('.env'))) {
  const content = readFileSync(join(area,name),'utf8')
  if (/^\s*(?:export\s+)?VITE_[A-Z0-9_]*(?:SECRET|PASSWORD|TOKEN|API_?KEY)[A-Z0-9_]*\s*=\s*\S+/im.test(content)) throw new Error('Client-exposed secret variable found in ' + name)
 }
}
console.log('Production environment, TURN secret match, private permissions and public files checked. No secret values printed.')
