export async function applyVideoQuality(sender, quality, kind, budget, mode = 'text') {
  if (!sender?.track || sender.track.readyState !== 'live') return 'waiting'
  const parameters = sender.getParameters()
  if (!parameters.encodings?.length) return 'unsupported'
  const text = kind === 'screen' && mode === 'text'
  try { sender.track.contentHint = kind === 'screen' ? (text ? 'text' : 'motion') : 'motion' } catch { /* Optional browser hint. */ }
  const levels = text
    ? {low:[720,600000,3], medium:[1080,1500000,8], high:[1080,3000000,12]}
    : kind === 'screen'
      ? {low:[360,600000,10], medium:[720,1500000,20], high:[1080,4000000,30]}
      : {low:[240,350000,12], medium:[540,900000,20], high:[720,2000000,30]}
  const preset = levels[quality]
  if (quality !== 'auto' && !preset) return 'unsupported'
  parameters.degradationPreference = text ? 'maintain-resolution' : 'balanced'
  const height = sender.track.getSettings().height || 720
  for (const encoding of parameters.encodings) {
    if (preset) {
      encoding.maxBitrate = preset[1]; encoding.maxFramerate = preset[2]
      encoding.scaleResolutionDownBy = Math.max(1,height/preset[0])
    } else {
      delete encoding.maxBitrate; delete encoding.maxFramerate; encoding.scaleResolutionDownBy = 1
    }
    if (Number.isFinite(budget)) encoding.maxBitrate = Math.round(Math.min(encoding.maxBitrate ?? Infinity,budget))
  }
  try { await sender.setParameters(parameters) }
  catch {
    // Older engines may reject the optional degradation preference.
    const fallback = sender.getParameters()
    fallback.encodings = parameters.encodings
    await sender.setParameters(fallback)
  }
  return 'applied'
}

export function receivedVideoSample(report, previous) {
  let stat
  report.forEach(item => { if (item.type === 'inbound-rtp' && (item.kind === 'video' || item.mediaType === 'video') && !item.isRemote) stat = item })
  if (!stat) return {previous:null,label:'Statistics unavailable'}
  const elapsed = previous?.id === stat.id ? (stat.timestamp - previous.timestamp)/1000 : 0
  const valid = elapsed > 0 && stat.bytesReceived >= previous.bytesReceived
  const bitrate = valid ? (stat.bytesReceived-previous.bytesReceived)*8/elapsed/1000 : null
  const fps = Number.isFinite(stat.framesPerSecond) ? stat.framesPerSecond : valid && stat.framesDecoded >= previous.framesDecoded ? (stat.framesDecoded-previous.framesDecoded)/elapsed : null
  const size = stat.frameWidth && stat.frameHeight ? `${stat.frameWidth} × ${stat.frameHeight}` : 'Resolution unavailable'
  return {previous:{id:stat.id,timestamp:stat.timestamp,bytesReceived:stat.bytesReceived,framesDecoded:stat.framesDecoded},label:`${size} · ${fps === null ? 'FPS unavailable' : Math.round(fps)+' FPS'} · ${bitrate === null ? 'Measuring bitrate…' : Math.round(bitrate)+' kbps'}`}
}
