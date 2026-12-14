const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { existsSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { selectRoutes, makeContract } = require('../src/contract');
const { planSave } = require('../src/yapi');
const { scanJava } = require('../src/java');
const { setLanguage } = require('../src/i18n');

setLanguage('zh-cn');

const extensionRoot = path.resolve(__dirname, '..');
const hasTreeSitter = (() => {
    if (existsSync(path.join(extensionRoot, 'out', 'parser', 'tree-sitter.cjs'))) return true;
    try {
        require.resolve('web-tree-sitter');
        return true;
    } catch {
        return false;
    }
})();

function createMultipartScan() {
    const types = [
        {
            id: 'com.demo.dto.BatchImportWorkOrderResponse',
            name: 'BatchImportWorkOrderResponse',
            packageName: 'com.demo.dto',
            imports: [],
            parameters: [],
            fields: [
                { name: 'importedCount', type: 'Integer', doc: '导入成功数', annotations: {} },
                { name: 'failedCount', type: 'Integer', doc: '导入失败数', annotations: {} },
            ],
            annotations: {},
            parent: '',
            enumValues: [],
            isEnum: false,
        },
        {
            id: 'com.demo.dto.ImportMeta',
            name: 'ImportMeta',
            packageName: 'com.demo.dto',
            imports: [],
            parameters: [],
            fields: [
                { name: 'source', type: 'String', doc: '来源', annotations: {} },
            ],
            annotations: {},
            parent: '',
            enumValues: [],
            isEnum: false,
        },
        {
            id: 'com.demo.web.WorkOrderController',
            name: 'WorkOrderController',
            packageName: 'com.demo.web',
            imports: ['com.demo.dto.*', 'org.springframework.web.multipart.MultipartFile'],
            parameters: [],
            fields: [],
            annotations: { RestController: {} },
            parent: '',
            enumValues: [],
            isEnum: false,
        },
    ];

    const methods = [
        {
            owner: 'com.demo.web.WorkOrderController',
            ownerDoc: null,
            ownerStart: 1,
            ownerKind: 'controller',
            sourceFile: '/repo/WorkOrderController.java',
            name: 'importOrderByFile',
            doc: '批量导入工单\n@param file 上传的表格文件\n@param operatorId 操作人 ID',
            start: 10,
            end: 16,
            returnType: 'BatchImportWorkOrderResponse',
            parameters: [
                { name: 'file', type: 'MultipartFile', doc: null, annotations: { RequestPart: { value: 'file' } } },
                { name: 'operatorId', type: 'String', doc: null, annotations: { RequestParam: { value: 'operator_id' } } },
            ],
            annotations: { PostMapping: { value: '/import/order/file' } },
            ownerAnnotations: { RestController: {} },
        },
        {
            owner: 'com.demo.web.WorkOrderController',
            ownerDoc: null,
            ownerStart: 1,
            ownerKind: 'controller',
            sourceFile: '/repo/WorkOrderController.java',
            name: 'uploadVariants',
            doc: '多种上传参数组合\n@param attachments 附件列表\n@param images 图片数组\n@param meta 扩展信息\n@param payload 结构化配置',
            start: 20,
            end: 30,
            returnType: 'BatchImportWorkOrderResponse',
            parameters: [
                {
                    name: 'attachments',
                    type: 'List<MultipartFile>',
                    doc: null,
                    annotations: { RequestPart: { value: 'attachments', required: false } },
                },
                {
                    name: 'images',
                    type: 'org.springframework.web.multipart.MultipartFile[]',
                    doc: null,
                    annotations: { RequestPart: {} },
                },
                {
                    name: 'meta',
                    type: 'String',
                    doc: null,
                    annotations: { RequestPart: { name: 'meta_info' } },
                },
                {
                    name: 'payload',
                    type: 'ImportMeta',
                    doc: null,
                    annotations: { RequestPart: { value: 'payload', required: false } },
                },
            ],
            annotations: { PostMapping: { value: '/upload/variants' } },
            ownerAnnotations: { RestController: {} },
        },
        {
            owner: 'com.demo.web.WorkOrderController',
            ownerDoc: null,
            ownerStart: 1,
            ownerKind: 'controller',
            sourceFile: '/repo/WorkOrderController.java',
            name: 'uploadViaRequestParamAndImplicit',
            doc: '支持 @RequestParam MultipartFile 与未注解文件参数',
            start: 35,
            end: 42,
            returnType: 'BatchImportWorkOrderResponse',
            parameters: [
                {
                    name: 'primaryFile',
                    type: 'MultipartFile',
                    doc: null,
                    annotations: { RequestParam: { value: 'primary_file' } },
                },
                {
                    name: 'extraPart',
                    type: 'jakarta.servlet.http.Part',
                    doc: null,
                    annotations: {},
                },
                {
                    name: 'reactiveFile',
                    type: 'FilePart',
                    doc: null,
                    annotations: {},
                },
            ],
            annotations: { PostMapping: { value: '/upload/implicit' } },
            ownerAnnotations: { RestController: {} },
        },
    ];

    return { types, methods };
}

test('支持 @RequestPart MultipartFile 与 @RequestParam 共存，并可作为新接口预览与保存', () => {
    const scan = createMultipartScan();
    const [route] = selectRoutes(scan, 12);
    const contract = makeContract(route, scan, { fieldNaming: 'snake_case' });

    assert.deepEqual(contract.requestWarnings, []);
    assert.deepEqual(contract.responseWarnings, []);
    assert.equal(contract.result.req_body_type, 'form');
    assert.deepEqual(contract.result.req_body_form, [
        { name: 'file', type: 'file', required: '1', desc: '上传的表格文件' },
    ]);
    assert.deepEqual(contract.result.req_query, [
        { name: 'operator_id', required: '1', desc: '操作人 ID' },
    ]);

    const created = planSave({ contract, categoryId: 7, projectId: 4 });
    assert.equal(created.payload.req_body_type, 'form');
    assert.deepEqual(created.payload.req_body_form, [
        { name: 'file', type: 'file', required: '1', desc: '上传的表格文件' },
    ]);
    assert.deepEqual(created.payload.req_query, [
        { name: 'operator_id', required: '1', desc: '操作人 ID' },
    ]);
});

test('更新已有文件上传接口时合并 req_body_form 的线上说明、示例与 _id，并移除已删除字段', () => {
    const scan = createMultipartScan();
    const [route] = selectRoutes(scan, 12);
    const routeWithoutJavadoc = { ...route, doc: '批量导入工单' };
    const contract = makeContract(routeWithoutJavadoc, scan);

    const existing = {
        _id: 42,
        project_id: 4,
        catid: 7,
        title: '旧标题',
        method: 'POST',
        path: '/import/order/file',
        req_body_type: 'form',
        req_body_form: [
            { _id: 'f1', name: 'file', type: 'file', required: '0', example: 'orders.xlsx', desc: '线上手写说明' },
            { _id: 'f2', name: 'legacy_field', type: 'text', required: '0', desc: '待移除字段' },
        ],
        req_query: [
            { _id: 'q1', name: 'operator_id', required: '1', example: '1001', desc: '操作人' },
        ],
    };

    const update = planSave({ existing, contract, projectId: 4 });
    assert.equal(update.payload.req_body_type, 'form');
    assert.deepEqual(update.payload.req_body_form, [
        { _id: 'f1', name: 'file', type: 'file', required: '1', example: 'orders.xlsx', desc: '线上手写说明' },
    ]);
    assert.deepEqual(update.payload.req_query, [
        { _id: 'q1', name: 'operator_id', required: '1', example: '1001', desc: '操作人' },
    ]);
});

test('支持文件数组/集合、非文件 @RequestPart（text）以及 ignoreRequestFields', () => {
    const scan = createMultipartScan();
    const [route] = selectRoutes(scan, 24);
    const contract = makeContract(route, scan, {
        ignoreRequestFields: ['meta_info'],
    });

    assert.deepEqual(contract.requestWarnings, []);
    assert.equal(contract.result.req_body_type, 'form');
    assert.deepEqual(contract.result.req_body_form, [
        { name: 'attachments', type: 'file', required: '0', desc: '附件列表' },
        { name: 'images', type: 'file', required: '1', desc: '图片数组' },
        { name: 'payload', type: 'text', required: '0', desc: '结构化配置' },
    ]);
});

test('支持 @RequestParam MultipartFile 与未注解的 MultipartFile/Part/FilePart', () => {
    const scan = createMultipartScan();
    const [route] = selectRoutes(scan, 38);
    const contract = makeContract(route, scan);

    assert.deepEqual(contract.requestWarnings, []);
    assert.deepEqual(contract.result.req_query, []);
    assert.equal(contract.result.req_body_type, 'form');
    assert.deepEqual(contract.result.req_body_form, [
        { name: 'primary_file', type: 'file', required: '1', desc: '' },
        { name: 'extraPart', type: 'file', required: '0', desc: '' },
        { name: 'reactiveFile', type: 'file', required: '0', desc: '' },
    ]);
});

test('所有 multipart 字段均被 ignoreRequestFields 排除时输出空表单并清理已有文档中的字段', () => {
    const scan = createMultipartScan();
    const [route] = selectRoutes(scan, 12);
    const contract = makeContract(route, scan, { ignoreRequestFields: ['file'] });

    assert.deepEqual(contract.requestWarnings, []);
    assert.equal(contract.result.req_body_type, 'form');
    assert.deepEqual(contract.result.req_body_form, []);

    const existing = {
        _id: 42,
        project_id: 4,
        catid: 7,
        title: '批量导入工单',
        method: 'POST',
        path: '/import/order/file',
        req_body_type: 'form',
        req_body_form: [
            { _id: 'f1', name: 'file', type: 'file', required: '1', desc: '上传的表格文件' },
        ],
        req_query: [
            { _id: 'q1', name: 'operator_id', required: '1', desc: '操作人 ID' },
        ],
    };

    const update = planSave({ existing, contract, projectId: 4 });
    assert.equal(update.payload.req_body_type, 'form');
    assert.deepEqual(update.payload.req_body_form, []);
});

test('tree-sitter 端到端解析 @RequestPart MultipartFile 控制器源码', { skip: !hasTreeSitter }, async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'spring-yapi-multipart-'));
    try {
        const controller = path.join(directory, 'WorkOrderController.java');
        const responseDto = path.join(directory, 'BatchImportWorkOrderResponse.java');
        await Promise.all([
            fs.writeFile(controller, [
                'package com.demo.web;',
                'import com.demo.dto.BatchImportWorkOrderResponse;',
                'import org.springframework.web.bind.annotation.*;',
                'import org.springframework.web.multipart.MultipartFile;',
                '@RestController',
                'public class WorkOrderController {',
                '    // 接收上传文件和操作人 ID，执行批量导入。',
                '    @PostMapping("/import/order/file")',
                '    public BatchImportWorkOrderResponse importOrderByFile(',
                '            @RequestPart("file") MultipartFile file,',
                '            @RequestParam("operator_id") String operatorId) {',
                '        return null;',
                '    }',
                '}',
            ].join('\n')),
            fs.writeFile(responseDto, [
                'package com.demo.dto;',
                'public class BatchImportWorkOrderResponse {',
                '    private Integer importedCount;',
                '}',
            ].join('\n')),
        ]);

        const scan = await scanJava({ extensionPath: extensionRoot, source: controller, files: [responseDto] });
        const [route] = selectRoutes(scan, 10);
        const contract = makeContract(route, scan);

        assert.deepEqual(contract.requestWarnings, []);
        assert.deepEqual(contract.responseWarnings, []);
        assert.equal(contract.result.method, 'POST');
        assert.equal(contract.result.path, '/import/order/file');
        assert.equal(contract.result.req_body_type, 'form');
        assert.deepEqual(contract.result.req_body_form, [
            { name: 'file', type: 'file', required: '1', desc: '' },
        ]);
        assert.deepEqual(contract.result.req_query, [
            { name: 'operator_id', required: '1', desc: '' },
        ]);
    } finally {
        await fs.rm(directory, { recursive: true, force: true });
    }
});
