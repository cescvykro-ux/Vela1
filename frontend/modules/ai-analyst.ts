import type { VelaWorkspace } from '../../src/workspace';
import {
  VANTAGE_MTF_TIMEFRAMES,
  analyzeVantageBias,
  analyzeVantageContext,
  analyzeVantageIctLevels,
  analyzeVantageSessions,
  analyzeVantageStructure,
  buildVantageSetup,
  captureVantageContext,
  type VantageAnalysis,
  type VantageIctLevels,
  type VantageMultiTimeframeBias,
  type VantageSessionRange,
  type VantageStructure,
  type VantageTradeSetup,
} from '../../src/vantage';
import { loadFramesCached } from './market-data';

export interface VantageLayerState {
  structure: boolean;
  liquidity: boolean;
  setup: boolean;
  ict: boolean;
}

export interface VantageAnalystSnapshot {
  symbol: string;
  timeframe: string;
  analysis: VantageAnalysis;
  structure: VantageStructure;
  ict: VantageIctLevels;
  sessions: VantageSessionRange[];
  bias: VantageMultiTimeframeBias;
  setup: VantageTradeSetup;
}

const PAPER_BALANCE = 100_000;
const PAPER_RISK_PERCENT = 1;

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character] ?? character);
}

function price(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return value.toLocaleString(undefined, { maximumFractionDigits: 6 });
}

const LAYER_LABELS: Array<{ key: keyof VantageLayerState; label: string }> = [
  { key: 'structure', label: 'Structure' },
  { key: 'liquidity', label: 'Liquidity' },
  { key: 'setup', label: 'Setup' },
  { key: 'ict', label: 'ICT levels' },
];

export class VantageAiAnalyst {
  snapshot: VantageAnalystSnapshot | null = null;
  /** The market the panel is currently describing — analysis or the no-data state. */
  private paintedMarket: { symbol: string; timeframe: string } | null = null;
  /** Bumped by every render and every market change; a superseded render never paints. */
  private renderId = 0;

  constructor(
    private readonly host: HTMLElement,
    private readonly getWorkspace: () => VelaWorkspace,
    private readonly options: { layers: VantageLayerState; onLayersChanged: () => void },
  ) {}

  /**
   * Drops an analysis that belongs to another market, before anything is fetched. The chart
   * blanks its candles the moment its market identity changes, so a snapshot built from them
   * describes a series the chart no longer shows: a symbol the provider rejects would keep
   * the previous market's bias and multi-timeframe table on screen until its empty answer
   * settles — or forever, when the load parks. A reload of the SAME market is left alone.
   */
  syncToChart(): void {
    const chart = this.getWorkspace().active.chart;
    const symbol = chart.market.symbol ?? 'BTCUSDT';
    const timeframe = chart.market.timeframe ?? '—';
    if (this.dropStaleSnapshot(symbol, timeframe, chart.data.resolve(symbol)?.provider ?? null)) {
      this.renderId += 1; // a render still waiting on the old market's frames must not repaint it
    }
  }

  async render(): Promise<void> {
    const chart = this.getWorkspace().active.chart;
    const context = captureVantageContext(chart, { bars: 500 });
    const symbol = context.market.symbol ?? 'BTCUSDT';
    const timeframe = context.market.timeframe ?? '—';
    const renderId = ++this.renderId;

    this.dropStaleSnapshot(symbol, timeframe, context.resolvedProvider);

    if (context.latest === null) {
      // The analyst reads the active chart's own bars. When it has none, fetching this
      // symbol elsewhere would report a bias the chart itself cannot show.
      this.snapshot = null;
      this.paintUnavailable(symbol, timeframe, context.resolvedProvider);
      this.options.onLayersChanged();
      return;
    }

    const analysis = analyzeVantageContext(context);
    const structure = analyzeVantageStructure(context.bars);
    const ict = analyzeVantageIctLevels(context.bars);
    const sessions = analyzeVantageSessions(context.bars);
    const frames = await loadFramesCached(symbol, VANTAGE_MTF_TIMEFRAMES, 200);
    // The chart may have moved to another market while these frames were in flight; a newer
    // render, or the market change itself, owns the panel from here on.
    if (renderId !== this.renderId || !this.isCurrentMarket(symbol, timeframe)) return;
    const bias = analyzeVantageBias(frames);
    const setup = buildVantageSetup(structure, {
      price: context.latest?.close ?? 0,
      atr: analysis.volatility.atr,
      bias: bias.bias,
      accountBalance: PAPER_BALANCE,
      riskPercent: PAPER_RISK_PERCENT,
    });

    this.snapshot = { symbol, timeframe, analysis, structure, ict, sessions, bias, setup };
    this.paint();
    this.options.onLayersChanged();
  }

  /**
   * Clears the panel when the market it describes is no longer the chart's. Returns whether
   * anything was dropped, so a caller can retire the renders still in flight for it.
   */
  private dropStaleSnapshot(symbol: string, timeframe: string, provider: string | null): boolean {
    const painted = this.paintedMarket;
    if (painted && painted.symbol === symbol && painted.timeframe === timeframe) return false;
    if (!painted && !this.snapshot) return false; // nothing on screen yet
    this.snapshot = null;
    this.paintUnavailable(symbol, timeframe, provider);
    this.options.onLayersChanged();
    return true;
  }

  private isCurrentMarket(symbol: string, timeframe: string): boolean {
    const market = this.getWorkspace().active.chart.market;
    return (market.symbol ?? 'BTCUSDT') === symbol && (market.timeframe ?? '—') === timeframe;
  }

  private paintUnavailable(symbol: string, timeframe: string, provider: string | null): void {
    this.paintedMarket = { symbol, timeframe };
    // No provider at all is a dead end; a registered provider with no bars yet is a chart
    // that is still loading (or whose source came back empty).
    const state = provider === null ? 'NO MARKET DATA' : 'AWAITING BARS';
    const source = provider === null
      ? 'No registered provider can serve this symbol.'
      : `The ${escapeHtml(provider)} chart has not painted its bars yet.`;
    this.host.innerHTML = `
      <div class="analyst-head">
        <div>
          <div class="analyst-symbol">${escapeHtml(symbol)} · ${escapeHtml(timeframe)}</div>
          <div class="analyst-bias neutral">${state}</div>
        </div>
        <div class="analyst-price">—</div>
      </div>
      <p class="panel-message">The analyst reads the active chart's own bars, and this chart has none. ${source} No bias, structure or multi-timeframe table is shown until the chart loads.</p>`;
  }

  private paint(): void {
    const snapshot = this.snapshot;
    if (!snapshot) return;
    const { analysis, structure, ict, sessions, bias, setup, symbol, timeframe } = snapshot;
    this.paintedMarket = { symbol, timeframe };
    const biasClass = bias.bias === 'bullish' ? 'bull' : bias.bias === 'bearish' ? 'bear' : 'neutral';
    const setupClass = setup.direction === 'long' ? 'bull' : setup.direction === 'short' ? 'bear' : 'neutral';

    this.host.innerHTML = `
      <div class="analyst-head">
        <div>
          <div class="analyst-symbol">${escapeHtml(symbol)} · ${escapeHtml(timeframe)}</div>
          <div class="analyst-bias ${biasClass}">${bias.bias.toUpperCase()} bias · score ${bias.score.toFixed(0)}</div>
        </div>
        <div class="analyst-price">${price(this.price())}</div>
      </div>
      <div class="metric-grid">
        <div class="metric"><div class="metric-label">Structure</div><div class="metric-value">${structure.trend}</div></div>
        <div class="metric"><div class="metric-label">ATR</div><div class="metric-value">${price(analysis.volatility.atr)}</div></div>
        <div class="metric"><div class="metric-label">RSI 14</div><div class="metric-value">${analysis.technical.rsi14 === null ? '—' : analysis.technical.rsi14.toFixed(1)}</div></div>
        <div class="metric"><div class="metric-label">Range</div><div class="metric-value">${structure.range ? structure.range.position : '—'}</div></div>
      </div>

      <div class="layer-row">
        ${LAYER_LABELS.map((layer) => `
          <button class="layer-toggle ${this.options.layers[layer.key] ? 'active' : ''}" type="button" data-layer="${layer.key}">
            ${layer.label}
          </button>`).join('')}
      </div>

      <section class="analyst-block">
        <h3>Trade setup</h3>
        ${setup.valid
          ? `<div class="setup-head ${setupClass}">
              <span class="setup-side">${setup.direction.toUpperCase()}</span>
              <span class="setup-rr">R:R ${setup.riskReward === null ? '—' : setup.riskReward.toFixed(2)}</span>
            </div>
            <table class="data-table setup-table"><tbody>
              <tr><th>Entry</th><td>${price(setup.entry)}</td></tr>
              <tr><th>Stop</th><td>${price(setup.stop)}</td></tr>
              ${setup.targets.map((target) => `<tr><th>${target.label}</th><td>${price(target.price)} <span class="muted">${escapeHtml(target.basis)}</span></td></tr>`).join('')}
              <tr><th>Size</th><td>${setup.sizing?.units === null || setup.sizing === null ? '—' : `${setup.sizing.units.toLocaleString(undefined, { maximumFractionDigits: 4 })} units`} <span class="muted">on ${PAPER_BALANCE.toLocaleString()} at ${PAPER_RISK_PERCENT}% risk</span></td></tr>
            </tbody></table>
            <ul class="evidence">${setup.evidence.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>
            <p class="panel-message">${setup.scenarios.immediate}<br>${setup.scenarios.confirmation}</p>`
          : `<p class="panel-message">No setup: ${setup.scenarios.noTrade.map(escapeHtml).join(' ')}</p>`}
      </section>

      <section class="analyst-block">
        <h3>Multi-timeframe</h3>
        <table class="data-table mtf-table"><thead><tr><th>TF</th><th>Trend</th><th>Break</th><th>RSI</th><th>Chg</th></tr></thead><tbody>
          ${bias.frames.map((frame) => `
            <tr>
              <td>${escapeHtml(frame.timeframe)}</td>
              <td class="${frame.trend === 'bullish' ? 'bull' : frame.trend === 'bearish' ? 'bear' : ''}">${frame.trend}</td>
              <td>${frame.lastEvent ? `${frame.lastEvent.kind.toUpperCase()} ${frame.lastEvent.direction === 'bullish' ? '↑' : '↓'}` : '—'}</td>
              <td>${frame.rsi14 === null ? '—' : frame.rsi14.toFixed(0)}</td>
              <td class="${frame.changePercent >= 0 ? 'bull' : 'bear'}">${frame.changePercent >= 0 ? '+' : ''}${frame.changePercent.toFixed(2)}%</td>
            </tr>`).join('')}
        </tbody></table>
        <ul class="evidence">${bias.summary.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>
      </section>

      <section class="analyst-block">
        <h3>Structure events</h3>
        ${structure.events.length === 0
          ? '<p class="panel-message">No break of structure in the captured bars.</p>'
          : `<ul class="evidence">${structure.events.slice(-6).reverse().map((event) =>
              `<li><strong class="${event.direction === 'bullish' ? 'bull' : 'bear'}">${event.kind.toUpperCase()} ${event.direction}</strong> through ${price(event.level)}</li>`).join('')}</ul>`}
        <p class="panel-message">${structure.orderBlocks.length} order blocks · ${structure.fairValueGaps.length} fair value gaps · ${structure.liquidity.length} liquidity pools</p>
      </section>

      <section class="analyst-block">
        <h3>ICT levels</h3>
        <table class="data-table"><tbody>
          <tr><th>PDH / PDL</th><td>${price(ict.previousDay?.high)} / ${price(ict.previousDay?.low)}</td></tr>
          <tr><th>PWH / PWL</th><td>${price(ict.previousWeek?.high)} / ${price(ict.previousWeek?.low)}</td></tr>
          <tr><th>Day open</th><td>${price(ict.dayOpen)}</td></tr>
          <tr><th>Opening gap</th><td>${price(ict.openingGap)}</td></tr>
        </tbody></table>
        <p class="panel-message">Sessions in ${escapeHtml(ict.timezone)}${sessions.length === 0 ? '' : `: ${sessions.map((session) => `${escapeHtml(session.name)} ${price(session.low)}–${price(session.high)}${session.active ? ' (live)' : ''}`).join(' · ')}`}</p>
      </section>

      <p class="panel-message"><strong>Limitations</strong><br>${analysis.limitations.map(escapeHtml).join('<br>')}</p>
    `;

    this.host.querySelectorAll<HTMLButtonElement>('[data-layer]').forEach((button) => {
      button.addEventListener('click', () => {
        const key = button.dataset.layer as keyof VantageLayerState;
        this.options.layers[key] = !this.options.layers[key];
        button.classList.toggle('active', this.options.layers[key]);
        this.options.onLayersChanged();
      });
    });
  }

  private price(): number | null {
    const last = this.getWorkspace().active.chart.bars(1)[0];
    return last?.close ?? null;
  }
}
