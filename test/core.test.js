const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { before, after, test } = require('node:test');
const { scanJava } = require('../src/java');
const { selectRoutes, makeContract } = require('../src/contract');
const { createClient, planSave, editable, fingerprint } = require('../src/yapi');
const { setLanguage } = require('../src/i18n');

setLanguage('zh-cn');

let directory;
let scan;
const root = path.resolve(__dirname, '..');
const sourceLines = [
    'package web;',
    'import shared.Query;',
    'import shared.Envelope;',
    '@RestController',
    '@RequestMapping("/{client-type}/orders")',
    'class OrderController {',
    '  /** 查询订单',
    '   * @param pageNo 页码',
    '   */',
    '  @GetMapping(path = {"/{order_no}", "/alternate/{order_no}"})',
    '  public Query find(@PathVariable("order_no") String orderNo,',
    '      @RequestParam(name = "page_no", defaultValue = "1") Integer pageNo) { return null; }',
    '  /** 创建订单 */',
    '  @PostMapping("/create")',
    '  public Query create(@RequestBody Query query) { return null; }',
    '  @NoResponseWrapper',
    '  @GetMapping("/missing")',
    '  public ExternalType missing() { return null; }',
    '}',
];
const options = { responseWrapper: 'shared.Envelope', fieldNaming: 'snake_case' };

/** 在临时目录中构造多模块风格的 Java 源文件。 */
before(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'spring-yapi-test-'));
    const source = path.join(directory, 'OrderController.java');
    const dto = path.join(directory, 'Query.java');
    const envelope = path.join(directory, 'Envelope.java');
    const advice = path.join(directory, 'ResponseAdvice.java');
    await Promise.all([
        fs.writeFile(source, sourceLines.join('\n')),
        fs.writeFile(dto, [
            'package shared;',
            'import java.util.List;',
            'class RequestBase { String requestId; }',
            'class Query extends RequestBase {',
            '  @JsonProperty("vin_number") @NotBlank String vin;',
            '  @JsonIgnore String secret;',
            '  List<Item> lineItems;',
            '  Status jobStatus;',
            '  enum Status { CREATED, CLOSED }',
            '  static class Item { Integer itemCount; }',
            '}',
        ].join('\n')),
        fs.writeFile(envelope, 'package shared; class Envelope<T> { String resultCode; T data; }'),
        fs.writeFile(advice, [
            'package web;',
            'import shared.Envelope;',
            '@ControllerAdvice',
            'class ResponseAdvice implements ResponseBodyAdvice<Object> {',
            '  private boolean defaultWrapper = true;',
            '  Object beforeBodyWrite(Object body) { return Envelope.ok(body); }',
            '}',
        ].join('\n')),
    ]);
    scan = await scanJava({ extensionPath: root, source, files: [dto, envelope, advice] });
});

/** 删除当前测试创建的临时目录。 */
after(async () => {
    if (directory) await fs.rm(directory, { recursive: true, force: true });
});

test('拼接路由、提取 Javadoc，并遵守 Spring 参数名和默认值', () => {
    const [route, alternate] = selectRoutes(scan, 11);
    assert.equal(route.path, '/{client-type}/orders/{order_no}');
    assert.equal(alternate.path, '/{client-type}/orders/alternate/{order_no}');
    const { result } = makeContract(route, scan, options);
    assert.equal(result.title, '查询订单');
    assert.deepEqual(result.req_params.map(item => item.name), ['client-type', 'order_no']);
    assert.deepEqual(result.req_query[0], { name: 'page_no', required: '0', desc: '页码', example: '1' });
});

test('解析跨模块请求体、泛型响应包装、继承、枚举和 Jackson 字段', () => {
    const contract = makeContract(selectRoutes(scan, 15)[0], scan, options);
    assert.deepEqual(contract.requestWarnings, []);
    assert.deepEqual(contract.responseWarnings, []);
    const request = JSON.parse(contract.result.req_body_other);
    assert.deepEqual(Object.keys(request.properties), ['request_id', 'vin_number', 'line_items', 'job_status']);
    assert.deepEqual(request.required, ['vin_number']);
    assert.deepEqual(request.properties.job_status.enum, ['CREATED', 'CLOSED']);
    assert.equal(request.properties.line_items.items.properties.item_count.type, 'integer');
    const response = JSON.parse(contract.result.res_body);
    assert.deepEqual(Object.keys(response.properties), ['result_code', 'data']);
    assert.deepEqual(response.properties.data, request);
});

test('保留手写 Mock，未解析的 Schema 在更新时沿用线上版本', () => {
    const contract = makeContract(selectRoutes(scan, 15)[0], scan, options);
    const remote = {
        _id: 9, project_id: 4, catid: 3, title: '原接口', method: 'POST', path: contract.result.path,
        req_headers: [{ name: 'X-Tenant', required: '1', value: 'demo' }],
        req_body_is_json_schema: true,
        req_body_other: JSON.stringify({ properties: { vin_number: { mock: { mock: '@word' } } } }),
        res_body: null,
    };
    const update = planSave({ existing: remote, contract, projectId: 4 });
    assert.equal(update.payload.id, 9);
    assert.equal(update.payload.catid, 3);
    assert.equal(update.payload.req_headers[0].name, 'X-Tenant');
    assert.deepEqual(JSON.parse(update.payload.req_body_other).properties.vin_number.mock, { mock: '@word' });
    const incomplete = makeContract(selectRoutes(scan, 18)[0], scan, options);
    assert.equal(incomplete.responseWarnings[0], '找不到类型：ExternalType');
    assert.equal(planSave({ existing: remote, contract: incomplete, projectId: 4 }).after.res_body, null);
    assert.throws(() => planSave({ contract: incomplete, projectId: 4, categoryId: 3 }), /未解析/);
    assert.equal(fingerprint(prepareOrder(remote)), fingerprint(editable(remote)));
});

/** 模拟接口返回的字段顺序变化，验证差异比较的稳定性。 */
function prepareOrder(value) {
    return Object.fromEntries(Object.entries(editable(value)).reverse());
}

test('YApi 接口跨页查重，预览阶段只读，保存仅发送到配置的目标', async () => {
    const requests = [];
    const entry = { _id: 9, project_id: 4, catid: 2, method: 'GET', path: '/target' };
    const api = createClient({
        baseUrl: 'https://yapi.example.test/server/', projectId: '4', token: 'test-secret',
        /** 模拟标准 YApi 返回，并记录传输的字段。 */
        async fetcher(url, options) {
            requests.push({ url, options });
            if (url.pathname.endsWith('/list')) {
                const list = url.searchParams.get('page') === '1'
                    ? Array.from({ length: 100 }, (_, i) => ({ method: 'GET', path: '/' + i })) : [entry];
                return Response.json({ errcode: 0, data: { total: 2, count: 101, list } });
            }
            if (url.pathname.endsWith('/get')) return Response.json({ errcode: 0, data: entry });
            return Response.json({ errcode: 0, data: { ok: 1 } });
        },
    });
    assert.deepEqual(await api.find('GET', '/target'), entry);
    assert.equal(requests.length, 3);
    assert.ok(requests.every(item => !item.options.method));
    await api.save({ id: 9, project_id: 4, method: 'GET', path: '/target' });
    const { url, options: transport } = requests.at(-1);
    assert.equal(url.pathname, '/server/api/interface/save');
    assert.equal(url.searchParams.has('token'), false);
    assert.equal(JSON.parse(transport.body).token, 'test-secret');
    assert.equal(transport.redirect, 'error');
});

test('YApi 失败和跨项目匹配会中止', async () => {
    const settings = { baseUrl: 'https://yapi.example.test', projectId: '1', token: 'test-secret' };
    const denied = createClient({
        ...settings,
        fetcher: async () => Response.json({ errcode: 406, errmsg: 'denied test-secret' }),
    });
    await assert.rejects(denied.categories(), { message: 'YApi：denied [已隐藏]' });
    const crossProject = createClient({
        ...settings,
        fetcher: async url => Response.json({
            errcode: 0,
            data: url.pathname.endsWith('/list')
                ? { list: [{ method: 'GET', path: '/point', _id: 99 }], total: 1 }
                : { project_id: 7, _id: 99 },
        }),
    });
    await assert.rejects(crossProject.find('GET', '/point'), /当前项目/);
});

test('从同一仓库的默认响应切面推导泛型包装，支持显式跳过', () => {
    const route = selectRoutes(scan, 15)[0];
    const automatic = makeContract(route, scan, { projectRoot: directory, fieldNaming: 'snake_case' });
    assert.deepEqual(automatic.responseWarnings, []);
    const schema = JSON.parse(automatic.result.res_body);
    assert.deepEqual(Object.keys(schema.properties), ['result_code', 'data']);
    assert.ok(schema.properties.data.properties.vin_number);
    const unwrapped = makeContract({ ...route, annotations: { ...route.annotations, NoResponseWrapper: {} } },
        scan, { projectRoot: directory });
    assert.ok(JSON.parse(unwrapped.result.res_body).properties.vin_number);
    const external = makeContract(route, scan, { projectRoot: path.join(directory, 'other') });
    assert.equal(Object.hasOwn(JSON.parse(external.result.res_body).properties, 'data'), false);
});

test('独立忽略请求体、查询和响应体字段，并同步移除 required 标记', () => {
    const contract = makeContract(selectRoutes(scan, 15)[0], scan, {
        ...options,
        ignoreRequestFields: ['request_id', 'vin_number'],
        ignoreResponseFields: ['itemCount', 'result_code'],
    });
    const request = JSON.parse(contract.result.req_body_other);
    assert.deepEqual(Object.keys(request.properties), ['line_items', 'job_status']);
    assert.equal(Object.hasOwn(request, 'required'), false);
    const response = JSON.parse(contract.result.res_body);
    assert.deepEqual(Object.keys(response.properties), ['data']);
    assert.ok(response.properties.data.properties.vin_number);
    assert.deepEqual(response.properties.data.properties.line_items.items.properties, {});
    const query = makeContract(selectRoutes(scan, 11)[0], scan, { ignoreRequestFields: ['page_no', 'order_no'] });
    assert.deepEqual(query.result.req_query, []);
    assert.equal(query.result.req_params[1].name, 'order_no');
});

test('已有 Schema 保持顺序和兼容类型拼写，保留真实增删和类型变化', () => {
    const old = {
        type: 'object', required: ['count', 'removed'], title: '历史文档', properties: {
            rows: { type: 'array', description: '历史说明', items: { type: 'object', properties: {
                value: { type: 'String', mock: { mock: '@word' } },
                date: { type: 'Date', mock: { mock: '@timestamp' } },
            } } },
            count: { type: 'Long', description: '手写总数说明', mock: { mock: '@integer' } },
            removed: { type: 'String' },
        },
    };
    const regenerated = {
        type: 'object', properties: {
            added: { type: 'string' },
            count: { type: 'integer' },
            rows: { type: 'array', items: { type: 'object', properties: {
                date: { type: 'string' }, value: { type: 'integer' },
            } }, description: '源码说明' },
        }, required: ['added', 'count'],
    };
    const contract = { result: {
        title: '列表', method: 'GET', path: '/list', req_params: [], req_query: [], req_headers: [],
        res_body: JSON.stringify(regenerated), res_body_type: 'json', res_body_is_json_schema: true,
    }, requestWarnings: [], responseWarnings: [] };
    const plan = planSave({ existing: {
        _id: 9, catid: 2, res_body: JSON.stringify(old), res_body_type: 'json', res_body_is_json_schema: true,
    }, contract, projectId: 1 });
    const next = JSON.parse(plan.after.res_body);
    assert.deepEqual(Object.keys(next), ['type', 'required', 'title', 'properties']);
    assert.deepEqual(next.required, ['count', 'added']);
    assert.deepEqual(Object.keys(next.properties), ['rows', 'count', 'added']);
    assert.deepEqual(Object.keys(next.properties.rows.items.properties), ['value', 'date']);
    assert.deepEqual(next.properties.count, old.properties.count);
    assert.deepEqual(next.properties.rows.items.properties.date, old.properties.rows.items.properties.date);
    assert.deepEqual(next.properties.rows.items.properties.value, { type: 'Integer' });
    assert.equal(next.properties.rows.description, '源码说明');
    assert.equal(next.properties.count.description, '手写总数说明');
    assert.equal(next.properties.added.type, 'String');
    const fresh = planSave({ contract, categoryId: 2, projectId: 1 });
    assert.equal(JSON.parse(fresh.after.res_body).properties.added.type, 'string');
});
