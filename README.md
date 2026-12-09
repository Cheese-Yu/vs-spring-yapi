# Spring YApi

在 Cursor 或 VS Code 中，从 Spring MVC Controller 生成接口草稿、对比已有 YApi 文档，然后发布选中的接口。解析过程使用 JDK 的 Java 语法树，业务服务无需启动。

## 使用

1. 安装 VSIX，打开 Java 项目目录并确保本机有 JDK 8 或更新版本。
2. 从命令面板运行 **Spring YApi: 配置项目**，输入服务器根地址、项目 ID 和项目 Token。Token 通过编辑器的 SecretStorage 保存。
3. 保存 Controller，光标放在方法上，从右键菜单选择 **预览当前方法**。已有接口按项目内的 HTTP 方法和路径匹配，新接口可以选择分组。
4. 检查差异后，从命令面板运行 **Spring YApi: 发布当前预览**。发布前会重新解析源码并核对 YApi 当前内容。

可在编辑器设置里配置下面几项：

| 设置 | 用途 |
| --- | --- |
| `springYapi.javaHome` | 指定解析器使用的 JDK。默认从 `JAVA_HOME` 或 `PATH` 查找。 |
| `springYapi.sourceRoots` | 当 DTO 定义在其他源码仓库时添加对应根目录，例如 `["../shared-backend"]`。相对路径从当前 Git 仓库根目录解析。 |
| `springYapi.responseWrapper` | 指定框架在运行时添加的泛型响应包装类全名，例如 `com.example.api.BaseResponse`。 |
| `springYapi.fieldNaming` | 默认使用 Java 字段名。全局 Jackson 命名策略为下划线时设为 `snake_case`。 |

当前支持常用的 Spring MVC 路由、路径参数、查询参数、请求头、JSON 请求体、Javadoc 和常见 DTO 泛型。路径常量、运行时动态路由、第三方二进制依赖中的字段及循环 DTO 需要项目侧提供源码或进一步扩展。遇到无法解析的 Schema，更新已有接口时预览沿用 YApi 现有值，创建新接口时会提示缺失类型。

## 本地开发

需要 Node.js 18 或更新版本和 JDK。

```sh
npm ci
npm test
npm run package
```

生成的 `vs-spring-yapi-0.1.0.vsix` 可以通过编辑器命令 **Extensions: Install from VSIX...** 安装。
