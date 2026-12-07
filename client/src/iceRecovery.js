// Recovery never recreates a room or enables capture. Only one peer offers.
export class IceRecovery {
  constructor({ pc, initiate, recover, notify, exhausted, connected,
    isOnline = () => typeof navigator === 'undefined' || navigator.onLine !== false,
    setTimer = (...args) => globalThis.setTimeout(...args),
    clearTimer = (...args) => globalThis.clearTimeout(...args) }) {
    Object.assign(this, { pc, initiate, recover, notify, exhausted, connected, isOnline, setTimer, clearTimer })
    this.attempts = 0
    this.timer = null
    this.stableTimer = null
    this.busy = false
    this.closed = false
  }
  isConnected() {
    return this.pc.connectionState === 'connected' && !['failed','disconnected','closed'].includes(this.pc.iceConnectionState)
  }
  schedule(delay) {
    if (this.closed || this.timer !== null) return
    this.timer = this.setTimer(() => { this.timer = null; void this.tryAgain() }, delay)
  }
  changed() {
    if (this.closed) return
    this.clearTimer(this.timer); this.timer = null
    if (this.isConnected()) {
      if (this.stableTimer === null) this.stableTimer = this.setTimer(() => {
        this.stableTimer = null; this.attempts = 0
      }, 30000)
      this.connected()
      return
    }
    this.clearTimer(this.stableTimer); this.stableTimer = null
    if (this.pc.connectionState === 'closed') return
    const delay = this.attempts > 0 ? 10000 : (this.pc.connectionState === 'failed' || this.pc.iceConnectionState === 'failed') ? 500 :
      (this.pc.connectionState === 'disconnected' || this.pc.iceConnectionState === 'disconnected') ? 4000 : 15000
    this.schedule(delay)
  }
  pause() {
    this.clearTimer(this.timer); this.clearTimer(this.stableTimer)
    this.timer = this.stableTimer = null
  }
  networkChanged() {
    if (this.closed || !this.isOnline()) return
    this.attempts = 0
    this.pause()
    this.wake(true)
  }
  wake(force = false) {
    if (!force && this.isConnected()) return
    if (!this.closed && this.pc.connectionState !== 'closed') this.schedule(500)
  }
  retry() {
    if (this.closed) return
    this.attempts = 0
    this.clearTimer(this.timer); this.timer = null
    this.schedule(0)
  }
  async tryAgain() {
    if (this.closed || this.pc.connectionState === 'closed') return
    if (!this.isOnline()) { this.pause(); return }
    if (this.busy) { this.schedule(1000); return }
    if (this.attempts >= 3) { this.exhausted(); return }
    this.attempts++
    this.busy = true
    this.notify(this.attempts)
    try {
      // The answering peer asks the existing initiator instead of offering.
      await this.recover(this.initiate)
    } catch { /* A later bounded retry can recover a transient signaling error. */ }
    finally {
      this.busy = false
      if (!this.closed && !this.isConnected()) this.schedule(10000)
    }
  }
  close() {
    this.closed = true
    this.clearTimer(this.timer); this.clearTimer(this.stableTimer)
    this.timer = this.stableTimer = null
  }
}
