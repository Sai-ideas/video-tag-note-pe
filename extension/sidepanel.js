import { activeVideo, draftKey, formatTime, readCapture, sameVideo, socialOrigins } from './video.js'

const $ = (selector) => document.querySelector(selector)
const settings = $('#settings')
const form = $('#marker-form')
const siteInput = $('#site')
const openSite = $('#open-site')
const captureButton = $('#capture')
const outButton = $('#capture-out')
const clearTime = $('#clear-time')
const captureInfo = $('#capture-info')
const saveButton = $('#save')
const libraryInput = $('#library')
const folderInput = $('#folder')
const tagsInput = $('#tags')
const note = $('#note')
const description = $('#description')
const status = $('#status')
const collected = $('#collected')
const seekArea = $('#social-seek')
const seekInput = $('#seek-time')
const seekButton = $('#seek')

let site = ''
let source
let clip
let pending
let catalog = { libraries: [], folders: [], tags: [], collected: [] }
let busy = false
let revision = 0

const stored = await chrome.storage.local.get(['site', 'library'])
let preferredLibrary = stored.library

function siteOrigin(value) {
  try {
    const url = new URL(value)
    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return ''
    const workers = url.protocol === 'https:' && url.hostname.endsWith('.workers.dev') && !url.port
    const local = url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)
    return workers || local ? url.origin : ''
  } catch { return '' }
}

function applySite(origin) {
  site = origin
  siteInput.value = origin
  openSite.href = origin
  openSite.hidden = false
}

async function request(path, body) {
  const response = await fetch(site + path, {
    credentials: 'include',
    redirect: 'manual',
    ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  })
  if (response.type === 'opaqueredirect' || response.status === 401) {
    throw new Error('請在同一個瀏覽器設定檔開啟站台登入，再回來收錄。')
  }
  const result = await response.json().catch(() => null)
  if (!response.ok || !result) throw new Error(result?.error || '站台連線失敗。')
  return result
}

function option(value, name) { return new Option(name, String(value)) }

function showCatalog() {
  const currentLibrary = Number(libraryInput.value) || preferredLibrary
  libraryInput.replaceChildren(...catalog.libraries.map((library) => option(library.id, library.name)))
  if (catalog.libraries.some((library) => library.id === currentLibrary)) libraryInput.value = String(currentLibrary)
  showClassifications()
  collected.replaceChildren()
  if (catalog.collected.length) {
    collected.append('已收錄至：')
    for (const [index, item] of catalog.collected.entries()) {
      if (index) collected.append('、')
      const link = document.createElement('a')
      link.textContent = item.library_name
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      link.href = site + '/#' + new URLSearchParams({ lib: item.library_id, item: item.id })
      collected.append(link)
    }
  }
}

function showClassifications() {
  const libraryId = Number(libraryInput.value)
  const previousFolder = folderInput.value
  const previousTags = new Set([...tagsInput.selectedOptions].map((entry) => entry.value))
  const options = [option('', '不指定資料夾')]
  const tree = (parent, depth) => {
    for (const folder of catalog.folders.filter((row) => row.library_id === libraryId && row.parent_id === parent)) {
      options.push(option(folder.id, '　'.repeat(depth) + folder.name))
      tree(folder.id, depth + 1)
    }
  }
  tree(null, 0)
  folderInput.replaceChildren(...options)
  if (options.some((entry) => entry.value === previousFolder)) folderInput.value = previousFolder
  tagsInput.replaceChildren(...catalog.tags.filter((tag) => tag.library_id === libraryId).map((tag) => option(tag.id, tag.name)))
  for (const tag of tagsInput.options) tag.selected = previousTags.has(tag.value)
  updateButtons()
}

function updateButtons() {
  captureButton.disabled = busy || !source
  seekArea.hidden = !source?.key
  seekButton.disabled = busy
  seekInput.disabled = busy
  outButton.disabled = busy || !clip || !sameVideo(clip, source)
  clearTime.hidden = !clip
  clearTime.disabled = busy
  saveButton.disabled = busy || !site || !source || !libraryInput.value
  saveButton.textContent = clip ? '儲存標記' : '收錄影片'
  settings.querySelector('button').disabled = busy
  for (const control of form.querySelectorAll('[data-create]')) {
    control.disabled = busy || !site || !catalog.libraries.length
  }
  for (const control of [siteInput, note, description, libraryInput, folderInput, tagsInput]) control.disabled = busy
  note.disabled = busy || !clip
  captureInfo.textContent = clip
    ? `${formatTime(clip.time_ms)}${clip.end == null ? '' : ` – ${formatTime(clip.end)}`} · ${clip.title}`
    : source?.title || '請切到影片分頁。'
}

async function syncSource(checkDraft = false) {
  const change = ++revision
  const tab = await activeVideo()
  if (change !== revision) return
  if (tab && !sameVideo(source, tab) && !sameVideo(clip, tab)) { clip = undefined; pending = undefined }
  source = tab
  if (source && checkDraft) {
    const key = draftKey(source.tab)
    const stored = (await chrome.storage.session.get(key))[key]
    if (change !== revision) return
    if (sameVideo(source, stored)) clip = stored
  }
  updateButtons()
  if (!site) return
  const params = new URLSearchParams()
  if (source) {
    params.set('provider', source.provider)
    if (source.key) params.set('video', source.key)
    else params.set('id', source.id)
  }
  try {
    const next = await request('/api/capture' + (source ? '?' + params : ''))
    if (change !== revision) return
    catalog = next
    showCatalog()
  } catch (error) {
    if (change !== revision) return
    status.textContent = error.message
    catalog = { libraries: [], folders: [], tags: [], collected: [] }
    showCatalog()
  }
}

settings.addEventListener('submit', async (event) => {
  event.preventDefault()
  const origin = siteOrigin(siteInput.value)
  if (!origin) { status.textContent = '請輸入 workers.dev 的 HTTPS 網址，或本機測試網址。'; return }
  try {
    const url = new URL(origin)
    const granted = await chrome.permissions.request({ origins: [`${url.protocol}//${url.hostname}/*`] })
    if (!granted) { status.textContent = '瀏覽器未授予此站台的存取權限。'; return }
    await chrome.storage.local.set({ site: origin })
    applySite(origin)
    status.textContent = '站台已設定。登入後請切到影片分頁。'
    await syncSource(true)
  } catch (error) { status.textContent = error.message || '無法設定站台。' }
})

libraryInput.addEventListener('change', () => {
  preferredLibrary = Number(libraryInput.value)
  void chrome.storage.local.set({ library: preferredLibrary })
  showClassifications()
})

form.addEventListener('click', async (event) => {
  const target = event.target.closest('button[data-create]')
  if (!target || target.disabled || busy) return
  const kind = target.dataset.create
  const names = { library: '個人資料庫', folder: '資料夾', tag: '標籤' }
  const name = window.prompt(`新增${names[kind]}名稱`)?.trim()
  if (!name) return
  busy = true
  updateButtons()
  try {
    const result = await request('/api/capture', {
      action: 'add-' + kind, name, library: Number(libraryInput.value),
      ...(kind === 'folder' && { parent: Number(folderInput.value) || null }),
    })
    if (kind === 'library') {
      preferredLibrary = result.id
      libraryInput.value = ''
      await chrome.storage.local.set({ library: preferredLibrary })
    }
    await syncSource()
    if (kind === 'folder') folderInput.value = String(result.id)
    if (kind === 'tag') {
      const option = [...tagsInput.options].find((item) => Number(item.value) === result.id)
      if (option) option.selected = true
    }
    status.textContent = `已新增${names[kind]}。`
  } catch (error) { status.textContent = error.message }
  finally { busy = false; updateButtons() }
})

for (const button of form.querySelectorAll('[data-platform]')) {
  button.addEventListener('click', async () => {
    try {
      const granted = await chrome.permissions.request({ origins: socialOrigins[button.dataset.platform] })
      status.textContent = granted ? '已啟用。請切到原貼文並播放影片。' : '尚未授予該平台的讀秒權限。'
      if (granted) await syncSource(true)
    } catch (error) { status.textContent = error.message }
  })
}

seekButton.addEventListener('click', async () => {
  if (busy || !source?.key) return
  const input = seekInput.value.trim()
  if (!/^(?:\d+(?::[0-5]\d){0,2})(?:\.\d{1,3})?$/.test(input)) {
    status.textContent = '請輸入秒數或時間，例如 83、1:23 或 1:02:03。'
    return
  }
  const seconds = input.split(':').reduce((total, part) => total * 60 + Number(part), 0)
  if (!Number.isFinite(seconds)) return
  busy = true
  updateButtons()
  try {
    const current = await activeVideo()
    if (!sameVideo(source, current)) throw new Error('影片分頁已切換，請重新選擇。')
    const jumped = await readCapture(current, true, seconds)
    status.textContent = '已跳到 ' + formatTime(jumped.time_ms) + '。'
  } catch (error) { status.textContent = error.message }
  finally { busy = false; updateButtons() }
})

seekInput.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter') return
  event.preventDefault()
  seekButton.click()
})

captureButton.addEventListener('click', async () => {
  busy = true
  updateButtons()
  try {
    const next = await readCapture(await activeVideo(), true)
    source = next
    clip = { ...next, end: null }
    status.textContent = '已擷取 IN。若只需一個時間點，可直接儲存。'
  } catch (error) { status.textContent = error.message }
  finally { busy = false; updateButtons() }
})

outButton.addEventListener('click', async () => {
  busy = true
  updateButtons()
  try {
    const next = await readCapture(await activeVideo(), true)
    if (!sameVideo(clip, next)) throw new Error('請切回設定 IN 的同一支影片。')
    if (next.time_ms <= clip.time_ms) throw new Error('OUT 必須晚於 IN。')
    clip.end = next.time_ms
    status.textContent = '已擷取 OUT。'
  } catch (error) { status.textContent = error.message }
  finally { busy = false; updateButtons() }
})

clearTime.addEventListener('click', () => {
  clip = undefined
  note.value = ''
  updateButtons()
})

form.addEventListener('submit', async (event) => {
  event.preventDefault()
  if (busy || !site || !source || !libraryInput.value) return
  const savedTab = source
  const body = {
    library: Number(libraryInput.value), folder: Number(folderInput.value) || null,
    tags: [...tagsInput.selectedOptions].map((tag) => Number(tag.value)),
    video_url: savedTab.url, title: savedTab.title, description: description.value.trim(),
    start: clip?.time_ms ?? null, end: clip?.end ?? null,
    note: clip ? note.value.trim() : '',
  }
  const key = JSON.stringify(body)
  if (!pending || pending.key !== key) pending = { key, id: crypto.randomUUID() }
  busy = true
  updateButtons()
  status.textContent = '儲存中…'
  try {
    const result = await request('/api/capture', { ...body, id: pending.id })
    status.textContent = result.marker ? `已儲存 ${formatTime(body.start)} 的時間標記。` : '影片已收錄。'
    clip = undefined
    pending = undefined
    note.value = ''
    description.value = ''
    await chrome.storage.session.remove(draftKey(savedTab.tab))
    await chrome.action.setBadgeText({ tabId: savedTab.tab, text: '' })
    await syncSource()
  } catch (error) { status.textContent = error.message || '無法儲存。' }
  finally { busy = false; updateButtons() }
})

chrome.tabs.onActivated.addListener(() => { if (!busy) void syncSource(true) })
chrome.tabs.onUpdated.addListener((id, change, tab) => {
  if (!busy && tab.active && (change.url || change.status === 'complete')) void syncSource(true)
})
chrome.storage.onChanged.addListener((changes, area) => {
  if (!busy && area === 'session' && source && changes[draftKey(source.tab)]?.newValue) void syncSource(true)
})

if (stored.site && siteOrigin(stored.site)) applySite(stored.site)
await syncSource(true)
