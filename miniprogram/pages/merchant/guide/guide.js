const { guardRole } = require('../../../utils/role-guard')

Page({
  onLoad() {
    guardRole('merchant', { noPermissionText: '仅商户可使用该功能' })
  }
})
