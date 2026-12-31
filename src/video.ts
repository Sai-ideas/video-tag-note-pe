export function canonicalVideo(value: string): string | null {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.port || url.username || url.password) return null
    if (['www.youtube.com', 'youtube.com', 'm.youtube.com'].includes(url.hostname)) {
      const id = url.pathname === '/watch' ? url.searchParams.get('v') :
        url.pathname.match(/^\/(?:shorts|live|embed)\/([a-zA-Z0-9_-]{11})\/?$/)?.[1]
      if (id && /^[a-zA-Z0-9_-]{11}$/.test(id)) return `https://www.youtube.com/watch?v=${id}`
    }
    if (url.hostname === 'youtu.be') {
      const id = url.pathname.match(/^\/([a-zA-Z0-9_-]{11})\/?$/)?.[1]
      if (id) return `https://www.youtube.com/watch?v=${id}`
    }
    if (['vimeo.com', 'www.vimeo.com', 'player.vimeo.com'].includes(url.hostname)) {
      const match = url.pathname.match(/^\/(?:video\/|channels\/[^/]+\/|groups\/[^/]+\/videos\/)?(\d+)(?:\/([a-zA-Z0-9]+))?\/?$/)
      if (match) {
        const hash = match[2] || url.searchParams.get('h')
        const suffix = hash && /^[a-zA-Z0-9]+$/.test(hash) ? `/${hash}` : ''
        return `https://vimeo.com/${match[1]}${suffix}`
      }
    }
    if (['www.bilibili.com', 'bilibili.com', 'm.bilibili.com'].includes(url.hostname)) {
      const id = url.pathname.match(/^\/(?:zh-(?:Hant|Hans)\/)?video\/(BV[a-zA-Z0-9]{10}|av\d+)\/?$/)?.[1]
      const part = url.searchParams.get('p')
      if (id) return 'https://www.bilibili.com/video/' + id + '/' + (/^[1-9]\d{0,4}$/.test(part || '') && part !== '1' ? '?p=' + part : '')
    }
    if (url.hostname === 'b23.tv' && /^\/[a-zA-Z0-9]{1,40}\/?$/.test(url.pathname)) {
      return 'https://b23.tv' + url.pathname.replace(/\/$/, '')
    }
    return redditLink(url)?.canonical ?? canonicalSocialVideo(url)
  } catch {
    return null
  }
}

function canonicalSocialVideo(url: URL): string | null {
  const path = url.pathname.replace(/\/$/, '')
  if (['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com', 'mobile.x.com'].includes(url.hostname)) {
    const post = path.match(/^\/(?:[a-zA-Z0-9_]{1,15}|i\/web)\/status\/(\d+)(?:\/video\/\d+)?$/)
    return post ? `https://x.com/i/web/status/${post[1]}` : null
  }
  if (['threads.com', 'www.threads.com', 'threads.net', 'www.threads.net'].includes(url.hostname)) {
    if (/^\/share\/[a-zA-Z0-9_-]{1,80}$/.test(path)) return 'https://www.threads.com' + path
    const post = path.match(/^\/@([a-zA-Z0-9_.]{1,30})\/post\/([a-zA-Z0-9_-]{1,40})(?:\/embed)?$/)
    return post ? `https://www.threads.com/@${post[1].toLowerCase()}/post/${post[2]}` : null
  }
  if (url.hostname === 'fb.watch') {
    return /^\/[a-zA-Z0-9_-]{1,80}$/.test(path) ? `https://fb.watch${path}/` : null
  }
  if (!['facebook.com', 'www.facebook.com', 'm.facebook.com', 'web.facebook.com'].includes(url.hostname)) return null
  if (path === '/watch' || path === '/watch/live' || path === '/video.php') {
    const id = url.searchParams.get('v')
    return id && /^\d+$/.test(id) ? `https://www.facebook.com/watch/?v=${id}` : null
  }
  const video = path.match(/^\/(?:[^/]+\/)?videos\/(?:[^/]+\/)?(\d+)$/)
  if (video) return `https://www.facebook.com/watch/?v=${video[1]}`
  const reel = path.match(/^\/reels?\/(\d+)$/)
  if (reel) return `https://www.facebook.com/reel/${reel[1]}/`
  const share = path.match(/^\/share\/(v|r|p)\/([a-zA-Z0-9_-]{1,80})$/)
  if (share) return `https://www.facebook.com/share/${share[1]}/${share[2]}/`
  const post = path.match(/^\/(?:[a-zA-Z0-9_.]+|groups\/[a-zA-Z0-9_.-]+)\/(posts|permalink)\/([a-zA-Z0-9]{1,120})$/)
  return post ? `https://www.facebook.com${path}/` : null
}

export function redditLink(url: URL) {
  if (url.protocol !== 'https:' || url.port || url.username || url.password ||
    !['reddit.com', 'www.reddit.com', 'old.reddit.com', 'sh.reddit.com'].includes(url.hostname)) return null
  const post = url.pathname.match(/^\/r\/([a-z0-9_]{2,21})\/comments\/([a-z0-9]+)(?:\/[a-z0-9_%~-]+)?\/?$/i)
  if (post) {
    return { kind: 'post', canonical: 'https://www.reddit.com/r/' + post[1].toLowerCase() + '/comments/' + post[2].toLowerCase() + '/' }
  }
  const share = url.pathname.match(/^\/r\/([a-z0-9_]{2,21})\/s\/([a-zA-Z0-9]{1,80})\/?$/)
  return share ? { kind: 'share', canonical: 'https://www.reddit.com/r/' + share[1].toLowerCase() + '/s/' + share[2] } : null
}

export function publicLink(value: string, maxLength = 1000) {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.port || url.username || url.password || url.href.length > maxLength) return null
    const domain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/i
    if (!domain.test(url.hostname) || /\.(localhost|local|internal|home|lan|onion)$/i.test(url.hostname)) return null
    return url
  } catch { return null }
}

export function isMp4(url: URL) {
  return /\.mp4$/i.test(url.pathname)
}

export const mp4Hosts = ['video.twimg.com', 'upload.wikimedia.org', 'packaged-media.redd.it']

export function videoKey(video: string) {
  const vimeo = video.match(/^(https:\/\/vimeo\.com\/\d+)(?:\/[a-zA-Z0-9]+)?$/)
  return vimeo?.[1] ?? video
}
