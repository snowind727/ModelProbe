import type { CaptureKind } from "@shared/htmlTool";
import { Video } from "lucide-react";
import { useState } from "react";
import { HtmlRecorderTool } from "../components/HtmlRecorderTool";

type ToolId = "html-recorder";

interface ToolEntry {
  id: ToolId;
  title: string;
  tag: string;
}

const TOOLS: ToolEntry[] = [
  {
    id: "html-recorder",
    title: "3D 场景录制",
    tag: "MP4",
  },
];

export function ToolsPage({
  active = true,
  onRecordingChange,
}: {
  active?: boolean;
  onRecordingChange?: (recording: CaptureKind | null) => void;
}) {
  const [selectedTool, setSelectedTool] = useState<ToolId>("html-recorder");
  const currentTool = TOOLS.find((tool) => tool.id === selectedTool) ?? TOOLS[0];

  return (
    <div className="space-y-4">
      <section className="rounded-2xl border border-line bg-panel px-4 py-3 shadow-card dark:border-white/[0.08] dark:bg-panel/85">
        <div className="flex flex-wrap items-center gap-2.5">
          {TOOLS.map((tool) => {
            const selected = tool.id === currentTool.id;
            return (
              <button
                key={tool.id}
                type="button"
                onClick={() => setSelectedTool(tool.id)}
                className={`inline-flex items-center gap-2 rounded-xl border px-4 py-2 text-sm transition-colors ${
                  selected
                    ? "border-sky-500/50 bg-sky-500/[0.09] font-medium text-sky-700 shadow-sm dark:border-cyan-400/50 dark:bg-cyan-400/[0.12] dark:text-cyan-50"
                    : "border-line bg-surface/60 text-fg hover:border-fg-faint hover:text-fg-strong dark:border-white/[0.08] dark:bg-ink/70"
                }`}
              >
                <Video size={16} className={selected ? "text-accent" : "text-fg-muted"} />
                <span>{tool.title}</span>
                <span className="rounded-md bg-sky-500/[0.11] px-2 py-0.5 text-[10px] font-semibold tracking-wide text-sky-700 dark:bg-cyan-400/15 dark:text-cyan-300">
                  {tool.tag}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {currentTool.id === "html-recorder" && (
        <HtmlRecorderTool active={active} onRecordingChange={onRecordingChange} />
      )}
    </div>
  );
}
