import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { HttpError } from "./storage";

export async function convertRecordingToMp4(input: Buffer, signal?: AbortSignal): Promise<Buffer> {
  const webm = input.length >= 4 && input.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  const mp4 = input.length >= 12 && input.subarray(4, 8).toString("ascii") === "ftyp";
  if (!webm && !mp4) {
    throw new HttpError(400, "录制内容不是有效的 MP4 或 WebM 视频");
  }
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "modelprobe-recording-"));
  const source = path.join(directory, webm ? "input.webm" : "input.mp4");
  const destination = path.join(directory, "recording.mp4");
  try {
    await fs.writeFile(source, input);
    await new Promise<void>((resolve, reject) => {
      const child = spawn(process.env.MODELPROBE_FFMPEG_PATH || "ffmpeg", [
        "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-fflags", "+genpts", "-protocol_whitelist", "file,pipe", "-i", source,
        "-map", "0:v:0", "-map", "0:a:0?", "-c:a", "aac", "-b:a", "192k", "-c:v", "libx264", "-preset", "medium", "-crf", "16",
        "-vf", "fps=30,pad=ceil(iw/2)*2:ceil(ih/2)*2", "-pix_fmt", "yuv420p", "-tag:v", "avc1", "-movflags", "+faststart", destination,
      ], { stdio: ["ignore", "ignore", "pipe"], signal });
      let detail = "";
      let timedOut = false;
      let spawnError: NodeJS.ErrnoException | undefined;
      const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, 180_000);
      child.stderr.on("data", (chunk: Buffer) => { detail = (detail + chunk.toString()).slice(-1000); });
      child.once("error", (error: NodeJS.ErrnoException) => {
        spawnError = error;
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        if (timedOut) reject(new HttpError(504, "视频转换超时，请尝试录制更短的视频"));
        else if (spawnError) reject(spawnError.code === "ENOENT"
          ? new HttpError(501, "导出兼容的 MP4 需要 FFmpeg，请在运行 ModelProbe 的电脑上安装 FFmpeg 后重试保存") : spawnError);
        else if (code === 0) resolve();
        else reject(new HttpError(422, `视频转换失败${detail ? `：${detail.trim().slice(-300)}` : ""}`));
      });
    });
    return await fs.readFile(destination);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}
