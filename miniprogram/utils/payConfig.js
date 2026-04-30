/**
 * 支付相关开关（资质前：模拟环境与正式参数注入隔离）
 *
 * 当前项目已收敛为仅线上支付：
 * - wechat：走微信支付数据结构；未配置服务商商户号时云端为模拟参数（_isMock）
 */
module.exports = {
  /** @type {'wechat'} */
  paymentIntent: 'wechat'
}
