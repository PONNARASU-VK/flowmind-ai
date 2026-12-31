import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'

export function productivityTests(signup) {
  function as(user, space) {
    return async (path, method = 'get', data, status = 200) => {
      const req = user.agent[method]('/api/' + path).set('X-CSRF-Token', user.auth.csrf)
      if (space) req.set('X-Workspace-Id', space)
      const res = await req.send(data)
      assert.equal(res.status, status, path + ' ' + JSON.stringify(res.body.error))
      return res.body
    }
  }
  async function team(suffix, role = 'member') {
    const owner = await signup('own' + suffix),
      member = await signup('mem' + suffix)
    const { space } = await as(owner)(
      'workspaces',
      'post',
      { name: 'Study group', kind: 'student' },
      201
    )
    const a = as(owner, space.id),
      b = as(member, space.id)
    await a('space/invitations', 'post', { username: member.input.username, role }, 204)
    const invitation = (await as(member)('workspaces')).invitations[0]
    const path = 'invitations/' + invitation.id
    await as(owner)(path, 'post', { accept: true }, 404)
    await b('plan', 'get', undefined, 403)
    await as(member)(path, 'post', { accept: true })
    await as(member)(path, 'post', { accept: true }, 404)
    return { owner, member, a, b, space }
  }
  const dueAt = '2030-03-09T15:00:00Z'
  test('workspace invitations, read-only roles, removal and ownership transfer', async () => {
    const { a, b, member, owner, space } = await team('roles', 'viewer')
    const project = (await a('projects', 'post', { name: 'Revision' }, 201)).item
    assert.equal((await b('plan')).projects[0].id, project.id)
    await b('projects', 'post', { name: 'Denied' }, 403)
    await b('space/members/' + member.auth.user.id, 'patch', { role: 'owner' }, 403)
    await as(owner)(
      'space/invitations',
      'post',
      { username: member.input.username, role: 'member' },
      403
    )
    await a('space/members/' + member.auth.user.id, 'patch', { role: 'admin' }, 204)
    await b('space', 'patch', { name: 'Study group', kind: 'team' }, 204)
    await b('space/members/' + owner.auth.user.id, 'delete', {}, 403)
    await a(
      'space/members/' + member.auth.user.id,
      'patch',
      { role: 'owner', confirmation: space.name },
      204
    )
    assert.equal((await b('plan')).space.role, 'owner')
    await b('space/members/' + owner.auth.user.id, 'delete', {}, 204)
    await a('plan', 'get', undefined, 403)
    await b('space', 'delete', { confirmation: 'other' }, 400)
    await b('space', 'delete', { confirmation: space.name }, 204)
    await b('plan', 'get', undefined, 403)
  })
  test('workspace project boundaries, assignees, duplicate prevention, board ordering and history', async () => {
    const { a, b, owner, member } = await team('cards')
    const outsider = await signup('outsider')
    const projectId = (
      await a(
        'projects',
        'post',
        { name: 'Campus Connect', milestones: [{ title: 'Demo', date: '2030-03-15', done: false }] },
        201
      )
    ).item.id
    const task = {
      title: 'Build search',
      dueAt,
      projectId,
      assignees: [member.auth.user.id],
      requestId: randomUUID(),
      labels: ['MVP'],
      priority: 'high',
    }
    await as(owner)('tasks', 'post', task, 409)
    await a('tasks', 'post', { ...task, assignees: [outsider.auth.user.id] }, 400)
    const first = (await a('tasks', 'post', task, 201)).item
    await a('tasks', 'post', task, 409)
    const second = (await b('tasks', 'post', { title: 'Design', dueAt, projectId }, 201)).item
    const moved = (
      await b('tasks/' + second.id + '/move', 'patch', {
        version: 1,
        status: 'todo',
        beforeId: first.id,
      })
    ).item
    const rows = (await a('plan')).tasks
    assert.deepEqual(
      rows.map((t) => t.id),
      [second.id, first.id]
    )
    assert.deepEqual(rows[1].assignees, task.assignees)
    await a('tasks/' + second.id + '/move', 'patch', { version: 1, status: 'done' }, 409)
    await b('tasks/' + second.id + '/move', 'patch', { version: moved.version, status: 'done' })
    await a('tasks/' + second.id + '/activity', 'post', { message: 'Looks good' }, 204)
    assert.equal(
      (await b('projects/' + projectId + '/activity?comments=true')).entries[0].message,
      'Looks good'
    )
    assert.equal((await as(owner)('tasks/' + second.id + '/activity')).entries.length, 0)
    await a('projects/' + projectId, 'put', { version: 1, name: 'Campus Connect', archived: true })
    await b('tasks/' + second.id + '/move', 'patch', { version: 3, status: 'todo' }, 409)
    await a('projects/' + projectId, 'put', { version: 2, name: 'Campus Connect', archived: false })
    await b('space/members/' + member.auth.user.id, 'delete', {}, 204)
    assert.equal((await a('plan')).tasks.find((t) => t.id === first.id).assignees.length, 0)
  })
  test('private notes, explicit sharing, revision visibility and stale writes', async () => {
    const { a, b } = await team('notes')
    const form = { title: 'Personal', body: 'Sensitive draft', labels: ['Exam'] }
    const key = (await b('notes', 'post', form, 201)).item.id
    const path = 'notes/' + key
    assert.equal((await a('notes')).notes.length, 0)
    await a(path, 'put', { ...form, version: 1, shared: true }, 409)
    await b(path, 'put', { ...form, version: 1, body: 'Draft two' })
    await b(path, 'put', { ...form, version: 2, shared: true, body: 'For review' })
    assert.equal((await a(path + '/history')).revisions.length, 0)
    assert.equal((await b(path + '/history')).revisions.length, 2)
    assert.equal((await a('notes')).notes[0].body, 'For review')
    await a(path, 'put', { ...form, shared: true, version: 3, body: 'Checked' })
    await b(path, 'put', { ...form, version: 3 }, 409)
    await a(path, 'delete', { version: 4 }, 409)
    await b(path, 'put', { ...form, version: 4, shared: false })
    assert.equal((await a(path + '/history')).revisions.length, 0)
    await b(path, 'delete', { version: 5 }, 204)
  })
  test('recurrence respects daylight saving, avoids duplicate follow-ups and rolls back overlapping series', async () => {
    const user = await signup('time')
    await user.send(
      'users/me',
      {
        username: user.input.username,
        fullName: 'Study Team',
        avatar: 'initials',
        timezone: 'America/New_York',
        discoverable: false,
        showPresence: false,
      },
      'patch'
    )
    const a = as(user)
    const task = (
      await a(
        'tasks',
        'post',
        {
          title: 'Daily study',
          dueAt,
          recurrence: 'daily',
          startsOn: '2030-03-08',
          checklist: [{ type: 'subtask', title: 'Read', done: true }],
        },
        201
      )
    ).item
    for (const [version, status] of [
      [1, 'done'],
      [2, 'todo'],
      [3, 'done'],
    ])
      await a('tasks/' + task.id + '/move', 'patch', { version, status })
    const { tasks } = await a('plan')
    assert.equal(tasks.length, 2)
    const next = tasks.find((t) => t.id !== task.id)
    assert.equal(next.due_at, '2030-03-10T14:00:00.000Z')
    assert.equal(next.starts_on, '2030-03-09')
    assert.equal(next.checklist[0].done, false)
    const event = {
      title: 'Study',
      category: 'study',
      startsAt: dueAt,
      endsAt: '2030-03-09T16:00:00Z',
      count: 3,
      recurrence: 'daily',
      reminder: 15,
    }
    const { item } = await a('calendar', 'post', event, 201)
    await a(
      'calendar',
      'post',
      { ...event, startsAt: '2030-03-08T15:00:00Z', endsAt: '2030-03-08T16:00:00Z' },
      409
    )
    const { events } = await a('plan')
    assert.equal(events.length, 3)
    assert.equal(events[1].starts_at, next.due_at)
    await a('calendar/' + item.id, 'delete', { version: 1, series: true }, 204)
    assert.equal((await a('plan')).events.length, 0)
  })
}
