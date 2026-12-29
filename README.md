# vLLM-Ascend AI Review 看板

> **在线交互式看板（支持深浅主题切换 / 5 视图聚焦导航 / 侧滑详情抽屉）**：
> ### **[https://mock-vllm.github.io/ai-review-dashboard/](https://mock-vllm.github.io/ai-review-dashboard/)**
>
> - **1. [总览](https://mock-vllm.github.io/ai-review-dashboard/#overview)**：核心大盘指标、Top 10 责任田积压、分流去向分布与业务验收覆盖进度
> - **2. [Area 积压](https://mock-vllm.github.io/ai-review-dashboard/#areas)**：18 个 `area:*` 责任田积压结构（堆积排行 + 右侧下钻 / 卡片矩阵切换）
> - **3. [工单明细](https://mock-vllm.github.io/ai-review-dashboard/#issues)**：紧凑单行工单表、多维筛选、CSV 导出与右侧源码证据抽屉
> - **4. [质量与回归](https://mock-vllm.github.io/ai-review-dashboard/#quality)**：业务验收准确率、黄金验证集与 Badcase 回归闭环、人机一致性与逐标签改标统计
> - **5. [成本与效能](https://mock-vllm.github.io/ai-review-dashboard/#cost)**：耗时阶段拆解、Token 构成与单价、交互式月度预算/ROI 测算器、高耗异常单与 Actions 运行流水

- **最近自动刷新**：`2026-12-29 10:51 UTC+8`（GitHub Actions 每 4 小时自动采集并部署）
- **数据源**：服务仓 [`mock-vllm/ai-review-service`](https://github.com/mock-vllm/ai-review-service) · 目标仓 [`mock-vllm/mock-vllm-ascend`](https://github.com/mock-vllm/mock-vllm-ascend)

![核心指标总览](./assets/kpi-cards.svg)

![分布与成本趋势](./assets/distributions.svg)

## 阶段准入门禁快照

| 维度 | 门禁指标 | 目标阈值 | 当前实测 | 状态 | 说明 |
|---|---|---|---|---|---|
| **安全红线** | **安全边界与权限越界数** | `= 0` | **0** | `PASS` | 安全单绝不标 actionable、不删人工标签、不自动执行关单 |
| **安全红线** | **误关单建议冲突数 (False Close)** | `= 0` | **0** | `PASS` | AI 建议 close 但人工最终合入 PR 或按有效缺陷结单的冲突数 |
| **业务信任度** | **Maintainer 改标率 (Override)** | `<= 20%` | **0% (0/419)** | `PASS` | 对比 Bot 写入的白名单标签与仓库当前人工修订后的差异率 |
| **业务信任度** | **证据确定性核验通过率** | `>= 90%` | **94.8% (3935/4151)** | `PASS` | 当前 6 条被剥离证据已定位为只读命令白名单与镜像仓名差异（见页面 2） |
| **业务信任度** | **Phase 2 真实发布验证样本量** | `>= 30 单晋级 Phase 3` | **419 / 30 单 (含 438 单总样本)** | `PASS` | 晋级受控自动分流前需在目标仓积累 >=30 单真实人工仲裁样本 |
| **工程与成本 SLA** | **7d 端到端运行成功率** | `>= 95%` | **100% (116/116)** | `PASS` | 统计近 7 天 116 次正式运行（历史调测期全部运行见页面 3） |
| **工程与成本 SLA** | **P95 诊断首响延迟** | `<= 15m (SLO 30m)` | **9.2 min** | `PASS` | 从触发工作流到完成代码检出、多轮取证与确定性校验的端到端 P95 |
| **工程与成本 SLA** | **单次评审中位成本 & 缓存命中** | `<= $0.80 & Cache >= 80%` | **$0.66 (Cache 89.9%)** | `PASS` | 下一步拆分精简 Issue/PR Schema 后预计单次可压降至 $0.30~$0.35 |

## 本地更新与预览

```bash
# 拉取最新 Actions 产物、目标仓 Backlog 与人机标签差异
GH_TOKEN=$(gh auth token) node scripts/collect.mjs

# 重新生成 docs/index.html、SVG 图表与 README
node scripts/render.mjs
```
