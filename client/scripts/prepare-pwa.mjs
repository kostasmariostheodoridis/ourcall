import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { resolve, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
const root = fileURLToPath(new URL('../', import.meta.url))
// Vite embeds VITE_* values in public JavaScript. Refuse secret-shaped names.
const secretName = /^VITE_.*(?:SECRET|PASSWORD|TOKEN|API_?KEY)/i
for (const [name, value] of Object.entries(process.env)) if (secretName.test(name) && value) throw new Error('Refusing a client-exposed secret setting: ' + name)
for (const name of readdirSync(root).filter(name => name.startsWith('.env'))) {
  if (/^\s*(?:export\s+)?VITE_[A-Z0-9_]*(?:SECRET|PASSWORD|TOKEN|API_?KEY)[A-Z0-9_]*\s*=\s*\S+/im.test(readFileSync(resolve(root,name),'utf8'))) throw new Error('Refusing a client-exposed secret setting in ' + name)
}
const ignored = new Set(['src/appVersion.js', 'public/app-version.json', 'public/sw.js'])
const hash = createHash('sha256')
function scan(dir) {
  for (const entry of readdirSync(resolve(root, dir), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = dir + '/' + entry.name
    if (entry.isDirectory()) scan(path)
    else if (!ignored.has(path)) hash.update(path).update(readFileSync(resolve(root, path)))
  }
}
for (const dir of ['src', 'public', 'scripts']) scan(dir)
for (const path of ['index.html', 'package.json', 'vite.config.js']) hash.update(path).update(readFileSync(resolve(root, path)))
const version = hash.digest('hex').slice(0, 20)
writeFileSync(resolve(root, 'src/appVersion.js'), `export const APP_VERSION = '${version}'\n`)
writeFileSync(resolve(root, 'public/app-version.json'), JSON.stringify({ app: 'OurCall', version }) + '\n')
writeFileSync(resolve(root, 'public/sw.js'), `// OurCall build ${version}\n` + readFileSync(resolve(root, 'scripts/sw-template.txt'), 'utf8'))
console.log(`PWA version: ${version} (${relative(process.cwd(), root) || '.'})`)
