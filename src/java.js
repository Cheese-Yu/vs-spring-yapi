const { readFile } = require('node:fs/promises');
const { getJavaParser, parseJavaUnit } = require('./javaParser');

const CONTROLLER_PATTERN = /@(?:[\w.]+\.)?(?:Rest)?Controller\b/;
const ENDPOINT_PATTERN = /@(?:[\w.]+\.)?(?:(?:Rest)?Controller|FeignClient)\b/;
const READ_BATCH_SIZE = 32;

/** 分批并发读取 Java 源文件并调用 web-tree-sitter 解析语法树。 */
async function scanFiles({ extensionPath, selected, files, filterController, includeFeignClients = true }) {
    const uniqueFiles = [...new Set(files)];
    if (!uniqueFiles.length) return { types: [], methods: [] };

    const scanAll = selected === '*';
    const filterPattern = includeFeignClients ? ENDPOINT_PATTERN : CONTROLLER_PATTERN;
    const parser = await getJavaParser(extensionPath);
    const types = [];
    const methods = [];

    for (let i = 0; i < uniqueFiles.length; i += READ_BATCH_SIZE) {
        const batch = uniqueFiles.slice(i, i + READ_BATCH_SIZE);
        const contents = await Promise.all(batch.map(async filePath => {
            try {
                const content = await readFile(filePath, 'utf8');
                if (filterController && !filterPattern.test(content)) return undefined;
                return { filePath, content };
            } catch (error) {
                if (!scanAll && filePath === selected) throw error;
                return undefined;
            }
        }));
        for (const item of contents) {
            if (!item) continue;
            parseJavaUnit(parser, item.content, {
                sourceFile: item.filePath,
                selected: scanAll || item.filePath === selected,
                scanAll,
                includeFeignClients,
                types,
                methods,
            });
        }
    }

    return { types, methods };
}

/** 扫描当前目标 Controller / FeignClient 及工作区关联源码，提取类型结构与路由方法。 */
async function scanJava({ extensionPath, source, files }) {
    return scanFiles({
        extensionPath,
        selected: source,
        files: [source, ...files],
        filterController: false,
        includeFeignClients: true,
    });
}

/** 直接解析单个 Java 源码文本，无需读取磁盘或扫描整个工作区。 */
async function scanJavaSource({ extensionPath, source, content }) {
    const parser = await getJavaParser(extensionPath);
    const types = [];
    const methods = [];
    parseJavaUnit(parser, content, {
        sourceFile: source,
        selected: true,
        scanAll: false,
        includeFeignClients: true,
        types,
        methods,
    });
    return { types, methods };
}

/** 预筛包含 @Controller / @RestController（以及可选 @FeignClient）的源码文件后批量解析工作区全部接口。 */
async function scanWorkspaceJava({ extensionPath, files, includeFeignClients = true }) {
    return scanFiles({
        extensionPath,
        selected: '*',
        files,
        filterController: true,
        includeFeignClients,
    });
}

module.exports = { scanJava, scanJavaSource, scanWorkspaceJava };
