const { performWechatProfileLogin, handleProfileLoginError } = require('../../../utils/wechatProfileLogin')
const { getProfileAuthorized } = require('../../../utils/app-session')



Page({

  data: {

    logging: false,

    // 须先勾选，再点击「同意并登录」调起 getUserProfile

    agreedConsent: false

  },



  onShow() {

    const app = getApp()

    if (getProfileAuthorized(app)) {
      app.navigateByRole()
    }

  },



  /** 用户勾选/取消同意授权 */

  onConsentChange(e) {

    const values = e.detail.value || []

    this.setData({ agreedConsent: values.indexOf('agree') >= 0 })

  },



  /** 点击登录：调起 wx.getUserProfile，自动获取头像与昵称 */

  async onLoginTap() {

    if (this.data.logging) return

    if (!this.data.agreedConsent) {

      wx.showToast({ title: '请先勾选同意授权', icon: 'none' })

      return

    }



    this.setData({ logging: true })

    try {

      const profile = await performWechatProfileLogin()

      if (profile) {

        wx.showToast({ title: '登录成功', icon: 'success' })

        setTimeout(() => {

          getApp().navigateByRole()

        }, 120)

      }

    } catch (err) {

      handleProfileLoginError(err)

    } finally {

      this.setData({ logging: false })

    }

  }

})

