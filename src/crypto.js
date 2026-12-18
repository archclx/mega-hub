import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto'

export const deriveKey = secret => scryptSync(secret, 'mega-hub', 32)

// AES-256-GCM, stored as base64(iv | tag | ciphertext)
export function encrypt (key, text) {
  if (text == null || text === '') return null
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', key, iv)
  const data = Buffer.concat([c.update(text, 'utf8'), c.final()])
  return Buffer.concat([iv, c.getAuthTag(), data]).toString('base64')
}

export function decrypt (key, blob) {
  if (blob == null) return null
  const b = Buffer.from(blob, 'base64')
  const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12))
  d.setAuthTag(b.subarray(12, 28))
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8')
}
