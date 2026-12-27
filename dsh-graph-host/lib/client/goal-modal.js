    // g-150：handoff 组件（显示当前有效 handoff + 登记新 handoff）
    function HandoffBox(props) {
      const { goalId, handoff, attempts, onRefresh } = props;
      const [showForm, setShowForm] = React.useState(false);
      const [form, setForm] = React.useState({ source_attempts: "", failures: "", constraints: "", baseline: "", verification: "" });
      const [note, setNote] = React.useState(null);
      const [loading, setLoading] = React.useState(false);

      const doRecord = async () => {
        const src = form.source_attempts.split(",").map((s) => s.trim()).filter(Boolean);
        if (!src.length) { setNote(dgT("handoff.sourceRequired")); return; }
        if (!form.failures.trim() || !form.constraints.trim() || !form.baseline.trim() || !form.verification.trim()) {
          setNote(dgT("handoff.allRequired")); return;
        }
        setLoading(true);
        try {
          const r = await fetch(graphUrl("/api/dsh-graph/record-handoff"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ goal: goalId, ...form, source_attempts: src }),
          });
          const data = await r.json();
          if (data.ok) {
            setNote(dgT("handoff.success"));
            setShowForm(false);
            setForm({ source_attempts: "", failures: "", constraints: "", baseline: "", verification: "" });
            onRefresh?.();
          } else {
            setNote(dgT("handoff.registerFail") + (data.error || dgT("drag.unknownError")));
          }
        } catch (e) {
          setNote(dgT("drag.requestFail") + String(e?.message ?? e));
        }
        setLoading(false);
      };

      const hasHf = handoff && handoff.failures;
      const attOptions = (attempts ?? []).map((a) => a.id);

      return h("div", { style: S.modalSection },
        h("div", { style: { display: "flex", alignItems: "center", gap: 6 } },
          h("div", { style: S.modalH },
            dgT("handoff.title"),
            hasHf ? h("span", { style: { ...S.meta, fontSize: 11, marginLeft: 4, fontWeight: 400 } },
              dgT("handoff.rev", { revision: handoff.revision, sources: (handoff.source_attempts ?? []).join(", ") })) : null),
          h("button", {
            style: { ...S.btn, fontSize: 11, padding: "1px 6px" }, className: "dg-btn",
            onClick: () => { setShowForm(!showForm); setNote(null); },
          }, showForm ? dgT("common.cancel") : hasHf ? dgT("handoff.update") : dgT("handoff.register"))),
        // 显示当前 handoff
        hasHf
          ? h("div", { style: { marginTop: 6, display: "flex", flexDirection: "column", gap: 4, fontSize: 12 } },
              h("div", { style: { opacity: 0.65, fontSize: 11 } },
                dgT("handoff.confirmedBy", { by: handoff.confirmed_by, at: handoff.confirmed_at })),
              h("div", null,
                h("strong", null, dgT("handoff.failures")),
                h("div", { style: { whiteSpace: "pre-wrap", lineHeight: 1.4, marginTop: 2 } }, handoff.failures)),
              h("div", null,
                h("strong", null, dgT("handoff.constraints")),
                h("div", { style: { whiteSpace: "pre-wrap", lineHeight: 1.4, marginTop: 2 } }, handoff.constraints)),
              h("div", null,
                h("strong", null, dgT("handoff.baseline")),
                h("div", { style: { whiteSpace: "pre-wrap", lineHeight: 1.4, marginTop: 2 } }, handoff.baseline)),
              h("div", null,
                h("strong", null, dgT("handoff.verification")),
                h("div", { style: { whiteSpace: "pre-wrap", lineHeight: 1.4, marginTop: 2 } }, handoff.verification)))
          : h("div", { style: { ...S.meta, fontSize: 12, opacity: 0.6, marginTop: 4 } }, dgT("handoff.noHandoff")),
        // 登记表单
        showForm
          ? h("div", { style: { marginTop: 8, display: "flex", flexDirection: "column", gap: 6, padding: "8px 10px", borderRadius: 6, background: "rgba(128,128,128,.08)" } },
              h("div", { style: { fontSize: 11, opacity: 0.7 } }, hasHf ? dgT("handoff.updateHint") : dgT("handoff.registerHint")),
              h("div", null,
                h("label", { style: { fontSize: 11, opacity: 0.8 } }, dgT("handoff.sourceAttempts")),
                attOptions.length
                  ? h("div", { style: { display: "flex", gap: 4, flexWrap: "wrap", marginTop: 2 } },
                      ...attOptions.map((a) =>
                        h("button", {
                          key: a, style: { ...S.btn, fontSize: 11, padding: "1px 6px",
                            background: form.source_attempts.includes(a) ? "rgba(76,141,255,.25)" : undefined },
                          className: "dg-btn",
                          onClick: () => {
                            const cur = form.source_attempts.split(",").map((s) => s.trim()).filter(Boolean);
                            const next = cur.includes(a) ? cur.filter((x) => x !== a) : [...cur, a];
                            setForm({ ...form, source_attempts: next.join(", ") });
                          },
                        }, a)))
                  : null,
                h("input", {
                  style: { ...S.promptInput, fontSize: 12, marginTop: 2 }, value: form.source_attempts,
                  onChange: (e) => setForm({ ...form, source_attempts: e.target.value }),
                  placeholder: "att-001, att-002",
                })),
              ...[
                ["failures", "handoff.failures"],
                ["constraints", "handoff.constraints"],
                ["baseline", "handoff.baseline"],
                ["verification", "handoff.verification"],
              ].map(([key, tkey]) =>
                h("div", { key },
                  h("label", { style: { fontSize: 11, opacity: 0.8 } }, dgT(tkey)),
                  h("textarea", {
                    style: { ...S.promptInput, flex: "0 0 auto", minHeight: 36, maxHeight: 240, resize: "vertical", fontFamily: "inherit", fontSize: 12, marginTop: 2, width: "100%", boxSizing: "border-box" },
                    value: form[key],
                    onChange: (e) => setForm({ ...form, [key]: e.target.value }),
                    placeholder: dgT(tkey),
                  }))),
              h("button", {
                style: { ...S.btn, fontSize: 12, alignSelf: "flex-start" }, className: "dg-btn",
                disabled: loading, onClick: doRecord,
              }, dgT("handoff.registerBtn")))
          : null,
        note ? h("div", { style: { ...S.meta, marginTop: 2, fontSize: 11 } }, note) : null);
    }

    // g-150：最近指令组件（显示 + 编辑）
    function DirectiveBox(props) {
      const { goalId, directive, onRefresh } = props;
      const [editing, setEditing] = React.useState(false);
      const [text, setText] = React.useState(directive ?? "");
      const [note, setNote] = React.useState(null);
      const [loading, setLoading] = React.useState(false);

      // 同步外部 directive 变化
      React.useEffect(() => { setText(directive ?? ""); }, [directive]);

      const doSave = async () => {
        setLoading(true);
        try {
          const r = await fetch(graphUrl("/api/dsh-graph/set-directive"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ goal: goalId, directive: text }),
          });
          const data = await r.json();
          if (data.ok) {
            setNote(dgT("directive.success"));
            setEditing(false);
            onRefresh?.();
          } else {
            setNote(dgT("directive.updateFail") + (data.error || dgT("drag.unknownError")));
          }
        } catch (e) {
          setNote(dgT("drag.requestFail") + String(e?.message ?? e));
        }
        setLoading(false);
      };

      const doClear = async () => {
        setLoading(true);
        try {
          const r = await fetch(graphUrl("/api/dsh-graph/set-directive"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ goal: goalId, directive: "" }),
          });
          const data = await r.json();
          if (data.ok) {
            setNote(dgT("directive.clearSuccess"));
            setText("");
            setEditing(false);
            onRefresh?.();
          } else {
            setNote(dgT("directive.clearFail") + (data.error || dgT("drag.unknownError")));
          }
        } catch (e) {
          setNote(dgT("drag.requestFail") + String(e?.message ?? e));
        }
        setLoading(false);
      };

      const hasContent = (directive ?? "").trim().length > 0;

      return h("div", { style: S.modalSection },
        h("div", { style: S.modalH },
          dgT("directive.title"),
          h("span", { style: { ...S.meta, fontSize: 11, marginLeft: 6, fontWeight: 400 } },
            dgT("directive.hint"))),
        editing
          ? h("div", { style: { display: "flex", flexDirection: "column", gap: 6 } },
              h("textarea", {
                style: { ...S.promptInput, flex: "0 0 auto", minHeight: 60, maxHeight: 240, resize: "vertical", fontFamily: "inherit", fontSize: 12, width: "100%", boxSizing: "border-box" },
                value: text,
                onChange: (e) => setText(e.target.value),
                placeholder: dgT("directive.placeholder"),
              }),
              h("div", { style: { display: "flex", gap: 6 } },
                h("button", {
                  style: { ...S.btn, fontSize: 12 }, className: "dg-btn",
                  disabled: loading, onClick: doSave,
                }, dgT("directive.save")),
                text.trim()
                  ? h("button", {
                      style: { ...S.btn, fontSize: 12 }, className: "dg-btn",
                      disabled: loading, onClick: doClear,
                    }, dgT("directive.clear"))
                  : null,
                h("button", {
                  style: { ...S.btn, fontSize: 12 }, className: "dg-btn",
                  disabled: loading, onClick: () => { setEditing(false); setText(directive ?? ""); setNote(null); },
                }, dgT("common.cancel"))))
          : h("div", { style: { display: "flex", flexDirection: "column", gap: 4 } },
              hasContent
                ? h("div", { style: { ...S.meta, whiteSpace: "pre-wrap", fontSize: 12, lineHeight: 1.5, padding: "4px 0" } }, directive)
                : h("div", { style: { ...S.meta, fontSize: 12, opacity: 0.6 } }, dgT("directive.noContent")),
              h("button", {
                style: { ...S.btn, fontSize: 11, alignSelf: "flex-start" }, className: "dg-btn",
                onClick: () => { setEditing(true); setText(directive ?? ""); setNote(null); },
              }, hasContent ? dgT("directive.editBtn") : dgT("directive.setBtn"))),
        note ? h("div", { style: { ...S.meta, marginTop: 2, fontSize: 11 } }, note) : null);
    }

    // g-380：目标关系标记面板（入口在「目标描述」标题右侧）——可添加（选类型 + 选对端目标）与删除已有标记。
    // 写入复用既有 REST `POST /api/dsh-graph/relations`（单一真源仍是 goal frontmatter 的 meta.relations，
    // 客户端不双写、不旁路 validate）；一次成功回包后**重取一次**关系数据即可（无轮询 / 无 watcher）；
    // 并发冲突(409) 给可操作提示 + 「重试」路径（重试前重取 base_relations）；任何失败都 try/catch 兜底。
    // g-381：对端选择由「普通下拉」改为**搜索输入框**（编号 / 标题关键字，实时过滤 + 键盘 ↑↓/Enter/Esc）。
    //   匹配与次序**复用全仓唯一实现** search-match.js 的 filterCandidateMatches / matchGoalCandidate
    //   （看板搜索泳道 collectSearchMatches 同源），不新造第二套匹配/排序；
    //   渲染规模由 RELATION_PEER_LIMIT 候选上限兜住（~400 目标根下逐键输入不重排/不挂载全量节点）。
    function RelationMarker(props) {
      const { goalId, peers, onChanged } = props;
      // 可写进 relations 的闭集（depends_on 的权威存储是 meta.depends_on，不在此入口内）
      const MARK_TYPES = ["supersedes", "amends", "extends", "related"];
      const [data, setData] = React.useState(null);
      const [loadErr, setLoadErr] = React.useState(null);
      const [type, setType] = React.useState("supersedes");
      const [peer, setPeer] = React.useState("");
      const [query, setQuery] = React.useState("");
      const [peerOpen, setPeerOpen] = React.useState(false);
      const [peerActive, setPeerActive] = React.useState(0);
      const [note, setNote] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const pendingRef = React.useRef(null);
      const peerInputRef = React.useRef(null);
      const peerListRef = React.useRef(null);

      const load = React.useCallback(() => {
        setLoadErr(null);
        return fetch(graphUrl("/api/dsh-graph/relations", { goal: goalId }))
          .then((r) => r.json())
          .then((d) => {
            if (d && d.ok) {
              setData({
                outgoing: Array.isArray(d.outgoing) ? d.outgoing : [],
                incoming: Array.isArray(d.incoming) ? d.incoming : [],
              });
            } else {
              setData({ outgoing: [], incoming: [] });
              setLoadErr(String((d && d.error) || dgT("drag.unknownError")));
            }
          })
          .catch((e) => {
            // 读取失败不白屏：清单降级为空 + 可见错误提示
            setData({ outgoing: [], incoming: [] });
            setLoadErr(String(e?.message ?? e));
          });
      }, [goalId]);

      React.useEffect(() => { load(); }, [load]);

      // 乐观并发基准：取「将被写入的那个目标」当前的关系 token（与 core relationsToken 同形态）
      const tokensFor = async (source) => {
        const r = await fetch(graphUrl("/api/dsh-graph/relations", { goal: source }));
        const d = await r.json();
        const out = d && Array.isArray(d.outgoing) ? d.outgoing : [];
        return out.map((v) => `${v.type}:${v.goal}`).sort();
      };

      const submit = async (action, source, markType, target) => {
        setBusy(true);
        setNote(null);
        try {
          const base = await tokensFor(source);
          const r = await fetch(graphUrl("/api/dsh-graph/relations"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ goal: source, target, type: markType, action, base_relations: base }),
          });
          const payload = await r.json().catch(() => ({}));
          if (r.status === 409) {
            pendingRef.current = { action, source, type: markType, target };
            setNote({ kind: "err", text: dgT("relation.conflict"), retry: true });
          } else if (!r.ok || !payload || payload.ok !== true) {
            setNote({ kind: "err", text: dgT("relation.saveFail") + String((payload && payload.error) || dgT("drag.unknownError")) });
          } else {
            pendingRef.current = null;
            setNote({ kind: "ok", text: dgT("relation.saved") });
            await load(); // 一次成功回包后重取（非轮询）
            if (typeof onChanged === "function") onChanged();
          }
        } catch (e) {
          setNote({ kind: "err", text: dgT("relation.requestFail") + String(e?.message ?? e) });
        }
        setBusy(false);
      };

      const addMark = () => {
        if (!peer) { setNote({ kind: "err", text: dgT("relation.needTarget") }); return; }
        submit("add", goalId, type, peer);
      };
      const retry = () => {
        const p = pendingRef.current;
        if (p) submit(p.action, p.source, p.type, p.target);
      };

      // 候选池：既有 goalOptions 投影（跨视图全量、已去重）+ 排除自身；**保序**（板序），
      // 与看板搜索 collectSearchMatches 的候选次序同源 ⇒ 命中次序/语义与既有搜索一致。
      const peerPool = React.useMemo(
        () => (Array.isArray(peers) ? peers : []).filter((p) => p && p.id && p.id !== goalId),
        [peers, goalId],
      );
      // 过滤 + 候选上限走唯一实现（search-match.js）；上限只截断**渲染**集合，total 仍是真实命中数。
      const peerMatches = React.useMemo(
        () => filterCandidateMatches(peerPool, query, { limit: RELATION_PEER_LIMIT }),
        [peerPool, query],
      );
      const peerItems = peerMatches.items;
      const peerActiveIdx = peerItems.length ? Math.min(peerActive, peerItems.length - 1) : -1;

      const selectPeer = (c) => {
        if (!c) return;
        setPeer(String(c.id));
        setQuery(goalCandidateLabel(c));
        setPeerOpen(false);
        setPeerActive(0);
      };
      const onPeerQueryChange = (value) => {
        // 用户改写查询 ⇒ 之前的选中不再对应当前可见文本，作废选中（避免「看到的不是将提交的」）
        setQuery(value);
        setPeer("");
        setPeerActive(0);
        setPeerOpen(true);
      };
      const onPeerKeyDown = (e) => {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          if (!peerOpen) setPeerOpen(true);
          else setPeerActive(Math.min(peerActiveIdx + 1, peerItems.length - 1));
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          setPeerActive(Math.max(peerActiveIdx - 1, 0));
        } else if (e.key === "Enter") {
          if (peerOpen && peerItems.length) {
            e.preventDefault();
            selectPeer(peerItems[peerActiveIdx < 0 ? 0 : peerActiveIdx]);
          }
        } else if (e.key === "Escape") {
          if (peerOpen) { e.preventDefault(); setPeerOpen(false); }
          else if (peerInputRef.current && typeof peerInputRef.current.blur === "function") peerInputRef.current.blur();
        }
      };
      // 键盘选中项滚入可视区（无定时器/无 rAF：仅在渲染后同步读 DOM 一次，缺失即静默跳过）
      React.useEffect(() => {
        if (!peerOpen) return;
        try {
          const list = peerListRef.current;
          if (!list || typeof list.querySelector !== "function") return;
          const el = list.querySelector('[aria-selected="true"]');
          if (el && typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "nearest" });
        } catch { /* 滚动失败不影响选择 */ }
      }, [peerOpen, peerActiveIdx]);

      const label = (r) => {
        if (r.missing) return dgT("card.relationMissing", { id: r.goal });
        if (r.archived) return dgT("card.relationArchived", { id: r.goal });
        return `${r.goal}${r.title && r.title !== r.goal ? " " + r.title : ""}`;
      };
      const row = (r, dir) => {
        const outgoing = dir === "out";
        return h("div", {
          key: dir + "-" + r.type + "-" + r.goal,
          style: { display: "flex", alignItems: "center", gap: 6, minWidth: 0 },
        },
          h("span", { style: { ...S.meta, fontSize: 11, flexShrink: 0 } },
            (outgoing ? "→ " : "← ") + dgT("card.relType." + r.type)),
          h("span", {
            style: {
              fontSize: 11, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
            },
            title: label(r),
          }, label(r)),
          !outgoing
            ? h("span", { style: { ...S.meta, fontSize: 10, opacity: 0.7, flexShrink: 0 } },
                dgT("relation.incomingFrom", { id: r.goal }))
            : null,
          h("button", {
            className: "dg-btn",
            disabled: busy,
            style: { ...S.btn, fontSize: 10, padding: "1px 6px", flexShrink: 0 },
            title: outgoing
              ? dgT("relation.removeTip")
              : dgT("relation.removeIncomingTip", { id: r.goal }),
            onClick: (e) => {
              e.stopPropagation();
              // 入向标记归属「对端目标」——解除即从对端 frontmatter 移出该条（仍走同一 ops 通道，不双写）
              if (outgoing) submit("remove", goalId, r.type, r.goal);
              else submit("remove", r.goal, r.type, goalId);
            },
          }, dgT("relation.removeBtn")));
      };

      const out = (data && data.outgoing) || [];
      const inc = (data && data.incoming) || [];
      // 候选上限提示：只在「命中数超过上限」时出现（可读文案，不静默截断）
      const peerHint = peerMatches.limited
        ? dgT("relation.limitHint", { limit: RELATION_PEER_LIMIT, count: peerMatches.total })
        : null;
      const peerEmpty = peerMatches.total === 0;

      return h("div", {
        className: "dg-relation-marker",
        style: {
          marginTop: 6, padding: "6px 8px", borderRadius: 4,
          border: "1px solid rgba(128,128,128,.25)", display: "flex", flexDirection: "column", gap: 4,
        },
      },
        h("div", { style: { ...S.meta, fontSize: 11, fontWeight: 700 } }, "🔗 " + dgT("relation.title")),
        h("div", { style: { display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" } },
          h("span", { style: { ...S.meta, fontSize: 11 } }, dgT("relation.addType")),
          h("select", {
            className: "dg-select", style: S.select, value: type,
            onChange: (e) => setType(e.target.value),
          }, MARK_TYPES.map((t) => h("option", { key: t, value: t }, dgT("card.relType." + t)))),
          h("span", { style: { ...S.meta, fontSize: 11 } }, dgT("relation.addTarget")),
          // g-381：对端选择 = 搜索输入框（编号 / 标题关键字实时过滤；↑↓ 选择、Enter 确认、Esc 关闭）
          h("input", {
            type: "text",
            ref: peerInputRef,
            className: "dg-relation-peer-input",
            style: { ...S.promptInput, flex: "0 1 220px", minWidth: 140 },
            value: query,
            placeholder: dgT("relation.addTargetPlaceholder"),
            role: "combobox",
            "aria-expanded": peerOpen ? "true" : "false",
            "aria-controls": "dg-relation-peer-list",
            "aria-autocomplete": "list",
            "aria-activedescendant": peerOpen && peerActiveIdx >= 0 ? "dg-relation-peer-opt-" + peerItems[peerActiveIdx].id : undefined,
            onChange: (e) => onPeerQueryChange(e.target.value),
            onKeyDown: onPeerKeyDown,
            onFocus: () => setPeerOpen(true),
            onBlur: () => setPeerOpen(false),
          }),
          h("button", {
            className: "dg-btn", disabled: busy,
            style: { ...S.btnPrimary, fontSize: 11, padding: "1px 6px" },
            onClick: addMark,
          }, busy ? dgT("common.saving") : dgT("relation.addBtn"))),
        peer
          ? h("div", { className: "dg-relation-peer-selected", style: { ...S.meta, fontSize: 11 } },
              dgT("relation.selected", { label: goalCandidateLabel({ id: peer, title: (peerPool.find((p) => String(p.id) === peer) || {}).title }) }))
          : null,
        peerOpen
          ? h("div", { className: "dg-relation-peer-panel", style: { display: "flex", flexDirection: "column", gap: 2 } },
              h("div", { style: { ...S.meta, fontSize: 10, opacity: 0.75 } }, dgT("relation.searchHint")),
              h("div", {
                id: "dg-relation-peer-list",
                ref: peerListRef,
                role: "listbox",
                className: "dg-relation-peer-list",
                style: {
                  maxHeight: 168, overflowY: "auto",
                  border: "1px solid rgba(128,128,128,.25)", borderRadius: 4,
                },
              },
                peerEmpty
                  ? h("div", {
                      className: "dg-relation-peer-empty",
                      style: { ...S.meta, fontSize: 11, padding: "4px 6px", opacity: 0.75 },
                    }, dgT("relation.noMatch"))
                  : peerItems.map((p, i) => h("div", {
                      key: p.id,
                      id: "dg-relation-peer-opt-" + p.id,
                      role: "option",
                      "aria-selected": i === peerActiveIdx ? "true" : "false",
                      className: "dg-relation-peer-option",
                      title: goalCandidateLabel(p),
                      style: {
                        fontSize: 11, padding: "3px 6px", cursor: "pointer",
                        whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
                        background: i === peerActiveIdx ? "rgba(76,141,255,.20)" : "transparent",
                      },
                      // 阻止默认 mousedown ⇒ 输入框不失焦，点击选项不会被 onBlur 的关闭抢先吞掉
                      onMouseDown: (e) => e.preventDefault(),
                      onMouseEnter: () => setPeerActive(i),
                      onClick: () => selectPeer(p),
                    }, goalCandidateLabel(p)))),
              peerHint
                ? h("div", { className: "dg-relation-peer-limit", style: { ...S.meta, fontSize: 10, opacity: 0.75 } }, peerHint)
                : null)
          : null,
        h("div", { style: { ...S.meta, fontSize: 11, opacity: 0.8 } }, dgT("relation.outgoingTitle")),
        out.length
          ? out.map((r) => row(r, "out"))
          : h("div", { style: { ...S.meta, fontSize: 11, opacity: 0.6 } }, dgT("relation.empty")),
        inc.length
          ? h("div", { style: { ...S.meta, fontSize: 11, opacity: 0.8, marginTop: 2 } }, dgT("relation.incomingTitle"))
          : null,
        inc.map((r) => row(r, "in")),
        loadErr
          ? h("div", { style: { fontSize: 11, color: "var(--dsw-alias-state-error-primary, #d66)" } },
              dgT("relation.loadFail") + loadErr)
          : null,
        note
          ? h("div", {
              style: {
                fontSize: 11, display: "flex", gap: 6, alignItems: "center",
                color: note.kind === "err"
                  ? "var(--dsw-alias-state-error-primary, #d66)"
                  : "var(--dsw-alias-label-primary, #3aa675)",
              },
            },
              note.text,
              note.retry
                ? h("button", {
                    className: "dg-btn", disabled: busy,
                    style: { ...S.btn, fontSize: 10, padding: "1px 6px" },
                    onClick: retry,
                  }, dgT("relation.retry"))
                : null)
          : null);
    }

    // g-260：目标描述组件（只读态↔编辑态切换，就地 markdown 编辑）
    function DescriptionBox(props) {
      const { goalId, description, onRefresh, extra, peers, onRelationsChanged, relations, onOpenGoal, descriptionAttachments: attachmentMeta, modules } = props;
      const [editing, setEditing] = React.useState(false);
      const [text, setText] = React.useState(description ?? "");
      const [note, setNote] = React.useState(null);
      const [loading, setLoading] = React.useState(false);
      // g-380：关系标记面板开合（入口固定在「目标描述」标题右侧）
      const [markOpen, setMarkOpen] = React.useState(false);
      // g-270：只读态展示模式——markdown 渲染 / 原文
      const [viewMode, setViewMode] = React.useState("markdown");
      // g-736：图片附件上传中（防止重复提交）、隐藏的文件选择框
      const [uploading, setUploading] = React.useState(false);
      const fileInputRef = React.useRef(null);

      React.useEffect(() => { setText(description ?? ""); }, [description]);

      // g-736：描述正文引用的附件清单（只读态最小管理：预览 / 移除引用；数据来自 goalDetail 投影）
      const refAttachments = attachmentMeta || [];
      const attachmentsOn = moduleEnabled(modules, "attachments");

      /** g-736：上传一张图片附件（全部走 core 既有 storeAttachment 语义），成功后把 @att 引用插入文本并自动保存。 */
      const uploadOne = async (file, currentText, setTextAfter) => {
        if (!file || !isGoalAttachmentImage(file)) {
          setNote(dgT("attachment.notImage", { name: String(file?.name ?? "") }));
          return;
        }
        setUploading(true);
        try {
          const r = await uploadGoalImageAttachment(goalId, file);
          if (!r || r.ok !== true) {
            setNote(dgT("attachment.uploadFail") + String(r?.error ?? dgT("drag.unknownError")));
            return;
          }
          const next = insertAttachmentRef(currentText, r.ref);
          setTextAfter(next);
          // 插入即落盘：保存描述（正文引用与磁盘一致）；保存失败时文本已更新，用户可重试保存
          // keepEditing=true：自动保存不得关闭编辑态（插入后 textarea 仍在，可继续编辑/连续插图）
          await saveDescription(next, dgT("attachment.uploaded", { name: r.name }), { keepEditing: true });
        } finally {
          setUploading(false);
        }
      };

      /** 统一保存入口（doSave 与附件自动保存共用同一 POST）。opts.keepEditing=true 时保存成功不退出编辑态。 */
      const saveDescription = async (value, okNote, opts) => {
        const keepEditing = opts?.keepEditing === true;
        setLoading(true);
        try {
          const r = await fetch(graphUrl("/api/dsh-graph/set-description"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ goal: goalId, description: value }),
          });
          const data = await r.json();
          if (data.ok) {
            setNote(okNote ?? dgT("description.saved"));
            if (!keepEditing) setEditing(false);
            onRefresh?.();
          } else {
            setNote(dgT("description.saveFail") + (data.error || dgT("drag.unknownError")));
          }
        } catch (e) {
          setNote(dgT("description.requestFail") + String(e?.message ?? e));
        }
        setLoading(false);
      };

      const doSave = async () => {
        setLoading(true);
        setNote(null);
        await saveDescription(text, dgT("description.saved"));
      };

      /** g-736：处理文件来源（拖入 / 粘贴 / 选择的 File 列表）。 */
      const uploadFiles = async (files) => {
        const list = Array.from(files || []).filter((f) => isGoalAttachmentImage(f));
        if (list.length === 0) {
          if (files && files.length > 0) setNote(dgT("attachment.notImage", { name: String(files[0]?.name ?? "") }));
          return;
        }
        // 每张图都走一次 store-attachment；多次插入以最新 text 为基准（逐张顺序串行）
        let cur = text;
        for (const f of list) {
          setText(cur);
          await uploadOne(f, cur, (next) => { cur = next; setText(next); });
        }
      };

      const openImagePicker = () => {
        try { fileInputRef.current?.click?.(); } catch { /* 忽略 */ }
      };

      /** 从文本里移除某个附件引用（仅删文本引用；不删磁盘附件）；只读态也直接保存。 */
      const removeAttachmentRef = (name) => {
        const ref = "@att/" + name;
        const next = (editing ? text : (description ?? "")).split(ref).join("").replace(/\n{3,}/g, "\n\n");
        setText(next);
        saveDescription(next, dgT("attachment.refRemoved"));
      };

      const doCancel = () => {
        setEditing(false);
        setText(description ?? "");
        setNote(null);
      };
      const hasContent = (description ?? "").trim().length > 0;

      return h("div", { style: S.modalSection },
        h("div", { style: { display: "flex", alignItems: "center", gap: 6 } },
          h("div", { style: S.modalH }, dgT("section.description")),
          // g-380：关系标记入口——紧贴「目标描述」标题右侧（负责人 2026-10-01 指定位置）
          h("button", {
            className: "dg-btn dg-relation-mark-btn",
            style: { ...S.btn, fontSize: 11, padding: "1px 6px" },
            title: dgT("relation.markTip"),
            "aria-expanded": markOpen ? "true" : "false",
            onClick: () => setMarkOpen((v) => !v),
          }, dgT("relation.markBtn")),
          !editing
            ? h("button", {
                style: { ...S.btn, fontSize: 11, padding: "1px 6px" }, className: "dg-btn",
                title: dgT("description.editInPlace"),
                onClick: () => { setEditing(true); setText(description ?? ""); setNote(null); },
              }, hasContent ? dgT("description.edit") : dgT("description.editEmpty"))
            : null,
          h("div", { style: { flex: 1 } }),
          !editing && hasContent
            ? h(MarkdownViewToggle, { viewMode, onChange: setViewMode })
            : null),
        markOpen
          ? h(RelationMarker, {
              goalId, peers,
              onChanged: () => { if (typeof onRefresh === "function") onRefresh(); if (typeof onRelationsChanged === "function") onRelationsChanged(); },
            })
          : null,
        editing
          ? h("div", { style: { display: "flex", flexDirection: "column", gap: 6 } },
              // g-736：隐藏文件选择器（「添加图片」按钮触发）——只选图片；仅编辑态渲染（只读态 DOM 形态不变）
              h("input", {
                ref: fileInputRef,
                type: "file",
                accept: "image/*",
                multiple: true,
                className: "dg-desc-att-input",
                style: { display: "none" },
                onChange: (e) => {
                  const files = e.target.files;
                  uploadFiles(files);
                  try { e.target.value = ""; } catch { /* 忽略 */ }
                },
              }),
              h("div", {
                className: "dg-desc-att-dropzone",
                onDragOver: (e) => { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = "copy"; },
                onDrop: (e) => { e.preventDefault(); uploadFiles(e.dataTransfer?.files); },
              },
              h("textarea", {
                style: { ...S.promptInput, flex: "0 0 auto", minHeight: 80, maxHeight: 320, resize: "vertical", fontFamily: "inherit", fontSize: 12, width: "100%", boxSizing: "border-box" },
                value: text,
                onChange: (e) => setText(e.target.value),
                onPaste: (e) => {
                  const files = e.clipboardData?.files;
                  if (files && files.length > 0) {
                    const imgs = Array.from(files).filter((f) => isGoalAttachmentImage(f));
                    if (imgs.length > 0) { e.preventDefault(); uploadFiles(imgs); return; }
                    // g-736：粘贴了非图片文件（视频/office/pdf 等不在本版范围）——不静默丢弃，给可理解提示
                    setNote(dgT("attachment.notImage", { name: String(files[0]?.name ?? "") }));
                    return;
                  }
                  const items = e.clipboardData?.items;
                  if (items) {
                    const pasted = [];
                    let nonImage = null;
                    for (const it of items) {
                      if (it && it.kind === "file" && it.getAsFile) {
                        const f = it.getAsFile();
                        if (f && isGoalAttachmentImage(f)) pasted.push(f);
                        else if (f && !nonImage) nonImage = f;
                      }
                    }
                    if (pasted.length > 0) { e.preventDefault(); uploadFiles(pasted); return; }
                    if (nonImage) setNote(dgT("attachment.notImage", { name: String(nonImage?.name ?? "") }));
                  }
                },
                placeholder: dgT("description.placeholder"),
                autoFocus: true,
              }),
              h("div", { style: { ...S.meta, fontSize: 11, opacity: 0.7 } }, dgT("attachment.selectHint")),
              h("div", { style: { display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" } },
                h("button", {
                  style: { ...S.btn, fontSize: 12 }, className: "dg-btn dg-desc-att-add",
                  disabled: loading || uploading || !attachmentsOn,
                  title: dgT("attachment.addImageTip"),
                  onClick: openImagePicker,
                }, uploading ? dgT("attachment.uploading") : dgT("attachment.addImage")),
                h("button", {
                  style: { ...S.btn, fontSize: 12 }, className: "dg-btn",
                  disabled: loading, onClick: doSave,
                }, loading ? dgT("common.saving") : dgT("description.save")),
                h("button", {
                  style: { ...S.btn, fontSize: 12 }, className: "dg-btn",
                  disabled: loading, onClick: doCancel,
                }, dgT("common.cancel")))))
          : h("div", { style: { display: "flex", flexDirection: "column", gap: 4 } },
              hasContent
                ? h(GoalMarkdown, { text: description, viewMode, attachments: refAttachments })
                : h("div", { style: { ...S.meta, fontSize: 12, opacity: 0.6 } }, dgT("description.empty")),
              // g-736：只读态最小管理——列出描述引用的附件（预览链接 / 缺失标注 / 移除引用）
              attachmentsOn && refAttachments.length > 0
                ? h("div", { className: "dg-desc-att-list", style: { display: "flex", flexDirection: "column", gap: 4, marginTop: 2 } },
                    h("div", { style: { ...S.meta, fontSize: 11, opacity: 0.75 } }, dgT("attachment.referenced", { n: refAttachments.length })),
                    refAttachments.map((a) => h("div", {
                      key: "desc-att-" + a.name,
                      style: { display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" },
                    },
                      h("a", {
                        href: graphUrl("/api/dsh-graph/attachment?name=" + encodeURIComponent(a.name)),
                        target: "_blank",
                        rel: "noopener noreferrer",
                        title: dgT("attachment.previewTip"),
                        style: { color: "var(--dsw-alias-label-link, #4c8dff)", textDecoration: "underline", fontSize: 11 },
                      }, "@att/" + a.name),
                      a.exists !== true
                        ? h("span", { className: "dg-desc-att-missing", style: { ...S.meta, fontSize: 11, opacity: 0.8 } }, dgT("attachment.missing"))
                        : null,
                      h("button", {
                        className: "dg-btn dg-desc-att-remove",
                        style: { ...S.btn, fontSize: 11, padding: "1px 6px" },
                        title: dgT("attachment.removeRef"),
                        onClick: () => removeAttachmentRef(a.name),
                      }, dgT("attachment.removeRef")))))
                : null),
        // rel-display-018：只读关系清单**直接可见**（此前必须先点开「🔗 标记关系」面板才能看到）。
        // 位置：「目标描述」小节内、描述正文正下方；编辑入口（RelationMarker 面板）行为不变。
        // 全部复用既有实现，不写第二套关系/匹配逻辑：
        //   · 派生数据 = 看板投影 g.relations（与卡片同源，客户端不双写、**不新增任何请求**）；
        //   · 渲染 = card.js 工厂作用域的 RelationBadges（既有关系徽标：被取代/被调整）+ RelationList
        //     （既有行清单：出向 → / 入向 ←、标题、跨版本标记）；悬空「未知 id / 已删除」、已归档
        //     降级与「跳转对端」（onOpen）能力、i18n 键均与看板卡片逐字一致；
        //   · 无关系时 RelationBadges / RelationList 各自返回 null ⇒ 不渲染任何空壳（零空 div）。
        h(RelationBadges, { g: { relations }, onOpen: onOpenGoal }),
        h(RelationList, { g: { relations }, onOpen: onOpenGoal }),
        extra ?? null,
        note ? h("div", { style: { ...S.meta, marginTop: 2, fontSize: 11 } }, note) : null);
    }

    // g-150：评论组件（历史查看 + 追加）
    function CommentsBox(props) {
      const { goalId, comments, onRefresh } = props;
      const [expanded, setExpanded] = React.useState(false);
      const [showAdd, setShowAdd] = React.useState(false);
      const [text, setText] = React.useState("");
      const [note, setNote] = React.useState(null);
      const [loading, setLoading] = React.useState(false);

      const doAdd = async () => {
        const t = text.trim();
        if (!t) return;
        setLoading(true);
        try {
          const r = await fetch(graphUrl("/api/dsh-graph/add-comment"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ goal: goalId, text: t }),
          });
          const data = await r.json();
          if (data.ok) {
            setNote(dgT("comments.success"));
            setText("");
            setShowAdd(false);
            onRefresh?.();
          } else {
            setNote(dgT("comments.addFail") + (data.error || dgT("drag.unknownError")));
          }
        } catch (e) {
          setNote(dgT("drag.requestFail") + String(e?.message ?? e));
        }
        setLoading(false);
      };

      const count = comments.length;

      return h("div", { style: S.modalSection },
        h("div", { style: { display: "flex", alignItems: "center", gap: 6 } },
          h("div", { style: S.modalH },
            dgT("comments.title"),
            count > 0 ? h("span", { style: { ...S.meta, fontSize: 11, marginLeft: 4, fontWeight: 400 } }, dgT("comments.count", { count })) : null),
          count > 0
            ? h("button", {
                style: { ...S.btn, fontSize: 11, padding: "1px 6px" }, className: "dg-btn dg-chevron",
                onClick: () => setExpanded(!expanded),
              }, expanded ? "▲" : "▼")
            : null,
          h("button", {
            style: { ...S.btn, fontSize: 11, padding: "1px 6px" }, className: "dg-btn",
            onClick: () => { setShowAdd(!showAdd); setNote(null); },
          }, showAdd ? dgT("common.cancel") : dgT("comments.add"))),
        // 评论历史（可展开/收起）
        expanded && count > 0
          ? h("div", { style: { marginTop: 6, maxHeight: 240, overflowY: "auto", display: "flex", flexDirection: "column", gap: 6 } },
              comments.map((c, i) =>
                h("div", { key: i, style: { padding: "6px 8px", borderRadius: 4, background: "rgba(128,128,128,.08)", fontSize: 12 } },
                  h("div", { style: { fontSize: 11, opacity: 0.65, marginBottom: 2 } }, `${c.ts} ｜ ${c.author}`),
                  h("div", { style: { whiteSpace: "pre-wrap", lineHeight: 1.4 } }, c.text))))
          : null,
        // 添加评论输入
        showAdd
          ? h("div", { style: { marginTop: 6, display: "flex", flexDirection: "column", gap: 4 } },
              h("textarea", {
                style: { ...S.promptInput, minHeight: 50, resize: "vertical", fontFamily: "inherit", fontSize: 12 },
                value: text,
                onChange: (e) => setText(e.target.value),
                placeholder: dgT("comments.placeholder"),
              }),
              h("button", {
                style: { ...S.btn, fontSize: 12, alignSelf: "flex-start" }, className: "dg-btn",
                disabled: loading || !text.trim(), onClick: doAdd,
              }, dgT("comments.publish")))
          : null,
        note ? h("div", { style: { ...S.meta, marginTop: 2, fontSize: 11 } }, note) : null);
    }

    // g-187 & g-277：目标弹窗副标题行紧凑标签编辑器，所有变更通过 host 持久化到 goal.md。
    function GoalTagsEditor(props) {
      const [tags, setTags] = React.useState(Array.isArray(props.tags) ? props.tags : []);
      const [showAdd, setShowAdd] = React.useState(false);
      const [text, setText] = React.useState("");
      const [note, setNote] = React.useState(null);
      const [saving, setSaving] = React.useState(false);
      React.useEffect(() => { setTags(Array.isArray(props.tags) ? props.tags : []); }, [props.tags]);
      const save = async (next) => {
        if (saving) return;
        const clean = [...new Set(next.map((x) => String(x).trim().replace(/^#/, "")))].filter(Boolean);
        setSaving(true); setNote(null);
        try {
          // 如果常规 CAS 冲突（比如弹窗刚打开时状态还未同步），如果当前只有本地这一个客户端在操作，允许重试覆盖
          let r = await fetch(graphUrl("/api/dsh-graph/set-goal-tags"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ goal: props.goalId, tags: clean, base_tags: tags }),
          });
          let data = await r.json();
          if (r.status === 409) {
            // CAS 冲突时自动带当前最新 base 再次更新或带 force 写入
            r = await fetch(graphUrl("/api/dsh-graph/set-goal-tags"), {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ goal: props.goalId, tags: clean, force: true }),
            });
            data = await r.json();
          }
          if (!r.ok) throw new Error(data.error || dgT("tags.saveFail"));
          const saved = Array.isArray(data.new_tags) ? data.new_tags : clean;
          setTags(saved);
          props.onChange?.(saved);
        } catch (e) {
          const errMsg = String(e?.message ?? e);
          setNote(errMsg);
          if (typeof showToast === "function") showToast(dgT("tags.saveFail") + ": " + errMsg);
        }
        finally { setSaving(false); }
      };
      const add = () => {
        const value = text.trim();
        if (!value) {
          setShowAdd(false);
          return;
        }
        const newItems = value.split(/[,，\s]+/).map((x) => x.replace(/^#/, "").trim()).filter(Boolean);
        if (newItems.length) {
          save([...tags, ...newItems]);
        }
        setText("");
        setShowAdd(false);
      };
      const removeTag = (tagToRemove) => {
        if (saving) return;
        save(tags.filter((x) => x !== tagToRemove));
      };

      return h("span", { className: "dg-tag-chips-wrap" },
        tags.map((tag) =>
          h("span", {
            key: tag,
            className: "dg-tag-chip",
            tabIndex: 0,
            title: "#" + tag,
            onKeyDown: (e) => {
              if (e.key === "Delete" || e.key === "Backspace") {
                e.preventDefault();
                removeTag(tag);
              }
            },
          },
            h("span", { className: "dg-tag-text" }, "#" + tag),
            h("button", {
              className: "dg-tag-del",
              title: dgT("tags.removeTooltip"),
              "aria-label": dgT("tags.removeTagNamed", { tag }),
              disabled: saving,
              onClick: (e) => {
                e.stopPropagation();
                removeTag(tag);
              },
            }, "×")
          )
        ),
        showAdd
          ? h("input", {
              className: "dg-tag-input",
              autoFocus: true,
              value: text,
              placeholder: dgT("tags.inputPlaceholderCompact"),
              onChange: (e) => setText(e.target.value),
              onKeyDown: (e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  add();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setShowAdd(false);
                  setText("");
                }
              },
              onBlur: () => {
                if (text.trim()) {
                  add();
                } else {
                  setShowAdd(false);
                }
              },
            })
          : h("button", {
              className: "dg-tag-add-btn",
              title: dgT("tags.addTooltip"),
              onClick: (e) => {
                e.stopPropagation();
                setShowAdd(true);
                setNote(null);
              },
            }, dgT("tags.addCompact")),
        note ? h("span", { style: { color: "var(--dsw-alias-state-error-primary, #e57373)", fontSize: 11, marginLeft: 2 }, title: note }, "⚠️") : null
      );
    }

    // g-612：目标级预计预算（秒；空 = 继承项目/全局 care_threshold_seconds）。
    // 只写 goal meta；不触发派发参数/提示词变化，也不额外调用模型。
    // 预算唯一真源 = goal frontmatter 的 `meta.task_budget_seconds`（goalDetail 直接下发 doc.meta）；
    // 组件直接消费该字段，调用方不再另造镜像/第二套解析。
    function GoalBudgetEditor(props) {
      const budgetSeconds = props.meta?.task_budget_seconds ?? null;
      const [value, setValue] = React.useState(budgetSeconds == null ? "" : String(budgetSeconds));
      const [saving, setSaving] = React.useState(false);
      const [note, setNote] = React.useState(null);
      React.useEffect(() => {
        setValue(budgetSeconds == null ? "" : String(budgetSeconds));
      }, [budgetSeconds]);
      const save = async (rawOverride) => {
        if (saving) return;
        const raw = String(rawOverride ?? value).trim();
        const num = raw === "" ? null : Number(raw);
        if (num !== null && (!Number.isInteger(num) || num < 30 || num > 86400)) {
          setNote(dgT("budget.invalid"));
          return;
        }
        setSaving(true); setNote(null);
        try {
          const r = await fetch(graphUrl("/api/dsh-graph/set-goal-budget"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ goal: props.goalId, budget_seconds: num }),
          });
          const data = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(data.error || dgT("budget.saveFail"));
          setValue(num == null ? "" : String(num));
          setNote(dgT("budget.saved"));
          props.onChange?.();
        } catch (e) {
          const msg = String(e?.message ?? e);
          setNote(msg);
          if (typeof showToast === "function") showToast(dgT("budget.saveFail") + ": " + msg);
        } finally { setSaving(false); }
      };
      return h("span", { style: { display: "inline-flex", alignItems: "center", gap: 4, flexWrap: "wrap" } },
        h("span", { style: { opacity: 0.72 } }, dgT("budget.label")),
        h("input", {
          type: "number", min: 30, max: 86400, step: 1,
          value,
          placeholder: dgT("budget.placeholder"),
          title: dgT("budget.invalid"),
          style: { ...S.promptInput, width: 88, minHeight: 22, maxHeight: 26, padding: "1px 4px", fontSize: 11 },
          onChange: (e) => { setValue(e.target.value); setNote(null); },
          onKeyDown: (e) => { if (e.key === "Enter") { e.preventDefault(); save(); } },
        }),
        h("span", { style: { opacity: 0.6, fontSize: 11 } }, dgT("budget.unit")),
        h("button", {
          style: { ...S.btn, fontSize: 11, padding: "1px 6px" }, className: "dg-btn",
          disabled: saving, onClick: () => save(),
        }, dgT("budget.save")),
        value !== ""
          ? h("button", {
              style: { ...S.btn, fontSize: 11, padding: "1px 6px" }, className: "dg-btn",
              disabled: saving, onClick: () => save(""),
            }, dgT("budget.inherit"))
          : null,
        note ? h("span", { style: { ...S.meta, fontSize: 11 }, title: note }, note) : null);
    }

    // g-272 att-002：服务端 worktree reason 为稳定枚举（core/worktree.ts），客户端按枚举 dgT 双语映射；
    // 非枚举值（如 git 原始错误、旧版服务端中文残留）原样透传兜底。
    const WORKTREE_REASON_ENUMS = ["path_not_canonical_name", "branch_not_canonical_name", "path_branch_mismatch",
      "outside_canonical_worktrees", "reuse_suspected", "snapshot_drift", "missing_attempt_evidence",
      "not_delivered", "attempt_active", "worktree_dirty", "not_merged", "externally_removed", "user_cleaned",
      "confirm_required", "unknown_candidate", "protected", "git_unavailable", "git_worktree_list_unavailable",
      "live_record_drift", "realpath_unavailable", "realpath_escape", "state_changed"];
    function formatWorktreeReason(reason) {
      if (!reason) return dgT("worktree.defaultReason");
      if (WORKTREE_REASON_ENUMS.includes(reason)) return dgT("worktree.reason." + reason);
      return reason;
    }

    // g-197：展示 delivered 目标已识别的清理候选与显式清理操作
    function WorktreeCandidates(props) {
      const [items, setItems] = React.useState([]);
      const [note, setNote] = React.useState(null);
      const load = React.useCallback(() =>
        fetch(graphUrl("/api/dsh-graph/worktrees", { goal: props.goalId }))
          .then((r) => r.json())
          .then((x) => setItems(Array.isArray(x.worktrees) ? x.worktrees : []))
          .catch((e) => setNote(String(e))),
      [props.goalId]);
      React.useEffect(() => { load(); }, [load]);
      const clean = async (id) => {
        if (!window.confirm(dgT("worktree.confirmDelete"))) return;
        setNote(null);
        const r = await fetch(graphUrl("/api/dsh-graph/worktrees/clean"), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id, confirm: true }),
        });
        const x = await r.json();
        if (!r.ok) setNote(x.reason ? formatWorktreeReason(x.reason) : (x.error || dgT("worktree.cleanFail")));
        else { setNote(dgT("worktree.cleaned")); load(); }
      };
      if (!items.length && !note) return null;
      return h("div", { style: S.modalSection },
        h("div", { style: S.modalH }, dgT("worktree.title")),
        items.map((x) =>
          h("div", { key: x.id, style: { ...S.subCard, marginTop: 4 } },
            h("div", null, `${x.status === "candidate" ? "✅" : "🔒"} ${x.path}`),
            h("div", { style: S.meta }, `${x.branch || "(detached)"} · ${x.head || "unknown"} · ${formatWorktreeReason(x.reason)}`),
            x.status === "candidate"
              ? h("button", { className: "dg-btn", style: S.btnPrimary, onClick: () => clean(x.id) }, dgT("worktree.confirmClean"))
              : null,
          ),
        ),
        note ? h("div", { style: S.meta }, note) : null,
      );
    }

    // g-189：只展示服务端按 canonical workspace 只读发现的 worktree；不自行执行 git。
    // g-276：作为独立 tab 展示，默认全量展开，无需折叠按钮。
    function AttemptWorktrees(props) {
      const attempts = props.attempts ?? [];
      const discovery = props.worktrees ?? { status: "unavailable", items: {} };
      if (!attempts.length) {
        return h("div", { key: "worktrees", style: S.modalSection },
          h("div", { style: S.modalH }, dgT("worktree.attemptTitle")),
          h("div", { style: { ...S.meta, fontSize: 12, marginTop: 4 } }, dgT("worktree.noAttempts")));
      }
      const copyButton = (item) => item ? h("button", { className: "dg-btn", style: { ...S.btn, fontSize: 11, padding: "1px 6px" }, title: dgT("worktree.copyPathTooltip"), onClick: async () => { if (await copyText(item.path)) showToast(dgT("worktree.pathCopied")); } }, dgT("common.copy")) : null;
      // i18n-keep(category-a)：匹配服务端 index.js 下发的遗留中文状态值（"正常"/"已锁定"）与本地合成哨兵（"已移除"/"已清理"），非 UI 文案源。
      const formatWorktreeStatus = (status) => {
        if (status === "正常" || status === "ok" || status === "normal") return dgT("worktree.normal");
        if (status === "已锁定" || status === "locked") return dgT("worktree.statusLocked");
        if (status === "已移除" || status === "removed" || status === "externally_removed") return dgT("worktree.alreadyRemoved");
        if (status === "已清理" || status === "cleaned" || status === "user_cleaned") return dgT("worktree.statusCleaned");
        if (status === "可修剪" || status === "prunable") return dgT("worktree.statusPrunable");
        return status;
      };
      // g-409：attempt 未发现 worktree 时，如实标注**隔离判定来源**——「按类型策略豁免」
      // （type_default / type_default_unknown / 显式 worktree=false）是**策略默认、不是建树失败**；
      // 建树失败从不静默降级（prepareAttemptWorktree 一律抛错，零副作用），故这里只可能是策略。
      // 旧 attempt 记录缺 worktree_reason ⇒ 保持原文案，不伪造原因（向后兼容）。
      const ISOLATION_EXEMPT_KEYS = {
        explicit: "worktree.isolation.explicit",
        type_default: "worktree.isolation.typeDefault",
        type_default_unknown: "worktree.isolation.typeDefaultUnknown",
        dirty_workspace: "worktree.isolation.dirtyWorkspace",
      };
      const notCreatedLabel = (a) => {
        const key = ISOLATION_EXEMPT_KEYS[a?.worktree_reason];
        return key ? `${dgT("worktree.notCreated")} · ${dgT(key)}` : dgT("worktree.notCreated");
      };
      const row = (a) => {
        const item = discovery.items?.[a.id];
        let label = "";
        if (item) {
          const parts = [item.path];
          if (item.branch) parts.push(item.branch);
          if (item.head) {
            if (item.head_advanced && item.baseline_head) {
              parts.push(`baseline ${item.baseline_head} → HEAD ${item.head}`);
            } else {
              parts.push(`HEAD ${item.head}`);
            }
          }
          if (item.status) parts.push(formatWorktreeStatus(item.status));
          label = parts.join(" ｜ ");
        }
        return h("div", { key: a.id, style: { display: "flex", alignItems: "center", gap: 8, minWidth: 0, marginTop: 4 } },
          h("span", { style: { flex: "0 0 auto", fontSize: 12 } }, a.id),
          item ? h("span", { title: label, style: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1, fontFamily: "monospace", fontSize: 11 } }, label) : h("span", { style: { ...S.meta, flex: 1, fontSize: 11 } }, notCreatedLabel(a)),
          copyButton(item));
      };
      return h("div", { key: "worktrees", style: S.modalSection },
        h("div", { style: S.modalH }, dgT("worktree.attemptTitle")),
        ...(discovery.status !== "ok"
          ? [h("div", { style: { ...S.meta, fontSize: 12, marginTop: 4 } }, dgT("worktree.unavailable"))]
          : attempts.map(row)));
    }

    // g-643：完成证明区（判据 4/7/8/9/10）。
    //
    // 渲染顺序刻意让**文本条目先成立**：所有降级（模块关闭 / 附件缺失 / 载荷缺失 / 解析问题）
    // 都只能让「预览/下载」缺席，不能让整区消失——完成摘要本身永不被它拖垮。
    // 位图判定**只**读 core 下发的 `previewable`（白名单唯一真源在 core），本文件不看扩展名。
    function GoalProofPanel(props) {
      const proof = props.proof ?? null;
      const modules = props.modules ?? null;
      // 附件模块关闭（判据 8）：仍显示文本条目，但不出图片/下载。
      const attachmentsOn = moduleEnabled(modules, "attachments");
      const title = h("div", { style: { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" } },
        h("div", { style: S.modalH }, dgT("proof.title")),
        h("span", { style: { ...S.meta, fontSize: 10, opacity: 0.7 } }, dgT("proof.hint")));
      if (!proof || typeof proof !== "object") {
        return h("div", { className: "dg-proof-panel", key: "proof" },
          title,
          h("div", { style: { ...S.meta, fontSize: 12, marginTop: 4 } }, dgT("proof.unavailable")));
      }
      const entries = Array.isArray(proof.entries) ? proof.entries : [];
      // 类型名走 core 下发的 ASCII 键（typeKey）→ i18n 词条；客户端不持有中文枚举表。
      const typeLabel = (key) => dgT(`proof.type.${key || "other"}`);
      // 来源脱敏：绝对路径/宿主临时目录折叠为固定文案（判据 9：不展示真实绝对路径）。
      const sourceCell = (src) => proofSourceLabel(src).i18nKey ? dgT(proofSourceLabel(src).i18nKey) : (proofSourceLabel(src).text || "—");
      const problems = summarizeProofProblems(proof);
      const cell = { padding: "2px 6px", verticalAlign: "top" };
      const head = { textAlign: "left", padding: "2px 6px", borderBottom: "1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.35))" };
      const rows = entries.map((e, i) => h("tr", { key: `p-${i}-${e.id}` },
        h("td", { style: cell }, e.id || "—"),
        h("td", { style: { ...cell, whiteSpace: "nowrap" } }, typeLabel(e.typeKey)),
        h("td", { style: cell }, e.description || "—"),
        h("td", { style: cell }, sourceCell(e.source)),
        h("td", { style: { ...cell, whiteSpace: "nowrap" } }, e.time || "—")));
      const table = entries.length
        ? h("table", { className: "dg-proof-table", style: { width: "100%", borderCollapse: "collapse", fontSize: 11, marginTop: 4 } },
            h("thead", null, h("tr", null,
              h("th", { style: head }, dgT("proof.colId")),
              h("th", { style: head }, dgT("proof.colType")),
              h("th", { style: head }, dgT("proof.colDesc")),
              h("th", { style: head }, dgT("proof.colSource")),
              h("th", { style: head }, dgT("proof.colTime")))),
            h("tbody", null, ...rows))
        : h("div", { style: { ...S.meta, fontSize: 12, marginTop: 4 } },
            proof.present ? dgT("proof.empty") : dgT("proof.absent"));
      const urlOf = (name) => graphUrl("/api/dsh-graph/attachment?name=" + encodeURIComponent(name));
      const images = attachmentsOn ? proofCarouselImages(proof, urlOf) : [];
      const downloads = attachmentsOn ? proofDownloads(proof) : [];
      const carousel = images.length > 0 ? h(ProofCarousel, { key: "carousel", images }) : null;
      const downloadList = downloads.length > 0
        ? h("div", { className: "dg-proof-downloads", style: { marginTop: 6 } },
            h("div", { style: { ...S.meta, fontSize: 11, fontWeight: 700 } }, dgT("proof.downloadList")),
            ...downloads.map((d) => h("div", { key: `dl-${d.name}`, style: { fontSize: 11, marginTop: 2 } },
              d.exists
                ? h("a", {
                    href: urlOf(d.name), target: "_blank", rel: "noopener noreferrer",
                    style: { color: "var(--dsw-alias-label-link, #4c8dff)", textDecoration: "underline" },
                  }, `${dgT("proof.download")} @att/${d.name}`)
                : h("span", { style: { opacity: 0.7 } }, dgT("proof.imageMissing", { name: d.name })),
              d.exists && typeof d.size === "number"
                ? h("span", { style: { ...S.meta, opacity: 0.6 } }, ` ｜ ${dgT("proof.size", { n: d.size })}`)
                : null)))
        : null;
      return h("div", { className: "dg-proof-panel", key: "proof" },
        title,
        h("div", { style: { ...S.meta, fontSize: 11, marginTop: 2, opacity: 0.85 } }, dgT("proof.selfReportNote")),
        attachmentsOn ? null : h("div", { style: { fontSize: 11, marginTop: 2, opacity: 0.85 } }, dgT("proof.moduleOff")),
        table,
        carousel,
        downloadList,
        problems.total > 0
          ? h("div", { style: { ...S.meta, fontSize: 11, marginTop: 4, opacity: 0.85 } }, dgT("proof.problems", { n: problems.total }))
          : null);
    }

    // g-643：完成证明位图走马灯（判据 7）。
    //
    // - N 张显示「i / N」；←/→ 单步切换，边界经 carouselStep 夹取（changed=false 时不重渲染）。
    // - **无自动播放**：没有 setInterval/setTimeout，切换只发生在显式点击。
    // - **同一时刻只请求当前图片**：非当前帧的 img 根本不渲染（DOM 里只有一个 img），
    //   并叠加 `loading="lazy"` + `decoding="async"`。
    // - 加载失败 / 附件缺失 ⇒ 明确占位（不空白、不崩），且不阻塞下载列表。
    // - 单张 ⇒ 退化为静态图（不出 ←/→ 与计数）；0 张 ⇒ 父组件渲染空态（本组件不被调用）。
    function ProofCarousel(props) {
      const images = Array.isArray(props.images) ? props.images : [];
      const [index, setIndex] = React.useState(0);
      const [failed, setFailed] = React.useState({});
      const total = images.length;
      const current = clampCarouselIndex(index, total);
      if (total === 0) return null;
      const img = images[current];
      const multi = total > 1;
      const go = (delta) => {
        const step = carouselStep(current, delta, total);
        if (step.changed) setIndex(step.index);
      };
      const frame = img.exists && !failed[img.name]
        ? h("img", {
            key: img.name,
            src: img.url,
            alt: dgT("proof.imageAlt", { name: img.name }),
            loading: "lazy",
            decoding: "async",
            onError: () => setFailed((prev) => (prev[img.name] ? prev : { ...prev, [img.name]: true })),
            style: { maxWidth: "100%", maxHeight: 320, objectFit: "contain", display: "block", margin: "0 auto", borderRadius: 4 },
          })
        : h("div", {
            style: {
              ...S.meta, fontSize: 11, padding: "18px 8px", textAlign: "center",
              border: "1px dashed var(--dsw-alias-border-l2, rgba(128,128,128,.45))", borderRadius: 4,
            },
          }, img.exists ? dgT("proof.imageFailed") : dgT("proof.imageMissing", { name: img.name }));
      return h("div", { className: "dg-proof-carousel", style: { marginTop: 4 } },
        multi
          ? h("div", { style: { display: "flex", alignItems: "center", justifyContent: "center", gap: 8, flexWrap: "wrap" } },
              h("button", {
                className: "dg-btn dg-proof-prev",
                style: { ...S.btn, fontSize: 11, padding: "0 8px", opacity: current === 0 ? 0.45 : 1 },
                title: dgT("proof.prev"),
                disabled: current === 0 ? true : undefined,
                onClick: (e) => { e.stopPropagation(); go(-1); },
              }, "←"),
              h("span", { style: { ...S.meta, fontSize: 11, minWidth: 46, textAlign: "center" } },
                dgT("proof.counter", { i: current + 1, n: total })),
              h("button", {
                className: "dg-btn dg-proof-next",
                style: { ...S.btn, fontSize: 11, padding: "0 8px", opacity: current === total - 1 ? 0.45 : 1 },
                title: dgT("proof.next"),
                disabled: current === total - 1 ? true : undefined,
                onClick: (e) => { e.stopPropagation(); go(1); },
              }, "→"))
          : null,
        frame,
        h("div", { style: { ...S.meta, fontSize: 10, marginTop: 2, textAlign: "center", opacity: 0.75 } },
          multi ? img.name : `${dgT("proof.single")} ｜ ${img.name}`));
    }

    // g-374 F1/F3：完成摘要 tab —— 先 results.md（F2 规范化摘要，若存在），再按 attempt 倒序列出
    // results-att-*.md；**不是只读**：F3-a（负责人硬需求）在 tab 内提供用户可直接点击的
    // 「更新摘要」动作，点击即按 F2 规则重写 results.md（旧版归档），无需命令行/会话指令。
    // 唯一新增网络请求是这一条显式用户动作（POST /api/dsh-graph/refresh-results）；
    // 列表数据仍来自 /api/dsh-graph/goal 的 detail.results（零额外轮询）。
    // 文件缺失/损坏/超大一律以可见文案降级（沿用 g-275 渲染期解引用保护：全程可选链，不抛错）。
    function AttemptResults(props) {
      const results = props.results ?? {};
      const summary = results.summary ?? null;
      const attempts = Array.isArray(results.attempts) ? results.attempts : [];
      const omitted = Number(results.omitted) || 0;
      const [busy, setBusy] = React.useState(false);
      const [note, setNote] = React.useState(null);
      // g-643：每条正文的展开状态（判据 6）。**只**活在组件 state：不写盘、不进 results 持久化键、
      // 不发任何请求；关窗即丢弃（展开状态不落盘）。按 block key 分开记，互不影响。
      const [expandedBlocks, setExpanded] = React.useState({});
      const toggleExpanded = (key, next) => setExpanded((prev) => ({ ...prev, [key]: next }));
      // g-643（评审修复）：折叠预览**直接复用**工厂作用域的 proof-view 模块导出，不再在组件内
      // 自带一份副本。原实现以「g-374 的 vm 沙箱只抠 AttemptResults 这一个函数、需自包含」为由
      // 内联了一份 `PROOF_COLLAPSE_LINES` / `collapsePreview`，但经核实 g-374 的测试**并不**抠取
      // 该函数（tests 走 writeAttemptResults 的数据面），该理由不成立。内联副本的实际后果是：
      // 生产渲染用本地那份、42 条测试测的是模块导出那份，两份一旦漂移测试不会红。
      // 现在二者是同一份实现，阈值与逻辑都只有一处真源。截断仍按**完整行**切片（CRLF 先归一），
      // 因此绝不会把闭合/开启围栏切成半行。
      const foldLimit = PROOF_COLLAPSE_LINES;
      const metaLine = (r) => {
        const parts = [];
        if (r?.generated_at) parts.push(`${dgT("results.generatedAt")} ${r.generated_at}`);
        if (r?.source) parts.push(`source: ${r.source}`);
        if (r?.stop_reason) parts.push(`stop_reason: ${r.stop_reason}`);
        return parts.join(" ｜ ");
      };
      // g-374 F5：来源可辨——llm（详情级 LLM 摘要）/ deterministic（机器拼装，含 LLM 失败降级）/ manual（人工）。
      const sourceBadge = (r) => {
        if (!r?.source) return null;
        const s = r.source === "llm"
          ? dgT("results.sourceLlm")
          : (r.source === "manual" ? dgT("results.sourceManual") : dgT("results.sourceDeterministic"));
        const color = r.source === "llm"
          ? "var(--dsw-alias-state-success-primary, #3a3)"
          : (r.source === "manual" ? "var(--dsw-alias-state-warning-primary, #c93)" : "inherit");
        return h("span", { key: "src", style: { ...S.meta, fontSize: 11, color } }, s);
      };
      const badges = (r) => [
        sourceBadge(r),
        r?.truncated ? h("span", { key: "trunc", style: { ...S.meta, fontSize: 11 } }, dgT("results.truncatedBadge")) : null,
        r?.placeholder ? h("span", { key: "ph", style: { ...S.meta, fontSize: 11 } }, dgT("results.placeholderBadge")) : null,
        r?.degraded ? h("span", { key: "deg", style: { ...S.meta, fontSize: 11 } }, `${dgT("results.degradedBadge")} (${r.degraded})`) : null,
        // g-692 判据 3：自述与自动采集不一致时，**冲突必须在读取方一眼可见** —— 读取方不该
        // 翻完整篇 markdown 才发现「他说 3 个文件、git 说 5 个」。徽标只汇总条数，不裁决哪个对。
        conflictBadge(r),
      ].filter(Boolean);
      function conflictBadge(r) {
        const rows = Array.isArray(r?.report_block?.reconciliation) ? r.report_block.reconciliation : [];
        const n = rows.filter((x) => x?.state === "conflict").length;
        if (n === 0) return null;
        return h("span", {
          key: "conflict",
          title: dgT("results.conflictBadgeHint"),
          style: { ...S.meta, fontSize: 11, color: "var(--dsw-alias-state-warning-primary, #c93)" },
        }, dgT("results.conflictBadge", { n }));
      }
      // g-643：每条正文默认折叠前 10 行（判据 6）。折叠**不回退渲染器**：正文仍交给仓库内
      // GoalMarkdown（下方 `h(GoalMarkdown, { text: r.body })` 原样一句），只是未展开时用**局部
      // 副本** r2 承载「前 10 个完整行」——渲染器不变，只换喂给它的正文长度。
      const block = (key, title, r) => {
        const fold = collapsePreview(r?.body, foldLimit);
        const open = expandedBlocks[key] === true;
        const r2 = r && fold.collapsed && !open ? { ...r, body: fold.head } : r;
        return h("div", { key, style: { ...S.subCard, marginTop: 4 } },
          h("div", { style: { display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6 } },
            h("span", { style: { fontSize: 12, fontWeight: 700 } }, title),
            ...badges(r)),
          h("div", { style: { ...S.meta, fontSize: 11, marginTop: 2 } }, metaLine(r)),
          r2?.body
            ? h(GoalMarkdown, { text: r2.body })
            : h("div", { style: { ...S.meta, fontSize: 12, marginTop: 2 } }, dgT("results.emptyBody")),
          fold.collapsed
            ? h("button", {
                className: "dg-btn dg-results-collapse-toggle",
                style: { ...S.btn, fontSize: 11, padding: "0 8px", marginTop: 4 },
                title: dgT("results.collapseHint"),
                onClick: (e) => { e.stopPropagation(); toggleExpanded(key, !open); },
              }, open ? dgT("results.collapseCollapse") : dgT("results.collapseExpand", { n: fold.lines }))
            : null);
      };
      const sections = [];
      if (summary) sections.push(block("summary", dgT("results.summaryTitle"), summary));
      for (let i = 0; i < attempts.length; i++) {
        const r = attempts[i];
        sections.push(block(`att-${r?.attempt ?? i}`, `${dgT("results.attemptTitle")} ${r?.attempt ?? "?"}`, r));
      }
      // F3-a：用户可直接点击的「更新摘要」动作（进行中/成功/空态/失败都有可见反馈 + 归档文件名）。
      const baseName = (p) => String(p ?? "").split(/[\\/]/).pop();
      // 两步：① 先请**专用摘要子代理**（LLM，按目标详情写「改动/影响/值得注意」）落盘；
      //       ② 子代理不可用/启动失败 ⇒ 同一次点击内回退到零 LLM 确定性写入（用户不会看到空手而归）。
      const doRefresh = () => {
        if (busy) return;
        if (!graphUrl("/api/dsh-graph/refresh-results")) {
          setNote({ kind: "err", text: dgT("results.refreshNoWorkspace") });
          return;
        }
        setBusy(true);
        setNote({ kind: "busy", text: dgT("results.refreshing") });
        // 唯一网络出口：整个组件只有这一处 fetch，且只在点击回调内（无轮询、无挂载副作用）。
        const post = (payload) => fetch(graphUrl("/api/dsh-graph/refresh-results"), {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        }).then((r) => r.json().then((d) => ({ httpOk: r.ok, d })));
        post({ goal: props.goalId, llm: true })
          .then(({ httpOk, d }) => {
            if (d?.pending) {
              setNote({ kind: "busy", text: dgT("results.refreshPending") + (d.child_id ? "（child: " + d.child_id + "）" : "") });
              return null;
            }
            if (d?.cached) {
              // 成本/防抖：历史未变且已有 LLM 摘要 ⇒ 服务端直接命中缓存（零 LLM 调用）。
              setNote({ kind: "ok", text: dgT("results.refreshCached") });
              return null;
            }
            if (d?.fallback || d?.reason) {
              // 失败降级：服务端已写好 deterministic 并标注 fallback_reason（不抛错、不空手而归）。
              setNote(d?.fallback
                ? { kind: "skip", text: dgT("results.refreshFallbackNote") + (d.fallback_reason ? `（${d.fallback_reason}）` : "") }
                : { kind: "skip", text: `${dgT("results.refreshSkipped")}（${d.reason}）` });
              return null;
            }
            if (d?.ok) {
              setNote({
                kind: "ok",
                text: d.archive
                  ? `${dgT("results.refreshOk")} ｜ ${dgT("results.refreshArchived")} ${baseName(d.archive)}`
                  : `${dgT("results.refreshOk")} ｜ ${dgT("results.refreshFirst")}`,
              });
              return null;
            }
            if (!httpOk) {
              // 服务端 5xx/400（如 backlog 目标）：回退到确定性写入，仍给用户一个结果面。
              return post({ goal: props.goalId }).then(({ httpOk: ok2, d: det }) => {
                if (det?.ok) {
                  setNote({
                    kind: "ok",
                    text: (det.archive
                      ? `${dgT("results.refreshOk")} ｜ ${dgT("results.refreshArchived")} ${baseName(det.archive)}`
                      : `${dgT("results.refreshOk")} ｜ ${dgT("results.refreshFirst")}`) +
                      ` ｜ ${dgT("results.refreshFallback")}`,
                  });
                } else {
                  setNote({ kind: "err", text: dgT("results.refreshFail") + (det?.error ?? d?.error ?? "") });
                }
                return null;
              });
            }
            setNote({ kind: "err", text: dgT("results.refreshFail") + (d?.error ?? "") });
            return null;
          })
          .catch((e) => setNote({ kind: "err", text: dgT("results.refreshFail") + String(e?.message ?? e) }))
          .then(() => { if (typeof props.onRefreshed === "function") props.onRefreshed(); })
          .then(() => setBusy(false));
      };
      const noteColor = note?.kind === "err"
        ? "var(--dsw-alias-state-error-primary, #d66)"
        : note?.kind === "ok"
          ? "var(--dsw-alias-state-success-primary, #3a3)"
          : "inherit";
      return h("div", { key: "results", style: S.modalSection },
        h("div", { style: { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" } },
          h("div", { style: S.modalH }, dgT("results.title")),
          h("button", {
            className: "dg-btn",
            style: { ...S.btn, fontSize: 11, padding: "0 8px", opacity: busy ? 0.6 : 1 },
            disabled: busy ? true : undefined,
            title: dgT("results.refreshHint"),
            onClick: (e) => { e.stopPropagation(); doRefresh(); },
          }, busy ? dgT("results.refreshing") : dgT("results.refresh"))),
        note
          ? h("div", { style: { fontSize: 11, marginTop: 4, color: noteColor, opacity: note.kind === "skip" ? 0.85 : 1 } }, note.text)
          : null,
        omitted > 0
          ? h("div", { style: { ...S.meta, fontSize: 11, marginTop: 4 } }, `${dgT("results.omittedNote")}（${omitted}）`)
          : null,
        sections.length
          ? h("div", null, ...sections)
          : h("div", { style: { ...S.meta, fontSize: 12, marginTop: 4 } }, dgT("results.noResults")),
        h("div", { style: { ...S.meta, fontSize: 11, marginTop: 6, opacity: 0.75 } }, dgT("results.writeNote")));
    }

    function GoalModal(props) {
      useLocaleRevision();
      const [state, setState] = React.useState({ loading: true });
      const [tab, setTab] = React.useState("detail"); // "detail" | "worktree" | "results" | "context" | "activity"
      const [logSort, setLogSort] = React.useState("desc"); // "desc" | "asc"
      const [logFilter, setLogFilter] = React.useState(""); // "" 全部 / 事件名
      const [relaunchRoute, setRelaunchRoute] = React.useState(null); // g-109：最近一次重新执行的模型路由（显示兜底）
      const [criteriaOpen, setCriteriaOpen] = React.useState(false); // g-170：判据编辑弹窗（详情内「质量判据」标题处入口）
      const [renaming, setRenaming] = React.useState(false);
      const [newTitle, setNewTitle] = React.useState("");
      const [renameNote, setRenameNote] = React.useState(null);
      // g-158：类型编辑状态
      const [typeEditing, setTypeEditing] = React.useState(false);
      const [typeNote, setTypeNote] = React.useState(null);
      // g-148：load 提升到组件体，供 AcceptFeedback 通过 onRefresh 回调刷新详情
      const aliveRef = React.useRef(true);
      const lastWorktreesRef = React.useRef({});
      const removedWorktreesRef = React.useRef({});
      const load = React.useCallback(() =>
        fetch(graphUrl("/api/dsh-graph/goal", { id: props.id }))
          .then((r) => r.json())
          .then((data) => {
            if (!aliveRef.current) return;
            const wt = data.worktrees;
            if (wt?.status === "ok") {
              const next = { ...wt, items: { ...wt.items } };
              for (const [id, old] of Object.entries(lastWorktreesRef.current)) {
                if (!next.items[id]) {
                  // i18n-keep(category-a)：本地合成「已移除」哨兵值，仅供 formatWorktreeStatus 匹配映射为 dgT 词条，不直接渲染。
                  const removed = { ...old, status: "已移除" };
                  removedWorktreesRef.current[id] = removed;
                  next.items[id] = removed;
                }
              }
              for (const [id, removed] of Object.entries(removedWorktreesRef.current)) {
                if (!next.items[id]) next.items[id] = removed;
              }
              // i18n-keep(category-a)：过滤本地合成「已移除」哨兵（见上），非 UI 文案。
              lastWorktreesRef.current = Object.fromEntries(Object.entries(next.items).filter(([, v]) => v.status !== "已移除"));
              data = { ...data, worktrees: next };
            }
            setState({ loading: false, data });
          })
          .catch((e) => aliveRef.current && setState({ loading: false, error: String(e) })),
      [props.id]);
      React.useEffect(() => {
        aliveRef.current = true;
        load();
        const t = setInterval(load, 20000);
        return () => { aliveRef.current = false; clearInterval(t); };
      }, [load]);

      // g-219：删除卡片后局部移除（不整体重新 load 弹窗，避免丢未保存状态/闪烁/焦点丢失）。
      // kanban 侧在 delete-card 返回 ok 后下发 deletedCardSignal，此处按事件结果过滤本地 cards，
      // 幂等：卡片已不存在则不动；信号带 ts，重复消费同一信号无副作用。
      React.useEffect(() => {
        const sig = props.deletedCardSignal;
        if (!sig || sig.goalId !== props.id) return;
        setState((s) => {
          if (!s.data || !Array.isArray(s.data.cards)) return s;
          const cards = s.data.cards.filter((c) => c.id !== sig.cardId);
          if (cards.length === (s.data.cards ?? []).length) return s; // 幂等：不存在则不动
          return { ...s, data: { ...s.data, cards } };
        });
        props.onDeletedCardHandled?.();
      }, [props.deletedCardSignal, props.id]);

      // g-181：主 overlay backdrop 误关保护（内容起点后释放到 backdrop 的合成 click 吞掉）
      const backdropGuard = useBackdropClose(props.onClose);

      // g-270：代码围栏感知的小节提取函数，围栏内的 ## 标题不被误判为分隔符
      // g-385：围栏识别改用 markdown.js 共享的 computeClosedFenceMask（与 core 同一口径）——
      // 原朴素 toggle 在「四反引号围栏内含三反引号示例」的合法文档里会翻转错位，
      // 使后续 `## 质量判据` 被误判为仍在围栏内而整节失踪。
      const section = (body, name) => {
        if (!body) return null;
        const lines = body.split("\n");
        const head = `## ${name}`;
        const fenceMask = computeClosedFenceMask(lines);
        let start = -1;
        for (let i = 0; i < lines.length; i++) {
          if (!fenceMask[i] && lines[i].trim() === head) {
            start = i;
            break;
          }
        }
        if (start < 0) return null;
        let end = lines.length;
        for (let i = start + 1; i < lines.length; i++) {
          if (!fenceMask[i] && lines[i].startsWith("## ")) {
            end = i;
            break;
          }
        }
        return lines.slice(start + 1, end).join("\n").trim();
      };

      let content;
      let headMeta = null;   // 标题下 1-2 行：状态/泳道/版本/评审 + 等待/状态摘要
      let livePanel = null;  // 📡 会话实时：紧随摘要行
      let observationPanel = null; // g-697：最新 attempt 的三概念观测（Activity / Progress / Health）
      let hostExecutionPanel = null; // g-751：宿主执行事实（与工作流状态分开）
      if (state.loading) content = dgT("common.loading");
      else if (state.error) content = dgT("goal.requestFail") + state.error;
      else if (state.data.error) content = dgT("goal.requestFail") + state.data.error;
      else {
        const d = state.data;
        // i18n-keep(category-a)：goal.md 正文的固定中文区段名（「目标描述」「质量判据」为数据格式契约，非 UI 文案）。
        const desc = d.description ?? section(d.body, "目标描述");
        const crit = section(d.body, "质量判据");
        const meta = d.meta ?? {};
        const status = String(meta.status ?? "unknown");
        const stage = STAGES.find((s) => s.key === stageOf(status));
        const deps = (Array.isArray(meta.depends_on) ? meta.depends_on : []).map((x) => String(x?.goal ?? x));
        const lastAtt = (d.attempts ?? []).slice(-1)[0];
        const statusLine = lastAtt?.status_line ?? null;
        observationPanel = lastAtt?.observation
          ? h(ObservationPanel, { key: "observation", observation: lastAtt.observation })
          : null;
        hostExecutionPanel = lastAtt?.host_execution
          ? h(HostExecutionPanel, { key: "execution", execution: lastAtt.host_execution })
          : null;
        const isVersionHidden = meta.version && Array.isArray(props.hiddenVersionSlugs) && props.hiddenVersionSlugs.includes(meta.version);
        const bits = [
          props.id,
          dgT("status.label") + (STATUS_LABEL[status] ?? status),
          stage ? dgT("stage.label") + stage.label : null,
          dgT("goal.ownership") + (meta.version ? dgT("modal.ownershipVersion", { version: meta.version }) : dgT("modal.ownershipStandalone")),
          meta.review?.reviewer === "human" ? dgT("modal.humanReview") : meta.review?.reviewer === "ai" ? dgT("modal.aiReview") : null,
        ].filter(Boolean);
        const pendingDeps = deps.filter((d) => props.goalStatus?.[d] !== "delivered");
        const metDeps = deps.filter((d) => props.goalStatus?.[d] === "delivered");
        headMeta = [
          h("div", {
            key: "m1",
            style: {
              ...S.meta,
              display: "flex",
              alignItems: "center",
              flexWrap: "wrap",
              gap: "4px 6px",
              marginTop: 4,
              minWidth: 0,
              maxWidth: "100%",
            },
          },
            h("span", null, bits.join(" ｜ ")),
            // g-494：tags 模块关闭 ⇒ 标签编辑器入口从界面移除（隐藏，不是置灰）。
            // 判据 4（不留孤儿 UI）：与编辑器**成对**的那个 `｜` 分隔符必须一并消失 ——
            // 两者同处一个条件分支，绝不留下悬空分隔符或空占位。
            moduleEnabled(props.modules, "tags")
              ? h(React.Fragment, null,
                  h("span", { style: { opacity: 0.5, userSelect: "none" } }, "｜"),
                  h(GoalTagsEditor, {
                    goalId: props.id,
                    tags: meta.tags ?? props.tags,
                    onChange: () => { load(); props.onTagsChanged?.(); },
                  }))
              : null,
            h("span", { style: { opacity: 0.4, userSelect: "none" } }, "·"),
            h(GoalBudgetEditor, {
              goalId: props.id,
              // 唯一真源 = goal frontmatter 的 meta.task_budget_seconds（goalDetail 直接下发 doc.meta）。
              meta,
              onChange: () => { load(); props.onTagsChanged?.(); },
            })
          ),
          // g-223：归属版本在看板中被隐藏时的友好提示与恢复显示入口
          isVersionHidden
            ? h("div", {
                key: "m-hidden-warn",
                style: {
                  ...S.meta,
                  color: "var(--dsw-alias-state-warn-label, #e0a53a)",
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  marginTop: 2,
                },
              },
                dgT("modal.versionHidden", { version: meta.version }),
                props.onUnhideVersion
                  ? h("button", {
                      style: { ...S.btn, fontSize: 11, padding: "1px 6px" },
                      className: "dg-btn",
                      title: dgT("modal.unhideVersion"),
                      onClick: () => props.onUnhideVersion(meta.version),
                    }, dgT("modal.unhideVersion"))
                  : null)
            : null,
          pendingDeps.length
            ? h("div", { key: "m2", style: { ...S.meta, color: "var(--dsw-alias-state-warn-label, #e0a53a)" } }, dgT("card.waitingDep", { deps: pendingDeps.join(", ") }))
            : null,
          metDeps.length
            ? h("div", { key: "m2b", style: { ...S.meta, color: "var(--dsw-alias-label-primary, #3aa675)" } }, dgT("card.depsSatisfied", { deps: metDeps.join(", ") }))
            : null,
          status === "blocked" && meta.blocked_reason
            ? h("div", { key: "m3", style: { ...S.meta, color: "var(--dsw-alias-state-error-primary, #d66)" } }, "⛔ " + meta.blocked_reason)
            : null,
        ];
        // g-107：📡 会话实时面板上移至标题与状态摘要下方（默认折叠，点击展开）
        // g-109 判据反馈：最新 attempt 无 child_id（子代理启动失败）时也给出「重新执行」兜底区
        // g-107 & g-200：实时会话面板（仅展示 Goal 自身的执行 attempt，排除收集子代理）
        const att = (d.attempts ?? []).filter((a) => a.child_id && a.executor !== "agent:collect").slice(-1)[0];
        const anyAtt = (d.attempts ?? []).filter((a) => a.executor !== "agent:collect").length > 0;
        livePanel = att
          ? h(SessionPanel, { parentId: att.parent_session_id, childId: att.child_id, collapsible: true,
                              provider: att.provider, model: att.model, modelRoute: att.model_route,
                              subagentMode: att.mode ?? null,
                              statusLine: lastAtt?.status_line ?? null,
                              goalId: props.id, relaunchKind: "exec",
                              relaunchRoute, onRelaunched: setRelaunchRoute,
                              // g-190：解绑控件数据（attemptId/bindingToken；成功解绑后刷新详情与看板）
                              attemptId: att.id,
                              bindingToken: att.binding_token ?? null,
                              onDetached: () => { load(); props.onRefresh?.(); } })
          : anyAtt
            ? h("div", { key: "relaunch-fallback", style: { ...S.livePanel, marginTop: 6 } },
                h("div", { style: { ...S.meta, marginBottom: 2 } }, dgT("modal.relaunchFallback")),
                h(ReExecBox, { goalId: props.id, kind: "exec", goalType: d?.meta?.type, onRelaunched: setRelaunchRoute }))
            : null;

        // g-a92e1406：tab 内容（占位文案视觉降级：trim 后以「（待」开头 → 小字灰色放标题右侧）
        // 识别逻辑：trim 后以「（待」开头或与国际化占位符匹配 → 占位；若占位后仍有正文，剥离占位行只显示正文
        // i18n-keep(category-a)：以下「（待…」中文字面量用于匹配 goal.md 数据中的遗留中文占位符，非 UI 文案源。
        function isPlaceholder(text) {
          const t = String(text ?? "").trim();
          return t.startsWith("（待") || t === dgT('criteria.pending') || t === dgT('criteria.pendingDetail') || t === dgT('criteria.toBeFilled');
        }
        function parsePlaceholder(text) {
          const t = String(text ?? "").trim();
          if (t === "（待登记；进入 in_progress 前必须非空且已确认）" || t === dgT('criteria.pendingDetail')) {
            return { isPh: true, marker: dgT('criteria.pendingDetail'), body: "" };
          }
          if (t === "（待登记）" || t === dgT('criteria.pending')) {
            return { isPh: true, marker: dgT('criteria.pending'), body: "" };
          }
          // i18n-keep(category-a)：匹配 goal.md 数据中的遗留中文占位符，非 UI 文案源。
          if (t === "（待填写）" || t === dgT('criteria.toBeFilled')) {
            return { isPh: true, marker: dgT('criteria.toBeFilled'), body: "" };
          }
          if (!t.startsWith("（待")) return { isPh: false, marker: null, body: t };
          // i18n-keep(category-a)：匹配 goal.md 数据中的遗留中文占位符前缀（「（待…）」），非 UI 文案源。
          const m = t.match(/^（待[^）]*）/);
          let marker = m ? m[0] : dgT('criteria.toBeFilled');
          if (marker.includes("必须非空且已确认")) marker = dgT('criteria.pendingDetail');
          else if (marker.includes("登记")) marker = dgT('criteria.pending');
          else if (marker.includes("填写")) marker = dgT('criteria.toBeFilled');
          const rest = t.replace(/^（待[^）]*）\s*/, "").trim();
          return { isPh: true, marker, body: rest };
        }
        // g-170：titleExtra 渲染在小节标题右侧（判据编辑入口用）
        function sectionBlock(key, title, body, extra, hideBodyWhenExtra, titleExtra) {
          const { isPh, marker, body: content } = parsePlaceholder(body);
          return h("div", { key, style: S.modalSection },
            h("div", { style: S.modalH },
              title,
              isPh && !content ? h("span", { style: { ...S.meta, fontSize: 12, marginLeft: 6, fontWeight: 400 } }, marker) : null,
              titleExtra ?? null),
            hideBodyWhenExtra && extra != null ? null : (isPh && !content ? null : content),
            extra ?? null);
        }
        // 判断是否是 backlog 目标（backlog 目标不能建卡）
        const isBacklog = d.goalFile && d.goalFile.includes("/backlog/") && !d.goalFile.endsWith("/goal.md");
        const detailTab = [
          desc != null ? h(DescriptionBox, { key: "description", goalId: props.id, description: desc, onRefresh: load,
            // g-736：描述引用的附件安全元数据（core 只读投影）+ 模块开关（attachments 关闭时不显示附件管理 UI）
            descriptionAttachments: d.description_attachments || undefined,
            // g-736：描述内图片附件上传走后端 /api/dsh-graph/store-attachment
            peers: props.goalOptions, onRelationsChanged: props.onRelationsChanged, modules: props.modules,
            // rel-display-018：只读关系清单的数据源与跳转入口（均由看板侧传入，见 kanban.js GoalModal props）
            relations: props.relations, onOpenGoal: props.onOpenGoal,
            extra: h(AcceptFeedback, { goalId: props.id, goalPath: String(d.goalFile ?? "").replace(/^.*?(?=\.dsh-graph[\\/])/, ""), title: d.title ?? props.title, description: desc, criteria: crit, status, events: d.events, attempts: d.attempts, supervisorSession: props.supervisorSession, onRefresh: load, onPmStarted: props.onPmStarted, onPmFinished: props.onPmFinished, onClose: props.onClose, goalType: d.meta.type, reviewState: d.review_state }) }) : null,
          // g-109：判据栏只在 ready 及之后阶段显示 checklist（已确认可勾选），早期阶段只显示纯文本
          // g-170：「✏️ 判据」编辑入口放在小节标题处（负责人 2026-08-25 指示），点击打开判据编辑弹窗
          crit != null ? sectionBlock("c", dgT("section.criteria"), crit,
            !isPlaceholder(crit) && ["ready", "in_progress", "review", "delivered"].includes(status)
              // g-478：判据反馈在「无活执行会话」时回退直发主管会话，故补传 supervisorSession
              //（与上方 AcceptFeedback 同一来源 props.supervisorSession，见 kanban.js GoalModal props）。
              ? h(CriteriaChecklist, { goalId: props.id, crit, att, supervisorSession: props.supervisorSession, onClose: props.onClose })
              : null, true,
            h("button", {
              style: { ...S.btnPrimary, fontSize: 11, padding: "1px 6px", marginLeft: 6, verticalAlign: "middle", opacity: 1 },
              className: "dg-btn",
              title: dgT("section.criteriaEditTooltip"),
              onClick: (e) => { e.stopPropagation(); setCriteriaOpen(true); },
            }, dgT("common.edit"))) : null,
          (d.cards ?? []).length
            ? h("div", { key: "k", style: S.modalSection },
                h("div", { style: S.modalH }, dgT("section.infoCollect")),
                d.cards.map((c) => h("div", {
                  key: c.id,
                  style: { ...S.subCard, cursor: "pointer" },
                  className: "dg-sub",
                  title: dgT("card.clickToOpenDrawer"),
                  onClick: (e) => {
                    e.stopPropagation();
                    if (props.onOpenCard) {
                      props.onOpenCard(props.id, c.id);
                    }
                  },
                },
                  h("div", { style: { display: "flex", alignItems: "center", gap: 4 } },
                    h("span", { style: { flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } },
                      `${CARD_STATUS_ICON[c.status] ?? c.status} ｜ ${c.title}`),
                    c.scope === "shared"
                      ? h("span", { style: { flexShrink: 0, fontSize: 10, padding: "0 4px", borderRadius: 3, background: "rgba(58,166,117,.18)", color: "var(--dsw-alias-state-success-label, #3aa675)" } },
                          dgT("card.sharedBadge"))
                      : null))),
                isBacklog
                  ? h("div", { style: { ...S.meta, marginTop: 4 } }, dgT("section.backlogNoCards"))
                  : h(AddCardBox, { goalId: props.id, supervisorSession: props.supervisorSession, onRefresh: load }))
            : h("div", { key: "k", style: S.modalSection },
                h("div", { style: S.modalH }, dgT("section.infoCollect")),
                h("div", { style: S.meta }, dgT("section.noCards")),
                isBacklog
                  ? h("div", { style: { ...S.meta, marginTop: 4 } }, dgT("section.backlogNoCards"))
                  : h(AddCardBox, { goalId: props.id, supervisorSession: props.supervisorSession, onRefresh: load })),
        ];
        // g-150：执行上下文 tab（handoff + 最近指令 + 评论）
        const contextTab = [
          h(HandoffBox, { key: "hf", goalId: props.id, handoff: d.handoff, attempts: d.attempts, onRefresh: load }),
          h(DirectiveBox, { key: "dir", goalId: props.id, directive: d.directive, onRefresh: load }),
          h(CommentsBox, { key: "cmt", goalId: props.id, comments: d.comments ?? [], onRefresh: load }),
        ];
        // g-276：独立 worktree tab（默认全量展开，无折叠开关；delivered 时展示清理候选）
        const worktreeTab = [
          h(AttemptWorktrees, { key: "worktrees", attempts: d.attempts, worktrees: d.worktrees }),
          status === "delivered" ? h(WorktreeCandidates, { key: "wt-candidates", goalId: props.id }) : null,
        ];
        // g-374 F1/F3：「完成摘要」tab（results.md + results-att-*.md，attempt 倒序）；
        // F3-a 在该 tab 内提供可直接点击的「更新摘要」动作（onRefreshed 重载详情显示新摘要）。
        // g-643：完成证明区在「完成摘要」tab 顶部（先证据、后叙述），与摘要组件并列——
        // 摘要有自己的可写动作与折叠状态，证明区保持只读，两者互不拖累。
        const resultsTab = [
          h(GoalProofPanel, { key: "proof", proof: d.proof, modules: props.modules }),
          h(AttemptResults, { key: "results", results: d.results, goalId: props.id, onRefreshed: load }),
        ];
        const activityTab = (() => {
          const meaningful = (d.events ?? []).filter((e) => MEANINGFUL.has(e.event));
          if (!meaningful.length) {
            return [h("div", { key: "empty", style: S.meta }, dgT("section.noActivity"))];
          }
          // 简单筛选：按事件类型过滤；排序：按 ts 升/降
          const filtered = logFilter ? meaningful.filter((e) => e.event === logFilter) : meaningful;
          const sorted = [...filtered].sort((a, b) =>
            logSort === "asc" ? String(a.ts).localeCompare(String(b.ts))
                              : String(b.ts).localeCompare(String(a.ts)));
          const typeOptions = [...MEANINGFUL].map((ev) =>
            h("option", { key: ev, value: ev }, EVENT_LABEL[ev] ?? ev));
          const th = { textAlign: "left", padding: "4px 8px", fontWeight: 700,
                       borderBottom: "1px solid rgba(128,128,128,.45)", fontSize: 12 };
          const td = { padding: "3px 8px", borderBottom: "1px solid rgba(128,128,128,.12)", fontSize: 12 };
          return [
            // 排序 / 筛选工具条
            h("div", { key: "tools", style: { display: "flex", gap: 8, alignItems: "center", marginBottom: 6 } },
              h("span", { style: { ...S.meta, fontSize: 11 } }, dgT("activity.total", { count: sorted.length })),
              h("select", {
                value: logFilter,
                onChange: (e) => setLogFilter(e.target.value),
                style: S.select,
                className: "dg-select",
              },
                h("option", { value: "" }, dgT("activity.allTypes")), ...typeOptions),
              h("button", {
                onClick: () => setLogSort(logSort === "asc" ? "desc" : "asc"),
                style: { ...S.btn },
                className: "dg-btn",
              }, logSort === "asc" ? dgT("activity.timeAsc") : dgT("activity.timeDesc"))),
            // 事件日志表格：时间 / 事件 / 执行者
            h("table", { key: "tbl", style: { width: "100%", borderCollapse: "collapse" } },
              h("thead", null, h("tr", null,
                h("th", { style: th }, dgT("activity.colTime")),
                h("th", { style: th }, dgT("activity.colEvent")),
                h("th", { style: th }, dgT("activity.colActor")))),
              h("tbody", null,
                sorted.map((e, i) => {
                  const { when, what, who } = eventParts(e);
                  return h("tr", { key: i, style: i % 2 ? { background: "rgba(128,128,128,.05)" } : undefined },
                    h("td", { style: { ...td, whiteSpace: "nowrap", opacity: 0.85 } }, when),
                    h("td", { style: td }, what),
                    h("td", { style: { ...td, whiteSpace: "nowrap", opacity: 0.7 } }, who));
                }))),
          ];
        })();

        content = [
          // g-a92e1406：tab 切换栏（页签式——选中页签与下方面板同底色、无下边框、下移覆盖分隔线，
          // 从面板"长出"形成视觉关联；未选中页签扁平透明，区别于普通按钮）
          h("div", {
            key: "tabs",
            style: { display: "flex", gap: 4, marginTop: 12, alignItems: "flex-end",
                     borderBottom: "1px solid rgba(128,128,128,.35)" },
            className: "dg-tab",
          },
            h("button", {
              style: {
                fontSize: 12, padding: "5px 14px", cursor: "pointer",
                marginBottom: -1, borderRadius: "6px 6px 0 0",
                border: "1px solid " + (tab === "detail" ? "rgba(128,128,128,.35)" : "transparent"),
                borderBottom: "none",
                background: tab === "detail" ? "rgba(128,128,128,.10)" : "transparent",
                fontWeight: tab === "detail" ? 700 : 400,
                color: tab === "detail" ? "var(--dsw-alias-label-primary, #8ab4ff)" : "inherit",
                opacity: tab === "detail" ? 1 : 0.7,
              },
              onClick: () => setTab("detail"),
            }, dgT("tab.detail")),
            h("button", {
              style: {
                fontSize: 12, padding: "5px 14px", cursor: "pointer",
                marginBottom: -1, borderRadius: "6px 6px 0 0",
                border: "1px solid " + (tab === "worktree" ? "rgba(128,128,128,.35)" : "transparent"),
                borderBottom: "none",
                background: tab === "worktree" ? "rgba(128,128,128,.10)" : "transparent",
                fontWeight: tab === "worktree" ? 700 : 400,
                color: tab === "worktree" ? "var(--dsw-alias-label-primary, #8ab4ff)" : "inherit",
                opacity: tab === "worktree" ? 1 : 0.7,
              },
              onClick: () => setTab("worktree"),
            }, dgT("tab.worktree")),
            h("button", {
              style: {
                fontSize: 12, padding: "5px 14px", cursor: "pointer",
                marginBottom: -1, borderRadius: "6px 6px 0 0",
                border: "1px solid " + (tab === "results" ? "rgba(128,128,128,.35)" : "transparent"),
                borderBottom: "none",
                background: tab === "results" ? "rgba(128,128,128,.10)" : "transparent",
                fontWeight: tab === "results" ? 700 : 400,
                color: tab === "results" ? "var(--dsw-alias-label-primary, #8ab4ff)" : "inherit",
                opacity: tab === "results" ? 1 : 0.7,
              },
              onClick: () => setTab("results"),
            }, dgT("tab.results")),
            h("button", {
              style: {
                fontSize: 12, padding: "5px 14px", cursor: "pointer",
                marginBottom: -1, borderRadius: "6px 6px 0 0",
                border: "1px solid " + (tab === "activity" ? "rgba(128,128,128,.35)" : "transparent"),
                borderBottom: "none",
                background: tab === "activity" ? "rgba(128,128,128,.10)" : "transparent",
                fontWeight: tab === "activity" ? 700 : 400,
                color: tab === "activity" ? "var(--dsw-alias-label-primary, #8ab4ff)" : "inherit",
                opacity: tab === "activity" ? 1 : 0.7,
              },
              onClick: () => setTab("activity"),
            }, dgT("tab.activity")),
            h("button", {
              style: {
                fontSize: 12, padding: "5px 14px", cursor: "pointer",
                marginBottom: -1, borderRadius: "6px 6px 0 0",
                border: "1px solid " + (tab === "context" ? "rgba(128,128,128,.35)" : "transparent"),
                borderBottom: "none",
                background: tab === "context" ? "rgba(128,128,128,.10)" : "transparent",
                fontWeight: tab === "context" ? 700 : 400,
                color: tab === "context" ? "var(--dsw-alias-label-primary, #8ab4ff)" : "inherit",
                opacity: tab === "context" ? 1 : 0.7,
              },
              onClick: () => setTab("context"),
            }, dgT("tab.context")),
            // g-129: goal.md 链接放在 tab 行右侧
            d.goalFile
              ? h("div", { style: { marginLeft: "auto", display: "flex", alignItems: "center", gap: 4, marginBottom: 1 } },
                  h("span", { style: { fontSize: 11, opacity: 0.7 } }, "📄 goal.md"),
                  h("button", {
                    style: { ...S.btn, fontSize: 11, padding: "1px 6px" },
                    className: "dg-btn",
                    title: dgT("tab.openFile"),
                    onClick: async (e) => {
                      e.stopPropagation();
                      // g-732：改走 DSH 内置右侧栏文件预览（不再交给系统外部程序）
                      const r = await openInSidebar(d.goalFile, { sessionId: props.sessionId });
                      if (r.opened) { showToast(dgT("tab.sidebarOpened")); return; }
                      await copyText(d.goalFile);
                      if (r.error) { showToast(dgT("tab.openFailed") + openErrorText(r.error)); }
                      else { showToast(dgT("tab.pathCopiedNoOpen")); }
                    },
                  }, dgT("tab.openFile")),
                  h("button", {
                    style: { ...S.btn, fontSize: 11, padding: "1px 6px" },
                    className: "dg-btn",
                    title: dgT("tab.copyPath"),
                    onClick: async (e) => { e.stopPropagation(); const ok = await copyText(d.goalFile); if (ok) showToast(dgT("tab.pathCopied")); },
                  }, dgT("tab.copyPath")))
              : null),
          // 面板容器：与页签一体（上边框由 tab 栏分隔线承接），包住当前 tab 内容
          h("div", {
            key: "panel",
            style: { border: "1px solid rgba(128,128,128,.35)", borderTop: "none",
                     borderRadius: "0 6px 6px 6px", padding: "10px 12px",
                     background: "rgba(128,128,128,.06)" },
          }, tab === "detail" ? detailTab : tab === "worktree" ? worktreeTab : tab === "results" ? resultsTab : tab === "context" ? contextTab : activityTab),
        ];
      }

      const doRename = async () => {
        const t = newTitle.trim();
        if (!t) { setRenameNote(dgT("goal.renameEmpty")); return; }
        if (t === (props.title ?? props.id)) { setRenaming(false); return; }
        try {
          const r = await fetch(graphUrl("/api/dsh-graph/rename-goal"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ goal: props.id, title: t }),
          });
          const data = await r.json();
          if (data.ok) {
            setRenaming(false);
            setRenameNote(null);
            // 刷新详情数据
            const goalRes = await fetch(graphUrl("/api/dsh-graph/goal", { id: props.id }));
            const goalData = await goalRes.json();
            if (!goalData.error) setState({ loading: false, data: goalData });
            // 触发父组件刷新看板
            if (props.onRenamed) props.onRenamed(props.id, t);
          } else {
            setRenameNote(dgT("goal.renameFail") + (data.error || dgT("drag.unknownError")));
          }
        } catch (e) {
          setRenameNote(dgT("drag.requestFail") + String(e?.message ?? e));
        }
      };

      // g-158：设置目标类型（只改 type，不改变量生命周期语义）
      const doSetType = async (newType) => {
        setTypeNote(null);
        try {
          const r = await fetch(graphUrl("/api/dsh-graph/set-goal-type"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ goal: props.id, type: newType }),
          });
          const data = await r.json();
          if (data.ok) {
            setTypeEditing(false);
            setTypeNote(null);
            // 刷新详情数据
            const goalRes = await fetch(graphUrl("/api/dsh-graph/goal", { id: props.id }));
            const goalData = await goalRes.json();
            if (!goalData.error) setState({ loading: false, data: goalData });
            if (props.onRenamed) props.onRenamed(); // 刷新看板
          } else {
            setTypeNote(dgT("goal.typeSetFail") + (data.error || dgT("drag.unknownError")));
          }
        } catch (e) {
          setTypeNote(dgT("drag.requestFail") + String(e?.message ?? e));
        }
      };

      // g-110: 归档/取消归档操作
      const [archiveNote, setArchiveNote] = React.useState(null);
      const isArchived = state.data?.meta?.archived === true;
      const canArchive = ["draft", "planning", "delivered"].includes(state.data?.meta?.status);
      // g-138：暂缓操作（仅版本/standalone 目标，二次确认）
      const [postponeConfirm, setPostponeConfirm] = React.useState(false);
      const [postponeNote, setPostponeNote] = React.useState(null);
      const goalFile = String(state.data?.goalFile ?? "");
      const isBacklogGoal = goalFile.includes("/backlog/") || goalFile.includes("\\\\backlog\\\\");
      // g-352：独立目标 = 不在 backlog、也不属于任何版本（meta.version 为空）。
      // 用于把「独立目标」从排期选项里去掉（已在独立目标上再选独立目标是空操作）。
      const isStandaloneGoal = !isArchived && !isBacklogGoal && !state.data?.meta?.version;
      const canPostpone = !isArchived && !isBacklogGoal && Boolean(state.data?.meta?.status);
      // g-287：历史遗留的「非 backlog draft」转入规划入口。
      // 该状态在 g-287 之后不再由自然路径产生（独立/版本目标创建即 planning），此入口纯为
      // 兼容旧看板数据（旧版本创建的独立目标 status=draft）。复用既有 transition（状态机
      // draft→planning 本就允许，无需改核心）。backlog 下的 draft 绝不显示该入口——否则会出现
      // 「状态 planning 却位于 backlog/」的不自洽状态；backlog 卡片的正确路径是「排期」。
      const [planEntryNote, setPlanEntryNote] = React.useState(null);
      const [planEntryBusy, setPlanEntryBusy] = React.useState(false);
      const canEnterPlanning = !isArchived && !isBacklogGoal && state.data?.meta?.status === "draft";
      // g-140: 删除操作（仅已归档目标可删除，二次确认）
      const [deleteConfirm, setDeleteConfirm] = React.useState(false);
      const [deleteNote, setDeleteNote] = React.useState(null);

      const doArchive = async () => {
        try {
          const r = await fetch(graphUrl("/api/dsh-graph/archive"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ goal: props.id }),
          });
          const data = await r.json();
          if (data.ok) {
            setArchiveNote(dgT("goal.archivedSuccess"));
            showToast(dgT("goal.archivedSuccess"));
            props.onArchived?.(); // 刷新看板：归档后卡片立即消失
            // 刷新详情
            const goalRes = await fetch(graphUrl("/api/dsh-graph/goal", { id: props.id }));
            const goalData = await goalRes.json();
            if (!goalData.error) setState({ loading: false, data: goalData });
          } else {
            setArchiveNote(dgT("goal.archiveFail") + (data.error || dgT("drag.unknownError")));
          }
        } catch (e) {
          setArchiveNote(dgT("drag.requestFail") + String(e?.message ?? e));
        }
      };

      // g-287：把历史遗留的非 backlog 草稿目标转入规划（复用既有 transition 端点）。
      // 成功后刷新详情与看板卡片，使卡片即时显示「规划中」且可派发执行。
      const doEnterPlanning = async () => {
        if (planEntryBusy) return;
        setPlanEntryBusy(true);
        setPlanEntryNote(null);
        try {
          const r = await fetch(graphUrl("/api/dsh-graph/transition"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ goal: props.id, to: "planning", reason: dgT("goal.planEntryReason") }),
          });
          const data = await r.json();
          if (data.ok) {
            setPlanEntryNote(dgT("goal.planEntrySuccess"));
            showToast(dgT("goal.planEntrySuccess"));
            await load();
            props.onArchived?.();
          } else {
            setPlanEntryNote(dgT("goal.planEntryFail") + (data.error || dgT("drag.unknownError")));
          }
        } catch (e) {
          setPlanEntryNote(dgT("drag.requestFail") + String(e?.message ?? e));
        }
        setPlanEntryBusy(false);
      };

      // g-138：二次确认后调用单向暂缓接口，成功后关闭详情并刷新看板
      const doPostpone = async () => {
        try {
          const r = await fetch(graphUrl("/api/dsh-graph/postpone"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ goal: props.id }),
          });
          const data = await r.json();
          if (data.ok) {
            setPostponeNote(dgT("goal.postponeSuccess"));
            showToast(dgT("goal.postponeSuccessMsg"));
            setPostponeConfirm(false);
            props.onArchived?.();
            props.onClose?.();
          } else {
            setPostponeNote(dgT("goal.postponeFail") + (data.error || dgT("drag.unknownError")));
          }
        } catch (e) {
          setPostponeNote(dgT("drag.requestFail") + String(e?.message ?? e));
        }
      };

      const doUnarchive = async () => {
        try {
          const r = await fetch(graphUrl("/api/dsh-graph/unarchive"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ goal: props.id }),
          });
          const data = await r.json();
          if (data.ok) {
            setArchiveNote(dgT("goal.unarchivedSuccess"));
            showToast(dgT("goal.unarchivedSuccess"));
            props.onArchived?.(); // 刷新看板：取消归档后卡片回到看板
            // 刷新详情
            const goalRes = await fetch(graphUrl("/api/dsh-graph/goal", { id: props.id }));
            const goalData = await goalRes.json();
            if (!goalData.error) setState({ loading: false, data: goalData });
          } else {
            setArchiveNote(dgT("goal.unarchiveFail") + (data.error || dgT("drag.unknownError")));
          }
        } catch (e) {
          setArchiveNote(dgT("drag.requestFail") + String(e?.message ?? e));
        }
      };

      // g-140: 删除已归档目标（仅已归档目标可删除，二次确认）
      const doDelete = async () => {
        try {
          const r = await fetch(graphUrl("/api/dsh-graph/delete"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ goal: props.id }),
          });
          const data = await r.json();
          if (data.ok) {
            setDeleteNote(dgT("goal.deleteSuccess"));
            showToast(dgT("goal.deleteSuccessMsg"));
            props.onArchived?.(); // 刷新看板：删除后卡片立即消失
            setDeleteConfirm(false);
          } else {
            setDeleteNote(dgT("goal.deleteFail") + (data.error || dgT("drag.unknownError")));
          }
        } catch (e) {
          setDeleteNote(dgT("drag.requestFail") + String(e?.message ?? e));
        }
      };

      // g-158：当前目标类型（从 state.data.meta.type 读取，回退 task）与类型色
      const currentType = normalizeGoalType(state.data?.meta?.type);
      const currentTypeColor = goalTypeColor(currentType);

      const titleEl = renaming
        ? h("div", { style: { display: "flex", alignItems: "center", gap: 6, marginTop: 4 } },
            h("span", null, "🎯"),
            h("input", {
              style: { ...S.promptInput, flex: 1, fontSize: 15, fontWeight: 700 },
              value: newTitle,
              onChange: (e) => setNewTitle(e.target.value),
              onKeyDown: (e) => { if (e.key === "Enter") doRename(); if (e.key === "Escape") setRenaming(false); },
              autoFocus: true,
            }),
            h("button", {
              style: { ...S.btn, padding: "2px 10px" }, className: "dg-btn",
              onClick: doRename,
            }, dgT("common.confirm")),
            h("button", {
              style: { ...S.btn, padding: "2px 10px" }, className: "dg-btn",
              onClick: () => { setRenaming(false); setRenameNote(null); },
            }, dgT("common.cancel")),
            renameNote ? h("span", { style: { ...S.meta, fontSize: 11, marginLeft: 4 } }, renameNote) : null)
        : h("div", { style: { display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" } },
            // g-158：类型标记 badge（标题最左侧，颜色与弹窗顶部边框、卡片左栏同源）
            h("span", {
              style: {
                display: "inline-flex", alignItems: "center", justifyContent: "center",
                width: 20, height: 20, lineHeight: "20px", borderRadius: 4, fontSize: 12, fontWeight: 700,
                background: currentTypeColor, color: "#fff", cursor: "pointer", flexShrink: 0,
              },
              title: dgT("goal.typeLabel", { type: GOAL_TYPE_LABELS[currentType] }),
              onClick: (e) => { e.stopPropagation(); setTypeEditing(!typeEditing); setTypeNote(null); },
            }, GOAL_TYPE_ABBREV[currentType]),
            // g-158：类型选择器弹出（点击 badge 展开）
            typeEditing
              ? h("div", { style: { display: "inline-flex", gap: 4, alignItems: "center", verticalAlign: "middle" } },
                  ...GOAL_TYPES.map((t) =>
                    h("button", {
                      key: t,
                      style: {
                        width: 20,
                        height: 20,
                        boxSizing: "border-box",
                        padding: 0,
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        cursor: "pointer",
                        fontSize: 11,
                        fontWeight: 700,
                        lineHeight: 1,
                        borderRadius: 4,
                        border: "1px solid " + (t === currentType ? goalTypeColor(t) : goalTypeColor(t) + "66"),
                        background: t === currentType ? goalTypeColor(t) : goalTypeColor(t) + "18",
                        color: t === currentType ? "#fff" : goalTypeColor(t),
                        boxShadow: t !== currentType ? "inset 0 0 4px " + goalTypeColor(t) + "22" : "none",
                        flexShrink: 0,
                      },
                      className: "dg-btn",
                      title: GOAL_TYPE_LABELS[t],
                      onClick: () => doSetType(t),
                    }, GOAL_TYPE_ABBREV[t])),
                  h("button", {
                    style: {
                      width: 20,
                      height: 20,
                      boxSizing: "border-box",
                      padding: 0,
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      cursor: "pointer",
                      fontSize: 11,
                      lineHeight: 1,
                      borderRadius: 4,
                      border: "1px solid rgba(128,128,128,.35)",
                      background: "rgba(128,128,128,.15)",
                      color: "inherit",
                      opacity: 0.7,
                      flexShrink: 0,
                    },
                    className: "dg-btn",
                    title: dgT("goal.closeSelector"),
                    onClick: () => { setTypeEditing(false); setTypeNote(null); },
                  }, "✕"))
              : null,
            h("span", { style: { fontWeight: 700, fontSize: 15 } }, `🎯 ${props.title ?? props.id}`),
            h("button", {
              style: { ...S.btn, fontSize: 11, padding: "1px 6px", opacity: 0.7 }, className: "dg-btn",
              title: dgT("goal.renameTitle"),
              onClick: (e) => { e.stopPropagation(); setNewTitle(props.title ?? props.id); setRenaming(true); setRenameNote(null); },
            }, "✏️"),
            // g-287：历史遗留「非 backlog 草稿」→「转入规划」入口（backlog 卡不显示）
            canEnterPlanning
              ? h("button", {
                  style: { ...S.btn, fontSize: 11, padding: "1px 6px", background: "rgba(76,141,255,.22)" }, className: "dg-btn",
                  title: dgT("goal.planEntryTooltip"),
                  disabled: planEntryBusy,
                  onClick: (e) => { e.stopPropagation(); doEnterPlanning(); },
                }, dgT("goal.planEntry"))
              : null,
            // g-110: 归档/取消归档按钮
            isArchived
              ? h("button", {
                  style: { ...S.btn, fontSize: 11, padding: "1px 6px", background: "rgba(58,166,117,.2)" }, className: "dg-btn",
                  title: dgT("goal.unarchiveTooltip"),
                  onClick: doUnarchive,
                }, dgT("goal.unarchive"))
              : canArchive
                ? h("button", {
                    style: { ...S.btn, fontSize: 11, padding: "1px 6px", background: "rgba(128,128,128,.2)" }, className: "dg-btn",
                    title: dgT("goal.archiveTooltip"),
                    onClick: doArchive,
                  }, dgT("goal.archive"))
                : null,
            // g-138：暂缓按钮位于归档按钮右侧，点击后要求二次确认
            canPostpone
              ? (postponeConfirm
                ? h("span", { style: { display: "inline-flex", alignItems: "center", gap: 4, marginLeft: 2 } },
                    h("span", { style: { ...S.meta, fontSize: 11, color: "var(--dsw-alias-state-error-primary, #d66)" } }, dgT("goal.postponeConfirm")),
                    h("button", {
                      style: { ...S.btn, fontSize: 11, padding: "1px 6px", background: "rgba(224,165,58,.2)" }, className: "dg-btn",
                      title: dgT("goal.postponeConfirmed"),
                      onClick: doPostpone,
                    }, dgT("goal.postpone")),
                    h("button", {
                      style: { ...S.btn, fontSize: 11, padding: "1px 6px" }, className: "dg-btn",
                      onClick: () => { setPostponeConfirm(false); setPostponeNote(null); },
                    }, dgT("common.cancel")))
                : h("button", {
                    style: { ...S.btn, fontSize: 11, padding: "1px 6px", background: "rgba(224,165,58,.2)" }, className: "dg-btn",
                    title: dgT("goal.postponeTooltip"),
                    onClick: () => { setPostponeConfirm(true); setPostponeNote(null); },
                  }, dgT("goal.postpone")))
              : null,
            // g-306：目标「排期」按钮（与暂缓按钮位置对应），点击弹出版本选择器。
            // g-352：从「仅 backlog 目标」放开到**任意非归档目标**（判据 4）——
            // backlog → 版本/独立目标 = 排期（draft→planning）；版本↔版本 / 版本↔独立目标 =
            // 归属变更、生命周期状态保持（语义均由 core moveGoal 决定，客户端只发同一请求）。
            // 反直觉项定策：不往每张看板卡片标题栏再加「排期」按钮（那会与「窄宽度收窄工具条」目标相悖）；
            // 排期入口保持在本详情弹窗的动作条里，卡片本身不再新增按钮。
            !isArchived
              ? h(VersionSelectorButton, {
                  goalId: props.id,
                  goalVersion: state.data?.meta?.version ?? null,
                  activeVersions: props.activeVersions ?? [],
                  allowStandalone: !isStandaloneGoal,
                  onScheduled: () => { load(); props.onArchived?.(); },
                })
              : null,
            // g-140: 删除按钮（仅已归档目标显示，二次确认）
            isArchived
              ? (deleteConfirm
                ? h("span", { style: { display: "inline-flex", alignItems: "center", gap: 4, marginLeft: 2 } },
                    h("span", { style: { ...S.meta, fontSize: 11, color: "var(--dsw-alias-state-error-primary, #d66)" } }, dgT("goal.deleteConfirm")),
                    h("button", {
                      style: { ...S.btnDanger, fontSize: 11, padding: "1px 6px" }, className: "dg-btn-danger",
                      title: dgT("goal.deleteConfirmed"),
                      onClick: doDelete,
                    }, dgT("goal.delete")),
                    h("button", {
                      style: { ...S.btn, fontSize: 11, padding: "1px 6px" }, className: "dg-btn",
                      onClick: () => { setDeleteConfirm(false); setDeleteNote(null); },
                    }, dgT("common.cancel")))
                : h("button", {
                    style: { ...S.btnDanger, fontSize: 11, padding: "1px 6px" }, className: "dg-btn-danger",
                    title: dgT("goal.deleteTooltip"),
                    onClick: () => { setDeleteConfirm(true); setDeleteNote(null); },
                  }, dgT("goal.delete")))
              : null,
            archiveNote ? h("span", { style: { ...S.meta, fontSize: 11, marginLeft: 4 } }, archiveNote) : null,
            postponeNote ? h("span", { style: { ...S.meta, fontSize: 11, marginLeft: 4 } }, postponeNote) : null,
            deleteNote ? h("span", { style: { ...S.meta, fontSize: 11, marginLeft: 4 } }, deleteNote) : null,
            typeNote ? h("span", { style: { ...S.meta, fontSize: 11, marginLeft: 4 } }, typeNote) : null,
            planEntryNote ? h("span", { style: { ...S.meta, fontSize: 11, marginLeft: 4 } }, planEntryNote) : null);

      return h(React.Fragment, null,
        dgOverlay(
          { style: S.overlay, ...backdropGuard },
          // g-158：弹窗顶部边框使用类型色（与卡片左侧色条、标题 badge 同色）
          h("div", { style: { ...S.modal, borderTop: `3px solid ${currentTypeColor}` }, onClick: (e) => e.stopPropagation() },
            h("span", { style: S.close, onClick: props.onClose }, "✕"),
            titleEl,
            headMeta,
            observationPanel,
            hostExecutionPanel,
            livePanel,
            content),
        ),
        // g-170：判据编辑弹窗（详情内「质量判据」标题处入口打开）——保存后刷新详情
        criteriaOpen
          ? h(CriteriaModal, { goalId: props.id, onClose: () => setCriteriaOpen(false), onSaved: () => { setCriteriaOpen(false); load(); } })
          : null,
      );
    }

    // g-77647351：回退询问理由弹窗（后→前方向拖动时）
    // 判据 4：有子代理 → 作为子代理消息补充（send_message）；无子代理 → 补充给主管
