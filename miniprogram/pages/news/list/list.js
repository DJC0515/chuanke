Page({
  data: {
    currentTab: 'all',
    tabs: [
      { id: 'all', name: '全部' },
      { id: 'policy', name: '政策通知' },
      { id: 'match', name: '比赛信息' },
      { id: 'mentor', name: '导师资源' },
      { id: 'event', name: '活动预告' }
    ],
    list: [
      {
        id: 'n1',
        title: '大学生创新创业大赛报名开启',
        desc: '2024年全国大学生创新创业大赛正式启动报名，欢迎各位同学积极参与，展示创新创业成果',
        date: '2024-01-15',
        category: 'match',
        cover: 'https://images.unsplash.com/photo-1523050854058-8df90110c9f1?auto=format&fit=crop&w=600&q=80'
      },
      {
        id: 'n2',
        title: '创业政策扶持最新解读',
        desc: '国家出台最新创业扶持政策，为大学生创业提供更多支持和保障，包括资金补贴、场地优惠等',
        date: '2024-01-14',
        category: 'policy',
        cover: 'https://images.unsplash.com/photo-1454165804606-c3d57bc86b40?auto=format&fit=crop&w=600&q=80'
      },
      {
        id: 'n3',
        title: '导师面对面：互联网创业经验分享',
        desc: '资深互联网创业导师将分享多年创业经验，解答创业过程中的常见问题，助力学生创业梦想',
        date: '2024-01-13',
        category: 'mentor',
        cover: 'https://images.unsplash.com/photo-1573496359142-b8d87734a5a2?auto=format&fit=crop&w=600&q=80'
      },
      {
        id: 'n4',
        title: '校园创客空间开放申请',
        desc: '校园创客空间正式向全校学生开放申请，提供免费办公场地、设备支持和创业指导服务',
        date: '2024-01-12',
        category: 'event',
        cover: 'https://images.unsplash.com/photo-1497366216548-37526070297c?auto=format&fit=crop&w=600&q=80'
      }
    ],
    displayList: []
  },

  onLoad() {
    wx.showToast({ title: '创业资讯功能还在开发中', icon: 'none' })
  },

  onTabTap(e) {
    wx.showToast({ title: '创业资讯功能还在开发中', icon: 'none' })
  },

  filterList() {
    const tab = this.data.currentTab
    const list = this.data.list || []
    const displayList = tab === 'all' ? list : list.filter((item) => item.category === tab)
    this.setData({ displayList })
  }
})
