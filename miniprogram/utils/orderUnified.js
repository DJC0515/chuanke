/**

 * 统一订单筛选项（商品订单 + 服务预约）

 * 与 pages/order/list 及 profile 订单预览共用

 */



/**

 * 订单可评总次数 = 各商品行购买件数之和（与云函数 review 一致）

 * @param {Array<{ quantity?: number }>} items

 */

function computeOrderReviewQuota(items) {

  let sum = 0

  for (const it of items || []) {

    sum += Math.max(1, Number(it.quantity || 1))

  }

  return Math.max(1, sum)

}



/**

 * 是否已完成全部评价（商品：已评条数 >= 可评次数；预约：reviewed）

 * @param {{ bizType: 'order'|'booking', status: string, reviewed?: boolean, items?: any[], reviewQuota?: number, reviewSubmitCount?: number }} item

 */

function isFullyReviewed(item) {

  const s = String(item.status || '')

  if (s !== 'completed') return false

  const biz = item.bizType

  if (biz === 'booking') {

    return Boolean(item.reviewed)

  }

  if (biz === 'order') {

    const items = item.items || []

    const quota =

      Number(item.reviewQuota) > 0 ? Number(item.reviewQuota) : computeOrderReviewQuota(items)

    let submitted = Number(item.reviewSubmitCount || 0)

    if (item.reviewed === true && submitted === 0) {

      submitted = quota

    }

    return submitted >= quota && quota > 0

  }

  return Boolean(item.reviewed)

}



/**

 * @param {{ bizType: 'order'|'booking', status: string, reviewed?: boolean, items?: any[], reviewQuota?: number, reviewSubmitCount?: number }} item

 * @returns {'cancelled'|'unpaid'|'pending_pickup'|'pending_review'|'completed'|'other'}

 */

function computeUnifiedTab(item) {

  const s = String(item.status || '')

  const biz = item.bizType

  const reviewed = isFullyReviewed(item)

  if (s === 'cancelled' || s === 'refunded') return 'cancelled'

  if (s === 'unpaid') return 'unpaid'

  if (biz === 'order') {

    if (s === 'pending_pickup' || s === 'pending_delivery' || s === 'pending_prepare') return 'pending_pickup'

    if (s === 'completed') return reviewed ? 'completed' : 'pending_review'

  }

  if (biz === 'booking') {

    if (s === 'pending_confirm' || s === 'confirmed' || s === 'pending_completion') return 'pending_pickup'

    if (s === 'completed') return reviewed ? 'completed' : 'pending_review'

  }

  return 'other'

}



/**

 * @param {{ unifiedTab: string }} item

 * @param {string} tab

 */

function matchStatusTab(item, tab) {

  if (tab === 'all') return true

  const u = item.unifiedTab

  if (tab === 'cancelled') return u === 'cancelled'

  if (u === 'cancelled') return false

  return u === tab

}



module.exports = {

  computeUnifiedTab,

  matchStatusTab,

  computeOrderReviewQuota,

  isFullyReviewed

}


