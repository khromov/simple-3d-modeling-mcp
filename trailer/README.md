# Trailer

The product trailer: 40 seconds, 1920×1080, 30 fps, set to `velvet_geometry.mp3` (in the repository's root). It is a three.js scene that is rendered frame by frame, so the video never drops a frame and every render is the same.

```bash
npm run build            # once, in the repository's root: the data comes from its dist/
cd trailer
npm install
npm run data             # models, physics, force test and letters → public/data/
npm run dev              # preview with sound: http://localhost:5330 (space plays, arrows step a frame)
npm run record           # → out/sketchpad-3d-trailer.mp4
npm run web              # small copy and poster for the website → ../docs/trailer.mp4, trailer.jpg
npm run og               # picture for links to the website → ../docs/og.jpg
```

`npm run record` needs Google Chrome and ffmpeg. While working on it:

```bash
node scripts/record.mjs --stills 4.5,15,26           # frames → out/stills/, contact sheet → out/sheet.jpg
node scripts/record.mjs --from 12 --to 18            # a part with sound → out/part.mp4
node scripts/record.mjs --patch 21-28                # render these seconds again, into the finished film
node scripts/build-data.mjs table                    # only one part of the data
```

## What is real

- The stand is `models/phone-stand.scad`. Every step between two versions is evaluated by the project's OpenSCAD engine.
- The drop, the phone and the push come from `src/physics`, played in slow motion.
- Bending, colours, safety factor and verdict come from `src/fea` (PLA, default print settings, 10, 20 and 30 N on the back plate). The bending is exaggerated so that it can be seen, like in the viewer.
- Colours, fonts, icons and panels follow the viewer, simplified.

## Files

| File | |
|---|---|
| `src/film.ts` | the timeline: shots, words and every scene. Start here to change text or timing |
| `src/render.ts` | averages many renders per frame: motion blur, soft shadows, clean edges |
| `src/floor.ts` | the ground whose tiles turn over between scenes |
| `src/stand.ts` | the stand: versions, bending, printed layers |
| `src/type.ts`, `src/cards.ts`, `src/phone.ts` | 3D words, UI panels and the phone |
| `src/og.ts`, `scripts/og.mjs` | the still that links to the website show (`og:image`) |
| `scripts/build-data.mjs`, `scripts/record.mjs` | data and recording |

The track runs at 120 BPM and its drop is 8.122 s in. The film starts 4.122 s into the track, so the drop falls on 4.0 s and every scene starts on a bar.
