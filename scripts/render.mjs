#!/usr/bin/env node
/**
 * Render `data/dashboard.json` (v3) into:
 *  - `docs/index.html`           (Focused 5-Tab Interactive Web Dashboard for GitHub Pages)
 *  - `docs/dashboard.json`       (Public JSON snapshot for direct fetch/export)
 *  - `docs/golden-dataset.json`  (Golden benchmark & badcase dataset snapshot)
 *  - `assets/kpi-cards.svg`      (Vector KPI banner for README)
 *  - `assets/distributions.svg`  (2-panel vector chart for README)
 *  - `README.md`                 (Landing page linking to the 5 views on GitHub Pages)
 *
 * Zero external CDN or npm dependencies — instant load in any network/projector environment.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DATA_PATH = join(ROOT, "data", "dashboard.json");
const ASSETS_DIR = join(ROOT, "assets");
const DOCS_DIR = join(ROOT, "docs");
const PAGES_URL = "https://mock-vllm.github.io/ai-review-dashboard/";

function escXml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escMd(s) {
  return String(s ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function formatCst(iso) {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return String(iso ?? "");
  const cst = new Date(dt.getTime() + 8 * 3600 * 1000);
  return `${cst.toISOString().slice(0, 16).replace("T", " ")} UTC+8`;
}

function renderKpiSvg(data) {
  const k = data.kpis || {};
  const mv = data.maintainerView?.backlog || {};
  const es = data.qualityView?.evalScorecard || {};
  const ds = data.datasetView?.summary || {};
  const cards = [
    {
      label: "已评审 Open 积压",
      value: `${mv.reviewedOpenCount ?? k.uniqueItemsReviewed ?? 0}`,
      sub: `高危 P0/P1 · ${mv.urgentOpenCount ?? 0} 单`,
      accent: "#1e40af",
    },
    {
      label: "业务验收准确率",
      value: es.ratedCount ? `${es.strictAccuracyPct ?? 0}%` : "待收集",
      sub: `👍 ${es.accurateCount ?? 0} · 👎 ${es.inaccurateCount ?? 0} (已评 ${es.ratedCount ?? 0})`,
      accent: "#10b981",
    },
    {
      label: "黄金集回归",
      value: `${(ds.goodPassCount ?? 0) + (ds.badFixedCount ?? 0)}/${ds.totalCases ?? 0}`,
      sub: `Good ${ds.goodPassRate ?? 0}% · Bad修 ${ds.badFixRate ?? 0}%`,
      accent: "#10b981",
    },
    {
      label: "证据源码核验率",
      value: `${k.evidenceValidRate ?? 0}%`,
      sub: `${k.totalVerifiedEvidence ?? 0}/${k.totalRawEvidence ?? 0} 条通过`,
      accent: (k.evidenceValidRate ?? 0) >= 90 ? "#10b981" : "#d97706",
    },
    {
      label: "评审中位 / P95",
      value: k.medianLatencySec ? `${(k.medianLatencySec / 60).toFixed(1)}m` : "N/A",
      sub: k.p95LatencySec ? `P95 ${(k.p95LatencySec / 60).toFixed(1)}m` : "SLO <= 15m",
      accent: "#1e40af",
    },
    {
      label: "单次成本 / Cache",
      value: k.medianCostUsd != null ? `$${k.medianCostUsd.toFixed(2)}` : "N/A",
      sub: k.avgCacheHitRate != null ? `Cache ${k.avgCacheHitRate}% · ${k.avgTurns}t` : "-",
      accent: "#10b981",
    },
  ];

  const cardW = 172;
  const gap = 12;
  const padX = 16;
  const width = padX * 2 + cards.length * cardW + (cards.length - 1) * gap;
  const height = 148;

  const cardSvgs = cards
    .map((c, idx) => {
      const x = padX + idx * (cardW + gap);
      return `
  <g transform="translate(${x}, 18)">
    <rect width="${cardW}" height="112" rx="12" fill="#ffffff" stroke="#e5e7eb" stroke-width="1"/>
    <circle cx="20" cy="26" r="4" fill="${c.accent}"/>
    <text x="30" y="30" fill="#64748b" font-size="11.5" font-weight="500">${escXml(c.label)}</text>
    <text x="16" y="68" fill="#0f172a" font-size="26" font-weight="700">${escXml(c.value)}</text>
    <text x="16" y="95" fill="#64748b" font-size="11">${escXml(c.sub)}</text>
  </g>`;
    })
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="'Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif">
  <rect width="${width}" height="${height}" rx="12" fill="#f8fafc" stroke="#e5e7eb"/>
  ${cardSvgs}
</svg>
`;
}

function renderDistributionsSvg(data) {
  const width = 1120;
  const height = 340;

  const labelEntries = [
    ...Object.entries(data.distributions?.byRoutingLabel || {}).filter(([k]) => !k.startsWith("(")),
    ...Object.entries(data.distributions?.byImpact || {}),
  ]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 9);

  const maxLabel = Math.max(1, ...labelEntries.map(([, v]) => v));
  const leftBars = labelEntries
    .map(([label, count], idx) => {
      const y = 64 + idx * 28;
      const barW = Math.max(16, Math.round((count / maxLabel) * 230));
      const color = label.startsWith("ai-review:") ? "#1e40af" : "#64748b";
      return `
    <text x="28" y="${y + 13}" fill="#0f172a" font-size="12" font-weight="500">${escXml(label)}</text>
    <rect x="235" y="${y}" width="230" height="14" rx="7" fill="#f1f5f9"/>
    <rect x="235" y="${y}" width="${barW}" height="14" rx="7" fill="${color}"/>
    <text x="${243 + barW}" y="${y + 12}" fill="#0f172a" font-size="12" font-weight="600">${count}</text>`;
    })
    .join("");

  const costItems = (data.items || [])
    .filter((i) => i.costUsd !== null && i.costUsd !== undefined)
    .slice(0, 8)
    .reverse();
  const maxCost = Math.max(1.0, ...costItems.map((i) => i.costUsd || 0));
  const rightBars = costItems
    .map((item, idx) => {
      const y = 64 + idx * 31;
      const barW = Math.max(12, Math.round(((item.costUsd || 0) / maxCost) * 240));
      const color = (item.costUsd || 0) <= 0.7 ? "#10b981" : (item.costUsd || 0) <= 1.0 ? "#1e40af" : "#d97706";
      const tag = `${item.kind === "pr" ? "PR" : "#"} ${item.itemNumber}`;
      const info = `$${(item.costUsd || 0).toFixed(2)} · ${item.numTurns ?? "?"}t`;
      return `
    <text x="584" y="${y + 13}" fill="#0f172a" font-size="12" font-weight="600">${escXml(tag)}</text>
    <rect x="655" y="${y}" width="240" height="16" rx="8" fill="#f1f5f9"/>
    <rect x="655" y="${y}" width="${barW}" height="16" rx="8" fill="${color}"/>
    <text x="908" y="${y + 13}" fill="#64748b" font-size="12" font-weight="500">${escXml(info)}</text>`;
    })
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="'Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif">
  <rect width="${width}" height="${height}" rx="12" fill="#f8fafc" stroke="#e5e7eb"/>
  <rect x="16" y="16" width="532" height="308" rx="12" fill="#ffffff" stroke="#e5e7eb"/>
  <text x="28" y="42" fill="#0f172a" font-size="15" font-weight="600">分诊路由 &amp; 影响面分布</text>
  ${leftBars || '<text x="28" y="90" fill="#64748b" font-size="13">暂无标签数据</text>'}

  <rect x="564" y="16" width="540" height="308" rx="12" fill="#ffffff" stroke="#e5e7eb"/>
  <text x="584" y="42" fill="#0f172a" font-size="15" font-weight="600">单次评审成本与多轮探索趋势 (USD / Turns)</text>
  ${rightBars || '<text x="584" y="90" fill="#64748b" font-size="13">暂无费用遥测数据</text>'}
</svg>
`;
}

function renderReadme(data) {
  const updatedCst = formatCst(data.generatedAt);
  const gateRows = (data.gates || [])
    .map((g) => {
      const icon = g.status === "PASS" ? "PASS" : g.status === "WARN" ? "WARN" : "FAIL";
      return `| **${escMd(g.pillarLabel)}** | **${escMd(g.name)}** | \`${escMd(g.target)}\` | **${escMd(g.actual)}** | \`${icon}\` | ${escMd(g.note)} |`;
    })
    .join("\n");

  return `# vLLM-Ascend AI Review 看板

> **在线交互式看板（支持深浅主题切换 / 5 视图聚焦导航 / 侧滑详情抽屉）**：
> ### **[${PAGES_URL}](${PAGES_URL})**
>
> - **1. [总览](${PAGES_URL}#overview)**：核心大盘指标、Top 10 责任田积压、分流去向分布与业务验收覆盖进度
> - **2. [Area 积压](${PAGES_URL}#areas)**：18 个 \`area:*\` 责任田积压结构（堆积排行 + 右侧下钻 / 卡片矩阵切换）
> - **3. [工单明细](${PAGES_URL}#issues)**：紧凑单行工单表、多维筛选、CSV 导出与右侧源码证据抽屉
> - **4. [质量与回归](${PAGES_URL}#quality)**：业务验收准确率、黄金验证集与 Badcase 回归闭环、人机一致性与逐标签改标统计
> - **5. [成本与效能](${PAGES_URL}#cost)**：耗时阶段拆解、Token 构成与单价、交互式月度预算/ROI 测算器、高耗异常单与 Actions 运行流水

- **最近自动刷新**：\`${updatedCst}\`（GitHub Actions 每 4 小时自动采集并部署）
- **数据源**：服务仓 [\`${data.serviceRepo}\`](https://github.com/${data.serviceRepo}) · 目标仓 [\`${data.targetRepo}\`](https://github.com/${data.targetRepo})

![核心指标总览](./assets/kpi-cards.svg)

![分布与成本趋势](./assets/distributions.svg)

## 阶段准入门禁快照

| 维度 | 门禁指标 | 目标阈值 | 当前实测 | 状态 | 说明 |
|---|---|---|---|---|---|
${gateRows}

## 本地更新与预览

\`\`\`bash
# 拉取最新 Actions 产物、目标仓 Backlog 与人机标签差异
GH_TOKEN=$(gh auth token) node scripts/collect.mjs

# 重新生成 docs/index.html、SVG 图表与 README
node scripts/render.mjs
\`\`\`
`;
}

function renderWebHtml(data) {
  const safeJson = JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");

  return `<!DOCTYPE html>
<html lang="zh-CN" data-theme="light">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>vLLM-Ascend AI Review 看板</title>
  <style>
    :root, [data-theme="light"] {
      --bg: #f8fafc;
      --card: #ffffff;
      --subtle: #f1f5f9;
      --hover: #f8fafc;
      --border: #e2e8f0;
      --border-soft: #eef2f6;
      --fg: #0f172a;
      --muted: #64748b;
      --dim: #94a3b8;

      --primary: #2563eb;
      --primary-fg: #ffffff;
      --primary-soft: rgba(37, 99, 235, 0.10);
      --primary-border: rgba(37, 99, 235, 0.25);
      --link: #2563eb;

      --error: #dc2626;
      --error-soft: rgba(220, 38, 38, 0.10);
      --error-border: rgba(220, 38, 38, 0.25);

      --warning: #d97706;
      --warning-soft: rgba(217, 119, 6, 0.12);
      --warning-border: rgba(217, 119, 6, 0.28);

      --success: #059669;
      --success-soft: rgba(5, 150, 105, 0.10);
      --success-border: rgba(5, 150, 105, 0.26);

      --chart-1: #3b82f6;
      --chart-2: #6366f1;
      --chart-4: #a855f7;
      --shadow: 0 1px 2px rgba(15, 23, 42, 0.05);
      --shadow-drawer: -8px 0 30px rgba(15, 23, 42, 0.14);
      --backdrop: rgba(15, 23, 42, 0.28);
    }

    [data-theme="dark"] {
      --bg: #0b1220;
      --card: #111a2c;
      --subtle: #1a253b;
      --hover: #172236;
      --border: #24324a;
      --border-soft: #1d293e;
      --fg: #f1f5f9;
      --muted: #94a3b8;
      --dim: #64748b;

      --primary: #3b82f6;
      --primary-fg: #ffffff;
      --primary-soft: rgba(59, 130, 246, 0.18);
      --primary-border: rgba(96, 165, 250, 0.34);
      --link: #60a5fa;

      --error: #f87171;
      --error-soft: rgba(239, 68, 68, 0.16);
      --error-border: rgba(248, 113, 113, 0.34);

      --warning: #fbbf24;
      --warning-soft: rgba(245, 158, 11, 0.16);
      --warning-border: rgba(251, 191, 36, 0.32);

      --success: #34d399;
      --success-soft: rgba(16, 185, 129, 0.16);
      --success-border: rgba(52, 211, 153, 0.32);

      --chart-1: #60a5fa;
      --chart-2: #818cf8;
      --chart-4: #c084fc;
      --shadow: 0 1px 2px rgba(0, 0, 0, 0.3);
      --shadow-drawer: -8px 0 32px rgba(0, 0, 0, 0.45);
      --backdrop: rgba(2, 6, 23, 0.55);
    }

    *, *::before, *::after { box-sizing: border-box; }
    html, body {
      margin: 0; padding: 0;
      background: var(--bg); color: var(--fg);
      font-family: 'Inter', ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
      font-size: 13px; line-height: 1.5;
      -webkit-font-smoothing: antialiased;
    }
    a { color: var(--link); text-decoration: none; }
    a:hover { text-decoration: underline; }
    button, input, select { font: inherit; color: inherit; }
    .mono { font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace; }
    .num { font-variant-numeric: tabular-nums; }
    .truncate { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .hidden { display: none !important; }

    /* Top Bar */
    .topbar {
      position: sticky; top: 0; z-index: 30;
      background: var(--card); border-bottom: 1px solid var(--border);
    }
    .topbar-inner {
      max-width: 1320px; margin: 0 auto; padding: 0 20px;
      height: 54px; display: flex; align-items: center; justify-content: space-between; gap: 12px;
    }
    .brand { display: flex; align-items: center; gap: 8px; min-width: 0; flex-shrink: 0; }
    .brand-dot { width: 9px; height: 9px; border-radius: 999px; background: var(--primary); flex-shrink: 0; }
    .brand-title { font-weight: 650; font-size: 14px; letter-spacing: -0.01em; }
    .brand-repo {
      font-size: 12px; color: var(--muted); background: var(--subtle);
      border: 1px solid var(--border); padding: 1px 7px; border-radius: 5px;
    }
    .nav-tabs {
      display: flex; align-items: center; gap: 4px;
      overflow-x: auto; white-space: nowrap; scrollbar-width: none;
    }
    .nav-tabs::-webkit-scrollbar { display: none; }
    .tab-btn {
      display: inline-flex; align-items: center; gap: 6px;
      padding: 6px 11px; border-radius: 6px; border: 1px solid transparent;
      background: transparent; color: var(--muted);
      font-size: 12.5px; font-weight: 500; cursor: pointer; transition: 120ms ease;
    }
    .tab-btn:hover { color: var(--fg); background: var(--subtle); }
    .tab-btn.active { background: var(--primary); color: var(--primary-fg); border-color: var(--primary); }
    .tab-pill {
      font-size: 11px; padding: 0 6px; border-radius: 999px;
      background: var(--subtle); color: var(--fg); font-variant-numeric: tabular-nums;
    }
    .tab-btn.active .tab-pill { background: rgba(255,255,255,0.22); color: #fff; }
    .top-actions { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
    .updated-text { font-size: 12px; color: var(--muted); }
    .icon-btn {
      display: inline-flex; align-items: center; justify-content: center; gap: 5px;
      height: 30px; padding: 0 9px; border-radius: 6px;
      background: var(--bg); border: 1px solid var(--border); color: var(--fg);
      font-size: 12px; cursor: pointer; transition: 120ms ease;
    }
    .icon-btn:hover { border-color: var(--primary); color: var(--primary); }

    /* Main Layout */
    .container { max-width: 1320px; margin: 0 auto; padding: 18px 20px 44px; }
    .stack { display: flex; flex-direction: column; gap: 16px; }
    .grid-4 { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
    .grid-3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
    .grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
    .grid-12 { display: grid; grid-template-columns: repeat(12, minmax(0, 1fr)); gap: 16px; align-items: start; }
    .span-7 { grid-column: span 7; min-width: 0; }
    .span-5 { grid-column: span 5; min-width: 0; }
    .card-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }

    /* Surfaces */
    .card {
      background: var(--card); border: 1px solid var(--border);
      border-radius: 10px; box-shadow: var(--shadow);
    }
    .card-pad { padding: 16px; }
    .card-head {
      padding: 11px 16px; border-bottom: 1px solid var(--border-soft);
      display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
    }
    .card-title { font-size: 13.5px; font-weight: 600; margin: 0; }
    .card-meta { font-size: 12px; color: var(--muted); }

    /* KPI Cards */
    .kpi-card {
      background: var(--card); border: 1px solid var(--border);
      border-radius: 10px; padding: 14px 16px; box-shadow: var(--shadow);
    }
    .kpi-label { font-size: 12px; color: var(--muted); }
    .kpi-row { display: flex; align-items: baseline; gap: 8px; margin-top: 5px; flex-wrap: wrap; }
    .kpi-val { font-size: 24px; font-weight: 700; letter-spacing: -0.02em; line-height: 1.15; }
    .kpi-tag { font-size: 12px; color: var(--muted); }
    .kpi-foot { font-size: 12px; color: var(--muted); margin-top: 6px; }

    /* Compact Metric Strip */
    .strip-card {
      background: var(--card); border: 1px solid var(--border);
      border-radius: 10px; padding: 12px 15px;
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
    }
    .strip-val { font-size: 21px; font-weight: 700; line-height: 1.15; margin-top: 2px; }

    /* Toolbar & Controls */
    .toolbar {
      background: var(--card); border: 1px solid var(--border);
      border-radius: 10px; padding: 10px 14px;
      display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
    }
    .pill-group { display: flex; align-items: center; gap: 6px; overflow-x: auto; white-space: nowrap; }
    .pill-btn {
      padding: 4px 10px; border-radius: 6px; border: 1px solid var(--border);
      background: var(--bg); color: var(--muted); font-size: 12px; cursor: pointer; transition: 120ms ease;
    }
    .pill-btn:hover { color: var(--fg); border-color: var(--primary); }
    .pill-btn.active { background: var(--primary); color: var(--primary-fg); border-color: var(--primary); }
    .seg-group { display: inline-flex; border: 1px solid var(--border); border-radius: 6px; overflow: hidden; }
    .seg-btn {
      padding: 4px 10px; border: 0; background: var(--bg); color: var(--muted);
      font-size: 12px; cursor: pointer;
    }
    .seg-btn.active { background: var(--primary); color: var(--primary-fg); }
    .ctrl-input, .ctrl-select {
      height: 30px; padding: 0 9px; border-radius: 6px;
      background: var(--bg); border: 1px solid var(--border); color: var(--fg); font-size: 12px;
    }
    .ctrl-input { min-width: 190px; flex: 1; max-width: 320px; }
    .ctrl-check {
      display: inline-flex; align-items: center; gap: 5px;
      font-size: 12px; color: var(--muted); cursor: pointer; user-select: none;
    }

    /* Badges & Status Colors */
    .c-error { color: var(--error); }
    .c-warn { color: var(--warning); }
    .c-good { color: var(--success); }
    .c-muted { color: var(--muted); }
    .badge {
      display: inline-flex; align-items: center; gap: 4px;
      padding: 1px 7px; border-radius: 5px; font-size: 11.5px; font-weight: 500;
      border: 1px solid transparent; white-space: nowrap;
    }
    .b-neutral { background: var(--subtle); color: var(--muted); }
    .b-primary { background: var(--primary-soft); color: var(--primary); border-color: var(--primary-border); }
    .b-error { background: var(--error-soft); color: var(--error); border-color: var(--error-border); }
    .b-warn { background: var(--warning-soft); color: var(--warning); border-color: var(--warning-border); }
    .b-good { background: var(--success-soft); color: var(--success); border-color: var(--success-border); }

    /* Stacked Bars & Legends */
    .stack-bar {
      width: 100%; height: 11px; border-radius: 4px;
      background: var(--subtle); overflow: hidden; display: flex;
    }
    .stack-bar.sm { height: 8px; }
    .stack-bar.lg { height: 15px; border-radius: 5px; }
    .seg-high { background: var(--error); height: 100%; }
    .seg-act { background: var(--chart-1); height: 100%; }
    .seg-wait { background: var(--warning); height: 100%; }
    .seg-fast { background: var(--success); height: 100%; }
    .seg-c2 { background: var(--chart-2); height: 100%; }
    .seg-c4 { background: var(--chart-4); height: 100%; }
    .legend { display: flex; flex-wrap: wrap; gap: 12px; font-size: 12px; color: var(--muted); }
    .legend-item { display: inline-flex; align-items: center; gap: 5px; }
    .swatch { width: 9px; height: 9px; border-radius: 2px; display: inline-block; }

    /* Tables */
    .table-wrap { width: 100%; overflow-x: auto; }
    table.tbl { width: 100%; border-collapse: collapse; font-size: 12.5px; }
    table.tbl th {
      text-align: left; font-weight: 500; color: var(--muted);
      padding: 8px 10px; border-bottom: 1px solid var(--border-soft); white-space: nowrap;
    }
    table.tbl td {
      padding: 9px 10px; border-bottom: 1px solid var(--border-soft); vertical-align: middle;
    }
    table.tbl tr:last-child td { border-bottom: 0; }
    table.tbl th:first-child, table.tbl td:first-child { padding-left: 16px; }
    table.tbl th:last-child, table.tbl td:last-child { padding-right: 16px; }
    .tr-click { cursor: pointer; transition: background 100ms ease; }
    .tr-click:hover { background: var(--hover); }
    .tr-selected { background: var(--primary-soft) !important; box-shadow: inset 3px 0 0 var(--primary); }
    .ta-r { text-align: right !important; }

    /* Area Drilldown Sticky Panel */
    .sticky-panel { position: sticky; top: 68px; }
    .drill-list { max-height: 540px; overflow-y: auto; }
    .drill-row {
      padding: 10px 16px; border-bottom: 1px solid var(--border-soft);
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      cursor: pointer; transition: background 100ms ease;
    }
    .drill-row:hover { background: var(--hover); }
    .drill-row:last-child { border-bottom: 0; }
    .drill-title-line { display: flex; align-items: center; gap: 6px; min-width: 0; }
    .drill-sub { display: flex; align-items: center; gap: 7px; font-size: 12px; color: var(--muted); margin-top: 3px; flex-wrap: wrap; }

    /* Area Card Matrix */
    .area-card {
      background: var(--card); border: 1px solid var(--border);
      border-radius: 10px; padding: 14px; cursor: pointer;
      display: flex; flex-direction: column; gap: 10px; transition: 120ms ease;
    }
    .area-card:hover { border-color: var(--primary); }

    /* Overview Bar Rows */
    .ov-row {
      display: grid; grid-template-columns: 165px 1fr 68px; align-items: center; gap: 10px;
      padding: 5px 6px; margin: 0 -6px; border-radius: 6px; cursor: pointer;
    }
    .ov-row:hover { background: var(--hover); }

    /* Stage / Tile Boxes */
    .tile {
      padding: 9px 11px; border-radius: 8px;
      background: var(--bg); border: 1px solid var(--border);
      display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12px;
    }
    .stat-box {
      padding: 11px 13px; border-radius: 8px;
      background: var(--bg); border: 1px solid var(--border);
    }
    .matrix-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; }
    .gate-strip {
      display: flex; flex-wrap: wrap; gap: 8px; align-items: center;
      padding: 10px 14px; background: var(--card); border: 1px solid var(--border); border-radius: 10px;
    }

    /* Range Slider */
    input[type="range"] { width: 100%; accent-color: var(--primary); cursor: pointer; }

    /* Slide-over Drawer */
    .drawer-backdrop {
      position: fixed; inset: 0; z-index: 60;
      background: var(--backdrop); display: flex; justify-content: flex-end;
    }
    .drawer {
      width: 100%; max-width: 560px; height: 100%;
      background: var(--card); border-left: 1px solid var(--border);
      box-shadow: var(--shadow-drawer); display: flex; flex-direction: column;
    }
    .drawer-head {
      padding: 16px 18px; border-bottom: 1px solid var(--border-soft);
      display: flex; align-items: flex-start; justify-content: space-between; gap: 12px;
    }
    .drawer-body {
      padding: 16px 18px; overflow-y: auto; flex: 1;
      display: flex; flex-direction: column; gap: 12px; font-size: 12.5px; line-height: 1.6;
    }
    .drawer-foot {
      padding: 12px 18px; border-top: 1px solid var(--border-soft);
      display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
    }
    .drawer-box {
      padding: 11px 13px; border-radius: 8px;
      background: var(--bg); border: 1px solid var(--border);
    }
    .drawer-box-title { font-weight: 600; font-size: 12px; margin-bottom: 4px; color: var(--fg); }
    .ev-item {
      padding: 8px 10px; border-radius: 6px;
      background: var(--bg); border: 1px solid var(--border);
      font-size: 12px; word-break: break-word;
    }

    /* Empty state */
    .empty { padding: 36px 16px; text-align: center; color: var(--muted); font-size: 12.5px; }

    @media (max-width: 1024px) {
      .grid-4 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .grid-2, .grid-12 { grid-template-columns: 1fr; }
      .span-7, .span-5 { grid-column: auto; }
      .card-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .sticky-panel { position: static; }
      .updated-text, .brand-repo { display: none; }
    }
    @media (max-width: 640px) {
      .topbar-inner { padding: 0 12px; }
      .container { padding: 14px 12px 36px; }
      .grid-3, .card-grid { grid-template-columns: 1fr; }
      .ov-row { grid-template-columns: 120px 1fr 54px; }
    }
  </style>
</head>
<body>
  <header class="topbar">
    <div class="topbar-inner">
      <div class="brand">
        <span class="brand-dot"></span>
        <span class="brand-title">vLLM-Ascend AI Review</span>
        <a id="top-repo-link" class="brand-repo mono" href="#" target="_blank" rel="noopener">mock-vllm-ascend</a>
      </div>

      <nav class="nav-tabs" role="tablist">
        <button data-tab="overview" class="tab-btn active" role="tab">总览</button>
        <button data-tab="areas" class="tab-btn" role="tab">
          <span>Area 积压</span><span class="tab-pill" id="pill-areas">18</span>
        </button>
        <button data-tab="issues" class="tab-btn" role="tab">
          <span>工单明细</span><span class="tab-pill" id="pill-issues">--</span>
        </button>
        <button data-tab="quality" class="tab-btn" role="tab">
          <span>质量与回归</span><span class="tab-pill" id="pill-quality">--</span>
        </button>
        <button data-tab="cost" class="tab-btn" role="tab">成本与效能</button>
      </nav>

      <div class="top-actions">
        <span id="top-updated" class="updated-text num"></span>
        <button id="btn-csv" class="icon-btn" type="button" title="导出工单 CSV">CSV</button>
        <button id="btn-theme" class="icon-btn" type="button" title="切换深浅色">◐</button>
      </div>
    </div>
  </header>

  <main class="container">
    <!-- ==================== TAB 1: OVERVIEW ==================== -->
    <section id="view-overview" class="stack">
      <div class="grid-4" id="ov-kpis"></div>

      <div class="grid-12">
        <div class="span-7 card card-pad">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:12px;">
            <h2 class="card-title">积压 Top 10 责任田</h2>
            <a href="#areas" onclick="switchTab('areas');return false;" style="font-size:12px;">查看全部 18 个 Area →</a>
          </div>
          <div id="ov-top-areas"></div>
          <div class="legend" style="margin-top:14px;padding-top:10px;border-top:1px solid var(--border-soft);">
            <span class="legend-item"><span class="swatch" style="background:var(--error)"></span>P0/P1 高危</span>
            <span class="legend-item"><span class="swatch" style="background:var(--chart-1)"></span>待研发处置</span>
            <span class="legend-item"><span class="swatch" style="background:var(--warning)"></span>待决策 / 补信息</span>
            <span class="legend-item"><span class="swatch" style="background:var(--success)"></span>已有 PR / 可快清</span>
          </div>
        </div>

        <div class="span-5 stack">
          <div class="card card-pad">
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;">
              <h2 class="card-title">Open 工单分流去向</h2>
              <span id="ov-routing-total" class="card-meta num"></span>
            </div>
            <div id="ov-routing" style="display:flex;flex-direction:column;gap:10px;"></div>
          </div>

          <div class="card card-pad">
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;">
              <h2 class="card-title">业务验收反馈进度</h2>
              <span id="ov-eval-ratio" class="card-meta mono num"></span>
            </div>
            <div id="ov-eval-bar" class="stack-bar" style="height:12px;border-radius:999px;"></div>
            <div id="ov-eval-foot" style="display:flex;justify-content:space-between;margin-top:9px;font-size:12px;color:var(--muted);" class="num"></div>
          </div>
        </div>
      </div>

      <div class="gate-strip" id="ov-gates"></div>
    </section>

    <!-- ==================== TAB 2: AREA BACKLOG ==================== -->
    <section id="view-areas" class="stack hidden">
      <div class="grid-4" id="area-strip"></div>

      <div class="toolbar">
        <div class="pill-group" id="area-tier-pills">
          <button data-tier="all" class="pill-btn active">全部 (18)</button>
          <button data-tier="L0-L1" class="pill-btn">CI / 硬件 (4)</button>
          <button data-tier="L2" class="pill-btn">单模型组 (5)</button>
          <button data-tier="L3" class="pill-btn">框架与算子 (8)</button>
          <button data-tier="L4" class="pill-btn">兜底 (1)</button>
        </div>

        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <label class="ctrl-check">
            <input type="checkbox" id="area-include-legacy" />
            <span id="area-legacy-label">含未分 Area</span>
          </label>
          <select id="area-kind" class="ctrl-select">
            <option value="all">Issue + PR</option>
            <option value="issue">仅 Issue</option>
            <option value="pr">仅 PR</option>
          </select>
          <select id="area-sort" class="ctrl-select">
            <option value="total">按总积压排序</option>
            <option value="high">按高危 P0/P1 排序</option>
            <option value="stale">按超 14 天排序</option>
            <option value="net">按净待研发排序</option>
          </select>
          <div class="seg-group">
            <button id="btn-mode-bars" class="seg-btn active" type="button">堆积排行</button>
            <button id="btn-mode-cards" class="seg-btn" type="button">卡片矩阵</button>
          </div>
        </div>
      </div>

      <!-- Mode 1: Stacked Bar Table + Sticky Drilldown -->
      <div id="area-bars-wrap" class="grid-12">
        <div class="span-7 card">
          <div class="card-head">
            <span class="card-title">各 Area 积压结构</span>
            <div class="legend">
              <span class="legend-item"><span class="swatch" style="background:var(--error)"></span>P0/P1</span>
              <span class="legend-item"><span class="swatch" style="background:var(--chart-1)"></span>待处置</span>
              <span class="legend-item"><span class="swatch" style="background:var(--warning)"></span>待决策/补</span>
              <span class="legend-item"><span class="swatch" style="background:var(--success)"></span>有PR/快清</span>
            </div>
          </div>
          <div class="table-wrap">
            <table class="tbl">
              <thead>
                <tr>
                  <th style="width:185px;">责任田</th>
                  <th>积压构成</th>
                  <th class="ta-r" style="width:58px;">总计</th>
                  <th class="ta-r" style="width:58px;">P0/P1</th>
                  <th class="ta-r" style="width:58px;">&gt;14d</th>
                </tr>
              </thead>
              <tbody id="area-bar-rows"></tbody>
            </table>
          </div>
        </div>

        <div class="span-5 card sticky-panel">
          <div class="card-head">
            <div style="min-width:0;">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <span id="drill-tag" class="badge b-primary mono"></span>
                <span id="drill-cn" style="font-weight:600;font-size:13.5px;"></span>
              </div>
              <div id="drill-meta" class="card-meta num" style="margin-top:4px;"></div>
            </div>
            <a href="#issues" id="drill-jump-all" style="font-size:12px;white-space:nowrap;">在明细查看 →</a>
          </div>
          <div style="padding:8px 16px;border-bottom:1px solid var(--border-soft);" class="pill-group" id="drill-subfilters"></div>
          <div id="drill-list" class="drill-list"></div>
        </div>
      </div>

      <!-- Mode 2: 18-Area Card Matrix -->
      <div id="area-cards-wrap" class="hidden">
        <div id="area-card-grid" class="card-grid"></div>
      </div>
    </section>

    <!-- ==================== TAB 3: ISSUES TABLE ==================== -->
    <section id="view-issues" class="stack hidden">
      <div class="toolbar">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;flex:1;">
          <select id="f-area" class="ctrl-select"><option value="all">全部 Area</option></select>
          <select id="f-bucket" class="ctrl-select">
            <option value="all">全部分流桶</option>
            <option value="high">高危 P0/P1</option>
            <option value="actionable">待研发处置</option>
            <option value="waiting">待决策 / 补信息</option>
            <option value="fast">已有 PR / 可快清</option>
          </select>
          <select id="f-kind" class="ctrl-select">
            <option value="all">Issue + PR</option>
            <option value="issue">仅 Issue</option>
            <option value="pr">仅 PR</option>
          </select>
          <select id="f-state" class="ctrl-select">
            <option value="open">仅 Open</option>
            <option value="all">全部状态</option>
          </select>
          <select id="f-fb" class="ctrl-select">
            <option value="all">全部验收</option>
            <option value="up">👍 准确</option>
            <option value="down">👎 需修</option>
            <option value="none">待反馈</option>
          </select>
          <input id="f-search" class="ctrl-input" type="search" placeholder="搜索 #单号、标题或 Owner..." />
        </div>
        <span id="f-count" class="card-meta num"></span>
      </div>

      <div class="card">
        <div class="table-wrap">
          <table class="tbl">
            <thead>
              <tr>
                <th style="width:68px;">#</th>
                <th>工单标题</th>
                <th style="width:128px;">责任田</th>
                <th style="width:58px;">级别</th>
                <th style="width:112px;">分流动作</th>
                <th style="width:116px;">推荐 Owner</th>
                <th class="ta-r" style="width:58px;">账龄</th>
                <th class="ta-r" style="width:68px;">验收</th>
              </tr>
            </thead>
            <tbody id="issues-tbody"></tbody>
          </table>
        </div>
        <div id="issues-more-wrap" class="hidden" style="padding:10px 16px;border-top:1px solid var(--border-soft);text-align:center;">
          <button id="btn-load-more" class="pill-btn" type="button">加载更多</button>
        </div>
      </div>
    </section>

    <!-- ==================== TAB 4: QUALITY & REGRESSION ==================== -->
    <section id="view-quality" class="stack hidden">
      <div class="grid-4" id="q-kpis"></div>

      <div class="card">
        <div class="card-head">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <h2 class="card-title">黄金验证集与 Badcase 回归闭环</h2>
            <div class="pill-group" id="q-ds-pills"></div>
          </div>
          <div style="display:flex;align-items:center;gap:8px;">
            <input id="q-ds-search" class="ctrl-input" style="min-width:160px;" type="search" placeholder="筛选单号 / 原因..." />
            <button id="btn-export-ds" class="icon-btn" type="button">导出 JSON</button>
          </div>
        </div>
        <div class="table-wrap">
          <table class="tbl">
            <thead>
              <tr>
                <th style="width:72px;">#</th>
                <th style="width:82px;">类型</th>
                <th style="width:120px;">责任田</th>
                <th>人工复盘 / 核心断言</th>
                <th class="ta-r" style="width:92px;">回归状态</th>
              </tr>
            </thead>
            <tbody id="q-ds-tbody"></tbody>
          </table>
        </div>
      </div>

      <div class="grid-12">
        <div class="span-5 card card-pad stack" style="gap:12px;">
          <h2 class="card-title">人机决策一致性</h2>
          <div class="matrix-grid" id="q-matrix"></div>
          <div style="border-top:1px solid var(--border-soft);padding-top:10px;">
            <div style="font-size:12px;font-weight:600;margin-bottom:8px;">证据护栏剥离 Top 原因</div>
            <div id="q-warnings" style="display:flex;flex-direction:column;gap:6px;"></div>
          </div>
        </div>

        <div class="span-7 card">
          <div class="card-head">
            <h2 class="card-title">高频标签精确率与人工改标</h2>
            <span class="card-meta">Top 10 标签</span>
          </div>
          <div class="table-wrap">
            <table class="tbl">
              <thead>
                <tr>
                  <th>标签</th>
                  <th class="ta-r">AI 产出</th>
                  <th class="ta-r">人工保留</th>
                  <th class="ta-r">删标</th>
                  <th class="ta-r">补标</th>
                  <th class="ta-r">精确率</th>
                </tr>
              </thead>
              <tbody id="q-labels-tbody"></tbody>
            </table>
          </div>
        </div>
      </div>
    </section>

    <!-- ==================== TAB 5: COST & ENGINEERING ==================== -->
    <section id="view-cost" class="stack hidden">
      <div class="grid-4" id="c-kpis"></div>

      <div class="grid-2">
        <div class="card card-pad" style="display:flex;flex-direction:column;gap:12px;">
          <div style="display:flex;align-items:center;justify-content:space-between;">
            <h2 class="card-title">端到端耗时阶段拆解</h2>
            <span id="c-stage-total" class="card-meta num"></span>
          </div>
          <div id="c-stage-bar" class="stack-bar lg"></div>
          <div id="c-stage-tiles" class="grid-2" style="gap:8px;"></div>
        </div>

        <div class="card card-pad" style="display:flex;flex-direction:column;gap:12px;">
          <div style="display:flex;align-items:center;justify-content:space-between;">
            <h2 class="card-title">Token 构成与类型单价</h2>
            <span id="c-tok-total" class="card-meta num"></span>
          </div>
          <div id="c-tok-bars" style="display:flex;flex-direction:column;gap:9px;"></div>
          <div id="c-kind-tiles" class="grid-2" style="gap:8px;"></div>
        </div>
      </div>

      <!-- Interactive Monthly Budget & ROI Simulator -->
      <div class="card card-pad">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:12px;">
          <h2 class="card-title">主仓全量接入 · 月度预算与工时 ROI 测算器</h2>
          <div class="pill-group" id="roi-profile-btns"></div>
        </div>
        <div class="grid-12" style="align-items:center;">
          <div class="span-5" style="display:flex;flex-direction:column;gap:6px;">
            <div style="display:flex;justify-content:space-between;font-size:12px;">
              <span class="c-muted">月均新增 Issue + PR 总量</span>
              <span id="roi-vol-label" class="mono num" style="font-weight:600;">500 单/月</span>
            </div>
            <input id="roi-slider" type="range" min="100" max="1500" step="50" value="500" />
            <div style="display:flex;justify-content:space-between;font-size:11.5px;color:var(--muted);" class="num">
              <span>100</span><span>500</span><span>1000</span><span>1500</span>
            </div>
          </div>
          <div class="span-7 grid-3">
            <div class="stat-box">
              <div class="kpi-label">预估月度 API 费用</div>
              <div id="roi-cost" class="strip-val num">--</div>
            </div>
            <div class="stat-box">
              <div class="kpi-label">节省初筛工时</div>
              <div id="roi-hours" class="strip-val num c-good">--</div>
            </div>
            <div class="stat-box">
              <div class="kpi-label">等效人力折算</div>
              <div id="roi-fte" class="strip-val num">--</div>
            </div>
          </div>
        </div>
      </div>

      <div class="grid-12">
        <div class="span-7 card">
          <div class="card-head">
            <h2 class="card-title">高耗异常单 Top 排行</h2>
            <span class="card-meta">点击查看遥测抽屉</span>
          </div>
          <div class="table-wrap">
            <table class="tbl">
              <thead>
                <tr>
                  <th style="width:66px;">#</th>
                  <th>工单标题</th>
                  <th class="ta-r" style="width:56px;">轮数</th>
                  <th class="ta-r" style="width:66px;">耗时</th>
                  <th class="ta-r" style="width:68px;">费用</th>
                </tr>
              </thead>
              <tbody id="c-outliers-tbody"></tbody>
            </table>
          </div>
        </div>

        <div class="span-5 card">
          <div class="card-head">
            <h2 class="card-title">最近工作流调度流水</h2>
            <span id="c-fail-pill" class="badge b-good"></span>
          </div>
          <div class="table-wrap">
            <table class="tbl">
              <thead>
                <tr>
                  <th>Run</th>
                  <th>工单</th>
                  <th class="ta-r">耗时</th>
                  <th class="ta-r">状态</th>
                </tr>
              </thead>
              <tbody id="c-runs-tbody"></tbody>
            </table>
          </div>
          <div id="c-fail-strip" style="padding:10px 16px;border-top:1px solid var(--border-soft);display:flex;flex-wrap:wrap;gap:6px;"></div>
        </div>
      </div>
    </section>
  </main>

  <!-- ==================== DUAL-MODE SLIDE-OVER DRAWER ==================== -->
  <div id="drawer-backdrop" class="drawer-backdrop hidden">
    <aside class="drawer" role="dialog" aria-modal="true">
      <div class="drawer-head">
        <div style="min-width:0;flex:1;">
          <div id="dr-badges" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;"></div>
          <h3 id="dr-title" style="margin:7px 0 0;font-size:14px;font-weight:600;line-height:1.4;"></h3>
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
          <div class="seg-group">
            <button data-drmode="business" class="seg-btn active" type="button">业务</button>
            <button data-drmode="dev" class="seg-btn" type="button">遥测</button>
          </div>
          <button id="dr-close" class="icon-btn" type="button" style="height:26px;padding:0 8px;">✕</button>
        </div>
      </div>
      <div id="dr-body" class="drawer-body"></div>
      <div class="drawer-foot">
        <span id="dr-owner" class="card-meta"></span>
        <div style="display:flex;gap:8px;">
          <a id="dr-comment-link" class="icon-btn hidden" href="#" target="_blank" rel="noopener">AI 评论 ↗</a>
          <a id="dr-item-link" class="pill-btn active" style="text-decoration:none;" href="#" target="_blank" rel="noopener">打开 GitHub ↗</a>
        </div>
      </div>
    </aside>
  </div>

  <script>
  (function() {
    const DATA = ${safeJson};
    const GENERATED_MS = new Date(DATA.generatedAt || Date.now()).getTime() || Date.now();

    const AREA_CATALOG = [
      { id: "area:ci",           cn: "CI / 工程效能",     tier: "L0-L1" },
      { id: "area:appliance",    cn: "一体机 650e/850e",  tier: "L0-L1" },
      { id: "area:a5-950",       cn: "Atlas A5 / 950",    tier: "L0-L1" },
      { id: "area:310p",         cn: "Atlas 310P",        tier: "L0-L1" },
      { id: "area:deepseek",     cn: "DeepSeek 模型",     tier: "L2" },
      { id: "area:glm",          cn: "GLM 模型",          tier: "L2" },
      { id: "area:kimi",         cn: "Kimi 模型",         tier: "L2" },
      { id: "area:step-mistral", cn: "Step / Mistral",    tier: "L2" },
      { id: "area:qwen",         cn: "Qwen 全系模型",     tier: "L2" },
      { id: "area:pd-graph",     cn: "PD 分离 / 图模式",  tier: "L3" },
      { id: "area:kv-spec",      cn: "KV 管理 / 投机解码", tier: "L3" },
      { id: "area:moe-parallel", cn: "MoE / 并行策略",    tier: "L3" },
      { id: "area:long-seq",     cn: "长序列 / PCP",      tier: "L3" },
      { id: "area:kv-pool",      cn: "KV 池化 / Offload", tier: "L3" },
      { id: "area:main2main",    cn: "上游同步 / MRV2",   tier: "L3" },
      { id: "area:quant",        cn: "量化 / W8A8",       tier: "L3" },
      { id: "area:ops",          cn: "算子 / Triton",     tier: "L3" },
      { id: "area:misc",         cn: "通用 / 兜底",       tier: "L4" }
    ];
    const AREA_MAP = new Map(AREA_CATALOG.map(a => [a.id, a]));

    const ROUTING_TEXT = {
      "ai-review:actionable": "可源码直接修",
      "ai-review:maintainer": "待 Maintainer 研判",
      "ai-review:needs-npu-repro": "待 NPU 复现",
      "ai-review:needs-info": "待补信息",
      "ai-review:needs-product-decision": "待产品决策",
      "ai-review:needs-maintainer-decision": "待架构决策",
      "ai-review:has-open-pr": "已有关联 PR",
      "ai-review:likely-duplicate": "疑似重复",
      "ai-review:out-of-scope": "超出范围",
      "ai-review:fixed-on-main": "主干已修复",
      "ai-review:oversized": "超大 PR 分流"
    };

    const REPRO_TEXT = {
      "reproduced": "已复现",
      "source_reproducible": "源码可复现",
      "needs_npu_repro": "需 NPU 复现",
      "insufficient_info": "信息不足",
      "not_reproducible": "未复现",
      "not_applicable": "不适用"
    };

    function esc(s) {
      return String(s ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    }

    function fmtDur(sec) {
      if (sec == null || Number.isNaN(Number(sec))) return "-";
      const n = Math.max(0, Math.round(Number(sec)));
      if (n < 60) return n + "s";
      const m = Math.floor(n / 60);
      const r = n % 60;
      return m >= 10 ? (n / 60).toFixed(1) + "m" : m + "m" + (r ? " " + r + "s" : "");
    }

    function fmtUsd(v) {
      if (v == null || Number.isNaN(Number(v))) return "-";
      return "$" + Number(v).toFixed(2);
    }

    function fmtTok(v) {
      if (v == null || Number.isNaN(Number(v))) return "-";
      const n = Number(v);
      if (n >= 1e6) return (n / 1e6).toFixed(2) + "M";
      if (n >= 1e3) return Math.round(n / 1e3) + "K";
      return String(Math.round(n));
    }

    // Build case feedback lookup from datasetView
    const CASE_BY_NUM = new Map();
    for (const c of (DATA.datasetView?.cases || [])) {
      CASE_BY_NUM.set(Number(c.itemNumber), c);
    }

    // Normalize all reviewed items
    const ITEMS = (DATA.items || []).map(it => {
      const allLabels = [...new Set([...(it.liveBotLabels || []), ...(it.currentLabels || []), ...(it.derivedLabels || [])])];
      const areaLabel = allLabels.find(l => String(l).startsWith("area:")) || null;
      const prio = it.triagePriority || "none";
      const routing = it.routingLabel || "";
      const stateUp = String(it.itemState || "OPEN").toUpperCase();
      const isOpen = stateUp === "OPEN";

      let bucket = "actionable";
      if (prio === "P0" || prio === "P1") {
        bucket = "high";
      } else if (
        it.decision === "close" ||
        routing === "ai-review:has-open-pr" ||
        routing === "ai-review:likely-duplicate" ||
        routing === "ai-review:out-of-scope" ||
        routing === "ai-review:fixed-on-main"
      ) {
        bucket = "fast";
      } else if (
        routing === "ai-review:needs-product-decision" ||
        routing === "ai-review:needs-maintainer-decision" ||
        routing === "ai-review:needs-info"
      ) {
        bucket = "waiting";
      }

      const dsCase = CASE_BY_NUM.get(Number(it.itemNumber));
      let fb = "none";
      if ((it.thumbsDown || 0) > 0 || dsCase?.caseType === "bad") fb = "down";
      else if ((it.thumbsUp || 0) > 0 || dsCase?.caseType === "good") fb = "up";

      const createdTs = new Date(it.itemCreatedAt || it.reviewedAt || GENERATED_MS).getTime();
      const ageDays = Math.max(0, Math.floor((GENERATED_MS - createdTs) / 86400000));

      const firstOwner = (it.likelyOwners || [])[0];
      const ownerName = typeof firstOwner === "string" ? firstOwner : (firstOwner?.person || "");

      const nextText = typeof it.nextStep === "string" ? it.nextStep : (it.nextStep?.text || "");
      const actionLabel = ROUTING_TEXT[routing] || (it.decision === "close" ? "建议关闭" : "待研判");

      return {
        raw: it,
        n: Number(it.itemNumber),
        kind: it.kind === "pr" ? "pr" : "issue",
        title: String(it.title || ("#" + it.itemNumber)),
        area: areaLabel,
        prio,
        bucket,
        routing,
        actionLabel,
        repro: REPRO_TEXT[it.reproductionStatus] || (it.reproductionStatus || "-"),
        owner: ownerName,
        age: ageDays,
        isOpen,
        fb,
        up: it.thumbsUp || 0,
        down: it.thumbsDown || 0,
        summary: String(it.summary || ""),
        nextText: String(nextText || ""),
        url: it.itemUrl || ("https://github.com/" + (DATA.targetRepo || "mock-vllm/mock-vllm-ascend") + "/issues/" + it.itemNumber),
        commentUrl: it.botCommentUrl || "",
        costUsd: it.costUsd,
        numTurns: it.numTurns,
        reviewDurationSec: it.reviewDurationSec,
        cacheHitRate: it.cacheHitRate,
        labels: allLabels
      };
    });

    const ITEMS_BY_NUM = new Map(ITEMS.map(x => [x.n, x]));
    const OPEN_ITEMS = ITEMS.filter(x => x.isOpen);

    const state = {
      tab: "overview",
      areaTier: "all",
      areaKind: "all",
      areaSort: "total",
      areaMode: "bars",
      includeLegacy: false,
      selectedArea: null,
      drillBucket: "all",
      fArea: "all",
      fBucket: "all",
      fKind: "all",
      fState: "open",
      fFb: "all",
      fSearch: "",
      issueLimit: 60,
      dsFilter: "all",
      dsSearch: "",
      roiUnit: Number((DATA.kpis?.medianCostUsd ?? 0.62).toFixed(2)),
      roiVol: 500,
      drawerItem: null,
      drawerMode: "business"
    };

    function prioBadge(p) {
      if (p === "P0" || p === "P1") return '<span class="badge b-error mono">' + esc(p) + '</span>';
      if (p === "P2" || p === "P3") return '<span class="badge b-neutral mono">' + esc(p) + '</span>';
      return '<span class="c-muted mono">-</span>';
    }

    function fbBadge(fb) {
      if (fb === "up") return '<span class="badge b-good">👍</span>';
      if (fb === "down") return '<span class="badge b-error">👎</span>';
      return '<span class="c-muted">待评</span>';
    }

    function stackedBarHtml(a, maxVal, cls) {
      const m = Math.max(1, maxVal);
      const pct = v => ((v / m) * 100).toFixed(2);
      const tip = "P0/P1: " + a.high + " | 待处置: " + a.actionable + " | 待决策/补: " + a.waiting + " | 有PR/快清: " + a.fast;
      return '<div class="stack-bar ' + (cls || "") + '" title="' + esc(tip) + '">' +
        (a.high ? '<div class="seg-high" style="width:' + pct(a.high) + '%"></div>' : '') +
        (a.actionable ? '<div class="seg-act" style="width:' + pct(a.actionable) + '%"></div>' : '') +
        (a.waiting ? '<div class="seg-wait" style="width:' + pct(a.waiting) + '%"></div>' : '') +
        (a.fast ? '<div class="seg-fast" style="width:' + pct(a.fast) + '%"></div>' : '') +
        '</div>';
    }

    function computeAreaStats(kindFilter, includeLegacy) {
      const map = new Map();
      for (const def of AREA_CATALOG) {
        map.set(def.id, { ...def, total: 0, high: 0, actionable: 0, waiting: 0, fast: 0, net: 0, stale: 0, up: 0, down: 0, items: [] });
      }
      const legacy = { id: "unassigned", cn: "历史未分 Area", tier: "legacy", total: 0, high: 0, actionable: 0, waiting: 0, fast: 0, net: 0, stale: 0, up: 0, down: 0, items: [] };

      for (const it of OPEN_ITEMS) {
        if (kindFilter && kindFilter !== "all" && it.kind !== kindFilter) continue;
        let bucketObj = it.area ? map.get(it.area) : null;
        if (!bucketObj && it.area) {
          bucketObj = { id: it.area, cn: it.area.replace("area:", ""), tier: "L3", total: 0, high: 0, actionable: 0, waiting: 0, fast: 0, net: 0, stale: 0, up: 0, down: 0, items: [] };
          map.set(it.area, bucketObj);
        }
        if (!bucketObj) bucketObj = legacy;
        bucketObj.total++;
        bucketObj[it.bucket]++;
        if (it.bucket === "high" || it.bucket === "actionable") bucketObj.net++;
        if (it.age >= 14) bucketObj.stale++;
        if (it.fb === "up") bucketObj.up++;
        if (it.fb === "down") bucketObj.down++;
        bucketObj.items.push(it);
      }

      const rows = [...map.values()];
      if (includeLegacy && legacy.total > 0) rows.push(legacy);
      return { rows, legacyCount: legacy.total };
    }

    function switchTab(tab, pushHash = true) {
      const alias = { maintainer: "issues", engineering: "cost", dataset: "quality", governance: "overview" };
      const target = alias[tab] || tab;
      if (!["overview", "areas", "issues", "quality", "cost"].includes(target)) return;
      state.tab = target;
      document.querySelectorAll("main > section").forEach(s => {
        s.classList.toggle("hidden", s.id !== "view-" + target);
      });
      document.querySelectorAll(".tab-btn").forEach(b => {
        b.classList.toggle("active", b.dataset.tab === target);
      });
      if (pushHash && location.hash !== "#" + target) {
        history.replaceState(null, "", "#" + target);
      }
      if (target === "overview") renderOverview();
      if (target === "areas") renderAreas();
      if (target === "issues") renderIssues();
      if (target === "quality") renderQuality();
      if (target === "cost") renderCost();
    }
    window.switchTab = switchTab;

    // ==================== HEADER ====================
    function initHeader() {
      const repo = DATA.targetRepo || "mock-vllm/mock-vllm-ascend";
      const link = document.getElementById("top-repo-link");
      link.textContent = repo.split("/").pop();
      link.href = "https://github.com/" + repo;
      const dt = new Date(DATA.generatedAt || Date.now());
      const cst = new Date(dt.getTime() + 8 * 3600 * 1000);
      document.getElementById("top-updated").textContent = "更新 " + cst.toISOString().slice(5, 16).replace("T", " ");
      document.getElementById("pill-issues").textContent = String(OPEN_ITEMS.length);
      document.getElementById("pill-quality").textContent = String(DATA.datasetView?.summary?.totalCases ?? 0);

      // Populate area dropdown in Issues tab
      const fArea = document.getElementById("f-area");
      for (const a of AREA_CATALOG) {
        const opt = document.createElement("option");
        opt.value = a.id;
        opt.textContent = a.id + " · " + a.cn;
        fArea.appendChild(opt);
      }
      const optUn = document.createElement("option");
      optUn.value = "unassigned";
      optUn.textContent = "未分 Area (历史)";
      fArea.appendChild(optUn);
    }

    // ==================== TAB 1: OVERVIEW ====================
    function renderOverview() {
      const es = DATA.qualityView?.evalScorecard || {};
      const ds = DATA.datasetView?.summary || {};
      const highCnt = OPEN_ITEMS.filter(x => x.bucket === "high").length;
      const fastCnt = OPEN_ITEMS.filter(x => x.bucket === "fast").length;
      const waitCnt = OPEN_ITEMS.filter(x => x.bucket === "waiting").length;
      const offloadCnt = fastCnt + waitCnt;
      const offloadPct = OPEN_ITEMS.length ? ((offloadCnt / OPEN_ITEMS.length) * 100).toFixed(1) : "0.0";
      const rated = es.ratedCount || 0;
      const accPct = rated ? (es.strictAccuracyPct ?? 0) + "%" : "待验收";
      const dsPass = (ds.goodPassCount || 0) + (ds.badFixedCount || 0);
      const dsTotal = ds.totalCases || 0;
      const dsPct = dsTotal ? Math.round((dsPass / dsTotal) * 100) : 0;

      const { rows: areaRows } = computeAreaStats("all", false);
      const assignedOpen = areaRows.reduce((s, a) => s + a.total, 0);

      document.getElementById("ov-kpis").innerHTML =
        '<div class="kpi-card">' +
          '<div class="kpi-label">已评审 Open 积压</div>' +
          '<div class="kpi-row"><span class="kpi-val num">' + OPEN_ITEMS.length + '</span><span class="kpi-tag">已分 Area ' + assignedOpen + '</span></div>' +
          '<div class="kpi-foot c-error num">含高危 P0/P1 · ' + highCnt + ' 条</div>' +
        '</div>' +
        '<div class="kpi-card">' +
          '<div class="kpi-label">业务验收准确率</div>' +
          '<div class="kpi-row"><span class="kpi-val num c-good">' + accPct + '</span><span class="kpi-tag">目标 ≥85%</span></div>' +
          '<div class="kpi-foot num">👍 ' + (es.accurateCount || 0) + ' · 👎 ' + (es.inaccurateCount || 0) + '（已评 ' + rated + ' 条）</div>' +
        '</div>' +
        '<div class="kpi-card">' +
          '<div class="kpi-label">黄金集回归通过</div>' +
          '<div class="kpi-row"><span class="kpi-val num">' + dsPass + ' / ' + dsTotal + '</span><span class="kpi-tag ' + (dsPct === 100 ? 'c-good' : 'c-warn') + '">' + dsPct + '%</span></div>' +
          '<div class="kpi-foot num">Good ' + (ds.goodPassCount || 0) + '/' + (ds.goodCount || 0) + ' · Bad修复 ' + (ds.badFixedCount || 0) + '/' + (ds.badHistoryCount || 0) + '</div>' +
        '</div>' +
        '<div class="kpi-card">' +
          '<div class="kpi-label">自动分流可减负</div>' +
          '<div class="kpi-row"><span class="kpi-val num">' + offloadPct + '%</span><span class="kpi-tag num">' + offloadCnt + ' / ' + OPEN_ITEMS.length + '</span></div>' +
          '<div class="kpi-foot num">待决策/补信息 ' + waitCnt + ' · 有PR/快清 ' + fastCnt + '</div>' +
        '</div>';

      // Top 10 Areas
      const top10 = [...areaRows].filter(a => a.total > 0).sort((a, b) => b.total - a.total || b.high - a.high).slice(0, 10);
      const maxT = Math.max(1, ...(top10.map(a => a.total)));
      document.getElementById("ov-top-areas").innerHTML = top10.length ? top10.map(a =>
        '<div class="ov-row" onclick="jumpArea(\\'' + esc(a.id) + '\\')">' +
          '<div class="truncate"><span class="mono" style="font-weight:600;">' + esc(a.id.replace("area:", "")) + '</span> <span class="c-muted">' + esc(a.cn) + '</span></div>' +
          '<div>' + stackedBarHtml(a, maxT, "sm") + '</div>' +
          '<div class="ta-r num" style="font-weight:600;">' + a.total + (a.high ? ' <span class="c-error" style="font-weight:400;">(' + a.high + ')</span>' : '') + '</div>' +
        '</div>'
      ).join("") : '<div class="empty">暂无已分配 area:* 的 Open 工单</div>';

      // Routing distribution
      const buckets = [
        { label: "高危待研发 (P0/P1)", count: highCnt, cls: "seg-high" },
        { label: "常规待研发 (Actionable / Maintainer)", count: OPEN_ITEMS.filter(x => x.bucket === "actionable").length, cls: "seg-act" },
        { label: "待决策 / 待补信息", count: waitCnt, cls: "seg-wait" },
        { label: "已有 PR / 建议关闭", count: fastCnt, cls: "seg-fast" }
      ];
      document.getElementById("ov-routing-total").textContent = OPEN_ITEMS.length + " Open";
      document.getElementById("ov-routing").innerHTML = buckets.map(b => {
        const pct = OPEN_ITEMS.length ? ((b.count / OPEN_ITEMS.length) * 100).toFixed(1) : "0.0";
        return '<div>' +
          '<div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:4px;">' +
            '<span>' + b.label + '</span>' +
            '<span class="num" style="font-weight:600;">' + b.count + ' <span class="c-muted" style="font-weight:400;">(' + pct + '%)</span></span>' +
          '</div>' +
          '<div class="stack-bar sm"><div class="' + b.cls + '" style="width:' + pct + '%"></div></div>' +
        '</div>';
      }).join("");

      // Eval progress bar
      const pubTotal = Math.max(1, es.publishedTotal || OPEN_ITEMS.length);
      const upPct = (((es.accurateCount || 0) / pubTotal) * 100).toFixed(1);
      const downPct = (((es.inaccurateCount || 0) / pubTotal) * 100).toFixed(1);
      document.getElementById("ov-eval-ratio").textContent = rated + " / " + (es.publishedTotal || OPEN_ITEMS.length);
      document.getElementById("ov-eval-bar").innerHTML =
        '<div class="seg-fast" style="width:' + upPct + '%" title="👍 ' + (es.accurateCount || 0) + '"></div>' +
        '<div class="seg-high" style="width:' + downPct + '%" title="👎 ' + (es.inaccurateCount || 0) + '"></div>';
      document.getElementById("ov-eval-foot").innerHTML =
        '<span>已验收 ' + ((rated / pubTotal) * 100).toFixed(1) + '%（👍 ' + (es.accurateCount || 0) + ' · 👎 ' + (es.inaccurateCount || 0) + '）</span>' +
        '<span>待反馈 ' + (es.unratedPublishedCount ?? Math.max(0, pubTotal - rated)) + ' 条</span>';

      // Compact Gate Pills
      const gates = DATA.gates || [];
      document.getElementById("ov-gates").innerHTML =
        '<span style="font-size:12px;font-weight:600;margin-right:4px;">准入门禁</span>' +
        gates.map(g => {
          const cls = g.status === "PASS" ? "b-good" : g.status === "WARN" ? "b-warn" : "b-error";
          return '<span class="badge ' + cls + '" title="' + esc(g.note) + '">' + esc(g.name) + ' · ' + esc(g.actual) + '</span>';
        }).join("");
    }

    // ==================== TAB 2: AREA BACKLOG ====================
    function renderAreas() {
      const { rows: allRows, legacyCount } = computeAreaStats(state.areaKind, state.includeLegacy);
      document.getElementById("area-legacy-label").textContent = "含未分 Area (" + legacyCount + ")";

      let list = allRows.filter(a => state.areaTier === "all" || a.tier === state.areaTier || (state.includeLegacy && a.id === "unassigned"));
      const sk = state.areaSort;
      list.sort((a, b) => (b[sk] - a[sk]) || (b.total - a.total));

      const total = list.reduce((s, a) => s + a.total, 0);
      const high = list.reduce((s, a) => s + a.high, 0);
      const net = list.reduce((s, a) => s + a.net, 0);
      const stale = list.reduce((s, a) => s + a.stale, 0);
      const highPct = total ? ((high / total) * 100).toFixed(1) + "%" : "0%";

      document.getElementById("area-strip").innerHTML =
        '<div class="strip-card"><div><div class="kpi-label">Open 总积压</div><div class="strip-val num">' + total + '</div></div><span class="badge b-neutral num">' + list.length + ' 模块</span></div>' +
        '<div class="strip-card"><div><div class="kpi-label">高危积压 (P0/P1)</div><div class="strip-val num c-error">' + high + '</div></div><span class="badge b-error num">' + highPct + '</span></div>' +
        '<div class="strip-card"><div><div class="kpi-label">净待研发处置</div><div class="strip-val num">' + net + '</div></div><span class="card-meta">不含待补/快清</span></div>' +
        '<div class="strip-card"><div><div class="kpi-label">超 14 天长尾</div><div class="strip-val num c-warn">' + stale + '</div></div><span class="card-meta">优先清理</span></div>';

      if (!state.selectedArea || !list.some(a => a.id === state.selectedArea)) {
        const firstNonEmpty = list.find(a => a.total > 0) || list[0];
        state.selectedArea = firstNonEmpty ? firstNonEmpty.id : null;
      }

      const maxT = Math.max(1, ...list.map(a => a.total));

      // Mode 1: Bars table
      document.getElementById("area-bar-rows").innerHTML = list.map(a => {
        const sel = a.id === state.selectedArea;
        return '<tr class="tr-click ' + (sel ? "tr-selected" : "") + '" onclick="selectArea(\\'' + esc(a.id) + '\\')">' +
          '<td><div class="mono" style="font-weight:600;line-height:1.2;">' + esc(a.id) + '</div><div class="c-muted" style="font-size:11.5px;margin-top:2px;">' + esc(a.cn) + '</div></td>' +
          '<td style="min-width:130px;">' + stackedBarHtml(a, maxT) + '</td>' +
          '<td class="ta-r num" style="font-weight:600;">' + a.total + '</td>' +
          '<td class="ta-r num ' + (a.high ? 'c-error' : 'c-muted') + '" style="' + (a.high ? 'font-weight:600;' : '') + '">' + (a.high || '-') + '</td>' +
          '<td class="ta-r num ' + (a.stale >= 3 ? 'c-warn' : 'c-muted') + '">' + (a.stale || '-') + '</td>' +
        '</tr>';
      }).join("");

      // Mode 2: Card matrix
      document.getElementById("area-card-grid").innerHTML = list.map(a =>
        '<div class="area-card" onclick="selectAreaFromCard(\\'' + esc(a.id) + '\\')">' +
          '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:6px;">' +
            '<div style="min-width:0;"><div class="mono truncate" style="font-weight:600;">' + esc(a.id) + '</div><div class="c-muted truncate" style="font-size:11.5px;margin-top:1px;">' + esc(a.cn) + '</div></div>' +
            '<span class="badge b-neutral">' + esc(a.tier) + '</span>' +
          '</div>' +
          '<div style="display:flex;align-items:baseline;justify-content:space-between;">' +
            '<div><span style="font-size:24px;font-weight:700;" class="num">' + a.total + '</span> <span class="c-muted" style="font-size:11.5px;">Open</span></div>' +
            (a.high ? '<span class="badge b-error num">P0/P1 · ' + a.high + '</span>' : '<span class="c-muted" style="font-size:11.5px;">无高危</span>') +
          '</div>' +
          stackedBarHtml(a, Math.max(1, a.total), "sm") +
          '<div style="display:flex;justify-content:space-between;font-size:11.5px;color:var(--muted);" class="num">' +
            '<span>净待办 ' + a.net + '</span><span>待决策/补 ' + a.waiting + '</span><span class="' + (a.stale >= 3 ? 'c-warn' : '') + '">&gt;14d · ' + a.stale + '</span>' +
          '</div>' +
        '</div>'
      ).join("");

      document.getElementById("area-bars-wrap").classList.toggle("hidden", state.areaMode !== "bars");
      document.getElementById("area-cards-wrap").classList.toggle("hidden", state.areaMode !== "cards");

      renderAreaDrilldown(list);
    }

    function renderAreaDrilldown(list) {
      const area = list.find(a => a.id === state.selectedArea) || list[0];
      if (!area) return;
      document.getElementById("drill-tag").textContent = area.id;
      document.getElementById("drill-cn").textContent = area.cn;
      document.getElementById("drill-meta").textContent =
        "总积压 " + area.total + " · 高危 " + area.high + " · 待决策/补 " + area.waiting + " · >14d " + area.stale + " · 👍" + area.up + "/👎" + area.down;

      const subs = [
        { id: "all", label: "全部 (" + area.total + ")" },
        { id: "high", label: "P0/P1 (" + area.high + ")" },
        { id: "actionable", label: "待处置 (" + area.actionable + ")" },
        { id: "waiting", label: "待决策/补 (" + area.waiting + ")" },
        { id: "fast", label: "有PR/快清 (" + area.fast + ")" }
      ];
      document.getElementById("drill-subfilters").innerHTML = subs.map(s =>
        '<button class="pill-btn ' + (state.drillBucket === s.id ? "active" : "") + '" onclick="setDrillBucket(\\'' + s.id + '\\')">' + s.label + '</button>'
      ).join("");

      const filtered = area.items
        .filter(i => state.drillBucket === "all" || i.bucket === state.drillBucket)
        .sort((a, b) => (a.bucket === "high" ? -1 : 0) - (b.bucket === "high" ? -1 : 0) || b.n - a.n);

      const wrap = document.getElementById("drill-list");
      if (!filtered.length) {
        wrap.innerHTML = '<div class="empty">当前条件下无积压工单</div>';
        return;
      }
      wrap.innerHTML = filtered.map(i =>
        '<div class="drill-row" onclick="openDrawer(' + i.n + ',\\'business\\')">' +
          '<div style="min-width:0;flex:1;">' +
            '<div class="drill-title-line">' +
              '<span class="mono c-muted">#' + i.n + '</span>' +
              prioBadge(i.prio) +
              '<span class="truncate" style="font-weight:500;">' + esc(i.title) + '</span>' +
            '</div>' +
            '<div class="drill-sub num">' +
              '<span>' + esc(i.actionLabel) + '</span>' +
              (i.owner ? '<span>· @' + esc(i.owner) + '</span>' : '') +
              '<span class="' + (i.age >= 14 ? 'c-warn' : '') + '">· ' + i.age + 'd</span>' +
            '</div>' +
          '</div>' +
          '<div style="flex-shrink:0;">' + fbBadge(i.fb) + '</div>' +
        '</div>'
      ).join("");
    }

    window.selectArea = function(id) {
      state.selectedArea = id;
      state.drillBucket = "all";
      renderAreas();
    };
    window.selectAreaFromCard = function(id) {
      state.selectedArea = id;
      state.drillBucket = "all";
      state.areaMode = "bars";
      syncAreaModeBtns();
      renderAreas();
    };
    window.jumpArea = function(id) {
      state.selectedArea = id;
      state.drillBucket = "all";
      state.areaMode = "bars";
      syncAreaModeBtns();
      switchTab("areas");
    };
    window.setDrillBucket = function(b) {
      state.drillBucket = b;
      renderAreas();
    };
    function syncAreaModeBtns() {
      document.getElementById("btn-mode-bars").classList.toggle("active", state.areaMode === "bars");
      document.getElementById("btn-mode-cards").classList.toggle("active", state.areaMode === "cards");
    }

    // ==================== TAB 3: ISSUES TABLE ====================
    function renderIssues() {
      document.getElementById("f-area").value = state.fArea;
      document.getElementById("f-bucket").value = state.fBucket;
      document.getElementById("f-kind").value = state.fKind;
      document.getElementById("f-state").value = state.fState;
      document.getElementById("f-fb").value = state.fFb;

      const q = state.fSearch.trim().toLowerCase();
      const rows = ITEMS.filter(i => {
        if (state.fState === "open" && !i.isOpen) return false;
        if (state.fKind !== "all" && i.kind !== state.fKind) return false;
        if (state.fBucket !== "all" && i.bucket !== state.fBucket) return false;
        if (state.fFb !== "all" && i.fb !== state.fFb) return false;
        if (state.fArea !== "all") {
          if (state.fArea === "unassigned" && i.area !== null) return false;
          if (state.fArea !== "unassigned" && i.area !== state.fArea) return false;
        }
        if (q && !(String(i.n) + " " + i.title + " " + i.owner + " " + (i.area || "")).toLowerCase().includes(q)) return false;
        return true;
      }).sort((a, b) => b.n - a.n);

      document.getElementById("f-count").textContent = "共 " + rows.length + " 条";
      const slice = rows.slice(0, state.issueLimit);
      document.getElementById("issues-tbody").innerHTML = slice.length ? slice.map(i =>
        '<tr class="tr-click" onclick="openDrawer(' + i.n + ',\\'business\\')">' +
          '<td class="mono c-muted">#' + i.n + '</td>' +
          '<td style="max-width:420px;"><div class="truncate" style="font-weight:500;">' + (i.kind === "pr" ? '<span class="badge b-neutral mono" style="margin-right:5px;">PR</span>' : '') + esc(i.title) + '</div></td>' +
          '<td class="mono c-muted">' + esc(i.area || "-") + '</td>' +
          '<td>' + prioBadge(i.prio) + '</td>' +
          '<td>' + esc(i.actionLabel) + '</td>' +
          '<td class="c-muted truncate" style="max-width:116px;">' + (i.owner ? "@" + esc(i.owner) : "-") + '</td>' +
          '<td class="ta-r num ' + (i.age >= 14 ? "c-warn" : "c-muted") + '">' + i.age + 'd</td>' +
          '<td class="ta-r">' + fbBadge(i.fb) + '</td>' +
        '</tr>'
      ).join("") : '<tr><td colspan="8" class="empty">无匹配工单</td></tr>';

      const moreWrap = document.getElementById("issues-more-wrap");
      moreWrap.classList.toggle("hidden", rows.length <= state.issueLimit);
      if (rows.length > state.issueLimit) {
        document.getElementById("btn-load-more").textContent = "加载更多（剩余 " + (rows.length - state.issueLimit) + " 条）";
      }
    }

    // ==================== TAB 4: QUALITY & REGRESSION ====================
    function renderQuality() {
      const es = DATA.qualityView?.evalScorecard || {};
      const ds = DATA.datasetView?.summary || {};
      const k = DATA.kpis || {};

      document.getElementById("q-kpis").innerHTML =
        '<div class="kpi-card"><div class="kpi-label">业务验收准确率</div><div class="kpi-row"><span class="kpi-val num c-good">' + (es.ratedCount ? (es.strictAccuracyPct ?? 0) + "%" : "待验收") + '</span></div><div class="kpi-foot num">👍 ' + (es.accurateCount || 0) + ' · 👎 ' + (es.inaccurateCount || 0) + '（已评 ' + (es.ratedCount || 0) + ' 条）</div></div>' +
        '<div class="kpi-card"><div class="kpi-label">Good Case 保持率</div><div class="kpi-row"><span class="kpi-val num c-good">' + (ds.goodPassRate ?? 0) + '%</span></div><div class="kpi-foot num">' + (ds.goodPassCount || 0) + ' / ' + (ds.goodCount || 0) + ' 无回退</div></div>' +
        '<div class="kpi-card"><div class="kpi-label">Badcase 修复率</div><div class="kpi-row"><span class="kpi-val num ' + ((ds.badFixRate ?? 0) >= 80 ? 'c-good' : 'c-warn') + '">' + (ds.badFixRate ?? 0) + '%</span></div><div class="kpi-foot num">' + (ds.badFixedCount || 0) + ' / ' + (ds.badHistoryCount || 0) + ' 已通过回归</div></div>' +
        '<div class="kpi-card"><div class="kpi-label">证据源码核验率</div><div class="kpi-row"><span class="kpi-val num">' + (k.evidenceValidRate ?? 0) + '%</span></div><div class="kpi-foot num">安全误关 ' + ((k.safetyViolationCount || 0) + (k.falseCloseCount || 0)) + ' · 改标率 ' + (k.humanOverrideRate ?? 0) + '%</div></div>';

      const cases = DATA.datasetView?.cases || [];
      const pills = [
        { id: "all", label: "全部 (" + cases.length + ")" },
        { id: "bad", label: "Badcase (" + cases.filter(c => c.caseType === "bad").length + ")" },
        { id: "good", label: "Good (" + cases.filter(c => c.caseType === "good").length + ")" },
        { id: "failing", label: "未修复/退化 (" + cases.filter(c => c.regressionStatus === "failing" || c.regressionStatus === "regressed").length + ")" }
      ];
      document.getElementById("q-ds-pills").innerHTML = pills.map(p =>
        '<button class="pill-btn ' + (state.dsFilter === p.id ? "active" : "") + '" onclick="setDsFilter(\\'' + p.id + '\\')">' + p.label + '</button>'
      ).join("");

      const q = state.dsSearch.trim().toLowerCase();
      const filtered = cases.filter(c => {
        if (state.dsFilter === "bad" && c.caseType !== "bad") return false;
        if (state.dsFilter === "good" && c.caseType !== "good") return false;
        if (state.dsFilter === "failing" && c.regressionStatus !== "failing" && c.regressionStatus !== "regressed") return false;
        if (q && !(String(c.itemNumber) + " " + (c.title || "") + " " + (c.reason || "")).toLowerCase().includes(q)) return false;
        return true;
      });

      document.getElementById("q-ds-tbody").innerHTML = filtered.length ? filtered.map(c => {
        const it = ITEMS_BY_NUM.get(Number(c.itemNumber));
        const typeBadge = c.caseType === "good"
          ? '<span class="badge b-primary">Good</span>'
          : '<span class="badge b-warn">Badcase</span>';
        const st = c.regressionStatus || "passing";
        const stBadge = (st === "fixed" || st === "passing" || st === "passed")
          ? '<span class="badge b-good">' + (c.caseType === "bad" ? "已修复" : "通过") + '</span>'
          : '<span class="badge b-error">' + esc(st) + '</span>';
        return '<tr class="tr-click" onclick="openDrawer(' + Number(c.itemNumber) + ',\\'dev\\')">' +
          '<td class="mono c-muted">#' + c.itemNumber + '</td>' +
          '<td>' + typeBadge + '</td>' +
          '<td class="mono c-muted">' + esc(it?.area || "-") + '</td>' +
          '<td style="max-width:520px;"><div style="font-weight:500;" class="truncate">' + esc(c.title || "") + '</div><div class="c-muted truncate" style="font-size:11.5px;">' + esc(c.reason || "") + '</div></td>' +
          '<td class="ta-r">' + stBadge + '</td>' +
        '</tr>';
      }).join("") : '<tr><td colspan="5" class="empty">暂无验证集记录</td></tr>';

      // Confusion matrix
      const cm = DATA.qualityView?.confusionMatrix || {};
      document.getElementById("q-matrix").innerHTML =
        '<div class="stat-box"><div class="kpi-label">AI 保留 · 仍 Open</div><div class="strip-val num">' + (cm.aiKeepOpen_humanOpen ?? 0) + '</div></div>' +
        '<div class="stat-box"><div class="kpi-label">AI 建议关 · 仍 Open</div><div class="strip-val num">' + (cm.aiClose_humanOpen ?? 0) + '</div></div>' +
        '<div class="stat-box"><div class="kpi-label">AI 建议关 · 人工关</div><div class="strip-val num c-good">' + (cm.aiClose_humanClosed ?? 0) + '</div></div>' +
        '<div class="stat-box"><div class="kpi-label">人机强冲突 (误关)</div><div class="strip-val num ' + ((cm.aiClose_humanAcceptedConflict || 0) ? 'c-error' : 'c-good') + '">' + (cm.aiClose_humanAcceptedConflict ?? 0) + '</div></div>';

      // Top warnings
      const wb = (DATA.qualityView?.warningBreakdown || []).slice(0, 4);
      document.getElementById("q-warnings").innerHTML = wb.length ? wb.map(w =>
        '<div class="tile"><span class="truncate">' + esc(w.label || w.code) + '</span><span class="mono num" style="font-weight:600;">' + (w.count || 0) + '</span></div>'
      ).join("") : '<div class="c-muted" style="font-size:12px;">暂无护栏剥离记录</div>';

      // Per-label precision
      const lstats = (DATA.qualityView?.labelStats || []).slice(0, 10);
      document.getElementById("q-labels-tbody").innerHTML = lstats.length ? lstats.map(l =>
        '<tr>' +
          '<td class="mono">' + esc(l.label) + '</td>' +
          '<td class="ta-r num">' + (l.aiProposedTotal ?? 0) + '</td>' +
          '<td class="ta-r num">' + (l.keptByHumanCount ?? 0) + '</td>' +
          '<td class="ta-r num ' + ((l.removedByHumanCount || 0) ? 'c-error' : 'c-muted') + '">' + (l.removedByHumanCount ?? 0) + '</td>' +
          '<td class="ta-r num ' + ((l.addedByHumanCount || 0) ? 'c-warn' : 'c-muted') + '">' + (l.addedByHumanCount ?? 0) + '</td>' +
          '<td class="ta-r num" style="font-weight:600;">' + (l.precisionPct ?? 100) + '%</td>' +
        '</tr>'
      ).join("") : '<tr><td colspan="6" class="empty">暂无标签统计</td></tr>';
    }
    window.setDsFilter = function(f) { state.dsFilter = f; renderQuality(); };

    // ==================== TAB 5: COST & ENGINEERING ====================
    function renderCost() {
      const k = DATA.kpis || {};
      const medCost = k.medianCostUsd ?? 0.62;
      const avgCost = k.avgCostUsd ?? 0.89;

      document.getElementById("c-kpis").innerHTML =
        '<div class="kpi-card"><div class="kpi-label">单次中位成本</div><div class="kpi-row"><span class="kpi-val num">' + fmtUsd(medCost) + '</span><span class="kpi-tag num">均值 ' + fmtUsd(avgCost) + '</span></div><div class="kpi-foot num">累计 ' + (k.metaRunsCount || 0) + ' 次 · ' + fmtUsd(k.totalCostUsd) + '</div></div>' +
        '<div class="kpi-card"><div class="kpi-label">AI 评审中位耗时</div><div class="kpi-row"><span class="kpi-val num">' + fmtDur(k.medianLatencySec) + '</span><span class="kpi-tag num">P95 ' + fmtDur(k.p95LatencySec) + '</span></div><div class="kpi-foot c-warn num">含 Runner 准备中位 ' + fmtDur(k.medianJobDurationSec) + '</div></div>' +
        '<div class="kpi-card"><div class="kpi-label">Prompt Cache 命中率</div><div class="kpi-row"><span class="kpi-val num c-good">' + (k.avgCacheHitRate ?? 0) + '%</span><span class="kpi-tag num">均 ' + (k.avgTurns ?? 0) + ' 轮</span></div><div class="kpi-foot num">均读缓存 ' + fmtTok(k.avgCacheReadTokens) + ' tok/单</div></div>' +
        '<div class="kpi-card"><div class="kpi-label">近 7 天运行成功率</div><div class="kpi-row"><span class="kpi-val num ' + ((k.runSuccessRate ?? 0) >= 95 ? 'c-good' : 'c-warn') + '">' + (k.runSuccessRate ?? 0) + '%</span><span class="kpi-tag num">' + (k.successfulRuns || 0) + ' / ' + (k.totalRuns || 0) + '</span></div><div class="kpi-foot num">历史总调度 ' + (k.allTimeRuns || 0) + ' 次</div></div>';

      // Stage latency breakdown from items with stageTimings
      const timed = ITEMS.map(x => x.raw.stageTimings).filter(Boolean);
      const avgOf = fn => timed.length ? timed.reduce((s, t) => s + (Number(fn(t)) || 0), 0) / timed.length : 0;
      const stRunner = avgOf(t => (t.runnerSetupSec || 0) + (t.checkoutSec || 0));
      const stAgent = avgOf(t => t.agentSec || 0);
      const stCtx = avgOf(t => (t.preflightSec || 0) + (t.contextSec || 0));
      const stVerify = avgOf(t => (t.verifySec || 0) + (t.publishSec || 0));
      const stSum = Math.max(1, stRunner + stAgent + stCtx + stVerify);
      const stList = [
        { name: "Runner & 检出", sec: stRunner, cls: "seg-wait", color: "var(--warning)" },
        { name: "Agent 多轮推理", sec: stAgent, cls: "seg-act", color: "var(--chart-1)" },
        { name: "上下文装配", sec: stCtx, cls: "seg-c2", color: "var(--chart-2)" },
        { name: "护栏核验 & 回写", sec: stVerify, cls: "seg-fast", color: "var(--success)" }
      ];
      document.getElementById("c-stage-total").textContent = "单次全流程均值 " + fmtDur(stSum);
      document.getElementById("c-stage-bar").innerHTML = stList.map(s => {
        const pct = ((s.sec / stSum) * 100).toFixed(1);
        return '<div class="' + s.cls + '" style="width:' + pct + '%" title="' + s.name + ': ' + fmtDur(s.sec) + '"></div>';
      }).join("");
      document.getElementById("c-stage-tiles").innerHTML = stList.map(s => {
        const pct = Math.round((s.sec / stSum) * 100);
        return '<div class="tile"><span class="legend-item"><span class="swatch" style="background:' + s.color + '"></span>' + s.name + '</span><span class="mono num" style="font-weight:600;">' + fmtDur(s.sec) + ' <span class="c-muted" style="font-weight:400;">(' + pct + '%)</span></span></div>';
      }).join("");

      // Token breakdown
      const tCache = k.avgCacheReadTokens || 0;
      const tIn = k.avgInputTokens || 0;
      const tOut = k.avgOutputTokens || 0;
      const tSum = Math.max(1, tCache + tIn + tOut);
      const tokRows = [
        { label: "Cache Read（缓存命中读取）", val: tCache, cls: "seg-fast" },
        { label: "Uncached Input（新增上下文）", val: tIn, cls: "seg-act" },
        { label: "Output（推理与结构化输出）", val: tOut, cls: "seg-wait" }
      ];
      document.getElementById("c-tok-total").textContent = "单均 " + fmtTok(tSum) + " tokens";
      document.getElementById("c-tok-bars").innerHTML = tokRows.map(r => {
        const pct = ((r.val / tSum) * 100).toFixed(1);
        return '<div>' +
          '<div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:4px;"><span>' + r.label + '</span><span class="mono num">' + fmtTok(r.val) + ' <span class="c-muted">(' + pct + '%)</span></span></div>' +
          '<div class="stack-bar sm"><div class="' + r.cls + '" style="width:' + Math.max(2, Number(pct)) + '%"></div></div>' +
        '</div>';
      }).join("");

      const byKind = DATA.engineeringView?.costByKind || [];
      document.getElementById("c-kind-tiles").innerHTML = byKind.map(bk =>
        '<div class="tile"><span class="c-muted">' + esc(bk.group) + ' 均价 / 均轮</span><span class="mono num" style="font-weight:600;">' + fmtUsd(bk.avgCostUsd) + ' · ' + (bk.avgTurns ?? "-") + 't</span></div>'
      ).join("");

      // ROI Simulator profile buttons
      const optCost = Number((medCost * 0.72).toFixed(2));
      const profiles = [
        { label: "当前中位 (" + fmtUsd(medCost) + "/单)", val: Number(medCost.toFixed(2)) },
        { label: "优化目标 (" + fmtUsd(optCost) + "/单)", val: optCost },
        { label: "保守均值 (" + fmtUsd(avgCost) + "/单)", val: Number(avgCost.toFixed(2)) }
      ];
      document.getElementById("roi-profile-btns").innerHTML = profiles.map(p =>
        '<button class="pill-btn ' + (Math.abs(state.roiUnit - p.val) < 0.005 ? "active" : "") + '" onclick="setRoiUnit(' + p.val + ')">' + p.label + '</button>'
      ).join("");
      updateRoiReadout();

      // Cost Outliers
      const outliers = (DATA.engineeringView?.outliers || []).slice(0, 8);
      document.getElementById("c-outliers-tbody").innerHTML = outliers.length ? outliers.map(o => {
        const it = ITEMS_BY_NUM.get(Number(o.itemNumber));
        const title = o.title || it?.title || ("#" + o.itemNumber);
        return '<tr class="tr-click" onclick="openDrawer(' + Number(o.itemNumber) + ',\\'dev\\')">' +
          '<td class="mono c-muted">#' + o.itemNumber + '</td>' +
          '<td style="max-width:300px;"><div class="truncate" style="font-weight:500;">' + esc(title) + '</div></td>' +
          '<td class="ta-r mono num ' + ((o.numTurns || 0) >= 35 ? 'c-warn' : '') + '">' + (o.numTurns ?? "-") + '</td>' +
          '<td class="ta-r mono num c-muted">' + fmtDur(o.reviewDurationSec) + '</td>' +
          '<td class="ta-r mono num c-error" style="font-weight:600;">' + fmtUsd(o.costUsd) + '</td>' +
        '</tr>';
      }).join("") : '<tr><td colspan="5" class="empty">暂无高耗记录</td></tr>';

      // Recent runs
      const runs = (DATA.recentRuns || []).slice(0, 8);
      const fail7d = (DATA.engineeringView?.failureTaxonomy || []).reduce((s, f) => s + (f.count7d || 0), 0);
      const fp = document.getElementById("c-fail-pill");
      fp.textContent = fail7d ? ("7d 故障 " + fail7d) : "7d 0 故障";
      fp.className = "badge " + (fail7d ? "b-warn" : "b-good");

      document.getElementById("c-runs-tbody").innerHTML = runs.length ? runs.map(r => {
        const ok = r.conclusion === "success";
        return '<tr>' +
          '<td class="mono"><a href="' + esc(r.runUrl || "#") + '" target="_blank" rel="noopener">#' + String(r.runId || "").slice(-6) + '</a></td>' +
          '<td class="mono">' + (r.itemNumber ? '<a href="javascript:void(0)" onclick="openDrawer(' + Number(r.itemNumber) + ',\\'dev\\')">#' + r.itemNumber + '</a>' : '-') + '</td>' +
          '<td class="ta-r mono num c-muted">' + fmtDur(r.reviewDurationSec || r.jobDurationSec) + '</td>' +
          '<td class="ta-r"><span class="badge ' + (ok ? "b-good" : "b-error") + '">' + (ok ? "成功" : esc(r.conclusion || "失败")) + '</span></td>' +
        '</tr>';
      }).join("") : '<tr><td colspan="4" class="empty">暂无调度流水</td></tr>';

      const fTax = (DATA.engineeringView?.failureTaxonomy || []).filter(f => (f.countAllTime || 0) > 0).slice(0, 4);
      document.getElementById("c-fail-strip").innerHTML = fTax.length
        ? '<span class="card-meta" style="margin-right:4px;">历史故障分类:</span>' + fTax.map(f =>
            '<span class="badge b-neutral num">' + esc(f.label.split(" ")[0]) + ' 7d:' + (f.count7d || 0) + ' / 累计:' + (f.countAllTime || 0) + '</span>'
          ).join("")
        : '<span class="card-meta">无历史故障记录</span>';
    }

    function updateRoiReadout() {
      const vol = state.roiVol;
      const monthly = Math.round(vol * state.roiUnit);
      const savedHrs = Math.round(vol * 0.2);
      const fte = (savedHrs / 160).toFixed(1);
      document.getElementById("roi-vol-label").textContent = vol + " 单/月";
      document.getElementById("roi-cost").textContent = "$" + monthly.toLocaleString();
      document.getElementById("roi-hours").textContent = savedHrs + " h/月";
      document.getElementById("roi-fte").textContent = fte + " 人月";
    }
    window.setRoiUnit = function(v) { state.roiUnit = v; renderCost(); };

    // ==================== SLIDE-OVER DRAWER ====================
    window.openDrawer = function(num, mode) {
      const it = ITEMS_BY_NUM.get(Number(num));
      if (!it) return;
      state.drawerItem = it;
      state.drawerMode = mode || "business";
      renderDrawer();
      document.getElementById("drawer-backdrop").classList.remove("hidden");
    };

    function renderDrawer() {
      const it = state.drawerItem;
      if (!it) return;
      const r = it.raw;
      document.querySelectorAll("[data-drmode]").forEach(b => {
        b.classList.toggle("active", b.dataset.drmode === state.drawerMode);
      });

      document.getElementById("dr-badges").innerHTML =
        '<span class="mono c-muted">#' + it.n + '</span>' +
        prioBadge(it.prio) +
        (it.area ? '<span class="badge b-primary mono">' + esc(it.area) + '</span>' : '') +
        '<span class="badge b-neutral">' + esc(it.repro) + '</span>' +
        fbBadge(it.fb);
      document.getElementById("dr-title").textContent = it.title;
      document.getElementById("dr-owner").textContent = it.owner ? ("推荐跟进：@" + it.owner) : "推荐跟进：待分配";
      document.getElementById("dr-item-link").href = it.url;
      const cLink = document.getElementById("dr-comment-link");
      if (it.commentUrl) { cLink.href = it.commentUrl; cLink.classList.remove("hidden"); }
      else { cLink.classList.add("hidden"); }

      const body = document.getElementById("dr-body");
      if (state.drawerMode === "business") {
        const evList = (r.evidence || []).slice(0, 6);
        const owners = (r.likelyOwners || []).slice(0, 3);
        body.innerHTML =
          '<div class="drawer-box"><div class="drawer-box-title">评审结论摘要</div><div class="c-muted">' + esc(it.summary || "暂无摘要") + '</div></div>' +
          (it.nextText ? '<div class="drawer-box" style="background:var(--primary-soft);border-color:var(--primary-border);"><div class="drawer-box-title" style="color:var(--primary);">建议下一步动作</div><div>' + esc(it.nextText) + '</div></div>' : '') +
          '<div class="grid-3">' +
            '<div class="stat-box"><div class="kpi-label">分流动作</div><div style="font-weight:600;margin-top:2px;">' + esc(it.actionLabel) + '</div></div>' +
            '<div class="stat-box"><div class="kpi-label">账龄 / 状态</div><div class="num" style="font-weight:600;margin-top:2px;">' + it.age + 'd · ' + (it.isOpen ? 'Open' : 'Closed') + '</div></div>' +
            '<div class="stat-box"><div class="kpi-label">复现级别</div><div style="font-weight:600;margin-top:2px;">' + esc(it.repro) + '</div></div>' +
          '</div>' +
          (owners.length ? '<div><div class="drawer-box-title">源码归属推荐 Owner</div><div style="display:flex;flex-direction:column;gap:6px;">' + owners.map(o => {
            const p = typeof o === "string" ? o : (o.person || "-");
            const role = typeof o === "object" && o.role ? " · " + o.role : "";
            const files = typeof o === "object" && o.files?.length ? '<div class="mono c-muted" style="font-size:11px;margin-top:2px;">' + esc(o.files.slice(0, 2).join(", ")) + '</div>' : '';
            return '<div class="ev-item"><strong>@' + esc(p) + '</strong><span class="c-muted">' + esc(role) + '</span>' + files + '</div>';
          }).join("") + '</div></div>' : '') +
          (evList.length ? '<div><div class="drawer-box-title">核验源码证据 (' + (r.verifiedEvidenceCount ?? evList.length) + ')</div><div style="display:flex;flex-direction:column;gap:6px;">' + evList.map(ev => {
            const text = typeof ev === "string" ? ev : ((ev.path || ev.file || "") + (ev.lines ? ":" + ev.lines : "") + (ev.claim || ev.summary || ev.reason ? " — " + (ev.claim || ev.summary || ev.reason) : ""));
            return '<div class="ev-item mono" style="font-size:11.5px;">' + esc(text) + '</div>';
          }).join("") + '</div></div>' : '') +
          '<div><div class="drawer-box-title">当前标签</div><div style="display:flex;flex-wrap:wrap;gap:5px;">' +
            (it.labels.length ? it.labels.map(l => '<span class="badge b-neutral mono">' + esc(l) + '</span>').join("") : '<span class="c-muted">无</span>') +
          '</div></div>';
      } else {
        const st = r.stageTimings || {};
        const warns = r.warnings || [];
        body.innerHTML =
          '<div class="grid-3">' +
            '<div class="stat-box"><div class="kpi-label">费用</div><div class="strip-val num" style="font-size:18px;">' + fmtUsd(r.costUsd) + '</div></div>' +
            '<div class="stat-box"><div class="kpi-label">轮数 / 耗时</div><div class="strip-val num" style="font-size:18px;">' + (r.numTurns ?? "-") + 't · ' + fmtDur(r.reviewDurationSec) + '</div></div>' +
            '<div class="stat-box"><div class="kpi-label">Cache 命中</div><div class="strip-val num c-good" style="font-size:18px;">' + (r.cacheHitRate != null ? r.cacheHitRate + "%" : "-") + '</div></div>' +
          '</div>' +
          '<div class="drawer-box"><div class="drawer-box-title">模型与版本指纹</div><div class="mono c-muted" style="font-size:11.5px;">' +
            'model=' + esc(r.model || "-") + ' · prompt=' + esc(r.promptVersion || "-") + ' · schema=' + esc(r.schemaVersion || "-") +
            (r.runUrl ? '<br/><a href="' + esc(r.runUrl) + '" target="_blank" rel="noopener">Actions Run #' + esc(r.runId) + ' ↗</a>' : '') +
          '</div></div>' +
          '<div class="drawer-box"><div class="drawer-box-title">Token 与阶段耗时</div><div class="mono c-muted num" style="font-size:11.5px;">' +
            'Input: ' + fmtTok(r.inputTokens) + ' · CacheRead: ' + fmtTok(r.cacheReadTokens) + ' · Output: ' + fmtTok(r.outputTokens) +
            '<br/>Runner: ' + fmtDur(st.runnerSetupSec) + ' · Checkout: ' + fmtDur(st.checkoutSec) + ' · Agent: ' + fmtDur(st.agentSec) + ' · Verify: ' + fmtDur(st.verifySec) +
          '</div></div>' +
          '<div class="drawer-box"><div class="drawer-box-title">护栏告警与剥离证据 (' + warns.length + ')</div>' +
            (warns.length ? warns.map(w => '<div class="mono c-warn" style="font-size:11.5px;margin-top:4px;word-break:break-word;">• ' + esc(w) + '</div>').join("") : '<div class="c-good">无告警，证据全部核验通过</div>') +
          '</div>';
      }
    }

    function closeDrawer() {
      document.getElementById("drawer-backdrop").classList.add("hidden");
    }

    // ==================== EXPORTS ====================
    function exportCsv() {
      const headers = ["number", "kind", "state", "area", "priority", "action", "owner", "age_days", "feedback", "cost_usd", "turns", "title", "url"];
      const lines = [headers.join(",")].concat(
        ITEMS.map(i => [i.n, i.kind, i.isOpen ? "OPEN" : "CLOSED", i.area || "", i.prio, i.actionLabel, i.owner, i.age, i.fb, i.costUsd ?? "", i.numTurns ?? "", i.title, i.url]
          .map(v => '"' + String(v ?? "").replace(/"/g, '""') + '"').join(","))
      );
      const blob = new Blob(["\\uFEFF" + lines.join("\\n")], { type: "text/csv;charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "vllm-ascend-ai-review.csv";
      a.click();
    }

    function exportDatasetJson() {
      const payload = {
        schemaVersion: "golden-dataset/v1",
        generatedAt: DATA.generatedAt,
        targetRepo: DATA.targetRepo,
        summary: DATA.datasetView?.summary || {},
        cases: DATA.datasetView?.cases || []
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "golden-dataset.json";
      a.click();
    }

    // ==================== WIRE EVENTS ====================
    document.querySelectorAll(".tab-btn").forEach(btn => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });
    document.querySelectorAll("#area-tier-pills .pill-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        state.areaTier = btn.dataset.tier;
        document.querySelectorAll("#area-tier-pills .pill-btn").forEach(b => b.classList.toggle("active", b.dataset.tier === state.areaTier));
        renderAreas();
      });
    });
    document.getElementById("area-include-legacy").addEventListener("change", e => { state.includeLegacy = e.target.checked; renderAreas(); });
    document.getElementById("area-kind").addEventListener("change", e => { state.areaKind = e.target.value; renderAreas(); });
    document.getElementById("area-sort").addEventListener("change", e => { state.areaSort = e.target.value; renderAreas(); });
    document.getElementById("btn-mode-bars").addEventListener("click", () => { state.areaMode = "bars"; syncAreaModeBtns(); renderAreas(); });
    document.getElementById("btn-mode-cards").addEventListener("click", () => { state.areaMode = "cards"; syncAreaModeBtns(); renderAreas(); });
    document.getElementById("drill-jump-all").addEventListener("click", e => {
      e.preventDefault();
      state.fArea = state.selectedArea || "all";
      state.fBucket = state.drillBucket;
      state.fState = "open";
      switchTab("issues");
    });

    document.getElementById("f-area").addEventListener("change", e => { state.fArea = e.target.value; state.issueLimit = 60; renderIssues(); });
    document.getElementById("f-bucket").addEventListener("change", e => { state.fBucket = e.target.value; state.issueLimit = 60; renderIssues(); });
    document.getElementById("f-kind").addEventListener("change", e => { state.fKind = e.target.value; state.issueLimit = 60; renderIssues(); });
    document.getElementById("f-state").addEventListener("change", e => { state.fState = e.target.value; state.issueLimit = 60; renderIssues(); });
    document.getElementById("f-fb").addEventListener("change", e => { state.fFb = e.target.value; state.issueLimit = 60; renderIssues(); });
    document.getElementById("f-search").addEventListener("input", e => { state.fSearch = e.target.value; state.issueLimit = 60; renderIssues(); });
    document.getElementById("btn-load-more").addEventListener("click", () => { state.issueLimit += 100; renderIssues(); });

    document.getElementById("q-ds-search").addEventListener("input", e => { state.dsSearch = e.target.value; renderQuality(); });
    document.getElementById("btn-export-ds").addEventListener("click", exportDatasetJson);
    document.getElementById("btn-csv").addEventListener("click", exportCsv);

    document.getElementById("roi-slider").addEventListener("input", e => { state.roiVol = Number(e.target.value); updateRoiReadout(); });

    document.getElementById("dr-close").addEventListener("click", closeDrawer);
    document.getElementById("drawer-backdrop").addEventListener("click", e => { if (e.target.id === "drawer-backdrop") closeDrawer(); });
    document.querySelectorAll("[data-drmode]").forEach(b => {
      b.addEventListener("click", () => { state.drawerMode = b.dataset.drmode; renderDrawer(); });
    });
    document.addEventListener("keydown", e => { if (e.key === "Escape") closeDrawer(); });

    // Theme toggle
    function applyTheme(t) {
      document.documentElement.setAttribute("data-theme", t);
      localStorage.setItem("va_dash_theme_v3", t);
    }
    document.getElementById("btn-theme").addEventListener("click", () => {
      const cur = document.documentElement.getAttribute("data-theme") || "light";
      applyTheme(cur === "dark" ? "light" : "dark");
    });
    applyTheme(localStorage.getItem("va_dash_theme_v3") || "light");

    initHeader();
    const initialHash = (location.hash || "").replace(/^#/, "");
    switchTab(initialHash || "overview", false);
  })();
  </script>
</body>
</html>
`;
}

function main() {
  const raw = readFileSync(DATA_PATH, "utf8");
  const data = JSON.parse(raw);

  mkdirSync(ASSETS_DIR, { recursive: true });
  mkdirSync(DOCS_DIR, { recursive: true });

  writeFileSync(join(ASSETS_DIR, "kpi-cards.svg"), renderKpiSvg(data), "utf8");
  writeFileSync(join(ASSETS_DIR, "distributions.svg"), renderDistributionsSvg(data), "utf8");
  writeFileSync(join(ROOT, "README.md"), renderReadme(data), "utf8");
  writeFileSync(join(DOCS_DIR, "index.html"), renderWebHtml(data), "utf8");
  writeFileSync(join(DOCS_DIR, "dashboard.json"), `${JSON.stringify(data, null, 2)}\n`, "utf8");
  writeFileSync(
    join(DOCS_DIR, "golden-dataset.json"),
    `${JSON.stringify(
      {
        schemaVersion: "golden-dataset/v1",
        generatedAt: data.generatedAt || new Date().toISOString(),
        targetRepo: data.targetRepo,
        serviceRepo: data.serviceRepo,
        summary: data.datasetView?.summary || {},
        cases: data.datasetView?.cases || [],
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  writeFileSync(join(DOCS_DIR, ".nojekyll"), "", "utf8");

  console.log("Rendered v3 5-tab docs/index.html, docs/dashboard.json, docs/golden-dataset.json, assets/*.svg, README.md");
}

main();
