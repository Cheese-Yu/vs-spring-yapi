import com.sun.source.tree.AnnotationTree;
import com.sun.source.tree.AssignmentTree;
import com.sun.source.tree.BinaryTree;
import com.sun.source.tree.ClassTree;
import com.sun.source.tree.CompilationUnitTree;
import com.sun.source.tree.ExpressionTree;
import com.sun.source.tree.ImportTree;
import com.sun.source.tree.LiteralTree;
import com.sun.source.tree.MemberSelectTree;
import com.sun.source.tree.MethodInvocationTree;
import com.sun.source.tree.MethodTree;
import com.sun.source.tree.ModifiersTree;
import com.sun.source.tree.NewArrayTree;
import com.sun.source.tree.ReturnTree;
import com.sun.source.tree.StatementTree;
import com.sun.source.tree.Tree;
import com.sun.source.tree.VariableTree;
import com.sun.source.util.JavacTask;
import com.sun.source.util.TreePath;
import com.sun.source.util.Trees;

import javax.lang.model.element.Modifier;
import javax.tools.JavaCompiler;
import javax.tools.StandardJavaFileManager;
import javax.tools.ToolProvider;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.io.PrintWriter;
import java.nio.charset.StandardCharsets;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

public final class SpringSource {
    private final List<Object> types = new ArrayList<>();
    private final List<Object> methods = new ArrayList<>();

    /** 从标准输入读取文件路径，用 javac 解析源码树并输出 JSON。 */
    public static void main(String[] args) throws Exception {
        BufferedReader input = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        String selected = input.readLine();
        List<String> paths = new ArrayList<>();
        String line;
        while ((line = input.readLine()) != null) {
            if (!line.isEmpty()) paths.add(line);
        }
        if (selected == null || paths.isEmpty()) throw new IllegalArgumentException("缺少 Java 源文件");
        boolean scanAll = "*".equals(selected);
        JavaCompiler compiler = ToolProvider.getSystemJavaCompiler();
        if (compiler == null) throw new IllegalStateException("请使用包含 javac 的 JDK");
        SpringSource scanner = new SpringSource();
        try (StandardJavaFileManager files = compiler.getStandardFileManager(null, null, StandardCharsets.UTF_8)) {
            JavacTask task = (JavacTask) compiler.getTask(null, files, error -> {
                if (!scanAll && error.getSource() != null
                        && Paths.get(error.getSource().toUri()).toString().equals(selected)) {
                    System.err.println(error.toString());
                }
            }, Arrays.asList("-proc:none"), null, files.getJavaFileObjectsFromStrings(paths));
            Trees trees = Trees.instance(task);
            for (CompilationUnitTree unit : task.parse()) {
                String unitPath = Paths.get(unit.getSourceFile().toUri()).toString();
                scanner.readUnit(trees, unit, scanAll || unitPath.equals(selected), scanAll, unitPath);
            }
        }
        PrintWriter output = new PrintWriter(new OutputStreamWriter(System.out, StandardCharsets.UTF_8));
        output.println(json(record("types", scanner.types, "methods", scanner.methods)));
        output.flush();
    }

    /** 按文件记录包和导入，以便在 JavaScript 侧解析跨模块类型。 */
    private void readUnit(Trees trees, CompilationUnitTree unit, boolean selected, boolean scanAll, String sourceFile) {
        String packageName = unit.getPackageName() == null ? "" : unit.getPackageName().toString();
        List<String> imports = new ArrayList<>();
        if (!scanAll) {
            for (ImportTree item : unit.getImports()) {
                if (!item.isStatic()) imports.add(item.getQualifiedIdentifier().toString());
            }
        }
        for (Tree declaration : unit.getTypeDecls()) {
            if (declaration instanceof ClassTree) {
                readClass(trees, unit, new TreePath(new TreePath(unit), declaration),
                        packageName, imports, "", selected, scanAll, sourceFile);
            }
        }
    }

    /** 记录类、接口和枚举的类型结构，选中文件或全量扫描模式下记录可发现的 Controller 方法。 */
    private void readClass(Trees trees, CompilationUnitTree unit, TreePath path, String packageName,
                           List<String> imports, String enclosing, boolean selected, boolean scanAll, String sourceFile) {
        ClassTree declaration = (ClassTree) path.getLeaf();
        String name = enclosing + declaration.getSimpleName();
        String id = packageName.isEmpty() ? name : packageName + "." + name;
        Map<String, Object> annotations = annotations(declaration.getModifiers());
        List<Object> fields = new ArrayList<>();
        List<String> enumValues = new ArrayList<>();
        List<String> parameters = new ArrayList<>();
        if (!scanAll) {
            declaration.getTypeParameters().forEach(parameter -> parameters.add(parameter.getName().toString()));
        }
        boolean controller = annotations.containsKey("RestController") || annotations.containsKey("Controller");
        String ownerDoc = controller && selected ? trees.getDocComment(path) : null;
        long classStartPos = controller && selected ? trees.getSourcePositions().getStartPosition(unit, declaration) : -1;
        long ownerStart = classStartPos >= 0 ? unit.getLineMap().getLineNumber(classStartPos) : 1;
        for (Tree member : declaration.getMembers()) {
            TreePath memberPath = new TreePath(path, member);
            if (member instanceof ClassTree) {
                readClass(trees, unit, memberPath, packageName, imports, name + ".", selected, scanAll, sourceFile);
            } else if (!scanAll && member instanceof VariableTree) {
                VariableTree field = (VariableTree) member;
                if (declaration.getKind() == Tree.Kind.ENUM && field.getInitializer() != null
                        && field.getInitializer().getKind() == Tree.Kind.NEW_CLASS
                        && field.getModifiers().getFlags().contains(Modifier.PUBLIC)
                        && field.getModifiers().getFlags().contains(Modifier.STATIC)
                        && field.getType() != null
                        && field.getType().toString().equals(declaration.getSimpleName().toString())) {
                    enumValues.add(field.getName().toString());
                } else if (field.getType() != null
                        && !field.getModifiers().getFlags().contains(Modifier.STATIC)
                        && !field.getModifiers().getFlags().contains(Modifier.TRANSIENT)) {
                    fields.add(variable(field, trees.getDocComment(memberPath)));
                }
            } else if (selected && controller && member instanceof MethodTree) {
                readMethod(trees, unit, memberPath, id, annotations, ownerDoc, ownerStart, sourceFile);
            }
        }
        if (scanAll) return;
        Map<String, Object> type = record("id", id, "name", declaration.getSimpleName().toString(), "packageName", packageName,
                "imports", imports, "parameters", parameters, "fields", fields, "annotations", annotations,
                "parent", declaration.getExtendsClause() == null ? "" : declaration.getExtendsClause().toString(),
                "enumValues", enumValues, "isEnum", declaration.getKind() == Tree.Kind.ENUM);
        String wrapper = defaultResponseWrapper(declaration, annotations);
        if (wrapper != null) {
            type.put("responseWrapper", wrapper);
            type.put("sourceFile", sourceFile);
        }
        types.add(type);
    }

    /** 识别默认启用的全局 ResponseBodyAdvice 以及直接包装响应体的工厂调用。 */
    private static String defaultResponseWrapper(ClassTree declaration, Map<String, Object> annotations) {
        Object advice = annotations.containsKey("RestControllerAdvice") ? annotations.get("RestControllerAdvice")
                : annotations.get("ControllerAdvice");
        if (!(advice instanceof Map) || !((Map<?, ?>) advice).isEmpty()) return null;
        if (declaration.getImplementsClause().stream().noneMatch(type ->
                type.toString().matches("(?:[\\w.]+\\.)?ResponseBodyAdvice(?:<.*>)?"))) return null;
        boolean enabled = false;
        MethodTree writer = null;
        for (Tree member : declaration.getMembers()) {
            if (member instanceof VariableTree) {
                VariableTree field = (VariableTree) member;
                if (field.getName().contentEquals("defaultWrapper") && field.getInitializer() instanceof LiteralTree) {
                    enabled = Boolean.TRUE.equals(((LiteralTree) field.getInitializer()).getValue());
                }
            } else if (member instanceof MethodTree) {
                MethodTree method = (MethodTree) member;
                if (method.getName().contentEquals("beforeBodyWrite")) writer = method;
            }
        }
        if (!enabled || writer == null || writer.getBody() == null || writer.getParameters().isEmpty()) return null;
        String body = writer.getParameters().get(0).getName().toString();
        for (StatementTree statement : writer.getBody().getStatements()) {
            if (!(statement instanceof ReturnTree)) continue;
            ExpressionTree returned = ((ReturnTree) statement).getExpression();
            if (!(returned instanceof MethodInvocationTree)) return null;
            MethodInvocationTree call = (MethodInvocationTree) returned;
            if (!(call.getMethodSelect() instanceof MemberSelectTree) || call.getArguments().isEmpty()) return null;
            MemberSelectTree factory = (MemberSelectTree) call.getMethodSelect();
            if (factory.getIdentifier().contentEquals("ok") && call.getArguments().get(0).toString().equals(body)) {
                return factory.getExpression().toString();
            }
        }
        return null;
    }

    /** 记录方法源码范围、返回类型、注释、所属文件及参数，用于鼠标位置与接口列表匹配。 */
    private void readMethod(Trees trees, CompilationUnitTree unit, TreePath path, String owner,
                            Map<String, Object> ownerAnnotations, String ownerDoc, long ownerStart, String sourceFile) {
        MethodTree method = (MethodTree) path.getLeaf();
        if (method.getReturnType() == null) return;
        long start = trees.getSourcePositions().getStartPosition(unit, method);
        long end = trees.getSourcePositions().getEndPosition(unit, method);
        if (start < 0 || end <= start) return;
        List<Object> parameters = new ArrayList<>();
        method.getParameters().forEach(parameter -> parameters.add(variable(parameter, null)));
        methods.add(record("owner", owner, "ownerDoc", ownerDoc, "ownerStart", ownerStart, "sourceFile", sourceFile,
                "name", method.getName().toString(), "doc", trees.getDocComment(path),
                "start", unit.getLineMap().getLineNumber(start), "end", unit.getLineMap().getLineNumber(end - 1),
                "returnType", method.getReturnType().toString(), "parameters", parameters,
                "annotations", annotations(method.getModifiers()), "ownerAnnotations", ownerAnnotations));
    }

    /** 为方法参数和 DTO 字段生成统一的类型和注解结构。 */
    private static Map<String, Object> variable(VariableTree variable, String doc) {
        return record("name", variable.getName().toString(), "type", variable.getType().toString(),
                "doc", doc, "annotations", annotations(variable.getModifiers()));
    }

    /** 将注解参数按名称保存，字符串字面量保留原值，非字面量保留为显式表达式。 */
    private static Map<String, Object> annotations(ModifiersTree modifiers) {
        Map<String, Object> result = new LinkedHashMap<>();
        for (AnnotationTree annotation : modifiers.getAnnotations()) {
            String name = annotation.getAnnotationType().toString();
            Map<String, Object> arguments = new LinkedHashMap<>();
            for (ExpressionTree expression : annotation.getArguments()) {
                if (expression instanceof AssignmentTree) {
                    AssignmentTree assignment = (AssignmentTree) expression;
                    arguments.put(assignment.getVariable().toString(), annotationValue(assignment.getExpression()));
                } else {
                    arguments.put("value", annotationValue(expression));
                }
            }
            result.put(name.substring(name.lastIndexOf('.') + 1), arguments);
        }
        return result;
    }

    /** 读取注解里的字面量、数组和字符串拼接。 */
    private static Object annotationValue(ExpressionTree expression) {
        if (expression instanceof LiteralTree) return ((LiteralTree) expression).getValue();
        if (expression instanceof NewArrayTree) {
            List<Object> values = new ArrayList<>();
            for (ExpressionTree item : ((NewArrayTree) expression).getInitializers()) {
                values.add(annotationValue(item));
            }
            return values;
        }
        if (expression.getKind() == Tree.Kind.PLUS) {
            BinaryTree plus = (BinaryTree) expression;
            Object lhs = annotationValue(plus.getLeftOperand());
            Object rhs = annotationValue(plus.getRightOperand());
            if (lhs instanceof String && rhs instanceof String) return lhs.toString() + rhs;
        }
        return record("expression", expression.toString());
    }

    /** 创建有固定字段顺序的结构，便于生成稳定的预览。 */
    private static Map<String, Object> record(Object... entries) {
        Map<String, Object> result = new LinkedHashMap<>();
        for (int i = 0; i < entries.length; i += 2) result.put((String) entries[i], entries[i + 1]);
        return result;
    }

    /** 序列化本程序生成的树结构，避免额外 Java 依赖。 */
    private static String json(Object value) {
        if (value == null) return "null";
        if (value instanceof Boolean || value instanceof Number) return value.toString();
        if (value instanceof Map) {
            List<String> parts = new ArrayList<>();
            ((Map<?, ?>) value).forEach((key, item) -> parts.add(json(key) + ":" + json(item)));
            return "{" + String.join(",", parts) + "}";
        }
        if (value instanceof List) {
            List<String> parts = new ArrayList<>();
            for (Object item : (List<?>) value) parts.add(json(item));
            return "[" + String.join(",", parts) + "]";
        }
        StringBuilder output = new StringBuilder("\"");
        for (char ch : value.toString().toCharArray()) {
            if (ch == '"' || ch == '\\') output.append('\\').append(ch);
            else if (ch < ' ') output.append(String.format("\\u%04x", (int) ch));
            else output.append(ch);
        }
        return output.append('"').toString();
    }
}
