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
     * 接收方可用性的复取周期（ms）。
     *
     * 插件侧主管回合结束（`running → idle`）后约 2s 才自动投递纸条；hook 心跳租约 120s、
     * http-mcp 会话租约 30min。取 10s 与最短的两处状态翻转（~2s 投递延迟 + 120s 心跳）
     * 都留了余量，同时不至于让看板刷新过于频繁。
     */
    const RECEIVER_STATUS_POLL_MS = 10_000;

    /**
     * 纸条集合 url（带 `?workspace=`）⇒ 归档 url（**路径段** `/archive` + 原 query）。
     *
     * 集合 url 形如 `/api/dsh-graph/requests?workspace=<enc>`；归档路由是
     * `/api/dsh-graph/requests/archive?workspace=<enc>`。两者唯一差别是路径尾段，query 原样保留。
     * 用字符串切分（不依赖 `URL` 构造器的 base 解析），并对非预期形状**返回 null**（调用方禁用入口），
     * 绝不回落到「拼在 query 后面」那种会产生错误路由的形态。
     */
    function dgArchiveNotesUrl(collectionUrl) {
      if (typeof collectionUrl !== "string") return null;
      const q = collectionUrl.indexOf("?");
      const pathname = q === -1 ? collectionUrl : collectionUrl.slice(0, q);
      const search = q === -1 ? "" : collectionUrl.slice(q);
      if (!pathname.endsWith("/requests")) return null;
      return `${pathname}/archive${search}`;
    }

    /**
     * g-667 追加（范围 B）：纸条集合 url ⇒ **作废** url（与 `dgArchiveNotesUrl` 逐字同形）。
     *
     * 非预期形状返回 null（调用方禁用入口），绝不回落到「拼在 query 后面」那种错误路由 ——
     * 那正是 g-667 上一轮归档按钮的实际缺陷（点归档反而新建了一张纸条）。
     */
    function dgRevokeNotesUrl(collectionUrl) {
      if (typeof collectionUrl !== "string") return null;
      const q = collectionUrl.indexOf("?");
      const pathname = q === -1 ? collectionUrl : collectionUrl.slice(0, q);
      const search = q === -1 ? "" : collectionUrl.slice(q);
      if (!pathname.endsWith("/requests")) return null;
      return `${pathname}/revoke${search}`;
    }

    /**
     * ⚠️ BLOCKER#2（g-667 返工）：**不再**在页面本地算根指纹。
     *
     * 旧实现把 `sha256(workspace 字符串)` 当作页面根指纹，但服务端权威哈希的是
     * `requestRootFingerprint(canonicalGraphRoot)` = `sha256(realpath(<ws>/.dsh-graph))`：
     *   · 插件形态：workspace 是工作区目录，权威哈希的是 `<ws>/.dsh-graph` ⇒ **恒不匹配**（409）；
     *   · 独立形态：workspace 标识是 `"standalone"`，不是绝对路径 ⇒ 旧函数恒返回 null ⇒
     *     卡片按钮永久禁用、表单与归档恒 400 `missing_root_fingerprint`。
     * 而且浏览器里没有 `realpath`，Windows 路径也不适用 —— 本地算哈希这条路**在任何形态下都不可行**。
     *
     * 正确做法（g-657 §9.2）：页签加载时**从只读接口一次性 pin** 权威指纹，之后原样回传。
     * `dgPinRootFingerprint(url)` 只读、无副作用；失败返回 null（调用方禁用写入口并显示原因）。
     */
    async function dgPinRootFingerprint(collectionUrl) {
      const st = await dgPinRequestStatus(collectionUrl);
      return st?.fingerprint ?? null;
    }

    /**
     * g-668：只读接口的**一次性 pin**，同时取「根指纹」与「接收方可用性」。
     *
     * 负责人裁定：纸条是持久化投递载体，**没有在线接收方 ≠ 丢失**，只是延迟送达（可到 TUI
     * 提醒主管从 `.dsh-graph` 提取）。因此 `receiverBound` 只用于选提示文案，**绝不**用来
     * 禁用写入口 —— 无接收方时按钮照样可点、纸条照样落盘。
     *
     * 两侧字段名不同但同义：独立服务侧 `receiverBound`（hook / http-mcp 租约），
     * 插件侧 `supervisorBound`（已登记主管会话是否 live）。缺字段一律按 `false`（保守提示），
     * **不**推断成「已实时送达」。
     */
    async function dgPinRequestStatus(collectionUrl) {
      if (typeof collectionUrl !== "string" || !collectionUrl) return null;
      try {
        const res = await fetch(collectionUrl, { method: "GET", credentials: "same-origin" });
        const data = await res.json().catch(() => null);
        const fp = data?.rootFingerprint;
        const okFp = res.ok && data?.ok === true && typeof fp === "string" && /^[a-f0-9]{16}$/.test(fp);
        if (!okFp) return null;
        const bound = data?.receiverBound === true || data?.supervisorBound === true;
        return { fingerprint: fp, receiverBound: bound };
      } catch { return null; }
    }

    /**
     * 页签级「一次 pin」+ **周期性复取**：`collectionUrl` 变化（换工作区）时重置并重新取。
     *
     * ⚠️ g-668（返工非阻塞#1）：**必须**是单次 GET 的单例 hook。上一版把它拆成
     * `usePinnedRootFingerprint` + `usePinnedReceiverBound` 两个 hook，各自 `fetch(collectionUrl)`，
     * 而两者取的是**同一个** `GET /api/dsh-graph/requests` ⇒ 看板挂载即发两次完全相同的请求。
     * 「根指纹」与「接收方可用性」本来就是同一响应的两个字段，拆开只会制造漂移与浪费。
     *
     * 返回 `{ fingerprint, receiverBound }`：
     *   · `fingerprint === null` ⇒ 权威不可用（插件未启用纸条通道 / 服务无共享权威 / 未登录），
     *     调用方据此**禁用**写入口并展示原因，绝不发一个注定被拒的请求；
     *   · `receiverBound === null` ⇒ 尚未取到（不显示任何接收方提示，避免闪出一个错的结论）。
     *
     * **为什么不是只 pin 一次**：接收方可用性是**随主管状态变化**的活状态——插件侧主管回合结束
     * （`running → idle`）后约 2s 才会自动投递纸条，期间 `supervisorBound` 为 false；独立服务侧
     * hook / http-mcp 租约也会上线、过期、续租。若只在挂载时取一次，用户恰好在主管执行回合期间
     * 打开看板，就会一直看到「无在线接收方，需提醒主管提取」，而该提示 2s 后已不再成立 ⇒
     * 诱发多余的人工提醒。故按 `RECEIVER_STATUS_POLL_MS` 周期复取。
     *
     * 边界：`document.hidden` 时跳过（后台标签不空转）；页面重新可见时立即补取一次。
     * **仅决定提示文案**——写入放行与否从不由它决定（g-668 已移除无接收方拒写）。
     */
    function usePinnedRequestStatus(collectionUrl) {
      const [status, setStatus] = React.useState({ fingerprint: null, receiverBound: null });
      React.useEffect(() => {
        setStatus({ fingerprint: null, receiverBound: null });
        if (!collectionUrl) return undefined;
        let alive = true;
        let timer = null;
        const sync = () => {
          dgPinRequestStatus(collectionUrl).then((st) => {
            if (!alive) return;
            const fingerprint = st?.fingerprint ?? null;
            const receiverBound = st ? st.receiverBound === true : null;
            // 诊断出口（渲染证据脚本读；不参与业务）：暴露「页面实际 pin 到的值」，
            // 供脚本核对它与服务端权威/核心算法一致 —— 而不是让脚本自己算一个来比对。
            try {
              if (typeof window !== "undefined") {
                window.__dgPinnedRootFingerprint = fingerprint;
                window.__dgReceiverBound = receiverBound;
              }
            } catch { /* 忽略 */ }
            setStatus({ fingerprint, receiverBound });
          }).catch(() => { if (alive) setStatus({ fingerprint: null, receiverBound: null }); });
        };
        const tick = () => {
          try {
            if (typeof document !== "undefined" && document.hidden) return;
          } catch { /* 忽略 */ }
          sync();
        };
        const onVisible = () => { if (!alive) return; tick(); };
        sync();
        timer = setInterval(tick, RECEIVER_STATUS_POLL_MS);
        try {
          if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisible);
        } catch { /* 忽略 */ }
        return () => {
          alive = false;
          if (timer) clearInterval(timer);
          try {
            if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisible);
          } catch { /* 忽略 */ }
        };
      }, [collectionUrl]);
      return status;
    }

    /**
     * 单行化：把任意换行/制表/连续空白折成一个空格。
     *
     * 中等#3（g-667 返工）：`intent` 是**来自纸条 payload 的外部数据**，可能带换行（历史纸条、手写文件、
     * 非本 UI 的写入方）。它渲染在状态行里，若原样输出会把整行撑成多行、挤乱同一行的其它徽标。
     * 只对「单行徽标」用；`reason` 仍走 `whiteSpace: pre-wrap`（多行理由是有意保留的）。
     */
    function dgOneLine(text) {
      return String(text ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();
    }

    /** 三态分组顺序（与 core `readBoardNotes` 的字段名一致）。
     *  g-667 追加：`revoked` 是**只读历史桶**（作废原件在 requests/revoked/），不是操作泳道，
     *  但必须显示 —— 否则用户会以为「作废 = 纸条丢了」。 */
    const NOTE_LANES = ["todo", "doing", "done", "rejected", "revoked"];

    /**
     * g-667 追加（范围 B）：各泳道作废所需的**确认步数**。
     *
     * 负责人裁定：「删除 doing 的条需要多重确认，让用户自己决定」。
     *   · `todo/`：单次确认（写错/发不出去的纸条，撤回风险低）；
     *   · `doing/`：**至少二次确认**（已被领用 ⇒ 作废会强行中断主管正在进行的工作）。
     * 步数在这里是唯一真源，UI 的按钮文案与「第 n 步，共 N 步」都从它派生，绝不另写一个常数。
     */
    const NOTE_REVOKE_STEPS = { todo: 1, doing: 2 };

    /** 该泳道是否提供作废入口（只有在途泳道：todo / doing）。归档泳道 done 与历史桶一律不给。 */
    function noteRevokeStepsFor(lane) {
      const n = NOTE_REVOKE_STEPS[lane];
      return Number.isFinite(n) && n > 0 ? n : 0;
    }

    /** 把 core 下发的 notes 投影归一成「可渲染」的最小事（缺字段一律显示为 —，绝不猜测）。 */
    function noteLaneLabelKey(lane) {
      if (lane === "rejected") return "notes.lane.rejected";
      if (lane === "revoked") return "notes.lane.revoked";
      if (lane === "doing") return "notes.lane.doing";
      if (lane === "done") return "notes.lane.done";
      return "notes.lane.todo";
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
      "notes.receiver.bound", "notes.receiver.unbound", "notes.receiver.chipUnbound", "notes.createdOffline",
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
      // g-667 追加（范围 B）：作废入口的每一句文案都必须 zh/en 双侧登记。
      "notes.archive.single", "notes.archive.singleTooltip", "notes.archive.all", "notes.archive.allTooltip",
      "notes.archive.count", "notes.archive.failed", "notes.archive.partial",
      "notes.revoke.single", "notes.revoke.singleTooltip", "notes.revoke.todoTitle", "notes.revoke.todoBody",
      "notes.revoke.doingTitle", "notes.revoke.doingRisk", "notes.revoke.claimedByUnknown",
      "notes.revoke.step", "notes.revoke.confirm", "notes.revoke.final", "notes.revoke.cancel",
      "notes.revoke.failed", "notes.revoke.partial", "notes.revoke.auditHint",
      "notes.lane.revoked", "notes.step.revoked", "notes.revoke.count",
      "notes.revoke.by", "notes.revoke.reason", "notes.revoke.from",
      // g-673：已作废泳道默认折叠，展开/收起标识与提示文案。
      "notes.revoked.expand", "notes.revoked.collapse",
      "notes.revoked.expandTooltip", "notes.revoked.collapseTooltip",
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
      // g-668：回带接收方可用性（插件侧 `supervisorBound` / 服务侧 `receiverBound`），
      // 让「已写入」这句提示能如实区分「主管会收到」与「已存下、需人工提醒」。
      const bound = data.receiverBound === true || data.supervisorBound === true;
      return { ok: true, request: data.request ?? null, receiverBound: bound };
    }

    /**
     * 归档已完成的纸条（g-667）：`POST /api/dsh-graph/requests/archive`（只作用 done/，服务端二次核验）。
     * 与写纸条同一套门禁：必须带 `expected_root_fingerprint`（缺即 400，绝不由服务端回填）。
     * 返回 `{ ok, archived[], skipped[] }` —— 部分失败**如实上报**，不做「看起来全成功」的乐观提示。
     *
     * ⚠️ BLOCKER#1（g-667 返工）：`/archive` 必须拼成**路径段**，不能拼在带 query 的 url 之后。
     * 旧实现 `${url}/archive` 在 `url = ".../requests?workspace=..."` 时产出
     * `.../requests?workspace=.../archive` —— query 值被 `/archive` 污染，服务端路由看到的仍是
     * `/api/dsh-graph/requests`，于是**点击归档反而新建一张 reason=manual_archive 的 todo 纸条**。
     */
    async function postArchiveNotes(input) {
      const archiveUrl = dgArchiveNotesUrl(input.url);
      if (!archiveUrl) return { ok: false, error: "archive_url_unavailable", archived: [], skipped: [] };
      const res = await fetch(archiveUrl, {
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

    /**
     * g-667 追加（范围 B）：作废在途纸条：`POST /api/dsh-graph/requests/revoke`。
     *
     * 门禁与归档完全同形（必须带 `expected_root_fingerprint`；路径段 `/revoke` 不得拼进 query）。
     * **多步确认在调用方**（`NoteRevokeControl`）：本函数只负责「真正发那一次请求」——
     * 它被调用时用户已经走完全部确认步骤，所以这里绝不重复确认、也不做乐观更新。
     * 返回 `{ ok, revoked[], skipped[] }`，部分失败如实上报（服务端会用 `not_in_flight` 等稳定原因码说明）。
     */
    async function postRevokeNotes(input) {
      const revokeUrl = dgRevokeNotesUrl(input.url);
      if (!revokeUrl) return { ok: false, error: "revoke_url_unavailable", revoked: [], skipped: [] };
      const res = await fetch(revokeUrl, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ids: Array.isArray(input.ids) ? input.ids : [], reason: input.reason ?? "manual_revoke", expected_root_fingerprint: input.fingerprint }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || data.ok !== true) {
        const err = data?.reason || data?.code || data?.message || `HTTP ${res.status}`;
        return { ok: false, error: String(err), revoked: [], skipped: [] };
      }
      return { ok: true, revoked: Array.isArray(data.revoked) ? data.revoked : [], skipped: Array.isArray(data.skipped) ? data.skipped : [] };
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
    /**
     * g-667 追加（范围 B）：**作废**入口 —— 带多步确认的内联控制条。
     *
     * 为什么单独成一个组件而不是在 `NoteRow` 里就地写：
     *   ① 步进状态（`stepping`）必须**逐行**独立，放在行工厂里会被普通函数调用共享/丢失；
     *   ② `NoteRow` 是被普通函数直接调用渲染的元素工厂，闭包调父级 handler 在部分构建路径下会
     *      丢上下文（g-667 实测过「点击无反应、不发请求」）；交给 React 渲染成独立元素才稳。
     *
     * 多步确认的**判定口径**（负责人：「删除 doing 的条需要多重确认，让用户自己决定」）：
     *   · `todo/`：`total = 1` ⇒ 点一次即执行（写错/发不出去的纸条，撤回风险低）；
     *   · `doing/`：`total = 2` ⇒ **第一次点击只把 `stepping` 从 0 推到 1**，界面上出现
     *     「该纸条已被 <actor> 领用，作废将强行中断」的风险说明与「第 n 步，共 N 步」，
     *     请求**不会发出**；只有第二次点击（`stepping >= total`）才真正 POST `/revoke`。
     * 步数不写死：`stepCount` 由调用方按泳道给出（`noteRevokeStepsFor`），文案里的 n/N 由它派生，
     * 因此「几步」这件事只有一处真源，UI 文案与执行条件不可能漂移。
     */
    function NoteRevokeControl(props) {
      const { note, stepCount, onSubmit } = props;
      const [stepping, setStepping] = React.useState(0);
      const [busy, setBusy] = React.useState(false);
      const total = Number.isFinite(stepCount) && stepCount > 0 ? stepCount : 0;
      if (!total) return null;
      const claimed = note.claimed_by;
      const actor = claimed?.actor || dgT("notes.revoke.claimedByUnknown");
      const next = stepping + 1;
      // 只剩最后一步 ⇒ 这次点击就会执行；否则只是「推进确认步骤」。
      const willExecute = next >= total;
      const cancel = () => { if (!busy) setStepping(0); };
      const click = async () => {
        if (busy) return;
        if (!willExecute) { setStepping(next); return; }
        setBusy(true);
        try { await onSubmit?.(note); } finally { setBusy(false); setStepping(0); }
      };
      // 确认中的风险说明：doing 的文案必须点名**谁**领用的、并说明「强行中断」的后果。
      const explain = stepping === 0 ? null : [
        h("div", { className: "dg-note-revoke-risk", "data-revoke-risk": note.lane, key: "risk",
          style: { color: "var(--dsw-alias-state-error-primary, #f08080)", whiteSpace: "pre-wrap" } },
          note.lane === "doing"
            ? dgT("notes.revoke.doingRisk", { actor: `${actor} · session=${claimed?.session_id || dgT("notes.none")}` })
            : dgT("notes.revoke.todoBody")),
        h("div", { className: "dg-note-revoke-step", "data-revoke-step": String(stepping), "data-revoke-total": String(total), key: "step" },
          dgT("notes.revoke.step", { n: stepping, total })),
        h("div", { className: "dg-note-revoke-audit", key: "audit", style: { opacity: .8 } }, dgT("notes.revoke.auditHint")),
      ];
      return h("div", { className: "dg-note-revoke", "data-note-revoke": note.id, "data-revoke-lane": note.lane,
        "data-revoke-stepping": String(stepping), style: { display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center", fontSize: 11 } },
        stepping === 0
          ? h("button", {
              type: "button", className: "dg-btn dg-note-revoke-start", "data-note-revoke-start": note.id,
              style: { ...S.btn, fontSize: 11, padding: "1px 7px", whiteSpace: "nowrap" },
              title: dgT("notes.revoke.singleTooltip"),
              onClick: click,
            }, dgT("notes.revoke.single"))
          : h("button", {
              type: "button", className: "dg-btn dg-note-revoke-confirm", "data-note-revoke-confirm": note.id,
              disabled: busy,
              style: { ...S.btn, fontSize: 11, padding: "1px 7px", whiteSpace: "nowrap", color: "var(--dsw-alias-state-error-primary, #f08080)", opacity: busy ? .5 : 1 },
              onClick: click,
            }, dgT(willExecute ? "notes.revoke.final" : "notes.revoke.confirm", { n: next })),
        stepping === 0 ? null : h("button", {
          type: "button", className: "dg-btn dg-note-revoke-cancel", "data-note-revoke-cancel": note.id,
          disabled: busy, style: { ...S.btn, fontSize: 11, padding: "1px 7px", whiteSpace: "nowrap" },
          onClick: cancel,
        }, dgT("notes.revoke.cancel")),
        explain ? h("div", { style: { flexBasis: "100%", display: "flex", flexDirection: "column", gap: 2 } }, explain) : null);
    }

    /** 每张纸条的操作按钮（归档 / 作废）。**独立组件**：`NoteRow` 是被普通函数直接调用渲染的元素工厂，
     * 在其中直接闭包调用父级 handler 在部分构建路径下会丢失上下文（实测「点击无反应、不发请求」）；
     * 交给 React 渲染成独立元素，props 传递与 onClick 委托都走标准路径。
     *
     * g-667 追加（范围 B）：作废入口只在**在途泳道**（todo / doing）出现；`done/` 仍只给归档 ——
     * 已结单的纸条由归档通道处理，作废通道碰不到它（审计底线：已 delivered 目标的回执不得被作废删除）。 */
    function NoteRowActions(props) {
      const { note, onArchive, onRevoke } = props;
      const canArchive = !!onArchive && note.lane === "done";
      const revokeSteps = onRevoke ? noteRevokeStepsFor(note.lane) : 0;
      if (!canArchive && !revokeSteps) return null;
      return h("div", { className: "dg-note-actions", style: { display: "flex", flexDirection: "column", gap: 4 } },
        canArchive
          ? h("div", { style: { display: "flex", gap: 6 } },
              h("button", {
                type: "button", className: "dg-btn dg-note-archive", "data-note-archive": note.id,
                style: { ...S.btn, fontSize: 11, padding: "1px 7px", whiteSpace: "nowrap" },
                title: dgT("notes.archive.singleTooltip"),
                onClick: () => onArchive([note.id]),
              }, dgT("notes.archive.single")))
          : null,
        revokeSteps ? h(NoteRevokeControl, { key: `revoke-${note.id}`, note, stepCount: revokeSteps, onSubmit: onRevoke }) : null);
    }

    function NoteRow(note, nowMs, onArchive, onRevoke) {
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
          note.intent ? h("span", { className: "dg-note-intent", title: dgOneLine(note.intent), style: { ...meta, fontWeight: 600, color: "var(--dsw-alias-brand-primary, #4c8dff)" } }, dgOneLine(dgT(note.intent === "polish" ? "notes.intent.polish" : note.intent === "dispatch" ? "notes.intent.dispatch" : "notes.create.intentNone"))) : null,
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
        // g-667 追加：作废**不是**拒绝 —— 必须把「谁、为什么、从哪个泳道作废」显示出来，
        // 否则用户只看到一个「已作废」徽标，无法判断是不是自己想要的结果（判据 5：不得静默消失）。
        note.revocation
          ? h("div", { className: "dg-note-revocation", "data-note-revocation": note.id,
              style: { ...meta, color: "var(--dsw-alias-state-warning-primary, #e8c06a)" } },
              `${dgT("notes.revoke.by")}: ${note.revocation.by || dgT("notes.none")} · ${dgT("notes.revoke.reason")}: ${note.revocation.reason || dgT("notes.none")} · ${dgT("notes.revoke.from")}: ${note.revocation.from || dgT("notes.none")} · ${note.revocation.at}`,
              h("div", { style: { opacity: .8 } }, dgT("notes.revoke.auditHint")))
          : null,
        // g-667：只有**已完成**（已结单/被判拒）的纸条才有归档入口。未完成的不提供按钮 —— 服务端也会拒绝，
        // 这里不给「点了才知道不行」的死路。归档 = 移到 requests/archive/<YYYY-MM>/ 并写 request.archived。
        h(NoteRowActions, { key: `actions-${note.id}`, note, onArchive, onRevoke }));
    }

    /**
     * 新建纸条表单：目标 / 动作 / 理由（+ 可选意图）。目标取自看板现有目标（不可随意招造 ID）。
     * 提交后由调用方刷新 board（服务端是唯一真源，不乐观插入本地条目）。
     */
    function NoteCreateForm(props) {
      const { goals, fingerprint, url, onSubmit, busy: busyProp, disabledReason } = props;
      const [goal, setGoal] = React.useState("");
      const [action, setAction] = React.useState("note");
      const [intent, setIntent] = React.useState("");
      const [reason, setReason] = React.useState("");
      const [note, setNote] = React.useState(null);
      // ⚠️ 中等#2（g-667 返工）：表单自己维护「提交中」状态。
      // 旧实现直接读入参 `busy`，但这个 prop 从未被置 true ⇒ 提交期间按钮仍可点、输入仍可改，
      // 快速双击会发出两张纸条。本地 `submitting` 在 await 期间置 true，finally 复位。
      const [submitting, setSubmitting] = React.useState(false);
      const busy = !!submitting || !!busyProp;
      const input = { ...S.promptInput, fontSize: 11, padding: "3px 6px" };
      const submit = async () => {
        if (busy) return;
        const text = reason.trim();
        if (!text) { setNote({ kind: "err", text: dgT("notes.reasonRequired") }); return; }
        setNote(null);
        setSubmitting(true);
        try {
          const r = await postBoardNote({ url, fingerprint, goal: goal || null, action, intent, reason: text });
          if (r.ok) {
            setReason("");
            // g-668：无接收方时**不**说「已送达」，如实说「已存下 + 需到 TUI 提醒主管提取」。
            setNote({ kind: "ok", text: r.receiverBound
              ? dgT("notes.created", { id: r.request?.id ?? "" })
              : dgT("notes.createdOffline", { id: r.request?.id ?? "" }) });
            onSubmit?.(r);
          } else {
            setNote({ kind: "err", text: dgT("notes.failed", { err: r.error }) });
          }
        } finally {
          setSubmitting(false);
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
      const { notes, goals, fingerprint, url, busy, onSubmit, disabledReason, onArchive, onRevoke, receiverBound } = props;
      const nowMs = Date.now();
      // g-673：已作废泳道默认折叠。展开状态是纯 UI 本地状态（不写事件、不改数据、不持久化）。
      // hook 必须在条件 return 之前调用，避免分支改变 hook 调用顺序。
      const [revokedOpen, setRevokedOpen] = React.useState(false);
      if (!notes || notes.unavailable) {
        return h("div", { className: "dg-notes-unavailable", style: { fontSize: 12, opacity: .85 } },
          dgT("notes.unavailable") + (notes?.unavailable ? ` (${notes.unavailable})` : ""));
      }
      return h("div", { style: { display: "flex", flexDirection: "column", gap: 6 } },
        h("div", { className: "dg-notes-never-auto", style: { fontSize: 11, opacity: .85 } }, dgT("notes.neverAuto")),
        // g-668：接收方可用性**如实**两态 —— 绝不让用户误以为「没有接收方＝已实时送达」。
        // `null`（尚未取到）不渲染，避免闪出一个错的结论。
        receiverBound === true
          ? h("div", { className: "dg-notes-receiver dg-notes-receiver-bound", "data-receiver-bound": "true",
              style: { fontSize: 11, color: "var(--dsw-alias-label-primary, #6ee7a0)" } }, dgT("notes.receiver.bound"))
          : receiverBound === false
            ? h("div", { className: "dg-notes-receiver dg-notes-receiver-unbound", "data-receiver-bound": "false",
                style: { fontSize: 11, color: "var(--dsw-alias-state-warning-primary, #e8c06a)" } }, dgT("notes.receiver.unbound"))
            : null,
        // 已归档计数（来自事件流，不扫磁盘）：说明「归档只移出列表与验签范围，原件保留在 requests/archive/」。
        h("div", { className: "dg-notes-archived-count", style: { fontSize: 11, opacity: .8 } },
          `${dgT("notes.archive.count")}: ${Number(notes?.counts?.archived ?? 0)}`),
        // g-667 追加（范围 B）：**已作废计数**必须常显 —— 作废后纸条离开 todo/doing 是正确行为，
        // 但若 UI 上完全没有痕迹，用户会以为「纸条丢了」。计数 + 下方「已作废」只读桶共同给出答案。
        h("div", { className: "dg-notes-revoked-count", "data-notes-revoked-count": String(Number(notes?.counts?.revoked ?? 0)), style: { fontSize: 11, opacity: .8 } },
          `${dgT("notes.revoke.count")}: ${Number(notes?.counts?.revoked ?? 0)}`),
        NOTE_LANES.map((lane) => {
          const items = Array.isArray(notes[lane]) ? notes[lane] : [];
          // g-673：已作废泳道默认折叠 —— 默认不渲染 revoked 条目行，只保留带计数的可展开标识。
          const isRevokedLane = lane === "revoked";
          const expanded = isRevokedLane ? revokedOpen : true;
          const completedIds = items.filter((n) => n.lane === "done").map((n) => n.id);
          const titleText = `${dgT(noteLaneLabelKey(lane))} (${items.length})`;
          return h("div", { key: lane, className: `dg-note-lane dg-note-lane-${lane}`, "data-note-lane": lane,
              "data-notes-lane-expanded": expanded ? "true" : "false" },
            h("div", { style: { display: "flex", alignItems: "center", gap: 6, marginBottom: 2 } },
              isRevokedLane
                ? h("button", {
                    type: "button", className: "dg-btn dg-notes-revoked-toggle", "data-notes-revoked-toggle": "1",
                    "aria-expanded": expanded ? "true" : "false",
                    "aria-label": `${titleText} · ${dgT(expanded ? "notes.revoked.collapse" : "notes.revoked.expand")}`,
                    title: dgT(expanded ? "notes.revoked.collapseTooltip" : "notes.revoked.expandTooltip"),
                    style: { ...S.btn, fontSize: 12, fontWeight: 700, padding: "1px 7px", cursor: "pointer" },
                    onClick: () => setRevokedOpen((v) => !v),
                  }, `${titleText} · ${dgT(expanded ? "notes.revoked.collapse" : "notes.revoked.expand")}`)
                : h("div", { style: { fontWeight: 700, fontSize: 12, color: "var(--dsw-alias-label-primary, #e7e8ee)" } }, titleText),
              // 批量归档：只对 done 泳道出现，且只有真的存在已完成条目时才可点。
              onArchive && lane === "done" && completedIds.length
                ? h("button", {
                    type: "button", className: "dg-btn dg-notes-archive-all", "data-archive-all": lane,
                    style: { ...S.btn, fontSize: 11, padding: "1px 7px", marginLeft: "auto", whiteSpace: "nowrap" },
                    title: dgT("notes.archive.allTooltip"),
                    onClick: () => onArchive(completedIds),
                  }, dgT("notes.archive.all"))
                : null),
            expanded
              ? (items.length
                  ? h("div", { style: { display: "flex", flexDirection: "column", gap: 4 } }, items.map((n) => NoteRow(n, nowMs, onArchive, onRevoke)))
                  : h("div", { style: { fontSize: 11, opacity: .75 } }, dgT("notes.empty")))
              : null);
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
      const { notes, workspace, fingerprint, goals: goalsRaw, board, onChanged, onQuery, disabledReason, receiverBound } = props;
      const [open, setOpen] = React.useState(false);
      const [busy, setBusy] = React.useState(false);
      const [formErr, setFormErr] = React.useState(null);
      // 归档计数**不计入** chip 的「纸条 N」：它已移出待处理范围（只在不透明地提示「历史归档了多少」）。
      const counts = notes?.counts ?? { todo: 0, doing: 0, done: 0, rejected: 0, archived: 0 };
      const total = (counts.todo ?? 0) + (counts.doing ?? 0) + (counts.done ?? 0) + (counts.rejected ?? 0);
      const [archiveErr, setArchiveErr] = React.useState(null);
      const [revokeErr, setRevokeErr] = React.useState(null);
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
      /**
       * g-667 追加（范围 B）：作废一张纸条。
       *
       * **只有**走完全部确认步骤的 `NoteRevokeControl` 才会调到这里（确认逻辑在组件内，
       * 本函数不做二次确认、也不替用户决定步数）。失败与部分失败一律如实显示服务端原因码
       * （`not_in_flight` / `already_revoked` / `invalid_format` …），绝不改写成「成功」。
       */
      const revoke = async (note) => {
        if (!note?.id || !url) return;
        setRevokeErr(null);
        const out = await postRevokeNotes({ url, ids: [note.id], reason: `manual_revoke_${note.lane ?? "todo"}`, fingerprint });
        if (!out.ok) { setRevokeErr(dgT("notes.revoke.failed", { err: out.error })); return; }
        if (out.skipped.length) {
          setRevokeErr(dgT("notes.revoke.partial", { n: String(out.skipped.length), why: out.skipped.map((x) => `${x.id}:${x.reason}`).join(", ") }));
        }
        if (out.revoked.length) onChanged?.();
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
          // g-668：接收方离线时在 chip 上加醒目后缀，让「写了但没人收」在**不打开面板**时也看得见。
        }, dgT("notes.chip", { n: total }) + (receiverBound === false ? dgT("notes.receiver.chipUnbound") : "")),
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
            revokeErr ? h("div", { className: "dg-notes-revoke-err", style: { fontSize: 11, color: "var(--dsw-alias-state-error-primary, #f08080)", marginBottom: 4 } }, revokeErr) : null,
            h(NotePanelBody, { notes, goals, fingerprint, url, busy, onSubmit: submit, disabledReason, onArchive: archive, onRevoke: revoke, receiverBound }))
          : null);
    }

    /**
     * 目标卡片上的快捷交互（📝 定义/润色 · 🚀 执行/派发）。
     *
     * **只写纸条，不直接执行任何事**：不派发子代理、不推进状态、不生成提示词。
     * 需要页面指纹（服务端写门禁要求）；缺指纹时按钮禁用并如实说明原因，绝不静默失败。
     */
    function QuickNoteActions(props) {
      // g-668（返工非阻塞#2）：**不**解构 `receiverBound` —— 该组件从不读它。写入后的文案一律取自
      // `postBoardNote` 返回的 `POST` 响应体（服务端权威口径），页面挂载时 pin 的旧值不得参与。
      const { goalId, workspace, fingerprint, onChanged } = props;
      const [busy, setBusy] = React.useState(null);
      const [note, setNote] = React.useState(null);
      const url = workspace ? `/api/dsh-graph/requests?workspace=${encodeURIComponent(workspace)}` : null;
      if (!url) return null;
      // ⚠️ 中等#1（g-667 返工）：**不要**在挂载时调 `onChanged()`。
      // 旧实现 `useEffect(() => onChanged?.(), [])` 让每张卡片各触发一次强制全量刷盘 —— 看板有 N 张
      // 卡片就是 N 次并发 `load()`（每次都带 forceFresh）。而它当初存在的理由是「卡片自己取指纹」，
      // 现在指纹已由看板层 `usePinnedRootFingerprint` **一次性 pin** 并下发（`props.fingerprint`），
      // 卡片挂载无需任何刷新动作。写纸条成功后的刷新由 `send()` 里的显式 `onChanged()` 收口，
      // 且同一 tick 内的多次调用由看板层的 `reloadNotes` 合并为一次。
      const send = async (kind) => {
        const spec = noteIntentSpec(kind);
        if (!spec || busy) return;
        setBusy(kind);
        setNote(null);
        const r = await postBoardNote({
          url, fingerprint, goal: goalId, action: spec.action, intent: spec.intent, reason: dgT(spec.reasonKey),
        });
        if (r.ok) {
          // g-668：无接收方时**不**给「已送达」的错觉，如实提示需人工到 TUI 提醒主管提取。
          setNote({ kind: "ok", text: r.receiverBound
            ? dgT("notes.created", { id: r.request?.id ?? "" })
            : dgT("notes.createdOffline", { id: r.request?.id ?? "" }) });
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
