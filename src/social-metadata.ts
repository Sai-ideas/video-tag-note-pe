import { canonicalVideo, isMp4, mp4Hosts, publicLink, redditLink } from './video.ts'

const empty = { invalid: false, title: '', author: '', description: '', thumbnail: '' }

function platform(url: URL) {
  if (['facebook.com', 'www.facebook.com', 'm.facebook.com', 'web.facebook.com', 'fb.watch'].includes(url.hostname)) return 'facebook'
  if (['www.threads.com', 'threads.com', 'www.threads.net', 'threads.net'].includes(url.hostname)) return 'threads'
  if (['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com', 'mobile.x.com', 'mobile.twitter.com'].includes(url.hostname)) return 'x'
  if (url.hostname === 'www.bilibili.com' || url.hostname === 'b23.tv') return 'bilibili'
  if (redditLink(url)) return 'reddit'
  return ''
}

function shortLink(url: URL) {
  return ['fb.watch', 'b23.tv'].includes(url.hostname) || url.pathname.startsWith('/share/') || redditLink(url)?.kind === 'share'
}

export function acceptsPermalink(original: string, value: string) {
  const source = new URL(original)
  const target = new URL(value)
  return !!platform(source) && platform(source) === platform(target) && shortLink(source) && !shortLink(target)
}

function previewRequest(url: string, accept: string, signal: AbortSignal) {
  return fetch(url, {
    redirect: 'manual', signal, headers: {
      Accept: accept,
      'User-Agent': 'VideoTagNote-PE/0.1 (+https://github.com/Sai-ideas/video-tag-note-pe)',
    },
  })
}

async function fetchPublicPreview(url: URL, accept: string, signal: AbortSignal, provider = '') {
  for (let hop = 0; hop <= 3; hop++) {
    const response = await previewRequest(url.href, accept, signal)
    if (response.status < 300 || response.status >= 400) return { response, url }
    await response.body?.cancel()
    const location = response.headers.get('Location')
    const target = location && publicLink(new URL(location, url).href, 4000)
    if (!target || (provider && platform(target) !== provider)) break
    if (provider === 'facebook' && /^\/(?:unsupportedbrowser|login(?:\.php)?)(?:\/|$)/i.test(target.pathname)) break
    url = target
  }
  return null
}

export async function previewImage(value: string) {
  const url = publicLink(value, 4000)
  if (!url) return null
  try {
    const result = await fetchPublicPreview(url, 'image/avif,image/webp,image/png,image/jpeg,image/gif', AbortSignal.timeout(4000))
    if (!result) return null
    const { response } = result
    const type = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() || ''
    const limit = 4 * 1024 * 1024
    if (!response.ok || !/^image\/(?:avif|webp|png|jpeg|gif|x-icon|vnd\.microsoft\.icon)$/.test(type) ||
      Number(response.headers.get('Content-Length')) > limit) {
      await response.body?.cancel()
      return null
    }
    const reader = response.body?.getReader()
    if (!reader) return null
    const parts: Uint8Array[] = []
    let size = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > limit) return null
        parts.push(value)
      }
    } finally { await reader.cancel().catch(() => {}) }
    if (!size) return null
    const body = new Uint8Array(size)
    let offset = 0
    for (const part of parts) {
      body.set(part, offset)
      offset += part.byteLength
    }
    return new Response(body, { headers: {
      'Content-Type': type,
      'Cache-Control': 'private, max-age=300',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cross-Origin-Resource-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
    } })
  } catch { return null }
}

export async function resolveVideo(video: string) {
  // Normalize localized Bilibili URLs already saved as ordinary bookmarks.
  const canonical = canonicalVideo(video)
  if (canonical && new URL(canonical).hostname === 'www.bilibili.com') return canonical
  let url = new URL(video)
  const reddit = redditLink(url)
  if (reddit?.kind === 'post') return reddit.canonical
  if (reddit) url = new URL(reddit.canonical)
  const source = platform(url)
  if (!source || !shortLink(url)) return video
  const signal = AbortSignal.timeout(3500)
  for (let hop = 0; hop < 3; hop++) {
    try {
      const response = await previewRequest(url.href, 'text/html', signal)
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

// Platforms may restrict which CDNs supply previews. Generic sites use the public image proxy.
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
    if (!value) return ''
    const page = new URL(video)
    const url = publicLink(new URL(value, page).href, 4000)
    if (!url) return ''
    const provider = platform(page)
    const meta = provider === 'facebook' || provider === 'threads'
    const allowed = meta && (url.hostname.endsWith('.fbcdn.net') || url.hostname.endsWith('.cdninstagram.com'))
    const pageCover = (pageImages[page.hostname] || []).some((host) =>
      host.startsWith('.') ? url.hostname.endsWith(host) : url.hostname === host)
    if (provider === 'reddit') {
      return ['preview.redd.it', 'i.redd.it', 'external-preview.redd.it'].includes(url.hostname) ? url.href : ''
    }
    if (!provider && !Object.hasOwn(pageImages, page.hostname)) return url.href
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
    const source = publicLink(video)
    if (!source) return empty
    const result = await fetchPublicPreview(source, 'text/html', signal, platform(source))
    if (!result) return empty
    const html = await readHead(result.response)
    const tags = new Map<string, string[]>()
    for (const meta of html.matchAll(/<meta\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi)) {
      const attrs = new Map([...meta[0].matchAll(/\s(property|name|content)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi)]
        .map((attr) => [attr[1].toLowerCase(), decode(attr[2] ?? attr[3] ?? attr[4])]))
      const name = (attrs.get('property') || attrs.get('name'))?.toLowerCase()
      const value = attrs.get('content')
      if (name && value) {
        const values = tags.get(name) ?? []
        values.push(value)
        tags.set(name, values)
      }
    }
    const first = (...names: string[]) => names.map((name) => tags.get(name)?.[0]).find(Boolean) || ''
    const title = first('og:title', 'twitter:title') || decode(html.match(/<title\b[^>]*>([^<]*)<\/title>/i)?.[1] || '')
    const images = ['og:image:secure_url', 'og:image', 'og:image:url', 'twitter:image', 'twitter:image:src']
      .flatMap((name) => tags.get(name) ?? [])
    const thumbnail = images.map((image) => socialThumbnail(image, result.url.href)).find(Boolean) || ''
    return {
      ...empty,
      title: /^(facebook|threads|x|twitter|reddit|log in|login|unsupported browser|update your browser|更新你的瀏覽器)$/i.test(title) ? '' : title.slice(0, 200),
      description: first('og:description', 'twitter:description', 'description').slice(0, 4000),
      thumbnail,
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

async function redditPost(video: string, signal: AbortSignal) {
  const endpoint = new URL('https://www.reddit.com/oembed')
  endpoint.searchParams.set('url', video)
  try {
    const response = await previewRequest(endpoint.href, 'application/json', signal)
    if (!response.ok || !response.headers.get('Content-Type')?.includes('application/json')) {
      await response.body?.cancel()
      return empty
    }
    const data = await response.json<{ title?: unknown; author_name?: unknown; description?: unknown; thumbnail_url?: unknown }>()
    return {
      ...empty,
      title: typeof data.title === 'string' ? data.title.trim().slice(0, 200) : '',
      author: typeof data.author_name === 'string' ? data.author_name.trim().slice(0, 200) : '',
      description: typeof data.description === 'string' ? data.description.trim().slice(0, 4000) : '',
      thumbnail: typeof data.thumbnail_url === 'string' ? socialThumbnail(data.thumbnail_url, video) : '',
    }
  } catch { return empty }
}

export async function socialMetadata(video: string) {
  const url = new URL(video)
  const provider = platform(url)
  if (!provider || canonicalVideo(video) !== video) return empty
  const signal = AbortSignal.timeout(3500)
  if (provider === 'reddit') {
    if (redditLink(url)?.kind !== 'post') return empty
    const [post, graph] = await Promise.all([redditPost(video, signal), openGraph(video, signal)])
    return {
      ...post,
      title: post.title || graph.title,
      description: post.description || graph.description,
      thumbnail: post.thumbnail || graph.thumbnail,
    }
  }
  if (provider !== 'x') return openGraph(video, signal)
  const [post, graph] = await Promise.all([xPost(video, signal), openGraph(video, signal)])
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
    if (isMp4(url)) return empty
    if (platform(url)) return socialMetadata(video)
    return openGraph(video, AbortSignal.timeout(3500))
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
