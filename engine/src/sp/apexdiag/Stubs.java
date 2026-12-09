// SPDX-License-Identifier: MIT
// Copyright (c) 2026 SalesPros
package sp.apexdiag;

/**
 * Turns a class body into a declaration-only stub: method, constructor, accessor and
 * initializer bodies become "{ }". Referenced classes then compile in a fraction of the
 * time, and errors inside them cannot leak into the checked document. The stub is
 * compiled as trusted, file-based source, which accepts empty non-void bodies, the
 * same way the standard-library stubs compile.
 */
final class Stubs {
  private Stubs() {}

  static String strip(String src) {
    StringBuilder out = new StringBuilder(src.length());
    int n = src.length();
    int i = 0;
    // Last significant token, as text: ")" "get" "set" "static" ";" "{" "}" or a word/other.
    String prev = "";
    while (i < n) {
      char c = src.charAt(i);
      if (c == '/' && i + 1 < n && src.charAt(i + 1) == '/') {
        int e = src.indexOf('\n', i);
        if (e < 0) e = n;
        i = e;
        continue;
      }
      if (c == '/' && i + 1 < n && src.charAt(i + 1) == '*') {
        int e = src.indexOf("*/", i + 2);
        e = e < 0 ? n : e + 2;
        // Keep line structure so locations in the stub stay close to the original.
        for (int k = i; k < e; k++) if (src.charAt(k) == '\n') out.append('\n');
        i = e;
        continue;
      }
      if (c == '\'') {
        int e = skipString(src, i);
        out.append(src, i, e);
        i = e;
        prev = "'";
        continue;
      }
      if (c == '{') {
        String p = prev.toLowerCase();
        if (p.equals(")") || p.equals("get") || p.equals("set") || p.equals("static") || p.equals(";") || p.equals("}") || p.equals("{")) {
          int e = skipBlock(src, i);
          out.append("{ }");
          // Keep the newlines of the dropped body.
          for (int k = i; k < e; k++) if (src.charAt(k) == '\n') out.append('\n');
          i = e;
          prev = "}";
          continue;
        }
        out.append(c);
        i++;
        prev = "{";
        continue;
      }
      if (Character.isWhitespace(c)) {
        out.append(c);
        i++;
        continue;
      }
      if (Character.isJavaIdentifierPart(c)) {
        int s = i;
        while (i < n && Character.isJavaIdentifierPart(src.charAt(i))) i++;
        out.append(src, s, i);
        prev = src.substring(s, i);
        continue;
      }
      out.append(c);
      i++;
      prev = String.valueOf(c);
    }
    return out.toString();
  }

  private static int skipString(String src, int i) {
    int n = src.length();
    int k = i + 1;
    while (k < n) {
      char c = src.charAt(k);
      if (c == '\\') {
        k += 2;
        continue;
      }
      if (c == '\'' || c == '\n') return k + 1;
      k++;
    }
    return n;
  }

  /** Index just past the "}" matching the "{" at i. */
  private static int skipBlock(String src, int i) {
    int n = src.length();
    int depth = 0;
    int k = i;
    while (k < n) {
      char c = src.charAt(k);
      if (c == '/' && k + 1 < n && src.charAt(k + 1) == '/') {
        int e = src.indexOf('\n', k);
        k = e < 0 ? n : e;
        continue;
      }
      if (c == '/' && k + 1 < n && src.charAt(k + 1) == '*') {
        int e = src.indexOf("*/", k + 2);
        k = e < 0 ? n : e + 2;
        continue;
      }
      if (c == '\'') {
        k = skipString(src, k);
        continue;
      }
      if (c == '{') depth++;
      else if (c == '}' && --depth == 0) return k + 1;
      k++;
    }
    return n;
  }
}
