import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OHLCV } from '../src/core/model/ohlcv';
import { VantageAiAnalyst } from '../frontend/modules/ai-analyst';
import { loadFramesCached } from '../frontend/modules/market-data';
import { fetchWatchlistTickers } from '../frontend/modules/trading-intelligence';
import { VANTAGE_MTF_TIMEFRAMES } from '../src/vantage';

describe('VANTAGE trading intelligence', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps only successful live ticker responses', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('BTCUSDT')) {
        return new Response(JSON.stringify({
          symbol: 'BTCUSDT',
          price: 50000,
          bid: 49999,
          ask: 50001,
          change: 100,
          changePercent: 0.2,
          volume: 1000,
          high: 51000,
          low: 49000,
          updatedAt: 123,
        }), { status: 200 });
      }
      return new Response('', { status: 502 });
    }));

    const tickers = await fetchWatchlistTickers(['BTCUSDT', 'ETHUSDT']);

    expect(tickers).toHaveLength(1);
    expect(tickers[0]?.symbol).toBe('BTCUSDT');
    expect(tickers[0]?.price).toBe(50000);
  });
});

function makeBars(count: number): OHLCV[] {
  return Array.from({ length: count }, (_, index) => ({
    time: 1_700_000_000_000 + index * 3_600_000,
    open: 100 + index,
    high: 101 + index,
    low: 99 + index,
    close: 100.5 + index,
    volume: 10 + index,
  }));
}

function historyFetch(calls: string[]): typeof fetch {
  return (async (input: string | URL | Request) => {
    calls.push(String(input));
    return new Response(JSON.stringify({ bars: makeBars(40) }), { status: 200 });
  }) as typeof fetch;
}

/** The chart surface the analyst reads — only what captureVantageContext touches. */
function chartStub(bars: OHLCV[], symbol: string): { active: { chart: Record<string, unknown> } } {
  const chart: Record<string, unknown> = {
    bars: (limit?: number) => (limit ? bars.slice(-limit) : bars),
    market: { symbol, timeframe: '60' },
    data: { resolve: () => (bars.length > 0 ? { provider: 'vantage' } : null) },
    symbolFacts: () => ({}),
    getVisibleRange: () => ({ from: 0, to: 0 }),
    replay: { state: {} },
    indicators: () => [],
    drawings: { all: () => [] },
    inspect: () => ({}),
    renderer: { dataWindowReadout: () => ({}) },
  };
  return { active: { chart } };
}

function hostStub(): { innerHTML: string; querySelectorAll: () => [] } {
  return { innerHTML: '', querySelectorAll: () => [] };
}

function analystFor(host: unknown, workspace: unknown): VantageAiAnalyst {
  return new VantageAiAnalyst(
    host as HTMLElement,
    () => workspace as never,
    { layers: { structure: false, liquidity: false, setup: false, ict: false }, onLayersChanged: () => {} },
  );
}

describe('VANTAGE analyst refresh', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('serves repeated multi-timeframe requests for one symbol from the cache', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', historyFetch(calls));

    await loadFramesCached('CACHETEST', VANTAGE_MTF_TIMEFRAMES, 200);
    const first = calls.length;
    await loadFramesCached('CACHETEST', VANTAGE_MTF_TIMEFRAMES, 200);
    await loadFramesCached('CACHETEST', VANTAGE_MTF_TIMEFRAMES, 200);

    expect(first).toBe(VANTAGE_MTF_TIMEFRAMES.length);
    expect(calls.length).toBe(first);
  });

  it('shares one in-flight fetch set between callers asking at the same moment', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', historyFetch(calls));

    await Promise.all([
      loadFramesCached('DEDUPETEST', VANTAGE_MTF_TIMEFRAMES, 200),
      loadFramesCached('DEDUPETEST', VANTAGE_MTF_TIMEFRAMES, 200),
    ]);

    expect(calls.length).toBe(VANTAGE_MTF_TIMEFRAMES.length);
  });

  it('does not remember a provider answer that came back empty', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', (async (input: string | URL | Request) => {
      calls.push(String(input));
      return new Response(JSON.stringify({ bars: [] }), { status: 200 });
    }) as typeof fetch);

    await loadFramesCached('EMPTYTEST', VANTAGE_MTF_TIMEFRAMES, 200);
    const first = calls.length;
    await loadFramesCached('EMPTYTEST', VANTAGE_MTF_TIMEFRAMES, 200);

    expect(calls.length).toBe(first * 2);
  });

  it('refetches for a different symbol instead of reusing another symbol\'s frames', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', historyFetch(calls));

    await loadFramesCached('SYMA', VANTAGE_MTF_TIMEFRAMES, 200);
    const first = calls.length;
    await loadFramesCached('SYMB', VANTAGE_MTF_TIMEFRAMES, 200);

    expect(calls.length).toBe(first * 2);
  });

  it('renders the analyst twice for one symbol without a second fan-out of history requests', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', historyFetch(calls));
    const host = hostStub();
    const analyst = analystFor(host, chartStub(makeBars(300), 'RENDERTEST'));

    await analyst.render();
    const first = calls.length;
    await analyst.render();

    expect(first).toBe(VANTAGE_MTF_TIMEFRAMES.length);
    expect(calls.length).toBe(first);
    expect(analyst.snapshot?.symbol).toBe('RENDERTEST');
    expect(host.innerHTML).toContain('RENDERTEST');
  });

  it('shows no bias or multi-timeframe table when the active chart has no bars', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', historyFetch(calls));
    const host = hostStub();
    const analyst = analystFor(host, chartStub([], 'UNSERVED'));

    await analyst.render();

    expect(calls).toHaveLength(0);
    expect(analyst.snapshot).toBeNull();
    expect(host.innerHTML).toContain('NO MARKET DATA');
    expect(host.innerHTML).not.toContain('Multi-timeframe');
  });

  it('clears the previous market\'s bias and table as soon as the chart switches market', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', historyFetch(calls));
    const host = hostStub();
    const workspace = chartStub(makeBars(300), 'SERVED');
    const chart = workspace.active.chart;
    const analyst = analystFor(host, workspace);
    await analyst.render();
    expect(host.innerHTML).toContain('Multi-timeframe');
    expect(host.innerHTML).toMatch(/BEARISH|BULLISH|NEUTRAL/);

    // The switch: the chart takes the new identity, blanks its candles and parks the load.
    (chart.market as { symbol: string }).symbol = 'UNSERVED';
    chart.bars = () => [];
    const fetches = calls.length;
    analyst.syncToChart();

    expect(analyst.snapshot).toBeNull();
    expect(host.innerHTML).not.toContain('Multi-timeframe');
    expect(host.innerHTML).not.toMatch(/BEARISH|BULLISH|NEUTRAL/);
    expect(host.innerHTML).toContain('UNSERVED');
    expect(calls.length).toBe(fetches); // cleared without a fetch
  });

  it('keeps the analysis when the same market reloads', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', historyFetch(calls));
    const host = hostStub();
    const analyst = analystFor(host, chartStub(makeBars(300), 'STABLE'));
    await analyst.render();
    const painted = host.innerHTML;

    analyst.syncToChart(); // a reload of the market already on screen

    expect(analyst.snapshot?.symbol).toBe('STABLE');
    expect(host.innerHTML).toBe(painted);
  });

  it('does not repaint a superseded render whose frames land after the chart moved on', async () => {
    vi.stubGlobal('fetch', historyFetch([]));
    const host = hostStub();
    const workspace = chartStub(makeBars(300), 'SUPERSEDA');
    const chart = workspace.active.chart;
    const analyst = analystFor(host, workspace);
    await analyst.render();
    expect(host.innerHTML).toContain('SUPERSEDA');

    // The next market's frames hang while the chart moves on once more.
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    vi.stubGlobal('fetch', (async (input: string | URL | Request) => {
      await gate;
      return historyFetch([])(input);
    }) as typeof fetch);
    (chart.market as { symbol: string }).symbol = 'SUPERSEDEB';
    const pending = analyst.render();
    (chart.market as { symbol: string }).symbol = 'SUPERSEDEC';
    chart.bars = () => [];
    analyst.syncToChart();
    release();
    await pending;

    expect(analyst.snapshot).toBeNull();
    expect(host.innerHTML).not.toContain('Multi-timeframe');
    expect(host.innerHTML).not.toContain('SUPERSEDEB');
    expect(host.innerHTML).toContain('SUPERSEDEC');
  });

  it('waits for a registered provider\'s bars instead of reporting the symbol unserved', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', historyFetch(calls));
    const host = hostStub();
    const workspace = chartStub([], 'LOADING');
    (workspace.active.chart.data as { resolve: () => unknown }).resolve = () => ({ provider: 'vantage' });
    const analyst = analystFor(host, workspace);

    await analyst.render();

    expect(calls).toHaveLength(0);
    expect(host.innerHTML).toContain('AWAITING BARS');
    expect(host.innerHTML).not.toContain('NO MARKET DATA');
  });
});
