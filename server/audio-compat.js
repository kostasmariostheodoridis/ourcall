import { spawn } from 'node:child_process'
import { mkdir, stat, rename, unlink, readdir, utimes, chmod } from 'node:fs/promises'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'

const MAX_FILE = 32 * 1024 * 1024
const CACHE_LIMIT = 200 * 1024 * 1024
const MAX_JOBS = 8
const pending = new Map()
let tail = Promise.resolve()
function failure(message, status = 503) { return Object.assign(new Error(message), { status, privateChat: true }) }
async function cached(path) {
  try { const file = await stat(path); return file.isFile() && file.size > 0 && file.size < MAX_FILE }
  catch (error) { if (error.code === 'ENOENT') return false; throw error }
}
async function prune(directory, keep) {
  const files = []
  for (const name of await readdir(directory)) {
    if (!/^[a-f0-9]{32}\.[a-z0-9]{1,10}\.mp3$/.test(name)) continue
    const path = join(directory, name), info = await stat(path)
    files.push({ path, size: info.size, time: info.mtimeMs })
  }
  let total = files.reduce((sum, file) => sum + file.size, 0)
  for (const file of files.sort((a, b) => a.time - b.time)) {
    if (total <= CACHE_LIMIT) break
    if (file.path === keep) continue
    await unlink(file.path); total -= file.size
  }
}
function convert(input, output) {
  const executable = process.env.FFMPEG_PATH?.trim() || 'ffmpeg'
  if (executable.includes('\0')) return Promise.reject(failure('Audio compatibility service is unavailable.'))
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [
      '-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
      '-protocol_whitelist', 'file,pipe',
      '-format_whitelist', 'matroska,webm,mov,mp3,ogg,wav,flac,aiff,aac',
      '-threads', '1', '-i', input,
      '-map', '0:a:0', '-vn', '-sn', '-dn',
      '-map_metadata', '-1', '-c:a', 'libmp3lame', '-b:a', '96k',
      '-ar', '44100', '-ac', '2', '-threads', '1', '-fs', String(MAX_FILE), '-f', 'mp3', output,
    ], { stdio: ['ignore', 'ignore', 'ignore'] })
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, 90000)
    child.once('error', () => { clearTimeout(timer); reject(failure('Audio compatibility service is unavailable.')) })
    child.once('close', code => {
      clearTimeout(timer)
      if (timedOut) reject(failure('Audio conversion took too long. Please try again.'))
      else if (code !== 0) reject(failure('This audio file could not be converted.', 422))
      else resolve()
    })
  })
}
// Only call after authenticating and checking the message's current permissions.
export async function compatibleAudio(uploadsDirectory, storageName) {
  if (!/^[a-f0-9]{32}\.[a-z0-9]{1,10}$/.test(storageName)) throw failure('Invalid audio file.', 400)
  const directory = join(uploadsDirectory, '.audio-compat')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const target = join(directory, storageName + '.mp3')
  if (await cached(target)) { await utimes(target, new Date(), new Date()); return target }
  if (pending.has(target)) return pending.get(target)
  if (pending.size >= MAX_JOBS) throw failure('Audio conversion is busy. Please try again shortly.')
  const job = tail.catch(() => {}).then(async () => {
    // One conversion at a time on the VPS; duplicate requests share one job.
    if (await cached(target)) return target
    const temporary = target + '.' + randomBytes(8).toString('hex') + '.part'
    try {
      await convert(join(uploadsDirectory, storageName), temporary)
      if (!await cached(temporary)) throw failure('Audio conversion exceeded the size limit.', 422)
      await chmod(temporary, 0o600)
      await rename(temporary, target)
      await prune(directory, target)
      return target
    } finally { await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error }) }
  })
  pending.set(target, job)
  tail = job.catch(() => {})
  try { return await job } finally { pending.delete(target) }
}
