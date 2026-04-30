const { call } = require('../../../utils/request')
const { guardRole } = require('../../../utils/role-guard')
const { getMerchantId } = require('../../../utils/app-session')
const { markDirty } = require('../../../utils/cache-dirty')

Page({
  data: {
    merchantId: '',
    verificationMode: 'scan', // scan 或 manual
    pickupCode: '',
    orderInfo: null,
    location: null,
    verifying: false,
    scanning: false,
    validating: false,
    verifyResult: null
  },

  onLoad(options) {
    if (!guardRole('merchant', { noPermissionText: '仅商户可使用该功能' })) return
    
    const merchantId = options.merchantId || getMerchantId(getApp())
    if (!merchantId) {
      wx.showModal({
        title: '提示',
        content: '请先选择商户',
        showCancel: false,
        success: () => wx.navigateBack()
      })
      return
    }

    this.setData({ merchantId })

    // 如果有传入取货码，直接验证
    if (options.pickupCode) {
      this.setData({ 
        pickupCode: options.pickupCode,
        verificationMode: 'manual'
      })
      this.onValidateCode()
    } else {
      // 默认获取位置
      this.getLocation()
    }
  },

  // 获取当前位置
  getLocation() {
    wx.getLocation({
      type: 'gcj02',
      success: (res) => {
        // 逆地理编码获取地址（可选）
        this.setData({
          location: {
            latitude: res.latitude,
            longitude: res.longitude,
            address: '已获取位置信息'
          }
        })
      },
      fail: () => {
        console.warn('获取位置失败')
      }
    })
  },

  // 切换核销方式
  onModeChange(e) {
    this.setData({
      verificationMode: e.detail,
      orderInfo: null,
      verifyResult: null
    })
  },

  // 扫码核销
  onScanCode() {
    if (this.data.scanning) return
    
    this.setData({ scanning: true })
    
    wx.scanCode({
      onlyFromCamera: true,
      scanType: ['qrCode', 'barCode'],
      success: (res) => {
        const parsed = this.parsePickupCode(res.result)
        
        if (!parsed.pickupCode) {
          wx.showToast({ title: '未识别到核销码', icon: 'none' })
          return
        }

        // 如果扫码结果包含商户ID，验证是否匹配
        if (parsed.merchantId && parsed.merchantId !== this.data.merchantId) {
          wx.showModal({
            title: '提示',
            content: '该订单不属于当前商户',
            showCancel: false
          })
          return
        }

        this.setData({ 
          pickupCode: parsed.pickupCode,
          verificationMode: 'manual'
        })

        // 自动验证
        this.onValidateCode()
      },
      fail: (err) => {
        if (err.errMsg.indexOf('cancel') === -1) {
          wx.showToast({ title: '扫码失败', icon: 'none' })
        }
      },
      complete: () => {
        this.setData({ scanning: false })
      }
    })
  },

  // 解析取货码（支持多种格式）
  parsePickupCode(rawText) {
    const raw = String(rawText || '').trim()
    if (!raw) return { pickupCode: '', merchantId: '' }

    // 1. 纯6位数字
    if (/^\d{6}$/.test(raw)) {
      return { pickupCode: raw, merchantId: '' }
    }

    // 2. JSON格式（二维码内容）
    try {
      const json = JSON.parse(raw)
      if (json.t === 'HYPC') {
        return {
          pickupCode: String(json.c || ''),
          merchantId: String(json.m || '')
        }
      }
    } catch (e) {
      // 不是JSON格式
    }

    // 3. URL参数格式
    const queryIndex = raw.indexOf('?')
    if (queryIndex >= 0) {
      const queryString = raw.slice(queryIndex + 1)
      const pairs = queryString.split('&')
      let pickupCode = ''
      let merchantId = ''
      
      for (const pair of pairs) {
        const [key, value] = pair.split('=')
        if (key === 'pickupCode' || key === 'code') {
          pickupCode = value
        } else if (key === 'merchantId' || key === 'm') {
          merchantId = value
        }
      }
      
      return { pickupCode, merchantId }
    }

    return { pickupCode: raw, merchantId: '' }
  },

  // 输入取货码
  onPickupCodeInput(e) {
    const value = String(e.detail.value || '').trim()
    // 只允许数字，最多6位
    const code = value.replace(/\D/g, '').slice(0, 6)
    this.setData({ pickupCode: code })
  },

  // 输入商户ID
  onMerchantIdInput(e) {
    this.setData({ merchantId: String(e.detail.value || '').trim() })
  },

  // 验证取货码
  async onValidateCode() {
    if (!this.data.pickupCode || !this.data.merchantId) {
      wx.showToast({ title: '请填写完整信息', icon: 'none' })
      return
    }

    if (this.data.validating) return
    
    this.setData({ validating: true })

    try {
      const res = await call('pickup-verification', {
        action: 'validatePickupCode',
        pickupCode: this.data.pickupCode,
        merchantId: this.data.merchantId
      }, { loading: true, loadingText: '验证中...' })

      if (res && res.code === 0) {
        this.setData({
          orderInfo: res.data,
          verifyResult: null
        })
        wx.showToast({ title: '验证成功', icon: 'success' })
      } else {
        this.setData({
          orderInfo: null,
          verifyResult: {
            success: false,
            message: res.message || '验证失败'
          }
        })
      }
    } catch (e) {
      this.setData({
        orderInfo: null,
        verifyResult: {
          success: false,
          message: '网络错误，请稍后重试'
        }
      })
    } finally {
      this.setData({ validating: false })
    }
  },

  // 确认核销
  async onConfirmVerify() {
    if (!this.data.orderInfo || this.data.verifying) return

    wx.showModal({
      title: '确认核销',
      content: '核销后订单将标记为已完成，是否继续？',
      confirmText: '确认核销',
      confirmColor: '#07c160',
      success: async (modalRes) => {
        if (modalRes.confirm) {
          await this.performVerify()
        }
      }
    })
  },

  // 执行核销
  async performVerify() {
    const order = this.data.orderInfo
    if (!order || this.data.verifying) return

    this.setData({ verifying: true })

    try {
      const res = await call('pickup-verification', {
        action: 'verifyPickup',
        orderId: order.orderId,
        pickupCode: order.pickupCode,
        merchantId: this.data.merchantId,
        location: this.data.location
      }, { loading: true, loadingText: '核销中...' })

      if (res && res.code === 0) {
        // 核销成功
        this.setData({
          verifyResult: {
            success: true,
            message: '核销成功'
          },
          orderInfo: null
        })

        // 标记缓存失效
        markDirty('merchant:dashboard', { merchantId: this.data.merchantId })
        markDirty('merchant:order:list', { merchantId: this.data.merchantId })

        // 震动反馈
        if (typeof wx.vibrateShort === 'function') {
          wx.vibrateShort({ type: 'heavy' })
        }

        // 3秒后返回
        setTimeout(() => {
          wx.navigateBack()
        }, 2000)
      } else {
        this.setData({
          verifyResult: {
            success: false,
            message: res.message || '核销失败'
          }
        })
      }
    } catch (e) {
      this.setData({
        verifyResult: {
          success: false,
          message: '网络错误，请稍后重试'
        }
      })
    } finally {
      this.setData({ verifying: false })
    }
  },

  // 取消
  onCancel() {
    this.setData({
      orderInfo: null,
      verifyResult: null,
      pickupCode: ''
    })
  },

  // 格式化时间
  formatTime(timestamp) {
    if (!timestamp) return '-'
    const date = new Date(timestamp)
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const day = String(date.getDate()).padStart(2, '0')
    const hour = String(date.getHours()).padStart(2, '0')
    const minute = String(date.getMinutes()).padStart(2, '0')
    return `${month}-${day} ${hour}:${minute}`
  },

  // 格式化金额（分 -> 元）
  formatAmount(amountInCent) {
    const amount = Number(amountInCent || 0) / 100
    return `¥${amount.toFixed(2)}`
  },

  // 返回
  onBack() {
    wx.navigateBack()
  }
})
