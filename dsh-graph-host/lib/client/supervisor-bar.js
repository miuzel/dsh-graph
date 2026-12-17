    // g-192：仅当当前查看会话与后端受保护 supervisor.session 相等时显示。
    function SupervisorHeaderBadge(props) {
      // g-431：本组件是**顶层 slot**（conversation.session.header.actions），不在看板子树里，
      // 宿主不会因 locale 变化替我们重渲染 ⇒ 必须自己订阅重渲染广播，否则切语言后徽标文案残留。
      useLocaleRevision();
      const [supervisorSession, setSupervisorSession] = React.useState(null);
      const sessionId = props?.sessionId ?? props?.session?.sessionId ?? props?.id ?? null;
      const workspace = props?.workspace ?? props?.cwd ?? props?.session?.cwd ?? props?.session?.header?.cwd ?? (typeof resolveWorkspaceOfSession === "function" ? resolveWorkspaceOfSession(sessionId) : null);
      React.useEffect(() => {
        let cancelled = false;
        if (!sessionId || !workspace) { setSupervisorSession(null); return () => { cancelled = true; }; }
        const url = "/api/dsh-graph/supervisor-session?workspace=" + encodeURIComponent(workspace);
        fetch(url, { method: "GET", credentials: "same-origin" }).then((res) => res.ok ? res.json() : null)
          .then((data) => { if (!cancelled) setSupervisorSession(typeof data?.supervisorSession === "string" ? data.supervisorSession : null); })
          .catch(() => { if (!cancelled) setSupervisorSession(null); });
        return () => { cancelled = true; };
      }, [sessionId, workspace]);
      if (!sessionId || !supervisorSession || sessionId !== supervisorSession) return null;
      return h("span", { style: { display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 } },
        h("span", {
          role: "status", title: dgT('supervisor.badgeTooltip'), "aria-label": dgT('supervisor.badgeTooltip'),
          style: { display: "inline-flex", alignItems: "center", gap: 4, whiteSpace: "nowrap", borderRadius: 6, padding: "2px 7px", fontSize: 12, lineHeight: 1.4, flexShrink: 0, background: "var(--dsw-alias-fill-tsp-secondary, rgba(128,128,128,.15))", color: "var(--dsw-alias-label-secondary, inherit)" },
        }, dgT('supervisor.badge')),
        h(CareCountdown, { sessionId, workspace }));
    }

    // g-646：关照面板几何 token（唯一定义处，测试按名断言之）。
    // PANEL_WIDTH 面板宽；PANEL_EDGE_MARGIN 与视口边缘的安全内缩；
    // PANEL_MAX_HEIGHT 视口下方剩余空间的判定基准（放不下就翻到 chip 上方）。
    const PANEL_WIDTH = 300;
    const PANEL_EDGE_MARGIN = 8;
    // g-651：关照开关/阈值编辑是新增的第三组控件（原「暂停/继续/重置」之上），
    // 故面板的「必要时翻到 chip 上方」判定基线上调；这只是**翻面阈值**，不是硬高——
    // 真正的限高仍是 `calc(100vh - 2*边距)` + 自身滚动，窄/矮窗口照样不溢出。
    const PANEL_MAX_HEIGHT = 460;

    // g-506：主管会话「GRAPH主管」标签旁的关照倒计时与控制（服务端唯一真源）。
    //
    // 设计约束（逐条对应判据 5/6）：
    //   · 倒计时**只**由服务端下发的 `next_due_at` + `server_now` 派生（本地仅做流逝插值），
    //     不维护第二套调度真源；多任务由服务端取最早有效到期；
    //   · 主管忙 ⇒ 「待主管空闲」；关闭/无任务/待人工/能力不可用/暂停 ⇒ 分别显示，绝不显示虚假倒计时；
    //   · 到零只表示巡检到期，不是子代理卡死（tooltip 明说）；
    //   · 点击展开暂停/继续/重置（整组、当前主管当前工作区）；重复点击幂等、到期竞争由服务端 revision 校验；
    //   · 暂停不撤回已投递巡检（面板明示）；重置不清无进展记录、不解除人工裁决；
    //   · 键盘可操作（原生 button + Esc 关闭）、中英对称；刷新/重连/任务与配置变化轮询 + focus/online 刷新。
    function CareCountdown(props) {
      useLocaleRevision();
      const sessionId = props?.sessionId ?? null;
      const workspace = props?.workspace
        ?? (sessionId && typeof resolveWorkspaceOfSession === "function" ? resolveWorkspaceOfSession(sessionId) : null);
      const [snap, setSnap] = React.useState({ status: null, receivedAt: 0, error: null });
      const [open, setOpen] = React.useState(false);
      const [busy, setBusy] = React.useState(false);
      const [note, setNote] = React.useState(null);
      const [, setTick] = React.useState(0);
      // g-651：阈值输入框是「未修改 = null」的草稿；null 表示跟随服务端下发的生效值显示，
      // 这样轮询/重连刷新后输入框不会残留一个过期的本地草稿（脏状态只在你真的在编辑时存在）。
      const [thresholdDraft, setThresholdDraft] = React.useState(null);
      const [thresholdErr, setThresholdErr] = React.useState(null);
      // g-646：chip 的 DOM 引用——portal 出去的面板要靠它现算视口坐标。
      const chipRef = React.useRef?.(null) ?? { current: null };
      // g-646：面板打开期间监听 resize/scroll，把坐标重新量一次（否则改窗口后停在旧位置）。
      React.useEffect(() => {
        if (!open) return () => {};
        const remeasure = () => setTick((v) => v + 1);
        window.addEventListener("resize", remeasure);
        window.addEventListener("scroll", remeasure, true);
        return () => {
          window.removeEventListener("resize", remeasure);
          window.removeEventListener("scroll", remeasure, true);
        };
      }, [open]);

      const load = React.useCallback(() => {
        if (!workspace) return () => {};
        let cancelled = false;
        const url = "/api/dsh-graph/care/status?workspace=" + encodeURIComponent(workspace);
        fetch(url, { method: "GET", credentials: "same-origin" })
          .then((res) => res.ok ? res.json() : null)
          .then((data) => {
            if (cancelled) return;
            if (data && typeof data === "object") setSnap({ status: data, receivedAt: Date.now(), error: null });
            else setSnap((prev) => ({ ...prev, error: "unavailable" }));
          })
          .catch(() => { if (!cancelled) setSnap((prev) => ({ ...prev, error: "unavailable" })); });
        return () => { cancelled = true; };
      }, [workspace]);

      // g-651：写配置成功后**立即**重拉一次 status（生效状态/阈值/来源/倒计时全部来自服务端）。
      // 与轮询/焦点刷新走同一个 `load`，故不存在第二套状态推导。
      const refreshStatus = React.useCallback(() => { load(); }, [load]);

      React.useEffect(() => {
        if (!workspace) return () => {};
        let cleanup = load();
        const timer = setInterval(() => { cleanup(); cleanup = load(); }, 15000);
        const refresh = () => { cleanup(); cleanup = load(); };
        const onVisible = () => { if (document?.visibilityState === "visible") refresh(); };
        try { window.addEventListener("focus", refresh); window.addEventListener("online", refresh); document?.addEventListener?.("visibilitychange", onVisible); } catch { /* 宿主无 window（测试） */ }
        return () => {
          clearInterval(timer);
          cleanup();
          try { window.removeEventListener("focus", refresh); window.removeEventListener("online", refresh); document?.removeEventListener?.("visibilitychange", onVisible); } catch { /* 忽略 */ }
        };
      }, [workspace, load]);

      React.useEffect(() => {
        const timer = setInterval(() => setTick((v) => v + 1), 1000);
        return () => clearInterval(timer);
      }, []);

      if (!workspace) return null;

      const status = snap.status;
      const cfg = status?.configured ?? null;
      const effective = cfg ? cfg.effective === true : null;
      // g-651：项目的**原始三态**（inherit/true/false）来自 host 下发的 `care_mode`
      //（= 项目半边解析值），生效值来自 `care_effective`（= 项目覆盖全局后的真实生效）。
      // 两者都只读服务端，客户端不重算 ⇒ 与设置页同源、不会漂移。
      const careMode = typeof status?.care_mode === "string" ? status.care_mode : null;
      const careEffectiveNow = typeof status?.care_effective?.effective === "boolean"
        ? status.care_effective.effective
        : effective;
      const phase = status?.phase ?? null;
      const serverNow = typeof status?.server_now === "number" ? status.server_now : null;
      const dueAt = typeof status?.next_due_at === "number" ? status.next_due_at : null;
      const elapsed = snap.receivedAt ? Math.max(0, Date.now() - snap.receivedAt) : 0;
      const remainingMs = dueAt !== null && serverNow !== null ? Math.max(0, dueAt - (serverNow + elapsed)) : null;
      const pausedRemaining = typeof status?.paused_remaining_ms === "number" ? status.paused_remaining_ms : null;
      const pendingDelivered = (status?.pending_inspections ?? []).some((i) => i.status === "delivered" || i.status === "claimed" || i.status === "queued");
      const fmt = (ms) => {
        const total = Math.max(0, Math.ceil(ms / 1000));
        return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
      };
      const taskList = status?.tasks ?? [];
      const lockedTasks = taskList.filter((t) => t.human_locked === true);
      const unlockedTasks = taskList.filter((t) => t.human_locked !== true);
      const allLocked = taskList.length > 0 && unlockedTasks.length === 0;
      const partialLocked = lockedTasks.length > 0 && unlockedTasks.length > 0;

      let label;
      if (snap.error || !status) label = dgT("care.statusUnavailable");
      else if (effective === false) label = dgT("care.disabled");
      else if (status.reason === "delivery_failed_limit") label = dgT("care.deliveryFailed");
      else if (phase === "unavailable") label = dgT("care.unavailable");
      else if (phase === "paused") {
        // B12：只有真实可执行（未锁）任务的冻结剩余才显示数字；全锁/无任务不得回退 0:00 或阈值。
        if (pausedRemaining !== null) label = dgT("care.pausedRemaining").replace("{t}", fmt(pausedRemaining));
        else if (allLocked) label = dgT("care.pausedAwaitingHuman");
        else label = dgT("care.pausedNoCountdown");
      } else if (phase === "awaiting_human" || (status.awaiting_human === true && unlockedTasks.length === 0)) {
        label = status.reason === "no_response_limit" ? dgT("care.noResponseLimit") : dgT("care.awaitingHuman");
      } else if (phase === "awaiting_outcome") label = dgT("care.awaitingOutcome");
      else if (phase === "waiting_supervisor") label = dgT("care.waitingSupervisor");
      else if (phase === "idle") label = dgT("care.noTasks");
      else if (remainingMs !== null && remainingMs > 0) label = dgT("care.countdown").replace("{t}", fmt(remainingMs));
      else if (remainingMs === 0) label = dgT("care.dueNow");
      else label = dgT("care.noTasks");
      if (partialLocked) label += " · " + dgT("care.partialLocked").replace("{n}", String(lockedTasks.length));

      const submit = (action) => {
        if (busy) return;
        setBusy(true);
        setNote(null);
        // g-506 返工：reset 的本次唯一请求 id 随请求体提交，服务端据此做「同一次点击重试」幂等；
        // 不同真实点击生成不同 id（绝不按秒猜重复）。
        const requestId = action === "reset"
          ? (globalThis.crypto?.randomUUID?.() ?? `reset-${Date.now()}-${Math.random().toString(36).slice(2)}`)
          : null;
        fetch("/api/dsh-graph/care/control", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ workspace, action, request_id: requestId ?? undefined, expected_revision: typeof status?.revision === "number" ? status.revision : undefined }),
        }).then(async (res) => {
          if (res.ok) {
            const data = await res.json();
            if (data?.status) setSnap({ status: data.status, receivedAt: Date.now(), error: null });
            setNote({ kind: "ok", text: dgT("care.actionDone") });
          } else {
            const data = await res.json().catch(() => null);
            // B10 补充：409 只提示冲突并保留上一次真实快照，绝不把面板打成「不可用」。
            setNote({ kind: "err", text: data?.error === "revision_conflict" ? dgT("care.conflict") : dgT("care.failed") });
          }
        }).catch(() => setNote({ kind: "err", text: dgT("care.failed") }))
          .finally(() => { setBusy(false); });
      };

      // ===== g-651：弹窗内就地改关照开关 / 时长阈值 =====
      //
      // 写入通道**不新造**：复用设置页同一条受保护入口 `POST /api/dsh-graph/settings`
      // ⇒ 服务端 `validateSchema` + `validateConfigPatch` + `writeProjectConfig(…, "human:gui")` 是
      // **唯一裁决者与唯一落盘路径**（g507 单入口鉴权、actor 留痕与设置页同口径）。
      // 客户端**不复制一份校验规则**：这里只做「脏状态/稀疏 patch」的搬运，
      // 非法值一律交给服务端拒绝，并把它的 error 文案原样显示出来（可见反馈 + 不落盘）。
      //
      // 稀疏 patch 口径（与 settings-modal 的 buildSettingsPatch 同义，此处更窄——只涉及两个叶子）：
      //   · 未改动 ⇒ 不提交（不发请求、不写盘）；
      //   · `supervisor.care` 只提交 "true"/"false"；`inherit`/null ⇒ 提交 null（清空叶子 = 跟随全局）。
      //     这与 `graph_update_settings` 完全同口径（它直接把 `"inherit"` 归一成 null 再落盘）。
      const submitSettings = (patch, done) => {
        if (busy) return;
        setBusy(true);
        setNote(null);
        const url = "/api/dsh-graph/settings?workspace=" + encodeURIComponent(workspace);
        fetch(url, {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(patch),
        }).then(async (res) => {
          const data = await res.json().catch(() => null);
          if (!res.ok) {
            // 失败**绝不**乐观改本地：门控/阈值仍显示上一次真实服务端值，另给出可见原因。
            setNote({ kind: "err", text: dgT("care.settingFailed") + (data?.error ? ": " + String(data.error) : "") });
            return;
          }
          setNote({ kind: "ok", text: dgT("care.settingSaved") });
          // 立即重拉 status：生效状态 / 阈值 / 来源 / 倒计时提示都由服务端重算后下发，
          // 客户端不自备第二套推导（判据 1/5「无需刷新页面」「两处读数一致」）。
          done?.();
        }).catch(() => setNote({ kind: "err", text: dgT("care.settingFailed") }))
          .finally(() => { setBusy(false); });
      };
      // 关闭关照**只是写一个配置**：不派发、不唤醒、不改 automation 口径，
      // 也不碰既有的暂停/重置运行时状态（安全边界与 `careRuntime` 调度判定原样不动）。
      const toggleCare = () => {
        if (!cfg || busy) return;
        // 当前是「跟随全局」且全局开着 ⇒ 显式 force off（写 false）；
        // 当前生效开（项目显式开）⇒ 写 false 关掉；当前生效关 ⇒ 写 true 打开。
        // 不清空叶子：用户在开关上的这一下点击必须**真的**改变生效值，而不是把他送回 inherit。
        const next = effective === true ? "false" : "true";
        submitSettings({ supervisor: { care: next } }, refreshStatus);
      };
      // 阈值：`input` 是**文本草稿**，只在「已修改且格式上像个整数」时才提交。
      // 空串 = 继承全局（清空叶子）；null 提交同样等价于 inherit（core 写侧一致）。
      const applyThreshold = () => {
        if (!cfg || busy) return;
        // 未修改 ⇒ 不提交（注意 `String(null)` 是 "null"，必须显式归一成空串，否则会误判为「已修改」）。
        const raw = String(thresholdDraft || "").trim();
        const base = cfg.threshold_seconds === null || cfg.threshold_seconds === undefined ? "" : String(cfg.threshold_seconds);
        if (raw === base) { setThresholdDraft(null); setThresholdErr(null); return; } // 未修改 ⇒ 不提交
        if (raw === "") { submitSettings({ supervisor: { care_threshold_seconds: null } }, refreshStatus); return; }
        // 前置提示（**不是**裁决）：明显非整数形态不提交，直接给可见反馈；
        // 范围/类型的最终裁决仍由服务端 validateConfigPatch 做（越界值会把它原样报回来）。
        if (!/^\d+$/.test(raw)) { setThresholdErr(dgT("care.thresholdInvalid")); return; }
        setThresholdErr(null);
        submitSettings({ supervisor: { care_threshold_seconds: Number(raw) } }, refreshStatus);
      };

      const chipStyle = {
        display: "inline-flex", alignItems: "center", gap: 4, whiteSpace: "nowrap",
        borderRadius: 6, padding: "2px 7px", fontSize: 11, lineHeight: 1.4, flexShrink: 0,
        border: "1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.25))",
        background: "var(--dsw-alias-fill-tsp-secondary, rgba(128,128,128,.12))",
        color: "var(--dsw-alias-label-secondary, inherit)", cursor: "pointer",
        fontVariantNumeric: "tabular-nums",
      };
      // g-646：关照面板必须**逃出**宿主会话头部子树。
      //
      // 真实复现（DSH 宿主 3080，窗口 2195×1044，devicePixelRatio 1.75，会话「Graph 主管接管并推进 g-072」）：
      // chip 落在 `conversation.session.header.actions` slot ⇒ 祖先 `.wSkVaW_titleCluster`
      // 是 **overflow: clip**（rect bottom = 43），面板从 y=41 起、高 337 ⇒ 仅 1.7px（0.5%）可见；
      // 同时 `.wSkVaW_tabs`（z-index:1）与面板宿主（z-index:auto）并列竞争层叠。
      //   ⇒ 根因**不是**单纯 z-index：先被父容器 clip 裁掉，再叠加 Tab 栏竞争。
      // 只提高 z-index 无效（曾实测 z=60/70/100 均被裁剪）；抬高宿主祖先层级又会改动宿主布局。
      //
      // 修法（负责人已确认「允许覆盖 Tab 栏」）：面板经 dgOverlay portal 到 document.body，
      // 用 position:fixed + 由 chip 矩形算出的坐标脱离所有 clip/stacking 祖先，
      // 从而「面板自身完整可见、可操作，可暂时覆盖部分会话 Tab」；关闭即卸载，Tab 栏自然恢复。
      // 层级取 1000：高于宿主 Tab 栏/composer（个位数），**低于**本插件既有浮层
      // S.overlay(99998)/drawer(99999)/modal(100000) ⇒ 不制造全局弹层层级回归。
      const panelStyle = {
        position: "fixed", zIndex: 1000, width: PANEL_WIDTH,
        padding: 10, borderRadius: 8, fontSize: 12, lineHeight: 1.5,
        border: "1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.3))",
        // 浅色主题：DSH 的 design-platform.css 没有定义 `--dsw-alias-bg-elevated` ⇒ 旧写法直落
        // 写死的 `#262626`，浅色下弹窗仍是深色。改为与 notes-panel 同一回退链：先 elevated，
        // 再 `bg-layer-1`（DSH 两套主题都有定义），最后才落到深色字面量。
        background: "var(--dsw-alias-bg-elevated, var(--dsw-alias-bg-layer-1, #262626))",
        color: "var(--dsw-alias-label-primary, inherit)",
        boxShadow: "0 6px 24px rgba(0,0,0,.35)",
        // 最小支持尺寸的降级：视口再矮也不让面板溢出/消失，超出即面板自身滚动（判据 3）。
        maxHeight: `calc(100vh - ${PANEL_EDGE_MARGIN * 2}px)`, overflowY: "auto", boxSizing: "border-box",
      };
      // 由 chip 的视口矩形推导面板位置：右缘与 chip 对齐、上缘在 chip 下方 6px；
      // 视口边界夹取（窄窗口/贴边时不跑出屏幕），下方空间不足则翻到 chip 上方（降级位置）。
      const panelPos = () => {
        const R = PANEL_EDGE_MARGIN, W = PANEL_WIDTH;
        const rect = chipRef.current?.getBoundingClientRect?.() ?? null;
        if (!rect) return {};
        const vw = (globalThis.innerWidth || globalThis.document?.documentElement?.clientWidth || 0);
        const vh = (globalThis.innerHeight || globalThis.document?.documentElement?.clientHeight || 0);
        const maxLeft = Math.max(R, vw - W - R);
        const left = Math.min(Math.max(R, rect.right - W), maxLeft);
        const below = (rect.bottom ?? 0) + 6;
        const above = (rect.top ?? 0) - 6;
        // 屏幕下半部空间不足 ⇒ 翻到 chip 上方；两者都放不下时贴顶并允许面板自身滚动。
        const flip = vh > 0 && below + PANEL_MAX_HEIGHT > vh - R && above > PANEL_MAX_HEIGHT;
        const top = flip ? Math.max(R, above - PANEL_MAX_HEIGHT) : Math.max(R, below);
        return { left: Math.round(left), top: Math.round(top) };
      };
      const btn = (labelText, action, disabled) => h("button", {
        type: "button", className: "dg-btn dg-care-" + action,
        style: { ...S.btn, fontSize: 11, padding: "3px 10px", opacity: disabled ? 0.5 : 1 },
        disabled,
        onClick: () => submit(action),
      }, labelText);
      const sourceKey = cfg && cfg.source ? ({
        project_explicit: "care.srcProject",
        global_explicit: "care.srcGlobal",
        global_default: "care.srcDefault",
        project_invalid: "care.srcProjectInvalid",
        global_invalid: "care.srcGlobalInvalid",
      })[cfg.source] : null;
      const warnText = (status?.warnings ?? []).map((w) => ({
        project_care_malformed: "care.warnProjectMalformed",
        project_care_threshold_malformed: "care.warnThresholdMalformed",
        project_care_recheck_malformed: "care.warnRecheckMalformed",
        global_care_malformed: "care.warnGlobalMalformed",
        global_care_threshold_malformed: "care.warnGlobalThresholdMalformed",
        global_care_recheck_malformed: "care.warnGlobalRecheckMalformed",
      })[w]).filter(Boolean).map((k) => dgT(k));
      // g-650 判据 8（负责人裁定：「能力自检明细不用做在产品里，跟我说就行」）：
      // 弹窗**不再**列出逐项 missing/unverified 明细 —— 那些移去设置页的诊断区与帮助文档。
      // 这里只保留**真正影响本次判断**的一条：进展证据不可读 ⇒ 本次巡检结论必然是 unknown，
      // 用户看到结论之前必须先知道原因（否则只会看到一个没有解释的 unknown）。
      // 判据与核心层同源（`carePanelCapabilityHint`），不在 UI 里另写一套条件。
      const capHint = carePanelCapabilityHint(status?.capable);
      const capHintText = capHint === "progress_evidence_unreadable" ? dgT("care.panelHint.progressUnreadable") : null;
      const sourceLabel = (src) => (src ? dgT({
        project_explicit: "care.srcProject",
        global_explicit: "care.srcGlobal",
        global_default: "care.srcDefault",
        project_invalid: "care.srcProjectInvalid",
        global_invalid: "care.srcGlobalInvalid",
      }[src] ?? "care.srcUnknown") : null);
      const transportFailed = phase === "unavailable" && status?.reason === "delivery_failed_limit";
      const canTransportReset = transportFailed && status?.supervisor_live === true
        && effective !== false && (status?.tasks ?? []).length > 0;
      const noTasksForAction = phase === "idle" || (status?.tasks ?? []).length === 0;
      const disabledAction = !status || effective === false || noTasksForAction || phase === "unavailable" || !status.supervisor_live;
      // B10：delivery_failed_limit 是唯一可由用户恢复的 unavailable；仅当主管真实在线、
      // 工作区有效、任务存在时提供 reset，绝不放行 pause/resume，也不伪装成一般不可用。
      const disabledReset = !canTransportReset || busy;

      return h("span", {
        style: { position: "relative", display: "inline-flex", flexShrink: 0 },
        onKeyDown: (e) => { if (e?.key === "Escape" && open) { setOpen(false); e.stopPropagation?.(); } },
      },
        h("button", {
          type: "button",
          ref: chipRef,
          className: "dg-care-chip",
          "aria-haspopup": "dialog",
          "aria-expanded": open ? "true" : "false",
          "aria-label": dgT("care.open"),
          title: (status?.reason === "counting" || remainingMs !== null)
            ? dgT("care.countdownHint")
            : dgT("care.statusHint"),
          style: chipStyle,
          onClick: () => setOpen((v) => !v),
        }, "⏱ " + label),
        // g-646：面板 portal 到 body（dgOverlay），脱离宿主 header 的 overflow:clip /
        // stacking context；坐标由 chipRef 的视口矩形现算 ⇒ 与 chip 同渲染帧、随窗口变化重渲染。
        open
          ? dgOverlay({
              role: "dialog", "aria-label": dgT("care.title"), className: "dg-care-panel",
              style: { ...panelStyle, ...panelPos() },
            },
              h("div", { style: { fontWeight: 700, marginBottom: 4 } }, dgT("care.title")),
              status
                ? h("div", { style: { opacity: 0.85 } },
                    (effective ? dgT("care.effectiveOn") : dgT("care.effectiveOff"))
                      + (sourceKey ? " · " + dgT(sourceKey) : "")
                      + (cfg ? ` · ${dgT("care.threshold").replace("{v}", String(cfg.threshold_seconds))}` : "")
                      + (cfg ? ` · ${dgT("care.recheck").replace("{v}", String(cfg.recheck_seconds))}` : ""))
                : null,
              status && cfg
                ? h("div", { style: { opacity: 0.85, marginTop: 2 } },
                    dgT("care.timingSource")
                      .replace("{threshold}", String(cfg.threshold_seconds))
                      .replace("{tsrc}", sourceLabel(cfg.threshold_source) ?? "-")
                      .replace("{recheck}", String(cfg.recheck_seconds))
                      .replace("{rsrc}", sourceLabel(cfg.recheck_source) ?? "-"))
                : null,
              status
                ? h("div", { style: { opacity: 0.85, marginTop: 2 } },
                    dgT("care.tasks").replace("{n}", String((status.tasks ?? []).filter((t) => !t.human_locked).length)))
                : null,
              // g-697：巡检信息里逐任务呈现 Activity / Progress / Health（来自服务端观测投影）。
              status && (status.tasks ?? []).some((t) => t.observation)
                ? h("div", { className: "dg-care-observations", style: { marginTop: 4 } },
                    (status.tasks ?? []).filter((t) => t.observation).map((t) =>
                      h("div", { key: `${t.goal}:${t.attempt}`, style: { display: "flex", gap: 6, alignItems: "baseline" } },
                        h("span", { style: { opacity: 0.7, fontSize: 11 } }, `${t.goal}/${t.attempt}`),
                        h(ObservationLine, { observation: t.observation }))))
                : null,
              // g-698：逐任务机器信号判定（正常等待/正常执行/证据不足/异常/阻塞）+ 是否已确认无进展。
              status && (status.tasks ?? []).some((t) => t.signal)
                ? h("div", { className: "dg-care-signals", style: { marginTop: 4 } },
                    (status.tasks ?? []).filter((t) => t.signal).map((t) => {
                      const sig = t.signal;
                      const kindText = dgT("care.signal." + String(sig?.kind ?? ""));
                      const anomalyText = sig?.anomaly ? dgT("care.anomaly." + String(sig.anomaly)) : "";
                      const deferText = typeof t.signal_defer_until === "number"
                        ? ` · ${dgT("care.signal.nextObserve")} ${fmt(Math.max(0, t.signal_defer_until - (serverNow ?? Date.now())))}`
                        : "";
                      return h("div", { key: `sig:${t.goal}:${t.attempt}`, style: { display: "flex", gap: 6, alignItems: "baseline" } },
                        h("span", { style: { opacity: 0.7, fontSize: 11 } }, `${t.goal}/${t.attempt}`),
                        h("span", { style: { fontSize: 11 } },
                          `${dgT("care.signal")}：${kindText}${anomalyText ? `（${anomalyText}）` : ""}${t.no_progress_confirmed ? ` · ${dgT("care.signal.confirmedNoProgress")}` : ""}${deferText}`));
                    }))
                : null,
              // g-698：明确阻塞进入待处理队列（读取方/UI 可见，不等同于已确认无进展）。
              status && (status.pending_queue ?? []).length
                ? h("div", { className: "dg-care-pending-queue", style: { marginTop: 4 } },
                    h("div", { style: { fontSize: 11, fontWeight: 700 } }, `${dgT("care.pendingQueue")} (${status.pending_queue.length})`),
                    (status.pending_queue ?? []).map((q) => h("div", { key: `pq:${q.goal}:${q.attempt}`, style: { fontSize: 11 } },
                      `${q.goal}/${q.attempt} · ${dgT("care.signal.blocked")}${q.anomaly ? ` · ${dgT("care.anomaly." + String(q.anomaly))}` : ""}`)))
                : null,
              // g-650：弹窗内**唯一**一句能力提示（明细已移到诊断区/帮助文档）。
              capHintText
                ? h("div", { className: "dg-care-cap-hint", style: { opacity: 0.85, marginTop: 2 } }, capHintText)
                : null,
              status && dueAt !== null && remainingMs !== null && phase !== "paused"
                ? h("div", { style: { opacity: 0.85, marginTop: 2 } }, dgT("care.countdownHint"))
                : null,
              pendingDelivered ? h("div", { style: { opacity: 0.85, marginTop: 4 } }, dgT("care.deliveredHint")) : null,
              status && (status.awaiting_human || phase === "awaiting_human")
                ? h("div", { style: { opacity: 0.85, marginTop: 4 } }, dgT("care.awaitingHumanHint"))
                : null,
              warnText.length ? h("div", { style: { color: "var(--dsw-alias-state-error-primary, #f08080)", marginTop: 4 } }, warnText.join(" · ")) : null,
              // ── g-651：关照开关 + 时长阈值就地编辑 ──────────────────────────────
              //
              // 位置刻意放在「不可操作原因」与 pause/resume/reset **之前**：那一组按钮会因
              // 「已关闭 / 无任务 / 无在线主管 / 能力缺口」被禁用，而**关闭关照恰恰需要能再打开**、
              // 阈值也随时可调 ⇒ 这两项不受 disabledAction 约束（它们只写配置，不驱动巡检）。
              // 唯一的门槛是没有可用 status 时（此时连当前值都无从显示，也就无从「改」）。
              status
                ? h("div", { className: "dg-care-config", style: { marginTop: 8, paddingTop: 8, borderTop: "1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.25))" } },
                    // 三态**如实表达**：`inherit` 不是「关」，也不能被渲染成布尔。
                    // `care_mode` 是项目原始三态（inherit/true/false），`care_effective` 是叠加全局后的生效值；
                    // 两者都来自服务端投影，客户端不自行推导，故面板与设置页读数必然一致。
                    h("div", { className: "dg-care-mode", style: { display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" } },
                      h("span", { style: { fontWeight: 700 } }, dgT("care.switchLabel")),
                      h("span", { className: "dg-care-mode-state", style: { opacity: 0.85 } },
                        dgT(careMode === "true" ? "settings.careOn" : careMode === "false" ? "settings.careOff" : "settings.careInherit")
                          + (status?.care_effective
                            ? " · " + dgT(careEffectiveNow === true ? "care.effectiveOn" : "care.effectiveOff")
                            : "")),
                      h("button", {
                        type: "button",
                        className: "dg-btn dg-care-toggle",
                        "aria-label": dgT("care.switchAria"),
                        disabled: busy,
                        onClick: toggleCare,
                        style: { ...S.btn, fontSize: 11, padding: "3px 10px", marginLeft: "auto", opacity: busy ? 0.5 : 1 },
                      }, dgT(careEffectiveNow === true ? "care.switchOff" : "care.switchOn"))),
                    // 「关闭」不是单点布尔写死：共用同一份「跟随全局」出口（清空叶子），
                    // 让用户能真的回到继承态，而不是只能靠去设置页。
                    careMode === "inherit"
                      ? null
                      : h("div", { style: { marginTop: 4 } },
                          h("button", {
                            type: "button",
                            className: "dg-btn dg-care-inherit",
                            disabled: busy,
                            onClick: () => submitSettings({ supervisor: { care: null } }, refreshStatus),
                            style: { ...S.btn, fontSize: 11, padding: "2px 8px", opacity: busy ? 0.5 : 1 },
                          }, dgT("care.switchInherit"))),
                    h("div", { style: { display: "flex", alignItems: "center", gap: 6, marginTop: 8, flexWrap: "wrap" } },
                      h("label", { htmlFor: "dg-care-threshold", style: { fontSize: 11, opacity: 0.8 } }, dgT("care.thresholdLabel")),
                      h("input", {
                        id: "dg-care-threshold",
                        className: "dg-care-threshold-input",
                        type: "number", min: 30, max: 86400, step: 1,
                        "aria-label": dgT("care.thresholdLabel"),
                        "aria-invalid": thresholdErr ? "true" : "false",
                        // 未编辑时显示服务端生效值（同样不能直接用 `?? ""`——null 会变成字符串 "null"）。
                        value: thresholdDraft !== null
                          ? thresholdDraft
                          : (cfg?.threshold_seconds === null || cfg?.threshold_seconds === undefined ? "" : String(cfg.threshold_seconds)),
                        placeholder: String(cfg?.defaults?.threshold_seconds ?? 300),
                        // 只更新草稿；真正提交在「应用」按钮（或回车）⇒ 不在每次击键写盘。
                        onChange: (e) => { setThresholdDraft(e.target.value); setThresholdErr(null); },
                        onKeyDown: (e) => { if (e?.key === "Enter") { e.preventDefault?.(); applyThreshold(); } },
                        style: { ...S.promptInput, width: 84, boxSizing: "border-box", fontSize: 11, padding: "2px 6px" },
                      }),
                      h("button", {
                        type: "button",
                        className: "dg-btn dg-care-threshold-apply",
                        disabled: busy,
                        onClick: applyThreshold,
                        style: { ...S.btn, fontSize: 11, padding: "3px 10px", opacity: busy ? 0.5 : 1 },
                      }, dgT("care.thresholdApply"))),
                    h("div", { style: { fontSize: 11, opacity: 0.7, marginTop: 2 } },
                      dgT("care.thresholdHint").replace("{d}", String(cfg?.defaults?.threshold_seconds ?? 300))),
                    // 非法输入的**可见反馈**（服务端拒绝的原样文案也落在同一条 note 通道里）。
                    thresholdErr
                      ? h("div", { className: "dg-care-threshold-error", style: { marginTop: 2, fontSize: 11, color: "var(--dsw-alias-state-error-primary, #f08080)" } }, thresholdErr)
                      : null)
                : null,
              disabledAction
                ? h("div", { style: { opacity: 0.8, marginTop: 4 } },
                    !status ? dgT("care.statusUnavailable")
                      : effective === false ? dgT("care.disabled")
                        : noTasksForAction ? dgT("care.noTasks")
                          : phase === "unavailable" ? (transportFailed ? dgT("care.deliveryFailedHint") : dgT("care.unavailable"))
                            : dgT("care.noSupervisor"))
                : null,
              canTransportReset
                ? h("div", { style: { display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap" } },
                    btn(dgT("care.reset"), "reset", busy || disabledReset))
                : null,
              !disabledAction && !canTransportReset
                ? h("div", { style: { display: "flex", gap: 6, marginTop: 8, flexWrap: "wrap" } },
                    phase === "paused"
                      ? btn(dgT("care.resume"), "resume", busy)
                      : btn(dgT("care.pause"), "pause", busy),
                    btn(dgT("care.reset"), "reset", busy))
                : null,
              h("div", { style: { opacity: 0.7, marginTop: 6, fontSize: 11 } }, dgT("care.pauseHint")),
              note
                ? h("div", { style: { marginTop: 6, color: note.kind === "ok" ? "var(--dsw-alias-label-primary, #6ee7a0)" : "var(--dsw-alias-state-error-primary, #f08080)" } }, note.text)
                : null,
              h("div", { style: { display: "flex", justifyContent: "flex-end", marginTop: 6 } },
                h("button", { type: "button", style: { ...S.btn, fontSize: 11, padding: "3px 10px" }, onClick: () => setOpen(false) }, dgT("care.close"))))
          : null);
    }

    /**
     * g-667：主管**在线状态位**的降级文案（独立看板 goal-graph serve 专用）。
     *
     * 口径（判据 5/6）：主管最新状态摘要、绑定会话、最近汇报时间**本来就在 events.jsonl** 里，
     * 独立进程扫描事件流即可获得 ⇒ 这些栏位照常显示、**不得标为降级**。真正拿不到的只有
     * 「主管此刻是否在线」：这里只显示「最后汇报于 X 前」（X 由事件流 ts 与本地时钟算），
     * **绝不**读 `.authorities/*.json` 的 `heartbeat_at`，也绝不拿陈旧心跳冒充实时在线。
     */
    function StandaloneSupervisorStatus(props) {
      const { statusLine, statusAt } = props;
      // 每 30s 重算一次时距（与 LiveStrip 的「延续时长」同节奏）；不引入新的轮询真源。
      const [now, setNow] = React.useState(() => Date.now());
      React.useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 30000);
        return () => clearInterval(timer);
      }, []);
      const at = typeof statusAt === "number" && Number.isFinite(statusAt) ? statusAt : null;
      const age = at !== null ? fmtElapsed(at, now) : null;
      const lastText = at !== null ? dgT("supervisor.lastReport", { age }) : dgT("supervisor.statusNoReport");
      return h("div", { style: { display: "flex", flexDirection: "column", gap: 2, minWidth: 0 } },
        h("span", { className: "dg-supervisor-status", style: { ...S.meta, fontSize: 12, color: "var(--dsw-alias-label-primary, #e7e8ee)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
          title: statusLine ?? undefined },
          dgT("supervisor.statusLabel") + ": " + (statusLine ? String(statusLine) : dgT("supervisor.statusNoReport"))),
        h("span", { className: "dg-supervisor-last-report", style: { ...S.meta, fontSize: 11, opacity: .9, color: "var(--dsw-alias-label-secondary, #d5d8e0)" }, title: dgT("supervisor.lastReportTooltip") },
          "⏱ " + lastText));
    }

    function SupervisorBar(props) {
      // g-667：独立看板（goal-graph serve）**也**要显示主管 statusline —— 数据全部来自事件流
      // （boardPayload 下发的 supervisorSession / supervisorStatus / supervisorStatusAt），
      // 只是「是否在线」那一栏降级。宿主形态（DSH 插件内）逐字沿用既有渲染路径。
      const standalone = typeof isStandalone === "function" && isStandalone();
      const { model, modelErr } = useSessionModel(standalone ? null : props.id, null);
      const jump = () => {
        try {
          // 会话导航统一走 openSessionTarget（uiWorkspace.openSession）；
          // supervisor 是顶层会话，直接以 sessionId 为目标。
          openSessionTarget(props.id);
          activateChatTab();            // 已在该会话看板 tab 时切回「对话」
        } catch (e) {
          // i18n-keep(category-a)：开发者控制台诊断日志（console.warn），非 UI 文案。
          console.warn("[dsh-graph-host] 跳转主管会话失败", e);
        }
      };
      const narrow = !!props.narrow;
      // g-352 att-003 第 3 项（负责人人工 gate 反馈「主管对话区域需要重排一下，只留一行 statusline 和
      // 转到对话按钮（缩成一个图标）并隐藏模型 id」）：窄档只保留**一行** —— 主管标识 + 状态行
      //（LiveStrip 的 compact 单行形态）+ 纯图标「↗转到对话」按钮（title/aria-label 仍是完整文案）。
      // 模型 id（provider/model 两行）与 meter 在此档不再渲染 ⇒ 不再有文字互相重叠。
      // 宽档（含 conversation.view 路径）走下面原分支，逐字不变。
      const jumpTooltip = dgT('supervisor.goToChatTooltip');
      // g-667：纸条 chip 挂在**同一条 statusline 内**（随 statusline 显隐），承接「快捷交互」请求。
      // g-723：纸条模块关闭 ⇒ chip 与面板入口整条不渲染（隐藏，不是置灰）。
      const notesChip = moduleEnabled(props.modules, "request_notes") && typeof NoteStatusChip === "function"
        ? h(NoteStatusChip, {
            notes: props.notes ?? null, workspace: props.workspace ?? null,
            fingerprint: props.rootFingerprint ?? null,
            // g-668：接收方可用性（null=未知/未取到，true=有在线接收方，false=需人工提醒主管）。
            receiverBound: props.receiverBound ?? null,
            // g-678：`goals` / `disabledReason` 只喂给**已删除**的手动新建表单，不再下传。
            onChanged: props.onNotesChanged, onQuery: props.onNotesQuery,
          })
        : null;
      if (narrow) {
        return h(
          "div",
          { style: S.supervisorBar, className: "dg-supervisor dg-supervisor-narrow" },
          h("span", { style: { fontWeight: 600, flexShrink: 0, display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 } },
            dgT('supervisor.label'),
            h(CareCountdown, { sessionId: props.id, workspace: props.workspace }),
            notesChip),
          h("div", { style: { flex: 1, minWidth: 0, overflow: "hidden" } },
            standalone
              ? h(StandaloneSupervisorStatus, { statusLine: props.statusLine ?? null, statusAt: props.statusAt ?? null })
              : h(LiveStrip, { parentId: null, childId: props.id, statusLine: props.statusLine ?? null, statusAt: props.statusAt ?? null, compact: true, agentKind: "supervisor" })),
          // 图标按钮与同行按钮等高（rowBtnStyle({ iconOnly: true }) ⇒ 26×26 方形，第 9 项）
          // g-667：独立形态下「转到对话」够不到宿主会话 ⇒ 不渲染（不做一个点了没用的按钮）。
          standalone ? null : h("button", {
            style: { ...S.btn, ...rowBtnStyle({ iconOnly: true }), flexShrink: 0 },
            className: "dg-btn dg-supervisor-jump-icon",
            title: jumpTooltip,
            "aria-label": jumpTooltip,
            onClick: jump,
          }, "↗"),
        );
      }
      return h(
        "div",
        { style: S.supervisorBar, className: "dg-supervisor" + (standalone ? " dg-supervisor-standalone" : "") },
        h("span", { style: { fontWeight: 600, flexShrink: 0, display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 } },
          dgT('supervisor.label'),
          h(CareCountdown, { sessionId: props.id, workspace: props.workspace }),
          notesChip),
        h("div", { style: { flex: 1, minWidth: 0 } },
          standalone
            ? h(StandaloneSupervisorStatus, { statusLine: props.statusLine ?? null, statusAt: props.statusAt ?? null })
            : h(LiveStrip, { parentId: null, childId: props.id, statusLine: props.statusLine ?? null, statusAt: props.statusAt ?? null, agentKind: "supervisor" })),
        standalone
          ? h("span", { className: "dg-supervisor-session", style: { ...S.meta, flexShrink: 0, maxWidth: 260, color: "var(--dsw-alias-label-secondary, #d5d8e0)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
              title: dgT("supervisor.sessionLabel") + ": " + String(props.id ?? dgT("supervisor.sessionUnknown")) },
              dgT("supervisor.sessionLabel") + ": " + String(props.id ?? dgT("supervisor.sessionUnknown")))
          : (model
            ? h("div", { style: { ...S.meta, flexShrink: 0, display: "flex", flexDirection: "column", alignItems: "flex-end", lineHeight: 1.2 } },
                h("span", null, model.provider),
                h("span", null, model.model))
            : h("span", { style: { ...S.meta, flexShrink: 0 } },
                modelErr ? dgT('supervisor.modelUnavailable') : dgT('supervisor.modelLoading'))),
        standalone ? null : h("button", {
          style: { ...S.btn, flexShrink: 0 }, className: "dg-btn",
          title: dgT('supervisor.goToChatTooltip'), onClick: jump,
        }, dgT('supervisor.goToChat')),
      );
    }

    // g-a92e1406：被复用徽章——同一 child_id 跨目标绑定时旧绑定显示「被复用→新目标」
    function ReusedBadge(props) {
      const { childId, reusedBy } = props;
      if (!childId || !reusedBy) return null;
      return h("div", { style: { ...S.meta, color: "var(--dsw-alias-state-warn-label, #e0a53a)", marginTop: 2 } },
        dgT('reused.label', { goalId: reusedBy }));
    }

    // g-125：上下文摘要默认折叠到 2 行（截断+省略号），点击展开全文；
    // 短摘要（≤40 字）不折叠，直接整行显示。状态提升自 Card（无 hooks 的纯函数）外。
    function CardSummary(props) {

    // Source contract marker: 🧭 GRAPH主管.
