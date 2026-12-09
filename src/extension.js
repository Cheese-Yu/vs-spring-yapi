const vscode = require('vscode');
const { access } = require('node:fs/promises');
const { dirname, join, resolve } = require('node:path');
const { randomUUID } = require('node:crypto');
const { scanJava } = require('./java');
const { selectRoutes, makeContract } = require('./contract');
const { createClient, normalizeBase, planSave, editable, previewFields, fingerprint } = require('./yapi');

/** 注册配置、预览与发布命令，并管理当前工作区的待发布预览。 */
function activate(context) {
    let preview;
    let busy = false;
    const documents = new Map();
    const provider = { provideTextDocumentContent: uri => documents.get(uri.toString()) ?? '' };
    context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider('spring-yapi', provider));
    context.subscriptions.push(vscode.workspace.onDidCloseTextDocument(document => {
        if (document.uri.scheme === 'spring-yapi') documents.delete(document.uri.toString());
    }));

    /** 同一窗口串行执行操作，避免异步请求覆盖较新的预览。 */
    function register(name, action) {
        context.subscriptions.push(vscode.commands.registerCommand('springYapi.' + name, async () => {
            if (busy) {
                void vscode.window.showInformationMessage('Spring YApi 正在处理上一个操作。');
                return;
            }
            busy = true;
            try {
                await action();
            } catch (error) {
                void vscode.window.showErrorMessage('Spring YApi：' + error.message);
            } finally {
                busy = false;
            }
        }));
    }

    /** 读取项目配置并按地址和项目 ID 获取保存在系统密钥链中的 Token。 */
    async function target(root) {
        const config = context.workspaceState.get('target:' + root);
        const token = config && await context.secrets.get(secretKey(config));
        if (!config || !token) throw new Error('请先运行「Spring YApi：配置项目」。');
        return { ...config, token };
    }

    /** 从实际项目根目录扫描各模块源码，生成光标所在 Controller 的 API 候选项。 */
    async function inspect(document, root, line) {
        if (!document || document.isClosed || document.isDirty) {
            throw new Error('请打开并保存目标 Java 文件后重新预览。');
        }
        const config = vscode.workspace.getConfiguration('springYapi', document.uri);
        const roots = [...new Set([root, ...config.get('sourceRoots', []).map(path => resolve(root, path))])];
        const files = (await Promise.all(roots.map(path => vscode.workspace.findFiles(
            new vscode.RelativePattern(vscode.Uri.file(path), '**/src/main/java/**/*.java'),
            '**/{target,build,.git,node_modules}/**',
        )))).flat();
        const scan = await scanJava({
            extensionPath: context.extensionPath,
            source: document.uri.fsPath,
            files: files.map(file => file.fsPath),
            javaHome: config.get('javaHome'),
        });
        const options = {
            responseWrapper: config.get('responseWrapper'),
            fieldNaming: config.get('fieldNaming'),
        };
        return { routes: selectRoutes(scan, line), scan, options };
    }

    register('configure', async () => {
        const root = await currentRoot();
        const key = 'target:' + root;
        const previous = context.workspaceState.get(key);
        const base = await vscode.window.showInputBox({
            title: 'YApi 根地址', value: previous?.baseUrl, placeHolder: 'https://yapi.example.com',
        });
        if (base === undefined) return;
        const baseUrl = normalizeBase(base.trim());
        const id = await vscode.window.showInputBox({
            title: 'YApi 项目 ID', value: previous?.projectId,
            validateInput: value => /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)) ? null : '请输入项目 ID',
        });
        if (id === undefined) return;
        const config = { baseUrl, projectId: id };
        const token = await vscode.window.showInputBox({
            title: 'YApi 项目 Token', password: true, ignoreFocusOut: true,
            validateInput: value => value.trim() ? null : '请输入项目 Token',
        });
        if (token === undefined) return;
        await context.secrets.store(secretKey(config), token.trim());
        await context.workspaceState.update(key, config);
        preview = undefined;
        void vscode.window.showInformationMessage('Spring YApi 项目配置已保存。');
    });

    register('preview', async () => {
        preview = undefined;
        const editor = vscode.window.activeTextEditor;
        const document = editor?.document;
        if (!document || document.languageId !== 'java' || document.uri.scheme !== 'file') {
            throw new Error('请把光标放在本地 Java Controller 方法内。');
        }
        const line = editor.selection.active.line + 1;
        const root = await currentRoot(document);
        const config = await target(root);
        const { routes, scan, options } = await inspect(document, root, line);
        if (!routes.length) throw new Error('光标位置没有可识别的 Spring MVC 接口。');
        const chosen = routes.length === 1 ? { route: routes[0] } : await vscode.window.showQuickPick(
            routes.map(route => ({ label: route.httpMethod + ' ' + route.path, route })),
            { placeHolder: '请选择该方法的一个路由' },
        );
        if (!chosen) return;
        const contract = makeContract(chosen.route, scan, options);
        const { method, path } = contract.result;
        const api = createClient(config);
        const existing = await api.find(method, path);
        let categoryId = existing?.catid;
        if (!existing) {
            const categories = await api.categories();
            if (!categories.length) throw new Error('YApi 项目中暂无可用分组。');
            const category = await vscode.window.showQuickPick(
                categories.map(item => ({ label: item.name, id: item._id })),
                { placeHolder: '请选择新增接口的 YApi 分组' },
            );
            if (!category) return;
            categoryId = category.id;
        }
        const plan = planSave({ existing, contract, categoryId, projectId: config.projectId });
        const id = randomUUID();
        const before = vscode.Uri.parse('spring-yapi:/' + id + '/before.json');
        const after = vscode.Uri.parse('spring-yapi:/' + id + '/after.json');
        documents.set(before.toString(), JSON.stringify(previewFields(plan.previous), null, 2));
        documents.set(after.toString(), JSON.stringify(previewFields(plan.after), null, 2));
        const title = 'YApi · ' + method + ' ' + path;
        await vscode.commands.executeCommand('vscode.diff', before, after, title);
        preview = { root, config, document, line, contract, existing, plan };
        const warnings = [...contract.requestWarnings, ...contract.responseWarnings];
        if (warnings.length) {
            void vscode.window.showWarningMessage('未解析的字段沿用 YApi 文档：' + warnings.join('；'));
        } else {
            void vscode.window.showInformationMessage('检查差异后，运行「Spring YApi：发布当前预览」。');
        }
    });

    register('publish', async () => {
        if (!preview) throw new Error('请先生成接口预览。');
        const current = preview;
        const { config, root, contract, existing, plan, document, line } = current;
        const { method, path } = contract.result;
        if (fingerprint(previewFields(plan.previous)) === fingerprint(previewFields(plan.after))) {
            void vscode.window.showInformationMessage('YApi 接口已经与预览一致。');
            return;
        }
        const confirmation = await vscode.window.showWarningMessage(
            (existing ? '更新 ' : '新增 ') + method + ' ' + path,
            { modal: true, detail: config.baseUrl + ' / 项目 ' + config.projectId },
            '发布到 YApi',
        );
        if (!confirmation) return;
        const { routes, scan, options } = await inspect(document, root, line);
        const route = routes.find(item => item.path === path && item.httpMethod === method);
        if (!route || fingerprint(makeContract(route, scan, options)) !== fingerprint(contract)) {
            throw new Error('本地接口定义已变化，请重新生成预览。');
        }
        const api = createClient(config);
        const latest = await api.find(method, path);
        if (latest?._id !== existing?._id || fingerprint(editable(latest)) !== fingerprint(plan.previous)) {
            throw new Error('YApi 接口已变化，请重新生成预览。');
        }
        await api.save(plan.payload);
        preview = undefined;
        void vscode.window.showInformationMessage('YApi 发布成功：' + method + ' ' + path);
    });
}

/** 以项目根目录区分多仓库，在未打开 Java 文件时使用当前工作区目录。 */
async function currentRoot(document = vscode.window.activeTextEditor?.document) {
    const folder = (document?.uri.scheme === 'file' && vscode.workspace.getWorkspaceFolder(document.uri))
        || vscode.workspace.workspaceFolders?.[0];
    if (!folder || folder.uri.scheme !== 'file') throw new Error('请先打开本地工作区目录。');
    if (!document || document.uri.scheme !== 'file' || !vscode.workspace.getWorkspaceFolder(document.uri)) {
        return folder.uri.fsPath;
    }
    let directory = dirname(document.uri.fsPath);
    while (directory !== folder.uri.fsPath) {
        try {
            await access(join(directory, '.git'));
            return directory;
        } catch {
            // 继续向上查找子仓库的 Git 根目录。
        }
        const parent = dirname(directory);
        if (parent === directory) break;
        directory = parent;
    }
    return folder.uri.fsPath;
}

/** 同一个服务器上的不同 YApi 项目使用不同的密钥条目。 */
function secretKey(config) {
    return 'yapi-token:' + config.baseUrl + ':' + config.projectId;
}

module.exports = { activate };
