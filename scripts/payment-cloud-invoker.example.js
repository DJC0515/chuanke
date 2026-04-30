/**
 * 云函数调用器示例（供 scripts/payment-smoke-check.js --live 使用）。
 *
 * 使用方式：
 * 1) 复制本文件为 scripts/payment-cloud-invoker.js
 * 2) 按你本地环境接入真实调用逻辑（如 tcb-admin-node / 内部网关 / 自建代理）
 * 3) 设置环境变量：
 *    set CLOUD_INVOKER=./scripts/payment-cloud-invoker.js
 * 4) 执行：
 *    node scripts/payment-smoke-check.js --live
 */

/**
 * @param {string} functionName 云函数名
 * @param {object} data 云函数入参
 * @returns {Promise<any>} 云函数返回
 */
async function invoke(functionName, data) {
  // TODO: 在这里替换成你的真实云函数调用实现
  // 例如：
  // const tcb = require('@cloudbase/node-sdk')
  // const app = tcb.init({ env: '你的环境ID', secretId: '***', secretKey: '***' })
  // const res = await app.callFunction({ name: functionName, data })
  // return res && res.result ? res.result : res
  throw new Error(`请先实现 invoke()，当前无法调用: ${functionName}`)
}

module.exports = { invoke }
