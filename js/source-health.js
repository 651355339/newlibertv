// 内置源健康自检：通过本站代理实际探测一次搜索接口，判断源是否还可用。
// 采集站随时会挂，硬编码“哪些源活着”必然过期，所以改成运行时探测 + 缓存。
// 结果缓存在 localStorage，6 小时内复用；设置面板可手动重新检测。

const SOURCE_HEALTH_CONFIG = {
    storageKey: 'sourceHealthCacheV2',
    ttl: 6 * 60 * 60 * 1000,   // 6 小时
    probeKeyword: '庆余年',
    timeout: 8000,
    concurrency: 4
};

function getSourceHealthCache() {
    try {
        return JSON.parse(localStorage.getItem(SOURCE_HEALTH_CONFIG.storageKey) || '{}');
    } catch (e) {
        return {};
    }
}

function saveSourceHealthCache(cache) {
    try {
        localStorage.setItem(SOURCE_HEALTH_CONFIG.storageKey, JSON.stringify(cache));
    } catch (e) {
        // 存储满了就算了，不影响功能
    }
}

function getSourceHealthRecord(apiId) {
    return getSourceHealthCache()[apiId] || null;
}

// 未知状态的源一律当作可用，避免首次加载时把源全部误跳过
function isSourceDead(apiId) {
    const record = getSourceHealthRecord(apiId);
    if (!record) return false;
    if (Date.now() - record.at > SOURCE_HEALTH_CONFIG.ttl) return false;
    return record.status === 'dead';
}

function isSourceHealthStale(record) {
    return !record || (Date.now() - record.at > SOURCE_HEALTH_CONFIG.ttl);
}

async function probeSourceHealth(apiId) {
    const site = API_SITES[apiId];
    if (!site || !site.api) {
        return { status: 'dead', at: Date.now(), note: '未配置接口' };
    }

    const apiUrl = `${site.api}${API_CONFIG.search.path}${encodeURIComponent(SOURCE_HEALTH_CONFIG.probeKeyword)}`;
    const proxiedUrl = (window.ProxyAuth && window.ProxyAuth.addAuthToProxyUrl)
        ? await window.ProxyAuth.addAuthToProxyUrl(PROXY_URL + encodeURIComponent(apiUrl))
        : PROXY_URL + encodeURIComponent(apiUrl);

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), SOURCE_HEALTH_CONFIG.timeout);

    try {
        const response = await fetch(proxiedUrl, {
            headers: API_CONFIG.search.headers,
            signal: controller.signal
        });
        clearTimeout(timeoutId);

        if (!response.ok) {
            return { status: 'dead', at: Date.now(), note: `HTTP ${response.status}` };
        }

        const data = await parseJsonSafely(response);
        if (!data) {
            return { status: 'dead', at: Date.now(), note: '返回非 JSON' };
        }
        if (!Array.isArray(data.list)) {
            return { status: 'dead', at: Date.now(), note: data.msg || '数据格式异常' };
        }
        return { status: 'ok', at: Date.now(), note: `${data.list.length} 条` };
    } catch (error) {
        clearTimeout(timeoutId);
        return { status: 'dead', at: Date.now(), note: error.name === 'AbortError' ? '超时' : error.message };
    }
}

// 更新设置面板里每个源的状态标记
function renderSourceHealthMarks() {
    const marks = document.querySelectorAll('[data-health-for]');
    marks.forEach(mark => {
        const apiId = mark.getAttribute('data-health-for');
        const record = getSourceHealthRecord(apiId);
        if (!record || isSourceHealthStale(record)) {
            mark.textContent = '';
            mark.title = '';
            return;
        }
        if (record.status === 'dead') {
            mark.textContent = '失效';
            mark.style.color = '#f87171';
            mark.title = `检测失败：${record.note || ''}`;
        } else {
            mark.textContent = '可用';
            mark.style.color = '#4ade80';
            mark.title = `检测通过：${record.note || ''}`;
        }
    });
}

async function runSourceHealthCheck(force = false) {
    if (!SOURCE_HEALTH_CONFIG.enabled) return;
    if (typeof API_SITES === 'undefined') return;

    const cache = getSourceHealthCache();
    const apiIds = Object.keys(API_SITES).filter(id => API_SITES[id].api);
    const pending = apiIds.filter(id => force || isSourceHealthStale(cache[id]));

    if (pending.length === 0) {
        renderSourceHealthMarks();
        return;
    }

    console.info(`[源健康检查] 开始检测 ${pending.length} 个源`);

    let index = 0;
    const worker = async () => {
        while (index < pending.length) {
            const apiId = pending[index++];
            const record = await probeSourceHealth(apiId);
            cache[apiId] = record;
            saveSourceHealthCache(cache);
            renderSourceHealthMarks();
        }
    };

    const workers = Array.from(
        { length: Math.min(SOURCE_HEALTH_CONFIG.concurrency, pending.length) },
        () => worker()
    );
    await Promise.all(workers);

    const dead = apiIds.filter(id => isSourceDead(id)).length;
    console.info(`[源健康检查] 完成：${apiIds.length} 个源，${dead} 个标记为失效`);
}

window.isSourceDead = isSourceDead;
window.runSourceHealthCheck = runSourceHealthCheck;
window.renderSourceHealthMarks = renderSourceHealthMarks;
