const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { existsSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { before, after, test } = require('node:test');
const { scanWorkspaceJava } = require('../src/java');
const { extractWorkspaceRoutes } = require('../src/contract');
const { extractPathPrefix, buildApiTree, createApiTreeProvider } = require('../src/apiTree');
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
    assert.equal(endpointItem.label, 'GET /api/orders/{id} 查询订单详情');
    assert.equal(endpointItem.description, undefined);
    assert.equal(endpointItem.command.arguments[0].path, '/api/orders/{id}');
    assert.equal(provider.getTreeItem({ ...children[0], title: undefined }).label, 'GET /api/orders/{id}');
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

test('package.json 正确注册左侧活动栏图标、API 列表视图、菜单与双语文案', () => {
    const pkg = require('../package.json');
    const en = require('../package.nls.json');
    const zh = require('../package.nls.zh-cn.json');

    const container = pkg.contributes.viewsContainers.activitybar.find(item => item.id === 'springYapi');
    assert.ok(container, '应注册 springYapi 活动栏容器');
    assert.ok(existsSync(path.join(extensionRoot, container.icon)), '活动栏 SVG 图标文件应存在');

    const view = pkg.contributes.views.springYapi.find(item => item.id === 'springYapi.apiList');
    assert.ok(view, '应注册 springYapi.apiList 视图');

    const welcome = pkg.contributes.viewsWelcome.find(item => item.view === 'springYapi.apiList');
    assert.ok(welcome, '应注册空状态引导 viewsWelcome');

    const titleMenus = pkg.contributes.menus['view/title'];
    assert.ok(titleMenus.some(item => item.command === 'springYapi.searchApiList' && item.when === 'view == springYapi.apiList'));

    for (const key of [
        'view.container.title',
        'view.apiList.name',
        'view.apiList.welcome',
        'cmd.searchApiList.title',
        'cmd.refreshApiList.title',
        'cmd.toggleGroupBy.title',
        'cmd.openEndpoint.title',
        'cmd.copyEndpointPath.title',
    ]) {
        assert.ok(en[key], `package.nls.json 缺少 ${key}`);
        assert.ok(zh[key], `package.nls.zh-cn.json 缺少 ${key}`);
    }
});

test('springYapi.searchApiList 聚焦列表视图并唤起原生内联搜索框 (list.find)', async () => {
    const Module = require('node:module');
    const extensionEntry = path.resolve(extensionRoot, 'src', 'extension.js');
    const commands = new Map();
    const executed = [];

    const mockVscode = {
        env: { language: 'zh-cn' },
        workspace: {
            registerTextDocumentContentProvider: () => ({ dispose: () => {} }),
            onDidCloseTextDocument: () => ({ dispose: () => {} }),
        },
        commands: {
            registerCommand: (id, handler) => { commands.set(id, handler); return { dispose: () => {} }; },
            executeCommand: async id => { executed.push(id); },
        },
        window: {},
    };

    const originalLoad = Module._load;
    const savedExt = require.cache[extensionEntry];
    delete require.cache[extensionEntry];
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

        await commands.get('springYapi.searchApiList')();
        assert.deepEqual(executed, ['springYapi.apiList.focus', 'list.find']);
    } finally {
        Module._load = originalLoad;
        if (savedExt) require.cache[extensionEntry] = savedExt;
        else delete require.cache[extensionEntry];
    }
});
