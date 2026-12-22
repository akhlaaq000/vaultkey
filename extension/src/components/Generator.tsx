import { useEffect, useState } from "react"
import { generatePassword, generatePassphrase, strengthFromBits, type GenOpts, type GenerationResult, type PhraseOpts } from "~lib/crypto"
import { applySitePasswordRules, readSitePasswordRules, type SitePasswordRules } from "~lib/passwordRules"
import type { PasswordRules } from "~lib/types"
import { Btn, Field, Icon, Input, Meter, Msg } from "./ui"

type Mode = "password" | "passphrase"
const passwordDefaults: GenOpts = {
  length: 16,
  lower: true,
  upper: true,
  digits: true,
  symbols: true,
  minLower: 1,
  minUpper: 1,
  minDigits: 1,
  minSymbols: 1,
  symbolSet: "!@#$%^&*()-_=+[]{};:,.?/~",
  startsWith: "",
  endsWith: "",
  excludeSimilar: false,
  exclude: ""
}
const phraseDefaults: PhraseOpts = { wordCount: 4, separator: "-", capitalize: false, addDigit: false }
const characterTypes = [
  ["lower", "Lowercase"],
  ["upper", "Uppercase"],
  ["digits", "Digits"],
  ["symbols", "Symbols"]
] as const
const minKeys = { lower: "minLower", upper: "minUpper", digits: "minDigits", symbols: "minSymbols" } as const

export default function Generator({ onUse, onBack, siteRules }: { onUse?: (p: string) => void; onBack: () => void; siteRules?: PasswordRules }) {
  const [mode, setMode] = useState<Mode>("password")
  const [o, setO] = useState(passwordDefaults)
  const [phrase, setPhrase] = useState(phraseDefaults)
  const [loaded, setLoaded] = useState(false)
  const [result, setResult] = useState<GenerationResult>({ value: "", randomLength: 0, poolSize: 0 })
  const [copied, setCopied] = useState(false)
  const [settingsError, setSettingsError] = useState("")
  const [parsedRules, setParsedRules] = useState<SitePasswordRules>()
  const effectiveOptions = parsedRules?.error ? o : parsedRules ? applySitePasswordRules(o, parsedRules) : o

  useEffect(() => {
    chrome.storage.local.get("genOpts").then(({ genOpts }) => {
      if (genOpts && typeof genOpts === "object") {
        const saved = genOpts as Partial<GenOpts & PhraseOpts> & { mode?: Mode }
        setO({ ...passwordDefaults, ...saved, startsWith: "", endsWith: "" })
        setPhrase({ ...phraseDefaults, ...saved })
        if (saved.mode === "passphrase") setMode("passphrase")
      }
    }, () => setSettingsError("Could not load generator settings."))
      .finally(() => setLoaded(true))
  }, [])

  useEffect(() => {
    if (!siteRules) {
      setParsedRules(undefined)
      return
    }
    setParsedRules(readSitePasswordRules(siteRules))
  }, [siteRules])

  useEffect(() => {
    if (!loaded) return
    const { startsWith: _startsWith, endsWith: _endsWith, ...safeOptions } = o
    void chrome.storage.local.set({ genOpts: { ...safeOptions, ...phrase, mode } })
      .then(() => setSettingsError(""), () => setSettingsError("Could not save generator settings."))
  }, [loaded, mode, o, phrase])

  useEffect(() => {
    if (!loaded) return
    setResult(mode === "password"
      ? parsedRules?.error ? { value: "", error: parsedRules.error, randomLength: 0, poolSize: 0 } : generatePassword(effectiveOptions)
      : generatePassphrase(phrase))
  }, [loaded, mode, effectiveOptions, phrase, parsedRules])

  const pw = result.value
  const bits = mode === "password"
    ? result.randomLength * Math.log2(result.poolSize || 1)
    : phrase.wordCount * Math.log2(1296) + (phrase.addDigit ? Math.log2(10) : 0)
  const strength = strengthFromBits(bits)
  const regen = () => {
    setResult(mode === "password"
      ? parsedRules?.error ? { value: "", error: parsedRules.error, randomLength: 0, poolSize: 0 } : generatePassword(effectiveOptions)
      : generatePassphrase(phrase))
  }
  const changeOption = <K extends keyof GenOpts>(key: K, value: GenOpts[K]) => setO((current) => ({ ...current, [key]: value }))

  return (
    <div className="p-4">
      <h2 className="mb-2 text-lg font-semibold">Password generator</h2>
      <div className="mb-3 flex gap-2">
        <Btn v={mode === "password" ? "primary" : "ghost"} onClick={() => setMode("password")}>Password</Btn>
        <Btn v={mode === "passphrase" ? "primary" : "ghost"} onClick={() => setMode("passphrase")}>Passphrase</Btn>
      </div>
      <div className="flex gap-2">
        <Input readOnly value={pw} aria-label="Generated password" className="font-mono" />
        <Btn disabled={!pw} onClick={async () => { await navigator.clipboard.writeText(pw); setCopied(true); setTimeout(() => setCopied(false), 1200) }}>
          {copied ? <><Icon name="check" /> Copied</> : "Copy"}
        </Btn>
      </div>
      <Meter pw={pw} bits={bits} />
      <p className="text-xs text-slate-600 dark:text-slate-400">
        {pw ? `${strength.label} · ~${bits.toFixed(1)} bits` : result.error || "Select at least one character type"}
      </p>
      {parsedRules && !parsedRules.error && <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
        Using visible site rules: {parsedRules.minLength}–{parsedRules.maxLength} characters
        {parsedRules.allowedChars ? " · allowed characters applied" : ""}
        {parsedRules.pattern ? " · pattern checked" : ""}
      </p>}
      {result.error && <Msg>{result.error}</Msg>}
      {settingsError && <Msg>{settingsError}</Msg>}

      {mode === "password" ? <>
        <Field label={`Length: ${effectiveOptions.length}`} className="mt-3 block text-xs text-slate-600 dark:text-slate-400">
          <input type="range" min={parsedRules?.minLength ?? 8} max={parsedRules?.maxLength ?? 128} value={effectiveOptions.length} onChange={(e) => changeOption("length", +e.target.value)} className="w-full" aria-label="Password length slider" />
          <Input type="number" min={parsedRules?.minLength ?? 8} max={parsedRules?.maxLength ?? 128} value={effectiveOptions.length} onChange={(e) => changeOption("length", +e.target.value)} aria-label="Password length" className="!py-1" />
        </Field>
        <div className="my-2 grid grid-cols-2 gap-2 text-sm">
          {characterTypes.map(([key, label]) => {
            const minKey = minKeys[key]
            return <div key={key} className="flex items-center gap-1">
              <label className="min-w-0 flex-1">
                <input type="checkbox" className="mr-1" checked={effectiveOptions[key]} onChange={(e) => changeOption(key, e.target.checked)} />
                {label}
              </label>
              <label className="text-xs text-slate-500">Min
                <Input type="number" min={0} max={10} value={effectiveOptions[minKey]} disabled={!effectiveOptions[key]} aria-label={`Minimum ${label.toLowerCase()}`} onChange={(e) => changeOption(minKey, +e.target.value)} className="!w-14 !px-1 !py-1" />
              </label>
            </div>
          })}
        </div>
        {effectiveOptions.symbols && <Field label="Symbol set"><Input value={o.symbolSet} onChange={(e) => changeOption("symbolSet", e.target.value)} /></Field>}
        <Field label="Starts with"><Input value={o.startsWith} onChange={(e) => changeOption("startsWith", e.target.value)} /></Field>
        <Field label="Ends with"><Input value={o.endsWith} onChange={(e) => changeOption("endsWith", e.target.value)} /></Field>
        <label className="mr-3 text-xs"><input type="checkbox" className="mr-1" checked={o.excludeSimilar} onChange={(e) => changeOption("excludeSimilar", e.target.checked)} />Exclude similar (0 O o 1 l I |)</label>
        <Field label="Exclude these characters" className="mt-2 block text-xs text-slate-600 dark:text-slate-400">
          <Input value={o.exclude} onChange={(e) => changeOption("exclude", e.target.value)} />
        </Field>
      </> : <>
        <Field label={`Word count: ${phrase.wordCount}`} className="mt-3 block text-xs text-slate-600 dark:text-slate-400">
          <input type="range" min={3} max={10} value={phrase.wordCount} onChange={(e) => setPhrase({ ...phrase, wordCount: +e.target.value })} className="w-full" aria-label="Passphrase word count" />
          <Input type="number" min={3} max={10} value={phrase.wordCount} onChange={(e) => setPhrase({ ...phrase, wordCount: +e.target.value })} aria-label="Word count" className="!py-1" />
        </Field>
        <Field label="Separator">
          <select value={phrase.separator} onChange={(e) => setPhrase({ ...phrase, separator: e.target.value as PhraseOpts["separator"] })} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800">
            <option value="-">Hyphen (-)</option><option value=".">Period (.)</option><option value="_">Underscore (_)</option><option value=" ">Space</option><option value="">None</option>
          </select>
        </Field>
        <div className="my-2 flex gap-4 text-xs">
          <label><input type="checkbox" className="mr-1" checked={phrase.capitalize} onChange={(e) => setPhrase({ ...phrase, capitalize: e.target.checked })} />Capitalise each word</label>
          <label><input type="checkbox" className="mr-1" checked={phrase.addDigit} onChange={(e) => setPhrase({ ...phrase, addDigit: e.target.checked })} />Add a digit</label>
        </div>
      </>}

      <div className="mt-3 flex gap-2">
        <Btn v="primary" className="flex-1" onClick={regen}>Regenerate</Btn>
        {onUse && <Btn disabled={!pw} onClick={() => onUse(pw)}>Use password</Btn>}
        <Btn onClick={onBack}>Back</Btn>
      </div>
    </div>
  )
}
