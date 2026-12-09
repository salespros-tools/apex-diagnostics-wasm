// SPDX-License-Identifier: MIT
// Copyright (c) 2026 SalesPros
package sp.apexdiag;

import apex.jorje.semantic.symbol.member.method.MethodInfo;
import apex.jorje.semantic.symbol.member.method.MethodLookupMode;
import apex.jorje.semantic.symbol.member.method.MethodTable;
import apex.jorje.semantic.symbol.member.method.signature.Signature;
import apex.jorje.semantic.symbol.type.TypeInfo;
import apex.common.base.Result;
import java.util.Collection;
import java.util.List;
import java.util.Set;

/**
 * Standard-library methods named after DML keywords (Database.insert, StandardController.delete)
 * cannot be declared in Apex source, so the stub generator renames them to "kw__insert" and
 * this table maps calls back. Calls resolve; the method objects keep the stub name, which no
 * diagnostic shows because jorje reports a missing method with the name the caller wrote.
 */
final class KeywordMethods implements MethodTable {
  static final String PREFIX = "kw__";
  private static final Set<String> KEYWORDS = Set.of("insert", "update", "upsert", "delete", "undelete", "merge");

  private final java.util.function.Supplier<MethodTable> table;
  private final java.util.function.Function<String, MethodTable> preferred;

  /** preferred: a table that answers for a method name first (null when none does). */
  KeywordMethods(java.util.function.Supplier<MethodTable> table, java.util.function.Function<String, MethodTable> preferred) {
    this.table = table;
    this.preferred = preferred;
  }

  private MethodTable t() {
    return table.get();
  }

  @Override
  public Result<MethodInfo> getApproximate(TypeInfo referencingType, String name, List<TypeInfo> parameterTypes, MethodLookupMode mode) {
    String mapped = KEYWORDS.contains(name.toLowerCase()) ? PREFIX + name : name;
    MethodTable first = preferred.apply(name.toLowerCase());
    if (first != null) {
      Result<MethodInfo> r = first.getApproximate(referencingType, name, parameterTypes, mode);
      if (r.hasResult()) return r;
    }
    return t().getApproximate(referencingType, mapped, parameterTypes, mode);
  }

  @Override
  public MethodInfo get(Signature signature) {
    MethodTable first = preferred.apply(signature.getName().toLowerCase());
    MethodInfo m = first != null ? first.get(signature) : null;
    return m != null ? m : t().get(signature);
  }
  @Override public MethodInfo remove(Signature signature) { return t().remove(signature); }
  @Override public Result<Void> addNoDuplicatesAllowed(MethodInfo m) { return t().addNoDuplicatesAllowed(m); }
  @Override public Result<Void> addDuplicatesAllowed(MethodInfo m) { return t().addDuplicatesAllowed(m); }
  @Override public MethodTable resolve() { t().resolve(); return this; }
  @Override public boolean isResolved() { return t().isResolved(); }
  @Override public Collection<MethodInfo> all() { return t().all(); }
  @Override public Collection<MethodInfo> getConstructors() { return t().getConstructors(); }
  @Override public Collection<MethodInfo> getUserConstructors() { return t().getUserConstructors(); }
  @Override public Collection<MethodInfo> getSystemConstructors() { return t().getSystemConstructors(); }
  @Override public boolean hasConstructors() { return t().hasConstructors(); }
  @Override public Collection<MethodInfo> getStatics() { return t().getStatics(); }
  @Override public Collection<MethodInfo> getInstance() { return t().getInstance(); }
  @Override public Collection<MethodInfo> getStaticsAndInstance() { return t().getStaticsAndInstance(); }
}
