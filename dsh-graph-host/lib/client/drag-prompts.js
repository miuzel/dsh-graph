    function BackwardReasonPrompt(props) {
      const { goalId, toStatus, hasChild, childId, parentId, onConfirm, onCancel } = props;
      const [reason, setReason] = React.useState("");
      const [sending, setSending] = React.useState(false);
      const [sent, setSent] = React.useState(false);
      const [note, setNote] = React.useState(null);
      // 如果有子代理，通过 session.prompt 发送理由
      const { session } = useBoundSession(parentId, childId);
      // g-181：overlay backdrop 误关保护（内容起点后释放到 backdrop 的合成 click 吞掉）
      const backdropGuard = useBackdropClose(onCancel);
      const sendReason = async () => {
        if (!reason.trim()) { onConfirm(""); return; }
        if (hasChild && session?.prompt) {
          setSending(true);
          setNote(null);
          let delivered = false;
          try {
            // g-496：模板正文取自宿主只读资产（**先取模板再投递**）。读取失败**不得**静默发送空串，
            // 也不得丢失用户已输入的理由 —— 直接落到下方既有「未确认送达」分支（复制兜底 + 可重试提示）。
            const text = await renderGuiPrompt("gui-backward-reason", { goalId, reason: reason.trim() });
            const res = await session.prompt([{ type: "text", text }], "queue");
            // g-397：消费回执，直接沿用 g-386 在 session-hooks.js 建立的**同一裁决口径**（那里的 accepted）：
            // 只认正向回执 ok === true 才算已送达；ok:false（delivery-unavailable / 激活上限等**非抛错**失败）
            // 与空回执（undefined / null / 非对象 / 无 ok 字段，老宿主未返回）一律按「未确认」处理。
            // 此处不得另立第二套判据（例如把空回执当成功、或改读 res.value.accepted）。
            delivered = res?.ok === true;
          } catch {
            delivered = false;
          }
          if (delivered) {
            setSent(true);
            setTimeout(() => onConfirm(reason.trim()), 800);
          } else {
            // 未确认送达：绝不置 sent（按钮不得显示「已发送」，杜绝虚报）。
            // 用户已输入的理由不得丢失：先尝试复制到剪贴板兜底（复用 copyText），并把可操作提示
            // 同时留在弹窗内与 toast 上；回退本身照常提交——理由仍随 transition 事件留档，
            // 不因「通知未确认」吞掉用户拖放所表达的意图（与修复前抛错分支的语义一致，只是补上可见提示）。
            const copied = await copyText(reason.trim());
            const hint = dgT(copied ? "backward.reasonUnconfirmedCopied" : "backward.reasonUnconfirmedManual");
            showToast(hint);
            setNote(hint);
            setTimeout(() => onConfirm(reason.trim()), 1500);
          }
          setSending(false);
        } else {
          onConfirm(reason.trim());
        }
      };
      return dgOverlay({ style: S.overlay, ...backdropGuard },
        h("div", { style: { ...S.modal, maxWidth: 480 }, onClick: (e) => e.stopPropagation() },
          h("span", { className: "dg-close", style: S.close, onClick: onCancel }, "✕"),
          h("div", { style: { fontWeight: 700, fontSize: 14, marginBottom: 8 } },
            dgT("backward.title", { status: STATUS_LABEL[toStatus] ?? toStatus })),
          h("div", { style: { ...S.meta, marginBottom: 8 } },
            dgT("backward.desc", { goalId, status: STATUS_LABEL[toStatus] ?? toStatus }),
            h("br"),
            hasChild
              ? dgT("backward.withChild")
              : dgT("backward.withoutChild")),
          h("textarea", {
            style: { ...S.promptInput, width: "100%", minHeight: 80, resize: "vertical", marginTop: 4 },
            value: reason,
            placeholder: dgT("backward.reasonPlaceholder"),
            onChange: (e) => setReason(e.target.value),
          }),
          h("div", { style: { display: "flex", gap: 8, marginTop: 8 } },
            h("button", {
              style: { ...S.btnPrimary, padding: "4px 14px", fontSize: 13 }, className: "dg-btn-primary",
              disabled: sending, onClick: sendReason,
            }, sending ? dgT("common.sending") : (sent ? dgT("common.sent") : dgT("backward.confirmBtn"))),
            h("button", {
              style: { ...S.btn, padding: "4px 12px", fontSize: 12 }, className: "dg-btn",
              onClick: onCancel,
            }, dgT("common.cancel"))),
          note ? h("div", { style: { ...S.meta, marginTop: 6, color: "var(--dsw-alias-state-warn-label, #e0a53a)" } }, note) : null,
        ),
      );
    }

    // g-77647351：进执行列确认弹窗
    // 无子代理 → force transition + start-execution 派新子代理
    // 有子代理 → force transition + 通过 session.prompt 给旧子代理排队重新执行（不派新）
    function StandaloneTransitionPrompt(props) {
      const [note, setNote] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const standaloneGuard = useBackdropClose(props.onCancel);
      const move = async () => {
        setBusy(true);
        try {
          const r = await fetch(graphUrl("/api/dsh-graph/transition"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ goal: props.goalId, to: "in_progress", force: true }) });
          const result = await r.json();
          if (!r.ok || !result.ok) throw new Error(result.error || dgT("drag.unknownError"));
          props.onConfirm?.();
        } catch (e) { setNote(String(e.message ?? e)); }
        setBusy(false);
      };
      return dgOverlay({ style: S.overlay, ...standaloneGuard }, h("div", { style: S.modal, onClick: (e) => e.stopPropagation() },
        h("p", null, dgT("standalone.execution")),
        h("button", { style: S.btn, onClick: props.onCancel, disabled: busy }, dgT("common.cancel")),
        h("button", { style: S.btnPrimary, onClick: move, disabled: busy }, dgT("standalone.transition")),
        note ? h("p", { role: "alert" }, note) : null));
    }
    function InProgressPrompt(props) {
      if (isStandalone()) return h(StandaloneTransitionPrompt, props);
      const { goalId, goalData, supervisorSession, onConfirm, onCancel } = props;
      const [loading, setLoading] = React.useState(false);
      const [note, setNote] = React.useState(null);
      const hasChild = !!(goalData?.attempt_child_id);
      const hasCriteria = !!(goalData?.criteria_count);
      const oldChildId = goalData?.attempt_child_id ?? null;
      const oldParentId = goalData?.attempt_parent_session_id ?? null;
      const [isolateWorktree, setIsolateWorktree] = React.useState(() => defaultWorktreeForGoalType(goalData?.type));
      const [worktreeHint, setWorktreeHint] = React.useState(null);

      // g-289：弹窗挂载时异步探测集成工作区干净度。
      // - 可靠确认脏 → 默认勾选隔离并显示「已默认隔离」原因（复选框浮动的可见理由）；
      // - 探测不可靠 → 不强行改写复选框，仅给出「按类型默认」的信息性提示（不静默伪称干净）。
      React.useEffect(() => {
        let alive = true;
        if (!hasChild) {
          fetch(graphUrl("/api/dsh-graph/spawn-options"))
            .then((r) => r.json())
            .then((d) => {
              if (!alive) return;
              const st = d?.workspaceState;
              if (!st) return;
              if (st.clean === false) {
                setIsolateWorktree(true);
                setWorktreeHint(dgT("exec.isolateWorktreeReasonDirty"));
              } else if (st.clean === null) {
                setWorktreeHint(dgT("exec.isolateWorktreeUnknown"));
              }
            })
            .catch(() => {});
        }
        return () => { alive = false; };
      }, [goalData?.type, hasChild]);

      // 有子代理时用 session.prompt 排队重新执行，无子代理时派新
      const { session: oldSession } = useBoundSession(oldParentId, oldChildId);

      // g-181：overlay backdrop 误关保护（内容起点后释放到 backdrop 的合成 click 吞掉）
      const backdropGuard = useBackdropClose(onCancel);

      const startExec = async () => {
        if (!supervisorSession) {
          setNote(dgT("inProgress.supervisorNotConfigured"));
          return;
        }
        setLoading(true);
        try {
          // g-496：**先取模板、再迁移状态**。重新执行模板正文现在来自宿主只读资产；若先做 force
          // transition 再取模板，取模板失败时目标已被拖进 in_progress 却发不出「重新执行」指令
          // ⇒ 状态与指令不一致（用户看到「已迁移」但子代理从未收到重跑请求）。
          // 因此把读取提到**任何**状态变更之前：读不到就**不迁移**，明确报错并可重试（零副作用）。
          // 仅「有子代理」这条分支需要该模板；无子代理分支不预读（不为其引入无谓失败面）。
          let reExecText = "";
          if (hasChild && oldSession?.prompt) {
            try {
              reExecText = await renderGuiPrompt("gui-reexecute", { goalId });
            } catch (e) {
              console.warn("[dsh-graph-host] re-execute: prompt asset load failed:", e);
              setNote(dgT("gui.promptAssetLoadFail"));
              setLoading(false);
              return;
            }
          }
          // Step 1: force transition 到 in_progress（人工拖动视为授权）
          setNote(dgT("inProgress.migrating"));
          const tr = await fetch(graphUrl("/api/dsh-graph/transition"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ goal: goalId, to: "in_progress", force: true }),
          });
          const trData = await tr.json();
          if (!trData.ok) {
            setNote(dgT("exec.stateTransitionFail") + (trData.error || dgT("drag.unknownError")));
            setLoading(false);
            return;
          }

          if (hasChild && oldSession?.prompt) {
            // 有子代理 → 排队发"重新执行"消息，不派新子代理
            setNote(dgT("inProgress.dispatchingReExec"));
            try {
              const res = await oldSession.prompt([{ type: "text", text: reExecText }], "queue");
              if (res?.ok) {
                setNote(dgT("inProgress.reExecSent"));
                showToast(dgT("inProgress.reExecSent"));
              } else {
                setNote(dgT("inProgress.reExecFail") + (res?.error?.message ?? dgT("drag.unknownError")));
              }
            } catch (e) {
              setNote(dgT("inProgress.reExecFail") + String(e?.message ?? e));
            }
            setTimeout(() => { onConfirm(); }, 1500);
          } else {
            // 无子代理 → 派发新执行子代理
            // g-682：这里与上方 Step 1 的 force transition 是同一次人工点击的两半，
            // 必须带同一个 force —— 否则 Step 1 用 force 放行了判据门禁，Step 2 又在
            // 无 force 下重新过门禁并报「必须记录 rules_snapshot」（负责人实测的报错）。
            // 四条进入执行中路径的口径见 kanban.js commitCrossColumnDrag 上方表格。
            setNote(dgT("inProgress.dispatching"));
            const r = await fetch(graphUrl("/api/dsh-graph/start-execution"), {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ goal: goalId, worktree: isolateWorktree, force: true }),
            });
            const data = await r.json();
            if (data.ok) {
              if (data.child_id) {
                setNote(dgT("exec.childDispatched") + data.child_id);
                showToast(dgT("exec.childDispatched"));
              } else if (data.child_error) {
                setNote(dgT("exec.childFailed") + data.child_error);
              } else {
                setNote(dgT("exec.childNotStarted"));
              }
              setTimeout(() => { onConfirm(); }, 1200);
            } else {
              setNote(dgT("exec.executeFail") + (data.error || dgT("drag.unknownError")));
            }
          }
        } catch (e) {
          setNote(dgT("drag.requestFail") + String(e?.message ?? e));
        }
        setLoading(false);
      };

      return dgOverlay({ style: S.overlay, ...backdropGuard },
        h("div", { style: { ...S.modal, maxWidth: 480 }, onClick: (e) => e.stopPropagation() },
          h("span", { className: "dg-close", style: S.close, onClick: onCancel }, "✕"),
          h("div", { style: { fontWeight: 700, fontSize: 14, marginBottom: 8 } },
            dgT("inProgress.title", { title: goalData?.title ?? goalId })),
          h("div", { style: { ...S.meta, marginBottom: 8 } },
            hasChild
              ? dgT("inProgress.hasChild")
              : dgT("inProgress.noChild")),
          // 有子代理时：提供链接让用户自己打开会话管理
          hasChild && oldChildId
            ? h("div", { style: { display: "flex", alignItems: "center", gap: 6, marginBottom: 8 } },
                h("span", { style: { fontSize: 12 } }, dgT("inProgress.subagent")),
                h("button", {
                  style: { ...S.btn, fontSize: 12, padding: "2px 8px" }, className: "dg-btn",
                  onClick: (e) => {
                    e.stopPropagation();
                    if (oldParentId) openChildSession(oldParentId, oldChildId);
                  },
                }, oldChildId.slice(0, 8) + "… ↗"))
            : null,
          !hasCriteria
            ? h("div", { style: { ...S.meta, color: "var(--dsw-alias-state-warn-label, #e0a53a)", marginBottom: 4 } },
                dgT("inProgress.noCriteria"))
            : null,
          // g-283：在工作树中隔离执行复选框（无活跃子代理准备派发新执行时展示）
          !hasChild
            ? h("label", {
                style: { display: "flex", alignItems: "center", gap: 6, fontSize: 12, marginTop: 4, marginBottom: 8, cursor: "pointer", userSelect: "none" },
                title: worktreeHint || undefined,
              },
                h("input", {
                  type: "checkbox",
                  checked: isolateWorktree,
                  onChange: (e) => setIsolateWorktree(e.target.checked),
                  style: { cursor: "pointer" },
                }),
                h("span", null, dgT("exec.isolateWorktree")),
                worktreeHint ? h("span", { style: { color: "var(--dsw-alias-state-warn-label, #e0a53a)", fontSize: 11 } }, worktreeHint) : null,
              )
            : null,
          h("div", { style: { display: "flex", gap: 8, marginTop: 4 } },
            h("button", {
              style: { ...S.btnPrimary, padding: "4px 14px", fontSize: 13 }, className: "dg-btn-primary",
              disabled: loading, onClick: startExec,
            }, loading ? dgT("common.processing") : (hasChild ? dgT("inProgress.reExecute") : dgT("inProgress.confirmExec"))),
            h("button", {
              style: { ...S.btn, padding: "4px 12px", fontSize: 12 }, className: "dg-btn",
              onClick: onCancel,
            }, dgT("common.cancel"))),
          note ? h("div", { style: { ...S.meta, marginTop: 6 } }, note) : null,
        ),
      );
    }

    // g-77647351：交付确认弹窗——告知主管需做代码合并等交付工作，提供跳转主管会话按钮
    function DeliverPrompt(props) {
      const { goalId, goalTitle, supervisorSession, onConfirm, onCancel } = props;
      // g-181：overlay backdrop 误关保护（内容起点后释放到 backdrop 的合成 click 吞掉）
      const backdropGuard = useBackdropClose(onCancel);
      // g-496：模板正文取自宿主只读资产（**先取模板再复制/跳转**）。读取失败**不得**静默、也不得
      // 阻断交付本身（本按钮只是「预复制通知 + 跳转主管会话」的便利路径，交付由 onConfirm 决定）
      // ⇒ 失败时明确提示「未复制」，仍照常跳转会话，让用户可手动说明。
      const jumpToSupervisor = async () => {
        try {
          let copied = false;
          try {
            const promptText = await renderGuiPrompt("gui-deliver-notice", {
              goalId, title: goalTitle ?? goalId,
            });
            copied = await copyText(promptText);
          } catch (e) {
            console.warn("[dsh-graph-host] deliver notice: prompt asset load failed:", e);
            copied = false;
          }
          const rt = sessionsRt ?? appCtx?.get?.("sessions");
          if (rt && supervisorSession) {
            // 会话导航统一走 openSessionTarget（uiWorkspace.openSession）
            openSessionTarget(supervisorSession);
            activateChatTab();
          }
          // 复制失败也必须给出可见结论（不再静默成功路径）。
          showToast(dgT(copied ? "exec.precopied" : "gui.promptAssetLoadFail"));
        } catch { /* 静默 */ }
      };
      return dgOverlay({ style: S.overlay, ...backdropGuard },
        h("div", { style: { ...S.modal, maxWidth: 520 }, onClick: (e) => e.stopPropagation() },
          h("span", { className: "dg-close", style: S.close, onClick: onCancel }, "✕"),
          h("div", { style: { fontWeight: 700, fontSize: 14, marginBottom: 8 } },
            dgT("deliver.title", { title: goalTitle ?? goalId })),
          h("div", { style: { ...S.meta, marginBottom: 8, lineHeight: 1.8 } },
            dgT("deliver.checklist"), h("br"),
            dgT("deliver.item1"), h("br"),
            dgT("deliver.item2"), h("br"),
            dgT("deliver.item3"), h("br"),
            h("br"),
            h("span", { style: { color: "var(--dsw-alias-state-warn-label, #e0a53a)" } },
              dgT("deliver.warn"))),
          h("div", { style: { display: "flex", gap: 8, marginTop: 4, flexWrap: "wrap" } },
            supervisorSession
              ? h("button", {
                  style: { ...S.btn, padding: "4px 14px", fontSize: 13 }, className: "dg-btn",
                  onClick: jumpToSupervisor,
                }, dgT("deliver.notifySupervisor"))
              : null,
            h("button", {
              style: { ...S.btnAccept, padding: "4px 14px", fontSize: 13 }, className: "dg-btn-accept",
              onClick: () => onConfirm(),
            }, dgT("deliver.confirmDeliver")),
            h("button", {
              style: { ...S.btn, padding: "4px 12px", fontSize: 12 }, className: "dg-btn",
              onClick: onCancel,
            }, dgT("common.cancel"))),
        ),
      );
    }


    // g-105：记忆管理面板组件（手工增删改查常驻记忆与按需记忆，支持开关禁用工具）
    function MemoryManagementModal(props) {
      const [entries, setEntries] = React.useState([]);
      const [toolsEnabled, setToolsEnabled] = React.useState(true);
      const [loading, setLoading] = React.useState(true);
      const [note, setNote] = React.useState(null);
      const [tab, setTab] = React.useState("standing"); // "standing" | "on_demand"
      const [searchQuery, setSearchQuery] = React.useState("");
      const [page, setPage] = React.useState(1);
      const [totalCount, setTotalCount] = React.useState(0);
      const [totalPages, setTotalPages] = React.useState(1);
      const [showAdd, setShowAdd] = React.useState(false);
      const [newText, setNewText] = React.useState("");
      const [newScope, setNewScope] = React.useState("standing");
      const [saving, setSaving] = React.useState(false);
      const memoryGuard = useBackdropClose(props.onClose);

      const load = React.useCallback(() => {
        setLoading(true);
        const params = {
          scope: tab,
          page: String(page),
          page_size: "15",
          query: searchQuery.trim(),
        };
        fetch(graphUrl("/api/dsh-graph/memory/list", params, props.workspace))
          .then((r) => r.json())
          .then((d) => {
            setLoading(false);
            if (d.ok) {
              setEntries(Array.isArray(d.memory) ? d.memory : []);
              setTotalCount(d.total ?? 0);
              setTotalPages(d.total_pages ?? 1);
              setToolsEnabled(d.tools_enabled !== false);
            } else {
              setNote(dgT("memory.loadFail") + (d.error || dgT("drag.unknownError")));
            }
          })
          .catch((e) => {
            setLoading(false);
            setNote(dgT("memory.networkError") + String(e?.message ?? e));
          });
      }, [props.workspace, tab, page, searchQuery]);

      React.useEffect(() => { load(); }, [load]);

      const toggleTools = async () => {
        const next = !toolsEnabled;
        try {
          const r = await fetch(graphUrl("/api/dsh-graph/memory/toggle-tools", {}, props.workspace), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ enabled: next }),
          });
          const d = await r.json();
          if (d.ok) {
            setToolsEnabled(d.tools_enabled);
            showToast(d.tools_enabled ? dgT("memory.toolsEnabledToast") : dgT("memory.toolsDisabledToast"));
          }
        } catch (e) {
          showToast(dgT("memory.toggleFail") + String(e?.message ?? e));
        }
      };

      const addMem = async () => {
        const text = newText.trim();
        if (!text) return;
        // g-339：前端拦截与服务端同阈值（memLimit ← client/constants.js 的 MEMORY_LIMITS 副本）。
        // 放宽 on_demand 到 1000 后，这里必须同时覆盖 on_demand——否则前端放行 >1000
        // 只能吃服务端报错（判据 6）。standing 仍 200，拒绝文案保持原样。
        const limit = memLimit(newScope);
        if ([...text].length > limit) {
          setNote(newScope === "standing"
            ? dgT("memory.standingCharsExceeded", { count: [...text].length })
            : dgT("memory.onDemandCharsExceeded", { count: [...text].length, limit }));
          return;
        }
        setSaving(true);
        setNote(null);
        try {
          const r = await fetch(graphUrl("/api/dsh-graph/memory/add", {}, props.workspace), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ kind: "project", scope: newScope, text, importance: 3 }),
          });
          const d = await r.json();
          setSaving(false);
          if (d.ok) {
            setNewText("");
            setShowAdd(false);
            showToast(dgT("memory.addSuccess"));
            load();
          } else {
            setNote(dgT("memory.addFail") + (d.error || dgT("drag.unknownError")));
          }
        } catch (e) {
          setSaving(false);
          setNote(dgT("drag.requestFail") + String(e?.message ?? e));
        }
      };

      const delMem = async (id) => {
        if (!confirm(dgT("memory.deleteConfirm"))) return;
        try {
          const r = await fetch(graphUrl("/api/dsh-graph/memory/delete", {}, props.workspace), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ id, reason: dgT("memory.deletedByUser") }),
          });
          const d = await r.json();
          if (d.ok) {
            showToast(dgT("memory.deleteSuccess"));
            load();
          } else {
            showToast(dgT("memory.deleteFail") + (d.error || dgT("drag.unknownError")));
          }
        } catch (e) {
          showToast(dgT("memory.deleteFail") + String(e?.message ?? e));
        }
      };

      const standingList = entries.filter((e) => (e.scope ?? "on_demand") === "standing");
      const onDemandList = entries.filter((e) => (e.scope ?? "on_demand") === "on_demand");
      const currentList = tab === "standing" ? standingList : onDemandList;

      return dgOverlay({ style: S.overlay, ...memoryGuard },
        h("div", { style: { ...S.modal, minWidth: 460, maxWidth: 640, maxHeight: "85vh", display: "flex", flexDirection: "column" }, onClick: (e) => e.stopPropagation() },
          h("span", { className: "dg-close", style: S.close, onClick: props.onClose }, "✕"),
          h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10, paddingRight: 24 } },
            h("div", { style: { fontWeight: 700, fontSize: 16, display: "flex", alignItems: "center", gap: 8 } },
              dgT("memory.title"),
              h("span", { style: { ...S.meta, fontSize: 11, fontWeight: 400 } }, "(memory.jsonl)")),
            h("label", { style: { display: "inline-flex", alignItems: "center", gap: 4, cursor: "pointer", fontSize: 12, opacity: 0.9 }, title: dgT("memory.toolsToggleTooltip") },
              h("input", { type: "checkbox", checked: toolsEnabled, onChange: toggleTools }),
              toolsEnabled ? dgT("memory.toolsEnabled") : dgT("memory.toolsDisabled"))),

          h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: "1px solid rgba(128,128,128,.2)", marginBottom: 10 } },
            h("div", { style: { display: "flex", gap: 8 } },
              h("button", {
                className: "dg-btn",
                style: { ...S.btn, borderBottom: tab === "standing" ? "2px solid #4c8dff" : "none", borderRadius: 0, fontWeight: tab === "standing" ? 700 : 400, padding: "6px 12px" },
                onClick: () => { setTab("standing"); setPage(1); setShowAdd(false); },
              }, dgT("memory.standingType")),
              h("button", {
                className: "dg-btn",
                style: { ...S.btn, borderBottom: tab === "on_demand" ? "2px solid #4c8dff" : "none", borderRadius: 0, fontWeight: tab === "on_demand" ? 700 : 400, padding: "6px 12px" },
                onClick: () => { setTab("on_demand"); setPage(1); setShowAdd(false); },
              }, dgT("memory.onDemandType"))),
            h("div", { style: { display: "flex", gap: 4, alignItems: "center" } },
              h("input", {
                value: searchQuery,
                style: { ...S.promptInput, width: 140, height: 26, fontSize: 11, padding: "2px 6px" },
                placeholder: dgT("memory.searchPlaceholder"),
                onChange: (e) => { setSearchQuery(e.target.value); setPage(1); },
              }),
              searchQuery ? h("button", { className: "dg-btn", style: { ...S.btn, fontSize: 11, padding: "1px 5px" }, onClick: () => { setSearchQuery(""); setPage(1); } }, "✕") : null)),

          h("div", { style: { ...S.meta, marginBottom: 8, fontSize: 11, lineHeight: 1.5 } },
            tab === "standing"
              ? dgT("memory.standingHint")
              : dgT("memory.onDemandHint")),

          h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 } },
            h("span", { style: { ...S.meta, fontSize: 12 } }, dgT("memory.total", { count: totalCount, page, totalPages })),
            h("button", {
              className: "dg-btn",
              style: { ...S.btnPrimary, fontSize: 12, padding: "2px 8px" },
              onClick: () => { setShowAdd(!showAdd); setNewScope(tab); setNote(null); },
            }, showAdd ? dgT("tags.collapse") : dgT("memory.addBtn"))),

          showAdd ? h("div", { style: { ...S.subCard, marginBottom: 12, padding: 10 } },
            h("div", { style: { display: "flex", alignItems: "center", gap: 8, marginBottom: 6 } },
              h("span", { style: { fontSize: 12, fontWeight: 600 } }, dgT("memory.typeLabel")),
              h("label", { style: { fontSize: 12, cursor: "pointer" } },
                h("input", { type: "radio", name: "mem_scope", checked: newScope === "standing", onChange: () => setNewScope("standing") }), " " + dgT("memory.standingLabel")),
              h("label", { style: { fontSize: 12, cursor: "pointer", marginLeft: 8 } },
                h("input", { type: "radio", name: "mem_scope", checked: newScope === "on_demand", onChange: () => setNewScope("on_demand") }), " " + dgT("memory.onDemandLabel"))),
            h("textarea", {
              value: newText,
              style: { ...S.promptInput, width: "100%", height: 60, boxSizing: "border-box", fontSize: 12, resize: "vertical" },
              placeholder: newScope === "standing" ? dgT("memory.standingPlaceholder") : dgT("memory.onDemandPlaceholder"),
              onChange: (e) => setNewText(e.target.value),
            }),
            h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 6 } },
              h("span", { style: { ...S.meta, fontSize: 11, color: [...newText].length > memLimit(newScope) ? "#e74c3c" : undefined } },
                dgT("memory.charCount", { count: [...newText].length, limit: memLimit(newScope) })),
              h("button", {
                className: "dg-btn",
                style: { ...S.btnPrimary, fontSize: 12 },
                disabled: saving || !newText.trim(),
                onClick: addMem,
              }, saving ? dgT("common.saving") : dgT("memory.saveBtn")))) : null,

          note ? h("div", { style: { ...S.meta, color: "#e74c3c", marginBottom: 8 } }, note) : null,

          h("div", { style: { flex: 1, overflowY: "auto", display: "flex", flexDirection: "column", gap: 6, minHeight: 120 } },
            loading ? h("div", { style: S.meta }, dgT("memory.loading")) : (!entries.length ? h("div", { style: { ...S.meta, textAlign: "center", padding: "20px 0" } }, dgT("memory.noEntries")) : entries.map((m) =>
              h("div", { key: m.id, style: { ...S.subCard, padding: "8px 10px", display: "flex", flexDirection: "column", gap: 4 } },
                h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center" } },
                  h("div", { style: { display: "flex", alignItems: "center", gap: 6 } },
                    h("span", { style: { fontSize: 11, fontFamily: "monospace", opacity: 0.7 } }, m.id),
                    h("span", { style: { fontSize: 10, padding: "0 4px", borderRadius: 4, background: m.scope === "standing" ? "rgba(76,175,80,.15)" : "rgba(33,150,243,.15)", color: m.scope === "standing" ? "#4caf50" : "#2196f3" } }, m.scope === "standing" ? dgT("memory.standing") : dgT("memory.onDemand")),
                    m.source_goal ? h("span", { style: { fontSize: 10, opacity: 0.6 } }, dgT("memory.from") + m.source_goal) : null,
                    // g-445：迁移来源引用（source_ref）与 source_goal 同为「来源」面，管理面须可见
                    m.source_ref ? h("span", { style: { fontSize: 10, opacity: 0.6 }, title: m.source_ref }, dgT("memory.sourceRef") + m.source_ref) : null),
                  h("button", {
                    className: "dg-btn",
                    style: { ...S.btn, fontSize: 11, padding: "1px 6px", color: "#e74c3c" },
                    title: dgT("memory.deleteConfirm"),
                    onClick: () => delMem(m.id),
                  }, dgT("common.delete"))),
                h("div", { style: { fontSize: 12, lineHeight: 1.5, wordBreak: "break-word" } }, m.text))))),
          totalPages > 1 ? h("div", { style: { display: "flex", justifyContent: "center", alignItems: "center", gap: 8, marginTop: 10, borderTop: "1px solid rgba(128,128,128,.15)", paddingTop: 8 } },
            h("button", { className: "dg-btn", style: { ...S.btn, fontSize: 11, padding: "2px 8px" }, disabled: page <= 1, onClick: () => setPage(page - 1) }, dgT("memory.prevPage")),
            h("span", { style: { ...S.meta, fontSize: 11 } }, page + " / " + totalPages),
            h("button", { className: "dg-btn", style: { ...S.btn, fontSize: 11, padding: "2px 8px" }, disabled: page >= totalPages, onClick: () => setPage(page + 1) }, dgT("memory.nextPage"))) : null,
        )
      );
    }

    function KanbanView(props) {
      useLocaleRevision();
      const [state, setState] = React.useState({ loading: true });
