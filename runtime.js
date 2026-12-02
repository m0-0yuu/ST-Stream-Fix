import { attachSSE, fetchWithAbort, discardBody, abortError } from './transport.js';

const TYPES = new Set(['normal', 'impersonate', 'regenerate', 'swipe', 'continue']);
// Deliberately limited to native generation buttons, not arbitrary synthetic events.
const BUTTONS = '#send_but, #mes_impersonate, #option_impersonate, #option_regenerate, #mes_continue, #option_continue';

export function matchRequest(input, init, origin) {
    try {
        if (typeof init?.body !== 'string' || String(init.method).toUpperCase() !== 'POST') return null;
        const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, origin);
        if (url.origin !== origin || url.pathname !== '/api/backends/chat-completions/generate') return null;
        const data = JSON.parse(init.body);
        return data.stream === true && TYPES.has(data.type) ? { type: data.type } : null;
    } catch { return null; }
}

export function createRuntime({ core, env = globalThis, settings, context, notify = () => {}, update = () => {}, logger = console }) {
    const records = new WeakMap();
    let serial = 0, active = null, queued = null, installed = false;
    const originalFetch = env.fetch;
    const eventSource = core.eventSource;
    const events = core.event_types;
    const enabled = () => settings().enabled !== false;
    const group = () => Boolean(context().groupId);
    const log = (...parts) => { if (settings().diagnostics) logger.debug('[ST Stream Fix]', ...parts); };
    const report = text => { update(text); log(text); };
    const isSameTask = r => r && r.serial === serial && (!core.streamingProcessor || core.streamingProcessor === r.processor);
    const isIdle = () => !core.isGenerating() && env.document.body.dataset.generating !== 'true' && env.document.body.dataset.swiping !== 'true';
    const snapshot = () => ({ id: core.getCurrentChatId(), character: context().characterId, chat: core.chat, length: core.chat?.length, last: core.chat?.at(-1), draft: env.document.querySelector('#send_textarea')?.value });
    function equalSnapshot(a, b) { return a.id === b.id && a.character === b.character && a.chat === b.chat && a.length === b.length && a.last === b.last && a.draft === b.draft; }
    function cancelQueued(reason) {
        if (!queued) return;
        queued = null;
        report(reason);
    }
    function replay(r) {
        // Wait one event-loop turn, not a fixed cooldown: the native caller clears its binding
        // after awaiting onFinishStreaming. Do not replay before its microtasks have run.
        env.setTimeout(() => {
            if (queued?.record !== r) return;
            const action = queued;
            queued = null;
            if (!enabled() || !settings().overlapGuard || group() || r.serial !== serial || !isIdle() || !equalSnapshot(action.snapshot, snapshot()) || !action.target.isConnected || action.target.disabled) {
                report('排队操作已取消（状态已变化）'); return;
            }
            report('上一轮已收尾，执行排队操作');
            action.target.click();
        }, 0);
    }
    function markComplete(r, replayAllowed = false) {
        r.finished = true;
        r.finishing = false;
        r.reader?.close('task complete');
        if (active === r) {
            active = null;
            if (!queued) report('本轮已结束 · 等待下一次生成');
        }
        if (queued?.record === r) {
            if (replayAllowed) replay(r);
            else cancelQueued('本轮异常结束，取消排队');
        }
    }
    function patchProcessor(processor, type) {
        if (records.has(processor)) return records.get(processor);
        if (!['generate','onFinishStreaming','markUIGenStopped','markUIGenStarted','onStopStreaming'].every(k => typeof processor[k] === 'function')) return null;
        const r = { processor, type, serial, reader: null, finished: false, finishing: false, uiReleased: false };
        const native = Object.fromEntries(['generate','onFinishStreaming','markUIGenStopped','markUIGenStarted','onStopStreaming'].map(k => [k, processor[k]]));
        // Preserve originals for current task; suppress only old-instance UI writes.
        processor.markUIGenStarted = function (...args) { if (isSameTask(r) && !r.uiReleased) return native.markUIGenStarted.apply(this, args); };
        processor.markUIGenStopped = function (...args) {
            if (!isSameTask(r) || r.uiReleased) return;
            r.uiReleased = true;
            return native.markUIGenStopped.apply(this, args);
        };
        processor.generate = async function (...args) {
            try { return await native.generate.apply(this, args); }
            finally {
                r.reader?.close('generation loop ended');
                // On the native error path, Generate may return without finalizing.
                // Only recover a known ended, still-owned task; never unlock another task.
                env.setTimeout(() => {
                    if (r.finishing || r.finished) return;
                    if (isSameTask(r) && (processor.isStopped || processor.abortController.signal.aborted || core.streamingProcessor == null) && !group()) {
                        if (!r.uiReleased && !isIdle()) processor.markUIGenStopped();
                    }
                    if (processor.isStopped || !processor.isFinished || core.streamingProcessor !== processor) markComplete(r);
                }, 0);
            }
        };
        processor.onFinishStreaming = async function (...args) {
            r.finishing = true;
            log('finalization started', r.type, r.serial);
            let completed = false;
            try { const result = await native.onFinishStreaming.apply(this, args); completed = true; return result; }
            finally { log('finalization returned', r.type, r.serial); markComplete(r, completed); }
        };
        records.set(processor, r);
        active = r;
        return r;
    }
    function onStart(type, _options, dryRun) {
        if (dryRun || type === 'quiet') return;
        serial++;
        cancelQueued('已有新的生成任务，取消排队');
    }
    function onStop() {
        cancelQueued('已取消排队操作');
        const r = active;
        // Native stop usually aborts the processor signal. Handle the narrow case where
        // the native reference was lost but this is still the last known foreground task.
        if (!enabled() || !isSameTask(r) || group() || r.finished || r.uiReleased) return;
        if (!r.processor.abortController.signal.aborted) r.processor.onStopStreaming();
    }
    function onClick(e) {
        if (!enabled() || !settings().overlapGuard || !e.isTrusted || group()) return;
        const target = e.target?.closest?.(BUTTONS);
        if (!target) return;
        // Never intercept slash commands, synthetic auto-swipes, or other extensions.
        // The guard only covers genuine clicks while the old finalizer is still running.
        if (queued && !queued.record.finishing) cancelQueued('手动操作替换了排队操作');
        const r = active;
        if (!r?.finishing || !r.uiReleased || !isSameTask(r) || !isIdle()) return;
        e.preventDefault(); e.stopImmediatePropagation();
        if (queued) { notify('已有一个操作排队；不会重复生成。'); return; }
        queued = { target, record: r, snapshot: snapshot() };
        report('上一轮仍在收尾，已排队一次操作');
        notify('上一轮仍在收尾，已排队一次操作。');
    }
    function onChatChanged() { cancelQueued('聊天已切换，取消排队'); }
    function onHistoryChanged() { cancelQueued('聊天内容已变化，取消排队'); }
    const historyEvents = ['MESSAGE_EDITED','MESSAGE_DELETED','MESSAGE_SWIPED'].map(k => events?.[k]).filter(Boolean);
    function handleFetch(thisArg, input, init, rest) {
        const call = () => Reflect.apply(originalFetch, thisArg, [input, init, ...rest]);
        // Leave every unrelated request on its native Promise path, including chat saves.
        const processor = core.streamingProcessor;
        if (core.main_api !== 'openai' || !processor?.abortController || init?.signal !== processor.abortController.signal) return call();
        const request = matchRequest(input, init, env.location.origin);
        if (!request || processor.type !== request.type || !enabled() || group()) return call();
        let record;
        try { record = patchProcessor(processor, request.type); } catch { log('processor hook failed; native path'); return call(); }
        if (!record) { log('unsupported processor; native path'); return call(); }
        report('流式保护已接管本轮请求');
        return executeMatched(call, init.signal, record);
    }
    async function executeMatched(call, signal, record) {
        try {
            const response = await fetchWithAbort(call, signal);
            if (signal.aborted) { discardBody(response); throw abortError(); }
            if (response.ok) attachSSE(response, signal, record, log);
            else markComplete(record);
            return response;
        } catch (error) { markComplete(record); log('request interrupted', error?.name || 'Error'); throw error; }
    }
    function wrappedFetch(input, init, ...rest) { return handleFetch(this, input, init, rest); }
    return {
        install() {
            if (installed) return;
            if (typeof originalFetch !== 'function' || !eventSource?.on || typeof core.isGenerating !== 'function' || typeof core.getCurrentChatId !== 'function' || !('streamingProcessor' in core) || !events?.GENERATION_STARTED) throw new Error('Unsupported SillyTavern client');
            env.fetch = wrappedFetch;
            eventSource.on(events.GENERATION_STARTED, onStart);
            if (events.GENERATION_STOPPED) eventSource.on(events.GENERATION_STOPPED, onStop);
            if (events.CHAT_CHANGED) eventSource.on(events.CHAT_CHANGED, onChatChanged);
            for (const event of historyEvents) eventSource.on(event, onHistoryChanged);
            env.document.addEventListener('click', onClick, true);
            installed = true;
        },
        cancelQueued,
        dispose() {
            if (!installed) return;
            cancelQueued('扩展已关闭');
            if (env.fetch === wrappedFetch) env.fetch = originalFetch;
            eventSource.removeListener(events.GENERATION_STARTED, onStart);
            if (events.GENERATION_STOPPED) eventSource.removeListener(events.GENERATION_STOPPED, onStop);
            if (events.CHAT_CHANGED) eventSource.removeListener(events.CHAT_CHANGED, onChatChanged);
            for (const event of historyEvents) eventSource.removeListener(event, onHistoryChanged);
            env.document.removeEventListener('click', onClick, true);
            installed = false;
        },
    };
}
