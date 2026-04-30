/**
 * 退款执行器 - 调用微信支付退款API
 * 企业级标准：支持微信商户退款、记录退款流水、保证数据一致性
 */

const { createRefundRecord, updateRefundRecordById } = require('../order/paymentRecords')
const { refundOrder } = require('../order/wechatPayCore')
const { loadPayConfigRaw } = require('../order/payConfig')

/**
 * 执行退款
 * @param {object} db - 数据库实例
 * @param {object} order - 订单对象
 * @param {object} refundInfo - 退款信息 { refundAmount, reason }
 * @param {string} operatorType - 操作者类型 'user' | 'merchant'
 * @param {string} operatorOpenid - 操作者openid
 * @returns {object} 退款结果
 */
async function executeRefund(db, order, refundInfo, operatorType, operatorOpenid) {
  const orderId = String(order._id || '')
  const orderNo = String(order.orderNo || '')
  const merchantId = String(order.merchantId || '')
  const openid = String(order._openid || '')
  const totalAmount = Number(order.totalAmount || 0)
  const refundAmount = Math.max(0, Math.floor(Number(refundInfo.refundAmount || 0)))

  if (refundAmount <= 0) {
    throw new Error('退款金额必须大于0')
  }

  if (refundAmount > totalAmount) {
    throw new Error('退款金额不能超过订单总额')
  }

  // 1. 创建退款记录
  const outRefundNo = `RF${Date.now()}${String(Math.floor(Math.random() * 10000)).padStart(4, '0')}`
  const outTradeNo = orderNo

  const requestSnapshot = {
    orderId,
    orderNo,
    merchantId,
    openid,
    outRefundNo,
    outTradeNo,
    refundAmountFen: refundAmount,
    totalAmountFen: totalAmount,
    subMchId: String(order.subMchId || '')
  }

  const created = await createRefundRecord(db, {
    bizType: 'order',
    bizId: orderId,
    bizNo: orderNo,
    merchantId,
    openid,
    outTradeNo,
    outRefundNo,
    refundAmount,
    reason: String(refundInfo.reason || '订单退款'),
    paymentChannel: 'wechat',
    payMode: String(order.payMode || ''),
    spMchId: String(order.spMchId || ''),
    subMchId: String(order.subMchId || ''),
    status: 'created',
    requestSnapshot,
    isPartialRefund: refundAmount < totalAmount
  })

  // 2. 调用微信退款API
  const payConfigRaw = await loadPayConfigRaw()

  let refundRes
  try {
    refundRes = await refundOrder(db, {
      outTradeNo,
      outRefundNo,
      refundAmountFen: refundAmount,
      totalAmountFen: totalAmount,
      subMchId: String(order.subMchId || '')
    }, payConfigRaw)
  } catch (e) {
    // 微信API调用失败，更新退款记录状态
    await updateRefundRecordById(db, String(created.refundRecordId || ''), {
      status: 'failed',
      responseSnapshot: { error: e.message },
      failReason: e.message
    })
    throw e
  }

  // 3. 解析微信退款结果
  const wxStatus = String((refundRes?.data?.status) || '').toUpperCase()
  const accepted = !wxStatus || wxStatus === 'SUCCESS' || wxStatus === 'PROCESSING'

  // 4. 更新退款记录
  await updateRefundRecordById(db, String(created.refundRecordId || ''), {
    refundId: String((refundRes?.data?.refund_id) || ''),
    status: accepted ? (wxStatus === 'PROCESSING' ? 'processing' : 'success') : 'failed',
    responseSnapshot: refundRes?.data || null,
    successTime: accepted ? new Date() : null,
    failReason: accepted ? null : '微信退款失败'
  })

  // 5. 构建退款记录
  const partialRefundRecord = {
    refundId: String(created.refundRecordId || ''),
    outRefundNo,
    refundAmount,
    requestedAmount: refundAmount,
    deductionFee: 0,
    deductionRate: 0,
    reason: String(refundInfo.reason || '订单退款'),
    refundTime: new Date(),
    status: accepted ? (wxStatus === 'PROCESSING' ? 'processing' : 'success') : 'failed',
    stage: 'full'
  }

  // 6. 更新订单状态（由调用方在事务中执行）
  const paymentStatus = wxStatus === 'PROCESSING' 
    ? 'refund_processing' 
    : (refundAmount < totalAmount ? 'partial_refunded' : 'refund_processing')

  return {
    orderId,
    orderNo,
    refundRecordId: String(created.refundRecordId || ''),
    outRefundNo,
    refundAmount,
    paymentStatus,
    refundStatus: accepted ? (wxStatus === 'PROCESSING' ? 'processing' : 'success') : 'failed',
    partialRefundRecord,
    operationLogs: [
      buildOperationLog('refund_execute', operatorType, 
        `发起退款，申请${fenToYuan(refundAmount)}元`)
    ]
  }
}

/**
 * 构建操作日志
 */
function buildOperationLog(action, operator, note) {
  return {
    action,
    operator,
    note,
    time: new Date()
  }
}

/**
 * 分转元
 */
function fenToYuan(fen) {
  return (Number(fen || 0) / 100).toFixed(2)
}

module.exports = {
  executeRefund
}
