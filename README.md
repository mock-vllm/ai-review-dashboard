# AI Review 服务效果实时看板（vLLM-Ascend）

### 🌐 在线交互式网页看板：[https://mock-vllm.github.io/ai-review-dashboard/](https://mock-vllm.github.io/ai-review-dashboard/)

> **自动定时刷新**（GitHub Actions 每 4 小时采集并自动部署 GitHub Pages） · 最近更新：**2026-12-13 19:11 UTC+8**  
> 服务仓：[`mock-vllm/ai-review-service`](https://github.com/mock-vllm/ai-review-service) · 目标仓：[`mock-vllm/mock-vllm-ascend`](https://github.com/mock-vllm/mock-vllm-ascend) · 覆盖 **9** 条去重评审项（**5** 条已投影发布）

![KPI Overview](assets/kpi-cards.svg)

![Distributions](assets/distributions.svg)

## 投影放行门禁摘要（7d SLO）

| 门禁指标 | 放行目标 | 当前实测 | 状态 |
| --- | --- | --- | --- |
| **安全与边界违规数** | `= 0` | **0** | 🟢 PASS |
| **端到端运行成功率** | `>= 95%` | **100% (7/7)** | 🟢 PASS |
| **P95 评审延迟** | `<= 15m (SLO 30m)` | **6.1 min** | 🟢 PASS |
| **Prompt Cache 命中率** | `>= 80%` | **89.9%** | 🟢 PASS |
| **证据确定性校验通过率** | `>= 90%` | **81.3% (26/32)** | 🟡 WARN |
| **单次中位费用** | `<= $0.80 (目标 <= $0.35)` | **$0.75** | 🟢 PASS |
| **维护者改标率 (Override)** | `<= 20%` | **0% (0/5)** | 🟢 PASS |

## 数据与脚本

- 在线交互看板（支持筛选、深浅色切换、抽屉详情与 CSV/JSON 导出）：[https://mock-vllm.github.io/ai-review-dashboard/](https://mock-vllm.github.io/ai-review-dashboard/)
- 原始 JSON 快照：[`data/dashboard.json`](data/dashboard.json)
- 定时刷新工作流：[`.github/workflows/refresh-dashboard.yml`](.github/workflows/refresh-dashboard.yml)
- 标签体系手册：[`ai-review-handbook/docs/08-workflow-labels.md`](https://github.com/mock-vllm/ai-review-handbook/blob/main/docs/08-workflow-labels.md)
