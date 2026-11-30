import { createOrbiTransactionQueue, shouldTrackRequest } from '../utils/orbiTransactions'

// Mesure la durée de chaque requête /api et l'envoie à Orbi par lots.
export default defineNitroPlugin((nitroApp) => {
  const dsn = String(useRuntimeConfig().orbiDsn || '')
  if (!dsn || process.env.NODE_ENV !== 'production') return

  const queue = createOrbiTransactionQueue({ dsn, release: process.env.APP_VERSION })

  nitroApp.hooks.hook('request', (event) => {
    if (shouldTrackRequest(event.path)) event.context.orbiStartedAt = Date.now()
  })

  nitroApp.hooks.hook('afterResponse', (event) => {
    const startedAt = event.context.orbiStartedAt as number | undefined
    if (!startedAt) return
    queue.record({
      method: event.method,
      path: event.path,
      statusCode: event.node.res.statusCode,
      startedAt,
      endedAt: Date.now(),
    })
  })

  nitroApp.hooks.hook('close', async () => {
    await queue.flush()
  })
})
