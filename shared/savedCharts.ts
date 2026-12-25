// Read old layouts without exposing retired metrics to new API requests.
// JSON.parse visits children first, so a template can follow its first surviving row.
export function restoreSavedCharts(key: string, value: unknown): unknown {
  if (key === 'series' && Array.isArray(value) && value.some(row => row?.metric === 'license')) {
    const rows = value.filter(row => row?.metric !== 'license')
    if (!rows.length) return undefined
    // A standalone series must have a left axis and an explicit display type.
    if (rows.length === 1 && rows[0] && typeof rows[0] === 'object') {
      rows[0].axis = 'left'
      rows[0].type ??= 'bar'
      delete rows[0].primary
    }
    return rows
  }
  if (value && typeof value === 'object' && 'view' in value && 'series' in value &&
    value.view && typeof value.view === 'object' && 'metric' in value.view &&
    value.view.metric === 'license' && Array.isArray(value.series)) {
    value.view.metric = value.series[0]?.metric
  }
  return value
}
