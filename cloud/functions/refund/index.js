// cloud/functions/refund/index.js
/**
 * 退款服务云函数 - 企业级标准实现
 * 功能：用户申请退款、撤销申请、平台介入、商户审核退款、执行退款、管理端仲裁
 * 安全特性：幂等性、鉴权、状态校验、事务、审计日志
 * 参考：1.md 企业级退款流程UI状态管理完整设计
 */

const cloud = require('wx-server-sdk')
const { buildTraceMeta, logWithTrace } = require('../common/trace')
const { canOpenidManageMerchant } = require('../common/merchantAccess')
const { markDirty } = require('../common/cacheDirty')
const {
  REFUND_STATUS,
  isRefundApplyAllowedStatus,
  isRefundReviewAllowedStatus,
  isRefundExecuteAllowedStatus,
  canTransitionTo
} = require('./refundStateRules')
const { executeRefund } = require('./refundExecutor')

cloud.init({
  env: cloud.DYNAMIC_CURRENT_ENV
})

const db = cloud.database()
const _ = db.command

/** 管理员角色检查 (通过 system_settings 中的 adminOpenids 或 users.role admin) */
async function isAdmin(openid) {
  try {
    const userRes = await db.collection('users').where({ _openid: openid }).limit(1).get().catch(() => null)
    if (userRes && userRes.data && userRes.data.length > 0) {
      if (userRes.data[0].role === 'admin') return true
    }
    const adminCfg = await db.collection('system_settings').doc('admin_config').get().catch(() => null)
    if (adminCfg && adminCfg.data && Array.isArray(adminCfg.data.adminOpenids)) {
      return adminCfg.data.adminOpenids.includes(openid)
    }
    return false
  } catch (e) {
    return false
  }
}

/**
 * 主函数 - 路由分发
 */
async function main(event, context) {
  const wxContext = cloud.getWXContext()
  const openid = String(wxContext.OPENID || '')
  const action = String(event?.action || '')

  logWithTrace('info', `[refund] 请求开始`, { action, openid })

  try {
    switch (action) {
      case 'applyRefund':
      case 'createRefundApply':
        return await handleApplyRefund(event, wxContext, openid)

      case 'withdrawRefund':
        return await handleWithdrawRefund(event, wxContext, openid)

      case 'escalateToPlatform':
        return await handleEscalateToPlatform(event, wxContext, openid)

      case 'reviewRefund':
      case 'merchantReviewRefund':
        return await handleReviewRefund(event, wxContext, openid)

      case 'executeRefund':
        return await handleExecuteRefund(event, wxContext, openid)

      case 'adminArbitrate':
        return await handleAdminArbitrate(event, wxContext, openid)

      case 'getRefundStatus':
        return await handleGetRefundStatus(event, wxContext, openid)

      case 'adminListArbitrations':
        return await handleAdminListArbitrations(event, wxContext, openid)

      default:
        return { code: 422, message: '不支持的操作', data: null }
    }
  } catch (error) {
    logWithTrace('error', `[refund] 执行失败`, { action, error: error.message })
    return { code: 500, message: `系统错误：${error.message}`, data: null }
  }
}

// ==================== 用户撤销退款 ====================

async function handleWithdrawRefund(event, wxContext, openid) {
  const traceMeta = buildTraceMeta(event, wxContext)
  const orderId = String(event.orderId || '').trim()

  if (!orderId) return fail(422, '订单ID不能为空', traceMeta.traceId)

  const orderRes = await db.collection('orders').doc(orderId).get().catch(() => null)
  const order = orderRes?.data
  if (!order) return fail(404, '订单不存在', traceMeta.traceId)
  if (order._openid !== openid) return fail(403, '无权操作该订单', traceMeta.traceId)

  const currentStatus = String(order.refundApplyStatus || '')
  if (!canTransitionTo(currentStatus, REFUND_STATUS.USER_CANCELLED)) {
    return fail(4005, '当前退款状态不允许撤销', traceMeta.traceId)
  }

  const transaction = await db.startTransaction()
  try {
    const fresh = await transaction.collection('orders').doc(orderId).get()
    const freshStatus = String(fresh.data.refundApplyStatus || '')
    if (freshStatus !== currentStatus) {
      await transaction.rollback()
      return fail(4005, '退款状态已变更，请刷新后再试', traceMeta.traceId)
    }

    const operationLogs = (fresh.data.operationLogs || []).concat([
      buildOperationLog('refund_withdraw', 'user', '用户主动撤销退款申请')
    ])

    await transaction.collection('orders').doc(orderId).update({
      data: {
        refundApplyStatus: REFUND_STATUS.USER_CANCELLED,
        updateTime: db.serverDate(),
        operationLogs
      }
    })
    await transaction.commit()

    markRefundDirty(String(fresh.data.merchantId || ''))
    logWithTrace('info', '[withdrawRefund] 撤销成功', { orderId })
    return success({ orderId, refundApplyStatus: REFUND_STATUS.USER_CANCELLED, message: '退款申请已撤销' }, traceMeta.traceId)
  } catch (e) {
    await transaction.rollback()
    return fail(500, `撤销失败：${e.message}`, traceMeta.traceId)
  }
}

// ==================== 用户申请平台介入 ====================

async function handleEscalateToPlatform(event, wxContext, openid) {
  const traceMeta = buildTraceMeta(event, wxContext)
  const orderId = String(event.orderId || '').trim()
  const reason = String(event.reason || event.remark || '').trim()

  if (!orderId) return fail(422, '订单ID不能为空', traceMeta.traceId)

  const orderRes = await db.collection('orders').doc(orderId).get().catch(() => null)
  const order = orderRes?.data
  if (!order) return fail(404, '订单不存在', traceMeta.traceId)
  if (order._openid !== openid) return fail(403, '无权操作该订单', traceMeta.traceId)

  const currentStatus = String(order.refundApplyStatus || '')
  if (!canTransitionTo(currentStatus, REFUND_STATUS.PLATFORM_ARBITRATION)) {
    return fail(4005, '当前退款状态不允许申请平台介入', traceMeta.traceId)
  }

  const transaction = await db.startTransaction()
  try {
    const fresh = await transaction.collection('orders').doc(orderId).get()
    const freshStatus = String(fresh.data.refundApplyStatus || '')
    if (freshStatus !== currentStatus) {
      await transaction.rollback()
      return fail(4005, '退款状态已变更，请刷新后再试', traceMeta.traceId)
    }

    const operationLogs = (fresh.data.operationLogs || []).concat([
      buildOperationLog('refund_escalate', 'user', `用户申请平台介入${reason ? '：' + reason : ''}`)
    ])

    const arbitrationDeadline = new Date(Date.now() + 4 * 60 * 60 * 1000)

    await transaction.collection('orders').doc(orderId).update({
      data: {
        refundApplyStatus: REFUND_STATUS.PLATFORM_ARBITRATION,
        refundArbitrationReason: reason,
        refundArbitrationTime: db.serverDate(),
        refundArbitrationDeadline: arbitrationDeadline,
        updateTime: db.serverDate(),
        operationLogs
      }
    })
    await transaction.commit()

    markRefundDirty(String(fresh.data.merchantId || ''))
    logWithTrace('info', '[escalateToPlatform] 平台介入', { orderId, reason })
    return success({
      orderId,
      refundApplyStatus: REFUND_STATUS.PLATFORM_ARBITRATION,
      message: '已申请平台介入，平台将在4小时内处理'
    }, traceMeta.traceId)
  } catch (e) {
    await transaction.rollback()
    return fail(500, `平台介入失败：${e.message}`, traceMeta.traceId)
  }
}

// ==================== 管理端仲裁 ====================

async function handleAdminArbitrate(event, wxContext, openid) {
  const traceMeta = buildTraceMeta(event, wxContext)
  const orderId = String(event.orderId || '').trim()
  const decision = String(event.decision || '').trim()

  if (!orderId || !decision) return fail(422, '参数不完整', traceMeta.traceId)

  if (!(await isAdmin(openid))) return fail(403, '仅管理员可执行仲裁', traceMeta.traceId)

  const orderRes = await db.collection('orders').doc(orderId).get().catch(() => null)
  const order = orderRes?.data
  if (!order) return fail(404, '订单不存在', traceMeta.traceId)

  const currentStatus = String(order.refundApplyStatus || '')
  if (currentStatus !== REFUND_STATUS.PLATFORM_ARBITRATION) {
    return fail(4005, '该订单不在平台仲裁状态', traceMeta.traceId)
  }

  let nextStatus, logAction, logNote
  if (decision === 'approve_user') {
    nextStatus = REFUND_STATUS.PLATFORM_APPROVED
    logAction = 'refund_arbitration_user'
    logNote = `平台仲裁：支持买家退款${event.remark ? '，备注：' + event.remark : ''}`
  } else if (decision === 'approve_merchant') {
    nextStatus = REFUND_STATUS.PLATFORM_REJECTED
    logAction = 'refund_arbitration_merchant'
    logNote = `平台仲裁：驳回买家申请${event.remark ? '，备注：' + event.remark : ''}`
  } else {
    return fail(422, '无效的仲裁结果，可选项：approve_user / approve_merchant', traceMeta.traceId)
  }

  const transaction = await db.startTransaction()
  try {
    const fresh = await transaction.collection('orders').doc(orderId).get()
    const freshStatus = String(fresh.data.refundApplyStatus || '')
    if (freshStatus !== REFUND_STATUS.PLATFORM_ARBITRATION) {
      await transaction.rollback()
      return fail(4005, '仲裁状态已变更，请刷新后再试', traceMeta.traceId)
    }

    const operationLogs = (fresh.data.operationLogs || []).concat([
      buildOperationLog(logAction, 'admin', logNote)
    ])

    await transaction.collection('orders').doc(orderId).update({
      data: {
        refundApplyStatus: nextStatus,
        refundArbitrationResult: decision,
        refundArbitrationRemark: event.remark || '',
        refundArbitrationBy: openid,
        refundArbitrationEndTime: db.serverDate(),
        updateTime: db.serverDate(),
        operationLogs
      }
    })
    await transaction.commit()

    markRefundDirty(String(fresh.data.merchantId || ''))
    logWithTrace('info', '[adminArbitrate] 仲裁完成', { orderId, decision })
    return success({
      orderId,
      refundApplyStatus: nextStatus,
      message: '仲裁已完成'
    }, traceMeta.traceId)
  } catch (e) {
    await transaction.rollback()
    return fail(500, `仲裁失败：${e.message}`, traceMeta.traceId)
  }
}

// ==================== 管理端仲裁列表 ====================

async function handleAdminListArbitrations(event, wxContext, openid) {
  const traceMeta = buildTraceMeta(event, wxContext)

  if (!(await isAdmin(openid))) return fail(403, '仅管理员可查看', traceMeta.traceId)

  const page = Math.max(1, Number(event.page || 1))
  const pageSize = Math.min(50, Math.max(1, Number(event.pageSize || 20)))
  const status = String(event.status || 'all').trim()

  let query = db.collection('orders')
  const baseWhere = {}
  if (status === 'arbitration' || status === 'all') {
    baseWhere.refundApplyStatus = REFUND_STATUS.PLATFORM_ARBITRATION
  } else if (status === 'done') {
    baseWhere.refundApplyStatus = _.in([REFUND_STATUS.PLATFORM_APPROVED, REFUND_STATUS.PLATFORM_REJECTED])
  }
  query = query.where(baseWhere)

  const countRes = await query.count().catch(() => ({ total: 0 }))
  const total = countRes.total || 0
  const listRes = await query
    .orderBy('refundArbitrationTime', 'desc')
    .skip((page - 1) * pageSize)
    .limit(pageSize)
    .field({
      _id: true, orderNo: true, merchantId: true, merchantName: true,
      totalAmount: true, refundRequestedAmount: true, refundReason: true,
      refundApplyStatus: true, refundApplyTime: true, refundArbitrationTime: true,
      refundArbitrationDeadline: true, refundArbitrationReason: true,
      items: true, _openid: true
    })
    .get()
    .catch(() => ({ data: [] }))

  return success({
    list: listRes.data || [],
    total,
    page,
    pageSize,
    hasMore: page * pageSize < total
  }, traceMeta.traceId)
}

// ==================== 以下为原有函数（保持兼容） ====================

async function handleApplyRefund(event, wxContext, openid) {
  const traceMeta = buildTraceMeta(event, wxContext)
  const orderId = String(event.orderId || '').trim()
  const refundAmountFen = event.refundAmountFen != null ? Number(event.refundAmountFen) : null
  const reason = String(event.reason || '').trim()

  if (!orderId) return fail(422, '订单ID不能为空', traceMeta.traceId)
  if (!reason) return fail(422, '退款原因不能为空', traceMeta.traceId)

  const orderRes = await db.collection('orders').doc(orderId).get().catch(() => null)
  const order = orderRes?.data
  if (!order) return fail(404, '订单不存在', traceMeta.traceId)
  if (order._openid !== openid) return fail(403, '无权操作该订单', traceMeta.traceId)
  if (!isRefundApplyAllowedStatus(order.paymentStatus)) return fail(4001, '订单状态不允许退款', traceMeta.traceId)

  const currentStatus = String(order.refundApplyStatus || '')
  if (!canTransitionTo(currentStatus, REFUND_STATUS.PENDING_REVIEW)) {
    return fail(4003, '已有待审核的退款申请，请勿重复提交', traceMeta.traceId)
  }

  const totalAmount = Number(order.totalAmount || 0)
  const refundedAmount = calcRefundedAmount(order)
  const canRefundAmount = totalAmount - refundedAmount
  if (canRefundAmount <= 0) return fail(4002, '订单无可退金额', traceMeta.traceId)

  let finalRefundAmount = canRefundAmount
  if (refundAmountFen != null) {
    finalRefundAmount = Math.min(Number(refundAmountFen), canRefundAmount)
    if (finalRefundAmount <= 0) return fail(4002, '退款金额必须大于0', traceMeta.traceId)
  }

  const transaction = await db.startTransaction()
  try {
    const freshOrderRes = await transaction.collection('orders').doc(orderId).get()
    const freshOrder = freshOrderRes.data
    const freshStatus = String(freshOrder.refundApplyStatus || '')
    if (!canTransitionTo(freshStatus, REFUND_STATUS.PENDING_REVIEW)) {
      await transaction.rollback()
      return fail(4003, '退款申请已在处理中，请勿重复提交', traceMeta.traceId)
    }

    const operationLogs = (freshOrder.operationLogs || []).concat([
      buildOperationLog('refund_apply', 'user', `用户申请退款：${fenToYuan(finalRefundAmount)}元，原因：${reason}`)
    ])

    await transaction.collection('orders').doc(orderId).update({
      data: {
        refundApplyStatus: REFUND_STATUS.PENDING_REVIEW,
        refundReason: reason,
        refundRequestedAmount: finalRefundAmount,
        refundAmount: 0,
        refundDeductionFee: 0,
        refundDeductionRate: 0,
        refundApplyTime: db.serverDate(),
        updateTime: db.serverDate(),
        operationLogs
      }
    })
    await transaction.commit()

    markRefundDirty(String(freshOrder.merchantId || ''))
    logWithTrace('info', '[applyRefund] 退款申请成功', { orderId, refundAmount: finalRefundAmount })
    return success({
      orderId,
      orderNo: freshOrder.orderNo || '',
      refundApplyStatus: REFUND_STATUS.PENDING_REVIEW,
      requestedAmount: finalRefundAmount,
      message: '退款申请已提交，等待商户审核'
    }, traceMeta.traceId)
  } catch (e) {
    await transaction.rollback()
    return fail(500, `退款申请失败：${e.message}`, traceMeta.traceId)
  }
}

async function handleReviewRefund(event, wxContext, openid) {
  const traceMeta = buildTraceMeta(event, wxContext)
  const orderId = String(event.orderId || '').trim()
  const merchantId = String(event.merchantId || '').trim()
  const approved = event.approved === true || event.approved === 'true' || event.decision === 'approve'
  const rejectReason = String(event.rejectReason || event.reviewReason || '').trim()

  if (!orderId || !merchantId) return fail(422, '订单ID和商户ID不能为空', traceMeta.traceId)
  if (!(await canOpenidManageMerchant(db, openid, merchantId))) return fail(403, '无权操作该商户订单', traceMeta.traceId)

  const orderRes = await db.collection('orders').doc(orderId).get().catch(() => null)
  const order = orderRes?.data
  if (!order) return fail(404, '订单不存在', traceMeta.traceId)
  if (String(order.merchantId || '') !== merchantId) return fail(403, '无权操作该订单', traceMeta.traceId)
  if (!isRefundReviewAllowedStatus(order.refundApplyStatus)) return fail(4005, '该订单退款申请不在待审核状态', traceMeta.traceId)
  if (order.refundReviewTime) return fail(4005, '该订单退款已审核', traceMeta.traceId)

  const transaction = await db.startTransaction()
  try {
    const freshOrderRes = await transaction.collection('orders').doc(orderId).get()
    const freshOrder = freshOrderRes.data
    if (freshOrder.refundReviewTime) {
      await transaction.rollback()
      return fail(4005, '退款申请已审核', traceMeta.traceId)
    }

    if (approved) {
      const operationLogs = (freshOrder.operationLogs || []).concat([
        buildOperationLog('refund_review_approved', 'merchant', '商户审核通过退款申请')
      ])
      await transaction.collection('orders').doc(orderId).update({
        data: {
          refundApplyStatus: REFUND_STATUS.APPROVED,
          refundReviewBy: openid,
          refundReviewTime: db.serverDate(),
          refundReviewApprovedAt: db.serverDate(),
          updateTime: db.serverDate(),
          operationLogs
        }
      })
      await transaction.commit()
      markRefundDirty(merchantId)
      return success({ orderId, orderNo: freshOrder.orderNo || '', refundApplyStatus: REFUND_STATUS.APPROVED, message: '退款审核已通过，请执行退款' }, traceMeta.traceId)
    } else {
      if (!rejectReason) {
        await transaction.rollback()
        return fail(422, '驳回原因不能为空', traceMeta.traceId)
      }
      const operationLogs = (freshOrder.operationLogs || []).concat([
        buildOperationLog('refund_review_rejected', 'merchant', `商户驳回退款申请：${rejectReason}`)
      ])
      await transaction.collection('orders').doc(orderId).update({
        data: {
          refundApplyStatus: REFUND_STATUS.REJECTED,
          refundFailReason: rejectReason,
          refundReviewBy: openid,
          refundReviewTime: db.serverDate(),
          updateTime: db.serverDate(),
          operationLogs
        }
      })
      await transaction.commit()
      markRefundDirty(merchantId)
      return success({ orderId, orderNo: freshOrder.orderNo || '', refundApplyStatus: REFUND_STATUS.REJECTED, message: '退款申请已驳回' }, traceMeta.traceId)
    }
  } catch (e) {
    await transaction.rollback()
    return fail(500, `审核失败：${e.message}`, traceMeta.traceId)
  }
}

async function handleExecuteRefund(event, wxContext, openid) {
  const traceMeta = buildTraceMeta(event, wxContext)
  const orderId = String(event.orderId || '').trim()
  const merchantId = String(event.merchantId || '').trim()

  if (!orderId || !merchantId) return fail(422, '订单ID和商户ID不能为空', traceMeta.traceId)
  if (!(await canOpenidManageMerchant(db, openid, merchantId))) return fail(403, '无权操作该商户订单', traceMeta.traceId)

  const orderRes = await db.collection('orders').doc(orderId).get().catch(() => null)
  const order = orderRes?.data
  if (!order) return fail(404, '订单不存在', traceMeta.traceId)
  if (String(order.merchantId || '') !== merchantId) return fail(403, '无权操作该订单', traceMeta.traceId)
  if (!isRefundExecuteAllowedStatus(order.refundApplyStatus)) return fail(4006, '该订单退款申请未审核通过', traceMeta.traceId)
  if (order.paymentStatus === 'refund_processing' || order.paymentStatus === 'refunded') return fail(4006, '该订单退款已执行', traceMeta.traceId)

  try {
    const result = await executeRefund(db, order, {
      refundAmount: Number(order.refundRequestedAmount || 0),
      reason: order.refundReason || '订单退款'
    }, 'merchant', openid)

    markRefundDirty(merchantId)
    return success({ orderId, orderNo: order.orderNo || '', paymentStatus: result.paymentStatus, refundAmount: result.refundAmount, message: '退款执行成功' }, traceMeta.traceId)
  } catch (e) {
    return fail(4007, `退款执行失败：${e.message}`, traceMeta.traceId)
  }
}

async function handleGetRefundStatus(event, wxContext, openid) {
  const traceMeta = buildTraceMeta(event, wxContext)
  const orderId = String(event.orderId || '').trim()
  if (!orderId) return fail(422, '订单ID不能为空', traceMeta.traceId)

  const orderRes = await db.collection('orders').doc(orderId).get().catch(() => null)
  const order = orderRes?.data
  if (!order) return fail(404, '订单不存在', traceMeta.traceId)
  if (order._openid !== openid && !(await canOpenidManageMerchant(db, openid, String(order.merchantId || ''))) && !(await isAdmin(openid))) {
    return fail(403, '无权查询该订单', traceMeta.traceId)
  }

  return success({
    orderId,
    orderNo: order.orderNo || '',
    refundApplyStatus: order.refundApplyStatus || '',
    refundRequestedAmount: Number(order.refundRequestedAmount || 0),
    refundAmount: Number(order.refundAmount || 0),
    refundReason: order.refundReason || '',
    refundApplyTime: order.refundApplyTime,
    refundReviewTime: order.refundReviewTime,
    refundTime: order.refundTime,
    refundArbitrationTime: order.refundArbitrationTime,
    refundArbitrationDeadline: order.refundArbitrationDeadline,
    refundArbitrationReason: order.refundArbitrationReason,
    refundArbitrationResult: order.refundArbitrationResult,
    paymentStatus: order.paymentStatus
  }, traceMeta.traceId)
}

// ==================== 辅助函数 ====================

function success(data, traceId) { return { code: 0, message: 'success', data, traceId } }
function fail(code, message, traceId) { return { code, message, data: null, traceId } }
function fenToYuan(fen) { return (Number(fen || 0) / 100).toFixed(2) }

function calcRefundedAmount(order) {
  const partials = Array.isArray(order.partialRefunds) ? order.partialRefunds : []
  return partials.reduce((sum, row) => sum + Math.max(0, Number(row?.refundAmount || 0)), 0)
}

function buildOperationLog(action, operator, note) {
  return { action, operator, note, time: new Date() }
}

function markRefundDirty(merchantId) {
  markDirty('orders:mixed', { v: 1, filterMerchantId: '' })
  if (merchantId) {
    markDirty('merchant:order:list', { merchantId, kind: 'product', status: 'all' })
    markDirty('merchant:order:list', { merchantId, kind: 'product', status: 'refund_pending_review' })
    markDirty('merchant:dashboard', { merchantId })
  }
}

exports.main = async (event, context) => {
  const result = await main(event, context)
  return result
}
