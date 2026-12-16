/**
 * 小蕾米桌宠 —— 宿主半。
 *
 * 浏览器半（lib/client.js）需要那张 1536×2288 的精灵图；DSH 的客户端插件 bundle
 * 只能下发 JS，所以静态资源由这一半注册成 Web 服务器的路由来托管。
 *
 * 只需要一个服务：webServer（@deepseek-ai/dsh-host-webserver 提供的 HTTP 路由服务）。
 * 项目导出 name / inject / apply 是 cordis 插件约定；本文件不 import 任何 @deepseek-ai 包，
 * 因此不依赖宿主运行时版本。
 */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

/** cordis 插件名。 */
export const name = 'pet-remielle'

/** 依赖 Web 服务器服务；TUI 等没有 webServer 的 surface 上本插件保持未激活。 */
export const inject = ['webServer']

/** 资源目录：<包根>/assets。 */
const ASSET_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets')

/** 对外路由前缀，浏览器半按同样路径取图。 */
const ROUTE_PREFIX = '/pet-remielle'

/**
 * 白名单：只有出现在这里的文件名可以取。
 * 这既限定了内容类型，也顺带挡掉了任何路径穿越（request 路径不参与拼接）。
 */
const ASSETS = {
  'spritesheet.webp': 'image/webp',
  'pet.json': 'application/json; charset=utf-8',
}
/**
 * 高帧动画：上游原始 GIF 逐帧转出的动画 WebP，位于 <包根>/assets/anims/。
 * 同样走白名单，只有列在这里的文件名可以取。
 */
const ANIMS = {
  'idle.webp': 'image/webp',
  'expect.webp': 'image/webp',
  'pen-idle.webp': 'image/webp',
  'draw-continuous.webp': 'image/webp',
  'smug.webp': 'image/webp',
  'draw-intermittent.webp': 'image/webp',
  'think.webp': 'image/webp',
}

/**
 * 注册静态资源路由。
 * @param {import('@deepseek-ai/cordis').Context} ctx - 插件上下文。
 */
export function apply(ctx) {
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: ROUTE_PREFIX,
    handler: (req, res) => serve(req, res),
  }), 'pet-remielle: spritesheet route')
}

/**
 * 响应一次资源请求。
 * @param {import('node:http').IncomingMessage} req - 请求。
 * @param {import('node:http').ServerResponse} res - 响应。
 */
async function serve(req, res) {
  const pathname = new URL(req.url ?? '/', 'http://localhost').pathname
  const relative = pathname.slice(ROUTE_PREFIX.length).replace(/^\/+/, '')
  let contentType
  let file
  if (relative.startsWith('anims/')) {
    const animName = relative.slice('anims/'.length)
    contentType = ANIMS[animName]
    // 白名单键已限定文件名，但仍取表里的值而不是直接用请求路径。
    file = join(ASSET_ROOT, 'anims', animName in ANIMS ? animName : '')
  } else {
    contentType = ASSETS[relative]
    file = join(ASSET_ROOT, relative)
  }
  if (contentType === undefined) {
    res.statusCode = 404
    res.setHeader('content-type', 'text/plain; charset=utf-8')
    res.end('pet-remielle: no such asset')
    return
  }
  try {
    const body = await readFile(file)
    res.statusCode = 200
    res.setHeader('content-type', contentType)
    res.setHeader('content-length', String(body.byteLength))
    // 精灵图很大且随包发布，交给浏览器缓存；换图后改包版本即可失效。
    res.setHeader('cache-control', 'public, max-age=86400')
    res.end(body)
  } catch (error) {
    res.statusCode = 500
    res.setHeader('content-type', 'text/plain; charset=utf-8')
    res.end(`pet-remielle: ${error instanceof Error ? error.message : String(error)}`)
  }
}
