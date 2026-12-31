import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import AxeBuilder from '@axe-core/playwright'
import { execFileSync } from 'node:child_process'

test.setTimeout(65000)
async function account(page, fullName = 'Aarav Mehta') {
  const username = 'study' + randomUUID().slice(0, 8)
  const { csrf } = await (await page.request.get('/api/auth/session')).json()
  const headers = { 'X-CSRF-Token': csrf, 'X-Turnstile-Token': 'offline.register' }
  const registration = await page.request.post('/api/auth/register', {
    headers,
    data: { username, fullName, email: username + '@example.test', password: 'a local test password' },
  })
  expect(registration.status()).toBe(202)
  const { preview } = await registration.json()
  const response = await page.request.post('/api/auth/verify', {
    headers,
    data: { token: preview.split('#')[1] },
  })
  expect(response.ok()).toBeTruthy()
  return { username, ...(await response.json()) }
}
const button = (page, name) => page.getByRole('button', { name, exact: true })
const click = (page, name) => button(page, name).click()
const input = (page, name) => page.getByLabel(name, { exact: true })
const capture = (page, name, fullPage = true) =>
  page.screenshot({ path: 'test-results/' + name + '.png', animations: 'disabled', fullPage })

const password = 'a local test password'
async function admin(page) {
  const operator = await account(page, 'Test Operator')
  // Grant access using the operator command, in the isolated test database.
  execFileSync(process.execPath, ['server/scripts/platform-role.js', 'grant', operator.user.id], {
    env: { ...process.env, NODE_ENV: 'test' },
  })
  const { csrf } = await (await page.request.get('/api/auth/session')).json()
  const r = await page.request.post('/api/auth/login', {
    headers: { 'X-CSRF-Token': csrf, 'X-Turnstile-Token': 'offline.login' },
    data: { email: operator.user.email, password },
  })
  expect((await r.json()).user.platformAdmin).toBe(true)
}
async function audit(page, name) {
  const scan = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect
    .soft(
      scan.violations.map((v) => [v.id, v.nodes.slice(0, 3).map((n) => [n.target, n.failureSummary])]),
      name
    )
    .toEqual([])
}
test('administrator review, moderation, restore and audit are separate from workspace membership', async ({
  page,
  browser,
  baseURL,
}) => {
  const guest = await browser.newPage({ baseURL })
  const reporter = await browser.newPage({ baseURL })
  try {
    const u = await account(guest),
      a = await account(reporter)
    await admin(page)
    const send = async (client, user, path, data, method = 'POST') =>
      client.request.fetch('/api/' + path, { method, data, headers: { 'X-CSRF-Token': user.csrf } })
    const invite = await send(reporter, a, 'workspaces', { name: 'Pilot', kind: 'team' })
    const team = (await invite.json()).space
    const created = await reporter.request.post('/api/space/invitations', {
      headers: { 'X-CSRF-Token': a.csrf, 'X-Workspace-Id': team.id },
      data: { username: u.username, role: 'member' },
    })
    expect(created.ok()).toBeTruthy()
    const { invitations } = await (await guest.request.get('/api/workspaces')).json()
    await send(guest, u, 'invitations/' + invitations[0].id, { accept: true })
    await guest.goto('/admin')
    await expect(guest.locator('h1')).toContainText('Aarav')
    await expect(guest.getByRole('link', { name: 'Administration' })).toHaveCount(0)
    await send(reporter, a, 'reports', {
      category: 'spam',
      subject: u.user.id,
      details: 'Test report ' + u.username,
    })
    await page.goto('/admin')
    await expect(page.getByText('Service status')).toBeVisible()
    await capture(page, 'admin')
    await audit(page, 'admin')
    for (const width of [320, 390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 860 })
      expect(
        await page.locator('.ops').evaluate((el) => el.scrollWidth - el.clientWidth)
      ).toBeLessThanOrEqual(1)
      if (width === 390) await capture(page, 'admin-mobile', false)
    }
    await page.setViewportSize({ width: 390, height: 844 })
    await click(page, 'Reports')
    await page.locator('.ops-line').filter({ hasText: u.username }).getByText('Review').click()
    await expect(page.getByRole('dialog')).toContainText('Test report ' + u.username)
    await audit(page, 'mobile report review')
    await click(page, 'Suspend')
    await input(page, 'Your current password').fill(password)
    await click(page, 'Suspend account')
    await expect(guest.getByRole('button', { name: 'Sign in' })).toBeVisible()
    await page.setViewportSize({ width: 1440, height: 960 })
    await click(page, 'Accounts')
    await input(page, 'Find an account').fill(u.username)
    const accountRow = page.locator('.ops-line').filter({ hasText: u.username })
    await accountRow.getByText('Restore', { exact: true }).click()
    await input(page, 'Your current password').fill(password)
    await click(page, 'Restore account')
    await expect(accountRow).toContainText('Active')
    await click(page, 'Reports')
    await page.locator('.ops-line').filter({ hasText: u.username }).getByText('Review').click()
    await click(page, 'Resolve report')
    await click(page, 'Audit log')
    await expect(page.getByText('Resolved report · @' + u.username)).toBeVisible()
  } finally {
    await guest.close()
    await reporter.close()
  }
})

test('keyboard navigation, retry and axe WCAG A/AA checks on representative screens', async ({
  page,
}) => {
  test.setTimeout(135000)
  await page.route('**/api/auth/session', (route) =>
    route.fulfill({ status: 503, json: { error: 'Temporarily unavailable.' } })
  )
  await page.goto('/')
  await expect(page.getByRole('alert')).toHaveText('Temporarily unavailable.')
  await page.unroute('**/api/auth/session')
  await click(page, 'Try again')
  await expect(button(page, 'Sign in')).toBeVisible()
  await audit(page, 'login')
  await account(page)
  const routes = [
    '/',
    '/tasks',
    '/projects',
    '/calendar',
    '/notes',
    '/goals',
    '/focus',
    '/analytics',
    '/friends',
    '/messages',
    '/workspaces',
    '/notifications',
    '/settings',
    '/ai',
  ]
  for (const path of routes) {
    await page.goto(path)
    await expect(page.locator('main .bar').first()).toBeVisible()
    await expect(page.locator('main .spin')).toHaveCount(0)
    await audit(page, path)
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/goals')
  await button(page, 'Open navigation').focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog')).toBeVisible()
  await audit(page, 'mobile navigation')
  await page.keyboard.press('Escape')
  await expect(button(page, 'Open navigation')).toBeFocused()
  await click(page, 'New goal')
  await audit(page, 'goal form')
})
