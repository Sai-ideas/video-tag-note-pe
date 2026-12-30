import { WorkspaceError } from './personal.ts'
import { previewImage, socialThumbnail } from './social-metadata.ts'

const imagePaths = ['amplify_video_thumb', 'ext_tw_video_thumb', 'tweet_video_thumb', 'media']
const posterSelector = imagePaths.map((path) => 'video[poster^="https://pbs.twimg.com/' + path + '/"]').join(',')
const imageSelector = imagePaths.map((path) => 'img[src^="https://pbs.twimg.com/' + path + '/"]').join(',')

export async function xEmbedCover(browser: BrowserRun | undefined, video: string) {
  const postId = video.match(/^https:\/\/x\.com\/i\/web\/status\/(\d+)$/)?.[1]
  if (!postId) throw new WorkspaceError('只有 X 貼文可以從播放器更新縮圖。')
  if (!browser) throw new WorkspaceError('目前無法使用瀏覽器縮圖服務。', 503)

  const embed = new URL('https://platform.twitter.com/embed/Tweet.html')
  embed.search = new URLSearchParams({ id: postId, dnt: 'true' }).toString()
  let response: Response
  try {
    response = await browser.quickAction('content', {
      url: embed.href,
      gotoOptions: { waitUntil: 'domcontentloaded', timeout: 7000 },
      waitForSelector: { selector: posterSelector + ',' + imageSelector, timeout: 8500 },
      actionTimeout: 4000,
      bestAttempt: true,
      rejectResourceTypes: ['media'],
      allowRequestPattern: [
        '^https://platform\\.twitter\\.com/(?:embed/Tweet\\.html\\?|[^?]+\\.(?:js|css)(?:\\?|$))',
        '^https://(?:abs\\.twimg\\.com|pbs\\.twimg\\.com|platform\\.x\\.com)/',
        '^https://(?:cdn\\.syndication\\.twimg\\.com|syndication\\.twitter\\.com|syndication\\.x\\.com)/tweet-result\\?',
      ],
    })
  } catch {
    throw new WorkspaceError('目前無法使用瀏覽器縮圖服務，請稍後再試。', 503)
  }
  if (!response.ok) {
    await response.body?.cancel()
    if (response.status === 429) throw new WorkspaceError('瀏覽器縮圖服務已達使用上限，請稍後再試。', 429)
    throw new WorkspaceError('目前無法讀取 X 播放器封面，請稍後再試。', 502)
  }
  const rendered = await response.json<BrowserRunContentSuccessResponse>().catch(() => null)
  const html = rendered?.success && typeof rendered.result === 'string' ? rendered.result.slice(0, 524_288) : ''
  const posters: string[] = []
  const images: string[] = []
  for (const [tag, element] of html.matchAll(/<(video|img)\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi)) {
    const isVideo = element.toLowerCase() === 'video'
    const value = (isVideo ? tag.match(/\sposter="([^"]+)"/i) : tag.match(/\ssrc="([^"]+)"/i))?.[1]
    if (!value) continue
    const image = socialThumbnail(value.replaceAll('&amp;', '&'), video)
    if (image && imagePaths.includes(new URL(image).pathname.split('/')[1])) (isVideo ? posters : images).push(image)
  }

  for (const thumbnail of [...new Set([...posters, ...images])].slice(0, 3)) {
    const image = await previewImage(thumbnail)
    if (!image) continue
    await image.body?.cancel()
    return thumbnail
  }
  throw new WorkspaceError('X 官方播放器目前沒有可用的公開封面。', 404)
}
