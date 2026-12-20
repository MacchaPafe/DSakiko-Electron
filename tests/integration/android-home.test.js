import { afterEach, expect, test, vi } from 'vitest'
import { homeCopy, localReplay, installHomeCopy } from '../../src/renderer/src/android/home-copy.js'
import { Performance } from '../../src/renderer/src/performance/interface.js'
import { compactIndex } from '../../src/renderer/src/android/stage-library.js'

const scene = { slots: [{ id: 'a', presentation: { model: { id: 'dress' } } }], background: null }
const guide = (n) => ({
  text: '手机阅读测试' + n,
  slotId: 'a',
  lineRef: { turnId: 't', messageId: 'm', partId: 'p', lineId: n },
  audio: null
})
const copy = {
  id: 'chat',
  title: '测试',
  characterIds: ['a'],
  mode: 'single-character',
  stage: scene,
  rows: [
    { turnId: 't', kind: 'user', id: 'u', text: '你好' },
    {
      turnId: 't',
      id: '1',
      partId: 'p',
      messageId: 'm',
      speakerId: 'a',
      text: '回复',
      audio: 'voice'
    }
  ],
  replays: [{ turnId: 't', scene, guides: [{ ...guide('1'), audio: { asset: { id: 'voice' } } }] }]
}
const index = { roles: [], images: [], models: [], scenes: [], pins: [], limit: 1 }

afterEach(() => vi.useRealTimers())

test('本机副本只读，未下载的声音与模型不阻止文字回放', () => {
  const local = homeCopy(index, copy)
  expect(local.admission.canGenerate).toBe(false)
  expect(local.chat.turns[0].messages[1].parts[0].lines[0]).toMatchObject({
    missingAudio: true,
    audio: null
  })
  const replay = localReplay(index, copy, { kind: 'turn', turnId: 't' })
  expect(replay.scene.slots[0].presentation).toBeNull()
  expect(replay.guides[0].audio).toBeNull()
  expect(copy.replays[0].guides[0].audio.asset.id).toBe('voice')
})

test('离线首屏与联网订阅共享展示回调，不复用离线增量基线', async () => {
  const network = { offline: true }
  let listener
  const client = {
    settings: {},
    setup: {},
    onboarding: {},
    characters: {},
    assets: {},
    performance: {},
    conversations: {
      listChats: vi.fn(async () => []),
      observe: vi.fn((_, fn) => {
        listener = fn
        return () => {}
      })
    }
  }
  installHomeCopy(
    client,
    { getSnapshot: () => ({ index }), history: { current: () => ({ chats: [copy] }) } },
    network
  )
  expect(await client.conversations.listChats()).toHaveLength(1)
  const updates = vi.fn()
  client.conversations.observe('chat', updates, { historyDeltas: true })
  const local = updates.mock.calls[0][0]
  expect(local.local).toBe(true)
  network.offline = false
  listener({ runtimeId: 'new' })
  expect(updates).toHaveBeenLastCalledWith({ runtimeId: 'new' })
  expect(await client.conversations.listChats()).toEqual([])
})

test('会话固定的文件不随标准缓存清除，解除后允许回收', () => {
  const images = [{ id: 'voice', file: { digest: 'a'.repeat(64), size: 80 } }]
  const kept = compactIndex({ ...index, images, historyFiles: ['file:voice'] }, true)
  expect(kept.images).toHaveLength(1)
  expect(compactIndex({ ...kept, historyFiles: [] }, true).images).toHaveLength(0)
})

function play() {
  vi.useFakeTimers()
  let push
  const getReplayMaterials = vi.fn(async () => ({
    scene,
    guides: [guide('1'), guide('2'), guide('3')]
  }))
  const player = new Performance({
    client: {
      performance: {
        observe: (id, fn) => {
          push = fn
          return () => {}
        }
      },
      conversations: { getReplayMaterials }
    },
    now: () => Date.now()
  })
  player.follow('seq')
  const current = (n) =>
    push({
      scene,
      current: { guideId: 'live' + n, guide: guide(n), durationMs: 1600, elapsedMs: 0 }
    })
  const update = (pending = [], active = 't') =>
    player.readStory(true, {
      chat: { id: 'chat', turns: [{ id: 't' }] },
      history: { hash: 'h' },
      synthesizingLines: pending,
      activeTurnId: active
    })
  const line = () => player.getSnapshot().progress.current.guide.lineRef.lineId
  return { player, update, current, line }
}

test('手机先补字再翻句，未完成的合成阻止越过，退出后跟随最新实时位置', async () => {
  const { player, current, update, line } = play()
  player.setReplayAuto(false)
  current('1')
  update(['2'])
  await vi.advanceTimersByTimeAsync(10)
  current('3')
  player.advanceReplay(true)
  expect(player.captionComplete()).toBe(true)
  player.advanceReplay(true)
  expect(line()).toBe('1')
  update()
  await vi.advanceTimersByTimeAsync(10)
  expect(line()).toBe('2')
  await vi.advanceTimersByTimeAsync(2500)
  expect(line()).toBe('2')
  player.readStory(false, null)
  expect(line()).toBe('3')
  player.close()
})

test('自动模式可点击推进，阅读记录期间不推进，重连订阅不影响本机回放', async () => {
  const { player, current, update, line } = play()
  update()
  current('1')
  await vi.advanceTimersByTimeAsync(10)
  player.advanceReplay(true)
  player.advanceReplay(true)
  expect(line()).toBe('2')
  player.setReadingLog(true)
  await vi.advanceTimersByTimeAsync(4000)
  player.follow('second', true)
  current('3')
  expect(line()).toBe('2')
  player.setReadingLog(false)
  await vi.advanceTimersByTimeAsync(1000)
  expect(line()).toBe('3')
  player.close()
})

test('提前读完后不会跳回电脑仍在播放的旧句，退出剧情才恢复实时位置', async () => {
  const { player, current, update, line } = play()
  update([], null)
  current('1')
  await vi.advanceTimersByTimeAsync(1)
  for (let i = 0; i < 6; i++) player.advanceReplay(true)
  expect(player.mode).toBe('live')
  expect(line()).toBe('3')
  current('2')
  expect(line()).toBe('3')
  player.readStory(false, null)
  expect(line()).toBe('2')
  player.close()
})

test('离线截断标记只跟随当前会话，完整记录不提示', () => {
  expect(homeCopy(index, { ...copy, truncated: true }).truncated).toBe(true)
  expect(homeCopy(index, copy).truncated).toBe(false)
})
