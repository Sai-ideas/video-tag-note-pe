import { activeVideo, draftKey, readCapture, sameVideo } from './video.js'

void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error)

chrome.commands.onCommand.addListener((command, tab) => {
  if (!tab?.id) return
  if (command === 'open-panel') {
    void chrome.sidePanel.open({ tabId: tab.id }).catch(console.error)
    return
  }
  if (command === 'mark-clip') void markClip(tab.id).catch(() => {
    void chrome.action.setBadgeText({ tabId: tab.id, text: '!' })
  })
})

chrome.tabs.onRemoved.addListener((id) => { void chrome.storage.session.remove(draftKey(id)) })

async function markClip(tabId) {
  const source = await activeVideo()
  if (!source || source.tab !== tabId) return
  const current = await readCapture(source, true)
  const key = draftKey(tabId)
  const old = (await chrome.storage.session.get(key))[key]
  if (!sameVideo(old, current) || old.end != null) {
    await chrome.storage.session.set({ [key]: { ...current, end: null } })
    await chrome.action.setBadgeText({ tabId, text: 'IN' })
    return
  }
  if (current.time_ms <= old.time_ms) throw new Error('OUT must follow IN')
  await chrome.storage.session.set({ [key]: { ...old, end: current.time_ms } })
  await chrome.action.setBadgeText({ tabId, text: 'OUT' })
  await chrome.sidePanel.open({ tabId }).catch(() => {})
}
