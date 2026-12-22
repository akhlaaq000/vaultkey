import { useState } from "react"
import { ApiError, api } from "~lib/api"
import { createDecoySeed, decrypt, deriveKeys, encrypt, strength } from "~lib/crypto"
import type { Entry } from "~lib/types"
import { localEntries, merge, openSession, persist, type Session } from "~lib/vault"
import { recoverKeyAndProof } from "~lib/recovery"
import { Btn, Field, Icon, Input, Meter, Msg } from "./ui"

export default function Auth({ onDone }: { onDone: (s: Session) => void }) {
  const [mode, setMode] = useState<"login" | "register" | "recover">("login")
  const [email, setEmail] = useState(""), [pw, setPw] = useState(""), [pw2, setPw2] = useState("")
  const [shares, setShares] = useState("")
  const [msg, setMsg] = useState(""), [busy, setBusy] = useState(false)

  async function submit() {
    setMsg("")
    if (!/^\S+@\S+\.\S+$/.test(email)) return setMsg("Enter a valid email.")
    if (mode === "register") {
      if (strength(pw).bits < 40 || pw.length < 8) return setMsg("Master password is too weak (min 8 chars).")
      if (pw !== pw2) return setMsg("Passwords do not match.")
    }
    setBusy(true)
    try {
      const { key, authHash } = await deriveKeys(email, pw)
      const e = email.trim().toLowerCase()
      let s: Session
      if (mode === "register") {
        const decoy = await createDecoySeed()
        const token = await api.register(e, authHash, decoy.blob)
        s = { key, email: e, token, version: 0, entries: [], decoy: false }
      } else {
        try {
          const auth = await api.login(e, authHash)
          const remote = await api.getVault(auth.token)
          s = { key, email: e, token: auth.token, version: remote.version, entries: remote.blob ? await decrypt<Entry[]>(key, remote.blob) : [], decoy: auth.decoy }
          s.entries = merge(s.entries, await localEntries(key, e).catch(() => [])) // pick up offline edits
        } catch (err) {
          if (err instanceof ApiError) throw err // wrong credentials etc.
          // Server unreachable -> offline unlock against the local encrypted copy
          const entries = await localEntries(key, e)
          const l = await chrome.storage.local.get(["vault", "version", "vaultMode"])
          if (!l.vault) throw new Error("Server unreachable and no local vault on this device.")
          s = { key, email: e, version: l.version ?? 0, entries, decoy: l.vaultMode === "decoy" }
        }
      }
      await persist(s); await openSession(s); onDone(s)
    } catch (err) {
      setMsg(err instanceof ApiError ? err.message : err instanceof DOMException ? "Wrong master password." : (err as Error).message)
    } finally { setBusy(false) }
  }

  async function recover() {
    setMsg("")
    const e = email.trim().toLowerCase()
    if (!/^\S+@\S+\.\S+$/.test(e)) return setMsg("Enter a valid email.")
    if (pw.length < 8 || strength(pw).bits < 40) return setMsg("New master password is too weak (min 8 chars).")
    if (pw !== pw2) return setMsg("Passwords do not match.")
    const recoveryShares = shares.split(/\r?\n/).map((share) => share.trim()).filter(Boolean)
    if (recoveryShares.length < 3) return setMsg("Enter any 3 of your 5 recovery shares, one per line.")
    setBusy(true)
    try {
      const { key: recoveredKey, recoveryProof, slot } = await recoverKeyAndProof(recoveryShares)
      const remote = await api.startRecovery(e, slot)
      if (!remote.blob) throw new Error("No encrypted vault is available to recover.")
      const entries = await decrypt<Entry[]>(recoveredKey, remote.blob)
      const next = await deriveKeys(e, pw)
      const blob = await encrypt(next.key, entries)
      const version = await api.completeRecovery(e, slot, recoveryProof, next.authHash, blob, remote.version)
      const auth = await api.login(e, next.authHash)
      const session: Session = { key: next.key, email: e, token: auth.token, version, entries, decoy: auth.decoy }
      await persist(session)
      await openSession(session)
      onDone(session)
    } catch (err) {
      setMsg(err instanceof ApiError ? err.message : err instanceof DOMException ? "Those shares could not decrypt the vault." : (err as Error).message)
    } finally { setBusy(false) }
  }

  return (
    <div className="p-4" onKeyDown={(e) => e.key === "Enter" && !(e.target instanceof HTMLTextAreaElement) && !busy && void (mode === "recover" ? recover() : submit())}>
      <h1 className="text-2xl font-bold"><Icon name="lock" className="mr-2 text-[var(--accent)]" />VaultKey</h1>
      <p className="mb-3 text-xs text-slate-600 dark:text-slate-400">
        {mode === "register" ? "Create an account. Your master password never leaves this device." :
          mode === "recover" ? "Recover the encrypted vault with any 3 of your 5 trusted recovery shares." : "Sign in to unlock your vault."}
      </p>
      <Field label="Email"><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus /></Field>
      {mode !== "recover" ? <>
        <Field label="Master password"><Input type="password" value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
        {mode === "register" && <><Meter pw={pw} /><Field label="Confirm master password"><Input type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></Field></>}
      </> : <>
        <Field label="New master password"><Input type="password" value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
        <Field label="Confirm new master password"><Input type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></Field>
        <Field label="Three recovery shares (one per line)"><textarea value={shares} onChange={(e) => setShares(e.target.value)} rows={4} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100" /></Field>
      </>}
      <Btn v="primary" className="mt-1 w-full" disabled={busy} onClick={() => void (mode === "recover" ? recover() : submit())}>
        {busy ? "Working…" : mode === "register" ? "Create vault" : mode === "recover" ? "Recover vault" : "Unlock"}
      </Btn>
      <Msg>{msg}</Msg>
      <div className="mt-2 flex flex-col items-start gap-1">
        <button className="text-xs text-[var(--accent)] hover:underline" onClick={() => { setMode(mode === "login" ? "register" : "login"); setMsg("") }}>
          {mode === "login" ? "New here? Create an account" : "Have an account? Sign in"}
        </button>
        {mode === "login" && <button className="text-xs text-[var(--accent)] hover:underline" onClick={() => { setMode("recover"); setMsg("") }}>Recover with trusted shares</button>}
      </div>
    </div>
  )
}
