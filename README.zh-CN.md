# Spring YApi

[English](./README.md) | 简体中文

在 Cursor 或 VS Code 中，从 Spring MVC Controller 生成接口草稿、对比已有 YApi 文档，然后发布选中的接口。解析过程内置于扩展进程内，使用 WebAssembly（`web-tree-sitter` + `tree-sitter-java`）解析 Java 语法树，无需本机 JDK 或启动业务服务。

插件的命令面板、设置项说明和运行时提示会自动跟随编辑器的显示语言（支持中文与英文）。

## 使用

1. 安装 VSIX 并打开 Java 项目目录。
2. 从命令面板运行 **Spring YApi: 打开项目设置**，自动创建并打开当前仓库下的 `.vscode/spring-yapi.json`，填写项目地址、项目 ID 和 Token。
3. 通过侧边栏或右键菜单浏览并预览接口：
   - **左侧活动栏 API 列表**：点击左侧活动栏的 **Spring YApi** 图标，即可查看当前工作区所有解析到的 Spring MVC 接口。
     - 默认按 **Controller** 分组（多模块或多根工作区会自动增加顶层**模块**分组），并支持通过视图标题栏一键切换为按 **URL 路径前缀**分组。
     - 点击视图标题栏的搜索图标（或在列表内按 `Ctrl+F` / `Cmd+F`）可打开内联悬浮搜索框，支持按路径、HTTP 方法、接口说明和 Controller 快速过滤与模糊匹配。
     - 点击接口直接跳转到对应的 Java 源码行；通过节点内联/右键操作可直接**预览当前方法**、**复制接口路径**或**预览整个 Controller 文件的所有接口**。
     - 监听 `src/main/java` 下 Java 文件变更自动防抖刷新，也支持手动刷新。
   - **编辑器 / 文件树右键**：保存 Controller，将光标放在单个方法内选择 **YApi: 预览当前方法**；或在编辑器内/左侧文件树（Explorer）右键 `.java` 文件选择 **YApi: 预览当前文件所有接口**，在同一个差异视图中一次性预览该文件里的全部 Spring MVC 接口。
   扩展会读取当前文件所属 Git 仓库的 `.vscode/spring-yapi.json`，已有接口按 HTTP 方法和路径匹配，新接口可以选择分组。
4. 检查差异后，从命令面板运行 **Spring YApi: 发布当前预览**，即可发布单个接口或批量上传当前文件中有变更的所有接口。发布前会复核仓库绑定、本地源码和 YApi 远端状态。

## 项目配置

项目绑定仅保存在各仓库根目录的 `.vscode/spring-yapi.json` 中（不会出现在全局 User Settings 中，避免跨仓库误发布）。运行命令 **Spring YApi: 打开项目设置** 会自动生成模板文件并支持 JSON Schema 自动补全与校验：

```json
{
  "name": "订单服务",
  "baseUrl": "https://apidoc.example.com",
  "projectId": 2038,
  "token": "your-yapi-project-token"
}
```

- `name`：可选，预览差异标题中显示的项目名称（留空默认显示 `项目 <projectId>`）。
- `baseUrl`：必填，YApi 服务器根地址。
- `projectId`：必填，YApi 项目 ID（正整数）。
- `token`：必填，YApi 项目 Token。建议将 `.vscode/spring-yapi.json` 加入 `.gitignore`，避免将真实 Token 提交到 Git。

可以单独打开一个仓库，也可以将多个仓库逐个加入多根工作区。扩展会按当前文件所属的 Git 仓库读取对应的 `.vscode/spring-yapi.json`。

## 源码解析设置

| 设置 | 用途 |
| --- | --- |
| `springYapi.sourceRoots` | 当 DTO 定义在其他源码仓库时添加对应根目录，例如 `["../shared-backend"]`。相对路径从当前 Git 仓库根目录解析。 |
| `springYapi.responseWrapper` | 手动指定响应包装类全名。留空时尝试识别默认启用的全局 `ResponseBodyAdvice`。 |
| `springYapi.fieldNaming` | 默认使用 Java 字段名。全局 Jackson 命名策略为下划线时设为 `snake_case`。 |
| `springYapi.ignoreRequestFields` | 字符串数组（`string[]`）。从 JSON 请求体和查询参数文档中排除的字段名，例如 `["app_id", "requestId"]`。 |
| `springYapi.ignoreResponseFields` | 字符串数组（`string[]`）。从 JSON 响应体文档中排除的字段名，例如 `["traceId", "result_code"]`。 |
| `springYapi.includeFeignClients` | 布尔值，默认 `true`。控制是否在侧边栏 API 列表中扫描并展示 `@FeignClient` 接口；编辑器右键预览与复制链接始终支持 `@FeignClient`。 |

### 忽略字段格式说明（`ignoreRequestFields` / `ignoreResponseFields`）

- **配置格式**：JSON 字符串数组（`string[]`），在 Settings UI 中逐项添加单个字段名，或在 `.vscode/settings.json` 中配置：

```json
{
  "springYapi.ignoreRequestFields": ["app_id", "requestId"],
  "springYapi.ignoreResponseFields": ["traceId", "result_code"]
}
```

- **匹配规则**：
  - 按字段名**精确匹配**（区分大小写，自动忽略首尾空格），不支持通配符或点号嵌套路径（如 `a.b`）。
  - 同时支持 **Java 源码字段/参数名** 和 **序列化后的外部名称**（如 `@JsonProperty`、`@RequestParam` 指定名或 `snake_case` 转换后的名称）。
  - 会递归作用于 DTO 继承字段与嵌套对象，并同步移除 `required` 标记。
- **作用范围**：
  - `ignoreRequestFields`：作用于 `@RequestBody` JSON 请求体和查询参数（`@RequestParam`、`@SpringQueryMap` 及普通标量查询参数），不影响路径参数（`@PathVariable`）和请求头（`@RequestHeader`）。
  - `ignoreResponseFields`：作用于 JSON 响应体（包含响应包装类及其嵌套 DTO 的字段）。

预览已有接口时，保留仍存在的字段和 Schema 属性的历史顺序，沿用匹配字段的类型拼写和 Mock；源码中存在字段注释（含多行枚举说明）时优先以源码为准更新说明，源码无注释时保留 YApi 已有说明。新增字段追加到同层末尾，真实的结构、注释和字段类型变化均会显示在差异中。

当前支持常用的 Spring MVC / OpenFeign（`@FeignClient`）路由、路径参数、查询参数（含 `@SpringQueryMap`）、请求头、JSON 请求体、Javadoc 和常见 DTO 泛型。路径常量、运行时动态路由、第三方二进制依赖中的字段及循环 DTO 需要项目侧提供源码或进一步扩展。遇到无法解析的 Schema，更新已有接口时预览沿用 YApi 现有值，创建新接口时会提示缺失类型。

## 本地开发

需要 Node.js 18 或更新版本。

```sh
npm ci
npm test
npm run package
```

生成的 VSIX 可以通过编辑器命令 **Extensions: Install from VSIX...** 安装。

## 许可证

本项目基于 [MIT License](./LICENSE) 开源。
