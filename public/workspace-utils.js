import { bilibiliId } from './social-preview.js'

export const $ = (selector, root = document) => root.querySelector(selector)
export const esc = (value = '') => String(value ?? '').replace(/[&<>"']/g, (character) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character])

export function videoInfo(value) {
  const url = new URL(value)
  if (url.hostname === 'www.youtube.com' && url.pathname === '/watch' && /^[a-zA-Z0-9_-]{11}$/.test(url.searchParams.get('v') || '')) {
    const id = url.searchParams.get('v')
    return { provider: 'YouTube', id, embeddable: true, thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg` }
  }
  if (url.hostname === 'vimeo.com' && /^\/\d+(?:\/[a-zA-Z0-9]+)?$/.test(url.pathname)) {
    const [, id, hash] = url.pathname.split('/')
    return { provider: 'Vimeo', id, hash, embeddable: true, thumbnail: '' }
  }
  if (/\.mp4$/i.test(url.pathname)) {
    return { provider: 'MP4', id: url.pathname.split('/').at(-1), embeddable: true, thumbnail: '' }
  }
  const bili = bilibiliId(url)
  if (bili) return { provider: 'Bilibili', id: bili, startsAt: true, thumbnail: '' }
  if (['reddit.com', 'www.reddit.com', 'old.reddit.com', 'sh.reddit.com'].includes(url.hostname)) {
    const match = url.pathname.match(/^\/r\/([a-z0-9_]{2,21})\/(comments|s)\/([a-z0-9]+)(?:\/[a-z0-9_%~-]+)?\/?$/i)
    if (match) {
      return { provider: 'Reddit', subreddit: match[1], id: match[3], webpage: true,
        redditPost: match[2].toLowerCase() === 'comments', thumbnail: '' }
    }
  }
  const networks = { 'www.facebook.com': 'Facebook', 'fb.watch': 'Facebook', 'x.com': 'X', 'www.threads.com': 'Threads' }
  if (!Object.hasOwn(networks, url.hostname)) {
    const provider = ['www.dailymotion.com', 'dailymotion.com', 'dai.ly'].includes(url.hostname) ? 'Dailymotion' : url.hostname
    return { provider, id: url.pathname.split('/').filter(Boolean).at(-1), webpage: true, thumbnail: '' }
  }
  const provider = networks[url.hostname] || url.hostname
  const id = url.searchParams.get('v') || url.pathname.split('/').filter(Boolean).at(-1)
  return { provider, id, embeddable: false, thumbnail: '' }
}

export function supportsMarkers(source) {
  return Boolean(source.embeddable || source.startsAt)
}

export function thumbnailSrc(item, source = videoInfo(item.video_url)) {
  if (!item.thumbnail) return source.thumbnail
  if (['YouTube', 'Vimeo'].includes(source.provider)) return item.thumbnail
  // A different image URL should bypass a prior cover's short browser cache.
  let version = 0
  for (const character of item.thumbnail) version = (Math.imul(version, 31) + character.codePointAt(0)) | 0
  return '/api/thumbnail?' + new URLSearchParams({ id: item.id, v: version.toString(36) })
}

export function label(item) {
  const source = videoInfo(item.video_url)
  return item.title || item.platform_title || (source.id ? `${source.provider} · ${source.id}` : source.provider)
}

export function formatTime(milliseconds) {
  const seconds = Math.floor(milliseconds / 1000)
  const hours = Math.floor(seconds / 3600)
  const tail = [Math.floor(seconds / 60) % 60, seconds % 60]
    .map((value) => String(value).padStart(2, '0')).join(':')
  return hours ? `${hours}:${tail}` : tail
}

export function parseTime(input) {
  const value = String(input).trim()
  if (!/^\d+(?::[0-5]\d){0,2}(?:\.\d{1,3})?$/.test(value)) {
    throw new Error('時間請輸入秒數，或 mm:ss、hh:mm:ss。')
  }
  const seconds = value.split(':').reduce((total, field) => total * 60 + Number(field), 0)
  const milliseconds = Math.round(seconds * 1000)
  if (!Number.isSafeInteger(milliseconds)) throw new Error('時間超出可儲存範圍。')
  return milliseconds
}

export function timestamp(ms) {
  return ms % 1000 ? `${formatTime(ms)}.${String(ms % 1000).padStart(3, '0')}` : formatTime(ms)
}

export function originalAt(item, start) {
  const url = new URL(item.video_url)
  const seconds = Math.floor(start / 1000)
  if (url.hostname === 'www.youtube.com') url.searchParams.set('t', `${seconds}s`)
  else if (url.hostname === 'vimeo.com' || /\.mp4$/i.test(url.pathname)) url.hash = `t=${seconds}s`
  else if (bilibiliId(url)) url.searchParams.set('t', String(seconds))
  return url.href
}

const dateFormatter = new Intl.DateTimeFormat('zh-TW', { dateStyle: 'medium', timeStyle: 'short' })
export const formatDate = (value) => dateFormatter.format(new Date(value))

export async function api(body, path = '/api/workspace') {
  const response = await fetch(path, {
    redirect: 'manual',
    ...(body && {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  })
  if (response.type === 'opaqueredirect' || response.status === 401) {
    throw new Error('登入已過期。請重新整理頁面並登入。')
  }
  const result = await response.json().catch(() => null)
  if (!response.ok || !result) throw new Error(result?.error || '暫時無法連線，請稍後再試。')
  return result
}
