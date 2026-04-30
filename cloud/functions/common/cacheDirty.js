/**
 * 缓存失效标记（Cloud 端兼容层）
 * 前端通过 utils/cache-dirty.js 使用 wx.setStorageSync 实现
 * Cloud 端仅做 No-Op，实际失效由前端在 API 调用成功后自行标记
 */
function markDirty() {}

module.exports = {
  markDirty
}
