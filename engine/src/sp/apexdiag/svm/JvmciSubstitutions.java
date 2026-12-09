// SPDX-License-Identifier: MIT
// Copyright (c) 2026 SalesPros
package sp.apexdiag.svm;

import com.oracle.svm.core.annotate.Alias;
import com.oracle.svm.core.annotate.Substitute;
import com.oracle.svm.core.annotate.TargetClass;

/**
 * Keeps JVMCI code out of the image. JVMCI (module jdk.internal.vm.ci) is GPLv2 without the
 * Classpath Exception. Substrate VM's error reporting for missing reflection metadata
 * (com.oracle.svm.configure, via MissingRegistrationUtils) calls a few of its name-conversion
 * helpers, so Web Image compiles them into the image. These substitutions replace exactly those
 * methods with our own implementations; scripts/bom.mjs fails the build if JVMCI code returns.
 *
 * Depends on GraalVM internals (method names and signatures of the targets): check it whenever
 * GRAAL_TAG changes. The build fails if a target method no longer exists.
 */
final class JvmciSubstitutions {
  private JvmciSubstitutions() {}

  /** Swaps '/' and '.': package separators one way, hidden-class separators the other. */
  static String swapSeparators(String name) {
    char[] chars = name.toCharArray();
    for (int i = 0; i < chars.length; i++) {
      if (chars[i] == '/') chars[i] = '.';
      else if (chars[i] == '.') chars[i] = '/';
    }
    return new String(chars);
  }

  static final String PRIMITIVE_NAMES = "boolean byte short char int float long double void";
  static final String PRIMITIVE_CHARS = "ZBSCIFJDV";

  static String primitiveName(char typeChar) {
    int i = PRIMITIVE_CHARS.indexOf(typeChar);
    if (i < 0) throw new IllegalArgumentException("unknown primitive or void type character: " + typeChar);
    return PRIMITIVE_NAMES.split(" ")[i];
  }
}

@TargetClass(className = "jdk.vm.ci.meta.MetaUtil")
final class Target_jdk_vm_ci_meta_MetaUtil {
  /** "java.lang.String[]" -> "[Ljava/lang/String;", "int" -> "I". */
  @Substitute
  static String toInternalName(String className) {
    if (className.startsWith("[")) return JvmciSubstitutions.swapSeparators(className);
    StringBuilder out = new StringBuilder();
    String base = className;
    while (base.endsWith("[]")) {
      out.append('[');
      base = base.substring(0, base.length() - 2);
    }
    String[] primitives = JvmciSubstitutions.PRIMITIVE_NAMES.split(" ");
    for (int i = 0; i < primitives.length; i++) {
      if (primitives[i].equals(base)) return out.append(JvmciSubstitutions.PRIMITIVE_CHARS.charAt(i)).toString();
    }
    return out.append('L').append(JvmciSubstitutions.swapSeparators(base)).append(';').toString();
  }

  /** "Ljava/lang/String;" -> "java.lang.String" (or "String" when not qualified), "[I" -> "int[]". */
  @Substitute
  static String internalNameToJava(String name, boolean qualified, boolean classForNameCompatible) {
    char first = name.charAt(0);
    if (first == 'L') {
      String type = JvmciSubstitutions.swapSeparators(name.substring(1, name.length() - 1));
      return qualified ? type : type.substring(type.lastIndexOf('.') + 1);
    }
    if (first == '[') {
      return classForNameCompatible
          ? JvmciSubstitutions.swapSeparators(name)
          : internalNameToJava(name.substring(1), qualified, false) + "[]";
    }
    if (name.length() != 1) throw new IllegalArgumentException("Illegal internal name: " + name);
    return JvmciSubstitutions.primitiveName(first);
  }
}

@TargetClass(className = "jdk.vm.ci.meta.JavaKind")
final class Target_jdk_vm_ci_meta_JavaKind {
  @Alias static Target_jdk_vm_ci_meta_JavaKind Boolean;
  @Alias static Target_jdk_vm_ci_meta_JavaKind Byte;
  @Alias static Target_jdk_vm_ci_meta_JavaKind Short;
  @Alias static Target_jdk_vm_ci_meta_JavaKind Char;
  @Alias static Target_jdk_vm_ci_meta_JavaKind Int;
  @Alias static Target_jdk_vm_ci_meta_JavaKind Float;
  @Alias static Target_jdk_vm_ci_meta_JavaKind Long;
  @Alias static Target_jdk_vm_ci_meta_JavaKind Double;
  @Alias static Target_jdk_vm_ci_meta_JavaKind Void;

  @Alias private String javaName;
  @Alias private char typeChar;

  /** Width of a value of this kind in bits; booleans count as 1. */
  @Substitute
  public int getBitCount() {
    switch (typeChar) {
      case 'Z': return 1;
      case 'B': return 8;
      case 'C': case 'S': return 16;
      case 'F': case 'I': return 32;
      case 'D': case 'J': return 64;
      default: throw new IllegalArgumentException("no bit count for " + javaName);
    }
  }

  /** Width of a value of this kind in bytes; a boolean takes one byte. */
  @Substitute
  public int getByteCount() {
    return typeChar == 'Z' ? 1 : getBitCount() / 8;
  }

  @Substitute
  public static Target_jdk_vm_ci_meta_JavaKind fromPrimitiveOrVoidTypeChar(char ch) {
    switch (ch) {
      case 'Z': return Boolean;
      case 'B': return Byte;
      case 'S': return Short;
      case 'C': return Char;
      case 'I': return Int;
      case 'F': return Float;
      case 'J': return Long;
      case 'D': return Double;
      case 'V': return Void;
      default: throw new IllegalArgumentException("unknown primitive or void type character: " + ch);
    }
  }

  @Substitute
  @Override
  public String toString() {
    return javaName;
  }
}
