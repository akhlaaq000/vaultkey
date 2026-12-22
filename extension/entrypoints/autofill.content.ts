export default defineContentScript({
  matches: ["https://*/*", "http://*/*"],
  allFrames: true,
  main() {
    const lastCapture = new WeakMap<HTMLInputElement, string>()
    const autofilledValues = new WeakMap<HTMLInputElement, string>()
    const externalWarnings = new WeakMap<HTMLFormElement, HTMLElement>()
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
      const { password, username } = findFields(document)
      if (!password) return
        const form = password.form
        if (form) {
          const target = externalAction(form, undefined, true)
          if (target) {
            warnExternalAction(form, target, true)
            sendResponse({ ok: false, reason: "external-action", host: target })
            return
          }
        }
      if (username) {
        autofilledValues.set(username, message.u)
        setValue(username, message.u)
      }
      autofilledValues.set(password, message.p)
      setValue(password, message.p)
      sendResponse({ ok: true })
    })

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
