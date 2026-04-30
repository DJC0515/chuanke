/**
 * 自定义导航栏高度（与微信胶囊对齐），供首页/商城等顶栏使用
 */

function getHeaderNavMetrics() {
  const sys = wx.getSystemInfoSync() || {}
  const winW = Number(sys.windowWidth) || 375
  const statusBarHeight = Math.max(0, Number(sys.statusBarHeight) || 20)
  let mb = {}
  try {
    mb = wx.getMenuButtonBoundingClientRect() || {}
  } catch (e) {
    mb = {}
  }
  const mbTop = Number.isFinite(Number(mb.top)) ? Number(mb.top) : statusBarHeight
  const mbH = Number.isFinite(Number(mb.height)) && Number(mb.height) > 0 ? Number(mb.height) : 32
  const mbLeft = Number.isFinite(Number(mb.left)) && Number(mb.left) > 0 ? Number(mb.left) : winW - 91
  let navContentHeight = mbH + Math.max(0, mbTop - statusBarHeight) * 2
  if (!Number.isFinite(navContentHeight) || navContentHeight < 36) navContentHeight = 44
  if (navContentHeight > 64) navContentHeight = 64
  const navTotalHeight = statusBarHeight + navContentHeight
  let menuButtonWidth = Math.max(0, winW - mbLeft)
  if (!Number.isFinite(menuButtonWidth) || menuButtonWidth < 60) menuButtonWidth = 87
  return { statusBarHeight, navContentHeight, navTotalHeight, menuButtonWidth }
}

module.exports = { getHeaderNavMetrics }
