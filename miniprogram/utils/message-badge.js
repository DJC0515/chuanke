/**
 * 底部 Tab「消息」未读角标：与 conversations 未读字段闭环
 * tabBar.list 中「消息」为第 3 项，index = 2
 */
const { call } = require('./request')
const { getOpenid, ensureOpenidOrLogin } = require('./app-session')

const MESSAGE_TAB_INDEX = 2

function clearMessageTabBadge() {
  wx.removeTabBarBadge({
    index: MESSAGE_TAB_INDEX,
    fail: () => {}
  })
}

/**
 * 根据云端未读总数刷新 Tab 角标（非 Tab 页调用亦生效）
 */
async function syncMessageTabBadge() {
  const app = getApp()
  await ensureOpenidOrLogin(app)
  if (!getOpenid(app)) {
    clearMessageTabBadge()
    return
  }
  const res = await call('im', { action: 'getUnreadTotal' }, { showError: false })
  if (!res || res.code !== 0 || !res.data) {
    clearMessageTabBadge()
    return
  }
  const total = Number(res.data.total || 0)
  if (total > 0) {
    wx.setTabBarBadge({
      index: MESSAGE_TAB_INDEX,
      text: total > 99 ? '99+' : String(total),
      fail: () => {}
    })
  } else {
    clearMessageTabBadge()
  }
}

module.exports = {
  syncMessageTabBadge,
  clearMessageTabBadge,
  MESSAGE_TAB_INDEX
}
