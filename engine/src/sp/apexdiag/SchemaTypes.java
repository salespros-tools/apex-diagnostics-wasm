// SPDX-License-Identifier: MIT
// Copyright (c) 2026 SalesPros
package sp.apexdiag;

import apex.jorje.semantic.symbol.member.variable.DynamicFieldInfoFactory;
import apex.jorje.semantic.symbol.member.variable.FieldInfo;
import apex.jorje.semantic.symbol.member.variable.FieldTable;
import apex.jorje.semantic.symbol.member.variable.SObjectFieldInfo;
import apex.jorje.semantic.symbol.resolver.SymbolResolver;
import apex.jorje.semantic.symbol.type.TypeInfo;
import apex.common.base.Initializers;
import apex.jorje.semantic.ast.modifier.ModifierGroups;
import apex.jorje.semantic.symbol.member.method.Generated;
import apex.jorje.semantic.symbol.member.method.MethodInfo;
import apex.jorje.semantic.symbol.member.method.MethodTable;
import apex.jorje.semantic.symbol.member.method.MethodTableFactory;
import apex.jorje.semantic.symbol.member.method.StandardMethodInfo;
import apex.jorje.semantic.symbol.type.InternalTypeInfo;
import apex.jorje.semantic.symbol.type.InternalTypeInfos;
import apex.jorje.semantic.symbol.type.StandardTypeInfoImpl;
import apex.jorje.semantic.symbol.type.TypeInfos;
import java.util.HashMap;
import java.util.Map;

/**
 * The per-org members of the Schema types, which the platform generates from the org's
 * schema and which no stub declares:
 *   Schema.SObjectType.Account                 a DescribeSObjectResult for Account
 *   Schema.SObjectType.Account.fields.Name     a DescribeFieldResult (only for real fields)
 *   Schema.SObjectType.Account.fieldSets.X     a FieldSet (any name: field sets are not fetched)
 * Built the way jorje's own factories build them for the server (DynamicFieldInfoFactory).
 */
final class SchemaTypes {
  private final EnvSymbolProvider env;
  private final Map<String, OverlayType> describes = new HashMap<>();

  SchemaTypes(EnvSymbolProvider env) {
    this.env = env;
  }

  void reset() {
    describes.clear();
    sobjectField = null;
    sobjectType = null;
  }

  private TypeInfo sobjectField;
  private TypeInfo sobjectType;

  /**
   * Schema.SObjectField and Schema.SObjectType as jorje's platform built-ins (bytecode
   * com/salesforce/api/Schema/...), not compiled from stubs: jorje's own SObject methods take
   * the built-in SObjectField (record.get(field)), and the two types are part of a reference
   * cycle among the Schema stubs that a stub compile cannot close.
   */
  TypeInfo sobjectField() {
    if (sobjectField == null) {
      sobjectField = builtIn(InternalTypeInfos.SCHEMA_SOBJECT_FIELD, type -> MethodTableFactory.newMethodTable(
          instance(type, env.schemaType("schema/describefieldresult"), "getDescribe"),
          instance(type, env.schemaType("schema/describefieldresult"), "getDescribe", TypeInfos.OBJECT),
          instance(type, TypeInfos.STRING, "toString"),
          instance(type, TypeInfos.BOOLEAN, "equals", TypeInfos.OBJECT),
          instance(type, TypeInfos.INTEGER, "hashCode")), null);
    }
    return sobjectField;
  }

  TypeInfo sobjectType() {
    if (sobjectType == null) {
      sobjectType = builtIn(InternalTypeInfos.SCHEMA_SOBJECT_TYPE, type -> MethodTableFactory.newMethodTable(
          instance(type, env.schemaType("schema/describesobjectresult"), "getDescribe"),
          instance(type, env.schemaType("schema/describesobjectresult"), "getDescribe", TypeInfos.OBJECT),
          instance(type, TypeInfos.SOBJECT, "newSObject"),
          instance(type, TypeInfos.SOBJECT, "newSObject", TypeInfos.ID),
          instance(type, TypeInfos.SOBJECT, "newSObject", TypeInfos.ID, TypeInfos.BOOLEAN),
          instance(type, TypeInfos.STRING, "toString"),
          instance(type, TypeInfos.BOOLEAN, "equals", TypeInfos.OBJECT),
          instance(type, TypeInfos.INTEGER, "hashCode")),
          type -> new OverlayType.NameTable((symbols, ref, name) -> sobjectTypeField(symbols, ref, name)));
    }
    return sobjectType;
  }

  private static TypeInfo builtIn(InternalTypeInfo it, apex.common.base.Initializer<MethodTable, TypeInfo> methods,
      apex.common.base.Initializer<FieldTable, TypeInfo> fields) {
    StandardTypeInfoImpl.Builder b = StandardTypeInfoImpl.builder()
        .setApexName(it.getApexName())
        .setBytecodeName(it.getBytecodeName())
        .setNamespace(it.getNamespace())
        .setBasicType(it.getBasicType())
        .setParents(it.parents())
        .setUnitType(it.getUnitType())
        .setModifiers(ModifierGroups.GLOBAL_VIRTUAL)
        .setMethods(Initializers.memoize(methods));
    if (fields != null) b.setFields(Initializers.memoize(fields));
    return b.buildResolved();
  }

  private static MethodInfo instance(TypeInfo type, TypeInfo returnType, String name, TypeInfo... params) {
    return StandardMethodInfo.builder()
        .setGenerated(Generated.BUILT_IN)
        .setDefiningType(type)
        .setModifiers(ModifierGroups.ONLY_GLOBAL)
        .setReturnType(returnType)
        .setName(name)
        .setNamedParameterTypes(params)
        .build();
  }

  /** Static fields of Schema.SObjectType: one per SObject. */
  FieldInfo sobjectTypeField(SymbolResolver symbols, TypeInfo referencingType, String name) {
    TypeInfo sobject = env.sobjectOrNull(name);
    if (sobject == null) return null;
    TypeInfo owner = sobjectType();
    return DynamicFieldInfoFactory.createSObjectTypeDescribeResult(owner, describe(sobject), name, sobject.getApexName());
  }

  private OverlayType describe(TypeInfo sobject) {
    String key = sobject.getApexName().toLowerCase();
    OverlayType d = describes.get(key);
    if (d != null) return d;
    OverlayType fields = new OverlayType(env.schemaType("schema/sobjecttypefields"));
    fields.withExtraFields((symbols, ref, name) -> {
      FieldInfo f = sobject.fields().get(symbols, ref, name, FieldTable.LookupMode.INSTANCE_VARIABLE);
      if (!(f instanceof SObjectFieldInfo sf) || sf.getCategory() != SObjectFieldInfo.Category.REGULAR) return null;
      return DynamicFieldInfoFactory.createSchemaSObjectTypeFieldDescribe(fields, env.schemaType("schema/describefieldresult"), f.getName());
    });
    OverlayType fieldSets = new OverlayType(env.schemaType("schema/sobjecttypefieldsets"));
    fieldSets.withExtraFields((symbols, ref, name) ->
        DynamicFieldInfoFactory.createSchemaSObjectTypeFieldSetDescribe(fieldSets, env.schemaType("schema/fieldset"), name));
    OverlayType result = new OverlayType(env.schemaType("schema/describesobjectresult"));
    result.withExtraFields((symbols, ref, name) -> {
      if (name.equalsIgnoreCase("fields")) return DynamicFieldInfoFactory.createDescribeResultFields(result, fields);
      if (name.equalsIgnoreCase("fieldsets")) return DynamicFieldInfoFactory.createDescribeResultFieldSets(result, fieldSets);
      return null;
    });
    describes.put(key, result);
    return result;
  }
}
