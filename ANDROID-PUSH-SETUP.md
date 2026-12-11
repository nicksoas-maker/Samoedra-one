# Android Web Push reminders

This branch adds browser push subscription and scheduled encrypted Web Push for supplier invoices. It does not send WhatsApp messages.

## Cloudflare secrets

Generate a VAPID key pair locally (Node.js 18+):

```bash
node scripts/generate-vapid-keys.cjs mailto:email-kontak-aktif-anda
```

Set the printed values as Worker secrets. Replace the example email with a real contact address you control (or pass a valid HTTPS contact URL):

```bash
npx wrangler secret put VAPID_PUBLIC_KEY
npx wrangler secret put VAPID_PRIVATE_KEY
npx wrangler secret put VAPID_SUBJECT
```

Use the exact generated values. Never commit the private key. The generator refuses to run without a contact subject so no business email address is guessed. Keep the existing `SYNC_SECRET` unchanged; VAPID keys are separate.

You can set these without a terminal: open Cloudflare Dashboard → Workers & Pages → `samoedra-one` → Settings → Variables and Secrets. Add each of the three values as an encrypted Secret, save, and deploy the Worker. Do not replace or delete the existing `SYNC_SECRET`. If you use the dashboard, make sure the new Worker deployment uses the same production KV binding and Cron trigger described below.

Set the Worker variable `APP_ORIGINS` to the exact HTTPS origin where the SAMOEDRA ONE app is opened only when the app origin differs from the Worker URL (example: `https://app.example.com`, without a trailing slash). The Worker already accepts its own origin. The browser must be allowed by this origin list for device registration and invoice sync.
For the current same-origin SAMOEDRA ONE Worker app, leave `APP_ORIGINS` unset. Add it only if the app is hosted on a separate domain; enter the app's exact origin, not the Worker URL.

The existing `REMINDER_KV` binding stores device subscriptions and per-day delivery deduplication. The existing Cron runs at 08:00 WIB daily. Ensure the Worker has the existing `REMINDER_KV` binding and Cron trigger.

## Device setup

1. Deploy this branch to a staging Worker first.
2. In SAMOEDRA ONE, open Pengaturan → Server Notifikasi Android. Enter the Worker URL and the same `SYNC_SECRET` already configured in Cloudflare, then tap **Simpan & sinkronkan tagihan**.
3. Open the installed SAMOEDRA ONE PWA in Chrome on each Android device.
4. Open Pengaturan, then tap **Aktifkan notifikasi otomatis Android**.
5. Allow notifications. Repeat on each owner's/employee's device.
6. Create a test invoice due in three days (or use a controlled staging KV fixture) and wait for the next Cron run. Verify delivery with the app closed and phone locked.

## Important behavior and limits

- Notifications are generated for unpaid invoices on H-3, due date, and every overdue day; paid/fully covered invoices are skipped.
- Current Cron cadence is once daily at 08:00 WIB, so delivery is scheduled, not instantaneous.
- Push delivery depends on browser/device notification permissions, network connectivity, and the browser push service.
- Cloudflare Workers/KV quotas apply. This does not use WhatsApp Cloud API.
- Subscriptions are stored per device in KV. A stale endpoint is removed when the push service responds 404/410.
- Android push sync does not require a WhatsApp owner number or recipient; `SYNC_SECRET` is still required to protect invoice synchronization.
- Test encryption and delivery on a staging Worker before production deployment.
