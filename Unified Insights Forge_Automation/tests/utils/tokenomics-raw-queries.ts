/**
 * Raw Databricks SQL queries for Tokenomics data validation.
 *
 * These queries mirror the ETL logic in syncComputeVelocity.js:
 * - Filter by org_name (the ETL runs per-org)
 * - Deduplicate by commit_id (table has multiple rows per file extension)
 * - Exclude merge commits (is_merge_commit flag)
 * - For LOC: aggregate per commit first, then per author
 * - For PRs: deduplicate by pr_id + project_name
 *
 * Primary table: consumption_layer.commits_prs
 */

export type DateRange = {
  fromDate: string;   // YYYY-MM-DD
  toDate: string;     // YYYY-MM-DD
};

const DEFAULT_ORG = 'OpseraEngineering';

// ── Full developer summary ──────────────────────────────────────────────────

/**
 * Commits, LOC, PRs, and cycle time per author.
 *
 * LOC is aggregated in two steps:
 * 1. SUM(lines_added) per commit_id → total LOC for that commit across all file extensions
 * 2. SUM of step-1 results per author → total LOC for the developer
 *
 * Merge commits are excluded via is_merge_commit flag.
 */
export function consumptionLayerDevSummaryQuery(
  catalog: string,
  range: DateRange,
  limit = 20,
  org = DEFAULT_ORG
): string {
  return `
    WITH commit_level AS (
      SELECT
        commit_id,
        LOWER(TRIM(github_commit_email)) AS author_email,
        CAST(SUM(COALESCE(lines_added, 0)) AS DOUBLE) AS commit_loc_added,
        CAST(SUM(COALESCE(lines_removed, 0)) AS DOUBLE) AS commit_loc_removed
      FROM \`${catalog}\`.consumption_layer.commits_prs
      WHERE commit_date >= '${range.fromDate}'
        AND commit_date <= '${range.toDate}'
        AND org_name = '${org}'
        AND github_commit_email IS NOT NULL
        AND LOWER(TRIM(github_commit_email)) LIKE '%@%'
        AND LOWER(TRIM(github_commit_email)) NOT LIKE '%noreply.github.com%'
        AND (is_merge_commit IS NULL OR is_merge_commit = false OR LOWER(CAST(is_merge_commit AS STRING)) IN ('false', '0', 'no', 'n'))
      GROUP BY commit_id, LOWER(TRIM(github_commit_email))
    ),
    commit_stats AS (
      SELECT
        author_email,
        CAST(COUNT(DISTINCT commit_id) AS DOUBLE) AS commits,
        CAST(SUM(commit_loc_added) AS DOUBLE) AS loc_added,
        CAST(SUM(commit_loc_removed) AS DOUBLE) AS loc_removed
      FROM commit_level
      GROUP BY author_email
    ),
    pr_dedup AS (
      SELECT DISTINCT
        LOWER(TRIM(github_commit_email)) AS author_email,
        pr_id,
        project_name,
        pr_created_date,
        pr_merged_date,
        pr_merged_datetime
      FROM \`${catalog}\`.consumption_layer.commits_prs
      WHERE pr_merged_date IS NOT NULL
        AND pr_merged_date >= '${range.fromDate}'
        AND pr_merged_date <= '${range.toDate}'
        AND org_name = '${org}'
        AND github_commit_email IS NOT NULL
        AND LOWER(TRIM(github_commit_email)) LIKE '%@%'
        AND pr_id IS NOT NULL
    ),
    pr_stats AS (
      SELECT
        author_email,
        CAST(COUNT(*) AS DOUBLE) AS prs_merged,
        ROUND(AVG(
          CASE
            WHEN ROUND(
              (UNIX_TIMESTAMP(TRY_TO_TIMESTAMP(COALESCE(pr_merged_datetime, CAST(pr_merged_date AS STRING))))
               - UNIX_TIMESTAMP(TRY_TO_TIMESTAMP(CAST(pr_created_date AS STRING)))) / 3600.0,
              2
            ) BETWEEN 0 AND 10000
            THEN ROUND(
              (UNIX_TIMESTAMP(TRY_TO_TIMESTAMP(COALESCE(pr_merged_datetime, CAST(pr_merged_date AS STRING))))
               - UNIX_TIMESTAMP(TRY_TO_TIMESTAMP(CAST(pr_created_date AS STRING)))) / 3600.0,
              2
            )
          END
        ), 2) AS avg_cycle_hours
      FROM pr_dedup
      GROUP BY author_email
    )
    SELECT
      c.author_email,
      c.commits,
      c.loc_added,
      c.loc_removed,
      COALESCE(p.prs_merged, 0) AS prs_merged,
      COALESCE(p.avg_cycle_hours, 0) AS avg_cycle_hours
    FROM commit_stats c
    LEFT JOIN pr_stats p ON c.author_email = p.author_email
    ORDER BY c.commits DESC
    LIMIT ${limit}
  `;
}

// ── Cursor AI usage per user ────────────────────────────────────────────────

export function rawCursorUsagePerUserQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      LOWER(TRIM(email_id)) AS email,
      CAST(SUM(COALESCE(composer_requests, 0) + COALESCE(chat_requests, 0) + COALESCE(agent_requests, 0)) AS DOUBLE) AS total_ai_requests,
      ROUND(CAST(SUM(COALESCE(composer_requests, 0) + COALESCE(chat_requests, 0) + COALESCE(agent_requests, 0)) AS DOUBLE) / 1000.0, 1) AS tokens_k,
      CAST(SUM(COALESCE(accepted_lines_added, 0)) AS DOUBLE) AS cursor_accepted_loc,
      CAST(SUM(COALESCE(total_lines_added, 0)) AS DOUBLE) AS cursor_total_lines_added
    FROM \`${catalog}\`.source_to_stage.raw_cursor_usage_data
    WHERE usage_date >= '${range.fromDate}'
      AND usage_date <= '${range.toDate}'
      AND email_id IS NOT NULL
    GROUP BY LOWER(TRIM(email_id))
    ORDER BY total_ai_requests DESC
  `;
}

// ── AI commits by tool ──────────────────────────────────────────────────────

export function consumptionLayerAiCommitsQuery(
  catalog: string,
  range: DateRange,
  limit = 20,
  org = DEFAULT_ORG
): string {
  return `
    SELECT
      LOWER(TRIM(github_commit_email)) AS user_email,
      CAST(COUNT(DISTINCT CASE WHEN copilot_commit_flag = 'Y' THEN commit_id END) AS DOUBLE) AS copilot_commits,
      CAST(COUNT(DISTINCT CASE WHEN cursor_commit_flag = 'Y' THEN commit_id END) AS DOUBLE) AS cursor_commits,
      CAST(COUNT(DISTINCT CASE WHEN windsurf_commit_flag = 'Y' THEN commit_id END) AS DOUBLE) AS windsurf_commits,
      CAST(COUNT(DISTINCT CASE WHEN gemini_commit_flag = 'Y' THEN commit_id END) AS DOUBLE) AS gemini_commits,
      CAST(COUNT(DISTINCT commit_id) AS DOUBLE) AS total_commits
    FROM \`${catalog}\`.consumption_layer.commits_prs
    WHERE commit_date >= '${range.fromDate}'
      AND commit_date <= '${range.toDate}'
      AND org_name = '${org}'
      AND github_commit_email IS NOT NULL
      AND LOWER(TRIM(github_commit_email)) LIKE '%@%'
    GROUP BY LOWER(TRIM(github_commit_email))
    ORDER BY total_commits DESC
    LIMIT ${limit}
  `;
}

// ── Jira Issues (resolved) per assignee ─────────────────────────────────────

/**
 * Counts resolved Jira issues per assignee_email.
 * Mirrors ETL logic: latest row per issue_key, status IN DONE_STATUSES.
 * Features shipped = subset where issue_type IN ('Epic', 'Story').
 */
export function jiraIssuesPerAssigneeQuery(
  catalog: string,
  range: DateRange,
  limit = 20
): string {
  return `
    WITH hist_latest AS (
      SELECT
        issue_key, issue_type, issue_status,
        assignee_email, assignee_name,
        COALESCE(issue_resolution_date, issue_updated_date, issue_created_date) AS resolved_date,
        COALESCE(TRY_CAST(story_points AS DOUBLE), 0) AS story_points,
        ROW_NUMBER() OVER (
          PARTITION BY issue_key
          ORDER BY issue_updated_date DESC, issue_resolution_date DESC, issue_created_date DESC
        ) AS rn
      FROM \`${catalog}\`.base_datasets.v_itsm_issues_hist
      WHERE itsm_source = 'jira'
        AND issue_updated_date >= '${range.fromDate}'
        AND issue_updated_date <= '${range.toDate}'
    ),
    resolved AS (
      SELECT *
      FROM hist_latest
      WHERE rn = 1
        AND LOWER(TRIM(issue_status)) IN (
          'done', 'closed', 'resolved', 'product deployment', 'fixed',
          'approved for deploy', 'completed', 'complete',
          'ready for production', 'released'
        )
        AND (
          (assignee_email IS NOT NULL AND TRIM(assignee_email) <> '' AND LOWER(TRIM(assignee_email)) LIKE '%@%')
          OR (assignee_name IS NOT NULL AND TRIM(assignee_name) <> '')
        )
    )
    SELECT
      COALESCE(
        CASE WHEN LOWER(TRIM(assignee_email)) LIKE '%@%' THEN LOWER(TRIM(assignee_email)) ELSE NULL END,
        LOWER(TRIM(assignee_name))
      ) AS assignee_email,
      CAST(COUNT(*) AS DOUBLE) AS issues_resolved,
      CAST(SUM(CASE WHEN LOWER(TRIM(issue_type)) IN ('epic', 'story') THEN 1 ELSE 0 END) AS DOUBLE) AS features_shipped,
      CAST(SUM(story_points) AS DOUBLE) AS total_story_points
    FROM resolved
    GROUP BY COALESCE(
      CASE WHEN LOWER(TRIM(assignee_email)) LIKE '%@%' THEN LOWER(TRIM(assignee_email)) ELSE NULL END,
      LOWER(TRIM(assignee_name))
    )
    ORDER BY issues_resolved DESC
    LIMIT ${limit}
  `;
}

// ── AI-accepted LOC per developer (from commits + cursor) ───────────────────

/**
 * AI-accepted lines of code from consumption_layer.commits_prs.
 * The UI shows this as "LOC (ALL AI)" / "AI-accepted LOC" in Focus Summary.
 * This query returns Cursor-specific accepted LOC from raw_cursor_usage_data.
 */
export function cursorAcceptedLocPerUserQuery(
  catalog: string,
  range: DateRange
): string {
  return `
    SELECT
      LOWER(TRIM(email_id)) AS email,
      CAST(SUM(COALESCE(accepted_lines_added, 0)) AS DOUBLE) AS cursor_accepted_loc,
      CAST(SUM(COALESCE(total_lines_added, 0)) AS DOUBLE) AS cursor_total_loc,
      CAST(SUM(COALESCE(total_tabs_shown, 0)) AS DOUBLE) AS tabs_shown,
      CAST(SUM(COALESCE(total_tabs_accepted, 0)) AS DOUBLE) AS tabs_accepted
    FROM \`${catalog}\`.source_to_stage.raw_cursor_usage_data
    WHERE usage_date >= '${range.fromDate}'
      AND usage_date <= '${range.toDate}'
      AND email_id IS NOT NULL
    GROUP BY LOWER(TRIM(email_id))
    ORDER BY cursor_accepted_loc DESC
  `;
}

// ── Copilot user metrics (interactions + accepted LOC) ──────────────────────

export function copilotUserMetricsQuery(
  catalog: string,
  range: DateRange
): string {
  return `
    WITH rows AS (
      SELECT
        TO_DATE(get_json_object(CAST(report AS STRING), '$.day')) AS usage_day,
        LOWER(TRIM(get_json_object(CAST(report AS STRING), '$.user_login'))) AS user_login,
        COALESCE(TRY_CAST(get_json_object(CAST(report AS STRING), '$.user_initiated_interaction_count') AS DOUBLE), 0) AS user_interactions,
        COALESCE(TRY_CAST(get_json_object(CAST(report AS STRING), '$.loc_added_sum') AS DOUBLE), 0) AS loc_added
      FROM \`${catalog}\`.source_to_stage.raw_github_copilot_28_days_user_metrics_variant_temp
    )
    SELECT
      user_login,
      CAST(SUM(user_interactions) AS DOUBLE) AS copilot_interactions,
      CAST(SUM(loc_added) AS DOUBLE) AS copilot_accepted_loc
    FROM rows
    WHERE usage_day >= '${range.fromDate}' AND usage_day <= '${range.toDate}'
      AND user_login IS NOT NULL AND user_login <> ''
    GROUP BY user_login
    ORDER BY copilot_interactions DESC
  `;
}

// ── Claude user metrics (sessions + tokens) ─────────────────────────────────

export function claudeUserMetricsQuery(
  catalog: string,
  range: DateRange
): string {
  return `
    SELECT
      LOWER(TRIM(email_address)) AS email,
      CAST(SUM(total_sessions) AS DOUBLE) AS claude_sessions,
      CAST(ROUND(SUM(COALESCE(total_input_tokens, 0) + COALESCE(total_output_tokens, 0)) / 1000.0, 1) AS DOUBLE) AS claude_tokens_k,
      CAST(SUM(
        COALESCE(total_edit_tool_accepted, 0)
        + COALESCE(total_write_tool_accepted, 0)
        + COALESCE(total_multi_edit_tool_accepted, 0)
        + COALESCE(total_notebook_edit_tool_accepted, 0)
      ) AS DOUBLE) AS claude_accepted
    FROM \`${catalog}\`.consumption_layer.claude_code_usage_report_agg
    WHERE TO_DATE(date) >= '${range.fromDate}' AND TO_DATE(date) <= '${range.toDate}'
      AND email_address IS NOT NULL
    GROUP BY LOWER(TRIM(email_address))
    ORDER BY claude_tokens_k DESC
  `;
}

// ── AI-Assisted Commits (per-tool breakdown) ────────────────────────────────

/**
 * AI-assisted commits per developer, broken down by tool.
 * The KPI strip shows: SUM(copilot + windsurf + gemini commits) / rateDivisor
 * This query returns per-email totals from consumption_layer.commits_prs flags.
 */
export function aiAssistedCommitsPerUserQuery(
  catalog: string,
  range: DateRange,
  limit = 20,
  org = DEFAULT_ORG
): string {
  return `
    SELECT
      LOWER(TRIM(github_commit_email)) AS author_email,
      CAST(COUNT(DISTINCT CASE WHEN copilot_commit_flag = 'Y' THEN commit_id END) AS DOUBLE) AS copilot_commits,
      CAST(COUNT(DISTINCT CASE WHEN windsurf_commit_flag = 'Y' THEN commit_id END) AS DOUBLE) AS windsurf_commits,
      CAST(COUNT(DISTINCT CASE WHEN gemini_commit_flag = 'Y' THEN commit_id END) AS DOUBLE) AS gemini_commits,
      CAST(
        COUNT(DISTINCT CASE WHEN copilot_commit_flag = 'Y' THEN commit_id END)
        + COUNT(DISTINCT CASE WHEN windsurf_commit_flag = 'Y' THEN commit_id END)
        + COUNT(DISTINCT CASE WHEN gemini_commit_flag = 'Y' THEN commit_id END)
      AS DOUBLE) AS ai_assisted_commits
    FROM \`${catalog}\`.consumption_layer.commits_prs
    WHERE commit_date >= '${range.fromDate}'
      AND commit_date <= '${range.toDate}'
      AND org_name = '${org}'
      AND github_commit_email IS NOT NULL
      AND LOWER(TRIM(github_commit_email)) LIKE '%@%'
      AND (is_merge_commit IS NULL OR is_merge_commit = false OR LOWER(CAST(is_merge_commit AS STRING)) IN ('false', '0', 'no', 'n'))
    GROUP BY LOWER(TRIM(github_commit_email))
    HAVING (
      COUNT(DISTINCT CASE WHEN copilot_commit_flag = 'Y' THEN commit_id END)
      + COUNT(DISTINCT CASE WHEN windsurf_commit_flag = 'Y' THEN commit_id END)
      + COUNT(DISTINCT CASE WHEN gemini_commit_flag = 'Y' THEN commit_id END)
    ) > 0
    ORDER BY ai_assisted_commits DESC
    LIMIT ${limit}
  `;
}

// ── AI Tool Requests (Cursor billing: sub + api + usage requests) ────────────

/**
 * AI Tool Requests per developer from base_datasets.v_cursor_usage_user_level.
 * The KPI strip shows: SUM(costUSD) / rateDivisor where costUSD = sub_requests + api_requests + usage_requests.
 */
export function aiToolRequestsPerUserQuery(
  catalog: string,
  range: DateRange,
  limit = 20
): string {
  return `
    SELECT
      LOWER(TRIM(email_id)) AS email,
      CAST(SUM(
        COALESCE(TRY_CAST(subscription_included_requests AS INT), 0)
        + COALESCE(TRY_CAST(api_key_requests AS INT), 0)
        + COALESCE(TRY_CAST(usage_based_requests AS INT), 0)
      ) AS DOUBLE) AS tool_requests
    FROM \`${catalog}\`.base_datasets.v_cursor_usage_user_level
    WHERE usage_date >= '${range.fromDate}'
      AND usage_date <= '${range.toDate}'
      AND email_id IS NOT NULL
    GROUP BY LOWER(TRIM(email_id))
    ORDER BY tool_requests DESC
    LIMIT ${limit}
  `;
}

// ══════════════════════════════════════════════════════════════════════════════
// ETL/CL LAYER QUERIES — What syncComputeVelocity.js actually reads
//
// These are the queries the ETL backend uses to produce the API/UI values.
// They read from DIFFERENT tables than the consumption_layer raw queries above.
// The divergence between these two sets of queries is the root cause of
// most data mismatches.
// ══════════════════════════════════════════════════════════════════════════════

/**
 * ETL Commits — from raw_github_commits_rest_api (NOT consumption_layer).
 * LOC uses $.stats.additions (single total per commit, not per file extension).
 * This is why LOC shows 30-66% lower in the API compared to CL raw.
 */
export function etlGithubCommitsQuery(catalog: string, range: DateRange): string {
  return `
    -- ETL SOURCE: syncComputeVelocity.js → sharedToolLoader → rawGithubRestApiCommitsQuery
    -- Table: source_to_stage.raw_github_commits_rest_api
    -- LOC: $.stats.additions (single total per commit — NOT per file extension)
    SELECT
      get_json_object(commit_details, '$.sha') AS sha,
      get_json_object(commit_details, '$.author.login') AS author_login,
      get_json_object(commit_details, '$.commit.author.name') AS author_name,
      get_json_object(commit_details, '$.commit.author.email') AS author_email,
      get_json_object(commit_details, '$.commit.author.date') AS author_date,
      TRY_CAST(get_json_object(commit_details, '$.stats.additions') AS INT) AS additions,
      TRY_CAST(get_json_object(commit_details, '$.stats.deletions') AS INT) AS deletions,
      get_json_object(commit_details, '$.commit.message') AS commit_message,
      get_json_object(commit_details, '$.repository.full_name') AS repository,
      org_name
    FROM \`${catalog}\`.source_to_stage.raw_github_commits_rest_api
    WHERE TO_DATE(get_json_object(commit_details, '$.commit.author.date')) >= '${range.fromDate}'
      AND TO_DATE(get_json_object(commit_details, '$.commit.author.date')) <= '${range.toDate}'
    ORDER BY author_date DESC
    LIMIT 20
  `;
}

/**
 * ETL PRs — from raw_github_pull_requests_rest_api_prs (NOT consumption_layer).
 * PR ownership: $.user.login (PR author only).
 * CL links PRs to commits (contributor gets credit), causing the PR count mismatch.
 */
export function etlGithubPrsQuery(catalog: string, range: DateRange): string {
  return `
    -- ETL SOURCE: syncComputeVelocity.js → sharedToolLoader → rawGithubPrsQuery
    -- Table: source_to_stage.raw_github_pull_requests_rest_api_prs
    -- PR attributed to: $.user.login (author only, not contributors)
    -- Cycle Time: (merged_at - created_at) / 3600000 ms→hrs
    SELECT
      CAST(get_json_object(pull_requests, '$.id') AS STRING) AS pr_id,
      get_json_object(pull_requests, '$.user.login') AS user_login,
      get_json_object(pull_requests, '$.created_at') AS created_at,
      get_json_object(pull_requests, '$.merged_at') AS merged_at,
      get_json_object(pull_requests, '$.merge_commit_sha') AS merge_commit_sha,
      get_json_object(pull_requests, '$.base.repo.full_name') AS repository,
      TRY_CAST(get_json_object(pull_requests, '$.additions') AS INT) AS additions,
      TRY_CAST(get_json_object(pull_requests, '$.deletions') AS INT) AS deletions,
      owner
    FROM \`${catalog}\`.source_to_stage.raw_github_pull_requests_rest_api_prs
    WHERE (
      (get_json_object(pull_requests, '$.merged_at') IS NOT NULL
        AND TO_DATE(get_json_object(pull_requests, '$.merged_at')) >= '${range.fromDate}'
        AND TO_DATE(get_json_object(pull_requests, '$.merged_at')) <= '${range.toDate}')
    )
    LIMIT 20
  `;
}

/**
 * ETL Jira Issues — from v_itsm_issues_hist + v_itsm_issues_current.
 * Assignee resolved via multi-strategy: direct email → JIRA_NAME_OVERRIDES
 * → nameToEmail → loginToEmail → first-name-only fallback.
 */
export function etlJiraIssuesQuery(catalog: string, range: DateRange): string {
  return `
    -- ETL SOURCE: syncComputeVelocity.js → jiraIssuesQuery
    -- Tables: base_datasets.v_itsm_issues_hist + v_itsm_issues_current
    -- Assignee: multi-strategy resolution (email, name overrides, name→email maps)
    -- Done statuses: done, closed, resolved, product deployment, fixed, etc.
    WITH hist_latest AS (
      SELECT
        issue_key, issue_type, issue_status, issue_priority,
        assignee_name, assignee_email,
        story_points,
        issue_created_date, issue_resolution_date, issue_updated_date,
        ROW_NUMBER() OVER (
          PARTITION BY issue_key
          ORDER BY issue_updated_date DESC, issue_resolution_date DESC, issue_created_date DESC
        ) AS rn
      FROM \`${catalog}\`.base_datasets.v_itsm_issues_hist
      WHERE itsm_source = 'jira'
        AND issue_updated_date >= '${range.fromDate}'
        AND issue_updated_date <= '${range.toDate}'
    ),
    current_jira AS (
      SELECT issue_key,
             issue_type AS current_issue_type,
             issue_status AS current_issue_status
      FROM \`${catalog}\`.base_datasets.v_itsm_issues_current
      WHERE itsm_source = 'jira'
    )
    SELECT
      h.issue_key,
      COALESCE(c.current_issue_type, h.issue_type) AS issue_type,
      COALESCE(c.current_issue_status, h.issue_status) AS issue_status,
      h.assignee_name, h.assignee_email,
      CAST(h.story_points AS DOUBLE) AS story_points,
      h.issue_created_date, h.issue_resolution_date, h.issue_updated_date
    FROM hist_latest h
    LEFT JOIN current_jira c ON c.issue_key = h.issue_key
    WHERE h.rn = 1
    ORDER BY h.issue_updated_date DESC
    LIMIT 20
  `;
}

/**
 * ETL Cursor Usage — same table as our raw query, but ETL processes row-by-row
 * with identity resolution (loginToEmail, nameToEmail, email alias merging).
 * tokensK = Math.round(totalRequests / 1000) where totalRequests = composer + chat + agent
 */
export function etlCursorUsageQuery(catalog: string, range: DateRange): string {
  return `
    -- ETL SOURCE: syncComputeVelocity.js → cursorUsageQuery
    -- Table: source_to_stage.raw_cursor_usage_data
    -- Processing: row-by-row aggregation with identity merge (loginToEmail, nameToEmail)
    -- tokensK = Math.round((composer + chat + agent) / 1000) per dev per month
    SELECT usage_date, email_id, active_flag,
           total_lines_added, total_lines_deleted,
           accepted_lines_added, accepted_lines_deleted,
           total_tabs_shown, total_tabs_accepted,
           composer_requests, chat_requests, agent_requests,
           org_name
    FROM \`${catalog}\`.source_to_stage.raw_cursor_usage_data
    WHERE usage_date >= '${range.fromDate}' AND usage_date <= '${range.toDate}'
      AND email_id IS NOT NULL
    ORDER BY email_id, usage_date
    LIMIT 20
  `;
}

/**
 * ETL Cursor Billing — same table as our raw query.
 * ETL sums (sub_requests + api_requests + usage_requests) → costUSD per dev per month.
 */
export function etlCursorBillingQuery(catalog: string, range: DateRange): string {
  return `
    -- ETL SOURCE: syncComputeVelocity.js → cursorBillingQuery
    -- Table: base_datasets.v_cursor_usage_user_level
    -- Processing: SUM(sub + api + usage requests) per email per month, identity-merged
    SELECT usage_date, email_id,
           TRY_CAST(subscription_included_requests AS INT) AS sub_requests,
           TRY_CAST(api_key_requests AS INT) AS api_requests,
           TRY_CAST(usage_based_requests AS INT) AS usage_requests
    FROM \`${catalog}\`.base_datasets.v_cursor_usage_user_level
    WHERE usage_date >= '${range.fromDate}' AND usage_date <= '${range.toDate}'
      AND email_id IS NOT NULL
    LIMIT 20
  `;
}

/**
 * ETL Copilot User Metrics — same table, but ETL processes per-day per-user
 * with Bitbucket emp-id prefix matching for identity resolution.
 */
export function etlCopilotUserMetricsQuery(catalog: string, range: DateRange): string {
  return `
    -- ETL SOURCE: syncComputeVelocity.js → copilotUserMetricsVariantPrimaryQuery
    -- Table: source_to_stage.raw_github_copilot_28_days_user_metrics_variant_temp
    -- Identity: user_login → BB emp-id prefix match → loginToEmail → nameToEmail
    WITH rows AS (
      SELECT
        TO_DATE(get_json_object(CAST(report AS STRING), '$.day')) AS usage_day,
        DATE_FORMAT(TO_DATE(get_json_object(CAST(report AS STRING), '$.day')), 'yyyy-MM') AS month_key,
        LOWER(TRIM(get_json_object(CAST(report AS STRING), '$.user_login'))) AS user_login,
        COALESCE(TRY_CAST(get_json_object(CAST(report AS STRING), '$.user_initiated_interaction_count') AS DOUBLE), 0) AS user_interactions,
        COALESCE(TRY_CAST(get_json_object(CAST(report AS STRING), '$.loc_added_sum') AS DOUBLE), 0) AS loc_added
      FROM \`${catalog}\`.source_to_stage.raw_github_copilot_28_days_user_metrics_variant_temp
    )
    SELECT month_key, user_login,
           SUM(user_interactions) AS copilot_interactions,
           SUM(loc_added) AS copilot_accepted_loc
    FROM rows
    WHERE usage_day >= '${range.fromDate}' AND usage_day <= '${range.toDate}'
      AND user_login IS NOT NULL AND user_login <> ''
    GROUP BY month_key, user_login
    ORDER BY copilot_interactions DESC
    LIMIT 20
  `;
}

/**
 * ETL Claude User Monthly — same table but grouped by month_key for monthly bucketing.
 * claudeTokensK = ROUND(total_tokens / 1000, 1) — stored separately from tokensK.
 */
export function etlClaudeMonthlyQuery(catalog: string, range: DateRange): string {
  return `
    -- ETL SOURCE: syncComputeVelocity.js → claudeUserMonthlyQuery
    -- Table: consumption_layer.claude_code_usage_report_agg
    -- claudeTokensK = ROUND(total_tokens / 1000) — NOT merged into tokensK
    SELECT DATE_FORMAT(TO_DATE(date), 'yyyy-MM') AS month_key,
           LOWER(TRIM(email_address)) AS email,
           SUM(total_sessions) AS sessions,
           SUM(COALESCE(total_input_tokens, 0) + COALESCE(total_output_tokens, 0)) AS total_tokens,
           SUM(
             COALESCE(total_edit_tool_accepted, 0)
             + COALESCE(total_write_tool_accepted, 0)
             + COALESCE(total_multi_edit_tool_accepted, 0)
             + COALESCE(total_notebook_edit_tool_accepted, 0)
           ) AS tool_accepted
    FROM \`${catalog}\`.consumption_layer.claude_code_usage_report_agg
    WHERE TO_DATE(date) >= '${range.fromDate}' AND TO_DATE(date) <= '${range.toDate}'
      AND email_address IS NOT NULL
    GROUP BY month_key, email
    ORDER BY email, month_key
  `;
}

/**
 * ETL Windsurf Sessions — per-user cascade sessions from raw table.
 */
export function etlWindsurfMonthlyQuery(catalog: string, range: DateRange): string {
  return `
    -- ETL SOURCE: syncComputeVelocity.js → windsurfUserCascadeMonthlyQuery
    -- Table: source_to_stage.raw_windsurf_user_cascade_analytics
    SELECT DATE_FORMAT(DATE(start_timestamp), 'yyyy-MM') AS month_key,
           LOWER(TRIM(user_name)) AS user_name,
           COUNT(*) AS cascade_sessions
    FROM \`${catalog}\`.source_to_stage.raw_windsurf_user_cascade_analytics
    WHERE start_timestamp >= '${range.fromDate}' AND start_timestamp <= '${range.toDate}'
      AND user_name IS NOT NULL
    GROUP BY month_key, user_name
    ORDER BY user_name, month_key
  `;
}

/**
 * ETL Gemini Interactions — per-user interaction count from raw table.
 */
export function etlGeminiMonthlyQuery(catalog: string, range: DateRange): string {
  return `
    -- ETL SOURCE: syncComputeVelocity.js → geminiUserMonthlyQuery
    -- Table: source_to_stage.raw_gemini_usage_data
    SELECT DATE_FORMAT(DATE(usage_datetime), 'yyyy-MM') AS month_key,
           LOWER(TRIM(user_id)) AS user_id,
           COUNT(*) AS interaction_count
    FROM \`${catalog}\`.source_to_stage.raw_gemini_usage_data
    WHERE usage_datetime >= '${range.fromDate}' AND usage_datetime <= '${range.toDate}'
      AND user_id IS NOT NULL
    GROUP BY month_key, user_id
    ORDER BY user_id, month_key
  `;
}

/**
 * ETL AI Commit Flags — same table (consumption_layer.commits_prs) but grouped by month.
 * Dynamic columns probed via INFORMATION_SCHEMA (copilot_commit_flag, windsurf_commit_flag, etc.)
 */
export function etlAiCommitsByToolQuery(catalog: string, range: DateRange, org = DEFAULT_ORG): string {
  return `
    -- ETL SOURCE: syncComputeVelocity.js → aiCommitsByToolQuery
    -- Table: consumption_layer.commits_prs (same as validation query)
    -- Flags probed dynamically: copilot_commit_flag, windsurf_commit_flag, gemini_commit_flag, cursor_commit_flag
    SELECT DATE_FORMAT(commit_date, 'yyyy-MM') AS month_key,
           LOWER(TRIM(github_commit_email)) AS user_email,
           COUNT(DISTINCT CASE WHEN copilot_commit_flag = 'Y' THEN commit_id END) AS copilot_commits,
           COUNT(DISTINCT CASE WHEN windsurf_commit_flag = 'Y' THEN commit_id END) AS windsurf_commits,
           COUNT(DISTINCT CASE WHEN gemini_commit_flag = 'Y' THEN commit_id END) AS gemini_commits
    FROM \`${catalog}\`.consumption_layer.commits_prs
    WHERE commit_date >= '${range.fromDate}' AND commit_date <= '${range.toDate}'
      AND org_name = '${org}'
      AND github_commit_email IS NOT NULL
      AND (copilot_commit_flag = 'Y' OR windsurf_commit_flag = 'Y' OR gemini_commit_flag = 'Y')
    GROUP BY month_key, user_email
    ORDER BY user_email, month_key
  `;
}

// ── Table metadata ──────────────────────────────────────────────────────────

export function tableRowCountQuery(catalog: string, schema: string, table: string): string {
  return `SELECT COUNT(*) AS cnt FROM \`${catalog}\`.${schema}.${table}`;
}
