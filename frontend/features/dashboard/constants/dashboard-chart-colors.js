// Shared, theme-aware dashboard palette. Legacy property names remain compatible
// with existing chart templates; CSS variables update on theme changes without
// rebuilding the chart or changing any chart data.
window.aureumDashboardChartColors = Object.freeze({
  gold: 'var(--brand-chart-primary, #1B63AD)',
  softGold: 'var(--brand-chart-secondary, #3694CF)',
  deepBrown: 'var(--brand-chart-tertiary, #163473)',
  softBeige: 'var(--brand-chart-quaternary, #7088A5)',
  success: 'var(--brand-chart-success, #2F6B4F)',
  warning: 'var(--brand-chart-warning, #C88A2D)',
  error: 'var(--brand-chart-danger, #B94A48)',
  muted: 'var(--brand-muted, #5A6580)'
});
