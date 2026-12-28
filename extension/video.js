export const socialOrigins = {
  facebook: ['https://*.facebook.com/*'],
  x: ['https://*.x.com/*', 'https://*.twitter.com/*'],
  threads: ['https://*.threads.com/*', 'https://*.threads.net/*'],
}

export function sourceOf(value) {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.port || url.username || url.password) return null
    if (['www.youtube.com', 'm.youtube.com', 'youtube.com'].includes(url.hostname)) {
      const id = url.pathname === '/watch' ? url.searchParams.get('v') :
        url.pathname.match(/^\/(?:shorts|live)\/([a-zA-Z0-9_-]{11})\/?$/)?.[1]
      return id && /^[a-zA-Z0-9_-]{11}$/.test(id) ? { provider: 'youtube', id } : null
    }
    if (['vimeo.com', 'www.vimeo.com', 'player.vimeo.com'].includes(url.hostname)) {
      const match = url.pathname.match(/^\/(?:video\/|channels\/[^/]+\/|groups\/[^/]+\/videos\/)?(\d+)(?:\/[a-zA-Z0-9]+)?\/?$/)
      if (match) return { provider: 'vimeo', id: match[1] }
    }
    const path = url.pathname.replace(/\/$/, '')
    if (['x.com', 'www.x.com', 'mobile.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com'].includes(url.hostname)) {
      const id = path.match(/^\/(?:[a-zA-Z0-9_]{1,15}|i\/web)\/status\/(\d+)(?:\/video\/\d+)?$/)?.[1]
      if (id) return { provider: 'x', id, key: 'https://x.com/i/web/status/' + id }
    }
    if (['threads.com', 'www.threads.com', 'threads.net', 'www.threads.net'].includes(url.hostname)) {
      const match = path.match(/^\/@([a-zA-Z0-9_.]{1,30})\/post\/([a-zA-Z0-9_-]{1,40})$/)
      if (match) return { provider: 'threads', id: match[2], key: 'https://www.threads.com/@' + match[1].toLowerCase() + '/post/' + match[2] }
    }
    if (['facebook.com', 'www.facebook.com', 'm.facebook.com', 'web.facebook.com'].includes(url.hostname)) {
      const id = ['/watch', '/watch/live', '/video.php'].includes(path) ? url.searchParams.get('v') :
        path.match(/^\/(?:[^/]+\/)?videos\/(?:[^/]+\/)?(\d+)$/)?.[1]
      if (id && /^\d+$/.test(id)) return { provider: 'facebook', id, key: 'https://www.facebook.com/watch/?v=' + id }
      const reel = path.match(/^\/reels?\/(\d+)$/)?.[1]
      if (reel) return { provider: 'facebook', id: reel, key: 'https://www.facebook.com/reel/' + reel + '/' }
      const post = path.match(/^\/(?:[a-zA-Z0-9_.]+|groups\/[a-zA-Z0-9_.-]+)\/(?:posts|permalink)\/([a-zA-Z0-9]{1,120})$/)
      if (post) return { provider: 'facebook', id: post[1], key: 'https://www.facebook.com' + path + '/' }
    }
  } catch {
    return null
  }
  return null
}

export async function activeVideo() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  const source = sourceOf(tab?.url)
  return tab?.id && source ? { ...source, tab: tab.id, url: tab.url, title: (tab.title || '').slice(0, 200) } : null
}

export function sameVideo(a, b) {
  return a && b && a.tab === b.tab && a.provider === b.provider && a.id === b.id && a.key === b.key
}

export async function readCapture(source, needTime, seekSeconds = null) {
  if (!source) throw new Error('請切到影片或社群原貼文分頁，並確認已授予該平台權限。')
  if (!needTime) return { ...source, time_ms: null }
  const social = !!source.key
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId: source.tab },
    func: social ? socialVideoFrame : readVideoFrame,
    args: social ? [source.provider, source.id, source.url, seekSeconds] : [],
  })
  const main = frame?.result
  if (!main || main.url !== source.url) throw new Error('影片分頁已切換，請重新擷取。')
  let time = main.time_ms
  if (time == null && source.provider === 'vimeo') {
    const frames = await chrome.webNavigation.getAllFrames({ tabId: source.tab })
    const player = frames?.find((candidate) => {
      const url = new URL(candidate.url)
      return url.origin === 'https://player.vimeo.com' && url.pathname === `/video/${source.id}`
    })
    if (player) {
      const [embedded] = await chrome.scripting.executeScript({
        target: { tabId: source.tab, documentIds: [player.documentId] }, func: readVideoFrame,
      })
      time = embedded?.result?.time_ms ?? null
    }
  }
  if (main.outside) throw new Error('指定時間超出目前影片可跳轉的範圍。')
  if (time == null) throw new Error(social
    ? '找不到可辨識的播放器。請打開單一原貼文，把影片捲到畫面中並先按播放。'
    : '找不到可讀取的播放時間。請先播放影片，等廣告結束後再試。')
  return { ...source, title: main.title || source.title, time_ms: time }
}

// Chrome injects this function into the post without sharing extension state.
function socialVideoFrame(provider, id, expectedUrl, seekSeconds) {
  const result = { url: location.href, title: document.title.slice(0, 200), time_ms: null, outside: false }
  if (result.url !== expectedUrl) return result

  const visible = [...document.querySelectorAll('video')].filter((video) => {
    const bounds = video.getBoundingClientRect()
    const style = getComputedStyle(video)
    return video.readyState > 0 && Number.isFinite(video.currentTime) &&
      style.visibility === 'visible' && !video.closest('[hidden], [aria-hidden="true"]') &&
      bounds.width > 0 && bounds.height > 0 &&
      bounds.bottom > 0 && bounds.right > 0 && bounds.top < innerHeight && bounds.left < innerWidth
  })

  const matchesPost = (container, path) => [...container.querySelectorAll('a[href]')].some((link) => {
    const url = new URL(link.href, location.href)
    return link.closest('article') === container && url.origin === location.origin && path.test(url.pathname)
  })
  let candidates = visible
  if (provider === 'x') {
    const post = new RegExp('/status/' + id + '/?$')
    candidates = visible.filter((video) => {
      const article = video.closest('article')
      const quoted = video.closest('[role="link"]')
      return article && (!quoted || !article.contains(quoted)) && matchesPost(article, post)
    })
  } else if (provider === 'threads') {
    const post = new RegExp('/post/' + id + '/?$')
    candidates = visible.filter((video) => {
      const article = video.closest('article')
      return article ? matchesPost(article, post) : visible.length === 1
    })
  }

  if (candidates.length !== 1) return result
  const [video] = candidates
  if (seekSeconds != null) {
    const ranges = video.seekable
    const canSeek = [...Array(ranges.length).keys()].some((index) =>
      seekSeconds >= ranges.start(index) && seekSeconds <= ranges.end(index))
    if (!canSeek) {
      result.outside = true
      return result
    }
    video.currentTime = seekSeconds
  }
  result.time_ms = Math.round(video.currentTime * 1000)
  return result
}

function readVideoFrame() {
  const videos = [...document.querySelectorAll('video')].filter((video) => {
    const bounds = video.getBoundingClientRect()
    return video.readyState > 0 && bounds.width > 0 && bounds.height > 0
  })
  const activeShort = document.querySelector('ytd-reel-video-renderer[is-active] video')
  const video = activeShort || document.querySelector('#movie_player video.html5-main-video') ||
    videos.find((element) => !element.paused) || videos[0]
  const ad = location.hostname.endsWith('youtube.com') && document.querySelector('#movie_player.ad-showing')
  return {
    title: document.title.slice(0, 200),
    url: location.href,
    time_ms: !ad && video?.readyState > 0 && Number.isFinite(video.currentTime)
      ? Math.round(video.currentTime * 1000) : null,
  }
}

export function formatTime(ms) {
  const seconds = Math.floor(ms / 1000)
  const hours = Math.floor(seconds / 3600)
  const digits = [Math.floor(seconds / 60) % 60, seconds % 60].map((part) => String(part).padStart(2, '0')).join(':')
  return hours ? `${hours}:${digits}` : digits
}

export const draftKey = (tab) => `capture-${tab}`
