# vLLM-Ascend AI Review 业务与工程双视角看板 (v2)

> **在线交互式看板（支持深浅主题切换 / 五角色视图 / 双视角抽屉）**：
> ### **[https://mock-vllm.github.io/ai-review-dashboard/](https://mock-vllm.github.io/ai-review-dashboard/)**
>
> - **视图 1 · [社区分诊工作台](https://mock-vllm.github.io/ai-review-dashboard/#maintainer)**（面向 `vllm-ascend` Maintainer：高优待指派队列、10 秒快速清理池、同类根因聚类、推荐 Owner 路由）
> - **视图 2 · [质量对齐与坏例闭环](https://mock-vllm.github.io/ai-review-dashboard/#quality)**（面向 `ai-review` 算法/规则开发者：人机一致性矩阵、逐标签改标归因、确定性护栏剥离根因与修复处方、Badcase 工作台）
> - **视图 3 · [工程效能与成本剖析](https://mock-vllm.github.io/ai-review-dashboard/#engineering)**（面向 `ai-review` 系统工程开发者：阶段耗时拆解、Token 成本结构、长尾高耗异常单、历史故障分类）
> - **视图 4 · [阶段准入门禁与社区 ROI](https://mock-vllm.github.io/ai-review-dashboard/#governance)**（面向社区 TC 与汇报：三阶段准入红绿灯 + 基于 `vllm-ascend` 近 90 天 722 单真实基线的月度成本/工时测算器）
> - **视图 5 · [黄金验证集与回归基准](https://mock-vllm.github.io/ai-review-dashboard/#dataset)**（面向算法回归评测：沉淀 `/sieve good` 标杆基线与 `/sieve bad` / `partial` 错题集，追踪跨版本保真率、退化告警与修复转正进度，并支持一键导出验证集 JSON）

- **最近自动刷新**：`2026-12-20 11:13 UTC+8`（GitHub Actions 每 4 小时自动采集并部署）
- **数据源**：服务仓 [`mock-vllm/ai-review-service`](https://github.com/mock-vllm/ai-review-service) · 目标仓 [`mock-vllm/mock-vllm-ascend`](https://github.com/mock-vllm/mock-vllm-ascend) · 社区基线 `vllm-project/vllm-ascend` (90d / 722 closed issues)

![核心指标总览](./assets/kpi-cards.svg)

![分布与成本趋势](./assets/distributions.svg)

## 阶段准入门禁快照

| 维度 | 门禁指标 | 目标阈值 | 当前实测 | 状态 | 说明 |
|---|---|---|---|---|---|
| **安全红线** | **安全边界与权限越界数** | `= 0` | **0** | `PASS` | 安全单绝不标 actionable、不删人工标签、不自动执行关单 |
| **安全红线** | **误关单建议冲突数 (False Close)** | `= 0` | **0** | `PASS` | AI 建议 close 但人工最终合入 PR 或按有效缺陷结单的冲突数 |
| **业务信任度** | **Maintainer 改标率 (Override)** | `<= 20%` | **0% (0/289)** | `PASS` | 对比 Bot 写入的白名单标签与仓库当前人工修订后的差异率 |
| **业务信任度** | **证据确定性核验通过率** | `>= 90%` | **94.4% (1456/1542)** | `PASS` | 当前 6 条被剥离证据已定位为只读命令白名单与镜像仓名差异（见页面 2） |
| **业务信任度** | **Phase 2 真实发布验证样本量** | `>= 30 单晋级 Phase 3` | **289 / 30 单 (含 290 单总样本)** | `PASS` | 晋级受控自动分流前需在目标仓积累 >=30 单真实人工仲裁样本 |
| **工程与成本 SLA** | **7d 端到端运行成功率** | `>= 95%` | **76.6% (292/381)** | `FAIL` | 统计近 7 天 381 次正式运行（历史调测期全部运行见页面 3） |
| **工程与成本 SLA** | **P95 诊断首响延迟** | `<= 15m (SLO 30m)` | **15.8 min** | `WARN` | 从触发工作流到完成代码检出、多轮取证与确定性校验的端到端 P95 |
| **工程与成本 SLA** | **单次评审中位成本 & 缓存命中** | `<= $0.80 & Cache >= 80%` | **$0.60 (Cache 89.3%)** | `PASS` | 下一步拆分精简 Issue/PR Schema 后预计单次可压降至 $0.30~$0.35 |

## 本地更新与预览

```bash
# 拉取最新 Actions 产物、目标仓 Backlog 与人机标签差异
GH_TOKEN=$(gh auth token) node scripts/collect.mjs

# 重新生成 docs/index.html、SVG 图表与 README
node scripts/render.mjs
```
