    // ===== g-735：标题栏与「使用说明」页签共用的 version 触发器 + About 浮层 =====
    // 唯一构造点：
    //   · 看板标题栏：h(VersionAbout, { variant: "header", onToggle: …, open: … })
    //   · 使用说明页签：h(VersionAbout, { variant: "help", onToggle: … })
    // 触发器不再直接跳 GitHub，而是切换 About 浮层（感谢语 + 仓库地址 + Star + 提 Issue）。
    // 浮层为受控/非受控一体的**同构**实现：
    //   · props.mount：可选挂载点（HelpUsageTab 把开合状态交给 HelpModal 持有；
    //     浮层本体经 dgOverlay 挂到 document.body ⇒ 用 ReactDOM.createPortal 投到该挂载点，
    //     仍跳出 `overflow:auto` 的说明正文滚动容器；标题栏不传 mount，直接 portal 到 body）；
    //   · 受控（props.open 为布尔）：按 props 渲染，切换只回调 props.onToggle；
    //   · 非受控：组件内部持有唯一开关状态（同一时刻至多一个浮层）。
    // 关闭交互：Esc、点击浮层外（含点击浮层外另一个触发器 ⇒ 其 onClick 打开自己的同时，
    // 全局 mousedown 关闭前一个 ⇒ 同一时刻至多一个）、再次点击触发器（切关）。
    // 浮层 `position: fixed` + 触发器矩形定位 + 视口边界翻转（上方空间不足则翻到下方、
    // 左右按视口钳位）。不使用原生 title。
    const ABOUT_REPO_URL = "https://github.com/miuzel/dsh-graph";
    const ABOUT_ISSUE_URL = "https://github.com/miuzel/dsh-graph/issues/new";
    const ABOUT_POPOVER_ID = "dg-about-popover";
    const ABOUT_POPOVER_WIDTH = 300;
    const ABOUT_EDGE = 8;

    /** g-735：About 浮层定位（纯函数）：触发器矩形 → position: fixed 的 left/top（或 bottom）。
     *  上方空间足够（触发器顶边距 ≥ 浮层可用高度 + 间距）⇒ 放上方；否则翻到下方；
     *  左右按视口宽度钳位，保证浮层完整落在视口内。 */
    function aboutPopoverPlacement(rect, vw, vh) {
      const width = Math.min(ABOUT_POPOVER_WIDTH, Math.max(0, vw - ABOUT_EDGE * 2));
      const left = Math.max(ABOUT_EDGE, Math.min(rect.left, vw - ABOUT_EDGE - width));
      const roomAbove = rect.top - ABOUT_EDGE;
      const roomBelow = vh - rect.bottom - ABOUT_EDGE;
      const above = roomAbove >= 200 || roomAbove >= roomBelow;
      if (above) return { left, width, top: undefined, bottom: Math.max(0, vh - rect.top + 6), placement: "above" };
      return { left, width, top: Math.max(0, rect.bottom + 6), bottom: undefined, placement: "below" };
    }

    /** g-735：About 浮层内容（受控开关）。卸载/关闭即摘除全局监听。 */
    function AboutPopover(props) {
      useLocaleRevision();
      const { open, onClose, anchorEl, mount } = props;
      const placement = open && anchorEl && typeof anchorEl.getBoundingClientRect === "function"
        ? aboutPopoverPlacement(anchorEl.getBoundingClientRect(),
          (typeof window !== "undefined" && window.innerWidth) || 0,
          (typeof window !== "undefined" && window.innerHeight) || 0)
        : null;
      React.useEffect(() => {
        if (!open) return undefined;
        const onKey = (e) => { if (e && e.key === "Escape" && onClose) onClose(); };
        const onDown = (e) => {
          const t = e && e.target;
          // 触发器 / 浮层内部的点击由组件自身处理（浮层内点链接、触发器切关都不走「点外关闭」）。
          // 浮层经 portal 挂在弹窗根/body 下，不一定在 `.dg-about-root` 内 ⇒ 浮层本身（#dg-about-popover）也算内部。
          if (t && typeof t.closest === "function" && t.closest(".dg-about-root, #" + ABOUT_POPOVER_ID)) return;
          if (onClose) onClose();
        };
        if (typeof document !== "undefined" && document.addEventListener) {
          document.addEventListener("keydown", onKey);
          document.addEventListener("mousedown", onDown);
        }
        return () => {
          if (typeof document !== "undefined" && document.removeEventListener) {
            document.removeEventListener("keydown", onKey);
            document.removeEventListener("mousedown", onDown);
          }
        };
      }, [open, onClose]);
      if (!open) return null;
      const linkStyle = { color: "var(--dsw-alias-state-business-primary, #8ab4ff)", textDecoration: "underline", fontSize: 13 };
      const rowStyle = { display: "flex", alignItems: "center", gap: 8, justifyContent: "space-between", marginTop: 8, fontSize: 13 };
      const node = h("div", {
        className: "dg-about-popover",
        role: "tooltip",
        id: ABOUT_POPOVER_ID,
        style: {
          position: "fixed", zIndex: 100002,
          left: placement ? placement.left : ABOUT_EDGE,
          ...(placement && placement.top !== undefined ? { top: placement.top } : { top: 0 }),
          ...(placement && placement.bottom !== undefined ? { bottom: placement.bottom } : {}),
          width: placement ? placement.width : ABOUT_POPOVER_WIDTH,
          maxWidth: "calc(100vw - 16px)",
          boxSizing: "border-box",
          background: "var(--dsw-alias-bg-layer-3, #2a2b31)", color: "var(--dsw-alias-label-primary, #e6e6e6)",
          border: "1px solid rgba(128,128,128,.45)", borderRadius: 8, padding: "10px 12px",
          boxShadow: "0 6px 22px rgba(0,0,0,.5)",
        },
      },
        h("div", { className: "dg-about-title", style: { fontWeight: 700, fontSize: 13.5, marginBottom: 6 } },
          dgT("about.title", { version: PLUGIN_VERSION })),
        h("div", { className: "dg-about-thanks", style: { fontSize: 12.5, lineHeight: 1.6, opacity: 0.92 } },
          dgT("about.thanks")),
        h("div", { style: rowStyle },
          h("span", null, dgT("about.repoLabel")),
          h("a", {
            className: "dg-about-repo",
            href: ABOUT_REPO_URL, target: "_blank", rel: "noreferrer",
            style: { ...linkStyle, wordBreak: "break-all" },
          }, dgT("about.repoUrl"))),
        h("div", { style: { display: "flex", alignItems: "center", gap: 8, marginTop: 10, flexWrap: "wrap" } },
          h("a", {
            className: "dg-about-star dg-btn",
            href: ABOUT_REPO_URL, target: "_blank", rel: "noreferrer",
            style: { ...linkStyle, textDecoration: "none", padding: "3px 10px", fontSize: 12,
              border: "1px solid rgba(128,128,128,.45)", borderRadius: 5, whiteSpace: "nowrap" },
          }, dgT("about.star")),
          h("a", {
            className: "dg-about-issue dg-btn",
            href: ABOUT_ISSUE_URL, target: "_blank", rel: "noreferrer",
            style: { ...linkStyle, textDecoration: "none", padding: "3px 10px", fontSize: 12,
              border: "1px solid rgba(128,128,128,.45)", borderRadius: 5, whiteSpace: "nowrap" },
          }, dgT("about.issue"))));
      if (mount && typeof ReactDOM.createPortal === "function") return ReactDOM.createPortal(node, mount);
      // 未指定挂载点时同样 portal 到 document.body（逃出看板根的层叠上下文与滚动容器）。
      if (typeof document !== "undefined" && document.body && typeof ReactDOM.createPortal === "function") {
        return ReactDOM.createPortal(node, document.body);
      }
      return node;
    }

    /** g-735：version 触发器（标题栏与使用说明页签共用）。
     *  props: { variant: "header" | "help", open?: boolean, onToggle?(nextOpen, triggerEl), mount?: Element|null, style?: object }。 */
    function VersionAbout(props) {
      useLocaleRevision();
      const { variant, mount, style } = props;
      const controlled = typeof props.open === "boolean";
      const [selfOpen, setSelfOpen] = React.useState(false);
      const open = controlled ? props.open : selfOpen;
      const [anchorEl, setAnchorEl] = React.useState(null);
      const triggerRef = React.useRef(null);
      const label = dgT("about.triggerLabel", { version: PLUGIN_VERSION });
      const isHeader = variant !== "help";
      const toggle = (e) => {
        if (e && e.stopPropagation) e.stopPropagation();
        const el = triggerRef.current || (e && e.currentTarget) || null;
        const next = !open;
        setAnchorEl(el);
        if (!controlled) setSelfOpen(next);
        if (typeof props.onToggle === "function") props.onToggle(next, el);
      };
      const close = React.useCallback(() => {
        if (!controlled) setSelfOpen(false);
        if (typeof props.onToggle === "function") props.onToggle(false, null);
      }, [controlled, props.onToggle]);
      const triggerStyle = isHeader
        ? { ...S.meta, color: "var(--dsw-alias-state-business-primary, #8ab4ff)", cursor: "pointer",
            textDecoration: "underline", whiteSpace: "nowrap", flexShrink: 0,
            overflow: "hidden", textOverflow: "ellipsis", maxWidth: "100%", ...style }
        : { ...S.meta, cursor: "pointer", color: "var(--dsw-alias-state-business-primary, #8ab4ff)",
            textDecoration: "underline", whiteSpace: "nowrap", display: "inline-block",
            maxWidth: "100%", overflow: "hidden", verticalAlign: "bottom", ...style };
      return h("span", { className: "dg-about-root dg-about-root-" + (isHeader ? "header" : "help") },
        h("button", {
          type: "button",
          ref: triggerRef,
          className: "dg-about-trigger",
          "aria-haspopup": "true",
          "aria-expanded": open ? "true" : "false",
          "aria-controls": open ? ABOUT_POPOVER_ID : undefined,
          "aria-label": dgT("about.title", { version: PLUGIN_VERSION }),
          style: { ...triggerStyle, background: "transparent", border: "none", padding: 0, font: "inherit",
            textAlign: "left", display: "inline-block" },
          onClick: toggle,
        }, label),
        h(AboutPopover, { open, onClose: close, anchorEl, mount }));
    }
