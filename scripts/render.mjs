#!/usr/bin/env node
/**
 * Render `data/dashboard.json` (v2) into:
 *  - `docs/index.html`           (4-Page Role-Isolated Interactive Web Dashboard for GitHub Pages)
 *  - `docs/dashboard.json`       (Public JSON snapshot for direct fetch/export)
 *  - `assets/kpi-cards.svg`      (Vector KPI banner for README)
 *  - `assets/distributions.svg`  (2-panel vector chart for README)
 *  - `README.md`                 ( concise landing page linking to the 4 views on GitHub Pages)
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
  const k = data.kpis;
  const mv = data.maintainerView?.backlog || {};
  const cards = [
    {
      label: "快速分流减负占比",
      value: `${mv.fastTrackPct ?? 0}%`,
      sub: `${mv.fastTrackCount ?? 0}/${k.uniqueItemsReviewed} 单可快速处置`,
      accent: "#38bdf8",
    },
    {
      label: "高优/安全待指派",
      value: `${mv.urgentOpenCount ?? 0} 单`,
      sub: "P0/P1 · 精度 · 安全",
      accent: "#f97316",
    },
    {
      label: "安全与误关冲突",
      value: `${(k.safetyViolationCount || 0) + (k.falseCloseCount || 0)}`,
      sub: "零越界 · 零误关单",
      accent: "#22c55e",
    },
    {
      label: "证据确定性核验",
      value: `${k.evidenceValidRate}%`,
      sub: `${k.totalVerifiedEvidence}/${k.totalRawEvidence} 保留 (${k.badcaseCount} 诊断单)`,
      accent: k.evidenceValidRate >= 90 ? "#22c55e" : "#f59e0b",
    },
    {
      label: "诊断首响中位 / P95",
      value: k.medianLatencySec ? `${(k.medianLatencySec / 60).toFixed(1)}m` : "N/A",
      sub: k.p95LatencySec ? `P95 ${(k.p95LatencySec / 60).toFixed(1)}m` : "SLO <= 15m",
      accent: "#a78bfa",
    },
    {
      label: "单次成本 / Cache",
      value: k.medianCostUsd !== null ? `$${k.medianCostUsd.toFixed(2)}` : "N/A",
      sub: k.avgCacheHitRate !== null ? `Cache ${k.avgCacheHitRate}% · ${k.avgTurns}t` : "deepseek-v4.1-flash",
      accent: "#34d399",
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
    <rect width="${cardW}" height="112" rx="12" fill="#161b22" stroke="#30363d" stroke-width="1"/>
    <rect width="${cardW}" height="4" rx="2" fill="${c.accent}"/>
    <text x="14" y="30" fill="#8b949e" font-size="12" font-weight="600">${escXml(c.label)}</text>
    <text x="14" y="68" fill="#f0f6fc" font-size="27" font-weight="700">${escXml(c.value)}</text>
    <text x="14" y="95" fill="#8b949e" font-size="11">${escXml(c.sub)}</text>
  </g>`;
    })
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif">
  <rect width="${width}" height="${height}" rx="16" fill="#0d1117"/>
  ${cardSvgs}
</svg>
`;
}

function renderDistributionsSvg(data) {
  const width = 1120;
  const height = 340;

  const labelEntries = [
    ...Object.entries(data.distributions.byRoutingLabel).filter(([k]) => !k.startsWith("(")),
    ...Object.entries(data.distributions.byImpact),
  ]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 9);

  const maxLabel = Math.max(1, ...labelEntries.map(([, v]) => v));
  const leftBars = labelEntries
    .map(([label, count], idx) => {
      const y = 64 + idx * 28;
      const barW = Math.max(16, Math.round((count / maxLabel) * 230));
      const color = label.startsWith("ai-review:") ? "#38bdf8" : "#a78bfa";
      return `
    <text x="24" y="${y + 13}" fill="#c9d1d9" font-size="12">${escXml(label)}</text>
    <rect x="235" y="${y}" width="230" height="16" rx="4" fill="#21262d"/>
    <rect x="235" y="${y}" width="${barW}" height="16" rx="4" fill="${color}"/>
    <text x="${243 + barW}" y="${y + 13}" fill="#f0f6fc" font-size="12" font-weight="600">${count}</text>`;
    })
    .join("");

  const costItems = data.items
    .filter((i) => i.costUsd !== null)
    .slice(0, 8)
    .reverse();
  const maxCost = Math.max(1.0, ...costItems.map((i) => i.costUsd || 0));
  const rightBars = costItems
    .map((item, idx) => {
      const y = 64 + idx * 31;
      const barW = Math.max(12, Math.round(((item.costUsd || 0) / maxCost) * 240));
      const color = (item.costUsd || 0) <= 0.7 ? "#22c55e" : (item.costUsd || 0) <= 1.0 ? "#f59e0b" : "#ef4444";
      const tag = `${item.kind === "pr" ? "PR" : "#"} ${item.itemNumber}`;
      const info = `$${(item.costUsd || 0).toFixed(2)} · ${item.numTurns ?? "?"}t`;
      return `
    <text x="580" y="${y + 14}" fill="#c9d1d9" font-size="12" font-weight="600">${escXml(tag)}</text>
    <rect x="655" y="${y}" width="240" height="18" rx="4" fill="#21262d"/>
    <rect x="655" y="${y}" width="${barW}" height="18" rx="4" fill="${color}"/>
    <text x="908" y="${y + 14}" fill="#f0f6fc" font-size="12">${escXml(info)}</text>`;
    })
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif">
  <rect width="${width}" height="${height}" rx="16" fill="#0d1117"/>
  <rect x="14" y="14" width="530" height="312" rx="12" fill="#161b22" stroke="#30363d"/>
  <text x="28" y="42" fill="#f0f6fc" font-size="15" font-weight="700">分诊路由 &amp; 影响面分布</text>
  ${leftBars || '<text x="28" y="90" fill="#8b949e" font-size="13">暂无标签数据</text>'}

  <rect x="562" y="14" width="544" height="312" rx="12" fill="#161b22" stroke="#30363d"/>
  <text x="580" y="42" fill="#f0f6fc" font-size="15" font-weight="700">单次评审成本与多轮探索趋势 (USD / Turns)</text>
  ${rightBars || '<text x="580" y="90" fill="#8b949e" font-size="13">暂无费用遥测数据</text>'}
</svg>
`;
}

function renderReadme(data) {
  const updatedCst = formatCst(data.generatedAt);
  const gateRows = data.gates
    .map((g) => {
      const icon = g.status === "PASS" ? "PASS" : g.status === "WARN" ? "WARN" : "FAIL";
      return `| **${escMd(g.pillarLabel)}** | **${escMd(g.name)}** | \`${escMd(g.target)}\` | **${escMd(g.actual)}** | \`${icon}\` | ${escMd(g.note)} |`;
    })
    .join("\n");

  return `# vLLM-Ascend AI Review 业务与工程双视角看板 (v2)

> **在线交互式看板（支持深浅主题切换 / 四角色视图 / 双视角抽屉）**：
> ### **[${PAGES_URL}](${PAGES_URL})**
>
> - **视图 1 · [社区分诊工作台](${PAGES_URL}#maintainer)**（面向 \`vllm-ascend\` Maintainer：高优待指派队列、10 秒快速清理池、同类根因聚类、推荐 Owner 路由）
> - **视图 2 · [质量对齐与坏例闭环](${PAGES_URL}#quality)**（面向 \`ai-review\` 算法/规则开发者：人机一致性矩阵、逐标签改标归因、确定性护栏剥离根因与修复处方、Badcase 工作台）
> - **视图 3 · [工程效能与成本剖析](${PAGES_URL}#engineering)**（面向 \`ai-review\` 系统工程开发者：阶段耗时拆解、Token 成本结构、长尾高耗异常单、历史故障分类）
> - **视图 4 · [阶段准入门禁与社区 ROI](${PAGES_URL}#governance)**（面向社区 TC 与汇报：三阶段准入红绿灯 + 基于 \`vllm-ascend\` 近 90 天 722 单真实基线的月度成本/工时测算器）

- **最近自动刷新**：\`${updatedCst}\`（GitHub Actions 每 4 小时自动采集并部署）
- **数据源**：服务仓 [\`${data.serviceRepo}\`](https://github.com/${data.serviceRepo}) · 目标仓 [\`${data.targetRepo}\`](https://github.com/${data.targetRepo}) · 社区基线 \`vllm-project/vllm-ascend\` (90d / 722 closed issues)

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
<html lang="zh-CN" data-theme="dark">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>vLLM-Ascend AI Review 业务分诊与研发诊断看板</title>
  <style>
    :root, [data-theme="dark"] {
      --bg: #0b0f17;
      --bg-elev: #131a26;
      --bg-card: #161e2e;
      --bg-hover: #1d273b;
      --bg-subtle: #0f1522;
      --border: #263248;
      --border-strong: #364869;
      --text: #e6edf7;
      --text-muted: #93a3bf;
      --text-dim: #647593;
      --accent: #38bdf8;
      --accent-soft: rgba(56, 189, 248, 0.14);
      --purple: #a78bfa;
      --purple-soft: rgba(167, 139, 250, 0.14);
      --good: #22c55e;
      --good-soft: rgba(34, 197, 94, 0.14);
      --warn: #f59e0b;
      --warn-soft: rgba(245, 158, 11, 0.15);
      --danger: #ef4444;
      --danger-soft: rgba(239, 68, 68, 0.15);
      --shadow: 0 12px 32px rgba(0, 0, 0, 0.42);
      --code-bg: #0b101b;
    }

    [data-theme="light"] {
      --bg: #f3f6fb;
      --bg-elev: #ffffff;
      --bg-card: #ffffff;
      --bg-hover: #edf2fa;
      --bg-subtle: #f8fafd;
      --border: #d8e1ef;
      --border-strong: #b8c7df;
      --text: #0f172a;
      --text-muted: #475569;
      --text-dim: #64748b;
      --accent: #0284c7;
      --accent-soft: rgba(2, 132, 199, 0.11);
      --purple: #7c3aed;
      --purple-soft: rgba(124, 58, 237, 0.11);
      --good: #16a34a;
      --good-soft: rgba(22, 163, 74, 0.12);
      --warn: #d97706;
      --warn-soft: rgba(217, 119, 6, 0.12);
      --danger: #dc2626;
      --danger-soft: rgba(220, 38, 38, 0.11);
      --shadow: 0 10px 26px rgba(15, 23, 42, 0.08);
      --code-bg: #f1f5f9;
    }

    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
      font-size: 14px;
      line-height: 1.55;
      -webkit-font-smoothing: antialiased;
    }
    a { color: var(--accent); text-decoration: none; }
    a:hover { text-decoration: underline; }
    code, pre {
      font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
      font-size: 12px;
    }

    /* Top Bar */
    .topbar {
      position: sticky;
      top: 0;
      z-index: 40;
      background: var(--bg-elev);
      border-bottom: 1px solid var(--border);
      backdrop-filter: blur(10px);
    }
    .topbar-inner {
      max-width: 1440px;
      margin: 0 auto;
      padding: 12px 24px 0;
    }
    .brand-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      flex-wrap: wrap;
      padding-bottom: 12px;
    }
    .brand-title {
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .brand-logo {
      width: 36px;
      height: 36px;
      border-radius: 10px;
      background: linear-gradient(135deg, #0ea5e9, #6366f1);
      color: #fff;
      font-weight: 800;
      font-size: 15px;
      display: flex;
      align-items: center;
      justify-content: center;
      box-shadow: 0 4px 12px rgba(14, 165, 233, 0.3);
      flex-shrink: 0;
    }
    .brand-title h1 {
      margin: 0;
      font-size: 18px;
      font-weight: 750;
      letter-spacing: -0.01em;
    }
    .brand-sub {
      font-size: 12px;
      color: var(--text-muted);
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
      margin-top: 2px;
    }
    .live-dot {
      display: inline-block;
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--good);
      box-shadow: 0 0 0 3px var(--good-soft);
      margin-right: 4px;
    }
    .top-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .quick-jump {
      background: var(--bg-subtle);
      border: 1px solid var(--border);
      color: var(--text);
      border-radius: 8px;
      padding: 6px 11px;
      font-size: 12.5px;
      width: 190px;
    }
    .quick-jump:focus {
      outline: none;
      border-color: var(--accent);
    }
    .btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 12px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--bg-card);
      color: var(--text);
      font-size: 12.5px;
      font-weight: 600;
      cursor: pointer;
      transition: all 0.15s ease;
      white-space: nowrap;
    }
    .btn:hover {
      background: var(--bg-hover);
      border-color: var(--border-strong);
      text-decoration: none;
    }
    .btn-primary {
      background: var(--accent-soft);
      border-color: var(--accent);
      color: var(--accent);
    }
    .btn-xs {
      padding: 3px 8px;
      font-size: 11.5px;
      border-radius: 6px;
    }

    /* Role-Isolated 4-Page Navigation Tabs */
    .nav-tabs {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 8px;
    }
    @media (max-width: 980px) {
      .nav-tabs { grid-template-columns: repeat(2, minmax(0, 1fr)); padding-bottom: 8px; }
    }
    .nav-tab {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 3px;
      padding: 10px 14px;
      border-radius: 10px 10px 0 0;
      border: 1px solid transparent;
      border-bottom: 3px solid transparent;
      background: transparent;
      color: var(--text-muted);
      cursor: pointer;
      text-align: left;
      transition: all 0.15s ease;
    }
    .nav-tab:hover {
      background: var(--bg-hover);
      color: var(--text);
    }
    .nav-tab.active {
      background: var(--bg-card);
      border-color: var(--border);
      border-bottom-color: var(--accent);
      color: var(--text);
    }
    .nav-tab-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      width: 100%;
      gap: 8px;
    }
    .nav-role-tag {
      font-size: 10.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.03em;
      padding: 1px 6px;
      border-radius: 4px;
    }
    .role-maintainer { background: var(--accent-soft); color: var(--accent); }
    .role-aidev { background: var(--purple-soft); color: var(--purple); }
    .role-ops { background: var(--good-soft); color: var(--good); }
    .role-gov { background: var(--warn-soft); color: var(--warn); }
    .nav-tab-title {
      font-size: 13.5px;
      font-weight: 700;
    }
    .nav-count-pill {
      font-size: 11px;
      font-weight: 700;
      padding: 1px 7px;
      border-radius: 999px;
      background: var(--bg-subtle);
      border: 1px solid var(--border);
      color: var(--text);
    }

    /* Main Container */
    .container {
      max-width: 1440px;
      margin: 0 auto;
      padding: 20px 24px 56px;
    }
    .page-view { display: none; }
    .page-view.active { display: block; }

    /* Role Context Banner */
    .role-banner {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      padding: 12px 16px;
      border-radius: 12px;
      background: var(--bg-card);
      border: 1px solid var(--border);
      margin-bottom: 18px;
      flex-wrap: wrap;
    }
    .role-banner-left {
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .role-banner-desc {
      font-size: 13px;
      color: var(--text-muted);
    }
    .role-banner-desc strong { color: var(--text); }

    /* KPI Grid */
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 14px;
      margin-bottom: 20px;
    }
    @media (max-width: 1024px) {
      .kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }
    @media (max-width: 560px) {
      .kpi-grid { grid-template-columns: 1fr; }
    }
    .kpi-card {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 15px 17px;
      position: relative;
      overflow: hidden;
      transition: transform 0.12s ease, border-color 0.12s ease;
    }
    .kpi-card.clickable { cursor: pointer; }
    .kpi-card.clickable:hover {
      border-color: var(--accent);
      transform: translateY(-1px);
    }
    .kpi-bar {
      position: absolute;
      top: 0; left: 0; right: 0;
      height: 3px;
    }
    .kpi-label {
      font-size: 12px;
      font-weight: 600;
      color: var(--text-muted);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .kpi-value {
      font-size: 28px;
      font-weight: 800;
      margin: 6px 0 4px;
      letter-spacing: -0.02em;
      line-height: 1.15;
    }
    .kpi-sub {
      font-size: 12px;
      color: var(--text-muted);
    }
    .kpi-action-hint {
      margin-top: 8px;
      padding-top: 7px;
      border-top: 1px dashed var(--border);
      font-size: 11.5px;
      color: var(--accent);
      font-weight: 600;
    }

    /* Layout Grids & Cards */
    .grid-2 {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 16px;
      margin-bottom: 20px;
    }
    .grid-3 {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 16px;
      margin-bottom: 20px;
    }
    .grid-7-5 {
      display: grid;
      grid-template-columns: 7fr 5fr;
      gap: 16px;
      margin-bottom: 20px;
    }
    @media (max-width: 1080px) {
      .grid-2, .grid-3, .grid-7-5 { grid-template-columns: 1fr; }
    }
    .panel {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 16px 18px;
      margin-bottom: 18px;
    }
    .grid-2 .panel, .grid-3 .panel, .grid-7-5 .panel { margin-bottom: 0; }
    .panel-header {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 14px;
      flex-wrap: wrap;
    }
    .panel-title {
      margin: 0;
      font-size: 15px;
      font-weight: 750;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .panel-sub {
      margin: 3px 0 0;
      font-size: 12px;
      color: var(--text-muted);
    }

    /* Pills & Badges */
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px 8px;
      border-radius: 6px;
      font-size: 11.5px;
      font-weight: 650;
      line-height: 1.4;
      white-space: nowrap;
    }
    .badge-good { background: var(--good-soft); color: var(--good); }
    .badge-warn { background: var(--warn-soft); color: var(--warn); }
    .badge-danger { background: var(--danger-soft); color: var(--danger); }
    .badge-info { background: var(--accent-soft); color: var(--accent); }
    .badge-purple { background: var(--purple-soft); color: var(--purple); }
    .badge-neutral {
      background: var(--bg-subtle);
      color: var(--text-muted);
      border: 1px solid var(--border);
    }

    /* Filter Bar */
    .queue-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
      margin-bottom: 14px;
    }
    .pill-tabs {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .pill-btn {
      padding: 6px 12px;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: var(--bg-subtle);
      color: var(--text-muted);
      font-size: 12.5px;
      font-weight: 650;
      cursor: pointer;
      transition: all 0.14s ease;
    }
    .pill-btn:hover { color: var(--text); border-color: var(--border-strong); }
    .pill-btn.active {
      background: var(--accent-soft);
      border-color: var(--accent);
      color: var(--accent);
    }
    .filter-inputs {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .select-sm, .input-sm {
      background: var(--bg-subtle);
      border: 1px solid var(--border);
      color: var(--text);
      border-radius: 8px;
      padding: 5px 10px;
      font-size: 12.5px;
    }

    /* Action Queue Item Cards (Page 1) */
    .triage-list {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .triage-card {
      background: var(--bg-subtle);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 13px 16px;
      cursor: pointer;
      transition: all 0.14s ease;
    }
    .triage-card:hover {
      border-color: var(--accent);
      background: var(--bg-hover);
    }
    .triage-top {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
    }
    .triage-title-wrap {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      flex: 1;
      min-width: 260px;
    }
    .item-num {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-weight: 800;
      font-size: 13px;
      color: var(--accent);
    }
    .triage-title {
      font-weight: 700;
      font-size: 14px;
      color: var(--text);
    }
    .triage-summary {
      margin: 7px 0 9px;
      font-size: 12.8px;
      color: var(--text-muted);
    }
    .triage-action-box {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
      padding: 8px 11px;
      border-radius: 8px;
      background: var(--bg-card);
      border: 1px solid var(--border);
      font-size: 12px;
    }
    .triage-meta-row {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
      margin-top: 9px;
      font-size: 12px;
      color: var(--text-muted);
    }

    /* Tables */
    .table-wrap { overflow-x: auto; }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12.8px;
    }
    th, td {
      padding: 9px 11px;
      text-align: left;
      border-bottom: 1px solid var(--border);
      vertical-align: middle;
    }
    th {
      font-size: 11.5px;
      font-weight: 700;
      color: var(--text-muted);
      background: var(--bg-subtle);
      white-space: nowrap;
    }
    tr.clickable-row { cursor: pointer; }
    tr.clickable-row:hover td { background: var(--bg-hover); }

    /* Cluster & Owner Cards */
    .cluster-card {
      background: var(--bg-subtle);
      border: 1px solid var(--border);
      border-left: 3px solid var(--purple);
      border-radius: 10px;
      padding: 12px 14px;
      margin-bottom: 10px;
    }
    .cluster-card:last-child { margin-bottom: 0; }
    .cluster-members {
      display: flex;
      flex-direction: column;
      gap: 6px;
      margin-top: 8px;
    }
    .cluster-member-row {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      font-size: 12px;
      padding: 5px 8px;
      border-radius: 6px;
      background: var(--bg-card);
    }

    /* Confusion Matrix */
    .matrix-grid {
      display: grid;
      grid-template-columns: 150px repeat(3, minmax(0, 1fr));
      gap: 8px;
      align-items: stretch;
    }
    @media (max-width: 680px) {
      .matrix-grid { grid-template-columns: 1fr; }
    }
    .matrix-head {
      font-size: 11.5px;
      font-weight: 700;
      color: var(--text-muted);
      padding: 8px 10px;
      text-align: center;
      background: var(--bg-subtle);
      border-radius: 8px;
    }
    .matrix-row-label {
      display: flex;
      flex-direction: column;
      justify-content: center;
      padding: 10px 12px;
      border-radius: 8px;
      background: var(--bg-subtle);
      font-weight: 700;
      font-size: 12.5px;
    }
    .matrix-cell {
      padding: 12px;
      border-radius: 10px;
      border: 1px solid var(--border);
      background: var(--bg-subtle);
      text-align: center;
    }
    .matrix-cell .num {
      font-size: 24px;
      font-weight: 800;
      line-height: 1.2;
    }
    .matrix-cell .cap {
      font-size: 11px;
      color: var(--text-muted);
      margin-top: 3px;
    }
    .matrix-cell.redline {
      border-color: rgba(239, 68, 68, 0.45);
      background: var(--danger-soft);
    }
    .matrix-cell.aligned {
      border-color: rgba(34, 197, 94, 0.35);
      background: var(--good-soft);
    }

    /* Warning Prescription Card */
    .prescription-card {
      background: var(--bg-subtle);
      border: 1px solid var(--border);
      border-left: 3px solid var(--warn);
      border-radius: 10px;
      padding: 12px 14px;
      margin-bottom: 10px;
    }
    .prescription-card:last-child { margin-bottom: 0; }
    .raw-sample {
      margin: 7px 0;
      padding: 7px 10px;
      border-radius: 6px;
      background: var(--code-bg);
      border: 1px solid var(--border);
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11.5px;
      color: var(--text-muted);
      overflow-x: auto;
    }

    /* Stacked Horizontal Progress Bars */
    .stacked-bar {
      display: flex;
      height: 22px;
      border-radius: 8px;
      overflow: hidden;
      background: var(--bg-subtle);
      border: 1px solid var(--border);
      margin: 10px 0;
    }
    .stacked-seg {
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 11px;
      font-weight: 700;
      color: #fff;
      white-space: nowrap;
      overflow: hidden;
    }
    .bar-row {
      display: flex;
      align-items: center;
      gap: 10px;
      margin-bottom: 8px;
      font-size: 12.5px;
    }
    .bar-label {
      width: 195px;
      flex-shrink: 0;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .bar-track {
      flex: 1;
      height: 12px;
      border-radius: 6px;
      background: var(--bg-subtle);
      overflow: hidden;
    }
    .bar-fill {
      height: 100%;
      border-radius: 6px;
    }
    .bar-val {
      width: 115px;
      text-align: right;
      font-size: 12px;
      color: var(--text-muted);
      flex-shrink: 0;
    }

    /* Phase Stepper & Gates (Page 4) */
    .phase-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 12px;
      margin-bottom: 18px;
    }
    @media (max-width: 900px) { .phase-grid { grid-template-columns: 1fr; } }
    .phase-card {
      padding: 14px 16px;
      border-radius: 12px;
      background: var(--bg-card);
      border: 1px solid var(--border);
    }
    .phase-card.active {
      border-color: var(--accent);
      box-shadow: 0 0 0 1px var(--accent);
    }
    .gate-item {
      padding: 11px 13px;
      border-radius: 9px;
      background: var(--bg-subtle);
      border: 1px solid var(--border);
      margin-bottom: 9px;
    }
    .gate-item:last-child { margin-bottom: 0; }

    /* ROI Simulator */
    .slider-group { margin-bottom: 14px; }
    .slider-head {
      display: flex;
      justify-content: space-between;
      font-size: 12.5px;
      font-weight: 650;
      margin-bottom: 5px;
    }
    input[type="range"] {
      width: 100%;
      accent-color: var(--accent);
      cursor: pointer;
    }
    .roi-result-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 10px;
      margin-top: 14px;
    }
    @media (max-width: 640px) { .roi-result-grid { grid-template-columns: 1fr; } }
    .roi-box {
      padding: 12px;
      border-radius: 10px;
      background: var(--bg-subtle);
      border: 1px solid var(--border);
    }
    .roi-box .big {
      font-size: 22px;
      font-weight: 800;
      margin-top: 4px;
    }

    /* Dual-Mode Slide-over Detail Drawer */
    .drawer-backdrop {
      position: fixed;
      inset: 0;
      background: rgba(0, 0, 0, 0.58);
      z-index: 90;
      display: none;
    }
    .drawer-backdrop.open { display: block; }
    .drawer {
      position: fixed;
      top: 0;
      right: 0;
      bottom: 0;
      width: min(720px, 95vw);
      background: var(--bg-elev);
      border-left: 1px solid var(--border);
      box-shadow: var(--shadow);
      z-index: 100;
      transform: translateX(102%);
      transition: transform 0.22s cubic-bezier(0.16, 1, 0.3, 1);
      display: flex;
      flex-direction: column;
    }
    .drawer.open { transform: translateX(0); }
    .drawer-header {
      padding: 16px 20px 12px;
      border-bottom: 1px solid var(--border);
      background: var(--bg-card);
    }
    .drawer-mode-switch {
      display: inline-flex;
      background: var(--bg-subtle);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 3px;
      gap: 4px;
      margin-top: 10px;
    }
    .mode-btn {
      padding: 5px 12px;
      border-radius: 6px;
      border: none;
      background: transparent;
      color: var(--text-muted);
      font-size: 12.5px;
      font-weight: 700;
      cursor: pointer;
    }
    .mode-btn.active {
      background: var(--accent-soft);
      color: var(--accent);
    }
    .drawer-body {
      padding: 18px 20px 32px;
      overflow-y: auto;
      flex: 1;
    }
    .drawer-sec {
      margin-bottom: 18px;
      padding-bottom: 16px;
      border-bottom: 1px solid var(--border);
    }
    .drawer-sec:last-child { border-bottom: none; }
    .drawer-sec h4 {
      margin: 0 0 8px;
      font-size: 13px;
      font-weight: 750;
      color: var(--text-muted);
      text-transform: uppercase;
      letter-spacing: 0.03em;
    }
    .ev-item {
      padding: 10px 12px;
      border-radius: 8px;
      background: var(--bg-subtle);
      border: 1px solid var(--border);
      margin-bottom: 8px;
      font-size: 12.5px;
    }
    .toast {
      position: fixed;
      bottom: 22px;
      right: 22px;
      background: var(--text);
      color: var(--bg);
      padding: 9px 15px;
      border-radius: 8px;
      font-size: 12.5px;
      font-weight: 700;
      z-index: 200;
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.18s ease;
    }
    .toast.show { opacity: 1; }
  </style>
</head>
<body>
  <header class="topbar">
    <div class="topbar-inner">
      <div class="brand-row">
        <div class="brand-title">
          <div class="brand-logo">VA</div>
          <div>
            <h1>vLLM-Ascend AI Review 分诊与研发诊断看板</h1>
            <div class="brand-sub">
              <span><span class="live-dot"></span>自动刷新: <strong id="hdr-updated">--</strong></span>
              <span>目标仓: <a id="hdr-target-link" href="#" target="_blank" rel="noopener">--</a></span>
              <span>服务仓: <a id="hdr-service-link" href="#" target="_blank" rel="noopener">--</a></span>
            </div>
          </div>
        </div>
        <div class="top-actions">
          <input id="global-jump" class="quick-jump" type="search" placeholder="搜单号 #71 / 关键字 回车..." />
          <button class="btn" id="btn-export-csv" title="导出当前全部预审工单 CSV">导出 CSV</button>
          <a class="btn" href="./dashboard.json" target="_blank" rel="noopener">JSON API</a>
          <button class="btn" id="btn-theme">☀️ 投屏浅色</button>
        </div>
      </div>

      <nav class="nav-tabs" role="tablist">
        <button class="nav-tab active" data-page="maintainer" role="tab">
          <div class="nav-tab-top">
            <span class="nav-role-tag role-maintainer">Maintainer 每日值班</span>
            <span class="nav-count-pill" id="nav-pill-maintainer">--</span>
          </div>
          <div class="nav-tab-title">1. 社区分诊工作台</div>
        </button>
        <button class="nav-tab" data-page="quality" role="tab">
          <div class="nav-tab-top">
            <span class="nav-role-tag role-aidev">AI Dev 模型与规则调优</span>
            <span class="nav-count-pill" id="nav-pill-quality">--</span>
          </div>
          <div class="nav-tab-title">2. 质量对齐与坏例闭环</div>
        </button>
        <button class="nav-tab" data-page="engineering" role="tab">
          <div class="nav-tab-top">
            <span class="nav-role-tag role-ops">AI Dev 系统性能与降本</span>
            <span class="nav-count-pill" id="nav-pill-engineering">--</span>
          </div>
          <div class="nav-tab-title">3. 工程效能与成本剖析</div>
        </button>
        <button class="nav-tab" data-page="governance" role="tab">
          <div class="nav-tab-top">
            <span class="nav-role-tag role-gov">社区 TC 准入与汇报</span>
            <span class="nav-count-pill" id="nav-pill-governance">--</span>
          </div>
          <div class="nav-tab-title">4. 阶段准入门禁与 ROI</div>
        </button>
      </nav>
    </div>
  </header>

  <main class="container">
    <!-- ==================== PAGE 1: MAINTAINER WORKBENCH ==================== -->
    <section id="page-maintainer" class="page-view active">
      <div class="role-banner">
        <div class="role-banner-left">
          <span class="badge badge-info">社区 Maintainer 视角</span>
          <div class="role-banner-desc">
            <strong>聚焦工单处置动作：</strong>屏蔽底层 Token 与成本干扰，按「高危指派 → 10 秒快速清理 → 根因聚类 → 模块责任人路由」组织今日待办。点击任一工单打开源码级取证抽屉。
          </div>
        </div>
        <a class="btn btn-xs" href="https://github.com/mock-vllm/mock-vllm-ascend/issues" target="_blank" rel="noopener">打开仓库 Issues ↗</a>
      </div>

      <div class="kpi-grid" id="m-kpis"></div>

      <div class="panel">
        <div class="panel-header">
          <div>
            <h2 class="panel-title">分诊行动队列 (Actionable Triage Queues)</h2>
            <p class="panel-sub">每一条均附带经本地源码检出核验的代码行证据、推荐处置动作与疑似责任人</p>
          </div>
          <div class="filter-inputs">
            <select id="m-impact-filter" class="select-sm">
              <option value="all">全部影响面 (Impact)</option>
            </select>
            <input id="m-search" class="input-sm" type="search" placeholder="筛选标题 / 文件 / Owner..." />
          </div>
        </div>

        <div class="queue-toolbar">
          <div class="pill-tabs" id="m-queue-pills"></div>
        </div>

        <div class="triage-list" id="m-queue-list"></div>
      </div>

      <div class="grid-2">
        <div class="panel">
          <div class="panel-header">
            <div>
              <h3 class="panel-title">同类根因聚类 (Root-Cause Clusters)</h3>
              <p class="panel-sub">将重复报障与同一底层缺陷收敛成簇，避免多头重复排查</p>
            </div>
          </div>
          <div id="m-clusters"></div>
        </div>

        <div class="panel">
          <div class="panel-header">
            <div>
              <h3 class="panel-title">推荐模块 Owner 待办路由 (Likely Owners)</h3>
              <p class="panel-sub">基于 git blame 源码提交历史与 CODEOWNERS 推导的模块跟进人</p>
            </div>
          </div>
          <div id="m-owners"></div>
        </div>
      </div>

      <div class="grid-2">
        <div class="panel">
          <div class="panel-header">
            <div>
              <h3 class="panel-title">子系统痛点对照 (当前样本 vs vllm-ascend 近90天 722单基线)</h3>
              <p class="panel-sub">结合真实社区历史结单耗时 (TTC) 识别高摩擦重灾模块</p>
            </div>
          </div>
          <div id="m-hotspots"></div>
        </div>

        <div class="panel">
          <div class="panel-header">
            <div>
              <h3 class="panel-title">仓库未预审 Open 积压抽样 (一键补跑)</h3>
              <p class="panel-sub" id="m-backlog-sub">展示最新未覆盖 Open 工单，点击即可复制 workflow 触发命令</p>
            </div>
          </div>
          <div id="m-backlog-sample"></div>
        </div>
      </div>
    </section>

    <!-- ==================== PAGE 2: QUALITY & BADCASE LOOP ==================== -->
    <section id="page-quality" class="page-view">
      <div class="role-banner">
        <div class="role-banner-left">
          <span class="badge badge-purple">AI Review 算法与规则研发视角</span>
          <div class="role-banner-desc">
            <strong>聚焦模型准确性闭环：</strong>追踪业务 Maintainer 表情验收准确率（👍/👀/👎）、「AI 建议 vs 人工最终结单」冲突矩阵、逐标签改标归因及确定性护栏剥离处方。
          </div>
        </div>
      </div>

      <div class="panel" id="q-eval-scorecard"></div>

      <div class="kpi-grid" id="q-kpis"></div>

      <div class="grid-7-5">
        <div class="panel">
          <div class="panel-header">
            <div>
              <h3 class="panel-title">确定性护栏剥离根因与修复处方 (Guardrail &amp; Evidence Diagnostics)</h3>
              <p class="panel-sub">解析 meta.warnings 中每条被剥离证据的真实原因，直接指导改 Prompt 还是改校验白名单</p>
            </div>
          </div>
          <div id="q-prescriptions"></div>
        </div>

        <div class="panel">
          <div class="panel-header">
            <div>
              <h3 class="panel-title">人机决策一致性混淆矩阵 (AI vs Human Outcome)</h3>
              <p class="panel-sub">每次自动刷新时同步目标仓 Merged / Closed (completed vs not_planned) 真实结局</p>
            </div>
          </div>
          <div id="q-matrix"></div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-header">
          <div>
            <h3 class="panel-title">自动归集 · 待复盘诊断单工作台 (Diagnostic &amp; Badcase Queue)</h3>
            <p class="panel-sub">凡触发「人机冲突 / 人工改标 / 评论踩👎 / Close 降级 / 证据被剥离」任一信号的工单自动入池，点击直达开发者诊断抽屉</p>
          </div>
        </div>
        <div id="q-badcases"></div>
      </div>

      <div class="grid-7-5">
        <div class="panel">
          <div class="panel-header">
            <div>
              <h3 class="panel-title">逐标签精确率与人工改标归因榜 (Per-Label Precision &amp; Override)</h3>
              <p class="panel-sub">定位哪个具体标签存在「乱贴过召回（被人工删）」或「漏贴欠召回（被人工补）」</p>
            </div>
          </div>
          <div id="q-labels-table"></div>
        </div>

        <div class="panel">
          <div class="panel-header">
            <div>
              <h3 class="panel-title">模型 · Prompt · Schema 版本队列对比</h3>
              <p class="panel-sub">服务已注入 SHA-256 契约指纹 (promptVersion / schemaVersion)，用于追踪调优前后回归变化</p>
            </div>
          </div>
          <div id="q-cohorts"></div>
        </div>
      </div>
    </section>

    <!-- ==================== PAGE 3: ENGINEERING, LATENCY & COST ==================== -->
    <section id="page-engineering" class="page-view">
      <div class="role-banner">
        <div class="role-banner-left">
          <span class="badge badge-good">AI Review 系统工程与运维视角</span>
          <div class="role-banner-desc">
            <strong>聚焦降本提速与稳定性：</strong>拆解端到端耗时瓶颈、多轮 Agent Token 成本构成、长尾高耗异常单与历史运行故障分类。
          </div>
        </div>
      </div>

      <div class="kpi-grid" id="e-kpis"></div>

      <div class="grid-2">
        <div class="panel">
          <div class="panel-header">
            <div>
              <h3 class="panel-title">端到端耗时阶段解剖 (Stage Latency Breakdown)</h3>
              <p class="panel-sub">区分 Actions Runner 启动检出开销 vs Claude CLI 多轮代码探索与确定性核验耗时</p>
            </div>
          </div>
          <div id="e-latency-breakdown"></div>
        </div>

        <div class="panel">
          <div class="panel-header">
            <div>
              <h3 class="panel-title">Token 结构与降本优化处方 (Token &amp; Cost Anatomy)</h3>
              <p class="panel-sub">分析 Uncached Input / Cache Read / Output 分布及按工单类型的推理轮数差异</p>
            </div>
          </div>
          <div id="e-cost-anatomy"></div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-header">
          <div>
            <h3 class="panel-title">单次成本与多轮探索排行 (Cost &amp; Turns Outliers)</h3>
            <p class="panel-sub">点击任一行可打开开发者抽屉查看完整遥测；点击 Run ID 直跳 GitHub Actions 日志</p>
          </div>
        </div>
        <div id="e-outliers-table"></div>
      </div>

      <div class="grid-2">
        <div class="panel">
          <div class="panel-header">
            <div>
              <h3 class="panel-title">管线故障分类统计 (7d 正式期 vs 历史调测期)</h3>
              <p class="panel-sub">将工作流失败按失败步骤自动归类，区分早期接入调测报错与近 7 天运行健康度</p>
            </div>
          </div>
          <div id="e-failures"></div>
        </div>

        <div class="panel">
          <div class="panel-header">
            <div>
              <h3 class="panel-title">最近 GitHub Actions 工作流执行流水</h3>
              <p class="panel-sub">展示最近 12 次 review.yml 执行记录</p>
            </div>
          </div>
          <div id="e-recent-runs"></div>
        </div>
      </div>
    </section>

    <!-- ==================== PAGE 4: GOVERNANCE, GATES & ROI ==================== -->
    <section id="page-governance" class="page-view">
      <div class="role-banner">
        <div class="role-banner-left">
          <span class="badge badge-warn">社区 TC 准入评估与周会汇报视角</span>
          <div class="role-banner-desc">
            <strong>聚焦安全渐进演进与真实投入产出比：</strong>基于硬性安全/质量/工程门禁控制权限边界，结合 <code>vllm-project/vllm-ascend</code> 近 90 天 722 单真实数据测算接入收益。
          </div>
        </div>
      </div>

      <div class="phase-grid" id="g-phases"></div>

      <div class="grid-3" id="g-gate-pillars"></div>

      <div class="grid-2">
        <div class="panel">
          <div class="panel-header">
            <div>
              <h3 class="panel-title">vllm-ascend 社区近 90 天真实痛点基线 (722 已关闭 Issues)</h3>
              <p class="panel-sub">统计窗口: 2026-09-13 ~ 2026-12-13 · 数据源: mock-vllm/ai-review-datasets</p>
            </div>
          </div>
          <div id="g-baseline"></div>
        </div>

        <div class="panel">
          <div class="panel-header">
            <div>
              <h3 class="panel-title">全量接入月度 API 预算 &amp; 节省 Maintainer 工时测算器</h3>
              <p class="panel-sub">拖动滑块或切换优化档位，实时推演接入 vllm-project/vllm-ascend 主仓后的月度账单与减负收益</p>
            </div>
          </div>
          <div id="g-roi-sim"></div>
        </div>
      </div>
    </section>
  </main>

  <!-- Dual-Perspective Slide-over Drawer -->
  <div class="drawer-backdrop" id="drawer-backdrop"></div>
  <aside class="drawer" id="detail-drawer" aria-hidden="true">
    <div class="drawer-header">
      <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px;">
        <div>
          <div id="dr-badges" style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px;"></div>
          <h3 id="dr-title" style="margin:0;font-size:16px;font-weight:750;line-height:1.35;">--</h3>
        </div>
        <button class="btn btn-xs" id="dr-close">✕ 关闭</button>
      </div>
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;">
        <div class="drawer-mode-switch">
          <button class="mode-btn active" data-drmode="maintainer">👩‍⚖️ Maintainer 处置视角</button>
          <button class="mode-btn" data-drmode="comment">💬 AI 完整评论原文</button>
          <button class="mode-btn" data-drmode="developer">🛠️ Developer 诊断视角</button>
        </div>
        <div id="dr-ext-links" style="display:flex;gap:6px;margin-top:10px;"></div>
      </div>
    </div>
    <div class="drawer-body" id="dr-body"></div>
  </aside>

  <div class="toast" id="toast">已复制到剪贴板</div>

  <script id="dashboard-data" type="application/json">${safeJson}</script>
  <script>
  (function () {
    const DATA = JSON.parse(document.getElementById("dashboard-data").textContent);
    const ITEMS_BY_NUM = new Map((DATA.items || []).map((i) => [Number(i.itemNumber), i]));

    const state = {
      page: "maintainer",
      mQueue: "urgent",
      mImpact: "all",
      mSearch: "",
      drawerItemNum: null,
      drawerMode: "maintainer",
      roiUnitCost: DATA.governanceView?.roiDefaults?.currentUnitCostUsd || 0.75,
    };

    function esc(s) {
      return String(s ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    }

    function fmtCst(iso) {
      if (!iso) return "--";
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return iso;
      const cst = new Date(d.getTime() + 8 * 3600 * 1000);
      return cst.toISOString().slice(0, 16).replace("T", " ") + " UTC+8";
    }

    function fmtMin(sec) {
      if (sec === null || sec === undefined) return "--";
      return (sec / 60).toFixed(1) + " min";
    }

    function showToast(msg) {
      const t = document.getElementById("toast");
      t.textContent = msg;
      t.classList.add("show");
      clearTimeout(showToast._timer);
      showToast._timer = setTimeout(() => t.classList.remove("show"), 2000);
    }

    window.copyCmd = function (cmd, ev) {
      if (ev) ev.stopPropagation();
      navigator.clipboard.writeText(cmd).then(() => {
        showToast("已复制触发命令，可在终端直接运行");
      });
    };

    function priorityBadge(p) {
      if (!p || p === "none") return '<span class="badge badge-neutral">无优先级</span>';
      const cls = p === "P0" || p === "P1" ? "badge-danger" : p === "P2" ? "badge-warn" : "badge-neutral";
      return '<span class="badge ' + cls + '">' + esc(p) + "</span>";
    }

    function toneBadge(text, tone) {
      const map = { danger: "badge-danger", warn: "badge-warn", good: "badge-good", info: "badge-info", purple: "badge-purple" };
      return '<span class="badge ' + (map[tone] || "badge-neutral") + '">' + esc(text) + "</span>";
    }

    // ==================== THEME & ROUTING ====================
    function applyTheme(theme) {
      document.documentElement.setAttribute("data-theme", theme);
      localStorage.setItem("va_dash_theme", theme);
      document.getElementById("btn-theme").textContent =
        theme === "dark" ? "☀️ 投屏浅色" : "🌙 深色模式";
    }

    function switchPage(page, updateHash = true) {
      const allowed = ["maintainer", "quality", "engineering", "governance"];
      const next = allowed.includes(page) ? page : "maintainer";
      state.page = next;
      document.querySelectorAll(".nav-tab").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.page === next);
      });
      document.querySelectorAll(".page-view").forEach((sec) => {
        sec.classList.toggle("active", sec.id === "page-" + next);
      });
      if (updateHash) {
        history.replaceState(null, "", "#" + next);
      }
    }

    // ==================== HEADER ====================
    function renderHeader() {
      document.getElementById("hdr-updated").textContent = fmtCst(DATA.generatedAt);
      const tLink = document.getElementById("hdr-target-link");
      tLink.textContent = DATA.targetRepo;
      tLink.href = "https://github.com/" + DATA.targetRepo;
      const sLink = document.getElementById("hdr-service-link");
      sLink.textContent = DATA.serviceRepo;
      sLink.href = "https://github.com/" + DATA.serviceRepo;

      const mv = DATA.maintainerView?.backlog || {};
      document.getElementById("nav-pill-maintainer").textContent =
        (mv.urgentOpenCount || 0) + " 高危 · " + (mv.fastTrackCount || 0) + " 快清";
      document.getElementById("nav-pill-quality").textContent =
        (DATA.kpis.badcaseCount || 0) + " 诊断单";
      document.getElementById("nav-pill-engineering").textContent =
        "$" + (DATA.kpis.medianCostUsd ?? "--") + " · " + fmtMin(DATA.kpis.medianLatencySec);
      const passGates = (DATA.gates || []).filter((g) => g.status === "PASS").length;
      document.getElementById("nav-pill-governance").textContent =
        passGates + "/" + (DATA.gates || []).length + " 门禁通过";
    }

    // ==================== PAGE 1: MAINTAINER ====================
    function renderMaintainerPage() {
      const k = DATA.kpis;
      const b = DATA.maintainerView?.backlog || {};
      const qIds = DATA.maintainerView?.queues || {};
      const base = DATA.communityBaseline || {};

      const kpiCards = [
        {
          color: "var(--danger)",
          label: "高优 / 安全待指派积压",
          badge: "需立即指派",
          value: (b.urgentOpenCount ?? 0) + " 单",
          sub: "Open 状态的 P0/P1 精度·崩溃缺陷与安全上报",
          hint: "点击筛选高优待指派队列 →",
          queue: "urgent",
        },
        {
          color: "var(--warn)",
          label: "快速分流 / 减负占比",
          badge: "社区90d基线 42.2%",
          value: (b.fastTrackPct ?? 0) + "%",
          sub: (b.fastTrackCount ?? 0) + " / " + k.uniqueItemsReviewed + " 单被识别为重复、缺复现环境或超范围",
          hint: "点击查看 10 秒快速清理队列 →",
          queue: "clean",
        },
        {
          color: "var(--good)",
          label: "根因明确 · 可直接派单修复",
          badge: "含源码行级证据",
          value: (b.contributorReadyCount ?? 0) + " 单",
          sub: "AI 已定位具体修复文件与测试方法，可派单或转社区认领",
          hint: "点击查看可派单修复池 →",
          queue: "fixready",
        },
        {
          color: "var(--accent)",
          label: "AI 诊断周转 vs 社区积压覆盖",
          badge: "历史中位结单 " + (base.overallMedianTtcDays || 15) + " 天",
          value: fmtMin(k.medianLatencySec),
          sub: "已覆盖目标仓 " + (b.reviewedOpenCount ?? 0) + " / " + (b.totalOpenInRepo ?? 0) + " 个 Open 工单 (" + (b.coveragePct ?? 0) + "%)",
          hint: "点击浏览全部已预审工单 →",
          queue: "all",
        },
      ];

      document.getElementById("m-kpis").innerHTML = kpiCards
        .map(
          (c) => \`
        <div class="kpi-card clickable" data-mjump="\${c.queue}">
          <div class="kpi-bar" style="background:\${c.color}"></div>
          <div class="kpi-label"><span>\${esc(c.label)}</span><span class="badge badge-neutral">\${esc(c.badge)}</span></div>
          <div class="kpi-value">\${esc(c.value)}</div>
          <div class="kpi-sub">\${esc(c.sub)}</div>
          <div class="kpi-action-hint">\${esc(c.hint)}</div>
        </div>\`
        )
        .join("");

      document.querySelectorAll("[data-mjump]").forEach((el) => {
        el.addEventListener("click", () => {
          state.mQueue = el.dataset.mjump;
          renderMaintainerQueueSection();
        });
      });

      // Populate impact select options
      const impactSet = new Set();
      (DATA.items || []).forEach((it) => (it.impactLabels || []).forEach((l) => impactSet.add(l)));
      const sel = document.getElementById("m-impact-filter");
      sel.innerHTML =
        '<option value="all">全部影响面 (Impact)</option>' +
        [...impactSet]
          .sort()
          .map((l) => \`<option value="\${esc(l)}">\${esc(l)}</option>\`)
          .join("");

      renderMaintainerQueueSection();

      // Root-Cause Clusters
      const clusters = DATA.maintainerView?.rootCauseClusters || [];
      document.getElementById("m-clusters").innerHTML = clusters.length
        ? clusters
            .map(
              (c) => \`
          <div class="cluster-card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
              <div>
                <span class="badge badge-purple">根因簇 \${esc(c.clusterKey)}</span>
                <span class="badge badge-neutral">关联 \${c.totalLinkedCount} 单</span>
                \${(c.impactLabels || []).map((l) => \`<span class="badge badge-info">\${esc(l)}</span>\`).join(" ")}
              </div>
              <span style="font-size:11.5px;color:var(--text-muted);">置信度: <strong>\${esc(c.confidence)}</strong></span>
            </div>
            <div style="margin-top:8px;font-size:12.8px;color:var(--text);">\${esc(c.summary)}</div>
            <div class="cluster-members">
              \${(c.reviewedItems || [])
                .map(
                  (ri) => \`
                <div class="cluster-member-row" style="cursor:pointer;" onclick="window._openItem(\${ri.itemNumber}, 'maintainer')">
                  <span class="item-num">#\${ri.itemNumber}</span>
                  \${priorityBadge(ri.triagePriority)}
                  \${toneBadge(ri.relationship === "canonical" ? "主单 Canonical" : ri.relationship === "duplicate" ? "重复单 Duplicate" : ri.relationship, ri.relationship === "duplicate" ? "warn" : "good")}
                  <span style="flex:1;min-width:160px;">\${esc(ri.title)}</span>
                  <span style="font-size:11.5px;color:var(--accent);">查看取证 →</span>
                </div>\`
                )
                .join("")}
              \${(c.externalRefs || [])
                .map(
                  (er) => \`
                <div class="cluster-member-row">
                  <a href="\${esc(er.url)}" target="_blank" rel="noopener" style="font-weight:700;">\${esc(er.shortRef)} ↗</a>
                  <span class="badge badge-neutral">\${esc(er.relationship)}</span>
                  <span style="color:var(--text-muted);flex:1;">\${esc(er.reason)}</span>
                </div>\`
                )
                .join("")}
            </div>
          </div>\`
            )
            .join("")
        : '<div style="color:var(--text-muted);font-size:13px;">当前暂无跨单聚类簇</div>';

      // Owner routing table
      const owners = DATA.maintainerView?.ownerLoad || [];
      document.getElementById("m-owners").innerHTML = owners.length
        ? \`<div class="table-wrap"><table>
            <thead><tr><th>推荐跟进人</th><th>匹配角色 / 领域依据</th><th>待办单</th><th>涉及核心文件</th></tr></thead>
            <tbody>
              \${owners
                .map(
                  (o) => \`
                <tr>
                  <td>
                    <div style="font-weight:750;">@\${esc(o.person)}</div>
                    \${o.urgentCount > 0 ? \`<span class="badge badge-danger" style="margin-top:3px;">高优 \${o.urgentCount} 单</span>\` : ""}
                  </td>
                  <td style="font-size:12px;color:var(--text-muted);max-width:250px;">\${esc((o.roles || [])[0] || "--")}</td>
                  <td>
                    <div style="display:flex;gap:5px;flex-wrap:wrap;">
                      \${(o.items || [])
                        .map(
                          (it) =>
                            \`<button class="btn btn-xs" onclick="window._openItem(\${it.itemNumber}, 'maintainer')">#\${it.itemNumber}</button>\`
                        )
                        .join("")}
                    </div>
                  </td>
                  <td style="font-size:11.5px;color:var(--text-muted);">
                    \${(o.sampleFiles || []).map((f) => \`<div><code>\${esc(f)}</code></div>\`).join("") || "--"}
                  </td>
                </tr>\`
                )
                .join("")}
            </tbody>
          </table></div>\`
        : '<div style="color:var(--text-muted);">暂无责任人数据</div>';

      // Hotspots comparison against 722-issue baseline
      const domains = (base.byDomainArea || []).slice(0, 8);
      const liveImpacts = DATA.distributions?.byImpact || {};
      document.getElementById("m-hotspots").innerHTML = domains
        .map((d) => {
          const liveHit = liveImpacts[d.mappedImpact] || 0;
          const slowWarn = d.medianTtcDays >= 20 || d.avgComments >= 3;
          return \`
            <div class="bar-row">
              <div class="bar-label" title="\${esc(d.label)}">
                <strong>\${esc(d.label)}</strong>
              </div>
              <div class="bar-track">
                <div class="bar-fill" style="width:\${Math.min(100, d.pct * 3.8)}%;background:\${slowWarn ? "var(--warn)" : "var(--accent)"};"></div>
              </div>
              <div class="bar-val" style="width:185px;">
                基线 <strong>\${d.pct}%</strong> · TTC <strong style="color:\${slowWarn ? "var(--warn)" : "var(--text)"}">\${d.medianTtcDays}d</strong>
                \${liveHit ? \` · <span class="badge badge-info">已命 \${liveHit}</span>\` : ""}
              </div>
            </div>\`;
        })
        .join("") +
        \`<div style="margin-top:10px;font-size:12px;color:var(--text-muted);">
          💡 <strong>业务指导：</strong>社区历史数据显示<strong>新模型适配 (28.1天)</strong>、<strong>量化精度 (21.4天)</strong> 与 <strong>ACLGraph (21.2天 / 均4.2条追问)</strong> 结单最慢；AI 预审在这些模块优先补齐代码行级定位与芯片/CANN环境追问收益最高。
        </div>\`;

      // Unreviewed Open Backlog sample
      const sample = (b.unreviewedOpenSample || []).slice(0, 7);
      document.getElementById("m-backlog-sub").textContent =
        "目标仓共 " + (b.totalOpenInRepo || 0) + " 个 Open 工单（" + (b.openIssuesInRepo || 0) + " Issues / " + (b.openPrsInRepo || 0) + " PR），以下为最新未覆盖工单：";
      document.getElementById("m-backlog-sample").innerHTML = sample.length
        ? \`<div class="table-wrap"><table>
            <thead><tr><th>单号</th><th>标题</th><th>现有标签</th><th>一键补跑</th></tr></thead>
            <tbody>
              \${sample
                .map((u) => {
                  const cmd = \`gh workflow run review.yml --repo \${DATA.serviceRepo} -f target_repo=\${DATA.targetRepo} -f item_number=\${u.itemNumber} -f dry_run=false\`;
                  return \`
                  <tr>
                    <td><a href="\${esc(u.url)}" target="_blank" rel="noopener" class="item-num">#\${u.itemNumber} ↗</a></td>
                    <td style="max-width:300px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="\${esc(u.title)}">\${esc(u.title)}</td>
                    <td>\${(u.labels || []).map((l) => \`<span class="badge badge-neutral">\${esc(l)}</span>\`).join(" ") || "--"}</td>
                    <td><button class="btn btn-xs" onclick="copyCmd('\${cmd.replace(/'/g, "\\\\'")}', event)">复制触发命令</button></td>
                  </tr>\`;
                })
                .join("")}
            </tbody>
          </table></div>\`
        : '<div style="color:var(--good);">所有 Open 工单均已覆盖预审！</div>';
    }

    function renderMaintainerQueueSection() {
      const q = DATA.maintainerView?.queues || {};
      const pills = [
        { id: "urgent", label: "🔴 高优与安全待指派", ids: q.urgentAssignIds || [] },
        { id: "clean", label: "🧹 快速清理 / 催补待确认", ids: q.quickCleanIds || [] },
        { id: "fixready", label: "🛠️ 根因明确 · 可直接派单修复", ids: q.contributorPoolIds || [] },
        { id: "pr", label: "🔀 PR 合入就绪度审查", ids: q.prReadinessIds || [] },
        { id: "all", label: "📋 全部已预审工单", ids: (DATA.items || []).map((i) => i.itemNumber) },
      ];

      document.getElementById("m-queue-pills").innerHTML = pills
        .map(
          (p) => \`
        <button class="pill-btn \${state.mQueue === p.id ? "active" : ""}" data-qpill="\${p.id}">
          \${esc(p.label)} <span style="opacity:0.8;">(\${p.ids.length})</span>
        </button>\`
        )
        .join("");

      document.querySelectorAll("[data-qpill]").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.mQueue = btn.dataset.qpill;
          renderMaintainerQueueSection();
        });
      });

      const activePill = pills.find((p) => p.id === state.mQueue) || pills[0];
      const idSet = new Set(activePill.ids);
      const kw = state.mSearch.trim().toLowerCase();

      const filtered = (DATA.items || []).filter((item) => {
        if (!idSet.has(item.itemNumber)) return false;
        if (state.mImpact !== "all" && !(item.impactLabels || []).includes(state.mImpact)) return false;
        if (kw) {
          const hay = [
            "#" + item.itemNumber,
            item.title,
            item.summary,
            item.changeSummary,
            ...(item.likelyOwners || []).map((o) => o.person),
            ...(item.evidence || []).map((e) => e.file || ""),
          ]
            .join(" ")
            .toLowerCase();
          if (!hay.includes(kw)) return false;
        }
        return true;
      });

      const listEl = document.getElementById("m-queue-list");
      if (!filtered.length) {
        listEl.innerHTML = '<div style="padding:22px;text-align:center;color:var(--text-muted);">当前筛选条件下没有匹配的工单</div>';
        return;
      }

      listEl.innerHTML = filtered
        .map((item) => {
          const act = item.recommendedAction || { badge: "人工复核", tone: "info", actionText: "" };
          const owner = (item.likelyOwners || [])[0];
          const topEv = (item.evidence || []).find((e) => e.file);
          const pubBadge = item.published
            ? '<span class="badge badge-good">已回写社区评论+标签</span>'
            : '<span class="badge badge-neutral">Phase 1 影子试跑</span>';
          const evalBadge =
            item.evalVerdict === "accurate"
              ? '<span class="badge badge-good">👍 业务评: 准确</span>'
              : item.evalVerdict === "partial"
                ? '<span class="badge badge-warn">👀 业务评: 部分准确</span>'
                : item.evalVerdict === "inaccurate"
                  ? '<span class="badge badge-danger">👎 业务评: 不准确</span>'
                  : item.botCommentUrl
                    ? \`<a class="btn btn-xs" href="\${esc(item.botCommentUrl)}" target="_blank" rel="noopener" onclick="event.stopPropagation()" title="在 GitHub AI 评论点 👍 / 👀 / 👎 打分">去评论打分 ↗</a>\`
                    : "";

          return \`
          <div class="triage-card" onclick="window._openItem(\${item.itemNumber}, 'maintainer')">
            <div class="triage-top">
              <div class="triage-title-wrap">
                <span class="item-num">\${item.kind === "pr" ? "PR #" : "#"}\${item.itemNumber}</span>
                \${priorityBadge(item.triagePriority)}
                \${toneBadge(act.badge, act.tone)}
                <span class="triage-title">\${esc(item.title)}</span>
              </div>
              <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
                \${evalBadge}
                \${pubBadge}
                <a class="btn btn-xs" href="\${esc(item.itemUrl)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">GitHub ↗</a>
              </div>
            </div>
            <div class="triage-summary">\${esc(item.changeSummary || item.summary)}</div>
            <div class="triage-action-box">
              <div><strong>👉 建议处置动作：</strong>\${esc(act.actionText)}</div>
              <span style="color:var(--accent);font-weight:650;">展开 \${item.verifiedEvidenceCount} 条核验证据 →</span>
            </div>
            <div class="triage-meta-row">
              \${owner ? \`<span>👤 推荐跟进: <strong>@\${esc(owner.person)}</strong></span>\` : ""}
              \${topEv ? \`<span>📂 核心定位: <code>\${esc(topEv.file)}\${topEv.line ? ":" + topEv.line : ""}</code></span>\` : ""}
              \${item.reproductionStatus && item.reproductionStatus !== "not_applicable" ? \`<span>🔬 复现评估: <strong>\${esc(item.reproductionStatus)}</strong></span>\` : ""}
              \${item.kind === "pr" && item.prRating ? \`<span>⭐ PR 评级: <strong>Tier \${esc(item.prRating.overallTier)}</strong> (\${esc(item.overallCorrectness)})</span>\` : ""}
              \${(item.impactLabels || []).map((l) => \`<span class="badge badge-info">\${esc(l)}</span>\`).join("")}
            </div>
          </div>\`;
        })
        .join("");
    }

    // ==================== PAGE 2: QUALITY & BADCASE LOOP ====================
    function renderQualityPage() {
      const k = DATA.kpis;
      const qv = DATA.qualityView || {};
      const cm = qv.confusionMatrix || {};
      const es = qv.evalScorecard || {
        publishedTotal: k.publishedItemsCount || 0,
        ratedCount: 0,
        unratedPublishedCount: k.publishedItemsCount || 0,
        accurateCount: 0,
        partialCount: 0,
        inaccurateCount: 0,
        strictAccuracyPct: null,
        usableAccuracyPct: null,
      };

      document.getElementById("q-eval-scorecard").innerHTML = \`
        <div class="panel-header" style="margin-bottom:12px;">
          <div>
            <h3 class="panel-title">🎯 业务 Maintainer 验收准确率计分板 (GitHub 评论原生表情打分)</h3>
            <p class="panel-sub">业务同学直接在 mock-vllm-ascend 的 AI 评论左下角点击表情即可打分：<strong>👍 准确可用 (1.0)</strong> · <strong>👀 部分准确/局部微调 (0.5)</strong> · <strong>👎 不准确 (0.0，可回复错因)</strong>，每 4 小时自动汇总</p>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <span class="badge badge-good">👍 准确可用: \${es.accurateCount}</span>
            <span class="badge badge-warn">👀 部分准确: \${es.partialCount}</span>
            <span class="badge badge-danger">👎 不准确: \${es.inaccurateCount}</span>
            <span class="badge badge-neutral">⏳ 待打分: \${es.unratedPublishedCount} / \${es.publishedTotal}</span>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;">
          <div class="roi-box">
            <div style="font-size:12px;color:var(--text-muted);">综合分诊可用率 ((👍 + 0.5×👀) / 已评)</div>
            <div class="big" style="color:var(--good);">\${es.usableAccuracyPct !== null ? es.usableAccuracyPct + "%" : "待业务打分"}</div>
            <div style="font-size:11.5px;color:var(--text-muted);">目标达标线 >= 80%</div>
          </div>
          <div class="roi-box">
            <div style="font-size:12px;color:var(--text-muted);">严格完全准确率 (👍 / 已评)</div>
            <div class="big" style="color:var(--accent);">\${es.strictAccuracyPct !== null ? es.strictAccuracyPct + "%" : "待业务打分"}</div>
            <div style="font-size:11.5px;color:var(--text-muted);">分流方向、标签与代码定位均无需微调</div>
          </div>
          <div class="roi-box">
            <div style="font-size:12px;color:var(--text-muted);">当前验收覆盖进度</div>
            <div class="big">\${es.ratedCount} / \${es.publishedTotal} <span style="font-size:13px;font-weight:600;">单已评</span></div>
            <div style="font-size:11.5px;color:var(--text-muted);">涵盖量化、ACLGraph、分布式PD、模型适配、RFC</div>
          </div>
        </div>
      \`;

      const qKpis = [
        {
          color: k.falseCloseCount === 0 ? "var(--good)" : "var(--danger)",
          label: "误关单建议冲突数 (False Close)",
          badge: "红线 = 0",
          value: String(k.falseCloseCount ?? 0),
          sub: "AI 建议关单但人工最终合入 PR 或按有效缺陷完成结单",
        },
        {
          color: (k.humanOverrideRate ?? 0) <= 20 ? "var(--good)" : "var(--danger)",
          label: "Maintainer 改标率 (Override)",
          badge: "目标 <= 20%",
          value: k.humanOverrideRate !== null ? k.humanOverrideRate + "%" : "PENDING",
          sub: "已真实回写的 " + k.publishedItemsCount + " 单中，人工删改 Bot 标签比例",
        },
        {
          color: k.evidenceValidRate >= 90 ? "var(--good)" : "var(--warn)",
          label: "证据确定性核验保留率",
          badge: "目标 >= 90%",
          value: k.evidenceValidRate + "%",
          sub: "保留 " + k.totalVerifiedEvidence + " / 原始 " + k.totalRawEvidence + " 条（拦截剥离 " + k.totalStrippedEvidence + " 条）",
        },
        {
          color: "var(--purple)",
          label: "自动入池待复盘诊断单",
          badge: "👍 " + k.totalThumbsUp + " / 👎 " + k.totalThumbsDown,
          value: (k.badcaseCount ?? 0) + " 单",
          sub: "含证据剥离、人工改标、负向反馈或人机冲突的全部样本",
        },
      ];

      document.getElementById("q-kpis").innerHTML = qKpis
        .map(
          (c) => \`
        <div class="kpi-card">
          <div class="kpi-bar" style="background:\${c.color}"></div>
          <div class="kpi-label"><span>\${esc(c.label)}</span><span class="badge badge-neutral">\${esc(c.badge)}</span></div>
          <div class="kpi-value">\${esc(c.value)}</div>
          <div class="kpi-sub">\${esc(c.sub)}</div>
        </div>\`
        )
        .join("");

      // Prescriptions from warningBreakdown
      const warns = qv.warningBreakdown || [];
      document.getElementById("q-prescriptions").innerHTML = warns.length
        ? warns
            .map(
              (w) => \`
          <div class="prescription-card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
              <div>
                <span class="badge badge-warn">\${esc(w.label)}</span>
                <span class="badge badge-neutral">触发 \${w.count} 次</span>
                <span style="font-size:12px;color:var(--text-muted);margin-left:6px;">影响工单: <strong>\${esc((w.affectedItems || []).join(", "))}</strong></span>
              </div>
              <code style="color:var(--text-dim);">\${esc(w.code)}</code>
            </div>
            <div class="raw-sample">\${esc(w.sampleRaw)}</div>
            <div style="font-size:12.5px;"><strong>🛠️ 研发修复处方：</strong>\${esc(w.guidance)}</div>
          </div>\`
            )
            .join("")
        : '<div style="color:var(--good);padding:12px;">零校验告警！所有模型原始证据 100% 通过本地确定性核验。</div>';

      // Confusion Matrix
      document.getElementById("q-matrix").innerHTML = \`
        <div class="matrix-grid">
          <div></div>
          <div class="matrix-head">待人工结单<br>(当前 Open)</div>
          <div class="matrix-head">人机一致<br>(Aligned)</div>
          <div class="matrix-head">人机冲突<br>(Badcase)</div>

          <div class="matrix-row-label">
            <span>AI 判 Keep Open</span>
            <span style="font-size:11px;color:var(--text-muted);font-weight:500;">有效问题 / 需保留</span>
          </div>
          <div class="matrix-cell">
            <div class="num">\${cm.aiKeepOpen_humanOpen ?? 0}</div>
            <div class="cap">跟进处理中</div>
          </div>
          <div class="matrix-cell aligned">
            <div class="num" style="color:var(--good)">\${cm.aiKeepOpen_humanAccepted ?? 0}</div>
            <div class="cap">PR合入 / 修复结单</div>
          </div>
          <div class="matrix-cell">
            <div class="num" style="color:var(--warn)">\${cm.aiKeepOpen_humanRejected ?? 0}</div>
            <div class="cap">漏拦噪音 (Not Planned)</div>
          </div>

          <div class="matrix-row-label">
            <span>AI 判 Close / 分流</span>
            <span style="font-size:11px;color:var(--text-muted);font-weight:500;">重复/缺信息/超范围</span>
          </div>
          <div class="matrix-cell">
            <div class="num">\${cm.aiClose_humanOpen ?? 0}</div>
            <div class="cap">待 Maintainer 核实关单</div>
          </div>
          <div class="matrix-cell aligned">
            <div class="num" style="color:var(--good)">\${cm.aiClose_humanClosed ?? 0}</div>
            <div class="cap">确认关单减负</div>
          </div>
          <div class="matrix-cell redline">
            <div class="num" style="color:var(--danger)">\${cm.aiClose_humanAcceptedConflict ?? 0}</div>
            <div class="cap">P0 红线: 误杀有效单</div>
          </div>
        </div>
        <div style="margin-top:12px;font-size:12px;color:var(--text-muted);">
          注：由于绝不自动关单，当 Maintainer 在 GitHub 上合入 PR 或关闭工单后，每 4 小时定时任务会自动将该单从「待人工结单」划转至「人机一致」或「人机冲突」。
        </div>
      \`;

      // Badcase Workbench
      const badcaseItems = (qv.badcaseIds || []).map((id) => ITEMS_BY_NUM.get(Number(id))).filter(Boolean);
      document.getElementById("q-badcases").innerHTML = badcaseItems.length
        ? \`<div class="table-wrap"><table>
            <thead><tr><th>工单</th><th>AI 决策</th><th>触发入池的异常信号</th><th>证据保留 / 原始</th><th>模型与契约版本</th><th>操作</th></tr></thead>
            <tbody>
              \${badcaseItems
                .map(
                  (it) => \`
                <tr class="clickable-row" onclick="window._openItem(\${it.itemNumber}, 'developer')">
                  <td>
                    <span class="item-num">#\${it.itemNumber}</span>
                    <div style="font-size:12px;max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">\${esc(it.title)}</div>
                  </td>
                  <td>
                    \${toneBadge(it.decision + (it.closeReason !== "none" ? " (" + it.closeReason + ")" : ""), it.decision === "close" ? "warn" : "info")}
                  </td>
                  <td>
                    \${(it.badcaseReasons || [])
                      .map(
                        (r) =>
                          \`<div style="margin-bottom:4px;">\${toneBadge(r.label, r.severity === "critical" ? "danger" : r.severity === "warn" ? "warn" : "info")} <span style="font-size:12px;color:var(--text-muted);">\${esc(r.detail)}</span></div>\`
                      )
                      .join("")}
                  </td>
                  <td><strong>\${it.verifiedEvidenceCount} / \${it.rawEvidenceCount}</strong> <span style="color:var(--warn)">(-\${it.strippedEvidenceCount})</span></td>
                  <td><code>\${esc(it.model)}</code><br><code style="color:var(--text-dim);">\${esc(it.promptVersion)}</code></td>
                  <td><button class="btn btn-primary btn-xs">打开诊断抽屉</button></td>
                </tr>\`
                )
                .join("")}
            </tbody>
          </table></div>\`
        : '<div style="color:var(--good);padding:14px;">当前无任何待复盘异常样本。</div>';

      // Per-label precision table
      const lStats = qv.labelStats || [];
      document.getElementById("q-labels-table").innerHTML = \`
        <div class="table-wrap"><table>
          <thead>
            <tr>
              <th>标签名</th>
              <th>维度</th>
              <th>AI 产出总计</th>
              <th>已发布写入</th>
              <th>人工保留</th>
              <th>被人工删 (乱贴)</th>
              <th>人工补加 (漏贴)</th>
              <th>线上精确率</th>
            </tr>
          </thead>
          <tbody>
            \${lStats
              .map(
                (s) => \`
              <tr>
                <td><code>\${esc(s.label)}</code></td>
                <td style="font-size:12px;color:var(--text-muted);">\${esc(s.dimension)}</td>
                <td>\${s.aiProposedTotal}</td>
                <td>\${s.publishedCount}</td>
                <td style="color:var(--good);font-weight:700;">\${s.keptByHumanCount}</td>
                <td style="color:\${s.removedByHumanCount > 0 ? "var(--danger)" : "var(--text-dim)"};font-weight:700;">\${s.removedByHumanCount}</td>
                <td style="color:\${s.addedByHumanCount > 0 ? "var(--warn)" : "var(--text-dim)"};font-weight:700;">\${s.addedByHumanCount}</td>
                <td>\${s.precisionPct !== null ? \`<span class="badge \${s.precisionPct >= 85 ? "badge-good" : "badge-warn"}">\${s.precisionPct}%</span>\` : '<span class="badge badge-neutral">仅试跑</span>'}</td>
              </tr>\`
              )
              .join("")}
          </tbody>
        </table></div>\`;

      // Version Cohorts
      const cohorts = qv.versionCohorts || [];
      document.getElementById("q-cohorts").innerHTML = \`
        <div class="table-wrap"><table>
          <thead><tr><th>模型 / Prompt 指纹</th><th>样本数</th><th>证据通过率</th><th>中位成本</th><th>均轮数</th></tr></thead>
          <tbody>
            \${cohorts
              .map(
                (c) => \`
              <tr>
                <td>
                  <div style="font-weight:700;">\${esc(c.model)}</div>
                  <code style="color:var(--text-muted);">\${esc(c.promptVersion)} · \${esc(c.schemaVersion)}</code>
                </td>
                <td>\${c.runs}</td>
                <td><span class="badge \${c.evidenceValidRate >= 90 ? "badge-good" : "badge-warn"}">\${c.evidenceValidRate}%</span></td>
                <td>$\${c.medianCostUsd ?? "--"}</td>
                <td>\${c.avgTurns ?? "--"}</td>
              </tr>\`
              )
              .join("")}
          </tbody>
        </table></div>
        <div style="margin-top:10px;font-size:12px;color:var(--text-muted);">
          当修改 <code>prompts/*.md</code> 或 <code>decision.schema.json</code> 后，新运行会自动生成新的 SHA-256 指纹分桶，直接在此表对比调优前后的证据通过率、轮数与单价变化。
        </div>\`;
    }

    // ==================== PAGE 3: ENGINEERING & COST ====================
    function renderEngineeringPage() {
      const k = DATA.kpis;
      const ev = DATA.engineeringView || {};

      const eKpis = [
        {
          color: k.runSuccessRate >= 95 ? "var(--good)" : "var(--warn)",
          label: "近 7 天工作流成功率",
          badge: "SLO >= 95%",
          value: k.runSuccessRate + "%",
          sub: k.successfulRuns + " / " + k.totalRuns + " 成功（历史累计 " + (k.allTimeRuns || k.totalRuns) + " 次运行）",
        },
        {
          color: "var(--purple)",
          label: "评审核心执行中位 / P95",
          badge: "Runner 启动均 " + (k.avgRunnerSetupSec ?? 28) + "s",
          value: fmtMin(k.medianLatencySec),
          sub: "P95 " + fmtMin(k.p95LatencySec) + "（含检出、Agent 多轮取证与校验）",
        },
        {
          color: "var(--accent)",
          label: "单次评审中位成本",
          badge: "均 " + (k.avgTurns ?? "--") + " 轮推理",
          value: k.medianCostUsd !== null ? "$" + k.medianCostUsd.toFixed(3) : "N/A",
          sub: "近 " + k.metaRunsCount + " 次遥测总计消耗 $" + (k.totalCostUsd ?? 0).toFixed(2),
        },
        {
          color: "var(--good)",
          label: "Prompt Cache 命中率",
          badge: "均输出 " + Math.round((k.avgOutputTokens || 0) / 1000) + "k tok",
          value: (k.avgCacheHitRate ?? 0) + "%",
          sub: "均复用缓存 " + Math.round((k.avgCacheReadTokens || 0) / 1000) + "k tok / 新增输入 " + Math.round((k.avgInputTokens || 0) / 1000) + "k tok",
        },
      ];

      document.getElementById("e-kpis").innerHTML = eKpis
        .map(
          (c) => \`
        <div class="kpi-card">
          <div class="kpi-bar" style="background:\${c.color}"></div>
          <div class="kpi-label"><span>\${esc(c.label)}</span><span class="badge badge-neutral">\${esc(c.badge)}</span></div>
          <div class="kpi-value">\${esc(c.value)}</div>
          <div class="kpi-sub">\${esc(c.sub)}</div>
        </div>\`
        )
        .join("");

      // Stage Latency Anatomy
      const setupSec = k.avgRunnerSetupSec || 28;
      const coreSec = k.medianLatencySec || 247;
      const totalJobSec = setupSec + coreSec;
      const setupPct = Math.max(6, Math.round((setupSec / totalJobSec) * 100));
      const corePct = 100 - setupPct;

      const outliers = ev.outliers || [];
      document.getElementById("e-latency-breakdown").innerHTML = \`
        <div style="font-size:12.5px;color:var(--text-muted);margin-bottom:6px;">
          典型单次 Job 总耗时 <strong>~\${totalJobSec}s (\${(totalJobSec / 60).toFixed(1)} min)</strong> 阶段占比：
        </div>
        <div class="stacked-bar">
          <div class="stacked-seg" style="width:\${setupPct}%;background:#64748b;" title="Runner 初始化与构建: \${setupSec}s">\${setupPct}% 环境 (\${setupSec}s)</div>
          <div class="stacked-seg" style="width:\${corePct}%;background:linear-gradient(90deg, #0ea5e9, #8b5cf6);" title="仓库检出 + Claude CLI 多轮取证 + 确定性核验: \${coreSec}s">\${corePct}% 检出 + Agent 多轮推理核验 (\${coreSec}s)</div>
        </div>
        <div style="margin:12px 0 14px;padding:10px 12px;border-radius:8px;background:var(--bg-subtle);border:1px solid var(--border);font-size:12.3px;">
          <strong>⚡ 提速瓶颈结论：</strong>Runner 环境与依赖安装仅占 <strong>~\${setupSec}s (\${setupPct}%)</strong>，<strong>\${corePct}%</strong> 耗时集中在 Agent 平均 <strong>\${k.avgTurns} 轮</strong>工具探索及生成 <strong>25.3k 输出 Token</strong>（58 个必填大 Schema 字段）。服务端已上线毫秒级 <code>stageTimings</code> 埋点以进一步拆分检出与推理。
        </div>
        <div style="font-size:12px;font-weight:700;color:var(--text-muted);margin-bottom:8px;">各工单耗时与探索轮数分布：</div>
        \${outliers
          .slice(0, 6)
          .map((r) => {
            const pct = Math.min(100, Math.round(((r.reviewDurationSec || 0) / 400) * 100));
            return \`
            <div class="bar-row">
              <div class="bar-label" style="width:130px;"><strong>\${r.kind === "pr" ? "PR #" : "#"}\${r.itemNumber}</strong> <span style="color:var(--text-muted);">(\${r.numTurns}t)</span></div>
              <div class="bar-track"><div class="bar-fill" style="width:\${pct}%;background:var(--purple);"></div></div>
              <div class="bar-val">\${r.reviewDurationSec}s (+\${r.runnerSetupSec ?? "--"}s)</div>
            </div>\`;
          })
          .join("")}
      \`;

      // Token & Cost Anatomy
      const avgIn = k.avgInputTokens || 36915;
      const avgCache = k.avgCacheReadTokens || 358016;
      const avgOut = k.avgOutputTokens || 25300;
      const totTok = avgIn + avgCache + avgOut;
      const pCache = Math.round((avgCache / totTok) * 100);
      const pIn = Math.max(5, Math.round((avgIn / totTok) * 100));
      const pOut = Math.max(5, 100 - pCache - pIn);

      document.getElementById("e-cost-anatomy").innerHTML = \`
        <div style="font-size:12.5px;color:var(--text-muted);margin-bottom:6px;">
          单均总吞吐 <strong>\${Math.round(totTok / 1000)}k Tokens</strong> 构成（Cache 命中率 <strong>\${k.avgCacheHitRate}%</strong>）：
        </div>
        <div class="stacked-bar">
          <div class="stacked-seg" style="width:\${pCache}%;background:#22c55e;">缓存命中 \${Math.round(avgCache / 1000)}k</div>
          <div class="stacked-seg" style="width:\${pIn}%;background:#f59e0b;">新输入 \${Math.round(avgIn / 1000)}k</div>
          <div class="stacked-seg" style="width:\${pOut}%;background:#ec4899;">输出 \${Math.round(avgOut / 1000)}k</div>
        </div>
        <div class="table-wrap" style="margin-top:12px;">
          <table>
            <thead><tr><th>分组维度</th><th>样本</th><th>均成本</th><th>均轮数</th><th>均输出 Tokens</th></tr></thead>
            <tbody>
              \${(ev.costByKind || [])
                .map(
                  (g) => \`
                <tr>
                  <td><strong>\${esc(g.group)}</strong></td>
                  <td>\${g.count}</td>
                  <td>$\${g.avgCostUsd}</td>
                  <td>\${g.avgTurns} turns</td>
                  <td>\${(g.avgOutputTokens / 1000).toFixed(1)}k</td>
                </tr>\`
                )
                .join("")}
              \${(ev.costByCategory || [])
                .map(
                  (g) => \`
                <tr>
                  <td style="color:var(--text-muted);">类别: \${esc(g.group)}</td>
                  <td>\${g.count}</td>
                  <td>$\${g.avgCostUsd}</td>
                  <td>\${g.avgTurns} turns</td>
                  <td>\${(g.avgOutputTokens / 1000).toFixed(1)}k</td>
                </tr>\`
                )
                .join("")}
            </tbody>
          </table>
        </div>
        <div style="margin-top:10px;padding:10px 12px;border-radius:8px;background:var(--bg-subtle);border:1px solid var(--border);font-size:12.2px;">
          <strong>💰 降本行动点：</strong>注意 <code>support</code> 缺信息单 (#2) 仅判断“缺少版本与报错日志”仍跑了 <strong>17 轮 / 28.4k 输出 ($0.79)</strong>。对无代码栈的极短 Issue 增加前置快速通道，并将 Issue Schema 从 58 字段裁剪至 ~18 个核心字段，可将单均成本压降至 <strong>$0.30 ~ $0.35</strong>。
        </div>
      \`;

      // Outliers Table
      document.getElementById("e-outliers-table").innerHTML = \`
        <div class="table-wrap"><table>
          <thead>
            <tr>
              <th>工单</th>
              <th>类别</th>
              <th>单次成本</th>
              <th>推理轮数</th>
              <th>评审耗时</th>
              <th>缓存命中率</th>
              <th>新输入 / 缓存读取 / 输出 Tokens</th>
              <th>Actions 日志</th>
            </tr>
          </thead>
          <tbody>
            \${outliers
              .map(
                (r) => \`
              <tr class="clickable-row" onclick="window._openItem(\${r.itemNumber}, 'developer')">
                <td><span class="item-num">\${r.kind === "pr" ? "PR #" : "#"}\${r.itemNumber}</span></td>
                <td><span class="badge badge-neutral">\${esc(r.itemCategory)}</span></td>
                <td style="font-weight:800;color:\${(r.costUsd || 0) >= 0.85 ? "var(--warn)" : "var(--text)"};">$\${(r.costUsd || 0).toFixed(4)}</td>
                <td><strong>\${r.numTurns}</strong> turns</td>
                <td>\${r.reviewDurationSec}s</td>
                <td><span class="badge badge-good">\${r.cacheHitRate}%</span></td>
                <td><code>\${Math.round((r.inputTokens || 0) / 1000)}k</code> / <code>\${Math.round((r.cacheReadTokens || 0) / 1000)}k</code> / <code>\${Math.round((r.outputTokens || 0) / 1000)}k</code></td>
                <td><a href="\${esc(r.runUrl)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">Run #\${String(r.runId).slice(-5)} ↗</a></td>
              </tr>\`
              )
              .join("")}
          </tbody>
        </table></div>\`;

      // Failure Taxonomy
      const fails = ev.failureTaxonomy || [];
      document.getElementById("e-failures").innerHTML = fails.length
        ? \`<div class="table-wrap"><table>
            <thead><tr><th>故障根因分类</th><th>失败步骤</th><th>近 7 天</th><th>历史累计 (含早期调测)</th><th>最近发生时间</th></tr></thead>
            <tbody>
              \${fails
                .map(
                  (f) => \`
                <tr>
                  <td><strong>\${esc(f.label)}</strong></td>
                  <td><code>\${esc(f.failedStep)}</code></td>
                  <td><span class="badge \${f.count7d === 0 ? "badge-good" : "badge-danger"}">\${f.count7d}</span></td>
                  <td>\${f.countAllTime}</td>
                  <td style="font-size:12px;color:var(--text-muted);"><a href="\${esc(f.sampleRunUrl)}" target="_blank" rel="noopener">\${fmtCst(f.latestAt)} ↗</a></td>
                </tr>\`
                )
                .join("")}
            </tbody>
          </table></div>
          <div style="margin-top:10px;font-size:12px;color:var(--text-muted);">
            近 7 天正式运行期故障数为 <strong>0</strong>；历史 15 次失败全部来自 12-03 首次打通火山方舟网关与权限配置阶段的调测记录。
          </div>\`
        : '<div style="color:var(--good);">历史零失败记录！</div>';

      // Recent workflow runs
      const runs = (DATA.recentRuns || []).slice(0, 10);
      document.getElementById("e-recent-runs").innerHTML = \`
        <div class="table-wrap"><table>
          <thead><tr><th>Run ID</th><th>目标工单</th><th>模式</th><th>状态</th><th>耗时</th><th>成本</th></tr></thead>
          <tbody>
            \${runs
              .map(
                (r) => \`
              <tr>
                <td><a href="\${esc(r.runUrl)}" target="_blank" rel="noopener">#\${String(r.runId).slice(-6)} ↗</a></td>
                <td>\${r.itemNumber ? \`<button class="btn btn-xs" onclick="window._openItem(\${r.itemNumber}, 'developer')">\${r.kind === "pr" ? "PR #" : "#"}\${r.itemNumber}</button>\` : "--"}</td>
                <td>\${r.hasArtifact ? (r.dryRun ? '<span class="badge badge-neutral">Dry-Run</span>' : '<span class="badge badge-good">Publish</span>') : "--"}</td>
                <td>\${r.conclusion === "success" ? '<span class="badge badge-good">SUCCESS</span>' : \`<span class="badge badge-danger">\${esc(r.conclusion)}</span>\`}</td>
                <td>\${r.reviewDurationSec ?? r.jobDurationSec ?? "--"}s</td>
                <td>\${r.costUsd ? "$" + r.costUsd.toFixed(2) : "--"}</td>
              </tr>\`
              )
              .join("")}
          </tbody>
        </table></div>\`;
    }

    // ==================== PAGE 4: GOVERNANCE & ROI ====================
    function renderGovernancePage() {
      const gv = DATA.governanceView || {};
      const base = DATA.communityBaseline || {};
      const pp = base.painPoints || {};

      // Phases Stepper
      document.getElementById("g-phases").innerHTML = (gv.phases || [])
        .map((p) => {
          const stBadge =
            p.status === "DONE"
              ? '<span class="badge badge-good">✓ 已验证通过</span>'
              : p.status === "ACTIVE"
                ? '<span class="badge badge-info">● 当前运行阶段</span>'
                : '<span class="badge badge-neutral">○ 待解锁阶段</span>';
          return \`
          <div class="phase-card \${p.status === "ACTIVE" ? "active" : ""}">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">
              <strong>\${esc(p.name)}</strong>
              \${stBadge}
            </div>
            <div style="font-size:12.5px;color:var(--text-muted);">\${esc(p.scope)}</div>
          </div>\`;
        })
        .join("");

      // 3-Pillar Gates
      const pillars = [
        { id: "safety", title: "🛡️ 安全红线门禁 (一票否决)", sub: "保障社区仓库零破坏、零越权、零误杀" },
        { id: "quality", title: "🎯 业务信任与样本门禁", sub: "衡量分诊准确度与晋级 Phase 3 的条件" },
        { id: "ops", title: "⚡ 工程 SLA 与成本门禁", sub: "确保响应时效稳定、API 预算可控" },
      ];
      document.getElementById("g-gate-pillars").innerHTML = pillars
        .map((pil) => {
          const gs = (DATA.gates || []).filter((g) => g.pillar === pil.id);
          return \`
          <div class="panel">
            <div class="panel-header" style="margin-bottom:10px;">
              <div>
                <h3 class="panel-title">\${esc(pil.title)}</h3>
                <p class="panel-sub">\${esc(pil.sub)}</p>
              </div>
            </div>
            \${gs
              .map((g) => {
                const cls = g.status === "PASS" ? "badge-good" : g.status === "WARN" ? "badge-warn" : "badge-danger";
                return \`
                <div class="gate-item">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                    <strong>\${esc(g.name)}</strong>
                    <span class="badge \${cls}">\${esc(g.status)}</span>
                  </div>
                  <div style="display:flex;justify-content:space-between;font-size:12.5px;margin-top:4px;">
                    <span style="color:var(--text-muted);">目标: <code>\${esc(g.target)}</code></span>
                    <span>实测: <strong>\${esc(g.actual)}</strong></span>
                  </div>
                  <div style="font-size:11.5px;color:var(--text-muted);margin-top:4px;">\${esc(g.note)}</div>
                </div>\`;
              })
              .join("")}
          </div>\`;
        })
        .join("");

      // 722-Issue Community Baseline Insights
      document.getElementById("g-baseline").innerHTML = \`
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:14px;">
          <div class="roi-box">
            <div style="font-size:11.5px;color:var(--text-muted);">真实月均结单量</div>
            <div class="big">\${base.monthlyAvgIssues || 241} <span style="font-size:12px;font-weight:600;">单/月</span></div>
            <div style="font-size:11px;color:var(--text-muted);">11月峰值 \${base.peakMonth?.closedIssues || 361} 单</div>
          </div>
          <div class="roi-box">
            <div style="font-size:11.5px;color:var(--text-muted);">未填芯片型号占比</div>
            <div class="big" style="color:var(--warn);">\${pp.missingHardwareChipPct || 47.1}%</div>
            <div style="font-size:11px;color:var(--text-muted);">结单耗时 26.1d vs 12.0d</div>
          </div>
          <div class="roi-box">
            <div style="font-size:11.5px;color:var(--text-muted);">非代码 PR 结单占比</div>
            <div class="big" style="color:var(--accent);">\${pp.nonPrResolutionPct || 42.2}%</div>
            <div style="font-size:11px;color:var(--text-muted);">自关/缺信息/超范围/重复</div>
          </div>
        </div>
        <div style="font-size:12.5px;font-weight:700;margin-bottom:8px;">722 单真实关单结局分布（标蓝项均为 AI 首响可前置分流场景）：</div>
        \${(base.byCloseOutcome || [])
          .map(
            (o) => \`
          <div class="bar-row">
            <div class="bar-label" style="width:225px;">
              \${o.deflectable ? '<span class="badge badge-info" style="margin-right:4px;">可分流</span>' : ""}
              <span>\${esc(o.label)}</span>
            </div>
            <div class="bar-track">
              <div class="bar-fill" style="width:\${Math.min(100, o.pct * 3.2)}%;background:\${o.deflectable ? "var(--accent)" : "var(--border-strong)"};"></div>
            </div>
            <div class="bar-val" style="width:125px;"><strong>\${o.pct}%</strong> (\${o.count}单 · \${o.medianTtcDays}d)</div>
          </div>\`
          )
          .join("")}
      \`;

      // Interactive ROI Simulator
      const rd = gv.roiDefaults || {
        monthlyIssues: 241,
        monthlyPrs: 160,
        currentUnitCostUsd: 0.75,
        optimizedUnitCostUsd: 0.32,
        fastTrackPct: 44,
      };
      state.roiUnitCost = rd.currentUnitCostUsd;

      document.getElementById("g-roi-sim").innerHTML = \`
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px;">
          <button class="btn btn-primary btn-xs" id="roi-preset-cur">当前实测单价 ($\${rd.currentUnitCostUsd}/单)</button>
          <button class="btn btn-xs" id="roi-preset-opt">Schema精简+预筛优化后 ($\${rd.optimizedUnitCostUsd}/单)</button>
        </div>
        <div class="slider-group">
          <div class="slider-head"><span>月度新开 Issue 数量 (90d 真实均值 241)</span><strong id="lbl-roi-issues">\${rd.monthlyIssues} 单/月</strong></div>
          <input type="range" id="rng-roi-issues" min="50" max="500" step="5" value="\${rd.monthlyIssues}" />
        </div>
        <div class="slider-group">
          <div class="slider-head"><span>月度新开 PR 数量 (可按需仅先接 Issue 设为 0)</span><strong id="lbl-roi-prs">\${rd.monthlyPrs} 单/月</strong></div>
          <input type="range" id="rng-roi-prs" min="0" max="400" step="10" value="\${rd.monthlyPrs}" />
        </div>
        <div class="slider-group">
          <div class="slider-head"><span>快速分流/追问占比 (实测 44.4% · 历史基线 42.2%)</span><strong id="lbl-roi-ft">\${Math.round(rd.fastTrackPct)}%</strong></div>
          <input type="range" id="rng-roi-ft" min="20" max="65" step="1" value="\${Math.round(rd.fastTrackPct)}" />
        </div>

        <div class="roi-result-grid">
          <div class="roi-box">
            <div style="font-size:11.5px;color:var(--text-muted);">预计月度 API 总账单</div>
            <div class="big" style="color:var(--accent);" id="out-roi-cost">--</div>
            <div style="font-size:11px;color:var(--text-muted);" id="out-roi-daily">--</div>
          </div>
          <div class="roi-box">
            <div style="font-size:11.5px;color:var(--text-muted);">每月前置快速分流工单</div>
            <div class="big" style="color:var(--warn);" id="out-roi-deflect">--</div>
            <div style="font-size:11px;color:var(--text-muted);">免除人工首轮追问/查重</div>
          </div>
          <div class="roi-box">
            <div style="font-size:11.5px;color:var(--text-muted);">预计节省 Maintainer 工时</div>
            <div class="big" style="color:var(--good);" id="out-roi-hours">--</div>
            <div style="font-size:11px;color:var(--text-muted);" id="out-roi-days">--</div>
          </div>
        </div>
        <div style="margin-top:12px;font-size:11.8px;color:var(--text-muted);">
          测算口径：快速分流单（缺信息/重复/超范围）平均为 Maintainer 省去 15 分钟来回追问与检索；深度代码问题单通过直接给出核验源码行号与疑似 Owner 平均节省 25 分钟初筛翻代码时间。
        </div>
      \`;

      function updateRoiCalc() {
        const iss = Number(document.getElementById("rng-roi-issues").value);
        const prs = Number(document.getElementById("rng-roi-prs").value);
        const ftPct = Number(document.getElementById("rng-roi-ft").value);
        document.getElementById("lbl-roi-issues").textContent = iss + " 单/月";
        document.getElementById("lbl-roi-prs").textContent = prs + " 单/月";
        document.getElementById("lbl-roi-ft").textContent = ftPct + "%";

        const totalItems = iss + prs;
        const monthlyCost = totalItems * state.roiUnitCost;
        const fastCount = Math.round(totalItems * (ftPct / 100));
        const deepCount = totalItems - fastCount;
        const savedHours = Math.round((fastCount * 15 + deepCount * 25) / 60);
        const savedPersonDays = (savedHours / 8).toFixed(1);

        document.getElementById("out-roi-cost").textContent = "$" + Math.round(monthlyCost) + "/月";
        document.getElementById("out-roi-daily").textContent =
          "约 $" + (monthlyCost / 30).toFixed(1) + "/天 · 单价 $" + state.roiUnitCost.toFixed(2);
        document.getElementById("out-roi-deflect").textContent = fastCount + " 单/月";
        document.getElementById("out-roi-hours").textContent = "~" + savedHours + " 小时/月";
        document.getElementById("out-roi-days").textContent = "折合 ~" + savedPersonDays + " 人天核心研发精力";
      }

      ["rng-roi-issues", "rng-roi-prs", "rng-roi-ft"].forEach((id) => {
        document.getElementById(id).addEventListener("input", updateRoiCalc);
      });
      const btnCur = document.getElementById("roi-preset-cur");
      const btnOpt = document.getElementById("roi-preset-opt");
      btnCur.addEventListener("click", () => {
        state.roiUnitCost = rd.currentUnitCostUsd;
        btnCur.classList.add("btn-primary");
        btnOpt.classList.remove("btn-primary");
        updateRoiCalc();
      });
      btnOpt.addEventListener("click", () => {
        state.roiUnitCost = rd.optimizedUnitCostUsd;
        btnOpt.classList.add("btn-primary");
        btnCur.classList.remove("btn-primary");
        updateRoiCalc();
      });
      updateRoiCalc();
    }

    // ==================== DUAL-PERSPECTIVE DRAWER ====================
    window._openItem = function (itemNumber, mode) {
      const item = ITEMS_BY_NUM.get(Number(itemNumber));
      if (!item) {
        showToast("未找到工单 #" + itemNumber);
        return;
      }
      state.drawerItemNum = Number(itemNumber);
      if (mode) state.drawerMode = mode;
      renderDrawer();
      document.getElementById("drawer-backdrop").classList.add("open");
      document.getElementById("detail-drawer").classList.add("open");
    };

    function closeDrawer() {
      document.getElementById("drawer-backdrop").classList.remove("open");
      document.getElementById("detail-drawer").classList.remove("open");
    }

    function renderDrawer() {
      const item = ITEMS_BY_NUM.get(state.drawerItemNum);
      if (!item) return;

      document.querySelectorAll("[data-drmode]").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.drmode === state.drawerMode);
      });

      const act = item.recommendedAction || { badge: item.decision, tone: "info", actionText: "" };
      document.getElementById("dr-badges").innerHTML = [
        \`<span class="badge badge-info">\${item.kind === "pr" ? "PR #" : "Issue #"}\${item.itemNumber}</span>\`,
        priorityBadge(item.triagePriority),
        toneBadge(act.badge, act.tone),
        item.published
          ? '<span class="badge badge-good">已发布评论+标签</span>'
          : '<span class="badge badge-neutral">影子试跑产物</span>',
      ].join("");

      document.getElementById("dr-title").textContent = item.title;

      document.getElementById("dr-ext-links").innerHTML = [
        \`<a class="btn btn-xs" href="\${esc(item.itemUrl)}" target="_blank" rel="noopener">GitHub 工单 ↗</a>\`,
        item.botCommentUrl
          ? \`<a class="btn btn-xs" href="\${esc(item.botCommentUrl)}" target="_blank" rel="noopener">AI 评论 ↗</a>\`
          : "",
        \`<a class="btn btn-xs" href="\${esc(item.runUrl)}" target="_blank" rel="noopener">Actions 日志 ↗</a>\`,
      ].join("");

      const body = document.getElementById("dr-body");

      if (state.drawerMode === "maintainer") {
        body.innerHTML = \`
          <div class="drawer-sec">
            <h4>👉 建议 Maintainer 处置动作</h4>
            <div style="padding:11px 13px;border-radius:10px;background:var(--accent-soft);border:1px solid var(--accent);font-weight:650;">
              \${esc(act.actionText)}
            </div>
            <p style="margin:10px 0 0;font-size:13.2px;">\${esc(item.summary)}</p>
            \${item.bestSolution ? \`<div style="margin-top:8px;font-size:12.5px;color:var(--text-muted);"><strong>建议最佳路径：</strong>\${esc(item.bestSolution)}</div>\` : ""}
          </div>

          \${item.maintainerDecision ? \`
          <div class="drawer-sec">
            <h4>⚖️ 需 Maintainer 拍板的选择 (\${esc(item.maintainerDecision.kind)})</h4>
            <div style="font-weight:700;margin-bottom:6px;">\${esc(item.maintainerDecision.question)}</div>
            \${(item.maintainerDecision.options || [])
              .map(
                (opt) => \`
              <div class="ev-item" style="\${opt.recommended ? "border-color:var(--good);" : ""}">
                <strong>\${opt.recommended ? "✅ 推荐方案: " : "备选: "}\${esc(opt.title)}</strong>
                <div style="color:var(--text-muted);margin-top:3px;">\${esc(opt.body)}</div>
              </div>\`
              )
              .join("")}
          </div>\` : ""}

          <div class="drawer-sec">
            <h4>📂 经本地检出确定性核验的代码证据 (\${item.verifiedEvidenceCount} 条)</h4>
            \${(item.evidence || []).length
              ? (item.evidence || [])
                  .map(
                    (ev) => \`
                  <div class="ev-item">
                    <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                      <strong>\${esc(ev.label)}</strong>
                      \${ev.file ? (ev.fileUrl ? \`<a href="\${esc(ev.fileUrl)}" target="_blank" rel="noopener"><code>\${esc(ev.file)}\${ev.line ? ":" + ev.line : ""} ↗</code></a>\` : \`<code>\${esc(ev.file)}</code>\`) : ""}
                    </div>
                    <div style="color:var(--text-muted);margin-top:4px;">\${esc(ev.detail)}</div>
                  </div>\`
                  )
                  .join("")
              : '<div style="color:var(--text-muted);">无保留的文件级证据</div>'}
          </div>

          <div class="drawer-sec">
            <h4>👤 推荐跟进责任人 &amp; 建议修改文件</h4>
            \${(item.likelyOwners || [])
              .map(
                (o) => \`
              <div class="ev-item">
                <div style="display:flex;justify-content:space-between;">
                  <strong>@\${esc(o.person)}</strong>
                  <span class="badge badge-neutral">置信度: \${esc(o.confidence)}</span>
                </div>
                <div style="color:var(--text-muted);font-size:12px;margin-top:3px;">\${esc(o.role)}</div>
                \${(o.files || []).length ? \`<div style="margin-top:4px;">\${o.files.map((f) => \`<code>\${esc(f)}</code>\`).join(" ")}</div>\` : ""}
              </div>\`
              )
              .join("")}
            \${(item.workLikelyFiles || []).length ? \`<div style="margin-top:8px;font-size:12.5px;"><strong>疑似需改动文件：</strong>\${item.workLikelyFiles.map((f) => \`<code>\${esc(f)}</code>\`).join(" · ")}</div>\` : ""}
            \${(item.workValidation || []).length ? \`<div style="margin-top:6px;font-size:12.5px;"><strong>验证方法：</strong>\${item.workValidation.map((v) => \`<code>\${esc(v)}</code>\`).join(" · ")}</div>\` : ""}
          </div>

          \${(item.risks || []).length ? \`
          <div class="drawer-sec">
            <h4>⚠️ 风险与合入前阻塞项</h4>
            <ul style="margin:0;padding-left:18px;font-size:12.8px;">
              \${item.risks.map((r) => \`<li style="margin-bottom:4px;">\${esc(r)}</li>\`).join("")}
            </ul>
          </div>\` : ""}
        \`;
      } else if (state.drawerMode === "comment") {
        body.innerHTML = \`
          <div class="drawer-sec">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
              <h4 style="margin:0;">💬 已回写至仓库的 AI 评论全文</h4>
              \${item.botCommentUrl ? \`<a class="btn btn-primary btn-xs" href="\${esc(item.botCommentUrl)}" target="_blank" rel="noopener">去 GitHub 评论点 👍 / 👀 / 👎 打分 ↗</a>\` : ""}
            </div>
            \${item.botCommentBody
              ? \`<pre style="white-space:pre-wrap;word-break:break-word;padding:14px;border-radius:10px;background:var(--bg-subtle);border:1px solid var(--border);font-size:12.5px;line-height:1.6;margin:0;">\${esc(item.botCommentBody)}</pre>\`
              : '<div style="color:var(--text-muted);padding:14px;">该单为 Phase 1 影子试跑产物，未向仓库写入公开评论。</div>'}
          </div>
        \`;
      } else {
        // Developer Diagnostics Mode
        body.innerHTML = \`
          <div class="drawer-sec">
            <h4>🔄 人机一致性与标签 Diff</h4>
            <div class="ev-item">
              <div><strong>人机对齐状态：</strong>\${esc(item.alignment?.label || "--")}</div>
              <div style="margin-top:6px;"><strong>AI 派生白名单标签：</strong>\${(item.derivedLabels || []).map((l) => \`<code>\${esc(l)}</code>\`).join(" ") || "<span style='color:var(--text-muted)'>Dry-Run 未写标</span>"}</div>
              <div style="margin-top:6px;"><strong>仓库当前实际标签：</strong>\${(item.currentLabels || []).map((l) => \`<code>\${esc(l)}</code>\`).join(" ") || "无"}</div>
              \${item.overridden ? \`<div style="margin-top:6px;color:var(--warn);"><strong>检测到人工改标：</strong>移除 [\${esc((item.overrideDetail?.removedByHuman || []).join(", "))}] / 补加 [\${esc((item.overrideDetail?.addedByHuman || []).join(", "))}]</div>\` : ""}
            </div>
          </div>

          <div class="drawer-sec">
            <h4>🛡️ 确定性护栏校验明细 (保留 \${item.verifiedEvidenceCount} / 原始 \${item.rawEvidenceCount})</h4>
            \${(item.classifiedWarnings || []).length
              ? (item.classifiedWarnings || [])
                  .map(
                    (w) => \`
                  <div class="prescription-card">
                    <div><span class="badge badge-warn">\${esc(w.label)}</span> <code>\${esc(w.code)}</code></div>
                    <div class="raw-sample">\${esc(w.raw)}</div>
                    <div style="font-size:12px;"><strong>修复建议：</strong>\${esc(w.guidance)}</div>
                  </div>\`
                  )
                  .join("")
              : '<div style="color:var(--good);">✓ 0 告警，所有模型原始证据与字段 100% 通过校验。</div>'}
          </div>

          <div class="drawer-sec">
            <h4>🏷️ 模型打标理由归因 (labelJustifications)</h4>
            \${(item.labelJustifications || []).length
              ? (item.labelJustifications || [])
                  .map(
                    (lj) => \`
                  <div class="ev-item">
                    <code>\${esc(lj.label)}</code>
                    <div style="color:var(--text-muted);margin-top:3px;">\${esc(lj.reason)}</div>
                  </div>\`
                  )
                  .join("")
              : '<div style="color:var(--text-muted);">该单未附加优先级/影响面标签</div>'}
          </div>

          <div class="drawer-sec">
            <h4>⚡ 单次运行遥测 &amp; Token 账单明细</h4>
            <div class="ev-item" style="display:grid;grid-template-columns:repeat(2,1fr);gap:8px;">
              <div>模型: <code>\${esc(item.model)}</code></div>
              <div>契约版本: <code>\${esc(item.promptVersion)} / \${esc(item.schemaVersion)}</code></div>
              <div>单次成本: <strong>\${item.costUsd !== null ? "$" + item.costUsd.toFixed(4) : "N/A"}</strong></div>
              <div>探索轮数: <strong>\${item.numTurns ?? "N/A"} turns</strong></div>
              <div>评审耗时: <strong>\${item.reviewDurationSec ?? "--"}s</strong> (Job \${item.jobDurationSec ?? "--"}s)</div>
              <div>Cache 命中率: <strong>\${item.cacheHitRate !== null ? item.cacheHitRate + "%" : "N/A"}</strong></div>
              <div>新增 Input: <code>\${item.inputTokens ?? "--"}</code></div>
              <div>Cache Read: <code>\${item.cacheReadTokens ?? "--"}</code></div>
              <div>Output Tokens: <code>\${item.outputTokens ?? "--"}</code></div>
              <div>Run ID: <a href="\${esc(item.runUrl)}" target="_blank" rel="noopener">#\${item.runId} ↗</a></div>
            </div>
          </div>
        \`;
      }
    }

    // ==================== CSV EXPORT ====================
    function exportCsv() {
      const headers = [
        "itemNumber", "kind", "title", "triagePriority", "decision", "closeReason",
        "recommendedAction", "likelyOwner", "impactLabels", "verifiedEvidence",
        "rawEvidence", "published", "evalVerdict", "thumbsUp", "partialVotes", "thumbsDown",
        "overridden", "costUsd", "numTurns", "reviewDurationSec", "itemUrl", "botCommentUrl"
      ];
      const rows = (DATA.items || []).map((i) => [
        i.itemNumber,
        i.kind,
        i.title,
        i.triagePriority,
        i.decision,
        i.closeReason,
        i.recommendedAction?.actionText || "",
        i.likelyOwners?.[0]?.person || "",
        (i.impactLabels || []).join(";"),
        i.verifiedEvidenceCount,
        i.rawEvidenceCount,
        i.published,
        i.evalVerdict || "unrated",
        i.thumbsUp ?? 0,
        i.partialVotes ?? 0,
        i.thumbsDown ?? 0,
        i.overridden,
        i.costUsd ?? "",
        i.numTurns ?? "",
        i.reviewDurationSec ?? "",
        i.itemUrl,
        i.botCommentUrl || "",
      ]);
      const csv =
        "\uFEFF" +
        [headers, ...rows]
          .map((r) => r.map((v) => '"' + String(v ?? "").replace(/"/g, '""') + '"').join(","))
          .join("\\n");
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "vllm-ascend-ai-review-snapshot.csv";
      a.click();
    }

    // ==================== WIRE EVENTS & INIT ====================
    document.querySelectorAll(".nav-tab").forEach((btn) => {
      btn.addEventListener("click", () => switchPage(btn.dataset.page));
    });

    document.getElementById("m-impact-filter").addEventListener("change", (e) => {
      state.mImpact = e.target.value;
      renderMaintainerQueueSection();
    });
    document.getElementById("m-search").addEventListener("input", (e) => {
      state.mSearch = e.target.value;
      renderMaintainerQueueSection();
    });

    document.getElementById("global-jump").addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      const val = e.target.value.trim();
      if (!val) return;
      const numMatch = /^#?(\\d+)$/.exec(val);
      if (numMatch && ITEMS_BY_NUM.has(Number(numMatch[1]))) {
        window._openItem(
          Number(numMatch[1]),
          state.page === "quality" || state.page === "engineering" ? "developer" : "maintainer"
        );
        return;
      }
      switchPage("maintainer");
      state.mQueue = "all";
      state.mSearch = val;
      document.getElementById("m-search").value = val;
      renderMaintainerQueueSection();
    });

    document.getElementById("dr-close").addEventListener("click", closeDrawer);
    document.getElementById("drawer-backdrop").addEventListener("click", closeDrawer);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeDrawer();
    });
    document.querySelectorAll("[data-drmode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.drawerMode = btn.dataset.drmode;
        renderDrawer();
      });
    });

    document.getElementById("btn-export-csv").addEventListener("click", exportCsv);
    document.getElementById("btn-theme").addEventListener("click", () => {
      const cur = document.documentElement.getAttribute("data-theme") || "dark";
      applyTheme(cur === "dark" ? "light" : "dark");
    });

    const savedTheme = localStorage.getItem("va_dash_theme") || "dark";
    applyTheme(savedTheme);

    renderHeader();
    renderMaintainerPage();
    renderQualityPage();
    renderEngineeringPage();
    renderGovernancePage();

    const hashPage = (location.hash || "").replace(/^#/, "");
    if (hashPage) switchPage(hashPage, false);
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
  writeFileSync(join(DOCS_DIR, ".nojekyll"), "", "utf8");

  console.log("Rendered v2 4-page docs/index.html, docs/dashboard.json, assets/*.svg, README.md");
}

main();
