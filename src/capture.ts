import {
  activeLibrary, checkFolder, idOf, idsOf, now, optionalId, requiredText, text, timeOf, WorkspaceError,
  type Payload, type Row, type SqlValue,
} from './personal.ts'
import { canonicalVideo, videoKey } from './video.ts'
import { metadata } from './social-metadata.ts'

export async function captureOptions(db: D1Database, query: URLSearchParams) {
  const provider = query.get('provider')
  const id = query.get('id') || ''
  let key = ''
  if (provider === 'youtube' && /^[a-zA-Z0-9_-]{11}$/.test(id)) key = `https://www.youtube.com/watch?v=${id}`
  if (provider === 'vimeo' && /^\d+$/.test(id)) key = `https://vimeo.com/${id}`
  if (provider === 'facebook' || provider === 'x' || provider === 'threads') {
    const video = canonicalVideo(query.get('video') || '')
    const host = { facebook: 'www.facebook.com', x: 'x.com', threads: 'www.threads.com' }[provider]
    if (video && new URL(video).hostname === host) key = videoKey(video)
  }
  const [libraries, folders, tags, collected] = await db.batch<Row>([
    db.prepare('SELECT id,name FROM libraries WHERE archived=0 ORDER BY id'),
    db.prepare('SELECT f.id,f.library_id,f.parent_id,f.name FROM folders f JOIN libraries l ON l.id=f.library_id WHERE f.archived=0 AND l.archived=0 ORDER BY f.name'),
    db.prepare('SELECT t.id,t.library_id,t.name FROM tags t JOIN libraries l ON l.id=t.library_id WHERE t.archived=0 AND l.archived=0 ORDER BY t.name'),
    db.prepare(`SELECT i.id,i.library_id,i.title,l.name AS library_name FROM library_items i JOIN libraries l ON l.id=i.library_id
      WHERE l.archived=0 AND i.archived=0 AND i.media_key=? ORDER BY l.id`).bind(key),
  ])
  return { libraries: libraries.results, folders: folders.results, tags: tags.results, collected: collected.results }
}

export async function saveCapture(db: D1Database, body: Payload) {
  const library = idOf(body.library)
  await activeLibrary(db, library)
  const video = canonicalVideo(requiredText(body.video_url, 1000))
  if (!video) throw new WorkspaceError('請提供支援平台的影片或貼文連結。')
  const id = requiredText(body.id, 40)
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)) throw new WorkspaceError('收錄識別碼不正確。')
  const title = text(body.title, 200)
  const description = text(body.description, 4000)
  const start = body.start == null ? null : timeOf(body.start)
  const end = body.end == null ? null : timeOf(body.end)
  if (end != null && (start == null || end <= start)) throw new WorkspaceError('結束時間必須晚於開始時間。')
  const note = text(body.note, 2000)
  const folder = optionalId(body.folder)
  const tags = idsOf(body.tags)
  if (folder) await checkFolder(db, folder, library)

  const query = (sql: string, ...args: SqlValue[]) => db.prepare(sql).bind(...args)
  const base = videoKey(video)
  const lookup = 'library_id=? AND media_key=?'
  const keyArgs = [library, base]
  const saved = await query(`SELECT id,video_url,archived FROM library_items WHERE ${lookup} ORDER BY id LIMIT 1`, ...keyArgs).first<Row>()
  if (saved?.archived) throw new WorkspaceError('影片已在封存區，請先還原。', 409)

  const receipt = await query(
    'SELECT m.item_id,m.time_ms,m.out_ms,m.note,i.library_id,i.video_url FROM markers m JOIN library_items i ON i.id=m.item_id WHERE m.id=?', id,
  ).first<Row>()
  if (receipt) {
    if (receipt.library_id !== library || typeof receipt.video_url !== 'string' || videoKey(receipt.video_url) !== base ||
      receipt.time_ms !== start || receipt.out_ms !== end || receipt.note !== note) {
      throw new WorkspaceError('這筆識別碼已用於另一個標記。', 409)
    }
    return { id: receipt.item_id, marker: id, existing: true }
  }

  const info = saved ? null : await metadata(video)
  if (info?.invalid) throw new WorkspaceError('影片平台找不到這部影片，請確認網址。')
  const target = `WITH target AS (
    SELECT id,video_url,title FROM library_items WHERE ${lookup} AND archived=0
    AND EXISTS(SELECT 1 FROM libraries WHERE id=? AND archived=0) ORDER BY id LIMIT 1
  )`
  const targetArgs = [...keyArgs, library]
  const statements = [
    query(`INSERT INTO library_items(library_id,video_url,title,author,description,thumbnail,platform_title)
      SELECT ?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM library_items WHERE ${lookup})
      AND EXISTS(SELECT 1 FROM libraries WHERE id=? AND archived=0)
      ON CONFLICT(library_id,video_url) DO NOTHING`,
    library, video, title || info?.title || '', info?.author || '', description || info?.description || '', info?.thumbnail || '', info?.title || '', ...keyArgs, library),
    query(`${target} UPDATE library_items SET description=CASE WHEN description='' THEN ? ELSE description || char(10) || char(10) || ? END,
      updated_at=${now} WHERE id=(SELECT id FROM target) AND ? != '' AND instr(description,?)=0`,
    ...targetArgs, description, description, description, description),
  ]
  if (folder) statements.push(query(
    `${target} INSERT OR IGNORE INTO item_folders(item_id,folder_id) SELECT id,? FROM target`, ...targetArgs, folder))
  if (tags.length) statements.push(query(
    `${target} INSERT OR IGNORE INTO item_tags(item_id,tag_id)
      SELECT target.id,tags.id FROM target CROSS JOIN tags WHERE tags.archived=0 AND tags.library_id=? AND tags.id IN (${tags.map(() => '?').join(',')})`,
    ...targetArgs, library, ...tags))
  if (start != null) {
    statements.push(query(
      `${target} INSERT INTO markers(id,item_id,video_url,title,time_ms,out_ms,note)
        SELECT ?,id,video_url,title,?,?,? FROM target WHERE 1 ON CONFLICT(id) DO NOTHING`,
      ...targetArgs, id, start, end, note))
    statements.push(query(`${target}
      INSERT INTO activity(library_id,detail) SELECT ?,? FROM target WHERE changes() > 0`,
    ...targetArgs, library, '從側欄新增時間標記'))
  } else if (!saved) {
    statements.push(query(`${target} INSERT INTO activity(library_id,detail) SELECT ?,? FROM target`,
      ...targetArgs, library, '從側欄收錄影片'))
  }
  const results = await db.batch<Row>([...statements, query(`${target} SELECT id FROM target`, ...targetArgs)])
  const result = results.at(-1)?.results[0]
  if (!result) throw new WorkspaceError('影片或資料庫已封存，無法收錄。', 409)
  return { id: result.id, marker: start == null ? null : id, existing: Boolean(saved) }
}
