const { execFile } = require('node:child_process');
const { existsSync } = require('node:fs');
const { readFile } = require('node:fs/promises');
const { delimiter, dirname, join } = require('node:path');
const { promisify } = require('node:util');
const { t } = require('./i18n');

const exec = promisify(execFile);
const CONTROLLER_PATTERN = /@(?:[\w.]+\.)?(?:Rest)?Controller\b/;

/** 查找当前 JDK，兼容 Java 8 的 tools.jar 和较新版本的 jdk.compiler 模块。 */
async function findJdk(configuredHome) {
    const home = configuredHome || process.env.JAVA_HOME;
    const requestedJava = home ? join(home, 'bin', 'java') : 'java';
    const { stderr } = await exec(requestedJava, ['-XshowSettings:properties', '-version']);
    const runtime = /^\s*java\.home\s*=\s*(.+)$/m.exec(stderr)?.[1].trim();
    if (!runtime) throw new Error(t('java.noJdkHome'));
    const root = [runtime, dirname(runtime)].find(candidate => existsSync(join(candidate, 'bin', 'javac')));
    if (!root) throw new Error(t('java.needJavac'));
    return {
        java: join(root, 'bin', 'java'),
        javac: join(root, 'bin', 'javac'),
        toolsJar: join(root, 'lib', 'tools.jar'),
    };
}

/** 调用已编译的 SpringSource 解析器，将文件清单通过标准输入传入。 */
async function runSpringSource({ extensionPath, selected, files, javaHome }) {
    const jdk = await findJdk(javaHome);
    const compiled = join(extensionPath, 'out', 'java');
    const classpath = [compiled, jdk.toolsJar].filter(existsSync).join(delimiter);
    const input = [selected, ...files].join('\n') + '\n';
    return new Promise((resolve, reject) => {
        const child = execFile(jdk.java, ['-Xmx512m', '-cp', classpath, 'SpringSource'], {
            maxBuffer: 32 * 1024 * 1024,
            timeout: 30000,
            encoding: 'utf8',
        }, (error, stdout, stderr) => {
            if (stderr.trim()) return reject(new Error(t('java.parseFailed', { detail: stderr.trim().split('\n')[0] })));
            if (error) return reject(error);
            try {
                resolve(JSON.parse(stdout));
            } catch (parseError) {
                reject(parseError);
            }
        });
        child.stdin.on('error', () => { /* 子进程退出的原因由 execFile 回调报告。 */ });
        child.stdin.end(input, 'utf8');
    });
}

/** 将文件清单传给解析器，避免工作区较大时超过系统的命令行长度限制。 */
async function scanJava({ extensionPath, source, files, javaHome }) {
    return runSpringSource({
        extensionPath,
        selected: source,
        files: [...new Set([source, ...files])],
        javaHome,
    });
}

/** 预筛包含 @Controller / @RestController 的源码文件后批量解析工作区全部接口。 */
async function scanWorkspaceJava({ extensionPath, files, javaHome }) {
    const uniqueFiles = [...new Set(files)];
    const candidates = [];
    const batchSize = 32;
    for (let i = 0; i < uniqueFiles.length; i += batchSize) {
        const batch = uniqueFiles.slice(i, i + batchSize);
        const matches = await Promise.all(batch.map(async filePath => {
            try {
                const content = await readFile(filePath, 'utf8');
                return CONTROLLER_PATTERN.test(content) ? filePath : undefined;
            } catch {
                return undefined;
            }
        }));
        for (const match of matches) {
            if (match) candidates.push(match);
        }
    }
    if (!candidates.length) return { types: [], methods: [] };
    return runSpringSource({
        extensionPath,
        selected: '*',
        files: candidates,
        javaHome,
    });
}

module.exports = { findJdk, scanJava, scanWorkspaceJava };
