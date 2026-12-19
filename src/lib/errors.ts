import type { FriendlyError } from './types';

/** Error with a stable code that maps to a friendly explanation. */
export class AppError extends Error {
  constructor(
    public code: ErrorCode,
    message?: string,
    public detail?: string,
    public retryable = false,
  ) {
    super(message ?? code);
    this.name = 'AppError';
  }
}

export type ErrorCode =
  | 'INVALID_URL'
  | 'NETWORK'
  | 'OFFLINE'
  | 'BOT_CHECK'
  | 'AGE_RESTRICTED'
  | 'PRIVATE'
  | 'MEMBERS_ONLY'
  | 'UNAVAILABLE'
  | 'REGION_BLOCKED'
  | 'LIVE'
  | 'UPCOMING'
  | 'DRM'
  | 'NO_FORMATS'
  | 'FORBIDDEN'
  | 'THROTTLED'
  | 'EXPIRED'
  | 'SIZE_MISMATCH'
  | 'CODEC_UNSUPPORTED'
  | 'ENCODER_FAILED'
  | 'OUT_OF_MEMORY'
  | 'SAVE_FAILED'
  | 'CANCELED'
  | 'UNKNOWN';

const TABLE: Record<ErrorCode, Omit<FriendlyError, 'code' | 'detail'>> = {
  INVALID_URL: {
    title: 'Not a YouTube video',
    message: "That link doesn't point to a YouTube video.",
    hint: 'Open a video or Short and try again.',
    retryable: false,
  },
  NETWORK: {
    title: 'Connection problem',
    message: "Couldn't reach YouTube.",
    hint: 'Check your internet connection, then press Retry.',
    retryable: true,
  },
  OFFLINE: {
    title: "You're offline",
    message: 'The connection dropped during the download.',
    hint: 'Reconnect and press Retry. Finished parts are reused.',
    retryable: true,
  },
  BOT_CHECK: {
    title: 'YouTube wants a bot check',
    message: 'YouTube is asking this connection to confirm it is not a bot.',
    hint: 'Play any video on youtube.com for a few seconds, then press Retry. A VPN can cause this.',
    retryable: true,
  },
  AGE_RESTRICTED: {
    title: 'Age-restricted video',
    message: 'YouTube only serves this video to signed-in adult accounts.',
    hint: 'Age-restricted videos cannot be downloaded right now.',
    retryable: false,
  },
  PRIVATE: {
    title: 'Private video',
    message: 'This video is private.',
    retryable: false,
  },
  MEMBERS_ONLY: {
    title: 'Members-only video',
    message: "This video is only for the channel's members.",
    retryable: false,
  },
  UNAVAILABLE: {
    title: 'Video unavailable',
    message: 'YouTube says this video is unavailable. It may have been removed.',
    retryable: false,
  },
  REGION_BLOCKED: {
    title: 'Blocked in your country',
    message: "The uploader hasn't made this video available in your country.",
    retryable: false,
  },
  LIVE: {
    title: 'Live stream in progress',
    message: 'Live streams can be downloaded after they end.',
    hint: 'Come back when the stream is over.',
    retryable: false,
  },
  UPCOMING: {
    title: 'Not released yet',
    message: 'This is a premiere or scheduled stream that has not started.',
    retryable: false,
  },
  DRM: {
    title: 'Protected content',
    message: 'This video is DRM-protected (movies, TV shows, some music). It cannot be downloaded.',
    retryable: false,
  },
  NO_FORMATS: {
    title: 'No downloadable streams',
    message: "YouTube didn't return any streams this extension can use.",
    hint: 'Press Retry. If it keeps failing, YouTube may have changed something. Check for an extension update.',
    retryable: true,
  },
  FORBIDDEN: {
    title: 'YouTube refused the download',
    message: 'YouTube blocked the download links (HTTP 403), even after fresh links and several retries.',
    hint: 'Wait a minute and press Retry. If it keeps happening, check for an extension update.',
    retryable: true,
  },
  THROTTLED: {
    title: 'Too many requests',
    message: 'YouTube is rate-limiting this connection (HTTP 429).',
    hint: 'Wait a few minutes, then press Retry.',
    retryable: true,
  },
  EXPIRED: {
    title: 'Download link expired',
    message: "The video links expired and couldn't be refreshed.",
    hint: 'Press Retry to fetch new links.',
    retryable: true,
  },
  SIZE_MISMATCH: {
    title: 'Incomplete download',
    message: "YouTube sent less data than expected and resuming didn't fix it.",
    hint: 'Press Retry.',
    retryable: true,
  },
  CODEC_UNSUPPORTED: {
    title: "Your browser can't convert this video",
    message: "This browser can't decode or encode the codecs needed for this conversion.",
    hint: 'Pick "MP4 · Original codec" or a lower quality (1080p and below never need converting).',
    retryable: false,
  },
  ENCODER_FAILED: {
    title: 'Conversion failed',
    message: 'The video encoder stopped with an error while converting.',
    hint: 'Try again, or choose "MP4 · Original codec" to skip conversion. Closing other GPU-heavy tabs can help.',
    retryable: true,
  },
  OUT_OF_MEMORY: {
    title: 'Not enough memory',
    message: 'The browser ran out of memory while building the file.',
    hint: 'Close some tabs, pick a lower quality, or download a shorter clip.',
    retryable: true,
  },
  SAVE_FAILED: {
    title: "Couldn't save the file",
    message: 'The browser refused to save the file.',
    hint: 'Check free disk space and your download folder settings, then press Retry.',
    retryable: true,
  },
  CANCELED: {
    title: 'Canceled',
    message: 'The download was canceled.',
    retryable: true,
  },
  UNKNOWN: {
    title: 'Something went wrong',
    message: 'An unexpected error occurred.',
    hint: 'Press Retry. If it keeps failing, open an issue on GitHub with the details below.',
    retryable: true,
  },
};

export function toFriendly(err: unknown): FriendlyError {
  if (err instanceof AppError) {
    const base = TABLE[err.code] ?? TABLE.UNKNOWN;
    if (err.code === 'CODEC_UNSUPPORTED' && err.message !== err.code)
      return { code: err.code, ...base, message: err.message, hint: 'Change the codec or size under Custom encode, or turn Custom encode off.', detail: err.detail };
    return {
      code: err.code,
      ...base,
      message: err.code === 'UNKNOWN' || err.code === 'UNAVAILABLE' ? err.message || base.message : base.message,
      detail: err.detail ?? (err.message !== err.code ? err.message : undefined),
    };
  }
  const e = err as { name?: string; message?: string };
  const msg = e?.message ?? String(err);
  if (e?.name === 'AbortError' || e?.name === 'ConversionCanceledError') return toFriendly(new AppError('CANCELED'));
  if (/out of memory|allocation failed|Array buffer allocation|RangeError: (Invalid typed array length|Array buffer)/i.test(msg))
    return toFriendly(new AppError('OUT_OF_MEMORY', undefined, msg));
  if (/Failed to fetch|NetworkError|network error|ERR_/i.test(msg)) return toFriendly(new AppError('NETWORK', undefined, msg));
  if (/codec|decoder|encoder|VideoEncoder|VideoDecoder|not supported/i.test(msg))
    return toFriendly(new AppError('ENCODER_FAILED', undefined, msg));
  return { code: 'UNKNOWN', ...TABLE.UNKNOWN, detail: msg };
}

/** Maps YouTube playabilityStatus to an AppError (or null when playable). */
export function playabilityError(ps: { status?: string; reason?: string; messages?: string[]; errorScreen?: unknown } | undefined): AppError | null {
  if (!ps || ps.status === 'OK') return null;
  const reason = [ps.reason, ...(ps.messages ?? [])].filter(Boolean).join(' ');
  const r = reason.toLowerCase();
  if (r.includes('not a bot') || r.includes('confirm you')) return new AppError('BOT_CHECK', undefined, reason, true);
  if (ps.status === 'LOGIN_REQUIRED' && (r.includes('age') || r.includes('inappropriate')))
    return new AppError('AGE_RESTRICTED', undefined, reason);
  if (r.includes('private')) return new AppError('PRIVATE', undefined, reason);
  if (r.includes('member')) return new AppError('MEMBERS_ONLY', undefined, reason);
  if (r.includes('country') || r.includes('not available in your')) return new AppError('REGION_BLOCKED', undefined, reason);
  if (ps.status === 'LIVE_STREAM_OFFLINE' || r.includes('premiere') || r.includes('scheduled'))
    return new AppError('UPCOMING', undefined, reason);
  if (r.includes('age')) return new AppError('AGE_RESTRICTED', undefined, reason);
  if (ps.status === 'LOGIN_REQUIRED') return new AppError('BOT_CHECK', undefined, reason, true);
  return new AppError('UNAVAILABLE', reason || undefined, reason);
}
