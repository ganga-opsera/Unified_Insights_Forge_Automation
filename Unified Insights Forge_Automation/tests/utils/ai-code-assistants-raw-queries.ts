/**
 * Raw Databricks SQL queries for AI Code Assistants data validation.
 *
 * AI Code Assistants view (concept=ai-code-assistants):
 *   - License Usage & Adoption: allocated vs active licenses per org
 *   - Suggestions & Acceptances: total suggestion/acceptance counts + rate
 *   - Lines of Code: LOC suggested, accepted, agent
 *   - Developer Activity: IDE users, Chat users, Agent users
 *   - Commit & Copilot LOC: AI contribution percentage
 *   - Windsurf Cascade Analytics: sessions, messages
 *
 * Source tables:
 *   Copilot:
 *     - base_datasets.v_github_copilot_seats_billing (license info)
 *     - base_datasets.github_copilot_developer_usage_org_level (IDE metrics)
 *     - consumption_layer.commits_prs (commit flags)
 *
 *   Windsurf:
 *     - source_to_stage.raw_windsurf_user_cascade_analytics (cascade sessions)
 *     - consumption_layer.ai_assistant_license_info (windsurf licenses)
 *     - consumption_layer.ai_assistant_language_model_metrics (windsurf LOC)
 *
 * API: GET /api/v1/databricks/github-copilot?tool={copilot|windsurf}&days=90&fromDate=...&toDate=...
 */

export type DateRange = {
  fromDate: string;
  toDate: string;
};

// ── Copilot License/Adoption ─────────────────────────────────────────────────

/**
 * Copilot license allocation and usage from billing table.
 * Maps to: KPI strip → License Usage, Allocated Licenses
 */
export function copilotLicenseQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      org_name,
      MAX(COALESCE(TRY_CAST(seat_breakdown_total AS INT), 0)) AS allocated_licenses,
      MAX(COALESCE(TRY_CAST(seat_breakdown_active_this_cycle AS INT), 0)) AS active_licenses,
      MAX(COALESCE(TRY_CAST(seat_breakdown_inactive_this_cycle AS INT), 0)) AS inactive_licenses,
      MAX(COALESCE(TRY_CAST(seat_breakdown_pending_invitation AS INT), 0)) AS pending_licenses
    FROM \`${catalog}\`.base_datasets.v_github_copilot_seats_billing
    WHERE copilot_usage_date >= '${range.fromDate}'
      AND copilot_usage_date <= '${range.toDate}'
    GROUP BY org_name
    ORDER BY allocated_licenses DESC
  `;
}

/**
 * Copilot license usage over time (monthly aggregation).
 * Maps to: Adoption chart — License Usage trend
 */
export function copilotLicenseMonthlyQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      DATE_FORMAT(TO_DATE(copilot_usage_date), 'yyyy-MM') AS month_key,
      MAX(COALESCE(TRY_CAST(seat_breakdown_total AS INT), 0)) AS allocated,
      MAX(COALESCE(TRY_CAST(seat_breakdown_active_this_cycle AS INT), 0)) AS active
    FROM \`${catalog}\`.base_datasets.v_github_copilot_seats_billing
    WHERE copilot_usage_date >= '${range.fromDate}'
      AND copilot_usage_date <= '${range.toDate}'
    GROUP BY month_key
    ORDER BY month_key
  `;
}

// ── Copilot Suggestions & Acceptances ─────────────────────────────────────────

/**
 * IDE code completion metrics — suggestions, acceptances, LOC.
 * Maps to: KPI strip → Total Lines Accepted, Code Acceptance Rate
 *          Section → Suggestions & Acceptances, Lines of Code
 */
export function copilotIdeMetricsSummaryQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      COALESCE(SUM(ide_code_completion_total_suggestions_count), 0) AS total_suggestions,
      COALESCE(SUM(ide_code_completion_total_acceptances_count), 0) AS total_acceptances,
      ROUND(
        SUM(ide_code_completion_total_acceptances_count) * 100.0
        / NULLIF(SUM(ide_code_completion_total_suggestions_count), 0),
        2
      ) AS acceptance_rate_pct,
      COALESCE(SUM(ide_code_completion_code_lines_suggested), 0) AS total_lines_suggested,
      COALESCE(SUM(ide_code_completion_code_lines_accepted), 0) AS total_lines_accepted,
      COALESCE(SUM(ide_code_completion_code_lines_suggested_to_add), 0) AS lines_suggested_to_add,
      COALESCE(SUM(ide_code_completion_code_lines_suggested_to_delete), 0) AS lines_suggested_to_delete,
      COALESCE(SUM(ide_code_completion_code_lines_accepted_to_add), 0) AS lines_accepted_to_add,
      COALESCE(SUM(ide_code_completion_code_lines_accepted_to_delete), 0) AS lines_accepted_to_delete,
      COALESCE(SUM(agent_lines_accepted_to_add), 0) AS agent_lines_accepted_to_add,
      COALESCE(SUM(agent_lines_accepted_to_delete), 0) AS agent_lines_accepted_to_delete,
      COALESCE(SUM(total_interactions), 0) AS total_interactions
    FROM \`${catalog}\`.base_datasets.github_copilot_developer_usage_org_level
    WHERE usage_date >= '${range.fromDate}'
      AND usage_date <= '${range.toDate}'
  `;
}

/**
 * IDE metrics daily — for trend charts validation.
 */
export function copilotIdeMetricsDailyQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      usage_date AS period,
      SUM(ide_code_completion_total_suggestions_count) AS suggestions,
      SUM(ide_code_completion_total_acceptances_count) AS acceptances,
      SUM(ide_code_completion_code_lines_suggested) AS lines_suggested,
      SUM(ide_code_completion_code_lines_accepted) AS lines_accepted,
      SUM(COALESCE(agent_lines_accepted_to_add, 0) + COALESCE(agent_lines_accepted_to_delete, 0)) AS agent_lines_accepted
    FROM \`${catalog}\`.base_datasets.github_copilot_developer_usage_org_level
    WHERE usage_date >= '${range.fromDate}'
      AND usage_date <= '${range.toDate}'
    GROUP BY usage_date
    ORDER BY usage_date
  `;
}

// ── Copilot Developer Activity ───────────────────────────────────────────────

/**
 * Unique developer counts by activity type per day.
 * Maps to: Developer Activity chart — Active IDE Users, Active Chat Users
 */
export function copilotDeveloperActivityQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      usage_date AS period,
      COUNT(DISTINCT CASE WHEN ide_code_completion_total_engaged_users > 0 THEN email_id END) AS active_ide_users,
      COUNT(DISTINCT CASE WHEN total_chat_engaged_users > 0 THEN email_id END) AS active_chat_users,
      COUNT(DISTINCT CASE WHEN total_agent_engaged_users > 0 THEN email_id END) AS active_agent_users,
      COUNT(DISTINCT email_id) AS total_active_users
    FROM \`${catalog}\`.base_datasets.github_copilot_developer_usage_org_level
    WHERE usage_date >= '${range.fromDate}'
      AND usage_date <= '${range.toDate}'
    GROUP BY usage_date
    ORDER BY usage_date
  `;
}

/**
 * Peak developer activity across the date range.
 */
export function copilotDeveloperActivityPeakQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      MAX(ide_users) AS peak_ide_users,
      MAX(chat_users) AS peak_chat_users,
      MAX(agent_users) AS peak_agent_users
    FROM (
      SELECT
        usage_date,
        COUNT(DISTINCT CASE WHEN ide_code_completion_total_engaged_users > 0 THEN email_id END) AS ide_users,
        COUNT(DISTINCT CASE WHEN total_chat_engaged_users > 0 THEN email_id END) AS chat_users,
        COUNT(DISTINCT CASE WHEN total_agent_engaged_users > 0 THEN email_id END) AS agent_users
      FROM \`${catalog}\`.base_datasets.github_copilot_developer_usage_org_level
      WHERE usage_date >= '${range.fromDate}'
        AND usage_date <= '${range.toDate}'
      GROUP BY usage_date
    )
  `;
}

// ── Copilot Commit LOC (Contribution) ────────────────────────────────────────

/**
 * Commit LOC for Copilot contribution calculation.
 * Maps to: "Commit & Copilot Lines of Code" section
 * Formula: Copilot Contribution % = (copilotLOC / commitLOC) × 100
 */
export function copilotCommitContributionQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      SUM(lines_added + lines_removed) AS total_commit_loc,
      COUNT(DISTINCT commit_id) AS total_commits,
      COUNT(DISTINCT CASE WHEN copilot_commit_flag = 'Y' THEN commit_id END) AS copilot_commits,
      COUNT(DISTINCT github_commit_email) AS total_developers
    FROM \`${catalog}\`.consumption_layer.commits_prs
    WHERE commit_date >= '${range.fromDate}'
      AND commit_date <= '${range.toDate}'
      AND org_name = 'OpseraEngineering'
  `;
}

// ── Windsurf License & Usage ─────────────────────────────────────────────────

/**
 * Windsurf license allocation from shared ai_assistant_license_info table.
 * Maps to: Windsurf tab → Adoption panel → Allocated Licenses, License Usage
 */
export function windsurfLicenseQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      SUM(COALESCE(TRY_CAST(allocated_licenses AS INT), 0)) AS total_allocated,
      SUM(COALESCE(TRY_CAST(active_licenses AS INT), 0)) AS total_active,
      ROUND(
        SUM(COALESCE(TRY_CAST(active_licenses AS INT), 0)) * 100.0
        / NULLIF(SUM(COALESCE(TRY_CAST(allocated_licenses AS INT), 0)), 0),
        2
      ) AS utilization_pct
    FROM \`${catalog}\`.consumption_layer.ai_assistant_license_info
    WHERE LOWER(TRIM(tool_name)) = 'windsurf'
      AND report_date IS NOT NULL
      AND TO_DATE(report_date) >= '${range.fromDate}'
      AND TO_DATE(report_date) <= '${range.toDate}'
  `;
}

/**
 * Windsurf license over time (monthly).
 */
export function windsurfLicenseMonthlyQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      DATE_FORMAT(TO_DATE(report_date), 'yyyy-MM') AS month_key,
      MAX(COALESCE(TRY_CAST(allocated_licenses AS INT), 0)) AS allocated,
      MAX(COALESCE(TRY_CAST(active_licenses AS INT), 0)) AS active
    FROM \`${catalog}\`.consumption_layer.ai_assistant_license_info
    WHERE LOWER(TRIM(tool_name)) = 'windsurf'
      AND report_date IS NOT NULL
      AND TO_DATE(report_date) >= '${range.fromDate}'
      AND TO_DATE(report_date) <= '${range.toDate}'
    GROUP BY month_key
    ORDER BY month_key
  `;
}

// ── Windsurf Suggestions & LOC ───────────────────────────────────────────────

/**
 * Windsurf IDE metrics from shared language_model_metrics table.
 * Maps to: Windsurf tab → Impact panel → Total Suggestions, Total Acceptances
 */
export function windsurfIdeMetricsSummaryQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      COALESCE(SUM(TRY_CAST(total_lines_suggested AS DOUBLE)), 0) AS total_suggestions,
      COALESCE(SUM(TRY_CAST(total_lines_accepted AS DOUBLE)), 0) AS total_acceptances,
      ROUND(
        SUM(TRY_CAST(total_lines_accepted AS DOUBLE)) * 100.0
        / NULLIF(SUM(TRY_CAST(total_lines_suggested AS DOUBLE)), 0),
        2
      ) AS acceptance_rate_pct,
      COUNT(DISTINCT user_id) AS active_users
    FROM \`${catalog}\`.consumption_layer.ai_assistant_language_model_metrics
    WHERE LOWER(TRIM(tool_name)) = 'windsurf'
      AND usage_date IS NOT NULL
      AND TO_DATE(usage_date) >= '${range.fromDate}'
      AND TO_DATE(usage_date) <= '${range.toDate}'
  `;
}

// ── Windsurf Cascade Analytics ───────────────────────────────────────────────

/**
 * Windsurf cascade session analytics.
 * Maps to: Developer Activity → Active IDE Users, Cascade Sessions
 */
export function windsurfCascadeQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      COUNT(DISTINCT user_name) AS active_ide_users,
      COUNT(*) AS total_cascade_sessions,
      SUM(COALESCE(num_messages_human, 0)) AS total_messages_sent
    FROM \`${catalog}\`.source_to_stage.raw_windsurf_user_cascade_analytics
    WHERE start_timestamp >= '${range.fromDate}'
      AND start_timestamp <= '${range.toDate}'
      AND user_name IS NOT NULL
  `;
}

/**
 * Windsurf cascade by user — for User Activity table validation.
 */
export function windsurfCascadeByUserQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      LOWER(TRIM(user_name)) AS user_name,
      MAX(DATE(start_timestamp)) AS last_active,
      COUNT(*) AS cascade_sessions,
      SUM(COALESCE(num_messages_human, 0)) AS messages_sent
    FROM \`${catalog}\`.source_to_stage.raw_windsurf_user_cascade_analytics
    WHERE start_timestamp >= '${range.fromDate}'
      AND start_timestamp <= '${range.toDate}'
      AND user_name IS NOT NULL
    GROUP BY LOWER(TRIM(user_name))
    ORDER BY cascade_sessions DESC
    LIMIT 20
  `;
}

/**
 * Windsurf developer activity (monthly trend).
 */
export function windsurfDeveloperActivityMonthlyQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      DATE_FORMAT(DATE(start_timestamp), 'yyyy-MM') AS month_key,
      COUNT(DISTINCT user_name) AS active_ide_users,
      COUNT(*) AS cascade_sessions
    FROM \`${catalog}\`.source_to_stage.raw_windsurf_user_cascade_analytics
    WHERE start_timestamp >= '${range.fromDate}'
      AND start_timestamp <= '${range.toDate}'
      AND user_name IS NOT NULL
    GROUP BY month_key
    ORDER BY month_key
  `;
}

// ── Windsurf Commit Contribution ─────────────────────────────────────────────

/**
 * Windsurf commit contribution from commits_prs table.
 * Maps to: "Commit & Windsurf Lines of Code" section
 */
export function windsurfCommitContributionQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      SUM(lines_added + lines_removed) AS total_commit_loc,
      COUNT(DISTINCT commit_id) AS total_commits,
      COUNT(DISTINCT CASE WHEN windsurf_commit_flag = 'Y' THEN commit_id END) AS windsurf_commits,
      COUNT(DISTINCT github_commit_email) AS total_developers
    FROM \`${catalog}\`.consumption_layer.commits_prs
    WHERE commit_date >= '${range.fromDate}'
      AND commit_date <= '${range.toDate}'
      AND org_name = 'OpseraEngineering'
  `;
}
