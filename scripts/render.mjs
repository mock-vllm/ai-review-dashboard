#!/usr/bin/env node
/**
 * Render `data/dashboard.json` into:
 *  - `docs/index.html`           (Presentation-grade interactive Web Dashboard for GitHub Pages)
 *  - `docs/dashboard.json`       (Copy of snapshot for direct web fetch/export)
 *  - `assets/kpi-cards.svg`      (Vector KPI banner for README)
 *  - `assets/distributions.svg`  (2-panel vector chart for README)
 *  - `README.md`                 (Landing page linking to GitHub Pages + quick snapshot)
 *
 * Zero external CDN or npm dependencies — loads instantaneously in any network.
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
  if (Number.isNaN(dt.getTime())) return iso;
  const cst = new Date(dt.getTime() + 8 * 3600 * 1000);
  return `${cst.toISOString().slice(0, 16).replace("T", " ")} UTC+8`;
}

function renderKpiSvg(data) {
  const k = data.kpis;
  const cards = [
    {
      label: "近7天成功率",
      value: `${k.runSuccessRate}%`,
      sub: `${k.successfulRuns} / ${k.totalRuns} runs`,
      accent: k.runSuccessRate >= 95 ? "#22c55e" : "#f59e0b",
    },
    {
      label: "安全违规数",
      value: `${k.safetyViolationCount}`,
      sub: "零越界 · 零误关",
      accent: k.safetyViolationCount === 0 ? "#22c55e" : "#ef4444",
    },
    {
      label: "证据校验通过率",
      value: `${k.evidenceValidRate}%`,
      sub: `${k.totalVerifiedEvidence}/${k.totalRawEvidence} verified`,
      accent: k.evidenceValidRate >= 90 ? "#38bdf8" : "#f59e0b",
    },
    {
      label: "中位耗时 / P95",
      value: k.medianLatencySec ? `${(k.medianLatencySec / 60).toFixed(1)}m` : "N/A",
      sub: k.p95LatencySec ? `P95 ${(k.p95LatencySec / 60).toFixed(1)}m` : "SLO <= 30m",
      accent: "#a78bfa",
    },
    {
      label: "单次中位费用",
      value: k.medianCostUsd !== null ? `$${k.medianCostUsd.toFixed(2)}` : "N/A",
      sub: k.avgTurns !== null ? `均 ${k.avgTurns} turns` : "deepseek-v4.1-flash",
      accent: "#34d399",
    },
    {
      label: "Cache 命中率",
      value: k.avgCacheHitRate !== null ? `${k.avgCacheHitRate}%` : "N/A",
      sub: k.avgOutputTokens !== null ? `均输出 ${(k.avgOutputTokens / 1000).toFixed(1)}k tok` : "Anthropic proxy",
      accent: "#60a5fa",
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
    <text x="14" y="68" fill="#f0f6fc" font-size="28" font-weight="700">${escXml(c.value)}</text>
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
  <text x="28" y="42" fill="#f0f6fc" font-size="15" font-weight="700">分流路由 &amp; 影响面标签分布</text>
  ${leftBars || '<text x="28" y="90" fill="#8b949e" font-size="13">暂无标签数据</text>'}

  <rect x="560" y="14" width="546" height="312" rx="12" fill="#161b22" stroke="#30363d"/>
  <text x="580" y="42" fill="#f0f6fc" font-size="15" font-weight="700">单条评审成本 ($USD) 与轮次对比</text>
  ${rightBars || '<text x="580" y="90" fill="#8b949e" font-size="13">暂无成本数据</text>'}
</svg>
`;
}

function gateBadge(status) {
  switch (status) {
    case "PASS":
      return "🟢 PASS";
    case "WARN":
      return "🟡 WARN";
    case "FAIL":
      return "🔴 FAIL";
    default:
      return "⚪ PENDING";
  }
}

function renderReadme(data) {
  const k = data.kpis;
  const lines = [
    "# AI Review 服务效果实时看板（vLLM-Ascend）",
    "",
    `### 🌐 在线交互式网页看板：[${PAGES_URL}](${PAGES_URL})`,
    "",
    `> **自动定时刷新**（GitHub Actions 每 4 小时采集并自动部署 GitHub Pages） · 最近更新：**${formatCst(data.generatedAt)}**  `,
    `> 服务仓：[\`${data.serviceRepo}\`](https://github.com/${data.serviceRepo}) · 目标仓：[\`${data.targetRepo}\`](https://github.com/${data.targetRepo}) · 覆盖 **${k.uniqueItemsReviewed}** 条去重评审项（**${k.publishedItemsCount}** 条已投影发布）`,
    "",
    "![KPI Overview](assets/kpi-cards.svg)",
    "",
    "![Distributions](assets/distributions.svg)",
    "",
    "## 投影放行门禁摘要（7d SLO）",
    "",
    "| 门禁指标 | 放行目标 | 当前实测 | 状态 |",
    "| --- | --- | --- | --- |",
    ...data.gates.map((g) => `| **${g.name}** | \`${g.target}\` | **${g.actual}** | ${gateBadge(g.status)} |`),
    "",
    "## 数据与脚本",
    "",
    `- 在线交互看板（支持筛选、深浅色切换、抽屉详情与 CSV/JSON 导出）：[${PAGES_URL}](${PAGES_URL})`,
    "- 原始 JSON 快照：[`data/dashboard.json`](data/dashboard.json)",
    "- 定时刷新工作流：[`.github/workflows/refresh-dashboard.yml`](.github/workflows/refresh-dashboard.yml)",
    "- 标签体系手册：[`ai-review-handbook/docs/08-workflow-labels.md`](https://github.com/mock-vllm/ai-review-handbook/blob/main/docs/08-workflow-labels.md)",
    "",
  ];
  return lines.join("\n");
}

function renderHtml(data) {
  const safeJson = JSON.stringify(data).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="zh-CN" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>vLLM-Ascend AI Review 服务效果实时看板</title>
  <style>
    :root {
      --bg: #0b0f17;
      --bg-elev: #121826;
      --card: #151c2c;
      --card-hover: #1b2438;
      --border: #263147;
      --text: #f1f5f9;
      --muted: #94a3b8;
      --green: #22c55e;
      --green-bg: rgba(34,197,94,.14);
      --yellow: #f59e0b;
      --yellow-bg: rgba(245,158,11,.14);
      --red: #ef4444;
      --red-bg: rgba(239,68,68,.14);
      --blue: #38bdf8;
      --blue-bg: rgba(56,189,248,.14);
      --purple: #a78bfa;
      --purple-bg: rgba(167,139,250,.14);
      --shadow: 0 10px 30px rgba(0,0,0,.35);
    }
    [data-theme="light"] {
      --bg: #f8fafc;
      --bg-elev: #ffffff;
      --card: #ffffff;
      --card-hover: #f1f5f9;
      --border: #e2e8f0;
      --text: #0f172a;
      --muted: #64748b;
      --green: #16a34a;
      --green-bg: rgba(22,163,74,.10);
      --yellow: #d97706;
      --yellow-bg: rgba(217,119,6,.10);
      --red: #dc2626;
      --red-bg: rgba(220,38,38,.10);
      --blue: #0284c7;
      --blue-bg: rgba(2,132,199,.10);
      --purple: #7c3aed;
      --purple-bg: rgba(124,58,237,.10);
      --shadow: 0 6px 20px rgba(15,23,42,.06);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
      line-height: 1.55;
      -webkit-font-smoothing: antialiased;
    }
    a { color: var(--blue); text-decoration: none; }
    a:hover { text-decoration: underline; }

    /* Top bar */
    .topbar {
      position: sticky; top: 0; z-index: 30;
      background: color-mix(in srgb, var(--bg-elev) 88%, transparent);
      backdrop-filter: blur(12px);
      border-bottom: 1px solid var(--border);
    }
    .topbar-inner {
      max-width: 1320px; margin: 0 auto; padding: 14px 24px;
      display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap;
    }
    .brand { display: flex; align-items: center; gap: 12px; }
    .logo {
      width: 36px; height: 36px; border-radius: 10px;
      background: linear-gradient(135deg, #0ea5e9, #8b5cf6);
      display: grid; place-items: center; font-weight: 800; color: #fff; font-size: 15px;
      box-shadow: 0 4px 14px rgba(14,165,233,.35);
    }
    .brand h1 { margin: 0; font-size: 18px; letter-spacing: -.01em; }
    .brand .sub { font-size: 12px; color: var(--muted); display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .live-dot {
      display: inline-block; width: 8px; height: 8px; border-radius: 50%;
      background: var(--green); box-shadow: 0 0 0 3px var(--green-bg);
    }
    .actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .btn {
      background: var(--card); color: var(--text); border: 1px solid var(--border);
      border-radius: 8px; padding: 6px 12px; font-size: 12px; font-weight: 600; cursor: pointer;
      display: inline-flex; align-items: center; gap: 6px; transition: .15s ease;
    }
    .btn:hover { background: var(--card-hover); border-color: var(--blue); text-decoration: none; }

    .wrap { max-width: 1320px; margin: 0 auto; padding: 24px 24px 64px; }

    /* KPI Strip */
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(195px, 1fr));
      gap: 14px;
      margin-bottom: 22px;
    }
    .kpi {
      background: var(--card); border: 1px solid var(--border); border-radius: 14px;
      padding: 16px 18px; position: relative; overflow: hidden; box-shadow: var(--shadow);
    }
    .kpi::before {
      content: ""; position: absolute; top: 0; left: 0; right: 0; height: 3px; background: var(--accent, var(--blue));
    }
    .kpi .lbl { font-size: 12px; font-weight: 600; color: var(--muted); }
    .kpi .val { font-size: 30px; font-weight: 800; margin: 6px 0 4px; letter-spacing: -.02em; }
    .kpi .sub { font-size: 12px; color: var(--muted); }

    /* Tabs */
    .tabs {
      display: flex; gap: 8px; margin-bottom: 18px; border-bottom: 1px solid var(--border); padding-bottom: 10px; flex-wrap: wrap;
    }
    .tab {
      background: transparent; color: var(--muted); border: 1px solid transparent;
      border-radius: 8px; padding: 8px 14px; font-size: 13px; font-weight: 600; cursor: pointer; transition: .15s;
    }
    .tab:hover { color: var(--text); background: var(--card); }
    .tab.active { color: var(--text); background: var(--card); border-color: var(--border); box-shadow: var(--shadow); }
    .panel { display: none; }
    .panel.active { display: block; }

    /* Cards & Grid */
    .two-col { display: grid; grid-template-columns: repeat(auto-fit, minmax(460px, 1fr)); gap: 16px; margin-bottom: 18px; }
    .card {
      background: var(--card); border: 1px solid var(--border); border-radius: 14px;
      padding: 18px 20px; margin-bottom: 18px; box-shadow: var(--shadow);
    }
    .card-hd {
      display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 14px; flex-wrap: wrap;
    }
    .card h2 { margin: 0; font-size: 15px; font-weight: 700; }
    .card .hint { font-size: 12px; color: var(--muted); }

    /* Bars */
    .bar-row { display: grid; grid-template-columns: 190px 1fr 78px; align-items: center; gap: 10px; margin-bottom: 10px; font-size: 12px; }
    .bar-track { height: 12px; background: color-mix(in srgb, var(--border) 65%, transparent); border-radius: 999px; overflow: hidden; }
    .bar-fill { height: 100%; border-radius: 999px; transition: width .4s ease; }
    .bar-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
    .bar-num { text-align: right; font-variant-numeric: tabular-nums; font-weight: 600; color: var(--muted); }

    /* Tables */
    .tbl-wrap { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { text-align: left; padding: 11px 10px; border-bottom: 1px solid var(--border); vertical-align: top; }
    th { color: var(--muted); font-size: 11px; text-transform: uppercase; letter-spacing: .04em; font-weight: 700; white-space: nowrap; }
    tbody tr.clickable { cursor: pointer; transition: background .12s; }
    tbody tr.clickable:hover { background: var(--card-hover); }

    /* Pills & badges */
    .badge {
      display: inline-flex; align-items: center; gap: 5px; padding: 2px 9px;
      border-radius: 999px; font-size: 11px; font-weight: 700; white-space: nowrap;
    }
    .b-PASS { color: var(--green); background: var(--green-bg); }
    .b-WARN { color: var(--yellow); background: var(--yellow-bg); }
    .b-FAIL { color: var(--red); background: var(--red-bg); }
    .b-PENDING { color: var(--muted); background: color-mix(in srgb, var(--border) 50%, transparent); }

    .pill {
      display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600;
      margin: 1px 4px 2px 0; border: 1px solid var(--border); background: var(--bg-elev); white-space: nowrap;
    }
    .p-route { border-color: color-mix(in srgb, var(--blue) 50%, var(--border)); color: var(--blue); background: var(--blue-bg); }
    .p-impact { border-color: color-mix(in srgb, var(--purple) 50%, var(--border)); color: var(--purple); background: var(--purple-bg); }
    .p-prio { border-color: color-mix(in srgb, var(--yellow) 55%, var(--border)); color: var(--yellow); background: var(--yellow-bg); }
    .p-sec { border-color: color-mix(in srgb, var(--red) 55%, var(--border)); color: var(--red); background: var(--red-bg); }

    .filters { display: flex; gap: 10px; margin-bottom: 14px; flex-wrap: wrap; }
    input, select {
      background: var(--bg); color: var(--text); border: 1px solid var(--border);
      border-radius: 8px; padding: 7px 11px; font-size: 13px; outline: none;
    }
    input:focus, select:focus { border-color: var(--blue); }
    input { min-width: 240px; }

    /* Drawer modal for item detail */
    .drawer-backdrop {
      position: fixed; inset: 0; background: rgba(0,0,0,.55); z-index: 50;
      display: none; justify-content: flex-end;
    }
    .drawer-backdrop.open { display: flex; }
    .drawer {
      width: min(560px, 100vw); height: 100%; background: var(--bg-elev);
      border-left: 1px solid var(--border); padding: 22px 24px; overflow-y: auto;
      box-shadow: -12px 0 36px rgba(0,0,0,.45);
    }
    .drawer-hd { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; margin-bottom: 16px; border-bottom: 1px solid var(--border); padding-bottom: 12px; }
    .drawer h3 { margin: 0 0 4px; font-size: 17px; }
    .kv-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 10px; margin: 14px 0; }
    .kv { background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px; }
    .kv .k { font-size: 11px; color: var(--muted); font-weight: 600; }
    .kv .v { font-size: 14px; font-weight: 700; margin-top: 2px; }
    .box { background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 12px 14px; margin: 12px 0; font-size: 13px; }
    .box h4 { margin: 0 0 8px; font-size: 12px; color: var(--muted); text-transform: uppercase; letter-spacing: .04em; }
    .warn-list { margin: 0; padding-left: 18px; color: var(--yellow); font-size: 12px; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 12px; }
  </style>
</head>
<body>
  <div class="topbar">
    <div class="topbar-inner">
      <div class="brand">
        <div class="logo">AI</div>
        <div>
          <h1>vLLM-Ascend AI Review 服务效果实时看板</h1>
          <div class="sub">
            <span class="live-dot"></span>
            <span>GitHub Actions 每 4 小时自动刷新</span>
            <span>·</span>
            <span id="repoMeta"></span>
            <span>·</span>
            <span id="updatedAt"></span>
          </div>
        </div>
      </div>
      <div class="actions">
        <a class="btn" href="https://github.com/mock-vllm/ai-review-handbook/blob/main/docs/08-workflow-labels.md" target="_blank">🏷️ 标签手册</a>
        <a class="btn" href="https://github.com/mock-vllm/ai-review-service" target="_blank">⚙️ 服务仓</a>
        <button class="btn" id="btnExportCsv">⬇ 导出 CSV</button>
        <button class="btn" id="btnExportJson">⬇ JSON</button>
        <button class="btn" id="btnTheme">☀️ 浅色模式</button>
      </div>
    </div>
  </div>

  <div class="wrap">
    <div class="kpi-grid" id="kpiGrid"></div>

    <div class="tabs">
      <button class="tab active" data-tab="overview">📊 总览与放行门禁</button>
      <button class="tab" data-tab="cases">🔍 逐条抽检明细 (<span id="caseCount">0</span>)</button>
      <button class="tab" data-tab="runs">🕒 运行历史 (<span id="runCount">0</span>)</button>
    </div>

    <!-- Tab 1: Overview & Gates -->
    <div class="panel active" id="panel-overview">
      <div class="card">
        <div class="card-hd">
          <h2>投影放行门禁（Go / No-Go Gate · 7d Rolling SLO）</h2>
          <span id="gateSummary" class="hint"></span>
        </div>
        <div class="tbl-wrap">
          <table>
            <thead>
              <tr><th>门禁指标</th><th>放行目标</th><th>当前实测</th><th>状态</th><th>说明</th></tr>
            </thead>
            <tbody id="gateBody"></tbody>
          </table>
        </div>
      </div>

      <div class="two-col">
        <div class="card" style="margin-bottom:0">
          <div class="card-hd">
            <h2>分流路由 &amp; 影响面标签分布</h2>
            <span class="hint">去重最新评审项</span>
          </div>
          <div id="labelChart"></div>
        </div>
        <div class="card" style="margin-bottom:0">
          <div class="card-hd">
            <h2>单条评审成本 ($USD) 与轮次对比</h2>
            <span class="hint">绿 ≤ $0.70 · 黄 ≤ $1.00</span>
          </div>
          <div id="costChart"></div>
        </div>
      </div>
    </div>

    <!-- Tab 2: Case Inspector -->
    <div class="panel" id="panel-cases">
      <div class="card">
        <div class="card-hd">
          <h2>逐条评审抽检明细（点击任意行查看完整证据、Token 与告警详情）</h2>
          <span class="hint" id="filterCount"></span>
        </div>
        <div class="filters">
          <input id="q" placeholder="搜索编号、标题、标签或结论..." />
          <select id="kindFilter">
            <option value="">全部类型</option>
            <option value="issue">Issue</option>
            <option value="pr">PR</option>
          </select>
          <select id="pubFilter">
            <option value="">全部模式</option>
            <option value="published">已真实投影（评论+打标）</option>
            <option value="dryrun">仅 Dry-run</option>
          </select>
          <select id="decFilter">
            <option value="">全部结论</option>
            <option value="keep_open">keep_open</option>
            <option value="close">close 建议</option>
          </select>
        </div>
        <div class="tbl-wrap">
          <table>
            <thead>
              <tr>
                <th>对象</th>
                <th>结论 / 路由</th>
                <th>已打标签</th>
                <th>证据</th>
                <th>轮次 / 耗时</th>
                <th>费用 / Cache</th>
                <th>改标 / 反馈</th>
                <th>直达</th>
              </tr>
            </thead>
            <tbody id="casesBody"></tbody>
          </table>
        </div>
      </div>
    </div>

    <!-- Tab 3: Recent Runs -->
    <div class="panel" id="panel-runs">
      <div class="card">
        <div class="card-hd">
          <h2>最近 Actions 运行记录（<code>review.yml</code>）</h2>
          <span class="hint">包含最近 25 次 completed 运行</span>
        </div>
        <div class="tbl-wrap">
          <table>
            <thead>
              <tr>
                <th>Run ID</th>
                <th>时间 (UTC+8)</th>
                <th>状态</th>
                <th>对象</th>
                <th>模式</th>
                <th>耗时</th>
                <th>轮次 / 费用</th>
                <th>结论</th>
              </tr>
            </thead>
            <tbody id="runsBody"></tbody>
          </table>
        </div>
      </div>
    </div>
  </div>

  <!-- Detail Drawer -->
  <div class="drawer-backdrop" id="drawerBackdrop">
    <div class="drawer" id="drawerContent"></div>
  </div>

  <script>
    const DATA = ${safeJson};
    const k = DATA.kpis;

    function fmtCst(iso) {
      const d = new Date(iso);
      if (isNaN(d.getTime())) return iso || "—";
      const cst = new Date(d.getTime() + 8 * 3600 * 1000);
      return cst.toISOString().slice(0, 16).replace("T", " ");
    }

    function esc(s) {
      return String(s ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
    }

    function pillClass(lbl) {
      if (lbl === "impact:security" || lbl === "P0") return "pill p-sec";
      if (lbl.startsWith("ai-review:")) return "pill p-route";
      if (lbl.startsWith("impact:") || lbl.startsWith("merge-risk:")) return "pill p-impact";
      if (/^P[0-3]$/.test(lbl)) return "pill p-prio";
      return "pill";
    }

    // Header meta
    document.getElementById("repoMeta").innerHTML =
      '<a href="https://github.com/' + DATA.serviceRepo + '" target="_blank">' + DATA.serviceRepo + '</a> → ' +
      '<a href="https://github.com/' + DATA.targetRepo + '" target="_blank">' + DATA.targetRepo + '</a>';
    document.getElementById("updatedAt").textContent = "最近刷新: " + fmtCst(DATA.generatedAt) + " UTC+8";
    document.getElementById("caseCount").textContent = DATA.items.length;
    document.getElementById("runCount").textContent = DATA.recentRuns.length;

    // KPI Cards
    const kpiCards = [
      { lbl: "近 7 天运行成功率", val: k.runSuccessRate + "%", sub: k.successfulRuns + " / " + k.totalRuns + " 次成功", accent: k.runSuccessRate >= 95 ? "var(--green)" : "var(--yellow)" },
      { lbl: "安全与边界违规", val: String(k.safetyViolationCount), sub: "零私钥泄漏 · 零越界 · 零误关", accent: k.safetyViolationCount === 0 ? "var(--green)" : "var(--red)" },
      { lbl: "证据校验通过率", val: k.evidenceValidRate + "%", sub: k.totalVerifiedEvidence + " / " + k.totalRawEvidence + " 条源码/命令证据有效", accent: k.evidenceValidRate >= 90 ? "var(--blue)" : "var(--yellow)" },
      { lbl: "中位 / P95 耗时", val: k.medianLatencySec ? (k.medianLatencySec/60).toFixed(1) + "m" : "N/A", sub: k.p95LatencySec ? "P95 " + (k.p95LatencySec/60).toFixed(1) + "m (SLO ≤ 30m)" : "", accent: "var(--purple)" },
      { lbl: "单次中位费用", val: k.medianCostUsd !== null ? "$" + k.medianCostUsd.toFixed(2) : "N/A", sub: "均 " + (k.avgTurns ?? "—") + " 轮 · 累计 $" + k.totalCostUsd.toFixed(2), accent: "#34d399" },
      { lbl: "Prompt Cache 命中率", val: k.avgCacheHitRate !== null ? k.avgCacheHitRate + "%" : "N/A", sub: k.avgOutputTokens ? "均输出 " + (k.avgOutputTokens/1000).toFixed(1) + "k tokens" : "Anthropic proxy", accent: "var(--blue)" },
    ];
    document.getElementById("kpiGrid").innerHTML = kpiCards.map(c =>
      '<div class="kpi" style="--accent:' + c.accent + '"><div class="lbl">' + c.lbl + '</div><div class="val">' + c.val + '</div><div class="sub">' + c.sub + '</div></div>'
    ).join("");

    // Gates
    const passCount = DATA.gates.filter(g => g.status === "PASS").length;
    const warnCount = DATA.gates.filter(g => g.status === "WARN").length;
    const failCount = DATA.gates.filter(g => g.status === "FAIL").length;
    document.getElementById("gateSummary").textContent = passCount + "/" + DATA.gates.length + " PASS · " + warnCount + " WARN · " + failCount + " FAIL";
    document.getElementById("gateBody").innerHTML = DATA.gates.map(g =>
      '<tr><td><b>' + esc(g.name) + '</b></td><td><code>' + esc(g.target) + '</code></td><td><b>' + esc(g.actual) + '</b></td>'
      + '<td><span class="badge b-' + g.status + '">' + g.status + '</span></td><td style="color:var(--muted)">' + esc(g.note) + '</td></tr>'
    ).join("");

    // Left chart: routing + impact labels
    const lblEntries = [
      ...Object.entries(DATA.distributions.byRoutingLabel).filter(([k]) => !k.startsWith("(")),
      ...Object.entries(DATA.distributions.byImpact),
    ].sort((a,b) => b[1] - a[1]).slice(0, 10);
    const maxLbl = Math.max(1, ...lblEntries.map(([,v]) => v));
    document.getElementById("labelChart").innerHTML = lblEntries.length
      ? lblEntries.map(([name, val]) => {
          const pct = Math.max(8, Math.round((val / maxLbl) * 100));
          const col = name.startsWith("ai-review:") ? "var(--blue)" : "var(--purple)";
          return '<div class="bar-row"><div class="bar-name" title="' + esc(name) + '">' + esc(name) + '</div>'
            + '<div class="bar-track"><div class="bar-fill" style="width:' + pct + '%;background:' + col + '"></div></div>'
            + '<div class="bar-num">' + val + ' 条</div></div>';
        }).join("")
      : '<div style="color:var(--muted);font-size:13px">暂无标签分布数据</div>';

    // Right chart: cost & turns
    const costItems = DATA.items.filter(i => i.costUsd !== null).slice(0, 10).reverse();
    const maxCost = Math.max(1.0, ...costItems.map(i => i.costUsd || 0));
    document.getElementById("costChart").innerHTML = costItems.length
      ? costItems.map(it => {
          const pct = Math.max(8, Math.round(((it.costUsd || 0) / maxCost) * 100));
          const col = it.costUsd <= 0.7 ? "var(--green)" : it.costUsd <= 1.0 ? "var(--yellow)" : "var(--red)";
          const tag = (it.kind === "pr" ? "PR #" : "Issue #") + it.itemNumber + " · " + (it.triagePriority || "none");
          return '<div class="bar-row"><div class="bar-name">' + esc(tag) + '</div>'
            + '<div class="bar-track"><div class="bar-fill" style="width:' + pct + '%;background:' + col + '"></div></div>'
            + '<div class="bar-num">$' + it.costUsd.toFixed(2) + ' · ' + (it.numTurns ?? "?") + 't</div></div>';
        }).join("")
      : '<div style="color:var(--muted);font-size:13px">暂无费用数据</div>';

    // Cases table + Drawer
    function openDrawer(item) {
      const lbls = (item.liveBotLabels && item.liveBotLabels.length ? item.liveBotLabels : item.derivedLabels || item.impactLabels || []);
      const warnHtml = item.warnings && item.warnings.length
        ? '<div class="box"><h4>校验告警 (' + item.warnings.length + ')</h4><ul class="warn-list">' + item.warnings.map(w => '<li>' + esc(w) + '</li>').join("") + '</ul></div>'
        : "";
      document.getElementById("drawerContent").innerHTML =
        '<div class="drawer-hd"><div>'
          + '<h3>' + (item.kind === "pr" ? "PR" : "Issue") + ' #' + item.itemNumber + '</h3>'
          + '<div style="font-size:13px;color:var(--muted)">' + esc(item.title) + '</div>'
        + '</div><button class="btn" id="closeDrawer">✕ 关闭</button></div>'
        + '<div style="margin-bottom:10px">' + (lbls.map(l => '<span class="' + pillClass(l) + '">' + esc(l) + '</span>').join("") || '<span class="pill">无标签</span>') + '</div>'
        + '<div class="kv-grid">'
          + '<div class="kv"><div class="k">处置建议 / 理由</div><div class="v">' + esc(item.decision) + ' (' + esc(item.closeReason) + ')</div></div>'
          + '<div class="kv"><div class="k">类别 / 优先级 / 路由</div><div class="v">' + esc(item.itemCategory) + ' · ' + esc(item.triagePriority) + ' · ' + esc(item.workCandidate) + '</div></div>'
          + '<div class="kv"><div class="k">证据校验</div><div class="v">' + item.verifiedEvidenceCount + ' / ' + item.rawEvidenceCount + ' 通过</div></div>'
          + '<div class="kv"><div class="k">轮次 / 耗时</div><div class="v">' + (item.numTurns ?? "—") + ' turns · ' + (item.reviewDurationSec ? (item.reviewDurationSec/60).toFixed(1) + ' min' : "—") + '</div></div>'
          + '<div class="kv"><div class="k">费用 / Cache 命中</div><div class="v">' + (item.costUsd !== null ? '$' + item.costUsd.toFixed(3) : "—") + ' · ' + (item.cacheHitRate !== null ? item.cacheHitRate + '%' : "—") + '</div></div>'
          + '<div class="kv"><div class="k">Token 消耗 (In / Cache / Out)</div><div class="v" style="font-size:12px">' + (item.inputTokens ?? "—") + ' / ' + (item.cacheReadTokens ?? "—") + ' / ' + (item.outputTokens ?? "—") + '</div></div>'
        + '</div>'
        + '<div class="box"><h4>AI 评审摘要</h4><div>' + esc(item.summary || "无摘要") + '</div></div>'
        + warnHtml
        + '<div class="actions" style="margin-top:16px">'
          + '<a class="btn" href="' + item.itemUrl + '" target="_blank">打开 GitHub ' + (item.kind === "pr" ? "PR" : "Issue") + ' ↗</a>'
          + (item.botCommentUrl ? '<a class="btn" href="' + item.botCommentUrl + '" target="_blank">查看 Bot 评论 ↗</a>' : "")
          + '<a class="btn" href="' + item.runUrl + '" target="_blank">查看 Actions Run ↗</a>'
        + '</div>';
      document.getElementById("drawerBackdrop").classList.add("open");
      document.getElementById("closeDrawer").onclick = () => document.getElementById("drawerBackdrop").classList.remove("open");
    }
    document.getElementById("drawerBackdrop").addEventListener("click", e => {
      if (e.target.id === "drawerBackdrop") e.currentTarget.classList.remove("open");
    });

    function renderCases() {
      const q = document.getElementById("q").value.trim().toLowerCase();
      const kf = document.getElementById("kindFilter").value;
      const pf = document.getElementById("pubFilter").value;
      const df = document.getElementById("decFilter").value;
      const filtered = DATA.items.filter(it => {
        if (kf && it.kind !== kf) return false;
        if (pf === "published" && !it.published) return false;
        if (pf === "dryrun" && it.published) return false;
        if (df && it.decision !== df) return false;
        if (q) {
          const hay = [it.itemNumber, it.title, it.decision, it.closeReason, it.itemCategory, ...(it.liveBotLabels||[]), ...(it.derivedLabels||[]), ...(it.impactLabels||[])].join(" ").toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
      document.getElementById("filterCount").textContent = "显示 " + filtered.length + " / " + DATA.items.length + " 条";
      const tbody = document.getElementById("casesBody");
      tbody.innerHTML = filtered.map((it, idx) => {
        const lbls = (it.liveBotLabels && it.liveBotLabels.length ? it.liveBotLabels : (it.derivedLabels && it.derivedLabels.length ? it.derivedLabels : it.impactLabels || []));
        const lblHtml = lbls.map(l => '<span class="' + pillClass(l) + '">' + esc(l) + '</span>').join("") || '<span style="color:var(--muted)">—</span>';
        const lat = it.reviewDurationSec !== null ? (it.reviewDurationSec/60).toFixed(1) + "m" : "—";
        const cost = it.costUsd !== null ? "$" + it.costUsd.toFixed(2) + " / " + (it.cacheHitRate !== null ? it.cacheHitRate + "%" : "—") : "—";
        const st = !it.published
          ? '<span class="badge b-PENDING">Dry-run</span>'
          : it.overridden
            ? '<span class="badge b-WARN">⚠️ 已改标</span>'
            : '<span class="badge b-PASS">✅ 一致 (👍' + it.thumbsUp + ' 👎' + it.thumbsDown + ')</span>';
        return '<tr class="clickable" data-idx="' + idx + '">'
          + '<td><b>' + (it.kind === "pr" ? "PR" : "Issue") + ' #' + it.itemNumber + '</b><div style="font-size:12px;color:var(--muted);max-width:260px">' + esc(it.title) + '</div></td>'
          + '<td><code>' + esc(it.decision) + '</code><div style="font-size:11px;color:var(--muted)">' + esc(it.decision === "close" ? it.closeReason : it.workCandidate) + '</div></td>'
          + '<td style="max-width:230px">' + lblHtml + '</td>'
          + '<td>' + it.verifiedEvidenceCount + '/' + it.rawEvidenceCount + (it.warningsCount ? ' <span style="color:var(--yellow)">(⚠' + it.warningsCount + ')</span>' : '') + '</td>'
          + '<td>' + (it.numTurns ?? "—") + 't / ' + lat + '</td>'
          + '<td>' + cost + '</td>'
          + '<td>' + st + '</td>'
          + '<td onclick="event.stopPropagation()"><a href="' + it.itemUrl + '" target="_blank">原单</a>' + (it.botCommentUrl ? ' · <a href="' + it.botCommentUrl + '" target="_blank">评论</a>' : '') + ' · <a href="' + it.runUrl + '" target="_blank">Run</a></td>'
          + '</tr>';
      }).join("");
      tbody.querySelectorAll("tr.clickable").forEach(tr => {
        tr.addEventListener("click", () => openDrawer(filtered[Number(tr.dataset.idx)]));
      });
    }
    ["q","kindFilter","pubFilter","decFilter"].forEach(id => document.getElementById(id).addEventListener("input", renderCases));
    renderCases();

    // Recent runs table
    document.getElementById("runsBody").innerHTML = DATA.recentRuns.map(r => {
      const badge = r.conclusion === "success" ? "b-PASS" : "b-FAIL";
      const obj = r.hasArtifact ? ((r.kind === "pr" ? "PR #" : "Issue #") + r.itemNumber) : "—";
      const mode = !r.hasArtifact ? "—" : (r.dryRun ? "Dry-run" : "Publish");
      const dur = r.jobDurationSec !== null ? (r.jobDurationSec/60).toFixed(1) + "m" : "—";
      const ct = r.costUsd !== null ? (r.numTurns ?? "—") + "t / $" + r.costUsd.toFixed(2) : "—";
      return '<tr><td><a href="' + r.runUrl + '" target="_blank"><code>' + r.runId + '</code></a></td>'
        + '<td>' + fmtCst(r.createdAt) + '</td>'
        + '<td><span class="badge ' + badge + '">' + esc(r.conclusion) + '</span></td>'
        + '<td>' + obj + '</td>'
        + '<td>' + mode + '</td>'
        + '<td>' + dur + '</td>'
        + '<td>' + ct + '</td>'
        + '<td>' + (r.decision ? '<code>' + esc(r.decision) + '</code>' : "—") + '</td></tr>';
    }).join("");

    // Tabs
    document.querySelectorAll(".tab").forEach(btn => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".tab").forEach(b => b.classList.remove("active"));
        document.querySelectorAll(".panel").forEach(p => p.classList.remove("active"));
        btn.classList.add("active");
        document.getElementById("panel-" + btn.dataset.tab).classList.add("active");
      });
    });

    // Theme toggle
    const themeBtn = document.getElementById("btnTheme");
    themeBtn.addEventListener("click", () => {
      const cur = document.documentElement.getAttribute("data-theme");
      const next = cur === "dark" ? "light" : "dark";
      document.documentElement.setAttribute("data-theme", next);
      themeBtn.textContent = next === "dark" ? "☀️ 浅色模式" : "🌙 深色模式";
    });

    // Exports
    function download(filename, content, type) {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([content], { type }));
      a.download = filename;
      a.click();
    }
    document.getElementById("btnExportJson").onclick = () =>
      download("ai-review-dashboard.json", JSON.stringify(DATA, null, 2), "application/json");
    document.getElementById("btnExportCsv").onclick = () => {
      const cols = ["itemNumber","kind","title","decision","closeReason","triagePriority","workCandidate","verifiedEvidenceCount","rawEvidenceCount","numTurns","reviewDurationSec","costUsd","cacheHitRate","published","overridden","itemUrl","runUrl"];
      const lines = [cols.join(","), ...DATA.items.map(it => cols.map(c => JSON.stringify(it[c] ?? "")).join(","))];
      download("ai-review-dashboard.csv", "\\ufeff" + lines.join("\\n"), "text/csv;charset=utf-8");
    };
  </script>
</body>
</html>
`;
}

function main() {
  const data = JSON.parse(readFileSync(DATA_PATH, "utf8"));
  mkdirSync(ASSETS_DIR, { recursive: true });
  mkdirSync(DOCS_DIR, { recursive: true });

  writeFileSync(join(ASSETS_DIR, "kpi-cards.svg"), renderKpiSvg(data), "utf8");
  writeFileSync(join(ASSETS_DIR, "distributions.svg"), renderDistributionsSvg(data), "utf8");
  writeFileSync(join(ROOT, "README.md"), renderReadme(data), "utf8");
  writeFileSync(join(DOCS_DIR, "index.html"), renderHtml(data), "utf8");
  writeFileSync(join(DOCS_DIR, "dashboard.json"), `${JSON.stringify(data, null, 2)}\n`, "utf8");
  writeFileSync(join(DOCS_DIR, ".nojekyll"), "", "utf8");

  console.log("Rendered docs/index.html, docs/dashboard.json, assets/*.svg, README.md");
}

main();
