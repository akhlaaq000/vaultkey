import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

let captureListener: ((message: unknown, sender: unknown, sendResponse: (response: unknown) => void) => void) | undefined
let runMain: (() => void) | undefined
let popupShadow: ShadowRoot | undefined
const sendMessage = vi.fn(async (): Promise<{
  ok?: boolean
  locked?: boolean
  entries?: { name?: string; url?: string; username?: string; password?: string }[]
}> => ({ ok: true }))
const chromeMock = {
  runtime: {
    sendMessage,
    onMessage: { addListener: vi.fn((listener) => { captureListener = listener }) }
  }
}

describe("content script login capture and autofill", () => {
  beforeAll(async () => {
    vi.stubGlobal("chrome", chromeMock)
    vi.stubGlobal("defineContentScript", (config: { main: () => void }) => config)
    const script = await import("../entrypoints/autofill.content")
    runMain = () => script.default.main(undefined as never)
    runMain()
  })

  beforeEach(() => {
    document.body.innerHTML = ""
    sendMessage.mockClear()
    vi.useRealTimers()
  })

  afterEach(() => vi.useRealTimers())
  afterAll(() => vi.unstubAllGlobals())

  function addInput(form: HTMLFormElement, type: string, value: string, visible = true) {
    const input = document.createElement("input")
    input.type = type
    input.value = value
    Object.defineProperty(input, "offsetParent", { get: () => visible ? document.body : null })
    form.append(input)
    return input
  }

  it("captures visible username and password when the login button is clicked", () => {
    const form = document.createElement("form")
    addInput(form, "email", "alice@example.test")
    addInput(form, "password", "example-secret")
    const button = document.createElement("button")
    button.type = "submit"
    button.textContent = "Log in"
    form.append(button)
    document.body.append(form)
    button.dispatchEvent(new Event("click", { bubbles: true }))
    expect(sendMessage).toHaveBeenCalledWith({
      type: "vk-capture",
      data: { url: location.origin, username: "alice@example.test", password: "example-secret" }
    })
  })

  it("trims captured usernames before saving the pending login", () => {
    const form = document.createElement("form")
    addInput(form, "text", " alice ").name = "username"
    addInput(form, "password", "example-secret")
    const button = document.createElement("button")
    button.type = "submit"
    form.append(button)
    document.body.append(form)
    button.dispatchEvent(new Event("click", { bubbles: true }))

    expect(sendMessage).toHaveBeenCalledWith({
      type: "vk-capture",
      data: { url: location.origin, username: "alice", password: "example-secret" }
    })
  })

  it("does not capture credentials while typing, but captures on the login button click", async () => {
    vi.useFakeTimers()
    const form = document.createElement("form")
    const username = addInput(form, "email", "")
    const password = addInput(form, "password", "")
    const button = document.createElement("button")
    button.type = "submit"
    button.textContent = "Sign in"
    form.append(button)
    document.body.append(form)
    username.value = "alice@example.test"
    username.dispatchEvent(new Event("input", { bubbles: true }))
    password.value = "example-secret"
    password.dispatchEvent(new Event("input", { bubbles: true }))

    await vi.advanceTimersByTimeAsync(1000)

    expect(sendMessage).not.toHaveBeenCalled()
    button.dispatchEvent(new Event("click", { bubbles: true }))
    expect(sendMessage).toHaveBeenCalledOnce()
    expect(sendMessage).toHaveBeenCalledWith({
      type: "vk-capture",
      data: { url: location.origin, username: "alice@example.test", password: "example-secret" }
    })
  })

  it("does not capture the same credentials again when the form is submitted", async () => {
    vi.useFakeTimers()
    const form = document.createElement("form")
    addInput(form, "text", "alice", true).name = "username"
    const password = addInput(form, "password", "example-secret")
    const button = document.createElement("button")
    button.type = "submit"
    form.append(button)
    document.body.append(form)
    password.dispatchEvent(new Event("input", { bubbles: true }))
    await vi.advanceTimersByTimeAsync(1000)
    button.dispatchEvent(new Event("click", { bubbles: true }))
    form.dispatchEvent(new Event("submit", { bubbles: true }))

    expect(sendMessage).toHaveBeenCalledOnce()
  })

  it("finds fixed-position login fields and username fields after the password", () => {
    const form = document.createElement("form")
    const password = addInput(form, "password", "example-secret", false)
    password.autocomplete = "current-password"
    Object.defineProperty(password, "getClientRects", { value: () => [{ width: 120, height: 24 }] })
    const username = addInput(form, "text", "alice@example.test", false)
    username.autocomplete = "username"
    Object.defineProperty(username, "getClientRects", { value: () => [{ width: 120, height: 24 }] })
    const button = document.createElement("button")
    button.type = "button"
    button.textContent = "Log in"
    form.append(button)
    document.body.append(form)
    button.dispatchEvent(new Event("click", { bubbles: true }))

    expect(sendMessage).toHaveBeenCalledWith({
      type: "vk-capture",
      data: { url: location.origin, username: "alice@example.test", password: "example-secret" }
    })
  })

  it("captures a login when the page prevents the form's default submission", () => {
    const form = document.createElement("form")
    addInput(form, "text", "alice", true).name = "username"
    addInput(form, "password", "example-secret")
    const button = document.createElement("button")
    button.type = "submit"
    form.append(button)
    form.addEventListener("submit", (event) => event.preventDefault())
    document.body.append(form)
    button.dispatchEvent(new Event("click", { bubbles: true }))
    const event = new Event("submit", { bubbles: true, cancelable: true })
    form.dispatchEvent(event)

    expect(event.defaultPrevented).toBe(true)
    expect(sendMessage).toHaveBeenCalledOnce()
  })

  it("does not capture empty or hidden password fields", () => {
    const empty = document.createElement("form")
    addInput(empty, "password", "")
    document.body.append(empty)
    empty.dispatchEvent(new Event("submit", { bubbles: true }))
    const hidden = document.createElement("form")
    addInput(hidden, "password", "example-secret", false)
    document.body.append(hidden)
    hidden.dispatchEvent(new Event("submit", { bubbles: true }))
    expect(sendMessage).not.toHaveBeenCalled()
  })

  it("fills visible fields only in response to an explicit fill message", () => {
    const form = document.createElement("form")
    const username = addInput(form, "text", "")
    const password = addInput(form, "password", "")
    const response = vi.fn()
    document.body.append(form)
    captureListener?.({ type: "vk-fill", u: "alice", p: "example-secret" }, {}, response)
    expect(username.value).toBe("alice")
    expect(password.value).toBe("example-secret")
    expect(response).toHaveBeenCalledWith({ ok: true })
  })

  it("shows an isolated side popup when a password field receives focus", async () => {
    sendMessage.mockResolvedValueOnce({
      locked: false,
      entries: [{ name: "Example", username: "alice", password: "example-secret", url: location.origin }]
    })
    const password = addInput(document.createElement("form"), "password", "")
    document.body.append(password.form!)

    password.dispatchEvent(new Event("focusin", { bubbles: true }))
    await new Promise<void>((resolve) => setTimeout(resolve, 0))

    expect(document.querySelector("[data-vaultkey-popup]")).not.toBeNull()
  })

  it("offers a generated password when no credential matches and requests to save it", async () => {
    const attachShadow = Element.prototype.attachShadow
    const attachSpy = vi.spyOn(Element.prototype, "attachShadow").mockImplementation(function (this: Element, init) {
      popupShadow = attachShadow.call(this, init)
      return popupShadow
    })
    sendMessage.mockResolvedValueOnce({ locked: false, entries: [] })
    const form = document.createElement("form")
    const username = addInput(form, "email", "alice@example.test")
    const password = addInput(form, "password", "")
    document.body.append(form)

    password.dispatchEvent(new Event("focusin", { bubbles: true }))
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    popupShadow?.querySelector<HTMLButtonElement>("button.primary")?.click()
    await new Promise<void>((resolve) => setTimeout(resolve, 0))

    expect(password.value).toMatch(/^.{24}$/)
    expect(username.value).toBe("alice@example.test")
    expect(sendMessage).toHaveBeenLastCalledWith({
      type: "vk-capture",
      data: { url: location.origin, username: "alice@example.test", password: password.value }
    })
    attachSpy.mockRestore()
  })

  it("offers an Open login action for saved credentials", async () => {
    const attachShadow = Element.prototype.attachShadow
    const attachSpy = vi.spyOn(Element.prototype, "attachShadow").mockImplementation(function (this: Element, init) {
      popupShadow = attachShadow.call(this, init)
      return popupShadow
    })
    sendMessage.mockResolvedValueOnce({
      locked: false,
      entries: [{ name: "Example", username: "alice", password: "secret", url: "https://example.test/login" }]
    })
    const password = addInput(document.createElement("form"), "password", "")
    document.body.append(password.form!)

    password.dispatchEvent(new Event("focusin", { bubbles: true }))
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    popupShadow?.querySelector<HTMLButtonElement>(".action:not(.primary)")?.click()
    await new Promise<void>((resolve) => setTimeout(resolve, 0))

    expect(sendMessage).toHaveBeenLastCalledWith({
      type: "vk-open-login",
      url: "https://example.test/login"
    })
    attachSpy.mockRestore()
  })

  it("does not offer to save credentials just filled by the extension", async () => {
    vi.useFakeTimers()
    const form = document.createElement("form")
    addInput(form, "text", "").name = "username"
    addInput(form, "password", "")
    document.body.append(form)
    const response = vi.fn()

    captureListener?.({ type: "vk-fill", u: "alice", p: "example-secret" }, {}, response)
    form.dispatchEvent(new Event("submit", { bubbles: true }))
    await vi.advanceTimersByTimeAsync(1000)

    expect(response).toHaveBeenCalledWith({ ok: true })
    expect(sendMessage).not.toHaveBeenCalled()
  })

  it("captures credentials if the user changes a value after autofill", async () => {
    vi.useFakeTimers()
    const form = document.createElement("form")
    addInput(form, "text", "").name = "username"
    const password = addInput(form, "password", "")
    const button = document.createElement("button")
    button.type = "button"
    button.textContent = "Sign in"
    form.append(button)
    document.body.append(form)
    captureListener?.({ type: "vk-fill", u: "alice", p: "old-secret" }, {}, vi.fn())
    password.value = "new-secret"
    password.dispatchEvent(new Event("input", { bubbles: true }))
    button.dispatchEvent(new Event("click", { bubbles: true }))

    expect(sendMessage).toHaveBeenCalledWith({
      type: "vk-capture",
      data: { url: location.origin, username: "alice", password: "new-secret" }
    })
  })

  it("explains that the page must reload when the extension context was invalidated", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    sendMessage.mockRejectedValueOnce(new Error("Extension context invalidated."))
    const form = document.createElement("form")
    addInput(form, "password", "example-secret")
    const button = document.createElement("button")
    button.type = "submit"
    form.append(button)
    document.body.append(form)
    button.dispatchEvent(new Event("click", { bubbles: true }))

    await new Promise<void>((resolve) => setTimeout(resolve, 0))

    expect(warn).toHaveBeenCalledWith("VaultKey was updated while this page was open. Reload the page to enable login capture.")
    warn.mockRestore()
  })

  it("does not answer fill requests if no visible password input exists", () => {
    const response = vi.fn()
    captureListener?.({ type: "vk-fill", u: "alice", p: "example-secret" }, {}, response)
    expect(response).not.toHaveBeenCalled()
  })

  it("blocks filling when the login form submits to a different origin", () => {
    const form = document.createElement("form")
    form.action = "https://evil.example.test/collect"
    addInput(form, "password", "")
    document.body.append(form)
    const response = vi.fn()

    captureListener?.({ type: "vk-fill", u: "alice", p: "example-secret" }, {}, response)

    expect(response).toHaveBeenCalledWith({
      ok: false,
      reason: "external-action",
      host: "https://evil.example.test"
    })
    expect(form.querySelector("input")?.value).toBe("")
  })

  it("reads visible password-field generation constraints", () => {
    const password = document.createElement("input")
    password.type = "password"
    password.minLength = 12
    password.maxLength = 18
    password.pattern = "[A-Z0-9]{12,18}"
    password.setAttribute("passwordrules", "required: upper; required: digit;")
    Object.defineProperty(password, "offsetParent", { get: () => document.body })
    document.body.append(password)
    const response = vi.fn()

    captureListener?.({ type: "vk-password-rules" }, {}, response)

    expect(response).toHaveBeenCalledWith({
      minLength: 12,
      maxLength: 18,
      pattern: "[A-Z0-9]{12,18}",
      passwordRules: "required: upper; required: digit;"
    })
  })

  it("warns and skips login capture when the form sends credentials off-origin", () => {
    const form = document.createElement("form")
    form.action = "https://evil.example.test/collect"
    addInput(form, "password", "example-secret")
    const button = document.createElement("button")
    button.type = "submit"
    button.textContent = "Sign in"
    form.append(button)
    document.body.append(form)

    button.dispatchEvent(new Event("click", { bubbles: true }))

    expect(sendMessage).not.toHaveBeenCalled()
    expect(form.querySelector('[role="alert"]')?.textContent).toContain("evil.example.test")
  })
})
