// SPDX-License-Identifier: MIT
// Copyright (c) 2026 SalesPros
package sp.apexdiag;

import apex.jorje.semantic.ast.visitor.reference.ExternalDependency;
import apex.jorje.semantic.ast.visitor.reference.UntypedExternalDependency;
import apex.jorje.semantic.common.TestSObjectTypeInfos;
import apex.jorje.semantic.compiler.Namespace;
import apex.jorje.semantic.compiler.Namespaces;
import apex.jorje.semantic.compiler.SourceFile;
import apex.jorje.semantic.compiler.sfdc.SymbolProvider;
import apex.jorje.semantic.symbol.resolver.SymbolResolver;
import apex.jorje.semantic.symbol.type.SObjectTypeInfo;
import apex.jorje.semantic.symbol.type.TypeInfo;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Jorje's view of the org: standard library, org classes, SObjects, labels, pages and
 * flows, all read lazily through {@link Host}.
 *
 * Standard-library and SObject types are kept across checks: they never refer to org
 * classes, so a check of an edited class cannot make them stale. Org classes are
 * compiled again for each check (as declaration-only stubs), because they may refer to
 * the class being edited.
 */
final class EnvSymbolProvider implements SymbolProvider {
  private static final Object MISSING = new Object();
  private static final String BUILT_IN_SYSTEM = "com/salesforce/api/system/";
  private static final java.util.regex.Pattern CLASS_NAME = java.util.regex.Pattern.compile("\\bclass\\s+(\\w+)");

  /** Base types the language server also supplies itself (its ApexPreludeManagedService). */
  private static final Map<String, TypeInfo> BUILT_INS = Map.of(
      apex.jorje.lsp.impl.symbols.ApexStandardTypeInfos.APEX_OBJECT.getBytecodeName().toLowerCase(),
      apex.jorje.lsp.impl.symbols.ApexStandardTypeInfos.APEX_OBJECT,
      apex.jorje.lsp.impl.symbols.ApexStandardTypeInfos.APEX_EXCEPTION.getBytecodeName().toLowerCase(),
      apex.jorje.lsp.impl.symbols.ApexStandardTypeInfos.APEX_EXCEPTION);

  private final Host host;
  /** Standard library and SObjects: survive across checks. */
  private final Map<String, Object> shared = new HashMap<>();
  private final Map<String, Object> sobjects = new HashMap<>();
  /** Org classes: one check only. */
  private Map<String, Object> local = new HashMap<>();
  /** Keys added to {@link #shared} during the current check, dropped if it fails. */
  private final List<String> sharedAdded = new ArrayList<>();
  private final List<String> sobjectsAdded = new ArrayList<>();
  private SymbolResolver resolver;
  private final SchemaTypes schema = new SchemaTypes(this);
  private final java.util.Set<String> inProgress = new java.util.HashSet<>();

  static boolean trace = false;
  /** Experiment switch: keep org classes across checks too. */
  static boolean persistClasses = false;

  EnvSymbolProvider(Host host) {
    this.host = host;
  }

  void begin(SymbolResolver resolver) {
    this.resolver = resolver;
    pending = false;
    if (!persistClasses) local = new HashMap<>();
    sharedAdded.clear();
    sobjectsAdded.clear();
  }

  /**
   * An inner type ("outer$inner") of a compiled stub. jorje registers inner types only with
   * the check that compiled the outer type, so for standard-library types, which outlive the
   * check, they are remembered at the end of that check.
   */
  private TypeInfo innerType(SymbolResolver symbols, String key) {
    Object hit = shared.get(key);
    if (hit != null) return hit == MISSING ? null : (TypeInfo) hit;
    return symbols.get(key);
  }

  private final Map<String, List<String>> innerNames = new HashMap<>();
  private static final java.util.regex.Pattern ANY_CLASS = java.util.regex.Pattern.compile("(?i)\\b(?:class|interface|enum)\\s+(\\w+)");

  private void noteInnerTypes(String key, String body) {
    java.util.regex.Matcher m = ANY_CLASS.matcher(body);
    List<String> names = new ArrayList<>();
    boolean first = true;
    while (m.find()) {
      if (first) {
        first = false;
        continue;
      }
      names.add(m.group(1).toLowerCase());
    }
    if (!names.isEmpty()) innerNames.put(key, names);
  }

  /** True when the check that just ran compiled standard-library types for the first time. */
  boolean attachedShared() {
    return attached;
  }

  private boolean attached;

  /** Called after a check; a check that threw may have left half-built shared types. */
  void end(boolean ok) {
    attached = !sharedAdded.isEmpty();
    if (ok) {
      for (String k : new ArrayList<>(sharedAdded)) {
        for (String inner : innerNames.getOrDefault(k, List.of())) {
          TypeInfo it = resolver.get(k + "$" + inner);
          if (it != null) shared.put(k + "$" + inner, it);
        }
      }
    }
    if (!ok) {
      for (String k : sharedAdded) shared.remove(k);
      for (String k : sobjectsAdded) sobjects.remove(k);
    }
    sharedAdded.clear();
    sobjectsAdded.clear();
  }

  void reset() {
    rowCause = null;
    flows.clear();
    schema.reset();
    shared.clear();
    sobjects.clear();
    local.clear();
  }

  /**
   * Database.query and Database.getQueryLocator as jorje's built-in Database declares them: query
   * returns a query-result list, which (like inline SOQL) may be assigned to a single SObject.
   */
  private static apex.jorje.semantic.symbol.member.method.MethodTable databaseBuiltIns(String name) {
    if (name.equals("query") || name.equals("getquerylocator")) return apex.jorje.semantic.common.TestStandardTypeInfos.DATABASE.methods();
    if (name.equals("querywithbinds")) return QUERY_WITH_BINDS.get();
    return null;
  }

  /** Database.queryWithBinds returns a query-result list too; jorje's test Database lacks it. */
  private static final com.google.common.base.Supplier<apex.jorje.semantic.symbol.member.method.MethodTable> QUERY_WITH_BINDS =
      com.google.common.base.Suppliers.memoize(() -> {
        TypeInfo db = apex.jorje.semantic.common.TestStandardTypeInfos.DATABASE;
        java.util.function.Function<TypeInfo[], apex.jorje.semantic.symbol.member.method.MethodInfo> m = params ->
            apex.jorje.semantic.symbol.member.method.StandardMethodInfo.builder()
                .setGenerated(apex.jorje.semantic.symbol.member.method.Generated.BUILT_IN)
                .setDefiningType(db)
                .setModifiers(apex.jorje.semantic.ast.modifier.ModifierGroups.GLOBAL_STATIC)
                .setReturnType(apex.jorje.semantic.symbol.type.ReifiedTypeInfos.SOBJECT_QUERY_RESULT_LIST)
                .setName("queryWithBinds")
                .setNamedParameterTypes(params)
                .build();
        TypeInfo str = apex.jorje.semantic.symbol.type.TypeInfos.STRING;
        TypeInfo binds = apex.jorje.semantic.symbol.type.ReifiedTypeInfos.STRING_TO_OBJECT_MAP;
        TypeInfo level = apex.jorje.semantic.symbol.type.InternalTypeInfos.SYSTEM_ACCESSLEVEL;
        return apex.jorje.semantic.symbol.member.method.MethodTableFactory.newMethodTable(
            m.apply(new TypeInfo[] {str, binds, level}));
      });

  private boolean pending;

  /** A host answer; PENDING counts as absent and marks the check as incomplete. */
  private String lookup(String kind, String key) {
    String v = host.lookup(kind, key);
    if (Host.PENDING.equals(v)) {
      pending = true;
      pendingCount++;
      return null;
    }
    return v;
  }

  private int pendingCount;

  /** Grows with every pending answer; a type built while it grew must not be cached. */
  int pendingCount() {
    return pendingCount;
  }

  /** True when the last check met an input the host has not fetched yet. */
  boolean wasIncomplete() {
    return pending;
  }

  private TypeInfo rowCause;

  /** Type of Schema.X__Share.RowCause: any sharing-reason name is a static String. */
  TypeInfo rowCauseType() {
    if (rowCause == null) {
      rowCause = apex.jorje.semantic.symbol.type.StandardTypeInfoImpl.builder()
          .setApexName("Schema.SObjectRowCause")
          .setBytecodeName("com/salesforce/api/Schema/SObjectRowCause")
          .setModifiers(apex.jorje.semantic.ast.modifier.ModifierGroups.HIDDEN)
          .setFields(apex.common.base.Initializers.memoize(self -> new OverlayType.NameTable((symbols, ref, name) ->
              apex.jorje.semantic.symbol.member.variable.DynamicFieldInfoFactory.createNameField(
                  self, apex.jorje.semantic.symbol.type.TypeInfos.STRING, name))))
          .buildResolved();
    }
    return rowCause;
  }

  /** A standard-library type by bytecode-style name, for building SObject tokens. */
  TypeInfo schemaType(String lowerName) {
    TypeInfo t = find(resolver, null, lowerName);
    return t != null ? t : apex.jorje.semantic.symbol.type.TypeInfos.OBJECT;
  }

  @Override
  public TypeInfo find(SymbolResolver symbols, TypeInfo referencingType, String fullName) {
    String key = fullName.toLowerCase();
    if (key.startsWith(BUILT_IN_SYSTEM)) {
      // Compound field types are built into the platform, so they win over same-named
      // SObjects (System.Address over the Address entity); other System classes do not.
      String n = key.substring(BUILT_IN_SYSTEM.length());
      return n.equals("address") || n.equals("location") ? find(symbols, referencingType, "system/" + n) : null;
    }
    if (key.startsWith("java/") || key.startsWith("com/salesforce/") || key.startsWith("com/force/")) return null;
    int dollar = key.indexOf('$');
    if (dollar >= 0) {
      // Inner type ("outer$inner", "ns/outer$inner"): compile the outer type, then ask jorje.
      String outer = key.substring(0, dollar);
      if (find(symbols, referencingType, outer) == null) return null;
      return innerType(symbols, key);
    }
    TypeInfo builtin = BUILT_INS.get(key);
    if (builtin != null) return builtin;
    if (key.equals("schema/sobjectfield") || key.equals("com/salesforce/api/schema/sobjectfield")) return schema.sobjectField();
    if (key.equals("schema/sobjecttype") || key.equals("com/salesforce/api/schema/sobjecttype")) return schema.sobjectType();
    Object hit = shared.get(key);
    if (hit == null) hit = local.get(key);
    if (hit != null) return hit == MISSING ? null : (TypeInfo) hit;

    String[] parts = key.split("/");
    TypeInfo t = null;
    boolean isShared = false;
    if (parts.length == 2) {
      String body = lookup("stdlib", parts[0] + "." + parts[1]);
      if (body != null) {
        String ns = lookup("stdlibns", parts[0]);
        if (ns == null) ns = parts[0];
        java.util.regex.Matcher m = CLASS_NAME.matcher(body);
        boolean keywords = body.contains(KeywordMethods.PREFIX);
        if (keywords && m.find()) {
          // The stub compiles under a private name; the overlay takes the real one.
          String cls = m.group(1);
          OverlayType o = new OverlayType(ns + "/" + cls, ns + "." + cls);
          String renamed = body.replaceFirst("\\bclass\\s+" + cls + "\\b", "class " + cls + OverlayType.SUFFIX)
              .replaceAll("\\bglobal\\s+" + cls + "\\s*\\(", "global " + cls + OverlayType.SUFFIX + "(");
          // A stub that refers back to this type while it compiles must not compile it twice.
          if (!inProgress.add(key)) return null;
          TypeInfo stub;
          try {
            stub = attach(symbols, renamed, key + OverlayType.SUFFIX.toLowerCase(), ns);
          } finally {
            inProgress.remove(key);
          }
          o.setStub(stub);
          o.withKeywordMethods(key.equals("system/database") ? EnvSymbolProvider::databaseBuiltIns : n -> null);
          if (stub != null) symbols.add(o);
          t = stub == null ? null : o;
        } else {
          t = attach(symbols, body, key, ns);
          noteInnerTypes(key, body);
        }
        isShared = true;
      } else {
        body = lookup("class", parts[0] + "." + parts[1]);
        if (body != null) {
          t = attach(symbols, Stubs.strip(body), key, parts[0]);
        } else if (find(symbols, referencingType, parts[0]) != null) {
          // "outer/inner": an inner type of an org class.
          t = symbols.get(parts[0] + "$" + parts[1]);
        }
      }
    } else if (parts.length == 3) {
      // "ns/outer/inner": an inner type of a standard-library or package class.
      String outer = parts[0] + "/" + parts[1];
      if (find(symbols, referencingType, outer) != null) t = innerType(symbols, outer + "$" + parts[2]);
    } else if (parts.length == 1) {
      String body = lookup("class", key);
      if (body != null) t = attach(symbols, Stubs.strip(body), key, null);
    }
    if (trace) System.err.println("  find " + key + " -> " + (t == null ? "null" : t.getApexName()));
    if (isShared) {
      shared.put(key, t == null ? MISSING : t);
      sharedAdded.add(key);
    } else {
      local.put(key, t == null ? MISSING : t);
    }
    return t;
  }

  private TypeInfo attach(SymbolResolver symbols, String body, String key, String ns) {
    SourceFile.Builder b = SourceFile.builder().setBody(body).setKnownName(key).setTrusted(true).setFileBased(true);
    if (ns != null) b.setNamespace(Namespaces.create(ns));
    return symbols.getCompilerService().attachSource(symbols, b.build(), key);
  }

  TypeInfo sobjectOrNull(String name) {
    return (TypeInfo) getSObjectType(null, name);
  }

  @Override
  public TypeInfo getSObjectType(TypeInfo referencingType, String name) {
    String key = name.toLowerCase();
    Object hit = sobjects.get(key);
    if (hit != null) return hit == MISSING ? null : (SObjectTypeInfo) hit;
    boolean wasPending = pending;
    pending = false;
    String def = lookup("sobject", key);
    SObjectTypeInfo t = def == null ? null : SObjects.build(def, this);
    if (!pending) {
      sobjects.put(key, t == null ? MISSING : t);
      sobjectsAdded.add(key);
    }
    pending |= wasPending;
    if (trace) System.err.println("  sobject " + key + " -> " + (t != null));
    return t;
  }

  @Override
  public TypeInfo getAggregateResultType(TypeInfo referencingType) {
    return TestSObjectTypeInfos.AGGREGATE_RESULT;
  }

  @Override
  public ExternalDependency findMetadataDependency(SymbolResolver symbols, TypeInfo referencingType, UntypedExternalDependency.DependencyType dependencyType, String lowerCaseFullName) {
    return null;
  }

  @Override
  public TypeInfo getVfComponentType(SymbolResolver symbols, TypeInfo referencingType, Namespace namespace, String name) {
    return null;
  }

  private final Map<String, TypeInfo> flows = new HashMap<>();

  /** Flow.Interview.MyFlow: a subtype of Flow.Interview for every flow in the org. */
  @Override
  public TypeInfo getFlowInterviewType(SymbolResolver symbols, TypeInfo referencingType, Namespace namespace, String name) {
    String ns = Namespace.isEmptyOrNull(namespace) ? "" : namespace.toString().toLowerCase();
    String key = ns + "." + name.toLowerCase();
    if (flows.containsKey(key)) return flows.get(key);
    TypeInfo t = null;
    TypeInfo parent = find(symbols, referencingType, "flow/interview");
    if (lookup("flow", key) != null && parent != null) {
      t = apex.jorje.semantic.symbol.type.FlowInterviewTypeInfo.builder()
          .setFlowName(name)
          .setNamespace(Namespace.isEmptyOrNull(namespace) ? Namespaces.EMPTY : namespace)
          .setParents(parent)
          .buildResolved();
    }
    if (!pending) flows.put(key, t);
    return t;
  }

  @Override
  public String getPageReference(TypeInfo referencingType, String name) {
    return lookup("page", name.toLowerCase()) != null ? name : null;
  }

  @Override
  public boolean hasLabelField(TypeInfo referencingType, Namespace namespace, String name) {
    String ns = Namespace.isEmptyOrNull(namespace) ? "" : namespace.toString().toLowerCase();
    if (lookup("label", ns + "." + name.toLowerCase()) != null) return true;
    // Labels of a namespace that is no installed package (Label.site.x) are Salesforce's own,
    // which the org's label list does not include.
    return !ns.isEmpty() && lookup("namespace", ns) == null;
  }

  @Override
  public String getQuickAction(TypeInfo referencingType, String entity, String name) {
    return null;
  }

  @Override
  public boolean isDynamicTypeNamespace(String namespace) {
    return false;
  }

  @Override
  public boolean isDynamicTypeNamespace(String namespace, String module) {
    return false;
  }
}
