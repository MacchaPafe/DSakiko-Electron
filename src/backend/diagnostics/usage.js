/**
 * 协议级 Token 与缓存用量归一化。
 * 严格依赖原始响应字段确认 cacheReported，避免将 SDK 为缺失字段填充的 0 误报为 0% 命中率。
 */

function nonNegativeInt(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : null
}

function readSafetyTokens(usage) {
  const value =
    usage?.completion_tokens_details?.safety_tokens ?? usage?.output_tokens_details?.safety_tokens
  return Number.isSafeInteger(value) && value >= 0 ? value : null
}

function pickRawUsage(response, rawBody) {
  if (response?.usage?.raw && typeof response.usage.raw === 'object') return response.usage.raw
  if (rawBody && typeof rawBody === 'object') {
    if (rawBody.usage && typeof rawBody.usage === 'object') return rawBody.usage
    if (rawBody.usageMetadata && typeof rawBody.usageMetadata === 'object')
      return rawBody.usageMetadata
  }
  return null
}

/**
 * 从各协议原始用量与 SDK 归一化用量中提取诊断 Step 统计。
 * @param {object} params 采集参数。
 * @param {object | null} [params.response] AI SDK generateText 响应对象。
 * @param {object | null} [params.rawBody] 底层 HTTP 响应解析后的 JSON 正文。
 * @param {string} [params.protocol] 协议标识（chat-completions / responses / anthropic-messages / google-generative-ai）。
 * @param {string} [params.provider] 厂商标识。
 * @returns {{
 *   inputTokens: number | null,
 *   outputTokens: number | null,
 *   reasoningTokens: number | null,
 *   safetyTokens: number | null,
 *   cacheReadTokens: number | null,
 *   cacheWriteTokens: number | null,
 *   cacheHitRate: number | null,
 *   cacheReported: boolean
 * }} 规范化后的用量统计。
 */
export function extractDiagnosticUsage({
  response = null,
  rawBody = null,
  protocol = '',
  provider = ''
} = {}) {
  const sdkUsage = response?.usage ?? null
  const raw = pickRawUsage(response, rawBody)

  let inputTokens = nonNegativeInt(sdkUsage?.inputTokens)
  let outputTokens = nonNegativeInt(sdkUsage?.outputTokens)
  const reasoningTokens =
    nonNegativeInt(sdkUsage?.outputTokenDetails?.reasoningTokens) ??
    nonNegativeInt(sdkUsage?.reasoningTokens) ??
    nonNegativeInt(raw?.completion_tokens_details?.reasoning_tokens) ??
    nonNegativeInt(raw?.output_tokens_details?.reasoning_tokens) ??
    null

  // 部分 SDK 的 raw 会丢弃扩展字段，非流式请求还可从原始响应核对。审核已计入输出。
  const safetyTokens = readSafetyTokens(raw) ?? readSafetyTokens(rawBody?.usage)

  let cacheReadTokens = null
  let cacheWriteTokens = null

  if (raw && typeof raw === 'object') {
    if (protocol === 'anthropic-messages') {
      const read = nonNegativeInt(raw.cache_read_input_tokens)
      const write = nonNegativeInt(raw.cache_creation_input_tokens)
      cacheReadTokens = read
      cacheWriteTokens = write
      // Anthropic 的 raw.input_tokens 仅包含未缓存部分；当 SDK 归一化总量缺失时需加回读写缓存数。
      if (inputTokens === null) {
        const uncached = nonNegativeInt(raw.input_tokens)
        if (uncached !== null) {
          inputTokens = uncached + (read ?? 0) + (write ?? 0)
        }
      }
      if (outputTokens === null) outputTokens = nonNegativeInt(raw.output_tokens)
    } else if (protocol === 'google-generative-ai') {
      const meta =
        raw.usageMetadata && typeof raw.usageMetadata === 'object' ? raw.usageMetadata : raw
      cacheReadTokens = nonNegativeInt(meta.cachedContentTokenCount)
      if (inputTokens === null) inputTokens = nonNegativeInt(meta.promptTokenCount)
      if (outputTokens === null) outputTokens = nonNegativeInt(meta.candidatesTokenCount)
    } else if (protocol === 'responses') {
      cacheReadTokens =
        nonNegativeInt(raw.input_tokens_details?.cached_tokens) ??
        nonNegativeInt(raw.prompt_tokens_details?.cached_tokens)
      if (inputTokens === null) {
        inputTokens = nonNegativeInt(raw.input_tokens) ?? nonNegativeInt(raw.prompt_tokens)
      }
      if (outputTokens === null) {
        outputTokens = nonNegativeInt(raw.output_tokens) ?? nonNegativeInt(raw.completion_tokens)
      }
    } else if (provider === 'deepseek') {
      const hit =
        nonNegativeInt(raw.prompt_cache_hit_tokens) ??
        nonNegativeInt(raw.prompt_tokens_details?.cached_tokens)
      const miss = nonNegativeInt(raw.prompt_cache_miss_tokens)
      cacheReadTokens = hit
      if (inputTokens === null) {
        inputTokens =
          nonNegativeInt(raw.prompt_tokens) ?? (hit !== null && miss !== null ? hit + miss : null)
      }
      if (outputTokens === null) outputTokens = nonNegativeInt(raw.completion_tokens)
    } else {
      // chat-completions 及通用 OpenAI 兼容端点：仅识别有明确语义的原始字段。
      cacheReadTokens =
        nonNegativeInt(raw.prompt_tokens_details?.cached_tokens) ??
        nonNegativeInt(raw.input_tokens_details?.cached_tokens) ??
        nonNegativeInt(raw.prompt_cache_hit_tokens)
      if (inputTokens === null) {
        inputTokens = nonNegativeInt(raw.prompt_tokens) ?? nonNegativeInt(raw.input_tokens)
      }
      if (outputTokens === null) {
        outputTokens = nonNegativeInt(raw.completion_tokens) ?? nonNegativeInt(raw.output_tokens)
      }
    }
  }

  const cacheReported = cacheReadTokens !== null
  let cacheHitRate = null
  if (
    cacheReported &&
    inputTokens !== null &&
    inputTokens > 0 &&
    cacheReadTokens >= 0 &&
    cacheReadTokens <= inputTokens
  ) {
    cacheHitRate = cacheReadTokens / inputTokens
  }

  return {
    inputTokens,
    outputTokens,
    reasoningTokens,
    safetyTokens,
    cacheReadTokens,
    cacheWriteTokens,
    cacheHitRate,
    cacheReported
  }
}
