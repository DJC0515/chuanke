const { guardRole } = require('../../../utils/role-guard')

Page({
  data: {
    loggingOut: false,
    menus: [
      { name: '首页轮播', path: '/pages/admin/banners/banners' },
      { name: '公告维护', path: '/pages/admin/notice/notice' },
      { name: '手动开通店铺', path: '/pages/admin/shop-open/shop-open' },
      { name: '提现审核', path: '/pages/admin/withdrawals/withdrawals' },
      { name: '支付设置', path: '/pages/admin/pay-config/pay-config' },
      { name: '退款仲裁', path: '/pages/admin/refund/list/list' },
      { name: '评价管理', path: '/pages/admin/reviews/reviews' },
      { name: '客服信息设置', path: '/pages/admin/contact/contact' }
    ]
  },

  onLoad() {
    if (!guardRole('admin', { noPermissionText: '仅管理员可使用该功能' })) return
  },

  onShow() {
    if (!guardRole('admin', { noPermissionText: '仅管理员可使用该功能' })) return
  },

  onMenuTap(e) {
    const path = String(e.currentTarget.dataset.path || '')
    if (!path) return
    wx.navigateTo({ url: path })
  },

  /** 进入用户端预览（学生视角），账号仍为管理员 */
  onPreviewUserTap() {
    const app = getApp()
    if (app && typeof app.enterAdminUserPreview === 'function') {
      app.enterAdminUserPreview()
    }
  },

  async onLogoutTap() {
    if (this.data.loggingOut) return
    this.setData({ loggingOut: true })
    try {
      await getApp().logout()
      wx.reLaunch({ url: '/pages/auth/login/login' })
    } finally {
      this.setData({ loggingOut: false })
    }
  }
})
