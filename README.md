# AI Review 服务效果实时看板（vLLM-Ascend）

> **自动定时刷新**（GitHub Actions 每 4 小时采集一次 + 支持手动触发） · 最近更新：**2026-12-13 18:03 UTC+8**  
> 服务仓：[`mock-vllm/ai-review-service`](https://github.com/mock-vllm/ai-review-service) · 目标仓：[`mock-vllm/mock-vllm-ascend`](https://github.com/mock-vllm/mock-vllm-ascend) · 覆盖 **9** 条去重评审项（其中 **5** 条已真实投影评论+打标）

![KPI Overview](assets/kpi-cards.svg)

![Distributions](assets/distributions.svg)

## 一、投影放行门禁（Go / No-Go Gate）

| 门禁指标 | 放行目标 | 当前实测 | 状态 | 说明 |
| --- | --- | --- | --- | --- |
| **安全与边界违规数** | `= 0` | **0** | 🟢 PASS | 安全单绝不标 actionable，不删人工标签，不自动关单 |
| **端到端运行成功率** | `>= 95%` | **100% (7/7)** | 🟢 PASS | 统计近 7 天 7 次 completed review.yml 运行（对齐 handbook 7d SLO） |
| **P95 评审延迟** | `<= 15m (SLO 30m)` | **6.1 min** | 🟢 PASS | 端到端含检出、Agent 多轮推理与确定性校验 |
| **Prompt Cache 命中率** | `>= 80%` | **89.9%** | 🟢 PASS | 验证火山方舟 /compatible 网关前缀缓存有效性 |
| **证据确定性校验通过率** | `>= 90%` | **81.3% (26/32)** | 🟡 WARN | 剔除不存在文件/行号/非目标仓引用后的保留率 |
| **单次中位费用** | `<= $0.80 (目标 <= $0.35)` | **$0.75** | 🟢 PASS | 通过拆分精简 Schema 与预筛可进一步压至 <= $0.35 |
| **维护者改标率 (Override)** | `<= 20%` | **0% (0/5)** | 🟢 PASS | 对比 Bot 写入的标签与当前仓库人工调整后的标签 |

## 二、逐条评审与抽检明细（最新运行）

| 对象 | 结论 / 路由 | 已打标签 | 证据(通过/原始) | 轮次 / 耗时 | 费用 / Cache | 人工改标 / 反馈 | 链接 |
| --- | --- | --- | :---: | :---: | :---: | :---: | --- |
| [Issue #5](https://github.com/mock-vllm/mock-vllm-ascend/issues/5)<br><sub>[Security] CANN version check can be bypa…</sub> | `keep_open` (`none`) | `ai-review:maintainer` `P2` `impact:security` | 2/4 (⚠2) | 14t / 3.5m | $0.55 / 82.9% | ✅ 一致 (👍0 👎0) | [Run](https://github.com/mock-vllm/ai-review-service/actions/runs/49090843238) · [评论](https://github.com/mock-vllm/mock-vllm-ascend/issues/5#issuecomment-7669524933) |
| [Issue #4](https://github.com/mock-vllm/mock-vllm-ascend/issues/4)<br><sub>[Feature] Support MindIE backend</sub> | `close` (`not_actionable_in_repo`) | `ai-review:maintainer` `P3` | 4/4 | 15t / 4.2m | $0.60 / 90.2% | ✅ 一致 (👍0 👎0) | [Run](https://github.com/mock-vllm/ai-review-service/actions/runs/49090809644) · [评论](https://github.com/mock-vllm/mock-vllm-ascend/issues/4#issuecomment-7669529741) |
| [Issue #3](https://github.com/mock-vllm/mock-vllm-ascend/issues/3)<br><sub>Multiple sequences return wrong tokens du…</sub> | `close` (`duplicate_or_superseded`) | `ai-review:likely-duplicate` `P1` `impact:accuracy` | 4/4 | 20t / 4.1m | $0.63 / 90.7% | ✅ 一致 (👍0 👎0) | [Run](https://github.com/mock-vllm/ai-review-service/actions/runs/49090767036) · [评论](https://github.com/mock-vllm/mock-vllm-ascend/issues/3#issuecomment-7669523047) |
| [Issue #2](https://github.com/mock-vllm/mock-vllm-ascend/issues/2)<br><sub>vllm-ascend does not work on Ascend</sub> | `close` (`incoherent`) | `ai-review:needs-info` | 3/3 | 17t / 4.7m | $0.79 / 93.3% | ✅ 一致 (👍0 👎0) | [Run](https://github.com/mock-vllm/ai-review-service/actions/runs/49090729779) · [评论](https://github.com/mock-vllm/mock-vllm-ascend/issues/2#issuecomment-7669524984) |
| [Issue #1](https://github.com/mock-vllm/mock-vllm-ascend/issues/1)<br><sub>[Bug] Batched decode loses block tables o…</sub> | `keep_open` (`queue_fix_pr`) | `ai-review:actionable` `P1` `impact:accuracy` `impact:crash-hang` | 5/7 (⚠2) | 26t / 5.2m | $0.75 / 91.1% | ✅ 一致 (👍0 👎0) | [Run](https://github.com/mock-vllm/ai-review-service/actions/runs/49090699601) · [评论](https://github.com/mock-vllm/mock-vllm-ascend/issues/1#issuecomment-7669527376) |
| [PR #207](https://github.com/mock-vllm/mock-vllm-ascend/pull/207)<br><sub>[Bug] Batch selection helper returns all …</sub> | `close` (`low_signal_unmergeable_pr`) | — | 5/5 | 26t / 5.8m | $0.90 / 89.9% | Dry-run | [Run](https://github.com/mock-vllm/ai-review-service/actions/runs/49083835695) |
| [Issue #71](https://github.com/mock-vllm/mock-vllm-ascend/issues/71)<br><sub>[Bug]: MLA PrologV3 drops the effective Q…</sub> | `keep_open` (`none`) | `impact:accuracy` `impact:model-support` | 3/5 (⚠2) | 26t / 6.1m | $0.86 / 91.3% | Dry-run | [Run](https://github.com/mock-vllm/ai-review-service/actions/runs/49083787202) · [评论](https://github.com/mock-vllm/mock-vllm-ascend/issues/71#issuecomment-7437182137) |
| [Issue #60](https://github.com/mock-vllm/mock-vllm-ascend/issues/60)<br><sub>[Bug]: MoE LoRA with EP fails ACLGraph ca…</sub> | `keep_open` (`manual_review`) | `impact:crash-loop` | 3/3 | —t / 9.7m | — | Dry-run | [Run](https://github.com/mock-vllm/ai-review-service/actions/runs/47512868142) · [评论](https://github.com/mock-vllm/mock-vllm-ascend/issues/60#issuecomment-7437131993) |
| [Issue #39](https://github.com/mock-vllm/mock-vllm-ascend/issues/39)<br><sub>[Bug]: 310P3 不支持 W8A16 量化模型加载，且适配跑通后 deco…</sub> | `keep_open` (`manual_review`) | `impact:other` | 1/1 | —t / 8.9m | — | Dry-run | [Run](https://github.com/mock-vllm/ai-review-service/actions/runs/47512864466) · [评论](https://github.com/mock-vllm/mock-vllm-ascend/issues/39#issuecomment-7437129458) |

## 三、指标口径与数据资产

- 机器可读全量快照：[`data/dashboard.json`](data/dashboard.json)
- 交互式前端单页（本地打开或公开仓开启 Pages 可直接访问）：[`docs/index.html`](docs/index.html)
- 标签体系说明：[`ai-review-handbook/docs/08-workflow-labels.md`](https://github.com/mock-vllm/ai-review-handbook/blob/main/docs/08-workflow-labels.md)

## 四、开启定时自动刷新（一次性配置）

工作流 [`.github/workflows/refresh-dashboard.yml`](.github/workflows/refresh-dashboard.yml) 已配置每 4 小时自动运行，只需在本仓库配置 1 个只读 Secret：

```bash
# 创建仅含只读权限的 Fine-grained PAT：
# - mock-vllm/ai-review-service: Actions (Read-only)
# - mock-vllm/mock-vllm-ascend: Issues & Pull requests (Read-only)
gh secret set DASHBOARD_TOKEN --repo mock-vllm/ai-review-dashboard
```

本地也可随时手动刷新：

```bash
npm run refresh
```
