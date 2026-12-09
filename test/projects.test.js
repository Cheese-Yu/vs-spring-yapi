const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const {
    PROJECT_TEMPLATE,
    projectConfigPath,
    parseProjectConfig,
    readRepositoryProject,
    secretKey,
} = require('../src/projects');
const { setLanguage } = require('../src/i18n');

setLanguage('zh-cn');

const alpha = { name: '项目甲', baseUrl: 'https://yapi.example.test', projectId: 1 };
const beta = { name: '项目乙', baseUrl: 'https://yapi.example.test', projectId: 2 };

/** 构造 VS Code inspect 返回的作用域配置。 */
function configuration(project, projects) {
    return { inspect: name => name === 'project' ? project : projects };
}

test('解析 .vscode/spring-yapi.json 并校验必填字段与 JSON 语法', () => {
    const parsed = parseProjectConfig(JSON.stringify({
        name: '',
        baseUrl: 'https://apidoc.example.test/',
        projectId: 2038,
        token: ' tok-123 ',
    }));
    assert.deepEqual(parsed, {
        name: '项目 2038',
        baseUrl: 'https://apidoc.example.test',
        projectId: '2038',
        token: 'tok-123',
    });
    assert.equal(projectConfigPath('/demo/alpha'), join('/demo/alpha', '.vscode', 'spring-yapi.json'));
    assert.throws(() => parseProjectConfig('{ invalid json'), /格式无效/);
    assert.throws(() => parseProjectConfig(PROJECT_TEMPLATE), /projectId 必须是正整数/);
    assert.throws(() => parseProjectConfig(JSON.stringify({ ...alpha, token: '  ' })), /\.vscode\/spring-yapi\.json 中填写 token/);
});

test('旧版工作区设置仅按仓库级读取，忽略全局 User 设置', () => {
    const values = configuration({ globalValue: beta, workspaceValue: alpha, workspaceFolderValue: beta });
    assert.equal(readRepositoryProject(values, false).projectId, '1');
    assert.equal(readRepositoryProject(values, true).projectId, '2');
    const shared = configuration({ globalValue: alpha, workspaceValue: beta });
    assert.equal(readRepositoryProject(shared, true), undefined);
    assert.equal(readRepositoryProject(configuration({ globalValue: alpha }), false), undefined);
});

test('沿用相同项目标识的 Token，旧设置存在多个候选时停止', () => {
    const current = readRepositoryProject(configuration({ workspaceValue: { ...alpha, baseUrl: alpha.baseUrl + '/' } }), false, beta);
    const saved = readRepositoryProject(undefined, false, alpha);
    assert.equal(secretKey(current), secretKey(saved));
    const old = readRepositoryProject(configuration(undefined, { workspaceFolderValue: [beta] }), true);
    assert.equal(old.projectId, '2');
    assert.throws(() => readRepositoryProject(configuration(undefined, { workspaceFolderValue: [alpha, beta] }), true),
        /指定一个项目/);
    assert.throws(() => readRepositoryProject(configuration({ workspaceValue: { ...alpha, projectId: ['1'] } }), false),
        /正整数/);
    assert.throws(() => readRepositoryProject(configuration({ workspaceValue: { ...alpha, baseUrl: 'https://user:secret@example.test' } }), false),
        /baseUrl/);
});

test('User Settings 不再暴露 springYapi.project，并注册 .vscode/spring-yapi.json 的 Schema', () => {
    const pkg = require('../package.json');
    const props = pkg.contributes.configuration.properties;
    assert.equal(Object.hasOwn(props, 'springYapi.project'), false);
    assert.equal(Object.hasOwn(props, 'springYapi.token'), false);

    const validation = pkg.contributes.jsonValidation.find(item => item.fileMatch === '**/.vscode/spring-yapi.json');
    assert.ok(validation, '应注册 .vscode/spring-yapi.json 的 jsonValidation');
    const schemaPath = join(__dirname, '..', validation.url);
    const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
    assert.deepEqual(Object.keys(schema.properties), ['name', 'baseUrl', 'projectId', 'token']);
    assert.equal(schema.properties.projectId.minimum, 1);
});

/** 挂载扩展的真实命令流程，模拟多根工作区、Git 标记、项目配置文件和 YApi 服务。 */
function createEditorHarness(language = 'zh-cn', overrides = {}) {
    const entry = join(__dirname, '..', 'src', 'extension.js');
    const requireFromExtension = createRequire(entry);
    const commands = new Map();
    const errors = [];
    const calls = [];
    const diffs = [];
    const opened = [];
    const quickPicks = [];
    const copied = [];
    const statusMessages = [];
    const folders = ['/demo/alpha', '/demo/beta'].map(fsPath => ({ uri: { scheme: 'file', fsPath } }));
    const files = new Map([
        [projectConfigPath('/demo/alpha'), JSON.stringify(alpha)],
        [projectConfigPath('/demo/beta'), JSON.stringify(beta)],
    ]);
    const state = {
        methods: overrides.methods || [{
            start: 1, end: 3, owner: 'Test', name: 'status', returnType: 'String',
            parameters: [], annotations: { GetMapping: { path: '/status' } }, ownerAnnotations: {},
        }],
        remote: overrides.remote || new Map([
            ['GET /status', { _id: 10, catid: 3, title: '旧标题', method: 'GET', path: '/status' }],
        ]),
        categories: overrides.categories || [{ _id: 9, name: '默认分组' }],
    };
    const mockGit = new Set(['/demo/alpha/.git', '/demo/beta/.git', '/demo/beta/nested/.git']);
    const vscode = {
        env: {
            language,
            clipboard: {
                writeText: async text => { copied.push(text); },
            },
        },
        workspace: {
            workspaceFolders: folders,
            workspaceFile: { scheme: 'file', fsPath: '/demo/repos.code-workspace' },
            getWorkspaceFolder: uri => folders.find(folder => uri.fsPath.startsWith(folder.uri.fsPath + '/')),
            registerTextDocumentContentProvider: (_scheme, provider) => {
                state.previewProvider = provider;
                return {};
            },
            onDidCloseTextDocument: () => ({}),
            getConfiguration: () => ({
                get: (_key, fallback) => fallback,
                inspect: () => undefined,
            }),
            findFiles: async () => [],
            openTextDocument: async uri => ({
                uri,
                languageId: uri.fsPath.endsWith('.java') ? 'java' : 'json',
            }),
        },
        Uri: { parse: value => new URL(value), file: fsPath => ({ scheme: 'file', fsPath }) },
        RelativePattern: class {},
        window: {
            showQuickPick: async (items, options) => {
                quickPicks.push({ count: items.length, placeHolder: options?.placeHolder });
                if (overrides.pickFirst) return items[0];
                throw new Error('无需选择 YApi 项目');
            },
            showInformationMessage: () => {},
            setStatusBarMessage: (message, timeout) => { statusMessages.push({ message, timeout }); },
            showWarningMessage: async () => '发布到 YApi',
            showErrorMessage: message => errors.push(message),
            showTextDocument: async doc => { opened.push(doc.uri.fsPath); },
        },
        commands: {
            registerCommand: (name, command) => commands.set(name, command),
            executeCommand: async (command, before, after) => {
                if (command === 'vscode.diff') {
                    diffs.push(state.previewProvider.provideTextDocumentContent(before));
                    diffs.push(state.previewProvider.provideTextDocumentContent(after));
                }
            },
        },
    };
    const entryModule = { exports: {} };
    /** 构造 ENOENT 错误，模拟文件不存在。 */
    function enoent(path) {
        const error = new Error('ENOENT: ' + path);
        error.code = 'ENOENT';
        return error;
    }
    /** 提供测试编辑器、虚拟文件系统和客户端，其他模块按扩展的路径正常加载。 */
    function load(name) {
        if (name === 'vscode') return vscode;
        if (name === 'node:fs/promises') return {
            access: async path => {
                if (!mockGit.has(path) && !files.has(path)) throw enoent(path);
            },
            mkdir: async () => {},
            readFile: async path => {
                if (!files.has(path)) throw enoent(path);
                return files.get(path);
            },
            writeFile: async (path, content) => {
                files.set(path, content);
            },
        };
        if (name === './java') return {
            scanJava: async () => ({ methods: state.methods, types: [] }),
            scanJavaSource: async () => ({ methods: state.methods, types: [] }),
        };
        if (name === './yapi') return {
            ...requireFromExtension(name),
            createClient: config => {
                calls.push({ projectId: config.projectId, token: config.token });
                return {
                    find: async (method, path) => state.remote.get(method + ' ' + path),
                    findSummary: async (method, path) => state.remote.get(method + ' ' + path),
                    categories: async () => state.categories,
                    save: async payload => calls.push({
                        savedProject: payload.project_id,
                        ...(overrides.trackSavedRoutes ? { method: payload.method, path: payload.path, catid: payload.catid, id: payload.id } : {}),
                    }),
                };
            },
        };
        return requireFromExtension(name);
    }
    vm.runInThisContext('(function (require, module) {' + fs.readFileSync(entry, 'utf8') + '\n})')(load, entryModule);
    entryModule.exports.activate({
        subscriptions: [],
        workspaceState: { get: () => undefined },
        secrets: { get: async key => key.endsWith(':2') ? 'token-beta' : 'token-alpha' },
    });

    /** 切换到指定库中的 Java 文件；已经生成的预览仍引用原文件。 */
    function open(relativePath, docOverrides = {}) {
        vscode.window.activeTextEditor = {
            document: {
                languageId: 'java',
                uri: { scheme: 'file', fsPath: '/demo/' + relativePath },
                getText: () => '',
                ...docOverrides,
            },
            selection: { active: { line: 1 } },
        };
    }
    return { commands, errors, calls, diffs, opened, quickPicks, copied, statusMessages, files, state, vscode, open };
}

test('切换仓库后，发布仍使用预览所属的仓库和 Token', async () => {
    const { commands, errors, calls, open } = createEditorHarness();
    open('beta/Test.java');
    await commands.get('springYapi.preview')();
    open('alpha/Test.java');
    await commands.get('springYapi.publish')();
    await commands.get('springYapi.preview')();
    assert.deepEqual(errors, []);
    assert.deepEqual(calls, [
        { projectId: '2', token: 'token-beta' },
        { projectId: '2', token: 'token-beta' },
        { savedProject: 2 },
        { projectId: '1', token: 'token-alpha' },
    ]);
});

test('父目录的 .vscode/spring-yapi.json 不会套用到嵌套 Git 仓库', async () => {
    const { commands, errors, calls, open } = createEditorHarness();
    open('beta/nested/Test.java');
    await commands.get('springYapi.preview')();
    assert.deepEqual(calls, []);
    assert.match(errors[0], /\.vscode\/spring-yapi\.json/);
});

test('移除仓库配置文件后，中止先前预览的发布', async () => {
    const { commands, errors, calls, files, open } = createEditorHarness();
    open('beta/Test.java');
    await commands.get('springYapi.preview')();
    files.delete(projectConfigPath('/demo/beta'));
    await commands.get('springYapi.publish')();
    assert.deepEqual(calls, [{ projectId: '2', token: 'token-beta' }]);
    assert.match(errors[0], /绑定的 YApi 项目已变更/);
});

test('仓库配置的 Token 优先，发布时重新读取，且预览内容不包含 Token', async () => {
    const { commands, errors, calls, diffs, files, open } = createEditorHarness();
    files.set(projectConfigPath('/demo/beta'), JSON.stringify({ ...beta, token: ' settings-beta ' }));
    open('beta/Test.java');
    await commands.get('springYapi.preview')();
    files.set(projectConfigPath('/demo/beta'), JSON.stringify({ ...beta, token: 'settings-rotated' }));
    open('alpha/Test.java');
    await commands.get('springYapi.publish')();
    assert.deepEqual(errors, []);
    assert.deepEqual(calls, [
        { projectId: '2', token: 'settings-beta' },
        { projectId: '2', token: 'settings-rotated' },
        { savedProject: 2 },
    ]);
    assert.equal(diffs.length, 2);
    assert.ok(diffs.every(content => !content.includes('settings-beta') && !content.includes('settings-rotated')));
});

test('显式配置无效 Token 时不使用以前保存的凭据', async () => {
    const { commands, errors, calls, files, open } = createEditorHarness();
    files.set(projectConfigPath('/demo/beta'), JSON.stringify({ ...beta, token: ' ' }));
    open('beta/Test.java');
    await commands.get('springYapi.preview')();
    assert.deepEqual(calls, []);
    assert.match(errors[0], /\.vscode\/spring-yapi\.json 中填写 token/);
});

test('打开项目设置命令自动创建模板并打开当前仓库的 .vscode/spring-yapi.json，且不覆盖已有配置', async () => {
    const { commands, errors, opened, files, open } = createEditorHarness();
    const nestedConfig = projectConfigPath('/demo/beta/nested');
    open('beta/nested/Test.java');
    await commands.get('springYapi.configure')();
    assert.deepEqual(errors, []);
    assert.equal(files.get(nestedConfig), PROJECT_TEMPLATE);
    assert.deepEqual(opened, [nestedConfig]);

    // 已有配置文件时直接打开而不覆盖内容。
    const custom = JSON.stringify({ ...beta, token: 'keep-me' });
    files.set(nestedConfig, custom);
    await commands.get('springYapi.configure')();
    assert.equal(files.get(nestedConfig), custom);
    assert.deepEqual(opened, [nestedConfig, nestedConfig]);
});

test('支持中英双语清单与按 VS Code 显示语言切换运行时文案', async () => {
    const root = join(__dirname, '..');
    const pkgText = fs.readFileSync(join(root, 'package.json'), 'utf8');
    const en = JSON.parse(fs.readFileSync(join(root, 'package.nls.json'), 'utf8'));
    const zh = JSON.parse(fs.readFileSync(join(root, 'package.nls.zh-cn.json'), 'utf8'));
    assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort());

    // package.json 中每个 %key% 占位符都必须在英文和中文清单中存在。
    const placeholders = [...pkgText.matchAll(/%([a-zA-Z0-9_.-]+)%/g)].map(match => match[1]);
    assert.ok(placeholders.length > 0);
    for (const key of placeholders) {
        assert.ok(en[key], 'package.nls.json 缺少键：' + key);
        assert.ok(zh[key], 'package.nls.zh-cn.json 缺少键：' + key);
    }

    // 英文编辑器环境下运行时报错和默认项目名切换为英文。
    const enHarness = createEditorHarness('en');
    enHarness.open('beta/nested/Test.java');
    await enHarness.commands.get('springYapi.preview')();
    assert.match(enHarness.errors[0], /^Spring YApi: Please configure the YApi project in \.vscode\/spring-yapi\.json/);
    assert.equal(parseProjectConfig(JSON.stringify({ baseUrl: 'https://apidoc.example.test', projectId: 2038, token: 'tok' })).name, 'Project 2038');

    // 恢复中文环境后切换回中文。
    setLanguage('zh-cn');
    assert.equal(parseProjectConfig(JSON.stringify({ baseUrl: 'https://apidoc.example.test', projectId: 2038, token: 'tok' })).name, '项目 2038');
});

test('预览并批量发布当前文件中的所有接口，仅选择一次新接口分组并跳过无变更接口', async () => {
    const methods = [
        {
            start: 1, end: 3, owner: 'OrderController', name: 'status', returnType: 'String',
            parameters: [], annotations: { GetMapping: { path: '/status' } }, ownerAnnotations: {},
        },
        {
            start: 5, end: 7, owner: 'OrderController', name: 'createOrder', returnType: 'String',
            parameters: [], annotations: { PostMapping: { path: '/orders' } }, ownerAnnotations: {},
        },
        {
            start: 9, end: 11, owner: 'OrderController', name: 'ping', returnType: 'String',
            parameters: [], annotations: { GetMapping: { path: '/ping' } }, ownerAnnotations: {},
        },
        // 普通辅助方法没有 Spring 路由注解，应被忽略。
        {
            start: 13, end: 15, owner: 'OrderController', name: 'helper', returnType: 'void',
            parameters: [], annotations: {}, ownerAnnotations: {},
        },
    ];
    const remote = new Map([
        ['GET /status', { _id: 10, catid: 3, title: '旧标题', method: 'GET', path: '/status', req_params: [], req_query: [], req_headers: [] }],
        ['GET /ping', {
            _id: 11, catid: 3, title: 'ping', method: 'GET', path: '/ping',
            req_params: [], req_query: [], req_headers: [],
            res_body_type: 'json', res_body_is_json_schema: true, res_body: JSON.stringify({ type: 'string' }),
        }],
    ]);
    const harness = createEditorHarness('zh-cn', { methods, remote, pickFirst: true, trackSavedRoutes: true });
    harness.open('beta/OrderController.java');
    await harness.commands.get('springYapi.previewFile')();
    assert.deepEqual(harness.errors, []);
    // 新增接口仅弹一次分组选择。
    assert.equal(harness.quickPicks.length, 1);
    // 单一差异视图包含当前文件的全部 3 个路由。
    assert.equal(harness.diffs.length, 2);
    assert.deepEqual(Object.keys(JSON.parse(harness.diffs[1])), ['GET /status', 'POST /orders', 'GET /ping']);

    // 发布时仅上传发生变更的 2 个接口，跳过未变化的 GET /ping。
    await harness.commands.get('springYapi.publish')();
    assert.deepEqual(harness.errors, []);
    const saved = harness.calls.filter(item => item.savedProject !== undefined);
    assert.deepEqual(saved, [
        { savedProject: 2, method: 'GET', path: '/status', catid: 3, id: 10 },
        { savedProject: 2, method: 'POST', path: '/orders', catid: 9, id: undefined },
    ]);
});

test('批量发布前若任一接口本地定义发生变化，则整体中止且不写入 YApi', async () => {
    const methods = [
        {
            start: 1, end: 3, owner: 'OrderController', name: 'status', returnType: 'String',
            parameters: [], annotations: { GetMapping: { path: '/status' } }, ownerAnnotations: {},
        },
        {
            start: 5, end: 7, owner: 'OrderController', name: 'createOrder', returnType: 'String',
            parameters: [], annotations: { PostMapping: { path: '/orders' } }, ownerAnnotations: {},
        },
    ];
    const harness = createEditorHarness('zh-cn', { methods, pickFirst: true, trackSavedRoutes: true });
    harness.open('beta/OrderController.java');
    await harness.commands.get('springYapi.previewFile')();
    // 模拟预览后本地修改了第二个接口的路径。
    harness.state.methods[1] = {
        ...methods[1],
        annotations: { PostMapping: { path: '/orders/v2' } },
    };
    await harness.commands.get('springYapi.publish')();
    assert.match(harness.errors[0], /本地接口定义已变化/);
    assert.deepEqual(harness.calls.filter(item => item.savedProject !== undefined), []);
});

test('从左侧文件树右键 .java 文件可直接预览整文件，且所有右键命令带有 YApi: 前缀', async () => {
    const pkg = require('../package.json');
    const en = require('../package.nls.json');
    const zh = require('../package.nls.zh-cn.json');
    assert.ok(pkg.contributes.menus['explorer/context'].some(item => (
        item.command === 'springYapi.previewFile' && item.when.includes('resourceExtname == .java')
    )));
    const previewCmd = pkg.contributes.commands.find(item => item.command === 'springYapi.preview');
    const previewFileCmd = pkg.contributes.commands.find(item => item.command === 'springYapi.previewFile');
    assert.equal(previewCmd.category, undefined);
    assert.equal(previewFileCmd.category, undefined);
    assert.ok(en['cmd.preview.title'].startsWith('YApi: '));
    assert.ok(en['cmd.previewFile.title'].startsWith('YApi: '));
    assert.ok(zh['cmd.preview.title'].startsWith('YApi: '));
    assert.ok(zh['cmd.previewFile.title'].startsWith('YApi: '));

    // 无激活编辑器时，通过 Explorer 传入的目标文件 Uri 也能正常预览。
    const harness = createEditorHarness('zh-cn');
    await harness.commands.get('springYapi.previewFile')({ scheme: 'file', fsPath: '/demo/beta/OrderController.java' });
    assert.deepEqual(harness.errors, []);
    assert.equal(harness.diffs.length, 2);
    assert.deepEqual(Object.keys(JSON.parse(harness.diffs[1])), ['GET /status']);
});

test('支持在编辑器右键和 API 列表右键复制 YApi 接口文档链接，并通过状态栏自动消失提示', async () => {
    const pkg = require('../package.json');
    const en = require('../package.nls.json');
    const zh = require('../package.nls.zh-cn.json');
    const { createClient, interfaceUrl } = require('../src/yapi');

    assert.equal(
        interfaceUrl({ baseUrl: 'https://yapi.example.test/server/', projectId: '2', interfaceId: 10 }),
        'https://yapi.example.test/server/project/2/interface/api/10',
    );
    assert.ok(pkg.contributes.menus['editor/context'].some(item => (
        item.command === 'springYapi.copyYapiUrl' && item.when.includes('editorLangId == java')
    )));
    assert.ok(pkg.contributes.menus['view/item/context'].some(item => (
        item.command === 'springYapi.copyYapiUrl' && item.group.startsWith('1_actions@')
    )));
    assert.ok(pkg.contributes.menus['view/item/context'].some(item => (
        item.command === 'springYapi.copyYapiUrl' && item.group.startsWith('inline@')
    )));
    assert.ok(en['cmd.copyYapiUrl.title'].startsWith('YApi: '));
    assert.ok(zh['cmd.copyYapiUrl.title'].startsWith('YApi: '));

    // 1. 编辑器右键触发（即使文件有未保存修改也能正常复制）。
    const harness = createEditorHarness('zh-cn');
    harness.open('beta/OrderController.java', { isDirty: true });
    await harness.commands.get('springYapi.copyYapiUrl')();
    assert.deepEqual(harness.errors, []);
    assert.deepEqual(harness.copied, ['https://yapi.example.test/project/2/interface/api/10']);
    assert.deepEqual(harness.statusMessages, [{
        message: '已复制 YApi 链接：https://yapi.example.test/project/2/interface/api/10',
        timeout: 3000,
    }]);

    // 2. 侧边栏 API 列表右键触发（无需激活编辑器）。
    const treeHarness = createEditorHarness('en');
    await treeHarness.commands.get('springYapi.copyYapiUrl')({
        kind: 'endpoint',
        httpMethod: 'GET',
        path: '/status',
        sourceFile: '/demo/alpha/OrderController.java',
    });
    assert.deepEqual(treeHarness.errors, []);
    assert.deepEqual(treeHarness.copied, ['https://yapi.example.test/project/1/interface/api/10']);
    assert.deepEqual(treeHarness.statusMessages, [{
        message: 'Copied YApi link: https://yapi.example.test/project/1/interface/api/10',
        timeout: 3000,
    }]);

    // 3. YApi 远端不存在该接口时给出清晰错误，不写入剪贴板。
    const missingHarness = createEditorHarness('zh-cn', { remote: new Map() });
    missingHarness.open('beta/OrderController.java');
    await missingHarness.commands.get('springYapi.copyYapiUrl')();
    assert.deepEqual(missingHarness.copied, []);
    assert.deepEqual(missingHarness.statusMessages, []);
    assert.match(missingHarness.errors[0], /未找到接口 GET \/status/);

    // 4. findSummary 仅调用 /api/interface/list，不额外请求 /api/interface/get。
    const requestedPaths = [];
    const api = createClient({
        baseUrl: 'https://yapi.example.test',
        projectId: '2',
        token: 'tok',
        fetcher: async url => {
            requestedPaths.push(url.pathname);
            return Response.json({
                errcode: 0,
                data: { total: 1, count: 1, list: [{ _id: 88, project_id: 2, method: 'GET', path: '/status' }] },
            });
        },
    });
    const summary = await api.findSummary('GET', '/status');
    assert.equal(summary._id, 88);
    assert.deepEqual(requestedPaths, ['/api/interface/list']);
});
