import type { ProviderSettings } from './config';

/** Rough token estimate (≈4 chars per token); used only for limits before a call. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export function estimateCostUsd(s: ProviderSettings, inputTokens: number, outputTokens: number): number | null {
  if (!s.pricing) return null;
  return (inputTokens * s.pricing.inputPerMTok + outputTokens * s.pricing.outputPerMTok) / 1_000_000;
}

export interface UsageTotals { requests: number; inputTokens: number; outputTokens: number; estimatedCostUsd: number; unknownCost: number }

/** In-memory usage totals per provider. No request content is ever stored. */
export class UsageTracker {
  private totals = new Map<string, UsageTotals>();
  record(provider: string, input: number | null, output: number | null, cost: number | null) {
    const t = this.totals.get(provider) ?? { requests: 0, inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0, unknownCost: 0 };
    t.requests++;
    t.inputTokens += input ?? 0;
    t.outputTokens += output ?? 0;
    if (cost === null) t.unknownCost++; else t.estimatedCostUsd += cost;
    this.totals.set(provider, t);
  }
  snapshot(): Record<string, UsageTotals> {
    return Object.fromEntries([...this.totals].map(([k, v]) => [k, { ...v }]));
  }
}
