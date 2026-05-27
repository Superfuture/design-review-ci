const fs = require("fs");
const path = require("path");
const yaml = require("js-yaml");
const core = require("@actions/core");
const github = require("@actions/github");
const { chromium } = require("playwright");
const { AxeBuilder } = require("@axe-core/playwright");

const MARKER = "<!-- design-review-bot -->";
const SEV = { critical: "blocking", serious: "blocking", moderate: "important", minor: "polish" };

function loadConfig() {
  const p = process.env.INPUT_CONFIG || ".design-review.yml";
  if (!fs.existsSync(p)) {
    core.warning(`No config at ${p}; nothing to review.`);
    return { urls: [], viewports: [1280], fail_on: "blocking" };
  }
  const cfg = yaml.load(fs.readFileSync(p, "utf8")) || {};
  return {
    urls: cfg.urls || [],
    viewports: cfg.viewports || [1280],
    fail_on: cfg.fail_on || "blocking",
  };
}

// http(s) and file:// pass through; bare paths resolve to file:// in the workspace.
function toUrl(entry) {
  if (/^(https?:|file:)/.test(entry)) return entry;
  return "file://" + path.resolve(process.cwd(), entry);
}

// Deterministic design check axe doesn't cover: mobile tap-target size.
async function tapTargets(page) {
  return page.evaluate(() => {
    const out = [];
    document.querySelectorAll("a,button,input,select,textarea,[role=button],[onclick]").forEach((el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      if (s.display === "none" || s.visibility === "hidden" || r.width === 0 || r.height === 0) return;
      if (r.width < 44 || r.height < 44) {
        out.push({
          tag: el.tagName.toLowerCase(),
          text: (el.textContent || el.getAttribute("aria-label") || "").trim().slice(0, 40),
          w: Math.round(r.width),
          h: Math.round(r.height),
        });
      }
    });
    return out;
  });
}

async function main() {
  const cfg = loadConfig();
  if (!cfg.urls.length) return;

  const browser = await chromium.launch();
  const findings = [];

  for (const entry of cfg.urls) {
    const url = toUrl(entry);
    for (const vw of cfg.viewports) {
      const page = await browser.newPage({ viewport: { width: vw, height: 900 } });
      try {
        await page.goto(url, { waitUntil: "networkidle", timeout: 30000 });
      } catch (e) {
        findings.push({ severity: "blocking", title: "Page failed to load", detail: e.message, where: `${entry} @${vw}px` });
        await page.close();
        continue;
      }

      const res = await new AxeBuilder({ page }).analyze();
      for (const v of res.violations) {
        const node = v.nodes[0];
        findings.push({
          severity: SEV[v.impact] || "polish",
          title: v.help,
          detail: (node?.failureSummary || v.description || "").split("\n").filter(Boolean).pop() || v.description,
          where: `${entry} @${vw}px · ${node?.target?.[0] || ""}`,
          url: v.helpUrl,
        });
      }

      if (vw <= 480) {
        for (const t of await tapTargets(page)) {
          findings.push({
            severity: "important",
            title: `Tap target too small — ${t.w}×${t.h}px (need ≥44px)`,
            detail: `<${t.tag}> "${t.text}"`,
            where: `${entry} @${vw}px`,
          });
        }
      }
      await page.close();
    }
  }
  await browser.close();

  // de-dupe identical findings across viewports
  const seen = new Set();
  const uniq = findings.filter((f) => {
    const k = f.severity + f.title + f.where;
    return seen.has(k) ? false : seen.add(k);
  });

  await report(uniq, cfg);
}

async function report(findings, cfg) {
  const tiers = { blocking: [], important: [], polish: [] };
  findings.forEach((f) => tiers[f.severity].push(f));
  const score = Math.max(0, 100 - (tiers.blocking.length * 15 + tiers.important.length * 5 + tiers.polish.length));
  const emoji = { blocking: "🔴", important: "🟠", polish: "🟡" };
  const label = { blocking: "Blocking", important: "Important", polish: "Polish" };

  let md = `${MARKER}\n## 🎨 design-review\n\n`;
  md += `**${tiers.blocking.length} blocking · ${tiers.important.length} important · ${tiers.polish.length} polish** · score ${score} ${tiers.blocking.length ? "→ ❌" : "→ ✅"}\n\n`;
  if (!findings.length) md += "No issues found. 🎉\n";
  for (const sev of ["blocking", "important", "polish"]) {
    if (!tiers[sev].length) continue;
    md += `### ${emoji[sev]} ${label[sev]}\n`;
    for (const f of tiers[sev].slice(0, 25)) {
      md += `- **${f.title}** — ${f.detail}  \n  \`${f.where}\`${f.url ? ` · [docs](${f.url})` : ""}\n`;
    }
    md += "\n";
  }
  md += "\n<sub>design-review · deterministic checks (axe-core + tap targets). Pro adds the visual-judgment layer + auto-fix.</sub>";

  console.log(md);
  try { await core.summary.addRaw(md).write(); } catch (_) {}
  try { await postComment(md); } catch (e) { core.warning("PR comment failed: " + e.message); }

  if (cfg.fail_on === "blocking" && tiers.blocking.length)
    core.setFailed(`${tiers.blocking.length} blocking design issue(s).`);
  else if (cfg.fail_on === "any" && findings.length)
    core.setFailed(`${findings.length} design issue(s).`);
}

async function postComment(body) {
  const token = process.env.GITHUB_TOKEN;
  if (!token) return;
  const pr = github.context.payload.pull_request;
  if (!pr) { core.info("Not a pull request; skipping comment."); return; }
  const octokit = github.getOctokit(token);
  const { owner, repo } = github.context.repo;
  const { data: comments } = await octokit.rest.issues.listComments({ owner, repo, issue_number: pr.number });
  const existing = comments.find((c) => c.body && c.body.includes(MARKER));
  if (existing) await octokit.rest.issues.updateComment({ owner, repo, comment_id: existing.id, body });
  else await octokit.rest.issues.createComment({ owner, repo, issue_number: pr.number, body });
}

main().catch((e) => core.setFailed(e.message));
