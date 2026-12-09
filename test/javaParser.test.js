const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { before, after, test } = require('node:test');
const { scanJava, scanWorkspaceJava } = require('../src/java');
const { cleanJavadoc } = require('../src/javaParser');
const { selectRoutes, makeContract } = require('../src/contract');
const { setLanguage } = require('../src/i18n');

setLanguage('zh-cn');

const extensionRoot = path.resolve(__dirname, '..');
let tempDir;

before(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'spring-yapi-parser-'));
});

after(async () => {
    if (tempDir) await fs.rm(tempDir, { recursive: true, force: true });
});

test('cleanJavadoc 正确清洗单行与多行 Javadoc 并保留 @param 说明', () => {
    assert.equal(cleanJavadoc('/** 单行注释 */'), '单行注释');
    assert.equal(
        cleanJavadoc([
            '/**',
            ' * 查询订单详情',
            ' *',
            ' * @param id 订单编号',
            ' *   续行说明',
            ' */',
        ].join('\n')),
        '查询订单详情\n\n@param id 订单编号\n  续行说明',
    );
});

test('解析注解字面量、转义字符串、常量拼接、数组与非常量表达式', async () => {
    const controller = path.join(tempDir, 'AnnotationController.java');
    await fs.writeFile(controller, [
        'package demo;',
        'import org.springframework.web.bind.annotation.*;',
        '@RestController',
        '@RequestMapping("/api/" + "v1")',
        'public class AnnotationController {',
        '  /** 复杂注解测试',
        '   * @param q 搜索关键词',
        '   */',
        '  @RequestMapping(path = {"/items", "/list"}, method = {RequestMethod.GET, RequestMethod.POST})',
        '  public String search(',
        '      @RequestParam(name = "q", required = false, defaultValue = "a\\nb") String q,',
        '      @RequestHeader(value = "X-Limit", defaultValue = "10") Integer limit) {',
        '    return "";',
        '  }',
        '}',
    ].join('\n'));

    const scan = await scanJava({ extensionPath: extensionRoot, source: controller, files: [] });
    assert.equal(scan.methods.length, 1);
    const [method] = scan.methods;
    assert.equal(method.ownerAnnotations.RequestMapping.value, '/api/v1');
    assert.deepEqual(method.annotations.RequestMapping.path, ['/items', '/list']);
    assert.deepEqual(method.annotations.RequestMapping.method, [
        { expression: 'RequestMethod.GET' },
        { expression: 'RequestMethod.POST' },
    ]);
    assert.equal(method.parameters[0].annotations.RequestParam.required, false);
    assert.equal(method.parameters[0].annotations.RequestParam.defaultValue, 'a\nb');

    const routes = selectRoutes(scan, 10);
    assert.equal(routes.length, 4);
    assert.deepEqual(
        routes.map(item => `${item.httpMethod} ${item.path}`),
        ['GET /api/v1/items', 'POST /api/v1/items', 'GET /api/v1/list', 'POST /api/v1/list'],
    );
});

test('支持 Java record、通配符导入、忽略 static/transient 字段与多变量声明', async () => {
    const controller = path.join(tempDir, 'RecordController.java');
    const dto = path.join(tempDir, 'RecordDto.java');
    await Promise.all([
        fs.writeFile(controller, [
            'package demo.web;',
            'import demo.model.*;',
            'import static java.util.Collections.emptyList;',
            '@RestController',
            'public class RecordController {',
            '  @PostMapping("/record")',
            '  public UserRecord create(@RequestBody MultiFieldDto req) { return null; }',
            '}',
        ].join('\n')),
        fs.writeFile(dto, [
            'package demo.model;',
            'public record UserRecord(String userName, int age) {}',
            'class MultiFieldDto {',
            '  private static final String VERSION = "1";',
            '  private transient String secret;',
            '  /** 标签列表 */',
            '  String tags[], primaryTag;',
            '}',
        ].join('\n')),
    ]);

    const scan = await scanJava({ extensionPath: extensionRoot, source: controller, files: [dto] });
    const controllerType = scan.types.find(item => item.id === 'demo.web.RecordController');
    assert.deepEqual(controllerType.imports, ['demo.model.*']);

    const contract = makeContract(selectRoutes(scan, 7)[0], scan, {});
    assert.deepEqual(contract.requestWarnings, []);
    assert.deepEqual(contract.responseWarnings, []);
    const reqSchema = JSON.parse(contract.result.req_body_other);
    assert.deepEqual(Object.keys(reqSchema.properties), ['tags', 'primaryTag']);
    assert.equal(reqSchema.properties.tags.type, 'array');
    assert.equal(reqSchema.properties.tags.items.type, 'string');
    assert.equal(reqSchema.properties.tags.description, '标签列表');
    assert.equal(reqSchema.properties.primaryTag.type, 'string');

    const resSchema = JSON.parse(contract.result.res_body);
    assert.deepEqual(Object.keys(resSchema.properties), ['userName', 'age']);
    assert.equal(resSchema.properties.userName.type, 'string');
    assert.equal(resSchema.properties.age.type, 'integer');
});

test('选中单文件存在语法错误时抛出 java.parseFailed，工作区扫描则容错跳过', async () => {
    const broken = path.join(tempDir, 'SyntaxErrorController.java');
    await fs.writeFile(broken, [
        'package demo;',
        '@RestController',
        'public class SyntaxErrorController {',
        '  @GetMapping("/ok")',
        '  public String ok() { return "ok"; }',
        '  @GetMapping("/bad")',
        '  public String bad( { return ""; }',
        '}',
    ].join('\n'));

    await assert.rejects(
        scanJava({ extensionPath: extensionRoot, source: broken, files: [] }),
        /Java 解析失败：.*SyntaxErrorController\.java/,
    );

    const workspaceScan = await scanWorkspaceJava({ extensionPath: extensionRoot, files: [broken] });
    assert.equal(workspaceScan.methods.length, 1);
    assert.equal(workspaceScan.methods[0].name, 'ok');
});

test('有参 @ControllerAdvice 或 defaultWrapper=false 不会误判为全局响应包装', async () => {
    const scopedAdvice = path.join(tempDir, 'ScopedAdvice.java');
    const disabledAdvice = path.join(tempDir, 'DisabledAdvice.java');
    await Promise.all([
        fs.writeFile(scopedAdvice, [
            'package demo;',
            '@RestControllerAdvice("demo.special")',
            'class ScopedAdvice implements ResponseBodyAdvice<Object> {',
            '  private boolean defaultWrapper = true;',
            '  Object beforeBodyWrite(Object body) { return Wrapper.ok(body); }',
            '}',
        ].join('\n')),
        fs.writeFile(disabledAdvice, [
            'package demo;',
            '@ControllerAdvice',
            'class DisabledAdvice implements ResponseBodyAdvice<Object> {',
            '  private boolean defaultWrapper = false;',
            '  Object beforeBodyWrite(Object body) { return Wrapper.ok(body); }',
            '}',
        ].join('\n')),
    ]);

    const scan = await scanJava({ extensionPath: extensionRoot, source: scopedAdvice, files: [disabledAdvice] });
    assert.equal(scan.types.every(item => !item.responseWrapper), true);
});

test('注解参数与数组初始化器中的注释节点会被忽略，不污染或覆盖注解值', async () => {
    const controller = path.join(tempDir, 'CommentedAnnotationController.java');
    await fs.writeFile(controller, [
        'package /* pkg */ demo;',
        '@RestController',
        '@RequestMapping(/* base */ "/api" /* trailing */)',
        'public class CommentedAnnotationController {',
        '  @GetMapping({"/a", /* alternate */ "/b" // eol',
        '  })',
        '  public String list(@RequestParam(/* name */ "q") String q) { return ""; }',
        '}',
    ].join('\n'));

    const scan = await scanJava({ extensionPath: extensionRoot, source: controller, files: [] });
    assert.equal(scan.types[0].packageName, 'demo');
    const [method] = scan.methods;
    assert.equal(method.ownerAnnotations.RequestMapping.value, '/api');
    assert.deepEqual(method.annotations.GetMapping.value, ['/a', '/b']);
    assert.equal(method.parameters[0].annotations.RequestParam.value, 'q');

    const routes = selectRoutes(scan, 7);
    assert.deepEqual(routes.map(item => `${item.httpMethod} ${item.path}`), ['GET /api/a', 'GET /api/b']);
});

test('规范化含空白的数组类型语法（字段、参数、返回类型与泛型实参）', async () => {
    const controller = path.join(tempDir, 'SpacedArrayController.java');
    const dto = path.join(tempDir, 'SpacedArrayDto.java');
    await Promise.all([
        fs.writeFile(controller, [
            'package demo;',
            'import java.util.List;',
            '@RestController',
            'public class SpacedArrayController {',
            '  @PostMapping("/arrays")',
            '  public String[ ] echo(@RequestBody SpacedArrayDto body) { return null; }',
            '}',
        ].join('\n')),
        fs.writeFile(dto, [
            'package demo;',
            'import java.util.List;',
            'class SpacedArrayDto {',
            '  String[ ] tags;',
            '  Integer matrix [ ] [ ];',
            '  List<String[ ]> groups;',
            '}',
        ].join('\n')),
    ]);

    const scan = await scanJava({ extensionPath: extensionRoot, source: controller, files: [dto] });
    const contract = makeContract(selectRoutes(scan, 6)[0], scan, {});
    assert.deepEqual(contract.requestWarnings, []);
    assert.deepEqual(contract.responseWarnings, []);

    const reqSchema = JSON.parse(contract.result.req_body_other);
    assert.deepEqual(reqSchema.properties.tags, { type: 'array', items: { type: 'string' } });
    assert.deepEqual(reqSchema.properties.matrix, {
        type: 'array',
        items: { type: 'array', items: { type: 'integer' } },
    });
    assert.deepEqual(reqSchema.properties.groups, {
        type: 'array',
        items: { type: 'array', items: { type: 'string' } },
    });

    const resSchema = JSON.parse(contract.result.res_body);
    assert.deepEqual(resSchema, { type: 'array', items: { type: 'string' } });
});

