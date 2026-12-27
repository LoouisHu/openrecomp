# Open Recomp — Agent Guidelines

This repository (`SeanKuipers/openrecomp`) is **public and open source (GNU AGPLv3)**. Keep every commit clean for external contributors and self-hosters.

## Open-source guardrails
- **Never commit personal data, secrets, or infra details:** no personal domains, IPs, SSH targets, API tokens, passwords, signing certs/keystores, or built `.apk` / large media binaries (except intentional landing assets).
- **Keep defaults neutral:** starter settings in `src/settings.ts` and config defaults in `src/config.ts` must stay generic. Personal/production overrides belong in environment variables only (Coolify / `.env`, never in git).
- **Strict CSP (`style-src 'self'`, `script-src 'self'`):** never add inline `style="..."`, `.style` assignments (except CSS custom properties where allowed by tests), inline event handlers, or `innerHTML` in `static/` or `src/views/`.
- **Zero runtime dependencies:** Node 24+ runs TypeScript directly (`node:sqlite`, `node:http`). Do not add runtime packages to `package.json` without explicit approval.

## Verification & deploy workflow
- Run `npm run check` (`tsc --noEmit` + `node --test`) before committing or pushing.
- `origin` points to `SeanKuipers/openrecomp` (`main`). Do not push to `archive`.
- When deploying to production (`https://openrecomp.com`), use `./scripts/deploy.sh` (reads gitignored `.deploy.env` and builds/rolls out via Coolify).
