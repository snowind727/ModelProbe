import { Router } from "express";
import { CHAT_CASE_ID, DEFAULT_CONTEXT_LENGTHS } from "../../../shared/constants";
import type { CaseKind, TestCase, VisualRenderMode } from "../../../shared/types";
import {
  HttpError,
  builtinCaseExists,
  customCaseExists,
  deleteCustomCase,
  findCase,
  readCases,
  writeBuiltinCase,
  writeCaseOrder,
  writeCustomCase,
} from "../services/storage";

const KINDS = new Set<CaseKind>(["context-speed", "visual", "text"]);
const RENDER_MODES = new Set<VisualRenderMode>(["svg", "html", "3d"]);

function normalizeTokenLimit(value: unknown, label: string): number | undefined {
  if (value == null || value === "") return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new HttpError(400, `${label}必须是正整数，或留空使用模型配置`);
  }
  return value;
}

function normalizeContextLengths(value: unknown): number[] {
  if (!Array.isArray(value)) return [...DEFAULT_CONTEXT_LENGTHS];
  const list = [...new Set(
    value
      .map((item) => Math.round(Number(item)))
      .filter((num) => Number.isFinite(num) && num >= 256 && num <= 262144),
  )].sort((a, b) => a - b);
  return list.length ? list : [...DEFAULT_CONTEXT_LENGTHS];
}

function normalizeCase(body: Partial<TestCase>, id: string): TestCase {
  const title = String(body.title ?? "").trim();
  const description = String(body.description ?? "").trim();
  const kind = body.kind;
  const hidden = body.hidden ? true : undefined;
  if (!title) throw new HttpError(400, "标题不能为空");
  if (!kind || !KINDS.has(kind)) throw new HttpError(400, "用例类型必须是 context-speed、visual 或 text");
  if (id === CHAT_CASE_ID && kind !== "text") throw new HttpError(400, "可读性对比用例必须是文本类型");
  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    throw new HttpError(400, "至少需要一条对话消息");
  }
  const messages = body.messages.map((message) => {
    if (!message || !["system", "user", "assistant"].includes(message.role)) {
      throw new HttpError(400, "消息角色必须是 system / user / assistant");
    }
    return { role: message.role, content: String(message.content ?? "") };
  });

  if (kind === "context-speed") {
    return {
      id,
      title,
      kind,
      hidden,
      description,
      contextLengths: normalizeContextLengths(body.contextLengths),
      messages,
    };
  }

  const contextWindow = normalizeTokenLimit(body.contextWindow, "上下文窗口");
  const maxTokens = normalizeTokenLimit(body.maxTokens, "输出 token 上限");
  if (contextWindow != null && maxTokens != null && maxTokens >= contextWindow) {
    throw new HttpError(400, "输出 token 上限必须小于上下文窗口，以便保留输入空间");
  }

  if (kind === "text") {
    return {
      id,
      title,
      kind,
      hidden,
      description,
      contextWindow,
      maxTokens,
      messages,
    };
  }

  const renderMode: VisualRenderMode =
    body.renderMode && RENDER_MODES.has(body.renderMode) ? body.renderMode : "svg";

  return {
    id,
    title,
    kind,
    hidden,
    renderMode,
    autoSplit: body.autoSplit === true ? true : undefined,
    description,
    contextWindow,
    maxTokens,
    messages,
  };
}

export const casesRouter = Router();

casesRouter.get("/", async (_req, res, next) => {
  try {
    res.json(await readCases());
  } catch (err) {
    next(err);
  }
});

casesRouter.post("/", async (req, res, next) => {
  try {
    const id = String(req.body?.id ?? "").trim();
    if (!id) throw new HttpError(400, "缺少用例 ID");
    if ((await builtinCaseExists(id)) || (await customCaseExists(id))) {
      throw new HttpError(409, "用例 ID 已存在");
    }
    const testCase = normalizeCase(req.body, id);
    await writeCustomCase(testCase);
    res.status(201).json({ ...testCase, builtin: false });
  } catch (err) {
    next(err);
  }
});

casesRouter.put("/order", async (req, res, next) => {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : null;
    if (!ids) throw new HttpError(400, "缺少用例顺序列表");
    await writeCaseOrder(ids);
    res.json(await readCases());
  } catch (err) {
    next(err);
  }
});

casesRouter.put("/:id", async (req, res, next) => {
  try {
    const id = req.params.id;
    const isCustom = await customCaseExists(id);
    const isBuiltin = !isCustom && (await builtinCaseExists(id));
    if (!isCustom && !isBuiltin) throw new HttpError(404, "用例不存在");
    const testCase = normalizeCase({ ...req.body, id }, id);
    if (isCustom) {
      await writeCustomCase(testCase);
      res.json({ ...testCase, builtin: false });
    } else {
      await writeBuiltinCase(testCase);
      res.json({ ...testCase, builtin: true });
    }
  } catch (err) {
    next(err);
  }
});

casesRouter.delete("/:id", async (req, res, next) => {
  try {
    const id = req.params.id;
    if (await customCaseExists(id)) {
      await deleteCustomCase(id);
      res.json({ ok: true });
      return;
    }
    if (await builtinCaseExists(id)) throw new HttpError(403, "内置用例不允许删除");
    throw new HttpError(404, "自定义用例不存在");
  } catch (err) {
    next(err);
  }
});

casesRouter.get("/:id", async (req, res, next) => {
  try {
    const found = await findCase(req.params.id);
    if (!found) throw new HttpError(404, "用例不存在");
    res.json(found);
  } catch (err) {
    next(err);
  }
});
