import { isIP } from 'node:net'
import { randomUUID } from 'node:crypto'
export function parseWatchURL(input) {
  if (typeof input !== 'string' || input.length > 2048) throw new Error('Paste a video link (up to 2048 characters).')
  let url
  try { url = new URL(input.trim()) } catch { throw new Error('Enter a complete https:// video link.') }
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Use an HTTPS video link without embedded credentials.')
  const host = url.hostname.toLowerCase()
  const youtube = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com'].includes(host)
  let id
  if (host === 'youtu.be' || host === 'www.youtu.be') id = url.pathname.split('/')[1]
  else if (youtube) {
    if (url.pathname === '/watch') id = url.searchParams.get('v')
    else if (/^\/(embed|shorts|live)\//.test(url.pathname)) id = url.pathname.split('/')[2]
  }
  if (youtube || host === 'youtu.be' || host === 'www.youtu.be') {
    if (!/^[a-zA-Z0-9_-]{11}$/.test(id || '')) throw new Error('Use a link to one YouTube video, rather than a channel or playlist.')
    return { kind: 'youtube', id, url: `https://www.youtube.com/watch?v=${id}` }
  }
  if (isIP(host.replace(/^\[|\]$/g, '')) || !host.includes('.') || /\.(local|localhost|internal|test)$/.test(host)) throw new Error('Use a public video host.')
  if (!/\.(mp4|webm)$/i.test(url.pathname)) throw new Error('This is a web page, not a supported video link. Use YouTube, a direct MP4/WebM link, or Share screen with audio.')
  url.hash = ''
  return { kind: 'media', url: url.href }
}
export function watchPosition(state, now = Date.now()) {
  return Math.max(0, Math.min(86400, state.position + (state.playing ? Math.max(0, now - state.updatedAt) / 1000 : 0)))
}
export function updateWatch(state, action, position, now = Date.now()) {
  if (!state?.source) throw new Error('Choose a video first.')
  if (!['play', 'pause', 'seek', 'clear'].includes(action)) throw new Error('Invalid player action.')
  if (action === 'clear') return { ...state, source: null, currentId: null, position: 0, playing: false, updatedAt: now, version: state.version + 1 }
  if (action === 'seek' && (!Number.isFinite(position) || position < 0 || position > 86400)) throw new Error('Invalid playback position.')
  return { ...state, position: action === 'seek' ? position : watchPosition(state, now), playing: action === 'play' ? true : action === 'pause' ? false : state.playing, updatedAt: now, version: state.version + 1 }
}

export function emptyWatch(now = Date.now()) {
  return { source: null, currentId: null, queue: [], position: 0, playing: false, updatedAt: now, version: 0 }
}
export function updateQueue(state, input, now = Date.now()) {
  state ||= emptyWatch(now)
  const queue = [...(state.queue || [])]
  const changed = { ...state, queue, version: state.version + 1 }
  const select = (entry, playing = true) => ({ ...changed, source: entry?.source || null, currentId: entry?.id || null, position: 0, playing: !!entry && playing, updatedAt: now })
  const index = queue.findIndex(entry => entry.id === input?.id)
  switch (input?.action) {
    case 'add': {
      if (queue.length >= 30) throw new Error('The queue holds up to 30 songs. Remove one before adding another.')
      const source = parseWatchURL(input.url)
      if (source.kind !== 'youtube') throw new Error('The music queue accepts YouTube video links.')
      if (input.label !== undefined && (typeof input.label !== 'string' || input.label.length > 100)) throw new Error('Use a song name up to 100 characters.')
      const entry = { id: randomUUID(), source, label: input.label?.trim() || `YouTube · ${source.id}` }
      queue.push(entry)
      return !state.source ? select(entry, false) : changed
    }
    case 'play':
      if (index < 0) throw new Error('This song is no longer in the queue.')
      return select(queue[index])
    case 'remove': {
      if (index < 0) throw new Error('This song is no longer in the queue.')
      const [removed] = queue.splice(index, 1)
      return removed.id === state.currentId ? select(queue[index] || queue[index - 1], state.playing) : changed
    }
    case 'move': {
      if (index < 0 || ![-1, 1].includes(input.direction)) throw new Error('Invalid queue move.')
      const target = index + input.direction
      if (target < 0 || target >= queue.length) throw new Error('This song is already at the end of the list.')
      ;[queue[index], queue[target]] = [queue[target], queue[index]]
      return changed
    }
    case 'next':
    case 'ended': {
      if (!queue.length) throw new Error('Add a song first.')
      if (input.action === 'ended' && (!state.playing || !state.currentId || input.id !== state.currentId)) throw new Error('This song has already changed.')
      const current = queue.findIndex(entry => entry.id === state.currentId)
      if (current + 1 < queue.length) return select(queue[current + 1])
      return { ...changed, position: watchPosition(state, now), playing: false, updatedAt: now }
    }
    case 'clear':
      queue.length = 0
      return state.currentId ? select(null, false) : changed
    default: throw new Error('Invalid queue action.')
  }
}
