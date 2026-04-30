const { fenToYuan } = require('../../utils/price')

Component({
  properties: {
    goods: {
      type: Object,
      value: {}
    },
    favoriting: {
      type: Boolean,
      value: false
    }
  },
  data: {
    priceText: '0.00'
  },
  observers: {
    goods(goods) {
      this.setData({
        priceText: fenToYuan(goods.price)
      })
    }
  },
  methods: {
    onTap() {
      // 使用自定义事件名，避免与原生 tap 事件语义冲突
      this.triggerEvent('cardtap', { id: this.data.goods._id })
    },
    onFavoriteTap() {
      this.triggerEvent('favoritetap', { id: this.data.goods._id })
    }
  }
})
