# ROSSI & HITLAR Telegram Bot

Standalone Telegram worker for the ROSSI & HITLAR subscription and WhatsApp-installation flow.

## Deploy as a separate Railway service

Create a **new Railway service** from this same repository and configure its Root Directory as:

`/ROSSI-HITLAR-TG-BOT`

The service uses the included `railway.json` and starts with `npm start`. It runs Telegram long polling independently of the website process; do not run a second copy of this bot token elsewhere.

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

This folder is intended to be deployed as its own Railway service. The website/backend is a different Railway service. Deploying this folder separately does not automatically create or configure the backend URL or shared secret; configure those values in Railway after confirming the backend service and secret.
