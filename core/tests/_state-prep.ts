/**
 * g-693 att-007 夹具helper：把目标**纯状态准备**到 `delivered`。
 *
 * ## 为什么需要它
 *
 * `→ delivered` 是**实际交付**（终局动作），因此它缺省走 `deliver` 档：零收尾、零结果的
 * attempt 会被正确拒绝（负责人 2026-12-17 第三次验收 123ba2f 实测的那条绕过：
 * `POST /transition {to:'delivered'}` 在已绑定 child 的新 attempt 上直接成功）。
 *
 * 一批既有夹具并不关心「这一次交付的材料是否完整」—— 它们只是需要一个 **`delivered` 的目标**
 * 来测别的语义（禁解绑 / 禁放弃 / archive-delete 的 live 门禁 / worktree 清理）。
 * 对它们来说 `delivered` 是**状态准备**，不是交付裁决。
 *
 * ## 为什么用这条路径，而不是给 `transition` 开个口子
 *
 * 与 `g693-state-prep-guard.test.ts` 守的是**同一个**显式出口 `resolveAccept(..., {
 * statePrep: true })`：
 *
 *  - 它是**已有**的、经运行时强门（`NODE_TEST_CONTEXT` + 严格 `true`）与静态守卫（生产入口
 *    源码出现 `statePrep` 即判红）双重约束的出口；
 *  - 再开一个 `transition(..., {statePrep})` 就是**第二条**出口，守卫要跟着扩、口径立刻分叉 ——
 *    那正是本轮要收掉的形态。
 *
 * 所以这里不新增任何 Production 能力：夹具改用既有的显式声明，门禁本身**一点没放宽**。
 */

import { transition, resolveAccept, findGoalFile, loadGoal } from "../ops.ts";

/**
 * 把目标**纯状态准备**到 `delivered`，并以 `statePrep` 显式声明「这是状态准备」。
 *
 * 幂等于出发点：已经在 `review` 时不再补一次 `in_progress → review`（那会被状态机拒绝，
 * 也会把一个「已停待审」的目标无谓地打回执行中）。
 */
export function markDeliveredAsStatePrep(root: string, goal: string, actor = "human:gui"): void {
  const status = String(loadGoal(findGoalFile(root, goal)).meta.status ?? "");
  // 幂等：每一步只在**当前状态确实不是目标状态**时才走（`in_progress → in_progress`
  // 会被状态机判「状态未变化」而抛错，那不是调用方想测的东西）。
  if (status !== "in_progress" && status !== "review") {
    transition(root, goal, "in_progress", { actor });
  }
  // g-693 att-008：**纯状态准备不经过交付门禁**。
  //
  // 此前这里用 `transition(goal, "review")` 走到待审 —— 那是**真实提交意图**的入口，它会问
  // 「这一轮的材料成不成立」。而本 helper 的调用方（g-282 / g-610 / g-272 …）只是要一个
  // `delivered` 的目标来测别的语义（禁解绑 / archive 的 live 门禁 / worktree 清理），它们
  // 既不关心也没准备交付材料（候选恒等于基线是常态），走真门禁会被如实判「材料不成立」。
  //
  // 现在改用**既有**的显式出口 `resolveAccept(..., { statePrep: true })`：它一次完成
  // `in_progress → review → delivered`，且 `statePrep` 声明 `authorized` ⇒ 整段不判交付。
  // 门禁本身一点没放宽：生产入口不存在这条路径（见 `g693-state-prep-guard.test.ts`）。
  resolveAccept(root, goal, { actor: "supervisor:test", verdict: "accept", statePrep: true });
}
