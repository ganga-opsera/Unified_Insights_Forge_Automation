/**
 * Raw Databricks SQL queries for DVI (Developer Velocity Index) data validation.
 *
 * DVI dimensions:
 *   1. Velocity  — PR cycle time (hours, open → merge)
 *   2. Quality   — Sonar resolution / defect leakage
 *   3. Security  — Sonar gate pass rate / GHA security workflows
 *   4. Throughput — Merged PRs, commits, story points
 *   5. Impact    — Deploy count (Opsera pipelines + GHA runs)
 *
 * ETL source: syncDvi.js → MongoDB (vf_dvi) → API /api/v1/databricks/dvi
 */

export type DateRange = {
  fromDate: string;
  toDate: string;
};

const DEFAULT_ORG = 'OpseraEngineering';

// ── Velocity: PR Cycle Time ─────────────────────────────────────────────────

/**
 * Median PR cycle hours (created → merged) per developer.
 * ETL uses raw_github_pull_requests_rest_api_prs ($.user.login as author).
 */
export function prCycleTimeQuery(catalog: string, range: DateRange, limit = 20): string {
  return `
    SELECT
      LOWER(TRIM(get_json_object(pull_requests, '$.user.login'))) AS author_login,
      COUNT(*) AS prs_merged,
      ROUND(AVG(
        (UNIX_TIMESTAMP(TO_TIMESTAMP(get_json_object(pull_requests, '$.merged_at')))
         - UNIX_TIMESTAMP(TO_TIMESTAMP(get_json_object(pull_requests, '$.created_at')))) / 3600.0
      ), 2) AS avg_cycle_hours,
      ROUND(PERCENTILE_APPROX(
        (UNIX_TIMESTAMP(TO_TIMESTAMP(get_json_object(pull_requests, '$.merged_at')))
         - UNIX_TIMESTAMP(TO_TIMESTAMP(get_json_object(pull_requests, '$.created_at')))) / 3600.0,
        0.5
      ), 2) AS median_cycle_hours
    FROM \`${catalog}\`.source_to_stage.raw_github_pull_requests_rest_api_prs
    WHERE get_json_object(pull_requests, '$.merged_at') IS NOT NULL
      AND TO_DATE(get_json_object(pull_requests, '$.merged_at')) >= '${range.fromDate}'
      AND TO_DATE(get_json_object(pull_requests, '$.merged_at')) <= '${range.toDate}'
      AND get_json_object(pull_requests, '$.user.login') IS NOT NULL
    GROUP BY LOWER(TRIM(get_json_object(pull_requests, '$.user.login')))
    HAVING prs_merged > 0
    ORDER BY prs_merged DESC
    LIMIT ${limit}
  `;
}

/**
 * Overall org-level PR cycle time (median across all merged PRs).
 * Used for the DVI snapshot velocity dimension.
 */
export function orgPrCycleTimeQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      COUNT(*) AS total_prs_merged,
      ROUND(AVG(
        (UNIX_TIMESTAMP(TO_TIMESTAMP(get_json_object(pull_requests, '$.merged_at')))
         - UNIX_TIMESTAMP(TO_TIMESTAMP(get_json_object(pull_requests, '$.created_at')))) / 3600.0
      ), 2) AS avg_cycle_hours,
      ROUND(PERCENTILE_APPROX(
        (UNIX_TIMESTAMP(TO_TIMESTAMP(get_json_object(pull_requests, '$.merged_at')))
         - UNIX_TIMESTAMP(TO_TIMESTAMP(get_json_object(pull_requests, '$.created_at')))) / 3600.0,
        0.5
      ), 2) AS median_cycle_hours
    FROM \`${catalog}\`.source_to_stage.raw_github_pull_requests_rest_api_prs
    WHERE get_json_object(pull_requests, '$.merged_at') IS NOT NULL
      AND TO_DATE(get_json_object(pull_requests, '$.merged_at')) >= '${range.fromDate}'
      AND TO_DATE(get_json_object(pull_requests, '$.merged_at')) <= '${range.toDate}'
  `;
}

// ── Quality: Sonar Resolution / Gate Pass Rate ──────────────────────────────

/**
 * SonarQube quality gate pass rate across all projects.
 * ETL uses raw_sonar_metric_split_data_branchwise for gate status.
 */
export function sonarQualityGateQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      COUNT(*) AS total_analyses,
      SUM(CASE WHEN UPPER(TRIM(quality_gate_status)) = 'OK' THEN 1 ELSE 0 END) AS passed,
      ROUND(
        SUM(CASE WHEN UPPER(TRIM(quality_gate_status)) = 'OK' THEN 1 ELSE 0 END) * 100.0 / NULLIF(COUNT(*), 0),
        2
      ) AS pass_rate_pct
    FROM \`${catalog}\`.source_to_stage.raw_sonar_metric_split_data_branchwise
    WHERE created_at IS NOT NULL
      AND TO_DATE(created_at) >= '${range.fromDate}'
      AND TO_DATE(created_at) <= '${range.toDate}'
      AND quality_gate_status IS NOT NULL
  `;
}

/**
 * Sonar issue resolution — used for quality dimension when asp_sonar_issues available.
 */
export function sonarIssueResolutionQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      LOWER(TRIM(author)) AS author,
      COUNT(*) AS total_issues,
      SUM(CASE WHEN LOWER(TRIM(status)) IN ('resolved', 'closed', 'fixed') THEN 1 ELSE 0 END) AS resolved_issues,
      ROUND(
        SUM(CASE WHEN LOWER(TRIM(status)) IN ('resolved', 'closed', 'fixed') THEN 1 ELSE 0 END) * 100.0 / NULLIF(COUNT(*), 0),
        2
      ) AS resolution_rate_pct
    FROM \`${catalog}\`.base_datasets.asp_sonar_issues
    WHERE creation_date IS NOT NULL
      AND TO_DATE(creation_date) >= '${range.fromDate}'
      AND TO_DATE(creation_date) <= '${range.toDate}'
      AND author IS NOT NULL
    GROUP BY LOWER(TRIM(author))
    ORDER BY total_issues DESC
    LIMIT 20
  `;
}

// ── Security: Scan Pass Rate ────────────────────────────────────────────────

/**
 * Security gate pass rate from SonarQube metrics.
 * ETL priority: asp_sonar_issues → sonarqube gates → GHA security workflows.
 */
export function sonarSecurityGateQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      COUNT(*) AS total_scans,
      SUM(CASE WHEN UPPER(TRIM(quality_gate_status)) = 'OK' THEN 1 ELSE 0 END) AS passed,
      ROUND(
        SUM(CASE WHEN UPPER(TRIM(quality_gate_status)) = 'OK' THEN 1 ELSE 0 END) * 100.0 / NULLIF(COUNT(*), 0),
        2
      ) AS security_pass_rate_pct,
      SUM(COALESCE(TRY_CAST(security_rating AS INT), 0)) AS total_security_rating
    FROM \`${catalog}\`.source_to_stage.raw_sonar_metric_split_data_branchwise
    WHERE created_at IS NOT NULL
      AND TO_DATE(created_at) >= '${range.fromDate}'
      AND TO_DATE(created_at) <= '${range.toDate}'
      AND quality_gate_status IS NOT NULL
  `;
}

/**
 * GHA security-named workflows pass rate (fallback for security dimension).
 */
export function ghaSecurityWorkflowsQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      COUNT(*) AS total_runs,
      SUM(CASE WHEN LOWER(TRIM(conclusion)) = 'success' THEN 1 ELSE 0 END) AS passed_runs,
      ROUND(
        SUM(CASE WHEN LOWER(TRIM(conclusion)) = 'success' THEN 1 ELSE 0 END) * 100.0 / NULLIF(COUNT(*), 0),
        2
      ) AS pass_rate_pct
    FROM \`${catalog}\`.source_to_stage.github_actions_runs_rest_api
    WHERE created_at IS NOT NULL
      AND TO_DATE(created_at) >= '${range.fromDate}'
      AND TO_DATE(created_at) <= '${range.toDate}'
      AND (
        LOWER(name) LIKE '%security%'
        OR LOWER(name) LIKE '%sast%'
        OR LOWER(name) LIKE '%dast%'
        OR LOWER(name) LIKE '%vulnerability%'
        OR LOWER(name) LIKE '%scan%'
      )
  `;
}

// ── Throughput: PRs Merged / Commits / Story Points ─────────────────────────

/**
 * Throughput: merged PRs count from raw PR table.
 */
export function throughputPrsQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      LOWER(TRIM(get_json_object(pull_requests, '$.user.login'))) AS author_login,
      COUNT(*) AS prs_merged
    FROM \`${catalog}\`.source_to_stage.raw_github_pull_requests_rest_api_prs
    WHERE get_json_object(pull_requests, '$.merged_at') IS NOT NULL
      AND TO_DATE(get_json_object(pull_requests, '$.merged_at')) >= '${range.fromDate}'
      AND TO_DATE(get_json_object(pull_requests, '$.merged_at')) <= '${range.toDate}'
      AND get_json_object(pull_requests, '$.user.login') IS NOT NULL
    GROUP BY LOWER(TRIM(get_json_object(pull_requests, '$.user.login')))
    ORDER BY prs_merged DESC
    LIMIT 20
  `;
}

/**
 * Throughput: commits from raw GitHub commits.
 */
export function throughputCommitsQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      LOWER(TRIM(get_json_object(commit_details, '$.commit.author.email'))) AS author_email,
      COUNT(DISTINCT get_json_object(commit_details, '$.sha')) AS total_commits
    FROM \`${catalog}\`.source_to_stage.raw_github_commits_rest_api
    WHERE TO_DATE(get_json_object(commit_details, '$.commit.author.date')) >= '${range.fromDate}'
      AND TO_DATE(get_json_object(commit_details, '$.commit.author.date')) <= '${range.toDate}'
      AND get_json_object(commit_details, '$.commit.author.email') IS NOT NULL
    GROUP BY LOWER(TRIM(get_json_object(commit_details, '$.commit.author.email')))
    ORDER BY total_commits DESC
    LIMIT 20
  `;
}

/**
 * Throughput: story points per sprint from Jira.
 */
export function storyPointsPerSprintQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      sprint_name, sprint_state,
      sprint_start_date, sprint_complete_date,
      COUNT(DISTINCT issue_key) AS total_issues,
      SUM(CAST(COALESCE(story_points, 0) AS DOUBLE)) AS total_story_points,
      SUM(CASE WHEN LOWER(TRIM(issue_status)) IN ('done', 'closed', 'resolved', 'product deployment')
          THEN CAST(COALESCE(story_points, 0) AS DOUBLE) ELSE 0 END) AS completed_story_points
    FROM \`${catalog}\`.base_datasets.v_itsm_issues_hist
    WHERE sprint_name IS NOT NULL
      AND sprint_complete_date IS NOT NULL
      AND sprint_complete_date >= '${range.fromDate}'
      AND itsm_source = 'jira'
    GROUP BY sprint_name, sprint_state, sprint_start_date, sprint_complete_date
    ORDER BY sprint_complete_date DESC
    LIMIT 10
  `;
}

// ── Impact: Deploy Count (Opsera Pipelines + GHA Runs) ──────────────────────

/**
 * Impact: deploy count from Opsera pipelines.
 */
export function opseraPipelineDeploysQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      COUNT(*) AS total_pipeline_runs,
      SUM(CASE WHEN LOWER(TRIM(pipeline_status)) = 'success' THEN 1 ELSE 0 END) AS successful_runs
    FROM \`${catalog}\`.source_to_stage.raw_mongo_pipelineactivities
    WHERE pipeline_finished_at IS NOT NULL
      AND TO_DATE(pipeline_finished_at) >= '${range.fromDate}'
      AND TO_DATE(pipeline_finished_at) <= '${range.toDate}'
  `;
}

/**
 * Impact: GHA workflow runs (non-security — used for deploy count).
 */
export function ghaWorkflowRunsQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      COUNT(*) AS total_runs,
      SUM(CASE WHEN LOWER(TRIM(conclusion)) = 'success' THEN 1 ELSE 0 END) AS successful_runs,
      COUNT(DISTINCT name) AS unique_workflows
    FROM \`${catalog}\`.source_to_stage.github_actions_runs_rest_api
    WHERE created_at IS NOT NULL
      AND TO_DATE(created_at) >= '${range.fromDate}'
      AND TO_DATE(created_at) <= '${range.toDate}'
  `;
}

// ── AI Tooling ──────────────────────────────────────────────────────────────

/**
 * AI tool adoption: Cursor usage per developer.
 */
export function cursorUsageSummaryQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      COUNT(DISTINCT LOWER(TRIM(email_id))) AS active_users,
      SUM(COALESCE(composer_requests, 0) + COALESCE(chat_requests, 0) + COALESCE(agent_requests, 0)) AS total_requests,
      SUM(COALESCE(accepted_lines_added, 0)) AS total_accepted_loc,
      SUM(COALESCE(total_tabs_accepted, 0)) AS total_tabs_accepted,
      SUM(COALESCE(total_tabs_shown, 0)) AS total_tabs_shown
    FROM \`${catalog}\`.source_to_stage.raw_cursor_usage_data
    WHERE usage_date >= '${range.fromDate}'
      AND usage_date <= '${range.toDate}'
      AND email_id IS NOT NULL
  `;
}

/**
 * AI license allocation from consumption_layer.
 */
export function aiLicenseInfoQuery(catalog: string): string {
  return `
    SELECT
      LOWER(TRIM(tool_name)) AS tool,
      SUM(COALESCE(TRY_CAST(allocated_licenses AS INT), 0)) AS allocated,
      SUM(COALESCE(TRY_CAST(active_licenses AS INT), 0)) AS active,
      SUM(COALESCE(TRY_CAST(inactive_licenses AS INT), 0)) AS inactive
    FROM \`${catalog}\`.consumption_layer.ai_assistant_license_info
    GROUP BY LOWER(TRIM(tool_name))
    ORDER BY allocated DESC
  `;
}

/**
 * AI model comparison metrics (AI Tool Comparison Matrix).
 */
export function aiModelComparisonQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      LOWER(TRIM(tool_name)) AS tool_name,
      LOWER(TRIM(model_name)) AS model_name,
      SUM(COALESCE(TRY_CAST(total_lines_suggested AS DOUBLE), 0)) AS lines_suggested,
      SUM(COALESCE(TRY_CAST(total_lines_accepted AS DOUBLE), 0)) AS lines_accepted,
      COUNT(DISTINCT user_id) AS unique_users
    FROM \`${catalog}\`.consumption_layer.ai_assistant_language_model_metrics
    WHERE usage_date IS NOT NULL
      AND TO_DATE(usage_date) >= '${range.fromDate}'
      AND TO_DATE(usage_date) <= '${range.toDate}'
    GROUP BY LOWER(TRIM(tool_name)), LOWER(TRIM(model_name))
    ORDER BY lines_accepted DESC
    LIMIT 20
  `;
}

// ── Table existence smoke test ──────────────────────────────────────────────

export function tableRowCountQuery(catalog: string, schema: string, table: string): string {
  return `SELECT COUNT(*) AS cnt FROM \`${catalog}\`.${schema}.${table}`;
}
