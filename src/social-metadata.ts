import { canonicalVideo, isMp4, mp4Hosts } from './video.ts'

const empty = { invalid: false, title: '', author: '', description: '', thumbnail: '' }

function platform(url: URL) {
  if (url.hostname === 'www.facebook.com' || url.hostname === 'fb.watch') return 'facebook'
  if (url.hostname === 'www.threads.com') return 'threads'
  if (url.hostname === 'x.com') return 'x'
  if (url.hostname === 'www.bilibili.com' || url.hostname === 'b23.tv') return 'bilibili'
  return ''
}

function shortLink(url: URL) {
  return ['fb.watch', 'b23.tv'].includes(url.hostname) || url.pathname.startsWith('/share/')
}

export function acceptsPermalink(original: string, value: string) {
  const source = new URL(original)
  const target = new URL(value)
  return !!platform(source) && platform(source) === platform(target) && shortLink(source) && !shortLink(target)
}

async function publicPage(url: string, signal: AbortSignal) {
  return fetch(url, { redirect: 'manual', signal, headers: { Accept: 'text/html' } })
}

export async function resolveVideo(video: string) {
  // Normalize localized Bilibili URLs already saved as ordinary bookmarks.
  const canonical = canonicalVideo(video)
  if (canonical && new URL(canonical).hostname === 'www.bilibili.com') return canonical
  let url = new URL(video)
  const source = platform(url)
  if (!source || !shortLink(url)) return video
  const signal = AbortSignal.timeout(3500)
  for (let hop = 0; hop < 3; hop++) {
    try {
      const response = await publicPage(url.href, signal)
      await response.body?.cancel()
      const location = response.headers.get('Location')
      if (response.status < 300 || response.status >= 400 || !location) break
      const canonical = canonicalVideo(new URL(location, url).href)
      if (!canonical) break
      url = new URL(canonical)
      if (platform(url) !== source) break
      if (!shortLink(url)) return canonical
    } catch { break }
  }
  return video
}

function decode(value: string) {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', hellip: '…' }
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    if (!entity.startsWith('#')) return named[entity] ?? match
    const hex = entity[1].toLowerCase() === 'x'
    const code = parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10)
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : ''
  }).trim()
}

// Fetch metadata only from explicitly supported public publishers and platforms.
const pageImages: Record<string, string[]> = {
  'www.bilibili.com': ['.hdslb.com', '.bilivideo.com'],
  'www.dailymotion.com': ['.dmcdn.net', '.dailymotion.com'],
  'dailymotion.com': ['.dmcdn.net', '.dailymotion.com'],
  'dai.ly': ['.dmcdn.net', '.dailymotion.com'],
  'github.com': ['.githubusercontent.com', '.githubassets.com'],
  'en.wikipedia.org': ['upload.wikimedia.org'],
  'zh.wikipedia.org': ['upload.wikimedia.org'],
}

export async function availableMp4(url: URL) {
  if (!mp4Hosts.includes(url.hostname)) return false
  try {
    const response = await fetch(url.href, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(4000) })
    return response.ok && response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() === 'video/mp4'
  } catch { return false }
}

export function socialThumbnail(value: string, video: string) {
  try {
    const page = new URL(video)
    const url = new URL(value, page)
    const provider = platform(page)
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.href.length > 4000) return ''
    const meta = provider === 'facebook' || provider === 'threads'
    const allowed = meta && (url.hostname.endsWith('.fbcdn.net') || url.hostname.endsWith('.cdninstagram.com'))
    const pageCover = (pageImages[page.hostname] || []).some((host) =>
      host.startsWith('.') ? url.hostname.endsWith(host) : url.hostname === host)
    return allowed || pageCover || (provider === 'x' && url.hostname === 'pbs.twimg.com') ? url.href : ''
  } catch { return '' }
}

async function readHead(response: Response) {
  if (!response.ok || !response.headers.get('Content-Type')?.includes('text/html')) {
    await response.body?.cancel()
    return ''
  }
  const reader = response.body?.getReader()
  if (!reader) return ''
  const decoder = new TextDecoder()
  let html = ''
  let bytes = 0
  try {
    while (bytes < 196608 && !/<\/head\s*>/i.test(html)) {
      const { value, done } = await reader.read()
      if (done) break
      const chunk = value.subarray(0, 196608 - bytes)
      bytes += chunk.length
      html += decoder.decode(chunk, { stream: true })
    }
  } finally { await reader.cancel().catch(() => {}) }
  return html.split(/<\/head\s*>/i, 1)[0].slice(0, 196608)
}

async function openGraph(video: string, signal: AbortSignal) {
  try {
    const html = await readHead(await publicPage(video, signal))
    const tags = new Map<string, string>()
    for (const meta of html.matchAll(/<meta\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi)) {
      const attrs = new Map([...meta[0].matchAll(/\b(property|name|content)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)]
        .map((attr) => [attr[1].toLowerCase(), decode(attr[2] ?? attr[3])]))
      const name = attrs.get('property') || attrs.get('name')
      const value = attrs.get('content')
      if (name && value && !tags.has(name)) tags.set(name, value)
    }
    const title = tags.get('og:title') || tags.get('twitter:title') || decode(html.match(/<title\b[^>]*>([^<]*)<\/title>/i)?.[1] || '')
    return {
      ...empty,
      title: /^(facebook|threads|x|twitter|log in|login)$/i.test(title) ? '' : title.slice(0, 200),
      description: (tags.get('og:description') || tags.get('twitter:description') || tags.get('description') || '').slice(0, 4000),
      thumbnail: socialThumbnail(tags.get('og:image') || tags.get('twitter:image') || '', video),
    }
  } catch { return empty }
}

async function xPost(video: string, signal: AbortSignal) {
  const id = new URL(video).pathname.split('/').at(-1)
  const endpoint = new URL('https://publish.x.com/oembed')
  endpoint.search = new URLSearchParams({ url: 'https://x.com/i/status/' + id, omit_script: 'true', dnt: 'true' }).toString()
  try {
    const response = await fetch(endpoint, { redirect: 'error', signal })
    if (!response.ok) { await response.body?.cancel(); return empty }
    const data = await response.json<{ url?: string; title?: string; author_name?: string; html?: string; thumbnail_url?: string }>()
    if (!data.url || canonicalVideo(data.url) !== video) return empty
    const paragraph = data.html?.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i)?.[1] || ''
    const description = decode(paragraph.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '')).slice(0, 4000)
    const author = typeof data.author_name === 'string' ? data.author_name.trim().slice(0, 200) : ''
    return { ...empty, author, description, title: description.split('\n')[0].slice(0, 200),
      thumbnail: socialThumbnail(data.thumbnail_url || '', video) }
  } catch { return empty }
}

export async function socialMetadata(video: string) {
  const url = new URL(video)
  const provider = platform(url)
  if (!provider || shortLink(url) || canonicalVideo(video) !== video) return empty
  const signal = AbortSignal.timeout(3500)
  if (provider !== 'x') return openGraph(video, signal)
  const post = await xPost(video, signal)
  if (post.thumbnail) return post
  const graph = await openGraph(video, signal)
  return { ...post, title: post.title || graph.title, description: post.description || graph.description, thumbnail: graph.thumbnail }
}

async function dailymotionMetadata(video: string) {
  const url = new URL(video)
  const id = url.pathname.match(/^\/(?:video\/)?(x[a-zA-Z0-9]{2,32})\/?$/)?.[1]
  const signal = AbortSignal.timeout(3500)
  if (id) {
    const api = new URL('https://api.dailymotion.com/video/' + id)
    api.searchParams.set('fields', 'title,description,thumbnail_url')
    try {
      const response = await fetch(api, { redirect: 'manual', signal })
      if (response.ok && response.headers.get('Content-Type')?.includes('application/json')) {
        const data = await response.json<{ title?: unknown; description?: unknown; thumbnail_url?: unknown }>()
        const title = typeof data.title === 'string' ? data.title.trim().slice(0, 200) : ''
        const description = typeof data.description === 'string' ? decode(data.description.replace(/<[^>]*>/g, ' ')).slice(0, 4000) : ''
        const thumbnail = typeof data.thumbnail_url === 'string' ? socialThumbnail(data.thumbnail_url, video) : ''
        if (title || description || thumbnail) return { ...empty, title, description, thumbnail }
      } else await response.body?.cancel()
    } catch { /* A public page preview may still be available. */ }
  }
  if (url.hostname === 'dai.ly' && !id) return empty
  const page = url.hostname === 'dai.ly' ? `https://www.dailymotion.com/video/${id}` : video
  return openGraph(page, AbortSignal.timeout(3500))
}

export async function metadata(video: string) {
  const url = new URL(video)
  const youtube = url.hostname === 'www.youtube.com'
  if (canonicalVideo(video) !== video || (!youtube && url.hostname !== 'vimeo.com')) {
    if (['www.dailymotion.com', 'dailymotion.com', 'dai.ly'].includes(url.hostname) && !isMp4(url)) return dailymotionMetadata(video)
    if (Object.hasOwn(pageImages, url.hostname) && !isMp4(url)) return openGraph(video, AbortSignal.timeout(3500))
    return socialMetadata(video)
  }
  const endpoint = new URL(youtube ? 'https://www.youtube.com/oembed' : 'https://vimeo.com/api/oembed.json')
  endpoint.searchParams.set('url', video)
  const fallback = youtube ? `https://i.ytimg.com/vi/${url.searchParams.get('v')}/hqdefault.jpg` : ''
  try {
    const response = await fetch(endpoint, { redirect: 'error', signal: AbortSignal.timeout(3500) })
    if (response.ok) {
      const data = await response.json<{ title?: unknown; author_name?: unknown; thumbnail_url?: unknown; description?: unknown }>()
      const thumbnail = typeof data.thumbnail_url === 'string' ? new URL(data.thumbnail_url) : null
      const allowed = thumbnail?.protocol === 'https:' &&
        ['i.ytimg.com', 'i.vimeocdn.com'].includes(thumbnail.hostname)
      return {
        invalid: false,
        description: typeof data.description === 'string' ? data.description.trim().slice(0, 4000) : '',
        title: typeof data.title === 'string' ? data.title.slice(0, 200) : '',
        author: typeof data.author_name === 'string' ? data.author_name.slice(0, 200) : '',
        thumbnail: allowed ? thumbnail.href : fallback,
      }
    }
    if (response.status === 404 || response.status === 400) return { invalid: true, title: '', author: '', description: '', thumbnail: fallback }
  } catch {
    // A provider may disallow previews. The link can still be saved.
  }
  return { invalid: false, title: '', author: '', description: '', thumbnail: fallback }
}
