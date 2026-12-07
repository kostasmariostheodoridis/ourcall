export function captureError(error, kind, secure = true) {
  if (!secure) return 'Open OurCall using HTTPS to enable microphone and camera access.'
  const device = kind === 'audio' ? 'microphone' : 'camera'
  switch (error?.name) {
    case 'NotAllowedError': return `Allow ${device} access in this website’s browser settings, then try again. On iPhone, also check the browser’s permissions in Settings.`
    case 'NotFoundError': return `No ${device} was found. Connect a device or choose another one.`
    case 'NotReadableError': return `The ${device} could not start. Close other apps using it and try again.`
    case 'OverconstrainedError': return `The selected ${device} is unavailable. Choose Default device and retry.`
    case 'AbortError': return `The ${device} test was interrupted. Try again.`
    default: return error?.message || `Could not test your ${device}.`
  }
}

export function trafficSample(report, previous = new Map()) {
  const next = new Map(), totals = {sending:0,receiving:0}, measured = {sending:false,receiving:false}
  for (const row of report.values()) {
    const direction = row.type === 'outbound-rtp' ? 'sending' : row.type === 'inbound-rtp' && !row.isRemote ? 'receiving' : null
    if (!direction) continue
    const bytes = direction === 'sending' ? row.bytesSent : row.bytesReceived
    if (!Number.isFinite(bytes) || !Number.isFinite(row.timestamp)) continue
    next.set(row.id,{bytes,timestamp:row.timestamp})
    const before = previous.get(row.id), elapsed = before ? (row.timestamp-before.timestamp)/1000 : 0
    if (elapsed <= 0 || bytes < before.bytes) continue
    measured[direction] = true; totals[direction] += (bytes-before.bytes)*8/elapsed/1000
  }
  return {next,sending:measured.sending ? totals.sending : null,receiving:measured.receiving ? totals.receiving : null}
}


export function routeSample(report) {
  const rows = [...report.values()]
  const transport = rows.find(row => row.type === 'transport' && row.selectedCandidatePairId)
  const pair = transport ? report.get(transport.selectedCandidatePairId) : rows.find(row => row.type === 'candidate-pair' && row.state === 'succeeded' && row.nominated)
  if (!pair) return {path:'unavailable', protocol:'unavailable', relayProtocol:'unavailable'}
  const local = report.get(pair.localCandidateId), remote = report.get(pair.remoteCandidateId)
  const relayed = local?.candidateType === 'relay' || remote?.candidateType === 'relay'
  const allowed = ['udp','tcp','tls']
  return {path: !local || !remote ? 'unavailable' : relayed ? 'TURN relay' : 'Direct',
    protocol:allowed.includes(local?.protocol) ? local.protocol : 'unavailable',
    relayProtocol:relayed && allowed.includes(local?.relayProtocol) ? local.relayProtocol : 'unavailable'}
}

export function mediaSample(report, previous = new Map()) {
  const next = new Map(), streams = []
  for (const row of report.values()) {
    const direction = row.type === 'outbound-rtp' ? 'sending' : row.type === 'inbound-rtp' && !row.isRemote ? 'receiving' : null
    if (!direction) continue
    const kind = row.kind || row.mediaType
    if (!['audio','video'].includes(kind)) continue
    const bytes = direction === 'sending' ? row.bytesSent : row.bytesReceived
    const frames = direction === 'sending' ? row.framesEncoded : row.framesDecoded
    const before = previous.get(row.id)
    const elapsed = before ? (row.timestamp-before.timestamp)/1000 : 0
    const rate = elapsed > 0 && Number.isFinite(bytes) && bytes >= before.bytes ? (bytes-before.bytes)*8/elapsed/1000 : null
    const fps = Number.isFinite(row.framesPerSecond) ? row.framesPerSecond : elapsed > 0 && Number.isFinite(frames) && frames >= before.frames ? (frames-before.frames)/elapsed : null
    next.set(row.id,{bytes,frames,timestamp:row.timestamp})
    const codec = report.get(row.codecId)?.mimeType
    streams.push({direction,kind,mid:typeof row.mid === 'string' ? row.mid.slice(0,10) : null,
      width:Number.isFinite(row.frameWidth) ? row.frameWidth : null, height:Number.isFinite(row.frameHeight) ? row.frameHeight : null,
      fps, kbps:rate, codec:/^(audio|video)\/[a-z0-9.-]+$/i.test(codec || '') ? codec : null,
      limitation:['none','cpu','bandwidth','other'].includes(row.qualityLimitationReason) ? row.qualityLimitationReason : null})
  }
  return {next,streams}
}

export async function prioritizeAudio(sender) {
  if (sender?.track?.kind !== 'audio' || sender.track.readyState !== 'live') return 'unavailable'
  try {
    const parameters = sender.getParameters()
    if (!parameters.encodings?.length) return 'unsupported'
    for (const encoding of parameters.encodings) encoding.priority = 'high'
    await sender.setParameters(parameters)
    // Read back: browsers can accept and ignore optional properties.
    return sender.getParameters().encodings?.every(encoding => encoding.priority === 'high') ? 'applied' : 'browser-managed'
  } catch { return 'browser-managed' }
}

export function diagnosticSnapshot(health, pc, elapsed, tracks = {}) {
  const number = value => Number.isFinite(value) ? Math.round(value*100)/100 : null
  // Explicit whitelist: never export SDP, addresses, candidates, credentials or account IDs.
  return {elapsedSeconds:Math.round(elapsed), connectionState:pc.connectionState, iceState:pc.iceConnectionState,
    route:{path:health.route?.path || 'unavailable', protocol:health.route?.protocol || 'unavailable', relayProtocol:health.route?.relayProtocol || 'unavailable'},
    rttMs:number(health.rtt), incomingLoss:number(health.incomingLoss), outgoingLoss:number(health.outgoingLoss),
    jitterMs:number(health.jitter*1000), sendingKbps:number(health.sending), receivingKbps:number(health.receiving),
    audioPriority:health.audioPriority, automaticQuality:health.automatic,
    streams:(health.streams || []).map(row => ({direction:row.direction,kind:row.kind,
      source:tracks[row.mid] || row.kind,width:row.width,height:row.height,fps:number(row.fps),kbps:number(row.kbps),codec:row.codec,limitation:row.limitation}))}
}
