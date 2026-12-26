# MeeCam

Called Meebit Selfie until 2026-12-23; the folder kept its old name.
Live since 2026-12-23 at https://meecam.netlify.app/ (upload `deploy/` by hand on the site's Deploys page to update it).

Take a selfie on your phone and your Meebit's head replaces yours, live in the camera or on a photo. A web page, nothing to install.
Built 2026-12-22 on the Meebit models from [MeebCo/meebits-kit](https://github.com/MeebCo/meebits-kit).

## Run it

From this folder:

    python3 serve.py                  # this Mac: http://localhost:8463
    python3 serve.py --wifi           # also prints an address for phones on the same Wi-Fi
    python3 tools/make_deploy.py      # rebuilds deploy/, the folder to upload to Netlify

Over plain Wi-Fi the phone has no share sheet, so Save shows the picture to press and hold, and no live camera: phones
only allow that on a secure address. The button there says Take a selfie and opens the phone's own camera app. On an https address (Netlify) both work. On this Mac, http://localhost:8463 counts
as secure, so the live camera works there with the Mac's own camera.

Add `?speed` to the address to see how many pictures a second the live camera manages on that phone.

## How it works

| File | What it does |
|---|---|
| `web/src/face.js` | Asks the two workers below for the face and its pose, and for the pixels sorted into hair, skin, clothes and background. Where a browser can't do that in a worker, the page does it itself |
| `web/src/find.js` | Worker that finds the face (MediaPipe) |
| `web/src/meebit.js` | Loads a Meebit by number from the MeebCo CDN and keeps only what hangs on the head bone |
| `web/src/swap.js` | Places the head, reads the light off the face, keeps raised hands in front, adds the shadow |
| `web/src/fill.js` | Paints over the real head and hair with matching patches from the rest of the photo |
| `web/src/live.js` | The live camera: finds the face in every frame, steadies the pose, draws the head, hands one frame to the photo version when the shutter is pressed |
| `web/src/sort.js` | Worker that sorts the pixels (MediaPipe), for photos and for the live view |
| `web/src/masks.js` | Maths on masks, shared by the page and the worker |
| `web/src/app.js` | The screens and buttons: start, live camera, finished photo, choosing a Meebit, drag, pinch, save |
| `web/src/booth.js` | The Meebit's head in small rounded squares, like an old handheld console, on the device's screen when the app opens (#8506 until you pick another), and the small Meebit portraits on the keys |
| `web/src/click.js` | The keys sound like an old cassette player: a clunk down, a lighter clack when let go. Files in `web/sounds/`, cut from the ElevenLabs takes in `tools/sound-takes/` by `tools/cut_audio.mjs` |
| `web/style.css` | The look. `data-state` on `#app` (start, live, busy, result, saved) decides what shows |

The app looks like a small piece of old hardware: a metal plate, a sunken screen and one tray of three keys. The tray and
the screen never move; only the labels change: open the camera, take the photo, save it. Red is the camera, a lit green
key saves, and the lamp marked Ready is on when a face is found. Everything on the plate works, apart from the speaker
holes. It is all CSS (colours and sizes at the top of `style.css`), no pictures. The Meebit number has its own pop-up, which also shows the last eight Meebits used (kept on that device only). Keys on a computer: space takes the
photo, Escape goes back. The phone's back button goes to the first screen.

Handy numbers in `swap.js`: `SIZE` (how big the head is), `CHIN` (where it sits).

The live view is a mirror, the finished photo is not (like the iPhone camera). Every picture is drawn together with the
head that was found in it, so the head never trails behind. The page itself only draws; finding faces and sorting pixels
happen in workers, so buttons and picture keep moving. Slower phones adapt by themselves: the face finder moves to the
graphics chip if that is quicker and agrees (tried out in a worker of its own), then the live picture gets smaller.

What downloads when (`warmUp` in `face.js`): first the Meebit, then the face finder (8 MB with its engine), which is all the
live camera needs, and only then the 16 MB model for hair, skin and clothes. Until that one is there the live view shows the
head without hands in front of it or its shadow on the neck, and a photo waits for it. The screen then says
"Still loading, first time only…".

## Privacy

Photos and the live camera never leave the phone, and the camera is only on while its picture is on screen. All code and models are served from the app itself, and the page's security policy
only allows connections to its own address and `cdn.meebco.com`. MediaPipe normally sends usage statistics to Google;
that upload is removed from our copy (`web/vendor/mediapipe/vision_bundle.mjs`, noted at the top of the file). Keep
that change when updating MediaPipe.

## Rights

The app's page says to use a Meebit you own or have permission to use. Per the kit: public use is noncommercial only;
commercial use needs ownership or a licence from the holder.
MediaPipe is Apache-2.0, three.js is MIT (licences in `web/vendor/`).

## Known limits

- Very long hair on a busy background can leave a soft patch where it was.
- In the live view your own hair shows where the Meebit head doesn't cover it. The finished photo removes it.
- The live camera takes photos, no video. It follows one face at a time.
- The Meebit doesn't copy your expression.
- Visitor Meebits (very rare) are not tested; every other type was.
