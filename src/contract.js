const { isAbsolute, relative, sep } = require('node:path');

const { t } = require('./i18n');

const mappings = {
    GetMapping: 'GET', PostMapping: 'POST', PutMapping: 'PUT', DeleteMapping: 'DELETE',
    PatchMapping: 'PATCH', RequestMapping: undefined,
};
const scalarTypes = {
    boolean: 'boolean', Boolean: 'boolean', byte: 'integer', Byte: 'integer',
    short: 'integer', Short: 'integer', int: 'integer', Integer: 'integer',
    long: 'integer', Long: 'integer', BigInteger: 'integer', BigDecimal: 'number',
    double: 'number', Double: 'number', float: 'number', Float: 'number',
    String: 'string', char: 'string', Character: 'string', UUID: 'string',
    LocalDate: 'string', LocalDateTime: 'string', Instant: 'string', Date: 'string',
    Object: 'object',
};
const listTypes = new Set(['List', 'Set', 'Collection', 'Iterable', 'ArrayList', 'HashSet']);
const multipartFileTypes = new Set(['MultipartFile', 'Part', 'FilePart']);
const transportTypes = new Set(['HttpServletRequest', 'HttpServletResponse', 'Principal', 'BindingResult', 'Model']);

/** 判断参数类型是否为文件上传类型（含数组与集合形式）。 */
function isMultipartFileType(type) {
    const name = shortName(type.name);
    if (multipartFileTypes.has(name)) return true;
    if ((name === '[]' || listTypes.has(name)) && type.args.length === 1) {
        return isMultipartFileType(type.args[0]);
    }
    return false;
}

/** 从 AST 类型文本中拆分最外层泛型参数，保留参数的声明上下文。 */
function parseType(text, owner) {
    const value = text.trim();
    if (value.endsWith('[]')) return { name: '[]', args: [parseType(value.slice(0, -2), owner)], owner };
    const open = value.indexOf('<');
    if (open < 0) return { name: value, args: [], owner };
    const args = [];
    let level = 0;
    let start = open + 1;
    for (let i = start; i < value.length - 1; i++) {
        if (value[i] === '<') level++;
        if (value[i] === '>') level--;
        if (value[i] === ',' && level === 0) {
            args.push(parseType(value.slice(start, i), owner));
            start = i + 1;
        }
    }
    args.push(parseType(value.slice(start, -1), owner));
    return { name: value.slice(0, open).trim(), args, owner };
}

/** 将实际类型参数代入字段或父类，跨包时延续实际类型的导入上下文。 */
function substitute(type, bindings) {
    if (bindings.has(type.name) && !type.args.length) return bindings.get(type.name);
    return { ...type, args: type.args.map(argument => substitute(argument, bindings)) };
}

/** 提取类型短名，方便识别 JDK 类型和读取接口注解。 */
function shortName(name) {
    return name.slice(name.lastIndexOf('.') + 1);
}

/** 以全名、嵌套声明、显式导入和同包类型为优先，唯一短名作为最后回退。 */
function resolveType(type, types) {
    const { name, owner } = type;
    const container = types.get(owner);
    const samePackage = container?.packageName ? container.packageName + '.' + name : name;
    const first = name.split('.')[0];
    const imports = (container?.imports || []).flatMap(item => {
        if (item.endsWith('.*')) return [item.slice(0, -1) + name];
        return shortName(item) === first ? [item + name.slice(first.length)] : [];
    });
    const exact = [name, owner + '.' + name, ...imports, samePackage].find(id => types.has(id));
    if (exact) return types.get(exact);
    const matches = [...types.values()].filter(item => item.name === name);
    return matches.length === 1 ? matches[0] : undefined;
}

/** 返回 Javadoc 首段，或者由 @param 指定的参数说明。 */
function description(doc, parameter) {
    if (parameter) {
        const matches = (doc || '').matchAll(/^\s*@param\s+(\S+)\s+([^\n]*(?:\n(?!\s*@)[^\n]*)*)/gm);
        for (const match of matches) {
            if (match[1] === parameter) return match[2].trim().replace(/\s+/g, ' ');
        }
        return '';
    }
    return (doc || '').trim().split(/\r?\n/, 1)[0].replace(/<[^>]+>/g, '').trim();
}

/** 提取字段的完整多行 Javadoc 说明（保留枚举值等后续行），忽略 @tag 段落。 */
function fieldDescription(doc) {
    if (!doc) return '';
    const bodyLines = [];
    for (const line of doc.split(/\r?\n/)) {
        if (/^\s*@[a-zA-Z]/.test(line)) break;
        bodyLines.push(line);
    }
    const text = bodyLines
        .join('\n')
        .replace(/<br\s*\/?>[ \t]*\n/gi, '\n')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/?[a-zA-Z][^>]*>/g, '');
    const cleaned = text.split('\n').map(line => line.trim());
    while (cleaned.length && !cleaned[0]) cleaned.shift();
    while (cleaned.length && !cleaned[cleaned.length - 1]) cleaned.pop();
    return cleaned.join('\n').replace(/\n{3,}/g, '\n\n');
}

/** 按仓库范围识别唯一可解析的泛型包装类，避免其他源码根目录影响当前服务。 */
function detectResponseWrapper(types, root) {
    const wrappers = new Set();
    for (const adviser of types.values()) {
        if (!adviser.responseWrapper) continue;
        if (root) {
            const path = relative(root, adviser.sourceFile);
            if (isAbsolute(path) || path === '..' || path.startsWith('..' + sep)) continue;
        }
        const wrapper = resolveType(parseType(adviser.responseWrapper, adviser.id), types);
        if (wrapper?.parameters.length === 1 && wrapper.fields.some(field => field.type === wrapper.parameters[0])) {
            wrappers.add(wrapper.id);
        }
    }
    return wrappers.size === 1 ? [...wrappers][0] : undefined;
}

/** 从设置读取字段列表，拒绝无法解释的配置值。 */
function ignoredNames(value, key) {
    if (value === undefined) return new Set();
    if (!Array.isArray(value) || value.some(name => typeof name !== 'string')) {
        throw new Error(t('contract.mustBeStringArray', { key }));
    }
    return new Set(value.map(name => name.trim()).filter(Boolean));
}

/** 同时接受源码字段名和序列化后的字段名。 */
function isIgnored(names, field, wireName) {
    return names.has(field.name) || names.has(wireName);
}

/** 使用 Jackson 的字段命名设置，允许字段级 @JsonProperty 指定外部名称。 */
function fieldName(field, owner, naming) {
    const explicit = field.annotations.JsonProperty?.value;
    if (typeof explicit === 'string' && explicit) return explicit;
    const snake = naming === 'snake_case' || /SnakeCase/.test(owner.annotations.JsonNaming?.value?.expression || '');
    return snake ? field.name.replace(/([a-z\d])([A-Z])/g, '$1_$2')
        .replace(/([A-Z])([A-Z][a-z])/g, '$1_$2').toLowerCase() : field.name;
}

/** 将 DTO、容器和继承关系生成为 JSON Schema，报告无法可靠解析的类型。 */
function makeSchema(type, state, ancestors = new Set()) {
    const name = shortName(type.name);
    const [value, mapValue] = type.args;
    if (name === 'ResponseEntity' && value) return makeSchema(value, state, ancestors);
    if (name === '[]' || listTypes.has(name)) {
        return { type: 'array', items: value ? makeSchema(value, state, ancestors) : {} };
    }
    if (name === 'Map' || name === 'HashMap' || name === 'LinkedHashMap') {
        return { type: 'object', additionalProperties: mapValue ? makeSchema(mapValue, state, ancestors) : true };
    }
    const declaration = resolveType(type, state.types);
    if (!declaration && Object.hasOwn(scalarTypes, name)) return { type: scalarTypes[name] };
    if (!declaration || ancestors.has(declaration.id)) {
        state.warnings.add(declaration
            ? t('contract.circularRef', { id: declaration.id })
            : t('contract.typeNotFound', { name: type.name }));
        return {};
    }
    if (declaration.isEnum) return { type: 'string', enum: declaration.enumValues };
    const seen = new Set([...ancestors, declaration.id]);
    const bindings = new Map(declaration.parameters.map((parameter, i) => [parameter, type.args[i]])
        .filter(([, argument]) => argument));
    const resolve = text => makeSchema(substitute(parseType(text, declaration.id), bindings), state, seen);
    const parent = declaration.parent ? resolve(declaration.parent) : {};
    const fields = new Map(Object.entries(parent.properties || {}));
    const required = new Set(parent.required || []);
    for (const field of declaration.fields) {
        const tags = field.annotations;
        const key = fieldName(field, declaration, state.naming);
        if (isIgnored(state.ignored, field, key)
            || (tags.JsonIgnore && tags.JsonIgnore.value !== false)
            || tags.JSONField?.[state.direction === 'request' ? 'deserialize' : 'serialize'] === false
            || tags.JsonProperty?.access?.expression?.endsWith(state.direction === 'request' ? '.READ_ONLY' : '.WRITE_ONLY')) {
            fields.delete(key);
            required.delete(key);
            continue;
        }
        const comment = fieldDescription(field.doc);
        fields.set(key, { ...resolve(field.type), ...(comment ? { description: comment } : {}) });
        if (tags.NotNull || tags.NotBlank || tags.NotEmpty || tags.JsonProperty?.required === true) required.add(key);
    }
    return {
        type: 'object',
        properties: Object.fromEntries(fields),
        ...(required.size ? { required: [...required] } : {}),
    };
}

/** 判断方法是否来自 @FeignClient 接口。 */
function isFeignMethod(method) {
    return method?.ownerKind === 'feign'
        || (!Object.hasOwn(method?.ownerAnnotations || {}, 'RestController')
            && !Object.hasOwn(method?.ownerAnnotations || {}, 'Controller')
            && Object.hasOwn(method?.ownerAnnotations || {}, 'FeignClient'));
}

/** 读取 @FeignClient 的服务名（name 或 value）。 */
function feignServiceName(ownerAnnotations = {}) {
    const feign = ownerAnnotations.FeignClient;
    if (!feign) return '';
    const raw = feign.name ?? feign.value;
    return typeof raw === 'string' ? raw.trim() : '';
}

/** 读取 @FeignClient 的静态 path 前缀（不将服务名 value/name 视为路径）。 */
function feignBasePath(ownerAnnotations = {}) {
    const feign = ownerAnnotations.FeignClient;
    if (!feign || feign.path === undefined) return '';
    if (typeof feign.path !== 'string' || /\$\{/.test(feign.path)) {
        throw new Error(t('contract.dynamicRoutePath'));
    }
    return feign.path;
}

/** 组合类/接口级路径前缀（@FeignClient.path 优先于类级 @RequestMapping）。 */
function ownerBasePaths(ownerAnnotations = {}) {
    const feignPath = feignBasePath(ownerAnnotations);
    const mappingPaths = routePaths(ownerAnnotations.RequestMapping);
    if (!feignPath) return mappingPaths;
    return mappingPaths.map(base => routePath(feignPath, base));
}

/** 将 @SpringQueryMap 标注的 DTO 展开为扁平的查询参数列表。 */
function expandQueryMap(type, state, ancestors = new Set(), prefix = '') {
    const name = shortName(type.name);
    if (name === 'Map' || name === 'HashMap' || name === 'LinkedHashMap') {
        return null;
    }
    const declaration = resolveType(type, state.types);
    if (!declaration || ancestors.has(declaration.id)) {
        state.warnings.add(declaration
            ? t('contract.circularRef', { id: declaration.id })
            : t('contract.typeNotFound', { name: type.name }));
        return [];
    }
    if (declaration.isEnum) return [];
    const seen = new Set([...ancestors, declaration.id]);
    const bindings = new Map(declaration.parameters.map((parameter, i) => [parameter, type.args[i]])
        .filter(([, argument]) => argument));
    const entries = new Map();
    if (declaration.parent) {
        const parentEntries = expandQueryMap(
            substitute(parseType(declaration.parent, declaration.id), bindings),
            state,
            seen,
            prefix,
        );
        for (const entry of parentEntries || []) {
            entries.set(entry.name, entry);
        }
    }
    for (const field of declaration.fields) {
        const tags = field.annotations;
        const wireName = fieldName(field, declaration, state.naming);
        const fullName = prefix ? `${prefix}.${wireName}` : wireName;
        if (isIgnored(state.ignored, field, wireName)
            || (prefix && state.ignored.has(fullName))
            || (tags.JsonIgnore && tags.JsonIgnore.value !== false)
            || tags.JSONField?.deserialize === false
            || tags.JsonProperty?.access?.expression?.endsWith('.READ_ONLY')) {
            entries.delete(fullName);
            continue;
        }
        const resolvedFieldType = substitute(parseType(field.type, declaration.id), bindings);
        const fieldShortName = shortName(resolvedFieldType.name);
        const fieldDecl = !Object.hasOwn(scalarTypes, fieldShortName)
            && fieldShortName !== '[]'
            && !listTypes.has(fieldShortName)
            && fieldShortName !== 'Map'
            && fieldShortName !== 'HashMap'
            && fieldShortName !== 'LinkedHashMap'
            ? resolveType(resolvedFieldType, state.types)
            : undefined;
        if (fieldDecl && !fieldDecl.isEnum) {
            const nested = expandQueryMap(resolvedFieldType, state, seen, fullName);
            for (const entry of nested || []) {
                entries.set(entry.name, entry);
            }
            continue;
        }
        const required = Boolean(tags.NotNull || tags.NotBlank || tags.NotEmpty || tags.JsonProperty?.required === true);
        entries.set(fullName, {
            name: fullName,
            required: required ? '1' : '0',
            desc: fieldDescription(field.doc),
        });
    }
    return [...entries.values()];
}

/** 读取 Spring 路由注解的别名与多个路径，并拒绝不能静态解析的值。 */
function routePaths(annotation = {}) {
    const value = annotation.path ?? annotation.value ?? '';
    const paths = Array.isArray(value) ? value : [value];
    if (paths.some(item => typeof item !== 'string' || /\$\{/.test(item))) {
        throw new Error(t('contract.dynamicRoutePath'));
    }
    return paths.length ? paths : [''];
}

/** 规范路径拼接并保留尾斜线，避免匹配到不同的 YApi 接口。 */
function routePath(base, path) {
    const prefix = base.replace(/^\/+|\/+$/g, '');
    const suffix = path.replace(/^\/+/, '');
    let joined = '/' + [prefix, suffix].filter(Boolean).join('/');
    if (path === '/' && prefix) joined += '/';
    if (!path && base.endsWith('/') && prefix) joined += '/';
    return joined.replace(/\{([\w-]+):[^{}]+\}/g, '{$1}');
}

/** 提取单个 Spring MVC / FeignClient 方法声明的全部路由（展开多路径与多 HTTP 方法）。 */
function routesForMethod(method) {
    const route = Object.keys(mappings).find(name => Object.hasOwn(method.annotations, name));
    if (!route) return [];
    const annotation = method.annotations[route];
    const owner = method.ownerAnnotations.RequestMapping ?? {};
    const constraint = item => [item.method].flat().filter(Boolean).map(value => shortName(value.expression || ''));
    const classMethods = constraint(owner);
    const methodNames = mappings[route] ? [mappings[route]] : constraint(annotation);
    const verbs = methodNames.length ? methodNames : classMethods;
    if (!verbs.length || verbs.some(verb => !/^(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS|TRACE)$/.test(verb))) {
        throw new Error(t('contract.missingHttpMethod'));
    }
    const routes = ownerBasePaths(method.ownerAnnotations).flatMap(base => routePaths(annotation)
        .flatMap(path => verbs.map(verb => ({ ...method, path: routePath(base, path), httpMethod: verb }))));
    return [...new Map(routes.map(item => [item.httpMethod + ' ' + item.path, item])).values()];
}

/** 取出用户光标所在方法的路径和 HTTP 动词；多路由保留供用户选择。 */
function selectRoutes(scan, line) {
    const method = scan.methods.find(item => line >= item.start && line <= item.end);
    return method ? routesForMethod(method) : [];
}

/** 提取当前 Java 文件中所有 Spring MVC 方法的路由并按方法与路径去重。 */
function selectAllRoutes(scan) {
    const all = scan.methods.flatMap(method => routesForMethod(method));
    return [...new Map(all.map(item => [item.httpMethod + ' ' + item.path, item])).values()];
}

/** 提取工作区全部可静态解析的 Spring MVC / FeignClient 路由，单条动态/异常路由容错跳过。 */
function extractWorkspaceRoutes(scan) {
    const dedup = new Map();
    for (const method of scan.methods || []) {
        let routes;
        try {
            routes = routesForMethod(method);
        } catch {
            continue;
        }
        let ownerBasePath = '';
        try {
            const bases = ownerBasePaths(method.ownerAnnotations).filter(Boolean);
            if (bases.length === 1) ownerBasePath = routePath(bases[0], '');
        } catch {
            ownerBasePath = '';
        }
        const ownerName = shortName(method.owner || '');
        const ownerDoc = description(method.ownerDoc);
        const ownerStart = method.ownerStart || 1;
        const isFeign = isFeignMethod(method);
        const ownerKind = isFeign ? 'feign' : 'controller';
        const feignName = isFeign ? feignServiceName(method.ownerAnnotations) : '';
        const sourceFile = method.sourceFile || '';
        for (const route of routes) {
            const key = sourceFile + '::' + route.httpMethod + ' ' + route.path;
            if (dedup.has(key)) continue;
            dedup.set(key, {
                httpMethod: route.httpMethod,
                path: route.path,
                title: description(route.doc) || route.name,
                methodName: route.name,
                owner: route.owner,
                ownerName,
                ownerDoc,
                ownerBasePath,
                ownerStart,
                ownerKind,
                feignName,
                sourceFile,
                start: route.start,
                end: route.end,
            });
        }
    }
    return [...dedup.values()];
}

/** 将 Spring 参数及其默认值转换为 YApi 的路径、查询或请求头条目。 */
function parameter(bindingName, binding, javaParameter, method) {
    const wireName = binding.name || binding.value || javaParameter.name;
    if (typeof wireName !== 'string') throw new Error(t('contract.unresolvedParamName', { name: javaParameter.name }));
    const hasDefault = typeof binding.defaultValue === 'string'
        || (binding.defaultValue !== undefined && !/DEFAULT_NONE$/.test(binding.defaultValue.expression || ''));
    if (hasDefault && typeof binding.defaultValue !== 'string') {
        throw new Error(t('contract.unresolvedParamDefault', { name: wireName }));
    }
    const required = binding.required !== false && !hasDefault;
    return {
        name: wireName,
        ...(bindingName !== 'PathVariable' ? { required: required ? '1' : '0' } : {}),
        desc: description(method.doc, javaParameter.name),
        ...(hasDefault ? { example: binding.defaultValue } : {}),
    };
}

/** 生成一个 YApi 接口的候选字段，并区分可安全更新的请求和响应结构。 */
function makeContract(route, scan, settings = {}) {
    const types = new Map(scan.types.map(item => [item.id, item]));
    const request = {
        types,
        naming: settings.fieldNaming,
        warnings: new Set(),
        direction: 'request',
        ignored: ignoredNames(settings.ignoreRequestFields, 'ignoreRequestFields'),
    };
    const response = {
        ...request,
        warnings: new Set(),
        direction: 'response',
        ignored: ignoredNames(settings.ignoreResponseFields, 'ignoreResponseFields'),
    };
    const result = {
        method: route.httpMethod,
        path: route.path,
        title: description(route.doc) || route.name,
        req_params: [], req_query: [], req_headers: [],
    };
    let hasFormBody = false;
    const reqBodyForm = [];
    const pushFormField = (bindingName, binding, item, file) => {
        hasFormBody = true;
        const entry = parameter(bindingName, binding, item, route);
        if (!isIgnored(request.ignored, item, entry.name)) {
            const { name, ...rest } = entry;
            reqBodyForm.push({ name, type: file ? 'file' : 'text', ...rest });
        }
    };
    const bindings = { PathVariable: 'req_params', RequestParam: 'req_query', RequestHeader: 'req_headers' };
    for (const item of route.parameters) {
        const paramType = parseType(item.type, route.owner);
        const isFile = isMultipartFileType(paramType);
        const tag = Object.keys(bindings).find(name => Object.hasOwn(item.annotations, name));
        if (Object.hasOwn(item.annotations, 'RequestPart')) {
            pushFormField('RequestPart', item.annotations.RequestPart, item, isFile);
        } else if (tag === 'RequestParam' && isFile) {
            pushFormField('RequestParam', item.annotations.RequestParam, item, true);
        } else if (tag) {
            const entry = parameter(tag, item.annotations[tag], item, route);
            if (tag !== 'RequestParam' || !isIgnored(request.ignored, item, entry.name)) {
                result[bindings[tag]].push(entry);
            }
        } else if (Object.hasOwn(item.annotations, 'SpringQueryMap')) {
            const expanded = expandQueryMap(paramType, request);
            if (expanded === null) {
                request.warnings.add(t('contract.unresolvedParamBinding', { name: item.name }));
            } else {
                result.req_query.push(...expanded);
            }
        } else if (item.annotations.RequestBody) {
            result.req_body_type = 'json';
            result.req_body_is_json_schema = true;
            result.req_body_other = JSON.stringify(makeSchema(paramType, request));
        } else if (!transportTypes.has(shortName(item.type))) {
            if (isFile && !item.annotations.ModelAttribute) {
                pushFormField('RequestPart', { required: false }, item, true);
            } else if (Object.hasOwn(scalarTypes, shortName(item.type)) && !item.annotations.ModelAttribute) {
                if (!request.ignored.has(item.name)) {
                    result.req_query.push(parameter('RequestParam', { required: false }, item, route));
                }
            } else {
                request.warnings.add(t('contract.unresolvedParamBinding', { name: item.name }));
            }
        }
    }
    if (hasFormBody) {
        result.req_body_type = 'form';
        result.req_body_form = reqBodyForm;
    }
    const pathNames = [...route.path.matchAll(/\{([^{}]+)\}/g)].map(match => match[1]);
    result.req_params = pathNames.map(name =>
        result.req_params.find(item => item.name === name) || { name, desc: '' });
    const type = parseType(route.returnType, route.owner);
    const wrapper = isFeignMethod(route)
        ? undefined
        : (settings.responseWrapper?.trim() || detectResponseWrapper(types, settings.projectRoot));
    const bodyType = shortName(type.name) === 'ResponseEntity' && type.args[0] ? type.args[0] : type;
    const skipWrapper = route.annotations.NoResponseWrapper || route.ownerAnnotations.NoResponseWrapper
        || shortName(bodyType.name) === 'String' || shortName(bodyType.name) === shortName(wrapper || '');
    const wrap = wrapper && !skipWrapper;
    if (type.name !== 'void' || wrap) {
        const value = ['void', 'Void'].includes(bodyType.name) ? parseType('Object', route.owner) : bodyType;
        const wrapped = wrap ? { name: wrapper, args: [value], owner: route.owner } : value;
        result.res_body_type = 'json';
        result.res_body_is_json_schema = true;
        result.res_body = JSON.stringify(makeSchema(wrapped, response));
    }
    return {
        result,
        requestWarnings: [...request.warnings],
        responseWarnings: [...response.warnings],
    };
}

module.exports = { selectRoutes, selectAllRoutes, extractWorkspaceRoutes, makeContract };
