const writable = [
    'method', 'path', 'title', 'catid', 'status', 'desc', 'markdown', 'tag', 'api_opened',
    'switch_notice', 'custom_field_value', 'req_params', 'req_query', 'req_headers', 'req_body_type', 'req_body_form',
    'req_body_other', 'req_body_is_json_schema', 'res_body_type', 'res_body', 'res_body_is_json_schema',
];
const schemaFields = ['req_body_other', 'res_body'];

/** 校验 YApi 根地址并保留自定义部署的路径前缀。 */
function normalizeBase(input) {
    const url = new URL(input);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
        throw new Error('请输入 YApi 根地址，例如 https://yapi.example.com。');
    }
    return url.href.replace(/\/+$/, '');
}

/** 读写 YApi 并统一处理 HTTP 和业务错误，避免在报错里包含项目 Token。 */
function createClient({ baseUrl, projectId, token, fetcher = fetch }) {
    /** 按 YApi 的协议发送 JSON，禁止重定向把凭据带到另一个站点。 */
    async function request(path, query, body) {
        const url = new URL(normalizeBase(baseUrl) + path);
        if (!body) url.searchParams.set('token', token);
        for (const [name, value] of Object.entries(query || {})) url.searchParams.set(name, value);
        let response;
        try {
            response = await fetcher(url, {
                ...(body ? {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ ...body, token }),
                } : {}),
                redirect: 'error',
                signal: AbortSignal.timeout(15000),
            });
        } catch {
            throw new Error('无法连接 YApi，请检查网络和服务器地址。');
        }
        if (!response.ok) throw new Error('YApi HTTP ' + response.status);
        const payload = await response.json().catch(() => undefined);
        if (!payload || payload.errcode !== 0) {
            const reason = typeof payload?.errmsg === 'string' && token
                ? payload.errmsg.split(token).join('[已隐藏]') : '服务器返回了无效的 JSON';
            throw new Error('YApi：' + reason);
        }
        return payload.data;
    }

    /** 读取接口详情，并确认接口属于当前项目。 */
    async function detail(id) {
        const item = await request('/api/interface/get', { id });
        if (!item || !item._id || String(item.project_id) !== String(projectId)) {
            throw new Error('无法确认 YApi 接口属于当前项目。');
        }
        return item;
    }

    /** 从项目级列表查找唯一的同方法同路径接口，避免预览过期时重复创建。 */
    async function find(method, path) {
        const matches = [];
        for (let page = 1; ; page++) {
            const data = await request('/api/interface/list', { project_id: projectId, page, limit: 100 });
            if (!Array.isArray(data?.list)) throw new Error('YApi 返回的项目接口列表格式不支持。');
            matches.push(...data.list.filter(item => item.method?.toUpperCase() === method && item.path === path));
            if (matches.length > 1) throw new Error('YApi 中有多个同方法同路径接口，请先处理重复项。');
            const pages = Number(data.total);
            const count = Number(data.count);
            if (!data.list.length || (Number.isFinite(count) && page * 100 >= count)
                || (!Number.isFinite(count) && Number.isFinite(pages) && page >= pages)
                || (!Number.isFinite(count) && !Number.isFinite(pages) && data.list.length < 100)) break;
            if (page >= 250) throw new Error('无法完整读取项目的接口列表。');
        }
        return matches.length ? detail(matches[0]._id) : undefined;
    }

    /** 查询项目现有的 YApi 分组，新增接口时供用户选择。 */
    async function categories() {
        const items = await request('/api/interface/list_menu', { project_id: projectId });
        if (!Array.isArray(items)) throw new Error('YApi 返回的接口分组格式不支持。');
        return items.filter(item => item._id && item.name);
    }

    /** 仅提交经预览确认的字段，由 YApi 根据接口 ID 区分新增和更新。 */
    async function save(payload) {
        return request('/api/interface/save', undefined, payload);
    }

    return { find, categories, save };
}

/** 合并重新生成的参数和线上同名参数的说明、示例及 YApi 字段标识。 */
function mergeParams(previous = [], next, preserveOther = false) {
    const old = Array.isArray(previous) ? previous : [];
    const key = preserveOther ? value => value.toLowerCase() : value => value;
    const byName = new Map(old.filter(item => typeof item.name === 'string').map(item => [key(item.name), item]));
    const merged = next.map(item => {
        const saved = byName.get(key(item.name));
        byName.delete(key(item.name));
        return { ...saved, ...item, desc: item.desc || saved?.desc || '' };
    });
    return preserveOther ? [...merged, ...byName.values()] : merged;
}

/** 递归沿用已有字段的 Mock 和说明，同时使用 Java 推导出的字段结构。 */
function mergeSchema(previous, next) {
    if (!previous || typeof previous !== 'object' || !next || typeof next !== 'object') return next;
    const metadata = ['title', 'description', 'examples', 'example', 'default', 'mock', 'x-mock'];
    const preserved = Object.fromEntries(metadata.filter(key => Object.hasOwn(previous, key))
        .map(key => [key, previous[key]]));
    const merged = { ...preserved, ...next };
    if (next.properties) {
        merged.properties = Object.fromEntries(Object.entries(next.properties).map(([key, value]) =>
            [key, mergeSchema(previous.properties?.[key], value)]));
    }
    if (next.items) merged.items = mergeSchema(previous.items, next.items);
    return merged;
}

/** 在能解析为 JSON Schema 时合并文档元数据。 */
function mergeSchemaText(previous, next, isSchema) {
    if (!previous || !isSchema) return next;
    try {
        return JSON.stringify(mergeSchema(JSON.parse(previous), JSON.parse(next)));
    } catch {
        return next;
    }
}

/** 只引用 YApi 支持的写入字段，排除服务端生成的元数据。 */
function editable(item = {}) {
    return Object.fromEntries(writable.filter(key => Object.hasOwn(item, key)).map(key => [key, item[key]]));
}

/** 组合新增或更新草稿，解析不完整的字段交由现有 YApi 文档补全。 */
function planSave({ existing, contract, categoryId, projectId }) {
    const { result, requestWarnings, responseWarnings } = contract;
    if (!existing && (requestWarnings.length || responseWarnings.length)) {
        throw new Error('新接口有未解析的结构：' + [...requestWarnings, ...responseWarnings].join('；'));
    }
    const previous = editable(existing);
    const after = {
        ...previous,
        title: result.title,
        method: result.method,
        path: result.path,
        catid: existing?.catid ?? categoryId,
        req_params: mergeParams(previous.req_params, result.req_params),
        req_query: requestWarnings.length ? previous.req_query : mergeParams(previous.req_query, result.req_query),
        req_headers: mergeParams(previous.req_headers, result.req_headers, true),
    };
    if (!after.catid) throw new Error('请选择 YApi 接口分组。');
    for (const [field, warnings, typeField, schemaFlag] of [
        ['req_body_other', requestWarnings, 'req_body_type', 'req_body_is_json_schema'],
        ['res_body', responseWarnings, 'res_body_type', 'res_body_is_json_schema'],
    ]) {
        if (warnings.length || !Object.hasOwn(result, field)) continue;
        after[field] = mergeSchemaText(previous[field], result[field], previous[schemaFlag]);
        after[typeField] = result[typeField];
        after[schemaFlag] = result[schemaFlag];
    }
    const normalized = editable(after);
    return {
        previous,
        after: normalized,
        payload: { project_id: Number(projectId), ...(existing ? { id: existing._id } : {}), ...normalized },
    };
}

/** 将嵌套 JSON 文本展开，以便编辑器可以逐行显示差异。 */
function previewFields(item) {
    const display = { ...item };
    for (const key of schemaFields) {
        if (typeof display[key] !== 'string') continue;
        try {
            display[key] = JSON.parse(display[key]);
        } catch {
            // 保留 YApi 中历史的非 JSON 响应内容。
        }
    }
    return display;
}

/** 用固定键排序比较预览与线上当前状态，不将 JSON 键顺序视作修改。 */
function fingerprint(value) {
    return JSON.stringify(value, (_, entry) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
        return Object.fromEntries(Object.keys(entry).sort().map(key => [key, entry[key]]));
    });
}

module.exports = { createClient, normalizeBase, planSave, editable, previewFields, fingerprint };
