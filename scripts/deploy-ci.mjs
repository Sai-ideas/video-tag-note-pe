import { spawnSync } from 'node:child_process'
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs'

const [option, ...extra] = process.argv.slice(2)
if (extra.length || (option && option !== '--dry-run')) {
  throw new Error('Usage: node scripts/deploy-ci.mjs [--dry-run]')
}
if (option !== '--dry-run' && (process.env.WORKERS_CI !== '1' || process.env.WORKERS_CI_BRANCH !== 'main')) {
  throw new Error('Production deployment requires a Cloudflare Workers Builds job for main.')
}

const databaseId = process.env.VIDEOTAGNOTE_D1_DATABASE_ID?.trim()
if (!databaseId || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(databaseId)) {
  throw new Error('Set VIDEOTAGNOTE_D1_DATABASE_ID in Cloudflare Workers Builds.')
}

const root = new URL('../', import.meta.url)
const config = JSON.parse(readFileSync(new URL('wrangler.jsonc', root), 'utf8'))
const database = config.d1_databases.find((entry) => entry.binding === 'DB')
database.database_id = databaseId
config.workers_dev = true
config.preview_urls = false
config.keep_vars = true
config.assets.run_worker_first = true

const configName = '.wrangler-ci-' + process.pid + '.json'
const path = new URL(configName, root)
writeFileSync(path, JSON.stringify(config), { flag: 'wx' })
try {
  const result = spawnSync(process.execPath, [
    'node_modules/wrangler/bin/wrangler.js', 'deploy', '--config', configName,
    ...(option ? [option] : []),
  ], { cwd: root, stdio: 'inherit' })
  if (result.error) throw result.error
  process.exitCode = result.status ?? 1
} finally {
  unlinkSync(path)
}
