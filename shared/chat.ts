import { runTargetKey } from "./runTargets";
import type { CaseModelRunResult, RunRecord } from "./types";

export function needsChatConfirmation(
  last: Pick<CaseModelRunResult, "chatEndpointFingerprint"> | undefined,
  fingerprint: string,
): boolean {
  return !!last && (!last.chatEndpointFingerprint || last.chatEndpointFingerprint !== fingerprint);
}

/** 旧版单会话可能中途换过模型。保留完整问答，用最后一个模型继续。 */
export function asChatComparison(record: RunRecord): RunRecord {
  if (!record.chatSeed || record.chatCardOrder) return record;
  const last = record.results.at(-1);
  const target = record.request.targets?.find(item => runTargetKey(item) === last?.modelId);
  const model = record.models.find(item => item.id === last?.modelId);
  if (!target || !model) return record;
  const cardId = "card-original";
  return {
    ...record,
    chatCardOrder: [cardId],
    models: [{ ...model, id: cardId }],
    request: { ...record.request, targets: [{ ...target, cardId }], modelIds: [cardId] },
    results: record.results.map(turn => ({ ...turn, modelId: cardId })),
  };
}
