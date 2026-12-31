import test from 'node:test'
import assert from 'node:assert/strict'
import { DateTime } from 'luxon'
import { insight, periodFor } from '../src/progress.js'
import { sessionView, durationIn } from '../src/focus.js'

export function progressTests(signup, db) {
  function api(user, space) {
    return async (path, method = 'get', body, status = 200) => {
      const req = user.agent[method]('/api/' + path).set('X-CSRF-Token', user.auth.csrf)
      if (space) req.set('X-Workspace-Id', space)
      const r = await req.send(body)
      assert.equal(r.status, status, path + ' ' + r.body.error)
      return r.body
    }
  }
  async function team(name) {
    const owner = await signup('p5a' + name),
      other = await signup('p5b' + name)
    const { space } = await api(owner)('workspaces', 'post', { name: 'Campus', kind: 'team' }, 201)
    const a = api(owner, space.id),
      b = api(other, space.id)
    await a('space/invitations', 'post', { username: other.input.username, role: 'member' }, 204)
    const [invite] = (await api(other)('workspaces')).invitations
    await api(other)('invitations/' + invite.id, 'post', { accept: true })
    return { a, b, owner, other, space }
  }
  const goal = {
    title: 'Read 12 books',
    kind: 'learning',
    unit: 'books',
    target: 12,
    progress: 2,
    deadline: '2030-12-01',
    milestones: [{ title: 'First book', done: true }],
  }
  const timer = { mode: 'focus', duration: 25, quiet: true }
  test('goals validate progress, dates, ownership, project boundaries and stale writes', async () => {
    const u = await signup('p5g'),
      a = api(u)
    const { space } = await a('workspaces', 'post', { name: 'Elsewhere', kind: 'student' }, 201)
    const { item: p } = await api(u, space.id)('projects', 'post', { name: 'Team project' }, 201)
    await a('goals', 'post', { ...goal, kind: 'project', projectId: p.id }, 409)
    await a('goals', 'post', { ...goal, progress: 14 }, 400)
    await a('goals', 'post', { ...goal, deadline: '2025-02-29' }, 400)
    const { item } = await a('goals', 'post', goal, 201)
    const path = 'goals/' + item.id
    const edit = { ...goal, progress: 5, version: 1 }
    await a(path, 'put', edit)
    await a(path, 'put', edit, 409)
    const saved = (await a('plan')).goals[0]
    assert.equal(saved.progress, 5)
    assert.equal(saved.deadline, goal.deadline)
    assert.deepEqual(saved.milestones, goal.milestones)
    await a(path, 'delete', { version: 1 }, 409)
    await a(path, 'delete', { version: 2 }, 204)
    assert.deepEqual((await a('goals')).goals, [])
  })
  test('habit streaks use local calendar periods over DST, year changes and unfinished days', () => {
    const daily = { frequency: 'daily', startsOn: '2026-03-07', logs: ['2026-03-07', '2026-03-08'] }
    const instant = DateTime.fromISO('2026-03-10T02:30:00Z')
    const ny = instant.setZone('America/New_York').toISODate()
    const india = instant.setZone('Asia/Kolkata').toISODate()
    assert.equal(insight(daily, ny, '2026-03-01').streak, 2)
    assert.equal(insight(daily, india, '2026-03-01').streak, 0)
    assert.equal(insight(daily, ny, '2026-03-01').periods, 3)
    assert.equal(periodFor('2027-01-03', 'weekly'), '2026-12-28')
    const week = { frequency: 'weekly', startsOn: '2026-12-25', logs: ['2026-12-21', '2026-12-28'] }
    assert.equal(insight(week, '2027-01-04', '2026-12-20').streak, 2)
    assert.equal(insight(week, '2027-01-11', '2026-12-20').streak, 0)
  })
  test('one weekly check-in per period, idempotent retries, invalid dates and export', async () => {
    const u = await signup('p5h'),
      a = api(u)
    const { today } = await a('habits')
    const { item: h } = await a('habits', 'post', { title: 'Run', frequency: 'weekly' }, 201)
    const path = 'habits/' + h.id + '/log'
    const log = { date: today, done: true, version: 1 }
    await a(path, 'put', { ...log, date: '2001-05-01' }, 400)
    await a(path, 'put', { ...log, date: '2999-09-01' }, 400)
    await a(path, 'put', log, 204)
    await a(path, 'put', { ...log, date: periodFor(today, 'weekly') }, 204)
    const [row] = (await a('habits')).habits
    assert.equal(row.streak, 1)
    assert.equal(row.logs.length, 1)
    assert.equal((await a('users/me/export')).workspace.habit_logs.length, 1)
    assert.equal((await a('analytics')).consistency, 100)
    await a(path, 'put', { ...log, done: false }, 409)
    await a(path, 'put', { ...log, done: false, version: 2 }, 204)
    assert.equal((await a('analytics')).consistency, 0)
    await a('habits/' + h.id, 'delete', { version: 3 }, 204)
  })
  test('background time is capped, paused segments excluded and local midnight split correctly', () => {
    const midnight = +DateTime.fromISO('2026-03-09', { zone: 'America/New_York' })
    const segments = [
      [midnight - 30000, midnight + 10000],
      [midnight + 50000, midnight + 70000],
    ]
    const row = { state: 'running', segments, duration: 1 }
    assert.equal(durationIn(segments, midnight, midnight + 100000), 30000)
    assert.equal(sessionView(row, midnight + 900000).elapsed, 60000)
    assert.equal(sessionView(row, midnight + 70000).state, 'completed')
    assert.equal(sessionView(row, midnight + 60000).state, 'running')
  })
  test('focus enforces one live clock, pause, resume, reset, expiry, quiet mode and task links', async () => {
    const u = await signup('p5t'),
      a = api(u)
    const { item: t } = await a(
      'tasks',
      'post',
      { title: 'Review', dueAt: '2030-05-05T12:00:00Z' },
      201
    )
    await a('focus', 'post', { ...timer, duration: 0 }, 400)
    await a('focus', 'post', { ...timer, mode: 'short', taskId: t.id }, 409)
    const { item: s } = await a('focus', 'post', { ...timer, taskId: t.id }, 201)
    const path = 'focus/' + s.id
    assert.equal((await a('plan')).focus.remainingQuiet, s.end)
    assert.equal((await a('focus')).current.title, 'Review')
    await a('focus', 'post', timer, 409)
    await a(path, 'patch', { action: 'pause', version: 1 })
    await a(path, 'patch', { action: 'reset', version: 1 }, 409)
    const pause = await a('focus')
    assert.equal(pause.remainingQuiet, null)
    assert.equal((await a('focus')).current.elapsed, pause.current.elapsed)
    await a(path, 'patch', { action: 'resume', version: 2 })
    await a(path, 'patch', { action: 'quiet', version: 3 })
    assert.equal((await a('plan')).focus.remainingQuiet, null)
    await a(path, 'patch', { action: 'reset', version: 4 })
    const prior = await a('focus')
    assert.equal(prior.current, null)
    assert.equal(prior.history[0].state, 'reset')
    const { item: next } = await a('focus', 'post', timer, 201)
    // Simulate a sleeping browser returning well after a full 25 minute interval.
    const end = Date.now() - 500
    await db().query('UPDATE focus_sessions SET segments=$2,last_end=$3 WHERE id=$1', [
      next.id,
      JSON.stringify([[end - 1500000, end]]),
      new Date(end),
    ])
    const complete = await a('focus')
    assert.equal(complete.current, null)
    assert.equal(complete.history[0].elapsed, 1500000)
    assert.equal(complete.history[0].state, 'completed')
    await a('focus/' + next.id, 'patch', { action: 'pause', version: 1 }, 409)
    const { item: rest } = await a('focus', 'post', { mode: 'short', duration: 5 }, 201)
    const chart = await a('analytics')
    assert.equal(chart.focusMs, 1500000 + prior.history[0].elapsed)
    assert.equal(
      chart.personal.daily.reduce((sum, r) => sum + r.focusMs, 0),
      chart.focusMs
    )
    assert.equal((await a('focus?before=' + rest.id)).history[0].id, next.id)
    await a('focus/' + rest.id, 'patch', { action: 'reset', version: 1 })
  })
  test('members own private progress even in team spaces and lose access on revocation', async () => {
    const { a, b, other, space } = await team('private')
    const { item: g } = await b('goals', 'post', goal, 201)
    const { item: h } = await b('habits', 'post', { frequency: 'daily', title: 'Gym' }, 201)
    const { item: s } = await b('focus', 'post', timer, 201)
    await a('goals/' + g.id, 'delete', { version: 1 }, 409)
    await a('habits/' + h.id + '/log', 'put', { date: '2020-01-01', done: true, version: 1 }, 409)
    await a('focus/' + s.id, 'patch', { version: 1, action: 'reset' }, 409)
    const owner = await a('analytics')
    assert.deepEqual(owner.goals, [])
    assert.deepEqual(owner.habits, [])
    assert.equal(owner.focusMs, 0)
    assert.deepEqual((await a('focus')).history, [])
    const home = api(other)
    assert.equal((await home('plan')).focus.other, space.id)
    await home('focus', 'post', timer, 409)
    await a('space/members/' + other.auth.user.id, 'delete', {}, 204)
    for (const path of ['goals', 'habits', 'analytics', 'focus']) await b(path, 'get', undefined, 403)
    assert.equal((await home('plan')).focus.other, null)
    const { workspace } = await home('users/me/export')
    for (const key of ['goals', 'habits', 'focus_sessions']) assert.equal(workspace[key], null)
  })
  test('analytics match database fixtures for deadlines, date windows, individual assignments and group workload', async () => {
    const { a, b, owner, other, space } = await team('stats')
    const { item: p } = await a('projects', 'post', { name: 'Shared' }, 201)
    const people = [owner.auth.user.id, other.auth.user.id]
    for (const [index, assignees] of [people, [people[0]], [], [people[1]], people, []].entries()) {
      const { item } = await a(
        'tasks',
        'post',
        {
          title: 'Work ' + index,
          projectId: p.id,
          assignees,
          dueAt: index === 1 || index === 2 ? '2001-01-01T00:00:00Z' : '2090-05-05T00:00:00Z',
          completed: [0, 1, 4, 5].includes(index),
          archived: index === 5,
        },
        201
      )
      if (index === 4)
        await db().query("UPDATE tasks SET completed_at=now()-interval '10 days' WHERE id=$1", [
          item.id,
        ])
    }
    const stats = await a('analytics?days=7')
    assert.equal(stats.team.completed, 2)
    assert.equal(stats.team.onTimeRate, 50)
    assert.equal(stats.team.completion, 60)
    assert.equal(stats.team.prior, 1)
    assert.equal(stats.team.projects[0].overdue, 1)
    assert.equal(stats.team.daily.length, 7)
    assert.equal(stats.team.daily.at(-1).done, 2)
    assert.equal(stats.personal.total, 3)
    assert.equal(stats.workload.find((p) => p.id === people[1]).open, 1)
    assert.equal(stats.workload.find((p) => p.id === null).overdue, 1)
    assert.equal((await b('analytics')).personal.completed, 1)
    assert.equal((await a('analytics?days=30')).team.completed, 3)
    assert.equal((await a('analytics?days=90')).team.daily.length, 90)
    await a('analytics?days=999', 'get', undefined, 400)
    await db().query('UPDATE projects SET archived=true WHERE workspace_id=$1', [space.id])
    assert.equal((await a('analytics')).team.total, 0)
  })
}
