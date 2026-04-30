/**
 * 首页轮播图：查询 banners 集合中「未下架且当前时间在生效范围内」的记录，按 sortOrder 升序返回。
 * 注意：不使用 where({ enabled: true })，因缺省 enabled 字段的旧数据也应展示（与后台 adminList 的「enabled !== false」一致）。
 *
 * 依赖集合：banners
 * 返回：{ code: 0, data: { list: [...] } }
 */
const cloud = require('wx-server-sdk')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()

function success(data) {
  return { code: 0, message: 'ok', data }
}

function fail(code, message) {
  return { code, message, data: null }
}

/** 与后台列表一致：仅明确为 false 时视为下架 */
function isBannerRowEnabled(row) {
  return row && row.enabled !== false
}

function parseTimeMs(v) {
  if (v == null || v === '') return null
  const s = String(v).trim()
  const normalized = s.includes('T') ? s : s.replace(/-/g, '/')
  const t = new Date(normalized).getTime()
  return Number.isFinite(t) ? t : null
}

function isWithinWindow(row, nowMs) {
  const st = parseTimeMs(row.startTime)
  const et = parseTimeMs(row.endTime)
  if (st != null && nowMs < st) return false
  if (et != null && nowMs > et) return false
  return true
}

exports.main = async () => {
  try {
    const nowMs = Date.now()
    const res = await db.collection('banners').limit(100).get().catch(() => ({ data: [] }))

    const rows = Array.isArray(res.data) ? res.data : []
    const filtered = rows
      .filter((row) => isBannerRowEnabled(row))
      .filter((row) => isWithinWindow(row, nowMs))
      .sort((a, b) => {
        const sa = Number(a.sortOrder)
        const sb = Number(b.sortOrder)
        const na = Number.isFinite(sa) ? sa : 0
        const nb = Number.isFinite(sb) ? sb : 0
        return na - nb
      })
      .slice(0, 30)

    const list = filtered
      .map((doc) => ({
        id: doc._id,
        imageUrl: String(doc.imageUrl || '').trim(),
        title: String(doc.title || '').trim(),
        subTitle: String(doc.subTitle || '').trim(),
        targetType: String(doc.targetType || 'none').trim() || 'none',
        targetValue: String(doc.targetValue != null ? doc.targetValue : '').trim(),
        targetPath: String(doc.targetPath != null ? doc.targetPath : '').trim()
      }))
      .filter((item) => !!item.imageUrl)

    return success({ list })
  } catch (e) {
    console.error('getHomeBanners', e)
    return fail(500, e && e.message ? String(e.message) : '服务异常')
  }
}
