import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { posix, win32 } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { Notice } from './launcher.mjs';
import { childProvider, validProfileName } from './team-policy.mjs';

const ENV = 'MGWP_PASEO_BINDING';
const WORKER = 'MGWP_PASEO_WORKER';
const MAX_BINDINGS = 256;
const identifier = value => typeof value === 'string' && /^[\w.:-]{1,256}$/.test(value);
const validKey = value => typeof value === 'string' && value.length > 0 && value.trim() === value &&
  !/[\x00-\x1f\x7f]/.test(value);
const modelId = value => validKey(value) && value.length <= 256 && !/[\p{C}\p{Zl}\p{Zp}]/u.test(value);
const isWorker = config => config?.env?.[WORKER] === '1' || !!config?.parentAgentId ||
  !!config?.labels?.['paseo.parent-agent-id'];
const blocked = tools => !Array.isArray(tools) || tools.some(name =>
  typeof name !== 'string' || name === '*' || /(?:^|[.:/_-])create_agent$/i.test(name));

function directory(path) {
  if (typeof path !== 'string' || /[\x00-\x1f]/.test(path)) return null;
  if (/^[a-z]:[\\/]/i.test(path))
    return win32.normalize(path).toLowerCase().replace(/\\$/, '');
  if (posix.isAbsolute(path)) return posix.normalize(path).replace(/\/$/, '') || '/';
  return null;
}

// 훅이 같은 세션의 시작 환경을 다시 계산해도 토큰은 바뀌지 않는다.
export function bindPaseo(server) {
  const entries = new Map();
  const seed = randomBytes(32);
  const removers = [];
  let closed = false;

  function remove(id) {
    const entry = entries.get(id);
    entries.delete(id);
    entry?.lifetime.abort();
  }
  function close() {
    if (closed) return;
    closed = true;
    seed.fill(0);
    for (const id of entries.keys()) remove(id);
    for (const off of removers.splice(0)) {
      try { off?.(); } catch { /* 종료된 서버에서도 나머지 훅을 해제한다. */ }
    }
  }
  function forSession(config) {
    const token = config?.env?.[ENV];
    if (closed || isWorker(config) || !token || (config.provider != null && config.provider !== 'mgwp')) return null;
    for (const [id, entry] of entries) {
      if (entry.token !== token) continue;
      if (config.agentId != null && config.agentId !== id) return null;
      if (config.workspaceId != null && config.workspaceId !== entry.workspaceId) return null;
      return entry.path === directory(config.cwd) ? entry.client : null;
    }
    return null;
  }
  async function open({ request }, context) {
    if (closed || request?.purpose !== 'interactive') return;
    const { agentId, workspaceId, cwd, env } = request;
    if (!identifier(agentId)) return;
    // A worker can still read approved project files and answer its parent.
    // Never issue it the SDK binding that can create or resume other agents.
    if (request.provider === 'mgwp' && isWorker(request)) {
      remove(agentId);
      const workerEnv = { ...env, [WORKER]: '1' };
      delete workerEnv[ENV];
      return { ...request, env: workerEnv };
    }
    const path = directory(cwd);
    const paseo = context?.paseo;
    if (request.provider !== 'mgwp' || !validKey(workspaceId) || !path ||
        !env || !paseo?.config?.get || !paseo.workspaces?.ref ||
        blocked(request.capabilities?.disabledTools ?? [])) {
      remove(agentId);
      return;
    }
    let entry = entries.get(agentId);
    if (entry?.path !== path || entry.workspaceId !== workspaceId) {
      remove(agentId);
      if (entries.size >= MAX_BINDINGS) remove(entries.keys().next().value);
      const token = createHmac('sha256', seed).update(JSON.stringify([agentId, workspaceId, path])).digest('hex');
      entry = { token, path, workspaceId, lifetime: new AbortController() };
    }
    entries.delete(agentId);
    entries.set(agentId, entry);
    entry.client = createPaseoClient({ paseo, agentId, workspaceId, cwd }, { lifetime: entry.lifetime.signal });
    return { ...request, env: { ...env, [ENV]: entry.token } };
  }
  if (typeof server?.addHook === 'function') {
    try {
      removers.push(server.addHook('agent.close.after', async ({ agent }) => {
        if (agent?.provider === 'mgwp') remove(agent.id);
      }));
    } catch { /* 세션 종료 신호와 close()로도 취소할 수 있다. */ }
    try { removers.push(server.addHook('agent.open.before', open)); }
    catch { close(); }
  }
  return { forSession, isWorker, close };
}

// 데몬 객체나 그 하위 참조를 보관하지 않는다. 옵션은 JSON 값만 복사한다.
function copyJson(value, depth = 0) {
  if (value === null || ['string', 'boolean'].includes(typeof value) || Number.isFinite(value)) return value;
  if (depth > 32 || typeof value !== 'object') throw new TypeError();
  if (Array.isArray(value)) return Object.freeze(value.map(v => copyJson(v, depth + 1)));
  if (Object.getPrototypeOf(value) !== Object.prototype) throw new TypeError();
  const out = {};
  for (const [key, v] of Object.entries(value)) {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new TypeError();
    out[key] = copyJson(v, depth + 1);
  }
  return Object.freeze(out);
}

function selectProfiles(rows) {
  const ids = new Set(), duplicates = new Set(), byName = new Map();
  for (const row of rows) {
    if (ids.has(row?.id)) duplicates.add(row?.id);
    ids.add(row?.id);
    if (validProfileName(row?.name))
      byName.set(row.name, byName.has(row.name) ? null : row);
  }
  const result = [];
  for (const row of byName.values()) {
    if (!row || duplicates.has(row.id)) continue;
    const { id, name, provider, model, modeId, thinkingOptionId, systemPrompt, options = row.featureValues } = row;
    if (!validKey(id) || !childProvider(provider) ||
        (model !== undefined && !modelId(model)) || (modeId !== undefined && !identifier(modeId)) ||
        (thinkingOptionId !== undefined && !identifier(thinkingOptionId)) ||
        (systemPrompt !== undefined && typeof systemPrompt !== 'string') ||
        (options !== undefined && (!options || typeof options !== 'object' || Array.isArray(options)))) continue;
    const profile = { id, name, provider, model, modeId };
    if (thinkingOptionId !== undefined) profile.thinkingOptionId = thinkingOptionId;
    if (systemPrompt !== undefined) profile.systemPrompt = systemPrompt;
    if (options !== undefined) {
      try { profile.options = copyJson(options); } catch { continue; }
    }
    if (typeof row.notes === 'string') profile.notes = row.notes.trim();
    result.push(Object.freeze(profile));
  }
  return result;
}

const canceled = () => new Notice('Paseo 팀 작업을 중단했습니다.');
const expired = () => new Notice('Paseo 응답 제한 시간이 지났습니다.');
class PreflightError extends Notice {}
const invalid = () => new PreflightError('작업 폴더 또는 자식 에이전트 설정이 일치하지 않아 전송하지 않았습니다.');
const duration = (value, fallback) =>
  Number.isSafeInteger(value) && value > 0 && value <= 2147483647 ? value : fallback;

// SDK 대기는 AbortSignal을 받지 않는다. 늦은 응답은 소비하되 다음 단계로 진행하지 않는다.
function deadline(parent, ms) {
  const timer = new AbortController();
  const signal = AbortSignal.any([parent, timer.signal]);
  const until = Date.now() + ms;
  const handle = setTimeout(() => timer.abort(), ms);
  function check() {
    if (parent.aborted) throw canceled();
    if (Date.now() >= until) timer.abort();
    if (signal.aborted) throw expired();
  }
  async function call(fn) {
    check();
    let abort;
    const interrupted = new Promise((_, reject) => {
      abort = () => reject(parent.aborted ? canceled() : expired());
      signal.addEventListener('abort', abort, { once: true });
    });
    try {
      const result = await Promise.race([interrupted, Promise.resolve().then(() => { check(); return fn(); })]);
      check();
      return result;
    } finally { signal.removeEventListener('abort', abort); }
  }
  return {
    signal, call, check, expire: () => timer.abort(), remaining: () => Math.max(1, until - Date.now()),
    close: () => clearTimeout(handle)
  };
}

const permission = a => a.pendingPermissions?.length > 0 || a.attentionReason === 'permission';
const busy = a => a.activeTurn || a.nextTurnPending || a.waitingOn > 0 || a.backgroundWork?.runningCount > 0;
const quiet = a => !busy(a) && !permission(a) && !a.lastError && a.attentionReason !== 'error';
const idle = a => a.status === 'idle' && quiet(a);
// A daemon restart can close a persistent child. Looking at its history must
// not reopen it. Only the approved send can resume that same child.
const resumable = a => idle(a) || (a.status === 'closed' && quiet(a) &&
  childProvider(a.provider) && a.persistence?.provider === a.provider && validKey(a.persistence.sessionId));
const validId = id => identifier(id) && /^[a-z0-9]/i.test(id);
const queueEmpty = q => q?.held === false && Array.isArray(q.items) && q.items.length === 0;

// 최신 턴 안에서만 사용자 입력과 답변을 연결한다. 원문은 호출자에게 넘기지 않는다.
async function latestTurn(ref, messageId, limit, { active = false, answer, legacyId = false, prior = false } = {}) {
  const page = await limit.call(() => ref.child.timeline.refetch({
    direction: 'tail', limit: 1, wholeTurns: true
  }));
  if (page?.agentId !== ref.id || page.error || page.gap || page.hasNewer || page.staleCursor ||
      page.reset || !ref.matches(page.agent) || !Array.isArray(page.entries)) return null;
  const entries = page.entries;
  const users = entries.filter(e => e.item?.type === 'user_message');
  const sent = users[0];
  if (users.length !== 1 || !validKey(sent.turnId) ||
      (sent.item.clientMessageId ?? (legacyId ? sent.item.messageId : undefined)) !== messageId ||
      entries.some(e => e.turnId !== sent.turnId || (e.provider && e.provider !== page.agent.provider))) return null;
  if (active) {
    return page.agent.activeTurn?.turnId === sent.turnId && !page.agent.nextTurnPending ? sent.turnId : null;
  }
  if (!(prior ? resumable : idle)(page.agent) || entries.some(e => ['error', 'turn_failed', 'turn_canceled', 'provider_switch'].includes(e.item?.type) ||
      (e.item?.type === 'notification' && e.item.level === 'error'))) return null;
  const reply = entries.findLast(e => e.item?.type !== 'notification' && e.item?.type !== 'plugin');
  if (reply?.item?.type !== 'assistant_message' || entries.indexOf(reply) <= entries.indexOf(sent) || typeof reply.item.text !== 'string' ||
      !reply.item.text.trim() || (answer !== undefined && reply.item.text !== answer)) return null;
  return sent.turnId;
}

// reload는 세션 전체에 영향을 준다. 소유 관계와 현재 실행 중인 메시지를 모두 확인한다.
async function interrupt(ref, messageId, ms) {
  const limit = deadline(new AbortController().signal, ms);
  try {
    const { child, matches } = ref;
    const before = (await limit.call(() => child.refresh()))?.agent;
    if (!matches(before)) return false;
    const queue = await limit.call(() => child.queue.list());
    if (queue.items.some(item => item.id === messageId && item.state === 'queued')) {
      const receipt = await limit.call(() => child.queue.withdraw(messageId));
      return receipt?.withdrawn === true && receipt.item?.id === messageId;
    }
    if (!queueEmpty(queue) || !before.activeTurn?.turnId || before.nextTurnPending) return false;
    const expectedTurn = before.activeTurn.turnId;
    const lastInput = before.lastUserMessageAt;
    const turn = await latestTurn(ref, messageId, limit, { active: true });
    if (!turn || turn !== expectedTurn) return false;
    const current = (await limit.call(() => child.refresh()))?.agent;
    if (!matches(current) || current.activeTurn?.turnId !== turn || current.nextTurnPending ||
        current.lastUserMessageAt !== lastInput) return false;
    const after = (await limit.call(() => child.reload()))?.agent;
    return matches(after) && !busy(after) && !permission(after) && (after.status === 'idle' || after.status === 'closed');
  } catch { return false; }
  finally { limit.close(); }
}

export function createPaseoClient({ paseo, agentId, workspaceId, cwd }, options = {}) {
  const identity = Object.freeze({ agentId, workspaceId });
  const path = directory(cwd);
  const issued = new WeakSet();
  const uncertain = new Set();
  const inFlight = new Set();
  const timeout = duration(options.timeoutMs, 15 * 60_000);
  const poll = duration(options.pollMs, 1000);
  const stopTimeout = duration(options.stopTimeoutMs, 3000);
  const lifetime = options.lifetime ?? new AbortController().signal;
  const parentSignal = signal => signal ? AbortSignal.any([signal, lifetime]) : lifetime;

  function reference(child, id, profile) {
    if (!validId(id) || id === agentId || child?.id !== id) throw invalid();
    function matches(a) {
      if (!a || child.id !== id || a.id !== id || a.workspaceId !== workspaceId || directory(a.cwd) !== path ||
          a.labels?.['paseo.parent-agent-id'] !== agentId || a.archivedAt ||
          a.provider !== profile.provider || (profile.model !== undefined && a.model !== profile.model) ||
          (profile.modeId !== undefined && a.currentModeId !== profile.modeId)) return false;
      const server = a.labels['paseo.parent-server-id'];
      if (server !== undefined && server !== child.address?.serverId) return false;
      if (child.address?.agentId != null && child.address.agentId !== id) return false;
      return !profile.thinkingOptionId || [a.thinkingOptionId, a.effectiveThinkingOptionId]
        .every(level => level == null || level === profile.thinkingOptionId);
    }
    return { child, id, matches };
  }

  async function checkWorkspace(workspace, limit) {
    const w = await limit.call(() => workspace.refresh());
    if (!path || !validKey(workspaceId) || w?.id !== workspaceId || w.archivingAt ||
        directory(w.workspaceDirectory) !== path) throw invalid();
  }

  async function checkProfile(profile, limit) {
    const { config } = await limit.call(() => paseo.config.get());
    const current = selectProfiles(config.agentProfiles ?? []).find(row => row.id === profile.id);
    if (!isDeepStrictEqual(profile, current)) throw invalid();
  }

  async function reusable(ref, previous, limit, snapshot) {
    const a = snapshot ?? (await limit.call(() => ref.child.refresh()))?.agent;
    if (!ref.matches(a) || !resumable(a) || uncertain.has(ref.id)) return null;
    if (!queueEmpty(await limit.call(() => ref.child.queue.list()))) return null;
    return latestTurn(ref, previous, limit, { prior: true });
  }

  async function inspectChild({ agentId: id, messageId, profile, signal }) {
    const unavailable = { status: 'unavailable', canFollowup: false };
    if (!issued.has(profile) || !validId(id) || id === agentId || !validId(messageId)) return unavailable;
    const parent = parentSignal(signal);
    const limit = deadline(parent, Math.min(timeout, 15000));
    try {
      await checkWorkspace(paseo.workspaces.ref(workspaceId), limit);
      await checkProfile(profile, limit);
      const ref = reference(paseo.agents.ref(id), id, profile);
      const a = (await limit.call(() => ref.child.refresh()))?.agent;
      if (!ref.matches(a) || (a.status === 'closed' && !resumable(a))) return unavailable;
      if (permission(a)) return { status: 'permission', canFollowup: false };
      if (busy(a) || ['initializing', 'running'].includes(a.status) || inFlight.has(id))
        return { status: 'running', canFollowup: false };
      // A queued task can start later even when the agent snapshot reports idle.
      if (!queueEmpty(await limit.call(() => ref.child.queue.list())))
        return { status: 'running', canFollowup: false };
      if (a.status === 'error' || a.lastError || a.attentionReason === 'error')
        return { status: 'failed', canFollowup: false };
      if (!resumable(a)) return unavailable;
      const turn = await latestTurn(ref, messageId, limit, { prior: true });
      return { status: a.status, canFollowup: Boolean(turn) && !inFlight.has(id) };
    } catch {
      if (parent.aborted) throw canceled();
      return unavailable;
    } finally { limit.close(); }
  }

  async function workspaceAgents(signal) {
    if (!path || !validKey(workspaceId) || !paseo.agents?.list) return null;
    const parent = parentSignal(signal);
    const limit = deadline(parent, Math.min(timeout, 15000));
    const rows = new Map(), cursors = new Set();
    try {
      await checkWorkspace(paseo.workspaces.ref(workspaceId), limit);
      let cursor;
      do {
        const page = await limit.call(() => paseo.agents.list({
          scope: 'active', filter: { workspaceId, cwd, includeArchived: false },
          order: 'updated_at', page: { limit: 50, ...(cursor ? { cursor } : {}) }
        }));
        for (const { agent: a } of page.entries) {
          if (!validId(a?.id) || a.id === agentId || !identifier(a.provider) ||
              a.workspaceId !== workspaceId || directory(a.cwd) !== path ||
              a.archivedAt || a.internal || a.background || !['running', 'initializing', 'idle'].includes(a.status)) continue;
          if (!permission(a) && a.status === 'idle' && !a.activeTurn) continue;
          rows.set(a.id, { agentId: a.id, provider: a.provider, status: permission(a) ? 'permission' : 'running' });
          if (rows.size === 12) return [...rows.values()];
        }
        cursor = page.pageInfo?.hasMore && page.pageInfo.nextCursor;
        if (!cursor || cursors.has(cursor)) break;
        cursors.add(cursor);
      } while (cursors.size < 4);
      return [...rows.values()];
    } catch {
      if (parent.aborted) throw canceled();
      return null;
    } finally { limit.close(); }
  }

  // 중단 결과가 불명확한 작업만 추가 변경 없이 다시 확인한다.
  async function hasStopped(id, signal) {
    if (!uncertain.has(id)) return false;
    // The original parent session may be gone. This read-only reconciliation
    // is limited to the exact IDs this adapter could not stop.
    const limit = deadline(signal, stopTimeout);
    try {
      const child = paseo.agents.ref(id);
      const a = (await limit.call(() => child.refresh()))?.agent;
      if (child.id !== id || a?.id !== id || a.workspaceId !== workspaceId || directory(a.cwd) !== path ||
          busy(a) || permission(a) ||
          !['idle', 'closed', 'error'].includes(a.status)) return false;
      if (!queueEmpty(await limit.call(() => child.queue.list()))) return false;
      uncertain.delete(id);
      return true;
    } catch { return false; }
    finally { limit.close(); }
  }

  async function listProfiles(signal) {
    const parent = parentSignal(signal);
    const limit = deadline(parent, Math.min(timeout, 15000));
    try {
      const response = await limit.call(() => paseo.config.get());
      const rows = response?.config?.agentProfiles ?? [];
      if (!Array.isArray(rows)) throw new TypeError();
      const profiles = selectProfiles(rows);
      for (const profile of profiles) issued.add(profile);
      return profiles;
    } catch {
      if (parent.aborted) throw canceled();
      throw new Notice('Paseo 프로필 목록을 확인할 수 없습니다.');
    } finally { limit.close(); }
  }

  async function run({ profile, title, prompt, signal, onStatus, validate, target, beforeSend, superseded }) {
    const follow = target !== undefined;
    const priorId = target?.agentId, previous = target?.messageId;
    if (!issued.has(profile) || !path || !identifier(agentId) || !validKey(workspaceId) ||
        typeof validate !== 'function' || (beforeSend !== undefined && typeof beforeSend !== 'function') ||
        typeof title !== 'string' || !title.trim() ||
        typeof prompt !== 'string' || !prompt.trim())
      throw new Notice('팀 작업의 프로필 또는 실행 조건을 확인하세요.');
    if (follow && (!validId(priorId) || priorId === agentId || !validId(previous) ||
        inFlight.has(priorId) || uncertain.has(priorId))) throw invalid();
    const parent = parentSignal(signal);
    const limit = deadline(parent, timeout);
    const messageId = randomUUID();
    let child, id, ref, dispatched = false, lastStatus, reserved, previousTurn;
    const result = (status, summary) => ({ agentId: id, status, summary, ...(status === 'completed' ? { messageId } : {}) });
    function status(value) {
      if (lastStatus === value) return;
      lastStatus = value;
      try { onStatus?.({ agentId: id, status: value, messageId }); } catch { /* 표시 오류로 재전송하지 않는다. */ }
    }
    async function approve() {
      try { await limit.call(validate); }
      catch { throw new PreflightError('팀 작업의 승인 범위를 확인하지 못해 전송하지 않았습니다.'); }
    }
    try {
      limit.check();
      if (follow) {
        reserved = priorId;
        inFlight.add(priorId);
      }
      const workspace = paseo.workspaces.ref(workspaceId);
      await checkWorkspace(workspace, limit);
      if (follow) {
        id = priorId;
        child = paseo.agents.ref(id);
        ref = reference(child, id, profile);
        previousTurn = await reusable(ref, previous, limit);
        if (!previousTurn) throw invalid();
      } else {
        const { provider, model, modeId, thinkingOptionId, systemPrompt, options: local } = profile;
        const config = { provider: model === undefined ? provider : provider + '/' + model };
        if (modeId !== undefined) config.modeId = modeId;
        if (thinkingOptionId !== undefined) config.thinkingOptionId = thinkingOptionId;
        if (systemPrompt !== undefined) config.systemPrompt = systemPrompt;
        if (local !== undefined) config.options = structuredClone(local);
        await approve();
        child = await limit.call(() => workspace.agents.create({
          parent: agentId, config, title, idempotencyKey: randomUUID()
        }));
        ref = reference(child, child?.id, profile);
        id = ref.id;
        if (inFlight.has(id)) throw invalid();
        reserved = id;
        inFlight.add(id);
        for (;;) {
          const a = (await limit.call(() => child.refresh()))?.agent;
          if (a?.status === 'initializing' && a.id === id) {
            await sleep(poll, undefined, { signal: limit.signal });
            continue;
          }
          if (!ref.matches(a) || !idle(a) || a.lastUserMessageAt) throw invalid();
          break;
        }
        await checkWorkspace(workspace, limit);
      }
      await approve();
      if (beforeSend) {
        try {
          const saved = await limit.call(() => beforeSend({ agentId: id, messageId }));
          if (saved === false) throw new Error();
        } catch {
          throw new PreflightError('실행 이력을 저장하지 못해 자식에게 전송하지 않았습니다.');
        }
      }
      // 이력 저장을 기다리는 동안 변경된 작업 범위와 자식 상태를 다시 확인한다.
      if (follow || beforeSend) await checkWorkspace(workspace, limit);
      if (follow) {
        await checkProfile(profile, limit);
        if (await reusable(ref, previous, limit) !== previousTurn) throw invalid();
      } else {
        const ready = (await limit.call(() => child.refresh()))?.agent;
        if (!ref.matches(ready) || !idle(ready) || ready.lastUserMessageAt) throw invalid();
      }
      // 생성과 전송을 분리한다. 전송 결과가 불명확해도 같은 프롬프트를 다시 보내지 않는다.
      let response = await limit.call(() => {
        if (superseded?.()) throw new PreflightError('추가 지시를 받아 기존 계획을 전송하지 않았습니다.');
        dispatched = true;
        status('running');
        return child.run(prompt, { messageId, timeoutMs: limit.remaining(), activeTurnBehavior: 'queue' });
      });
      while (response?.status === 'permission') {
        status('permission');
        await sleep(poll, undefined, { signal: limit.signal });
        const a = (await limit.call(() => child.refresh()))?.agent;
        if (!ref.matches(a)) throw new Error();
        if (a.status === 'running' && !a.pendingPermissions?.length) status('running');
        response = await limit.call(() => child.waitForFinish(limit.remaining()));
      }
      if (response?.status === 'timeout') {
        limit.expire();
        throw expired();
      }
      dispatched = false;
      if (response?.status !== 'idle' || response.error || !ref.matches(response.final) || !idle(response.final) ||
          typeof response.lastMessage !== 'string' || !response.lastMessage.trim())
        return result('failed', '자식 에이전트의 완료 결과를 확인할 수 없습니다.');
      const confirmed = await latestTurn(ref, messageId, limit, {
        answer: response.lastMessage, legacyId: !follow
      }).catch(() => null);
      limit.check();
      if (!confirmed)
        return result('failed', '위임한 요청과 최종 답변이 일치하는지 확인하지 못해 내용을 전송하지 않았습니다.');
      return result('completed', response.lastMessage);
    } catch (error) {
      const timedOut = limit.signal.aborted && !parent.aborted;
      const stopped = !dispatched || await interrupt(ref, messageId, stopTimeout);
      if (!stopped) {
        uncertain.add(id);
        status('unconfirmed');
      }
      if (parent.aborted) {
        if (!stopped) throw new Notice('팀 작업을 취소했지만 자식의 중단 여부를 확인하지 못했습니다.');
        throw canceled();
      }
      if (timedOut) {
        if (!id) throw expired();
        return result('timeout', stopped ? '자식 작업 제한 시간이 지났습니다.' :
          '제한 시간이 지났으며 자식의 중단 여부를 확인하지 못했습니다.');
      }
      if (dispatched) return result('failed', stopped ? '자식 에이전트 실행 결과를 확인할 수 없습니다.' :
        '자식 에이전트 실행과 중단 여부를 확인할 수 없습니다.');
      if (error instanceof PreflightError) throw error;
      throw new Notice('Paseo 자식 에이전트를 준비하지 못해 전송하지 않았습니다.');
    } finally {
      if (reserved) inFlight.delete(reserved);
      limit.close();
    }
  }
  return { identity, listProfiles, run, hasStopped, inspectChild, workspaceAgents };
}
