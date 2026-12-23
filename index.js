import { power_user, saveSettingsDebounced } from '../../../../power-user.js';
import { getRequestHeaders, saveSettings } from '../../../../script.js';
import { callGenericPopup, POPUP_TYPE } from '../../../../popup.js';

const EXT_ID = 'persona-manager-with-avatars';

function getContextSafe() {
    if (typeof SillyTavern !== 'undefined' && typeof SillyTavern.getContext === 'function') {
        return SillyTavern.getContext();
    }
    return null;
}

function getPersonaStores() {
    const ctx = getContextSafe();
    const pu = ctx?.powerUserSettings || power_user || window.power_user || {};
    pu.personas = pu.personas || {};
    pu.persona_descriptions = pu.persona_descriptions || {};
    return { pu, ctx };
}

function toast(type, msg) {
    if (typeof toastr !== 'undefined' && typeof toastr[type] === 'function') {
        toastr[type](msg);
    } else {
        console.log(`[${EXT_ID}] [${type}]`, msg);
    }
}

function getAvatarCandidateUrls(avatarId) {
    const clean = String(avatarId || '').replace(/^\/+/, '');
    const enc = encodeURIComponent(clean);
    const urls = [
        `/User Avatars/${enc}`,
        `User Avatars/${enc}`,
        `/user/images/User%20Avatars/${enc}`,
    ];

    // 兜底：直接从当前 DOM 里找已经渲染出来的头像 src
    document.querySelectorAll('img').forEach((img) => {
        const src = img.getAttribute('src') || '';
        if (src.includes('User%20Avatars') || src.includes('User Avatars')) {
            if (decodeURIComponent(src).endsWith('/' + clean) || src.endsWith('/' + clean)) {
                urls.unshift(src);
            }
        }
    });

    return [...new Set(urls)];
}

async function fetchImageAsDataUrl(avatarId) {
    const urls = getAvatarCandidateUrls(avatarId);
    for (const url of urls) {
        try {
            const res = await fetch(url, { credentials: 'include' });
            if (!res.ok) continue;
            const blob = await res.blob();
            if (!blob || blob.size === 0) continue;
            const dataUrl = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onloadend = () => resolve(reader.result);
                reader.onerror = reject;
                reader.readAsDataURL(blob);
            });
            if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image')) {
                return dataUrl;
            }
        } catch (_) {
            // 尝试下一个候选路径
        }
    }
    return null;
}

function dataUrlToFile(dataUrl, filename) {
    const [meta, b64] = String(dataUrl).split(',');
    const mimeMatch = meta?.match(/data:(.*?);base64/);
    const mime = mimeMatch ? mimeMatch[1] : 'image/png';
    const ext = mime.split('/')[1]?.replace('jpeg', 'jpg') || 'png';
    const safeName = /\.[a-zA-Z0-9]+$/.test(filename || '')
        ? filename
        : `${filename || 'persona'}.${ext}`;
    const bin = atob(b64 || '');
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new File([arr], safeName, { type: mime });
}

function triggerDownload(filename, content, mime = 'application/json') {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function persistSettings() {
    const { ctx } = getContextSafe() ? { ctx: getContextSafe() } : { ctx: null };
    if (typeof saveSettingsDebounced === 'function') saveSettingsDebounced();
    if (typeof saveSettings === 'function') {
        try { await saveSettings(); } catch (_) {}
    }
    ctx?.saveSettingsDebounced?.();
}

async function uploadAvatarIfPossible(avatarBase64, filename) {
    if (!avatarBase64) return null;
    const headersFn = getContextSafe()?.getRequestHeaders || getRequestHeaders;
    const headers = typeof headersFn === 'function'
        ? headersFn({ omitContentType: true })
        : { 'X-Requested-With': 'XMLHttpRequest' };

    const endpoints = ['/api/avatars/upload', '/api/user/avatars/upload'];
    for (const ep of endpoints) {
        try {
            const fd = new FormData();
            fd.append('avatar', dataUrlToFile(avatarBase64, filename));
            const res = await fetch(ep, {
                method: 'POST',
                headers,
                body: fd,
                credentials: 'include',
            });
            if (res.ok) {
                const data = await res.json().catch(() => ({}));
                return data?.path || data?.filename || filename;
            }
        } catch (_) {}
    }
    return null;
}

async function buildPersonaRecord(avatarId) {
    const { pu } = getPersonaStores();
    const desc = pu.persona_descriptions?.[avatarId] || {};
    const avatarBase64 = await fetchImageAsDataUrl(avatarId);
    return {
        avatarId,
        name: pu.personas?.[avatarId] || avatarId,
        description: desc.description || '',
        position: desc.position ?? 0,
        depth: desc.depth ?? 2,
        role: desc.role ?? 0,
        lorebook: desc.lorebook || '',
        title: desc.title || '',
        avatarBase64,
    };
}

async function exportSelectedOrAll(selectedIds = null) {
    const { pu } = getPersonaStores();
    const ids = selectedIds && selectedIds.length ? selectedIds : Object.keys(pu.personas || {});
    if (!ids.length) {
        toast('warning', '没有可导出的用户角色');
        return;
    }

    toast('info', `正在导出 ${ids.length} 个用户角色（含头像）...`);
    const items = [];
    for (const id of ids) {
        items.push(await buildPersonaRecord(id));
    }

    const payload = {
        schema: 'st-persona-avatar-bundle',
        version: '1.1.0',
        exportedAt: new Date().toISOString(),
        items,
    };
    const stamp = new Date().toISOString().slice(0, 10);
    triggerDownload(`user_personas_bundle_${stamp}.json`, JSON.stringify(payload, null, 2));
    toast('success', `已导出 ${items.length} 个用户角色`);
}

function downloadAvatarOnly(item) {
    if (!item?.avatarBase64) {
        toast('warning', '该角色没有可用的头像数据');
        return;
    }
    const ext = (item.avatarBase64.match(/data:image\/([a-zA-Z0-9+]+)/)?.[1] || 'png').replace('jpeg', 'jpg');
    const baseName = (item.name || item.avatarId || 'persona').replace(/[\\/:*?"<>|]/g, '_');
    triggerDownload(`${baseName}_avatar.${ext}`, dataUrlToFile(item.avatarBase64, `${baseName}.${ext}`), `image/${ext}`);
}

async function createPersona({ name, description, avatarBase64, avatarFileName }) {
    const { pu } = getPersonaStores();
    const cleanName = (name || '').trim();
    if (!cleanName) {
        toast('warning', '请填写用户角色名称');
        return;
    }

    let avatarId = avatarFileName || `${cleanName.replace(/[^\w\u4e00-\u9fa5_-]/g, '_')}_${Date.now()}.png`;
    if (avatarBase64) {
        const uploaded = await uploadAvatarIfPossible(avatarBase64, avatarId);
        if (uploaded) avatarId = uploaded;
    }

    pu.personas[avatarId] = cleanName;
    pu.persona_descriptions[avatarId] = {
        description: description || '',
        position: 0,
        depth: 2,
        role: 0,
        lorebook: '',
        title: '',
    };

    await persistSettings();
    renderList();
    toast('success', `已新增用户角色：${cleanName}`);
}

async function deletePersona(avatarId) {
    const { pu } = getPersonaStores();
    const name = pu.personas?.[avatarId] || avatarId;
    const confirmed = await callGenericPopup(
        `确定删除用户角色「${name}」吗？（仅从当前配置移除，不会主动删底层原图）`,
        POPUP_TYPE.CONFIRM
    );
    if (!confirmed) return;

    delete pu.personas[avatarId];
    delete pu.persona_descriptions[avatarId];
    if (pu.default_persona === avatarId) {
        pu.default_persona = null;
    }

    await persistSettings();
    renderList();
    toast('success', `已删除用户角色：${name}`);
}

async function importBundleFile(file) {
    const text = await file.text();
    const data = JSON.parse(text);
    const items = Array.isArray(data?.items) ? data.items : (Array.isArray(data) ? data : null);
    if (!items) {
        toast('error', 'JSON 格式无效，无法导入');
        return;
    }

    const { pu } = getPersonaStores();
    let count = 0;
    for (const item of items) {
        let targetId = item.avatarId || `${item.name || 'persona'}_${Date.now()}_${count}.png`;
        if (item.avatarBase64) {
            const uploaded = await uploadAvatarIfPossible(item.avatarBase64, targetId);
            if (uploaded) targetId = uploaded;
        }
        pu.personas[targetId] = item.name || targetId;
        pu.persona_descriptions[targetId] = {
            description: item.description || '',
            position: item.position ?? 0,
            depth: item.depth ?? 2,
            role: item.role ?? 0,
            lorebook: item.lorebook || '',
            title: item.title || '',
        };
        count++;
    }

    await persistSettings();
    renderList();
    toast('success', `已导入 ${count} 个用户角色（建议刷新页面生效）`);
}

function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result);
        r.onerror = reject;
        r.readAsDataURL(file);
    });
}

function renderList() {
    const container = document.getElementById('pma-persona-list');
    if (!container) return;

    const { pu } = getPersonaStores();
    const entries = Object.entries(pu.personas || {});
    container.innerHTML = '';

    if (!entries.length) {
        container.innerHTML = '<div style="opacity:0.7;font-size:12px;">暂无用户角色</div>';
        return;
    }

    for (const [avatarId, name] of entries) {
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;border:1px solid var(--SmartThemeBorderColor,#444);border-radius:6px;margin-bottom:6px;';

        const left = document.createElement('div');
        left.style.cssText = 'display:flex;align-items:center;gap:8px;min-width:0;';

        const img = document.createElement('img');
        img.src = `/User Avatars/${encodeURIComponent(avatarId)}`;
        img.alt = name;
        img.style.cssText = 'width:34px;height:34px;object-fit:cover;border-radius:6px;flex-shrink:0;';
        img.onerror = () => { img.style.opacity = '0.35'; };

        const info = document.createElement('div');
        info.style.cssText = 'min-width:0;';
        info.innerHTML = `<div style="font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(name)}</div>
                          <div style="font-size:11px;opacity:0.65;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(avatarId)}</div>`;

        left.append(img, info);

        const actions = document.createElement('div');
        actions.style.cssText = 'display:flex;gap:4px;flex-shrink:0;';

        const exportOneBtn = document.createElement('button');
        exportOneBtn.className = 'menu_button';
        exportOneBtn.textContent = '导出';
        exportOneBtn.onclick = () => exportSelectedOrAll([avatarId]);

        const dlImgBtn = document.createElement('button');
        dlImgBtn.className = 'menu_button';
        dlImgBtn.textContent = '存图';
        dlImgBtn.onclick = async () => downloadAvatarOnly(await buildPersonaRecord(avatarId));

        const delBtn = document.createElement('button');
        delBtn.className = 'menu_button';
        delBtn.textContent = '删除';
        delBtn.onclick = () => deletePersona(avatarId);

        actions.append(exportOneBtn, dlImgBtn, delBtn);
        row.append(left, actions);
        container.appendChild(row);
    }
}

function escapeHtml(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function mountUI() {
    if (document.getElementById(`${EXT_ID}-panel`)) return;
    const host = document.querySelector('#extensions_settings2')
        || document.querySelector('#extensions_settings')
        || document.body;

    const wrapper = document.createElement('div');
    wrapper.id = `${EXT_ID}-panel`;
    wrapper.className = 'extension_container';
    wrapper.innerHTML = `
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>用户角色管理（导出含头像 / 新增 / 删除）</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content" style="padding:8px;">
                <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px;">
                    <button id="pma-export-all" class="menu_button">全部导出 JSON（含头像）</button>
                    <button id="pma-import-btn" class="menu_button">导入 JSON</button>
                    <button id="pma-refresh-btn" class="menu_button">刷新列表</button>
                    <input id="pma-import-input" type="file" accept=".json,application/json" style="display:none;" />
                </div>
                <div style="border:1px solid var(--SmartThemeBorderColor,#444);border-radius:6px;padding:8px;margin-bottom:10px;">
                    <div style="font-weight:600;margin-bottom:6px;">新增用户角色</div>
                    <input id="pma-new-name" class="text_pole" placeholder="角色名称" style="margin-bottom:6px;" />
                    <textarea id="pma-new-desc" class="text_pole" rows="3" placeholder="人设设定文本" style="margin-bottom:6px;"></textarea>
                    <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
                        <input id="pma-new-avatar" type="file" accept="image/*" />
                        <button id="pma-create-btn" class="menu_button">创建角色</button>
                    </div>
                </div>
                <div id="pma-persona-list"></div>
            </div>
        </div>
    `;
    host.appendChild(wrapper);

    let draftAvatarDataUrl = null;
    let draftAvatarName = null;

    document.getElementById('pma-export-all').onclick = () => exportSelectedOrAll();
    document.getElementById('pma-refresh-btn').onclick = renderList;
    document.getElementById('pma-import-btn').onclick = () => document.getElementById('pma-import-input').click();
    document.getElementById('pma-import-input').onchange = async (e) => {
        const file = e.target.files?.[0];
        if (file) await importBundleFile(file);
        e.target.value = '';
    };
    document.getElementById('pma-new-avatar').onchange = async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        draftAvatarDataUrl = await readFileAsDataUrl(file);
        draftAvatarName = file.name;
    };
    document.getElementById('pma-create-btn').onclick = async () => {
        await createPersona({
            name: document.getElementById('pma-new-name').value,
            description: document.getElementById('pma-new-desc').value,
            avatarBase64: draftAvatarDataUrl,
            avatarFileName: draftAvatarName,
        });
        document.getElementById('pma-new-name').value = '';
        document.getElementById('pma-new-desc').value = '';
        document.getElementById('pma-new-avatar').value = '';
        draftAvatarDataUrl = null;
        draftAvatarName = null;
    };

    renderList();
}

jQuery(() => {
    mountUI();
});
