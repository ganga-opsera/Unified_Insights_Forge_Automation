/**
 * Raw Databricks SQL queries for Persona Leadership data validation.
 *
 * Leadership persona metrics (via /api/v1/dashboards/me):
 *   - Engineering Health (platform_reliability) — Sonar composite
 *   - Capacity Utilization (overall_utilization)
 *   - Capitalization Rate (capitalization_rate) — Jira capitalizable %
 *   - Risk Indicators (p0_incidents) — P0/critical incident count
 *   - Deployment Frequency (merged_prs)
 *   - Average LTFC / Story Cycle Time
 *   - MTTR (Mean Time to Recovery)
 *   - AI adoption tiles
 *
 * Leadership ETL snapshot (via /api/v1/databricks/leadership):
 *   - Deployment Frequency, LTFC, CFR, MTTR trends
 *   - Say-Do Ratio, Defect Density
 *   - AI Adoption Rate, AI Acceptance Rate
 *
 * ETL source: syncLeadership.js → Mongo (vf_leadership) → API
 */

export type DateRange = {
  fromDate: string;
  toDate: string;
};

/**
 * Deployment frequency — merged PRs per day (GitHub).
 * Leadership KPI: Total Deployment Frequency = count of merged PRs.
 */
export function deploymentFrequencyQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      COUNT(*) AS total_merged_prs,
      COUNT(DISTINCT TO_DATE(get_json_object(pull_requests, '$.merged_at'))) AS active_days,
      ROUND(
        COUNT(*) * 1.0 / NULLIF(
          DATEDIFF('${range.toDate}', '${range.fromDate}') + 1, 0
        ), 2
      ) AS prs_per_day
    FROM \`${catalog}\`.source_to_stage.raw_github_pull_requests_rest_api_prs
    WHERE get_json_object(pull_requests, '$.merged_at') IS NOT NULL
      AND TO_DATE(get_json_object(pull_requests, '$.merged_at')) >= '${range.fromDate}'
      AND TO_DATE(get_json_object(pull_requests, '$.merged_at')) <= '${range.toDate}'
  `;
}

/**
 * Lead Time for Changes (LTFC) — average hours from PR open to merge.
 */
export function leadTimeForChangesQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      COUNT(*) AS total_prs,
      ROUND(AVG(
        (UNIX_TIMESTAMP(TO_TIMESTAMP(get_json_object(pull_requests, '$.merged_at')))
         - UNIX_TIMESTAMP(TO_TIMESTAMP(get_json_object(pull_requests, '$.created_at')))) / 3600.0
      ), 2) AS avg_ltfc_hours,
      ROUND(PERCENTILE_APPROX(
        (UNIX_TIMESTAMP(TO_TIMESTAMP(get_json_object(pull_requests, '$.merged_at')))
         - UNIX_TIMESTAMP(TO_TIMESTAMP(get_json_object(pull_requests, '$.created_at')))) / 3600.0,
        0.5
      ), 2) AS median_ltfc_hours
    FROM \`${catalog}\`.source_to_stage.raw_github_pull_requests_rest_api_prs
    WHERE get_json_object(pull_requests, '$.merged_at') IS NOT NULL
      AND TO_DATE(get_json_object(pull_requests, '$.merged_at')) >= '${range.fromDate}'
      AND TO_DATE(get_json_object(pull_requests, '$.merged_at')) <= '${range.toDate}'
  `;
}

/**
 * Change Failure Rate — ratio of failed GHA workflow runs to total.
 */
export function changeFailureRateQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      COUNT(*) AS total_runs,
      SUM(CASE WHEN LOWER(TRIM(conclusion)) = 'failure' THEN 1 ELSE 0 END) AS failed_runs,
      ROUND(
        SUM(CASE WHEN LOWER(TRIM(conclusion)) = 'failure' THEN 1 ELSE 0 END) * 100.0
        / NULLIF(COUNT(*), 0),
        2
      ) AS failure_rate_pct
    FROM \`${catalog}\`.source_to_stage.github_actions_runs_rest_api
    WHERE created_at IS NOT NULL
      AND TO_DATE(created_at) >= '${range.fromDate}'
      AND TO_DATE(created_at) <= '${range.toDate}'
  `;
}

/**
 * MTTR — Mean Time to Recovery from Jira bugs (hours to resolve).
 */
export function mttrFromJiraQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      COUNT(*) AS total_bugs,
      SUM(CASE WHEN LOWER(TRIM(issue_status)) IN ('done','closed','resolved') THEN 1 ELSE 0 END) AS resolved_bugs,
      ROUND(AVG(
        CASE WHEN LOWER(TRIM(issue_status)) IN ('done','closed','resolved')
             AND resolved_at IS NOT NULL AND created_at IS NOT NULL
          THEN (UNIX_TIMESTAMP(TO_TIMESTAMP(resolved_at))
                - UNIX_TIMESTAMP(TO_TIMESTAMP(created_at))) / 3600.0
          ELSE NULL
        END
      ), 2) AS avg_resolution_hours
    FROM \`${catalog}\`.base_datasets.v_itsm_issues_hist
    WHERE LOWER(TRIM(issue_type)) IN ('bug','defect','incident')
      AND itsm_source = 'jira'
      AND created_at IS NOT NULL
      AND TO_DATE(created_at) >= '${range.fromDate}'
      AND TO_DATE(created_at) <= '${range.toDate}'
  `;
}

/**
 * Capitalization Rate — % of Jira issues that are capitalizable types.
 */
export function capitalizationRateQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      COUNT(DISTINCT issue_key) AS total_issues,
      SUM(CASE WHEN LOWER(TRIM(issue_type)) IN ('story','feature','epic','task','sub-task','enhancement')
          THEN 1 ELSE 0 END) AS capitalizable_issues,
      ROUND(
        SUM(CASE WHEN LOWER(TRIM(issue_type)) IN ('story','feature','epic','task','sub-task','enhancement')
            THEN 1 ELSE 0 END) * 100.0
        / NULLIF(COUNT(DISTINCT issue_key), 0),
        2
      ) AS capitalization_rate_pct
    FROM \`${catalog}\`.base_datasets.v_itsm_issues_hist
    WHERE itsm_source = 'jira'
      AND created_at IS NOT NULL
      AND TO_DATE(created_at) >= '${range.fromDate}'
      AND TO_DATE(created_at) <= '${range.toDate}'
  `;
}

/**
 * Say-Do Ratio — completed story points vs committed across sprints.
 */
export function sayDoRatioQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      COUNT(DISTINCT sprint_name) AS sprints_tracked,
      SUM(CAST(COALESCE(story_points, 0) AS DOUBLE)) AS total_committed_sp,
      SUM(CASE
        WHEN LOWER(TRIM(issue_status)) IN ('done','closed','resolved','product deployment')
        THEN CAST(COALESCE(story_points, 0) AS DOUBLE) ELSE 0
      END) AS total_completed_sp,
      ROUND(
        SUM(CASE
          WHEN LOWER(TRIM(issue_status)) IN ('done','closed','resolved','product deployment')
          THEN CAST(COALESCE(story_points, 0) AS DOUBLE) ELSE 0
        END) * 100.0
        / NULLIF(SUM(CAST(COALESCE(story_points, 0) AS DOUBLE)), 0),
        2
      ) AS say_do_ratio_pct
    FROM \`${catalog}\`.base_datasets.v_itsm_issues_hist
    WHERE sprint_name IS NOT NULL
      AND itsm_source = 'jira'
      AND sprint_complete_date IS NOT NULL
      AND sprint_complete_date >= '${range.fromDate}'
  `;
}

/**
 * P0 Incidents — count of critical/P0 incidents in the last 30 days.
 */
export function p0IncidentsQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      COUNT(DISTINCT issue_key) AS p0_incident_count
    FROM \`${catalog}\`.base_datasets.v_itsm_issues_hist
    WHERE itsm_source = 'jira'
      AND (
        LOWER(TRIM(priority)) IN ('critical','highest','blocker','p0','p1')
        OR LOWER(TRIM(issue_type)) IN ('incident','outage')
      )
      AND created_at IS NOT NULL
      AND TO_DATE(created_at) >= '${range.fromDate}'
      AND TO_DATE(created_at) <= '${range.toDate}'
  `;
}

/**
 * AI adoption metrics — acceptance rates and LOC across all tools.
 */
export function aiAdoptionSummaryQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      LOWER(TRIM(tool_name)) AS tool,
      SUM(COALESCE(TRY_CAST(total_lines_accepted AS DOUBLE), 0)) AS total_accepted,
      SUM(COALESCE(TRY_CAST(total_lines_suggested AS DOUBLE), 0)) AS total_suggested,
      COUNT(DISTINCT user_id) AS active_users,
      ROUND(
        SUM(COALESCE(TRY_CAST(total_lines_accepted AS DOUBLE), 0)) * 100.0
        / NULLIF(SUM(COALESCE(TRY_CAST(total_lines_suggested AS DOUBLE), 0)), 0),
        2
      ) AS acceptance_rate_pct
    FROM \`${catalog}\`.consumption_layer.ai_assistant_language_model_metrics
    WHERE usage_date IS NOT NULL
      AND TO_DATE(usage_date) >= '${range.fromDate}'
      AND TO_DATE(usage_date) <= '${range.toDate}'
    GROUP BY LOWER(TRIM(tool_name))
    ORDER BY total_accepted DESC
  `;
}

/**
 * Contributor count — unique developers with commits/PRs.
 */
export function contributorCountQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      COUNT(DISTINCT LOWER(TRIM(get_json_object(pull_requests, '$.user.login')))) AS unique_pr_authors,
      COUNT(*) AS total_prs
    FROM \`${catalog}\`.source_to_stage.raw_github_pull_requests_rest_api_prs
    WHERE get_json_object(pull_requests, '$.merged_at') IS NOT NULL
      AND TO_DATE(get_json_object(pull_requests, '$.merged_at')) >= '${range.fromDate}'
      AND TO_DATE(get_json_object(pull_requests, '$.merged_at')) <= '${range.toDate}'
      AND get_json_object(pull_requests, '$.user.login') IS NOT NULL
  `;
}
