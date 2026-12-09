const { existsSync, mkdirSync } = require('node:fs');
const { join } = require('node:path');
const { spawnSync } = require('node:child_process');
const { findJdk } = require('../src/java');

/** 编译可在 JDK 8 及更新版本运行的 Java 源码分析器。 */
async function build() {
    const root = join(__dirname, '..');
    const output = join(root, 'out', 'java');
    mkdirSync(output, { recursive: true });
    const { javac, toolsJar } = await findJdk();
    const classpath = existsSync(toolsJar) ? ['-classpath', toolsJar] : [];
    const result = spawnSync(javac, [
        '-source', '8', '-target', '8', '-encoding', 'UTF-8', ...classpath, '-d', output,
        join(root, 'java', 'SpringSource.java'),
    ], { stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exitCode = result.status ?? 1;
}

build().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
