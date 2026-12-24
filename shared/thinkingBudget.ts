import type { CaseKind, StartRunRequest } from "./types";

/** 思考预算仅对画面用例且当前场次包含 oMLX 目标时生效。 */
export function resolveSceneThinkingBudgetRatio(input: {
  caseKind: CaseKind;
  sceneHasOmlx: boolean;
  selectedRatio?: number;
}): number | undefined {
  return input.caseKind === "visual" && input.sceneHasOmlx ? input.selectedRatio : undefined;
}

/** 开始评测时仅在画面场次有实际预算时传递 overrideParams。 */
export function buildStartOverrideParams(
  caseKind: CaseKind,
  sceneRatio: number | undefined,
): StartRunRequest["overrideParams"] {
  if (caseKind !== "visual" || sceneRatio == null) return undefined;
  return { thinkingBudgetRatio: sceneRatio };
}

/** 手动运行沿用场次快照；画面场次无预算时传空对象，避免继承并入旧记录的预算。 */
export function buildManualOverrideParams(
  caseKind: CaseKind,
  sceneRatio: number | undefined,
): StartRunRequest["overrideParams"] {
  if (caseKind !== "visual") return undefined;
  return sceneRatio != null ? { thinkingBudgetRatio: sceneRatio } : {};
}

/**
 * ArenaPage 的思考预算状态：pendingRatio 仅属于设置区当前选中的待评测用例，
 * runRatio 属于下方已生成评测结果的场次快照，二者互不覆盖。
 */
export interface ArenaBudgetState {
  selectedCaseId: string;
  pendingRatio?: number;
  runRatio?: number;
}

export const initialArenaBudgetState: ArenaBudgetState = {
  selectedCaseId: "",
  pendingRatio: undefined,
  runRatio: undefined,
};

export type ArenaBudgetAction =
  | { type: "select-case"; caseId: string }
  | { type: "change-pending"; ratio: number | undefined }
  | { type: "start-run"; caseKind: CaseKind; sceneHasOmlx: boolean }
  | { type: "manual-run"; caseKind: CaseKind; sceneHasOmlx: boolean }
  | { type: "replay"; caseId: string; caseKind: CaseKind; ratio?: number };

export function arenaBudgetReducer(state: ArenaBudgetState, action: ArenaBudgetAction): ArenaBudgetState {
  switch (action.type) {
    case "select-case":
      // 重复点击当前用例保持待评测预算不变；切换到其他用例才重置待评测选择。
      if (action.caseId === state.selectedCaseId) return state;
      return { ...state, selectedCaseId: action.caseId, pendingRatio: undefined };
    case "change-pending":
      return state.pendingRatio === action.ratio ? state : { ...state, pendingRatio: action.ratio };
    case "start-run": {
      const ratio = resolveSceneThinkingBudgetRatio({
        caseKind: action.caseKind,
        sceneHasOmlx: action.sceneHasOmlx,
        selectedRatio: state.pendingRatio,
      });
      return { ...state, pendingRatio: ratio, runRatio: ratio };
    }
    case "manual-run": {
      // 手动运行、单卡重跑、追加模型和视觉重试均沿用当前场次快照。
      const ratio = resolveSceneThinkingBudgetRatio({
        caseKind: action.caseKind,
        sceneHasOmlx: action.sceneHasOmlx,
        selectedRatio: state.runRatio,
      });
      return ratio === state.runRatio ? state : { ...state, runRatio: ratio };
    }
    case "replay": {
      const ratio = resolveSceneThinkingBudgetRatio({
        caseKind: action.caseKind,
        sceneHasOmlx: true,
        selectedRatio: action.ratio,
      });
      return { selectedCaseId: action.caseId, pendingRatio: ratio, runRatio: ratio };
    }
  }
}
