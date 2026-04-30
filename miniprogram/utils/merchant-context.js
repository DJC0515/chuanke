const { getMerchantId, getShops } = require('./app-session')

/**
 * 当前登录用户是否可管理该店铺（当前 globalData.merchantId 或可管理店铺列表），
 * 用于禁止与本人店铺私聊、隐藏关注等。
 * @param {WechatMiniprogram.App.Instance} app getApp() 返回值
 * @param {string} merchantId 店铺 ID
 */
function isUserManagingMerchant(app, merchantId) {
  const mid = String(merchantId || '').trim()
  if (!mid) return false
  const saved = String(getMerchantId(app)).trim()
  if (saved && saved === mid) return true
  const shops = getShops(app)
  return shops.some((s) => String(s.merchantId || '') === mid)
}

module.exports = {
  isUserManagingMerchant
}
