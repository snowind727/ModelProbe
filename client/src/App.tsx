import type { CaptureKind } from "@shared/htmlTool";
import type { ModelConfigView, RunRecord, TestCase } from "@shared/types";
import { Cpu, Gauge, History, Library, Monitor, Moon, Sun, Wrench } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { api } from "./api/client";
import { OxpeckerLogo } from "./components/OxpeckerLogo";
import { watchTheme, readStoredTheme, type Theme } from "./lib/theme";
import { ArenaPage } from "./pages/ArenaPage";
import { CasesPage } from "./pages/CasesPage";
import { ModelsPage } from "./pages/ModelsPage";
import { HistoryPage } from "./pages/HistoryPage";
import { ToolsPage } from "./pages/ToolsPage";

type Tab = "arena" | "cases" | "models" | "history" | "tools";

export function App() {
  const [tab, setTab] = useState<Tab>("arena");
  const currentTab = useRef(tab);
  useLayoutEffect(() => { currentTab.current = tab; }, [tab]);
  const [theme, setTheme] = useState<Theme>(() => readStoredTheme());
  const [models, setModels] = useState<ModelConfigView[]>([]);
  const [cases, setCases] = useState<TestCase[]>([]);
  const [focusCaseId, setFocusCaseId] = useState<string | null>(null);
  const [replay, setReplay] = useState<RunRecord | null>(null);
  const [modelsDirty, setModelsDirty] = useState(false);
  const [toolsRecording, setToolsRecording] = useState<CaptureKind | null>(null);
  const recordingPage = toolsRecording === "html";
  const [error, setError] = useState("");

  useEffect(() => {
    return watchTheme(theme);
  }, [theme]);

  const reload = useCallback(async () => {
    const [nextModels, nextCases] = await Promise.all([api.models(), api.cases()]);
    setModels(nextModels);
    setCases(nextCases);
  }, []);

  useEffect(() => {
    reload().catch((err: Error) => setError(err.message));
  }, [reload]);

  const clearFocus = useCallback(() => setFocusCaseId(null), []);
  const clearReplay = useCallback(() => setReplay(null), []);

  return (
    <div className="flex min-h-full flex-col bg-ink text-fg">
      <header className="sticky top-0 z-20 border-b border-line/70 bg-ink/85 backdrop-blur-xl dark:border-white/[0.06] dark:bg-ink/80">
        <div className="mp-workspace grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 py-5 lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
          <div className="flex min-w-0 items-center gap-3">
            <a
              href="https://github.com/snowind727/ModelProbe"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="访问 GitHub 仓库"
              title="GitHub: snowind727/ModelProbe"
              className="group inline-flex shrink-0 rounded-xl transition-transform hover:scale-105"
            >
              <OxpeckerLogo size={42} className="shrink-0" />
            </a>
            <button
              type="button"
              disabled={recordingPage}
              onClick={() => setTab("arena")}
              className="inline-flex items-center rounded-xl py-0.5 pr-2 text-left transition-opacity hover:opacity-90"
            >
              <span className="flex flex-col leading-none">
                <span className="mp-brand-wordmark text-[20px] tracking-[-0.03em]">
                  <span className="font-bold text-fg-strong">Model</span>
                  <span className="font-semibold text-[var(--mp-brand-probe)]">Probe</span>
                </span>
                <span className="mt-1.5 inline-flex items-center gap-1.5">
                  <span className="h-3 w-[3px] rounded-full bg-accent/50 dark:bg-accent/70" />
                  <span className="text-[11px] font-medium tracking-[0.24em] text-fg-muted">模型探针</span>
                </span>
              </span>
            </button>
          </div>

          <nav
            aria-label="主导航"
            className="order-3 col-span-2 inline-flex min-w-0 max-w-full items-center gap-1 overflow-x-auto justify-self-center rounded-full border border-slate-200/90 bg-slate-200/50 p-1 shadow-[inset_0_1px_2px_rgba(15,23,42,0.04)] backdrop-blur-md lg:order-none lg:col-span-1 dark:border-white/[0.1] dark:bg-panel/90 dark:shadow-[0_4px_18px_rgba(0,0,0,0.35)]"
          >
            <NavPill disabled={recordingPage} active={tab === "arena"} icon={<Gauge size={17} />} onClick={() => setTab("arena")}>
              评测台
            </NavPill>
            <NavPill disabled={recordingPage} active={tab === "cases"} icon={<Library size={17} />} onClick={() => setTab("cases")}>
              用例库
            </NavPill>
            <NavPill
              disabled={recordingPage}
              active={tab === "models"}
              icon={<Cpu size={17} />}
              badge={modelsDirty && tab !== "models"}
              badgeTitle="还有编辑内容未保存"
              onClick={() => setTab("models")}
            >
              模型配置
            </NavPill>
            <NavPill
              active={tab === "tools"}
              icon={<Wrench size={17} />}
              badge={toolsRecording === "canvas" && tab !== "tools"}
              badgeTitle="工具库正在录制中"
              onClick={() => setTab("tools")}
            >
              工具库
            </NavPill>
            <NavPill disabled={recordingPage} active={tab === "history"} icon={<History size={17} />} onClick={() => setTab("history")}>
              历史记录
            </NavPill>
          </nav>

          <div className="flex items-center justify-end">
            <label
              className="inline-flex h-10 items-center gap-2 rounded-full border border-line/80 bg-panel/95 px-3.5 text-fg-muted shadow-[0_2px_8px_rgba(15,23,42,0.04)] transition-colors hover:border-fg-faint hover:text-fg-strong dark:border-white/[0.08] dark:bg-panel/90 dark:shadow-none"
            >
              {theme === "system" ? <Monitor size={16} /> : theme === "dark" ? <Moon size={16} /> : <Sun size={16} />}
              <select aria-label="主题设置" value={theme} onChange={(event) => setTheme(event.target.value as Theme)} className="cursor-pointer bg-transparent text-[13px] outline-none">
                <option value="system" className="bg-panel text-fg">跟随系统</option>
                <option value="light" className="bg-panel text-fg">浅色</option>
                <option value="dark" className="bg-panel text-fg">深色</option>
              </select>
            </label>
          </div>
        </div>
      </header>

      <main className="mp-workspace min-w-0 flex-1 pb-12 pt-6">
        {error && (
          <p className="mb-4 rounded-xl border border-rose-300 bg-rose-50 px-3.5 py-2 text-sm text-rose-700 dark:border-rose-400/25 dark:bg-rose-500/10 dark:text-rose-200">
            {error}
          </p>
        )}
        <div className={tab === "arena" ? "contents" : "hidden"}>
          <ArenaPage
            models={models}
            cases={cases}
            focusCaseId={focusCaseId}
            replay={replay}
            onFocusConsumed={clearFocus}
            onReplayConsumed={clearReplay}
            onOpenModels={() => setTab("models")}
          />
        </div>
        {tab === "cases" && (
          <CasesPage
            cases={cases}
            onChanged={reload}
            onRun={(id) => {
              setFocusCaseId(id);
              setTab("arena");
            }}
          />
        )}
        <div className={tab === "models" ? "contents" : "hidden"}>
          <ModelsPage models={models} active={tab === "models"} onChanged={reload} onDirtyChange={setModelsDirty} />
        </div>
        {tab === "history" && (
          <HistoryPage onReplay={async (id) => {
            const run = await api.run(id);
            // 等待回放期间用户可能已经切换到工具库开始录制。
            if (currentTab.current !== "history") return;
            setReplay(run);
            setTab("arena");
          }} />
        )}
        <div className={tab === "tools" ? "contents" : "hidden"}>
          <ToolsPage active={tab === "tools"} onRecordingChange={setToolsRecording} />
        </div>
      </main>
    </div>
  );
}

function NavPill({
  active,
  disabled,
  icon,
  badge,
  badgeTitle,
  onClick,
  children,
}: {
  active: boolean;
  disabled?: boolean;
  icon: ReactNode;
  badge?: boolean;
  badgeTitle?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={disabled ? "整页录制结束或取消后可切换页面" : badge ? badgeTitle : undefined}
      className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-4 py-2 text-sm transition-all disabled:cursor-not-allowed disabled:opacity-50 ${
        active
          ? "bg-panel font-semibold text-fg-strong shadow-[0_2px_8px_rgba(15,23,42,0.09),0_0_0_1px_rgba(15,23,42,0.05)] dark:bg-white/[0.14] dark:text-white dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_2px_8px_rgba(0,0,0,0.3)]"
          : "font-medium text-fg-muted hover:text-fg-strong"
      }`}
    >
      <span className={active ? "text-accent" : "text-fg-muted"}>{icon}</span>
      <span>{children}</span>
      {badge && <span aria-label={badgeTitle} className="h-2 w-2 rounded-full bg-amber-500 dark:bg-amber-400" />}
    </button>
  );
}
