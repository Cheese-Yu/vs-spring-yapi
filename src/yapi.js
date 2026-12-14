const { t } = require('./i18n');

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
        throw new Error(t('yapi.invalidBaseUrl'));
    }
    return url.href.replace(/\/+$/, '');
}

/** 拼接标准 YApi 接口文档页面地址。 */
function interfaceUrl({ baseUrl, projectId, interfaceId }) {
    return `${normalizeBase(baseUrl)}/project/${projectId}/interface/api/${interfaceId}`;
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
            throw new Error(t('yapi.networkError'));
        }
        if (!response.ok) throw new Error('YApi HTTP ' + response.status);
        const payload = await response.json().catch(() => undefined);
        if (!payload || payload.errcode !== 0) {
            const reason = typeof payload?.errmsg === 'string' && token
                ? payload.errmsg.split(token).join(t('yapi.redacted')) : t('yapi.invalidJson');
            throw new Error(t('yapi.errorPrefix', { reason }));
        }
        return payload.data;
    }

    /** 读取接口详情，并确认接口属于当前项目。 */
    async function detail(id) {
        const item = await request('/api/interface/get', { id });
        if (!item || !item._id || String(item.project_id) !== String(projectId)) {
            throw new Error(t('yapi.projectMismatch'));
        }
        return item;
    }

    /** 从项目级列表查找唯一的同方法同路径接口摘要，避免预览过期时重复创建。 */
    async function findSummary(method, path) {
        const matches = [];
        for (let page = 1; ; page++) {
            const data = await request('/api/interface/list', { project_id: projectId, page, limit: 100 });
            if (!Array.isArray(data?.list)) throw new Error(t('yapi.unsupportedListFormat'));
            matches.push(...data.list.filter(item => item.method?.toUpperCase() === method && item.path === path));
            if (matches.length > 1) throw new Error(t('yapi.duplicateEndpoints'));
            const pages = Number(data.total);
            const count = Number(data.count);
            if (!data.list.length || (Number.isFinite(count) && page * 100 >= count)
                || (!Number.isFinite(count) && Number.isFinite(pages) && page >= pages)
                || (!Number.isFinite(count) && !Number.isFinite(pages) && data.list.length < 100)) break;
            if (page >= 250) throw new Error(t('yapi.listTooLarge'));
        }
        const match = matches[0];
        if (match?.project_id !== undefined && String(match.project_id) !== String(projectId)) {
            throw new Error(t('yapi.projectMismatch'));
        }
        return match;
    }

    /** 从项目级列表查找唯一的同方法同路径接口并读取完整详情。 */
    async function find(method, path) {
        const match = await findSummary(method, path);
        return match ? detail(match._id) : undefined;
    }

    /** 查询项目现有的 YApi 分组，新增接口时供用户选择。 */
    async function categories() {
        const items = await request('/api/interface/list_menu', { project_id: projectId });
        if (!Array.isArray(items)) throw new Error(t('yapi.unsupportedCategoryFormat'));
        return items.filter(item => item._id && item.name);
    }

    /** 仅提交经预览确认的字段，由 YApi 根据接口 ID 区分新增和更新。 */
    async function save(payload) {
        return request('/api/interface/save', undefined, payload);
    }

    return { find, findSummary, categories, save };
}

/** 合并重新生成的参数和线上同名参数的说明、示例及 YApi 字段标识。 */
function mergeParams(previous = [], next, preserveOther = false) {
    const old = Array.isArray(previous) ? previous : [];
    const key = preserveOther ? value => value.toLowerCase() : value => value;
    const byName = new Map(next.map(item => [key(item.name), item]));
    const merged = [];
    for (const saved of old) {
        if (typeof saved?.name !== 'string') continue;
        const name = key(saved.name);
        const item = byName.get(name);
        if (item) {
            byName.delete(name);
            merged.push({ ...saved, ...item, desc: item.desc || saved.desc || '' });
        } else if (preserveOther) {
            merged.push(saved);
        }
    }
    return [...merged, ...byName.values()];
}

const legacyScalarTypes = { string: 'String', integer: 'Integer', number: 'Number', boolean: 'Boolean' };
const legacyTypeFamilies = {
    long: 'integer', int: 'integer', short: 'integer', byte: 'integer', biginteger: 'integer',
    float: 'number', double: 'number', bigdecimal: 'number', date: 'string', character: 'string',
};
const schemaMetadata = ['title', 'description', 'examples', 'example', 'default', 'mock', 'x-mock'];

/** 将历史 YApi 类型归到标准类型，区分大小写差异和真实的结构变化。 */
function typeFamily(value) {
    if (typeof value !== 'string') return value;
    const name = value.toLowerCase();
    return Object.hasOwn(legacyTypeFamilies, name) ? legacyTypeFamilies[name] : name;
}

/** 判断已有文档是否使用 Java 风格类型，例如 String、Integer 和 Long。 */
function usesLegacyTypes(schema) {
    if (!schema || typeof schema !== 'object') return false;
    const family = typeFamily(schema.type);
    return (Object.hasOwn(legacyScalarTypes, family) && schema.type !== family)
        || Object.values(schema.properties ?? {}).some(usesLegacyTypes)
        || usesLegacyTypes(schema.items) || usesLegacyTypes(schema.additionalProperties);
}

/** 保留旧对象中仍存在的键顺序，并将新增的键追加到末尾。 */
function orderedKeys(previous, next) {
    return [
        ...Object.keys(previous).filter(key => Object.hasOwn(next, key)),
        ...Object.keys(next).filter(key => !Object.hasOwn(previous, key)),
    ];
}

/** 递归同步实际结构，优先采用源码中的字段说明，并沿用同类型字段的历史顺序、拼写与 Mock。 */
function mergeSchema(previous, next, legacyTypes) {
    if (!next || typeof next !== 'object' || Array.isArray(next)) return next;
    const old = previous && typeof previous === 'object' ? previous : {};
    const sameType = old.type === undefined || typeFamily(old.type) === typeFamily(next.type);
    const merged = { ...next };
    if (sameType) {
        for (const key of schemaMetadata) {
            if (!Object.hasOwn(old, key)) continue;
            if (key === 'description') {
                if (!merged.description) merged[key] = old[key];
            } else if (old[key] !== '' || !Object.hasOwn(next, key)) {
                merged[key] = old[key];
            }
        }
    }
    if (typeof next.type === 'string') {
        if (sameType && typeof old.type === 'string') {
            merged.type = old.type;
        } else if (legacyTypes && Object.hasOwn(legacyScalarTypes, next.type)) {
            merged.type = legacyScalarTypes[next.type];
        }
    }
    if (next.properties) {
        const properties = old.properties ?? {};
        merged.properties = Object.fromEntries(orderedKeys(properties, next.properties).map(key =>
            [key, mergeSchema(Object.hasOwn(properties, key) ? properties[key] : undefined, next.properties[key], legacyTypes)]));
        if (Array.isArray(old.required)) {
            const required = new Set(next.required || []);
            if (required.size || old.required.length === 0) {
                const historical = old.required.filter(key => required.delete(key));
                merged.required = [...historical, ...required];
            }
        }
    }
    for (const key of ['items', 'additionalProperties']) {
        if (Object.hasOwn(next, key)) merged[key] = mergeSchema(old[key], next[key], legacyTypes);
    }
    return Object.fromEntries(orderedKeys(old, merged).map(key => [key, merged[key]]));
}

/** 对可读的历史 JSON Schema 应用兼容排版，新接口使用标准 JSON Schema。 */
function mergeSchemaText(previous, next, isSchema) {
    if (!previous || !isSchema) return next;
    try {
        const old = JSON.parse(previous);
        return JSON.stringify(mergeSchema(old, JSON.parse(next), usesLegacyTypes(old)));
    } catch {
        return next;
    }
}

/** 只引用 YApi 支持的写入字段，排除服务端生成的元数据。 */
function editable(item = {}) {
    return Object.fromEntries(Object.entries(item ?? {}).filter(([key]) => writable.includes(key)));
}

/** 组合新增或更新草稿，解析不完整的字段交由现有 YApi 文档补全。 */
function planSave({ existing, contract, categoryId, projectId }) {
    const { result, requestWarnings, responseWarnings } = contract;
    if (!existing && (requestWarnings.length || responseWarnings.length)) {
        throw new Error(t('yapi.unresolvedNewEndpoint', {
            warnings: [...requestWarnings, ...responseWarnings].join(t('common.listSeparator')),
        }));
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
    if (!after.catid) throw new Error(t('yapi.missingCategory'));
    if (!requestWarnings.length && Object.hasOwn(result, 'req_body_form')) {
        after.req_body_form = mergeParams(previous.req_body_form, result.req_body_form);
        after.req_body_type = result.req_body_type;
    }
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

module.exports = { createClient, normalizeBase, interfaceUrl, planSave, editable, previewFields, fingerprint };
