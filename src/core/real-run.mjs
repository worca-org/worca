export const DEMO_RUN_SQL = (alias = 'p') =>
  `json_extract(CASE WHEN json_valid(${alias}.run_setup) THEN ${alias}.run_setup END, '$.mock') = 1`;

export const REAL_RUN_SQL = (alias = 'p') =>
  `(${alias}.status = 'done' AND ${alias}.is_test IS NULL AND NOT COALESCE(${DEMO_RUN_SQL(alias)}, 0) AND (${alias}.total_cost_usd > 0 OR EXISTS (SELECT 1 FROM pipeline_steps rs WHERE rs.pipeline_id = ${alias}.id AND rs.cost_usd > 0)))`;
