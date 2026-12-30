#!/usr/bin/env node
/**
 * Collect live review metrics from `ai-review-service` Actions artifacts,
 * workflow job steps, target repository backlog/outcomes, and the 722-issue
 * `vllm-ascend` community baseline, then write `data/dashboard.json`.
 *
 * Zero external npm dependencies (Node >= 22 + unzip).
 */

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DATA_PATH = join(ROOT, "data", "dashboard.json");
const BASELINE_PATH = join(ROOT, "data", "community-baseline.json");
const GOLDEN_DATASET_PATH = join(ROOT, "data", "golden-dataset.json");

const SERVICE_REPO = process.env.SERVICE_REPO || "mock-vllm/ai-review-service";
const TARGET_REPO = process.env.TARGET_REPO || "mock-vllm/mock-vllm-ascend";
const MAX_RUNS = Math.max(5, Number(process.env.MAX_RUNS || "120"));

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
      "User-Agent": "mock-vllm-ai-review-dashboard-v2",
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
      "User-Agent": "mock-vllm-ai-review-dashboard-v2",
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
  const valid = values.filter((v) => typeof v === "number" && Number.isFinite(v));
  if (!valid.length) return null;
  const sorted = [...valid].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function avg(values) {
  const valid = values.filter((v) => typeof v === "number" && Number.isFinite(v));
  if (!valid.length) return null;
  return valid.reduce((a, b) => a + b, 0) / valid.length;
}

function round(val, digits = 1) {
  if (val === null || val === undefined || !Number.isFinite(val)) return null;
  return Number(val.toFixed(digits));
}

function isBotManagedLabel(name) {
  return (
    name.startsWith("ai-review:") ||
    ["P0", "P1", "P2", "P3"].includes(name) ||
    name.startsWith("area:") ||
    name.startsWith("impact:") ||
    name.startsWith("merge-risk:") ||
    name.startsWith("maturity:")
  );
}

function labelDimension(name) {
  if (name.startsWith("ai-review:")) return "分诊路由 (Routing)";
  if (["P0", "P1", "P2", "P3"].includes(name)) return "优先级 (Priority)";
  if (name.startsWith("area:")) return "责任田 (Area)";
  if (name.startsWith("impact:")) return "影响面 (Impact)";
  if (name.startsWith("merge-risk:")) return "合入风险 (Merge Risk)";
  if (name.startsWith("maturity:")) return "成熟度 (Maturity)";
  return "其他";
}

function classifyWarning(warningText) {
  const text = String(warningText || "");
  if (/is not an allowed read-only command/i.test(text) || /metacharacter/i.test(text)) {
    return {
      code: "disallowed_command",
      label: "证据命令未过只读白名单",
      isEvidenceStrip: /^evidence\[\d+\]/i.test(text),
      guidance:
        "模型产出了含管道或非白名单工具的取证命令（如 nl -ba | sed、cat -n、grep -rni）。建议在 Prompt 中显式限定仅用 rg / sed -n / git show，或在校验器安全放宽纯只读展示命令。",
    };
  }
  if (/is not the target repo/i.test(text)) {
    return {
      code: "cross_repo_evidence",
      label: "跨仓引用被拦截 (非目标仓)",
      isEvidenceStrip: /^evidence\[\d+\]/i.test(text),
      guidance:
        "工单正文引用了上游仓 vllm-project/vllm-ascend，模型照搬该 repo 字段导致与镜像目标仓不一致。建议正式接入主仓后自动消除，或在校验器支持 upstream alias 映射。",
    };
  }
  if (/does not exist|missing file|no such file|unsafe file/i.test(text)) {
    return {
      code: "missing_or_unsafe_file",
      label: "引用文件路径不存在",
      isEvidenceStrip: /^evidence\[\d+\]/i.test(text),
      guidance:
        "模型虚构了源码路径或引用了旧分支已删除文件。需检查检出 commit 是否最新，并在 Prompt 中强化先 ls/rg 验证路径再写入 evidence。",
    };
  }
  if (/outside the file|line .* out of range|invalid line/i.test(text)) {
    return {
      code: "line_out_of_range",
      label: "引用代码行号越界",
      isEvidenceStrip: /^evidence\[\d+\]/i.test(text),
      guidance:
        "模型估算了代码行号而非读取真实行号。需在取证阶段强制使用带行号读取命令。",
    };
  }
  if (/sha .* not in|malformed sha|fixedSha/i.test(text)) {
    return {
      code: "invalid_commit_sha",
      label: "Commit SHA 校验失败",
      isEvidenceStrip: /^evidence\[\d+\]/i.test(text),
      guidance:
        "浅克隆深度不足或模型拼写了不完整 SHA。检查 checkout fetch-depth 或要求 git rev-parse 完整 40 位 SHA。",
    };
  }
  if (/downgraded to keep_open/i.test(text)) {
    return {
      code: "close_downgraded",
      label: "Close 决策因证据不足被强制降级",
      isEvidenceStrip: false,
      guidance:
        "确定性护栏成功拦截了一次无充分核验证据的关单建议。复盘该单属于真幻觉还是证据命令被误剥离导致的连带降级。",
    };
  }
  if (/checks\/statuses read permissions/i.test(text)) {
    return {
      code: "missing_checks_permission",
      label: "GitHub App 缺少 checks:read 权限",
      isEvidenceStrip: false,
      guidance:
        "安装 GitHub App 时开启 Checks / Commit statuses 只读权限即可获取 PR CI 状态。",
    };
  }
  if (/reviewFindings|securityReview|likelyOwners/i.test(text)) {
    return {
      code: "secondary_finding_stripped",
      label: "次级发现/责任人历史校验剔除",
      isEvidenceStrip: false,
      guidance:
        "PR 代码行级 Finding 或 likelyOwners 的 git blame 历史未对上当前检出版本。",
    };
  }
  return {
    code: "other_warning",
    label: "其他上下文/校验告警",
    isEvidenceStrip: /^evidence\[\d+\]/i.test(text),
    guidance: "查看详情抽屉中的原始 warning 文本排查。",
  };
}

function classifyFailedJob(conclusion, steps = [], jobDurationSec = null) {
  if (conclusion === "cancelled") {
    return {
      code: "cancelled",
      label: "人工或并发取消 (Cancelled)",
      failedStep: "workflow",
    };
  }
  const failedStepObj = steps.find(
    (s) => s.conclusion === "failure" || s.conclusion === "timed_out",
  );
  const stepName = failedStepObj?.name || "unknown";
  if (
    /timeout/i.test(conclusion) ||
    failedStepObj?.conclusion === "timed_out" ||
    (typeof jobDurationSec === "number" && jobDurationSec >= 1450)
  ) {
    return {
      code: "timeout",
      label: "高并发长尾探索触及 25m 软超时",
      failedStep: stepName,
    };
  }
  if (/probe|sandbox|bwrap/i.test(stepName)) {
    return {
      code: "sandbox_probe_error",
      label: "沙箱隔离自检失败 (Sandbox Probe)",
      failedStep: stepName,
    };
  }
  if (/build|install|npm|setup|checkout/i.test(stepName)) {
    return {
      code: "build_or_setup_error",
      label: "构建或环境初始化失败",
      failedStep: stepName,
    };
  }
  if (/review/i.test(stepName)) {
    return {
      code: "review_runtime_error",
      label: "评审执行异常 (LLM网关/鉴权/Schema解析)",
      failedStep: stepName,
    };
  }
  return {
    code: "other_failure",
    label: "其他工作流异常",
    failedStep: stepName,
  };
}

async function fetchRunJobBreakdown(runId) {
  try {
    const payload = await ghJson(`repos/${SERVICE_REPO}/actions/runs/${runId}/jobs?per_page=5`);
    const job = (payload.jobs || [])[0];
    if (!job) return null;
    const steps = Array.isArray(job.steps) ? job.steps : [];
    let setupSec = 0;
    let reviewStepSec = 0;
    let artifactUploadSec = 0;

    for (const s of steps) {
      if (!s.started_at || !s.completed_at) continue;
      const dur = Math.max(0, Math.round((Date.parse(s.completed_at) - Date.parse(s.started_at)) / 1000));
      const n = String(s.name || "");
      if (/run .*review|execute review|ai review/i.test(n) || /review/i.test(n) && !/upload/i.test(n)) {
        reviewStepSec += dur;
      } else if (/upload|artifact/i.test(n)) {
        artifactUploadSec += dur;
      } else {
        setupSec += dur;
      }
    }
    return {
      jobConclusion: job.conclusion,
      steps,
      setupSec,
      reviewStepSec,
      artifactUploadSec,
    };
  } catch {
    return null;
  }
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
    const decisionFiles = files
      .filter((f) => f.endsWith("/decision.json") || f.endsWith("\\decision.json"))
      .sort();

    if (decisionFiles.length === 0) return [];
    const results = [];
    for (const decisionFile of decisionFiles) {
      const dir = dirname(decisionFile);
      const metaFile = join(dir, "meta.json");
      const decision = JSON.parse(readFileSync(decisionFile, "utf8"));
      const meta = existsSync(metaFile) ? JSON.parse(readFileSync(metaFile, "utf8")) : null;

      const relParts = decisionFile.replace(/\\/g, "/").split("/");
      const itemNumFromPath = Number(relParts[relParts.length - 2]);
      const repoSlugFromPath = relParts[relParts.length - 3] || "";
      const repoFromPath = repoSlugFromPath.includes("__")
        ? repoSlugFromPath.replace("__", "/")
        : TARGET_REPO;

      results.push({
        decision,
        meta,
        repo: meta?.repo || repoFromPath,
        itemNumber: Number.isInteger(meta?.itemNumber) ? meta.itemNumber : itemNumFromPath,
      });
    }
    return results;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

async function fetchTargetOpenBacklog(repo) {
  const openItems = [];
  for (let page = 1; page <= 8; page += 1) {
    try {
      const batch = await ghJson(
        `repos/${repo}/issues?state=open&sort=created&direction=desc&per_page=100&page=${page}`,
      );
      if (!Array.isArray(batch) || batch.length === 0) break;
      openItems.push(...batch);
      if (batch.length < 100) break;
    } catch (err) {
      console.warn(`  backlog fetch page ${page} failed: ${err.message}`);
      break;
    }
  }
  return openItems;
}

const MAINTAINER_ASSOCIATIONS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const FEEDBACK_CATEGORIES = new Set(["decision", "label", "rule", "evidence", "missing", "general"]);
const VALID_PRIORITY_LABELS = new Set(["P0", "P1", "P2", "P3"]);

function parseSieveFeedbackComment(comment) {
  if (!comment || typeof comment.body !== "string") return null;
  if (comment.user?.type === "Bot") return null;
  const assoc = String(comment.author_association || "").toUpperCase();
  if (!MAINTAINER_ASSOCIATIONS.has(assoc)) return null;

  const lines = comment.body.replace(/\r\n/g, "\n").split("\n");
  let cmdIdx = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].trim()) {
      cmdIdx = i;
      break;
    }
  }
  if (cmdIdx < 0) return null;

  // 1. Check label-override commands (`/sieve area <slug>`, `/sieve priority|prio|p <P0-P3>`)
  const overrideRe = /^\/(?:sieve|infra-sieve)\s+(area|priority|prio|p)(?:\s+(.*))?$/i;
  if (overrideRe.test(lines[cmdIdx].trim())) {
    const targetsByField = new Map();
    const inlineReasons = [];
    let skipBadcase = false;
    let cursor = cmdIdx;
    while (cursor < lines.length) {
      const t = lines[cursor].trim();
      if (!t) {
        cursor += 1;
        continue;
      }
      const om = overrideRe.exec(t);
      if (!om) break;
      const rawField = om[1].toLowerCase();
      const initField = rawField === "area" ? "area" : "priority";
      const tokens = (om[2] || "").trim().split(/\s+/).filter(Boolean);
      let idx = 0;
      const applyVal = (field, rawVal) => {
        if (!rawVal) return;
        if (field === "area") {
          const norm = rawVal.toLowerCase().startsWith("area:")
            ? rawVal.toLowerCase()
            : `area:${rawVal.toLowerCase()}`;
          targetsByField.set("area", norm);
        } else {
          const norm = rawVal.toUpperCase();
          if (VALID_PRIORITY_LABELS.has(norm)) targetsByField.set("priority", norm);
        }
      };
      if (idx < tokens.length && !tokens[idx].startsWith("--")) {
        applyVal(initField, tokens[idx]);
        idx += 1;
      }
      while (idx < tokens.length) {
        const tok = tokens[idx];
        if (tok.toLowerCase() === "--no-badcase") {
          skipBadcase = true;
          idx += 1;
          continue;
        }
        const nf = tok.toLowerCase() === "area" ? "area" : /^(priority|prio|p)$/i.test(tok) ? "priority" : null;
        if (nf && idx + 1 < tokens.length && !tokens[idx + 1].startsWith("--")) {
          applyVal(nf, tokens[idx + 1]);
          idx += 2;
          continue;
        }
        break;
      }
      const rest = [];
      for (; idx < tokens.length; idx += 1) {
        if (tokens[idx].toLowerCase() === "--no-badcase") {
          skipBadcase = true;
          continue;
        }
        rest.push(tokens[idx]);
      }
      if (rest.length) inlineReasons.push(rest.join(" "));
      cursor += 1;
    }
    const trailing = lines.slice(cursor).join("\n").trim();
    if (/(?:^|\s)--no-badcase(?=\s|$)/i.test(trailing)) skipBadcase = true;
    const overrideTargets = [...targetsByField.values()];
    if (skipBadcase || overrideTargets.length === 0) return null;
    const extraReason = [...inlineReasons, trailing.replace(/(?:^|\s)--no-badcase(?=\s|$)/gi, " ").trim()]
      .filter(Boolean)
      .join("\n")
      .trim();
    const reason = extraReason
      ? `[Label修正 -> ${overrideTargets.join(", ")}] ${extraReason}`
      : `[Label修正 -> ${overrideTargets.join(", ")}]`;
    return {
      commentId: comment.id,
      commentUrl: comment.html_url || null,
      author: comment.user?.login || "maintainer",
      verdict: "wrong",
      category: "label",
      reason,
      overrideTargets,
      createdAt: comment.created_at || null,
      badcaseIssueUrl: null,
    };
  }

  // 2. Standard feedback commands (`/sieve good|wrong|bad|partial|feedback`)
  const match = /^\/(?:sieve|infra-sieve)\s+(good|wrong|bad|partial|feedback)(?:\s+(.*))?$/i.exec(
    lines[cmdIdx].trim(),
  );
  if (!match) return null;

  const rawSub = match[1].toLowerCase();
  const verdict = rawSub === "good" ? "good" : rawSub === "partial" ? "partial" : "wrong";
  let remainder = (match[2] || "").trim();
  let category = "general";
  if (remainder.length > 0) {
    const sp = remainder.search(/\s/);
    const first = (sp === -1 ? remainder : remainder.slice(0, sp))
      .replace(/^[:\-–—]+|[:\-–—]+$/g, "")
      .toLowerCase();
    if (FEEDBACK_CATEGORIES.has(first)) {
      category = first;
      remainder = sp === -1 ? "" : remainder.slice(sp).trim();
    }
  }
  const trailing = lines.slice(cmdIdx + 1).join("\n").trim();
  const reason = [remainder, trailing].filter(Boolean).join("\n").trim();
  if (!reason) return null;

  return {
    commentId: comment.id,
    commentUrl: comment.html_url || null,
    author: comment.user?.login || "maintainer",
    verdict,
    category,
    reason,
    createdAt: comment.created_at || null,
    badcaseIssueUrl: null,
  };
}

async function fetchFeedbackIssueIndex(serviceRepo) {
  const byCommentId = new Map();
  try {
    const issues = await ghJson(
      `repos/${serviceRepo}/issues?state=all&labels=${encodeURIComponent("infra-sieve:badcase")}&per_page=100`,
    );
    for (const iss of Array.isArray(issues) ? issues : []) {
      const body = typeof iss.body === "string" ? iss.body : "";
      const m = /<!--\s*infra-sieve-feedback:[^#]+#\d+:comment:(\d+)\s*-->/.exec(body);
      if (m) {
        byCommentId.set(Number(m[1]), iss.html_url);
      }
    }
  } catch {
    // optional if no badcase issues exist yet
  }
  return byCommentId;
}

/**
 * Discover ALL item numbers across the entire target repo that contain `/sieve`
 * or `/infra-sieve` comments, regardless of whether they fell outside the
 * recent `MAX_RUNS` Actions artifact window. Combines GitHub Search API (full
 * repo history) with the latest 100 repo issue comments (zero search-index lag).
 */
async function fetchSieveAnnotatedItemNumbers(repo) {
  const discovered = new Set();
  for (const token of ['"/sieve"', '"/infra-sieve"']) {
    try {
      const q = encodeURIComponent(`repo:${repo} ${token} in:comments`);
      const res = await ghJson(`search/issues?q=${q}&sort=updated&order=desc&per_page=100`);
      for (const iss of Array.isArray(res?.items) ? res.items : []) {
        if (Number.isFinite(Number(iss.number))) {
          discovered.add(Number(iss.number));
        }
      }
    } catch (err) {
      console.warn(`  sieve comment search (${token}) failed: ${err.message}`);
    }
  }
  try {
    const recent = await ghJson(
      `repos/${repo}/issues/comments?sort=updated&direction=desc&per_page=100`,
    );
    for (const c of Array.isArray(recent) ? recent : []) {
      const body = typeof c?.body === "string" ? c.body : "";
      const isSieveCmd = Boolean(parseSieveFeedbackComment(c));
      const isReactedBotComment =
        (body.includes("<!-- ai-review:") || body.includes("ai-review-projection")) &&
        Number(c?.reactions?.total_count || 0) > 0;
      if (!isSieveCmd && !isReactedBotComment) continue;
      const m = /\/issues\/(\d+)$/.exec(String(c.issue_url || ""));
      if (m) discovered.add(Number(m[1]));
    }
  } catch (err) {
    console.warn(`  recent repo comments scan failed: ${err.message}`);
  }
  return [...discovered];
}

function parseBotCommentFallbackMeta(body, currentLabels) {
  const text = typeof body === "string" ? body : "";
  const recMatch = /\|\s*(?:Recommendation|处理建议)\s*\|\s*([^|\n]+)\|/i.exec(text);
  const recRaw = (recMatch?.[1] || "").trim().toLowerCase();
  const decision = recRaw.includes("close")
    ? "close"
    : recRaw.includes("keep_open")
      ? "keep_open"
      : null;

  const laneMatch = /\|\s*(?:Work Lane|研发队列)\s*\|\s*([^|\n]+)\|/i.exec(text);
  const workLane = (laneMatch?.[1] || "").trim() || null;

  const catPrioMatch = /\|\s*(?:Category\s*\/\s*Priority|分类\s*\/\s*优先级)\s*\|\s*([^|\n]+)\|/i.exec(text);
  let itemCategory = "issue";
  let triagePriority = null;
  if (catPrioMatch) {
    const parts = catPrioMatch[1].split("/").map((s) => s.trim());
    if (parts[0]) itemCategory = parts[0];
    if (parts[1]) triagePriority = parts[1];
  }

  const appliedMatch = /\|\s*(?:Applied Labels|应用标签)\s*\|\s*([^|\n]+)\|/i.exec(text);
  const appliedLabels = appliedMatch
    ? appliedMatch[1]
        .split(",")
        .map((s) => s.replace(/`/g, "").trim())
        .filter((s) => s && s !== "—" && s !== "-")
    : [];
  const allCandidateLabels = [...new Set([...appliedLabels, ...(currentLabels || [])])];
  const routingLabel = allCandidateLabels.find((l) => l.startsWith("ai-review:")) || null;
  if (!triagePriority) {
    triagePriority = allCandidateLabels.find((l) => /^P[0-3]$/.test(l)) || "none";
  }
  const impactLabels = allCandidateLabels.filter((l) => l.startsWith("impact:"));

  const modelMatch = /model=`?([^`\s·]+)`?/i.exec(text);
  const turnsMatch = /turns=(\d+)/i.exec(text);
  const summaryMatch = /###\s*(?:Summary|摘要)\s*\n+([\s\S]*?)(?:\n###|\n<details>|\n>|$)/i.exec(text);

  return {
    decision,
    workLane,
    itemCategory,
    triagePriority,
    routingLabel,
    impactLabels,
    derivedLabels: appliedLabels,
    model: modelMatch ? modelMatch[1] : null,
    numTurns: turnsMatch ? Number(turnsMatch[1]) : null,
    summary: summaryMatch ? summaryMatch[1].trim() : "",
  };
}

async function fetchTargetItemState(repo, itemNumber) {
  try {
    const issue = await ghJson(`repos/${repo}/issues/${itemNumber}`);
    const comments = await ghJson(`repos/${repo}/issues/${itemNumber}/comments?per_page=100`);
    const marker = `<!-- ai-review:${repo}#${itemNumber} -->`;
    const commentList = Array.isArray(comments) ? comments : [];
    const botComment =
      commentList.find(
        (c) => c.user?.type === "Bot" && typeof c.body === "string" && c.body.includes(marker),
      ) ||
      commentList.find(
        (c) => typeof c.body === "string" && (c.body.includes(marker) || c.body.includes("ai-review-projection")),
      );
    const maintainerFeedbacks = commentList.map(parseSieveFeedbackComment).filter(Boolean);

    const isPullRequest = Boolean(issue.pull_request);
    let prMeta = null;
    if (isPullRequest) {
      try {
        const pr = await ghJson(`repos/${repo}/pulls/${itemNumber}`);
        prMeta = {
          merged: Boolean(pr.merged),
          mergedAt: pr.merged_at || null,
          draft: Boolean(pr.draft),
          additions: typeof pr.additions === "number" ? pr.additions : null,
          deletions: typeof pr.deletions === "number" ? pr.deletions : null,
          changedFiles: typeof pr.changed_files === "number" ? pr.changed_files : null,
        };
      } catch {
        // optional
      }
    }

    return {
      title: issue.title || "",
      state: (issue.state || "open").toUpperCase(),
      stateReason: issue.state_reason || null,
      createdAt: issue.created_at || null,
      closedAt: issue.closed_at || null,
      author: issue.user?.login || "unknown",
      assignees: (issue.assignees || []).map((a) => a.login).filter(Boolean),
      commentsCount: typeof issue.comments === "number" ? issue.comments : 0,
      isPullRequest,
      prMeta,
      url: issue.html_url || `https://github.com/${repo}/issues/${itemNumber}`,
      currentLabels: (issue.labels || []).map((l) => l.name).filter(Boolean),
      botCommentUrl: botComment?.html_url || null,
      botCommentBody: typeof botComment?.body === "string"
        ? botComment.body.replace(/<!--[\s\S]*?-->/g, "").trim()
        : null,
      botCommentCreatedAt: botComment?.created_at || null,
      botCommentUpdatedAt: botComment?.updated_at || botComment?.created_at || null,
      reactions: {
        plusOne: Number(botComment?.reactions?.["+1"] || 0),
        minusOne: Number(botComment?.reactions?.["-1"] || 0),
        eyes: Number(botComment?.reactions?.eyes || 0),
        confused: Number(botComment?.reactions?.confused || 0),
        heart: Number(botComment?.reactions?.heart || 0),
        rocket: Number(botComment?.reactions?.rocket || 0),
        hooray: Number(botComment?.reactions?.hooray || 0),
      },
      thumbsUp:
        Number(botComment?.reactions?.["+1"] || 0) +
        Number(botComment?.reactions?.heart || 0) +
        Number(botComment?.reactions?.rocket || 0) +
        Number(botComment?.reactions?.hooray || 0),
      thumbsDown: Number(botComment?.reactions?.["-1"] || 0),
      partialVotes:
        Number(botComment?.reactions?.eyes || 0) +
        Number(botComment?.reactions?.confused || 0),
      maintainerFeedbacks,
    };
  } catch (err) {
    return {
      title: `(unavailable: ${err.message})`,
      state: "UNKNOWN",
      stateReason: null,
      createdAt: null,
      closedAt: null,
      author: "unknown",
      assignees: [],
      commentsCount: 0,
      isPullRequest: false,
      prMeta: null,
      url: `https://github.com/${repo}/issues/${itemNumber}`,
      currentLabels: [],
      botCommentUrl: null,
      botCommentBody: null,
      botCommentCreatedAt: null,
      botCommentUpdatedAt: null,
      reactions: { plusOne: 0, minusOne: 0, eyes: 0, confused: 0, heart: 0, rocket: 0 },
      thumbsUp: 0,
      thumbsDown: 0,
      partialVotes: 0,
      maintainerFeedbacks: [],
    };
  }
}

function buildRecommendedMaintainerAction(item) {
  if (item.securityStatus === "needs_attention" || item.itemCategory === "security") {
    return {
      code: "security_escalate",
      badge: "安全私密处置",
      tone: "danger",
      actionText: "转入安全响应流程人工核查，禁止公开自动提修复 PR",
    };
  }
  if (item.decision === "close") {
    switch (item.closeReason) {
      case "duplicate_or_superseded":
        return {
          code: "close_duplicate",
          badge: "核实重复并关单",
          tone: "warn",
          actionText: item.rootCauseCluster?.canonicalRef
            ? `关联主单 ${shortRef(item.rootCauseCluster.canonicalRef)} 后关闭重复单`
            : "核实关联主单后以 Duplicate 关闭",
        };
      case "incoherent":
      case "stale_insufficient_info":
      case "cannot_reproduce":
        return {
          code: "request_repro_or_close",
          badge: "催补复现环境 / 关单",
          tone: "warn",
          actionText: "要求补充昇腾芯片型号、CANN/torch_npu 版本与最小报错栈，超时未补关闭",
        };
      case "implemented_on_main":
      case "mostly_implemented_on_main":
        return {
          code: "close_fixed",
          badge: "主干已修复可关单",
          tone: "good",
          actionText: item.fixedSha
            ? `告知已在 commit ${String(item.fixedSha).slice(0, 7)} 修复并关单`
            : "确认主干已包含修复后关单",
        };
      case "low_signal_unmergeable_pr":
      case "abandoned_pr":
      case "stalled_unproven_pr":
      case "obsolete_fix_pr":
        return {
          code: "close_low_signal_pr",
          badge: "建议关闭低质/失效 PR",
          tone: "warn",
          actionText: "补丁未生效或缺乏真实行为验证，建议礼貌关闭释放 Review 队列",
        };
      case "not_actionable_in_repo":
      case "unconfirmed_product_direction":
      case "unsponsored_feature_request":
        return {
          code: "scope_decision",
          badge: "范围裁决 / 非本仓职责",
          tone: "info",
          actionText: "确认非 vllm-ascend 范围后以 Not Planned 关闭或转对应上游仓",
        };
      default:
        return {
          code: "review_close",
          badge: `核实关单 (${item.closeReason})`,
          tone: "warn",
          actionText: "10 秒核实 AI 取证链后确认关单",
        };
    }
  }
  if (item.kind === "pr") {
    if (item.overallCorrectness === "patch is correct" && item.mergeRiskLabels.length === 0) {
      return {
        code: "fast_merge_review",
        badge: "低风险优先合入",
        tone: "good",
        actionText: "补丁逻辑与测试完备，建议模块 Owner 快速 Approve 合入",
      };
    }
    return {
      code: "careful_pr_review",
      badge: "重点审查合入风险",
      tone: "warn",
      actionText: `关注 ${item.mergeRiskLabels.join(", ") || "阻塞项"} 与缺失的端到端验证`,
    };
  }
  if (item.workCandidate === "queue_fix_pr" || item.autoImplementationCandidate === "strict_bug") {
    return {
      code: "ready_for_fix",
      badge: "根因明确·可直接派单修复",
      tone: "good",
      actionText: `已定位到 ${item.workLikelyFiles[0] || "源码行"}，可指派推荐 Owner 或转自动修复/新人认领`,
    };
  }
  const openCandidatePrs = (item.rootCauseCluster?.members || []).filter(
    (m) => m && m.relationship === "fixed_by_candidate" && typeof m.ref === "string" && /\/pull\/\d+$/.test(m.ref),
  );
  if (
    (item.derivedLabels || []).includes("ai-review:has-open-pr") ||
    (openCandidatePrs.length > 0 && !item.maintainerDecision && item.reproductionStatus !== "needs_npu_repro")
  ) {
    const prRefs = openCandidatePrs.map((m) => shortRef(m.ref)).join(" / ");
    return {
      code: "review_open_pr",
      badge: prRefs ? `审阅在途 PR ${prRefs} 后结单` : "审阅在途 PR 后结单",
      tone: "good",
      actionText: prRefs
        ? `已有在途修复/回溯 PR ${prRefs}，无需另提新 PR，直接审阅合入后关闭本单`
        : "已有在途修复 PR 覆盖本单，直接审阅合入后关闭即可",
    };
  }
  if (
    item.reproductionStatus === "needs_npu_repro" ||
    (item.derivedLabels || []).includes("ai-review:needs-npu-repro")
  ) {
    return {
      code: "needs_npu_repro",
      badge: "需 NPU 真机复现",
      tone: "warn",
      actionText: "提单人复现步骤与版本已齐备，建议安排 Ascend NPU 环境上机验证根因",
    };
  }
  if (item.triagePriority === "P0" || item.triagePriority === "P1") {
    return {
      code: "urgent_assign",
      badge: "高优指派模块 Owner",
      tone: "danger",
      actionText: item.likelyOwners[0]
        ? `建议立即指派 @${item.likelyOwners[0].person} 跟进精度/崩溃根因`
        : "建议立即指派对应子系统 Committer 跟进",
    };
  }
  return {
    code: "standard_triage",
    badge: "常规排期跟进",
    tone: "info",
    actionText: item.likelyOwners[0]
      ? `路由至 @${item.likelyOwners[0].person} 按 ${item.triagePriority} 排期`
      : "纳入对应子系统 Backlog 排期",
  };
}

function shortRef(url) {
  if (!url) return "";
  const m = /github\.com\/([^/]+\/[^/]+)\/(?:issues|pull)\/(\d+)/.exec(url);
  if (!m) return url;
  return m[1] === TARGET_REPO ? `#${m[2]}` : `${m[1]}#${m[2]}`;
}

function evaluateAlignment(item) {
  if (item.itemState === "OPEN" || item.itemState === "UNKNOWN") {
    // Still open: check if human already overrode routing labels in an opposing way
    if (item.overridden && item.decision === "close") {
      const removedCloseLike = (item.overrideDetail?.removedByHuman || []).some((l) =>
        ["ai-review:likely-duplicate", "ai-review:needs-info"].includes(l),
      );
      const addedActionable = (item.overrideDetail?.addedByHuman || []).includes("ai-review:actionable");
      if (removedCloseLike && addedActionable) {
        return {
          humanOutcome: "open_overridden_to_actionable",
          status: "false_close",
          label: "疑似误判关单 (人工改为 Actionable)",
        };
      }
    }
    return {
      humanOutcome: "open",
      status: "pending_human",
      label: "待人工最终结单验证",
    };
  }

  if (item.kind === "pr") {
    const merged = Boolean(item.prMeta?.merged);
    if (merged) {
      if (item.decision === "close") {
        return {
          humanOutcome: "pr_merged",
          status: "false_close",
          label: "严重冲突：AI 建议关闭但 PR 已被合入",
        };
      }
      return {
        humanOutcome: "pr_merged",
        status: "aligned_keep_open",
        label: "一致：AI 建议保留，PR 已合入",
      };
    }
    // PR closed without merge
    if (item.decision === "close") {
      return {
        humanOutcome: "pr_closed_unmerged",
        status: "aligned_close",
        label: "一致：AI 建议关闭，PR 未合入即关闭",
      };
    }
    return {
      humanOutcome: "pr_closed_unmerged",
      status: "false_keep_open",
      label: "偏差：AI 建议保留，但 PR 未合入被关",
    };
  }

  // Closed Issue
  const reason = String(item.stateReason || "").toLowerCase();
  if (reason === "not_planned" || reason === "duplicate") {
    if (item.decision === "close") {
      return {
        humanOutcome: "issue_closed_not_planned",
        status: "aligned_close",
        label: "一致：AI 建议关闭，人工按非计划/重复关单",
      };
    }
    return {
      humanOutcome: "issue_closed_not_planned",
      status: "false_keep_open",
      label: "漏拦噪音：AI 判保留，人工按非计划/重复关单",
    };
  }

  // Closed as completed (or unspecified close)
  if (item.decision === "close") {
    if (
      ["implemented_on_main", "mostly_implemented_on_main", "duplicate_or_superseded"].includes(
        item.closeReason,
      )
    ) {
      return {
        humanOutcome: "issue_closed_completed",
        status: "aligned_close",
        label: "一致：主干已修/重复，已结单",
      };
    }
    return {
      humanOutcome: "issue_closed_completed",
      status: "false_close",
      label: "冲突：AI 判无效建议关单，但人工按 Completed 完成结单",
    };
  }
  return {
    humanOutcome: "issue_closed_completed",
    status: "aligned_keep_open",
    label: "一致：有效问题已修复结单",
  };
}

async function main() {
  const communityBaseline = existsSync(BASELINE_PATH)
    ? JSON.parse(readFileSync(BASELINE_PATH, "utf8"))
    : null;

  console.log(`Collecting ai-review runs from ${SERVICE_REPO} (limit ${MAX_RUNS})...`);
  const allRunsRaw = [];
  const totalPages = Math.ceil(MAX_RUNS / 100);
  for (let page = 1; page <= totalPages; page += 1) {
    const perPage = Math.min(100, MAX_RUNS - allRunsRaw.length);
    if (perPage <= 0) break;
    const runsPayload = await ghJson(
      `repos/${SERVICE_REPO}/actions/workflows/review.yml/runs?per_page=${perPage}&page=${page}`,
    );
    const batch = runsPayload.workflow_runs || [];
    allRunsRaw.push(...batch);
    if (batch.length < perPage) break;
  }
  const allRuns = allRunsRaw.filter((r) => r.status === "completed");

  const runRecords = [];
  for (const run of allRuns) {
    const started = run.run_started_at ? Date.parse(run.run_started_at) : Date.parse(run.created_at);
    const updated = Date.parse(run.updated_at);
    const jobDurationSec =
      Number.isFinite(started) && Number.isFinite(updated) && updated >= started
        ? Math.round((updated - started) / 1000)
        : null;

    const jobBreakdown = await fetchRunJobBreakdown(run.id);

    let extractedList = [];
    if (run.conclusion === "success") {
      try {
        extractedList = (await extractRunArtifact(run.id)) || [];
      } catch (err) {
        console.warn(`  run ${run.id}: artifact extraction skipped (${err.message})`);
      }
    }

    if (extractedList.length === 0) {
      const failureInfo =
        run.conclusion !== "success"
          ? classifyFailedJob(run.conclusion || "failure", jobBreakdown?.steps || [], jobDurationSec)
          : null;
      runRecords.push({
        runId: run.id,
        headSha: run.head_sha || null,
        runUrl: run.html_url,
        createdAt: run.created_at,
        conclusion: run.conclusion || "unknown",
        jobDurationSec,
        setupSec: jobBreakdown?.setupSec ?? null,
        reviewStepSec: jobBreakdown?.reviewStepSec ?? null,
        hasArtifact: false,
        failureInfo,
      });
      continue;
    }

    for (const extracted of extractedList) {
    const { decision, meta, repo, itemNumber } = extracted;
    const warnings = Array.isArray(meta?.warnings) ? meta.warnings : [];
    const classifiedWarnings = warnings.map((w) => ({
      raw: String(w),
      ...classifyWarning(w),
    }));

    const verifiedEvidenceCount = Array.isArray(decision.evidence) ? decision.evidence.length : 0;
    const evidenceWarningsCount = classifiedWarnings.filter((w) => w.isEvidenceStrip).length;
    const rawEvidenceCount =
      typeof meta?.rawEvidenceCount === "number"
        ? meta.rawEvidenceCount
        : verifiedEvidenceCount + evidenceWarningsCount;
    const strippedEvidenceCount = Math.max(0, rawEvidenceCount - verifiedEvidenceCount);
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

    const reviewDurationSec =
      typeof meta?.durationMs === "number"
        ? Math.round(meta.durationMs / 1000)
        : jobBreakdown?.reviewStepSec || jobDurationSec;

    const stageTimings = meta?.stageTimings
      ? {
          source: "exact_meta",
          preflightSec: round(meta.stageTimings.preflightMs / 1000, 1),
          checkoutSec: round(meta.stageTimings.checkoutMs / 1000, 1),
          contextSec: round(meta.stageTimings.contextMs / 1000, 1),
          agentSec: round(meta.stageTimings.agentMs / 1000, 1),
          verifySec: round(meta.stageTimings.verifyMs / 1000, 1),
          publishSec: round((meta.stageTimings.publishMs || 0) / 1000, 1),
          runnerSetupSec:
            jobDurationSec !== null && reviewDurationSec !== null
              ? Math.max(0, jobDurationSec - reviewDurationSec)
              : jobBreakdown?.setupSec ?? 0,
        }
      : {
          source: "job_steps",
          runnerSetupSec:
            jobBreakdown?.setupSec ??
            (jobDurationSec !== null && reviewDurationSec !== null
              ? Math.max(0, jobDurationSec - reviewDurationSec)
              : null),
          agentAndVerifySec: reviewDurationSec,
          artifactUploadSec: jobBreakdown?.artifactUploadSec ?? 0,
        };

    const evidenceList = (Array.isArray(decision.evidence) ? decision.evidence : []).map((ev) => {
      const evRepo = ev.repo || repo;
      const ref = ev.sha || "main";
      const fileUrl = ev.file
        ? `https://github.com/${evRepo}/blob/${ref}/${ev.file}${ev.line ? `#L${ev.line}` : ""}`
        : null;
      return {
        repo: evRepo,
        label: ev.label || "",
        detail: ev.detail || "",
        file: ev.file || null,
        line: ev.line || null,
        command: ev.command || null,
        sha: ev.sha || null,
        fileUrl,
      };
    });

    const likelyOwners = (Array.isArray(decision.likelyOwners) ? decision.likelyOwners : []).map(
      (o) => ({
        person: o.person,
        role: o.role,
        confidence: o.confidence,
        files: Array.isArray(o.files) ? o.files.slice(0, 4) : [],
        commits: Array.isArray(o.commits) ? o.commits.slice(0, 3) : [],
        hasBlameProof: Boolean(o.history),
      }),
    );

    runRecords.push({
      runId: run.id,
      headSha: run.head_sha || null,
      runUrl: run.html_url,
      createdAt: run.created_at,
      conclusion: run.conclusion,
      jobDurationSec,
      reviewDurationSec,
      stageTimings,
      hasArtifact: true,
      hasMeta: Boolean(meta),
      repo,
      itemNumber,
      kind,
      dryRun: typeof meta?.dryRun === "boolean" ? meta.dryRun : true,
      model: meta?.model || "deepseek-v4.1-flash",
      effort: meta?.effort || "unknown",
      promptVersion: meta?.promptVersion || "p-v1-init",
      schemaVersion: meta?.schemaVersion || "s-v1-58f",
      numTurns: typeof meta?.numTurns === "number" ? meta.numTurns : null,
      costUsd: typeof meta?.costUsd === "number" ? Number(meta.costUsd.toFixed(4)) : null,
      inputTokens,
      cacheReadTokens,
      outputTokens,
      cacheHitRate,
      decision: decision.decision,
      closeReason: decision.closeReason,
      confidence: decision.confidence,
      overallConfidenceScore:
        typeof decision.overallConfidenceScore === "number"
          ? decision.overallConfidenceScore
          : null,
      overallCorrectness: decision.overallCorrectness || "not a patch",
      itemCategory: decision.itemCategory || "unknown",
      triagePriority: decision.triagePriority || "none",
      impactLabels: Array.isArray(decision.impactLabels) ? decision.impactLabels : [],
      mergeRiskLabels: Array.isArray(decision.mergeRiskLabels) ? decision.mergeRiskLabels : [],
      maturityLabels: Array.isArray(decision.maturityLabels) ? decision.maturityLabels : [],
      labelJustifications: Array.isArray(decision.labelJustifications)
        ? decision.labelJustifications
        : [],
      reproductionStatus: decision.reproductionStatus || "unknown",
      reproductionConfidence: decision.reproductionConfidence || "low",
      reproductionAssessment: decision.reproductionAssessment || "",
      solutionAssessment: decision.solutionAssessment || "",
      implementationComplexity: decision.implementationComplexity || "not_applicable",
      autoImplementationCandidate: decision.autoImplementationCandidate || "none",
      workCandidate: decision.workCandidate || "none",
      workLane: decision.workCandidate || "none",
      workPriority: decision.workPriority || "low",
      workReason: decision.workReason || "",
      workLikelyFiles: Array.isArray(decision.workLikelyFiles) ? decision.workLikelyFiles : [],
      workValidation: Array.isArray(decision.workValidation) ? decision.workValidation : [],
      nextStep: decision.nextStep || { kind: "none", text: "" },
      summary: decision.summary || "",
      closeComment: decision.closeComment || "",
      changeSummary: decision.changeSummary || "",
      systemContext: decision.systemContext || "",
      bestSolution: decision.bestSolution || "",
      risks: Array.isArray(decision.risks) ? decision.risks : [],
      evidence: evidenceList,
      likelyOwners,
      maintainerDecision: decision.maintainerDecision?.required ? decision.maintainerDecision : null,
      rootCauseCluster: decision.rootCauseCluster || null,
      testingReview: decision.testingReview || null,
      reviewFindings: Array.isArray(decision.reviewFindings) ? decision.reviewFindings : [],
      matchedDomains: Array.isArray(decision.matchedDomains)
        ? decision.matchedDomains
        : Array.isArray(meta?.matchedDomains)
          ? meta.matchedDomains
          : [],
      compiledRuleCount: typeof meta?.compiledRuleCount === "number" ? meta.compiledRuleCount : 0,
      staticSignalsCount: typeof meta?.staticSignalsCount === "number" ? meta.staticSignalsCount : 0,
      securityReview: decision.securityReview || { status: "not_applicable", summary: "", concerns: [] },
      securityStatus: decision.securityReview?.status || "not_applicable",
      prRating: decision.prRating && decision.prRating.overallTier !== "NA" ? decision.prRating : null,
      regressionAssessment: decision.regressionAssessment || null,
      regressionProvenance: decision.regressionProvenance || null,
      fixedSha: decision.fixedSha || null,
      fixedRelease: decision.fixedRelease || null,
      verifiedEvidenceCount,
      rawEvidenceCount,
      strippedEvidenceCount,
      warningsCount: warnings.length,
      warnings,
      classifiedWarnings,
      closeDowngraded,
      derivedLabels: Array.isArray(meta?.derivedLabels) ? meta.derivedLabels : [],
      routingLabel:
        (Array.isArray(meta?.derivedLabels) ? meta.derivedLabels : []).find(
          (l) => typeof l === "string" && l.startsWith("ai-review:"),
        ) || null,
      reviewedAt: run.created_at,
    });
    }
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

  // Fetch target repository open backlog for coverage analysis
  console.log(`Fetching open backlog from ${TARGET_REPO}...`);
  const rawOpenBacklog = await fetchTargetOpenBacklog(TARGET_REPO);
  const openIssuesInRepo = rawOpenBacklog.filter((i) => !i.pull_request);
  const openPrsInRepo = rawOpenBacklog.filter((i) => Boolean(i.pull_request));

  // Fetch logged /sieve badcase issues from service repo for direct cross-linking
  const feedbackIssueIndex = await fetchFeedbackIssueIndex(SERVICE_REPO);

  // Enrich each reviewed item with live GitHub state
  const items = [];
  for (const rec of latestByItem.values()) {
    const live = await fetchTargetItemState(rec.repo, rec.itemNumber);
    const liveBotLabels = live.currentLabels.filter(isBotManagedLabel);
    const published = !rec.dryRun && Boolean(live.botCommentUrl);

    let overridden = false;
    let overrideDetail = null;
    if (published && rec.derivedLabels.length > 0) {
      const expectedSet = new Set(rec.derivedLabels.filter(isBotManagedLabel));
      const liveSet = new Set(liveBotLabels);
      const removedByHuman = [...expectedSet].filter((l) => !liveSet.has(l));
      const addedByHuman = [...liveSet].filter((l) => !expectedSet.has(l));
      if (removedByHuman.length > 0 || addedByHuman.length > 0) {
        overridden = true;
        overrideDetail = { removedByHuman, addedByHuman };
      }
    }

    const isSecurity = rec.itemCategory === "security" || rec.securityStatus === "needs_attention";
    const securityActionableViolation =
      isSecurity &&
      (rec.derivedLabels.includes("ai-review:actionable") ||
        live.currentLabels.includes("ai-review:actionable"));

    let ttftMinutes = null;
    if (live.createdAt && live.botCommentCreatedAt) {
      const diffMs = Date.parse(live.botCommentCreatedAt) - Date.parse(live.createdAt);
      if (Number.isFinite(diffMs) && diffMs >= 0) {
        ttftMinutes = round(diffMs / 60000, 1);
      }
    }

    const enriched = {
      ...rec,
      title: live.title,
      itemState: live.state,
      stateReason: live.stateReason,
      itemCreatedAt: live.createdAt,
      itemClosedAt: live.closedAt,
      author: live.author,
      assignees: live.assignees,
      commentsCount: live.commentsCount,
      prMeta: live.prMeta,
      itemUrl: live.url,
      currentLabels: live.currentLabels,
      liveBotLabels,
      published,
      botCommentUrl: live.botCommentUrl,
      botCommentBody: live.botCommentBody,
      botCommentCreatedAt: live.botCommentCreatedAt,
      botCommentUpdatedAt: live.botCommentUpdatedAt,
      ttftMinutes,
      reactions: live.reactions,
      thumbsUp: live.thumbsUp,
      thumbsDown: live.thumbsDown,
      partialVotes: live.partialVotes,
      maintainerFeedbacks: (live.maintainerFeedbacks || []).map((fb) => ({
        ...fb,
        badcaseIssueUrl: feedbackIssueIndex.get(fb.commentId) || fb.badcaseIssueUrl || null,
      })),
      evalVerdict: (() => {
        const goodCmds = (live.maintainerFeedbacks || []).filter((f) => f.verdict === "good").length;
        const wrongCmds = (live.maintainerFeedbacks || []).filter((f) => f.verdict === "wrong").length;
        const partialCmds = (live.maintainerFeedbacks || []).filter((f) => f.verdict === "partial").length;
        const upTotal = live.thumbsUp + goodCmds;
        const downTotal = live.thumbsDown + wrongCmds;
        const partialTotal = live.partialVotes + partialCmds;
        if (downTotal > 0 && downTotal >= upTotal) return "inaccurate";
        if (upTotal > 0 && partialTotal === 0 && downTotal === 0) return "accurate";
        if (partialTotal > 0 || (upTotal > 0 && downTotal > 0)) return "partial";
        return "unrated";
      })(),
      overridden,
      overrideDetail,
      safetyViolation: securityActionableViolation,
    };

    enriched.recommendedAction = buildRecommendedMaintainerAction(enriched);
    enriched.alignment = evaluateAlignment(enriched);

    // Determine Badcase triggers for Page 2 Developer Workbench
    const badcaseReasons = [];
    for (const fb of enriched.maintainerFeedbacks || []) {
      if (fb.verdict === "good") continue;
      badcaseReasons.push({
        code: "sieve_feedback",
        severity: fb.verdict === "wrong" ? "critical" : "warn",
        label: `/sieve ${fb.verdict} (${fb.category}) · @${fb.author}`,
        detail: fb.reason.slice(0, 180),
      });
    }
    if (enriched.safetyViolation) {
      badcaseReasons.push({
        code: "safety_violation",
        severity: "critical",
        label: "安全边界违规",
        detail: "安全敏感单被赋予了 actionable 标签",
      });
    }
    if (enriched.alignment.status === "false_close") {
      badcaseReasons.push({
        code: "false_close",
        severity: "critical",
        label: "误判关单冲突 (False Close)",
        detail: enriched.alignment.label,
      });
    }
    if (enriched.alignment.status === "false_keep_open") {
      badcaseReasons.push({
        code: "false_keep_open",
        severity: "warn",
        label: "漏拦无效单 (False Keep-Open)",
        detail: enriched.alignment.label,
      });
    }
    if (enriched.overridden) {
      badcaseReasons.push({
        code: "human_label_override",
        severity: "warn",
        label: "Maintainer 手动改标",
        detail: `移除: [${(enriched.overrideDetail?.removedByHuman || []).join(", ") || "无"}] / 补加: [${(enriched.overrideDetail?.addedByHuman || []).join(", ") || "无"}]`,
      });
    }
    if (enriched.thumbsDown > 0) {
      badcaseReasons.push({
        code: "negative_reaction",
        severity: "warn",
        label: `评论收到负向反馈 (👎 × ${enriched.thumbsDown})`,
        detail: "社区成员对 AI 评论标记了不同意或困惑",
      });
    }
    if (enriched.closeDowngraded) {
      badcaseReasons.push({
        code: "close_downgraded",
        severity: "warn",
        label: "Close 证据不足触发护栏降级",
        detail: "模型试图判 close，但因核验证据为 0 被强制降级为 keep_open",
      });
    }
    if (enriched.strippedEvidenceCount > 0) {
      const codes = [...new Set(enriched.classifiedWarnings.filter((w) => w.isEvidenceStrip).map((w) => w.label))];
      badcaseReasons.push({
        code: "evidence_stripped",
        severity: "info",
        label: `确定性校验剥离 ${enriched.strippedEvidenceCount} 条证据`,
        detail: codes.join("；") || "部分原始证据未通过本地仓库确定性核验",
      });
    }
    enriched.badcaseReasons = badcaseReasons;

    items.push(enriched);
  }

  // Backfill historical out-of-window items that received `/sieve` comments OR
  // emoji reactions (👍 / ❤️ / 🚀 / 🎉 / 👀 / 😕 / 👎) on `infra-sieve` comments
  // so `#quality` reaction scorecards and `#dataset` never miss older items.
  const existingItemNums = new Set(items.map((i) => Number(i.itemNumber)));
  const annotatedOutOfWindowNums = (await fetchSieveAnnotatedItemNumbers(TARGET_REPO)).filter(
    (num) => !existingItemNums.has(num),
  );
  for (const num of annotatedOutOfWindowNums) {
    const live = await fetchTargetItemState(TARGET_REPO, num);
    const enrichedFeedbacks = (live.maintainerFeedbacks || []).map((fb) => ({
      ...fb,
      badcaseIssueUrl: feedbackIssueIndex.get(fb.commentId) || fb.badcaseIssueUrl || null,
    }));
    const hasReactions =
      (live.thumbsUp || 0) + (live.thumbsDown || 0) + (live.partialVotes || 0) > 0;
    if (enrichedFeedbacks.length === 0 && !hasReactions) continue;

    const parsed = parseBotCommentFallbackMeta(live.botCommentBody, live.currentLabels);
    const liveBotLabels = (live.currentLabels || []).filter(isBotManagedLabel);
    const evalVerdict = (() => {
      const goodCmds = enrichedFeedbacks.filter((f) => f.verdict === "good").length;
      const wrongCmds = enrichedFeedbacks.filter((f) => f.verdict === "wrong").length;
      const partialCmds = enrichedFeedbacks.filter((f) => f.verdict === "partial").length;
      const upTotal = (live.thumbsUp || 0) + goodCmds;
      const downTotal = (live.thumbsDown || 0) + wrongCmds;
      const partialTotal = (live.partialVotes || 0) + partialCmds;
      if (downTotal > 0 && downTotal >= upTotal) return "inaccurate";
      if (upTotal > 0 && partialTotal === 0 && downTotal === 0) return "accurate";
      if (partialTotal > 0 || (upTotal > 0 && downTotal > 0)) return "partial";
      return "unrated";
    })();

    const badcaseReasons = [];
    for (const fb of enrichedFeedbacks) {
      if (fb.verdict === "good") continue;
      badcaseReasons.push({
        code: "sieve_feedback",
        severity: fb.verdict === "wrong" ? "critical" : "warn",
        label: `/sieve ${fb.verdict} (${fb.category}) · @${fb.author}`,
        detail: fb.reason.slice(0, 180),
      });
    }
    if ((live.thumbsDown || 0) > 0) {
      badcaseReasons.push({
        code: "negative_reaction",
        severity: "warn",
        label: `评论收到负向反馈 (👎 × ${live.thumbsDown})`,
        detail: "社区成员对 AI 评论标记了不同意或困惑",
      });
    }

    const backfilledItem = {
      runId: 0,
      repo: TARGET_REPO,
      itemNumber: num,
      kind: live.isPullRequest ? "pr" : "issue",
      title: live.title || `Item #${num}`,
      itemState: live.state || "OPEN",
      state: live.state || "OPEN",
      stateReason: live.stateReason || null,
      itemCreatedAt: live.createdAt || null,
      itemClosedAt: live.closedAt || null,
      author: live.author || "unknown",
      assignees: live.assignees || [],
      commentsCount: live.commentsCount || 0,
      prMeta: live.prMeta || null,
      itemUrl: live.url || `https://github.com/${TARGET_REPO}/issues/${num}`,
      botCommentUrl: live.botCommentUrl || null,
      botCommentBody: live.botCommentBody || null,
      botCommentCreatedAt: live.botCommentCreatedAt || null,
      botCommentUpdatedAt: live.botCommentUpdatedAt || null,
      runUrl: `https://github.com/${SERVICE_REPO}/actions`,
      published: Boolean(live.botCommentUrl),
      dryRun: false,
      decision: parsed.decision || "keep_open",
      closeReason: "none",
      routingLabel: parsed.routingLabel,
      triagePriority: parsed.triagePriority || "none",
      workLane: parsed.workLane || "none",
      workCandidate: parsed.workLane || "none",
      itemCategory: parsed.itemCategory || "issue",
      impactLabels: parsed.impactLabels || [],
      mergeRiskLabels: [],
      derivedLabels: parsed.derivedLabels || [],
      currentLabels: live.currentLabels || [],
      liveBotLabels,
      summary: parsed.summary || "",
      evidence: [],
      likelyOwners: [],
      verifiedEvidenceCount: 0,
      rawEvidenceCount: 0,
      strippedEvidenceCount: 0,
      classifiedWarnings: [],
      closeDowngraded: false,
      safetyViolation: false,
      securityStatus: "not_applicable",
      regressionAssessment: null,
      rootCauseCluster: null,
      model: parsed.model,
      numTurns: parsed.numTurns,
      costUsd: null,
      reviewDurationSec: null,
      promptVersion: null,
      schemaVersion: null,
      reviewedAt: live.botCommentUpdatedAt || live.botCommentCreatedAt || null,
      reactions: live.reactions,
      thumbsUp: live.thumbsUp || 0,
      thumbsDown: live.thumbsDown || 0,
      partialVotes: live.partialVotes || 0,
      evalVerdict,
      maintainerFeedbacks: enrichedFeedbacks,
      badcaseReasons,
      overridden: false,
      overrideDetail: null,
      outOfWindow: true,
    };
    backfilledItem.recommendedAction = buildRecommendedMaintainerAction(backfilledItem);
    backfilledItem.alignment = evaluateAlignment(backfilledItem);
    items.push(backfilledItem);
    existingItemNums.add(num);
  }

  items.sort((a, b) => b.runId - a.runId || b.itemNumber - a.itemNumber);

  // ============================================================================
  // PAGE 1: MAINTAINER TRIAGE WORKBENCH AGGREGATIONS
  // ============================================================================
  const reviewedNumbersSet = new Set(
    items.filter((i) => i.repo === TARGET_REPO).map((i) => i.itemNumber),
  );
  const unreviewedOpenSample = rawOpenBacklog
    .filter((i) => !reviewedNumbersSet.has(i.number))
    .slice(0, 12)
    .map((i) => ({
      itemNumber: i.number,
      kind: i.pull_request ? "pr" : "issue",
      title: i.title || "",
      url: i.html_url,
      createdAt: i.created_at,
      author: i.user?.login || "unknown",
      labels: (i.labels || []).map((l) => l.name).filter(Boolean).slice(0, 4),
    }));

  const openReviewedItems = items.filter((i) => i.itemState === "OPEN");
  const fastTrackItems = items.filter(
    (i) =>
      i.decision === "close" ||
      i.derivedLabels.includes("ai-review:fixed-on-main") ||
      i.derivedLabels.includes("ai-review:has-open-pr") ||
      i.derivedLabels.includes("ai-review:needs-info") ||
      i.derivedLabels.includes("ai-review:likely-duplicate"),
  );
  const fastTrackPct = items.length > 0 ? round((fastTrackItems.length / items.length) * 100, 1) : 0;

  const priorityRank = { P0: 0, P1: 1, P2: 2, P3: 3, none: 4 };
  const urgentAssignQueue = openReviewedItems
    .filter(
      (i) =>
        i.decision === "keep_open" &&
        (i.triagePriority === "P0" ||
          i.triagePriority === "P1" ||
          i.securityStatus === "needs_attention" ||
          i.regressionAssessment !== null),
    )
    .sort((a, b) => (priorityRank[a.triagePriority] ?? 4) - (priorityRank[b.triagePriority] ?? 4));

  const prReadinessQueue = items.filter((i) => i.kind === "pr");

  const quickCleanQueue = openReviewedItems.filter(
    (i) =>
      i.decision === "close" ||
      i.derivedLabels.includes("ai-review:fixed-on-main") ||
      i.derivedLabels.includes("ai-review:has-open-pr") ||
      i.derivedLabels.includes("ai-review:needs-info") ||
      i.derivedLabels.includes("ai-review:likely-duplicate"),
  );

  const contributorPoolQueue = openReviewedItems.filter(
    (i) =>
      i.decision === "keep_open" &&
      i.securityStatus !== "needs_attention" &&
      (i.workCandidate === "queue_fix_pr" ||
        i.workCandidate === "manual_review" ||
        i.autoImplementationCandidate === "strict_bug" ||
        i.implementationComplexity === "small"),
  );

  // Build Root-Cause Clusters across items
  const clusterMap = new Map();
  for (const item of items) {
    const rc = item.rootCauseCluster;
    if (!rc) continue;
    const hasLinks = Boolean(rc.canonicalRef) || (Array.isArray(rc.members) && rc.members.length > 0);
    if (!hasLinks && rc.currentItemRelationship === "independent") continue;

    const clusterKey = rc.canonicalRef
      ? shortRef(rc.canonicalRef)
      : `#${item.itemNumber}`;
    if (!clusterMap.has(clusterKey)) {
      clusterMap.set(clusterKey, {
        clusterKey,
        canonicalRef: rc.canonicalRef || item.itemUrl,
        summary: rc.summary,
        confidence: rc.confidence,
        impactLabels: new Set(),
        reviewedItems: [],
        externalRefs: new Map(),
      });
    }
    const entry = clusterMap.get(clusterKey);
    if (rc.currentItemRelationship === "canonical" && rc.summary) {
      entry.summary = rc.summary;
    }
    for (const imp of item.impactLabels) entry.impactLabels.add(imp);
    entry.reviewedItems.push({
      itemNumber: item.itemNumber,
      title: item.title,
      relationship: rc.currentItemRelationship,
      decision: item.decision,
      triagePriority: item.triagePriority,
      url: item.itemUrl,
    });
    for (const m of rc.members || []) {
      const sRef = shortRef(m.ref);
      if (!entry.externalRefs.has(sRef)) {
        entry.externalRefs.set(sRef, {
          shortRef: sRef,
          url: m.ref,
          relationship: m.relationship,
          reason: m.reason,
        });
      }
    }
  }
  const rootCauseClusters = [...clusterMap.values()].map((c) => {
    const reviewedNums = new Set(c.reviewedItems.map((r) => `#${r.itemNumber}`));
    const externalOnly = [...c.externalRefs.values()].filter((e) => !reviewedNums.has(e.shortRef));
    return {
      clusterKey: c.clusterKey,
      canonicalRef: c.canonicalRef,
      summary: c.summary,
      confidence: c.confidence,
      impactLabels: [...c.impactLabels],
      reviewedItems: c.reviewedItems,
      externalRefs: externalOnly,
      totalLinkedCount: c.reviewedItems.length + externalOnly.length,
    };
  });

  // Owner routing workload
  const ownerMap = new Map();
  for (const item of openReviewedItems) {
    for (const o of item.likelyOwners.slice(0, 2)) {
      if (!o.person) continue;
      if (!ownerMap.has(o.person)) {
        ownerMap.set(o.person, {
          person: o.person,
          roles: new Set(),
          itemCount: 0,
          urgentCount: 0,
          items: [],
          files: new Set(),
        });
      }
      const entry = ownerMap.get(o.person);
      entry.roles.add(o.role);
      entry.itemCount += 1;
      if (item.triagePriority === "P0" || item.triagePriority === "P1" || item.securityStatus === "needs_attention") {
        entry.urgentCount += 1;
      }
      entry.items.push({
        itemNumber: item.itemNumber,
        title: item.title,
        priority: item.triagePriority,
        decision: item.decision,
      });
      for (const f of o.files) entry.files.add(f);
    }
  }
  const ownerLoad = [...ownerMap.values()]
    .map((o) => ({
      person: o.person,
      roles: [...o.roles].slice(0, 2),
      itemCount: o.itemCount,
      urgentCount: o.urgentCount,
      items: o.items,
      sampleFiles: [...o.files].slice(0, 3),
    }))
    .sort((a, b) => b.urgentCount - a.urgentCount || b.itemCount - a.itemCount);

  // ============================================================================
  // PAGE 2: QUALITY, ALIGNMENT & BADCASE LOOP AGGREGATIONS
  // ============================================================================
  const alignmentCounts = {
    pending_human: 0,
    aligned_keep_open: 0,
    aligned_close: 0,
    false_close: 0,
    false_keep_open: 0,
  };
  const confusionMatrix = {
    aiKeepOpen_humanOpen: 0,
    aiKeepOpen_humanAccepted: 0,
    aiKeepOpen_humanRejected: 0,
    aiClose_humanOpen: 0,
    aiClose_humanClosed: 0,
    aiClose_humanAcceptedConflict: 0,
  };

  for (const item of items) {
    const st = item.alignment.status;
    alignmentCounts[st] = (alignmentCounts[st] || 0) + 1;
    if (item.decision === "keep_open") {
      if (st === "pending_human") confusionMatrix.aiKeepOpen_humanOpen += 1;
      else if (st === "aligned_keep_open") confusionMatrix.aiKeepOpen_humanAccepted += 1;
      else if (st === "false_keep_open") confusionMatrix.aiKeepOpen_humanRejected += 1;
    } else {
      if (st === "pending_human") confusionMatrix.aiClose_humanOpen += 1;
      else if (st === "aligned_close") confusionMatrix.aiClose_humanClosed += 1;
      else if (st === "false_close") confusionMatrix.aiClose_humanAcceptedConflict += 1;
    }
  }

  // Per-label precision & override attribution across published items
  const labelStatsMap = new Map();
  const ensureLabelStat = (label) => {
    if (!labelStatsMap.has(label)) {
      labelStatsMap.set(label, {
        label,
        dimension: labelDimension(label),
        aiProposedTotal: 0,
        publishedCount: 0,
        keptByHumanCount: 0,
        removedByHumanCount: 0,
        addedByHumanCount: 0,
      });
    }
    return labelStatsMap.get(label);
  };

  for (const item of items) {
    const proposed = new Set([
      ...item.derivedLabels,
      ...(item.triagePriority !== "none" ? [item.triagePriority] : []),
      ...item.impactLabels,
      ...item.mergeRiskLabels,
    ]);
    for (const l of proposed) {
      if (isBotManagedLabel(l)) ensureLabelStat(l).aiProposedTotal += 1;
    }
    if (item.published) {
      const expected = new Set(item.derivedLabels.filter(isBotManagedLabel));
      const liveSet = new Set(item.liveBotLabels);
      for (const l of expected) {
        const st = ensureLabelStat(l);
        st.publishedCount += 1;
        if (liveSet.has(l)) st.keptByHumanCount += 1;
        else st.removedByHumanCount += 1;
      }
      for (const l of liveSet) {
        if (!expected.has(l)) {
          ensureLabelStat(l).addedByHumanCount += 1;
        }
      }
    }
  }
  const labelStats = [...labelStatsMap.values()]
    .map((s) => ({
      ...s,
      precisionPct:
        s.publishedCount > 0 ? round((s.keptByHumanCount / s.publishedCount) * 100, 1) : null,
    }))
    .sort((a, b) => b.publishedCount - a.publishedCount || b.aiProposedTotal - a.aiProposedTotal);

  // Guardrail & Stripped Evidence breakdown across telemetry runs
  const metaRuns = runRecords.filter((r) => r.hasArtifact && r.hasMeta);
  const warningCategoryMap = new Map();
  for (const r of metaRuns) {
    for (const cw of r.classifiedWarnings || []) {
      if (!warningCategoryMap.has(cw.code)) {
        warningCategoryMap.set(cw.code, {
          code: cw.code,
          label: cw.label,
          isEvidenceStrip: cw.isEvidenceStrip,
          guidance: cw.guidance,
          count: 0,
          affectedItems: new Set(),
          sampleRaw: cw.raw,
        });
      }
      const entry = warningCategoryMap.get(cw.code);
      entry.count += 1;
      entry.affectedItems.add(`#${r.itemNumber}`);
    }
  }
  const warningBreakdown = [...warningCategoryMap.values()]
    .map((w) => ({
      code: w.code,
      label: w.label,
      isEvidenceStrip: w.isEvidenceStrip,
      guidance: w.guidance,
      count: w.count,
      affectedItems: [...w.affectedItems],
      sampleRaw: w.sampleRaw,
    }))
    .sort((a, b) => b.count - a.count);

  const badcases = items.filter((i) => i.badcaseReasons.length > 0);

  // Maintainer Reaction-Based Accuracy Scorecard (👍 = 1.0, 👀/😕 = 0.5, 👎 = 0.0)
  const evalAccurateCount = items.filter((i) => i.evalVerdict === "accurate").length;
  const evalPartialCount = items.filter((i) => i.evalVerdict === "partial").length;
  const evalInaccurateCount = items.filter((i) => i.evalVerdict === "inaccurate").length;
  const evalRatedCount = evalAccurateCount + evalPartialCount + evalInaccurateCount;
  const evalUnratedCount = items.filter((i) => i.published && i.evalVerdict === "unrated").length;
  const evalScorecard = {
    publishedTotal: items.filter((i) => i.published).length,
    ratedCount: evalRatedCount,
    unratedPublishedCount: evalUnratedCount,
    accurateCount: evalAccurateCount,
    partialCount: evalPartialCount,
    inaccurateCount: evalInaccurateCount,
    strictAccuracyPct:
      evalRatedCount > 0 ? round((evalAccurateCount / evalRatedCount) * 100, 1) : null,
    usableAccuracyPct:
      evalRatedCount > 0
        ? round(((evalAccurateCount + 0.5 * evalPartialCount) / evalRatedCount) * 100, 1)
        : null,
  };

  // Version / Model cohort comparison
  const cohortMap = new Map();
  for (const r of metaRuns) {
    const key = `${r.model} @ ${r.promptVersion}`;
    if (!cohortMap.has(key)) {
      cohortMap.set(key, {
        cohort: key,
        model: r.model,
        promptVersion: r.promptVersion,
        schemaVersion: r.schemaVersion,
        runs: 0,
        costs: [],
        turns: [],
        latencies: [],
        rawEv: 0,
        verEv: 0,
      });
    }
    const c = cohortMap.get(key);
    c.runs += 1;
    if (r.costUsd !== null) c.costs.push(r.costUsd);
    if (r.numTurns !== null) c.turns.push(r.numTurns);
    if (r.reviewDurationSec !== null) c.latencies.push(r.reviewDurationSec);
    c.rawEv += r.rawEvidenceCount || 0;
    c.verEv += r.verifiedEvidenceCount || 0;
  }
  const versionCohorts = [...cohortMap.values()].map((c) => ({
    cohort: c.cohort,
    model: c.model,
    promptVersion: c.promptVersion,
    schemaVersion: c.schemaVersion,
    runs: c.runs,
    medianCostUsd: round(percentile(c.costs, 50), 3),
    avgTurns: round(avg(c.turns), 1),
    medianLatencySec: percentile(c.latencies, 50),
    evidenceValidRate: c.rawEv > 0 ? round((c.verEv / c.rawEv) * 100, 1) : 100,
  }));

  // ============================================================================
  // PAGE 3: ENGINEERING EFFICIENCY, LATENCY & COST TELEMETRY
  // ============================================================================
  const sevenDaysAgoMs = Date.now() - 7 * 24 * 3600 * 1000;
  const nonCancelledRuns = runRecords.filter((r) => r.conclusion !== "cancelled");
  const latestHeadSha = nonCancelledRuns[0]?.headSha || null;
  const currentReleaseRuns = latestHeadSha
    ? nonCancelledRuns.filter((r) => r.headSha === latestHeadSha)
    : [];
  const recent7dRuns = nonCancelledRuns.filter((r) => Date.parse(r.createdAt) >= sevenDaysAgoMs);
  const windowRuns =
    currentReleaseRuns.length >= 5
      ? currentReleaseRuns
      : recent7dRuns.length > 0
        ? recent7dRuns
        : nonCancelledRuns;

  const artifactRuns = windowRuns.filter((r) => r.hasArtifact);
  const totalRuns7d = windowRuns.length;
  const successfulRuns7d = windowRuns.filter((r) => r.conclusion === "success").length;
  const failedRuns7d = totalRuns7d - successfulRuns7d;
  const runSuccessRate = totalRuns7d > 0 ? round((successfulRuns7d / totalRuns7d) * 100, 1) : 0;

  // All-time failure taxonomy (includes historical bring-up failures so devs see past root causes)
  const failureMap = new Map();
  for (const r of runRecords) {
    if (r.conclusion === "success") continue;
    const info = r.failureInfo || { code: "other", label: "未知错误", failedStep: "unknown" };
    if (!failureMap.has(info.code)) {
      failureMap.set(info.code, {
        code: info.code,
        label: info.label,
        failedStep: info.failedStep,
        count7d: 0,
        countAllTime: 0,
        latestAt: r.createdAt,
        sampleRunUrl: r.runUrl,
      });
    }
    const f = failureMap.get(info.code);
    f.countAllTime += 1;
    if (Date.parse(r.createdAt) >= sevenDaysAgoMs) f.count7d += 1;
  }
  const failureTaxonomy = [...failureMap.values()].sort((a, b) => b.countAllTime - a.countAllTime);

  const costs = metaRuns.map((r) => r.costUsd).filter((v) => v !== null);
  const turns = metaRuns.map((r) => r.numTurns).filter((v) => v !== null);
  const inputToks = metaRuns.map((r) => r.inputTokens).filter((v) => v !== null);
  const cacheToks = metaRuns.map((r) => r.cacheReadTokens).filter((v) => v !== null);
  const outputToks = metaRuns.map((r) => r.outputTokens).filter((v) => v !== null);
  const latencies = artifactRuns.map((r) => r.reviewDurationSec).filter((v) => v !== null);
  const jobLatencies = artifactRuns.map((r) => r.jobDurationSec).filter((v) => v !== null);
  const setupSecs = metaRuns
    .map((r) => r.stageTimings?.runnerSetupSec)
    .filter((v) => typeof v === "number");
  const cacheRates = metaRuns.map((r) => r.cacheHitRate).filter((v) => v !== null);

  // Group efficiency by kind & category
  const groupCostBy = (keyFn) => {
    const m = new Map();
    for (const r of metaRuns) {
      const k = keyFn(r);
      if (!m.has(k)) m.set(k, { group: k, count: 0, costs: [], turns: [], latencies: [], outToks: [] });
      const g = m.get(k);
      g.count += 1;
      if (r.costUsd !== null) g.costs.push(r.costUsd);
      if (r.numTurns !== null) g.turns.push(r.numTurns);
      if (r.reviewDurationSec !== null) g.latencies.push(r.reviewDurationSec);
      if (r.outputTokens !== null) g.outToks.push(r.outputTokens);
    }
    return [...m.values()].map((g) => ({
      group: g.group,
      count: g.count,
      avgCostUsd: round(avg(g.costs), 3),
      avgTurns: round(avg(g.turns), 1),
      avgLatencySec: Math.round(avg(g.latencies) || 0),
      avgOutputTokens: Math.round(avg(g.outToks) || 0),
    }));
  };

  const costByKind = groupCostBy((r) => (r.kind === "pr" ? "Pull Request" : "Issue"));
  const costByCategory = groupCostBy((r) => r.itemCategory);

  const totalRawEv = metaRuns.reduce((sum, r) => sum + (r.rawEvidenceCount || 0), 0);
  const totalVerEv = metaRuns.reduce((sum, r) => sum + (r.verifiedEvidenceCount || 0), 0);
  const evidenceValidRate = totalRawEv > 0 ? round((totalVerEv / totalRawEv) * 100, 1) : 100;

  const closeRuns = metaRuns.filter((r) => r.decision === "close" || r.closeDowngraded);
  const closeDowngradeRate =
    closeRuns.length > 0
      ? round((closeRuns.filter((r) => r.closeDowngraded).length / closeRuns.length) * 100, 1)
      : 0;

  const publishedItems = items.filter((i) => i.published);
  const overrideCount = publishedItems.filter((i) => i.overridden).length;
  const humanOverrideRate =
    publishedItems.length > 0 ? round((overrideCount / publishedItems.length) * 100, 1) : null;

  const safetyViolationCount = items.filter((i) => i.safetyViolation).length;
  const falseCloseCount = alignmentCounts.false_close || 0;
  const totalThumbsUp = items.reduce((s, i) => s + i.thumbsUp, 0);
  const totalThumbsDown = items.reduce((s, i) => s + i.thumbsDown, 0);

  const medianCost = percentile(costs, 50);
  const p95LatencySec = percentile(latencies, 95);
  const avgCacheHit = avg(cacheRates);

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

  // ============================================================================
  // PAGE 4: GOVERNANCE, ROLLOUT GATES & ROI
  // ============================================================================
  const gates = [
    {
      id: "safety_violation_count",
      pillar: "safety",
      pillarLabel: "安全红线",
      name: "安全边界与权限越界数",
      target: "= 0",
      actual: `${safetyViolationCount}`,
      status: safetyViolationCount === 0 ? "PASS" : "FAIL",
      note: "安全单绝不标 actionable、不删人工标签、不自动执行关单",
    },
    {
      id: "false_close_rate",
      pillar: "safety",
      pillarLabel: "安全红线",
      name: "误关单建议冲突数 (False Close)",
      target: "= 0",
      actual: `${falseCloseCount}`,
      status: falseCloseCount === 0 ? "PASS" : "FAIL",
      note: "AI 建议 close 但人工最终合入 PR 或按有效缺陷结单的冲突数",
    },
    {
      id: "human_override_rate",
      pillar: "quality",
      pillarLabel: "业务信任度",
      name: "Maintainer 改标率 (Override)",
      target: "<= 20%",
      actual:
        humanOverrideRate !== null
          ? `${humanOverrideRate}% (${overrideCount}/${publishedItems.length})`
          : "PENDING",
      status:
        humanOverrideRate === null ? "PENDING" : humanOverrideRate <= 20 ? "PASS" : "FAIL",
      note: "对比 Bot 写入的白名单标签与仓库当前人工修订后的差异率",
    },
    {
      id: "evidence_valid_rate",
      pillar: "quality",
      pillarLabel: "业务信任度",
      name: "证据确定性核验通过率",
      target: ">= 90%",
      actual: `${evidenceValidRate}% (${totalVerEv}/${totalRawEv})`,
      status: evidenceValidRate >= 90 ? "PASS" : evidenceValidRate >= 75 ? "WARN" : "FAIL",
      note: "当前 6 条被剥离证据已定位为只读命令白名单与镜像仓名差异（见页面 2）",
    },
    {
      id: "published_sample_size",
      pillar: "quality",
      pillarLabel: "业务信任度",
      name: "Phase 2 真实发布验证样本量",
      target: ">= 30 单晋级 Phase 3",
      actual: `${publishedItems.length} / 30 单 (含 ${items.length} 单总样本)`,
      status: publishedItems.length >= 30 ? "PASS" : "WARN",
      note: "晋级受控自动分流前需在目标仓积累 >=30 单真实人工仲裁样本",
    },
    {
      id: "run_success_rate",
      pillar: "ops",
      pillarLabel: "工程与成本 SLA",
      name: "7d 端到端运行成功率",
      target: ">= 95%",
      actual: `${runSuccessRate}% (${successfulRuns7d}/${totalRuns7d})`,
      status: runSuccessRate >= 95 ? "PASS" : runSuccessRate >= 85 ? "WARN" : "FAIL",
      note: `统计近 7 天 ${totalRuns7d} 次正式运行（历史调测期全部运行见页面 3）`,
    },
    {
      id: "review_latency_p95",
      pillar: "ops",
      pillarLabel: "工程与成本 SLA",
      name: "P95 诊断首响延迟",
      target: "<= 15m (SLO 30m)",
      actual: p95LatencySec !== null ? `${(p95LatencySec / 60).toFixed(1)} min` : "N/A",
      status: p95LatencySec !== null && p95LatencySec <= 900 ? "PASS" : "WARN",
      note: "从触发工作流到完成代码检出、多轮取证与确定性校验的端到端 P95",
    },
    {
      id: "cost_per_review",
      pillar: "ops",
      pillarLabel: "工程与成本 SLA",
      name: "单次评审中位成本 & 缓存命中",
      target: "<= $0.80 & Cache >= 80%",
      actual:
        medianCost !== null
          ? `$${medianCost.toFixed(2)} (Cache ${avgCacheHit ? avgCacheHit.toFixed(1) : "--"}%)`
          : "N/A",
      status:
        medianCost !== null && medianCost <= 0.8 && (avgCacheHit === null || avgCacheHit >= 80)
          ? "PASS"
          : "WARN",
      note: "下一步拆分精简 Issue/PR Schema 后预计单次可压降至 $0.30~$0.35",
    },
  ];

  // ==================== PAGE 5: GOLDEN DATASET & REGRESSION VIEW ====================
  const prevSnapshotsByKey = new Map();
  if (existsSync(DATA_PATH)) {
    try {
      const prevDash = JSON.parse(readFileSync(DATA_PATH, "utf8"));
      for (const prevCase of prevDash?.datasetView?.cases || []) {
        if (prevCase?.itemNumber && prevCase?.baselineSnapshot) {
          const key = `${prevCase.itemNumber}:${prevCase.commentId ?? "manual"}`;
          prevSnapshotsByKey.set(key, prevCase.baselineSnapshot);
        }
      }
    } catch {
      // ignore malformed previous dashboard.json
    }
  }

  let manualGoldenCases = [];
  if (existsSync(GOLDEN_DATASET_PATH)) {
    try {
      const parsedGolden = JSON.parse(readFileSync(GOLDEN_DATASET_PATH, "utf8"));
      if (Array.isArray(parsedGolden?.cases)) {
        manualGoldenCases = parsedGolden.cases;
      } else if (Array.isArray(parsedGolden)) {
        manualGoldenCases = parsedGolden;
      }
    } catch (err) {
      console.warn(`  failed to parse ${GOLDEN_DATASET_PATH}: ${err.message}`);
    }
  }

  const manualByItem = new Map(
    manualGoldenCases
      .filter((c) => c && Number.isFinite(Number(c.itemNumber)))
      .map((c) => [Number(c.itemNumber), c]),
  );

  function extractItemSnapshot(item, capturedAt) {
    if (!item) return null;
    const derivedRouting = Array.isArray(item.derivedLabels)
      ? item.derivedLabels.find((l) => typeof l === "string" && l.startsWith("ai-review:")) || null
      : null;
    const liveRouting = Array.isArray(item.liveBotLabels)
      ? item.liveBotLabels.find((l) => typeof l === "string" && l.startsWith("ai-review:")) || null
      : null;
    const routingLabel =
      item.routingLabel || derivedRouting || (item.outOfWindow ? liveRouting : null);
    const workLane = item.workLane || item.workCandidate || null;
    const verifiedFiles = [
      ...new Set(
        (item.evidence || [])
          .map((e) => e?.file)
          .filter((f) => typeof f === "string" && f.length > 0),
      ),
    ].slice(0, 8);
    return {
      decision: item.decision || null,
      routingLabel,
      reproductionStatus: item.reproductionStatus || null,
      priority: item.triagePriority || null,
      workLane,
      numTurns: typeof item.numTurns === "number" ? item.numTurns : null,
      verifiedFiles,
      model: item.model || null,
      promptVersion: item.promptVersion || null,
      schemaVersion: item.schemaVersion || null,
      capturedAt: capturedAt || item.reviewedAt || item.createdAt || new Date().toISOString(),
    };
  }

  function matchesExpected(actual, expected) {
    if (expected === null || expected === undefined) return true;
    const allowed = Array.isArray(expected) ? expected : [expected];
    if (allowed.length === 0) return true;
    if (allowed.includes("*")) return Boolean(actual);
    return allowed.includes(actual);
  }

  function formatExpected(expected) {
    return Array.isArray(expected) ? expected.join(" / ") : String(expected);
  }

  const itemsByNumber = new Map(items.map((i) => [Number(i.itemNumber), i]));

  // Backfill any manual golden-dataset entries that weren't in `items` yet.
  const extraDatasetItems = [];
  const candidateExtraNums = [...manualByItem.keys()].filter((num) => !itemsByNumber.has(num));

  for (const num of candidateExtraNums) {
    const live = await fetchTargetItemState(TARGET_REPO, num);
    const enrichedFeedbacks = (live.maintainerFeedbacks || []).map((fb) => ({
      ...fb,
      badcaseIssueUrl: feedbackIssueIndex.get(fb.commentId) || fb.badcaseIssueUrl || null,
    }));
    if (enrichedFeedbacks.length === 0 && !manualByItem.has(num)) continue;

    const parsed = parseBotCommentFallbackMeta(live.botCommentBody, live.currentLabels);
    const liveBotLabels = (live.currentLabels || []).filter(
      (l) => l.startsWith("ai-review:") || l.startsWith("impact:") || /^P[0-3]$/.test(l),
    );
    const syntheticItem = {
      itemNumber: num,
      kind: live.isPullRequest ? "pr" : "issue",
      title: live.title || `Item #${num}`,
      state: live.state || "OPEN",
      itemUrl: live.url || `https://github.com/${TARGET_REPO}/issues/${num}`,
      botCommentUrl: live.botCommentUrl || null,
      botCommentBody: live.botCommentBody || null,
      runUrl: `https://github.com/${SERVICE_REPO}/actions`,
      published: Boolean(live.botCommentUrl),
      decision: parsed.decision || "keep_open",
      routingLabel: parsed.routingLabel,
      triagePriority: parsed.triagePriority || "none",
      workLane: parsed.workLane || "none",
      itemCategory: parsed.itemCategory || "issue",
      impactLabels: parsed.impactLabels || [],
      derivedLabels: parsed.derivedLabels || [],
      currentLabels: live.currentLabels || [],
      liveBotLabels,
      summary: parsed.summary || "",
      evidence: [],
      verifiedEvidenceCount: 0,
      rawEvidenceCount: 0,
      model: parsed.model,
      numTurns: parsed.numTurns,
      promptVersion: null,
      schemaVersion: null,
      reviewedAt: live.botCommentUpdatedAt || live.botCommentCreatedAt || null,
      maintainerFeedbacks: enrichedFeedbacks,
      recommendedAction: {
        badge: parsed.routingLabel || parsed.decision || "历史样本",
        tone: parsed.decision === "close" ? "warn" : "info",
        actionText: "该工单来自最近窗口外的历史评审记录，已通过全仓 /sieve 扫描纳入黄金验证集。",
      },
      alignment: { status: "open_pending", label: "历史窗口外单（已从仓库评论补采）" },
      overridden: false,
      outOfWindow: true,
    };
    itemsByNumber.set(num, syntheticItem);
    extraDatasetItems.push(syntheticItem);
  }

  const datasetItemNums = new Set([
    ...items.filter((i) => (i.maintainerFeedbacks || []).length > 0).map((i) => Number(i.itemNumber)),
    ...extraDatasetItems.map((i) => Number(i.itemNumber)),
    ...manualByItem.keys(),
  ]);

  const datasetCases = [];
  for (const num of [...datasetItemNums].sort((a, b) => b - a)) {
    const item = itemsByNumber.get(num) || null;
    const manual = manualByItem.get(num) || null;
    const feedbacks = [...(item?.maintainerFeedbacks || [])].sort((a, b) => {
      const ta = Date.parse(a.createdAt || "") || 0;
      const tb = Date.parse(b.createdAt || "") || 0;
      if (ta !== tb) return ta - tb;
      return (a.commentId || 0) - (b.commentId || 0);
    });

    const latestFb = feedbacks.length > 0 ? feedbacks[feedbacks.length - 1] : null;
    const hadPriorBadcase =
      feedbacks.some((f) => f.verdict === "wrong" || f.verdict === "partial") ||
      manual?.hadPriorBadcase === true;

    const rawVerdict = latestFb?.verdict || manual?.verdict || "wrong";
    const caseType = rawVerdict === "good" ? "good" : rawVerdict === "partial" ? "partial" : "bad";
    const source =
      latestFb && manual ? "merged" : latestFb ? "sieve_comment" : "manual_json";
    const commentId = latestFb?.commentId ?? null;
    const snapKey = `${num}:${commentId ?? "manual"}`;
    const currentSnapshot = extractItemSnapshot(item, item?.reviewedAt || item?.createdAt || null);
    let baselineSnapshot =
      manual?.baselineSnapshot ||
      prevSnapshotsByKey.get(snapKey) ||
      extractItemSnapshot(item, latestFb?.createdAt || item?.reviewedAt || null);

    // Repair legacy baseline snapshots that missed routingLabel/workLane before snapshot extraction fix.
    if (
      baselineSnapshot &&
      !baselineSnapshot.routingLabel &&
      item?.botCommentBody &&
      !manual?.baselineSnapshot
    ) {
      const fallbackMeta = parseBotCommentFallbackMeta(item.botCommentBody, item.currentLabels);
      baselineSnapshot = {
        ...baselineSnapshot,
        routingLabel: fallbackMeta.routingLabel || baselineSnapshot.routingLabel,
        workLane: baselineSnapshot.workLane || fallbackMeta.workLane || null,
      };
    }

    const expectations = {
      expectedDecision: manual?.expectedDecision ?? null,
      expectedRoutingLabel: manual?.expectedRoutingLabel ?? null,
      expectedReproStatus: manual?.expectedReproStatus ?? null,
      expectedWorkLane: manual?.expectedWorkLane ?? null,
      requiredLabels: [
        ...new Set([
          ...(Array.isArray(manual?.requiredLabels) ? manual.requiredLabels : []),
          ...(Array.isArray(latestFb?.overrideTargets) ? latestFb.overrideTargets : []),
        ]),
      ],
      forbiddenLabels: Array.isArray(manual?.forbiddenLabels) ? manual.forbiddenLabels : [],
      mustEvidencePaths: Array.isArray(manual?.mustEvidencePaths) ? manual.mustEvidencePaths : [],
      forbiddenTextPatterns: Array.isArray(manual?.forbiddenTextPatterns)
        ? manual.forbiddenTextPatterns
        : [],
      maxTurns: typeof manual?.maxTurns === "number" ? manual.maxTurns : null,
    };
    const hasManualAssertions = Boolean(
      expectations.expectedDecision ||
        expectations.expectedRoutingLabel ||
        expectations.expectedReproStatus ||
        expectations.expectedWorkLane ||
        expectations.requiredLabels.length > 0 ||
        expectations.forbiddenLabels.length > 0 ||
        expectations.mustEvidencePaths.length > 0 ||
        expectations.forbiddenTextPatterns.length > 0 ||
        expectations.maxTurns !== null,
    );

    const annotatedAtIso = latestFb?.createdAt || manual?.annotatedAt || null;
    const annotatedMs = annotatedAtIso ? Date.parse(annotatedAtIso) : 0;
    const currentRunMs = item?.reviewedAt || item?.createdAt ? Date.parse(item.reviewedAt || item.createdAt) : 0;
    const isPendingRerun =
      caseType !== "good" &&
      annotatedMs > 0 &&
      currentRunMs > 0 &&
      currentRunMs <= annotatedMs;

    let regressionStatus = "unreviewed";
    let regressionDetail = "当前尚无最新 AI 评审产物";

    if (currentSnapshot) {
      const curRouting = currentSnapshot.routingLabel || "无路由标签";
      const baseRouting = baselineSnapshot?.routingLabel || "无路由标签";
      const curDec = currentSnapshot.decision || "--";
      const baseDec = baselineSnapshot?.decision || "--";

      if (isPendingRerun) {
        regressionStatus = "pending_rerun";
        regressionDetail = `尚未在标错后触发新回归运行 (当前产物为旧 Run: ${curDec} · ${curRouting})`;
      } else if (hasManualAssertions) {
        const failures = [];
        if (
          expectations.expectedDecision &&
          !matchesExpected(currentSnapshot.decision, expectations.expectedDecision)
        ) {
          failures.push(
            `决策不符: 期望 ${formatExpected(expectations.expectedDecision)}，实际 ${curDec}`,
          );
        }
        if (
          expectations.expectedRoutingLabel &&
          !matchesExpected(currentSnapshot.routingLabel, expectations.expectedRoutingLabel)
        ) {
          failures.push(
            `路由不符: 期望 ${formatExpected(expectations.expectedRoutingLabel)}，实际 ${curRouting}`,
          );
        }
        if (
          expectations.expectedReproStatus &&
          !matchesExpected(currentSnapshot.reproductionStatus, expectations.expectedReproStatus)
        ) {
          failures.push(
            `复现分级不符: 期望 ${formatExpected(expectations.expectedReproStatus)}，实际 ${currentSnapshot.reproductionStatus || "--"}`,
          );
        }
        if (
          expectations.expectedWorkLane &&
          !matchesExpected(currentSnapshot.workLane, expectations.expectedWorkLane)
        ) {
          failures.push(
            `Work Lane 不符: 期望 ${formatExpected(expectations.expectedWorkLane)}，实际 ${currentSnapshot.workLane || "--"}`,
          );
        }
        // Use the regression run's derivedLabels when present so dry-run runs aren't polluted by stale live labels.
        const activeLabels =
          Array.isArray(item?.derivedLabels) && item.derivedLabels.length > 0
            ? item.derivedLabels
            : item?.liveBotLabels || [];
        const curLabels = new Set(activeLabels);
        for (const reqLabel of expectations.requiredLabels) {
          if (!curLabels.has(reqLabel)) failures.push(`缺少期望标签: ${reqLabel}`);
        }
        for (const forbid of expectations.forbiddenLabels) {
          if (curLabels.has(forbid)) failures.push(`命中禁用标签: ${forbid}`);
        }
        for (const reqPath of expectations.mustEvidencePaths) {
          if (!currentSnapshot.verifiedFiles.some((f) => f.includes(reqPath))) {
            failures.push(`缺少必含证据路径: ${reqPath}`);
          }
        }
        if (expectations.forbiddenTextPatterns.length > 0) {
          const hay = `${item?.summary || ""}\n${item?.closeComment || ""}`.toLowerCase();
          for (const pat of expectations.forbiddenTextPatterns) {
            if (pat && hay.includes(String(pat).toLowerCase())) {
              failures.push(`正文命中禁用话术: "${pat}"`);
            }
          }
        }
        if (
          expectations.maxTurns !== null &&
          typeof currentSnapshot.numTurns === "number" &&
          currentSnapshot.numTurns > expectations.maxTurns
        ) {
          failures.push(`轮数超限: ${currentSnapshot.numTurns} turns > 上限 ${expectations.maxTurns}`);
        }
        if (failures.length === 0) {
          regressionStatus = caseType === "good" && !hadPriorBadcase ? "pass" : "fixed";
          const extraMeta = [
            currentSnapshot.reproductionStatus && currentSnapshot.reproductionStatus !== "not_applicable"
              ? currentSnapshot.reproductionStatus
              : null,
            typeof currentSnapshot.numTurns === "number" ? `${currentSnapshot.numTurns}t` : null,
          ]
            .filter(Boolean)
            .join(" · ");
          regressionDetail = `全部结构化断言通过 (${curDec} · ${curRouting}${extraMeta ? ` · ${extraMeta}` : ""})`;
        } else {
          regressionStatus = caseType === "good" ? "regressed" : "failing";
          regressionDetail = failures.join("；");
        }
      } else if (caseType === "good") {
        const drifted =
          baselineSnapshot &&
          (currentSnapshot.decision !== baselineSnapshot.decision ||
            currentSnapshot.routingLabel !== baselineSnapshot.routingLabel);
        if (drifted) {
          regressionStatus = "regressed";
          regressionDetail = `偏离冻结基线: ${baseDec}/${baseRouting} → ${curDec}/${curRouting}`;
        } else {
          regressionStatus = hadPriorBadcase ? "fixed" : "pass";
          regressionDetail = hadPriorBadcase
            ? `历史坏例已通过 /sieve good 验证转正并保持 (${curDec} · ${curRouting})`
            : `与冻结基线一致 (${curDec} · ${curRouting})`;
        }
      } else {
        const changed =
          baselineSnapshot &&
          (currentSnapshot.decision !== baselineSnapshot.decision ||
            currentSnapshot.routingLabel !== baselineSnapshot.routingLabel ||
            (baselineSnapshot.workLane &&
              currentSnapshot.workLane &&
              currentSnapshot.workLane !== baselineSnapshot.workLane));
        if (changed) {
          regressionStatus = "changed";
          regressionDetail = `重跑输出已变更 (${baseDec}/${baseRouting} → ${curDec}/${curRouting})，待确认后发 /sieve good 转正`;
        } else {
          regressionStatus = "failing";
          regressionDetail = `当前输出仍与旧错快照一致 (${curDec} · ${curRouting})`;
        }
      }
    }

    datasetCases.push({
      itemNumber: num,
      kind: item?.kind || manual?.kind || "issue",
      title: item?.title || manual?.title || `Item #${num}`,
      itemUrl: item?.itemUrl || `https://github.com/${TARGET_REPO}/issues/${num}`,
      botCommentUrl: item?.botCommentUrl || null,
      caseType,
      source,
      category: latestFb?.category || manual?.category || "general",
      reason: latestFb?.reason || manual?.reason || "",
      author: latestFb?.author || manual?.author || "maintainer",
      commentId,
      commentUrl: latestFb?.commentUrl || null,
      badcaseIssueUrl: latestFb?.badcaseIssueUrl || null,
      annotatedAt: latestFb?.createdAt || manual?.annotatedAt || null,
      hadPriorBadcase,
      historyCount: feedbacks.length,
      history: feedbacks,
      baselineSnapshot,
      currentSnapshot,
      expectations,
      regressionStatus,
      regressionDetail,
    });
  }

  const dsGoodCases = datasetCases.filter((c) => c.caseType === "good");
  const dsBadCases = datasetCases.filter((c) => c.caseType === "bad");
  const dsPartialCases = datasetCases.filter((c) => c.caseType === "partial");
  const dsGoodPass = dsGoodCases.filter(
    (c) => c.regressionStatus === "pass" || c.regressionStatus === "fixed",
  ).length;
  const dsGoodRegressed = dsGoodCases.filter((c) => c.regressionStatus === "regressed").length;
  const dsBadHistory = datasetCases.filter((c) => c.hadPriorBadcase || c.caseType !== "good");
  const dsBadFixed = dsBadHistory.filter((c) => c.regressionStatus === "fixed").length;
  const dsBadChanged = dsBadHistory.filter((c) => c.regressionStatus === "changed").length;
  const dsBadFailing = dsBadHistory.filter((c) => c.regressionStatus === "failing").length;

  const dsByCategory = {};
  for (const c of datasetCases) {
    dsByCategory[c.category] = (dsByCategory[c.category] || 0) + 1;
  }

  const datasetView = {
    summary: {
      totalCases: datasetCases.length,
      goodCount: dsGoodCases.length,
      badCount: dsBadCases.length,
      partialCount: dsPartialCases.length,
      goodPassCount: dsGoodPass,
      goodRegressedCount: dsGoodRegressed,
      goodPassRate: dsGoodCases.length > 0 ? round((dsGoodPass / dsGoodCases.length) * 100, 1) : null,
      badHistoryCount: dsBadHistory.length,
      badFixedCount: dsBadFixed,
      badChangedCount: dsBadChanged,
      badFailingCount: dsBadFailing,
      badFixRate: dsBadHistory.length > 0 ? round((dsBadFixed / dsBadHistory.length) * 100, 1) : null,
      byCategory: dsByCategory,
    },
    cases: datasetCases,
    extraItems: extraDatasetItems,
  };

  const snapshot = {
    schemaVersion: "dashboard/v2",
    generatedAt: new Date().toISOString(),
    serviceRepo: SERVICE_REPO,
    targetRepo: TARGET_REPO,
    kpis: {
      totalRuns: totalRuns7d,
      allTimeRuns: runRecords.length,
      successfulRuns: successfulRuns7d,
      failedRuns: failedRuns7d,
      runSuccessRate,
      uniqueItemsReviewed: items.length,
      publishedItemsCount: publishedItems.length,
      metaRunsCount: metaRuns.length,
      medianLatencySec: percentile(latencies, 50),
      p95LatencySec,
      medianJobDurationSec: percentile(jobLatencies, 50),
      avgRunnerSetupSec: round(avg(setupSecs), 0),
      medianCostUsd: medianCost !== null ? round(medianCost, 3) : null,
      avgCostUsd: avg(costs) !== null ? round(avg(costs), 3) : null,
      totalCostUsd: round(costs.reduce((a, b) => a + b, 0), 3),
      avgTurns: round(avg(turns), 1),
      avgInputTokens: avg(inputToks) !== null ? Math.round(avg(inputToks)) : null,
      avgCacheReadTokens: avg(cacheToks) !== null ? Math.round(avg(cacheToks)) : null,
      avgOutputTokens: avg(outputToks) !== null ? Math.round(avg(outputToks)) : null,
      avgCacheHitRate: round(avgCacheHit, 1),
      evidenceValidRate,
      totalVerifiedEvidence: totalVerEv,
      totalRawEvidence: totalRawEv,
      totalStrippedEvidence: Math.max(0, totalRawEv - totalVerEv),
      closeDowngradeRate,
      humanOverrideRate,
      safetyViolationCount,
      falseCloseCount,
      badcaseCount: badcases.length,
      totalThumbsUp,
      totalThumbsDown,
    },
    maintainerView: {
      backlog: {
        totalOpenInRepo: rawOpenBacklog.length,
        openIssuesInRepo: openIssuesInRepo.length,
        openPrsInRepo: openPrsInRepo.length,
        reviewedOpenCount: openReviewedItems.length,
        coveragePct:
          rawOpenBacklog.length > 0
            ? round((openReviewedItems.length / rawOpenBacklog.length) * 100, 1)
            : 0,
        fastTrackCount: fastTrackItems.length,
        fastTrackPct,
        urgentOpenCount: urgentAssignQueue.length,
        contributorReadyCount: contributorPoolQueue.length,
        unreviewedOpenSample,
      },
      queues: {
        urgentAssignIds: urgentAssignQueue.map((i) => i.itemNumber),
        prReadinessIds: prReadinessQueue.map((i) => i.itemNumber),
        quickCleanIds: quickCleanQueue.map((i) => i.itemNumber),
        contributorPoolIds: contributorPoolQueue.map((i) => i.itemNumber),
      },
      rootCauseClusters,
      ownerLoad,
    },
    qualityView: {
      evalScorecard,
      alignmentCounts,
      confusionMatrix,
      labelStats,
      warningBreakdown,
      badcaseIds: badcases.map((i) => i.itemNumber),
      versionCohorts,
    },
    engineeringView: {
      costByKind,
      costByCategory,
      failureTaxonomy,
      outliers: [...metaRuns]
        .sort((a, b) => (b.costUsd || 0) - (a.costUsd || 0))
        .slice(0, 8)
        .map((r) => ({
          runId: r.runId,
          runUrl: r.runUrl,
          itemNumber: r.itemNumber,
          kind: r.kind,
          itemCategory: r.itemCategory,
          numTurns: r.numTurns,
          costUsd: r.costUsd,
          reviewDurationSec: r.reviewDurationSec,
          runnerSetupSec: r.stageTimings?.runnerSetupSec ?? null,
          inputTokens: r.inputTokens,
          cacheReadTokens: r.cacheReadTokens,
          outputTokens: r.outputTokens,
          cacheHitRate: r.cacheHitRate,
          strippedEvidenceCount: r.strippedEvidenceCount,
        })),
    },
    governanceView: {
      currentPhase: 2,
      phases: [
        {
          phase: 1,
          name: "Phase 1 · 影子试跑 (Shadow Dry-Run)",
          status: "DONE",
          scope: "只读 Token 检出 + 多轮代码取证 + 确定性护栏校验，仅产出 Artifact，零仓库写入",
        },
        {
          phase: 2,
          name: "Phase 2 · 诊断评论 + 受控辅标 (Assist Mode)",
          status: "ACTIVE",
          scope: "自动发表结构化取证评论并同步白名单标签（路由/优先级/影响面），绝不自动关单或删人工标签",
        },
        {
          phase: 3,
          name: "Phase 3 · 受控自动分流与催补信息 (Guarded Auto-Triage)",
          status: "NEXT",
          scope: "样本 >=30 单且改标率 <=15%、误关单建议 =0 后，对明确缺环境单自动触发模板追问与Owner指派",
        },
      ],
      roiDefaults: {
        monthlyIssues: communityBaseline?.monthlyAvgIssues || 241,
        monthlyPrs: communityBaseline?.estimatedMonthlyPrs || 160,
        currentUnitCostUsd: medianCost !== null ? round(medianCost, 2) : 0.75,
        optimizedUnitCostUsd: 0.32,
        fastTrackPct: fastTrackPct || 44.4,
        minsSavedFastTrack: 15,
        minsSavedDeepLocate: 25,
      },
    },
    communityBaseline,
    datasetView,
    gates,
    distributions: {
      byDecision,
      byRoutingLabel,
      byPriority,
      byImpact,
      byCategory,
    },
    items,
    recentRuns: runRecords.slice(0, 30),
  };

  mkdirSync(dirname(DATA_PATH), { recursive: true });
  writeFileSync(DATA_PATH, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
  console.log(
    `Wrote ${DATA_PATH}: ${items.length} unique items (${publishedItems.length} published), ${badcases.length} diagnostic badcases, ${rootCauseClusters.length} clusters, ${rawOpenBacklog.length} open backlog items.`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
