#!/usr/bin/env node
/**
 * Envoie les source maps du navigateur (.output/public/_nuxt) à Orbi, pendant
 * le build Docker, pour que les erreurs du site y montrent le code source.
 *
 *   ORBI_URL=https://ingest.orbi.postmelo.ch ORBI_PROJECT=10 ORBI_SECRET=... \
 *     node scripts/upload-orbi-sourcemaps.mjs --release <APP_VERSION> --dir .output/public/_nuxt --prefix /_nuxt
 *
 * Sans ORBI_SECRET, le script ne fait rien : le déploiement continue. Un échec
 * d'envoi est signalé mais ne bloque pas non plus la mise en ligne.
 * Chaque .map part sous « ~<prefix>/<chemin> », le chemin où le navigateur
 * charge le fichier. La version doit être APP_VERSION, celle des erreurs.
 */
import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { parseArgs } from 'node:util'

const { values } = parseArgs({
  options: {
    release: { type: 'string' },
    dir: { type: 'string' },
    prefix: { type: 'string', default: '' },
  },
})

const url = (process.env.ORBI_URL || 'https://ingest.orbi.postmelo.ch').replace(/\/$/, '')
const project = process.env.ORBI_PROJECT
const secret = (process.env.ORBI_SECRET || '').trim()

if (!secret) {
  console.log('Orbi : pas de clé secrète, source maps non envoyées.')
  process.exit(0)
}
if (!project || !values.release || values.release === 'development' || !values.dir) {
  console.warn('Orbi : il faut ORBI_PROJECT, --release et --dir. Source maps non envoyées.')
  process.exit(0)
}

async function* walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) yield* walk(path)
    else yield path
  }
}

const prefix = `/${values.prefix.replace(/^\/+|\/+$/g, '')}`.replace(/^\/$/, '')
let sent = 0
let failed = 0
for await (const file of walk(values.dir)) {
  if (!file.endsWith('.map')) continue
  const name = `~${prefix}/${relative(values.dir, file).split('\\').join('/')}`
  const endpoint = `${url}/api/${project}/releases/${encodeURIComponent(values.release)}/files?name=${encodeURIComponent(name)}`
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${secret}`, 'Content-Type': 'application/octet-stream' },
      body: await readFile(file),
      signal: AbortSignal.timeout(30_000),
    })
    if (res.ok) sent++
    else {
      failed++
      console.warn(`Orbi : échec pour ${name} (HTTP ${res.status}).`)
      if (res.status === 401 || res.status === 403) break
    }
  }
  catch (error) {
    failed++
    console.warn(`Orbi : échec pour ${name} (${error instanceof Error ? error.message : error}).`)
    break
  }
}
console.log(`Orbi : ${sent} source map(s) envoyée(s) pour la version ${values.release}${failed ? `, ${failed} échec(s)` : ''}.`)
