# VaultKey — zero-knowledge password manager

**Stack:** WXT · React 18 · TypeScript · Tailwind CSS (extension) + Node.js/Express/TypeScript/SQLite (API)

```
extension/   WXT MV3 extension (popup, background worker, autofill content script)
server/      Express API: auth + opaque encrypted-vault sync
```

## Run it
```bash
# 1) API
cd server && npm install && cp .env.example .env     # set JWT_SECRET (openssl rand -hex 32)
npm run dev                                            # http://localhost:4000

# 2) Extension
cd extension && npm install && cp .env.example .env
npm run dev                                            # load .output/chrome-mv3-dev via chrome://extensions → Load unpacked
```
The development build is named **VaultKey Password Manager (WXT Dev)** and uses the WXT dev server on port 3000. The port is fixed so the popup and server stay in sync; if startup reports that port 3000 is occupied, stop the other WXT dev server before restarting. Remove older **DEV**/Plasmo builds from `chrome://extensions`; those stale builds may try to connect to the retired port 1815. Autofill works on HTTP(S) sites in development and production. Development content-script changes take effect after manually refreshing the page.
The manifest key fixes the extension ID to `jbdocjhaconacdjjjogdffomhbfkjnjb`, which is already allowed by `server/.env.example`. If you change the key, update `ALLOWED_ORIGINS` in `server/.env` to match.
The extension defaults to light appearance; choose Light, Dark, or System in Settings to change it.
Settings also offers Indigo, Emerald, Violet, Rose, and Amber accent palettes.

## Security and recovery features
- Focusing a password field opens an isolated Shadow DOM panel with saved credentials matching the site. Fill and Open login are explicit actions; when no match is available, Create password & fill generates a random password and asks VaultKey to save it. Look-alike domains are checked using character confusables, edit distance, and IDN/punycode display; VaultKey warns with the saved domain before filling.
- Domain similarity is a local heuristic with a finite confusable map and common public-suffix list; it can miss look-alikes or flag legitimate names.
- Autofill is blocked when a detected HTML login form submits to a different origin. The page and popup explain the blocked destination. This does not inspect custom JavaScript network requests that do not use HTML form actions.
- The generator reads visible password input `minlength`, `maxlength`, `pattern`, and `passwordrules` attributes. Common character classes and rules are applied; unsupported or overly complex patterns produce an error instead of an unchecked password.
- Captured site-password changes are staged alongside the current password. The current password remains active until you explicitly confirm a later login worked; you can also discard the pending value.
- A 3-of-5 Shamir recovery set splits the vault key together with a separate high-entropy recovery proof. Any three shares can decrypt the server ciphertext locally and replace the master password. Recovery consumes the active set, so generate and distribute a new set afterward. VaultKey never receives the recovered encryption key.
- The decoy vault uses a separate password and ciphertext. Both encrypted slots are stored on the API and padded to equal serialized lengths. The API can distinguish which authentication slot was used; the decoy is a coercion deterrent, not deniability against the API operator.
Production: `npm run build` / `npm run package`, host the API behind HTTPS, and set `WXT_PUBLIC_API_URL` + `host_permissions` accordingly.

The API stores accounts and encrypted vaults in `server/data/vaultkey.sqlite` using Node.js's built-in SQLite support (Node.js 22.13 or newer). No JSON database or migration file is used.

## Tests and browser builds
```bash
cd extension && npm test && npx tsc --noEmit && npm run build && npm run build:firefox
cd ../server && npm test && npx tsc --noEmit -p tsconfig.test.json && npm run build
```
The Firefox build command targets Firefox MV3 (Firefox 140+); Chrome builds target MV3. Firefox metadata declares the account email and authentication-related data categories used by the encrypted sync service. Build validation is not a substitute for interactive browser testing. See [test results](./docs/test-results.md).

## Security model
1. Master password + email → **PBKDF2-SHA256 (600k)** → **HKDF** → two independent values:
   `encKey` (AES-256-GCM, stays on device) and `authHash` (sent to server).
2. Server stores `scrypt(authHash, salt)` and an **encrypted blob it cannot read** (zero-knowledge).
3. Vault is local-first (`chrome.storage.local`, ciphertext only); sync uses optimistic versioning, conflicts are merged per entry (newest `updated` wins, deletes are tombstones).
4. Unlocked key lives only in `chrome.storage.session` (memory, not exposed to content scripts) and is wiped by auto-lock / browser restart.
5. Autofill and generated-password filling require an explicit click, warn on URL mismatch and look-alike domains, and block cross-origin HTML form actions.
6. API: helmet, CORS allow-list, zod validation, rate-limited auth, JWT (12 h), constant-time comparison. Main and decoy slots remain opaque ciphertexts; server-side padding equalizes their serialized sizes.
7. Recovery uses 3-of-5 Shamir shares over the vault key plus an independent random server proof. The server stores only a salted scrypt hash of the proof, and recovery replaces the master-password verifier and consumes that slot's recovery set.
8. Login capture skips detected cross-origin form submissions. Other captured credentials remain pending until you confirm Save in the extension.

## API
| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | /api/auth/register | – | create account `{email, authHash}` |
| POST | /api/auth/login | – | returns JWT |
| PUT  | /api/auth/password | JWT | rotate master password + re-encrypted vault |
| PUT  | /api/auth/recovery | JWT | store a salted recovery-proof verifier for the active vault slot |
| POST | /api/auth/recovery/start | – | retrieve the selected slot's ciphertext for local recovery |
| POST | /api/auth/recovery/complete | – | verify recovery proof and replace that slot's auth hash + ciphertext |
| GET  | /api/vault | JWT | `{blob, version}` |
| PUT  | /api/vault | JWT | `{blob, version}` → 200 / 409 + current blob |
| PUT  | /api/vault/decoy | JWT | configure or rotate the decoy slot |
