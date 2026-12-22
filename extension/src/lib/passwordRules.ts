import { SETS, type GenOpts } from "./crypto"
import type { PasswordRules } from "./types"

export interface SitePasswordRules {
  minLength: number
  maxLength: number
  allowedChars?: string
  pattern?: string
  required: Partial<Record<"lower" | "upper" | "digits" | "symbols", number>>
  error?: string
}

function charClass(source: string): string {
  if (source.startsWith("^")) throw new Error("Negated character classes are unsupported")
  const chars = new Set<string>()
  const tokens: string[] = []
  for (let i = 0; i < source.length; i++) {
    if (source[i] === "\\" && i + 1 < source.length) {
      const escaped = source[++i]!
      if (escaped === "d") tokens.push(...SETS.digits)
      else if (escaped === "w") tokens.push(...SETS.lower, ...SETS.upper, ...SETS.digits, "_")
      else if (escaped === "s") tokens.push(" ")
      else if (/[a-z0-9]/i.test(escaped)) throw new Error("Unsupported character escape")
      else tokens.push(escaped)
    } else tokens.push(source[i]!)
  }
  for (let i = 0; i < tokens.length; i++) {
    if (i + 2 < tokens.length && tokens[i + 1] === "-") {
      const from = tokens[i]!.codePointAt(0)!, to = tokens[i + 2]!.codePointAt(0)!
      if (from > to || to - from > 127 || from > 127) throw new Error("Unsupported character range")
      for (let code = from; code <= to; code++) chars.add(String.fromCodePoint(code))
      i += 2
    } else chars.add(tokens[i]!)
  }
  return [...chars].join("")
}

function simplePattern(pattern: string) {
  const match = /^\^?\[([^\]]+)\](?:\{(\d+)(?:,(\d*))?\}|([+*?]))?\$?$/.exec(pattern)
  if (!match) return undefined
  let min: number | undefined, max: number | undefined
  if (match[2]) {
    min = Number(match[2])
    max = match[3] === undefined ? min : match[3] === "" ? undefined : Number(match[3])
  } else if (match[4]) {
    min = match[4] === "+" ? 1 : 0
    max = match[4] === "?" ? 1 : undefined
  } else {
    min = 1
    max = 1
  }
  return { chars: charClass(match[1]!), min, max }
}

function categorySet(characters: string) {
  const set = new Set(Array.from(characters))
  return {
    lower: Array.from(SETS.lower).some((char) => set.has(char)),
    upper: Array.from(SETS.upper).some((char) => set.has(char)),
    digits: Array.from(SETS.digits).some((char) => set.has(char)),
    symbols: Array.from(SETS.symbols).some((char) => set.has(char))
  }
}

export function readSitePasswordRules(raw: PasswordRules): SitePasswordRules {
  const maxLength = Math.max(0, Math.min(128, raw.maxLength ?? 128))
  const requestedMinimum = raw.minLength ?? Math.min(8, maxLength)
  const rules: SitePasswordRules = {
    minLength: Math.max(1, Number.isFinite(requestedMinimum) ? Math.floor(requestedMinimum) : 8),
    maxLength,
    required: {}
  }
  if (raw.pattern) {
    try {
      const parsed = simplePattern(raw.pattern)
      if (!parsed) throw new Error("Unsupported pattern")
      rules.allowedChars = parsed.chars
      if (parsed.min !== undefined) rules.minLength = Math.max(rules.minLength, parsed.min)
      if (parsed.max !== undefined) rules.maxLength = Math.min(rules.maxLength, parsed.max)
      rules.pattern = raw.pattern
    } catch {
      rules.error = "This site's pattern is too complex to apply safely."
    }
  }
  if (raw.passwordRules) {
    const directives = [...raw.passwordRules.matchAll(/([a-z]+)\s*:\s*([^;]+)\s*;/gi)]
    const allowedTypes: string[] = []
    const allowedCharacters: string[] = []
    let hasAllowedDirective = false
    for (const [, key, value] of directives) {
      const rawValue = value!.trim()
      const normalized = rawValue.toLowerCase()
      if (key!.toLowerCase() === "minlength") rules.minLength = Math.max(rules.minLength, Number(normalized) || 1)
      else if (key!.toLowerCase() === "maxlength") rules.maxLength = Math.min(rules.maxLength, Math.max(1, Math.min(128, Number(normalized) || 128)))
      else if (key!.toLowerCase() === "required") {
        const category = ({ lower: "lower", upper: "upper", digit: "digits", special: "symbols" } as const)[normalized as "lower" | "upper" | "digit" | "special"]
        if (category) rules.required[category] = 1
      } else if (key!.toLowerCase() === "allowed") {
        hasAllowedDirective = true
        if (["lower", "upper", "digit", "special"].includes(normalized)) allowedTypes.push(normalized)
        else if (normalized === "ascii-printable") allowedTypes.push("printable")
        else if (rawValue.startsWith("[") && rawValue.endsWith("]")) {
          try { allowedCharacters.push(charClass(rawValue.slice(1, -1))) } catch { rules.error = "This site's allowed-character rule is unsupported." }
        } else rules.error = "This site's allowed-character rule is unsupported."
      }
    }
    if (hasAllowedDirective) {
      const chars = new Set<string>()
      for (const type of allowedTypes) {
        if (type === "lower") for (const char of SETS.lower) chars.add(char)
        else if (type === "upper") for (const char of SETS.upper) chars.add(char)
        else if (type === "digit") for (const char of SETS.digits) chars.add(char)
        else if (type === "special") for (const char of SETS.symbols) chars.add(char)
        else for (const char of `${SETS.lower}${SETS.upper}${SETS.digits}${SETS.symbols}`) chars.add(char)
      }
      for (const characters of allowedCharacters) for (const char of characters) chars.add(char)
      if (rules.allowedChars !== undefined) {
        const patternCharacters = new Set(Array.from(rules.allowedChars))
        rules.allowedChars = [...chars].filter((char) => patternCharacters.has(char)).join("")
      } else rules.allowedChars = [...chars].join("")
    }
  }
  if (rules.allowedChars) {
    const categories = categorySet(rules.allowedChars)
    if (Object.entries(rules.required).some(([category, required]) => required && !categories[category as keyof typeof categories])) {
      rules.error = "This site's allowed characters conflict with its required character rules."
    }
  }
  if (rules.minLength > rules.maxLength) rules.error = "This site's minimum password length exceeds the generator's supported maximum."
  return rules
}

export function applySitePasswordRules(options: GenOpts, rules: SitePasswordRules): GenOpts {
  const next = { ...options, length: Math.max(rules.minLength, Math.min(rules.maxLength, options.length)), pattern: rules.pattern, allowedChars: rules.allowedChars }
  const allowed = rules.allowedChars ? new Set(Array.from(rules.allowedChars)) : undefined
  for (const type of ["lower", "upper", "digits", "symbols"] as const) {
    const minimumKey = ({ lower: "minLower", upper: "minUpper", digits: "minDigits", symbols: "minSymbols" } as const)[type]
    if (rules.required[type]) {
      next[type] = true
      next[minimumKey] = Math.max(1, next[minimumKey])
    }
    if (allowed) {
      const chars = type === "symbols" ? options.symbolSet : SETS[type]
      if (!Array.from(chars).some((char) => allowed.has(char))) {
        next[type] = false
        next[minimumKey] = 0
      }
    }
  }
  return next
}
