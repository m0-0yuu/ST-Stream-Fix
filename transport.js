// Only the individual SSE reader is wrapped; no prototype/global stream patches.
export const abortError = () => new DOMException('Generation cancelled', 'AbortError');

function ignore(promise) {
    Promise.resolve(promise).catch(() => {});
}

export function discardBody(response) {
    try { if (response?.body && !response.body.locked) ignore(response.body.cancel()); } catch { /* closed */ }
}

// Do not wait for WebKit/network to acknowledge an explicitly requested abort.
export function fetchWithAbort(fetchCall, signal) {
    if (signal.aborted) return Promise.reject(abortError());
    return new Promise((resolve, reject) => {
        let aborted = false;
        const onAbort = () => { aborted = true; reject(abortError()); };
        signal.addEventListener('abort', onAbort, { once: true });
        let request;
        try { request = fetchCall(); } catch (error) { signal.removeEventListener('abort', onAbort); reject(error); return; }
        Promise.resolve(request).then(response => {
            signal.removeEventListener('abort', onAbort);
            if (aborted || signal.aborted) { discardBody(response); reject(abortError()); }
            else resolve(response);
        }, error => {
            signal.removeEventListener('abort', onAbort);
            reject(error);
        });
    });
}

export function protectReader(reader, signal, log = () => {}) {
    const nativeRead = reader.read.bind(reader);
    const nativeCancel = reader.cancel.bind(reader);
    const nativeRelease = reader.releaseLock.bind(reader);
    let closed = false;
    let terminalError;
    let rejectPending;
    let count = 0;
    const close = (reason = 'cleanup') => {
        if (closed) return;
        closed = true;
        signal.removeEventListener('abort', onAbort);
        // Cancellation may never settle on a broken transport; never await it.
        try { ignore(nativeCancel()); } catch { /* closed */ }
        try { nativeRelease(); } catch { /* already released */ }
        log('reader closed', reason, count);
    };
    const onAbort = () => {
        terminalError = abortError();
        rejectPending?.(terminalError);
        close('manual stop');
    };
    async function read() {
        if (terminalError) throw terminalError;
        if (closed) return { done: true, value: undefined };
        // SillyTavern reads sequentially. Do not silently replace a pending read.
        if (rejectPending) throw new Error('Concurrent SSE reader.read() is unsupported');
        try {
            const result = await new Promise((resolve, reject) => {
                rejectPending = reject;
                nativeRead().then(resolve, reject);
            });
            if (terminalError) throw terminalError;
            if (result.done) close('EOF');
            else {
                if (++count === 1) log('first SSE event');
                if (typeof result.value?.data === 'string' && result.value.data.trim() === '[DONE]') {
                    if (result.value.data !== '[DONE]') result.value = new MessageEvent(result.value.type || 'message', { data: '[DONE]', lastEventId: result.value.lastEventId });
                    close('DONE');
                }
            }
            return result;
        } catch (error) {
            close(error?.name || 'read error');
            throw error;
        } finally { rejectPending = undefined; }
    }
    // The actual reader stays a native object. Only this instance is changed.
    Object.defineProperty(reader, 'read', { configurable: true, value: read });
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    return { close, get closed() { return closed; } };
}

// Match original openai.js: body.pipeThrough(eventStream), then eventStream.readable.getReader().
// Do not recreate the Response, parse/alter JSON, or replace ST's SSE decoder.
export function attachSSE(response, signal, record, log = () => {}) {
    const body = response.body;
    if (!body || typeof body.pipeThrough !== 'function') return false;
    const nativePipe = body.pipeThrough;
    const pipeDescriptor = Object.getOwnPropertyDescriptor(body, 'pipeThrough');
    const restorePipe = () => {
        if (body.pipeThrough !== pipe) return;
        if (pipeDescriptor) Object.defineProperty(body, 'pipeThrough', pipeDescriptor);
        else delete body.pipeThrough;
    };
    function pipe(transform, ...args) {
        restorePipe();
        const output = nativePipe.call(this, transform, ...args);
        const readable = transform?.readable;
        if (!readable || readable !== output || typeof readable.getReader !== 'function') { log('unsupported SSE pipeline; native path'); return output; }
        const originalGetReader = readable.getReader;
        const descriptor = Object.getOwnPropertyDescriptor(readable, 'getReader');
        try {
            Object.defineProperty(readable, 'getReader', { configurable: true, value: function (...readerArgs) {
                if (descriptor) Object.defineProperty(readable, 'getReader', descriptor);
                else delete readable.getReader;
                const reader = originalGetReader.apply(this, readerArgs);
                try { record.reader = protectReader(reader, signal, log); }
                catch { log('reader hook unavailable; native path'); }
                return reader;
            } });
        } catch { log('SSE hook unavailable; native path'); }
        return output;
    }
    try { Object.defineProperty(body, 'pipeThrough', { configurable: true, value: pipe }); return true; }
    catch { log('body hook unavailable; native path'); return false; }
}
