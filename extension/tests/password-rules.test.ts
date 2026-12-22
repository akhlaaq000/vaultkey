import { describe, expect, it } from "vitest"
import { generatePassword } from "../src/lib/crypto"
import { applySitePasswordRules, readSitePasswordRules } from "../src/lib/passwordRules"

const defaults = {
  length: 16, lower: true, upper: true, digits: true, symbols: true,
  minLower: 1, minUpper: 1, minDigits: 1, minSymbols: 1,
  symbolSet: "!@#$%^&*()-_=+[]{};:,.?/~", startsWith: "", endsWith: "",
  excludeSimilar: false, exclude: ""
}

describe("site password constraints", () => {
  it("honors maxlength, character classes, and required passwordrules", () => {
    const rules = readSitePasswordRules({
      maxLength: 14,
      passwordRules: "minlength: 12; maxlength: 14; required: upper; required: digit; allowed: upper; allowed: digit;"
    })
    const result = generatePassword(applySitePasswordRules(defaults, rules))

    expect(result.error).toBeUndefined()
    expect(result.value.length).toBeGreaterThanOrEqual(12)
    expect(result.value.length).toBeLessThanOrEqual(14)
    expect(result.value).toMatch(/[A-Z]/)
    expect(result.value).toMatch(/\d/)
    expect(result.value).toMatch(/^[A-Z0-9]+$/)
  })

  it("uses a site's pattern and rejects patterns too complex to apply safely", () => {
    const rules = readSitePasswordRules({ minLength: 12, maxLength: 12, pattern: "[A-Z0-9]{12}" })
    const result = generatePassword(applySitePasswordRules(defaults, rules))
    expect(result.error).toBeUndefined()
    expect(result.value).toMatch(/^[A-Z0-9]{12}$/)

    const unsafe = generatePassword({ ...defaults, pattern: "(a+)+" })
    expect(unsafe.error).toMatch(/too complex/)

    const unsupportedEscape = readSitePasswordRules({ pattern: String.raw`[\p{L}]{12}` })
    expect(unsupportedEscape.error).toMatch(/too complex/)
  })

  it("preserves uppercase custom allowed characters and small maxlength values", () => {
    const uppercase = readSitePasswordRules({ passwordRules: "allowed: [A-Z];" })
    const uppercaseResult = generatePassword(applySitePasswordRules(defaults, uppercase))
    expect(uppercaseResult.error).toBeUndefined()
    expect(uppercaseResult.value).toMatch(/^[A-Z]+$/)

    const short = readSitePasswordRules({ maxLength: 5 })
    const shortResult = generatePassword(applySitePasswordRules(defaults, short))
    expect(shortResult.error).toBeUndefined()
    expect(shortResult.value).toHaveLength(5)
  })
})
