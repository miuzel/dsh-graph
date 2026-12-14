    // ===== g-667：看板纸条面板（快捷交互 = 带 intent 的纸条）=====
    //
    // 产品意图（负责人 2026-12-14）：让 goal-graph 的 UI 也像 dsh-graph 插件那样具备「发起润色」
    // 「派发子代理」这类**一键快捷交互**。插件跑在 DSH 进程内可直接调宿主 API；独立看板
    // （goal-graph serve）够不到 TUI 主管会话，所以**纸条就是这条通道**：
    //
    //   UI 想发起动作 → 写一张带 `payload.intent` 的纸条 → 主管在自己的回合结束时取走并自主决定。
    //
    // 硬边界（与 g-657/g-660/g-661 一致，本模块不得松动）：
    //   · 按钮**只写纸条**，从不派发/推进状态/结单；`intent` 是**请求**不是命令；
    //   · 写入只走既有 `POST /api/dsh-graph/requests`（不新增写路由），且必须带页面指纹
    //     `expected_root_fingerprint`（服务端「先拦后写」门禁，缺了指纹会被 409 拒绝）；
    //   · 三态与处理进度**只**读服务端下发的 `board.notes`（core `readBoardNotes` 验签 +
    //     事件折叠的唯一投影），前端不扫 `requests/` 目录、不自己解析事件。
    //
    // 挂载形态对齐 `supervisor-bar.js` 的 `SupervisorHeaderBadge`：一个 inline chip 挂在主管
    // statusline 内（`.dg-supervisor` 的同一行），点开才经 `dgOverlay` 弹出面板 ——
    // 随 statusline 展示而展示、隐藏而隐藏，绝不是常驻浮层。

    /**
     * 页面根指纹（**与 core `requestRootFingerprint` 逐字同算法**）：先 `resolve(workspace)` 规范化，
     * 再取 `sha256` 前 16 位 hex（core 对规范化后的 graphRoot 做同一件事；两侧输入字符串相同，
     * 规范化结果相同 ⇒ 指纹相同）。
     *
     * 为什么要 `resolve` 这一步：浏览器拿到的 workspace 可能是相对形态（独立看板的 adapter 标识是
     * `"standalone"`），而服务端权威一律对**绝对路径**取摘要。少了这一步，非绝对路径必然
     * `root_fingerprint_mismatch`（服务端拒绝，不静默放行，但用户会看到一个永远失败的表单）。
     * 规范化规则与 node `path.resolve` 对齐：POSIX 绝对路径去 `.`/`..`；非绝对路径无法在浏览器里
     * 得知进程 cwd ⇒ 不猜，直接返回 null（调用方按钮禁用并说明，而不是发一个注定被拒的请求）。
     */
    function dgNormalizeRootPath(path) {
      const text = String(path ?? "");
      if (!text.startsWith("/")) return null; // 非绝对路径：进程 cwd 只在服务端已知，客户端不猜
      const parts = [];
      for (const seg of text.split("/")) {
        if (seg === "" || seg === ".") continue;
        if (seg === "..") { parts.pop(); continue; }
        parts.push(seg);
      }
      return "/" + parts.join("/");
    }

    function dgRootFingerprintSync(path) {
      const normalized = dgNormalizeRootPath(path);
      if (!normalized) return null;
      const text = normalized;
      // 纯 JS SHA-256（FIPS 180-4）：输入是 UTF-8 字节，输出 hex 前 16 位。
      const K = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
      ];
      const bytes = (() => {
        if (typeof TextEncoder === "function") return Array.from(new TextEncoder().encode(text));
        const out = [];
        for (const ch of unescape(encodeURIComponent(text))) out.push(ch.charCodeAt(0));
        return out;
      })();
      const bitLen = bytes.length * 8;
      bytes.push(0x80);
      while (bytes.length % 64 !== 56) bytes.push(0);
      // 64 位大端长度（高位恒 0：本场景路径远小于 2^32 字节）
      for (let i = 7; i >= 0; i--) bytes.push(i >= 4 ? 0 : (i === 3 ? (bitLen >>> 24) & 255 : i === 2 ? (bitLen >>> 16) & 255 : i === 1 ? (bitLen >>> 8) & 255 : bitLen & 255));
      const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
      const rotr = (x, n) => ((x >>> n) | (x << (32 - n))) >>> 0;
      for (let off = 0; off < bytes.length; off += 64) {
        const w = new Array(64).fill(0);
        for (let i = 0; i < 16; i++) w[i] = ((bytes[off + i * 4] << 24) | (bytes[off + i * 4 + 1] << 16) | (bytes[off + i * 4 + 2] << 8) | bytes[off + i * 4 + 3]) >>> 0;
        for (let i = 16; i < 64; i++) {
          const s0 = (rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)) >>> 0;
          const s1 = (rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)) >>> 0;
          w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
        }
        let [a, b, c, d, e, f, g, hh] = H;
        for (let i = 0; i < 64; i++) {
          const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
          const ch = ((e & f) ^ (~e & g)) >>> 0;
          const t1 = (hh + S1 + ch + K[i] + w[i]) >>> 0;
          const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
          const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
          const t2 = (S0 + maj) >>> 0;
          hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
        }
        H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
        H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + hh) >>> 0;
      }
      return H.map((x) => x.toString(16).padStart(8, "0")).join("").slice(0, 16);
    }

    /**
     * 看板 workspace ⇒ 页面根指纹（与 core `requestRootFingerprint` 同算法、同输入）。
     *
     * 输入**就是 workspace 本身**：服务端权威的 `root_fingerprint` 是对 `resolve(graphRoot)` 取摘要，
     * 而看板拿到的 workspace 在独立形态下是 `"standalone"`、其解析结果正是服务的执行工作区根，
     * 二者的规范化文本一致 ⇒ 同输入同输出。插件形态下 workspace 是工作区绝对路径，服务端权威
     * 对 `resolve(与 workspace 同根)` 取摘要，结果同样一致。
     * 软链路径下二者可能不符 ⇒ 服务端拒绝（root_fingerprint_mismatch），绝不静默放行。
     */
    function dgNoteFingerprintFor(workspace) {
      if (typeof workspace !== "string" || !workspace.trim()) return null;
      return dgRootFingerprintSync(workspace);
    }

    /** 三态分组顺序（与 core `readBoardNotes` 的字段名一致）。 */
    const NOTE_LANES = ["todo", "doing", "done", "rejected"];

    /** 把 core 下发的 notes 投影归一成「可渲染」的最小事（缺字段一律显示为 —，绝不猜测）。 */
    function noteLaneLabelKey(lane) {
      return lane === "rejected" ? "notes.lane.rejected" : lane === "doing" ? "notes.lane.doing" : lane === "done" ? "notes.lane.done" : "notes.lane.todo";
    }

    /** 相对时间（「3 分钟前」的本地化片段）；非法时间给 null（由调用方显示 —）。 */
    function noteAgeText(iso, nowMs) {
      const t = typeof iso === "string" ? Date.parse(iso) : NaN;
      if (!Number.isFinite(t)) return null;
      const diff = Math.max(0, (nowMs ?? Date.now()) - t);
      const sec = Math.floor(diff / 1000);
      if (sec < 60) return `${sec}${dgT("notes.ageSec")}`;
      const min = Math.floor(sec / 60);
      if (min < 60) return `${min}${dgT("notes.ageMin")}`;
      const hour = Math.floor(min / 60);
      if (hour < 24) return `${hour}${dgT("notes.ageHour")}`;
      return `${Math.floor(hour / 24)}${dgT("notes.ageDay")}`;
    }

    /** 创建时间的可读形态：本地时间 + 相对时距（两者都显示，避免时区误读）。 */
    function noteCreatedText(iso, nowMs) {
      const t = typeof iso === "string" ? Date.parse(iso) : NaN;
      if (!Number.isFinite(t)) return dgT("notes.none");
      let local = "";
      try { local = new Date(t).toLocaleString(); } catch { local = iso; }
      const age = noteAgeText(iso, nowMs);
      return age ? `${local}（${age}）` : local;
    }

    /** 设计约束 g-667 判据 8：每条新增文案都必须 zh/en 双侧登记（此列表供测试逐条断言）。 */
    const NOTE_I18N_KEYS = [
      "supervisor.lastReport", "supervisor.lastReportTooltip", "supervisor.statusNoReport",
      "supervisor.sessionUnknown", "supervisor.sessionLabel", "supervisor.statusLabel",
      "notes.chip", "notes.chipTooltip", "notes.title", "notes.open", "notes.close",
      "notes.lane.todo", "notes.lane.doing", "notes.lane.done", "notes.lane.rejected",
      "notes.empty", "notes.unavailable", "notes.neverAuto",
      "notes.col.id", "notes.col.goal", "notes.col.action", "notes.col.intent", "notes.col.reason",
      "notes.col.created", "notes.col.step", "notes.col.claimedBy", "notes.col.receipt", "notes.col.rejectedReason",
      "notes.step.created", "notes.step.claimed", "notes.step.acked", "notes.step.rejected", "notes.step.gc_reclaimed",
      "notes.none", "notes.verdict.accepted", "notes.verdict.deferred", "notes.verdict.rejected",
      "notes.create.title", "notes.create.goal", "notes.create.goalPlaceholder", "notes.create.action",
      "notes.create.reason", "notes.create.reasonPlaceholder", "notes.create.intent", "notes.create.intentNone",
      "notes.submit", "notes.submitting", "notes.created", "notes.failed", "notes.reasonRequired",
      "notes.refresh", "notes.intent.polish", "notes.intent.dispatch",
      "notes.ageSec", "notes.ageMin", "notes.ageHour", "notes.ageDay", "notes.unverified",
      "quick.polish", "quick.polishTooltip", "quick.dispatch", "quick.dispatchTooltip",
      "quick.polishReason", "quick.dispatchReason", "quick.failed",
    ];

    /** 快捷交互的意图白名单：只有这两个能经按钮写入（未知值一律不发）。 */
    function noteIntentSpec(kind) {
      if (kind === "polish") return { intent: "polish", action: "note", reasonKey: "quick.polishReason" };
      if (kind === "dispatch") return { intent: "dispatch", action: "dispatch", reasonKey: "quick.dispatchReason" };
      return null;
    }

    /**
     * 写一张纸条（**唯一写入口**）：POST /api/dsh-graph/requests。
     *
     * 门禁口径全部落在服务端（权威形态 → 页面指纹 → 同源活跃接收方，先拦后写）；
     * 客户端只负责把页面指纹与意图如实带过去，并把服务端拒绝原因**原样**显示出来。
     */
    async function postBoardNote(input) {
      const body = {
        action: input.action,
        goal: input.goal ?? null,
        reason: input.reason,
        payload: input.intent ? { intent: input.intent } : {},
        expected_root_fingerprint: input.fingerprint,
      };
      const res = await fetch(input.url, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || data.ok !== true) {
        const err = data?.reason || data?.code || data?.message || `HTTP ${res.status}`;
        return { ok: false, error: String(err) };
      }
      return { ok: true, request: data.request ?? null };
    }

    /**
     * 归档已完成的纸条（g-667）：`POST /api/dsh-graph/requests/archive`（只作用 done/，服务端二次核验）。
     * 与写纸条同一套门禁：必须带 `expected_root_fingerprint`（缺即 400，绝不由服务端回填）。
     * 返回 `{ ok, archived[], skipped[] }` —— 部分失败**如实上报**，不做「看起来全成功」的乐观提示。
     */
    async function postArchiveNotes(input) {
      const res = await fetch(`${input.url}/archive`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ids: Array.isArray(input.ids) ? input.ids : [], reason: input.reason ?? "manual_archive", expected_root_fingerprint: input.fingerprint }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || data.ok !== true) {
        const err = data?.reason || data?.code || data?.message || `HTTP ${res.status}`;
        return { ok: false, error: String(err), archived: [], skipped: [] };
      }
      return { ok: true, archived: Array.isArray(data.archived) ? data.archived : [], skipped: Array.isArray(data.skipped) ? data.skipped : [] };
    }

    /** 看板载荷里的全部目标（版本/独立/backlog 三处，去重），供「新建纸条」下拉选择目标。 */
    function allGoalsForNotes(board) {
      const out = [];
      const seen = new Set();
      const push = (g) => {
        if (!g || !g.id || seen.has(g.id)) return;
        seen.add(g.id);
        out.push({ id: g.id, title: g.title ?? g.id, status: g.status ?? null });
      };
      for (const v of board?.versions ?? []) for (const g of v.goals ?? []) push(g);
      for (const g of board?.standalone ?? []) push(g);
      for (const g of board?.backlog ?? []) push(g);
      return out;
    }

    /** 单张纸条的一行（面板列表项）：id / 目标 / 动作 / 意图 / 理由 / 创建时间 + 进度与原因。 */
    /** 每张纸条的操作按钮（归档等）。**独立组件**：`NoteRow` 是被普通函数直接调用渲染的元素工厂，
     * 在其中直接闭包调用父级 handler 在部分构建路径下会丢失上下文（实测「点击无反应、不发请求」）；
     * 交给 React 渲染成独立元素，props 传递与 onClick 委托都走标准路径。 */
    function NoteRowActions(props) {
      const { note, onArchive } = props;
      if (!onArchive || note.lane !== "done") return null;
      return h("div", { className: "dg-note-actions", style: { display: "flex", gap: 6 } },
        h("button", {
          type: "button", className: "dg-btn dg-note-archive", "data-note-archive": note.id,
          style: { ...S.btn, fontSize: 11, padding: "1px 7px", whiteSpace: "nowrap" },
          title: dgT("notes.archive.singleTooltip"),
          onClick: () => onArchive([note.id]),
        }, dgT("notes.archive.single")));
    }

    function NoteRow(note, nowMs, onArchive) {
      const meta = { ...S.meta, fontSize: 11, color: "var(--dsw-alias-label-secondary, #d5d8e0)" };
      const stepText = dgT(`notes.step.${note.step ?? "created"}`);
      const claimedBy = note.claimed_by
        ? `${note.claimed_by.actor || dgT("notes.none")} · session=${note.claimed_by.session_id || dgT("notes.none")}${note.claimed_by.verified ? "" : `（${dgT("notes.unverified")}）`}`
        : null;
      const verdictKey = note.receipt?.verdict ? `notes.verdict.${note.receipt.verdict}` : null;
      const verdictText = verdictKey ? dgT(verdictKey) : null;
      return h("div", {
        key: note.id,
        className: "dg-note-row dg-note-" + (note.step ?? "created"),
        "data-note-id": note.id,
        "data-note-step": note.step ?? "created",
        style: { padding: "6px 8px", borderRadius: 4, border: "1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.22))", background: "rgba(128,128,128,.06)", display: "flex", flexDirection: "column", gap: 2 },
      },
        h("div", { style: { display: "flex", gap: 6, alignItems: "baseline", flexWrap: "wrap" } },
          h("code", { className: "dg-note-id", style: { fontSize: 11 } }, note.id),
          h("span", { className: "dg-note-action", style: meta }, `[${note.action ?? "note"}]`),
          note.intent ? h("span", { className: "dg-note-intent", style: { ...meta, fontWeight: 600, color: "var(--dsw-alias-brand-primary, #4c8dff)" } }, dgT(note.intent === "polish" ? "notes.intent.polish" : note.intent === "dispatch" ? "notes.intent.dispatch" : "notes.create.intentNone")) : null,
          h("span", { className: "dg-note-goal", style: meta }, note.goal ?? dgT("notes.none")),
          h("span", { className: "dg-note-created", style: meta }, noteCreatedText(note.created_at, nowMs))),
        h("div", { className: "dg-note-reason", style: { fontSize: 12, whiteSpace: "pre-wrap", wordBreak: "break-word", color: "var(--dsw-alias-label-primary, #e7e8ee)" } }, note.reason || dgT("notes.none")),
        h("div", { className: "dg-note-progress", style: { ...meta, display: "flex", gap: 8, flexWrap: "wrap" } },
          h("span", { className: "dg-note-step" }, `${dgT("notes.col.step")}: ${stepText}`),
          claimedBy ? h("span", { className: "dg-note-claimedby" }, `${dgT("notes.col.claimedBy")}: ${claimedBy}`) : null,
          verdictText ? h("span", { className: "dg-note-receipt" }, `${dgT("notes.col.receipt")}: ${verdictText}${note.receipt?.note ? ` · ${note.receipt.note}` : ""}`) : null),
        note.rejection
          ? h("div", { className: "dg-note-rejection", style: { ...meta, color: "var(--dsw-alias-state-error-primary, #f08080)" } },
              `${dgT("notes.col.rejectedReason")}: ${note.rejection.reason} (${note.rejection.event})`)
          : null,
        // g-667：只有**已完成**（已结单/被判拒）的纸条才有归档入口。未完成的不提供按钮 —— 服务端也会拒绝，
        // 这里不给「点了才知道不行」的死路。归档 = 移到 requests/archive/<YYYY-MM>/ 并写 request.archived。
        h(NoteRowActions, { key: `actions-${note.id}`, note, onArchive }));
    }

    /**
     * 新建纸条表单：目标 / 动作 / 理由（+ 可选意图）。目标取自看板现有目标（不可随意招造 ID）。
     * 提交后由调用方刷新 board（服务端是唯一真源，不乐观插入本地条目）。
     */
    function NoteCreateForm(props) {
      const { goals, fingerprint, url, onSubmit, busy, disabledReason } = props;
      const [goal, setGoal] = React.useState("");
      const [action, setAction] = React.useState("note");
      const [intent, setIntent] = React.useState("");
      const [reason, setReason] = React.useState("");
      const [note, setNote] = React.useState(null);
      const input = { ...S.promptInput, fontSize: 11, padding: "3px 6px" };
      const submit = async () => {
        if (busy) return;
        const text = reason.trim();
        if (!text) { setNote({ kind: "err", text: dgT("notes.reasonRequired") }); return; }
        setNote(null);
        const r = await postBoardNote({ url, fingerprint, goal: goal || null, action, intent, reason: text });
        if (r.ok) {
          setReason("");
          setNote({ kind: "ok", text: dgT("notes.created", { id: r.request?.id ?? "" }) });
          onSubmit?.(r);
        } else {
          setNote({ kind: "err", text: dgT("notes.failed", { err: r.error }) });
        }
      };
      return h("div", { className: "dg-note-create", "data-note-form": "1", style: { display: "flex", flexDirection: "column", gap: 4, padding: "8px 0", borderTop: "1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.25))" } },
        h("div", { style: { fontWeight: 700, color: "var(--dsw-alias-label-primary, #e7e8ee)" } }, dgT("notes.create.title")),
        h("label", { style: { fontSize: 11, opacity: .85 } }, dgT("notes.create.goal")),
        h("select", {
          className: "dg-note-goal-select", value: goal, disabled: busy,
          onChange: (e) => setGoal(e.target.value), style: { ...input, flex: "none" },
        },
          h("option", { value: "" }, dgT("notes.create.goalPlaceholder")),
          (goals ?? []).map((g) => h("option", { key: g.id, value: g.id }, `${g.id} · ${g.title ?? ""}`))),
        h("label", { style: { fontSize: 11, opacity: .85 } }, dgT("notes.create.action")),
        h("select", {
          className: "dg-note-action-select", value: action, disabled: busy,
          onChange: (e) => setAction(e.target.value), style: { ...input, flex: "none" },
        },
          ["note", "dispatch", "review", "nudge"].map((a) => h("option", { key: a, value: a }, a))),
        h("label", { style: { fontSize: 11, opacity: .85 } }, dgT("notes.create.intent")),
        h("select", {
          className: "dg-note-intent-select", value: intent, disabled: busy,
          onChange: (e) => setIntent(e.target.value), style: { ...input, flex: "none" },
        },
          h("option", { value: "" }, dgT("notes.create.intentNone")),
          h("option", { value: "polish" }, dgT("notes.intent.polish")),
          h("option", { value: "dispatch" }, dgT("notes.intent.dispatch"))),
        h("label", { style: { fontSize: 11, opacity: .85 } }, dgT("notes.create.reason")),
        h("textarea", {
          className: "dg-note-reason-input", value: reason, disabled: busy, rows: 2,
          placeholder: dgT("notes.create.reasonPlaceholder"),
          onChange: (e) => setReason(e.target.value),
          style: { ...input, flex: "none", resize: "vertical", fontFamily: "inherit" },
        }),
        h("div", { style: { display: "flex", gap: 6, alignItems: "center" } },
          h("button", {
            type: "button", className: "dg-btn dg-note-submit", disabled: busy || !!disabledReason,
            onClick: submit, style: { ...S.btn, fontSize: 11, padding: "3px 10px", opacity: busy || disabledReason ? .5 : 1 },
          }, dgT(busy ? "notes.submitting" : "notes.submit")),
          disabledReason ? h("span", { style: { fontSize: 11, opacity: .75 } }, dgT(disabledReason)) : null),
        note ? h("div", { className: "dg-note-form-note", style: { fontSize: 11, color: note.kind === "ok" ? "var(--dsw-alias-label-primary, #6ee7a0)" : "var(--dsw-alias-state-error-primary, #f08080)" } }, note.text) : null);
    }

    /**
     * 纸条面板正文：三态分组 + 被拒组 + 新建表单。
     * 数据全部来自 `board.notes`（服务端投影）；本组件**不写任何状态**，只发用户显式提交的纸条。
     */
    function NotePanelBody(props) {
      const { notes, goals, fingerprint, url, busy, onSubmit, disabledReason, onArchive } = props;
      const nowMs = Date.now();
      if (!notes || notes.unavailable) {
        return h("div", { className: "dg-notes-unavailable", style: { fontSize: 12, opacity: .85 } },
          dgT("notes.unavailable") + (notes?.unavailable ? ` (${notes.unavailable})` : ""));
      }
      return h("div", { style: { display: "flex", flexDirection: "column", gap: 6 } },
        h("div", { className: "dg-notes-never-auto", style: { fontSize: 11, opacity: .85 } }, dgT("notes.neverAuto")),
        // 已归档计数（来自事件流，不扫磁盘）：说明「归档只移出列表与验签范围，原件保留在 requests/archive/」。
        h("div", { className: "dg-notes-archived-count", style: { fontSize: 11, opacity: .8 } },
          `${dgT("notes.archive.count")}: ${Number(notes?.counts?.archived ?? 0)}`),
        NOTE_LANES.map((lane) => {
          const items = Array.isArray(notes[lane]) ? notes[lane] : [];
          const completedIds = items.filter((n) => n.lane === "done").map((n) => n.id);
          return h("div", { key: lane, className: `dg-note-lane dg-note-lane-${lane}`, "data-note-lane": lane },
            h("div", { style: { display: "flex", alignItems: "center", gap: 6, marginBottom: 2 } },
              h("div", { style: { fontWeight: 700, fontSize: 12, color: "var(--dsw-alias-label-primary, #e7e8ee)" } }, `${dgT(noteLaneLabelKey(lane))} (${items.length})`),
              // 批量归档：只对 done 泳道出现，且只有真的存在已完成条目时才可点。
              onArchive && lane === "done" && completedIds.length
                ? h("button", {
                    type: "button", className: "dg-btn dg-notes-archive-all", "data-archive-all": lane,
                    style: { ...S.btn, fontSize: 11, padding: "1px 7px", marginLeft: "auto", whiteSpace: "nowrap" },
                    title: dgT("notes.archive.allTooltip"),
                    onClick: () => onArchive(completedIds),
                  }, dgT("notes.archive.all"))
                : null),
            items.length
              ? h("div", { style: { display: "flex", flexDirection: "column", gap: 4 } }, items.map((n) => NoteRow(n, nowMs, onArchive)))
              : h("div", { style: { fontSize: 11, opacity: .75 } }, dgT("notes.empty")));
        }),
        h(NoteCreateForm, { goals, fingerprint, url, onSubmit, busy, disabledReason }));
    }

    /**
     * 主管 statusline 里的纸条 chip（对齐 `SupervisorHeaderBadge` 形态）。
     *
     * 只在「服务端给出主管会话」且当前看板拿到 workspace 时渲染 —— 与 statusline 同显同隐。
     * 点击弹出面板（`dgOverlay`，与关照面板同一套 portal，脱离宿主 header 的 overflow:clip）。
     */
    function NoteStatusChip(props) {
      const { notes, workspace, fingerprint, goals: goalsRaw, board, onChanged, onQuery, disabledReason } = props;
      const [open, setOpen] = React.useState(false);
      const [busy, setBusy] = React.useState(false);
      const [formErr, setFormErr] = React.useState(null);
      // 归档计数**不计入** chip 的「纸条 N」：它已移出待处理范围（只在不透明地提示「历史归档了多少」）。
      const counts = notes?.counts ?? { todo: 0, doing: 0, done: 0, rejected: 0, archived: 0 };
      const total = (counts.todo ?? 0) + (counts.doing ?? 0) + (counts.done ?? 0) + (counts.rejected ?? 0);
      const [archiveErr, setArchiveErr] = React.useState(null);
      const url = workspace ? `/api/dsh-graph/requests?workspace=${encodeURIComponent(workspace)}` : null;
      // 目标清单可以由调用方直接给 board 载荷（插件内），也可以给已展开的数组（独立形态/测试）；
      // 两者都只是**选择列表**，不是目标真源（真源仍是 board）。
      const goals = Array.isArray(goalsRaw) ? goalsRaw : allGoalsForNotes(board ?? goalsRaw);
      if (!workspace) return null;
      const submit = (result) => {
        if (result?.ok) { onChanged?.(); return; }
        setFormErr(result?.error ? dgT("notes.failed", { err: result.error }) : null);
      };
      const archive = async (ids) => {
        if (!Array.isArray(ids) || !ids.length || !url) return;
        setArchiveErr(null);
        const out = await postArchiveNotes({ url, ids, fingerprint });
        if (!out.ok) { setArchiveErr(dgT("notes.archive.failed", { err: out.error })); return; }
        if (out.skipped.length) {
          setArchiveErr(dgT("notes.archive.partial", { n: String(out.skipped.length), why: out.skipped.map((x) => `${x.id}:${x.reason}`).join(", ") }));
        }
        if (out.archived.length) onChanged?.();
      };
      const chipStyle = {
        display: "inline-flex", alignItems: "center", gap: 4, whiteSpace: "nowrap",
        borderRadius: 6, padding: "2px 7px", fontSize: 11, lineHeight: 1.4, flexShrink: 0,
        border: "1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.25))",
        background: "var(--dsw-alias-fill-tsp-secondary, rgba(128,128,128,.12))",
        // 独立看板没有宿主主题变量 ⇒ 回退色必须可读（不能是 inherit：statusline 容器可能没有显式 color）。
        color: "var(--dsw-alias-label-secondary, #d5d8e0)", cursor: "pointer",
        fontVariantNumeric: "tabular-nums",
      };
      return h("span", { className: "dg-notes-chip-wrap", style: { position: "relative", display: "inline-flex", flexShrink: 0 } },
        h("button", {
          type: "button",
          className: "dg-notes-chip",
          "aria-haspopup": "dialog",
          "aria-expanded": open ? "true" : "false",
          "aria-label": dgT("notes.open"),
          title: dgT("notes.chipTooltip", { todo: counts.todo ?? 0, doing: counts.doing ?? 0, done: counts.done ?? 0, rejected: counts.rejected ?? 0 }),
          style: chipStyle,
          onClick: () => { setOpen((v) => !v); onQuery?.(); },
        }, dgT("notes.chip", { n: total })),
        open
          ? dgOverlay({
              role: "dialog", "aria-label": dgT("notes.title"), className: "dg-notes-panel",
              style: { position: "fixed", zIndex: 1000, right: 16, top: 56, width: 520, maxWidth: "calc(100vw - 32px)", maxHeight: "calc(100vh - 72px)", overflowY: "auto", boxSizing: "border-box", padding: 10, borderRadius: 8, fontSize: 12, lineHeight: 1.5, border: "1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.3))", // 独立看板（goal-graph serve）没有宿主主题变量 ⇒ 必须给出**不透明**回退色：
      // `var(--dsw-alias-bg-elevated, #262626)` 在无变量时会退到宿主继承/透明，文本与背景同色看不见。
      background: "var(--dsw-alias-bg-elevated, var(--dsw-alias-bg-layer-1, #262626))", color: "var(--dsw-alias-label-primary, #e7e8ee)", boxShadow: "0 6px 24px rgba(0,0,0,.35)" },
            },
            h("div", { style: { display: "flex", alignItems: "center", gap: 8, marginBottom: 6 } },
              h("div", { style: { fontWeight: 700, color: "var(--dsw-alias-label-primary, #e7e8ee)" } }, dgT("notes.title")),
              h("button", {
                type: "button", className: "dg-btn dg-notes-refresh", style: { ...S.btn, fontSize: 11, padding: "2px 8px", marginLeft: "auto" },
                onClick: () => onQuery?.(),
              }, dgT("notes.refresh")),
              h("button", {
                type: "button", className: "dg-btn dg-notes-close", style: { ...S.btn, fontSize: 11, padding: "2px 8px" },
                onClick: () => setOpen(false),
              }, dgT("notes.close"))),
            formErr ? h("div", { style: { fontSize: 11, color: "var(--dsw-alias-state-error-primary, #f08080)" } }, formErr) : null,
            archiveErr ? h("div", { className: "dg-notes-archive-err", style: { fontSize: 11, color: "var(--dsw-alias-state-error-primary, #f08080)", marginBottom: 4 } }, archiveErr) : null,
            h(NotePanelBody, { notes, goals, fingerprint, url, busy, onSubmit: submit, disabledReason, onArchive: archive }))
          : null);
    }

    /**
     * 目标卡片上的快捷交互（📝 定义/润色 · 🚀 执行/派发）。
     *
     * **只写纸条，不直接执行任何事**：不派发子代理、不推进状态、不生成提示词。
     * 需要页面指纹（服务端写门禁要求）；缺指纹时按钮禁用并如实说明原因，绝不静默失败。
     */
    function QuickNoteActions(props) {
      const { goalId, workspace, fingerprint, onChanged } = props;
      const [busy, setBusy] = React.useState(null);
      const [note, setNote] = React.useState(null);
      const url = workspace ? `/api/dsh-graph/requests?workspace=${encodeURIComponent(workspace)}` : null;
      if (!url) return null;
      // 卡片挂载时就现取一次页面根指纹（kanban 只在 workspace/session 变化时取；这里补一次，
      // 保证「打开看板后立刻点快捷键」也有指纹可带）；取不到 ⇒ 按钮禁用并说明原因。
      React.useEffect(() => { onChanged?.(); }, []);
      const send = async (kind) => {
        const spec = noteIntentSpec(kind);
        if (!spec || busy) return;
        setBusy(kind);
        setNote(null);
        const r = await postBoardNote({
          url, fingerprint, goal: goalId, action: spec.action, intent: spec.intent, reason: dgT(spec.reasonKey),
        });
        if (r.ok) {
          setNote({ kind: "ok", text: dgT("notes.created", { id: r.request?.id ?? "" }) });
          onChanged?.();
        } else {
          setNote({ kind: "err", text: dgT("quick.failed", { err: r.error }) });
        }
        setBusy(null);
      };
      const disabled = !fingerprint;
      const btn = (kind, labelKey, tipKey) => h("button", {
        type: "button",
        className: `dg-btn dg-quick dg-quick-${kind}`,
        title: dgT(tipKey),
        "aria-label": dgT(tipKey),
        disabled: disabled || !!busy,
        style: { ...S.btn, fontSize: 11, padding: "2px 8px", whiteSpace: "nowrap", flexShrink: 0, opacity: disabled || busy ? .5 : 1 },
        onClick: (e) => { e.stopPropagation?.(); send(kind); },
      }, dgT(labelKey));
      // 卡片在泳道里很窄：容器必须**换行**（flex-wrap）且按钮 `white-space: nowrap`，
      // 否则两个中文按钮会被逐字折行挤成一列（真实截图里见到的「定·义/润·色」竖排）。
      return h("div", { className: "dg-quick-actions", style: { display: "flex", flexWrap: "wrap", gap: 4, alignItems: "center" } },
        btn("polish", "quick.polish", "quick.polishTooltip"),
        btn("dispatch", "quick.dispatch", "quick.dispatchTooltip"),
        disabled ? h("span", { style: { fontSize: 10, opacity: .6 } }, dgT("notes.unavailable")) : null,
        note
          ? h("span", { className: "dg-quick-note", style: { fontSize: 10, wordBreak: "break-word", color: note.kind === "ok" ? "var(--dsw-alias-label-primary, #6ee7a0)" : "var(--dsw-alias-state-error-primary, #f08080)" } }, note.text)
          : null);
    }
