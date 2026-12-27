// 与 Python expression_policy 的语义候选顺序保持一致；这里只用于自动回退。
const expressions = {
  idle: ['idle', 'exp_idle01', 'exp_idle02', 'exp_idle03'],
  serious: ['serious', 'exp_serious01', 'exp_serious02', 'exp_idle01'],
  happiness: ['exp_smile02', 'exp_smile01', 'exp_bsmile01', 'exp_kime01', 'exp_idle01'],
  like: ['exp_smile02', 'exp_shy01', 'exp_bsmile01', 'exp_smile01', 'exp_kime01', 'exp_idle01'],
  sadness: [
    'exp_sad01',
    'exp_sad02',
    'exp_cry01',
    'exp_cry02',
    'exp_pale01',
    'exp_serious01',
    'exp_idle01'
  ],
  anger: [
    'exp_angry01',
    'exp_angry02',
    'exp_hatred01',
    'exp_upset01',
    'exp_serious02',
    'exp_serious01',
    'exp_idle01'
  ],
  disgust: [
    'exp_upset01',
    'exp_sneer01',
    'exp_smirk01',
    'exp_serious02',
    'exp_angry01',
    'exp_sad01',
    'exp_idle01'
  ],
  surprise: [
    'exp_surprised01',
    'exp_surprised02',
    'exp_amazed01',
    'exp_pale01',
    'exp_upset01',
    'exp_idle01'
  ],
  fear: [
    'exp_pale01',
    'exp_dispair01',
    'exp_surprised01',
    'exp_cry01',
    'exp_sad01',
    'exp_serious01',
    'exp_idle01'
  ],
  text_generating: ['exp_thinking01', 'exp_thinking02', 'exp_serious01', 'exp_idle01']
}
const legacyEmotions = ['happiness', 'sadness', 'anger', 'disgust', 'like', 'surprise', 'fear']
const activityGroups = {
  idle: 'idle_motion',
  thinking: 'text_generating',
  'voice-input': 'talking_motion'
}

// 原始包可能只有 Default 组；沿用 Python 标准情绪组的主要动作词。
const theatreMotionNames = {
  happiness: ['smile', 'kime', 'wink'],
  like: ['smile', 'kime', 'wink'],
  anger: ['angry'],
  sadness: ['sad', 'cry'],
  disgust: ['denial', 'confrict'],
  surprise: ['surprised', 'question'],
  fear: ['nervous'],
  text_generating: ['thinking', 'check']
}

// 只允许纯编号变体，避免相似前缀碰巧命中另一种手势。
function numberedVariant(entries, requested, safe) {
  const family = typeof requested === 'string' && requested.match(/^(.+?)([0-9]+)$/u)
  if (!family) return null
  return (
    Object.keys(entries ?? {})
      .filter((id) => id.replace(/[0-9]+$/u, '') === family[1] && id !== family[1] && safe(id))
      .sort()[0] ?? null
  )
}

function variant(catalog, id, direction) {
  const variants = catalog.motions?.[id]?.variants
  return variants?.[direction] ?? variants?.[''] ?? variants?.C
}

/** @param {object} catalog 当前服装目录。 @returns {import('../../shared/contracts/presentation.js').LocalStageMotions} 单人窗口可独立播放的正面动作。 */
export function localStageMotions(catalog) {
  const reserved = new Set(
    Object.values(catalog.states ?? {}).flatMap((state) => [state.on?.motion, state.off?.motion])
  )
  function candidates(group) {
    for (const key of [group + '_C', group]) {
      const result = []
      for (const id of catalog.groups?.[key] ?? []) {
        const variants = catalog.motions?.[id]?.variants
        const motion = variants?.C ?? variants?.['']
        if (!motion || reserved.has(id) || catalog.stateEffects?.motions?.[id]?.length) continue
        // 旧包有时把摘面具编入登场组，却没有配套的状态标注。
        const filename = motion.member.split('/').at(-1)
        if (/mask[_-]?(?:on|off)|(?:put[_-]?on|take[_-]?off)[_-]?mask/i.test(id + ' ' + filename))
          continue
        result.push({ id, ...motion })
      }
      if (result.length) return result
    }
    return []
  }
  const idleMotion = candidates('idle_motion')[0] ?? null
  const expressionId = expressions.idle.find(
    (id) => catalog.expressions?.[id] && !catalog.stateEffects?.expressions?.[id]?.length
  )
  return {
    idleMotion,
    expression: expressionId
      ? { id: expressionId, member: catalog.expressions[expressionId].member }
      : null,
    entrance: candidates('change_character'),
    listening: candidates('talking_motion'),
    idleGestures: candidates('IDLE').filter((motion) => motion.member !== idleMotion?.member)
  }
}

/** @param {import('../characters/model-catalog.js').ModelCatalog} catalog 模型目录。 @param {import('../../shared/contracts/presentation.js').ResolvedPerformance} plan 首个动作的解析结果。 @param {string} direction 当前方向。 @returns {import('../../shared/contracts/presentation.js').ResolvedMotion|null} 可安全重复的动作。 */
export function resolveFollowUpMotion(catalog, plan, direction) {
  const primary = plan.motion
  // 长句保持轻微交流姿态，不在句中重复点头。
  if (plan.group === 'neutral') return null
  const stateMotions = new Set(
    Object.values(catalog.states ?? {}).flatMap((state) => [state.on?.motion, state.off?.motion])
  )
  // 状态动作只走自己的计划与结算；补播动作不应再次触发面具等状态变更。
  const canRepeat = (id) => !stateMotions.has(id) && !catalog.stateEffects?.motions?.[id]?.length
  if (plan.version === 'v2') {
    const ids = [
      ...(catalog.groups?.[plan.group + '_' + direction] ?? []),
      ...(catalog.groups?.[plan.group] ?? [])
    ]
    for (const id of ids) {
      if (!canRepeat(id)) continue
      const candidate = variant(catalog, id, direction)
      if (candidate?.durationMs && candidate.member !== primary?.member) return { id, ...candidate }
    }
  }
  return primary && canRepeat(primary.id) ? primary : null
}

// 只为核对过的 V3 动作名补充语境。不同角色的手势不同，但都能配合自然表情。
function neutralGesture({ version, text, idle, nod, safeMotion, fresh, previousId }) {
  const available = (id) => version === 'v3' && safeMotion(id)
  const check = available('mtn_check01') && 'mtn_check01'
  const serious = available('mtn_serious01') && 'mtn_serious01'
  const usable = (id) => id && id !== previousId && fresh(id)
  const line = (text ?? '').trim()
  if (/[?？][」』”’"')）]*$/u.test(line)) {
    if (available('mtn_question01') && usable('mtn_question01')) return 'mtn_question01'
  } else if (
    /^(?:嗯+|好(?:的)?|对|是的|明白了|知道了|うん|はい|そうだね|わかった|ok|yes)(?:[，。、,！!.\s…]|$)/iu.test(
      line
    ) &&
    usable(nod)
  ) {
    return nod
  }

  // 台词之间穿插停顿。只剩点头的老模型也不要紧接着换另一种点头。
  const cycle = [check, idle, serious].filter(Boolean)
  if (!check && !serious && nod) cycle.unshift(nod)
  const start = cycle.findIndex((id) => !fresh(id)) + 1
  const ordered = [...cycle.slice(start), ...cycle.slice(0, start)]
  return ordered.find(usable) || ordered.find(fresh) || idle || ordered[0]
}

/**
 * 按实际目标模型解析演出，两个通道独立回退，不覆盖历史选择。
 * @param {import('../characters/model-catalog.js').ModelCatalog | object} catalog 实际目标模型目录。
 * @param {import('../../shared/contracts/presentation.js').PerformanceSelection | null} selection 原始选择。
 * @param {string | null} emotion 台词情绪。
 * @param {{direction?: 'C' | 'L' | 'R', theatre?: boolean, replay?:boolean, previousMotion?:string, previousId?:string, text?:string, activity?: 'idle' | 'thinking' | 'voice-input' | null}} options 宿主方向和运行状态。
 * @returns {import('../../shared/contracts/presentation.js').ResolvedPerformance} 可执行的包内资源与回退说明。
 */
export function resolvePerformance(
  catalog,
  selection,
  emotion,
  {
    direction = 'C',
    activity = null,
    theatre = false,
    replay = false,
    previousMotion,
    previousId,
    text = ''
  } = {}
) {
  const normalized = String(emotion ?? '')
    .trim()
    .toLowerCase()
  const emotionGroup =
    legacyEmotions[Number(normalized.match(/^label_([0-6])$/u)?.[1])] ?? normalized
  // 无情绪的旧记录没有可靠的替代表演，实时生成仍按原有默认组处理。
  const fallbackGroup = replay ? 'idle' : 'happiness'
  const group =
    activityGroups[activity] ??
    (legacyEmotions.includes(emotionGroup) || emotionGroup === 'neutral'
      ? emotionGroup
      : fallbackGroup)
  const result = {
    version: catalog.version ?? null,
    group,
    motion: null,
    expression: null,
    fallbackReasons: []
  }
  // v2 动作自带面部曲线，普通台词忽略历史 v3 的两项显式选择。
  const explicit = catalog.version === 'v3' && !activity
  const inward = theatre && direction !== 'C'
  const singleIdle =
    catalog.version === 'v3' && !theatre && (activity === 'thinking' || activity === 'idle')
  function playable(id) {
    if (inward) return catalog.motions?.[id]?.variants?.[direction]
    return variant(catalog, id, direction)
  }
  let motion = explicit && playable(selection?.motion) ? selection.motion : null
  if (singleIdle) {
    const unsafe = new Set(
      Object.values(catalog.states ?? {}).flatMap((state) => [state.on?.motion, state.off?.motion])
    )
    function candidates(name) {
      for (const key of [name + '_' + direction, name]) {
        const pool = []
        for (const id of catalog.groups?.[key] ?? []) {
          const variants = catalog.motions?.[id]?.variants
          const target = variants?.[direction] ?? variants?.['']
          if (target && !unsafe.has(id) && !catalog.stateEffects?.motions?.[id]?.length)
            pool.push({ id, ...target })
        }
        if (pool.length) return pool
      }
      return []
    }
    const idle = candidates('idle_motion')
    result.idleMotion = idle[0] ?? null
    const basic = new Set(idle.map((item) => item.member))
    const thinking =
      activity === 'thinking'
        ? candidates('text_generating').filter((item) => !basic.has(item.member))
        : []
    if (thinking.length) {
      result.thinkingMotions = thinking
      result.motion = thinking[0]
    } else {
      result.group = 'idle_motion'
      result.motion = result.idleMotion
    }
  } else if (!motion) {
    if (explicit && selection?.motion && selection.motion !== 'auto')
      result.fallbackReasons.push('motion_unavailable')
    const stateMotions = new Set(
      Object.values(catalog.states ?? {}).flatMap((state) => [state.on?.motion, state.off?.motion])
    )
    function safeMotion(id) {
      if (stateMotions.has(id) || !playable(id)) return false
      if (!replay && group !== 'neutral') return true
      if (catalog.stateEffects?.motions?.[id]?.length) return false
      return !/mask[_-]?(?:on|off)|(?:put[_-]?on|take[_-]?off)[_-]?mask/i.test(
        id + ' ' + playable(id).member
      )
    }
    const sibling =
      replay && explicit && numberedVariant(catalog.motions, selection?.motion, safeMotion)
    const ids = Object.keys(catalog.motions ?? {})
    // talking_motion 也可能包含唱歌和演奏，自动交流只能使用无状态的轻动作。
    if (group === 'neutral') {
      const named = (pattern) =>
        ids.filter((id) => {
          const file = playable(id)?.member.split('/').at(-1) ?? ''
          // 原始包的 Default 里也可能混入 exp_idle01 等表情文件。
          if (/^exp_/iu.test(file) || /^exp_/iu.test(id)) return false
          return pattern.test(id) || pattern.test(file)
        })
      const authored = [
        ...(catalog.groups?.['neutral_' + direction] ?? []),
        ...(catalog.groups?.neutral ?? [])
      ].filter(safeMotion)
      const nod = safeMotion('mtn_nod01')
        ? 'mtn_nod01'
        : named(/(?:^|[_-])nod[0-9]*(?:[_.-]|$)/iu).find(safeMotion)
      const idle = [
        ...(catalog.groups?.['idle_motion_' + direction] ?? []),
        ...(catalog.groups?.idle_motion ?? []),
        ...named(/(?:^|[_-])idle[0-9]*(?:[_.-]|$)/iu)
      ].find(safeMotion)
      const fresh = (id) => playable(id).member !== previousMotion
      motion =
        sibling ||
        authored.find(fresh) ||
        neutralGesture({
          version: catalog.version,
          text,
          idle,
          nod,
          safeMotion,
          fresh,
          previousId
        }) ||
        authored[0]
      if (motion && motion === idle) result.group = 'idle'
    } else {
      const pools = [
        sibling && [sibling],
        catalog.groups?.[group + '_' + direction],
        catalog.groups?.[group],
        theatre &&
          catalog.groups?.Default &&
          ids.filter((id) => {
            const words = id.toLowerCase().split(/[^a-z]+/u)
            return theatreMotionNames[group]?.some((word) => words.includes(word))
          }),
        catalog.groups?.['idle_motion_' + direction],
        catalog.groups?.idle_motion,
        catalog.groups?.IDLE
      ]
      // 原始 V3 包常把所有文件放在 Default；用逻辑名识别基础待机。
      if (theatre || replay) pools.push(ids.filter((id) => /(?:^|_)idle[0-9]*(?:_|$)/iu.test(id)))
      if (!replay && (!theatre || (catalog.version === 'v2' && activity !== 'idle')))
        pools.push(ids)

      for (const pool of pools) {
        if (!pool) continue
        motion = pool.find(safeMotion)
        if (motion) break
      }
    }
  }
  if (motion) result.motion = { id: motion, ...playable(motion) }
  if (catalog.version === 'v3') {
    let expression =
      explicit && catalog.expressions?.[selection?.expression] ? selection.expression : null
    if (!expression) {
      if (explicit && selection?.expression && selection.expression !== 'auto')
        result.fallbackReasons.push('expression_unavailable')
      const safeExpression = (id) =>
        catalog.expressions?.[id] &&
        ((!replay && group !== 'neutral') || !catalog.stateEffects?.expressions?.[id]?.length)
      expression =
        (replay &&
          explicit &&
          numberedVariant(catalog.expressions, selection?.expression, safeExpression)) ||
        [...(expressions[result.group] ?? []), ...expressions.idle].find(safeExpression)
    }
    if (expression)
      result.expression = { id: expression, member: catalog.expressions[expression].member }
  }
  return result
}
