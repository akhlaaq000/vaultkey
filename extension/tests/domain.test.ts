import { describe, expect, it } from "vitest"
import { displayHost, isLookalikeDomain } from "../src/lib/domain"

describe("look-alike domain detection", () => {
  it("detects a one-character typo and deceptive brand suffix", () => {
    expect(isLookalikeDomain("g1thub.com", "github.com")).toBe(true)
    expect(isLookalikeDomain("github-login.com", "github.com")).toBe(true)
  })

  it("folds Cyrillic homographs and decodes punycode for display", () => {
    expect(isLookalikeDomain("gіthub.com", "github.com")).toBe(true)
    expect(displayHost("xn--e1afmkfd.xn--p1ai")).toBe("пример.рф")
  })

  it("does not flag the saved domain or its subdomains", () => {
    expect(isLookalikeDomain("github.com", "github.com")).toBe(false)
    expect(isLookalikeDomain("login.github.com", "github.com")).toBe(false)
    expect(isLookalikeDomain("evil.co.uk", "bank.co.uk")).toBe(false)
    expect(isLookalikeDomain("github.com.evil.xyz", "github.com")).toBe(true)
  })
})
