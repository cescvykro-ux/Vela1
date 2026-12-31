import type { OHLCV } from '../../src/core/model/ohlcv';
import { VantageBackendProvider } from './market-provider';

export type VantageFrames = Array<{ timeframe: string; bars: OHLCV[] }>;

/** How long a symbol's multi-timeframe frames stay usable before a new set is fetched. */
export const FRAME_CACHE_MS = 60_000;

const provider = new VantageBackendProvider();
const frameCache = new Map<string, { at: number; frames: VantageFrames }>();
const frameRequests = new Map<string, Promise<VantageFrames>>();

/** Bars for one timeframe, or an empty list when the provider cannot answer. */
export async function loadFrame(symbol: string, timeframe: string, limit = 300): Promise<OHLCV[]> {
  try {
    return await provider.getBars(symbol, timeframe, { limit });
  } catch {
    return [];
  }
}

/** Bars for several timeframes at once, in the order asked for. */
export async function loadFrames(symbol: string, timeframes: readonly string[], limit = 300): Promise<VantageFrames> {
  return Promise.all(timeframes.map(async (timeframe) => ({
    timeframe,
    bars: await loadFrame(symbol, timeframe, limit),
  })));
}

/**
 * Frames for one symbol, served from the cache while it is fresh and shared between callers
 * that ask at the same moment. A chart re-render must not cost a full fan-out of history
 * requests, so the cache is keyed by symbol and the refresh window, not by the caller.
 */
export async function loadFramesCached(
  symbol: string,
  timeframes: readonly string[],
  limit = 300,
  maxAgeMs = FRAME_CACHE_MS,
): Promise<VantageFrames> {
  const key = `${symbol}|${limit}|${timeframes.join(',')}`;
  const cached = frameCache.get(key);
  if (cached && Date.now() - cached.at < maxAgeMs) return cached.frames;

  const pending = frameRequests.get(key);
  if (pending) return pending;

  const request = loadFrames(symbol, timeframes, limit)
    .then((frames) => {
      // An all-empty answer is a provider failure, not a fact worth remembering.
      if (frames.some((frame) => frame.bars.length > 0)) frameCache.set(key, { at: Date.now(), frames });
      return frames;
    })
    .finally(() => { frameRequests.delete(key); });
  frameRequests.set(key, request);
  return request;
}
