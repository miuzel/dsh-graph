# DSH 0.4.0 宿主兼容适配记录（g-747）

> 面向维护者与升级用户。本文记录 **0.4.0-alpha.1** 上的适配点与实测边界；当前声明区间
> 真源是 `dsh-graph-host/package.json` 的 `engines.dsh`（`>=0.3.0 <0.5.0-0`），
> 历史移除清单见 [host-compat-v0.25.0.md](host-compat-v0.25.0.md)。

## 1. 结论先说

| 项 | 0.3.x 参考栈 | 0.4.x 线 |
| --- | --- | --- |
| 实测版本 | `0.3.0-rc.4`（**声明区间内需 `allow-version` 豁免的预发布**） | `0.4.0-alpha.1` |
| 区间判定（宿主真实 semver） | `0.3.0-rc.4 < 0.3.0` ⇒ 不满足 `>=0.3.0`（`allow-version` 后安装/启动/派发通过） | 满足 `>=0.3.0 <0.5.0-0` |
| 可续轮 provider 能力 | `continuable === true` 布尔位（0.3.0 线起） | 同形 |
| `startActivation` spec | 扁平 spec + `delivery: "parent"` | 同形 |
| `SessionStore` | `dsh-session-store` 独立包（0.4 起拆出） | 同 |
| `sessionData` | `dsh-session-data-persisted` 的 `PersistedSessionDataService`（0.4 投影需要） | 同 |
| `SystemPrompt` 构造 | `SystemPrompt.Config({})`（0.4 需要 resolved config） | 同 |

## 2. 适配点（只走能力探测，无版本硬分支）

- 可续轮 provider：`probeContinuableProvider` 用二条件并集
  `continuable === true || typeof provider?.prepareContinuable === "function"`，
  0.3.x / 0.4.x 共用同一条判定。
- 派发：`startSubagentCompat` 透传扁平 spec `{ provider, label, parent, prompt, signal, delivery: "parent" }`。
- 测试夹具：按包存在探测 `dsh-session-store` / `dsh-session-data-persisted`，两线共用同一夹具。

## 3. 实测边界与未验证点

- `0.3.0-rc.4` 是预发布：宿主 `semver.satisfies(v, ">=0.3.0 <0.5.0-0", { includePrerelease: true })`
  对 `0.3.0-rc.4` 返回 `false`（`0.3.0-rc.4 < 0.3.0`）。安装期会被拒，需
  `dsh plugin allow-version dsh-graph@<v> --dsh-version 0.3.0-rc.4 --accept-risk` 后重试。
  这是宿主真实语义，**不是**本插件的缺陷。
- 两个 profile 上「真实 owner cookie HTTP」用例因宿主不公开 BrowserAuth mint 面而 fail-closed
  （点名缺口，非静默跳过）。
- 声明区间不等于逐版验证：未逐版实测的版本均 UNVERIFIED。
