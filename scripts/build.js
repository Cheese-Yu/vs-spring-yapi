const { copyFileSync, mkdirSync } = require('node:fs');
const { join } = require('node:path');

/** 复制 web-tree-sitter 运行时与官方 tree-sitter-java WASM 到 out/parser，支持无 node_modules 打包。 */
function build() {
    const root = join(__dirname, '..');
    const output = join(root, 'out', 'parser');
    mkdirSync(output, { recursive: true });
    const assets = [
        [require.resolve('web-tree-sitter'), join(output, 'tree-sitter.cjs')],
        [require.resolve('web-tree-sitter/tree-sitter.wasm'), join(output, 'tree-sitter.wasm')],
        [join(root, 'vendor', 'tree-sitter-java.wasm'), join(output, 'tree-sitter-java.wasm')],
    ];
    for (const [from, to] of assets) {
        copyFileSync(from, to);
    }
}

try {
    build();
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
