# ProjectF1

A Formula 1 site: race predictions, live timing and replays, news, and every driver and circuit since 1950.

A Next.js site in `frontend/` (made for Vercel) and a Python API in `backend/` (made for Render).

## Run it

```powershell
.\start.ps1
```

Then open http://127.0.0.1:3000. Needs Python 3.12 and Node 20.9+. The first run downloads the results database (about 15 MB).

For development, run each side in its own terminal:

```powershell
cd backend; ..\.venv\Scripts\python -m uvicorn app.main:app --timeout-keep-alive 75 --port 8000 --reload
cd frontend; npm run dev
```

## Put it online

1. **Database (optional, for the podium game).** Create a free project at [neon.com](https://neon.com) and copy its connection string.
   Without it, picks are lost whenever Render restarts.
2. **API on Render.** New > Blueprint > choose this repository. Render reads `render.yaml`. Paste the Neon string as `DATABASE_URL`
   and leave the OpenF1 fields empty if you have no login. Note the address, like `https://apex-f1-api.onrender.com`.
3. **Site on Vercel.** Add New > Project > choose this repository, set **Root Directory** to `frontend`, and add the environment
   variable `BACKEND_URL` with the Render address. Deploy. If you change `BACKEND_URL` later, redeploy.

Free Render servers sleep after 15 minutes without visitors and take about a minute to wake. While asleep they do not follow a live
race or record the model's pick, so use an always-on plan for race weekends.

Tests: `cd backend; ..\.venv\Scripts\python -m pip install -r requirements-dev.txt; ..\.venv\Scripts\python -m pytest` (some use the network).

## Where the data comes from

| Data | Source |
|---|---|
| New results and qualifying | FastF1 (its Ergast/Jolpica interface) |
| History, calendar, line-ups, track outlines | [F1DB](https://github.com/f1db/f1db), re-checked every 6 hours |
| Live timing and replays | [OpenF1](https://openf1.org), falling back to ESPN running order |
| Telemetry, lap times and stints since 2023 | [OpenF1](https://openf1.org), kept in `backend/data/cache/tel` after the first request |
| Rain forecast and history | [Open-Meteo](https://open-meteo.com) |
| 3D tracks | Buildings, roads, woods and water from [OpenStreetMap](https://www.openstreetmap.org/copyright) (ODbL), heights from Terrarium elevation tiles, track lines from [f1-circuits](https://github.com/bacinger/f1-circuits) (MIT) |
| News | RSS from Formula1.com, Autosport, Motorsport.com and BBC Sport |
| Historic driver and track photos | Wikimedia Commons, credited at `/credits`. The ones chosen by eye are listed in `backend/scripts/photo_picks.json` |
| Backup car, shown only if ours cannot load | [F1 2026 concept](https://sketchfab.com/3d-models/ea3bde709b1e4dc9b0ec8557d106ed42) by Qvist_Designs, CC BY 4.0 (`frontend/public/world/car.glb`). Keep the credit on `/credits` |
| Sky, ground textures and trees in the lap view | [Poly Haven](https://polyhaven.com), CC0 (`frontend/public/world`) |
| Current driver and car pictures | formula1.com |

FastF1 3.10 needs an F1 account for lap timing and telemetry, so the site only uses the parts that work without one.

**Full live timing needs an OpenF1 login.** OpenF1 keeps in-progress sessions for paying supporters. Put the login in
`backend/.env`. Without it the live page shows the running order only. Replays are free either way.

## How the prediction works

`backend/app/predictor.py` is a Plackett-Luce ranking model. Each driver gets a strength from recent form (points per
race, halving in weight every five races, carried over the winter), qualifying, team form, team-mate comparison, record at the
track, reliability and experience, plus the grid once qualifying is done. Weights are fitted on races since 2014, with recent seasons counting more. The race is then sampled
20,000 times. Wet and dry races are run separately and mixed by the chance of rain. `/predictions` shows how it did on past seasons, each predicted only from earlier ones.

During a race, `backend/app/chances.py` turns gaps, laps left, stops and pre-race strength into win chances. It is fitted on every
lap since 2023; `data/live_model.json` holds the weights and how it did on the newest season, which it had not seen.

## Engineering pages and Fly a lap

Telemetry comparison, race pace, a car lab and a tech page sit under "Engineering" in the menu.

**Fly a lap** follows the car from a helicopter, with live traces, forces and estimates over the picture and a full study of the lap under it
(`frontend/src/ui/LapStudy.tsx`). It uses the fastest lap OpenF1 has for the newest season at that track (`frontend/public/laps`). Speed, gears,
throttle and brakes are measured. Tracks without car data use the simulator in `frontend/src/lib/lap.ts`, a point-mass model fitted to real
2026 laps (typically within about 4%), and say so.

The 24 circuits in `frontend/src/lib/measured.ts` are rebuilt from measurements. `backend/scripts/measure_tracks.py` drops rays on a full-size
reference model, like a laser survey, and writes numbers to `frontend/public/survey/<id>.bin` (about 0.5 MB each): road width and height, every
kerb with its profile and painted blocks, lines, run-off, barriers, fences, buildings, posts and trees. It copies no models or pictures. Very large words painted on run-off areas survive only as rough coloured shapes in the ground map.
`frontend/src/lib/trackWorld.ts` draws the scene from those numbers with our own simple surfaces. Other tracks are drawn from the map
(`frontend/src/lib/lapWorld.ts`).

### The car

The car in Fly a lap and on the Tech page is our own model, in `frontend/public/car`: one download of about 5 MB in a lap and 7 MB on the
Tech page, plus the livery being worn. After changing the model, rebuild it (the first step writes to `frontend/public/local`, which git ignores):

```powershell
python backend/scripts/bring_car.py <unpacked car folder>
python backend/scripts/pack_car.py
```

### Reference circuits, on your own computer

The reference circuits are Assetto Corsa mods by other people, so they stay in `frontend/public/local`. The site never loads them. They are only
needed to measure a circuit again. Unpack each mod into its own folder (folder names are in `LAYOUT` in `bring_track.py`), then:

```powershell
python backend/scripts/bring_track.py all <folder with the unpacked mods>
python backend/scripts/measure_tracks.py all          # or monza,suzuka: one to three minutes each
```

Rebuild the site afterwards.

## Refresh the bundled data

```powershell
cd backend
..\.venv\Scripts\python scripts\build_data.py          # everything
..\.venv\Scripts\python scripts\build_data.py photos   # or one step: f1db, season, tracks, photos, weather, model
..\.venv\Scripts\python scripts\build_live_model.py    # in-race win chances, about once a season
..\.venv\Scripts\python -m pip install -r scripts\requirements-scenes.txt
..\.venv\Scripts\python scripts\build_gallery.py merge  # refetch the photos listed in scripts/photo_picks.json
..\.venv\Scripts\python scripts\build_scenes.py        # 3D tracks that are missing, or name one to rebuild it
..\.venv\Scripts\python scripts\build_laps.py          # fastest laps that are missing, or name a track to look again
```

Photos need `WIKIMEDIA_CONTACT` in `backend/.env`, as Wikimedia's robot policy asks. It is sent to Wikimedia only.

## Before making it public

Driver cutouts, car pictures and news images belong to Formula 1 and the publishers. Get permission or swap them first.
