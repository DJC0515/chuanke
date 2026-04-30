/**
 * 管理员「用户端预览」提示条：仅 globalData.adminUserPreviewMode 且账号为 admin 时显示
 */
Component({
  properties: {
    /** true：嵌入页面流（用于自定义导航页，避免遮挡） */
    embedded: {
      type: Boolean,
      value: false
    }
  },

  data: {
    visible: false
  },

  lifetimes: {
    attached() {
      this.refreshVisible()
    }
  },

  pageLifetimes: {
    show() {
      this.refreshVisible()
    }
  },

  methods: {
    refreshVisible() {
      const app = getApp()
      const g = app.globalData || {}
      const prof = wx.getStorageSync('userProfile') || g.userInfo || {}
      const isAdmin = String((prof && prof.role) || '').trim() === 'admin'
      const visible = !!(g.adminUserPreviewMode && isAdmin)
      if (visible !== this.data.visible) {
        this.setData({ visible })
      }
    },

    onExitTap() {
      const a = getApp()
      if (a && typeof a.exitAdminUserPreview === 'function') {
        a.exitAdminUserPreview()
      }
    }
  }
})
