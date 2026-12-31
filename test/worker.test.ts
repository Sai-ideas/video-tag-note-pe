import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { after, before, test } from 'node:test'
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose'
import { getPlatformProxy } from 'wrangler'
import { authorize } from '../src/auth.ts'
import production, { createWorker } from '../src/index.ts'

const access = {
  ACCESS_TEAM_DOMAIN: 'test.cloudflareaccess.com',
  ACCESS_AUD: 'test-audience',
  OWNER_EMAIL: 'owner@example.test',
}
const allowedOrigin = `chrome-extension://${'a'.repeat(32)}`
const origin = 'https://video-tag-note-pe.example.workers.dev'
const { publicKey, privateKey } = await generateKeyPair('RS256')
const keys = createLocalJWKSet({ keys: [await exportJWK(publicKey)] })
const worker = createWorker((request, env) => authorize(request, env, () => keys))
let proxy
let env

before(async () => {
  proxy = await getPlatformProxy({
    configPath: 'wrangler.local.jsonc',
    persist: false,
  })
  for (const file of ['0001_markers.sql', '0002_workspace.sql', '0003_personal_features.sql', '0004_link_source.sql']) {
    const migration = await readFile(new URL(`../migrations/${file}`, import.meta.url), 'utf8')
    const parts = migration.split(/(CREATE TRIGGER[\s\S]+?\r?\nEND;)/)
    const statements = parts.flatMap((part) => part.startsWith('CREATE TRIGGER') ? [part] : part.split(';'))
      .map((sql) => sql.trim()).filter(Boolean)
    await proxy.env.DB.batch(statements.map((sql) => proxy.env.DB.prepare(sql)))
  }
  env = { ...proxy.env, ...access, EXTENSION_ORIGIN: allowedOrigin }
})

after(async () => { await proxy?.dispose() })

function token(email = access.OWNER_EMAIL, audience = access.ACCESS_AUD, expiration = '5m') {
  return new SignJWT({ email })
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer(`https://${access.ACCESS_TEAM_DOMAIN}`)
    .setAudience(audience)
    .setSubject('test-person')
    .setExpirationTime(expiration)
    .sign(privateKey)
}

function request(path, jwt, options = {}) {
  const headers = new Headers(options.headers)
  if (jwt) headers.set('Cf-Access-Jwt-Assertion', jwt)
  return new Request(origin + path, { ...options, headers })
}

test('production fails closed without Access settings', async () => {
  const response = await production.fetch(request('/'), {})
  assert.equal(response.status, 503)
})

test('assets and API both require an owner token for this app', async () => {
  assert.equal((await worker.fetch(request('/api/thumbnail?id=1'), env)).status, 401)
  for (const path of ['/', '/markers.js', '/api/markers']) {
    assert.equal((await worker.fetch(request(path), env)).status, 401)
    assert.equal((await worker.fetch(request(path, await token('other@example.test')), env)).status, 403)
    assert.equal((await worker.fetch(request(path, await token(access.OWNER_EMAIL, 'other-aud')), env)).status, 401)
    assert.equal((await worker.fetch(request(path, await token(access.OWNER_EMAIL, access.ACCESS_AUD, '0s')), env)).status, 401)
    assert.equal((await worker.fetch(request(path, await token()), {
      ...env,
      ASSETS: { fetch: () => new Response('asset') },
    })).status, 200)
  }
})

test('the workspace keeps the site referrer on same-origin requests only', async () => {
  const response = await worker.fetch(request('/', await token()), {
    ...env,
    ASSETS: { fetch: () => new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } }) },
  })
  assert.equal(response.headers.get('Referrer-Policy'), 'same-origin')
})

test('a signed owner can save from the configured extension and reload one marker from D1', async () => {
  const marker = {
    id: randomUUID(),
    video_url: 'https://www.youtube.com/watch?v=abcdefghijk&t=20',
    title: '測試影片',
    time_ms: 12345,
    note: '測試筆記',
  }
  const jwt = await token()
  const post = (from, value = marker, jwtOverride = jwt) => worker.fetch(
    request('/api/markers', jwtOverride, {
      method: 'POST',
      headers: { Origin: from, 'Content-Type': 'application/json' },
      body: JSON.stringify(value),
    }),
    env,
  )
  assert.equal((await post('https://example.test')).status, 403)
  assert.equal((await post(allowedOrigin, marker, await token('other@example.test'))).status, 403)
  assert.equal((await post(allowedOrigin, { ...marker, time_ms: -1 })).status, 400)
  assert.equal((await post(allowedOrigin, { ...marker, video_url: 'https://example.test/' })).status, 400)
  const response = await post(allowedOrigin)
  assert.equal(response.status, 201)
  const { marker: saved } = await response.json()
  assert.equal(saved.video_url, 'https://www.youtube.com/watch?v=abcdefghijk')
  assert.equal(saved.time_ms, marker.time_ms)
  assert.equal(saved.note, marker.note)
  assert.equal((await post(allowedOrigin)).status, 200)
  assert.equal((await post(allowedOrigin, { ...marker, note: '不同筆記' })).status, 409)
  const list = await worker.fetch(request('/api/markers', jwt), env)
  assert.equal(list.status, 200)
  assert.deepEqual((await list.json()).markers, [saved])
})

test('the authenticated site can add a pasted video without opening an extension', async () => {
  const input = {
    id: randomUUID(),
    video_url: 'https://youtu.be/abcdefghijk?si=tracking',
    title: '',
    time_ms: 0,
    note: '從網站收錄',
  }
  const jwt = await token()
  const post = (from) => worker.fetch(request('/api/markers', jwt, {
    method: 'POST',
    headers: { Origin: from, 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  }), env)

  assert.equal((await post('https://unrelated.example.test')).status, 403)
  const saved = await post(origin)
  assert.equal(saved.status, 201)
  const { marker } = await saved.json()
  assert.equal(marker.video_url, 'https://www.youtube.com/watch?v=abcdefghijk')
  assert.equal(marker.time_ms, 0)
})

test('workspace organizes existing markers and plays a saved clip through a personal list', async () => {
  const jwt = await token()
  const change = async (action) => {
    const response = await worker.fetch(request('/api/workspace', jwt, {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(action),
    }), env)
    assert.equal(response.status, 200, await response.clone().text())
    return response.json()
  }

  const workspace = await worker.fetch(request('/api/workspace', jwt), env)
  const first = await workspace.json()
  const item = first.items.find((video) => video.video_url.endsWith('abcdefghijk'))
  assert.ok(item)
  assert.ok(first.markers.some((marker) => marker.item_id === item.id))

  const folder = await change({ action: 'add-folder', library: item.library_id, name: 'Development' })
  const tag = await change({ action: 'add-tag', library: item.library_id, name: 'Reference' })
  await change({ action: 'edit-video', id: item.id, title: 'Workspace reference', description: 'Sample',
    folders: [folder.id], tags: [tag.id] })
  const clip = await change({ action: 'save-marker', item: item.id, start: 1234, end: 5678, note: 'Clip note' })
  const list = await change({ action: 'add-playlist', library: item.library_id, name: 'Selected clips', kind: 'clips' })
  await change({ action: 'add-entry', item: item.id, marker: clip.id, playlist: list.id })
  await change({ action: 'video-state', id: item.id, favorite: true })
  await change({ action: 'archive-video', id: item.id })

  const archived = await (await worker.fetch(request('/api/workspace', jwt), env)).json()
  assert.equal(archived.items.find((video) => video.id === item.id).archived, 1)
  assert.equal(archived.items.find((video) => video.id === item.id).favorite, 1)
  assert.ok(archived.itemFolders.some((link) => link.item_id === item.id && link.folder_id === folder.id))
  assert.ok(archived.itemTags.some((link) => link.item_id === item.id && link.tag_id === tag.id))
  assert.ok(archived.entries.some((entry) => entry.playlist_id === list.id && entry.marker_id === clip.id))
  assert.ok(archived.activity.some((event) => event.library_id === item.library_id && event.detail.includes('封存')))
  await change({ action: 'restore-video', id: item.id })
})

test('personal features preserve tags and clips through archive, restore, and copy', async () => {
  const jwt = await token()
  const change = async (body, status = 200, path = '/api/workspace') => {
    const response = await worker.fetch(request(path, jwt, {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }), env)
    assert.equal(response.status, status, await response.clone().text())
    return response.json()
  }
  const state = async () => (await worker.fetch(request('/api/workspace', jwt), env)).json()
  const initial = await state()
  const source = initial.items.find((item) => item.title === 'Workspace reference')
  const folder = initial.folders.find((item) => item.name === 'Development')
  const tag = initial.tags.find((item) => item.name === 'Reference')
  const child = await change({ action: 'add-folder', library: 1, parent: folder.id, name: 'Child' })
  await change({ action: 'rename-folder', id: folder.id, parent: child.id, name: 'Invalid cycle' }, 400)
  await change({ action: 'archive-tag', id: tag.id })
  await change({ action: 'add-tag', library: 1, name: 'Reference' }, 409)
  await change({ action: 'edit-video', id: source.id, title: 'Updated', description: 'New note', folders: [folder.id], tags: [] })
  const history = (await state()).activity.find((entry) => entry.entity_kind === 'video' && JSON.parse(entry.after_json).title === 'Updated')
  assert.equal(JSON.parse(history.before_json).title, source.title)
  await change({ action: 'restore-history', id: history.id })
  await change({ action: 'restore-tag', id: tag.id })
  const restored = await state()
  assert.equal(restored.items.find((item) => item.id === source.id).title, source.title)
  assert.ok(restored.itemTags.some((item) => item.item_id === source.id && item.tag_id === tag.id))
  const target = await change({ action: 'add-library', name: 'My private collection' })
  const copied = await change({ action: 'copy-video', id: source.id, library: target.id, merge: true })
  await change({ action: 'copy-video', id: source.id, library: target.id, merge: true })
  const clips = (await state()).markers.filter((marker) => marker.item_id === copied.id && marker.out_ms === 5678)
  assert.equal(clips.length, 1)
  await change({ action: 'save-preferences', theme: 'light', startup: 'fixed', library: target.id, autoplay: false, loopClip: true, loopQueue: true })
  assert.equal((await state()).preferences[0].startup_library, target.id)
  await change({ action: 'archive-library', id: target.id })
  await change({ action: 'edit-video', id: copied.id, title: 'Blocked', description: '', tags: [], folders: [] }, 409)
  await change({ action: 'restore-library', id: target.id })
  const saved = await change({
    id: randomUUID(), library: 1, folder: folder.id, tags: [tag.id],
    video_url: source.video_url, title: source.title, description: 'Capture test',
    start: 12345, end: 17890, note: 'Side panel clip',
  }, 200, '/api/capture')
  const catalog = await (await worker.fetch(request('/api/capture?provider=youtube&id=abcdefghijk', jwt), env)).json()
  assert.ok(catalog.collected.some((item) => item.id === source.id))
  assert.ok((await state()).markers.some((marker) => marker.id === saved.marker && marker.out_ms === 17890))
})

test('social short links resolve and import public text and thumbnails without fetching media', async (context) => {
  const jwt = await token()
  const calls: string[] = []
  context.mock.method(globalThis, 'fetch', async (value: string | URL, options?: RequestInit) => {
    const url = new URL(value)
    calls.push(url.href)
    assert.equal(new Headers(options?.headers).has('Cookie'), false)
    assert.equal(new Headers(options?.headers).has('Authorization'), false)
    if (url.hostname === 'www.youtube.com') return new Response(null, { status: 404 })
    if (url.hostname === 'i.redd.it') {
      return new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'Content-Type': 'image/png' } })
    }
    if (url.hostname === 'www.reddit.com') {
      if (url.pathname === '/r/comfyui/s/fixtureShare') return new Response(null, {
        status: 301, headers: { Location: '/r/comfyui/comments/a1b2/example_title/?utm_source=share' },
      })
      if (url.pathname === '/r/comfyui/s/foreign') return new Response(null, {
        status: 301, headers: { Location: 'https://outside.example.test/reddit' },
      })
      if (url.pathname === '/oembed') {
        const post = url.searchParams.get('url')
        assert.ok(['https://www.reddit.com/r/comfyui/comments/a1b2/', 'https://www.reddit.com/r/comfyui/comments/c3d4/'].includes(post))
        return Response.json({
          title: 'Reddit post title', author_name: 'Fixture author', html: '<script>external widget</script>',
          ...(post.endsWith('/c3d4/') ? { thumbnail_url: 'https://i.redd.it/automatic.png' } : {}),
        })
      }
      return new Response('<head><title>Reddit</title></head>', { headers: { 'Content-Type': 'text/html' } })
    }
    if (url.hostname === 'pbs.twimg.com' && ['/media/selected.png', '/amplify_video_thumb/browser.png'].includes(url.pathname)) {
      return new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'Content-Type': 'image/png' } })
    }
    if (url.hostname === 'video.twimg.com' || url.hostname === 'packaged-media.redd.it') {
      assert.equal(options?.method, 'HEAD')
      assert.equal(options?.redirect, 'manual')
      return new Response(null, { headers: { 'Content-Type': url.pathname === '/test.mp4' ? 'video/mp4' : 'text/html' } })
    }
    if (['example.test', 'www.facebook.com'].includes(url.hostname)) {
      assert.match(new Headers(options?.headers).get('User-Agent') || '', /^VideoTagNote-PE\//)
    }
    if (url.hostname === 'example.test') {
      if (url.pathname === '/article') return new Response(null, { status: 302, headers: { Location: '/story' } })
      if (url.pathname === '/blocked') return new Response(null, { status: 302, headers: { Location: 'https://secret.internal/' } })
      if (url.pathname === '/cover.png') return new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'Content-Type': 'image/png' } })
      if (url.pathname === '/story') return new Response(
        '<head><title>General preview</title><meta name=description content="Public article">' +
        '<meta property=og:image content="https://127.0.0.1/hidden.png"><meta property=og:image content=/cover.png></head>',
        { headers: { 'Content-Type': 'text/html' } },
      )
    }
    if (url.hostname === 'api.dailymotion.com') {
      if (url.pathname.endsWith('/xpreview')) return new Response(null, { status: 404 })
      return Response.json({ title: 'Fixture', description: 'Preview description', thumbnail_url: 'https://s1.dmcdn.net/fixture.jpg' })
    }
    if (url.hostname === 'www.dailymotion.com') {
      return new Response('<head><title>Preview fixture</title><meta name="description" content="Public summary">' +
        '<meta property="og:image" content="https://s1.dmcdn.net/fixture.jpg"></head>', { headers: { 'Content-Type': 'text/html' } })
    }
    if (url.hostname === 'www.bilibili.com') {
      assert.equal(url.pathname, '/video/BV1B7411m7LV/')
      assert.equal(url.search, '?p=2')
      return new Response('<head><meta property="og:title" content="Bilibili fixture">' +
        '<meta property="og:image" content="https://i2.hdslb.com/bfs/archive/fixture.jpg"></head>',
        { headers: { 'Content-Type': 'text/html' } })
    }
    if (url.pathname === '/share/threadFixture') {
      return new Response(null, { status: 302, headers: { Location: '/@example/post/abc_123?tracking=1' } })
    }
    if (url.pathname === '/share/r/abc123/') {
      return new Response(null, { status: 302, headers: { Location: 'https://www.facebook.com/reel/234567/?s=1' } })
    }
    if (url.hostname === 'fb.watch') {
      return new Response(null, { status: 302, headers: { Location: 'https://outside.example.test/video' } })
    }
    if (url.hostname === 'publish.x.com') {
      assert.equal(url.searchParams.get('url'), 'https://x.com/i/status/345678')
      return Response.json({ url: 'https://x.com/Example/status/345678', author_name: 'Fixture author',
        html: '<blockquote><p>A &amp; B<br>More text</p></blockquote>' })
    }
    const thumb = url.hostname === 'x.com' ? 'https://pbs.twimg.com/media/example.jpg' : 'https://test.fbcdn.net/fixture.jpg'
    return new Response('<head><meta property="og:title" content="Fixture"><meta content="Public &amp; metadata" property="og:description">' +
      '<meta property="og:image" content="' + thumb + '"></head>', { headers: { 'Content-Type': 'text/html' } })
  })
  async function change(payload, expectedStatus = 200, bindings = env) {
    const response = await worker.fetch(request('/api/workspace', jwt, {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }), bindings)
    assert.equal(response.status, expectedStatus, await response.clone().text())
    return response.json()
  }
  const links = [
    ['https://m.facebook.com/page/videos/123456/?mibextid=value', 'https://www.facebook.com/watch/?v=123456'],
    ['https://www.facebook.com/reels/234567/?s=1', 'https://www.facebook.com/reel/234567/'],
    ['https://www.facebook.com/share/r/abc123/?mibextid=value', 'https://www.facebook.com/reel/234567/'],
    ['https://fb.watch/example/?ref=app', 'https://fb.watch/example/'],
    ['https://twitter.com/Example/status/345678/video/1?s=20', 'https://x.com/i/web/status/345678'],
    ['https://www.threads.net/@Example/post/abc_123?xmt=tracking', 'https://www.threads.com/@example/post/abc_123'],
    ['https://www.threads.com/share/threadFixture', 'https://www.threads.com/@example/post/abc_123'],
  ]
  for (const [url, canonical] of links) {
    const { id } = await change({ action: 'add-video', library: 1, url })
    const again = await change({ action: 'add-video', library: 1, url: canonical })
    assert.equal(again.id, id)
    assert.equal(again.existing, true)
    const { id: marker } = await change({ action: 'save-marker', item: id, start: 8000, end: 12000, note: '外部影片筆記', tags: [] })
    const state = await (await worker.fetch(request('/api/workspace', jwt), env)).json()
    const collected = state.items.find((item) => item.id === id)
    assert.equal(collected.video_url, canonical)
    if (canonical.includes('x.com')) {
      assert.equal(collected.description, 'A & B\nMore text')
      assert.equal(collected.thumbnail, 'https://pbs.twimg.com/media/example.jpg')
    } else if (!canonical.includes('fb.watch')) {
      assert.equal(collected.description, 'Public & metadata')
      assert.equal(collected.thumbnail, 'https://test.fbcdn.net/fixture.jpg')
    }
    assert.equal(state.markers.find((entry) => entry.id === marker).out_ms, 12000)
  }
  assert.equal(calls.some((url) => url.includes('outside.example.test')), false)
  const xId = await proxy.env.DB.prepare('SELECT id FROM library_items WHERE video_url=?')
    .bind('https://x.com/i/web/status/345678').first<number>('id')
  const selectedCover = 'https://pbs.twimg.com/media/selected.png'
  await change({action:'edit-video', id:xId, thumbnail:'https://example.test/cover.png'}, 400)
  await change({action:'edit-video', id:xId, thumbnail:'https://pbs.twimg.com/media/missing.png'}, 400)
  await change({action:'edit-video', id:xId, thumbnail:selectedCover})
  await change({action:'refresh-video', id:xId})
  const readCover = () => proxy.env.DB.prepare('SELECT thumbnail FROM library_items WHERE id=?').bind(xId).first<string>('thumbnail')
  assert.equal(await readCover(), selectedCover)
  await change({action:'edit-video', id:xId, thumbnail:''})
  assert.equal(await readCover(), '')
  const coverRevision = await proxy.env.DB.prepare("SELECT id FROM activity WHERE entity_kind='video' AND entity_id=? ORDER BY id DESC LIMIT 1")
    .bind(String(xId)).first<number>('id')
  await change({action:'restore-history', id:coverRevision})
  assert.equal(await readCover(), selectedCover)
  const refreshX = { action: 'refresh-x-thumbnail', id: xId }
  const noPoster = { ...env, BROWSER: { quickAction: async () => Response.json({success:true,result:''}) } }
  await change(refreshX, 404, noPoster)
  assert.equal(await readCover(), selectedCover)
  const publicPoster = 'https://pbs.twimg.com/amplify_video_thumb/browser.png'
  const browser = { quickAction: async (action, options) => {
    assert.equal(action, 'content')
    assert.equal(options.url, 'https://platform.twitter.com/embed/Tweet.html?id=345678&dnt=true')
    assert.ok(options.rejectResourceTypes.includes('media'))
    assert.ok(!options.allowRequestPattern.some((pattern) => new RegExp(pattern).test('https://video.twimg.com/clip.mp4')))
    const html = '<img src="https://internal.example.test/private.jpg">' +
      '<video poster="' + publicPoster + '"></video>'
    return Response.json({success:true,result:html})
  } }
  await change({ ...refreshX, url: 'https://other.example.test/' }, 200, { ...env, BROWSER: browser })
  assert.equal(await readCover(), publicPoster)
  assert.equal(calls.some((url) => url.includes('internal.example.test')), false)
  const mp4 = 'https://video.twimg.com/test.mp4?keep=1'
  const source = 'https://www.dailymotion.com/video/xfixture'
  await change({ action: 'add-video', library: 1, url: mp4 }, 400)
  await change({ action: 'add-video', library: 1, url: 'https://video.twimg.com/expired.mp4', mp4_ready: true }, 400)
  const direct = await change({ action: 'add-video', library: 1, url: mp4, mp4_ready: true, source_url: source })
  const stored = await proxy.env.DB.prepare('SELECT video_url,source_url,thumbnail FROM library_items WHERE id=?').bind(direct.id).first()
  assert.deepEqual(stored, { video_url: mp4, source_url: source, thumbnail: 'https://s1.dmcdn.net/fixture.jpg' })
  const preview = await change({ action: 'add-video', library: 1, url: 'https://dai.ly/xpreview' })
  const card = await proxy.env.DB.prepare('SELECT video_url,title,description,thumbnail FROM library_items WHERE id=?').bind(preview.id).first()
  assert.deepEqual(card, {
    video_url: 'https://dai.ly/xpreview', title: 'Preview fixture',
    description: 'Public summary', thumbnail: 'https://s1.dmcdn.net/fixture.jpg',
  })
  const localized = 'https://www.bilibili.com/zh-Hant/video/BV1B7411m7LV/?p=2&vd_source=tracking'
  const canonicalBili = 'https://www.bilibili.com/video/BV1B7411m7LV/?p=2'
  const oldBili = await proxy.env.DB.prepare('INSERT INTO library_items(library_id,video_url,description) VALUES(1,?,?) RETURNING id')
    .bind(localized, 'My Bilibili note').first()
  await change({ action: 'refresh-video', id: oldBili.id })
  const updatedBili = await proxy.env.DB.prepare('SELECT video_url,description,thumbnail FROM library_items WHERE id=?')
    .bind(oldBili.id).first()
  assert.deepEqual(updatedBili, {
    video_url: canonicalBili, description: 'My Bilibili note', thumbnail: 'https://i2.hdslb.com/bfs/archive/fixture.jpg',
  })
  const newBili = await change({ action: 'add-video', library: 1, url: localized.replace('zh-Hant', 'zh-Hans') })
  assert.equal(newBili.id, oldBili.id)
  const ordinary = await change({ action: 'add-video', library: 1, url: 'https://example.test/article' })
  const publicPreview = await proxy.env.DB.prepare('SELECT video_url,title,description,thumbnail FROM library_items WHERE id=?')
    .bind(ordinary.id).first()
  assert.deepEqual(publicPreview, {
    video_url: 'https://example.test/article', title: 'General preview',
    description: 'Public article', thumbnail: 'https://example.test/cover.png',
  })
  const coverResponse = await worker.fetch(request('/api/thumbnail?id=' + ordinary.id, jwt), env)
  assert.equal(coverResponse.status, 200)
  assert.equal(coverResponse.headers.get('Content-Type'), 'image/png')
  assert.deepEqual(new Uint8Array(await coverResponse.arrayBuffer()), new Uint8Array([137, 80, 78, 71]))
  assert.equal((await worker.fetch(request('/api/thumbnail?id=' + ordinary.id, jwt, { method: 'POST' }), env)).status, 405)
  const fallback = await change({ action: 'add-video', library: 1, url: 'https://example.test/blocked' })
  assert.equal((await worker.fetch(request('/api/thumbnail?id=' + fallback.id, jwt), env)).status, 404)
  assert.equal(calls.some((url) => url.includes('secret.internal') || url.includes('127.0.0.1')), false)

  const reddit = 'https://packaged-media.redd.it/test.mp4?e=1800000000&s=fixture'
  const redditItem = await change({ action: 'add-video', library: 1, url: reddit, mp4_ready: true, source_url: 'https://example.test/article' })
  assert.deepEqual(await proxy.env.DB.prepare('SELECT video_url,source_url,thumbnail FROM library_items WHERE id=?').bind(redditItem.id).first(),
    { video_url: reddit, source_url: 'https://example.test/article', thumbnail: 'https://example.test/cover.png' })
  assert.ok(calls.includes(reddit))
  await change({ action: 'add-video', library: 1, url: 'https://packaged-media.redd.it/expired.mp4', mp4_ready: true }, 400)
  const shareUrl = 'https://www.reddit.com/r/comfyui/s/fixtureShare'
  const postUrl = 'https://www.reddit.com/r/comfyui/comments/a1b2/'
  const redditPost = await change({ action: 'add-video', library: 1, url: shareUrl })
  const repeatedPost = await change({ action: 'add-video', library: 1, url: postUrl + 'another_slug/?utm_source=share' })
  assert.equal(repeatedPost.id, redditPost.id)
  const readReddit = (id) => proxy.env.DB.prepare('SELECT video_url,title,author,thumbnail FROM library_items WHERE id=?').bind(id).first()
  assert.deepEqual(await readReddit(redditPost.id), {
    video_url: postUrl, title: 'Reddit post title', author: 'Fixture author', thumbnail: '',
  })
  await change({ action: 'edit-video', id: redditPost.id, thumbnail: 'https://example.test/cover.png' }, 400)
  await change({ action: 'edit-video', id: redditPost.id, thumbnail: 'https://i.redd.it/selected.png' })
  await change({ action: 'refresh-video', id: redditPost.id })
  assert.equal((await readReddit(redditPost.id)).thumbnail, 'https://i.redd.it/selected.png')
  const automatic = await change({ action: 'add-video', library: 1, url: 'https://www.reddit.com/r/comfyui/comments/c3d4/' })
  assert.equal((await readReddit(automatic.id)).thumbnail, 'https://i.redd.it/automatic.png')
  const blocked = await change({ action: 'add-video', library: 1, url: 'https://www.reddit.com/r/comfyui/s/foreign' })
  assert.equal((await readReddit(blocked.id)).video_url, 'https://www.reddit.com/r/comfyui/s/foreign')
  assert.equal(calls.some((url) => url.includes('outside.example.test')), false)
  const firstShowcase = await change({ action: 'add-video', library: 1, url: 'https://vimeo.com/showcase/first' })
  const secondShowcase = await change({ action: 'add-video', library: 1, url: 'https://vimeo.com/showcase/second' })
  assert.notEqual(firstShowcase.id, secondShowcase.id)
  const repeatShowcase = await change({ action: 'add-video', library: 1, url: 'https://vimeo.com/showcase/first' })
  assert.equal(repeatShowcase.id, firstShowcase.id)
  const count = calls.length
  await change({ action: 'add-video', library: 1, url: 'https://unknown.example.test/clip.mp4', mp4_ready: true }, 400)
  assert.equal(calls.length, count)
  const unavailable = await change({ action: 'add-video', library: 1, url: 'https://www.youtube.com/watch?v=Unavailable' })
  assert.ok(unavailable.id)
  const legacy = await proxy.env.DB.prepare(`INSERT INTO library_items(library_id,video_url,description,title,platform_title)
    VALUES(1,?,?,'更新你的瀏覽器','更新你的瀏覽器') RETURNING id`)
    .bind('https://www.facebook.com/share/r/abc123/', 'My own description').first()
  await change({ action: 'refresh-video', id: legacy.id })
  const refreshed = await proxy.env.DB.prepare("SELECT description,thumbnail,title FROM library_items WHERE id=?").bind(legacy.id).first()
  assert.equal(refreshed.title, 'Fixture')
  assert.equal(refreshed.description, 'My own description')
  await change({action:'edit-video', id:legacy.id, title:'My title'})
  await change({action:'refresh-video', id:legacy.id})
  assert.equal((await proxy.env.DB.prepare("SELECT title FROM library_items WHERE id=?").bind(legacy.id).first()).title, 'My title')
  assert.equal(refreshed.thumbnail, 'https://test.fbcdn.net/fixture.jpg')
  const unresolved = await change({ action: 'add-video', library: 1, url: 'https://www.threads.com/share/fixtureUnavailable' })
  const permalink = 'https://www.threads.com/@example/post/AnotherFixture'
  await change({ action: 'refresh-video', id: unresolved.id, url: 'https://x.com/other/status/345678' }, 400)
  await change({ action: 'refresh-video', id: unresolved.id, url: permalink })
  const repaired = await proxy.env.DB.prepare("SELECT video_url,description FROM library_items WHERE id=?").bind(unresolved.id).first()
  assert.equal(repaired.video_url, permalink)
  assert.equal(repaired.description, 'Public & metadata')
  for (const url of ['https://x.com.example.test/person/status/345678', 'https://www.facebook.com/l.php?u=https://example.test',
    'https://www.threads.com/@person']) {
    const count = calls.length
    const bookmark = await change({ action: 'add-video', library: 1, url })
    assert.ok(bookmark.id)
    assert.equal(calls.length, count + Number(new URL(url).hostname === 'x.com.example.test'))
  }
  for (const url of ['https://x.com@unrelated.example.test/a/status/1234', 'https://127.0.0.1/article',
    'https://site.internal/article', 'http://example.com/', 'file:///C:/temp/clip.mp4']) {
    await change({ action: 'add-video', library: 1, url }, 400)
  }
})
