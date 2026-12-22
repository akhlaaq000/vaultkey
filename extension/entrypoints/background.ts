import { hostOf, restore } from "~lib/vault"

export default defineBackground(() => {
  chrome.idle?.setDetectionInterval(15)
  chrome.idle?.onStateChanged.addListener((state) => {
    if (state === "locked") void chrome.storage.session.clear()
  })

  chrome.alarms.create("autolock", { periodInMinutes: 1 })
  chrome.alarms.onAlarm.addListener(async (alarm) => {
    if (alarm.name !== "autolock") return
    const { k, last } = await chrome.storage.session.get(["k", "last"])
    if (!k) return
    const { autoLock = 5 } = await chrome.storage.local.get("autoLock")
    if (autoLock > 0 && Date.now() - (last ?? 0) > autoLock * 60_000) {
      await chrome.storage.session.clear()
    }
  })
  chrome.runtime.onStartup.addListener(() => {
    void chrome.storage.session.clear()
  })

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type === "vk-suggestions") {
      void (async () => {
        const session = await restore()
        if (!session) {
          sendResponse({ locked: true, entries: [] })
          return
        }
        const url = typeof message.url === "string" ? message.url : ""
        const site = hostOf(url)
        const matches = (entryUrl: string) => {
          const host = hostOf(entryUrl)
          return !!host && !!site && (site === host || site.endsWith("." + host))
        }
        const entries = session.entries
          .filter((entry) => !entry.deleted && matches(entry.url))
          .sort((a, b) => +matches(b.url) - +matches(a.url) || a.name.localeCompare(b.name))
          .map((entry) => ({ name: entry.name, url: entry.url, username: entry.username, password: entry.password }))
        sendResponse({ locked: false, entries })
      })().catch((error: unknown) => {
        console.error("Could not read VaultKey suggestions.", error)
        sendResponse({ locked: true, entries: [] })
      })
      return true
    }
    if (message?.type === "vk-open-login" && sender.tab) {
      let url: URL
      try {
        url = new URL(message.url)
      } catch {
        sendResponse({ ok: false })
        return
      }
      if (url.protocol !== "https:" && url.protocol !== "http:") {
        sendResponse({ ok: false })
        return
      }
      void chrome.tabs.create({ url: url.href }).then(
        () => sendResponse({ ok: true }),
        (error: unknown) => {
          console.error("Could not open the saved login page.", error)
          sendResponse({ ok: false })
        }
      )
      return true
    }
    if (message?.type !== "vk-capture" || !sender.tab) return
    const { url, username, password } = message.data ?? {}
    if (typeof url !== "string" || typeof username !== "string" || typeof password !== "string" || !password) return
    void (async () => {
      await chrome.storage.session.set({ pending: { url, username, password } })
      await chrome.action.setBadgeText({ text: "+" })
      try {
        await chrome.action.openPopup()
      } catch (error) {
        console.warn("Could not open the save-login popup; the extension badge will indicate the pending login.", error)
      }
    })().then(
      () => sendResponse({ ok: true }),
      (error: unknown) => {
        console.error("Could not store the submitted login in the pending save prompt.", error)
        sendResponse({ ok: false })
      }
    )
    return true
  })
})
