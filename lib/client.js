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
    /**
     * 显示缩放。取 0.75 是为了让单元格恰好是 144 × 156 的整数像素：
     * 非整数尺寸会让逐帧 background-position 落在半像素上，整只宠物会亚像素抖动。
     */
    const SCALE = 0.75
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
     * 按行覆盖帧率：挥手行 6fps（1.6 秒内约挥两轮）；跑动行 12fps 让拖动更跟手。
     */
    const ROW_FPS = {
      [ROW.waving]: 6,
      [ROW['running-right']]: 12,
      [ROW['running-left']]: 12,
    }

    /**
     * 每行的真实帧数（按行号索引）。
     * 实测自 tools/analyze-sheet.py：图集每行尾部有全透明补位格，
     * 若统一按 8 帧播放，每轮循环都会闪出空白帧——必须按真实帧数取模。
     */
    const FRAMES_BY_ROW = [7, 8, 8, 4, 5, 8, 6, 6, 6, 8, 8]

    /**
     * 高帧数动画（上游 remielle-codex-pet 原始 GIF 逐帧转成的 30ms/帧 WebP），
     * 由宿主半托管在 /pet-remielle/anims/ 下。相比 8 帧图集，动作连贯得多。
     */
    const animUrl = (name) => `/pet-remielle/anims/${name}.webp`
    /** 每个动画的原始像素尺寸（已裁掉四周透明边，保留全帧内容）。 */
    const ANIM_SIZE = {
      idle: [252, 274],
      expect: [252, 285],
      'pen-idle': [252, 286],
      'draw-continuous': [291, 275],
      smug: [265, 277],
      'draw-intermittent': [296, 294],
      think: [253, 281],
    }
    /** 高帧动画的显示缩放（相对原始像素）。 */
    const ANIM_SCALE = 0.55
    /**
     * 持续状态 → 高帧动画名。**想换动作只改这张表**。
     *
     * idle     待机：呼吸眨眼（gif 1）
     * thinking 思考：托腮沉思（gif 7）
     * working  干活：连续奋笔疾书（gif 4），直到本轮结束
     * writing  输出：连续奋笔疾书（gif 4）
     * waiting  等待回应：睁大眼睛期待（gif 2）
     * done     一轮完成：抱板得意（gif 5）
     * failed   出错：抓狂涂画（gif 6）
     */
    const ANIM_BY_STATE = {
      idle: 'idle',
      thinking: 'think',
      working: 'draw-continuous',
      writing: 'draw-continuous',
      waiting: 'expect',
      done: 'smug',
      failed: 'draw-intermittent',
    }
    /**
     * 仍用图集行播放的互动动作：挥手（点击 / 悬停）、待机张望，以及拖动时的跑动行。
     * 上游 GIF 没有对应的挥手/跑动素材，这几项保留原图集。
     */
    const SPRITE_ROWS = {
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

    /** 单元格显示尺寸（整数像素）。 */
    const WIDTH = CELL_WIDTH * SCALE
    const HEIGHT = CELL_HEIGHT * SCALE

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
         * @param {string} state - 状态名（ANIM_BY_STATE 的键）。
         */
        setBase: (state) => {
          base = state
          if (oneshot === null) publish()
        },
        /**
         * 播放一次性动作，时长取 ONESHOT_MS。
         * @param {string} state - 状态名（ANIM_BY_STATE 的键）。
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
    /** 小于这个位移（CSS 像素）仍算点击，不算拖动。 */
    const DRAG_THRESHOLD = 4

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

    /** 把坐标夹回可视范围内。 */
    function clampX(x) { return Math.min(Math.max(x, 0), Math.max(window.innerWidth - WIDTH, 0)) }
    function clampY(y) { return Math.min(Math.max(y, 0), Math.max(window.innerHeight - HEIGHT, 0)) }

    /**
     * 生成桌宠组件：持续状态用高帧动画（WebP <img>），互动动作（挥手、张望、
     * 拖动跑动）仍用图集行。默认停在右下角；按住拖动可移动（位置存 localStorage）。
     * @param {object} store - 状态仓库。
     * @returns {Function} React 组件。
     */
    function createPetOverlay(store) {
      return function PetOverlay() {
        const snapshot = React.useSyncExternalStore(store.subscribe, store.getSnapshot)
        /** 拖动方向：null 表示未拖动；否则为 running-left / running-right 图集行名。 */
        const [dragDir, setDragDir] = React.useState(null)
        /** 当前要显示的图集行（拖动中 / 互动动作），null 表示用高帧动画。 */
        const row = dragDir !== null ? ROW[dragDir] : (SPRITE_ROWS[snapshot.state] ?? null)
        /** 当前高帧动画名（仅 row === null 时有效）。 */
        const animName = dragDir === null && row === null ? (ANIM_BY_STATE[snapshot.state] ?? 'idle') : null
        const [column, setColumn] = React.useState(0)
        /** 拖动后的位置 { x, y }（相对 offsetParent 的 CSS 像素）；null 表示用默认右下角。 */
        const [pos, setPos] = React.useState(loadPos)
        /** 进行中的拖动手势。 */
        const drag = React.useRef(null)
        /** 本轮手势是否已构成拖动，用来吞掉拖动结束时的 click。 */
        const draggedRef = React.useRef(false)
        /** 最新位置的镜像，供 pointerup 时落盘。 */
        const posRef = React.useRef(pos)
        posRef.current = pos
        /** 上次拖动方向；纯竖直拖动时沿用，避免动画来回切换。 */
        const lastDirRef = React.useRef('running-right')
        // 定时器读的是最新行号，避免把 interval 绑死在首次渲染的行上。
        const rowRef = React.useRef(row)
        rowRef.current = row

        // 换状态或切换拖动方向时从头播。
        React.useEffect(() => { setColumn(0) }, [snapshot.rev, row])

        // 图集行（互动动作 / 拖动跑动）才需要定时器；高帧动画交给浏览器播放。
        React.useEffect(() => {
          if (row === null) return undefined
          const fps = ROW_FPS[row] ?? FPS
          const timer = setInterval(() => {
            const frames = FRAMES_BY_ROW[rowRef.current] ?? 1
            setColumn((current) => (current + 1) % frames)
          }, 1000 / fps)
          return () => clearInterval(timer)
        }, [row])

        // 窗口缩小时把宠物夹回可视范围。
        React.useEffect(() => {
          const onResize = () => setPos((p) => (p ? { x: clampX(p.x), y: clampY(p.y) } : p))
          window.addEventListener('resize', onResize)
          return () => window.removeEventListener('resize', onResize)
        }, [])

        // 取模是双保险：换行的同一帧里 column 可能还停在旧行的大列号上，
        // 直接用它就会落到新行尾部的空白补位格，闪一下。
        const frame = column % (FRAMES_BY_ROW[row] ?? 1)
        const anim = animName === null ? null : ANIM_SIZE[animName]

        const onPointerDown = (e) => {
          if (e.button !== 0) return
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
          const next = { x: clampX(d.originX + dx), y: clampY(d.originY + dy) }
          setPos(next)
        }

        const onPointerUp = (e) => {
          const d = drag.current
          if (!d || e.pointerId !== d.pointerId) return
          drag.current = null
          setDragDir(null)
          if (d?.moved) savePos(posRef.current)
        }

        const spriteStyle = {
          width: `${WIDTH}px`,
          height: `${HEIGHT}px`,
          backgroundImage: `url("${SPRITESHEET_URL}")`,
          backgroundRepeat: 'no-repeat',
          backgroundSize: `${CELL_WIDTH * COLUMNS * SCALE}px ${CELL_HEIGHT * FRAMES_BY_ROW.length * SCALE}px`,
          backgroundPosition: `${-frame * WIDTH}px ${-row * HEIGHT}px`,
          filter: 'drop-shadow(0 2px 6px rgba(0, 0, 0, 0.25))',
          pointerEvents: 'none',
          userSelect: 'none',
          WebkitUserSelect: 'none',
        }
        const animStyle = anim === null ? null : {
          display: 'block',
          width: `${Math.round(anim[0] * ANIM_SCALE)}px`,
          height: `${Math.round(anim[1] * ANIM_SCALE)}px`,
          filter: 'drop-shadow(0 2px 6px rgba(0, 0, 0, 0.25))',
          pointerEvents: 'none',
          userSelect: 'none',
          WebkitUserSelect: 'none',
        }
        const boxStyle = {
          position: 'absolute',
          ...(pos ? { left: `${pos.x}px`, top: `${pos.y}px` } : { right: '18px', bottom: '14px' }),
          width: animStyle ? animStyle.width : `${WIDTH}px`,
          height: animStyle ? animStyle.height : `${HEIGHT}px`,
          cursor: dragDir !== null ? 'grabbing' : 'pointer',
          pointerEvents: 'auto',
          userSelect: 'none',
          WebkitUserSelect: 'none',
          touchAction: 'none',
        }
        return React.createElement('div', {
          className: 'dsh-pet-remielle',
          title: `小蕾米 · ${STATE_LABEL[snapshot.state] ?? snapshot.state}`,
          onClick: () => {
            // 拖动结束时浏览器仍会派发 click，吞掉它避免误播挥手。
            if (draggedRef.current) { draggedRef.current = false; return }
            store.play('wave')
          },
          onMouseEnter: () => store.play('wave'),
          onPointerDown,
          onPointerMove,
          onPointerUp,
          onPointerCancel: onPointerUp,
          style: boxStyle,
        },
          animStyle
            ? React.createElement('img', {
                key: animName,
                className: 'dsh-pet-remielle-anim',
                src: animUrl(animName),
                alt: '',
                draggable: false,
                style: animStyle,
              })
            : React.createElement('div', { className: 'dsh-pet-remielle-sprite', style: spriteStyle }),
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
