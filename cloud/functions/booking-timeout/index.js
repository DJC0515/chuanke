const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

function success(data) {
  return { code: 0, message: 'success', data }
}

function fail(code, message) {
  return { code, message, data: null }
}

function buildOperationLog(action, operator, note) {
  return {
    action,
    operator,
    note: note || '',
    time: new Date().toISOString()
  }
}

function isCollectionNotExistsError(error) {
  const msg = String(error?.errMsg || error?.message || '')
  return msg.includes('DATABASE_COLLECTION_NOT_EXIST') || msg.includes('Db or Table not exist') || msg.includes('-502005')
}

async function ensureBookingsCollection() {
  await db.collection('bookings').limit(1).get().catch((error) => {
    if (isCollectionNotExistsError(error)) {
      throw new Error('bookings 集合不存在，请先在云开发控制台创建')
    }
    throw error
  })
}

async function cancelByStatusAndDeadline({ status, deadline, actionName, reasonText, logText }) {
  const queryRes = await db.collection('bookings').where({
    status,
    createTime: _.lte(deadline)
  }).limit(100).get()

  const list = queryRes.data || []
  let cancelledCount = 0
  const cancelledIds = []

  for (const item of list) {
    const operationLogs = (item.operationLogs || []).concat([
      buildOperationLog(actionName, 'system', logText)
    ])

    await db.collection('bookings').doc(item._id).update({
      data: {
        status: 'cancelled',
        cancelReason: reasonText,
        cancelTime: db.serverDate(),
        updateTime: db.serverDate(),
        operationLogs
      }
    })

    cancelledCount += 1
    cancelledIds.push(item._id)
  }

  return { scanned: list.length, cancelledCount, cancelledIds }
}

/**
 * 处理超时未支付预约
 * @param {number} timeoutMinutes 超时分钟数
 * @returns {Promise<object>}
 */
async function cancelUnpaidTimeoutBookings(timeoutMinutes) {
  const deadline = new Date(Date.now() - timeoutMinutes * 60 * 1000)
  const result = await cancelByStatusAndDeadline({
    status: 'unpaid',
    deadline,
    actionName: 'timeout_cancel',
    reasonText: `超时${timeoutMinutes}分钟未支付，系统自动取消`,
    logText: `超时${timeoutMinutes}分钟自动取消`
  })

  return { timeoutMinutes, ...result }
}

/**
 * 处理待确认超时预约
 * @param {number} timeoutHours 超时小时数
 * @returns {Promise<object>}
 */
async function cancelPendingConfirmTimeoutBookings(timeoutHours) {
  const deadline = new Date(Date.now() - timeoutHours * 60 * 60 * 1000)
  const result = await cancelByStatusAndDeadline({
    status: 'pending_confirm',
    deadline,
    actionName: 'confirm_timeout_cancel',
    reasonText: `待确认超过${timeoutHours}小时，系统自动取消`,
    logText: `待确认超时${timeoutHours}小时自动取消`
  })

  return { timeoutHours, ...result }
}

exports.main = async (event) => {
  const action = String(event?.action || 'runAll')

  try {
    await ensureBookingsCollection()

    if (action === 'cancelUnpaid') {
      const timeoutMinutes = Math.max(1, Number(event?.timeoutMinutes || 30))
      const result = await cancelUnpaidTimeoutBookings(timeoutMinutes)
      return success({ action, ...result })
    }

    if (action === 'cancelPendingConfirm') {
      const timeoutHours = Math.max(1, Number(event?.timeoutHours || 24))
      const result = await cancelPendingConfirmTimeoutBookings(timeoutHours)
      return success({ action, ...result })
    }

    if (action === 'runAll') {
      const timeoutMinutes = Math.max(1, Number(event?.timeoutMinutes || 30))
      const timeoutHours = Math.max(1, Number(event?.timeoutHours || 24))
      const unpaid = await cancelUnpaidTimeoutBookings(timeoutMinutes)
      const pendingConfirm = await cancelPendingConfirmTimeoutBookings(timeoutHours)
      return success({
        action,
        unpaid,
        pendingConfirm
      })
    }

    return fail(422, '无效的 action，仅支持 runAll / cancelUnpaid / cancelPendingConfirm')
  } catch (error) {
    console.error('[booking-timeout] 执行失败', error)
    return fail(500, `执行失败: ${error.message || '未知错误'}`)
  }
}
