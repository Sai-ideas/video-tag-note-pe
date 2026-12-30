export function bilibiliId(url) {
  if (!['www.bilibili.com', 'bilibili.com', 'm.bilibili.com'].includes(url.hostname)) return null
  return url.pathname.match(/^\/(?:zh-(?:Hant|Hans)\/)?video\/(BV[a-zA-Z0-9]{10}|av\d+)\/?$/)?.[1] ?? null
}

export function socialPreview(value, start = null) {
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null

  if (url.hostname === 'www.facebook.com') {
    const video = url.pathname === '/watch/' && /^\d+$/.test(url.searchParams.get('v') || '')
    const reel = /^\/reel\/\d+\/$/.test(url.pathname)
    const post = /^\/(?:[a-zA-Z0-9_.]+|groups\/[a-zA-Z0-9_.-]+)\/(?:posts|permalink)\/[a-zA-Z0-9]{1,120}\/$/.test(url.pathname)
    if (!video && !reel && !post) return null
    const embed = new URL(post ? '/plugins/post.php' : '/plugins/video.php', url.origin)
    const permalink = video ? 'https://www.facebook.com/video.php?v=' + url.searchParams.get('v') : url.href
    embed.search = new URLSearchParams({ href: permalink, show_text: 'false', width: '560' })
    const postUrl = new URL('/plugins/post.php', url.origin)
    postUrl.search = new URLSearchParams({ href: url.href, width: '560' })
    return { url: embed.href, post, automatic: !post, alternate: !post ? postUrl.href : '' }
  }

  if (url.hostname === 'x.com' && /^\/i\/web\/status\/\d+$/.test(url.pathname)) {
    const embed = new URL('https://platform.twitter.com/embed/Tweet.html')
    embed.search = new URLSearchParams({ id: url.pathname.split('/').at(-1), dnt: 'true', theme: 'dark' })
    return { url: embed.href, post: true, automatic: true }
  }

  if (url.hostname === 'www.threads.com' && /^\/@[a-zA-Z0-9_.]{1,30}\/post\/[a-zA-Z0-9_-]{1,40}$/.test(url.pathname)) {
    return { url: url.href + '/embed', post: true }
  }
  const id = bilibiliId(url)
  if (id) {
    const embed = new URL('https://player.bilibili.com/player.html')
    embed.searchParams.set(id.startsWith('av') ? 'aid' : 'bvid', id.startsWith('av') ? id.slice(2) : id)
    const part = url.searchParams.get('p')
    if (part && /^[1-9]\d{0,4}$/.test(part)) embed.searchParams.set('p', part)
    if (start != null) embed.searchParams.set('t', String(Math.floor(start / 1000)))
    embed.searchParams.set('autoplay', '0')
    return { url: embed.href, automatic: true }
  }
  return null
}

export function loadSocialPreview(host, preview, provider, onError) {
  const frame = document.createElement('iframe')
  frame.title = provider + ' 站內播放'
  frame.referrerPolicy = 'no-referrer'
  frame.allow = 'fullscreen; encrypted-media; picture-in-picture'
  frame.allowFullscreen = true
  frame.addEventListener('error', onError, { once: true })
  frame.src = preview.url
  host.classList.toggle('social-post', Boolean(preview.post))
  host.replaceChildren(frame)
  host.hidden = false
}
