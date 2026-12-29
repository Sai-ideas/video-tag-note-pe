export type Row = Record<string, string | number | null>
export type SqlValue = string | number | null
export type Payload = Record<string, unknown>

export class WorkspaceError extends Error {
  readonly status: number
  constructor(message: string, status = 400) {
    super(message)
    this.status = status
  }
}

export function requireRow(row: Row | null): Row {
  if (!row) throw new WorkspaceError('找不到指定項目。', 404)
  return row
}

export function text(value: unknown, limit: number): string {
  if (typeof value !== 'string' || value.length > limit) throw new WorkspaceError('文字格式或長度不正確。')
  return value.trim()
}

export function requiredText(value: unknown, limit: number): string {
  const result = text(value, limit)
  if (!result) throw new WorkspaceError('請填寫必填欄位。')
  return result
}

export function idOf(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new WorkspaceError('項目識別碼不正確。')
  return value
}

export function optionalId(value: unknown): number | null { return value == null ? null : idOf(value) }

export function idsOf(value: unknown): number[] {
  if (value == null) return []
  if (!Array.isArray(value) || value.length > 60) throw new WorkspaceError('分類選項不正確。')
  return [...new Set(value.map(idOf))]
}

export function timeOf(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new WorkspaceError('時間格式不正確。')
  return value
}

export function flag(value: unknown): number {
  if (typeof value !== 'boolean') throw new WorkspaceError('設定內容不正確。')
  return Number(value)
}

export const now = "strftime('%Y-%m-%dT%H:%M:%fZ','now')"

export async function activeLibrary(db: D1Database, id: number) {
  const library = requireRow(await db.prepare('SELECT * FROM libraries WHERE id=?').bind(id).first<Row>())
  if (library.archived) throw new WorkspaceError('這個資料庫已封存。', 409)
  return library
}

export async function checkFolder(db: D1Database, id: number, library: number, moving?: number) {
  const path = (await db.prepare(`WITH RECURSIVE chain(id,parent_id,archived) AS (
      SELECT id,parent_id,archived FROM folders WHERE id=? AND library_id=?
      UNION
      SELECT f.id,f.parent_id,f.archived FROM folders f JOIN chain c ON c.parent_id=f.id WHERE f.library_id=?
    ) SELECT * FROM chain`).bind(id, library, library).all<Row>()).results
  if (!path.length || path.some((folder) => folder.archived || folder.id === moving)) {
    throw new WorkspaceError('請選擇同資料庫內未封存、且非其子資料夾的位置。')
  }
}

export async function savePreferences(db: D1Database, input: Payload) {
  if (input.action === 'remember-library') {
    const id = idOf(input.library)
    await activeLibrary(db, id)
    await db.prepare('UPDATE preferences SET last_library=? WHERE id=1 AND last_library IS NOT ?').bind(id, id).run()
    return {}
  }
  const theme = requiredText(input.theme, 8)
  const startup = requiredText(input.startup, 8)
  if (!['dark', 'light', 'system'].includes(theme) || !['last', 'first', 'fixed'].includes(startup)) {
    throw new WorkspaceError('偏好設定格式不正確。')
  }
  const library = startup === 'fixed' ? idOf(input.library) : null
  if (library) await activeLibrary(db, library)
  await db.prepare('UPDATE preferences SET theme=?,loop_clip=?,loop_queue=?,autoplay=?,startup=?,startup_library=? WHERE id=1')
    .bind(theme, flag(input.loopClip), flag(input.loopQueue), flag(input.autoplay), startup, library).run()
  return {}
}

export async function copyVideo(db: D1Database, from: Row, destination: number, merge: boolean) {
  await activeLibrary(db, destination)
  if (from.archived || from.library_id === destination) throw new WorkspaceError('請選擇其他未封存資料庫。')
  const query = (sql: string, ...args: SqlValue[]) => db.prepare(sql).bind(...args)
  const found = await query('SELECT id, archived FROM library_items WHERE library_id=? AND media_key=? ORDER BY id LIMIT 1',
    destination, from.media_key).first<Row>()
  if (found?.archived) throw new WorkspaceError('目標庫的這部影片已封存，請先還原。', 409)
  if (found && !merge) return { id: found.id, existing: true }
  const source = Number(from.id)
  const withTarget = 'WITH target AS (SELECT id FROM library_items WHERE library_id=? AND media_key=? AND archived=0 ORDER BY id LIMIT 1)'
  const targetArgs = [destination, from.media_key]
  const matching = 'dest.item_id=target.id AND dest.time_ms=m.time_ms AND dest.out_ms IS m.out_ms AND dest.note=m.note'
  const statements = [
    query(`INSERT INTO library_items (library_id,video_url,title,author,description,thumbnail,duration_ms,platform_title,source_url)
      SELECT ?,video_url,title,author,description,thumbnail,duration_ms,platform_title,source_url FROM library_items WHERE id=?
      AND NOT EXISTS (SELECT 1 FROM library_items WHERE library_id=? AND media_key=?)
      ON CONFLICT(library_id,video_url) DO NOTHING`, destination, source, ...targetArgs),
    query(`${withTarget}
      UPDATE library_items SET description= CASE WHEN description='' THEN ? ELSE description || char(10) || char(10) || ? END,
      updated_at=${now} WHERE id=(SELECT id FROM target) AND ? != '' AND instr(description,?)=0`,
    ...targetArgs, from.description, from.description, from.description, from.description),
    query(`${withTarget}
      INSERT INTO markers (id,item_id,video_url,title,time_ms,out_ms,note)
      SELECT lower(hex(randomblob(16))),target.id,m.video_url,m.title,m.time_ms,m.out_ms,m.note
      FROM markers m CROSS JOIN target
      WHERE m.item_id=? AND m.archived=0 AND NOT EXISTS (SELECT 1 FROM markers dest WHERE ${matching})
      GROUP BY m.time_ms,m.out_ms,m.note`, ...targetArgs, source),
    query(`${withTarget}
      INSERT INTO tags(library_id,name)
      SELECT ?,t.name FROM tags t
      WHERE t.archived=0 AND EXISTS (SELECT 1 FROM target)
        AND (EXISTS (SELECT 1 FROM item_tags it WHERE it.item_id=? AND it.tag_id=t.id)
        OR EXISTS (SELECT 1 FROM marker_tags mt JOIN markers m ON m.id=mt.marker_id WHERE m.item_id=? AND m.archived=0 AND mt.tag_id=t.id))
      ON CONFLICT(library_id,name) DO UPDATE SET archived=0 WHERE archived=1`, ...targetArgs, destination, source, source),
    query(`${withTarget}
      INSERT OR IGNORE INTO item_tags (item_id,tag_id)
      SELECT target.id, dest.id FROM item_tags src JOIN tags original ON original.id=src.tag_id
      JOIN tags dest ON dest.library_id=? AND dest.name=original.name CROSS JOIN target
      WHERE src.item_id=? AND original.archived=0`, ...targetArgs, destination, source),
    query(`${withTarget}
      INSERT OR IGNORE INTO marker_tags (marker_id,tag_id)
      SELECT dest.id,t2.id FROM markers m JOIN marker_tags mt ON mt.marker_id=m.id
      JOIN tags t1 ON t1.id=mt.tag_id JOIN tags t2 ON t2.library_id=? AND t2.name=t1.name
      CROSS JOIN target JOIN markers dest ON ${matching}
      WHERE m.item_id=? AND m.archived=0 AND t1.archived=0`, ...targetArgs, destination, source),
    query(`${withTarget}
      INSERT INTO activity(library_id,detail) SELECT ?,? FROM target`,
    ...targetArgs, destination, `複製或合併影片「${from.title || from.video_url}」`),
  ]
  await db.batch(statements)
  const result = requireRow(await query('SELECT id FROM library_items WHERE library_id=? AND media_key=? AND archived=0 ORDER BY id LIMIT 1',
    ...targetArgs).first<Row>())
  return { id: result.id }
}
