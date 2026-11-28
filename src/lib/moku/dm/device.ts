import type { DmDeviceIdentity, DmEnvelope } from './types';

const databaseName = 'moku-inbox';
const storeName = 'device';

function openDevice(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('This browser could not open encrypted Inbox storage.'));
    request.onblocked = () => reject(new Error('Close other Moku tabs and try again.'));
  });
}

async function deviceOperation<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const database = await openDevice();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(storeName, mode);
      const request = run(transaction.objectStore(storeName));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(new Error('This browser could not save or read encrypted Inbox storage.'));
      transaction.onerror = () => reject(new Error('This browser could not save or read encrypted Inbox storage.'));
    });
  } finally {
    database.close();
  }
}

export function loadDeviceIdentity(accountId: string) {
  return deviceOperation<DmDeviceIdentity | undefined>('readonly', (store) => store.get(`identity:${accountId}`));
}

export function saveDeviceIdentity(identity: DmDeviceIdentity) {
  return deviceOperation('readwrite', (store) => store.put(identity, `identity:${identity.userId}`));
}

export function loadSafetyPin(accountId: string, peerId: string) {
  return deviceOperation<string | undefined>('readonly', (store) => store.get(`pin:${accountId}:${peerId}`));
}

export function saveSafetyPin(accountId: string, peerId: string, code: string) {
  return deviceOperation('readwrite', (store) => store.put(code, `pin:${accountId}:${peerId}`));
}

function outboxPrefix(accountId: string, threadId: string) {
  return `outbox:${accountId}:${threadId}:`;
}

export function loadOutbox(accountId: string, threadId: string) {
  const prefix = outboxPrefix(accountId, threadId);
  return deviceOperation<DmEnvelope[]>('readonly', (store) => store.getAll(IDBKeyRange.bound(prefix, `${prefix}\uffff`)));
}

export function retainEnvelope(envelope: DmEnvelope) {
  const prefix = outboxPrefix(envelope.senderId, envelope.threadId);
  return deviceOperation('readwrite', (store) => store.put(envelope, `${prefix}${envelope.clientId}`));
}

export function discardEnvelope(envelope: DmEnvelope) {
  const prefix = outboxPrefix(envelope.senderId, envelope.threadId);
  return deviceOperation('readwrite', (store) => store.delete(`${prefix}${envelope.clientId}`));
}
