import { translate as t } from './preferences.js'
import DeviceCheck from './DeviceCheck.jsx'
import {initialDevices} from './devices.js'
import { useCallback, useEffect, useRef, useState } from 'react'
import AudioCall from './AudioCall.jsx'
import WatchTogether from './WatchTogether.jsx'
import useBackgroundBlur from './useBackgroundBlur.js'
import './App.css'

function Icon({ name, size = 22 }) {
  const paths = {
    microphone: (
      <>
        <rect x="9" y="2" width="6" height="12" rx="3" />
        <path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8" />
      </>
    ),
    camera: (
      <>
        <rect x="3" y="5" width="13" height="14" rx="3" />
        <path d="m16 10 5-3v10l-5-3" />
      </>
    ),
    screen: (
      <>
        <rect x="2" y="3" width="20" height="14" rx="3" />
        <path d="M12 17v4M8 21h8m-8-11 4-4 4 4M12 6v7" />
      </>
    ),
    chat: (
      <path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5H4l-2 2V11.5a9.5 9.5 0 0 1 19 0ZM7 10h10M7 14h6" />
    ),
    hangup: (
      <path d="M3 15v-4a17 17 0 0 1 18 0v4l-5-1v-3a11 11 0 0 0-8 0v3l-5 1Z" />
    ),
    close: <path d="m6 6 12 12M6 18 18 6" />,
    send: (
      <>
        <path d="m22 2-7 20-4-9-9-4 20-7Z" />
        <path d="m22 2-11 11" />
      </>
    ),
    copy: (
      <>
        <rect x="8" y="8" width="13" height="13" rx="3" />
        <path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3" />
      </>
    ),
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {paths[name]}
    </svg>
  )
}

function ControlButton({
  icon,
  label,
  onClick,
  disabled = false,
  active = false,
  crossed = false,
  danger = false,
  badge = 0,
  expanded,
}) {
  return (
    <button
      type="button"
      className={[
        'control-button',
        active ? 'is-on' : '',
        crossed ? 'is-off' : '',
        danger ? 'is-danger' : '',
      ].filter(Boolean).join(' ')}
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      aria-pressed={danger ? undefined : active}
      aria-expanded={expanded}
    >
      <span className="control-icon">
        <Icon name={icon} />
        {crossed && <span className="icon-slash" />}
        {badge > 0 && (
          <span className="control-badge">
            {badge > 99 ? '99+' : badge}
          </span>
        )}
      </span>
      <span className="control-label">{label}</span>
    </button>
  )
}

function MicrophoneMeter({ stream, muted }) {
  const [level, setLevel] = useState(0)

  useEffect(() => {
    if (!stream) return

    const context = new AudioContext()
    const source = context.createMediaStreamSource(stream)
    const analyser = context.createAnalyser()

    analyser.fftSize = 512
    source.connect(analyser)

    const samples = new Float32Array(analyser.fftSize)
    let frame
    let cancelled = false

    function updateLevel() {
      if (cancelled) return

      analyser.getFloatTimeDomainData(samples)

      let sum = 0
      for (const sample of samples) {
        sum += sample * sample
      }

      const volume = Math.sqrt(sum / samples.length)
      setLevel(Math.min(100, Math.round(volume * 400)))
      frame = requestAnimationFrame(updateLevel)
    }

    context.resume().then(() => {
      if (!cancelled) updateLevel()
    }).catch(() => {
      // A meter failure must not stop the call.
    })

    return () => {
      cancelled = true
      cancelAnimationFrame(frame)
      source.disconnect()
      analyser.disconnect()
      void context.close()
    }
  }, [stream])

  return (
    <div
      className={`microphone-meter ${muted ? 'is-muted' : ''}`}
      aria-label={muted ? 'Microphone muted' : 'Microphone level'}
    >
      <Icon name="microphone" size={14} />
      <meter min="0" max="100" value={muted ? 0 : level}>
        {muted ? 0 : level}%
      </meter>
      <span>{muted ? 'Muted' : 'Mic on'}</span>
    </div>
  )
}

function CallTimer({ startedAt }) {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!startedAt) return

    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [startedAt])

  const seconds = startedAt
    ? Math.max(0, Math.floor((now - startedAt) / 1000))
    : 0

  const minutes = Math.floor(seconds / 60)
  const remainder = seconds % 60

  return (
    <span className="call-timer" aria-label="Call duration">
      {String(minutes).padStart(2, '0')}
      :
      {String(remainder).padStart(2, '0')}
    </span>
  )
}

function LocalVideo({ stream, isCamera = false, mirrored = true }) {
  const videoRef = useRef(null)

  useEffect(() => {
    const video = videoRef.current
    if (!video) return

    video.srcObject = stream

    return () => {
      video.srcObject = null
    }
  }, [stream])

  return (
    <video
      ref={videoRef}
      className={isCamera ? `local-camera ${mirrored ? '' : 'unmirrored'}` : ''}
      autoPlay
      playsInline
      muted
      hidden={!stream}
    />
  )
}

function createCallMixer(context, microphone, micVolume, shareVolume) {
  const destination = context.createMediaStreamDestination()
  const micGain = context.createGain()
  const shareGain = context.createGain()
  const micSource = context.createMediaStreamSource(microphone)
  micGain.gain.value = micVolume
  shareGain.gain.value = shareVolume
  const limiter = context.createDynamicsCompressor()
  limiter.threshold.value = -1
  limiter.knee.value = 0
  limiter.ratio.value = 20
  limiter.attack.value = 0.003
  limiter.release.value = 0.1
  micSource.connect(micGain).connect(limiter)
  shareGain.connect(limiter)
  limiter.connect(destination)
  let shareSource = null

  return {
    context,
    stream: destination.stream,
    micGain,
    shareGain,
    setScreen(stream) {
      shareSource?.disconnect()
      shareSource = null
      const tracks = stream?.getAudioTracks().filter((track) => track.readyState === 'live') || []
      if (tracks.length) {
        shareSource = context.createMediaStreamSource(new MediaStream(tracks))
        shareSource.connect(shareGain)
      }
    },
    close() {
      shareSource?.disconnect()
      micSource.disconnect()
      micGain.disconnect()
      shareGain.disconnect()
      limiter.disconnect()
      destination.stream.getTracks().forEach((track) => track.stop())
      void context.close().catch(() => {})
    },
  }
}

function App({ socket, roomCode, onLeaveRoom }) {
  const [deviceSettings,setDeviceSettings]=useState(initialDevices)
  function changeDevices(value){setDeviceSettings(value);try{localStorage.setItem('ourcall.devices',JSON.stringify(value))}catch{/* Device selections are optional. */}}
  const appRef = useRef(null)
  const dragRef = useRef(null)
  const [stageElement, setStageElement] = useState(null)
  const [toolPanel, setToolPanel] = useState(null)
  const [focus, setFocus] = useState('auto')
  const [watchActive, setWatchActive] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [pip, setPip] = useState({ x: 76, y: 5 })
  const audioRef = useRef(null)
  const mixerRef = useRef(null)
  const cameraRef = useRef(null)
  const screenRef = useRef(null)
  const sessionRef = useRef(0)

  const chatOpenRef = useRef(false)
  const chatBottomRef = useRef(null)
  const chatInputRef = useRef(null)
  const chatBusyRef = useRef(false)
  const copyTimerRef = useRef(null)

  const [audioStream, setAudioStream] = useState(null)
  const [callAudioStream, setCallAudioStream] = useState(null)
  const [micVolume, setMicVolume] = useState(1)
  const [shareVolume, setShareVolume] = useState(1)
  const [autoMicGain, setAutoMicGain] = useState(true)
  const [isGainLoading, setIsGainLoading] = useState(false)
  const [cameraFacing, setCameraFacing] = useState('user')
  const [shareAudioNote, setShareAudioNote] = useState('')
  const [cameraStream, setCameraStream] = useState(null)
  const [blurEnabled, setBlurEnabled] = useState(false)
  const [connectionHealth, setConnectionHealth] = useState(null)
  const [toolsHost, setToolsHost] = useState(null)
  const [roomLayout, setRoomLayout] = useState('focus')
  const blur = useBackgroundBlur(cameraStream,blurEnabled)
  const outgoingCameraStream = blurEnabled ? blur.stream : cameraStream
  const [screenStream, setScreenStream] = useState(null)

  const [isStarting, setIsStarting] = useState(false)
  const [isMuted, setIsMuted] = useState(false)
  const [isCameraLoading, setIsCameraLoading] = useState(false)
  const [isShareLoading, setIsShareLoading] = useState(false)
  const [error, setError] = useState('')

  const [callStatus, setCallStatus] = useState('Ready when you are')
  const [connectedAt, setConnectedAt] = useState(null)
  const [remoteSharing, setRemoteSharing] = useState(false)

  const [chatOpen, setChatOpen] = useState(false)
  const [messages, setMessages] = useState([])
  const [draft, setDraft] = useState('')
  const [unread, setUnread] = useState(0)
  const [isSending, setIsSending] = useState(false)
  const [chatError, setChatError] = useState('')
  const [copied, setCopied] = useState(false)

  const isActive = Boolean(audioStream)
  const isCameraOn = Boolean(cameraStream)
  const isSharing = Boolean(screenStream)

  const autoFocus = remoteSharing ? 'remote-screen' : isSharing ? 'local-screen' : watchActive ? 'watch' : isActive && roomCode ? 'peer' : 'welcome'
  const available = { self: true, peer: isActive && !!roomCode, 'local-screen': isSharing, 'remote-screen': remoteSharing, watch: watchActive }
  const chosenFocus = focus === 'auto' || !available[focus] ? autoFocus : focus
  async function fullscreenCall() {
    if (document.fullscreenElement) { try { await document.exitFullscreen() } catch { /* Keep the exit control available for another attempt. */ } return }
    if (expanded) { setExpanded(false); return }
    try {
      if (appRef.current?.requestFullscreen && document.fullscreenEnabled) await appRef.current.requestFullscreen()
      else setExpanded(true)
    } catch { setExpanded(true) }
  }
  useEffect(() => {
    const change = () => setExpanded(document.fullscreenElement === appRef.current)
    const escape = event => { if (event.key === 'Escape') setExpanded(false) }
    document.addEventListener('fullscreenchange', change)
    window.addEventListener('keydown', escape)
    return () => { document.removeEventListener('fullscreenchange', change); window.removeEventListener('keydown', escape) }
  }, [])
  function movePreview(event) {
    const drag = dragRef.current
    if (!drag || !stageElement) return
    const bounds = stageElement.getBoundingClientRect()
    const panel = event.currentTarget.closest('.local-participant').getBoundingClientRect()
    setPip({ x: Math.max(0, Math.min(100 - panel.width / bounds.width * 100, drag.x + (event.clientX - drag.clientX) / bounds.width * 100)),
      y: Math.max(0, Math.min(100 - panel.height / bounds.height * 100, drag.y + (event.clientY - drag.clientY) / bounds.height * 100)) })
  }

  const cameraTrack = outgoingCameraStream?.getVideoTracks()[0] || null
  const screenTrack = screenStream?.getVideoTracks()[0] || null

  useEffect(() => {
    return () => {
      sessionRef.current += 1
      clearTimeout(copyTimerRef.current)
      mixerRef.current?.close()
      mixerRef.current = null

      for (const stream of [
        audioRef.current,
        cameraRef.current,
        screenRef.current,
      ]) {
        stream?.getTracks().forEach((track) => {
          track.onended = null
          track.stop()
        })
      }
    }
  }, [])

  useEffect(() => {
    chatOpenRef.current = chatOpen

    if (chatOpen) {
      chatBottomRef.current?.scrollIntoView({ block: 'nearest' })
      chatInputRef.current?.focus()
    }
  }, [chatOpen])

  useEffect(() => {
    if (chatOpen) {
      chatBottomRef.current?.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
      })
    }
  }, [messages, chatOpen])

  useEffect(() => {
    if (!socket || !roomCode) return

    let active = true

    function receiveMessage(message) {
      if (
        !active ||
        message?.code !== roomCode ||
        typeof message.id !== 'string' ||
        typeof message.text !== 'string' ||
        typeof message.senderId !== 'string' ||
        !Number.isFinite(message.sentAt)
      ) {
        return
      }

      setMessages((previous) => {
        if (previous.some((item) => item.id === message.id)) {
          return previous
        }

        return [
          ...previous,
          { ...message, mine: message.senderId === socket.id },
        ].slice(-200)
      })

      if (message.senderId !== socket.id && !chatOpenRef.current) {
        setUnread((previous) => previous + 1)
      }
    }

    socket.on('room:message', receiveMessage)

    return () => {
      active = false
      socket.off('room:message', receiveMessage)
    }
  }, [socket, roomCode])

  const handleCallStatus = useCallback((nextStatus) => {
    setCallStatus(nextStatus)

    if (nextStatus === 'Call connected') {
      setConnectedAt((previous) => previous || Date.now())
    } else {
      setConnectedAt(null)
    }
  }, [])

  const handleRemoteMedia = useCallback((media) => {
    setRemoteSharing(Boolean(media.screen))
    if (media.screen) setFocus('auto')
  }, [])

  function stopStream(stream) {
    stream?.getTracks().forEach((track) => {
      track.onended = null
      track.stop()
    })
  }

  async function startAudio() {
    if (audioRef.current || isStarting) return

    setError('')
    setIsStarting(true)
    const session = sessionRef.current
    let context = null
    let capturedAudio = null

    try {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext
      if (!AudioContextClass) throw new Error('Audio mixing is not supported.')
      context = new AudioContextClass()
      await context.resume()
      capturedAudio = await navigator.mediaDevices.getUserMedia({
        audio: {
          ...(deviceSettings.microphone ? {deviceId:{exact:deviceSettings.microphone}} : {}),
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: autoMicGain,
        },
        video: false,
      })

      const stream = capturedAudio
      if (session !== sessionRef.current) {
        stopStream(stream)
        await context.close()
        return
      }

      const mixer = createCallMixer(context, stream, micVolume, shareVolume)
      mixerRef.current = mixer
      audioRef.current = stream
      setAudioStream(stream)
      setCallAudioStream(mixer.stream)
      const actualAutoGain = stream.getAudioTracks()[0].getSettings().autoGainControl
      if (typeof actualAutoGain === 'boolean') setAutoMicGain(actualAutoGain)
      else if (!navigator.mediaDevices.getSupportedConstraints().autoGainControl) setAutoMicGain(false)
      setIsMuted(false)
      setCallStatus(
        roomCode ? 'Preparing call...' : 'Local audio preview',
      )

      stream.getAudioTracks()[0].onended = () => {
        if (audioRef.current === stream) stopMedia()
      }
    } catch (err) {
      stopStream(capturedAudio)
      if (context && context.state !== 'closed') void context.close().catch(() => {})
      if (session !== sessionRef.current) return

      setError(
        err.name === 'NotAllowedError'
          ? 'Please allow access to your microphone.'
          : 'Could not start your microphone. Check your device and permissions.',
      )
    } finally {
      if (session === sessionRef.current) {
        setIsStarting(false)
      }
    }
  }

  function toggleMicrophone() {
    const track = audioRef.current?.getAudioTracks()[0]
    if (!track) return

    track.enabled = !track.enabled
    setIsMuted(!track.enabled)
  }

  function changeVolume(kind, value) {
    const volume = Number(value)
    const mixer = mixerRef.current
    const gain = kind === 'microphone' ? mixer?.micGain : mixer?.shareGain
    if (gain) gain.gain.setTargetAtTime(volume, mixer.context.currentTime, 0.02)
    if (kind === 'microphone') setMicVolume(volume)
    else setShareVolume(volume)
  }

  async function changeAutoMicGain(enabled) {
    const track = audioRef.current?.getAudioTracks()[0]
    if (!track || isGainLoading) return
    if (!navigator.mediaDevices.getSupportedConstraints().autoGainControl) {
      setError('Automatic microphone level is not supported in this browser. Use the microphone slider.')
      return
    }
    const session = sessionRef.current
    setIsGainLoading(true)
    try {
      await track.applyConstraints({ autoGainControl: { exact: enabled } })
      if (session === sessionRef.current) setAutoMicGain(enabled)
    } catch {
      if (session === sessionRef.current) setError('Could not change automatic microphone level. Use the microphone slider.')
    } finally {
      if (session === sessionRef.current) setIsGainLoading(false)
    }
  }

  function stopCamera() {
    const stream = cameraRef.current
    cameraRef.current = null
    stopStream(stream)
    setCameraStream(null)
  }

  async function toggleCamera() {
    if (isCameraLoading) return
    if (cameraRef.current) {
      stopCamera()
      return
    }

    if (!audioRef.current || isCameraLoading) return

    setError('')
    setIsCameraLoading(true)
    const session = sessionRef.current

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          ...(deviceSettings.camera ? {deviceId:{exact:deviceSettings.camera}} : {facingMode: {ideal:cameraFacing}}),
          width: { ideal: 1280, max: 1280 },
          height: { ideal: 720, max: 720 },
          frameRate: { ideal: 24, max: 30 },
        },
        audio: false,
      })

      if (session !== sessionRef.current || !audioRef.current) {
        stopStream(stream)
        return
      }

      cameraRef.current = stream

      stream.getVideoTracks()[0].onended = () => {
        if (cameraRef.current === stream) stopCamera()
      }

      setCameraStream(stream)
    } catch (err) {
      if (session !== sessionRef.current) return

      setError(
        err.name === 'NotAllowedError'
          ? 'Please allow access to your camera. Audio can continue without it.'
          : 'Could not start your camera. Audio can continue without it.',
      )
    } finally {
      if (session === sessionRef.current) {
        setIsCameraLoading(false)
      }
    }
  }

  async function switchCamera() {
    if (!cameraRef.current || isCameraLoading) return
    const session = sessionRef.current
    const previousFacing = cameraRef.current.getVideoTracks()[0].getSettings().facingMode || cameraFacing
    const nextFacing = previousFacing === 'environment' ? 'user' : 'environment'
    setIsCameraLoading(true)
    setError('')
    stopCamera()

    async function acquire(facing, exact) {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: exact ? { exact: facing } : { ideal: facing },
          width: { ideal: 1280, max: 1280 },
          height: { ideal: 720, max: 720 },
          frameRate: { ideal: 24, max: 30 },
        },
        audio: false,
      })
      if (session !== sessionRef.current || !audioRef.current) {
        stopStream(stream)
        return
      }
      cameraRef.current = stream
      stream.getVideoTracks()[0].onended = () => {
        if (cameraRef.current === stream) stopCamera()
      }
      setCameraFacing(stream.getVideoTracks()[0].getSettings().facingMode || facing)
      setCameraStream(stream)
    }

    try {
      await acquire(nextFacing, true)
    } catch {
      if (session !== sessionRef.current || !audioRef.current) return
      setError('Could not switch cameras. Restoring the previous camera.')
      try {
        await acquire(previousFacing, false)
      } catch {
        if (session === sessionRef.current) setError('Camera unavailable. Audio can continue; try turning the camera on again.')
      }
    } finally {
      if (session === sessionRef.current) setIsCameraLoading(false)
    }
  }

  function stopSharing() {
    const stream = screenRef.current
    screenRef.current = null
    mixerRef.current?.setScreen(null)
    stopStream(stream)
    setScreenStream(null)
    setShareAudioNote('')
  }

  async function startSharing() {
    if (!audioRef.current || screenRef.current || isShareLoading) {
      return
    }

    setError('')

    if (!navigator.mediaDevices?.getDisplayMedia) {
      setError('Screen sharing is not supported in this browser.')
      return
    }

    setIsShareLoading(true)
    const session = sessionRef.current
    let capturedStream = null

    try {
      capturedStream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          width: { ideal: 1920 },
          height: { ideal: 1080 },
          frameRate: { ideal: 30 },
        },
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        systemAudio: 'include',
        selfBrowserSurface: 'exclude',
      })

      if (session !== sessionRef.current || !audioRef.current) {
        stopStream(capturedStream)
        return
      }

      const track = capturedStream.getVideoTracks()[0]

      await track.applyConstraints({
        width: { max: 1920 },
        height: { max: 1080 },
        frameRate: { max: 30 },
      })

      if (
        session !== sessionRef.current ||
        !audioRef.current ||
        track.readyState !== 'live'
      ) {
        stopStream(capturedStream)
        return
      }

      screenRef.current = capturedStream
      mixerRef.current?.setScreen(capturedStream)
      const hasAudio = capturedStream.getAudioTracks().some((audioTrack) => audioTrack.readyState === 'live')
      setShareAudioNote(hasAudio
        ? 'Screen audio is shared. Its volume is separate from your microphone.'
        : 'No screen audio provided. Try sharing a browser tab and enable Share audio in the browser picker.')
      for (const audioTrack of capturedStream.getAudioTracks()) {
        audioTrack.onended = () => {
          if (screenRef.current === capturedStream) {
            mixerRef.current?.setScreen(capturedStream)
            setShareAudioNote('Screen audio ended. Video sharing continues.')
          }
        }
      }

      track.onended = () => {
        if (screenRef.current === capturedStream) stopSharing()
      }

      setScreenStream(capturedStream)
      setFocus('auto')
    } catch (err) {
      if (screenRef.current === capturedStream && capturedStream) stopSharing()
      else stopStream(capturedStream)
      if (session !== sessionRef.current) return

      setError(
        err.name === 'NotAllowedError'
          ? 'Screen sharing was cancelled or permission was denied.'
          : 'Could not share your screen. Please try again.',
      )
    } finally {
      if (session === sessionRef.current) {
        setIsShareLoading(false)
      }
    }
  }

  function stopMedia() {
    sessionRef.current += 1

    mixerRef.current?.close()
    mixerRef.current = null
    stopStream(screenRef.current)
    stopStream(cameraRef.current)
    stopStream(audioRef.current)

    screenRef.current = null
    cameraRef.current = null
    audioRef.current = null

    setAudioStream(null)
    setCallAudioStream(null)
    setShareAudioNote('')
    setIsGainLoading(false)
    setCameraStream(null)
    setScreenStream(null)

    setIsMuted(false)
    setIsStarting(false)
    setIsCameraLoading(false)
    setIsShareLoading(false)
    setConnectedAt(null)
    setRemoteSharing(false)
    setCallStatus('Ready when you are')
    setError('')
  }

  function endCall() {
    stopMedia()
    onLeaveRoom?.()
  }

  function toggleChat() {
    setChatOpen((previous) => !previous)
    setUnread(0)
  }

  async function copyRoomCode() {
    if (!roomCode) return

    try {
      await navigator.clipboard.writeText(roomCode)
      setCopied(true)

      clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => setCopied(false), 2000)
    } catch {
      setError('Could not copy the code. You can select it and copy it manually.')
    }
  }

  function sendChat(event) {
    event.preventDefault()

    const text = draft.trim()

    if (
      !text ||
      !socket?.connected ||
      !roomCode ||
      chatBusyRef.current
    ) {
      return
    }

    chatBusyRef.current = true
    setIsSending(true)
    setChatError('')

    const connectionId = socket.id
    const clientId = globalThis.crypto.randomUUID()

    socket.timeout(5000).emit(
      'room:chat',
      { code: roomCode, text, clientId },
      (err, response) => {
        chatBusyRef.current = false

        if (!socket.connected || socket.id !== connectionId) return

        setIsSending(false)

        if (err || !response?.ok) {
          setChatError(
            response?.error ||
              'Message not confirmed. Please try again.',
          )
          return
        }

        setDraft((previous) => (
          previous.trim() === text ? '' : previous
        ))
      },
    )
  }

  return (
    <main ref={appRef} className={`app call-app cinema-call ${expanded ? 'is-expanded' : ''} ${chatOpen ? 'chat-is-open' : ''}`}>
      <header className="call-header">
        <div className="brand-lockup">
          <span className="brand-mark" aria-hidden="true">O</span>
          <div>
            <h1>OurCall</h1>
            <p>A little closer, wherever we are.</p>
          </div>
        </div>

        <div className="call-header-meta">
          <button type="button" className="call-expand-button" onClick={fullscreenCall}>{expanded ? 'Exit full screen' : 'Full screen call'}</button>
          {roomCode && (
            <button
              type="button"
              className="room-code-chip"
              onClick={copyRoomCode}
              title="Copy room code"
            >
              <Icon name="copy" size={16} />
              <span>{copied ? 'Copied!' : roomCode}</span>
            </button>
          )}

          <span
            className={`call-state-chip ${connectedAt ? 'is-connected' : ''}`}
            role="status"
          >
            <span className="status-dot" />
            {callStatus}
          </span>

          {connectedAt && <CallTimer startedAt={connectedAt} />}
        </div>
      </header>

      {!isActive && <DeviceCheck value={deviceSettings} onChange={changeDevices}/>}
      <WatchTogether socket={socket} roomCode={roomCode} stage={stageElement}
        focus={chosenFocus} onFocus={setFocus} onActive={setWatchActive}
        panel={toolPanel} onPanel={setToolPanel} />
      <details className="view-options"><summary>{t("Layout & main view")}</summary><div className="call-view-picker" aria-label="Main view">
        <span>Main view:</span>
        <button onClick={() => setFocus('auto')} aria-pressed={focus === 'auto'}>{t("Auto")}</button>
        {available.peer && <button onClick={() => setFocus('peer')} aria-pressed={chosenFocus === 'peer'}>{t("Their camera")}</button>}
        <button onClick={() => setFocus('self')} aria-pressed={chosenFocus === 'self'}>{t("My camera")}</button>
        {isSharing && <button onClick={() => setFocus('local-screen')} aria-pressed={chosenFocus === 'local-screen'}>{t("My screen")}</button>}
        {remoteSharing && <button onClick={() => setFocus('remote-screen')} aria-pressed={chosenFocus === 'remote-screen'}>{t("Their screen")}</button>}
        {watchActive && <button onClick={() => setFocus('watch')} aria-pressed={chosenFocus === 'watch'}>{t("Watch together")}</button>}
      </div></details>
      {isActive && roomCode && <p className="connection-health" data-level={connectionHealth?.level || 'unknown'} role="status">
        Connection: {connectionHealth ? ({good:'Good',fair:'Fair',poor:'Weak',unknown:'Measuring'})[connectionHealth.level] : 'Waiting'}
        {connectionHealth?.rtt != null && ` · ${Math.round(connectionHealth.rtt)} ms RTT`}
        {connectionHealth?.loss != null && ` · ${(connectionHealth.loss*100).toFixed(1)}% packet loss`}
        {connectionHealth?.sending != null && ` · Sending ${Math.round(connectionHealth.sending)} kbps`}
        {connectionHealth?.receiving != null && ` · Receiving ${Math.round(connectionHealth.receiving)} kbps`}
        {connectionHealth?.automatic && ` · outgoing Auto: ${connectionHealth.automatic === 'auto' ? 'browser-managed' : connectionHealth.automatic}`}
      </p>}
      {isCameraOn && blurEnabled && <p className="blur-note" role={blur.error ? 'alert' : 'status'}>{blur.error || (blur.loading ? 'Loading background blur… outgoing camera paused until ready.' : 'Background blur on · processed on this device')}</p>}
      {isActive && roomCode && <nav className="room-layout-toolbar" aria-label="Room layout">
        <button type="button" aria-pressed={roomLayout === 'focus'} onClick={() => setRoomLayout('focus')}>Large main view</button>
        <button type="button" aria-pressed={roomLayout === 'duo'} onClick={() => setRoomLayout('duo')} disabled={isSharing || remoteSharing || watchActive}>Two large cameras</button>
        <span>{isSharing || remoteSharing || watchActive ? 'Shared content stays in the main view.' : 'Choose the room layout that suits you.'}</span>
      </nav>}
      <div className="call-workspace">
        <section
          className={[
            'call-stage',
            roomLayout === 'duo' && isActive && roomCode && !isSharing && !remoteSharing && !watchActive ? 'room-duo' : '',
            `focus-${chosenFocus}`,
            isSharing ? 'has-local-screen' : '',
            remoteSharing ? 'has-remote-screen' : '',
            isActive && roomCode ? 'has-peer' : '',
          ].filter(Boolean).join(' ')}
          ref={setStageElement}
          aria-label="Call video area"
        >
          <section className="local-participant camera-panel" style={chosenFocus !== 'self' ? { left: `clamp(0px, ${pip.x}%, calc(100% - var(--preview-width)))`, top: `clamp(0px, ${pip.y}%, calc(100% - var(--preview-height)))` } : undefined}>
            {chosenFocus !== 'self' && <button type="button" className="preview-drag" aria-label="Move your preview. Drag or use arrow keys." title="Drag to move your preview"
              onPointerDown={event => { dragRef.current = { ...pip, clientX: event.clientX, clientY: event.clientY }; event.currentTarget.setPointerCapture(event.pointerId) }}
              onPointerMove={movePreview} onPointerUp={() => { dragRef.current = null }} onPointerCancel={() => { dragRef.current = null }}
              onKeyDown={event => { const moves = { ArrowLeft: [-3, 0], ArrowRight: [3, 0], ArrowUp: [0, -3], ArrowDown: [0, 3] }; const move = moves[event.key]; if (move && stageElement) { event.preventDefault(); const box = stageElement.getBoundingClientRect(); const panel = event.currentTarget.closest('.local-participant').getBoundingClientRect(); setPip(previous => ({ x: Math.max(0, Math.min(100 - panel.width / box.width * 100, previous.x + move[0])), y: Math.max(0, Math.min(100 - panel.height / box.height * 100, previous.y + move[1])) })) } }}>Move preview ⋮⋮</button>}
            <button className="view-focus-button" type="button" onClick={() => setFocus('self')} aria-pressed={chosenFocus === 'self'}>Make main</button>
            <div className="media-frame camera-frame" onClick={() => setFocus('self')}>
              <LocalVideo stream={outgoingCameraStream} isCamera mirrored={cameraFacing !== 'environment'} />

              {(!isCameraOn || (blurEnabled && !blur.stream)) && (
                <div className="preview-placeholder">
                  <div className="avatar self-avatar" aria-hidden="true">
                    Y
                  </div>
                  <h2>{isCameraOn && blurEnabled ? 'Camera paused for blur' : isActive ? 'You’re here' : 'Ready when you are'}</h2>
                  <p>
                    {isCameraOn && blurEnabled ? 'Audio can continue while the background effect loads.' : isActive
                      ? 'Camera off. Still connected.'
                      : 'Start with audio. Turn on your camera whenever you like.'}
                  </p>
                </div>
              )}

              <div className="participant-caption">
                <span>You <small>· This device</small></span>
                {isActive && (
                  <span className={isMuted ? 'participant-muted' : ''}>
                    <Icon name="microphone" size={16} />
                    {isMuted && <span className="sr-only">Muted</span>}
                  </span>
                )}
              </div>
            </div>
          </section>

          {isSharing && (
            <section className="local-presentation screen-panel">
              <button className="view-focus-button" onClick={() => setFocus('local-screen')}>Make main</button>
              <div className="presentation-heading">
                <span className="presentation-title">
                  <Icon name="screen" size={17} />
                  Your screen
                </span>
                <span className="live-badge">LIVE</span>
              </div>

              <div className="media-frame screen-frame">
                <LocalVideo stream={screenStream} />
              </div>
            </section>
          )}

          {isActive && callAudioStream && roomCode ? (
            <AudioCall
              toolsHost={toolsHost}
              socket={socket}
              roomCode={roomCode}
              stream={callAudioStream}
              cameraTrack={cameraTrack}
              screenTrack={screenTrack}
              onStatusChange={handleCallStatus}
              onHealthChange={setConnectionHealth}
              onRemoteMediaChange={handleRemoteMedia}
              onFocus={setFocus}
            />
          ) : (
            <div className="stage-welcome">
              <span className="eyebrow">YOUR SPACE TO CONNECT</span>
              <h2>Good conversations<br />start here.</h2>
              <p>
                {roomCode
                  ? 'Your room is ready. Start audio to join the call.'
                  : 'Create or join a room above, or try your microphone here.'}
              </p>
              <span className="welcome-note">
                Your camera starts off.
              </span>
            </div>
          )}
        </section>

        {chatOpen && (
          <aside className="call-chat" aria-label="Room chat">
            <header className="chat-header">
              <div>
                <h2>Call chat</h2>
                <p>A little conversation on the side.</p>
              </div>
              <button
                type="button"
                className="icon-button"
                onClick={toggleChat}
                aria-label="Close chat"
              >
                <Icon name="close" size={20} />
              </button>
            </header>

            <div
              className="chat-messages"
              role="log"
              aria-live="polite"
              aria-relevant="additions"
            >
              {messages.length === 0 && (
                <div className="chat-empty">
                  <span className="chat-empty-icon">
                    <Icon name="chat" size={30} />
                  </span>
                  <h3>Say something nice.</h3>
                  <p>Messages stay here while you’re in this room.</p>
                </div>
              )}

              {messages.map((message) => (
                <div
                  key={message.id}
                  className={`chat-message ${message.mine ? 'is-mine' : ''}`}
                >
                  <div className="chat-message-meta">
                    <span>{message.mine ? 'You' : 'Other person'}</span>
                    <time dateTime={new Date(message.sentAt).toISOString()}>
                      {new Date(message.sentAt).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </time>
                  </div>
                  <p className="chat-bubble">{message.text}</p>
                </div>
              ))}

              <div ref={chatBottomRef} />
            </div>

            <form className="chat-composer" onSubmit={sendChat}>
              <label className="sr-only" htmlFor="call-chat-message">
                Message
              </label>

              <div className="chat-input-row">
                <input
                  ref={chatInputRef}
                  id="call-chat-message"
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  placeholder={t("Write a message…")}
                  maxLength={1000}
                  autoComplete="off"
                  disabled={isSending || !roomCode}
                />
                <button
                  type="submit"
                  className="chat-send"
                  aria-label={t("Send message")}
                  disabled={isSending || !draft.trim() || !roomCode}
                >
                  <Icon name="send" size={19} />
                </button>
              </div>

              {chatError && (
                <p className="chat-error" role="alert">{chatError}</p>
              )}

              <p className="chat-footer-note">
                Room chat · No saved history
              </p>
            </form>
          </aside>
        )}
      </div>

      <div className="room-tools-host" ref={setToolsHost} />

      {error && (
        <div className="call-alert" role="alert">
          <p>{error}</p>
          <button
            type="button"
            className="icon-button"
            onClick={() => setError('')}
            aria-label="Dismiss message"
          >
            <Icon name="close" size={18} />
          </button>
        </div>
      )}

      {isActive && (
        <details className="call-audio-settings" aria-label="Outgoing audio settings"><summary>Audio levels and settings</summary>
          <label>
            <span>Microphone volume: {Math.round(micVolume * 100)}%</span>
            <input type="range" min="0" max="1.5" step="0.05" value={micVolume}
              onChange={(event) => changeVolume('microphone', event.target.value)} />
          </label>
          <label className="auto-mic-control">
            <input type="checkbox" checked={autoMicGain} disabled={isGainLoading}
              onChange={(event) => { void changeAutoMicGain(event.target.checked) }} />
            Automatic microphone level
          </label>
          <label>
            <span>Screen audio volume: {Math.round(shareVolume * 100)}%</span>
            <input type="range" min="0" max="1" step="0.05" value={shareVolume}
              onChange={(event) => changeVolume('screen', event.target.value)} />
          </label>
          {shareAudioNote && <p className="share-audio-note" role="status">{shareAudioNote}</p>}
        </details>
      )}

      <footer className="call-dock">
        <div className="dock-info">
          <span className="dock-title">
            {isActive ? 'Make yourself at home.' : 'Come as you are.'}
          </span>
          {isActive ? (
            <MicrophoneMeter stream={audioStream} muted={isMuted} />
          ) : (
            <span className="dock-subtitle">Audio first. Camera optional.</span>
          )}
        </div>

        <div className="call-controls">
          {!isActive ? (
            <button
              type="button"
              className="start-call-button"
              onClick={startAudio}
              disabled={isStarting}
            >
              <Icon name="microphone" size={20} />
              {isStarting ? 'Starting…' : 'Start audio'}
            </button>
          ) : (
            <>
              <ControlButton
                icon="microphone"
                label={isMuted ? 'Unmute' : 'Mute'}
                onClick={toggleMicrophone}
                active={!isMuted}
                crossed={isMuted}
              />
              <ControlButton
                icon="camera"
                label={
                  isCameraLoading
                    ? 'Starting…'
                    : isCameraOn ? 'Camera off' : 'Camera on'
                }
                onClick={toggleCamera}
                disabled={isCameraLoading}
                active={isCameraOn}
                crossed={!isCameraOn}
              />
              {isCameraOn && (
                <button type="button" className="camera-switch-button" onClick={switchCamera} disabled={isCameraLoading}>
                  Switch camera
                </button>
              )}
              {isCameraOn && (
                <button type="button" className="blur-control" aria-pressed={blurEnabled} onClick={() => setBlurEnabled(previous => !previous)}>{blurEnabled ? 'Disable blur' : 'Blur background'}</button>
              )}
              <ControlButton
                icon="screen"
                label={
                  isShareLoading
                    ? 'Choosing…'
                    : isSharing ? 'Stop sharing' : 'Share screen'
                }
                onClick={isSharing ? stopSharing : startSharing}
                disabled={isShareLoading}
                active={isSharing}
              />
            </>
          )}

          <ControlButton
            icon="chat"
            label={t("Chat")}
            onClick={toggleChat}
            disabled={!roomCode}
            active={chatOpen}
            expanded={chatOpen}
            badge={unread}
          />

          {isActive && (
            <>
              <span className="control-divider" aria-hidden="true" />
              <ControlButton
                icon="hangup"
                label={t("End call")}
                onClick={endCall}
                danger
              />
            </>
          )}
        </div>

        <div className="dock-room">
          <span className="dock-room-dot" />
          {roomCode ? 'Private room' : 'Local preview'}
        </div>
      </footer>
    </main>
  )
}

export default App