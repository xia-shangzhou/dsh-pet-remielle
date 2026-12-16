/**
 * 小蕾米桌宠 —— 浏览器半（预构建 bundle）。
 *
 * 这是 DSH 客户端模块系统要求的形态：一个经典脚本，唯一的顶层动作是
 * window.__ModuleLoader__.load({ id, factory })，id 必须等于包名。
 * factory 里的代码只在模块被 materialize 时执行一次，返回 cordis 插件对象
 * { name, inject, apply }。
 *
 * 刻意不用 JSX、不引第三方包：只需平台种子 "react"，因此不需要构建工具链，
 * 也就不用处理 bundle purity gate 的 externals 声明。
 *
 * 动作来源：客户端 sessions 服务（可选注入）。桌宠跟随「主视图会话」，
 * 没有主视图会话时跟随任意一个运行中的会话，再从那一路会话的事件流推断
 * 它此刻在做哪一类事（思考 / 跑工具 / 吐正文），据此切换图集行。
 */
window.__ModuleLoader__.load({
  id: 'dsh-pet-remielle',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    const React = require('react')

    /** 单元格尺寸，来自 pet.json / 仓库 README。 */
    const CELL_WIDTH = 192
    const CELL_HEIGHT = 208
    /** 图集网格列数。 */
    const COLUMNS = 8
    /** 每帧停留时长对应的帧率。 */
    const FPS = 8
    /** 宿主半注册的资源路由。 */
    const SPRITESHEET_URL = '/pet-remielle/spritesheet.webp'

    /**
     * Codex v2 图集行序：0 idle、1 running-right、2 running-left、3 waving、
     * 4 jumping（完成庆祝，视觉用 smug）、5 failed、6 waiting、7 running（工作中）、
     * 8 review（检查中）；9–10 行是 16 向视线（每行 8 帧）。
     */
    const ROW = {
      idle: 0,
      'running-right': 1,
      'running-left': 2,
      waving: 3,
      jumping: 4,
      failed: 5,
      waiting: 6,
      running: 7,
      review: 8,
      'look-a': 9,
      'look-b': 10,
    }

    /**
     * 按行覆盖帧率：挥手行 6fps，一轮 4 帧约 0.67 秒；配合 wave 的 1.6 秒
     * 播放时长，宠物会连续挥约两轮手，比 3fps 单轮更醒目，总时长不变。
     */
    const ROW_FPS = { [ROW.waving]: 6 }

    /**
     * 每行的真实帧数（按行号索引）。
     * 实测自 tools/analyze-sheet.py：图集每行尾部有全透明补位格，
     * 若统一按 8 帧播放，每轮循环都会闪出空白帧——必须按真实帧数取模。
     */
    const FRAMES_BY_ROW = [7, 8, 8, 4, 5, 8, 6, 6, 6, 8, 8]

    /**
     * 状态 → 图集行。**想换动作只改这张表**（行号见上面的 ROW）。
     *
     * idle     待机：会话空闲，安静眨眼
     * thinking 思考：模型在推理 / 等模型首字 / 刚跑完一步，闭眼沉思
     * working  干活：工具调用执行中，奋笔疾书
     * writing  输出：助手正文正在流式吐字，奋笔疾书
     * waiting  等待：有未决的批准请求，睁大眼睛等回应
     * done     一轮完成：举板庆祝（一次性）
     * failed   出错：沮丧低头（一次性）
     * wave     点击 / 悬停：挥手（一次性）
     * look-a/b 待机小动作：左右张望（一次性）
     */
    const ROW_BY_STATE = {
      idle: ROW.idle,
      thinking: ROW.review,
      working: ROW.running,
      writing: ROW.running,
      waiting: ROW.waiting,
      done: ROW.jumping,
      failed: ROW.failed,
      wave: ROW.waving,
      'look-a': ROW['look-a'],
      'look-b': ROW['look-b'],
    }

    /** 悬停提示里的状态名，顺便当作查看当前状态的调试手段。 */
    const STATE_LABEL = {
      idle: '待机',
      thinking: '思考中',
      working: '干活中',
      writing: '输出中',
      waiting: '等待回应',
      done: '完成',
      failed: '出错了',
      wave: '打招呼',
      'look-a': '张望',
      'look-b': '张望',
    }

    /** 一次性动作的时长（毫秒），播完回到基准状态。 */
    const ONESHOT_MS = {
      done: 1500,
      failed: 1800,
      // 挥手 6fps × 4 帧 ≈ 0.67 秒一轮，1.6 秒内连续挥约两轮。
      wave: 1600,
      'look-a': 1000,
      'look-b': 1000,
    }

    /**
     * 待机小动作间隔（毫秒）：空闲这么久就左右张望一次，给桌宠一点生气。
     * 设为 0 可以完全关掉。
     */
    const IDLE_FLOURISH_MS = 20_000

    /**
     * 状态仓库：把「持续状态」（由会话活动推导）与「一次性动作」合成一个快照。
     *
     * 快照是 { state, rev } 而不是裸状态名：rev 每次变化都自增，组件据此把帧号
     * 归零，这样连点两次同一个一次性动作也会从头播。
     * @returns {object} 仓库：subscribe / getSnapshot / setBase / play。
     */
    function createPetStore() {
      const listeners = new Set()
      /** 基准状态：会话活动推导出来的持续状态。 */
      let base = 'idle'
      /** 正在播放的一次性动作，null 表示没有。 */
      let oneshot = null
      let timer = null
      let rev = 0
      let snapshot = { state: base, rev }

      /** 通知所有订阅者；遍历副本，允许订阅者在回调里退订。 */
      const notify = () => {
        for (const listener of [...listeners]) listener()
      }

      /** 把当前有效状态写成新快照；状态没变就不打扰组件。 */
      const publish = () => {
        const state = oneshot ?? base
        if (state === snapshot.state) return
        snapshot = { state, rev: (rev += 1) }
        notify()
      }

      return {
        /**
         * 订阅状态变化。
         * @param {() => void} listener - 变化回调。
         * @returns {() => void} 退订函数。
         */
        subscribe: (listener) => {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        /** @returns {{ state: string, rev: number }} 当前快照。 */
        getSnapshot: () => snapshot,
        /**
         * 设置持续状态。一次性动作播放期间只记录，等它播完再切过去。
         * @param {string} state - 状态名（ROW_BY_STATE 的键）。
         */
        setBase: (state) => {
          base = state
          if (oneshot === null) publish()
        },
        /**
         * 播放一次性动作，时长取 ONESHOT_MS。
         * @param {string} state - 状态名（ROW_BY_STATE 的键）。
         */
        play: (state) => {
          if (timer !== null) clearTimeout(timer)
          oneshot = state
          timer = setTimeout(() => {
            timer = null
            oneshot = null
            publish()
          }, ONESHOT_MS[state] ?? 800)
          // 同名动作也要重播，所以这里不走 publish 的「状态没变就跳过」。
          snapshot = { state, rev: (rev += 1) }
          notify()
        },
      }
    }

    /**
     * 跟随会话活动，把桌宠状态写进仓库。
     *
     * 选会话的规则与 UI 一致：优先主视图会话（retainedBy.mainView > 0），
     * 否则任意一个运行中的会话；都没有就待机。
     *
     * 活动只看两类事实：
     *   1. 会话事件流（sessions.binding(id).eventSource）：turn/start、助手流式片段
     *      （assistant/live-chunk）、工具调用、turn/end、批准请求；
     *   2. 会话快照（binding.session）的 running 标志，用来兜住被截断的历史。
     *
     * @param {object} sessions - 客户端 sessions 服务。
     * @param {object} store - 状态仓库。
     * @returns {() => void} 回收函数。
     */
    function trackActivity(sessions, store) {
      /** 当前跟随的会话 id 与其 binding。 */
      let trackedId
      let trackedBinding
      /** 会话级订阅的回收函数。 */
      let stops = []
      /** 轮次是否开着（turn/start 之后、turn/end 之前）。 */
      let turnOpen = false
      /** 开着的轮次里最近一次具体活动：thinking | working | writing。 */
      let phase = 'thinking'
      /** 未决的批准请求数量。 */
      let pending = 0

      /**
       * 一个事件对状态的贡献。
       * @param {{ event?: object }} entry - 事件窗口条目（持久事件或瞬态流片段）。
       * @param {boolean} replay - 为真表示在回放历史：只重建状态，不补播一次性动作。
       */
      const applyEntry = (entry, replay) => {
        const event = entry?.event
        if (event === undefined) return
        switch (event.type) {
          case 'turn/start':
            turnOpen = true
            phase = 'thinking'
            return
          case 'turn/end': {
            turnOpen = false
            if (replay) return
            const kind = event.data?.reason?.kind
            if (kind === 'completed') store.play('done')
            else if (kind === 'error') store.play('failed')
            return
          }
          // 新一轮模型请求 / 新一步开始：回到「思考」。
          case 'step/start':
          case 'request/header':
            phase = 'thinking'
            return
          case 'assistant/live-chunk': {
            const chunk = event.data?.chunk
            if (chunk === undefined) return
            if (chunk.type === 'text-delta') phase = 'writing'
            else if (chunk.type === 'reasoning-delta') phase = 'thinking'
            else if (chunk.type === 'tool-call-delta') phase = 'working'
            else if (chunk.type === 'block-start') {
              if (chunk.blockType === 'text') phase = 'writing'
              else if (chunk.blockType === 'tool-call') phase = 'working'
              else if (chunk.blockType === 'reasoning') phase = 'thinking'
            }
            return
          }
          // 正文或整段尝试定稿：接着还会推理下一步。
          case 'assistant/message':
          case 'assistant/attempt':
            phase = 'thinking'
            return
          case 'tool/call':
            phase = 'working'
            return
          case 'tool/result':
            phase = 'thinking'
            return
          case 'approval/asked':
            pending += 1
            return
          case 'approval/decided':
            pending = Math.max(0, pending - 1)
            return
          default:
            return
        }
      }

      /**
       * 用一整个事件窗口重建状态。首次挂载、历史加载、窗口重建都会走这里。
       * @param {object} window - SessionEventWindow。
       */
      const rebuild = (window) => {
        turnOpen = false
        phase = 'thinking'
        pending = 0
        for (const entry of window?.entries ?? []) applyEntry(entry, true)
      }

      /** 把当前推导结果写进仓库。 */
      const flush = () => {
        if (pending > 0) {
          store.setBase('waiting')
          return
        }
        store.setBase(turnOpen ? phase : 'idle')
      }

      /**
       * 挑一个要跟随的会话。
       * @returns {string | undefined} 会话 id。
       */
      const pick = () => {
        const rows = Object.values(sessions.list.getSnapshot()?.byId ?? {})
        const main = rows.find((row) => (row.retainedBy?.mainView ?? 0) > 0)
        if (main !== undefined) return main.id
        return rows.find((row) => row.running)?.id
      }

      /** 丢掉当前会话的订阅。 */
      const detach = () => {
        for (const stop of stops) stop()
        stops = []
        trackedId = undefined
        trackedBinding = undefined
      }

      /** 重新对准要跟随的会话；目标没变就什么都不做。 */
      const attach = () => {
        const id = pick()
        const binding = id === undefined ? undefined : sessions.binding(id)
        if (id === trackedId && binding === trackedBinding) return
        detach()
        trackedId = id
        trackedBinding = binding
        turnOpen = false
        phase = 'thinking'
        pending = 0
        if (binding === undefined) {
          store.setBase('idle')
          return
        }
        rebuild(binding.eventSource.getSnapshot())
        stops = [
          binding.eventSource.subscribe(() => {
            const window = binding.eventSource.getSnapshot()
            const change = window?.change
            if (change?.kind === 'replace') rebuild(window)
            else if (change?.kind === 'append') for (const entry of change.entries) applyEntry(entry, false)
            flush()
          }),
          binding.session.subscribe(() => {
            // 事件窗口可能被截断（hasMore），用 running 标志兜住漏掉的 turn/start、turn/end。
            if (binding.session.getSnapshot()?.running === false) turnOpen = false
            else if (!turnOpen) {
              turnOpen = true
              phase = 'thinking'
            }
            flush()
          }),
        ]
        flush()
      }

      // 跟随重建挂在 sessions.list 的订阅回调上，异常不能冒泡给同一轮通知里的其它订阅者。
      const safeAttach = guard(attach)
      const stopList = sessions.list.subscribe(safeAttach)
      safeAttach()

      return () => {
        stopList()
        detach()
      }
    }

    /**
     * 把跟随重建包在容错里：它挂在 sessions.list 的订阅回调上，
     * 抛出去会连累同一轮通知里的其它订阅者（UI 自己也在听这个源）。
     * @param {Function} fn - 要保护的动作。
     * @returns {Function} 吞掉异常的动作。
     */
    function guard(fn) {
      return (...args) => {
        try {
          return fn(...args)
        } catch (error) {
          console.warn('[pet-remielle] 会话接口不兼容，桌宠退回待机：', error)
          return undefined
        }
      }
    }

    /** 拖动后位置的持久化键。 */
    const POS_KEY = 'dsh-pet-remielle:pos'
    /** 外观 / 行为设置的持久化键。 */
    const SETTINGS_KEY = 'dsh-pet-remielle:settings'
    /** 小于这个位移（CSS 像素）仍算点击，不算拖动。 */
    const DRAG_THRESHOLD = 4

    /** 可选尺寸：缩放系数 × 单元格尺寸。 */
    const SIZE_OPTIONS = [
      { label: '小', scale: 0.75 },
      { label: '中', scale: 1 },
      { label: '大', scale: 1.25 },
    ]
    /** 可选不透明度。 */
    const OPACITY_OPTIONS = [
      { label: '100%', value: 1 },
      { label: '80%', value: 0.8 },
      { label: '60%', value: 0.6 },
    ]
    /** 设置默认值。 */
    const DEFAULT_SETTINGS = { scale: 0.75, opacity: 1, mirror: false, locked: false, paused: false }

    function loadPos() {
      try {
        const raw = localStorage.getItem(POS_KEY)
        if (!raw) return null
        const p = JSON.parse(raw)
        return Number.isFinite(p?.x) && Number.isFinite(p?.y) ? p : null
      } catch {
        return null
      }
    }

    function savePos(pos) {
      try { localStorage.setItem(POS_KEY, JSON.stringify(pos)) } catch { /* 隐私模式等场景忽略 */ }
    }

    function loadSettings() {
      try {
        const raw = localStorage.getItem(SETTINGS_KEY)
        if (!raw) return { ...DEFAULT_SETTINGS }
        const s = JSON.parse(raw)
        return {
          scale: SIZE_OPTIONS.some((o) => o.scale === s?.scale) ? s.scale : DEFAULT_SETTINGS.scale,
          opacity: OPACITY_OPTIONS.some((o) => o.value === s?.opacity) ? s.opacity : DEFAULT_SETTINGS.opacity,
          mirror: s?.mirror === true,
          locked: s?.locked === true,
          paused: s?.paused === true,
        }
      } catch {
        return { ...DEFAULT_SETTINGS }
      }
    }

    function saveSettings(settings) {
      try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)) } catch { /* 忽略 */ }
    }

    /** 把坐标夹回可视范围内。 */
    function clampX(x, w) { return Math.min(Math.max(x, 0), Math.max(window.innerWidth - w, 0)) }
    function clampY(y, h) { return Math.min(Math.max(y, 0), Math.max(window.innerHeight - h, 0)) }

    /**
     * 生成桌宠组件：一只按帧播放的精灵，行由仓库状态决定。
     * 默认停在右下角；按住拖动可移动到任意位置（位置存 localStorage）。
     * @param {object} store - 状态仓库。
     * @returns {Function} React 组件。
     */
    function createPetOverlay(store) {
      return function PetOverlay() {
        const snapshot = React.useSyncExternalStore(store.subscribe, store.getSnapshot)
        /** 拖动方向：null 表示未拖动；否则为 running-left / running-right 图集行名。 */
        const [dragDir, setDragDir] = React.useState(null)
        const row = dragDir === null ? (ROW_BY_STATE[snapshot.state] ?? ROW.idle) : ROW[dragDir]
        const [column, setColumn] = React.useState(0)
        /** 拖动后的位置 { x, y }（相对 offsetParent 的 CSS 像素）；null 表示用默认右下角。 */
        const [pos, setPos] = React.useState(loadPos)
        /** 外观 / 行为设置：大小、透明度、镜像、锁定、暂停。 */
        const [settings, setSettings] = React.useState(loadSettings)
        /** 右键菜单是否展开。 */
        const [menuOpen, setMenuOpen] = React.useState(false)
        const menuRef = React.useRef(null)
        /** 进行中的拖动手势。 */
        const drag = React.useRef(null)
        /** 本轮手势是否已构成拖动，用来吞掉拖动结束时的 click。 */
        const draggedRef = React.useRef(false)
        /** 最新位置的镜像，供 pointerup 时落盘。 */
        const posRef = React.useRef(pos)
        posRef.current = pos
        /** 最新设置的镜像，供 pointerdown 读取（避免闭包拿到旧值）。 */
        const settingsRef = React.useRef(settings)
        settingsRef.current = settings
        /** 上次拖动方向；纯竖直拖动时沿用，避免动画来回切换。 */
        const lastDirRef = React.useRef('running-right')
        // 定时器读的是最新行号，避免把 interval 绑死在首次渲染的行上。
        const rowRef = React.useRef(row)
        rowRef.current = row

        /** 当前显示尺寸（随「大小」设置缩放）。 */
        const petW = CELL_WIDTH * settings.scale
        const petH = CELL_HEIGHT * settings.scale

        /** 合并更新设置并持久化。 */
        const updateSettings = (patch) => {
          setSettings((prev) => {
            const next = { ...prev, ...patch }
            saveSettings(next)
            return next
          })
        }

        // 换状态或切换拖动方向时从头播。
        React.useEffect(() => { setColumn(0) }, [snapshot.rev, row])

        // 换行或暂停/恢复时重建 interval；暂停时冻结在当前帧。
        React.useEffect(() => {
          if (settings.paused) return undefined
          const fps = ROW_FPS[row] ?? FPS
          const timer = setInterval(() => {
            const frames = FRAMES_BY_ROW[rowRef.current] ?? 1
            setColumn((current) => (current + 1) % frames)
          }, 1000 / fps)
          return () => clearInterval(timer)
        }, [row, settings.paused])

        // 窗口缩小时把宠物夹回可视范围。
        React.useEffect(() => {
          const onResize = () => setPos((p) => (p ? { x: clampX(p.x, petW), y: clampY(p.y, petH) } : p))
          window.addEventListener('resize', onResize)
          return () => window.removeEventListener('resize', onResize)
        }, [petW, petH])

        // 大小变化后把已保存的位置夹回可视范围。
        React.useEffect(() => {
          setPos((p) => (p ? { x: clampX(p.x, petW), y: clampY(p.y, petH) } : p))
        }, [petW, petH])

        // 点击菜单外部或按 Esc 关闭菜单。
        React.useEffect(() => {
          if (!menuOpen) return undefined
          const onDocDown = (e) => {
            if (menuRef.current && !menuRef.current.contains(e.target)) setMenuOpen(false)
          }
          const onKey = (e) => { if (e.key === 'Escape') setMenuOpen(false) }
          document.addEventListener('pointerdown', onDocDown, true)
          document.addEventListener('keydown', onKey)
          return () => {
            document.removeEventListener('pointerdown', onDocDown, true)
            document.removeEventListener('keydown', onKey)
          }
        }, [menuOpen])

        // 取模是双保险：换行的同一帧里 column 可能还停在旧行的大列号上，
        // 直接用它就会落到新行尾部的空白补位格，闪一下。
        const frame = column % (FRAMES_BY_ROW[row] ?? 1)

        const onPointerDown = (e) => {
          if (e.button !== 0) return
          if (settingsRef.current.locked) return
          const el = e.currentTarget
          const parent = el.offsetParent ?? document.body
          const rect = el.getBoundingClientRect()
          const prect = parent.getBoundingClientRect()
          drag.current = {
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            originX: rect.left - prect.left,
            originY: rect.top - prect.top,
            moved: false,
            dir: lastDirRef.current,
            // 上一次指针位置：方向看「这一次往哪挪」，而不是相对按下点的累计位移。
            lastX: e.clientX,
            lastY: e.clientY,
            turnX: 0,
          }
          draggedRef.current = false
          try { el.setPointerCapture(e.pointerId) } catch { /* 捕获失败也不影响拖动 */ }
        }

        const onPointerMove = (e) => {
          const d = drag.current
          if (!d || e.pointerId !== d.pointerId) return
          const dx = e.clientX - d.startX
          const dy = e.clientY - d.startY
          if (!d.moved && Math.abs(dx) + Math.abs(dy) < DRAG_THRESHOLD) return
          const stepX = e.clientX - d.lastX
          d.lastX = e.clientX
          d.lastY = e.clientY
          d.moved = true
          draggedRef.current = true
          // 用增量位移判断朝向：鼠标此刻往右挪就朝右，往左挪就朝左。
          // 2px 容差用来吸收手抖/高 DPI 下的 ±1px 噪声，避免动画来回闪。
          d.turnX += stepX
          if (Math.abs(d.turnX) >= 2) {
            d.dir = d.turnX > 0 ? 'running-right' : 'running-left'
            d.turnX = 0
            lastDirRef.current = d.dir
          }
          setDragDir(d.dir)
          const next = { x: clampX(d.originX + dx, petW), y: clampY(d.originY + dy, petH) }
          setPos(next)
        }

        const onPointerUp = (e) => {
          const d = drag.current
          if (!d || e.pointerId !== d.pointerId) return
          drag.current = null
          setDragDir(null)
          if (d?.moved) savePos(posRef.current)
        }

        const onContextMenu = (e) => {
          e.preventDefault()
          e.stopPropagation()
          setMenuOpen((open) => !open)
        }

        /** 菜单里的一行：左侧标签 + 右侧按钮组。 */
        const menuRow = (label, buttons) => React.createElement('div', {
          key: label,
          style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', padding: '4px 6px' },
        },
          React.createElement('span', { style: { opacity: 0.75, whiteSpace: 'nowrap' } }, label),
          React.createElement('div', { style: { display: 'flex', gap: '4px' } }, buttons),
        )

        /** 菜单里的小按钮。 */
        const menuBtn = (text, active, onClick) => React.createElement('button', {
          key: text,
          type: 'button',
          onClick,
          style: {
            padding: '2px 8px',
            borderRadius: '6px',
            border: `1px solid ${active ? 'rgba(255,255,255,0.4)' : 'transparent'}`,
            background: active ? 'rgba(255,255,255,0.18)' : 'rgba(255,255,255,0.06)',
            color: '#f2f3f5',
            fontSize: '12px',
            fontFamily: 'inherit',
            cursor: 'pointer',
            whiteSpace: 'nowrap',
          },
        }, text)

        /** 右键菜单：大小 / 透明度 / 镜像 / 锁定位置 / 暂停动画 / 重置位置。 */
        const menu = menuOpen ? React.createElement('div', {
          ref: menuRef,
          className: 'dsh-pet-remielle-menu',
          onPointerDown: (e) => e.stopPropagation(),
          onClick: (e) => e.stopPropagation(),
          style: {
            position: 'absolute',
            bottom: '100%',
            right: 0,
            marginBottom: '8px',
            minWidth: '170px',
            padding: '6px',
            borderRadius: '10px',
            background: 'rgba(28, 31, 36, 0.96)',
            color: '#f2f3f5',
            fontSize: '12px',
            lineHeight: 1.4,
            boxShadow: '0 8px 24px rgba(0, 0, 0, 0.35)',
            border: '1px solid rgba(255, 255, 255, 0.08)',
            cursor: 'default',
            pointerEvents: 'auto',
            zIndex: 10,
          },
        },
          menuRow('大小', SIZE_OPTIONS.map((o) => menuBtn(o.label, settings.scale === o.scale, () => updateSettings({ scale: o.scale })))),
          menuRow('透明度', OPACITY_OPTIONS.map((o) => menuBtn(o.label, settings.opacity === o.value, () => updateSettings({ opacity: o.value })))),
          menuRow('左右镜像', [menuBtn('开', settings.mirror, () => updateSettings({ mirror: true })), menuBtn('关', !settings.mirror, () => updateSettings({ mirror: false }))]),
          menuRow('锁定位置', [menuBtn('开', settings.locked, () => updateSettings({ locked: true })), menuBtn('关', !settings.locked, () => updateSettings({ locked: false }))]),
          menuRow('暂停动画', [menuBtn('开', settings.paused, () => updateSettings({ paused: true })), menuBtn('关', !settings.paused, () => updateSettings({ paused: false }))]),
          React.createElement('div', { style: { padding: '4px 6px 2px' } },
            menuBtn('重置位置', false, () => {
              try { localStorage.removeItem(POS_KEY) } catch { /* 忽略 */ }
              setPos(null)
              setMenuOpen(false)
            }),
          ),
        ) : null

        return React.createElement('div', {
          className: 'dsh-pet-remielle',
          title: `小蕾米 · ${STATE_LABEL[snapshot.state] ?? snapshot.state}`,
          onClick: () => {
            // 拖动结束时浏览器仍会派发 click，吞掉它避免误播挥手。
            if (draggedRef.current) { draggedRef.current = false; return }
            if (menuOpen) { setMenuOpen(false); return }
            store.play('wave')
          },
          onMouseEnter: () => { if (!menuOpen) store.play('wave') },
          onPointerDown,
          onPointerMove,
          onPointerUp,
          onPointerCancel: onPointerUp,
          onContextMenu,
          style: {
            position: 'absolute',
            ...(pos ? { left: `${pos.x}px`, top: `${pos.y}px` } : { right: '18px', bottom: '14px' }),
            width: `${petW}px`,
            height: `${petH}px`,
            cursor: settings.locked ? 'default' : dragDir !== null ? 'grabbing' : 'pointer',
            pointerEvents: 'auto',
            userSelect: 'none',
            WebkitUserSelect: 'none',
            touchAction: 'none',
          },
        },
          React.createElement('div', {
            className: 'dsh-pet-remielle-sprite',
            style: {
              width: '100%',
              height: '100%',
              backgroundImage: `url("${SPRITESHEET_URL}")`,
              backgroundRepeat: 'no-repeat',
              backgroundSize: `${CELL_WIDTH * COLUMNS * settings.scale}px ${CELL_HEIGHT * FRAMES_BY_ROW.length * settings.scale}px`,
              backgroundPosition: `${-frame * petW}px ${-row * petH}px`,
              opacity: settings.opacity,
              transform: settings.mirror ? 'scaleX(-1)' : undefined,
              filter: 'drop-shadow(0 2px 6px rgba(0, 0, 0, 0.25))',
              pointerEvents: 'none',
              userSelect: 'none',
              WebkitUserSelect: 'none',
            },
          }),
          menu,
        )
      }
    }

    /**
     * 注册到应用浮层槽。
     * shell.overlay 由 dsh-client-ui-layout 声明，kind 为 list，因此注册必须给 id。
     * @param {import('@deepseek-ai/cordis').Context} ctx - 客户端插件上下文。
     */
    function apply(ctx) {
      ctx.slots.inject('shell.overlay', () => {
        const store = createPetStore()
        // sessions 是可选依赖：拿不到就只待机，桌宠照样显示。
        // ctx.inject 回调的返回值不保证会被当成 disposer，所以用句柄显式收回。
        const activity = { dispose: () => {} }
        const offSessions = ctx.inject(['sessions'], (scope) => {
          activity.dispose()
          try {
            activity.dispose = trackActivity(scope.sessions, store)
          } catch (error) {
            // DSH 升级换掉了会话接口的形状时，只把桌宠退回待机，
            // 绝不让异常冒泡出去——那会连浮层槽的注册一起失掉，宠物直接消失。
            console.warn('[pet-remielle] 跟随会话活动失败，桌宠退回待机：', error)
            activity.dispose = () => {}
          }
          return () => activity.dispose()
        })
        // 待机小动作：空闲时偶尔左右张望。
        const flourish = IDLE_FLOURISH_MS > 0 ? setInterval(() => {
          if (store.getSnapshot().state !== 'idle') return
          store.play(Math.random() < 0.5 ? 'look-a' : 'look-b')
        }, IDLE_FLOURISH_MS) : null
        const unregister = ctx.slots.register({
          name: 'shell.overlay',
          id: 'pet-remielle',
          order: 100,
        }, createPetOverlay(store))
        return () => {
          if (flourish !== null) clearInterval(flourish)
          activity.dispose()
          if (typeof offSessions === 'function') offSessions()
          if (typeof unregister === 'function') unregister()
        }
      })
    }

    exports.name = 'pet-remielle'
    exports.inject = ['slots']
    exports.apply = apply
    return module.exports
  },
})
