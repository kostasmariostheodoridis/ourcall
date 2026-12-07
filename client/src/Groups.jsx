import DeviceCheck from './DeviceCheck.jsx';
import { useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import Avatar from './Avatar.jsx';
import { useTranslation, notificationSound } from './preferences.js';
import { initialDevices } from './devices.js';
import { GroupMedia } from './groupMedia.js';
import './Groups.css';
async function request(path, body) {
  const r = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: body === undefined ? undefined : {
      'Content-Type': 'application/json',
      'X-OurCall-Request': '1'
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error || 'Group request failed.');
  return data;
}
function ack(socket, event, input) {
  return new Promise((resolve, reject) => socket.timeout(8000).emit(event, input, (error, data) => error || !data?.ok ? reject(new Error(data?.error || 'Connection timed out.')) : resolve(data)));
}
function Media({
  stream,
  video = false,
  muted = false,
  label,
  volume = 1
}) {
  const ref = useRef(null),
    [blocked, setBlocked] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = stream;
    el.volume = volume;
    void el.play().catch(() => setBlocked(true));
    return () => {
      el.pause();
      el.srcObject = null;
    };
  }, [stream, volume]);
  return <div className={video ? 'group-video' : 'group-audio'}>{video ? <video ref={ref} autoPlay playsInline muted={muted} aria-label={label} /> : <audio ref={ref} autoPlay playsInline />}{blocked && <button onClick={() => void ref.current.play().then(() => setBlocked(false)).catch(() => {})}>Enable playback</button>}</div>;
}
export default function Groups({
  user,
  onNotice, focusedGroupId, onClearFocus
}) {
  const t = useTranslation();
  const [devices, setDevices] = useState(initialDevices);
  const [socket] = useState(() => io({
    autoConnect: false
  }));
  const [groups, setGroups] = useState([]),
    [friends, setFriends] = useState([]),
    [name, setName] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [connected, setConnected] = useState(false),
    [live, setLive] = useState(null),
    [peers, setPeers] = useState([]),
    [camera, setCamera] = useState(null),
    [screen, setScreen] = useState(null),
    [muted, setMuted] = useState(false),
    [cameraFacing, setCameraFacing] = useState('user'),
    [volume, setVolume] = useState(1);
  const engine = useRef(null),
    generation = useRef(0),
    captures = useRef({
      camera: null,
      screen: null
    }),
    joining = useRef(false),
    mounted = useRef(false),
    liveRef = useRef(null);
  function close(reason = '') {
    generation.current++;
    engine.current?.close();
    engine.current = null;
    for (const stream of Object.values(captures.current)) stream?.getTracks().forEach(track => track.stop());
    captures.current = {
      camera: null,
      screen: null
    };
    liveRef.current = null;
    if (mounted.current) {
      setLive(null);
      setPeers([]);
      setCamera(null);
      setScreen(null);
      setMuted(false);
      if (reason) setError(reason);
    }
  }
  useEffect(() => {
    mounted.current = true;
    let revision = 0;
    async function refresh() {
      const seq = ++revision;
      try {
        const [data, social] = await Promise.all([request('/api/groups'), request('/api/friends')]);
        if (mounted.current && seq === revision) {
          setGroups(data.groups);
          setFriends(social.friends);
        }
      } catch (e) {
        if (mounted.current && seq === revision) setError(e.message);
      }
    }
    const notice = () => void refresh();
    const started = data => {
      void refresh();
      notificationSound();
      onNotice?.('Group call: ' + data.name);
    };
    const state = data => {
      if (!engine.current) return;
      liveRef.current = data;
      setLive(data);
      try {
        engine.current.sync(data);
      } catch (e) {
        setError(e.message);
      }
    };
    const signal = data => void engine.current?.signal(data).catch(e => {
      if (mounted.current) setError(e.message);
    });
    const disconnected = () => {
      setConnected(false);
      close('Connection interrupted. Join the group call again.');
    };
    const ready = () => {
      setConnected(true);
      void refresh();
    };
    socket.on('groups:changed', notice);
    socket.on('groups:call-started', started);
    socket.on('friends:changed', refresh);
    socket.on('group:state', state);
    socket.on('group:signal', signal);
    socket.on('group:removed', data => close(data.reason));
    socket.on('connect', ready);
    socket.on('disconnect', disconnected);
    socket.connect();
    void refresh();
    return () => {
      mounted.current = false;
      revision++;
      close();
      socket.removeAllListeners();
      socket.disconnect();
    };
  }, [socket, onNotice]);
  async function action(group, body) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await request('/api/groups/' + group.id + '/manage', body);
      const data = await request('/api/groups');
      setGroups(data.groups);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function join(group) {
    if (joining.current || engine.current || busy) return;
    joining.current = true;
    setBusy(true);
    setError('');
    const revision = ++generation.current;
    let microphone;
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('Microphone access is unavailable.');
      microphone = await navigator.mediaDevices.getUserMedia({
        audio: {
          ...(devices.microphone ? {
            deviceId: {
              exact: devices.microphone
            }
          } : {}),
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        },
        video: false
      });
      if (revision !== generation.current || !mounted.current) {
        microphone.getTracks().forEach(t => t.stop());
        return;
      }
      engine.current = new GroupMedia({
        socket,
        microphone,
        onPeers: setPeers,
        onError: message => {
          if (mounted.current) setError(message);
        }
      });
      const state = await ack(socket, 'group:join', group.id);
      if (revision !== generation.current || !mounted.current) {
        socket.emit('group:leave');
        return;
      }
      liveRef.current = state;
      setLive(state);
      engine.current.sync(state);
    } catch (e) {
      if (engine.current) socket.emit('group:leave');
      microphone?.getTracks().forEach(t => t.stop());
      close();
      if (mounted.current) setError(e.message);
    } finally {
      joining.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  function mediaStatus(next = {}) {
    const status = {
      camera: Boolean(captures.current.camera),
      screen: Boolean(captures.current.screen),
      muted,
      ...next
    };
    socket.emit('group:media', status);
  }
  async function toggleCamera(flip = false) {
    if (busy || !engine.current) return;
    setBusy(true);
    setError('');
    const current = engine.current,
      revision = generation.current;
    let stream;
    try {
      if (camera && !flip) {
        await current.replace(1, null);
        captures.current.camera?.getTracks().forEach(t => t.stop());
        captures.current.camera = null;
        setCamera(null);
        mediaStatus();
        return;
      }
      const facing = flip ? cameraFacing === 'user' ? 'environment' : 'user' : cameraFacing;
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          ...(flip || !devices.camera ? {
            facingMode: {
              ideal: facing
            }
          } : {
            deviceId: {
              exact: devices.camera
            }
          }),
          width: {
            ideal: 640,
            max: 1280
          },
          height: {
            ideal: 360,
            max: 720
          },
          frameRate: {
            ideal: 20,
            max: 24
          }
        }
      });
      if (current !== engine.current || revision !== generation.current) {
        stream.getTracks().forEach(t => t.stop());
        return;
      }
      await current.replace(1, stream.getVideoTracks()[0]);
      captures.current.camera?.getTracks().forEach(t => t.stop());
      captures.current.camera = stream;
      setCamera(stream);
      setCameraFacing(facing);
      mediaStatus();
    } catch (e) {
      stream?.getTracks().forEach(t => t.stop());
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function toggleScreen() {
    if (busy || !engine.current) return;
    setBusy(true);
    setError('');
    const current = engine.current,
      revision = generation.current;
    let stream;
    try {
      if (screen) {
        await Promise.all([current.replace(2, null), current.replace(3, null)]);
        captures.current.screen?.getTracks().forEach(t => t.stop());
        captures.current.screen = null;
        setScreen(null);
        mediaStatus();
        return;
      }
      if (!navigator.mediaDevices?.getDisplayMedia) throw new Error('Screen sharing is unavailable in this browser.');
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          frameRate: {
            ideal: 15,
            max: 20
          }
        },
        audio: true
      });
      if (current !== engine.current || revision !== generation.current) {
        stream.getTracks().forEach(t => t.stop());
        return;
      }
      await current.replace(2, stream.getVideoTracks()[0]);
      await current.replace(3, stream.getAudioTracks()[0] || null);
      captures.current.screen = stream;
      setScreen(stream);
      mediaStatus();
      stream.getVideoTracks()[0].onended = () => {
        if (engine.current === current) {
          void Promise.all([current.replace(2, null), current.replace(3, null)]).catch(() => {});
          stream.getTracks().forEach(t => t.stop());
          captures.current.screen = null;
          setScreen(null);
          mediaStatus();
        }
      };
    } catch (e) {
      stream?.getTracks().forEach(t => t.stop());
      if (current === engine.current) void current.replace(2, null).catch(() => {});
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  const activeGroup = groups.find(g => g.id === live?.id);
  return <section className="groups-panel" aria-label={t('Groups')}><header><h2>{t('Groups')}</h2><p>Private groups · up to 4 people · audio, camera & screen sharing</p><span>{connected ? t('Connected') : t('Connecting…')}</span></header>{error && <p role="alert">{error}</p>}
 {!live && <DeviceCheck value={devices} onChange={value => {
      setDevices(value);
      try {
        localStorage.setItem('ourcall.devices', JSON.stringify(value));
      } catch {/* Optional device setting. */}
    }} />}
 {live && <section className="group-live"><h3>{activeGroup?.name || 'Group call'} · {live.peers.length}/4</h3><div className="group-call-grid"><article><Avatar user={user} /><strong>{user.displayName} · {t('You')}</strong>{camera && <Media stream={camera} video muted label="Your camera" />}{screen && <Media stream={screen} video muted label="Your screen" />}</article>{peers.map(peer => <article className={peer.media.screen ? 'group-screen-tile' : ''} key={peer.id}><Avatar user={peer.user} /><strong>{peer.user.displayName}</strong><small>{peer.status === 'connected' ? t('Connected') : t('Connecting…')}{peer.media.muted ? ' · Muted' : ''}</small><Media stream={peer.streams[0]} volume={volume} /><Media stream={peer.streams[3]} volume={volume} />{peer.media.camera && <Media stream={peer.streams[1]} video muted label={peer.user.displayName + ' camera'} />} {peer.media.screen && <Media stream={peer.streams[2]} video muted label={peer.user.displayName + ' screen'} />}</article>)}</div>
 <div className="group-call-controls"><button onClick={() => {
          const next = !muted;
          engine.current.tracks[0].enabled = !next;
          setMuted(next);
          mediaStatus({
            muted: next
          });
        }}>{t(muted ? 'Unmute' : 'Mute')}</button><button disabled={busy} onClick={() => void toggleCamera()}>{t(camera ? 'Camera off' : 'Camera on')}</button>{camera && <button disabled={busy} onClick={() => void toggleCamera(true)}>{t('Switch camera')}</button>}<button disabled={busy} onClick={() => void toggleScreen()}>{t(screen ? 'Stop sharing' : 'Share screen')}</button><button onClick={() => {
          socket.emit('group:leave');
          close();
        }}>{t('Leave call')}</button>{activeGroup?.ownerId === user.id && <button onClick={() => {
          if (window.confirm('End this call for everyone?')) void ack(socket, 'group:end', null).catch(e => setError(e.message));
        }}>{t('End for everyone')}</button>}</div><label>{t('Playback volume')}<input type="range" min="0" max="1" step="0.05" value={volume} onChange={e => setVolume(Number(e.target.value))} /></label></section>}
 <form className="group-create" onSubmit={async e => {
      e.preventDefault();
      if (busy) return;
      setBusy(true);
      setError('');
      try {
        await request('/api/groups', {
          name
        });
        setName('');
        setGroups((await request('/api/groups')).groups);
      } catch (e) {
        setError(e.message);
      } finally {
        setBusy(false);
      }
    }}><label>{t('Group name')}<input value={name} maxLength={60} onChange={e => setName(e.target.value)} required /></label><button disabled={busy || !name.trim()}>{t('Create group')}</button></form>
 {!groups.length && <p>{t('No groups yet.')}</p>}{focusedGroupId&&<p>Opened from your space. <button onClick={onClearFocus}>Show all groups</button></p>}<div className="group-list">{groups.filter(group => !focusedGroupId || group.id===focusedGroupId).map(group => <article key={group.id}><h3>{group.name}</h3><p>{group.ownerId === user.id ? t('You are the administrator') : t('Private group')} · {group.members.length}/4{group.activeCount > 0 ? ' · ' + group.activeCount + ' in call' : ''}</p>{group.status === 'pending' ? <div><button disabled={busy} onClick={() => void action(group, {
            action: 'accept'
          })}>{t('Accept invitation')}</button><button disabled={busy} onClick={() => void action(group, {
            action: 'decline'
          })}>{t('Decline')}</button></div> : <><button disabled={busy || !connected || Boolean(live)} onClick={() => void join(group)}>{t('Join group call')}</button><ul>{group.members.map(member => <li key={member.user.id}><Avatar user={member.user} /><span>{member.user.displayName} {member.user.id === group.ownerId ? '· Admin' : ''}{member.status === 'pending' ? ' · Invited' : ''}</span>{group.ownerId === user.id && member.user.id !== user.id && <button disabled={busy} onClick={() => {
                if (window.confirm('Remove this member or invitation?')) void action(group, {
                  action: 'remove',
                  userId: member.user.id
                });
              }}>{t('Remove')}</button>}</li>)}</ul>{group.ownerId === user.id && group.members.length < 4 && <label>{t('Invite friend')}<select disabled={busy} value="" onChange={e => {
              if (e.target.value) void action(group, {
                action: 'invite',
                userId: e.target.value
              });
            }}><option value="">{t('Choose a friend')}</option>{friends.filter(friend => !group.members.some(member => member.user.id === friend.id)).map(friend => <option key={friend.id} value={friend.id}>{friend.displayName} (@{friend.username})</option>)}</select></label>}<button disabled={busy} onClick={() => {
            if (window.confirm(group.ownerId === user.id ? 'Delete the group and remove everyone?' : 'Leave this group?')) void action(group, {
              action: group.ownerId === user.id ? 'delete' : 'leave'
            });
          }}>{t(group.ownerId === user.id ? 'Delete group' : 'Leave group')}</button></>}</article>)}</div></section>;
}
