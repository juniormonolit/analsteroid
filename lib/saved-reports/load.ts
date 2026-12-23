// Сохранённый отчёт по id с проверкой «можно ли открыть» — общая для «Продаж» и «Маркетинга».
import type { SavedReport } from './types';

interface Db { query<T extends object>(sql: string, params: unknown[]): Promise<{ rows: T[] }> }

export type SavedReportLookup =
  | { status: 'missing' }
  | { status: 'denied' }
  | { status: 'ok'; preset: SavedReport };

/** Чужой личный отчёт не открывается; свой и расшаренный — да. */
export async function loadSavedReport(db: Db, id: string, login: string): Promise<SavedReportLookup> {
  const res = await db.query<SavedReport>(
    `SELECT id, user_login AS "userLogin", report_slug AS "reportSlug", name,
            metric_ids AS "metricIds", deal_scope AS "dealScope",
            client_type AS "clientType", grouping,
            comparison_display AS "comparisonDisplay",
            product_group_mode AS "productGroupMode",
            department_ids AS "departmentIds",
            metric_highlights AS "metricHighlights",
            COALESCE(metric_display_modes, '{}'::jsonb) AS "metricDisplayModes",
            COALESCE(comparison_threshold, 5) AS "comparisonThreshold",
            COALESCE(pinned_metric_ids, '{}') AS "pinnedMetricIds",
            COALESCE(metric_decimal_overrides, '{}'::jsonb) AS "metricDecimalOverrides",
            COALESCE(metric_borders, '{}'::jsonb) AS "metricBorders",
            COALESCE(metric_threshold_overrides, '{}'::jsonb) AS "metricThresholdOverrides",
            sort_by AS "sortBy",
            sort_dir AS "sortDir",
            COALESCE(column_groups, '[]'::jsonb) AS "columnGroups",
            COALESCE(deal_filters, '[]'::jsonb) AS "dealFilters",
            COALESCE(accented_metric_ids, '{}') AS "accentedMetricIds",
            COALESCE(bar_metric_ids, '{}') AS "barMetricIds",
            COALESCE(heatmap_metric_ids, '{}') AS "heatmapMetricIds",
            COALESCE(heatmap_inverted_ids, '{}') AS "heatmapInvertedIds",
            colorize_metrics AS "colorizeMetrics",
            zebra AS "zebra",
            border_mode AS "borderMode",
            theme_accent AS "themeAccent",
            number_align AS "numberAlign",
            account_type AS "accountType",
            drilldown_duplicate_metrics AS "drilldownDuplicateMetrics",
            COALESCE(drilldown_metric_ids, '{}') AS "drilldownMetricIds",
            deal_fields AS "dealFields",
            drilldown_grouped AS "drilldownGrouped",
            source_dimension AS "sourceDimension",
            drilldown_dimension AS "drilldownDimension",
            period_unit AS "periodUnit",
            period_dimension AS "periodDimension",
            compare_mode AS "compareMode",
            is_shared AS "isShared",
            shared_section AS "sharedSection",
            period_mode AS "periodMode",
            relative_period AS "relativePeriod",
            comparison_mode AS "comparisonMode",
            fixed_period AS "fixedPeriod",
            fixed_comparison AS "fixedComparison",
            created_at AS "createdAt"
     FROM saved_reports
     WHERE id = $1 AND deleted_at IS NULL`,
    [id],
  );
  const preset = res.rows[0];
  if (!preset) return { status: 'missing' };
  if (preset.userLogin !== login && !preset.isShared) return { status: 'denied' };
  return { status: 'ok', preset };
}
