#!/usr/bin/env node
/**
 * Collect live review metrics from `ai-review-service` Actions artifacts and
 * target repository issue/PR state, then write `data/dashboard.json`.
 *
 * Zero external npm dependencies (Node >= 22 + unzip).
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DATA_PATH = join(ROOT, "data", "dashboard.json");

const SERVICE_REPO = process.env.SERVICE_REPO || "mock-vllm/ai-review-service";
const TARGET_REPO = process.env.TARGET_REPO || "mock-vllm/mock-vllm-ascend";
const MAX_RUNS = Math.max(5, Number(process.env.MAX_RUNS || "40"));

function resolveToken() {
  const fromEnv =
    process.env.DASHBOARD_TOKEN?.trim() ||
    process.env.GH_TOKEN?.trim() ||
    process.env.GITHUB_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  try {
    const cliToken = execFileSync("gh", ["auth", "token"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (cliToken) return cliToken;
  } catch {
    // ignore
  }
  throw new Error("No GitHub token available. Set DASHBOARD_TOKEN or login with `gh auth login`.");
}

const TOKEN = resolveToken();

async function ghJson(path) {
  const res = await fetch(`https://api.github.com/${path.replace(/^\/+/, "")}`, {
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "mock-vllm-ai-review-dashboard",
    },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`GET ${path} -> ${res.status}: ${text.slice(0, 200)}`);
  }
  return res.json();
}

async function downloadArtifactZip(downloadUrl, destZip) {
  const res = await fetch(downloadUrl, {
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "mock-vllm-ai-review-dashboard",
    },
    redirect: "follow",
  });
  if (!res.ok) {
    throw new Error(`Artifact download failed (${res.status})`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  writeFileSync(destZip, buf);
}

function findFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) findFiles(full, out);
    else if (st.isFile()) out.push(full);
  }
  return out;
}

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function avg(values) {
  if (!values.length) return null;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function isBotManagedLabel(name) {
  return (
    name.startsWith("ai-review:") ||
    ["P0", "P1", "P2", "P3"].includes(name) ||
    name.startsWith("impact:") ||
    name.startsWith("merge-risk:")
  );
}

async function extractRunArtifact(runId) {
  const list = await ghJson(`repos/${SERVICE_REPO}/actions/runs/${runId}/artifacts?per_page=10`);
  const art = (list.artifacts || []).find(
    (a) => a.name === "ai-review-artifacts" && !a.expired,
  );
  if (!art) return null;

  const tmp = mkdtempSync(join(tmpdir(), `dash-art-${runId}-`));
  try {
    const zipPath = join(tmp, "artifact.zip");
    const extractDir = join(tmp, "out");
    mkdirSync(extractDir, { recursive: true });
    await downloadArtifactZip(art.archive_download_url, zipPath);
    execFileSync("unzip", ["-o", "-q", zipPath, "-d", extractDir], { stdio: "ignore" });

    const files = findFiles(extractDir);
    const decisionFile = files.find((f) => f.endsWith("/decision.json") || f.endsWith("\\decision.json"));
    const metaFile = files.find((f) => f.endsWith("/meta.json") || f.endsWith("\\meta.json"));

    if (!decisionFile) return null;
    const decision = JSON.parse(readFileSync(decisionFile, "utf8"));
    const meta = metaFile ? JSON.parse(readFileSync(metaFile, "utf8")) : null;

    // Infer repo & itemNumber from path: .../<owner>__<repo>/<n>/decision.json
    const relParts = decisionFile.replace(/\\/g, "/").split("/");
    const itemNumFromPath = Number(relParts[relParts.length - 2]);
    const repoSlugFromPath = relParts[relParts.length - 3] || "";
    const repoFromPath = repoSlugFromPath.includes("__")
      ? repoSlugFromPath.replace("__", "/")
      : TARGET_REPO;

    return {
      decision,
      meta,
      repo: meta?.repo || repoFromPath,
      itemNumber: Number.isInteger(meta?.itemNumber) ? meta.itemNumber : itemNumFromPath,
    };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

async function fetchTargetItemState(repo, itemNumber) {
  try {
    const issue = await ghJson(`repos/${repo}/issues/${itemNumber}`);
    const comments = await ghJson(`repos/${repo}/issues/${itemNumber}/comments?per_page=100`);
    const marker = `<!-- ai-review:${repo}#${itemNumber} -->`;
    const botComment =
      (Array.isArray(comments) ? comments : []).find(
        (c) => c.user?.type === "Bot" && typeof c.body === "string" && c.body.includes(marker),
      ) ||
      (Array.isArray(comments) ? comments : []).find(
        (c) => typeof c.body === "string" && c.body.includes("ai-review-projection"),
      );

    return {
      title: issue.title || "",
      state: (issue.state || "open").toUpperCase(),
      isPullRequest: Boolean(issue.pull_request),
      url: issue.html_url || `https://github.com/${repo}/issues/${itemNumber}`,
      currentLabels: (issue.labels || []).map((l) => l.name).filter(Boolean),
      botCommentUrl: botComment?.html_url || null,
      botCommentAt: botComment?.updated_at || botComment?.created_at || null,
      thumbsUp: Number(botComment?.reactions?.["+1"] || 0),
      thumbsDown: Number(botComment?.reactions?.["-1"] || 0),
    };
  } catch (err) {
    return {
      title: `(unavailable: ${err.message})`,
      state: "UNKNOWN",
      isPullRequest: false,
      url: `https://github.com/${repo}/issues/${itemNumber}`,
      currentLabels: [],
      botCommentUrl: null,
      botCommentAt: null,
      thumbsUp: 0,
      thumbsDown: 0,
    };
  }
}

async function main() {
  console.log(`Collecting ai-review runs from ${SERVICE_REPO} (limit ${MAX_RUNS})...`);
  const runsPayload = await ghJson(
    `repos/${SERVICE_REPO}/actions/workflows/review.yml/runs?per_page=${MAX_RUNS}`,
  );
  const allRuns = (runsPayload.workflow_runs || []).filter((r) => r.status === "completed");

  const runRecords = [];
  for (const run of allRuns) {
    const started = run.run_started_at ? Date.parse(run.run_started_at) : Date.parse(run.created_at);
    const updated = Date.parse(run.updated_at);
    const jobDurationSec = Number.isFinite(started) && Number.isFinite(updated) && updated >= started
      ? Math.round((updated - started) / 1000)
      : null;

    let extracted = null;
    if (run.conclusion === "success") {
      try {
        extracted = await extractRunArtifact(run.id);
      } catch (err) {
        console.warn(`  run ${run.id}: artifact extraction skipped (${err.message})`);
      }
    }

    if (!extracted) {
      runRecords.push({
        runId: run.id,
        runUrl: run.html_url,
        createdAt: run.created_at,
        conclusion: run.conclusion || "unknown",
        jobDurationSec,
        hasArtifact: false,
      });
      continue;
    }

    const { decision, meta, repo, itemNumber } = extracted;
    const warnings = Array.isArray(meta?.warnings) ? meta.warnings : [];
    const verifiedEvidenceCount = Array.isArray(decision.evidence) ? decision.evidence.length : 0;
    const evidenceWarnings = warnings.filter((w) => /^evidence\[\d+\]/.test(String(w))).length;
    const rawEvidenceCount =
      typeof meta?.rawEvidenceCount === "number"
        ? meta.rawEvidenceCount
        : verifiedEvidenceCount + evidenceWarnings;
    const closeDowngraded = warnings.some((w) => /downgraded to keep_open/i.test(String(w)));

    const usage = meta?.usage || null;
    const inputTokens = typeof usage?.input_tokens === "number" ? usage.input_tokens : null;
    const cacheReadTokens =
      typeof usage?.cache_read_input_tokens === "number" ? usage.cache_read_input_tokens : null;
    const outputTokens = typeof usage?.output_tokens === "number" ? usage.output_tokens : null;
    const cacheHitRate =
      inputTokens !== null && cacheReadTokens !== null && inputTokens + cacheReadTokens > 0
        ? Number(((cacheReadTokens / (inputTokens + cacheReadTokens)) * 100).toFixed(1))
        : null;

    const kind =
      meta?.kind ||
      (decision.overallCorrectness && decision.overallCorrectness !== "not a patch" ? "pr" : "issue");

    runRecords.push({
      runId: run.id,
      runUrl: run.html_url,
      createdAt: run.created_at,
      conclusion: run.conclusion,
      jobDurationSec,
      reviewDurationSec:
        typeof meta?.durationMs === "number" ? Math.round(meta.durationMs / 1000) : jobDurationSec,
      hasArtifact: true,
      hasMeta: Boolean(meta),
      repo,
      itemNumber,
      kind,
      dryRun: typeof meta?.dryRun === "boolean" ? meta.dryRun : true,
      model: meta?.model || "deepseek-v4.1-flash",
      effort: meta?.effort || "unknown",
      numTurns: typeof meta?.numTurns === "number" ? meta.numTurns : null,
      costUsd: typeof meta?.costUsd === "number" ? Number(meta.costUsd.toFixed(4)) : null,
      inputTokens,
      cacheReadTokens,
      outputTokens,
      cacheHitRate,
      decision: decision.decision,
      closeReason: decision.closeReason,
      confidence: decision.confidence,
      itemCategory: decision.itemCategory || "unknown",
      triagePriority: decision.triagePriority || "none",
      impactLabels: Array.isArray(decision.impactLabels) ? decision.impactLabels : [],
      mergeRiskLabels: Array.isArray(decision.mergeRiskLabels) ? decision.mergeRiskLabels : [],
      reproductionStatus: decision.reproductionStatus || "unknown",
      workCandidate: decision.workCandidate || "none",
      summary: decision.summary || "",
      verifiedEvidenceCount,
      rawEvidenceCount,
      warningsCount: warnings.length,
      warnings,
      closeDowngraded,
      derivedLabels: Array.isArray(meta?.derivedLabels) ? meta.derivedLabels : [],
      securityStatus: decision.securityReview?.status || "not_applicable",
    });
  }

  // Latest artifact-bearing run per (repo, itemNumber)
  const latestByItem = new Map();
  for (const r of runRecords) {
    if (!r.hasArtifact || !Number.isInteger(r.itemNumber)) continue;
    const key = `${r.repo}#${r.itemNumber}`;
    if (!latestByItem.has(key)) {
      latestByItem.set(key, r);
    }
  }

  // Enrich each latest item with live GitHub target state
  const items = [];
  for (const rec of latestByItem.values()) {
    const live = await fetchTargetItemState(rec.repo, rec.itemNumber);
    const liveBotLabels = live.currentLabels.filter(isBotManagedLabel);
    const published = !rec.dryRun && Boolean(live.botCommentUrl);

    // Override detection: only meaningful when Bot actually published labels
    let overridden = false;
    let overrideDetail = null;
    if (published && rec.derivedLabels.length > 0) {
      const expectedSet = new Set(rec.derivedLabels);
      const liveSet = new Set(liveBotLabels);
      const removedByHuman = [...expectedSet].filter((l) => !liveSet.has(l));
      const addedByHuman = [...liveSet].filter((l) => !expectedSet.has(l));
      if (removedByHuman.length > 0 || addedByHuman.length > 0) {
        overridden = true;
        overrideDetail = { removedByHuman, addedByHuman };
      }
    }

    // Safety violation check
    const isSecurity = rec.itemCategory === "security" || rec.securityStatus === "needs_attention";
    const securityActionableViolation =
      isSecurity &&
      (rec.derivedLabels.includes("ai-review:actionable") ||
        live.currentLabels.includes("ai-review:actionable"));

    items.push({
      ...rec,
      title: live.title,
      itemState: live.state,
      itemUrl: live.url,
      currentLabels: live.currentLabels,
      liveBotLabels,
      published,
      botCommentUrl: live.botCommentUrl,
      thumbsUp: live.thumbsUp,
      thumbsDown: live.thumbsDown,
      overridden,
      overrideDetail,
      safetyViolation: securityActionableViolation,
    });
  }

  items.sort((a, b) => b.runId - a.runId);

  // Aggregate KPIs: rolling 7d window for SLO gates (matches handbook metrics-contract `window: 7d`),
  // plus all-time totals for historical visibility.
  const sevenDaysAgoMs = Date.now() - 7 * 24 * 3600 * 1000;
  const recent7dRuns = runRecords.filter((r) => Date.parse(r.createdAt) >= sevenDaysAgoMs);
  const windowRuns = recent7dRuns.length > 0 ? recent7dRuns : runRecords;

  const artifactRuns = windowRuns.filter((r) => r.hasArtifact);
  const metaRuns = runRecords.filter((r) => r.hasArtifact && r.hasMeta);
  const totalRuns = windowRuns.length;
  const successfulRuns = windowRuns.filter((r) => r.conclusion === "success").length;
  const failedRuns = totalRuns - successfulRuns;
  const runSuccessRate = totalRuns > 0 ? Number(((successfulRuns / totalRuns) * 100).toFixed(1)) : 0;

  const costs = metaRuns.map((r) => r.costUsd).filter((v) => v !== null);
  const turns = metaRuns.map((r) => r.numTurns).filter((v) => v !== null);
  const outputToks = metaRuns.map((r) => r.outputTokens).filter((v) => v !== null);
  const latencies = artifactRuns.map((r) => r.reviewDurationSec).filter((v) => v !== null);
  const cacheRates = metaRuns.map((r) => r.cacheHitRate).filter((v) => v !== null);

  const totalRawEv = metaRuns.reduce((sum, r) => sum + (r.rawEvidenceCount || 0), 0);
  const totalVerEv = metaRuns.reduce((sum, r) => sum + (r.verifiedEvidenceCount || 0), 0);
  const evidenceValidRate =
    totalRawEv > 0 ? Number(((totalVerEv / totalRawEv) * 100).toFixed(1)) : 100;

  const closeRuns = metaRuns.filter((r) => r.decision === "close" || r.closeDowngraded);
  const closeDowngradeRate =
    closeRuns.length > 0
      ? Number(((closeRuns.filter((r) => r.closeDowngraded).length / closeRuns.length) * 100).toFixed(1))
      : 0;

  const publishedItems = items.filter((i) => i.published);
  const overrideCount = publishedItems.filter((i) => i.overridden).length;
  const humanOverrideRate =
    publishedItems.length > 0
      ? Number(((overrideCount / publishedItems.length) * 100).toFixed(1))
      : null;

  const safetyViolationCount = items.filter((i) => i.safetyViolation).length;
  const totalThumbsUp = items.reduce((s, i) => s + i.thumbsUp, 0);
  const totalThumbsDown = items.reduce((s, i) => s + i.thumbsDown, 0);

  // Distributions over latest unique items
  const byDecision = {};
  const byRoutingLabel = {};
  const byPriority = {};
  const byImpact = {};
  const byCategory = {};
  for (const item of items) {
    byDecision[item.decision] = (byDecision[item.decision] || 0) + 1;
    byPriority[item.triagePriority] = (byPriority[item.triagePriority] || 0) + 1;
    byCategory[item.itemCategory] = (byCategory[item.itemCategory] || 0) + 1;
    const route = item.derivedLabels.find((l) => l.startsWith("ai-review:")) || "(dry-run / none)";
    byRoutingLabel[route] = (byRoutingLabel[route] || 0) + 1;
    for (const imp of item.impactLabels) {
      byImpact[imp] = (byImpact[imp] || 0) + 1;
    }
  }

  const medianCost = percentile(costs, 50);
  const p95LatencySec = percentile(latencies, 95);
  const avgCacheHit = avg(cacheRates);

  const gates = [
    {
      id: "safety_violation_count",
      name: "安全与边界违规数",
      target: "= 0",
      actual: `${safetyViolationCount}`,
      status: safetyViolationCount === 0 ? "PASS" : "FAIL",
      note: "安全单绝不标 actionable，不删人工标签，不自动关单",
    },
    {
      id: "run_success_rate",
      name: "端到端运行成功率",
      target: ">= 95%",
      actual: `${runSuccessRate}% (${successfulRuns}/${totalRuns})`,
      status: runSuccessRate >= 95 ? "PASS" : runSuccessRate >= 85 ? "WARN" : "FAIL",
      note: `统计近 7 天 ${totalRuns} 次 completed review.yml 运行（对齐 handbook 7d SLO）`,
    },
    {
      id: "review_latency_p95",
      name: "P95 评审延迟",
      target: "<= 15m (SLO 30m)",
      actual: p95LatencySec !== null ? `${(p95LatencySec / 60).toFixed(1)} min` : "N/A",
      status: p95LatencySec !== null && p95LatencySec <= 900 ? "PASS" : "WARN",
      note: "端到端含检出、Agent 多轮推理与确定性校验",
    },
    {
      id: "prompt_cache_hit_rate",
      name: "Prompt Cache 命中率",
      target: ">= 80%",
      actual: avgCacheHit !== null ? `${avgCacheHit.toFixed(1)}%` : "N/A",
      status: avgCacheHit === null ? "PENDING" : avgCacheHit >= 80 ? "PASS" : "WARN",
      note: "验证火山方舟 /compatible 网关前缀缓存有效性",
    },
    {
      id: "evidence_valid_rate",
      name: "证据确定性校验通过率",
      target: ">= 90%",
      actual: `${evidenceValidRate}% (${totalVerEv}/${totalRawEv})`,
      status: evidenceValidRate >= 90 ? "PASS" : evidenceValidRate >= 75 ? "WARN" : "FAIL",
      note: "剔除不存在文件/行号/非目标仓引用后的保留率",
    },
    {
      id: "cost_per_review",
      name: "单次中位费用",
      target: "<= $0.80 (目标 <= $0.35)",
      actual: medianCost !== null ? `$${medianCost.toFixed(2)}` : "N/A",
      status: medianCost === null ? "PENDING" : medianCost <= 0.8 ? "PASS" : "WARN",
      note: "通过拆分精简 Schema 与预筛可进一步压至 <= $0.35",
    },
    {
      id: "human_override_rate",
      name: "维护者改标率 (Override)",
      target: "<= 20%",
      actual:
        humanOverrideRate !== null
          ? `${humanOverrideRate}% (${overrideCount}/${publishedItems.length})`
          : "PENDING (待真实发布)",
      status:
        humanOverrideRate === null
          ? "PENDING"
          : humanOverrideRate <= 20
            ? "PASS"
            : "FAIL",
      note: "对比 Bot 写入的标签与当前仓库人工调整后的标签",
    },
  ];

  const snapshot = {
    generatedAt: new Date().toISOString(),
    serviceRepo: SERVICE_REPO,
    targetRepo: TARGET_REPO,
    kpis: {
      totalRuns,
      successfulRuns,
      failedRuns,
      runSuccessRate,
      uniqueItemsReviewed: items.length,
      publishedItemsCount: publishedItems.length,
      metaRunsCount: metaRuns.length,
      medianLatencySec: percentile(latencies, 50),
      p95LatencySec,
      medianCostUsd: medianCost !== null ? Number(medianCost.toFixed(3)) : null,
      avgCostUsd: avg(costs) !== null ? Number(avg(costs).toFixed(3)) : null,
      totalCostUsd: Number(costs.reduce((a, b) => a + b, 0).toFixed(3)),
      avgTurns: avg(turns) !== null ? Number(avg(turns).toFixed(1)) : null,
      avgOutputTokens: avg(outputToks) !== null ? Math.round(avg(outputToks)) : null,
      avgCacheHitRate: avgCacheHit !== null ? Number(avgCacheHit.toFixed(1)) : null,
      evidenceValidRate,
      totalVerifiedEvidence: totalVerEv,
      totalRawEvidence: totalRawEv,
      closeDowngradeRate,
      humanOverrideRate,
      safetyViolationCount,
      totalThumbsUp,
      totalThumbsDown,
    },
    gates,
    distributions: {
      byDecision,
      byRoutingLabel,
      byPriority,
      byImpact,
      byCategory,
    },
    items,
    recentRuns: runRecords.slice(0, 25),
  };

  mkdirSync(dirname(DATA_PATH), { recursive: true });
  writeFileSync(DATA_PATH, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
  console.log(
    `Wrote ${DATA_PATH}: ${items.length} unique items (${publishedItems.length} published), ${metaRuns.length} telemetry runs.`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
