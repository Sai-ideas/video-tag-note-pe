import { thumbnailSrc } from './workspace-utils.js'

const mediaHosts = ['video.twimg.com', 'upload.wikimedia.org', 'packaged-media.redd.it']

export async function probeMp4(value) {
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.port || url.username || url.password || !mediaHosts.includes(url.hostname)) {
    throw new Error('目前只接受支援來源的公開 HTTPS MP4。')
  }
  const video = document.createElement('video')
  video.muted = true
  video.preload = 'auto'
  try {
    await mediaReady(video, url.href, 'loadeddata')
    if (!video.videoWidth || !Number.isFinite(video.duration) || video.duration <= 0) {
      throw new Error('這個網址沒有可播放的影片軌，因此未收錄。')
    }
  } finally { releaseVideo(video) }
}

function mediaReady(video, url, event, signal) {
  return new Promise((resolve, reject) => {
    const listeners = new AbortController()
    const timer = setTimeout(() => finish(new Error('讀取 MP4 逾時，請檢查原連結。')), 10000)
    function finish(error) {
      clearTimeout(timer)
      listeners.abort()
      if (error) reject(error)
      else resolve()
    }
    const options = { once: true, signal: listeners.signal }
    video.addEventListener(event, () => finish(), options)
    video.addEventListener('error', () => finish(new Error('無法在站內播放這個 MP4。來源可能限制網頁載入，或瀏覽器無法解碼。')), options)
    signal?.addEventListener('abort', () => finish(new Error('已關閉播放器。')), options)
    video.src = url
  })
}

function releaseVideo(video) {
  video.pause()
  video.removeAttribute('src')
  video.load()
  video.remove()
}

export function mountMp4(host, item, onError, onEnded) {
  const video = document.createElement('video')
  const abort = new AbortController()
  video.controls = true
  video.playsInline = true
  video.preload = 'metadata'
  video.setAttribute('aria-label', item.title || 'MP4 播放器')
  if (item.thumbnail) video.poster = thumbnailSrc(item)
  host.replaceChildren(video)
  const ready = mediaReady(video, item.video_url, 'loadedmetadata', abort.signal)
  video.addEventListener('ended', onEnded, { signal: abort.signal })
  video.addEventListener('error', () => onError('MP4 無法播放，可檢查或開啟原連結。'), { signal: abort.signal })
  return {
    ready,
    getCurrentTime: () => video.currentTime,
    getDuration: () => video.duration,
    async setCurrentTime(seconds) {
      if (seconds > video.duration) throw new Error('指定時間超過影片長度。')
      video.currentTime = seconds
    },
    play: () => video.play(),
    pause: () => video.pause(),
    destroy() {
      abort.abort()
      releaseVideo(video)
    },
  }
}

export function watchMp4Covers(root) {
  if (!('IntersectionObserver' in window)) return () => {}
  const lifecycle = new AbortController()
  const active = new Set()
  const observer = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue
      observer.unobserve(target)
      const cover = target.querySelector('video[data-cover]')
      if (!cover) continue
      const url = new URL(cover.dataset.cover)
      if (!mediaHosts.includes(url.hostname)) continue
      url.hash = 't=0.1'
      cover.muted = true
      cover.preload = 'auto'
      active.add(cover)
      void mediaReady(cover, url.href, 'loadeddata', lifecycle.signal).then(() => {
        if (cover.videoWidth && !lifecycle.signal.aborted) cover.hidden = false
        else if (active.delete(cover)) releaseVideo(cover)
      }).catch(() => { if (active.delete(cover)) releaseVideo(cover) })
    }
  })
  const observe = (card) => {
    if (card?.querySelector('video[data-cover]')) observer.observe(card)
  }
  for (const card of root.querySelectorAll('.card-cover')) {
    const image = card.querySelector('img')
    if (!image || (image.complete && !image.naturalWidth)) observe(card)
  }
  root.addEventListener('error', (event) => {
    if (event.target instanceof HTMLImageElement) observe(event.target.closest('.card-cover'))
  }, { capture: true, signal: lifecycle.signal })
  return () => {
    observer.disconnect()
    lifecycle.abort()
    for (const cover of active) releaseVideo(cover)
    active.clear()
  }
}
