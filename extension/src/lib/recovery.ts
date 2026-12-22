import { b64, unb64 } from "./crypto"

const SHARE_COUNT = 5
const THRESHOLD = 3
const SECRET_BYTES = 64
export type RecoverySlot = "real" | "decoy"

function multiply(a: number, b: number): number {
  let product = 0
  for (let bit = 0; bit < 8; bit++) {
    if (b & 1) product ^= a
    const high = a & 0x80
    a = (a << 1) & 0xff
    if (high) a ^= 0x1b
    b >>>= 1
  }
  return product
}

function divide(a: number, b: number): number {
  if (!b) throw new Error("Invalid recovery shares.")
  let result = 1, exponent = 254, base = b
  while (exponent) {
    if (exponent & 1) result = multiply(result, base)
    base = multiply(base, base)
    exponent >>>= 1
  }
  return multiply(a, result)
}

export function splitRecoverySecret(secret: Uint8Array, slot: RecoverySlot = "real"): string[] {
  if (secret.length !== SECRET_BYTES) throw new Error("Recovery secret must be 64 bytes.")
  const coefficients = crypto.getRandomValues(new Uint8Array(SECRET_BYTES * (THRESHOLD - 1)))
  const shares: string[] = []
  for (let x = 1; x <= SHARE_COUNT; x++) {
    const bytes = new Uint8Array(SECRET_BYTES + 1)
    bytes[0] = x
    for (let i = 0; i < SECRET_BYTES; i++) {
      const a = coefficients[i * 2]!
      const b = coefficients[i * 2 + 1]!
      bytes[i + 1] = secret[i]! ^ multiply(a, x) ^ multiply(b, multiply(x, x))
    }
    shares.push(`vk1${slot === "decoy" ? "d" : "r"}.${x}.${b64(bytes)}`)
  }
  coefficients.fill(0)
  return shares
}

export function combineRecoveryShares(shares: string[]): Uint8Array {
  if (shares.length < THRESHOLD) throw new Error("Enter at least 3 recovery shares.")
  const parsed = shares.slice(0, THRESHOLD).map((share) => {
    const match = /^vk1([rd])\.([1-5])\.([A-Za-z0-9+/]+=*)$/.exec(share.trim())
    if (!match) throw new Error("A recovery share is invalid.")
    const x = Number(match[2])
    const bytes = unb64(match[3]!)
    if (bytes.length !== SECRET_BYTES + 1 || bytes[0] !== x) throw new Error("A recovery share is invalid.")
    return { slot: match[1] === "d" ? "decoy" as const : "real" as const, x, bytes: bytes.subarray(1) }
  })
  if (new Set(parsed.map(({ slot }) => slot)).size !== 1) throw new Error("Use shares from one recovery set.")
  if (new Set(parsed.map(({ x }) => x)).size !== THRESHOLD) throw new Error("Use three different recovery shares.")

  const secret = new Uint8Array(SECRET_BYTES)
  for (let i = 0; i < SECRET_BYTES; i++) {
    let value = 0
    for (const share of parsed) {
      let basis = 1
      for (const other of parsed) {
        if (other.x !== share.x) basis = multiply(basis, divide(other.x, other.x ^ share.x))
      }
      value ^= multiply(share.bytes[i]!, basis)
    }
    secret[i] = value
  }
  return secret
}

export async function createRecoveryShares(key: CryptoKey, slot: RecoverySlot = "real") {
  const rawKey = new Uint8Array(await crypto.subtle.exportKey("raw", key))
  const recoveryProof = crypto.getRandomValues(new Uint8Array(32))
  const secret = new Uint8Array(SECRET_BYTES)
  secret.set(rawKey)
  secret.set(recoveryProof, 32)
  const shares = splitRecoverySecret(secret, slot)
  secret.fill(0)
  rawKey.fill(0)
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", recoveryProof))
  const recoveryVerifier = [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("")
  recoveryProof.fill(0)
  return { shares, recoveryVerifier }
}

export async function recoverKeyAndProof(shares: string[]) {
  const secret = combineRecoveryShares(shares)
  const slot: RecoverySlot = shares[0]?.trim().startsWith("vk1d.") ? "decoy" : "real"
  const keyBytes = Uint8Array.from(secret.subarray(0, 32))
  const proofBytes = Uint8Array.from(secret.subarray(32))
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", true, ["encrypt", "decrypt"])
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", proofBytes))
  const recoveryProof = [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("")
  keyBytes.fill(0)
  proofBytes.fill(0)
  secret.fill(0)
  return { key, recoveryProof, slot }
}
