import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
const password = 'local-test-strong-phrase'
const script = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
test.beforeEach(async ({ page }) => {
  await page.route(script, (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: `window.turnstile = {
      render(element, options) {
        if (options.sitekey !== 'offline-site' || options.theme !== 'dark' || options['response-field'] !== false)
          throw Error('Unexpected widget configuration')
        element.dataset.action = options.action
        element.dataset.size = options.size
        window.testChallenge = options
        options.callback('offline.' + options.action)
        return element
      },
      remove(element) { delete element.dataset.action }
    }`,
    })
  )
})
function capture(page, name) {
  return page.screenshot({
    path: 'test-results/' + name + '.png',
    fullPage: true,
    animations: 'disabled',
  })
}
const click = (page, name) => page.getByRole('button', { name, exact: true }).click()
async function register(page) {
  const username = 'student' + randomUUID().slice(0, 8)
  const email = username + '@example.test'
  await page.goto('/register')
  await page.getByLabel('Full name').fill('Aarav Mehta')
  await page.getByLabel('Username').fill(username)
  await page.getByLabel('Email address').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await click(page, 'Create account')
  await page.getByRole('link', { name: 'Open test verification link' }).click()
  await click(page, 'Verify email')
  await expect(page.getByRole('heading', { name: /Aarav/ })).toBeVisible()
  await expect(page.getByText('No tasks for this day')).toBeVisible()
  return { username, email }
}
async function login(page, email, pw = password) {
  await page.getByLabel('Email address').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(pw)
  await page.getByLabel('Remember me').check()
  await click(page, 'Sign in')
}
test('desktop and mobile auth match the original palette and validate forms', async ({ page }) => {
  await page.goto('/login')
  const action = page.getByRole('button', { name: 'Sign in', exact: true })
  await expect(action).toHaveCSS('background-color', 'rgb(30, 215, 96)')
  await expect(action).toHaveCSS('color', 'rgb(17, 17, 17)')
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(18, 18, 18)')
  await page.evaluate(() => document.fonts.ready)
  await capture(page, 'login')
  await page.keyboard.press('Tab')
  await expect(page.getByLabel('Email address')).toBeFocused()
  await login(page, 'missing@example.test')
  await expect(page.getByRole('alert')).toContainText('incorrect')
  await page.getByRole('link', { name: 'Create an account' }).click()
  await expect(page.getByLabel('Username')).toBeVisible()
  await capture(page, 'registration')
  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 850 })
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(width)
    if (width === 390) await capture(page, 'registration-mobile')
  }
})
test('verified dashboard saves tasks, events, settings and removes an account', async ({ page }) => {
  const errors = []
  page.on('pageerror', (err) => errors.push(err.message))
  const { email, username } = await register(page)
  await expect(page.locator('.tasks')).toHaveCSS('background-color', 'rgb(40, 40, 40)')
  await capture(page, 'blank')
  await click(page, 'New task')
  await page.getByLabel('Title').fill('Review API endpoints')
  const date = await page.locator('input[name=start]').inputValue()
  await click(page, 'Create task')
  const toggle = page.getByRole('checkbox', { name: 'Review API endpoints' })
  await toggle.click()
  await expect(toggle).toBeChecked()
  await expect(page.getByText('1 of 1 done')).toBeVisible()
  await click(page, 'New event')
  await page.getByLabel('Title').fill('Study group')
  await page.getByLabel('Location (optional)').fill('Library')
  await click(page, 'Create event')
  await expect(page.getByText('Library · 60 min')).toBeVisible()
  await page.reload()
  await expect(page.getByText('1 of 1 done')).toBeVisible()
  await expect(page.getByText('Library · 60 min')).toBeVisible()
  await capture(page, 'home')
  await page.keyboard.press('Control+k')
  await expect(page.getByRole('searchbox')).toBeFocused()
  await page.keyboard.type('no match')
  await expect(page.getByText('No matches')).toHaveCount(2)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: /Study group/ }).click()
  await page.getByLabel('Ends', { exact: true }).fill(date)
  await click(page, 'Save changes')
  await expect(page.getByRole('alert')).toContainText('after')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: /Review API endpoints/ }).click()
  await page.getByLabel('Title').fill('Write lab report')
  await click(page, 'Save changes')
  await expect(page.getByText('Write lab report')).toBeVisible()
  await click(page, 'Collapse sidebar')
  await click(page, 'Expand sidebar')
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await page.getByLabel('Full name').fill('Riya Sharma')
  await click(page, 'orbit avatar')
  await click(page, 'Save changes')
  await expect(page.getByText('Changes saved')).toBeVisible()
  await capture(page, 'settings')
  await click(page, 'Security')
  await expect(page.getByText('This browser')).toBeVisible()
  await click(page, 'Sign out')
  await login(page, email)
  await expect(page.getByRole('heading', { name: /Riya/ })).toBeVisible()
  await expect(page.getByText('Write lab report')).toBeVisible()
  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 844 })
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(width)
    if (width === 390) await capture(page, 'home-mobile')
  }
  await page.getByRole('button', { name: /Write lab report/ }).click()
  await click(page, 'Delete task')
  await click(page, 'Confirm deletion')
  await expect(page.getByText('No tasks for this day')).toBeVisible()
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await click(page, 'Your data')
  await click(page, 'Delete account')
  await page.getByLabel('Current password', { exact: true }).fill(password)
  await page.locator('input[name=confirmation]').fill(username)
  await click(page, 'Delete permanently')
  await expect(page.getByText('Welcome back')).toBeVisible()
  expect(errors).toEqual([])
})
test('mobile navigation and single-use password recovery', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const { email } = await register(page)
  await page.getByRole('link', { name: 'My tasks', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'My tasks' })).toBeVisible()
  await click(page, 'Next day')
  await click(page, 'Today')
  await page.getByRole('link', { name: 'Calendar', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Calendar' })).toBeVisible()
  await click(page, 'Open navigation')
  // Hold the first bootstrap open while a second revocation signal arrives.
  let bootstraps = 0
  await page.route('**/api/auth/session', async (route) => {
    if (++bootstraps === 1) await page.evaluate(() => window.dispatchEvent(new Event('signed-out')))
    await route.continue()
  })
  await click(page, 'Sign out')
  await page.getByRole('link', { name: 'Forgot password?' }).click()
  expect(bootstraps).toBe(1)
  await page.unroute('**/api/auth/session')
    await expect(page).toHaveURL(/\/forgot$/)

  const emailInput = page.getByLabel('Email address')
  await expect(emailInput).toBeVisible()
  await emailInput.fill(email)
  await expect(emailInput).toHaveValue(email)

  const resetButton = page.getByRole('button', {
    name: 'Send reset link',
    exact: true,
  })

  await expect(resetButton).toBeVisible()
  await expect(resetButton).toBeEnabled({
    timeout: 10000,
  })

  const [resetRequest] = await Promise.all([
    page.waitForRequest(
      (request) =>
        request.method() === 'POST' &&
        new URL(request.url()).pathname === '/api/auth/forgot',
      { timeout: 10000 }
    ),
    resetButton.click(),
  ])

  const resetResponse = await resetRequest.response()

  expect(resetResponse).not.toBeNull()
  expect(
    resetResponse.ok(),
    `Password reset returned HTTP ${resetResponse.status()}`
  ).toBe(true)

  await expect(page).toHaveURL(/\/check-email(?:[?#].*)?$/)

  await expect(
    page.getByText('Check your inbox', { exact: true })
  ).toBeVisible()
  const outbox = '.local/test/mail'
  const mail = JSON.parse(await readFile(outbox + '/' + (await readdir(outbox)).sort().at(-1), 'utf8'))
  expect(mail.email).toBe(email)
  const next = password + ' extra'
  await page.goto(mail.path)
  await page.getByLabel('New password', { exact: true }).fill(next)
  expect(new URL(page.url()).hash).toBe('')
  await page.getByLabel('Confirm new password').fill(next)
  await click(page, 'Change password')
  await expect(page.getByText('Welcome back')).toBeVisible()
  await login(page, email, next)
  await expect(page.getByText('No tasks for this day')).toBeVisible()
})

test('registration recovers from a blocked script, expired check and rejected token', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 840 })
  await page.route(script, (route) => route.abort(), { times: 1 })
  await page.goto('/register')
  const submit = page.getByRole('button', { name: 'Create account' })
  await expect(page.getByRole('alert')).toContainText('security check')
  await expect(submit).toBeDisabled()
  await click(page, 'Try again')
  const widget = page.locator('[data-action=register]')
  await expect(widget).toHaveAttribute('data-size', 'compact')
  await expect(submit).toBeEnabled()
  await page.evaluate(() => window.testChallenge['expired-callback']())
  await expect(submit).toBeDisabled()
  await page.evaluate(() => window.testChallenge.callback('rejected'))
  await page.getByLabel('Full name').fill('Test Student')
  await page.getByLabel('Username').fill('blocked')
  await page.getByLabel('Email address').fill('blocked@example.test')
  await page.getByLabel('Password', { exact: true }).fill(password)
  await submit.click()
  await expect(page.getByRole('alert')).toContainText('failed or expired')
  await expect(submit).toBeEnabled()
  await expect(page.getByLabel('Username')).toHaveValue('blocked')
  await page.setViewportSize({ width: 1024, height: 840 })
  await expect(widget).toHaveAttribute('data-size', 'flexible')
})

test('login shows a challenge after three failures and retains it on refresh', async ({ page }) => {
  const { email } = await register(page)
  await click(page, 'Sign out')
  await expect(page.locator('[data-action=login]')).toHaveCount(0)
  for (let i = 1; i <= 3; i++) {
    const response = page.waitForResponse('**/api/auth/login')
    await login(page, email, password + ' wrong')
    expect((await response).status()).toBe(401)
    await expect(page.getByRole('alert')).toContainText('incorrect')
    await expect(page.locator('[data-action=login]')).toHaveCount(i === 3 ? 1 : 0)
  }
  await page.reload()
  await expect(page.locator('[data-action=login]')).toHaveCount(1)
  await login(page, email)
  await expect(page.getByText('No tasks for this day')).toBeVisible()
  await click(page, 'Sign out')
  await expect(page.getByText('Welcome back')).toBeVisible()
  await expect(page.locator('[data-action=login]')).toHaveCount(0)
})

test('future task opens its day and remains visible on Home', async ({ page }) => {
  await register(page)
  await click(page, 'New task')
  await page.getByLabel('Title').fill('Prepare for the team review')
  await page.getByLabel('Due date and time').fill('2090-05-15T18:30')
  await click(page, 'Create task')
  await expect(page.getByLabel('Selected date')).toHaveValue('2090-05-15')
  await expect(page.getByText('Prepare for the team review')).toBeVisible()
  await page.getByRole('link', { name: 'Home', exact: true }).click()
  await expect(page.getByText('Upcoming deadlines')).toBeVisible()
  await expect(page.getByText('Prepare for the team review')).toBeVisible()
})
