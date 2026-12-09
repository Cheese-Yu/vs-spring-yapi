/** 极简中英双语运行时文案表，自动跟随 VS Code 的显示语言（vscode.env.language）。 */
const MESSAGES = {
    // 扩展命令与提示
    'ext.busy': {
        en: 'Spring YApi is still processing the previous operation.',
        zh: 'Spring YApi 正在处理上一个操作。',
    },
    'ext.errorPrefix': {
        en: 'Spring YApi: {message}',
        zh: 'Spring YApi：{message}',
    },
    'ext.saveJavaFirst': {
        en: 'Please open and save the target Java file before previewing again.',
        zh: '请打开并保存目标 Java 文件后重新预览。',
    },
    'ext.openLocalRepo': {
        en: 'Please open a local project repository to configure.',
        zh: '请先打开要配置的本地项目仓库。',
    },
    'ext.selectRepoPlaceholder': {
        en: 'Select the repository to configure Spring YApi',
        zh: '请选择要配置 Spring YApi 的仓库',
    },
    'ext.placeCursorInJava': {
        en: 'Please place the cursor inside a local Java Controller method.',
        zh: '请把光标放在本地 Java Controller 方法内。',
    },
    'ext.missingProjectConfig': {
        en: 'Please configure the YApi project in .vscode/spring-yapi.json (run "Spring YApi: Open Project Settings" to create it).',
        zh: '请先在当前仓库的 .vscode/spring-yapi.json 中配置 YApi 项目（可运行「Spring YApi: 打开项目设置」自动创建）。',
    },
    'ext.noSpringRoute': {
        en: 'No recognizable Spring MVC endpoint found at the cursor position.',
        zh: '光标位置没有可识别的 Spring MVC 接口。',
    },
    'ext.noSpringRoutesInFile': {
        en: 'No recognizable Spring MVC endpoints found in the current file.',
        zh: '当前文件中没有可识别的 Spring MVC 接口。',
    },
    'ext.selectRoutePlaceholder': {
        en: 'Select a route for this method',
        zh: '请选择该方法的一个路由',
    },
    'ext.noCategories': {
        en: 'No available categories found in the YApi project.',
        zh: 'YApi 项目中暂无可用分组。',
    },
    'ext.selectCategoryPlaceholder': {
        en: 'Select a YApi category for the new endpoint',
        zh: '请选择新增接口的 YApi 分组',
    },
    'ext.selectCategoryFilePlaceholder': {
        en: 'Select a YApi category for {count} new endpoint(s) in this file',
        zh: '请选择本文件 {count} 个新增接口的 YApi 分组',
    },
    'ext.unresolvedWarnings': {
        en: 'Unresolved fields kept from existing YApi doc: {warnings}',
        zh: '未解析的字段沿用 YApi 文档：{warnings}',
    },
    'ext.previewReady': {
        en: 'Review the diff, then run "Spring YApi: Publish Current Preview".',
        zh: '检查差异后，运行「Spring YApi：发布当前预览」。',
    },
    'ext.previewFileReady': {
        en: 'Previewed {count} endpoint(s) ({changed} changed). Review the diff, then run "Spring YApi: Publish Current Preview".',
        zh: '已预览当前文件共 {count} 个接口（{changed} 个有变更）。检查差异后，运行「Spring YApi：发布当前预览」。',
    },
    'ext.previewFirst': {
        en: 'Please generate an endpoint preview first.',
        zh: '请先生成接口预览。',
    },
    'ext.alreadyUpToDate': {
        en: 'The YApi endpoint already matches the preview.',
        zh: 'YApi 接口已经与预览一致。',
    },
    'ext.confirmUpdate': {
        en: 'Update {method} {path}',
        zh: '更新 {method} {path}',
    },
    'ext.confirmCreate': {
        en: 'Create {method} {path}',
        zh: '新增 {method} {path}',
    },
    'ext.confirmBatchPublish': {
        en: 'Publish {count} endpoint(s) from current file ({created} new, {updated} updated)',
        zh: '发布当前文件的 {count} 个接口（新增 {created}，更新 {updated}）',
    },
    'ext.publishAction': {
        en: 'Publish to YApi',
        zh: '发布到 YApi',
    },
    'ext.localChanged': {
        en: 'Local endpoint definition changed. Please regenerate the preview.',
        zh: '本地接口定义已变化，请重新生成预览。',
    },
    'ext.bindingChanged': {
        en: 'Repository YApi project binding changed. Please regenerate the preview.',
        zh: '仓库绑定的 YApi 项目已变更，请重新生成预览。',
    },
    'ext.remoteChanged': {
        en: 'Remote YApi endpoint changed. Please regenerate the preview.',
        zh: 'YApi 接口已变化，请重新生成预览。',
    },
    'ext.publishSuccess': {
        en: 'Published to YApi: {method} {path}',
        zh: 'YApi 发布成功：{method} {path}',
    },
    'ext.publishBatchSuccess': {
        en: 'Published {count} endpoint(s) to YApi.',
        zh: 'YApi 批量发布成功：共 {count} 个接口。',
    },
    'ext.openFileInLocalRepo': {
        en: 'Please open a file inside the local repository to sync.',
        zh: '请在要同步的本地仓库中打开文件。',
    },
    'ext.endpointNotFoundInYapi': {
        en: 'Endpoint {method} {path} was not found in YApi. Please preview and publish it first.',
        zh: 'YApi 中未找到接口 {method} {path}，请先预览并发布。',
    },
    'ext.copiedYapiUrl': {
        en: 'Copied YApi link: {url}',
        zh: '已复制 YApi 链接：{url}',
    },

    // 项目配置
    'project.defaultName': {
        en: 'Project {id}',
        zh: '项目 {id}',
    },
    'project.invalidProjectId': {
        en: 'projectId must be a positive integer.',
        zh: 'projectId 必须是正整数。',
    },
    'project.missingBaseUrl': {
        en: 'Please fill in the YApi root URL (baseUrl).',
        zh: '请填写 YApi 根地址 baseUrl。',
    },
    'project.invalidBaseUrl': {
        en: 'baseUrl must be a valid HTTP or HTTPS root URL.',
        zh: 'baseUrl 必须是有效的 HTTP 或 HTTPS 根地址。',
    },
    'project.missingToken': {
        en: 'Please fill in token in the current repository\'s .vscode/spring-yapi.json.',
        zh: '请在当前仓库的 .vscode/spring-yapi.json 中填写 token。',
    },
    'project.invalidJson': {
        en: 'Invalid JSON syntax in .vscode/spring-yapi.json.',
        zh: '.vscode/spring-yapi.json 格式无效，请检查 JSON 语法。',
    },
    'project.multipleLegacyProjects': {
        en: 'Multiple legacy springYapi.projects entries found. Please specify a single project in .vscode/spring-yapi.json.',
        zh: '此仓库原有多个 springYapi.projects，请改用 .vscode/spring-yapi.json 指定一个项目。',
    },

    // Java 解析器
    'java.parseFailed': {
        en: 'Java parsing failed: {detail}',
        zh: 'Java 解析失败：{detail}',
    },

    // Spring 契约解析
    'contract.mustBeStringArray': {
        en: 'springYapi.{key} must be an array of strings.',
        zh: 'springYapi.{key} 必须是字符串数组。',
    },
    'contract.circularRef': {
        en: 'Circular reference: {id}',
        zh: '循环引用：{id}',
    },
    'contract.typeNotFound': {
        en: 'Type not found: {name}',
        zh: '找不到类型：{name}',
    },
    'contract.dynamicRoutePath': {
        en: 'Current route contains path constants or placeholders that cannot be statically resolved.',
        zh: '当前路由包含无法静态解析的路径常量或配置占位符。',
    },
    'contract.missingHttpMethod': {
        en: 'Current route must declare an explicit HTTP method.',
        zh: '当前路由需要声明明确的 HTTP 方法。',
    },
    'contract.unresolvedParamName': {
        en: 'Unable to statically resolve parameter name: {name}',
        zh: '无法静态解析参数名：{name}',
    },
    'contract.unresolvedParamDefault': {
        en: 'Unable to statically resolve parameter default value: {name}',
        zh: '无法静态解析参数默认值：{name}',
    },
    'contract.unresolvedParamBinding': {
        en: 'Unresolved request parameter binding: {name}',
        zh: '未解析的请求参数绑定：{name}',
    },

    // YApi 客户端
    'yapi.invalidBaseUrl': {
        en: 'Please enter a valid YApi root URL, e.g. https://yapi.example.com.',
        zh: '请输入 YApi 根地址，例如 https://yapi.example.com。',
    },
    'yapi.networkError': {
        en: 'Unable to connect to YApi. Please check your network and server URL.',
        zh: '无法连接 YApi，请检查网络和服务器地址。',
    },
    'yapi.errorPrefix': {
        en: 'YApi: {reason}',
        zh: 'YApi：{reason}',
    },
    'yapi.redacted': {
        en: '[redacted]',
        zh: '[已隐藏]',
    },
    'yapi.invalidJson': {
        en: 'Server returned invalid JSON',
        zh: '服务器返回了无效的 JSON',
    },
    'yapi.projectMismatch': {
        en: 'Unable to confirm the YApi endpoint belongs to the current project.',
        zh: '无法确认 YApi 接口属于当前项目。',
    },
    'yapi.unsupportedListFormat': {
        en: 'Unsupported endpoint list format returned by YApi.',
        zh: 'YApi 返回的项目接口列表格式不支持。',
    },
    'yapi.duplicateEndpoints': {
        en: 'Multiple YApi endpoints match the same HTTP method and path. Please deduplicate them first.',
        zh: 'YApi 中有多个同方法同路径接口，请先处理重复项。',
    },
    'yapi.listTooLarge': {
        en: 'Unable to read the full endpoint list for this project.',
        zh: '无法完整读取项目的接口列表。',
    },
    'yapi.unsupportedCategoryFormat': {
        en: 'Unsupported category list format returned by YApi.',
        zh: 'YApi 返回的接口分组格式不支持。',
    },
    'yapi.unresolvedNewEndpoint': {
        en: 'New endpoint has unresolved schemas: {warnings}',
        zh: '新接口有未解析的结构：{warnings}',
    },
    'yapi.missingCategory': {
        en: 'Please select a YApi category.',
        zh: '请选择 YApi 接口分组。',
    },
    // API 列表视图
    'tree.openEndpoint': {
        en: 'Open Endpoint Source',
        zh: '打开接口源码',
    },
    'tree.copiedPath': {
        en: 'Copied path: {path}',
        zh: '已复制路径：{path}',
    },
    'tree.groupByController': {
        en: 'API list grouped by Controller.',
        zh: 'API 列表已切换为按 Controller 分组。',
    },
    'tree.groupByPath': {
        en: 'API list grouped by path prefix.',
        zh: 'API 列表已切换为按路径前缀分组。',
    },
    'tree.searchTitle': {
        en: 'Search API Endpoints',
        zh: '搜索 API 接口',
    },
    'tree.searchPlaceholder': {
        en: 'Filter by path, HTTP method, description, or Controller (space-separated)',
        zh: '输入路径、HTTP 方法、接口说明或 Controller 名称（空格分词，清空可重置）',
    },
    'tree.searchSummary': {
        en: 'Search: "{query}" ({matched}/{total})',
        zh: '搜索：“{query}”（{matched}/{total}）',
    },
    'common.listSeparator': {
        en: '; ',
        zh: '；',
    },
};

/** 从环境配置推断默认语言，未指定时默认使用英文。 */
function detectInitialLanguage() {
    try {
        const nls = process.env.VSCODE_NLS_CONFIG ? JSON.parse(process.env.VSCODE_NLS_CONFIG) : undefined;
        return normalizeLanguage(nls?.locale);
    } catch {
        return 'en';
    }
}

/** 将 VS Code 语言码归一化为 zh 或 en。 */
function normalizeLanguage(language) {
    return /^zh\b/i.test(String(language || '')) ? 'zh' : 'en';
}

let currentLanguage = detectInitialLanguage();

/** 设置当前运行时文案语言（通常在扩展激活时传入 vscode.env.language）。 */
function setLanguage(language) {
    currentLanguage = normalizeLanguage(language);
}

/** 获取当前运行时文案语言（zh 或 en）。 */
function getLanguage() {
    return currentLanguage;
}

/** 根据当前语言返回本地化文案，并替换 {key} 占位符。 */
function t(key, params = {}) {
    const entry = MESSAGES[key];
    if (!entry) return key;
    const template = entry[currentLanguage] || entry.en;
    return template.replace(/\{(\w+)\}/g, (_match, name) => (
        Object.hasOwn(params, name) ? String(params[name]) : ''
    ));
}

module.exports = { setLanguage, getLanguage, t };
