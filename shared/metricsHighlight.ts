import type { RunCellView } from "./runEvents";
import type { CaseModelRunResult, SpeedMetrics, VisualRunAttempt } from "./types";

export interface BestMetrics {
  ttft: number;
  decode: number;
  prefill: number;
  total: number;
  memory: number;
  ttftComparable: boolean;
  decodeComparable: boolean;
  prefillComparable: boolean;
  totalComparable: boolean;
  memoryComparable: boolean;
}

export interface MetricHighlights {
  hotTtft: boolean;
  hotDecode: boolean;
  hotPrefill: boolean;
  hotTotal: boolean;
  hotMemory: boolean;
}

export type HighlightCandidateCell = Pick<CaseModelRunResult, "modelId" | "status" | "metrics">;

/**
 * Compute per-metric winners across completed comparison cells.
 * Lower is better for TTFT, total duration, and local memory delta;
 * higher is better for decode and prefill throughput.
 */
export function computeBestMetrics(
  cells: ReadonlyArray<HighlightCandidateCell>,
  locals: Readonly<Record<string, boolean | undefined>>,
): BestMetrics {
  let ttft = Number.POSITIVE_INFINITY;
  let decode = -1;
  let prefill = -1;
  let total = Number.POSITIVE_INFINITY;
  let memory = Number.POSITIVE_INFINITY;

  const ttftModels = new Set<string>();
  const decodeModels = new Set<string>();
  const prefillModels = new Set<string>();
  const totalModels = new Set<string>();
  const memoryModels = new Set<string>();

  for (const cell of cells) {
    if (cell.status !== "completed" || !cell.metrics) continue;
    const metrics = cell.metrics;
    if (metrics.ttftMs != null && Number.isFinite(metrics.ttftMs)) {
      ttft = Math.min(ttft, metrics.ttftMs);
      ttftModels.add(cell.modelId);
    }
    if (Number.isFinite(metrics.decodeTokensPerSec)) {
      decode = Math.max(decode, metrics.decodeTokensPerSec);
      decodeModels.add(cell.modelId);
    }
    if (metrics.prefillTokensPerSec != null && Number.isFinite(metrics.prefillTokensPerSec)) {
      prefill = Math.max(prefill, metrics.prefillTokensPerSec);
      prefillModels.add(cell.modelId);
    }
    if (Number.isFinite(metrics.totalMs)) {
      total = Math.min(total, metrics.totalMs);
      totalModels.add(cell.modelId);
    }
    if (
      locals[cell.modelId]
      && metrics.processMemoryDeltaMb != null
      && Number.isFinite(metrics.processMemoryDeltaMb)
    ) {
      memory = Math.min(memory, Math.max(0, metrics.processMemoryDeltaMb));
      memoryModels.add(cell.modelId);
    }
  }

  return {
    ttft,
    decode,
    prefill,
    total,
    memory,
    ttftComparable: ttftModels.size > 1,
    decodeComparable: decodeModels.size > 1,
    prefillComparable: prefillModels.size > 1,
    totalComparable: totalModels.size > 1,
    memoryComparable: memoryModels.size > 1,
  };
}

/** Resolve green-highlight flags for a single card or tier cell against computed winners. */
export function getMetricHighlights(
  cell: Pick<CaseModelRunResult, "status" | "metrics"> | undefined,
  best: BestMetrics | undefined,
  isLocal: boolean | undefined,
): MetricHighlights {
  const metrics: SpeedMetrics | undefined = cell?.status === "completed" ? cell.metrics : undefined;
  return {
    hotTtft: !!best?.ttftComparable && metrics?.ttftMs != null && metrics.ttftMs === best.ttft,
    hotDecode: !!best?.decodeComparable && metrics != null && metrics.decodeTokensPerSec === best.decode,
    hotPrefill: !!best?.prefillComparable && metrics?.prefillTokensPerSec != null && metrics.prefillTokensPerSec === best.prefill,
    hotTotal: !!best?.totalComparable && metrics != null && Number.isFinite(metrics.totalMs) && metrics.totalMs === best.total,
    hotMemory:
      !!best?.memoryComparable
      && !!isLocal
      && metrics?.processMemoryDeltaMb != null
      && Number.isFinite(metrics.processMemoryDeltaMb)
      && Math.max(0, metrics.processMemoryDeltaMb) === best.memory,
  };
}

export interface AttemptSelection {
  scope: string;
  id: string;
}

export interface RunCardView {
  cell: RunCellView;
  live: boolean;
  selectionScope: string;
  selectedAttempt?: VisualRunAttempt;
  highlights: MetricHighlights;
}

/** Use the same displayed attempt for the card and for ranking it against its peers. */
export function buildRunCardViews(
  cells: readonly RunCellView[],
  locals: Readonly<Record<string, boolean | undefined>>,
  selections: Readonly<Record<string, AttemptSelection | undefined>>,
): RunCardView[] {
  const cards = cells.map((cell) => {
    const live = cell.status === "running" || cell.status === "warming_up" || cell.status === "pending";
    // mergeVisualCells supplies the sorted history, including legacy results.
    const attempts = cell.visualAttempts;
    const selectionScope = `${cell.caseId}\0${cell.modelId}\0${attempts?.at(-1)?.id ?? ""}\0${live}`;
    const selection = selections[cell.modelId];
    const selectedAttempt = selection?.scope === selectionScope
      ? attempts?.find((attempt) => attempt.id === selection.id)
      : undefined;
    const { status, metrics } = selectedAttempt ?? cell;
    return { cell, live, selectionScope, selectedAttempt, candidate: { modelId: cell.modelId, status, metrics } };
  });
  const best = computeBestMetrics(cards.map((card) => card.candidate), locals);
  return cards.map(({ candidate, ...card }) => ({
    ...card,
    highlights: getMetricHighlights(candidate, best, locals[candidate.modelId]),
  }));
}
