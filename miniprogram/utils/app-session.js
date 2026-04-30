/**
 * 统一从 globalData 与本地缓存读取会话态，避免各页手写混用导致不一致。
 * 写入请仍使用 app.setRole、setMerchantId、setShopsFromAuth、refreshUserProfile 等。
 */

/**
 * @param {WechatMiniprogram.App.Instance} [app] 不传则 getApp()
 */
function getCurrentRole(app) {
  const a = app || getApp()
  const base = String((a.globalData && a.globalData.currentRole) || wx.getStorageSync('currentRole') || 'user')
  // 管理员用户端预览：界面逻辑按学生 user 处理（guardRole('admin') 走单独分支）
  if (a.globalData && a.globalData.adminUserPreviewMode) {
    const prof = getUserProfilePreferMemory(a)
    if (String((prof && prof.role) || '').trim() === 'admin') return 'user'
  }
  return base
}

function getProfileAuthorized(app) {
  const a = app || getApp()
  return Boolean((a.globalData && a.globalData.profileAuthorized) || wx.getStorageSync('profileAuthorized'))
}

/**
 * 当前选中的商户 ID（不含路由参数覆盖）
 */
function getMerchantId(app) {
  const a = app || getApp()
  return String((a.globalData && a.globalData.merchantId) || wx.getStorageSync('merchantId') || '').trim()
}

/**
 * 路由 query 中的 merchantId 优先，否则与 getMerchantId 一致
 * @param {WechatMiniprogram.App.Instance} app
 * @param {string} [routeMerchantId] options.merchantId
 */
function resolveMerchantId(app, routeMerchantId) {
  const fromRoute = String(routeMerchantId || '').trim()
  if (fromRoute) return fromRoute
  return getMerchantId(app)
}

/**
 * 展示用用户资料：优先内存 globalData.userInfo（与 ensureLogin / syncProfileView 一致）
 */
function getUserProfilePreferMemory(app) {
  const a = app || getApp()
  const cached = wx.getStorageSync('userProfile') || {}
  return (a.globalData && a.globalData.userInfo) || cached
}

/**
 * 编辑资料等场景：优先本地缓存（与授权写入时序相关），否则内存
 */
function getUserProfilePreferStorage(app) {
  const a = app || getApp()
  return wx.getStorageSync('userProfile') || (a.globalData && a.globalData.userInfo) || {}
}

/**
 * 可管理店铺列表：优先内存，否则读本地（冷启动后 onLaunch 会灌入 globalData）
 */
function getShops(app) {
  const a = app || getApp()
  const g = a.globalData && a.globalData.shops
  if (Array.isArray(g)) return g
  const s = wx.getStorageSync('shops')
  return Array.isArray(s) ? s : []
}

/**
 * 当前用户 openid（仅存在于 globalData，ensureLogin 成功后写入；无双写 Storage）
 */
function getOpenid(app) {
  const a = app || getApp()
  return String((a.globalData && a.globalData.openid) || '').trim()
}

/**
 * 仅需登录态即可的云调用前使用：已有 openid 则不再请求 auth.login，减少一次往返。
 * 需同步最新角色/资料/店铺绑定（如「我的」刷新）时请仍用 app.ensureLogin() 或 refreshUserProfile。
 * @returns {Promise<boolean>} 是否已具备 openid
 */
async function ensureOpenidOrLogin(app) {
  const a = app || getApp()
  if (getOpenid(a)) return true
  await a.ensureLogin().catch(() => null)
  return !!getOpenid(a)
}

module.exports = {
  getCurrentRole,
  getProfileAuthorized,
  getMerchantId,
  resolveMerchantId,
  getUserProfilePreferMemory,
  getUserProfilePreferStorage,
  getShops,
  getOpenid,
  ensureOpenidOrLogin
}
