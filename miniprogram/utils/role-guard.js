const { getCurrentRole, getProfileAuthorized, getUserProfilePreferMemory } = require('./app-session')

function guardRole(expectedRole, options = {}) {
  const app = getApp()
  const profileAuthorized = getProfileAuthorized(app)
  const noPermissionText = String(options.noPermissionText || '当前账号无权限访问该页面')
  const loginText = String(options.loginText || '请先登录')

  if (!profileAuthorized) {
    wx.showToast({ title: loginText, icon: 'none' })
    app.redirectToLoginIfNeeded()
    return false
  }

  const prof = getUserProfilePreferMemory(app)
  const accountRole = String((prof && prof.role) || '').trim()

  // 管理端页面：以账号资料 role 为准；预览学生端时禁止进入管理页，避免混用
  if (expectedRole === 'admin') {
    if (accountRole !== 'admin') {
      wx.showToast({ title: noPermissionText, icon: 'none' })
      setTimeout(() => {
        app.navigateByRole()
      }, 120)
      return false
    }
    if (app.globalData && app.globalData.adminUserPreviewMode) {
      wx.showModal({
        title: '当前为用户端预览',
        content: '请先点击顶部「返回管理后台」结束预览，再进入管理功能。',
        showCancel: false
      })
      return false
    }
    return true
  }

  const role = getCurrentRole(app)
  if (role !== expectedRole) {
    wx.showToast({ title: noPermissionText, icon: 'none' })
    setTimeout(() => {
      app.navigateByRole()
    }, 120)
    return false
  }

  return true
}

module.exports = {
  guardRole
}
