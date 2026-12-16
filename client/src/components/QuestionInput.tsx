import { MAX_RUN_ATTACHMENTS } from "@shared/constants";
import { ArrowUp, FileText, Paperclip, Send, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { FILE_ACCEPT, fmtFileSize } from "../lib/attachments";

export interface Question {
  text: string;
  files: File[];
}

export const emptyQuestion: Question = { text: "", files: [] };

export function hasQuestion(value: Question) {
  return !!value.text.trim() || value.files.length > 0;
}

function FileIcon({ file }: { file: File }) {
  const [src, setSrc] = useState("");
  useEffect(() => {
    if (!file.type.startsWith("image/")) return;
    const url = URL.createObjectURL(file);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return src ? <img src={src} alt="" className="h-7 w-7 shrink-0 rounded object-cover" /> : <FileText size={15} className="shrink-0 text-accent-text" />;
}

interface Props {
  label: string;
  value: Question;
  onChange: (value: Question) => void;
  onSend: () => void;
  disabled: boolean;
  action?: string;
}

export function QuestionInput({ label, value, onChange, onSend, disabled, action }: Props) {
  const shared = !!action;
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");
  function addFiles(added: FileList) {
    if (!added.length) return;
    const files = [...value.files, ...Array.from(added)];
    if (files.length > MAX_RUN_ATTACHMENTS) return setError(`每次最多上传 ${MAX_RUN_ATTACHMENTS} 个附件`);
    if (files.some(file => !file.size)) return setError("无法上传空文件");
    // Reserve room for the question and JSON metadata within the server's 50 MiB request limit.
    if (files.reduce((sum, file) => sum + Math.ceil(file.size / 3) * 4, 0) > 49 * 1024 * 1024) {
      return setError("附件总大小超过请求限制，请分批上传");
    }
    setError("");
    onChange({ ...value, files });
  }
  function submit() {
    if (disabled || !hasQuestion(value)) return;
    setError("");
    onSend();
    input.current?.focus({ preventScroll: true });
  }
  return (
    <div className={`rounded-xl border p-2 transition-colors focus-within:border-accent/70 ${shared ? "border-accent/30 bg-panel shadow-card" : "border-line bg-surface/70"}`}>
      {error && <p role="alert" className="mb-2 text-xs text-rose-600 dark:text-rose-300">{error}</p>}
      {value.files.length > 0 && (
        <div className="mb-2 flex max-h-24 flex-wrap gap-1.5 overflow-auto">
          {value.files.map((file, index) => (
            <span key={`${index}-${file.name}-${file.lastModified}`} title={file.name}
              className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-line bg-panel px-2 py-1 text-xs">
              <FileIcon file={file} />
              <span className="max-w-40 truncate">{file.name}</span>
              <span className="shrink-0 text-[10px] text-fg-faint">{fmtFileSize(file.size)}</span>
              <button type="button" aria-label={`移除附件 ${file.name}`} className="rounded p-1 text-fg-muted hover:bg-surface"
                onClick={() => { setError(""); onChange({ ...value, files: value.files.filter((_, i) => i !== index) }); }}>
                <X size={12} />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="flex items-end gap-1.5">
        <input type="file" multiple accept={FILE_ACCEPT} ref={picker} className="hidden" aria-label={label + " 附件"}
          onChange={event => {
            if (event.target.files) addFiles(event.target.files);
            event.target.value = "";
          }} />
        <button type="button" onClick={() => picker.current?.click()} aria-label={label + " 上传文件或图片"}
          title="上传文件或图片，仅随本轮问题发送" className="shrink-0 rounded-lg p-2 text-fg-muted hover:bg-surface hover:text-accent-text">
          <Paperclip size={16} />
        </button>
        <textarea ref={input} aria-label={label} rows={shared ? 2 : 1} value={value.text}
          placeholder={shared ? "输入同一个问题，向所有模型提问…" : "单独提问…"}
          onChange={event => onChange({ ...value, text: event.target.value })}
          onPaste={event => {
            if (!event.clipboardData.files.length) return;
            event.preventDefault();
            addFiles(event.clipboardData.files);
          }}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
              event.preventDefault();
              submit();
            }
          }}
          className="max-h-36 min-h-8 min-w-0 flex-1 resize-y bg-transparent px-1 py-1 text-sm leading-6 outline-none" />
        <button type="button" onClick={submit} disabled={disabled || !hasQuestion(value)}
          aria-label={action ?? label + " 发送"} title={action ?? "单独发送"}
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg text-sm font-medium disabled:opacity-40 ${shared
            ? "bg-accent px-3 py-2 text-accent-fg hover:bg-accent-hover"
            : "border border-line bg-panel p-2 text-accent-text hover:border-accent/50"}`}>
          {shared ? <><Send size={14} />{action}</> : <ArrowUp size={15} />}
        </button>
      </div>
    </div>
  );
}
