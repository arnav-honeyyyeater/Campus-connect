import { webcrypto } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createIdentity, decryptMessage, encryptMessage, fromBase64Url, generateRecoveryPhrase,
  recoverIdentity, safetyCode, toBase64Url,
} from './crypto';

describe('encrypted Inbox', () => {
  const firstAccount = '0f604129-8c01-4c5a-a748-010000000001';
  const secondAccount = '0f604129-8c01-4c5a-a748-010000000002';
  const thirdAccount = '0f604129-8c01-4c5a-a748-010000000003';
  const firstThread = 'db604129-8c01-4c5a-a748-010000000001';
  let firstPhrase: string;
  let secondPhrase: string;
  let alice: Awaited<ReturnType<typeof createIdentity>>;
  let bob: Awaited<ReturnType<typeof createIdentity>>;
  let outsider: Awaited<ReturnType<typeof createIdentity>>;

  beforeAll(async () => {
    vi.stubGlobal('crypto', webcrypto);
    firstPhrase = generateRecoveryPhrase();
    secondPhrase = generateRecoveryPhrase();
    [alice, bob, outsider] = await Promise.all([
      createIdentity(firstAccount, firstPhrase),
      createIdentity(secondAccount, secondPhrase),
      createIdentity(thirdAccount, generateRecoveryPhrase()),
    ]);
  });

  afterAll(() => vi.unstubAllGlobals());

  it('round-trips both directions without putting plaintext in the envelope', async () => {
    const text = 'hello from the library 🌿';
    const sent = await encryptMessage(text, firstThread, alice.device, bob.identity);
    const reply = await encryptMessage(text, firstThread, bob.device, alice.identity);
    expect(JSON.stringify(sent)).not.toContain(text);
    expect(fromBase64Url(sent.iv)).toHaveLength(12);
    expect(reply.iv).not.toBe(sent.iv);
    expect(await decryptMessage(sent, bob.device, alice.identity)).toBe(text);
    expect(await decryptMessage(sent, alice.device, bob.identity)).toBe(text);
    expect(await decryptMessage(reply, alice.device, bob.identity)).toBe(text);
    await expect(decryptMessage(sent, outsider.device, alice.identity)).rejects.toThrow();
  });

  it('rejects tampered ciphertext, context, sender, recipient and nonce', async () => {
    const sent = await encryptMessage('authenticated content', firstThread, alice.device, bob.identity);
    const broken = fromBase64Url(sent.ciphertext);
    broken[0] ^= 1;
    const changes = [
      { ciphertext: toBase64Url(broken) },
      { threadId: crypto.randomUUID() },
      { clientId: crypto.randomUUID() },
      { senderId: outsider.device.userId },
      { recipientKeyId: outsider.device.keyId },
      { iv: toBase64Url(crypto.getRandomValues(new Uint8Array(12))) },
    ];
    for (const change of changes) {
      await expect(decryptMessage({ ...sent, ...change }, bob.device, alice.identity)).rejects.toThrow();
    }
  });

  it('restores history with the saved phrase and keeps the working key nonextractable', async () => {
    expect(firstPhrase).toMatch(/^(?:[A-Z2-7]{4}-){7}[A-Z2-7]{4}$/);
    const restored = await recoverIdentity(alice.identity, alice.device.userId, firstPhrase.toLowerCase().replaceAll('-', ' '));
    expect(restored.keyId).toBe(alice.device.keyId);
    expect(restored.publicKey).toBe(alice.device.publicKey);
    expect(restored.privateKey.extractable).toBe(false);
    await expect(crypto.subtle.exportKey('pkcs8', restored.privateKey)).rejects.toThrow();
    const sent = await encryptMessage('old history', firstThread, bob.device, alice.identity);
    expect(await decryptMessage(sent, restored, bob.identity)).toBe('old history');
  });

  it('rejects a wrong recovery phrase, another account, and a retagged key', async () => {
    await expect(recoverIdentity(alice.identity, firstAccount, secondPhrase)).rejects.toThrow('Could not unlock');
    await expect(recoverIdentity(alice.identity, secondAccount, firstPhrase)).rejects.toThrow('does not match');
    await expect(recoverIdentity({ ...alice.identity, publicKey: bob.identity.publicKey }, firstAccount, firstPhrase)).rejects.toThrow('Could not unlock');
  });

  it('makes the safety code symmetric and binds both accounts and keys', async () => {
    const code = await safetyCode(alice.identity, bob.identity);
    expect(code).toMatch(/^(?:[0-9A-F]{4} ){7}[0-9A-F]{4}$/);
    expect(await safetyCode(bob.identity, alice.identity)).toBe(code);
    expect(await safetyCode(alice.identity, { ...bob.identity, publicKey: outsider.identity.publicKey })).not.toBe(code);
    expect(await safetyCode({ ...alice.identity, userId: thirdAccount }, bob.identity)).not.toBe(code);
  });
});
