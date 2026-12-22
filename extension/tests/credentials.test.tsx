import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import EntryForm from "../src/components/EntryForm"
import Vault from "../src/components/Vault"
import type { Entry, Pending } from "../src/lib/types"
import type { Session } from "../src/lib/vault"

const listeners = new Set<(changes: Record<string, { newValue?: unknown }>, area: string) => void>()
let storedPending: Pending | undefined
const chromeMock = {
  storage: {
    session: {
      get: vi.fn(async () => ({ pending: storedPending })),
      remove: vi.fn(async () => { storedPending = undefined })
    },
    local: {
      get: vi.fn(async () => ({})),
      set: vi.fn(async (_value: Record<string, unknown>) => undefined)
    },
    onChanged: {
      addListener: vi.fn((listener) => listeners.add(listener)),
      removeListener: vi.fn((listener) => listeners.delete(listener))
    }
  },
  action: { setBadgeText: vi.fn(async () => undefined) },
  tabs: { query: vi.fn(async () => [{ id: 5, url: "https://bank.example.test/login" }]), sendMessage: vi.fn() }
}
const session = { key: {} as CryptoKey, email: "alice@example.test", version: 0, entries: [] } as Session
const entry = (overrides: Partial<Entry> = {}): Entry => ({
  id: "entry-1", name: "Bank", url: "https://bank.example.test", username: "alice",
  password: "example-secret", notes: "finance", updated: 1, ...overrides
})
const isSavePrompt = (_: string, element?: Element | null) =>
  element?.tagName === "DIV" && element.className.includes("bg-[var(--accent-soft)]") &&
  (element.textContent ?? "").startsWith("Save login for")

describe("credential form and vault list", () => {
  beforeEach(() => {
    listeners.clear()
    storedPending = undefined
    vi.clearAllMocks()
    vi.stubGlobal("chrome", chromeMock)
    vi.stubGlobal("confirm", vi.fn(() => true))
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: vi.fn(async () => undefined) } })
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it("requires a name and password before adding a credential", () => {
    const onSave = vi.fn()
    render(<EntryForm initial={{}} all={[]} onSave={onSave} onCancel={vi.fn()} />)
    fireEvent.click(screen.getByRole("button", { name: "Save" }))
    expect(screen.getByText("Name and password are required.")).toBeTruthy()
    expect(onSave).not.toHaveBeenCalled()
  })

  it("adds a credential with trimmed fields", () => {
    const onSave = vi.fn()
    render(<EntryForm initial={{}} all={[]} onSave={onSave} onCancel={vi.fn()} />)
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "  Mail  " } })
    fireEvent.change(screen.getByLabelText("Website URL"), { target: { value: " https://mail.example.test " } })
    fireEvent.change(screen.getByLabelText("Username / Email"), { target: { value: " alice " } })
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "secret" } })
    fireEvent.click(screen.getByRole("button", { name: "Save" }))
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      name: "Mail", url: "https://mail.example.test", username: "alice", password: "secret"
    }))
  })

  it("warns when a password is already used by another entry", () => {
    render(<EntryForm initial={{}} all={[entry()]} onSave={vi.fn()} onCancel={vi.fn()} />)
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "example-secret" } })
    expect(screen.getByText(/This password is already used in another entry/)).toBeTruthy()
  })

  it("edits an existing credential without changing its id", () => {
    const onSave = vi.fn()
    const original = entry()
    render(<EntryForm initial={original} all={[original]} onSave={onSave} onCancel={vi.fn()} />)
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Updated bank" } })
    fireEvent.click(screen.getByRole("button", { name: "Save" }))
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ id: "entry-1", name: "Updated bank" }))
  })

  it("confirms deletion of an existing credential", () => {
    const onDelete = vi.fn()
    const original = entry()
    render(<EntryForm initial={original} all={[original]} onSave={vi.fn()} onDelete={onDelete} onCancel={vi.fn()} />)
    fireEvent.click(screen.getByRole("button", { name: "Delete" }))
    expect(window.confirm).toHaveBeenCalled()
    expect(onDelete).toHaveBeenCalledOnce()
  })

  it("searches visible credentials by name, URL, username, and notes", async () => {
    const entries = [
      entry(),
      entry({ id: "hidden", name: "Hidden", password: "secret", deleted: true }),
      entry({ id: "second", name: "Shopping", username: "buyer", url: "https://shop.example.test", notes: "orders" })
    ]
    render(<Vault s={{ ...session, entries }} synced onAdd={vi.fn()} onEdit={vi.fn()} onUpdate={vi.fn()} onGen={vi.fn()} onSettings={vi.fn()} onLock={vi.fn()} />)
    await waitFor(() => expect(chromeMock.tabs.query).toHaveBeenCalled())

    const search = screen.getByPlaceholderText("Search vault…")
    for (const term of ["Bank", "bank.example.test", "alice", "finance"]) {
      fireEvent.change(search, { target: { value: term } })
      expect(screen.getByText("alice")).toBeTruthy()
    }
    expect(screen.queryByText("Hidden")).toBeNull()
    fireEvent.change(search, { target: { value: "buyer" } })
    expect(screen.getByText("buyer")).toBeTruthy()
    expect(screen.queryByText("alice")).toBeNull()
    fireEvent.change(search, { target: { value: "orders" } })
    expect(screen.getByText("buyer")).toBeTruthy()
    fireEvent.change(search, { target: { value: "not found" } })
    expect(screen.getByText("No matches.")).toBeTruthy()
  })

  it("renders a compact credential row with hover edit and copy actions", async () => {
    const original = entry()
    const onEdit = vi.fn()
    render(<Vault s={{ ...session, entries: [original] }} synced onAdd={vi.fn()} onEdit={onEdit} onUpdate={vi.fn()} onGen={vi.fn()} onSettings={vi.fn()} onLock={vi.fn()} />)
    await waitFor(() => expect(chromeMock.tabs.query).toHaveBeenCalled())
    expect(screen.queryByText("Bank")).toBeNull()
    expect(screen.getByText("alice")).toBeTruthy()
    expect(screen.getByRole("button", { name: "Autofill alice" }).textContent).toContain("••••••")
    expect(screen.getByRole("button", { name: "Edit" }).parentElement?.className).toContain("opacity-0")
    expect(document.querySelectorAll("[title]")).toHaveLength(0)
    fireEvent.click(screen.getByRole("button", { name: "Autofill alice" }))
    await waitFor(() => expect(chromeMock.tabs.sendMessage).toHaveBeenCalledWith(5, {
      type: "vk-fill", u: "alice", p: "example-secret"
    }))
    fireEvent.click(screen.getByRole("button", { name: "Edit" }))
    expect(onEdit).toHaveBeenCalledWith(original)
    fireEvent.click(screen.getByRole("button", { name: "Copy username" }))
    fireEvent.click(screen.getByRole("button", { name: "Copy password" }))
    expect(navigator.clipboard.writeText).toHaveBeenNthCalledWith(1, "alice")
    expect(navigator.clipboard.writeText).toHaveBeenNthCalledWith(2, "example-secret")
  })

  it("keeps copy and edit action columns aligned when a username is missing", async () => {
    render(<Vault s={{ ...session, entries: [entry(), entry({ id: "no-username", username: "" })] }} synced onAdd={vi.fn()} onEdit={vi.fn()} onUpdate={vi.fn()} onGen={vi.fn()} onSettings={vi.fn()} onLock={vi.fn()} />)
    await waitFor(() => expect(chromeMock.tabs.query).toHaveBeenCalled())

    const rows = screen.getAllByRole("button", { name: "Copy password" }).map((button) => button.closest(".group"))
    expect(rows).toHaveLength(2)
    for (const row of rows) {
      expect(row?.children).toHaveLength(4)
      expect(row?.children[1]?.getAttribute("class")).toContain("w-7")
      expect(row?.children[3]?.getAttribute("class")).toContain("opacity-0")
    }
    expect(screen.getAllByRole("button", { name: "Copy username" })).toHaveLength(1)
    expect(screen.getByRole("button", { name: "Copy username" }).querySelector("svg")?.getAttribute("data-icon")).toBe("user")
    expect(screen.getAllByRole("button", { name: "Copy password" })[0]?.querySelector("svg")?.getAttribute("data-icon")).toBe("key")
  })

  it("shows one matching-domain heading above multiple credential rows", async () => {
    const entries = [
      entry(),
      entry({ id: "second-bank-login", name: "Bank work", username: "work-alice" })
    ]
    render(<Vault s={{ ...session, entries }} synced onAdd={vi.fn()} onEdit={vi.fn()} onUpdate={vi.fn()} onGen={vi.fn()} onSettings={vi.fn()} onLock={vi.fn()} />)
    await waitFor(() => expect(chromeMock.tabs.query).toHaveBeenCalled())

    expect(screen.getAllByText("Matches this site")).toHaveLength(1)
    expect(screen.getByText("bank.example.test")).toBeTruthy()
    expect(screen.queryByText("Bank")).toBeNull()
    expect(screen.queryByText("Bank work")).toBeNull()
    expect(screen.getByText("alice")).toBeTruthy()
    expect(screen.getByText("work-alice")).toBeTruthy()
  })

  it("explains when the current domain resembles the saved domain", async () => {
    chromeMock.tabs.query.mockResolvedValueOnce([{ id: 5, url: "https://g1thub.com" }])
    render(<Vault s={{ ...session, entries: [entry({ url: "https://github.com" })] }} synced onAdd={vi.fn()} onEdit={vi.fn()} onUpdate={vi.fn()} onGen={vi.fn()} onSettings={vi.fn()} onLock={vi.fn()} />)
    await waitFor(() => expect(chromeMock.tabs.query).toHaveBeenCalled())

    fireEvent.click(screen.getByRole("button", { name: "Autofill alice" }))

    expect(window.confirm).toHaveBeenCalledWith("This looks like github.com but isn't. Fill anyway?")
  })

  it("reports when autofill was blocked by an external form destination", async () => {
    chromeMock.tabs.sendMessage.mockResolvedValueOnce({ ok: false, reason: "external-action", host: "evil.xyz" })
    render(<Vault s={{ ...session, entries: [entry()] }} synced onAdd={vi.fn()} onEdit={vi.fn()} onUpdate={vi.fn()} onGen={vi.fn()} onSettings={vi.fn()} onLock={vi.fn()} />)
    await waitFor(() => expect(chromeMock.tabs.query).toHaveBeenCalled())

    fireEvent.click(screen.getByRole("button", { name: "Autofill alice" }))

    expect(await screen.findByText(/Fill blocked: form sends passwords to evil.xyz/)).toBeTruthy()
  })

  it("offers a pending captured login and removes it when saved or dismissed", async () => {
    const onAdd = vi.fn()
    const pending = { url: "https://bank.example.test/login", username: "alice", password: "example-secret" }
    storedPending = pending
    render(<Vault s={session} synced onAdd={onAdd} onEdit={vi.fn()} onUpdate={vi.fn()} onGen={vi.fn()} onSettings={vi.fn()} onLock={vi.fn()} />)
    expect(await screen.findByText(isSavePrompt)).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Save" }))
    expect(onAdd).toHaveBeenCalledWith(pending)
    await waitFor(() => expect(chromeMock.action.setBadgeText).toHaveBeenCalledWith({ text: "" }))
    expect(chromeMock.storage.session.remove).toHaveBeenCalledWith("pending")

    storedPending = { url: "https://bank.example.test/login", username: "alice", password: "example-secret" }
    render(<Vault s={session} synced onAdd={onAdd} onEdit={vi.fn()} onUpdate={vi.fn()} onGen={vi.fn()} onSettings={vi.fn()} onLock={vi.fn()} />)
    fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }))
    await waitFor(() => expect(chromeMock.storage.session.remove).toHaveBeenCalledWith("pending"))
  })

  it("stages a changed password and only promotes it after explicit login confirmation", async () => {
    const original = entry()
    const onUpdate = vi.fn((_next: Entry) => undefined)
    const onAdd = vi.fn()
    storedPending = { url: "https://www.bank.example.test/login", username: " alice ", password: "new-secret" }
    render(<Vault s={{ ...session, entries: [original] }} synced onAdd={onAdd} onEdit={vi.fn()} onUpdate={onUpdate} onGen={vi.fn()} onSettings={vi.fn()} onLock={vi.fn()} />)
    expect(await screen.findByText(/Stage new password for/)).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Stage password" }))

    await waitFor(() => expect(chromeMock.storage.session.remove).toHaveBeenCalledWith("pending"))
    expect(onUpdate).toHaveBeenNthCalledWith(1, { ...original, pendingPassword: "new-secret", updated: expect.any(Number) })
    expect(onAdd).not.toHaveBeenCalled()

    cleanup()
    storedPending = { url: "https://bank.example.test/login", username: "alice", password: "new-secret" }
    render(<Vault s={{ ...session, entries: [{ ...original, pendingPassword: "new-secret" }] }} synced onAdd={onAdd} onEdit={vi.fn()} onUpdate={onUpdate} onGen={vi.fn()} onSettings={vi.fn()} onLock={vi.fn()} />)
    expect(await screen.findByText(/Only confirm after the site accepts the login/)).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Confirm successful login" }))
    expect(onUpdate).toHaveBeenNthCalledWith(2, {
      ...original, password: "new-secret", pendingPassword: undefined, updated: expect.any(Number)
    })
  })

  it("silently clears a captured login when the matching password is unchanged", async () => {
    storedPending = { url: "https://bank.example.test/login", username: "alice", password: "example-secret" }
    render(<Vault s={{ ...session, entries: [entry()] }} synced onAdd={vi.fn()} onEdit={vi.fn()} onUpdate={vi.fn()} onGen={vi.fn()} onSettings={vi.fn()} onLock={vi.fn()} />)
    await waitFor(() => expect(chromeMock.storage.session.remove).toHaveBeenCalledWith("pending"))
    expect(screen.queryByText(/Save login for/)).toBeNull()
    expect(screen.queryByText(/Update password for/)).toBeNull()
  })

  it("updates a visible popup when session storage receives a captured login", async () => {
    render(<Vault s={session} synced onAdd={vi.fn()} onEdit={vi.fn()} onUpdate={vi.fn()} onGen={vi.fn()} onSettings={vi.fn()} onLock={vi.fn()} />)
    await waitFor(() => expect(chromeMock.storage.session.get).toHaveBeenCalled())
    const pending = { url: "https://bank.example.test/login", username: "alice", password: "example-secret" }
    for (const listener of listeners) listener({ pending: { newValue: pending } }, "session")
    expect(await screen.findByText(isSavePrompt)).toBeTruthy()
  })

  it("returns to the locked state when the lock button is clicked", async () => {
    const onLock = vi.fn()
    render(<Vault s={session} synced onAdd={vi.fn()} onEdit={vi.fn()} onUpdate={vi.fn()} onGen={vi.fn()} onSettings={vi.fn()} onLock={onLock} />)
    fireEvent.click(screen.getByRole("button", { name: "Lock vault" }))
    expect(onLock).toHaveBeenCalledOnce()
  })

  it("prefills captured credentials and derives the site display name", () => {
    const onSave = vi.fn()
    render(<EntryForm initial={{ url: "https://www.bank.example.test/login", username: "alice", password: "secret" }} all={[]} onSave={onSave} onCancel={vi.fn()} />)
    expect(screen.getByLabelText("Name")).toHaveProperty("value", "bank.example.test")
    fireEvent.click(screen.getByRole("button", { name: "Save" }))
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ name: "bank.example.test" }))
  })

  it("uses a generated password in EntryForm without persisting fixed text", async () => {
    const onSave = vi.fn((_entry: Entry) => undefined)
    render(<EntryForm initial={{}} all={[]} onSave={onSave} onCancel={vi.fn()} />)
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Account" } })
    fireEvent.click(screen.getByRole("button", { name: "Generate password" }))
    fireEvent.change(await screen.findByLabelText("Starts with"), { target: { value: "PRE" } })
    fireEvent.change(screen.getByLabelText("Ends with"), { target: { value: "END" } })
    await waitFor(() => expect(chromeMock.storage.local.set).toHaveBeenCalled())

    const stored = chromeMock.storage.local.set.mock.calls.at(-1)?.[0].genOpts
    expect(stored).not.toHaveProperty("startsWith")
    expect(stored).not.toHaveProperty("endsWith")
    fireEvent.click(screen.getByRole("button", { name: "Use password" }))
    fireEvent.click(screen.getByRole("button", { name: "Save" }))
    const password = onSave.mock.calls[0]?.[0].password ?? ""
    expect(password).toHaveLength(16)
    expect(password.startsWith("PRE")).toBe(true)
    expect(password.endsWith("END")).toBe(true)
  })
})
