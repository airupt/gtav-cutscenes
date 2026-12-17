# GTA V Cutscenes

Watch every GTA V cutscene as a moving 3D blocking scene, through its own camera.

Site: https://gtav-cutscenes.airupt.dev

![Cutscenes](docs/screenshot.png)

## Features

- All 781 cutscenes, about 14 hours in total.
- Every actor moves with its body animation, played by a grey stand-in ped. Props, vehicles, weapons and animals are shown as simple blocks.
- Watch through the cutscene's own camera, with its cuts and field of view, or switch to a free camera to walk around the scene.
- Pause and scrub through the timeline.
- The cast panel lists every model in the scene; click one to copy its name.
- Copy the cutscene name or a ready `RequestCutscene` line.
- Search cutscene names and the models in them. The search and the open cutscene are kept in the URL.

Not included: actor and prop models, facial animation, audio and subtitles.

## Data

Everything is exported from a local GTA V install with [CodeWalker.Core](https://github.com/dexyfex/CodeWalker). For each `.cut` file the exporter reads its objects and camera cuts, then the clip dictionary of every section (`<name>-<n>.ycd`). It links each object to its clip the way the game does and writes one gzip file per cutscene with the tracks of the camera (position, rotation, field of view), the actors (bones and mover) and the other objects (mover). `cutscenes.json` lists every cutscene with its duration, location and cast.

Tracks are stored as keyframes. A frame is dropped only when interpolating between its neighbours stays within the tolerance of the original. The viewer reads the keyframe times from the data and interpolates between them, so it plays files of any quality.

| Setting | Meaning | Size |
| --- | --- | --- |
| `CUT_TOLERANCE=1` (default) | at most 1° rotation and 5 mm position difference from the game | about 290 MB |
| `CUT_TOLERANCE=0` | every original frame is kept | larger |
| `CUT_FACES=1` | also export the facial animation tracks | larger |

## Run

```sh
npm install
cp .env.example .env.local
npm run dev
```

`VITE_DATA_URL` points at the published data folder.

## Export and publish the data

Requires Windows, the .NET 11 SDK, [CodeWalker](https://github.com/dexyfex/CodeWalker) cloned next to this repo (`../CodeWalker`) and GTA V installed. Set `GTAV_DIR` if the game is not in the default Rockstar Launcher folder.

```sh
npm run export
node publish.mjs data stage gtav/cutscenes/v1/
node publish.mjs data stage gtav/cutscenes/v1/ go
```

`publish.mjs` writes every data file under a content-hashed name, plus an `index.json` that maps each name to its file. Without `go` it only reports what is new. With `go` it uploads the new files with a one-year immutable cache, then `index.json` last with a five-minute cache. R2 credentials come from `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` and `R2_BUCKET`.

## Deploy

```sh
npm run deploy
```

Builds the site and deploys it as a Cloudflare Worker with static assets.

## License

MIT
