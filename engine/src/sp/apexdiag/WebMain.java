// SPDX-License-Identifier: MIT
// Copyright (c) 2026 SalesPros
package sp.apexdiag;

import java.util.function.Function;
import org.graalvm.webimage.api.JS;
import org.graalvm.webimage.api.JSString;
import org.graalvm.webimage.api.JSValue;

/**
 * Web Image entry point. The JavaScript host defines, before it loads the module:
 *   globalThis.__spApexDiagHost(kind, key)  -> string | null   (see {@link Host})
 *   globalThis.__spApexDiagReady(call)      receives the request function
 * A request is one string, fields separated by U+0001:
 *   "check", kind, apiVersion, source  -> diagnostics (see {@link Checker#check})
 *   "reset"                            -> "" (drops every cached type)
 * The module stays alive after main returns; every call runs synchronously on the caller's
 * thread (a worker), one at a time.
 */
public final class WebMain {
  private WebMain() {}

  @JS("return globalThis.__spApexDiagHost(kind, key) ?? null;")
  private static native JSValue lookup(JSString kind, JSString key);

  @JS.Coerce
  @JS("globalThis.__spApexDiagReady(call);")
  private static native void ready(Function<JSValue, JSValue> call);

  private static String handle(Checker checker, String request) {
    String[] p = request.split("\u0001", 4);
    switch (p[0]) {
      case "check":
        return checker.check(p[3], p[1], p[2].isEmpty() ? 0 : Double.parseDouble(p[2]));
      case "reset":
        checker.reset();
        return "";
      default:
        return "-1\t-1\t0\t0\tINTERNAL unknown request " + p[0];
    }
  }

  public static void main(String[] args) {
    java.util.logging.LogManager.getLogManager().reset();
    Host host = (kind, key) -> {
      JSValue v = lookup(JSString.of(kind), JSString.of(key));
      return v == null || v instanceof org.graalvm.webimage.api.JSUndefined ? null : v.asString();
    };
    Checker checker = new Checker(host);
    ready(request -> JSString.of(handle(checker, request.asString())));
  }
}
