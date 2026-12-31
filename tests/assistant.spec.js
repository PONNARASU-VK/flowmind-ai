import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'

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
  return { username, csrf: (await response.json()).csrf }
}
const button = (page, name) => page.getByRole('button', { name, exact: true })
const click = (page, name) => button(page, name).click()
const link = (page, name) => page.getByRole('link', { name, exact: true }).click()
const input = (page, name) => page.getByLabel(name, { exact: true })
const capture = (page, name) =>
  page.screenshot({ path: 'test-results/' + name + '.png', animations: 'disabled', fullPage: true })

const send = (page) => click(page, 'Send prompt')
const noOverflow = async (page, width) => {
  await page.setViewportSize({ width, height: 844 })
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(width)
}
test('assistant reviews and edits a batch before saving once, history and deletion preserve results', async ({
  page,
}) => {
  await account(page)
  await page.goto('/ai')
  await expect(page.getByText('What’s on your mind?')).toBeVisible()
  await capture(page, 'ai-welcome')
  await click(page, 'Plan React practice')
  await send(page)
  await expect(button(page, 'Create 3 tasks')).toBeVisible()
  const plan = async () => (await (await page.request.get('/api/plan')).json()).tasks
  expect(await plan()).toHaveLength(0)
  await capture(page, 'ai-proposal')
  await click(page, 'Edit item 1')
  await input(page, 'Title').fill('Set up a React sandbox')
  await click(page, 'Apply edit')
  await input(page, 'Include Build a reusable task row').uncheck()
  await click(page, 'Save draft')
  await expect(button(page, 'Save draft')).toHaveCount(0)
  await page.reload()
  await expect(page.getByText('Set up a React sandbox', { exact: true })).toBeVisible()
  for (const w of [320, 390, 768, 1024, 1440, 390]) await noOverflow(page, w)
  await capture(page, 'ai-mobile')
  await click(page, 'Create 2 tasks')
  await expect(page.getByText('Saved 2 changes in Personal')).toBeVisible()
  expect(await plan()).toHaveLength(2)
  await click(page, 'Chat options')
  await click(page, 'Action history')
  await expect(page.getByText('approved', { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await click(page, 'Chat options')
  await click(page, 'Rename chat')
  await input(page, 'Chat title').fill('React basics')
  await click(page, 'Save title')
  await expect(page.getByRole('heading', { name: 'React basics' })).toBeVisible()
  await click(page, 'New chat')
  await click(page, 'Chat history')
  await page.getByRole('searchbox', { name: 'Find a chat' }).fill('React basics')
  await click(page, 'React basics')
  await click(page, 'Chat options')
  await click(page, 'Delete chat')
  await click(page, 'Delete permanently')
  await expect(page.getByText('What’s on your mind?')).toBeVisible()
  expect(await plan()).toHaveLength(2)
})

test('side panel streams Markdown, supports stop, regenerate, expansion, and rejection without writes', async ({
  page,
}) => {
  await account(page)
  await page.goto('/tasks')
  await click(page, 'Ask FlowMind')
  await click(page, 'Explain React state')
  await send(page)
  await click(page, 'Stop generating')
  await expect(page.getByText(/Generation stopped/)).toBeVisible()
  await send(page)
  await expect(page.locator('.answer pre code')).toContainText('useState')
  await expect(button(page, 'Regenerate')).toBeEnabled()
  await capture(page, 'ai-panel')
  await click(page, 'Regenerate')
  await expect(page.locator('.answer pre code')).toHaveCount(2)
  await expect(button(page, 'Regenerate')).toHaveCount(2)
  await link(page, 'Expand assistant')
  await expect(page).toHaveURL(/\/ai\//)
  await expect(page.getByRole('region', { name: 'Assistant panel', exact: true })).toHaveCount(0)
  const main = page.getByRole('main')
  await expect(main.locator('.answer pre code')).toHaveCount(2)
  await input(main, 'Ask FlowMind AI').fill('Create a task for tomorrow')
  await send(main)
  await click(page, 'Discard')
  await expect(page.getByText('Discarded')).toBeVisible()
  await link(page, 'My tasks')
  await expect(page.getByText('No tasks in this view')).toBeVisible()
})

test('selected note context requires opt-in, review, one-time selection and safe Markdown', async ({
  page,
}) => {
  const { csrf } = await account(page)
  const note = await page.request.post('/api/notes', {
    headers: { 'X-CSRF-Token': csrf },
    data: {
      title: 'Practice note',
      body: 'Read chapter two. <img src=x onerror="alert(1)"> ![remote](https://invalid.example/pi) [bad](javascript:alert(1))',
    },
  })
  expect(note.status()).toBe(201)
  await page.goto('/ai')
  await click(page, 'AI privacy')
  await input(page, 'One selected note').check()
  await input(page, 'Productivity statistics').check()
  await click(page, 'Save AI privacy')
  await click(page, 'Add context')
  await input(page, 'One selected note').check()
  await input(page, 'Selected note').selectOption({ label: 'Practice note' })
  await click(page, 'Use selection')
  await input(page, 'Ask FlowMind AI').fill('Summarize this note.')
  await send(page)
  await expect(page.locator('.ai-preview')).toContainText('chapter two')
  await capture(page, 'ai-consent')
  await click(page, 'Continue locally')
  await expect(page.locator('.answer')).toContainText('chapter two')
  await expect(page.locator('.answer img, .answer a, .answer script')).toHaveCount(0)
  await expect(button(page, 'Prompt only')).toBeVisible()
  await click(page, 'New chat')
  await click(page, 'Review my week')
  await send(page)
  await click(page, 'Continue locally')
  await expect(page.getByText(/Completed tasks: 0 of 0/)).toBeVisible()
  await click(page, 'Save report')
  await expect(page.getByText('Saved 1 change in Personal')).toBeVisible()
  await link(page, 'View result')
  await expect(page.getByRole('heading', { name: 'Productivity report', level: 2 })).toBeVisible()
  await link(page, 'Summarize note')
  await expect(input(page, 'Ask FlowMind AI')).toHaveValue(/Summarize this selected note/)
  await expect(button(page, '1 selected')).toBeVisible()
  await link(page, 'Home')
  await link(page, 'Daily briefing')
  await input(page, 'Task titles, status and priority').check()
  await input(page, 'Task and project deadlines').check()
  await click(page, 'Save AI privacy')
  await expect(button(page, '2 selected')).toBeVisible()
  await send(page)
  await expect(page.locator('.ai-preview')).toContainText('"tasks"')
  await expect(page.locator('.ai-preview')).not.toContainText('chapter two')
})
