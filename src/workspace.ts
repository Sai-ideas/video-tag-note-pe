import { canonicalVideo, isMp4, mp4Hosts, publicLink, redditLink, videoKey } from './video.ts'
import { acceptsPermalink, availableMp4, metadata, previewImage, resolveVideo, socialThumbnail } from './social-metadata.ts'
import { recordRevision, restoreRevision } from './history.ts'
import { xEmbedCover } from './x-cover.ts'
import {
  activeLibrary, checkFolder, copyVideo, flag, idOf, idsOf, now, optionalId, requireRow, requiredText,
  savePreferences, text, timeOf, WorkspaceError, type Payload, type Row, type SqlValue,
} from './personal.ts'

export async function workspaceState(db: D1Database) {
  const keys = ['libraries', 'items', 'markers', 'folders', 'tags', 'itemFolders',
    'itemTags', 'markerTags', 'playlists', 'entries', 'activity', 'preferences'] as const
  const queries = [
    'SELECT * FROM libraries ORDER BY id',
    'SELECT * FROM library_items ORDER BY created_at DESC, id DESC',
    'SELECT * FROM markers WHERE item_id IS NOT NULL ORDER BY time_ms, created_at',
    'SELECT * FROM folders ORDER BY name COLLATE NOCASE, id',
    'SELECT * FROM tags ORDER BY name COLLATE NOCASE',
    'SELECT * FROM item_folders',
    'SELECT * FROM item_tags',
    'SELECT * FROM marker_tags',
    'SELECT * FROM playlists ORDER BY id DESC',
    'SELECT * FROM playlist_entries ORDER BY position, id',
    'SELECT * FROM activity ORDER BY id DESC LIMIT 300',
    'SELECT * FROM preferences WHERE id = 1',
  ]
  const rows = await db.batch<Row>(queries.map((sql) => db.prepare(sql)))
  return Object.fromEntries(keys.map((key, index) => [key, rows[index].results]))
}

export async function updateWorkspace(db: D1Database, input: Payload, browser?: BrowserRun) {
  const query = (sql: string, ...args: SqlValue[]) => db.prepare(sql).bind(...args)
  const run = (sql: string, ...args: SqlValue[]) => query(sql, ...args).run()
  const inActiveLibrary = async (record: Row | null) => {
    const row = requireRow(record)
    await activeLibrary(db, Number(row.library_id))
    return row
  }
  const item = async (id: number) => inActiveLibrary(await query('SELECT * FROM library_items WHERE id=?', id).first<Row>())
  const list = async (id: number) => inActiveLibrary(await query('SELECT * FROM playlists WHERE id=?', id).first<Row>())
  const marker = async (id: string) => inActiveLibrary(await query(
    'SELECT m.*, i.library_id, i.archived AS item_archived FROM markers m JOIN library_items i ON i.id=m.item_id WHERE m.id=?', id,
  ).first<Row>())
  const record = (library: number, detail: string) => query('INSERT INTO activity (library_id,detail) VALUES (?,?)', library, detail)
  const create = async (sql: string, args: SqlValue[], library: number, detail: string) => {
    const [result] = await db.batch<Row>([query(sql, ...args), record(library, detail)])
    return { id: result.results[0]?.id }
  }
  const apply = async (change: D1PreparedStatement, library: number, detail: string) => {
    await db.batch([change, record(library, detail)])
    return {}
  }

  try {
    switch (input.action) {
      case 'save-preferences':
      case 'remember-library': return await savePreferences(db, input)
      case 'restore-history': return await restoreRevision(db, idOf(input.id))
      case 'copy-video': return await copyVideo(db, await item(idOf(input.id)), idOf(input.library), input.merge === true)
      case 'add-library': {
        const name = requiredText(input.name, 80)
        const created = await query('INSERT INTO libraries (name) VALUES (?) RETURNING id', name).first<Row>()
        return { id: created?.id }
      }
      case 'rename-library': {
        const id = idOf(input.id)
        await activeLibrary(db, id)
        const name = requiredText(input.name, 80)
        return await apply(query('UPDATE libraries SET name=? WHERE id=?', name, id), id, `資料庫改名為「${name}」`)
      }
      case 'archive-library':
      case 'restore-library':
      case 'delete-library': {
        const id = idOf(input.id)
        if (id === 1) throw new WorkspaceError('預設個人庫會保留。')
        const library = requireRow(await query('SELECT * FROM libraries WHERE id=?', id).first<Row>())
        if (input.action === 'delete-library') {
          if (!library.archived) throw new WorkspaceError('請先封存資料庫。')
          await run('DELETE FROM libraries WHERE id=? AND archived=1', id)
          return {}
        }
        const archived = Number(input.action === 'archive-library')
        return await apply(query('UPDATE libraries SET archived=? WHERE id=?', archived, id), id,
          `${archived ? '封存' : '還原'}資料庫「${library.name}」`)
      }
      case 'add-video': {
        const library = idOf(input.library)
        await activeLibrary(db, library)
        const link = publicLink(requiredText(input.url, 1000))
        if (!link) throw new WorkspaceError('請貼上公開的 HTTPS 影片或網頁網址。')
        const direct = isMp4(link)
        const rawSource = text(input.source_url ?? '', 1000)
        const source = rawSource ? publicLink(rawSource) : null
        if (rawSource && (!direct || !source || isMp4(source))) throw new WorkspaceError('原貼文網址須為公開的 HTTPS 網頁。')
        if (direct && (!mp4Hosts.includes(link.hostname) || input.mp4_ready !== true || !await availableMp4(link))) {
          throw new WorkspaceError('無法驗證這個 MP4 可以嵌入播放，因此未收錄。')
        }
        const canonical = direct ? link.href : canonicalVideo(link.href) || link.href
        const sourceUrl = source ? await resolveVideo(canonicalVideo(source.href) || source.href) : ''
        const folder = optionalId(input.folder)
        if (folder) await checkFolder(db, folder, library)
        const video = await resolveVideo(canonical)
        const key = videoKey(video)
        const existing = await query('SELECT id,video_url,archived,source_url FROM library_items WHERE library_id=? AND media_key=? ORDER BY id LIMIT 1', library, key).first<Row>()
        if (existing) {
          if (!existing.archived && sourceUrl && !existing.source_url) {
            const data = await metadata(sourceUrl)
            await run(`UPDATE library_items SET source_url=?, title=COALESCE(NULLIF(title,''),?),
              platform_title=COALESCE(NULLIF(platform_title,''),?), author=COALESCE(NULLIF(author,''),?),
              thumbnail=COALESCE(NULLIF(thumbnail,''),?), description=COALESCE(NULLIF(description,''),?)
              WHERE id=? AND archived=0 AND source_url=''`,
              sourceUrl, data.title, data.title, data.author, data.thumbnail, data.description, existing.id)
          }
          if (!existing.archived && existing.video_url === key && video !== key) {
            const refreshed = await metadata(video)
            if (refreshed.title) await run('UPDATE library_items SET video_url=?,platform_title=?,author=?,thumbnail=? WHERE id=? AND video_url=?',
              video, refreshed.title, refreshed.author, refreshed.thumbnail, existing.id, key)
          }
          return { id: existing.id, archived: existing.archived, existing: true }
        }
        const data = await metadata(sourceUrl || video)
        const statements = [
          query(`INSERT INTO library_items (library_id,video_url,title,author,thumbnail,platform_title,description,source_url)
            SELECT ?,?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM library_items WHERE library_id=? AND media_key=?)
            ON CONFLICT DO NOTHING RETURNING id`,
            library, video, data.title, data.author, data.thumbnail, data.title, data.description, sourceUrl, library, key),
          query("INSERT INTO activity (library_id,detail) SELECT ?,? WHERE changes() > 0",
            library, `收錄影片「${data.title || video}」`),
        ]
        if (folder) statements.push(query(
          'INSERT OR IGNORE INTO item_folders (item_id,folder_id) SELECT id,? FROM library_items WHERE library_id=? AND media_key=? AND archived=0',
          folder, library, key))
        const [result] = await db.batch<Row>(statements)
        if (result.results[0]) return { id: result.results[0].id }
        const concurrent = await query('SELECT id, archived FROM library_items WHERE library_id=? AND media_key=? ORDER BY id LIMIT 1', library, key).first<Row>()
        return { id: concurrent?.id, archived: concurrent?.archived, existing: true }
      }
      case 'save-duration': {
        const id = idOf(input.id)
        const saved = await item(id)
        if (!saved.archived) await run('UPDATE library_items SET duration_ms=? WHERE id=? AND duration_ms IS NULL', timeOf(input.duration), id)
        return { id }
      }
      case 'refresh-x-thumbnail': {
        const id = idOf(input.id)
        const saved = await item(id)
        if (saved.archived) throw new WorkspaceError('請先還原影片。')
        const video = String(saved.video_url)
        const thumbnail = await xEmbedCover(browser, video)
        const current = await item(id)
        if (current.archived || current.video_url !== video || current.thumbnail !== saved.thumbnail) {
          throw new WorkspaceError('收錄項目已更新，請重新整理後再試。', 409)
        }
        if (thumbnail !== saved.thumbnail) {
          await recordRevision(db, Number(saved.library_id), 'video', id, '更新 X 縮圖', [
            query(`UPDATE library_items SET thumbnail=?,updated_at=${now} WHERE id=? AND archived=0 AND video_url=? AND thumbnail=?`,
              thumbnail, id, video, saved.thumbnail),
          ])
        }
        return { id }
      }
      case 'refresh-video': {
        const id = idOf(input.id)
        const saved = await item(id)
        if (saved.archived) throw new WorkspaceError('請先還原影片。')
        const original = String(saved.video_url)
        let video
        if (input.url !== undefined) {
          const permalink = canonicalVideo(requiredText(input.url, 1000))
          if (!permalink || !acceptsPermalink(original, permalink)) {
            throw new WorkspaceError('請貼上同一平台的完整原貼文網址。')
          }
          video = permalink
        } else video = await resolveVideo(original)
        const data = await metadata(String(saved.source_url || video))
        if (data.invalid && !saved.source_url) throw new WorkspaceError('影片平台目前找不到這部影片。')
        const conflict = `EXISTS(SELECT 1 FROM library_items other WHERE other.library_id=library_items.library_id
            AND other.id<>library_items.id AND other.media_key=?)`
        const result = await run(`UPDATE library_items SET
          video_url=CASE WHEN ${conflict} THEN video_url ELSE ? END,
          title=CASE WHEN title='' OR title=platform_title THEN COALESCE(NULLIF(?,''),title) ELSE title END,
          platform_title=COALESCE(NULLIF(?,''),platform_title),
          author=COALESCE(NULLIF(?,''),author),
          thumbnail=COALESCE(NULLIF(CASE WHEN ? THEN thumbnail ELSE '' END,''),NULLIF(?,''),thumbnail),
          description=COALESCE(NULLIF(description,''),?) WHERE id=? AND video_url=? AND archived=0
          AND (?=0 OR NOT ${conflict}) RETURNING video_url`,
          videoKey(video), video, data.title, data.title, data.author,
          Number(new URL(video).hostname === 'x.com' || redditLink(new URL(video))?.kind === 'post'),
          data.thumbnail, data.description, id, original,
          Number(input.url !== undefined), videoKey(video))
        const updated = result.results[0]
        if (input.url !== undefined && !updated) {
          throw new WorkspaceError('這筆影片已變更或資料庫已有同一篇原貼文，請重新開啟影片。', 409)
        }
        return { id, available: !!(updated && (data.title || data.description || data.thumbnail || updated.video_url !== original)) }
      }
      case 'edit-video': {
        const id = idOf(input.id)
        const saved = await item(id)
        if (saved.archived) throw new WorkspaceError('請先還原影片。')
        const library = Number(saved.library_id)
        const title = input.title === undefined ? String(saved.title) : text(input.title, 200)
        const description = input.description === undefined ? String(saved.description) : text(input.description, 4000)
        const tags = input.tags === undefined ? null : idsOf(input.tags)
        const folders = input.folders === undefined ? null : idsOf(input.folders)
        let thumbnail = null
        if (input.thumbnail !== undefined) {
          const video = String(saved.video_url)
          const x = /^https:\/\/x\.com\/i\/web\/status\/\d+$/.test(video)
          const reddit = redditLink(new URL(video))?.kind === 'post'
          if (!x && !reddit) throw new WorkspaceError('這個來源不支援指定封面。')
          const value = text(input.thumbnail, 4000)
          thumbnail = value ? socialThumbnail(value, video) : ''
          if (value && !thumbnail) throw new WorkspaceError(x
            ? '請貼上 pbs.twimg.com 的公開 HTTPS 圖片網址。'
            : '請貼上 Reddit 提供的公開 HTTPS 圖片網址。')
          if (thumbnail && thumbnail !== saved.thumbnail) {
            const image = await previewImage(thumbnail)
            if (!image) throw new WorkspaceError('無法載入這個封面，請確認圖片網址仍可使用。')
            await image.body?.cancel()
          }
        }
        await recordRevision(db, library, 'video', id, `編輯影片「${title || saved.title || saved.video_url}」`, [
          query(`UPDATE library_items SET title=COALESCE(?,title),description=COALESCE(?,description),
            thumbnail=COALESCE(?,thumbnail),updated_at=${now} WHERE id=? AND archived=0`,
            input.title === undefined ? null : title, input.description === undefined ? null : description, thumbnail, id),
          ...(tags ? replaceItemLinks(db, 'item_tags', 'tags', 'tag_id', id, library, tags) : []),
          ...(folders ? replaceItemLinks(db, 'item_folders', 'folders', 'folder_id', id, library, folders) : []),
        ])
        return { id }
      }
      case 'video-state': {
        const id = idOf(input.id)
        const saved = await item(id)
        if (input.favorite !== undefined) {
          await run('UPDATE library_items SET favorite=? WHERE id=?', flag(input.favorite), id)
        } else {
          if (input.reaction !== -1 && input.reaction !== 0 && input.reaction !== 1) throw new WorkspaceError('評價無效。')
          await run('UPDATE library_items SET reaction=? WHERE id=?', input.reaction, id)
        }
        return { id: saved.id }
      }
      case 'archive-video':
      case 'restore-video':
      case 'delete-video': {
        const id = idOf(input.id)
        const saved = await item(id)
        const library = Number(saved.library_id)
        const label = saved.title || saved.video_url
        if (input.action === 'delete-video') {
          if (!saved.archived) throw new WorkspaceError('請先封存影片。')
          return await apply(query('DELETE FROM library_items WHERE id=? AND archived=1', id), library, `永久刪除影片「${label}」`)
        }
        const archived = Number(input.action === 'archive-video')
        return await recordRevision(db, library, 'video', id, `${archived ? '封存' : '還原'}影片「${label}」`,
          [query(`UPDATE library_items SET archived=?,updated_at=${now} WHERE id=?`, archived, id)])
      }
      case 'add-folder':
      case 'add-tag': {
        const library = idOf(input.library)
        await activeLibrary(db, library)
        const name = requiredText(input.name, 80)
        if (input.action === 'add-tag') {
          const existing = await query('SELECT archived FROM tags WHERE library_id=? AND name=?', library, name).first<Row>()
          if (existing?.archived) throw new WorkspaceError('同名標籤已封存，請到封存區還原。', 409)
          return await create('INSERT INTO tags (library_id,name) VALUES (?,?) RETURNING id', [library, name], library, `新增標籤「${name}」`)
        }
        const parent = optionalId(input.parent)
        if (parent) await checkFolder(db, parent, library)
        const existing = await query('SELECT archived FROM folders WHERE library_id=? AND parent_id IS ? AND name=?', library, parent, name).first<Row>()
        if (existing?.archived) throw new WorkspaceError('同名資料夾已封存，請到封存區還原。', 409)
        return await create('INSERT INTO folders (library_id,name,parent_id) VALUES (?,?,?) RETURNING id',
          [library, name, parent], library, `新增資料夾「${name}」`)
      }
      case 'rename-folder':
      case 'rename-tag':
      case 'archive-folder':
      case 'archive-tag':
      case 'restore-folder':
      case 'restore-tag':
      case 'delete-folder':
      case 'delete-tag': {
        const id = idOf(input.id)
        const folder = input.action.endsWith('folder')
        const table = folder ? 'folders' : 'tags'
        const kind = folder ? 'folder' : 'tag'
        const label = folder ? '資料夾' : '標籤'
        const saved = await inActiveLibrary(await query(`SELECT * FROM ${table} WHERE id=?`, id).first<Row>())
        const library = Number(saved.library_id)
        if (input.action.startsWith('delete-')) {
          if (!saved.archived) throw new WorkspaceError(`請先封存${label}。`)
          return await apply(query(`DELETE FROM ${table} WHERE id=? AND archived=1`, id), library, `永久移除${label}「${saved.name}」`)
        }
        if (input.action.startsWith('rename-')) {
          if (saved.archived) throw new WorkspaceError(`請先還原${label}。`)
          const name = requiredText(input.name, 80)
          const parent = folder ? (input.parent === undefined ? saved.parent_id : optionalId(input.parent)) : null
          if (folder && parent) await checkFolder(db, Number(parent), library, id)
          const change = folder
            ? query('UPDATE folders SET name=?,parent_id=? WHERE id=?', name, parent, id)
            : query('UPDATE tags SET name=? WHERE id=?', name, id)
          return await recordRevision(db, library, kind, id, `編輯${label}「${saved.name}」`, [change])
        }
        const archived = Number(input.action.startsWith('archive-'))
        if (!archived && folder && saved.parent_id) await checkFolder(db, Number(saved.parent_id), library)
        return await recordRevision(db, library, kind, id, `${archived ? '封存' : '還原'}${label}「${saved.name}」`,
          [query(`UPDATE ${table} SET archived=? WHERE id=?`, archived, id)])
      }
      case 'save-marker': {
        const itemId = idOf(input.item)
        const saved = await item(itemId)
        if (saved.archived) throw new WorkspaceError('請先還原影片。')
        const start = timeOf(input.start)
        const end = input.end == null ? null : timeOf(input.end)
        if (end !== null && end <= start) throw new WorkspaceError('結束時間必須晚於開始時間。')
        const note = text(input.note, 2000)
        const id = input.id ? requiredText(input.id, 80) : crypto.randomUUID()
        const library = Number(saved.library_id)
        if (input.id && (await marker(id)).item_id !== itemId) throw new WorkspaceError('標記與影片不符。')
        const change = input.id
          ? query(`UPDATE markers SET time_ms=?,out_ms=?,note=?,updated_at=${now} WHERE id=? AND item_id=?`, start, end, note, id, itemId)
          : query('INSERT INTO markers (id,item_id,video_url,title,time_ms,out_ms,note) VALUES (?,?,?,?,?,?,?)',
            id, itemId, saved.video_url, saved.title, start, end, note)
        const tags = idsOf(input.tags)
        const tagChanges = [query('DELETE FROM marker_tags WHERE marker_id=? AND tag_id IN (SELECT id FROM tags WHERE archived=0)', id)]
        if (tags.length) tagChanges.push(query(
          `INSERT OR IGNORE INTO marker_tags (marker_id,tag_id) SELECT ?,id FROM tags WHERE archived=0 AND library_id=? AND id IN (${tags.map(() => '?').join(',')})`,
          id, library, ...tags))
        if (input.id) await recordRevision(db, library, 'marker', id, '編輯時間標記', [change, ...tagChanges])
        else await db.batch([change, ...tagChanges, record(library, '新增時間標記')])
        return { id }
      }
      case 'archive-marker':
      case 'restore-marker':
      case 'delete-marker': {
        const id = requiredText(input.id, 80)
        const saved = await marker(id)
        if (saved.item_archived) throw new WorkspaceError('請先還原影片。')
        const library = Number(saved.library_id)
        if (input.action === 'delete-marker') {
          if (!saved.archived) throw new WorkspaceError('請先封存時間標記。')
          return await apply(query('DELETE FROM markers WHERE id=? AND archived=1', id), library, '永久刪除時間標記')
        }
        const archived = Number(input.action === 'archive-marker')
        return await recordRevision(db, library, 'marker', id, `${archived ? '封存' : '還原'}時間標記`,
          [query(`UPDATE markers SET archived=?,updated_at=${now} WHERE id=?`, archived, id)])
      }
      case 'copy-playlist': {
        const saved = await list(idOf(input.id))
        const library = Number(saved.library_id)
        if (saved.archived) throw new WorkspaceError('請先還原清單。')
        const name = requiredText(input.name, 80)
        const [created] = await db.batch<Row>([
          query('INSERT INTO playlists (library_id,name,kind) VALUES (?,?,?) RETURNING id', library, name, saved.kind),
          query(`INSERT INTO playlist_entries(playlist_id,item_id,marker_id,position)
            SELECT p.id,e.item_id,e.marker_id,e.position FROM playlist_entries e CROSS JOIN playlists p
            WHERE e.playlist_id=? AND p.library_id=? AND p.name=? AND p.kind=?`, saved.id, library, name, saved.kind),
          record(library, `複製清單「${name}」`),
        ])
        return { id: created.results[0]?.id }
      }
      case 'add-playlist': {
        const library = idOf(input.library)
        await activeLibrary(db, library)
        const name = requiredText(input.name, 80)
        const kind = input.kind === 'clips' ? 'clips' : 'videos'
        return await create('INSERT INTO playlists (library_id,name,kind) VALUES (?,?,?) RETURNING id',
          [library, name, kind], library, `建立清單「${name}」`)
      }
      case 'rename-playlist':
      case 'archive-playlist':
      case 'restore-playlist':
      case 'delete-playlist': {
        const id = idOf(input.id)
        const saved = await list(id)
        const library = Number(saved.library_id)
        if (input.action === 'rename-playlist') {
          const name = requiredText(input.name, 80)
          if (saved.archived) throw new WorkspaceError('請先還原清單。')
          return await recordRevision(db, library, 'playlist', id, `將清單改名為「${name}」`,
            [query('UPDATE playlists SET name=? WHERE id=?', name, id)])
        }
        if (input.action === 'delete-playlist') {
          if (!saved.archived) throw new WorkspaceError('請先封存清單。')
          return await apply(query('DELETE FROM playlists WHERE id=? AND archived=1', id), library, `永久刪除清單「${saved.name}」`)
        }
        const archived = Number(input.action === 'archive-playlist')
        return await recordRevision(db, library, 'playlist', id, `${archived ? '封存' : '還原'}清單「${saved.name}」`,
          [query('UPDATE playlists SET archived=? WHERE id=?', archived, id)])
      }
      case 'add-entry': {
        const playlistId = idOf(input.playlist)
        const itemId = idOf(input.item)
        const savedList = await list(playlistId)
        const savedItem = await item(itemId)
        if (savedList.archived || savedItem.archived || savedList.library_id !== savedItem.library_id) {
          throw new WorkspaceError('請選擇同一資料庫中可編輯的清單與影片。')
        }
        let markerId: string | null = null
        if (savedList.kind === 'clips') {
          markerId = requiredText(input.marker, 80)
          const clip = await marker(markerId)
          if (clip.item_id !== itemId || clip.out_ms == null || clip.archived) throw new WorkspaceError('請選擇有開始和結束時間的片段。')
        }
        return await recordRevision(db, Number(savedList.library_id), 'playlist', playlistId, `更新清單「${savedList.name}」`, [
          query('INSERT INTO playlist_entries (playlist_id,item_id,marker_id,position) VALUES (?,?,?,(SELECT COALESCE(MAX(position),0)+1 FROM playlist_entries WHERE playlist_id=?))',
            playlistId, itemId, markerId, playlistId),
        ])
      }
      case 'move-entry':
      case 'delete-entry': {
        const entryId = idOf(input.id)
        const entry = requireRow(await query('SELECT * FROM playlist_entries WHERE id=?', entryId).first<Row>())
        const savedList = await list(Number(entry.playlist_id))
        if (savedList.archived) throw new WorkspaceError('請先還原清單。')
        const library = Number(savedList.library_id)
        const detail = `更新清單「${savedList.name}」`
        if (input.action === 'delete-entry') {
          return await recordRevision(db, library, 'playlist', Number(entry.playlist_id), detail,
            [query('DELETE FROM playlist_entries WHERE id=?', entryId)])
        }
        const previous = input.direction === 'up'
        const neighbor = await query(
          `SELECT id,position FROM playlist_entries WHERE playlist_id=? AND position ${previous ? '<' : '>'} ? ORDER BY position ${previous ? 'DESC' : 'ASC'} LIMIT 1`,
          entry.playlist_id, entry.position).first<Row>()
        if (!neighbor) return {}
        return await recordRevision(db, library, 'playlist', Number(entry.playlist_id), detail, [
          query('UPDATE playlist_entries SET position=CASE WHEN id=? THEN ? ELSE ? END WHERE id IN (?,?)',
            entryId, neighbor.position, entry.position, entryId, neighbor.id),
        ])
      }
      default: throw new WorkspaceError('無法識別這個操作。')
    }
  } catch (error) {
    if (error instanceof WorkspaceError) throw error
    if (error instanceof Error && /UNIQUE constraint failed/.test(error.message)) {
      throw new WorkspaceError('同一個資料庫已有相同名稱或連結。', 409)
    }
    if (error instanceof Error && /FOREIGN KEY constraint failed/.test(error.message)) {
      throw new WorkspaceError('這個資料庫或項目已不存在。', 404)
    }
    throw error
  }
}

function replaceItemLinks(
  db: D1Database, link: 'item_tags' | 'item_folders', table: 'tags' | 'folders',
  column: 'tag_id' | 'folder_id', item: number, library: number, ids: number[],
) {
  const editable = 'EXISTS (SELECT 1 FROM library_items WHERE id=? AND archived=0)'
  const active = table === 'folders'
    ? `WITH RECURSIVE visible(id) AS (
        SELECT id FROM folders WHERE archived=0 AND parent_id IS NULL
        UNION SELECT f.id FROM folders f JOIN visible v ON v.id=f.parent_id WHERE f.archived=0
      ) SELECT id FROM visible`
    : 'SELECT id FROM tags WHERE archived=0'
  const statements = [db.prepare(`DELETE FROM ${link} WHERE item_id=? AND ${editable}
    AND ${column} IN (${active})`).bind(item, item)]
  if (ids.length) statements.push(db.prepare(
    `INSERT OR IGNORE INTO ${link} (item_id,${column}) SELECT ?,id FROM ${table}
     WHERE library_id=? AND id IN (${active}) AND id IN (${ids.map(() => '?').join(',')}) AND ${editable}`,
  ).bind(item, library, ...ids, item))
  return statements
}

export { WorkspaceError }
