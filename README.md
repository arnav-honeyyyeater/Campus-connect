# Moku

Study in sync. Moku is a study-first social app with a global feed, live focus timers, daily study cards, Notes, and Discover.

## Run locally

1. Use Node 24 and run `npm ci`.
2. Copy `.env.example` to `.env.local` and set the local URL, Supabase project URL, and publishable and secret keys. Generate a separate random rate-limit HMAC secret of at least 32 characters. Use a dedicated Moku project.
3. Apply the migrations in `supabase/migrations` in filename order. With a local Supabase stack, use `supabase db reset --local`. For hosted setup, link the dedicated project and use `supabase db push --linked`.
4. Run `npm run dev` and open the URL matching `APP_ORIGIN`.

Run `npm test` for unit and integration tests, `npm run test:moku` for focused Moku tests, and `npm run lint`, `npm run typecheck`, and `npm run build` before deployment.

## Configure the demo

- Deploy the `moku` branch to a dedicated Vercel project. Set `APP_ORIGIN` to the exact production URL and add the same URL to Supabase Auth. Set public and server variables as shown in `.env.example`.
- Keep email verification enabled. Configure Supabase custom SMTP with a verified sender, then install the confirmation and recovery templates from `supabase/templates`. Enable Supabase’s native Turnstile configuration and set the matching public site key. Test signup and reset with an external mailbox before setting `SIGNUPS_ENABLED=true` in the app and allowing new signups in Supabase Auth.
- For a judge-only demo, leave signup disabled in both places. Create confirmed accounts through the Supabase dashboard or Auth Admin API. Set `JUDGE_LOGIN_EMAILS` to their comma-separated email addresses if Turnstile is pending. Generate and distribute judge passwords through a secure channel.
- Disable public Realtime channels in the Supabase project. Set both Upstash credentials to use Redis. When both are empty, Moku enforces the same rolling windows through its server-only Postgres limiter.
- Keep `DM_ENABLED=false` until two accounts verify keys, exchange ciphertext in both directions, and restore history in a clean browser. The backup uses a separate recovery phrase that only the account holder can retain. Password reset keeps the existing DM identity.

The app uses Supabase Auth, Postgres, Realtime, Storage, and Cron, with optional Upstash Redis. Turnstile and custom SMTP support open registration. The judging deployment can use the free plans of Vercel, Supabase, Cloudflare, Upstash, and Resend within their allowances.
