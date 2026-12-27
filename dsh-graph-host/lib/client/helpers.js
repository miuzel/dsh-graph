      wrap: { padding: 12, fontSize: 13, color: "inherit", overflowX: "auto", position: "relative", zIndex: 1, minWidth: 0 },
      head: { display: "flex", alignItems: "center", gap: 12, marginBottom: 8 },
      grid: { display: "grid", gridTemplateColumns: "130px repeat(6, minmax(150px, 1fr))", gap: 4 },
      laneLabel: { fontWeight: 600, padding: "8px 6px", borderTop: "1px solid rgba(128,128,128,.35)" },
      stageHead: { fontWeight: 600, textAlign: "center", padding: 4, opacity: 0.75, whiteSpace: "nowrap" },
      cell: { borderTop: "1px solid rgba(128,128,128,.35)", padding: 4, minHeight: 40, verticalAlign: "top" },
      goalCard: {
        border: "1px solid rgba(128,128,128,.45)",
        borderLeft: "5px solid #4c8dff",
        borderRadius: 6, padding: "6px 8px", marginBottom: 6,
        background: "rgba(128,128,128,.08)", cursor: "pointer",
      },
      depCard: { borderLeft: "5px solid #e0a53a" },
      blockedCard: { borderLeft: "5px solid #d66" },
      subCard: {
        border: "1px solid rgba(128,128,128,.35)",
        borderLeft: "4px solid #3aa675",
        borderRadius: 5, padding: "2px 6px", margin: "4px 0 0 10px",
        fontSize: 11, opacity: 0.9,
      },
      title: { fontWeight: 600, marginBottom: 2 },
      meta: { opacity: 0.65, fontSize: 12 },
      statusLine: { fontStyle: "italic", opacity: 0.85, marginTop: 3 },
      collapsed: {
        padding: "6px", opacity: 0.75, cursor: "pointer", userSelect: "none",
        borderTop: "1px dashed rgba(128,128,128,.35)",
      },
      overlay: {
        position: "fixed", inset: 0, background: "var(--dsw-alias-bg-mask-1, rgba(0,0,0,.55))",
        display: "flex", alignItems: "center", justifyContent: "center", zIndex: 99998,
      },
      drawer: {
        position: "fixed", top: 0, right: 0, height: "100vh", width: 400,
        boxSizing: "border-box",
        background: "var(--dsw-alias-bg-layer-1, #1e1f24)", color: "var(--dsw-alias-label-primary, #e6e6e6)", zIndex: 99999,
        boxShadow: "-4px 0 16px rgba(0,0,0,.45)",
        padding: "20px 22px 90px 22px", overflowY: "auto", fontSize: 13, lineHeight: 1.7,
        fontFamily: "inherit",
      },
      // g-223：左侧抽屉（版本管理抽屉，从屏幕左侧展开）
      drawerLeft: {
        position: "fixed", top: 0, left: 0, height: "100vh", width: 380, maxWidth: "85vw",
        boxSizing: "border-box",
        background: "var(--dsw-alias-bg-layer-1, #1e1f24)", color: "var(--dsw-alias-label-primary, #e6e6e6)", zIndex: 99999,
        boxShadow: "4px 0 16px rgba(0,0,0,.45)",
        padding: "20px 22px 90px 22px", overflowY: "auto", fontSize: 13, lineHeight: 1.7,
        fontFamily: "inherit",
      },
      drawerSection: { marginTop: 14 },
      drawerH: { fontWeight: 700, fontSize: 13, marginBottom: 6, opacity: 0.9 },
      modal: {
        background: "var(--dsw-alias-bg-layer-1, #1e1f24)", color: "var(--dsw-alias-label-primary, #e6e6e6)", borderRadius: 10,
        maxWidth: 720, width: "90%", maxHeight: "80vh", overflowY: "auto",
        padding: "16px 20px", fontSize: 13, lineHeight: 1.6, position: "relative", zIndex: 100000,
      },
      modalSection: { marginTop: 10, whiteSpace: "pre-wrap" },
      modalH: { fontWeight: 700, marginBottom: 4 },
      // g-352：**唯一**的内联下拉菜单样式 token——排期版本选择器（card.js VersionSelectorButton）
      // 与看板顶部「查看版本」选择器共用它 + `.dg-schedule-version-item` 行样式，
      // 避免出现第三套下拉实现（判据 6）。
      inlineMenu: {
        position: "absolute", top: "100%", left: 0, marginTop: 4, zIndex: 9999,
        background: "var(--dsw-alias-bg-base, #1e1e1e)", border: "1px solid rgba(128,128,128,.4)",
        borderRadius: 6, padding: "6px 0", minWidth: 160, maxWidth: 240,
        boxShadow: "0 4px 16px rgba(0,0,0,.45)",
      },
      // g-153：共享按钮样式 token——暗色主题下确保可读性与层级；g-176：改 DSH 主题变量并保留暗色 fallback
      btn: {
        fontSize: 12, padding: "2px 10px", cursor: "pointer",
        background: "var(--dsw-alias-interactive-bg-hover-solid, rgba(128,128,128,.15))",
        color: "var(--dsw-alias-label-primary, #e6e6e6)",
        border: "1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.30))", borderRadius: 4,
      },
      // g-153：主要操作按钮（蓝底高亮）；g-176 follow-up：浅色下克制化——
      // tertiary 淡底 + label-primary 文字（高对比），语义由 primary 边框保留
      btnPrimary: {
        fontSize: 12, padding: "2px 10px", cursor: "pointer",
        background: "var(--dsw-alias-state-business-tertiary, rgba(76,141,255,.18))",
        color: "var(--dsw-alias-label-primary, #8ab4ff)",
        border: "1px solid var(--dsw-alias-state-business-primary, rgba(76,141,255,.40))", borderRadius: 4,
      },
      // g-153：危险操作按钮（红底红字）
      btnDanger: {
        fontSize: 12, padding: "2px 10px", cursor: "pointer",
        background: "rgba(214,102,102,.18)", color: "var(--dsw-alias-state-error-primary, #f08080)",
        border: "1px solid rgba(214,102,102,.35)", borderRadius: 4,
      },
      // g-153：接受/确认操作按钮（绿底绿字）；g-176 follow-up：浅色下对比修复——
      // tertiary 淡绿底 + label-primary 文字（≥12:1），语义由 primary 绿边与 ✅ 保留
      btnAccept: {
        fontSize: 12, padding: "2px 10px", cursor: "pointer",
        background: "var(--dsw-alias-state-success-tertiary, rgba(58,166,117,.18))",
        color: "var(--dsw-alias-label-primary, #6ee7a0)",
        border: "1px solid var(--dsw-alias-state-success-primary, rgba(58,166,117,.40))", borderRadius: 4,
      },
      // g-153：下拉菜单/选择控件样式 token
      select: {
        fontSize: 12, padding: "3px 8px", cursor: "pointer",
        background: "var(--dsw-alias-bg-layer-2, rgba(30,31,36,.92))",
        color: "var(--dsw-alias-label-primary, #e6e6e6)",
        border: "1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.35))", borderRadius: 4,
      },
      selectOption: { background: "var(--dsw-alias-bg-layer-3, #222328)", color: "var(--dsw-alias-label-primary, #e6e6e6)" },
      close: {
        position: "absolute",
        top: 14,
        right: 16,
        width: 26,
        height: 26,
        borderRadius: 4,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        cursor: "pointer",
        opacity: 0.7,
        fontSize: 16,
        zIndex: 10,
        userSelect: "none",
      },
      // g-107 会话内嵌实时区
      liveStrip: {
        marginTop: 4, padding: "3px 6px", borderRadius: 4,
        background: "rgba(76,141,255,.10)", fontSize: 11, lineHeight: 1.6,
      },
      liveLine: {
        marginTop: 2, opacity: 0.85, whiteSpace: "nowrap",
        overflow: "hidden", textOverflow: "ellipsis", maxWidth: "100%",
      },
      livePanel: {
        marginTop: 10, padding: 8, border: "1px solid rgba(76,141,255,.35)",
        borderRadius: 6, background: "rgba(76,141,255,.06)",
      },
      promptBox: { marginTop: 4 },
      promptRow: { display: "flex", gap: 4, alignItems: "center" },
      promptInput: {
        flex: 1, minWidth: 0, fontSize: 12, padding: "3px 6px",
        background: "var(--dsw-alias-bg-layer-2, rgba(0,0,0,.25))", color: "inherit",
        border: "1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.4))", borderRadius: 4,
      },
      // g-108 看板顶部 supervisor 状态栏
      supervisorBar: {
        display: "flex", alignItems: "center", gap: 10, marginBottom: 8,
        padding: "4px 10px", border: "1px solid rgba(58,166,117,.45)",
        borderRadius: 6, background: "var(--dsw-alias-bg-module-platform, rgba(30,31,36,.92))", fontSize: 12,
        // g-667：独立看板（goal-graph serve）没有宿主主题变量 ⇒ 必须给出可读回退色，
        // 否则主管 statusline 的文本会继承深色而落在深色底上（实测「黑字黑底」）。
        color: "var(--dsw-alias-label-primary, #e7e8ee)",
      },
      recordItem: {
        marginTop: 3, padding: "3px 6px", borderRadius: 4,
        background: "rgba(128,128,128,.10)", whiteSpace: "pre-wrap",
        wordBreak: "break-word", fontSize: 12,
      },
    };

    // ===== g-425：可选服务受保护读取（冷启动真因修复）=====
    // Cordis 的 Context 代理对「未在 `inject` 中声明、且当前 fiber 链上无实现」的属性访问
    // **直接抛错**：`@deepseek-ai/cordis/lib/index.js:676`
    //   `new Error(\`cannot get property "${prop}" without inject\`)`
    // ⇒ 任何 `ctx.<service>` 裸属性回退都是**定时炸弹**：服务稍晚注册（冷启动时序）时抛错，
    // 客户端插件 fiber 直接 FAILED ⇒ 桌面壳 `web boot: 1 entry did not activate / dsh-graph: failed`。
    // `ctx.get(name)` 是唯一**永不抛错**的读取口径（ReflectService.get，未提供时返回 undefined，
    // 见 cordis `get(name, strict = true)`），故统一「ctx.get 优先 + 属性访问兜 try/catch」：
    //   - 服务已注册：`ctx.get(name)` 与 `ctx[name]` 是同一实例，行为与裸属性访问**完全一致**；
    //   - 服务缺失/未注册：返回 null，调用方照既有降级语义走，绝不新增抛错路径。
    function optionalService(ctx, name) {
      try {
        const value = ctx?.get?.(name);
        if (value != null) return value;
      } catch { /* get 本身异常（非 Cordis 上下文等）⇒ 继续尝试属性访问 */ }
      try { return ctx?.[name] ?? null; } catch { return null; }
    }

    // g-453：**点分/组合服务名**（如 `remote.settings`）只能经 `ctx.get` 读取，绝不做属性访问回退。
    // 为什么：cordis 的可追踪服务代理对 `remote.settings` 会落回 `Reflect.get(ctx, "remote.settings")`，
    // 而该属性名不在消费方声明的注入面里 ⇒ 抛 `cannot get property "remote.settings" without inject`
    // （0.2.0-rc.2 隔离实例实测：`ctx.get("remote.settings")` 取得到、`ctx.remote.settings` 必抛）。
    // 该抛错会被调用方的降级 try/catch 吞成「设置页整页降级」，故点分名一律只走永不抛错的 `ctx.get`。
    function optionalServicePath(ctx, name) {
      try {
        const value = ctx?.get?.(name);
        return value == null ? null : value;
      } catch { return null; }
    }

    // g-343：浮层统一 portal 到 document.body。
    // 看板根节点用共享样式 S.wrap（position: relative + z-index: 1）⇒ 它自成层叠上下文：
    // 遮罩(99998)/弹窗(100000)/抽屉(99999) 若渲染在子树内，就被囚禁在 z-index:1 的上下文里，
    // 与子树外的 composer（原生 sticky z-index:7）只能「整体比高低」，无法同时满足
    // 「卡片 < composer」与「composer < 遮罩」。实测（隔离实例 elementsFromPoint 命中栈）：
    // composer=0 时卡片压在 composer 之上；composer=7 时 composer 浮到遮罩之上。
    // 故把浮层挂到 body（逃出子树）后 composer 保持原生 7 即可同时成立。
    // 实参形状与 h("div", props, ...children) 一致，调用点只改函数名。
    function dgOverlay(props, ...children) {
      const node = h("div", props, ...children);
      if (typeof document === "undefined" || !document.body) return node;
      return ReactDOM.createPortal(node, document.body);
    }

    function stageOf(status) {
      for (const s of STAGES) if (s.statuses.includes(status)) return s.key;
      return "describe";
    }

    // g-77647351：拖放辅助函数
    /** Pointer-position half of a card (insert line above or below). */
    function rowHalf(e) {
      const rect = e.currentTarget.getBoundingClientRect();
      return e.clientY < rect.top + rect.height / 2 ? "before" : "after";
    }
    /** 将列 key 映射回一个代表状态（用于 transition 目标） */
    function stageDefaultStatus(stageKey) {
      const stage = STAGES.find((s) => s.key === stageKey);
      return stage ? stage.statuses[0] : null;
    }
    /** 跨列拖动时解析目标状态：from+toStageKey → 具体 to 状态 */
    function resolveTargetStatus(fromStatus, toStageKey) {
      // blocked 只能回 blocked_from（g-245：由 resolveBlockedDropTarget 按 blocked_from 解析，
      // 此处保持不猜测——无 blocked_from 信息时返回 null，服务端仍会校验）
      if (fromStatus === "blocked") return null;
      // planning→collect 二义默认 collecting
      if (toStageKey === "collect") return "collecting";
      if (toStageKey === "describe") return "planning";
      return stageDefaultStatus(toStageKey);
    }
    /** g-245：blocked 目标拖放落点解析——只允许回到 blocked_from 所在列，且返回精确原状态。
     *  返回 { ok: true, toStatus } 或 { ok: false, message }；blocked_from 缺失/非法一律不猜测。
     *  纯函数（不触发任何请求/派发），便于行为测试。 */
    function resolveBlockedDropTarget(blockedFrom, toStageKey) {
      const raw = typeof blockedFrom === "string" ? blockedFrom.trim() : "";
      // i18n-keep(category-a)：tr 的 fallback 中文仅在 dgT 未初始化（i18n 注册前）时兜底，正常路径一律走 dgT 词条。
      const tr = (key, params, fallback) => typeof dgT === "function" ? dgT(key, params) : fallback;
      if (!raw) {
        return { ok: false, message: tr('drag.blockedNoFrom', null, "⚠️ 该目标缺少 blocked_from 记录，无法自动解除阻塞；请由主管确认原状态后手动处理") };
      }
      const stage = STAGES.find((s) => s.statuses.includes(raw));
      if (!stage) {
        return { ok: false, message: tr('drag.blockedInvalidFrom', { raw }, `⚠️ blocked_from 值非法（${raw}），无法解析落点；请由主管修正后重试`) };
      }
      if (stage.key !== toStageKey) {
        return {
          ok: false,
          message: tr('drag.blockedOnlyOriginal', { status: STATUS_LABEL[raw] ?? raw, stage: typeof dgT === "function" ? stage.label : raw }, `⚠️ blocked 目标只能解除回原状态「${STATUS_LABEL[raw] ?? raw}」，请拖到「${raw}」列`),
        };
      }
      return { ok: true, toStatus: raw };
    }
    /** 判断是否为回退方向（后→前，如 delivered→execute） */
    const STAGE_ORDER = STAGES.map((s) => s.key);
    function isBackward(fromStatus, toStatus) {
      const fromStage = stageOf(fromStatus);
      const toStage = stageOf(toStatus);
      if (fromStage === toStage) return false;
      // delivered 终态特殊：任何离开 delivered 的方向都是回退（但 delivered 无出边，服务端会拒）
      return STAGE_ORDER.indexOf(toStage) < STAGE_ORDER.indexOf(fromStage);
    }

    // g-230：卡片状态图标——动态翻译
    const CARD_STATUS_ICON = {
      get empty() { return dgT('cardStatus.empty'); },
      get collecting() { return dgT('cardStatus.collecting'); },
      get filled() { return dgT('cardStatus.filled'); },
      get reviewed() { return dgT('cardStatus.reviewed'); },
    };

    // g-181：父级 overlay backdrop 误关保护。根因：pointerdown 在内容、mouseup 在 backdrop 时，
    // 浏览器把 click 派发到 overlay 自身（事件路径不经过 panel），panel 的 stopPropagation 拦不住。
    // 仅检查 e.target === e.currentTarget 无效（该场景 click 的 target 就是 overlay）。
    // 方案：onPointerDown 记录手势起点（e.target !== e.currentTarget = 起点在内容）；
    // onClick 若起点在内容则清零并吞掉本次合成 click（不关闭），否则照常 onClose?.()。
    // useRef 跨重渲染稳定（如 GoalModal 定时 load 重建内容）；pointer 事件兼容鼠标/触摸；
    // 返回的 guard 对象 spread 到 overlay 元素上（onPointerDown/onClick 成对出现）。
    function useBackdropClose(onClose) {
      const insideRef = React.useRef(false);
      return {
        onPointerDown: (e) => { insideRef.current = e.target !== e.currentTarget; },
        onClick: (e) => {
          if (insideRef.current) { insideRef.current = false; e.stopPropagation(); return; }
          onClose?.();
        },
      };
    }

    // ===== g-214：看板刷新间隔配置与自定义倒计时 =====
    const REFRESH_INTERVAL_KEY = "dsh-graph.refresh-interval";
    const DEFAULT_REFRESH_INTERVAL = 15;
    const MIN_REFRESH_INTERVAL = 5;

    function getRefreshInterval() {
      try {
        const raw = localStorage.getItem(REFRESH_INTERVAL_KEY);
        if (raw === null || raw === "") return DEFAULT_REFRESH_INTERVAL;
        const val = Number(raw);
        if (!Number.isFinite(val) || val < MIN_REFRESH_INTERVAL) return MIN_REFRESH_INTERVAL;
        return Math.floor(val);
      } catch {
        return DEFAULT_REFRESH_INTERVAL;
      }
    }

    function setRefreshInterval(val) {
      let num = Number(val);
      if (!Number.isFinite(num) || num < MIN_REFRESH_INTERVAL) {
        num = MIN_REFRESH_INTERVAL;
      } else {
        num = Math.floor(num);
      }
      try {
        localStorage.setItem(REFRESH_INTERVAL_KEY, String(num));
      } catch {}
      window.dispatchEvent(new CustomEvent("dsh-graph.refresh-interval-changed", { detail: { interval: num } }));
      return num;
    }

    // ===== g-224：实时代理输出流式显示开关（localStorage + 跨组件/跨标签页广播）=====
    // 关闭时停止「高频输出流」订阅（binding.eventSource 事件源订阅、session.open() 实时窗口、
    // 旧路径 chat.legacy 流式行读取），释放网络/内存/CPU；保留「低频状态数据」订阅
    // （session 生命周期快照 running/openState、tokenUsage/contextPressure 投影、会话列表、status_line）。
    const LIVE_DISPLAY_KEY = "dsh-graph.live-display";

    function getLiveDisplay() {
      try { return localStorage.getItem(LIVE_DISPLAY_KEY) !== "0"; } catch { return true; }
    }

    function setLiveDisplay(enabled) {
      const on = !!enabled;
      try { localStorage.setItem(LIVE_DISPLAY_KEY, on ? "1" : "0"); } catch {}
      window.dispatchEvent(new CustomEvent("dsh-graph.live-display-changed", { detail: { enabled: on } }));
      return on;
    }

    // 组件级订阅：本窗口广播事件 + 跨标签页 storage 事件（与刷新间隔同模式）
    function useLiveDisplayEnabled() {
      const [enabled, setEnabled] = React.useState(getLiveDisplay);
      React.useEffect(() => {
        const onEvent = (e) => setEnabled(e?.detail?.enabled ?? getLiveDisplay());
        const onStorage = (e) => { if (e.key === LIVE_DISPLAY_KEY) setEnabled(getLiveDisplay()); };
        window.addEventListener("dsh-graph.live-display-changed", onEvent);
        window.addEventListener("storage", onStorage);
        return () => {
          window.removeEventListener("dsh-graph.live-display-changed", onEvent);
          window.removeEventListener("storage", onStorage);
        };
      }, []);
      return enabled;
    }

    // ===== g-223：版本显隐过滤（localStorage 持久化存储 hidden_versions 条目/slug 数组）=====
    const HIDDEN_VERSIONS_KEY_PREFIX = "dsh-graph.hidden-versions.";

    function getHiddenVersionsStorageKey(workspace) {
      const ws = workspace ?? (currentWorkspace() || "default");
      return HIDDEN_VERSIONS_KEY_PREFIX + ws;
    }

    function parseHiddenVersionEntries(raw) {
      try {
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed
          .map((item) => {
            if (typeof item === "string") return { slug: item, id: null };
            if (item && typeof item === "object" && typeof item.slug === "string") {
              return { slug: item.slug, id: typeof item.id === "string" ? item.id : null };
            }
            return null;
          })
          .filter(Boolean);
      } catch {
        return [];
      }
    }

    function getHiddenVersionEntries(workspace) {
      try {
        const raw = localStorage.getItem(getHiddenVersionsStorageKey(workspace));
        return parseHiddenVersionEntries(raw);
      } catch {
        return [];
      }
    }

    function getHiddenVersionSlugs(workspace) {
      try {
        const entries = getHiddenVersionEntries(workspace);
        return [...new Set(entries.map((e) => e.slug))];
      } catch {
        return [];
      }
    }

    function setHiddenVersionSlugs(slugsOrEntries, workspace, versions) {
      const ws = workspace ?? currentWorkspace();
      if (!ws) return [];
      let entries = [];
      if (Array.isArray(slugsOrEntries)) {
        const vList = Array.isArray(versions) ? versions : [];
        const idBySlug = new Map(vList.filter((v) => v?.slug && v?.id).map((v) => [v.slug, v.id]));
        entries = slugsOrEntries
          .map((item) => {
            if (typeof item === "string") {
              return { slug: item, id: idBySlug.get(item) ?? null };
            }
            if (item && typeof item === "object" && typeof item.slug === "string") {
              return { slug: item.slug, id: item.id ?? idBySlug.get(item.slug) ?? null };
            }
            return null;
          })
          .filter(Boolean);
      }
      // 按 slug 去重
      const seen = new Set();
      const deduped = [];
      for (const entry of entries) {
        if (!seen.has(entry.slug)) {
          seen.add(entry.slug);
          deduped.push(entry);
        }
      }
      const slugList = deduped.map((e) => e.slug);
      try {
        localStorage.setItem(getHiddenVersionsStorageKey(ws), JSON.stringify(deduped));
      } catch {}
      window.dispatchEvent(new CustomEvent("dsh-graph.hidden-versions-changed", { detail: { workspace: ws, hidden: slugList, entries: deduped } }));
      return slugList;
    }

    function useHiddenVersionSlugs(workspace) {
      const currentWs = workspace ?? currentWorkspace();
      const [hidden, setHidden] = React.useState(() => currentWs ? getHiddenVersionSlugs(currentWs) : []);

      React.useEffect(() => {
        setHidden(currentWs ? getHiddenVersionSlugs(currentWs) : []);
      }, [currentWs]);

      React.useEffect(() => {
        const onEvent = (e) => {
          const evWs = e?.detail?.workspace;
          if (!evWs || evWs === currentWs) {
            const rawHidden = e?.detail?.hidden;
            if (Array.isArray(rawHidden)) {
              setHidden(rawHidden.filter((s) => typeof s === "string"));
            } else {
              setHidden(getHiddenVersionSlugs(currentWs));
            }
          }
        };
        const onStorage = (e) => {
          if (e.key === getHiddenVersionsStorageKey(currentWs)) {
            setHidden(getHiddenVersionSlugs(currentWs));
          }
        };
        window.addEventListener("dsh-graph.hidden-versions-changed", onEvent);
        window.addEventListener("storage", onStorage);
        return () => {
          window.removeEventListener("dsh-graph.hidden-versions-changed", onEvent);
          window.removeEventListener("storage", onStorage);
        };
      }, [currentWs]);

      const setter = React.useCallback((slugsOrEntries, versions) => {
        return currentWs ? setHiddenVersionSlugs(slugsOrEntries, currentWs, versions) : [];
      }, [currentWs]);

      return [hidden, setter];
    }

    // ===== g-732：右侧栏文件预览打开（替换外部程序 openHostPath）=====
    // 打开入口统一经 DSH 内置 sidebarRight.openResource 打开 dsh-resource://file/... 地址，
    // 不再调用 session.openWorkspacePath / host.openPath（不跳出 DSH、不换外部编辑器）。
    // 返回 { opened, error? }：opened=true 表示已交给右侧栏预览；error 是可读的失败原因。
    // >>>G732-SIDE-OPEN-START>>>
    function sidebarFileService() {
      return optionalService(appCtx, "sidebarRight");
    }

    function sidebarWorkspaceFiles() {
      try {
        const direct = optionalServicePath(appCtx, "remote.workspaceFiles");
        if (direct) return direct;
        const remote = optionalService(appCtx, "remote");
        if (remote && typeof remote === "object") {
          const wf = remote.workspaceFiles;
          if (wf) return wf;
        }
      } catch { /* 预检是增强项：取不到就跳过，由右侧栏打开本身决定成败 */ }
      return null;
    }

    // 打开前用 DSH 自己的只读文件接口预检（缺失/不可读时给出可理解提示，避免打开空白预览）。
    // 预检不可用（精简 profile/旧宿主/接口形状不符）时静默跳过，不阻断 sidebarRight 打开。
    async function sidebarFileProbe(sessionId, path) {
      const wf = sidebarWorkspaceFiles();
      if (!wf) return { ok: true };
      try {
        if (typeof wf.stat === "function") {
          const st = await wf.stat(sessionId, path);
          if (st && st.ok === false) return { ok: false, error: sidebarFileProbeError(st.error) };
        }
        if (typeof wf.read === "function") {
          const rd = await wf.read(sessionId, path, { offset: 1, limit: 1 });
          if (rd && rd.ok === false) return { ok: false, error: sidebarFileProbeError(rd.error) };
        }
      } catch { /* 预检异常不阻断：sidebarRight 打开本身会给出判定 */ }
      return { ok: true };
    }

    function sidebarFileProbeError(err) {
      const code = err && typeof err === "object" && "code" in err ? String(err.code) : "";
      if (code === "workspace-file/not-found") return dgT("tab.openFileMissing");
      return dgT("tab.openFileUnreadable");
    }

    async function openInSidebar(path, opts) {
      const options = opts || {};
      if (!path) return { opened: false, error: dgT("common.pathEmpty") };
      const sessionId = options.sessionId || viewedSessionId || null;
      if (!sessionId) return { opened: false, error: dgT("tab.openNoSession") };
      if (!isAbsoluteSidebarFilePath(path)) return { opened: false, error: dgT("tab.openInvalidPath") };
      const service = sidebarFileService();
      if (!service || typeof service.openResource !== "function") {
        return { opened: false, error: dgT("tab.openUnsupported") };
      }
      const probe = await sidebarFileProbe(sessionId, path);
      if (!probe.ok) return { opened: false, error: probe.error };
      const address = sidebarFileAddress(sessionId, path);
      if (!address) return { opened: false, error: dgT("tab.openInvalidPath") };
      try {
        // destination:"sidebar" 固定落在右侧栏停靠区并展开，不弹浮动面板。
        service.openResource(address, { destination: "sidebar" });
        return { opened: true };
      } catch (e) {
        const message = String(e?.message ?? e);
        if (/no session surface is mounted/i.test(message)) {
          return { opened: false, error: dgT("tab.openNoSession") };
        }
        if (/no registered tab type claims|no tab type is registered/i.test(message)) {
          return { opened: false, error: dgT("tab.openUnsupported") };
        }
        return { opened: false, error: message };
      }
    }
    // <<<G732-SIDE-OPEN-END>>>
    // g-222：toast 展示用的错误文案（截断过长原始错误，保留首段）
    function openErrorText(err) {
      if (!err) return "";
      const s = String(err).replace(/^path open failed:\s*/i, "").split("\n")[0] ?? String(err);
      return s.length > 120 ? s.slice(0, 120) + "…" : s;
    }

    // g-214：局部化倒计时组件，避免每秒 tick 引起整个看板大面积重绘；
    // g-211：融合 visibilitychange 感知，页面后台时暂停倒计时，切回前台补偿触发
    function RefreshCountdown(props) {
      const { generatedAt, refreshSignal, intervalSec, onTriggerRefresh } = props;
      const [remaining, setRemaining] = React.useState(intervalSec);
      const nextTriggerAtRef = React.useRef(Date.now() + intervalSec * 1000);
      const lastRefreshTimeRef = React.useRef(Date.now());
      const onTriggerRef = React.useRef(onTriggerRefresh);
      onTriggerRef.current = onTriggerRefresh;

      // g-324：重置信号 = 一次刷新流程完成（refreshSignal 由 kanban.js 的 load() 完成汇聚点
      // 单调自增），不再依赖 generated_at 变化——304 复用 retained 载荷、watcher 缓存命中
      // 回旧 payload 时 generated_at 不变，旧实现（依赖 [generatedAt, intervalSec]）不重置，
      // 手动刷新后倒计时继续沿旧终点递减。generatedAt 仍作为「数据时间展示」来源保留。
      // 周期（intervalSec）变化同样重置为完整周期。
      React.useEffect(() => {
        lastRefreshTimeRef.current = Date.now();
        nextTriggerAtRef.current = Date.now() + intervalSec * 1000;
        setRemaining(intervalSec);
      }, [refreshSignal, generatedAt, intervalSec]);

      // 独立 1 秒 tick 驱动平滑递减，归零时触发刷新；融合后台暂停与切回补偿
      React.useEffect(() => {
        let timer = null;
        const startTimer = () => {
          if (!timer) {
            timer = setInterval(() => {
              const now = Date.now();
              const leftMs = nextTriggerAtRef.current - now;
              const leftSec = Math.max(0, Math.ceil(leftMs / 1000));
              setRemaining(leftSec);
              if (leftSec <= 0) {
                nextTriggerAtRef.current = Date.now() + intervalSec * 1000;
                lastRefreshTimeRef.current = Date.now();
                onTriggerRef.current?.();
              }
            }, 1000);
          }
        };
        const stopTimer = () => {
          if (timer) {
            clearInterval(timer);
            timer = null;
          }
        };

        const handleVisibilityChange = () => {
          if (typeof document === "undefined") return;
          if (document.visibilityState === "visible") {
            const now = Date.now();
            // 切回前台且距离上次刷新达到阈值（10 秒）立即补偿刷新
            if (now - lastRefreshTimeRef.current >= 10000) {
              nextTriggerAtRef.current = now + intervalSec * 1000;
              lastRefreshTimeRef.current = now;
              setRemaining(intervalSec);
              onTriggerRef.current?.();
            } else {
              const leftMs = nextTriggerAtRef.current - now;
              setRemaining(Math.max(0, Math.ceil(leftMs / 1000)));
            }
            startTimer();
          } else {
            // 后台/隐藏时暂停倒计时与轮询
            stopTimer();
          }
        };

        if (typeof document !== "undefined" && document.visibilityState !== "visible") {
          // 当前在后台不启动
        } else {
          startTimer();
        }

        if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
          document.addEventListener("visibilitychange", handleVisibilityChange);
        }

        return () => {
          stopTimer();
          if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
            document.removeEventListener("visibilitychange", handleVisibilityChange);
          }
        };
      }, [intervalSec]);

      const timeStr = (generatedAt ?? "").replace("T", " ").slice(0, 19);
      // 进度比例 0..1（随倒计时递减）
      const progress = intervalSec > 0 ? remaining / intervalSec : 0;
      return h("span", {
        style: { ...S.meta, display: "inline-flex", alignItems: "center", gap: 5, userSelect: "none" },
        title: dgT('kanban.autoRefreshTip', { interval: intervalSec, remaining }),
      },
        dgT('kanban.updatedAt') + timeStr,
        h("span", {
          style: {
            display: "inline-flex",
            alignItems: "center",
            gap: 2,
            opacity: 0.7,
            fontSize: 11,
            fontVariantNumeric: "tabular-nums",
            cursor: "default",
          },
        },
          h("span", {
            style: {
              display: "inline-block",
              width: 10,
              height: 10,
              borderRadius: "50%",
              border: "1.5px solid var(--dsw-alias-border-l2, rgba(128,128,128,.35))",
              borderTopColor: "var(--dsw-alias-state-business-primary, #4c8dff)",
              transform: `rotate(${Math.round((1 - progress) * 360)}deg)`,
              transition: "transform 1s linear",
              boxSizing: "border-box",
              flexShrink: 0,
            },
          }),
          h("span", { style: { minWidth: "18px", textAlign: "right", opacity: 0.85, fontSize: 10 } }, `${remaining}s`)));
    }

    // ===== g-233：搜索匹配与文字高亮辅助函数 =====
    function escapeRegExp(str) {
      return String(str ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }

    /**
     * 将一段文本按照关键字高亮分割渲染为 React 元素数组
     * @param {string} text - 待高亮正文
     * @param {string} query - 搜索关键字
     * @param {boolean} isCurrent - 是否为当前选中的匹配项
     */
    function renderHighlight(text, query, isCurrent = false) {
      const s = String(text ?? "");
      const q = String(query ?? "").trim();
      if (!q || !s) return s;
      const escaped = escapeRegExp(q);
      const re = new RegExp(`(${escaped})`, "gi");
      const parts = s.split(re);
      if (parts.length <= 1) return s;
      return parts.map((part, idx) => {
        if (part.toLowerCase() === q.toLowerCase()) {
          return h(
            "mark",
            {
              key: "hl-" + idx,
              className: isCurrent ? "dg-search-highlight-current" : "dg-search-highlight",
            },
            part,
          );
        }
        return part;
      });
    }

    /**
     * 从目标正文描述中提取包含关键字的简短上下文片段（周围各约 25 字符）
     */
    function extractMatchSnippet(text, query) {
      const s = String(text ?? "").replace(/\s+/g, " ");
      const q = String(query ?? "").trim();
      if (!s || !q) return "";
      const idx = s.toLowerCase().indexOf(q.toLowerCase());
      if (idx === -1) return "";
      const start = Math.max(0, idx - 15);
      const end = Math.min(s.length, idx + q.length + 25);
      let snippet = s.slice(start, end);
      if (start > 0) snippet = "…" + snippet;
      if (end < s.length) snippet = snippet + "…";
      return snippet;
    }
    // ===== g-239：运行/空闲生命周期投影与人工可读 status 区分 =====
    // 区分会话/任务真实生命周期（running / idle / blocked / error / done）与人工汇报 status_line，
    // 彻底解决结束、阻塞、失败、长任务场景长期显示失实运行态（如流动背景、虚假 ⏳/✅）的问题。
    function formatStatusWithLifecycle(statusLine, running, blocked, statusState) {
      if (!statusLine) {
        return {
          icon: "",
          text: "",
          fullText: null,
          isRunning: false,
          isBlocked: false,
          isError: false,
          isDone: false,
        };
      }
      const raw = String(statusLine).trim();
      // g-247：结构化状态优先；只有缺失/未知时才解析自由文本，避免中英文及否定句误判。
      const structured = ["working", "blocked", "done", "error"].includes(statusState) ? statusState : null;
      // i18n-keep(category-a)：以下正则匹配用户手写的遗留中文 status_line 自由文本（g-247 兜底路径），非 UI 文案。
      const isBlocked = structured ? structured === "blocked" : (!!blocked || /阻塞|blocked/i.test(raw));
      const isError = structured ? structured === "error" : (!isBlocked && /失败|错误|报错|failed|error/i.test(raw));
      const isDone = structured ? structured === "done" : (!isBlocked && !isError && /完成|已完成|空闲|待命|已交付|等待\s*review|等待复核|finished|done|idle|completed/i.test(raw));
      
      let icon = "⏳ ";
      if (isBlocked) icon = "⛔ ";
      else if (isError) icon = "❌ ";
      else if (isDone) icon = "✅ ";
      else if (!running) icon = "⏸ ";
      else icon = "⏳ ";

      // 仅当生命周期处于运行态且非阻塞/非错误/非完成终态时，才维持运行中流动指示
      const isRunning = !isBlocked && !isError && !isDone && !!running;
      return {
        icon,
        text: raw,
        fullText: icon + raw,
        isRunning,
        isBlocked,
        isError,
        isDone,
      };
    }

    // ===== g-461：新一轮「正在处理…」占位（**纯显示层派生**：不落盘、不写 status_line/status_state、
    // 不调 reportStatus、不新增事件）=====
    // 痛点（负责人 2026-10-09 裁决）：新一轮开始时界面停留在上一轮的**终态词**（如「完成」），
    // 用户看不出这一轮已经在跑。
    //
    // 判定源**唯一**：本区块是卡片/列表 status 行（card.js 的 StatusLine 与内嵌 LiveStrip）与
    // 看板顶部主管状态栏（supervisor-bar.js 的 LiveStrip）共用的**同一**判定，不允许各写一套。
    //
    // 触发可判定、延迟有界：以**会话快照的 running** 为可观测边界（session-hooks.js 的
    // useLiveStripState 读 snapshot.running；LiveStrip/StatusLine 在渲染期记录本轮起点），
    // 绝不用「用户输入即认为开始」这类不可验收的口径。最大延迟 = 一个既有刷新节流周期
    // MIN_REFRESH_INTERVAL（getRefreshInterval，默认 5s；会话快照推送路径更快，≤200ms）。
    //
    // 硬门控（g-239/g-247 防线，禁止假运行态回潮）：
    //  ① running 不为真（idle/终态）⇒ 一律不显示；
    //  ② 真实报告是 blocked/error ⇒ 一律不显示（structured status 优先语义逐字不变）；
    //  ③ 真实报告不是终态词（working 长任务）⇒ 保留原文与 g-124 的延续时长 tooltip；
    //  ④ 本轮已有更晚的真实报告 ⇒ 立即让位。
    // 故占位**只**覆盖「上一轮遗留的终态词」这一种情形。

    // 占位文案：按 agent 类型固定文案，走 i18n（zh/en 同步）；不显示工具名/目标标题，
    // 不做自由文本猜测。封闭集合（supervisor | executor），未知类型一律按执行子代理文案。
    function statusProcessingKey(agentKind) {
      return agentKind === "supervisor" ? "status.processing.supervisor" : "status.processing.executor";
    }

    /** g-461：报告身份（statusLine + statusState）——比较「本轮是否出现新的真实报告」的键。 */
    function statusReportIdentity(statusLine, statusState) {
      var text = statusLine === null || statusLine === undefined ? "" : String(statusLine).trim();
      var state = typeof statusState === "string" ? statusState : "";
      return text + "\u0000" + state;
    }

    /** g-461：本轮起点观测（**唯一实现**，两处消费共用）。
     *  本轮起点 = 观测到 running 为真（会话快照 false→true 翻转，或挂载时已在运行）；起点时记下
     *  当前报告身份，之后身份**一旦变化**即「本轮已有新的真实报告」并**保持**（本轮内不回退）——
     *  否则同一文本的收尾报告会被误判回「尚无新报告」而再次被占位遮罩。
     *  渲染期幂等更新：判定与本次 props 同帧，不滞后一个 effect/render 周期（避免多占用真实报告帧）。
     *  @returns {boolean} 本轮是否已出现更晚的真实报告。 */
    function useRoundReportBaseline(running, statusLine, statusState) {
      var reportId = statusReportIdentity(statusLine, statusState);
      var ref = React.useRef(null);
      if (!running) ref.current = null;
      else if (ref.current === null) ref.current = { base: reportId, changed: false };
      else if (reportId !== ref.current.base) ref.current.changed = true;
      return ref.current !== null && ref.current.changed === true;
    }

    /** g-461：占位判定的**唯一真源**（纯函数，无副作用；两处消费共用，不许各写一套）。
     *  @param statusLine 最近一次真实报告的文本
     *  @param running 会话/子代理生命周期是否运行中（硬门控）
     *  @param blocked 生命周期阻塞标志（沿用 formatStatusWithLifecycle 口径）
     *  @param statusState 结构化状态（working/blocked/done/error；缺失才回退自由文本）
     *  @param hasNewReportThisRound 本轮是否已出现更晚的真实报告（见 useRoundReportBaseline）
     *  @param agentKind 'supervisor' 或其它（其它一律用执行子代理文案）
     *  @returns {null | { key: string, icon: string, isRunning: boolean }} null = 不显示占位，
     *  既有渲染路径逐字不变。 */
    function deriveRunningStatusPlaceholder(statusLine, running, blocked, statusState, hasNewReportThisRound, agentKind) {
      if (running !== true) return null;
      const formatted = formatStatusWithLifecycle(statusLine, running, blocked, statusState);
      if (formatted.isBlocked || formatted.isError) return null;
      if (!formatted.isDone) return null;
      if (hasNewReportThisRound === true) return null;
      return { key: statusProcessingKey(agentKind), icon: "⏳ ", isRunning: true };
    }

    // g-283：根据目标类型计算是否默认隔离 worktree 的纯函数（可单测）
    function defaultWorktreeForGoalType(rawType) {
      if (rawType === null || rawType === undefined || rawType === "") {
        return false;
      }
      const t = String(rawType).trim().toLowerCase();
      if (t === "patch" || t === "chore" || t === "task") {
        return false;
      }
      return true;
    }

    // g-289：前端计算工作树隔离决策与提示文案（纯函数，可单测）。
    // 与核心层 resolveWorktreeIsolationDecision 语义对齐：
    // - 显式参数优先级最高；
    // - 可靠确认脏（clean===false）→ 强制隔离并给出中英原因提示（复选框自动勾选的原因）；
    // - 干净（clean===true）或探测不可靠（clean===null）→ 按类型默认，不给误导性提示
    //   （探测不可靠绝不静默伪称干净，也不凭空强制勾选）。
    function resolveClientWorktreeDecision(rawType, workspaceState, explicit) {
      if (explicit !== undefined && explicit !== null) {
        return { isolate: Boolean(explicit), reason: "explicit", hint: null };
      }
      if (workspaceState && workspaceState.clean === false) {
        return {
          isolate: true,
          reason: "dirty_workspace",
          hint: dgT("exec.isolateWorktreeReasonDirty"),
        };
      }
      const byType = defaultWorktreeForGoalType(rawType);
      return { isolate: byType, reason: "type_default", hint: null };
    }

    // ===== 消息排队状态检查 =====
    // 排队状态读耐久的 inbox 状态投影 `session.projections.faceOf('inbox')`
    // （形如 { 'next-turn': [...], 'next-step': [...] }）。
    // 铁律：绝不直接解构 `session.getSnapshot().queue`——该字段已不存在，解构即 TypeError，
    // 会让整个发送链路（判据反馈、看板直达指令、批量受理通知）在渲染期崩溃。
    // 本函数只做特性探测，读不到一律返回零值（不阻断发送）。
    // g-627：`getSnapshot().queue` 旧路径（0.1.5-rc.2 专用）已删除。
    function sessionQueueState(session) {
      const empty = { pendingCount: 0, queued: 0, steering: 0, source: null };
      if (!session) return empty;
      try {
        const face = session.projections?.faceOf?.("inbox");
        const value = face?.getSnapshot?.();
        if (value && typeof value === "object") {
          const nextTurn = Array.isArray(value["next-turn"]) ? value["next-turn"].length : 0;
          const nextStep = Array.isArray(value["next-step"]) ? value["next-step"].length : 0;
          return { pendingCount: nextTurn + nextStep, queued: nextTurn, steering: nextStep, source: "inbox" };
        }
      } catch { /* 投影不可用 → 零值（不阻断发送） */ }
      return empty;
    }

    /** g-321：把 subagent 派发/投递失败码翻译为可操作文案（返回 null 表示非已知码，调用方自行回退原始 message）。 */
    function subagentDispatchErrorText(err) {
      const code = String(err?.code ?? err?.details?.reason ?? "");
      const hay = `${code} ${String(err?.message ?? "")}`;
      if (hay.includes("ACTIVATION_LIMIT_REACHED")) return dgT("live.activationLimit");
      if (hay.includes("subagent/delivery-unavailable")) return dgT("live.deliveryUnavailable");
      return null;
    }

    // ===== g-351：子代理目录的**形状/能力探测**读取（零版本号比较）=====
    // 宿主改过代，**容器与 entry 两层形状同时换代**，两层都必须探测：
    //   容器：旧 `list.getSnapshot().subagentsByParent[parentId].entries`；
    //         新 `list.getSnapshot().projectionsBySession[sid].values.subagentCatalog`
    //         （0.1.7 全参考树 `subagentsByParent` 零命中）。
    //   entry：旧 `{kind:'child'|'diagnostic', id, activity, hasChildren, mode, label?}`——**带判别字段 `kind`**
    //         （权威来源：0.1.6 `dsh-api-remotes/lib/client.js` 的 `subagents.list` 结果 schema）；
    //         新 `{id, createdAt, mode:'one-shot'|'continuable'|'unknown', label?}`——**无 `kind`**
    //         （权威来源：0.1.7 `dsh-api-remotes/lib/client.js:9055` 的 `subagentCatalog` union；
    //          0.1.7 全树 client.js 对 `kind === "child"` **零命中**）。
    // 只换容器不换 entry 形状 ⇒ 新宿主上条目能读到但谓词恒假，子会话导航**静默**退化为打开父会话。
    // 谓词一律按**形状探测**：entry 自带 `kind` 走旧判定（`kind === 'child'`），不带 `kind` 按 `id` 命中。

    /** 目录 entry 是否就是 `childId` 这个子会话（形状探测，零版本号比较）。
     *  旧形态的 `diagnostic` 行同样带 `id`，必须用 `kind` 排除，绝不能只按 `id` 认。 */
    function isCatalogChildEntry(entry, childId) {
      if (!entry || typeof entry !== "object") return false;
      if (typeof childId !== "string" || !childId) return false;
      if (typeof entry.id !== "string" || entry.id !== childId) return false;
      if (Object.prototype.hasOwnProperty.call(entry, "kind")) return entry.kind === "child";
      return true;
    }

    /** 从目录 entry 数组里取出 `childId` 的子会话 entry；未收录返回 null（调用方按未收录降级）。 */
    function catalogChildEntry(entries, childId) {
      if (!Array.isArray(entries)) return null;
      return entries.find((e) => isCatalogChildEntry(e, childId)) ?? null;
    }

    /** 子代理目录（parentId → entries）→ 子→直接父 反查表（形状探测，零版本号比较）。 */
    function catalogParentIndex(catalogsByParent) {
      const index = new Map();
      try {
        for (const [pid, entries] of catalogsByParent ?? []) {
          if (!Array.isArray(entries)) continue;
          for (const e of entries) {
            if (!isCatalogChildEntry(e, e?.id)) continue;
            if (!index.has(e.id)) index.set(e.id, pid);
          }
        }
      } catch { /* 形状不符 → 空索引，按未收录降级 */ }
      return index;
    }

    /** 目录 entry 的**具体**执行模式：只认 'one-shot' / 'continuable'；
     *  宿主的「未判定」（0.1.7 新增的 'unknown'、字段缺失或非法值）一律返回 null。
     *  调用方据此**降级**（展示层不臆断成 'one-shot'，路由层不冒充具体模式）。 */
    function catalogEntryMode(entry) {
      const m = entry && typeof entry.mode === "string" ? entry.mode : "";
      return m === "one-shot" || m === "continuable" ? m : null;
    }

    /** 目录 entry → SubagentAddress 的 `mode` 字段：具体模式不可得时下发宿主自己的
     *  「未判定」通配值 `'unknown'`（0.1.7 `SubagentAddress.mode` 合法取值之一，
     *  宿主的 history 路由对 `address.mode === 'unknown'` 跳过一致性校验并按 identity 回填）。
     *  **不得**省略该字段：0.1.7 上有 mode 缺失会被判 `subagent/unauthorized`
     *  「subagent mode does not match the supplied address」。 */
    function catalogAddressMode(entry) {
      return catalogEntryMode(entry) ?? "unknown";
    }

    /** 读取子代理目录 entry 数组：两代容器形状都读，任一处命中即返回；
     *  形状不符返回 []，调用方按「未收录」降级。 */
    function subagentCatalogEntries(rt, parentId) {
      if (!rt || !parentId) return [];
      let snap = null;
      try { snap = rt.list?.getSnapshot?.() ?? null; } catch { return []; }
      if (!snap || typeof snap !== "object") return [];
      try {
        const legacy = snap.subagentsByParent?.[parentId]?.entries;
        if (Array.isArray(legacy)) return legacy;
      } catch { /* 形状不符 → 试新形态 */ }
      try {
        const projected = snap.projectionsBySession?.[parentId]?.values?.subagentCatalog;
        if (Array.isArray(projected)) return projected;
      } catch { /* 形状不符 → 未收录 */ }
      return [];
    }

    /** 目录 entry → SubagentAddress（entry 筛选统一走 `catalogChildEntry` 形状探测；
     *  mode 经 `catalogAddressMode`：具体模式不可得时下发宿主的「未判定」通配值）。 */
    function subagentAddressOf(rt, parentId, childId) {
      if (!parentId || !childId) return null;
      try {
        const direct = rt?.subagentAddress?.(childId);
        // The host indexes by child only; reject a stale or foreign direct parent.
        if (direct) return direct.parentSessionId === parentId && direct.childSessionId === childId ? direct : null;
      } catch { /* 地址探测不可用 → 走目录 */ }
      const entry = catalogChildEntry(subagentCatalogEntries(rt, parentId), childId);
      return entry ? { parentSessionId: parentId, childSessionId: childId, mode: catalogAddressMode(entry) } : null;
    }

    /** 按能力做**一次性**子代理目录刷新（g-257：绝不留下持续观察）。
     *  - 0.1.7+：`refreshProjections(parentId)`——官方的一次性投影基线装载
     *    （单飞 `projectionInflight` + `ready` 缓存 ⇒ 第二次起是即时 no-op，不注册任何观察者）；
     *  - 0.1.5/0.1.6：`refreshSubagents(parentId)`——官方的一次性目录拉取（单飞 `catalogInflight`），
     *    结果直接落进 `catalogs` ⇒ `list.getSnapshot().subagentsByParent`，足以支撑地址/mode 查询。
     *  **不得**再调 `setSubagentCatalogOpen(parentId, true)`：官方语义是「某个目录菜单正在消费
     *  实时成员更新」，它把 parentId 加进**无引用计数的共享 Set** `openCatalogs`，此后该父会话每次
     *  子会话加入（`handleSessionAdded` → 50ms 去抖）与重连（`handleConnected`）都会额外触发目录刷新。
     *  graph 只用一次性地址/mode 查询，不需要该持续观察；而释放（`set(false)`）会把官方菜单自己的
     *  实时更新一并关掉（共享 Set 无所有权）⇒ 唯一安全的做法是**不登记**。
     *  两者都缺失则原样返回（调用方自行按「未收录」降级）。 */
    function refreshSubagentCatalog(rt, parentId) {
      if (!rt || !parentId) return Promise.resolve();
      try {
        if (typeof rt.refreshProjections === "function") {
          return Promise.resolve(rt.refreshProjections(parentId)).then(() => {}, () => {});
        }
        const pending = rt.refreshSubagents?.(parentId);
        return pending && typeof pending.then === "function" ? pending.then(() => {}, () => {}) : Promise.resolve();
      } catch {
        return Promise.resolve();
      }
    }

    // ===== g-496：GUI 提示词模板的**宿主只读资产**读取与一次扫描插值 =====
    // 提示词正文（发往主管/执行子代理会话的 session.prompt 载荷）**不再内联在本 bundle 或 i18n 字典**：
    // 正文的唯一事实源是宿主专属层 `dsh-graph-host/prompts/gui-*.{zh,en}.md`（构建合并进包内
    // `dist/prompts/`），客户端只经**既有只读路由** `/api/dsh-graph/help/asset/<name>` 现取。
    //
    // 语言：跟随界面当前**生效语言** —— 复用 plugin 在注册/切换 locale 时一并写入的 `dgLang`
    // （与 dgT 同源同生命周期），不另建第二套语言状态；缺该语言资产时回落另一语言。
    //
    // 失败口径（负责人硬性要求）：**绝不静默、绝不发送空串或半截正文** —— 读取失败一律 reject，
    // 由调用方保持用户已输入内容并给出可重试的明确错误。
    const GUI_PROMPT_ASSET_URL = "/api/dsh-graph/help/asset/";
    /** 资产正文的进程内缓存（key = 资产名，**已按语言解析后的最终名**）。
     *  模板是**随包只读产物**，进程内不会变 ⇒ 缓存安全；缓存只在**成功**时写入，失败不缓存（可重试）。 */
    const guiPromptAssetCache = new Map();

    /** 当前界面语言（`zh` | `en`）——读 dgT 同源的 dgLang（plugin 在注册/切换时更新），
     *  **不自建语言探测**；缺省与 dgT 降级口径一致（中文）。 */
    function guiPromptAssetLang() {
      return dgLang === "en" ? "en" : "zh";
    }

    /** 归一化资产正文：**只**剥掉文件末尾那一个换行（POSIX 文本文件的收尾约定）。
     *
     *  为什么必须做：md 资产按惯例以 `\n` 结尾，而迁移前内联模板**不含**结尾换行。若原样投递，
     *  每条提示词都会多一个尾随换行 —— 那是「迁移引入的载荷差异」，不是等价迁移。
     *  **只剥一个**且**只在末尾**：正文内部换行、行尾空格、乃至用户输入里的换行一律原样保留
     *  （插值发生在归一化**之后**，用户输入不受影响）。 */
    function normalizeGuiPromptAsset(raw) {
      return typeof raw === "string" ? raw.replace(/\r?\n$/, "") : "";
    }

    /** 读取一份 GUI 提示词模板正文（按当前界面语言，缺则回落另一语言）。
     *  @returns {Promise<string>} 正文（已归一化末尾换行，其余原样）
     *  @throws  {Error} 资产不可读（非 2xx / 网络异常 / 正文为空）——调用方必须据此报错并可重试。 */
    async function loadGuiPromptAsset(base) {
      const lang = guiPromptAssetLang();
      const primary = `${base}.${lang}.md`;
      const fallback = `${base}.${lang === "en" ? "zh" : "en"}.md`;
      for (const name of [primary, fallback]) {
        if (guiPromptAssetCache.has(name)) {
          const hit = guiPromptAssetCache.get(name);
          if (hit) return hit;
          continue; // 该语言明确为空 ⇒ 试回落语言
        }
        let text = "";
        try {
          const res = await fetch(GUI_PROMPT_ASSET_URL + name, { headers: { accept: "text/markdown" } });
          if (res.ok) text = normalizeGuiPromptAsset(await res.text());
        } catch {
          text = "";
        }
        if (text) {
          guiPromptAssetCache.set(name, text);
          return text;
        }
        // 失败/空：**不缓存失败**（允许重试），继续尝试回落语言。
      }
      throw new Error(`dsh-graph GUI prompt asset unreadable: ${primary}`);
    }

    /** 纯函数：**一次扫描**的占位符插值（非递归、无 eval）。
     *
     *  - 只替换 `{key}` 形态；`vars[key]` 缺失则**原样保留占位符**（暴露而非静默清空）；
     *  - 替换值一律 `String(v)` **原文注入** —— 用户输入（反馈内容、回退理由、补充指导、标题等）
     *    中的 `{...}` **不再被二次替换**（非递归：单遍扫描，替换文本不参与后续匹配）；
     *  - 不做 HTML/正则转义、不 eval、不 new Function：返回值只是字符串，交给 session.prompt。 */
    function interpolateGuiPrompt(template, vars) {
      return String(template).replace(/\{\{?([A-Za-z0-9_]+)\}?\}/g, (whole, key) => {
        const v = vars ? vars[key] : undefined;
        if (v === undefined || v === null) throw new Error(`GUI prompt template missing required variable: ${key}`);
        return String(v);
      });
    }

    /** 读取模板 + 插值（调用方主入口）。失败**抛错**，绝不返回空串。 */
    async function renderGuiPrompt(base, vars) {
      const template = await loadGuiPromptAsset(base);
      return interpolateGuiPrompt(template, vars);
    }

    // ===== g-107 会话内嵌实时：复用 DSH 客户端会话机制，不自建数据通道 =====    // Contract marker: 看板数据自动刷新

    // ===== g-697：Activity / Progress / Health 三概念观测的只读渲染 =====
    // 数据真源是 core/ops.attemptObservation()（随看板 / goalDetail / 关照状态下发）；
    // 客户端不重新推导，只把三个维度分别显示（不合成综合结论）。
    function observationKindLabel(dimension, kind) {
      const key = `observation.${dimension}.${kind}`;
      const label = dgT(key);
      return label === key ? String(kind ?? "") : label;
    }

    function observationInlineText(o) {
      if (!o || typeof o !== "object") return "";
      return [
        `${dgT("observation.activity")}：${observationKindLabel("activity", o.activity?.kind)}`,
        `${dgT("observation.progress")}：${observationKindLabel("progress", o.progress?.kind)}`,
        `${dgT("observation.health")}：${observationKindLabel("health", o.health?.kind)}`,
      ].join(" ｜ ");
    }

    function observationEvidenceText(evidence) {
      if (!Array.isArray(evidence)) return "";
      return evidence
        .filter((e) => e && typeof e.source === "string")
        .slice(0, 2)
        .map((e) => `${e.source}${e.at ? "@" + e.at : ""}`)
        .join("；");
    }

    function ObservationLine(props) {
      const text = observationInlineText(props?.observation);
      if (!text) return null;
      return h("div", {
        className: "dg-observation-line",
        style: { ...S.meta, fontSize: 11, marginTop: 2 },
      }, text);
    }

    function ObservationPanel(props) {
      const o = props?.observation;
      if (!o || typeof o !== "object") return null;
      const row = (dimension, titleKey) => {
        const d = o[dimension] ?? {};
        const label = observationKindLabel(dimension, d.kind);
        const evidence = observationEvidenceText(d.evidence);
        return h("div", { key: dimension, style: { ...S.meta, fontSize: 12, marginTop: 2 } },
          h("span", { style: { fontWeight: 600 } }, `${dgT(titleKey)}：`),
          h("span", null, `${label}${d.summary ? " — " + d.summary : ""}`),
          evidence
            ? h("span", { style: { opacity: 0.7 } }, `（${dgT("observation.source")}：${evidence}）`)
            : null);
      };
      return h("div", {
        className: "dg-observation-panel",
        style: { marginTop: 6, padding: "4px 8px", border: "1px solid rgba(128,128,128,.3)", borderRadius: 5 },
      },
        h("div", { style: { fontSize: 12, fontWeight: 700 } }, dgT("observation.title")),
        row("activity", "observation.activity"),
        row("progress", "observation.progress"),
        row("health", "observation.health"));
    }

    // ===== g-751（G-14）：宿主执行事实的只读渲染（与工作流 status 分开显示）=====
    // 数据真源是 core/domain/host-execution.ts（随 BoardGoal.host_execution / attempt 下发）；
    // 客户端只显示，不重新判定；needs_check 只是「待核对」提示，不冒充 blocked。
    function hostExecutionLabel(execution) {
      const key = `execution.${execution?.state}`;
      const label = dgT(key);
      return label === key ? String(execution?.state ?? "") : label;
    }

    function hostExecutionText(execution) {
      if (!execution || typeof execution !== "object") return "";
      const label = hostExecutionLabel(execution);
      const check = execution.needs_check === true ? `（${dgT("execution.needsCheck")}）` : "";
      return `${dgT("execution.title")}：${label}${check}${execution.summary ? " — " + execution.summary : ""}`;
    }

    function HostExecutionLine(props) {
      const text = hostExecutionText(props?.execution);
      if (!text) return null;
      return h("div", {
        className: "dg-execution-line",
        style: { ...S.meta, fontSize: 11, marginTop: 2 },
      }, text);
    }

    function HostExecutionPanel(props) {
      const e = props?.execution;
      if (!e || typeof e !== "object") return null;
      const evidence = observationEvidenceText(e.evidence);
      return h("div", {
        className: "dg-execution-panel",
        style: { ...S.meta, fontSize: 12, marginTop: 4 },
      },
        h("span", { style: { fontWeight: 600 } }, `${dgT("execution.title")}：`),
        h("span", null, `${hostExecutionLabel(e)}${e.needs_check === true ? `（${dgT("execution.needsCheck")}）` : ""}${e.summary ? " — " + e.summary : ""}`),
        evidence
          ? h("span", { style: { opacity: 0.7 } }, `（${dgT("observation.source")}：${evidence}）`)
          : null);
    }

    // ===== g-650：关照弹窗的**唯一**一句能力提示（客户端镜像）=====
    // 判据 8（负责人裁定）：能力自检明细不进产品弹窗，改由设置页诊断区 + 帮助文档承载。
    // 弹窗内只保留「真正影响本次判断」的一条：进展证据不可读 ⇒ 本次巡检结论必然是 unknown，
    // 用户看到结论前必须先知道原因。
    //
    // 与核心层 `core/care.ts` 的 `carePanelCapabilityHint` **判据同源**（同一条件、同一闭集），
    // 客户端是纯 JS 拼接、无法 import 核心 TS，故镜像一份；由 `g650-care-capabilities.test.ts`
    // 断言两侧对同一组输入给出**相同**结论，防止两套实现漂移。
    function carePanelCapabilityHint(caps) {
      return caps && caps.available && caps.available.progress_read === true
        ? null
        : "progress_evidence_unreadable";
    }
