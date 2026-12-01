// dsh-graph 完成摘要 / 完成证明的**纯展示计算**模块（g-643）
//
// 归属：本文件是「折叠截断」与「走马灯边界」两个判据的**唯一实现**，供 goal-modal.js 渲染与
// core/tests 断言同一份真实代码（与 search-state / board-retain / module-gate 同模式，工厂作用域）。
//
// 两条硬约束在这里体现，而不是散落到 JSX 里：
// 1. **折叠不写盘**：这里只做**纯函数**计算视图，不做任何 fetch/写文件/状态持久化；
//    goal-modal 里的展开状态只存在 React state（关窗即丢），绝不进入 results 持久化键。
// 2. **预览白名单单一真源**：本模块**不**持有任何扩展名清单，也不按后缀猜。可预览与否一律读
//    core 下发的 `previewable`（来自 ops.attachmentPreview，白名单唯一真源）。此前端不复制第二份。

/* exported PROOF_COLLAPSE_LINES, splitLines, collapsePreview, clampCarouselIndex,
   carouselStep, proofCarouselImages, proofDownloads, summarizeProofProblems, proofSourceLabel,
   isExpiryMarkedSource */

/**
 * 完成摘要每条默认显示的行数（>10 行才折叠；≤10 行无控件）。
 * 与 core/tests 的断言共用同一个数字，避免文案「展开全部（N 行）」与阈值漂移。
 */
const PROOF_COLLAPSE_LINES = 10;

/** 换行拆分：统一 \r\n / \r → \n（results 文件来自磁盘，历史版本可能含 CRLF）。 */
function splitLines(text) {
  if (typeof text !== "string" || text === "") return [];
  return text.replace(/\r\n?/g, "\n").split("\n");
}

/**
 * 把一段正文切成「可观测量」的行数组，供折叠计数与截断使用。
 * 与 markdown.js 的围栏识别同口径：闭合围栏内的 `## ` 不参与小节切分（这里不需要切分，
 * 只需要**完整行**），因此直接按行即可——截断点永远落在行边界上。
 */
function textLines(text) {
  return splitLines(text);
}

/**
 * 计算一条正文的折叠预览（判据 6）。
 *
 * @param {string} text 正文（results.md / results-att 的 body）
 * @param {number} [limit] 折叠阈值（默认 {@link PROOF_COLLAPSE_LINES}）
 * @returns {{collapsed:boolean, head:string, lines:number, hiddenLines:number}}
 *   - `collapsed=false`（≤limit 行）⇒ `head` 是**全文**（不截断、不加省略标记），渲染侧不出控件；
 *   - `collapsed=true` ⇒ `head` 是前 limit 行的**完整文本**，`hiddenLines` 是剩余行数。
 */
function collapsePreview(text, limit) {
  const max = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : PROOF_COLLAPSE_LINES;
  const lines = textLines(text);
  if (lines.length <= max) return { collapsed: false, head: text, lines: lines.length, hiddenLines: 0 };
  return {
    collapsed: true,
    head: lines.slice(0, max).join("\n"),
    lines: lines.length,
    hiddenLines: lines.length - max,
  };
}

/** 两栏夹取（走马灯边界）。`total<=0` 恒返回 0（空态不越界）。 */
function clampCarouselIndex(index, total) {
  const n = Number.isFinite(total) && total > 0 ? Math.floor(total) : 0;
  if (n === 0) return 0;
  const i = Number.isFinite(index) ? Math.floor(index) : 0;
  if (i < 0) return 0;
  if (i > n - 1) return n - 1;
  return i;
}

/**
 * 走马灯单步移动（判据 7：←/→ 切换且边界不越界；**无自动播放**——本函数只响应显式操作）。
 * @param {number} index 当前下标
 * @param {number} delta -1=上一张 / +1=下一张
 * @param {number} total 总数
 * @returns {{index:number, changed:boolean}} `changed=false` ⇒ 已在边界（调用方不触发任何请求）
 */
function carouselStep(index, delta, total) {
  const cur = clampCarouselIndex(index, total);
  const next = clampCarouselIndex(cur + (Number.isFinite(delta) ? delta : 0), total);
  return { index: next, changed: next !== cur };
}

/**
 * 从 core 的 `proof` 投影中筛出**可走马灯的图片**（判据 7）。
 *
 * 只认 `previewable === true`（core 白名单判定）：客户端**不**看扩展名。
 * 关键副作用控制：本函数**不**读取任何 `exists` 之外的字段来发请求——`exists=false` 的条目
 * 仍保留在列表里（UI 渲染「缺失占位」），这样 1/N 的 N 与条目数一致、不因载荷变化跳号。
 *
 * @param {object|null|undefined} proof core 下发的 `detail.proof`
 * @returns {Array<{name:string, entry:object, exists:boolean, url:string}>}
 */
function proofCarouselImages(proof, urlOf) {
  const entries = proof && Array.isArray(proof.entries) ? proof.entries : [];
  const infos = new Map();
  const list = proof && Array.isArray(proof.attachments) ? proof.attachments : [];
  for (const a of list) {
    if (a && typeof a.name === "string") infos.set(a.name, a);
  }
  const out = [];
  const seen = new Set();
  for (const e of entries) {
    if (!e || typeof e.attachment !== "string" || !e.attachment) continue;
    if (seen.has(e.attachment)) continue;
    const info = infos.get(e.attachment);
    // 白名单唯一真源：只认 core 判定的 previewable；客户端不复制扩展名清单。
    if (!info || info.previewable !== true) continue;
    seen.add(e.attachment);
    out.push({
      name: e.attachment,
      entry: e,
      exists: info.exists === true,
      url: typeof urlOf === "function" ? urlOf(e.attachment) : "",
    });
  }
  return out;
}

/** 下载列表（判据 5/7）：**非图片**条目只给下载；图片条目同时出现在走马灯与下载列表。 */
function proofDownloads(proof) {
  const entries = proof && Array.isArray(proof.entries) ? proof.entries : [];
  const infos = new Map();
  const list = proof && Array.isArray(proof.attachments) ? proof.attachments : [];
  for (const a of list) {
    if (a && typeof a.name === "string") infos.set(a.name, a);
  }
  const out = [];
  const seen = new Set();
  for (const e of entries) {
    if (!e || typeof e.attachment !== "string" || !e.attachment) continue;
    if (seen.has(e.attachment)) continue;
    seen.add(e.attachment);
    const info = infos.get(e.attachment) || null;
    out.push({
      name: e.attachment,
      entry: e,
      exists: info ? info.exists === true : false,
      previewable: info ? info.previewable === true : false,
      size: info ? info.size : null,
      contentType: info ? info.contentType : null,
    });
  }
  return out;
}

/**
 * 解析诊断的稳定聚合（仅用于提示，**不参与**判据裁决）。
 * @returns {{total:number, unsafe:number, dangling:number, duplicate:number, unparsed:number}}
 */
function summarizeProofProblems(proof) {
  const problems = proof && Array.isArray(proof.problems) ? proof.problems : [];
  const out = { total: problems.length, unsafe: 0, dangling: 0, duplicate: 0, unparsed: 0 };
  for (const p of problems) {
    const code = p && p.code;
    if (code === "unsafe-ref") out.unsafe += 1;
    else if (code === "dangling-ref") out.dangling += 1;
    else if (code === "duplicate-ref") out.duplicate += 1;
    else if (code === "unparsed-ref") out.unparsed += 1;
  }
  return out;
}

/**
 * 来源标签（判据 9/10）：历史失效引用的**脱敏**展示。
 *
 * - 宿主临时目录/工作树 tmp/绝对路径一律折叠成「宿主临时目录（已失效）」这类**固定文案键**，
 *   绝不把 `/mnt/c/...`、`/home/...` 或 worktree 真实路径漏到界面；
 * - 其余来源按作者自述**原样**（截断到 120 字符），不补写、不猜测。
 *
 * @returns {{kind:"temp"|"self", text:string, i18nKey:string|null}}
 */
/**
 * 来源文本是否已被作者标注为「失效」。
 *
 * i18n-keep(category-a)：匹配用户/子代理**手写**的中文失效标注（「已失效（不可重建）」等），
 * 非 UI 文案源——它是输入侧匹配串，渲染出去的是 i18n 词条。
 */
function isExpiryMarkedSource(raw) {
  return /已失效|失效/i.test(raw) || /invalid|expired|missing/i.test(raw);
}

function proofSourceLabel(source) {
  const raw = typeof source === "string" ? source.trim() : "";
  // 绝对路径/盘符/宿主临时目录：统一脱敏为固定文案（不展示真实路径）。
  const looksLikeAbsolutePath = /(^|[^\w])(\/mnt\/[a-z]|\/home\/|\/tmp\/|\/var\/folders\/|[A-Za-z]:[\\/]|\.\.?\/)/i.test(raw);
  const markedInvalid = isExpiryMarkedSource(raw);
  if (looksLikeAbsolutePath) {
    return { kind: "temp", text: raw.slice(0, 120), i18nKey: "proof.sourceExpiredTemp" };
  }
  if (markedInvalid) return { kind: "self", text: raw.slice(0, 120), i18nKey: "proof.sourceExpired" };
  return { kind: "self", text: raw.slice(0, 120), i18nKey: null };
}

// >>>ESM-EXPORTS-START>>> (build script strips this block for browser bundle)
export { PROOF_COLLAPSE_LINES, splitLines, collapsePreview, clampCarouselIndex, carouselStep,
  proofCarouselImages, proofDownloads, summarizeProofProblems, proofSourceLabel, isExpiryMarkedSource };
// <<<ESM-EXPORTS-END<<<
