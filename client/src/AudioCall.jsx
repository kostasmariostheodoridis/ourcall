import {refreshVideoSenders} from './mediaRecovery.js'
import {createPortal} from 'react-dom'
import {trafficSample, routeSample, mediaSample, prioritizeAudio, diagnosticSnapshot} from './callDiagnostics.js'
import { applyVideoQuality, receivedVideoSample } from './videoQuality.js'
import { useEffect, useRef, useState } from 'react'
import { IceRecovery } from './iceRecovery.js'
import { connectionSample, adaptiveLevel, receiveLevel, advanceAdaptive, qualityCeiling, videoBudget } from './connectionQuality.js'
import './RoomFeatures.css'

const QUALITY_LEVELS = ['auto', 'low', 'medium', 'high']

const DEFAULT_ICE_SERVERS = [
  { urls: 'stun:stun.cloudflare.com:3478' },
]


function MediaIcon({ type }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {type === 'fullscreen' && (
        <path d="M8 3H3v5M16 3h5v5M21 16v5h-5M8 21H3v-5" />
      )}

      {type === 'screen' && (
        <>
          <rect x="3" y="4" width="18" height="13" rx="2" />
          <path d="M8 21h8M12 17v4" />
        </>
      )}

      {type === 'camera' && (
        <>
          <rect x="3" y="6" width="12" height="12" rx="3" />
          <path d="m15 10 6-3v10l-6-3" />
        </>
      )}
    </svg>
  )
}

function IncomingVideo({
  kind,
  videoRef,
  visible,
  quality,
  qualityNote,
  onQualityChange,
  onError,
  onFocus,
}) {
  const frameRef = useRef(null)
  const isScreen = kind === 'screen'
  const [pictureInPicture, setPictureInPicture] = useState(false)
  const supportsPip = !!document.pictureInPictureEnabled || typeof HTMLVideoElement.prototype.webkitSetPresentationMode === 'function'
  useEffect(() => {
    const video = videoRef.current
    const entered = () => setPictureInPicture(true), exited = () => setPictureInPicture(false)
    video?.addEventListener('enterpictureinpicture',entered); video?.addEventListener('leavepictureinpicture',exited)
    const safari = () => setPictureInPicture(video.webkitPresentationMode === 'picture-in-picture')
    video?.addEventListener('webkitpresentationmodechanged',safari)
    return () => { video?.removeEventListener('enterpictureinpicture',entered); video?.removeEventListener('leavepictureinpicture',exited); video?.removeEventListener('webkitpresentationmodechanged',safari); if (document.pictureInPictureElement === video) void document.exitPictureInPicture().catch(() => {}); if (video?.webkitPresentationMode === 'picture-in-picture') video.webkitSetPresentationMode?.('inline') }
  }, [videoRef])
  async function togglePip() {
    const video = videoRef.current
    if (!visible || !video || video.readyState < 1) return
    try {
      if (document.pictureInPictureElement === video) await document.exitPictureInPicture()
      else if (document.pictureInPictureEnabled && video.requestPictureInPicture) await video.requestPictureInPicture()
      else if (video.webkitSetPresentationMode && video.webkitSupportsPresentationMode?.('picture-in-picture')) video.webkitSetPresentationMode(video.webkitPresentationMode === 'picture-in-picture' ? 'inline' : 'picture-in-picture')
      else onError('Picture-in-picture is unavailable in this browser. Try Chrome or Safari on a supported device.')
    } catch { onError('Could not open picture-in-picture. Enable incoming playback and try again.') }
  }

  async function enterFullscreen() {
    const frame = frameRef.current
    const video = videoRef.current

    if (!visible || !frame || !video) return

    try {
      if (frame.requestFullscreen && document.fullscreenEnabled) {
        await frame.requestFullscreen()
      } else if (video.webkitEnterFullscreen) {
        video.webkitEnterFullscreen()
      } else {
        onError('Full screen is not available in this browser.')
      }
    } catch {
      onError(
        'Could not open full screen. Enable incoming playback and try again.',
      )
    }
  }

  return (
    <section
      className={isScreen ? 'screen-panel' : 'camera-panel'}
      hidden={isScreen && !visible}
      aria-label={
        isScreen ? 'The other person’s screen' : 'The other person'
      }
    >
      {isScreen && (
        <div className="presentation-title">
          <MediaIcon type="screen" />
          <span>Their screen</span>
          <span className="live-badge">Live</span>
        </div>
      )}

      <button type="button" className="view-focus-button" onClick={() => onFocus?.(isScreen ? 'remote-screen' : 'peer')}>Make main</button>
      <div
        onClick={() => onFocus?.(isScreen ? 'remote-screen' : 'peer')}
        ref={frameRef}
        className={`media-frame ${
          isScreen ? 'screen-frame' : 'camera-frame'
        }`}
      >
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          hidden={!visible}
          aria-label={
            isScreen ? 'Incoming screen share' : 'Incoming camera'
          }
        />

        {!visible && (
          <div className="preview-placeholder">
            <div className="avatar" aria-hidden="true">
              O
            </div>
            <h2>The other person</h2>
            <p>Their camera is off. Audio can stay on.</p>
          </div>
        )}

        <div className="participant-caption">
          <span>
            {isScreen ? 'Shared screen' : 'The other person'}
          </span>
          <small>
            {isScreen
              ? 'Live presentation'
              : visible
                ? 'Camera on'
                : 'Camera off'}
          </small>
          <MediaIcon type={isScreen ? 'screen' : 'camera'} />
        </div>
      </div>

      <div className="incoming-controls">
        <button
          type="button"
          className="fullscreen-button"
          onClick={enterFullscreen}
          disabled={!visible}
          aria-label={`Open their ${kind} in full screen`}
          title={`Open their ${kind} in full screen`}
        >
          <MediaIcon type="fullscreen" />
          <span>Full screen</span>
        </button>

        <button className="pip-button" type="button" disabled={!visible || !supportsPip} onClick={togglePip} aria-pressed={pictureInPicture}>{pictureInPicture ? 'Close floating video' : supportsPip ? 'Floating video' : 'PiP unavailable'}</button>
        <label className="quality-control">
          <span>Quality</span>
          <select
            value={quality}
            onChange={(event) => onQualityChange(event.target.value)}
            aria-label={`Incoming ${kind} quality`}
          >
            <option value="auto">Auto</option>
            <option value="low">Low</option>
            <option value="medium">Medium</option>
            <option value="high">High</option>
          </select>
        </label>
      </div>

      <p className="quality-note" role="status">
        {qualityNote}
      </p>
    </section>
  )
}

function AudioCall({
  socket,
  roomCode,
  stream,
  cameraTrack,
  screenTrack,
  onStatusChange,
  onHealthChange,
  onRemoteMediaChange,
  onFocus,
  toolsHost,
}) {
  const audioRef = useRef(null)
  const cameraRef = useRef(null)
  const screenRef = useRef(null)
  const sessionRef = useRef(null)

  const latestMediaRef = useRef({
    cameraTrack: null,
    screenTrack: null,
  })

  const incomingQualityRef = useRef({
    camera: 'auto',
    screen: 'auto',
  })

  const outgoingRef = useRef({ camera: 'auto', screen: 'text' })
  const [outgoing, setOutgoing] = useState({ camera: 'auto', screen: 'text' })
  const [received, setReceived] = useState({})
  const [actionNotice, setActionNotice] = useState('')
  const lastActionRef = useRef(0)
  useEffect(() => { outgoingRef.current = outgoing; void sessionRef.current?.updateOutgoingQuality?.() }, [outgoing])

  const [health, setHealth] = useState(null)
  const [recoveryNeeded, setRecoveryNeeded] = useState(false)
  const [status, setStatus] = useState('Preparing call...')

  const [remoteMedia, setRemoteMedia] = useState({
    camera: false,
    screen: false,
  })

  const [incomingQuality, setIncomingQuality] = useState({
    camera: 'auto',
    screen: 'auto',
  })

  const [qualityNotes, setQualityNotes] = useState({
    camera: 'Automatic quality',
    screen: 'Automatic quality',
  })

  const [needsPlayback, setNeedsPlayback] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => { onHealthChange?.(health) }, [health,onHealthChange])

  useEffect(() => {
    onStatusChange?.(status)
  }, [status, onStatusChange])

  useEffect(() => {
    onRemoteMediaChange?.(remoteMedia)
  }, [remoteMedia, onRemoteMediaChange])

  useEffect(() => {
    latestMediaRef.current = { cameraTrack, screenTrack }

    const current = sessionRef.current

    if (current) {
      void current.syncMedia(cameraTrack, screenTrack)
    }
  }, [cameraTrack, screenTrack])

  useEffect(() => {
    incomingQualityRef.current = incomingQuality
    sessionRef.current?.requestQuality()
  }, [incomingQuality])

  useEffect(() => {
    const audio = audioRef.current
    const camera = cameraRef.current
    const screen = screenRef.current

    let active = true

    function isCurrent(current) {
      return active && sessionRef.current === current
    }

    function closePeer() {
      const current = sessionRef.current
      sessionRef.current = null
      setRecoveryNeeded(false)

      if (current) {
        clearInterval(current.statsTimer)
        current.recovery?.close()
        current.pc.onicecandidate = null
        current.pc.ontrack = null
        current.pc.onconnectionstatechange = null
        current.pc.oniceconnectionstatechange = null

        current.channel.onopen = null
        current.channel.onmessage = null

        current.channel.close()
        current.pc.close()
      }

      for (const element of [audio, camera, screen]) {
        if (element) {
          element.pause()
          element.srcObject = null
        }
      }
    }

    function reportError(current) {
      if (!isCurrent(current)) return

      setError(
        'Could not update the call. Stop audio on both devices and try again.',
      )
    }

    function sendSignal(current, payload) {
      if (!isCurrent(current) || !socket.connected) return

      socket.emit('call:signal', {
        callId: current.callId,
        ...payload,
      })
    }

    function sendMessage(current, message) {
      if (
        !isCurrent(current) ||
        current.channel.readyState !== 'open'
      ) {
        return
      }

      current.channel.send(JSON.stringify(message))
    }

    async function makeOffer(current, restart = false) {
      try {
        await current.mediaQueue
        if (!isCurrent(current)) return

        if (restart && current.pc.signalingState === 'have-local-offer') {
          await current.pc.setLocalDescription({type:'rollback'})
          if (!isCurrent(current)) return
        }
        if (current.pc.signalingState !== 'stable') return
        const offer = await current.pc.createOffer(restart ? { iceRestart: true } : undefined)
        if (!isCurrent(current)) return

        await current.pc.setLocalDescription(offer)
        if (!isCurrent(current)) return

        sendSignal(current, {
          description: current.pc.localDescription.toJSON(),
        })
      } catch {
        reportError(current)
      }
    }

    function onBegin({ callId, initiator, iceServers }) {
      if (!active) return

      closePeer()

      setError('')
      setRecoveryNeeded(false)
      setRemoteMedia({ camera: false, screen: false })
      setNeedsPlayback(false)

      setQualityNotes({
        camera: 'Waiting for the connection...',
        screen: 'Waiting for the connection...',
      })

      setStatus('Connecting call...')
      setHealth(null)

      const connectionServers =
        Array.isArray(iceServers) && iceServers.length > 0
          ? iceServers
          : DEFAULT_ICE_SERVERS

      const pc = new RTCPeerConnection({
        iceServers: connectionServers,
        iceTransportPolicy:
          new URLSearchParams(window.location.search).get('turn-test') === '1'
            ? 'relay'
            : 'all',
      })

      const channel = pc.createDataChannel('media-state', {
        negotiated: true,
        id: 0,
      })

      const current = {
        callId,
        pc,
        channel,
        cameraSender: null,
        screenSender: null,
        sentMedia: { camera: false, screen: false },
        requestedQuality: { camera: 'auto', screen: 'auto' },
        candidates: [],
        signalQueue: Promise.resolve(),
        mediaQueue: Promise.resolve(),
        syncMedia: null,
        updateOutgoingQuality: null,
        requestQuality: null,
        autoQuality: {level:'auto',candidate:'auto',count:0},
        receiveQuality: {level:'auto',candidate:'auto',count:0},
        remoteNetworkQuality: 'auto', bitrate: null,
        statsPrevious: new Map(), statsBusy: false, statsTimer: null,
        startedAt:Date.now(), history:[], audioPriority:'Measuring…', lastRefresh:0,
      }

      sessionRef.current = current
      current.recovery = new IceRecovery({
        pc, initiate: socket.id === initiator,
        recover: async initiate => {
          if (!isCurrent(current) || !socket.connected) return
          if (initiate) {
            const servers = await new Promise((resolve, reject) => {
              socket.timeout(5000).emit('call:ice', {callId:current.callId}, (error, reply) => {
                if (error || !reply?.ok || !Array.isArray(reply.iceServers)) reject(new Error('Call unavailable.'))
                else resolve(reply.iceServers)
              })
            })
            if (!isCurrent(current)) return
            pc.setConfiguration({...pc.getConfiguration(), iceServers:servers})
            current.signalQueue = current.signalQueue.then(() => makeOffer(current, true))
            await current.signalQueue
          } else socket.emit('call:recover', { callId: current.callId })
        },
        notify: attempt => { if (isCurrent(current)) {
          setRecoveryNeeded(false)
          if (!current.recovery.isConnected()) setStatus(`Reconnecting call... (${attempt}/3)`)
        } },
        exhausted: () => { if (isCurrent(current) && !current.recovery.isConnected()) {
          setRecoveryNeeded(true)
          setStatus('Could not reconnect. Check your network and press Retry connection.')
        } },
        connected: () => { if (isCurrent(current)) { setRecoveryNeeded(false); setError('') } },
      })

      current.restoreVideo = () => {
        if (Date.now()-current.lastRefresh < 15000) return
        current.lastRefresh = Date.now()
        current.mediaQueue = current.mediaQueue.then(async () => {
          await refreshVideoSenders([['camera',current.cameraSender],['screen',current.screenSender]], kind => latestMediaRef.current[kind+'Track'], () => isCurrent(current))
          if (!isCurrent(current)) return
          await updateQuality()
          publishMedia()
        }).catch(() => reportError(current))
      }

      function publishMedia() {
        sendMessage(current, {
          type: 'media',
          ...current.sentMedia,
        })
      }

      async function updateQuality() {
        if (!isCurrent(current)) return

        const budgets = videoBudget(current.bitrate, current.sentMedia.camera, current.sentMedia.screen)
        for (const kind of ['camera', 'screen']) {
          if (!isCurrent(current)) return

          const sender =
            kind === 'camera'
              ? current.cameraSender
              : current.screenSender

          const quality = current.requestedQuality[kind]
          const effectiveQuality = qualityCeiling(kind === 'camera' ? qualityCeiling(quality, outgoingRef.current.camera) : quality, current.autoQuality.level, current.remoteNetworkQuality)
          let result = 'waiting'

          if (pc.connectionState === 'connected') {
            try {
              result = await applyVideoQuality(sender, effectiveQuality, kind, budgets[kind], outgoingRef.current.screen)
            } catch {
              result = 'unsupported'
            }
          }

          sendMessage(current, {
            type: 'quality-result',
            kind,
            quality,
            effectiveQuality,
            result,
          })
        }
      }

      current.updateOutgoingQuality = () => {
        current.mediaQueue = current.mediaQueue
          .then(updateQuality)
          .catch(() => reportError(current))

        return current.mediaQueue
      }

      current.requestQuality = () => {
        sendMessage(current, {
          type: 'quality-request',
          ...incomingQualityRef.current,
        })
      }

      current.syncMedia = (nextCameraTrack, nextScreenTrack) => {
        current.mediaQueue = current.mediaQueue
          .then(async () => {
            if (
              !isCurrent(current) ||
              !current.cameraSender ||
              !current.screenSender
            ) {
              return
            }

            const liveCamera =
              nextCameraTrack?.readyState === 'live'
                ? nextCameraTrack
                : null

            const liveScreen =
              nextScreenTrack?.readyState === 'live'
                ? nextScreenTrack
                : null

            await current.cameraSender.replaceTrack(liveCamera)
            if (!isCurrent(current)) return

            await current.screenSender.replaceTrack(liveScreen)
            if (!isCurrent(current)) return

            current.sentMedia = {
              camera: Boolean(liveCamera),
              screen: Boolean(liveScreen),
            }

            publishMedia()
            await updateQuality()
          })
          .catch(() => reportError(current))

        return current.mediaQueue
      }

      current.statsTimer = setInterval(async () => {
        if (!isCurrent(current) || pc.connectionState !== 'connected' || current.statsBusy) return
        current.statsBusy = true
        try {
          const report = new Map(await pc.getStats())
          // Some engines omit RTP rows in connection-wide stats. Merge scoped
          // reports by ID, never sum duplicate copies of the same stream.
          for (const endpoint of [...pc.getSenders(), ...pc.getReceivers()]) {
            try {
              const scoped = await endpoint.getStats()
              if (!isCurrent(current)) return
              scoped.forEach((row,id) => report.set(id,row))
            } catch { /* Keep the connection-wide statistics when unavailable. */ }
          }
          if (!isCurrent(current)) return
          const mediaSamples = {}
          current.videoPrevious ||= new Map()
          for (const [kind, element] of [['camera', camera], ['screen', screen]]) {
            const track = element?.srcObject?.getVideoTracks()[0]
            const receiver = pc.getReceivers().find(item => item.track === track)
            if (!receiver || !track || track.readyState !== 'live') continue
            let mediaReport
            try { mediaReport = await receiver.getStats() } catch { continue }
            if (!isCurrent(current)) return
            const result = receivedVideoSample(mediaReport, current.videoPrevious.get(kind))
            current.videoPrevious.set(kind, result.previous)
            mediaSamples[kind] = result.label
          }
          setReceived(mediaSamples)
          const sample = connectionSample(report,current.statsPrevious)
          current.statsPrevious = sample.next
          current.bitrate = sample.bitrate
          const next = advanceAdaptive(current.autoQuality,adaptiveLevel(sample,current.sentMedia.screen))
          const changed = next.level !== current.autoQuality.level
          current.autoQuality = next
          const traffic = trafficSample(report,current.trafficPrevious)
          current.trafficPrevious = traffic.next
          const media = mediaSample(report,current.mediaPrevious)
          current.mediaPrevious = media.next
          const health = {...sample,automatic:next.level,sending:traffic.sending,receiving:traffic.receiving,
            streams:media.streams,route:routeSample(report),audioPriority:current.audioPriority}
          const sources = Object.fromEntries(pc.getTransceivers().filter(t => t.mid !== null).map(t => [t.mid,
            t.sender === current.cameraSender ? 'camera' : t.sender === current.screenSender ? 'screen' : 'audio']))
          current.history.push(diagnosticSnapshot(health,pc,(Date.now()-current.startedAt)/1000,sources))
          if (current.history.length > 120) current.history.shift()
          setHealth(health)
          const receive = advanceAdaptive(current.receiveQuality, receiveLevel(sample))
          if (receive.level !== current.receiveQuality.level) sendMessage(current, {type:'network-quality', quality:receive.level})
          current.receiveQuality = receive
          // BWE is diagnostic only; do not repeatedly rewrite healthy senders.
          if (changed) void current.updateOutgoingQuality()
        } catch { if (isCurrent(current)) setHealth({level:'unknown',rtt:null,loss:null,automatic:'auto'}) }
        finally { current.statsBusy = false }
      },3000)

      channel.onopen = () => {
        if (!isCurrent(current)) return

        publishMedia()
        sendMessage(current, {type:'network-quality',quality:current.receiveQuality.level})
        current.requestQuality()
        void current.updateOutgoingQuality()
      }

      channel.onmessage = (event) => {
        if (!isCurrent(current)) return

        try {
          const data = JSON.parse(event.data)
          if (data?.type === 'refresh-video') current.restoreVideo()

          if (data?.type === 'network-quality' && QUALITY_LEVELS.includes(data.quality)) {
            current.remoteNetworkQuality = data.quality
            void current.updateOutgoingQuality()
          }

          if (
            data?.type === 'media' &&
            typeof data.camera === 'boolean' &&
            typeof data.screen === 'boolean'
          ) {
            setRemoteMedia({
              camera: data.camera,
              screen: data.screen,
            })
          }

          if (
            data?.type === 'quality-request' &&
            QUALITY_LEVELS.includes(data.camera) &&
            QUALITY_LEVELS.includes(data.screen)
          ) {
            current.requestedQuality = {
              camera: data.camera,
              screen: data.screen,
            }

            void current.updateOutgoingQuality()
          }

          if (
            data?.type === 'quality-result' &&
            ['camera', 'screen'].includes(data.kind) &&
            data.quality === incomingQualityRef.current[data.kind]
          ) {
            const messages = {
              waiting: 'Will apply when the video is available.',
              applied:
                data.quality === 'auto'
                  ? `Automatic quality${['low','medium','high'].includes(data.effectiveQuality) ? ' · ' + data.effectiveQuality : ''}`
                  : `Quality applied · ${data.effectiveQuality !== data.quality ? 'Reduced to protect audio on a weak network.' : 'Network limits still apply.'}`,
              unsupported:
                'The other browser could not apply this setting.',
            }

            if (Object.hasOwn(messages, data.result)) {
              setQualityNotes((previous) => ({
                ...previous,
                [data.kind]: messages[data.result],
              }))
            }
          }
        } catch {
          // Ignore invalid control messages.
        }
      }

      for (const track of stream.getAudioTracks()) {
        pc.addTrack(track, stream)
      }

      if (socket.id === initiator) {
        current.cameraSender = pc.addTransceiver('video', {
          direction: 'sendrecv',
        }).sender

        current.screenSender = pc.addTransceiver('video', {
          direction: 'sendrecv',
        }).sender

        const latest = latestMediaRef.current

        void current.syncMedia(
          latest.cameraTrack,
          latest.screenTrack,
        )
      }

      pc.onicecandidate = (event) => {
        if (event.candidate) {
          sendSignal(current, {
            candidate: event.candidate.toJSON(),
          })
        }
      }

      pc.ontrack = (event) => {
        if (!isCurrent(current)) return

        let element = null

        if (event.track.kind === 'audio') {
          element = audio
        } else if (event.track.kind === 'video') {
          const videoTransceivers = pc
            .getTransceivers()
            .filter((item) => item.receiver.track.kind === 'video')

          const index = videoTransceivers.indexOf(event.transceiver)

          element = index === 0 ? camera : index === 1 ? screen : null
        }

        if (!element) return

        element.srcObject = new MediaStream([event.track])

        element.play().catch(() => {
          if (isCurrent(current)) setNeedsPlayback(true)
        })
      }

      pc.onconnectionstatechange = () => {
        if (!isCurrent(current)) return

        const labels = {
          new: 'Preparing connection...',
          connecting: 'Connecting call...',
          connected: 'Call connected',
          disconnected: 'Network interrupted. Preparing to reconnect...',
          failed:
            'Connection interrupted. Reconnecting...',
          closed: 'Call stopped',
        }

        current.recovery.changed()
        const state = pc.connectionState === 'connected' && !current.recovery.isConnected() ? pc.iceConnectionState : pc.connectionState
        setStatus(labels[state] || 'Connecting call...')
        if (pc.connectionState !== 'connected') setHealth(null)

        if (current.recovery.isConnected()) {
          socket.emit('call:connected',{callId:current.callId})
          void Promise.all(pc.getSenders().filter(sender => sender.track?.kind === 'audio').map(prioritizeAudio)).then(results => { if (isCurrent(current)) current.audioPriority = results.includes('applied') ? 'applied' : 'browser-managed' })
          void current.updateOutgoingQuality()
        }
      }

      pc.oniceconnectionstatechange = pc.onconnectionstatechange
      current.recovery.changed()
      if (socket.id === initiator) {
        current.signalQueue = current.signalQueue.then(() => makeOffer(current))
      }
    }

    async function handleSignal(current, data) {
      if (!isCurrent(current)) return

      const pc = current.pc

      if (data.description) {
        if (data.description.type === 'offer' && current.recovery.initiate) return
        await pc.setRemoteDescription(data.description)
        if (!isCurrent(current)) return

        for (const candidate of current.candidates) {
          await pc.addIceCandidate(candidate)
          if (!isCurrent(current)) return
        }

        current.candidates = []

        if (data.description.type === 'offer') {
          const videoTransceivers = pc
            .getTransceivers()
            .filter((item) => item.receiver.track.kind === 'video')

          if (videoTransceivers.length !== 2) {
            throw new Error('Expected camera and screen transceivers')
          }

          for (const transceiver of videoTransceivers) {
            transceiver.direction = 'sendrecv'
          }

          current.cameraSender = videoTransceivers[0].sender
          current.screenSender = videoTransceivers[1].sender

          const latest = latestMediaRef.current

          await current.syncMedia(
            latest.cameraTrack,
            latest.screenTrack,
          )

          if (!isCurrent(current)) return

          const answer = await pc.createAnswer()
          if (!isCurrent(current)) return

          await pc.setLocalDescription(answer)
          if (!isCurrent(current)) return

          sendSignal(current, {
            description: pc.localDescription.toJSON(),
          })
        }
      } else if (data.candidate) {
        if (pc.remoteDescription) {
          await pc.addIceCandidate(data.candidate)
        } else {
          if (current.candidates.length < 128) current.candidates.push(data.candidate)
        }
      }
    }

    function onSignal(data) {
      const current = sessionRef.current

      if (!current || data?.callId !== current.callId) return

      current.signalQueue = current.signalQueue
        .then(() => handleSignal(current, data))
        .catch(() => reportError(current))
    }

    function onRecover(data) {
      const current = sessionRef.current
      if (data?.callId === current?.callId && current.recovery.initiate) current.recovery.wake(true)
    }
    function onNetworkReturn() { sessionRef.current?.recovery.networkChanged() }
    function onOffline() { const current = sessionRef.current; if (current) { current.recovery.pause(); setStatus('You are offline. Reconnecting when the network returns…') } }
    function onNetworkChange() {
      const current = sessionRef.current
      const nextType = connection?.type
      if (current && (current.pc.connectionState !== 'connected' || (networkType && nextType && nextType !== networkType))) current.recovery.networkChanged()
      networkType = nextType
    }
    function onVisible() { if (document.visibilityState === 'visible') sessionRef.current?.recovery.wake() }

    function onEnded({ callId }) {
      if (!active || sessionRef.current?.callId !== callId) return

      closePeer()

      setRemoteMedia({ camera: false, screen: false })
      setNeedsPlayback(false)
      setError('')

      setQualityNotes({
        camera: 'Waiting for the connection...',
        screen: 'Waiting for the connection...',
      })

      setHealth(null)
      setStatus('Waiting for the other person to start audio...')
    }

    function onDisconnect() {
      closePeer()

      if (active) {
        setRemoteMedia({ camera: false, screen: false })
        setNeedsPlayback(false)
        setStatus('Signaling disconnected. Rejoin the room when the server connection returns.')
        setHealth(null)
      }
    }

    socket.on('call:begin', onBegin)
    socket.on('call:signal', onSignal)
    socket.on('call:recover', onRecover)
    window.addEventListener('online', onNetworkReturn)
    window.addEventListener('offline', onOffline)
    const connection = navigator.connection || navigator.mozConnection || navigator.webkitConnection
    let networkType = connection?.type
    connection?.addEventListener?.('change', onNetworkChange)
    document.addEventListener('visibilitychange', onVisible)
    socket.on('call:ended', onEnded)
    socket.on('disconnect', onDisconnect)

    socket.timeout(5000).emit(
      'call:ready',
      { code: roomCode },
      (err, response) => {
        if (!active || !socket.connected) return

        if (err || !response?.ok) {
          socket.emit('call:stop', { code: roomCode })
          closePeer()

          setRemoteMedia({ camera: false, screen: false })
          setNeedsPlayback(false)
          setStatus('Call could not start.')
          setError(response?.error || 'Stop audio and try again.')
          return
        }

        if (!sessionRef.current) {
          setStatus('Waiting for the other person to start audio...')
        }
      },
    )

    return () => {
      active = false

      socket.off('call:begin', onBegin)
      socket.off('call:signal', onSignal)
      socket.off('call:recover', onRecover)
      window.removeEventListener('online', onNetworkReturn)
      window.removeEventListener('offline', onOffline)
      connection?.removeEventListener?.('change', onNetworkChange)
      document.removeEventListener('visibilitychange', onVisible)
      socket.off('call:ended', onEnded)
      socket.off('disconnect', onDisconnect)

      if (socket.connected) {
        socket.emit('call:stop', { code: roomCode })
      }

      closePeer()
    }
  }, [socket, roomCode, stream])

  function changeQuality(kind, value) {
    if (!QUALITY_LEVELS.includes(value)) return

    setIncomingQuality((previous) => ({
      ...previous,
      [kind]: value,
    }))

    setQualityNotes((previous) => ({
      ...previous,
      [kind]: 'Requesting quality change...',
    }))
  }

  async function enablePlayback() {
    const current = sessionRef.current

    try {
      const operations = []

      for (const element of [
        audioRef.current,
        cameraRef.current,
        screenRef.current,
      ]) {
        if (element?.srcObject) {
          operations.push(element.play())
        }
      }

      await Promise.all(operations)

      if (sessionRef.current !== current) return

      setNeedsPlayback(false)
      setError('')
    } catch {
      if (sessionRef.current !== current) return

      setError('Could not play incoming media. Please try again.')
    }
  }

  function restoreImage() {
    const current = sessionRef.current
    if (!current || Date.now()-lastActionRef.current < 15000) {
      setActionNotice('Please wait 15 seconds between recovery attempts.')
      return
    }
    lastActionRef.current = Date.now()
    for (const element of [cameraRef.current,screenRef.current]) {
      if (!element?.srcObject) continue
      const incoming = element.srcObject
      element.srcObject = null
      element.srcObject = incoming
      void element.play().catch(() => setNeedsPlayback(true))
    }
    if (current.channel.readyState === 'open') {
      current.channel.send(JSON.stringify({type:'refresh-video'}))
      setActionNotice('Requested a fresh video stream. Your microphone stays active.')
    } else {
      current.recovery.retry()
      setActionNotice('The media channel is unavailable. Retrying the connection.')
    }
  }

  function exportReport() {
    const current = sessionRef.current
    if (!current?.history.length) { setActionNotice('Wait a few seconds for call statistics.'); return }
    const blob = new Blob([JSON.stringify({version:1,app:'OurCall',samples:current.history},null,2)],{type:'application/json'})
    const url = URL.createObjectURL(blob), link = document.createElement('a')
    link.href = url; link.download = 'ourcall-call-report.json'
    document.body.append(link); link.click(); link.remove()
    globalThis.setTimeout(() => URL.revokeObjectURL(url),1000)
    setActionNotice('Report downloaded. It contains technical statistics, without IP addresses, credentials or call content.')
  }

  return (
    <section className="remote-call" aria-label="Incoming call">
      <audio ref={audioRef} autoPlay hidden />
      {toolsHost && createPortal(<details className="video-quality-settings"><summary>Call settings & diagnostics</summary>
        <label>My camera quality<select value={outgoing.camera} onChange={event => setOutgoing(value => ({...value, camera:event.target.value}))}>
          {QUALITY_LEVELS.map(level => <option key={level} value={level}>{level}</option>)}
        </select></label>
        <label>My screen sharing<select value={outgoing.screen} onChange={event => setOutgoing(value => ({...value, screen:event.target.value}))}>
          <option value="text">Text / presentation</option><option value="motion">Video / motion</option>
        </select></label>
        <p>Sending (audio + video): {health?.sending == null ? 'Measuring…' : Math.round(health.sending)+' kbps'} · packet loss: {health?.outgoingLoss == null ? 'unavailable' : (health.outgoingLoss*100).toFixed(1)+'%'}</p>
        <p>Receiving (audio + video): {health?.receiving == null ? 'Measuring…' : Math.round(health.receiving)+' kbps'} · packet loss: {health?.incomingLoss == null ? 'Measuring…' : (health.incomingLoss*100).toFixed(1)+'%'}</p>
        <p>Route: {health?.route?.path || 'Measuring…'} · media transport: {health?.route?.protocol || 'unavailable'} · local TURN transport: {health?.route?.relayProtocol || 'unavailable'}</p>
        <p>Audio priority: {health?.audioPriority || 'Measuring…'}. Browser congestion control remains active.</p>
        {(health?.streams || []).map((row,index) => <p key={index}>{row.direction} {row.kind}: {row.width && row.height ? `${row.width} × ${row.height} · ` : ''}{row.fps == null ? '' : `${Math.round(row.fps)} FPS · `}{row.kbps == null ? 'Measuring…' : `${Math.round(row.kbps)} kbps`}{row.codec ? ` · ${row.codec}` : ''}{row.limitation ? ` · encoder limit: ${row.limitation}` : ''}</p>)}
        <div className="preference-actions"><button type="button" onClick={restoreImage}>Restore incoming video</button><button type="button" onClick={() => { if (Date.now()-lastActionRef.current < 15000) { setActionNotice('Please wait 15 seconds between recovery attempts.'); return } lastActionRef.current=Date.now(); sessionRef.current?.recovery.retry(); setActionNotice('Retrying the connection. If the room was lost, rejoin it first.') }}>Retry connection</button><button type="button" onClick={exportReport}>Download call report</button></div>
        {actionNotice && <p role="status">{actionNotice}</p>}
        <p>Browser bandwidth estimate: {health?.bitrate == null ? 'unavailable' : Math.round(health.bitrate/1000)+' kbps'} · used for diagnostics only, not as a video bitrate cap.</p>
        <p>Bitrate is actual media traffic, not your internet speed. Missing browser statistics are shown as unavailable.</p>
        <p>Network limits still apply. For readable text, share one window and turn your phone sideways.</p>
        {remoteMedia.camera && <p>Receiving camera: {received.camera || 'Measuring…'}</p>}
        {remoteMedia.screen && <p>Receiving screen: {received.screen || 'Measuring…'}</p>}
      </details>, toolsHost)}

      <p className="media-status" role="status">
        {status}
      </p>

      <div
        className={`media-layout ${
          remoteMedia.screen ? 'with-screen' : ''
        }`}
      >
        <IncomingVideo
          kind="screen"
          videoRef={screenRef}
          visible={remoteMedia.screen}
          quality={incomingQuality.screen}
          qualityNote={qualityNotes.screen}
          onQualityChange={(value) => changeQuality('screen', value)}
          onFocus={onFocus}
          onError={setError}
        />

        <IncomingVideo
          kind="camera"
          videoRef={cameraRef}
          visible={remoteMedia.camera}
          quality={incomingQuality.camera}
          qualityNote={qualityNotes.camera}
          onQualityChange={(value) => changeQuality('camera', value)}
          onFocus={onFocus}
          onError={setError}
        />
      </div>

      {recoveryNeeded && <button type="button" onClick={() => sessionRef.current?.recovery.retry()}>
        Retry connection
      </button>}

      {needsPlayback && (
        <button type="button" onClick={enablePlayback}>
          Enable incoming audio and video
        </button>
      )}

      {error && (
        <p className="error-message" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}

export default AudioCall