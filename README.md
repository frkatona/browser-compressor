# FRK Compressor (Chrome Extension)

Browser audio compression on the current tab with a Vital synth-inspired UI

![example animation of UI](example.png)

## Load in Chrome

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked**.
4. Select this folder
5. Check the browser for the extension icon and enable it on a page with audio media

## Use

1. Open a page that plays audio/video.
2. Click the extension icon to open the UI.
3. Drag controls in the meter:
   - Drag the **red horizontal line** up/down to set threshold (`-72` to `0 dB`)
   - Drag the **compression ladder** to set ratio (`1:1` to `20:1`)
   - Use **Bypass** for dry signal
   - Drag dials:
     - **Attack** (`1 ms` to `200 ms`)
     - **Sustain** (`20 ms` to `1.5 s`)
     - **Makeup** (`-12 dB` to `+24 dB`)
   
Double-click any control to reset it to default.

## Notes

- The extension processes `audio` and `video` elements in the page.
- Compression is a custom downward compressor path without auto makeup gain.
- Some protected or special pages (for example `chrome://` URLs) cannot be processed.
- Some cross-origin media configurations may not be wrappable by Web Audio.

## to-do
- interpolate or otherwise smooth the movement of the updated audio 
