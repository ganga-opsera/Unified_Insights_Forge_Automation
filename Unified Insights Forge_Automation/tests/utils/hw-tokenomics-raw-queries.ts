/**
 * Honeywell Sandbox — Tokenomics Raw SQL Queries (CORRECTED)
 *
 * Schema corrections vs HONEYWELL_TOKENOMICS_TABLES.md:
 *   1. raw_github_pull_requests_rest_api → DOES NOT EXIST
 *      → Use consumption_layer.commits_prs for PR metrics
 *   2. commits_prs.copilot_flag → DOES NOT EXIST
 *      → ai_tool is ARRAY<STRING>, use array_contains() / SIZE()
 *      → Individual flags: copilot_commit_flag, cursor_commit_flag, etc.
 *   3. v_itsm_issues_hist.status → DOES NOT EXIST
 *      → Use issue_status column
 *   4. raw_github_teams_members.login → DOES NOT EXIST
 *      → Use assignee_login column
 *   5. v_cursor_billing → TABLE DOES NOT EXIST
 *
 * Catalog: honeywell_prod
 * Toolchain: GitHub + Jira + Copilot (no Bitbucket)
 */

const CATALOG = 'honeywell_prod';

export function tableRowCountsQuery(fromDate: string, toDate: string): string {
  return `
    SELECT 'source_to_stage.raw_github_commits_rest_api' AS tbl, COUNT(*) AS rows
    FROM ${CATALOG}.source_to_stage.raw_github_commits_rest_api
    UNION ALL
    SELECT 'source_to_stage.raw_github_teams_members', COUNT(*)
    FROM ${CATALOG}.source_to_stage.raw_github_teams_members
    UNION ALL
    SELECT 'source_to_stage.raw_github_copilot_28_days_user_metrics_variant_temp', COUNT(*)
    FROM ${CATALOG}.source_to_stage.raw_github_copilot_28_days_user_metrics_variant_temp
    UNION ALL
    SELECT 'base_datasets.v_itsm_issues_hist', COUNT(*)
    FROM ${CATALOG}.base_datasets.v_itsm_issues_hist
    UNION ALL
    SELECT 'base_datasets.v_itsm_issues_current', COUNT(*)
    FROM ${CATALOG}.base_datasets.v_itsm_issues_current
    UNION ALL
    SELECT 'consumption_layer.commits_prs', COUNT(*)
    FROM ${CATALOG}.consumption_layer.commits_prs
  `;
}

export function commitsQuery(fromDate: string, toDate: string): string {
  return `
    SELECT
      COUNT(*) AS total_rows,
      COUNT(DISTINCT get_json_object(CAST(commit_details AS STRING), '$.sha')) AS distinct_commits
    FROM ${CATALOG}.source_to_stage.raw_github_commits_rest_api
    WHERE get_json_object(CAST(commit_details AS STRING), '$.commit.author.date')
      BETWEEN '${fromDate}' AND '${toDate}'
  `;
}

export function commitsExcludingMergesQuery(fromDate: string, toDate: string): string {
  return `
    SELECT COUNT(DISTINCT get_json_object(CAST(commit_details AS STRING), '$.sha')) AS non_merge_commits
    FROM ${CATALOG}.source_to_stage.raw_github_commits_rest_api
    WHERE get_json_object(CAST(commit_details AS STRING), '$.commit.author.date')
      BETWEEN '${fromDate}' AND '${toDate}'
      AND LOWER(get_json_object(CAST(commit_details AS STRING), '$.commit.message'))
        NOT LIKE '%merge pull request%'
      AND LOWER(get_json_object(CAST(commit_details AS STRING), '$.commit.message'))
        NOT LIKE '%merge branch%'
  `;
}

export function commitsFromConsumptionLayerQuery(fromDate: string, toDate: string): string {
  return `
    SELECT
      COUNT(DISTINCT commit_id) AS cl_distinct_commits,
      COUNT(DISTINCT CASE WHEN is_merge_commit = false THEN commit_id END) AS cl_non_merge_commits,
      COUNT(DISTINCT CASE WHEN is_bot_commit = false AND is_merge_commit = false THEN commit_id END) AS cl_human_non_merge
    FROM ${CATALOG}.consumption_layer.commits_prs
    WHERE commit_date BETWEEN '${fromDate}' AND '${toDate}'
  `;
}

export function prsMergedQuery(fromDate: string, toDate: string): string {
  return `
    SELECT
      COUNT(DISTINCT pr_id) AS total_prs,
      COUNT(DISTINCT CASE WHEN merge_status = true THEN pr_id END) AS merged_prs,
      COUNT(DISTINCT CASE WHEN pr_merged_date IS NOT NULL THEN pr_id END) AS merged_with_date
    FROM ${CATALOG}.consumption_layer.commits_prs
    WHERE pr_merged_date BETWEEN '${fromDate}' AND '${toDate}'
       OR (pr_closed_date BETWEEN '${fromDate}' AND '${toDate}' AND merge_status = true)
  `;
}

export function prCycleTimeQuery(fromDate: string, toDate: string): string {
  return `
    WITH merged_prs AS (
      SELECT
        pr_id,
        MIN(pr_created_datetime) AS created_at,
        MIN(pr_merged_datetime) AS merged_at
      FROM ${CATALOG}.consumption_layer.commits_prs
      WHERE merge_status = true
        AND pr_merged_date BETWEEN '${fromDate}' AND '${toDate}'
        AND pr_created_datetime IS NOT NULL
        AND pr_merged_datetime IS NOT NULL
      GROUP BY pr_id
    )
    SELECT
      COUNT(*) AS merged_pr_count,
      ROUND(AVG(
        (UNIX_TIMESTAMP(merged_at) - UNIX_TIMESTAMP(created_at)) / 3600.0
      ), 2) AS avg_cycle_time_hours,
      ROUND(PERCENTILE_APPROX(
        (UNIX_TIMESTAMP(merged_at) - UNIX_TIMESTAMP(created_at)) / 3600.0, 0.5
      ), 2) AS median_cycle_time_hours
    FROM merged_prs
    WHERE (UNIX_TIMESTAMP(merged_at) - UNIX_TIMESTAMP(created_at)) > 0
  `;
}

export function copilotAggregateMetricsQuery(fromDate: string, toDate: string): string {
  return `
    SELECT
      COUNT(*) AS total_records,
      COUNT(DISTINCT get_json_object(CAST(report AS STRING), '$.user_login')) AS distinct_users,
      SUM(COALESCE(TRY_CAST(get_json_object(CAST(report AS STRING), '$.code_generation_activity_count') AS BIGINT), 0)) AS total_code_gen,
      SUM(COALESCE(TRY_CAST(get_json_object(CAST(report AS STRING), '$.code_acceptance_activity_count') AS BIGINT), 0)) AS total_code_accept,
      SUM(COALESCE(TRY_CAST(get_json_object(CAST(report AS STRING), '$.loc_added_sum') AS BIGINT), 0)) AS total_loc_added,
      SUM(COALESCE(TRY_CAST(get_json_object(CAST(report AS STRING), '$.loc_deleted_sum') AS BIGINT), 0)) AS total_loc_deleted,
      SUM(COALESCE(TRY_CAST(get_json_object(CAST(report AS STRING), '$.loc_suggested_to_add_sum') AS BIGINT), 0)) AS total_loc_suggested_add,
      SUM(COALESCE(TRY_CAST(get_json_object(CAST(report AS STRING), '$.loc_suggested_to_delete_sum') AS BIGINT), 0)) AS total_loc_suggested_del
    FROM ${CATALOG}.source_to_stage.raw_github_copilot_28_days_user_metrics_variant_temp
    WHERE get_json_object(CAST(report AS STRING), '$.day')
      BETWEEN '${fromDate}' AND '${toDate}'
  `;
}

/**
 * AI-Assisted Commits — uses individual flag columns + ai_tool ARRAY<STRING>
 * ai_tool values: [] (empty) or ['github copilot']
 */
export function aiAssistedCommitsQuery(fromDate: string, toDate: string): string {
  return `
    SELECT
      COUNT(DISTINCT commit_id) AS total_commits,
      COUNT(DISTINCT CASE WHEN copilot_commit_flag = 'Y' THEN commit_id END) AS copilot_flagged,
      COUNT(DISTINCT CASE WHEN cursor_commit_flag = 'Y' THEN commit_id END) AS cursor_flagged,
      COUNT(DISTINCT CASE WHEN windsurf_commit_flag = 'Y' THEN commit_id END) AS windsurf_flagged,
      COUNT(DISTINCT CASE WHEN cody_commit_flag = 'Y' THEN commit_id END) AS cody_flagged,
      COUNT(DISTINCT CASE WHEN duo_commit_flag = 'Y' THEN commit_id END) AS duo_flagged,
      COUNT(DISTINCT CASE WHEN array_contains(ai_tool, 'github copilot') THEN commit_id END) AS ai_tool_copilot,
      COUNT(DISTINCT CASE WHEN SIZE(ai_tool) > 0 THEN commit_id END) AS any_ai_tool,
      COUNT(DISTINCT CASE
        WHEN copilot_commit_flag = 'Y' OR cursor_commit_flag = 'Y'
          OR windsurf_commit_flag = 'Y' OR cody_commit_flag = 'Y'
          OR duo_commit_flag = 'Y' OR SIZE(ai_tool) > 0
        THEN commit_id END) AS any_ai_combined
    FROM ${CATALOG}.consumption_layer.commits_prs
    WHERE commit_date BETWEEN '${fromDate}' AND '${toDate}'
  `;
}

/**
 * Jira Issues — uses issue_status (not "status")
 * Date columns: issue_created (timestamp), issue_updated (timestamp), issue_resolution_date (timestamp)
 */
export function jiraIssuesQuery(fromDate: string, toDate: string): string {
  return `
    WITH hist_latest AS (
      SELECT
        issue_key, issue_type, issue_status,
        assignee_email,
        COALESCE(issue_resolution_date, issue_updated, issue_created) AS resolved_date,
        COALESCE(TRY_CAST(story_points AS DOUBLE), 0) AS story_pts,
        ROW_NUMBER() OVER (
          PARTITION BY issue_key
          ORDER BY issue_updated DESC, issue_resolution_date DESC, issue_created DESC
        ) AS rn
      FROM ${CATALOG}.base_datasets.v_itsm_issues_hist
    ),
    resolved AS (
      SELECT *
      FROM hist_latest
      WHERE rn = 1
        AND LOWER(TRIM(issue_status)) IN (
          'done', 'closed', 'resolved', 'fixed', 'verified',
          'accepted', 'solved', 'completed', 'complete',
          'ready for production', 'released', 'product deployment',
          'approved for deploy'
        )
        AND resolved_date BETWEEN '${fromDate}' AND '${toDate}'
    )
    SELECT
      COUNT(*) AS issues_resolved,
      SUM(CASE WHEN LOWER(TRIM(issue_type)) IN ('epic', 'story') THEN 1 ELSE 0 END) AS features_shipped,
      SUM(story_pts) AS total_story_points
    FROM resolved
  `;
}

export function developerCountPerSourceQuery(): string {
  return `
    SELECT 'GitHub Commits (author email)' AS source,
      COUNT(DISTINCT LOWER(TRIM(get_json_object(CAST(commit_details AS STRING), '$.commit.author.email')))) AS devs
    FROM ${CATALOG}.source_to_stage.raw_github_commits_rest_api
    UNION ALL
    SELECT 'GitHub Teams Members (assignee_login)',
      COUNT(DISTINCT LOWER(TRIM(assignee_login)))
    FROM ${CATALOG}.source_to_stage.raw_github_teams_members
    UNION ALL
    SELECT 'Copilot (user_login)',
      COUNT(DISTINCT LOWER(TRIM(get_json_object(CAST(report AS STRING), '$.user_login'))))
    FROM ${CATALOG}.source_to_stage.raw_github_copilot_28_days_user_metrics_variant_temp
    UNION ALL
    SELECT 'Jira (assignee_email)',
      COUNT(DISTINCT LOWER(TRIM(assignee_email)))
    FROM ${CATALOG}.base_datasets.v_itsm_issues_hist
    UNION ALL
    SELECT 'CL commits_prs (github_handle)',
      COUNT(DISTINCT LOWER(TRIM(github_handle)))
    FROM ${CATALOG}.consumption_layer.commits_prs
  `;
}

/**
 * Copilot Identity Mapping — assignee_login (not "login") in teams_members
 */
export function copilotIdentityMappingQuery(): string {
  return `
    WITH copilot_users AS (
      SELECT DISTINCT
        LOWER(TRIM(get_json_object(CAST(report AS STRING), '$.user_login'))) AS user_login
      FROM ${CATALOG}.source_to_stage.raw_github_copilot_28_days_user_metrics_variant_temp
    )
    SELECT
      COUNT(*) AS total_copilot_users,
      SUM(CASE WHEN m.assignee_login IS NOT NULL THEN 1 ELSE 0 END) AS mapped_to_team,
      SUM(CASE WHEN m.assignee_login IS NULL THEN 1 ELSE 0 END) AS unmapped
    FROM copilot_users c
    LEFT JOIN (
      SELECT DISTINCT LOWER(TRIM(assignee_login)) AS assignee_login
      FROM ${CATALOG}.source_to_stage.raw_github_teams_members
    ) m ON c.user_login = m.assignee_login
  `;
}

export function consumptionLayerSummaryQuery(fromDate: string, toDate: string): string {
  return `
    SELECT
      COUNT(DISTINCT commit_id) AS distinct_commits,
      COUNT(DISTINCT CASE WHEN merge_status = true THEN pr_id END) AS distinct_merged_prs,
      COUNT(DISTINCT CASE WHEN array_contains(ai_tool, 'github copilot') THEN commit_id END) AS copilot_ai_tool,
      COUNT(DISTINCT CASE WHEN copilot_commit_flag = 'Y' THEN commit_id END) AS copilot_flag_y,
      COUNT(DISTINCT CASE WHEN SIZE(ai_tool) > 0 THEN commit_id END) AS any_ai_tool
    FROM ${CATALOG}.consumption_layer.commits_prs
    WHERE commit_date BETWEEN '${fromDate}' AND '${toDate}'
  `;
}

export function copilotJsonSampleQuery(): string {
  return `
    SELECT CAST(report AS STRING) AS raw_json
    FROM ${CATALOG}.source_to_stage.raw_github_copilot_28_days_user_metrics_variant_temp
    LIMIT 1
  `;
}
