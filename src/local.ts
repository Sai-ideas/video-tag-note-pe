import { createWorker } from './index.ts'

// This entry point is used by wrangler.local.jsonc on loopback only.
export default createWorker(async (request) => {
  const url = new URL(request.url)
  return url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname) ? null : 403
})
