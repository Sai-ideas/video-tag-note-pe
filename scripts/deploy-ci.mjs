import { spawnSync } from 'node:child_process'
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs'

const [option, ...extra] = process.argv.slice(2)
if (extra.length || (option && option !== '--dry-run')) {
  throw new Error('Usage: node scripts/deploy-ci.mjs [--dry-run]')
}
if (option !== '--dry-run' && (process.env.WORKERS_CI !== '1' || process.env.WORKERS_CI_BRANCH !== 'main')) {
  throw new Error('Production deployment requires a Cloudflare Workers Builds job for main.')
}

const root = new URL('../', import.meta.url)
const wrangler = 'node_modules/wrangler/bin/wrangler.js'
const config = JSON.parse(readFileSync(new URL('wrangler.jsonc', root), 'utf8'))
const database = config.d1_databases.find((entry) => entry.binding === 'DB')

function readWorker(...command) {
  const result = spawnSync(process.execPath, [wrangler, ...command, '--name', config.name, '--json'], {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, WRANGLER_HIDE_BANNER: 'true', WRANGLER_SEND_METRICS: 'false' },
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error('Unable to read the currently deployed Worker.')
  return JSON.parse(result.stdout)
}

function deployedDatabaseId() {
  const deployment = readWorker('deployments', 'status')
  const live = deployment.versions.filter((version) => version.percentage > 0)
  if (live.length !== 1 || live[0].percentage !== 100) {
    throw new Error('Expected one Worker version serving all production traffic.')
  }
  const version = readWorker('versions', 'view', live[0].version_id)
  const bindings = version.resources?.bindings ?? version.bindings
  const binding = bindings?.find((entry) => entry.type === 'd1' && entry.name === database.binding)
  return binding?.id ?? binding?.database_id
}

const override = process.env.VIDEOTAGNOTE_D1_DATABASE_ID?.trim()
const databaseId = override || (option === '--dry-run' ? database.database_id : deployedDatabaseId())
if (!databaseId || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(databaseId)) {
  throw new Error('The Worker DB binding has no valid D1 ID. Check the binding or the optional build override.')
}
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
    wrangler, 'deploy', '--config', configName,
    ...(option ? [option] : []),
  ], { cwd: root, stdio: 'inherit' })
  if (result.error) throw result.error
  process.exitCode = result.status ?? 1
} finally {
  unlinkSync(path)
}
