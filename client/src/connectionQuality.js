const finite = value => Number.isFinite(value) && value >= 0 ? value : null
export function connectionSample(report, previous = new Map()) {
  const rows = [...report.values()]
  const transport = rows.find(row => row.type === 'transport' && row.selectedCandidatePairId)
  const pair = transport ? report.get(transport.selectedCandidatePairId) : rows.find(row => row.type === 'candidate-pair' && row.state === 'succeeded' && row.nominated)
  let lost = 0, total = 0, jitter = 0, outgoingLoss = null, remoteRtt = null
  const next = new Map()
  for (const row of rows) {
    if (row.type === 'remote-inbound-rtp') {
      const fraction = finite(row.fractionLost), roundTrip = finite(row.roundTripTime)
      if (fraction !== null && fraction <= 1) outgoingLoss = Math.max(outgoingLoss ?? 0, fraction)
      if (roundTrip !== null) remoteRtt = Math.max(remoteRtt ?? 0, roundTrip * 1000)
      continue
    }
    if (row.type !== 'inbound-rtp' || row.isRemote || finite(row.packetsReceived) === null) continue
    const before = previous.get(row.id)
    const received = row.packetsReceived, missing = Math.max(0, row.packetsLost || 0)
    next.set(row.id, {received, missing})
    if (before && received >= before.received && missing >= before.missing) {
      const deltaLost = missing - before.missing
      lost += deltaLost; total += received - before.received + deltaLost
    }
    jitter = Math.max(jitter, finite(row.jitter) ?? 0)
  }
  const rtt = finite(pair?.currentRoundTripTime) !== null ? pair.currentRoundTripTime * 1000 : remoteRtt
  const estimate = finite(pair?.availableOutgoingBitrate)
  const bitrate = estimate > 0 ? estimate : null
  const incomingLoss = total > 0 ? lost / total : null
  const loss = incomingLoss === null ? outgoingLoss : Math.max(incomingLoss, outgoingLoss ?? 0)
  const measured = rtt !== null || loss !== null
  const level = !measured ? 'unknown' : (rtt > 600 || loss > 0.08 || jitter > 0.1) ? 'poor' : (rtt > 250 || loss > 0.03 || jitter > 0.04) ? 'fair' : 'good'
  return {rtt, bitrate, loss, incomingLoss, outgoingLoss, jitter, level, next}
}
export function adaptiveLevel(sample) {
  // A BWE estimate reflects current congestion control, not a speed test.
  // Feeding it back into maxBitrate can prevent the browser probing upwards.
  if (sample.outgoingLoss > 0.08) return 'low'
  if (sample.outgoingLoss > 0.03) return 'medium'
  return 'auto'
}
export function receiveLevel(sample) {
  if (sample.incomingLoss > 0.08 || sample.jitter > 0.1) return 'low'
  if (sample.incomingLoss > 0.03 || sample.jitter > 0.04) return 'medium'
  return 'auto'
}
export function advanceAdaptive(state, candidate) {
  const levels = ['low', 'medium', 'high', 'auto']
  if (!levels.includes(candidate)) return state
  if (candidate === state.level) return {...state, candidate, count:0}
  const count = candidate === state.candidate ? state.count + 1 : 1
  const degrading = levels.indexOf(candidate) < levels.indexOf(state.level)
  return count >= (degrading ? 1 : 5) ? {level:candidate, candidate, count:0} : {...state, candidate, count}
}
export function qualityCeiling(...levels) {
  const order = ['low', 'medium', 'high', 'auto']
  return order[Math.min(...levels.map(level => order.includes(level) ? order.indexOf(level) : 3))]
}
export function videoBudget() {
  // Native WebRTC congestion control shares the available transport capacity.
  // Do not turn its estimate into an application cap (formerly min 48 kbps).
  return {}
}
