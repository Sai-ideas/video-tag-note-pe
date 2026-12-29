const mediaHosts = ['video.twimg.com', 'upload.wikimedia.org']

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
  if (item.thumbnail) video.poster = item.thumbnail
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
