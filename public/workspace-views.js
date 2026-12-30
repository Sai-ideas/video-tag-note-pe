import { esc, label, videoInfo, formatDate, timestamp, originalAt, supportsMarkers, thumbnailSrc } from './workspace-utils.js'

function option(value, caption, selected = false) {
  return `<option value="${esc(value)}"${selected ? ' selected' : ''}>${esc(caption)}</option>`
}

export function action(name, caption, id = '', classes = '') {
  return `<button type="button" data-action="${name}" data-id="${esc(id)}"${classes ? ` class="${classes}"` : ''}>${esc(caption)}</button>`
}

const page = (params) => '#' + new URLSearchParams(Object.entries(params).filter(([, value]) => value != null && value !== '')).toString()

function nav(params, caption, active, extra = '') {
  return `<a class="nav-link${active ? ' active' : ''}" href="${esc(page(params))}"${active ? ' aria-current="page"' : ''}>${esc(caption)}${extra}</a>`
}

export function folderList(db, library, parent = null, depth = 0) {
  return db.folders.filter((folder) => !folder.archived && folder.library_id === library && folder.parent_id === parent)
    .flatMap((folder) => [{ ...folder, depth }, ...folderList(db, library, folder.id, depth + 1)])
}

export function sidebar(db, route) {
  const folders = folderList(db, route.lib)
  const all = db.items.filter((item) => !item.archived)
  return `
    <div class="sidebar-group">
      <div class="sidebar-heading"><span>資料庫</span>${action('new-library', '+', '', 'small-icon')}</div>
      ${db.libraries.filter((library) => !library.archived).map((library) => nav({ lib: library.id }, library.name,
        route.lib === library.id && !route.filter && !route.global)).join('')}
    </div>
    <div class="sidebar-group">
      <div class="sidebar-heading"><span>資料夾</span>${action('new-folder', '+', route.folder || '', 'small-icon')}</div>
      ${nav({ lib: route.lib }, '全部影片', !route.folder && !route.filter && route.view === 'videos' && !route.item && !route.global)}
      ${folders.map((folder) => {
        const count = db.itemFolders.filter((entry) => entry.folder_id === folder.id && all.some((item) => item.id === entry.item_id)).length
        return `<div class="folder-row depth-${Math.min(folder.depth, 3)}">
          ${nav({ lib: route.lib, folder: folder.id }, folder.name, route.folder === folder.id, `<small>${count}</small>`)}
          ${action('rename-folder', '⋯', folder.id, 'small-icon row-menu')}
        </div>`
      }).join('')}
    </div>
    <div class="sidebar-group">
      <div class="sidebar-heading"><span>我的收藏</span></div>
      ${nav({ lib: route.lib, filter: 'favorite' }, '☆ 最愛', route.filter === 'favorite')}
      ${nav({ lib: route.lib, filter: 'liked' }, '＋ 按讚', route.filter === 'liked')}
      ${nav({ lib: route.lib, filter: 'disliked' }, '− 倒讚', route.filter === 'disliked')}
    </div>
  `
}

export function heading(db, route) {
  const name = db.libraries.find((library) => library.id === route.lib)?.name || '資料庫'
  const title = route.global ? '全站搜尋' : ({ favorite: '最愛', liked: '按讚', disliked: '倒讚' }[route.filter] ||
    db.folders.find((folder) => folder.id === route.folder)?.name || name)
  const tabs = [['videos', '影片'], ['lists', '播放與片段清單'], ['archive', '封存區'], ['activity', '操作紀錄']]
  return `
    <div class="page-heading">
      <div>${title === name ? '' : `<p class="breadcrumb">${esc(name)}</p>`}<h1>${esc(title)}</h1></div>
      ${!route.global && !route.filter ? action('rename-library', '編輯資料庫', route.lib) : ''}
    </div>
    ${route.global || route.filter ? '' : `<nav class="tabs" aria-label="資料庫分頁">${tabs.map(([value, caption]) =>
      `<a href="${esc(page({ lib: route.lib, view: value }))}"${value === route.view ? ' aria-current="page"' : ''}>${caption}</a>`).join('')}</nav>`}
  `
}

export function videoTools(db, route, state) {
  if (route.global) return ''
  const tags = db.tags.filter((tag) => !tag.archived && tag.library_id === route.lib)
  return `<div class="video-tools">
    <label class="sr-only" for="library-query">搜尋這個資料庫</label>
    <input id="library-query" type="search" value="${esc(state.query)}" placeholder="搜尋標題、作者、筆記或標籤">
    <div class="filters">
      ${action('filter-archive', state.includeArchive ? '隱藏已封存' : '包含已封存', '', state.includeArchive ? 'chip selected' : 'chip')}
      ${tags.map((tag) => action('filter-tag', tag.name, tag.id, state.tags.has(tag.id) ? 'chip selected' : 'chip')).join('')}
      ${action('manage-tags', '管理標籤', '', 'chip')}
    </div>
  </div>`
}

function tagsForItem(db, item) {
  const markerIds = new Set(db.markers.filter((marker) => marker.item_id === item.id && !marker.archived).map((marker) => marker.id))
  return db.tags.filter((tag) => !tag.archived && (
    db.itemTags.some((link) => link.tag_id === tag.id && link.item_id === item.id) ||
    db.markerTags.some((link) => link.tag_id === tag.id && markerIds.has(link.marker_id))))
}

export function videoResults(db, route, state) {
  const query = (route.global ? route.q : state.query).trim().toLocaleLowerCase()
  const activeLibraries = new Set(db.libraries.filter((library) => !library.archived).map((library) => library.id))
  const items = db.items.filter((item) => {
    if (!activeLibraries.has(item.library_id)) return false
    if (!route.global && !route.filter && item.library_id !== route.lib) return false
    if (route.filter === 'favorite' && !item.favorite) return false
    if (route.filter === 'liked' && item.reaction !== 1) return false
    if (route.filter === 'disliked' && item.reaction !== -1) return false
    if (item.archived && !state.includeArchive) return false
    if (route.folder) {
      const ids = [route.folder, ...folderList(db, route.lib, route.folder).map((folder) => folder.id)]
      if (!db.itemFolders.some((link) => link.item_id === item.id && ids.includes(link.folder_id))) return false
    }
    const tags = state.tags.size || query ? tagsForItem(db, item) : []
    if ([...state.tags].some((id) => !tags.some((tag) => tag.id === id))) return false
    if (!query) return true
    return [label(item), item.platform_title, item.author, item.description, item.video_url,
      ...tags.map((tag) => tag.name),
      ...db.markers.filter((marker) => marker.item_id === item.id && !marker.archived).map((marker) => marker.note),
    ].some((value) => value?.toLocaleLowerCase().includes(query))
  })
  if (!items.length) return `<div class="empty"><strong>${query || state.tags.size ? '沒有符合條件的影片' : '這裡還沒有影片'}</strong>${query || state.tags.size ? '' : '<p>可收錄 YouTube、Vimeo、Facebook、X 和 Threads 連結。</p>'}</div>`
  return `<p class="result-count">${items.length} 部影片</p><div class="video-grid">${items.map((item) => card(db, item, query)).join('')}</div>`
}

export function linkTo(params) { return page(params) }

function card(db, item, query) {
  const source = videoInfo(item.video_url)
  const cover = thumbnailSrc(item, source)
  const tags = tagsForItem(db, item)
  const markers = db.markers.filter((marker) => marker.item_id === item.id && !marker.archived)
  const count = markers.length
  const matches = (value) => query && value?.toLocaleLowerCase().includes(query)
  const hints = [matches(label(item)) && '標題', matches(item.platform_title) && item.platform_title !== item.title && '平台標題', matches(item.author) && '作者', matches(item.description) && '說明',
    markers.some((marker) => matches(marker.note)) && '筆記', tags.some((tag) => matches(tag.name)) && '標籤',
    (matches(item.video_url) || matches(item.source_url)) && '網址'].filter(Boolean)
  const link = page({ lib: item.library_id, item: item.id })
  return `<article class="video-card">
    <a class="card-cover" href="${esc(link)}" aria-label="${esc(label(item))}">
      <span class="cover-fallback" aria-hidden="true">${source.webpage ? esc(source.provider.slice(0, 2).toUpperCase()) : '▶'}</span>
      ${cover ? `<img src="${esc(cover)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}
      ${source.provider === 'MP4' && !item.archived ? `<video data-cover="${esc(item.video_url)}" playsinline muted aria-hidden="true" hidden></video>` : ''}
      <span class="provider-tag">${item.archived ? '已封存' : source.provider}</span>
      ${item.duration_ms ? `<span class="duration-tag">${timestamp(item.duration_ms)}</span>` : ''}
    </a>
    <div class="card-body">
      <h2><a href="${esc(link)}">${esc(label(item))}</a></h2>
      ${item.author || source.webpage || supportsMarkers(source) || count
        ? `<p class="card-meta">${[item.author && esc(item.author), source.webpage ? '網頁連結' : (supportsMarkers(source) || count) && `${count} 筆標記`].filter(Boolean).join(' · ')}</p>` : ''}
      ${!source.embeddable && item.description ? `<p class="card-summary">${esc(item.description)}</p>` : ''}
      ${tags.length ? `<div class="tag-list">${tags.map((tag) => `<span>${esc(tag.name)}</span>`).join('')}</div>` : ''}
      ${hints.length ? `<p class="card-meta">符合：${hints.join('、')}</p>` : ''}
      <div class="card-actions">
        ${action('favorite', item.favorite ? '★ 已收藏' : '☆ 最愛', item.id, item.favorite ? 'selected' : '')}
        ${action('like', item.reaction === 1 ? '✓ 按讚' : '按讚', item.id, item.reaction === 1 ? 'selected' : '')}
        ${action('dislike', item.reaction === -1 ? '✓ 倒讚' : '倒讚', item.id, item.reaction === -1 ? 'selected' : '')}
        ${action(item.archived ? 'restore-video' : 'archive-video', item.archived ? '還原' : '封存', item.id)}
      </div>
    </div>
  </article>`
}

export function detailHeader(item, route) {
  return `<div class="page-heading detail-heading">
    <div><p class="breadcrumb"><a href="${esc(page({ lib: item.library_id, view: route.list ? 'lists' : 'videos', list: route.list }))}">← ${route.list ? '回清單' : '回影片庫'}</a></p>
    <h1>${esc(label(item))}</h1>
    ${item.author ? `<p class="card-meta">${esc(item.author)}</p>` : ''}
    <p class="card-meta">本人收錄 · ${esc(formatDate(item.created_at))}${item.updated_at ? ` · 更新 ${esc(formatDate(item.updated_at))}` : ''}</p></div>
    <div class="inline-actions">
      ${item.archived ? `<a class="button" href="${esc(item.source_url || item.video_url)}" target="_blank" rel="noopener noreferrer">開啟原連結</a>` : ''}
      ${!item.archived ? action('edit-video', '編輯影片', item.id) : action('restore-video', '還原影片', item.id, 'primary')}
    </div></div>`
}

export function detailInfo(db, item) {
  const tags = tagsForItem(db, item)
  const folders = db.itemFolders.filter((link) => link.item_id === item.id)
    .map((link) => db.folders.find((folder) => folder.id === link.folder_id && !folder.archived)).filter(Boolean)
  return `<section class="panel detail-info">
    <div class="section-header"><h2>分類標籤</h2>${item.archived ? '' : action('edit-video-tags', '編輯標籤', item.id)}</div>
    ${tags.length ? `<div class="tag-list">${tags.map((tag) => `<span>${esc(tag.name)}</span>`).join('')}</div>` : '<p class="muted">還沒有分類標籤。</p>'}
    <p class="muted">資料夾 · ${folders.length ? folders.map((folder) => esc(folder.name)).join('、') : '未分類'}</p>
  </section>
  <section class="panel detail-info">
    <div class="section-header"><h2>說明</h2>${item.archived ? '' : action('edit-video-description', item.description ? '編輯說明' : '加入說明', item.id)}</div>
    ${item.description ? `<p class="description">${esc(item.description)}</p>` : '<p class="muted">目前沒有說明。</p>'}
  </section>`
}

export function detailControls(db, route, item, prefs) {
  const source = videoInfo(item.video_url)
  const seekable = supportsMarkers(source)
  const markers = db.markers.filter((marker) => marker.item_id === item.id && !marker.archived)
  const playlist = db.playlists.find((list) => list.id === route.list)
  return `
    ${!item.archived ? `<section class="panel inline-actions" aria-label="收錄操作">
      ${!source.webpage ? action('add-to-list', '加入播放清單', item.id) : ''}
      ${action('copy-video', '複製到資料庫', item.id)}
      ${action('refresh-video', source.webpage ? '更新連結預覽' : '更新影片資訊', item.id)}
      ${/^https:\/\/x\.com\/i\/web\/status\/\d+$/.test(item.video_url) ? action('refresh-x-thumbnail', '更新縮圖', item.id) : ''}
      ${action('favorite', item.favorite ? '★ 已收藏' : '☆ 最愛', item.id, item.favorite ? 'selected' : '')}
      ${!source.webpage ? action('like', item.reaction === 1 ? '✓ 按讚' : '按讚', item.id, item.reaction === 1 ? 'selected' : '') : ''}
      ${!source.webpage ? action('dislike', item.reaction === -1 ? '✓ 倒讚' : '倒讚', item.id, item.reaction === -1 ? 'selected' : '') : ''}
      ${source.webpage ? action('archive-video', '封存', item.id) : ''}
    </section>` : ''}
    ${playlist ? `<section class="panel queue"><h2>${esc(playlist.name)}</h2>
      <div class="inline-actions">${action('next-entry', '下一個')}${action('settings', prefs.autoplay ? '自動播放已開啟' : '播放偏好')}</div>
      ${queueRows(db, playlist, route.entry)}</section>` : ''}
    ${seekable ? `<section class="panel">
      <div class="section-header"><h2>時間標記</h2>${item.archived ? '' : action('edit-marker', '新增標記', '', 'primary')}</div>
      ${markers.length ? `<ol class="timeline">${markers.map((marker) => {
        const markerTags = db.tags.filter((tag) => !tag.archived && db.markerTags.some((entry) => entry.marker_id === marker.id && entry.tag_id === tag.id))
        const range = `${timestamp(marker.time_ms)}${marker.out_ms == null ? '' : ` – ${timestamp(marker.out_ms)}`}`
        return `<li>
          <div class="marker-time">${item.archived
            ? `<a href="${esc(originalAt(item, marker.time_ms))}" target="_blank" rel="noopener noreferrer">${esc(range)}</a>`
            : action('seek-marker', range, marker.id, 'time-button')}</div>
          ${marker.note ? `<p>${esc(marker.note)}</p>` : ''}
          <small class="muted" title="建立於 ${esc(formatDate(marker.created_at))}">本人 · ${esc(formatDate(marker.updated_at || marker.created_at))}</small>
          ${markerTags.length ? `<div class="tag-list">${markerTags.map((tag) => `<span>${esc(tag.name)}</span>`).join('')}</div>` : ''}
          ${item.archived ? '' : `<div class="inline-actions marker-actions">
            ${action('edit-marker', '編輯', marker.id)}
            ${action('copy-time', '複製時間連結', marker.id)}
            ${marker.out_ms == null ? '' : action('add-clip-to-list', '加入片段清單', marker.id)}
            ${action('archive-marker', '封存', marker.id)}
          </div>`}
        </li>`
      }).join('')}</ol>` : '<p class="muted">這部影片還沒有時間標記。</p>'}
    </section>` : ''}
  `
}

export function queueRows(db, list, active = 0, editable = false) {
  const entries = db.entries.filter((entry) => entry.playlist_id === list.id)
  if (!entries.length) return '<p class="muted">清單尚未加入項目。</p>'
  return `<ol class="queue-rows">${entries.map((entry, index) => {
    const item = db.items.find((candidate) => candidate.id === entry.item_id)
    const marker = entry.marker_id && db.markers.find((candidate) => candidate.id === entry.marker_id)
    const available = !list.archived && item && !item.archived && (!entry.marker_id || (marker && !marker.archived && marker.out_ms != null))
    return `<li${entry.id === active ? ' class="playing"' : ''}>
      ${available ? `<a href="${esc(page({ lib: item.library_id, item: item.id, list: list.id, entry: entry.id }))}">${esc(label(item))}${marker ? ` · ${timestamp(marker.time_ms)}` : ''}</a>` :
        `<span>${esc(item ? label(item) : '未收錄影片')} · 無法播放</span>`}
      ${editable && !list.archived ? `<div class="inline-actions">
        ${index > 0 ? action('move-up', '上移', entry.id) : ''}
        ${index < entries.length - 1 ? action('move-down', '下移', entry.id) : ''}
        ${action('delete-entry', '移出', entry.id)}
      </div>` : ''}
    </li>`
  }).join('')}</ol>`
}

export function playlistView(db, route) {
  const lists = db.playlists.filter((list) => list.library_id === route.lib && !list.archived)
  const selected = lists.find((list) => list.id === route.list)
  if (selected) return `<section class="panel">
    <div class="section-header"><h2>${esc(selected.name)}</h2><div class="inline-actions">
    ${action('rename-playlist', '改名', selected.id)}${action('copy-playlist', '複製清單', selected.id)}${action('archive-playlist', '封存', selected.id)}</div></div>
    ${action('pick-entry', selected.kind === 'clips' ? '加入片段' : '加入影片', selected.id, 'primary')}
    ${queueRows(db, selected, 0, true)}</section>`
  return `<div class="section-header"><h2>我的清單</h2><div class="inline-actions">
  ${action('new-playlist', '新增播放清單', '', 'primary')}${action('new-cliplist', '新增片段清單')}</div></div>
  ${lists.length ? `<ul class="plain-list">${lists.map((list) => `<li>
    <a href="${esc(page({ lib: route.lib, view: 'lists', list: list.id }))}">${esc(list.name)}</a>
    <small>${list.kind === 'clips' ? '片段清單' : '播放清單'} · ${db.entries.filter((entry) => entry.playlist_id === list.id).length} 筆</small>
    </li>`).join('')}</ul>` : '<div class="empty"><strong>這個資料庫還沒有清單</strong></div>'}`
}

export function archiveView(db, route) {
  const items = db.items.filter((item) => item.library_id === route.lib)
  const rows = [
    ...db.libraries.filter((library) => library.archived).map((library) => ({ kind: 'library', id: library.id, title: library.name, type: '資料庫' })),
    ...db.folders.filter((folder) => folder.library_id === route.lib && folder.archived).map((folder) => ({ kind: 'folder', id: folder.id, title: folder.name, type: '資料夾' })),
    ...db.tags.filter((tag) => tag.library_id === route.lib && tag.archived).map((tag) => ({ kind: 'tag', id: tag.id, title: tag.name, type: '標籤' })),
    ...items.filter((item) => item.archived).map((item) => ({ kind: 'video', id: item.id, title: label(item), type: '影片' })),
    ...db.markers.filter((marker) => marker.archived && items.some((item) => item.id === marker.item_id && !item.archived))
      .map((marker) => ({ kind: 'marker', id: marker.id, title: marker.note || timestamp(marker.time_ms), type: '時間標記' })),
    ...db.playlists.filter((list) => list.library_id === route.lib && list.archived)
      .map((list) => ({ kind: 'playlist', id: list.id, title: list.name, type: '清單' })),
  ]
  if (!rows.length) return '<div class="empty"><strong>目前沒有封存項目</strong></div>'
  return `<ul class="plain-list">${rows.map((row) => `<li>
    <span><strong>${esc(row.title)}</strong><small>${row.type}</small></span>
    <div class="inline-actions">${action(`restore-${row.kind}`, '還原', row.id)}${action(`delete-${row.kind}`, '永久刪除', row.id, 'danger')}</div>
  </li>`).join('')}</ul>`
}

export function activityView(db, route, canLoadMore) {
  const events = db.activity.filter((entry) => entry.library_id === route.lib)
  if (!events.length) return '<div class="empty"><strong>目前沒有操作紀錄</strong></div>'
  return `<ul class="plain-list">${events.map((entry) => `<li><span>${esc(entry.detail)}<small>本人 · ${esc(formatDate(entry.created_at))}</small></span>
    ${entry.before_json ? action('show-history', '查看變更', entry.id) : ''}</li>`).join('')}</ul>
    ${canLoadMore ? `<div class="detail-actions">${action('older-history', '載入更早紀錄')}</div>` : ''}`
}

export const formField = (name, caption, value = '', options = {}) => {
  const id = `field-${name}`
  const control = options.rows
    ? `<textarea id="${id}" name="${name}" rows="${options.rows}" maxlength="${options.limit || 2000}">${esc(value)}</textarea>`
    : `<input id="${id}" name="${name}" value="${esc(value)}" maxlength="${options.limit || 200}"${options.required ? ' required' : ''}>`
  const label = `<label for="${id}">${caption}</label>`
  return options.action
    ? `${label}<div class="field-with-action">${control}${options.action}</div>`
    : label + control
}

export const chooser = (name, caption, choices, selected = [], multiple = false) => `
  <label for="field-${name}">${caption}</label>
  <select id="field-${name}" name="${name}"${multiple ? ' multiple' : ' required'}>
    ${choices.map(([value, title]) => option(value, title, selected.includes(value))).join('')}
  </select>
`
