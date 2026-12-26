import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

export function keyId(key) {
  return createHash('sha256').update(key).digest('hex').slice(0, 8);
}

function aadFor(billTo, slot) {
  return Buffer.from(`${billTo}\n${slot}`, 'utf8');
}

export function seal(key, plaintext, { billTo, slot }) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(aadFor(billTo, slot));
  const ciphertext = Buffer.concat([c.update(String(plaintext), 'utf8'), c.final()]);
  return { ciphertext, iv, tag: c.getAuthTag(), keyId: keyId(key) };
}

export function open(key, { ciphertext, iv, tag }, { billTo, slot }) {
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv));
  d.setAAD(aadFor(billTo, slot));
  d.setAuthTag(Buffer.from(tag));
  return Buffer.concat([d.update(Buffer.from(ciphertext)), d.final()]).toString('utf8');
}

export function suffixOf(secret) {
  const s = String(secret || '');
  return s.length > 8 ? s.slice(-4) : '';
}
