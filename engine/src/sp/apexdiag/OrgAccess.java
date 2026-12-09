// SPDX-License-Identifier: MIT
// Copyright (c) 2026 SalesPros
package sp.apexdiag;

import apex.jorje.semantic.common.TestAccessEvaluator;
import apex.jorje.semantic.compiler.Namespace;
import apex.jorje.semantic.compiler.sfdc.PlaceholderOrgPerm;
import apex.jorje.semantic.symbol.type.SObjectTypeInfo;
import apex.jorje.semantic.symbol.type.TypeInfo;
import apex.jorje.semantic.compiler.StructuredVersion;

/**
 * Org permissions as seen by a customer org: features on, installed packages present, setup
 * entities visible. Jorje's test evaluator answers "no" to all of these, which turns valid org
 * code into errors; when unsure, this evaluator says "yes" (a missed error beats a false one).
 */
final class OrgAccess extends TestAccessEvaluator {
  @Override public boolean hasPermission(PlaceholderOrgPerm orgPerm) { return true; }
  @Override public boolean hasPermissionForPermGuard(Namespace ns, String orgPerm) { return true; }
  @Override public boolean isValidPackageVersion(String allPackageId, StructuredVersion version) { return true; }
  @Override public boolean isManagedPackageInstalled(String allPackageId) { return true; }
  @Override public boolean isSetupEntityVisibleToType(SObjectTypeInfo type, TypeInfo referencingType) { return true; }
  @Override public boolean hasConnectDeserializer(TypeInfo type) { return true; }
  @Override public boolean hasPersonAccountApiAvailable() { return true; }
  @Override public boolean doesLightningWebComponentExist(String name) { return true; }
  @Override public boolean doesStaticResourceExist(String name) { return true; }
}
