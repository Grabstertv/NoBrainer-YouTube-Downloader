import { readdirSync, statSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { defineConfig } from 'wxt';

function listFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = resolve(dir, name);
    return statSync(p).isDirectory() ? listFiles(p) : [p];
  });
}

// https://wxt.dev/api/config.html
export default defineConfig({
  srcDir: 'src',
  hooks: {
    // Ship the encoder workers as real files (blob: workers are blocked by Firefox's extension CSP).
    'build:publicAssets': (_wxt, assets) => {
      for (const pkg of ['mp3-encoder', 'aac-encoder']) {
        assets.push({
          absoluteSrc: resolve(`node_modules/@mediabunny/${pkg}/dist/bundles/mediabunny-${pkg}.worker.js`),
          relativeDest: `workers/${pkg}.worker.js`,
        });
        // License texts of the bundled codec libraries (LAME, FFmpeg) and Mediabunny itself.
        const base = resolve(`node_modules/@mediabunny/${pkg}`);
        for (const file of listFiles(resolve(base, 'licenses'))) {
          assets.push({ absoluteSrc: file, relativeDest: `licenses/${pkg}/${relative(resolve(base, 'licenses'), file).replace(/\\/g, '/')}` });
        }
      }
      assets.push({ absoluteSrc: resolve('node_modules/mediabunny/LICENSE'), relativeDest: 'licenses/mediabunny/LICENSE' });
    },
  },
  manifest: ({ browser }) => {
    const firefox = browser === 'firefox';
    return {
      name: 'NoBrainer YouTube Downloader',
      short_name: 'NoBrainer',
      description:
        'Download YouTube videos and Shorts in the highest quality. Edit-ready MP4, audio, clips. No extra software.',
      permissions: [
        'storage',
        'downloads',
        'contextMenus',
        'notifications',
        'declarativeNetRequestWithHostAccess',
        ...(firefox ? [] : ['offscreen']),
      ],
      host_permissions: [
        '*://*.youtube.com/*',
        '*://*.googlevideo.com/*',
        '*://*.youtube-nocookie.com/*',
        '*://youtu.be/*',
        '*://i.ytimg.com/*',
      ],
      // WebAssembly is needed for the MP3 encoder (and AAC on browsers without a native encoder).
      content_security_policy: firefox
        ? "script-src 'self' 'wasm-unsafe-eval'; object-src 'self';"
        : { extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self';" },
      action: { default_icon: { 16: '/icon/16.png', 32: '/icon/32.png', 48: '/icon/48.png' }, default_title: 'NoBrainer Downloader' },
      commands: {
        'download-current': {
          suggested_key: { default: 'Alt+Shift+D' },
          description: 'Download the current video with your default preset',
        },
      },
      ...(firefox
        ? {
            browser_specific_settings: {
              gecko: {
                id: 'nobrainer-youtube-downloader@grabstertv',
                strict_min_version: '140.0',
                // Required by addons.mozilla.org for signing. Nothing is collected or sent anywhere.
                data_collection_permissions: { required: ['none'] },
              } as Record<string, unknown>,
            },
          }
        : { minimum_chrome_version: '116' }),
    };
  },
});
