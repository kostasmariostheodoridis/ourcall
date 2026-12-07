import { translate as t } from './preferences.js'
import Avatar from './Avatar.jsx'
import { useCallback, useEffect, useRef, useState } from 'react'
import { io } from 'socket.io-client'
import VoiceMessage from './VoiceMessage.jsx'

async function chatRequest(path, { body, signal } = {}) {
  const controller = new AbortController()
  const abort = () => controller.abort()

  if (signal?.aborted) controller.abort()
  signal?.addEventListener('abort', abort, { once: true })

  const timeout = setTimeout(
    abort,
    body instanceof FormData ? 180000 : 15000,
  )

  try {
    const multipart = body instanceof FormData

    const response = await fetch(path, {
      method: body === undefined ? 'GET' : 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers:
        body === undefined
          ? undefined
          : {
              'X-OurCall-Request': '1',
              ...(multipart
                ? {}
                : { 'Content-Type': 'application/json' }),
            },
      body:
        body === undefined
          ? undefined
          : multipart
            ? body
            : JSON.stringify(body),
      signal: controller.signal,
    })

    let data

    try {
      data = await response.json()
    } catch (cause) {
      throw new Error(
        'Could not reach the chat server. Please try again.',
        { cause },
      )
    }

    if (!response.ok || !data?.ok) {
      throw Object.assign(
        new Error(
          data?.error || 'Could not complete this request.',
        ),
        { status: response.status },
      )
    }

    return data
  } catch (error) {
    if (error.name === 'AbortError' && !signal?.aborted) {
      throw new Error(
        'The request timed out. Retry to check or send the same message.',
        { cause: error },
      )
    }

    throw error
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', abort)
  }
}

function mergeMessages(previous, incoming) {
  const messages = new Map(
    previous.map((message) => [message.id, message]),
  )

  for (const message of incoming) {
    const existing = messages.get(message.id)
    if (existing && (existing.revision || 0) > (message.revision || 0)) {
      messages.set(message.id,{...existing,deliveredAt:existing.deliveredAt??message.deliveredAt,readAt:existing.readAt??message.readAt});continue
    }
    messages.set(message.id, { ...message,
      deliveredAt: existing?.deliveredAt ?? message.deliveredAt ?? null,
      readAt: existing?.readAt ?? message.readAt ?? null,
    })
  }

  return [...messages.values()].sort(
    (a, b) =>
      a.sentAt - b.sentAt || a.id.localeCompare(b.id),
  )
}

function mergeConversations(previous, incoming) {
  const conversations = new Map(
    previous.map((conversation) => [
      conversation.id,
      conversation,
    ]),
  )

  for (const conversation of incoming) {
    const old = conversations.get(conversation.id)
    const oldTime = old?.updatedAt ?? 0
    const nextTime = conversation.updatedAt ?? 0

    if (
      !old ||
      nextTime > oldTime ||
      (nextTime === oldTime &&
        (!old.lastMessage ||
          (conversation.lastMessage &&
            conversation.lastMessage.id >=
              old.lastMessage.id)))
    ) {
      conversations.set(conversation.id, conversation)
    }
  }

  return [...conversations.values()].sort(
    (a, b) =>
      b.updatedAt - a.updatedAt ||
      b.id.localeCompare(a.id),
  )
}

function previewText(message) {
  if (!message) return 'Start a conversation'
  if (message.deletedAt) return 'Message deleted'
  if (message.kind === 'text') return message.text

  return (
    {
      image: 'Photo',
      video: 'Video',
      audio: 'Voice message',
    }[message.kind] || 'Attachment'
  )
}

function ChatIcon({ name }) {
  const paths = {
    send: 'M22 2 9 15 M22 2 15 22 9 15 2 9 Z',
    attach:
      'M21 11.5 12 20.5a6 6 0 0 1-8.5-8.5l9-9a4 4 0 0 1 5.7 5.7l-9 9a2 2 0 0 1-2.8-2.8l8.5-8.5',
    mic:
      'M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3 M5 10v2a7 7 0 0 0 14 0v-2 M12 19v3 M8 22h8',
    back: 'M19 12H5 M12 5l-7 7 7 7',
    search:
      'M21 21l-5-5 M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
    chat:
      'M21 11.5a8.5 8.5 0 0 1-8.5 8.5H4l-2 2V11.5a9.5 9.5 0 0 1 19 0',
  }

  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name] || paths.chat} />
    </svg>
  )
}

function ChatMessage({ message, mine, onReply, onChange, userId, peerName }) {
  const [tools,setTools]=useState(false),[editing,setEditing]=useState(false),[confirmDelete,setConfirmDelete]=useState(false),[draft,setDraft]=useState(''),[editRevision,setEditRevision]=useState(0),[busy,setBusy]=useState(false),[error,setError]=useState('')
  async function change(body){if(busy)return;setBusy(true);setError('');try{await onChange(message,body);setEditing(false);setConfirmDelete(false)}catch(failure){setError(failure.message)}finally{setBusy(false)}}

  const attachment = message.attachment

  const mediaURL =
    attachment?.url === `/api/private/media/${message.id}`
      ? attachment.url
      : null

  const date = new Date(message.sentAt)

  return (
    <article
      data-message-id={message.id}
      className={`private-message ${mine ? 'is-mine' : ''}`}
    >
      <div className="private-message-bubble">
        {message.reply && <blockquote className="message-quote"><small>↪  {message.reply.senderId === userId ? 'you' : peerName}</small><p>{message.reply.text || message.reply.name || message.reply.kind}</p></blockquote>}

        {mediaURL && message.kind === 'image' && (
          <a
            href={mediaURL}
            target="_blank"
            rel="noreferrer"
          >
            <img
              src={mediaURL}
              alt={attachment.name || 'Shared photo'}
              loading="lazy"
            />
          </a>
        )}

        {mediaURL && message.kind === 'video' && (
          <video
            src={mediaURL}
            controls
            playsInline
            preload="metadata"
          />
        )}

        {mediaURL && message.kind === 'audio' && (
          <VoiceMessage src={mediaURL} />
        )}

        {message.deletedAt ? <p className="deleted-message">{t("Message deleted")}</p> : editing ? <form className="message-edit" onSubmit={e=>{e.preventDefault();void change({action:'edit',text:draft,revision:editRevision})}}><textarea aria-label="Edit message" value={draft} maxLength={4000} autoFocus onChange={e=>setDraft(e.target.value)} /><button disabled={busy||!draft.trim()}>{t("Save")}</button><button type="button" disabled={busy} onClick={()=>setEditing(false)}>{t("Cancel")}</button></form> : message.text && <p>{message.text}</p>}
        {message.editedAt && !message.deletedAt && <small className="message-edited" title={new Date(message.editedAt).toLocaleString()}>{t("Edited")}</small>}
        {!message.deletedAt && message.reactions?.length>0 && <div className="message-reactions">{[...new Set(message.reactions.map(r=>r.emoji))].map(emoji=><button key={emoji} type="button" disabled={busy} aria-pressed={message.reactions.some(r=>r.emoji===emoji&&r.userId===userId)} onClick={()=>void change({action:'react',emoji,active:!message.reactions.some(r=>r.emoji===emoji&&r.userId===userId)})}>{emoji} {message.reactions.filter(r=>r.emoji===emoji).length}</button>)}</div>}
        {error && <p role="alert" className="private-error">{error}</p>}

        {attachment && (
          <span className="private-file-name">
            {attachment.name}
          </span>
        )}

        <time
          dateTime={date.toISOString()}
          title={date.toLocaleString()}
        >
          {date.toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
          })}
        </time>
        {mine && <span className="private-receipt">
          {message.readAt ? `Read · ${new Date(message.readAt).toLocaleString()}`
            : message.deliveredAt ? `Delivered · ${new Date(message.deliveredAt).toLocaleString()}` : 'Sent'}
          {message.readAt && message.deliveredAt && <span className="private-receipt">Delivered · {new Date(message.deliveredAt).toLocaleString()}</span>}
        </span>}
      </div>
      {!message.deletedAt && <button type="button" className="message-reply-button" onClick={() => onReply(message)} aria-label="Reply to this message"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="m9 5-6 6 6 6M3 11h10a7 7 0 0 1 7 7" /></svg><span>{t("Reply")}</span></button>}
      {!message.deletedAt && <div className="message-tools"><button type="button" aria-label="Message actions" aria-expanded={tools} onClick={()=>setTools(v=>!v)}>•••</button>{tools && <div className="message-action-panel"><div className="reaction-picker" aria-label="Choose a reaction">{['👍','❤️','😂','😮','😢','🎉'].map(emoji=><button type="button" key={emoji} disabled={busy} aria-label={'React '+emoji} aria-pressed={message.reactions?.some(r=>r.emoji===emoji&&r.userId===userId)||false} onClick={()=>void change({action:'react',emoji,active:!message.reactions?.some(r=>r.emoji===emoji&&r.userId===userId)})}>{emoji}</button>)}</div>{mine&&<><button type="button" disabled={busy} onClick={()=>{setDraft(message.text);setEditRevision(message.revision||0);setEditing(true);setConfirmDelete(false);setTools(false)}}>{t("Edit")}</button><button type="button" disabled={busy} onClick={()=>setConfirmDelete(true)}>{t("Delete")}</button></>}{confirmDelete&&<div><p>Delete this message for everyone? Previously downloaded files cannot be recalled.</p><button type="button" disabled={busy} onClick={()=>void change({action:'delete'})}>{t("Delete for everyone")}</button><button type="button" disabled={busy} onClick={()=>setConfirmDelete(false)}>{t("Cancel")}</button></div>}</div>}</div>}
    </article>
  )
}

function ChatComposer({ conversationId, onSend, onTyping, reply, onClearReply, userId, peerName }) {
  const typingTimer=useRef(null)
  useEffect(()=>()=>{clearTimeout(typingTimer.current);onTyping?.(false)},[onTyping])
  function changedText(value){setText(value);onTyping?.(Boolean(value.trim()));clearTimeout(typingTimer.current);typingTimer.current=setTimeout(()=>onTyping?.(false),2000)}

  const [text, setText] = useState('')
  const [attachment, setAttachment] = useState(null)
  const [isSending, setIsSending] = useState(false)
  const [isPreparing, setIsPreparing] = useState(false)
  const [isRecording, setIsRecording] = useState(false)
  const [seconds, setSeconds] = useState(0)
  const [error, setError] = useState('')

  const fileInputRef = useRef(null)
  const recorderRef = useRef(null)
  const streamRef = useRef(null)
  const timerRef = useRef(null)
  const activeRef = useRef(false)
  const sequenceRef = useRef(0)
  const busyRef = useRef(false)
  const pendingRef = useRef(null)
  const preparingRef = useRef(false)

  useEffect(() => {
    activeRef.current = true
    sequenceRef.current += 1

    return () => {
      activeRef.current = false
      sequenceRef.current += 1
      clearInterval(timerRef.current)

      const recorder = recorderRef.current

      if (recorder) {
        recorder.onstop = null
        recorder.ondataavailable = null
        recorder.onerror = null

        if (recorder.state !== 'inactive') {
          recorder.stop()
        }
      }

      streamRef.current
        ?.getTracks()
        .forEach((track) => track.stop())
    }
  }, [])

  useEffect(() => {
    return () => {
      if (attachment?.url) {
        URL.revokeObjectURL(attachment.url)
      }
    }
  }, [attachment])

  function chooseFile(event) {
    const file = event.target.files?.[0]
    event.target.value = ''

    if (!file) return

    const maximum = file.type.startsWith('image/')
      ? 10
      : file.type.startsWith('audio/')
        ? 20
        : 50

    if (
      !file.size ||
      file.size > maximum * 1024 * 1024
    ) {
      setError(
        `Choose a non-empty file smaller than ${maximum} MB.`,
      )
      return
    }

    setError('')
    setAttachment({
      file,
      url: URL.createObjectURL(file),
    })
    pendingRef.current = null
  }

  function stopRecording() {
    const recorder = recorderRef.current

    if (recorder && recorder.state !== 'inactive') {
      recorder.stop()
    }
  }

  async function startRecording() {
    if (
      busyRef.current ||
      preparingRef.current ||
      recorderRef.current ||
      attachment
    ) {
      return
    }

    if (
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      setError(
        'Voice recording is not available in this browser. You can attach an audio file instead.',
      )
      return
    }

    const sequence = sequenceRef.current
    preparingRef.current = true
    setIsPreparing(true)
    setError('')

    let stream

    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
      })

      if (
        !activeRef.current ||
        sequenceRef.current !== sequence
      ) {
        stream.getTracks().forEach((track) => track.stop())
        return
      }

      const mimeType = [
        'audio/webm;codecs=opus',
        'audio/mp4',
        'audio/ogg;codecs=opus',
      ].find((type) => MediaRecorder.isTypeSupported(type))

      if (!mimeType) {
        throw new Error(
          'No supported recording format. Attach an audio file instead.',
        )
      }

      const recorder = new MediaRecorder(stream, {
        mimeType,
        audioBitsPerSecond: 96000,
      })

      recorderRef.current = recorder
      streamRef.current = stream

      const chunks = []
      let bytes = 0
      let failed = false

      recorder.ondataavailable = (event) => {
        if (event.data.size) {
          chunks.push(event.data)
          bytes += event.data.size
        }

        if (bytes > 20 * 1024 * 1024) {
          failed = true

          if (activeRef.current) {
            setError(
              'The recording is too large. Try a shorter voice message.',
            )
          }

          stopRecording()
        }
      }

      recorder.onerror = () => {
        failed = true

        if (activeRef.current) {
          setError('Recording failed. Please try again.')
        }

        stopRecording()
      }

      recorder.onstop = () => {
        clearInterval(timerRef.current)
        stream.getTracks().forEach((track) => track.stop())
        recorderRef.current = null
        streamRef.current = null

        if (
          !activeRef.current ||
          sequenceRef.current !== sequence
        ) {
          return
        }

        setIsRecording(false)

        if (failed || bytes === 0) return

        const type = recorder.mimeType.split(';')[0]

        const extension =
          type === 'audio/mp4'
            ? 'm4a'
            : type === 'audio/ogg'
              ? 'ogg'
              : 'webm'

        const file = new File(
          chunks,
          `voice-message.${extension}`,
          { type },
        )

        setAttachment({
          file,
          url: URL.createObjectURL(file),
        })
        pendingRef.current = null
      }

      recorder.start(1000)
      setSeconds(0)
      setIsRecording(true)

      const startedAt = Date.now()

      timerRef.current = setInterval(() => {
        const elapsed = Math.floor(
          (Date.now() - startedAt) / 1000,
        )

        if (activeRef.current) setSeconds(elapsed)
        if (elapsed >= 300) stopRecording()
      }, 1000)
    } catch (failure) {
      stream?.getTracks().forEach((track) => track.stop())
      recorderRef.current = null
      streamRef.current = null

      if (
        activeRef.current &&
        sequenceRef.current === sequence
      ) {
        setError(
          failure.name === 'NotAllowedError'
            ? 'Allow microphone access to record a voice message.'
            : failure.message ||
                'Could not start the microphone.',
        )
      }
    } finally {
      if (
        activeRef.current &&
        sequenceRef.current === sequence
      ) {
        preparingRef.current = false
        setIsPreparing(false)
      }
    }
  }

  async function submit(event) {
    event.preventDefault()

    if (
      busyRef.current ||
      preparingRef.current ||
      isRecording ||
      (!text.trim() && !attachment)
    ) {
      return
    }

    const sequence = sequenceRef.current
    const value = text.trim()
    const file = attachment?.file || null
    let payload = pendingRef.current

    if (
      !payload ||
      payload.text !== value ||
      payload.file !== file ||
      payload.replyTo !== (reply?.id || null)
    ) {
      payload = {
        text: value,
        replyTo: reply?.id || null,
        file,
        clientId: crypto.randomUUID(),
      }
      pendingRef.current = payload
    }

    busyRef.current = true
    setIsSending(true)
    setError('')

    try {
      await onSend(conversationId, payload)

      if (
        activeRef.current &&
        sequenceRef.current === sequence
      ) {
        setText('')
        onClearReply()
        setAttachment(null)
        pendingRef.current = null
      }
    } catch (failure) {
      if (
        activeRef.current &&
        sequenceRef.current === sequence
      ) {
        setError(
          failure.message ||
            'Could not send the message. Please retry.',
        )
      }
    } finally {
      busyRef.current = false

      if (
        activeRef.current &&
        sequenceRef.current === sequence
      ) {
        setIsSending(false)
      }
    }
  }

  const locked = isSending || isPreparing || isRecording

  return (
    <form
      className="private-composer"
      onSubmit={submit}
    >
      {reply && <div className="message-quote composer-reply"><div><strong>Replying to {reply.senderId === userId ? 'yourself' : peerName}</strong><p>{reply.text || reply.attachment?.name || reply.kind}</p></div><button type="button" disabled={locked} onClick={onClearReply} aria-label="Cancel reply" title="Cancel reply">×</button></div>}
      {attachment && (
        <div className="private-draft">
          {attachment.file.type.startsWith('image/') && (
            <img
              src={attachment.url}
              alt="Selected photo"
            />
          )}

          {attachment.file.type.startsWith('video/') && (
            <video
              src={attachment.url}
              controls
              playsInline
              preload="metadata"
            />
          )}

          {attachment.file.type.startsWith('audio/') && (
            <div
              style={{
                flex: '1 1 190px',
                minWidth: 0,
              }}
            >
              <VoiceMessage src={attachment.url} />
            </div>
          )}

          <span>{attachment.file.name}</span>

          <button
            type="button"
            disabled={locked}
            onClick={() => {
              setAttachment(null)
              pendingRef.current = null
            }}
          >
            Remove
          </button>
        </div>
      )}

      {error && (
        <p className="private-error" role="alert">
          {error}
        </p>
      )}

      {isRecording && (
        <div
          className="private-recording"
          role="status"
        >
          <span className="private-recording-dot" />
          Recording {Math.floor(seconds / 60)}:
          {String(seconds % 60).padStart(2, '0')}

          <button
            type="button"
            onClick={stopRecording}
          >
            Stop &amp; preview
          </button>
        </div>
      )}

      <div className="private-composer-row">
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*,video/*,audio/*"
          hidden
          onChange={chooseFile}
        />

        <button
          type="button"
          className="private-icon-button"
          title="Attach photo, video or audio"
          aria-label="Attach photo, video or audio"
          disabled={locked}
          onClick={() => fileInputRef.current?.click()}
        >
          <ChatIcon name="attach" />
        </button>

        <textarea
          aria-label="Message"
          placeholder={t("Write a message…")}
          value={text}
          maxLength={4000}
          rows={2}
          disabled={locked}
          onChange={(event) => changedText(event.target.value)}
          onBlur={()=>onTyping?.(false)}
        />

        <button
          type="button"
          className="private-icon-button"
          title="Record voice message"
          aria-label="Record voice message"
          disabled={locked || Boolean(attachment)}
          onClick={startRecording}
        >
          <ChatIcon name="mic" />
        </button>

        <button
          type="submit"
          className="private-send-button"
          disabled={
            locked || (!text.trim() && !attachment)
          }
          aria-label={
            isSending ? 'Sending message' : 'Send message'
          }
        >
          <ChatIcon name="send" />
        </button>
      </div>

      <p
        className="private-composer-note"
        role="status"
      >
        {isSending
          ? 'Sending… Please wait.'
          : isPreparing
            ? 'Waiting for microphone permission…'
            : 'Photos 10 MB · Audio 20 MB · Video 50 MB · Voice recording up to 5 minutes'}
      </p>
    </form>
  )
}

export default function PrivateChat({ user, onSignedOut, unread = {} }) {
  const socketRef=useRef(null),lastTyping=useRef(0)
  const [typing,setTyping]=useState({})
  const [conversations, setConversations] = useState([])
  const [reply, setReply] = useState(null)
  const [selectedId, setSelectedId] = useState(null)
  const sendTyping=useCallback(active=>{const socket=socketRef.current;if(!socket?.connected||!selectedId)return;if(active&&Date.now()-lastTyping.current<2500)return;lastTyping.current=Date.now();socket.emit('private:typing',{conversationId:selectedId,active})},[selectedId])
  useEffect(()=>{const timer=setInterval(()=>setTyping(previous=>Object.fromEntries(Object.entries(previous).filter(([,until])=>until>Date.now()))),1000);return()=>clearInterval(timer)},[])
  const [histories, setHistories] = useState({})
  const [query, setQuery] = useState('')
  const [contacts, setContacts] = useState([])
  const [connected, setConnected] = useState(false)
  const [isSearching, setIsSearching] = useState(false)
  const [isOpening, setIsOpening] = useState(false)
  const [isLoadingHistory, setIsLoadingHistory] =
    useState(false)
  const [isLoadingOlder, setIsLoadingOlder] =
    useState(false)
  const [error, setError] = useState('')
  const [refreshVersion, setRefreshVersion] = useState(0)

  const receiptPendingRef = useRef(new Set())
  const feedRef = useRef(null)
  const stickToBottomRef = useRef(true)
  const lifecycleRef = useRef(0)
  const controllersRef = useRef(new Set())
  const openingRef = useRef(false)
  const olderRef = useRef(false)
  const signedOutRef = useRef(onSignedOut)

  useEffect(() => {
    signedOutRef.current = onSignedOut
  }, [onSignedOut])

  const request = useCallback(async (path, options = {}) => {
    const controller = new AbortController()
    controllersRef.current.add(controller)

    try {
      return await chatRequest(path, {
        ...options,
        signal: options.signal || controller.signal,
      })
    } catch (failure) {
      if (failure.status === 401) {
        signedOutRef.current?.()
      }

      throw failure
    } finally {
      controllersRef.current.delete(controller)
    }
  }, [])

  const applyReceipts = useCallback((conversationId, received) => {
    setHistories(previous => ({ ...previous, [conversationId]: {
      ...previous[conversationId], messages: mergeMessages(previous[conversationId]?.messages || [], received),
    } }))
  }, [])
  const acknowledge = useCallback(async (conversationId, ids, read) => {
    const pending = receiptPendingRef.current
    const available = ids.filter(id => !pending.has(`${read}:${id}`)).slice(0, 100)
    if (!available.length) return
    available.forEach(id => pending.add(`${read}:${id}`))
    try {
      const data = await request(`/api/private/conversations/${encodeURIComponent(conversationId)}/receipts`, { body: { ids: available, read } })
      applyReceipts(conversationId, data.messages)
    } catch (failure) {
      if (failure.name !== 'AbortError') setError(failure.message)
    } finally { available.forEach(id => pending.delete(`${read}:${id}`)) }
  }, [request, applyReceipts])

  useEffect(() => {
    for (const [id, history] of Object.entries(histories)) {
      const ids = (history.messages || []).filter(m => m.senderId !== user.id && !m.deliveredAt).map(m => m.id)
      if (ids.length) void acknowledge(id, ids, false)
    }
  }, [histories, user.id, acknowledge])

  useEffect(() => {
    const feed = feedRef.current
    if (!selectedId || !feed) return
    let timer
    const check = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (document.visibilityState === 'hidden' || !feed.getClientRects().length) return
        const frame = feed.getBoundingClientRect()
        const visible = new Set([...feed.querySelectorAll('[data-message-id]')].filter(el => {
          const box = el.getBoundingClientRect()
          return box.bottom > Math.max(frame.top, 0) && box.top < Math.min(frame.bottom, window.innerHeight)
            && box.right > 0 && box.left < window.innerWidth
        }).map(el => el.dataset.messageId))
        const ids = (histories[selectedId]?.messages || []).filter(m => m.senderId !== user.id && !m.readAt && visible.has(m.id)).map(m => m.id)
        if (ids.length) void acknowledge(selectedId, ids, true)
      }, 250)
    }
    check()
    feed.addEventListener('scroll', check)
    window.addEventListener('scroll', check)
    window.addEventListener('resize', check)
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    const observer = new ResizeObserver(check)
    observer.observe(feed)
    const intersections = typeof IntersectionObserver === 'function' ? new IntersectionObserver(check, { root: feed, threshold: 0 }) : null
    feed.querySelectorAll('[data-message-id]').forEach(element => intersections?.observe(element))
    window.addEventListener('focusin', check)
    return () => {
      clearTimeout(timer); observer.disconnect(); intersections?.disconnect()
      window.removeEventListener('focusin', check)
      feed.removeEventListener('scroll', check)
      window.removeEventListener('scroll', check)
      window.removeEventListener('resize', check)
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [selectedId, histories, conversations, isLoadingHistory, user.id, acknowledge])

  useEffect(() => {
    lifecycleRef.current += 1
    const lifecycle = lifecycleRef.current
    let active = true
    let listSequence = 0
    const controllers = controllersRef.current
    const socket = io({ autoConnect: false });socketRef.current=socket

    async function refresh() {
      const sequence = ++listSequence

      try {
        const data = await request(
          '/api/private/conversations',
        )

        if (!active || sequence !== listSequence) return

        const allowed = new Set(data.conversations.map(conversation => conversation.id))
        setConversations(data.conversations)
        setSelectedId(previous => allowed.has(previous) ? previous : null)
        setHistories(previous => Object.fromEntries(Object.entries(previous).filter(([id]) => allowed.has(id))))
        setError('')
        setRefreshVersion((previous) => previous + 1)
      } catch (failure) {
        if (active && failure.name !== 'AbortError') {
          setError(failure.message)
        }
      }
    }

    function onConnect() {
      setConnected(true)
      void refresh()
    }

    function onDisconnect() {
      if (active) setConnected(false)
    }

    function onMessage(data) {
      if (
        !active ||
        !data?.message ||
        !data?.conversation
      ) {
        return
      }

      const message = data.message
      const conversation = data.conversation

      if (
        message.conversationId !== conversation.id ||
        ![conversation.userA, conversation.userB].includes(
          user.id,
        )
      ) {
        return
      }

      setConversations((previous) =>
        mergeConversations(previous, [conversation]),
      )

      setHistories((previous) => ({
        ...previous,
        [conversation.id]: {
          ...previous[conversation.id],
          messages: mergeMessages(
            previous[conversation.id]?.messages || [],
            [message],
          ),
        },
      }))
    }

    function onFocus() {
      if (active) void refresh()
    }

    socket.on('connect', onConnect)
    socket.on('disconnect', onDisconnect)
    socket.on('connect_error', onDisconnect)
    function onReceipts(data) {
      if (active && data?.conversationId && Array.isArray(data.messages)) applyReceipts(data.conversationId, data.messages)
    }
    const onChanged=data=>{if(!active||!data?.conversationId||!Array.isArray(data.messages))return;applyReceipts(data.conversationId,data.messages);if(data.conversation)setConversations(previous=>previous.map(c=>c.id===data.conversation.id?data.conversation:c));setReply(previous=>{const updated=data.messages.find(m=>m.id===previous?.id);return updated?.deletedAt?null:updated||previous})}
    const onTyping=data=>{if(!active||data?.userId===user.id||typeof data?.conversationId!=='string')return;setTyping(previous=>({...previous,[data.conversationId]:data.active?Date.now()+5000:0}))}
    socket.on('private:changed',onChanged);socket.on('private:typing',onTyping)
    socket.on('private:receipts', onReceipts)
    socket.on('friends:changed', refresh)
    socket.on('private:message', onMessage)
    socket.connect()

    void refresh()
    window.addEventListener('focus', onFocus)

    return () => {
      active = false

      if (lifecycleRef.current === lifecycle) {
        lifecycleRef.current += 1
      }

      socket.off('connect', onConnect)
      socket.off('disconnect', onDisconnect)
      socket.off('connect_error', onDisconnect)
      socket.off('private:changed',onChanged);socket.off('private:typing',onTyping)
      if(socketRef.current===socket)socketRef.current=null
      socket.off('private:receipts', onReceipts)
      socket.off('friends:changed', refresh)
      socket.off('private:message', onMessage)
      socket.disconnect()
      window.removeEventListener('focus', onFocus)

      for (const controller of controllers) {
        controller.abort()
      }

      controllers.clear()
    }
  }, [request, user.id, applyReceipts])

  useEffect(() => {
    let active = true
    const controller = new AbortController()

    const timeout = setTimeout(async () => {
      setIsSearching(true)

      try {
        const data = await request(
          `/api/private/users?q=${encodeURIComponent(
            query.trim(),
          )}`,
          { signal: controller.signal },
        )

        if (active) setContacts(data.users)
      } catch (failure) {
        if (active && failure.name !== 'AbortError') {
          setError(failure.message)
        }
      } finally {
        if (active) setIsSearching(false)
      }
    }, 300)

    return () => {
      active = false
      clearTimeout(timeout)
      controller.abort()
    }
  }, [query, request, refreshVersion])

  useEffect(() => {
    if (!selectedId) return

    let active = true
    const controller = new AbortController()

    async function load() {
      setIsLoadingHistory(true)

      try {
        const data = await request(
          `/api/private/conversations/${encodeURIComponent(
            selectedId,
          )}/messages`,
          { signal: controller.signal },
        )

        if (!active) return

        setHistories((previous) => {
          const newest = data.messages.at(-1)

          const receivedDuringRequest = (
            previous[selectedId]?.messages || []
          ).filter(
            (message) =>
              newest &&
              (message.sentAt > newest.sentAt ||
                (message.sentAt === newest.sentAt &&
                  message.id > newest.id)),
          )

          return {
            ...previous,
            [selectedId]: {
              messages: mergeMessages(
                previous[selectedId]?.messages || [],
                mergeMessages(data.messages, receivedDuringRequest),
              ),
              loaded: true,
              hasMore: data.hasMore,
              nextBeforeId: data.nextBeforeId,
            },
          }
        })
      } catch (failure) {
        if (active && failure.name !== 'AbortError') {
          setError(failure.message)
        }
      } finally {
        if (active) setIsLoadingHistory(false)
      }
    }

    void load()

    return () => {
      active = false
      controller.abort()
    }
  }, [selectedId, refreshVersion, request])

  const selected = conversations.find(
    (conversation) => conversation.id === selectedId,
  )
  const history = histories[selectedId]
  const messages = history?.messages || []

  useEffect(() => {
    if (stickToBottomRef.current && feedRef.current) {
      feedRef.current.scrollTop =
        feedRef.current.scrollHeight
    }
  }, [selectedId, histories])

  async function openConversation(otherUserId) {
    if (openingRef.current) return

    openingRef.current = true
    setIsOpening(true)
    setError('')

    const lifecycle = lifecycleRef.current

    try {
      const data = await request(
        '/api/private/conversations',
        { body: { otherUserId } },
      )

      if (lifecycleRef.current !== lifecycle) return

      setConversations((previous) =>
        mergeConversations(previous, [data.conversation]),
      )
      stickToBottomRef.current = true
      setSelectedId(data.conversation.id)
    } catch (failure) {
      if (
        lifecycleRef.current === lifecycle &&
        failure.name !== 'AbortError'
      ) {
        setError(failure.message)
      }
    } finally {
      openingRef.current = false

      if (lifecycleRef.current === lifecycle) {
        setIsOpening(false)
      }
    }
  }

  async function changeMessage(message,body){const data=await request(`/api/private/conversations/${encodeURIComponent(message.conversationId)}/messages/${encodeURIComponent(message.id)}/change`,{body});applyReceipts(message.conversationId,data.messages);setRefreshVersion(v=>v+1)}
  async function sendMessage(conversationId, payload) {
    sendTyping(false)
    const lifecycle = lifecycleRef.current
    let body

    if (payload.file) {
      body = new FormData()
      body.append('clientId', payload.clientId)
      body.append('text', payload.text)
      if (payload.replyTo) body.append('replyTo', payload.replyTo)
      body.append('file', payload.file, payload.file.name)
    } else {
      body = {
        clientId: payload.clientId,
        text: payload.text,
        replyTo: payload.replyTo,
      }
    }

    const data = await request(
      `/api/private/conversations/${encodeURIComponent(
        conversationId,
      )}/${payload.file ? 'attachments' : 'messages'}`,
      { body },
    )

    if (lifecycleRef.current !== lifecycle) return

    stickToBottomRef.current = true

    setHistories((previous) => ({
      ...previous,
      [conversationId]: {
        ...previous[conversationId],
        messages: mergeMessages(
          previous[conversationId]?.messages || [],
          [data.message],
        ),
      },
    }))

    setConversations((previous) =>
      previous
        .map((conversation) =>
          conversation.id === conversationId
            ? mergeConversations(
                [conversation],
                [
                  {
                    ...conversation,
                    lastMessage: data.message,
                    updatedAt: data.message.sentAt,
                  },
                ],
              )[0]
            : conversation,
        )
        .sort(
          (a, b) =>
            b.updatedAt - a.updatedAt ||
            b.id.localeCompare(a.id),
        ),
    )
  }

  async function loadOlder() {
    if (
      olderRef.current ||
      !history?.hasMore ||
      !history.nextBeforeId
    ) {
      return
    }

    const id = selectedId
    const lifecycle = lifecycleRef.current
    olderRef.current = true
    setIsLoadingOlder(true)

    const feed = feedRef.current
    const height = feed?.scrollHeight || 0
    const top = feed?.scrollTop || 0
    stickToBottomRef.current = false

    try {
      const data = await request(
        `/api/private/conversations/${encodeURIComponent(
          id,
        )}/messages?beforeId=${encodeURIComponent(
          history.nextBeforeId,
        )}`,
      )

      if (lifecycleRef.current !== lifecycle) return

      setHistories((previous) => ({
        ...previous,
        [id]: {
          ...previous[id],
          messages: mergeMessages(
            previous[id]?.messages || [],
            data.messages,
          ),
          loaded: true,
          hasMore: data.hasMore,
          nextBeforeId: data.nextBeforeId,
        },
      }))

      requestAnimationFrame(() => {
        if (
          feed &&
          feedRef.current === feed &&
          feed.dataset.conversation === id
        ) {
          feed.scrollTop =
            top + feed.scrollHeight - height
        }
      })
    } catch (failure) {
      if (
        lifecycleRef.current === lifecycle &&
        failure.name !== 'AbortError'
      ) {
        setError(failure.message)
      }
    } finally {
      olderRef.current = false

      if (lifecycleRef.current === lifecycle) {
        setIsLoadingOlder(false)
      }
    }
  }

  return (
    <section
      className={`private-chat ${
        selected ? 'has-selection' : ''
      }`}
      aria-label="Private messages"
    >
      <aside className="private-sidebar">
        <div className="private-sidebar-heading">
          <div>
            <span className="private-eyebrow">
              YOUR CONVERSATIONS
            </span>
            <h2>{t("Messages")}</h2>
          </div>
          <ChatIcon name="chat" />
        </div>

        <label className="private-search">
          <ChatIcon name="search" />

          <input
            type="search"
            value={query}
            onChange={(event) =>
              setQuery(event.target.value)
            }
            placeholder={t("Find a friend…")}
            aria-label="Find an accepted friend"
          />
        </label>

        <p
          className={`private-connection ${
            connected ? 'is-connected' : ''
          }`}
          role="status"
        >
          {connected
            ? 'Connected · Live messages'
            : 'Reconnecting · You can still try sending'}
        </p>

        <div className="private-conversation-list">
          <h3>Conversations</h3>

          {!conversations.length && (
            <p className="private-muted">
              Choose a friend below to start chatting.
            </p>
          )}

          {conversations.map((conversation) => (
            <button
              key={conversation.id}
              type="button"
              className={`private-person ${
                selectedId === conversation.id
                  ? 'is-active'
                  : ''
              }`}
              aria-pressed={
                selectedId === conversation.id
              }
              onClick={() => {
                stickToBottomRef.current = true
                setSelectedId(conversation.id)
                setError('')
              }}
            >
              <Avatar user={conversation.otherUser} />

              <span className="private-person-copy">
                <strong>
                  {conversation.otherUser.displayName}
                </strong>

                <span>
                  {previewText(conversation.lastMessage)} {unread[conversation.id] > 0 && <span className="social-badge">{unread[conversation.id]} unread</span>}
                </span>
              </span>
            </button>
          ))}

          <h3>{t("Friends")}</h3>

          {isSearching && (
            <p
              className="private-muted"
              role="status"
            >
              Searching…
            </p>
          )}

          {!isSearching && !contacts.length && (
            <p className="private-muted">
              No matching friends. Add someone in the Friends tab first.
            </p>
          )}

          {contacts.map((person) => (
            <button
              key={person.id}
              type="button"
              className="private-person"
              disabled={isOpening}
              onClick={() => openConversation(person.id)}
            >
              <Avatar user={person} />

              <span className="private-person-copy">
                <strong>{person.displayName}</strong>
                <span>@{person.username}</span>
              </span>
            </button>
          ))}
        </div>
      </aside>

      <div className="private-thread">
        {selected ? (
          <>
            <header className="private-thread-heading">
              <button
                type="button"
                className="private-back-button"
                aria-label="Back to conversations"
                onClick={() => setSelectedId(null)}
              >
                <ChatIcon name="back" />
              </button>

              <Avatar user={selected.otherUser} />

              <div>
                <h2>
                  {selected.otherUser.displayName}
                </h2>
                <p>
                  @{selected.otherUser.username} · Saved
                  conversation
                </p>
              </div>
            </header>

            {error && (
              <p
                className="private-error"
                role="alert"
              >
                {error}
              </p>
            )}

            <div
              className="private-feed"
              ref={feedRef}
              data-conversation={selectedId}
              onScroll={(event) => {
                const el = event.currentTarget

                stickToBottomRef.current =
                  el.scrollHeight -
                    el.scrollTop -
                    el.clientHeight <
                  100
              }}
            >
              {history?.hasMore && (
                <button
                  type="button"
                  className="private-load-older"
                  disabled={isLoadingOlder}
                  onClick={loadOlder}
                >
                  {isLoadingOlder
                    ? 'Loading…'
                    : 'Load older messages'}
                </button>
              )}

              {isLoadingHistory && (
                <p
                  className="private-muted"
                  role="status"
                >
                  Loading messages…
                </p>
              )}

              {!isLoadingHistory &&
                !messages.length && (
                  <div className="private-empty">
                    <ChatIcon name="chat" />
                    <h3>
                      Your conversation starts here.
                    </h3>
                    <p>
                      Send a message, photo, video or
                      voice note.
                    </p>
                  </div>
                )}

              {messages.map((message, index) => {
                const day = new Date(
                  message.sentAt,
                ).toLocaleDateString()

                const previousDay =
                  index > 0
                    ? new Date(
                        messages[index - 1].sentAt,
                      ).toLocaleDateString()
                    : null

                return (
                  <div key={message.id}>
                    {day !== previousDay && (
                      <div className="private-day">
                        <span>{day}</span>
                      </div>
                    )}

                    <ChatMessage
                      message={message}
                      mine={message.senderId === user.id}
                      onChange={changeMessage}
                      onReply={message => { setReply(message); document.querySelector('.private-composer textarea')?.focus() }}
                      userId={user.id}
                      peerName={selected.otherUser.displayName}
                    />
                  </div>
                )
              })}
            </div>

            {Boolean(typing[selectedId]) && <p className="typing-indicator" role="status">{selected.otherUser.displayName} is typing…</p>}
            <ChatComposer
              key={selectedId}
              conversationId={selectedId}
              onSend={sendMessage}
              onTyping={sendTyping}
              reply={reply?.conversationId === selectedId ? reply : null}
              onClearReply={() => setReply(null)}
              userId={user.id}
              peerName={selected.otherUser.displayName}
            />
          </>
        ) : (
          <div className="private-empty">
            <ChatIcon name="chat" />
            <h2>
              A little closer, one message at a time.
            </h2>
            <p>
              Choose a conversation or find a friend to
              begin.
            </p>

            {error && (
              <p
                className="private-error"
                role="alert"
              >
                {error}
              </p>
            )}
          </div>
        )}
      </div>
    </section>
  )
}