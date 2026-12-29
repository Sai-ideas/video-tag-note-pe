import { videoInfo } from './workspace-utils.js'
import { mountMp4 } from './mp4-player.js'

let youtubeScript
let vimeoScript

function loadScript(url, ready, globalCallback) {
  if (ready()) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = url
    script.async = true
    const timer = setTimeout(() => finish(new Error('播放器載入逾時。')), 12000)
    function finish(error) {
      clearTimeout(timer)
      if (error) {
        script.remove()
        reject(error)
      } else resolve()
    }
    if (globalCallback) window[globalCallback] = () => finish()
    else script.addEventListener('load', () => ready() ? finish() : finish(new Error('播放器無法啟動。')))
    script.addEventListener('error', () => finish(new Error('播放器載入失敗。')))
    document.head.append(script)
  })
}

export function playerFor(host, item, onError, onEnded) {
  const source = videoInfo(item.video_url)
  const youtube = source.provider === 'YouTube'
  let frame
  if (source.provider !== 'MP4') {
    frame = document.createElement('iframe')
    const url = new URL(youtube ? `https://www.youtube.com/embed/${source.id}` : `https://player.vimeo.com/video/${source.id}`)
    if (youtube) {
      url.searchParams.set('enablejsapi', '1')
      url.searchParams.set('origin', location.origin)
      url.searchParams.set('playsinline', '1')
    } else if (source.hash) {
      url.searchParams.set('h', source.hash)
    }
    frame.title = item.title || `${source.provider} 播放器`
    frame.src = url.href
    frame.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen'
    frame.allowFullscreen = true
    frame.referrerPolicy = 'strict-origin-when-cross-origin'
    host.replaceChildren(frame)
  }

  let nativePlayer
  let disposed = false
  let clip
  let checking = false
  let monitor

  const ready = (async () => {
    if (!frame) {
      nativePlayer = mountMp4(host, item, onError, ended)
      await nativePlayer.ready
    } else if (youtube) {
      youtubeScript ||= loadScript('https://www.youtube.com/iframe_api', () => window.YT?.Player, 'onYouTubeIframeAPIReady')
        .catch((error) => { youtubeScript = undefined; throw error })
      await youtubeScript
      if (disposed) return
      await new Promise((resolve, reject) => {
        const wait = setTimeout(() => reject(new Error('YouTube 播放器未能就緒。')), 12000)
        nativePlayer = new window.YT.Player(frame, { events: {
          onReady: () => { clearTimeout(wait); resolve() },
          onError: () => { clearTimeout(wait); reject(new Error('這部影片無法站內播放。')); if (!disposed) onError('這部影片無法站內播放。') },
          onStateChange: ({ data }) => { if (!disposed && data === 0) ended() },
        } })
      })
    } else {
      vimeoScript ||= loadScript('https://player.vimeo.com/api/player.js', () => window.Vimeo?.Player)
        .catch((error) => { vimeoScript = undefined; throw error })
      await vimeoScript
      if (disposed) return
      nativePlayer = new window.Vimeo.Player(frame)
      nativePlayer.on('ended', ended)
      nativePlayer.on('error', () => { if (!disposed) onError('這部影片無法站內播放。') })
      await nativePlayer.ready()
    }
  })()
  void ready.catch((error) => { if (!disposed) onError(error.message) })

  function ended() {
    if (clip?.loop) void seek(clip.start).catch(() => {})
    else { clip = undefined; onEnded() }
  }

  async function currentSeconds() {
    await ready
    if (!nativePlayer || disposed) throw new Error('播放器未就緒。')
    return nativePlayer.getCurrentTime()
  }

  async function seek(milliseconds, play = true) {
    await ready
    if (disposed) return
    const seconds = milliseconds / 1000
    if (youtube) {
      nativePlayer.seekTo(seconds, true)
      if (play) nativePlayer.playVideo()
    } else {
      await nativePlayer.setCurrentTime(seconds)
      if (play) await nativePlayer.play()
    }
  }

  async function checkEnd() {
    if (!clip || checking || disposed) return
    checking = true
    const active = clip
    try {
      const time = await currentSeconds()
      if (active !== clip || disposed || time * 1000 < active.end) return
      if (active.loop) await seek(active.start)
      else {
        clip = undefined
        if (youtube) nativePlayer.pauseVideo()
        else await nativePlayer.pause()
        if (active.advance) onEnded()
      }
    } catch {
      clip = undefined
    } finally { checking = false }
  }

  return {
    async time() { return Math.round((await currentSeconds()) * 1000) },
    async duration() {
      await ready
      if (!nativePlayer || disposed) return 0
      return Math.round((await nativePlayer.getDuration()) * 1000)
    },
    async play(start = 0, end = null, loop = false, advance = false, autoplay = true) {
      clip = end == null ? undefined : { start, end, loop, advance }
      if (clip && !monitor) monitor = setInterval(() => { void checkEnd() }, 200)
      await seek(start, autoplay)
    },
    destroy() {
      disposed = true
      clearInterval(monitor)
      if (nativePlayer) Promise.resolve(nativePlayer.destroy()).catch(() => {})
      frame?.remove()
    },
  }
}
