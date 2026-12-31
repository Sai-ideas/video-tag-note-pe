import { $, api, esc, label, originalAt, parseTime, timestamp, videoInfo, supportsMarkers, thumbnailSrc } from './workspace-utils.js'
import { playerFor } from './player.js'
import { probeMp4, watchMp4Covers } from './mp4-player.js'
import { socialPreview, loadSocialPreview } from './social-preview.js'
import {
  activityView, archiveView, chooser, detailControls, detailHeader, detailInfo, folderList, formField,
  heading, linkTo, playlistView, sidebar, videoResults, videoTools,
} from './workspace-views.js'

const navigation = $('#navigation')
const content = $('#content')
const editor = $('#editor')
const editorForm = $('#editor-form')
const editorStatus = $('#editor-status')
const editorSubmit = $('#editor-submit')
const prefs = readPreferences()
let db
let route
let player
let playerKey
let editorAction
let loadRevision = 0
let statusTimer
let stopMp4Covers
const state = { query: '', tags: new Set(), includeArchive: false }
const activityPages = new Map()

function readPreferences() {
  try {
    const saved = JSON.parse(localStorage.getItem('videotagnote-preferences') || '{}')
    return {
      theme: ['dark', 'light', 'system'].includes(saved.theme) ? saved.theme : 'dark',
      loopClip: saved.loopClip === true,
      loopQueue: saved.loopQueue === true,
      autoplay: saved.autoplay !== false,
      startup: 'last', startupLibrary: null, lastLibrary: null,
    }
  } catch { return { theme: 'dark', loopClip: false, loopQueue: false, autoplay: true, startup: 'last', startupLibrary: null, lastLibrary: null } }
}

function setTheme() { document.documentElement.dataset.theme = prefs.theme }
setTheme()

function readRoute() {
  const query = new URLSearchParams(location.hash.slice(1))
  const visible = db.libraries.filter((library) => !library.archived)
  const defaultLibrary = prefs.startup === 'fixed' ? prefs.startupLibrary : prefs.startup === 'last' ? prefs.lastLibrary : null
  const requested = Number(query.get('lib')) || defaultLibrary
  const lib = visible.some((library) => library.id === requested) ? requested : visible[0]?.id || 1
  const at = query.has('at') ? Number(query.get('at')) : null
  const view = query.get('view')
  const filter = query.get('filter')
  return {
    lib,
    view: ['videos', 'lists', 'activity', 'archive'].includes(view) ? view : 'videos',
    filter: ['favorite', 'liked', 'disliked'].includes(filter) ? filter : '',
    folder: folderList(db, lib).find((folder) => folder.id === Number(query.get('folder')))?.id || 0,
    item: Number(query.get('item')) || 0,
    list: Number(query.get('list')) || 0,
    entry: Number(query.get('entry')) || 0,
    global: query.get('global') === '1',
    q: (query.get('q') || '').slice(0, 150),
    at: Number.isSafeInteger(at) && at >= 0 ? at : null,
  }
}

function go(values) {
  const hash = new URLSearchParams(Object.entries(values).filter(([key, value]) => key === 'at' ? value != null : value))
  const next = '#' + hash
  if (location.hash === next) render()
  else location.hash = next
}

async function refresh() {
  const revision = ++loadRevision
  const data = await api()
  if (revision !== loadRevision) return
  if (db && activityPages.size) {
    const ids = new Set(data.activity.map((entry) => entry.id))
    data.activity.push(...db.activity.filter((entry) => activityPages.has(entry.library_id) && !ids.has(entry.id)))
    data.activity.sort((a, b) => b.id - a.id)
  }
  db = data
  const remote = db.preferences?.[0]
  if (remote) Object.assign(prefs, {
    theme: remote.theme, loopClip: !!remote.loop_clip, loopQueue: !!remote.loop_queue,
    autoplay: !!remote.autoplay, startup: remote.startup,
    startupLibrary: remote.startup_library, lastLibrary: remote.last_library,
  })
  setTheme()
  render()
}

async function update(body) {
  const result = await api(body)
  await refresh()
  return result
}

function notice(message) {
  const status = $('#status')
  status.textContent = message
  status.hidden = false
  clearTimeout(statusTimer)
  statusTimer = setTimeout(() => { status.hidden = true }, 5500)
}

function updateResults() {
  const holder = $('#video-results')
  if (!holder) return
  stopMp4Covers?.()
  holder.innerHTML = videoResults(db, route, state)
  stopMp4Covers = watchMp4Covers(holder)
}

function render() {
  stopMp4Covers?.()
  stopMp4Covers = undefined
  const next = readRoute()
  if (route?.lib !== next.lib || route?.folder !== next.folder || route?.filter !== next.filter) {
    state.query = ''
    state.tags.clear()
    state.includeArchive = false
  }
  const oldLibrary = route?.lib
  route = next
  const destination = $('#capture-library')
  const selected = oldLibrary === route.lib ? Number(destination.value) || route.lib : route.lib
  const destinations = db.libraries.filter((library) => !library.archived)
  destination.replaceChildren(...destinations.map((library) => new Option(library.name, library.id)))
  destination.value = String(destinations.some((library) => library.id === selected) ? selected : route.lib)
  destination.hidden = destinations.length < 2
  if (prefs.lastLibrary !== route.lib && route.lib) {
    prefs.lastLibrary = route.lib
    void api({ action: 'remember-library', library: route.lib }).catch(() => {})
  }
  navigation.innerHTML = sidebar(db, route)
  $('#global-query').value = route.global ? route.q : ''
  const item = route.item && db.items.find((candidate) => candidate.id === route.item && candidate.library_id === route.lib)
  if (item) {
    renderDetail(item)
    return
  }
  closePlayer()
  const title = heading(db, route)
  switch (route.view) {
    case 'lists': content.innerHTML = title + playlistView(db, route); break
    case 'archive': content.innerHTML = title + archiveView(db, route); break
    case 'activity': content.innerHTML = title + activityView(db, route, activityPages.get(route.lib) !== false); break
    default: content.innerHTML = title + videoTools(db, route, state) + '<div id="video-results"></div>'; updateResults()
  }
}

function closePlayer() {
  player?.destroy()
  player = undefined
  playerKey = undefined
}

function renderDetail(item) {
  const key = `${item.id}:${route.entry}:${item.archived}:${route.at}:${item.video_url}:${item.thumbnail}:${item.source_url || ''}`
  if (key !== playerKey || !$('#detail-header')) {
    closePlayer()
    const source = videoInfo(item.video_url)
    const entry = db.entries.find((candidate) => candidate.id === route.entry && candidate.item_id === item.id && candidate.playlist_id === route.list)
    const clip = entry?.marker_id && db.markers.find((marker) => marker.id === entry.marker_id && !marker.archived)
    const referenceTime = route.at ?? clip?.time_ms
    const preview = socialPreview(item.video_url, referenceTime)
    const shortLink = new URL(item.video_url).pathname.startsWith('/share/') || ['fb.watch', 'b23.tv'].includes(new URL(item.video_url).hostname)
    const cover = thumbnailSrc(item, source)
    const original = item.source_url || item.video_url
    const playback = `<div class="media-stage">
      <div class="screen" id="player" hidden></div>
      <div class="media-preview" id="preview-fallback"${source.redditPost ? ' role="region" aria-label="Reddit 貼文預覽"' : ''}>
        ${!item.archived && cover ? `<img class="social-cover" src="${esc(cover)}" referrerpolicy="no-referrer" alt="">` : ''}
        <div class="media-caption"><strong>${item.archived ? '已封存' : esc(source.redditPost ? 'r/' + source.subreddit : source.provider)}</strong>
          ${referenceTime == null ? '' : `<p>參考時間 ${timestamp(referenceTime)}</p>`}</div>
      </div>
    </div>
    <p id="player-status" class="field-error" role="status" hidden></p>`
    const toolbar = `<div class="inline-actions player-tools" role="group" aria-label="來源連結與播放">
      <a class="button" href="${esc(original)}" target="_blank" rel="noopener noreferrer">開啟原連結</a>
      ${item.source_url ? `<a class="button" href="${esc(item.video_url)}" target="_blank" rel="noopener noreferrer">開啟 MP4</a>` : ''}
      ${preview && !source.startsAt ? '<button type="button" id="toggle-social-preview">載入站內播放</button>' : ''}
      ${preview?.alternate ? '<button type="button" id="alternate-social-preview">改用貼文播放</button>' : ''}
      ${shortLink ? '<button type="button" data-action="set-permalink">填入原貼文網址</button>' : ''}
    </div>`
    content.innerHTML = `<div id="detail-header"></div><div class="detail-layout">
      <div>${playback}${item.archived ? '' : toolbar}<div id="detail-info"></div></div><div id="detail-controls"></div></div>`
    playerKey = key
    const host = $('#player')
    const fallback = $('#preview-fallback')
    const status = $('#player-status')
    const toggle = $('#toggle-social-preview')
    const alternate = $('#alternate-social-preview')
    const showFallback = (message = '') => {
      host.replaceChildren()
      host.hidden = true
      fallback.hidden = false
      status.textContent = message
      status.hidden = !message
      if (toggle) toggle.textContent = '載入站內播放'
      if (alternate) alternate.hidden = false
    }
    if (!item.archived && preview) {
      const showSocial = (variant) => {
        loadSocialPreview(host, variant, source.provider, () => {
          if (host.isConnected) showFallback('站內播放器無法載入。')
        })
        fallback.hidden = true
        status.hidden = true
        if (toggle) toggle.textContent = '顯示連結預覽'
        if (alternate) alternate.hidden = !variant.alternate
      }
      toggle?.addEventListener('click', () => host.hidden ? showSocial(preview) : showFallback())
      alternate?.addEventListener('click', () => showSocial({ url: preview.alternate, post: true }))
      if (preview.automatic) showSocial(preview)
    }
    if (!item.archived && source.embeddable) {
      host.hidden = false
      fallback.hidden = true
      player = playerFor(host, item, (message) => {
        if (!host.isConnected) return
        player?.destroy()
        player = undefined
        showFallback(message)
      }, () => { if (route.list && prefs.autoplay) advance(false) })
      if (entry) void player.play(clip?.time_ms || 0, clip?.out_ms ?? null, prefs.loopClip, prefs.autoplay, true)
        .catch((error) => notice(error.message))
      else if (route.at != null) void player.play(route.at, null, false, false, false).catch((error) => notice(error.message))
      if (item.duration_ms == null) {
        const mounted = player
        setTimeout(async () => {
          if (player !== mounted) return
          try {
            const duration = await mounted.duration()
            if (duration > 0 && player === mounted) await update({ action: 'save-duration', id: item.id, duration })
          } catch { /* Player availability is shown in the player panel. */ }
        }, 2500)
      }
    }
  }
  $('#detail-header').innerHTML = detailHeader(item, route)
  $('#detail-info').innerHTML = detailInfo(db, item)
  $('#detail-controls').innerHTML = detailControls(db, route, item, prefs)
}

function advance(manual) {
  const list = db.playlists.find((candidate) => candidate.id === route.list && !candidate.archived)
  if (!list) return
  const entries = db.entries.filter((entry) => entry.playlist_id === list.id &&
    db.items.some((item) => item.id === entry.item_id && !item.archived) &&
    (list.kind === 'videos' || db.markers.some((marker) => marker.id === entry.marker_id && !marker.archived && marker.out_ms != null)))
  const index = entries.findIndex((entry) => entry.id === route.entry)
  const next = entries[index + 1] || (prefs.loopQueue ? entries[0] : null)
  if (!next) { if (manual) notice('已到清單最後一項。'); return }
  if (next.id === route.entry && player) {
    const clip = db.markers.find((marker) => marker.id === next.marker_id)
    void player.play(clip?.time_ms || 0, clip?.out_ms ?? null, prefs.loopClip, prefs.autoplay).catch((error) => notice(error.message))
    return
  }
  go({ lib: list.library_id, list: list.id, entry: next.id, item: next.item_id })
}

function showEditor(title, fields, save, submitLabel = '儲存') {
  $('#editor-title').textContent = title
  $('#editor-fields').innerHTML = fields
  editorStatus.hidden = true
  editorSubmit.textContent = submitLabel
  editorSubmit.disabled = false
  editorAction = save
  if (!editor.open) editor.showModal()
}

async function saveEditor(event) {
  event.preventDefault()
  if (!editorAction || editorSubmit.disabled) return
  editorSubmit.disabled = true
  editorStatus.hidden = true
  try {
    const close = await editorAction(new FormData(editorForm))
    if (close !== false) editor.close()
  } catch (error) {
    editorStatus.textContent = error.message
    editorStatus.hidden = false
  } finally { editorSubmit.disabled = false }
}

const ids = (data, name) => data.getAll(name).map(Number)

function nameEditor(title, value, submit, remove, additional = '') {
  showEditor(title, formField('name', '名稱', value, { required: true, limit: 80 }) + additional +
    (remove ? `<button type="button" class="danger" data-action="${remove.action}" data-id="${esc(remove.id)}">${esc(remove.caption)}</button>` : ''),
  (data) => submit(data.get('name'), data))
}

async function readMarkerTime(mounted, timeout = 1000) {
  const unavailable = new Error('暫時無法讀取目前播放時間。')
  if (!mounted) throw unavailable
  let timer
  try {
    const time = await Promise.race([
      mounted.time(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(unavailable), timeout) }),
    ])
    if (player !== mounted || !Number.isFinite(time) || time < 0) throw unavailable
    return time
  } catch { throw unavailable }
  finally { clearTimeout(timer) }
}

async function openMarker(id) {
  const row = db.markers.find((marker) => marker.id === id)
  const item = db.items.find((candidate) => candidate.id === route.item && candidate.library_id === route.lib)
  if (!item || item.archived) return
  const source = videoInfo(item.video_url)
  if (!supportsMarkers(source)) return
  let start = row?.time_ms ?? 0
  if (!row && player) {
    try { start = await readMarkerTime(player, 400) } catch { /* The editor can accept a manual time. */ }
  }
  if (route.item !== item.id || route.lib !== item.library_id) return
  const timeButton = (field, caption) => player && source.embeddable
    ? `<button type="button" data-action="use-time" data-id="${field}"
        aria-label="帶入目前播放時間至${caption}">帶入目前播放時間</button>`
    : ''
  const choices = db.tags.filter((tag) => !tag.archived && tag.library_id === item.library_id).map((tag) => [tag.id, tag.name])
  const assigned = row ? db.markerTags.filter((link) => link.marker_id === id).map((link) => link.tag_id) : []
  showEditor(row ? '編輯時間標記' : '新增時間標記',
    formField('start', '開始時間', timestamp(start), { required: true, action: timeButton('start', '開始時間') }) +
    formField('end', '結束時間（選填）', row?.out_ms == null ? '' : timestamp(row.out_ms), { action: timeButton('end', '結束時間') }) +
    formField('note', '筆記', row?.note || '', { rows: 4 }) +
    (choices.length ? chooser('tags', '分類標籤', choices, assigned, true) : ''),
  (data) => update({
    action: 'save-marker', id: row?.id, item: item.id, start: parseTime(data.get('start')),
    end: data.get('end').trim() ? parseTime(data.get('end')) : null,
    note: data.get('note'), tags: ids(data, 'tags'),
  }))
}

function editVideo(item) {
  const xPost = /^https:\/\/x\.com\/i\/web\/status\/\d+$/.test(item.video_url)
  const redditPost = videoInfo(item.video_url).redditPost
  const tags = db.tags.filter((tag) => !tag.archived && tag.library_id === item.library_id).map((tag) => [tag.id, tag.name])
  const folders = folderList(db, item.library_id).map((folder) => [folder.id, '　'.repeat(folder.depth) + folder.name])
  showEditor('編輯影片', formField('title', '標題', item.title, { limit: 200 }) +
    formField('description', '說明', item.description, { rows: 4, limit: 4000 }) +
    (xPost || redditPost ? formField('thumbnail', xPost ? 'X 封面圖片網址（選填）' : 'Reddit 封面圖片網址（選填）', item.thumbnail, { limit: 4000 }) : '') +
    (folders.length ? chooser('folders', '資料夾', folders, db.itemFolders.filter((link) => link.item_id === item.id).map((link) => link.folder_id), true) : '') +
    (tags.length ? chooser('tags', '分類標籤', tags, db.itemTags.filter((link) => link.item_id === item.id).map((link) => link.tag_id), true) : ''),
  (data) => update({ action: 'edit-video', id: item.id, title: data.get('title'), description: data.get('description'),
    ...((xPost || redditPost) && data.get('thumbnail') !== item.thumbnail ? { thumbnail: data.get('thumbnail') } : {}),
    tags: ids(data, 'tags'), folders: ids(data, 'folders') }))
}

function editDetailTags(item) {
  const options = db.tags.filter((tag) => !tag.archived && tag.library_id === item.library_id).map((tag) => [tag.id, tag.name])
  const assigned = db.itemTags.filter((link) => link.item_id === item.id).map((link) => link.tag_id)
  showEditor('編輯分類標籤', (options.length ? chooser('tags', '分類標籤', options, assigned, true) : '') +
    formField('new-tag', '新增標籤名稱（選填）', '', { limit: 80 }), async (data) => {
    const tags = ids(data, 'tags')
    const name = data.get('new-tag').trim()
    if (name) {
      const existing = db.tags.find((tag) => !tag.archived && tag.library_id === item.library_id && tag.name === name)
      const tag = existing || await api({ action: 'add-tag', library: item.library_id, name })
      if (!tags.includes(tag.id)) tags.push(tag.id)
    }
    await update({ action: 'edit-video', id: item.id, tags })
  })
}

function manageTags(library) {
  const tags = db.tags.filter((tag) => !tag.archived && tag.library_id === library)
  showEditor('管理分類標籤', formField('name', '新標籤名稱', '', { required: true, limit: 80 }) +
    `<ul class="plain-list">${tags.map((tag) => `<li><span>${esc(tag.name)}</span>
      <button type="button" data-action="rename-tag" data-id="${tag.id}">編輯或封存</button></li>`).join('')}</ul>`,
  async (data) => {
    await update({ action: 'add-tag', library, name: data.get('name') })
    manageTags(library)
    return false
  }, '新增標籤')
}

function selectList(item, clip) {
  if (!item) return
  const choices = db.playlists.filter((list) => !list.archived && list.library_id === item.library_id &&
    list.kind === (clip ? 'clips' : 'videos')).map((list) => [list.id, list.name])
  if (!choices.length) {
    nameEditor(clip ? '先建立片段清單' : '先建立播放清單', '', async (name) => {
      const list = await api({ action: 'add-playlist', library: item.library_id, kind: clip ? 'clips' : 'videos', name })
      await update({ action: 'add-entry', playlist: list.id, item: item.id, marker: clip?.id })
      notice('已建立清單並加入項目。')
    })
    return
  }
  showEditor(clip ? '加入片段清單' : '加入播放清單', chooser('list', '選擇清單', choices),
    (data) => update({ action: 'add-entry', playlist: Number(data.get('list')), item: item.id, marker: clip?.id }), '加入')
}

function pickEntry(list) {
  const items = db.items.filter((item) => item.library_id === list.library_id && !item.archived)
  const clips = list.kind === 'clips' ? db.markers.filter((marker) => !marker.archived && marker.out_ms != null) : []
  const choices = list.kind === 'videos' ? items.map((item) => [item.id, label(item)]) : clips.flatMap((clip) => {
    const item = items.find((video) => video.id === clip.item_id)
    return item ? [[clip.id, `${label(item)} · ${timestamp(clip.time_ms)}${clip.note ? ` · ${clip.note}` : ''}`]] : []
  })
  if (!choices.length) { notice(list.kind === 'clips' ? '請先替影片建立含結束時間的標記。' : '請先收錄影片。'); return }
  showEditor('加入項目', chooser('entry', '選擇影片或片段', choices), (data) => {
    const selected = data.get('entry')
    const clip = clips.find((marker) => marker.id === selected)
    return update({ action: 'add-entry', playlist: list.id, item: clip ? clip.item_id : Number(selected), marker: clip?.id })
  }, '加入')
}

function settings() {
  if (!db) return
  const libraries = db.libraries.filter((library) => !library.archived).map((library) => [library.id, library.name])
  showEditor('偏好設定', chooser('theme', '外觀', [['dark','深色'], ['light','淺色'], ['system','跟隨系統']], [prefs.theme]) +
    chooser('startup','啟動時開啟',[['last','上次使用的資料庫'],['first','第一個資料庫'],['fixed','指定資料庫']],[prefs.startup]) +
    chooser('library','指定的資料庫',libraries,[prefs.startupLibrary || route.lib]) +
    [['loopClip','循環播放時間片段'],['autoplay','自動播放清單下一項'],['loopQueue','清單播放完畢後循環']]
      .map(([key, title]) => `<label class="checkbox-row"><input type="checkbox" name="${key}"${prefs[key] ? ' checked' : ''}> ${title}</label>`).join('') +
    '<p><a class="button" href="/cdn-cgi/access/logout">登出</a></p>',
  async (data) => {
    await update({ action: 'save-preferences', theme: data.get('theme'), startup: data.get('startup'),
      library: Number(data.get('library')), loopClip: data.has('loopClip'), autoplay: data.has('autoplay'), loopQueue: data.has('loopQueue') })
    localStorage.setItem('videotagnote-preferences', JSON.stringify(prefs))
  })
}

function copyToLibrary(item) {
  const choices = db.libraries.filter((library) => !library.archived && library.id !== item.library_id)
    .map((library) => [library.id, library.name])
  if (!choices.length) { notice('請先建立另一個個人資料庫。'); return }
  showEditor('複製到資料庫', chooser('library', '目標資料庫', choices) +
    '<label class="checkbox-row"><input type="checkbox" name="merge"> 合併既有影片的筆記和標籤</label>',
  async (data) => {
    const library = Number(data.get('library'))
    const result = await update({ action: 'copy-video', id: item.id, library, merge: data.has('merge') })
    if (result.existing) {
      editorStatus.textContent = '目標已有這部影片。勾選合併後可再試。'
      editorStatus.hidden = false
      return false
    }
    go({ lib: library, item: result.id })
    notice('已複製或合併到指定資料庫。')
  }, '複製')
}

function showHistory(entry) {
  if (!entry?.before_json) return
  const names = { title: '標題', description: '說明', archived: '封存狀態', tags: '標籤', folders: '資料夾',
    start: '開始時間', end: '結束時間', note: '筆記', name: '名稱', parent: '上層資料夾', entries: '清單項目' }
  const before = JSON.parse(entry.before_json)
  const after = JSON.parse(entry.after_json || '{}')
  const labels = (value, table) => Array.isArray(value)
    ? value.map((id) => db[table].find((row) => row.id === id)?.name || '已移除').join('、') : value
  const format = (key, value) => {
    if (key === 'tags' || key === 'folders') return labels(value, key)
    if (key === 'start' || key === 'end') return value == null ? '' : timestamp(value)
    if (key === 'archived') return value ? '已封存' : '使用中'
    if (key === 'entries' && Array.isArray(value)) return value
      .map((track) => db.items.find((item) => item.id === track.item)?.title || '影片').join('、')
    if (key === 'parent') return db.folders.find((folder) => folder.id === value)?.name || '最上層'
    return value ?? ''
  }
  const changes = Object.keys(before).filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]))
  const details = changes.map((key) => `<div><strong>${esc(names[key] || key)}</strong>
    <div class="revision">修改前：${esc(format(key, before[key]))}<br>修改後：${esc(format(key, after[key]))}</div></div>`).join('')
  showEditor('查看變更', details || '<p>沒有可比較的欄位。</p>', async () => {
    const result = await update({ action: 'restore-history', id: entry.id })
    notice(result.skipped ? `已還原；略過 ${result.skipped} 個已移除或無法使用的關聯。` : '已還原成修改前的版本。')
  }, '還原修改前版本')
}

function confirmDelete(action, id, description) {
  showEditor('確認移除', `<p>${esc(description)}</p>`, async () => {
    await update({ action, id })
    notice('已移除。')
  }, '確認移除')
}

async function handleAction(action, id) {
  const numeric = Number(id)
  switch (action) {
    case 'close-editor': editor.close(); return
    case 'settings': settings(); return
    case 'new-library':
      nameEditor('新增個人資料庫', '', async (name) => {
        const result = await update({ action: 'add-library', name })
        go({ lib: result.id })
      }); return
    case 'rename-library':
      nameEditor('編輯資料庫', db.libraries.find((library) => library.id === numeric)?.name, (name) =>
        update({ action: 'rename-library', id: numeric, name }), numeric === 1 ? null :
        { action: 'archive-library', caption: '封存資料庫', id: numeric }); return
    case 'new-folder':
      nameEditor(numeric ? '新增子資料夾' : '新增資料夾', '', async (name) => {
        const result = await update({ action: 'add-folder', library: route.lib, parent: numeric || null, name })
        go({ lib: route.lib, folder: result.id })
      }); return
    case 'rename-folder':
    case 'rename-tag': {
      const folder = action === 'rename-folder'
      const row = (folder ? db.folders : db.tags).find((entry) => entry.id === numeric)
      const descendants = folder ? new Set([numeric, ...folderList(db, route.lib, numeric).map((entry) => entry.id)]) : new Set()
      const choices = folder ? [[0,'最上層'], ...folderList(db, route.lib).filter((entry) => !descendants.has(entry.id))
        .map((entry) => [entry.id, '　'.repeat(entry.depth) + entry.name])] : []
      nameEditor(folder ? '編輯資料夾' : '編輯標籤', row?.name,
        (name, data) => update({ action, id: numeric, name, ...(folder ? { parent: Number(data.get('parent')) || null } : {}) }),
        { action: folder ? 'archive-folder' : 'archive-tag', caption: folder ? '封存資料夾' : '封存標籤', id: numeric },
        folder ? chooser('parent', '上層資料夾', choices, [row?.parent_id || 0]) : '')
      return
    }
    case 'manage-tags': manageTags(route.lib); return
    case 'filter-tag':
      if (state.tags.has(numeric)) state.tags.delete(numeric)
      else state.tags.add(numeric)
      render(); return
    case 'filter-archive': state.includeArchive = !state.includeArchive; render(); return
    case 'favorite':
    case 'like':
    case 'dislike': {
      const saved = db.items.find((item) => item.id === numeric)
      if (!saved) return
      const reaction = action === 'like' ? 1 : -1
      await update({ action: 'video-state', id: numeric,
        ...(action === 'favorite' ? { favorite: !saved.favorite } : { reaction: saved.reaction === reaction ? 0 : reaction }) })
      return
    }
    case 'edit-video': editVideo(db.items.find((item) => item.id === numeric)); return
    case 'edit-video-tags': editDetailTags(db.items.find((item) => item.id === numeric)); return
    case 'edit-video-description': {
      const item = db.items.find((entry) => entry.id === numeric)
      showEditor('編輯說明', formField('description', '說明', item.description, { rows: 6, limit: 4000 }),
        (data) => update({ action: 'edit-video', id: item.id, description: data.get('description') }))
      return
    }
    case 'set-permalink': {
      showEditor('填入原貼文網址', '<p>開啟原貼文後，複製瀏覽器網址列中的完整網址。</p>' +
        formField('url', '原貼文網址', '', { required: true, limit: 1000 }),
        (data) => update({ action: 'refresh-video', id: route.item, url: data.get('url') }))
      return
    }
    case 'refresh-x-thumbnail':
      notice('正在讀取 X 縮圖…')
      await update({ action, id: numeric })
      notice('已更新 X 縮圖。')
      return
    case 'refresh-video': {
      const result = await update({ action, id: numeric })
      notice(result.available ? '已更新可取得的影片資訊。' : '平台目前未提供可更新的公開資訊。')
      return
    }
    case 'archive-library':
      await update({ action, id: numeric }); if (editor.open) editor.close(); go({ lib: 1, view: 'archive' }); return
    case 'archive-folder':
    case 'archive-tag':
      await update({ action, id: numeric }); if (editor.open) editor.close(); go({ lib: route.lib }); return
    case 'restore-library':
    case 'restore-folder':
    case 'restore-tag':
    case 'archive-video':
    case 'restore-video':
    case 'archive-playlist':
    case 'restore-playlist':
      await update({ action, id: numeric }); return
    case 'archive-marker':
    case 'restore-marker':
      await update({ action, id }); return
    case 'delete-library':
      confirmDelete(action, numeric, '要永久刪除這個資料庫，以及其中的影片、筆記與清單嗎？'); return
    case 'delete-folder':
      confirmDelete(action, numeric, '要永久移除這個資料夾與其子資料夾嗎？資料庫中的影片會保留。'); return
    case 'delete-tag':
      confirmDelete(action, numeric, '要從這個資料庫移除標籤及其分類關聯嗎？'); return
    case 'delete-marker':
      confirmDelete(action, id, '要永久刪除這筆時間標記嗎？'); return
    case 'delete-video':
    case 'delete-playlist':
      confirmDelete(action, numeric, action === 'delete-video' ? '要永久刪除影片及其時間標記嗎？' : '要永久刪除這份清單嗎？'); return
    case 'older-history': {
      const library = route.lib
      const recent = db.activity.filter((entry) => entry.library_id === library)
      const cutoff = recent.reduce((lowest, entry) => Math.min(lowest, entry.id), Number.MAX_SAFE_INTEGER)
      const result = await api(null, '/api/workspace/activity?' + new URLSearchParams({ library, before: cutoff }))
      activityPages.set(library, result.more)
      db.activity = [...db.activity, ...result.activity].sort((a, b) => b.id - a.id)
      render(); return
    }
    case 'show-history': showHistory(db.activity.find((entry) => entry.id === numeric)); return
    case 'edit-marker': await openMarker(id); return
    case 'seek-marker': {
      const marker = db.markers.find((row) => row.id === id)
      if (!marker) return
      if (player) await player.play(marker.time_ms, marker.out_ms, prefs.loopClip)
      else go({ lib: route.lib, item: route.item, list: route.list, entry: route.entry, at: marker.time_ms })
      return
    }
    case 'copy-time': {
      const marker = db.markers.find((row) => row.id === id)
      if (marker) {
        const link = new URL(linkTo({ lib: route.lib, item: route.item, at: marker.time_ms }), location.href).href
        await navigator.clipboard.writeText(link)
        notice('已複製這個時間點的連結。')
      }
      return
    }
    case 'use-time': {
      const field = ['start', 'end'].includes(id) && editorForm.elements.namedItem(id)
      if (!field) return
      const time = await readMarkerTime(player)
      if (editor.open && field.isConnected) {
        field.value = timestamp(time)
        editorStatus.hidden = true
      }
      return
    }
    case 'new-playlist':
    case 'new-cliplist':
      nameEditor(action === 'new-cliplist' ? '新增片段清單' : '新增播放清單', '', async (name) => {
        const result = await update({ action: 'add-playlist', library: route.lib, kind: action === 'new-cliplist' ? 'clips' : 'videos', name })
        go({ lib: route.lib, view: 'lists', list: result.id })
      }); return
    case 'rename-playlist':
      nameEditor('清單改名', db.playlists.find((list) => list.id === numeric)?.name,
        (name) => update({ action: 'rename-playlist', id: numeric, name })); return
    case 'copy-playlist': {
      const list = db.playlists.find((candidate) => candidate.id === numeric)
      nameEditor('複製清單', `${list.name}（副本）`, async (name) => {
        const created = await update({ action, id: numeric, name })
        go({ lib: list.library_id, view: 'lists', list: created.id })
      }); return
    }
    case 'copy-video': copyToLibrary(db.items.find((item) => item.id === numeric)); return
    case 'add-to-list': selectList(db.items.find((item) => item.id === numeric)); return
    case 'add-clip-to-list': {
      const clip = db.markers.find((marker) => marker.id === id)
      if (clip) selectList(db.items.find((item) => item.id === clip.item_id), clip)
      return
    }
    case 'pick-entry': pickEntry(db.playlists.find((list) => list.id === numeric)); return
    case 'delete-entry': await update({ action, id: numeric }); return
    case 'move-up':
    case 'move-down':
      await update({ action: 'move-entry', id: numeric, direction: action === 'move-up' ? 'up' : 'down' }); return
    case 'next-entry': advance(true); return
  }
}

document.addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-action]')
  if (!button || button.disabled || (!db && button.dataset.action !== 'settings')) return
  button.disabled = true
  try { await handleAction(button.dataset.action, button.dataset.id || '') }
  catch (error) {
    if (editor.open) { editorStatus.textContent = error.message; editorStatus.hidden = false }
    else notice(error.message)
  } finally { button.disabled = false }
})

document.addEventListener('input', (event) => {
  if (event.target.id !== 'library-query') return
  state.query = event.target.value
  updateResults()
})

document.addEventListener('error', (event) => {
  if (event.target instanceof HTMLImageElement && event.target.matches('.card-cover img, .social-cover')) event.target.hidden = true
}, true)

editorForm.addEventListener('submit', saveEditor)
$('#toggle-navigation').addEventListener('click', (event) => {
  const open = $('#sidebar').classList.toggle('menu-open')
  event.currentTarget.setAttribute('aria-expanded', String(open))
})
window.addEventListener('hashchange', () => {
  if (!db) return
  $('#sidebar').classList.remove('menu-open')
  $('#toggle-navigation').setAttribute('aria-expanded', 'false')
  render()
})
$('#global-search').addEventListener('submit', (event) => {
  event.preventDefault()
  go({ lib: route?.lib, global: 1, q: $('#global-query').value.trim() })
})
$('#capture').addEventListener('submit', async (event) => {
  event.preventDefault()
  if (!db) return
  const button = event.currentTarget.querySelector('button')
  if (button.disabled) return
  button.disabled = true
  try {
    const library = Number($('#capture-library').value) || route.lib
    const folder = library === route.lib ? route.folder || null : null
    const input = $('#video-url')
    const url = input.value.trim()
    const direct = /\.mp4$/i.test(new URL(url).pathname)
    const collect = async (extra = {}) => {
      const result = await update({ action: 'add-video', library, folder, url, ...extra })
      input.value = ''
      go({ lib: library, item: result.id })
      if (result.archived) notice('此項目已封存，可在詳情頁還原。')
      else notice(result.existing ? '已開啟收錄的項目。' : '已收錄。')
    }
    if (direct) {
      showEditor('收錄 MP4', formField('source', '原貼文網址（選填）', '', { limit: 1000 }), async (data) => {
        await probeMp4(url)
        await collect({ mp4_ready: true, source_url: data.get('source') })
      }, '驗證並收錄')
    } else await collect()
  } catch (error) { notice(error.message) }
  finally { button.disabled = false }
})

refresh().catch((error) => {
  content.innerHTML = `<div class="empty"><strong>${esc(error.message)}</strong><p><a href="">重新載入</a></p></div>`
})
