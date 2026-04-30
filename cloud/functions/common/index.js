const cloud = require('wx-server-sdk')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

/**
 * common 目录主要用于共享模块单源维护（merchantAccess/financeLedger/paymentRecords/wechatPayCore）。
 * 这里提供一个最小入口，避免批量上传云函数时 common 因缺少入口而创建失败。
 */
exports.main = async (event = {}) => {
  const action = String(event.action || 'ping')
  if (action === 'ping') {
    return {
      code: 0,
      message: 'success',
      data: {
        module: 'common',
        note: '该云函数仅用于上传兼容，业务请调用其他函数',
        files: ['merchantAccess.js', 'financeLedger.js', 'paymentRecords.js', 'wechatPayCore.js']
      }
    }
  }
  return {
    code: 422,
    message: '无效的 action，支持 ping',
    data: null
  }
}
