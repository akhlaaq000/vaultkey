import type { Cipher } from "./types"
import { WORDLIST } from "./wordlist"

const enc = new TextEncoder(), dec = new TextDecoder()
export const ITER = 600_000

export const b64 = (buf: ArrayBuffer | Uint8Array): string => {
  const u = new Uint8Array(buf); let s = ""
  for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192))
  return btoa(s)
}
export const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("")

/**
 * Master password --PBKDF2(600k)--> master secret --HKDF--> { encKey (never leaves device), authHash (sent to server) }
 * The server can't derive the encryption key from authHash, so it can never read the vault.
 */
export async function deriveKeys(email: string, password: string) {
  const salt = await crypto.subtle.digest("SHA-256", enc.encode("vaultkey:" + email.trim().toLowerCase()))
  const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"])
  const master = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: ITER, hash: "SHA-256" }, base, 256)
  const hk = await crypto.subtle.importKey("raw", master, "HKDF", false, ["deriveBits", "deriveKey"])
  const p = (info: string) => ({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: enc.encode(info) })
  const key = await crypto.subtle.deriveKey(p("vaultkey-enc"), hk, { name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"])
  const authHash = hex(await crypto.subtle.deriveBits(p("vaultkey-auth"), hk, 256))
  return { key, authHash }
}

export async function encrypt(key: CryptoKey, data: unknown): Promise<Cipher> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(JSON.stringify(data)))
  return { iv: b64(iv), ct: b64(ct) }
}
export async function decrypt<T>(key: CryptoKey, c: Cipher): Promise<T> {
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(c.iv) }, key, unb64(c.ct))
  return JSON.parse(dec.decode(pt)) as T
}
export const exportKey = async (k: CryptoKey) => b64(await crypto.subtle.exportKey("raw", k))
export const importKey = (s: string) => crypto.subtle.importKey("raw", unb64(s), "AES-GCM", true, ["encrypt", "decrypt"])

export async function createDecoySeed() {
  const rawKey = crypto.getRandomValues(new Uint8Array(32))
  const key = await crypto.subtle.importKey("raw", rawKey, "AES-GCM", true, ["encrypt", "decrypt"])
  rawKey.fill(0)
  return { blob: await encrypt(key, []) }
}

// ---------- generator & strength ----------
function randInt(max: number) {
  if (!Number.isSafeInteger(max) || max < 1) throw new RangeError("max must be a positive safe integer")
  const lim = Math.floor(0x100000000 / max) * max, a = new Uint32Array(1)
  do crypto.getRandomValues(a); while (a[0]! >= lim)
  return a[0]! % max
}
export const SETS = {
  lower: "abcdefghijklmnopqrstuvwxyz",
  upper: "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
  digits: "0123456789",
  symbols: "!@#$%^&*()-_=+[]{};:,.?/~"
} as const
type CharacterType = keyof typeof SETS
type MinimumKey = "minLower" | "minUpper" | "minDigits" | "minSymbols"
export interface GenOpts {
  length: number
  lower: boolean
  upper: boolean
  digits: boolean
  symbols: boolean
  minLower: number
  minUpper: number
  minDigits: number
  minSymbols: number
  symbolSet: string
  startsWith: string
  endsWith: string
  excludeSimilar: boolean
  exclude: string
  allowedChars?: string
  pattern?: string
}
export interface PhraseOpts {
  wordCount: number
  separator: "-" | "." | "_" | " " | ""
  capitalize: boolean
  addDigit: boolean
}
export interface GenerationResult {
  value: string
  error?: string
  randomLength: number
  poolSize: number
}

const SIMILAR = new Set(Array.from("0Oo1lI|"))
const MIN_KEYS: Record<CharacterType, MinimumKey> = {
  lower: "minLower",
  upper: "minUpper",
  digits: "minDigits",
  symbols: "minSymbols"
}

export function generatePassword(o: GenOpts): GenerationResult {
  const start = Array.from(o.startsWith), end = Array.from(o.endsWith)
  const availableLength = o.length - start.length - end.length
  const error = (message: string): GenerationResult => ({ value: "", error: message, randomLength: 0, poolSize: 0 })
  if (!Number.isInteger(o.length) || o.length < 1 || o.length > 128) return error("Length must be between 1 and 128.")
  if (availableLength < 0) return error("The start and end text exceed the selected length.")

  const excluded = new Set([...Array.from(o.exclude), ...(o.excludeSimilar ? SIMILAR : [])])
  const allowed = o.allowedChars === undefined ? undefined : new Set(Array.from(o.allowedChars))
  const selected = (Object.keys(SETS) as CharacterType[]).filter((type) => o[type])
  const sets = new Map<CharacterType, string[]>()
  for (const type of selected) {
    const raw = type === "symbols" ? o.symbolSet : SETS[type]
    const chars = Array.from(new Set(Array.from(raw))).filter((char) => !excluded.has(char) && (!allowed || allowed.has(char)))
    sets.set(type, chars)
  }
  const minimumTotal = selected.reduce((total, type) => total + o[MIN_KEYS[type]], 0)
  if (minimumTotal > availableLength) return error("Minimum character counts exceed the available password length.")
  for (const type of selected) {
    const minimum = o[MIN_KEYS[type]]
    const chars = sets.get(type) ?? []
    if (!Number.isInteger(minimum) || minimum < 0 || minimum > 10) return error("Minimum counts must be between 0 and 10.")
    if (minimum > 0 && !chars.length) return error(`No allowed ${type} characters are available to meet its minimum count.`)
  }
  const pool = Array.from(new Set(selected.flatMap((type) => sets.get(type) ?? [])))
  if (!pool.length) return error("The selected character pool is empty after exclusions.")

  let pattern: RegExp | undefined
  if (o.pattern) {
    if (!/^\^?\[[^\]]+\](?:\{\d+(?:,\d*)?\}|[+*?])?\$?$/.test(o.pattern)) {
      return error("This site's password pattern is too complex to apply safely.")
    }
    try { pattern = new RegExp(`^(?:${o.pattern})$`) }
    catch { return error("This site's password pattern is invalid.") }
  }

  for (let attempt = 0; attempt < (pattern ? 500 : 1); attempt++) {
    const randomPart: string[] = []
    for (const type of selected) {
      const chars = sets.get(type) ?? []
      for (let count = 0; count < o[MIN_KEYS[type]]; count++) randomPart.push(chars[randInt(chars.length)]!)
    }
    while (randomPart.length < availableLength) randomPart.push(pool[randInt(pool.length)]!)
    for (let i = randomPart.length - 1; i > 0; i--) {
      const j = randInt(i + 1)
      ;[randomPart[i], randomPart[j]] = [randomPart[j]!, randomPart[i]!]
    }
    const value = [...start, ...randomPart, ...end].join("")
    if (!pattern || pattern.test(value)) return { value, randomLength: availableLength, poolSize: pool.length }
  }
  return error("Could not generate a password that satisfies this site's pattern.")
}

export function generatePassphrase(o: PhraseOpts): GenerationResult {
  if (!Number.isInteger(o.wordCount) || o.wordCount < 3 || o.wordCount > 10) {
    return { value: "", error: "Word count must be between 3 and 10.", randomLength: 0, poolSize: 0 }
  }
  const words = Array.from({ length: o.wordCount }, () => WORDLIST[randInt(WORDLIST.length)]!)
    .map((word) => o.capitalize ? word[0]!.toUpperCase() + word.slice(1) : word)
  if (o.addDigit) words.push(String(randInt(10)))
  return { value: words.join(o.separator), randomLength: o.wordCount, poolSize: WORDLIST.length }
}
export function strength(p: string) {
  let pool = 0
  if (/[a-z]/.test(p)) pool += 26
  if (/[A-Z]/.test(p)) pool += 26
  if (/\d/.test(p)) pool += 10
  if (/[^A-Za-z0-9]/.test(p)) pool += 24
  const bits = Math.round(p.length * Math.log2(pool || 1))
  const [label, pct, color] = bits < 40 ? ["Weak", 25, "#ef4444"] : bits < 60 ? ["Fair", 50, "#f59e0b"] : bits < 80 ? ["Good", 75, "#84cc16"] : ["Strong", 100, "#22c55e"]
  return { bits, label: label as string, pct: pct as number, color: color as string }
}
export function strengthFromBits(bits: number) {
  const [label, pct, color] = bits < 40 ? ["Weak", 25, "#ef4444"] : bits < 60 ? ["Fair", 50, "#f59e0b"] : bits < 80 ? ["Good", 75, "#84cc16"] : ["Strong", 100, "#22c55e"]
  return { bits, label, pct, color }
}
