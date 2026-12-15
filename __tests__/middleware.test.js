/** @jest-environment node */
import { NextRequest } from 'next/server'
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server'
import middleware, { config } from '@/middleware'
import BLOG from '@/blog.config'

jest.mock('@/blog.config', () => ({ UUID_REDIRECT: false }))
jest.mock('@clerk/nextjs/server', () => ({
  createRouteMatcher: patterns => req =>
    patterns.some(pattern =>
      new RegExp('^' + pattern + '$').test(req.nextUrl.pathname)
    ),
  clerkMiddleware: fn => req => fn(() => ({ userId: null }), req)
}))
jest.mock('notion-utils', () => ({
  idToUuid: id => id.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')
}))

const nextConfig = {
  i18n: { locales: ['zh-CN', 'en'], defaultLocale: 'zh-CN' }
}
const request = (path, method = 'GET') =>
  new NextRequest('https://example.invalid' + path, { method, nextConfig })

describe('early rejection before dynamic article resolution', () => {
  afterEach(() => {
    BLOG.UUID_REDIRECT = false
    global.fetch.mockReset()
  })

  it.each([
    '/wp-login.php',
    '/en/wp-admin/install.php',
    '/wp-content/uploads/image.png',
    '/wp-json/wp/v2',
    '/xmlrpc.php',
    '/article/[...suffix]',
    '/article/%5B...slug%5D',
    '/page/%5Bpage%5D'
  ])('matches %s and returns a 404 for GET and HEAD', async path => {
    BLOG.UUID_REDIRECT = true
    // Next 运行时会先补齐默认语言，测试工具直接接收匹配阶段的路径。
    const url = path.startsWith('/en/') ? path : '/zh-CN' + path
    expect(unstable_doesMiddlewareMatch({ config, nextConfig, url })).toBe(true)
    for (const method of ['GET', 'HEAD']) {
      const response = await middleware(request(path, method))
      expect(response.status).toBe(404)
      expect(response.headers.get('x-robots-tag')).toBe('noindex')
      if (method === 'HEAD') expect(response.body).toBeNull()
    }
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it.each([
    '/',
    '/unknown',
    '/article/wp-admin',
    '/archive',
    '/article/hello.php',
    '/article/%5Bnotes%5D',
    '/api/post/unlock',
    '/api/[slug]',
    '/dashboard/[category]'
  ])('delegates normal GET and HEAD for %s to the application', async path => {
    for (const method of ['GET', 'HEAD']) {
      const response = await middleware(request(path, method))
      expect(response.headers.get('x-middleware-next')).toBe('1')
    }
  })

  it('preserves sign-in redirects when Clerk is configured', async () => {
    const saved = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
    let withAuth
    try {
      process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = 'fixture'
      jest.isolateModules(() => {
        withAuth = require('@/middleware').default
      })
    } finally {
      if (saved === undefined) delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
      else process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = saved
    }
    for (const method of ['GET', 'HEAD']) {
      const req = request('/dashboard/[category]', method)
      const response = await withAuth(req)
      const destination = new URL(response.headers.get('location'))
      expect(response.status).toBe(307)
      expect(destination.pathname).toBe('/sign-in')
      expect(destination.searchParams.get('redirectTo')).toBe(req.url)
      expect((await withAuth(request('/wp-login.php', method))).status).toBe(404)
    }
  })

  it('keeps the same UUID redirect for GET and HEAD', async () => {
    BLOG.UUID_REDIRECT = true
    global.fetch.mockResolvedValue({
      ok: true,
      json: () => ({ '01234567-89ab-cdef-0123-456789abcdef': 'notes' })
    })
    for (const method of ['GET', 'HEAD']) {
      const response = await middleware(
        request('/0123456789abcdef0123456789abcdef?lang=en', method)
      )
      expect(response.status).toBe(308)
      expect(response.headers.get('location')).toBe(
        'https://example.invalid/notes?lang=en'
      )
    }
  })
})
