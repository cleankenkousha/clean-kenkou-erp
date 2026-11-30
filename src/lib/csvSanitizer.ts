/**
 * CSV / Excel エクスポート時の数式インジェクション（Formula Injection）防止ヘルパー
 * 先頭が =, +, -, @, タブ, 改行 で始まる文字列セルを無害化する
 */
const FORMULA_PREFIX_REGEX = /^[=+\-@\t\r]/

export function sanitizeSpreadsheetCell(val: string | number | null | undefined): string {
  if (val === null || val === undefined) return ''
  const str = String(val)
  if (!str) return ''
  const trimmed = str.trimStart()
  if (FORMULA_PREFIX_REGEX.test(str) || FORMULA_PREFIX_REGEX.test(trimmed)) {
    return `'${str}`
  }
  return str
}

export function formatCsvCell(val: string | number | null | undefined): string {
  const safe = sanitizeSpreadsheetCell(val)
  return `"${safe.replace(/"/g, '""')}"`
}
