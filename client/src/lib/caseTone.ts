import type { TestCase } from "@shared/types";

export interface CaseToneStyle {
  label: string;
  tag: string;
  selected: string;
}

export function caseToneStyle(item: TestCase): CaseToneStyle {
  if (item.kind === "context-speed") {
    return {
      label: "测速",
      tag: "bg-sky-500/[0.11] text-sky-700 dark:bg-cyan-400/15 dark:text-cyan-300",
      selected: "border-sky-500/50 bg-sky-500/[0.09] font-medium text-sky-700 dark:border-cyan-400/50 dark:bg-cyan-400/[0.12] dark:text-cyan-50",
    };
  }
  if (item.kind === "visual") {
    if (item.renderMode === "html") {
      return {
        label: "HTML",
        tag: "bg-amber-500/[0.13] text-amber-700 dark:bg-amber-400/15 dark:text-amber-300",
        selected: "border-amber-500/50 bg-amber-500/10 font-medium text-amber-700 dark:border-amber-400/45 dark:bg-amber-400/[0.12] dark:text-amber-50",
      };
    }
    if (item.renderMode === "3d") {
      return {
        label: "3D",
        tag: "bg-rose-500/10 text-rose-700 dark:bg-rose-400/15 dark:text-rose-300",
        selected: "border-rose-500/45 bg-rose-500/[0.08] font-medium text-rose-700 dark:border-rose-400/45 dark:bg-rose-400/[0.13] dark:text-rose-50",
      };
    }
    return {
      label: item.renderMode?.toUpperCase() || "画面",
      tag: "bg-violet-500/[0.11] text-violet-700 dark:bg-violet-400/[0.16] dark:text-violet-300",
      selected: "border-violet-500/50 bg-violet-500/[0.09] font-medium text-violet-700 dark:border-violet-400/50 dark:bg-violet-400/[0.14] dark:text-violet-50",
    };
  }
  return {
    label: "文本",
    tag: "bg-emerald-500/[0.12] text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300",
    selected: "border-emerald-500/50 bg-emerald-500/[0.09] font-medium text-emerald-700 dark:border-emerald-400/45 dark:bg-emerald-400/[0.12] dark:text-emerald-50",
  };
}
