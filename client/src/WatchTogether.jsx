import { translate as t } from './preferences.js'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import './MusicQueue.css'
let youtubePromise
function youtubeAPI() {
  if (window.YT?.Player) return Promise.resolve(window.YT)
  if (!youtubePromise) youtubePromise = new Promise((resolve, reject) => {
    const prior = window.onYouTubeIframeAPIReady
    const timeout = setTimeout(() => { youtubePromise = null; reject(new Error('YouTube did not load. Check your connection.')) }, 15000)
    window.onYouTubeIframeAPIReady = () => { clearTimeout(timeout); prior?.(); resolve(window.YT) }
    if (!document.querySelector('script[src="https://www.youtube.com/iframe_api"]')) {
      const script = document.createElement('script'); script.src = 'https://www.youtube.com/iframe_api'
      script.onerror = () => { clearTimeout(timeout); youtubePromise = null; script.remove(); reject(new Error('Could not load YouTube.')) }
      document.head.appendChild(script)
    }
  })
  return youtubePromise
}
const formatTime = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`
function Player({ snapshot, command, onFocus, focused, volume, onVolume, onEnded, onNext, hasNext }) {
  const hostRef = useRef(null)
  const frameRef = useRef(null)
  const inViewRef = useRef(false)
  const videoRef = useRef(null)
  const playerRef = useRef(null)
  const latestRef = useRef(snapshot)
  const commandRef = useRef(command)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')
  const volumeRef = useRef(volume)
  const endedRef = useRef(null)
  const onEndedRef = useRef(onEnded)
  useEffect(() => { volumeRef.current = volume; onEndedRef.current = onEnded }, [volume, onEnded])
  const [position, setPosition] = useState(0)
  const [duration, setDuration] = useState(0)
  const [seek, setSeek] = useState('')
  const source = snapshot.state.source
  const kind = source.kind
  useEffect(() => { latestRef.current = snapshot; commandRef.current = command }, [snapshot, command])
  const synchronize = useCallback((gesture = false) => {
    const current = latestRef.current
    const state = current.state
    const elapsed = (performance.now() - current.receivedAt) / 1000
    const target = state.position + (state.playing ? Math.max(0, (current.serverNow - state.updatedAt) / 1000 + elapsed) : 0)
    if (kind === 'youtube' && (!inViewRef.current || document.visibilityState === 'hidden')) {
      playerRef.current?.pauseVideo()
      return
    }
    if (endedRef.current !== null) {
      if (endedRef.current === state.updatedAt && state.playing) { onEndedRef.current(state.currentId, state.updatedAt); return }
      endedRef.current = null
    }
    const player = playerRef.current
    const video = videoRef.current
    if (kind === 'youtube' && player?.getCurrentTime) {
      const length = player.getDuration() || 0
      const goal = length ? Math.min(target, length) : target
      if (Math.abs((player.getCurrentTime() || 0) - goal) > 1.5) player.seekTo(goal, true)
      if (state.playing) player.playVideo(); else player.pauseVideo()
      setPosition(player.getCurrentTime() || goal); setDuration(length)
      if (gesture) setError('')
    } else if (video?.readyState >= 1) {
      const length = Number.isFinite(video.duration) ? video.duration : 0
      const goal = length ? Math.min(target, length) : target
      if (Math.abs(video.currentTime - goal) > 1.5) video.currentTime = goal
      if (state.playing && video.paused) void video.play().then(() => setError('')).catch(() => setError('Tap Enable playback on this device to allow sound.'))
      else if (!state.playing && !video.paused) video.pause()
      setPosition(video.currentTime); setDuration(length)
    }
  }, [kind])
  useEffect(() => {
    if (kind !== 'youtube') return
    let active = true
    let player
    void youtubeAPI().then(YT => {
      if (!active || !hostRef.current) return
      const target = document.createElement('div'); hostRef.current.replaceChildren(target)
      player = new YT.Player(target, { videoId: source.id, width: '100%', height: '100%',
        playerVars: { playsinline: 1, origin: window.location.origin, controls: 1 },
        events: {
          onReady: () => { if (active) { playerRef.current = player; player.setVolume(volumeRef.current * 100); setReady(true); synchronize() } },
          onStateChange: event => {
            if (!active || !playerRef.current || !inViewRef.current || document.visibilityState === 'hidden') return
            const state = latestRef.current.state
            if (event.data === 1 && !state.playing) commandRef.current('play')
            else if (event.data === 0 && state.playing) { endedRef.current = state.updatedAt; onEndedRef.current(state.currentId, state.updatedAt) }
            else if (event.data === 2 && state.playing && endedRef.current === null) commandRef.current('pause')
          },
          onAutoplayBlocked: () => { if (active) setError('Tap Enable playback on this device to allow sound.') },
          onError: event => { if (active) setError(`YouTube cannot play this video here (code ${event.data}). Try another video or share your screen with audio.`) },
        },
      })
    }).catch(failure => { if (active) setError(failure.message) })
    return () => { active = false; playerRef.current = null; player?.destroy() }
  }, [kind, source.id, synchronize])
  useEffect(() => {
    if (kind !== 'youtube') return
    const frame = frameRef.current
    const observer = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
      inViewRef.current = entries.some(entry => entry.isIntersecting && entry.intersectionRatio > 0.5)
      synchronize()
    }, { threshold: [0, 0.5, 0.51, 1] }) : null
    if (observer && frame) observer.observe(frame)
    else inViewRef.current = true
    document.addEventListener('visibilitychange', synchronize)
    return () => { observer?.disconnect(); document.removeEventListener('visibilitychange', synchronize) }
  }, [kind, synchronize])
  useEffect(() => {
    const timer = setInterval(() => synchronize(), 1000)
    const initial = setTimeout(() => synchronize(), 0)
    return () => { clearInterval(timer); clearTimeout(initial) }
  }, [snapshot, synchronize])
  function changeVolume(value) {
    const level = Number(value); onVolume(level)
    if (playerRef.current) playerRef.current.setVolume(level * 100)
    if (videoRef.current) videoRef.current.volume = level
  }
  function enable() {
    endedRef.current = null
    if (kind === 'youtube') playerRef.current?.playVideo()
    else if (videoRef.current) void videoRef.current.play().catch(() => setError('Playback is blocked or this file is unavailable.'))
    setError('')
    if (!snapshot.state.playing) command('play')
    else synchronize(true)
  }
  return <section className={`watch-video-panel ${focused ? 'is-main' : ''} ${snapshot.state.currentId ? 'is-music' : ''}`} aria-label="Watch together video">
    <div className="watch-video-heading"><strong>{snapshot.state.currentId ? (snapshot.state.queue?.find(entry => entry.id === snapshot.state.currentId)?.label || 'Music together') : 'Watch together'}</strong><button onClick={onFocus} aria-pressed={focused}>{focused ? 'Main view' : 'Make main'}</button></div>
    <div className="watch-player-frame" ref={frameRef}>
      {kind === 'youtube' ? <div className="youtube-host" ref={hostRef} /> : <video ref={videoRef} src={source.url} playsInline preload="metadata" onLoadedMetadata={() => { videoRef.current.volume = volume; setReady(true); synchronize() }} onEnded={() => { if (latestRef.current.state.playing) { endedRef.current = latestRef.current.state.updatedAt; onEndedRef.current(latestRef.current.state.currentId, latestRef.current.state.updatedAt) } }} onError={() => setError('This video is unavailable or the host blocks playback. Use Share screen with audio.')} />}
    </div>
    <div className="watch-controls">
      <button disabled={!ready} onClick={() => { if (!snapshot.state.playing) enable(); else command('pause') }}>{snapshot.state.playing ? 'Pause for both' : 'Play for both'}</button>
      {snapshot.state.currentId && <button disabled={!hasNext} onClick={onNext}>Next song</button>}
      <button disabled={!ready} onClick={() => command('seek', Math.max(0, position - 10))}>−10s</button>
      <button disabled={!ready} onClick={() => command('seek', duration ? Math.min(duration, position + 10) : position + 10)}>+10s</button>
      <span>{formatTime(position)} / {formatTime(duration)}</span>
      <form onSubmit={event => { event.preventDefault(); const match = /^(\d{1,4}):(\d{2})$/.exec(seek); if (match && Number(match[2]) < 60) { command('seek', Number(match[1]) * 60 + Number(match[2])); setSeek('') } else setError('Enter a playback time as minutes:seconds, for example 12:30.') }}><input aria-label="Seek time in minutes:seconds" placeholder="12:30" value={seek} onChange={event => setSeek(event.target.value)} maxLength={7} /><button disabled={!ready}>Go for both</button></form>
      <label>My volume <input type="range" min="0" max="1" step="0.05" value={volume} onChange={event => changeVolume(event.target.value)} /></label>
      <button disabled={!ready} onClick={enable}>Enable playback</button>
      <button onClick={() => command('clear')}>Close for both</button>
    </div>
    <p className="watch-help">Use these shared controls to keep both players synchronized. Volume is personal. Keep the YouTube player visible to hear it.</p>
    {error && <p className="watch-error" role="alert">{error}</p>}
  </section>
}
export default function WatchTogether({ socket, roomCode, stage, focus, onFocus, onActive, panel, onPanel }) {
  const [snapshot, setSnapshot] = useState(null)
  const [url, setURL] = useState('')
  const [songURL, setSongURL] = useState('')
  const [songLabel, setSongLabel] = useState('')
  const [volume, setVolume] = useState(0.8)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const requestBusyRef = useRef(false)
  const snapshotRef = useRef(null)
  const callbacksRef = useRef({ onActive, onFocus })
  useEffect(() => { callbacksRef.current = { onActive, onFocus } }, [onActive, onFocus])
  const receive = useCallback(data => {
    if (!data?.state || typeof data.serverNow !== 'number') return
    if (snapshotRef.current && data.state.version < snapshotRef.current.state.version) return
    snapshotRef.current = data
    setSnapshot({ ...data, receivedAt: performance.now() })
    callbacksRef.current.onActive(!!data.state.source)
  }, [])
  useEffect(() => {
    if (!socket || !roomCode) return
    let active = true
    const sync = () => socket.timeout(5000).emit('watch:get', (failure, data) => { if (active && !failure && data?.ok) receive(data) })
    const update = data => { if (active) receive(data) }
    socket.on('watch:state', update); socket.on('connect', sync)
    sync()
    return () => { active = false; socket.off('watch:state', update); socket.off('connect', sync) }
  }, [socket, roomCode, receive])
  function send(event, value, automatic = false) {
    if (!socket?.connected || requestBusyRef.current) return
    requestBusyRef.current = true
    setBusy(true); if (!automatic) setError('')
    socket.timeout(5000).emit(event, value, (failure, data) => {
      requestBusyRef.current = false
      setBusy(false)
      if (data?.state) receive(data)
      if (failure || !data?.ok) { if (!automatic) setError(data?.error || 'Could not confirm the player action. Reconnect and try again.') }
      else if (event === 'watch:load') { setURL(''); callbacksRef.current.onFocus('watch') }
      else if (event === 'watch:queue') {
        if (value.action === 'add') { setSongURL(''); setSongLabel('') }
        if (['add', 'play', 'next'].includes(value.action)) callbacksRef.current.onFocus('watch')
      }
    })
  }
  function command(action, position) { send('watch:command', { action, position, version: snapshot?.state.version }) }
  function queueAction(action, extra = {}, automatic = false) {
    send('watch:queue', { ...extra, action, version: snapshotRef.current?.state.version }, automatic)
  }
  function ended(id, updatedAt) {
    const state = snapshotRef.current?.state
    if (!state || state.currentId !== id || state.updatedAt !== updatedAt) return
    if (state?.currentId) queueAction('ended', { id: state.currentId }, true)
    else if (state?.playing) send('watch:command', { action: 'pause', version: state.version }, true)
  }
  const queue = snapshot?.state.queue || []
  const currentIndex = queue.findIndex(entry => entry.id === snapshot?.state.currentId)
  return <>
    <nav className="activity-toolbar" aria-label="Together activities">
      <button type="button" aria-expanded={panel === 'music'} aria-controls="music-tools" onClick={() => onPanel(panel === 'music' ? null : 'music')}><span aria-hidden="true">♫</span>{t("Music")} {queue.length > 0 && <span className="activity-count">{queue.length}</span>}</button>
      <button type="button" aria-expanded={panel === 'video'} aria-controls="video-tools" onClick={() => onPanel(panel === 'video' ? null : 'video')}><span aria-hidden="true">▷</span>{t("Video")}</button>
      <span className="activity-hint">{t("Enjoy something together")}</span>
    </nav>
    <section id="music-tools" hidden={panel !== 'music'} className="watch-manager music-manager" aria-label="Shared music queue"><div className="tool-panel-heading"><h2>{t("Music together")}</h2><button type="button" onClick={() => onPanel(null)} aria-label="Close music tools">×</button></div>
      <form onSubmit={event => { event.preventDefault(); queueAction('add', { url: songURL, label: songLabel }) }}>
        <label className="sr-only" htmlFor="music-link">YouTube song link</label><input id="music-link" type="url" required value={songURL} onChange={event => setSongURL(event.target.value)} placeholder="Paste a YouTube song link" maxLength={2048} />
        <label className="sr-only" htmlFor="music-label">Song name (optional)</label><input id="music-label" value={songLabel} onChange={event => setSongLabel(event.target.value)} placeholder="Song name (optional)" maxLength={100} />
        <button disabled={!roomCode || !snapshot || busy || queue.length >= 30}>{t("Add to queue")}</button>
      </form>
      <p>Shared with everyone in this room · up to 30 songs. Saved-room queues are kept for next time; temporary-room queues end with the room. YouTube videos stay visible; each person controls their own volume.</p>
      {queue.length > 0 ? <>
        <ol className="music-queue">{queue.map((entry, index) => <li key={entry.id} className={entry.id === snapshot.state.currentId ? 'is-current' : ''}>
          <div className="music-song"><strong>{entry.label}</strong><a href={entry.source.url} target="_blank" rel="noopener noreferrer">Open on YouTube</a>{entry.id === snapshot.state.currentId && <span>{snapshot.state.playing ? 'Playing' : 'Selected'}</span>}</div>
          <div className="music-actions"><button disabled={busy} onClick={() => queueAction('play', { id: entry.id })} aria-label={`Play ${entry.label} for both`}>Play</button><button disabled={busy || index === 0} onClick={() => queueAction('move', { id: entry.id, direction: -1 })} aria-label={`Move ${entry.label} up`}>↑</button><button disabled={busy || index === queue.length - 1} onClick={() => queueAction('move', { id: entry.id, direction: 1 })} aria-label={`Move ${entry.label} down`}>↓</button><button disabled={busy} onClick={() => queueAction('remove', { id: entry.id })} aria-label={`Remove ${entry.label}`}>Remove</button></div>
        </li>)}</ol>
        <div className="music-footer"><button disabled={busy || currentIndex + 1 >= queue.length} onClick={() => queueAction('next')}>Next song for both</button><button disabled={busy} onClick={() => queueAction('clear')}>Clear queue for both</button><span>{queue.length}/30</span></div>
      </> : <p className="music-empty">Your shared queue is empty. Add the first song above.</p>}
      {error && <p role="alert" className="watch-error">{error}</p>}
    </section>
    <section id="video-tools" hidden={panel !== 'video'} className="watch-manager" aria-label="Shared video"><div className="tool-panel-heading"><h2>{t("Watch together")}</h2><button type="button" onClick={() => onPanel(null)} aria-label="Close video tools">×</button></div>
      <form onSubmit={event => { event.preventDefault(); send('watch:load', url) }}><label className="sr-only" htmlFor="watch-link">YouTube or direct MP4/WebM link</label><input id="watch-link" type="url" required value={url} onChange={event => setURL(event.target.value)} placeholder="Paste a YouTube or direct MP4/WebM link" maxLength={2048} /><button disabled={!roomCode || busy}>{t("Load for both")}</button></form>
      <p>Join a room first. Both devices play the source directly. For a movie website without a supported video link, use Share screen and include audio.</p>
      {error && <p role="alert" className="watch-error">{error}</p>}
    </section>
    {snapshot?.state.source && stage && createPortal(<Player key={snapshot.state.currentId || snapshot.state.source.url} snapshot={snapshot} command={command} volume={volume} onVolume={setVolume} onEnded={ended} hasNext={currentIndex + 1 < queue.length} onNext={() => queueAction('next')} focused={focus === 'watch'} onFocus={() => onFocus('watch')} />, stage)}
  </>
}
