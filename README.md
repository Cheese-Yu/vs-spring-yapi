# Spring YApi

English | [简体中文](./README.zh-CN.md)

Preview API drafts from Spring MVC Controllers, diff against existing YApi documentation, and publish selected endpoints directly from Cursor or VS Code. Source parsing runs in-process via WebAssembly (`web-tree-sitter` + `tree-sitter-java`)—no local JDK or running backend service required.

The extension UI, commands, settings, and runtime prompts automatically follow your VS Code / Cursor Display Language (English and Simplified Chinese).

## Usage

1. Install the VSIX and open your Java project directory.
2. Run **Spring YApi: Open Project Settings** from the Command Palette. It creates and opens `.vscode/spring-yapi.json` in the current repository so you can fill in `baseUrl`, `projectId`, and `token`.
3. Browse and preview endpoints in either way:
   - **Activity Bar API List**: Click the **Spring YApi** icon in the Activity Bar to view all parsed Spring MVC endpoints across the workspace.
     - Defaults to grouping by **Controller** (automatically adding a top-level **Module** layer in multi-module or multi-root workspaces), and supports switching to **Path Prefix** grouping from the view title bar.
     - Click the search icon in the view title bar (or press `Ctrl+F` / `Cmd+F` inside the list) to open the inline search/filter widget for quick filtering and fuzzy matching across paths, HTTP methods, descriptions, and Controllers.
     - Click an endpoint to jump directly to its Java source line; use inline/context actions to **preview a single method**, **copy the path**, or **preview all endpoints in a Controller file**.
     - Automatically refreshes when Java files under `src/main/java` change, and supports manual refresh.
   - **Editor / Explorer Context Menu**: Save your Controller file, then place the cursor inside a handler method and choose **YApi: Preview Current Method**, or right-click a `.java` file in the editor or Explorer and choose **YApi: Preview Current File** to preview all Spring MVC endpoints in the file in a single diff.
   Existing endpoints are matched by HTTP method and path; new endpoints prompt you to pick a YApi category.
4. Review the diff, then run **Spring YApi: Publish Current Preview** from the Command Palette to publish the previewed method or batch-publish all changed endpoints in the file. Before publishing, the extension re-checks the repo binding, local source, and remote YApi state.

## Project Configuration

Project bindings are stored strictly per repository in `<repo-root>/.vscode/spring-yapi.json` (never in global User Settings, preventing accidental cross-repo publishes). Running **Spring YApi: Open Project Settings** scaffolds the file with JSON Schema autocomplete and validation:

```json
{
  "name": "Order Service",
  "baseUrl": "https://apidoc.example.com",
  "projectId": 2038,
  "token": "your-yapi-project-token"
}
```

- `name`: Optional display name shown in diff titles (defaults to `Project <projectId>` when empty).
- `baseUrl`: Required YApi server root URL.
- `projectId`: Required YApi project ID (positive integer).
- `token`: Required YApi project token. Add `.vscode/spring-yapi.json` to `.gitignore` to avoid committing secrets to Git.

Both single-folder workspaces and multi-root workspaces are supported—the extension resolves `.vscode/spring-yapi.json` from the Git repository root of the active file.

## Source Parsing Settings

| Setting | Description |
| --- | --- |
| `springYapi.sourceRoots` | Additional Java source root directories when DTOs live in sibling repos, e.g. `["../shared-backend"]`. Relative paths resolve from the current Git repo root. |
| `springYapi.responseWrapper` | Fully qualified class name of the response wrapper. Leave empty to auto-detect a global `ResponseBodyAdvice` in source. |
| `springYapi.fieldNaming` | Defaults to `java` field names. Set to `snake_case` if your global Jackson naming strategy uses snake case. |
| `springYapi.ignoreRequestFields` | String array (`string[]`) of field names to exclude from JSON request body and query parameter docs, e.g. `["app_id", "requestId"]`. |
| `springYapi.ignoreResponseFields` | String array (`string[]`) of field names to exclude from JSON response body docs, e.g. `["traceId", "result_code"]`. |
| `springYapi.includeFeignClients` | Boolean, defaults to `true`. Controls whether `@FeignClient` interfaces are scanned and shown in the sidebar API list. Editor context menu actions always support `@FeignClient`. |

### Ignored Fields Format (`ignoreRequestFields` / `ignoreResponseFields`)

- **Format**: JSON string array (`string[]`). Add items one by one in Settings UI or directly in `.vscode/settings.json`:

```json
{
  "springYapi.ignoreRequestFields": ["app_id", "requestId"],
  "springYapi.ignoreResponseFields": ["traceId", "result_code"]
}
```

- **Matching rules**:
  - **Exact, case-sensitive match** (leading/trailing whitespace is trimmed). Wildcards and dotted paths (like `a.b`) are not supported.
  - Matches either the **Java source field/parameter name** or the **serialized wire name** (from `@JsonProperty`, `@RequestParam`, or `snake_case` conversion).
  - Applies recursively to inherited fields and nested DTOs, and removes matched fields from `required`.
- **Scope**:
  - `ignoreRequestFields`: Applies to `@RequestBody` JSON schemas and query parameters (`@RequestParam`, `@SpringQueryMap`, and plain scalar query params). Does not affect `@PathVariable` or `@RequestHeader`.
  - `ignoreResponseFields`: Applies to JSON response bodies (including the response wrapper and nested DTOs).

When previewing an existing endpoint, the extension preserves existing field ordering, compatible type spellings, and hand-written mocks; non-empty field Javadoc descriptions (including multi-line enum details) take precedence over existing YApi descriptions, while fields without source comments retain their existing YApi descriptions. Newly added fields are appended at the end, and real structural, description, and type changes are shown in the diff.

Supports common Spring MVC / OpenFeign (`@FeignClient`) routes, path variables, query parameters (including `@SpringQueryMap`), request headers, JSON request bodies, Javadoc, and common DTO generics. Path constants, dynamic runtime routes, fields only in third-party binaries, and circular DTOs require source availability or further extension. When an unresolved schema is encountered, updates fall back to existing YApi definitions while new endpoints report the missing types.

## Local Development

Requires Node.js 18+.

```sh
npm ci
npm test
npm run package
```

Install the generated `.vsix` via **Extensions: Install from VSIX...** in VS Code or Cursor.

## License

This project is licensed under the [MIT License](./LICENSE).
