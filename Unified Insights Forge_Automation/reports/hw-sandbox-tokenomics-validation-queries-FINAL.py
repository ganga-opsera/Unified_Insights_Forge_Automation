# ═══════════════════════════════════════════════════════════════════════════════
# HONEYWELL SANDBOX — Tokenomics Data Validation Queries (FINAL)
# ═══════════════════════════════════════════════════════════════════════════════
# Catalog : honeywell_prod
# Period  : 2026-04-11 → 2026-07-09 (90 days)
# Dashboard: Unified Insights → Compute Velocity → Inner Loop → Tokenomics
#
# Data Flow: Databricks source_to_stage → syncComputeVelocity.js ETL → MongoDB → UI
# ETL Source: computeVelocityQueries.js
#
# Toolchain: GitHub + Jira + Copilot
# Identity: raw_github_teams_members.assignee_login (NOT "login")
#
# ┌────────────────────────────────────────────────────────────────────┐
# │ SCHEMA CORRECTIONS (vs HONEYWELL_TOKENOMICS_TABLES.md)            │
# │                                                                    │
# │ 1. raw_github_pull_requests_rest_api → DOES NOT EXIST             │
# │    Fix: Use consumption_layer.commits_prs for PR metrics           │
# │                                                                    │
# │ 2. commits_prs.copilot_flag → DOES NOT EXIST                      │
# │    Fix: ai_tool is ARRAY<STRING>, use array_contains()             │
# │    Values: [] (empty) or ['github copilot']                        │
# │                                                                    │
# │ 3. v_itsm_issues_hist.status → DOES NOT EXIST                     │
# │    Fix: Use issue_status column                                    │
# │                                                                    │
# │ 4. raw_github_teams_members.login → DOES NOT EXIST                │
# │    Fix: Use assignee_login column                                  │
# │                                                                    │
# │ 5. v_cursor_billing → TABLE DOES NOT EXIST                        │
# │    Fix: Skipped                                                    │
# └────────────────────────────────────────────────────────────────────┘
#
# UI Values (from screenshots Jul 10, 2026):
#   Commits: 354.7K | PRs Merged: 55.7K | Cycle Time: 47.4h
#   AI Requests: 57M | AI Tab Completions: 695.9M | AI Activity: 5.6M
#   AI-Assisted Commits: 136.1K | Features Shipped: 13.2K
#   Issues Resolved: 107.5K | Engineers: 9,643 (UI) / 9,475 (ETL)
# ═══════════════════════════════════════════════════════════════════════════════

CATALOG = "honeywell_prod"
FROM_DATE = "2026-04-11"
TO_DATE = "2026-07-09"

QUERIES = {

    # ─── 1. TABLE ROW COUNTS (7 tables — no raw PR table, no cursor billing) ───
    "01_table_row_counts": f"""
        SELECT 'source_to_stage.raw_github_commits_rest_api' AS tbl, COUNT(*) AS rows
        FROM {CATALOG}.source_to_stage.raw_github_commits_rest_api
        UNION ALL
        SELECT 'source_to_stage.raw_github_teams_members', COUNT(*)
        FROM {CATALOG}.source_to_stage.raw_github_teams_members
        UNION ALL
        SELECT 'source_to_stage.raw_github_copilot_28_days_user_metrics_variant_temp', COUNT(*)
        FROM {CATALOG}.source_to_stage.raw_github_copilot_28_days_user_metrics_variant_temp
        UNION ALL
        SELECT 'base_datasets.v_itsm_issues_hist', COUNT(*)
        FROM {CATALOG}.base_datasets.v_itsm_issues_hist
        UNION ALL
        SELECT 'base_datasets.v_itsm_issues_current', COUNT(*)
        FROM {CATALOG}.base_datasets.v_itsm_issues_current
        UNION ALL
        SELECT 'consumption_layer.commits_prs', COUNT(*)
        FROM {CATALOG}.consumption_layer.commits_prs
    """,

    # ─── 2. COMMITS (UI: 354.7K) ───
    "02_commits_total": f"""
        SELECT
          COUNT(*) AS total_rows,
          COUNT(DISTINCT get_json_object(CAST(commit_details AS STRING), '$.sha')) AS distinct_commits
        FROM {CATALOG}.source_to_stage.raw_github_commits_rest_api
        WHERE get_json_object(CAST(commit_details AS STRING), '$.commit.author.date')
          BETWEEN '{FROM_DATE}' AND '{TO_DATE}'
    """,

    "02b_commits_excluding_merges": f"""
        SELECT COUNT(DISTINCT get_json_object(CAST(commit_details AS STRING), '$.sha')) AS non_merge_commits
        FROM {CATALOG}.source_to_stage.raw_github_commits_rest_api
        WHERE get_json_object(CAST(commit_details AS STRING), '$.commit.author.date')
          BETWEEN '{FROM_DATE}' AND '{TO_DATE}'
          AND LOWER(get_json_object(CAST(commit_details AS STRING), '$.commit.message'))
            NOT LIKE '%merge pull request%'
          AND LOWER(get_json_object(CAST(commit_details AS STRING), '$.commit.message'))
            NOT LIKE '%merge branch%'
    """,

    # ─── 2c. COMMITS from consumption_layer (already processed by ETL) ───
    "02c_commits_from_cl": f"""
        SELECT
          COUNT(DISTINCT commit_id) AS cl_distinct_commits,
          COUNT(DISTINCT CASE WHEN is_merge_commit = false THEN commit_id END) AS cl_non_merge_commits,
          COUNT(DISTINCT CASE WHEN is_bot_commit = false AND is_merge_commit = false THEN commit_id END) AS cl_human_non_merge
        FROM {CATALOG}.consumption_layer.commits_prs
        WHERE commit_date BETWEEN '{FROM_DATE}' AND '{TO_DATE}'
    """,

    # ─── 3. PRs MERGED (UI: 55.7K) — from consumption_layer.commits_prs ───
    "03_prs_merged": f"""
        SELECT
          COUNT(DISTINCT pr_id) AS total_prs,
          COUNT(DISTINCT CASE WHEN merge_status = true THEN pr_id END) AS merged_prs,
          COUNT(DISTINCT CASE WHEN pr_merged_date IS NOT NULL THEN pr_id END) AS merged_with_date
        FROM {CATALOG}.consumption_layer.commits_prs
        WHERE pr_merged_date BETWEEN '{FROM_DATE}' AND '{TO_DATE}'
           OR (pr_closed_date BETWEEN '{FROM_DATE}' AND '{TO_DATE}' AND merge_status = true)
    """,

    # ─── 4. CYCLE TIME (UI: 47.4h) — from consumption_layer.commits_prs ───
    "04_cycle_time": f"""
        WITH merged_prs AS (
          SELECT
            pr_id,
            MIN(pr_created_datetime) AS created_at,
            MIN(pr_merged_datetime) AS merged_at
          FROM {CATALOG}.consumption_layer.commits_prs
          WHERE merge_status = true
            AND pr_merged_date BETWEEN '{FROM_DATE}' AND '{TO_DATE}'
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
    """,

    # ─── 5. COPILOT AGGREGATE (AI Requests: 57M, Completions: 695.9M, Activity: 5.6M) ───
    "05_copilot_aggregate": f"""
        SELECT
          COUNT(*) AS total_records,
          COUNT(DISTINCT get_json_object(CAST(report AS STRING), '$.user_login')) AS distinct_users,
          SUM(COALESCE(TRY_CAST(get_json_object(CAST(report AS STRING), '$.code_generation_activity_count') AS BIGINT), 0)) AS total_code_gen,
          SUM(COALESCE(TRY_CAST(get_json_object(CAST(report AS STRING), '$.code_acceptance_activity_count') AS BIGINT), 0)) AS total_code_accept,
          SUM(COALESCE(TRY_CAST(get_json_object(CAST(report AS STRING), '$.loc_added_sum') AS BIGINT), 0)) AS total_loc_added,
          SUM(COALESCE(TRY_CAST(get_json_object(CAST(report AS STRING), '$.loc_deleted_sum') AS BIGINT), 0)) AS total_loc_deleted,
          SUM(COALESCE(TRY_CAST(get_json_object(CAST(report AS STRING), '$.loc_suggested_to_add_sum') AS BIGINT), 0)) AS total_loc_suggested_add,
          SUM(COALESCE(TRY_CAST(get_json_object(CAST(report AS STRING), '$.loc_suggested_to_delete_sum') AS BIGINT), 0)) AS total_loc_suggested_del
        FROM {CATALOG}.source_to_stage.raw_github_copilot_28_days_user_metrics_variant_temp
        WHERE get_json_object(CAST(report AS STRING), '$.day')
          BETWEEN '{FROM_DATE}' AND '{TO_DATE}'
    """,

    # ─── 6. AI-ASSISTED COMMITS (UI: 136.1K) — ai_tool is ARRAY<STRING> ───
    "06_ai_assisted_commits": f"""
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
        FROM {CATALOG}.consumption_layer.commits_prs
        WHERE commit_date BETWEEN '{FROM_DATE}' AND '{TO_DATE}'
    """,

    # ─── 7. JIRA ISSUES (UI: 107.5K resolved, 13.2K features) ───
    "07_jira_issues": f"""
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
          FROM {CATALOG}.base_datasets.v_itsm_issues_hist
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
            AND resolved_date BETWEEN '{FROM_DATE}' AND '{TO_DATE}'
        )
        SELECT
          COUNT(*) AS issues_resolved,
          SUM(CASE WHEN LOWER(TRIM(issue_type)) IN ('epic', 'story') THEN 1 ELSE 0 END) AS features_shipped,
          SUM(story_pts) AS total_story_points
        FROM resolved
    """,

    # ─── 8. DEVELOPER COUNT per source ───
    "08_developer_count_per_source": f"""
        SELECT 'GitHub Commits (author email)' AS source,
          COUNT(DISTINCT LOWER(TRIM(get_json_object(CAST(commit_details AS STRING), '$.commit.author.email')))) AS devs
        FROM {CATALOG}.source_to_stage.raw_github_commits_rest_api
        UNION ALL
        SELECT 'GitHub Teams Members (assignee_login)',
          COUNT(DISTINCT LOWER(TRIM(assignee_login)))
        FROM {CATALOG}.source_to_stage.raw_github_teams_members
        UNION ALL
        SELECT 'Copilot (user_login)',
          COUNT(DISTINCT LOWER(TRIM(get_json_object(CAST(report AS STRING), '$.user_login'))))
        FROM {CATALOG}.source_to_stage.raw_github_copilot_28_days_user_metrics_variant_temp
        UNION ALL
        SELECT 'Jira (assignee_email)',
          COUNT(DISTINCT LOWER(TRIM(assignee_email)))
        FROM {CATALOG}.base_datasets.v_itsm_issues_hist
        UNION ALL
        SELECT 'CL commits_prs (github_handle)',
          COUNT(DISTINCT LOWER(TRIM(github_handle)))
        FROM {CATALOG}.consumption_layer.commits_prs
        UNION ALL
        SELECT 'CL commits_prs PRs (pr_user_name)',
          COUNT(DISTINCT LOWER(TRIM(pr_user_name)))
        FROM {CATALOG}.consumption_layer.commits_prs
    """,

    # ─── 9. COPILOT IDENTITY MAPPING — assignee_login (not "login") ───
    "09_copilot_identity_mapping": f"""
        WITH copilot_users AS (
          SELECT DISTINCT
            LOWER(TRIM(get_json_object(CAST(report AS STRING), '$.user_login'))) AS user_login
          FROM {CATALOG}.source_to_stage.raw_github_copilot_28_days_user_metrics_variant_temp
        )
        SELECT
          COUNT(*) AS total_copilot_users,
          SUM(CASE WHEN m.assignee_login IS NOT NULL THEN 1 ELSE 0 END) AS mapped_to_team,
          SUM(CASE WHEN m.assignee_login IS NULL THEN 1 ELSE 0 END) AS unmapped
        FROM copilot_users c
        LEFT JOIN (
          SELECT DISTINCT LOWER(TRIM(assignee_login)) AS assignee_login
          FROM {CATALOG}.source_to_stage.raw_github_teams_members
        ) m ON c.user_login = m.assignee_login
    """,

    # ─── 10. CONSUMPTION LAYER SUMMARY — ai_tool is ARRAY<STRING> ───
    "10_consumption_layer_summary": f"""
        SELECT
          COUNT(DISTINCT commit_id) AS distinct_commits,
          COUNT(DISTINCT CASE WHEN merge_status = true THEN pr_id END) AS distinct_merged_prs,
          COUNT(DISTINCT CASE WHEN array_contains(ai_tool, 'github copilot') THEN commit_id END) AS copilot_ai_tool,
          COUNT(DISTINCT CASE WHEN copilot_commit_flag = 'Y' THEN commit_id END) AS copilot_flag_y,
          COUNT(DISTINCT CASE WHEN SIZE(ai_tool) > 0 THEN commit_id END) AS any_ai_tool
        FROM {CATALOG}.consumption_layer.commits_prs
        WHERE commit_date BETWEEN '{FROM_DATE}' AND '{TO_DATE}'
    """,

    # ─── 11. AI TOOL DISTRIBUTION ───
    "11_ai_tool_distribution": f"""
        SELECT
          CASE WHEN SIZE(ai_tool) = 0 THEN 'none' ELSE CONCAT_WS(',', ai_tool) END AS ai_tools,
          copilot_commit_flag, cursor_commit_flag, windsurf_commit_flag,
          COUNT(DISTINCT commit_id) AS commits
        FROM {CATALOG}.consumption_layer.commits_prs
        WHERE commit_date BETWEEN '{FROM_DATE}' AND '{TO_DATE}'
        GROUP BY 1, 2, 3, 4
        ORDER BY commits DESC
        LIMIT 20
    """,

    # ─── 12. TOP DEVELOPERS BY COMMITS ───
    "12_top_devs_by_commits": f"""
        SELECT
          get_json_object(CAST(commit_details AS STRING), '$.commit.author.email') AS author_email,
          get_json_object(CAST(commit_details AS STRING), '$.commit.author.name') AS author_name,
          COUNT(DISTINCT get_json_object(CAST(commit_details AS STRING), '$.sha')) AS commits
        FROM {CATALOG}.source_to_stage.raw_github_commits_rest_api
        WHERE get_json_object(CAST(commit_details AS STRING), '$.commit.author.date')
          BETWEEN '{FROM_DATE}' AND '{TO_DATE}'
        GROUP BY 1, 2
        ORDER BY commits DESC
        LIMIT 15
    """,

    # ─── 13. TOP DEVELOPERS BY PRs (from consumption_layer) ───
    "13_top_devs_by_prs": f"""
        SELECT
          pr_user_name AS author_login,
          COUNT(DISTINCT CASE WHEN merge_status = true THEN pr_id END) AS prs_merged
        FROM {CATALOG}.consumption_layer.commits_prs
        WHERE pr_merged_date BETWEEN '{FROM_DATE}' AND '{TO_DATE}'
        GROUP BY 1
        HAVING prs_merged > 0
        ORDER BY prs_merged DESC
        LIMIT 15
    """,

    # ─── 14. COPILOT TOP USERS BY LOC ───
    "14_copilot_top_users": f"""
        SELECT
          get_json_object(CAST(report AS STRING), '$.user_login') AS user_login,
          CAST(SUM(COALESCE(TRY_CAST(get_json_object(CAST(report AS STRING), '$.loc_added_sum') AS BIGINT), 0)) AS BIGINT) AS loc_added,
          CAST(SUM(COALESCE(TRY_CAST(get_json_object(CAST(report AS STRING), '$.code_generation_activity_count') AS BIGINT), 0)) AS BIGINT) AS code_gen,
          CAST(SUM(COALESCE(TRY_CAST(get_json_object(CAST(report AS STRING), '$.code_acceptance_activity_count') AS BIGINT), 0)) AS BIGINT) AS code_accept
        FROM {CATALOG}.source_to_stage.raw_github_copilot_28_days_user_metrics_variant_temp
        WHERE get_json_object(CAST(report AS STRING), '$.day')
          BETWEEN '{FROM_DATE}' AND '{TO_DATE}'
        GROUP BY 1
        ORDER BY loc_added DESC
        LIMIT 15
    """,

    # ─── 15. JIRA DISTINCT STATUSES (for reference) ───
    "15_jira_distinct_statuses": f"""
        SELECT LOWER(TRIM(issue_status)) AS status_val, COUNT(*) AS cnt
        FROM {CATALOG}.base_datasets.v_itsm_issues_hist
        GROUP BY LOWER(TRIM(issue_status))
        ORDER BY cnt DESC
        LIMIT 30
    """,
}


def run_all():
    print(f"""
======================================================================
HONEYWELL SANDBOX — Tokenomics Validation (FINAL CORRECTED)
Catalog: {CATALOG}  |  Period: {FROM_DATE} → {TO_DATE}
======================================================================

SCHEMA CORRECTIONS APPLIED:
  ✓ PR data from consumption_layer.commits_prs (raw PR table doesn't exist)
  ✓ ai_tool is ARRAY<STRING> — using array_contains() / SIZE()
  ✓ issue_status (not "status") in v_itsm_issues_hist
  ✓ assignee_login (not "login") in raw_github_teams_members
  ✓ Individual flag columns: copilot_commit_flag, cursor_commit_flag, etc.
  ✗ v_cursor_billing — skipped (table doesn't exist)
  ✗ raw_github_pull_requests_rest_api — skipped (table doesn't exist)

UI Expected Values:
  Commits: 354.7K | PRs Merged: 55.7K | Cycle Time: 47.4h
  AI Requests: 57M | AI Tab Completions: 695.9M | AI Activity: 5.6M
  AI-Assisted Commits: 136.1K | Features Shipped: 13.2K
  Issues Resolved: 107.5K | Engineers: 9,643 / 9,475 (ETL)
======================================================================
""")

    for name, sql in QUERIES.items():
        print(f"\n▶ {name}")
        print(f"  SQL: {sql.strip()[:80]}...")
        try:
            result = spark.sql(sql)
            rows = result.collect()
            print(f"  ✓ OK — {len(rows)} row(s)")
            for row in rows[:15]:
                print(f"    {row.asDict()}")
            if len(rows) > 15:
                print(f"    ... ({len(rows) - 15} more rows)")
        except Exception as e:
            print(f"  ✗ ERROR: {str(e)[:300]}")

    print(f"""
======================================================================
DONE — All queries executed (FINAL CORRECTED)
======================================================================
""")


run_all()
