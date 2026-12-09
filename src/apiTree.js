const { basename, isAbsolute, relative, sep } = require('node:path');
const { t } = require('./i18n');

const GROUP_BY_KEY = 'apiTree.groupBy';

const METHOD_COLORS = {
    GET: 'charts.green',
    POST: 'charts.blue',
    PUT: 'charts.orange',
    PATCH: 'charts.orange',
    DELETE: 'charts.red',
};

/** 将路径分隔符统一转换为正斜线，便于跨平台解析模块与相对路径。 */
function toPosix(filePath) {
    return String(filePath || '').split(sep).join('/').replace(/\\/g, '/');
}

/** 识别路由路径的业务分组前缀（例如 /api/v1/orders/{id} -> /api/v1/orders）。 */
function extractPathPrefix(routePath) {
    const segments = String(routePath || '').split('/').filter(Boolean);
    const staticSegments = [];
    for (const seg of segments) {
        if (seg.startsWith('{') && seg.endsWith('}')) break;
        staticSegments.push(seg);
    }
    if (!staticSegments.length) return '/';
    const isGenericPrefix = seg => /^(?:api|v\d+)$/i.test(seg);
    let take = 1;
    if (isGenericPrefix(staticSegments[0]) && staticSegments.length >= 2) {
        take = 2;
        if (isGenericPrefix(staticSegments[1]) && staticSegments.length >= 3) {
            take = 3;
        }
    }
    return '/' + staticSegments.slice(0, take).join('/');
}

/** 根据文件路径与工作区根目录推导所属工作区与子模块名称。 */
function resolveModuleInfo(sourceFile, workspaceFolders = []) {
    const normalizedFile = toPosix(sourceFile);
    let matchedFolder;
    for (const folder of workspaceFolders) {
        const rel = relative(folder.fsPath, sourceFile);
        if (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)) {
            if (!matchedFolder || folder.fsPath.length > matchedFolder.fsPath.length) {
                matchedFolder = folder;
            }
        }
    }
    const relPath = matchedFolder ? toPosix(relative(matchedFolder.fsPath, sourceFile)) : normalizedFile;
    const match = /^(.*?)(?:^|\/)src\/main\/java\//.exec(relPath);
    const subModule = match ? match[1].replace(/^\/+|\/+$/g, '') : '';
    const folderName = matchedFolder ? (matchedFolder.name || basename(matchedFolder.fsPath)) : '';
    return {
        folderName,
        subModule,
        relativePath: relPath,
    };
}

/** 组装单个 Controller 节点的辅助描述（优先类注释，其次基础路径，附带接口数量）。 */
function formatControllerDescription(ownerDoc, ownerBasePath, count) {
    const hint = ownerDoc || ownerBasePath;
    return hint ? `${hint} · ${count}` : String(count);
}

/** 归一化搜索关键词（去除首尾空白）。 */
function normalizeSearchQuery(query) {
    return String(query || '').trim();
}

/** 按空格分词的不区分大小写过滤，所有关键词均需命中接口路径、方法、注释、Controller 或模块名。 */
function filterEndpoints(endpoints, query) {
    const tokens = normalizeSearchQuery(query).toLowerCase().split(/\s+/).filter(Boolean);
    if (!tokens.length) return endpoints;
    return endpoints.filter(ep => {
        const haystack = [
            ep.httpMethod,
            ep.path,
            ep.title,
            ep.methodName,
            ep.ownerName,
            ep.owner,
            ep.ownerDoc,
            ep.folderName,
            ep.subModule,
            ep.relativePath,
        ].filter(Boolean).join('\n').toLowerCase();
        return tokens.every(token => haystack.includes(token));
    });
}

/** 从已补充模块信息的接口列表构建树结构。 */
function buildTreeFromEnriched(enriched, { groupBy, workspaceFolders }) {
    if (!enriched.length) return [];

    if (groupBy === 'path') {
        const groups = new Map();
        for (const ep of enriched) {
            const prefix = extractPathPrefix(ep.path);
            if (!groups.has(prefix)) groups.set(prefix, []);
            groups.get(prefix).push(ep);
        }
        return [...groups.entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([prefix, list]) => {
                const children = list
                    .sort((a, b) => a.path.localeCompare(b.path) || a.httpMethod.localeCompare(b.httpMethod))
                    .map(toEndpointNode);
                return {
                    kind: 'prefix',
                    id: 'prefix:' + prefix,
                    label: prefix,
                    description: String(children.length),
                    prefix,
                    children,
                };
            });
    }

    // 按 Controller 分组：多根工作区或存在多个子模块时自动增加模块顶层。
    const moduleKeyFor = ep => {
        if (workspaceFolders.length > 1) {
            return ep.subModule ? `${ep.folderName}/${ep.subModule}` : (ep.folderName || 'default');
        }
        return ep.subModule || ep.folderName || 'default';
    };
    const distinctModules = new Set(enriched.map(moduleKeyFor));
    const useModuleLayer = workspaceFolders.length > 1 || distinctModules.size > 1;

    if (!useModuleLayer) {
        return groupByController(enriched);
    }

    const moduleGroups = new Map();
    for (const ep of enriched) {
        const key = moduleKeyFor(ep);
        if (!moduleGroups.has(key)) moduleGroups.set(key, []);
        moduleGroups.get(key).push(ep);
    }
    return [...moduleGroups.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([moduleName, list]) => ({
            kind: 'module',
            id: 'module:' + moduleName,
            label: moduleName,
            description: String(list.length),
            children: groupByController(list),
        }));
}

/** 将扁平接口列表构建为树结构，支持按关键词过滤及按 Controller（多模块自适应）或按路径前缀分组。 */
function buildApiTree(endpoints, options = {}) {
    const groupBy = options.groupBy === 'path' ? 'path' : 'controller';
    const workspaceFolders = options.workspaceFolders || [];
    if (!endpoints.length) return [];

    const enriched = endpoints.map(ep => {
        const info = resolveModuleInfo(ep.sourceFile, workspaceFolders);
        return { ...ep, ...info };
    });
    const filtered = filterEndpoints(enriched, options.query);
    return buildTreeFromEnriched(filtered, { groupBy, workspaceFolders });
}

/** 按 Controller 类分组并按源码行号排序其接口。 */
function groupByController(endpoints) {
    const controllers = new Map();
    for (const ep of endpoints) {
        const key = `${ep.sourceFile}::${ep.owner}`;
        if (!controllers.has(key)) {
            controllers.set(key, {
                owner: ep.owner,
                ownerName: ep.ownerName,
                ownerDoc: ep.ownerDoc,
                ownerBasePath: ep.ownerBasePath,
                ownerStart: ep.ownerStart || 1,
                sourceFile: ep.sourceFile,
                relativePath: ep.relativePath,
                items: [],
            });
        }
        controllers.get(key).items.push(ep);
    }
    return [...controllers.values()]
        .sort((a, b) => a.ownerName.localeCompare(b.ownerName) || a.owner.localeCompare(b.owner))
        .map(ctrl => {
            const children = ctrl.items
                .sort((a, b) => (a.start - b.start) || a.path.localeCompare(b.path) || a.httpMethod.localeCompare(b.httpMethod))
                .map(toEndpointNode);
            return {
                kind: 'controller',
                id: `controller:${ctrl.sourceFile}:${ctrl.owner}`,
                label: ctrl.ownerName,
                description: formatControllerDescription(ctrl.ownerDoc, ctrl.ownerBasePath, children.length),
                owner: ctrl.owner,
                ownerDoc: ctrl.ownerDoc,
                ownerBasePath: ctrl.ownerBasePath,
                ownerStart: ctrl.ownerStart,
                sourceFile: ctrl.sourceFile,
                relativePath: ctrl.relativePath,
                children,
            };
        });
}

/** 构造接口叶子节点数据结构。 */
function toEndpointNode(ep) {
    return {
        kind: 'endpoint',
        id: `endpoint:${ep.sourceFile}:${ep.start}:${ep.httpMethod}:${ep.path}`,
        httpMethod: ep.httpMethod,
        path: ep.path,
        title: ep.title,
        methodName: ep.methodName,
        owner: ep.owner,
        ownerName: ep.ownerName,
        sourceFile: ep.sourceFile,
        relativePath: ep.relativePath,
        start: ep.start,
        end: ep.end,
    };
}

/** 创建 VS Code 侧边栏 API 列表的 TreeDataProvider。 */
function createApiTreeProvider({ vscode, scanWorkspace, workspaceState, getWorkspaceFolders, onStateChange }) {
    const emitter = new vscode.EventEmitter();
    let groupBy = workspaceState?.get(GROUP_BY_KEY) === 'path' ? 'path' : 'controller';
    let searchQuery = '';
    let cachedEndpoints;
    let loadingPromise;

    function currentWorkspaceFolders() {
        return getWorkspaceFolders().map(folder => ({
            name: folder.name,
            fsPath: folder.uri.fsPath,
        }));
    }

    function notifyState(matchedCount, totalCount) {
        onStateChange?.({ query: searchQuery, matchedCount, totalCount });
    }

    async function loadEndpoints() {
        if (cachedEndpoints !== undefined) return cachedEndpoints;
        if (!loadingPromise) {
            loadingPromise = Promise.resolve()
                .then(() => scanWorkspace())
                .then(result => {
                    cachedEndpoints = Array.isArray(result) ? result : [];
                    return cachedEndpoints;
                })
                .catch(error => {
                    cachedEndpoints = [];
                    void vscode.window.showErrorMessage(t('ext.errorPrefix', { message: error.message }));
                    return cachedEndpoints;
                })
                .finally(() => {
                    loadingPromise = undefined;
                });
        }
        return loadingPromise;
    }

    const provider = {
        onDidChangeTreeData: emitter.event,
        getGroupBy: () => groupBy,
        getSearchQuery: () => searchQuery,
        setSearchQuery(query) {
            const next = normalizeSearchQuery(query);
            if (next === searchQuery) return searchQuery;
            searchQuery = next;
            if (cachedEndpoints !== undefined) {
                const workspaceFolders = currentWorkspaceFolders();
                const enriched = cachedEndpoints.map(ep => ({ ...ep, ...resolveModuleInfo(ep.sourceFile, workspaceFolders) }));
                const filtered = filterEndpoints(enriched, searchQuery);
                notifyState(filtered.length, cachedEndpoints.length);
            } else {
                notifyState(0, 0);
            }
            emitter.fire();
            return searchQuery;
        },
        clearSearch() {
            return provider.setSearchQuery('');
        },
        async setGroupBy(mode) {
            groupBy = mode === 'path' ? 'path' : 'controller';
            if (workspaceState?.update) await workspaceState.update(GROUP_BY_KEY, groupBy);
            emitter.fire();
        },
        async toggleGroupBy() {
            const next = groupBy === 'controller' ? 'path' : 'controller';
            await provider.setGroupBy(next);
            return next;
        },
        refresh() {
            cachedEndpoints = undefined;
            emitter.fire();
        },
        dispose() {
            emitter.dispose();
        },
        getTreeItem(element) {
            if (element.kind === 'module') {
                const item = new vscode.TreeItem(element.label, vscode.TreeItemCollapsibleState.Expanded);
                item.id = element.id;
                item.description = element.description;
                item.contextValue = 'module';
                item.iconPath = new vscode.ThemeIcon('package');
                return item;
            }
            if (element.kind === 'prefix') {
                const item = new vscode.TreeItem(element.label, vscode.TreeItemCollapsibleState.Expanded);
                item.id = element.id;
                item.description = element.description;
                item.contextValue = 'prefix';
                item.iconPath = new vscode.ThemeIcon('symbol-namespace');
                return item;
            }
            if (element.kind === 'controller') {
                const item = new vscode.TreeItem(element.label, vscode.TreeItemCollapsibleState.Expanded);
                item.id = element.id;
                item.description = element.description;
                item.contextValue = 'controller';
                item.iconPath = new vscode.ThemeIcon('symbol-class');
                if (element.sourceFile) item.resourceUri = vscode.Uri.file(element.sourceFile);
                item.tooltip = [
                    element.owner,
                    element.ownerDoc,
                    element.relativePath ? `${element.relativePath}:${element.ownerStart}` : '',
                ].filter(Boolean).join('\n');
                return item;
            }
            const item = new vscode.TreeItem(`${element.httpMethod} ${element.path}`, vscode.TreeItemCollapsibleState.None);
            item.id = element.id;
            item.description = element.title;
            item.contextValue = 'endpoint';
            const colorId = METHOD_COLORS[element.httpMethod] || 'charts.purple';
            item.iconPath = new vscode.ThemeIcon('symbol-method', new vscode.ThemeColor(colorId));
            item.tooltip = [
                `${element.httpMethod} ${element.path}`,
                element.title !== element.methodName ? element.title : '',
                `${element.owner}#${element.methodName}()`,
                element.relativePath ? `${element.relativePath}:${element.start}` : '',
            ].filter(Boolean).join('\n');
            item.command = {
                command: 'springYapi.openEndpoint',
                title: t('tree.openEndpoint'),
                arguments: [element],
            };
            return item;
        },
        async getChildren(element) {
            if (element) return element.children || [];
            const endpoints = await loadEndpoints();
            const workspaceFolders = currentWorkspaceFolders();
            const enriched = endpoints.map(ep => ({ ...ep, ...resolveModuleInfo(ep.sourceFile, workspaceFolders) }));
            const filtered = filterEndpoints(enriched, searchQuery);
            notifyState(filtered.length, endpoints.length);
            return buildTreeFromEnriched(filtered, { groupBy, workspaceFolders });
        },
    };

    return provider;
}

module.exports = {
    extractPathPrefix,
    resolveModuleInfo,
    filterEndpoints,
    buildApiTree,
    createApiTreeProvider,
};
