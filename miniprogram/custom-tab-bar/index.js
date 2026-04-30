/** 自定义底栏：整体更紧凑，四枚 Tab 图标统一盒子大小，避免「首页」房子偏大 */
const TAB_LIST = [
  {
    pagePath: 'pages/index/index',
    text: '首页',
    iconPath: '/images/tabbar/home.png',
    selectedIconPath: '/images/tabbar/home-active.png'
  },
  {
    pagePath: 'pages/product/list/list',
    text: '商城',
    iconPath: '/images/tabbar/mall.png',
    selectedIconPath: '/images/tabbar/mall-active.png'
  },
  {
    pagePath: 'pages/message/index/index',
    text: '消息',
    iconPath: '/images/tabbar/message.png',
    selectedIconPath: '/images/tabbar/message-active.png'
  },
  {
    pagePath: 'pages/profile/index/index',
    text: '我的',
    iconPath: '/images/tabbar/mine.png',
    selectedIconPath: '/images/tabbar/mine-active.png'
  }
]

Component({
  data: {
    selected: 0,
    list: TAB_LIST
  },

  lifetimes: {
    attached() {
      this.syncSelected()
    }
  },

  pageLifetimes: {
    show() {
      this.syncSelected()
    }
  },

  methods: {
    syncSelected() {
      const pages = getCurrentPages()
      if (!pages.length) return
      const route = pages[pages.length - 1].route || ''
      const idx = TAB_LIST.findIndex((x) => x.pagePath === route)
      if (idx >= 0 && idx !== this.data.selected) {
        this.setData({ selected: idx })
      }
    },

    switchTab(e) {
      const idx = Number(e.currentTarget.dataset.index)
      if (!Number.isFinite(idx) || idx < 0 || idx >= TAB_LIST.length) return
      if (idx === this.data.selected) return
      const path = TAB_LIST[idx].pagePath
      wx.switchTab({ url: `/${path}` })
    }
  }
})
