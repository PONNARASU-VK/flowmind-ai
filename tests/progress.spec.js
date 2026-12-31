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

async function sample(page) {
  const { csrf } = await account(page)
  return async (path, data) => {
    const r = await page.request.post('/api/' + path, { headers: { 'X-CSRF-Token': csrf }, data })
    expect(r.status()).toBe(201)
    return (await r.json()).item
  }
}
async function sweep(page, name) {
  for (const width of [1440, 1024, 768, 320, 390, 1440]) {
    await page.setViewportSize({ width, height: width > 768 ? 960 : 844 })
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(width)
    const overflow = await page.locator('.pm-canvas').evaluate((el) => el.scrollWidth - el.clientWidth)
    expect(overflow).toBeLessThanOrEqual(1)
    if (width === 390) await capture(page, name + '-mobile')
  }
  await capture(page, name)
}

test('private goals, editable milestones and daily or weekly history survive reload', async ({
  page,
}) => {
  const post = await sample(page)
  await post('goals', {
    title: 'Solve 40 problems',
    kind: 'personal',
    progress: 16,
    target: 40,
    unit: 'solved',
  })
  await post('goals', {
    title: 'Read 4 books',
    kind: 'learning',
    progress: 3,
    target: 4,
    unit: 'books',
  })
  await post('habits', { title: 'Read technical articles', frequency: 'daily', startsOn: '2024-01-01' })
  await page.goto('/goals')
  await click(page, 'New goal')
  await input(page, 'Goal title').fill('Learn React')
  await input(page, 'Category').selectOption('learning')
  await input(page, 'Deadline').fill('2031-10-31')
  await page.getByRole('spinbutton', { name: 'Progress' }).fill('6')
  await input(page, 'Unit').fill('lessons')
  await click(page, 'Add milestone')
  await input(page, 'Milestone 1').fill('Build a counter')
  await click(page, 'Create goal')
  await click(page, 'Add one to Learn React')
  await expect(page.getByText('70%', { exact: true })).toBeVisible()
  await click(page, 'Edit Learn React')
  await input(page, 'Complete milestone 1').check()
  await click(page, 'Save changes')
  await expect(page.getByText('1 of 1 milestones')).toBeVisible()
  for (const [name, frequency] of [
    ['Practice SQL', 'daily'],
    ['Weekly review', 'weekly'],
  ]) {
    await click(page, 'New habit')
    await input(page, 'Habit name').fill(name)
    await input(page, 'Frequency').selectOption(frequency)
    await click(page, 'Create habit')
    const box = page.getByRole('checkbox', { name: new RegExp(name + ' on') })
    await box.click()
    await expect(box).toBeChecked()
  }
  await page.reload()
  await expect(page.getByText('1 week in a row')).toBeVisible()
  await expect(page.getByText('1 day in a row')).toBeVisible()
  await sweep(page, 'goals')
  await click(page, 'Previous week')
  const earlier = page.getByRole('checkbox', { name: /Read technical articles on/ }).first()
  await earlier.click()
  await expect(earlier).toBeChecked()
  await click(page, 'This week')
  await click(page, 'Edit Practice SQL')
  await click(page, 'Delete habit')
  await click(page, 'Confirm deletion')
  await expect(button(page, 'Edit Practice SQL')).toHaveCount(0)
  await click(page, 'Edit Learn React')
  await click(page, 'Delete goal')
  await click(page, 'Confirm deletion')
  await expect(button(page, 'Edit Learn React')).toHaveCount(0)
})

test('task-linked focus timer persists across navigation, pauses, resumes and resets', async ({
  page,
}) => {
  const post = await sample(page)
  const task = await post('tasks', {
    title: 'Review API endpoints',
    dueAt: new Date(Date.now() + 1800000).toISOString(),
    reminder: 60,
  })
  await page.goto('/focus')
  await expect(page.getByRole('timer')).toHaveText('25:00')
  await expect(button(page, 'Dismiss reminder')).toBeVisible()
  await click(page, 'Timer settings')
  await input(page, 'Focus minutes').fill('1')
  await click(page, 'Save settings')
  await input(page, 'Link a task').selectOption(task.id)
  await click(page, 'Start focus')
  await expect(button(page, 'Pause')).toBeVisible()
  await expect(button(page, 'Dismiss reminder')).not.toBeVisible()
  await expect(page.getByRole('timer')).toHaveText(/00:5\d/)
  await sweep(page, 'focus')
  await click(page, 'Pause')
  await expect(button(page, 'Resume')).toBeVisible()
  await expect(button(page, 'Dismiss reminder')).toBeVisible()
  const paused = await page.getByRole('timer').innerText()
  await page.reload()
  await expect(page.getByRole('timer')).toHaveText(paused)
  await click(page, 'Resume')
  await expect(button(page, 'Pause')).toBeVisible()
  await link(page, 'Home')
  await link(page, 'Return to timer')
  await click(page, 'Reset timer')
  await expect(page.getByRole('timer')).toHaveText('01:00')
  await expect(page.locator('.pm-history')).toContainText('Review API endpoints')
  await click(page, 'Short break')
  await click(page, 'Start break')
  await expect(button(page, 'Pause')).toBeVisible()
  await click(page, 'Reset timer')
  await click(page, 'Long break')
  await expect(page.getByRole('timer')).toHaveText('15:00')
})

test('analytics chart, accessible table, time windows, private report and opt-in explanation', async ({
  page,
}) => {
  const post = await sample(page)
  const p = await post('projects', { name: 'Campus Connect' })
  for (const [title, completed] of [
    ['Build search', true],
    ['Update calendar', true],
    ['Review tasks', false],
  ]) {
    await post('tasks', { title, dueAt: '2035-11-14T00:05:00Z', projectId: p.id, completed })
  }
  await post('goals', {
    title: 'Read 4 books',
    kind: 'learning',
    progress: 3,
    target: 4,
    unit: 'books',
  })
  await page.goto('/analytics')
  await expect(page.getByText('2 of 3 tasks')).toBeVisible()
  await sweep(page, 'analytics')
  await page.getByText('View data table').first().click()
  await expect(page.getByRole('table', { name: 'Tasks completed' }).getByRole('row')).toHaveCount(8)
  await input(page, 'Report period').selectOption('30')
  await expect(input(page, 'Tasks completed grouping')).toHaveValue('week')
  await input(page, 'Tasks completed grouping').selectOption('month')
  await click(page, 'Report')
  await expect(page.getByRole('dialog')).toContainText('Campus Connect · 2/3')
  const result = page.waitForEvent('download')
  await click(page, 'Download text')
  expect((await result).suggestedFilename()).toContain('FlowMind-report-')
  await click(page, 'Save private note')
  await expect(page.getByText('Report saved to your private notes.')).toBeVisible()
  const notes = (await (await page.request.get('/api/notes')).json()).notes
  expect(notes[0].shared).toBe(false)
  expect(notes[0].body).toContain('Read 4 books')
  await link(page, 'Explain this week’s workspace task counts')
  await expect(page.getByRole('dialog')).toContainText('Productivity statistics')
})

test('a real minute of focus completes once with the tab closed', async ({ page, context }) => {
  test.setTimeout(95000)
  const post = await sample(page)
  await page.goto('/focus')
  await expect(page.getByRole('timer')).toBeVisible()
  const row = await post('focus', { mode: 'focus', duration: 1, quiet: true })
  await page.close()
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, row.end - Date.now() + 450)))
  const next = await context.newPage()
  await next.goto('/focus')
  await expect(next.getByText(/Focus complete/)).toBeVisible()
  await expect(next.locator('.pm-history-row')).toHaveCount(1)
  const result = await (await next.request.get('/api/focus')).json()
  expect(result.current).toBeNull()
  expect(result.history[0].elapsed).toBe(60000)
  expect(result.history[0].state).toBe('completed')
  await next.reload()
  await expect(next.locator('.pm-history-row')).toHaveCount(1)
})

test('team analytics separate current assignments from all tasks and include unassigned work', async ({
  page,
}) => {
  const { username, csrf } = await account(page)
  const headers = { 'X-CSRF-Token': csrf }
  const r = await page.request.post('/api/workspaces', {
    headers,
    data: { kind: 'team', name: 'Study team' },
  })
  const { space } = await r.json()
  headers['X-Workspace-Id'] = space.id
  const { members } = await (await page.request.get('/api/plan', { headers })).json()
  for (const assigned of [true, false]) {
    const data = {
      title: assigned ? 'My task' : 'Open slot',
      dueAt: '2035-12-10T12:00:00Z',
      assignees: assigned ? [members[0].id] : [],
    }
    expect((await page.request.post('/api/tasks', { headers, data })).status()).toBe(201)
  }
  await page.goto('/analytics')
  await click(page, 'Switch workspace, Personal')
  await page.getByRole('button', { name: /Study team/ }).click()
  await expect(button(page, 'Switch workspace, Study team')).toBeVisible()
  await link(page.locator('aside'), 'Analytics')
  await expect(page.getByText('0 of 2 tasks')).toBeVisible()
  await click(page, 'My activity')
  await expect(page.getByText('0 of 1 task')).toBeVisible()
  await click(page, 'Workload')
  await expect(
    page.getByText('@' + username, { exact: true }).and(page.locator('.pm-load b'))
  ).toBeVisible()
  await expect(page.getByText('Unassigned')).toBeVisible()
  await expect(page.getByText('1 open', { exact: true })).toHaveCount(2)
  await sweep(page, 'workload')
})
