// SPDX-License-Identifier: MIT
// Copyright (c) 2026 SalesPros
package sp.apexdiag;

import apex.common.base.Initializers;
import apex.jorje.semantic.ast.modifier.ModifierGroups;
import apex.jorje.semantic.bcl.DmlOperation;
import apex.jorje.semantic.symbol.member.variable.DynamicFieldInfoFactory;
import apex.jorje.semantic.symbol.member.variable.FieldInfo;
import apex.jorje.semantic.symbol.member.variable.FieldTable;
import apex.jorje.semantic.symbol.member.variable.MultipleFieldTable;
import apex.jorje.semantic.symbol.member.variable.SObjectFieldInfo;
import apex.jorje.semantic.symbol.type.GenericTypeInfoFactory;
import apex.jorje.semantic.symbol.type.SObjectMetadata;
import apex.jorje.semantic.symbol.type.SObjectTypeInfo;
import apex.jorje.semantic.symbol.type.TypeInfo;
import apex.jorje.semantic.symbol.type.TypeInfos;
import apex.jorje.semantic.symbol.type.common.BiPredicates;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * Builds jorje SObject types from a compact, line-based definition that the host
 * derives from a describe:
 *
 * <pre>
 * S|Account|kind                      kind: standard custom list hierarchy mdt event big external
 * F|Name|string                       field and its describe type
 * R|OwnerId|reference|Owner|User,Group  lookup: relationship name and targets
 * C|Contacts|Contact                  child relationship
 * </pre>
 *
 * Every field also gets a static token of type Schema.SObjectField, and the type gets a
 * static SObjectType token, as on the platform. The metadata is permissive (all DML,
 * triggerable, any lookup field) because a false error costs more than a missed one.
 */
final class SObjects {
  private SObjects() {}

  static SObjectTypeInfo build(String def, EnvSymbolProvider env) {
    String[] lines = def.split("\n");
    String[] head = lines[0].split("\\|", -1);
    String name = head[1];
    String kind = head.length > 2 ? head[2] : "standard";
    SObjectMetadata.CustomEntitySObjectType entityType =
        switch (kind) {
          case "list" -> SObjectMetadata.CustomEntitySObjectType.LIST_CUSTOM_SETTING;
          case "hierarchy" -> SObjectMetadata.CustomEntitySObjectType.HIERARCHY_CUSTOM_SETTING;
          case "mdt" -> SObjectMetadata.CustomEntitySObjectType.CUSTOM_METADATA_TYPE;
          default -> SObjectMetadata.CustomEntitySObjectType.OTHER;
        };
    SObjectMetadata metadata =
        SObjectMetadata.builder()
            .setSupportedDml(DmlOperation.ALL)
            .setTriggerable(true)
            .setLookupFieldPredicate(BiPredicates.alwaysTrue())
            .setCustomEntitySObjectType(entityType)
            .setPlatformEvent(kind.equals("event"))
            .build();
    return ((SObjectTypeInfo.Builder) SObjectTypeInfo.builder().setApexBytecodeName(name))
        .setMetadata(metadata)
        .setFields(Initializers.memoize(self -> fields(self, lines, env)))
        .buildResolved();
  }

  private static FieldTable fields(TypeInfo self, String[] lines, EnvSymbolProvider env) {
    return new LazyFields(self, lines, env);
  }

  /**
   * Fields built one at a time on first use. A relationship needs the related SObject, which the
   * host may still have to fetch; building fields lazily fetches only the relationships a check
   * touches, and a relationship whose target is not there yet is tried again next time.
   */
  private static final class LazyFields implements FieldTable {
    private final TypeInfo self;
    private final EnvSymbolProvider env;
    private final java.util.Map<String, String[]> byName = new java.util.HashMap<>();
    private final java.util.Map<String, String[]> byRelationship = new java.util.HashMap<>();
    private final java.util.Map<String, String> children = new java.util.HashMap<>();
    private final java.util.Map<String, FieldInfo> instance = new java.util.HashMap<>();
    private final java.util.Map<String, FieldInfo> statics = new java.util.HashMap<>();

    LazyFields(TypeInfo self, String[] lines, EnvSymbolProvider env) {
      this.self = self;
      this.env = env;
      for (int i = 1; i < lines.length; i++) {
        String[] p = lines[i].split("\\|", -1);
        if (p.length < 3) continue;
        switch (p[0]) {
          case "F", "R" -> {
            byName.putIfAbsent(p[1].toLowerCase(), p);
            if (p[0].equals("R") && p.length > 4 && !p[3].isEmpty()) byRelationship.putIfAbsent(p[3].toLowerCase(), p);
          }
          case "C" -> children.putIfAbsent(p[1].toLowerCase(), p[1] + "|" + p[2]);
          default -> {}
        }
      }
    }

    @Override
    public apex.common.base.Result<Void> add(FieldInfo field) {
      throw new UnsupportedOperationException();
    }

    @Override
    public FieldInfo get(apex.jorje.semantic.symbol.resolver.SymbolResolver symbols, TypeInfo referencingType, String name, LookupMode mode) {
      String key = name.toLowerCase();
      if (mode.areStaticsFirst()) return staticField(key);
      FieldInfo f = instanceField(key);
      return f != null ? f : staticField(key);
    }

    private FieldInfo staticField(String key) {
      FieldInfo f = statics.get(key);
      if (f != null) return f;
      if (key.equals("sobjecttype")) {
        f = field(self, "SObjectType", env.schemaType("schema/sobjecttype"), SObjectFieldInfo.Category.REGULAR, true);
      } else {
        String[] p = byName.get(key);
        if (p == null) return null;
        if (key.equals("rowcause") && self.getApexName().toLowerCase().endsWith("share")) {
          // Schema.Job__Share.RowCause.Manual: sharing reasons, one String per reason.
          f = DynamicFieldInfoFactory.createNoValidationOrCodeGenNeededField(self, env.rowCauseType(), p[1]);
        } else {
          f = field(self, p[1], env.schemaType("schema/sobjectfield"), SObjectFieldInfo.Category.REGULAR, true);
        }
      }
      statics.put(key, f);
      return f;
    }

    private FieldInfo instanceField(String key) {
      FieldInfo f = instance.get(key);
      if (f != null) return f;
      int pendingBefore = env.pendingCount();
      String[] p = byName.get(key);
      if (p != null) {
        f = field(self, p[1], scalar(p[2], env), SObjectFieldInfo.Category.REGULAR, false);
      } else if ((p = byRelationship.get(key)) != null) {
        f = relationship(p);
      } else if (children.containsKey(key)) {
        String[] c = children.get(key).split("\\|");
        TypeInfo child = env.sobjectOrNull(c[1]);
        if (child != null) f = field(self, c[0], GenericTypeInfoFactory.createQueryResultList(child), SObjectFieldInfo.Category.AGGREGATE, false);
      }
      // A relationship whose targets are still being fetched is built again next time.
      if (f != null && env.pendingCount() == pendingBefore) instance.put(key, f);
      return f;
    }

    private FieldInfo relationship(String[] p) {
      String rel = p[3];
      String[] targets = p[4].isEmpty() ? new String[0] : p[4].split(",");
      TypeInfo target = targets.length == 1 ? env.sobjectOrNull(targets[0]) : null;
      if (target != null) return field(self, rel, target, SObjectFieldInfo.Category.FOREIGN_KEY, false);
      if (targets.length == 1) return null;
      // Polymorphic lookup (What, Who, Owner on some objects): jorje types it as Name.
      TypeInfo nameType = env.sobjectOrNull("Name");
      List<TypeInfo> poly = new ArrayList<>();
      for (String t : targets) {
        TypeInfo ti = env.sobjectOrNull(t);
        if (ti != null) poly.add(ti);
      }
      SObjectFieldInfo.Builder b = (SObjectFieldInfo.Builder) SObjectFieldInfo.builder()
          .setName(rel)
          .setModifiers(ModifierGroups.ONLY_GLOBAL)
          .setDefiningType(self)
          .setType(nameType != null ? nameType : TypeInfos.SOBJECT);
      b.setCategory(SObjectFieldInfo.Category.FOREIGN_KEY);
      if (!poly.isEmpty()) b.setPolymorphicTypes(poly);
      return b.build();
    }

    @Override
    public FieldTable resolve() {
      return this;
    }

    @Override
    public boolean isResolved() {
      return true;
    }

    @Override
    public java.util.Collection<FieldInfo> all() {
      List<FieldInfo> out = new ArrayList<>();
      for (String k : byName.keySet()) {
        FieldInfo f = instanceField(k);
        if (f != null) out.add(f);
        FieldInfo s = staticField(k);
        if (s != null) out.add(s);
      }
      for (String k : byRelationship.keySet()) {
        FieldInfo f = instanceField(k);
        if (f != null) out.add(f);
      }
      for (String k : children.keySet()) {
        FieldInfo f = instanceField(k);
        if (f != null) out.add(f);
      }
      FieldInfo t = staticField("sobjecttype");
      if (t != null) out.add(t);
      return out;
    }
  }

  private static SObjectFieldInfo field(TypeInfo self, String name, TypeInfo type, SObjectFieldInfo.Category category, boolean isStatic) {
    return ((SObjectFieldInfo.Builder) SObjectFieldInfo.builder()
            .setName(name)
            .setModifiers(isStatic ? ModifierGroups.GLOBAL_STATIC : ModifierGroups.ONLY_GLOBAL)
            .setDefiningType(self)
            .setType(type))
        .setCategory(category)
        .build();
  }

  /** Apex type of a describe field type. */
  static TypeInfo scalar(String type, EnvSymbolProvider env) {
    return switch (type) {
      case "id" -> TypeInfos.ID;
      case "reference" -> TypeInfos.ID;
      case "boolean" -> TypeInfos.BOOLEAN;
      case "int" -> TypeInfos.INTEGER;
      case "long" -> TypeInfos.LONG;
      case "double", "currency", "percent" -> TypeInfos.DECIMAL;
      case "date" -> TypeInfos.DATE;
      case "datetime" -> TypeInfos.DATE_TIME;
      case "time" -> TypeInfos.TIME;
      case "base64" -> TypeInfos.BLOB;
      case "address" -> env.schemaType("system/address");
      case "location" -> env.schemaType("system/location");
      case "changeeventheader" -> env.schemaType("eventbus/changeeventheader");
      case "anyType", "complexvalue", "json" -> TypeInfos.OBJECT;
      default -> TypeInfos.STRING;
    };
  }
}
