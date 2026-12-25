# Jurnoy free AI call checker

The free checker at [jurnoy.com](https://jurnoy.com): open an AI agent's call transcript (Vapi, Retell, GoHighLevel or plain text) and see which key US calling rules it may have missed, the line to add to the agent's prompt, and a one-page PDF report.

Everything runs in the browser. There is no backend and no AI model, and the transcript is never uploaded.

Jurnoy provides records and automated checks, not legal advice.

## Run it locally

Needs Node 22.

```
npm ci
npm start            # builds and serves at http://localhost:8790
npm test             # unit tests
npm run test:browser # browser tests (needs Google Chrome)
```

Build settings come from the environment or `checker/.env` (not committed): `SITE_URL`, `GTM_ID`, `FORM_ACCESS_KEY`.

## Deploy

Every push to `main` runs the tests, builds the site and publishes it to GitHub Pages (`.github/workflows/deploy.yml`). The early-access form key is the repository secret `FORM_ACCESS_KEY`.
