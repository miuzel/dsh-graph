    // g-736：目标描述编辑窗口的图片附件上传客户端纯函数（零 DOM、零 fetch，可独立单测）。
    //
    // 复用既有附件链路：POST /api/dsh-graph/store-attachment（原始二进制上传，服务端走
    // storeAttachment → sanitizeAttachmentPath / realpath 包含 / 大小写别名），返回
    // `{ ok, name, ref }`；客户端只负责把浏览器的 File/Blob 转成请求与引用。
    //   - 约定路径：`proof/<goal>/<基名>-<时间戳>.<ext>`（proof/<goal>/ 为仓库既有约定目录；
    //     时间戳避免多张同名截图互相把对方顶成 -<digest> 重名）；
    //   - 文件名中的中文/空格/非法字符归一为 `-`（服务端 sanitizeAttachmentPath 只接受
    //     [A-Za-z0-9._-]；不合法时由服务端 400 拒绝，客户端不绕过校验）；
    //   - 只接受位图（png/jpg/jpeg/gif/webp）：与 core 的 INLINE_IMAGE_EXTS 白名单一致，
    //     svg/html/md 等强制下载类型不进入描述内联图片（服务器仍强制 attachment，防 XSS）。

    /** 位图扩展名白名单（与服务端 INLINE_IMAGE_EXTS 同集合；客户端只在选择/粘贴时预筛）。 */
    const GOAL_ATTACHMENT_IMAGE_EXTS = ["png", "jpg", "jpeg", "gif", "webp"];

    /** 从文件名取小写扩展名（无扩展名返回空串）。 */
    function goalAttachmentImageExt(fileName) {
      const s = String(fileName ?? "").trim();
      const dot = s.lastIndexOf(".");
      if (dot <= 0 || dot === s.length - 1) return "";
      return s.slice(dot + 1).toLowerCase();
    }

    /** 是否为可内联的位图类型（按文件名后缀；不给后缀时退回 MIME）。 */
    function isGoalAttachmentImage(file) {
      const name = String(file?.name ?? "");
      let ext = goalAttachmentImageExt(name);
      if (!ext) {
        const mime = String(file?.type ?? "").toLowerCase();
        if (mime === "image/png") ext = "png";
        else if (mime === "image/jpeg" || mime === "image/jpg") ext = "jpg";
        else if (mime === "image/gif") ext = "gif";
        else if (mime === "image/webp") ext = "webp";
      }
      return GOAL_ATTACHMENT_IMAGE_EXTS.includes(ext);
    }

    /**
     * 计算附件落盘相对名（随目标约定目录 proof/<goal>/）。
     * 基名只保留 [A-Za-z0-9._-]，非 ASCII/非法字符统一折成 `-`；空基名回退 `image`；
     * 追加时间戳防同名覆盖（storeAttachment 内容不同会追加 digest，但 UI 希望名字可预期）。
     */
    function goalAttachmentName(goalId, fileName, stamp) {
      const gid = String(goalId ?? "").replace(/[^A-Za-z0-9._-]/g, "-").replace(/^-+|-+$/g, "") || "goal";
      const raw = String(fileName ?? "").replace(/\\/g, "/");
      const base0 = raw.split("/").pop() ?? "";
      let ext = goalAttachmentImageExt(base0);
      const dot = base0.lastIndexOf(".");
      let stemRaw = base0;
      if (dot >= 0) {
        const tail = base0.slice(dot + 1).toLowerCase();
        if (GOAL_ATTACHMENT_IMAGE_EXTS.includes(tail)) {
          ext = tail; // ".png" 也按扩展名识别（点号前无基名 → 回退 image）
          stemRaw = base0.slice(0, dot);
        } else if (ext) {
          stemRaw = base0.slice(0, dot);
        }
      }
      const stem = stemRaw
        .replace(/[^A-Za-z0-9._-]+/g, "-")
        .replace(/-+/g, "-")
        .replace(/^-+|-+$/g, "")
        .replace(/\.+$/g, "")
        .replace(/^\.+/, "");
      return `proof/${gid}/${stem || "image"}-${stamp}.${ext || "png"}`;
    }

    /** 读取浏览器 Blob/File 的全部字节（text/arrayBuffer 任一可用）。 */
    function readGoalAttachmentBytes(blob) {
      if (blob && typeof blob.arrayBuffer === "function") return blob.arrayBuffer();
      if (blob && typeof blob.text === "function") return blob.text().then((s) => new TextEncoder().encode(s));
      return Promise.resolve(new Uint8Array(0));
    }

    /**
     * 上传一张图片附件（原始二进制 → POST /api/dsh-graph/store-attachment?name=<相对名>）。
     * 返回 `{ ok, name, ref }` 或 `{ ok:false, error }`（不抛错，调用方展示 note）。
     */
    async function uploadGoalImageAttachment(goalId, file, opts) {
      const o = opts || {};
      const stamp = o.stamp ?? String(Date.now());
      const name = goalAttachmentName(goalId, file?.name ?? "image.png", stamp);
      try {
        const bytes = await readGoalAttachmentBytes(file);
        const url = graphUrl("/api/dsh-graph/store-attachment") + "&name=" + encodeURIComponent(name);
        const r = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/octet-stream" },
          body: bytes,
        });
        const data = await r.json();
        if (!data || data.ok !== true || typeof data.ref !== "string") {
          return { ok: false, error: String(data?.error ?? dgT("attachment.uploadFail")) };
        }
        const safeName = typeof data.name === "string" && data.name ? data.name : name;
        const ref = typeof data.ref === "string" && data.ref ? data.ref : "@att/" + safeName;
        return { ok: true, name: safeName, ref };
      } catch (e) {
        return { ok: false, error: String(e?.message ?? e) };
      }
    }

    /** 插入引用到描述文本：返回新文本；已有该引用时原样返回。 */
    function insertAttachmentRef(text, ref) {
      const cur = String(text ?? "");
      if (!ref) return cur;
      if (cur.includes(ref)) return cur;
      if (cur.trim() === "") return ref;
      return cur.replace(/\s*$/, "") + "\n" + ref;
    }

// >>>ESM-EXPORTS-START>>> (build script strips this block for browser bundle)
export {
  GOAL_ATTACHMENT_IMAGE_EXTS,
  goalAttachmentImageExt,
  isGoalAttachmentImage,
  goalAttachmentName,
  insertAttachmentRef,
  uploadGoalImageAttachment,
};
// <<<ESM-EXPORTS-END<<<
