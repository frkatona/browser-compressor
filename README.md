# Tab Limiter (Chrome Extension)

Browser audio compression on the current tab with a Vital synth-inspired UI

![example animation of UI](example.gif)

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
   - Drag the **center compression area** to set ratio (`1:1` to `20:1`)
   - Use **Bypass** for dry signal
   - Drag dials:
     - **Attack** (`1 ms` to `200 ms`)
     - **Sustain** (`20 ms` to `1.5 s`)
     - **Makeup** (`-12 dB` to `+24 dB`)
4. Watch feedback:
   - Single vertical meter: incoming level
   - Green marker: output level after compression
   - Gain reduction readout/bar: how much the signal is being attenuated
   - CPU Load: estimated audio callback load
   - Underruns: estimated late/overrun callback events
   - Engine: processing path currently in use (`AudioWorklet` preferred)
5. Double-click any control to reset it to default.

## Why Crackling Can Be Tricky

- Browser-side compression can run on different threads and pipelines depending on API availability.
- If processing falls back to `ScriptProcessorNode`, scheduling shares main-thread contention with page rendering and scripts.
- Sites like YouTube change buffering/load dynamically (decode load, ads, overlays), so glitches may be intermittent and hard to reproduce.
- Meter values can disagree with compressor behavior if detector mode and display mode are not aligned.
- Browser APIs do not expose true hardware underrun counters for this graph, so diagnostics are best-effort estimates.

## Notes

- The extension processes `audio` and `video` elements in the page.
- Compression is a custom downward compressor path without auto makeup gain.
- Some protected or special pages (for example `chrome://` URLs) cannot be processed.
- Some cross-origin media configurations may not be wrappable by Web Audio.

## YouTube Compatibility

If YouTube shows unavailable in the popup:

1. Open `chrome://extensions`.
2. Find **Tab Limiter** and open **Details**.
3. Set **Site access** to **On all sites** (or allow `youtube.com`).
4. Reload the YouTube tab.

## to-do
- interpolate or otherwise smooth the movement of the updated audio 
- put threshold, ratio, input, output, etc. values under a hide/reveal arrow
- make the 0 dB and -72 dB text white
- make the "bypass" button fancier
- change the visual distribution of ratio lines to thicken more at the threshold line
