import { isPostHogProductionHost, isPostHogPublicPath } from '~/utils/posthog'

// Orbi (orbi.postmelo.ch) : stats de visites hébergées en Suisse, sans cookie ni
// identifiant stocké. Le script suit seul la navigation de l'app.
export default defineNuxtPlugin(() => {
  const config = useRuntimeConfig()
  const key = String(config.public.orbiKey || '')
  const host = String(config.public.orbiHost || 'https://ingest.orbi.postmelo.ch').replace(/\/$/, '')
  if (!key || !isPostHogProductionHost(window.location.hostname) || !isPostHogPublicPath(window.location.pathname)) return

  // Les visites de l'équipe déjà exclues de PostHog le sont aussi d'Orbi.
  try {
    if (localStorage.getItem('aq_analytics_exclude') === '1') localStorage.setItem('orbi_ignore', 'true')
  }
  catch {}

  const script = document.createElement('script')
  script.defer = true
  script.src = `${host}/orbi.js`
  script.dataset.key = key
  document.head.appendChild(script)
})
