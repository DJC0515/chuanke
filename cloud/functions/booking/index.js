const cloud = require('wx-server-sdk')
const wechatPayCore = require('./wechatPayCore')
const { canOpenidManageMerchant } = require('./merchantAccess')
const { recordLedgerEntry, reverseLedgerEntry } = require('./financeLedger')
const {
  upsertPaymentTransaction,
  createRefundRecord,
  getPaymentTransactionByOutTradeNo,
  updatePaymentTransactionById,
  updateRefundRecordById
} = require('./paymentRecords')
const { formatCancelRefundUserMessage } = require('./cancelRefundUserMessage')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

const BOOKING_USER_LIST_FIELDS = {
  _id: true,
  bookingNo: true,
  serviceId: true,
  serviceName: true,
  merchantName: true,
  merchantId: true,
  bookingDate: true,
  bookingSlot: true,
  price: true,
  paymentMethod: true,
  paymentStatus: true,
  status: true,
  reviewed: true,
  createTime: true
}

const BOOKING_MERCHANT_LIST_FIELDS = {
  _id: true,
  bookingNo: true,
  serviceId: true,
  serviceName: true,
  bookingDate: true,
  bookingSlot: true,
  status: true,
  price: true,
  paymentMethod: true,
  paymentStatus: true,
  createTime: true,
  _openid: true
}

function success(data) {
  return { code: 0, message: 'success', data }
}

function fail(code, message) {
  return { code, message, data: null }
}

const LIST_PERF_SLOW_MS = Math.max(200, Number(process.env.LIST_PERF_SLOW_MS || 600))

function maskId(raw) {
  const s = String(raw || '').trim()
  if (!s) return ''
  if (s.length <= 8) return s
  return `${s.slice(0, 4)}****${s.slice(-4)}`
}

function buildTraceMeta(event, wxContext, merchantId) {
  const requestId = String(
    event?.requestId ||
    event?._requestId ||
    event?.reqId ||
    event?.requestID ||
    ''
  ).trim()
  const traceId = requestId || `bf_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  return {
    traceId,
    requestId: requestId || '',
    openidMasked: maskId(wxContext?.OPENID || ''),
    merchantId: String(merchantId || '').trim()
  }
}

function logListPerf(scene, startMs, traceMeta = {}, extra = {}) {
  const costMs = Math.max(0, Date.now() - Number(startMs || Date.now()))
  const payload = { scene, costMs, ...traceMeta, ...extra }
  if (costMs >= LIST_PERF_SLOW_MS) {
    console.warn('[perf][slow-list]', payload)
  } else {
    console.info('[perf][list]', payload)
  }
}

function isMockMode() {
  return wechatPayCore.isMockMode()
}

function buildBookingNo(dateStr, sequence) {
  const datePart = String(dateStr || '').replace(/-/g, '')
  return `BY${datePart}${String(sequence).padStart(4, '0')}`
}

function getDayOfWeek(dateStr) {
  const d = new Date(`${dateStr}T00:00:00`)
  const day = d.getDay()
  return day === 0 ? 7 : day
}

function normalizeMaxBookings(v) {
  const n = Math.floor(Number(v || 0))
  return Number.isFinite(n) && n > 0 ? n : 1
}

function resolveSlotMaxBookings(slotLike) {
  const s = slotLike || {}
  return normalizeMaxBookings(
    s.maxBookings != null ? s.maxBookings : (
      s.maxBooking != null ? s.maxBooking : (
        s.capacity != null ? s.capacity : (
          s.quota != null ? s.quota : (
            s.limit != null ? s.limit : 1
          )
        )
      )
    )
  )
}

async function syncBookingPaymentTransaction(bookingDoc, extra = {}) {
  if (!bookingDoc || String(bookingDoc.paymentMethod || '') !== 'wechat') return null
  return upsertPaymentTransaction(db, {
    bizType: 'booking',
    bizId: String(bookingDoc._id || ''),
    bizNo: String(bookingDoc.bookingNo || ''),
    merchantId: String(bookingDoc.merchantId || ''),
    openid: String(bookingDoc._openid || ''),
    payerOpenid: String(bookingDoc._openid || ''),
    amount: Number(bookingDoc.price || 0),
    paymentChannel: 'wechat',
    payMode: String(bookingDoc.payMode || ''),
    spMchId: String(bookingDoc.spMchId || ''),
    subMchId: String(bookingDoc.subMchId || ''),
    appId: String((bookingDoc.payPreparation && bookingDoc.payPreparation.appId) || ''),
    payPreparation: bookingDoc.payPreparation || null,
    ...extra
  })
}

async function applyBookingPaidByTransaction(paymentDoc, notifyResult = {}) {
  const bookingId = String(paymentDoc?.bizId || '')
  if (!bookingId) throw new Error('支付单缺少 bizId')
  await ensureBookingsCollection()
  const detail = await getBookingByKey(bookingId)
  if (!detail) throw new Error('预约不存在')
  if (String(detail.paymentMethod || '') !== 'wechat') throw new Error('非微信支付预约')

  if (String(detail.paymentStatus || '') === 'paid' && String(detail.status || '') !== 'unpaid') {
    await updatePaymentTransactionById(db, String(paymentDoc._id || ''), {
      transactionId: String(notifyResult.transactionId || paymentDoc.transactionId || ''),
      status: 'success',
      statusText: '已支付',
      notifySnapshot: notifyResult.raw || null,
      successTime: new Date()
    })
    return {
      bookingId: String(detail._id || ''),
      bookingNo: String(detail.bookingNo || ''),
      status: String(detail.status || ''),
      paymentStatus: 'paid',
      duplicated: true
    }
  }

  const operationLogs = (detail.operationLogs || []).concat([
    buildOperationLog('pay_notify', 'system', '支付回调确认成功，待商户确认')
  ])
  await db.collection('bookings').doc(detail._id).update({
    data: {
      paymentStatus: 'paid',
      status: 'pending_confirm',
      payTime: db.serverDate(),
      updateTime: db.serverDate(),
      operationLogs
    }
  })
  await updatePaymentTransactionById(db, String(paymentDoc._id || ''), {
    transactionId: String(notifyResult.transactionId || paymentDoc.transactionId || ''),
    status: 'success',
    statusText: '已支付',
    notifySnapshot: notifyResult.raw || null,
    successTime: new Date()
  })
  return {
    bookingId: String(detail._id || ''),
    bookingNo: String(detail.bookingNo || ''),
    status: 'pending_confirm',
    paymentStatus: 'paid',
    duplicated: false
  }
}

async function loadPayPreparationSnapshot(merchantId) {
  const cfgRes = await db.collection('system_settings').doc('pay_config').get().catch(() => null)
  const cfg = cfgRes && cfgRes.data ? cfgRes.data : {}
  const merchantRes = merchantId ? await db.collection('merchants').doc(merchantId).get().catch(() => null) : null
  const merchant = merchantRes && merchantRes.data ? merchantRes.data : {}
  const fieldName = String(cfg.subMerchantFieldName || 'wechatSubMchId').trim() || 'wechatSubMchId'
  const subMchId = String((merchant && merchant[fieldName]) || '').trim()
  return {
    payMode: String(cfg.payMode || '').trim() || (isMockMode() ? 'mock' : 'live'),
    spMchId: String(cfg.serviceProviderMchId || process.env.WX_PAY_SP_MCH_ID || '').trim(),
    appId: String(cfg.appId || process.env.WX_APP_ID || '').trim(),
    subMchId,
    settlementMode: String(cfg.defaultSettlementMode || 'manual_withdraw').trim(),
    subMerchantFieldName: fieldName
  }
}

async function loadPayConfigRaw() {
  const cfgRes = await db.collection('system_settings').doc('pay_config').get().catch(() => null)
  return cfgRes && cfgRes.data ? cfgRes.data : {}
}

function buildRefundNo(prefix) {
  return `${prefix}${Date.now()}${Math.floor(Math.random() * 9000 + 1000)}`
}

async function requestBookingWechatRefund(detail, reason) {
  const outTradeNo = String(detail.outTradeNo || detail.bookingNo || '').trim()
  if (!outTradeNo) throw new Error('预约缺少 outTradeNo，无法发起微信退款')
  const outRefundNo = buildRefundNo('RFB')
  const refundPayload = {
    orderNo: outTradeNo,
    outTradeNo,
    outRefundNo,
    reason: String(reason || '预约退款'),
    refundAmountFen: Number(detail.price || 0),
    totalAmountFen: Number(detail.price || 0),
    subMchId: String(detail.subMchId || '')
  }
  const created = await createRefundRecord(db, {
    bizType: 'booking',
    bizId: String(detail._id || ''),
    bizNo: String(detail.bookingNo || ''),
    merchantId: String(detail.merchantId || ''),
    openid: String(detail._openid || ''),
    outTradeNo,
    outRefundNo,
    amount: Number(detail.price || 0),
    refundAmount: Number(detail.price || 0),
    reason: String(reason || '预约退款'),
    paymentChannel: 'wechat',
    payMode: String(detail.payMode || ''),
    spMchId: String(detail.spMchId || ''),
    subMchId: String(detail.subMchId || ''),
    status: 'created',
    requestSnapshot: refundPayload
  })
  try {
    const payConfigRaw = await loadPayConfigRaw()
    const refundRes = await wechatPayCore.requestRefund(refundPayload, payConfigRaw)
    const wxStatus = String((refundRes && refundRes.data && refundRes.data.status) || '').toUpperCase()
    const accepted = !wxStatus || wxStatus === 'SUCCESS' || wxStatus === 'PROCESSING'
    await updateRefundRecordById(db, String(created.refundRecordId || ''), {
      refundId: String((refundRes && refundRes.data && refundRes.data.refund_id) || ''),
      status: accepted ? (wxStatus === 'PROCESSING' ? 'processing' : 'success') : 'failed',
      responseSnapshot: (refundRes && refundRes.data) || null,
      successTime: accepted ? new Date() : null,
      failReason: accepted ? '' : `微信退款状态异常: ${wxStatus || 'UNKNOWN'}`
    })
    if (!accepted) {
      throw new Error(`微信退款未受理: ${wxStatus || 'UNKNOWN'}`)
    }
    await syncBookingPaymentTransaction(detail, {
      outTradeNo,
      status: wxStatus === 'PROCESSING' ? 'refund_processing' : 'refunded',
      statusText: wxStatus === 'PROCESSING' ? '退款处理中' : '已退款',
      successTime: detail.payTime || new Date()
    }).catch(() => null)
    return { outRefundNo, refundRecordId: String(created.refundRecordId || '') }
  } catch (error) {
    await updateRefundRecordById(db, String(created.refundRecordId || ''), {
      status: 'failed',
      failReason: String(error && error.message ? error.message : '微信退款请求失败')
    }).catch(() => null)
    throw error
  }
}

async function getRefundRecordByOutRefundNo(outRefundNo) {
  const refundNo = String(outRefundNo || '').trim()
  if (!refundNo) return null
  const res = await db.collection('payment_refunds').where({ outRefundNo: refundNo }).limit(1).get().catch(() => ({ data: [] }))
  return (res && res.data && res.data[0]) || null
}

async function applyBookingRefundByNotify(refundDoc, notifyResult = {}) {
  const bookingId = String(refundDoc?.bizId || '')
  if (!bookingId) throw new Error('退款单缺少 bizId')
  await ensureBookingsCollection()
  const detail = await getBookingByKey(bookingId)
  if (!detail) throw new Error('预约不存在')

  if (String(notifyResult.refundStatus || '').toUpperCase() === 'PROCESSING') {
    return {
      bookingId: String(detail._id || ''),
      bookingNo: String(detail.bookingNo || ''),
      status: String(detail.status || ''),
      paymentStatus: 'refund_processing'
    }
  }

  if (String(detail.status || '') !== 'refunded' || String(detail.paymentStatus || '') !== 'refunded') {
    const operationLogs = (detail.operationLogs || []).concat([
      buildOperationLog('refund_notify', 'system', '微信退款通知确认成功')
    ])
    await db.collection('bookings').doc(detail._id).update({
      data: {
        status: 'refunded',
        paymentStatus: 'refunded',
        refundReason: String(detail.refundReason || '微信退款回调确认'),
        refundTime: detail.refundTime || db.serverDate(),
        updateTime: db.serverDate(),
        operationLogs
      }
    })
    await reverseLedgerEntry(db, {
      merchantId: String(detail.merchantId || ''),
      sourceBizType: 'booking_income',
      sourceBizId: String(detail._id || ''),
      reverseBizType: 'refund_out',
      reverseBizId: String(detail._id || ''),
      bizNo: String(detail.bookingNo || ''),
      occurTime: new Date(),
      operatorType: 'system',
      operatorOpenid: '',
      remark: String(detail.refundReason || '微信退款回调确认'),
      title: '预约退款'
    }).catch((error) => {
      console.error('[booking] refund reverse ledger on notify skipped/failed', error)
    })
  }

  const paymentDoc = await getPaymentTransactionByOutTradeNo(db, String(refundDoc.outTradeNo || detail.outTradeNo || detail.bookingNo || ''))
  if (paymentDoc && paymentDoc._id) {
    await updatePaymentTransactionById(db, String(paymentDoc._id || ''), {
      status: notifyResult.refundStatus === 'PROCESSING' ? 'refund_processing' : 'refunded',
      statusText: notifyResult.refundStatus === 'PROCESSING' ? '退款处理中' : '已退款',
      successTime: new Date()
    }).catch(() => null)
  }

  return {
    bookingId: String(detail._id || ''),
    bookingNo: String(detail.bookingNo || ''),
    status: 'refunded',
    paymentStatus: 'refunded'
  }
}

function maskOpenid(openid) {
  const str = String(openid || '')
  if (str.length <= 8) return str
  return `${str.slice(0, 4)}****${str.slice(-4)}`
}

function buildOperationLog(action, operator, note) {
  return {
    action,
    operator,
    note: note || '',
    time: new Date().toISOString()
  }
}

function assertInternalPaymentDispatch(event) {
  const wxContext = cloud.getWXContext()
  if (wxContext && wxContext.OPENID) {
    return fail(403, '仅允许支付中心内部回调')
  }
  if (event && event._fromPaymentFunction !== true) {
    return fail(403, '非法回调来源')
  }
  const expectedToken = String(process.env.PAYMENT_DISPATCH_TOKEN || '')
  if (expectedToken && String(event._dispatchToken || '') !== expectedToken) {
    return fail(403, '回调签名校验失败')
  }
  return null
}

function parsePaymentNotifyPayload(body) {
  if (!body) return {}
  if (typeof body === 'object') return body
  try {
    return JSON.parse(String(body))
  } catch (error) {
    return {}
  }
}

function extractPaymentNotifyResult(body, headers = {}) {
  const parsed = parsePaymentNotifyPayload(body)
  const resource = parsed && typeof parsed.resource === 'object' ? parsed.resource : {}
  const plain = parsed && typeof parsed.plaintext === 'object' ? parsed.plaintext : {}
  const detail = plain && Object.keys(plain).length ? plain : parsed
  const outTradeNo = String(
    detail.out_trade_no || detail.outTradeNo || resource.out_trade_no || parsed.out_trade_no || ''
  ).trim()
  const transactionId = String(
    detail.transaction_id || detail.transactionId || resource.transaction_id || parsed.transaction_id || ''
  ).trim()
  const tradeState = String(
    detail.trade_state || detail.tradeState || parsed.trade_state || parsed.tradeState || ''
  ).trim().toUpperCase()
  const success = tradeState === 'SUCCESS' || detail.success === true || parsed.success === true
  return {
    outTradeNo,
    transactionId,
    tradeState: tradeState || (success ? 'SUCCESS' : ''),
    success,
    summary: success ? '支付成功通知骨架解析完成' : '支付通知已接收，待补充正式验签解密',
    headersPreview: {
      timestamp: String(headers['Wechatpay-Timestamp'] || headers.wechatpayTimestamp || '').trim(),
      nonce: String(headers['Wechatpay-Nonce'] || headers.wechatpayNonce || '').trim(),
      serial: String(headers['Wechatpay-Serial'] || headers.wechatpaySerial || '').trim()
    },
    raw: parsed
  }
}

async function ensureBookingsCollection() {
  await db.collection('bookings').limit(1).get().catch(async (error) => {
    const msg = String(error?.errMsg || error?.message || '')
    const notExist = msg.includes('DATABASE_COLLECTION_NOT_EXIST') || msg.includes('Db or Table not exist') || msg.includes('-502005')
    if (!notExist) throw error

    if (typeof db.createCollection === 'function') {
      await db.createCollection('bookings')
      return
    }
    throw new Error('bookings 集合不存在，请先在云开发控制台创建')
  })
}

/**
 * 通过 _id 或 bookingNo 查询预约
 * @param {string} bookingKey 预约主键或预约编号
 * @returns {Promise<object|null>}
 */
async function getBookingByKey(bookingKey) {
  if (!bookingKey) return null

  const byIdRes = await db.collection('bookings').doc(bookingKey).get().catch(() => null)
  if (byIdRes && byIdRes.data) return byIdRes.data

  const byNoRes = await db.collection('bookings').where({ bookingNo: bookingKey }).limit(1).get().catch(() => null)
  if (byNoRes && byNoRes.data && byNoRes.data.length > 0) return byNoRes.data[0]

  return null
}

exports.main = async (event) => {
  const action = String(event?.action || '')
  try {
    if (action === 'handlePayNotify') {
      const dispatchError = assertInternalPaymentDispatch(event)
      if (dispatchError) return dispatchError
      const notifyResult = wechatPayCore.extractPaymentNotifyResult(event.body || event, event.headers || {}, event.payConfig || {})
      if (!notifyResult.outTradeNo) return fail(422, '支付通知缺少 outTradeNo')
      const paymentDoc = await getPaymentTransactionByOutTradeNo(db, notifyResult.outTradeNo)
      if (!paymentDoc) return fail(404, '未找到对应支付单')
      if (String(paymentDoc.bizType || '') !== 'booking') return fail(422, '该支付单不属于预约')
      if (!notifyResult.success) {
        await updatePaymentTransactionById(db, String(paymentDoc._id || ''), {
          transactionId: String(notifyResult.transactionId || paymentDoc.transactionId || ''),
          status: 'notify_received',
          statusText: notifyResult.tradeState || '已接收通知',
          notifySnapshot: notifyResult.raw || null
        }).catch(() => null)
        return success({
          accepted: true,
          applied: false,
          outTradeNo: notifyResult.outTradeNo,
          tradeState: notifyResult.tradeState || '',
          summary: notifyResult.summary
        })
      }
      const applied = await applyBookingPaidByTransaction(paymentDoc, notifyResult)
      return success({
        accepted: true,
        applied: true,
        outTradeNo: notifyResult.outTradeNo,
        tradeState: notifyResult.tradeState || 'SUCCESS',
        ...applied
      })
    }

    if (action === 'handleRefundNotify') {
      const dispatchError = assertInternalPaymentDispatch(event)
      if (dispatchError) return dispatchError
      const notifyResult = wechatPayCore.extractPaymentNotifyResult(event.body || event, event.headers || {}, event.payConfig || {})
      const outRefundNo = String(event.outRefundNo || notifyResult.outRefundNo || '').trim()
      if (!outRefundNo) return fail(422, '退款通知缺少 outRefundNo')
      const refundDoc = await getRefundRecordByOutRefundNo(outRefundNo)
      if (!refundDoc) return fail(404, '未找到对应退款单')
      if (String(refundDoc.bizType || '') !== 'booking') return fail(422, '该退款单不属于预约')
      const applied = await applyBookingRefundByNotify(refundDoc, notifyResult)
      return success({
        accepted: true,
        applied: true,
        outRefundNo,
        refundStatus: notifyResult.refundStatus || '',
        ...applied
      })
    }

    if (action === 'cancel') {
      const wxContext = cloud.getWXContext()
      const openid = wxContext.OPENID || ''
      if (!openid) return fail(401, '未登录')

      const bookingId = String(event.bookingId || event.bookingNo || '')
      const reason = String(event.reason || '用户主动取消')
      if (!bookingId) return fail(422, 'bookingId 不能为空')

      await ensureBookingsCollection()
      const booking = await getBookingByKey(bookingId)
      if (!booking) return fail(404, '预约不存在')
      if (booking._openid !== openid) return fail(403, '无权操作该预约')
      if (!['unpaid', 'pending_confirm'].includes(booking.status)) {
        return fail(1002, '当前状态不可取消')
      }
      if (String(booking.paymentStatus || '') === 'paid' && String(booking.paymentMethod || '') === 'wechat') {
        try {
          await requestBookingWechatRefund(booking, reason || '用户主动取消')
        } catch (err) {
          // 退款失败时不改预约状态，返回明确业务码供前端弹窗说明
          console.error('[booking] cancel wechat refund failed', err)
          return fail(1003, formatCancelRefundUserMessage(err, 'booking'))
        }
      }

      const operationLogs = (booking.operationLogs || []).concat([
        buildOperationLog('cancel', 'user', reason)
      ])
      await db.collection('bookings').doc(booking._id).update({
        data: {
          status: 'cancelled',
          paymentStatus: String(booking.paymentStatus || '') === 'paid' ? 'refund_processing' : String(booking.paymentStatus || 'unpaid'),
          cancelReason: reason,
          cancelTime: db.serverDate(),
          updateTime: db.serverDate(),
          operationLogs
        }
      })

      return success({ bookingId: booking._id, bookingNo: booking.bookingNo, status: 'cancelled' })
    }

    // 用户侧预约列表：历史文档与部分页面曾使用 getMyList，这里做兼容别名，统一走按 openid 过滤的逻辑
    if (action === 'getList' || action === 'getMyList') {
      const perfStartMs = Date.now()
      const wxContext = cloud.getWXContext()
      const openid = wxContext.OPENID || ''
      if (!openid) return fail(401, '未登录')
      const traceMeta = buildTraceMeta(event, wxContext, '')

      const page = Math.max(1, Number(event.page || 1))
      const pageSize = Math.max(1, Math.min(20, Number(event.pageSize || 10)))
      const status = String(event.status || 'all')

      const where = { _openid: openid }
      if (status !== 'all') where.status = status

      await ensureBookingsCollection()
      const skip = (page - 1) * pageSize
      const [countRes, listRes] = await Promise.all([
        db.collection('bookings').where(where).count(),
        db.collection('bookings')
          .where(where)
          .orderBy('createTime', 'desc')
          .skip(skip)
          .limit(pageSize)
          .field(BOOKING_USER_LIST_FIELDS)
          .get()
      ])
      const total = countRes.total || 0
      const list = listRes.data || []
      const hasMore = skip + list.length < total
      logListPerf(action === 'getMyList' ? 'booking.getMyList' : 'booking.getList', perfStartMs, traceMeta, {
        page,
        pageSize,
        status,
        total,
        rows: list.length,
        hasMore
      })

      return success({
        list,
        total,
        page,
        pageSize,
        hasMore
      })
    }

    if (action === 'getMerchantBookings') {
      const perfStartMs = Date.now()
      const wxContext = cloud.getWXContext()
      const oid = wxContext.OPENID || ''
      if (!oid) return fail(401, '未登录')
      const merchantId = String(event.merchantId || '')
      const status = String(event.status || 'all')
      const page = Math.max(1, Number(event.page || 1))
      const pageSize = Math.max(1, Math.min(20, Number(event.pageSize || 10)))
      const traceMeta = buildTraceMeta(event, wxContext, merchantId)
      if (!merchantId) return fail(422, 'merchantId 不能为空')
      if (!(await canOpenidManageMerchant(db, oid, merchantId))) return fail(403, '无权查看该商户的预约')

      await ensureBookingsCollection()
      const where = { merchantId }
      if (status !== 'all') where.status = status

      const skip = (page - 1) * pageSize
      const [countRes, listRes] = await Promise.all([
        db.collection('bookings').where(where).count(),
        db.collection('bookings')
          .where(where)
          .orderBy('createTime', 'desc')
          .skip(skip)
          .limit(pageSize)
          .field(BOOKING_MERCHANT_LIST_FIELDS)
          .get()
      ])
      const total = countRes.total || 0
      const list = listRes.data || []
      const hasMore = skip + list.length < total
      logListPerf('booking.getMerchantBookings', perfStartMs, traceMeta, {
        page,
        pageSize,
        status,
        merchantId,
        total,
        rows: list.length,
        hasMore
      })

      // 补全买家头像昵称：批量从 users 表读取（避免前端 N+1）
      let userMap = {}
      try {
        const openids = Array.from(new Set(list.map((x) => String((x && x._openid) || '').trim()).filter(Boolean))).slice(0, 60)
        if (openids.length > 0) {
          const uRes = await db
            .collection('users')
            .where({ _openid: _.in(openids) })
            .field({ _openid: true, nickName: true, avatarUrl: true })
            .get()
            .catch(() => ({ data: [] }))
          userMap = (uRes.data || []).reduce((acc, u) => {
            const k = String((u && u._openid) || '').trim()
            if (!k) return acc
            acc[k] = {
              nickName: String(u.nickName || '').trim(),
              avatarUrl: String(u.avatarUrl || '').trim()
            }
            return acc
          }, {})
        }
      } catch (e) {
        userMap = {}
      }

      return success({
        list: list.map((row) => {
          const oid = String((row && row._openid) || '').trim()
          const u = (oid && userMap[oid]) || null
          return {
            ...row,
            buyerNickName: u ? u.nickName : '',
            buyerAvatarUrl: u ? u.avatarUrl : ''
          }
        }),
        total,
        page,
        pageSize,
        hasMore
      })
    }

    if (action === 'getMerchantBookingDetail') {
      const wxContext = cloud.getWXContext()
      const oid = wxContext.OPENID || ''
      if (!oid) return fail(401, '未登录')
      const bookingId = String(event.bookingId || event.bookingNo || '')
      const merchantId = String(event.merchantId || '')
      if (!bookingId || !merchantId) return fail(422, 'bookingId 和 merchantId 不能为空')
      if (!(await canOpenidManageMerchant(db, oid, merchantId))) return fail(403, '无权查看该预约')
      await ensureBookingsCollection()

      const detail = await getBookingByKey(bookingId)
      if (!detail) return fail(404, '预约不存在')
      if (detail.merchantId !== merchantId) return fail(403, '无权查看该预约')

      return success({
        _id: detail._id,
        bookingNo: detail.bookingNo || '',
        serviceName: detail.serviceName || '',
        merchantName: detail.merchantName || '',
        bookingDate: detail.bookingDate || '',
        bookingSlot: detail.bookingSlot || { start: '', end: '' },
        price: Number(detail.price || 0),
        paymentMethod: detail.paymentMethod || 'wechat',
        paymentStatus: detail.paymentStatus || 'unpaid',
        status: detail.status || '',
        remark: detail.remark || '',
        cancelReason: detail.cancelReason || '',
        createTime: detail.createTime || null,
        updateTime: detail.updateTime || null,
        cancelTime: detail.cancelTime || null,
        merchantConfirmTime: detail.merchantConfirmTime || null,
        completeTime: detail.completeTime || null,
        refundTime: detail.refundTime || null,
        refundReason: detail.refundReason || '',
        buyer: {
          openidMasked: maskOpenid(detail._openid || '')
        },
        operationLogs: detail.operationLogs || []
      })
    }

    if (action === 'getDetail') {
      const wxContext = cloud.getWXContext()
      const openid = wxContext.OPENID || ''
      if (!openid) return fail(401, '未登录')

      const bookingId = String(event.bookingId || event.bookingNo || '')
      if (!bookingId) return fail(422, 'bookingId 不能为空')
      await ensureBookingsCollection()

      const detail = await getBookingByKey(bookingId)
      if (!detail) return fail(404, '预约不存在')
      if (detail._openid !== openid) return fail(403, '无权查看该预约')

      return success({
        _id: detail._id,
        bookingNo: detail.bookingNo || '',
        serviceId: detail.serviceId || '',
        serviceName: detail.serviceName || '',
        merchantId: detail.merchantId || '',
        merchantName: detail.merchantName || '',
        bookingDate: detail.bookingDate || '',
        bookingSlot: detail.bookingSlot || { start: '', end: '' },
        price: Number(detail.price || 0),
        paymentMethod: detail.paymentMethod || 'wechat',
        paymentStatus: detail.paymentStatus || 'unpaid',
        status: detail.status || '',
        remark: detail.remark || '',
        cancelReason: detail.cancelReason || '',
        createTime: detail.createTime || null,
        updateTime: detail.updateTime || null,
        cancelTime: detail.cancelTime || null,
        merchantConfirmTime: detail.merchantConfirmTime || null,
        completeTime: detail.completeTime || null,
        refundTime: detail.refundTime || null,
        refundReason: detail.refundReason || ''
      })
    }

    if (action === 'confirm') {
      const wxContext = cloud.getWXContext()
      const oid = wxContext.OPENID || ''
      if (!oid) return fail(401, '未登录')
      const bookingId = String(event.bookingId || event.bookingNo || '')
      const merchantId = String(event.merchantId || '')
      if (!bookingId || !merchantId) return fail(422, 'bookingId 和 merchantId 不能为空')
      if (!(await canOpenidManageMerchant(db, oid, merchantId))) return fail(403, '无权操作该商户')
      await ensureBookingsCollection()

      const detail = await getBookingByKey(bookingId)
      if (!detail) return fail(404, '预约不存在')
      if (detail.merchantId !== merchantId) return fail(403, '无权操作该预约')
      if (detail.status !== 'pending_confirm') return fail(1002, '当前状态不可确认')

      const operationLogs = (detail.operationLogs || []).concat([
        buildOperationLog('confirm', 'merchant', '商户确认预约')
      ])
      await db.collection('bookings').doc(detail._id).update({
        data: {
          status: 'confirmed',
          merchantConfirmTime: db.serverDate(),
          updateTime: db.serverDate(),
          operationLogs
        }
      })

      return success({ bookingId: detail._id, bookingNo: detail.bookingNo, status: 'confirmed' })
    }

    if (action === 'reject') {
      const wxContext = cloud.getWXContext()
      const oid = wxContext.OPENID || ''
      if (!oid) return fail(401, '未登录')
      const bookingId = String(event.bookingId || event.bookingNo || '')
      const merchantId = String(event.merchantId || '')
      const reason = String(event.reason || '商户拒绝预约')
      if (!bookingId || !merchantId) return fail(422, 'bookingId 和 merchantId 不能为空')
      if (!(await canOpenidManageMerchant(db, oid, merchantId))) return fail(403, '无权操作该商户')
      await ensureBookingsCollection()

      const detail = await getBookingByKey(bookingId)
      if (!detail) return fail(404, '预约不存在')
      if (detail.merchantId !== merchantId) return fail(403, '无权操作该预约')
      if (detail.status !== 'pending_confirm') return fail(1002, '当前状态不可拒绝')
      if (String(detail.paymentStatus || '') === 'paid' && String(detail.paymentMethod || '') !== 'wechat') {
        return fail(422, '当前仅支持微信支付预约')
      }
      if (String(detail.paymentStatus || '') === 'paid') {
        await requestBookingWechatRefund(detail, reason || '商户拒绝预约')
      }

      const operationLogs = (detail.operationLogs || []).concat([
        buildOperationLog('reject', 'merchant', reason)
      ])
      await db.collection('bookings').doc(detail._id).update({
        data: {
          status: 'cancelled',
          paymentStatus: String(detail.paymentStatus || '') === 'paid' ? 'refund_processing' : String(detail.paymentStatus || 'unpaid'),
          cancelReason: reason,
          cancelTime: db.serverDate(),
          updateTime: db.serverDate(),
          operationLogs
        }
      })

      return success({ bookingId: detail._id, bookingNo: detail.bookingNo, status: 'cancelled' })
    }

    if (action === 'complete') {
      const wxContext = cloud.getWXContext()
      const oid = wxContext.OPENID || ''
      if (!oid) return fail(401, '未登录')
      const bookingId = String(event.bookingId || event.bookingNo || '')
      const merchantId = String(event.merchantId || '')
      if (!bookingId || !merchantId) return fail(422, 'bookingId 和 merchantId 不能为空')
      if (!(await canOpenidManageMerchant(db, oid, merchantId))) return fail(403, '无权操作该商户')
      await ensureBookingsCollection()

      const detail = await getBookingByKey(bookingId)
      if (!detail) return fail(404, '预约不存在')
      if (detail.merchantId !== merchantId) return fail(403, '无权操作该预约')
      if (detail.status !== 'confirmed') return fail(1002, '当前状态不可完成')

      const operationLogs = (detail.operationLogs || []).concat([
        buildOperationLog('complete', 'merchant', '商户已通知买家确认完成')
      ])
      await db.collection('bookings').doc(detail._id).update({
        data: {
          status: 'pending_completion',
          merchantCompleteTime: db.serverDate(),
          updateTime: db.serverDate(),
          operationLogs
        }
      })

      return success({ bookingId: detail._id, bookingNo: detail.bookingNo, status: 'pending_completion', message: '已通知买家确认，待买家确认后完成' })
    }

    if (action === 'confirmCompletion') {
      const wxContext = cloud.getWXContext()
      const openid = wxContext.OPENID || ''
      if (!openid) return fail(401, '未登录')
      const bookingId = String(event.bookingId || event.bookingNo || '')
      if (!bookingId) return fail(422, 'bookingId 不能为空')
      await ensureBookingsCollection()

      const detail = await getBookingByKey(bookingId)
      if (!detail) return fail(404, '预约不存在')
      if (String(detail._openid || '') !== openid) return fail(403, '无权操作该预约')
      if (detail.status !== 'pending_completion') return fail(1002, '当前状态不可确认完成')

      const operationLogs = (detail.operationLogs || []).concat([
        buildOperationLog('confirm_completion', 'buyer', '买家确认服务完成')
      ])
      await db.collection('bookings').doc(detail._id).update({
        data: {
          status: 'completed',
          completeTime: db.serverDate(),
          updateTime: db.serverDate(),
          operationLogs
        }
      })

      await recordLedgerEntry(db, {
        merchantId: detail.merchantId,
        bizType: 'booking_income',
        bizId: String(detail._id || ''),
        bizNo: String(detail.bookingNo || ''),
        amount: Number(detail.price || 0),
        occurTime: new Date(),
        operatorType: 'system',
        operatorOpenid: openid,
        remark: `预约号 ${String(detail.bookingNo || '').trim() || '-'}`,
        title: '预约收入（买家确认）'
      })

      return success({ bookingId: detail._id, bookingNo: detail.bookingNo, status: 'completed', message: '服务已完成' })
    }

    if (action === 'refund') {
      const wxContext = cloud.getWXContext()
      const oid = wxContext.OPENID || ''
      if (!oid) return fail(401, '未登录')
      const bookingId = String(event.bookingId || event.bookingNo || '')
      const merchantId = String(event.merchantId || '')
      const reason = String(event.reason || '商户退款')
      if (!bookingId || !merchantId) return fail(422, 'bookingId 和 merchantId 不能为空')
      if (!(await canOpenidManageMerchant(db, oid, merchantId))) return fail(403, '无权操作该商户')
      await ensureBookingsCollection()

      const detail = await getBookingByKey(bookingId)
      if (!detail) return fail(404, '预约不存在')
      if (detail.merchantId !== merchantId) return fail(403, '无权操作该预约')
      if (String(detail.paymentStatus || '') !== 'paid') return fail(422, '仅已支付预约可退款')
      if (['cancelled', 'refunded'].includes(String(detail.status || ''))) return fail(422, '当前状态不可退款')
      if (String(detail.paymentMethod || '') !== 'wechat') return fail(422, '当前仅支持微信支付预约退款')
      await requestBookingWechatRefund(detail, reason || '商户退款')

      const operationLogs = (detail.operationLogs || []).concat([
        buildOperationLog('refund', 'merchant', reason)
      ])
      await db.collection('bookings').doc(detail._id).update({
        data: {
          paymentStatus: 'refund_processing',
          refundReason: reason,
          refundApplyTime: db.serverDate(),
          updateTime: db.serverDate(),
          operationLogs
        }
      })
      return success({
        bookingId: detail._id,
        bookingNo: detail.bookingNo,
        status: String(detail.status || ''),
        paymentStatus: 'refund_processing'
      })
    }

    /** 模拟支付完成：待支付 → 已支付 + 待商户确认（仅 mock 环境，与 order.confirmMockPayment 一致） */
    if (action === 'confirmMockPayment') {
      const wxContext = cloud.getWXContext()
      const openid = wxContext.OPENID || ''
      if (!openid) return fail(401, '未登录')
      const bookingId = String(event.bookingId || '')
      if (!bookingId) return fail(422, 'bookingId 不能为空')
      if (!isMockMode()) {
        return fail(403, '当前为正式支付环境，请使用微信支付完成付款')
      }

      await ensureBookingsCollection()
      const detail = await getBookingByKey(bookingId)
      if (!detail) return fail(404, '预约不存在')
      if (detail._openid !== openid) return fail(403, '无权操作该预约')
      if (detail.status !== 'unpaid') return fail(1002, '当前状态不可支付')
      if (detail.paymentMethod !== 'wechat') return fail(1002, '当前仅支持微信支付预约')

      const operationLogs = (detail.operationLogs || []).concat([
        buildOperationLog('pay_mock', 'user', '模拟支付完成，待商户确认')
      ])
      await db.collection('bookings').doc(detail._id).update({
        data: {
          paymentStatus: 'paid',
          status: 'pending_confirm',
          payTime: db.serverDate(),
          updateTime: db.serverDate(),
          operationLogs
        }
      })
      await syncBookingPaymentTransaction({
        ...detail,
        paymentStatus: 'paid'
      }, {
        outTradeNo: String(detail.outTradeNo || detail.bookingNo || ''),
        transactionId: `mock_${detail._id}`,
        status: 'success',
        statusText: '模拟支付成功',
        responseSnapshot: { mode: 'mock', action: 'confirmMockPayment' },
        successTime: new Date()
      }).catch((error) => {
        console.error('[booking] sync mock payment transaction failed', error)
      })

      return success({
        bookingId: detail._id,
        bookingNo: detail.bookingNo,
        status: 'pending_confirm',
        paymentStatus: 'paid'
      })
    }

    if (action !== 'create') {
      return fail(422, '无效的 action')
    }

    const serviceId = String(event.serviceId || '')
    const wxContext = cloud.getWXContext()
    const openid = wxContext.OPENID || ''
    if (!openid) return fail(401, '未登录')
    const bookingDate = String(event.bookingDate || '')
    const slot = event.bookingSlot || {}
    const bookingSlot = { start: String(slot.start || ''), end: String(slot.end || '') }
    const paymentMethod = String(event.paymentMethod || 'wechat')
    const remark = String(event.remark || '')

    if (!serviceId || !bookingDate || !bookingSlot.start || !bookingSlot.end) {
      return fail(422, '参数不完整')
    }
    if (paymentMethod !== 'wechat') {
      return fail(422, '当前仅支持微信支付（paymentMethod=wechat）')
    }

    await ensureBookingsCollection()

    const serviceRes = await db.collection('services').doc(serviceId).get().catch(() => null)
    const service = serviceRes && serviceRes.data ? serviceRes.data : null
    if (!service) return fail(404, '服务不存在')
    if (service.status !== 'on') return fail(2001, '服务已下架')

    const dayOfWeek = getDayOfWeek(bookingDate)
    const dayTemplate = (service.timeTemplate || []).find((t) =>
      Array.isArray(t.dayOfWeek) && t.dayOfWeek.includes(dayOfWeek)
    )
    if (!dayTemplate) return fail(1003, '该日期暂无可预约时段')
    const matchedSlot = (dayTemplate.slots || []).find((s) =>
      String(s && s.start || '') === bookingSlot.start && String(s && s.end || '') === bookingSlot.end
    )
    if (!matchedSlot) return fail(1003, '该时段不可预约')
    const slotMaxBookings = resolveSlotMaxBookings(matchedSlot)

    const conflictRes = await db.collection('bookings').where({
      serviceId,
      bookingDate,
      'bookingSlot.start': bookingSlot.start,
      'bookingSlot.end': bookingSlot.end,
      status: _.in(['unpaid', 'pending_confirm', 'confirmed'])
    }).count()
    if (Number(conflictRes.total || 0) >= slotMaxBookings) {
      return fail(1003, '该时段已约满')
    }

    const dayStart = `${bookingDate} 00:00:00`
    const dayEnd = `${bookingDate} 23:59:59`
    const dayCountRes = await db.collection('bookings').where({
      bookingDate,
      createTime: _.gte(new Date(dayStart)).and(_.lte(new Date(dayEnd)))
    }).count().catch(() => ({ total: 0 }))
    const bookingNo = buildBookingNo(bookingDate, Number(dayCountRes.total || 0) + 1)

    let merchantName = ''
    if (service.merchantId) {
      const merchantRes = await db.collection('merchants').doc(service.merchantId).get().catch(() => null)
      merchantName = merchantRes && merchantRes.data ? String(merchantRes.data.name || '') : ''
    }

    const payPreparation = await loadPayPreparationSnapshot(service.merchantId || '')
    const bookingDoc = {
      bookingNo,
      _openid: openid,
      merchantId: service.merchantId || '',
      serviceId,
      serviceName: service.name || '',
      merchantName,
      bookingDate,
      bookingSlot,
      price: Number(service.price || 0),
      paymentMethod,
      paymentStatus: 'unpaid',
      payMode: payPreparation.payMode,
      spMchId: payPreparation.spMchId,
      subMchId: payPreparation.subMchId,
      settlementMode: payPreparation.settlementMode,
      payPreparation: payPreparation,
      remark,
      status: 'unpaid',
      operationLogs: [
        buildOperationLog('create', 'user', '用户创建预约')
      ],
      createTime: db.serverDate(),
      updateTime: db.serverDate()
    }

    const createRes = await db.collection('bookings').add({ data: bookingDoc })
    let payment = null
    try {
      const payConfigRaw = await loadPayConfigRaw()
      payment = await wechatPayCore.buildJsapiParamsForOrder({
        orderNo: bookingNo,
        totalAmountFen: Number(bookingDoc.price || 0),
        openid,
        merchantId: String(bookingDoc.merchantId || ''),
        subMchId: String(bookingDoc.subMchId || ''),
        bizType: 'booking',
        description: String(bookingDoc.serviceName || '服务预约支付')
      }, payConfigRaw)
    } catch (error) {
      await db.collection('bookings').doc(createRes._id).remove().catch(() => null)
      return fail(500, error.message || '支付参数生成失败')
    }
    const paymentSnapshot = {
      outTradeNo: String((payment && payment.outTradeNo) || bookingNo || ''),
      status: isMockMode() ? 'mock_pending' : 'pending',
      statusText: isMockMode() ? '待模拟支付' : '待支付',
      requestSnapshot: {
        bookingNo,
        amountFen: Number(bookingDoc.price || 0),
        openid
      },
      prepayId: String((payment && payment.prepayId) || ''),
      responseSnapshot: payment || null
    }
    await syncBookingPaymentTransaction({
      ...bookingDoc,
      _id: createRes._id
    }, paymentSnapshot).catch((error) => {
      console.error('[booking] create payment transaction failed', error)
    })
    await db.collection('bookings').doc(createRes._id).update({
      data: {
        outTradeNo: String((payment && payment.outTradeNo) || bookingNo || ''),
        prepayId: String((payment && payment.prepayId) || ''),
        updateTime: db.serverDate()
      }
    }).catch(() => null)

    return success({
      bookingId: createRes._id,
      bookingNo,
      totalAmount: bookingDoc.price,
      status: bookingDoc.status,
      serviceName: bookingDoc.serviceName,
      merchantName: bookingDoc.merchantName,
      bookingDate,
      bookingSlot,
      payment
    })
  } catch (error) {
    console.error('[booking.create] 创建预约失败', error)
    return fail(500, `创建预约失败: ${error.message || '未知错误'}`)
  }
}
