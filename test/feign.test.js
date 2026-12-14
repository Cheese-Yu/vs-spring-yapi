const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { existsSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { selectRoutes, selectAllRoutes, extractWorkspaceRoutes, makeContract } = require('../src/contract');
const { buildApiTree, createApiTreeProvider } = require('../src/apiTree');
const { scanJava, scanWorkspaceJava } = require('../src/java');
const { setLanguage } = require('../src/i18n');

setLanguage('zh-cn');

const extensionRoot = path.resolve(__dirname, '..');
const hasTreeSitter = (() => {
    if (existsSync(path.join(extensionRoot, 'out', 'parser', 'tree-sitter.cjs'))) return true;
    try {
        require.resolve('web-tree-sitter');
        return true;
    } catch {
        return false;
    }
})();

/** 构造模拟的 FeignClient 扫描结果，便于在纯单测中验证路由、SpringQueryMap 和响应包装行为。 */
function createFeignScan() {
    const types = [
        {
            id: 'com.demo.dto.BasePageQuery',
            name: 'BasePageQuery',
            packageName: 'com.demo.dto',
            imports: [],
            parameters: [],
            fields: [
                { name: 'pageNo', type: 'Integer', doc: '页码', annotations: {} },
                { name: 'tenantId', type: 'String', doc: '租户ID', annotations: {} },
            ],
            annotations: {},
            parent: '',
            enumValues: [],
            isEnum: false,
        },
        {
            id: 'com.demo.dto.Filter',
            name: 'Filter',
            packageName: 'com.demo.dto',
            imports: [],
            parameters: [],
            fields: [
                { name: 'keyword', type: 'String', doc: '关键字', annotations: {} },
            ],
            annotations: {},
            parent: '',
            enumValues: [],
            isEnum: false,
        },
        {
            id: 'com.demo.dto.UserStatus',
            name: 'UserStatus',
            packageName: 'com.demo.dto',
            imports: [],
            parameters: [],
            fields: [],
            annotations: {},
            parent: '',
            enumValues: ['ACTIVE', 'DISABLED'],
            isEnum: true,
        },
        {
            id: 'com.demo.dto.UserQuery',
            name: 'UserQuery',
            packageName: 'com.demo.dto',
            imports: [],
            parameters: [],
            fields: [
                { name: 'username', type: 'String', doc: '用户名', annotations: { NotBlank: {} } },
                { name: 'deptId', type: 'Long', doc: '部门ID', annotations: { JsonProperty: { value: 'dept_id' } } },
                { name: 'status', type: 'UserStatus', doc: '状态\nACTIVE-启用\nDISABLED-禁用', annotations: {} },
                { name: 'tags', type: 'List<String>', doc: '标签列表', annotations: {} },
                { name: 'filter', type: 'Filter', doc: '过滤条件', annotations: {} },
                { name: 'secret', type: 'String', doc: '内部字段', annotations: { JsonIgnore: {} } },
                { name: 'readOnlyField', type: 'String', doc: '只读字段', annotations: { JsonProperty: { access: { expression: 'JsonProperty.Access.READ_ONLY' } } } },
            ],
            annotations: {},
            parent: 'BasePageQuery',
            enumValues: [],
            isEnum: false,
        },
        {
            id: 'com.demo.dto.UserDTO',
            name: 'UserDTO',
            packageName: 'com.demo.dto',
            imports: [],
            parameters: [],
            fields: [
                { name: 'id', type: 'Long', doc: '用户ID', annotations: {} },
                { name: 'name', type: 'String', doc: '姓名', annotations: {} },
            ],
            annotations: {},
            parent: '',
            enumValues: [],
            isEnum: false,
        },
        {
            id: 'com.demo.dto.Envelope',
            name: 'Envelope',
            packageName: 'com.demo.dto',
            imports: [],
            parameters: ['T'],
            fields: [
                { name: 'code', type: 'Integer', doc: '', annotations: {} },
                { name: 'data', type: 'T', doc: '', annotations: {} },
            ],
            annotations: {},
            parent: '',
            enumValues: [],
            isEnum: false,
        },
        {
            id: 'com.demo.web.GlobalAdvice',
            name: 'GlobalAdvice',
            packageName: 'com.demo.web',
            imports: ['com.demo.dto.Envelope'],
            parameters: [],
            fields: [],
            annotations: { RestControllerAdvice: {} },
            parent: '',
            enumValues: [],
            isEnum: false,
            responseWrapper: 'Envelope',
            sourceFile: '/repo/src/main/java/com/demo/web/GlobalAdvice.java',
        },
        {
            id: 'com.demo.client.UserFeignClient',
            name: 'UserFeignClient',
            packageName: 'com.demo.client',
            imports: ['com.demo.dto.*'],
            parameters: [],
            fields: [],
            annotations: {
                FeignClient: { name: 'user-service', path: '/api/users' },
            },
            parent: '',
            enumValues: [],
            isEnum: false,
        },
    ];

    const methods = [
        {
            owner: 'com.demo.client.UserFeignClient',
            ownerDoc: '用户服务 Feign 客户端',
            ownerStart: 5,
            ownerKind: 'feign',
            sourceFile: '/repo/user-client/src/main/java/com/demo/client/UserFeignClient.java',
            name: 'search',
            doc: '分页查询用户',
            start: 10,
            end: 12,
            returnType: 'List<UserDTO>',
            parameters: [
                { name: 'query', type: 'UserQuery', doc: null, annotations: { SpringQueryMap: {} } },
                { name: 'traceId', type: 'String', doc: null, annotations: { RequestHeader: { value: 'X-Trace-Id' } } },
            ],
            annotations: { GetMapping: { value: '/search' } },
            ownerAnnotations: {
                FeignClient: { name: 'user-service', path: '/api/users' },
            },
        },
        {
            owner: 'com.demo.client.UserFeignClient',
            ownerDoc: '用户服务 Feign 客户端',
            ownerStart: 5,
            ownerKind: 'feign',
            sourceFile: '/repo/user-client/src/main/java/com/demo/client/UserFeignClient.java',
            name: 'searchWithMap',
            doc: 'Map 查询参数',
            start: 14,
            end: 16,
            returnType: 'UserDTO',
            parameters: [
                { name: 'params', type: 'Map<String, Object>', doc: null, annotations: { SpringQueryMap: {} } },
            ],
            annotations: { GetMapping: { value: '/map-search' } },
            ownerAnnotations: {
                FeignClient: { name: 'user-service', path: '/api/users' },
            },
        },
    ];

    return { types, methods };
}

test('@FeignClient 仅拼接 path 而不拼接服务名，支持叠加 @RequestMapping 且拒绝动态占位符', () => {
    const baseMethod = {
        owner: 'com.demo.client.OrderClient',
        ownerDoc: null,
        ownerStart: 1,
        ownerKind: 'feign',
        sourceFile: '/repo/OrderClient.java',
        name: 'getOrder',
        doc: '查询订单',
        start: 5,
        end: 6,
        returnType: 'String',
        parameters: [],
        annotations: { GetMapping: { value: '/{id}' } },
    };

    // 仅有服务名 value，无 path -> 不将服务名拼入路径
    const serviceNameOnly = selectAllRoutes({
        types: [],
        methods: [{ ...baseMethod, ownerAnnotations: { FeignClient: { value: 'order-service' } } }],
    });
    assert.equal(serviceNameOnly[0].path, '/{id}');

    // 同时存在 FeignClient.path 与类级 @RequestMapping -> 按 FeignClient.path + RequestMapping + 方法路径拼接
    const combined = selectAllRoutes({
        types: [],
        methods: [{
            ...baseMethod,
            ownerAnnotations: {
                FeignClient: { name: 'order-service', path: '/internal' },
                RequestMapping: { value: '/orders' },
            },
        }],
    });
    assert.equal(combined[0].path, '/internal/orders/{id}');

    // FeignClient.path 包含动态占位符 -> 抛出异常；工作区扫描容错跳过
    const dynamicScan = {
        types: [],
        methods: [{
            ...baseMethod,
            ownerAnnotations: {
                FeignClient: { name: 'order-service', path: '${order.api.path}' },
            },
        }],
    };
    assert.throws(() => selectAllRoutes(dynamicScan), /静态解析/);
    assert.deepEqual(extractWorkspaceRoutes(dynamicScan), []);
});

test('@FeignClient 展开 @SpringQueryMap（含继承、嵌套、注释、忽略字段）且不自动套用响应包装', () => {
    const scan = createFeignScan();
    const [route] = selectRoutes(scan, 11);
    assert.equal(route.path, '/api/users/search');

    const contract = makeContract(route, scan, {
        projectRoot: '/repo',
        responseWrapper: 'com.demo.dto.Envelope',
        ignoreRequestFields: ['tenantId'],
    });

    assert.deepEqual(contract.requestWarnings, []);
    assert.deepEqual(contract.responseWarnings, []);
    assert.deepEqual(contract.result.req_headers, [
        { name: 'X-Trace-Id', required: '1', desc: '' },
    ]);
    assert.deepEqual(contract.result.req_query, [
        { name: 'pageNo', required: '0', desc: '页码' },
        { name: 'username', required: '1', desc: '用户名' },
        { name: 'dept_id', required: '0', desc: '部门ID' },
        { name: 'status', required: '0', desc: '状态\nACTIVE-启用\nDISABLED-禁用' },
        { name: 'tags', required: '0', desc: '标签列表' },
        { name: 'filter.keyword', required: '0', desc: '关键字' },
    ]);

    // FeignClient 返回类型直接是 List<UserDTO>，不会被本地 ResponseBodyAdvice 或 responseWrapper 包裹
    const resSchema = JSON.parse(contract.result.res_body);
    assert.equal(resSchema.type, 'array');
    assert.deepEqual(Object.keys(resSchema.items.properties), ['id', 'name']);

    // @SpringQueryMap Map<String, Object> 给出未解析告警
    const [mapRoute] = selectRoutes(scan, 15);
    const mapContract = makeContract(mapRoute, scan, {});
    assert.equal(mapContract.requestWarnings.length, 1);
    assert.match(mapContract.requestWarnings[0], /params/);
});

test('API 列表区分展示 @FeignClient 节点（symbol-interface 图标、Feign 描述与服务名 Tooltip）', async () => {
    const scan = createFeignScan();
    const endpoints = extractWorkspaceRoutes(scan);
    assert.equal(endpoints.length, 2);
    assert.equal(endpoints[0].ownerKind, 'feign');
    assert.equal(endpoints[0].feignName, 'user-service');

    const tree = buildApiTree(endpoints, {
        groupBy: 'controller',
        workspaceFolders: [{ name: 'repo', fsPath: '/repo' }],
    });
    assert.equal(tree.length, 1);
    assert.equal(tree[0].label, 'UserFeignClient');
    assert.equal(tree[0].description, 'Feign · 用户服务 Feign 客户端 · 2');
    assert.equal(tree[0].ownerKind, 'feign');

    const mockVscode = {
        EventEmitter: class {
            constructor() { this.event = () => ({ dispose: () => {} }); }
            fire() {}
            dispose() {}
        },
        TreeItem: class {
            constructor(label, collapsibleState) { this.label = label; this.collapsibleState = collapsibleState; }
        },
        TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
        ThemeIcon: class { constructor(id, color) { this.id = id; this.color = color; } },
        ThemeColor: class { constructor(id) { this.id = id; } },
        Uri: { file: fsPath => ({ scheme: 'file', fsPath }) },
        window: { showErrorMessage: () => {} },
    };

    const provider = createApiTreeProvider({
        vscode: mockVscode,
        scanWorkspace: async () => endpoints,
        getWorkspaceFolders: () => [{ name: 'repo', uri: { fsPath: '/repo' } }],
    });
    const roots = await provider.getChildren();
    const item = provider.getTreeItem(roots[0]);
    assert.equal(item.iconPath.id, 'symbol-interface');
    assert.match(item.tooltip, /@FeignClient\(user-service\)/);
});

test('多根工作区按每个文件夹 URI 独立读取 springYapi.includeFeignClients 并响应文件夹级配置变更', async () => {
    const Module = require('node:module');
    const originalLoad = Module._load;
    const scanCalls = [];
    let treeProvider;
    let configChangeListener;
    const changeEvents = [];

    const folderA = { name: 'service-a', uri: { scheme: 'file', fsPath: '/ws/service-a' } };
    const folderB = { name: 'service-b', uri: { scheme: 'file', fsPath: '/ws/service-b' } };
    const folderSettings = new Map([
        [folderA.uri.fsPath, false],
        [folderB.uri.fsPath, true],
    ]);

    const mockVscode = {
        env: { language: 'zh-cn' },
        EventEmitter: class {
            constructor() { this.event = listener => { this.listener = listener; return { dispose: () => {} }; }; }
            fire() { changeEvents.push(true); if (this.listener) this.listener(); }
            dispose() {}
        },
        RelativePattern: class {
            constructor(base, pattern) { this.base = base; this.pattern = pattern; }
        },
        TreeItem: class {
            constructor(label, collapsibleState) { this.label = label; this.collapsibleState = collapsibleState; }
        },
        TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
        ThemeIcon: class { constructor(id, color) { this.id = id; this.color = color; } },
        ThemeColor: class { constructor(id) { this.id = id; } },
        Uri: { file: fsPath => ({ scheme: 'file', fsPath }) },
        commands: { registerCommand: () => ({ dispose: () => {} }) },
        window: {
            createTreeView: (_id, opts) => { treeProvider = opts.treeDataProvider; return { dispose: () => {} }; },
            showErrorMessage: () => {},
            showInformationMessage: () => {},
        },
        workspace: {
            workspaceFolders: [folderA, folderB],
            registerTextDocumentContentProvider: () => ({ dispose: () => {} }),
            onDidCloseTextDocument: () => ({ dispose: () => {} }),
            onDidChangeConfiguration: listener => { configChangeListener = listener; return { dispose: () => {} }; },
            findFiles: async pattern => [{ fsPath: `${pattern.base.fsPath}/src/main/java/Client.java` }],
            getConfiguration: (_section, scope) => ({
                get: (key, fallback) => {
                    if (key !== 'includeFeignClients') return fallback;
                    return scope && folderSettings.has(scope.fsPath) ? folderSettings.get(scope.fsPath) : fallback;
                },
            }),
        },
    };

    const javaMock = {
        scanJava: async () => ({ types: [], methods: [] }),
        scanJavaSource: async () => ({ types: [], methods: [] }),
        scanWorkspaceJava: async ({ files, includeFeignClients }) => {
            scanCalls.push({ files, includeFeignClients });
            return { types: [], methods: [] };
        },
    };

    const extensionPath = require.resolve('../src/extension');
    delete require.cache[extensionPath];
    Module._load = function (request, parent, isMain) {
        if (request === 'vscode') return mockVscode;
        if (request === './java' && parent?.filename === extensionPath) return javaMock;
        return originalLoad.call(this, request, parent, isMain);
    };
    try {
        const { activate } = require('../src/extension');
        activate({ extensionPath: extensionRoot, subscriptions: [], workspaceState: { get: () => undefined } });
        await treeProvider.getChildren();

        assert.deepEqual(scanCalls, [
            { files: ['/ws/service-a/src/main/java/Client.java'], includeFeignClients: false },
            { files: ['/ws/service-b/src/main/java/Client.java'], includeFeignClients: true },
        ]);

        // 仅针对某个文件夹触发配置变更时，也应刷新 API 列表
        changeEvents.length = 0;
        configChangeListener({
            affectsConfiguration: (section, scope) => (
                section === 'springYapi.includeFeignClients' && scope?.fsPath === folderA.uri.fsPath
            ),
        });
        assert.equal(changeEvents.length, 1);
    } finally {
        Module._load = originalLoad;
        delete require.cache[extensionPath];
    }
});

test('源码解析集成：扫描 @FeignClient 接口文件并响应 includeFeignClients 开关', { skip: !hasTreeSitter }, async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'spring-yapi-feign-'));
    try {
        const dtoFile = path.join(tempDir, 'UserQuery.java');
        const feignFile = path.join(tempDir, 'UserFeignClient.java');
        await Promise.all([
            fs.writeFile(dtoFile, [
                'package com.demo;',
                'public class UserQuery {',
                '  /** 用户名 */',
                '  @NotBlank private String username;',
                '}',
            ].join('\n')),
            fs.writeFile(feignFile, [
                'package com.demo;',
                '/** 用户 Feign */',
                '@FeignClient(name = "user-service", path = "/api/users")',
                'public interface UserFeignClient {',
                '  /** 查询用户 */',
                '  @GetMapping("/list")',
                '  String list(@SpringQueryMap UserQuery query);',
                '}',
            ].join('\n')),
        ]);

        // 默认 includeFeignClients = true 时工作区扫描包含 FeignClient
        const included = await scanWorkspaceJava({ extensionPath: extensionRoot, files: [feignFile, dtoFile] });
        const includedRoutes = extractWorkspaceRoutes(included);
        assert.equal(includedRoutes.length, 1);
        assert.equal(includedRoutes[0].path, '/api/users/list');
        assert.equal(includedRoutes[0].ownerKind, 'feign');
        assert.equal(includedRoutes[0].feignName, 'user-service');

        // includeFeignClients = false 时工作区扫描跳过 FeignClient
        const excluded = await scanWorkspaceJava({
            extensionPath: extensionRoot,
            files: [feignFile, dtoFile],
            includeFeignClients: false,
        });
        assert.deepEqual(extractWorkspaceRoutes(excluded), []);

        // 单文件 scanJava 始终支持 FeignClient 与 @SpringQueryMap
        const single = await scanJava({ extensionPath: extensionRoot, source: feignFile, files: [dtoFile] });
        const [route] = selectAllRoutes(single);
        const contract = makeContract(route, single, {});
        assert.deepEqual(contract.result.req_query, [
            { name: 'username', required: '1', desc: '用户名' },
        ]);
    } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
    }
});
