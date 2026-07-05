/**
 * Raw Databricks SQL queries for AI Code Comparison data validation.
 *
 * AI Code Comparison view (concept=ai-comparison):
 *   - Banner: top language, hours saved, adoption rate, dollars saved
 *   - Leaderboard: tool rankings by adoption rate
 *   - Scoreboard: velocity, security, quality per tool
 *   - Adoption Rate: license usage over time
 *   - Hours Saved: accepted LOC × baseline seconds/line
 *   - Commit Integration: % commits with AI
 *   - Matrix: per-tool adoption, LOC suggested/accepted
 *
 * Source tables:
 *   - consumption_layer.ai_assistant_license_info
 *   - consumption_layer.ai_assistant_acceptance_info
 *   - consumption_layer.ai_assistant_user_engagement
 *   - consumption_layer.ai_assistant_language_model_metrics
 *   - consumption_layer.commits_prs
 *
 * ETL: vf_ai_comparison_* → Mongo → API POST /api/v1/databricks/ai-kpi/ai-comparison/*
 */

export type DateRange = {
  fromDate: string;
  toDate: string;
};

/**
 * Distinct AI tools available in the data.
 */
export function distinctToolsQuery(catalog: string): string {
  return `
    SELECT DISTINCT
      LOWER(TRIM(tool_name)) AS ai_assistant_tool_name
    FROM \`${catalog}\`.consumption_layer.ai_assistant_license_info
    WHERE tool_name IS NOT NULL
    ORDER BY ai_assistant_tool_name
  `;
}

/**
 * License / adoption rate per tool.
 * Maps to: POST /ai-comparison/adoption-rate
 */
export function adoptionRatePerToolQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      LOWER(TRIM(tool_name)) AS tool,
      SUM(COALESCE(TRY_CAST(allocated_licenses AS INT), 0)) AS total_allocated,
      SUM(COALESCE(TRY_CAST(active_licenses AS INT), 0)) AS total_active,
      ROUND(
        SUM(COALESCE(TRY_CAST(active_licenses AS INT), 0)) * 100.0
        / NULLIF(SUM(COALESCE(TRY_CAST(allocated_licenses AS INT), 0)), 0),
        2
      ) AS adoption_rate_pct
    FROM \`${catalog}\`.consumption_layer.ai_assistant_license_info
    WHERE report_date IS NOT NULL
      AND TO_DATE(report_date) >= '${range.fromDate}'
      AND TO_DATE(report_date) <= '${range.toDate}'
    GROUP BY LOWER(TRIM(tool_name))
    ORDER BY adoption_rate_pct DESC
  `;
}

/**
 * Acceptance info per tool — LOC suggested, accepted, hours saved.
 * Maps to: POST /ai-comparison/hours-saved, /ai-comparison/banner
 */
export function acceptancePerToolQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      LOWER(TRIM(tool_name)) AS tool,
      SUM(COALESCE(TRY_CAST(total_lines_suggested AS DOUBLE), 0)) AS total_suggested,
      SUM(COALESCE(TRY_CAST(total_lines_accepted AS DOUBLE), 0)) AS total_accepted,
      ROUND(
        SUM(COALESCE(TRY_CAST(total_lines_accepted AS DOUBLE), 0)) * 100.0
        / NULLIF(SUM(COALESCE(TRY_CAST(total_lines_suggested AS DOUBLE), 0)), 0),
        2
      ) AS acceptance_rate_pct,
      COUNT(DISTINCT user_id) AS active_users
    FROM \`${catalog}\`.consumption_layer.ai_assistant_language_model_metrics
    WHERE usage_date IS NOT NULL
      AND TO_DATE(usage_date) >= '${range.fromDate}'
      AND TO_DATE(usage_date) <= '${range.toDate}'
    GROUP BY LOWER(TRIM(tool_name))
    ORDER BY total_accepted DESC
  `;
}

/**
 * Commit integration — total commits and AI-assisted commits per tool.
 * Maps to: POST /ai-comparison/commit-integration
 */
export function commitIntegrationQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      COUNT(DISTINCT commit_id) AS total_commits,
      SUM(CASE WHEN COALESCE(is_copilot_commit, FALSE) = TRUE
               OR COALESCE(is_windsurf_commit, FALSE) = TRUE
               OR COALESCE(is_gemini_commit, FALSE) = TRUE
          THEN 1 ELSE 0 END) AS ai_commits,
      ROUND(
        SUM(CASE WHEN COALESCE(is_copilot_commit, FALSE) = TRUE
                 OR COALESCE(is_windsurf_commit, FALSE) = TRUE
                 OR COALESCE(is_gemini_commit, FALSE) = TRUE
            THEN 1 ELSE 0 END) * 100.0
        / NULLIF(COUNT(DISTINCT commit_id), 0),
        2
      ) AS commit_integration_rate_pct
    FROM \`${catalog}\`.consumption_layer.commits_prs
    WHERE org_name = 'OpseraEngineering'
      AND commit_date IS NOT NULL
      AND TO_DATE(commit_date) >= '${range.fromDate}'
      AND TO_DATE(commit_date) <= '${range.toDate}'
  `;
}

/**
 * Language model metrics — per tool, per model adoption.
 * Maps to: POST /ai-comparison/matrix
 */
export function languageModelMatrixQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      LOWER(TRIM(tool_name)) AS tool_name,
      LOWER(TRIM(model_name)) AS model_name,
      SUM(COALESCE(TRY_CAST(total_lines_suggested AS DOUBLE), 0)) AS total_lines_suggested,
      SUM(COALESCE(TRY_CAST(total_lines_accepted AS DOUBLE), 0)) AS total_lines_accepted,
      COUNT(DISTINCT user_id) AS total_active_users,
      ROUND(
        COUNT(DISTINCT user_id) * 100.0
        / NULLIF((SELECT COUNT(DISTINCT user_id) FROM \`${catalog}\`.consumption_layer.ai_assistant_language_model_metrics
                  WHERE TO_DATE(usage_date) >= '${range.fromDate}'
                    AND TO_DATE(usage_date) <= '${range.toDate}'), 0),
        2
      ) AS adoption_rate_pct
    FROM \`${catalog}\`.consumption_layer.ai_assistant_language_model_metrics
    WHERE usage_date IS NOT NULL
      AND TO_DATE(usage_date) >= '${range.fromDate}'
      AND TO_DATE(usage_date) <= '${range.toDate}'
    GROUP BY LOWER(TRIM(tool_name)), LOWER(TRIM(model_name))
    ORDER BY total_lines_accepted DESC
    LIMIT 30
  `;
}

/**
 * User engagement — chat vs IDE active users per tool.
 * Maps to: POST /ai-comparison/chat-ide-engagement
 */
export function chatVsIdeEngagementQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      LOWER(TRIM(tool_name)) AS tool,
      SUM(COALESCE(TRY_CAST(chat_active_users AS INT), 0)) AS chat_active,
      SUM(COALESCE(TRY_CAST(ide_active_users AS INT), 0)) AS ide_active,
      SUM(COALESCE(TRY_CAST(total_active_users AS INT), 0)) AS total_active
    FROM \`${catalog}\`.consumption_layer.ai_assistant_user_engagement
    WHERE report_date IS NOT NULL
      AND TO_DATE(report_date) >= '${range.fromDate}'
      AND TO_DATE(report_date) <= '${range.toDate}'
    GROUP BY LOWER(TRIM(tool_name))
    ORDER BY total_active DESC
  `;
}

/**
 * Language distribution across tools.
 * Maps to: POST /ai-comparison/languages-matrix
 */
export function languageDistributionQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      LOWER(TRIM(tool_name)) AS tool,
      LOWER(TRIM(language_name)) AS language,
      COUNT(DISTINCT user_id) AS engaged_users,
      SUM(COALESCE(TRY_CAST(total_lines_accepted AS DOUBLE), 0)) AS lines_accepted
    FROM \`${catalog}\`.consumption_layer.ai_assistant_language_model_metrics
    WHERE usage_date IS NOT NULL
      AND TO_DATE(usage_date) >= '${range.fromDate}'
      AND TO_DATE(usage_date) <= '${range.toDate}'
      AND language_name IS NOT NULL
    GROUP BY LOWER(TRIM(tool_name)), LOWER(TRIM(language_name))
    ORDER BY lines_accepted DESC
    LIMIT 50
  `;
}

/**
 * Overall summary across all tools — for banner validation.
 */
export function overallAiSummaryQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      COUNT(DISTINCT user_id) AS total_unique_users,
      SUM(COALESCE(TRY_CAST(total_lines_accepted AS DOUBLE), 0)) AS total_lines_accepted,
      SUM(COALESCE(TRY_CAST(total_lines_suggested AS DOUBLE), 0)) AS total_lines_suggested,
      ROUND(
        SUM(COALESCE(TRY_CAST(total_lines_accepted AS DOUBLE), 0)) * 100.0
        / NULLIF(SUM(COALESCE(TRY_CAST(total_lines_suggested AS DOUBLE), 0)), 0),
        2
      ) AS overall_acceptance_rate_pct
    FROM \`${catalog}\`.consumption_layer.ai_assistant_language_model_metrics
    WHERE usage_date IS NOT NULL
      AND TO_DATE(usage_date) >= '${range.fromDate}'
      AND TO_DATE(usage_date) <= '${range.toDate}'
  `;
}

/**
 * Top language used across all AI tools.
 */
export function topLanguageQuery(catalog: string, range: DateRange): string {
  return `
    SELECT
      LOWER(TRIM(language_name)) AS language,
      SUM(COALESCE(TRY_CAST(total_lines_accepted AS DOUBLE), 0)) AS total_accepted
    FROM \`${catalog}\`.consumption_layer.ai_assistant_language_model_metrics
    WHERE usage_date IS NOT NULL
      AND TO_DATE(usage_date) >= '${range.fromDate}'
      AND TO_DATE(usage_date) <= '${range.toDate}'
      AND language_name IS NOT NULL
    GROUP BY LOWER(TRIM(language_name))
    ORDER BY total_accepted DESC
    LIMIT 1
  `;
}
