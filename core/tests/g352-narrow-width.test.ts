/**
 * g-352：侧栏窄宽度适配（**取代** g-330 的「最小适配」）回归测试。
 *
 * 判据覆盖：
 *  1. 断点以看板根容器实测宽度为准（非 window 宽度）：<480px 折叠工具条、<480px 单泳道档
 *     （g-356：单泳道阈值由 360 抬到 480，与折叠档同界），
 *     ResizeObserver 监听动态拖拽 —— 阈值边界用真实数值逐点断言 + 源码契约。
 *  2. 无溢出：min-width:0 + text-overflow:ellipsis 兜底（触发按钮自身也不越框）。
 *  3. 单版本模式：只渲染选中版本一个泳道，阶段列横向并排 → 纵向堆叠；保留「全部版本」入口。
 *  4. 排期可用性：任意非归档目标可见；选项**永不包含 backlog**；两种语义（draft→planning 排期 /
 *     版本↔版本归属变更且状态保持）用真实 core ops 断言；带附件回 backlog 被拒并给失败态；
 *     排期后源/目标泳道计数与明细即时一致（含 retained 明细复位）。
 *  6. i18n zh/en 对称、零硬编码中文；复用既有内联下拉（S.inlineMenu）与排期选项纯函数，零新依赖。
 *  7. 降级/空态：无活跃版本、选中版本失效、栏宽拉回全宽均安全回落且不抛错；选中版本不另建状态真源。
 *  9. 硬约束不破坏：g-287（draft ≡ backlog）与 board-retain.js（绝不写 backlog_count）。
 */

import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import vm from "node:vm";

import {
  NARROW_TOOLBAR_MAX_WIDTH,
  NARROW_SINGLE_VERSION_MAX_WIDTH,
  HEAD_FIT_SLACK,
  MOVE_TO_BACKLOG_ERROR_CODE,
  HEAD_PANEL_ICONS,
  VIEW_OPTION_ICONS,
  ROW_BTN_METRICS,
  boardWidthTier,
  shouldCollapseToolbar,
  isSingleVersionTier,
  headNaturalWidth,
  fitCollapseState,
  pickSingleVersion,
  scheduleTargetOptions,
  isMoveToBacklogRejection,
  searchBarWrapStyle,
  searchBarInnerStyle,
  headPanelEntry,
  headPanelMenuStyle,
  headPanelRowStyle,
  headPanelStackingOk,
  viewOptionLabel,
  viewPickerTriggerText,
  rowBtnStyle,
  popoverAnchor,
} from "../../dsh-graph-host/lib/client/narrow-width.js";
// g-367：搜索命中「按版本/分区聚合」纯函数（组序/分桶）——渲染级断言与纯函数断言共用同一实现
import {
  SEARCH_GROUP_HIDDEN,
  versionLaneKey,
  searchGroupOrder,
  groupSearchMatches,
} from "../../dsh-graph-host/lib/client/search-groups.js";
import {
  init,
  createGoal,
  createVersion,
  setVersionStatus,
  addCard,
  moveGoal,
  transition,
  findGoalFile,
  loadGoal,
  boardProjection,
  backlogGoals,
} from "../ops.ts";
import { reconcileRetainedBoardState } from "../../dsh-graph-host/lib/client/board-retain.js";

const hostRoot = join(import.meta.dirname, "../../dsh-graph-host");
const readClient = (name: string) => readFileSync(join(hostRoot, `lib/client/${name}.js`), "utf8");

function setupTestProject(): { root: string; cleanup: () => void } {
  const ws = mkdtempSync(join(tmpdir(), "dsh-g352-test-"));
  const root = join(ws, ".dsh-graph");
  init(root);
  return { root, cleanup: () => { try { rmSync(ws, { recursive: true, force: true }); } catch { /* 忽略 */ } } };
}

// ============================================================ 判据 1：断点阈值（真实数值）

test("g-352 判据1 / g-356：断点阈值 <480px 折叠工具条、<480px 单泳道档（边界数值逐点断言）", () => {
  assert.equal(NARROW_TOOLBAR_MAX_WIDTH, 480, "折叠工具条断点为 480px");
  assert.equal(NARROW_SINGLE_VERSION_MAX_WIDTH, 480, "单泳道档断点为 480px（g-356：由 360 抬到 480）");
  // g-356：两档阈值同界 ⇒ 只有 single/wide 两档生效（"narrow" 分支保留但当前不可达）
  assert.equal(NARROW_SINGLE_VERSION_MAX_WIDTH, NARROW_TOOLBAR_MAX_WIDTH, "g-356 起两档同界");

  // 上界为开区间：**恰好 480 属宽档**，479 属单泳道档
  assert.equal(boardWidthTier(900), "wide");
  assert.equal(boardWidthTier(520), "wide", "520px 仍是多泳道宽档（真机采样档）");
  assert.equal(boardWidthTier(480), "wide", "恰好 480px 不折叠也不是单泳道（<480 才进单泳道档）");
  assert.equal(boardWidthTier(479.9), "single", "479.9px 已进单泳道档");
  assert.equal(boardWidthTier(479), "single", "g-356 边界：479 ⇒ 单泳道");
  assert.equal(boardWidthTier(460), "single", "g-356 动机档：460px（原被裁档）⇒ 单泳道");
  assert.equal(boardWidthTier(400), "single", "400px（旧多泳道窄档）⇒ 单泳道");
  assert.equal(boardWidthTier(360), "single", "360px（旧单泳道上界）⇒ 单泳道");
  assert.equal(boardWidthTier(359.9), "single");
  assert.equal(boardWidthTier(240), "single");
  // 宽度不可用（未测量 / ResizeObserver 缺失 / SSR）→ wide，绝不误折叠
  for (const unusable of [undefined, null, NaN, Infinity]) {
    assert.equal(boardWidthTier(unusable as any), "wide", `宽度 ${String(unusable)} 必须回落 wide`);
  }

  assert.equal(shouldCollapseToolbar(479), true, "479px 折叠工具条");
  assert.equal(shouldCollapseToolbar(480), false, "g-356 边界：480 ⇒ 非单泳道、不折叠");
  assert.equal(shouldCollapseToolbar(300), true, "更窄档同样折叠工具条（单泳道档是其子集）");
  assert.equal(isSingleVersionTier(479), true, "g-356 边界：479 ⇒ 单泳道");
  assert.equal(isSingleVersionTier(480), false, "g-356 边界：480 ⇒ 非单泳道");
  assert.equal(isSingleVersionTier(520), false);
  assert.equal(isSingleVersionTier(359), true);
  assert.equal(isSingleVersionTier(360), true, "g-356：360px 由旧「多泳道窄档」改判为单泳道");
});

test("g-356 判据1：460/479/480/520 采样档与阈值逐点对照（真机采样档同口径）", () => {
  // 真机自证采样档（brief 第 5 条）：460（原被裁档）/ 479-480（边界）/ 520（仍多泳道）
  const samples: Array<[number, string, boolean, boolean]> = [
    [460, "single", true, true],
    [479, "single", true, true],
    [480, "wide", false, false],
    [520, "wide", false, false],
  ];
  for (const [w, tier, single, collapse] of samples) {
    assert.equal(boardWidthTier(w), tier, `${w}px 分档`);
    assert.equal(isSingleVersionTier(w), single, `${w}px isSingleVersionTier`);
    assert.equal(shouldCollapseToolbar(w), collapse, `${w}px shouldCollapseToolbar`);
  }
});

test("g-352 判据1：断点真源为看板根容器实测宽度（ResizeObserver 观测），不是 window 宽度", () => {
  const src = readClient("kanban");
  // 观测对象是 boardRootRef 指向的看板根容器（S.wrap），实测 clientWidth
  assert.match(src, /const \[\s*boardWidth, setBoardWidth\] = React\.useState\(Infinity\)/);
  // 观测目标就是看板根节点本身；loading 阶段它还没渲染、kanbanRenderKey 变化会换节点，
  // 故依赖里带上「已挂载」与 render key，保证 ResizeObserver 挂到当前节点（真机 3082 实测踩过 null ref）
  assert.match(src, /const boardMounted = !state\.loading && !!state\.data;/);
  assert.match(src, /const el = boardRootRef\.current;/);
  assert.match(src, /ref: boardRootRef, style: S\.wrap,/);
  assert.match(src, /\}, \[activeWs, boardMounted, kanbanRenderKey\]\);/);
  assert.match(src, /const w = typeof el\.clientWidth === "number" && el\.clientWidth > 0/);
  assert.match(src, /const ro = new ResizeObserver\(measure\);/);
  assert.match(src, /ro\.observe\(el\);/);
  assert.match(src, /return \(\) => ro\.disconnect\(\);/);
  // 无 ResizeObserver 的宿主（旧 runner / vm）不抛错，退回首次测量值
  assert.match(src, /if \(typeof ResizeObserver === "undefined"\) return undefined;/);
  // 绝不按 window 宽度或媒体查询分档
  assert.doesNotMatch(src, /window\.innerWidth|window\.outerWidth|matchMedia/);
  // 分档走纯函数模块（阈值唯一真源），不是散落的数字字面量
  assert.match(src, /const widthTier = boardWidthTier\(boardWidth\);/);
  // att-005：断点/折叠是**两侧共用实现**——不再有 host 门控（会话页看板页签同口径）
  assert.match(src, /const narrowActive = widthTier !== "wide";/);
  assert.match(src, /const narrowSingleTier = isSingleVersionTier\(boardWidth\);/);
  assert.doesNotMatch(src, /sidebarHost/);
  const narrow = readClient("narrow-width");
  assert.doesNotMatch(narrow, /\bdocument\.|\bwindow\./, "断点派生是纯函数，不触碰 DOM/window");
});

test("g-352 att-005 B3：头部实测「装不下就折叠」的纯函数契约（唯一真源，含防抖动余量）", () => {
  const narrow = readClient("narrow-width");
  assert.match(narrow, /const HEAD_FIT_SLACK = 24;/);
  assert.equal(HEAD_FIT_SLACK, 24);
  // 自然宽度 = 子项宽度之和 + 间隙；测量不全（vm/SSR/首帧）⇒ null，绝不误折叠
  assert.equal(headNaturalWidth([100, 100, 100], 12), 324);
  assert.equal(headNaturalWidth([100], 12), 100);
  assert.equal(headNaturalWidth([100, 0], 12), null, "任一子项测不到 ⇒ null");
  assert.equal(headNaturalWidth([100, undefined as any], 12), null);
  assert.equal(headNaturalWidth([], 12), null);
  assert.equal(headNaturalWidth(null as any, 12), null);
  // 展开态：装不下就折叠，装得下不折叠（expandedNeed 记录本次实测需求，供折叠态判展开门槛）
  assert.deepEqual(fitCollapseState({ collapsed: false, naturalWidth: 1318, availableWidth: 1298, expandedNeed: 0 }), { collapsed: true, expandedNeed: 1318 });
  assert.deepEqual(fitCollapseState({ collapsed: false, naturalWidth: 1180, availableWidth: 1298, expandedNeed: 0 }), { collapsed: false, expandedNeed: 1180 });
  assert.deepEqual(fitCollapseState({ collapsed: false, naturalWidth: 1299, availableWidth: 1298, expandedNeed: 0 }), { collapsed: false, expandedNeed: 1299 }, "1px 亚像素容差内视为装得下");
  assert.deepEqual(fitCollapseState({ collapsed: false, naturalWidth: 1300, availableWidth: 1298, expandedNeed: 0 }), { collapsed: true, expandedNeed: 1300 }, "超出容差即折叠");
  // 折叠态：必须比「上次展开所需宽度 + slack」还宽才展开 ⇒ 折叠/展开不会在同一宽度自激抖动
  assert.deepEqual(
    fitCollapseState({ collapsed: true, naturalWidth: 700, availableWidth: 1298, expandedNeed: 1318 }),
    { collapsed: true, expandedNeed: 1318 },
    "1298 < 1318+24 ⇒ 保持折叠（否则展开→装不下→折叠的抖动）",
  );
  assert.equal(fitCollapseState({ collapsed: true, naturalWidth: 700, availableWidth: 1342, expandedNeed: 1318 })!.collapsed, false, "1342 >= 1318+24 ⇒ 展开");
  // 测量不可用 ⇒ null（调用方保持现状，只按 <480 断点档折叠）
  for (const bad of [
    { collapsed: false, naturalWidth: NaN, availableWidth: 900, expandedNeed: 0 },
    { collapsed: false, naturalWidth: 0, availableWidth: 900, expandedNeed: 0 },
    { collapsed: false, naturalWidth: 900, availableWidth: 0, expandedNeed: 0 },
    { collapsed: false, naturalWidth: 900, availableWidth: Infinity, expandedNeed: 0 },
  ]) {
    assert.equal(fitCollapseState(bad as any), null, `测量不可用必须回 null：${JSON.stringify(bad)}`);
  }
  // 接线契约：头部 ref 实测 offsetWidth + clientWidth，折叠状态 = 断点档 OR 实测
  const src = readClient("kanban");
  assert.match(src, /const headRef = React\.useRef\(null\);/);
  assert.match(src, /h\("div", \{ style: S\.head, className: "dg-head", ref: headRef \}/);
  assert.match(src, /const natural = headNaturalWidth\(kids\.map\(\(k\) => k\.offsetWidth\), S\.head\.gap\);/);
  assert.match(src, /React\.useLayoutEffect\(\(\) => \{/);
  assert.match(src, /const ro = new ResizeObserver\(measure\);\s*\n\s*ro\.observe\(el\);/);
  assert.match(src, /const toolbarCollapsed = shouldCollapseToolbar\(boardWidth\) \|\| toolbarCollapsedByFit;/);
  // 这七项之外不得再往弹层里塞别的东西（负责人：「只折叠这几个」）
  const panelSlice = src.slice(src.indexOf("const headPanelRows = ["), src.indexOf("const headPanelItems"));
  assert.doesNotMatch(panelSlice, /versionmanage|createversion/, "版本管理/创建版本不再进折叠弹层（回网格左上角）");
  assert.equal([...panelSlice.matchAll(/key: "/g)].length, 7, "弹层候选恰好七项（刷新/标签筛选/[清空标签]/记忆/Graph 设计/知识库/设置）");
});

// ============================================================ 判据 2：无溢出兜底

test("g-352 判据2：min-width:0 + text-overflow:ellipsis 兜底（触发按钮自身也不越框）", () => {
  const css = readClient("constants");
  const src = readClient("kanban");
  // CSS 兜底规则：既给 min-width:0 也省略号收敛
  assert.match(css, /\.dg-narrow-head-btn \{ min-width: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; \}/);
  // 内联兜底：窄档每个可见按钮都带同一组属性（含工具条折叠触发按钮）
  assert.match(src, /const narrowHeadBtnStyle = narrowActive\s*\n\s*\? \{ minWidth: 0, maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" \}/);
  assert.match(src, /const headBtnStyle = narrowHeadBtnStyle \? \{ \.\.\.tbBtnStyle, \.\.\.narrowHeadBtnStyle \} : tbBtnStyle;/);
  assert.match(src, /className: headBtnClass \+ " dg-head-overflow-trigger"/);
  assert.match(src, /className: headBtnClass \+ " dg-version-picker-trigger"/);
  // 折叠后头部剩下的可见控件都是可收缩的：DEBUG 块已有 minWidth:0 + 省略号，搜索框固定宽度 flexShrink:0
  assert.match(src, /minWidth: 0,\n\s*overflow: "hidden",\n\s*cursor: "default",/);
  // att-005「任何宽度不得竖排/逐字换行」的根因兜底：头部子项与按钮一律 nowrap + 不参与压缩
  //（CJK 的 min-content 只有一个字宽，缺这两条就会被 flex 压成逐字换行 —— 负责人 1585px 截图缺陷）
  assert.match(css, /\.dg-head \{ flex-wrap: wrap; \}/);
  assert.match(css, /\.dg-head > \* \{ flex-shrink: 0; \}/);
  assert.match(css, /\.dg-head > \*, \.dg-head button \{ white-space: nowrap; \}/);
  assert.doesNotMatch(css, /\.dg-head \.dg-btn \{ min-width: 0; \}/, "不得给头部全部按钮加 min-width:0（那才会压成竖排）");
  // 工具条六项在平铺态用 tbBtnStyle（同样 nowrap；头部按钮统一由 CSS 兜底）
  assert.match(src, /const tbBtnStyle = \{ \.\.\.S\.btn, \.\.\.rowBtnStyle\(\), marginLeft: 8 \};/);
});

// ============================================================ 判据 3：单版本模式

test("g-352 判据3：单版本投影只做派生（选中失效则回落首个可见版本，无可见版本则 null）", () => {
  const v1 = { slug: "v1", name: "V1" };
  const v2 = { slug: "v2", name: "V2" };
  assert.equal(pickSingleVersion([], "v1"), null, "无可见版本 → null（调用方回落全宽多泳道，不抛错）");
  assert.equal(pickSingleVersion(null as any, "v1"), null);
  assert.deepEqual(pickSingleVersion([v1, v2], null), v1, "未选择时默认第一个可见版本");
  assert.deepEqual(pickSingleVersion([v1, v2], "v2"), v2);
  // 选中版本被隐藏/删除/重命名后 slug 不再出现在可见集合里 → 安全回落
  assert.deepEqual(pickSingleVersion([v1, v2], "已被隐藏的 slug"), v1);
  // 脏数据（无 slug）被过滤，不会选中半截对象
  assert.deepEqual(pickSingleVersion([{ name: "无 slug" } as any, v2], null), v2);
});

test("g-352 判据3：单版本模式下只渲染选中版本一个泳道，阶段列改为纵向堆叠，保留「全部版本」入口", () => {
  const src = readClient("kanban");
  // 单版本派生只用既有可见性判定的结果 active（hiddenVersionSlugs + search 覆盖层之后的集合）
  // g-358：排除项由「显式独立目标」扩为 standaloneLaneActive（显式 ∪ 无可见版本时的默认落点）——
  // 断言强度不变：仍是逐字钉住该表达式（窄档门控 + 搜索挂起 + 两个唯一泳道 + 「全部版本」退出）。
  assert.match(src, /const singleVersion = \(narrowSingleTier && !searchActiveQuery && !viewBacklogOnly && !standaloneLaneActive && viewVersionSlug !== VIEW_ALL_VERSIONS_SLUG\)/);
  assert.match(src, /const VIEW_ALL_VERSIONS_SLUG = "__all__";/);
  // g-352（负责人裁决）：backlog 也是单版本档的视图备选 → 单泳道档 = 单版本 ∪ 单 backlog
  assert.match(src, /const VIEW_BACKLOG_SLUG = "__backlog__";/);
  assert.match(src, /const viewBacklogOnly = !!\(narrowSingleTier && !searchActiveQuery && viewVersionSlug === VIEW_BACKLOG_SLUG\);/);
  // att-003 第 5 项③：独立目标同样是单泳道档的视图备选 → 单泳道档 = 单版本 ∪ 单 backlog ∪ 单独立目标
  assert.match(src, /const VIEW_STANDALONE_SLUG = "__standalone__";/);
  assert.match(src, /const viewStandaloneOnly = !!\(narrowSingleTier && !searchActiveQuery && viewVersionSlug === VIEW_STANDALONE_SLUG\);/);
  assert.match(src, /const singleLaneMode = !!\(narrowSingleTier && !searchActiveQuery && \(singleVersion \|\| viewBacklogOnly \|\| standaloneLaneActive\)\);/);
  // g-358（负责人 2026-09-25 报障）：standalone 视为常驻「版本」——窄档下可见版本为空时它就是默认落点，
  // 故单泳道档成员由「单版本 ∪ 单 backlog ∪ 单独立目标（显式或默认）」三义组成（强度不削弱）。
  assert.match(src, /const standaloneLaneDefault = !!\(narrowSingleTier && !searchActiveQuery && !viewBacklogOnly && !viewStandaloneOnly\n\s*&& viewVersionSlug !== VIEW_ALL_VERSIONS_SLUG && active\.length === 0\);/);
  assert.match(src, /const standaloneLaneActive = !!\(viewStandaloneOnly \|\| standaloneLaneDefault\);/);
  // 只渲染选中版本一个泳道，且以纵向模式（lane 第 7 参 vertical=true）渲染；
  // att-003 第 4 项：单泳道档第 6 参 collapsible=false（只有一个泳道 ⇒ 不给版本头部 ▲/▼ 折叠开关）
  assert.match(src, /rows\.push\(\.\.\.lane\(`🏷️ \$\{singleVersion\.name\}`, singleVersion\.goals, "v-" \+ singleVersion\.slug, singleVersion\.slug, 0, false, true\)\)/);
  // g-366：单列闸门 = 单泳道档 ∪ 窄档搜索聚合泳道（搜索激活不再回落横向网格，而是同样单列）
  assert.match(src, /const singleColumnMode = !!\(singleLaneMode \|\| searchLaneActive\);/);
  // 其他泳道（其余 active 版本、standalone、backlog、released）在该档一律不渲染
  // （断言强度不变：逐字钉住表达式；闸门由 singleLaneMode 扩为 singleColumnMode ⇒ 搜索档同样成立）
  assert.match(src, /for \(const v of \(singleColumnMode \? \[\] : active\)\)/);
  assert.match(src, /const releasedRows = \(singleColumnMode \? \[\] : released\)\.map/);
  assert.match(src, /if \(!singleColumnMode\) \{\n\s*rows\.push\(\.\.\.lane\(dgT\("lane\.standalone"\)/);
  // 列模板退化为单列全宽（阶段纵向堆叠而非横向挤压）
  assert.match(src, /const gridCols = singleColumnMode \? "minmax\(0, 1fr\)" : horizontalGridCols;/);
  // 横向阶段列头在单版本档不渲染（改由每个阶段块自带列头）
  assert.match(src, /singleColumnMode \? null : STAGES\.map\(\(s\) => \{/);
  // 纵向堆叠分支：每阶段一个块（列头 + 全宽单元格），容器 flexDirection: column
  assert.match(src, /const stacked = STAGES\.map\(\(s, sIdx\) => h\("div", \{\n\s*key: key \+ "-v-" \+ s\.key,/);
  assert.match(src, /gridColumn: "1 \/ -1", display: "flex", flexDirection: "column", gap: 8, minWidth: 0/);
  // 纵向档不再走 36px 竖条折叠形态（竖条在纵向堆叠里不可读）
  assert.match(src, /const deliverCollapsed = vertical \? false : deliverColumnCollapsed;/);
  assert.match(src, /const blockedCollapsed = vertical \? false : blockedColumnCollapsed;/);
  // 保留「全部版本」入口
  assert.match(src, /dgT\("view\.allVersions"\)/);
  assert.match(src, /onClick: \(\) => \{ setViewVersionSlug\(VIEW_ALL_VERSIONS_SLUG\); setShowVersionPicker\(false\); \}/);
  // 切换版本即改 selected slug（视图与计数随 active 派生，无第二份计数）
  assert.match(src, /onClick: \(\) => \{ setViewVersionSlug\(v\.slug\); setShowVersionPicker\(false\); \}/);
});

// ============================================================ 判据 4：排期可用性

test("g-352 判据4：排期目标选项派生永不含 backlog，且排除当前归属版本", () => {
  const v1 = { slug: "v1", name: "V1" };
  const v2 = { slug: "v2", name: "V2" };
  const opts = scheduleTargetOptions([v1, v2], null, true);
  assert.deepEqual(opts.map((o) => o.to), ["standalone", "version", "version"]);
  // 结构上不可能产出 backlog 选项
  for (const o of opts) {
    assert.ok(o.to === "standalone" || o.to === "version", `非法排期目标 ${String(o.to)}`);
    assert.notEqual(o.to as string, "backlog");
  }
  // 排除当前已归属版本（避免原地排期）
  assert.deepEqual(scheduleTargetOptions([v1, v2], "v1", true).map((o) => o.version), [undefined, "v2"]);
  // 已在独立目标 → 不再提供独立目标选项（否则是空操作）
  assert.deepEqual(scheduleTargetOptions([v1], null, false).map((o) => o.to), ["version"]);
  assert.deepEqual(scheduleTargetOptions([], null, false), [], "无任何选项 → 空态提示");
  // 脏数据与空 slug 被丢弃
  assert.deepEqual(scheduleTargetOptions([{ slug: "" }, null as any, v1], null, false).map((o) => o.version), ["v1"]);
  // 源码契约：选择器与拖放拒绝都吃这一份派生
  const card = readClient("card");
  assert.match(card, /const scheduleOptions = scheduleTargetOptions\(activeVersions, goalVersion, allowStandalone !== false\);/);
  assert.match(card, /const versionOptions = scheduleOptions\.filter\(\(o\) => o\.to === "version"\);/);
  assert.doesNotMatch(card, /doSchedule\("backlog"/, "选择器不得提供 backlog 选项");
  assert.doesNotMatch(card, /to: "backlog"/);
});

test("g-352 判据4：任意非归档目标标题栏可见「排期」（不再限于 backlog）", () => {
  const modal = readClient("goal-modal");
  // 放开限制：只看 archived
  assert.match(modal, /!isArchived\n\s*\? h\(VersionSelectorButton, \{/);
  assert.doesNotMatch(modal, /isBacklogGoal && !isArchived\s*\n\s*\? h\(VersionSelectorButton/);
  // 独立目标不再提供「独立目标」选项
  assert.match(modal, /const isStandaloneGoal = !isArchived && !isBacklogGoal && !state\.data\?\.meta\?\.version;/);
  assert.match(modal, /allowStandalone: !isStandaloneGoal,/);
  // 反直觉项定策：不往每张看板卡片标题栏另加排期按钮（与「窄宽度收窄工具条」相悖）
  assert.match(modal, /不往每张看板卡片标题栏再加「排期」按钮/);
  const card = readClient("card");
  assert.doesNotMatch(card, /goal\.scheduleTooltip[\s\S]{0,200}function Card\(/, "卡片本体不新增排期按钮");
});

test("g-352 判据4：两种排期语义的真实 core 结果（backlog→版本 = draft→planning；版本↔版本 = 状态保持）", () => {
  const { root, cleanup } = setupTestProject();
  try {
    createVersion(root, { slug: "v-a", name: "A", actor: "test" });
    createVersion(root, { slug: "v-b", name: "B", actor: "test" });
    // 语义一：backlog（draft）→ 版本 = 排期，状态变 planning
    const backlogGoal = createGoal(root, { title: "backlog 目标", actor: "test" });
    assert.equal(loadGoal(findGoalFile(root, backlogGoal)).meta.status, "draft");
    moveGoal(root, backlogGoal, { to: "version", version: "v-a", actor: "human:gui" });
    let doc = loadGoal(findGoalFile(root, backlogGoal));
    assert.equal(doc.meta.status, "planning", "backlog → 版本：draft → planning（排期）");
    assert.equal(doc.meta.version, "v-a");

    // 语义二：版本 ↔ 版本 = 归属变更，生命周期状态保持
    transition(root, backlogGoal, "collecting", { actor: "test" });
    moveGoal(root, backlogGoal, { to: "version", version: "v-b", actor: "human:gui" });
    doc = loadGoal(findGoalFile(root, backlogGoal));
    assert.equal(doc.meta.version, "v-b", "版本 → 版本：归属变更");
    assert.equal(doc.meta.status, "collecting", "版本 → 版本：状态保持（不回落 planning）");

    // 语义二变体：版本 ↔ 独立目标亦为归属变更、状态保持
    moveGoal(root, backlogGoal, { to: "standalone", actor: "human:gui" });
    doc = loadGoal(findGoalFile(root, backlogGoal));
    assert.equal(doc.meta.version, null);
    assert.equal(doc.meta.status, "collecting", "版本 → 独立目标：状态保持");
  } finally {
    cleanup();
  }
});

test("g-352 判据4：带附件目标移回 backlog 被拒，客户端据稳定错误码给本地化失败态", () => {
  const { root, cleanup } = setupTestProject();
  try {
    createVersion(root, { slug: "v-a", name: "A", actor: "test" });
    const id = createGoal(root, { title: "带附件目标", actor: "test" });
    moveGoal(root, id, { to: "version", version: "v-a", actor: "test" });
    addCard(root, id, { title: "c", kind: "text", actor: "test", scope: "goal" });
    // 服务端拒绝（core 真源）
    assert.throws(() => moveGoal(root, id, { to: "backlog", actor: "test" }), /附件/);
    // 稳定错误码判定（语言中立，不再用中文子串匹配服务端文案）
    assert.equal(MOVE_TO_BACKLOG_ERROR_CODE, "move-to-backlog-has-attachments");
    assert.equal(isMoveToBacklogRejection("move-to-backlog-has-attachments"), true);
    assert.equal(isMoveToBacklogRejection(undefined), false);
    assert.equal(isMoveToBacklogRejection("其它错误"), false);
    // 服务端端点确实下发该 code（源码契约）
    const host = readFileSync(join(hostRoot, "index.js"), "utf8");
    assert.match(host, /const errCode = \/附件\/\.test\(message\) && \/backlog\/i\.test\(message\) \? "move-to-backlog-has-attachments" : null;/);
    assert.match(host, /json\(res, code, errCode \? \{ error: message, code: errCode \} : \{ error: message \}\);/);
    // 客户端两条路径都据此给本地化失败态（而非服务端中文原文）
    const card = readClient("card");
    assert.match(card, /const rejected = isMoveToBacklogRejection\(moveData\.code\);/);
    assert.match(card, /setError\(rejected \? dgT\("drag\.moveToBacklogError"\) : \(moveData\.error \|\| dgT\("drag\.unknownError"\)\)\);/);
    const kanban = readClient("kanban");
    assert.match(kanban, /\} else if \(isMoveToBacklogRejection\(data\.code\)\) \{/);
    assert.match(kanban, /showToast\(dgT\('drag\.moveToBacklogError'\)\);/);
    assert.doesNotMatch(kanban, /err\.includes\(dgT\("drag\.moveToBacklogError"\)\)/, "旧的中文子串匹配必须删除");
  } finally {
    cleanup();
  }
});

test("g-352 判据4：排期成功后源/目标泳道计数与明细即时一致（含 retained 明细复位）", () => {
  const { root, cleanup } = setupTestProject();
  try {
    createVersion(root, { slug: "v-a", name: "A", actor: "test" });
    setVersionStatus(root, { slug: "v-a", status: "active", actor: "test" });
    const moved = createGoal(root, { title: "待排期", actor: "test" });
    createGoal(root, { title: "留在 backlog", actor: "test" });

    // 展开态已拉取 backlog 明细（retained）
    const lazyBefore = boardProjection(root, { lazy: true });
    const retained = { ...lazyBefore, backlog: backlogGoals(root), backlog_loaded: true };
    assert.equal(retained.backlog.length, 2);

    // 排期：backlog → 版本（与客户端 move-goal 同一入口）
    moveGoal(root, moved, { to: "version", version: "v-a", actor: "human:gui" });

    // 即时刷新：服务端 lazy 载荷计数已变，明细留空交懒加载补拉
    const data = boardProjection(root, { lazy: true });
    assert.equal(data.backlog_count, 1, "源泳道（backlog）计数即时减一");
    const vLane = data.versions.find((v: any) => v.slug === "v-a");
    assert.equal(vLane.goals_count, 1, "目标泳道（版本）计数即时加一");

    // retained 明细复位：计数不一致 → 丢弃旧明细、复位已加载标记、触发补拉；绝不写 backlog_count
    const res = reconcileRetainedBoardState(data, retained, { collapsedLanes: { backlog: false }, openReleased: {} });
    assert.equal(data.backlog_count, 1, "data.backlog_count 保持服务端值");
    assert.equal(data.backlog.length, 0, "旧明细被丢弃（无幽灵卡片）");
    assert.equal(data.backlog_loaded, false, "backlog_loaded 复位");
    assert.equal(res.refetchBacklog, true, "触发既有懒加载补拉");
    // 目标泳道明细与计数即时一致（版本泳道明细随载荷下发）
    assert.equal((vLane.goals ?? []).length, 1, "目标泳道明细即时出现该目标");
    assert.equal((vLane.goals ?? [])[0].id, moved, "目标泳道明细指向被排期的目标");
  } finally {
    cleanup();
  }
});

// ============================================================ 判据 6：i18n 对称 + 单一实现 + 零新依赖

test("g-352 判据6：新增文案 zh/en 齐备、en 零 CJK，且源码零硬编码中文文案", () => {
  const i18n = readClient("i18n");
  const keys = [
    "goal.rescheduleSuccess",
    "toolbar.more",
    "toolbar.moreTooltip",
    "toolbar.moreTitle",
    "view.pickVersion",
    "view.pickVersionTooltip",
    "view.allVersions",
  ];
  const zhBlock = i18n.slice(i18n.indexOf("const zh = {"), i18n.indexOf("const en = {"));
  const enBlock = i18n.slice(i18n.indexOf("const en = {"));
  for (const key of keys) {
    const pattern = new RegExp(`'${key.replace(/\./g, "\\.")}'\\s*:`, "g");
    assert.equal([...zhBlock.matchAll(pattern)].length, 1, `zh 缺少或多写 ${key}`);
    assert.equal([...enBlock.matchAll(pattern)].length, 1, `en 缺少或多写 ${key}`);
    const m = enBlock.match(new RegExp(`'${key.replace(/\./g, "\\.")}'\\s*:\\s*'([^']*)'`));
    assert.ok(m, `en 缺少 ${key}`);
    assert.doesNotMatch(m![1], /[\u3400-\u9fff]/, `en ${key} 不得含 CJK`);
  }
  // 新文案的使用点全部走 dgT（无硬编码中文）
  const kanban = readClient("kanban");
  for (const key of ["toolbar.more", "toolbar.moreTooltip", "toolbar.moreTitle", "view.pickVersion", "view.pickVersionTooltip", "view.allVersions"]) {
    assert.match(kanban, new RegExp(`dgT\\("${key.replace(/\./g, "\\.")}"`), `${key} 必须走 dgT`);
  }
  const card = readClient("card");
  assert.match(card, /dgT\(goalVersion \? "goal\.rescheduleSuccess" : "goal\.scheduleSuccess", \{ version: label \}\)/);
  // 新增纯函数模块的**代码**里不含任何文案（注释可中文；零硬编码中文指字符串字面量）
  const narrowCode = readClient("narrow-width")
    .split("\n").filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join("\n");
  const narrowLiterals = [...narrowCode.matchAll(/'([^']*)'|"([^"]*)"|`([^`]*)`/g)].map((m) => m[1] ?? m[2] ?? m[3]).join("");
  assert.doesNotMatch(narrowLiterals, /[\u3400-\u9fff]/, "narrow-width.js 的字符串字面量不得含中文文案");
});

test("g-352 判据6：全仓只有一套内联下拉实现（S.inlineMenu + .dg-schedule-version-item），零新依赖", () => {
  const helpers = readClient("helpers");
  // 唯一样式 token 定义处
  assert.equal([...helpers.matchAll(/inlineMenu: \{/g)].length, 1, "S.inlineMenu 只有一个定义");
  // 排期版本选择器（card.js）与新选择器（kanban.js）共用同一 token
  assert.match(readClient("card"), /open \? h\("div", \{\n\s*style: S\.inlineMenu,/);
  const kanban = readClient("kanban");
  assert.equal([...kanban.matchAll(/\.\.\.S\.inlineMenu/g)].length, 2, "工具条折叠容器 + 查看版本选择器各引用一次");
  // 选项行复用既有 .dg-schedule-version-item（未新增第三套行样式）
  const constants = readClient("constants");
  assert.equal([...constants.matchAll(/\.dg-schedule-version-item/g)].length, 2, "只保留既有 hover 两条规则");
  // 零新依赖：三个改动模块都不含 ESM import / 额外 require
  for (const mod of ["kanban", "card", "narrow-width"]) {
    assert.doesNotMatch(readClient(mod), /^\s*import\s/m, `${mod} 不得引入 ESM import`);
    assert.doesNotMatch(readClient(mod), /require\((?!["']react["'])/, `${mod} 不得引入第三方依赖`);
  }
});

// ============================================================ 判据 7：降级 / 空态

test("g-352 判据7：无活跃版本 / 选中版本失效 / 拉回全宽均安全回落且不抛错", () => {
  const kanban = readClient("kanban");
  // 无活跃版本 → picker 显示空态文案，且单版本模式自动回落全宽多泳道
  assert.match(kanban, /active\.length === 0\n\s*\? h\("div", \{ style: \{ padding: "5px 10px", fontSize: 12, opacity: 0\.5 \} \}, dgT\("goal\.scheduleNoVersion"\)\)/);
  assert.equal(pickSingleVersion([], "任意"), null);
  // 选中版本被隐藏 → active 里没有它 → pickSingleVersion 回落；删除/重命名同理（slug 变化）
  assert.deepEqual(pickSingleVersion([{ slug: "still-here", name: "S" }], "被隐藏的"), { slug: "still-here", name: "S" });
  // 栏宽拉回全宽（离开窄档/单版本档）→ 收起窄宽度专属下拉，不残留
  assert.match(kanban, /if \(!narrowActive\) setShowHeadOverflow\(false\);/);
  assert.match(kanban, /if \(!narrowSingleTier\) setShowVersionPicker\(false\);/);
  // 未测量 / 无 ResizeObserver → wide 档，不误折叠
  assert.equal(boardWidthTier(Infinity), "wide");
  // 搜索激活时挂起单版本收窄（g-233 优先级：搜索匹配不被视图过滤藏掉）
  // g-358：新分支同样逐项带 !searchActiveQuery ⇒ 搜索激活一律挂起（口径不变、力度不减）。
  assert.match(kanban, /const singleVersion = \(narrowSingleTier && !searchActiveQuery && !viewBacklogOnly && !standaloneLaneActive && viewVersionSlug !== VIEW_ALL_VERSIONS_SLUG\)/);
  assert.match(kanban, /const standaloneLaneDefault = !!\(narrowSingleTier && !searchActiveQuery && !viewBacklogOnly && !viewStandaloneOnly\n\s*&& viewVersionSlug !== VIEW_ALL_VERSIONS_SLUG && active\.length === 0\);/);
  // 选中 backlog 但处于搜索激活态时同样挂起（g-233 优先级不变）
  assert.match(kanban, /const viewBacklogOnly = !!\(narrowSingleTier && !searchActiveQuery/);
});

test("g-352 判据7：单版本选中不另建状态真源（零持久化键，仅派生映射既有可见性）", () => {
  const kanban = readClient("kanban");
  // 选中态只是组件内 React state
  assert.match(kanban, /const \[viewVersionSlug, setViewVersionSlug\] = React\.useState\(null\);/);
  // 零持久化：本目标不新增任何存储读写（隐藏状态唯一持久真源仍是 useHiddenVersionSlugs）
  assert.doesNotMatch(kanban, /localStorage|sessionStorage/, "单版本选中不得落任何持久化存储");
  // 排期选择器（本次放开的组件）同样零持久化新增
  const card = readClient("card");
  const selectorSrc = card.slice(card.indexOf("function VersionSelectorButton("), card.indexOf("// 目标卡：只保留关键信息"));
  assert.ok(selectorSrc.length > 0, "card.js 含 VersionSelectorButton 源片段");
  assert.doesNotMatch(selectorSrc, /localStorage|sessionStorage/);
  // 可见性仍由既有两份既有来源共同决定（持久底账 + 搜索临时覆盖层），单版本只在其上再收窄
  assert.match(kanban, /const hiddenVersionSet = computeEffectiveHiddenVersionSlugs\(hiddenVersionSlugs, searchUnhiddenSlugs\);/);
  assert.match(kanban, /const active = allActiveVersions\.filter\(\(v\) => !hiddenVersionSet\.has\(v\.slug\)\);/);
});

// ============================================================ 判据 9：硬约束不破坏

test("g-352 判据9：g-287 不变式与 board-retain 的「绝不写 backlog_count」均未被破坏", () => {
  // g-287：draft ≡ 位于 backlog —— 客户端排期只调 move-goal，不自行改状态
  const card = readClient("card");
  assert.match(card, /moveGoal 已自动处理 draft→planning 转换，无需显式 transition/);
  const selectorSrc = card.slice(card.indexOf("function VersionSelectorButton("), card.indexOf("// 目标卡：只保留关键信息"));
  assert.doesNotMatch(selectorSrc, /api\/dsh-graph\/transition/, "排期路径不得自行调用 transition 端点（状态由 core moveGoal 决定）");
  assert.doesNotMatch(selectorSrc, /doSchedule\(\s*["'`]backlog/, "排期选择器绝不发往 backlog");
  // board-retain：绝不写 backlog_count
  const retain = readClient("board-retain");
  assert.match(retain, /绝不写 data\.backlog_count/);
  assert.doesNotMatch(retain, /data\.backlog_count\s*=(?!=)/, "board-retain 不得给 backlog_count 赋值（比较运算不算）");
  // 客户端看板代码也不得写 backlog_count（除既有 loadBacklogGoals 的本地聚合路径）
  const kanban = readClient("kanban");
  const assignments = [...kanban.matchAll(/backlog_count:\s*json\.goals\.length/g)].length;
  assert.equal(assignments, 1, "backlog_count 的写入点数量未增加（仅既有本地聚合一处）");
});

// ============================================================================
// C2-m5：构建接线守卫（复核者变异 m5 —— PARTS 删掉 narrow-width ⇒ 全套 1317 仍绿，
// 但 bundle 内 boardWidthTier( 调用 1 处、定义 0 处 ⇒ 真机两条 host 路径同时 ReferenceError）
// ============================================================================

/** 按 build-client.sh 的语义读出 PARTS 列表（正则解析，不执行脚本）。 */
function readBuildParts(): { parts: string[]; script: string } {
  const script = readFileSync(join(import.meta.dirname, "../../scripts/build-client.sh"), "utf8");
  const start = script.indexOf("PARTS=(");
  const end = script.indexOf("\n)", start);
  assert.ok(start >= 0 && end > start, "build-client.sh 含 PARTS=(...) 列表");
  return { parts: [...script.slice(start, end).matchAll(/"([^"]+)"/g)].map((m) => m[1]), script };
}

/** 用真实构建脚本把 bundle 产出到仓库外/临时目录（绝不触碰活动 dist/）。 */
function buildBundleToTemp(): string {
  const out = mkdtempSync(join(tmpdir(), "dsh-g352-bundle-"));
  try {
    execFileSync("bash", [join(import.meta.dirname, "../../scripts/build-client.sh")], {
      cwd: join(import.meta.dirname, "../.."),
      env: { ...process.env, DIST_DIR: out },
      stdio: "pipe",
    });
  } catch (e) {
    assert.fail(`build-client.sh 执行失败（守卫必须跑真实构建接线）：${String((e as Error)?.message ?? e)}`);
  }
  return readFileSync(join(out, "lib/client.js"), "utf8");
}

const localFunctionNames = (src: string): string[] =>
  [...src.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g)].map((m) => m[1]);

test("g-352 C2-m5：build-client PARTS 覆盖 lib/client 全部模块，且 bundle 内无「被调用但无定义」的本地函数", () => {
  const modDir = join(import.meta.dirname, "../../dsh-graph-host/lib/client");
  const modules = readdirSync(modDir).filter((f) => f.endsWith(".js")).map((f) => f.slice(0, -3));
  const { parts } = readBuildParts();

  // ① 结构守卫：PARTS 与源目录一一对应（顺序是刻意的依赖序，故只比集合）
  assert.deepEqual(
    [...parts].sort(), [...modules].sort(),
    "PARTS 必须覆盖 lib/client/*.js 全部模块：漏一个 ⇒ bundle 里该模块的导出函数会在别处被调用却无定义（真机 ReferenceError）",
  );
  assert.equal(new Set(parts).size, parts.length, "PARTS 内不得重复");

  // ② 语义守卫：对**真实构建产物**做「每个被引用的本地函数都有定义」检查。
  const bundle = buildBundleToTemp();
  assert.match(bundle, /⚠️ GENERATED FILE — DO NOT EDIT DIRECTLY/, "临时构建产物带生成标记");
  const defined = new Set(localFunctionNames(bundle));
  const undefinedCalled: string[] = [];
  for (const mod of modules) {
    for (const name of localFunctionNames(readFileSync(join(modDir, mod + ".js"), "utf8"))) {
      if (defined.has(name)) continue;
      // 该函数在所有源模块里都没有定义落地 ⇒ 若 bundle 内仍被调用，就是必然的 ReferenceError
      if (new RegExp(`(?<![\\w$.])${name}\\s*\\(`).test(bundle)) undefinedCalled.push(`${mod}.js 定义的 ${name}()`);
    }
  }
  assert.deepEqual(undefinedCalled, [], "bundle 内被调用却无定义的本地函数（构建接线漏模块的典型症状）");
  // 反证：守卫真的看得见定义（boardWidthTier 由 narrow-width 模块提供）
  assert.ok(defined.has("boardWidthTier"), "bundle 内必须有 boardWidthTier 的定义（narrow-width 模块已接线）");
  assert.match(bundle, /boardWidthTier\(boardWidth\)/, "bundle 内确实调用 boardWidthTier");
});

// ============================================================================
// 真实渲染 harness（vm 装载 dist/lib/client.js + 迷你 React）
//   att-001 的判别力缺口是「约 8 例源码正则契约、无渲染级测试」；下面用真实组件渲染补上：
//   KanbanView 真被调用、元素真被创建、下拉真被点击、计数/卡片真出现在元素树里。
//   setTimeout/setInterval 被置为 noop ⇒ 「选中 backlog 后拉到明细」只可能来自本次新增的按需拉取，
//   不可能来自 1.5s 空闲预加载（变异掉按需拉取即变红）。
// ============================================================================

interface RenderResult { passElements: () => any[]; root: () => any }

function createRenderHarness(opts: { boardWidth?: number; payload: any; liveSession?: any; headChildWidth?: number; headChildCount?: number; bundle?: string; storage?: Record<string, string> }) {
  // g-352 att-004（B1 证据口径）：G352_BUNDLE 可把渲染对象指向**另一份构建产物**——
  // 用于把同一套断言跑在基线 commit（83bb041）的 bundle 上，从而给出「HEAD vs 基线签名差异 0 行」
  // 的可复现证据，而不是只凭截图。默认仍是本仓库 dist/lib/client.js（判据 5 契约不变）。
  // g-366：opts.bundle 显式覆盖（负向对照用**变异 bundle** 跑同一套断言，证明改回旧行为必红）。
  const bundle = opts.bundle ?? readFileSync(
    process.env.G352_BUNDLE || join(import.meta.dirname, "../../dist/lib/client.js"),
    "utf8",
  );
  const boardWidth = opts.boardWidth ?? 250;
  // att-005：假节点可选带 offsetWidth —— 让「头部实测装不下 ⇒ 折叠六项工具条」这条**实测**路径
  // 也能在渲染级被驱动（不传则 undefined ⇒ headNaturalWidth 返回 null ⇒ 只按 <480 断点档）。
  const headChildWidth = opts.headChildWidth;
  const headChildCount = opts.headChildCount ?? 0;
  const elements: any[] = [];
  const fetchLog: string[] = [];
  const observed: any[] = [];
  let factory: any = null;
  const noop = () => {};

  const makeFakeNode = () => ({
    clientWidth: boardWidth, scrollWidth: 0, scrollHeight: 0, scrollTop: 0, style: {},
    offsetWidth: headChildWidth,
    // 头部适配测量读的是 headRef.current.children 里各子项的 offsetWidth；这里给出可控的假子项数组
    children: Array.from({ length: headChildCount }, () => ({ offsetWidth: headChildWidth, clientWidth: boardWidth })),
    getBoundingClientRect: () => ({ width: boardWidth, height: 10, top: 0, left: 0, right: boardWidth }),
    focus: noop, select: noop, blur: noop, contains: () => false,
    addEventListener: noop, removeEventListener: noop, appendChild: noop, setAttribute: noop,
    querySelector: () => null, querySelectorAll: () => [],
  });

  // 把 hook 归属到「调用它的组件函数」——真实 React 按 fiber 归属，这里按调用者函数归属。
  // KanbanView 内部会直接以普通函数调用 Card(...)（g-137 平铺路径），按 hook 序号归属会被串味。
  const RealError = Error;
  const callerFn = () => {
    RealError.prepareStackTrace = (_e: any, frames: any) => frames;
    const frames: any = new RealError().stack;
    RealError.prepareStackTrace = undefined;
    const f = frames?.[1]?.getFunction?.() ?? null;
    return f || null;
  };

  const slots = new Map<any, any[]>();
  const cursor = new Map<any, number>();
  let pendingEffects: any[] = [];
  let dirty = false;
  const depsEqual = (a: any, b: any) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));

  const slotAt = () => {
    const fn = callerFn();
    let arr = slots.get(fn);
    if (!arr) { arr = []; slots.set(fn, arr); }
    const i = cursor.get(fn) ?? 0;
    cursor.set(fn, i + 1);
    return { arr, i };
  };

  const ReactStub: any = {
    createElement(type: any, props: any, ...children: any[]) {
      const p = props ? { ...props } : {};
      const el = { type, props: p, children };
      if (typeof type === "string" && p.ref && typeof p.ref === "object" && p.ref.current == null) p.ref.current = makeFakeNode();
      elements.push(el);
      return el;
    },
    useState(init: any) {
      const { arr, i } = slotAt();
      if (!(i in arr)) arr[i] = { value: typeof init === "function" ? init() : init };
      const s = arr[i];
      return [s.value, (v: any) => {
        const nv = typeof v === "function" ? v(s.value) : v;
        if (!Object.is(nv, s.value)) { s.value = nv; dirty = true; }
      }];
    },
    useRef(init: any) {
      const { arr, i } = slotAt();
      if (!(i in arr)) arr[i] = { current: init };
      return arr[i];
    },
    useEffect(fn: any, deps: any) {
      const { arr, i } = slotAt();
      const s = arr[i] || (arr[i] = {});
      if (!s.fn || !depsEqual(s.deps, deps)) { s.fn = fn; s.deps = deps; pendingEffects.push(s); }
      else s.fn = fn;
    },
    useLayoutEffect(fn: any, deps: any) { ReactStub.useEffect(fn, deps); },
    useMemo(fn: any, deps: any) {
      const { arr, i } = slotAt();
      const s = arr[i];
      if (!s || !depsEqual(s.deps, deps)) { const v = fn(); arr[i] = { deps, value: v }; return v; }
      return s.value;
    },
    useCallback(fn: any, deps: any) { return ReactStub.useMemo(() => fn, deps); },
    useSyncExternalStore(_sub: any, getSnapshot: any) { return getSnapshot(); },
    Fragment: "Fragment",
    memo: (c: any) => c,
    Component: class { props: any; state: any; constructor(props: any) { this.props = props; this.state = {}; } setState() {} },
  };

  const sandbox: any = {
    console, URL, URLSearchParams, TextEncoder, TextDecoder,
    setTimeout: () => 0, clearTimeout: noop, setInterval: () => 0, clearInterval: noop,
    queueMicrotask, requestAnimationFrame: () => 1, cancelAnimationFrame: noop,
    // g-366：opts.storage 可预置 localStorage 快照（用于「已隐藏版本」的命中仍出现在搜索聚合泳道）
    localStorage: {
      getItem: (k: any) => (opts.storage && Object.prototype.hasOwnProperty.call(opts.storage, k) ? opts.storage[k] : null),
      setItem: noop, removeItem: noop, key: () => null, length: 0,
    },
    navigator: {},
    fetch: async (url: any) => {
      const u = String(url);
      fetchLog.push(u);
      const json = (v: any) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => v });
      if (u.includes("backlog-goals")) return json({ goals: opts.payload.backlogGoals ?? [] });
      if (u.includes("/order")) return json(opts.payload.order ?? {});
      if (u.includes("version-goals")) return json({ goals: opts.payload.versionGoals ?? [] });
      if (opts.payload.board === null) return new Promise(() => {}); // 永不 settle：模拟「数据未就绪」生命周期
      if (u.includes("/api/dsh-graph")) return json(opts.payload.board);
      return json({});
    },
    // 忠实于浏览器语义：observe 非 Element 会抛 TypeError（att-001 真机缺陷 #1 的形态）
    ResizeObserver: class {
      cb: any;
      constructor(cb: any) { this.cb = cb; }
      observe(el: any) {
        if (!el || typeof el !== "object") throw new TypeError("ResizeObserver.observe: target is not an Element");
        observed.push(el);
      }
      disconnect() {}
      unobserve() {}
    },
    document: {
      createElement: () => makeFakeNode(),
      querySelectorAll: () => [], getElementById: () => null,
      addEventListener: noop, removeEventListener: noop,
      head: { appendChild: noop }, body: { appendChild: noop, removeChild: noop },
      activeElement: null,
    },
    CustomEvent: class { type: string; constructor(type: string) { this.type = type; } },
    Event: class { type: string; constructor(type: string) { this.type = type; } },
  };
  sandbox.window = {
    __ModuleLoader__: { load: (def: any) => { factory = def.factory; } },
    addEventListener: noop, removeEventListener: noop, dispatchEvent: noop,
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  vm.runInNewContext(bundle, sandbox, { filename: "dist/lib/client.js" });
  assert.ok(factory, "bundle 通过 window.__ModuleLoader__.load 注册工厂");

  const requireStub = (name: string) => {
    if (name === "react") return ReactStub;
    // createPortal：dgOverlay 用它把弹窗挂到 document.body（att-003 第 6/7 项要断言「点击后弹窗/抽屉真的出现」）
    if (name === "react-dom") return { render: noop, createPortal: (node: any) => node, createRoot: () => ({ render: noop, unmount: noop }) };
    throw new Error(`module not found: ${name}`);
  };
  const mod = factory(requireStub);
  const registered: { def: any; renderer: any }[] = [];
  const workspacesRt = { list: { getSnapshot: () => ({ items: [{ path: "/ws", sessionIds: ["s1"] }] }) } };
  const slotsObj = {
    inject: (_n: string, cb: any) => { cb?.(); return noop; },
    register: (def: any, renderer: any) => { registered.push({ def, renderer }); return noop; },
  };
  const ctx: any = {
    // liveSession：0.1.5 被动解析路径（sessionsRt.binding）注入一个假会话，使 LiveStrip 走到
    // 真实的「单行 compact / 两行默认」渲染分支（att-003 第 3 项的渲染级断言需要）。
    sessions: {
      list: { getSnapshot: () => ({ byId: {}, items: [], subagentsByParent: {} }) },
      ...(opts.liveSession ? { binding: () => ({ session: opts.liveSession, eventSource: null }) } : {}),
    },
    get: (n: string) => (n === "workspaces" ? workspacesRt : null),
    slots: slotsObj,
    on: noop,
    effect: (fn: any) => fn(),
    inject: (_deps: string[], cb: any) => { cb?.({ sidebarRightTabs: { register: () => noop }, slots: slotsObj }); return { dispose: noop }; },
  };
  mod.apply(ctx);
  const cv = registered.find((r) => r.def?.name === "conversation.view");
  assert.ok(cv, "conversation.view 已注册（复用同一个 KanbanView 实例）");

  let lastStart = 0;
  let passes = 0;
  async function settle(props: any, maxPasses = 40): Promise<RenderResult> {
    const KanbanView = cv!.renderer(props).type;
    assert.equal(typeof KanbanView, "function", "conversation.view renderer 产出 KanbanView 组件");
    // g-352 att-004：保留**本次渲染返回的根节点**——签名必须只看真正挂载进这棵树的元素；
    // 组件里创建却未挂载的元素（如仅 sidebar 分支使用的 versionManageBtn）不是 DOM，不能计入。
    let tree: any = null;
    for (let p = 0; p < maxPasses; p++) {
      passes++;
      dirty = false;
      cursor.clear();
      pendingEffects = [];
      lastStart = elements.length;
      tree = KanbanView(props); // 同步渲染；effect 抛错会直接冒泡 ⇒ 断言失败（生命周期缺陷必须变红）
      for (const s of pendingEffects) {
        if (typeof s.cleanup === "function") s.cleanup();
        s.cleanup = s.fn();
      }
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));
      if (!dirty) break;
    }
    return { passElements: () => elements.slice(lastStart), root: () => tree };
  }
  return { settle, elements, fetchLog, observed, passes: () => passes, mod, registered };
}

/** 子树里的全部元素（递归；h() 产生的宿主元素带 children 数组）。 */
function treeOf(node: any, out: any[] = []): any[] {
  if (node == null || typeof node !== "object") return out;
  if (Array.isArray(node)) { for (const n of node) treeOf(n, out); return out; }
  if (node.type) { out.push(node); treeOf(node.children, out); }
  return out;
}
/** 是否为按钮元素。 */
const isButtonEl = (e: any) => e?.type === "button";

/** 元素树文本（含子元素递归）。 */
function treeText(node: any): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(treeText).join(" ");
  if (node.children) return treeText(node.children);
  return "";
}
const elClass = (e: any): string => (typeof e?.props?.className === "string" ? e.props.className : "");
/** 跨 vm realm 的深比较：JSON 往返成宿主 realm 的普通对象（deepStrictEqual 比原型，跨 realm 会误判）。 */
const plain = (v: any) => JSON.parse(JSON.stringify(v));
const withClass = (els: any[], needle: string) => els.filter((e) => elClass(e).includes(needle));
const cardEls = (els: any[]) => els.filter((e) => /(^|\s)dg-card(\s|$)/.test(elClass(e)));
const gridTemplates = (els: any[]) => els.filter((e) => e?.props?.style?.gridTemplateColumns).map((e) => e.props.style.gridTemplateColumns);

function boardFixture(over: Record<string, any> = {}) {
  return {
    lazy: true, backlog_loaded: false, backlog_count: 2, generated_at: "2026-09-24T00:00:00Z",
    supervisorSession: null,
    versions: [
      { slug: "v1", name: "V1", status: "active", goals: [{ id: "g-001", title: "版本目标", status: "draft", tags: [], criteria_count: 0, cards_count: 0 }], goals_count: 1, lazy: false, loaded: true },
      { slug: "v2", name: "V2", status: "active", goals: [], goals_count: 0, lazy: false, loaded: true },
      { slug: "v0", name: "V0", status: "released", goals: [], goals_count: 0, lazy: false, loaded: true },
    ],
    standalone: [{ id: "g-900", title: "独立目标", status: "draft", tags: [], criteria_count: 0, cards_count: 0 }],
    backlog: [],
    ...over,
  };
}
const backlogGoalsFixture = [
  { id: "g-101", title: "backlog 目标一", status: "draft", tags: [], criteria_count: 0, cards_count: 0 },
  { id: "g-102", title: "backlog 目标二", status: "draft", tags: [], criteria_count: 0, cards_count: 0 },
];
/** 点击当前已展开下拉里的某个选项，并等待视图稳定。 */
const clickOpenOption = async (h: ReturnType<typeof createRenderHarness>, r: RenderResult, match: (e: any) => boolean) => {
  const opt = r.passElements().filter(match).pop();
  assert.ok(opt, "下拉里存在目标选项");
  opt.props.onClick({ stopPropagation() {} });
  return h.settle({ sessionId: "s1", host: "sidebar" });
};
/** 先点开「查看版本」触发按钮，再点选项。 */
const clickPickerOption = async (h: ReturnType<typeof createRenderHarness>, r: RenderResult, match: (e: any) => boolean) => {
  const trigger = withClass(r.passElements(), "dg-version-picker-trigger").pop();
  assert.ok(trigger, "窄档存在「查看版本」触发按钮");
  trigger.props.onClick({ stopPropagation() {} });
  return clickOpenOption(h, await h.settle({ sessionId: "s1", host: "sidebar" }), match);
};

test("g-352 B1（渲染级）：单泳道档视图选择器可选 backlog；选中后 backlog 成为唯一泳道且有卡片", async () => {
  const h = createRenderHarness({ boardWidth: 250, payload: { board: boardFixture(), backlogGoals: backlogGoalsFixture } });
  // 默认：单版本档收窄到第一个可见版本（V1），两侧非版本泳道都不渲染
  let r = await h.settle({ sessionId: "s1", host: "sidebar" });
  let els = r.passElements();
  assert.equal(gridTemplates(els)[0], "minmax(0, 1fr)", "默认单版本档：列模板退化为单列");
  assert.equal(cardEls(els).length, 1, "默认只渲染 V1 的那张卡");
  assert.equal(withClass(els, "dg-version-label").length, 1, "默认只有一个版本泳道");
  assert.equal(els.filter((e) => e.props?.key === "backlog-label").length, 0, "默认不渲染 backlog 泳道");

  // 打开视图选择器：backlog 必须可选（负责人裁决）
  withClass(els, "dg-version-picker-trigger").pop().props.onClick({ stopPropagation() {} });
  r = await h.settle({ sessionId: "s1", host: "sidebar" });
  els = r.passElements();
  const optionKeys = els.filter((e) => elClass(e) === "dg-schedule-version-item").map((e) => e.props?.key ?? "(all)");
  assert.ok(optionKeys.includes("vp-backlog"), `视图选择器必须提供 backlog 选项（实得 ${JSON.stringify(optionKeys)}）`);
  assert.ok(optionKeys.includes("(all)"), "「全部版本」入口必须保留");
  assert.ok(optionKeys.includes("vp-v1") && optionKeys.includes("vp-v2"), "活跃版本仍可选");
  assert.ok(!optionKeys.some((k) => k === "vp-v0"), "已发布版本不作为视图备选");

  // 选中 backlog → backlog 成为唯一泳道，且**有卡片**（明细走既有惰性路径按需拉取）
  //（下拉此处已展开，直接点选项，不再点触发按钮——再点会 toggle 关闭）
  r = await clickOpenOption(h, r, (e) => e.props?.key === "vp-backlog");
  els = r.passElements();
  assert.equal(withClass(els, "dg-version-label").length, 0, "backlog 唯一泳道：不再渲染任何版本泳道");
  assert.equal(els.filter((e) => e.props?.key === "backlog-label").length, 1, "backlog 泳道已渲染");
  assert.equal(withClass(els, "dg-backlog-flat-vertical").length, 1, "backlog 泳道走纵向档（单列全宽、强制展开）");
  assert.equal(els.filter((e) => e.props?.key === "backlog-collapsed-summary").length, 0, "不得停在默认折叠态（那等于「只有计数没有卡片」）");
  assert.equal(cardEls(els).length, 2, "backlog 明细必须真的渲染出 2 张卡片");
  assert.equal(gridTemplates(els)[0], "minmax(0, 1fr)", "backlog 唯一泳道同样是单列全宽");
  assert.ok(h.fetchLog.some((u) => u.includes("/api/dsh-graph/backlog-goals")), "选中 backlog 后按需拉取既有 backlog-goals 明细接口");
  assert.equal(withClass(els, "dg-backlog-lane").length, 1, "backlog 平铺容器（既有 backlogRow 渲染路径）");
  // released / standalone 在该档仍不渲染
  assert.equal(els.filter((e) => e.props?.key === "rel-v0").length, 0, "released 泳道不渲染");
  assert.equal(els.filter((e) => typeof e.props?.key === "string" && e.props.key.startsWith("standalone")).length, 0, "独立目标泳道不渲染");
});

test("g-356 判据1/3（渲染级）：460/479/480/520 采样档逐档渲染 —— 460 档进单泳道且批量接受入口在树内", async () => {
  // 动机（brief 第 5 条）：旧阈值下 460px 是多泳道窄档 ⇒ 泳道网格比面板宽、横向滚动把
  // 「确认 / 批量接受」列推出可视区。抬阈值后 460px 直接进单泳道，确认阶段块头自带同构入口。
  // reviewGoals 非空才有一张待确认卡（batchAcceptButtonState 的计数来源）
  const board = boardFixture({
    versions: [{ slug: "v1", name: "V1", status: "active", goals: [{ id: "g-001", title: "待确认目标", status: "review", tags: [], criteria_count: 0, cards_count: 0 }], goals_count: 1, lazy: false, loaded: true }],
  });
  const payload = () => ({ board, backlogGoals: backlogGoalsFixture });

  // ① 460px（原被裁档）⇒ 单泳道：单列全宽模板 + 纵向阶段堆叠 + 批量接受入口在元素树内
  const h460 = createRenderHarness({ boardWidth: 460, payload: payload() });
  const r460 = await h460.settle({ sessionId: "s1", host: "sidebar" });
  const e460 = r460.passElements();
  assert.equal(gridTemplates(e460)[0], "minmax(0, 1fr)", "460px ⇒ 列模板退化为单列（阶段纵向堆叠，无横向滚动）");
  // 纵向堆叠分支的判据：阶段块键形如 `<lane>-v-<stage>`，其父容器是 vstack（flexDirection: column）
  const vblocks = e460.filter((e) => typeof e.props?.key === "string" && /-v-[a-z]+$/.test(e.props.key));
  assert.equal(vblocks.length, 6, `460px ⇒ 六个阶段各一个纵向堆叠块（实得 ${vblocks.length}）`);
  const vstack = parentIndexOf(e460).get(vblocks[0]);
  assert.ok(vstack, "阶段块挂在 vstack 容器内");
  assert.equal(vstack.props.style.flexDirection, "column", "阶段块纵向堆叠（不是横向并排）");
  assert.equal(vstack.props.style.gridColumn, "1 / -1", "vstack 占满单列网格整行");
  assert.equal(withClass(e460, "dg-lane-collapse").length, 0, "460px 单泳道档无版本折叠 ▲/▼");
  const ba460 = withClass(e460, "dg-batch-accept-btn");
  assert.equal(ba460.length, 1, "460px 确认阶段块头必须渲染「批量接受」入口（原缺口：被横向推出可视区）");
  assert.ok(treeText(ba460[0]).includes("批量接受"), `批量接受入口文案可见（实得「${treeText(ba460[0])}」）`);
  assert.equal(ba460[0].props.disabled, false, "有 1 张待确认卡 ⇒ 入口可用（不是 disabled 占位）");

  // ② 479px（新边界内侧）⇒ 同为单泳道
  const h479 = createRenderHarness({ boardWidth: 479, payload: payload() });
  const e479 = (await h479.settle({ sessionId: "s1", host: "sidebar" })).passElements();
  assert.equal(gridTemplates(e479)[0], "minmax(0, 1fr)", "479px ⇒ 单泳道");
  assert.equal(withClass(e479, "dg-lane-collapse").length, 0, "479px 单泳道档无版本折叠开关");

  // ③ 480px（边界外侧）⇒ 多泳道宽档：横向模板 + 各泳道折叠开关 + 列表头批量入口
  const h480 = createRenderHarness({ boardWidth: 480, payload: payload() });
  const e480 = (await h480.settle({ sessionId: "s1", host: "sidebar" })).passElements();
  assert.notEqual(gridTemplates(e480)[0], "minmax(0, 1fr)", "480px ⇒ 横向多泳道模板（与改动前一致）");
  assert.ok(withClass(e480, "dg-lane-collapse").length > 0, "480px 多泳道档保留各泳道折叠开关");

  // ④ 520px（真机采样档）⇒ 仍多泳道，与 480 档同口径
  const h520 = createRenderHarness({ boardWidth: 520, payload: payload() });
  const e520 = (await h520.settle({ sessionId: "s1", host: "sidebar" })).passElements();
  assert.equal(gridTemplates(e520)[0], gridTemplates(e480)[0], "520px 与 480px 同为多泳道模板（≥480 行为一致）");
  assert.ok(withClass(e520, "dg-lane-collapse").length > 0, "520px 多泳道档保留各泳道折叠开关");

  // ⑤ 两侧完全一致（零 host 门控）：460px 下会话页看板页签 == 右侧栏
  const hConv = createRenderHarness({ boardWidth: 460, payload: payload() });
  const hSide = createRenderHarness({ boardWidth: 460, payload: payload() });
  const conv = await hConv.settle({ sessionId: "s1" });
  const side = await hSide.settle({ sessionId: "s1", host: "sidebar" });
  assert.deepEqual(elementSignature(conv.root()), elementSignature(side.root()), "460px：两侧元素签名逐字一致");
  assert.equal(withClass(conv.passElements(), "dg-batch-accept-btn").length, withClass(side.passElements(), "dg-batch-accept-btn").length, "两侧批量接受入口同进同出");
});

// ============================================================================
// g-358（bug）：无版本时窄档单泳道不激活 —— standalone 视为常驻「版本」
//   负责人 2026-09-25 实测报障：「当只有独立目标没有创建版本时，窄窗单泳道模式不激活」，
//   并补充口径「但实际上 standalone 也算一个常驻的版本」。
//   根因：可见版本为空 ⇒ pickSingleVersion(active=[], …) 返回 null，而 backlog / 独立目标两个
//   分支都要求 viewVersionSlug 被**显式**选中 ⇒ singleLaneMode=false ⇒ <480 仍渲染横向网格
//   （网格比面板宽，确认列被推出可视区）。
//   修复口径：<480 且可见版本为空 ⇒ 默认落点 = 独立目标常驻泳道；显式「全部版本」仍是显式退出。
// ============================================================================

/** 「只有独立目标、没有版本」的板（负责人报障场景的原样复刻）。 */
function noVersionBoard(over: Record<string, any> = {}) {
  return boardFixture({
    versions: [],
    standalone: [
      { id: "g-900", title: "独立目标一", status: "draft", tags: [], criteria_count: 0, cards_count: 0 },
      { id: "g-901", title: "独立目标二", status: "review", tags: [], criteria_count: 0, cards_count: 0 },
    ],
    backlog: [],
    backlog_count: 0,
    ...over,
  });
}

test("g-358 判据1/3（渲染级）：无可见版本 + 有 standalone ⇒ <480 默认落到独立目标单泳道（两侧一致）", async () => {
  const payload = () => ({ board: noVersionBoard(), backlogGoals: [] });
  const cases: Array<[string, any]> = [["会话内看板页签", { sessionId: "s1" }], ["右侧栏", { sessionId: "s1", host: "sidebar" }]];
  for (const [label, props] of cases) {
    const h = createRenderHarness({ boardWidth: 460, payload: payload() });
    const els = (await h.settle(props)).passElements();
    const tpl = gridTemplates(els)[0];
    assert.equal(tpl, "minmax(0, 1fr)", `${label}：460px 无版本 ⇒ 必须进单列全宽单泳道（实得 ${tpl}）`);
    assert.ok(!String(tpl).startsWith("130px"), `${label}：不得回落横向多泳道网格（报障形态）`);
    const vblocks = els.filter((e) => typeof e.props?.key === "string" && /^standalone-v-[a-z]+$/.test(e.props.key));
    assert.equal(vblocks.length, 6, `${label}：默认泳道 = 独立目标 ⇒ 六个阶段块纵向堆叠（实得 ${vblocks.length}）`);
    const vstack = parentIndexOf(els).get(vblocks[0]);
    assert.ok(vstack, `${label}：阶段块挂在 vstack 容器内`);
    assert.equal(vstack.props.style.flexDirection, "column", `${label}：阶段纵向堆叠（不是横向并排）`);
    assert.equal(vstack.props.style.gridColumn, "1 / -1", `${label}：vstack 占满单列网格整行`);
    assert.equal(cardEls(els).length, 2, `${label}：独立目标泳道真有卡片（不是只有计数）`);
    assert.equal(els.filter((e) => e.props?.key === "backlog-label").length, 0, `${label}：backlog 泳道不渲染`);
    assert.equal(withClass(els, "dg-version-label").length, 0, `${label}：无版本泳道`);
    assert.equal(withClass(els, "dg-lane-collapse").length, 0, `${label}：单泳道档无版本折叠 ▲/▼`);
    assert.ok(withClass(els, "dg-batch-accept-btn").length >= 1, `${label}：确认阶段块头自带批量接受入口（窄档缺口不复发）`);

    // 判据 3：选择器当前项显示「独立目标」（不是「全部版本」），且 backlog / 「全部版本」出口保留
    const trigger = withClass(els, "dg-version-picker-trigger").pop();
    assert.ok(trigger, `${label}：单泳道档存在「查看版本」触发器`);
    assert.ok(treeText(trigger).includes("独立目标"), `${label}：当前项显示「独立目标」（实得「${treeText(trigger)}」）`);
    assert.ok(!treeText(trigger).includes("全部版本"), `${label}：当前项不得显示「全部版本」`);
    trigger.props.onClick({ stopPropagation() {} });
    const opened = (await h.settle(props)).passElements();
    const items = opened.filter((e) => elClass(e) === "dg-schedule-version-item");
    const keys = items.map((e) => e.props?.key ?? "(all)");
    assert.ok(keys.includes("(all)"), `${label}：「全部版本」出口保留（实得 ${JSON.stringify(keys)}）`);
    assert.ok(keys.includes("vp-backlog"), `${label}：backlog 仍可选（实得 ${JSON.stringify(keys)}）`);
    const standaloneOpt = items.find((e) => e.props?.key === "vp-standalone");
    assert.ok(standaloneOpt, `${label}：独立目标仍是选项`);
    assert.ok(treeText(standaloneOpt).trim().startsWith("✓"), `${label}：独立目标呈选中态（实得「${treeText(standaloneOpt)}」）`);
  }
  // 两侧完全一致（零 host 门控不复发）
  const hConv = createRenderHarness({ boardWidth: 460, payload: payload() });
  const hSide = createRenderHarness({ boardWidth: 460, payload: payload() });
  const conv = await hConv.settle({ sessionId: "s1" });
  const side = await hSide.settle({ sessionId: "s1", host: "sidebar" });
  assert.deepEqual(elementSignature(conv.root()), elementSignature(side.root()), "460px 无版本：两侧元素签名逐字一致");
});

test("g-358 判据2（渲染级）：无版本时显式「全部版本」仍回多泳道；搜索激活改走 g-366 单列聚合泳道", async () => {
  const payload = () => ({ board: noVersionBoard(), backlogGoals: [] });
  // ① 显式「全部版本」⇒ 退出收窄、回到横向多泳道档（既有口径不变）
  const h = createRenderHarness({ boardWidth: 460, payload: payload() });
  let r = await h.settle({ sessionId: "s1", host: "sidebar" });
  const trigger = withClass(r.passElements(), "dg-version-picker-trigger").pop();
  assert.ok(trigger, "单泳道档存在「查看版本」触发器");
  trigger.props.onClick({ stopPropagation() {} });
  r = await clickOpenOption(h, await h.settle({ sessionId: "s1", host: "sidebar" }),
    (e) => elClass(e) === "dg-schedule-version-item" && e.props?.key == null);
  const els = r.passElements();
  const tpl = gridTemplates(els)[0];
  assert.ok(String(tpl).startsWith("130px"), `显式「全部版本」必须回横向多列模板（实得 ${tpl}）`);
  assert.equal(els.filter((e) => e.props?.key === "standalone-label").length, 1, "横向档下独立目标泳道回到常规形态");
  assert.equal(els.filter((e) => typeof e.props?.key === "string" && /^standalone-v-/.test(e.props.key)).length, 0, "横向档不再纵向堆叠");

  // ② g-366 改口径后：搜索激活**不再挂起收窄回落横向网格**，而是换成单列「搜索结果」聚合泳道
  //（无可见版本 + 命中独立目标 ⇒ 该命中仍必须在场，g-233「命中不得被视图过滤藏掉」不回退）。
  const h2 = createRenderHarness({ boardWidth: 460, payload: payload() });
  let r2 = await h2.settle({ sessionId: "s1", host: "sidebar" });
  assert.equal(gridTemplates(r2.passElements())[0], "minmax(0, 1fr)", "先确认默认已进单泳道");
  const input = r2.passElements().filter((e) => e.props?.className === "dg-search-input").pop();
  assert.ok(input, "存在搜索输入框");
  input.props.onChange({ target: { value: "独立" } });
  r2 = await h2.settle({ sessionId: "s1", host: "sidebar" });
  const input2 = r2.passElements().filter((e) => e.props?.className === "dg-search-input").pop();
  assert.ok(input2, "搜索框仍在渲染");
  input2.props.onKeyDown({ key: "Enter", shiftKey: false, preventDefault() {} });
  r2 = await h2.settle({ sessionId: "s1", host: "sidebar" });
  const els2 = r2.passElements();
  const tpl2 = gridTemplates(els2)[0];
  assert.equal(tpl2, "minmax(0, 1fr)", `搜索激活必须保持单列（实得 ${tpl2}）`);
  assert.ok(!String(tpl2).startsWith("130px"), "搜索激活不得回落横向多泳道全宽网格（g-366 判据 1）");
  assert.equal(els2.filter((e) => e.props?.key === "search-lane-label").length, 1, "只渲染一条「搜索结果」聚合泳道");
  assert.equal(els2.filter((e) => e.props?.id === "goal-g-900").length, 1, "独立目标命中仍在渲染（g-233 不回退）");
});

test("g-358 判据4（渲染级）：全空（versions/standalone/backlog 皆空）时 <480 不渲染横向网格、不抛错", async () => {
  const board = boardFixture({ versions: [], standalone: [], backlog: [], backlog_count: 0 });
  const payload = () => ({ board, backlogGoals: [] });
  // 所选口径（用断言钉住）：渲染**空单泳道**——六个阶段块 + 泳道头「＋」新建入口，不是横向网格、不是空态行。
  for (const width of [250, 460, 479]) {
    const h = createRenderHarness({ boardWidth: width, payload: payload() });
    const els = (await h.settle({ sessionId: "s1", host: "sidebar" })).passElements();
    const tpl = gridTemplates(els)[0];
    assert.equal(tpl, "minmax(0, 1fr)", `${width}px 全空 ⇒ 空单泳道（实得 ${tpl}）`);
    assert.ok(!String(tpl).startsWith("130px"), `${width}px 全空不得渲染横向网格`);
    assert.equal(els.filter((e) => typeof e.props?.key === "string" && /^standalone-v-[a-z]+$/.test(e.props.key)).length, 6,
      `${width}px 全空仍给六个阶段块（所处口径 = 空单泳道）`);
    assert.equal(cardEls(els).length, 0, `${width}px 全空零卡片`);
    assert.equal(withClass(els, "dg-lane-collapse").length, 0, `${width}px 单泳道档无折叠开关`);
  }
  // 480px（边界外侧）仍为宽档横向模板 —— ≥480 各档与改动前一致
  const h480 = createRenderHarness({ boardWidth: 480, payload: payload() });
  const e480 = (await h480.settle({ sessionId: "s1", host: "sidebar" })).passElements();
  assert.ok(String(gridTemplates(e480)[0]).startsWith("130px"), "480px 全空仍为横向多泳道档（与改动前一致）");
  // 两侧完全一致
  const hConv = createRenderHarness({ boardWidth: 460, payload: payload() });
  const hSide = createRenderHarness({ boardWidth: 460, payload: payload() });
  const conv = await hConv.settle({ sessionId: "s1" });
  const side = await hSide.settle({ sessionId: "s1", host: "sidebar" });
  assert.deepEqual(elementSignature(conv.root()), elementSignature(side.root()), "460px 全空：两侧元素签名逐字一致");
});

test("g-352 B1（渲染级）：搜索激活时 g-366 单列聚合泳道取代 backlog 唯一泳道（g-233 优先级不变）", async () => {
  const h = createRenderHarness({ boardWidth: 250, payload: { board: boardFixture(), backlogGoals: backlogGoalsFixture } });
  let r = await h.settle({ sessionId: "s1", host: "sidebar" });
  // 选中 backlog 后进入搜索态：常规收窄让位给「搜索结果」聚合泳道，命中仍全部在场（不被视图过滤藏掉）
  r = await clickPickerOption(h, r, (e) => e.props?.key === "vp-backlog");
  assert.equal(withClass(r.passElements(), "dg-backlog-flat-vertical").length, 1, "先确认 backlog 唯一泳道生效");
  const input = r.passElements().filter((e) => e.props?.className === "dg-search-input").pop();
  assert.ok(input, "存在搜索输入框");
  input.props.onChange({ target: { value: "目标" } });
  r = await h.settle({ sessionId: "s1", host: "sidebar" });
  const input2 = r.passElements().filter((e) => e.props?.className === "dg-search-input").pop();
  assert.ok(input2, "搜索框仍在渲染");
  input2.props.onKeyDown({ key: "Enter", shiftKey: false, preventDefault() {} });
  r = await h.settle({ sessionId: "s1", host: "sidebar" });
  const els = r.passElements();
  assert.equal(els.filter((e) => e.props?.key === "search-lane-label").length, 1, "搜索激活 ⇒ 单列「搜索结果」聚合泳道");
  assert.equal(withClass(els, "dg-backlog-flat-vertical").length, 0, "backlog 唯一泳道在搜索态让位（不叠加渲染）");
  // g-233：命中（含 backlog 惰性加载进来的两条）不得被视图过滤藏掉
  for (const id of ["g-001", "g-900", "g-101", "g-102"]) {
    assert.equal(els.filter((e) => e.props?.id === "goal-" + id).length, 1, `命中 ${id} 必须在聚合泳道内渲染`);
  }
});

test("g-352 B1（渲染级）：「全部版本」出口保留 —— 选中后回到多泳道横向档", async () => {
  const h = createRenderHarness({ boardWidth: 250, payload: { board: boardFixture(), backlogGoals: backlogGoalsFixture } });
  let r = await h.settle({ sessionId: "s1", host: "sidebar" });
  r = await clickPickerOption(h, r, (e) => elClass(e) === "dg-schedule-version-item" && e.props?.key == null);
  const els = r.passElements();
  const tpl = gridTemplates(els)[0];
  assert.ok(tpl && tpl.startsWith("130px"), `「全部版本」必须退出单列档、回到横向多列模板（实得 ${tpl}）`);
  assert.equal(els.filter((e) => e.props?.key === "backlog-collapsed-summary").length, 1, "backlog 回到宽档默认折叠摘要行");
  assert.equal(withClass(els, "dg-backlog-flat-vertical").length, 0, "不再走纵向唯一泳道形态");
});

test("g-352 判据7（渲染级）：数据未就绪（loading 根节点无 ref）时 ResizeObserver effect 安全返回，不抛错", async () => {
  // board=null ⇒ fetch 永不 settle ⇒ 根节点始终是 loading 里的裸 div（没有 ref）。
  // 这正是 att-001 真机缺陷 #1 的生命周期形态；effect 里的 null 守卫一旦被删，这里必定 TypeError。
  const h = createRenderHarness({ boardWidth: 250, payload: { board: null } });
  const r = await h.settle({ sessionId: "s1", host: "sidebar" });
  assert.ok(r.passElements().length > 0, "loading 分支仍渲染出根节点");
  assert.equal(h.observed.length, 0, "根节点未挂载 ⇒ 绝不能让 ResizeObserver 观测到 null（守卫生效）");
});

// ============================================================================
// g-352 att-005（负责人 2026-09-25 人工 gate）：判据 5 新口径
//   ① 会话内看板页签 == 侧栏（同一组件 / 同一份实现 / 同一逻辑）
//   ② 对话本体零新增差异（对话内容区仍是红线）
//   —— 旧口径「conversation.view 路径 DOM/样式逐字不变」已由负责人显式放宽并替换。
// ============================================================================

test("g-352 att-005 判据5①（渲染级）：会话内看板页签 == 侧栏 —— 同一组件/同一实现，元素签名逐字一致", async () => {
  const payload = () => ({ board: boardFixture(), backlogGoals: backlogGoalsFixture });
  for (const width of [250, 480, 900]) {
    const hConv = createRenderHarness({ boardWidth: width, payload: payload() });
    const conv = await hConv.settle({ sessionId: "s1" });
    const hSide = createRenderHarness({ boardWidth: width, payload: payload() });
    const side = await hSide.settle({ sessionId: "s1", host: "sidebar" });
    // 同一个 renderer / 同一个组件：两侧元素签名（结构 + class + 样式键值 + 关键 prop 存在性）逐字一致
    assert.deepEqual(
      elementSignature(conv.root()), elementSignature(side.root()),
      `${width}px：会话内看板页签与侧栏必须渲染完全一致的元素树（att-005 判据 5①）`,
    );
    // 两侧都挂宽度观测、都带共用的 .dg-head、窄档行为一致
    assert.equal(hConv.observed.length, hSide.observed.length, `${width}px：两侧的 ResizeObserver 订阅数一致`);
    const convHead = conv.passElements().filter((e) => elClass(e) === "dg-head");
    const sideHead = side.passElements().filter((e) => elClass(e) === "dg-head");
    assert.equal(convHead.length, 1, `${width}px：会话内看板页签头部带共用 .dg-head`);
    assert.equal(sideHead.length, 1, `${width}px：侧栏头部带同一个 .dg-head`);
    assert.deepEqual(plain(convHead[0].props.style), plain(sideHead[0].props.style), "两侧头部样式逐字一致（S.head 本体）");
    assert.deepEqual(plain(convHead[0].props.style), { display: "flex", alignItems: "center", gap: 12, marginBottom: 8 }, "头部样式仍是 S.head 本体");
    // 窄档专属控件在两侧同进同出（不再有「只有侧栏才有」的分叉）
    for (const cls of ["dg-head-overflow-trigger", "dg-narrow-head-btn"]) {
      assert.equal(withClass(conv.passElements(), cls).length, withClass(side.passElements(), cls).length,
        `${width}px：${cls} 在两侧出现次数一致`);
    }
  }
  // 单一实现：全仓只有一个 KanbanView 定义、客户端源码零 host 门控
  const defs = ["drag-prompts", "kanban", "plugin"].flatMap((m) => [...readClient(m).matchAll(/function KanbanView\(/g)].length);
  assert.equal(defs.reduce((a, b) => a + b, 0), 1, "不得存在第二套看板渲染实现");
  assert.doesNotMatch(readClient("kanban"), /sidebarHost|props\?\.host/);
});

test("g-352 att-005 判据5②（渲染级）：对话本体零新增差异（插件只在自己的看板根里渲染）", async () => {
  // 「对话本体」= 宿主渲染的对话内容区。插件对它唯一的接触点是 conversation.view 的注册块
  //（逐字未变的强断言在 g330-sidebar-tab.test.ts「判据2」，本套件不重复也不削弱）
  // + 自己的看板根节点；其余 DOM（弹窗/抽屉）只在用户点击后经既有 portal 打开。
  // 这里给出可自动化的两条：① 挂载点集合/依赖面不变；② 静态渲染只产出一个自有根节点。
  const plugin = readClient("plugin");
  assert.match(plugin, /ctx\.slots\.inject\("conversation\.view"/, "conversation.view 挂载点仍在");
  assert.match(plugin, /\(props\) => h\(KanbanView, props\)/, "conversation.view 仍渲染同一个 KanbanView");
  assert.match(plugin, /inject: \["slots", "sessions"\]/, "硬 inject 不得新增（对话本体的依赖面不变）");
  const h = createRenderHarness({ boardWidth: 900, payload: { board: boardFixture(), backlogGoals: backlogGoalsFixture } });
  assert.deepEqual(Array.from(h.mod.inject), ["slots", "sessions"], "运行时 inject 仍是 [slots, sessions]");
  assert.equal(h.registered.filter((r) => r.def?.name === "conversation.view").length, 1, "conversation.view 仍只有一个注册项（未新增宿主挂载点）");
  // 静态（无任何点击）渲染：自有根节点恰好一个，且就是看板根（不往对话本体里插别的节点）
  const r = await h.settle({ sessionId: "s1" });
  const els = r.passElements();
  const roots = els.filter((e) => e.props?.["data-dsh-graph-kanban"] === "");
  assert.equal(roots.length, 1, "静态渲染只产出一个 [data-dsh-graph-kanban] 根节点");
  assert.equal(r.root(), roots[0], "渲染返回值就是该根节点（没有额外的兄弟/portal 节点混进对话本体）");
  assert.equal(elClass(roots[0]), "dg-kanban-root", "根节点 class 不变");
  for (const marker of ["dg-version-drawer", "dg-goal-modal", "batch-accept-modal"]) {
    assert.equal(els.filter((e) => e.props?.key === marker).length, 0, `静态渲染不得打开 ${marker}（弹窗/抽屉仍需用户点击）`);
  }
});

test("g-352 C3/判据2：min-width:0 的门控是纯函数契约（宽档返回的键集合与基线逐字一致）", () => {
  // 基线（g-352 之前）搜索框两层的内联样式键集合——逐字对照，不做近似
  const BASELINE_WRAP = { display: "flex", alignItems: "center", gap: 6, marginLeft: "auto", flexShrink: 0 };
  const BASELINE_INNER = { position: "relative", display: "flex", alignItems: "center" };
  assert.deepEqual(searchBarWrapStyle(false), BASELINE_WRAP, "宽档搜索框包装层必须与基线逐字一致");
  assert.deepEqual(searchBarInnerStyle(false), BASELINE_INNER, "宽档搜索框内层必须与基线逐字一致");
  assert.equal(Object.prototype.hasOwnProperty.call(searchBarWrapStyle(false), "minWidth"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(searchBarInnerStyle(false), "minWidth"), false);
  // 恰好窄档多一个 minWidth:0，其余键一字不改
  assert.deepEqual(searchBarWrapStyle(true), { ...BASELINE_WRAP, minWidth: 0 });
  assert.deepEqual(searchBarInnerStyle(true), { ...BASELINE_INNER, minWidth: 0 });
  // 渲染路径确实走门控函数（kanban.js 内不再有无门控的字面 minWidth:0）
  const kanban = readClient("kanban");
  assert.match(kanban, /style: searchBarWrapStyle\(narrowActive\),/);
  assert.match(kanban, /h\("div", \{ style: searchBarInnerStyle\(narrowActive\) \},/);
  const searchBarStart = kanban.indexOf("const searchBarEl = h(\"div\", {");
  assert.ok(searchBarStart > 0, "搜索框定义可定位");
  const searchBarSlice = kanban.slice(searchBarStart, searchBarStart + 900);
  assert.doesNotMatch(searchBarSlice, /minWidth: 0/, "搜索框路径不得再有裸 minWidth:0（必须经 searchBarWrapStyle/InnerStyle 门控）");
  // HOVER_CSS 是共享样式表（两个宿主共同注入同一份实现），新增规则必须带显式声明
  const css = readClient("constants");
  assert.match(css, /g-352 att-005 共享声明：HOVER_CSS 这一整块样式表由\*\*两个宿主共同注入\*\*/, "共享 HOVER_CSS 的增加必须有显式声明（复核者 C3 要求）");
  const hover = css.slice(css.indexOf("const HOVER_CSS"), css.indexOf("`;", css.indexOf("const HOVER_CSS")));
  for (const sel of [".dg-head", ".dg-narrow-head-btn", ".dg-narrow-panel-btn", ".dg-backlog-flat-vertical"]) {
    assert.ok(hover.includes(sel), `HOVER_CSS 内定义 ${sel}`);
  }
  // 折叠弹层只由 toolbarCollapsed（断点档 OR 头部实测）门控
  assert.match(kanban, /toolbarCollapsed[\s\S]{0,700}?key: "tb-overflow"/, "折叠弹层由 toolbarCollapsed 门控");
  // att-003 第 8 项：选择器改由 renderVersionPicker(inLane) 统一构造 —— 头部只在「全部版本」
  // 多泳道档保留一份（narrowSingleTier && !singleLaneMode），单泳道档则挂进版本行标题（laneVersionPickerEl）
  assert.match(kanban, /narrowSingleTier && !singleLaneMode \? renderVersionPicker\(false\) : null/, "头部选择器由 narrowSingleTier/单泳道档门控");
  assert.match(kanban, /const laneVersionPickerEl = singleLaneMode \? renderVersionPicker\(true\) : null;/, "单泳道档选择器由 singleLaneMode 门控");
  assert.match(kanban, /vertical \? laneVersionPickerEl : null/, "选择器挂在纵向（唯一）泳道行标题里");
});

test("g-352 att-005 B3（渲染级）：七项工具条折叠由「<480 断点 OR 头部实测装不下」驱动，且只折叠这七项", async () => {
  const payload = () => ({ board: boardFixture(), backlogGoals: backlogGoalsFixture });
  const flat = ["Refresh", "Tag Filter", "Memory", "Help", "Knowledge", "⚙"];
  const headOf = (els: any[]) => els.filter((e) => elClass(e) === "dg-head").pop();
  // ① 宽档 + 头部实测装得下（7 个子项 × 50px + 间隙 = 420px ≤ 900px）⇒ 平铺、无折叠触发
  const hFit = createRenderHarness({ boardWidth: 900, headChildWidth: 50, headChildCount: 7, payload: payload() });
  const fitEls = (await hFit.settle({ sessionId: "s1", host: "sidebar" })).passElements();
  assert.equal(withClass(fitEls, "dg-head-overflow-trigger").length, 0, "装得下不得折叠");
  assert.equal(treeOf(headOf(fitEls)).filter(isButtonEl).length, 6, "平铺态头部 6 颗工具条按钮（+ ⚙ 已计入）");
  // ② 宽档 + 头部实测装不下（7 × 200 + 间隙 = 1470px > 900px）⇒ 折叠七项进「⋯ 工具」
  const hTight = createRenderHarness({ boardWidth: 900, headChildWidth: 200, headChildCount: 7, payload: payload() });
  let tightEls = (await hTight.settle({ sessionId: "s1", host: "sidebar" })).passElements();
  const trigger = withClass(tightEls, "dg-head-overflow-trigger").pop();
  assert.ok(trigger, "头部实测装不下（1470 > 900）⇒ 必须折叠");
  const headBtns = treeOf(headOf(tightEls)).filter(isButtonEl).map((b) => treeText(b).trim().slice(0, 12));
  assert.deepEqual(headBtns, ["⋯ 工具"], "折叠后头部只剩「⋯ 工具」触发按钮（七项全部收进弹层）");
  // ③ 弹层里恰好这七项（图标 + 文字），不再夹带版本管理/创建版本
  trigger.props.onClick({ stopPropagation() {} });
  tightEls = (await hTight.settle({ sessionId: "s1", host: "sidebar" })).passElements();
  const rows = withClass(tightEls, "dg-narrow-panel-btn");
  const keys = rows.map((r) => String(r.props.key).replace(/^ov-/, ""));
  assert.deepEqual(keys, ["refresh", "tagfilter", "memory", "help", "shared", "settings"], "默认（无标签筛选）弹层恰好 6 行 + 已归档开关");
  for (const row of rows) {
    const text = treeText(row);
    assert.ok(/^\S+ \S/.test(text), `弹层行必须「图标 + 文字」：${text}`);
    assert.notEqual(row.props.style.textOverflow, "ellipsis", "弹层行不得用省略号吞字");
  }
  assert.ok(tightEls.filter((e) => e.props?.key === "tb-archived").length === 1, "已归档开关随七项进弹层");
  // ④ 断点档（<480）即便「测得装得下」也必须折叠（负责人判据 1 的硬断点）
  const hTier = createRenderHarness({ boardWidth: 250, headChildWidth: 10, headChildCount: 7, payload: payload() });
  const tierEls = (await hTier.settle({ sessionId: "s1", host: "sidebar" })).passElements();
  assert.equal(withClass(tierEls, "dg-head-overflow-trigger").length, 1, "<480px 必须折叠（即使实测宽度足够）");
  assert.ok(!flat.some((t) => treeOf(headOf(tierEls)).some((e) => isButtonEl(e) && treeText(e).includes(t))), "断点档头部不得残留七项按钮");
});

// ============================================================================
// att-003：负责人人工 gate 反馈（1-5 项）+ 追加（6/7/8/9 项）
//   —— 与 1-5 同一套证据口径：纯函数口径 + **渲染级**断言（vm + 迷你 React harness，
//      真调用 KanbanView / SupervisorBar / LiveStrip，真点击触发按钮/选项）。
// ============================================================================

test("g-352 att-003 第1/5/9项（纯函数口径）：图标 + 文字、选项图标与勾选、同行按钮尺寸唯一真源", () => {
  // 第 1 项：折叠弹层每一行都同时有图标与文字；i18n 标签自带的图标被剥离（不出现「🏷️ 🏷️ 标签筛选」）
  const rows: Array<[string, string, string]> = [
    ["refresh", "刷新", "⟳ 刷新"],
    ["tagfilter", "🏷️ 标签筛选", "🏷️ 标签筛选"],
    ["tagclear", "清除筛选", "✕ 清除筛选"],
    ["memory", "🧠 记忆", "🧠 记忆"],
    ["help", "📖 使用说明", "📖 使用说明"],
    ["shared", "📇 项目知识库（共享条目）", "📇 项目知识库"],
    ["settings", "看板设置", "⚙ 看板设置"],
    ["versionmanage", "🏷️ 版本管理", "🏷️ 版本管理"],
    ["createversion", "创建版本", "＋ 创建版本"],
  ];
  for (const [key, raw, label] of rows) {
    const e = headPanelEntry(key, raw);
    assert.ok(e.icon, `${key} 行必须有图标`);
    assert.ok(e.text, `${key} 行必须有文字`);
    assert.equal(e.label, label, `${key} 行的「图标 + 文字」口径`);
    assert.equal(e.label, e.icon + " " + e.text);
    assert.doesNotMatch(e.text, /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u, `${key} 的文字不得再带前导图标`);
  }
  // en 长标签同样去掉括号补充说明（窄弹层里可读）
  assert.equal(headPanelEntry("shared", "📇 Project Knowledge Base (Shared Entries)").label, "📇 Project Knowledge Base");
  assert.equal(headPanelEntry("memory", "🧠 Memory").label, "🧠 Memory");
  // 第 5 项①：选项用与看板一致的图标；**勾选不替代图标**（✓ 与图标并存）
  assert.equal(viewOptionLabel("version", "V1", false), "🏷️ V1");
  assert.equal(viewOptionLabel("version", "V1", true), "✓ 🏷️ V1");
  assert.equal(viewOptionLabel("all", "全部版本", false), "▸ 全部版本");
  assert.equal(viewOptionLabel("all", "全部版本", true), "✓ ▸ 全部版本");
  assert.equal(viewOptionLabel("backlog", "backlog", true), "✓ 📥 backlog");
  assert.equal(viewOptionLabel("standalone", "独立目标", true), "✓ 📌 独立目标");
  assert.equal(VIEW_OPTION_ICONS.version, "🏷️", "版本图标与看板泳道一致");
  assert.equal(VIEW_OPTION_ICONS.standalone, "📌", "独立目标图标与排期选择器一致");
  // 第 5 项②：触发器带下拉箭头
  assert.equal(viewPickerTriggerText("📋 V1"), "📋 V1 ▾");
  // 第 9 项：同行按钮尺寸口径唯一真源（文字按钮等高；图标按钮与同行文字按钮等高的 1:1 方形）
  const tb = rowBtnStyle();
  const iconOnly = rowBtnStyle({ iconOnly: true });
  assert.equal(tb.height, ROW_BTN_METRICS.height);
  assert.equal(iconOnly.height, ROW_BTN_METRICS.height, "图标按钮必须与同行文字按钮等高");
  assert.equal(iconOnly.width, ROW_BTN_METRICS.height, "图标按钮必须 1:1 方形");
  assert.equal(iconOnly.minWidth, ROW_BTN_METRICS.height, "图标按钮不得被压扁");
  assert.equal(tb.padding, ROW_BTN_METRICS.padding);
  assert.equal(iconOnly.padding, "0");
  assert.equal(tb.fontSize, iconOnly.fontSize, "同字号基准");
  assert.equal(tb.lineHeight, iconOnly.lineHeight, "同行高基准");
  // 源码契约：口径只有一处定义，头部/工具条/泳道/弹层/主管栏全部引用它
  const helpers = readClient("helpers");
  assert.doesNotMatch(helpers, /rowBtnStyle|ROW_BTN_METRICS/, "尺寸口径不在 helpers 里另立一份");
  const kanban = readClient("kanban");
  assert.match(kanban, /const tbBtnStyle = \{ \.\.\.S\.btn, \.\.\.rowBtnStyle\(\), marginLeft: 8 \};/);
  assert.match(kanban, /\.\.\.rowBtnStyle\(\{ iconOnly: true \}\)/, "图标按钮（齿轮/泳道 [+]）走同一方形口径");
  assert.match(readClient("supervisor-bar"), /rowBtnStyle\(\{ iconOnly: true \}\)/, "主管栏跳转图标按钮走同一口径");
  for (const mod of ["kanban", "supervisor-bar", "narrow-width"]) {
    assert.doesNotMatch(readClient(mod), /^\s*import\s/m, `${mod} 不得引入 ESM import（零新依赖）`);
  }
});

test("g-352 att-003 第1项（渲染级）：折叠工具条下拉每一行都「图标 + 文字」，文字不被省略号吞掉", async () => {
  const h = createRenderHarness({ boardWidth: 250, payload: { board: boardFixture(), backlogGoals: backlogGoalsFixture } });
  let els = (await h.settle({ sessionId: "s1", host: "sidebar" })).passElements();
  const trigger = withClass(els, "dg-head-overflow-trigger").pop();
  assert.ok(trigger, "窄档存在折叠工具条触发按钮");
  trigger.props.onClick({ stopPropagation() {} });
  els = (await h.settle({ sessionId: "s1", host: "sidebar" })).passElements();
  const rows = withClass(els, "dg-narrow-panel-btn");
  assert.equal(rows.length, 6, "默认（无标签筛选）应有 6 行：刷新/标签筛选/记忆/使用说明/知识库/设置（att-005：版本管理/创建版本回网格左上角，不再进弹层）");
  const iconOf: Record<string, string> = {
    refresh: "⟳", tagfilter: "🏷️", memory: "🧠", help: "📖", shared: "📇", settings: "⚙",
  };
  for (const row of rows) {
    const key = String(row.props.key).replace(/^ov-/, "");
    const text = treeText(row);
    assert.ok(iconOf[key], `未预期的弹层行 ${key}`);
    assert.ok(text.startsWith(iconOf[key] + " "), `${key} 行必须以「图标 + 空格」开头（实得「${text}」）`);
    assert.ok(text.slice(iconOf[key].length + 1).trim().length > 0, `${key} 行必须有可见文字`);
    assert.ok(row.props.title, `${key} 行必须有 tooltip`);
    // 文字不得被省略号吞掉：内联与 CSS 兜底都不再省略（弹层宽度按最长一行自适应）
    assert.notEqual(row.props.style.textOverflow, "ellipsis", `${key} 行不得用省略号吞字`);
    assert.notEqual(row.props.style.overflow, "hidden", `${key} 行不得裁掉文字`);
    // 第 9 项：下拉项与触发按钮同一尺寸口径
    assert.equal(row.props.style.height, trigger.props.style.height, `${key} 行与触发按钮等高`);
    assert.equal(row.props.style.padding, trigger.props.style.padding, `${key} 行与触发按钮同级内边距`);
  }
  // 负责人点名的两处：刷新补图标、设置补文字
  assert.equal(treeText(rows.find((r) => r.props.key === "ov-refresh")!), "⟳ 刷新");
  assert.equal(treeText(rows.find((r) => r.props.key === "ov-settings")!), "⚙ 看板设置");
  assert.equal(rows.find((r) => r.props.key === "ov-versionmanage"), undefined, "版本管理不再进弹层（回网格左上角）");
  assert.equal(rows.find((r) => r.props.key === "ov-createversion"), undefined, "创建版本不再进弹层（回网格左上角）");
  // 真机修正（第 1 项）：弹层锚定到看板右缘 —— 否则菜单左伸出侧栏会被宿主裁掉、行文字全被吞
  //（439px 真机实测：原 right:0 锚在触发按钮右缘，240px 菜单左伸 172px 被裁）
  assert.deepEqual(popoverAnchor({ right: 1149 }, { right: 1428, width: 427 }, 240), { right: -279, minWidth: 240 });
  assert.deepEqual(popoverAnchor({ right: 1149 }, { right: 1428, width: 427 }, 220), { right: -279, minWidth: 220 });
  assert.equal(popoverAnchor({ right: 1149 }, { right: 1250, width: 250 }, 240)!.minWidth, 226, "板宽不足时菜单宽度收敛到板内");
  assert.equal(popoverAnchor({ right: 100 }, { right: 100, width: 330 }, 220)!.right, 0, "触发按钮已在右缘 ⇒ 偏移 0");
  assert.equal(popoverAnchor({}, { right: 100, width: 330 }, 220), null, "测量不可用 → null（调用方回落 right:0）");
  assert.equal(popoverAnchor({ right: 10 }, { right: 10, width: 0 }, 220), null);
  // 弹层容器（工具条折叠菜单的 zIndex 100000 是它唯一的稳定标记）
  const menuEl = els.filter((e) => e.props?.style?.zIndex === 100000).pop();
  assert.ok(menuEl, "弹层容器可定位");
  assert.equal(menuEl.props.style.right, 0, "假节点触发按钮与看板同矩形 ⇒ 偏移 0");
  assert.equal(menuEl.props.style.minWidth, 226, "菜单宽度按板宽收敛（250-24），绝不超出看板可视区");
  // 已归档行仍是「勾选框 + 图标文字」
  const archived = els.filter((e) => e.props?.key === "tb-archived").pop();
  assert.ok(archived, "弹层里保留显示已归档开关");
  assert.ok(treeText(archived).includes("已归档"));
  assert.equal([...treeText(archived)].some((c) => /\p{Extended_Pictographic}/u.test(c)), true, "已归档行带图标");
});

// ============================================================================
// g-352 att-007：⋯ 工具 弹层的**位置级**断言（att-006 自证时发现、att-003/005 漏检的那条）
//   漏检复盘：att-003 只查文本/尺寸（**没查 x/y**）；att-005/006 真机只查行数与越框——
//   横向排布时「每行宽度仍与菜单同宽（320）」⇒ 越框恒为 0，于是「5 行同一 y」没被发现。
//   本组断言落在**行间位置**上：① 各行 y 严格递增；② 末行底部落在菜单框内
//   （或 scrollHeight <= clientHeight）；③ 行数 = 期望项数；④ 每行 cw == sw（不截断）；
//   ⑤ 菜单右缘 ≈ 看板右缘。**两侧（会话页看板页签 / 右侧栏）都断言。**
//   真机几何（3086 改后 / 3088 改前）在下方以常量固化，保证这条判据不依赖人工重复操作。
// ============================================================================

/**
 * att-007 极简布局模型：只模拟与本次缺陷相关的两条规则（其余一切忽略）。
 *  ① 容器 display:flex + flexDirection:column ⇒ 子项被块级化，各占一行：y 依次累加（行高 + margin-top）；
 *  ② 否则子项按行内流排布：容器（或继承）的 white-space 不是 normal 时**没有换行机会** ⇒
 *     全部同一 y、x 依次累加（每行宽度 = 菜单内容宽度）—— 这正是 att-006 真机实测到的形态。
 * 目的：让「y 严格递增」这条判据能由**渲染出来的样式**推导，并且可被证伪
 * （喂 att-006 的容器/行样式 ⇒ 必判 not-ascending；喂修复后的样式 ⇒ 通过）。
 */
function modelPanelRows(menuStyle: any, rowStyles: any[], menuWidth: number, menuTop = 100) {
  const px = (v: any, dflt: number) => {
    const n = Number(String(v ?? dflt).replace("px", ""));
    return Number.isFinite(n) ? n : dflt;
  };
  const column = String(menuStyle.display) === "flex" && String(menuStyle.flexDirection) === "column";
  const wraps = String(menuStyle.whiteSpace ?? "nowrap") === "normal";
  const padV = 12; // S.inlineMenu 的 padding "6px 0"
  const marginTop = (s: any) => px(String(s.margin ?? "0").split(" ")[0], 0);
  const rows: Array<{ y: number; height: number }> = [];
  let y = menuTop + padV;
  for (const s of rowStyles) {
    const h = px(s.height, 26);
    const mt = marginTop(s);
    // 纵向堆叠 = 容器是 flex column **或** 行内流里有换行机会（white-space 不是 nowrap）
    if (column || wraps) { rows.push({ y, height: h }); y += h + mt; }
    else { rows.push({ y: menuTop + padV, height: h }); }
  }
  const contentH = column
    ? padV * 2 + rowStyles.reduce((a, s) => a + px(s.height, 26) + marginTop(s), 0)
    : padV * 2 + Math.max(...rowStyles.map((s) => px(s.height, 26)));
  void menuWidth;
  return { rows, menu: { top: menuTop, height: contentH, scrollHeight: contentH, clientHeight: contentH } };
}

/** 改后真机实测（att-007 门禁 3086：conv=会话页看板页签 / side=右侧栏；geometry 取自 probe-after.log）。 */
const PANEL_GEOM_AFTER = [
  { label: "conv-430", rows: [177, 207, 237, 267, 297], menu: { top: 145, height: 212, scrollHeight: 210, clientHeight: 210 }, boardRight: 423, menuRight: 423 },
  { label: "conv-324", rows: [203, 233, 263, 293, 323], menu: { top: 171, height: 212, scrollHeight: 210, clientHeight: 210 }, boardRight: 317, menuRight: 317 },
  { label: "side-444", rows: [139, 169, 199, 229, 259], menu: { top: 107, height: 212, scrollHeight: 210, clientHeight: 210 }, boardRight: 1585, menuRight: 1584.98 },
  { label: "side-324", rows: [139, 169, 199, 229, 259], menu: { top: 107, height: 212, scrollHeight: 210, clientHeight: 210 }, boardRight: 1585, menuRight: 1585 },
];
/**
 * 改前真机实测（att-006 dist / 3088：5 行同一 y、x 每次 +320、框内仅首行可见）。
 * height/scrollHeight/clientHeight 为真机实测值；**菜单 rect 的 top 未采（不影响判定：
 * `not-ascending` 先于 `clipped/overflow-bottom` 触发，故这里不填 top）。**
 */
const PANEL_GEOM_BEFORE = {
  conv430: { rows: [177, 177, 177, 177, 177], x: [102, 422, 742, 1062, 1382], menu: { height: 92, scrollHeight: 90, clientHeight: 90 } },
  side444: { rows: [139, 139, 139, 139, 139], x: [1263.98, 1583.98, 1903.98, 2223.98, 2543.98], menu: { height: 92, scrollHeight: 90, clientHeight: 90 } },
};

test("g-352 att-007（纯函数 + 真机几何固化）：容器纵向堆叠是唯一真源，行位置判据能抓住横向排布", () => {
  // ① 容器样式唯一真源：纵向 flex（子项块级化）+ nowrap 复位（nowrap 只作用于行内文字）
  const menu = headPanelMenuStyle(null);
  assert.equal(menu.display, "flex", "弹层容器必须是 flex 容器");
  assert.equal(menu.flexDirection, "column", "弹层容器必须纵向堆叠（横向排布的修复点）");
  assert.equal(menu.alignItems, "stretch", "行按钮撑满菜单宽度");
  assert.equal(menu.whiteSpace, "normal", "nowrap 不得作用于行与行的排布（本次缺陷根因复位）");
  assert.equal(menu.left, "auto");
  assert.equal(menu.right, 0);
  assert.equal(menu.minWidth, 240);
  assert.equal(menu.maxWidth, 320);
  assert.equal(menu.zIndex, 100000);
  assert.equal(menu.maxHeight, "70vh");
  assert.equal(menu.overflowY, "auto");
  assert.deepEqual(plain(headPanelMenuStyle({ right: -279, minWidth: 226 })), { ...plain(menu), right: -279, minWidth: 226 }, "锚定值透传（缺省回落 0 / 240）");
  assert.deepEqual(plain(headPanelMenuStyle({ right: NaN, minWidth: NaN })), plain(menu), "测量不可用 ⇒ 回落旧口径，不产生 NaN");
  // ② 行按钮：块级 flex（覆盖 rowBtnStyle 的 inline-flex）+ 本行 nowrap；不裁字（cw == sw 的样式前提）
  const row = headPanelRowStyle();
  assert.equal(row.display, "flex", "行按钮必须是块级 flex，不得再用 inline-flex 参与行内流");
  assert.equal(row.whiteSpace, "nowrap", "nowrap 只保留在行内文字上");
  assert.equal(row.width, "100%");
  assert.equal(row.minWidth, 0);
  assert.equal(row.maxWidth, "none");
  assert.equal(Object.prototype.hasOwnProperty.call(row, "overflow"), false, "行不得裁字（cw == sw）");
  assert.equal(Object.prototype.hasOwnProperty.call(row, "textOverflow"), false, "行不得用省略号吞字");

  // ③ 改后真机几何：位置判据全部成立（y 严格递增 / 末行在框内 / 右缘对齐）
  for (const g of PANEL_GEOM_AFTER) {
    const rows = g.rows.map((y) => ({ y, height: 26 }));
    const v = headPanelStackingOk(rows, g.menu);
    assert.equal(v.ok, true, `${g.label} 真机几何必须通过行位置判据（实得 ${v.code} ${v.detail}）`);
    assert.equal(Math.abs(g.menuRight - g.boardRight) <= 1.5, true, `${g.label}：菜单右缘必须贴着看板右缘`);
  }
  // ④ 改前真机几何：必须判 not-ascending —— 这就是 att-003/005 漏检、att-006 才发现的那条
  for (const [label, g] of Object.entries(PANEL_GEOM_BEFORE)) {
    const v = headPanelStackingOk(g.rows.map((y) => ({ y, height: 26 })), g.menu);
    assert.equal(v.ok, false, `${label}（改前）必须被判不通过`);
    assert.equal(v.code, "not-ascending", `${label}（改前）的失败原因必须是「y 未严格递增」`);
    // 横向排布的形态学：同一 y + x 每次 +320（菜单框只有 322 宽 ⇒ 只有首行可见）
    assert.equal(new Set(g.rows).size, 1, `${label}：5 行同一 y`);
    assert.deepEqual(g.x.map((x, i) => Math.round(x - g.x[0] - i * 320)), [0, 0, 0, 0, 0], `${label}：x 每次 +320`);
  }
  // ⑤ 模型级负向对照：喂 att-006 的容器/行样式 ⇒ 模型复现横向排布 ⇒ 判 not-ascending
  const legacyRowStyle = { display: "inline-flex", width: "100%", height: 26, margin: "4px 0 0", whiteSpace: "nowrap" };
  const legacy = modelPanelRows({ display: "block", flexDirection: "row", whiteSpace: "nowrap", maxWidth: 320 }, Array.from({ length: 5 }, () => legacyRowStyle), 322);
  assert.equal(new Set(legacy.rows.map((r) => r.y)).size, 1, "旧容器样式 ⇒ 模型给出「5 行同一 y」（横向排布）");
  assert.equal(headPanelStackingOk(legacy.rows, legacy.menu).code, "not-ascending", "旧容器样式必须判 not-ascending（改坏就红）");
  // ⑥ 修复后的容器样式喂同一模型 ⇒ 全行纵向、末行在框内
  const fixed = modelPanelRows(headPanelMenuStyle(null), Array.from({ length: 5 }, () => legacyRowStyle), 242);
  assert.deepEqual(fixed.rows.map((r) => r.y), [112, 142, 172, 202, 232], "修复后：各行 y 严格递增（行高 26 + 间距 4）");
  assert.equal(headPanelStackingOk(fixed.rows, fixed.menu).ok, true, "修复后的样式必须通过行位置判据");

  // ⑦ 判据边界：裁切 / 末行越框 / 几何不可测 / 空行 各自给出**语言中立**的稳定 code
  assert.equal(headPanelStackingOk([], { height: 100 }).code, "empty");
  assert.equal(headPanelStackingOk([{ y: NaN, height: 26 }], { height: 100 }).code, "unmeasured");
  assert.equal(headPanelStackingOk([{ y: 0, height: 26 }, { y: 30, height: 26 }], { top: 0, height: 200, scrollHeight: 210, clientHeight: 200 }).code, "clipped");
  assert.equal(headPanelStackingOk([{ y: 0, height: 26 }, { y: 180, height: 26 }], { top: 0, height: 100 }).code, "overflow-bottom");
  assert.equal(headPanelStackingOk([{ y: 0, height: 26 }, { y: 30, height: 26 }], { top: 0, height: 57 }).ok, true, "末行底部恰好贴框底 ⇒ 通过");
  assert.equal(headPanelStackingOk([{ y: 0, height: 26 }, { y: 30, height: 26 }], { top: 0, height: 55 }).ok, false, "差 1px 越框 ⇒ 不通过");
});

test("g-352 att-007（渲染级/两侧）：弹层容器纵向堆叠、行是块级子项、位置级判据全成立", async () => {
  const payload = () => ({ board: boardFixture(), backlogGoals: backlogGoalsFixture });
  const EXPECTED = ["refresh", "tagfilter", "memory", "help", "shared", "settings"];
  const sides: Array<{ label: string; host: string | undefined; sig?: any }> = [
    { label: "会话页看板页签", host: undefined },
    { label: "右侧栏", host: "sidebar" },
  ];
  for (const side of sides) {
    const h = createRenderHarness({ boardWidth: 250, payload: payload() });
    let r = await h.settle({ sessionId: "s1", host: side.host });
    const trigger = withClass(r.passElements(), "dg-head-overflow-trigger").pop();
    assert.ok(trigger, `${side.label}：窄档存在「⋯ 工具」触发按钮`);
    trigger.props.onClick({ stopPropagation() {} });
    r = await h.settle({ sessionId: "s1", host: side.host });
    const els = r.passElements();
    const menuEl = withClass(els, "dg-narrow-panel").pop();
    assert.ok(menuEl, `${side.label}：弹层容器带共用 class .dg-narrow-panel（两侧同一实现）`);
    // ① 容器：纵向 flex + nowrap 复位（行间排布不再受 nowrap 影响）
    assert.equal(menuEl.props.style.display, "flex", `${side.label}：容器 display:flex`);
    assert.equal(menuEl.props.style.flexDirection, "column", `${side.label}：容器 flexDirection:column（纵向堆叠）`);
    assert.equal(menuEl.props.style.alignItems, "stretch", `${side.label}：行撑满菜单宽度`);
    assert.equal(menuEl.props.style.whiteSpace, "normal", `${side.label}：容器 white-space:normal（nowrap 只作用于行内文字）`);
    assert.equal(menuEl.props.style.left, "auto");
    assert.equal(menuEl.props.style.right, 0, "假节点触发按钮与看板同矩形 ⇒ 偏移 0");
    assert.equal(menuEl.props.style.minWidth, 226, "菜单宽度按板宽收敛（250-24）");
    // ② 行数 = 期望项数（默认无标签筛选：刷新/标签筛选/记忆/使用说明/知识库/设置）
    const rows = withClass(els, "dg-narrow-panel-btn");
    assert.deepEqual(rows.map((x) => String(x.props.key).replace(/^ov-/, "")), EXPECTED, `${side.label}：弹层行数与项数一致`);
    // ③ 行是容器的**直接子项**（不是头部子项、也不与容器并列）—— 结构级，抓「搬到容器外」这类改动
    const menuKids = (menuEl.children ?? []).flat(Infinity).filter((c: any) => c && typeof c === "object" && c.type);
    for (const rowEl of rows) assert.ok(menuKids.includes(rowEl), `${side.label}：行按钮必须是弹层容器的直接子项`);
    // ④ 行是块级 flex（覆盖 rowBtnStyle 的 inline-flex）+ 本行 nowrap；不截断（cw == sw 的样式前提）
    for (const rowEl of rows) {
      const key = String(rowEl.props.key).replace(/^ov-/, "");
      assert.equal(rowEl.props.style.display, "flex", `${side.label}/${key}：行必须块级 flex（不得 inline-flex）`);
      assert.equal(rowEl.props.style.whiteSpace, "nowrap", `${side.label}/${key}：nowrap 只作用于行内文字`);
      assert.equal(rowEl.props.style.width, "100%", `${side.label}/${key}：行占满菜单宽度`);
      assert.equal(rowEl.props.style.minWidth, 0);
      assert.notEqual(rowEl.props.style.textOverflow, "ellipsis", `${side.label}/${key}：不得用省略号吞字（cw == sw）`);
      assert.notEqual(rowEl.props.style.overflow, "hidden", `${side.label}/${key}：不得裁掉文字`);
    }
    // ⑤ 位置级：用渲染出来的样式跑「行内流 vs 纵向 flex」模型 ⇒ y 严格递增、末行在框内
    const model = modelPanelRows(menuEl.props.style, rows.map((x) => x.props.style), menuEl.props.style.minWidth);
    const v = headPanelStackingOk(model.rows, model.menu);
    assert.equal(v.ok, true, `${side.label}：行位置判据必须全通过（实得 ${v.code} ${v.detail}）`);
    for (let i = 1; i < model.rows.length; i++) assert.ok(model.rows[i].y > model.rows[i - 1].y, `${side.label}：第 ${i + 1} 行 y 严格递增`);
    const last = model.rows[model.rows.length - 1];
    assert.ok(last.y + last.height - model.menu.top <= model.menu.height + 0.5, `${side.label}：末行底部落在菜单框内`);
    // ⑥ 已归档开关也随六项纵向排列（它在容器子树内、位于行之后）
    const archivedRow = treeOf(menuEl).filter((c: any) => c?.props?.key === "tb-archived");
    assert.equal(archivedRow.length, 1, `${side.label}：已归档开关在弹层容器内`);
    side.sig = plain({
      menu: menuEl.props.style,
      rows: rows.map((x) => ({ key: x.props.key, style: x.props.style })),
      archived: archivedRow[0].props.style,
    });
  }
  // ⑦ 两侧**完全一致**：容器/行/已归档样式签名逐字相等（同一实现，零 host 门控）
  assert.deepEqual(sides[0].sig, sides[1].sig, "会话页看板页签与右侧栏的弹层样式签名必须逐字相等");
  // ⑧ 唯一真源接线契约：容器与行样式只能来自 narrow-width.js 的两个纯函数；CSS 兜底同名规则存在
  const kanban = readClient("kanban");
  assert.match(kanban, /className: "dg-narrow-panel",\s*\n\s*style: \{ \.\.\.S\.inlineMenu, \.\.\.headPanelMenuStyle\(popoverAnchorState\) \}/, "容器样式必须来自 headPanelMenuStyle()");
  assert.match(kanban, /style: \{ \.\.\.S\.btn, \.\.\.rowBtnStyle\(\), \.\.\.headPanelRowStyle\(\) \}/, "行样式必须来自 rowBtnStyle() + headPanelRowStyle()");
  assert.doesNotMatch(kanban, /left: "auto", right: popoverAnchorState\?\.right \?\? 0,\s*\n\s*minWidth: popoverAnchorState\?\.minWidth \?\? 240, maxWidth: 320, zIndex: 100000/, "不得回退到旧的字面弹层样式");
  const css = readClient("constants");
  assert.match(css, /\.dg-narrow-panel \{ display: flex; flex-direction: column; align-items: stretch; white-space: normal; \}/, "HOVER_CSS 必须有同一份纵向堆叠兜底规则");
  assert.match(css, /\.dg-narrow-panel-btn \{ display: flex;/, "弹层行必须是块级 flex（不是 inline-flex）");
  assert.equal(readClient("kanban").includes("sidebarHost") || readClient("kanban").includes("props?.host"), false, "零 host 门控不得重新引入");
});

test("g-352 att-003 第2项（渲染级）：窄档隐藏 DEBUG（sessionId/ws）—— 两侧同口径", async () => {
  const payload = () => ({ board: boardFixture(), backlogGoals: backlogGoalsFixture });
  const narrow = createRenderHarness({ boardWidth: 250, payload: payload() });
  const nEls = (await narrow.settle({ sessionId: "s1", host: "sidebar" })).passElements();
  assert.equal(nEls.filter((e) => treeText(e).includes("DEBUG sessionId=")).length, 0, "窄档（<480px）不得渲染 DEBUG 调试信息");

  const wide = createRenderHarness({ boardWidth: 900, payload: payload() });
  const wEls = (await wide.settle({ sessionId: "s1", host: "sidebar" })).passElements();
  const debugEls = wEls.filter((e) => treeText(e).includes("DEBUG sessionId=") && treeText(e).includes("ws="));
  assert.ok(debugEls.length >= 1, "宽档必须保留 DEBUG（含 sessionId 与 ws）");

  // att-005：会话页看板页签与侧栏同口径 —— 窄档同样隐藏 DEBUG
  const conv = createRenderHarness({ boardWidth: 250, payload: payload() });
  const cEls = (await conv.settle({ sessionId: "s1" })).passElements();
  assert.equal(cEls.filter((e) => treeText(e).includes("DEBUG sessionId=")).length, 0, "会话内看板页签窄档同样隐藏 DEBUG（两侧一致）");
  const convWide = createRenderHarness({ boardWidth: 900, payload: payload() });
  const cwEls = (await convWide.settle({ sessionId: "s1" })).passElements();
  assert.ok(cwEls.some((e) => treeText(e).includes("DEBUG sessionId=")), "会话内看板页签宽档同样保留 DEBUG（两侧一致）");
});

test("g-352 att-003 第3项（渲染级）：窄档主管区=单行 statusline + 纯图标跳转按钮 + 无模型 id；宽档不变", async () => {
  // harness 只显式调用 KanbanView，嵌套函数组件默认只被「创建」不被执行 ⇒ 这里对
  // SupervisorBar / LiveStrip 做**真调用**（与 KanbanView 同一套迷你 React，不是源码正则）。
  const renderFn = (e: any) => e.type(e.props);
  const board = boardFixture({ supervisorSession: "sup-1", supervisorStatus: "正在收敛 g-352", supervisorStatusAt: 1 });
  const narrow = createRenderHarness({ boardWidth: 250, payload: { board } });
  const nEls = (await narrow.settle({ sessionId: "s1", host: "sidebar" })).passElements();
  const nBarEl = nEls.filter((e) => e.type?.name === "SupervisorBar").pop();
  assert.ok(nBarEl, "看板在设置了 supervisorSession 时渲染 SupervisorBar");
  const bar = renderFn(nBarEl);
  assert.equal(elClass(bar), "dg-supervisor dg-supervisor-narrow", "窄档主管栏带专属 class");
  assert.equal(bar.props.style.marginBottom, 8, "窄档主管栏样式仍是 S.supervisorBar 本体（未另造一套）");
  assert.equal(bar.children.length, 3, "窄档主管栏只有 3 项：主管标识 + 单行 statusline + 图标按钮");
  const jump = bar.children[2];
  assert.equal(treeText(jump), "↗", "「转到对话」缩成纯图标按钮");
  assert.ok(jump.props.title && jump.props["aria-label"], "纯图标按钮必须保留 title/aria-label 可读性");
  assert.equal(jump.props["aria-label"], jump.props.title);
  assert.equal(jump.props.style.width, jump.props.style.height, "图标按钮 1:1（第 9 项）");
  assert.equal(jump.props.style.height, ROW_BTN_METRICS.height);
  // 单行：LiveStrip 走 compact 形态（只渲染一行），且不再有模型两行竖排
  const stripWrap = bar.children[1];
  const liveEl = stripWrap.children[0];
  assert.equal(liveEl.type?.name, "LiveStrip");
  assert.equal(liveEl.props.compact, true, "窄档主管栏请求 LiveStrip 的单行形态");
  // LiveStrip 的 renderFn 会撞上「会话未接入」占位（假会话未注入）⇒ 单行形态要用带 liveSession 的实例真渲染
  const fakeSession = {
    getSnapshot: () => ({ running: true }),
    subscribe: () => () => {},
    projections: { faceOf: () => null },
  };
  assert.equal(liveEl.props.compact, true);
  const liveN = createRenderHarness({ boardWidth: 250, liveSession: fakeSession, payload: { board } });
  const lNEls = (await liveN.settle({ sessionId: "s1", host: "sidebar" })).passElements();
  const lBar = lNEls.filter((e) => e.type?.name === "SupervisorBar").pop();
  const lLiveEl = lBar.type(lBar.props).children[1].children[0];
  const live = renderFn(lLiveEl);
  assert.equal(live.children.length, 1, "窄档 LiveStrip 只渲染一行（单行 statusline）");
  const row = live.children[0];
  assert.equal(row.props.style.display, "flex");
  assert.equal(row.props.style.minWidth, 0, "单行内文字可收缩（不再互相重叠）");
  assert.equal(row.children.length, 2, "一行 = 状态 + 状态行文本");
  assert.ok(treeText(row).length > 0, "单行里仍有状态/statusline 文本");
  assert.equal(treeOf(bar).filter((e: any) => e.props?.style?.flexDirection === "column").length, 0, "窄档不得再有模型 id 竖排");

  // 宽档：同一 LiveStrip 仍是「状态行 + statusline 行」两行（未传 compact ⇒ 逐字不变）
  const liveW = createRenderHarness({ boardWidth: 900, liveSession: fakeSession, payload: { board } });
  const lWEls = (await liveW.settle({ sessionId: "s1", host: "sidebar" })).passElements();
  const wBarEl0 = lWEls.filter((e) => e.type?.name === "SupervisorBar").pop();
  const wLiveEl = wBarEl0.type(wBarEl0.props).children[1].children[0];
  assert.equal(wLiveEl.props.compact, undefined, "宽档不传 compact");
  assert.equal(renderFn(wLiveEl).children.length, 2, "宽档 LiveStrip 仍是两行");
  const wide = createRenderHarness({ boardWidth: 900, payload: { board } });
  const wEls = (await wide.settle({ sessionId: "s1", host: "sidebar" })).passElements();
  const wBarEl = wEls.filter((e) => e.type?.name === "SupervisorBar").pop();
  assert.ok(wBarEl);
  const wBar = renderFn(wBarEl);
  assert.equal(elClass(wBar), "dg-supervisor", "宽档不加窄档 class（逐字不变）");
  assert.equal(wBar.props.narrow, undefined, "宽档不传 narrow");
  assert.equal(wBar.children.length, 4, "宽档保持 4 项：标识 + LiveStrip + 模型位 + 文字按钮");
  assert.ok(treeText(wBar.children[3]).length > 1, "宽档仍是带文字的「↗ 主管对话」按钮");
});

test("g-352 att-003 第4项 / g-356（渲染级）：单泳道档不渲染版本头 ▲/▼ 折叠开关；≥480px 宽档仍保留", async () => {
  const payload = () => ({ board: boardFixture(), backlogGoals: backlogGoalsFixture });
  const h = createRenderHarness({ boardWidth: 250, payload: payload() });
  let r = await h.settle({ sessionId: "s1", host: "sidebar" });
  assert.equal(withClass(r.passElements(), "dg-lane-collapse").length, 0, "单泳道档（默认单版本）不得有折叠开关");
  // 选中 backlog / 独立目标：同样没有（backlogRow 纵向档本就不给折叠入口）
  r = await clickPickerOption(h, r, (e) => e.props?.key === "vp-backlog");
  assert.equal(withClass(r.passElements(), "dg-lane-collapse").length, 0, "backlog 唯一泳道不得有折叠开关");
  r = await clickPickerOption(h, r, (e) => e.props?.key === "vp-standalone");
  assert.equal(withClass(r.passElements(), "dg-lane-collapse").length, 0, "独立目标唯一泳道不得有折叠开关");

  // g-356：旧「400px 多泳道窄档」已并入单泳道档 ⇒ 采样档改为 520px（仍多泳道）
  const multi = createRenderHarness({ boardWidth: 520, payload: payload() });
  const mEls = (await multi.settle({ sessionId: "s1", host: "sidebar" })).passElements();
  assert.ok(withClass(mEls, "dg-lane-collapse").length > 0, "≥480px 多泳道档仍保留各泳道折叠开关");
});

test("g-352 att-003 第5项（渲染级）：选项带版本图标、触发器有 ▾、补「独立目标」且选中后为唯一泳道（真有卡片）", async () => {
  const h = createRenderHarness({ boardWidth: 250, payload: { board: boardFixture(), backlogGoals: backlogGoalsFixture } });
  let r = await h.settle({ sessionId: "s1", host: "sidebar" });
  const trigger = withClass(r.passElements(), "dg-version-picker-trigger").pop();
  assert.ok(trigger, "单泳道档存在查看版本选择器");
  assert.ok(treeText(trigger).endsWith(" ▾"), `触发器必须带下拉箭头（实得「${treeText(trigger)}」）`);
  assert.equal(trigger.props["aria-expanded"], "false");
  trigger.props.onClick({ stopPropagation() {} });
  r = await h.settle({ sessionId: "s1", host: "sidebar" });
  const opts = r.passElements().filter((e) => elClass(e) === "dg-schedule-version-item");
  const byKey = new Map(opts.map((e) => [e.props?.key ?? "(all)", e]));
  assert.ok(byKey.has("vp-standalone"), `必须补「独立目标」选项（实得 ${JSON.stringify([...byKey.keys()])}）`);
  assert.equal(treeText(byKey.get("vp-v1")!), "✓ 🏷️ V1", "选中项保留勾选但不得替代版本图标");
  assert.equal(treeText(byKey.get("vp-v2")!), "🏷️ V2", "未选中项用与看板一致的版本图标");
  assert.equal(treeText(byKey.get("(all)")!), "▸ 全部版本", "「全部版本」出口保留");
  assert.equal(treeText(byKey.get("vp-backlog")!), "📥 backlog");
  assert.equal(treeText(byKey.get("vp-standalone")!), "📌 独立目标");
  assert.ok(!byKey.has("vp-v0"), "已发布版本仍不作为视图备选");

  // 选中独立目标 → 唯一泳道且**真有卡片**（复用既有 lane 渲染路径）
  r = await clickOpenOption(h, r, (e) => e.props?.key === "vp-standalone");
  const els = r.passElements();
  assert.equal(withClass(els, "dg-version-label").length, 0, "不再渲染任何版本泳道");
  assert.equal(els.filter((e) => e.props?.key === "standalone-label").length, 1, "独立目标泳道已渲染");
  assert.equal(els.filter((e) => e.props?.key === "backlog-label").length, 0, "backlog 不渲染");
  assert.equal(cardEls(els).length, 1, "独立目标明细必须真的渲染出卡片（fixture 有 1 个独立目标）");
  assert.equal(gridTemplates(els)[0], "minmax(0, 1fr)", "独立目标唯一泳道同样是单列全宽");
  assert.equal(withClass(els, "dg-lane-collapse").length, 0);
});

test("g-352 att-003 第6项（渲染级）：单泳道档「确认」阶段块头有批量确认入口（图标+文字），复用同一弹窗；宽档列头入口不变", async () => {
  const board = boardFixture({
    versions: [
      { slug: "v1", name: "V1", status: "active", goals: [
        { id: "g-001", title: "版本目标", status: "draft", tags: [], criteria_count: 0, cards_count: 0 },
        { id: "g-002", title: "待确认", status: "review", tags: [], criteria_count: 0, cards_count: 0 },
      ], goals_count: 2, lazy: false, loaded: true },
      { slug: "v2", name: "V2", status: "active", goals: [], goals_count: 0, lazy: false, loaded: true },
      { slug: "v0", name: "V0", status: "released", goals: [], goals_count: 0, lazy: false, loaded: true },
    ],
  });
  const h = createRenderHarness({ boardWidth: 250, payload: { board, backlogGoals: backlogGoalsFixture } });
  let r = await h.settle({ sessionId: "s1", host: "sidebar" });
  let btns = withClass(r.passElements(), "dg-batch-accept-btn");
  assert.equal(btns.length, 1, "单泳道档恰好一个批量确认入口（横向列头在该档不渲染）");
  const btn = btns[0];
  assert.equal(btn.props.disabled, false, "有 1 个待确认目标 ⇒ 入口可用");
  assert.ok(treeText(btn).startsWith("✅ "), `入口必须是「图标 + 文字」（实得「${treeText(btn)}」）`);
  assert.match(treeText(btn), /\(1\)/, "数量提示与既有弹窗口径一致");
  assert.ok(btn.props.title && btn.props["aria-label"], "hover/可访问名称齐备");
  // 点击 → 打开**既有** BatchAcceptModal（逐个走单卡「接受」等价路径，不新造后端批量路径）
  btn.props.onClick({ stopPropagation() {} });
  r = await h.settle({ sessionId: "s1", host: "sidebar" });
  const els = r.passElements();
  assert.ok(els.some((e) => e.props?.key === "batch-accept-modal"), "点击后打开既有批量接受弹窗（二次确认）");
  assert.ok(els.some((e) => treeText(e).includes("批量接受")), "弹窗标题走既有 i18n 文案");

  // 无待确认目标 ⇒ 禁用 + 悬停说明（与既有 batchAcceptButtonState 口径一致）
  const h0 = createRenderHarness({ boardWidth: 250, payload: { board: boardFixture(), backlogGoals: backlogGoalsFixture } });
  const b0 = withClass((await h0.settle({ sessionId: "s1", host: "sidebar" })).passElements(), "dg-batch-accept-btn");
  assert.equal(b0.length, 1);
  assert.equal(b0[0].props.disabled, true, "0 个待确认 ⇒ 入口禁用");
  assert.ok(b0[0].props.title);

  // 宽档（多泳道）仍在「确认」列头渲染入口（同一工厂、同一 class、文案不变）
  const hw = createRenderHarness({ boardWidth: 900, payload: { board, backlogGoals: backlogGoalsFixture } });
  const bw = withClass((await hw.settle({ sessionId: "s1", host: "sidebar" })).passElements(), "dg-batch-accept-btn");
  assert.equal(bw.length, 1, "宽档确认列头入口唯一且不变");
  assert.doesNotMatch(treeText(bw[0]), /^✅ /, "宽档列头文案逐字不变（未加图标）");

  // 单一实现：两处调用点共用同一工厂（源码契约）
  const kanban = readClient("kanban");
  assert.match(kanban, /const renderBatchAcceptButton = \(iconized\) => \{/, "工厂只有一处定义");
  assert.equal([...kanban.matchAll(/renderBatchAcceptButton\(/g)].length, 2, "恰好 2 处调用（宽档确认列头 / 单泳道确认阶段块头）");
  assert.equal([...kanban.matchAll(/batchAcceptButtonState\(reviewGoals\.length\)/g)].length, 1, "状态派生只在工厂里一份");
  assert.match(kanban, /s\.key === "confirm" \? renderBatchAcceptButton\(true\) : null/, "单泳道档确认阶段块头挂入口");
});

test("g-352 att-006 B2（渲染级）：角落改单行 [🏷️] [创建版本]（同 y 行、等高 26、图标 26×26 方形、可访问名称、两侧一致）", async () => {
  const payload = () => ({ board: boardFixture(), backlogGoals: backlogGoalsFixture });
  const h = createRenderHarness({ boardWidth: 900, payload: payload() });
  const els = (await h.settle({ sessionId: "s1", host: "sidebar" })).passElements();
  // ① 原位置 = 网格左上角单元格（g-174/g-223 的落点），仍是**单一** gridCornerEl
  const corner = els.filter((e) => e.props?.key === "grid-corner").pop();
  assert.ok(corner, "网格左上角单元格在");
  assert.equal(elClass(corner), "dg-grid-corner", "单元格带稳定 class（真机核验可选中）");
  assert.equal(els.filter((e) => e.props?.key === "grid-corner").length, 1, "角落仍是单一 gridCornerEl（无重复单元格）");
  const inCorner = treeOf(corner);
  const vm = inCorner.filter((e) => elClass(e).includes("dg-version-manage-btn")).pop();
  assert.ok(vm, "版本管理按钮在网格左上角（仍不并入搜索行）");
  const cv = inCorner.filter((e) => isButtonEl(e) && treeText(e) === "创建版本").pop();
  assert.ok(cv, "创建版本按钮同样在网格左上角");

  // ② att-006 核心：两按钮**同一行**（同一父 flex 行 = 同一 y 坐标）
  assert.equal(corner.props.style.flexDirection, "row", "角落必须是**横向** flex 容器（两颗按钮同一行、同一 y）");
  assert.equal(corner.props.style.flexWrap, "nowrap", "不得换行（换行就等于回到两行、占额外高度）");
  assert.equal(corner.props.style.alignItems, "center", "同一行内垂直居中对齐（两按钮 y 相同）");
  assert.equal(corner.props.style.justifyContent, "flex-start", "靠左对齐");
  const cornerKids = (corner.children || []).flat(Infinity) as any[];
  assert.equal(cornerKids.length, 2, `角落恰好两颗按钮（实得 ${cornerKids.length}）`);
  assert.equal(cornerKids[0], vm, "版本管理图标按钮是同一 flex 行的第 1 个子项");
  assert.equal(cornerKids[1], cv, "创建版本按钮是同一 flex 行的第 2 个子项");
  // 行高 = 单行 max(子项高) = 26（改前纵向堆叠 = 26 + gap 4 + 26 = 56 ⇒ 本次不增反降）
  const rowHeightNow = Math.max(vm.props.style.height, cv.props.style.height);
  const rowHeightBefore = ROW_BTN_METRICS.height * 2 + (corner.props.style.gap ?? 0);
  assert.equal(rowHeightNow, ROW_BTN_METRICS.height, "角落行高 = 单行 26px");
  assert.ok(rowHeightNow < rowHeightBefore, `角落行高不得增加（改前 ${rowHeightBefore}px 纵向两行 → 改后 ${rowHeightNow}px 单行）`);

  // ③ 等高 26px + 图标按钮 26×26 方形（rowBtnStyle 唯一真源）
  assert.equal(vm.props.style.height, ROW_BTN_METRICS.height, "版本管理按钮高 26px");
  assert.equal(cv.props.style.height, ROW_BTN_METRICS.height, "创建版本按钮高 26px（两按钮等高）");
  assert.equal(vm.props.style.width, ROW_BTN_METRICS.height, "图标按钮为 26×26 方形（宽 = 高）");
  assert.equal(vm.props.style.minWidth, ROW_BTN_METRICS.height, "图标按钮宽度锁死，不得被 flex 压扁成非方形");
  assert.equal(vm.props.style.padding, "0", "图标按钮无内边距（rowBtnStyle({iconOnly:true}) 口径）");
  assert.equal(vm.props.style.display, "inline-flex");
  assert.equal(vm.props.style.boxSizing, "border-box");
  const iconRef = rowBtnStyle({ iconOnly: true });
  assert.equal(vm.props.style.width, iconRef.width, "方形宽来自 rowBtnStyle({iconOnly:true}) 同一真源（非就地写死）");
  assert.equal(vm.props.style.height, iconRef.height, "方形高来自 rowBtnStyle({iconOnly:true}) 同一真源");
  assert.equal(vm.props.style.minWidth, iconRef.minWidth, "minWidth 同源（不可压扁）");
  assert.equal(cv.props.style.padding, ROW_BTN_METRICS.padding, "创建版本按钮走 rowBtnStyle() 文字口径");
  // 不溢出：创建版本按钮可收缩 + 省略号兜底；角落单元格裁切
  assert.equal(corner.props.style.overflow, "hidden", "单元格不溢出到相邻阶段列头");
  assert.equal(corner.props.style.minWidth, 0);
  // 130px 列宽在 en 下需要 26+4+93=123px ⇒ 水平内边距收到 2px（垂直仍 4px，行高不变）才不裁字
  assert.equal(corner.props.style.padding, "4px 2px", "角落水平内边距收到 2px（en 标签零截断），垂直仍 4px");
  assert.equal(corner.props.style.gap, 4, "图标与文字按钮间距 4px");
  assert.equal(cv.props.style.maxWidth, "100%");
  assert.equal(cv.props.style.minWidth, 0);
  assert.equal(cv.props.style.overflow, "hidden");
  assert.equal(cv.props.style.textOverflow, "ellipsis");

  // ④ att-006：「版本管理」去掉**可见文字**、只留图标，但**保留可访问名称**（title + aria-label）
  assert.equal(treeText(vm), "🏷️", "按钮可见内容只有图标（可见文字已删除）");
  assert.doesNotMatch(treeText(vm), /[\u3400-\u9fff]/, "图标按钮内不得残留中文可见文字");
  assert.ok(vm.props.title, "title 必须存在（hover 提示）");
  assert.ok(vm.props["aria-label"], "aria-label 必须存在（可访问名称）");
  assert.equal(vm.props.title, vm.props["aria-label"], "title 与 aria-label 同源同文（均为版本管理抽屉文案）");
  assert.match(vm.props.title, /版本管理/, `可访问名称必须指向版本管理（实得「${vm.props.title}」）——不得退回无名称裸图标`);
  assert.equal(typeof vm.props.onClick, "function", "点击行为不变");
  // 既有 i18n 文案 zh/en 对称（不新增词条，直接复用 versionDrawer.title）
  const i18nSrc = readClient("i18n");
  const zhKey = i18nSrc.match(/'versionDrawer\.title':\s*'([^']*)'/);
  const enKey = i18nSrc.match(/'versionDrawer\.title':\s*'([^']*)'/g) ?? [];
  assert.equal(enKey.length, 2, "versionDrawer.title 在 zh/en 各出现一次（复用既有词条，零新增键）");
  assert.match(zhKey![1], /版本管理/, "zh 可访问名称含「版本管理」");
  assert.match(enKey[1], /Version Management/, "en 可访问名称含 Version Management（zh/en 对称）");
  assert.doesNotMatch(enKey[1], /[\u3400-\u9fff]/, "en 文案零 CJK");
  // ③ 头部不再有 att-003 的同行容器；搜索框是头部的直接子节点（B-1：与标题同一行、不新增行）
  assert.equal(els.filter((e) => e.props?.key === "head-search-row").length, 0, "不再有 head-search-row 包装层");
  const head = els.filter((e) => elClass(e) === "dg-head").pop();
  assert.ok(head, "头部带共用 .dg-head");
  assert.ok((head.children || []).flat(Infinity).some((c: any) => elClass(c) === "dg-search-bar"), "搜索框是头部的直接子节点（与标题同一行）");
  const headKids = (head.children || []).flat(Infinity).filter((c: any) => c?.type);
  assert.equal(headKids[headKids.length - 1]?.props?.className, "dg-search-bar", "搜索框是头部最后一个子节点（原设计：marginLeft:auto 推到同一行右端）");
  const cBar = headKids[headKids.length - 1];
  assert.equal(cBar.props.style.marginLeft, "auto", "搜索框仍是 marginLeft:auto（同一行、不新增行）");
  assert.equal(head.props.style.flexDirection, undefined, "头部不得改成纵向容器（那会新增行高）");
  assert.ok(gridTemplates(els)[0]!.startsWith("130px"), "共享列模板不变");
  // ④ 点击仍打开版本管理抽屉（行为不变、无新实现）
  vm.props.onClick({ stopPropagation() {} });
  const els2 = (await h.settle({ sessionId: "s1", host: "sidebar" })).passElements();
  assert.ok(els2.some((e) => e.props?.key === "dg-version-drawer"), "点击版本管理按钮 → 打开版本管理抽屉");
  const drawer = els2.filter((e) => e.props?.key === "dg-version-drawer").pop();
  assert.equal(typeof drawer.props.onClose, "function", "抽屉 props 齐备（既有版本管理抽屉）");
  assert.ok(Array.isArray(drawer.props.versions), "抽屉仍吃既有 versions 数据源（宽度由既有 S.modal 约束，不溢出）");

  // ⑤ 两侧完全一致：会话内看板页签的角落与侧栏逐字相同（att-005 判据 5① / att-006 两侧同一实现）
  const hc = createRenderHarness({ boardWidth: 900, payload: payload() });
  const cEls = (await hc.settle({ sessionId: "s1" })).passElements();
  const cCorner = cEls.filter((e) => e.props?.key === "grid-corner").pop();
  assert.ok(cCorner, "会话内看板页签同样在原位置渲染角落（两侧一致）");
  assert.deepEqual(plain(cCorner), plain(corner), "两侧角落元素逐字一致");
  const cvm = cEls.filter((e) => elClass(e).includes("dg-version-manage-btn")).pop();
  assert.equal(treeText(cvm), "🏷️", "会话内看板页签同口径（去文字只留图标）");
  assert.equal(cvm.props.title, vm.props.title, "两侧可访问名称逐字一致");
  // 零 host 门控（g330 契约）：角落渲染路径不得再出现 host 分叉
  assert.doesNotMatch(readClient("kanban"), /sidebarHost|props\?\.host/, "角落/头部渲染路径不得重新引入 host 门控");
});

test("g-352 att-003 第8项（渲染级）：版本选择下拉在版本行标题里、[+] 左侧；「全部版本」出口仍可达", async () => {
  const payload = () => ({ board: boardFixture(), backlogGoals: backlogGoalsFixture });
  const h = createRenderHarness({ boardWidth: 250, payload: payload() });
  let r = await h.settle({ sessionId: "s1", host: "sidebar" });
  const label = r.passElements().filter((e) => e.props?.key === "v-v1-label").pop();
  assert.ok(label, "存在版本行标题");
  const inside = treeOf(label);
  const picker = inside.filter((e) => elClass(e).includes("dg-version-picker-trigger")).pop();
  assert.ok(picker, "选择器在版本行标题里");
  const plus = inside.filter((e) => isButtonEl(e) && treeText(e) === "＋").pop();
  assert.ok(plus, "版本行标题里有创建 goal 的 [ + ]");
  assert.ok(inside.indexOf(picker) < inside.indexOf(plus), "选择器必须位于 [ + ] 左侧");
  assert.equal(plus.props.style.position, "absolute", "创建 goal 的 [ + ] 仍在标题右侧绝对定位（原样式口径）");
  assert.equal(plus.props.style.height, picker.props.style.height, "同行的 [ + ] 与选择器等高（第 9 项）");
  assert.equal(plus.props.style.width, plus.props.style.height, "[ + ] 是 1:1 方形图标按钮");
  // 头部不再重复挂一份（单泳道档只有这一处）
  assert.equal(withClass(r.passElements(), "dg-version-picker-trigger").length, 1, "单泳道档只有一份选择器（不会 N 份重复下拉）");
  // backlog / 独立目标唯一泳道时同样挂在这一行（出口处处可达）
  r = await clickPickerOption(h, r, (e) => e.props?.key === "vp-backlog");
  const bl = r.passElements().filter((e) => e.props?.key === "backlog-label").pop();
  assert.ok(bl, "backlog 唯一泳道已渲染");
  assert.ok(treeOf(bl).some((e) => elClass(e).includes("dg-version-picker-trigger")), "backlog 泳道标题里也有选择器");
  // 「全部版本」出口仍可达：从版本行选择器切回多泳道横向档
  r = await clickPickerOption(h, r, (e) => elClass(e) === "dg-schedule-version-item" && e.props?.key == null);
  const tpl = gridTemplates(r.passElements())[0];
  assert.ok(tpl && tpl.startsWith("130px"), `「全部版本」出口必须可达（实得 ${tpl}）`);
});

test("g-352 att-003 第9项（渲染级）：同一行按钮等高同风格（头部/工具条/泳道行/主管栏）", async () => {
  const h = createRenderHarness({ boardWidth: 900, payload: { board: boardFixture({ supervisorSession: "sup-1" }), backlogGoals: backlogGoalsFixture } });
  const els = (await h.settle({ sessionId: "s1", host: "sidebar" })).passElements();
  const head = els.filter((e) => elClass(e) === "dg-head").pop();
  assert.ok(head, "头部带共用的 .dg-head（两侧同一实现）");
  const btns = treeOf(head).filter((e) => isButtonEl(e) && elClass(e).includes("dg-btn"));
  assert.equal(btns.length, 6, `头部恰好 6 颗按钮（实得 ${btns.length}：刷新/标签筛选/记忆/Graph 设计/知识库/⚙；已归档是 label、清除筛选仅在筛选激活时出现）`);
  assert.deepEqual([...new Set(btns.map((b) => b.props.style.height))], [ROW_BTN_METRICS.height], "同一行/同区按钮必须等高");
  for (const b of btns) {
    if (b.props.style.width === ROW_BTN_METRICS.height) {
      assert.equal(b.props.style.minWidth, ROW_BTN_METRICS.height, "图标按钮必须 1:1 且不可压扁");
    } else {
      assert.equal(b.props.style.padding, ROW_BTN_METRICS.padding, "文字按钮同级内边距");
    }
  }
  // att-006：角落两颗按钮**同一行、等高 26px**；版本管理已去文字 ⇒ 走 rowBtnStyle({iconOnly:true}) 方形口径
  const corner = els.filter((e) => e.props?.key === "grid-corner").pop();
  const cornerBtns = treeOf(corner).filter(isButtonEl);
  const vm = cornerBtns.find((b) => elClass(b).includes("dg-version-manage-btn"));
  const cv = cornerBtns.find((b) => treeText(b) === "创建版本");
  assert.ok(vm && cv, "两颗按钮都在网格左上角（原位置）");
  assert.equal(corner.props.style.flexDirection, "row", "两颗按钮同一行（行高 = 单行 26px，不再占两行）");
  assert.equal(vm!.props.style.height, cv!.props.style.height, "两按钮等高 26px（rowBtnStyle 唯一真源）");
  assert.equal(vm!.props.style.width, vm!.props.style.height, "图标按钮 26×26 方形");
  assert.equal(vm!.props.style.fontSize, cv!.props.style.fontSize, "同行同字号");
  assert.equal(vm!.props.style.lineHeight, cv!.props.style.lineHeight, "同行同行高");
  assert.equal(vm!.props.style.boxSizing, cv!.props.style.boxSizing, "同行同盒模型");
  assert.equal(cv!.props.style.padding, ROW_BTN_METRICS.padding, "创建版本按钮走文字口径内边距");
  assert.equal(vm!.props.style.padding, "0", "图标按钮走 iconOnly 口径内边距");
  // 齿轮图标按钮与同行文字按钮等高
  const gear = btns.filter((b) => treeText(b) === "⚙");
  assert.equal(gear.length, 1);
  assert.equal(gear[0].props.style.height, ROW_BTN_METRICS.height);
  assert.equal(gear[0].props.style.width, ROW_BTN_METRICS.height);

  // 窄档：折叠触发按钮与被收进的下拉项同口径（第 9 项第 4 点）
  const hn = createRenderHarness({ boardWidth: 250, payload: { board: boardFixture({ supervisorSession: "sup-1" }), backlogGoals: backlogGoalsFixture } });
  let nEls = (await hn.settle({ sessionId: "s1", host: "sidebar" })).passElements();
  const trigger = withClass(nEls, "dg-head-overflow-trigger").pop();
  assert.equal(trigger.props.style.height, ROW_BTN_METRICS.height);
  trigger.props.onClick({ stopPropagation() {} });
  nEls = (await hn.settle({ sessionId: "s1", host: "sidebar" })).passElements();
  for (const row of withClass(nEls, "dg-narrow-panel-btn")) {
    assert.equal(row.props.style.height, ROW_BTN_METRICS.height, "下拉项与触发按钮等高");
  }
  // 单泳道档：版本行选择器与 [ + ] 同行等高（同为 26px）
  const hs = createRenderHarness({ boardWidth: 250, payload: { board: boardFixture(), backlogGoals: backlogGoalsFixture } });
  const sEls = (await hs.settle({ sessionId: "s1", host: "sidebar" })).passElements();
  const sLabel = sEls.filter((e) => e.props?.key === "v-v1-label").pop();
  const sInside = treeOf(sLabel);
  const sPicker = sInside.filter((e) => elClass(e).includes("dg-version-picker-trigger")).pop();
  const sPlus = sInside.filter((e) => isButtonEl(e) && treeText(e) === "＋").pop();
  assert.equal(sPicker.props.style.height, ROW_BTN_METRICS.height);
  assert.equal(sPlus.props.style.height, ROW_BTN_METRICS.height);

  // 主管栏窄档图标按钮同样与同行按钮等高（SupervisorBar 需真调用，见第 3 项）
  const supBoard = boardFixture({ supervisorSession: "sup-1" });
  const hSup = createRenderHarness({ boardWidth: 250, payload: { board: supBoard } });
  const supEls = (await hSup.settle({ sessionId: "s1", host: "sidebar" })).passElements();
  const supBarEl = supEls.filter((e) => e.type?.name === "SupervisorBar").pop();
  const supBar = supBarEl.type(supBarEl.props);
  const supBtn = treeOf(supBar).filter((e: any) => elClass(e).includes("dg-supervisor-jump-icon")).pop();
  assert.equal(supBtn.props.style.height, ROW_BTN_METRICS.height);
  assert.equal(supBtn.props.style.width, ROW_BTN_METRICS.height);
});

// ============================================================================
// g-352 att-004（B1）：DEBUG 块必须留在 .dg-head 内部
//   att-003 的判别力缺口：只断言 `debug:true/false`（元素在不在）——抓不住「块被搬到头部之外」。
//   这里补两级断言：① 父子/次序（结构级）；② 整棵 conversation.view 元素签名（签名级）。
//   签名基线取自 att-002 的 commit 83bb041（构建产物），冻结在 fixtures/g352-conv-signature.txt。
// ============================================================================

/** 子 → 父 索引（把 h() 元素树展开；children 可能是嵌套数组）。 */
function parentIndexOf(els: any[]): Map<any, any> {
  const m = new Map<any, any>();
  const walk = (node: any, parent: any): void => {
    if (node == null || typeof node !== "object") return;
    if (Array.isArray(node)) { for (const n of node) walk(n, parent); return; }
    if (!node.type) return;
    m.set(node, parent);
    walk(node.children, node);
  };
  for (const el of els) if (!m.has(el)) m.set(el, null);
  for (const el of els) walk(el.children, el);
  return m;
}

/**
 * 元素**结构签名**（一行一个元素，文档序 DFS）：tag / key / className / 样式键值 / 关键 prop 存在性。
 * 刻意**不含文案与时间戳**（插件版本号、generated_at 倒计时、i18n 文案）⇒ 可跨版本冻结；
 * 只在 DOM 结构或样式真的变化时变红 —— att-003 的「DEBUG 被搬出 .dg-head」正是这一类变化。
 * 只看**根节点可达**的元素（未挂载的孤立元素不是 DOM）。
 */
function elementSignature(root: any): string[] {
  const out: string[] = [];
  const styleOf = (e: any) => {
    const st = e?.props?.style;
    if (!st || typeof st !== "object") return "-";
    return Object.keys(st).sort().map((k) => `${k}=${String(st[k])}`).join(";");
  };
  const flagsOf = (e: any) =>
    ["title", "aria-label", "aria-expanded", "placeholder", "href"].filter((k) => typeof e?.props?.[k] === "string").join(",") || "-";
  const walk = (node: any, depth: number): void => {
    if (node == null || typeof node !== "object") return;
    if (Array.isArray(node)) { for (const n of node) walk(n, depth); return; }
    if (!node.type) return;
    const tag = typeof node.type === "string" ? node.type : (node.type?.name || "Component");
    const cls = typeof node.props?.className === "string" ? node.props.className : "-";
    const key = node.props?.key == null ? "-" : String(node.props.key);
    out.push(`${"  ".repeat(depth)}${tag} key=${key} class=${cls} style=${styleOf(node)} flags=${flagsOf(node)}`);
    walk(node.children, depth + 1);
  };
  walk(root, 0);
  return out;
}

const CONV_SIGNATURE_FIXTURE = join(import.meta.dirname, "fixtures/g352-conv-signature.txt");

test("g-352 att-005 B1（结构级/两侧一致）：DEBUG 是 .dg-head 的直接子节点，次序 已归档 → DEBUG → 搜索框", async () => {
  const payload = () => ({ board: boardFixture(), backlogGoals: backlogGoalsFixture });
  const cases: Array<[string, any, number]> = [
    ["会话内看板页签（宽档）", { sessionId: "s1" }, 900],
    ["右侧栏（宽档）", { sessionId: "s1", host: "sidebar" }, 900],
  ];
  for (const [label, props, width] of cases) {
    const h = createRenderHarness({ boardWidth: width, payload: payload() });
    const els = (await h.settle(props)).passElements();
    const parents = parentIndexOf(els);
    const strong = els.filter((e) => e.type === "strong" && treeText(e) === "dsh-graph").pop();
    assert.ok(strong, `${label}：看板标题存在`);
    const head = parents.get(strong);
    assert.ok(head, `${label}：标题在头部容器内`);
    assert.equal(elClass(head), "dg-head", `${label}：头部是共用的 .dg-head`);
    assert.ok(treeOf(head).some((e) => elClass(e) === "dg-search-bar"), `${label}：搜索框在这个头部容器里`);
    const debug = els.filter((e) => typeof e.props?.title === "string" && e.props.title.startsWith("DEBUG sessionId=")).pop();
    assert.ok(debug, `${label}：DEBUG 块已渲染`);
    assert.equal(parents.get(debug), head, `${label}：DEBUG 必须是 .dg-head 的直接子节点（att-003 缺陷：成了看板根容器的兄弟）`);
    assert.notEqual(parents.get(head), null, `${label}：头部本身不是最外层根容器（DEBUG 才有「头部内部」可言）`);
    // 次序：已归档 → DEBUG → 搜索框（两侧同一份实现 ⇒ 两侧同一次序）
    const kids = (head.children ?? []).flat(Infinity).filter((c: any) => c && typeof c === "object" && c.type);
    const iArch = kids.findIndex((c: any) => c.props?.key === "tb-archived");
    const iDebug = kids.indexOf(debug);
    const iSearch = kids.findIndex((c: any) => elClass(c) === "dg-search-bar");
    assert.ok(iArch >= 0, `${label}：已归档开关在头部`);
    assert.ok(iSearch >= 0, `${label}：搜索框在头部`);
    assert.ok(iDebug > iArch, `${label}：DEBUG 在「已归档」之后（实得 ${iDebug} vs ${iArch}）`);
    assert.ok(iDebug < iSearch, `${label}：DEBUG 在「搜索框」之前（实得 ${iDebug} vs ${iSearch}）`);
  }
});

// ============================================================================
// g-352 att-005：冻结签名 fixture（重新生成 + 来源 commit/内容 hash 头 + 断言）
//   新口径：① 会话内看板页签 == 侧栏（同一组件/同一逻辑，逐字签名相等，见上方判据 5①）
//          ② 对话本体零新增差异（见上方判据 5②）
//   冻结的会话内签名仍然逐字断言 —— 它的作用是「头部/泳道结构被无意改动就变红」。
// ============================================================================

/** fixture 头：来源 commit + 源码 hash（决定头部渲染的 4 个源模块）+ 正文内容 hash。 */
const SIG_HEADER_PREFIX = "# ";
const SIG_SOURCE_FILES = ["kanban", "constants", "narrow-width", "helpers"];

/** 仓库根（core/tests → ../..）——供 git 溯源断言与签名 dump 工具使用。 */
const repoRoot = () => join(import.meta.dirname, "../..");

function sourceFingerprint(): string {
  const hash = createHash("sha256");
  for (const name of SIG_SOURCE_FILES) hash.update(name + "\n" + readClient(name) + "\n");
  return hash.digest("hex");
}

function parseSignatureFixture(raw: string): { meta: Map<string, string>; body: string[] } {
  const meta = new Map<string, string>();
  const body: string[] = [];
  for (const line of raw.split("\n")) {
    if (line === "") continue;
    if (line.startsWith(SIG_HEADER_PREFIX)) {
      const i = line.indexOf(":", SIG_HEADER_PREFIX.length);
      if (i > 0) meta.set(line.slice(SIG_HEADER_PREFIX.length, i).trim(), line.slice(i + 1).trim());
      continue;
    }
    body.push(line);
  }
  return { meta, body };
}

const bodyHash = (body: string[]) => createHash("sha256").update(body.join("\n") + "\n").digest("hex");

/**
 * fixture 首行 note（Lane B 复核 P3）：dump 工具**不写死任何一次重冻的历史事实** ——
 * 若冻结基线已有 note 行则**原样保留**（重冻只更新 provenance，绝不覆盖上一次留下的说明），
 * 否则写一条不含历史事实的通用说明。note 行以 `# ` 开头 ⇒ 由 `parseSignatureFixture` 当作头部
 * 丢弃，**不参与** `content-sha256` 与 `source-sha256` 的计算（改本行不动两个 hash）。
 */
const SIG_NOTE_PREFIX = "# g352-conv-signature —— ";
const SIG_NOTE_FALLBACK = `${SIG_NOTE_PREFIX}会话内看板页签元素签名冻结基线（正文逐字冻结；改动头部/泳道结构后按维护者工具重冻，provenance 与 source-sha256 随重冻更新）`;

/** 保留基线既有 note；基线不存在/无 note 行时用通用说明（fail-open 到通用文案，绝不覆写历史）。 */
function resolveSignatureNoteLine(): string {
  if (!existsSync(CONV_SIGNATURE_FIXTURE)) return SIG_NOTE_FALLBACK;
  const first = readFileSync(CONV_SIGNATURE_FIXTURE, "utf8").split("\n", 1)[0];
  return first.startsWith(SIG_NOTE_PREFIX) ? first : SIG_NOTE_FALLBACK;
}

test("g-352 att-005：会话内看板页签签名 == 冻结 fixture，且 fixture 的来源 commit/内容 hash 头自校验", async () => {
  // 维护者工具（改动头部/泳道结构后重新冻结）：
  //   G352_SIG_DUMP=1 G352_SIG_ACK=1 node --test --test-name-pattern="会话内看板页签签名" core/tests/g352-narrow-width.test.ts
  // 只导出做 diff（不覆盖冻结基线）：G352_SIG_DUMP=<其他路径>（无需 ack）
  const SIG_BOARD_WIDTH = 250;
  const h = createRenderHarness({ boardWidth: SIG_BOARD_WIDTH, payload: { board: boardFixture(), backlogGoals: backlogGoalsFixture } });
  const r = await h.settle({ sessionId: "s1" });
  const actual = elementSignature(r.root());
  if (process.env.G352_SIG_DUMP) {
    const target = process.env.G352_SIG_DUMP === "1" ? CONV_SIGNATURE_FIXTURE : process.env.G352_SIG_DUMP;
    if (target === CONV_SIGNATURE_FIXTURE && process.env.G352_SIG_ACK !== "1") {
      assert.fail("拒绝覆盖冻结基线：需 G352_SIG_ACK=1 显式确认（或 G352_SIG_DUMP=<其他路径> 只导出做 diff）");
    }
    const head = [
      resolveSignatureNoteLine(),
      `# source-commit: ${execFileSync("git", ["rev-parse", "HEAD"], { cwd: repoRoot(), encoding: "utf8" }).trim()}`,
      `# source-sha256: ${sourceFingerprint()}`,
      `# source-files: ${SIG_SOURCE_FILES.join(",")}   # 源 hash 覆盖的模块（决定头部/泳道渲染）`,
      `# content-sha256: ${bodyHash(actual)}`,
      `# board-width: ${SIG_BOARD_WIDTH}`,
      "",
    ].join("\n");
    writeFileSync(target, head + actual.join("\n") + "\n");
    return;
  }
  const raw = readFileSync(CONV_SIGNATURE_FIXTURE, "utf8");
  const { meta, body } = parseSignatureFixture(raw);
  // ① 来源 commit 头必须是本仓库真实存在的提交，且是 HEAD 的祖先（可追溯来源，不接受手写字符串）
  const sourceCommit = meta.get("source-commit");
  assert.ok(sourceCommit && /^[0-9a-f]{7,40}$/.test(sourceCommit), `fixture 必须带来源 commit 头（实得 ${sourceCommit}）`);
  execFileSync("git", ["cat-file", "-e", `${sourceCommit}^{commit}`], { cwd: repoRoot(), stdio: "ignore" });
  execFileSync("git", ["merge-base", "--is-ancestor", sourceCommit, "HEAD"], { cwd: repoRoot(), stdio: "ignore" });
  // ② 内容 hash 头必须与正文一致（手改正文而不更新头 ⇒ 立即变红）
  assert.equal(bodyHash(body), meta.get("content-sha256"), "fixture 内容 hash 与正文不一致（被手改过？）");
  // ③ 源码 hash 头必须与当前「决定头部渲染的源模块」一致 ⇒ fixture 与源码同步，改坏必红
  assert.equal(sourceFingerprint(), meta.get("source-sha256"), "fixture 与源码不同步：确认改动后按维护者工具重新冻结");
  // ③b g-506 返工 B8：来源 commit 必须真的包含与 source-sha256 一致的这批源文件。
  //    只校验 commit 存在/是祖先不够 —— 否则会把「基线 commit + 候选源码 hash」混拼进 fixture。
  const committed = createHash("sha256");
  for (const name of SIG_SOURCE_FILES) {
    const text = execFileSync("git", ["show", `${sourceCommit}:dsh-graph-host/lib/client/${name}.js`], { cwd: repoRoot(), encoding: "utf8" });
    committed.update(name + "\n" + text + "\n");
  }
  assert.equal(committed.digest("hex"), meta.get("source-sha256"), "source-commit 里这批源文件的 hash 必须等于 source-sha256（禁止混拼基线/hash）");
  // ④ 会话内看板页签的实渲染签名 == 冻结正文（逐字）
  assert.equal(Number(meta.get("board-width")), SIG_BOARD_WIDTH, "fixture 记录了冻结时的板宽，须与本测试一致");
  assert.deepEqual(actual, body, "会话内看板页签元素签名必须与冻结值逐字一致（差异 0 行）");
});

test("g-352 att-005：签名 fixture 维护者工具需显式 ack，绝不无条件覆盖冻结基线", () => {
  const src = readFileSync(import.meta.filename, "utf8");
  // 覆盖冻结基线前必须校验来源 hash 或要求第二个显式 ack 变量（G352_SIG_ACK=1）
  assert.match(src, /G352_SIG_ACK/, "必须存在第二个显式 ack 变量");
  assert.match(src, /if \(target === CONV_SIGNATURE_FIXTURE && process\.env\.G352_SIG_ACK !== "1"\)/, "覆盖冻结基线必须要求 ack");
  assert.match(src, /assert\.fail\(/, "未 ack 时必须显式失败，而不是静默写入");
  // dump 到别处（做 diff）不需要 ack，但绝不覆盖冻结基线
  assert.match(src, /G352_SIG_DUMP/);
  // P3：note 行不得在工具里写死历史事实（否则每次重冻都会覆盖上一次留下的说明）——
  //     head 里必须走「保留基线既有 note」的派生函数，且工具内不得再出现内联的 note 文案
  assert.match(src, /resolveSignatureNoteLine\(\)/, "note 行必须由 resolveSignatureNoteLine() 派生");
  assert.match(src, /const first = readFileSync\(CONV_SIGNATURE_FIXTURE, "utf8"\)\.split\("\\n", 1\)\[0\]/,
    "必须读取基线首行以原样保留既有 note");
  assert.match(src, /first\.startsWith\(SIG_NOTE_PREFIX\) \? first : SIG_NOTE_FALLBACK/,
    "基线已有 note 时必须原样保留，仅在缺失时回落到通用说明");
  assert.doesNotMatch(src, /`# g352-conv-signature —— [^`]*\$\{/, "note 文案不得在 head 里内联拼接（历史事实会随重冻回退）");
});

test("g-352 att-004 N1（渲染级）：标签筛选激活时头部「清除筛选」与同行按钮同口径", async () => {
  const board = boardFixture({
    versions: [{ slug: "v1", name: "V1", status: "active", goals: [{ id: "g-001", title: "版本目标", status: "draft", tags: ["alpha"], criteria_count: 0, cards_count: 0 }], goals_count: 1, lazy: false, loaded: true }],
  });
  const payload = { board, backlogGoals: backlogGoalsFixture };
  const h = createRenderHarness({ boardWidth: 900, payload });
  /** 头部（.dg-head）子树内、文字匹配的按钮——弹窗里也有一个「清除筛选」，必须排除。 */
  const headBtn = (els: any[], text: string) => {
    const strong = els.filter((e) => e.type === "strong" && treeText(e) === "dsh-graph").pop();
    assert.ok(strong, "看板标题存在");
    const head = parentIndexOf(els).get(strong);
    assert.ok(head, "标题在头部容器内");
    return treeOf(head).filter((e) => isButtonEl(e) && treeText(e) === text).pop();
  };
  let els = (await h.settle({ sessionId: "s1", host: "sidebar" })).passElements();
  assert.equal(headBtn(els, "清除筛选"), undefined, "无筛选时头部不渲染「清除筛选」");
  // 打开标签筛选弹层并选中一个标签 ⇒ tagFilter 非空（清除按钮出现）
  const tfBtn = headBtn(els, "🏷️ 标签筛选");
  assert.ok(tfBtn, "头部有标签筛选入口");
  tfBtn.props.onClick({ stopPropagation() {} });
  els = (await h.settle({ sessionId: "s1", host: "sidebar" })).passElements();
  const tagOpt = els.filter((e) => isButtonEl(e) && treeText(e) === "#alpha").pop();
  assert.ok(tagOpt, "标签弹层列出可选标签");
  tagOpt.props.onClick({ stopPropagation() {} });
  els = (await h.settle({ sessionId: "s1", host: "sidebar" })).passElements();
  const clearBtn = headBtn(els, "清除筛选");
  assert.ok(clearBtn, "标签筛选激活后头部出现「清除筛选」");
  // N1：同行基准（rowBtnStyle 唯一真源）——原先自覆盖 padding 0 6px / fontSize 11 ⇒ 同行有大有小
  const sibling = headBtn(els, "🏷️ 标签筛选 (1)");
  assert.ok(sibling, "筛选激活后同行按钮文字带计数（标签筛选 (1)）");
  assert.equal(clearBtn.props.style.padding, ROW_BTN_METRICS.padding, "不得再自覆盖 0 6px");
  assert.equal(clearBtn.props.style.fontSize, ROW_BTN_METRICS.fontSize, "不得再自覆盖 11px");
  assert.equal(clearBtn.props.style.height, ROW_BTN_METRICS.height);
  assert.equal(clearBtn.props.style.lineHeight, ROW_BTN_METRICS.lineHeight);
  for (const k of ["height", "fontSize", "lineHeight", "padding", "boxSizing", "display", "alignItems"] as const) {
    assert.equal(clearBtn.props.style[k], sibling.props.style[k], `清除筛选与同行按钮 ${k} 必须一致（同行无大有小）`);
  }
  const kanban = readClient("kanban");
  assert.doesNotMatch(kanban, /marginLeft: 4, padding: "0 6px", fontSize: 11/, "源码里不得再有 tagclear 的自覆盖口径");
  assert.match(kanban, /style: \{ \.\.\.S\.btn, \.\.\.rowBtnStyle\(\), marginLeft: 4 \}/, "tagclear 走 rowBtnStyle 同行基准");
});


// ============================================================================
// g-360（负责人 2026-09-25 Windows 实机复验报障）：窄档单泳道「未生效」
//
// 取证结论（发布包 tarball 548afccd… → 隔离实例 → 真实浏览器 DOM 断言）：
//   **6 个触发条件里不成立的是第 1 条「宽度 < 480」**。宿主页签宽度由**页签布局模式**决定
//   （实测单页签 ≈720px / `分栏` ≈360px / `全屏` ≈800px，并随窗口宽度等比变化），默认单页签
//   宽度 **719px ≫ 480** ⇒ `narrowSingleTier=false` ⇒ 渲染横向多泳道网格。
//   viewVersionSlug 初值 `null`、**零持久化**（发布包 bundle 内亦为 `useState(null)`）；
//   `active` 口径由服务端 `readdirSync(versions)` + `version.md` 存在性构造，**不含伪版本项**。
//   故 H2（初值/持久化=「全部版本」）与 H3（active 含伪版本）均**不成立**，宽度的同源同断点也成立。
//   本组用例把这条**唯一闸门**钉死，并给出负向对照（宽度是必要前置，不是零版本就够）。
//   不改语义：<480 默认落独立目标（g-358）与显式「全部版本」退出收窄（判据 2）逐字保持。
// ============================================================================

/** g-360 报障场景：工作区仅有独立目标、零版本。 */
const g360StandaloneOnly = () => boardFixture({
  versions: [],
  standalone: [
    { id: "g-900", title: "独立目标一", status: "draft", tags: [], criteria_count: 0, cards_count: 0 },
    { id: "g-901", title: "独立目标二", status: "review", tags: [], criteria_count: 0, cards_count: 0 },
  ],
  backlog: [],
  backlog_count: 0,
});

test("g-360 判据1/2（渲染级）：<480 与 ≥480 的 459/479/480/500 边界矩阵（三态一致）", async () => {
  // 三态 × 四宽度；narrowExpectedLane = <480 时选择器当前项应显示的泳道名
  const states: Array<[string, any, string | null]> = [
    ["仅独立目标无版本", g360StandaloneOnly(), "独立目标"],
    ["有 1 个版本", boardFixture({ versions: [{ slug: "v1", name: "V1", status: "active", goals: [], goals_count: 0, lazy: false, loaded: true }], standalone: [], backlog: [], backlog_count: 0 }), "V1"],
    ["空工作区", boardFixture({ versions: [], standalone: [], backlog: [], backlog_count: 0 }), "独立目标"],
  ];
  for (const [name, board, narrowLane] of states) {
    for (const [w, narrow] of [[459, true], [479, true], [480, false], [500, false]] as Array<[number, boolean]>) {
      const h = createRenderHarness({ boardWidth: w, payload: { board, backlogGoals: [] } });
      const els = (await h.settle({ sessionId: "s1", host: "sidebar" })).passElements();
      const tpl = String(gridTemplates(els)[0]);
      const trigger = withClass(els, "dg-version-picker-trigger").pop();
      if (narrow) {
        assert.equal(tpl, "minmax(0, 1fr)", `${name} ${w}px：<480 必须单列全宽（实得 ${tpl}）`);
        assert.ok(trigger, `${name} ${w}px：<480 必须存在「查看版本」选择器`);
        assert.ok(treeText(trigger).includes(narrowLane as string),
          `${name} ${w}px：当前项必须是「${narrowLane}」（实得「${treeText(trigger)}」）`);
        assert.equal(els.filter((e) => e.props?.key === "backlog-label").length, 0, `${name} ${w}px：<480 无 backlog 泳道`);
        if (!narrowLane || narrowLane === "独立目标") {
          assert.equal(withClass(els, "dg-version-label").length, 0, `${name} ${w}px：<480 无版本泳道`);
        }
      } else {
        assert.ok(tpl.startsWith("130px"), `${name} ${w}px：≥480 必须横向多泳道网格（实得 ${tpl}）`);
        // 负向对照（改坏就红）：宽档**整个看板都不渲染版本选择器** ⇒ 宽档下不存在「当前选中项」
        assert.equal(trigger, undefined, `${name} ${w}px：≥480 不得渲染版本选择器（选择器只属于单泳道档）`);
        assert.equal(withClass(els, "dg-version-picker-trigger").length, 0, `${name} ${w}px：选择器数量必须为 0`);
      }
    }
  }
});

test("g-360 判据1（负向对照）：零版本**不足以**进单泳道 —— 宽度是必要前置", async () => {
  // 同一块「仅独立目标、零版本」的板：<480 落单泳道；≥480 仍横向多泳道。
  // 若有人把 standaloneLaneDefault 的 narrowSingleTier 闸门删掉（或把断点抬到 ≥480），本用例立即变红。
  const board = g360StandaloneOnly();
  const narrow = createRenderHarness({ boardWidth: 479, payload: { board, backlogGoals: [] } });
  const nEls = (await narrow.settle({ sessionId: "s1", host: "sidebar" })).passElements();
  assert.equal(gridTemplates(nEls)[0], "minmax(0, 1fr)", "479px + 零版本 ⇒ 单泳道");
  assert.ok(withClass(nEls, "dg-version-picker-trigger").length > 0, "479px + 零版本 ⇒ 选择器在（默认项=独立目标）");

  const wide = createRenderHarness({ boardWidth: 480, payload: { board, backlogGoals: [] } });
  const wEls = (await wide.settle({ sessionId: "s1", host: "sidebar" })).passElements();
  const wTpl = String(gridTemplates(wEls)[0]);
  assert.ok(wTpl.startsWith("130px"), `480px + 零版本 ⇒ 仍横向多泳道（实得 ${wTpl}）`);
  // 独立目标在宽档回到常规横向形态（不是纵向堆叠的 6 个阶段块）
  assert.equal(wEls.filter((e) => typeof e.props?.key === "string" && /^standalone-v-[a-z]+$/.test(e.props.key)).length, 0,
    "480px 宽档：独立目标不得纵向堆叠");
  assert.equal(wEls.filter((e) => e.props?.key === "standalone-label").length, 1, "480px 宽档：独立目标泳道仍在（常规形态）");
  assert.equal(wEls.filter((e) => e.props?.key === "backlog-label").length, 1, "480px 宽档：backlog 泳道仍在");
});

test("g-360 判据1（报障文案复核）：「全部版本」文本只可能出现在单泳道档的下拉选项里", async () => {
  const board = g360StandaloneOnly();
  // ① 宽档（报障实测 719px 所在档）：整棵树里**没有任何**「全部版本」文本，也没有选择器
  const wide = createRenderHarness({ boardWidth: 719, payload: { board, backlogGoals: [] } });
  const wRoot = (await wide.settle({ sessionId: "s1", host: "sidebar" })).root();
  assert.ok(!treeText(wRoot).includes("全部版本"),
    "719px 宽档：整棵树不得出现「全部版本」文本（负责人看到的「全部版本」不可能来自宽档当前项）");
  assert.ok(!treeText(wRoot).includes("选择要查看的版本"), "719px 宽档：不得出现版本选择器下拉");

  // ② 单泳道档：当前项是「独立目标」；「全部版本」只作为**下拉里的一个选项**（未勾选）出现
  const h = createRenderHarness({ boardWidth: 459, payload: { board, backlogGoals: [] } });
  const els = (await h.settle({ sessionId: "s1", host: "sidebar" })).passElements();
  const trigger = withClass(els, "dg-version-picker-trigger").pop();
  assert.ok(trigger, "459px：存在选择器");
  assert.ok(treeText(trigger).includes("独立目标"), "459px：当前项必须是「独立目标」");
  assert.ok(!treeText(trigger).includes("全部版本"), "459px：当前项不得是「全部版本」");
  trigger.props.onClick({ stopPropagation() {} });
  const opened = (await h.settle({ sessionId: "s1", host: "sidebar" })).passElements();
  const allOpt = opened.filter((e) => elClass(e) === "dg-schedule-version-item" && !String(e.props?.key ?? "").startsWith("vp-")).pop();
  assert.ok(allOpt, "459px：下拉里存在「全部版本」选项");
  const allText = treeText(allOpt);
  assert.ok(allText.includes("全部版本"), "459px：该选项文案为「全部版本」");
  assert.ok(!allText.trim().startsWith("✓"), "459px：「全部版本」选项**未勾选**（当前项是独立目标）");
});

test("g-360 判据4（澄清）：单泳道档与工具条折叠同源同断点；boardWidthTier 的 narrow 档当前不可达", () => {
  // 同源：两处都吃同一个 boardWidth 派生量，且断点常量同界 ⇒ 不存在「工具条已折叠但泳道未收窄」。
  assert.equal(NARROW_TOOLBAR_MAX_WIDTH, NARROW_SINGLE_VERSION_MAX_WIDTH, "两档阈值必须同界（同源同断点）");
  for (const w of [0, 240, 359, 400, 460, 479, 479.9]) {
    assert.equal(isSingleVersionTier(w), true, `${w}px ⇒ 单泳道档`);
    assert.equal(shouldCollapseToolbar(w), true, `${w}px ⇒ 工具条同时折叠（不存在半折叠）`);
  }
  for (const w of [480, 481, 500, 719, 900, Infinity]) {
    assert.equal(isSingleVersionTier(w), false, `${w}px ⇒ 不在单泳道档`);
  }
  // narrow 档不可达但**保留**：它是 single 与 wide 之间的空档，阈值一旦被单独回调即自动恢复语义。
  const seen = new Set([...Array(2000).keys()].map((i) => boardWidthTier(i)));
  assert.deepEqual([...seen].sort(), ["single", "wide"], "当前只可能产出 single / wide 两档（narrow 保留但不可达）");
});

// ============================================================================
// g-366（fix，负责人 2026-09-26 裁决 (a)）：窄档（实测 <480px）搜索激活时
//   「挂起单泳道收窄 ⇒ 回落横向多泳道全宽网格」改为**单列「搜索结果」聚合泳道**：
//   跨分区（多版本 / backlog / 独立目标 / 已隐藏版本）的全部命中以单列纵向呈现，非命中不渲染。
//   —— 命中数据源沿用既有 searchMatches（含 snippet）与既有卡片入参；纯派生、零新增状态真源/持久化键。
// ============================================================================

/** 隐藏版本的持久底账键（workspace 由 harness 的 workspacesRt 固定为 /ws）。 */
const G366_HIDDEN_KEY = "dsh-graph.hidden-versions./ws";
const G366_SIDE = { sessionId: "s1", host: "sidebar" };
/** 跨分区板：命中标题含 "alpha"、非命中标题含 "beta"（同一分区内各一条 ⇒ 「非命中不渲染」可被证伪）。
 *  vhid 为**隐藏版本**（由 localStorage 底账隐藏）——它的命中同样必须出现在聚合泳道里（g-233）。 */
const g366Board = () => ({
  lazy: false, backlog_loaded: true, backlog_count: 2, generated_at: "2026-09-26T00:00:00Z",
  supervisorSession: null,
  versions: [
    { slug: "v1", name: "V1", status: "active", goals: [
      { id: "g-101", title: "alpha 版本一", status: "draft", tags: [], criteria_count: 0, cards_count: 0 },
      { id: "g-102", title: "beta 版本一", status: "draft", tags: [], criteria_count: 0, cards_count: 0 }], goals_count: 2, lazy: false, loaded: true },
    { slug: "v2", name: "V2", status: "active", goals: [
      { id: "g-201", title: "alpha 版本二", status: "in_progress", tags: [], criteria_count: 0, cards_count: 0 },
      { id: "g-202", title: "beta 版本二", description: "正文里出现了 alpha 关键词，作为 snippet 来源", status: "draft", tags: [], criteria_count: 0, cards_count: 0 }], goals_count: 2, lazy: false, loaded: true },
    { slug: "v0", name: "V0", status: "released", goals: [
      { id: "g-001", title: "alpha 已发布", status: "delivered", tags: [], criteria_count: 0, cards_count: 0 },
      { id: "g-002", title: "beta 已发布", status: "delivered", tags: [], criteria_count: 0, cards_count: 0 }], goals_count: 2, lazy: false, loaded: true },
    { slug: "vhid", name: "VHID", status: "active", goals: [
      { id: "g-301", title: "alpha 隐藏版本", status: "draft", tags: [], criteria_count: 0, cards_count: 0 }], goals_count: 1, lazy: false, loaded: true },
  ],
  standalone: [
    { id: "g-900", title: "alpha 独立目标", status: "draft", tags: [], criteria_count: 0, cards_count: 0 },
    { id: "g-901", title: "beta 独立目标", status: "draft", tags: [], criteria_count: 0, cards_count: 0 }],
  backlog: [
    { id: "g-401", title: "alpha backlog", status: "draft", tags: [], criteria_count: 0, cards_count: 0 },
    { id: "g-402", title: "beta backlog", status: "draft", tags: [], criteria_count: 0, cards_count: 0 }],
});
/** searchMatches 的既有顺序：b.versions(v1→v2→v0→vhid) → standalone → backlog。 */
const G366_MATCH_ORDER = ["g-101", "g-201", "g-001", "g-301", "g-900", "g-401"];
const G366_MISS_IDS = ["g-102", "g-202", "g-002", "g-901", "g-402"];
/** 隐藏版本底账：只藏 vhid。 */
const g366Storage = () => ({ [G366_HIDDEN_KEY]: JSON.stringify(["vhid"]) });

/** 驱动一次真实搜索（输入 → 可选全文开关 → Enter），返回稳定后的渲染结果。 */
async function g366Search(h: ReturnType<typeof createRenderHarness>, props: any, value: string, fullText = false) {
  let r = await h.settle(props);
  const input = r.passElements().filter((e) => e.props?.className === "dg-search-input").pop();
  assert.ok(input, "存在搜索输入框");
  input.props.onChange({ target: { value } });
  r = await h.settle(props);
  if (fullText) {
    const cb = r.passElements().filter((e) => e.type === "input" && e.props?.type === "checkbox").pop();
    assert.ok(cb, "存在「全文」开关");
    cb.props.onChange({ target: { checked: true } });
    r = await h.settle(props);
  }
  const input2 = r.passElements().filter((e) => e.props?.className === "dg-search-input").pop();
  assert.ok(input2, "搜索框仍在渲染");
  input2.props.onKeyDown({ key: "Enter", shiftKey: false, preventDefault() {} });
  return h.settle(props);
}
/** Esc 退出搜索。 */
async function g366Escape(h: ReturnType<typeof createRenderHarness>, props: any) {
  const r = await h.settle(props);
  const input = r.passElements().filter((e) => e.props?.className === "dg-search-input").pop();
  assert.ok(input, "存在搜索输入框");
  input.props.onKeyDown({ key: "Escape", preventDefault() {} });
  return h.settle(props);
}
/** 工具条 i/N 计数文本。 */
const g366Counter = (root: any): string =>
  treeOf(root).filter((e) => e.type === "span" && /^\d+\/\d+$/.test(treeText(e))).map(treeText).pop() ?? "";
/** 按 key 取子树（含自身）。 */
const g366Subtree = (root: any, key: string) => {
  const node = treeOf(root).find((e) => e.props?.key === key);
  return node ? treeOf(node) : [];
};
/** 泳道结构投影（宽档对照用：只取布局相关量，不含高亮/文案）。 */
const g366Layout = (root: any) => {
  const els = treeOf(root);
  return {
    gridTemplates: gridTemplates(els),
    laneKeys: els.filter((e) => typeof e.props?.key === "string"
      && /(-label$|^rellane-|^rel-|collapsed-summary$|^standalone-v-|^v-.*-v-)/.test(e.props.key)).map((e) => e.props.key),
    cardIds: els.filter((e) => typeof e.props?.id === "string" && e.props.id.startsWith("goal-")).map((e) => e.props.id),
  };
};

test("g-366 判据1/2（渲染级）：460px + 搜索 ⇒ 只渲染一条单列「搜索结果」聚合泳道，跨分区命中齐全、非命中不渲染", async () => {
  const h = createRenderHarness({ boardWidth: 460, payload: { board: g366Board(), backlogGoals: [] }, storage: g366Storage() });
  // ① 搜索前：隐藏版本的命中**不在**渲染树里（它被视图过滤），且默认是单版本收窄档
  const before = (await h.settle(G366_SIDE)).passElements();
  assert.equal(gridTemplates(before)[0], "minmax(0, 1fr)", "460px 默认已进单列档");
  assert.equal(before.filter((e) => e.props?.id === "goal-g-301").length, 0, "隐藏版本的目标在搜索前不渲染（正常）");
  // ② 搜索 "alpha" ⇒ 单列聚合泳道
  const r = await g366Search(h, G366_SIDE, "alpha");
  const els = r.passElements();
  const tpl = gridTemplates(els)[0];
  assert.equal(tpl, "minmax(0, 1fr)", `窄档搜索必须保持单列（实得 ${tpl}）`);
  assert.ok(!String(tpl).startsWith("130px"), "不得回落横向多泳道全宽网格");
  assert.equal(els.filter((e) => e.props?.key === "search-lane-label").length, 1, "只渲染一条「搜索结果」泳道");
  assert.equal(withClass(els, "dg-lane-collapse").length, 0, "聚合泳道没有折叠开关");
  // 只有一条泳道：版本/独立目标/backlog/released 常规泳道一律不渲染
  assert.equal(els.filter((e) => e.props?.key === "standalone-label").length, 0, "不渲染独立目标常规泳道");
  assert.equal(els.filter((e) => e.props?.key === "backlog-label").length, 0, "不渲染 backlog 常规泳道");
  assert.equal(els.filter((e) => typeof e.props?.key === "string" && /^v-.*-label$/.test(e.props.key)).length, 0, "不渲染版本泳道");
  assert.equal(els.filter((e) => typeof e.props?.key === "string" && /^rel-/.test(e.props.key)).length, 0, "不渲染 released 折叠区");
  for (const sk of ["describe", "collect", "execute", "confirm", "deliver", "blocked"]) {
    assert.equal(els.filter((e) => e.props?.key === sk).length, 0, `不渲染横向阶段列头 ${sk}`);
  }
  // 命中卡数 == 工具条计数 N，且顺序 == g-367 的**分区组序**（g-366 的「扁平序 == searchMatches 序」
  // 已被 g-367 取代：分组只改纵向落点，命中集合与 i/N 次序不变，见下方 g-367 判据 6）。
  assert.equal(g366Counter(r.root()), `1/${G366_MATCH_ORDER.length}`, "工具条计数 == 命中总数");
  const laneCards = g366Subtree(r.root(), "search-lane-cards").filter((e) => typeof e.props?.id === "string" && e.props.id.startsWith("goal-"));
  assert.equal(laneCards.length, G366_MATCH_ORDER.length, `聚合泳道内命中卡数 == N（实得 ${laneCards.length}）`);
  assert.deepEqual(laneCards.map((e) => e.props.id),
    ["goal-g-101", "goal-g-201", "goal-g-001", "goal-g-900", "goal-g-401", "goal-g-301"],
    "聚合泳道纵向顺序 == 分区组序（活跃版本 → 已发布版本 → 独立目标 → backlog → 已隐藏版本）");
  assert.deepEqual([...laneCards.map((e) => e.props.id)].sort(), [...G366_MATCH_ORDER.map((id) => "goal-" + id)].sort(),
    "命中集合与 searchMatches 逐项一致（分组只改落点，不增不减）");
  // 跨分区：两个活跃版本 + 已发布版本 + **已隐藏版本** + 独立目标 + backlog 全部在场（g-233 不回退）
  for (const id of G366_MATCH_ORDER) {
    assert.equal(els.filter((e) => e.props?.id === "goal-" + id).length, 1, `命中 ${id} 必须在聚合泳道内渲染一次`);
  }
  // 非命中一律不渲染
  for (const id of G366_MISS_IDS) {
    assert.equal(els.filter((e) => e.props?.id === "goal-" + id).length, 0, `非命中 ${id} 不得渲染`);
  }
  // 命中仍带高亮类与 current 标记
  const cards = cardEls(laneCards.length ? laneCards : els);
  assert.equal(cards.length, G366_MATCH_ORDER.length, "聚合泳道只含命中卡");
  // 负责人补充裁决（2026-09-26）：聚合泳道里只渲染命中者 ⇒ 「命中」黄色边框无区分价值，显式关掉；
  // 「当前命中」橙色锚点保留（i/N 跳转需要可见落点）。
  assert.equal(cards.filter((e) => elClass(e).includes("dg-card-matched")).length, 0, "聚合泳道内零 matched 黄色边框");
  assert.equal(cards.filter((e) => elClass(e).includes("dg-card-search-current")).length, 1, "当前命中锚点仍在（唯一）");
  assert.ok(treeOf(cards[0]).some((e) => elClass(e) === "dg-search-highlight" || elClass(e) === "dg-search-highlight-current"),
    "命中标题按既有 renderHighlight 打高亮（dg-search-highlight*）");
  // 单列泳道本体不横向撑破（minWidth:0 + 单列模板）
  const laneBody = treeOf(r.root()).find((e) => e.props?.key === "search-lane-cards");
  assert.equal(laneBody?.props?.style?.minWidth, 0, "聚合泳道本体 minWidth:0（窄容器不横向溢出）");
  assert.equal(laneBody?.props?.style?.gridColumn, "1 / -1", "聚合泳道占满单列网格整行");
});

test("g-366 判据2（渲染级）：全文命中带既有 snippet；N=0 走既有空态、不渲染空泳道、不抛错", async () => {
  const h = createRenderHarness({ boardWidth: 460, payload: { board: g366Board(), backlogGoals: [] }, storage: g366Storage() });
  // ① 全文搜索：描述命中（g-202）也进聚合泳道，并带既有 📝 snippet 行
  const r = await g366Search(h, G366_SIDE, "alpha", true);
  const els = r.passElements();
  const card = treeOf(r.root()).find((e) => e.props?.id === "goal-g-202");
  assert.ok(card, "全文命中（仅描述命中）必须出现在聚合泳道里");
  const cardText = treeText(card);
  assert.ok(cardText.includes("📝"), "全文命中卡带既有 📝 snippet 行");
  assert.ok(cardText.replace(/\s+/g, "").includes("alpha关键词"), `snippet 内容取自既有 extractMatchSnippet（实得：${cardText.slice(0, 120)}）`);
  assert.equal(g366Counter(r.root()), `1/${G366_MATCH_ORDER.length + 1}`, "全文命中计入同一计数");
  // ② N=0：单列档但不渲染空泳道，既有「未找到匹配」空态文本在场，且不抛错
  const h2 = createRenderHarness({ boardWidth: 460, payload: { board: g366Board(), backlogGoals: [] }, storage: g366Storage() });
  const r2 = await g366Search(h2, G366_SIDE, "zzz-no-such-goal");
  const els2 = r2.passElements();
  assert.equal(gridTemplates(els2)[0], "minmax(0, 1fr)", "N=0 仍保持单列（不回横向网格）");
  assert.equal(els2.filter((e) => e.props?.key === "search-lane-label").length, 0, "N=0 不渲染空聚合泳道");
  assert.equal(cardEls(els2).length, 0, "N=0 零卡片");
  assert.ok(treeText(r2.root()).includes("未找到匹配"), "走既有「未找到匹配」空态");
});

test("g-366 判据3（渲染级）：i/N 跳转器在聚合泳道内可用，跳转目标就在泳道里（可滚到可见）", async () => {
  const h = createRenderHarness({ boardWidth: 460, payload: { board: g366Board(), backlogGoals: [] }, storage: g366Storage() });
  let r = await g366Search(h, G366_SIDE, "alpha");
  assert.equal(g366Counter(r.root()), `1/${G366_MATCH_ORDER.length}`, "↑/↓ 前计数为 1/N");
  const next = r.passElements().filter((e) => e.type === "button" && e.props?.title === "↓").pop();
  assert.ok(next, "存在「下一个」跳转按钮（title=↓）");
  assert.equal(treeText(next), "›", "「下一个」按钮仍是既有 › 文案");
  next.props.onClick({ stopPropagation() {} });
  r = await h.settle(G366_SIDE);
  assert.equal(g366Counter(r.root()), `2/${G366_MATCH_ORDER.length}`, "点「下一个」⇒ 计数前进到 2/N");
  const currentCards = treeOf(r.root()).filter((e) => elClass(e).includes("dg-card-search-current"));
  assert.equal(currentCards.length, 1, "恰好一张卡成为当前命中");
  assert.equal(currentCards[0].props.id, "goal-g-201", "当前命中 == searchMatches[1]（既有 navigateToMatch 口径）");
  // 跳转目标的锚点（#goal-<id>）就在聚合泳道内 ⇒ 不会被泳道裁掉/藏掉
  const laneCardIds = g366Subtree(r.root(), "search-lane-cards")
    .filter((e) => typeof e.props?.id === "string").map((e) => e.props.id);
  assert.ok(laneCardIds.includes("goal-g-201"), "跳转目标卡在聚合泳道内（可见/可滚到）");
  // 上一个回到 1/N
  const prev = r.passElements().filter((e) => e.type === "button" && e.props?.title === "↑").pop();
  assert.ok(prev, "存在「上一个」跳转按钮（title=↑）");
  prev.props.onClick({ stopPropagation() {} });
  r = await h.settle(G366_SIDE);
  assert.equal(g366Counter(r.root()), `1/${G366_MATCH_ORDER.length}`, "点「上一个」⇒ 计数回到 1/N");
});

test("g-366 判据4（渲染级对照）：宽档（≥480px）搜索布局与基线逐项一致（搜索只加高亮、不改结构）", async () => {
  for (const width of [480, 900]) {
    const mk = () => createRenderHarness({ boardWidth: width, payload: { board: g366Board(), backlogGoals: [] } });
    // 同一块板、同一输入：不搜索 vs 搜索 —— 布局投影（网格模板 / 泳道键序 / 卡片 id 序）必须逐项一致
    const hNo = mk();
    const base = g366Layout((await hNo.settle(G366_SIDE)).root());
    const hYes = mk();
    const searched = g366Layout((await g366Search(hYes, G366_SIDE, "alpha")).root());
    assert.ok(String(base.gridTemplates[0]).startsWith("130px"), `${width}px：宽档仍是横向多泳道模板`);
    assert.deepEqual(searched, base, `${width}px：宽档搜索不得改变布局（网格模板/泳道/卡片序列逐项一致）`);
    assert.equal(searched.gridTemplates.filter((t) => t === "minmax(0, 1fr)").length, 0, `${width}px：宽档不出现单列聚合泳道模板`);
    const els = (await hYes.settle(G366_SIDE)).passElements();
    assert.equal(els.filter((e) => e.props?.key === "search-lane-label").length, 0, `${width}px：宽档不渲染聚合泳道`);
    // 命中仍在各自泳道内原位高亮（宽档不做任何聚合/过滤）
    const matched = treeOf((await hYes.settle(G366_SIDE)).root())
      .filter((e) => typeof e.props?.id === "string" && e.props.id.startsWith("goal-"));
    assert.ok(matched.some((e) => e.props.id === "goal-g-101"), `${width}px：命中卡仍在原泳道渲染`);
    assert.ok(matched.some((e) => e.props.id === "goal-g-102"), `${width}px：非命中卡在宽档照常渲染（既有口径）`);
    // 宽档仍有非命中卡 ⇒ 「命中」黄色边框有区分价值，必须与基线一致地保留（g-366 补充裁决只作用于聚合泳道）
    const renderedIds = new Set(matched.map((e) => e.props.id));
    const expectMatched = G366_MATCH_ORDER.filter((id) => renderedIds.has("goal-" + id) && id !== "g-101").length;
    assert.ok(expectMatched > 0, `${width}px：宽档确实渲染了「非当前命中」的命中卡`);
    assert.equal(treeOf((await hYes.settle(G366_SIDE)).root()).filter((e) => elClass(e).includes("dg-card-matched")).length,
      expectMatched, `${width}px：宽档命中黄色边框数量与基线口径一致`);
  }
});

test("g-366 判据5（渲染级）：退出搜索后窄档四义口径完全恢复（单版本/ backlog / 独立目标 / standalone 默认落点）", async () => {
  // ① 单版本收窄（默认落点）
  const h1 = createRenderHarness({ boardWidth: 460, payload: { board: g366Board(), backlogGoals: [] } });
  await g366Search(h1, G366_SIDE, "alpha");
  const r1 = await g366Escape(h1, G366_SIDE);
  const e1 = r1.passElements();
  assert.equal(gridTemplates(e1)[0], "minmax(0, 1fr)", "退出搜索仍为单列档");
  assert.equal(e1.filter((e) => e.props?.key === "search-lane-label").length, 0, "聚合泳道已消失（纯派生，无残留）");
  assert.equal(e1.filter((e) => e.props?.key === "v-v1-label").length, 1, "恢复单版本收窄（收窄到第一个可见版本 V1）");
  assert.equal(e1.filter((e) => typeof e.props?.key === "string" && /^v-v1-v-[a-z]+$/.test(e.props.key)).length, 6, "恢复纵向阶段堆叠");
  assert.equal(e1.filter((e) => e.props?.key === "standalone-label").length, 0, "单版本档不渲染独立目标泳道");
  assert.equal(e1.filter((e) => cardEls([e]).length > 0 && e.props?.id === "goal-g-101").length, 1, "V1 卡片恢复原位");

  // ② backlog 唯一泳道
  const h2 = createRenderHarness({ boardWidth: 250, payload: { board: g366Board(), backlogGoals: [] } });
  let r2 = await h2.settle(G366_SIDE);
  r2 = await clickPickerOption(h2, r2, (e) => e.props?.key === "vp-backlog");
  assert.equal(withClass(r2.passElements(), "dg-backlog-flat-vertical").length, 1, "先确认 backlog 唯一泳道生效");
  await g366Search(h2, G366_SIDE, "alpha");
  r2 = await g366Escape(h2, G366_SIDE);
  assert.equal(withClass(r2.passElements(), "dg-backlog-flat-vertical").length, 1, "退出搜索后 backlog 唯一泳道完全恢复");
  assert.equal(r2.passElements().filter((e) => e.props?.id === "goal-g-401").length, 1, "backlog 卡片仍在");

  // ③ 独立目标唯一泳道（显式选中）
  const h3 = createRenderHarness({ boardWidth: 250, payload: { board: g366Board(), backlogGoals: [] } });
  let r3 = await h3.settle(G366_SIDE);
  r3 = await clickPickerOption(h3, r3, (e) => e.props?.key === "vp-standalone");
  assert.equal(r3.passElements().filter((e) => typeof e.props?.key === "string" && /^standalone-v-[a-z]+$/.test(e.props.key)).length, 6,
    "先确认独立目标唯一泳道生效");
  await g366Search(h3, G366_SIDE, "alpha");
  r3 = await g366Escape(h3, G366_SIDE);
  assert.equal(r3.passElements().filter((e) => typeof e.props?.key === "string" && /^standalone-v-[a-z]+$/.test(e.props.key)).length, 6,
    "退出搜索后独立目标唯一泳道完全恢复");

  // ④ 无可见版本 ⇒ standalone 默认落点（g-358）
  const h4 = createRenderHarness({ boardWidth: 460, payload: { board: noVersionBoard(), backlogGoals: [] } });
  assert.equal(gridTemplates((await h4.settle(G366_SIDE)).passElements())[0], "minmax(0, 1fr)", "先确认默认落独立目标单泳道");
  await g366Search(h4, G366_SIDE, "独立");
  const r4 = await g366Escape(h4, G366_SIDE);
  const e4 = r4.passElements();
  assert.equal(e4.filter((e) => typeof e.props?.key === "string" && /^standalone-v-[a-z]+$/.test(e.props.key)).length, 6,
    "退出搜索后 standalone 默认落点完全恢复");
  assert.ok(withClass(e4, "dg-version-picker-trigger").length > 0, "选择器（当前项=独立目标）也在");
});

test("g-366 负向对照（判据6）：把聚合泳道短路回「搜索挂起收窄」旧行为必须红", async () => {
  const bundlePath = join(import.meta.dirname, "../../dist/lib/client.js");
  const real = readFileSync(bundlePath, "utf8");
  const anchor = "const searchLaneActive = !!(narrowSingleTier && !!searchActiveQuery);";
  assert.ok(real.includes(anchor), "变异锚点必须存在于构建产物（源码契约）");
  // 旧行为等价变异：搜索激活时聚合泳道不生效 ⇒ 单列档同样不生效 ⇒ 回落横向多泳道全宽网格
  const mutated = real.replace(anchor, "const searchLaneActive = !!(narrowSingleTier && !!searchActiveQuery && false);");
  assert.notEqual(mutated, real, "变异必须真正改写产物");
  const run = async (bundle: string) => {
    const h = createRenderHarness({ boardWidth: 460, payload: { board: g366Board(), backlogGoals: [] }, storage: g366Storage(), bundle });
    const r = await g366Search(h, G366_SIDE, "alpha");
    const root = r.root();
    const els = treeOf(root);
    const ids = els.filter((e) => typeof e.props?.id === "string" && e.props.id.startsWith("goal-")).map((e) => e.props.id);
    return {
      singleColumn: gridTemplates(els)[0] === "minmax(0, 1fr)",
      horizontal: String(gridTemplates(els)[0]).startsWith("130px"),
      searchLane: els.filter((e) => e.props?.key === "search-lane-label").length,
      matchedPresent: G366_MATCH_ORDER.filter((id) => ids.includes("goal-" + id)).length,
      missPresent: G366_MISS_IDS.filter((id) => ids.includes("goal-" + id)).length,
    };
  };
  const good = await run(real);
  assert.deepEqual(good, { singleColumn: true, horizontal: false, searchLane: 1, matchedPresent: G366_MATCH_ORDER.length, missPresent: 0 },
    "真产物：单列聚合泳道，命中齐全且非命中不渲染");
  const bad = await run(mutated);
  assert.equal(bad.singleColumn, false, "旧行为下判据 1 的「单列」断言必然不成立（红）");
  assert.equal(bad.horizontal, true, "旧行为下确实回落横向多泳道全宽网格（报障形态复现）");
  assert.equal(bad.searchLane, 0, "旧行为下不存在聚合泳道");
  assert.equal(bad.missPresent, 3, "旧行为把非命中卡也一并渲染回横向网格（不是过滤，而是布局档位被切换）");
  assert.ok(bad.matchedPresent < G366_MATCH_ORDER.length,
    "旧行为下隐藏版本的命中（g-301）被视图过滤藏掉 ⇒ g-233 口径只有聚合泳道才能同时满足");
});

test("g-366 源码契约/i18n：单列闸门是纯派生、搜索不再挂起收窄、零新增状态真源与持久化键", () => {
  const kanban = readClient("kanban");
  // 纯派生：搜索聚合泳道 = 窄档 ∧ 搜索激活；单列闸门 = 单泳道档 ∪ 搜索档
  assert.match(kanban, /const searchLaneActive = !!\(narrowSingleTier && !!searchActiveQuery\);/);
  assert.match(kanban, /const singleColumnMode = !!\(singleLaneMode \|\| searchLaneActive\);/);
  assert.match(kanban, /const gridCols = singleColumnMode \? "minmax\(0, 1fr\)" : horizontalGridCols;/);
  // 零新增状态真源 / 零新增持久化键：不得为聚合泳道引入新的 useState/useRef/localStorage 键
  assert.doesNotMatch(kanban, /useState\([^)]*[Ss]earchLane/);
  assert.doesNotMatch(kanban, /localStorage\.(getItem|setItem)\([^)]*[Ss]earchLane/);
  // 不新增第二套卡片渲染：Card( 仍是既有三处（lane / backlogRow / searchResultsLane）
  assert.equal([...kanban.matchAll(/return Card\(\{/g)].length, 3, "Card 渲染调用点仍为既有三处");
  // 聚合泳道复用的是既有卡片入参四件套（四件套在聚合泳道里仍逐一显式传入，Card 调用路径不变）
  for (const prop of ["_searchQuery", "_isSearchMatched", "_isSearchCurrent", "_snippet"]) {
    assert.ok([...kanban.matchAll(new RegExp(`\\b${prop}:`, "g"))].length >= 3, `${prop} 由聚合泳道与既有两条路径共用`);
  }
  // g-366 补充裁决：聚合泳道内显式关掉「命中」黄色边框（只渲染命中者 ⇒ 无区分价值），保留当前命中锚点
  const laneBlock = kanban.slice(kanban.indexOf("const searchResultsLane = ()"), kanban.indexOf("const rows = [];"));
  assert.match(laneBlock, /_isSearchMatched: false,/, "聚合泳道显式传 _isSearchMatched: false");
  assert.match(laneBlock, /_isSearchCurrent: currentMatchedGoalId === g\.id,/, "聚合泳道保留当前命中锚点");
  assert.match(laneBlock, /_searchQuery: searchActiveQuery,/, "聚合泳道仍传搜索词（标题内 <mark> 高亮不变）");
  // i18n：新文案 zh/en 双写、en 零 CJK、走 dgT、零硬编码中文
  assert.match(kanban, /dgT\("search\.laneLabel", \{ count: searchMatches\.length \}\)/);
  const i18n = readClient("i18n");
  const zhBlock = i18n.slice(i18n.indexOf("const zh = {"), i18n.indexOf("const en = {"));
  const enBlock = i18n.slice(i18n.indexOf("const en = {"));
  assert.equal([...zhBlock.matchAll(/'search\.laneLabel':/g)].length, 1, "zh 词条唯一");
  assert.equal([...enBlock.matchAll(/'search\.laneLabel':/g)].length, 1, "en 词条唯一");
  const enVal = enBlock.match(/'search\.laneLabel':\s*'([^']*)'/)![1];
  assert.doesNotMatch(enVal, /[\u3400-\u9fff]/, "en 文案零 CJK");
  assert.match(enVal, /\{count\}/, "en 词条保留 {count} 占位");
});

// ============================================================================
// g-367（feature，负责人 2026-09-26 裁决「建侧边模式下搜索态版本分组」）：
//   g-366 交付的单列「搜索结果」聚合泳道是**跨分区扁平列表**（实测 14 条命中混在一条泳道里）；
//   本目标在窄档聚合泳道内按**版本/分区**分段呈现：每段组头 + 计数，组内仍单列纵向。
//   组序 == 看板既有分区顺序（活跃版本 → 已发布版本 → 独立目标 → backlog），已隐藏版本的命中
//   单列「已隐藏版本」组置于**末尾**（g-233：命中不得被视图过滤藏掉）。
//   执行者按目标约束收敛的两条待确认口径（负责人可否决）：
//     ① 组头**不可折叠**（折叠态记忆需要新持久化键，本目标明确「零新增持久化键」）；
//     ② i/N 跳转保持**全局次序**（== searchMatches 次序，与宽档同源）——分组只改纵向落点。
// ============================================================================

const G367_SIDE = G366_SIDE;
/** 驱动一次真实搜索（复用 g-366 的既有驱动件：输入 → Enter → 稳定后的渲染结果）。 */
const g367Search = g366Search;
const G367_HIDDEN_KEY = G366_HIDDEN_KEY;
/** g-367 分组板：各分区命中数互不相同（1/2/1/1/1/1/2）⇒ 组头计数可被逐项断言；
 *  vempty 只有非命中 ⇒ 证明「空组不渲染」；v0/vold 两个已发布版本 ⇒ 证明已发布组也按板序。 */
const g367Board = () => ({
  lazy: false, backlog_loaded: true, backlog_count: 2, generated_at: "2026-09-26T00:00:00Z",
  supervisorSession: null,
  versions: [
    { slug: "v1", name: "V1", status: "active", goals: [
      { id: "g-101", title: "alpha 版本一", status: "draft", tags: [], criteria_count: 0, cards_count: 0 },
      { id: "g-102", title: "beta 版本一", status: "draft", tags: [], criteria_count: 0, cards_count: 0 }], goals_count: 2, lazy: false, loaded: true },
    { slug: "v2", name: "V2", status: "active", goals: [
      { id: "g-201", title: "alpha 版本二", status: "in_progress", tags: [], criteria_count: 0, cards_count: 0 },
      { id: "g-203", title: "alpha 版本二之二", status: "draft", tags: [], criteria_count: 0, cards_count: 0 },
      { id: "g-202", title: "beta 版本二", status: "draft", tags: [], criteria_count: 0, cards_count: 0 }], goals_count: 3, lazy: false, loaded: true },
    { slug: "v0", name: "V0", status: "released", goals: [
      { id: "g-001", title: "alpha 已发布", status: "delivered", tags: [], criteria_count: 0, cards_count: 0 },
      { id: "g-002", title: "beta 已发布", status: "delivered", tags: [], criteria_count: 0, cards_count: 0 }], goals_count: 2, lazy: false, loaded: true },
    { slug: "vhid", name: "VHID", status: "active", goals: [
      { id: "g-301", title: "alpha 隐藏版本", status: "draft", tags: [], criteria_count: 0, cards_count: 0 },
      { id: "g-302", title: "alpha 隐藏版本二", status: "draft", tags: [], criteria_count: 0, cards_count: 0 }], goals_count: 2, lazy: false, loaded: true },
    { slug: "vold", name: "VOLD", status: "released", goals: [
      { id: "g-011", title: "alpha 已发布旧版", status: "delivered", tags: [], criteria_count: 0, cards_count: 0 }], goals_count: 1, lazy: false, loaded: true },
    { slug: "vempty", name: "VEMPTY", status: "active", goals: [
      { id: "g-501", title: "beta 空组版本", status: "draft", tags: [], criteria_count: 0, cards_count: 0 }], goals_count: 1, lazy: false, loaded: true },
  ],
  standalone: [
    { id: "g-900", title: "alpha 独立目标", status: "draft", tags: [], criteria_count: 0, cards_count: 0 },
    { id: "g-901", title: "beta 独立目标", status: "draft", tags: [], criteria_count: 0, cards_count: 0 }],
  backlog: [
    { id: "g-401", title: "alpha backlog", status: "draft", tags: [], criteria_count: 0, cards_count: 0 },
    { id: "g-402", title: "beta backlog", status: "draft", tags: [], criteria_count: 0, cards_count: 0 }],
});
/** searchMatches 的既有全局次序：b.versions(v1→v2→v0→vhid→vold) → standalone → backlog。
 *  与下面的分组纵向次序**故意不同**（vold 提前、vhid 命中落到末尾）⇒ i/N 口径可被证伪。 */
const G367_MATCH_ORDER = ["g-101", "g-201", "g-203", "g-001", "g-301", "g-302", "g-011", "g-900", "g-401"];
/** 分组后的纵向次序：活跃版本 → 已发布版本 → 独立目标 → backlog → 已隐藏版本。 */
const G367_GROUPED_ORDER = ["g-101", "g-201", "g-203", "g-001", "g-011", "g-900", "g-401", "g-301", "g-302"];
const G367_GROUPS = ["v-v1", "v-v2", "rellane-v0", "rellane-vold", "standalone", "backlog", SEARCH_GROUP_HIDDEN];
const G367_LABELS = ["V1（1）", "V2（2）", "V0（1）", "VOLD（1）", "独立目标（1）", "backlog（1）", "已隐藏版本（2）"];
const G367_MISS_IDS = ["g-102", "g-202", "g-002", "g-501", "g-901", "g-402"];
/** 隐藏版本底账：只藏 vhid（其两条命中仍必须出现在末尾「已隐藏版本」组里）。 */
const g367Storage = () => ({ [G367_HIDDEN_KEY]: JSON.stringify(["vhid"]) });

/** 聚合泳道内的分组投影（顺序 = 渲染顺序；cardIds 顺序 = 组内纵向顺序）。 */
const g367Groups = (root: any) => {
  const node = treeOf(root).find((e) => e.props?.key === "search-lane-cards");
  const out: { key: string; label: string; cardIds: string[] }[] = [];
  for (const el of treeOf(node)) {
    const k = el.props?.key;
    if (typeof k === "string" && k.startsWith("search-group-")) {
      out.push({ key: k.slice("search-group-".length), label: treeText(el), cardIds: [] });
    } else if (out.length > 0 && typeof el.props?.id === "string" && el.props.id.startsWith("goal-")) {
      out[out.length - 1].cardIds.push(el.props.id);
    }
  }
  return out;
};
/** 组头元素数（含未投影进 g367Groups 的异常情形）。 */
const g367GroupHeaders = (root: any) => treeOf(root)
  .filter((e) => typeof e.props?.key === "string" && e.props.key.startsWith("search-group-"));
/** 点一次「下一个」跳转（每次重新取按钮：闭包捕获的是当轮 searchCurrentIndex）。 */
async function g367Next(h: ReturnType<typeof createRenderHarness>, props: any) {
  const r = await h.settle(props);
  const next = r.passElements().filter((e) => e.type === "button" && e.props?.title === "↓").pop();
  assert.ok(next, "存在「下一个」跳转按钮");
  next.props.onClick({ stopPropagation() {} });
  return h.settle(props);
}
/** 当前命中卡 id（唯一）。 */
const g367Current = (root: any) => treeOf(root)
  .filter((e) => elClass(e).includes("dg-card-search-current")).map((e) => e.props.id);

test("g-367 判据1/2（渲染级）：460px + 搜索 ⇒ 聚合泳道内按分区分段（组头 + 计数），组序 == 看板分区顺序、空组不渲染", async () => {
  const h = createRenderHarness({ boardWidth: 460, payload: { board: g367Board(), backlogGoals: [] }, storage: g367Storage() });
  const r = await g367Search(h, G367_SIDE, "alpha");
  const els = r.passElements();
  // 仍是 g-366 的单列聚合泳道：分组不改档位、不新增第二条泳道
  assert.equal(gridTemplates(els)[0], "minmax(0, 1fr)", "分组后仍是单列档（不回横向网格）");
  assert.equal(els.filter((e) => e.props?.key === "search-lane-label").length, 1, "仍只有一条搜索聚合泳道");
  assert.equal(withClass(els, "dg-lane-collapse").length, 0, "组头不可折叠（无折叠开关）");
  // 组序 / 组头文案（zh 词典）/ 组内次序
  const groups = g367Groups(r.root());
  assert.deepEqual(groups.map((g) => g.key), G367_GROUPS,
    "组序 == 活跃版本（板序）→ 已发布版本（板序）→ 独立目标 → backlog → 已隐藏版本");
  assert.deepEqual(groups.map((g) => g.label), G367_LABELS, "组头 = 分区名 + 计数（如「V2（2）」）");
  assert.deepEqual(groups.map((g) => g.cardIds), [
    ["goal-g-101"], ["goal-g-201", "goal-g-203"], ["goal-g-001"], ["goal-g-011"],
    ["goal-g-900"], ["goal-g-401"], ["goal-g-301", "goal-g-302"],
  ], "组内仍是单列纵向、组间按分区顺序");
  assert.deepEqual(groups.flatMap((g) => g.cardIds), G367_GROUPED_ORDER.map((id) => "goal-" + id),
    "泳道整体纵向次序 == 分组次序");
  // 空组不渲染：vempty 只有非命中 ⇒ 零组头、零空组元素
  assert.equal(els.filter((e) => e.props?.key === "search-group-v-vempty").length, 0, "零命中分区不渲染组头");
  assert.equal(g367GroupHeaders(r.root()).length, G367_GROUPS.length, "组头数 == 非空分区数");
  // 计数口径：各组计数之和 == 工具条 N == 命中卡数；命中一张不少、非命中一张不多
  assert.equal(g366Counter(r.root()), `1/${G367_MATCH_ORDER.length}`, "i/N 计数仍是命中总数");
  assert.equal(groups.reduce((n, g) => n + g.cardIds.length, 0), G367_MATCH_ORDER.length, "各组计数之和 == N");
  for (const id of G367_MATCH_ORDER) assert.equal(els.filter((e) => e.props?.id === "goal-" + id).length, 1, `命中 ${id} 恰好渲染一次`);
  for (const id of G367_MISS_IDS) assert.equal(els.filter((e) => e.props?.id === "goal-" + id).length, 0, `非命中 ${id} 不渲染`);
  // 窄容器内横向不撑破：组头与泳道本体都 minWidth:0（长版本名走省略号）
  const laneBody = treeOf(r.root()).find((e) => e.props?.key === "search-lane-cards");
  assert.equal(laneBody?.props?.style?.minWidth, 0, "聚合泳道本体 minWidth:0");
  const headerEl = treeOf(r.root()).find((e) => e.props?.key === "search-group-v-v1");
  assert.equal(headerEl?.props?.style?.minWidth, 0, "组头 minWidth:0（长版本名不撑破）");
  assert.equal(headerEl?.props?.style?.overflow, "hidden", "组头 overflow:hidden");
  assert.equal(headerEl?.props?.className, "dg-search-group-label", "组头有稳定 class（DOM/断言钩子）");
});

test("g-367 判据3/6（渲染级）：已隐藏版本命中单列末尾组（g-233），i/N 保持全局次序且跨组可定位", async () => {
  const h = createRenderHarness({ boardWidth: 460, payload: { board: g367Board(), backlogGoals: [] }, storage: g367Storage() });
  // ① 搜索前：隐藏版本的目标确实不在渲染树里（视图把它过滤了）——证明「不被藏」是聚合泳道带来的
  const before = (await h.settle(G367_SIDE)).passElements();
  assert.equal(before.filter((e) => e.props?.id === "goal-g-301").length, 0, "搜索前隐藏版本目标不渲染（正常）");
  assert.equal(before.filter((e) => e.props?.id === "goal-g-302").length, 0, "搜索前隐藏版本目标不渲染（正常）");
  // ② 搜索后：两条隐藏版本命中都在末尾「已隐藏版本」组里（g-233 不回退）
  let r = await g367Search(h, G367_SIDE, "alpha");
  const groups = g367Groups(r.root());
  assert.equal(groups[groups.length - 1].key, SEARCH_GROUP_HIDDEN, "已隐藏版本组恒在末尾");
  assert.equal(groups[groups.length - 1].label, "已隐藏版本（2）", "组头明示归属（命中不被视图藏掉）");
  assert.deepEqual(groups[groups.length - 1].cardIds, ["goal-g-301", "goal-g-302"], "隐藏版本命中全在该组");
  // ③ i/N 全体次序 == searchMatches 全局次序（第 5 步就跳进末尾的隐藏组 ⇒ 跨组自动定位）
  const seen: string[] = [g367Current(r.root())[0]];
  for (let i = 1; i < G367_MATCH_ORDER.length; i++) {
    r = await g367Next(h, G367_SIDE);
    const cur = g367Current(r.root());
    assert.equal(cur.length, 1, `第 ${i + 1} 步恰好一张当前命中`);
    assert.equal(g366Counter(r.root()), `${i + 1}/${G367_MATCH_ORDER.length}`, `第 ${i + 1} 步计数为 ${i + 1}/N`);
    const laneIds = g366Subtree(r.root(), "search-lane-cards")
      .filter((e) => typeof e.props?.id === "string" && e.props.id.startsWith("goal-")).map((e) => e.props.id);
    assert.ok(laneIds.includes(cur[0]), `第 ${i + 1} 步跳转目标 ${cur[0]} 就在聚合泳道内（锚点在 DOM ⇒ 可滚到可见）`);
    assert.deepEqual(g367Groups(r.root()).map((g) => g.key), G367_GROUPS, `第 ${i + 1} 步分组结构稳定（不因临时 unhide 改派）`);
    seen.push(cur[0]);
  }
  assert.deepEqual(seen, G367_MATCH_ORDER.map((id) => "goal-" + id), "i/N 全体次序 == searchMatches 全局次序（不按组重排）");
  assert.notDeepEqual(seen, G367_GROUPED_ORDER.map((id) => "goal-" + id), "全局次序 != 分组纵向次序（两条口径确实分离）");
  // ④ 跳进隐藏版本命中后，该命中仍在末尾「已隐藏版本」组（分组位置不抖动）
  const last = g367Groups(r.root())[G367_GROUPS.length - 1];
  assert.deepEqual(last.cardIds, ["goal-g-301", "goal-g-302"], "跳转前后隐藏组位置与成员不变");
});

test("g-367 判据4（渲染级）：宽档（≥480px）搜索零分组痕迹（组头与聚合泳道都只在窄档出现）", async () => {
  const h = createRenderHarness({ boardWidth: 900, payload: { board: g367Board(), backlogGoals: [] }, storage: g367Storage() });
  const r = await g367Search(h, G367_SIDE, "alpha");
  const els = r.passElements();
  assert.equal(g367GroupHeaders(r.root()).length, 0, "宽档零组头");
  assert.equal(els.filter((e) => e.props?.key === "search-lane-label").length, 0, "宽档不渲染聚合泳道（g-366 判据 4 不变）");
  assert.ok(String(gridTemplates(els)[0]).startsWith("130px"), "宽档仍是既有横向多泳道网格");
  assert.ok(withClass(els, "dg-card-matched").length > 0, "宽档仍保留既有「命中」黄色边框（非命中卡也在场）");
});

test("g-367 纯函数（search-groups.js）：组序/空组过滤/隐藏归属/兜底组，且命中一张不丢", () => {
  const board = g367Board();
  // 泳道 key 唯一真源（kanban.js 的搜索候选与分组共用）
  assert.equal(versionLaneKey({ slug: "v1", status: "active" }), "v-v1", "活跃版本 ⇒ v-<slug>");
  assert.equal(versionLaneKey({ slug: "v0", status: "released" }), "rellane-v0", "已发布版本 ⇒ rellane-<slug>");
  assert.equal(versionLaneKey(null), "v-", "空入参不抛错");
  // 组序（纯派生，不依赖命中）：顺序表**含零命中分区**（vempty），由分桶阶段过滤 ⇒ 空组不渲染
  const order = searchGroupOrder(board.versions, ["vhid"]);
  assert.deepEqual(order.map((g) => g.key),
    ["v-v1", "v-v2", "v-vempty", "rellane-v0", "rellane-vold", "standalone", "backlog", SEARCH_GROUP_HIDDEN],
    "组序表 == 活跃版本（板序）→ 已发布版本（板序）→ 独立目标 → backlog → 末尾隐藏组");
  assert.deepEqual(order.map((g) => g.name), ["V1", "V2", "VEMPTY", "V0", "VOLD", null, null, null], "版本组带版本名，其余走 i18n 词条");
  assert.ok(!G367_GROUPS.includes("v-vempty"), "夹具前提：vempty 是零命中分区（只出现在顺序表里）");
  assert.equal(order[order.length - 1].hidden, true, "末尾组标记为 hidden");
  assert.equal(order.filter((g) => g.hidden).length, 1, "隐藏版本**只**聚成一组");
  // 命中构造口径与 executeSearch 一致（版本 → standalone → backlog）
  const matches: any[] = [];
  for (const v of board.versions) for (const g of v.goals) if (String(g.title).includes("alpha")) {
    matches.push({ id: g.id, versionSlug: v.slug, isReleased: v.status === "released", laneKey: versionLaneKey(v) });
  }
  for (const g of board.standalone) if (String(g.title).includes("alpha")) matches.push({ id: g.id, versionSlug: null, isReleased: false, laneKey: "standalone" });
  for (const g of board.backlog) if (String(g.title).includes("alpha")) matches.push({ id: g.id, versionSlug: null, isReleased: false, laneKey: "backlog" });
  assert.deepEqual(matches.map((m) => m.id), G367_MATCH_ORDER, "夹具命中次序 == 既有 searchMatches 全局次序");
  const groups = groupSearchMatches(board.versions, matches, ["vhid"]);
  assert.deepEqual(groups.map((g) => g.key), G367_GROUPS, "分桶后的组序与组序表一致（空组被过滤）");
  assert.deepEqual(groups.map((g) => g.items.map((m) => m.id)), [
    ["g-101"], ["g-201", "g-203"], ["g-001"], ["g-011"], ["g-900"], ["g-401"], ["g-301", "g-302"],
  ], "组内保持 searchMatches 相对次序");
  assert.equal(groups.reduce((n, g) => n + g.items.length, 0), matches.length, "命中一张不丢（g-233）");
  assert.deepEqual(matches.map((m) => m.id), G367_MATCH_ORDER, "纯函数不修改入参次序");
  // 兜底：版本已从 payload 消失（laneKey 不在顺序表内）⇒ 末尾兜底组，命中仍渲染
  const stale = groupSearchMatches(board.versions, [{ id: "g-777", versionSlug: "vgone", laneKey: "v-vgone" }], []);
  assert.equal(stale.length, 1, "兜底组恒存在");
  assert.deepEqual(stale[0].items.map((m) => m.id), ["g-777"], "不在板上的命中绝不丢（g-233）");
  // 零命中 ⇒ 零组（N=0 时不渲染空泳道，既有空态接管）
  assert.deepEqual(groupSearchMatches(board.versions, [], []), [], "零命中零组");
});

test("g-367 源码契约/i18n：分组纯派生、零新增状态真源与持久化键、组头无折叠、词条 zh/en 双写", () => {
  const kanban = readClient("kanban");
  // 分组调用与组头渲染都长在既有聚合泳道里（不复制第二条泳道/第二套卡片路径）
  assert.match(kanban, /const searchGroups = groupSearchMatches\(b\.versions, searchMatches, hiddenVersionSlugs\);/);
  assert.match(kanban, /dgT\("search\.groupLabel", \{ name: searchGroupLabel\(grp\), count: grp\.items\.length \}\)/);
  assert.equal([...kanban.matchAll(/return Card\(\{/g)].length, 3, "Card 渲染调用点仍为既有三处");
  // 泳道 key 约定唯一真源：搜索候选改走 versionLaneKey，全文件只剩 released 泳道那一处字面量
  // （g-381：搜索候选构造/匹配抽取到 search-match.js 的唯一实现；断言随真源迁移，口径不变）
  const searchMatch = readClient("search-match");
  assert.match(searchMatch, /laneKey: versionLaneKey\(v\),/, "搜索候选仍走 versionLaneKey（唯一真源）");
  assert.equal([...searchMatch.matchAll(/"rellane-"/g)].length, 0, "候选构造不得内联泳道 key 字面量");
  assert.match(kanban, /collectSearchMatches\(b, q, \{ fullText: isFullText, snippetOf: extractMatchSnippet \}\)/,
    "kanban 搜索必须委托 search-match.js 的唯一匹配实现（不得回归内联第二套匹配）");
  assert.equal([...kanban.matchAll(/"rellane-"/g)].length, 1, "rellane- 字面量只剩已发布泳道那一处");
  // 零新增状态真源 / 持久化键
  assert.doesNotMatch(kanban, /useState\([^)]*[Gg]roup/);
  assert.doesNotMatch(kanban, /localStorage\.(getItem|setItem)\([^)]*[Gg]roup/);
  // 组头是纯展示行：没有折叠开关（也就没有折叠态需要持久化）
  const groupBlock = kanban.slice(kanban.indexOf("const groupEls = [];"), kanban.indexOf("}, ...groupEls)];"));
  assert.ok(groupBlock.length > 0, "组头渲染块存在");
  assert.doesNotMatch(groupBlock, /onClick/, "组头无点击行为（不可折叠）");
  assert.doesNotMatch(groupBlock, /dg-lane-collapse|collapsedLanes/, "组头不复用泳道折叠语义");
  // i18n：zh/en 双写、占位符齐全、en 零 CJK、零硬编码中文
  const i18n = readClient("i18n");
  const zhBlock = i18n.slice(i18n.indexOf("const zh = {"), i18n.indexOf("const en = {"));
  const enBlock = i18n.slice(i18n.indexOf("const en = {"));
  const zhGroup = zhBlock.match(/'search\.groupLabel':\s*'([^']*)'/)![1];
  const enGroup = enBlock.match(/'search\.groupLabel':\s*'([^']*)'/)![1];
  assert.match(zhGroup, /\{name\}/, "zh 组头保留 {name} 占位");
  assert.match(zhGroup, /\{count\}/, "zh 组头保留 {count} 占位");
  assert.match(enGroup, /\{name\}/, "en 组头保留 {name} 占位");
  assert.match(enGroup, /\{count\}/, "en 组头保留 {count} 占位");
  assert.doesNotMatch(enGroup, /[\u3400-\u9fff]/, "en 组头零 CJK");
  const enHidden = enBlock.match(/'search\.hiddenGroupLabel':\s*'([^']*)'/)![1];
  assert.doesNotMatch(enHidden, /[\u3400-\u9fff]/, "en 隐藏组词条零 CJK");
  assert.equal([...zhBlock.matchAll(/'search\.groupLabel':/g)].length, 1, "zh 组头词条唯一");
  assert.equal([...enBlock.matchAll(/'search\.groupLabel':/g)].length, 1, "en 组头词条唯一");
  assert.doesNotMatch(kanban, /["']已隐藏版本["']/, "零硬编码中文（走 dgT 词条）");
});

test("g-367 负向对照（判据8）：把分组逻辑短路回 g-366 扁平列表必须红", async () => {
  const bundlePath = join(import.meta.dirname, "../../dist/lib/client.js");
  const real = readFileSync(bundlePath, "utf8");
  const anchor = "const searchGroups = groupSearchMatches(b.versions, searchMatches, hiddenVersionSlugs);";
  assert.ok(real.includes(anchor), "变异锚点必须存在于构建产物（源码契约）");
  // 旧行为等价变异：分组短路为「单组 = 全部命中」⇒ 回到 g-366 的跨分区扁平列表
  const mutated = real.replace(anchor, 'const searchGroups = [{ key: "__flat__", name: "", hidden: false, items: searchMatches }];');
  assert.notEqual(mutated, real, "变异必须真正改写产物");
  const run = async (bundle: string) => {
    const h = createRenderHarness({ boardWidth: 460, payload: { board: g367Board(), backlogGoals: [] }, storage: g367Storage(), bundle });
    const r = await g367Search(h, G367_SIDE, "alpha");
    return {
      groupKeys: g367Groups(r.root()).map((g) => g.key),
      headers: g367GroupHeaders(r.root()).length,
      cardCount: g366Subtree(r.root(), "search-lane-cards")
        .filter((e) => typeof e.props?.id === "string" && e.props.id.startsWith("goal-")).length,
    };
  };
  const good = await run(real);
  assert.deepEqual(good.groupKeys, G367_GROUPS, "真产物：7 个分区组按板序渲染");
  assert.equal(good.headers, G367_GROUPS.length, "真产物：组头数 == 非空分区数");
  assert.equal(good.cardCount, G367_MATCH_ORDER.length, "真产物：命中一张不缺");
  const bad = await run(mutated);
  assert.equal(bad.cardCount, G367_MATCH_ORDER.length, "旧行为下命中同样一张不缺（差异只在分组呈现）");
  assert.deepEqual(bad.groupKeys, ["__flat__"], "旧行为确实回到单组跨分区扁平列表（报障形态复现）");
  assert.notDeepEqual(bad.groupKeys, G367_GROUPS, "扁平列表下分组断言必然不成立（红）");
  assert.equal(bad.headers, 1, "旧行为下没有分区组头 ⇒ 组头断言必然不成立（红）");
});


// ============================================================================
// 标签筛选：backlog 泳道与版本/独立目标泳道同口径（负责人 2026-18 报障：筛选后 backlog 仍显示全部目标）
// 背景：lane() 内部已有 goals = goals.filter(matchesTag)，backlogRow 这条渲染路径此前漏接 ⇒
// 选标签后 backlog 泳道照旧显示全量。修复：backlogRow 入口同样按 matchesTag 过滤（同一判定函数）。
// ============================================================================
test("标签筛选：backlog 泳道同样只显示命中标签的目标（与 lane() 同口径）", async () => {
  const board = boardFixture({
    lazy: false, backlog_loaded: true, backlog_count: 2,
    backlog: [
      { id: "g-101", title: "backlog 目标 alpha", status: "draft", tags: ["alpha"], criteria_count: 0, cards_count: 0 },
      { id: "g-102", title: "backlog 目标 beta", status: "draft", tags: ["beta"], criteria_count: 0, cards_count: 0 },
    ],
    versions: [{ slug: "v1", name: "V1", status: "active", goals: [
      { id: "g-001", title: "版本目标 alpha", status: "draft", tags: ["alpha"], criteria_count: 0, cards_count: 0 },
      { id: "g-002", title: "版本目标 beta", status: "draft", tags: ["beta"], criteria_count: 0, cards_count: 0 },
    ], goals_count: 2, lazy: false, loaded: true }],
  });
  const backlogGoals = [
    { id: "g-101", title: "backlog 目标 alpha", status: "draft", tags: ["alpha"], criteria_count: 0, cards_count: 0 },
    { id: "g-102", title: "backlog 目标 beta", status: "draft", tags: ["beta"], criteria_count: 0, cards_count: 0 },
  ];
  const countBacklogCards = (els: any[]) => cardEls(els).filter((e) => treeText(e).includes("backlog 目标")).length;
  // ① 宽档（≥480）：backlog 默认折叠，点标题展开；再选标签 alpha
  {
    const h = createRenderHarness({ boardWidth: 900, payload: { board, backlogGoals } });
    let els = (await h.settle({ sessionId: "s1", host: "sidebar" })).passElements();
    const blSummary = els.filter((e) => elClass(e).includes("dg-backlog-lane") && typeof e.props?.onClick === "function").pop()
      ?? els.filter((e) => e.props?.key === "backlog-label").pop();
    assert.ok(blSummary, "宽档 backlog 泳道存在");
    blSummary.props.onClick({ stopPropagation() {} });
    els = (await h.settle({ sessionId: "s1", host: "sidebar" })).passElements();
    assert.equal(countBacklogCards(els), 2, "未筛选时 backlog 展开后显示全部 2 张卡");
    const tfBtn = els.filter((e) => isButtonEl(e) && treeText(e) === "🏷️ 标签筛选").pop();
    assert.ok(tfBtn, "头部有标签筛选入口");
    tfBtn.props.onClick({ stopPropagation() {} });
    els = (await h.settle({ sessionId: "s1", host: "sidebar" })).passElements();
    const alphaOpt = els.filter((e) => isButtonEl(e) && treeText(e) === "#alpha").pop();
    assert.ok(alphaOpt, "标签弹层列出 #alpha");
    alphaOpt.props.onClick({ stopPropagation() {} });
    els = (await h.settle({ sessionId: "s1", host: "sidebar" })).passElements();
    assert.equal(countBacklogCards(els), 1, "宽档：筛选 alpha 后 backlog 只渲染命中的 1 张卡（不得仍显示全部 2 张）");
    assert.ok(cardEls(els).filter((e) => treeText(e).includes("backlog 目标")).every((e) => treeText(e).includes("alpha")), "宽档：命中的是 alpha 标签目标");
  }
  // ② 窄档（<480）单泳道选 backlog（纵向档强制展开）：同样只显示命中标签的卡
  {
    const h = createRenderHarness({ boardWidth: 250, payload: { board, backlogGoals } });
    let r = await h.settle({ sessionId: "s1", host: "sidebar" });
    let els = r.passElements();
    withClass(els, "dg-version-picker-trigger").pop().props.onClick({ stopPropagation() {} });
    r = await h.settle({ sessionId: "s1", host: "sidebar" });
    els = r.passElements();
    const opt = els.filter((e) => elClass(e) === "dg-schedule-version-item" && (e.props?.key === "vp-backlog")).pop();
    assert.ok(opt, "视图选择器可选 backlog");
    opt.props.onClick({ stopPropagation() {} });
    els = (await h.settle({ sessionId: "s1", host: "sidebar" })).passElements();
    assert.equal(countBacklogCards(els), 2, "窄档 backlog 唯一泳道强制展开显示 2 张卡");
    // 窄档工具条折叠：标签筛选在「⋯」折叠弹层里（先点开折叠触发器）
    const overflow = withClass(els, "dg-head-overflow-trigger").pop();
    assert.ok(overflow, "窄档存在工具条折叠触发按钮");
    overflow.props.onClick({ stopPropagation() {} });
    els = (await h.settle({ sessionId: "s1", host: "sidebar" })).passElements();
    const tfBtn = els.filter((e) => isButtonEl(e) && treeText(e) === "🏷️ 标签筛选").pop();
    assert.ok(tfBtn, "窄档折叠弹层有标签筛选入口");
    tfBtn.props.onClick({ stopPropagation() {} });
    els = (await h.settle({ sessionId: "s1", host: "sidebar" })).passElements();
    const alphaOpt = els.filter((e) => isButtonEl(e) && treeText(e) === "#alpha").pop();
    assert.ok(alphaOpt, "窄档标签弹层列出 #alpha");
    alphaOpt.props.onClick({ stopPropagation() {} });
    els = (await h.settle({ sessionId: "s1", host: "sidebar" })).passElements();
    assert.equal(countBacklogCards(els), 1, "窄档：筛选 alpha 后 backlog 只渲染命中的 1 张卡");
  }
});
