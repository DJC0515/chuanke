const { call } = require('../../../utils/request')
const { fenToYuan } = require('../../../utils/price')
const { handleBookingPaymentAfterCreate } = require('../../../utils/payment')
const { markDirty } = require('../../../utils/cache-dirty')
const { enrichSlots } = require('../../../utils/slot-helper')

function pad2(n) {
  return String(n).padStart(2, '0')
}

function toDateText(date) {
  const y = date.getFullYear()
  const m = pad2(date.getMonth() + 1)
  const d = pad2(date.getDate())
  return `${y}-${m}-${d}`
}

function parseDate(text) {
  const raw = String(text || '').trim()
  if (!raw) return new Date()
  const ts = new Date(raw.replace(/-/g, '/')).getTime()
  if (!Number.isFinite(ts)) return new Date()
  return new Date(ts)
}

function getWeekText(date) {
  const map = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
  return map[date.getDay()]
}

function buildDateOptions(baseText, count = 6) {
  const base = parseDate(baseText)
  return Array.from({ length: count }).map((_, idx) => {
    const d = new Date(base.getTime() + idx * 24 * 60 * 60 * 1000)
    const value = toDateText(d)
    const month = d.getMonth() + 1
    const day = d.getDate()
    const mdText = `${month}/${day}`
    return {
      value,
      weekText: idx === 0 ? '今天' : getWeekText(d),
      mdText
    }
  })
}

function safeEncode(value) {
  return encodeURIComponent(String(value || ''))
}

function formatNow() {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${y}-${m}-${day} ${hh}:${mm}`
}



Page({
  data: {
    serviceId: '',
    date: '',
    start: '',
    end: '',
    remark: '',
    paymentMethod: 'wechat',
    service: null,
    dateOptions: [],
    slotLoading: false,
    slots: [],
    selectedSlot: null,
    selectedDateText: '',
    durationText: '',
    serviceFeeText: '0.00',
    submitting: false,
    /** 从服务详情带齐日期与时段时为 true，本页不可再改时间 */
    timeLocked: false
  },

  onLoad(options) {
    const serviceId = options.serviceId || ''
    const date = options.date || ''
    const start = options.start || ''
    const end = options.end || ''
    // 服务详情跳转会携带 date+start+end，确认页仅展示、不允许再选时段
    const timeLocked = !!(date && start && end)
    const dateOptions = buildDateOptions(date || toDateText(new Date()), 6)
    const selectedDateText = date || (dateOptions[0] && dateOptions[0].value) || ''
    const selectedSlot = start && end ? { start, end } : null
    const durationText = this.resolveDurationText(start, end)
    this.setData({
      serviceId,
      date: selectedDateText,
      start,
      end,
      selectedDateText,
      dateOptions,
      selectedSlot,
      durationText,
      timeLocked
    })
    if (serviceId) {
      this.loadService(serviceId)
      if (!timeLocked) {
        this.loadAvailableSlots(selectedDateText, selectedSlot)
      }
    }
  },

  async loadService(serviceId) {
    const res = await call('service', { action: 'getDetail', serviceId })
    if (res && res.code === 0) {
      this.setData({
        service: res.data,
        serviceFeeText: fenToYuan(res.data.price || 0)
      })
    }
  },

  onRemarkInput(e) {
    this.setData({ remark: e.detail.value })
  },

  resolveDurationText(start, end) {
    const s = String(start || '')
    const e = String(end || '')
    if (!s || !e) return '-'
    const [sh, sm] = s.split(':').map((x) => Number(x || 0))
    const [eh, em] = e.split(':').map((x) => Number(x || 0))
    const mins = Math.max(0, eh * 60 + em - (sh * 60 + sm))
    return mins > 0 ? `${mins}分钟` : '-'
  },

  async loadAvailableSlots(dateText, preselected) {
    if (!this.data.serviceId || !dateText) return
    this.setData({ slotLoading: true })
    try {
      const res = await call('service', {
        action: 'getAvailableSlots',
        serviceId: this.data.serviceId,
        date: dateText
      }, { showError: false })
      if (res && res.code === 0) {
        const slots = enrichSlots(Array.isArray(res.data?.slots) ? res.data.slots : [], dateText)
        let selected = null
        if (preselected && preselected.start && preselected.end) {
          const hit = slots.find((item) => item.start === preselected.start && item.end === preselected.end && item.available)
          if (hit) selected = { start: hit.start, end: hit.end }
        }
        if (!selected) {
          const first = slots.find((item) => item.available)
          if (first) selected = { start: first.start, end: first.end }
        }
        this.setData({
          slots,
          selectedSlot: selected,
          start: selected ? selected.start : '',
          end: selected ? selected.end : '',
          durationText: this.resolveDurationText(selected ? selected.start : '', selected ? selected.end : '')
        })
        return
      }
      this.setData({ slots: [], selectedSlot: null, start: '', end: '', durationText: '-' })
    } finally {
      this.setData({ slotLoading: false })
    }
  },

  onDateOptionTap(e) {
    const value = String(e.currentTarget.dataset.value || '')
    if (!value || value === this.data.date) return
    this.setData({
      date: value,
      selectedDateText: value,
      selectedSlot: null,
      start: '',
      end: '',
      durationText: '-'
    })
    this.loadAvailableSlots(value, null)
  },

  onSlotTap(e) {
    const available = !!e.currentTarget.dataset.available
    if (!available) return
    const start = String(e.currentTarget.dataset.start || '')
    const end = String(e.currentTarget.dataset.end || '')
    if (!start || !end) return
    this.setData({
      selectedSlot: { start, end },
      start,
      end,
      durationText: this.resolveDurationText(start, end)
    })
  },

  async submitBooking() {
    if (this.data.submitting) return
    const { serviceId, date, start, end, paymentMethod, remark } = this.data
    if (!serviceId || !date || !start || !end) {
      wx.showToast({ title: '预约参数不完整', icon: 'none' })
      return
    }
    if (!this.data.service?._id) {
      wx.showToast({ title: '服务信息未加载完成', icon: 'none' })
      return
    }

    this.setData({ submitting: true })
    try {
      const res = await call('booking', {
        action: 'create',
        serviceId,
        bookingDate: date,
        bookingSlot: { start, end },
        paymentMethod,
        remark
      }, { loading: true, loadingText: '提交预约中...' })

      if (res && res.code === 0) {
        const service = this.data.service || {}
        const retryPath = `/pages/booking/confirm/confirm?serviceId=${serviceId}&date=${date}&start=${start}&end=${end}`
        const data = res.data || {}
        // 标记“最近订单/预约”缓存失效：回到个人中心无需手动刷新即可看到新预约
        markDirty('profile:recentOrders')

        if (data.payment) {
          const payResult = await handleBookingPaymentAfterCreate(data)
          if (payResult.cancelled) {
            wx.showToast({ title: '预约已保留，可在「我的预约」待付款中继续或取消', icon: 'none', duration: 2800 })
            wx.redirectTo({ url: '/pages/booking/list/list' })
            return
          }
          if (!payResult.ok) {
            const failUrl = `/pages/payment/result/result?status=fail&bizType=booking&reasonText=${safeEncode(payResult.reason || '支付未完成')}&retryPath=${safeEncode(retryPath)}`
            wx.redirectTo({ url: failUrl })
            return
          }
        }
        const resultUrl = `/pages/payment/result/result?status=success&bizType=booking&amount=${safeEncode(this.data.serviceFeeText)}&no=${safeEncode(data.bookingNo)}&bookingId=${safeEncode(data.bookingId)}&itemName=${safeEncode(service.name || '')}&paymentMethodText=${safeEncode('微信支付')}&createTimeText=${safeEncode(formatNow())}&retryPath=${safeEncode(retryPath)}`
        wx.redirectTo({ url: resultUrl })
        return
      }
      const failUrl = `/pages/payment/result/result?status=fail&bizType=booking&reasonText=${safeEncode((res && res.message) || '支付超时，请重试')}&retryPath=${safeEncode(`/pages/booking/confirm/confirm?serviceId=${serviceId}&date=${date}&start=${start}&end=${end}`)}`
      wx.redirectTo({ url: failUrl })
    } catch (error) {
      const failUrl = `/pages/payment/result/result?status=fail&bizType=booking&reasonText=${safeEncode((error && error.message) || '支付超时，请重试')}&retryPath=${safeEncode(`/pages/booking/confirm/confirm?serviceId=${serviceId}&date=${date}&start=${start}&end=${end}`)}`
      wx.redirectTo({ url: failUrl })
    } finally {
      this.setData({ submitting: false })
    }
  },

  fenToYuan
})
