import * as core from '../../../../script.js';
import { createRuntime } from './runtime.js';

const KEY = 'st_stream_fix_extension';
const DEFAULTS = { enabled: true, overlapGuard: true, diagnostics: false };
const context = () => globalThis.SillyTavern.getContext();
let fallback = { ...DEFAULTS };
function settings() {
    const store = context().extensionSettings;
    if (!store) return fallback;
    if (!store[KEY] || typeof store[KEY] !== 'object') store[KEY] = { ...DEFAULTS };
    for (const key of Object.keys(DEFAULTS)) if (typeof store[KEY][key] !== 'boolean') store[KEY][key] = DEFAULTS[key];
    return store[KEY];
}
let status = '已就绪 · 等待流式请求';
let runtime;
const update = text => { status = text; const node = document.getElementById('st-stream-fix-status'); if (node) node.textContent = status; };
function mount() {
    if (document.getElementById('st-stream-fix-panel')) return;
    const host = document.querySelector('#extensions_settings2, #extensions_settings');
    if (!host) return;
    const panel = document.createElement('div');
    panel.id = 'st-stream-fix-panel';
    panel.innerHTML = `<div class="inline-drawer">
      <div class="inline-drawer-toggle inline-drawer-header"><b>ST Stream Fix 1.0</b><div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div></div>
      <div class="inline-drawer-content">
        <label class="checkbox_label"><input type="checkbox" data-ssf="enabled"><span>启用流式稳定性修复 / Enable</span></label>
        <label class="checkbox_label"><input type="checkbox" data-ssf="overlapGuard"><span>快速连续点击保护 / Overlap guard</span></label>
        <label class="checkbox_label"><input type="checkbox" data-ssf="diagnostics"><span>诊断日志 / Debug logs</span></label>
        <small>保留原版聊天保存和解锁时序；无新增超时。仅单人 Chat Completion 流式。快速点击时可能排队一轮，等待原版收尾。</small>
        <div id="st-stream-fix-status" aria-live="polite" class="marginBot5"></div>
        <div class="menu_button" id="st-stream-fix-cancel" role="button" tabindex="0">取消排队 / Cancel queued action</div>
      </div></div>`;
    host.append(panel);
    const refresh = () => {
        const s = settings();
        for (const input of panel.querySelectorAll('[data-ssf]')) { input.checked = s[input.dataset.ssf]; input.disabled = input.dataset.ssf !== 'enabled' && !s.enabled; }
    };
    for (const input of panel.querySelectorAll('[data-ssf]')) input.addEventListener('change', () => {
        settings()[input.dataset.ssf] = input.checked;
        if (!settings().enabled || !settings().overlapGuard) runtime?.cancelQueued('已取消排队操作');
        context().saveSettingsDebounced();
        refresh();
        if (input.dataset.ssf === 'enabled') update(input.checked ? '已启用 · 下次生成生效' : '已停用 · 当前请求自然收尾');
    });
    const cancel = panel.querySelector('#st-stream-fix-cancel');
    cancel.addEventListener('click', () => runtime?.cancelQueued('手动取消排队'));
    cancel.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); cancel.click(); } });
    refresh(); update(status);
}
function initialize() {
    if (runtime) { mount(); return; }
    try {
        settings();
        runtime = createRuntime({ core, settings, context, update, notify: message => globalThis.toastr?.info(message, 'ST Stream Fix', { timeOut: 2200, preventDuplicates: true }) });
        runtime.install();
        update(settings().enabled ? '已就绪 · 等待流式请求' : '已停用');
        mount();
    } catch (error) {
        runtime = undefined;
        update('当前客户端不兼容，修复未启用');
        console.warn('[ST Stream Fix] Initialization skipped', error?.name);
        mount();
    }
}
if (core.settingsReady) initialize();
else core.eventSource.on(core.event_types.APP_READY, initialize);
