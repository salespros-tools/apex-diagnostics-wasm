// SPDX-License-Identifier: MIT
// Copyright (c) 2026 SalesPros
package sp.apexdiag;

/**
 * Everything jorje needs from outside comes through one lookup, so the JVM harness
 * (files) and the Web Image build (JavaScript callbacks) share the engine.
 *
 * Kinds and keys (keys are lower case):
 *   "stdlib"  "system.math"         stub source of a standard-library type
 *   "stdlibns" "system"             canonical spelling of a standard-library namespace ("System")
 *   "class"   "foo" | "ns.foo"      source of an org or project class (full body or stub)
 *   "sobject" "account"             SObject definition in the compact format of {@link SObjects}
 *   "label"   "ns.name" | ".name"   non-null when the custom label exists
 *   "page"    "name"                non-null when the Visualforce page exists
 *   "flow"    "ns.name" | ".name"   non-null when the flow exists
 *   "namespace" "ns"                non-null when ns is an installed package namespace
 *   "namespaces" ""                 all installed package namespaces, one per line
 */
public interface Host {
  /**
   * Answer for an input the host does not have yet but may fetch: treated as absent for this
   * check and not remembered, so a later check (after the host fetched it) sees it.
   */
  String PENDING = "\u0001pending";

  String lookup(String kind, String key);
}
