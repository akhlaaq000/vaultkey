import { mkdir } from "node:fs/promises"
import { timingSafeEqual } from "node:crypto"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { z } from "zod"

export interface Cipher { iv: string; ct: string; pad?: string }
export interface User {
  id: string; email: string; salt: string; hash: string; vault: Cipher | null; version: number
  decoySalt: string | null; decoyHash: string | null; decoyVault: Cipher | null
  recoverySalt: string | null; recoveryHash: string | null
  decoyRecoverySalt: string | null; decoyRecoveryHash: string | null
}

const DB_PATH = process.env.DB_PATH ?? "./data/vaultkey.sqlite"
const cipherSchema = z.object({ iv: z.string(), ct: z.string(), pad: z.string().optional() })
const userRowSchema = z.object({
  id: z.string(),
  email: z.string(),
  salt: z.string(),
  hash: z.string(),
  vault: z.string().nullable(),
  version: z.number().int().nonnegative(),
  decoy_salt: z.string().nullable().optional(),
  decoy_hash: z.string().nullable().optional(),
  decoy_vault: z.string().nullable().optional(),
  recovery_salt: z.string().nullable().optional(),
  recovery_hash: z.string().nullable().optional(),
  decoy_recovery_salt: z.string().nullable().optional(),
  decoy_recovery_hash: z.string().nullable().optional()
})
let db: DatabaseSync | undefined

function database() {
  if (!db) throw new Error("Database has not been initialized")
  return db
}

function userFromRow(row: Record<string, unknown> | undefined): User | undefined {
  if (!row) return undefined
  const user = userRowSchema.parse(row)
  const parseCipher = (value: string | null | undefined) => value == null ? null : cipherSchema.parse(JSON.parse(value))
  return {
    id: user.id, email: user.email, salt: user.salt, hash: user.hash, version: user.version,
    vault: parseCipher(user.vault),
    decoySalt: user.decoy_salt ?? null, decoyHash: user.decoy_hash ?? null,
    decoyVault: parseCipher(user.decoy_vault),
    recoverySalt: user.recovery_salt ?? null, recoveryHash: user.recovery_hash ?? null,
    decoyRecoverySalt: user.decoy_recovery_salt ?? null, decoyRecoveryHash: user.decoy_recovery_hash ?? null
  }
}

export async function initDb() {
  await mkdir(path.dirname(DB_PATH), { recursive: true })
  db = new DatabaseSync(DB_PATH)
  db.exec("PRAGMA journal_mode = WAL")
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      salt TEXT NOT NULL,
      hash TEXT NOT NULL,
      vault TEXT,
      version INTEGER NOT NULL CHECK (version >= 0)
    )
  `)
  const columns = new Set((db.prepare("PRAGMA table_info(users)").all() as { name: string }[]).map((column) => column.name))
  for (const [name, type] of [
    ["decoy_salt", "TEXT"], ["decoy_hash", "TEXT"], ["decoy_vault", "TEXT"],
    ["recovery_salt", "TEXT"], ["recovery_hash", "TEXT"],
    ["decoy_recovery_salt", "TEXT"], ["decoy_recovery_hash", "TEXT"]
  ]) {
    if (!columns.has(name)) db.exec(`ALTER TABLE users ADD COLUMN ${name} ${type}`)
  }
}

export function closeDb() {
  db?.close()
  db = undefined
}

export function findByEmail(email: string): User | undefined {
  return userFromRow(database().prepare("SELECT * FROM users WHERE email = ?").get(email))
}

export function findById(id: string): User | undefined {
  return userFromRow(database().prepare("SELECT * FROM users WHERE id = ?").get(id))
}

export function createUser(user: User): boolean {
  const result = database().prepare(
    `INSERT INTO users (id, email, salt, hash, vault, version, decoy_salt, decoy_hash, decoy_vault,
      recovery_salt, recovery_hash, decoy_recovery_salt, decoy_recovery_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(email) DO NOTHING`
  ).run(
    user.id, user.email, user.salt, user.hash, user.vault ? JSON.stringify(user.vault) : null, user.version,
    user.decoySalt, user.decoyHash, user.decoyVault ? JSON.stringify(user.decoyVault) : null,
    user.recoverySalt, user.recoveryHash, user.decoyRecoverySalt, user.decoyRecoveryHash
  )
  return Number(result.changes) === 1
}

export function updatePassword(id: string, expectedVersion: number, slot: "real" | "decoy", salt: string, hash: string, vault: Cipher): number | null {
  const user = findById(id)
  if (!user || user.version !== expectedVersion) return null
  const aligned = alignVaults(slot === "real" ? vault : user.vault, slot === "decoy" ? vault : user.decoyVault)
  const result = slot === "real"
    ? database().prepare(
      "UPDATE users SET salt = ?, hash = ?, vault = ?, decoy_vault = ?, recovery_salt = NULL, recovery_hash = NULL, version = version + 1 WHERE version = ? AND id = ?"
    ).run(salt, hash, aligned.real ? JSON.stringify(aligned.real) : null, aligned.decoy ? JSON.stringify(aligned.decoy) : null, expectedVersion, id)
    : database().prepare(
      "UPDATE users SET decoy_salt = ?, decoy_hash = ?, vault = ?, decoy_vault = ?, decoy_recovery_salt = NULL, decoy_recovery_hash = NULL, version = version + 1 WHERE version = ? AND id = ?"
    ).run(salt, hash, aligned.real ? JSON.stringify(aligned.real) : null, aligned.decoy ? JSON.stringify(aligned.decoy) : null, expectedVersion, id)
  return Number(result.changes) === 1 ? expectedVersion + 1 : null
}

function alignVaults(real: Cipher | null, decoy: Cipher | null) {
  if (!real || !decoy) return { real, decoy }
  const clean = (cipher: Cipher): Cipher => ({ iv: cipher.iv, ct: cipher.ct, pad: "" })
  const a = clean(real), b = clean(decoy)
  const size = Math.max(JSON.stringify(a).length, JSON.stringify(b).length)
  a.pad = "0".repeat(size - JSON.stringify(a).length)
  b.pad = "1".repeat(size - JSON.stringify(b).length)
  return { real: a, decoy: b }
}

export function updateVault(id: string, expectedVersion: number, slot: "real" | "decoy", vault: Cipher): number | null {
  const user = findById(id)
  if (!user || user.version !== expectedVersion) return null
  const aligned = alignVaults(slot === "real" ? vault : user.vault, slot === "decoy" ? vault : user.decoyVault)
  const result = database().prepare(
    `UPDATE users SET vault = ?, decoy_vault = ?, version = version + 1 WHERE version = ? AND id = ?`
  ).run(aligned.real ? JSON.stringify(aligned.real) : null, aligned.decoy ? JSON.stringify(aligned.decoy) : null, expectedVersion, id)
  return Number(result.changes) === 1 ? expectedVersion + 1 : null
}

export function updateDecoy(id: string, expectedVersion: number, salt: string, hash: string, vault: Cipher): number | null {
  const user = findById(id)
  if (!user || user.version !== expectedVersion) return null
  const aligned = alignVaults(user.vault, vault)
  const result = database().prepare(
    `UPDATE users SET decoy_salt = ?, decoy_hash = ?, vault = ?, decoy_vault = ?,
     decoy_recovery_salt = NULL, decoy_recovery_hash = NULL, version = version + 1
     WHERE version = ? AND id = ?`
  ).run(
    salt, hash, aligned.real ? JSON.stringify(aligned.real) : null,
    aligned.decoy ? JSON.stringify(aligned.decoy) : null, expectedVersion, id
  )
  return Number(result.changes) === 1 ? expectedVersion + 1 : null
}

export function setRecovery(id: string, slot: "real" | "decoy", expectedVersion: number, salt: string, hash: string): boolean {
  const column = slot === "real" ? "recovery" : "decoy_recovery"
  const result = database().prepare(
    `UPDATE users SET ${column}_salt = ?, ${column}_hash = ? WHERE id = ? AND version = ?`
  ).run(salt, hash, id, expectedVersion)
  return Number(result.changes) === 1
}

export function recoverPassword(
  email: string, slot: "real" | "decoy", proof: string, salt: string, hash: string, vault: Cipher, expectedVersion: number
): number | null {
  const user = findByEmail(email)
  const recoverySalt = slot === "real" ? user?.recoverySalt : user?.decoyRecoverySalt
  const recoveryHash = slot === "real" ? user?.recoveryHash : user?.decoyRecoveryHash
  if (!user || !recoverySalt || !recoveryHash || user.version !== expectedVersion) return null
  const actual = Buffer.from(recoveryHash, "hex")
  const candidate = Buffer.from(proof, "hex")
  if (actual.length !== candidate.length || !timingSafeEqual(actual, candidate)) return null
  const aligned = alignVaults(slot === "real" ? vault : user.vault, slot === "decoy" ? vault : user.decoyVault)
  const result = slot === "real"
    ? database().prepare(
      `UPDATE users SET salt = ?, hash = ?, vault = ?, decoy_vault = ?, recovery_salt = NULL, recovery_hash = NULL,
       version = version + 1 WHERE id = ? AND version = ?`
    ).run(salt, hash, aligned.real ? JSON.stringify(aligned.real) : null, aligned.decoy ? JSON.stringify(aligned.decoy) : null, user.id, expectedVersion)
    : database().prepare(
      `UPDATE users SET decoy_salt = ?, decoy_hash = ?, vault = ?, decoy_vault = ?, decoy_recovery_salt = NULL, decoy_recovery_hash = NULL,
       version = version + 1 WHERE id = ? AND version = ?`
    ).run(salt, hash, aligned.real ? JSON.stringify(aligned.real) : null, aligned.decoy ? JSON.stringify(aligned.decoy) : null, user.id, expectedVersion)
  return Number(result.changes) === 1 ? expectedVersion + 1 : null
}
