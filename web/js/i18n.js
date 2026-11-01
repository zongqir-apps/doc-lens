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
        toggleSidebar: '切换目录树 (Alt+B)',
        sharedBadge: '分享',
        repoBreadcrumb: '知识库',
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
        aiDraftBtn: 'AI 创作',
        aiDraftBtnTitle: '发起 AI 创作或研报任务',
        taskCenterBtn: '任务控制台',
        taskCenterBtnTitle: '查看后台持续运行的 AI 任务',
        listenQueueBtn: '稍后听',
        listenQueueBtnTitle: '打开稍后听队列',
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
        treeNoMatch: '未找到匹配的文档或目录'
      },
      article: {
        welcomeCentral: 'DocLens Central',
        welcomeTitle: '现代化知识库与代码投影',
        welcomeDesc: '从左侧目录树选择技术文档、研报或源码文件开启阅读。支持 Mermaid 矢量架构图无缝缩放、GitHub 级排版格式与离线后台 AI 创作。',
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
        sectionDiff: '章节增量',
        sectionDiffShort: '增量',
        sectionDiffTitle: '查看文档版本章节增量',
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
        aiCollab: 'AI 协作',
        aiCollabShort: 'AI',
        aiCollabTitle: '针对当前文章派发 AI 任务（补充、修改、解剖或衍生创作）',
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
      diff: {
        selectCommitTitle: '选择历史版本',
        summaryLoading: '正在提取结构性大块增量...',
        footerTip: '💡 提示：点击任意增量卡片即可秒级关闭弹窗并平滑定位至正文该章节'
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
        queueAria: '稍后听队列',
        queueTitle: '稍后听',
        queueSub: '按顺序连续播放',
        queueEmpty: '暂无待播内容，可在文章顶部点击「稍后听」添加'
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
        channelDoc: '🌐 外网通用 (doc.zongqir.com)',
        channelDocTitle: 'Cloudflare全球隧道加速通道，免端口号，最适合微信与外部好友阅读',
        channelFn: '⚡ 直连通道 (fn.zongqir.com)',
        channelFnTitle: 'IPv6 DDNS直连通道，国内直连高速传输',
        channelCurrent: '📍 当前网络',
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
      ai: {
        taskCenterTitle: 'AI 任务控制台',
        tabList: '任务历史',
        tabLog: '执行终端',
        taskListHeader: '任务历史列表',
        refreshTasksTitle: '刷新任务列表',
        noTaskSelected: '未选择任务',
        draftModalTitle: 'AI 任务派发',
        targetRepoLabel: '目标领域 / 知识库',
        selectRepoPlaceholder: '选择目标知识库',
        selectRepoDesc: '点击选择此任务所属的领域知识库',
        selectRepoMenuHeader: '选择目标领域知识库',
        relatedDocLabel: '关联当前文档',
        clearContextBtn: '✕ 解除关联',
        actionTypeLabel: '操作类型',
        actionNew: '📄 新增文档',
        actionAppend: '📝 补充完善',
        actionModify: '✏️ 修改重构',
        actionExplain: '🔍 深度解剖',
        promptLabel: '需求与具体要求',
        promptPlaceholder: '请输入具体要求或问题（例如：结合朝韩历史与粮食账本，深入剖析平壤政权韧性的核心支柱与生存实相...）',
        submitDraftBtn: '确定'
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
        toggleSidebar: 'Toggle sidebar (Alt+B)',
        sharedBadge: 'Share',
        repoBreadcrumb: 'Knowledge Base',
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
        aiDraftBtn: 'AI Draft',
        aiDraftBtnTitle: 'Create AI draft or research task',
        taskCenterBtn: 'Task Console',
        taskCenterBtnTitle: 'View background AI tasks',
        listenQueueBtn: 'Listen Later',
        listenQueueBtnTitle: 'Open listen later queue',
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
        treeNoMatch: 'No matching files or folders found'
      },
      article: {
        welcomeCentral: 'DocLens Central',
        welcomeTitle: 'Modern Knowledge Base & Code Projection',
        welcomeDesc: 'Select technical documents, reports or source code from the left sidebar to start reading. Features seamless Mermaid vector diagram zoom, GitHub-grade formatting and offline background AI tasks.',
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
        sectionDiff: 'Section Diff',
        sectionDiffShort: 'Diff',
        sectionDiffTitle: 'View section incremental diff',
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
        aiCollab: 'AI Assistant',
        aiCollabShort: 'AI',
        aiCollabTitle: 'Dispatch AI task for current article',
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
      diff: {
        selectCommitTitle: 'Select historical revision',
        summaryLoading: 'Extracting structural incremental diff...',
        footerTip: '💡 Tip: Click any diff card to jump to that section in the article'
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
        queueAria: 'Listen later queue',
        queueTitle: 'Listen Later',
        queueSub: 'Continuous playback',
        queueEmpty: 'Queue is empty. Click "Listen Later" on any article to add.'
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
        channelDoc: '🌐 Public Global (doc.zongqir.com)',
        channelDocTitle: 'Cloudflare global tunnel, no port required, best for messaging and external readers',
        channelFn: '⚡ Direct Line (fn.zongqir.com)',
        channelFnTitle: 'IPv6 DDNS direct connection for high-speed transmission',
        channelCurrent: '📍 Current Network',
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
      ai: {
        taskCenterTitle: 'AI Task Console',
        tabList: 'Task History',
        tabLog: 'Console Output',
        taskListHeader: 'Task History',
        refreshTasksTitle: 'Refresh tasks',
        noTaskSelected: 'No task selected',
        draftModalTitle: 'Dispatch AI Task',
        targetRepoLabel: 'Target Domain / Repository',
        selectRepoPlaceholder: 'Select target repository',
        selectRepoDesc: 'Click to select the target repository for this task',
        selectRepoMenuHeader: 'Select Target Repository',
        relatedDocLabel: 'Associated Document',
        clearContextBtn: '✕ Detach',
        actionTypeLabel: 'Action Type',
        actionNew: '📄 New Document',
        actionAppend: '📝 Append / Enrich',
        actionModify: '✏️ Revise / Refactor',
        actionExplain: '🔍 Deep Analysis',
        promptLabel: 'Requirements & Details',
        promptPlaceholder: 'Enter specific requirements or questions...',
        submitDraftBtn: 'Confirm'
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
