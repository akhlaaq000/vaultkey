// @vitest-environment node
import { beforeAll, describe, expect, it } from "vitest"
import {
  b64,
  decrypt,
  deriveKeys,
  encrypt,
  exportKey,
  generatePassphrase,
  generatePassword,
  importKey,
  unb64
} from "../src/lib/crypto"
import { WORDLIST } from "../src/lib/wordlist"

const EMAIL = "user@example.test"
const PASSWORD = "correct horse battery staple"
const SECRET = { name: "bank", password: "example-secret-marker" }
const ALL = {
  length: 24,
  lower: true,
  upper: true,
  digits: true,
  symbols: true,
  minLower: 1,
  minUpper: 1,
  minDigits: 1,
  minSymbols: 1,
  symbolSet: "!@#$%^&*()-_=+[]{};:,.?/~",
  startsWith: "",
  endsWith: "",
  excludeSimilar: false,
  exclude: ""
}
let right: Awaited<ReturnType<typeof deriveKeys>>
let wrong: Awaited<ReturnType<typeof deriveKeys>>

beforeAll(async () => {
  right = await deriveKeys(EMAIL, PASSWORD)
  wrong = await deriveKeys(EMAIL, "not the password")
}, 30_000)

describe("AES-GCM vault encryption", () => {
  it("round-trips data with the derived key", async () => {
    const blob = await encrypt(right.key, SECRET)
    expect(await decrypt(right.key, blob)).toEqual(SECRET)
  })

  it("rejects decryption with the wrong password-derived key", async () => {
    await expect(decrypt(wrong.key, await encrypt(right.key, SECRET))).rejects.toThrow()
  })

  it("rejects modified ciphertext", async () => {
    const blob = await encrypt(right.key, SECRET)
    const ciphertext = unb64(blob.ct)
    ciphertext[0] = ciphertext[0]! ^ 0xff
    await expect(decrypt(right.key, { ...blob, ct: b64(ciphertext) })).rejects.toThrow()
  })

  it("uses a fresh IV for each encryption", async () => {
    const first = await encrypt(right.key, SECRET)
    const second = await encrypt(right.key, SECRET)
    expect(first.iv).not.toBe(second.iv)
    expect(first.ct).not.toBe(second.ct)
  })

  it("does not include plaintext in the encrypted blob", async () => {
    expect(JSON.stringify(await encrypt(right.key, SECRET))).not.toContain("example-secret-marker")
  })

  it("restores an exported session key", async () => {
    const blob = await encrypt(right.key, SECRET)
    const restored = await importKey(await exportKey(right.key))
    expect(await decrypt(restored, blob)).toEqual(SECRET)
  })
})

describe("password key derivation and generation", () => {
  it("normalizes email and derives reproducible keys", async () => {
    const again = await deriveKeys(" USER@Example.Test ", PASSWORD)
    expect(again.authHash).toBe(right.authHash)
    expect(await exportKey(again.key)).toBe(await exportKey(right.key))
  })

  it("derives different authentication material for a different password", () => {
    expect(wrong.authHash).not.toBe(right.authHash)
  })

  it("keeps the authentication hash separate from the encryption key", async () => {
    expect(right.authHash).toMatch(/^[0-9a-f]{64}$/)
    expect(right.authHash).not.toBe(await exportKey(right.key))
  })

  it("honors length including fixed start and end text and minimum counts", () => {
    const result = generatePassword({ ...ALL, length: 20, startsWith: "ab", endsWith: "YZ" })
    expect(result.error).toBeUndefined()
    expect(result.value).toHaveLength(20)
    expect(result.value.startsWith("ab")).toBe(true)
    expect(result.value.endsWith("YZ")).toBe(true)
    const random = result.value.slice(2, -2)
    expect(random).toMatch(/[a-z]/)
    expect(random).toMatch(/[A-Z]/)
    expect(random).toMatch(/[0-9]/)
    expect(random).toMatch(/[!@#$%^&*()\-_=+\[\]{};:,.?/~]/)
  })

  it("excludes requested and similar characters from generated password", () => {
    const result = generatePassword({ ...ALL, length: 80, excludeSimilar: true, exclude: "aA1!" })
    expect(result.error).toBeUndefined()
    expect(result.value).not.toMatch(/[0Oo1lI|aA!]/)
  })

  it("uses a custom symbol set, including a period", () => {
    const result = generatePassword({
      ...ALL,
      length: 8,
      lower: false,
      upper: false,
      digits: false,
      minLower: 0,
      minUpper: 0,
      minDigits: 0,
      symbolSet: ".",
      minSymbols: 8
    })
    expect(result.error).toBeUndefined()
    expect(result.value).toBe("........")
    expect(result.value).toContain(".")
  })

  it("returns a clear error for an impossible configuration without throwing", () => {
    expect(() => generatePassword({ ...ALL, length: 8, startsWith: "fixed", endsWith: "text" })).not.toThrow()
    expect(generatePassword({ ...ALL, length: 8, startsWith: "fixed", endsWith: "text" }).error).toMatch(/exceed|minimum/i)
  })

  it("creates capitalized passphrases from the bundled wordlist with the configured separator and digit", () => {
    const result = generatePassphrase({ wordCount: 5, separator: ".", capitalize: true, addDigit: true })
    const parts = result.value.split(".")
    expect(parts).toHaveLength(6)
    expect(parts.at(-1)).toMatch(/^\d$/)
    const words = parts.slice(0, -1)
    expect(words).toHaveLength(5)
    expect(words.every((word) => WORDLIST.includes((word[0]!.toLowerCase() + word.slice(1)) as typeof WORDLIST[number]))).toBe(true)
    expect(WORDLIST).toHaveLength(1296)
  })
})
