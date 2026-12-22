import "dotenv/config";
import crypto from "node:crypto";
import cors from "cors";
import express, { NextFunction, Request, Response } from "express";
import rateLimit from "express-rate-limit";
import helmet from "helmet";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { closeDb, createUser, findByEmail, findById, initDb, recoverPassword, setRecovery, updateDecoy, updatePassword, updateVault } from "./db";

const SECRET = process.env.JWT_SECRET ?? "rr44rr44rr44rr44rr44rr44rr44rrr44444rrrrr444444rrr4r";
if (SECRET.length < 32) throw new Error("JWT_SECRET must be at least 32 characters");
const origins = (process.env.ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);

const app = express();
app.use(helmet());
app.use(cors({ origin: (o, cb) => cb(null, !o || origins.includes(o)) }));
app.use(express.json({ limit: "6mb" }));

// ---- helpers: the server only ever stores a *hash of a hash* ("authHash") ----
const scrypt = (pw: string, salt: string) => crypto.scryptSync(pw, Buffer.from(salt, "hex"), 64).toString("hex");
const same = (a: string, b: string) => crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
const DUMMY = { salt: crypto.randomBytes(16).toString("hex"), hash: scrypt("dummy", "00".repeat(16)) };

const email = z.string().email().max(254).transform((s) => s.trim().toLowerCase());
const authHash = z.string().regex(/^[0-9a-f]{64}$/);
const cipher = z.object({ iv: z.string().max(64), ct: z.string().max(5_000_000), pad: z.string().max(5_000_000).optional() });
const sign = (id: string, slot: "real" | "decoy" = "real") => jwt.sign({ sub: id, slot }, SECRET, { expiresIn: "12h" });

const authLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 30, standardHeaders: true, legacyHeaders: false });

interface AuthedReq extends Request { uid?: string; slot?: "real" | "decoy" }
function requireAuth(req: AuthedReq, res: Response, next: NextFunction) {
  try {
    const t = (req.headers.authorization ?? "").replace(/^Bearer /, "");
    const payload = jwt.verify(t, SECRET) as jwt.JwtPayload;
    req.uid = payload.sub as string;
    req.slot = payload.slot === "decoy" ? "decoy" : "real";
    if (!findById(req.uid)) throw new Error();
    next();
  } catch { res.status(401).json({ error: "Unauthorized" }); }
}

// ---- auth ----
app.post("/api/auth/register", authLimiter, async (req, res) => {
  const p = z.object({ email, authHash, decoyBlob: cipher.optional() }).safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: "Invalid input" });
  const salt = crypto.randomBytes(16).toString("hex");
  const user = {
    id: crypto.randomUUID(), email: p.data.email, salt, hash: scrypt(p.data.authHash, salt), vault: null, version: 0,
    decoySalt: null, decoyHash: null, decoyVault: p.data.decoyBlob ?? {
      iv: crypto.randomBytes(12).toString("base64"), ct: crypto.randomBytes(32).toString("base64")
    },
    recoverySalt: null, recoveryHash: null, decoyRecoverySalt: null, decoyRecoveryHash: null
  };
  if (!createUser(user)) return res.status(409).json({ error: "Account already exists" });
  res.status(201).json({ token: sign(user.id) });
});

app.post("/api/auth/login", authLimiter, (req, res) => {
  const p = z.object({ email, authHash }).safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: "Invalid input" });
  const u = findByEmail(p.data.email);
  const realMatch = same(scrypt(p.data.authHash, u?.salt ?? DUMMY.salt), u?.hash ?? DUMMY.hash);
  const decoyMatch = same(scrypt(p.data.authHash, u?.decoySalt ?? DUMMY.salt), u?.decoyHash ?? DUMMY.hash);
  if (!u || (!realMatch && !decoyMatch)) return res.status(401).json({ error: "Invalid email or master password" });
  const decoy = !realMatch && decoyMatch;
  res.json({ token: sign(u.id, decoy ? "decoy" : "real"), decoy });
});

app.put("/api/auth/password", authLimiter, requireAuth, async (req: AuthedReq, res) => {
  const p = z.object({ oldAuthHash: authHash, newAuthHash: authHash, blob: cipher, version: z.number().int().min(0) }).safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: "Invalid input" });
  const u = findById(req.uid!)!;
  const currentSalt = req.slot === "decoy" ? u.decoySalt : u.salt;
  const currentHash = req.slot === "decoy" ? u.decoyHash : u.hash;
  if (!currentSalt || !currentHash || !same(scrypt(p.data.oldAuthHash, currentSalt), currentHash)) return res.status(401).json({ error: "Wrong current password" });
  const otherSalt = req.slot === "decoy" ? u.salt : u.decoySalt;
  const otherHash = req.slot === "decoy" ? u.hash : u.decoyHash;
  if (otherSalt && otherHash && same(scrypt(p.data.newAuthHash, otherSalt), otherHash)) return res.status(400).json({ error: "Choose a password different from the other vault." });
  if (p.data.version !== u.version) return res.status(409).json({ error: "Vault changed, sync first" });
  const salt = crypto.randomBytes(16).toString("hex");
  const version = updatePassword(u.id, u.version, req.slot ?? "real", salt, scrypt(p.data.newAuthHash, salt), p.data.blob);
  if (version === null) return res.status(409).json({ error: "Vault changed, sync first" });
  res.json({ version });
});

// ---- vault (opaque encrypted blob + optimistic concurrency) ----
app.get("/api/vault", requireAuth, (req: AuthedReq, res) => {
  const u = findById(req.uid!)!;
  res.json({ blob: req.slot === "decoy" ? u.decoyVault : u.vault, version: u.version });
});
app.put("/api/vault", requireAuth, async (req: AuthedReq, res) => {
  const p = z.object({ blob: cipher, version: z.number().int().min(0) }).safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: "Invalid input" });
  const u = findById(req.uid!)!;
  if (p.data.version !== u.version) return res.status(409).json({ blob: req.slot === "decoy" ? u.decoyVault : u.vault, version: u.version });
  const version = updateVault(u.id, p.data.version, req.slot ?? "real", p.data.blob);
  if (version === null) {
    const current = findById(req.uid!)!;
    return res.status(409).json({ blob: req.slot === "decoy" ? current.decoyVault : current.vault, version: current.version });
  }
  res.json({ version });
});

app.put("/api/vault/decoy", requireAuth, async (req: AuthedReq, res) => {
  const p = z.object({ authHash, blob: cipher, version: z.number().int().min(0) }).safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: "Invalid input" });
  const u = findById(req.uid!)!;
  if (req.slot !== "decoy" && u.decoyHash) return res.status(409).json({ error: "Unlock the decoy vault to change its password." });
  if (same(scrypt(p.data.authHash, u.salt), u.hash)) return res.status(400).json({ error: "Choose a password different from the other vault." });
  const salt = crypto.randomBytes(16).toString("hex");
  const version = updateDecoy(u.id, p.data.version, salt, scrypt(p.data.authHash, salt), p.data.blob);
  if (version === null) return res.status(409).json({ error: "Vault changed, sync first" });
  res.json({ version });
});

app.put("/api/auth/recovery", requireAuth, (req: AuthedReq, res) => {
  const p = z.object({
    recoveryVerifier: authHash, slot: z.enum(["real", "decoy"]), version: z.number().int().min(0)
  }).safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: "Invalid input" });
  if (p.data.slot !== (req.slot ?? "real")) return res.status(403).json({ error: "Recovery slot does not match the active vault" });
  const salt = crypto.randomBytes(16).toString("hex");
  if (!setRecovery(req.uid!, p.data.slot, p.data.version, salt, scrypt(p.data.recoveryVerifier, salt))) {
    return res.status(409).json({ error: "Vault changed, sync first" });
  }
  res.json({ ok: true });
});

app.post("/api/auth/recovery/start", authLimiter, (req, res) => {
  const p = z.object({ email, slot: z.enum(["real", "decoy"]) }).safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: "Invalid input" });
  const u = findByEmail(p.data.email);
  const recoverySalt = p.data.slot === "decoy" ? u?.decoyRecoverySalt : u?.recoverySalt;
  const recoveryHash = p.data.slot === "decoy" ? u?.decoyRecoveryHash : u?.recoveryHash;
  if (!u || !recoverySalt || !recoveryHash) return res.status(404).json({ error: "Recovery is not configured for this account" });
  res.json({ blob: p.data.slot === "decoy" ? u.decoyVault : u.vault, version: u.version });
});

app.post("/api/auth/recovery/complete", authLimiter, (req, res) => {
  const p = z.object({
    email, slot: z.enum(["real", "decoy"]), recoveryProof: authHash, newAuthHash: authHash, blob: cipher,
    version: z.number().int().min(0)
  }).safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: "Invalid input" });
  const u = findByEmail(p.data.email);
  const recoverySalt = p.data.slot === "decoy" ? u?.decoyRecoverySalt : u?.recoverySalt;
  const recoveryHash = p.data.slot === "decoy" ? u?.decoyRecoveryHash : u?.recoveryHash;
  if (!u || !recoverySalt || !recoveryHash) return res.status(401).json({ error: "Recovery failed or is not configured" });
  const otherSalt = p.data.slot === "decoy" ? u.salt : u.decoySalt;
  const otherHash = p.data.slot === "decoy" ? u.hash : u.decoyHash;
  if (otherSalt && otherHash && same(scrypt(p.data.newAuthHash, otherSalt), otherHash)) return res.status(400).json({ error: "Choose a password different from the other vault." });
  const proofHash = scrypt(p.data.recoveryProof, recoverySalt);
  const verified = same(proofHash, recoveryHash);
  const salt = crypto.randomBytes(16).toString("hex");
  const version = verified ? recoverPassword(
    p.data.email, p.data.slot, proofHash, salt, scrypt(p.data.newAuthHash, salt), p.data.blob, p.data.version
  ) : null;
  if (version === null) return res.status(401).json({ error: "Recovery failed or the vault changed" });
  res.json({ version });
});

app.get("/api/health", (_q, r) => { r.json({ ok: true }); });
app.use((_e: unknown, _q: Request, res: Response, _n: NextFunction) => { res.status(500).json({ error: "Server error" }); });

export { app };
export const ready = initDb().then(() => {
  if (process.env.VITEST) return;
  app.listen(+(process.env.PORT ?? 4000), () => console.log("VaultKey API on :" + (process.env.PORT ?? 4000)));
});
export { closeDb };
