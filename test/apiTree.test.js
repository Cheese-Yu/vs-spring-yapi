const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { existsSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { before, after, test } = require('node:test');
const { scanWorkspaceJava } = require('../src/java');
const { extractWorkspaceRoutes } = require('../src/contract');
const { extractPathPrefix, filterEndpoints, buildApiTree, createApiTreeProvider } = require('../src/apiTree');
const { setLanguage } = require('../src/i18n');

setLanguage('zh-cn');

const extensionRoot = path.resolve(__dirname, '..');
let workspaceDir;
let orderControllerPath;
let userControllerPath;
let servicePath;
let brokenPath;

before(async () => {
    workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), 'spring-yapi-tree-'));
    const orderDir = path.join(workspaceDir, 'order-service', 'src', 'main', 'java', 'com', 'demo', 'order');
    const userDir = path.join(workspaceDir, 'user-service', 'src', 'main', 'java', 'com', 'demo', 'user');
    await Promise.all([
        fs.mkdir(orderDir, { recursive: true }),
        fs.mkdir(userDir, { recursive: true }),
    ]);

    orderControllerPath = path.join(orderDir, 'OrderController.java');
    userControllerPath = path.join(userDir, 'UserController.java');
    servicePath = path.join(orderDir, 'OrderService.java');
    brokenPath = path.join(userDir, 'BrokenController.java');

    await Promise.all([
        fs.writeFile(orderControllerPath, [
            'package com.demo.order;',
            '/** 订单管理接口 */',
            '@RestController',
            '@RequestMapping("/api/orders")',
            'public class OrderController {',
            '  /** 查询订单详情 */',
            '  @GetMapping("/{id}")',
            '  public String detail(String id) { return id; }',
            '  /** 创建订单 */',
            '  @PostMapping',
            '  public String create() { return "ok"; }',
            '  /** 含动态占位符的路由应容错跳过 */',
            '  @GetMapping("/${dynamic.path}")',
            '  public String dynamic() { return "skip"; }',
            '}',
        ].join('\n')),
        fs.writeFile(userControllerPath, [
            'package com.demo.user;',
            '@Controller',
            '@RequestMapping("/api/v1/users")',
            'public class UserController {',
            '  @DeleteMapping("/{uid}")',
            '  public void remove(String uid) {}',
            '  /** 获取当前用户 */',
            '  @RequestMapping(path = "/me", method = RequestMethod.GET)',
            '  public String me() { return "me"; }',
            '}',
        ].join('\n')),
        fs.writeFile(servicePath, [
            'package com.demo.order;',
            'public class OrderService {',
            '  public String helper() { return "not a controller"; }',
            '}',
        ].join('\n')),
        fs.writeFile(brokenPath, [
            'package com.demo.user;',
            '@RestController',
            'public class BrokenController {',
            '  @GetMapping("/broken")',
            '  public String broken( { return "syntax error"; }',
            '}',
        ].join('\n')),
    ]);
});

after(async () => {
    if (workspaceDir) await fs.rm(workspaceDir, { recursive: true, force: true });
});

test('工作区全量扫描预筛 Controller 文件、提取类/方法注释，并对动态路由与语法错误容错', async () => {
    const scan = await scanWorkspaceJava({
        extensionPath: extensionRoot,
        files: [orderControllerPath, userControllerPath, servicePath, brokenPath],
    });
    assert.deepEqual(scan.types, []);
    const endpoints = extractWorkspaceRoutes(scan);
    assert.equal(endpoints.some(item => item.path.includes('dynamic.path')), false);
    assert.ok(endpoints.length >= 4);

    const detail = endpoints.find(item => item.path === '/api/orders/{id}');
    assert.ok(detail);
    assert.equal(detail.httpMethod, 'GET');
    assert.equal(detail.title, '查询订单详情');
    assert.equal(detail.owner, 'com.demo.order.OrderController');
    assert.equal(detail.ownerName, 'OrderController');
    assert.equal(detail.ownerDoc, '订单管理接口');
    assert.equal(detail.ownerBasePath, '/api/orders');
    assert.equal(detail.sourceFile, orderControllerPath);
    assert.equal(detail.ownerStart, 3);

    const remove = endpoints.find(item => item.path === '/api/v1/users/{uid}');
    assert.ok(remove);
    assert.equal(remove.httpMethod, 'DELETE');
    assert.equal(remove.title, 'remove');
});

test('单模块工作区按 Controller 生成 2 层树，多模块工作区自动增加模块层', async () => {
    const scan = await scanWorkspaceJava({
        extensionPath: extensionRoot,
        files: [orderControllerPath, userControllerPath],
    });
    const endpoints = extractWorkspaceRoutes(scan);

    // 多模块（order-service + user-service）-> 3 层：module -> controller -> endpoint
    const multiModuleTree = buildApiTree(endpoints, {
        groupBy: 'controller',
        workspaceFolders: [{ name: 'demo', fsPath: workspaceDir }],
    });
    assert.deepEqual(multiModuleTree.map(n => n.kind), ['module', 'module']);
    assert.deepEqual(multiModuleTree.map(n => n.label), ['order-service', 'user-service']);
    assert.equal(multiModuleTree[0].description, '2');
    assert.equal(multiModuleTree[0].children[0].label, 'OrderController');
    assert.equal(multiModuleTree[0].children[0].description, '订单管理接口 · 2');
    assert.deepEqual(
        multiModuleTree[0].children[0].children.map(n => `${n.httpMethod} ${n.path}`),
        ['GET /api/orders/{id}', 'POST /api/orders'],
    );
    // 无类 Javadoc 时回退显示基础路径 + 接口数
    assert.equal(multiModuleTree[1].children[0].description, '/api/v1/users · 2');

    // 单模块 -> 省略模块层，直接 2 层：controller -> endpoint
    const singleModuleEndpoints = endpoints.filter(ep => ep.sourceFile === orderControllerPath);
    const singleModuleTree = buildApiTree(singleModuleEndpoints, {
        groupBy: 'controller',
        workspaceFolders: [{ name: 'order-service', fsPath: path.join(workspaceDir, 'order-service') }],
    });
    assert.deepEqual(singleModuleTree.map(n => n.kind), ['controller']);
    assert.equal(singleModuleTree[0].label, 'OrderController');
});

test('按 URL 路径前缀分组可智能提取业务前缀并排序', async () => {
    assert.equal(extractPathPrefix('/api/orders/{id}'), '/api/orders');
    assert.equal(extractPathPrefix('/api/v1/users/{uid}'), '/api/v1/users');
    assert.equal(extractPathPrefix('/health'), '/health');
    assert.equal(extractPathPrefix('/{tenant}/items'), '/');

    const scan = await scanWorkspaceJava({
        extensionPath: extensionRoot,
        files: [orderControllerPath, userControllerPath],
    });
    const endpoints = extractWorkspaceRoutes(scan);
    const pathTree = buildApiTree(endpoints, {
        groupBy: 'path',
        workspaceFolders: [{ name: 'demo', fsPath: workspaceDir }],
    });
    assert.deepEqual(pathTree.map(n => n.kind), ['prefix', 'prefix']);
    assert.deepEqual(pathTree.map(n => n.label), ['/api/orders', '/api/v1/users']);
    assert.deepEqual(pathTree.map(n => n.description), ['2', '2']);
});

test('TreeDataProvider 支持懒加载、切换分组持久化与手动刷新', async () => {
    let scanCalls = 0;
    const state = new Map();
    const changeEvents = [];
    const mockVscode = {
        EventEmitter: class {
            constructor() { this.event = listener => { this.listener = listener; return { dispose: () => {} }; }; }
            fire() { changeEvents.push(true); if (this.listener) this.listener(); }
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
        scanWorkspace: async () => {
            scanCalls += 1;
            const scan = await scanWorkspaceJava({
                extensionPath: extensionRoot,
                files: [orderControllerPath],
            });
            return extractWorkspaceRoutes(scan);
        },
        workspaceState: {
            get: key => state.get(key),
            update: async (key, value) => { state.set(key, value); },
        },
        getWorkspaceFolders: () => [{ name: 'order-service', uri: { fsPath: path.join(workspaceDir, 'order-service') } }],
    });

    assert.equal(scanCalls, 0);
    const roots = await provider.getChildren();
    assert.equal(scanCalls, 1);
    assert.equal(roots.length, 1);
    assert.equal(roots[0].kind, 'controller');

    const controllerItem = provider.getTreeItem(roots[0]);
    assert.equal(controllerItem.contextValue, 'controller');
    assert.equal(controllerItem.label, 'OrderController');

    const children = await provider.getChildren(roots[0]);
    const endpointItem = provider.getTreeItem(children[0]);
    assert.equal(endpointItem.contextValue, 'endpoint');
    assert.equal(endpointItem.label, 'GET /api/orders/{id}');
    assert.equal(endpointItem.command.command, 'springYapi.openEndpoint');
    assert.equal(endpointItem.iconPath.color.id, 'charts.green');

    // 切换分组不触发重新扫描，但会持久化并触发视图刷新
    const nextMode = await provider.toggleGroupBy();
    assert.equal(nextMode, 'path');
    assert.equal(state.get('apiTree.groupBy'), 'path');
    const pathRoots = await provider.getChildren();
    assert.equal(scanCalls, 1);
    assert.equal(pathRoots[0].kind, 'prefix');

    // 手动刷新会清空缓存并重新扫描
    provider.refresh();
    await provider.getChildren();
    assert.equal(scanCalls, 2);
    assert.ok(changeEvents.length >= 2);
});

test('支持按路径、HTTP 方法、注释、Controller 与模块名进行空格分词搜索，并实时通知过滤状态', async () => {
    const sampleEndpoints = [
        {
            httpMethod: 'GET',
            path: '/api/orders/{id}',
            title: '查询订单详情',
            methodName: 'detail',
            owner: 'com.demo.order.OrderController',
            ownerName: 'OrderController',
            ownerDoc: '订单管理接口',
            ownerBasePath: '/api/orders',
            ownerStart: 3,
            sourceFile: orderControllerPath,
            start: 7,
            end: 8,
        },
        {
            httpMethod: 'POST',
            path: '/api/orders',
            title: '创建订单',
            methodName: 'create',
            owner: 'com.demo.order.OrderController',
            ownerName: 'OrderController',
            ownerDoc: '订单管理接口',
            ownerBasePath: '/api/orders',
            ownerStart: 3,
            sourceFile: orderControllerPath,
            start: 10,
            end: 11,
        },
        {
            httpMethod: 'DELETE',
            path: '/api/v1/users/{uid}',
            title: 'remove',
            methodName: 'remove',
            owner: 'com.demo.user.UserController',
            ownerName: 'UserController',
            ownerDoc: '',
            ownerBasePath: '/api/v1/users',
            ownerStart: 3,
            sourceFile: userControllerPath,
            start: 5,
            end: 6,
        },
    ];

    // 多词 AND 搜索（大小写不敏感）
    assert.equal(filterEndpoints(sampleEndpoints, '   ').length, 3);
    assert.deepEqual(
        filterEndpoints(sampleEndpoints, 'get orders').map(e => `${e.httpMethod} ${e.path}`),
        ['GET /api/orders/{id}'],
    );
    assert.deepEqual(
        filterEndpoints(sampleEndpoints, '创建订单').map(e => e.methodName),
        ['create'],
    );
    assert.deepEqual(
        filterEndpoints(sampleEndpoints, 'UserController remove').map(e => e.path),
        ['/api/v1/users/{uid}'],
    );
    assert.deepEqual(filterEndpoints(sampleEndpoints, 'nonexistent'), []);

    // buildApiTree 支持按模块名与路径前缀分组下的关键词过滤
    const moduleFiltered = buildApiTree(sampleEndpoints, {
        groupBy: 'controller',
        query: 'order-service post',
        workspaceFolders: [{ name: 'demo', fsPath: workspaceDir }],
    });
    assert.equal(moduleFiltered.length, 1);
    assert.equal(moduleFiltered[0].kind, 'controller');
    assert.deepEqual(moduleFiltered[0].children.map(n => `${n.httpMethod} ${n.path}`), ['POST /api/orders']);

    const pathFiltered = buildApiTree(sampleEndpoints, {
        groupBy: 'path',
        query: 'users',
        workspaceFolders: [{ name: 'demo', fsPath: workspaceDir }],
    });
    assert.equal(pathFiltered.length, 1);
    assert.equal(pathFiltered[0].kind, 'prefix');
    assert.equal(pathFiltered[0].label, '/api/v1/users');

    // TreeDataProvider 搜索不重复扫描，并触发 onStateChange
    let scanCalls = 0;
    const states = [];
    const mockVscode = {
        EventEmitter: class {
            constructor() { this.event = listener => { this.listener = listener; return { dispose: () => {} }; }; }
            fire() { if (this.listener) this.listener(); }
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
        scanWorkspace: async () => {
            scanCalls += 1;
            return sampleEndpoints;
        },
        getWorkspaceFolders: () => [{ name: 'demo', uri: { fsPath: workspaceDir } }],
        onStateChange: state => states.push(state),
    });

    await provider.getChildren();
    assert.equal(scanCalls, 1);
    assert.deepEqual(states.at(-1), { query: '', matchedCount: 3, totalCount: 3 });

    provider.setSearchQuery('  GET orders  ');
    assert.equal(provider.getSearchQuery(), 'GET orders');
    assert.deepEqual(states.at(-1), { query: 'GET orders', matchedCount: 1, totalCount: 3 });
    const filteredRoots = await provider.getChildren();
    assert.equal(scanCalls, 1);
    assert.equal(filteredRoots.length, 1);
    assert.equal(filteredRoots[0].children.length, 1);

    provider.setSearchQuery('no-match');
    assert.deepEqual(await provider.getChildren(), []);
    assert.deepEqual(states.at(-1), { query: 'no-match', matchedCount: 0, totalCount: 3 });

    provider.clearSearch();
    assert.equal(provider.getSearchQuery(), '');
    const restoredRoots = await provider.getChildren();
    assert.equal(restoredRoots.length, 2);
    assert.deepEqual(states.at(-1), { query: '', matchedCount: 3, totalCount: 3 });
});

test('package.json 正确注册左侧活动栏图标、API 列表视图、搜索菜单与双语文案', () => {
    const pkg = require('../package.json');
    const en = require('../package.nls.json');
    const zh = require('../package.nls.zh-cn.json');

    const container = pkg.contributes.viewsContainers.activitybar.find(item => item.id === 'springYapi');
    assert.ok(container, '应注册 springYapi 活动栏容器');
    assert.ok(existsSync(path.join(extensionRoot, container.icon)), '活动栏 SVG 图标文件应存在');

    const view = pkg.contributes.views.springYapi.find(item => item.id === 'springYapi.apiList');
    assert.ok(view, '应注册 springYapi.apiList 视图');

    const welcome = pkg.contributes.viewsWelcome.find(item => (
        item.view === 'springYapi.apiList' && item.when === '!springYapi.apiListFiltered'
    ));
    assert.ok(welcome, '应注册空状态引导 viewsWelcome');

    const emptySearchWelcome = pkg.contributes.viewsWelcome.find(item => (
        item.view === 'springYapi.apiList' && item.when === 'springYapi.apiListFiltered'
    ));
    assert.ok(emptySearchWelcome, '应注册搜索无结果引导 viewsWelcome');

    const titleMenus = pkg.contributes.menus['view/title'];
    assert.ok(titleMenus.some(item => item.command === 'springYapi.searchApiList' && item.when === 'view == springYapi.apiList'));
    assert.ok(titleMenus.some(item => (
        item.command === 'springYapi.clearApiSearch'
        && item.when === 'view == springYapi.apiList && springYapi.apiListFiltered'
    )));

    for (const key of [
        'view.container.title',
        'view.apiList.name',
        'view.apiList.welcome',
        'view.apiList.emptySearch',
        'cmd.searchApiList.title',
        'cmd.clearApiSearch.title',
        'cmd.refreshApiList.title',
        'cmd.toggleGroupBy.title',
        'cmd.openEndpoint.title',
        'cmd.copyEndpointPath.title',
    ]) {
        assert.ok(en[key], `package.nls.json 缺少 ${key}`);
        assert.ok(zh[key], `package.nls.zh-cn.json 缺少 ${key}`);
    }
});

test('扩展命令 springYapi.searchApiList 支持实时输入过滤、Esc 撤销与清除搜索', async () => {
    const Module = require('node:module');
    const extensionEntry = path.resolve(extensionRoot, 'src', 'extension.js');
    const javaEntry = path.resolve(extensionRoot, 'src', 'java.js');
    const commands = new Map();
    const contexts = new Map();
    let treeView;
    let treeDataProvider;
    const inputBoxes = [];

    const mockVscode = {
        env: { language: 'zh-cn' },
        EventEmitter: class {
            constructor() { this.event = listener => { this.listener = listener; return { dispose: () => {} }; }; }
            fire() { if (this.listener) this.listener(); }
            dispose() {}
        },
        TreeItem: class {
            constructor(label, collapsibleState) { this.label = label; this.collapsibleState = collapsibleState; }
        },
        TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
        ThemeIcon: class { constructor(id, color) { this.id = id; this.color = color; } },
        ThemeColor: class { constructor(id) { this.id = id; } },
        Uri: { file: fsPath => ({ scheme: 'file', fsPath }) },
        RelativePattern: class { constructor(base, pattern) { this.base = base; this.pattern = pattern; } },
        workspace: {
            workspaceFolders: [{ name: 'demo', uri: { scheme: 'file', fsPath: workspaceDir } }],
            registerTextDocumentContentProvider: () => ({ dispose: () => {} }),
            onDidCloseTextDocument: () => ({ dispose: () => {} }),
            findFiles: async () => [{ fsPath: orderControllerPath }, { fsPath: userControllerPath }],
        },
        commands: {
            registerCommand: (id, handler) => { commands.set(id, handler); return { dispose: () => {} }; },
            executeCommand: async (id, key, value) => {
                if (id === 'setContext') contexts.set(key, value);
            },
        },
        window: {
            createTreeView: (_id, options) => {
                treeDataProvider = options.treeDataProvider;
                treeView = { message: undefined, dispose: () => {} };
                return treeView;
            },
            createInputBox: () => {
                const listeners = { change: [], accept: [], hide: [] };
                const box = {
                    title: '',
                    placeholder: '',
                    value: '',
                    disposed: false,
                    shown: false,
                    onDidChangeValue: fn => { listeners.change.push(fn); return { dispose: () => {} }; },
                    onDidAccept: fn => { listeners.accept.push(fn); return { dispose: () => {} }; },
                    onDidHide: fn => { listeners.hide.push(fn); return { dispose: () => {} }; },
                    show: () => { box.shown = true; },
                    hide: () => { listeners.hide.forEach(fn => fn()); },
                    dispose: () => { box.disposed = true; },
                    type: val => { box.value = val; listeners.change.forEach(fn => fn(val)); },
                    accept: () => { listeners.accept.forEach(fn => fn()); },
                };
                inputBoxes.push(box);
                return box;
            },
            showErrorMessage: () => {},
            showInformationMessage: () => {},
        },
    };

    const originalLoad = Module._load;
    const savedExt = require.cache[extensionEntry];
    const savedJava = require.cache[javaEntry];
    delete require.cache[extensionEntry];
    require.cache[javaEntry] = {
        id: javaEntry,
        filename: javaEntry,
        loaded: true,
        exports: {
            scanJava: async () => ({ methods: [], types: [] }),
            scanWorkspaceJava: async () => ({
                methods: [
                    {
                        start: 7, end: 8, owner: 'com.demo.order.OrderController', ownerStart: 3,
                        ownerDoc: '订单管理接口', sourceFile: orderControllerPath,
                        name: 'detail', doc: '查询订单详情', returnType: 'String', parameters: [],
                        annotations: { GetMapping: { value: '/{id}' } },
                        ownerAnnotations: { RequestMapping: { value: '/api/orders' } },
                    },
                    {
                        start: 5, end: 6, owner: 'com.demo.user.UserController', ownerStart: 3,
                        ownerDoc: '', sourceFile: userControllerPath,
                        name: 'remove', doc: '', returnType: 'void', parameters: [],
                        annotations: { DeleteMapping: { value: '/{uid}' } },
                        ownerAnnotations: { RequestMapping: { value: '/api/v1/users' } },
                    },
                ],
                types: [],
            }),
        },
    };
    Module._load = function patchedLoad(request, parent, isMain) {
        if (request === 'vscode') return mockVscode;
        return originalLoad.call(this, request, parent, isMain);
    };

    try {
        const { activate } = require(extensionEntry);
        activate({
            extensionPath: extensionRoot,
            subscriptions: [],
            workspaceState: { get: () => undefined, update: async () => {} },
            secrets: { get: async () => undefined },
        });

        assert.equal(contexts.get('springYapi.apiListFiltered'), false);
        assert.equal(treeView.message, undefined);

        // 初次加载列表（2 个接口）
        const initialRoots = await treeDataProvider.getChildren();
        assert.equal(initialRoots.length, 2);

        // 打开搜索框，实时输入过滤，按 Enter 确认
        await commands.get('springYapi.searchApiList')();
        const box1 = inputBoxes[0];
        assert.equal(box1.shown, true);
        box1.type('orders');
        assert.equal(contexts.get('springYapi.apiListFiltered'), true);
        assert.equal(treeView.message, '搜索：“orders”（1/2）');
        box1.accept();
        assert.equal(box1.disposed, true);
        assert.equal(treeDataProvider.getSearchQuery(), 'orders');

        // 再次打开搜索框（预填当前关键词），修改后按 Esc 取消，应恢复之前的过滤词
        await commands.get('springYapi.searchApiList')();
        const box2 = inputBoxes[1];
        assert.equal(box2.value, 'orders');
        box2.type('users');
        assert.equal(treeView.message, '搜索：“users”（1/2）');
        box2.hide();
        assert.equal(treeDataProvider.getSearchQuery(), 'orders');
        assert.equal(treeView.message, '搜索：“orders”（1/2）');

        // 无匹配结果时应清空 treeView.message 以显示 viewsWelcome 空搜索引导，同时保留过滤上下文
        await commands.get('springYapi.searchApiList')();
        const box3 = inputBoxes[2];
        box3.type('nonexistent');
        box3.accept();
        assert.equal(treeDataProvider.getSearchQuery(), 'nonexistent');
        assert.equal(contexts.get('springYapi.apiListFiltered'), true);
        assert.equal(treeView.message, undefined);
        assert.deepEqual(await treeDataProvider.getChildren(), []);

        // 清除搜索
        await commands.get('springYapi.clearApiSearch')();
        assert.equal(treeDataProvider.getSearchQuery(), '');
        assert.equal(contexts.get('springYapi.apiListFiltered'), false);
        assert.equal(treeView.message, undefined);
    } finally {
        Module._load = originalLoad;
        if (savedExt) require.cache[extensionEntry] = savedExt;
        else delete require.cache[extensionEntry];
        if (savedJava) require.cache[javaEntry] = savedJava;
        else delete require.cache[javaEntry];
    }
});
