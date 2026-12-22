export default defineContentScript({
  matches: ["https://*/*", "http://*/*"],
  allFrames: true,
  main() {
    const lastCapture = new WeakMap<HTMLInputElement, string>()
    const autofilledValues = new WeakMap<HTMLInputElement, string>()
    const externalWarnings = new WeakMap<HTMLFormElement, HTMLElement>()
    let sidePopup: HTMLElement | null = null
    let sidePopupPassword: HTMLInputElement | null = null
    let sidePopupPanel: HTMLElement | null = null
    const visible = (el: HTMLInputElement) => {
      if (el.type === "hidden" || el.disabled || el.readOnly) return false
      const style = getComputedStyle(el)
      return style.display !== "none" && style.visibility !== "hidden" &&
        style.visibility !== "collapse" && (el.getClientRects().length > 0 || el.offsetParent !== null)
    }
    const setValue = (el: HTMLInputElement, value: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value)
      el.dispatchEvent(new Event("input", { bubbles: true }))
      el.dispatchEvent(new Event("change", { bubbles: true }))
    }
    function findFields(root: ParentNode) {
      const inputs = [...root.querySelectorAll<HTMLInputElement>("input")].filter(visible)
      const passwords = inputs.filter((input) => input.type === "password")
      const password = passwords.find((input) => input.autocomplete === "current-password") ?? passwords[0]
      const candidates = inputs.filter((input) =>
        input !== password && ["text", "email", "tel"].includes(input.type)
      )
      const username = candidates.find((input) => input.autocomplete === "username") ??
        candidates.find((input) => /user(name)?|email|login|account/i.test(
          `${input.name} ${input.id} ${input.getAttribute("aria-label") ?? ""} ${input.placeholder}`
        )) ??
        (password && candidates.slice(0, inputs.indexOf(password)).at(-1)) ??
        (candidates.length === 1 ? candidates[0] : undefined)
      return { password, username }
    }
    function externalAction(form: HTMLFormElement, submitter?: HTMLElement, checkAll = false) {
      const targets = checkAll
        ? [form.getAttribute("action") || location.href, ...[...form.querySelectorAll<HTMLElement>("[formaction]")].map((el) => el.getAttribute("formaction") ?? "")]
        : [submitter?.getAttribute("formaction") || form.getAttribute("action") || location.href]
      for (const target of targets) {
        try {
          const action = new URL(target || location.href, location.href)
          if (action.origin !== location.origin) return action.origin === "null" ? action.href : action.origin
        } catch {
          return "an invalid destination"
        }
      }
      return ""
    }
    function warnExternalAction(form: HTMLFormElement, host: string, blockedFill = false) {
      let warning = externalWarnings.get(form)
      if (!warning) {
        warning = document.createElement("div")
        warning.setAttribute("role", "alert")
        warning.setAttribute("aria-live", "assertive")
        warning.style.cssText = "margin:8px 0;padding:10px;border:2px solid #b91c1c;border-radius:6px;background:#fef2f2;color:#7f1d1d;font:600 14px/1.4 sans-serif"
        form.prepend(warning)
        externalWarnings.set(form, warning)
      }
      warning.textContent = blockedFill
        ? `VaultKey blocked autofill: this form sends passwords to ${host}, not ${location.origin}.`
        : `Warning: this form sends credentials to ${host}, not ${location.origin}. VaultKey did not save them.`
    }
    function fillCredentials(usernameValue: string, passwordValue: string, targetPassword?: HTMLInputElement) {
      const { password: detectedPassword, username } = findFields(targetPassword?.form ?? document)
      const password = targetPassword ?? detectedPassword
      if (!password) return { ok: false }
      const form = password.form
      if (form) {
        const target = externalAction(form, undefined, true)
        if (target) {
          warnExternalAction(form, target, true)
          return { ok: false, reason: "external-action", host: target }
        }
      }
      if (username) {
        autofilledValues.set(username, usernameValue)
        setValue(username, usernameValue)
      }
      autofilledValues.set(password, passwordValue)
      setValue(password, passwordValue)
      return { ok: true }
    }
    function generatePassword() {
      const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*()-_=+"
      const limit = Math.floor(256 / alphabet.length) * alphabet.length
      const result: string[] = []
      while (result.length < 24) {
        const bytes = crypto.getRandomValues(new Uint8Array(32))
        for (const byte of bytes) {
          if (byte >= limit) continue
          result.push(alphabet[byte % alphabet.length]!)
          if (result.length === 24) break
        }
      }
      return result.join("")
    }
    function closeSidePopup() {
      sidePopup?.remove()
      sidePopup = null
      sidePopupPassword = null
      sidePopupPanel = null
    }
    function positionSidePopup(password: HTMLInputElement) {
      if (!sidePopup) return
      const rect = password.getBoundingClientRect()
      if (!sidePopupPanel) return
      const panelRect = sidePopupPanel.getBoundingClientRect()
      const margin = 8
      let left = rect.right + margin
      if (left + panelRect.width > window.innerWidth - margin) left = rect.left - panelRect.width - margin
      if (left < margin) left = Math.max(margin, rect.left)
      let top = rect.top
      if (top + panelRect.height > window.innerHeight - margin) top = Math.max(margin, window.innerHeight - panelRect.height - margin)
      sidePopup.style.left = `${left}px`
      sidePopup.style.top = `${Math.max(margin, top)}px`
    }
    async function openSidePopup(password: HTMLInputElement) {
      if (sidePopupPassword === password) return
      closeSidePopup()
      sidePopupPassword = password
      const host = document.createElement("div")
      host.setAttribute("data-vaultkey-popup", "")
      host.style.cssText = "position:fixed;z-index:2147483647;pointer-events:auto;"
      document.documentElement.append(host)
      sidePopup = host
      const shadow = host.attachShadow({ mode: "closed" })
      const style = document.createElement("style")
      style.textContent = `
        :host { all: initial; }
        .panel { box-sizing:border-box;width:280px;max-height:360px;overflow:auto;padding:10px;border:1px solid #cbd5e1;border-radius:12px;background:#fff;color:#0f172a;font:13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;box-shadow:0 12px 32px rgba(15,23,42,.22); }
        .header { display:flex;align-items:center;gap:8px;margin-bottom:8px; }
        .mark { display:grid;place-items:center;width:26px;height:26px;border-radius:8px;background:#4f46e5;color:#fff;font-weight:800;font-size:13px; }
        .title { flex:1;font-weight:700;font-size:13px; }
        .close { border:0;border-radius:6px;background:transparent;color:#64748b;font-size:18px;line-height:1;cursor:pointer;padding:4px 7px; }
        .entry { width:100%;box-sizing:border-box;display:flex;align-items:center;gap:8px;margin-top:6px;padding:9px;border:1px solid #e2e8f0;border-radius:9px;background:#f8fafc;color:inherit;text-align:left;font:inherit; }
        .actions { display:flex;gap:6px; }
        .action { border:1px solid #cbd5e1;border-radius:7px;background:#fff;color:#334155;padding:6px 8px;cursor:pointer;font:600 11px/1.2 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;white-space:nowrap; }
        .action:hover { border-color:#818cf8;background:#eef2ff;color:#3730a3; }
        .primary { border-color:#4f46e5;background:#4f46e5;color:#fff; }
        .primary:hover { background:#4338ca;color:#fff; }
        .text { min-width:0;flex:1; }
        .name { display:block;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap; }
        .username { display:block;color:#64748b;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px; }
        .fill { color:#4f46e5;font-weight:700;font-size:12px; }
        .empty { margin:8px 2px 2px;color:#64748b;text-align:center; }`
      const panel = document.createElement("div")
      panel.className = "panel"
      panel.setAttribute("role", "dialog")
      panel.setAttribute("aria-label", "VaultKey credentials")
      const header = document.createElement("div")
      header.className = "header"
      const mark = document.createElement("span")
      mark.className = "mark"
      mark.textContent = "V"
      const title = document.createElement("span")
      title.className = "title"
      title.textContent = "VaultKey"
      const close = document.createElement("button")
      close.className = "close"
      close.type = "button"
      close.setAttribute("aria-label", "Close")
      close.textContent = "×"
      close.addEventListener("click", closeSidePopup)
      header.append(mark, title, close)
      const content = document.createElement("div")
      content.className = "content"
      const loading = document.createElement("div")
      loading.className = "empty"
      loading.textContent = "Loading…"
      content.append(loading)
      panel.append(header, content)
      shadow.append(style, panel)
      sidePopupPanel = panel
      positionSidePopup(password)
      try {
        const result = await chrome.runtime.sendMessage({ type: "vk-suggestions", url: location.href })
        if (sidePopup !== host || sidePopupPassword !== password) return
        const entries = Array.isArray(result?.entries) ? result.entries : []
        const addEmptyMessage = (text: string) => {
          const empty = document.createElement("div")
          empty.className = "empty"
          empty.textContent = text
          content.append(empty)
        }
        if (result?.locked) {
          content.replaceChildren()
          addEmptyMessage("Unlock VaultKey to see saved credentials.")
          addEmptyMessage("You can still create a new password for this login.")
        } else if (!entries.length) {
          content.replaceChildren()
          addEmptyMessage("No saved credentials match this site.")
        } else {
          content.replaceChildren()
          entries.forEach((entry: { name?: string; url?: string; username?: string; password?: string }) => {
            const row = document.createElement("div")
            row.className = "entry"
            const text = document.createElement("span")
            text.className = "text"
            const name = document.createElement("span")
            name.className = "name"
            name.textContent = entry.name || "Credential"
            const username = document.createElement("span")
            username.className = "username"
            username.textContent = entry.username || "No username"
            text.append(name, username)
            const actions = document.createElement("span")
            actions.className = "actions"
            const fillButton = document.createElement("button")
            fillButton.type = "button"
            fillButton.className = "action primary"
            fillButton.textContent = "Fill"
            fillButton.addEventListener("click", (event) => {
              event.preventDefault()
              event.stopPropagation()
              const result = fillCredentials(entry.username ?? "", entry.password ?? "")
              if (result.ok) closeSidePopup()
              else addEmptyMessage("VaultKey blocked filling because this form sends passwords elsewhere.")
            })
            const openButton = document.createElement("button")
            openButton.type = "button"
            openButton.className = "action"
            openButton.textContent = "Open login"
            openButton.addEventListener("click", async (event) => {
              event.preventDefault()
              event.stopPropagation()
              try {
                const opened = await chrome.runtime.sendMessage({ type: "vk-open-login", url: entry.url })
                if (!opened?.ok) addEmptyMessage("Could not open this login page.")
              } catch {
                addEmptyMessage("Could not open this login page.")
              }
            })
            actions.append(fillButton, openButton)
            row.append(text, actions)
            content.append(row)
          })
        }
        if (!entries.length) {
          const create = document.createElement("button")
          create.type = "button"
          create.className = "action primary"
          create.style.cssText = "display:block;width:100%;margin-top:10px;padding:9px"
          create.textContent = "Create password & fill"
          create.addEventListener("click", async (event) => {
            event.preventDefault()
            event.stopPropagation()
            const passwordValue = generatePassword()
            const { username } = findFields(sidePopupPassword?.form ?? document)
            const usernameValue = username?.value.trim() ?? ""
            const filled = sidePopupPassword
              ? fillCredentials(usernameValue, passwordValue, sidePopupPassword)
              : { ok: false }
            if (!filled.ok) {
              addEmptyMessage("VaultKey blocked filling because this form sends passwords elsewhere.")
              return
            }
            try {
              const saved = await chrome.runtime.sendMessage({
                type: "vk-capture",
                data: { url: location.origin, username: usernameValue, password: passwordValue }
              })
              if (saved?.ok) closeSidePopup()
              else addEmptyMessage("Password filled, but VaultKey could not open the save prompt.")
            } catch {
              addEmptyMessage("Password filled, but VaultKey could not open the save prompt.")
            }
          })
          content.append(create)
        }
        positionSidePopup(password)
      } catch {
        if (sidePopup !== host) return
        const empty = document.createElement("div")
        empty.className = "empty"
        empty.textContent = "Could not load VaultKey credentials."
        content.replaceChildren(empty)
        positionSidePopup(password)
      }
    }
    async function capture(root: ParentNode, input?: HTMLInputElement, submitter?: HTMLElement) {
        const { password, username } = findFields(root)
        if (!password || (input && input !== password) || !password.value) return
        const form = password.form
        if (form) {
          const target = externalAction(form, submitter)
          if (target) {
            warnExternalAction(form, target)
            return
          }
        }
        const markedFields = [password, username].filter((field): field is HTMLInputElement => !!field && autofilledValues.has(field))
        const userEditedAutofill = markedFields.some((field) => field.value !== autofilledValues.get(field))
        if (markedFields.length && !userEditedAutofill) return
        if (userEditedAutofill) markedFields.forEach((field) => autofilledValues.delete(field))
        const data = { url: location.origin, username: username?.value.trim() ?? "", password: password.value }
        const fingerprint = JSON.stringify(data)
        if (lastCapture.get(password) === fingerprint) return
        lastCapture.set(password, fingerprint)
        try {
          const result = await chrome.runtime.sendMessage({ type: "vk-capture", data })
          if (!result?.ok && lastCapture.get(password) === fingerprint) lastCapture.delete(password)
        } catch (error) {
          if (lastCapture.get(password) === fingerprint) lastCapture.delete(password)
          if (error instanceof Error && error.message.includes("Extension context invalidated")) {
            console.warn("VaultKey was updated while this page was open. Reload the page to enable login capture.")
          } else {
            console.warn("Could not send login details to VaultKey.", error)
          }
        }
    }
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
        if (message?.type === "vk-password-rules") {
          const passwords = [...document.querySelectorAll<HTMLInputElement>('input[type="password"]')].filter(visible)
          const password = passwords.find((input) => input.autocomplete === "new-password") ?? passwords[0]
          const rules = password ? {
            minLength: password.minLength > 0 ? password.minLength : undefined,
            maxLength: password.maxLength >= 0 ? password.maxLength : undefined,
            pattern: password.getAttribute("pattern") || undefined,
            passwordRules: password.getAttribute("passwordrules") || undefined
          } : null
          sendResponse(rules && Object.values(rules).some((value) => value !== undefined) ? rules : null)
          return
        }
        if (message?.type !== "vk-fill") return
      const result = fillCredentials(message.u, message.p)
      if (result.ok) sendResponse({ ok: true })
      else if (result.reason === "external-action") sendResponse(result)
    })

    document.addEventListener("focusin", (event) => {
      if (!(event.target instanceof HTMLInputElement) || event.target.type !== "password" || !visible(event.target)) return
      void openSidePopup(event.target)
    })

    document.addEventListener("click", (event) => {
      if (!(event.target instanceof Element)) return
      if (event.target.closest("[data-vaultkey-popup]")) return
      if (!(event.target instanceof HTMLInputElement) || event.target.type !== "password") closeSidePopup()
    })

    window.addEventListener("resize", () => {
      if (sidePopupPassword) positionSidePopup(sidePopupPassword)
    })
    window.addEventListener("scroll", () => {
      if (sidePopupPassword) positionSidePopup(sidePopupPassword)
    }, true)

    document.addEventListener("click", (event) => {
      if (!(event.target instanceof Element)) return
      const control = event.target.closest<HTMLElement>("button, input[type=submit], input[type=image], [role=button]")
      if (!control || ("disabled" in control && control.disabled)) return
      const label = `${control.textContent ?? ""} ${control.getAttribute("aria-label") ?? ""} ${control.getAttribute("value") ?? ""}`
      const isSubmit = control instanceof HTMLButtonElement
        ? !control.type || control.type === "submit"
        : control instanceof HTMLInputElement
          ? ["submit", "image"].includes(control.type)
          : false
      if (!isSubmit && !/\b(log ?in|sign ?in|submit)\b/i.test(label)) return
      const root = control.closest("form") ?? document
      const { password } = findFields(root)
      if (password) void capture(root, password, control)
    }, true)

    document.addEventListener("submit", (event) => {
      if (!(event.target instanceof HTMLFormElement)) return
      const { password } = findFields(event.target)
      if (password) void capture(event.target, password, event.submitter instanceof HTMLElement ? event.submitter : undefined)
    }, true)
  }
})
