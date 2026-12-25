import type { CaseKind, RunResultSummary, RunSummary } from "./types";

export interface HistoryFilters {
  query: string;
  status: "all" | RunSummary["status"];
  kind: "all" | CaseKind;
  order: "newest" | "oldest";
}

export interface HistoryItemStats {
  completedCount: number;
  fastest: RunResultSummary | null;
  shortest: RunResultSummary | null;
}

function isPositiveMetric(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/** Ranking only considers completed results with a real answer and a valid positive metric. */
export function historyItemStats(item: RunSummary): HistoryItemStats {
  let completedCount = 0;
  let fastest: RunResultSummary | null = null;
  let shortest: RunResultSummary | null = null;
  for (const result of item.results) {
    if (result.status !== "completed" || !result.hasAnswer) continue;
    completedCount += 1;
    const metrics = result.metrics;
    if (!metrics) continue;
    if (isPositiveMetric(metrics.decodeTokensPerSec)
      && (!fastest || metrics.decodeTokensPerSec > (fastest.metrics?.decodeTokensPerSec ?? 0))) {
      fastest = result;
    }
    if (isPositiveMetric(metrics.totalMs)
      && (!shortest || metrics.totalMs < (shortest.metrics?.totalMs ?? Number.POSITIVE_INFINITY))) {
      shortest = result;
    }
  }
  return { completedCount, fastest, shortest };
}

export interface HistoryResultSource {
  round: number;
  retry?: number;
}

export function historyResultSource(item: RunSummary, result: RunResultSummary): HistoryResultSource {
  if (result.attemptRound != null) {
    return result.attemptRetry != null && result.attemptRetry > 0
      ? { round: result.attemptRound, retry: result.attemptRetry }
      : { round: result.attemptRound };
  }
  const round = Math.max(1, item.results
    .filter((entry) => entry.caseId === result.caseId && entry.modelId === result.modelId)
    .indexOf(result) + 1);
  return { round };
}

export function formatHistoryResultSource(source: HistoryResultSource): string {
  return `第 ${source.round} 轮${source.retry ? ` · 重试 ${source.retry}` : ""}`;
}

export function filterHistory(items: RunSummary[], filters: HistoryFilters): RunSummary[] {
  const query = filters.query.trim().toLocaleLowerCase();
  return items.filter((item) =>
    (filters.status === "all" || item.status === filters.status)
    && (filters.kind === "all" || item.cases.some((testCase) => testCase.kind === filters.kind))
    && (!query || [item.id, ...item.caseTitles, ...item.modelNames].join("\n").toLocaleLowerCase().includes(query)),
  ).sort((a, b) => {
    const comparison = a.createdAt.localeCompare(b.createdAt);
    return filters.order === "oldest" ? comparison : -comparison;
  });
}
