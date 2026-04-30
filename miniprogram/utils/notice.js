/**
 * 首页/商户端公告展示：时间、标签装饰与接口数据归一化（与商户工作台同源逻辑）
 */

function formatNoticeTime(raw) {
  const text = String(raw || '').trim()
  if (!text) return ''
  const ts = new Date(text.replace(/-/g, '/')).getTime()
  if (!Number.isFinite(ts)) return text
  const d = new Date(ts)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${y}-${m}-${day} ${hh}:${mm}`
}

function resolveNoticeTag(text, explicitTag) {
  const normalized = String(explicitTag || '').trim()
  if (normalized === '紧急' || normalized === '活动' || normalized === '通知') {
    return {
      text: normalized,
      cls: normalized === '紧急' ? 'tag-urgent' : (normalized === '活动' ? 'tag-activity' : 'tag-normal')
    }
  }
  const content = String(text || '')
  if (/(紧急|重要|预警)/.test(content)) return { text: '紧急', cls: 'tag-urgent' }
  if (/(活动|报名|招募)/.test(content)) return { text: '活动', cls: 'tag-activity' }
  return { text: '通知', cls: 'tag-normal' }
}

function decorateNoticeItem(item, index, fallbackPrefix) {
  const text = String(item?.text || '').trim()
  if (!text) return null
  const tag = resolveNoticeTag(text, item?.tag)
  return {
    id: String(item?.id || `${fallbackPrefix}_${index + 1}`),
    text,
    publishTime: String(item?.publishTime || item?.startTime || ''),
    displayTime: formatNoticeTime(item?.publishTime || item?.startTime || ''),
    tagText: tag.text,
    tagClass: tag.cls
  }
}

/**
 * 将 getHomeNotice / getMerchantNotice 等返回体转为列表项（含标签、展示时间）
 */
function normalizeNoticeItems(res) {
  if (!(res && res.code === 0 && res.data)) return []
  if (Array.isArray(res.data.noticeItems)) {
    return res.data.noticeItems.map((item, index) => decorateNoticeItem(item, index, 'notice')).filter((item) => !!item)
  }
  if (Array.isArray(res.data.notices)) {
    return res.data.notices
      .map((text, index) => decorateNoticeItem({ id: `notice_text_${index + 1}`, text, publishTime: '' }, index, 'notice_text'))
      .filter((item) => !!item)
  }
  return []
}

module.exports = {
  formatNoticeTime,
  resolveNoticeTag,
  decorateNoticeItem,
  normalizeNoticeItems
}
