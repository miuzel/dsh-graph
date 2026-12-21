// dsh-graph 右侧栏文件资源地址纯函数模块（g-732）
// 客户端是独立打包的浏览器 bundle，不能直接 import DSH 的
// @deepseek-ai/dsh-util-workspace-path，故按同一规范本地实现：
//   dsh-resource://file/session/<sessionId>/<encoded absolute path>
// 路径按 `/` 分段、每段 encodeURIComponent（保留 Windows 盘符 `:` 字面量），
// `\` 归一化为 `/`，独占的前导 `./` 丢弃；该实现由单测与 DSH 规范逐项对账。

/* exported normalizeSidebarFilePath, isAbsoluteSidebarFilePath, sidebarFileAddress */

/** 编码一个会话 id 或路径分段；`:` 保持字面量（Windows 盘符按原样显示）。 */
function encodeSidebarFileSegment(segment) {
  return encodeURIComponent(segment).replace(/%3A/gi, ":");
}

/** 归一化路径：`\` → `/`，去掉独占的前导 `./`。 */
function normalizeSidebarFilePath(path) {
  if (typeof path !== "string") return "";
  return path.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
}

/** 是否为绝对路径（POSIX 根、Windows 盘符或 UNC）。 */
function isAbsoluteSidebarFilePath(path) {
  const normalized = normalizeSidebarFilePath(path);
  if (!normalized) return false;
  if (normalized.charAt(0) === "/") return true;
  return /^[A-Za-z]:\//.test(normalized);
}

/**
 * 构造右侧栏文件资源地址（与 DSH sessionFileAddress 同规范；纯函数、不碰磁盘）。
 * @param {string} sessionId - 解析相对路径的会话 id。
 * @param {string} path - 绝对或相对路径；`\` 归一化为 `/`。
 * @returns {string|null} 地址；输入不完整时为 null。
 */
function sidebarFileAddress(sessionId, path) {
  if (typeof sessionId !== "string" || !sessionId) return null;
  if (typeof path !== "string" || !path) return null;
  const normalized = normalizeSidebarFilePath(path);
  if (!normalized) return null;
  const encodedPath = normalized.split("/").map(encodeSidebarFileSegment).join("/");
  return "dsh-resource://file/session/" + encodeSidebarFileSegment(sessionId) + "/" + encodedPath;
}

// >>>ESM-EXPORTS-START>>> (build script strips this block for browser bundle)
export { normalizeSidebarFilePath, isAbsoluteSidebarFilePath, sidebarFileAddress };
// <<<ESM-EXPORTS-END<<<
