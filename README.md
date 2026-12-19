# NoBrainer YouTube Downloader

A browser extension that downloads YouTube videos and Shorts in the highest quality, ready for video editing. Nothing else to install.

- **Download button** under every video and on Shorts, plus toolbar popup, right-click menu and `Alt+Shift+D`
- **Up to 4K/8K**, including 60 fps
- **Edit-ready MP4 (H.264 + AAC)**: when YouTube only has VP9/AV1 (above 1080p), it converts on your GPU and keeps the resolution and frame rate
- **Original quality** (no re-encode) in MP4 or WebM, and audio as WAV, MP3, M4A or Opus
- **Clip a part**: type start and end, or seek the video and click **Now**. Only that part gets downloaded
- **Custom encode**: pick codec (H.264, H.265, AV1, VP9), resolution, frame rate and bitrate right in the dialog, then save it as a preset
- **Quick presets**, progress for every download, plain-English errors, automatic retries

## Install

### Chrome, Edge, Brave, Opera

1. Download **[NoBrainer-chrome.zip](https://github.com/Grabstertv/NoBrainer-YouTube-Downloader/releases/latest/download/NoBrainer-chrome.zip)** and unzip it.
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and select the unzipped folder.

### Firefox, Zen

Click **[NoBrainer-firefox.xpi](https://github.com/Grabstertv/NoBrainer-YouTube-Downloader/releases/latest/download/NoBrainer-firefox.xpi)**, then **Add**. It's signed by Mozilla.

If the browser downloads the file instead: open `about:addons`, click the gear icon, choose **Install Add-on From File…** and pick it.

## Use

Click **Download** under a video or Short (or the toolbar icon), pick a preset or a format and quality, then press **Download**. Tick **Clip a part** to export only a section.

Settings (gear icon) let you hide the buttons, turn the right-click menu on or off, edit presets, choose the file name and folder, and more.

## Update

The popup tells you when a new version is out. Chrome: download it, replace the old folder, then click reload on `chrome://extensions`. Firefox, Zen: click the new `.xpi`.

## Build from source

```sh
npm install
npm run build          # Chrome  -> .output/chrome-mv3
npm run build:firefox  # Firefox -> .output/firefox-mv2
npm test
```

## License

MIT. Bundles [Mediabunny](https://mediabunny.dev) (MPL-2.0) with LAME and FFmpeg (LGPL), see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Download only content you have the right to use.
