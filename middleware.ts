import { clerkMiddleware, createRouteMatcher } from '@clerk/nextjs/server'
import { NextRequest, NextResponse } from 'next/server'
import { checkStrIsNotionId, getLastPartOfUrl } from '@/lib/utils'
import { idToUuid } from 'notion-utils'
import BLOG from './blog.config'

/**
 * Clerk 身份验证中间件
 */
export const config = {
  matcher: [
    '/((?!.*\\..*|_next|/sign-in|/auth).*)',
    '/',
    '/(api|trpc)(.*)',
    // 只有明确的探测路径、未替换的路由占位符需要额外匹配带点的 URL。
    '/wp-admin/:path*',
    '/wp-content/:path*',
    '/wp-includes/:path*',
    '/wp-json/:path*',
    '/wp-login.php/:path*',
    '/xmlrpc.php/:path*',
    '/((?!_next).*(?:\\[|%5[Bb])\\.\\.\\..*)'
  ]
}

// Next 已去掉配置过的语言前缀；不要把 /article/wp-admin 等合法 slug 一起拦掉。
const wpProbe =
  /^\/(?:wp-(?:admin|json|content|includes)|wp-login\.php|xmlrpc\.php)(?:\/|$)/i
const routePlaceholder =
  /\/\[(?:prefix|slug|page|category|tag|keyword|\.\.\.(?:slug|suffix))\](?:\/|$)/

function rejectProbe(req: NextRequest): NextResponse | null {
  if (req.method !== 'GET' && req.method !== 'HEAD') return null
  const { pathname } = req.nextUrl
  if (!wpProbe.test(pathname)) {
    if (
      /^\/(?:api|trpc|dashboard|admin|user|sign-in|sign-up|auth|_next)(?:\/|$)/i.test(
        pathname
      )
    ) {
      return null
    }
    // 只展开方括号，不解码斜杠、查询参数或任意编码的 slug。
    const path = pathname.replace(/%5b/gi, '[').replace(/%5d/gi, ']')
    if (!routePlaceholder.test(path)) return null
  }
  return new NextResponse(req.method === 'HEAD' ? null : 'Not Found', {
    status: 404,
    headers: {
      'Cache-Control': 'public, max-age=60, s-maxage=3600',
      'Content-Type': 'text/plain; charset=utf-8',
      'X-Robots-Tag': 'noindex'
    }
  })
}

// 限制登录访问的路由
const isTenantRoute = createRouteMatcher([
  '/user/organization-selector(.*)',
  '/user/orgid/(.*)',
  '/dashboard',
  '/dashboard/(.*)'
])

// 限制权限访问的路由
const isTenantAdminRoute = createRouteMatcher([
  '/admin/(.*)/memberships',
  '/admin/(.*)/domain'
])

/**
 * 没有配置权限相关功能的返回
 * @param req
 * @param ev
 * @returns
 */
// eslint-disable-next-line @typescript-eslint/require-await, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unused-vars
const noAuthMiddleware = async (req: NextRequest, ev: any) => {
  const rejected = rejectProbe(req)
  if (rejected) return rejected

  // 如果没有配置 Clerk 相关环境变量，返回一个默认响应或者继续处理请求
  if (BLOG['UUID_REDIRECT']) {
    let redirectJson: Record<string, string> = {}
    try {
      const response = await fetch(`${req.nextUrl.origin}/redirect.json`)
      if (response.ok) {
        redirectJson = (await response.json()) as Record<string, string>
      }
    } catch (err) {
      console.error('Error fetching static file:', err)
    }
    let lastPart = getLastPartOfUrl(req.nextUrl.pathname) as string
    if (checkStrIsNotionId(lastPart)) {
      lastPart = idToUuid(lastPart)
    }
    if (lastPart && redirectJson[lastPart]) {
      const redirectToUrl = req.nextUrl.clone()
      redirectToUrl.pathname = '/' + redirectJson[lastPart]
      console.log(
        `redirect from ${req.nextUrl.pathname} to ${redirectToUrl.pathname}`
      )
      return NextResponse.redirect(redirectToUrl, 308)
    }
  }
  return NextResponse.next()
}
/**
 * 鉴权中间件
 */
const authMiddleware = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
  ? clerkMiddleware((auth, req) => {
      const rejected = rejectProbe(req)
      if (rejected) return rejected

      const { userId } = auth()
      // 处理 /dashboard 路由的登录保护
      if (isTenantRoute(req)) {
        if (!userId) {
          // 用户未登录，重定向到 /sign-in
          const url = new URL('/sign-in', req.url)
          url.searchParams.set('redirectTo', req.url) // 保存重定向目标
          return NextResponse.redirect(url)
        }
      }

      // 处理管理员相关权限保护
      if (isTenantAdminRoute(req)) {
        auth().protect(has => {
          return (
            has({ permission: 'org:sys_memberships:manage' }) ||
            has({ permission: 'org:sys_domains_manage' })
          )
        })
      }

      // 默认继续处理请求
      return NextResponse.next()
    })
  : noAuthMiddleware

export default authMiddleware
