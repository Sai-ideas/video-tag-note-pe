import { authorize, type AccessEnv } from './auth.ts'
import { canonicalVideo } from './video.ts'
import { previewImage } from './social-metadata.ts'
import { captureOptions, saveCapture } from './capture.ts'
import { updateWorkspace, workspaceState, WorkspaceError } from './workspace.ts'

interface Env extends AccessEnv {
  ASSETS: Fetcher
  DB: D1Database
  BROWSER?: BrowserRun
  EXTENSION_ORIGIN?: string
}

interface MarkerInput {
  id: string
  video_url: string
  title: string
  time_ms: number
  note: string
}

interface Marker extends MarkerInput {
  created_at: string
}

export function createWorker(checkAccess: (request: Request, env: Env) => Promise<number | null>) {
  return {
    fetch: (request: Request, env: Env) => handleRequest(request, env, checkAccess),
  }
}

export default createWorker(authorize)

async function handleRequest(
  request: Request,
  env: Env,
  checkAccess: (request: Request, env: Env) => Promise<number | null>,
): Promise<Response> {
  const url = new URL(request.url)
  const denied = await checkAccess(request, env)
  if (denied) return json({ error: '需要站台擁有者登入。' }, denied)

  const origin = request.headers.get('Origin')
  const allowedExtension = origin && /^chrome-extension:\/\/[a-p]{32}$/.test(origin) &&
    origin === env.EXTENSION_ORIGIN

  if (url.pathname === '/api/capture') {
    if (request.method === 'GET') return json(await captureOptions(env.DB, url.searchParams))
    if (request.method !== 'POST') return json({ error: '不支援此方法。' }, 405, { Allow: 'GET, POST' })
    if (origin !== url.origin && !allowedExtension) return json({ error: '這個來源沒有寫入權限。' }, 403)
    if (request.headers.get('Content-Type')?.split(';')[0].trim() !== 'application/json') {
      return json({ error: '請使用 JSON。' }, 415)
    }
    const input = await readObject(request)
    if (!input) return json({ error: '請求格式不正確。' }, 400)
    try {
      if (input.action === 'add-library' || input.action === 'add-folder' || input.action === 'add-tag') {
        return json(await updateWorkspace(env.DB, input))
      }
      return json(await saveCapture(env.DB, input))
    }
    catch (error) {
      if (error instanceof WorkspaceError) return json({ error: error.message }, error.status)
      console.error('Capture failed', error instanceof Error ? error.name : 'Unknown error')
      return json({ error: '暫時無法收錄，請再試。' }, 500)
    }
  }

  if (url.pathname === '/api/thumbnail') {
    if (request.method !== 'GET') return json({ error: '不支援此方法。' }, 405, { Allow: 'GET' })
    const id = Number(url.searchParams.get('id'))
    if (!Number.isSafeInteger(id) || id <= 0) return json({ error: '找不到縮圖。' }, 404)
    const item = await env.DB.prepare('SELECT thumbnail FROM library_items WHERE id=?').bind(id).first<{ thumbnail: string }>()
    const image = item?.thumbnail && await previewImage(item.thumbnail)
    return image || json({ error: '找不到縮圖。' }, 404)
  }

  if (url.pathname === '/api/workspace/activity') {
    if (request.method !== 'GET') return json({ error: '不支援此方法。' }, 405, { Allow: 'GET' })
    const library = Number(url.searchParams.get('library'))
    const before = Number(url.searchParams.get('before') ?? Number.MAX_SAFE_INTEGER)
    if (![library, before].every((value) => Number.isSafeInteger(value) && value > 0)) {
      return json({ error: '紀錄查詢格式不正確。' }, 400)
    }
    const page = await env.DB.prepare('SELECT * FROM activity WHERE library_id=? AND id<? ORDER BY id DESC LIMIT 51').bind(library, before).all()
    return json({ activity: page.results.slice(0, 50), more: page.results.length > 50 })
  }

  if (url.pathname === '/api/workspace') {
    if (request.method === 'GET') return json(await workspaceState(env.DB))
    if (request.method !== 'POST') return json({ error: '不支援此方法。' }, 405, { Allow: 'GET, POST' })
    if (request.headers.get('Origin') !== url.origin) return json({ error: '請從站台發出寫入請求。' }, 403)
    if (request.headers.get('Content-Type')?.split(';')[0].trim() !== 'application/json') {
      return json({ error: '請使用 JSON。' }, 415)
    }
    const input = await readObject(request)
    if (!input) return json({ error: '請求格式不正確。' }, 400)
    try {
      return json(await updateWorkspace(env.DB, input, env.BROWSER))
    } catch (error) {
      if (error instanceof WorkspaceError) return json({ error: error.message }, error.status)
      console.error('Workspace operation failed', input.action, error)
      return json({ error: '無法完成操作，請再試一次。' }, 500)
    }
  }

  if (url.pathname !== '/api/markers') {
    if (url.pathname.startsWith('/api/')) return json({ error: '找不到端點。' }, 404)
    const asset = await env.ASSETS.fetch(request)
    const response = new Response(asset.body, asset)
    response.headers.set('Cache-Control', 'private, no-store')
    // Native video requests inherit the document policy. Provider iframes set their own policy.
    if (response.headers.get('Content-Type')?.includes('text/html')) {
      response.headers.set('Referrer-Policy', 'same-origin')
    }
    response.headers.set('Content-Security-Policy', "default-src 'self'; script-src 'self' https://www.youtube.com https://s.ytimg.com https://player.vimeo.com; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' https://i.ytimg.com https://i.vimeocdn.com https://*.fbcdn.net https://*.cdninstagram.com https://pbs.twimg.com https://*.hdslb.com https://*.bilivideo.com https://*.dmcdn.net https://*.dailymotion.com https://*.githubusercontent.com https://*.githubassets.com https://upload.wikimedia.org; media-src https://video.twimg.com https://upload.wikimedia.org https://packaged-media.redd.it; frame-src https://www.youtube.com https://player.vimeo.com https://www.facebook.com https://platform.twitter.com https://platform.x.com https://www.threads.com https://player.bilibili.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
    return response
  }

  if (request.method === 'GET') {
    const markers = await env.DB.prepare(
      'SELECT id, video_url, title, time_ms, note, created_at FROM markers ORDER BY created_at DESC, id DESC LIMIT 50',
    ).all<Marker>()
    return json({ markers: markers.results })
  }
  if (request.method !== 'POST') {
    return json({ error: '不支援此方法。' }, 405, { Allow: 'GET, POST' })
  }

  if (origin !== url.origin && !allowedExtension) {
    return json({ error: '這個來源沒有寫入權限。請從站台或已設定的 Chrome 側欄儲存。' }, 403)
  }
  if (request.headers.get('Content-Type')?.split(';')[0].trim() !== 'application/json') {
    return json({ error: '請使用 JSON。' }, 415)
  }

  const marker = await readMarker(request)
  if (!marker) return json({ error: '影片網址、時間或筆記格式不正確。' }, 400)

  const saved = await env.DB.prepare(
    `INSERT INTO markers (id, video_url, title, time_ms, note)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (id) DO NOTHING
     RETURNING id, video_url, title, time_ms, note, created_at`,
  ).bind(marker.id, marker.video_url, marker.title, marker.time_ms, marker.note).first<Marker>()
  if (saved) return json({ marker: saved }, 201)

  const existing = await env.DB.prepare('SELECT id, video_url, title, time_ms, note, created_at FROM markers WHERE id = ?')
    .bind(marker.id).first<Marker>()
  if (
    existing && existing.video_url === marker.video_url && existing.title === marker.title &&
    existing.time_ms === marker.time_ms && existing.note === marker.note
  ) return json({ marker: existing })
  return json({ error: '這個標記識別碼已被使用。' }, 409)
}

async function readObject(request: Request): Promise<Record<string, unknown> | null> {
  const reader = request.body?.getReader()
  if (!reader) return null
  const decoder = new TextDecoder()
  let raw = ''
  let bytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > 24_000) {
        await reader.cancel()
        return null
      }
      raw += decoder.decode(value, { stream: true })
    }
    const value: unknown = JSON.parse(raw + decoder.decode())
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
  } catch {
    return null
  }
}

async function readMarker(request: Request): Promise<MarkerInput | null> {
  const input = await readObject(request)
  if (
    !input || typeof input.id !== 'string' ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(input.id) ||
    typeof input.video_url !== 'string' || input.video_url.length > 1000 ||
    typeof input.time_ms !== 'number' || !Number.isSafeInteger(input.time_ms) || input.time_ms < 0 ||
    typeof input.title !== 'string' || input.title.length > 200 ||
    typeof input.note !== 'string' || input.note.length > 2000
  ) return null
  const videoUrl = canonicalVideo(input.video_url)
  if (!videoUrl) return null
  return { id: input.id, video_url: videoUrl, title: input.title.trim(), time_ms: input.time_ms, note: input.note.trim() }
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { ...headers, 'Cache-Control': 'private, no-store' } })
}
