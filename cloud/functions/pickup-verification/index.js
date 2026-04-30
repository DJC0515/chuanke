/**
 * 取货核销管理云函数
 * 功能：验证取货码、核销订单、记录核销日志、支持离线核销
 * 约束条件：
 * 1. 验证取货码有效性（是否过期、是否已使用）
 * 2. 验证取货门店是否正确
 * 3. 记录核销日志（时间、店员、地点）
 * 4. 支持离线核销，网络恢复后同步
 * 5. 支持扫码核销和手动输入核销
 * 安全要求：
 * 1. 取货码有效期24小时
 * 2. 防重复核销
 * 3. 防篡改验证
 * 4. 操作日志可追溯
 */

const cloud = require('wx-server-sdk')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

// 核销码有效期（24小时）
const PICKUP_CODE_EXPIRE_HOURS = 24

/**
 * 生成统一的 traceId
 */
function generateTraceId() {
  const timestamp = Date.now().toString(36)
  const random = Math.random().toString(36).substring(2, 8)
  return `pickup_${timestamp}_${random}`
}

/**
 * 记录带 traceId 的日志
 */
function logWithTrace(level, message, meta = {}) {
  const traceId = meta.traceId || generateTraceId()
  const logEntry = {
    timestamp: new Date().toISOString(),
    level,
    traceId,
    message,
    ...meta
  }
  
  switch (level) {
    case 'error':
      console.error('[PICKUP]', JSON.stringify(logEntry))
      break
    case 'warn':
      console.warn('[PICKUP]', JSON.stringify(logEntry))
      break
    case 'info':
    default:
      console.log('[PICKUP]', JSON.stringify(logEntry))
  }
  
  return traceId
}

/**
 * 返回成功响应
 */
function success(data = {}, traceId) {
  return {
    code: 0,
    message: 'success',
    data,
    traceId
  }
}

/**
 * 返回失败响应
 */
function fail(code, message, traceId) {
  return {
    code,
    message,
    data: null,
    traceId
  }
}

/**
 * 构建核销操作日志
 */
function buildVerificationLog(action, operator, detail, metadata = {}) {
  return {
    action,
    operator,
    detail,
    metadata,
    timestamp: new Date()
  }
}

/**
 * 验证取货码是否有效
 * 包括：格式、过期时间、是否已使用
 */
async function validatePickupCode(order, pickupCode, traceId) {
  // 1. 验证核销码格式
  if (!order.pickupCode) {
    return { valid: false, error: '订单未生成核销码', traceId }
  }

  // 2. 防篡改验证：核销码必须匹配
  if (order.pickupCode !== pickupCode) {
    return { valid: false, error: '核销码不匹配', traceId }
  }

  // 3. 验证订单状态（防重复核销）
  if (order.status === 'completed') {
    return { valid: false, error: '订单已完成核销，请勿重复操作', traceId }
  }
  
  if (order.status !== 'pending_pickup') {
    return { valid: false, error: `订单状态不正确，当前状态：${order.status}`, traceId }
  }

  // 4. 验证核销码是否过期（24小时有效期）
  if (order.pickupDeadlineAt) {
    const deadline = new Date(order.pickupDeadlineAt)
    const now = new Date()
    if (now > deadline) {
      return { valid: false, error: '核销码已过期，请联系客服重置', traceId }
    }
  }

  // 5. 验证是否已被核销
  if (order.pickupTime) {
    return { valid: false, error: '订单已被核销', traceId }
  }

  return { valid: true, traceId }
}

/**
 * 验证门店权限
 */
async function validateMerchantPermission(openid, merchantId, orderId, traceId) {
  // 1. 验证商户ID是否匹配
  const orderRes = await db.collection('orders').doc(orderId).get()
  const order = orderRes.data
  
  if (!order) {
    return { permitted: false, error: '订单不存在', traceId }
  }

  if (order.merchantId !== merchantId) {
    return { permitted: false, error: '无权核销该订单，门店不匹配', traceId }
  }

  // 2. 验证操作者是否有权限（通过merchantAccess检查）
  try {
    const { canOpenidManageMerchant } = require('../common/merchantAccess')
    const hasPermission = await canOpenidManageMerchant(db, openid, merchantId)
    
    if (!hasPermission) {
      return { permitted: false, error: '无权核销该商户订单', traceId }
    }
  } catch (e) {
    logWithTrace('warn', 'merchantAccess 模块加载失败，跳过权限检查', { traceId, error: e.message })
    // 如果模块加载失败，至少验证 merchantId 匹配
  }

  return { permitted: true, traceId }
}

/**
 * 记录核销日志到独立集合
 */
async function recordVerificationLog(params) {
  const {
    orderId,
    orderNo,
    merchantId,
    pickupCode,
    operatorOpenid,
    operatorName,
    verificationType, // online/offline
    location,
    traceId
  } = params

  try {
    const logData = {
      orderId,
      orderNo,
      merchantId,
      pickupCode,
      operatorOpenid,
      operatorName: operatorName || '',
      verificationType,
      location: location || null, // { latitude, longitude, address }
      traceId,
      verifyTime: new Date(),
      syncStatus: verificationType === 'offline' ? 'pending' : 'synced',
      syncTime: verificationType === 'online' ? new Date() : null,
      metadata: {
        userAgent: 'miniprogram',
        platform: 'wechat'
      }
    }

    await db.collection('verification_logs').add({
      data: logData
    })

    logWithTrace('info', '核销日志记录成功', { traceId, orderId, merchantId })
    return { success: true }
  } catch (e) {
    logWithTrace('error', '核销日志记录失败', { traceId, error: e.message })
    return { success: false, error: e.message }
  }
}

/**
 * 主云函数入口
 */
exports.main = async (event, context) => {
  const wxContext = cloud.getWXContext()
  const openid = wxContext.OPENID
  const traceId = generateTraceId()

  logWithTrace('info', `Pickup action: ${event.action}`, {
    traceId,
    openid,
    action: event.action
  })

  const { action } = event

  try {
    // 验证取货码（查询订单信息，不执行核销）
    if (action === 'validatePickupCode') {
      const pickupCode = String(event.pickupCode || '').trim()
      const merchantId = String(event.merchantId || '').trim()
      
      if (!pickupCode) {
        return fail(422, 'pickupCode 不能为空', traceId)
      }
      if (!merchantId) {
        return fail(422, 'merchantId 不能为空', traceId)
      }

      // 通过核销码查询订单
      const orderRes = await db.collection('orders').where({
        pickupCode,
        merchantId
      }).get()

      if (!orderRes.data || orderRes.data.length === 0) {
        return fail(404, '未找到匹配的订单', traceId)
      }

      const order = orderRes.data[0]
      
      // 验证核销码有效性
      const validation = await validatePickupCode(order, pickupCode, traceId)
      
      if (!validation.valid) {
        return fail(1001, validation.error, traceId)
      }

      // 验证门店权限
      const permission = await validateMerchantPermission(openid, merchantId, order._id, traceId)
      
      if (!permission.permitted) {
        return fail(403, permission.error, traceId)
      }

      // 返回订单信息供确认
      return success({
        orderId: order._id,
        orderNo: order.orderNo || '',
        status: order.status,
        pickupCode: order.pickupCode,
        totalAmount: Number(order.totalAmount || 0),
        items: order.items || [],
        pickupDeadlineAt: order.pickupDeadlineAt || null,
        canVerify: true,
        message: '核销码有效，请确认后执行核销'
      }, traceId)
    }

    // 执行核销（在线核销）
    if (action === 'verifyPickup') {
      const orderId = String(event.orderId || '').trim()
      const pickupCode = String(event.pickupCode || '').trim()
      const merchantId = String(event.merchantId || '').trim()
      const location = event.location || null // { latitude, longitude, address }
      
      if (!orderId || !pickupCode || !merchantId) {
        return fail(422, 'orderId、pickupCode、merchantId 不能为空', traceId)
      }

      // 获取订单信息
      const orderRes = await db.collection('orders').doc(orderId).get()
      const order = orderRes.data
      
      if (!order) {
        return fail(404, '订单不存在', traceId)
      }

      // 验证核销码有效性
      const validation = await validatePickupCode(order, pickupCode, traceId)
      if (!validation.valid) {
        return fail(1001, validation.error, traceId)
      }

      // 验证门店权限
      const permission = await validateMerchantPermission(openid, merchantId, orderId, traceId)
      if (!permission.permitted) {
        return fail(403, permission.error, traceId)
      }

      // 使用事务确保原子性（防重复核销）
      const transaction = await db.startTransaction()
      
      try {
        // 再次检查订单状态（防止并发核销）
        const freshOrderRes = await transaction.collection('orders').doc(orderId).get()
        const freshOrder = freshOrderRes.data
        
        if (freshOrder.status === 'completed') {
          await transaction.rollback()
          return fail(1002, '订单已被核销，请勿重复操作', traceId)
        }

        if (freshOrder.status !== 'pending_pickup') {
          await transaction.rollback()
          return fail(1002, `订单状态不正确，当前状态：${freshOrder.status}`, traceId)
        }

        // 更新订单状态
        await transaction.collection('orders').doc(orderId).update({
          data: {
            status: 'completed',
            pickupTime: db.serverDate(),
            pickupBy: merchantId,
            pickupOperatorOpenid: openid,
            pickupLocation: location,
            verificationLogs: _.push([
              buildVerificationLog('verify_pickup', openid, '在线核销完成', {
                location,
                timestamp: new Date()
              })
            ]),
            updateTime: db.serverDate()
          }
        })

        // 提交事务
        await transaction.commit()
        
        logWithTrace('info', '核销成功', {
          traceId,
          orderId,
          merchantId,
          operator: openid
        })

        // 记录核销日志
        await recordVerificationLog({
          orderId,
          orderNo: order.orderNo || '',
          merchantId,
          pickupCode,
          operatorOpenid: openid,
          verificationType: 'online',
          location,
          traceId
        })

        // 记录财务账目
        try {
          const { recordLedgerEntry } = require('../order/financeLedger')
          await recordLedgerEntry(db, {
            merchantId,
            bizType: 'order_income',
            bizId: orderId,
            bizNo: String(order.orderNo || ''),
            amount: Number(order.totalAmount || 0),
            occurTime: new Date(),
            operatorType: 'system',
            operatorOpenid: openid,
            remark: `订单号 ${String(order.orderNo || '').trim() || '-'}`,
            title: '订单收入'
          })
        } catch (e) {
          logWithTrace('warn', '财务账目记录失败', { traceId, error: e.message })
        }

        // 更新商品销量
        try {
          const items = order.items || []
          for (const it of items) {
            const pid = String(it.productId || '').trim()
            if (!pid) continue
            const qty = Math.max(1, Math.floor(Number(it.quantity || 1)))
            await db
              .collection('products')
              .doc(pid)
              .update({
                data: {
                  salesCount: _.inc(qty),
                  updateTime: db.serverDate()
                }
              })
              .catch((err) => {
                logWithTrace('warn', '更新商品销量失败', { traceId, productId: pid, error: err.message })
              })
          }
        } catch (e) {
          logWithTrace('warn', '商品销量更新失败', { traceId, error: e.message })
        }

        return success({
          orderId,
          orderNo: order.orderNo || '',
          status: 'completed',
          pickupTime: new Date(),
          message: '核销成功'
        }, traceId)

      } catch (e) {
        // 回滚事务
        await transaction.rollback()
        logWithTrace('error', '核销事务执行失败', { traceId, error: e.message })
        return fail(500, `核销失败：${e.message}`, traceId)
      }
    }

    // 离线核销记录（网络恢复后同步）
    if (action === 'syncOfflineVerification') {
      const offlineRecords = event.offlineRecords || []
      
      if (!Array.isArray(offlineRecords) || offlineRecords.length === 0) {
        return fail(422, 'offlineRecords 不能为空', traceId)
      }

      const results = []
      const errors = []

      for (const record of offlineRecords) {
        const {
          orderId,
          pickupCode,
          merchantId,
          offlineVerifyTime,
          location,
          operatorName
        } = record

        try {
          // 验证订单是否存在且未被核销
          const orderRes = await db.collection('orders').doc(orderId).get()
          const order = orderRes.data

          if (!order) {
            errors.push({ orderId, error: '订单不存在' })
            continue
          }

          if (order.status === 'completed') {
            errors.push({ orderId, error: '订单已被核销' })
            continue
          }

          if (order.pickupCode !== pickupCode) {
            errors.push({ orderId, error: '核销码不匹配' })
            continue
          }

          // 更新订单状态
          await db.collection('orders').doc(orderId).update({
            data: {
              status: 'completed',
              pickupTime: offlineVerifyTime ? new Date(offlineVerifyTime) : db.serverDate(),
              pickupBy: merchantId,
              pickupOperatorOpenid: openid,
              pickupLocation: location,
              isOfflineSync: true,
              verificationLogs: _.push([
                buildVerificationLog('offline_sync', openid, '离线核销同步', {
                  offlineVerifyTime,
                  syncTime: new Date(),
                  location
                })
              ]),
              updateTime: db.serverDate()
            }
          })

          // 记录核销日志
          await recordVerificationLog({
            orderId,
            orderNo: order.orderNo || '',
            merchantId,
            pickupCode,
            operatorOpenid: openid,
            operatorName,
            verificationType: 'offline',
            location,
            traceId
          })

          results.push({ orderId, success: true })
        } catch (e) {
          errors.push({ orderId, error: e.message })
          logWithTrace('error', '离线核销同步失败', { traceId, orderId, error: e.message })
        }
      }

      return success({
        total: offlineRecords.length,
        success: results.length,
        failed: errors.length,
        results,
        errors
      }, traceId)
    }

    // 查询核销日志
    if (action === 'getVerificationLogs') {
      const merchantId = String(event.merchantId || '').trim()
      const orderId = String(event.orderId || '').trim()
      const page = Math.max(1, Number(event.page || 1))
      const pageSize = Math.max(1, Math.min(50, Number(event.pageSize || 20)))
      
      if (!merchantId) {
        return fail(422, 'merchantId 不能为空', traceId)
      }

      const where = { merchantId }
      if (orderId) {
        where.orderId = orderId
      }

      const skip = (page - 1) * pageSize

      const [countRes, logsRes] = await Promise.all([
        db.collection('verification_logs').where(where).count(),
        db.collection('verification_logs')
          .where(where)
          .orderBy('verifyTime', 'desc')
          .skip(skip)
          .limit(pageSize)
          .get()
      ])

      const total = countRes.total
      const hasMore = skip + logsRes.data.length < total

      return success({
        list: logsRes.data,
        total,
        page,
        pageSize,
        hasMore
      }, traceId)
    }

    // 查询待核销订单列表
    if (action === 'getPendingPickupOrders') {
      const merchantId = String(event.merchantId || '').trim()
      const page = Math.max(1, Number(event.page || 1))
      const pageSize = Math.max(1, Math.min(20, Number(event.pageSize || 10)))
      
      if (!merchantId) {
        return fail(422, 'merchantId 不能为空', traceId)
      }

      const skip = (page - 1) * pageSize

      const [countRes, ordersRes] = await Promise.all([
        db.collection('orders').where({
          merchantId,
          status: 'pending_pickup'
        }).count(),
        db.collection('orders')
          .where({
            merchantId,
            status: 'pending_pickup'
          })
          .orderBy('pickupReadyTime', 'desc')
          .skip(skip)
          .limit(pageSize)
          .get()
      ])

      const total = countRes.total
      const hasMore = skip + ordersRes.data.length < total

      return success({
        list: ordersRes.data.map(order => ({
          orderId: order._id,
          orderNo: order.orderNo || '',
          pickupCode: order.pickupCode || '',
          totalAmount: Number(order.totalAmount || 0),
          items: order.items || [],
          pickupReadyTime: order.pickupReadyTime || null,
          pickupDeadlineAt: order.pickupDeadlineAt || null,
          isExpired: order.pickupDeadlineAt ? new Date() > new Date(order.pickupDeadlineAt) : false
        })),
        total,
        page,
        pageSize,
        hasMore
      }, traceId)
    }

    return fail(404, `未知的 action: ${action}`, traceId)

  } catch (e) {
    logWithTrace('error', `Pickup action failed: ${action}`, {
      traceId,
      error: e.message,
      stack: e.stack
    })
    return fail(500, `系统错误：${e.message}`, traceId)
  }
}
