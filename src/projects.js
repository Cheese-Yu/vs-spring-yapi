const { join } = require('node:path');
const { normalizeBase } = require('./yapi');
const { t } = require('./i18n');

const PROJECT_TEMPLATE = JSON.stringify({
    name: '',
    baseUrl: '',
    projectId: 0,
    token: '',
}, null, 2) + '\n';

/** 返回仓库根目录下的项目配置文件路径（.vscode/spring-yapi.json）。 */
function projectConfigPath(root) {
    return join(root, '.vscode', 'spring-yapi.json');
}

/** 校验项目地址、ID 和配置中的 Token，并统一项目结构。 */
function readProject(value) {
    const id = value?.projectId;
    const projectId = typeof id === 'string' || typeof id === 'number' ? String(id).trim() : '';
    if (!/^[1-9]\d*$/.test(projectId) || !Number.isSafeInteger(Number(projectId))) {
        throw new Error(t('project.invalidProjectId'));
    }
    if (typeof value.baseUrl !== 'string' || !value.baseUrl.trim()) {
        throw new Error(t('project.missingBaseUrl'));
    }
    let baseUrl;
    try {
        baseUrl = normalizeBase(value.baseUrl.trim());
    } catch {
        throw new Error(t('project.invalidBaseUrl'));
    }
    const token = value.token;
    if (token !== undefined && (typeof token !== 'string' || !token.trim())) {
        throw new Error(t('project.missingToken'));
    }
    const name = typeof value.name === 'string' ? value.name.trim() : '';
    return { name: name || t('project.defaultName', { id: projectId }), baseUrl, projectId, ...(token === undefined ? {} : { token: token.trim() }) };
}

/** 解析 .vscode/spring-yapi.json 文本内容并校验项目配置。 */
function parseProjectConfig(content) {
    let parsed;
    try {
        parsed = JSON.parse(content);
    } catch {
        throw new Error(t('project.invalidJson'));
    }
    return readProject(parsed);
}

/** 根据服务器和项目 ID 隔离 Token，并兼容旧版本已经保存的密钥。 */
function secretKey({ baseUrl, projectId }) {
    return 'yapi-token:' + baseUrl + ':' + projectId;
}

/** 仅兼容读取旧版本仓库级工作区设置，不读取全局 User 设置。 */
function readRepositoryProject(configuration, hasWorkspaceFile, legacy) {
    const level = hasWorkspaceFile ? 'workspaceFolderValue' : 'workspaceValue';
    const value = configuration?.inspect('project')?.[level];
    if (value !== undefined) return readProject(value);

    // 仅迁移目录级旧设置，多个候选时由用户明确绑定一个项目。
    const previousList = configuration?.inspect('projects')?.[level];
    if (Array.isArray(previousList) && previousList.length) {
        if (previousList.length !== 1) {
            throw new Error(t('project.multipleLegacyProjects'));
        }
        return readProject(previousList[0]);
    }
    return legacy ? readProject(legacy) : undefined;
}

module.exports = {
    PROJECT_TEMPLATE,
    projectConfigPath,
    parseProjectConfig,
    readRepositoryProject,
    secretKey,
};
