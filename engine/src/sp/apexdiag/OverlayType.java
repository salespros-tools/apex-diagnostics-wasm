// SPDX-License-Identifier: MIT
// Copyright (c) 2026 SalesPros
package sp.apexdiag;

import apex.common.base.Result;
import apex.jorje.semantic.ast.modifier.ModifierGroup;
import apex.jorje.semantic.compiler.Namespace;
import apex.jorje.semantic.symbol.member.method.MethodTable;
import apex.jorje.semantic.symbol.member.variable.FieldInfo;
import apex.jorje.semantic.symbol.member.variable.FieldTable;
import apex.jorje.semantic.symbol.resolver.SymbolResolver;
import apex.jorje.semantic.symbol.type.BasicType;
import apex.jorje.semantic.symbol.type.CodeUnitDetails;
import apex.jorje.semantic.symbol.type.StandardTypeInfo;
import apex.jorje.semantic.symbol.type.TypeInfo;
import apex.jorje.semantic.symbol.type.UnitType;
import apex.jorje.semantic.symbol.type.parent.ParentTable;
import apex.jorje.semantic.symbol.type.visitor.TypeInfoVisitor;
import com.google.common.base.Equivalence.Wrapper;
import java.util.Collection;
import java.util.List;

/**
 * A standard-library stub with members that Apex source cannot declare: methods named after
 * DML keywords ({@link KeywordMethods}) and the per-org dynamic fields of the Schema types
 * (Schema.SObjectType.Account.fields.Name). Everything else is the stub's.
 *
 * A stub that jorje would otherwise register under its own name compiles under a private name
 * ({@link #SUFFIX}); the overlay carries the real name, so both the resolver's per-check
 * registry and the provider hand out the overlay.
 */
final class OverlayType implements StandardTypeInfo {
  static final String SUFFIX = "__sp";

  private final String bytecodeName;
  private final String apexName;
  private TypeInfo stub;
  private MethodTable methods;
  private MethodTable virtualMethods;
  private FieldTable fields;
  /** Compares by this type's name, not the stub's private one. */
  private final Wrapper<TypeInfo> equivalence = EQUIVALENCE.wrap(this);
  private static final apex.jorje.semantic.symbol.type.TypeInfoEquivalence EQUIVALENCE = new apex.jorje.semantic.symbol.type.TypeInfoEquivalence();

  OverlayType(String bytecodeName, String apexName) {
    this.bytecodeName = bytecodeName;
    this.apexName = apexName;
  }

  OverlayType(TypeInfo stub) {
    this(stub.getBytecodeName(), stub.getApexName());
    this.stub = stub;
  }

  void setStub(TypeInfo stub) {
    this.stub = stub;
  }

  OverlayType withKeywordMethods(java.util.function.Function<String, MethodTable> preferred) {
    methods = new KeywordMethods(() -> stub.methods(), preferred);
    virtualMethods = new KeywordMethods(() -> stub.virtualMethods(), preferred);
    return this;
  }

  /** Fields the supplier knows come first; all others are the stub's. */
  interface ExtraFields {
    /** The field, or null to fall back to the stub's fields. */
    FieldInfo get(SymbolResolver symbols, TypeInfo referencingType, String name);
  }

  OverlayType withExtraFields(ExtraFields extra) {
    fields = new NameTable((symbols, referencingType, name) -> {
      FieldInfo f = extra.get(symbols, referencingType, name);
      return f != null ? f : stub.fields().get(symbols, referencingType, name, FieldTable.LookupMode.INSTANCE_VARIABLE);
    }) {
      @Override public FieldInfo get(SymbolResolver symbols, TypeInfo referencingType, String name, LookupMode mode) {
        FieldInfo f = extra.get(symbols, referencingType, name);
        return f != null ? f : stub.fields().get(symbols, referencingType, name, mode);
      }
      @Override public Collection<FieldInfo> all() { return stub.fields().all(); }
    };
    return this;
  }

  /** A field table that answers by name, for members generated on demand. */
  static class NameTable implements FieldTable {
    private final ExtraFields byName;

    NameTable(ExtraFields byName) {
      this.byName = byName;
    }

    @Override public Result<Void> add(FieldInfo field) { throw new UnsupportedOperationException(); }
    @Override public FieldInfo get(SymbolResolver symbols, TypeInfo referencingType, String name, LookupMode mode) {
      return byName.get(symbols, referencingType, name);
    }
    @Override public FieldTable resolve() { return this; }
    @Override public boolean isResolved() { return true; }
    @Override public Collection<FieldInfo> all() { return List.of(); }
  }

  TypeInfo stub() {
    return stub;
  }

  @Override public MethodTable methods() { return methods != null ? methods : stub.methods(); }
  @Override public MethodTable virtualMethods() { return virtualMethods != null ? virtualMethods : stub.virtualMethods(); }
  @Override public FieldTable fields() { return fields != null ? fields : stub.fields(); }
  // While the stub is still compiling, stubs that refer back to it already hold the overlay;
  // jorje asks them only for these shape facts, which hold for every overlaid stub.
  @Override public BasicType getBasicType() { return stub != null ? stub.getBasicType() : BasicType.APEX_OBJECT; }
  @Override public String getBytecodeMethodName() { return stub.getBytecodeMethodName(); }
  @Override public Namespace getNamespace() { return stub.getNamespace(); }
  @Override public UnitType getUnitType() { return stub != null ? stub.getUnitType() : UnitType.CLASS; }
  @Override public ParentTable parents() { return stub.parents(); }
  /** Visitors must see the overlay: some return the visited type, which would leak the stub. */
  @Override public <T> T accept(TypeInfoVisitor<T> visitor) { return visitor.visit(this); }
  @Override public ModifierGroup getModifiers() { return stub != null ? stub.getModifiers() : apex.jorje.semantic.ast.modifier.ModifierGroups.ONLY_GLOBAL; }
  @Override public List<TypeInfo> getTypeArguments() { return stub != null ? stub.getTypeArguments() : List.of(); }
  @Override public TypeInfo getEnclosingType() { return stub.getEnclosingType(); }
  @Override public Wrapper<TypeInfo> getEquivalenceWrapper() { return equivalence; }
  @Override public boolean isResolved() { return stub == null || stub.isResolved(); }
  @Override public CodeUnitDetails getCodeUnitDetails() { return stub != null ? stub.getCodeUnitDetails() : PENDING; }

  /** Details of a stub that is still compiling: a trusted, current-version standard type. */
  private final CodeUnitDetails PENDING = new CodeUnitDetails() {
    private final apex.jorje.semantic.compiler.SourceFile source =
        apex.jorje.semantic.compiler.SourceFile.builder().setTrusted(true).setFileBased(true).build();
    @Override public boolean isApexSourceBased() { return true; }
    @Override public apex.jorje.semantic.compiler.SourceFile getSource() { return source; }
    @Override public boolean isTrusted() { return true; }
    @Override public boolean isFileBased() { return true; }
    @Override public SourceType getSourceType() { return source.getSourceType(); }
    @Override public apex.jorje.semantic.compiler.OldVersionProvider getVersionProvider() { return source.getVersionProvider(); }
    @Override public java.util.Map<String, apex.jorje.semantic.compiler.StructuredVersion> getReferencedPackageVersions() { return source.getReferencedPackageVersions(); }
    @Override public java.util.Map<apex.common.tuple.IntPair, apex.jorje.semantic.compiler.StructuredVersionRange> getExportedPackageVersions() { return source.getExportedPackageVersions(); }
    @Override public java.util.Map<apex.common.tuple.IntPair, java.util.Map<String, apex.jorje.semantic.compiler.StructuredVersion>> getInterfacePackageVersions() { return source.getInterfacePackageVersions(); }
    @Override public String getName() { return apexName.substring(apexName.lastIndexOf('.') + 1); }
    @Override public apex.jorje.services.Version getVersion() { return apex.jorje.services.Version.CURRENT; }
    @Override public apex.jorje.semantic.symbol.type.reference.TypeReference getTriggerType() { return null; }
    @Override public java.util.Optional<apex.jorje.data.ast.TypeRef> getSuperTypeRef() { return java.util.Optional.empty(); }
    @Override public List<apex.jorje.data.ast.TypeRef> getInterfaceTypeRefs() { return List.of(); }
  };
  @Override public String getApexName() { return apexName; }
  @Override public String getBytecodeName() { return bytecodeName; }
  @Override public String getTypeSignature() { return stub.getTypeSignature(); }
  @Override public String toString() { return apexName; }
}
