import { test } from 'node:test';
import assert from 'node:assert/strict';
import { probeContinuableProvider } from '../../dist/index.js';

// g-627：宿主下限 >=0.2.2-rc.1，`subagents.list()`（provider 枚举）已删除 ⇒ 只保留具名查询。
// 明确保留：缺 API / 查询抛错 / 两个默认名都无能力 ⇒ 一律「不可确认」（provider=null + 可读 error）。
//
// g-664：可续轮能力的**形状**跨版本改名 ⇒ 探针改为**二条件并集**（不按宿主版本分流）：
//   · `0.2.x` 线：`prepareContinuable()` 方法；
//   · `0.3.0` 线起（`0.3.0-rc.1` 实测）：`continuable === true` 布尔位。
const ready = { prepareContinuable() {} };
/** `0.3.0` 线起的可续轮 provider 形状（`continuable: true`，全工程已无 `prepareContinuable`）。 */
const continuableFlag = { continuable: true };

test('具名查询命中 spawn / fork（默认 provider 名固定）', () => {
  for (const name of ['spawn', 'fork']) {
    assert.equal(probeContinuableProvider({ getProvider: (n: string) => n === name ? ready : undefined }).provider, name);
  }
});

// g-664 判据 1：`0.3.0` 线的 `continuable === true` 必须被认出（F1 修复点；修复前恒为 null）
test('g-664：continuable === true 形状（0.3.0 线）被认出，spawn / fork 均可', () => {
  for (const name of ['spawn', 'fork']) {
    const subagents = { getProvider: (n: string) => n === name ? continuableFlag : undefined };
    assert.equal(probeContinuableProvider(subagents).provider, name, `${name} 的 continuable:true 必须被认出`);
  }
});

// g-664 判据 2：`0.2.x` 线的原有 `prepareContinuable` 路径**不破**（同一分支，无版本分流）
test('g-664：0.2.x 形状（prepareContinuable）与 0.3.x 形状走同一判据，互不影响', () => {
  const mixed = { getProvider: (n: string) => n === 'spawn' ? ready : n === 'fork' ? continuableFlag : undefined };
  assert.equal(probeContinuableProvider(mixed).provider, 'spawn', '两者都可用时仍按 spawn 优先');
  const onlyForkContinuable = { getProvider: (n: string) => n === 'fork' ? continuableFlag : undefined };
  assert.equal(probeContinuableProvider(onlyForkContinuable).provider, 'fork', 'spawn 无能力时回落到 fork');
});

// g-664 判据 1（**负向用例**）：并入 `start` 会放宽语义 ⇒ 必须被拒绝。
// 宿主 `dsh-subagent` 对「仅实现 start」的 provider 走 `manager.startExternal`（外部一次性），
// 传 `spec.childId` 直接抛 `UNSUPPORTED_CAPABILITY`，且**不可续轮**。
test('g-664 负向：仅含 start() 的非 continuable provider 必须被拒绝（严禁并入 start）', () => {
  const startOnly = { start() {} };
  for (const name of ['spawn', 'fork']) {
    const subagents = { getProvider: (n: string) => n === name ? startOnly : undefined };
    const result = probeContinuableProvider(subagents);
    assert.equal(result.provider, null, `仅含 start() 的 ${name} provider 不得被判为可用（并入 start 即放宽语义）`);
    assert.match(result.error, /无可用默认 subagent provider/);
  }
  // 与可续轮形状共存时，start 也不能拉低/抬高判定：continuable 仍在则仍认出
  const withStart = { start() {}, continuable: true };
  assert.equal(probeContinuableProvider({ getProvider: () => withStart }).provider, 'spawn');
  // `continuable` 明确为 false（即便带 start）⇒ 同样拒绝，不得被真值性误判
  const disabled = { start() {}, continuable: false };
  assert.equal(probeContinuableProvider({ getProvider: () => disabled }).provider, null, 'continuable:false + start 必须拒绝');
  // `prepareContinuable` 存在但非函数（旧形状残缺）⇒ 不得误判为可用
  const brokenShape = { prepareContinuable: true };
  assert.equal(probeContinuableProvider({ getProvider: () => brokenShape }).provider, null, 'prepareContinuable 非函数必须拒绝');
});

test('两个默认名都无 prepareContinuable ⇒ 不可确认，且如实说明自定义 provider 无法枚举', () => {
  // 负向对照：即便宿主**还**带着 list()（旧开集的枚举 API），也不得再读它
  const legacy = { list: () => ['custom'], getProvider: () => undefined };
  assert.equal(probeContinuableProvider(legacy).provider, null);
  assert.match(probeContinuableProvider({ getProvider: () => undefined }).error, /自定义 provider 无法枚举/);
});

test('list() 枚举分支已删除：只有 list() 没有 getProvider 的宿主判为不可确认', () => {
  const only = { list: () => ['custom'], getProvider: undefined };
  assert.equal(probeContinuableProvider(only as any).provider, null);
  assert.match(probeContinuableProvider(only as any).error, /API 不可用/);
});

test('缺 API 与查询异常仍是 unknown（fail-closed，不猜）', () => {
  assert.match(probeContinuableProvider({}).error, /API 不可用/);
  assert.match(probeContinuableProvider({ getProvider: () => { throw Error('boom'); } }).error, /查询异常.*boom/);
  // 宿主若仍带 list()，其异常也绝不能影响具名查询结果
  assert.equal(probeContinuableProvider({ list: () => { throw Error('bad list'); }, getProvider: () => ready }).provider, 'spawn');
});
