/**
 * 预约时段工具 — 企业级：统一过期判断 + 预约人数上限
 * @param {Array} rawSlots 云端返回的原始时段数组
 * @param {string} dateText YYYY-MM-DD 格式日期
 * @returns {Array} 含 available/availableText/slotDetailText/expired 的时段数组
 */
function enrichSlots(rawSlots, dateText) {
  const todayText = formatTodayText()
  const isToday = String(dateText || '') === todayText
  const nowMinutes = isToday ? getNowMinutes() : -1

  return (Array.isArray(rawSlots) ? rawSlots : []).map((item) => {
    const maxBookings = Math.max(1, Math.floor(Number(item && item.maxBookings)))
    const bookedCount = Math.max(0, Math.floor(Number(item && item.bookedCount)))
    const remainingCount = Math.max(0, maxBookings - bookedCount)
    const capacityOk = remainingCount > 0

    // 今天已过时段：结束时间 < 当前时间 → 不可约
    const slotEndMinutes = timeToMinutes(item && item.end)
    const expired = isToday && slotEndMinutes >= 0 && slotEndMinutes <= nowMinutes

    const available = capacityOk && !expired

    let availableText
    if (expired) {
      availableText = '已结束'
    } else if (capacityOk) {
      availableText = `可约（${remainingCount}/${maxBookings}）`
    } else {
      availableText = `已约满（${bookedCount}/${maxBookings}）`
    }

    return {
      ...item,
      maxBookings,
      bookedCount,
      remainingCount,
      available,
      expired,
      availableText,
      slotDetailText: `已约 ${bookedCount} 人 / 上限 ${maxBookings} 人`
    }
  })
}

/** YYYY-MM-DD */
function formatTodayText() {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** HH:mm → 从00:00开始的分钟数 */
function timeToMinutes(time) {
  const t = String(time || '').trim()
  if (!t || !t.includes(':')) return -1
  const [h, m] = t.split(':').map((x) => Number(x || 0))
  if (!Number.isFinite(h) || !Number.isFinite(m)) return -1
  return h * 60 + m
}

/** 当前时间从00:00开始的分钟数 */
function getNowMinutes() {
  const d = new Date()
  return d.getHours() * 60 + d.getMinutes()
}

module.exports = { enrichSlots }
