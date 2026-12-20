# Deploying

About 30 minutes end to end. You need a Supabase account, a Fly.io account with `flyctl` installed, and the Arduino IDE.

## 1. Firmware

1. Arduino IDE: Boards Manager, install **esp32 by Espressif Systems** (3.x).
2. Open `firmware/emg_ble/emg_ble.ino`, select your board (for example *ESP32 Dev Module*) and port, upload.
3. Serial Monitor at 115200 baud should print `advertising as EMG-ESP32`.

Wiring: MyoWare **VIN** to ESP32 **3V3**, **GND** to **GND**, **RAW** (a plated hole next to RECT, not a snap) to **GPIO 34** (the app needs the raw signal, not ENV or RECT, for frequency analysis).
Powering the MyoWare from 5 V can push its output above the ESP32's 3.3 V ADC limit.

## 2. Supabase

1. Create a project at supabase.com.
2. SQL Editor: paste and run `supabase/migrations/20261219000000_init.sql`
   (or `supabase link` then `supabase db push`). It creates `sessions`, `jobs`, the queue functions,
   row-level security, and a private `recordings` storage bucket.
3. Authentication > Providers: Email is on by default. For a class demo you can turn off
   "Confirm email" so new accounts can sign in at once.
4. Note these values (Project Settings):
   - API: Project URL, `anon` public key, `service_role` key (secret, worker only)
   - Database > Connect: the **Session pooler** connection string (port 5432). Use the session pooler, not the transaction pooler, because the worker holds row locks inside transactions.

## 3. Worker on Fly.io

From the repository root:

```bash
fly auth login
fly apps create emg-fatigue-worker-<suffix>      # then put that name in fly.worker.toml `app`
fly secrets set -c fly.worker.toml \
  DATABASE_URL='postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres' \
  SUPABASE_URL='https://<ref>.supabase.co' \
  SUPABASE_SERVICE_ROLE_KEY='<service role key>'
fly deploy -c fly.worker.toml
fly logs -c fly.worker.toml          # expect "connected to database"
```

The worker polls the queue every 2 s, retries failed jobs up to 3 times, and puts jobs back in the queue if a worker dies mid-job.

## 4. Web app on Fly.io

```bash
cd web
fly apps create emg-fatigue-web-<suffix>         # then put that name in web/fly.toml `app`
fly deploy \
  --build-arg NEXT_PUBLIC_SUPABASE_URL='https://<ref>.supabase.co' \
  --build-arg NEXT_PUBLIC_SUPABASE_ANON_KEY='<anon key>'
fly open
```

The anon key is meant to be public; row-level security keeps each user's sessions private.
Add the app URL to Supabase > Authentication > URL Configuration (Site URL) so confirmation emails link back correctly.

The frontend also deploys to Vercel unchanged: import the repo, set the root directory to `web`, and add the two `NEXT_PUBLIC_` variables.

## 5. Check it

1. Open the site in Chrome or Edge. **Run simulator**, **Record** for 20 s, **Stop**, **Analyze**: you should see reps and a falling median frequency.
2. Sign up, record or upload a file, **Save to cloud**. On **Sessions** the status goes Queued, Processing, Analyzed within a few seconds.
3. Power the ESP32, **Connect device**, choose *EMG-ESP32*. Flex: the signal and RMS should respond and *Lost samples* should stay near 0.

## Troubleshooting

| Symptom | Fix |
|---|---|
| Connect device is greyed out | Use Chrome/Edge over HTTPS. On Linux enable `chrome://flags/#enable-web-bluetooth`. |
| EMG-ESP32 not in the picker | Check the serial monitor says advertising; disconnect it from any other app or phone. |
| Sample rate well under 2000 Hz or many lost samples | Move closer; the firmware needs a negotiated MTU of at least ~250 bytes, which desktop Chrome provides. |
| Signal flat at 0 or 4095 | Wiring or supply: MyoWare on 3.3 V, RAW to GPIO 34, shared ground. Clipping % shows this. |
| Sessions stuck on Queued | `fly logs -c fly.worker.toml`; usually a wrong `DATABASE_URL` or service key. |

### Using the MyoWare Cable Shield

With the Cable Shield snapped to the bottom of the sensor, the electrodes go on the 3-lead cable instead of the board:
red (MID) on the middle of the muscle, blue (END) 2-3 cm along the muscle toward the tendon, black (REF) on bone.
Power the sensor from the ESP32 (VIN to 3V3) rather than the Power Shield: the Power Shield's LiPo runs up to 4.2 V,
which can push RAW past the ESP32's 3.3 V input, and a battery-powered sensor needs its GND wired to the ESP32's GND anyway.
Seat the jumper pins firmly (ideally soldered); a loose RAW contact looks like noise that does not change with flexing.
