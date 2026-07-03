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

// ── Table metadata ──────────────────────────────────────────────────────────

export function tableRowCountQuery(catalog: string, schema: string, table: string): string {
  return `SELECT COUNT(*) AS cnt FROM \`${catalog}\`.${schema}.${table}`;
}
