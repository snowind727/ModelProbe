import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { SpeedMetrics } from "../../../shared/types";

const execFileAsync = promisify(execFile);

export interface ProcessMemorySample {
  processMemoryMb: number | null;
  processMemoryDeltaMb: number | null;
  processMemoryBaselineMb?: number | null;
  processMemorySource?: SpeedMetrics["processMemorySource"];
}

export interface MemorySampler {
  snapshot: () => ProcessMemorySample;
  stop: () => Promise<ProcessMemorySample>;
}

function round1(value: number): number {
  return Number(value.toFixed(1));
}

export function parseLocalPort(baseUrl: string): number | null {
  try {
    const parsed = new URL(baseUrl);
    const host = parsed.hostname.toLowerCase();
    if (!["127.0.0.1", "localhost", "0.0.0.0", "::1", "[::1]"].includes(host)) return null;
    if (parsed.port) {
      const num = Number(parsed.port);
      return Number.isInteger(num) && num > 0 ? num : null;
    }
    return parsed.protocol === "https:" ? 443 : 80;
  } catch {
    return null;
  }
}

export async function findListenerPids(port: number): Promise<number[]> {
  try {
    const { stdout } = await execFileAsync(
      "lsof",
      ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"],
      { timeout: 2000 },
    );
    return [
      ...new Set(
        stdout
          .split(/\s+/)
          .map((item) => Number(item.trim()))
          .filter((pid) => Number.isInteger(pid) && pid > 0),
      ),
    ];
  } catch {
    return [];
  }
}

interface ProcessTreeSnapshot {
  pids: number[];
  rssTotalMb: number | null;
}

async function readProcessTree(rootPids: number[]): Promise<ProcessTreeSnapshot> {
  if (!rootPids.length) return { pids: [], rssTotalMb: null };
  try {
    const { stdout } = await execFileAsync("ps", ["-ax", "-o", "pid=,ppid=,rss="], {
      timeout: 2000,
      maxBuffer: 4 * 1024 * 1024,
    });
    const children = new Map<number, number[]>();
    const rssByPid = new Map<number, number>();
    for (const line of stdout.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const parts = trimmed.split(/\s+/);
      if (parts.length < 3) continue;
      const pid = Number(parts[0]);
      const ppid = Number(parts[1]);
      const rssKb = Number(parts[2]);
      if (!Number.isFinite(pid) || !Number.isFinite(ppid) || !Number.isFinite(rssKb)) continue;
      rssByPid.set(pid, rssKb);
      const list = children.get(ppid);
      if (list) list.push(pid);
      else children.set(ppid, [pid]);
    }

    const visited = new Set<number>();
    const queue = [...rootPids];
    let totalKb = 0;
    while (queue.length) {
      const current = queue.shift()!;
      if (visited.has(current)) continue;
      visited.add(current);
      const kb = rssByPid.get(current);
      if (typeof kb === "number") totalKb += kb;
      const kids = children.get(current);
      if (kids) queue.push(...kids);
    }

    return {
      pids: [...visited],
      rssTotalMb: totalKb > 0 ? totalKb / 1024 : null,
    };
  } catch {
    return { pids: rootPids, rssTotalMb: null };
  }
}

// proc_pid_rusage(RUSAGE_INFO_V0) reports phys_footprint in bytes. Unlike top's
// human-readable MEM column, it preserves small changes in multi-GB processes.
// Ignore child PIDs that exit between ps and rusage (ESRCH) instead of dropping the whole sample.
const DARWIN_FOOTPRINT_SCRIPT = `
import ctypes, errno, json, sys
class RUsage(ctypes.Structure):
    _fields_ = [("uuid", ctypes.c_uint8 * 16)] + [(name, ctypes.c_uint64) for name in (
        "user_time", "system_time", "pkg_idle_wkups", "interrupt_wkups", "pageins",
        "wired_size", "resident_size", "phys_footprint", "proc_start_abstime", "proc_exit_abstime")]
lib = ctypes.CDLL("/usr/lib/libproc.dylib", use_errno=True)
lib.proc_pid_rusage.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_void_p]
lib.proc_pid_rusage.restype = ctypes.c_int
root_count = int(sys.argv[1])
pids = [int(x) for x in sys.argv[2:]]
total = 0
root_ok = 0
for idx, pid in enumerate(pids):
    usage = RUsage()
    ctypes.set_errno(0)
    if lib.proc_pid_rusage(pid, 0, ctypes.byref(usage)) != 0:
        if ctypes.get_errno() == errno.ESRCH and idx >= root_count:
            continue
        print("null")
        sys.exit(0)
    if idx < root_count:
        root_ok += 1
    total += usage.phys_footprint
print(json.dumps(total) if root_ok > 0 else "null")
`;

let darwinPython: string | undefined;

async function readDarwinFootprintMb(pids: number[], rootCount: number): Promise<number | null> {
  if (process.platform !== "darwin" || !pids.length || rootCount <= 0) return null;
  const candidates = darwinPython ? [darwinPython] : ["/usr/bin/python3", "python3"];
  for (const python of candidates) {
    try {
      const { stdout } = await execFileAsync(
        python, ["-c", DARWIN_FOOTPRINT_SCRIPT, String(rootCount), ...pids.map(String)],
        { timeout: 2000, maxBuffer: 64 * 1024 },
      );
      const bytes: unknown = JSON.parse(stdout);
      if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return null;
      darwinPython = python;
      return bytes / (1024 * 1024);
    } catch {
      // Without a usable Python/libproc bridge, baseline selection falls back to RSS.
    }
  }
  return null;
}

interface DualMemoryReading {
  footprintMb: number | null;
  rssMb: number | null;
}

async function sampleDualMemory(rootPids: number[], readFootprint = true): Promise<DualMemoryReading> {
  const tree = await readProcessTree(rootPids);
  if (!tree.pids.length) return { footprintMb: null, rssMb: null };
  const footprintMb = readFootprint ? await readDarwinFootprintMb(tree.pids, rootPids.length) : null;
  return { footprintMb, rssMb: tree.rssTotalMb };
}

/**
 * 请求前（开启预热时已加载模型）的内存作为基线，记录请求期间的峰值增量。
 * 基线与峰值固定使用同一种口径；中途采样失败不切换到 RSS，也不将缺失值当作 0。
 */
export async function startProcessMemorySampler(baseUrl: string, isLocal: boolean): Promise<MemorySampler> {
  const empty: ProcessMemorySample = { processMemoryMb: null, processMemoryDeltaMb: null };
  const noopSampler: MemorySampler = { snapshot: () => empty, stop: async () => empty };
  const port = isLocal ? parseLocalPort(baseUrl) : null;
  if (!port) return noopSampler;
  const pids = await findListenerPids(port);
  if (!pids.length) return noopSampler;

  const base = await sampleDualMemory(pids);
  const source = base.footprintMb != null ? "footprint" : "rss";
  const baselineMb = source === "footprint" ? base.footprintMb : base.rssMb;
  if (baselineMb == null) return noopSampler;
  let peakMb = baselineMb;
  let pending: Promise<void> | null = null;
  let stopPromise: Promise<ProcessMemorySample> | undefined;

  const readSnapshot = (): ProcessMemorySample => ({
    processMemoryMb: round1(peakMb),
    processMemoryDeltaMb: round1(Math.max(0, peakMb - baselineMb)),
    processMemoryBaselineMb: round1(baselineMb),
    processMemorySource: source,
  });

  const sample = async () => {
    const reading = await sampleDualMemory(pids, source === "footprint");
    const mb = source === "footprint" ? reading.footprintMb : reading.rssMb;
    if (mb != null) peakMb = Math.max(peakMb, mb);
  };
  const timer = setInterval(() => {
    if (pending) return;
    pending = sample().catch(() => {}).finally(() => { pending = null; });
  }, 200);
  timer.unref?.();

  return {
    snapshot: readSnapshot,
    stop: () => {
      if (!stopPromise) {
        clearInterval(timer);
        stopPromise = (async () => {
          // Include the last in-flight reading before finalizing the result.
          await pending;
          await sample().catch(() => {});
          return readSnapshot();
        })();
      }
      return stopPromise;
    },
  };
}
