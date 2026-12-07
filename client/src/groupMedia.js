// One connection per other participant; fixed audio/camera/screen slots.
export class GroupMedia {
  constructor({
    socket,
    microphone,
    onPeers,
    onError,
    Peer = globalThis.RTCPeerConnection,
    Stream = globalThis.MediaStream
  }) {
    this.socket = socket;
    this.Peer = Peer;
    this.Stream = Stream;
    this.tracks = [microphone.getAudioTracks()[0], null, null, null];
    this.microphone = microphone;
    this.peers = new Map();
    this.onPeers = onPeers;
    this.onError = onError;
    this.closed = false;
    this.callId = null;
  }
  emit() {
    if (!this.closed) this.onPeers([...this.peers.values()].map(p => ({
      id: p.id,
      user: p.user,
      media: p.media,
      streams: p.streams,
      status: p.pc.connectionState
    })));
  }
  send(id, payload) {
    if (!this.closed) this.socket.emit('group:signal', {
      to: id,
      callId: this.callId,
      ...payload
    });
  }
  sync(state) {
    if (this.closed) return;
    if (this.callId && this.callId !== state.callId) {
      this.close();
      this.onError('The call changed. Join again.');
      return;
    }
    this.callId = state.callId;
    const others = state.peers.filter(p => p.socketId !== this.socket.id),
      ids = new Set(others.map(p => p.socketId));
    for (const [id, p] of this.peers) if (!ids.has(id)) {
      p.pc.close();
      this.peers.delete(id);
    }
    for (const info of others) {
      let p = this.peers.get(info.socketId);
      if (!p) p = this.add(info, state.iceServers);
      p.user = info.user;
      p.media = info;
      p.pc.setConfiguration?.({
        iceServers: state.iceServers,
        iceTransportPolicy: state.iceServers.some(s => String(s.urls).includes('turn:')) ? 'relay' : 'all'
      });
    }
    this.emit();
  }
  add(info, iceServers) {
    const id = info.socketId,
      pc = new this.Peer({
        iceServers,
        iceTransportPolicy: iceServers.some(s => String(s.urls).includes('turn:')) ? 'relay' : 'all'
      }),
      p = {
        id,
        pc,
        user: info.user,
        media: info,
        streams: Array.from({
          length: 4
        }, () => new this.Stream()),
        slots: [],
        candidates: [],
        queue: Promise.resolve(),
        restarts: 0
      };
    this.peers.set(id, p);
    if (this.socket.id < id) p.slots = ['audio', 'video', 'video', 'audio'].map((kind, i) => pc.addTransceiver(this.tracks[i] || kind, {
      direction: 'sendrecv',
      ...(this.tracks[i] ? {
        streams: [p.streams[i]]
      } : {})
    }));
    pc.onicecandidate = e => {
      if (e.candidate) this.send(id, {
        candidate: e.candidate.toJSON()
      });
    };
    pc.ontrack = e => {
      const index = pc.getTransceivers().indexOf(e.transceiver);
      if (index < 0 || !p.streams[index]) return;
      const stream = p.streams[index];
      for (const old of stream.getTracks()) stream.removeTrack(old);
      stream.addTrack(e.track);
      e.track.onmute = () => this.emit();
      e.track.onunmute = () => this.emit();
      this.emit();
    };
    pc.onconnectionstatechange = () => {
      this.emit();
      if (pc.connectionState === 'failed' && this.socket.id < id && p.restarts++ < 2) {
        p.queue = p.queue.then(() => this.offer(p, true)).catch(e => {
          if (!this.closed) this.onError(e.message);
        });
      }
    };
    if (this.socket.id < id) p.queue = p.queue.then(() => this.offer(p)).catch(e => {
      if (!this.closed) this.onError(e.message);
    });
    return p;
  }
  async offer(p, restart = false) {
    if (this.closed || p.pc.connectionState === 'closed') return;
    await p.pc.setLocalDescription(await p.pc.createOffer(restart ? {
      iceRestart: true
    } : undefined));
    if (!this.closed) this.send(p.id, {
      description: p.pc.localDescription
    });
  }
  async signal(data) {
    const p = this.peers.get(data.from);
    if (this.closed || data.callId !== this.callId || !p) return;
    p.queue = p.queue.then(async () => {
      if (this.closed || p.pc.connectionState === 'closed') return;
      if (data.description) {
        if (data.description.type === 'offer' && this.socket.id < data.from) return;
        await p.pc.setRemoteDescription(data.description);
        if (data.description.type === 'offer') {
          p.slots = p.pc.getTransceivers();
          if (p.slots.length !== 4) throw new Error('Unsupported media layout.');
          await Promise.all(p.slots.map((slot, i) => {
            slot.direction = 'sendrecv';
            return slot.sender.replaceTrack(this.tracks[i]);
          }));
        }
        for (const c of p.candidates.splice(0)) await p.pc.addIceCandidate(c);
        if (data.description.type === 'offer') {
          await p.pc.setLocalDescription(await p.pc.createAnswer());
          this.send(p.id, {
            description: p.pc.localDescription
          });
        }
      } else if (data.candidate) {
        if (p.pc.remoteDescription) await p.pc.addIceCandidate(data.candidate);else if (p.candidates.length < 128) p.candidates.push(data.candidate);
      }
    });
    await p.queue;
  }
  async replace(index, track) {
    if (this.closed) throw new Error('The call ended.');
    const old = this.tracks[index];
    await Promise.allSettled([...this.peers.values()].map(p => p.queue));
    const peers = [...this.peers.values()].filter(p => p.slots[index] && p.pc.connectionState !== 'closed');
    const result = await Promise.allSettled(peers.map(p => p.slots[index].sender.replaceTrack(track)));
    if (result.some(r => r.status === 'rejected')) {
      await Promise.allSettled(peers.map(p => p.slots[index].sender.replaceTrack(old)));
      throw new Error('Could not update media. Try again.');
    }
    if (this.closed) {
      if (track) track.stop();
      throw new Error('The call ended.');
    }
    this.tracks[index] = track;
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.peers.values()) {
      p.pc.ontrack = null;
      p.pc.onicecandidate = null;
      p.pc.onconnectionstatechange = null;
      p.pc.close();
    }
    this.peers.clear();
    for (const t of this.tracks) t?.stop();
    this.microphone.getTracks().forEach(t => t.stop());
  }
}
