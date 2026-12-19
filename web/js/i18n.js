// doc-lens: 极简纯原生国际化 (Native Lightweight i18n Engine)
(function() {
  'use strict';

  const STORAGE_KEY = 'doc_lens_lang';

  const TRANSLATIONS = {
    'zh-CN': {
      common: {
        confirm: '确定',
        cancel: '取消',
        close: '关闭',
        save: '保存',
        copy: '复制',
        copied: '已复制',
        copiedExclamation: '已复制！',
        refresh: '刷新',
        loading: '加载中...',
        filter: '过滤',
        all: '全部',
        search: '搜索',
        clear: '清空',
        collapse: '收起',
        expand: '展开',
        back: '返回',
        actions: '操作',
        status: '状态',
        itemsCount: '{count} 项',
        noMatch: '未找到匹配结果',
        readFailed: '读取失败: {msg}'
      },
      header: {
        backBtn: '返回上一页',
        toggleSidebar: '切换目录树 (Alt+B)',
        sharedBadge: '分享',
        repoBreadcrumb: '知识库',
        offlineBadge: '离线',
        offlineBadgeTitle: '当前网络已断开，正在使用离线缓存',
        searchPlaceholder: '搜索文件',
        appearanceTitle: '外观与排版设置',
        appearanceHeading: '主题与排版偏好',
        themeLabel: '外观主题',
        themeLight: '浅色',
        themeDark: '深色',
        fontLabel: '正文字体风格',
        fontSystem: '系统原生',
        fontSystemDesc: '苹方 / 微软雅黑',
        fontPuhuiti: '阿里普惠',
        fontPuhuitiDesc: '挺拔清爽 / 现代工业',
        fontWenkai: '霞鹜文楷',
        fontWenkaiDesc: '沉浸书卷 / 屏幕优化',
        fontSerif: '思源宋体',
        fontSerifDesc: '严肃典雅 / 研报出版',
        fontSizeLabel: '阅读字号微调',
        fontSizeSmaller: '缩小字号',
        fontSizeBigger: '放大字号',
        languageLabel: '界面语言',
        pwaSectionLabel: '应用与离线 (PWA)',
        pwaInstallBtn: '📲 安装为桌面/手机 App',
        pwaInstallIosBtn: '📲 添加到主屏幕 (iOS)',
        pwaOfflineShelfBtn: '📦 离线书架与存储',
        pwaCheckUpdateBtn: '🔄 检查服务端更新',
        listenQueueBtn: '听文章',
        listenQueueBtnTitle: '打开听文章与播单面板',
        sharesHubBtn: '公开链接',
        sharesHubBtnTitle: '统一管理所有对外公开分享链接',
        sharedHomeBtn: '主知识库',
        sharedHomeBtnTitle: '访问 DocLens 知识库首页'
      },
      sidebar: {
        repoIndex: '知识库目录',
        switchRepo: '切换挂载知识库',
        switchRepoSpace: '切换知识库空间',
        collapseTree: '收起目录树 (Alt+B)',
        expandTree: '展开目录树 (Alt+B)',
        closeSidebar: '关闭目录',
        filterPlaceholder: '过滤当前目录树...',
        clearSearch: '清空搜索',
        tabTree: '目录树',
        tabTreeTitle: '知识库文件目录',
        tabFav: '收藏',
        tabFavTitle: '已收藏的文档与书签',
        tabRecent: '最近',
        tabRecentTitle: '最近阅读记录与研报',
        sectionFavorites: '我的收藏与书签',
        emptyFavorites: '暂无收藏与书签，可收藏单篇文档或给目录打书签',
        sectionFileTree: '知识库目录',
        filterFavTitle: '过滤：仅看已收藏文档',
        collapseAllTitle: '折叠所有目录',
        refreshTreeTitle: '强制刷新索引',
        sectionRecentReads: '最近浏览过的文章',
        clearRecentReadsTitle: '清空浏览记录',
        emptyRecentReads: '暂无最近阅读记录',
        sectionRecentCreated: '最新生成 / 变更研报',
        refreshRecentCreatedTitle: '刷新最新研报',
        readingRecentDocs: '正在读取最新文章...',
        emptyRecentCreated: '暂无近期新增或变更文档',
        treeNoMatch: '未找到匹配的文档或目录',
        cacheDirOfflineTitle: '离线缓存此目录下全部文档',
        cacheDirOfflineAria: '离线缓存目录',
        shareDirTitle: '分享此专栏/目录',
        shareDirAria: '分享目录',
        unstarDirTitle: '取消目录书签',
        starDirTitle: '设为目录书签',
        starDirAria: '收藏目录'
      },
      article: {
        welcomeCentral: 'DocLens Central',
        welcomeTitle: '现代化知识库与代码投影',
        welcomeDesc: '从左侧目录树选择技术文档、研报或源码文件开启阅读。支持 Mermaid 矢量架构图缩放、离线书架缓存与语音播客朗读。',
        linesCount: '{lines} 行',
        listenDoc: '听文章',
        listenDocShort: '听书',
        listenDocTitle: '听文章（冷峻财经 / 智库解说音色）',
        addListenQueue: '稍后听',
        addListenQueueShort: '稍后听',
        addListenQueueTitle: '加入稍后听，通勤或睡前连续播放',
        mindmap: '思维导图',
        mindmapShort: '导图',
        mindmapTitle: '查看文章思维导图（层级大纲脑图）',
        favorite: '收藏',
        favorited: '已收藏',
        starDocTitle: '收藏此文档',
        unstarDocTitle: '取消收藏',
        copyLink: '复制链接',
        copyLinkShort: '链接',
        copyLinkTitle: '复制直达链接',
        share: '分享',
        shareShort: '分享',
        shareTitle: '生成此文档的只读免密分享链接，可安全分享给他人阅读',
        copyForAi: '给 AI',
        copyForAiShort: '给 AI',
        copyForAiTitle: '复制文档路径与上下文提示词，粘贴到 Paseo 对话即可讨论或改稿',
        prevDoc: '上一篇',
        nextDoc: '下一篇',
        copyCode: '复制',
        copyCodeTitle: '复制代码',
        codeCopied: '已复制',
        expandCode: '展开代码',
        collapseCode: '收起代码',
        expand: '展开',
        collapse: '收起',
        lines: '行',
        copySuccessTip: '已复制！',
        copyLinkSuccess: '已复制链接！',
        copyDirectSuccess: '已复制直达链接!',
        copySafeSuccess: '已复制纯短链!',
        copyPassSuccess: '已复制!',
        passCopiedToast: '🔑 已复制密码 {pass}!'
      },
      toc: {
        pageNav: '本页导航',
        tocLevel1: '1级',
        tocLevel1Title: '仅显示一级大章节 (快速收缩)',
        tocLevel2: '2级',
        tocLevel2Title: '显示一二级章节',
        tocLevelAll: '全部',
        tocLevelAllTitle: '展开全部层级',
        collapseTocTitle: '收起本页导航 (Alt+T)',
        expandTocTitle: '展开本页导航 (Alt+T)'
      },
      mindmap: {
        modalTitle: '架构拓扑图全屏查看',
        mindmapModalTitle: '全景思维导图',
        depthLabel: '展开深度:',
        depth2: '章节 (2层)',
        depth2Title: '展开至二级核心章节',
        depth3: '细节 (3层)',
        depth3Title: '展开至三级内容细节',
        depthAll: '全部展开',
        depthAllTitle: '展开当前视角下的所有子分支',
        depthCollapse: '收拢',
        depthCollapseTitle: '全部折叠只保留当前根节点',
        fitBtn: '适配',
        fitBtnTitle: '居中自适应视野',
        zoomInTitle: '放大 (+)',
        zoomOutTitle: '缩小 (-)',
        zoomResetTitle: '点击复位 100%',
        generating: '正在生成思维导图...',
        emptyTitle: '未检测到文档层级大纲',
        emptyDesc: '当前文档仅包含纯正文段落，未包含层级标题（#、##）或列表大纲。<br>在正文中添加章节标题后即可自动呈现全景思维导图。',
        backToRead: '返回阅读正文',
        focusBtn: '聚焦',
        focusBtnTitle: '下钻深入此分支（幕布聚焦）',
        locateBtn: '正文',
        locateBtnTitle: '在文章正文中定位并高亮此章节',
        backUpBtn: '返回上级',
        backUpTitle: '返回上一层级'
      },
      search: {
        inputPlaceholder: '搜索文档标题、路径或正文内容...',
        tabTitle: '搜标题 / 路径',
        tabContent: '搜正文全文',
        scopeCurrent: '当前知识库',
        scopeAll: '跨全部知识库',
        scopeTitle: '搜索知识库范围',
        emptyText: '输入关键词即可秒级检索',
        emptySub: '支持快速直达文档，或切换「搜正文全文」跨文件透视内容细节',
        hintSelect: '选择',
        hintOpen: '打开',
        hintSwitchMode: '切换模式',
        hintClose: '关闭',
        countFound: '共找到 {count} 条结果',
        noResults: '未找到匹配结果',
        searching: '正在检索知识库...'
      },
      audio: {
        regionLabel: '文档音频朗读',
        prevTitle: '上一篇',
        nextTitle: '下一篇',
        playOrPause: '播放或暂停',
        noTrack: '未加载音频',
        statusReady: '待播放',
        statusPlaying: '播放中',
        statusPaused: '已暂停',
        statusEnded: '已播完',
        statusLoadError: '加载失败',
        statusChecking: '检查中...',
        statusSynthesizing: '🎙️ 正在合成解说音频 (约2~5秒)...',
        statusSynthFailed: '合成失败: ',
        voiceTitle: '切换解说音色',
        speedTitle: '切换播放倍速',
        downloadTitle: '下载音频 MP3',
        closeTitle: '关闭音频播放条',
        progress: '播放进度',
        queueAria: '听文章与播单',
        queueTitle: '听文章',
        queueSub: '立即朗读或按顺序连续播放',
        queueEmpty: '播单为空，打开任意文档后点上方「加入播单」即可添加',
        currentDocLabel: '当前正在阅读',
        playCurrentBtn: '立即朗读',
        pauseCurrentBtn: '暂停朗读',
        addToQueueBtn: '加入播单',
        alreadyInQueueBtn: '已在播单',
        queueListLabel: '待播队列',
        expandPlayerTitle: '点击展开全屏播客播放器',
        sleepTitle: '睡前定时关闭',
        queueOfflineBtn: '离线缓存',
        queueOfflineBtnTitle: '将队列中的文章与语音缓存到本机，断网/地铁也能播',
        queueClearBtnTitle: '清空稍后听队列',
        offlineTag: '已离线',
        listenedAt: '已听 {time}',
        unplayed: '未播放',
        caching: '缓存中...',
        cachedCount: '✓ 已离线 {count} 篇',
        cacheFailed: '缓存失败',
        sleepOffShort: '🌙',
        sleepOffBtn: '🌙 定时关闭',
        sleepAfterTrackShort: '🌙 本篇',
        sleepAfterTrackBtn: '🌙 播完本篇停',
        sleepRemainingBtn: '🌙 {time} 后停',
        sleepStepAfterTrack: '播完本篇自动停止',
        sleepStepMinutes: '{min} 分钟后自动停止',
        sleepStepOff: '已关闭睡前定时',
        sleepTriggered: '🌙 睡前定时已到，已自动暂停播放',
        sleepTrackEnded: '🌙 本篇已播完，睡前定时关闭已生效',
        voiceYunyang: '云扬 · 沉稳解说 (推荐)',
        voiceYunxi: '云希 · 财经叙事',
        voiceYunjian: '云健 · 沉郁旁白',
        voiceXiaoxiao: '晓晓 · 清澈知性',
        defaultTrackTitle: '文档音频',
        statusSynthError: '合成音频失败',
        statusTapPlay: '点击播放以继续',
        queueAddFail: '加入稍后听失败',
        queueAdded: '已加入',
        queueAlreadyIn: '已在队列',
        sharedDocTitle: '分享文章',
        queueClearConfirm: '确定清空全部稍后听内容吗？',
        queueClearFail: '清空稍后听失败，请稍后重试',
        queueClearedToast: '🗑️ 已清空待播队列',
        drawerCloseAria: '关闭听文章面板'
      },
      podcast: {
        openDocBtn: '📖 查看原文',
        listening: '正在收听',
        collapseAria: '收起播放器',
        subtitleRepo: '{repo} · DocLens 播客',
        subtitleDefault: 'DocLens 语音播客',
        progressAria: '播客进度',
        seekBackTitle: '快退 15 秒',
        seekFwdTitle: '快进 30 秒',
        queueBtn: '🎧 队列',
        offlineTrackBtn: '📥 离线本篇',
        offlineNeedHttps: '离线音频缓存需在 HTTPS 登录态下使用',
        cachingAudio: '📥 正在离线缓存当前播客音频...',
        cachedAudioOk: '✅ 当前音频已缓存，断网可无缝播放',
        cachedAudioFail: '音频缓存失败，请稍后重试'
      },
      pwa: {
        updateFound: '发现服务端新版本',
        updateFoundVer: '服务端已更新 ({ver})',
        updateFoundRefresh: '发现新版本，点击立即刷新',
        updateNow: '立即更新',
        updateDismissAria: '稍后提醒',
        versionLabel: '当前版本: {ver}',
        checking: '检查中...',
        updateBadgeNew: '✨ 发现新版本',
        updateBadgeOffline: '当前离线',
        updateBadgeLatest: '✓ 已是最新',
        iosInstallAlert: 'iOS Safari 请点击底部「分享」按钮，选择「添加到主屏幕」即可作为独立 App 安装。',
        swNeedHttps: '离线缓存需在 HTTPS（或 localhost）下启用 Service Worker',
        tabNavAria: '移动端主导航',
        tabDirs: '目录',
        tabRead: '阅读',
        tabSearch: '搜索',
        tabListen: '听书',
        tabOffline: '离线',
        swipePrev: '‹ 上一篇：{title}',
        swipeNext: '下一篇：{title} ›',
        shelfTitle: '离线书架与本机缓存',
        shelfLoading: '正在统计本机离线缓存...',
        shelfCacheCurrent: '📥 离线缓存当前文章',
        shelfRefresh: '🔄 刷新',
        shelfClearAll: '🗑️ 清空缓存',
        shelfTabDocs: '📄 离线文档',
        shelfTabAudios: '🎧 离线音频',
        shelfSwInactive: 'Service Worker 未激活（需通过 HTTPS 或 localhost 访问）',
        shelfHttpsOnly: '离线书架仅在 HTTPS 安全上下文中可用',
        shelfSummary: '已缓存 {docs} 篇文档 · {audios} 段音频',
        shelfEmptyDocs: '暂无离线文档，阅读过的文章会自动缓存，或在目录树点击目录右侧 📥 整专栏缓存',
        shelfEmptyAudios: '暂无离线音频，可在「稍后听」或全屏播客中点击离线缓存',
        shelfRemoveTitle: '移除此离线缓存',
        shelfRemoveAria: '移除',
        shelfClearConfirm: '确认清空本机所有离线文档与音频缓存？不会影响服务端原始文件。',
        shelfClearedToast: '🗑️ 已清空本机离线缓存',
        dirNoMarkdown: '该目录下暂无可缓存的 Markdown 文档',
        dirCachingToast: '📥 正在离线缓存「{name}」共 {count} 篇...',
        dirCachedToast: '✅ 已离线缓存「{name}」{cached} / {total} 篇文档',
        dirCacheFail: '离线缓存失败，请检查网络连接',
        docNeedOpen: '请先打开一篇文档再进行离线缓存',
        docCachingToast: '📥 正在缓存当前文档...',
        docCachedToast: '✅ 当前文档已加入离线书架',
        docCacheFail: '缓存失败，请稍后重试',
        selToolbarAria: '划词快捷操作',
        selCopyQuote: '引用',
        selCopyQuoteTitle: '复制带来源引用',
        selSearch: '站内搜',
        selSearchTitle: '全文搜索选中词',
        selCopyForAi: '给 AI',
        selCopyForAiTitle: '复制含文档路径的提示词，粘贴到 Paseo 对话即可继续讨论或改稿',
        selQuoteSource: '—— 摘自《{title}》 {url}',
        selQuoteCopiedToast: '📋 已复制带来源引用',
        shareTargetTitle: '标题：{val}',
        shareTargetUrl: '链接：{val}',
        shareTargetText: '摘录：\n{val}',
        shareTargetCopiedToast: '📋 已复制分享内容，可直接粘贴到 Paseo 对话',
        aiPromptQuoteHeader: '关于这篇文档的以下片段，请帮我分析或修订：',
        aiPromptDocHeader: '请读取并分析这篇文档：',
        aiPromptRepo: '- 知识库：{val}',
        aiPromptPath: '- 路径：{val}',
        aiPromptUrl: '- 链接：{val}',
        aiCopiedQuoteToast: '✨ 已复制片段上下文，直接粘贴到 Paseo 即可继续讨论',
        aiCopiedDocToast: '✨ 已复制文档上下文，直接粘贴到 Paseo 即可讨论或改稿',
        copyFailToast: '复制失败，请检查浏览器剪贴板权限'
      },
      share: {
        modalHeading: '分享此文档',
        shareFolderHeading: '分享专栏 / 目录',
        createIntroFolder: '生成专栏专属只读短链接后，访客可阅读该目录下所有章节文章并查看专栏目录树，其他仓库与目录安全隔离。',
        columnOverview: '专栏总览',
        columnCatalog: '专栏目录',
        columnBadge: '专栏',
        columnReadOnly: '专栏体系只读保护',
        copyChapterLink: '复制章节链接',
        copyChapterLinkTitle: '复制当前章节分享链接',
        copyShareLinkTitle: '复制当前分享链接',
        docTitle: '文档标题',
        docPath: '路径',
        statusSharing: '分享中',
        viewCounter: '{count} 次浏览',
        cancelShareBtn: '取消分享',
        cancelShareTitle: '取消公开分享，外部链接将立即失效',
        channelLabel: '分享通道',
        channelTipPrefix: '已选：',
        channelCurrent: '📍 当前网络',
        channelCurrentTip: '当前网络 (以当前浏览器地址栏所在的网址为准)',
        channelCurrentTitle: '使用当前网页所在的域名地址',
        mainCopyBtn: '一键复制',
        mainCopyTitle: '一键复制免输直达链接，朋友点击直接进入阅读',
        safeCopyBtn: '安全复制',
        safeCopyTitle: '仅复制安全短链（不含密码），访客必须手动输入密码阅读',
        expire7: '7 天有效',
        expire7Rec: '7 天有效 (推荐)',
        expire1: '1 天有效',
        expire1Tmp: '1 天有效 (临时阅读)',
        expire30: '30 天有效',
        expire0: '永久有效',
        publicNoPass: '公开免密',
        copyPassBtn: '复制密码',
        setPassBtn: '设置密码',
        editPassBtn: '修改密码',
        removePassBtn: '取消密码',
        passInputPlaceholder: '输入4位密码',
        diceTitle: '随机生成4位密码',
        createIntro: '生成免密只读专属链接后，可安全分享给他人阅读，全库其他资料安全隔离。',
        enablePassCheckbox: '启用 4 位密码',
        startShareBtn: '🚀 开启分享并复制链接',
        originLinkBarText: '站内直达链接（内部成员阅读）',
        copyOriginLinkBtn: '复制原链接',
        copyOriginLinkTitle: '复制当前文档的系统内部直达链接',
        hubHeading: '公开分享统一管理中心',
        metricAll: '全部记录',
        metricActive: '🟢 分享中',
        metricDisabled: '⏸️ 已关闭',
        metricExpired: '⏰ 已过期',
        metricTotalViews: '累计访客阅读',
        hubSearchPlaceholder: '按文档标题、短链 ID 或路径过滤...',
        hubRepoAll: '所有知识库空间',
        hubStatusAll: '全部状态',
        hubStatusActive: '仅看生效中',
        hubStatusDisabled: '仅看已关闭',
        hubStatusExpired: '仅看已过期',
        hubRefreshTitle: '刷新分享列表',
        guestTitle: '受密码保护的技术文档',
        guestPromptText: '作者为此文档设置了访问保护，请输入访问密码后开启阅读。',
        guestInputPlaceholder: '请输入提取密码...',
        guestUnlockBtn: '解锁并阅读文档'
      },
      auth: {
        title: '身份权限认证',
        prompt: '请输入系统授权密码。登录后将签发 180 天长效安全凭据，后续直接秒开无需频繁输入。',
        inputPlaceholder: '输入访问密钥...',
        submitBtn: '认证并开启空间'
      },
      alerts: {
        note: '说明',
        tip: '提示',
        important: '重点',
        warning: '注意',
        caution: '警告'
      },
      time: {
        justNow: '刚刚',
        minutesAgo: '{min} 分钟前',
        hoursAgo: '{hours} 小时前',
        daysAgo: '{days} 天前',
        monthsAgo: '{months} 个月前'
      }
    },
    'en-US': {
      common: {
        confirm: 'Confirm',
        cancel: 'Cancel',
        close: 'Close',
        save: 'Save',
        copy: 'Copy',
        copied: 'Copied',
        copiedExclamation: 'Copied!',
        refresh: 'Refresh',
        loading: 'Loading...',
        filter: 'Filter',
        all: 'All',
        search: 'Search',
        clear: 'Clear',
        collapse: 'Collapse',
        expand: 'Expand',
        back: 'Back',
        actions: 'Actions',
        status: 'Status',
        itemsCount: '{count} items',
        noMatch: 'No matching results found',
        readFailed: 'Failed to load: {msg}'
      },
      header: {
        backBtn: 'Go back',
        toggleSidebar: 'Toggle sidebar (Alt+B)',
        sharedBadge: 'Share',
        repoBreadcrumb: 'Knowledge Base',
        offlineBadge: 'Offline',
        offlineBadgeTitle: 'Network offline — reading from local cache',
        searchPlaceholder: 'Search files',
        appearanceTitle: 'Appearance & Typography',
        appearanceHeading: 'Theme & Typography',
        themeLabel: 'Theme',
        themeLight: 'Light',
        themeDark: 'Dark',
        fontLabel: 'Body Font Style',
        fontSystem: 'System Default',
        fontSystemDesc: 'PingFang / Segoe UI',
        fontPuhuiti: 'PuHuiTi',
        fontPuhuitiDesc: 'Crisp & Modern Industrial',
        fontWenkai: 'WenKai',
        fontWenkaiDesc: 'Serene & Bookish',
        fontSerif: 'SongTi Serif',
        fontSerifDesc: 'Formal & Editorial',
        fontSizeLabel: 'Font Size Adjustment',
        fontSizeSmaller: 'Decrease font size',
        fontSizeBigger: 'Increase font size',
        languageLabel: 'Interface Language',
        pwaSectionLabel: 'App & Offline (PWA)',
        pwaInstallBtn: '📲 Install App',
        pwaInstallIosBtn: '📲 Add to Home Screen (iOS)',
        pwaOfflineShelfBtn: '📦 Offline Shelf & Storage',
        pwaCheckUpdateBtn: '🔄 Check Server Updates',
        listenQueueBtn: 'Listen',
        listenQueueBtnTitle: 'Open Listen & Queue panel',
        sharesHubBtn: 'Public Links',
        sharesHubBtnTitle: 'Manage all public share links',
        sharedHomeBtn: 'Main Repo',
        sharedHomeBtnTitle: 'Visit DocLens main repository'
      },
      sidebar: {
        repoIndex: 'Knowledge Base',
        switchRepo: 'Switch repository',
        switchRepoSpace: 'Switch Workspace',
        collapseTree: 'Collapse sidebar (Alt+B)',
        expandTree: 'Expand sidebar (Alt+B)',
        closeSidebar: 'Close sidebar',
        filterPlaceholder: 'Filter current tree...',
        clearSearch: 'Clear search',
        tabTree: 'Tree',
        tabTreeTitle: 'Knowledge base file tree',
        tabFav: 'Favorites',
        tabFavTitle: 'Starred docs & bookmarks',
        tabRecent: 'Recent',
        tabRecentTitle: 'Recently read & reports',
        sectionFavorites: 'Favorites & Bookmarks',
        emptyFavorites: 'No favorites yet. Star documents or bookmark folders to see them here.',
        sectionFileTree: 'Repository Files',
        filterFavTitle: 'Filter: Starred only',
        collapseAllTitle: 'Collapse all folders',
        refreshTreeTitle: 'Force refresh tree index',
        sectionRecentReads: 'Recently Viewed',
        clearRecentReadsTitle: 'Clear viewing history',
        emptyRecentReads: 'No recent viewing history',
        sectionRecentCreated: 'Recently Created / Updated',
        refreshRecentCreatedTitle: 'Refresh recent reports',
        readingRecentDocs: 'Loading latest docs...',
        emptyRecentCreated: 'No recently created or updated docs',
        treeNoMatch: 'No matching files or folders found',
        cacheDirOfflineTitle: 'Cache all documents in this folder offline',
        cacheDirOfflineAria: 'Cache folder offline',
        shareDirTitle: 'Share this column / folder',
        shareDirAria: 'Share folder',
        unstarDirTitle: 'Remove folder bookmark',
        starDirTitle: 'Bookmark folder',
        starDirAria: 'Bookmark folder'
      },
      article: {
        welcomeCentral: 'DocLens Central',
        welcomeTitle: 'Modern Knowledge Base & Code Projection',
        welcomeDesc: 'Select technical documents, reports or source code from the left sidebar to start reading. Features Mermaid vector diagrams, offline shelf caching, and TTS audio narration.',
        linesCount: '{lines} lines',
        listenDoc: 'Listen',
        listenDocShort: 'Audio',
        listenDocTitle: 'Listen to article (TTS narration)',
        addListenQueue: 'Listen Later',
        addListenQueueShort: 'Queue',
        addListenQueueTitle: 'Add to listen queue for sequential playback',
        mindmap: 'Mindmap',
        mindmapShort: 'Map',
        mindmapTitle: 'View article hierarchy mindmap',
        favorite: 'Star',
        favorited: 'Starred',
        starDocTitle: 'Star this document',
        unstarDocTitle: 'Unstar document',
        copyLink: 'Copy Link',
        copyLinkShort: 'Link',
        copyLinkTitle: 'Copy direct link',
        share: 'Share',
        shareShort: 'Share',
        shareTitle: 'Generate read-only share link for others',
        copyForAi: 'Copy for AI',
        copyForAiShort: 'AI',
        copyForAiTitle: 'Copy document path and context prompt to paste into Paseo chat',
        prevDoc: 'Previous',
        nextDoc: 'Next',
        copyCode: 'Copy',
        copyCodeTitle: 'Copy code',
        codeCopied: 'Copied',
        expandCode: 'Expand code',
        collapseCode: 'Collapse code',
        expand: 'Expand',
        collapse: 'Collapse',
        lines: 'lines',
        copySuccessTip: 'Copied!',
        copyLinkSuccess: 'Link copied!',
        copyDirectSuccess: 'Direct link copied!',
        copySafeSuccess: 'Safe link copied!',
        copyPassSuccess: 'Copied!',
        passCopiedToast: '🔑 Passcode {pass} copied!'
      },
      toc: {
        pageNav: 'On this page',
        tocLevel1: 'L1',
        tocLevel1Title: 'Level 1 headings only',
        tocLevel2: 'L2',
        tocLevel2Title: 'Level 1-2 headings',
        tocLevelAll: 'All',
        tocLevelAllTitle: 'All heading levels',
        collapseTocTitle: 'Collapse outline (Alt+T)',
        expandTocTitle: 'Expand outline (Alt+T)'
      },
      mindmap: {
        modalTitle: 'Architecture Diagram View',
        mindmapModalTitle: 'Article Mindmap',
        depthLabel: 'Depth:',
        depth2: 'Sections (2)',
        depth2Title: 'Expand to level-2 sections',
        depth3: 'Details (3)',
        depth3Title: 'Expand to level-3 details',
        depthAll: 'Expand All',
        depthAllTitle: 'Expand all sub-branches',
        depthCollapse: 'Collapse',
        depthCollapseTitle: 'Collapse all except root node',
        fitBtn: 'Fit View',
        fitBtnTitle: 'Fit to center view',
        zoomInTitle: 'Zoom In (+)',
        zoomOutTitle: 'Zoom Out (-)',
        zoomResetTitle: 'Reset to 100%',
        generating: 'Generating mindmap...',
        emptyTitle: 'No Document Outline Detected',
        emptyDesc: 'This document only contains plain paragraphs without headings (#, ##) or list outlines.<br>Add headings to visualize the mindmap.',
        backToRead: 'Back to Reading',
        focusBtn: 'Focus',
        focusBtnTitle: 'Drill down into this branch',
        locateBtn: 'Article',
        locateBtnTitle: 'Locate and highlight section in article',
        backUpBtn: 'Back Up',
        backUpTitle: 'Back to parent level'
      },
      search: {
        inputPlaceholder: 'Search by title, path or full text...',
        tabTitle: 'Title / Path',
        tabContent: 'Full Text',
        scopeCurrent: 'Current Repo',
        scopeAll: 'All Repos',
        scopeTitle: 'Search scope',
        emptyText: 'Type keywords to search instantly',
        emptySub: 'Directly open documents or switch to "Full Text" to inspect file content',
        hintSelect: 'Select',
        hintOpen: 'Open',
        hintSwitchMode: 'Switch Mode',
        hintClose: 'Close',
        countFound: 'Found {count} results',
        noResults: 'No matching results found',
        searching: 'Searching repositories...'
      },
      audio: {
        regionLabel: 'Document Audio Narration',
        prevTitle: 'Previous',
        nextTitle: 'Next',
        playOrPause: 'Play or Pause',
        noTrack: 'No audio loaded',
        statusReady: 'Ready',
        statusPlaying: 'Playing',
        statusPaused: 'Paused',
        statusEnded: 'Finished',
        statusLoadError: 'Load failed',
        statusChecking: 'Checking...',
        statusSynthesizing: '🎙️ Synthesizing audio narration (2~5s)...',
        statusSynthFailed: 'Synthesis failed: ',
        voiceTitle: 'Switch narrator voice',
        speedTitle: 'Playback speed',
        downloadTitle: 'Download MP3',
        closeTitle: 'Close audio bar',
        progress: 'Playback progress',
        queueAria: 'Listen & Audio Queue',
        queueTitle: 'Listen',
        queueSub: 'Play now or queue for continuous listening',
        queueEmpty: 'Queue is empty. Open any article and click "Add to Queue" above.',
        currentDocLabel: 'Current Article',
        playCurrentBtn: 'Listen Now',
        pauseCurrentBtn: 'Pause',
        addToQueueBtn: 'Add to Queue',
        alreadyInQueueBtn: 'In Queue',
        queueListLabel: 'Up Next',
        expandPlayerTitle: 'Click to open full-screen podcast player',
        sleepTitle: 'Sleep timer',
        queueOfflineBtn: 'Cache Offline',
        queueOfflineBtnTitle: 'Cache queued articles and audio for offline playback',
        queueClearBtnTitle: 'Clear listen later queue',
        offlineTag: 'Offline',
        listenedAt: 'Played {time}',
        unplayed: 'Unplayed',
        caching: 'Caching...',
        cachedCount: '✓ Cached {count}',
        cacheFailed: 'Cache failed',
        sleepOffShort: '🌙',
        sleepOffBtn: '🌙 Sleep Timer',
        sleepAfterTrackShort: '🌙 Track',
        sleepAfterTrackBtn: '🌙 End of Track',
        sleepRemainingBtn: '🌙 Stop in {time}',
        sleepStepAfterTrack: 'Stop after current article',
        sleepStepMinutes: 'Stop in {min} min',
        sleepStepOff: 'Sleep timer turned off',
        sleepTriggered: '🌙 Sleep timer reached — playback paused',
        sleepTrackEnded: '🌙 Article finished — sleep timer paused playback',
        voiceYunyang: 'Yunyang · Calm Narrator (Rec)',
        voiceYunxi: 'Yunxi · Financial Storyteller',
        voiceYunjian: 'Yunjian · Deep Voiceover',
        voiceXiaoxiao: 'Xiaoxiao · Clear & Bright',
        defaultTrackTitle: 'Document Audio',
        statusSynthError: 'Audio synthesis failed',
        statusTapPlay: 'Tap Play to continue',
        queueAddFail: 'Failed to add to Listen Later',
        queueAdded: 'Added',
        queueAlreadyIn: 'In Queue',
        sharedDocTitle: 'Shared Article',
        queueClearConfirm: 'Clear all items from your Listen Later queue?',
        queueClearFail: 'Failed to clear Listen Later queue, please try again',
        queueClearedToast: '🗑️ Queue cleared',
        drawerCloseAria: 'Close Listen panel'
      },
      podcast: {
        openDocBtn: '📖 Read Article',
        listening: 'Now Playing',
        collapseAria: 'Collapse player',
        subtitleRepo: '{repo} · DocLens Podcast',
        subtitleDefault: 'DocLens Audio Podcast',
        progressAria: 'Podcast progress',
        seekBackTitle: 'Rewind 15s',
        seekFwdTitle: 'Forward 30s',
        queueBtn: '🎧 Queue',
        offlineTrackBtn: '📥 Save Offline',
        offlineNeedHttps: 'Offline audio caching requires HTTPS while signed in',
        cachingAudio: '📥 Caching current podcast audio...',
        cachedAudioOk: '✅ Audio cached for offline playback',
        cachedAudioFail: 'Failed to cache audio, please try again'
      },
      pwa: {
        updateFound: 'New server version available',
        updateFoundVer: 'Server updated ({ver})',
        updateFoundRefresh: 'New version ready — tap to refresh',
        updateNow: 'Update Now',
        updateDismissAria: 'Dismiss',
        versionLabel: 'Version: {ver}',
        checking: 'Checking...',
        updateBadgeNew: '✨ Update Ready',
        updateBadgeOffline: 'Offline',
        updateBadgeLatest: '✓ Up to Date',
        iosInstallAlert: 'In iOS Safari, tap Share and choose "Add to Home Screen" to install DocLens.',
        swNeedHttps: 'Offline caching requires Service Worker over HTTPS (or localhost)',
        tabNavAria: 'Mobile navigation',
        tabDirs: 'Files',
        tabRead: 'Read',
        tabSearch: 'Search',
        tabListen: 'Listen',
        tabOffline: 'Offline',
        swipePrev: '‹ Prev: {title}',
        swipeNext: 'Next: {title} ›',
        shelfTitle: 'Offline Shelf & Local Storage',
        shelfLoading: 'Calculating offline cache...',
        shelfCacheCurrent: '📥 Cache Current Doc',
        shelfRefresh: '🔄 Refresh',
        shelfClearAll: '🗑️ Clear All',
        shelfTabDocs: '📄 Docs',
        shelfTabAudios: '🎧 Audio',
        shelfSwInactive: 'Service Worker inactive (HTTPS or localhost required)',
        shelfHttpsOnly: 'Offline Shelf is only available over HTTPS',
        shelfSummary: '{docs} docs · {audios} audio tracks cached',
        shelfEmptyDocs: 'No offline docs yet. Opened articles cache automatically, or click 📥 on a folder to cache the whole column.',
        shelfEmptyAudios: 'No offline audio yet. Use Listen Later or the Podcast sheet to save tracks offline.',
        shelfRemoveTitle: 'Remove from offline cache',
        shelfRemoveAria: 'Remove',
        shelfClearConfirm: 'Clear all local offline docs and audio caches? Server files will not be affected.',
        shelfClearedToast: '🗑️ Local offline cache cleared',
        dirNoMarkdown: 'No Markdown documents found in this folder',
        dirCachingToast: '📥 Caching "{name}" ({count} docs)...',
        dirCachedToast: '✅ Cached "{name}": {cached} / {total} docs',
        dirCacheFail: 'Offline caching failed, please check your connection',
        docNeedOpen: 'Open a document first to cache it offline',
        docCachingToast: '📥 Caching current document...',
        docCachedToast: '✅ Added current document to Offline Shelf',
        docCacheFail: 'Cache failed, please try again',
        selToolbarAria: 'Selection quick actions',
        selCopyQuote: 'Quote',
        selCopyQuoteTitle: 'Copy quote with source link',
        selSearch: 'Search',
        selSearchTitle: 'Full-text search selection',
        selCopyForAi: 'Ask AI',
        selCopyForAiTitle: 'Copy structured prompt with file path to paste into Paseo chat',
        selQuoteSource: '— Excerpt from "{title}" {url}',
        selQuoteCopiedToast: '📋 Quote with source copied',
        shareTargetTitle: 'Title: {val}',
        shareTargetUrl: 'URL: {val}',
        shareTargetText: 'Excerpt:\n{val}',
        shareTargetCopiedToast: '📋 Shared content copied — ready to paste into Paseo',
        aiPromptQuoteHeader: 'Please help me analyze or revise this excerpt from the document:',
        aiPromptDocHeader: 'Please read and analyze this document:',
        aiPromptRepo: '- Repository: {val}',
        aiPromptPath: '- Path: {val}',
        aiPromptUrl: '- URL: {val}',
        aiCopiedQuoteToast: '✨ Excerpt context copied — paste into Paseo to continue',
        aiCopiedDocToast: '✨ Document context copied — paste into Paseo to discuss or edit',
        copyFailToast: 'Copy failed — please check clipboard permission'
      },
      share: {
        modalHeading: 'Share This Document',
        shareFolderHeading: 'Share Column / Folder',
        createIntroFolder: 'Generate a read-only short link for this folder so visitors can read all chapters within it, isolated from the rest of the repository.',
        columnOverview: 'Column Overview',
        columnCatalog: 'Column Catalog',
        columnBadge: 'Column',
        columnReadOnly: 'Protected column (read-only)',
        copyChapterLink: 'Copy Chapter Link',
        copyChapterLinkTitle: 'Copy link to current chapter',
        copyShareLinkTitle: 'Copy share link',
        docTitle: 'Document Title',
        docPath: 'Path',
        statusSharing: 'Sharing Active',
        viewCounter: '{count} views',
        cancelShareBtn: 'Cancel Share',
        cancelShareTitle: 'Cancel public share. External links will immediately expire.',
        channelLabel: 'Share Channel',
        channelTipPrefix: 'Selected: ',
        channelCurrent: '📍 Current Network',
        channelCurrentTip: 'Current Network (uses current browser origin)',
        channelCurrentTitle: 'Use current browser domain and port',
        mainCopyBtn: 'Copy Direct Link',
        mainCopyTitle: 'Copy link with password embedded for direct access',
        safeCopyBtn: 'Copy Safe Link',
        safeCopyTitle: 'Copy safe link (without password). Visitors must enter passcode.',
        expire7: '7 Days',
        expire7Rec: '7 Days (Recommended)',
        expire1: '1 Day',
        expire1Tmp: '1 Day (Temporary)',
        expire30: '30 Days',
        expire0: 'Permanent',
        publicNoPass: 'Public (No Password)',
        copyPassBtn: 'Copy Passcode',
        setPassBtn: 'Set Passcode',
        editPassBtn: 'Edit Passcode',
        removePassBtn: 'Remove Passcode',
        passInputPlaceholder: '4-digit code',
        diceTitle: 'Generate random 4-digit passcode',
        createIntro: 'Generate a read-only private link to safely share this document with isolated access.',
        enablePassCheckbox: 'Enable 4-digit passcode',
        startShareBtn: '🚀 Start Sharing & Copy Link',
        originLinkBarText: 'Internal direct link (Internal members)',
        copyOriginLinkBtn: 'Copy Internal Link',
        copyOriginLinkTitle: 'Copy internal direct link of this document',
        hubHeading: 'Public Shares Hub',
        metricAll: 'All Records',
        metricActive: '🟢 Active',
        metricDisabled: '⏸️ Closed',
        metricExpired: '⏰ Expired',
        metricTotalViews: 'Total Views',
        hubSearchPlaceholder: 'Filter by title, share ID or path...',
        hubRepoAll: 'All Repositories',
        hubStatusAll: 'All Status',
        hubStatusActive: 'Active Only',
        hubStatusDisabled: 'Closed Only',
        hubStatusExpired: 'Expired Only',
        hubRefreshTitle: 'Refresh shares list',
        guestTitle: 'Protected Technical Document',
        guestPromptText: 'The author has set password protection for this document. Please enter the passcode to continue.',
        guestInputPlaceholder: 'Enter access passcode...',
        guestUnlockBtn: 'Unlock & Read'
      },
      auth: {
        title: 'Authentication Required',
        prompt: 'Please enter the system password. A 180-day persistent session token will be granted.',
        inputPlaceholder: 'Enter access key...',
        submitBtn: 'Authenticate & Enter'
      },
      alerts: {
        note: 'Note',
        tip: 'Tip',
        important: 'Important',
        warning: 'Warning',
        caution: 'Caution'
      },
      time: {
        justNow: 'Just now',
        minutesAgo: '{min}m ago',
        hoursAgo: '{hours}h ago',
        daysAgo: '{days}d ago',
        monthsAgo: '{months}mo ago'
      }
    }
  };

  function detectLanguage() {
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (stored && (stored === 'zh-CN' || stored === 'en-US')) {
        return stored;
      }
    } catch (_) {}
    const navLang = (navigator.language || navigator.userLanguage || '').toLowerCase();
    if (navLang.startsWith('zh')) {
      return 'zh-CN';
    }
    return 'en-US';
  }

  let currentLang = detectLanguage();

  function getNestedValue(obj, keyPath) {
    if (!obj || !keyPath) return null;
    const parts = keyPath.split('.');
    let cur = obj;
    for (let i = 0; i < parts.length; i++) {
      if (cur == null || typeof cur !== 'object') return null;
      cur = cur[parts[i]];
    }
    return cur;
  }

  function formatString(template, params) {
    if (typeof template !== 'string') return template;
    if (!params || typeof params !== 'object') return template;
    return template.replace(/\{(\w+)\}/g, function(_, k) {
      return params[k] !== undefined ? params[k] : '{' + k + '}';
    });
  }

  const i18n = {
    getLang: function() {
      return currentLang;
    },

    setLang: function(lang) {
      if (lang !== 'zh-CN' && lang !== 'en-US') {
        lang = 'zh-CN';
      }
      currentLang = lang;
      try {
        localStorage.setItem(STORAGE_KEY, lang);
      } catch (_) {}
      document.documentElement.lang = lang;
      i18n.apply(document);
      window.dispatchEvent(new CustomEvent('i18n-changed', { detail: { lang: lang } }));
    },

    t: function(key, params) {
      let val = getNestedValue(TRANSLATIONS[currentLang], key);
      if (val == null) {
        // Fallback to zh-CN
        val = getNestedValue(TRANSLATIONS['zh-CN'], key);
      }
      if (val == null) {
        return key;
      }
      if (typeof val === 'function') {
        return val(params);
      }
      return formatString(val, params);
    },

    apply: function(root) {
      if (!root) root = document;

      // 1. Text content
      const textEls = root.querySelectorAll('[data-i18n]');
      textEls.forEach(function(el) {
        const key = el.getAttribute('data-i18n');
        if (key) {
          el.textContent = i18n.t(key);
        }
      });

      // 2. HTML content
      const htmlEls = root.querySelectorAll('[data-i18n-html]');
      htmlEls.forEach(function(el) {
        const key = el.getAttribute('data-i18n-html');
        if (key) {
          el.innerHTML = i18n.t(key);
        }
      });

      // 3. Placeholder
      const placeholderEls = root.querySelectorAll('[data-i18n-placeholder]');
      placeholderEls.forEach(function(el) {
        const key = el.getAttribute('data-i18n-placeholder');
        if (key) {
          el.placeholder = i18n.t(key);
        }
      });

      // 4. Title
      const titleEls = root.querySelectorAll('[data-i18n-title]');
      titleEls.forEach(function(el) {
        const key = el.getAttribute('data-i18n-title');
        if (key) {
          el.title = i18n.t(key);
        }
      });

      // 5. Aria Label
      const ariaEls = root.querySelectorAll('[data-i18n-aria]');
      ariaEls.forEach(function(el) {
        const key = el.getAttribute('data-i18n-aria');
        if (key) {
          el.setAttribute('aria-label', i18n.t(key));
        }
      });

      // 6. Update language selector active states if any
      const langBtns = root.querySelectorAll('.lang-opt-btn');
      langBtns.forEach(function(btn) {
        const bLang = btn.getAttribute('data-lang');
        if (bLang === currentLang) {
          btn.classList.add('active');
        } else {
          btn.classList.remove('active');
        }
      });
    }
  };

  // Expose globally
  window.i18n = i18n;
  window.t = function(key, params) {
    return i18n.t(key, params);
  };

  // Set initial lang attribute on document
  document.documentElement.lang = currentLang;

  // Auto-apply on DOMContentLoaded
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function() {
      i18n.apply(document);
    });
  } else {
    i18n.apply(document);
  }
})();
