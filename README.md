# 小蕾米桌宠 · dsh-pet-remielle

把 [remielle-codex-pet](https://github.com/HanaAyane/remielle-codex-pet) 的「小蕾米」动作素材移植成 DeepSeek Harness（DSH）客户端插件：一只浮在 Web GUI 右下角的 Q 版桌宠，会跟随会话状态切换动作，可以拖动，拖动时会按方向播放跑动动画。

## 功能

- **浮层显示**：注册到 `shell.overlay` 槽，默认停在右下角，不挡操作（`pointer-events: auto` 只在宠物自身区域）。
- **跟随会话**：优先跟随主视图会话，没有则跟随运行中的会话，从事件流推断 待机 / 思考 / 干活 / 输出 / 等待回应 / 完成 / 出错 并切换高帧动画；拿不到 sessions 服务时只待机，不影响显示。
- **高帧动画**：持续状态播放上游原始 GIF 逐帧转出的动画 WebP（30ms/帧，每段 32–160 帧）：待机→`idle`（120 帧）、思考→`think`（160 帧）、干活→`draw-intermittent`（32 帧）、输出→`draw-continuous`（64 帧）、等待回应→`expect`（160 帧）、完成→`smug`（60 帧）、出错→`draw-intermittent`。
- **点击 / 悬停挥手**：点击或鼠标移入播放 `waving`，6fps、1.6 秒内约挥两轮。
- **拖动**：按住左键拖动，位移超过 4px 才算拖动（否则仍算点击）；位置夹在窗口内，松手后写入 `localStorage`（键 `dsh-pet-remielle:pos`），刷新保留。想回到默认右下角：在 GUI 控制台执行 `localStorage.removeItem('dsh-pet-remielle:pos')` 后刷新。
- **拖动方向动画**：按指针**增量位移**判断朝向——鼠标此刻往右挪就播 `running-right`（图集第 1 行），往左挪就播 `running-left`（第 2 行），2px 容差吸收手抖；纯竖直移动沿用上次方向，松手恢复原状态。
- **待机小动作**：空闲 20 秒左右偶尔左右张望一次。

## 安装

```sh
dsh plugin --profile desktop add github:xia-shangzhou/dsh-pet-remielle
```

或本地 link 开发：`dsh plugin --profile desktop add link:<本仓库路径>`。

客户端半（`lib/client.js`）是预构建 bundle，改完在桌面端按 `Ctrl+R` 重载即可；改宿主半（`lib/index.js`、`cordis.patch.yml`）需完全退出 DSH 再启动。

## 结构

```
dsh-pet-remielle/
├── assets/
│   ├── pet.json            # 原版宠物清单（Codex v2）
│   ├── spritesheet.webp    # 1536×2288 图集，8 列 × 11 行，每格 192×208（互动动作 / 拖动）
│   └── anims/*.webp        # 高帧动画：idle / expect / pen-idle / draw-continuous / smug / draw-intermittent / think
├── lib/
│   ├── index.js            # 宿主半：把 /pet-remielle/* 静态资源挂到 Web 服务器
│   └── client.js           # 浏览器半：桌宠组件与状态机（预构建，无第三方依赖）
├── cordis.patch.yml        # bundle 补丁：insert pet-remielle
└── package.json
```

## 图集行序（Codex v2）

| 行 | 名称 | 帧数 | 用途 |
| --- | --- | --- | --- |
| 0 | idle | 7 | 待机 |
| 1 | running-right | 8 | 向右移动（拖动向右） |
| 2 | running-left | 8 | 向左移动（拖动向左） |
| 3 | waving | 4 | 挥手（悬停 / 点击） |
| 4 | jumping | 5 | 完成庆祝（smug） |
| 5 | failed | 8 | 出错 |
| 6 | waiting | 6 | 等待批准 |
| 7 | running | 6 | 工作中 / 输出中 |
| 8 | review | 6 | 思考 / 检查中 |
| 9–10 | look-a / look-b | 8 / 8 | 待机张望 |

## 素材来源与版权

素材来自 [HanaAyane/remielle-codex-pet](https://github.com/HanaAyane/remielle-codex-pet)（素材作者：`HanaAyane / 小蕾米`），本仓库仅做 DSH 运行器移植，未修改原图集；`assets/anims/*.webp` 由上游 `gif/*.gif` 原样逐帧转成（仅裁掉四周透明边、统一 30ms/帧、有损压缩），未改动动作内容。原项目为非官方、非商业同人衍生作品，部分角色视觉与动作参考来自米哈游《绝区零》官方活动素材并经 AI 辅助重绘与人工整理；相关权利归原权利人所有，本仓库不主张拥有素材版权，也不构成官方关联。素材仅限非商业同人交流，详见上游 [ASSET-USAGE.md](https://github.com/HanaAyane/remielle-codex-pet/blob/main/ASSET-USAGE.md) 与 [NOTICE.md](https://github.com/HanaAyane/remielle-codex-pet/blob/main/NOTICE.md)。

插件运行器代码（`lib/`、`cordis.patch.yml`）为本仓库原创；素材部分沿用上游的非商业署名使用说明，不附加 MIT 等通用再授权。
