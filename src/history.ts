import { activeLibrary, checkFolder, flag, idsOf, now, optionalId, requireRow, WorkspaceError, type Row, type SqlValue } from './personal.ts'

const snapshots = {
  video: "SELECT json_object('title',title,'description',description,'thumbnail',thumbnail,'archived',archived,'tags',json((SELECT json_group_array(tag_id) FROM item_tags WHERE item_id=library_items.id)),'folders',json((SELECT json_group_array(folder_id) FROM item_folders WHERE item_id=library_items.id))) FROM library_items WHERE id=?",
  marker: "SELECT json_object('start',time_ms,'end',out_ms,'note',note,'archived',archived,'tags',json((SELECT json_group_array(tag_id) FROM marker_tags WHERE marker_id=markers.id))) FROM markers WHERE id=?",
  folder: "SELECT json_object('name',name,'archived',archived,'parent',parent_id) FROM folders WHERE id=?",
  tag: "SELECT json_object('name',name,'archived',archived) FROM tags WHERE id=?",
  playlist: "SELECT json_object('name',name,'archived',archived,'entries',json((SELECT json_group_array(json_object('item',item_id,'marker',marker_id,'position',position)) FROM (SELECT * FROM playlist_entries WHERE playlist_id=playlists.id ORDER BY position,id)))) FROM playlists WHERE id=?",
} as const

type Kind = keyof typeof snapshots
const tables = { video: 'library_items', marker: 'markers', folder: 'folders', tag: 'tags', playlist: 'playlists' } as const

export async function recordRevision(
  db: D1Database, library: number, kind: Kind, id: string | number,
  detail: string, changes: D1PreparedStatement[],
) {
  const key = crypto.randomUUID()
  const snapshot = snapshots[kind]
  await db.batch([
    db.prepare(`INSERT INTO activity (library_id,detail,entity_kind,entity_id,before_json,revision_key)
      VALUES (?,?,?,?,(${snapshot}),?)`).bind(library, detail, kind, String(id), id, key),
    ...changes,
    db.prepare(`UPDATE activity SET after_json=(${snapshot}) WHERE revision_key=?`).bind(id, key),
  ])
  return {}
}

type Snapshot = {
  title?: string; description?: string; thumbnail?: string; name?: string; archived: number; parent?: number | null;
  tags?: number[]; folders?: number[];
  start?: number; end?: number | null; note?: string;
  entries?: { item: number; marker: string | null; position: number }[];
}

export async function restoreRevision(db: D1Database, entryId: number) {
  const query = (sql: string, ...args: SqlValue[]) => db.prepare(sql).bind(...args)
  const entry = requireRow(await query('SELECT * FROM activity WHERE id=?', entryId).first<Row>())
  const kind = String(entry.entity_kind) as Kind
  if (!Object.hasOwn(snapshots, kind) || !entry.before_json || !entry.entity_id) {
    throw new WorkspaceError('這筆紀錄沒有可還原的版本。')
  }
  const library = Number(entry.library_id)
  await activeLibrary(db, library)
  const id = kind === 'marker' ? String(entry.entity_id) : Number(entry.entity_id)
  const current = kind === 'marker'
    ? await query('SELECT m.*,i.library_id FROM markers m JOIN library_items i ON i.id=m.item_id WHERE m.id=?', id).first<Row>()
    : await query(`SELECT * FROM ${tables[kind]} WHERE id=?`, id).first<Row>()
  if (!current || current.library_id !== library) throw new WorkspaceError('項目已永久刪除，無法還原。', 404)

  const before = JSON.parse(String(entry.before_json)) as Snapshot
  const archive = flag(Boolean(before.archived))
  const changes: D1PreparedStatement[] = []
  let skipped = 0
  const relation = async (
    link: 'item_tags' | 'item_folders' | 'marker_tags', column: 'tag_id' | 'folder_id',
    table: 'tags' | 'folders', values: unknown,
  ) => {
    const key = link === 'marker_tags' ? 'marker_id' : 'item_id'
    const ids = idsOf(values)
    changes.push(query(`DELETE FROM ${link} WHERE ${key}=?`, id))
    if (!ids.length) return
    const names = ids.map(() => '?').join(',')
    const remaining = await query(`SELECT COUNT(*) AS count FROM ${table} WHERE library_id=? AND id IN (${names})`,
      library, ...ids).first<number>('count')
    skipped += ids.length - (remaining || 0)
    changes.push(query(`INSERT INTO ${link}(${key},${column}) SELECT ?,id FROM ${table} WHERE library_id=? AND id IN (${names})`,
      id, library, ...ids))
  }
  switch (kind) {
    case 'video':
      changes.push(query(`UPDATE library_items SET title=?,description=?,thumbnail=COALESCE(?,thumbnail),archived=?,updated_at=${now} WHERE id=?`,
        before.title ?? '', before.description ?? '', before.thumbnail ?? null, archive, id))
      await relation('item_tags', 'tag_id', 'tags', before.tags)
      await relation('item_folders', 'folder_id', 'folders', before.folders)
      break
    case 'marker':
      changes.push(query(`UPDATE markers SET time_ms=?,out_ms=?,note=?,archived=?,updated_at=${now} WHERE id=?`,
        before.start ?? 0, before.end ?? null, before.note ?? '', archive, id))
      await relation('marker_tags', 'tag_id', 'tags', before.tags)
      break
    case 'folder': {
      let parent = optionalId(before.parent)
      if (parent) {
        try { await checkFolder(db, parent, library, Number(id)) }
        catch { parent = null; skipped++ }
      }
      changes.push(query('UPDATE folders SET name=?,parent_id=?,archived=? WHERE id=?', before.name ?? '', parent, archive, id))
      break
    }
    case 'tag':
      changes.push(query('UPDATE tags SET name=?,archived=? WHERE id=?', before.name ?? '', archive, id))
      break
    case 'playlist': {
      const entries = before.entries || []
      const serialized = JSON.stringify(entries)
      const valid = `SELECT json_extract(value,'$.item') AS item,json_extract(value,'$.marker') AS marker,
        json_extract(value,'$.position') AS position FROM json_each(?)
        WHERE EXISTS (SELECT 1 FROM library_items WHERE id=json_extract(value,'$.item') AND library_id=?)
        AND (json_extract(value,'$.marker') IS NULL OR EXISTS
          (SELECT 1 FROM markers WHERE id=json_extract(value,'$.marker') AND item_id=json_extract(value,'$.item')))`
      const count = await query(`SELECT COUNT(*) AS count FROM (${valid})`, serialized, library).first<number>('count')
      skipped += entries.length - (count || 0)
      changes.push(query('UPDATE playlists SET name=?,archived=? WHERE id=?', before.name ?? '', archive, id),
        query('DELETE FROM playlist_entries WHERE playlist_id=?', id),
        query(`INSERT INTO playlist_entries(playlist_id,item_id,marker_id,position)
          SELECT ?,item,marker,position FROM (${valid})`, id, serialized, library))
      break
    }
  }
  await recordRevision(db, library, kind, id, `還原紀錄 #${entry.id} 的修改前版本`, changes)
  return { skipped }
}
