const assert = require('node:assert/strict');
const { test } = require('node:test');
const { cleanJavadoc } = require('../src/javaParser');
const { makeContract } = require('../src/contract');
const { planSave, previewFields, fingerprint } = require('../src/yapi');

test('提取 DTO 字段的多行 Javadoc 枚举说明，同时保持接口标题仅取首行', () => {
    const orderTypeDoc = cleanJavadoc([
        '/**',
        ' * 订单类型',
        ' * 1-普通订单',
        ' * 2-拼团订单',
        ' * 3-秒杀订单',
        ' */',
    ].join('\n'));
    const faultCodeDoc = cleanJavadoc([
        '/**',
        ' * 故障码<br/>',
        ' *',
        ' * 1001: 电池过温<br/>1002: 电机异常',
        ' * 0 < level < 10',
        ' * @see FaultCodeEnum',
        ' */',
    ].join('\n'));
    const methodDoc = cleanJavadoc([
        '/**',
        ' * 查询工单详情',
        ' * 详细补充说明不应进入接口标题',
        ' * @param id 工单编号',
        ' */',
    ].join('\n'));

    const scan = {
        types: [
            {
                id: 'demo.OrderRequest',
                name: 'OrderRequest',
                packageName: 'demo',
                imports: [],
                parameters: [],
                annotations: {},
                parent: '',
                enumValues: [],
                isEnum: false,
                fields: [
                    { name: 'orderType', type: 'Integer', doc: orderTypeDoc, annotations: {} },
                    { name: 'faultCode', type: 'String', doc: faultCodeDoc, annotations: {} },
                    { name: 'remark', type: 'String', doc: null, annotations: {} },
                ],
            },
        ],
        methods: [],
    };
    const route = {
        owner: 'demo.OrderController',
        name: 'detail',
        doc: methodDoc,
        httpMethod: 'POST',
        path: '/orders/{id}',
        returnType: 'OrderRequest',
        parameters: [
            { name: 'id', type: 'String', doc: null, annotations: { PathVariable: {} } },
            { name: 'body', type: 'OrderRequest', doc: null, annotations: { RequestBody: {} } },
        ],
        annotations: { PostMapping: { value: '/orders/{id}' } },
        ownerAnnotations: {},
    };

    const contract = makeContract(route, scan, {});
    assert.equal(contract.result.title, '查询工单详情');
    assert.equal(contract.result.req_params[0].desc, '工单编号');

    const reqSchema = JSON.parse(contract.result.req_body_other);
    assert.equal(reqSchema.properties.orderType.description, '订单类型\n1-普通订单\n2-拼团订单\n3-秒杀订单');
    assert.equal(reqSchema.properties.faultCode.description, '故障码\n\n1001: 电池过温\n1002: 电机异常\n0 < level < 10');
    assert.equal(Object.hasOwn(reqSchema.properties.remark, 'description'), false);

    const resSchema = JSON.parse(contract.result.res_body);
    assert.equal(resSchema.properties.orderType.description, '订单类型\n1-普通订单\n2-拼团订单\n3-秒杀订单');
    assert.equal(resSchema.properties.faultCode.description, '故障码\n\n1001: 电池过温\n1002: 电机异常\n0 < level < 10');
});

test('字段注释更新时覆盖 YApi 旧说明并产生 diff，无注释字段仍保留 YApi 手写说明与 Mock', () => {
    const existingSchema = {
        type: 'object',
        properties: {
            orderType: {
                type: 'Integer',
                description: '订单类型\n1-普通订单',
                mock: { mock: '@integer(1, 3)' },
            },
            faultCode: {
                type: 'String',
                description: '旧故障码说明',
            },
            remark: {
                type: 'String',
                description: 'YApi 手写备注说明',
                mock: { mock: '@sentence' },
            },
        },
    };
    const nextSchema = {
        type: 'object',
        properties: {
            orderType: {
                type: 'integer',
                description: '订单类型\n1-普通订单\n2-拼团订单',
            },
            faultCode: {
                type: 'string',
                description: '新故障码说明\n1001: 电池过温',
            },
            remark: {
                type: 'string',
            },
        },
    };

    const existing = {
        _id: 42,
        project_id: 1,
        catid: 7,
        title: '查询工单',
        method: 'POST',
        path: '/orders/query',
        req_params: [],
        req_query: [],
        req_headers: [],
        req_body_type: 'json',
        req_body_is_json_schema: true,
        req_body_other: JSON.stringify(existingSchema),
        res_body_type: 'json',
        res_body_is_json_schema: true,
        res_body: JSON.stringify(existingSchema),
    };
    const contract = {
        result: {
            title: '查询工单',
            method: 'POST',
            path: '/orders/query',
            req_params: [],
            req_query: [],
            req_headers: [],
            req_body_type: 'json',
            req_body_is_json_schema: true,
            req_body_other: JSON.stringify(nextSchema),
            res_body_type: 'json',
            res_body_is_json_schema: true,
            res_body: JSON.stringify(nextSchema),
        },
        requestWarnings: [],
        responseWarnings: [],
    };

    const plan = planSave({ existing, contract, projectId: 1 });
    assert.notEqual(
        fingerprint(previewFields(plan.previous)),
        fingerprint(previewFields(plan.after)),
    );

    for (const field of ['req_body_other', 'res_body']) {
        const merged = JSON.parse(plan.after[field]);
        assert.deepEqual(Object.keys(merged.properties), ['orderType', 'faultCode', 'remark']);
        assert.deepEqual(merged.properties.orderType, {
            type: 'Integer',
            description: '订单类型\n1-普通订单\n2-拼团订单',
            mock: { mock: '@integer(1, 3)' },
        });
        assert.deepEqual(merged.properties.faultCode, {
            type: 'String',
            description: '新故障码说明\n1001: 电池过温',
        });
        assert.deepEqual(merged.properties.remark, {
            type: 'String',
            description: 'YApi 手写备注说明',
            mock: { mock: '@sentence' },
        });
    }
});
