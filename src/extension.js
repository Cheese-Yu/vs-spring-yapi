const vscode = require('vscode');
const { access, mkdir, readFile, writeFile } = require('node:fs/promises');
const { basename, dirname, join, resolve } = require('node:path');
const { randomUUID } = require('node:crypto');
const { scanJava, scanJavaSource, scanWorkspaceJava } = require('./java');
const { selectRoutes, selectAllRoutes, extractWorkspaceRoutes, makeContract } = require('./contract');
const { createApiTreeProvider } = require('./apiTree');
const { createClient, interfaceUrl, planSave, editable, previewFields, fingerprint } = require('./yapi');
const { PROJECT_TEMPLATE, projectConfigPath, parseProjectConfig, readRepositoryProject, secretKey } = require('./projects');
const { setLanguage, t } = require('./i18n');

/** 注册配置、预览与发布命令，并管理当前工作区的待发布预览。 */
function activate(context) {
    // 跟随 VS Code 编辑器显示语言切换运行时提示文案。
    setLanguage(vscode.env?.language || 'en');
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
        context.subscriptions.push(vscode.commands.registerCommand('springYapi.' + name, async (...args) => {
            if (busy) {
                void vscode.window.showInformationMessage(t('ext.busy'));
                return;
            }
            busy = true;
            try {
                await action(...args);
            } catch (error) {
                void vscode.window.showErrorMessage(t('ext.errorPrefix', { message: error.message }));
            } finally {
                busy = false;
            }
        }));
    }

    /** 优先从当前 Git 仓库的 .vscode/spring-yapi.json 读取配置，再兼容旧版工作区设置。 */
    async function projectFor({ root, folder }) {
        try {
            const content = await readFile(projectConfigPath(root), 'utf8');
            return parseProjectConfig(content);
        } catch (error) {
            if (error?.code !== 'ENOENT') throw error;
        }
        const isRepositoryFolder = root === folder.uri.fsPath;
        const configuration = isRepositoryFolder ? vscode.workspace.getConfiguration('springYapi', folder.uri) : undefined;
        const legacy = context.workspaceState.get('target:' + root);
        return readRepositoryProject(configuration, Boolean(vscode.workspace.workspaceFile), legacy);
    }

    /** 优先使用仓库配置中的 Token，兼容已保存在编辑器中的凭据。 */
    async function clientFor(project) {
        const token = project.token ?? await context.secrets.get(secretKey(project));
        if (!token) throw new Error(t('project.missingToken'));
        return createClient({ ...project, token });
    }

    /** 从实际项目根目录扫描各模块源码，生成光标所在 Controller 的 API 候选项。 */
    async function inspect(document, root, line) {
        if (!document || document.isClosed || document.isDirty) {
            throw new Error(t('ext.saveJavaFirst'));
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
        });
        const options = {
            responseWrapper: config.get('responseWrapper'),
            fieldNaming: config.get('fieldNaming'),
            projectRoot: root,
            ignoreRequestFields: config.get('ignoreRequestFields'),
            ignoreResponseFields: config.get('ignoreResponseFields'),
        };
        const routes = line === undefined ? selectAllRoutes(scan) : selectRoutes(scan, line);
        return { routes, scan, options };
    }

    /** 扫描当前工作区所有本地文件夹中的 Spring MVC Controller 并提取接口列表。 */
    async function scanWorkspaceEndpoints() {
        const folders = (vscode.workspace.workspaceFolders || []).filter(folder => folder.uri.scheme === 'file');
        if (!folders.length) return [];
        const fileLists = await Promise.all(folders.map(folder => vscode.workspace.findFiles(
            new vscode.RelativePattern(folder.uri, '**/src/main/java/**/*.java'),
            '**/{target,build,.git,node_modules}/**',
        )));
        const files = fileLists.flat().map(file => file.fsPath);
        if (!files.length) return [];
        const scan = await scanWorkspaceJava({
            extensionPath: context.extensionPath,
            files,
        });
        return extractWorkspaceRoutes(scan);
    }

    let apiTreeProvider;
    let treeView;
    const syncFilterState = ({ query, matchedCount, totalCount }) => {
        if (typeof vscode.commands?.executeCommand === 'function') {
            void vscode.commands.executeCommand('setContext', 'springYapi.apiListFiltered', Boolean(query));
        }
        if (treeView) {
            // 无匹配结果时清空 message，避免遮挡 VS Code 的 viewsWelcome 空搜索引导视图。
            treeView.message = query && matchedCount > 0
                ? t('tree.searchSummary', { query, matched: matchedCount, total: totalCount })
                : undefined;
        }
    };
    if (typeof vscode.window?.createTreeView === 'function' && typeof vscode.EventEmitter === 'function') {
        apiTreeProvider = createApiTreeProvider({
            vscode,
            scanWorkspace: scanWorkspaceEndpoints,
            workspaceState: context.workspaceState,
            getWorkspaceFolders: () => (vscode.workspace.workspaceFolders || []).filter(folder => folder.uri.scheme === 'file'),
            onStateChange: syncFilterState,
        });
        treeView = vscode.window.createTreeView('springYapi.apiList', {
            treeDataProvider: apiTreeProvider,
            showCollapseAll: true,
        });
        syncFilterState({ query: '', matchedCount: 0, totalCount: 0 });
        context.subscriptions.push(apiTreeProvider, treeView);

        let refreshTimer;
        const scheduleRefresh = () => {
            if (refreshTimer) clearTimeout(refreshTimer);
            refreshTimer = setTimeout(() => {
                refreshTimer = undefined;
                apiTreeProvider.refresh();
            }, 500);
        };
        context.subscriptions.push({
            dispose: () => {
                if (refreshTimer) clearTimeout(refreshTimer);
            },
        });
        if (typeof vscode.workspace.createFileSystemWatcher === 'function') {
            const watcher = vscode.workspace.createFileSystemWatcher('**/src/main/java/**/*.java');
            context.subscriptions.push(
                watcher,
                watcher.onDidCreate(scheduleRefresh),
                watcher.onDidChange(scheduleRefresh),
                watcher.onDidDelete(scheduleRefresh),
            );
        }
        if (typeof vscode.workspace.onDidChangeWorkspaceFolders === 'function') {
            context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(scheduleRefresh));
        }
    }

    context.subscriptions.push(vscode.commands.registerCommand('springYapi.searchApiList', async () => {
        if (!apiTreeProvider) return;
        const previousQuery = apiTreeProvider.getSearchQuery();
        if (typeof vscode.window?.createInputBox === 'function') {
            const inputBox = vscode.window.createInputBox();
            inputBox.title = t('tree.searchTitle');
            inputBox.placeholder = t('tree.searchPlaceholder');
            inputBox.value = previousQuery;
            let accepted = false;
            inputBox.onDidChangeValue(value => {
                apiTreeProvider.setSearchQuery(value);
            });
            inputBox.onDidAccept(() => {
                accepted = true;
                apiTreeProvider.setSearchQuery(inputBox.value);
                inputBox.hide();
            });
            inputBox.onDidHide(() => {
                if (!accepted) apiTreeProvider.setSearchQuery(previousQuery);
                inputBox.dispose();
            });
            inputBox.show();
            return;
        }
        if (typeof vscode.window?.showInputBox === 'function') {
            const value = await vscode.window.showInputBox({
                title: t('tree.searchTitle'),
                placeHolder: t('tree.searchPlaceholder'),
                value: previousQuery,
            });
            if (value !== undefined) apiTreeProvider.setSearchQuery(value);
        }
    }));

    context.subscriptions.push(vscode.commands.registerCommand('springYapi.clearApiSearch', () => {
        apiTreeProvider?.clearSearch();
    }));

    context.subscriptions.push(vscode.commands.registerCommand('springYapi.refreshApiList', () => {
        apiTreeProvider?.refresh();
    }));

    context.subscriptions.push(vscode.commands.registerCommand('springYapi.toggleGroupBy', async () => {
        if (!apiTreeProvider) return;
        const next = await apiTreeProvider.toggleGroupBy();
        void vscode.window.showInformationMessage(
            t(next === 'path' ? 'tree.groupByPath' : 'tree.groupByController'),
        );
    }));

    context.subscriptions.push(vscode.commands.registerCommand('springYapi.openEndpoint', async node => {
        if (!node?.sourceFile) return;
        try {
            const document = await vscode.workspace.openTextDocument(vscode.Uri.file(node.sourceFile));
            const lineNumber = Math.max(0, ((node.kind === 'controller' ? node.ownerStart : node.start) || 1) - 1);
            const selection = typeof vscode.Range === 'function'
                ? new vscode.Range(lineNumber, 0, lineNumber, 0)
                : undefined;
            await vscode.window.showTextDocument(document, selection ? { selection } : undefined);
        } catch (error) {
            void vscode.window.showErrorMessage(t('ext.errorPrefix', { message: error.message }));
        }
    }));

    context.subscriptions.push(vscode.commands.registerCommand('springYapi.copyEndpointPath', async node => {
        if (!node?.path) return;
        if (vscode.env?.clipboard?.writeText) {
            await vscode.env.clipboard.writeText(node.path);
            void vscode.window.showInformationMessage(t('tree.copiedPath', { path: node.path }));
        }
    }));

    /** 复制当前方法（或 API 列表选中接口）对应的 YApi 接口文档链接。 */
    register('copyYapiUrl', async target => {
        let document;
        let method;
        let path;
        if (target?.kind === 'endpoint' && target.sourceFile) {
            document = { uri: vscode.Uri.file(target.sourceFile) };
            method = target.httpMethod;
            path = target.path;
        } else {
            const editor = vscode.window.activeTextEditor;
            document = editor?.document;
            const line = editor ? editor.selection.active.line + 1 : undefined;
            if (!document || document.languageId !== 'java' || document.uri.scheme !== 'file') {
                throw new Error(t('ext.placeCursorInJava'));
            }
            const scan = await scanJavaSource({
                extensionPath: context.extensionPath,
                source: document.uri.fsPath,
                content: typeof document.getText === 'function' ? document.getText() : '',
            });
            const routes = selectRoutes(scan, line);
            if (!routes.length) throw new Error(t('ext.noSpringRoute'));
            const chosen = routes.length === 1 ? { route: routes[0] } : await vscode.window.showQuickPick(
                routes.map(route => ({ label: route.httpMethod + ' ' + route.path, route })),
                { placeHolder: t('ext.selectRoutePlaceholder') },
            );
            if (!chosen) return;
            method = chosen.route.httpMethod;
            path = chosen.route.path;
        }
        const repository = await currentRepository(document);
        const project = await projectFor(repository);
        if (!project) throw new Error(t('ext.missingProjectConfig'));
        const api = await clientFor(project);
        const existing = api.findSummary ? await api.findSummary(method, path) : await api.find(method, path);
        if (!existing?._id) {
            throw new Error(t('ext.endpointNotFoundInYapi', { method, path }));
        }
        const url = interfaceUrl({ baseUrl: project.baseUrl, projectId: project.projectId, interfaceId: existing._id });
        if (vscode.env?.clipboard?.writeText) {
            await vscode.env.clipboard.writeText(url);
        }
        vscode.window.setStatusBarMessage?.(t('ext.copiedYapiUrl', { url }), 3000);
    });

    /** 打开当前仓库的 .vscode/spring-yapi.json，不存在时自动生成默认模板。 */
    register('configure', async () => {
        const document = vscode.window.activeTextEditor?.document;
        let root;
        if (document?.uri.scheme === 'file') {
            ({ root } = await currentRepository(document));
        } else {
            const folders = (vscode.workspace.workspaceFolders || []).filter(folder => folder.uri.scheme === 'file');
            if (!folders.length) throw new Error(t('ext.openLocalRepo'));
            if (folders.length === 1) {
                ({ root } = await currentRepository(undefined));
            } else {
                const chosen = await vscode.window.showQuickPick(
                    folders.map(folder => ({ label: folder.name || folder.uri.fsPath, description: folder.uri.fsPath, folder })),
                    { placeHolder: t('ext.selectRepoPlaceholder') },
                );
                if (!chosen) return;
                root = chosen.folder.uri.fsPath;
            }
        }
        const configPath = projectConfigPath(root);
        try {
            await access(configPath);
        } catch {
            await mkdir(dirname(configPath), { recursive: true });
            try {
                await writeFile(configPath, PROJECT_TEMPLATE, { encoding: 'utf8', flag: 'wx' });
            } catch (error) {
                if (error?.code !== 'EEXIST') throw error;
            }
        }
        const configDocument = await vscode.workspace.openTextDocument(vscode.Uri.file(configPath));
        await vscode.window.showTextDocument(configDocument);
    });

    register('preview', async target => {
        preview = undefined;
        let document;
        let line;
        if (target?.kind === 'endpoint' && target.sourceFile) {
            document = await vscode.workspace.openTextDocument(vscode.Uri.file(target.sourceFile));
            line = target.start;
        } else {
            const editor = vscode.window.activeTextEditor;
            document = editor?.document;
            line = editor ? editor.selection.active.line + 1 : undefined;
        }
        if (!document || document.languageId !== 'java' || document.uri.scheme !== 'file') {
            throw new Error(t('ext.placeCursorInJava'));
        }
        const repository = await currentRepository(document);
        const { root } = repository;
        const project = await projectFor(repository);
        if (!project) throw new Error(t('ext.missingProjectConfig'));
        const api = await clientFor(project);
        const { routes, scan, options } = await inspect(document, root, line);
        if (!routes.length) throw new Error(t('ext.noSpringRoute'));
        const matchedTarget = target?.kind === 'endpoint'
            ? routes.find(route => route.httpMethod === target.httpMethod && route.path === target.path)
            : undefined;
        const chosen = matchedTarget
            ? { route: matchedTarget }
            : (routes.length === 1 ? { route: routes[0] } : await vscode.window.showQuickPick(
                routes.map(route => ({ label: route.httpMethod + ' ' + route.path, route })),
                { placeHolder: t('ext.selectRoutePlaceholder') },
            ));
        if (!chosen) return;
        const contract = makeContract(chosen.route, scan, options);
        const { method, path } = contract.result;
        const existing = await api.find(method, path);
        let categoryId = existing?.catid;
        if (!existing) {
            const categories = await api.categories();
            if (!categories.length) throw new Error(t('ext.noCategories'));
            const category = await vscode.window.showQuickPick(
                categories.map(item => ({ label: item.name, id: item._id })),
                { placeHolder: t('ext.selectCategoryPlaceholder') },
            );
            if (!category) return;
            categoryId = category.id;
        }
        const plan = planSave({ existing, contract, categoryId, projectId: project.projectId });
        const id = randomUUID();
        const before = vscode.Uri.parse('spring-yapi:/' + id + '/before.json');
        const after = vscode.Uri.parse('spring-yapi:/' + id + '/after.json');
        documents.set(before.toString(), JSON.stringify(previewFields(plan.previous), null, 2));
        documents.set(after.toString(), JSON.stringify(previewFields(plan.after), null, 2));
        const title = 'YApi · ' + project.name + ' · ' + method + ' ' + path;
        await vscode.commands.executeCommand('vscode.diff', before, after, title);
        const { name, baseUrl, projectId } = project;
        preview = {
            mode: 'method',
            root,
            project: { name, baseUrl, projectId },
            document,
            line,
            items: [{ contract, existing, plan }],
        };
        const warnings = [...contract.requestWarnings, ...contract.responseWarnings];
        if (warnings.length) {
            void vscode.window.showWarningMessage(t('ext.unresolvedWarnings', {
                warnings: warnings.join(t('common.listSeparator')),
            }));
        } else {
            void vscode.window.showInformationMessage(t('ext.previewReady'));
        }
    });

    /** 预览当前 Java 文件（或资源管理器/API 列表中选中的 Controller 文件）的所有 Spring MVC 接口，并支持统一发布。 */
    register('previewFile', async resource => {
        preview = undefined;
        const fileUri = resource?.scheme === 'file'
            ? resource
            : (resource?.sourceFile ? vscode.Uri.file(resource.sourceFile) : undefined);
        const document = fileUri
            ? await vscode.workspace.openTextDocument(fileUri)
            : vscode.window.activeTextEditor?.document;
        if (!document || document.languageId !== 'java' || document.uri.scheme !== 'file') {
            throw new Error(t('ext.placeCursorInJava'));
        }
        const repository = await currentRepository(document);
        const { root } = repository;
        const project = await projectFor(repository);
        if (!project) throw new Error(t('ext.missingProjectConfig'));
        const api = await clientFor(project);
        const { routes, scan, options } = await inspect(document, root);
        if (!routes.length) throw new Error(t('ext.noSpringRoutesInFile'));

        const entries = [];
        for (const route of routes) {
            const contract = makeContract(route, scan, options);
            const { method, path } = contract.result;
            const existing = await api.find(method, path);
            entries.push({ contract, existing });
        }

        const newCount = entries.filter(item => !item.existing).length;
        let newCategoryId;
        if (newCount > 0) {
            const categories = await api.categories();
            if (!categories.length) throw new Error(t('ext.noCategories'));
            const category = await vscode.window.showQuickPick(
                categories.map(item => ({ label: item.name, id: item._id })),
                { placeHolder: t('ext.selectCategoryFilePlaceholder', { count: newCount }) },
            );
            if (!category) return;
            newCategoryId = category.id;
        }

        const items = entries.map(({ contract, existing }) => ({
            contract,
            existing,
            plan: planSave({
                existing,
                contract,
                categoryId: existing?.catid ?? newCategoryId,
                projectId: project.projectId,
            }),
        }));

        const beforeMap = {};
        const afterMap = {};
        const warningList = [];
        let changedCount = 0;
        for (const item of items) {
            const key = item.contract.result.method + ' ' + item.contract.result.path;
            const previousFields = previewFields(item.plan.previous);
            const nextFields = previewFields(item.plan.after);
            beforeMap[key] = previousFields;
            afterMap[key] = nextFields;
            if (fingerprint(previousFields) !== fingerprint(nextFields)) changedCount += 1;
            const itemWarnings = [...item.contract.requestWarnings, ...item.contract.responseWarnings];
            if (itemWarnings.length) {
                warningList.push(key + ': ' + itemWarnings.join(t('common.listSeparator')));
            }
        }

        const id = randomUUID();
        const before = vscode.Uri.parse('spring-yapi:/' + id + '/before.json');
        const after = vscode.Uri.parse('spring-yapi:/' + id + '/after.json');
        documents.set(before.toString(), JSON.stringify(beforeMap, null, 2));
        documents.set(after.toString(), JSON.stringify(afterMap, null, 2));
        const title = 'YApi · ' + project.name + ' · ' + basename(document.uri.fsPath) + ' (' + items.length + ')';
        await vscode.commands.executeCommand('vscode.diff', before, after, title);

        const { name, baseUrl, projectId } = project;
        preview = {
            mode: 'file',
            root,
            project: { name, baseUrl, projectId },
            document,
            items,
        };
        if (warningList.length) {
            void vscode.window.showWarningMessage(t('ext.unresolvedWarnings', {
                warnings: warningList.join(t('common.listSeparator')),
            }));
        } else {
            void vscode.window.showInformationMessage(t('ext.previewFileReady', {
                count: items.length,
                changed: changedCount,
            }));
        }
    });

    register('publish', async () => {
        if (!preview) throw new Error(t('ext.previewFirst'));
        const { mode, project, root, document, line, items } = preview;
        const changed = items.filter(item => (
            fingerprint(previewFields(item.plan.previous)) !== fingerprint(previewFields(item.plan.after))
        ));
        if (!changed.length) {
            void vscode.window.showInformationMessage(t('ext.alreadyUpToDate'));
            return;
        }
        const header = project.name + ' · ' + project.baseUrl + ' / ' + project.projectId;
        let confirmTitle;
        let confirmDetail;
        if (mode === 'method') {
            const { existing, contract } = changed[0];
            const { method, path } = contract.result;
            confirmTitle = t(existing ? 'ext.confirmUpdate' : 'ext.confirmCreate', { method, path });
            confirmDetail = header;
        } else {
            const created = changed.filter(item => !item.existing).length;
            const updated = changed.length - created;
            confirmTitle = t('ext.confirmBatchPublish', { count: changed.length, created, updated });
            const lines = changed.map(item => (item.existing ? '~ ' : '+ ') + item.contract.result.method + ' ' + item.contract.result.path);
            confirmDetail = header + '\n' + lines.join('\n');
        }
        const confirmation = await vscode.window.showWarningMessage(
            confirmTitle,
            { modal: true, detail: confirmDetail },
            t('ext.publishAction'),
        );
        if (!confirmation) return;

        // 发布前统一复核本地源码、仓库绑定及远端 YApi 状态，全部通过后再执行写入。
        const { routes, scan, options } = await inspect(document, root, mode === 'method' ? line : undefined);
        for (const item of changed) {
            const { method, path } = item.contract.result;
            const route = routes.find(candidate => candidate.path === path && candidate.httpMethod === method);
            if (!route || fingerprint(makeContract(route, scan, options)) !== fingerprint(item.contract)) {
                throw new Error(t('ext.localChanged'));
            }
        }
        const repository = await currentRepository(document);
        const configured = await projectFor(repository);
        if (repository.root !== root || !configured || secretKey(configured) !== secretKey(project)) {
            throw new Error(t('ext.bindingChanged'));
        }
        const api = await clientFor(configured);
        for (const item of changed) {
            const { method, path } = item.contract.result;
            const latest = await api.find(method, path);
            if (latest?._id !== item.existing?._id || fingerprint(editable(latest)) !== fingerprint(item.plan.previous)) {
                throw new Error(t('ext.remoteChanged'));
            }
        }
        for (const item of changed) {
            await api.save(item.plan.payload);
        }
        preview = undefined;
        if (mode === 'method') {
            const { method, path } = changed[0].contract.result;
            void vscode.window.showInformationMessage(t('ext.publishSuccess', { method, path }));
        } else {
            void vscode.window.showInformationMessage(t('ext.publishBatchSuccess', { count: changed.length }));
        }
    });
}

/** 从当前文件逐级向上寻找最近的 .git 目录或工作树标记。 */
async function currentRepository(document) {
    const isLocalDocument = document?.uri.scheme === 'file';
    const folders = vscode.workspace.workspaceFolders || [];
    const folder = isLocalDocument ? vscode.workspace.getWorkspaceFolder(document.uri) :
        (folders.length === 1 ? folders[0] : undefined);
    if (!folder || folder.uri.scheme !== 'file') throw new Error(t('ext.openFileInLocalRepo'));
    let directory = isLocalDocument ? dirname(document.uri.fsPath) : folder.uri.fsPath;
    for (;;) {
        try {
            await access(join(directory, '.git'));
            return { root: directory, folder };
        } catch {
            // 找不到标记时继续向上查找。
        }
        const parent = dirname(directory);
        if (parent === directory) return { root: folder.uri.fsPath, folder };
        directory = parent;
    }
}

module.exports = { activate };
