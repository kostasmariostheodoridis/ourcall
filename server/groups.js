import { randomBytes } from 'node:crypto';
import { groupForUser, groupMemberIds, listCallGroups, createCallGroup, manageCallGroup, isBlocked, getUser } from './database.js';
import { securityRates } from './security.js';
import { notifyPush } from './push.js';
export function installGroups({
  app,
  io,
  requireAuth,
  requireAppRequest,
  limitPrivateRequests,
  getCallIceServers
}) {
  const live = new Map();
  const channel = id => 'group-call:' + id;
  const snapshot = room => ({
    id: room.id,
    callId: room.callId,
    iceServers: getCallIceServers(room.callId),
    peers: [...room.members].map(([socketId, media]) => ({
      socketId,
      user: getUser(io.sockets.sockets.get(socketId)?.data.auth?.user.id),
      ...media
    })).filter(p => p.user)
  });
  const publish = room => {
    io.to(channel(room.id)).emit('group:state', snapshot(room));
    for (const uid of groupMemberIds(room.id)) io.to(`user:${uid}`).emit('groups:changed');
  };
  function exit(socket, reason) {
    const id = socket.data.groupCallId;
    socket.data.groupCallId = null;
    if (!id) return;
    socket.leave(channel(id));
    const room = live.get(id);
    if (room) {
      room.members.delete(socket.id);
      if (room.members.size) publish(room);else {
        live.delete(id);
        for (const uid of groupMemberIds(id)) io.to(`user:${uid}`).emit('groups:changed');
      }
    }
    if (reason) socket.emit('group:removed', {
      reason
    });
  }
  function valid(socket) {
    const id = socket.data.groupCallId,
      room = live.get(id);
    return Boolean(room?.members.has(socket.id) && groupForUser(id, socket.data.auth.user.id)?.status === 'accepted');
  }
  function revalidate() {
    for (const room of live.values()) for (const id of [...room.members.keys()].sort((a, b) => {
      const first = io.sockets.sockets.get(a),
        second = io.sockets.sockets.get(b);
      const owner = first && groupForUser(room.id, first.data.auth.user.id)?.ownerId;
      return Number(second?.data.auth.user.id !== owner) - Number(first?.data.auth.user.id !== owner);
    })) {
      const socket = io.sockets.sockets.get(id);
      if (!socket) {
        room.members.delete(id);
        continue;
      }
      if (!valid(socket) || [...room.members.keys()].some(other => other !== id && isBlocked(socket.data.auth.user.id, io.sockets.sockets.get(other)?.data.auth?.user.id))) exit(socket, 'Group access changed.');
    }
  }
  function changed(ids) {
    for (const id of new Set(ids)) io.to(`user:${id}`).emit('groups:changed');
  }
  app.get('/api/groups', requireAuth, limitPrivateRequests('groups-list', 120), (req, res) => res.json({
    ok: true,
    groups: listCallGroups(req.auth.user.id).map(group => ({
      ...group,
      activeCount: live.get(group.id)?.members.size || 0
    }))
  }));
  app.post('/api/groups', requireAppRequest, requireAuth, limitPrivateRequests('groups-create', 10), (req, res) => {
    try {
      const group = createCallGroup(req.auth.user.id, req.body?.name);
      changed([req.auth.user.id]);
      res.json({
        ok: true,
        group
      });
    } catch (error) {
      res.status(400).json({
        ok: false,
        error: error.message
      });
    }
  });
  app.post('/api/groups/:id/manage', requireAppRequest, requireAuth, limitPrivateRequests('groups-manage', 30), (req, res) => {
    try {
      const userId = req.auth.user.id,
        id = req.params.id;
      if (!groupForUser(id, userId)) return res.status(404).json({
        ok: false,
        error: 'This group is unavailable.'
      });
      const before = groupMemberIds(id);
      const group = manageCallGroup(userId, id, req.body);
      revalidate();
      changed([...before, ...groupMemberIds(id)]);
      if (req.body?.action === 'invite') notifyPush(req.body.userId, 'group', 'group:' + id);
      res.json({
        ok: true,
        group
      });
    } catch (error) {
      res.status(400).json({
        ok: false,
        error: error.message
      });
    }
  });
  // Classic and group calls share account/session authentication and packet limits.
  io.on('connection', socket => {
    socket.on('group:join', (id, reply) => {
      if (typeof reply !== 'function') return;
      const uid = socket.data.auth.user.id;
      if (typeof id !== 'string' || !securityRates.take('group-join:' + uid, 20, 60000).allowed) return reply({
        ok: false,
        error: 'Please wait before joining again.'
      });
      if (socket.data.roomCode || socket.data.groupCallId) return reply({
        ok: false,
        error: 'Leave your current room or group call first.'
      });
      if (groupForUser(id, uid)?.status !== 'accepted') return reply({
        ok: false,
        error: 'Accept the group invitation first.'
      });
      if ([...io.sockets.sockets.values()].some(s => s !== socket && s.data.auth?.user.id === uid && (s.data.groupCallId || s.data.roomCode))) return reply({
        ok: false,
        error: 'You already joined a call or room on another device.'
      });
      let room = live.get(id);
      if (room?.members.size >= 4) return reply({
        ok: false,
        error: 'This group call is full.'
      });
      if (room && [...room.members.keys()].some(sid => isBlocked(uid, io.sockets.sockets.get(sid)?.data.auth.user.id))) return reply({
        ok: false,
        error: 'This call is unavailable.'
      });
      if (!room) {
        if (!securityRates.take('group-start:' + id, 5, 60000).allowed) return reply({
          ok: false,
          error: 'Please wait before restarting this group call.'
        });
        const group = groupForUser(id, uid);
        for (const member of group.members) if (member.user.id !== uid && member.status === 'accepted') {
          notifyPush(member.user.id, 'groupcall', 'group-call:' + id, 60);
          io.to(`user:${member.user.id}`).emit('groups:call-started', {
            id,
            name: group.name
          });
        }
        room = {
          id,
          callId: randomBytes(16).toString('hex'),
          members: new Map()
        };
        live.set(id, room);
      }
      room.members.set(socket.id, {
        camera: false,
        screen: false,
        muted: false
      });
      socket.data.groupCallId = id;
      socket.join(channel(id));
      publish(room);
      reply({
        ok: true,
        ...snapshot(room)
      });
    });
    socket.on('group:leave', reply => {
      exit(socket);
      if (typeof reply === 'function') reply({
        ok: true
      });
    });
    socket.on('group:end', (_input, reply) => {
      if (typeof reply !== 'function') return;
      const room = live.get(socket.data.groupCallId),
        group = room && groupForUser(room.id, socket.data.auth.user.id);
      if (!group || group.ownerId !== socket.data.auth.user.id) return reply({
        ok: false,
        error: 'Only the administrator can end this call.'
      });
      for (const id of [...room.members.keys()]) {
        const peer = io.sockets.sockets.get(id);
        if (peer) exit(peer, 'The administrator ended the group call.');
      }
      reply({
        ok: true
      });
    });
    socket.on('group:media', data => {
      if (!valid(socket)) return;
      const room = live.get(socket.data.groupCallId);
      if (['camera', 'screen', 'muted'].some(key => typeof data?.[key] !== 'boolean')) return;
      room.members.set(socket.id, {
        camera: data.camera,
        screen: data.screen,
        muted: data.muted
      });
      publish(room);
    });
    socket.on('group:signal', data => {
      if (!valid(socket)) return;
      const room = live.get(socket.data.groupCallId),
        target = io.sockets.sockets.get(data?.to);
      if (data?.callId !== room.callId || target === socket || !target || !room.members.has(target.id) || !valid(target) || isBlocked(socket.data.auth.user.id, target.data.auth.user.id)) return;
      const description = data.description,
        candidate = data.candidate;
      let clean;
      if (description && ['offer', 'answer'].includes(description.type) && typeof description.sdp === 'string' && description.sdp.length <= 100000) clean = {
        description: {
          type: description.type,
          sdp: description.sdp
        }
      };else if (candidate && typeof candidate.candidate === 'string' && candidate.candidate.length < 10000 && (candidate.sdpMid == null || typeof candidate.sdpMid === 'string' && candidate.sdpMid.length <= 256) && (candidate.sdpMLineIndex == null || Number.isInteger(candidate.sdpMLineIndex) && candidate.sdpMLineIndex >= 0 && candidate.sdpMLineIndex < 65536) && (candidate.usernameFragment == null || typeof candidate.usernameFragment === 'string' && candidate.usernameFragment.length <= 256)) clean = {
        candidate: {
          candidate: candidate.candidate,
          sdpMid: candidate.sdpMid ?? null,
          sdpMLineIndex: candidate.sdpMLineIndex ?? null,
          usernameFragment: candidate.usernameFragment ?? undefined
        }
      };
      if (clean) target.emit('group:signal', {
        from: socket.id,
        callId: room.callId,
        ...clean
      });
    });
    socket.on('disconnecting', () => exit(socket));
  });
  setInterval(revalidate, 5000).unref();
  return {
    revalidate
  };
}
