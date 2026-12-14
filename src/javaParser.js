const { existsSync } = require('node:fs');
const { join } = require('node:path');
const { t } = require('./i18n');

const TYPE_DECLARATIONS = new Set([
    'class_declaration',
    'interface_declaration',
    'enum_declaration',
    'record_declaration',
]);

const RESPONSE_BODY_ADVICE_PATTERN = /^(?:[\w.]+\.)?ResponseBodyAdvice(?:<.*>)?$/;

/** 按扩展根目录缓存已初始化的 web-tree-sitter Parser 实例，避免重复加载 WASM。 */
const parserCache = new Map();

/** 懒加载并初始化 web-tree-sitter 与 tree-sitter-java.wasm。 */
async function getJavaParser(extensionPath) {
    const parserDir = join(extensionPath, 'out', 'parser');
    if (parserCache.has(parserDir)) return parserCache.get(parserDir);
    const pending = (async () => {
        const runtimePath = join(parserDir, 'tree-sitter.cjs');
        const coreWasmPath = join(parserDir, 'tree-sitter.wasm');
        const javaWasmPath = join(parserDir, 'tree-sitter-java.wasm');
        const { Parser, Language } = existsSync(runtimePath)
            ? require(runtimePath)
            : require('web-tree-sitter');
        await Parser.init(existsSync(coreWasmPath) ? { locateFile: () => coreWasmPath } : undefined);
        const language = await Language.load(javaWasmPath);
        const parser = new Parser();
        parser.setLanguage(language);
        return parser;
    })();
    pending.catch(() => {
        if (parserCache.get(parserDir) === pending) parserCache.delete(parserDir);
    });
    parserCache.set(parserDir, pending);
    return pending;
}

/** 查找语法树中的首个错误或缺失节点，用于单文件模式报告精准行号。 */
function findFirstSyntaxError(root) {
    const stack = [root];
    while (stack.length) {
        const node = stack.pop();
        if (node.isError || node.type === 'ERROR' || node.isMissing) return node;
        for (let i = node.childCount - 1; i >= 0; i--) {
            const child = node.child(i);
            if (child && child.hasError) stack.push(child);
        }
    }
    return null;
}

/** 提取并清洗紧邻声明节点之前的 Javadoc 注释（与 javac Trees.getDocComment 行为对齐）。 */
function extractJavadoc(node) {
    let cursor = node.previousSibling;
    while (cursor && (cursor.type === 'line_comment' || cursor.type === 'block_comment')) {
        if (cursor.type === 'block_comment') {
            const raw = cursor.text;
            if (raw.startsWith('/**') && raw.length > 4) {
                return cleanJavadoc(raw);
            }
        }
        cursor = cursor.previousSibling;
    }
    return null;
}

/** 去除 Javadoc 首尾标记及每行前导星号，保留段落与 @param 多行结构。 */
function cleanJavadoc(raw) {
    const body = raw.slice(3, -2);
    const lines = body.split(/\r?\n/).map(line => line.replace(/^\s*\*+[ \t]?/, ''));
    while (lines.length && !lines[0].trim()) lines.shift();
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    return lines.join('\n').trim();
}

/** 返回声明节点的 modifiers 子节点（可能不存在）。 */
function getModifiers(node) {
    for (let i = 0; i < node.namedChildCount; i++) {
        const child = node.namedChild(i);
        if (child.type === 'modifiers') return child;
    }
    return null;
}

/** 判断 modifiers 中是否包含指定关键字修饰符（如 static、transient）。 */
function hasModifier(modifiers, keyword) {
    if (!modifiers) return false;
    for (let i = 0; i < modifiers.childCount; i++) {
        if (modifiers.child(i).type === keyword) return true;
    }
    return false;
}

/** 解码 Java 普通字符串字面量转义序列。 */
function decodeJavaString(raw) {
    if (raw.startsWith('"""') && raw.endsWith('"""')) {
        return decodeTextBlock(raw.slice(3, -3));
    }
    const inner = raw.slice(1, -1);
    return decodeEscapes(inner);
}

/** 解码 Java 15+ 文本块并去除公共前导缩进。 */
function decodeTextBlock(content) {
    const withoutFirstLine = content.replace(/^[ \t]*\r?\n/, '');
    const lines = withoutFirstLine.split(/\r?\n/);
    let indent = Infinity;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const isLast = i === lines.length - 1;
        if (line.trim() || isLast) {
            const leading = line.match(/^[ \t]*/)[0].length;
            if (leading < indent) indent = leading;
        }
    }
    const stripped = Number.isFinite(indent)
        ? lines.map(line => line.slice(indent)).join('\n')
        : withoutFirstLine;
    return decodeEscapes(stripped);
}

/** 解码 Java 字符与字符串中的转义字符。 */
function decodeEscapes(text) {
    return text.replace(/\\(?:u+([0-9a-fA-F]{4})|([0-3]?[0-7]{1,2})|([btnfr"'\\s]))/g,
        (match, unicode, octal, simple) => {
            if (unicode) return String.fromCharCode(parseInt(unicode, 16));
            if (octal) return String.fromCharCode(parseInt(octal, 8));
            switch (simple) {
                case 'b': return '\b';
                case 't': return '\t';
                case 'n': return '\n';
                case 'f': return '\f';
                case 'r': return '\r';
                case '"': return '"';
                case "'": return "'";
                case '\\': return '\\';
                case 's': return ' ';
                default: return match;
            }
        });
}

/** 解析 Java 整数或浮点字面量，解析失败时返回 undefined。 */
function parseJavaNumber(node) {
    const cleaned = node.text.replace(/_/g, '');
    switch (node.type) {
        case 'decimal_integer_literal':
            return Number.parseInt(cleaned.replace(/[lL]$/, ''), 10);
        case 'hex_integer_literal':
            return Number.parseInt(cleaned.replace(/[lL]$/, ''), 16);
        case 'octal_integer_literal':
            return Number.parseInt(cleaned.replace(/[lL]$/, ''), 8);
        case 'binary_integer_literal':
            return Number.parseInt(cleaned.replace(/^0[bB]/, '').replace(/[lL]$/, ''), 2);
        case 'decimal_floating_point_literal':
            return Number.parseFloat(cleaned.replace(/[fFdD]$/, ''));
        default:
            return undefined;
    }
}

/** 读取注解里的字面量、数组、字符串拼接和非常量表达式。 */
function annotationValue(node) {
    if (!node) return null;
    switch (node.type) {
        case 'string_literal':
            return decodeJavaString(node.text);
        case 'character_literal':
            return decodeEscapes(node.text.slice(1, -1));
        case 'true':
            return true;
        case 'false':
            return false;
        case 'null_literal':
            return null;
        case 'decimal_integer_literal':
        case 'hex_integer_literal':
        case 'octal_integer_literal':
        case 'binary_integer_literal':
        case 'decimal_floating_point_literal': {
            const value = parseJavaNumber(node);
            return Number.isNaN(value) ? { expression: node.text } : value;
        }
        case 'unary_expression': {
            const operator = node.childForFieldName('operator')?.text;
            const operand = node.childForFieldName('operand');
            if ((operator === '-' || operator === '+') && operand) {
                const value = parseJavaNumber(operand);
                if (typeof value === 'number' && !Number.isNaN(value)) {
                    return operator === '-' ? -value : value;
                }
            }
            return { expression: node.text };
        }
        case 'parenthesized_expression': {
            const inner = nonCommentNamedChildren(node);
            return inner.length === 1 ? annotationValue(inner[0]) : { expression: node.text };
        }
        case 'element_value_array_initializer': {
            const values = [];
            for (const child of nonCommentNamedChildren(node)) {
                values.push(annotationValue(child));
            }
            return values;
        }
        case 'binary_expression': {
            const operator = node.childForFieldName('operator')?.text;
            if (operator === '+') {
                const lhs = annotationValue(node.childForFieldName('left'));
                const rhs = annotationValue(node.childForFieldName('right'));
                if (typeof lhs === 'string' && typeof rhs === 'string') return lhs + rhs;
            }
            return { expression: node.text };
        }
        default:
            return { expression: node.text };
    }
}

/** 判断节点是否为 tree-sitter extra 注释节点。 */
function isComment(node) {
    return node.type === 'line_comment' || node.type === 'block_comment';
}

/** 返回过滤掉注释节点后的所有命名子节点。 */
function nonCommentNamedChildren(node) {
    return node ? node.namedChildren.filter(child => !isComment(child)) : [];
}

/** 规范化类型文本中的数组维度与空白（如 String[ ] -> String[]），对齐 javac toString 输出。 */
function normalizeTypeText(text) {
    return (text || '')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/[^\r\n]*/g, '')
        .replace(/\s*\[\s*\]/g, '[]')
        .trim();
}

/** 将 modifiers 上的所有注解按短名收集为键值对象。 */
function extractAnnotations(modifiers) {
    const result = {};
    if (!modifiers) return result;
    for (let i = 0; i < modifiers.namedChildCount; i++) {
        const child = modifiers.namedChild(i);
        if (child.type !== 'marker_annotation' && child.type !== 'annotation') continue;
        const nameNode = child.childForFieldName('name');
        if (!nameNode) continue;
        const rawName = nameNode.text;
        const shortName = rawName.slice(rawName.lastIndexOf('.') + 1);
        const args = {};
        const argList = child.childForFieldName('arguments');
        if (argList) {
            for (const entry of nonCommentNamedChildren(argList)) {
                if (entry.type === 'element_value_pair') {
                    const key = entry.childForFieldName('key')?.text;
                    const value = entry.childForFieldName('value');
                    if (key) args[key] = annotationValue(value);
                } else {
                    args.value = annotationValue(entry);
                }
            }
        }
        result[shortName] = args;
    }
    return result;
}

/** 构造参数或 DTO 字段的统一结构。 */
function buildVariable(name, type, doc, modifiers) {
    return {
        name,
        type: normalizeTypeText(type),
        doc,
        annotations: extractAnnotations(modifiers),
    };
}

/** 识别默认启用的全局 ResponseBodyAdvice 以及直接包装响应体的工厂调用。 */
function defaultResponseWrapper(declaration, annotations) {
    const advice = Object.hasOwn(annotations, 'RestControllerAdvice')
        ? annotations.RestControllerAdvice
        : annotations.ControllerAdvice;
    if (!advice || typeof advice !== 'object' || Object.keys(advice).length > 0) return null;

    const interfaces = declaration.childForFieldName('interfaces');
    const typeList = interfaces?.namedChildren.find(child => child.type === 'type_list');
    const implementsAdvice = Boolean(nonCommentNamedChildren(typeList).some(item =>
        RESPONSE_BODY_ADVICE_PATTERN.test(normalizeTypeText(item.text).replace(/\s+/g, ''))));
    if (!implementsAdvice) return null;

    const body = declaration.childForFieldName('body');
    if (!body) return null;

    let enabled = false;
    let writer = null;
    for (let i = 0; i < body.namedChildCount; i++) {
        const member = body.namedChild(i);
        if (member.type === 'field_declaration') {
            for (let j = 0; j < member.namedChildCount; j++) {
                const decl = member.namedChild(j);
                if (decl.type !== 'variable_declarator') continue;
                if (decl.childForFieldName('name')?.text === 'defaultWrapper') {
                    enabled = decl.childForFieldName('value')?.type === 'true';
                }
            }
        } else if (member.type === 'method_declaration') {
            if (member.childForFieldName('name')?.text === 'beforeBodyWrite') {
                writer = member;
            }
        }
    }
    if (!enabled || !writer) return null;

    const writerBody = writer.childForFieldName('body');
    const writerParams = writer.childForFieldName('parameters');
    const firstParam = writerParams?.namedChildren.find(
        child => child.type === 'formal_parameter' || child.type === 'spread_parameter',
    );
    const bodyParamName = firstParam?.childForFieldName('name')?.text
        || firstParam?.namedChildren.find(child => child.type === 'variable_declarator')?.childForFieldName('name')?.text;
    if (!writerBody || !bodyParamName) return null;

    for (let i = 0; i < writerBody.namedChildCount; i++) {
        const statement = writerBody.namedChild(i);
        if (statement.type !== 'return_statement') continue;
        const returned = nonCommentNamedChildren(statement)[0];
        if (!returned || returned.type !== 'method_invocation') return null;
        const object = returned.childForFieldName('object');
        const methodName = returned.childForFieldName('name');
        const argNodes = nonCommentNamedChildren(returned.childForFieldName('arguments'));
        if (!object || argNodes.length === 0) return null;
        if (methodName?.text === 'ok' && argNodes[0].text === bodyParamName) {
            return object.text;
        }
    }
    return null;
}

/** 读取方法声明的源码范围、返回类型、注释、所属文件及参数。 */
function readMethod(node, owner, ownerAnnotations, ownerDoc, ownerStart, ownerKind, sourceFile, methods) {
    if (node.hasError) return;
    const returnTypeNode = node.childForFieldName('type');
    const nameNode = node.childForFieldName('name');
    if (!returnTypeNode || !nameNode) return;
    const start = node.startPosition.row + 1;
    const end = node.endPosition.row + 1;
    if (end < start) return;

    const parameters = [];
    const paramList = node.childForFieldName('parameters');
    if (paramList) {
        for (let i = 0; i < paramList.namedChildCount; i++) {
            const param = paramList.namedChild(i);
            if (param.type === 'formal_parameter') {
                const paramType = param.childForFieldName('type');
                const paramName = param.childForFieldName('name');
                if (!paramType || !paramName) continue;
                const dims = param.childForFieldName('dimensions')?.text || '';
                parameters.push(buildVariable(
                    paramName.text,
                    paramType.text + dims,
                    null,
                    getModifiers(param),
                ));
            } else if (param.type === 'spread_parameter') {
                const declarator = param.namedChildren.find(child => child.type === 'variable_declarator');
                const paramName = declarator?.childForFieldName('name');
                const paramType = nonCommentNamedChildren(param).find(
                    child => child.type !== 'modifiers' && child.type !== 'variable_declarator',
                );
                if (!paramType || !paramName) continue;
                parameters.push(buildVariable(
                    paramName.text,
                    paramType.text + '[]',
                    null,
                    getModifiers(param),
                ));
            }
        }
    }

    methods.push({
        owner,
        ownerDoc,
        ownerStart,
        ownerKind,
        sourceFile,
        name: nameNode.text,
        doc: extractJavadoc(node),
        start,
        end,
        returnType: normalizeTypeText(returnTypeNode.text),
        parameters,
        annotations: extractAnnotations(getModifiers(node)),
        ownerAnnotations,
    });
}

/** 读取类、接口、枚举和记录的类型结构，选中文件或全量扫描模式下记录可发现的 Controller / FeignClient 方法。 */
function readTypeDeclaration(declaration, context) {
    const {
        packageName,
        imports,
        enclosing,
        selected,
        scanAll,
        includeFeignClients = true,
        sourceFile,
        types,
        methods,
    } = context;
    const nameNode = declaration.childForFieldName('name');
    if (!nameNode) return;
    const simpleName = nameNode.text;
    const name = enclosing + simpleName;
    const id = packageName ? packageName + '.' + name : name;
    const annotations = extractAnnotations(getModifiers(declaration));
    const fields = [];
    const enumValues = [];
    const parameters = [];

    if (!scanAll) {
        const typeParams = declaration.childForFieldName('type_parameters');
        if (typeParams) {
            for (let i = 0; i < typeParams.namedChildCount; i++) {
                const param = typeParams.namedChild(i);
                if (param.type !== 'type_parameter') continue;
                const idNode = param.namedChildren.find(child => child.type === 'type_identifier');
                if (idNode) parameters.push(idNode.text);
            }
        }
        // 支持 Java 16+ record 组件字段。
        if (declaration.type === 'record_declaration') {
            const recordParams = declaration.childForFieldName('parameters');
            if (recordParams) {
                for (let i = 0; i < recordParams.namedChildCount; i++) {
                    const param = recordParams.namedChild(i);
                    if (param.type !== 'formal_parameter') continue;
                    const paramType = param.childForFieldName('type');
                    const paramName = param.childForFieldName('name');
                    if (paramType && paramName) {
                        const dims = param.childForFieldName('dimensions')?.text || '';
                        fields.push(buildVariable(paramName.text, paramType.text + dims, null, getModifiers(param)));
                    }
                }
            }
        }
    }

    const isController = Object.hasOwn(annotations, 'RestController') || Object.hasOwn(annotations, 'Controller');
    const isFeignClient = includeFeignClients && Object.hasOwn(annotations, 'FeignClient');
    const endpointOwner = isController || isFeignClient;
    const ownerKind = isController ? 'controller' : (isFeignClient ? 'feign' : undefined);
    const ownerDoc = endpointOwner && selected ? extractJavadoc(declaration) : null;
    const ownerStart = endpointOwner && selected ? declaration.startPosition.row + 1 : 1;

    const body = declaration.childForFieldName('body');
    const memberContainers = [];
    if (body) {
        if (declaration.type === 'enum_declaration') {
            for (let i = 0; i < body.namedChildCount; i++) {
                const child = body.namedChild(i);
                if (child.type === 'enum_constant') {
                    const constName = child.childForFieldName('name')?.text;
                    if (!scanAll && constName) enumValues.push(constName);
                } else if (child.type === 'enum_body_declarations') {
                    memberContainers.push(child);
                }
            }
        } else {
            memberContainers.push(body);
        }
    }

    for (const container of memberContainers) {
        for (let i = 0; i < container.namedChildCount; i++) {
            const member = container.namedChild(i);
            if (TYPE_DECLARATIONS.has(member.type)) {
                readTypeDeclaration(member, { ...context, enclosing: name + '.' });
            } else if (!scanAll && member.type === 'field_declaration') {
                const modifiers = getModifiers(member);
                if (hasModifier(modifiers, 'static') || hasModifier(modifiers, 'transient')) continue;
                const fieldTypeNode = member.childForFieldName('type');
                if (!fieldTypeNode) continue;
                const doc = extractJavadoc(member);
                for (let j = 0; j < member.namedChildCount; j++) {
                    const decl = member.namedChild(j);
                    if (decl.type !== 'variable_declarator') continue;
                    const fieldNameNode = decl.childForFieldName('name');
                    if (!fieldNameNode) continue;
                    const dims = decl.childForFieldName('dimensions')?.text || '';
                    fields.push(buildVariable(fieldNameNode.text, fieldTypeNode.text + dims, doc, modifiers));
                }
            } else if (selected && endpointOwner && member.type === 'method_declaration') {
                readMethod(member, id, annotations, ownerDoc, ownerStart, ownerKind, sourceFile, methods);
            }
        }
    }

    if (scanAll) return;

    const superclass = declaration.childForFieldName('superclass');
    const parent = normalizeTypeText(nonCommentNamedChildren(superclass)[0]?.text || '');
    const type = {
        id,
        name: simpleName,
        packageName,
        imports,
        parameters,
        fields,
        annotations,
        parent,
        enumValues,
        isEnum: declaration.type === 'enum_declaration',
    };
    const wrapper = defaultResponseWrapper(declaration, annotations);
    if (wrapper) {
        type.responseWrapper = wrapper;
        type.sourceFile = sourceFile;
    }
    types.push(type);
}

/** 解析单个 Java 源文件并将结果写入 types 与 methods 集合。 */
function parseJavaUnit(parser, content, { sourceFile, selected, scanAll, includeFeignClients = true, types, methods }) {
    const tree = parser.parse(content);
    try {
        const root = tree.rootNode;
        if (!scanAll && selected && root.hasError) {
            const errorNode = findFirstSyntaxError(root);
            const line = errorNode ? errorNode.startPosition.row + 1 : 1;
            const detail = `${sourceFile}:${line}: syntax error`;
            throw new Error(t('java.parseFailed', { detail }));
        }
        let packageName = '';
        const imports = [];
        for (let i = 0; i < root.namedChildCount; i++) {
            const child = root.namedChild(i);
            if (child.type === 'package_declaration') {
                packageName = nonCommentNamedChildren(child)[0]?.text || '';
            } else if (!scanAll && child.type === 'import_declaration') {
                let isStatic = false;
                let hasAsterisk = false;
                for (let j = 0; j < child.childCount; j++) {
                    const part = child.child(j);
                    if (part.type === 'static') isStatic = true;
                    if (part.type === 'asterisk') hasAsterisk = true;
                }
                if (isStatic) continue;
                const target = child.namedChildren.find(
                    part => part.type === 'scoped_identifier' || part.type === 'identifier',
                );
                if (target) imports.push(hasAsterisk ? target.text + '.*' : target.text);
            } else if (TYPE_DECLARATIONS.has(child.type)) {
                readTypeDeclaration(child, {
                    packageName,
                    imports,
                    enclosing: '',
                    selected,
                    scanAll,
                    includeFeignClients,
                    sourceFile,
                    types,
                    methods,
                });
            }
        }
    } finally {
        tree.delete();
    }
}

module.exports = {
    getJavaParser,
    parseJavaUnit,
    cleanJavadoc,
};
