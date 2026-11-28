'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { ChevronLeft, LockKeyhole, Send } from 'lucide-react';
import { inboxApi, inboxError } from '@/lib/moku/dm/client';
import { decryptMessage, encryptMessage, safetyCode } from '@/lib/moku/dm/crypto';
import { discardEnvelope, loadOutbox, loadSafetyPin, retainEnvelope, saveSafetyPin } from '@/lib/moku/dm/device';
import type { DmDeviceIdentity, DmEnvelope, DmMessage, DmPublicIdentity, DmThread } from '@/lib/moku/dm/types';
import styles from './inbox.module.css';

type DecryptedMessage = DmMessage & { text: string | null };

function timeLabel(timestamp: string) {
  return new Date(timestamp).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function Conversation({ thread, device, refresh, delivered, close }: {
  thread: DmThread;
  device: DmDeviceIdentity;
  refresh: number;
  delivered?: DmMessage;
  close: () => void;
}) {
  const peerUserId = thread.peer.identity?.userId;
  const peerKeyId = thread.peer.identity?.keyId;
  const peerPublicKey = thread.peer.identity?.publicKey;
  const peer = useMemo(() => peerUserId && peerKeyId && peerPublicKey
    ? { userId: peerUserId, keyId: peerKeyId, publicKey: peerPublicKey } : null, [peerUserId, peerKeyId, peerPublicKey]);
  const [trust, setTrust] = useState<{ code: string; verified: boolean; changed: boolean } | null>(null);
  const [issue, setIssue] = useState('');
  const [showCode, setShowCode] = useState(false);
  const [verifying, setVerifying] = useState(false);

  useEffect(() => {
    if (!peer) return;
    let active = true;
    Promise.all([safetyCode(device, peer), loadSafetyPin(device.userId, peer.userId)]).then(([code, pin]) => {
      if (active) setTrust({ code, verified: pin === code, changed: Boolean(pin && pin !== code) });
    }).catch((error) => { if (active) setIssue(inboxError(error)); });
    return () => { active = false; };
  }, [device, peer]);

  async function verify() {
    if (!trust || !peer || verifying) return;
    setVerifying(true);
    setIssue('');
    try {
      await saveSafetyPin(device.userId, peer.userId, trust.code);
      setTrust({ ...trust, verified: true, changed: false });
      setShowCode(false);
    } catch (error) {
      setIssue(inboxError(error));
    } finally {
      setVerifying(false);
    }
  }

  return (
    <section className={styles.conversation} aria-label={`Conversation with ${thread.peer.displayName}`}>
      <header className={styles.conversationHead}>
        <button type="button" className={styles.back} onClick={close} aria-label="Back to conversations"><ChevronLeft aria-hidden size={22} /></button>
        <div>
          <h2><Link href={`/u/${thread.peer.username}`}>{thread.peer.displayName}</Link></h2>
          <p>@{thread.peer.username}</p>
        </div>
        {trust?.verified && <button type="button" className={styles.verified} aria-expanded={showCode}
          onClick={() => setShowCode(!showCode)}><LockKeyhole aria-hidden size={14} /> Verified</button>}
      </header>
      {issue && <p role="alert" className="moku-error">{issue}</p>}
      {!peer ? <p className={styles.notice}>This member needs to set up Inbox before you can exchange messages.</p>
        : !trust ? <p className={styles.notice} role="status">Checking safety code…</p>
        : (!trust.verified || showCode) && (
          <div className={styles.safety}>
            <h3>{trust.changed ? 'Safety code changed' : 'Safety code'}</h3>
            <p>{trust.verified ? 'You verified this code on this browser.'
              : 'Compare this code in person or on a trusted call. Continue only if all eight groups match.'}</p>
            <output className={styles.code}>{trust.code}</output>
            {!trust.verified && <button type="button" className="moku-button moku-button--primary" disabled={verifying}
              onClick={() => void verify()}>The codes match</button>}
          </div>
        )}
      {peer && trust?.verified && <MessagePane threadId={thread.id} device={device} peer={peer} refresh={refresh} delivered={delivered} />}
    </section>
  );
}

function MessagePane({ threadId, device, peer, refresh, delivered }: {
  threadId: string;
  device: DmDeviceIdentity;
  peer: DmPublicIdentity;
  refresh: number;
  delivered?: DmMessage;
}) {
  const [messages, setMessages] = useState<DecryptedMessage[]>([]);
  const [pending, setPending] = useState<DmEnvelope[]>([]);
  const [draft, setDraft] = useState('');
  const [issue, setIssue] = useState('');
  const [loadIssue, setLoadIssue] = useState('');
  const [loading, setLoading] = useState(true);
  const [older, setOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [sending, setSending] = useState(false);
  const cursor = useRef<number | null>(null);
  const syncing = useRef(false);
  const resync = useRef(false);
  const scroll = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);

  const put = useCallback((opened: DecryptedMessage[]) => {
    setMessages((current) => {
      const merged = new Map(current.map((message) => [message.seq, message]));
      opened.forEach((message) => merged.set(message.seq, message));
      return Array.from(merged.values()).sort((left, right) => left.seq - right.seq);
    });
    const acknowledged = opened.filter((message) => message.senderId === device.userId && message.text !== null);
    const ids = new Set(acknowledged.map((message) => message.clientId));
    setPending((current) => current.filter((envelope) => !ids.has(envelope.clientId)));
    void Promise.allSettled(acknowledged.map(discardEnvelope));
  }, [device.userId]);

  const merge = useCallback(async (page: DmMessage[]) => {
    const opened = await Promise.all(page.map(async (message) => ({
      ...message,
      text: await decryptMessage(message, device, peer).catch(() => null),
    })));
    put(opened);
  }, [device, peer, put]);

  const sync = useCallback(async () => {
    if (syncing.current) {
      resync.current = true;
      return;
    }
    syncing.current = true;
    try {
      do {
        resync.current = false;
        const initial = cursor.current === null;
        let page = await inboxApi.messages(threadId, cursor.current === null ? undefined : { after: cursor.current });
        await merge(page.messages);
        cursor.current = page.messages.at(-1)?.seq ?? cursor.current ?? 0;
        if (initial) setOlder(page.hasMore);
        while (!initial && page.hasMore) {
          page = await inboxApi.messages(threadId, { after: cursor.current });
          await merge(page.messages);
          cursor.current = page.messages.at(-1)?.seq ?? cursor.current;
        }
        setLoadIssue('');
      } while (resync.current);
    } catch (error) {
      setLoadIssue(inboxError(error));
    } finally {
      syncing.current = false;
      setLoading(false);
    }
  }, [merge, threadId]);

  useEffect(() => { void sync(); }, [refresh, sync]);

  useEffect(() => {
    if (!delivered || delivered.threadId !== threadId || (cursor.current !== null && delivered.seq <= cursor.current)) return;
    if (syncing.current || cursor.current === null || delivered.seq !== cursor.current + 1) {
      void sync();
      return;
    }
    syncing.current = true;
    void decryptMessage(delivered, device, peer).then((text) => {
      put([{ ...delivered, text }]);
      cursor.current = delivered.seq;
    }).catch(() => {
      resync.current = true;
    }).finally(() => {
      syncing.current = false;
      if (resync.current) void sync();
    });
  }, [delivered, device, peer, put, sync, threadId]);

  useEffect(() => {
    let active = true;
    loadOutbox(device.userId, threadId).then((items) => { if (active) setPending(items); })
      .catch((error) => { if (active) setIssue(inboxError(error)); });
    return () => { active = false; };
  }, [device.userId, threadId]);

  useEffect(() => {
    if (atBottom.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [messages]);

  async function fetchOlder() {
    const first = messages[0];
    if (!first || loadingOlder) return;
    setLoadingOlder(true);
    setLoadIssue('');
    atBottom.current = false;
    const node = scroll.current;
    const previousHeight = node?.scrollHeight ?? 0;
    try {
      const page = await inboxApi.messages(threadId, { before: first.seq });
      await merge(page.messages);
      setOlder(page.hasMore);
      requestAnimationFrame(() => {
        if (node) node.scrollTop += node.scrollHeight - previousHeight;
      });
    } catch (error) {
      setLoadIssue(inboxError(error));
    } finally {
      setLoadingOlder(false);
    }
  }

  async function deliver(envelope: DmEnvelope) {
    const { message } = await inboxApi.send(envelope);
    atBottom.current = true;
    await merge([message]);
    void sync();
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending || !draft.trim()) return;
    setSending(true);
    setIssue('');
    try {
      const envelope = await encryptMessage(draft, threadId, device, peer);
      await retainEnvelope(envelope);
      setPending((current) => [...current, envelope]);
      setDraft('');
      await deliver(envelope);
    } catch (error) {
      setIssue(inboxError(error));
    } finally {
      setSending(false);
    }
  }

  async function retry(envelope: DmEnvelope) {
    if (sending) return;
    setSending(true);
    setIssue('');
    try {
      await deliver(envelope);
    } catch (error) {
      setIssue(inboxError(error));
    } finally {
      setSending(false);
    }
  }

  async function remove(envelope: DmEnvelope) {
    try {
      await discardEnvelope(envelope);
      setPending((current) => current.filter((item) => item.clientId !== envelope.clientId));
    } catch (error) {
      setIssue(inboxError(error));
    }
  }

  return (
    <>
      {loadIssue && <div className={styles.loadIssue} role="alert"><span>{loadIssue}</span>
        <button type="button" className="moku-button" onClick={() => void sync()}>Retry</button></div>}
      <div ref={scroll} className={styles.messages} onScroll={(event) => {
        const node = event.currentTarget;
        atBottom.current = node.scrollHeight - node.clientHeight - node.scrollTop < 40;
      }}>
        {older && <button type="button" className={`moku-button ${styles.older}`} disabled={loadingOlder}
          onClick={() => void fetchOlder()}>{loadingOlder ? 'Loading…' : 'Load earlier messages'}</button>}
        {loading ? <p className={styles.notice} role="status">Loading messages…</p>
          : !messages.length && !loadIssue && <p className={styles.notice}>Send the first encrypted message.</p>}
        <ol className={styles.messageList} aria-label="Messages">
          {messages.map((message) => <li key={message.seq} className={message.senderId === device.userId ? styles.mine : styles.theirs}>
            <p>{message.text ?? 'This message could not be decrypted.'}</p>
            <time dateTime={message.createdAt}><span className={styles.visuallyHidden}>{message.senderId === device.userId ? 'You, ' : 'Received, '}</span>{timeLabel(message.createdAt)}</time>
          </li>)}
        </ol>
      </div>
      {pending.length > 0 && <ul className={styles.outbox} aria-label="Messages waiting to send">
        {pending.map((envelope) => <li key={envelope.clientId}>
          <span>{sending ? 'Sending encrypted message…' : 'Encrypted message waiting to send'}</span>
          <button type="button" disabled={sending} onClick={() => void retry(envelope)}>Retry</button>
          <button type="button" disabled={sending} onClick={() => void remove(envelope)}>Remove from queue</button>
        </li>)}
      </ul>}
      {issue && <p className="moku-error" role="alert">{issue}</p>}
      <form className={styles.composer} onSubmit={send}>
        <label className={styles.visuallyHidden} htmlFor="encrypted-message">Encrypted message</label>
        <textarea id="encrypted-message" className="moku-input" rows={2} maxLength={2000}
          placeholder="Write an encrypted message" value={draft} onChange={(event) => setDraft(event.target.value)} />
        <button type="submit" className="moku-button moku-button--primary" disabled={!draft.trim() || sending}>
          <Send size={15} aria-hidden /> <span>Send</span>
        </button>
      </form>
    </>
  );
}
