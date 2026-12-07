import { useEffect, useRef, useState } from 'react'

function formatTime(value) {
  const total = Number.isFinite(value)
    ? Math.max(0, Math.floor(value))
    : 0

  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

const styles = {
  player: {
    width: '300px',
    maxWidth: '100%',
    padding: '8px 0',
  },
  row: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
  },
  button: {
    display: 'grid',
    placeItems: 'center',
    flexShrink: 0,
    width: '44px',
    height: '44px',
    padding: 0,
    border: '1px solid #9e85d7',
    borderRadius: '50%',
    background: '#8061c5',
    color: '#fff',
    cursor: 'pointer',
  },
  timeline: {
    flex: 1,
    minWidth: 0,
  },
  progress: {
    display: 'block',
    width: '100%',
    margin: '0 0 7px',
    accentColor: '#c5b2ff',
    cursor: 'pointer',
  },
  times: {
    display: 'flex',
    justifyContent: 'space-between',
    gap: '8px',
    color: '#d4c8e8',
    fontSize: '11px',
    fontVariantNumeric: 'tabular-nums',
  },
  speedRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    marginTop: '10px',
    color: '#c7badc',
    fontSize: '11px',
  },
  select: {
    padding: '4px 7px',
    border: '1px solid #65527f',
    borderRadius: '7px',
    background: '#2a233a',
    color: '#f4edff',
    font: 'inherit',
    cursor: 'pointer',
  },
  error: {
    marginTop: '10px',
    color: '#ffc0ce',
    fontSize: '12px',
    lineHeight: 1.5,
  },
  link: {
    marginTop: '8px',
    color: '#d3bfff',
    fontSize: '12px',
  },
}

function VoicePlayer({ src, originalSrc }) {
  const audioRef = useRef(null)
  const activeRef = useRef(false)
  const busyRef = useRef(false)

  const [playing, setPlaying] = useState(false)
  const [waiting, setWaiting] = useState(false)
  const [position, setPosition] = useState(0)
  const [duration, setDuration] = useState(0)
  const [speed, setSpeed] = useState('1')
  const [error, setError] = useState('')
  const [nativeControls, setNativeControls] = useState(false)

  useEffect(() => {
    activeRef.current = true
    const audio = audioRef.current

    return () => {
      activeRef.current = false
      audio?.pause()
    }
  }, [])

  async function togglePlayback() {
    const audio = audioRef.current

    if (!audio || busyRef.current) return

    if (!audio.paused) {
      audio.pause()
      return
    }

    busyRef.current = true
    setError('')
    setWaiting(true)

    try {
      if (audio.error) audio.load()
      if (audio.ended) audio.currentTime = 0

      audio.muted = false
      try { audio.volume = 1 } catch { /* iOS uses the device media volume. */ }
      audio.playbackRate = Number(speed)
      await audio.play()
    } catch (failure) {
      if (
        activeRef.current &&
        failure.name !== 'AbortError'
      ) {
        setError(
          failure.name === 'NotSupportedError'
            ? 'This browser could not play this audio format.'
            : failure.name === 'NotAllowedError'
              ? 'Playback was blocked by the browser. Press Play again.'
              : 'Could not play this voice message. Please try again.',
        )
      }
    } finally {
      busyRef.current = false

      if (activeRef.current) {
        setWaiting(false)
      }
    }
  }

  function updateDuration(event) {
    const value = event.currentTarget.duration

    setDuration(
      Number.isFinite(value) && value > 0 ? value : 0,
    )
  }

  function handleMediaError(event) {
    const code = event.currentTarget.error?.code

    setPlaying(false)
    setWaiting(false)

    if (code === 1) return

    setError(
      code === 2
        ? 'Could not load the audio. Check your connection and try again.'
        : code === 3
          ? 'This browser could not decode this voice message.'
          : 'This browser could not load or play this audio format.',
    )
  }

  function seek(event) {
    const audio = audioRef.current

    if (!audio || duration <= 0) return

    const value = Number(event.target.value)
    audio.currentTime = value
    setPosition(value)
  }

  function changeSpeed(event) {
    const value = event.target.value
    setSpeed(value)

    if (audioRef.current) {
      audioRef.current.playbackRate = Number(value)
    }
  }

  return (
    <div style={styles.player}>
      <audio
        ref={audioRef}
        src={src}
        preload="none"
        playsInline
        controls={nativeControls}
        style={nativeControls ? { width: '100%' } : { display: 'none' }}
        onLoadedMetadata={updateDuration}
        onDurationChange={updateDuration}
        onTimeUpdate={(event) =>
          setPosition(event.currentTarget.currentTime)
        }
        onPlay={() => {
          setPlaying(true)
          setError('')
        }}
        onPlaying={() => setWaiting(false)}
        onWaiting={() => setWaiting(true)}
        onPause={() => {
          setPlaying(false)
          setWaiting(false)
        }}
        onEnded={() => {
          setPlaying(false)
          setWaiting(false)
        }}
        onError={handleMediaError}
      />

      <div style={styles.row}>
        <button
          type="button"
          style={styles.button}
          onClick={togglePlayback}
          aria-label={
            playing
              ? 'Pause voice message'
              : 'Play voice message'
          }
          title={playing ? 'Pause' : 'Play'}
          aria-pressed={playing}
        >
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-hidden="true"
          >
            {playing ? (
              <path d="M6 4h4v16H6zM14 4h4v16h-4z" />
            ) : (
              <path d="M8 4v16l13-8z" />
            )}
          </svg>
        </button>

        <div style={styles.timeline}>
          <input
            type="range"
            min="0"
            max={duration || 1}
            step="0.1"
            value={
              duration ? Math.min(position, duration) : 0
            }
            disabled={!duration}
            onChange={seek}
            aria-label="Voice message playback position"
            style={styles.progress}
          />

          <div style={styles.times}>
            <span>{formatTime(position)}</span>
            <span>
              {duration ? formatTime(duration) : '—:—'}
            </span>
          </div>
        </div>
      </div>

      <div style={styles.speedRow}>
        <label>
          Speed{' '}
          <select
            value={speed}
            onChange={changeSpeed}
            style={styles.select}
          >
            <option value="0.75">0.75×</option>
            <option value="1">1×</option>
            <option value="1.25">1.25×</option>
            <option value="1.5">1.5×</option>
            <option value="2">2×</option>
          </select>
        </label>

        {waiting && (
          <span role="status">Loading…</span>
        )}
      </div>

      <button type="button" onClick={() => setNativeControls(value => !value)}
        style={{ ...styles.link, border: 0, background: 'transparent', padding: '8px 0', cursor: 'pointer' }}>
        {nativeControls ? 'Hide browser player' : 'No sound? Open browser player'}
      </button>

      {error && (
        <div style={styles.error}>
          <span role="alert">{error}</span>

          <a
            href={originalSrc || src}
            target="_blank"
            rel="noreferrer"
            style={styles.link}
          >
            Open audio separately
          </a>
        </div>
      )}
    </div>
  )
}

export default function VoiceMessage({ src }) {
  // Private messages have an authenticated MP3 rendition. Local recording
  // previews keep their original blob; the stored original is never replaced.
  const playable = /^\/api\/private\/media\/[a-f0-9-]+$/i.test(src)
    ? `${src}?format=mp3`
    : src
  return <VoicePlayer key={playable} src={playable} originalSrc={src} />
}