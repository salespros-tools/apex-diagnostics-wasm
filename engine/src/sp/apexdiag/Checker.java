// SPDX-License-Identifier: MIT
// Copyright (c) 2026 SalesPros
package sp.apexdiag;

import apex.jorje.data.Location;
import apex.jorje.data.Locations;
import apex.jorje.semantic.common.TestQueryValidators;
import apex.jorje.semantic.compiler.ApexCompiler;
import apex.jorje.semantic.compiler.CodeUnit;
import apex.jorje.semantic.compiler.CompilationInput;
import apex.jorje.semantic.compiler.CompilerStage;
import apex.jorje.semantic.compiler.SourceFile;
import apex.jorje.semantic.compiler.ValidationSettings;
import apex.jorje.semantic.compiler.parser.ParserEngine;
import apex.jorje.semantic.compiler.sfdc.NoopCompilerProgressCallback;
import apex.jorje.services.exception.CompilationException;
import java.util.ArrayList;
import java.util.List;

/** One document in, jorje's diagnostics out. Same compiler set-up as jorje's language server. */
public final class Checker {
  static {
    Locations.useIndexFactory();
  }

  private final EnvSymbolProvider symbols;

  /** The newest jorje version at or below an API version; jorje's newest for 0 or unknown. */
  static apex.jorje.services.Version version(double apiVersion) {
    apex.jorje.services.Version best = apex.jorje.services.Version.CURRENT;
    if (apiVersion <= 0) return best;
    apex.jorje.services.Version found = null;
    for (apex.jorje.services.Version v : apex.jorje.services.Version.values()) {
      if (v.getExternal() <= apiVersion && (found == null || v.getExternal() > found.getExternal())) found = v;
    }
    return found != null && found.getExternal() <= best.getExternal() ? found : best;
  }

  public Checker(Host host) {
    this.host = host;
    this.symbols = new EnvSymbolProvider(host);
  }

  /** Drop every cached type, for example after the org's metadata was refreshed. */
  public void reset() {
    symbols.reset();
    lossy = null;
    warm = false;
  }

  private final Host host;
  private java.util.regex.Pattern lossy;

  /**
   * Installed packages are known only through their SymbolTables, which drop generic type
   * arguments, so jorje's view of their classes is approximate. A diagnostic whose message or
   * line refers to a package class ("ns.Cls") is not trusted and not reported.
   */
  private boolean mentionsLossyNamespace(String source, int line, String message) {
    if (lossy == null) {
      String all = host.lookup("namespaces", "");
      if (Host.PENDING.equals(all)) return false;
      StringBuilder alt = new StringBuilder();
      if (all != null) {
        for (String ns : all.split("\n")) {
          if (ns.isBlank()) continue;
          if (alt.length() > 0) alt.append('|');
          alt.append(java.util.regex.Pattern.quote(ns.trim()));
        }
      }
      lossy = java.util.regex.Pattern.compile(alt.length() == 0 ? "(?!)" : "(?i)\\b(" + alt + ")\\s*\\.\\s*[A-Za-z_]");
    }
    if (lossy.matcher(message).find()) return true;
    int start = 0;
    for (int i = 1; i < line && start >= 0; i++) start = source.indexOf('\n', start) + 1;
    if (start < 0 || start > source.length()) return false;
    int end = source.indexOf('\n', start);
    return lossy.matcher(source.substring(start, end < 0 ? source.length() : end)).find();
  }

  /**
   * Diagnostics as lines "startIndex\tendIndex\tline\tcolumn\tmessage". Indexes are UTF-16
   * offsets into source, or -1 when jorje gives none. kind: "anon", "class" or "trigger".
   */
  public String check(String source, String kind) {
    return check(source, kind, 0);
  }

  /**
   * Types jorje compiles in the middle of a check (a stub first needed while validating an
   * expression) can be incomplete for the rest of that check; they are complete from the next
   * one on. So the core Schema and Database types are compiled up front, and a check that had
   * to compile new standard-library types runs once more.
   */
  private static final String WARM_UP = "public class SpWarmUp { void f() { "
      + "Schema.SObjectType a; Schema.SObjectField b; Schema.DescribeSObjectResult c; Schema.DescribeFieldResult d; "
      + "Schema.SObjectTypeFields e; Schema.SObjectTypeFieldSets f; Schema.FieldSet g; Schema.FieldSetMember h; "
      + "Database.SaveResult i; Database.QueryLocator j; Database.Error k; System.Address l; System.Location m; "
      + "EventBus.ChangeEventHeader n; System.PageReference o; Flow.Interview p; System.Type q; Schema.PicklistEntry r; "
      + "Schema.RecordTypeInfo s; Schema.ChildRelationship t; Schema.DisplayType u; "
      + "Database.insert(new Account()); } }";

  private boolean warm;

  /** apiVersion: the class's API version (for example 53.0), or 0 for the newest. */
  public String check(String source, String kind, double apiVersion) {
    if (!warm) {
      warm = true;
      checkOnce(WARM_UP, "class", 0);
    }
    String r = checkOnce(source, kind, apiVersion);
    return symbols.attachedShared() ? checkOnce(source, kind, apiVersion) : r;
  }

  private String checkOnce(String source, String kind, double apiVersion) {
    List<String> out = new ArrayList<>();
    boolean ok = false;
    try {
      CompilationInput input = new CompilationInput(
          List.of(SourceFile.builder().setBody(source).setKnownName("__document").setVersion(version(apiVersion)).build()),
          symbols, new OrgAccess(), new TestQueryValidators.Noop(), null,
          NoopCompilerProgressCallback.get());
      ApexCompiler compiler = ApexCompiler.builder()
          .setInput(input)
          .setParserType(kind.equals("anon") ? ParserEngine.Type.ANONYMOUS : ParserEngine.Type.NAMED)
          .setValidationSettings(ValidationSettings.builder()
              .setValidationBehavior(ValidationSettings.ValidationBehavior.COLLECT_MULTIPLE_ERRORS).build())
          .build();
      symbols.begin(compiler.getCompilerContext().getSymbolResolver());
      List<CodeUnit> units = compiler.compile(CompilerStage.ADDITIONAL_VALIDATE);
      for (CompilationException e : units.get(0).getErrors().get()) {
        Location l = e.getLoc();
        if (l != null && l != Locations.NONE && mentionsLossyNamespace(source, l.getLine(), e.getError())) continue;
        int start = -1, end = -1, line = 0, col = 0;
        if (l != null && l != Locations.NONE) {
          line = l.getLine();
          col = l.getColumn();
          try {
            start = l.getStartIndex();
            end = l.getEndIndex();
          } catch (RuntimeException ignored) {
            // Position-only locations have no index.
          }
        }
        out.add(start + "\t" + end + "\t" + line + "\t" + col + "\t" + e.getError().replace('\n', ' ').replace('\t', ' '));
      }
      ok = true;
    } catch (Throwable e) {
      out.add("-1\t-1\t0\t0\tINTERNAL " + e);
      if (EnvSymbolProvider.trace) e.printStackTrace();
    } finally {
      symbols.end(ok);
    }
    return String.join("\n", out);
  }
}
