# ROSSI & HITLAR Telegram Bot

Standalone Telegram worker for the ROSSI & HITLAR subscription and WhatsApp-installation flow.

## Deploy as a separate Railway service

Create a **new Railway service** from this same repository and configure its Root Directory as:

`/ROSSI-HITLAR-TG-BOT`

The service uses the included `railway.json` and starts with `npm start`. It runs Telegram long polling in its own process; do not run a second copy of this bot token elsewhere.

## Required environment variables

- `BOT_TOKEN`: Telegram bot token.
- `ADMIN_IDS`: comma-separated Telegram numeric IDs allowed to review receipts and access admin actions.
- `ROSSI_BACKEND_URL`: public HTTPS base URL of the ROSSI WhatsApp/backend service. The Telegram worker calls its pairing endpoint when a user requests WhatsApp installation.
- `TELEGRAM_INSTALLER_SECRET`: shared secret that must exactly match the backend's configured installer secret.
- `WITHDRAW_WALLET`: receiving wallet/account text shown to users for payment.
- `START_VIDEO_PATH` or `START_VIDEO_URL`: optional welcome video.
- `DATA_FILE`: persistent data file path (default `./data/db.json`).

Do not commit real tokens or secrets. Attach a persistent Railway volume at `/app/data` if using the local JSON store; without persistent storage, local user/payment records can be lost on redeploy or restart.

## Installation flow

The Telegram worker handles the Telegram conversation and asks the backend to create WhatsApp pairing sessions through `POST /api/telegram/installer/pairing`. The backend remains responsible for the WhatsApp session lifecycle. The website and Telegram worker should call the same backend installation service so both entry points create sessions consistently.

## Important separation

This folder is intended to be deployed as its own Railway service. This makes the Telegram polling process separate from the web process, but the current repository still hosts the website and authoritative API/WhatsApp engine together in `server.ts`. Therefore the Telegram bot can keep responding to Telegram updates while the web UI is unavailable only if the API service remains healthy; pairing, payments, and shared account data still require that API. Set `TELEGRAM_BOT_DISABLED=true` on the website/API Railway service so it does not poll with the same Telegram token. Set `ROSSI_BACKEND_URL` to that service's public HTTPS URL and set `TELEGRAM_INSTALLER_SECRET` to the same random secret (at least 32 characters) on both services. Keep a persistent volume mounted at `/app/data` on the API service so SQLite, uploads, and WhatsApp sessions remain authoritative. The Telegram worker uses the private API for account, subscription, payment and WhatsApp-session state; its local JSON file stores only short-lived conversation steps. Fully isolating the API/WhatsApp engine from the website and sharing a database across separately deployed services requires a further backend/database split; that is not completed by this change.
