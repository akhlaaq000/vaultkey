# Automated test and build results

Validation run locally on 2026-12-22 after the security and recovery features.

| Area | Command | Result |
|---|---|---|
| Extension tests | `cd extension && npm test` | Passed: 73 tests across 11 files |
| Extension types | `cd extension && npx tsc --noEmit` | Passed |
| Chrome target | `cd extension && npm run build` | Passed: Chrome MV3 |
| Firefox target | `cd extension && npm run build:firefox` | Passed: Firefox MV3 (Firefox 140+) |
| Server tests | `cd server && npm test` | Passed: 14 tests across 3 files |
| Server and test types | `cd server && npx tsc --noEmit -p tsconfig.test.json` | Passed |
| Server build | `cd server && npm run build` | Passed |

Extension automated coverage includes key derivation and authenticated encryption, generated passwords and site password constraints, look-alike/IDN domain detection, Shamir recovery shares, authentication and encrypted local persistence, credential management, login capture and cross-origin form protection, explicit autofill, staged password updates, and settings.

Server automated coverage includes security headers, CORS allow-list behavior, registration/login validation and password hashing, JWT verification and expiry, isolated real/decoy encrypted-vault storage, ciphertext size alignment, recovery and password rotation, optimistic concurrency, rate limiting, and a client-crypto-to-API-to-client-decryption integration test. Server tests create temporary SQLite databases and clean them up.

The Firefox and Chrome results above verify successful target builds only. Interactive Firefox runtime behavior and cross-browser user acceptance have not been tested; run the extension in both browsers before claiming full runtime compatibility.
