#!/usr/bin/env bash
set -euo pipefail

REPO="${1:-awbuilds/figbridge}"
SITE="https://awbuilds.github.io/figbridge/"
DESCRIPTION="Local-first bridge that lets AI coding agents read Figma designs — no MCP, no REST tokens, no cloud."

echo "Configuring ${REPO}"

gh api -X PATCH "repos/${REPO}" \
  -f description="${DESCRIPTION}" \
  -f homepage="${SITE}" \
  -F has_wiki=false \
  -F has_discussions=true \
  -F has_projects=false \
  -F allow_merge_commit=false \
  -F allow_squash_merge=true \
  -F allow_rebase_merge=false \
  -F delete_branch_on_merge=false \
  -F allow_update_branch=true >/dev/null

gh api -X PUT "repos/${REPO}/topics" \
  -f names[]="ai-agents" \
  -f names[]="claude-code" \
  -f names[]="codex" \
  -f names[]="design-to-code" \
  -f names[]="design-tokens" \
  -f names[]="developer-tools" \
  -f names[]="figma" \
  -f names[]="figma-plugin" \
  -f names[]="local-first" \
  -f names[]="monorepo" \
  -f names[]="nodejs" \
  -f names[]="opencode" \
  -f names[]="typescript" >/dev/null

gh api -X PATCH "repos/${REPO}" \
  -f 'security_and_analysis[secret_scanning][status]=enabled' \
  -f 'security_and_analysis[secret_scanning_push_protection][status]=enabled' \
  -f 'security_and_analysis[secret_scanning_non_provider_patterns][status]=enabled' >/dev/null || true

gh api -X PUT "repos/${REPO}/vulnerability-alerts" >/dev/null || true
gh api -X PUT "repos/${REPO}/automated-security-fixes" >/dev/null || true

if gh api "repos/${REPO}/pages" >/dev/null 2>&1; then
  gh api -X PUT "repos/${REPO}/pages" -f build_type=workflow >/dev/null
else
  gh api -X POST "repos/${REPO}/pages" -f build_type=workflow >/dev/null
fi

PROTECTION_JSON=$(cat <<'JSON'
{
  "required_status_checks": {
    "strict": true,
    "contexts": ["gate"]
  },
  "enforce_admins": true,
  "required_pull_request_reviews": {
    "dismiss_stale_reviews": true,
    "require_code_owner_reviews": false,
    "required_approving_review_count": 0,
    "require_last_push_approval": false
  },
  "restrictions": null,
  "required_linear_history": true,
  "allow_force_pushes": false,
  "allow_deletions": false,
  "required_conversation_resolution": true,
  "block_creations": false,
  "lock_branch": false,
  "allow_fork_syncing": true
}
JSON
)
echo "${PROTECTION_JSON}" | gh api -X PUT "repos/${REPO}/branches/main/protection" --input - >/dev/null

gh api -X POST "repos/${REPO}/rulesets" --input - >/dev/null <<'JSON' || true
{
  "name": "Protect release tags",
  "target": "tag",
  "enforcement": "active",
  "conditions": { "ref_name": { "include": ["refs/tags/v*"], "exclude": [] } },
  "rules": [{ "type": "deletion" }, { "type": "non_fast_forward" }]
}
JSON

echo "Repository configured. Social preview must be uploaded manually in GitHub settings."