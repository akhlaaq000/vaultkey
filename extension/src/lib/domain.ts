const CONFUSABLES: Record<string, string> = {
  "а": "a", "с": "c", "е": "e", "һ": "h", "і": "i", "ј": "j", "к": "k",
  "м": "m", "о": "o", "р": "p", "ѕ": "s", "т": "t", "х": "x", "у": "y",
  "в": "b", "ԁ": "d", "ɡ": "g", "ӏ": "l", "ո": "n", "г": "r", "զ": "q",
  "Α": "a", "Β": "b", "Ε": "e", "Ζ": "z", "Η": "h", "Ι": "i", "Κ": "k",
  "Μ": "m", "Ν": "n", "Ο": "o", "Ρ": "p", "Τ": "t", "Χ": "x", "Υ": "y",
  "α": "a", "β": "b", "ε": "e", "ζ": "z", "η": "h", "ι": "i", "κ": "k",
  "μ": "m", "ν": "v", "ο": "o", "ρ": "p", "τ": "t", "χ": "x", "υ": "y",
  "ⅼ": "l", "ı": "i", "1": "i", "0": "o"
}

const TWO_LEVEL_SUFFIXES = new Set([
  "ac.uk", "co.uk", "gov.uk", "ltd.uk", "me.uk", "net.uk", "org.uk", "plc.uk",
  "asn.au", "com.au", "edu.au", "gov.au", "net.au", "org.au",
  "co.jp", "ne.jp", "or.jp", "co.nz", "com.br", "com.cn", "com.sg", "com.mx",
  "co.in", "firm.in", "net.in", "org.in", "co.za"
])

function decodePunycode(input: string): string {
  const base = 36, tmin = 1, tmax = 26, skew = 38, damp = 700, initialBias = 72, initialN = 128
  const output: number[] = []
  const delimiter = input.lastIndexOf("-")
  let index = 0
  if (delimiter >= 0) {
    for (const char of input.slice(0, delimiter)) output.push(char.codePointAt(0)!)
    index = delimiter + 1
  }
  let n = initialN, bias = initialBias, outputIndex = 0
  const adapt = (deltaValue: number, points: number, first: boolean) => {
    let delta = first ? Math.floor(deltaValue / damp) : Math.floor(deltaValue / 2)
    delta += Math.floor(delta / points)
    let k = 0
    while (delta > ((base - tmin) * tmax) / 2) {
      delta = Math.floor(delta / (base - tmin))
      k += base
    }
    return k + Math.floor(((base - tmin + 1) * delta) / (delta + skew))
  }
  const digit = (code: number) => code >= 48 && code <= 57 ? code - 22 : code >= 65 && code <= 90 ? code - 65 : code >= 97 && code <= 122 ? code - 97 : base
  while (index < input.length) {
    const oldIndex = outputIndex
    let weight = 1
    for (let k = base; ; k += base) {
      if (index >= input.length) throw new Error("Invalid punycode")
      const value = digit(input.charCodeAt(index++)!)
      if (value >= base) throw new Error("Invalid punycode")
      const threshold = k <= bias ? tmin : k >= bias + tmax ? tmax : k - bias
      outputIndex += value * weight
      if (!Number.isSafeInteger(outputIndex)) throw new Error("Invalid punycode")
      if (value < threshold) break
      weight *= base - threshold
      if (!Number.isSafeInteger(weight)) throw new Error("Invalid punycode")
    }
    const count = output.length + 1
    bias = adapt(outputIndex - oldIndex, count, oldIndex === 0)
    n += Math.floor(outputIndex / count)
    outputIndex %= count
    if (n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) throw new Error("Invalid punycode")
    output.splice(outputIndex++, 0, n)
  }
  return String.fromCodePoint(...output)
}

export function displayHost(host: string): string {
  return host.split(".").map((label) => {
    if (!label.toLowerCase().startsWith("xn--")) return label
    try { return decodePunycode(label.slice(4)) } catch { return label }
  }).join(".")
}

function confusableFold(value: string): string {
  return Array.from(value.normalize("NFKD").toLowerCase(), (char) => CONFUSABLES[char] ?? char).join("")
}

function distance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    let diagonal = prev[0]!
    prev[0] = i
    for (let j = 1; j <= b.length; j++) {
      const above = prev[j]!
      prev[j] = Math.min(prev[j]! + 1, prev[j - 1]! + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1))
      diagonal = above
    }
  }
  return prev[b.length]!
}

function registrableLabel(host: string): string {
  const labels = displayHost(host).toLowerCase().replace(/^www\./, "").split(".")
  if (labels.length > 2 && TWO_LEVEL_SUFFIXES.has(labels.slice(-2).join("."))) return labels.at(-3)!
  return labels.length > 1 ? labels.at(-2)! : labels[0]!
}

export function isLookalikeDomain(currentHost: string, savedHost: string): boolean {
  const current = currentHost.toLowerCase().replace(/^www\./, "")
  const saved = savedHost.toLowerCase().replace(/^www\./, "")
  if (!current || !saved || current === saved || current.endsWith(`.${saved}`)) return false

  const currentLabel = confusableFold(registrableLabel(current))
  const savedLabel = confusableFold(registrableLabel(saved))
  if (!currentLabel || !savedLabel) return false
  if (displayHost(current).split(".").some((label) => {
    const folded = confusableFold(label)
    return folded === savedLabel || folded.startsWith(`${savedLabel}-`)
  })) return true
  if (currentLabel === savedLabel) return true
  if (currentLabel.split("-").includes(savedLabel)) return true
  if (savedLabel.split("-").includes(currentLabel)) return true
  const longest = Math.max(currentLabel.length, savedLabel.length)
  return longest >= 4 && distance(currentLabel, savedLabel) <= (longest >= 10 ? 2 : 1)
}
