// @vitest-environment node
import { describe, expect, it } from "vitest"
import { combineRecoveryShares, splitRecoverySecret } from "../src/lib/recovery"
import { exportKey } from "../src/lib/crypto"
import { createRecoveryShares, recoverKeyAndProof } from "../src/lib/recovery"

describe("Shamir recovery shares", () => {
  it("reconstructs the secret from any three of five shares", () => {
    const secret = crypto.getRandomValues(new Uint8Array(64))
    const shares = splitRecoverySecret(secret)

    expect(shares).toHaveLength(5)
    for (let a = 0; a < shares.length - 2; a++) {
      for (let b = a + 1; b < shares.length - 1; b++) {
        for (let c = b + 1; c < shares.length; c++) {
          expect(combineRecoveryShares([shares[a]!, shares[b]!, shares[c]!])).toEqual(secret)
        }
      }
    }
  })

  it("rejects too few, duplicate, and malformed shares", () => {
    const shares = splitRecoverySecret(new Uint8Array(64).fill(42))
    expect(() => combineRecoveryShares(shares.slice(0, 2))).toThrow(/at least 3/)
    expect(() => combineRecoveryShares([shares[0]!, shares[0]!, shares[2]!])).toThrow(/different/)
    expect(() => combineRecoveryShares([shares[0]!, "bad", shares[2]!])).toThrow(/invalid/)
  })

  it("recovers the vault key and the matching server proof from three shares", async () => {
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"])
    const { shares, recoveryVerifier } = await createRecoveryShares(key)
    const recovered = await recoverKeyAndProof([shares[0]!, shares[2]!, shares[4]!])

    expect(await exportKey(recovered.key)).toBe(await exportKey(key))
    expect(recovered.recoveryProof).toBe(recoveryVerifier)
  })

  it("keeps recovery slots separated", () => {
    const secret = new Uint8Array(64).fill(17)
    const primary = splitRecoverySecret(secret, "real")
    const decoy = splitRecoverySecret(secret, "decoy")
    expect(() => combineRecoveryShares([primary[0]!, decoy[1]!, primary[2]!])).toThrow(/one recovery set/)
  })
})
