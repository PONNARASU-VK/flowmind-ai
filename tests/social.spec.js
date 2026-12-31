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

async function friends(page, guest) {
  const a = await account(page)
  const b = await account(guest, 'Maya Shah')
  await guest.goto('/settings?tab=privacy')
  await guest.getByLabel('Let people find me by username').check()
  await guest.getByLabel('Show my online status to friends').check()
  await guest.getByLabel('Show friends when I was last online').check()
  await click(guest, 'Save changes')
  await expect(guest.getByText('Changes saved')).toBeVisible()
  await link(guest, 'Friends')
  await page.goto('/friends')
  await click(page, 'Add friend')
  await input(page, 'Find by username').fill(b.username)
  await click(page, 'Search')
  await click(page, 'Send request')
  await expect(page.getByText('Request sent to @' + b.username)).toBeVisible()
  await page.keyboard.press('Escape')
  await click(guest, 'Accept')
  await expect(page.locator('.presence')).toHaveText('Online')
  return { a, b }
}
const message = (page, body) => page.getByRole('article').filter({ hasText: body })
async function send(page, body) {
  await input(page, 'Write a message').fill(body)
  await click(page, 'Send message')
  await expect(message(page, body)).toHaveCount(1)
}

test('two friends exchange messages, see read receipts, search, reconnect, mute and block', async ({
  page,
  browser,
  baseURL,
}) => {
  const guest = await browser.newPage({ baseURL })
  try {
    const { a, b } = await friends(page, guest)
    await capture(page, 'friends')
    await click(page, 'Message')
    await send(page, 'Which screen should we take to the sprint review?')
    await expect(guest.locator('a[href="/messages"] .nav-count')).toHaveText('1')
    await link(guest, 'Notifications')
    await expect(guest.getByText(/sent you a message/)).toBeVisible()
    await capture(guest, 'notifications')
    await click(guest, 'Notification preferences')
    await input(guest, 'Project updates').uncheck()
    await click(guest, 'Save preferences')
    await click(guest, 'Notification preferences')
    await expect(input(guest, 'Project updates')).not.toBeChecked()
    await guest.keyboard.press('Escape')
    await guest.getByText(/sent you a message/).click()
    await expect(page.locator('.message-time')).toContainText('Read')
    await click(guest, 'Report @' + a.username)
    await expect(input(guest, 'What happened?')).toHaveValue('')
    await input(guest, 'What happened?').fill('Synthetic report for review')
    await click(guest, 'Submit report')
    await expect(guest.getByText('Report submitted for review.')).toBeVisible()
    await click(guest, 'Reply')
    await input(guest, 'Write a message').fill('I like the version with the schedule.')
    await expect(page.getByText('Maya Shah is typing…')).toBeVisible()
    await click(guest, 'Send message')
    await expect(page.getByRole('article')).toHaveCount(2)
    await expect(page.locator('blockquote')).toContainText('sprint review')
    await click(guest, 'Edit message')
    await input(guest, 'Write a message').fill('I like the version with the schedule beside the tasks.')
    await click(guest, 'Save edit')
    await expect(page.getByRole('article').last()).toContainText('beside the tasks')
    await send(page, 'Great, I’ll update the handoff notes.')
    await capture(page, 'direct')
    await link(page, 'Home')
    await expect(page.getByRole('heading', { name: 'Recent messages' })).toBeVisible()
    await expect(page.getByText('Great, I’ll update the handoff notes.')).toHaveCount(0)
    await page.getByRole('link', { name: /Maya Shah/ }).click()
    await click(page, 'Search messages')
    await page.getByRole('searchbox', { name: 'Search messages' }).fill('handoff')
    await expect(page.getByRole('article')).toHaveCount(1)
    await click(page, 'Close message search')
    await expect(page.getByRole('article')).toHaveCount(3)
    await click(guest, 'Delete message')
    await click(guest, 'Delete')
    await expect(message(page, 'Message deleted')).toHaveCount(1)
    await click(guest, 'Conversation options')
    await click(guest, 'Mute conversation')
    await expect(guest.getByLabel('Muted', { exact: true })).toBeVisible()
    for (const width of [320, 390, 768, 1024, 1440, 390]) {
      await guest.setViewportSize({ width, height: 844 })
      await expect
        .poll(() => guest.evaluate(() => document.documentElement.scrollWidth))
        .toBeLessThanOrEqual(width)
    }
    await capture(guest, 'chat-mobile')
    await guest.context().setOffline(true)
    await expect(guest.getByText(/You’re offline/)).toBeVisible()
    await send(page, 'See you tomorrow')
    await guest.context().setOffline(false)
    await expect(message(guest, 'See you tomorrow')).toHaveCount(1, { timeout: 12000 })
    await link(guest, 'Back to messages')
    await capture(guest, 'messages-mobile')
    await click(page, 'Conversation options')
    await click(page, 'Block')
    await click(page, 'Block user')
    await expect(guest.locator('.chat-link')).toHaveCount(0)
    await link(page, 'Friends')
    await click(page, 'Blocked')
    await expect(page.getByText('@' + b.username)).toBeVisible()
    await click(page, 'Unblock')
    await expect(page.getByText('No blocked users')).toBeVisible()
  } finally {
    await guest.close()
  }
})

test('group invites, administration, membership changes and notification controls', async ({
  page,
  browser,
  baseURL,
}) => {
  const guest = await browser.newPage({ baseURL })
  try {
    const { b } = await friends(page, guest)
    await link(guest, 'Messages')
    await link(page, 'Messages')
    await button(page, 'New message').first().click()
    await click(page, 'New group')
    await input(page, 'Group name').fill('Campus Connect')
    await click(page, 'wave avatar')
    await input(page, 'Invite @' + b.username).check()
    await click(page, 'Create group')
    await send(page, 'Before the invitation was accepted')
    await click(guest, 'Join group')
    await expect(guest.getByText('Before the invitation was accepted')).toHaveCount(0)
    await expect(guest.locator('.chat-heading')).toContainText('2 members')
    await click(guest, 'Conversation options')
    await expect(button(guest, 'Invite friends')).toHaveCount(0)
    await guest.keyboard.press('Escape')
    await send(guest, 'Are we ready for the demo?')
    await expect(message(page, 'ready for the demo')).toBeVisible()
    await send(page, 'The prototype is ready. Can you check the schedule?')
    await capture(page, 'group')
    await click(page, 'Conversation options')
    await click(page, 'Make admin')
    await click(page, 'Make admin')
    await expect(button(page, 'Revoke admin')).toBeVisible()
    await page.keyboard.press('Escape')
    await click(guest, 'Conversation options')
    await input(guest, 'Group name').fill('Demo Team')
    await click(guest, 'Save group')
    await expect(page.locator('.chat-heading')).toContainText('Demo Team')
    await click(guest, 'Conversation options')
    await click(guest, 'Leave group')
    await click(guest, 'Leave group')
    await expect(page.locator('.chat-heading')).toContainText('1 member')
    await expect(guest.locator('.chat-link')).toHaveCount(0)
    await link(page, 'Notifications')
    await click(page, 'Mark all as read')
    await expect(page.locator('.notice.fresh')).toHaveCount(0)
    await button(page, 'Delete notification').first().click()
    await click(page, 'Delete')
    await expect(page.getByRole('dialog')).toHaveCount(0)
  } finally {
    await guest.close()
  }
})

test('workspace invitations, projects, task edits and revocation update without reloading', async ({
  page,
  browser,
  baseURL,
}) => {
  const guest = await browser.newPage({ baseURL })
  try {
    await account(page)
    const { username } = await account(guest, 'Riya Sharma')
    await guest.goto('/workspaces')
    await page.goto('/workspaces')
    await click(page, 'New workspace')
    await input(page, 'Workspace name').fill('Studio')
    await click(page, 'Create workspace')
    await click(page, 'Invite people')
    await input(page, 'Username').fill(username)
    await click(page, 'Send invitation')
    await click(guest, 'Accept invite')
    await expect(button(page, 'Change role')).toBeVisible()
    await link(guest, 'Projects')
    await link(page, 'Projects')
    await click(page, 'New project')
    await input(page, 'Project name').fill('Live planning')
    await click(page, 'Create project')
    await expect(guest.getByRole('heading', { name: 'Live planning' })).toBeVisible()
    await link(guest, 'Open board')
    await link(page, 'Open board')
    await click(page, 'New task')
    await input(page, 'Title').fill('Review the shared schedule')
    await input(page, username).check()
    await click(page, 'Create task')
    await expect(guest.locator('.task-card')).toContainText('Review the shared schedule')
    await input(page, 'Move Review the shared schedule').selectOption('doing')
    await expect(input(guest, 'Move Review the shared schedule')).toHaveValue('doing')
    await link(page, 'Workspaces')
    await click(page, 'Remove ' + username)
    await click(page, 'Remove member')
    await expect(button(guest, 'Switch workspace, Personal')).toBeVisible()
    await expect(guest.locator('.task-card')).toHaveCount(0)
  } finally {
    await guest.close()
  }
})
