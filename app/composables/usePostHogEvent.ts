import { isPostHogProductionHost, isPostHogPublicPath } from '~/utils/posthog'

type AnalyticsProperty = string | number | boolean | null | undefined

type OrbiWindow = Window & { orbi?: { track?: (name: string, props?: Record<string, string | number | boolean | null>) => void } }

// Orbi reçoit les mêmes événements métier que PostHog (contact, rendez-vous,
// newsletter…), sans les valeurs vides. Le script orbi.js respecte orbi_ignore.
function trackOrbi(eventName: string, properties: Record<string, AnalyticsProperty>) {
  const props = Object.fromEntries(Object.entries(properties).filter(([, value]) => value !== undefined)) as Record<string, string | number | boolean | null>
  try {
    (window as OrbiWindow).orbi?.track?.(eventName, props)
  }
  catch {}
}

export function usePostHogEvent() {
  const posthog = usePostHog()

  function trackPostHog(eventName: string, properties: Record<string, AnalyticsProperty> = {}) {
    if (!import.meta.client || !isPostHogProductionHost(window.location.hostname) || !isPostHogPublicPath(window.location.pathname)) return
    posthog?.capture(eventName, properties)
    trackOrbi(eventName, properties)
  }

  return { trackPostHog }
}
