import { createI18nPagesConfig } from './shared/utils/localizedRoutePolicy'
import { pwaPrecachePatterns, shouldCachePublicImage, shouldUsePublicOfflineFallback } from './shared/utils/pwaCachePolicy'
import { deferAccountSdkResourceHints } from './shared/utils/resourceHintPolicy'

export default defineNuxtConfig({
  compatibilityDate: '2025-07-15',
  // DevTools currently imports the removed simple-git default export. Keep
  // its optional UI off while using the security-patched simple-git 4 release.
  devtools: { enabled: false },

  hooks: {
    'build:manifest': deferAccountSdkResourceHints,
  },

  modules: [
    '@nuxtjs/tailwindcss',
    '@vite-pwa/nuxt',
    '@nuxtjs/color-mode',
    '@nuxtjs/i18n',
    '@pinia/nuxt',
    '@pinia-plugin-persistedstate/nuxt',
    '@vueuse/nuxt',
    '@vueuse/motion/nuxt',
    '@posthog/nuxt',
  ],

  sourcemap: {
    client: 'hidden',
  },

  nitro: {
    rollupConfig: {
      output: {
        sourcemapExcludeSources: false,
      },
    },
  },

  posthogConfig: {
    // The project token is intentionally public. Private API access remains server-only.
    publicKey: process.env.NUXT_PUBLIC_POSTHOG_KEY || 'phc_pEpzDYuscdeuHAfWFJTpgyDZT3dxWVFm4y38DUxA2epS',
    // Keep browser ingestion first-party so content blockers do not silently
    // remove part of the audience. Server-side business events stay on the
    // direct EU ingestion host through posthogIngestionHost below.
    host: process.env.POSTHOG_HOST || process.env.NUXT_PUBLIC_POSTHOG_HOST || '/ingest',
    clientConfig: {
      api_host: process.env.NUXT_PUBLIC_POSTHOG_HOST || '/ingest',
      defaults: '2026-05-30',
      cookieless_mode: 'always',
      person_profiles: 'never',
      autocapture: false,
      capture_pageview: false,
      capture_pageleave: false,
      capture_performance: {
        web_vitals: true,
        web_vitals_allowed_metrics: ['LCP', 'CLS', 'FCP', 'INP'],
      },
      disable_session_recording: true,
      capture_heatmaps: false,
      disable_surveys: true,
      advanced_disable_feature_flags: true,
      capture_exceptions: false,
    },
    serverConfig: {
      host: process.env.POSTHOG_INGESTION_HOST || 'https://eu.i.posthog.com',
      enableExceptionAutocapture: true,
      disable_capture_url_hashes: true,
    },
    sourcemaps: {
      enabled: Boolean(process.env.POSTHOG_SOURCE_MAP_API_KEY),
      projectId: process.env.POSTHOG_PROJECT_ID || '281423',
      personalApiKey: process.env.POSTHOG_SOURCE_MAP_API_KEY ?? '',
      // Gardées après l'envoi à PostHog pour partir aussi vers Orbi ; le
      // Dockerfile les supprime ensuite.
      deleteAfterUpload: false,
    },
  },

  colorMode: {
    classSuffix: '',
    preference: 'system',
    fallback: 'dark',
  },

  i18n: {
    locales: [
      { code: 'fr', language: 'fr-CH', name: 'Français' },
      { code: 'en', language: 'en-US', name: 'English' },
      { code: 'de', language: 'de-CH', name: 'Deutsch' },
    ],
    defaultLocale: 'fr',
    strategy: 'prefix_except_default',
    // The unprefixed URL is the French version. Do not redirect it from the
    // visitor's browser language; /en and /de remain explicit alternatives.
    detectBrowserLanguage: false,
    customRoutes: 'config',
    pages: createI18nPagesConfig(),
    vueI18n: './i18n.config.ts',
  },

  css: ['~/assets/css/main.css'],

  routeRules: {
    '/admin': { headers: { 'X-Robots-Tag': 'noindex, nofollow' } },
    '/admin/**': { headers: { 'X-Robots-Tag': 'noindex, nofollow' } },
    '/portal': { headers: { 'X-Robots-Tag': 'noindex, nofollow' } },
    '/portal/**': { headers: { 'X-Robots-Tag': 'noindex, nofollow' } },
    '/offline': { headers: { 'X-Robots-Tag': 'noindex, nofollow' } },
    '/offline.htm': { headers: { 'X-Robots-Tag': 'noindex, nofollow' } },
    '/ressources/checklist-ia-pme': { headers: { 'X-Robots-Tag': 'noindex, follow' } },
  },

  pwa: {
    registerType: 'autoUpdate',
    injectRegister: 'auto',
    manifest: {
      name: 'Antoine Quarroz',
      short_name: 'AQuarroz',
      id: '/',
      description: 'Developpeur web & mobile freelance en Valais, disponible a distance dans le monde.',
      theme_color: '#0a0b18',
      background_color: '#0a0b18',
      display: 'standalone',
      start_url: '/',
      scope: '/',
      lang: 'fr',
      icons: [
        { src: '/favicon-48x48.png', sizes: '48x48', type: 'image/png' },
        { src: '/favicon-96x96.png', sizes: '96x96', type: 'image/png' },
        { src: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' },
        { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
        { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
        { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
      shortcuts: [
        {
          name: 'Admin',
          short_name: 'Admin',
          url: '/admin/login',
        },
        {
          name: 'Hermes mobile',
          short_name: 'Hermes',
          url: '/admin/hermes-mobile',
        },
      ],
    },
    workbox: {
      globPatterns: pwaPrecachePatterns,
      // SSR navigations must still reach the server online. Only a failed
      // public navigation gets the self-contained precached offline page.
      navigateFallback: null,
      cleanupOutdatedCaches: true,
      clientsClaim: true,
      skipWaiting: true,
      runtimeCaching: [
        {
          urlPattern: shouldUsePublicOfflineFallback,
          handler: 'NetworkOnly',
          options: {
            precacheFallback: { fallbackURL: '/offline.htm' },
          },
        },
        {
          urlPattern: shouldCachePublicImage,
          handler: 'StaleWhileRevalidate',
          options: {
            cacheName: 'public-content-images-v1',
            expiration: {
              maxEntries: 40,
              maxAgeSeconds: 60 * 60 * 24 * 30,
            },
            cacheableResponse: { statuses: [200] },
          },
        },
        {
          urlPattern: /^https:\/\/(?:www\.)?antoinequarroz\.ch\/_nuxt\/.*\.js$/i,
          handler: 'CacheFirst',
          options: {
            cacheName: 'nuxt-javascript',
            expiration: {
              maxEntries: 80,
              maxAgeSeconds: 60 * 60 * 24 * 30,
            },
            cacheableResponse: {
              statuses: [0, 200],
            },
          },
        },
        {
          urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
          handler: 'StaleWhileRevalidate',
          options: {
            cacheName: 'google-fonts-stylesheets',
          },
        },
        {
          urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
          handler: 'CacheFirst',
          options: {
            cacheName: 'google-fonts-webfonts',
            expiration: {
              maxEntries: 20,
              maxAgeSeconds: 60 * 60 * 24 * 365,
            },
          },
        },
        {
          urlPattern: /^https:\/\/prod\.spline\.design\/.*\/scene\.splinecode$/i,
          handler: 'CacheFirst',
          options: {
            cacheName: 'spline-scenes',
            expiration: {
              maxEntries: 3,
              maxAgeSeconds: 60 * 60 * 24 * 30,
            },
            cacheableResponse: {
              statuses: [0, 200],
            },
          },
        },
        {
          urlPattern: /^https:\/\/unpkg\.com\/@splinetool\/.*/i,
          handler: 'CacheFirst',
          options: {
            cacheName: 'spline-runtime',
            expiration: {
              maxEntries: 20,
              maxAgeSeconds: 60 * 60 * 24 * 30,
            },
            cacheableResponse: {
              statuses: [0, 200],
            },
          },
        },
      ],
    },
    client: {
      installPrompt: true,
    },
    devOptions: {
      enabled: false,
      suppressWarnings: true,
    },
  },

  app: {
    head: {
      titleTemplate: '%s',
      title: 'Antoine Quarroz — Développeur Web en Valais',
      meta: [
        { charset: 'utf-8' },
        { name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' },
        { name: 'apple-mobile-web-app-capable', content: 'yes' },
        { name: 'apple-mobile-web-app-status-bar-style', content: 'black-translucent' },
        {
          name: 'description',
          content: 'Antoine Quarroz, développeur web & mobile freelance basé en Valais (Suisse), disponible à distance dans le monde. Sites, applications et CMS sur mesure.',
        },
        { name: 'format-detection', content: 'telephone=no' },
        { property: 'og:type', content: 'website' },
        { property: 'og:site_name', content: 'Antoine Quarroz' },
        { name: 'twitter:card', content: 'summary_large_image' },
      ],
      link: [
        { rel: 'icon', type: 'image/x-icon', href: '/favicon.ico' },
        { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' },
        { rel: 'icon', type: 'image/png', sizes: '48x48', href: '/favicon-48x48.png' },
        { rel: 'icon', type: 'image/png', sizes: '96x96', href: '/favicon-96x96.png' },
        { rel: 'apple-touch-icon', sizes: '180x180', href: '/apple-touch-icon.png' },
        { rel: 'preconnect', href: 'https://fonts.googleapis.com' },
        { rel: 'preconnect', href: 'https://fonts.gstatic.com', crossorigin: '' },
        { rel: 'preconnect', href: 'https://prod.spline.design', crossorigin: '' },
        { rel: 'preconnect', href: 'https://unpkg.com', crossorigin: '' },
        {
          rel: 'stylesheet',
          href: 'https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700&family=Space+Grotesk:wght@400;500;600;700&display=swap',
        },
      ],
    },
  },

  vue: {
    compilerOptions: {
      isCustomElement: tag => tag === 'spline-viewer',
    },
  },

  runtimeConfig: {
    lumailApiKey: process.env.LUMAIL_API_KEY || '',
    emailFrom: process.env.EMAIL_FROM || 'info@antoinequarroz.ch',
    contactEmail: process.env.CONTACT_EMAIL || 'info@antoinequarroz.ch',
    monitoringAlertEmail: process.env.MONITORING_ALERT_EMAIL || '',
    turnstileSecretKey: process.env.TURNSTILE_SECRET_KEY || '',
    googlePlacesApiKey: process.env.GOOGLE_PLACES_API_KEY || '',
    googlePlaceId: process.env.GOOGLE_PLACE_ID || '',
    googleReviewsEnabled: process.env.GOOGLE_REVIEWS_ENABLED || 'false',
    stripeSecretKey: process.env.STRIPE_SECRET_KEY || '',
    stripeWebhookSecret: process.env.STRIPE_WEBHOOK_SECRET || '',
    supabaseServiceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
    adminEmail: process.env.ADMIN_EMAIL || '',
    e2eAdminEmail: process.env.E2E_ADMIN_EMAIL || '',
    hermesReadToken: process.env.HERMES_READ_TOKEN || '',
    hermesPublishToken: process.env.HERMES_PUBLISH_TOKEN || '',
    posthogPersonalApiKey: process.env.POSTHOG_PERSONAL_API_KEY || '',
    posthogProjectId: process.env.POSTHOG_PROJECT_ID || '281423',
    posthogProjectToken: process.env.POSTHOG_PROJECT_TOKEN || process.env.NUXT_PUBLIC_POSTHOG_KEY || 'phc_pEpzDYuscdeuHAfWFJTpgyDZT3dxWVFm4y38DUxA2epS',
    posthogIngestionHost: process.env.POSTHOG_INGESTION_HOST || process.env.NUXT_PUBLIC_POSTHOG_HOST || 'https://eu.i.posthog.com',
    // Orbi (orbi.postmelo.ch) : DSN du projet, les erreurs y sont copiées depuis le serveur.
    orbiDsn: process.env.ORBI_DSN || '',
    public: {
      // Orbi : clé publique du projet pour orbi.js (stats sans cookie).
      orbiKey: process.env.ORBI_KEY || '',
      orbiHost: process.env.ORBI_HOST || 'https://ingest.orbi.postmelo.ch',
      siteUrl: process.env.NUXT_PUBLIC_SITE_URL || 'https://www.antoinequarroz.ch',
      bookingUrl: process.env.NUXT_PUBLIC_BOOKING_URL || 'https://alfred.postmelo.ch/rdv/diagnostic',
      defaultOrganizationSlug: process.env.DEFAULT_ORGANIZATION_SLUG || '',
      turnstileSiteKey: process.env.TURNSTILE_SITE_KEY || '',
      supabaseUrl: process.env.SUPABASE_URL || '',
      supabaseAnonKey: process.env.SUPABASE_ANON_KEY || '',
      supabasePublishableKey: process.env.SUPABASE_PUBLISHABLE_KEY || '',
      adminMfaMode: process.env.NUXT_PUBLIC_ADMIN_MFA_MODE || process.env.ADMIN_MFA_MODE || 'optional',
    },
  },

  typescript: {
    strict: true,
  },
})
