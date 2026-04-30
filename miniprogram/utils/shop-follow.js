/**
 * 店铺关注：网络检测、与云函数 follow/unfollow 配合
 */

const { getOpenid, ensureOpenidOrLogin } = require('./app-session')

function getNetworkOk() {
  return new Promise((resolve) => {
    wx.getNetworkType({
      success: (res) => resolve(res.networkType !== 'none'),
      fail: () => resolve(true)
    })
  })
}

/**
 * @param {object} opts
 * @param {boolean} opts.followed 当前是否已关注
 * @param {string} opts.merchantId
 * @param {function} opts.onOk ({ following, followerCount })
 */
async function runFollowToggle(opts) {
  const { followed, merchantId, onOk } = opts
  const mid = String(merchantId || '').trim()
  if (!mid) return { ok: false, reason: 'no_id' }
  const netOk = await getNetworkOk()
  if (!netOk) {
    wx.showToast({ title: '网络不可用，请检查连接', icon: 'none' })
    return { ok: false, reason: 'offline' }
  }
  const app = getApp()
  await ensureOpenidOrLogin(app)
  if (!getOpenid(app)) {
    wx.showToast({ title: '请先登录', icon: 'none' })
    return { ok: false, reason: 'no_login' }
  }
  const { call } = require('./request')
  const action = followed ? 'unfollowMerchant' : 'followMerchant'
  const res = await call('merchant', { action, merchantId: mid }, { showError: false, loading: false, logPerformance: false })
  if (res && res.code === 0 && res.data) {
    if (typeof onOk === 'function') onOk(res.data)
    wx.showToast({
      title: res.data.following ? '关注成功' : '已取消关注',
      icon: 'success'
    })
    return { ok: true, data: res.data }
  }
  wx.showToast({ title: '操作失败，请稍后重试', icon: 'none' })
  return { ok: false, reason: 'api' }
}

module.exports = {
  getNetworkOk,
  runFollowToggle
}
