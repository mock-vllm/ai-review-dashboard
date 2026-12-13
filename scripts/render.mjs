#!/usr/bin/env node
/**
 * Render `data/dashboard.json` into:
 *  - `assets/kpi-cards.svg`      (GitHub-native vector KPI cards)
 *  - `assets/distributions.svg`  (GitHub-native 2-panel SVG charts)
 *  - `README.md`                 (Live GitHub Dashboard homepage)
 *  - `docs/index.html`           (Standalone interactive HTML dashboard)
 *
 * Zero external dependencies.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DATA_PATH = join(ROOT, "data", "dashboard.json");
const ASSETS_DIR = join(ROOT, "assets");
const DOCS_DIR = join(ROOT, "docs");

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
      label: "运行成功率",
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

  // Left panel: Impact + Routing label counts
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

  // Right panel: Latest telemetry items cost & turns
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
    `> **自动定时刷新**（GitHub Actions 每 4 小时采集一次 + 支持手动触发） · 最近更新：**${formatCst(data.generatedAt)}**  `,
    `> 服务仓：[\`${data.serviceRepo}\`](https://github.com/${data.serviceRepo}) · 目标仓：[\`${data.targetRepo}\`](https://github.com/${data.targetRepo}) · 覆盖 **${k.uniqueItemsReviewed}** 条去重评审项（其中 **${k.publishedItemsCount}** 条已真实投影评论+打标）`,
    "",
    "![KPI Overview](assets/kpi-cards.svg)",
    "",
    "![Distributions](assets/distributions.svg)",
    "",
    "## 一、投影放行门禁（Go / No-Go Gate）",
    "",
    "| 门禁指标 | 放行目标 | 当前实测 | 状态 | 说明 |",
    "| --- | --- | --- | --- | --- |",
    ...data.gates.map(
      (g) => `| **${g.name}** | \`${g.target}\` | **${g.actual}** | ${gateBadge(g.status)} | ${g.note} |`,
    ),
    "",
    "## 二、逐条评审与抽检明细（最新运行）",
    "",
    "| 对象 | 结论 / 路由 | 已打标签 | 证据(通过/原始) | 轮次 / 耗时 | 费用 / Cache | 人工改标 / 反馈 | 链接 |",
    "| --- | --- | --- | :---: | :---: | :---: | :---: | --- |",
  ];

  for (const item of data.items) {
    const refLabel = `${item.kind === "pr" ? "PR" : "Issue"} #${item.itemNumber}`;
    const shortTitle = escMd(item.title.length > 42 ? `${item.title.slice(0, 41)}…` : item.title);
    const verdict =
      item.decision === "close"
        ? `\`close\` (\`${item.closeReason}\`)`
        : `\`keep_open\` (\`${item.workCandidate}\`)`;
    const shownLabels =
      item.liveBotLabels.length > 0
        ? item.liveBotLabels
        : item.derivedLabels.length > 0
          ? item.derivedLabels
          : item.impactLabels;
    const labelsStr = shownLabels.length > 0 ? shownLabels.map((l) => `\`${l}\``).join(" ") : "—";
    const evStr = `${item.verifiedEvidenceCount}/${item.rawEvidenceCount}${item.warningsCount > 0 ? ` (⚠${item.warningsCount})` : ""}`;
    const latStr = item.reviewDurationSec !== null ? `${(item.reviewDurationSec / 60).toFixed(1)}m` : "—";
    const turnsLat = `${item.numTurns ?? "—"}t / ${latStr}`;
    const costCache =
      item.costUsd !== null
        ? `$${item.costUsd.toFixed(2)} / ${item.cacheHitRate !== null ? `${item.cacheHitRate}%` : "—"}`
        : "—";
    const overrideStr = !item.published
      ? "Dry-run"
      : item.overridden
        ? "⚠️ 已改标"
        : `✅ 一致 (👍${item.thumbsUp} 👎${item.thumbsDown})`;
    const links = [
      `[Run](${item.runUrl})`,
      ...(item.botCommentUrl ? [`[评论](${item.botCommentUrl})`] : []),
    ].join(" · ");

    lines.push(
      `| [${refLabel}](${item.itemUrl})<br><sub>${shortTitle}</sub> | ${verdict} | ${labelsStr} | ${evStr} | ${turnsLat} | ${costCache} | ${overrideStr} | ${links} |`,
    );
  }

  lines.push(
    "",
    "## 三、指标口径与数据资产",
    "",
    "- 机器可读全量快照：[`data/dashboard.json`](data/dashboard.json)",
    "- 交互式前端单页（本地打开或公开仓开启 Pages 可直接访问）：[`docs/index.html`](docs/index.html)",
    "- 标签体系说明：[`ai-review-handbook/docs/08-workflow-labels.md`](https://github.com/mock-vllm/ai-review-handbook/blob/main/docs/08-workflow-labels.md)",
    "",
    "## 四、开启定时自动刷新（一次性配置）",
    "",
    "工作流 [`.github/workflows/refresh-dashboard.yml`](.github/workflows/refresh-dashboard.yml) 已配置每 4 小时自动运行，只需在本仓库配置 1 个只读 Secret：",
    "",
    "```bash",
    "# 创建仅含只读权限的 Fine-grained PAT：",
    "# - mock-vllm/ai-review-service: Actions (Read-only)",
    "# - mock-vllm/mock-vllm-ascend: Issues & Pull requests (Read-only)",
    "gh secret set DASHBOARD_TOKEN --repo mock-vllm/ai-review-dashboard",
    "```",
    "",
    "本地也可随时手动刷新：",
    "",
    "```bash",
    "npm run refresh",
    "```",
    "",
  );

  return lines.join("\n");
}

function renderHtml(data) {
  const safeJson = JSON.stringify(data).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>AI Review 服务效果看板 · mock-vllm</title>
  <style>
    :root { --bg:#0d1117; --card:#161b22; --border:#30363d; --text:#f0f6fc; --muted:#8b949e; --green:#22c55e; --yellow:#f59e0b; --red:#ef4444; --blue:#38bdf8; --purple:#a78bfa; }
    * { box-sizing:border-box; }
    body { margin:0; background:var(--bg); color:var(--text); font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif; line-height:1.5; }
    .wrap { max-width:1280px; margin:0 auto; padding:28px 20px 60px; }
    header { display:flex; justify-content:space-between; align-items:flex-end; flex-wrap:wrap; gap:12px; margin-bottom:24px; border-bottom:1px solid var(--border); padding-bottom:16px; }
    h1 { margin:0; font-size:24px; }
    .meta { color:var(--muted); font-size:13px; }
    .kpis { display:grid; grid-template-columns:repeat(auto-fit,minmax(180px,1fr)); gap:12px; margin-bottom:24px; }
    .kpi { background:var(--card); border:1px solid var(--border); border-radius:12px; padding:16px; border-top:3px solid var(--blue); }
    .kpi .lbl { color:var(--muted); font-size:12px; font-weight:600; }
    .kpi .val { font-size:28px; font-weight:700; margin:6px 0 4px; }
    .kpi .sub { color:var(--muted); font-size:12px; }
    section { background:var(--card); border:1px solid var(--border); border-radius:12px; padding:18px; margin-bottom:20px; }
    h2 { margin:0 0 14px; font-size:16px; }
    table { width:100%; border-collapse:collapse; font-size:13px; }
    th, td { text-align:left; padding:10px 8px; border-bottom:1px solid var(--border); vertical-align:top; }
    th { color:var(--muted); font-weight:600; font-size:12px; }
    .pill { display:inline-block; padding:2px 8px; border-radius:999px; font-size:11px; font-weight:600; margin:1px 3px 1px 0; background:#21262d; border:1px solid var(--border); }
    .PASS { color:var(--green); } .WARN { color:var(--yellow); } .FAIL { color:var(--red); } .PENDING { color:var(--muted); }
    a { color:var(--blue); text-decoration:none; } a:hover { text-decoration:underline; }
    .filters { display:flex; gap:10px; margin-bottom:12px; flex-wrap:wrap; }
    input, select { background:#0d1117; color:var(--text); border:1px solid var(--border); border-radius:8px; padding:6px 10px; font-size:13px; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>AI Review 服务效果实时看板</h1>
        <div class="meta" id="subtitle"></div>
      </div>
      <div class="meta" id="updated"></div>
    </header>
    <div class="kpis" id="kpis"></div>
    <section>
      <h2>投影放行门禁（Go / No-Go Gate）</h2>
      <table><thead><tr><th>指标</th><th>放行门槛</th><th>当前值</th><th>状态</th><th>说明</th></tr></thead><tbody id="gates"></tbody></table>
    </section>
    <section>
      <h2>逐条评审抽检明细</h2>
      <div class="filters">
        <input id="q" placeholder="搜索编号 / 标题 / 标签..." />
        <select id="kindFilter"><option value="">全部类型</option><option value="issue">Issue</option><option value="pr">PR</option></select>
        <select id="pubFilter"><option value="">全部模式</option><option value="published">已投影发布</option><option value="dryrun">仅 Dry-run</option></select>
      </div>
      <table><thead><tr><th>对象</th><th>结论</th><th>标签</th><th>证据</th><th>轮次 / 耗时</th><th>费用 / Cache</th><th>状态</th><th>链接</th></tr></thead><tbody id="items"></tbody></table>
    </section>
  </div>
  <script>
    const DATA = ${safeJson};
    const k = DATA.kpis;
    document.getElementById("subtitle").textContent = DATA.serviceRepo + " → " + DATA.targetRepo + " · " + k.uniqueItemsReviewed + " 条评审项 (" + k.publishedItemsCount + " 条已投影)";
    document.getElementById("updated").textContent = "最近刷新: " + new Date(DATA.generatedAt).toLocaleString("zh-CN");
    const cards = [
      ["运行成功率", k.runSuccessRate + "%", k.successfulRuns + "/" + k.totalRuns + " runs", "#22c55e"],
      ["安全违规数", String(k.safetyViolationCount), "零越界 · 零误关", k.safetyViolationCount === 0 ? "#22c55e" : "#ef4444"],
      ["证据通过率", k.evidenceValidRate + "%", k.totalVerifiedEvidence + "/" + k.totalRawEvidence + " verified", "#38bdf8"],
      ["中位 / P95 耗时", k.medianLatencySec ? (k.medianLatencySec/60).toFixed(1) + "m" : "N/A", k.p95LatencySec ? "P95 " + (k.p95LatencySec/60).toFixed(1) + "m" : "", "#a78bfa"],
      ["单次中位费用", k.medianCostUsd !== null ? "$" + k.medianCostUsd.toFixed(2) : "N/A", k.avgTurns !== null ? "均 " + k.avgTurns + " turns" : "", "#34d399"],
      ["Cache 命中率", k.avgCacheHitRate !== null ? k.avgCacheHitRate + "%" : "N/A", k.avgOutputTokens ? "均输出 " + (k.avgOutputTokens/1000).toFixed(1) + "k tok" : "", "#60a5fa"],
    ];
    document.getElementById("kpis").innerHTML = cards.map(([l,v,s,c]) =>
      '<div class="kpi" style="border-top-color:'+c+'"><div class="lbl">'+l+'</div><div class="val">'+v+'</div><div class="sub">'+s+'</div></div>'
    ).join("");
    document.getElementById("gates").innerHTML = DATA.gates.map(g =>
      '<tr><td><b>'+g.name+'</b></td><td><code>'+g.target+'</code></td><td><b>'+g.actual+'</b></td><td class="'+g.status+'"><b>'+g.status+'</b></td><td>'+g.note+'</td></tr>'
    ).join("");
    function renderTable() {
      const q = document.getElementById("q").value.trim().toLowerCase();
      const kf = document.getElementById("kindFilter").value;
      const pf = document.getElementById("pubFilter").value;
      const rows = DATA.items.filter(it => {
        if (kf && it.kind !== kf) return false;
        if (pf === "published" && !it.published) return false;
        if (pf === "dryrun" && it.published) return false;
        if (q) {
          const hay = (it.itemNumber + " " + it.title + " " + (it.liveBotLabels||[]).join(" ") + " " + (it.derivedLabels||[]).join(" ")).toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
      document.getElementById("items").innerHTML = rows.map(it => {
        const lbls = (it.liveBotLabels && it.liveBotLabels.length ? it.liveBotLabels : it.derivedLabels || []).map(l => '<span class="pill">'+l+'</span>').join("");
        const cost = it.costUsd !== null ? "$" + it.costUsd.toFixed(2) + " / " + (it.cacheHitRate !== null ? it.cacheHitRate + "%" : "—") : "—";
        const lat = it.reviewDurationSec !== null ? (it.reviewDurationSec/60).toFixed(1) + "m" : "—";
        const st = !it.published ? "Dry-run" : (it.overridden ? "⚠️ 已改标" : "✅ 一致");
        const links = '<a href="'+it.runUrl+'" target="_blank">Run</a>' + (it.botCommentUrl ? ' · <a href="'+it.botCommentUrl+'" target="_blank">评论</a>' : "");
        return '<tr><td><a href="'+it.itemUrl+'" target="_blank"><b>'+(it.kind==="pr"?"PR":"#")+it.itemNumber+'</b></a><div class="meta">'+it.title+'</div></td>'
          + '<td><code>'+it.decision+'</code><div class="meta">'+(it.decision==="close"?it.closeReason:it.workCandidate)+'</div></td>'
          + '<td>'+(lbls||"—")+'</td>'
          + '<td>'+it.verifiedEvidenceCount+'/'+it.rawEvidenceCount+(it.warningsCount?' (⚠'+it.warningsCount+')':'')+'</td>'
          + '<td>'+(it.numTurns??"—")+'t / '+lat+'</td>'
          + '<td>'+cost+'</td>'
          + '<td>'+st+'</td>'
          + '<td>'+links+'</td></tr>';
      }).join("");
    }
    ["q","kindFilter","pubFilter"].forEach(id => document.getElementById(id).addEventListener("input", renderTable));
    renderTable();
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

  console.log("Rendered assets/kpi-cards.svg, assets/distributions.svg, README.md, docs/index.html");
}

main();
