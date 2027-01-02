/** Public address of the site. Vercel fills in its own; a custom domain goes in NEXT_PUBLIC_SITE_URL. */
export const SITE = (process.env.NEXT_PUBLIC_SITE_URL || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? 'https://' + process.env.VERCEL_PROJECT_PRODUCTION_URL : 'http://localhost:3000')).replace(/\/$/, '')
/** Where people can write to. */
export const CONTACT = process.env.NEXT_PUBLIC_CONTACT_EMAIL || ''
