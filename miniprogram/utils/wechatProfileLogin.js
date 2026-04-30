/**
 * 在用户点击事件中调用 wx.getUserProfile，自动获取头像与昵称并写入云端
 * 供 pages/auth/login 与 pages/profile 未登录态共用
 */

async function performWechatProfileLogin() {
  if (!wx.cloud) {
    wx.showToast({ title: '请使用支持云开发的基础库', icon: 'none' })
    return null
  }

  const profileRes = await new Promise((resolve, reject) => {
    wx.getUserProfile({
      desc: '用于登录身份识别与个人中心展示',
      success: resolve,
      fail: reject
    })
  })

  const userInfo = (profileRes && profileRes.userInfo) || {}
  const nickName = String(userInfo.nickName || '').trim()
  let avatarUrl = String(userInfo.avatarUrl || '').trim()

  if (!nickName) {
    wx.showToast({ title: '未获取到昵称', icon: 'none' })
    return null
  }

  if (avatarUrl && /^https:\/\//.test(avatarUrl)) {
    try {
      const dl = await wx.downloadFile({ url: avatarUrl })
      if (dl.statusCode === 200 && dl.tempFilePath) {
        const up = await wx.cloud.uploadFile({
          cloudPath: `avatars/${Date.now()}_${Math.random().toString(36).slice(2, 10)}.jpg`,
          filePath: dl.tempFilePath
        })
        if (up && up.fileID) {
          avatarUrl = up.fileID
        }
      }
    } catch (e) {
      // 转存失败时仍尝试使用原始 https 链接
    }
  }

  const profile = await getApp().updateUserProfile({
    nickName,
    avatarUrl,
    gender: userInfo.gender !== undefined && userInfo.gender !== null ? Number(userInfo.gender) : 0,
    country: String(userInfo.country || ''),
    province: String(userInfo.province || ''),
    city: String(userInfo.city || ''),
    language: String(userInfo.language || '')
  })
  if (!profile) {
    wx.showToast({ title: '登录失败，请重试', icon: 'none' })
    return null
  }
  return profile
}

function handleProfileLoginError(err) {
  const msg = (err && err.errMsg) || String(err || '')
  if (msg.indexOf('getUserProfile:fail') !== -1 || msg.indexOf('auth deny') !== -1) {
    wx.showToast({ title: '需要授权才能登录', icon: 'none' })
  } else {
    wx.showToast({ title: msg || '登录失败', icon: 'none' })
  }
}

module.exports = {
  performWechatProfileLogin,
  handleProfileLoginError
}
