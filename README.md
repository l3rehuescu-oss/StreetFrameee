# STREETFRAMEE — Cloudflare Worker + Static Assets.

This repository is configured for Cloudflare Workers Builds with Wrangler.

Files at repository root:
- `index.html`, `style.css`, `script.js`: website frontend
- `_worker.js`: same-origin API proxy for Supabase Edge Functions
- `wrangler.jsonc`: Cloudflare Workers configuration

Cloudflare Worker build settings:
- Build command: leave empty
- Deploy command: `npx wrangler deploy`
- Root directory: `/`

The Worker proxies `/api/get-gallery` and `/api/manage-orders` to the existing Supabase project. Supabase service-role secrets are NOT present in this repository. Only the public publishable key is used by the proxy.
